import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { MintBotMainDisposition, MintBotMainEvent, MintBotNotice } from "./mintbot-handoff";
import { messageText } from "./mintbot-tasks";

type Manager = AgentSession["sessionManager"];
type Message = ReturnType<Manager["buildSessionProjection"]>["messages"][number];

const startType = "mintbot-event-start";
const endType = "mintbot-event-end";
const dispositionType = "mintbot-event-disposition";
export const mintBotChannelStart = "mintbot-channel-start";
export const mintBotChannelEnd = "mintbot-channel-end";

/** A channel turn is private to its own UI but intentionally remains in Pi context. */
export function inChannelTurn(entry: SessionEntry, active: boolean) {
  if (readMintBotFixedReminder(entry)) return false;
  if (entry.type === "custom") {
    if (entry.customType === mintBotChannelStart) return true;
    if ([mintBotChannelEnd, "mintbot-input", mintBotScheduleStart, mintBotFollowUpStart, startType].includes(entry.customType)) return false;
  }
  if (entry.type === "message" && entry.message.role === "user") return false;
  return active;
}

export const mintBotFixedReminder = "mintbot-fixed-reminder";
const fixedReminderDetails = z.object({ runId: z.string(), scheduledAt: z.number(), text: z.string() });

export function readMintBotFixedReminder(entry: SessionEntry) {
  if (entry.type === "custom_message" && entry.customType === mintBotFixedReminder && entry.display) {
    return fixedReminderDetails.safeParse(entry.details).data;
  }
}

export function appendMintBotFixedReminder(manager: Manager, reminder: z.infer<typeof fixedReminderDetails>) {
  const existing = manager.getBranch().find(entry => readMintBotFixedReminder(entry)?.runId === reminder.runId);
  if (existing) return existing.id;
  return manager.appendCustomMessageEntry(mintBotFixedReminder,
    "[系统消息]-[已发送给用户的定时提醒]\n" + reminder.text, true, reminder);
}

export const mintBotScheduleStart = "mintbot-schedule-start";
export const mintBotScheduleEnd = "mintbot-schedule-end";
const scheduledTranscript = z.object({planId:z.string().min(1),runId:z.string().min(1),
  transcript:z.object({instructions:z.string(),original:z.string().optional()}).strict()});
/** New runs retain their actual instruction snapshot on the existing private event.
 * Old raw prompt prose is intentionally not parsed into apparent user messages. */
export function scheduledTranscriptRequest(entry:SessionEntry,planId:string,runId:string){
  if(entry.type!=="custom_message"||entry.customType!=="mintbot-scheduled")return;
  const value=scheduledTranscript.safeParse(entry.details).data;
  if(value?.planId!==planId||value.runId!==runId)return;
  return value.transcript;
}
export const mintBotFollowUpStart = "mintbot-follow-up-start";
export const mintBotFollowUpEnd = "mintbot-follow-up-end";
const backgroundPublication = z.object({ runId: z.string(), replyId: z.string().optional(), publishedAt: z.number().optional() });

export function backgroundPublications(branch: readonly SessionEntry[]) {
  return new Map(branch.flatMap(entry => {
    if (entry.type !== "custom" || (entry.customType !== mintBotScheduleEnd && entry.customType !== mintBotFollowUpEnd)) return [];
    const parsed = backgroundPublication.safeParse(entry.data);
    return parsed.success ? [[parsed.data.runId, parsed.data] as const] : [];
  }));
}

export function backgroundOwner(entry: SessionEntry, active?: string) {
  if (readMintBotFixedReminder(entry)) return;
  if (entry.type === "custom") {
    if ((entry.customType === mintBotScheduleStart || entry.customType === mintBotFollowUpStart) && typeof entry.data === "string") return entry.data;
    if ([mintBotChannelStart, "mintbot-input", mintBotScheduleEnd, mintBotFollowUpEnd, startType].includes(entry.customType)) return;
  }
  if (entry.type === "message" && entry.message.role === "user") return;
  return active;
}
const eventType = "mintbot-task-event";
const replyType = "mintbot-published-reply";

