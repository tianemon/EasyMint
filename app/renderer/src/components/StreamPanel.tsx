import type { ToolPresentation } from "@shared/tool-presentation";
import type { InlineImage } from "@shared/inline-images";
/** 流式条目类型 — 仅类型导出。
 *  StreamPanel 组件 / normalizeEvent / StreamEntryView 等 v2 展示层已废弃删除
 *  （Pi 迁移后无渲染处，ChatPanel 仅使用 StreamEntry 类型）。 */

import type { NestedToolCalls } from "@shared/nested-calls";

export interface TextEntry {
  pageOrigin?: import("@shared/reply-parts").PagePlacement;
  kind: "text";
  phase?: import("@shared/response-phase").ResponsePhase;
  text: string;
  timestamp: number;
  source?: string;
}

interface ToolUseEntry {
  kind: "tool_use";
  id?: string;
  name: string;
  input: unknown;
  timestamp: number;
  collapsed: boolean;
  nestedCalls?: NestedToolCalls;
  durationMs?: number;
  imagePath?: string;
  source?: string;
}

interface ToolResultEntry {
  kind: "tool_result";
  presentation?: ToolPresentation;
  toolUseId: string;
  /** 工具名(独立结果块标签用;edit → "编辑") */
  name?: string;
  content: string;
  isError: boolean;
  nestedCalls?: NestedToolCalls;
  durationMs?: number;
  imagePath?: string;
  imagePaths?: string[];
  images?: InlineImage[];
  imageCount?: number;
  timestamp: number;
  source?: string;
}

/** Presentation-only copy of encoded images attached to the triggering user message. */
interface ImageInputEntry {
  kind: "image_input";
  images: InlineImage[];
  timestamp: number;
}

interface SystemEntry {
  kind: "system";
  message: string;
  timestamp: number;
  source?: string;
}

interface ErrorEntry {
  kind: "error";
  data: string;
  timestamp: number;
  source?: string;
}

interface ExitEntry {
  kind: "exit";
  code: number;
  timestamp: number;
  source?: string;
}

interface UserMessageEntry {
  kind: "user_message";
  text: string;
  timestamp: number;
  source?: string;
}

interface ThinkingEntry {
  kind: "thinking";
  text: string;
  timestamp: number;
  source?: string;
}

/** 工具执行中的增量输出(bash 实时输出):按 toolUseId 关联到工具块,text 为累积全文 */
interface ToolOutputEntry {
  kind: "tool_output";
  toolUseId?: string;
  text: string;
  timestamp: number;
  source?: string;
}

export type StreamEntry =
  | TextEntry
  | ThinkingEntry
  | ToolUseEntry
  | ToolResultEntry
  | ImageInputEntry
  | ToolOutputEntry
  | SystemEntry
  | ErrorEntry
  | ExitEntry
  | UserMessageEntry;
