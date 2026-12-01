import { z } from "zod";
import { unquotedUserText } from "./mintbot-tasks";
import type { MemoryKind } from "../../shared/memory";
import type { MemoryService, MemorySessionContext } from "./memory/service";
import { getDefineToolFn } from "./pi-sdk";
import { recordDeliveryRevision } from "./memory/deliverables";

export function botMemoryIntent(text: string): "remember" | "correct" | "decision" | undefined {
  // Only deliberate first-person instructions. Quoted examples and unrecorded
  // discussions must stay in the conversation.
  const start = unquotedUserText(text).replace(/`[^`]*`/g, " ").trim().replace(/^(?:(?:请你|请|麻烦你|麻烦|帮我|please|could you)\s*)+/iu, "");
  if (/(?:不要|别|不用|无需|无须|不必|不需要|不希望|不想|请勿|禁止).{0,8}(?:记录|记住|保存)|仅讨论|先讨论|例如|如果我说|(?:do not|don't|never)\s+(?:remember|save|record)/iu.test(start)) return;
  if (/(?:本项目|这个项目|当前项目|本仓库|这个仓库|当前仓库|this project|只针对.{0,10}(?:项目|任务)|这次任务|暂时|本轮)/iu.test(start)) return;
  if (/(?:把|将)(?:这条|这个|先前的|之前的)?(?:全局|长期)?(?:记忆|偏好|约定).{0,15}(?:更新|纠正|更正|改一下|改成|改为)|(?:请|帮我)(?:更新|更正)(?:这条|这个)?(?:记忆|长期偏好)/u.test(start)) return "correct";
  if (/^(?:更正(?:一下)?|纠正(?:一下)?|改口|我改口|把.+(?:记忆|约定).{0,12}(?:改|更新)|(?:之前|原来)(?:那条|说的|记的).{0,60}(?:改成|改为|更正)|correct|update my memory)/iu.test(start)) {
    return /(?:记忆|长期|全局|偏好|约定|记住|以后|今后|从现在起|memory|preference|from now on)/iu.test(start) ? "correct" : undefined;
  }
  if (/^(?:(?:长期|永久)\s*)?(?:记住|记一下|记下来|保存(?:这条|为记忆)|remember|save this)/iu.test(start)) return "remember";
  if (/(?:这(?:一条|条|个偏好|个约定|件事)|请你|帮我|请|麻烦你)\s*(?:长期)?(?:记住|记一下|记下来)|(?:please remember|remember this)(?:[.! ]|$)/iu.test(start)) return "remember";
  if (/^(?:今后|以后|从现在起|我决定|我确定|我的偏好是|最终决定|定下来|going forward|from now on)/iu.test(start)) return "decision";
}

export async function createMintBotMemoryTool(memory: MemoryService, context: () => MemorySessionContext, userText: string) {
  const define = await getDefineToolFn();
  const intent = botMemoryIntent(userText);
  const queried = new Map<string, { revision: number; kind: MemoryKind }>();
  return define({
    name: "memory", label: "本机全局记忆",
    description: "按关键词查本机已确认的全局记忆。仅用户本轮明确要求记住或更正时写入；更正先查目标，按 key 和 revision 更新。quote 必须是本轮用户原话。",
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
      if ((intent !== "remember" && intent !== "correct") || !input.text || !input.quote || !userText.includes(input.quote)) {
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
