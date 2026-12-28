import { presentationGroups, selectFinalEntries } from "@shared/chat-turns";
export { buildFinalAnswerEntries } from "@shared/chat-turns";
import { uiI18n } from "../lib/i18n";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
import type { InlineImage } from "@shared/inline-images";

export interface TurnPresentation {
  key: string;
  first: number;
  last: number;
  indices: readonly number[];
  finalEntries: Map<number, StreamEntry[]>;
  durationMs?: number;
  active?: boolean;
  interrupted?: boolean;
  /** Interrupted/no-final executions retain their original interleaved presentation. */
  preserveSegments?: boolean;
  inputImages?: ReadonlyMap<number, Array<{ images: InlineImage[]; timestamp: number }>>;
}

/** A user image is shown in the following assistant process, without mutating either message. */
function inputImagesForTurn(messages: readonly ChatMessage[], indices: readonly number[], start?: ChatMessage): Map<number, Array<{ images: InlineImage[]; timestamp: number }>> {
  const result = new Map<number, Array<{ images: InlineImage[]; timestamp: number }>>();
  const first = indices[0];
  const last = indices.at(-1);
  if (!start || first === undefined || last === undefined) return result;
  const startIndex = messages.lastIndexOf(start, first);
  if (startIndex < 0) return result;
  let next = 0;
  for (let i = startIndex; i < last; i++) {
    const message = messages[i]!;
    if (message.role !== "user" || message.customType || !message.inputImages?.length) continue;
    while (next < indices.length && (indices[next]! <= i || messages[indices[next]!]!.role !== "ai")) next++;
    const target = indices[next];
    if (target === undefined) continue;
    const images = result.get(target) ?? [];
    images.push({ images: message.inputImages, timestamp: message.timestamp });
    result.set(target, images);
  }
  return result;
}

/** Timing is independent of process folding, including plain replies and failed runs. */
export function buildTurnTimings(messages: readonly ChatMessage[], busy: boolean): Map<number, { first: number; startedAt: number; durationMs?: number; active: boolean }> {
  const result = new Map<number, { first: number; startedAt: number; durationMs?: number; active: boolean }>();
  for (const group of presentationGroups(messages, busy)) {
    const indices = group.indices.filter(index => messages[index]!.role === "ai");
    const first = indices[0];
    const lastIndex = indices.at(-1);
    if (first === undefined || lastIndex === undefined) continue;
    const timing = { first, startedAt: messageTime(group.start ?? messages[first]!),
      durationMs: group.active ? undefined : turnDuration(messages, first, lastIndex, group.start), active: group.active };
    for (const index of indices) result.set(index, timing);
  }
  return result;
}

function messageTime(message: ChatMessage): number {
  return message.piTs ?? message.timestamp;
}

function turnDuration(messages: readonly ChatMessage[], first: number, lastIndex: number, startMessage?: ChatMessage): number | undefined {
  const last = messages[lastIndex]!;
  const start = messageTime(startMessage ?? messages[first]!);
  const end = messageTime(last) + (last.durationMs ?? 0);
  const interrupted = last.turnOutcome ? last.turnOutcome === "cancelled" : last.stopReason === "aborted";
  const fallback = interrupted ? Math.max(0, messageTime(last) - start) : undefined;
  return last.turnDurationMs ?? (last.durationMs !== undefined && end >= start ? end - start : fallback);
}

/** Presentation only: original messages, entry IDs and tool associations stay intact. */
export function buildTurnPresentations(messages: readonly ChatMessage[], busy: boolean): Map<number, TurnPresentation> {
  const result = new Map<number, TurnPresentation>();
  const finish = (indices: number[], userStart: ChatMessage | undefined, active: boolean) => {
    if (!indices.length) return;
    // Notifications delivered after the last reply remain independent events.
    const lastAi = [...indices].reverse().find(i => messages[i]!.role === "ai");
    if (lastAi === undefined) return;
    indices = indices.filter(i => i <= lastAi);
    const group = indices.map(i => messages[i]!);
    const last = messages[lastAi]!;
    const inputImages = inputImagesForTurn(messages, indices, userStart);
    if (active) {
      const first = indices[0]!;
      const turn = { key: String(messages[first]!.id), first, last: indices.at(-1)!, indices, finalEntries: new Map<number, StreamEntry[]>(), active: true, ...(inputImages.size ? { inputImages } : {}) };
      for (const i of indices) result.set(i, turn);
      return;
    }
    const interrupted = last.turnOutcome ? last.turnOutcome === "cancelled" : last.stopReason === "aborted";
    const terminal = (!last.stopReason || last.stopReason === "stop") && (last.turnOutcome === "completed" || (!last.streaming && last.stopReason === "stop"));
    if (!interrupted && ((last.turnOutcome && last.turnOutcome !== "completed") || !terminal)) return;
    if (group.some(m => m.agentRole || m.forwarded || m.outOfContext || m.imageStripped)) return;
    const finalEntries = selectFinalEntries(messages, indices, active);
    const hasProcess = inputImages.size > 0 || indices.some(i => messages[i]!.customType || (messages[i]!.entries ?? []).some(e => !finalEntries.get(i)?.includes(e)));
    if (!hasProcess) return;
    // Missing tool results stay explicit as unfinished records inside the replay.
    const first = indices[0]!;
    const durationMs = turnDuration(messages, first, lastAi, userStart);
    const turn = { key: String(messages[first]!.id), first, last: indices.at(-1)!, indices, finalEntries, durationMs, interrupted, preserveSegments: finalEntries.size === 0, ...(inputImages.size ? { inputImages } : {}) };
    for (const i of indices) result.set(i, turn);
  };
  for (const group of presentationGroups(messages, busy)) finish(group.indices, group.start, group.active);
  return result;
}

export function executionLabel(durationMs: number | undefined, english: boolean, running = false, interrupted = false): string {
  if (interrupted) {
    if (durationMs === undefined) return uiI18n.t("ui.ChatPanel.interruptedProcess", { lng: english ? "en" : "zh-CN" });
    return uiI18n.t("ui.ChatPanel.interruptedTime", { lng: english ? "en" : "zh-CN", seconds: Math.max(0, Math.floor(durationMs / 1000)) });
  }
  if (durationMs === undefined) return uiI18n.t("ui.ChatPanel.executionProcess", { lng: english ? "en" : "zh-CN" });
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  return uiI18n.t(running ? "ui.ChatPanel.runningTime" : "ui.ChatPanel.elapsedTime", { lng: english ? "en" : "zh-CN", minutes, seconds: seconds % 60 });
}

export function runningTurnPosition(messages: readonly ChatMessage[]): { first: number; startedAt: number } | undefined {
  const group = presentationGroups(messages, true).at(-1)!;
  const first = group.indices.find(index => messages[index]!.role === "ai") ?? -1;
  const start = group.start ?? (first >= 0 ? messages[first] : undefined);
  return start ? { first, startedAt: start.piTs ?? start.timestamp } : undefined;
}
