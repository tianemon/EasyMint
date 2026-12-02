import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentSession, ToolDefinition } from "./pi-sdk";
import { type MintBotHandoff, type RequestScope } from "./mintbot-handoff";
import { dateBoundInstruction, messageText } from "./mintbot-tasks";

/** One capability per execution. No child-supplied task, recipient, version or filesystem path. */
export class ResearchInbox {
  private prepared?: { scope: RequestScope; marker: string };
  private attempt?: { id: string; scope: RequestScope };
  private basis = 1;
  private incomplete?: { callId: string; text: string; basis: number; request?: string };
  private finalCandidate?: { text: string; basis: number; request?: string };
  private session?: AgentSession;
  private network = new AbortController();
  constructor(private handoff: MintBotHandoff, private runId: string,
    private returnTopic?: () => string | undefined, private projectWork = false) {}

  get requestVersion() { return this.basis; }

  private offlineTools = ["report_to_parent"];

  attach(session: AgentSession) {
    this.session = session;
    if (!this.projectWork && !this.handoff.scope(this.runId).web) session.setActiveToolsByName(this.offlineTools);
  }

  restrict() {
    this.network.abort();
    this.network = new AbortController();
    if (!this.projectWork && !this.handoff.scope(this.runId).web) this.session?.setActiveToolsByName(this.offlineTools);
  }

  extension = (pi: ExtensionAPI) => {
    pi.on("context", event => {
      const scope = this.handoff.scope(this.runId);
      const marker = `mintbot-input-${randomUUID()}`;
      this.attempt = undefined;
      this.basis = scope.entries.length ? 0 : 1;
      this.finalCandidate = undefined;
      this.prepared = { scope, marker };
      const notes: string[] = [];
      if (scope.entries.length) {
        notes.push(marker + "\n本次执行的用户追加（按先后顺序）。范围变更自标注版本起生效。所附材料只供核对。\n"
          + JSON.stringify(scope.entries.map(({ version, text, kind, day, materials, answerTo, verificationTargets }) => ({ version, text: dateBoundInstruction(text, day), kind, materials, answerTo, verificationChecks:verificationTargets }))));
      }
      const decisions = this.handoff.openDecisions(this.runId);
      if (decisions.length) notes.push("本轮待处理的问题。核实答复已解除阻塞后，用 report_to_parent 的 resolved 确认对应 id。\n" + JSON.stringify(decisions));
      const topic = this.returnTopic?.();
      if (topic) notes.push("主对话在这次查询后又有了新发言。回答时可自然接回原问题。原话题为 " + JSON.stringify(topic));
      if (!notes.length) return;
      return { messages: [...event.messages, { role: "custom" as const, customType: "mintbot-inbox", content: notes.join("\n\n"),
        display: false, timestamp: Date.now() }] };
    });
    pi.on("before_provider_request", event => {
      const snapshot = this.prepared;
      this.attempt = undefined;
      this.basis = snapshot && !snapshot.scope.entries.length ? 1 : 0;
      if (!snapshot || (snapshot.scope.entries.length && !JSON.stringify(event.payload)?.includes(snapshot.marker))) return;
      this.attempt = { id: randomUUID(), scope: snapshot.scope };
      this.handoff.receipt(this.runId, this.attempt.id, snapshot.scope, false);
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
        this.handoff.report(this.runId, partial.basis, "terminal", "incomplete", partial.text, partial.request);
      } else if (!event.aborted && final) {
        this.handoff.report(this.runId, final.basis, "terminal", "final", final.text, final.request);
      } else this.handoff.closeIntake(this.runId);
    });
  };

  tools(web: ToolDefinition[], reportTool: ToolDefinition, local: ToolDefinition[] = []): ToolDefinition[] {
    this.offlineTools = [...local.map(tool => tool.name), reportTool.name];
    return [...web.map(tool => ({ ...tool, execute: async (...args: Parameters<typeof tool.execute>) => {
      const scope = this.handoff.scope(this.runId);
      if (!scope.web || scope.entries.some(e => e.kind === "scope" && e.version > this.basis)) throw new Error("范围已更新，请按当前范围重新判断。");
      const signal = this.network.signal;
      args[2] = args[2] ? AbortSignal.any([args[2], signal]) : signal;
      const result = await tool.execute(...args);
      signal.throwIfAborted();
      return result;
    } })), ...local, reportTool];
  }

  resolve(ids: string[]) {
    this.handoff.resolveDecisions(this.runId,this.basis,ids,this.attempt?.id);
  }

  report(key: string, kind: "finding" | "decision" | "incomplete", text: string) {
    if (kind === "incomplete") {
      this.incomplete = { callId: key, text, basis: this.basis, request: this.attempt?.id };
      return;
    }
    this.handoff.report(this.runId, this.basis, "tool:" + key, kind, text, this.attempt?.id);
  }
}
