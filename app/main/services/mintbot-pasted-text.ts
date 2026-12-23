import { z } from "zod";
import { pastedTextReferences } from "./mintbot-attachments";
import { pastedTextStore } from "./pasted-text";
import type { getDefineToolFn } from "./pi-sdk";

type Message = { role: string; content?: unknown };
type BranchEntry = { type: string; customType?: string; data?: unknown; message?: Message };

/** Only earlier, still-visible inputs in the active branch can grant access. */
export function pastedHistoryMessages(branch: readonly BranchEntry[], positions: ReadonlyMap<string, { position: number }>, through: number): Message[] {
  const messages: Message[] = [];
  let owner: string | undefined;
  for (const entry of branch) {
    if (entry.type === "custom" && entry.customType === "mintbot-input") owner = typeof entry.data === "string" ? entry.data : undefined;
    else if (entry.type === "message" && entry.message?.role === "user") {
      const position = owner ? positions.get(owner)?.position : undefined;
      if (position && position <= through) messages.push(entry.message);
      owner = undefined;
    }
  }
  return messages;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map(block => block?.type === "text" && typeof block.text === "string" ? block.text : "").join("") : "";
}

export function createMintBotPastedTextTool(
  define: Awaited<ReturnType<typeof getDefineToolFn>>,
  currentIds: () => readonly string[],
  history: () => readonly Message[],
  store = pastedTextStore(),
  readDetails: () => Record<string, unknown> = () => ({}),
) {
  return define({
    name: "read_pasted_text_attachment",
    label: "读取粘贴的文本附件",
    description: "读取当前 MiBo 对话中用户粘贴的文本附件。可传完整 ID 或历史消息中显示的文件名。默认读取全文；可指定 offset 和 maxChars 读取范围，不能读取其他文件。",
    parameters: { type: "object", properties: {
      id: { type: "string", description: "用户消息中附件的 pastedTextId，或历史中显示的 pasted-text-XXXXXXXX.txt 文件名" },
      offset: { type: "integer", minimum: 0, description: "起始字符偏移，默认 0" },
      maxChars: { type:"integer", minimum:1, description:"可选，最多读取的字符数" },
    }, required: ["id"], additionalProperties: false },
    async execute(_callId: string, raw: unknown) {
      const { id, offset, maxChars } = z.object({ id: z.string().min(1).max(128), offset: z.number().int().nonnegative().optional(), maxChars:z.number().int().positive().optional() }).strict().parse(raw);
      const allowed = new Set(currentIds());
      for (const message of history()) {
        if (message.role === "user") for (const ref of pastedTextReferences(contentText(message.content))) allowed.add(ref);
      }
      const named = /^pasted-text-([0-9a-f]{8})\.txt$/i.exec(id);
      const matches = named ? [...allowed].filter(value => value.toLowerCase().startsWith(named[1]!.toLowerCase())) : [...allowed].filter(value => value === id);
      if (matches.length !== 1) throw new Error(matches.length ? "附件名称不唯一，请提供完整 ID。" : "该附件不属于当前对话。");
      const result = await store.read(matches[0]!, offset, maxChars);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: readDetails() };
    },
  });
}
