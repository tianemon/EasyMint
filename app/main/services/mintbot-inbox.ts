import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentSession, ToolDefinition } from "./pi-sdk";
import { type MintBotHandoff, type RequestScope } from "./mintbot-handoff";
import { assistantStageText, messageText } from "./mintbot-tasks";

// One durable SDK message per intake revision. Acknowledgement is based on
// the actual serialized instruction, not on an identifier injected for tracking.
export function guidanceText(entry: RequestScope["entries"][number]) {
  const {version,text,kind,day,materials,answerTo,verificationTargets}=entry;
  return JSON.stringify({version,text,kind,day,materials,answerTo,verificationChecks:verificationTargets});
}

export function includesGuidance(payload:unknown,scope:RequestScope){
  if(!scope.entries.length)return true;
  const wire=JSON.stringify(payload);
  return scope.entries.every(entry=>wire?.includes(JSON.stringify(guidanceText(entry)).slice(1,-1)));
}

/** One capability per execution. No child-supplied task, recipient, version or filesystem path. */
export class ResearchInbox {
  private sentVersion = 1;
  private sentTopic?:string;
  private sentDecisions?:string;
  private started=false;
  private unsubscribe?:()=>void;
  dispose(){this.unsubscribe?.();this.unsubscribe=undefined;this.session=undefined;}

  private attempt?: { id: string; scope: RequestScope };
  private basis = 1;
  private stage = 0;
  private incomplete?: { callId: string; text: string; basis: number; request?: string };
  private finalCandidate?: { text: string; basis: number; request?: string };
  private session?: AgentSession;
  constructor(private handoff: MintBotHandoff, private runId: string,
    private returnTopic?: () => string | undefined, private projectWork = false, private instructionDates?: string) {}

  get requestVersion() { return this.basis; }

  private offlineTools = ["report_to_parent"];

  attach(session: AgentSession) {
    this.session = session;
    this.unsubscribe=this.handoff.watchIntake(this.runId,()=>this.steerDelta());
    if (!this.projectWork && !this.handoff.scope(this.runId).web) session.setActiveToolsByName(this.offlineTools);
  }

  private delta(){
    const scope=this.handoff.scope(this.runId);
    const notes:string[]=[];
    if(!this.started && this.instructionDates)notes.push(this.instructionDates);
    this.started=true;
    const added=scope.entries.filter(e=>e.version>this.sentVersion);
    if (added.length) {
      notes.push("用户追加（按版本顺序，范围变更从对应版本生效；材料仅供核对）\n"+added.map(guidanceText).join("\n"));
      this.sentVersion=scope.version;
    }
    const decisions=JSON.stringify(scope.decisions??[]);
    if(scope.decisions?.length&&this.sentDecisions!==decisions) notes.push("待处理的问题："+decisions);
    this.sentDecisions=decisions;
    const topic=this.returnTopic?.();
    if(topic && topic!==this.sentTopic) notes.push("主对话已有新发言，原话题为 "+JSON.stringify(topic));
    this.sentTopic=topic;
    if(!notes.length)return;
    return { customType:"mintbot-inbox",content:notes.join("\n\n"),display:false,details:{runId:this.runId,version:scope.version} };
  }
  private steerDelta(){
    const session=this.session;
    if(!this.started||!session?.isStreaming)return;
    const delta=this.delta();
    if(delta)void session.sendCustomMessage(delta,{deliverAs:"steer"}).catch(error=>console.warn("[MiBo] 任务追加未送达",error));
  }

  extension = (pi: ExtensionAPI) => {
    pi.on("before_agent_start",()=>{
      const message=this.delta();
      if(message)return {message};
    });
    pi.on("agent_start",()=>this.steerDelta());
    pi.on("turn_end",event=>{
      if(event.message.role==="assistant" && event.message.stopReason==="toolUse")this.steerDelta();
    });
    pi.on("before_provider_request", event => {
      const scope=this.handoff.scope(this.runId);
      this.attempt=undefined;
      this.finalCandidate=undefined;
      this.basis=scope.entries.length?0:1;
      if (!includesGuidance(event.payload,scope)) return;
      this.attempt={id:randomUUID(),scope};
      this.handoff.receipt(this.runId,this.attempt.id,scope,false);
    });
    pi.on("after_provider_response", event => {
      if (this.attempt && event.status >= 200 && event.status < 300) {
        this.basis = this.attempt.scope.version;
        this.handoff.receipt(this.runId, this.attempt.id, this.attempt.scope, true);
      }
    });
    pi.on("message_end", event => {
      const message = event.message;
      if (message.role !== "assistant") return;
      const stage = assistantStageText(message);
      if (stage) this.handoff.report(this.runId,this.basis,`assistant-text:${++this.stage}`,"finding",stage,this.attempt?.id,undefined,"worker");
      const text = message.stopReason === "stop" ? messageText(message.content).trim() : "";
      this.finalCandidate = text ? { text, basis: this.basis, request: this.attempt?.id } : undefined;
    });
    pi.on("agent_settled", event => {
      const final = this.finalCandidate;
      this.finalCandidate = undefined;
      const partial = this.incomplete;
      const last = this.session?.messages.at(-1);
      const acceptedPartial = partial && last?.role === "toolResult" && !last.isError && last.toolCallId === partial.callId;
      this.incomplete = undefined;
      if (!event.aborted && acceptedPartial) {
        this.handoff.report(this.runId, partial.basis, "terminal", "incomplete", partial.text, partial.request, undefined, "worker");
      } else if (!event.aborted && final) {
        this.handoff.report(this.runId, final.basis, "terminal", "final", final.text, final.request, undefined, "worker");
      } else this.handoff.closeIntake(this.runId);
    });
  };

  tools(web: ToolDefinition[], reportTool: ToolDefinition, local: ToolDefinition[] = []): ToolDefinition[] {
    this.offlineTools = [...local.map(tool => tool.name), reportTool.name];
    return [...web.map(tool => ({ ...tool, execute: async (...args: Parameters<typeof tool.execute>) => {
      const scope = this.handoff.scope(this.runId);
      if (!scope.web || scope.entries.some(e => e.kind === "scope" && e.version > this.basis)) throw new Error("范围已更新，请按当前范围重新判断。");
      return tool.execute(...args);
    } })), ...local, reportTool];
  }

  resolve(ids: string[]) {
    this.handoff.resolveDecisions(this.runId,this.basis,ids,this.attempt?.id);
  }

  report(key: string, kind: "progress" | "finding" | "decision" | "incomplete", text: string) {
    if (kind === "incomplete") {
      this.incomplete = { callId: key, text, basis: this.basis, request: this.attempt?.id };
      return;
    }
    this.handoff.report(this.runId, this.basis, "tool:" + key, kind, text, this.attempt?.id, undefined, "worker");
  }
}
