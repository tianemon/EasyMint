import type { ToolDefinition } from "../pi-sdk";
import { createDependencyTool } from "../tools/dependency-tool";
import { createEnvironmentTool } from "../tools/environment-tool";
import { createImportTools } from "../import-tools";
import { createProductTools } from "../builtin-mcp";

type Contribution = ToolDefinition | ToolDefinition[] | null | undefined;
type Factory = () => Contribution | Promise<Contribution>;
export type NativeModule = { id: string; create: Factory };
export function workspaceModules(root: string) {
  return {
    workbench: { id: "工作台工具", create: () => createProductTools(root) },
    imports: { id: "文档导入", create: () => createImportTools() },
    environment: [
      { id: "依赖管理", create: () => createDependencyTool(root) },
      { id: "环境管理", create: () => createEnvironmentTool(root) },
    ],
  } satisfies Record<string, NativeModule | NativeModule[]>;
}

// Preserve declaration order. A failed or conflicting module cannot silently
// replace an existing operation, or leave half its methods behind.
export function nativeRegistry() {
  const tools: ToolDefinition[] = [],
    failures: string[] = [];
  const names = new Set<string>();
  const load = async (id: string, create: Factory) => {
    try {
      const result = await create();
      const group = !result ? [] : Array.isArray(result) ? result : [result];
      const members = new Set<string>();
      for (const tool of group) {
        if (names.has(tool.name) || members.has(tool.name)) throw Error("工具重名：" + tool.name);
        members.add(tool.name);
      }
      for (const name of members) names.add(name);
      tools.push(...group);
    } catch (error) {
      failures.push(id);
      console.error("[agent] tool creation failed:", id, error);
    }
  };
  const mount = async (...modules: NativeModule[]) => {
    for (const m of modules) await load(m.id, m.create);
  };
  return { tools, failures, load, mount };
}

// Only applied where the SDK search extension is actually available.
export const onDemand = new Set(["generate_image", "list_image_models"]);
const interactive = new Set(["ask_user", "import_skill", "import_mcp_server", "manage_skill", "subAgent", "stop_agent"]);
export function projectDefinitions(tools: ToolDefinition[]) {
  return tools.map(t => {
    if (t.exposure && t.exposure !== "direct") return t;
    if (interactive.has(t.name)) return { ...t, exposure: "model-only" as const };
    return onDemand.has(t.name) ? { ...t, exposure: "deferred" as const } : t;
  });
}
