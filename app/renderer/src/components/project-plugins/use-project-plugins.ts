import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { ProjectCommand, ProjectDirectoryView, ProjectSlot } from "@shared/project-plugins";
import { uiText } from "../../lib/i18n";

export const label = (id: string) => uiText("projectPlugins." + id);
export const modeLabel = (id: string) => uiText("mibo.plugins." + (id === "hidden" ? "off" : id));
export function request<T = unknown>(project: string, payload: Record<string, unknown>): Promise<T> {
  const api = window.electronAPI?.projectPlugins;
  if (!project || !api) return Promise.reject(Error(label("unavailable")));
  return api.request<T>(project, payload);
}
type Snapshot = { data?: ProjectDirectoryView; error: string };
const directories = new Map<string, ReturnType<typeof createDirectory>>();
function createDirectory(project: string, compact: boolean, sessionId?: string) {
  const key = JSON.stringify([project, compact, sessionId]);
  let stop: (() => void) | undefined;
  let generation = 0;
  let snapshot: Snapshot = { error: "" };
  const subs = new Set<() => void>();
  function update(result: Snapshot, version: number) {
    if (version !== generation) return;
    snapshot = result;
    subs.forEach((fn) => fn());
  }
  function refresh() {
    if (!project || !window.electronAPI?.projectPlugins) return;
    const version = ++generation;
    request<ProjectDirectoryView>(project, { action: "directory", sessionId, compact }).then(
      (data) => update({ data, error: "" }, version),
      (e) => update({ error: String(e) }, version),
    );
  }
  const directory = {
    refresh,
    snapshot: () => snapshot,
    subscribe(fn: () => void) {
      subs.add(fn);
      if (subs.size === 1) {
        directories.set(key, directory);
        stop = window.electronAPI?.projectPlugins?.changed((p, uiId) => {
          if (p === project && !uiId) refresh();
        });
        refresh();
      }
      return () => {
        subs.delete(fn);
        if (!subs.size) {
          stop?.();
          generation++;
          if (directories.get(key) === directory) directories.delete(key);
        }
      };
    },
  };
  return directory;
}
// Menus only need placements. Keep a single subscription and one request
// per live project view, independent of the number of chat tabs.
export function useDirectory(project: string, compact = true, sessionId?: string) {
  const source = useMemo(() => {
    const key = JSON.stringify([project, compact, sessionId]);
    const api = () => directories.get(key) ?? createDirectory(project, compact, sessionId);
    const empty: Snapshot = { error: "" };
    return {
      subscribe: (fn: () => void) => api().subscribe(fn),
      snapshot: () => directories.get(key)?.snapshot() ?? empty,
      serverSnapshot: () => empty,
      refresh: () => directories.get(key)?.refresh(),
    };
  }, [project, compact, sessionId]);
  return { ...useSyncExternalStore(source.subscribe, source.snapshot, source.serverSnapshot), refresh: source.refresh };
}
const listeners = new Set<(project: string, command: ProjectCommand) => void>();
export function subscribeOpen(fn: (project: string, command: ProjectCommand) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function openCommand(project: string, command: ProjectCommand) {
  listeners.forEach((fn) => fn(project, command));
}
export function commands(dir: ProjectDirectoryView | undefined, slot: ProjectSlot) {
  return (
    dir?.entries.flatMap((entry) =>
      entry.enabled
        ? entry.placements.filter((p) => p.slot === slot).map((placement) => ({ entry, placement }))
        : [],
    ) ?? []
  );
}

// The dock and chat are siblings in one window. Never redirect a pin's input
// to whichever session happens to be active after an asynchronous save.
type Submit = (text: string) => Promise<boolean | undefined>;
type Target = { project: string; sessionId: string; submit: Submit };
const observers = new Set<() => void>();
let activeTarget: Target | undefined;
function subscribeTarget(fn: () => void) {
  observers.add(fn);
  return () => { observers.delete(fn); };
}
export function useCardTarget(project: string, sessionId: string, active: boolean, submit: Submit) {
  useLayoutEffect(() => {
    if (!active || !project || !sessionId) return;
    const target = { project, sessionId, submit };
    activeTarget = target;
    observers.forEach(fn => fn());
    return () => {
      if (activeTarget !== target) return;
      activeTarget = undefined;
      observers.forEach(fn => fn());
    };
  }, [project, sessionId, active, submit]);
}
export function usePinnedSubmit(project: string, sessionId?: string) {
  const target = useSyncExternalStore(subscribeTarget, () => activeTarget, () => undefined);
  if (!target || target.project !== project || target.sessionId !== sessionId) return;
  return async (text: string) => activeTarget === target && (await target.submit(text)) === true;
}
