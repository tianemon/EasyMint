/**
 * Skill Service — scan, import, delete, toggle, managed writes.
 *
 * Skills are stored as folders with SKILL.md inside (four sources):
 *   Builtin:  resources/skills/                (EM 打包内置)
 *   Authored: ~/.easymint/skills/、<project>/.easymint/skills/  (用户手写/导入)
 *   Managed:  ~/.easymint/managed-skills/      (AI 产物，manage_skill 写入)
 *
 * 外部技能按用户设置只读发现，EasyMint 自有技能保存在独立目录。
 * EasyMint maintains its own disabled-skills list in em-settings.json (`skills.hidden`).
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, cpSync, lstatSync, rmSync, unlinkSync, renameSync, realpathSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import path from "node:path";
import os from "node:os";
import { getResourcesDir, emHome } from "../utils/paths";
import { EM_PATH, getPath, readExternalField, writeExternalField } from "./em-settings-schema";
import { atomicWrite, lockConfigDirectory } from "./native-config-storage";
import { bundledWindowsToolchain, windowsToolchainEnvironment } from "./windows-toolchain";

// ── Types ──────────────────────────────────────────

export interface SkillManifest {
  name: string;
  description: string;
  path: string;
  level: "builtin" | "global" | "project";     // 磁盘位置
  source: "builtin" | "authored" | "imported" | "managed"; // 写入者
  enabled: boolean;
  disableModelInvocation?: boolean;
  native?: boolean;
  nativeFile?: string;
  managedRoot?: string;                         // managed 专属
  shadowed?: boolean;                           // managed 被同名 authored/builtin 遮蔽
  /** imported 专属：来源平台（claude / codex / github），用于界面徽章 */
  importedFrom?: string;
}

export interface SkillDetail extends SkillManifest {
  body: string;
  /** frontmatter 可选字段：加载该 skill 时切换到指定模型（当前供应商下解析，不存在则忽略） */
  model?: string;
}

export interface ManagedSkillInput {
  action: "create" | "update" | "delete";
  name: string;
  description?: string;
  body?: string;
}

export interface ManagedSkillResult {
  ok: boolean;
  error?: string;
  shadowed?: boolean;
}

// ── Constants ──────────────────────────────────────

const GLOBAL_SKILLS_DIR = path.join(emHome(), "skills");

// AI 产物区（manage_skill 工具写入），与用户手写区物理隔离
const MANAGED_SKILLS_DIR = path.join(emHome(), "managed-skills");

function projectSkillsDir(projectPath: string): string {
  return path.join(projectPath, ".easymint", "skills");
}

// ── Disabled skills list ───────────────────────────

const DISABLED_FILE = path.join(emHome(), "em-settings.json");

type SkillSettings = {
  policy?: "legacy" | "selective";
  importExternal?: boolean;
  choices?: Record<string, boolean>;
};
type SkillDisk = Record<string, unknown> & { skills?: SkillSettings };

function preferences(data: SkillDisk) {
  const hidden = readExternalField(data, "hiddenSkills");
  const legacy = data.skills?.policy !== "selective";
  const external = getPath(data, EM_PATH.skillsImportExternal) ?? data.importExternalSkills;
  return {
    legacy, discover: typeof external === "boolean" ? external : legacy,
    hidden: Array.isArray(hidden) ? hidden.filter((n): n is string => typeof n === "string") : [],
    choices: data.skills?.choices ?? {},
  };
}
function loadPreferences() {
  try {
    if (existsSync(DISABLED_FILE)) return preferences(JSON.parse(readFileSync(DISABLED_FILE, "utf8")));
  } catch { console.warn("[skills] 无法读取技能设置"); }
  return preferences({ skills: { policy: "selective" } });
}
let onCatalogChange: (projectPath?: string) => void = () => {};
export function onSkillCatalogChange(listener: typeof onCatalogChange) { onCatalogChange = listener; }



function changePreferences(edit: (data: SkillDisk, skills: SkillSettings) => void, projectPath?: string) {
  const release = lockConfigDirectory(emHome());
  try {
    const data: SkillDisk = existsSync(DISABLED_FILE) ? JSON.parse(readFileSync(DISABLED_FILE, "utf8")) : { skills: { policy: "selective" } };
    const previous = preferences(data);
    const skills = data.skills ??= {};
    skills.policy ??= "legacy";
    skills.importExternal = previous.discover;
    delete data.importExternalSkills;
    writeExternalField(data, "hiddenSkills", previous.hidden);
    edit(data, skills);
    atomicWrite(DISABLED_FILE, JSON.stringify(data, null, 2));
  } finally { release(); }
  onCatalogChange(projectPath);
}

