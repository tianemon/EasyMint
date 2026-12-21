import type { RemoteEnvelope, RemoteEvent, SessionListItem } from '../protocol/types';

type RunningEvent = { running: boolean; sequence: number };
type ProjectActivity = ReadonlyMap<string, RunningEvent>;

const empty: ProjectActivity = new Map();
const validSequence = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

/** Subscribed before session.list starts, so the row can reconcile an event delivered during the list request. */
export class ProjectSessionActivity {
  private readonly projects = new Map<string, ProjectActivity>();
  private readonly listeners = new Map<string, Set<() => void>>();

  snapshot(projectId?: string): ProjectActivity {
    return projectId ? this.projects.get(projectId) ?? empty : empty;
  }

  subscribe(projectId: string | undefined, notify: () => void): () => void {
    if (!projectId) return () => {};
    const listeners = this.listeners.get(projectId) ?? new Set<() => void>();
    listeners.add(notify);
    this.listeners.set(projectId, listeners);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.listeners.delete(projectId);
    };
  }

  receive(event: RemoteEvent, { projectId, sessionId }: Pick<RemoteEnvelope, 'projectId' | 'sessionId'>) {
    if (event.channel !== 'session:running-changed' || !projectId || !sessionId || !validSequence(event.eventSequence)) return;
    const data = event.data as { projectId?: unknown; sessionId?: unknown; running?: unknown } | null;
    if (!data || data.projectId !== projectId || data.sessionId !== sessionId || typeof data.running !== 'boolean') return;
    const previous = this.snapshot(projectId);
    const current = previous.get(sessionId);
    if (current && current.sequence >= event.eventSequence) return;
    const updated = new Map(previous);
    updated.set(sessionId, { running: data.running, sequence: event.eventSequence });
    this.projects.set(projectId, updated);
    for (const notify of this.listeners.get(projectId) ?? []) notify();
  }

  reset() {
    const projects = [...this.projects.keys()];
    this.projects.clear();
    for (const projectId of projects) for (const notify of this.listeners.get(projectId) ?? []) notify();
  }
}

export function isProjectSessionRunning(item: SessionListItem, activity: ProjectActivity): boolean {
  const current = activity.get(item.sessionId);
  return current && (!validSequence(item.runningEventSequence) || current.sequence > item.runningEventSequence)
    ? current.running : item.running === true;
}
