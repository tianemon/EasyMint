export type WatchNotification = "changes" | "all" | "none";
export interface WatchSettings {
  intervalMinutes: number;
  notification: WatchNotification;
}
export type WatchField = keyof WatchSettings;
export type WatchSuggestion = {
  [Key in WatchField]: { id: string; field: Key; value: WatchSettings[Key]; reason: string; at: number };
}[WatchField];
export type WatchCheckKind = "failed" | "deferred" | "unchanged" | "progress";
export interface WatchListRow {
  id: string;
  version: number;
  title: string;
  closed: boolean;
  automatic: boolean;
  nextAt: number | null;
  settings: WatchSettings;
  locks: WatchField[];
  suggestions: WatchSuggestion[];
  checked?: { at: number; kind: WatchCheckKind };
  consecutiveFailures: number;
}
export type WatchChange =
  | { id: string; version: number; action: "edit"; changes: Partial<WatchSettings> }
  | { id: string; version: number; action: "approve" | "dismiss"; suggestionId: string };
