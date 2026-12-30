import { DEFAULT_CONTEXT_THRESHOLD } from "../../shared/platform-presets";
import {readMiBoComposerGlow,type MiBoComposerGlow} from "../../shared/mibo-composer-appearance";
import { parseMemorySettings, type MemorySettings } from "../../shared/memory";
import type {ProjectRuleOwnership} from "./project-rule-files";
import { parseNativeAiSettings, type NativeAiSettings } from "../../shared/native-ai";
import { WEB_ACCESS_PROVIDERS, type WebAccessChange, type WebAccessSettings } from "../../shared/web-access";
import fs from "fs";
import { normalizeUiLanguage, type UiLanguage } from "../../shared/i18n/locale";
import path from "path";
import type { ProviderConfig, ApiProvidersData } from "../../shared/platform-presets";
import { resolveHome, emHome } from "../utils/paths";
import { dropLegacyEncryptedApiKeys, dropLegacyEncryptedProviderKeys } from "./settings-legacy";
import { LEGACY_PERMISSION_MODE_ALIASES, type PermissionMode } from "./permission/execution-context";
import { atomicWrite, lockConfigDirectory } from "./native-config-storage";
import { editChatAvatar, readChatAvatar, type MiBoChatAvatarEdit } from "../../shared/mibo-chat-avatar";
import { EM_PATH, SETTINGS_FIELDS, PROJECTED_FIELDS, WEB_ACCESS_KEY_PATHS, apiKeysFromDisk, applyApiKeysToDisk, deletePath, flattenEmSettings, getPath, readWebAccessSettings, setPath } from "./em-settings-schema";

/** 磁盘上的旧权限模式值归一到新三档（`restricted` / `sandbox` → `readonly`）。 */
function normalizeStoredPermissionMode(raw: unknown): PermissionMode {
  if (raw === "full" || raw === "readonly" || raw === "standard") return raw;
  return typeof raw === "string" ? (LEGACY_PERMISSION_MODE_ALIASES[raw] ?? "standard") : "standard";
}

export const DATA_DIR = emHome();

// ── 多平台 API 供应商配置 ──────────────────────
// 类型定义见 app/shared/platform-presets.ts

export type { ProviderConfig, ApiProvidersData };

// ───────────────────────────────────────────────

interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
  status: "setup" | "development" | "completed";
  description: string;
  creationKind?: "blank";
  /** 新空项目创建时的自动记录选择；导入已有目录不自动接管旧记录。 */
  autoMemoryRecords?: boolean;
  creationRules?:ProjectRuleOwnership;
}

