import { miboSteerType } from "./mibo-project-source";
import {guidanceText,includesGuidance} from "./mintbot-inbox";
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
  // A steer belongs to the active turn. Its SDK entry is its own start marker,
  // so observing it cannot split the original task's journal or steal its reply.
  if (start < 0 && type === begin) {
    start = entries.findIndex(e => e.type === "custom_message" && e.customType === miboSteerType &&
      (e.details as {messageId?:string} | undefined)?.messageId === runId);
    if (start >= 0) return entries.slice(start);
  }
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
    if (entry.type === "custom_message" && entry.customType === miboSteerType)
      return [{role:"user",text:messageText(entry.content)}];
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

// A running turn may have several observers. Detach in stack order even when
// the original prompt's completion handler runs before the steer observers.
const restoreHooks = new WeakMap<object, () => void>();

/** Attach only to the specific launch that received this task. Guidance enters its next
 * provider request through Pi steering. Never start an idle prompt. */
export function attachProjectTurn(task: MintBotTaskRun, ledger: MintBotHandoff,
  controls: Map<string,ProjectTurnControl>, changed: () => void,
  mode: "start" | "follow" | "steer" = "start"): SessionTurnAttachment {
  const steering = mode === "steer", alreadyRunning = mode !== "start";
  return (session, control) => {
    if (task.sessionId && task.sessionId !== session.sessionId) throw new Error("目标会话未能恢复。");
    let consumed = !steering;
    let submitted = false;
    if (steering && !control.live()) throw new Error("目标会话当前无法接收引导。");
    const agent = session.agent;
    const manager = session.sessionManager;
    const oldPayload=agent.onPayload,oldResponse=agent.onResponse;
    let prepared:RequestScope|undefined,attempt:string|undefined;
    let basis=1,settled=false;
    let steeredThrough=1;
    const deliver=()=>{
      if(settled||!control.live()||!session.isStreaming)return;
      const scope=ledger.scope(task.runId);
      const entries=scope.entries.filter(e=>e.version>steeredThrough);
      if(!entries.length)return;
      steeredThrough=scope.version;
      void session.sendCustomMessage({customType:"mintbot-turn-guidance",display:false,
        details:{runId:task.runId,version:scope.version},content:"MiBo 转发的当前任务补充："+entries.map(guidanceText).join("\n")},
        {deliverAs:"steer"}).catch(error=>console.warn("[MiBo] 项目追加未送达",error));
    };
    const unsubscribe=ledger.watchIntake(task.runId,deliver);
    const payload: NonNullable<typeof oldPayload> = async (value,model) => {
      const replacement = await oldPayload?.(value,model);
      attempt = undefined;
      if(settled||!control.live())return replacement;
      prepared=ledger.scope(task.runId);
      if (prepared.entries.length && includesGuidance(replacement??value,prepared)) {
        attempt = randomUUID(); ledger.receipt(task.runId,attempt,prepared,false);
      }
      return replacement;
    };
    const response: NonNullable<typeof oldResponse> = async (result,model) => {
      await oldResponse?.(result,model);
      if (!settled && prepared && attempt && control.live() && result.status >= 200 && result.status < 300) {
        basis = prepared.version;
        ledger.receipt(task.runId,attempt,prepared,true);
      }
    };
    if (!steering) manager.appendCustomEntry(begin, {source:"mintbot",taskId:task.id,runId:task.runId,requestId:task.requestId});
    ledger.transition({runId:task.runId,sessionId:session.sessionId,state:steering?"submitted":"running"});
    controls.set(task.runId,control);
    agent.onPayload=payload; agent.onResponse=response;
    const restore = () => {
      if (!settled || agent.onPayload!==payload) return;
      agent.onPayload=oldPayload;
      if (agent.onResponse===response) agent.onResponse=oldResponse;
      restoreHooks.delete(payload);
      if (oldPayload) restoreHooks.get(oldPayload)?.();
    };
    restoreHooks.set(payload,restore);
    const finish = (aborted:boolean, certain:boolean) => {
      if (settled) return;
      settled = true;
      restore();
      unsubscribe();
      controls.delete(task.runId);
      if (!consumed) {
        ledger.transition({runId:task.runId,state:aborted?"stopped":"interrupted",error:"本轮未接收引导，请核对会话。"});
        return;
      }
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
    // Before agent_start the SDK would append an idle custom entry without ever
    // delivering it. Wait for this exact run to start, or settle as interrupted.
    const submitSteer = () => {
      if (settled || submitted || !steering || !control.live() || !session.isStreaming) return;
      submitted = true;
      void session.sendCustomMessage({customType:miboSteerType,display:true,content:task.instruction,
        details:{source:"mintbot",messageId:task.runId}}, {deliverAs:"steer"}).catch(() => finish(false,false));
    };
    let startedUser = alreadyRunning, stageCount = 0;
    const off = session.subscribe(event => {
      if (settled || !control.owns()) return;
      if (!consumed) {
        if (event.type==="agent_start") submitSteer();
        if (event.type==="agent_settled") finish(event.aborted,true);
        if (event.type==="message_start" && event.message.role==="custom" &&
          event.message.customType===miboSteerType &&
          (event.message.details as {messageId?:string})?.messageId===task.runId) {
          consumed=true;
          ledger.transition({runId:task.runId,state:"running"});
        }
        return;
      }
      if(event.type==="agent_start")deliver();
      if (event.type === "message_start" && event.message.role === "user") {
        // Pi may consume a person's queued question before agent_settled. Close at the
        // boundary before that question is written into the ordinary session's history.
        if (startedUser) finish(false,true);
        else Object.assign(event.message, {details:{source:"mintbot",messageId:task.runId}});
        startedUser = true;
      } else if (event.type === "message_end") {
        const stage = assistantStageText(event.message);
        if (stage) ledger.report(task.runId,basis,`assistant-text:${++stageCount}`,"finding",stage,attempt,undefined,"worker");
      } else if (event.type === "agent_settled") finish(event.aborted,true);
    });
    if (steering) submitSteer();
    else if(alreadyRunning) deliver();
    return aborted => {
      off();
      finish(aborted,false);
    };
  };
}
