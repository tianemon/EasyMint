import { createHash, randomUUID } from "node:crypto";
import type { PluginLoading } from "./loading";
import type { DatabaseSync } from "node:sqlite";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { DialogueStore } from "./store";
import { tool, result } from "./tools";
import { cliSchema, inspectCli, runCli } from "./cli";
import type { ToolDefinition } from "../pi-sdk";

// Legacy text transforms stay data-only. CLI definitions execute on the host at invocation, never on registration.
const name = z.string().regex(/^local_fn_[a-z][a-z0-9_]*$/);
const step = z.strictObject({
  op: z.enum(["trim", "lower", "upper", "split", "lines", "unique", "sort", "nonempty", "sum", "count", "join"]),
  separator: z.string().optional(),
});
const definition = z.strictObject({
  name,
  description: z.string().trim().min(1),
  steps: z.array(step).min(1).optional(),
  cli: cliSchema.optional(),
  tests: z
    .array(z.strictObject({ text: z.string(), expected: z.union([z.string(), z.number(), z.array(z.string())]) }))
    .optional(),
});
type Definition = z.output<typeof definition>;
type Entry = { revision: number; enabled: boolean; definition: Definition; identity?: string };
const input = z.strictObject({ text: z.string() });
function transform(d: Definition, text: string) {
  let v: string | string[] | number = text;
  for (const { op, separator } of d.steps ?? []) {
    if (op === "count" && typeof v !== "number") {
      v = typeof v === "string" ? Array.from(v).length : v.length;
      continue;
    }
    if (typeof v === "string") {
      if (op === "trim") {
        v = v.trim();
        continue;
      }
      if (op === "lower") {
        v = v.toLowerCase();
        continue;
      }
      if (op === "upper") {
        v = v.toUpperCase();
        continue;
      }
      if (op === "lines") {
        v = v.split(/\r\n?|\n/);
        continue;
      }
      if (op === "split" && separator !== undefined) {
        v = v.split(separator);
        continue;
      }
    } else if (Array.isArray(v)) {
      if (op === "unique") {
        v = Array.from(new Set<string>(v));
        continue;
      }
      if (op === "sort") {
        v = v.sort();
        continue;
      }
      if (op === "nonempty") {
        v = v.filter((s) => !!s.trim());
        continue;
      }
      if (op === "sum") {
        const n: number = v.reduce((total, s) => total + Number(s), 0);
        if (!Number.isFinite(n)) throw Error("求和需要有限数字。");
        v = n;
        continue;
      }
      if (op === "join") {
        const sep: string = separator ?? "\n";
        // A small input and a long separator must not allocate an exponential result.
        if (Math.max(0, v.length - 1) * sep.length > Math.max(65536, text.length * 4))
          throw Error("连接符展开量过大。");
        v = v.join(sep);
        continue;
      }
    }
    throw Error("步骤与输入类型不匹配或缺少 separator：" + op);
  }
  return v;
}
function inspect(d: Definition) {
  if (d.cli) {
    if (d.steps || d.tests) throw Error("cli 不能同时指定文本步骤或文本样例。");
    return { name: d.name, input: inspectCli(d.cli), executed: false };
  }
  if (!d.steps) throw Error("需要 cli 或 steps。");
  // Use an empty sample to verify the types even without supplied tests.
  transform(d, "");
  for (const t of d.tests ?? [])
    if (JSON.stringify(transform(d, t.text)) !== JSON.stringify(t.expected)) throw Error("样例结果与预期不符。");
  return { name: d.name, tests: d.tests?.length ?? 0, input: "text" };
}
function entries(db: DatabaseSync): Entry[] {
  return db
    .prepare("SELECT data FROM tools ORDER BY id")
    .all()
    .map((row) => JSON.parse(String(row.data)));
}
export { entries as localEntries };
export function localVersions(db: DatabaseSync, id: string) {
  return db
    .prepare("SELECT revision FROM tool_versions WHERE id=? ORDER BY revision DESC")
    .all(id)
    .map((v) => Number(v.revision));
}
function mutate(
  db: DatabaseSync,
  id: string,
  revision: number | undefined,
  change: (prior: Entry | undefined, db: DatabaseSync) => Entry | undefined,
) {
  const prior = entries(db).find((t) => t.definition.name === id);
  if (prior?.revision !== revision) throw Error("工具已存在或版本已变化，请查当前 revision。");
  const next = change(prior, db);
  if (!next) {
    db.prepare("DELETE FROM tools WHERE id=?").run(id);
    db.prepare("DELETE FROM tool_versions WHERE id=?").run(id);
    return { revision: prior!.revision, removed: true };
  }
  next.identity = prior?.identity ?? randomUUID();
  const data = JSON.stringify(next);
  db.prepare("INSERT OR REPLACE INTO tools VALUES(?,?)").run(id, data);
  db.prepare("INSERT INTO tool_versions(id,revision,data) VALUES (?,?,?)").run(id, next.revision, data);
  return { revision: next.revision, removed: false };
}
export function editLocal(
  db: DatabaseSync,
  id: string,
  revision: number,
  edit: { enabled?: boolean; action?: "remove" | "rollback"; version?: number },
) {
  name.parse(id);
  return mutate(db, id, revision, (prior) => {
    if (edit.action === "remove") return;
    const saved =
      edit.action === "rollback"
        ? db.prepare("SELECT data FROM tool_versions WHERE id=? AND revision=?").get(id, edit.version ?? -1)
        : undefined;
    if (edit.action === "rollback" && !saved) throw Error("目标版本不存在。");
    const d = saved ? definition.parse(JSON.parse(String(saved.data)).definition) : prior!.definition;
    inspect(d);
    return { revision: revision + 1, definition: d, enabled: edit.enabled ?? prior!.enabled };
  });
}
const syntax =
  "名称以 local_fn_ 开头，后接小写字母起始的小写字母、数字和下划线。cli 以主机服务账号运行，command 指定已安装程序，source 可写脚本，默认置于首参或 args 的 {script}，{字段名} 传单个参数。parameters 是对象 JSON Schema，默认 text。stdin 默认 json。cli 与文本 steps 二选一，tests 仅用于 steps。";
