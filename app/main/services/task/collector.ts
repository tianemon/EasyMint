/**
 * 结果收集器 — 治「逐词递增重复 / 空结果」的核心
 *
 * Pi 的 message_update 每帧携带累积全文快照 → 按消息 id 替换（不 push 拼接），
 * 与渲染层 replaceAiEntriesById 同一哲学；agent_end 的最终消息覆盖兜底。
 * 多 turn（工具循环后最终回复）的每条消息独立收集，最终 join = 每 turn 一条完整文本。
 */

import type { AgentSessionEvent } from "../pi-sdk";
import { assembleYieldResult, arrayValuedLabels } from "./yield-assembly";
import type { StructuredSubagentOutput, YieldItem } from "./types";

interface AssistantMessageLike {
  id?: string;
  role?: string;
  content?: Array<{ type?: string; text?: string; thinking?: string }>;
}

/**
 * 提取 assistant 消息的文本内容（content 块的 text 拼接）
 *
 * 导出给 executor 复用作终态判定——「有没有终局文本」必须与「收集到什么文本」同一个口径，
 * 否则两处定义漂移会出现「判定说没文本、结果里却截到了文本」的自相矛盾。
 */
export function extractAssistantText(
  msg: { content?: Array<{ type?: string; text?: string }> },
): string {
  if (!Array.isArray(msg.content)) return "";
  const parts: string[] = [];
  for (const b of msg.content) {
    if (b.type === "text" && b.text) parts.push(b.text);
  }
  return parts.join("\n");
}

function isAssistant(msg: unknown): msg is AssistantMessageLike {
  if (!msg || typeof msg !== "object") return false;
  return (msg as { role?: string }).role === "assistant";
}

export class ResultCollector {
  private readonly settledRuns: string[] = [];
  private readonly messages = new Map<string, string>();
  private nextPosition = 0;
  private finalTexts: string[] | undefined;

  onEvent(event: AgentSessionEvent): void {
    if (event.type === "agent_start") {
      // One SDK prompt may start another low-level run (retry or queued input).
      // Its agent_end covers only that new run, not the entire delegation.
      for (const text of this.finalTexts ?? this.messages.values()) if (text) this.settledRuns.push(text);
      this.finalTexts = undefined;
      this.messages.clear();
      this.nextPosition = 0;
      return;
    }
    if ((event.type === "message_update" || event.type === "message_end") && isAssistant(event.message)) {
      this.finalTexts = undefined;
      const id = event.message.id ?? `position:${this.nextPosition}`;
      const text = extractAssistantText(event.message);
      if (text) this.messages.set(id, text);
      if (event.type === "message_end") this.nextPosition++;
      return;
    }
    if (event.type === "agent_end" && Array.isArray(event.messages) && event.messages.some(isAssistant)) {
      // Pi exposes ordered final turn messages, many without ids. Replacing each
      // under one fallback "last" key lost all intermediate assistant replies.
      this.finalTexts = event.messages.flatMap(msg => isAssistant(msg) ? [extractAssistantText(msg)] : []);
    }
  }

  /** 全部消息文本（每条消息一条完整文本，无重复） */
  getText(): string {
    return [...this.settledRuns, ...(this.finalTexts ?? this.messages.values())].filter(Boolean).join("\n\n");
  }

  /** 结构化输出组装（yield 工具收集项 → schema 化 payload） */
  buildStructuredOutput(
    yieldItems: YieldItem[],
    outputSchema?: unknown,
  ): StructuredSubagentOutput | undefined {
    if (!outputSchema || yieldItems.length === 0) return undefined;
    const assembled = assembleYieldResult(yieldItems, this.getText(), arrayValuedLabels(outputSchema));
    if (!assembled) return undefined;
    return {
      status: "valid",
      data: assembled.data,
      error: assembled.missingData ? "部分 yield 缺少 data" : undefined,
    };
  }
}
