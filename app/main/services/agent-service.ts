import {projectTurnDisplay} from "./project-plugins/session";
import { nativeRegistry,workspaceModules } from "./project-plugins/native";
import { pageToolText } from "./tool-text-page";
import { beginReplyFileWrites, rememberReplyPublication, toolAssetSource } from "./reply-file-writes";
import { applyTurnFileChanges, beginTurnFileChanges, listTurnFileChanges, type TurnFileChangeRun } from "./turn-file-changes";
import { captureReplyPages } from "./reply-pages";
import { visualMarker } from "../../shared/reply-parts";
import { publishAsset } from "./chat-asset-store";
import os from "node:os";
import { AUTO_MODEL_ID } from "../../shared/native-ai";
import { imageToolsAvailable } from "../../shared/native-ai";
import { createImageCatalogTool, createImageGenerationTool } from "./tools/image-generation-tool";
/**
 * Agent Service — Pi SDK 驱动
 *
 * 步骤三重写：Claude SDK 的 query/channel/for-await 全部替换为 Pi 的
 * createAgentSession + session.prompt + session.subscribe。
 *
 * 对外接口（IPC handlers 调用）完全不变。
 */

import path from "node:path";
import fs from "node:fs";
import { BrowserWindow } from "electron";
import { resolveHome, emHome } from "../utils/paths";
import { broadcast, broadcastEvent } from "./ipc-broadcast";
import { appEventBus } from "./app-event-bus";
import type { RemoteSessionRunning } from "../../shared/remote-protocol";
import { Store } from "./store";
import {creationSessionReady,finishCreationOwnership,releaseCreationOwnership} from "./project-service";
import { canRewindDetachedUser, isStaleSdkBusyRefusal } from "./rewind-policy";
import { waitForAbortSettlement, settleSessionIdle } from "./abort-settlement";
import { getConversationConfig, conversationPromptBlocks } from "./system-prompt-manager";
import { UI_DESIGN_MODE_ID, type OutputMode } from "../../shared/collaboration";
import { getActiveModel } from "./pi-init";
import { getNativeConfig } from "./native-config";
import {resolveMintBotModel} from "./mintbot-model";
import { createPiSession, resumePiSession, listPiSessions, getPiSessionDir, disposePiSession } from "./pi-session";
import { createWithPermissionGate, withSessionCreationLock } from "./session-permission-gate";
import { waitForSessionPermissionTransition } from "./session-permission-transition";
import { createTaskTool, type DelegationChild } from "./task/tool";
import { ensureDesignerTemplates } from "./designer-seed";
import { isSessionOpenElsewhere } from "./session-visibility";
import { sumUsage, type UsageEntry } from "./usage-totals";
import { createSkillTool, createManageSkillTool } from "./tools/skill-tool";
import { createMemoryTool } from "./tools/memory-tool";
import type { MemoryUserAnswer } from "./memory/source";
import {discoverSessions} from "./memory/tool-sessions";
import { createOtherSessionsTool } from "./tools/other-sessions-tool";
import { MemoryService, type MemorySessionContext } from "./memory/service";
import type { ScheduledTasks } from "./schedule/service";
import { createImportantUpdateTool, createScheduleTool } from "./schedule/tool";
import { ConversationBusyError } from "./schedule/conversation";
import { cancellable } from "./form-assist-service";
import { estimateMemoryTokens } from "./memory/context";
import { registerSessionIdMapping, abortDelegations, abortTask, getRunningSummary, getRunningDelegations, getOwnedSessionIds, resolveParentSessionId, hasRunningProjectDelegations } from "./task/registry";
import type { TaskStatus } from "./task/types";
import { formatShellResult, formatHumanAction } from "./background-shell/tool";
import type { HumanAction } from "./background-shell/human-action";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { systemMessage, SYSTEM_MESSAGE_LABELS, compactionCardFields, type SystemMessageKind, type SystemMessagePayload } from "../../shared/prompts";
import { classifyApiError, normalizeApiError } from "../../shared/api-errors";
import { contentWithoutImages, contextImageEntries, type ContextImageEntry } from "../../shared/image-context";
import { inlineImages } from "../../shared/inline-images";
import { rollbackImageContextBranch } from "./image-context-rollback";
import { closeMcpContexts } from "./mcp-runtime";
import { revokeWindowsExecutionOwners } from "./sandbox/windows-execution-manager";
import { stopOwnedWindowsCommands } from "./sandbox/windows-command";
import { getWindowsSessionPrewarm, hasWindowsSessionPrewarm, stopWindowsSessionPrewarm } from "./sandbox/windows-session-prewarm";
import { permissionService } from "./permission/agent-permission-service";
import type { CanUseToolOptions, PermissionResult } from "./permission/agent-permission-service";
import {
  bridgeSessionEvents, eventWithoutImageData,
  createMessageEntryTracker, createProjectRunEventBridge,
  type PiChatEvent,
} from "./event-bridge";
import { createGenerationRateTracker } from "./generation-rate";
import type { AgentSession, AgentSessionEvent, SessionManager, ToolDefinition } from "./pi-sdk";
import { getDefineToolFn, getSessionManagerClass } from "./pi-sdk";
import { readCache, writeCache, deleteCache } from "./session-cache";
import { readSessionImageStats, type SessionImageStatsCache } from "./session-image-stats";
import type { Model } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { renameSession, hasCustomTitle, readTitles } from "./session-service";
import { findProjectSessionDraft, removeProjectSessionDraft } from "./project-session-drafts";
import { buildProjectEnvSection, PERMISSION_RULES_PROMPT } from "./prompt-sections";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../shared/thinking-levels";
import { completePromptOptimization } from "./prompt-optimization";
import { ChatMessageQueue, type QueuedChatMessage } from "./chat-message-queue";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueSubmission } from "../../shared/chat-message-queue";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { projectSubagentDirectories } from "./session-log-paths";

// ── 类型 ────────────────────────────────────────────

// 思考等级判定见 app/shared/thinking-levels.ts（主进程与渲染层共用）

/** 权限回调签名（与 permissionService.createCanUseTool 返回一致） */
type CanUseToolFn = (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions) => Promise<PermissionResult>;

/** 系统消息 kind → 首条会话标题(SDK 列表优先读 session_info.name,custom 首条时兜底) */
const SYSTEM_KIND_TITLES: Record<string, string> = {
  "project-created": "项目初始化",
  flow: "流程指令",
  summary: "上下文摘要",
  delegation: "SubAgent",
  shell: "后台命令",
  learn: "经验沉淀",
};

/** 停止最多等待 SDK 与本轮 prompt 完成；超时后不触碰仍可能在写入的会话树。 */
const ABORT_SETTLEMENT_TIMEOUT_MS = 8_000;

interface ActiveRun {
  runId: string;
  projectPath: string;
  session: AgentSession | null;
  abortController: AbortController;
  completion?: Promise<void>;
  abortDone?: Promise<void>;
}

type ImageMutationResult =
  | { ok: true; removedBytes: number; removedImages: number }
  | { ok: false; error: string; reloadRequired?: boolean };

type TurnControl = { owns(): boolean; live(): boolean; stop(): Promise<{ stopTimedOut?: boolean }> };
export type SessionTurnAttachment = (session: AgentSession, control: TurnControl) => (aborted: boolean) => void;

interface ActiveChat {
  waitingForUser?: boolean;
  chatId: string;
  /** 对外 sessionId（Pi 真实 ID；前端迁移/权限/统计都用它） */
  sessionId: string;
  /** 新建会话时的 EM 临时 ID（子代理工具绑定此 ID，findActiveChat 双键匹配） */
  tempSessionId?: string;
  session: AgentSession | null;
  abortController: AbortController;
  projectPath: string;
  currentModel?: string;
  /** 输出期间切换供应商，保留下一轮的目标，即使中途又切回原供应商。 */
  pendingModel?: { provider: string; id: string };
  /** 本轮提示发出前的分支 leaf id——用户打断且本轮无产出时用它把分支退回（撤回这条消息，见 abort） */
  leafBeforePrompt?: string | null;
  /** 本轮 prompt 的完整生命周期；停止须等预处理和落盘结束，才能判定是否撤回用户消息。 */
  promptDone?: Promise<void>;
  /** 本会话用户选择的思考等级（切模型后由 SDK 按模型能力推导默认值，需用它恢复用户意图） */
  thinkingLevel?: string;
  /** 本会话使用的供应商（查「按模型思考等级」用；缺省时按模型名全局匹配） */
  provider?: string;
  agentType?: "mint" | "designer";
  systemTitle?: string;
  assistantUuid: string;
  eventBuffer: PiChatEvent[];
  /** 按需激活的历史操作会话（压缩/撤回/移出上下文；无工具/系统提示）——发消息时需重建 */
  minimal?: boolean;
  /** The next user turn rebuilds a session when its available tools change. */
  rebuildToolsOnNextMessage?: boolean;
  /** Disposes an idle runtime with stale extensions without stopping or clearing its chat. */
  permissionRetirement?: Promise<void>;
  /** 本会话压缩次数（用于日志统计） */
  compactCount: number;
  manualCompactPending?: boolean;
  compactionNotifications?: {
    items: Array<{ text: string; kind: SystemMessageKind; children?: DelegationChild[] }>;
    wake: boolean;
    stopped: boolean;
  };
  manualCompactionDone?: Promise<void>;
  /** 本次激活后的首个 API usage 已记录（只记数量，不记录提示词和参数内容）。 */
  firstUsageLogged?: boolean;
}

/** 运行中委派快照项（agent:delegations IPC 返回，渲染层播种刷新后消失的委派卡片） */
interface RunningDelegationSnapshotItem {
  delegationId: string;
  /** join activeChats 反查的 chatId（委派事件按 chatId 过滤，播种后凭它绑定门卫恢复事件流） */
  chatId?: string;
  startedAt: number;
  tasks: Array<{
    index: number;
    agent: string;
    task: string;
    title?: string;
    description?: string;
    prompt?: string;
    status: TaskStatus;
    sessionFile?: string;
  }>;
}

/** 记录各 session 的 agent 类型 */
const sessionAgentTypes = new Map<string, string>();
const SESSION_TYPES_PATH = path.join(emHome(), "session-types.json");

function loadSessionTypes(): Map<string, string> {
  try {
    if (fs.existsSync(SESSION_TYPES_PATH)) {
      const data = JSON.parse(fs.readFileSync(SESSION_TYPES_PATH, "utf-8"));
      const map = new Map<string, string>();
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === "string") map.set(k, v);
      }
      return map;
    }
  } catch (e) { console.warn("[agent] 读取 session-types.json 失败:", (e as Error).message); }
  return new Map();
}

function saveSessionTypes(map: Map<string, string>): void {
  try {
    const dir = path.dirname(SESSION_TYPES_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(SESSION_TYPES_PATH, JSON.stringify(Object.fromEntries(map), null, 2));
  } catch (e) { console.warn("[agent] 保存 session-types.json 失败:", (e as Error).message); }
}

// 初始化时加载已有记录
const loaded = loadSessionTypes();
for (const [k, v] of loaded) sessionAgentTypes.set(k, v);

export function getDesignSessionIds(): string[] {
  const ids: string[] = [];
  for (const [id, type] of sessionAgentTypes) {
    if (type === "designer") ids.push(id);
  }
  return ids;
}

/** 删除项目时清除其会话的 agent 类型记录（内存 + 磁盘） */
export function removeSessionTypes(sids: string[]): void {
  let changed = false;
  for (const sid of sids) {
    if (sessionAgentTypes.delete(sid)) changed = true;
  }
  if (changed) saveSessionTypes(sessionAgentTypes);
}

// ── 上下文压缩 ──────────────────────────────────────

// ── AgentService ────────────────────────────────────

export async function createStopAgentTool(sessionId: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "stop_agent",
    label: "停止子 Agent",
    description: "请求停止本会话的后台委派。传 delegation_id 停止该批，另传从 0 开始的 index 只停止其中一个任务。省略两个定位参数会停止本会话全部运行中的委派。返回发出的停止请求，已发生的操作不会撤销。",
    parameters: {
      type: "object" as const,
      additionalProperties: false,
      properties: {
        delegation_id: { type: "string", minLength: 1, description: "委派 ID 或唯一前缀" },
        index: { type: "integer", minimum: 0, description: "批内任务序号，需要同时提供 delegation_id" },
        reason: { type: "string" as const, description: "可选:停止原因(便于记录)" },
      },
    },
    async execute(_tid: string, params: Record<string, unknown>) {
      const { abortDelegations, abortTask, getRunningDelegations } = await import("./task/registry");
      const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });
      const reason = params.reason ? "(" + String(params.reason) + ")" : "";
      const id = params.delegation_id;
      const index = params.index;
      if (Object.keys(params).some(k => !["index", "delegation_id", "reason"].includes(k)))
        throw Error("未识别的停止参数，未停止任何委派。");
      if (id === undefined) {
        if (index !== undefined)
          throw Error("指定单个任务需要 delegation_id 和 index，未停止任何委派。");
        const count = abortDelegations(sessionId, "mint");
        return reply(count ? "已向 " + count + " 个委派发出停止请求" + reason : "当前没有运行中的子 Agent");
      }
      if (typeof id !== "string" || !id.trim()) throw Error("委派 ID 无效，未停止任何委派。");
      const matches = getRunningDelegations(sessionId).filter(r => r.delegationId.startsWith(id));
      if (!matches.length) throw Error("当前会话没有匹配的运行中委派。");
      if (matches.length !== 1) throw Error("委派 ID 前缀不唯一，请提供完整 ID。");
      const match = matches[0]!;
      if (index !== undefined) {
        if (typeof index !== "number" || !abortTask(match.delegationId, index, "mint"))
          throw Error("任务序号无效或任务已结束，未发出停止请求。");
        return reply("已向任务 " + match.delegationId + " #" + index + " 发出停止请求" + reason);
      }
      match.abort("mint");
      return reply("已向委派 " + match.delegationId + " 发出停止请求" + reason);
    },
  });
}

async function createListAgentsTool(sessionId: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "list_agents",
    label: "查看子 Agent",
    description: "列出当前会话运行中的委派，返回委派 ID、耗时及各任务的序号、状态、简述和工具进度。任务序号从 0 开始。",
    parameters: { type: "object" as const, properties: {} },
    async execute() {
      const { getRunningDelegations } = await import("./task/registry");
      const running = getRunningDelegations(sessionId);
      if (running.length === 0) return { content: [{ type: "text" as const, text: "当前没有运行中的子 Agent" }], details: undefined };
      const lines: string[] = [];
      for (const r of running) {
        const elapsed = Math.max(0, Math.round((Date.now() - r.startedAt) / 1000));
        lines.push(`委派 ${r.delegationId} (已运行 ${elapsed}s, 共 ${r.tasks.length} 任务):`);
        for (let i = 0; i < r.tasks.length; i++) {
          const t = r.tasks[i]!;
          const status = r.taskStatuses[i] || "pending";
          const title = t.title || t.description || t.task.slice(0, 40);
          // 运行中实时状态:当前工具 + 已调工具数(jsonl 运行中不落盘,这是唯一实时信息)
          const currentTool = r.taskCurrentTools[i];
          const toolCount = r.taskToolCounts[i] ?? 0;
          const extra = status === "running"
            ? (currentTool ? ` — 当前工具: ${currentTool}` : "") + (toolCount > 0 ? ` (已调 ${toolCount} 个工具)` : "")
            : "";
          lines.push(`  任务 ${i}: [${status}] ${title}${extra}`);
        }
      }
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: undefined };
    },
  });
}

/** Mint 查看子 Agent 执行过程工具(阶梯式):
    level=1 最新输出总结(默认,够判断就停);level=2 工具执行清单;level=3 全量思考+工具+输出(排查用) */
export async function createReadAgentLogTool(sessionId: string, projectPath: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn(true);
  return defineTool({
    name: "read_agent_log",
    label: "查看子 Agent 执行过程",
    description: "查看当前会话委派的子 Agent。level=1 最新文字，level=2 工具执行索引或用 tool_index 读某次调用，level=3 已记录的执行过程。默认完整返回，可用 offset、maxChars 指定正文范围。",
    parameters: {
      type: "object" as const,
      properties: {
        delegation_id: { type: "string" as const, description: "委派 ID(list_agents 返回)" },
        index: { type: "number" as const, description: "任务序号(list_agents 返回)" },
        level: { type: "number" as const, description: "可选:1=最新输出总结(默认) 2=工具执行清单 3=全量过程" },
        offset: { type: "integer" as const, minimum: 0, description: "起始字符偏移" },
        maxChars:{type:"integer" as const, minimum:1 },
        tool_index: { type: "number" as const, description: "可选:与 level=2 搭配,查看第 N 次工具调用的输入输出(1 起)" },
      },
      required: ["delegation_id", "index"],
    },
    async execute(_tid: string, params: Record<string, unknown>) {
      // 查委派(含完成的):read_agent_log 要能回溯已完成的过程——不能只查 running
      const { getRunningDelegations, getDelegation } = await import("./task/registry");
      const did = String(params.delegation_id || "");
      const idx = Number(params.index);
      const level = Number(params.level) || 1;
      // 先查运行中(实时),再查全部(含完成)——前缀匹配
      if (!did || !Number.isSafeInteger(idx) || idx < 0) throw new Error("委派 ID 或任务序号无效。");
      const parentId = resolveParentSessionId(sessionId);
      const running = getRunningDelegations(parentId).filter(r => r.delegationId.startsWith(did));
      const rec = getDelegation(did);
      const match = running.length === 1 ? running[0] : rec &&
        (rec.parentSessionId === parentId || rec.tempParentSessionId === sessionId) ? rec : undefined;
      const file = match?.childSessionFiles[idx];
      const msgs = file ? await (await import("./session-service")).getSubagentMessages(file, projectPath) : await (async () => {
        const { parentSubagents } = await import("./subagent-history");
        const parent = await parentSubagents(projectPath, parentId, () => {});
        const children = (await parent.list()).filter(child => child.index === idx && child.delegationId?.startsWith(did));
        const exact = children.find(child => child.delegationId === did);
        const child = exact ?? (children.length === 1 ? children[0] : undefined);
        if (!child) throw new Error("委派未落盘、不属于当前会话或 ID 前缀不唯一。");
        return parent.history(child.id);
      })();
      const page = (prefix: string, text: string) => {
        const { text: part, nextOffset, total } = pageToolText(text, Number(params.offset ?? 0), params.maxChars===undefined?undefined:Number(params.maxChars));
        return { content: [{ type: "text" as const, text: prefix + "\n" + part }], details: { nextOffset, total } };
      };
      if (msgs.length === 0) return { content: [{ type: "text" as const, text: "暂无已落盘的执行内容" }], details: undefined };

      const blocks: Array<{ type: string; text?: string; name?: string; input?: unknown; outputs?: string[]; callId?: string }> = [];
      const calls = new Map<string, (typeof blocks)[number]>();
      for (const m of msgs) {
        const msg = m.message as Record<string, unknown>;
        if (!Array.isArray(msg.content)) continue;
        for (const b of msg.content as Array<Record<string, unknown>>) {
          if (typeof b?.type !== "string") continue;
          const text = typeof b.text === "string" ? b.text : undefined;
          if (b.type === "tool_use") {
            const call = { type: "tool_use", name: typeof b.name === "string" ? b.name : undefined,
              input: b.input, outputs: [] as string[], callId: typeof b.id === "string" ? b.id : undefined };
            blocks.push(call);
            if (typeof b.id === "string") calls.set(b.id, call);
          } else if (msg.role === "toolResult") {
            const result = text ?? `[${b.type}：在子 Agent 历史中查看]`;
            const call = typeof msg.toolCallId === "string" ? calls.get(msg.toolCallId) : undefined;
            if (call) call.outputs!.push(result);
            blocks.push({ type: "tool_result_text", text: result, name: call?.name, callId: call?.callId });
          } else if (msg.role === "assistant") {
            blocks.push({ type: b.type, text: text ?? (typeof b.thinking === "string" ? b.thinking : undefined) });
          }
        }
      }
      if (level <= 1) {
        const latest = [...blocks].reverse().find(b => b.type === "text" && b.text?.trim());
        return page("最新输出:", latest?.text ?? "(暂无文本输出)");
      }
      const tools = blocks.filter(b => b.type === "tool_use");
      const input = (entry: (typeof blocks)[number]) => entry.input === undefined ? "(无参数)" : JSON.stringify(entry.input);
      const output = (entry: (typeof blocks)[number]) => entry.outputs?.length ? entry.outputs.join("\n") : "(尚无已落盘结果)";
      if (level === 2) {
        if (params.tool_index !== undefined) {
          const i = Number(params.tool_index);
          if (!Number.isSafeInteger(i) || i < 1 || i > tools.length) throw new Error("工具调用序号超出范围。");
          const t = tools[i - 1]!;
          return page(`第 ${i} 次工具调用:`, `[${t.name ?? "?"}] 输入: ${input(t)}\n输出: ${output(t)}`);
        }
        return page("工具调用索引（用 tool_index 指定要读取的调用）:",
          tools.map((t,i) => `${i + 1}. [${t.name ?? "?"}]${t.outputs?.length ? "" : "（尚无已落盘结果）"}`).join("\n") || "(暂无工具调用)");
      }
      const lines = blocks.flatMap(b => {
        if (b.type === "tool_use") return [`[工具 ${b.name ?? "?"}${b.callId ? " / " + b.callId : ""}] ${input(b)}`];
        if (b.text === undefined) return [];
        const kind = b.type === "thinking" ? "思考" : b.type === "tool_result_text" ?
          b.callId ? `工具输出 ${b.name ?? "?"} / ${b.callId}` : "未关联的工具输出" : "输出";
        return [`[${kind}] ${b.text}`];
      });
      return page("执行过程:", lines.join("\n") || "(暂无内容)");
    },
  });
}

// ── ask_user 结构化提问（Mint → 用户点选） ──────────────

/** 挂起的 ask_user 请求：工具 execute 等待用户回答（回合暂停） */
type AskSelections = Array<{ questionId: string; values: string[] }>;
interface PendingAsk {
  resolve: (text: string, answers?: MemoryUserAnswer[], selections?: AskSelections) => void;
  sessionId: string;
  questions: Array<{ id: string; question: string; options?: Array<{ value: string; label: string }> }>;
  allowCustom: boolean;
  createdAt: number;
}

const pendingAsks = new Map<string, PendingAsk>();

export function getPendingAskSnapshots(sessionId?: string): Array<{
  requestId: string;
  sessionId: string;
  questions: PendingAsk["questions"];
  allowCustom: boolean;
  createdAt: number;
}> {
  return [...pendingAsks.entries()]
    .filter(([, ask]) => !sessionId || ask.sessionId === sessionId)
    .map(([requestId, ask]) => ({
      requestId,
      sessionId: ask.sessionId,
      questions: ask.questions,
      allowCustom: ask.allowCustom,
      createdAt: ask.createdAt,
    }));
}

/** 响应 ask_user（IPC handler 调用）。answers 为 null/空 = 用户取消。
 *  返回 requestId 对应 sessionId（前端按此过滤），未找到返回 null */
export function respondAsk(requestId: string, answers: AskSelections | null): string | null {
  const pending = pendingAsks.get(requestId);
  if (!pending) return null;
  pendingAsks.delete(requestId);
  if (!answers || answers.length === 0) {
    pending.resolve("（用户取消了提问，未作答）");
  } else {
    // 格式化:每题「问题行 + 回答行」上下排列、无标题——展开区/结果简洁可读;
    // 回答把机器 value 映射回人看 label(此前只显示机器 value 且压成一行)
    const byQ = new Map(pending.questions.map((q) => [q.id, q]));
    const userAnswers:MemoryUserAnswer[]=[];
    const blocks = answers.map((a) => {
      const q = byQ.get(a.questionId);
      const qText = q?.question ?? a.questionId;
      const chosen = a.values.map((v) => {
        const opt = q?.options?.find((o) => o.value === v);
        return opt ? `${opt.label}(${v})` : v;
      }).join("、");
      userAnswers.push({question:qText,answer:chosen});
      return `${qText}\n${chosen}`;
    });
    pending.resolve(blocks.join("\n\n"),userAnswers,answers);
  }
  broadcast("agent:ask-closed", { requestId });
  return pending.sessionId;
}

/** 清理某会话的全部挂起 ask（会话关闭兜底；正常路径走 abort 信号） */
function clearPendingAsks(sessionId: string): void {
  for (const [id, p] of pendingAsks) {
    if (p.sessionId !== sessionId) continue;
    pendingAsks.delete(id);
    p.resolve("（提问已取消：会话已关闭）");
    broadcast("agent:ask-closed", { requestId: id });
  }
}

/** Mint 向用户结构化提问工具：问题 + 选项点选 + 自定义输入（支持多选与级联联动）。
 *  execute 挂起等待用户回答（run 级 signal 仅显式 abort 触发，正常回合等待安全），
 *  用户答后结果以文本返回，Mint 据此继续推进 */
