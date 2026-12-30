import type { AgentSession, ToolDefinition } from "./pi-sdk";

export function createConversationTitleTool(getSession: () => AgentSession): ToolDefinition {
  let previousTitle: string | undefined;
  return {
    name: "conversation_title",
    label: "对话标题",
    defaultActive: true,
    description: "对话开始后，为当前对话取一个简短的标题，最多 15 个汉字或 30 个英文字符。",
    parameters: {
      type: "object",
      properties: { title: { type: "string", description: "对话标题" } },
      required: ["title"],
    } as ToolDefinition["parameters"],
    async execute(_id, { title }: { title: string }, signal) {
      signal?.throwIfAborted();
      const session = getSession();
      // Preserve a title supplied by the user while the model was working.
      if (session.sessionName && session.sessionName !== previousTitle) {
        return { content: [{ type: "text", text: "已保留现有标题。" }], details: {} };
      }
      const name = title.trim();
      if (!name) throw new Error("对话标题不能为空。");
      session.setSessionName(name);
      previousTitle = name;
      return { content: [{ type: "text", text: "已命名：" + name }], details: { title: name } };
    },
  };
}
