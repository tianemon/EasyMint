import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "../pi-sdk";
import { z } from "zod";
import type { ToolContext } from "../mibo-agents/catalog";
import type { PluginLoading } from "../mibo-agents/loading";
import { result } from "../mibo-agents/tools";
import { inputs, localized } from "./schema";
import { contractStamp, toolMode, type PackageRuntime } from "./runtime";

/** One stable management tool. Project content, tests, views and skills are fetched only on request. */
export function packageTools(
  runtime: PackageRuntime,
  ctx: ToolContext,
  loading: PluginLoading,
  owners: Map<string, string>,
  legacy: ExtensionFactory,
) {
  let sdk: ExtensionAPI;
  const published = new Map<string, { plugin: string; stamp: string }>();
  const refresh = (plugin?: string) => {
    const config = loading.read();
    const current = new Set<string>();
    const deactivate = new Set<string>();
    for (const row of runtime.store.all()) {
      if (plugin && plugin !== row.id) continue;
      for (const op of row.manifest.operations) {
        const spec = op.tool;
        if (!spec) continue;
        const name = spec.name;
        // A newly installed host module takes precedence over a stale package.
        // This must not prevent any other tool or the chat itself from starting.
        if (runtime.store.hostOwns(name) || (owners.has(name) && !published.has(name))) continue;
        const stamp = contractStamp(row, op, config);
        const exposure = toolMode(row, op, config);
        current.add(name);
        owners.set(name, row.id);
        const prior = published.get(name);
        if (prior?.stamp === stamp) continue;
        if (prior && exposure !== "direct" && exposure !== "model-only") deactivate.add(name);
        const fn: ToolDefinition = {
          name,
          label: spec.title ? localized(spec.title) : name,
          description: spec.description,
          parameters: inputs(op) as ToolDefinition["parameters"],
          executionMode: "sequential",
          exposure,
          async execute(_id, raw, signal) {
            const guard = () => {
              ctx.check();
              const latest = runtime.store.get(row.id);
              const actual = latest?.manifest.operations.find((v) => v.tool?.name === name);
              if (
                !latest ||
                !actual ||
                runtime.store.hostOwns(name) ||
                exposure === "hidden" ||
                contractStamp(latest, actual, loading.read()) !== stamp
              )
                throw Error("插件已更新或停用，请重新获取工具。");
            };
            guard();
            const latest = runtime.store.get(row.id)!;
            return result(await runtime.execute(latest, op.id, raw, { check: guard, manage: ctx.checkCli, signal }));
          },
        };
        sdk.registerTool(fn);
        published.set(name, { plugin: row.id, stamp });
      }
    }
    for (const [name, old] of published) {
      if ((plugin && plugin !== old.plugin) || current.has(name)) continue;
      sdk.registerTool({
        name,
        label: name,
        description: "已移除",
        parameters: { type: "object", properties: {} },
        exposure: "hidden",
        async execute() {
          throw Error("插件已移除。");
        },
      });
      published.delete(name);
      owners.delete(name);
      deactivate.add(name);
    }
    if (plugin) {
      loading.updateDiscovery(config);
      if (deactivate.size) sdk.setActiveTools(sdk.getActiveTools().filter((n) => !deactivate.has(n)));
    }
  };
  const extension: ExtensionFactory = async (pi) => {
    sdk = pi;
    await legacy(pi);
    refresh();
    const unsubscribe = runtime.store.subscribe(refresh);
    pi.on("session_shutdown", () => {
      unsubscribe();
    });
  };
  const manager: ToolDefinition = {
    name: "plugin_project",
    label: "插件项目",
    executionMode: "sequential",
    exposure: "model-only",
    description:
      "开发、安装和维护 MiBo 插件包。构建生成候选，测试会实际运行代码，安装后按配置加载。主机程序使用服务账号。详细工程格式见 builtin/plugin-development。",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", description: "environment、slots、list 查询环境、入口和安装列表。inspect、read、write、build、test、install、import、export、configure、rollback、remove、service、logs 操作插件。" },
        input: { type: "object", description: "按 id 定位。read 默认草稿，installed=true 读取安装版。write 传 manifest、files 或 fileIds，和 build 使用草稿 revision。仅供用户从宫格打开的功能在 manifest.placements 声明 mibo.features，纯后台工具可省略 placements。import 传 fileId 或 bundle。test、install 传候选 digest。安装及变更传安装 revision，新建为 0。configure 可指定工具 name 和 enabled、mode。rollback 的 version 填历史修订号，service 的 state 为 start、health 或 stop。" },
      },
      additionalProperties: false,
    },
    async execute(callId, raw, signal) {
      const { action, input = {} } = z
        .strictObject({ action: z.string(), input: z.record(z.string(), z.unknown()).optional() })
        .parse(raw);
      const check = () => {
        signal?.throwIfAborted();
        ctx.checkCli();
      };
      check();
      const request: Record<string, unknown> = { ...input, action };
      // An authorized file reference goes directly to the project. Neither the
      // attachment body nor the compiled bundle needs a round trip through Pi.
      if (action === "write" && input.fileIds) {
        const sources = z.record(z.string(), z.string()).parse(input.fileIds);
        const files = z.record(z.string(), z.string()).parse(input.files ?? {});
        for (const [relative, fileId] of Object.entries(sources)) {
          if (Object.hasOwn(files, relative)) throw Error("同一文件不能同时提供正文和引用：" + relative);
          check();
          const file = await ctx.readFile({ fileId }, signal);
          Object.defineProperty(files, relative, {
            value: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
            enumerable: true,
          });
        }
        request.files = files;
        delete request.fileIds;
      }
      if (action === "import" && typeof input.fileId === "string") {
        const file = await ctx.readFile({ fileId: input.fileId }, signal);
        request.bundle = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
        delete request.fileId;
      }
      const run = async () => {
        const outcome = await runtime.admin(request, { check, manage: check, signal });
        check();
        if (action === "export")
          return ctx.saveAttachment(String(input.id) + ".mibo.json", JSON.stringify(outcome), check);
        return outcome;
      };
      const mutation = ["write", "install", "remove", "configure", "rollback", "export", "test", "service"].includes(
        action,
      );
      const outcome = mutation
        ? await runtime.store.once(JSON.stringify(["package", ctx.runId, callId]), request, run)
        : await run();
      if (["install", "rollback", "configure"].includes(action)) {
        const id = z.object({ id: z.string() }).parse(outcome).id;
        const row = runtime.store.get(id);
        const active = new Set(sdk.getActiveTools()),
          config = loading.read();
        const tools =
          row?.manifest.operations.flatMap((o) =>
            o.tool ? [{ name: o.tool.name, mode: toolMode(row, o, config), visible: active.has(o.tool.name) }] : [],
          ) ?? [];
        return result({ receipt: outcome, currentRevision: row?.revision, tools });
      }
      return result(outcome);
    },
  };
  return { manager, extension };
}