export async function createAskUserTool(sessionId: string, onAnswer?: (selections: AskSelections) => void): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn();
  return defineTool({
    name: "ask_user",
    label: "向用户提问",
    // 挂起式工具（等用户回答）必须串行：SDK 默认同批工具并行，两张卡片会同时挂起，
    // 而前端一次只显示一条——后到者既看不见也无人回答，回合白等
    executionMode: "sequential",
    description:"向用户提问并等待回答，支持单选、多选、自由输入与级联问题。适用于查证后仍缺少关键意图、必要授权或用户需决定的范围、成本、体验取舍。说明推荐理由和影响。内部技术选择、工作顺序和已获准的准备与验证自行推进。跳过或取消不授予权限，保留待定部分，继续不依赖该决定的工作。",
    promptSnippet:"向用户提问并等待选择或输入",
    parameters: {
      type: "object" as const,
      properties: {
        questions: {
          type: "array" as const,
          description: "问题数组（按顺序展示；depends_on 未满足的问题隐藏，前置选择变化时动态出现）",
          items: {
            type: "object" as const,
            properties: {
              id: { type: "string" as const, description: "问题唯一标识（答案中按此返回）" },
              question: { type: "string" as const, description: "问题文本" },
              options: {
                type: "array" as const,
                description: "选项宜互斥，建议 2–4 个。省略则自由输入",
                items: {
                  type: "object" as const,
                  properties: {
                    value: { type: "string" as const, description: "答案标识，建议跨题唯一，如 mode_a。省略时使用 label，重复会追加序号" },
                    label: { type: "string" as const, description: "简短的显示文本，建议不超过 10 字" },
                    description: { type: "string" as const, description: "选项补充说明，人看（一句；可空）" },
                    recommended: { type: "boolean" as const, description: "是否推荐选项——你分析后的当前情境最优解；每题至多一个，无明显更优解时不填" },
                  },
                  required: ["label"],
                },
              },
              multi_select: { type: "boolean" as const, description: "是否多选（默认 false）——卡片会在问题后自动标注「（可多选）」，question 里不要重复写" },
              depends_on: {
                type: "object" as const,
                description: "级联条件：{前置问题id: 选项value}，前置选择匹配才显示本问题",
                additionalProperties: { type: "string" as const },
              },
            },
            required: ["id", "question"],
          },
        },
        allow_custom: { type: "boolean" as const, description: "是否允许用户直接输入自定义答案（默认 true）" },
      },
      required: ["questions"],
    },
    async execute(_tid: string, params: Record<string, unknown>, signal: AbortSignal | undefined) {
      const rawQuestions = params.questions;
      if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
        return { content: [{ type: "text" as const, text: "ask_user 参数错误：questions 必须是非空数组" }], details: undefined };
      }
      const questions = rawQuestions.map((q) => q as Record<string, unknown>);
      if (questions.some((q) => typeof q.id !== "string" || typeof q.question !== "string")) {
        return { content: [{ type: "text" as const, text: "ask_user 参数错误：每个问题必须含 id(string) 和 question(string)" }], details: undefined };
      }
      // 选项 value 自动补全:模型偶尔漏 value(schema 已放宽 required 只留 label)——
      // 缺省时用 label 做机器标识;跨题重复时追加序号保证唯一(答案按 value 返回,必须不重)
      const usedValues = new Set<string>();
      for (const q of questions) {
        const opts = q.options;
        if (!Array.isArray(opts)) continue;
        for (const opt of opts as Array<Record<string, unknown>>) {
          let v = typeof opt.value === "string" && opt.value.trim() ? opt.value.trim() : String(opt.label ?? `opt_${opts.length}`);
          const base = v;
          let i = 1;
          while (usedValues.has(v)) { v = `${base}_${++i}`; }
          usedValues.add(v);
          opt.value = v;
        }
      }
      const requestId = randomUUID();
      // 新会话时工具闭包绑定的 sessionId 是临时 UUID（buildExtraTools 时尚未创建 Pi 会话），
      // 前端 sid 已迁移为真实 ID——广播前解析为真实 ID（同委派通知机制），否则前端会话过滤不匹配
      const realSid = resolveParentSessionId(sessionId);
      const allowCustom = params.allow_custom !== false;
      // 与快照（getPendingAskSnapshots）同一个创建时间：广播与快照两条路径字段必须一致，
      // 手机端把事件体直接当 PendingAsk 用，缺该字段会拿到 undefined。
      const createdAt = Date.now();
      let userAnswers:MemoryUserAnswer[]|undefined;
      const answer = await new Promise<string>((resolve) => {
        if (signal?.aborted) { resolve("（提问已取消）"); return; }
        const onAbort = () => {
          if (!pendingAsks.has(requestId)) return;
          pendingAsks.delete(requestId);
          resolve("（提问已取消）");
          broadcast("agent:ask-closed", { requestId });
        };
        // 正常响应路径解除 abort 监听——长会话多次提问不累积监听器
        const wrappedResolve = (text: string, answers?:MemoryUserAnswer[], selections?: AskSelections) => {
          signal?.removeEventListener("abort", onAbort);
          if (selections) onAnswer?.(selections);
          userAnswers=answers;resolve(text);
        };
        pendingAsks.set(requestId, {
          sessionId: realSid,
          resolve: wrappedResolve,
          allowCustom,
          createdAt,
          questions: questions.map((q) => ({
            id: String(q.id),
            question: String(q.question),
            // 选项表:answer 格式化时把机器 value 映射回人看的 label(展开区/结果可读性)
            options: Array.isArray(q.options)
              ? (q.options as Array<Record<string, unknown>>).map((o) => ({
                  value: String(o.value ?? ""),
                  label: String(o.label ?? o.value ?? ""),
                }))
              : [],
          })),
        });
        // run 级 signal：用户打断 / killChat 时 abort → 取消挂起并通知前端关闭卡片
        signal?.addEventListener("abort", onAbort, { once: true });
        // 先登记 pending，再广播；新终端收到事件后立即拉快照也不会错过问题。
        broadcast("agent:ask-request", {
          requestId,
          sessionId: realSid,
          questions,
          allowCustom,
          createdAt,
        });
      });
      return { content: [{ type: "text" as const, text: answer }], details: userAnswers?.length ? { memoryUserEvidence: answer, memoryUserAnswers:userAnswers } : undefined };
    },
  });
}

export class AgentService {
  readonly memory: MemoryService;
  private scheduledUpdates = new Map<string, () => void>();
  private listBackgroundSessions = new Set<string>();
  private listRunningProjects = new Map<string, string>();
  private stopListRunningEvents?: () => void;
  constructor(private store: Store, private scheduledTasks?: ScheduledTasks, private memoryOwner?: "desktop" | "mibo",
    memoryUsage?: (reference: string, message: import("@earendil-works/pi-ai").AssistantMessage) => void) {
    this.memory = new MemoryService(store, {
      owner:memoryOwner,
      onUsage:memoryUsage,
      changed: settings => broadcast("memory:changed", { settings }),
      discoverSessions:projectPath=>discoverSessions(os.homedir(),projectPath),
      getBackend: async (sessionId,botModel) => {
        const id = resolveParentSessionId(sessionId);
        const config = await getNativeConfig(store);
        const selection = () => this.findActiveChat(id)?.session?.model?.id ?? readCache(id)?.model;
        const preferred = selection();
        const revision = config.modelConfigRevision();
        const routeRevision = config.modelConfigRevision(false);
        const runtime = await config.getRuntime();
        return {
          runtime, model: memoryOwner==="mibo"?await resolveMintBotModel(store,botModel):await this.getModel(store, preferred),
          isCurrent: (beforeRequest: boolean) =>
            config.modelConfigRevision(beforeRequest) === (beforeRequest ? revision : routeRevision) && selection() === preferred,
        };
      },
      // Task children may outlive their parent's active chat entry.
      busy: () => this.activePromptSessions.size > 0 || this.activeRuns.size > 0 || getRunningSummary().count > 0,
      getSession: id => { const chat = this.findActiveChat(id); return chat?.session ? { entries: chat.session.sessionManager.getEntries() } : undefined; },
    });
    if (memoryOwner === "desktop") {
      this.stopListRunningEvents = appEventBus.subscribe(({ channel }) => {
        if (channel === "agent:shell-count" || channel === "agent:delegation-count") this.syncListBackgroundRunning();
      });
    }
    void this.memory.initialize().catch(error => console.warn("[memory] 初始化未完成:", (error as Error).message));
  }
  memoryContext(id: string, projectPath?: string): MemorySessionContext {
    const sessionId = resolveParentSessionId(id), chat = this.findActiveChat(sessionId);
    if (!chat?.session) throw new Error("当前会话尚未就绪");
    const session = chat.session;
    const usage = session.getContextUsage();
    const window = usage?.contextWindow ?? session.model?.contextWindow;
    const tokens = usage?.tokens ?? estimateMemoryTokens(JSON.stringify(session.messages) + session.systemPrompt) + 2048;
    return { sessionId, projectPath: projectPath ?? chat.projectPath, entries: session.sessionManager.getEntries(),
      ...(window ? { usage: { tokens, contextWindow: window } } : {}) };
  }
  /** 输出期间被跳过重绑的会话存在 → 回合结束后补一次 refreshActiveSessionsModel */
  private _deferredRefreshNeeded = false;
  private activeRuns: Map<string, ActiveRun> = new Map();
  private activeChats: Map<string, ActiveChat> = new Map();
  private closingChats = new Map<string, Promise<void>>();
  /** 同一历史会话同时打开时只创建一个最小 SDK 实例，避免两个 SessionManager 同写一个文件。 */
  private activationPromises: Map<string, Promise<string | null>> = new Map();
  /** 会话树修改与新回合启动互斥；并发操作保守拒绝，避免两窗口同时改写同一 JSONL 分支。 */
  private mutatingSessions = new Set<string>();
  private startingSessions = new Set<string>();
  private pendingSends = new Map<Promise<void>, string>();
  private childTurns = new Map<string, { controller: AbortController; done: Promise<void>; cwd: string }>();
  private pendingDelegatedChanges = new Map<string, Set<Promise<void>>>();
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | undefined;
  /** EM 侧正在进行的回合（promptAndBridge 进行中）——steer 区分真运行 vs isStreaming 残留 */
  private activePromptSessions: Set<string> = new Set();
  private runCounter = 0;
  private chatCounter = 0;
  onWorkerComplete: ((projectPath: string) => void) | null = null;
  private streamBuffer: Map<string, Array<PiChatEvent & { eventSequence: number }>> = new Map();
  private readonly chatQueue = new ChatMessageQueue();
  /** UI projection only; Pi owns native follow-ups and is the sole dispatcher. */
  private readonly nativeFollowUps = new Map<string, QueuedChatMessage[]>();
  private readonly nativeFollowUpSubmissions = new Map<string, Promise<boolean>>();
  /** 委派完成通知积压：Mint 忙碌时记下,回合结束后以新回合发送 */

  // ── 内部辅助 ──────────────────────────────────────

  private getAgentDir(): string {
    return path.join(emHome(), "agent");
  }

  /**
   * 解析会话要用的模型对象。
   *
   * **供应商恒由全局当前供应商决定**（用户 2026-10-29 定：切供应商对全部会话生效，会话不再
   * 自己绑定供应商）；`preferredModel` 只表达「这个会话用哪个模型」。模型在当前供应商下解析
   * 不到时退回它的默认模型——绝不跨供应商回落，否则请求会静默发到另一个供应商。
   */
  private async getModel(store: Store, preferredModel?: string): Promise<Model<any> | null> {
    const providers = store.getSettings().apiProviders;
    const current = providers?.current ?? undefined;
    const currentModel = current ? providers?.configs?.[current]?.model : undefined;
    if (preferredModel) {
      const m = await this.resolveModelByName(preferredModel, current);
      if (m) return m;
      if (current && currentModel) {
        const fallback = await this.resolveModelByName(currentModel, current);
        if (fallback) {
          broadcast("pi-extension:notice", {
            type: "warning", message: `模型 ${preferredModel} 在当前供应商下不可用，这次改用 ${fallback.id}。`,
          });
          return fallback;
        }
      }
    }
    // 默认模型(无兜底降级;模型不可用时返回 null,由 SDK/上层按默认行为处理)
    const fallback = await getActiveModel(store) ?? null;
    if (preferredModel && fallback) broadcast("pi-extension:notice", {
      type: "warning", message: `模型 ${preferredModel} 不可用，这次改用 ${fallback.id}。`,
    });
    return fallback;
  }

  get desktopSchedules(){ return this.memoryOwner==="desktop"?this.scheduledTasks:undefined; }

  private chatAssetProject(projectPath: string) {
    return this.store.getProjects().find(project => path.resolve(resolveHome(project.path)) === path.resolve(resolveHome(projectPath)));
  }

  private async buildExtraTools(projectPath: string, sessionId: string, chatId?: string, opts?: { worker?: boolean }): Promise<{
    tools: ToolDefinition[];
    canUseTool: CanUseToolFn;
    inlineChatPages: boolean;
  }> {
    // 权限回调：按 sessionId 隔离白名单，由 createPiSession 统一包装所有工具（含基础 coding 工具）。
    // cwd 用于标准（半沙盒）模式的越界写判定——只允许写当前工作空间内的文件。
    const canUseTool = permissionService.createCanUseTool(
      sessionId,
      projectPath,
      // 权限缓存 key 对齐：新会话绑定的是临时 randomUUID，前端切换模式后写缓存用的是
      // 真实 SDK sid——按临时→真实映射解析后再读 session-cache，否则会话内切「完全访问」不生效
      resolveParentSessionId,
    );

    const assetProject = opts?.worker ? undefined : this.chatAssetProject(projectPath);
    const {tools:allTools,failures,load,mount}=nativeRegistry();
    const modules=workspaceModules(projectPath);
    await load("subAgent", () => createTaskTool({
      cwd: projectPath,
      agentDir: this.getAgentDir(),
      store: this.store,
      parentSessionId: sessionId,
      getParentSessionFile: () => this.findActiveChat(sessionId)?.session?.sessionFile,
      chatId,
      // 思考等级懒取：委派发生时读主会话当前生效值——这是子 Agent 等级的**唯一来源**
      // （模板与委派参数都不再能配等级，见 task/model-resolution.ts）。
      // 以会话真值 session.thinkingLevel 为准（与 broadcastThinkingLevel 同源），
      // 取不到再回落 chat 缓存——否则新建会话早期缓存为空，会读到空值
      getParentThinkingLevel: () => {
        const chat = this.findActiveChat(sessionId);
        const fromSession = (chat?.session as unknown as { thinkingLevel?: string } | null)?.thinkingLevel;
        return fromSession ?? chat?.thinkingLevel;
      },
      // 主会话模型懒取——子 Agent 模型的**唯一来源**。以会话真值 session.model 为准（含热切后的模型），
      // 取不到再回落 chat 缓存（currentModel 只在切模型路径上写，新建会话早期为空）
      getParentModel: () => {
        const chat = this.findActiveChat(sessionId);
        const m = (chat?.session as unknown as { model?: { id?: string; provider?: string } } | null)?.model;
        if (m?.id) return { model: m.id, provider: m.provider };
        if (chat?.currentModel) return { model: chat.currentModel, provider: chat.provider };
        return undefined;
      },
      getParentPermissionMode: () => readCache(resolveParentSessionId(sessionId))?.permissionMode,
      createWorkerPermission: (owner, getMode, boundCwd) => permissionService.createCanUseTool(owner, boundCwd, undefined, getMode),
      // 子 Agent 跟随主会话权限（standard/full + 绝对禁区）——委派写操作与主会话同边界
      canUseTool,
      // 委派收尾汇总 → 开回合让 Mint 自动响应总结(最后一条通知,无后续排队;
      // 委派过程的即时通知走 triggerTurn: false 路径不打断)
      onComplete: (sid, text, children) => this.injectSystemMessage(sid, text, "delegation", { triggerTurn: true, children }),
      onFileChanges: (sid, changes, anchor) => this.trackDelegatedFileChanges(sid, projectPath, changes, anchor),
      // 单任务被用户停止 → 立即注入中止通知(kind: delegation,绿色气泡 ● 行);
      // 单任务委派被停止时 triggerTurn: true——无后续通知,开回合让 Mint 回应
      onTaskAborted: (sid, text, triggerTurn, children) => this.injectSystemMessage(sid, text, "delegation", { triggerTurn, children }),
      // 单任务提前完成 → 立即注入完成通知,Mint 输出判断继续等待(对齐 cc)
      onTaskCompleted: (sid, text, children) => this.injectSystemMessage(sid, text, "delegation", { children }),
    }));
    await mount(modules.workbench);
    await load("stop_agent", () => createStopAgentTool(sessionId));
    await load("list_agents", () => createListAgentsTool(sessionId));
    await load("read_agent_log", () => createReadAgentLogTool(sessionId, projectPath));
    const ownsProject = () => !!assetProject && this.store.getProjects()
      .some(project => project.id === assetProject.id && project.path === assetProject.path);
    if (imageToolsAvailable(this.store.getSettings().nativeAi)) {
      await load("图片生成", () => createImageGenerationTool(projectPath, this.store, canUseTool, assetProject
        ? async (file, id, ctx, signal, index) => {
          const source=toolAssetSource(ctx.sessionManager, id);
          const stamp = await publishAsset(assetProject, index ? {...source,callId:id+"-"+(index+1)} : source, { path: file, referenceOnly: true }, async () => {
            signal.throwIfAborted();
            if (!ownsProject()) throw new Error("Project changed");
            const permission = await canUseTool("write", { path: file }, { signal, toolUseID: id });
            if (permission.behavior === "deny") throw new Error(permission.message);
          });
          rememberReplyPublication(ctx.sessionManager, stamp);
          broadcast("assets:changed", projectPath);
        } : undefined));
      await load("生图模型", () => createImageCatalogTool(this.store));
    }
    // 粘贴导入工具（用户明确意图驱动，恒装——见 import-tools.ts 头注释）
    await mount(modules.imports);
    // use_skill 非挂起类（读+统计），worker 也装——提示词多处「用 use_skill 加载」在 worker 同样成立；
    // 其 model 切换 hook 在 worker（无 chat）下降级为 false，无害
    await load("use_skill", () => createSkillTool(projectPath, {
      onModelSwitch: (modelName) => this.switchModelForSkill(sessionId, modelName),
    }));
    // ask_user 仅主会话装——worker（runWorker，无前端卡片）调用挂起交互工具会永久挂起（无 UI 可响应）
    if (!opts?.worker) {
      await load("easymint_handbook", async () => (await import("./mibo-handbook")).easymintHandbookTool);
      await mount(...modules.environment);
      await load("ask_user", () => createAskUserTool(sessionId));
      // 用户待办（todo_user）：输入卡片「待办」面板同源清单，worker 无 UI 不装
      await load("todo_user", async () => (await import("./tools/user-todo-tool")).createUserTodoTool(projectPath));
      const scheduledTasks = this.scheduledTasks;
      if (scheduledTasks) {
        await load("定时任务", () => createScheduleTool(scheduledTasks, () => ({
          kind: "development", sessionId: resolveParentSessionId(sessionId), cwd: projectPath,
          projectId: this.chatAssetProject(projectPath)?.id,
        })));
        await load("定时更新标记", () => createImportantUpdateTool(() => {
          const mark = this.scheduledUpdates.get(resolveParentSessionId(sessionId));
          if (!mark) throw new Error("当前回合没有需要标记的定时任务。");
          mark();
        }));
      }
    }
    // manage_skill 受开关控制（D8：AI 写入能力默认关闭，设置→插件→Skills 一键开启；
    // 更改开关后在下条消息前刷新）
    if (this.store.getSettings().manageSkillEnabled) {
      await load("manage_skill", () => createManageSkillTool(projectPath));
    }
    // Live memory settings gate the main conversation tool on execution.
    if (!opts?.worker) {
      await load("MiBo 配置", async () => {
        const { createMiBoSetupTool } = await import("./mibo-desktop");
        const { piExtensionTargetWindow } = await import("./pi-extension-ui");
        const setupTool = await createMiBoSetupTool(async (providerName, destination, signal) => {
          let choice: "copy_provider" | "new_provider" | undefined;
          const question = await createAskUserTool(sessionId, selections => {
            const value = selections.find(answer => answer.questionId === "mibo_provider")?.values[0];
            if (value === "copy_provider" || value === "new_provider") choice = value;
          });
          await question.execute(randomUUID(), { allow_custom: false, questions: [{
            id: "mibo_provider", question: "你想怎样配置 MiBo 的模型供应商？",
            options: [
              { value: "copy_provider", label: "从 EasyMint 导入", description: `将 ${providerName} 的参数和 API Key 添加到 ${destination ?? "本机 MiBo"}，不自动启用` },
              { value: "new_provider", label: "新配置", description: "在 MiBo 的模型设置中配置供应商" },
            ],
          }] }, signal, undefined, undefined as never);
          return choice;
        }, () => piExtensionTargetWindow(projectPath));
        return setupTool;
      });
      await load("记忆工具", () => createMemoryTool(this.memory, () => this.memoryContext(sessionId, projectPath)));
      await load("other_sessions", () => createOtherSessionsTool(projectPath,async target=>{const project=this.memory.project(target);if(!project)throw new Error("项目未登记");await this.memory.selectedProject(this.memoryContext(sessionId,projectPath),project.id);}));
    }

    if (failures.length) broadcast("pi-extension:notice", {
      type: "warning", message: `部分工具未加载：${failures.join("、")}。其他已加载工具仍可用。`,
    });
    return { tools: allTools, canUseTool, inlineChatPages: !!assetProject };
  }

  private buildSystemPrompt(projectPath: string): string {
    const parts: string[] = [];

    parts.push("你运行在 EasyMint 桌面应用中。当前身份由主对话配置或任务调度提供；实际工具、权限与宿主事件以运行时为准。");

    // skill 注入已收敛到 Pi 原生 <available_skills>（pi-session skillsOverride 并入四来源），
    // EM 自拼 skills 段（buildSkillsPrompt）退役——避免双重注入

    const env = buildProjectEnvSection(projectPath);
    if (env) parts.push(env);

    // 权限边界（三档 + 绝对禁区）——提前告知模型边界与「被拒后如何应对」，
    // 减少无谓的越界尝试；工具被拒时错误消息会带统一策略的规则、目标和阶段
    parts.push(PERMISSION_RULES_PROMPT);


    return parts.join("\n\n");
  }

  private onExtensionPrompt(sessionId: string, waiting: boolean, manager: object): void {
    const chat = this.findActiveChat(resolveParentSessionId(sessionId));
    if (!chat || chat.session?.sessionManager !== manager) return;
    chat.waitingForUser = waiting;
    const event: PiChatEvent = { type: "waiting_user", sessionId: chat.sessionId, chatId: chat.chatId, waiting };
    const sent = broadcastEvent("agent:stream", event);
    this.bufferEvent(chat.sessionId, event, sent.sequence);
  }

  private setPromptRunning(sessionId: string, running: boolean, chat?: ActiveChat): void {
    if (this.activePromptSessions.has(sessionId) === running) return;
    if (running) this.activePromptSessions.add(sessionId);
    else this.activePromptSessions.delete(sessionId);
    if (this.memoryOwner === "desktop" && chat) this.publishListRunning(sessionId, chat.projectPath);
  }

  private syncListBackgroundRunning(): void {
    const previous = this.listBackgroundSessions;
    this.listBackgroundSessions = new Set([
      ...getRunningSummary().tasks.map(task => task.sessionId),
      ...backgroundShellRegistry.list().map(shell => shell.sessionId),
    ].filter((id): id is string => !!id));
    for (const id of previous) {
      if (!this.listBackgroundSessions.has(id)) this.publishListRunning(id);
    }
    for (const id of this.listBackgroundSessions) {
      if (!previous.has(id)) this.publishListRunning(id, this.findActiveChat(id)?.projectPath);
    }
  }

  private publishListRunning(sessionId: string, projectPath?: string): void {
    const previous = this.listRunningProjects.get(sessionId);
    const running = this.activePromptSessions.has(sessionId) || this.listBackgroundSessions.has(sessionId);
    if (running === !!previous) return;

    // Keep ownership until the last source stops: a shell or delegation can
    // outlive its foreground turn, even after the desktop closes the chat tab.
    try {
      const projectId = running ? (projectPath && this.chatAssetProject(projectPath)?.id) : previous;
      if (!projectId) return;
      if (running) this.listRunningProjects.set(sessionId, projectId);
      else this.listRunningProjects.delete(sessionId);
      appEventBus.publish<RemoteSessionRunning>("session:running-changed", { projectId, sessionId, running });
    } catch (error) {
      // A list indicator must never prevent a model turn from starting or settling.
      console.warn("[agent] 会话列表运行状态未能广播:", error);
    }
  }

