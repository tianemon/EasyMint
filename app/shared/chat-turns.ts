import type { ResponsePhase } from "./response-phase";

// Both chat rendering and local search use the same execution boundaries.
// The search reader needs only block kinds and phases, never tool payloads.
interface TurnEntry {
  kind: string;
  phase?: ResponsePhase;
}
interface TurnMessage<E extends TurnEntry = TurnEntry> {
  role: "user" | "ai";
  entries?: E[];
  customType?: string;
  details?: Record<string, unknown>;
  streaming?: boolean;
  turnOutcome?: "completed" | "cancelled" | "failed";
  stopReason?: string;
}

/** Explicit markers survive reloads. Legacy notifications split only after a terminal reply. */
function startsExecution(message: TurnMessage, previousAi?: TurnMessage): boolean {
  if (message.role !== "user") return false;
  if (!message.customType) return true;
  if (message.customType !== "system_message") return false;
  if (typeof message.details?.startsExecution === "boolean") return message.details.startsExecution;
  const kind = String(message.details?.kind);
  if (["project-created", "direct-create", "flow"].includes(kind)) return true;
  return (
    ["delegation", "shell"].includes(kind) &&
    !!previousAi &&
    !previousAi.streaming &&
    (previousAi.turnOutcome !== undefined || previousAi.stopReason === "stop") &&
    !!previousAi.entries?.some((entry) => entry.kind === "text" && entry.phase !== "commentary")
  );
}

/** Same boundaries drive folding and the live clock, including system-triggered runs. */
function executionGroups<M extends TurnMessage>(messages: readonly M[]): Array<{ start?: M; indices: number[] }> {
  const groups: Array<{ start?: M; indices: number[] }> = [];
  let group: { start?: M; indices: number[] } = { indices: [] };
  let previousAi: M | undefined;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (startsExecution(message, previousAi)) {
      groups.push(group);
      group = { start: message, indices: [] };
      previousAi = undefined;
    } else if (message.role === "ai") {
      // Completed runs may be followed by automatic output without a visible trigger.
      if (previousAi?.turnOutcome !== undefined) {
        groups.push(group);
        group = { indices: [] };
      }
      group.indices.push(index);
      previousAi = message;
    } else if (group.indices.length && message.customType === "system_message") group.indices.push(index);
  }
  groups.push(group);
  return groups;
}

function groupIsActive(messages: readonly TurnMessage[], indices: readonly number[], busy: boolean): boolean {
  if (!busy) return false;
  const lastAi = [...indices].reverse().find((i) => messages[i]!.role === "ai");
  if (lastAi === undefined) return true;
  const last = messages[lastAi]!;
  return last.turnOutcome !== "cancelled" && last.turnOutcome !== "failed" && last.stopReason !== "aborted";
}

function groupIsTerminal(messages: readonly TurnMessage[], indices: readonly number[]): boolean {
  const lastAi = [...indices].reverse().find((i) => messages[i]!.role === "ai");
  if (lastAi === undefined) return true;
  const last = messages[lastAi]!;
  return !!last.turnOutcome || ["stop", "error", "aborted"].includes(last.stopReason ?? "");
}

/** User/system-triggered segments stay in one execution through settlement and history reload. */
export function presentationGroups<M extends TurnMessage>(
  messages: readonly M[],
  busy: boolean,
): Array<{ start?: M; indices: number[]; active: boolean }> {
  const groups: Array<{ start?: M; indices: number[] }> = [];
  for (const group of executionGroups(messages)) {
    const previous = groups.at(-1);
    if (previous && !groupIsTerminal(messages, previous.indices)) previous.indices.push(...group.indices);
    else groups.push(group);
  }
  return groups.map((group, index) => ({
    ...group,
    active: index === groups.length - 1 && groupIsActive(messages, group.indices, busy),
  }));
}

/** A finished model/tool step alone is not an authoritative conclusion. */
export function selectFinalEntries<E extends TurnEntry>(
  messages: readonly TurnMessage<E>[],
  indices: number[],
  active: boolean,
): Map<number, E[]> {
  const result = new Map<number, E[]>();
  const lastAi = [...indices].reverse().find((i) => messages[i]!.role === "ai");
  if (active || lastAi === undefined) return result;
  const last = messages[lastAi]!;
  const interrupted = last.turnOutcome ? last.turnOutcome === "cancelled" : last.stopReason === "aborted";
  const terminal =
    (!last.stopReason || last.stopReason === "stop") &&
    (last.turnOutcome === "completed" || (!last.streaming && last.stopReason === "stop"));
  if (!interrupted && (!terminal || (last.turnOutcome && last.turnOutcome !== "completed"))) return result;
  const taggedIndex = [...indices]
    .reverse()
    .find((i) => messages[i]!.entries?.some((e) => e.kind === "text" && e.phase === "final_answer"));
  // Only the latest conclusion stays outside the unified completed process.
  const finalIndex = taggedIndex ?? lastAi;
  for (const index of indices) {
    if (messages[index]!.role !== "ai" || index !== finalIndex) continue;
    const selected = (messages[index]!.entries ?? []).filter(
      (e) =>
        e.kind === "text" &&
        (taggedIndex !== undefined ? e.phase === "final_answer" : !interrupted && e.phase !== "commentary"),
    );
    if (selected.length) result.set(index, selected);
  }
  return result;
}

/** Shared with folding, including plain replies that do not need an execution heading. */
export function buildFinalAnswerEntries<E extends TurnEntry>(
  messages: readonly TurnMessage<E>[],
  busy: boolean,
): Map<number, E[]> {
  const result = new Map<number, E[]>();
  for (const group of presentationGroups(messages, busy)) {
    for (const [i, entries] of selectFinalEntries(messages, group.indices, group.active)) result.set(i, entries);
  }
  return result;
}
