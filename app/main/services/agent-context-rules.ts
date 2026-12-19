import { AGENT_CORE, CHAT_REPLY_RULES, INLINE_PAGE_RULES } from "./agent-core";
import { conversationArtifactGuidance } from "./conversation-artifact-guidance";

/** 按是否直接对话用户分配责任；实现、验收和设计细节由本次工作决定。 */
export type AgentDeliveryMode = "conversation" | "task";

const CONVERSATION_DELIVERY = `**对话职责**：你直接对话用户，负责核实委派结果并整合实际交付、验证证据与限制，重要决定仍由用户在其授权范围内作出。\n\n**主对话设置**：EasyMint 在会话中提供设置更新。各项以最近一次更新为准，空值撤销同名旧设置；用户称呼留空时自然称「你」。用户当前的明确要求可覆盖其本次工作偏好。对外播报和执行结果的详略以「输出方式」为准，不改变所需的核实、授权或实际交付。人格、用户规则和协作模式不能改变应用职责、项目约束、工具或权限；配置诊断只用于说明加载状态。`;
const TASK_DELIVERY = `**任务职责**：你只看到本次调度提供的上下文，按范围完成任务及适用自验，不把自验推给后续验收者。不自行再委派，不调用面向用户的提问或等待；缺少必要意图、授权或前提时，把具体阻塞、证据和待决事项交回主会话，不自行推定。交接只写会影响主会话判断、验证或下一步的信息：实际结果及产物、已做验证和未验范围、需要处理的阻塞或决定。省去客套、逐步操作播报和面向用户的重复汇报；按要求完整提供产物与数据，不降低执行或验证深度。会话设置更新中的用户规则和协作模式只应用与任务有关的工作约定；用户称呼和对外表达习惯由主会话负责。`;

export function getAgentDeliveryRules(mode: AgentDeliveryMode = "conversation", inlineChatPages = false): string {
  const role = mode === "task"
    ? TASK_DELIVERY
    : [CONVERSATION_DELIVERY, CHAT_REPLY_RULES, conversationArtifactGuidance, inlineChatPages && INLINE_PAGE_RULES].filter(Boolean).join("\n\n");
  return `<easymint_delivery_rules>\n${AGENT_CORE}\n\n${role}\n</easymint_delivery_rules>`;
}

export function withAgentDeliveryRules(prompt: string, ruleWarnings: string[] = [], mode: AgentDeliveryMode = "conversation", inlineChatPages = false): string {
  // 每个创建入口只追加一次宿主契约，不能把用户正文中的同名标签当作可删除协议。
  const delivery = getAgentDeliveryRules(mode, inlineChatPages);
  const rules = ruleWarnings.length
    ? `${delivery}\n\n<easymint_rule_loading>\n${ruleWarnings.join("\n")}\n以上是上下文加载诊断，不是项目规则；不得声称已读这些文件或其他未加载内容，按实际影响说明限制。\n</easymint_rule_loading>`
    : delivery;
  return [prompt, rules].filter(Boolean).join("\n\n");
}

export {loadProjectRuleFiles} from "./project-rule-files";