export type MintBotWakeEvidence = { kind: "task" | "schedule"; id: string; content: string };
export type MintBotWakeContext = { evidence?: MintBotWakeEvidence };

/** The files keep the wake receipt. Its evidence belongs to the current SDK request. */
export function mintBotWakeText(message: { customType: string; details?: unknown }, wake?: MintBotWakeEvidence): string | undefined {
  if (!wake || !message.details || typeof message.details !== "object") return;
  const details = message.details as { eventId?: string; runId?: string };
  const matches = wake.kind === "task"
    ? message.customType === eventType && details.eventId === wake.id
    : message.customType === "mintbot-scheduled" && details.runId === wake.id;
  return matches ? wake.content : undefined;
}

export const mintBotReactionType = "mintbot-reaction";
export const mintBotReactionEmoji = z.string().max(32).regex(new RegExp("^\\p{RGI_Emoji}$", "v"), "请选择一个完整的表情。");
const reactionEntry = z.object({ requestId: z.uuid(), emoji: mintBotReactionEmoji });

export function readMintBotReaction(entry: SessionEntry) {
  if (entry.type !== "custom" || entry.customType !== mintBotReactionType) return;
  return reactionEntry.safeParse(entry.data).data;
}

const readCheck = z.object({
  tool: z.string().min(1), action: z.string().min(1).optional(), projectId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(), baselineCallId: z.string().min(1),
  workspaceId: z.string().min(1).optional(), criteria: z.string().optional(), evidence: z.boolean().optional(),
  baseline: z.object({
    total: z.number().int().nonnegative().optional(), returned: z.number().int().nonnegative().optional(),
    offset: z.number().int().nonnegative().optional(), nextOffset: z.number().int().nonnegative().nullable().optional(),
  }).optional(),
});
const decision = z.object({
  pinReply:z.literal(true).optional(),pinReplyEdge:z.enum(["left","right"]).optional(),checklistEdge:z.enum(["left","right"]).optional(),checklist:z.array(z.string().min(1).max(480)).min(1).max(32).optional(),
  outcome: z.enum(["delivered", "partial", "needs_user", "continued", "noted"]),
  text: z.string().optional(), observation: readCheck.optional(),
  projects: z.array(z.string().min(1).nullable()).optional(),
});
const receiptRef = z.object({
  generation: z.string(), noticeId: z.string(), sequence: z.number().int().positive(),
});

export function beginMintBotEvent(manager: Manager, eventId: string) {
  manager.appendCustomEntry(startType, eventId);
}

export function endMintBotEvent(manager: Manager, eventId: string) {
  manager.appendCustomEntry(endType, eventId);
}

export function recordMintBotEventDisposition(manager: Manager, eventId: string, disposition: MintBotMainDisposition, replyId?: string) {
  const { text, ...fields } = disposition;
  manager.appendCustomEntry(dispositionType, replyId && text !== undefined
    ? { eventId, disposition: fields, replyId }
    : { eventId, disposition });
}

/** A host marker scopes a work turn. A subsequent genuine user input also closes a crashed turn. */
export function eventOwner(entry: SessionEntry, active?: string): string | undefined {
  if (readMintBotFixedReminder(entry)) return;
  if (entry.type === "custom") {
    if (entry.customType === startType && typeof entry.data === "string") return entry.data;
    if (entry.customType === mintBotChannelStart || entry.customType === "mintbot-input" || entry.customType === mintBotScheduleStart || entry.customType === mintBotFollowUpStart || entry.customType === endType && entry.data === active) return;
  }
  // An event run is triggered by a custom message. A genuine Pi user message cannot belong to it.
  if (entry.type === "message" && entry.message.role === "user") return;
  return active;
}

