import { isPermissionModeTightening, normalizePermissionMode, type PermissionMode } from "./permission/execution-context";
import { readCache, writeClientCache, type SessionCache } from "./session-cache";
import { withSessionCreationLock } from "./session-permission-gate";

interface PermissionTransitionService {
  sandboxSessionIdentity(sessionId: string): object | undefined;
  stopSandboxPrewarm(sessionId: string): Promise<void>;
  revokeElevatedExecution(sessionId: string): Promise<void>;
  refreshPermissionMcp(sessionId: string): Promise<void>;
  schedulePermissionToolRebuild(sessionId: string, closingFull?: boolean): void;
}

const transitions = new Map<string, { ready: Promise<void>; complete: Promise<void> }>();
const pendingRevocations = new Set<string>();

/** On Windows a new turn needs the committed mode, while process cleanup can finish independently. */
export async function waitForSessionPermissionTransition(sessionId: string): Promise<void> {
  let change = transitions.get(sessionId);
  while (change) {
    await (process.platform === "win32" ? change.ready : change.complete.catch(() => undefined));
    const next = transitions.get(sessionId);
    if (next === change) return;
    change = next;
  }
}

export function pendingProcessRevocationError(sessionId: string): string | undefined {
  if (process.platform === "win32" && pendingRevocations.has(sessionId)) {
    return "旧权限的进程尚未完成回收，请重新选择当前权限档位后重试。";
  }
}

export function applySessionPermissionTransition(
  sessionId: string,
  data: Partial<SessionCache>,
  service: PermissionTransitionService,
  onModeCommitted?: (mode: PermissionMode) => void,
): Promise<void> {
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  const complete = (transitions.get(sessionId)?.complete ?? Promise.resolve()).catch(() => undefined)
    .then(() => transition(sessionId, data, service, markReady, onModeCommitted));
  const change = { ready, complete };
  transitions.set(sessionId, change);
  const finish = () => {
    markReady();
    if (transitions.get(sessionId) === change) transitions.delete(sessionId);
  };
  void complete.then(finish, finish);
  return complete;
}

async function finishRevocation(sessionId: string, service: PermissionTransitionService): Promise<void> {
  await service.revokeElevatedExecution(sessionId);
  pendingRevocations.delete(sessionId);
}

async function transition(
  sessionId: string,
  data: Partial<SessionCache>,
  service: PermissionTransitionService,
  markReady: () => void,
  onModeCommitted?: (mode: PermissionMode) => void,
): Promise<void> {
  const next = data.permissionMode === undefined ? undefined : normalizePermissionMode(data.permissionMode);
  const current = normalizePermissionMode(readCache(sessionId)?.permissionMode);
  const loosening = isPermissionModeTightening(next, current);
  if (pendingRevocations.has(sessionId) && loosening) {
    await finishRevocation(sessionId, service);
  }
  let preparedSession: object | undefined;
  for (;;) {
    const step = await withSessionCreationLock(async () => {
      const previous = normalizePermissionMode(readCache(sessionId)?.permissionMode);
      const session = service.sandboxSessionIdentity(sessionId);
      if (session && session !== preparedSession && previous === "standard" && next === "full") {
        const cleanup = service.stopSandboxPrewarm(sessionId);
        void cleanup.catch(() => undefined);
        return { session, cleanup };
      }
      writeClientCache(sessionId, data);
      if (isPermissionModeTightening(previous, next)) pendingRevocations.add(sessionId);
      const closingFull = next !== undefined && previous === "full" && next !== "full";
      if (closingFull || next !== undefined && (
        previous === "readonly" && next !== "readonly" || previous !== "full" && next === "full"
      )) service.schedulePermissionToolRebuild(sessionId, closingFull);
      if (next !== undefined) onModeCommitted?.(next);
      markReady();
      return {
        refreshMcp: !!session && previous === "standard" && next === "full",
      };
    });
    if (!step.cleanup) {
      if (pendingRevocations.has(sessionId)) await finishRevocation(sessionId, service);
      if (step.refreshMcp) await service.refreshPermissionMcp(sessionId);
      return;
    }
    await step.cleanup;
    preparedSession = step.session;
  }
}
