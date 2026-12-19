import type { MiBoGroupFeedback } from "./mibo-connections";

export const groupReferenceLimits = { bytes: 128 * 1024, files: 12, name: 128 } as const;
export const referenceExtensions = [".txt", ".md", ".markdown", ".csv"] as const;

export function validGroupReference(name: string, text: string) {
  return name.length <= groupReferenceLimits.name && !!name.trim() && name === name.trim()
    && !/^[.]|[\\/:\p{Cc}\p{Cf}\p{Cs}]/u.test(name)
    && referenceExtensions.some(ext => name.toLowerCase().endsWith(ext))
    && !!text.trim() && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Cs}]/u.test(text)
    && new TextEncoder().encode(text).length <= groupReferenceLimits.bytes;
}

export interface GroupResourceTarget {
  instanceId: string;
  id: string;
  revision: number;
  groupId: string;
}

export type GroupResourceAction =
  | { action: "list" }
  | { action: "upload"; name: string; text: string }
  | { action: "delete-reference" | "delete-feedback"; itemId: string; confirmed: true };

export interface GroupReference {
  id: string;
  name: string;
  bytes: number;
}

export interface GroupResources extends GroupResourceTarget {
  references: GroupReference[];
  feedback: MiBoGroupFeedback[];
}