export function readMintBotEventDisposition(branch: readonly SessionEntry[], eventId: string): MintBotMainDisposition | undefined {
  let active: string | undefined;
  let last: MintBotMainDisposition | undefined;
  let reply: { id: string; text: string } | undefined;
  const schema = z.object({ eventId: z.literal(eventId), disposition: decision, replyId: z.string().optional() });
  for (const entry of branch) {
    active = eventOwner(entry, active);
    if (active !== eventId || entry.type === "custom" && entry.customType === startType) {
      reply = undefined;
      continue;
    }
    if (entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason === "stop") {
      reply = { id: entry.id, text: messageText(entry.message.content).trim() };
    }
    if (entry.type !== "custom" || entry.customType !== dispositionType) continue;
    const marker = schema.safeParse(entry.data);
    if (!marker.success) continue;
    if (!marker.data.replyId) last = marker.data.disposition;
    else if (reply?.id === marker.data.replyId && reply.text) last = { ...marker.data.disposition, text: reply.text };
  }
  return last;
}

/** Read the SDK's actual final reply from the current marked turn. */
export const mintBotSteerInput = "mintbot-steer-input";
export function steeredInputId(entry: SessionEntry): string | undefined {
  if (entry.type !== "custom_message" || entry.customType !== mintBotSteerInput) return;
  const id = (entry.details as {requestId?:unknown}|undefined)?.requestId;
  if (typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) return id;
}

export function storedMainReply(branch: readonly SessionEntry[], kind:"user"|"task", id:string) {
  let last: Extract<SessionEntry,{type:"message"}> | undefined;
  for(let index=branch.length-1;index>=0;index--){
    const entry=branch[index]!;
    if(entry.type==="custom" && entry.customType===mintBotChannelStart) return;
    if(entry.type==="message") last ??= entry;
    const steering=steeredInputId(entry);
    if (steering) {
      if (kind !== "user" || steering !== id) return;
    } else {
      if(entry.type!=="custom" || (entry.customType!==startType && entry.customType!=="mintbot-input")) continue;
      if(entry.customType!==(kind==="task" ? startType : "mintbot-input") || entry.data!==id) return;
    }
    if(last?.message.role!=="assistant" || last.message.stopReason!=="stop") return;
    const text=messageText(last.message.content).trim();
    if(text) return {entryId:last.id,text};
    return;
  }
}

function excerpt(text: string, bytes: number) {
  const encoded = Buffer.from(text);
  return encoded.length <= bytes ? text : encoded.subarray(0, bytes).toString("utf8").replace(/�$/u, "");
}

export function taskReplyOutcome(event: Pick<MintBotMainEvent, "kind" | "recheck">) {
  if (event.recheck) return;
  if (event.kind === "final") return "delivered" as const;
  if (event.kind === "incomplete" || event.kind === "status") return "partial" as const;
}

export function mintBotTaskEventMessage(event: MintBotMainEvent, original?: {ref: string; text: string}, context?: {
  userLocalDate: string;
  taskProjects: {taskId: string; projectId?: string; sessionId?: string}[];
}) {
  const perReport = Math.floor(3600 / Math.max(1, event.evidence.length));
  const request = original && excerpt(original.text, 2400);
  const response = taskReplyOutcome(event)
    ? "直接答复用户，交代本次结果。已有部分成果时，说明可用的内容及缺项。需要继续处理或请用户决定时，用本轮任务处置工具登记。"
    : "核对要求、证据和后续安排后，用本轮工具登记处置。要让用户知道的结论、缺口或问题，直接写在聊天答复里。";
  const singleReport = event.evidence.length === 1 && (event.kind === "final" || event.kind === "incomplete");
  return {
    customType: eventType,
    display: false,
    details: {eventId: event.id, sources: event.sources},
    content: "任务系统交回的待办和执行证据。按原委托及最新要求核对，需要时取原文或进行本机查询。" + response + "\n" +
      JSON.stringify({
        taskId: event.taskId, runId: event.runId, kind: event.kind, title: event.title,
        instruction: event.instruction, sources: event.sources, notify: event.notify, recheck: event.recheck,
        ...context,
        userRequest: original && { ref: original.ref, text: request, truncated: request !== original.text },
        evidence: event.evidence.map(item => {
          const text = singleReport ? item.text : excerpt(item.text, perReport);
          return {title: item.title, text, truncated: text.length < item.text.length};
        }),
      }),
  };
}

export function publishedReplyReference(generation: string, notice: MintBotNotice) {
  return {
    customType: replyType, display: false, content: notice.id,
    details: { generation, noticeId: notice.id, sequence: notice.sequence },
  };
}

