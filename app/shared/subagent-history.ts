import { chatDocumentAccept, uploadExtension } from "./chat-upload-types";
import { imageExtensions, textExtensions } from "./mintbot-attachments";

export interface SubagentUpload { name: string; data: Uint8Array }
export const childImageAccept = imageExtensions.map(ext => `.${ext}`).join(",");
export const childDocumentAccept = [...new Set([...chatDocumentAccept.split(","), ...textExtensions.map(ext=>`.${ext}`), ".pptx"])]
  .filter(ext => ![".env", ".xls"].includes(ext)).join(",");
export function subagentAttachmentKind(name: string) {
  const ext = uploadExtension(name);
  if (imageExtensions.includes(ext)) return "image";
  if (childDocumentAccept.split(",").includes(`.${ext}`)) return "doc";
}

/** A persisted Pi child session, scoped to its parent. Never a filesystem path. */
export interface SubagentRecord {
  id: string;
  title: string;
  updatedAt: number;
  running: boolean;
  archived?: boolean;
  followUps?: import("./chat-message-queue").ChatQueueItem[];
  delegationId?: string;
  index?: number;
}