export function restoreSkillDefaults() {
  changePreferences((_data, skills) => {
    skills.policy = "selective";
    skills.importExternal = false;
    skills.choices = Object.fromEntries(Object.entries(skills.choices ?? {}).filter(([key]) =>
      !key.startsWith("builtin:") && !key.startsWith("imported:")));
  });
}

function choiceKey(s: SkillManifest) {
  return s.source === "builtin" ? "builtin:" + s.name : s.source + ":" + path.resolve(s.nativeFile && path.basename(s.nativeFile) !== "SKILL.md" ? s.nativeFile : s.path);
}
const creationSkills = new Set(["creation-guide","creation-flow-intent","creation-flow-features","creation-flow-prototype","creation-flow-techspec","creation-flow-cost"]);
export function isGuidanceBranch(branch: readonly { type: string; customType?: string; details?: unknown; content?: unknown }[]) {
  return branch.some(entry => {
    if (entry.type !== "custom_message" || entry.customType !== "system_message") return false;
    const kind = (entry.details as {kind?:unknown} | undefined)?.kind;
    if (kind) return kind === "project-created" || kind === "direct-create";
    // Early versions persisted a custom system entry without structured details.
    return typeof entry.content === "string" && (entry.content.startsWith("[系统消息] 用户点击了「直接创建」项目") ||
      entry.content.startsWith("[系统消息] 项目已创建完毕。"));
  });
}

// ── 外部生态目录发现（imported 来源，对齐 oh-my-pi 的多 provider 思路） ────
// 只读发现：用户装过 Claude Code / Codex / Pi 生态的 skill、或项目带 GitHub Agent Skills
// 标准布局的 .github/skills/，EM 直接可用——零安装动作。优先级低于 EM authored 区。
interface ExternalSkillSource {
  resolve: (projectPath: string) => string;
  level: "global" | "project";
  /** 平台标识（界面徽章） */
  platform: "claude" | "codex" | "github" | "pi";
}

// 顺序 = 同 scope 内的同名优先级（首个胜出）；跨 scope 由 dedupeExternalSkills 让项目级胜出
const EXTERNAL_SOURCES: ExternalSkillSource[] = [
  { resolve: () => path.join(os.homedir(), ".claude", "skills"), level: "global", platform: "claude" },
  { resolve: () => path.join(os.homedir(), ".codex", "skills"), level: "global", platform: "codex" },
  // Pi 全局 skills 目录（agentDir/skills）；EM 的 agentDir 被重定向到 ~/.easymint/agent，
  // 故这里读的是原生 pi 自己的位置——只读，不写
  { resolve: () => path.join(os.homedir(), ".pi", "agent", "skills"), level: "global", platform: "pi" },
  { resolve: (p) => path.join(p, ".claude", "skills"), level: "project", platform: "claude" },
  { resolve: (p) => path.join(p, ".codex", "skills"), level: "project", platform: "codex" },
  // 项目级 .pi/ 是原生 pi 的配置目录（EM 的项目级目录是 .easymint/，两边隔离）
  { resolve: (p) => path.join(p, ".pi", "skills"), level: "project", platform: "pi" },
  { resolve: (p) => path.join(p, ".github", "skills"), level: "project", platform: "github" },
];

function parseFrontmatter(content: string): { description?: string; model?: string; disableModelInvocation?: boolean; body: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) return { body: content };
  const body = match[2]!.trim();
  try {
    const fields = parseYaml(match[1]!) as Record<string, unknown>;
    return {
      description: typeof fields?.description === "string" ? fields.description.trim() : undefined,
      model: typeof fields?.model === "string" ? fields.model.trim() : undefined,
      disableModelInvocation: fields?.["disable-model-invocation"] === true,
      body,
    };
  } catch {
    // Old managed skills used plain, unquoted values, even for "title: detail".
    const field = (key: string) => match[1]!.split("\n").find(line => line.startsWith(key + ":"))?.slice(key.length + 1).trim();
    return { body, description: field("description"), model: field("model"),
      disableModelInvocation: /^true(?:\s|$)/i.test(field("disable-model-invocation") ?? "") };
  }
}

type SkillMetadata = Pick<SkillManifest, "description" | "disableModelInvocation">;
const metadata = new Map<string, { stamp: string; value: SkillMetadata }>();
function readMetadata(file: string): SkillMetadata | undefined {
  try {
    const stat = statSync(file, { bigint: true });
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    const cached = metadata.get(file);
    if (cached?.stamp === stamp) return cached.value;
    const { description, disableModelInvocation } = parseFrontmatter(readFileSync(file, "utf8"));
    const value = { description: description || "(无描述)", disableModelInvocation };
    metadata.set(file, { stamp, value });
    return value;
  } catch {
    metadata.delete(file);
    return;
  }
}

