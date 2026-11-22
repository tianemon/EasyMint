import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { MintBotTaskRun, MintBotTaskSummary } from "../../shared/mintbot";
import type { AgentSession } from "./pi-sdk";

export function latestTaskRuns(runs: MintBotTaskRun[]): MintBotTaskRun[] {
  const latest = new Map<string, MintBotTaskRun>();
  for (const run of runs) {
    if (run.revision > (latest.get(run.id)?.revision ?? 0)) {
      latest.delete(run.id);
      latest.set(run.id, run);
    }
  }
  return [...latest.values()].reverse();
}

export function taskSummary(run: MintBotTaskRun): MintBotTaskSummary {
  const { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId } = run;
  return { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId };
}

export class MintBotTaskStore {
  constructor(private file: string, private changed: () => void) {}

  all(): MintBotTaskRun[] {
    if (!existsSync(this.file)) return [];
    const rows: MintBotTaskRun[] = JSON.parse(readFileSync(this.file, "utf8"));
    return rows.map(row => ({
      ...row, kind: row.kind ?? "session", runId: row.runId ?? row.id, revision: row.revision ?? 1,
    }));
  }

  save(run: MintBotTaskRun): void {
    const rows = this.all();
    const index = rows.findIndex(row => row.runId === run.runId);
    if (index < 0) rows.push(run);
    else rows[index] = run;
    const temporary = this.file + ".tmp";
    writeFileSync(temporary, JSON.stringify(rows), { mode: 0o600 });
    renameSync(temporary, this.file);
    this.changed();
  }
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text" && typeof block.text === "string")
    .map(block => block.text).join("\n");
}

export function terminalReply(message: { stopReason?: string; content?: unknown; errorMessage?: string }) {
  if (message.stopReason === "aborted") return { state: "stopped" as const };
  if (message.stopReason === "error" || message.stopReason === "length") {
    return { state: "failed" as const, error: message.errorMessage || (message.stopReason === "length"
      ? "回复达到输出上限。" : "模型请求失败。"), result: messageText(message.content) || undefined };
  }
  if (message.stopReason !== "stop") return undefined;
  const result = messageText(message.content).trim();
  return result ? { state: "result" as const, result } : { state: "failed" as const, error: "执行结束，未返回正文。" };
}

export async function promptWithStop(session: AgentSession, text: string, signal: AbortSignal, started?: () => void) {
  const abort = () => { void session.abort().catch(error => console.warn("[mintbot] Abort failed", error)); };
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await session.prompt(text, {
      expandPromptTemplates: false,
      preflightResult(disposition) {
        if (disposition !== "started") return;
        if (signal.aborted) queueMicrotask(abort);
        else started?.();
      },
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
