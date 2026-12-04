import { z } from "zod";
import { WORKER_MEMORY_SCOPES, type PreparedRole, type WorkerMemoryScope } from "../../../shared/agent-templates";
import { isSafeSessionId } from "../../../shared/session-id";
import { getDefineToolFn, type ToolDefinition } from "../pi-sdk";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "../project-directory";
import type { Store } from "../store";
import { memoryAllowance } from "./context";
import { memoryFile, readMemoryExcerpts } from "./markdown";
import { sessionCanReadMemory } from "./service";

export const workerMemoryScopes = z.array(z.enum(WORKER_MEMORY_SCOPES))
  .transform(values => WORKER_MEMORY_SCOPES.filter(scope => values.includes(scope)));
export const workerMemoryParameter = {
  type: "array" as const, items: { type: "string" as const, enum: WORKER_MEMORY_SCOPES },
  description: "子 Agent 可按需只读的记忆范围。project 为任务绑定项目，global 为全局。省略时已绑定登记项目的执行角色默认 project，资料调查默认空。传 [] 关闭本轮记忆读取。",
};

export function bindWorkerMemory(role: PreparedRole, requested: WorkerMemoryScope[] | undefined,
    parentSessionId: string | undefined, projectId?: string, prior?: PreparedRole | null): PreparedRole {
  if (requested === undefined && prior !== undefined) return { ...role, memory: prior?.memory };
  const scopes = requested ?? (projectId && role.profile !== "web-research" ? ["project"] : []);
  if (scopes.includes("project") && !projectId) throw new Error("project 记忆需要本次任务绑定一个登记项目。");
  if (!scopes.length) return { ...role, memory: undefined };
  if (!parentSessionId || !isSafeSessionId(parentSessionId)) {
    if (requested?.length) throw new Error("无法确认委派会话的记忆设置。");
    return { ...role, memory: undefined };
  }
  return { ...role, memory: { scopes, parentSessionId, ...(scopes.includes("project") ? {projectId} : {}) } };
}

/** A read-only Pi tool. File paths and the session whose memory setting applies are host-owned. */
export async function workerMemoryTools(store: Store, memory: PreparedRole["memory"], directory: ProjectDirectory | undefined,
    check: () => void): Promise<ToolDefinition[]> {
  if (!memory) return [];
  const scopes = workerMemoryScopes.parse(memory.scopes);
  if (!scopes.length || !sessionCanReadMemory(store, memory.parentSessionId)) return [];
  const define = await getDefineToolFn();
  return [define({
    name: "memory", label: "查询任务记忆",
    description: "按需查询本次派单开放的 Markdown 记忆。scope 省略时查本轮可读范围，回顾历史时可用 history。",
    parameters: { type: "object", properties: {
      action: { type: "string", enum: ["read"] },
      scope: { type: "string", enum: scopes },
      query: { type: "string", description: "要查的主题或关键词" },
      history: { type: "boolean", description: "同时查询所选范围的记忆历史" },
    }, required: ["action"], additionalProperties: false },
    async execute(_id, raw, signal, _update, ctx) {
      check();
      signal?.throwIfAborted();
      if (!sessionCanReadMemory(store, memory.parentSessionId)) throw new Error("委派会话已关闭记忆。");
      const { scope, query, history } = z.object({
        action: z.literal("read"), scope: z.enum(WORKER_MEMORY_SCOPES).optional(),
        query: z.string().trim().max(500).optional(), history: z.boolean().optional(),
      }).strict().parse(raw);
      if (scope && !scopes.includes(scope)) throw new Error("该记忆范围未在本次派单中指定。");
      const selected = scope ? [scope] : scopes;
      if (selected.includes("project")) {
        const project = store.getProjects().find(row => row.id === memory.projectId);
        if (!memory.projectId || !project || !directory || !sameProjectDirectory(directory, bindProjectDirectory(project.path))) {
          throw new Error("任务绑定的记忆项目已变化，请重新确认。");
        }
      }
      const budget = memoryAllowance(ctx.getContextUsage?.());
      if (budget < 120) throw new Error("当前上下文空间不足，无法读取记忆。");
      const home = store.getDataDir();
      const sources = selected.flatMap(item => {
        const id = item === "project" ? memory.projectId : undefined;
        const title = item === "project" ? "当前项目" : "全局";
        return [{ title: title + "记忆", file: memoryFile(home, id) },
          ...(history ? [{ title: title + "历史及经验", file: memoryFile(home, id, true), archive: true }] : [])];
      });
      const text = readMemoryExcerpts(sources, budget, query ?? "");
      return { content: [{type:"text" as const, text: text || "未找到匹配的记忆。"}], details: undefined };
    },
  })];
}
