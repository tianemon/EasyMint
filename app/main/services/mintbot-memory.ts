import { z } from "zod";
import { unquotedUserText } from "./mintbot-tasks";
import type { MemoryService, MemorySessionContext } from "./memory/service";
import { getDefineToolFn } from "./pi-sdk";
import { memoryAllowance } from "./memory/context";
import { DOCUMENT_SEED } from "./memory/document-store";
import { applyMemoryEdits, memoryExcerpt } from "./memory/markdown";
import { messageText } from "./memory/source";
import type { MemoryDocumentScope } from "../../shared/memory";

const polite = /^(?:(?:请你|请|麻烦你|麻烦|帮我|please|could you)\s*)+/iu;
const durable = /记忆|长期|全局|偏好|约定|记住|以后|今后|从现在起|memory|preference|from now on/iu;
const reportedLead = /^(?:举例|例如|假设|如果我说|只是转述)|^(?:他|她|他们|同事|客户|别人|有人|对方|文档|记录|对话).{0,24}(?:说|写|告诉|要求|提到)|(?:说|写|告诉|要求|提到|原话|(?:said|wrote|asked|told)(?:\s+me)?)\s*[:：]?$/iu;
const clausePattern = /[^，,]+/gu;
const localScope = /本项目|这个项目|当前项目|本仓库|这个仓库|当前仓库|this project|this task|只针对.{0,10}(?:项目|任务)|这次任务/iu;
// An opt-out can apply to the cited sentence or explicitly refer to the preceding one.
const memoryVeto = /(?:不要|(?<![特区分辨识差])别|先不|不用|无需|无须|不必|不需要|不希望|不想|请勿|禁止)[^，,。；;！？!?\n]{0,8}(?:记录|记住|记下|记(?=$|[这那它入进到在，,。；;！？!?\s])|(?:存入|存进|写入|写进)(?:长期|全局)?记忆|(?:保存|更新|更正|撤销|删除|忘掉|忘记)[^，,。；;！？!?\n]{0,8}(?:偏好|记忆|约定))|\b(?:do not|don['’]t|never)\s+(?:remember|record|save (?:this|my preferences?|in memory)|(?:forget|revoke) (?:this|that|my preference))\b/iu;
const previousMemoryReference = /^\s*[这那]一?(?:条|句|段|件事)|\b(?:remember|record|save)\s+(?:this|that)(?:\s+(?:one|part|sentence))?\s*$/iu;
const readActions = ["search", "read_history"] as const;
const writeActions = ["save", "update", "revoke"] as const;
const transcriptRemoval = /(?:忘掉|忘记|清空|删除|撤销).{0,12}(?:原始对话|原始聊天|聊天记录|聊天历史|对话历史)|\b(?:forget|delete|clear)\b.{0,25}\b(?:chat|transcript|conversation)\b/iu;
const sentenceBoundary = /[。；;！？!?\n]|\.(?:\s|$)/u;
const sentenceContent = /(?:(?![。；;！？!?\n]|\.(?:\s|$)).)+/gu;

function memoryInstruction(text: string): string {
  const hide = (value: string) => " ".repeat(value.length);
  const withoutReferences = text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, hide)
    .replace(/^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu, hide);
  const direct = unquotedUserText(withoutReferences).replace(/`[^`\n]*`/gu, hide)
    .split(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu)[0];
  // Preserve source offsets so a write cannot cite a reported request elsewhere in the same turn.
  return direct.replace(sentenceContent, sentence => {
    const attribution = [...sentence.matchAll(clausePattern)].find(clause => reportedLead.test(clause[0].trim()));
    return attribution ? sentence.slice(0, attribution.index) + hide(sentence.slice(attribution.index)) : sentence;
  });
}

export function botMemoryIntent(text: string): "remember" | "correct" | "revoke" | "decision" | undefined {
  const direct = memoryInstruction(text).trim();
  if (memoryVeto.test(direct) || transcriptRemoval.test(direct) || localScope.test(direct) || /仅讨论|先讨论|例如|假设|如果我说|只是转述|暂时|本轮/iu.test(direct)) return;
  // Preserve suffix requests like "这条帮我记住", without promoting narrated or quoted requests.
  for (const sentence of direct.split(sentenceBoundary)) {
    for (const raw of sentence.split(/[，,]/u)) {
      const command = raw.trim().replace(polite, "");
      if (/^(?:(?:忘掉|忘记|撤销)\s*(?:这条|那条|这项|那项|这个|那个|以前|之前|先前|已保存|全局|长期|记忆|偏好|约定)|(?:forget|revoke)\b\s+(?:this|that|my|the)\b)/iu.test(command)) return "revoke";
      if (/^(?:(?:把|将)(?:这条|这个|先前的|之前的)?(?:全局|长期)?(?:记忆|偏好|约定).{0,15}(?:更新|纠正|更正|改一下|改成|改为)|(?:更新|更正)(?:这条|这个)?(?:记忆|长期偏好))/u.test(command)) return "correct";
      if (/^(?:更正(?:一下)?|纠正(?:一下)?|改口|我改口|我改主意了|把.+(?:记忆|约定).{0,12}(?:改|更新)|(?:之前|原来)(?:那条|说的|记的).{0,60}(?:改成|改为|更正)|correct|update my memory|i changed my mind)/iu.test(command) && durable.test(sentence)) return "correct";
      const remember = command.replace(/^这(?:一条|条|个偏好|个约定|件事)\s*/u, "").replace(polite, "");
      if (/^(?:(?:长期|永久)\s*)?(?:记住|记一下|记下来|保存(?:这条|为记忆)|remember\b|save this\b)/iu.test(remember)) return "remember";
    }
  }
  const start = direct.replace(polite, "");
  if (/^(?:今后|以后|从现在起|我的偏好是|going forward|from now on)/iu.test(start) ||
      /^(?:我决定|我确定|最终决定|定下来)/u.test(start) && durable.test(start)) return "decision";
}

function hasDirectMemoryQuote(text: string, quote: string) {
  const direct = memoryInstruction(text);
  const quoted = memoryInstruction(quote);
  if (/^(?:可以|好的|同意|没问题|是的|yes|ok|sure)[!。.\s]*$/iu.test(quote) || !/[\p{L}\p{N}]/u.test(quoted) || localScope.test(quoted) || transcriptRemoval.test(quoted)) return false;
  const sentences = [...direct.matchAll(sentenceContent)];
  const optOuts = sentences.flatMap((sentence, index) => {
    if (!memoryVeto.test(sentence[0])) return [];
    const previous = previousMemoryReference.test(sentence[0]) ? sentences[index - 1] : undefined;
    return [{ start: previous?.index ?? sentence.index, end: sentence.index + sentence[0].length }];
  });
  for (let offset = text.indexOf(quote); offset >= 0; offset = text.indexOf(quote, offset + quote.length)) {
    const end = offset + quote.length;
    if (direct.slice(offset, end) !== quoted) continue;
    if (!optOuts.some(span => span.start < end && offset < span.end)) return true;
  }
  return false;
}

export type MintBotMemoryContext = MemorySessionContext & { readOnly: boolean; signal?: AbortSignal };

function memorySource(context: MintBotMemoryContext, quote: string, toolCallId: string) {
  let called = false;
  for (let index = context.entries.length - 1; index >= 0; index--) {
    const entry = context.entries[index]!;
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "user") {
      if (called && messageText(message.content).includes(quote)) {
        return { sessionId: context.sessionId, entryId: entry.id };
      }
      break;
    }
    if (message.role === "assistant" && message.content.some(block =>
      block.type === "toolCall" && block.id === toolCallId && block.name === "write_memory")) called = true;
  }
  throw new Error("未找到本轮原话及对应的真实记忆工具调用。");
}

export async function createMintBotMemoryTools(memory: MemoryService, context: () => MintBotMemoryContext, userText: string,
    { readOnly = false, readEvidence }: { readOnly?: boolean; readEvidence?: (hasEvidence: boolean) => Record<string, unknown> } = {}) {
  const define = await getDefineToolFn();
  const searched = new Map<MemoryDocumentScope, { hash: string; text: string }>();
  const noMatch = "未找到匹配的记忆。";
  const scopeSchema = z.enum(["bot", "global"]).optional();
  function current(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const ctx = context();
    ctx.signal?.throwIfAborted();
    if (!memory.canRead(ctx.sessionId)) throw new Error("本机记忆已停用。");
    return ctx;
  }
  const reader = define({
    name: "memory", label: "查询本机记忆",
    description: "按主题查助手专属记忆和全局记忆。read_history 查全局档案，聊天原话用对话历史工具。",
    parameters: { type: "object", properties: {
      action: { type: "string", enum: readActions },
      scope: { type: "string", enum: ["bot", "global"], description: "省略时检索两个范围。" },
      query: { type: "string" },
    }, additionalProperties: false },
    async execute(_id: string, raw: unknown, signal?: AbortSignal) {
      const ctx = current(signal);
      const input = z.object({ action: z.enum(readActions).default("search"), scope: scopeSchema,
        query: z.string().trim().max(500).optional() }).strict().parse(raw);
      let text: string;
      if (input.action === "read_history") {
        if (input.scope === "bot") throw new Error("请用本对话的历史工具回查原话。");
        text = memory.readForAgent(ctx, input.query, "global", true);
      } else {
        const budget = memoryAllowance(ctx.usage);
        if (budget < 120) throw new Error("当前上下文空间不足，无法读取记忆");
        const scopes: MemoryDocumentScope[] = input.scope ? [input.scope] : ["bot", "global"];
        const docs = scopes.map(scope => ({ scope, ...memory.readDocument(scope) }))
          .filter(doc => doc.content.trim() !== DOCUMENT_SEED.trim());
        const excerptBudget = Math.max(0, Math.floor(budget / Math.max(docs.length, 1)) - 24);
        text = docs.flatMap(doc => {
          const excerpt = memoryExcerpt(doc.content, excerptBudget, input.query);
          searched.set(doc.scope, { hash: doc.hash, text: excerpt });
          const title = doc.scope === "bot" ? "助手专属记忆" : "全局记忆";
          return excerpt ? [`## ${title} (scope=${doc.scope})\n\n${excerpt}`] : [];
        }).join("\n\n");
      }
      return { content: [{ type: "text" as const, text: text || noMatch }],
        details: readEvidence?.(!!text && text !== noMatch) };
    },
  });
  if (readOnly) return [reader];
  const writer = define({
    name: "write_memory", label: "写入长期记忆",
    description: "用户明确要求记住时直接保存，默认写入助手专属记忆。用户明确要求所有会话共用时选 global。更正或撤销先用 memory 查出目标段落，再提供同一范围和 replace 原文。",
    parameters: { type: "object", properties: {
      action: { type: "string", enum: writeActions, description: "默认 save；update 更正，revoke 撤销。" },
      scope: { type: "string", enum: ["bot", "global"] },
      text: { type: "string", description: "要保存或更新的简短记忆正文。" },
      quote: { type: "string", description: "本轮用户要求记住、更正或撤销的原话。" },
      replace: { type: "string", description: "更正或撤销时，本轮查询返回的原段落或列表项。" },
    }, required: ["quote"], additionalProperties: false },
    async execute(toolCallId: string, raw: unknown, signal?: AbortSignal) {
      const ctx = current(signal);
      const input = z.object({ action: z.enum(writeActions).default("save"), scope: scopeSchema,
        text: z.string().trim().min(2).max(400).optional(), quote: z.string().trim().min(2).max(4000),
        replace: z.string().trim().min(2).max(8000).optional() }).strict().parse(raw);
      if (ctx.readOnly || !memory.canRecord(ctx.sessionId)) throw new Error("当前会话不允许写入记忆。");
      if (!hasDirectMemoryQuote(userText, input.quote)) {
        throw new Error("只处理本轮用户明确要求，请提供明确原话。");
      }
      const source = memorySource(ctx, input.quote, toolCallId);
      const scope = input.scope ?? "bot";
      const doc = memory.readDocument(scope);
      const replace = input.replace;
      if (input.action !== "save") {
        const match = searched.get(scope);
        if (!match || match.hash !== doc.hash || !replace ||
            ![...match.text.split(/\r?\n[ \t]*\r?\n/u), ...match.text.split(/\r?\n/u)]
              .some(fragment => fragment.trim() === replace)) {
          throw new Error("更正或撤销需要先查到该范围内仍有效的记忆原文。");
        }
      }
      const markdown = input.action === "revoke" ? "" : input.text;
      if (markdown === undefined) throw new Error("请输入要保存的记忆内容。");
      const content = applyMemoryEdits(doc.content, [{ markdown, replace: input.action === "save" ? undefined : replace }]);
      signal?.throwIfAborted();
      ctx.signal?.throwIfAborted();
      const changed = content !== doc.content;
      if (changed) memory.saveDocument(content, doc.hash, scope);
      const result = input.action === "revoke" ? { revoked: changed, scope } : { saved: true, changed, text: markdown, scope };
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }],
        details: { ...readEvidence?.(true), memorySource: source } };
    },
  });
  return [reader, writer];
}
