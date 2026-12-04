import type { MintBotTaskRun } from "../../shared/mintbot";

export type TaskSourceRef = {id:string;runId:string;version:number};

export function sourceRef(value: unknown): TaskSourceRef | undefined {
  if (!value || typeof value !== "object") return;
  const {id, runId, version} = value as Partial<TaskSourceRef>;
  if (typeof id === "string" && id && typeof runId === "string" && runId &&
      typeof version === "number" && Number.isSafeInteger(version) && version > 0) return {id, runId, version};
}

/** A published source belongs to one execution. Its material may also come from a reused or forked journal. */
export function indexDeliveryEvidence(rows: readonly MintBotTaskRun[]) {
  const byRun = new Map<string, MintBotTaskRun | undefined>();
  const journals = new Map<string, MintBotTaskRun[]>();
  const scopes = new Map<string, (string | null)[]>();
  for (const row of rows) {
    byRun.set(row.runId, byRun.has(row.runId) ? undefined : row);
    const journal = row.agentId || row.runId;
    const members = journals.get(journal);
    if (members) members.push(row);
    else journals.set(journal, [row]);
  }

  function runFor(value: unknown) {
    const ref = sourceRef(value);
    if (!ref) return;
    const run = byRun.get(ref.runId);
    if (run && run.id === ref.id && ref.version <= (run.scopeVersion ?? 1)) return run;
  }

  // Empty means only public research. Null means a local or unverified source with no unique project.
  function forRun(task: MintBotTaskRun | undefined): (string | null)[] {
    const original = task && byRun.get(task.runId);
    if (!original || original.id !== task?.id) return [null];
    const journal = original.agentId || original.runId;
    const cached = scopes.get(journal);
    if (cached) return cached;
    const affected = new Set<string | null>();
    const scanned = new Set<string>();
    const pending = [journal];
    while (pending.length) {
      const next = pending.pop()!;
      if (scanned.has(next)) continue;
      scanned.add(next);
      for (const member of journals.get(next) ?? []) {
        if (byRun.get(member.runId) !== member || member.kind === "parent" || member.researchScope === "isolated" ||
            (member.kind === "research" && !member.agentId)) affected.add(null);
        else if (member.kind !== "research" || member.researchScope !== "public" || member.workspace) affected.add(member.projectId || null);
        if (member.parentRunId) {
          const parent = byRun.get(member.parentRunId);
          if (parent) pending.push(parent.agentId || parent.runId);
          else affected.add(null);
        }
      }
    }
    const projects = [...affected];
    scopes.set(journal, projects);
    return projects;
  }

  return {
    forRun,
    topic(sources: unknown): string {
      return Array.isArray(sources) ? sources.map(source => runFor(source)?.title).filter(Boolean).join("、").slice(0,240) : "";
    },
    projects(sources: unknown, untracked = false): (string | null)[] {
      if (!Array.isArray(sources) || !sources.length) return [null];
      const affected = new Set<string | null>(untracked ? [null] : []);
      for (const source of sources) for (const project of forRun(runFor(source))) affected.add(project);
      return [...affected];
    },
  };
}
