import path from "node:path";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { getResourcesDir } from "../../utils/paths";
import { page, range, tool } from "./tools";
import type { PackageRuntime } from "../mibo-packages/runtime";
import type { DialogueStore } from "./store";

type Roots = Record<"builtin" | "local", string>;
export function skillRoots(base: string): Roots {
  return { builtin: path.join(getResourcesDir(), "prompts", "mibo-skills"), local: path.join(base, "skills") };
}

const segment = (s: string) => !!s && !s.startsWith(".") && !/[\/\\:\x00-\x1f]/u.test(s);
async function directory(p: string) {
  const entry = await lstat(p);
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error("技能目录无效。");
  return realpath(p);
}
async function resource(folder: string, file: string) {
  const parts = file.split("/");
  if (
    !parts.every(segment) ||
    !(file === "SKILL.md" || (parts[0] === "references" && /\.(md|txt|json|csv|svg)$/iu.test(file)))
  )
    throw Error("只能读取技能正文或技能目录中的文本参考资料。");
  for (let i = 1; i < parts.length; i++) await directory(path.join(folder, ...parts.slice(0, i)));
  const absolute = path.join(folder, ...parts);
  if ((await realpath(absolute)) !== absolute) throw Error("不能跨目录读取技能文件。");
  const stream = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await stream.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw Error("不是独立的技能文件。");
    return await stream.readFile("utf8");
  } finally {
    await stream.close();
  }
}
async function skillFolder(roots: Roots, id: string) {
  const [src, key, ...rest] = id.split("/");
  if (rest.length || !segment(key) || (src !== "builtin" && src !== "local")) throw Error("技能编号无效。");
  const base = await directory(roots[src]);
  return directory(path.join(base, key));
}

