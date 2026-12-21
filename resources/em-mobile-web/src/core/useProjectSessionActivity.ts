import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { RemoteClientLike as RemoteClient } from '../transport/client-types';
import { ProjectSessionActivity } from './project-session-activity';

/** A different desktop or connection lifecycle must not inherit another desktop's sequence numbers. */
export function useProjectSessionActivity(client: RemoteClient | null) {
  const activity = useMemo(() => new ProjectSessionActivity(), [client]);
  useEffect(() => {
    if (!client) return;
    const offEvent = client.onEvent((event, envelope) => activity.receive(event, envelope));
    const offStatus = client.onStatus((status) => { if (status !== 'connected') activity.reset(); });
    return () => { offEvent(); offStatus(); };
  }, [activity, client]);
  return activity;
}

export function useVisibleSessionActivity(activity: ProjectSessionActivity, projectId?: string) {
  const subscribe = useCallback((notify: () => void) => activity.subscribe(projectId, notify), [activity, projectId]);
  const snapshot = useCallback(() => activity.snapshot(projectId), [activity, projectId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
