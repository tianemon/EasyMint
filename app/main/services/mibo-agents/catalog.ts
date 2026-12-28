import type { ToolDefinition } from "../pi-sdk";
import type { DialogueRuntime } from "./runtime";
import type { PaperStore } from "../paper/store";
import { miboTodoTool } from "../mibo-todo-tool";
import type { Snapshot } from "../../../extensions/library/tools";
import type { PackageRuntime } from "../mibo-packages/runtime";
import { packageTools } from "../mibo-packages/tools";
import { nativeBindings } from "../mibo-packages/builtin.generated";
import { PluginLoading } from "./loading";
import { assembleMiBoMainTools } from "../mibo-modules";
import { localRegistry } from "./registry";
import { type DialogueBindings, dialogueTools } from "./dialogue-tools";
import { tool } from "./tools";
import { skillRoots, skillTools } from "./skills";
import { miBoFeatures, type FeatureId } from "../../../shared/mibo-features";
import { z } from "zod";
import { readFileTool, type ReadPrivateFile } from "./files";

/** A factory is invoked once per SDK session. Dependencies are services, not
 * other tools. The trigger supplies current authority, never a role loadout. */
export interface ToolContext extends DialogueBindings {
  papers: PaperStore;
  packages: PackageRuntime;
  librarySnapshot: Snapshot;
  saveAttachment: import("../../../extensions/ledger/store").SaveExport;
  readFile: ReadPrivateFile;
  todos: Parameters<typeof miboTodoTool>[0];
  notify: () => void;
  notifyPapers: () => void;
  enabled: (id: string) => boolean;
  check: () => void;
  manage: () => void;
  setExtension: (id: FeatureId, enabled: boolean) => Promise<boolean>;
  checkCli: () => void;
  checkTodo: () => void;
  checkNotes: () => void;
}

/** Trusted installed modules receive the facts of this invocation. They do not
 * acquire a device, filesystem or the ability to invoke other tools from it. */
export type ModuleContext = Pick<ToolContext, "actor" | "runId" | "enabled" | "check">;
export type MiBoModule<T extends ModuleContext = ModuleContext> = {
  id: string;
  title?: string;
  defaultEnabled?: boolean;
  capability?: string;
  installed?: () => boolean;
  guard?: (context: T) => void;
  tools: (context: T, guard: () => void) => ToolDefinition[];
};

function management(extra: readonly MiBoModule[]): MiBoModule<ToolContext> {
  return {
    id: "extensions",
    tools: ({ enabled, manage, setExtension, packages, dialogues: { store } }, guard) => [
      tool(
        "list_extensions",
        "查看功能扩展",
        "列出当前 MiBo 注册的功能扩展、ID 和开关状态。",
        z.strictObject({}),
        guard,
        () => [
          ...packages.store.all().map((p) => ({
            id: p.id,
            title: typeof p.manifest.title === "string" ? p.manifest.title : p.manifest.title["zh-CN"],
            enabled: p.enabled,
          })),
          ...miBoFeatures.map((f) => ({ id: f.id, title: f.title, enabled: enabled(f.id) })),
          ...extra.map((f) => ({
            id: f.id,
            title: f.title ?? f.id,
            enabled: store.moduleEnabled(f.id, f.defaultEnabled) && (!f.capability || enabled(f.capability)),
          })),
        ],
      ),
      tool(
        "set_extension",
        "启停功能扩展",
        "启停指定功能扩展，返回开关状态。需要管理设备授权，停用保留已有资料。",
        z.strictObject({ id: z.string().min(1), enabled: z.boolean() }),
        guard,
        async (a) => {
          manage();
          const feature = miBoFeatures.find((f) => f.id === a.id);
          if (feature) return { id: a.id, enabled: await setExtension(feature.id, a.enabled) };
          const pack = packages.store.get(a.id);
          if (pack)
            return { id: a.id, enabled: packages.store.edit(a.id, pack.revision, { enabled: a.enabled }).enabled };
          const extension = extra.find((f) => f.id === a.id);
          if (!extension) throw Error("找不到该扩展。");
          store.setModule(extension.id, a.enabled);
          return { id: a.id, enabled: a.enabled && (!extension.capability || enabled(extension.capability)) };
        },
      ),
    ],
  };
}
const privateModules: readonly MiBoModule<ToolContext>[] = [
  {
    id: "agents",
    capability: "dispatch",
    tools: dialogueTools,
  },
  {
    id: "files",
    tools: ({ readFile }, guard) => [readFileTool(readFile, guard)],
  },
  ...nativeBindings.filter((binding) => binding.order < 20),
  {
    id: "todos",
    guard: (ctx) => ctx.checkTodo(),
    tools: ({ todos, notify }, guard) => [miboTodoTool(todos, guard, notify)],
  },
  ...nativeBindings.filter((binding) => binding.order >= 20),
];

