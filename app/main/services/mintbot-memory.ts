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

export function botMemoryIntent(text: string): "remember" | "correct" | "revoke" | "decision" | undefined {
  const direct = memoryInstruction(text).trim();
  if (/(?:不要|别|不用|无需|无须|不必|不需要|不希望|不想|请勿|禁止).{0,8}(?:记录|记住|保存|更新|更正|撤销|忘掉|忘记)|仅讨论|先讨论|例如|假设|如果我说|只是转述|(?:do not|don't|never)\s+(?:remember|save|record|update|forget|revoke)/iu.test(direct)) return;
  if (/(?:忘掉|忘记|清空|删除|撤销).{0,12}(?:原始对话|原始聊天|聊天记录|聊天历史|对话历史)|\b(?:forget|delete|clear)\b.{0,25}\b(?:chat|transcript|conversation)\b/iu.test(direct)) return;
  if (/(?:本项目|这个项目|当前项目|本仓库|这个仓库|当前仓库|this project|只针对.{0,10}(?:项目|任务)|这次任务|暂时|本轮)/iu.test(direct)) return;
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
  for (let offset = text.indexOf(quote); offset >= 0; offset = text.indexOf(quote, offset + quote.length)) {
    if (direct.slice(offset, offset + quote.length) === quoted) return true;
  }
  return false;
}

export async function createMintBotMemoryTool(memory: MemoryService, context: () => MemorySessionContext, userText: string,
    readEvidence?: (hasEvidence:boolean)=>Record<string,unknown>) {
  const define = await getDefineToolFn();
  const intent = botMemoryIntent(userText);
  const queried = new Map<string, { revision: number; kind: MemoryKind }>();
  const actions = ["search", "read_history"];
  if (intent === "remember") actions.push("save");
  if (intent === "correct") actions.push("update");
  if (intent === "revoke") actions.push("revoke");
  return define({
    name: "memory", label: "本机全局记忆",
    description: "按关键词查本机已确认的全局记忆。查旧证据可用 history 查询历史匹配，并按 key 和 revision 用 read_history 读取。" + (intent === "remember"
      ? "本轮可用 save 保存用户明确提出的全局约定，quote 引用这条指令原文。"
      : intent === "correct" ? "本轮可更正记忆：先查目标，再按 key、revision 和本轮更正原话更新。"
      : intent === "revoke" ? "本轮可撤销记忆：先定位现行条目，再按 key、revision 和本轮原话撤销。"
      : "本轮只读。用户明确要求记住、更正或撤销的那一轮，宿主才开放相应写入动作。"),
    parameters: {
      type: "object", properties: {
        action: { type: "string", enum: actions },
        query: { type: "string" }, key: { type: "string" }, revision: { type: "integer" },
        history:{type:"boolean"},sourceIndex:{type:"integer",minimum:0},
        text: { type: "string" }, quote: { type: "string" },
        kind: { type: "string", enum: ["background", "preference", "decision", "attention"] },
      }, required: ["action"],
    },
    async execute(toolCallId: string, raw: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (!memory.settings().enabled) throw new Error("本机记忆已停用。");
      const input = z.object({
        action: z.enum(["search", "read_history", "save", "update", "revoke"]), query: z.string().trim().max(500).optional(),
        key: z.string().startsWith("global/").optional(), revision: z.number().int().positive().optional(),
        history:z.boolean().optional(),sourceIndex:z.number().int().nonnegative().optional(),
        text: z.string().trim().min(2).max(400).optional(), quote: z.string().trim().min(2).max(4000).optional(),
        kind: z.enum(["background", "preference", "decision", "attention"]).optional(),
      }).parse(raw);
      const ctx = context();
      if (input.action === "search") {
        const page = await memory.query(ctx, { scope: "global", query: input.query, limit: 6, ...(input.history ? {history:true} : {}) });
        signal?.throwIfAborted();
        if (!input.history) for (const item of page.items) queried.set(item.key, { revision: item.revision, kind: item.kind });
        return { content: [{ type: "text" as const, text: JSON.stringify(page.items.map(item => ({
          key: item.key, revision: item.revision, text: item.text.slice(0, 400), occurredAt: item.occurredAt,
          ...(input.history ? {lifecycle:item.lifecycle,revokedAt:item.revokedAt,matchedRevision:item.matchedRevision} : {}),
          sources: item.sources.slice(-2).map(({ type, ref, sessionId, entryId }) => ({ type, ref, sessionId, entryId })),
        }))) }], details: readEvidence?.(page.items.length>0) };
      }
      if (input.action === "read_history") {
        if (!input.key || !input.revision) throw new Error("需要全局条目的编号和历史修订。");
        const item = await memory.readBotMemoryRevision(ctx,input.key,input.revision,signal);
        let original: string|undefined, originalIssue:string|undefined;
        if (input.sourceIndex!==undefined) try { original=await memory.evidence(ctx,item,input.sourceIndex,true); }
        catch (error) { signal?.throwIfAborted();originalIssue=(error as Error).message; }
        signal?.throwIfAborted();
        return {content:[{type:"text" as const,text:JSON.stringify({key:item.key,revision:item.revision,lifecycle:item.lifecycle,confidence:item.confidence,
          text:item.text.slice(0,400),original:original?.slice(0,4000),originalIssue,originalTruncated:original!==undefined&&original.length>4000})}],details:readEvidence?.(true)};
      }
      if (ctx.readOnly) throw new Error("当前会话为只读，无法修改全局记忆。");
      if (input.action === "revoke") {
        if (intent!=="revoke" || !input.key || !input.revision || queried.get(input.key)?.revision!==input.revision || !input.quote ||
          !hasDirectMemoryQuote(userText,input.quote) || botMemoryIntent(input.quote)!=="revoke") throw new Error("撤销需要本轮明确原话及已查到的现行全局条目版本。");
        const item = await memory.revokeGlobalFromBot(ctx,input.key,input.revision,input.quote,{toolCallId},signal);
        return {content:[{type:"text" as const,text:JSON.stringify({revoked:true,key:item.key,revision:item.revision,lifecycle:item.lifecycle,historyRetained:true})}],details:readEvidence?.(true)};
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
        details: { ...readEvidence?.(true), memoryDelivery: { items: [{ key: `memory:${result.item.key}`, revision: recordDeliveryRevision(result.item) }], tokens: Math.ceil(result.item.text.length / 2) } },
      };
    },
  });
}
