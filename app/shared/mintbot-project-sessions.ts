import type { MintBotTaskState } from "./mintbot";

/** Addresses and receipts of the ordinary-session device API. Paths and window handles stay on the device. */
interface ProjectSessionOperation {
  projectId: string;
  requestId: string;
  operationId: string;
  /** Optional prior device-owned workspace identity for a task continuation. */
  workspaceId?: string;
}

export interface ProjectSessionCreated {
  projectId: string;
  sessionId: string;
  title: string;
}

export interface ProjectSessionSendReceipt {
  taskId: string;
  projectId: string;
  sessionId: string;
  execution: number;
  state: MintBotTaskState;
  title: string;
}

export interface MintBotProjectSessions {
  create(input: ProjectSessionOperation & { title: string }, signal: AbortSignal): Promise<ProjectSessionCreated>;
  send(input: ProjectSessionOperation & { sessionId: string; instruction: string; mode?: "steer" | "followUp"; title?: string; finalOnly?: boolean; muted?: boolean;
    continuation?: { taskId:string; runId:string } },
    signal: AbortSignal): Promise<ProjectSessionSendReceipt>;
  follow?(input: ProjectSessionOperation & { sessionId:string; instruction:string }, signal:AbortSignal): Promise<ProjectSessionSendReceipt>;
}