  /** 处理 prompt → 广播流事件到前端，含压缩追踪 */
  private async promptAndBridge(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload,
  ): Promise<boolean> {
    let pendingResult: PiChatEvent | undefined;
    let pendingError: PiChatEvent | undefined;
    let outcome: PiChatEvent["outcome"];
    // 固定本轮 signal；后续回合会重建 chat.abortController，不能让旧回合的预处理误读新 signal。
    const promptAbortSignal = chat?.abortController.signal;
    // 标记进行中回合（steer 用它区分「真在运行」vs「isStreaming 残留」——超时中断后
    // SDK isStreaming 可能残留 true，若无此标记 steer 会把消息入队永不消费）
    this.setPromptRunning(sessionId, true, chat);
    this.memory?.frontActivity();

    // Frontend usage is for display only. Pi evaluates compaction before each request.
    let lastCtxReport = 0;
    const reportCtxThrottled = () => {
      const now = Date.now();
      if (now - lastCtxReport < 5000) return;
      lastCtxReport = now;
      const usage = session.getContextUsage();
      if (usage) {
        broadcast("agent:context-usage", {
          sessionId, chatId, percentage: usage.percent ?? null,
          totalTokens: usage.tokens ?? 0, maxTokens: usage.contextWindow,
        });
      }
    };

    const emitEvent = (ev: PiChatEvent) => {
      if (ev.type === "turn_end") outcome = ev.outcome;
      ev.sessionId = sessionId;
      ev.chatId = chatId;
      if (ev.type === "error" && classifyApiError(ev.message ?? "").kind === "request_too_large") {
        const retained = contextImageEntries(session.sessionManager.buildSessionProjection().entries);
        console.warn("[agent] 413 image payload:", {
          sessionId, provider: session.model?.provider, model: session.model?.id,
          retainedImages: retained.reduce((sum, entry) => sum + entry.imageCount, 0),
          retainedImageBase64Bytes: retained.reduce((sum, entry) => sum + entry.encodedBytes, 0),
          modelMaxRequestBytes: session.model?.inputLimits?.maxRequestBytes ?? null,
        });
      }
      const sharedEvent = eventWithoutImageData(ev);
      const sent = broadcastEvent("agent:stream", sharedEvent, ev);
      this.bufferEvent(sessionId, sharedEvent, sent.sequence);
      reportCtxThrottled();
    };
    // 条目 id 回填:SDK 不对普通 message 条目 emit entry_appended(见 createMessageEntryTracker),
    // 在落盘后回查 sessionManager 补发——前端据此给气泡回填 entryId(编辑/重新生成入口的锚点)
    const project = chat?.projectPath ? this.chatAssetProject(chat.projectPath) : undefined;
    const fileRun = project ? beginReplyFileWrites(session.sessionManager, project) : undefined;
    let changeRun: ReturnType<typeof beginTurnFileChanges> | undefined;
    try { if (project) changeRun = beginTurnFileChanges(session.sessionManager, project.path, sessionId); }
    catch (error) {
      console.warn("[turn-changes] 无法启动本轮记录:", error);
      if (project) broadcast("turn-file-changes:error", { projectPath: project.path, sessionId });
    }
    let lastAssistantEntryId: string | undefined;
    const captures: Promise<void>[] = [];
    const entryTracker = createMessageEntryTracker({
      getSession: () => session, emit: emitEvent,
      onPersisted: entry => {
        const message = entry.message;
        if (message.role === "assistant" && message.content.some(block =>
          (block.type === "text" && !!block.text) || (block.type === "thinking" && !!block.thinking) || block.type === "toolCall")) {
          lastAssistantEntryId = entry.id;
        }
        if (!project || !fileRun || !chat || message.role !== "assistant" || message.stopReason !== "stop") return;
        const needsCapture = message.content.some(b => b.type === "text" &&
          (b.text.includes(visualMarker[0]!) || (fileRun.writes.produced && b.text.includes("["))));
        const manager = session.sessionManager;
        if (!needsCapture || !manager.getSessionFile()) return;
        const check = async () => {
          promptAbortSignal?.throwIfAborted();
          if (!this.store.getProjects().some(p => p.id === project.id && p.path === project.path))
            throw new Error("Project changed");
        };
        captures.push(captureReplyPages(project, manager.getSessionId(), entry.id, message, check, {
          writes: fileRun.writes,
          writable: () => normalizePermissionMode(readCache(chat.sessionId)?.permissionMode) !== "readonly",
        }).then(count => {
          if (count) broadcast("assets:changed", project.path);
        }).catch(error => console.warn("[chat-assets] Reply capture failed", error)));
      },
    });
    const finishChangeRun = async () => {
      const current = changeRun;
      changeRun = undefined;
      if (!current) return;
      try {
        entryTracker.flush();
        if (session.sessionManager.getSessionFile() && await current.run.commit(session.sessionManager, lastAssistantEntryId)) {
          broadcast("turn-file-changes:changed", { projectPath: project!.path, sessionId,
            filePaths: current.run.changedPaths().map(file => path.resolve(project!.path, file)) });
        }
      } catch (error) {
        console.warn("[turn-changes] 无法保存本轮文件变更:", error);
        broadcast("turn-file-changes:error", { projectPath: project!.path, sessionId });
      } finally { current.release(); }
    };

    const bridge = createProjectRunEventBridge({ generationRate: createGenerationRateTracker(), onEvent: emitEvent },
      ({ result, error }) => { pendingResult = result; pendingError = error; });
    const unsub = session.subscribe((event: AgentSessionEvent) => {
      if (chat && event.type === "compaction_start") {
        chat.compactionNotifications ??= { items: [], wake: false, stopped: chat.abortController.signal.aborted };
      }
      try {
        // Pi replaces images with placeholders for a text-only model. Record
        // this alongside the original blocks so reopening cannot claim they
        // were viewed; the attachment itself stays available in the transcript.
        if (event.type === "message_start" && (event.message.role === "user" || event.message.role === "toolResult")
          && session.model?.input && !session.model.input.includes("image") && inlineImages(event.message.content).length) {
          (event.message as typeof event.message & { emImageInputOmitted?: boolean }).emImageInputOmitted = true;
        }
        if (event.type === "message_start" && event.message.role === "user") {
          this.deliverNativeFollowUp(sessionId, chatId, session.getFollowUpMessages().length);
        }
        entryTracker.observe(event);
        bridge(event);

        // 首次请求输入体量的观测埋点：只记数量，不记提示词与参数内容。
        // 放在主链路之后并单独兜错——观测失败不该影响事件分发（外层 catch 一旦接住，
        // 本条事件就不再进 entryTracker / bridge，等于丢一次实时更新）。
        if (chat && !chat.firstUsageLogged && event.type === "message_end"
          && event.message.role === "assistant" && event.message.usage) {
          chat.firstUsageLogged = true;
          try {
            const usage = event.message.usage;
            const active = new Set(session.getActiveToolNames());
            const definitions = session.getAllTools().filter((tool) => active.has(tool.name));
            const prompt = session.systemPrompt;
            const sectionChars = (name: string): number => {
              const open = `<${name}>`;
              const close = `</${name}>`;
              const start = prompt.indexOf(open);
              const end = start < 0 ? -1 : prompt.indexOf(close, start + open.length);
              return end < 0 ? 0 : end + close.length - start;
            };
            console.info("[agent] 首次请求输入体量", {
              sessionId, model: session.model?.id,
              // 兜底口径与 event-bridge 的 extractUsage 一致：provider 不一定回 cache 字段
              inputTokens: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
              cacheReadTokens: usage.cacheRead ?? 0,
              activeToolCount: definitions.length,
              // broker 生效后应当恒为 0——留着当"没有悄悄退回全量加载"的断言
              mcpToolCount: definitions.filter((tool) => tool.name.startsWith("mcp__")).length,
              toolDefinitionChars: definitions.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length, 0),
              systemPromptChars: prompt.length,
              projectContextChars: sectionChars("project_context"),
              skillCatalogChars: sectionChars("skills"),
            });
          } catch (e) {
            console.warn("[agent] 首次请求输入体量统计失败:", (e as Error).message);
          }
        }

        // ── 压缩追踪 ──
        if (chat && event.type === "compaction_end") {
          if (!event.aborted && event.result && !event.errorMessage) {
            chat.manualCompactPending = false;
            chat.compactCount++;
            console.log(`[agent] compact #${chat.compactCount}: chatId=${chatId}`);
          }
          this.broadcastPostCompactionUsage(chat, event.result?.estimatedTokensAfter);
        }
      } catch (e) {
        console.error("[agent] bridge error:", e);
      } finally {
        if (chat && event.type === "compaction_end") this.flushCompactionNotifications(chat, session);
      }
    });

