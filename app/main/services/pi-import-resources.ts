import fs from "node:fs";
import path from "node:path";
import { CONVERSATION_CONFIG_FILE } from "../../shared/collaboration";
import { assertPromptStoreEntries, modeFields, storeSchema } from "./prompt-config-schema";
import { hash, inside, safeKey, type PiPlan } from "./pi-import-plan";
import type { JsonObject } from "./native-config-storage";

async function filesIn(dir: string, root: string, signal?: AbortSignal) {
  const result: { file: string; relative: string; digest: string }[] = [];
  async function visit(file: string) {
    signal?.throwIfAborted();
    const stat = await fs.promises.lstat(file);
    if (stat.isDirectory()) {
      for (const name of (await fs.promises.readdir(file)).sort()) {
        if ([".git", "node_modules"].includes(name)) continue;
        await visit(path.join(file, name));
      }
    } else if (stat.isFile() && stat.nlink === 1) {
      const relative = path.relative(root, file);
      if (!relative || !inside(root, file)) throw Error("无效的资源路径");
      result.push({ file, relative, digest: hash(await fs.promises.readFile(file)) });
    } else throw Error("资源含链接或特殊文件");
  }
  await visit(dir);
  return result;
}

export async function scanResources(plan: PiPlan, settings: JsonObject) {
  const src = plan.summary.sourceDir,
    home = plan.repo.store.getDataDir();
  const promptFile = path.join(home, CONVERSATION_CONFIG_FILE);
  const folders = ["skills", "extensions", "prompts"] as const;
  for (const folder of folders) {
    const base = path.join(src, folder);
    const group = folder === "skills" ? "skill" : folder === "extensions" ? "extension" : "prompt";
    const candidates = new Set<string>();
    if (fs.lstatSync(base, { throwIfNoEntry: false })?.isDirectory())
      for (const name of await fs.promises.readdir(base))
        if (!name.startsWith(".")) candidates.add(path.join(base, name));
    if (Array.isArray(settings[folder]))
      for (const input of settings[folder]) {
        if (typeof input !== "string" || /^[!+-]/.test(input) || input.includes("*")) continue;
        const file = path.resolve(src, input);
        if (
          inside(src, file) &&
          file !== src &&
          file !== base &&
          fs.existsSync(file) &&
          fs.realpathSync(file) === path.join(fs.realpathSync(src), path.relative(src, file))
        )
          candidates.add(file);
      }
    if (group === "prompt")
      for (const file of ["SYSTEM.md", "APPEND_SYSTEM.md"])
        if (fs.existsSync(path.join(src, file))) candidates.add(path.join(src, file));
    const names = new Set<string>();
    for (const file of [...candidates].sort()) {
      plan.control.signal?.throwIfAborted();
      const name = path.basename(file),
        id = path.relative(src, file);
      if (!safeKey(name) || name.startsWith(".")) continue;
      try {
        const stat = await fs.promises.lstat(file);
        if (group === "prompt") {
          if (!stat.isFile() || !name.endsWith(".md")) continue;
          const raw = await fs.promises.readFile(file, "utf8");
          plan.track(file, hash(raw));
          const prompt = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
          const fields = modeFields.parse({
            name: path.basename(name, ".md"),
            scenario: "Pi · " + name,
            prompt,
            defaultEnabled: false,
          });
          if (
            plan.originals.get(promptFile) === undefined &&
            !fs.existsSync(promptFile) &&
            fs.existsSync(path.join(home, "system-prompts.json"))
          )
            throw Error("旧版协作配置尚未迁移");
          const current = plan.values.get(promptFile) ?? plan.target(promptFile);
          const config = storeSchema.parse(
            Object.keys(current).length ? current : { version: 2, main: {}, templates: [], modes: [] },
          );
          assertPromptStoreEntries(config);
          const key = "pi-" + hash(id).slice(0, 20);
          const match = config.modes.find((m) => m.id === key || m.name === fields.name);
          const status = match ? (match.prompt === fields.prompt ? "same" : "conflict") : "new";
          const row = plan.entry(group, id, name, status, {
            action: "skip",
            note: "导入为默认关闭的协作模式，不替换主提示词。模板参数保留为文本。",
            options: status === "conflict" ? ["skip", "copy"] : undefined,
          });
          if (row.action !== "skip") {
            const modeId = row.action === "copy" ? key + "-" + hash(prompt).slice(0, 12) : key;
            if (!config.modes.some((m) => m.id === modeId))
              config.modes.push({
                ...fields,
                id: modeId,
                name: row.action === "copy" ? fields.name.slice(0, 32) + " (Pi)" : fields.name,
              });
            plan.values.set(promptFile, config);
          }
          continue;
        }
        if (group === "skill") {
          if (!stat.isDirectory() || !fs.existsSync(path.join(file, "SKILL.md"))) continue;
          if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) || (await import("./skill-service")).EM_SKILLS.includes(name))
            throw Error("技能名称无效或与内置技能重名");
        } else if (stat.isDirectory()) {
          if (!["index.ts", "index.js", "package.json"].some((f) => fs.existsSync(path.join(file, f))))
            throw Error("没有扩展入口");
        } else if (!/\.[jt]s$/.test(name)) continue;
        if (names.has(name)) throw Error("同名来源");
        names.add(name);
        const files = await filesIn(file, path.dirname(file), plan.control.signal);
        if (!files.length) throw Error("空目录");
        plan.track(file, files);
        const parent = group === "skill" ? path.join(home, "skills") : path.join(home, "agent", "extensions");
        const dest = path.join(parent, name);
        const exists = fs.lstatSync(dest, { throwIfNoEntry: false });
        let same = !!exists && !exists.isSymbolicLink();
        if (same)
          for (const f of files) {
            const target = path.join(parent, f.relative);
            if (
              !fs.existsSync(target) ||
              !fs.lstatSync(target).isFile() ||
              !inside(fs.realpathSync(dest), fs.realpathSync(target)) ||
              hash(await fs.promises.readFile(target)) !== f.digest
            ) {
              same = false;
              break;
            }
          }
        const entry = plan.entry(group, id, name, exists ? (same ? "same" : "conflict") : "new", {
          action: "skip",
          note:
            group === "extension"
              ? "复制本地源码，需在 Pi 扩展管理中另行批准。依赖不自动安装。"
              : "复制技能目录和附带资源，不执行脚本。",
        });
        if (entry.action === "import")
          for (const f of files) plan.copy(path.join(parent, f.relative), f.file, f.digest);
      } catch {
        plan.control.signal?.throwIfAborted();
        plan.entry(group, id, name, "invalid", { note: "资源格式、入口、名称或文件类型不兼容，原件保留" });
      }
    }
  }
  if (Array.isArray(settings.packages))
    settings.packages.forEach((pkg, i) => {
      const spec = typeof pkg === "string" ? pkg : pkg?.source;
      if (typeof spec !== "string") return;
      const label = /^npm:[@\w.-]+(?:\/[\w.-]+)?(?:@[\w.-]+)?$/.test(spec) ? spec : "Pi package " + (i + 1);
      plan.entry("extension", "package:" + i, label, "unavailable", {
        note: "包声明不自动安装。已安装的原生 Pi 扩展可在插件管理中检查和授权。",
      });
    });
}
