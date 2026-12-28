import {projectSlots} from "../../../shared/project-plugins";
import { z } from "zod";
import { createHash } from "node:crypto";
import { valid } from "semver";
import { cliSchema, inspectCli } from "../mibo-agents/cli";
import { packageSlots, packageIcons } from "../../../shared/mibo-package";
import { featureIds } from "../../../shared/mibo-features";

const key = z.string().regex(/^[a-z][a-z0-9_-]*$/);
const label = z.string().trim().min(1);
const title = z.union([label, z.strictObject({ "zh-CN": label, en: label.optional() })]);
export const localized = (v: z.output<typeof title>) => (typeof v === "string" ? v : v["zh-CN"]);
export const reserved = new Set<string>([
  "builtin",
  "local",
  "registry",
  "extensions",
  "agents",
  "files",
  "todos",
  "skills",
  "*",
  "core",
  ...featureIds,
]);
export const pluginId = key.refine((n) => !reserved.has(n), "该插件标识已由宿主使用。");
export const relative = z
  .string()
  .refine(
    (file) =>
      file
        .split("/")
        .every(
          (part) =>
            !!part &&
            !part.startsWith(".") &&
            part !== "node_modules" &&
            !/[\\:\x00-\x1f<>|?*"]|[. ]$/u.test(part) &&
            !/^(?:con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ),
    "请使用项目内普通相对路径。",
  );
const fields = z.record(z.string(), z.unknown());
const objectSchema = fields.refine(
  (s) => s.type === "object" && s.properties && typeof s.properties === "object" && !Array.isArray(s.properties),
  "工具参数需要对象 Schema。",
);
export const pluginMode = z.enum(["inherit", "direct", "model-only", "deferred", "codemode"]);
const operation = z.strictObject({
  id: key,
  entry: label.optional(),
  cli: cliSchema.optional(),
  input: objectSchema.optional(),
  output: fields.optional(),
  tool: z
    .strictObject({
      name: z.string().regex(/^ext_[a-z][a-z0-9_]*$/),
      description: label,
      title: title.optional(),
      mode: pluginMode.optional(),
    })
    .optional(),
});
export type Operation = z.output<typeof operation>;
const view = z.strictObject({
  id: key,
  kind: z.literal("web").default("web"),
  entry: relative,
  bridge: z.literal(1).default(1),
  operations: z.array(key).default([]),
  offline: z.boolean().default(false),
  dialog: z.boolean().default(false),
});
const command = z.strictObject({
  id: key,
  openView: key.optional(),
  operation: key.optional(),
  title: title.optional(),
});
const placement = z.strictObject({
  slot: z.enum([...packageSlots,...projectSlots]),
  command: key,
  icon: z.enum(packageIcons).default("Blocks"),
  title: title.optional(),
});
export const manifest = z.strictObject({
  schema: z.literal(1),
  id: pluginId,
  version: label.refine((v) => valid(v) !== null, "版本应符合 SemVer。"),
  title,
  description: label.optional(),
  targets: z.array(z.enum(["mibo.personal","easymint.project"])).min(1).default(["mibo.personal"]),
  components:z.array(z.strictObject({
    id:key,version:label.refine(v=>valid(v)!==null),title:label,summary:label,
    aliases:z.array(label).optional(), entry:relative,
    props:objectSchema.optional(), example:fields.optional(),
    actions:z.record(key,key).optional(),
  })).optional(),
  dataSources:z.array(z.strictObject({id:key,read:key,returns:label,event:label.optional()})).optional(),
  defaultEnabled: z.boolean().default(true),
  defaultMode: pluginMode.optional(),
  // A plugin that persists structured data can declare the format it writes
  // and older formats it can read. No implicit migration is performed.
  dataFormat: label.optional(),
  readsDataFormats: z.array(label).optional(),
  operations: z.array(operation).default([]),
  views: z.array(view).default([]),
  commands: z.array(command).default([]),
  placements: z.array(placement).default([]),
  skills: z.array(z.strictObject({ id: key, entry: relative })).default([]),
  // Optional long-lived Node service. No lifecycle scripts run during discovery or build.
  service: relative.optional(),
  tests: z.array(z.strictObject({ operation: key, input: fields, expected: z.json() })).default([]),
});
export type Manifest = z.output<typeof manifest>;
export const filesSchema = z.record(relative, z.string());
export const project = z.strictObject({ manifest, files: filesSchema });
export type Project = z.output<typeof project>;
export type SkillEntry = { id: string; name: string; description: string; entry: string; revision: string };
export type Artifact = {
  manifest: Manifest;
  source: Project;
  pages: Record<string, string>;
  program?: string;
  skills: SkillEntry[];
};
export const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
export function unique(values: string[], kind: string) {
  const set = new Set<string>();
  for (const v of values) {
    if (set.has(v)) throw Error(kind + " 重复：" + v);
    set.add(v);
  }
}
export function splitEntry(entry: string) {
  const [file, fn = "default", ...extra] = entry.split("#");
  if (extra.length || !/^[$a-zA-Z_][$\w]*$/.test(fn)) throw Error("无效导出名：" + entry);
  return { file: relative.parse(file), fn };
}
export function inputs(op: Operation) {
  return op.input ?? op.cli?.parameters ?? { type: "object", properties: {} };
}
export type PackageTarget = Manifest["targets"][number];
export function checkTarget(m: Manifest,target:PackageTarget){
  unique(m.targets,"目标");
  if(!m.targets.includes(target))throw Error("插件未声明当前宿主："+target);
  for(const p of m.placements)if(!m.targets.includes(p.slot.startsWith("em.")?"easymint.project":"mibo.personal"))
    throw Error("入口与目标不符："+p.slot);
  if(!m.targets.includes("easymint.project")&&(m.components||m.dataSources))throw Error("项目组件需要 easymint.project");
}
export function checkProject(source: Project) {
  const { manifest: m, files } = source;
  const file = (ref: string) => {
    if (!Object.hasOwn(files, ref)) throw Error("缺少插件文件：" + ref);
  };
  unique(
    Object.keys(files).map((k) => k.normalize("NFC").toLowerCase()),
    "文件名",
  );
  unique(
    m.operations.map((o) => o.id),
    "操作",
  );
  unique(
    m.operations.flatMap((o) => (o.tool ? [o.tool.name] : [])),
    "工具名",
  );
  unique(
    m.views.map((o) => o.id),
    "页面",
  );
  unique(
    m.commands.map((o) => o.id),
    "命令",
  );
  unique(
    m.placements.map((o) => [o.slot, o.command].join("/")),
    "位置",
  );
  unique(
    m.skills.map((o) => o.id),
    "技能",
  );
  if (!m.operations.length && !m.views.length && !m.skills.length && !m.service && !m.components?.length) throw Error("空插件没有提供功能。");
  if (m.readsDataFormats && !m.dataFormat) throw Error("兼容列表需要指定 dataFormat。");
  const requireOp = (id: string) => {
    if (!m.operations.some((o) => o.id === id)) throw Error("找不到操作：" + id);
  };
  unique((m.components??[]).map(c=>c.id),"组件");
  unique((m.dataSources??[]).map(d=>d.id),"数据源");
  for(const d of m.dataSources??[])requireOp(d.read);
  for(const c of m.components??[]){
    file(c.entry);
    if(!JSON.parse(files[c.entry])?.type)throw Error("缺少组件根节点："+c.id);
    if(c.props)z.fromJSONSchema(c.props);
    for(const action of Object.values(c.actions??{}))requireOp(action);
  }
  if (m.service) file(m.service);
  for (const op of m.operations) {
    if (!!op.entry === !!op.cli) throw Error("每个操作应有一个 entry 或 cli：" + op.id);
    if (op.entry) file(splitEntry(op.entry).file);
    if (op.cli) {
      if (op.cli.parameters && op.input) throw Error("请只声明一份操作参数。");
      inspectCli({ ...op.cli, parameters: inputs(op) });
    }
    z.fromJSONSchema(inputs(op));
    if (op.output) z.fromJSONSchema(op.output);
  }
  for (const v of m.views) {
    file(v.entry);
    unique(v.operations, "页面操作");
    v.operations.forEach(requireOp);
  }
  for (const cmd of m.commands) {
    if (!!cmd.operation === !!cmd.openView) throw Error("命令需指定一个操作或页面：" + cmd.id);
    if (cmd.operation) requireOp(cmd.operation);
    if (cmd.openView && !m.views.some((v) => v.id === cmd.openView)) throw Error("找不到页面：" + cmd.openView);
  }
  for (const pos of m.placements)
    if (!m.commands.some((c) => c.id === pos.command)) throw Error("未定义命令：" + pos.command);
  for (const skill of m.skills) {
    file(skill.entry);
    if (!skill.entry.endsWith("/SKILL.md")) throw Error("技能入口应为独立目录下的 SKILL.md");
  }
  for (const t of m.tests) requireOp(t.operation);
}
export function validateInput(op: Operation, value: unknown) {
  const data = fields.parse(value);
  z.fromJSONSchema(inputs(op)).parse(data);
  return data;
}
export function validateOutput(op: Operation, value: unknown) {
  if (op.output) z.fromJSONSchema(op.output).parse(value);
  return value;
}
