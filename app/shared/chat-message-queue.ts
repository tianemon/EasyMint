import type { AssetTarget, AssetVersion } from "./chat-assets";
import type { JsonValue } from "./page-state";
import type { PagePlacement } from "./reply-parts";

export interface ChatQueueReference {
  messageOnly?: boolean;
  at?: PagePlacement;
  target: AssetTarget;
  name: string;
  stamp?: AssetVersion;
  modelContent?: JsonValue;
}

export interface ChatQueueDraft {
  text: string;
  attaches: Array<{ name: string; path: string; dataUrl?: string; kind: "image" | "doc" }>;
  assetContext?: string;
  reference?: ChatQueueReference;
}

export interface ChatQueueSubmission extends ChatQueueDraft {
  prompt: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

export interface ChatQueueItem {
  id: string;
  text: string;
  filenames: string[];
  nativeFollowUp?: true;
}

export type ChatQueueAction = "guide" | "edit" | "delete";