export interface Settings {
  nativeAi?: NativeAiSettings;
  linkBrowser?: "internal" | "system";
  uiLanguage?: UiLanguage;
  /** Hide the close-to-tray notice after the user explicitly acknowledges it. */
  closeToTrayNoticeDismissed?: boolean;
  nativeConfigMigration?: { migratedAt: string; duplicateConfigIds: string[] };
  defaultProjectDir: string;
  model?: string;
  availableModels?: string[];
  apiKeys?: Record<string, string>;
  /** 允许 AI 在会话中写 managed skill 区（manage_skill 工具注册开关，D8 默认关闭） */
  manageSkillEnabled?: boolean;
  /** 记忆总开关、后台整理开关与最近一次开启的捕获边界。 */
  memory?: MemorySettings;
  /** 发现外部生态 skill 目录（~/.claude/skills、<p>/.github/skills 等，只读发现，默认开启） */
  importExternalSkills?: boolean;
  lastProjectId?: string;
  setupComplete?: boolean;
  contextThreshold?: number;
  /** 全局聊天思考等级(仅作为新聊天会话的初始默认,不控制 agent/task) */
  chatThinkingLevel?: string;
  /** 全局默认权限模式(仅作为新聊天会话的初始默认,可临时切回) */
  chatPermissionMode?: PermissionMode;
  /**
   * Linux 兜底：关闭沙盒运行（系统依赖 bwrap/socat/rg 装不上时的逃生通道）。
   * 政策：优先引导安装依赖，实在装不了才用它；仅 Linux 生效，见 sandbox/manager.isSandboxBypassed。
   */
  sandboxDisabled?: boolean;
  /** 旧版聊天字号级别(1-6,默认 3;仅兼容读取,新版本用 chatFontScale) */
  chatFontLevel?: number;
  /** 聊天字号缩放系数(0.9-1.3,默认 1):消息内容字号 */
  chatFontScale?: number;
  showProjectChatIdentity?: boolean;
  /** UI 界面字号缩放系数(0.9-1.3,默认 1) */
  uiFontScale?: number;
  /** 状态指示光效:输入卡片光效预设 */
  glowEffect?: "orbit" | "slide" | "breathe" | "off";
  miboComposerGlow?: MiBoComposerGlow;
  /** 光效颜色模式:单色(solid)/多色(multi) */
  glowColorMode?: "solid" | "multi";
  /** 光效单色(亮色模式) */
  glowColorLight?: string;
  /** 光效单色(暗色模式) */
  glowColorDark?: string;
  /** 多色流光分组(亮色模式;最多 5 组,单次启用一组) */
  glowGroupsLight?: GlowColorGroup[];
  /** 多色流光分组(暗色模式) */
  glowGroupsDark?: GlowColorGroup[];
  /** 当前启用的流光分组 id(亮色模式) */
  activeGlowGroupLight?: string;
  /** 当前启用的流光分组 id(暗色模式) */
  activeGlowGroupDark?: string;
  /** Mint 状态文本样式:单色/流光 */
  statusTextStyle?: "solid" | "shimmer";
  statusColorLight?: string;
  statusColorDark?: string;
  /** 状态流光分组(亮色模式;内置「默认」不可删 + 自定义 ≤4) */
  statusTextGroupsLight?: GlowColorGroup[];
  /** 状态流光分组(暗色模式) */
  statusTextGroupsDark?: GlowColorGroup[];
  /** 当前启用的状态流光分组 id(亮色模式) */
  activeStatusGroupLight?: string;
  /** 当前启用的状态流光分组 id(暗色模式) */
  activeStatusGroupDark?: string;
  apiProviders?: ApiProvidersData;
  /** extraModels 参数显式化迁移已完成(一次性;标记后新条目不再按旧逻辑推断参数) */
  modelParamsMigrated?: boolean;
  /** 模型身份迁移已完成(一次性:旧 id=显示名 + alias=请求标识 → 新 id=请求标识 + name=显示名) */
  modelIdentityMigrated?: boolean;
  /**
   * 手机 App 通道（47778 加密 WS）开关。默认开启——老用户机器上已有配对设备，
   * 默认关掉会表现为「手机突然连不上」。关闭时真正 close 监听，端口被释放。
   */
  mobileAppEnabled?: boolean;
  /** 是否已关闭或使用过连接手机指引。 */
  mobileConnectionGuideDismissed?: boolean;
  /** 手机 App 通道端口（默认 47778）。改端口后已配对的手机会连不上，需要重新配对。 */
  mobileAppPort?: number;
  /** 手机浏览器访问：静态 HTTP 服务开关（默认关闭，C5） */
  mobileWebEnabled?: boolean;
  /** 手机浏览器访问：HTTP 服务端口（默认 47779，范围 1024-65535，C5） */
  mobileWebPort?: number;
}

/** 多色流光分组:一组命名色彩组合 */
export interface GlowColorGroup {
  id: string;
  name: string;
  colors: string[];
  /** 内置默认组标记(不可删除) */
  isBuiltin?: boolean;
}

/** 内置默认组 id(亮/暗各一) */
export const BUILTIN_GLOW_GROUP_LIGHT_ID = "glow-builtin-light";
export const BUILTIN_GLOW_GROUP_DARK_ID = "glow-builtin-dark";
/** 内置默认状态流光组 id(亮/暗各一) */
export const BUILTIN_STATUS_GROUP_LIGHT_ID = "status-builtin-light";
export const BUILTIN_STATUS_GROUP_DARK_ID = "status-builtin-dark";

