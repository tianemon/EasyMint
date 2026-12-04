import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../shared/thinking-levels";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";

export const PROMPT_OPTIMIZATION_INSTRUCTIONS = `用户可能刚开始使用 AI，会用口语、零散信息或省略的方式表达需求。请按以下步骤优化给出的提示词，让模型清楚理解用户想要什么，并尽量带齐完成任务所需的相关背景。

1. 拆解需求。找出原文中的目标、对象、使用场景、已有材料、尝试过的做法、限制和期望结果。
2. 理解需求。理清这些信息与当前任务的关系。把能从原文确定的指代、顺序和条件写清楚，保留事实、猜测、示例和明确要求之间的区别。
3. 分析意图。判断用户希望模型给出解释、判断、方案、草稿，还是实际执行。保留用户授权的范围。关键对象或条件无法确定，而且会影响结果时，写清楚需要确认哪一项。
4. 优化提示词。先写清用户要的结果，再组织相关背景、限制和交付要求。有先后依赖的工作写成明确的步骤，具体方法按用户授权留给执行模型决定。简单清楚的原文只做必要润色。最后对照原文，补回有用的遗漏，确保每项要求都有原文依据。

只输出优化后的提示词正文，沿用用户的语言和术语。`;

export async function completePromptOptimization(
  runtime: Pick<ModelRuntime, "completeSimple">,
  model: Model<Api>,
  prompt: string,
  thinkingLevel: ThinkingLevelValue,
  signal: AbortSignal,
): Promise<string> {
  const level = resolveThinkingLevel(thinkingLevel, supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue;
  signal.throwIfAborted();
  const reply = await runtime.completeSimple(model, {
    systemPrompt: PROMPT_OPTIMIZATION_INSTRUCTIONS,
    messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
  }, { signal, reasoning: level === "off" ? undefined : level });
  signal.throwIfAborted();
  if (reply.stopReason !== "stop") throw new Error(reply.errorMessage || "Prompt optimization did not finish.");
  const result = reply.content.filter(block => block.type === "text").map(block => block.text).join("").trim();
  if (!result) throw new Error("Prompt optimization returned no text.");
  return result;
}
