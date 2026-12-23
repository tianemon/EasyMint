import { getDefineToolFn } from "./pi-sdk";
import { pageToolText } from "./tool-text-page";
import { SUBAGENT_DOCUMENT_ENTRY, type SubagentDocument } from "./subagent-attachments";

type Entry = { type: string; customType?: string; data?: unknown };

/** Reads only uploaded text the host recorded in this child's current branch. */
export async function createSubagentDocumentTool(branch: () => readonly Entry[], checkProject: () => void) {
  const define = await getDefineToolFn(true);
  return define({
    name: "read_subagent_document", label: "读取本会话文档",
    description: "读取用户发到当前子会话的文档。使用附件中的 documentId 默认读取全文，可指定 offset 和 maxChars。",
    parameters: {
      type: "object" as const,
      properties: { id: { type: "string" as const }, offset: { type: "integer" as const, minimum: 0 }, maxChars:{type:"integer" as const,minimum:1} },
      required: ["id"], additionalProperties: false,
    },
    async execute(_call, params: { id: string; offset?: number; maxChars?:number }, signal) {
      signal?.throwIfAborted();
      checkProject();
      const document = branch().flatMap(entry => {
        if (entry.type !== "custom" || entry.customType !== SUBAGENT_DOCUMENT_ENTRY) return [];
        const doc = entry.data as Partial<SubagentDocument> | undefined;
        return doc?.id === params.id && typeof doc?.name === "string" && typeof doc?.text === "string" ? [doc as SubagentDocument] : [];
      });
      if (document.length !== 1) throw new Error("文档不存在或不属于当前子会话。");
      const doc = document[0]!;
      const page = pageToolText(doc.text, params.offset, params.maxChars);
      return { content: [{ type: "text" as const, text: JSON.stringify({ name: doc.name, ...page }) }], details: { nextOffset: page.nextOffset } };
    },
  });
}