/** 内置默认光效组(代码常量,不落盘;原状态栏流光配色,光效功能前方案) */
export const BUILTIN_GLOW_GROUPS = {
  light: { id: BUILTIN_GLOW_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_GLOW_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 内置默认状态流光组(代码常量,不落盘) */
export const BUILTIN_STATUS_GROUPS = {
  light: { id: BUILTIN_STATUS_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_STATUS_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 第一版环绕流光配色(自定义 1 预置组):亮=主题绿 #16a34a / 暗=浅灰 #cccccc(旧暗色 accent,黑灰科技感) */
export const V1_GLOW_GROUPS = {
  light: { id: "glow-custom-v1", name: "自定义 1", colors: ["#16a34a"] },
  dark: { id: "glow-custom-v1-dark", name: "自定义 1", colors: ["#cccccc"] },
} as const satisfies Record<string, GlowColorGroup>;

/**
 * 合并分组:内置组(代码常量) + 文件自定义组。
 * 无自定义组时可选预置 v1 组(光效专属「自定义 1」);active 失效时回退内置组。
 */
export function mergeGlowGroups(
  builtin: GlowColorGroup,
  saved: GlowColorGroup[] | undefined,
  activeKey: string | undefined,
  v1?: GlowColorGroup
): { groups: GlowColorGroup[]; activeId: string } {
  const groups = [builtin, ...(saved && saved.length > 0 ? saved : v1 ? [v1] : [])];
  const activeId = activeKey && groups.some((g) => g.id === activeKey) ? activeKey : builtin.id;
  return { groups, activeId };
}

const EM_DEFAULTS = {
  // Existing installations without policy metadata retain their original defaults.
  skills: { policy: "selective", importExternal: false },
  setupComplete: false,
  defaultProjectDir: "~/EasyMintProject",
  contextThreshold: DEFAULT_CONTEXT_THRESHOLD,
  sandboxDisabled: false,
};

/**
 * 已下线功能在 em-settings.json 里的落盘残留。
 *
 * 功能移除时只删了代码：本文件写入走「先读旧文件、再覆盖已知字段」（见 writeEmSettings），
 * 未知字段会被原样带下去，于是这些字段在磁盘上一直存活，且全仓（含 origin/main）零引用。
 * 逐组依据（各组均已按「全仓 + origin/main 零引用、且功能实现本身已删除」核实）：
 * `builtinTools` 能力判据只看 key、`showThinking`/`showToolUse` 显示开关移除、
 * `terminalFontSize` 是 xterm 残留、`context1M` 废弃、旧字号四项与旧光效六项分别由
 * chatFontScale / glowGroups 取代、多 Agent 分组五项对应实现已全删。
 * 写入时统一剔除——用户升级后随首次保存设置自动清干净。
 */
const OBSOLETE_EM_FIELDS = [
  "builtinTools", "showThinking", "showToolUse", "terminalFontSize", "claudePath", "context1M",
  "chatFontSize", "chatListFontSize", "chatBubbleFontSize", "chatDetailFontSize",
  "glowThickness", "glowSpeed", "glowTailWidth", "glowTravel", "glowOrbitFade", "glowOrbitBlur",
  "maxGroupAgents", "groupForwardStrategy", "groupInjectMode", "maxForwardDepth", "groupPresets",
];

/**
 * 与原写入语义一致：undefined / 空字符串 / 空数组视为「无值」，不覆盖磁盘既有值。
 *
 * ⚠️ `GROUP_ARRAY_KEYS` 那四个分组数组**不适用**——它们的空数组是「用户把自定义组全删了」
 * 这一有效状态，跳过写入会让磁盘上的旧分组在下次启动复活（见 `writeEmSettings`）。
 */
const isEmptyValue = (value: unknown): boolean =>
  value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** 这四个是「内置组 + 自定义组」的合并结果，落盘只保留自定义组（内置组是代码常量，防误改）。 */
const GROUP_ARRAY_KEYS = new Set(["glowGroupsLight", "glowGroupsDark", "statusTextGroupsLight", "statusTextGroupsDark"]);

type NativeSettingsView = Pick<Settings, "apiProviders" | "chatThinkingLevel" | "model" | "availableModels">;
const nativeViews = new Map<string, () => NativeSettingsView>();
export function registerNativeSettingsView(dataDir: string, read: () => NativeSettingsView): void {
  nativeViews.set(dataDir, read);
}

function applyWebAccessChange(data: Record<string, unknown>, previous: WebAccessSettings, change: WebAccessChange) {
  if (change.action === "select") {
    setPath(data, EM_PATH.capabilityWebFetchProvider, previous.fetchProvider);
    setPath(data, EM_PATH.capabilityWebProvider, change.provider);
  } else if (change.action === "selectFetch") {
    setPath(data, EM_PATH.capabilityWebFetchProvider, change.provider);
  } else if (change.provider === "tavily") {
    const keys = { ...data.apiKeys as Record<string, string> | undefined, ...apiKeysFromDisk(data) };
    applyApiKeysToDisk(data, { ...keys, TAVILY_API_KEY: change.key.trim() });
    deletePath(data, "apiKeys");
  } else if (change.key.trim()) {
    setPath(data, WEB_ACCESS_KEY_PATHS[change.provider], change.key.trim());
  } else {
    deletePath(data, WEB_ACCESS_KEY_PATHS[change.provider]);
  }
}

function sessionThreshold(disk: Record<string, unknown>): number {
  const value = getPath(disk, EM_PATH.sessionCompactThreshold) ?? disk.contextThreshold;
  // Older versions persisted 75 on unrelated saves. Preserve an explicit 75 in v2.
  if (value === 75 && !getPath(disk, EM_PATH.sessionCompactThresholdVersion)) return DEFAULT_CONTEXT_THRESHOLD;
  return typeof value === "number" && value >= 60 && value <= 85 ? value : DEFAULT_CONTEXT_THRESHOLD;
}

export class Store {
  private dataDir: string;
  private projectsPath: string;
  private emSettingsPath: string;
  constructor(baseDir?: string, private readonly modelDataDir?: string) {
    this.dataDir = baseDir ?? DATA_DIR;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.projectsPath = path.join(this.dataDir, "projects.json");
    this.emSettingsPath = path.join(this.dataDir, "em-settings.json");
    this.ensureFiles();
  }

  getDataDir(): string { return this.dataDir; }
  get useMintModelDefaults(): boolean { return !this.modelDataDir; }
  getModelDataDir(): string { return this.modelDataDir ?? this.dataDir; }

  private ensureFiles(): void {
    // 快路径：文件都在时不加锁——Store 会被多处构造（pi-init 的默认参数、IPC 默认值），
    // 每次构造都 lock+unlock 一次 proper-lockfile 是无谓的磁盘 IO
    if (fs.existsSync(this.projectsPath) && fs.existsSync(this.emSettingsPath)) return;
    const release = lockConfigDirectory(this.dataDir);
    try {
      // 锁内复查（两个进程同时构造时避免 TOCTOU）
      if (!fs.existsSync(this.projectsPath)) atomicWrite(this.projectsPath, JSON.stringify({ projects: [] }, null, 2));
      if (!fs.existsSync(this.emSettingsPath)) atomicWrite(this.emSettingsPath, JSON.stringify(EM_DEFAULTS, null, 2));
    } finally { release(); }
  }

  getProjects(): Project[] {
    try {
      if (!fs.existsSync(this.projectsPath)) return [];
      const raw = fs.readFileSync(this.projectsPath, "utf-8");
      const data = JSON.parse(raw);
      return Array.isArray(data.projects) ? data.projects : [];
    } catch (e) {
      console.error("[store] 读取 projects.json 失败:", (e as Error).message);
      return [];
    }
  }

  saveProjects(projects: Project[]): void {
    const release = lockConfigDirectory(this.dataDir);
    try { atomicWrite(this.projectsPath, JSON.stringify({ projects }, null, 2)); }
    finally { release(); }
  }

  updateProject(id: string, patch: { name?: string; path?: string }): Project | undefined {
    const projects = this.getProjects();
    const idx = projects.findIndex((p) => p.id === id);
    const project = projects[idx];
    if (!project) return undefined;
    projects[idx] = { ...project, ...patch, lastOpenedAt: new Date().toISOString() };
    this.saveProjects(projects);
    return projects[idx];
  }

  private readEmSettings(): Record<string, unknown> {
    let data: Record<string, unknown> = {};
    if (fs.existsSync(this.emSettingsPath)) {
      try { data = JSON.parse(fs.readFileSync(this.emSettingsPath, "utf-8")); }
      catch { console.error("[store] 解析 em-settings.json 失败。"); }
    }
    return data;
  }

  getVoiceInputKey(): string | undefined {
    const key = getPath(this.readEmSettings(), EM_PATH.capabilityVoiceApiKey);
    return typeof key === "string" && key.trim() ? key.trim() : undefined;
  }

  getWebAccessSettings(): WebAccessSettings {
    return readWebAccessSettings(this.readEmSettings());
  }

  updateWebAccessSettings(change: WebAccessChange): { settings: WebAccessSettings; availabilityChanged: boolean } {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data: Record<string, unknown> = JSON.parse(fs.readFileSync(this.emSettingsPath, "utf-8"));
      const previous = readWebAccessSettings(data);
      applyWebAccessChange(data, previous, change);
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
      const settings = readWebAccessSettings(data);
      // Keys and providers are read at execution. Only an explicit fetch toggle
      // changes the declarations, so saving a key need not rebuild the session.
      const availabilityChanged = (previous.fetchProvider === "off") !== (settings.fetchProvider === "off");
      return { settings, availabilityChanged };
    } finally { release(); }
  }

  /** Preserve the last good configuration if another client saved after the caller loaded the configuration. */
  saveHostWebAccess(expected: WebAccessSettings, next: WebAccessSettings): boolean {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data: Record<string, unknown> = JSON.parse(fs.readFileSync(this.emSettingsPath, "utf-8"));
      const current = readWebAccessSettings(data);
      if (current.provider !== expected.provider || current.fetchProvider !== expected.fetchProvider ||
          WEB_ACCESS_PROVIDERS.some(provider => current.keys[provider] !== expected.keys[provider])) return false;
      setPath(data, EM_PATH.capabilityWebProvider, next.provider);
      setPath(data, EM_PATH.capabilityWebFetchProvider, next.fetchProvider);
      for (const provider of WEB_ACCESS_PROVIDERS) {
        if (current.keys[provider] !== next.keys[provider]) {
          applyWebAccessChange(data, current, { action: "saveKey", provider, key: next.keys[provider] });
        }
      }
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
      return true;
    } finally { release(); }
  }

  readMiBoChatAvatar() {
    return readChatAvatar(getPath(this.readEmSettings(), EM_PATH.miboChatAvatar));
  }

  editMiBoChatAvatar(change: MiBoChatAvatarEdit) {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data = this.readEmSettings();
      const next = editChatAvatar(readChatAvatar(getPath(data, EM_PATH.miboChatAvatar)),change);
      setPath(data, EM_PATH.miboChatAvatar,next);
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
      return next;
    } finally { release(); }
  }

  readMiBoDesktopCompanion(): unknown {
    return getPath(this.readEmSettings(), EM_PATH.desktopCompanion);
  }

  saveMiBoDesktopCompanion(preferences: import("../../shared/mibo-desktop-companion").MiBoDesktopCompanionPreferences): void {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data = this.readEmSettings();
      setPath(data, EM_PATH.desktopCompanion, preferences);
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
    } finally { release(); }
  }

  saveVoiceInputKey(key: string): void {
    // Speech credentials stay out of settings:get and out of the MCP environment pool.
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data: Record<string, unknown> = JSON.parse(fs.readFileSync(this.emSettingsPath, "utf-8"));
      if (key) setPath(data, EM_PATH.capabilityVoiceApiKey, key);
      else deletePath(data, EM_PATH.capabilityVoiceApiKey);
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
    } finally { release(); }
  }

  // Called at model boundaries. Avoid materializing unrelated provider settings.
  getContextThreshold(): number {
    return sessionThreshold(this.readEmSettings());
  }

  getSettings(): Settings {
    // 磁盘是分组结构：先按 SETTINGS_FIELDS 展平成内存键（含旧扁平结构兜底），再叠加原生配置投影。
    const disk = this.readEmSettings();
    const emData: Record<string, unknown> = { ...flattenEmSettings(disk), ...nativeViews.get(this.getModelDataDir())?.() };
    return {
      uiLanguage: normalizeUiLanguage(emData.uiLanguage),
      linkBrowser: emData.linkBrowser === "system" ? "system" : "internal",
      closeToTrayNoticeDismissed: emData.closeToTrayNoticeDismissed === true,
      nativeAi: parseNativeAiSettings(emData.nativeAi),
      nativeConfigMigration: emData.nativeConfigMigration as Settings["nativeConfigMigration"],
      defaultProjectDir: resolveHome((emData.defaultProjectDir as string) || EM_DEFAULTS.defaultProjectDir),
      model: (emData.model as string) || undefined,
      availableModels: (emData.availableModels as string[]) || undefined,
      apiKeys: dropLegacyEncryptedApiKeys(emData.apiKeys as Record<string, string> | undefined),
      manageSkillEnabled: emData.manageSkillEnabled as boolean | undefined,
        memory: parseMemorySettings(emData.memory),
      importExternalSkills: emData.importExternalSkills as boolean | undefined,
      setupComplete: emData.setupComplete as boolean | undefined,
      lastProjectId: emData.lastProjectId as string | undefined,
      contextThreshold: sessionThreshold(disk),
      sandboxDisabled: Boolean(emData.sandboxDisabled),
      chatThinkingLevel: (emData.chatThinkingLevel as string) ?? "medium",
      chatPermissionMode: normalizeStoredPermissionMode(emData.chatPermissionMode),
      chatFontLevel: (emData.chatFontLevel as number) ?? 3,
      // chatFontScale 不兜底:老用户磁盘无此字段时须返回 undefined,
      // 前端 loadFromElectron 才能走 LEGACY_CHAT_FONT_SCALE 旧级别迁移(?? 1 会吞掉迁移)
      showProjectChatIdentity: emData.showProjectChatIdentity !== false,
      chatFontScale: emData.chatFontScale as number | undefined,
      uiFontScale: (emData.uiFontScale as number) ?? 1,
      glowEffect: (emData.glowEffect as "orbit" | "slide" | "breathe" | "off") ?? "orbit",
      miboComposerGlow:emData.miboComposerGlow===undefined?undefined:readMiBoComposerGlow(emData.miboComposerGlow),
      glowColorMode: (emData.glowColorMode as "solid" | "multi") ?? "multi",
      glowColorLight: (emData.glowColorLight as string) || "#16a34a",
      glowColorDark: (emData.glowColorDark as string) || "#4ade80",
      // 光效分组:内置组(代码常量) + 文件自定义组(无则预置 V1「自定义 1」)
      ...(() => {
        const light = mergeGlowGroups(BUILTIN_GLOW_GROUPS.light, emData.glowGroupsLight as GlowColorGroup[], emData.activeGlowGroupLight as string, V1_GLOW_GROUPS.light);
        const dark = mergeGlowGroups(BUILTIN_GLOW_GROUPS.dark, emData.glowGroupsDark as GlowColorGroup[], emData.activeGlowGroupDark as string, V1_GLOW_GROUPS.dark);
        return {
          glowGroupsLight: light.groups,
          glowGroupsDark: dark.groups,
          activeGlowGroupLight: light.activeId,
          activeGlowGroupDark: dark.activeId,
        };
      })(),
      statusTextStyle: (emData.statusTextStyle as "solid" | "shimmer") ?? "shimmer",
      statusColorLight: (emData.statusColorLight as string) || "#16a34a",
      statusColorDark: (emData.statusColorDark as string) || "#4ade80",
      // 状态流光分组:内置组(代码常量) + 文件自定义组
      ...(() => {
        const light = mergeGlowGroups(BUILTIN_STATUS_GROUPS.light, emData.statusTextGroupsLight as GlowColorGroup[], emData.activeStatusGroupLight as string);
        const dark = mergeGlowGroups(BUILTIN_STATUS_GROUPS.dark, emData.statusTextGroupsDark as GlowColorGroup[], emData.activeStatusGroupDark as string);
        return {
          statusTextGroupsLight: light.groups,
          statusTextGroupsDark: dark.groups,
          activeStatusGroupLight: light.activeId,
          activeStatusGroupDark: dark.activeId,
        };
      })(),
      apiProviders: dropLegacyEncryptedProviderKeys(emData.apiProviders as ApiProvidersData | undefined),
      modelParamsMigrated: emData.modelParamsMigrated as boolean | undefined,
      modelIdentityMigrated: emData.modelIdentityMigrated as boolean | undefined,
      mobileAppEnabled: (emData.mobileAppEnabled as boolean) ?? true,
      mobileConnectionGuideDismissed: emData.mobileConnectionGuideDismissed === true,
      mobileAppPort: (emData.mobileAppPort as number) ?? 47_778,
      mobileWebEnabled: (emData.mobileWebEnabled as boolean) ?? false,
      mobileWebPort: (emData.mobileWebPort as number) ?? 47_779,
    };
  }

  getLastProjectId(): string | null {
    return this.getSettings().lastProjectId ?? null;
  }

  /**
   * 记录当前项目，并顺带刷新它在 projects.json 里的 lastOpenedAt（「打开项目」弹窗按此排序）。
   * 合并写在同一个方法里是因为**所有打开项目的入口最终都收敛到这里**：
   * 弹窗选中/切换项目 → 渲染层 settings:set-last-project；新窗口打开 → window:open-project。
   * 单开一条 project:touch IPC 等于让两个入口各写一次同一件事。
   */
  setLastProjectId(projectId: string): void {
    const s = this.getSettings();
    s.lastProjectId = projectId;
    this.writeEmSettings(s);
    this.touchProject(projectId);
  }

  /** 刷新项目最近打开时间。项目已不在列表中（被删/被过滤）时静默跳过。 */
  private touchProject(id: string): void {
    const projects = this.getProjects();
    const idx = projects.findIndex((p) => p.id === id);
    const project = projects[idx];
    if (!project) return;
    projects[idx] = { ...project, lastOpenedAt: new Date().toISOString() };
    this.saveProjects(projects);
  }

  /**
   * 把 EM 设置写回 `em-settings.json`（分组结构，路径见 em-settings-schema）。
   *
   * 与其它写入点的协作约定：
   * - **保留未识别字段**：`skills.hidden` / `mcp.approved` / `sandbox.extraDomains` 由外部模块直写，
   *   不在本表内，靠这里「先读旧文件」原样带下去，不能被抹掉。
   * - **清掉旧扁平键**：结构迁移把老字段搬到新位置后，这里顺手删除同名旧键——读侧虽有兜底，
   *   但新旧并存会让「哪份才是准的」不可判断。
   * - **空值跳过**：undefined / 空串 / 空数组不写，不把磁盘既有值抹成空。
   *   例外是 `GROUP_ARRAY_KEYS` 那四个分组数组——它们的空数组是「用户删光自定义组」的有效状态，
   *   必须照写，否则旧分组下次启动复活。
   * - **投影字段有前提**：`model` / `availableModels` / `apiProviders` / `chatThinkingLevel` /
   *   `*Migrated` 的真源在 pi 原生文件，但删除必须等原生视图注册或迁移标记落盘——
   *   启动早期 Store 先落一次盘会把迁移正要读的值抹掉（见下方注释）。
   */
  private writeEmSettings(settings: Settings): void {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const dir = path.dirname(this.emSettingsPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const data: Record<string, unknown> = {};
      if (fs.existsSync(this.emSettingsPath)) {
        Object.assign(data, JSON.parse(fs.readFileSync(this.emSettingsPath, "utf-8")));
      }
      const record = settings as unknown as Record<string, unknown>;
      for (const [field, key] of SETTINGS_FIELDS) {
        const raw = record[key];
        if (GROUP_ARRAY_KEYS.has(key)) {
          // 分组是「内置组 + 自定义组」的合并结果，落盘只保留自定义组（内置组为代码常量，防误改）。
          // 这里**必须连空数组一起写**：过滤后为空正是"用户把自定义组全删了"，跳过写入会让磁盘上
          // 的旧分组在下次启动复活（内置组不落盘，清空不会丢内置组）。
          if (!Array.isArray(raw)) continue;
          setPath(data, field, raw.filter((g) => !(g as { isBuiltin?: boolean } | null)?.isBuiltin));
          continue;
        }
        // Clearing the directory explicitly restores the built-in default on reopen.
        if (key === "defaultProjectDir" && raw === "") {
          deletePath(data, field);
          continue;
        }
        if (isEmptyValue(raw)) continue;
        setPath(data, field, raw);
        if (key === "contextThreshold") setPath(data, EM_PATH.sessionCompactThresholdVersion, 2);
      }
      // apiKeys 是一对多形态（结构化位置 + env 池）：值为 undefined 时不动磁盘，避免误清空已配置的 key
      if (settings.apiKeys !== undefined) applyApiKeysToDisk(data, settings.apiKeys);
      // 旧扁平键、旧 apiKeys、已下线字段：一律抹掉，杜绝新旧并存（读侧都有兜底，不会因此读不到值）。
      // 注意**不含** native-config 管的三个键（providerPreferences / legacyProviderIds /
      // nativeConfigVersion）——Store 不读它们，若在这里删掉，启动早期 Store 先写一次就会把
      // 「尚未迁移」的值抹掉。它们由结构迁移负责搬迁。
      // （nativeConfigMigration 在表内：它要经 `getSettings()` 交给界面，且值已先写到新路径，
      //  删掉旧扁平键是安全的。）
      for (const [, key] of SETTINGS_FIELDS) deletePath(data, key);
      for (const key of ["apiKeys", ...OBSOLETE_EM_FIELDS]) deletePath(data, key);
      // 投影字段（model / availableModels / apiProviders / chatThinkingLevel / *Migrated）的真源是
      // pi 原生文件，本就不该落盘——但**只有原生视图已注册（迁移已跑完）时才删**。
      // 否则启动早期 Store 先写一次（窗口先出现，ProjectPage 挂载即写 lastProjectId，而
      // `getNativeConfig` 还在后台做 SDK 冷导入），会把 pi 原生迁移正要读的 apiProviders /
      // chatThinkingLevel 抹掉，用户的供应商、默认模型与思考等级会整体丢失。
      // 判据与改造前一致：原生视图已注册，或迁移标记已落盘（新路径优先，兼容旧扁平键）。
      const nativeMigrated = nativeViews.has(this.dataDir)
        || (getPath(data, EM_PATH.migrationNativeVersion) ?? data.nativeConfigVersion) === 1;
      if (nativeMigrated) for (const key of PROJECTED_FIELDS) deletePath(data, key);
      atomicWrite(this.emSettingsPath, JSON.stringify(data, null, 2));
    } finally { release(); }
  }

  saveSettings(settings: Settings): void {
    if (settings.linkBrowser !== undefined && settings.linkBrowser !== "internal" && settings.linkBrowser !== "system") {
      throw new TypeError("Invalid linkBrowser");
    }
    this.writeEmSettings(settings);
  }
}
