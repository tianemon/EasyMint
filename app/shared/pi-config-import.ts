export const piGroups = [
  "provider",
  "mcp",
  "preference",
  "project",
  "session",
  "skill",
  "extension",
  "prompt",
] as const;
export type PiGroup = (typeof piGroups)[number];
export type PiDecision = "import" | "replace" | "copy" | "skip";
export type PiStatus = "new" | "same" | "conflict" | "updated" | "invalid" | "unavailable";
export interface PiEntry {
  key: string;
  group: PiGroup;
  label: string;
  status: PiStatus;
  action: PiDecision;
  options: PiDecision[];
  note?: string;
  target?: string;
  project?: string;
  date?: string;
  models?: string[];
  requires?: string;
}
export interface PiChoices {
  decisions?: Record<string, PiDecision>;
  paths?: Record<string, string>;
  models?: Record<string, string[]>;
  sessionDir?: string;
}
export interface PiImportRequest extends PiChoices {
  sourceDir?: string;
  probe?: boolean;
  apply?: boolean;
  revision?: string;
  requestId?: string;
}
export interface PiProgress {
  requestId: string;
  phase: "scan" | "stage" | "commit";
  processed: number;
  total: number;
}
export interface PiImportSummary {
  sourceDir: string;
  found: boolean;
  providers: number;
  mcpServers: number;
  skippedMcpServers: string[];
  mcpOAuth: boolean;
  sessions: number;
  projects: number;
  conflicts: number;
  duplicates: number;
  invalidSessions: number;
  providerConflictSessions: number;
  oauth: boolean;
  skippedSettings: string[];
  backup?: string;
  entries?: PiEntry[];
  revision?: string;
  verified?: number;
  activeModel?: string;
  warnings?: string[];
}