export function localRegistry(
  store: DialogueStore,
  run: string,
  guard: () => void,
  modules: ReadonlyMap<string, string> = new Map(),
  loading?: PluginLoading,
  cliGuard: () => void = guard,
) {
  let sdk: ExtensionAPI;
  const list = () => (store.exists() ? store.use(entries) : []);
  function publish(entry: Entry) {
    const { revision, enabled } = entry;
    const d = definition.parse(entry.definition);
    const check = () => {
      if (d.cli) cliGuard();
      else guard();
      const current = list().find((t) => t.definition.name === d.name);
      if (!current?.enabled || current.revision !== revision || current.identity !== entry.identity)
        throw Error("工具已更新或停用。");
    };
    const cli = d.cli;
    const fn: ToolDefinition = cli
      ? {
          name: d.name,
          label: d.name,
          description: d.description,
          parameters: inspectCli(cli),
          executionMode: "sequential",
          async execute(_call, raw, signal) {
            check();
            return result(await runCli(store.directory, entry.identity!, cli, raw, check, signal));
          },
        }
      : tool(d.name, d.name, d.description, input, check, ({ text }) => transform(d, text));
    sdk.registerTool(
      enabled ? (loading?.wrap("local", fn) ?? { ...fn, exposure: "direct" }) : { ...fn, exposure: "hidden" },
    );
  }
  const extension: ExtensionFactory = (pi) => {
    sdk = pi;
    for (const item of list()) if (item.enabled) publish(item);
  };
  function version(db: DatabaseSync, id: string, revision: number) {
    const saved = db.prepare("SELECT data FROM tool_versions WHERE id=? AND revision=?").get(id, revision);
    if (!saved) throw Error("该工具版本不存在。");
    return JSON.parse(String(saved.data)) as Entry;
  }
  function save(
    call: string,
    id: string,
    revision: number | undefined,
    change: (entry: Entry | undefined, db: DatabaseSync) => Entry | undefined,
    args: unknown,
  ) {
    // Keep the replay key and receipt independent from version bodies. A removed
    // definition cannot be resurrected by replaying an old tool call.
    const digest = createHash("sha256").update(JSON.stringify(args)).digest("hex");
    const row = store.once(JSON.stringify(["tool", run, call]), digest, (db) => {
      const receipt = mutate(db, id, revision, change);
      const saved = db.prepare("SELECT data FROM plugin_loading WHERE id=1").get();
      const cfg = saved
        ? JSON.parse(String(saved.data))
        : loading?.defaults() ?? { revision: 0, defaultMode: "direct", code: false, search: false, rules: {} };
      cfg.revision++;
      if (receipt.removed) delete cfg.rules[JSON.stringify(["local", id])];
      db.prepare("INSERT OR REPLACE INTO plugin_loading VALUES(1,?)").run(JSON.stringify(cfg));
      return receipt;
    });
    const current = list().find((e) => e.definition.name === id);
    if (current) publish(current);
    else
      sdk.registerTool({
        ...tool(id, id, "已移除", input, guard, () => {
          throw Error("工具已移除。");
        }),
        exposure: "hidden",
      });
    return {
      name: id,
      revision: row.revision,
      currentRevision: current?.revision ?? null,
      removed: row.removed,
      enabled: current?.enabled ?? false,
      input: current?.definition.cli ? inspectCli(current.definition.cli) : "text",
      exposure: current?.enabled ? (loading?.exposure("local", id) ?? "direct") : "hidden",
      visible: sdk.getActiveTools().includes(id),
    };
  }
  const tools = [
    tool(
      "list_tools",
      "查看工具",
      "实时查询当前会话的工具目录，不激活工具。query 按名称或用途筛选，moduleId 限定来源。name 查单项参数和说明，自建工具另传 revision 可查历史定义。",
      z.strictObject({
        name: z.string().optional(),
        revision: z.int().positive().optional(),
        query: z.string().optional(),
        moduleId: z.string().optional(),
      }),
      guard,
      (a) => {
        const source = (id: string) => modules.get(id) ?? (id.startsWith("local_fn_") ? "local" : "mibo");
        const query = a.query?.trim().toLowerCase();
        const visible = sdk.getAllTools().filter(t => t.exposure !== "hidden");
        const current = new Set(sdk.getActiveTools());
        const matches = (id: string, description: string) =>
          (!a.moduleId || source(id) === a.moduleId) &&
          (!query || (id + " " + description).toLowerCase().includes(query));
        const filtered = visible.filter(t => matches(t.name, t.description));
        const items = list().filter(t => matches(t.definition.name, t.definition.description));
        if (a.name) {
          const t = filtered.find(t => t.name === a.name);
          const id = a.name,
            local = items.find((t) => t.definition.name === id);
          const versions = local
            ? store.use((db) =>
                db
                  .prepare("SELECT revision FROM tool_versions WHERE id=? ORDER BY revision DESC")
                  .all(id)
                  .map((v) => Number(v.revision)),
              )
            : undefined;
          return {
            tool: t && {
              moduleId: source(t.name),
              mode: t.exposure,
              active: current.has(t.name),
              description: t.description,
              parameters: t.parameters,
            },
            local: a.revision ? store.use((db) => version(db, id, a.revision!)) : local,
            versions,
          };
        }
        return {
          active: filtered.filter(t => current.has(t.name)).map(t => t.name),
          discoverable: filtered.filter(t => !current.has(t.name))
            .map(t => ({ name: t.name, mode: t.exposure, moduleId: source(t.name),
              ...(query ? { description: t.description } : {}) })),
          modules: [...new Set(filtered.map(t => source(t.name)))],
          local: items.map(({ definition, revision, enabled }) => ({ name: definition.name, revision, enabled })),
        };
      },
    ),
    tool(
      "validate_tool",
      "验证工具",
      "校验自建工具定义，不注册、不执行命令。definition 含 name（local_fn_ 开头）、description，以及 cli 或 steps 之一。cli 需 command，可带 args、source 和 parameters。steps 为文本操作数组，可附 tests（text、expected）。",
      z.strictObject({ definition: z.record(z.string(), z.unknown()) }),
      guard,
      (a) => inspect(definition.parse(a.definition)),
    ),
    tool(
      "register_tool",
      "注册工具",
      "保存或替换可重复使用的工具定义，返回版本、加载方式 exposure 和是否直接可见 visible。注册不执行 CLI。" + syntax,
      z.strictObject({ definition, replaceRevision: z.int().positive().optional().describe("替换已有定义时填写当前修订号") }),
      guard,
      (a, call) => {
        if (a.definition.cli || list().some((row) => row.definition.name === a.definition.name && row.definition.cli))
          cliGuard();
        inspect(a.definition);
        return save(
          call,
          a.definition.name,
          a.replaceRevision,
          (prev) => ({ revision: (prev?.revision ?? 0) + 1, enabled: true, definition: a.definition }),
          a,
        );
      },
    ),
    tool(
      "manage_tool",
      "管理自建工具",
      "按名称和当前 revision 操作。enabled 启停；action=rollback 和 version 恢复历史定义为新版本；action=remove 删除定义和版本记录。",
      z.strictObject({
        name,
        revision: z.int().positive(),
        enabled: z.boolean().optional(),
        action: z.enum(["rollback", "remove"]).optional(),
        version: z.int().positive().optional(),
      }),
      guard,
      (a, call) => {
        if (
          (a.action === undefined) === (a.enabled === undefined) ||
          (a.action === "rollback") !== (a.version !== undefined)
        )
          throw Error("请选择启停、版本回退或移除中的一项。");
        return save(
          call,
          a.name,
          a.revision,
          (prior, db) => {
            if (prior?.definition.cli) cliGuard();
            if (a.action === "remove") return;
            const restored = a.version ? version(db, a.name, a.version) : prior!;
            if (!prior?.definition.cli && restored.definition.cli) cliGuard();
            inspect(restored.definition);
            return { ...restored, revision: a.revision + 1, enabled: a.enabled ?? prior!.enabled };
          },
          a,
        );
      },
    ),
  ];
  return { extension, tools };
}
