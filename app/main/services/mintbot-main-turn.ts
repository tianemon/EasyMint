import type { MintBotReadCheck } from "../../shared/mintbot";
export type { MintBotReadCheck } from "../../shared/mintbot";

/** A single writer for user and task-triggered turns. The desktop owns readiness, not the Pi journal. */
export class MintBotMainQueue {
  private scheduled = false;
  private reserved = false;
  private running?: Promise<void>;

  constructor(
    private ready: () => boolean,
    private claim: () => (() => Promise<void>) | undefined,
    private onError: (error: unknown) => void,
    private drained?: () => void,
    private beforeNext?: () => void,
  ) {}

  get busy() { return this.scheduled || this.reserved; }

  wake(): void {
    if (this.busy || !this.ready()) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (!this.ready() || this.reserved) return;
      this.reserved = true;
      try {
        const job = this.claim();
        if (!job) { this.reserved = false; this.drained?.(); return; }
        // Maintenance is synchronous here; it must never hold or skip a claimed job.
        try { this.beforeNext?.(); } catch (error) { this.onError(error); }
        this.running = Promise.resolve().then(job).catch(this.onError).finally(() => {
          this.running = undefined;
          this.reserved = false;
          this.wake();
        });
      } catch (error) {
        this.reserved = false;
        this.onError(error);
      }
    });
  }

  async settled(): Promise<void> { await this.running; }
}

/** These are observations made by the bound device tool, never by parsing report prose. */
export function observedRead(callId: string, tool: string, raw: unknown, projects: readonly (string | null)[]): MintBotReadCheck | undefined {
  if (tool !== "project_session_read" || !raw || typeof raw !== "object") return;
  const {action,sessionId,workspaceId,baseline,criteria,evidence} = raw as Partial<MintBotReadCheck>;
  if (typeof action !== "string") return;
  const projectId = projects.length === 1 ? projects[0] ?? undefined : undefined;
  if (!projectId && action !== "list_projects") return;
  return { tool, action, projectId, ...(typeof sessionId === "string" ? {sessionId} : {}), baselineCallId: callId,
    ...(typeof workspaceId === "string" ? {workspaceId} : {}), ...(typeof criteria === "string" ? {criteria} : {}), ...(evidence ? {evidence} : {}), ...(baseline ? {baseline} : {}) };
}

export function verifiesRead(baseline: MintBotReadCheck, later?: MintBotReadCheck) {
  return !!later && later.tool === baseline.tool && later.action === baseline.action &&
    later.projectId === baseline.projectId && later.sessionId === baseline.sessionId &&
    (baseline.workspaceId === undefined || baseline.workspaceId === later.workspaceId) &&
    (baseline.criteria === undefined || baseline.criteria === later.criteria) && (!baseline.evidence || !!later.evidence);
}