    try {
      // 不做超时限制——SDK/API 端自处理（长思考任务可能合法超过 10 分钟，EM 层超时
      // 会误掐断；且曾因只 reject 不取消底层导致会话卡死）。中断由用户主动打断触发。
      projectTurnDisplay(session,systemPayload?.details.kind==="scheduled");
      const send = systemPayload
        ? session.sendCustomMessage({ ...systemPayload, details: { ...systemPayload.details, startsExecution: true } }, { triggerTurn: true })
        : session.prompt(text, {
          ...(images ? { images } : {}),
          // abort 可能发生在 SDK prompt 的异步预处理（认证/扩展/图片归一）期间。
          // 此时 session.abort() 看到 idle 会立即返回，而 SDK 随后仍会启动请求。
          // preflightResult 紧邻 _runAgentPrompt；微任务里补 abort，确保刚进入运行态就停。
          preflightResult: (accepted) => {
            if (accepted && (this.shuttingDown || promptAbortSignal?.aborted)) {
              queueMicrotask(() => { void session.abort().catch((e) => console.warn("[agent] 预处理后补打断失败:", e)); });
            }
          },
        });
      await send;
      entryTracker.flush();
      await Promise.all(captures);
      await finishChangeRun();
      if (chat && !systemPayload && !promptAbortSignal?.aborted) {
        const file = session.sessionManager.getSessionFile();
        if (file) await this.memory.capture({
          sessionId, projectPath: chat.projectPath, entries: session.sessionManager.getEntries(),
        }, file).catch(error => console.warn("[memory] 结论排队未完成:", (error as Error).message));
      }

      // (系统消息通知走 injectSystemMessage 的 triggerTurn: false 路径,不经此回合)
      // Pi emits agent_settled in finally. Only publish its buffered events after
      // the owning SDK call resolves; a rejected call takes the catch path once.
      if (pendingResult) {
        if (pendingError) emitEvent(pendingError);
        emitEvent(pendingResult);
        // 载荷带 sessionId：远程通道按订阅会话过滤，缺它会被直接丢弃（手机端靠该事件清「回合结束」状态）
        broadcast("agent:exit", { runId: chatId, sessionId, code: 0 });

        // 上报真实上下文使用率
        setTimeout(() => {
          const usage = session.getContextUsage();
          if (usage) {
            broadcast("agent:context-usage", {
              sessionId, chatId,
              percentage: usage.percent ?? null,
              totalTokens: usage.tokens ?? 0,
              maxTokens: usage.contextWindow,
            });
          }
        }, 500);

        // Pi does not include custom system messages in its first-message preview.
        if (chat?.systemTitle) {
          const title = chat.systemTitle;
          chat.systemTitle = undefined;
          // Naming is post-run metadata work: it must not keep the host busy after
          // the UI receives exit, or turn a completed model run into a failed one.
          void hasCustomTitle(sessionId, chat.projectPath).then(isNamed => {
            if (isNamed) return;
            return renameSession(sessionId, title, chat.projectPath);
          }).catch(e => { console.warn(`[agent] 自动命名未落盘：session=${sessionId}`, e); });
        }
      } else {
        // A prompt intercepted by an extension can resolve without starting an agent run.
        // Release the UI without inventing a completed outcome.
        broadcast("agent:exit", { runId: chatId, sessionId, code: 0 });
      }
      return !promptAbortSignal?.aborted && outcome !== "cancelled" && outcome !== "failed";
    } catch (err: unknown) {
      await finishChangeRun();
      const msg = normalizeApiError(err);
      const raw = err instanceof Error ? err.message : String(err);
      console.error(`[agent] prompt error: chatId=${chatId}`, raw);
      if (classifyApiError(raw).kind === "request_too_large") {
        // SDK 已缩放并落盘的图片才是后续请求反复携带的载荷；本地上传原图大小不能替代这个指标。
        const retained = contextImageEntries(session.sessionManager.buildSessionProjection().entries);
        console.warn("[agent] 413 image payload:", {
          sessionId, provider: session.model?.provider, model: session.model?.id,
          retainedImages: retained.reduce((sum, entry) => sum + entry.imageCount, 0),
          retainedImageBase64Bytes: retained.reduce((sum, entry) => sum + entry.encodedBytes, 0),
          modelMaxRequestBytes: session.model?.inputLimits?.maxRequestBytes ?? null,
        });
      }
      // Pi 压缩进行中拒绝新 prompt(user 消息不落盘,前端无响应)→ 明确提示可重试
      const compactionBlocked = raw.toLowerCase().includes("compaction");
      emitEvent({
        type: "error", sessionId, chatId,
        message: compactionBlocked ? "正在整理上下文，请稍候再试" : msg,
        canRetry: compactionBlocked,
      });
      emitEvent({ type: "turn_end", sessionId, chatId,
        outcome: promptAbortSignal?.aborted || classifyApiError(raw).code === "stopped" ? "cancelled" : "failed" });
      broadcast("agent:exit", { runId: chatId, sessionId, code: -1 });
      // Refresh context usage even when a prompt ends with an error or cancellation.
      // (error 回合无 usage → getContextUsage 估算,至少让前端看到当前口径)
      setTimeout(() => {
        const usage = session.getContextUsage();
        if (usage) {
          broadcast("agent:context-usage", {
            sessionId, chatId,
            percentage: usage.percent ?? null,
            totalTokens: usage.tokens ?? 0,
            maxTokens: usage.contextWindow,
          });
        }
      }, 500);
      return false;
    } finally {
      await finishChangeRun();
      unsub();
      fileRun?.release();
      const journal = session.sessionManager?.getSessionFile?.();
      if (chat && journal && fs.existsSync(journal)) {
        try { removeProjectSessionDraft(sessionId,chat.projectPath); }
        catch (error) { console.warn("[agent] 无法结清空会话登记:", error); }
      }
      if (chat) chat.waitingForUser = false;
      this.setPromptRunning(sessionId, false, chat);
      this.memory.frontIdle();
      if (chat) this.flushCompactionNotifications(chat, session);
      // 输出中跳过了模型重绑(避免打断回合)的会话:回合结束(空闲)补一次刷新——
      // 这样改窗口/参数在会话空闲后自动生效,不用等下次保存/重启
      if (this._deferredRefreshNeeded) {
        this._deferredRefreshNeeded = false;
        void this.refreshActiveSessionsModel().catch((e) => console.warn("[agent] 回合结束补刷新失败:", (e as Error).message));
      }
    }
  }

  /** fire-and-forget 启动回合的统一收口。promptAndBridge 的回合内错误已由自身 try/catch
   *  广播处理(前端可见);能逃逸到这里的只有订阅/初始化/finally 阶段的异常——补记日志、
   *  复位「进行中回合」标记并补发 error/exit,否则该会话后续消息误判 isStreaming 残留、
   *  且前端「正在请求」无人清除 */
  private launchPrompt(
    session: AgentSession,
    sessionId: string,
    chatId: string,
    text: string,
    chat?: ActiveChat,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    systemPayload?: SystemMessagePayload,
    attach?: SessionTurnAttachment,
  ): void {
    this.assertAcceptingWork();
    // 记本轮起点：打断时若本轮无产出，就退回到这里（消息退出上下文，见 abort 的 rewind）
    if (chat) {
      chat.leafBeforePrompt = session.sessionManager?.getLeafId?.() ?? null;
      chat.abortController = new AbortController();
    }
    const controller = chat?.abortController;
    const owns = () => !!chat && !!controller && this.findActiveChat(sessionId) === chat && chat.session === session && chat.abortController === controller;
    const live = () => owns() && !controller!.signal.aborted && this.activePromptSessions.has(sessionId) && !this.closingChats.has(chatId);
    const detach = attach?.(session, {
      live, owns,
      stop: () => {
        if (!live()) throw new Error("原执行已经结束。");
        return this.abort(chatId);
      },
    });
    const execution = this.promptAndBridge(session, sessionId, chatId, text, chat, images, systemPayload).catch((err: unknown) => {
      const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      console.error(`[agent] 回合启动失败(未预期) chatId=${chatId} sessionId=${sessionId}:`, raw);
      this.setPromptRunning(sessionId, false, chat);
      this.memory.frontIdle();
      const failureEvents: PiChatEvent[] = [
        { type: "error", sessionId, chatId, message: "请求未能成功启动，请重试", canRetry: true },
        { type: "turn_end", sessionId, chatId, outcome: chat?.abortController.signal.aborted ? "cancelled" : "failed" },
      ];
      for (const event of failureEvents) {
        const sent = broadcastEvent("agent:stream", event);
        this.bufferEvent(sessionId, event, sent.sequence);
      }
      broadcast("agent:exit", { runId: chatId, sessionId, code: -1 });
      return false;
    });
    const promptDone = execution.then(async completed => {
      if (!chat || chat.promptDone !== promptDone) return;
      chat.promptDone = undefined;
      const compact = chat.manualCompactPending;
      chat.manualCompactPending = false;
      if (!completed || !owns()) return;
      // Pi compact() aborts a live prompt. Run it after settlement, before the next queued send.
      if (compact && !this.shuttingDown && !this.closingChats.has(chatId)) {
        try { await this.compact(sessionId); }
        catch (error) {
          broadcast("agent:stream", { type: "error", sessionId, chatId, operation: "compaction",
            message: error instanceof Error ? error.message : String(error), canRetry: true });
        }
      }
      if (owns()) this.advanceChatQueue(sessionId);
    });
    if (detach) void promptDone.then(() => detach(!!controller?.signal.aborted)).catch(error => console.error("[agent] turn receipt failed", error));
    if (chat) {
      chat.promptDone = promptDone;
    }
  }

  // ── Worker（one-shot，接口保持） ──────────────────

  async runWorker(
    projectPath: string,
    prompt: string,
    _mainWindow: BrowserWindow,
  ): Promise<{ runId: string }> {
    this.assertAcceptingWork();
    const runId = `run-${++this.runCounter}`;
    const abortController = new AbortController();
    const resolvedPath = path.resolve(resolveHome(projectPath));
    const run: ActiveRun = { runId, projectPath: resolvedPath, session: null, abortController };
    this.activeRuns.set(runId, run);

    run.completion = (async () => {
      try {
        const model = await this.getModel(this.store);
        this.assertAcceptingWork();
        if (!model) {
          broadcast("agent:stderr", { runId, data: "未配置 AI 模型，请在设置中配置 API", timestamp: Date.now() });
          broadcast("agent:exit", { runId, code: -1 });
          this.activeRuns.delete(runId);this.memory.frontIdle();
          return;
        }

        const { tools: extraTools, canUseTool } = await this.buildExtraTools(resolvedPath, runId, undefined, { worker: true });
        this.assertAcceptingWork();
        const session = await createPiSession({
          cwd: resolvedPath,
          agentDir: this.getAgentDir(),
          model,
          thinkingLevel: "medium",
          store: this.store,
          systemPrompt: this.buildSystemPrompt(resolvedPath),
          deliveryMode: "task",
          extraTools,
          canUseTool,
          permissionMode: "standard",
          executionOwner: runId,
          onExtensionError: (error) => broadcast("pi-extension:error", error),
        });
        run.session = session;
        if(this.shuttingDown || abortController.signal.aborted){await session.abort();return;}

        await this.promptAndBridge(session, "", runId, prompt); // worker 无 chat

        broadcast("agent:exit", { runId, code: 0 });
        if (this.onWorkerComplete) this.onWorkerComplete(projectPath);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        broadcast("agent:stderr", { runId, data: msg, timestamp: Date.now() });
        broadcast("agent:exit", { runId, code: -1 });
      } finally {
        if (run.abortDone) await run.abortDone;
        if (run.session) await disposePiSession(run.session);
        this.activeRuns.delete(runId);this.memory.frontIdle();
      }
    })().catch((e) => {
      console.error("[agent] runWorker 未预期错误:", (e as Error).message);
    });

    return { runId };
  }

  /** 中止回合。opts.clearQueue（用户意图的打断：停止按钮 / 重发前兜底）清掉尚未投递的插话
   *  （丢弃、不回填输入框；丢弃内容随 queue_dropped 事件给渲染层出可见提示）；
   *  opts.rewind 且本轮无产出时把分支退回本轮起点（消息退出上下文）。
   *  内部中止（切模型、压缩、超时）不传 opts——不该丢用户刚插的话，也不该撤回历史。 */
  async abort(runId: string, opts?: { clearQueue?: boolean; rewind?: boolean }): Promise<{ rewound: boolean; stopTimedOut?: boolean }> {
    const run = this.activeRuns.get(runId);
    if (run) {
      run.abortController.abort();
      run.session?.abort().catch(() => {});
      this.activeRuns.delete(runId);this.memory.frontIdle();
    }
    // chat 会话：打断按钮只停主会话回合,子 Agent 继续后台执行(用户通过 ProcessBar 单独停止)
    // runId 可能是 chatId（前端打断按钮）或 sessionId（steer/其他）——先按 sessionId 查，再按 chatId 兜底
    let chat = this.findActiveChat(runId);
    if (!chat) {
      for (const [, c] of this.activeChats) {
        if (c.chatId === runId) { chat = c; break; }
      }
    }
    if (!chat) {
      console.warn(`[agent] abort 未找到 chat（runId=${runId}）——撤回与清队列均跳过`);
      return { rewound: false };
    }
    const hadCurrentPrompt = this.activePromptSessions.has(chat.sessionId) || !!chat.promptDone;
    // A manual compaction has no active prompt. Stop revokes this batch's wake-up
    // even if Pi is still cancelling its summary and more results arrive.
    if (chat.compactionNotifications) chat.compactionNotifications.stopped = true;
    chat.abortController.abort();
    // 先清队列、再 abort：SDK 的回合后循环用「队列里还有消息」作为 agent.continue() 的依据
    // （agent-session 的 hasQueuedMessages）——反过来做会留竞态窗口：循环已看到消息 →
    // 自己起新回合去应答它，表现就是「打断后自动重发、又进 busy」
    let dropped: string[] = [];
    if (opts?.clearQueue) {
      const hadNativeFollowUps = this.nativeFollowUps.delete(chat.sessionId);
      const cleared = chat.session?.clearQueue?.();
      const queued = this.chatQueue.clear(chat.sessionId);
      if (queued.length || hadNativeFollowUps) this.publishChatQueue(chat.sessionId);
      dropped = [...(cleared?.steering ?? []), ...(cleared?.followUp ?? []), ...queued]
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0);
    }
    if (dropped.length > 0) {
      console.log(`[agent] 打断：丢弃 ${dropped.length} 条未投递插话（不退回输入框——回填后容易被回车误发）`);
      // 丢弃必须让用户看得见：插话气泡已经乐观留在界面上，不提示就会被当成"还在队里、已被模型读到"。
      // 走 agent:stream（与 retry_state 同类的事件载荷），不注入系统消息——它是界面状态，不进模型上下文
      broadcast("agent:stream", {
        type: "queue_dropped", sessionId: chat.sessionId, chatId: chat.chatId, queueDropped: dropped,
      });
    }
    // session.abort() 在 SDK 异步预处理期间会把 idle 误当成已停；promptDone 等到
    // 预处理后补打断、消息落盘和回合退出都完成。若请求挂死，停止须按时返回，
    // 且不能在 SDK 仍可能写入时撤回分支。
    const settled = await waitForAbortSettlement(
      chat.session?.abort() ?? Promise.resolve(), chat.promptDone, ABORT_SETTLEMENT_TIMEOUT_MS,
    );
    if (!settled || this.activePromptSessions.has(chat.sessionId)) {
      console.warn(`[agent] 停止未在 ${ABORT_SETTLEMENT_TIMEOUT_MS}ms 内确认完成，跳过撤回：session=${chat.sessionId}`);
      return { rewound: false, stopTimedOut: true };
    }
    if (opts?.rewind && hadCurrentPrompt) return { rewound: await this.rewindIfNoOutput(chat) };
    if (opts?.rewind) return { rewound: false }; // 界面残留忙碌态不能撤掉上一轮已结束的提问
    if (!hadCurrentPrompt) return { rewound: false };
    console.log(`[agent] 打断未请求撤回（runId=${runId}）：编辑重发/关闭等路径，消息保留在上下文`);
    return { rewound: false };
  }

  /** 权限收紧时撤销主会话及其后代仍在运行的旧权限执行上下文。 */
  sandboxSessionIdentity(sessionId: string): AgentSession | undefined {
    return process.platform === "win32" ? this.findActiveChat(sessionId)?.session ?? undefined : undefined;
  }

  async stopSandboxPrewarm(sessionId: string): Promise<void> {
    const session = this.sandboxSessionIdentity(sessionId);
    if (session) await stopWindowsSessionPrewarm(session);
  }

  async refreshPermissionMcp(sessionId: string): Promise<void> {
    await closeMcpContexts([sessionId]);
  }

  hasSandboxPrewarm(sessionId: string): boolean {
    const session = this.findActiveChat(sessionId)?.session;
    return !!session && hasWindowsSessionPrewarm(session);
  }

  getSandboxPrewarm(sessionId: string): ReturnType<typeof getWindowsSessionPrewarm> {
    const session = this.findActiveChat(sessionId)?.session;
    return session ? getWindowsSessionPrewarm(session) : undefined;
  }

  async revokeElevatedExecution(sessionId: string): Promise<void> {
    const parentId = resolveParentSessionId(sessionId);
    const chat = this.findActiveChat(sessionId);
    const ids = [...new Set([
      sessionId,
      parentId,
      chat?.sessionId,
      chat?.tempSessionId,
    ].filter((id): id is string => !!id))];
    const ownedIds = new Set(ids);
    for (const id of ids) {
      for (const owned of getOwnedSessionIds(id)) ownedIds.add(owned);
    }
    for (const id of ownedIds) backgroundShellRegistry.stopBySession(id);
    abortDelegations(parentId, "revoke");
    const closed = await Promise.allSettled([
      this.stopSandboxPrewarm(parentId),
      closeMcpContexts([...ownedIds]),
      ...(process.env.EASYMINT_STANDALONE==="true"?[]:[
        import("./project-plugins/host").then(({revokeProjectExecutions})=>revokeProjectExecutions(ownedIds)),
      ]),
      stopOwnedWindowsCommands([...ownedIds]),
    ]);
    // 切档不中止主会话正在跑的回合——用户 2026-09-18 明确要求「切换权限不打断回答」。
    // 这里曾按「降级后继续跑等于绕过刚做的收紧」在中止一行（原判据 chat.status !== "idle" 因字段恒 idle 从未生效），
    // 已按用户口径移除；不要加回来。旧权限执行上下文的撤销仍由下面 revokeWindowsExecutionOwners 与停后台任务承担。
    await revokeWindowsExecutionOwners([...ownedIds]);
    const failures = closed.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, "部分进程权限未完成撤销，请重试。");
  }

  /** 打断撤回：仅当本轮没有产出可见内容时，把会话分支退回本轮起点（那条消息退出上下文）。
   *  会话文件是 append-only 树：废弃分支留在文件里，但不再进上下文（历史读取按当前分支）。
   *  有产出 / 起点不在当前分支 / 出错 → 不动会话（用户已看到内容，退回会丢掉它）。 */
  private async rewindIfNoOutput(chat: ActiveChat): Promise<boolean> {
    const session = chat.session;
    const mgr = session?.sessionManager;
    const startId = chat.leafBeforePrompt ?? null;
    if (!session || !mgr) {
      console.log(`[agent] 撤回跳过：session=${!!session} mgr=${!!mgr} startId=${startId ?? "null"}`);
      return false;
    }
    try {
      const entries = mgr.getEntries() as Array<{ id: string; parentId?: string | null; type?: string; message?: { role?: string; content?: unknown } }>;
      const byId = new Map(entries.map((e) => [e.id, e]));
      let cur: { id: string; parentId?: string | null } | undefined = mgr.getLeafEntry();
      const turn: typeof entries = [];
      while (cur && cur.id !== startId) {
        const e = byId.get(cur.id);
        if (!e) break;
        turn.push(e);
        cur = e.parentId ? byId.get(e.parentId) : undefined;
      }
      if (startId !== null && cur?.id !== startId) {
        console.warn(`[agent] 撤回跳过：回合起点不在当前分支（startId=${startId} leaf=${mgr.getLeafId() ?? "null"}）`);
        return false;
      }
      // 有可见产出（正文/思考/工具调用任一）就不撤回——用户已看到内容，退回会丢掉它
      const hasOutput = turn.some((e) => {
        if (e.type !== "message" || e.message?.role !== "assistant") return false;
        const content = e.message.content;
        if (!Array.isArray(content)) return false;
        return content.some((b) => {
          const blk = b as { type?: string; text?: string; thinking?: string };
          if (blk.type === "text") return !!blk.text?.trim();
          if (blk.type === "thinking") return !!blk.thinking?.trim();
          return blk.type === "toolCall" || blk.type === "tool_use";
        });
      });
      // 撤回失败长期静默（仅 catch 一行 warn）：命中的分支与当时状态必须可见，
      // 否则「该撤没撤」只能靠翻会话文件反推。以下日志为诊断用，无行为影响。
      const leafBefore = mgr.getLeafId();
      if (hasOutput) {
        console.log(`[agent] 撤回跳过：本轮有产出（leaf=${leafBefore} startId=${startId} 回溯 ${turn.length} 条）`);
        return false;
      }
      console.log(`[agent] 撤回执行前：leaf=${leafBefore} startId=${startId} 回溯 ${turn.length} 条 isStreaming=${session.isStreaming} isCompacting=${session.isCompacting}`);
      const rewind = startId === null
        ? this.rewindBranchToRoot(session)
        : await this.rewindBranchTo(session, startId);
      // 打断路径没有界面可提示（用户按的是停止，撤回失败只是消息留在上下文里，不会两版并存）→ 只记日志；
      // 落点不符时没写 pin、文件尾仍在原处，重开即原样
      if (!rewind.ok) console.warn(`[agent] 打断撤回未生效：${rewind.error}（startId=${startId}）`);
      return rewind.ok;
    } catch (e) {
      console.warn(`[agent] 打断撤回失败：${(e as Error).name}: ${(e as Error).message}`);
      return false;
    }
  }

  /** 首轮回合起点是根（leaf=null）时的无输出撤回；同样用 pin 固化空分支。 */
  private rewindBranchToRoot(session: AgentSession): { ok: true } | { ok: false; error: string } {
    const mgr = session.sessionManager;
    const leafBefore = mgr.getLeafId();
    try {
      mgr.resetLeaf();
      session.refreshContext();
      if (mgr.getLeafId() !== null) throw new Error("根节点落点不符");
      mgr.appendCustomEntry("em_rewind_pin", { leaf: null });
      console.log(`[agent] 撤回首轮无输出消息：leaf ${leafBefore ?? "null"} → 根节点（已钉住文件尾）`);
      return { ok: true };
    } catch (e) {
      if (leafBefore === null) mgr.resetLeaf();
      else mgr.branch(leafBefore);
      session.refreshContext();
      console.warn("[agent] 根节点撤回失败，已还原分支:", e);
      return { ok: false, error: "撤回未生效（会话未改动），请重试" };
    }
  }

  /** 撤回的原子动作：把分支退到 targetId、校验落点，再追加 em_rewind_pin 把文件尾钉在撤回后的位置。
   *  SDK 的 leaf **只存在内存里**（session-manager 全程不写盘），重开时 _buildIndex 把 leaf 重置为
   *  文件最后一条 → 不钉住的话被撤回的消息在重开会话后会复活（上下文与界面历史都回来）。追加一条
   *  custom 条目把文件尾落在撤回后的位置：SDK 写明 custom 条目「不参与上下文」
   *  （sessionEntryToContextMessages），EM 的历史读取（parseEntriesToMessages）也只认
   *  message/custom_message/compaction——注意别用 custom_message，那个会渲染成 user 消息。
   *
   *  **为什么必须自己处理「目标就是当前 leaf」**：SDK 的 navigateTree 在 `targetId === getLeafId()`
   *  时直接 return（agent-session.navigateTree 的第一段），**早于**它按条目类型决定落点的那段（user
   *  消息 / custom_message 目标 → leaf = 父节点）。而编辑路径传的是**被编辑消息自身**的 entryId：该消息
   *  正是文件尾那条时（回合中强退 / 进程被杀后重开最常见）撤回变成空操作 → 旧文本留在上下文里，重发的
   *  新文本又加进去，两版并存。手工执行同一语义（落点 = 父节点）后按 SDK 规则对账。
   *
   *  **为什么落点要对账**：`em_rewind_pin` 把 leaf 固化进文件，落点错了重开后也错（且撤回不可逆）。
   *  不符就不写 pin 并返回错误，由调用方转成可见提示。 */
  private async rewindBranchTo(
    session: AgentSession,
    targetId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const mgr = session.sessionManager;
    const leafBefore = mgr.getLeafId();
    const target = mgr.getEntry(targetId);
    // SDK 的落点规则（agent-session.navigateTree 的类型分支）：user 消息与 custom_message 目标 → 父节点，
    // 其余（assistant / 工具结果 / 压缩记录 / 自定义条目）→ 目标自身
    const userLikeTarget = !!target
      && (target.type === "custom_message" || (target.type === "message" && target.message.role === "user"));
    const parentId = target?.parentId ?? null;
    const expectedLeaf = userLikeTarget ? parentId : targetId;
    // 手工落点（与 navigateTree 的非摘要路径逐行一致）：branch()/resetLeaf() + 从投影重建上下文
    // （_refreshFinalizedContext；不重建则内存里的 agent.state.messages 还是旧投影，下一次提问仍带着被撤回的内容）。
    const applyManualLanding = (): void => {
      if (expectedLeaf === null) mgr.resetLeaf();
      else mgr.branch(expectedLeaf);
      session.refreshContext();
    };
    if (userLikeTarget && targetId === leafBefore) {
      // 命中 SDK 的早返回。这里直接落点，不再改传 parentId 走一趟 navigateTree：父节点自己也是 user 消息时
      // （上一轮没有产出，两条询问相邻）navigateTree 会再往上跳一层、多撤一条。
      applyManualLanding();
    } else {
      try {
        await session.navigateTree(targetId, { summarize: false });
      } catch (err) {
        const msg = (err as Error)?.message ?? String(err);
        // SDK 报忙而本进程无运行中回合 = SDK 运行态标志残留（isStreaming/isCompacting 未复位，
        // 见 isSessionRunning 的注释）。此时回退手工落点，否则撤回会以「当前回答还在进行中」告吹——
        // 而真实原因只是那个标志没被复位。
        if (!isStaleSdkBusyRefusal(msg, { running: this.isSessionRunning(session.sessionId), compacting: session.isCompacting })) {
          throw err;
        }
        console.warn(`[agent] 撤回回退手工落点：SDK 报忙但本进程无运行中回合（session=${session.sessionId} 原因=${msg}）`);
        applyManualLanding();
      }
    }
    const leafAfter = mgr.getLeafId();
    if (leafAfter !== expectedLeaf) {
      // 落点不符：把 leaf 放回撤回前的位置（撤回等于没发生）+ 重建内存上下文。
      // 不写 pin——pin 会把错的落点固化进文件，而这个错落点还可能在会话继续时被当成新的父节点
      if (leafBefore === null) mgr.resetLeaf();
      else mgr.branch(leafBefore);
      session.refreshContext();
      console.warn(`[agent] 撤回未生效：目标 ${targetId} 预期落点 ${expectedLeaf ?? "null"}，实际 ${leafAfter ?? "null"}（已还原到 ${leafBefore ?? "null"}）——不写 pin`);
      return { ok: false, error: "撤回未生效（会话未改动），请重试" };
    }
    const pinId = mgr.appendCustomEntry("em_rewind_pin", { leaf: targetId });
    console.log(`[agent] 撤回：leaf ${leafBefore ?? "null"} → ${leafAfter ?? "null"}（钉住 ${pinId}，目标 ${targetId}）`);
    return { ok: true };
  }

  private trackDelegatedFileChanges(sessionId: string, projectPath: string, changes: TurnFileChangeRun, anchorEntryId?: string): Promise<void> {
    const work = this.persistDelegatedFileChanges(sessionId, projectPath, changes, anchorEntryId);
    const pending = this.pendingDelegatedChanges.get(sessionId) ?? new Set<Promise<void>>();
    pending.add(work);
    this.pendingDelegatedChanges.set(sessionId, pending);
    void work.finally(() => {
      pending.delete(work);
      if (!pending.size && this.pendingDelegatedChanges.get(sessionId) === pending) this.pendingDelegatedChanges.delete(sessionId);
    }).catch(() => {});
    return work;
  }

  private async waitDelegatedFileChanges(sessionId?: string): Promise<void> {
    for (;;) {
      const pending = sessionId ? [...(this.pendingDelegatedChanges.get(sessionId) ?? [])]
        : [...this.pendingDelegatedChanges.values()].flatMap(items => [...items]);
      if (!pending.length) return;
      await Promise.allSettled(pending);
    }
  }

  private async persistDelegatedFileChanges(sessionId: string, projectPath: string, changes: TurnFileChangeRun, anchorEntryId?: string): Promise<void> {
    const root = path.resolve(resolveHome(projectPath));
    try {
      if (!anchorEntryId) throw new Error("子 Agent 的原始回合不可用");
      for (;;) {
        const current = this.findActiveChat(sessionId);
        if (this.isSessionRunning(sessionId)) {
          if (current?.promptDone) await current.promptDone.catch(() => {});
          else await new Promise<void>(resolve => setTimeout(resolve, 100));
          continue;
        }
        const closing = current && this.closingChats.get(current.chatId);
        if (closing) { await closing.catch(() => {}); continue; }
        if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId) || current?.session?.isCompacting) {
          await new Promise<void>(resolve => setTimeout(resolve, 100));
          continue;
        }
        this.mutatingSessions.add(sessionId);
        let retry = false;
        try {
          let chat = this.findActiveChat(sessionId);
          if (!chat?.session && !this.shuttingDown) {
            await this.activateSession(sessionId, root);
            chat = this.findActiveChat(sessionId);
          }
          const session = chat?.session;
          let manager: SessionManager;
          if (chat && session && path.resolve(chat.projectPath) === root) manager = session.sessionManager;
          else if (this.shuttingDown && !session) {
            await Promise.allSettled([...this.pendingSends.keys(), ...this.activationPromises.values()]);
            if (this.findActiveChat(sessionId)?.session) { retry = true; continue; }
            const info = (await listPiSessions(root)).find(item => item.id === sessionId);
            if (!info) throw new Error("找不到会话");
            const Manager = await getSessionManagerClass();
            manager = Manager.open(info.path, getPiSessionDir(root), root);
          } else throw new Error("会话未加载或不属于当前项目");
          const detached = !manager.getBranch().some(entry => entry.id === anchorEntryId);
          const check = () => {
            if (!this.store.getProjects().some(project => path.resolve(resolveHome(project.path)) === root)) throw new Error("项目已变化");
            if ((chat && session && (this.findActiveChat(sessionId) !== chat || chat.session !== session || this.closingChats.has(chat.chatId) || session.isCompacting))
              || (!session && (!this.shuttingDown || !!this.findActiveChat(sessionId)?.session))
              || this.startingSessions.has(sessionId) || this.isSessionRunning(sessionId)) throw new Error("会话正在运行或已变化");
            if (manager.getBranch().some(entry => entry.id === anchorEntryId) === detached) throw new Error("会话分支已变化");
          };
          check();
          if (await changes.commit(manager, anchorEntryId, "delegated", check, detached)) {
            broadcast("turn-file-changes:changed", { projectPath, sessionId,
              filePaths: changes.changedPaths().map(file => path.resolve(projectPath, file)) });
          }
          return;
        } catch (error) {
          if (this.isSessionRunning(sessionId) || this.startingSessions.has(sessionId)
            || !!this.findActiveChat(sessionId)?.session?.isCompacting) retry = true;
          else throw error;
        } finally { this.mutatingSessions.delete(sessionId); }
        if (!retry) return;
      }
    } catch (error) {
      broadcast("turn-file-changes:error", { projectPath, sessionId });
      throw error;
    }
  }

  /** Apply recorded file changes on the session's one live manager. */
  async applyRecordedFileChanges(
    sessionId: string, projectPath: string, id: string, action: "undo" | "redo", validateProject: () => void,
  ): Promise<void> {
    if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId)) {
      throw new Error("会话正在处理另一项操作，请稍后重试");
    }
    this.mutatingSessions.add(sessionId);
    try {
      this.assertAcceptingWork();
      validateProject();
      const root = path.resolve(resolveHome(projectPath));
      let chat = this.findActiveChat(sessionId);
      if (!chat?.session) {
        await this.activateSession(sessionId, root);
        chat = this.findActiveChat(sessionId);
      }
      const session = chat?.session;
      if (!chat || !session || path.resolve(chat.projectPath) !== root) throw new Error("会话未加载或不属于当前项目");
      const check = () => {
        this.assertAcceptingWork();
        validateProject();
        if (this.findActiveChat(sessionId) !== chat || chat.session !== session || this.closingChats.has(chat.chatId)
          || this.startingSessions.has(sessionId) || this.isSessionRunning(sessionId) || session.isCompacting) {
          throw new Error("会话正在运行或已变化，请稍后重试");
        }
      };
      check();
      const files = listTurnFileChanges(session.sessionManager, root).find(turn => turn.id === id)?.files ?? [];
      const filePaths = files.map(file => path.join(projectPath, file.path));
      try { await applyTurnFileChanges(session.sessionManager, root, id, action, check); }
      finally { broadcast("turn-file-changes:changed", { projectPath, sessionId, filePaths }); }
    } finally {
      this.mutatingSessions.delete(sessionId);
    }
  }

  /** 按节点撤回（编辑消息 / 重新生成用）：不依赖运行中的回合，把分支退到指定条目。
   *  与 abort() 上的撤回（rewindIfNoOutput：仅本轮无产出时退到本轮起点）相互独立——编辑场景没有
   *  回合可打断，所以是单独入口。目标必须存在且在当前分支路径上，非法目标**不改动任何状态**。
   *
   *  `opts.target === "prompt"`（重新生成用）：把传入条目当「某条回答」，先沿 parentId 向上解析出它的
   *  **所属提问**（第一条 role=user 的消息条目），再撤回那个提问（leaf 落到提问的父节点）。
   *  走语义参数而不是新增 IPC：撤回的动作与全部守卫（会话已加载 / 分支路径 / 回合中 / 压缩中 /
   *  em_rewind_pin 落盘 / SDK 错误文案映射）完全一致，另开一条通路只会多一份同样的守卫；
   *  「回归到这条回答所属的提问」本就只是撤回目标的一种解析方式。
   *  返回 `promptEntryId`：调用方按它找到本地那条提问气泡，复用气泡重发（保附件、免再读记录）。 */
  async rewindToNode(
    sessionId: string,
    targetEntryId: string,
    opts?: { target?: "entry" | "prompt"; projectPath?: string },
  ): Promise<{ ok: true; promptEntryId?: string } | { ok: false; error: string }> {
    if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.mutatingSessions.add(sessionId);
    try {
      const toPrompt = opts?.target === "prompt";
      let chat = this.findActiveChat(sessionId);
      if (!chat?.session && opts?.projectPath) {
        try {
          await this.activateSession(sessionId, opts.projectPath);
          chat = this.findActiveChat(sessionId);
        } catch (e) {
          console.warn(`[agent] 按节点撤回加载会话失败：session=${sessionId}`, e);
          return { ok: false, error: "会话加载失败，无法撤回，请重试" };
        }
      }
      const session = chat?.session;
      if (!chat || !session) {
        console.log(`[agent] 按节点撤回跳过：会话未加载（sessionId=${sessionId} chat=${!!chat} session=${!!session}）`);
        return { ok: false, error: "会话未加载，无法撤回（重新打开该会话后重试）" };
      }
      const mgr = session.sessionManager;
      if (!targetEntryId) {
        console.log(`[agent] 按节点撤回拒绝：目标 id 为空（sessionId=${sessionId}）`);
        return { ok: false, error: "撤回目标缺失，无法撤回" };
      }
      const targetEntry = mgr.getEntry(targetEntryId);
      if (!targetEntry) {
        console.log(`[agent] 按节点撤回拒绝：目标条目不存在（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "目标消息不在当前会话里，无法撤回" };
      }
      // 重新生成：沿目标条目的 parentId 找所属提问（工具结果/系统注入/压缩记录都不是提问）。
      // 解析用条目自己的父链；稍后仍要求该回答在当前分支上，避免过期窗口重放旧回答截断新内容。
      let rewindId = targetEntryId;
      if (toPrompt) {
        let cur: ReturnType<typeof mgr.getEntry> = targetEntry;
        while (cur && !(cur.type === "message" && cur.message.role === "user")) {
          cur = cur.parentId ? mgr.getEntry(cur.parentId) : undefined;
        }
        if (!cur) {
          console.log(`[agent] 按节点撤回拒绝：找不到所属提问（sessionId=${sessionId} target=${targetEntryId}）`);
          return { ok: false, error: "找不到这条回答对应的提问，无法重新生成" };
        }
        rewindId = cur.id;
      }
      const rewindEntry = mgr.getEntry(rewindId)!;
      // 分支路径校验用 getBranch（从当前 leaf 沿 parentId 回溯）：只认当前分支上的节点，
      // 否则会悄悄把另一条废弃分支上的历史接回来。
      // 打断撤回后的 user 气泡可重发，但仅当当前落点仍紧贴它原父节点（或停在其后的撤回 pin）。
      // 「父节点在分支上的任意位置」太宽：另一窗口在父节点后续写后，旧窗口仍可点过期气泡，
      // 会把新内容无提示截断。assistant 目标没有此例外。
      const branchIds = new Set(mgr.getBranch().map((e) => e.id));
      if (toPrompt && !branchIds.has(targetEntryId)) {
        console.log(`[agent] 重新生成拒绝：回答已不在当前分支（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "这条回答已不在当前对话分支上，请重新加载会话" };
      }
      const userParentId = rewindEntry.type === "message" && rewindEntry.message.role === "user" ? rewindEntry.parentId : undefined;
      const leafId = mgr.getLeafId();
      const leafEntry = leafId ? mgr.getEntry(leafId) : undefined;
      const leafPin = leafEntry?.type === "custom" && leafEntry.customType === "em_rewind_pin"
        ? { parentId: leafEntry.parentId }
        : undefined;
      const safeDetachedUser = userParentId !== undefined && canRewindDetachedUser(userParentId, leafId, leafPin);
      if (!branchIds.has(rewindId) && !safeDetachedUser) {
        console.log(`[agent] 按节点撤回拒绝：目标不在当前分支（sessionId=${sessionId} target=${rewindId} parent=${userParentId ?? "null"} leaf=${mgr.getLeafId() ?? "null"}）`);
        return { ok: false, error: "目标消息不在当前对话分支上，无法撤回" };
      }
      // 运行态用 EM 自己的 activePromptSessions（SDK 的 isStreaming 在超时中断等路径会残留，见 isSessionRunning）
      if (this.isSessionRunning(chat.sessionId)) {
        console.log(`[agent] 按节点撤回拒绝：回合进行中（sessionId=${chat.sessionId} target=${rewindId}）`);
        return { ok: false, error: "当前回答还在进行中，停止后才能撤回" };
      }
      if (session.isCompacting) {
        console.log(`[agent] 按节点撤回拒绝：会话压缩中（sessionId=${chat.sessionId} target=${rewindId}）`);
        return { ok: false, error: "会话正在压缩中，请稍后重试" };
      }
      try {
        const rewind = await this.rewindBranchTo(session, rewindId);
        if (!rewind.ok) return rewind;
        return toPrompt ? { ok: true, promptEntryId: rewindId } : { ok: true };
      } catch (e) {
        const err = e as Error;
        console.warn(`[agent] 按节点撤回失败：session=${chat.sessionId} target=${rewindId} ${err.name}: ${err.message}`);
        // SDK 拒绝时抛英文原文（回合进行中 / 压缩中 / 目标不存在）——转成可读文案，原始信息只进日志
        const msg = err.message ?? "";
        if (msg.includes("current response to finish")) return { ok: false, error: "当前回答还在进行中，停止后才能撤回" };
        if (msg.includes("compaction")) return { ok: false, error: "会话正在压缩中，请稍后重试" };
        if (msg.includes("not found")) return { ok: false, error: "目标消息不在当前会话里，无法撤回" };
        return { ok: false, error: "撤回失败，请重试（详情见主进程日志）" };
      }
    } finally {
      this.mutatingSessions.delete(sessionId);
    }
  }

  /** 单条消息移出 / 恢复模型上下文（轻量档）：只改会话投影，**不截断分支、不影响它之后的对话**。
   *
   *  与 rewindToNode（级联撤回，编辑重推 / 重新生成用）是同一批能力的轻/重两档：那个把 leaf 退到目标之前、
   *  目标之后的全部内容退出上下文且不可恢复；这个只追加一条 context_edit 条目（SDK `appendContextEdit`），
   *  对话内容与顺序（分支路径）原样不动，目标之后的对话照旧在上下文里、界面上也不消失（只是模型看不到那一条）。
   *
   *  ⚠「不动 leaf」的说法不准确（SDK 文档只说「不改 raw history / usage / UI history」）：追加条目照例把
   *  **leaf 前进到新的编辑条目**（`_appendEntry` 对所有 append 一视同仁）。这不但无害、还是重开后仍然生效的
   *  前提——编辑条目必须落在分支路径上，leaf 不前进它就不在路径上，被摘掉的那条重开会话后会静默复活。
   *
   *  **必须 refreshContext()**：appendContextEdit 改的是 SessionManager 的条目（会话投影），内存里已构建的
   *  `agent.state.messages` 只有 `_refreshFinalizedContext` 会重建——不重建则下一轮提问仍带着被摘掉的那条。
   *  （SDK 自己的 `_omitRecoveryAttempt` 也是 append 后立刻 refresh，同一条规则。）
   *
   *  `inContext = true` 是**恢复**（＝可撤销）：再追加一条带**原内容**的 context_edit。投影对同一目标只认
   *  **最后一条** edit（SDK buildSessionProjection 的 edits Map 后写覆盖先写），而原条目从未被改动——
   *  内容从原条目读回即可原样还原（含思考块 / 工具调用，不是只还原文本）。
   *
   *  一个布尔两个方向而不是两条 IPC：两条路径的守卫、日志风格与错误文案完全同构，另开通路只会多一份同样的守卫。
   */
  async setEntryInContext(
    sessionId: string,
    targetEntryId: string,
    inContext: boolean,
    projectPath?: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.mutatingSessions.add(sessionId);
    try {
      const verb = inContext ? "恢复进上下文" : "移出上下文";
      let chat = this.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.activateSession(sessionId, projectPath);
          chat = this.findActiveChat(sessionId);
        } catch (e) {
          console.warn(`[agent] ${verb}加载会话失败：session=${sessionId}`, e);
          return { ok: false, error: `会话加载失败，无法${verb}，请重试` };
        }
      }
      const session = chat?.session;
      if (!chat || !session) {
        console.log(`[agent] ${verb}跳过：会话未加载（sessionId=${sessionId} chat=${!!chat} session=${!!session}）`);
        return { ok: false, error: `会话未加载，无法${verb}（重新打开该会话后重试）` };
      }
      const mgr = session.sessionManager;
      if (!targetEntryId) {
        console.log(`[agent] ${verb}拒绝：目标 id 为空（sessionId=${sessionId}）`);
        return { ok: false, error: `目标缺失，无法${verb}` };
      }
      const target = mgr.getEntry(targetEntryId);
      if (!target) {
        console.log(`[agent] ${verb}拒绝：目标条目不存在（sessionId=${sessionId} target=${targetEntryId}）`);
        return { ok: false, error: `目标不在当前会话记录里，无法${verb}` };
      }
      // 分支校验与 SDK 自己的 appendContextEdit 同款（从当前 leaf 沿 parentId 回溯）：界面留着的旧气泡
      // （撤回后没被裁掉那种）常常已不在分支上，提前拦下来才能给可读文案（否则只有 SDK 的英文原文）。
      // 注意这里**没有** rewindToNode 的「user 消息且父节点在分支上」宽免：那个宽免的前提是撤回会把 leaf
      // 落到父节点、分支被截断到那里；移出上下文不截断分支，目标不在分支上就等于把废弃分支接回来（SDK 也正是这么判的）。
      const branchIds = new Set(mgr.getBranch().map((e) => e.id));
      if (!branchIds.has(targetEntryId)) {
        console.log(`[agent] ${verb}拒绝：目标不在当前分支（sessionId=${sessionId} target=${targetEntryId} leaf=${mgr.getLeafId() ?? "null"}）`);
        return { ok: false, error: `这条消息不在当前对话分支上，无法${verb}` };
      }
      // 回合进行中拒绝：appendContextEdit 会把 leaf 前移，而 refreshContext() 会用投影**整个重建
      // agent.state.messages**——正在增长的那条回复此时只在内存里（还没落盘成条目，投影里没有它），
      // 重建等于把它从内存上下文里换掉，而运行中的回合还在改这个数组。与撤回链路同一取舍：
      // 宁可让用户等回合结束，也不并发改写运行中的会话状态。
      // 运行态判据用 EM 自己的 activePromptSessions（SDK 的 isStreaming 在超时中断等路径会残留，见 isSessionRunning）。
      if (this.isSessionRunning(chat.sessionId)) {
        console.log(`[agent] ${verb}拒绝：回合进行中（sessionId=${chat.sessionId} target=${targetEntryId}）`);
        return { ok: false, error: `当前回答还在进行中，停止后才能${verb}` };
      }
      if (session.isCompacting) {
        console.log(`[agent] ${verb}拒绝：会话压缩中（sessionId=${chat.sessionId} target=${targetEntryId}）`);
        return { ok: false, error: "会话正在压缩中，请稍后重试" };
      }
      // 恢复用的原内容：投影对 message 条目直接用条目里的 message（content 为 null 时按空数组归一，
      // 见 SDK sessionEntryToContextMessages），custom_message 条目用条目自己的 content——两处都取原值，
      // 不做文本重建（文本重建会丢掉思考块与工具调用）。
      const rawOriginal = target.type === "custom_message"
        ? target.content
        : target.type === "message"
          ? (target.message as { content?: unknown }).content
          : undefined;
      try {
        const replacement = inContext
          ? { content: typeof rawOriginal === "string" || Array.isArray(rawOriginal) ? rawOriginal : [] }
          : null;
        const editId = mgr.appendContextEdit(targetEntryId, replacement);
        session.refreshContext();
        console.log(`[agent] ${verb}：目标 ${targetEntryId} → 编辑条目 ${editId}（leaf=${mgr.getLeafId() ?? "null"}，模型上下文 ${session.messages.length} 条）`);
        return { ok: true };
      } catch (e) {
        const err = e as Error;
        console.warn(`[agent] ${verb}失败：session=${chat.sessionId} target=${targetEntryId} ${err.name}: ${err.message}`);
        // SDK 的英文原文只进日志，对用户给可读文案（与 rewindToNode 同一手法）
        const msg = err.message ?? "";
        if (msg.includes("not found")) return { ok: false, error: `目标不在当前会话记录里，无法${verb}` };
        if (msg.includes("not on the active branch")) return { ok: false, error: `这条消息不在当前对话分支上，无法${verb}` };
        if (msg.includes("editable model content")) return { ok: false, error: `这类条目不支持${verb}` };
        return { ok: false, error: `${verb}失败，请重试（详情见主进程日志）` };
      }
    } finally {
      this.mutatingSessions.delete(sessionId);
    }
  }

  /** Images before the failed user prompt that are still sent to the model. */
  async getImageRetryCandidates(
    sessionId: string,
    failedEntryId: string,
    projectPath?: string,
  ): Promise<{ ok: true; candidates: ContextImageEntry[] } | { ok: false; error: string }> {
    let chat = this.findActiveChat(sessionId);
    if (!chat?.session && projectPath) {
      try {
        await this.activateSession(sessionId, projectPath);
        chat = this.findActiveChat(sessionId);
      } catch {
        return { ok: false, error: "会话加载失败，请重新打开后重试" };
      }
    }
    const session = chat?.session;
    if (!session) return { ok: false, error: "会话未加载，请重新打开后重试" };
    const branch = session.sessionManager.getBranch();
    const failedIndex = branch.findIndex((entry) => entry.id === failedEntryId && entry.type === "message" && entry.message.role === "user");
    if (failedIndex < 0) return { ok: false, error: "失败的提问已不在当前对话分支上" };
    const SM = await getSessionManagerClass();
    const preview = SM.inMemory(session.sessionManager.getCwd(), undefined, [session.sessionManager.getHeader()!, ...branch.slice(0, failedIndex)]);
    const candidates = contextImageEntries(preview.buildSessionProjection().entries);
    return { ok: true, candidates };
  }

  /** Current normalized image payload retained in the model context. */
  async getContextImageStats(sessionId: string, projectPath?: string): Promise<{ ok: true; candidates: ContextImageEntry[]; encodedBytes: number; maxRequestBytes?: number } | { ok: false; error: string }> {
    const active = this.findActiveChat(sessionId);
    if (active?.session) {
      try {
        const candidates = contextImageEntries(active.session.sessionManager.buildSessionProjection().entries);
        return {
          ok: true,
          candidates,
          encodedBytes: candidates.reduce((total, entry) => total + entry.encodedBytes, 0),
          maxRequestBytes: active.session.model?.inputLimits?.maxRequestBytes,
        };
      } catch { /* 落到磁盘读 */ }
    }

    // 未激活：**读磁盘，不建最小会话**。
    //
    // 打开会话时前端就会问这个统计（ChatPanel 的图片占用 effect）。原先这里调 activateSession，
    // 于是"纯读一条会话"也会把整份 jsonl resume 成活跃 chat：状态点变绿、内存常驻、关掉后
    // 还要等 2 分钟才回收——而它只是为了算图片占了几个字节（本仓库有 51MB 的会话）。
    if (!projectPath) return { ok: false, error: "会话未加载" };
    try {
      const stats = await readSessionImageStats(projectPath, sessionId, this.contextImageCache);
      return stats ? { ok: true, ...stats } : { ok: false, error: "会话未加载" };
    } catch {
      return { ok: false, error: "会话加载失败" };
    }
  }

  /** Proactive cleanup; no user turn is rewound. */
  async removeContextImages(sessionId: string, selectedEntryIds: string[], projectPath?: string): Promise<ImageMutationResult> {
    if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId)) return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    this.mutatingSessions.add(sessionId);
    let rollback: { session: AgentSession; leaf: string | null } | null = null;
    try {
      let chat = this.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.activateSession(sessionId, projectPath);
          chat = this.findActiveChat(sessionId);
        } catch {
          return { ok: false, error: "会话加载失败" };
        }
      }
      const session = chat?.session;
      if (!session) return { ok: false, error: "会话未加载" };
      if (this.isSessionRunning(sessionId) || session.isCompacting) return { ok: false, error: "当前回答或压缩尚未结束，请稍后再整理" };
      const selected = new Set(selectedEntryIds);
      if (selected.size === 0 || selected.size !== selectedEntryIds.length) return { ok: false, error: "请至少选择一条历史图片消息" };
      const projection = session.sessionManager.buildSessionProjection();
      const candidates = contextImageEntries(projection.entries);
      const chosen = candidates.filter((entry) => selected.has(entry.entryId));
      if (chosen.length !== selected.size) return { ok: false, error: "图片记录已变化，请重新打开整理窗口" };
      rollback = { session, leaf: session.sessionManager.getLeafId() };
      for (const candidate of chosen) {
        const entry = projection.entries.find((item) => item.sourceEntry.id === candidate.entryId)!;
        const content = contentWithoutImages((entry.messages[0] as { content?: unknown }).content);
        session.sessionManager.appendContextEdit(candidate.entryId, { content: content as Array<{ type: "text"; text: string }> });
      }
      session.refreshContext();
      rollback = null;
      return { ok: true, removedBytes: chosen.reduce((total, entry) => total + entry.encodedBytes, 0), removedImages: chosen.reduce((total, entry) => total + entry.imageCount, 0) };
    } catch (error) {
      console.error("[agent] 预先整理历史图片失败:", error);
      if (rollback) {
        const restored = rollbackImageContextBranch(rollback.session, rollback.leaf);
        return restored
          ? { ok: false, error: "整理未完成，原会话已恢复，请重试" }
          : { ok: false, error: "整理未完成，请重新加载会话以核对当前内容", reloadRequired: true };
      }
      return { ok: false, error: "整理历史图片失败，请重试" };
    } finally {
      this.mutatingSessions.delete(sessionId);
    }
  }

  /** Rewind the failed turn, then persist image-only context edits before it is retried. */
  async prepareImageRetry(
    sessionId: string,
    failedEntryId: string,
    selectedEntryIds: string[],
    omitCurrentImages: boolean,
    projectPath?: string,
  ): Promise<ImageMutationResult> {
    if (this.mutatingSessions.has(sessionId) || this.startingSessions.has(sessionId)) {
      return { ok: false, error: "会话正在处理另一项操作，请稍后重试" };
    }
    this.mutatingSessions.add(sessionId);
    let rollback: { session: AgentSession; leaf: string | null } | null = null;
    try {
      let chat = this.findActiveChat(sessionId);
      if (!chat?.session && projectPath) {
        try {
          await this.activateSession(sessionId, projectPath);
          chat = this.findActiveChat(sessionId);
        } catch {
          return { ok: false, error: "会话加载失败，请重新打开后重试" };
        }
      }
      const session = chat?.session;
      if (!session) return { ok: false, error: "会话未加载，请重新打开后重试" };
      if (this.isSessionRunning(sessionId) || session.isCompacting) {
        return { ok: false, error: "当前回答或压缩尚未结束，请稍后重试" };
      }
      const mgr = session.sessionManager;
      const branch = mgr.getBranch();
      const failedIndex = branch.findIndex((entry) => entry.id === failedEntryId && entry.type === "message" && entry.message.role === "user");
      if (failedIndex < 0) return { ok: false, error: "失败的提问已不在当前对话分支上" };
      const laterUser = branch.slice(failedIndex + 1).some((entry) => entry.type === "message" && entry.message.role === "user");
      if (laterUser) return { ok: false, error: "此后已有新提问，请重新打开会话后整理图片" };
      const selected = new Set(selectedEntryIds);
      if ((!omitCurrentImages && selected.size === 0) || selected.size !== selectedEntryIds.length) {
        return { ok: false, error: "请选择历史图片，或改为按文件路径重试" };
      }
      // Preview the branch that rewind will expose. A later SDK compaction may currently hide
      // older images; counting today's projection would miss images restored by the rewind.
      const SM = await getSessionManagerClass();
      const preview = SM.inMemory(mgr.getCwd(), undefined, [mgr.getHeader()!, ...branch.slice(0, failedIndex)]);
      const projection = preview.buildSessionProjection();
      const candidates = contextImageEntries(projection.entries);
      const chosen = candidates.filter((entry) => selected.has(entry.entryId));
      if (chosen.length !== selected.size) return { ok: false, error: "图片记录已变化，请重新打开整理窗口" };
      const replacements = chosen.map((candidate) => {
        const projected = projection.entries.find((entry) => entry.sourceEntry.id === candidate.entryId)!;
        return { candidate, content: contentWithoutImages((projected.messages[0] as { content?: unknown }).content) };
      });
      rollback = { session, leaf: mgr.getLeafId() };
      const rewind = await this.rewindBranchTo(session, failedEntryId);
      if (!rewind.ok) {
        rollback = null;
        return rewind;
      }
      for (const { candidate, content } of replacements) {
        mgr.appendContextEdit(candidate.entryId, { content: content as Array<{ type: "text"; text: string }> });
      }
      session.refreshContext();
      rollback = null;
      return {
        ok: true,
        removedBytes: chosen.reduce((total, entry) => total + entry.encodedBytes, 0),
        removedImages: chosen.reduce((total, entry) => total + entry.imageCount, 0),
      };
    } catch (error) {
      console.error("[agent] 整理历史图片失败:", error);
      if (rollback) {
        const restored = rollbackImageContextBranch(rollback.session, rollback.leaf);
        return restored
          ? { ok: false, error: "整理未完成，原会话已恢复，请重试" }
          : { ok: false, error: "整理未完成，请重新加载会话以核对当前内容", reloadRequired: true };
      }
      return { ok: false, error: "整理历史图片失败，请重试" };
    } finally {
      this.mutatingSessions.delete(sessionId);
    }
  }