export function skillTools(
  store: DialogueStore,
  roots: () => Roots,
  guard: () => void,
  manage?: () => void,
  packages?: PackageRuntime,
) {
  function active(id: string) {
    return !store.exists() || !store.use((db) => !!db.prepare("SELECT 1 FROM disabled_skills WHERE id=?").get(id));
  }
  function packageSkill(id: string) {
    const [src, plugin, name, ...rest] = id.split("/");
    if (!manage || !packages || src !== "package" || !plugin || !name || rest.length) return;
    const owner = packages.store.get(plugin),
      skill = owner?.skills.find((s) => s.id === name);
    if (!owner?.enabled || !skill) throw Error("插件或技能已停用。");
    return { owner, skill };
  }
  async function inspect(id: string) {
    if (!manage && !id.startsWith("builtin/")) throw Error("当前资料范围只包含内置技能。");
    const folder = await skillFolder(roots(), id);
    const raw = await resource(folder, "SKILL.md");
    const { parseFrontmatter } = await import("@earendil-works/pi-coding-agent");
    const { frontmatter, body } = parseFrontmatter(raw);
    const { name, description } = z
      .object({ name: z.string().min(1), description: z.string().min(1) })
      .parse(frontmatter);
    const revision = createHash("sha256").update(raw).digest("hex");
    return { meta: { skillId: id, name, description, revision, enabled: active(id) }, folder, body };
  }
  return [
    tool(
      "list_skills",
      "发现技能",
      "列出本机 MiBo 内置和已安装的技能名称、用途、版本及启用状态。query 按名称、ID 或用途搜索，多个关键词可用空格分隔。结果不含技能正文。",
      z.strictObject({ query: z.string().optional(), ...range }),
      guard,
      async (a) => {
        const items = [],
          unavailable: string[] = [];
        const words = a.query?.toLowerCase().split(/\s+/u).filter(Boolean) ?? [];
        const matches = (name: string, id: string, description: string) => {
          const metadata = [name, id, description].join(" ").toLowerCase();
          return words.every((word) => metadata.includes(word));
        };
        for (const [src, root] of Object.entries(roots())) {
          if (!manage && src !== "builtin") continue;
          let children;
          try {
            children = await readdir(await directory(root), { withFileTypes: true });
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") unavailable.push(src);
            continue;
          }
          for (const child of children) {
            if (!child.isDirectory() || !segment(child.name)) continue;
            const id = src + "/" + child.name;
            try {
              const { meta } = await inspect(id);
              if (matches(meta.name, id, meta.description)) items.push(meta);
            } catch {
              unavailable.push(id);
            }
          }
        }
        if (manage && packages)
          for (const owner of packages.store.all()) {
            if (!owner.enabled) continue;
            for (const skill of owner.skills) {
              const skillId = "package/" + owner.id + "/" + skill.id;
              if (matches(skill.name, skillId, skill.description))
                items.push({
                  skillId,
                  name: skill.name,
                  description: skill.description,
                  revision: skill.revision,
                  enabled: active(skillId),
                });
            }
          }
        guard();
        return {
          ...page(
            items.sort((a, b) => a.skillId.localeCompare(b.skillId)),
            a,
          ),
          unavailable,
        };
      },
    ),
    tool(
      "read_skill",
      "读取技能",
      "按 skillId 读取启用的 SKILL.md。file 可选，单独读取 references/ 下的文本资料。revision 可校验正文版本。只读取资料，不执行脚本。",
      z.strictObject({ skillId: z.string(), file: z.string().optional(), revision: z.string().optional() }),
      guard,
      async (a) => {
        const packaged = packageSkill(a.skillId);
        if (packaged && packages) {
          const { owner, skill } = packaged;
          if (!active(a.skillId)) throw Error("技能已停用。");
          if (a.revision && a.revision !== skill.revision) throw Error("技能内容已有更新。");
          const file = a.file ?? "SKILL.md",
            parts = file.split("/");
          if (
            !parts.every(segment) ||
            !(file === "SKILL.md" || (parts[0] === "references" && /\.(md|txt|json|csv|svg)$/iu.test(file)))
          )
            throw Error("无效的技能参考文件。");
          const key = skill.entry.slice(0, -"SKILL.md".length) + file;
          const files = packages.artifact(owner).source.files;
          if (!Object.hasOwn(files, key)) throw Error("找不到参考文件。");
          const text =
            file === "SKILL.md"
              ? (await import("@earendil-works/pi-coding-agent")).parseFrontmatter(files[key]).body
              : files[key];
          guard();
          packages.store.require(owner);
          if (!active(a.skillId)) throw Error("技能已停用。");
          return {
            skillId: a.skillId,
            name: skill.name,
            description: skill.description,
            revision: skill.revision,
            file,
            text,
          };
        }
        const { meta, body, folder } = await inspect(a.skillId);
        if (!meta.enabled) throw Error("技能已停用。");
        if (a.revision && a.revision !== meta.revision) throw Error("技能内容已有更新。");
        const file = a.file ?? "SKILL.md";
        const text = file === "SKILL.md" ? body : await resource(folder, file);
        guard();
        if (!active(a.skillId)) throw Error("技能已停用。");
        return { ...meta, file, text };
      },
    ),
    ...(manage
      ? [
          tool(
            "manage_skill",
            "启停技能",
            "设置当前 MiBo 的单项技能开关，保留原文件。需要管理设备授权。",
            z.strictObject({ skillId: z.string(), enabled: z.boolean() }),
            guard,
            async (a) => {
              manage();
              if (!packageSkill(a.skillId)) await inspect(a.skillId);
              guard();
              manage();
              store.use(
                (db) =>
                  db
                    .prepare(
                      a.enabled
                        ? "DELETE FROM disabled_skills WHERE id=?"
                        : "INSERT OR IGNORE INTO disabled_skills(id) VALUES (?)",
                    )
                    .run(a.skillId),
                true,
              );
              return { skillId: a.skillId, enabled: active(a.skillId) };
            },
          ),
        ]
      : []),
  ];
}
