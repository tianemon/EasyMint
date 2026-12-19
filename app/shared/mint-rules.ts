/** Only the file inventory crosses IPC, never a copy of the session prompt. */
export interface MintRuleSource {
  scope: "global" | "project";
  path: string;
  state: "loaded" | "empty" | "skipped" | "unreadable" | "unsupported";
  selectedInstead?: string;
  bytes?: number;
}
export interface MintRuleSnapshot { sources: MintRuleSource[]; pending: boolean }
export interface MintRuleDocument {
  path: string;
  content: string;
  revision: string | null;
  overridePath?: string;
}
export type MintRuleReference = "codex" | "claude";
export interface MintRulesApi {
  read(): Promise<MintRuleDocument>;
  preview(source: MintRuleReference): Promise<{path: string; content: string} | null>;
  save(content: string, revision: string | null): Promise<MintRuleDocument>;
  session(sessionId: string): Promise<MintRuleSnapshot | null>;
}
