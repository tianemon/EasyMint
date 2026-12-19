import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { getSessionDataHelpers } from "../pi-sdk";
import { maskSecrets } from "../../utils/secret-mask";
import { attachmentHistory } from "../mintbot-attachments";
import { eventOwner } from "../mintbot-event-journal";
import { hashText } from "./codec";

export interface MemoryUserAnswer {
  question: string;
  answer: string;
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
}

/** Use the active SDK branch and apply context edits. Older unprocessed rounds
 * remain accessible when the chat has since been compressed. */
async function messagesOnBranch(entries: SessionEntry[]) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const branch: SessionEntry[] = [];
  const seen = new Set<string>();
  let entry = entries.at(-1);
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id);
    if (entry.type !== "compaction" && entry.type !== "branch_summary") branch.push(entry);
    entry = entry.parentId ? byId.get(entry.parentId) : undefined;
  }
  const linked = branch.reverse().map((item, i) => ({ ...item, parentId: i ? branch[i - 1]!.id : null }));
  const helpers = await getSessionDataHelpers();
  return helpers.buildSessionProjection(linked, linked.at(-1)?.id).entries;
}

function asUserInput(message: Awaited<ReturnType<typeof messagesOnBranch>>[number]["messages"][number]) {
  if (message.role === "user") return { text: messageText(message.content) };
  if (message.role !== "toolResult" || message.toolName !== "ask_user") return;
  const details = message.details;
  if (!details || typeof details !== "object" || !("memoryUserAnswers" in details)
      || !("memoryUserEvidence" in details) || details.memoryUserEvidence !== messageText(message.content)) return;
  if (!Array.isArray(details.memoryUserAnswers)) return;
  const answers = details.memoryUserAnswers.filter((item): item is MemoryUserAnswer =>
    item && typeof item.question === "string" && typeof item.answer === "string" && !!item.answer.trim());
  if (answers.length) return { text: answers.map(item => `问题：${item.question}\n用户回答：${item.answer}`).join("\n\n"), answers };
}

export async function lastUserInput(entries: SessionEntry[]) {
  const projected = await messagesOnBranch(entries);
  for (const entry of projected.reverse()) {
    for (let i = entry.messages.length - 1; i >= 0; i--) {
      const user = asUserInput(entry.messages[i]!);
      if (user) return user.answers ? user.answers.map(item => item.answer).join("\n") : user.text;
    }
  }
}

export interface RoundPointer {
  sessionId: string;
  sessionFile: string;
  entryId: string;
  messageEntryIds: string[];
}

export interface MemoryRound {
  entryId: string;
  messageEntryIds: string[];
  startedAt: number;
  sourceTurn?: { ref: string; at: number };
  user: string;
  assistant: string;
  /** The actual terminal state and tool outcomes, separate from assistant prose.
   * Only entry ids and a digest are persisted by the collector. */
  outcome?: string;
  receipts?: {id:string;tool:string;isError:boolean;error?:string}[];
  hash: string;
}

/** Project memory accepts completed exchanges. For a personal conversation an
 * interrupted action and its observed failure can be the most important evidence. */
export async function completedMemoryRounds(entries: SessionEntry[], mintBot = false): Promise<MemoryRound[]> {
  const rounds: MemoryRound[] = [];
  let user: Array<{ id: string; text: string; time: number }> = [];
  let sourceTurn: MemoryRound["sourceTurn"];
  let receipts: NonNullable<MemoryRound["receipts"]> = [];
  let review: string | undefined;
  function finish(id?:string, outcome="no_final_reply", assistant="") {
    const request=user.map(item=>item.text).filter(Boolean).join("\n\n");
    const last=id??receipts.at(-1)?.id;
    if(last && request && (mintBot ? !!sourceTurn : outcome==="stop" && !!assistant)){
      // Preserve the old digest of simple successful exchanges. Re-reading a
      // selected receipt uses the same branch and edit checks as the user text.
      const facts:unknown[]=[request,assistant];
      if(outcome!=="stop" || receipts.length)facts.push(outcome,receipts);
      rounds.push({
        entryId:last, messageEntryIds:[...new Set([...user.map(item=>item.id),...receipts.map(item=>item.id),last])],
        startedAt:user[0]!.time,sourceTurn,user:request,assistant,hash:hashText(JSON.stringify(facts)),
        ...(mintBot?{outcome,receipts}:{}),
      });
    }
    user=[]; sourceTurn=undefined; receipts=[];
  }
  for (const { sourceEntry, messages } of await messagesOnBranch(entries)) {
    if (mintBot) {
      const next = eventOwner(sourceEntry, review);
      const boundary = sourceEntry.type === "custom" &&
        (sourceEntry.customType === "mintbot-input" || sourceEntry.customType === "mintbot-input-end");
      if (boundary || next !== review) finish();
      review = next;
      if (review) continue;
    }
    if (sourceEntry.type !== "message") continue;
    for (const message of messages) {
      const input=asUserInput(message);
      if(input){
        const time=Date.parse(sourceEntry.timestamp);
        const text=mintBot&&message.role==="user"?attachmentHistory(input.text).text:input.text;
        user.push({id:sourceEntry.id,text,time});
        if(message.role==="user")sourceTurn={ref:sourceEntry.id,at:time};
      }else if(mintBot && sourceTurn && message.role==="toolResult"){
        // Never copy returned files, private tool arguments or full stdout.
        // isError=false only means that this particular call didn't signal an error.
        const error=message.isError?maskSecrets(messageText(message.content)).slice(0,360):undefined;
        receipts.push({id:sourceEntry.id,tool:message.toolName,isError:message.isError,...(error?{error}:{})});
      }else if(message.role==="assistant" && message.stopReason!=="toolUse"){
        finish(sourceEntry.id,message.stopReason,messageText(message.content).trim());
      }
    }
  }
  if(mintBot)finish();
  return rounds;
}
