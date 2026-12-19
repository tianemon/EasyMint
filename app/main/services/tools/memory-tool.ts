import { getDefineToolFn } from "../pi-sdk";
import { memoryEditParameters } from "../memory/markdown";
import type { MemoryService, MemorySessionContext } from "../memory/service";

export async function createMemoryTool(service: MemoryService, getContext: () => MemorySessionContext) {
  const define = await getDefineToolFn();
  return define({
    name: "memory",
    label: "记忆",
    executionMode: "sequential",
    description: "read 查询记忆；save 新增、更正或移除自然语言 Markdown 记忆。用户明确要求记住、更正或忘记时当轮保存，用户要求全局时指定 global。已有内容自动去重。更正或移除先核对范围和唯一原文，缺少原文时用 read 查询。replace 指定原文，移除时另传空字符串 markdown。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "save"] },
        scope: { type: "string", enum: ["global", "project"], description: "读取默认包含全局和当前项目。保存默认使用当前项目，无项目时使用全局。" },
        query: { type: "string", description: "读取时可按主题或关键词查找。" },
        history: { type: "boolean", description: "读取时是否一并查找已保留的历史和经验。" },
        ...memoryEditParameters,
      },
      required: ["action"],
      additionalProperties: false,
    },
    execute: async (_id: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const context = getContext();
      const scope = params.scope === "global" || params.scope === "project" ? params.scope : undefined;
      let text: string;
      if (params.action === "read") {
        text = service.readForAgent(context, typeof params.query === "string" ? params.query : "", scope, params.history === true);
      } else if (params.action === "save" && typeof params.markdown === "string"
          && (params.replace === undefined || typeof params.replace === "string")
          && (params.markdown.trim() || params.replace?.trim())) {
        const changed = await service.remember(context, { markdown: params.markdown, replace: params.replace }, scope, signal);
        if (params.replace?.trim()) {
          text = !changed ? "记忆未发生变化。" : params.markdown.trim() ? "记忆已更正。" : "记忆已移除。";
        } else {
          text = changed ? "记忆已保存。" : "这段记忆已存在。";
        }
      } else {
        throw new Error("请读取记忆或提供要保存、更正的 Markdown");
      }
      return { content: [{ type: "text" as const, text }], details: undefined };
    },
  });
}
