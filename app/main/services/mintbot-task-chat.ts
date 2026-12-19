import { randomUUID } from "node:crypto";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { MintBotMessage, MintBotTaskRun } from "../../shared/mintbot";
import type { SessionTurnAttachment } from "./agent-service";
import type { MintBotHandoff, RequestScope } from "./mintbot-handoff";
import { assistantStageText, messageText, terminalReply } from "./mintbot-tasks";

const begin = "mintbot-project-turn";
const end = "mintbot-project-turn-end";
type Outcome = {state:"result"|"failed"|"stopped"|"interrupted";result?:string;error?:string};
type EndRecord = {runId:string; basis:number; state:Outcome["state"]; entryId?:string};
export type ProjectTurnControl = Parameters<SessionTurnAttachment>[1];

function markerRun(value: unknown): unknown {
  return typeof value === "object" && value ? (value as {runId?:unknown}).runId : value;
}

export function runEntries(entries: SessionEntry[], type: string, runId: string) {
  let start = -1;
  entries.forEach((e,i) => { if(e.type === "custom" && e.customType === type && markerRun(e.data) === runId) start=i; });
  if (start < 0) return [];
  const next = entries.findIndex((e,i) => i > start && e.type === "custom" && e.customType === type);
  return entries.slice(start + 1, next < 0 ? undefined : next);
}

/** A shared worker journal can contain unrelated work on both sides of this marker. */
export function ownedConversation(entries: SessionEntry[], runId: string, visibleInstruction: string): MintBotMessage[] {
  return conversationMessages(runEntries(entries,"mintbot-run",runId),visibleInstruction);
}

export function trackedConversation(entries: SessionEntry[], runId:string, visibleInstruction:string,ownsActive:boolean) {
  const slice=runEntries(entries,begin,runId);
  const boundary=slice.findIndex(entry=>entry.type==="custom" && entry.customType===end && (entry.data as EndRecord)?.runId===runId);
  if (boundary<0 && !ownsActive) return [];
  return conversationMessages(boundary<0?slice:slice.slice(0,boundary),visibleInstruction);
}

function conversationMessages(entries:SessionEntry[],visibleInstruction:string):MintBotMessage[] {
  let firstUser = true;
  return entries.flatMap(entry => {
    if (entry.type !== "message") return [];
    const msg = entry.message;
    if (msg.role !== "user" && msg.role !== "assistant") return [];
    const text = msg.role === "user" && firstUser ? visibleInstruction : messageText(msg.content);
    if (msg.role === "user") firstUser = false;
    return text.trim() ? [{role: msg.role, text}] : [];
  });
}

export function projectOutcome(entries: SessionEntry[], runId: string): {outcome:Outcome;basis:number} | undefined {
  const slice = runEntries(entries, begin, runId);
  const index = slice.findIndex(e => e.type === "custom" && e.customType === end && (e.data as EndRecord)?.runId === runId);
  const marker = slice[index];
  if (marker?.type !== "custom") return;
  const record = marker.data as EndRecord;
  const last = slice.slice(0,index).find(e => e.id === record.entryId);
  const reply = last?.type === "message" && last.message.role === "assistant" ? terminalReply(last.message) : undefined;
  if (record.state === "stopped") return {basis:record.basis,outcome:{state:"stopped"}};
  if (reply && reply.state === record.state) return {basis:record.basis,outcome:reply as Outcome};
  return {basis:record.basis,outcome:{state:"interrupted",error:"原回合没有可核对的最终答复。"}};
}

/** Attach only to the specific launch that received this task. Guidance enters its next
 * provider request. It never enters Pi's cross-turn user queue or starts an idle prompt. */