// ── Chat（长生命周期会话） ─────────────────────────

  /**
   * 发送聊天消息。如果 resumeSessionId 对应的会话已活跃 → 继续在该 session 上 prompt；
   * 否则创建新会话。
   */
  async sendMessage(
    projectPath: string,
    message: string,
    resumeSessionId: string | null,
    permissionMode: string | undefined,
    _mainWindow: BrowserWindow | undefined,
    model?: string,
    isDesigner?: boolean,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    thinkingLevel?: string,
    systemPayload?: SystemMessagePayload,
    /** 前端发起发送的 tab id(透传回 chat-session 广播,前端精确绑定 tab,防多新 tab 错配) */
    tabId?: string,
    collaborationModeIds?: string[],
    memoryMode?: import("../../shared/memory").MemoryMode,
    /** Host-only durable creation handoff, before publishing identity or starting a turn. */
    onSessionReady?:()=>void,
    sandboxDraftKey?: string,
    sandboxStatusToOrigin?: (data: { sessionId: string; tabId?: string; state: import("./sandbox/windows-session-prewarm").WindowsPreparationStatus; error?: string; preparationId: string }) => void,
    attachTurn?: SessionTurnAttachment,
    /** Host preflight for a device-bound session after asynchronous admission. */
    validateBoundTarget?: () => void,
    draftOutputMode?: OutputMode,
  ): Promise<{ chatId: string; sessionId: string }> {
    if (resumeSessionId) {
      await waitForSessionPermissionTransition(resumeSessionId);
      await this.findActiveChat(resumeSessionId)?.permissionRetirement;
    }
    this.assertAcceptingWork();
    validateBoundTarget?.();
    const resolvedPath = path.resolve(resolveHome(projectPath));
    if (resumeSessionId) {
      const active = attachTurn && this.findActiveChat(resumeSessionId);
      if (active && (active.projectPath !== resolvedPath || (active.session && active.session.sessionId !== resumeSessionId))) {
        throw new Error("目标会话不属于本次项目。");
      }
      if (active && (this.closingChats.has(active.chatId) || active.manualCompactionDone)) throw new ConversationBusyError();
      if (this.startingSessions.has(resumeSessionId)) throw new ConversationBusyError();
      if (this.mutatingSessions.has(resumeSessionId)) {
        throw new Error("会话正在处理另一项操作，请稍后重试");
      }
      this.startingSessions.add(resumeSessionId);
    }
    let finishSend!: () => void;
    const sending = new Promise<void>(resolve => { finishSend = resolve; });
    this.pendingSends.set(sending, resolvedPath);
    try {
      const ready=onSessionReady ?? creationSessionReady({finishCreation:(...args)=>finishCreationOwnership(this.store,...args)},resolvedPath,resumeSessionId,systemPayload);
      const handoff=()=>{if(ready)ready();else releaseCreationOwnership(this.store,resolvedPath);};
      const availableModes = getConversationConfig().modes;
      const fixedModes = resumeSessionId ? readCache(resumeSessionId)?.collaborationModeIds ?? (isDesigner || sessionAgentTypes.get(resumeSessionId) === "designer" ? [UI_DESIGN_MODE_ID] : []) : undefined;
      if(resumeSessionId && collaborationModeIds !== undefined){
        const requested=new Set(collaborationModeIds),saved=new Set(fixedModes);
        if(requested.size!==saved.size || [...requested].some(id=>!saved.has(id)))throw new Error("协作模式仅可在创建会话前选择");
      }
      if(resumeSessionId && readCache(resumeSessionId)?.collaborationModeIds===undefined)writeCache(resumeSessionId,{collaborationModeIds:fixedModes,collaborationModesLocked:true});
      const requestedModes = resumeSessionId ? undefined : collaborationModeIds?.filter(id => availableModes.some(mode => mode.id === id));
      // 无项目时 cwd 是 workspace 兜底目录——确保存在(不存在则 Pi 会话创建失败)
      if (!fs.existsSync(resolvedPath)) {
        if (validateBoundTarget) throw new Error("目标会话的项目目录已不可用。");
        fs.mkdirSync(resolvedPath, { recursive: true });
      }

      // 已有活跃会话 → 直接用
      if (resumeSessionId) {
        await this.activationPromises.get(resumeSessionId)?.catch(() => null);
        this.assertAcceptingWork();
        const inFlight = this.findActiveChat(resumeSessionId);
        if (inFlight?.promptDone && this.activePromptSessions.has(resumeSessionId)) {
          // sendMessage 是新回合入口；运行中的插话走单独的 steer IPC。
          // 等上轮完整结算（含预处理期的补中止），避免两个 prompt 抢同一会话。
          const settled = await waitForAbortSettlement(Promise.resolve(), inFlight.promptDone, ABORT_SETTLEMENT_TIMEOUT_MS);
          if (!settled) throw new Error("上一轮仍未结束，请稍后重试");
        }
        validateBoundTarget?.();
        // Windows mode changes are committed separately. A queued message may
        // still carry a snapshot from a renderer that hasn't received the change.
        if (process.platform === "win32") permissionMode = readCache(resumeSessionId)?.permissionMode ?? permissionMode;
        if (permissionMode) {
          const previous = readCache(resumeSessionId)?.permissionMode;
          const before = normalizePermissionMode(previous);
          const after = normalizePermissionMode(permissionMode);
          if (before !== after) {
            writeCache(resumeSessionId, { permissionMode });
            if (isPermissionModeTightening(previous, permissionMode)) await this.revokeElevatedExecution(resumeSessionId);
            if (before === "full" || after === "full") {
              const active = this.findActiveChat(resumeSessionId);
              if (active) await this.killChat(active.chatId);
            } else if (before === "readonly") {
              this.schedulePermissionToolRebuild(resumeSessionId);
            }
          }
        }
        const existing = this.findActiveChat(resumeSessionId);
        if (existing?.rebuildToolsOnNextMessage && existing.session && !existing.session.isStreaming) {
          await disposePiSession(existing.session);
          this.activeChats.delete(existing.chatId);
          console.log(`[agent] 重建会话工具集 ${resumeSessionId}`);
        }
        // 按需激活的历史操作会话（minimal，无工具/系统提示）不能用于对话——丢弃后用完整配置重建
        else if (existing?.minimal) {
          if (existing.session) await disposePiSession(existing.session);
          this.activeChats.delete(existing.chatId);
          console.log(`[agent] 丢弃按需激活的会话 ${existing.chatId}，按完整配置重建`);
        } else if (existing && existing.session) {
          // 供应商统一到全局 current（2026-10-29）：复用的会话若还绑着旧供应商（切供应商时它正在输出、
          // 或当时新供应商没有可回退的模型），发消息前必须纠正——否则请求会静默打到旧供应商
          await this.rebindToCurrentProvider(existing);
          this.assertAcceptingWork();
          // 应用思考等级(prompt 前同步设置,与新建分支一致)——前端切等级不再立即 IPC,
          // 等级统一随发送应用,消除"切等级 IPC 与发送 IPC 并发"的 SDK 竞态窗口
          if (thinkingLevel) {
            this.applyThinkingLevel(existing, thinkingLevel);
          }
          // 防卡死：isStreaming 残留但 EM 无进行中回合(超时中断等)→ 强制复位再正常发送，
          // 否则 SDK prompt() 抛 "Agent is already processing" → 消息发不出、不调 API
          if (existing.session.isStreaming && !this.activePromptSessions.has(resumeSessionId)) {
            console.warn(`[agent] sendMessage: session ${resumeSessionId} isStreaming 残留，强制复位`);
            if (!await settleSessionIdle(existing.session, ABORT_SETTLEMENT_TIMEOUT_MS)) {
              throw new Error("会话尚未停止，请稍后重试或关闭会话后重新打开");
            }
          }
          this.assertAcceptingWork();
          validateBoundTarget?.();
          if (attachTurn && this.closingChats.has(existing.chatId)) throw new ConversationBusyError();
          if (fixedModes?.includes(UI_DESIGN_MODE_ID) && normalizePermissionMode(readCache(resumeSessionId)?.permissionMode ?? permissionMode) !== "readonly") ensureDesignerTemplates(resolvedPath);
          handoff();
          this.launchPrompt(existing.session, resumeSessionId, existing.chatId, message, existing, images, systemPayload, attachTurn);
          return { chatId: existing.chatId, sessionId: existing.sessionId };
        }
      }

      // 新会话
      const chatId = `chat-${++this.chatCounter}`;
      // 恢复旧会话时优先用它自己记过的模型名（cache），在当前供应商下解析；
      // 没有记录就用当前供应商的默认模型——供应商始终跟随全局，见 getModel 注释
      const cachedModel = resumeSessionId ? readCache(resumeSessionId)?.model : undefined;
      this.assertAcceptingWork();
      const piModel = await this.getModel(this.store, cachedModel ?? model);
      this.assertAcceptingWork();
      // 恢复旧会话也一样要解析到模型：解析不到就不能拿 JSONL 里的旧模型顶上——
      // 那是旧供应商的模型，会把请求发回去（供应商已统一为全局 current）
      if (!piModel) {
        throw new Error(resumeSessionId ? "当前供应商没有可用模型，请在设置里配置" : "未配置 AI 模型，请在设置中配置 API");
      }

      const modeIds = requestedModes ?? (resumeSessionId
        ? fixedModes!
        : [...new Set([...availableModes.filter(mode => mode.defaultEnabled).map(mode => mode.id), ...(isDesigner ? [UI_DESIGN_MODE_ID] : [])])]);

      // 新会话用临时 ID（子代理工具绑定它），真实 sessionId 在 createPiSession 返回后更新
      const newSessionId = randomUUID();
      writeCache(resumeSessionId ?? newSessionId, { collaborationModeIds: modeIds, ...(resumeSessionId ? { collaborationModesLocked: true } : draftOutputMode ? { outputMode: draftOutputMode } : {}) });
      let lastPromptWarning: string | undefined;
      const getConversationSettings = () => {
        const config = getConversationConfig();
        if (config.warning && config.warning !== lastPromptWarning) broadcast("conversation:changed", config);
        lastPromptWarning = config.warning;
        const cached = readCache(resolveParentSessionId(resumeSessionId ?? newSessionId));
        const blocks = conversationPromptBlocks(cached?.collaborationModeIds ?? modeIds, config, cached?.outputMode);
        return blocks;
      };

      // 前端权限模式 → 写入会话缓存：canUseTool 每次调用实时读 readCache(sessionId)。
      // 前端在发首条消息前切的模式写的是 __new_xxx 临时缓存，主进程的 sessionId 是 randomUUID，
      // 读不到 → 新会话首条消息前切的「完全访问」会被忽略（一直按标准跑）。随发送落盘修正。
      if (permissionMode && !(process.platform === "win32" && resumeSessionId && readCache(resumeSessionId)?.permissionMode)) {
        const cacheId = resumeSessionId ?? newSessionId;
        const previousMode = readCache(cacheId)?.permissionMode;
        writeCache(resumeSessionId ?? newSessionId, { permissionMode });
        if (isPermissionModeTightening(previousMode, permissionMode)) {
          await this.revokeElevatedExecution(cacheId);
        }
      }

      if (memoryMode && !resumeSessionId) writeCache(newSessionId, { memoryMode });
      if (this.memoryOwner === "desktop" && !systemPayload) {
        this.memory.prepareWorkspace(resumeSessionId ?? newSessionId, resolvedPath);
      }
      // 创建期间的维护可能清掉尚无SDK日志的临时缓存，保留已接受的初始选择用于真实身份落盘。
      let creationCache = resumeSessionId ? null : readCache(newSessionId);
      const readCreationCache = () => {
        const current = readCache(resumeSessionId ?? newSessionId);
        if(!resumeSessionId && current)creationCache=current;
        return current ?? creationCache;
      };

      // 新建与恢复会话统一注入工具（历史实现恢复分支留空 → 恢复会话无子代理与产品工具、无权限控制）
      const { tools: extraTools, canUseTool, inlineChatPages } = await this.buildExtraTools(
        resolvedPath,
        resumeSessionId ?? newSessionId,
        chatId,
      );

      const projectInteractive = inlineChatPages && this.memoryOwner==="desktop"
        ? ()=>!this.shuttingDown
        : undefined;

      // 后台 shell 退出 → 结果注入主会话(临时 ID 解析为真实 ID,同 task 委派)
      // 每条 shell 通知都开回合让 Mint 回应:shell 命令是独立工作(无批次关联),
      // 退出通知 = 该工作的最终通知,对应 agent 单任务委派=汇总必回应的原则
      // (命令跑得久,退出时回合已结束;不开回合则 Mint 永远不会读到并回应)
      const shellExitInject = (shell: BackgroundShell): void => {
        const sid = resolveParentSessionId(resumeSessionId ?? newSessionId);
        this.injectSystemMessage(sid, formatShellResult(shell), "shell", { triggerTurn: true });
      };

      // 命令输出出现「需要人操作」信号(按键/输入提示) → 立即注入所属会话。
      //
      // triggerTurn 必须为 false：这条只是给用户看的交接，不是命令结果。
      // 终端交互不应单独触发模型回合，
      // 结果以退出通知为准。
      const shellHumanActionInject = (_command: string, action: HumanAction): void => {
        const sid = resolveParentSessionId(resumeSessionId ?? newSessionId);
        this.injectSystemMessage(sid, formatHumanAction(action), "human-action");
      };

      // 会话创建+登记与权限提交共用一把互斥锁（session-permission-gate.withSessionCreationLock）：
      // await loader.reload() 内部「模块 import → 工厂执行」没有可插入检查的同步点，主防线是把
      // 「创建+登记」与「切档提交」串行化——创建期间到达的提交排队到登记之后，
      // schedulePermissionToolRebuild 一定能找到会话安排关闭（waitForIdle 后 killChat，不打断输出），
      // 不再出现「提交落在 reload 中途、既无法撤销已执行的工厂、关闭安排又落空」的窗口。
      // buildSession 内的实时门禁与下方 createWithPermissionGate 是锁失效时的纵深防御。
      const chat = await withSessionCreationLock(async (): Promise<ActiveChat> => {
        this.assertAcceptingWork();
        const createSessionWithMode = async (modeForCreation: string | undefined): Promise<AgentSession> => {
          this.assertAcceptingWork();
          let registeredEmpty: {id:string;title:string} | undefined;
          if (resumeSessionId) {
            const sessions = await listPiSessions(resolvedPath);
            this.assertAcceptingWork();
            validateBoundTarget?.();
            const found = sessions.filter(s => s.id === resumeSessionId);
            const info = found[0];
            const draft = !info ? findProjectSessionDraft(resumeSessionId,resolvedPath) : undefined;
            if (attachTurn && !draft && (found.length !== 1 || !info || path.resolve(info.cwd) !== resolvedPath)) {
              throw new Error("目标会话已变化，无法恢复这次代发。");
            }
            if (info) {
              return resumePiSession({
                creationKind: systemPayload?.details.kind,
                cwd: resolvedPath,
                agentDir: this.getAgentDir(),
                // 总是按当前供应商解析（JSONL 里记的是旧供应商/旧模型，直接沿用会把请求发回去）
                model: piModel ?? undefined,
                thinkingLevel: thinkingLevel as Parameters<typeof resumePiSession>[0]["thinkingLevel"],
                store: this.store,
                resumeSessionFile: info.path,
                systemPrompt: this.buildSystemPrompt(resolvedPath),
                getConversationSettings,
                canReadMemory: () => this.memory.canRead(resumeSessionId),
                getMemoryReference: (prompt, revision) => this.memory.reference(this.memoryContext(resumeSessionId, resolvedPath), prompt, revision),
                deliveryMode: "conversation",
                inlineChatPages, projectInteractive,
                extraTools,
                canUseTool,
                permissionMode: modeForCreation,
                sandboxDraftKey,
                onSandboxPreparation: (sessionId, state, error, preparationId) => {
                  const data = { sessionId, state, error, preparationId };
                  broadcast("agent:sandbox-preparation", data);
                  sandboxStatusToOrigin?.({ ...data, tabId });
                },
                executionOwner: resumeSessionId,
                onUiPrompt: (waiting, manager) => this.onExtensionPrompt(resumeSessionId, waiting, manager),
                getPermissionMode: () => readCache(resolveParentSessionId(resumeSessionId))?.permissionMode,
                onExtensionError: (error) => broadcast("pi-extension:error", error),
                onShellExit: shellExitInject,
                onShellHumanAction: shellHumanActionInject,
              });
            }
            if (draft) registeredEmpty = { id:draft.id, title:readTitles()[draft.id] ?? draft.title };
            else console.warn(`[agent] resume NOT found: ${resumeSessionId} (共 ${sessions.length} 个会话)——将新建会话`);
          }
          return createPiSession({
            creationKind: systemPayload?.details.kind,
            cwd: resolvedPath,
            agentDir: this.getAgentDir(),
            model: piModel ?? undefined,
            store: this.store,
            registeredEmpty,
            systemPrompt: this.buildSystemPrompt(resolvedPath),
            getConversationSettings,
            canReadMemory: () => this.memory.canRead(registeredEmpty?.id ?? newSessionId),
            getMemoryReference: (prompt, revision) => this.memory.reference(this.memoryContext(registeredEmpty?.id ?? newSessionId, resolvedPath), prompt, revision),
            deliveryMode: "conversation",
            inlineChatPages, projectInteractive,
            extraTools,
            canUseTool,
            permissionMode: modeForCreation,
            sandboxDraftKey,
            onSandboxPreparation: (sessionId, state, error, preparationId) => {
              const data = { sessionId, state, error, preparationId };
              broadcast("agent:sandbox-preparation", data);
              sandboxStatusToOrigin?.({ ...data, tabId });
            },
            executionOwner: registeredEmpty?.id ?? newSessionId,
            onUiPrompt: (waiting, manager) => this.onExtensionPrompt(registeredEmpty?.id ?? newSessionId, waiting, manager),
            getPermissionMode: () => readCache(resolveParentSessionId(registeredEmpty?.id ?? newSessionId))?.permissionMode,
            onExtensionError: (error) => broadcast("pi-extension:error", error),
            onShellExit: shellExitInject,
            onShellHumanAction: shellHumanActionInject,
          });
        };
        // 创建期间权限收紧的纵深防御（正常时序下提交已被锁推迟到登记之后）：
        // 若锁外路径（或未来回归）让 standard 在创建中生效，登记前复核并按收紧后的模式重建。
        const session: AgentSession = await createWithPermissionGate<AgentSession>({
          initialMode: readCreationCache()?.permissionMode ?? permissionMode,
          readLiveMode: () => readCreationCache()?.permissionMode,
          create: createSessionWithMode,
          dispose: (stale) => disposePiSession(stale),
          onStale: () => console.warn(`[agent] 会话创建期间权限从完全访问收紧，弃用已建会话重建 ${resumeSessionId ?? newSessionId}`),
        });
        if(this.shuttingDown){await session.abort();await disposePiSession(session);this.assertAcceptingWork();}
        try {
          validateBoundTarget?.();
        } catch (error) {
          await disposePiSession(session);
          throw error;
        }

        // 注册临时 ID → 真实 ID 映射：task 委派创建时解析,按真实 ID 建子会话目录
        if (!resumeSessionId) {
          registerSessionIdMapping(newSessionId, session.sessionId);
          // 会话缓存迁移：首条消息前 sendMessage 把权限模式/思考等级落盘在临时 key（newSessionId），
          // 而 canUseTool 解析到真实 sid 后、前端补写前读的是真实 key——这里同步迁移，消除竞态窗口
          const tmp = readCreationCache();
          const migrate: Record<string, unknown> = {collaborationModeIds:modeIds,collaborationModesLocked:true};
          if (session.model) migrate.model = session.model.id;
          if (tmp?.permissionMode !== undefined) migrate.permissionMode = tmp.permissionMode;
          if (tmp?.thinkingLevel !== undefined) migrate.thinkingLevel = tmp.thinkingLevel;
          if (tmp?.memoryMode !== undefined) migrate.memoryMode = tmp.memoryMode;
          if (tmp?.outputMode !== undefined) migrate.outputMode = tmp.outputMode;
          writeCache(session.sessionId, migrate);
        }

        const created: ActiveChat = {
          chatId,
          sessionId: resumeSessionId ?? session.sessionId,
          tempSessionId: resumeSessionId ? undefined : newSessionId,
          session,
          abortController: new AbortController(),
          projectPath: resolvedPath,
          agentType: undefined,
          systemTitle: systemPayload && !resumeSessionId
            ? (SYSTEM_KIND_TITLES[systemPayload.details.kind as string] ?? "系统消息")
            : undefined,
          assistantUuid: randomUUID(),
          eventBuffer: [],
          compactCount: 0,
          // 会话绑定供应商（缺省用全局当前），供「按模型思考等级」查表
          provider: session.model?.provider,
          currentModel: session.model?.id,
        };

        if (modeIds.includes(UI_DESIGN_MODE_ID) && normalizePermissionMode(readCache(resumeSessionId ?? newSessionId)?.permissionMode ?? permissionMode) !== "readonly") {
          if (resolvedPath) {
            // 种子模板/品牌库播种
            ensureDesignerTemplates(resolvedPath);
          }
        }

        this.activeChats.set(chatId, created);
        return created;
      });
      const session = chat.session as AgentSession; // 锁内刚创建并登记，必不为空

      try{this.assertAcceptingWork();handoff();}
      catch(error){
        try{await this.killChat(chatId);}
        finally{if(!resumeSessionId){deleteCache(newSessionId);if(chat.sessionId!==newSessionId)deleteCache(chat.sessionId);}}
        throw error;
      }

      // 旧版会话可能没有 EM 缓存。以 SDK 从 JSONL 恢复出的真值补建缓存，之后 UI 才能
      // 显示并显式传递会话选择；首次恢复绝不能先用全局默认覆盖这两个值。
      if (resumeSessionId) {
        writeCache(resumeSessionId, {
          ...(session.model ? { model: session.model.id } : {}),
          thinkingLevel: session.thinkingLevel,
        });
        if (session.model) {
          // 必须带上 provider：恢复时会按当前供应商重解析模型，UI 的供应商显示要一起跟上
          broadcast("agent:model-changed", { sessionId: resumeSessionId, provider: session.model.provider, model: session.model.id });
        }
        this.broadcastThinkingLevel(chat);
      }

      // 记录 agent 类型
      if (chat.agentType && chat.sessionId) {
        sessionAgentTypes.set(chat.sessionId, chat.agentType);
        saveSessionTypes(sessionAgentTypes);
      }

      // 广播 session_id（前端需要）；projectPath 供前端校验会话归属（旁路 workspace 会话不绑项目空 tab）
      if (chat.sessionId) {
        broadcast("agent:chat-session", { chatId, sessionId: chat.sessionId, tabId, projectPath: chat.projectPath });
      }

      // 设置思考级别（在 prompt 前同步设置，避免竞态）
      if (thinkingLevel) {
        this.applyThinkingLevel(chat, thinkingLevel);
      }

      // 发起第一轮对话
      this.launchPrompt(session, chat.sessionId, chatId, message, chat, images, systemPayload, attachTurn);

      return { chatId, sessionId: chat.sessionId };
    } finally {
      this.pendingSends.delete(sending);
      finishSend();
      if (resumeSessionId) this.startingSessions.delete(resumeSessionId);
    }
  }

  findActiveChat(sessionId: string): ActiveChat | undefined {
    for (const [, chat] of this.activeChats) {
      // 双键匹配：子代理工具绑定的 EM 临时 ID（tempSessionId）与对外 Pi 真实 ID（sessionId）
      if (chat.sessionId === sessionId || chat.tempSessionId === sessionId) return chat;
    }
    return undefined;
  }

  /** Attach a user-selected observer to the active turn without sending a new prompt. */
  observeCurrentTurn(projectPath: string, sessionId: string, attach: SessionTurnAttachment): void {
    const chat = this.findActiveChat(sessionId);
    const session = chat?.session, done = chat?.promptDone, controller = chat?.abortController;
    if (!chat || !session || !done || !controller || chat.projectPath !== path.resolve(projectPath)) throw new Error("目标会话当前没有可跟进的回合。");
    const owns = () => this.findActiveChat(sessionId) === chat && chat.session === session && chat.abortController === controller;
    const live = () => owns() && !controller.signal.aborted && this.isSessionRunning(sessionId) && !this.closingChats.has(chat.chatId);
    if (!live()) throw new Error("目标会话当前没有可跟进的回合。");
    const detach = attach(session,{owns,live,stop:() => {
      if (!live()) throw new Error("原执行已经结束。");
      return this.abort(chat.chatId);
    }});
    void done.then(() => detach(controller.signal.aborted), () => detach(true))
      .catch(error => console.error("[agent] observed turn receipt failed", error));
  }

  /** The startup sweep can rewrite an old JSONL only when nobody owns its session manager. */
  canPruneTurnChangeHistory(sessionId: string): boolean {
    return !this.shuttingDown && !this.findActiveChat(sessionId)
      && !this.startingSessions.has(sessionId) && !this.activationPromises.has(sessionId) && !this.mutatingSessions.has(sessionId);
  }

  /** 会话是否有进行中的回合。
   *  判据是 EM 自己的 activePromptSessions 而不是 SDK 的 session.isStreaming——后者在超时中断
   *  等异常路径上会残留 true（见 promptAndBridge/steer 处的残留复位），拿它当运行态会误报。 */
  isSessionRunning(sessionId: string): boolean {
    const chat = this.findActiveChat(sessionId);
    return !!chat && this.activePromptSessions.has(chat.sessionId);
  }

  /** 会话状态（IPC agent:chatStatus 与远程快照共用）。
   *  实时从运行态推导，不缓存成字段：缓存字段没有维护点，历史实现里它恒为 "idle"，
   *  远程快照据此判定永远空闲（手机重开会话看不到运行中）。 */
  getChatStatus(sessionId: string): "running" | "idle" {
    return this.isSessionRunning(sessionId) ? "running" : "idle";
  }

  /** 忙碌态查询（渲染层忙碌态兜底的「主进程为准」）：渲染层的 busy 由事件推演，事件丢失或
   *  登记未清时会卡在忙碌态，这里给一个可以随时问的真相源。
   *
   *  - busy 用 isSessionRunning 而不是裸 activePromptSessions.has：前者把 id 归一到 chat.sessionId，
   *    且会话已被回收时判空闲——残留登记配着已回收的会话会让界面永远卡住，正是本兜底要救的场景。
   *  - 压缩计入 busy：手动压缩是空闲起跑，activePromptSessions 里没有它，而界面此刻是忙碌态
   *    （compacting 事件置位）→ 不计入的话兜底会在压缩中途把界面误清成空闲，而「停止」按钮
   *    正是取消长压缩的入口（SDK abort() 内含 abortCompaction）。SDK 的两条压缩路径都在 finally 里
   *    复位 isCompacting，压缩挂死时点「停止」也能把 abort 传进去，不会变成新的卡死路径。
   *  - sdkIdle 只用于日志/排查，不参与判定（它的取值语义见 SDK agent-session 的 isIdle：
   *    无运行中回合且无压缩）。 */
  getBusyState(sessionId: string): import("../../shared/agent-status").AgentBusyState {
    const chat = this.findActiveChat(sessionId);
    return {
      busy: this.isSessionRunning(sessionId) || chat?.session?.isCompacting === true,
      running: this.isSessionRunning(sessionId),
      // 会话未加载（无活实例）时取真：主进程没有它的 SDK 会话＝必然空闲。该字段不进判定，取值不影响行为
      sdkIdle: chat?.session?.isIdle ?? true,
      chatId: chat?.chatId,
      compacting: chat?.session?.isCompacting === true,
      waiting: chat?.waitingForUser === true,
      pendingAsks: getPendingAskSnapshots(chat?.sessionId ?? sessionId),
    };
  }

  async waitForConversationIdle(sessionId: string, signal: AbortSignal): Promise<void> {
    while (true) {
      signal.throwIfAborted();
      const chat = this.findActiveChat(sessionId);
      const closing = chat && this.closingChats.get(chat.chatId);
      if (closing) {
        await cancellable(closing, signal);
        continue;
      }
      if (this.startingSessions.has(sessionId) && this.pendingSends.size) {
        await cancellable(Promise.race(this.pendingSends.keys()), signal);
        continue;
      }
      if (chat?.manualCompactionDone) {
        await cancellable(chat.manualCompactionDone, signal);
        continue;
      }
      if (!this.getBusyState(sessionId).busy) return;
      const completion = chat?.promptDone ?? chat?.session?.waitForIdle();
      if (!completion) throw new Error("无法核对目标会话的当前回合。");
      await cancellable(completion, signal);
    }
  }

  trackScheduledUpdate(sessionId: string, mark: () => void): () => void {
    this.scheduledUpdates.set(sessionId, mark);
    return () => {
      if (this.scheduledUpdates.get(sessionId) === mark) this.scheduledUpdates.delete(sessionId);
    };
  }

  private bufferEvent(key: string, event: PiChatEvent, eventSequence: number): void {
    let buf = this.streamBuffer.get(key);
    if (!buf) {
      buf = [];
      this.streamBuffer.set(key, buf);
    }
    buf.push({ ...event, eventSequence });
    if (buf.length > 500) buf.splice(0, buf.length - 500);
  }

  getBufferedStream(sessionId: string): unknown[] {
    const events: unknown[] = this.streamBuffer.get(sessionId) ?? [];
    this.streamBuffer.delete(sessionId);
    const chat = this.findActiveChat(sessionId);
    if (chat) {
      const chatEvents = this.streamBuffer.get(chat.chatId) ?? [];
      this.streamBuffer.delete(chat.chatId);
      events.push(...chatEvents);
    }
    return events;
  }

  /** 远程终端快照读取：不消费缓冲，避免影响桌面渲染进程恢复。 */
  peekBufferedStream(sessionId: string): unknown[] {
    const events: unknown[] = [...(this.streamBuffer.get(sessionId) ?? [])];
    const chat = this.findActiveChat(sessionId);
    if (chat) events.push(...(this.streamBuffer.get(chat.chatId) ?? []));
    return events;
  }

  /** 按模型名（可选指定供应商）解析运行时 Model 对象；找不到返回 null（不触发运行时重建） */
  private async resolveModelByName(modelName: string, providerId?: string): Promise<Model<any> | null> {
    const { getModelRuntime } = await import("./pi-init");
    const runtime = await getModelRuntime(this.store);
    const providers = this.store.getSettings().apiProviders;
    // 会话级切换:指定供应商优先(设置中切供应商时联动传入);缺省用全局 current
    const activeId = providerId ? (await getNativeConfig(this.store)).resolveProviderId(providerId) : providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    if (!activeCfg || !activeId) return null;
    const provider = activeId;
    return (runtime.getModel(provider, modelName) as Model<any>) ?? null;
  }

  async optimizePrompt(prompt: string, modelName: string | undefined, thinkingLevel: ThinkingLevelValue, signal: AbortSignal): Promise<string> {
    const { getModelRuntime } = await import("./pi-init");
    const model = modelName ? await this.resolveModelByName(modelName) : await getActiveModel(this.store);
    if (!model) throw new Error("No AI model configured.");
    const runtime = await getModelRuntime(this.store);
    return completePromptOptimization(runtime, model, prompt, thinkingLevel, signal);
  }

  /** 会话热切模型并广播前端（手动切换与 skill model 字段共用收口——前端 chatModel 显示与 session-cache 持久化都依赖此广播） */
  private async applySessionModel(chat: ActiveChat, model: Model<any>, modelName: string, thinkingLevel?: string): Promise<void> {
    await chat.session!.setModel(model as any);
    this.memory.frontActivity();
    chat.pendingModel = undefined;
    chat.currentModel = modelName;
    chat.provider = model.provider;
    writeCache(chat.sessionId, { model: modelName, ...(thinkingLevel ? { thinkingLevel } : {}) });
    broadcast("agent:model-changed", { sessionId: chat.sessionId, model: modelName, provider: model.provider });
    // SDK 切模型时已按全局默认推导过等级(可能把 max 压成 off)。
    // 用本会话用户选过的等级恢复,并回传实际生效值
    const requested = thinkingLevel ?? chat.thinkingLevel;
    if (requested) this.applyThinkingLevel(chat, requested);
    else this.broadcastThinkingLevel(chat);
    // 立即重报使用率:窗口/输出是模型定义的一部分,改了模型参数后若不重报,
    // 聊天页的圆环会一直停在旧窗口算出的百分比上(要等下一条消息才刷新)。
    // 传入模型自身窗口值兜底——刚 setModel 时会话 usage 可能还没更新
    this.broadcastContextUsage(chat, model.contextWindow);
  }

  /**
   * 上报当前上下文使用率(圆环数据源):percentage 为 null 时前端显示「—」。
   * 窗口值优先取会话实时 usage,取不到则用刚绑定的 Model.contextWindow 兜底——
   * 刚 setModel / 压缩后尚无新回复时 usage 可能为空,少了兜底就不上报,圆环会停在旧窗口。
   */
  private broadcastContextUsage(chat: ActiveChat, fallbackWindow?: number, windowOnly = false): void {
    try {
      const usage = chat.session?.getContextUsage?.();
      const window = usage?.contextWindow ?? fallbackWindow;
      if (!window) return;
      // windowOnly:只更新窗口(percent 传 undefined = 前端保持原百分比)——
      // 无 usage 可算时传 null 会把圆环清成「—」,反而像回退
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId,
        percentage: windowOnly ? undefined : (usage?.percent ?? null),
        totalTokens: usage?.tokens ?? 0,
        maxTokens: window,
      });
      console.log(`[agent] 上下文窗口上报 ${window}${usage?.contextWindow ? "" : "（来自模型定义兜底）"} · chat=${chat.chatId}`);
    } catch { /* 会话状态异常时不上报,下次消息会再报 */ }
  }

  /** 供应商配置变更后重建活跃会话的模型对象。
   *  模型定义在会话创建时绑定（sendMessage 对已有会话直接复用 session），配置改动（能力声明/模型列表）
   *  对已开会话默认不生效——这里按会话当前模型名重新解析并 setModel，使改动对新老会话都即时生效。
   *  输出中的会话跳过：避免打断当前回合，该会话下次发消息前仍用旧对象。 */
  hasActiveAutomaticRun(): boolean {
    return [...this.activeChats.values()].some(chat => chat.session?.model?.api === "pi-virtual" && chat.session.model.id === AUTO_MODEL_ID && this.activePromptSessions.has(chat.sessionId));
  }

  async refreshActiveSessionsModel(): Promise<void> {
    const { getModelRuntime } = await import("./pi-init");
    await getModelRuntime(this.store);
    // 未绑定模型的会话(还没发过消息)用激活供应商的默认模型解析——
    // 否则改了参数要等该会话真正创建后才生效,用户看到的是「必须重启」
    const providers = this.store.getSettings().apiProviders;
    const activeId = providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    const fallbackModel = activeCfg?.model ?? "";

    for (const [, chat] of this.activeChats) {
      const bound = chat.pendingModel?.provider ?? chat.session?.model?.provider ?? chat.provider;
      const modelName = bound && bound !== activeId ? fallbackModel
        : chat.pendingModel?.id || chat.currentModel || fallbackModel;
      // 供应商恒为全局 current：切供应商要让**全部会话**跟着走（2026-10-29 定），
      // 不再用会话自己绑定的 provider（那会让旧会话继续打旧供应商）
      const providerId = activeId ?? undefined;
      if (!modelName) {
        console.log(`[agent] 刷新会话模型跳过 chat=${chat.chatId}（无模型可解析）`);
        continue;
      }
      let model = await this.resolveModelByName(modelName, providerId);
      // 会话原模型在新供应商里不存在（切了供应商）→ 用新供应商的默认模型，而不是保留旧模型
      if (!model && fallbackModel && modelName !== fallbackModel) model = await this.resolveModelByName(fallbackModel, providerId);
      if (!model && modelName === AUTO_MODEL_ID) model = await getActiveModel(this.store);
      if (!model) {
        console.log(`[agent] 刷新会话模型失败: 运行时查不到 ${modelName}`);
        continue;
      }
      if (!chat.session) {
        // 会话未创建:只把新窗口推给前端(不动百分比——没有 usage 可算,清空反而误导)
        console.log(`[agent] 会话 ${chat.chatId} 未创建，仅上报窗口 ${model.contextWindow}`);
        this.broadcastContextUsage(chat, model.contextWindow, true);
        continue;
      }
      if (this.activePromptSessions.has(chat.sessionId)) {
        console.log(`[agent] 刷新会话模型跳过 chat=${chat.chatId}（正在输出中），仅上报窗口`);
        this.broadcastContextUsage(chat, model.contextWindow, true);
        if (activeId && (chat.pendingModel || bound !== activeId)) {
          chat.pendingModel = { provider: activeId, id: model.id };
        }
        // 标记待补刷新:该会话回合结束后会自动重绑(见 promptAndBridge finally)
        this._deferredRefreshNeeded = true;
        continue;
      }
      // 落盘/广播一律用**实际解析到的模型 id**：切供应商后旧模型名解析不到、落到新供应商默认模型时，
      // 若仍写旧名，界面会显示 gpt 而请求实际是 deepseek-chat（正是要修的那类不一致）
      console.log(`[agent] 会话 ${chat.chatId} 重新绑定模型 ${model.id} 窗口=${model.contextWindow}`);
      await this.applySessionModel(chat, model, model.id);
    }
  }

  /** 压缩后上报使用率。
   *  优先用 SDK compaction_end 事件里的 estimatedTokensAfter（压缩完成时已算好的估算值）——
   *  getContextUsage 在「压缩后尚无新回复」时故意返回 percent null（压缩前的 usage 不可信），
   *  只用它拿 contextWindow 并兼作估算值缺失时的兑底（此时 UI 显示「—」，等下一条回复才刷新）。 */
  private broadcastPostCompactionUsage(chat: ActiveChat, estimatedAfter?: number): void {
    const usage = chat.session?.getContextUsage();
    const contextWindow = usage?.contextWindow ?? 0;
    if (typeof estimatedAfter === "number" && estimatedAfter > 0 && contextWindow > 0) {
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId, percentage: (estimatedAfter / contextWindow) * 100,
        totalTokens: estimatedAfter, maxTokens: contextWindow,
      });
      return;
    }
    if (usage) {
      broadcast("agent:context-usage", {
        sessionId: chat.sessionId, chatId: chat.chatId, percentage: usage.percent ?? null,
        totalTokens: usage.tokens ?? 0, maxTokens: usage.contextWindow,
      });
    }
  }

  /**
   * 按「原义匹配 → 向上找 → 向下找」把期望等级落到模型实际支持的档位：
   *   1. 模型支持该档 → 直接用（原义匹配）
   *   2. 不支持 → 向上找：第一个不低于它的可用档（选了思考档就不会落到「关闭」）
   *   3. 向上没有（所选已超出模型能力）→ 向下找：低于它的可用档中最高的一档（顶格）
   *   4. 都没有 → off
   */
  private resolveEffectiveLevel(session: AgentSession | null, requested: string): string {
    let available: string[] = [];
    try { available = (session as any)?.getAvailableThinkingLevels?.() ?? []; } catch { available = []; }
    // 判定规则与渲染层共用（app/shared/thinking-levels.ts），避免两边结果不一致
    return resolveThinkingLevel(requested, available);
  }

  /** 应用思考等级并回传实际生效值与该模型支持的档位（前端按回传值显示） */
  private applyThinkingLevel(chat: ActiveChat, level: string): void {
    const effective = this.resolveEffectiveLevel(chat.session, level);
    chat.thinkingLevel = effective;
    try { chat.session?.setThinkingLevel(effective as any); }
    catch (e) { console.warn("[agent] setThinkingLevel 失败:", (e as Error).message); }
    this.broadcastThinkingLevel(chat);
  }

  /** 回传生效等级 + 该模型支持的等级列表(聊天页据此只展示可用档位) */
  private broadcastThinkingLevel(chat: ActiveChat): void {
    try {
      const effective = (chat.session as any)?.thinkingLevel;
      if (!effective) return;
      let available: string[] | undefined;
      try { available = (chat.session as any)?.getAvailableThinkingLevels?.(); } catch { available = undefined; }
      broadcast("agent:thinking-level-changed", {
        sessionId: chat.sessionId, level: effective, available,
      });
    } catch { /* 读取失败不阻塞 */ }
  }

  /**
   * 查询会话当前生效的思考等级 + 该模型支持的等级列表。
   * 用途：打开已有会话时前端立即按模型收敛下拉——广播只在切模型/发消息时触发,
   * 只靠广播的话,刚打开会话、还没发消息前下拉仍是完整 7 档。
   */
  /**
   * 按模型 ID 直接算出支持的思考等级（不依赖会话是否创建）。
   * 打开会话、新建会话、下拉切模型时都能立即收敛档位列表。
   */
  async getModelThinkingSupport(modelId: string): Promise<string[] | null> {
    if (!modelId) return null;
    try {
      // 优先用运行时 Model 的 thinkingLevelMap：用户在模型管理里声明的档位应优先于官方值，
      // 按已配置供应商逐个查该模型（不再用静态表近似匹配猜同族）。
      // 不用 SDK 的 getSupportedThinkingLevels：pi-ai 是 ESM-only，主进程 CJS bundle require 不到它
      const { getModelRuntime } = await import("./pi-init");
      const { supportedThinkingLevelsOfSpec, getStaticModelSpec } = await import("./pi-init-static");
      const runtime = await getModelRuntime(this.store);
      const providers = this.store.getSettings().apiProviders;
      const entries = Object.entries(providers?.configs ?? {});
      // 激活供应商优先：同一 modelId 在多家供应商都存在（网关转售同名模型）时，
      // 应取当前会话真正在用的那家，否则档位会跟着别家能力走
      const ordered = providers?.current
        ? [...entries.filter(([id]) => id === providers.current), ...entries.filter(([id]) => id !== providers.current)]
        : entries;
      for (const [configId] of ordered) {
        const providerId = configId;
        const model = runtime.getModel(providerId, modelId);
        if (model) return supportedThinkingLevelsOfSpec(model as unknown as Record<string, any>);
      }
      // 运行时里没有该模型（未保存的新条目 / 已删除）→ 静态表精确匹配兜底，未知返回 null（前端按全部档位）
      return supportedThinkingLevelsOfSpec(getStaticModelSpec(modelId));
    } catch { return null; }
  }

  getThinkingInfo(sessionId: string): { level?: string; available?: string[] } | null {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return null;
    try {
      const level = (chat.session as any)?.thinkingLevel as string | undefined;
      let available: string[] | undefined;
      try { available = (chat.session as any)?.getAvailableThinkingLevels?.(); } catch { available = undefined; }
      return { level, available };
    } catch { return null; }
  }

  /**
   * 供应商统一到全局 current 的兜底：会话仍绑着别的供应商时按当前供应商重绑。
   *
   * 切供应商触发的 refreshActiveSessionsModel 会跳过「正在输出」的会话，新供应商没有可回退模型时
   * 也会跳过；这些会话下一次发消息前必须过这里，否则请求仍会打到旧供应商（2026-10-29 定的规则）。
   */
  private async rebindToCurrentProvider(chat: ActiveChat): Promise<void> {
    const current = this.store.getSettings().apiProviders?.current ?? undefined;
    const bound = (chat.session as unknown as { model?: { provider?: string } } | null)?.model?.provider;
    if (!current || !bound || (bound === current && !chat.pendingModel)) return;
    const target = chat.pendingModel?.provider === current ? chat.pendingModel.id
      : this.store.getSettings().apiProviders?.configs[current]?.model;
    const model = await this.getModel(this.store, target);
    if (!model) throw new Error(`当前供应商 ${current} 没有可用模型，请先在设置里配置`);
    await this.applySessionModel(chat, model, model.id);
    console.log(`[agent] 重绑会话 ${chat.chatId}：${bound} → ${current}/${model.id}`);
  }

  /**
   * 切换会话模型——**只影响该会话**，不动全局默认模型（用户 2026-10-29 定）。
   * 供应商恒为全局 current；模型在当前供应商下不存在时抛错，由渲染层提示并回滚显示，不再静默失败。
   */
  async setModel(sessionId: string, modelName: string, thinkingLevel?: string): Promise<void> {
    const current = this.store.getSettings().apiProviders?.current ?? undefined;
    const model = await this.resolveModelByName(modelName, current);
    if (!model) throw new Error(`模型不可用：${modelName}，请检查供应商配置`);
    const chat = this.findActiveChat(sessionId);
    // 会话未激活（应用重启后还没建立 session）：写进缓存，下一次发送/恢复时按它解析
    if (!chat?.session) {
      writeCache(sessionId, { model: modelName, ...(thinkingLevel ? { thinkingLevel } : {}) });
      this.memory.frontActivity();
      return;
    }
    await this.applySessionModel(chat, model, modelName, thinkingLevel);
  }

  /** skill frontmatter `model` 字段触发的会话级切换；模型不存在降级忽略（不重建运行时，返回 false 由调用方说明） */
  private async switchModelForSkill(sessionId: string, modelName: string): Promise<boolean> {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return false;
    const model = await this.resolveModelByName(modelName);
    if (!model) return false;
    await this.applySessionModel(chat, model, modelName);
    return true;
  }

  async killChat(chatId: string): Promise<void> {
    const closing = this.closingChats.get(chatId);
    if (closing) return closing;
    const chat = this.activeChats.get(chatId);
    if (!chat) return;
    if (this.mutatingSessions.has(chat.sessionId)) throw new Error("会话正在处理另一项操作，请稍后重试");
    this.mutatingSessions.add(chat.sessionId);
    const work = (async () => {
      // Callers may delete the transcript after closing. Only confirm closure once
      // preflight, abort and final SDK writes have actually settled.
      const stopped = await this.abort(chatId, { clearQueue: true });
      if (stopped.stopTimedOut) throw new Error("会话尚未停止，已保留会话，请稍后重试");
      this.activeChats.delete(chatId);
      this.cancelReclaim(chat.sessionId);
      if (chat.session) await disposePiSession(chat.session);
      clearPendingAsks(chat.sessionId);
      // 会话已关，没人再读这份补看缓冲——留着等于把工具结果正文永久压在内存里
      this.streamBuffer.delete(chat.sessionId);
      this.streamBuffer.delete(chatId);
      broadcast("agent:chat-closed", { sessionId: chat.sessionId });
    })().finally(() => {
      this.closingChats.delete(chatId);
      this.mutatingSessions.delete(chat.sessionId);
    });
    this.closingChats.set(chatId, work);
    return work;
  }

  /** 按 sessionId 立即结束会话（删除会话前收尾；用户明确操作，不做延迟回收） */
  async killSession(sessionId: string): Promise<void> {
    const chat = this.findActiveChat(sessionId);
    if (chat) await this.killChat(chat.chatId);
  }

  /** 关闭 tab 后的会话回收记录(按 sessionId 防重复) */
  private reclaims = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * 上下文图片统计的磁盘读缓存（键 = 会话文件路径，mtime 变化即失效）。
   *
   * 解析本身搬到了 `session-image-stats`（只读磁盘、够不到 activateSession）；
   * 缓存留在这里是为了随 AgentService 一起回收，不引入模块级全局状态。
   */
  private contextImageCache: SessionImageStatsCache = new Map();

  /** 关闭标签后保留两分钟；运行中的回合、委派和后台命令完成后才回收。 */
  reclaimChat(sessionId: string): void {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return;
    if (this.reclaims.has(sessionId)) return;
    const timer = setTimeout(() => this.finishReclaim(sessionId), 2 * 60 * 1000);
    this.reclaims.set(sessionId, timer);
  }

  cancelReclaim(sessionId: string): void {
    const t = this.reclaims.get(sessionId);
    if (t) {
      clearTimeout(t);
      this.reclaims.delete(sessionId);
    }
  }

  private finishReclaim(sessionId: string): void {
    this.cancelReclaim(sessionId);
    const chat = this.findActiveChat(sessionId);
    if (!chat) return;
    if (isSessionOpenElsewhere(sessionId)) {
      // Other windows/phones may later leave without issuing this tab's reclaim call.
      this.reclaims.set(sessionId, setTimeout(() => this.finishReclaim(sessionId), 30_000));
      return;
    }
    const owned = getOwnedSessionIds(sessionId);
    const busy = this.isSessionRunning(sessionId) || !!chat.promptDone || !!chat.session?.isCompacting
      || getRunningDelegations(sessionId).length > 0
      || backgroundShellRegistry.list().some(shell => !!shell.sessionId && owned.has(shell.sessionId));
    if (busy) {
      this.reclaims.set(sessionId, setTimeout(() => this.finishReclaim(sessionId), 5_000));
      return;
    }
    void this.killChat(chat.chatId).catch(error => {
      console.warn(`[agent] 延后回收未完成，保留会话：session=${sessionId}`, error);
    });
  }

  onSessionRenamed(sessionId: string): void {
    const chat = this.findActiveChat(sessionId);
    if (chat) {
      chat.systemTitle = undefined;
    }
  }

  /** 获取会话统计（token 消耗、费用等）——活跃会话走内存，磁盘会话直接读 JSONL */
  async getSessionStats(sessionId: string, projectPath?: string): Promise<Record<string, unknown> | null> {
    // 1. 活跃会话：直接用 Pi 的 getSessionStats
    const chat = this.findActiveChat(sessionId);
    if (chat?.session) {
      try {
        const stats = chat.session.getSessionStats();
        // 子 Agent（委派）的调用不在主会话 transcript 里，token 要一并汇总（见 readSubagentEntries）
        const subagentEntries = await this.readSubagentEntries(stats.sessionId, projectPath);
        const sub = sumUsage(subagentEntries);
        return {
          sessionId: stats.sessionId, sessionFile: stats.sessionFile,
          userMessages: stats.userMessages, assistantMessages: stats.assistantMessages,
          toolCalls: stats.toolCalls, totalMessages: stats.totalMessages,
          tokens: {
            input: stats.tokens.input + sub.input,
            output: stats.tokens.output + sub.output,
            cacheRead: stats.tokens.cacheRead + sub.cacheRead,
            cacheWrite: stats.tokens.cacheWrite + sub.cacheWrite,
            total: stats.tokens.total + sub.input + sub.output + sub.cacheRead + sub.cacheWrite,
          },
          contextUsage: stats.contextUsage,
        };
      } catch { /* fall through to disk read */ }
    }

    // 2. 磁盘会话：直接读 JSONL 统计
    if (!projectPath) return null;
    try {
      const { listPiSessions, getPiSessionDir } = await import("./pi-session");
      const { getSessionManagerClass } = await import("./pi-sdk");
      const resolved = path.resolve(resolveHome(projectPath));
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (!info) return null;

      const SM = await getSessionManagerClass();
      const mgr = SM.open(info.path, getPiSessionDir(resolved), resolved);
      const entries = mgr.getEntries();

      let userMessages = 0, assistantMessages = 0, toolCalls = 0, totalMessages = 0;

      // 消息计数只看主会话（界面上的「用户消息/AI 回复/工具调用」是主会话的语义）；
      // token 与费用走 sumUsage（含 usage 条目、压缩/分支摘要与子 Agent），口径对齐 SDK
      for (const entry of entries) {
        if (entry.type !== "message") continue;
        totalMessages++;
        const msg = entry.message as unknown as { role?: string; content?: Array<{ type?: string }> };
        if (msg.role === "user") userMessages++;
        else if (msg.role === "assistant") {
          assistantMessages++;
          for (const block of msg.content ?? []) {
            if (block.type === "toolCall") toolCalls++;
          }
        }
      }

      // token 走 sumUsage（含 usage 条目、压缩/分支摘要与子 Agent），口径对齐 SDK
      const subagentEntries = await this.readSubagentEntries(sessionId, projectPath);
      const usageTotals = sumUsage([...entries, ...subagentEntries] as UsageEntry[]);
      return {
        sessionId, sessionFile: info.path,
        userMessages, assistantMessages, toolCalls, totalMessages,
        tokens: {
          input: usageTotals.input, output: usageTotals.output,
          cacheRead: usageTotals.cacheRead, cacheWrite: usageTotals.cacheWrite,
          total: usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
        },
      };
    } catch (e) {
      console.error("[agent] getSessionStats disk read failed:", e);
      return null;
    }
  }

  /** 读取主会话同名目录及旧会话 ID 目录中的子 Agent 日志。
   *
   *  委派出去的子会话是独立 transcript（task/executor.ts 的 runSubagents），其 token 消耗
   *  不在主会话里——不汇总它们，弹窗数字会系统性偏低（2026-09-26 用户对比账单时发现）。 */
  private async readSubagentEntries(sessionId: string, projectPath: string | undefined): Promise<UsageEntry[]> {
    if (!projectPath) return [];
    try {
      const { getSessionManagerClass } = await import("./pi-sdk");
      const { getPiSessionDir } = await import("./pi-session");
      const resolved = path.resolve(resolveHome(projectPath));
      const sessionDir = getPiSessionDir(resolved);
      const SM = await getSessionManagerClass();
      const parentFile = SM.findById(resolved, sessionId, sessionDir) ?? undefined;
      const directories = projectSubagentDirectories(sessionDir, sessionId, parentFile);
      const entries: UsageEntry[] = [], seen = new Set<string>();
      for (const directory of directories) {
        if (!fs.existsSync(directory)) continue;
        for (const name of fs.readdirSync(directory)) {
          if (!name.endsWith(".jsonl")) continue;
          const child = SM.open(path.join(directory, name), directory, resolved);
          const id = child.getSessionId();
          if (seen.has(id)) continue;
          seen.add(id);
          entries.push(...(child.getEntries() as UsageEntry[]));
        }
      }
      return entries;
    } catch (error) {
      // 兜底：读不到子会话就只统计主会话（宁可偏小，也不能让统计整个失败）
      console.error("[agent] 子 Agent 会话读取失败，仅统计主会话:", error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  // ── Pi 原生支持的操作 ─────────────────────────────

  /** 独立续聊不启动主会话回合，也不创建或完成委派。 */
  async followUpSubagent(cwd: string, parentId: string, id: string, text: string, checkProject: () => void, stream?: (event: import("./event-bridge").PiChatEvent) => void, files?: import("../../shared/subagent-history").SubagentUpload[], delivery?: "steer" | "followUp"): Promise<void> {
    this.assertAcceptingWork();
    if (delivery) {
      const { parentSubagents } = await import("./subagent-history");
      const scope = await parentSubagents(cwd, parentId, checkProject);
      this.assertAcceptingWork();
      return scope.followUp(id, text, this.store, undefined, stream, files, delivery);
    }
    const parentSettings = () => {
      const session = this.findActiveChat(parentId)?.session;
      if (!session?.model) return undefined;
      return { model: session.model.id, provider: session.model.provider, thinking: session.thinkingLevel };
    };
    const key = JSON.stringify([cwd, parentId, id]);
    if (this.childTurns.has(key)) throw new Error("子代理仍在执行中。");
    // Reserve before discovery: a stop arriving while Pi is loading must not be lost.
    const controller = new AbortController();
    const done = (async () => {
      const { parentSubagents } = await import("./subagent-history");
      if (controller.signal.aborted) return;
      const scope = await parentSubagents(cwd, parentId, checkProject, parentSettings);
      if (!controller.signal.aborted) await scope.followUp(id, text, this.store, controller, stream, files);
    })();
    this.childTurns.set(key, { controller, done, cwd });
    try { await done; } finally { this.childTurns.delete(key); }
  }

  stopSubagentFollowUp(cwd: string, parentId: string, id: string): void {
    this.childTurns.get(JSON.stringify([cwd, parentId, id]))?.controller.abort();
  }

  /** 停止委派中的单个任务(ProcessBar 点击停止) */
  async stopDelegationTask(delegationId: string, taskIndex: number): Promise<void> {
    // 来源记 user：此入口来自前端按钮(渲染层点停止 → IPC),停止通知文案按此显示「已由用户中止」
    abortTask(delegationId, taskIndex, "user");
    broadcast("agent:delegation-count", getRunningSummary());
  }

  /**
   * 刷新/重连后委派快照(agent:delegations IPC)：返回某会话名下运行中委派的完整状态(含任务行)。
   *
   * 渲染层刷新(Cmd+R)后委派卡片状态随事件流丢失,主进程任务仍在跑——渲染层启动时
   * 拉此快照播种缺失卡片。委派记录没有 chatId(只有 parentSessionId/tempParentSessionId),
   * 而委派事件按 chatId 过滤 → join activeChats 反查 chatId 一并返回:播种后渲染层凭它
   * 绑定 chatId 门卫,后续委派进度事件才能恢复实时更新(否则刷新后卡片成静态快照)。
   * 只含运行中的委派:已完成/中止的走「结果注入会话历史」,前端按 delegation-count 对账清除残留。
   */
  getRunningDelegationsSnapshot(sessionId: string): RunningDelegationSnapshotItem[] {
    const records = getRunningDelegations(sessionId);
    if (records.length === 0) return [];
    // join activeChats 反查 chatId(sessionId 双键匹配,与 findActiveChat 一致)
    let chatId: string | undefined;
    for (const [, chat] of this.activeChats) {
      if (chat.sessionId === sessionId || chat.tempSessionId === sessionId) {
        chatId = chat.chatId;
        break;
      }
    }
    return records.map((r) => ({
      delegationId: r.delegationId,
      chatId,
      startedAt: r.startedAt,
      tasks: r.tasks.map((t, i) => ({
        index: i,
        agent: "subagent",
        task: t.task,
        // 标题回退与 delegation-init 广播一致(播种与实时初始化构建同款任务行)
        title: t.title || (t.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60),
        description: t.description,
        prompt: t.prompt,
        status: r.taskStatuses[i] ?? ("pending" as TaskStatus),
        sessionFile: r.childSessionFiles[i],
      })),
    }));
  }

  async steer(sessionId: string, text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<void> {
    // 插话 = 软打断：Mint 响应新消息,运行中的子 Agent 继续后台执行（对齐 cc 实测行为）
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return;
    if (this.closingChats.has(chat.chatId)) throw new Error("会话正在关闭，请稍后重试");
    // 会话实际空闲时 steer 只入队不落盘(Pi agent core 的 steering 队列仅在回合循环内消费,
    // 空闲入队永不投递→"消息发出去了但 SDK 没落盘没响应")→ 改走正常发送路径
    if (!chat.session.isStreaming) {
      this.launchPrompt(chat.session, chat.sessionId, chat.chatId, text, chat, images);
      return;
    }
    // isStreaming=true 但 EM 无进行中回合 → SDK 残留（如超时中断后 isStreaming 未复位，
    // 实际回合已死）→ 强制 abort 复位，再走正常发送，避免消息入队永不消费
    if (!this.activePromptSessions.has(sessionId)) {
      console.warn(`[agent] steer: session ${sessionId} isStreaming 残留(无进行中回合)，强制复位`);
      if (!await settleSessionIdle(chat.session, ABORT_SETTLEMENT_TIMEOUT_MS)) {
        throw new Error("会话尚未停止，请稍后重试或关闭会话后重新打开");
      }
      this.launchPrompt(chat.session, chat.sessionId, chat.chatId, text, chat, images);
      return;
    }
    await chat.session.steer(text, images as any);
  }

  /**
   * 注入系统消息（委派完成/后台 shell 通知）
   * **唯一落盘入口——用前先自问：这份内容在会话里还有别的载体吗？**
   *   有（如摘要已在 compaction 条目里）→ 不该走这里：去让显示层渲染那条已有记录，
   *   否则同一份内容会存两遍，每轮请求都多带一遍（用户明确要求：不重复落盘）。
   *   没有（委派/后台命令结果只以事件形式存在）→ 才注入。
   * 默认 triggerTurn: false——立即落盘 + 立即 message_start/end 事件,不开回合。
   * 通知独立即时显示(按完成时序),不等待回合、不挂靠消息;Mint 回合由
   * 后续消息/活动驱动,通知已在上下文中自然读到。
   * opts.triggerTurn: true 用于委派收尾的汇总通知——开回合让 Mint 自动响应总结
   * (最后一条通知,无后续排队;委派过程通知保持 false 即时显示不打断)。
   */
  injectSystemMessage(sessionId: string, text: string, kind: SystemMessageKind = "delegation", opts?: { triggerTurn?: boolean; children?: DelegationChild[] }): void {
    if(this.shuttingDown)return;
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session || this.closingChats.has(chat.chatId)) return;
    if (chat.compactionNotifications) {
      chat.compactionNotifications.items.push({ text, kind, children: opts?.children });
      chat.compactionNotifications.wake ||= opts?.triggerTurn === true;
      return;
    }
    // content 保留 [系统消息] 前缀(模型侧识别);结构身份走 customType/kind(JSONL/事件/前端)
    // 第二段按 kind 取标签——非委派消息不该顶着「Agent执行结果」抬头(单一来源见 SYSTEM_MESSAGE_LABELS)
    const payload = systemMessage(kind, `[系统消息]-[${SYSTEM_MESSAGE_LABELS[kind]}]\n${text}`, { startsExecution: false, ...(opts?.children && { subagents: opts.children }) });
    const running = this.activePromptSessions.has(chat.sessionId);
    // A stopped run has already cleared its steering queue. Keep late results as history only.
    if (opts?.triggerTurn && !(running && chat.abortController.signal.aborted)) {
      if (running) {
        if (chat.session.isStreaming) {
          // The existing bridge owns this run; SDK queues the message into that same run.
          void chat.session.sendCustomMessage(payload, { triggerTurn: true }).catch(e => {
            console.error("[agent] queued system message failed:", e);
          });
        } else {
          // Settlement/title work may still own the prompt registration. Start the next
          // bridge only after its finally block releases it, avoiding two owners of one run.
          const signal = chat.abortController.signal;
          void chat.promptDone?.then(() => {
            if (!signal.aborted && this.findActiveChat(sessionId) === chat) this.injectSystemMessage(sessionId, text, kind, opts);
          });
        }
      } else {
        this.launchPrompt(chat.session, chat.sessionId, chat.chatId, "", chat, undefined, payload);
      }
      return;
    }
    // A live prompt already owns the stream bridge. Only idle notifications need a temporary one.
    const unsub = running ? undefined : chat.session.subscribe((event: AgentSessionEvent) => {
      try {
        bridgeSessionEvents(event, {
          onEvent: (ev) => {
            // 不开回合的通知注入（triggerTurn:false）：过滤回合边界事件——
            // SDK 对 custom 消息也 emit turn_start，前端收到会 setBusy 且无 turn_end 清除
            // （custom 注入无真实回合），导致状态栏残留「正在请求」。通知只需 custom_event 气泡
            if (ev.type === "turn_start" || ev.type === "turn_end") return;
            ev.sessionId = sessionId;
            ev.chatId = chat.chatId;
            const sharedEvent = eventWithoutImageData(ev);
            const sent = broadcastEvent("agent:stream", sharedEvent, ev);
            this.bufferEvent(sessionId, sharedEvent, sent.sequence);
          },
        });
      } catch (e) {
        console.error("[agent] system message bridge error:", e);
      }
    });
    try {
      // Pi treats an omitted triggerTurn as steering while streaming.
      void chat.session.sendCustomMessage(payload, { triggerTurn: false })
        .catch(e => console.error("[agent] sendCustomMessage failed:", e));
    } finally {
      // Pi appends idle notifications synchronously. Release before the next queued item.
      unsub?.();
    }
  }

  private flushCompactionNotifications(chat: ActiveChat, session: AgentSession): void {
    const pending = chat.compactionNotifications;
    if (!pending) return;
    const wake = pending.wake && !pending.stopped;
    // Pi splits steering and history-only messages into different queues. A
    // multi-message wake must wait for the owning bridge to settle, otherwise
    // a later history-only notice can overtake the trigger at a turn boundary.
    if (wake && pending.items.length > 1 && this.activePromptSessions.has(chat.sessionId)) return;
    chat.compactionNotifications = undefined;
    if (chat.session !== session || this.findActiveChat(chat.sessionId) !== chat) return;
    // Idle Pi appends synchronously. Start one run only after its full input is
    // available, keeping each notification and its original metadata separate.
    for (const [index, item] of pending.items.entries()) {
      try {
        this.injectSystemMessage(chat.sessionId, item.text, item.kind, {
          children: item.children, triggerTurn: wake && index === pending.items.length - 1,
        });
      } catch (error) { console.error("[agent] queued notification failed:", error); }
    }
  }

  getChatQueue(sessionId: string) {
    return [
      ...this.chatQueue.list(sessionId),
      ...(this.nativeFollowUps.get(sessionId) ?? []).map(item => ({
        id: item.id, text: item.text.trim(), nativeFollowUp: true as const,
        filenames: [...item.attaches.map(file => file.name), ...(item.reference ? [item.reference.name] : [])],
      })),
    ];
  }

  enqueueNativeFollowUp(sessionId: string, draft: ChatQueueSubmission): Promise<boolean> {
    const submission = (this.nativeFollowUpSubmissions.get(sessionId) ?? Promise.resolve(false))
      .catch(() => false).then(async () => {
        const chat = this.findActiveChat(sessionId);
        if (!chat?.session?.isStreaming || this.shuttingDown || this.closingChats.has(chat.chatId)
          || chat.abortController.signal.aborted || !this.activePromptSessions.has(chat.sessionId)) return false;
        if (chat.agentType && chat.agentType !== "mint") return this.enqueueChatMessage(sessionId, draft);
        const session = chat.session;
        const signal = chat.abortController.signal;
        let count = session.getFollowUpMessages().length;
        let accepted = false;
        const unsubscribe = session.subscribe(event => {
          if (event.type !== "queue_update") return;
          const after = event.followUp.length;
          if (after > count && !accepted) {
            if (signal.aborted) {
              // The SDK may still be inside an async input hook when Stop clears its queues.
              // Its queue_update is synchronous, before the underlying enqueue completes.
              queueMicrotask(() => {
                if (chat.abortController.signal === signal && signal.aborted) session.clearQueue();
              });
              return;
            }
            accepted = true;
            const item = { ...draft, id: randomUUID(), projectPath: chat.projectPath };
            const rows = this.nativeFollowUps.get(sessionId) ?? [];
            rows.push(item);
            this.nativeFollowUps.set(sessionId, rows);
            this.publishChatQueue(sessionId);
          }
          count = after;
        });
        try {
          const disposition = await session.followUp(draft.prompt, draft.images);
          return accepted || disposition === "handled";
        } finally { unsubscribe(); }
      });
    this.nativeFollowUpSubmissions.set(sessionId, submission);
    const clean = () => {
      if (this.nativeFollowUpSubmissions.get(sessionId) === submission) this.nativeFollowUpSubmissions.delete(sessionId);
    };
    void submission.then(clean, clean);
    return submission;
  }

  private deliverNativeFollowUp(sessionId: string, chatId: string, remaining: number): void {
    const rows = this.nativeFollowUps.get(sessionId);
    if (!rows?.length) return;
    // Native queue_update has already removed the delivered message, before message_start.
    if (remaining >= rows.length) return;
    const delivered = rows.shift()!;
    if (!rows.length) this.nativeFollowUps.delete(sessionId);
    this.publishQueuedBubble(sessionId, chatId, delivered);
    this.publishChatQueue(sessionId);
  }

  private publishQueuedBubble(sessionId: string, chatId: string, item: QueuedChatMessage): void {
    const { text, attaches, assetContext } = item;
    const event = {
      type: "user_message", sessionId, chatId, text: text.trim(), timestamp: Date.now(),
      details: { messageId: item.id, queuedDraft: { attaches: attaches.map(({ dataUrl: _image, ...file }) => file), assetContext } },
    };
    // Desktop retains previews; remote clients only receive metadata.
    broadcast("agent:stream", event, { ...event, details: { messageId: item.id, queuedDraft: { attaches, assetContext } } });
  }

  private publishChatQueue(sessionId: string): void {
    broadcast("agent:chat-queue", { sessionId, items: this.getChatQueue(sessionId) });
  }

  enqueueChatMessage(sessionId: string, message: ChatQueueSubmission): boolean {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session || this.shuttingDown || this.closingChats.has(chat.chatId)
      || chat.abortController.signal.aborted || !this.activePromptSessions.has(chat.sessionId)) return false;
    this.chatQueue.add(chat.sessionId, chat.projectPath, message);
    this.publishChatQueue(chat.sessionId);
    return true;
  }

  async actOnQueuedMessage(sessionId: string, id: string, action: ChatQueueAction): Promise<ChatQueueDraft | boolean> {
    if (action === "guide") {
      const item = this.chatQueue.reserve(sessionId, id);
      if (!item) return false;
      await this.dispatchQueuedMessage(sessionId, item, true);
      return true;
    }
    const item = this.chatQueue.take(sessionId, id);
    if (!item) return false;
    this.publishChatQueue(sessionId);
    if (action === "delete") return true;
    const { text, attaches, assetContext, reference } = item;
    return { text, attaches, assetContext, reference };
  }

  private advanceChatQueue(sessionId: string): void {
    if (this.shuttingDown) return;
    const item = this.chatQueue.reserve(sessionId);
    if (!item) return;
    void this.dispatchQueuedMessage(sessionId, item, false).catch(error => {
      console.warn("[agent] Could not dispatch queued message", error);
    });
  }

  private async dispatchQueuedMessage(sessionId: string, item: QueuedChatMessage, guide: boolean): Promise<void> {
    this.publishChatQueue(sessionId);
    const check = () => {
      if (!this.chatQueue.owns(sessionId, item)) throw new Error("Queued message was removed.");
    };
    const markDelivered = (chatId: string) => {
      if (!this.chatQueue.settle(sessionId, item, true)) return;
      this.publishQueuedBubble(sessionId, chatId, item);
      this.publishChatQueue(sessionId);
    };
    try {
      check();
      const chat = this.findActiveChat(sessionId);
      if (chat && chat.projectPath !== item.projectPath) throw new Error("Queued message belongs to a different project.");
      if (guide && chat?.session?.isStreaming && this.activePromptSessions.has(sessionId)) {
        await this.steer(sessionId, item.prompt, item.images);
        markDelivered(chat.chatId);
        return;
      }
      await this.sendMessage(
        item.projectPath, item.prompt, sessionId, undefined, undefined, undefined, undefined, item.images,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        () => {
          markDelivered(this.findActiveChat(sessionId)?.chatId ?? "");
          return () => {};
        },
        check,
      );
    } finally {
      if (this.chatQueue.settle(sessionId, item, false)) this.publishChatQueue(sessionId);
    }
  }

  /** 按需恢复会话为活跃 chat（重启后未发过消息的会话不在 activeChats——压缩/撤回等操作需要）。
   *  最小恢复：只加载历史 + 模型，不注入工具/系统提示、不发起对话；返回 chatId。 */
  async activateSession(sessionId: string, projectPath: string): Promise<string | null> {
    this.assertAcceptingWork();
    const existing = this.findActiveChat(sessionId);
    if (existing?.session) return existing.chatId;
    if (this.startingSessions.has(sessionId)) return null; // 完整会话正在启动，不能并行创建最小实例
    const pending = this.activationPromises.get(sessionId);
    if (pending) return pending;
    const activation = this.activateSessionInner(sessionId, projectPath);
    this.activationPromises.set(sessionId, activation);
    try {
      return await activation;
    } finally {
      if (this.activationPromises.get(sessionId) === activation) this.activationPromises.delete(sessionId);
    }
  }

  private async activateSessionInner(sessionId: string, projectPath: string): Promise<string | null> {
    const sessions = await listPiSessions(projectPath);
    this.assertAcceptingWork();
    const info = sessions.find((s) => s.id === sessionId);
    if (!info) {
      console.warn(`[agent] 按需激活失败:未找到会话 ${sessionId}（${projectPath}）`);
      return null;
    }
    const cached = readCache(sessionId);
    const piModel = await this.getModel(this.store, cached?.model);
    this.assertAcceptingWork();
    // 历史编辑操作（撤回/移出上下文）不应因原供应商已删除而无法打开会话。
    // SDK 的 summarize:false 树导航可在无模型会话上运行；真正重发时再由 sendMessage 校验模型。
    const session = await resumePiSession({
      cwd: projectPath,
      agentDir: this.getAgentDir(),
      model: piModel ?? undefined,
      store: this.store,
      resumeSessionFile: info.path,
      deliveryMode: "conversation",
      permissionMode: "standard",
      onExtensionError: (error) => broadcast("pi-extension:error", error),
    });
    if (this.shuttingDown) {
      try { await session.abort(); }
      finally { await disposePiSession(session); }
      this.assertAcceptingWork();
    }
    const chat: ActiveChat = {
      chatId: `chat-${++this.chatCounter}`,
      sessionId,
      session,
      minimal: true,
      abortController: new AbortController(),
      projectPath,
      currentModel: cached?.model,
      assistantUuid: randomUUID(),
      eventBuffer: [],
      compactCount: 0,
    };
    this.activeChats.set(chat.chatId, chat);
    console.log(`[agent] 按需激活会话 ${sessionId} → ${chat.chatId}`);
    return chat.chatId;
  }

  /** 手动压缩上下文 */
  async compact(sessionId: string, instructions?: string): Promise<void> {
    const chat = this.findActiveChat(sessionId);
    console.log(`[compact] sessionId=${sessionId} chat=${!!chat} session=${!!chat?.session}`);
    if (!chat?.session) throw new Error("未找到活跃会话，请重新打开会话后再试");
    if (this.startingSessions.has(sessionId) || this.startingSessions.has(chat.sessionId) || this.mutatingSessions.has(chat.sessionId) || chat.session.isCompacting) {
      throw new Error("会话正在处理另一项操作，请稍后重试");
    }
    if (this.activePromptSessions.has(chat.sessionId)) {
      if (instructions || !chat.session.model) throw new Error("当前回答尚未结束，请稍后再整理");
      chat.manualCompactPending = true;
      return;
    }
    const session = chat.session;
    chat.compactionNotifications = { items: [], wake: false, stopped: false };
    let finish!: () => void;
    chat.manualCompactionDone = new Promise<void>(resolve => { finish = resolve; });
    this.mutatingSessions.add(chat.sessionId);
    try {
      await this.compactIdleSession(chat, session, sessionId, instructions);
    } finally {
      this.mutatingSessions.delete(chat.sessionId);
      chat.manualCompactionDone = undefined;
      finish();
      this.flushCompactionNotifications(chat, session);
    }
  }

  private async compactIdleSession(chat: ActiveChat, session: AgentSession, sessionId: string, instructions?: string): Promise<void> {
    // sessionId 是远程通道的订阅过滤键（remote-terminal-service 按它判会话订阅），缺了会被丢弃
    broadcast("agent:context-summarizing", { chatId: chat.chatId, sessionId, type: "compact" });
    // 手动压缩桥接：compact() 直接调 SDK（不经 promptAndBridge 的 subscribe），
    // compaction_start/end 事件无人转发 → 前端收不到 compacted、压缩后使用率不刷新
    // （ctxPct 残留旧值）。这里临时订阅，把压缩生命周期事件桥到前端并刷新 usage。
    const unsub = session.subscribe((event: AgentSessionEvent) => {
      try {
        if (event.type === "compaction_start") {
          broadcast("agent:stream", { type: "compacting", sessionId, chatId: chat.chatId });
        } else if (event.type === "compaction_end") {
          // 区分成败:失败(带 errorMessage/无 result)也发 compaction_end——若按成功广播,
          // 前端蒙版消失且显示"已整理完毕",实际未压缩(用户感知"看似完成但没生效、无提示")
          if (!event.aborted && !event.errorMessage && event.result) {
            const summary = event.result.summary;
            broadcast("agent:stream", {
              type: "compacted", sessionId, chatId: chat.chatId,
              summary,
              ...compactionCardFields(summary),
            });
            this.broadcastPostCompactionUsage(chat, event.result.estimatedTokensAfter);
          } else if (!event.aborted && event.errorMessage) {
            // 失败:广播 error(前端红字提示),随后 catch/finally 清蒙版——不伪装成功
            console.error(`[agent] compact failed: ${event.errorMessage}`);
            broadcast("agent:stream", {
              type: "error", sessionId, chatId: chat.chatId,
              message: event.errorMessage || "上下文压缩失败，请稍后重试",
              canRetry: true, operation: "compaction",
            });
          }
          // aborted(用户中止压缩):不广播错误——按钮状态即反馈,静默收尾
          broadcast("agent:stream", { type: "compaction_finished", sessionId, chatId: chat.chatId });
        }
      } catch (e) {
        console.error("[agent] compact bridge error:", e);
      }
    });
    // 防卡死：SDK compact() 开头 await this.abort() → waitForIdle()——若 isStreaming 残留 true
    // （上个回合异常结束/超时中断后 SDK isStreaming 未复位）waitForIdle 永不返回，compact 永久挂起：
    // 无 compaction_start/end 事件、无返回——前端只看到入口日志后一切静止（对齐 sendMessage 1091 复位逻辑）
    try {
      if (session.isStreaming && !this.activePromptSessions.has(sessionId)) {
        console.warn(`[compact] session ${sessionId} isStreaming 残留，强制复位后再压缩`);
        if (!await settleSessionIdle(session, ABORT_SETTLEMENT_TIMEOUT_MS)) {
          throw new Error("会话停止等待 timed out (8s)");
        }
      }
      console.log(`[compact] 调用 SDK compact（chatId=${chat.chatId}）…`);
      await session.compact(instructions);
      console.log(`[compact] SDK compact 返回（chatId=${chat.chatId}）`);
    } catch (e) {
      const errMsg = (e as Error).message;
      // 仅停止旧会话的等待发生在 SDK 压缩前，SDK 自身的错误由事件桥转发。
      if (errMsg === "会话停止等待 timed out (8s)") {
        console.error(`[agent] compact 超时: chatId=${chat.chatId}`);
        broadcast("agent:stream", {
          type: "error", sessionId, chatId: chat.chatId,
          message: "会话尚未停止，请稍后重试或关闭会话后重新打开", canRetry: true, operation: "compaction",
        });
      } else {
        console.error(`[agent] compact failed: chatId=${chat.chatId}`, errMsg);
      }
    } finally {
      unsub();
      // 无论成败都清除蒙版(compaction_end 的 compacted 可能因 aborted/无 result 不广播)
      broadcast("agent:context-summarizing", { chatId: chat.chatId, sessionId, type: "done" });
    }
  }

  /** 切换思考级别 */
  setThinkingLevel(sessionId: string, level: string): void {
    const chat = this.findActiveChat(sessionId);
    chat?.session?.setThinkingLevel(level as any);
  }

  /** 循环切换模型 */
  async cycleModel(sessionId: string, direction: "forward" | "backward" = "forward"): Promise<void> {
    const chat = this.findActiveChat(sessionId);
    if (!chat?.session) return;
    const result = await chat.session.cycleModel(direction);
    if (result) {
      chat.currentModel = result.model.id;
      // 广播统一为 EM 注册名（activeCfg.models 列表值）——前端显示、session-cache 持久化、
      // 重启恢复 setModel 都按注册名解析；SDK id 与注册名通常一致，防御性映射防格式漂移
      broadcast("agent:model-changed", { sessionId, model: this.toEmModelName(result.model.id) });
    }
  }

  /** SDK 模型 id → EM 注册名（activeCfg.models 反向匹配；无匹配原样返回） */
  private toEmModelName(sdkId: string): string {
    const providers = this.store.getSettings().apiProviders;
    const activeCfg = providers?.current ? providers.configs?.[providers.current] : undefined;
    const models = activeCfg?.models ?? [];
    if (models.includes(sdkId)) return sdkId;
    return models.find((m) => sdkId.endsWith(m) || sdkId.includes(m)) ?? sdkId;
  }

  /** 运行时切换活跃工具集 */
  setActiveTools(sessionId: string, toolNames: string[]): void {
    const chat = this.findActiveChat(sessionId);
    chat?.session?.setActiveToolsByName(toolNames);
  }

  scheduleToolRebuild(projectPath?: string): void {
    for (const chat of this.activeChats.values()) {
      if (!projectPath || !path.relative(chat.projectPath, projectPath)) chat.rebuildToolsOnNextMessage = true;
    }
  }

  /** 只读会话创建时不会连接 MCP；放宽后在下一条消息前重建会话工具集。 */
  schedulePermissionToolRebuild(sessionId: string, closeWhenIdle = false): void {
    const chat = this.findActiveChat(sessionId);
    if (!chat) return;
    chat.rebuildToolsOnNextMessage = true;
    if (closeWhenIdle && chat.session) {
      const session = chat.session;
      const idle = process.platform === "win32" && chat.promptDone ? chat.promptDone : session.waitForIdle();
      void idle.then(async () => {
        if (this.findActiveChat(sessionId)?.session !== session || normalizePermissionMode(readCache(sessionId)?.permissionMode) === "full") return;
        if (process.platform !== "win32") {
          await this.killChat(chat.chatId);
          return;
        }
        // Keep queued messages and let a send already in flight own the rebuild.
        if (!session.isIdle || this.startingSessions.has(chat.sessionId) || this.activePromptSessions.has(chat.sessionId)
          || this.mutatingSessions.has(chat.sessionId) || this.closingChats.has(chat.chatId)) return;
        const closing = disposePiSession(session).finally(() => {
          this.activeChats.delete(chat.chatId);
          this.closingChats.delete(chat.chatId);
        });
        chat.permissionRetirement = closing;
        this.closingChats.set(chat.chatId, closing);
        await closing;
      }).catch((error) => console.error("[agent] 扩展权限切换后关闭会话失败:", error));
    }
  }

  private assertAcceptingWork(): void {
    if (this.shuttingDown) throw new Error("应用正在退出，无法启动新任务");
  }

  hasProjectWork(matches: (directory: string) => boolean, includeIdle = true): boolean {
    return this.shuttingDown
      || [...this.activeChats.values()].some(chat => matches(chat.projectPath) && (includeIdle || this.isSessionRunning(chat.sessionId) || !!chat.promptDone))
      || [...this.activeRuns.values()].some(run => matches(run.projectPath))
      || [...this.pendingSends.values()].some(matches)
      || [...this.childTurns.values()].some(turn => matches(turn.cwd))
      || hasRunningProjectDelegations(matches)
      || backgroundShellRegistry.list().some(shell => matches(shell.cwd ?? path.dirname(path.dirname(path.dirname(shell.logPath)))));
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    // 取消监听器可能同步重入shutdown，先发布同一个退出Promise。
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.shutdownPromise = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
    void this.finishShutdown().then(resolve,reject);
    return this.shutdownPromise;
  }

  private async finishShutdown(): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const turn of this.childTurns.values()) {
      turn.controller.abort();
      closing.push(turn.done.catch(() => {})); // IPC reports the original failure.
    }
    const delegationDone = new Map<string, Promise<void>>();
    const parents = new Set([...this.activeChats.values()].map(chat => chat.sessionId));
    // 父会话可能已离开activeChats，但它委派的任务仍在运行。
    for (const task of getRunningSummary().tasks) if (task.sessionId) parents.add(task.sessionId);
    for (const parent of parents) {
      const records = getRunningDelegations(parent);
      abortDelegations(parent);
      const done = Promise.all(records.map(record => record.completion)).then(() => undefined);
      delegationDone.set(parent, done);
      closing.push(done);
    }
    for (const [id, chat] of this.activeChats) {
      chat.abortController.abort();
      if (chat.session) {
        const session = chat.session, aborted = session.abort();
        closing.push(Promise.all([aborted, chat.promptDone, delegationDone.get(chat.sessionId)]).then(async () => {
          await this.waitDelegatedFileChanges(chat.sessionId);
          await disposePiSession(session);
        }));
      }
      clearPendingAsks(chat.sessionId);
      broadcast("agent:exit", { runId: id, sessionId: chat.sessionId, code: -1 });
    }
    for (const [id, run] of this.activeRuns) {
      run.abortController.abort();
      if (run.session) {
        const session = run.session, aborted = run.abortDone = session.abort();
        closing.push(run.completion
          ? Promise.all([aborted, run.completion]).then(() => undefined)
          : aborted.then(() => disposePiSession(session)));
      } else if (run.completion) closing.push(run.completion);
      broadcast("agent:exit", { runId: id, code: -1 });
    }
    this.activeRuns.clear();
    this.streamBuffer.clear();
    // 清理全部后台 shell 进程(杀进程树,防孤儿进程)
    backgroundShellRegistry.stopAll();
    closing.push(...this.pendingSends.keys());
    // 激活请求自行向调用方报告失败；退出只等待其停止创建和释放迟到实例。
    closing.push(Promise.allSettled(this.activationPromises.values()).then(() => undefined));
    if (this.memory) closing.push(this.memory.close());
    try {
      const results = await Promise.allSettled(closing);
      await this.waitDelegatedFileChanges();
      if(process.env.EASYMINT_STANDALONE!=="true"&&this.memoryOwner==="desktop")
        await (await import("./project-plugins/host")).closeProjectPlugins();
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    } finally {
      this.stopListRunningEvents?.();
      this.activeChats.clear();
    }
  }
}
