import { createProjectDisplay } from "./session";
import { onDemand, projectDefinitions } from "./native";
import type { InlineExtension, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentSession, SessionManager, ToolDefinition } from "../pi-sdk";
import { z } from "zod";
import { packageRef } from "../../../shared/mibo-package";
import type { ToolRow } from "../../../shared/project-plugins";
import { inputs, localized } from "../mibo-packages/schema";
import { contractStamp, toolMode } from "../mibo-packages/runtime";
import { listTurnFileChanges } from "../turn-file-changes";
import { config, type ProjectPlugins } from "./host";

const marker = "em-project-loaded-v1";
const toolResult = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value ?? null) }],
  details: {},
});
const string = { type: "string" },
  object = { type: "object", additionalProperties: true };
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const guide = {
  target: "easymint.project",
  lifecycle:
    "write {id,manifest,files,revision?} → build {id,revision,dependencies?} → test {digest} → install {digest,revision?}。首次修订为 0，更新用 inspect 返回的 revision。import {bundle} 只构建，export {id} 导出含源码包。",
  cli: "register_cli {id,title,description,cli:{command,args?,stdin?:json|text|none,parameters?,source?,filename?},version?,revision?,mode?}，默认在项目根执行，以参数数组传参。单工具也使用同一个插件注册表。",
  parameters: {
    read: "{id,installed?,files?}，省略 files 取整个工程。write 在草稿 revision 上合并，可传 remove 文件列表。build 使用草稿 revision，install 使用已安装版本的 revision。",
    configure:
      "{id,revision,enabled?,mode?,name?}。省略 name 修改整个插件。mode 为 inherit、direct、model-only、deferred、codemode。禁用传 enabled:false。",
    operations:
      "inspect {id}，list {query?}，rollback {id,revision,version:历史修订号}，remove {id,revision}，logs {id,offset?,limit?}，service {id,revision,state:start|health|stop}。",
    arguments:
      "CLI args 中 {script} 引用 source 写出的文件，{text} 或 {参数名} 传值。内置 Node 示例见 cliExample。",
  },
  cliExample: {
    id: "count-lines",
    title: "行数",
    description: "统计文本行数",
    cli: {
      command: "node",
      source: "console.log(process.argv[2].split('\\n').length)",
      args: ["{script}", "{text}"],
      stdin: "none",
    },
  },
  manifest: {
    schema: 1,
    id: "lines",
    version: "1.0.0",
    title: "行数",
    targets: ["easymint.project"],
    operations: [
      {
        id: "count",
        entry: "index.ts#count",
        input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        tool: { name: "ext_lines_count", description: "返回文本行数", mode: "deferred" },
      },
    ],
    views: [{ id: "panel", entry: "index.html", operations: ["count"] }],
    commands: [{ id: "open", openView: "panel" }],
    placements: [{ slot: "em.project", command: "open", icon: "Blocks" }],
    tests: [{ operation: "count", input: { text: "a" }, expected: 1 }],
  },
  files: {
    "index.ts": "export function count({text}) { return text.split('\\n').length }",
    "index.html":
      '<textarea></textarea><button>计数</button><output></output><script>document.querySelector("button").onclick=async()=>{document.querySelector("output").textContent=await window.em.call("count",{text:document.querySelector("textarea").value})}</script>',
  },
  components:
    "components:[{id,version,title,summary,aliases?,entry,props?,example?,actions?}]。entry 是 JSON 组件树。用 {prop:'key'} 引用属性，bind.items:'items' 对应调用方 bind.items:{ref}。actions 把按钮的 action 映射到本包操作，入参按 fields 取值。dataSources:[{id,read:操作ID,returns:类型}] 的操作返回 [{id,label,detail?,value?}] 或 {items:[...]}。skills:[{id,entry:'skills/x/SKILL.md'}]。",
  environment:
    "Node 处理器第二个参数提供 projectRoot、dataDir、signal、callId。页面 await window.em.ready() 读取 context，使用 em.call(operation,input) 调用允许的操作。通过 slots 查询当前可用位置。",
};
export function projectBindings(
  host: ProjectPlugins,
  manager: SessionManager,
  mode: () => string,
  interactive: () => boolean,
) {
  const session = manager.getSessionId();
  const registry = host.packages.store;
  const published = new Map<string, { id: string; stamp: string; mode: string }>();
  const projectName = "easymint-project-plugins";
  let api: ExtensionAPI | undefined;
  let disposed = false;
  const display = createProjectDisplay();
  const assertLive = () => {
    if (disposed || !interactive()) throw Error("此操作需要当前项目的交互会话");
    host.check();
  };
  const manage = () => {
    assertLive();
    if (mode() !== "full") throw Error("运行项目插件代码需要完全访问模式");
  };
  const auth = (signal?: AbortSignal) => ({ check: assertLive, manage, signal });
  const inspect = (): ToolRow[] => {
    if (!api || disposed) return [];
    const active = new Set(api.getActiveTools());
    return api.getAllTools().map((t) => ({
      name: t.name,
      label: t.name,
      source:
        published.get(t.name)?.id ??
        (t.name.startsWith("mcp__") ? "MCP" : t.sourceInfo.path.startsWith("<") ? "EasyMint" : "Pi"),
      mode: t.exposure ?? "direct",
      active: active.has(t.name),
      description: t.description,
      server: t.namespace?.aliases?.[0],
    }));
  };
  function sync() {
    if (!api || disposed) return;
    const pi = api;
    const next = new Set<string>(),
      drop = new Set<string>();
    for (const row of registry.all())
      for (const op of row.manifest.operations) {
        const spec = op.tool;
        if (!spec || registry.hostOwns(spec.name)) continue;
        const name = spec.name;
        next.add(name);
        const exposure = toolMode(row, op, config);
        const stamp = contractStamp(row, op, config);
        const old = published.get(name);
        if (old?.stamp === stamp) continue;
        if (old && exposure !== "direct" && exposure !== "model-only") drop.add(name);
        pi.registerTool({
          name,
          label: spec.title ? localized(spec.title) : name,
          description: spec.description,
          parameters: inputs(op) as ToolDefinition["parameters"],
          exposure,
          executionMode: "sequential",
          async execute(_call, raw, signal) {
            const current = registry.get(row.id);
            const live = current?.manifest.operations.find((x) => x.tool?.name === name);
            if (!current || !live || exposure === "hidden" || contractStamp(current, live, config) !== stamp)
              throw Error("插件已变化，请重新发现工具");
            manage();
            const value = await host.run(session, auth(signal), (scope) =>
              host.packages.execute(current, live.id, raw, scope),
            );
            const source = current.manifest.dataSources?.find((d) => d.read === live.id);
            if (source) {
              const collection = Array.isArray(value) ? value : (value as { items: unknown })?.items;
              const data = host.cards.dataset(session, packageRef(current), collection, live.id);
              return toolResult({
                data,
                source: source.returns,
                components: current.manifest.components?.map(
                  (c) => current.id + "/" + c.id + "@" + c.version.split(".")[0],
                ),
              });
            }
            return toolResult(value);
          },
        });
        published.set(name, { id: row.id, stamp, mode: exposure });
      }
    for (const name of published.keys())
      if (!next.has(name)) {
        pi.registerTool({
          name,
          label: name,
          description: "已移除",
          exposure: "hidden",
          parameters: schema({}),
          async execute() {
            throw Error("插件已卸载");
          },
        });
        published.delete(name);
        drop.add(name);
      }
    if (drop.size) pi.setActiveTools(pi.getActiveTools().filter((n) => !drop.has(n)));
  }
  const auto = new Set<string>();
  function discovery() {
    if (!api || disposed) return;
    const all = api.getAllTools(),
      current = api.getActiveTools(),
      next = new Set(current);
    for (const [name, exposure] of [
      ["tool_search", "deferred"],
      ["codemode", "codemode"],
    ] as const) {
      const wanted =
        mode() !== "readonly" &&
        all.some((t) =>
          t.exposure === exposure && (published.has(t.name) || onDemand.has(t.name)) ||
          // Full-access project plugins can also be called by name from Code Mode
          // without promoting the individual tool into every subsequent request.
          name === "codemode" && mode() === "full" && t.exposure === "deferred" && published.has(t.name)
        );
      if (wanted && all.some((t) => t.name === name) && !next.has(name)) {
        next.add(name);
        auto.add(name);
      }
      if (!wanted && auto.delete(name) && !all.some((t) => t.exposure === exposure)) next.delete(name);
    }
    if (JSON.stringify([...next]) !== JSON.stringify(current)) api.setActiveTools([...next]);
  }
  const tools: ToolDefinition[] = [
    {
      name: "plugin_project",
      label: "项目插件",
      exposure: "model-only",
      executionMode: "sequential",
      description:
        "在当前项目注册可复用的 CLI，或开发、安装、维护带工具和页面的插件。guide 查看参数和示例。除 guide、tools、skill、data、environment、slots、list、inspect 外需要完全访问。测试会执行代码，安装后按加载配置生效。",
      parameters: schema(
        {
          action: {
            ...string,
            description:
              "guide、tools、environment、slots、list、inspect、skill、read、write、build、test、install、register_cli、import、export、configure、rollback、remove、logs、service、data",
          },
          input: {
            ...object,
            description: "tools 实时查项目工具，不激活。query 按名称或用途筛选，name 查参数。skill 可传 id、skill、file。data 传 ref 读取完整数据。",
          },
        },
        ["action"],
      ),
      async execute(call, raw, signal) {
        assertLive();
        const { action, input = {} } = z
          .strictObject({ action: z.string(), input: z.record(z.string(), z.unknown()).optional() })
          .parse(raw);
        if (action === "guide") return toolResult(guide);
        if (action === "tools") {
          const { name, query } = z.strictObject({ name: z.string().optional(), query: z.string().optional() }).parse(input);
          const needle = query?.trim().toLowerCase();
          const active = new Set(api?.getActiveTools());
          const matches = (api?.getAllTools() ?? []).filter(t => t.exposure !== "hidden" &&
            (!name || t.name === name) && (!needle || (t.name + " " + t.description).toLowerCase().includes(needle)));
          return toolResult(matches.map(t => ({ name: t.name, active: active.has(t.name), mode: t.exposure ?? "direct",
            ...(name || needle ? { description: t.description } : {}), ...(name ? { parameters: t.parameters } : {}) })));
        }
        if (action === "skill") return toolResult(host.skill(input));
        if (action === "data") return toolResult(host.cards.readData(session, z.uuid().parse(input.ref)));
        const request = { ...input, action };
        const safe = ["environment", "slots", "list", "inspect"].includes(action);
        const authorize = safe ? { ...auth(signal), manage: assertLive } : auth(signal);
        const run = () =>
          host.run<unknown>(session, authorize, (scope) =>
            action === "register_cli" ? host.registerCli(input, scope) : host.packages.admin(request, scope),
          );
        if (!safe) manage();
        const receipt = await (safe || ["read", "logs", "export"].includes(action)
          ? run()
          : registry.once<unknown>(JSON.stringify(["agent", session, call]), request, run));
        const id = (receipt as { id?: string })?.id;
        if (action === "inspect" && id) {
          const entry = host.directory(session).entries.find((r) => r.id === id);
          return toolResult({
            ...(receipt as object),
            placements: entry?.placements,
            components: entry?.components,
            dataSources: registry.get(id)?.manifest.dataSources,
          });
        }
        const result =
          id && ["install", "rollback", "configure"].includes(action)
            ? { receipt, tools: host.directory(session).entries.find((r) => r.id === id)?.tools }
            : receipt;
        return toolResult(result);
      },
    },
    {
      name: "ui_catalog",
      label: "查询界面组件",
      exposure: "model-only",
      prepareLoadout: display.prepareLoadout,
      description:
        "按用途搜索项目界面组件，或按 ID 批量查契约和样例。支持文件变更选择、数据图表、表单和已安装插件。",
      parameters: schema({
        target: { type: "string", enum: ["desktop"] },
        query: string,
        ids: { type: "array", items: string },
        plugin: string,
        surface: { enum: ["chat"], type: "string", description: "项目聊天卡片" },
        detail: { type: "string", enum: ["summary", "contract", "example"] },
        limit: { type: "integer", minimum: 1 },
        cursor: { type: "integer", minimum: 0 },
      }),
      async execute(_id, raw) {
        assertLive();
        display.check();
        return toolResult(host.cards.catalog(raw));
      },
    },
    {
      name: "render_ui",
      label: "交互卡片",
      exposure: "model-only",
      executionMode: "sequential",
      description:
        "在项目聊天展示或更新交互卡片，已配对的手机和移动网页可在同一会话查看和提交。root 是 {type,props?,children?,bind?}。例如 core/changes@1 供用户选择变更文件。更新时同时传 uiId 和 expectedRevision，相同字段沿用兼容的输入。返回卡片 ID、修订号和保存状态，不代表用户已提交。",
      parameters: schema(
        {
          target: { type: "string", enum: ["desktop"] },
          opId: { ...string, description: "同次展示重试可复用此标识" },
          root: { ...object, description: "组件树。基础类型包括 column、row、text、metric、bars、list、checklist、input、button。输入项用唯一 id，提交按钮用 action=submit 和 fields 指定字段。" },
          fallback: { ...string, description: "不支持此界面时可直接阅读的说明或结果" },
          uiId: { ...string, format: "uuid", description: "更新已有卡片的 ID，新建时省略" },
          expectedRevision: { type: "integer", minimum: 1, description: "更新前的卡片修订号" },
        },
        ["root", "fallback"],
      ),
      async execute(call, raw) {
        assertLive();
        display.check();
        const { opId } = z.looseObject({ opId: z.string().min(1).optional() }).parse(raw);
        const card = await registry.once(JSON.stringify(["render", session, opId ?? call]), raw, async () =>
          host.cards.render(session, raw, (id) => {
            const turns = listTurnFileChanges(manager, host.root);
            const change = id ? turns.find((t) => t.id === id) : turns.at(-1);
            if (!change) throw Error("当前会话没有匹配的已记录文件变更");
            return {
              turnId: change.id,
              items: change.files.map((f) => ({
                id: f.path,
                label: f.path,
                detail: f.unavailable ? "需重新核对" : "+" + (f.added ?? 0) + "  −" + (f.removed ?? 0),
              })),
            };
          }),
        );
        host.notify();
        return toolResult(card);
      },
    },
  ];
  const stampsFor = (name: string) => {
    const own = published.get(name);
    if (own?.mode === "deferred" || own?.mode === "codemode") return own.stamp;
    if (onDemand.has(name)) return "native:" + name;
  };
  let remembered: Record<string, string> = {};
  // Resolve collisions after all extension factories load and before Pi takes its initial tool snapshot.
  function prepare(names: Iterable<string>) {
    registry.reserveTools(names);
    sync();
  }
  const extension: InlineExtension = {
    name: projectName,
    hidden: true,
    factory: (pi) => {
      api = pi;
      pi.on("tool_result", (e) => {
        if (e.toolName !== "tool_search" || e.isError) return;
        const stamps: Record<string, string> = {};
        for (const n of pi.getActiveTools()) {
          const stamp = stampsFor(n);
          if (stamp) stamps[n] = stamp;
        }
        if (JSON.stringify(stamps) !== JSON.stringify(remembered)) {
          pi.appendEntry(marker, stamps);
          remembered = stamps;
        }
      });
    },
  };
  async function bind(s: AgentSession) {
    if (!api) return;
    const branch = manager.getBranch();
    const prior = branch.filter((e) => e.type === "custom" && e.customType === marker).at(-1);
    const stamps = prior?.type === "custom" ? (prior.data as Record<string, string>) : undefined;
    const { getCurrentTools } = await import("@earendil-works/pi-ai");
    const last = getCurrentTools(
      branch.flatMap((e) => (e.type === "message" && e.message.role === "system" ? [e.message] : [])),
    );
    const active = s.getActiveToolNames();
    const delayed = new Set(
      s
        .getAllTools()
        .filter((t) => (t.exposure === "deferred" || t.exposure === "codemode") && stampsFor(t.name))
        .map((t) => t.name),
    );
    const next = new Set(active.filter((n) => !delayed.has(n)));
    for (const { name } of last) {
      const stamp = stampsFor(name);
      if (!stamp || !delayed.has(name) || stamps?.[name] !== stamp) continue;
      next.add(name);
      remembered[name] = stamp;
    }
    if (JSON.stringify([...next]) !== JSON.stringify(active)) s.setActiveToolsByName([...next]);
    discovery();
    const off = registry.subscribe(() => {
      sync();
      discovery();
    });
    display.bind(s);
    host.sessions.set(session, inspect);
    api.on("session_shutdown", () => {
      disposed = true;
      off();
      if (host.sessions.get(session) === inspect) host.sessions.delete(session);
    });
  }
  return { tools, extension, prepare, bind, definitions: projectDefinitions };
}