export function attachProjectTurn(task: MintBotTaskRun, ledger: MintBotHandoff,
  controls: Map<string,ProjectTurnControl>, changed: () => void, alreadyRunning = false): SessionTurnAttachment {
  return (session, control) => {
    if (task.sessionId && task.sessionId !== session.sessionId) throw new Error("目标会话未能恢复。");
    const agent = session.agent;
    const manager = session.sessionManager;
    const oldTransform = agent.transformContext, oldPayload = agent.onPayload, oldResponse = agent.onResponse;
    let prepared: {scope:RequestScope; marker:string} | undefined, attempt: string | undefined;
    let basis = 1, settled = false;
    const transform: NonNullable<typeof oldTransform> = async (messages, signal) => {
      const original = oldTransform ? await oldTransform(messages,signal) : messages;
      if (!control.live() || settled) return original;
      const scope = ledger.scope(task.runId);
      prepared = {scope, marker: "mintbot-guidance-" + randomUUID()};
      attempt = undefined;
      basis = scope.entries.length ? 0 : 1;
      if (!scope.entries.length) return original;
      return [...original,{role:"custom",customType:"mintbot-turn-guidance",display:false,timestamp:Date.now(),
        content: prepared.marker + "\n用户对当前任务的追加要求：" + JSON.stringify(scope.entries.map(e=>({kind:e.kind,version:e.version,text:e.text})))}];
    };
    const payload: NonNullable<typeof oldPayload> = async (value,model) => {
      const replacement = await oldPayload?.(value,model);
      attempt = undefined;
      if (!settled && control.live() && prepared?.scope.entries.length && JSON.stringify(replacement ?? value)?.includes(prepared.marker)) {
        attempt = randomUUID(); ledger.receipt(task.runId,attempt,prepared.scope,false);
      }
      return replacement;
    };
    const response: NonNullable<typeof oldResponse> = async (result,model) => {
      await oldResponse?.(result,model);
      if (!settled && prepared && attempt && control.live() && result.status >= 200 && result.status < 300) {
        basis = prepared.scope.version;
        ledger.receipt(task.runId,attempt,prepared.scope,true);
      }
    };
    manager.appendCustomEntry(begin, {source:"mintbot",taskId:task.id,runId:task.runId,requestId:task.requestId});
    ledger.transition({runId:task.runId,sessionId:session.sessionId,state:"running"});
    controls.set(task.runId,control);
    agent.transformContext=transform; agent.onPayload=payload; agent.onResponse=response;
    const finish = (aborted:boolean, certain:boolean) => {
      if (settled) return;
      settled = true;
      controls.delete(task.runId);
      if (!control.owns()) {
        ledger.transition({runId:task.runId,state:"interrupted",error:"原回合已释放，交付待核对。"});
        return;
      }
      const branch = runEntries(manager.getBranch(), begin, task.runId);
      const last = branch.reverse().find(e => e.type === "message" && e.message.role === "assistant");
      const reply = last?.type === "message" && last.message.role === "assistant" ? terminalReply(last.message) : undefined;
      const outcome:Outcome = aborted ? {state:"stopped"} : (certain && reply ? reply as Outcome : {state:"interrupted",error:"原回合没有可核对的最终答复。"});
      manager.appendCustomEntry(end,{runId:task.runId,basis,state:outcome.state,entryId:last?.id} satisfies EndRecord);
      ledger.transition({runId:task.runId,sessionId:session.sessionId,...outcome},basis);
      changed();
    };
    let startedUser = alreadyRunning, stageCount = 0;
    const off = session.subscribe(event => {
      if (settled || !control.owns()) return;
      if (event.type === "message_start" && event.message.role === "user") {
        // Pi may consume a person's queued question before agent_settled. Close at the
        // boundary before that question is written into the ordinary session's history.
        if (startedUser) finish(false,true);
        startedUser = true;
      } else if (event.type === "message_end") {
        const stage = assistantStageText(event.message);
        if (stage) ledger.report(task.runId,basis,`assistant-text:${++stageCount}`,"finding",stage,attempt,undefined,"worker");
      } else if (event.type === "agent_settled") finish(event.aborted,true);
    });
    return aborted => {
      off();
      if (agent.transformContext===transform) agent.transformContext=oldTransform;
      if (agent.onPayload===payload) agent.onPayload=oldPayload;
      if (agent.onResponse===response) agent.onResponse=oldResponse;
      finish(aborted,false);
    };
  };
}