// ── Scan ───────────────────────────────────────────

/** 扫一层目录（非递归，与 Pi/OMP/CC 一致）。
 *  seen: realpath 去重集合（跨目录软链指向同一实体时只保留一次，防重复注入）。
 *  importedFrom: 传入即标记外部来源平台。 */
function scanDir(
  dir: string,
  level: SkillManifest["level"],
  disabledList: string[],
  source: SkillManifest["source"],
  seen?: Set<string>,
  importedFrom?: string,
  include?: (name: string) => boolean,
): SkillManifest[] {
  if (!existsSync(dir)) return [];
  const results: SkillManifest[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      if (include && !include(entry)) continue;
      const entryPath = path.join(dir, entry);
      try { if (!statSync(entryPath).isDirectory()) continue; } catch { continue; }
      const skillFile = path.join(entryPath, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      // realpath 去重：软链/硬链指向同一目录时只算一个（OMP 同为 realpath 去重）
      let real = entryPath;
      try {
        real = realpathSync(entryPath);
      } catch {
        // 解析失败按原路径处理
      }
      if (seen) {
        if (seen.has(real)) continue;
        seen.add(real);
      }
      const fm = readMetadata(skillFile);
      if (!fm) continue;
      results.push({
        name: entry,
        disableModelInvocation: fm.disableModelInvocation,
        description: fm.description || "(无描述)",
        path: entryPath,
        level,
        source,
        enabled: !disabledList.includes(entry),
        ...(importedFrom ? { importedFrom } : {}),
      });
    }
  } catch {
    // Permission errors etc. — return what we have
  }
  return results;
}

/** 扫外部生态目录（imported）：用户/项目级的 CC、Codex、GitHub Agent Skills 布局 */
function scanExternalSkills(projectPath: string | undefined, disabled: string[], seen: Set<string>): SkillManifest[] {

  const results: SkillManifest[] = [];
  for (const src of EXTERNAL_SOURCES) {
    if (src.level === "project" && !projectPath) continue;
    const dir = src.resolve(projectPath ?? "");
    results.push(...scanDir(dir, src.level, disabled, "imported", seen, src.platform));
  }

  return results;
}

