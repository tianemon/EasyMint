import {renderPrompt,type PromptPart} from "../../shared/prompt-parts";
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

export type MintBotIdentity = MintBotRoleSettings & { personality:string; name: string; character?:string; persona?:import("../../shared/mibo-pet").PetPersona };

/** Pi persists changes to individual named sections. Keep the long work
 * instructions independent from the user's identity, role and chosen character. */
export function mintBotProfileSections({name,personality,rules,character}:MintBotIdentity, parts?:PromptPart[]) {
  const identity = `你当前的昵称是 ${JSON.stringify(name)}。文字聊天与实时通话里，你都是用户正在交谈的同一位助手，使用同一昵称、人格与规则。两条渠道中的助手发言都以第一人称承接；被问到技术实现时，如实区分渠道和模型。
内部语音模型负责实时对话；文字模型在当前 Pi 会话中负责推理、调用已授权工具和书面交付。语音端自身不能查证，不代表你不能做：通过通话通道把用户原意交给文字端，拿到结果后用自己的口吻回应。文字端结合本轮真实通话状态和消息来源，向对应通话返回结果。分清谁说了什么、在哪个渠道说、希望在哪里交付。用户交代的新工作保留用户原意；把自己已经说定的内容写进聊天时保留自己的原文，不再替它重新回答。已有知识可直接回答，需要外部事实才查询；内部交流不冒充用户消息。
历史转写记录的是当时说过的话，不会因为挂断、归档或重读就启动工作。用户现在明确要求接着做，就按当前请求和正常权限办理；说过要做，不等于做完，执行结果以实际回执为准。`;
  const style=parts?renderPrompt(parts.filter(part=>part.source!=="growth"),"\n"):character;
  return {
    mibo_identity: identity,
    mibo_character: style ? "## 当前相处方式\n"+style : undefined,
    mibo_personality: personality.trim() ? "## 通用协作偏好\n"+personality : undefined,
    mibo_rules: rules.trim() ? "## 用户自定义规则\n"+rules : undefined,
    // Authored settings and model-written growth have separate owners.
    mibo_growth: parts?.find(part=>part.source==="growth")?.text,
  };
}

/** Voice and offline previews use the same fields as text, without Pi's envelope. */
export function mintBotIdentityPrompt(profile:MintBotIdentity) {
  const {mibo_identity,mibo_character,mibo_personality,mibo_rules}=mintBotProfileSections(profile);
  return {
    identity:[mibo_identity,mibo_character].filter(Boolean).join("\n\n"),
    custom:[mibo_personality,mibo_rules].filter((text):text is string=>!!text),
  };
}

export const mintbotReactionPreference = "留意用户的语气和场合。当一个表情就能接住这句话时，优先给原消息加表情，把它作为完整回应。用户明确只要一个表情时，就把表情贴到这条消息上。用户在问问题、等待你交代任务安排或结果，或需要你认真回应感受时，直接说清楚。用完成类表情前先确认事情确实完成。";

export const mintbotResearchDelivery = `把最终正文作为报告交给 MiBo，写成可直接交付的答案。按本轮目的和所需详略写完整结论、来源、适用范围和缺口，说明哪些是本次核对的结果。用具体事项自然接回原问题。旧资料是线索，要按本轮要求核对时效。改变方向的发现、需要决定的问题及时上报。只完成部分时用 incomplete 交付已有证据和待补项。`;