function bindModules<T extends ModuleContext>(
  context: T,
  modules: readonly MiBoModule<T>[],
  ownership: Map<string, string>,
) {
  const tools: ToolDefinition[] = [];
  const ids = new Set<string>();
  for (const module of modules) {
    if (ids.has(module.id)) throw Error("MiBo 扩展重复注册：" + module.id);
    ids.add(module.id);
    const active = () =>
      (!module.capability || context.enabled(module.capability)) && (!module.installed || module.installed());
    if (!active()) continue;
    const guard = () => {
      if (module.guard) module.guard(context);
      else context.check();
      if (!active()) throw Error("扩展已停用：" + module.id);
    };
    for (const tool of module.tools(context, guard)) {
      if (
        tool.name.startsWith("local_fn_") ||
        tool.name === "plugin_project" ||
        ["tool_search", "codemode"].includes(tool.name) ||
        ownership.has(tool.name)
      )
        throw Error("工具名称冲突：" + tool.name);
      ownership.set(tool.name, module.id);
      tools.push({
        ...tool,
        execute(...args: Parameters<ToolDefinition["execute"]>) {
          args[2]?.throwIfAborted();
          guard();
          return tool.execute(...args);
        },
      });
    }
  }
  return tools;
}

// Tools with no need for a user's private conversation can also run on a
// bounded brief (e.g. drawing from a selection). The SDK receives no extra
// prose or automatic tool calls on account of the installed extensions.
function baseModules(
  store: DialogueRuntime["store"],
  extra: readonly MiBoModule[],
  manage?: () => void,
  packages?: PackageRuntime,
): MiBoModule[] {
  return [
    { id: "skills", tools: (_, guard) => skillTools(store, () => skillRoots(store.base), guard, manage, packages) },
    ...extra.map((module) => ({
      id: module.id,
      capability: module.capability,
      installed: () =>
        (!module.installed || module.installed()) && store.moduleEnabled(module.id, module.defaultEnabled),
      tools(ctx: ModuleContext, guard: () => void) {
        const safeContext = {
          actor: structuredClone(ctx.actor),
          runId: ctx.runId,
          enabled: ctx.enabled,
          check: ctx.check,
        };
        const check = () => {
          guard();
          module.guard?.(safeContext);
        };
        return module.tools(safeContext, check).map((t) => ({
          ...t,
          execute(...args: Parameters<ToolDefinition["execute"]>) {
            module.guard?.(safeContext);
            return t.execute(...args);
          },
        }));
      },
    })),
  ];
}

// These affect user-facing state or authorization. Keep them out of SDK scripts.
const interactive = new Set([
  "set_extension",
  "register_tool",
  "manage_tool",
  "manage_skill",
  "request_project_access",
  "mibo_channel_reply",
  "mibo_owner_delivery",
  "mibo_file_link",
  "finish_task_report",
  "call_chat",
]);

export function conversationTools(context: ToolContext, extra: readonly MiBoModule[] = []) {
  if (extra.some((m) => ["builtin", "local", "registry", "*"].includes(m.id)))
    throw Error("扩展 ID 与系统保留名称冲突。");
  const ownership = new Map<string, string>();
  const loading = new PluginLoading(context.dialogues.store, extra, context.packages);
  const registry = localRegistry(
    context.dialogues.store,
    context.runId,
    context.check,
    ownership,
    loading,
    context.checkCli,
  );
  for (const tool of registry.tools) ownership.set(tool.name, "registry");
  const tools = bindModules(
    context,
    [
      management(extra),
      ...privateModules,
      ...baseModules(context.dialogues.store, extra, context.manage, context.packages),
    ],
    ownership,
  );
  const wrapped = tools.map((t) => {
    const id = ownership.get(t.name)!;
    return extra.some((m) => m.id === id) ? loading.wrap(id, t) : t;
  });
  context.packages.store.reserveTools(ownership.keys());
  const installer = packageTools(context.packages, context, loading, ownership, registry.extension);
  ownership.set(installer.manager.name, "registry");
  return {
    tools: [...registry.tools, ...wrapped, installer.manager],
    extension: installer.extension,
    prepare: () => loading.prepare(ownership),
    assemble(...args: Parameters<typeof assembleMiBoMainTools>) {
      const [parts, scope] = args;
      const available = assembleMiBoMainTools(parts, scope);
      for (const tool of available) if (interactive.has(tool.name)) tool.exposure = "model-only";
      if (!scope.review?.automatic) loading.applyBuiltins(available, ownership);
      return available;
    },
    inspect(available: ToolDefinition[]) {
      const { actor, runId, enabled, check } = context;
      // Only expose the narrow public factory context, including for disabled modules.
      const definitions = new Map(
        extra.map((m) => {
          const registered = available.filter((t) => ownership.get(t.name) === m.id);
          return [m.id, registered.length ? registered : m.tools({ actor, runId, enabled, check }, check)] as const;
        }),
      );
      return loading.inspect(available, ownership, definitions);
    },
  };
}

export function briefTools(store: DialogueRuntime["store"], context: ModuleContext, extra: readonly MiBoModule[] = []) {
  const ownership = new Map<string, string>();
  const loading = new PluginLoading(store, extra);
  const tools = bindModules(context, baseModules(store, extra), ownership).map((t) => {
    const id = ownership.get(t.name)!;
    return id === "skills" ? t : loading.wrap(id, t);
  });
  return { tools, prepare: () => (extra.length ? loading.prepare(ownership) : undefined) };
}