/** 扫 managed 根（非递归一层）。symlink 条目跳过——managed 区只认真实目录，防 escape。 */
export function scanManagedSkills(prefs = loadPreferences()): SkillManifest[] {
  if (!existsSync(MANAGED_SKILLS_DIR)) return [];
  const disabled = prefs.hidden;
  const results: SkillManifest[] = [];
  try {
    for (const entry of readdirSync(MANAGED_SKILLS_DIR)) {
      const entryPath = path.join(MANAGED_SKILLS_DIR, entry);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(entryPath);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      const skillFile = path.join(entryPath, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      const fm = readMetadata(skillFile);
      if (!fm) continue;
      results.push({
        name: entry,
        disableModelInvocation: fm.disableModelInvocation,
        description: fm.description || "(无描述)",
        path: entryPath,
        level: "global",
        source: "managed",
        enabled: !disabled.includes(entry),
        managedRoot: MANAGED_SKILLS_DIR,
      });
    }
  } catch {
    // Permission errors etc. — return what we have
  }
  for (const row of results) row.enabled = skillEnabled(row, prefs);
  return results;
}

function skillEnabled(row: SkillManifest, prefs: ReturnType<typeof preferences>) {
  const optional = row.source === "imported" || (row.source === "builtin" && !creationSkills.has(row.name));
  return prefs.choices[choiceKey(row)] ?? (!prefs.hidden.includes(row.name) && (!optional || prefs.legacy));
}

type NativeSkill = { name: string; filePath: string; description: string; disableModelInvocation?: boolean; sourceInfo?: { scope?: string } };
// The settings page displays the last SDK discovery for the project. Tool
// execution uses the actual session's snapshot, including in parallel workers.
const nativeCatalogs = new Map<string, NativeSkill[]>();
const sessionCatalogs = new WeakMap<object, { guided: boolean; native: NativeSkill[] }>();

export function skillsForInvocation(project: string | undefined, manager?: object) {
  const catalog = manager && sessionCatalogs.get(manager);
  return scanSkills(project, catalog?.guided ?? false, catalog?.native ?? []).filter(row => !row.shadowed);
}
function real(file: string) { try { return realpathSync(file); } catch { return path.resolve(file); } }
function catalogKey(project?: string) { return project ? path.resolve(project) : ""; }

export function scanSkills(projectPath?: string, guided = false, native = nativeCatalogs.get(catalogKey(projectPath)) ?? [], activeOnly = false): SkillManifest[] {
  const prefs = loadPreferences();
  const seen = new Set<string>();
  const rows = scanDir(getBuiltinSkillsDir(), "builtin", prefs.hidden, "builtin", seen, undefined,
    name => creationSkills.has(name) ? guided : !activeOnly ||
      (prefs.choices["builtin:" + name] ?? (prefs.legacy && !prefs.hidden.includes(name))));
  rows.push(...scanDir(GLOBAL_SKILLS_DIR, "global", prefs.hidden, "authored", seen));
  if (projectPath) rows.push(...scanDir(projectSkillsDir(projectPath), "project", prefs.hidden, "authored", seen));
  if (prefs.discover) rows.push(...scanExternalSkills(projectPath, prefs.hidden, seen));
  rows.push(...scanManagedSkills(prefs));
  const indexed = new Map<string, SkillManifest>();
  for (const row of rows) {
    const file = real(path.join(row.path, "SKILL.md"));
    if (!indexed.has(file)) indexed.set(file, row);
  }
  for (const item of native) {
    const file = real(item.filePath);
    let row = indexed.get(file);
    if (row?.native) continue;
    const external = EXTERNAL_SOURCES.find(src => (src.level === "global" || projectPath) &&
      path.resolve(item.filePath).startsWith(path.resolve(src.resolve(projectPath ?? "")) + path.sep));
    if (external && !prefs.discover && !row) continue;
    if (!row && path.dirname(path.dirname(file)) === getBuiltinSkillsDir()) continue;
    if (!row) {
      row = { name: item.name, description: item.description, path: path.dirname(item.filePath),
        level: external?.level ?? (item.sourceInfo?.scope === "project" ? "project" : "global"), source: external ? "imported" : "authored", importedFrom: external?.platform, enabled: true };
      indexed.set(file, row);
    }
    row.native = true;
    row.nativeFile = item.filePath;
    row.name = item.name;
    row.description = item.description;
    row.disableModelInvocation = !!(row.disableModelInvocation || item.disableModelInvocation);
  }
  const unique = [...indexed.values()];
  for (const row of unique) {
    row.enabled = skillEnabled(row, prefs);
  }
  // Prefer the enabled version. Keep other sources visible and independently configurable.
  dedupeByPriority(unique, row => (row.enabled && hasDescription(row) ? 0 : 100) +
    (row.native ? 0 : row.source === "builtin" && EM_SKILLS.includes(row.name) ? 1 :
      row.source === "managed" ? 10 : (row.source === "imported" ? 5 : 2) + LEVEL_PRIO[row.level]));
  return unique;
}

/** 名称比较键：大小写不敏感（与 findSkillByName 一致），避免 Foo / foo 各注入一份 */
function nameKey(s: { name: string }): string {
  return s.name.toLowerCase();
}

const LEVEL_PRIO: Record<SkillManifest["level"], number> = { project: 0, global: 1, builtin: 2 };

/** 同名只保留优先级最高（数值小）的一条，其余标 shadowed 保留在列表里——
 *  不静默丢弃：用户可见可处置（对齐外部条目的既有处置方式） */
function dedupeByPriority(list: SkillManifest[], prio: (s: SkillManifest) => number): void {
  const bestIdx = new Map<string, number>();
  list.forEach((s, i) => {
    const key = nameKey(s);
    const prev = bestIdx.get(key);
    if (prev === undefined) {
      bestIdx.set(key, i);
      return;
    }
    const winner = list[prev]!;
    if (prio(s) < prio(winner)) {
      bestIdx.set(key, i);
      list[prev] = { ...winner, shadowed: true };
    } else {
      list[i] = { ...s, shadowed: true };
    }
  });
}

/** EM 自家来源（builtin/global/project）同名去重：project > global > builtin
 *  （对齐 findSkillByName）；EM 核心内置恒最高，不被任何来源顶替 */
export function dedupeSelfSkills(list: SkillManifest[], protectedNames: Set<string>): void {
  dedupeByPriority(list, (s) => (protectedNames.has(s.name) ? -1 : LEVEL_PRIO[s.level]));
}

/** 外部生态同名去重：项目级优先于全局（对齐 Codex / Claude Code 官方「项目级覆盖全局」，
 *  也与 EM 自家规则一致）；同 scope 时保留扫描顺序在前者（claude > codex > github） */
export function dedupeExternalSkills(list: SkillManifest[]): void {
  dedupeByPriority(list, (s) => (s.level === "project" ? 0 : 1));
}

// ── Read detail ────────────────────────────────────

export function readSkill(skillPath: string, selected?: SkillManifest): SkillDetail | null {
  const sdkFile = selected ? selected.nativeFile === skillPath :
    [...nativeCatalogs.values()].some(items => items.some(item => item.filePath === skillPath));
  const skillFile = sdkFile ? skillPath : path.join(skillPath, "SKILL.md");
  if (sdkFile) skillPath = path.dirname(skillPath);
  if (!existsSync(skillFile)) return null;
  const raw = readFileSync(skillFile, "utf-8");
  const fm = parseFrontmatter(raw);
  if (selected) return { ...selected, body: fm.body, model: fm.model,
    disableModelInvocation: selected.disableModelInvocation || fm.disableModelInvocation };
  const name = path.basename(skillPath);
  const prefs = loadPreferences();
  const builtinDir = getBuiltinSkillsDir();
  let level: SkillManifest["level"] = "global";
  let source: SkillManifest["source"] = "authored";
  let importedFrom: string | undefined;
  if (skillPath.startsWith(builtinDir)) {
    level = "builtin";
    source = "builtin";
  } else if (skillPath.startsWith(MANAGED_SKILLS_DIR)) {
    level = "global";
    source = "managed";
  } else if (!skillPath.startsWith(GLOBAL_SKILLS_DIR)) {
    // 外部生态目录(~/.claude、~/.codex、项目 .claude/.codex/.github):与列表侧一致标注 imported
    const extGlobal = EXTERNAL_SOURCES.find((s) => s.level === "global" && skillPath.startsWith(s.resolve("")));
    const extProject = extGlobal ? undefined : EXTERNAL_SOURCES.find((s) => s.level === "project" && skillPath.includes(`${path.sep}.${s.platform}${path.sep}skills${path.sep}`));
    if (extGlobal) {
      level = "global";
      source = "imported";
      importedFrom = extGlobal.platform;
    } else if (extProject) {
      level = "project";
      source = "imported";
      importedFrom = extProject.platform;
    } else {
      level = "project";
    }
  }
  const detail: SkillDetail = {
    name,
    description: fm.description || "(无描述)",
    path: skillPath,
    level,
    source,
    ...(importedFrom ? { importedFrom } : {}),
    enabled: !prefs.hidden.includes(name),
    disableModelInvocation: fm.disableModelInvocation,
    model: fm.model,
    body: fm.body,
    ...(sdkFile ? { nativeFile: skillFile, native: true } : {}),
  };
  detail.enabled = skillEnabled(detail, prefs);
  return detail;
}

export function toggleSkill(name: string, enabled: boolean, skillPath?: string, projectPath?: string): void {
  const candidates = scanSkills(projectPath).filter(item => item.name === name);
  const row = skillPath ? candidates.find(item => item.path === skillPath || item.nativeFile === skillPath) : undefined;
  if (skillPath && !row) throw new Error("技能列表已变化，请刷新");
  changePreferences((data, skills) => {
    if (row) (skills.choices ??= {})[choiceKey(row)] = enabled;
    else {
      // v1.11 clients only supplied the name. Preserve that operation after
      // migration, including when a source-specific choice already exists.
      for (const item of candidates) (skills.choices ??= {})[choiceKey(item)] = enabled;
      const hidden = new Set(preferences(data).hidden);
      if (enabled) hidden.delete(name); else hidden.add(name);
      writeExternalField(data, "hiddenSkills", [...hidden]);
    }
  }, row && row.level === "project" ? projectPath : undefined);
}

// ── Managed skill writes（AI 产物区）────────────────

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SKILL_FILE_BYTES = 64 * 1024;

/** description 单行化：剥离控制字符/尖括号/反引号，防止 frontmatter 注入与提示词污染 */
function sanitizeDescription(desc: string): string {
  return desc
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/[<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/** body 不允许自带 frontmatter（系统生成），带则剥离首部块 */
function stripLeadingFrontmatter(body: string): string {
  return body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

/**
 * 写 managed 区（create 独占创建 / update 覆盖 / delete 递归删目录）。
 *
 * 安全约束：名称白名单字符集（含路径穿越免疫）；symlink 不跟随（root 目录与
 * SKILL.md 均校验为真实文件）；update 经临时文件 + rename 原子落盘（不截断
 * 共享 inode）；最终文件 ≤64KB；frontmatter 系统生成。
 *
 * 全程同步 fs 调用——单线程事件循环下天然串行，同名录写不会交错（无需锁）。
 */
export function writeManagedSkill(input: ManagedSkillInput, projectPath?: string): ManagedSkillResult {
  const { action, name } = input;
  if (!SKILL_NAME_RE.test(name)) {
    return { ok: false, error: "名称需匹配 [a-z0-9][a-z0-9-]{0,63}（小写字母/数字/连字符，≤64 字符）" };
  }
  if (lstatSafe(MANAGED_SKILLS_DIR)) {
    if (lstatSync(MANAGED_SKILLS_DIR).isSymbolicLink()) {
      return { ok: false, error: "managed-skills 根目录异常（symlink），拒绝写入" };
    }
  } else {
    mkdirSync(MANAGED_SKILLS_DIR, { recursive: true });
  }

  const skillDir = path.join(MANAGED_SKILLS_DIR, name);
  const skillFile = path.join(skillDir, "SKILL.md");

  if (action === "delete") {
    if (!existsSync(skillDir) && !lstatSafe(skillDir)) return { ok: false, error: `skill「${name}」不存在` };
    const st = lstatSync(skillDir);
    if (st.isSymbolicLink()) {
      unlinkSync(skillDir); // 只删链接本身，不动目标
    } else {
      rmSync(skillDir, { recursive: true });
    }
    onCatalogChange();
    return { ok: true };
  }

  if (action === "create") {
    if (creationSkills.has(name)) return { ok: false, shadowed: true, error: "与项目引导资源同名，请换名" };
    // 撞 authored/builtin 同名 → shadowed，磁盘零写入
    const clash = scanSkills(projectPath).find(
      (s) => s.name === name && s.source !== "managed" && !s.shadowed,
    );
    if (clash) {
      return { ok: false, shadowed: true, error: `与现有 ${clash.source} skill「${name}」同名，未写入。可使用其他名称` };
    }
    if (lstatSafe(skillDir)) return { ok: false, error: `skill「${name}」已存在于 managed 区` };
    const desc = sanitizeDescription(input.description || "");
    if (!desc) return { ok: false, error: "description 不能为空" };
    const body = stripLeadingFrontmatter(input.body || "");
    if (!body) return { ok: false, error: "body 不能为空" };
    const content = renderSkillFile(name, desc, body);
    if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_FILE_BYTES) {
      return { ok: false, error: `内容超限（>64KB），当前 ${Buffer.byteLength(content, "utf-8")} 字节` };
    }
    mkdirSync(skillDir);
    writeFileSync(skillFile, content);
    onCatalogChange();
    return { ok: true };
  }

  // update —— 只写 managed 区，永不触碰 authored
  if (input.description === undefined && input.body === undefined) {
    return { ok: false, error: "update 需至少提供 description 或 body" };
  }
  if (!lstatSafe(skillFile)) return { ok: false, error: `managed 区不存在 skill「${name}」（authored/builtin 不可由此更新）` };
  const st = lstatSync(skillFile);
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, error: "目标文件异常（symlink/非普通文件），拒绝覆盖" };
  if (lstatSync(skillDir).isSymbolicLink()) return { ok: false, error: "目标目录异常（symlink），拒绝写入" };

  const prev = parseFrontmatter(readFileSync(skillFile, "utf-8"));
  const desc = input.description !== undefined ? sanitizeDescription(input.description) : (prev.description || "");
  const body = input.body !== undefined ? stripLeadingFrontmatter(input.body) : prev.body;
  if (!desc) return { ok: false, error: "description 不能为空" };
  if (!body) return { ok: false, error: "body 不能为空" };
  const content = renderSkillFile(name, desc, body);
  if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_FILE_BYTES) {
    return { ok: false, error: `内容超限（>64KB），当前 ${Buffer.byteLength(content, "utf-8")} 字节` };
  }
  // 临时文件 + rename：原子替换目录项，不截断可能存在的硬链接共享 inode
  const tmp = path.join(skillDir, `.SKILL.md.tmp-${Date.now()}`);
  writeFileSync(tmp, content);
  renameSync(tmp, skillFile);
  onCatalogChange();
  return { ok: true };
}

/** existsSync 跟随 symlink；此处的"存在"以 lstat 为准（断链 symlink 也算存在，需显式处理） */
function lstatSafe(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function renderSkillFile(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;
}

// ── Lookup（供期 1 use_skill 工具复用）──────────────

/** 四来源合并查找：精确名优先，大小写不敏感兜底；project > global > builtin > managed，shadowed 排除 */
export function findSkillByName(name: string, projectPath?: string, guided = false): SkillManifest | null {
  const all = scanSkills(projectPath, guided).filter((s) => !s.shadowed);
  let pool = all.filter((s) => s.name === name);
  if (pool.length === 0) {
    const lower = name.toLowerCase();
    pool = all.filter((s) => s.name.toLowerCase() === lower);
  }
  if (pool.length === 0) return null;
  const prio = (s: SkillManifest): number => {
    const levelPrio = s.level === "project" ? 0 : s.level === "global" ? 1 : 2;
    return s.source === "managed" ? 3 + levelPrio : levelPrio;
  };
  return pool.sort((a, b) => prio(a) - prio(b))[0] ?? null;
}

// ── Delete（管理界面；builtin 拒删）─────────────────

/** 删除 skill 目录。只允许删已知 skill 根的直接子目录；内置不可删；symlink 只删链接本身。 */
export function deleteSkill(skillPath: string, projectPath?: string): { ok: boolean; error?: string } {
  const builtinDir = getBuiltinSkillsDir();
  const allowedRoots = [GLOBAL_SKILLS_DIR, MANAGED_SKILLS_DIR];
  if (projectPath) allowedRoots.push(projectSkillsDir(projectPath));
  const root = allowedRoots.find((r) => path.dirname(skillPath) === r);
  if (!root) {
    if (path.dirname(skillPath) === builtinDir) return { ok: false, error: "内置 skill 不可删除" };
    return { ok: false, error: "非 skill 目录，拒绝删除" };
  }
  if (!lstatSafe(skillPath)) return { ok: false, error: "目录不存在" };
  const st = lstatSync(skillPath);
  if (st.isSymbolicLink()) {
    unlinkSync(skillPath);
  } else if (st.isDirectory()) {
    rmSync(skillPath, { recursive: true });
  } else {
    return { ok: false, error: "目标不是 skill 目录" };
  }
  onCatalogChange();
  return { ok: true };
}


function getBuiltinSkillsDir(): string {
  // In packaged app: process.resourcesPath/skills
  // In dev: project root/resources/skills
  try {
    const rp = (process as { resourcesPath?: string }).resourcesPath;
    if (rp) {
      const p = path.join(rp, "skills");
      if (existsSync(p)) return p;
    }
  } catch { /* fall through */ }
  // Dev fallback: walk up from __dirname
  return path.join(getResourcesDir(), "skills");
}

/** Skills owned by EM — only injected as builtin, never installed to global. CC cannot see them.
 *  导出供测试断言（含各名字必须有对应资源目录）。 */
export const EM_SKILLS = [...creationSkills, "dev-docs", "ui-aesthetic", "ui-ux-pro-max", "untrusted-source-check", "brand-tokens"];

// buildSkillsPrompt 已退役（期 1b）：skill 注入收敛到 Pi 原生 <available_skills>，
// 四来源经 pi-session 的 skillsOverride 并入（authored/managed 不在 Pi 扫描路径）。

/** 是否具备可用描述（无描述的不进会话 skill 列表，避免噪声） */
function hasDescription(s: SkillManifest): boolean {
  return !!s.description && s.description.trim().length > 0 && s.description !== "(无描述)";
}

/** EM SkillManifest → Pi Skill（结构化字面量满足 SDK 接口；source 标注来源便于诊断） */
export function toPiSkill(s: SkillManifest) {
  const filePath = path.join(s.path, "SKILL.md");
  return {
    name: s.name,
    description: s.description,
    filePath,
    baseDir: s.path,
    sourceInfo: {
      path: filePath,
      source: s.source === "managed" ? "easymint-managed" : "easymint",
      scope: s.level === "project" ? ("project" as const) : ("user" as const),
      origin: "top-level" as const,
    },
    disableModelInvocation: !!s.disableModelInvocation,
  };
}

/** skillsOverride 合并体：EM 四来源（启用、非 shadow）并入 Pi 原生发现，原生同名优先。
 *  缺 description 的不注入——无描述模型无法判断何时用，属噪声（对齐 OMP requireDescription）；
 *  管理界面仍列出并标注，供用户补全后自动恢复。 */
export function mergeIntoPiSkills(projectPath: string | undefined, baseSkills: Array<{ name: string }>, guided = false): ReturnType<typeof toPiSkill>[] {
  const seen = new Set(baseSkills.map(nameKey));
  return scanSkills(projectPath, guided, [])
    .filter((s) => s.enabled && !s.shadowed && !seen.has(nameKey(s)) && hasDescription(s))
    .map(toPiSkill);
}

/** Use Pi's original object for native skills, including package metadata and invocation flags. */
export function sessionSkills<T extends NativeSkill>(project: string, base: T[], guided: boolean, remember = true, manager?: object) {
  if (manager) sessionCatalogs.set(manager, { guided, native: base });
  if (remember) nativeCatalogs.set(catalogKey(project), base);
  const active = scanSkills(project, guided, base, true).filter(row => row.enabled && !row.shadowed && hasDescription(row));
  const native = new Map(active.flatMap(row => row.nativeFile ? [[real(row.nativeFile), row] as const] : []));
  const emitted = new Set<string>();
  const kept = base.filter(skill => {
    const file = real(skill.filePath);
    if (!native.has(file) || emitted.has(file)) return false;
    emitted.add(file);
    return true;
  }).map(skill => native.get(real(skill.filePath))?.disableModelInvocation && !skill.disableModelInvocation
    ? { ...skill, disableModelInvocation: true } : skill);
  return [...kept, ...active.filter(row => !row.native).map(toPiSkill)];
}

// ── Skill 导入（粘贴链接/目录 → 校验 → 拷入 authored 区） ────

import { execFileSync } from "node:child_process";

/** skill 目录名规范（与 managed 写入一致） */
const SKILL_DIR_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface SkillImportResult {
  ok: boolean;
  error?: string;
  name?: string;
  path?: string;
}

/** 从本地目录导入：校验 SKILL.md → 拷入 ~/.easymint/skills/<name>/（一层目录规范） */
export function importSkillFromDir(sourceDir: string, opts?: { name?: string; overwrite?: boolean }): SkillImportResult {
  const src = path.resolve(sourceDir.replace(/^~/, os.homedir()));
  const skillFile = path.join(src, "SKILL.md");
  if (!existsSync(skillFile)) {
    return { ok: false, error: "目录里没有 SKILL.md：" + src + "（外部 skill 需为「目录/SKILL.md」结构）" };
  }
  const name = (opts?.name || path.basename(src)).trim();
  if (!SKILL_DIR_NAME_RE.test(name)) {
    return { ok: false, error: "skill 名称不合法：「" + name + "」（需小写字母/数字/连字符）" };
  }
  // EM 内置核心同名：导入后恒被内置版本遮蔽（界面看不到、会话用不上），直接拦下
  if (EM_SKILLS.includes(name)) {
    return { ok: false, error: "「" + name + "」与 EM 内置核心 skill 同名，导入后会被遮蔽——请换名" };
  }
  const dest = path.join(GLOBAL_SKILLS_DIR, name);
  if (existsSync(dest) && !opts?.overwrite) {
    return { ok: false, error: "skill「" + name + "」已存在（覆盖请显式确认）" };
  }
  try {
    mkdirSync(dest, { recursive: true });
    cpSync(src, dest, { recursive: true, force: true });
    onCatalogChange();
    return { ok: true, name, path: dest };
  } catch (e) {
    return { ok: false, error: "拷贝失败：" + (e as Error).message };
  }
}

/** 从 GitHub/GitLab/Gitee 仓库导入：--depth 1 clone 到临时目录 → 定位 SKILL.md（根或一层子目录）→ 拷入。
 *  安全：只拷贝文件，不执行仓库内任何脚本。 */
export function importSkillFromUrl(url: string, opts?: { name?: string; overwrite?: boolean }): SkillImportResult {
  const u = url.trim();
  if (!/^https:\/\/(github\.com|gitlab\.com|gitee\.com)\//i.test(u)) {
    return { ok: false, error: "目前支持 GitHub / GitLab / Gitee 仓库链接（https）" };
  }
  const tmp = path.join(os.tmpdir(), "em-skill-import-" + Date.now());
  try {
    const runtime = bundledWindowsToolchain();
    execFileSync(runtime?.git ?? "git", ["clone", "--depth", "1", u, tmp], { timeout: 120_000, stdio: "pipe", windowsHide: true, env: runtime ? windowsToolchainEnvironment(process.env, runtime) : undefined });
    rmSync(path.join(tmp, ".git"), { recursive: true, force: true }); // 仓库元数据不进 skill 目录
    if (existsSync(path.join(tmp, "SKILL.md"))) {
      return importSkillFromDir(tmp, { ...opts, name: opts?.name || path.basename(u).replace(/\.git$/, "") });
    }
    for (const entry of readdirSync(tmp)) {
      const sub = path.join(tmp, entry);
      if (statSync(sub).isDirectory() && existsSync(path.join(sub, "SKILL.md"))) {
        return importSkillFromDir(sub, { ...opts, name: opts?.name || entry });
      }
    }
    return { ok: false, error: "仓库里没找到 SKILL.md（根目录或一层子目录）——它可能不是标准 skill 仓库" };
  } catch (e) {
    return { ok: false, error: "clone 失败（检查网络/链接）：" + (e as Error).message };
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
