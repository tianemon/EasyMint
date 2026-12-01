import { z } from "zod";
import { unquotedUserText } from "./mintbot-tasks";
import type { MemoryKind } from "../../shared/memory";
import type { MemoryService, MemorySessionContext } from "./memory/service";
import { getDefineToolFn } from "./pi-sdk";
import { recordDeliveryRevision } from "./memory/deliverables";

const polite = /^(?:(?:请你|请|麻烦你|麻烦|帮我|please|could you)\s*)+/iu;
const durable = /记忆|长期|全局|偏好|约定|记住|以后|今后|从现在起|memory|preference|from now on/iu;
const reportedLead = /^(?:他|她|他们|同事|客户|别人|有人|对方|文档|记录|对话).{0,24}(?:说|写|告诉|要求|提到)|(?:说|写|告诉|要求|提到|原话|(?:said|wrote|asked|told)(?:\s+me)?)\s*[:：]?$/iu;
const clausePattern = /[^，,]+/gu;
const sentenceBoundary = /[。；;！？!?\n]|\.(?:\s|$)/u;

function memoryInstruction(text: string): string {
  const hide = (value: string) => " ".repeat(value.length);
  const withoutReferences = text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, hide)
    .replace(/^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu, hide);
  const direct = unquotedUserText(withoutReferences).replace(/`[^`\n]*`/gu, hide)
    .split(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu)[0];
  // Preserve source offsets so a write cannot cite a reported request elsewhere in the same turn.
  return direct.replace(/(?:(?![。；;！？!?\n]|\.(?:\s|$)).)+/gu, sentence => {
    const attribution = [...sentence.matchAll(clausePattern)].find(clause => reportedLead.test(clause[0].trim()));
    return attribution ? sentence.slice(0, attribution.index) + hide(sentence.slice(attribution.index)) : sentence;
  });
}

export function botMemoryIntent(text: string): "remember" | "correct" | "decision" | undefined {
  const direct = memoryInstruction(text).trim();
  if (/(?:不要|别|不用|无需|无须|不必|不需要|不希望|不想|请勿|禁止).{0,8}(?:记录|记住|保存|更新|更正)|仅讨论|先讨论|例如|假设|如果我说|只是转述|(?:do not|don't|never)\s+(?:remember|save|record|update)/iu.test(direct)) return;
  if (/(?:本项目|这个项目|当前项目|本仓库|这个仓库|当前仓库|this project|只针对.{0,10}(?:项目|任务)|这次任务|暂时|本轮)/iu.test(direct)) return;
  // Preserve suffix requests like "这条帮我记住", without promoting narrated or quoted requests.
  for (const sentence of direct.split(sentenceBoundary)) {
    for (const raw of sentence.split(/[，,]/u)) {
      const command = raw.trim().replace(polite, "");
      if (/^(?:(?:把|将)(?:这条|这个|先前的|之前的)?(?:全局|长期)?(?:记忆|偏好|约定).{0,15}(?:更新|纠正|更正|改一下|改成|改为)|(?:更新|更正)(?:这条|这个)?(?:记忆|长期偏好))/u.test(command)) return "correct";
      if (/^(?:更正(?:一下)?|纠正(?:一下)?|改口|我改口|把.+(?:记忆|约定).{0,12}(?:改|更新)|(?:之前|原来)(?:那条|说的|记的).{0,60}(?:改成|改为|更正)|correct|update my memory)/iu.test(command) && durable.test(sentence)) return "correct";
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
  for (let offset = text.indexOf(quote); offset >= 0; offset = text.indexOf(quote, offset + quote.length)) {
    if (direct.slice(offset, offset + quote.length) === quoted) return true;
  }
  return false;
}

export async function createMintBotMemoryTool(memory: MemoryService, context: () => MemorySessionContext, userText: string) {
  const define = await getDefineToolFn();
  const intent = botMemoryIntent(userText);
  const queried = new Map<string, { revision: number; kind: MemoryKind }>();
  return define({
    name: "memory", label: "本机全局记忆",
    description: "按关键词查本机已确认的全局记忆。" + (intent === "remember"
      ? "本轮可用 save 保存用户明确提出的全局约定，quote 引用这条指令原文。"
      : intent === "correct" ? "本轮可更正记忆：先查目标，再按 key、revision 和本轮更正原话更新。"
      : "本轮只读。用户明确要求记住或更正的那一轮，宿主才开放相应写入动作。"),
    parameters: {
      type: "object", properties: {
        action: { type: "string", enum: intent === "remember" ? ["search", "save"] : intent === "correct" ? ["search", "update"] : ["search"] },
        query: { type: "string" }, key: { type: "string" }, revision: { type: "integer" },
        text: { type: "string" }, quote: { type: "string" },
        kind: { type: "string", enum: ["background", "preference", "decision", "attention"] },
      }, required: ["action"],
    },
    async execute(toolCallId: string, raw: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const input = z.object({
        action: z.enum(["search", "save", "update"]), query: z.string().trim().max(500).optional(),
        key: z.string().startsWith("global/").optional(), revision: z.number().int().positive().optional(),
        text: z.string().trim().min(2).max(400).optional(), quote: z.string().trim().min(2).max(4000).optional(),
        kind: z.enum(["background", "preference", "decision", "attention"]).optional(),
      }).parse(raw);
      const ctx = context();
      if (input.action === "search") {
        const page = await memory.query(ctx, { scope: "global", query: input.query, limit: 6 });
        for (const item of page.items) queried.set(item.key, { revision: item.revision, kind: item.kind });
        return { content: [{ type: "text" as const, text: JSON.stringify(page.items.map(item => ({
          key: item.key, revision: item.revision, text: item.text.slice(0, 400), occurredAt: item.occurredAt,
          sources: item.sources.slice(-2).map(({ type, ref, sessionId, entryId }) => ({ type, ref, sessionId, entryId })),
        }))) }], details: undefined };
      }
      if ((intent !== "remember" && intent !== "correct") || !input.text || !input.quote ||
          !hasDirectMemoryQuote(userText, input.quote) || botMemoryIntent(input.quote) !== intent) {
        throw new Error("只记录当前用户明确要求记住或更正的内容。");
      }
      const target = input.key ? queried.get(input.key) : undefined;
      if (intent === "correct" && (input.action !== "update" || !input.key || target?.revision !== input.revision || !target)) {
        throw new Error("更正需要先在本轮定位全局记忆及其版本。");
      }
      if (intent === "remember" && input.action !== "save") throw new Error("修改已有全局记忆需要明确更正指令。");
      if (/(?:本项目|这个项目|当前项目|this project)/iu.test(input.quote)) throw new Error("本轮所指为项目范围，不能保存为全局记忆。");
      const write = { kind: target?.kind ?? input.kind ?? "decision" as const, text: input.text };
      const submission = { toolCallId };
      const result = input.action === "update"
        ? await memory.updateFromAgent(ctx, z.string().startsWith("global/").parse(input.key), z.number().int().positive().parse(input.revision), write, input.quote, "explicit", signal, submission)
        : await memory.saveFromAgent(ctx, write, "global", input.quote, "explicit", signal, submission);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ saved: true, text: result.item.text, revision: result.item.revision }) }],
        details: { memoryDelivery: { items: [{ key: `memory:${result.item.key}`, revision: recordDeliveryRevision(result.item) }], tokens: Math.ceil(result.item.text.length / 2) } },
      };
    },
  });
}
