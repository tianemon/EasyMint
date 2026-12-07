export type TurnFileChangeState = "applied" | "reverted";

export interface TurnFileChange {
  path: string;
  added: number | null;
  removed: number | null;
  hasDiff: boolean;
  state: TurnFileChangeState;
  /** A competing change or an unreadable version prevents safe restoration. */
  unavailable?: boolean;
}

export interface TurnFileChangeSummary {
  id: string;
  anchorEntryId: string;
  source?: "delegated";
  detached?: boolean;
  expiresAt: number;
  files: TurnFileChange[];
}

export interface TurnFileChangeDetail { path: string; diff: string }

export interface TurnFileChangesApi {
  list(project: string, sessionId: string): Promise<TurnFileChangeSummary[]>;
  details(project: string, sessionId: string, id: string): Promise<TurnFileChangeDetail[]>;
  apply(project: string, sessionId: string, id: string, action: "undo" | "redo"): Promise<void>;
  onChange(listener: (project: string, sessionId: string, filePaths?: string[]) => void): () => void;
  onError(listener: (project: string, sessionId: string) => void): () => void;
}
