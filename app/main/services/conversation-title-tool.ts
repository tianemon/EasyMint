import { INTENT_REQUIREMENT, withIntentParam } from "../../shared/tool-intent";
import type { AgentSession, ToolDefinition } from "./pi-sdk";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Limit the model's title, never the user's message. Keep emoji and combining marks intact. */
function fitTitle(value: string) {
  const text = value.replace(/\s+/gu, " ").trim();
  let remaining = 30;
  let end = 0;
  for (const { index, segment } of characters.segment(text)) {
    remaining -= /^[\x20-\x7e]$/u.test(segment) ? 1 : 2;
    if (remaining < 0) break;
    end = index + segment.length;
    if (!remaining) break;
  }
  return text.slice(0, end).trimEnd().replace(/(?:…+|\.{3,})$/u, "").trimEnd();
}

/** Bound by the host to one newly created project chat. No session ID in the model input. */
export function createConversationTitleTool() {
  let session: AgentSession | undefined;
  let owner: string | undefined;
  let receivedUserMessage = false;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    const live = session;
    session = undefined;
    if (!live) return;
    // The closed guard also protects against stale tool calls or a restored tool loadout.
    try {
      const active = live.getActiveToolNames();
      if (active.includes(tool.name)) live.setActiveToolsByName(active.filter(name => name !== tool.name));
    } catch (error) {
      console.warn("[agent] 无法从当前工具列表移除取名工具", error);
    }
  }

  const tool: ToolDefinition = {
    name: "conversation_title",
    label: "对话标题",
    promptSnippet: "仅在首轮为当前对话命名一次。",
    promptGuidelines: ["首轮读懂用户需求后，调用一次 conversation_title 为本次对话取名，然后正常处理用户请求。"],
    description: [
      "根据用户的主要诉求为当前对话拟一个简短、便于查找的标题。仅在首轮回复中调用一次。",
      "使用用户的语言，直接概括主题，不要复述整条消息或添加省略号。无需在回复中说明取名过程。",
      "最多 15 个汉字或 30 个英文字符，混排时一个汉字算两个英文字符。",
      INTENT_REQUIREMENT,
    ].join("\n"),
    parameters: withIntentParam({
      type: "object",
      properties: { title: { type: "string", description: "本次对话的简短标题", minLength: 1 } },
      required: ["title"],
      additionalProperties: false,
    }) as ToolDefinition["parameters"],
    async execute(_id, args: { title: string }, signal) {
      const live = session;
      if (!receivedUserMessage || closed || !live || live.sessionId !== owner || live.sessionName || signal?.aborted) {
        throw new Error("仅可在新对话首轮为当前未命名的对话取名一次。");
      }
      close();
      const title = fitTitle(args.title);
      if (!title) throw new Error("对话标题不能为空。");
      live.setSessionName(title);
      return { content: [{ type: "text", text: "已命名：" + title }], details: { title } };
    },
  };
  return {
    tool, close,
    bind(live: AgentSession) {
      session = live;
      owner = live.sessionId;
    },
    onUserMessage() {
      if (receivedUserMessage) close();
      receivedUserMessage = true;
    },
  };
}