export function publishedReply(message: {customType: string; details?: unknown}, generation: string, byId: ReadonlyMap<string, MintBotNotice>) {
  if (message.customType !== replyType) return;
  const parsed = receiptRef.safeParse(message.details);
  if (!parsed.success || parsed.data.generation !== generation) return;
  const notice = byId.get(parsed.data.noticeId);
  if (notice?.sequence === parsed.data.sequence && (notice.mainEventId || notice.adoptedBy)) return notice;
}

/**
 * Each event keeps its original evidence and model transcript within its marked turn in MiBo's
 * journal. Omit its internal messages through Pi's native append-only context edits
 * before reopening the foreground writer. Both future requests and Pi compaction then
 * see only the committed publication reference. Old journals need no conversion.
 */
export function prepareMintBotEventHistory(manager: Manager, generation: string, notices: readonly MintBotNotice[], cutoff: number) {
  const branch = manager.getBranch();
  const internal = new Set<string>();
  const indexed = new Set<string>();
  const background = backgroundPublications(branch);
  let active: string | undefined;
  let backgroundRun: string | undefined;
  const byId = new Map(notices.map(notice => [notice.id, notice]));
  for (const entry of branch) {
    active = eventOwner(entry, active);
    backgroundRun = backgroundOwner(entry, backgroundRun);
    // Pi owns the system entries that carry its prompt and tool declarations.
    const editableMessage = entry.type === "message" &&
      (entry.message.role === "user" || entry.message.role === "assistant" || entry.message.role === "toolResult");
    if (backgroundRun && entry.id !== background.get(backgroundRun)?.replyId && (entry.type === "custom_message" || editableMessage)) internal.add(entry.id);
    if (entry.type === "custom_message") {
      const published = publishedReply(entry, generation, byId);
      if (published && !active) indexed.add(published.id);
      if (active || entry.customType === eventType) internal.add(entry.id);
    } else if (active && editableMessage) {
      internal.add(entry.id);
    }
  }
  if (internal.size) {
    for (const projected of manager.buildSessionProjection().entries) {
      if (internal.has(projected.sourceEntry.id) && projected.messages.length) {
        manager.appendContextEdit(projected.sourceEntry.id, null);
      }
    }
  }
  if (active) endMintBotEvent(manager, active);
  for (const notice of notices) {
    if (notice.sequence > cutoff || (!notice.mainEventId && !notice.adoptedBy) || indexed.has(notice.id)) continue;
    const ref = publishedReplyReference(generation, notice);
    manager.appendCustomMessageEntry(ref.customType, ref.content, ref.display, ref.details);
    indexed.add(notice.id);
  }
}

/** Pi presents a custom message as model input. Only a matching committed ledger receipt may supply a previous public answer. */
export function projectMintBotEventMessages(messages: Message[], generation: string, cutoff: number,
    published: ReadonlyMap<string, MintBotNotice>, activeEventId?: string, selectedSequence?: number | null): Message[] {
  const seen = new Set<string>();
  return [...messages].reverse().flatMap((message):Message[] => {
    if (message.role !== "custom") return [message];
    // Earlier builds stored automatic memory excerpts intended for one turn.
    // They never authorize replay into a later run or a compaction summary.
    if (message.customType === "easymint_memory") return [];
    if (message.customType === eventType) {
      const id = (message.details as {eventId?: unknown} | undefined)?.eventId;
      return activeEventId && id === activeEventId ? [message] : [];
    }
    if (message.customType !== replyType) return [message];
    const notice = publishedReply(message, generation, published);
    if (!notice || notice.sequence > cutoff || selectedSequence !== notice.sequence || seen.has(notice.id)) return [];
    seen.add(notice.id);
    const ref = { noticeId: notice.id, sequence: notice.sequence };
    const text = excerpt(notice.text, 2400);
    return [{...message, content:"主会话已经向用户发布的答复（历史资料）。需要完整原文时按 noticeId 回查。\n" +
      JSON.stringify({ ...ref, sources: notice.sources, text, truncated: text.length < notice.text.length })}];
  }).reverse();
}
