import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_MINTBOT_NAME, DEFAULT_MINTBOT_STYLE, DEFAULT_MINTBOT_THINKING, type MintBotProfile, type MintBotRoleSettings } from "../../shared/mintbot";
import { getResourcesDir } from "../utils/paths";

let workPrompt: string | undefined;

export const mintbot = {
  id: "mintbot",
  defaults: { name: DEFAULT_MINTBOT_NAME, style: DEFAULT_MINTBOT_STYLE, chatThinking: DEFAULT_MINTBOT_THINKING } satisfies MintBotProfile,
  get systemPrompt(): string {
    if (workPrompt === undefined) {
      const file = path.join(getResourcesDir(), "prompts", "mibo-main.md");
      const text = readFileSync(file, "utf8").trim();
      if (!text) throw new Error(`助手工作提示词为空：${file}`);
      workPrompt = text;
    }
    return workPrompt;
  },
} as const;

export function mintBotReplyPrompt(name: string, { personality, rules }: MintBotRoleSettings, turnInstructions?: string): string {
  const sections = [
    `你当前的昵称是 ${JSON.stringify(name)}。自我介绍时使用这个昵称。`,
    mintbot.systemPrompt,
  ];
  if (turnInstructions) sections.push(turnInstructions);
  if (personality.trim()) sections.push("## 用户自定义人格\n" + personality);
  if (rules.trim()) sections.push("## 用户自定义规则\n" + rules);
  return sections.join("\n\n");
}

export const mintbotReactionPreference = "留意用户的语气和场合。当一个表情就能接住这句话时，优先给原消息加表情，把它作为完整回应。用户明确只要一个表情时，就把表情贴到这条消息上。用户在问问题、等待你交代任务安排或结果，或需要你认真回应感受时，直接说清楚。用完成类表情前先确认事情确实完成。";

export const mintbotResearchDelivery = `把最终正文作为报告交给 MiBo，写成可直接交付的答案。按本轮目的和所需详略写完整结论、来源、适用范围和缺口，说明哪些是本次核对的结果。用具体事项自然接回原问题。旧资料是线索，要按本轮要求核对时效。改变方向的发现、需要决定的问题及时上报。只完成部分时用 incomplete 交付已有证据和待补项。`;
