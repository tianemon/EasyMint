export type WorkspaceAction = { type: "list" | "add" } | { type: "remove"; id: string };
export interface WorkspaceFolder { id: string; path: string; available: boolean }
export type WorkspaceResult = { folders: WorkspaceFolder[] } | { error: "workspace.invalid" | "workspace.busy" | "workspace.failed" };
