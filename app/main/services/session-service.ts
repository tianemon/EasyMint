import { miboSteerType } from "./mibo-project-source";
import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { toolMessageForUi } from "../../shared/tool-presentation";
import { parseSessionEntryTime } from "../../shared/session-time";
/**
 * Session Service — 基于 Pi SessionManager 的会话管理
 *
 * 职责：
 *  - 会话列表 / 设计会话列表
 *  - 会话消息加载
 *  - 重命名 / 删除 / 置顶 / 归档
 *
 * 元数据文件（~/.easymint/）：
 *  - pinned-sessions.json   → { sessionId: timestamp }
 *  - archived-sessions.json  → { sessionId: timestamp }
 *  - session-titles.json     → { sessionId: title }
 *  - session-types.json      → { sessionId: "mint"|"designer" }
 *
 *  ⚠️ 与 `session-pins.json` 区分：本文件的 pin 是「会话置顶」（列表排序）；
 *     `session-pins.json` 是会话内的「内容便签（Pin）」。两者互不影响，不要合并。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, rmdirSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { resolveHome, emHome } from "../utils/paths";
import { deleteCache } from "./session-cache";
import { isSafeSessionId } from "../../shared/session-id";
import { CONVERSATION_SETTINGS_MESSAGE_TYPE } from "../../shared/collaboration";
import { listPiSessions, getPiSessionDir, tryGetPiSessionDir } from "./pi-session";
import { ensureSessionManagerClass, isEmptyDirShell } from "./pi-session-dir";
import { getSessionManagerClass, type AgentSession } from "./pi-sdk";
import { droppedContextIds, imageStrippedContextIds } from "./context-edit";
import { broadcast } from "./ipc-broadcast";
import { compactionSummaryNotice } from "../../shared/prompts";
import { deleteSessionTodos } from "./session-todos";
import { removeSessionTurnChanges } from "./turn-file-change-store";
import { readSessionPreview, readSessionPreviews } from "./session-preview";
import { findProjectSessionDraft, listProjectSessionDrafts, removeProjectSessionDraft, type ProjectSessionDraft } from "./project-session-drafts";

const DATA_DIR = emHome();
const PINNED_PATH = path.join(DATA_DIR, "pinned-sessions.json");
const ARCHIVED_PATH = path.join(DATA_DIR, "archived-sessions.json");
const TITLES_PATH = path.join(DATA_DIR, "session-titles.json");
const SESSION_TYPES_PATH = path.join(DATA_DIR, "session-types.json");

// ── 类型 ────────────────────────────────────────────

interface SessionListItem {
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  lastMessage?: string;
  pinnedAt?: number;
  archivedAt?: number;
  agentType?: string;
}

interface SessionMessage {
  type: "user" | "assistant" | "toolResult";
  uuid: string;
  session_id: string;
  message: unknown;
  parent_tool_use_id: string | null;
  created_at?: number;
  /** Session entry write time; for assistant messages this is when the segment finished. */
  persisted_at?: number;
  /** 本条被「移出上下文」（轻档，appendContextEdit）摘掉——它的条目仍在当前分支上、历史上照旧可见，
   *  只是不在模型视野里。前端据此在气泡上标「已退出上下文」并给「恢复进上下文」入口
   *  （不标的话重开会话后这条看起来与在上下文里无异，而模型其实看不到它）。 */
  out_of_context?: boolean;
  image_stripped?: boolean;
}

// ── 工具函数 ────────────────────────────────────────

function ensureDir(): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (existsSync(filePath)) return JSON.parse(readFileSync(filePath, "utf-8"));
  } catch { /* ignore */ }
  return fallback;
}

function writeJson(filePath: string, data: unknown): void {
  ensureDir();
  writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function readPinned(): Record<string, number> {
  return readJson(PINNED_PATH, {});
}

function writePinned(data: Record<string, number>): void {
  writeJson(PINNED_PATH, data);
}

export function readArchived(home = DATA_DIR): Record<string, number> {
  return readJson(path.join(home, "archived-sessions.json"), {});
}

function writeArchived(data: Record<string, number>): void {
  writeJson(ARCHIVED_PATH, data);
}

export function readTitles(dataDir = DATA_DIR): Record<string, string> {
  return readJson(path.join(dataDir, "session-titles.json"), {});
}

function writeTitles(data: Record<string, string>): void {
  writeJson(TITLES_PATH, data);
}

function clearTitleFallback(sessionId: string): void {
  const titles = readTitles();
  if (!(sessionId in titles)) return;
  delete titles[sessionId];
  try { writeTitles(titles); } catch (error) { console.warn("[session] 清理旧标题回退记录失败:", error); }
}

function readSessionTypes(): Record<string, string> {
  return readJson(SESSION_TYPES_PATH, {});
}

function getDesignSessionIds(): Set<string> {
  const types = readSessionTypes();
  return new Set(
    Object.entries(types)
      .filter(([, type]) => type === "designer")
      .map(([id]) => id)
  );
}

/** Pi SessionInfo → SessionListItem，保留原有接口兼容 */
function toListItem(
  info: { id: string; path: string; name?: string; created: Date; modified: Date; messageCount: number; firstMessage: string },
  pinned: Record<string, number>,
  archived: Record<string, number>,
  titles: Record<string, string>,
  preview = "",
): SessionListItem {
  return {
    sessionId: info.id,
    // SDK 写入失败时的标题回退记录必须优先于仍留在原生文件里的旧标题。
    title: titles[info.id] || info.name || info.firstMessage?.slice(0, 30) || "新会话",
    createdAt: info.created.getTime(),
    updatedAt: info.modified.getTime(),
    messageCount: info.messageCount,
    lastMessage: preview,
    pinnedAt: pinned[info.id] || undefined,
    archivedAt: archived[info.id] || undefined,
  };
}

/** 排序：置顶 > 时间 */
function sortSessions(list: SessionListItem[]): SessionListItem[] {
  return list.sort((a, b) => {
    const ap = a.pinnedAt || 0;
    const bp = b.pinnedAt || 0;
    if (ap && bp) return bp - ap;
    if (ap) return -1;
    if (bp) return 1;
    return b.updatedAt - a.updatedAt;
  });
}

function draftListItem(draft: ProjectSessionDraft, pinned: Record<string, number>, archived: Record<string, number>, titles: Record<string,string>): SessionListItem {
  return {
    sessionId:draft.id,title:titles[draft.id] ?? draft.title,createdAt:draft.createdAt,updatedAt:draft.createdAt,
    messageCount:0,pinnedAt:pinned[draft.id],archivedAt:archived[draft.id],
  };
}

// ── 公开 API ─────────────────────────────────────────

export async function listSessions(projectPath: string): Promise<SessionListItem[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved, { sidebar: true });
  const previews = await readSessionPreviews(sessions);
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  const ids = new Set(sessions.map(session => session.id));
  return sortSessions([
    ...sessions.map(s => toListItem(s, pinned, archived, titles, previews.get(s.path))),
    ...listProjectSessionDrafts(resolved).filter(draft => !ids.has(draft.id)).map(draft => draftListItem(draft,pinned,archived,titles)),
  ]);
}

export async function listDesignSessions(projectPath: string): Promise<SessionListItem[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved, { sidebar: true });
  const previews = await readSessionPreviews(sessions);
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  const designIds = getDesignSessionIds();

  return sortSessions(
    sessions
      .filter((s) => designIds.has(s.id))
      .map((s) => toListItem(s, pinned, archived, titles, previews.get(s.path)))
  );
}

/** Consult only the source assistant entry; never hydrate other message attachments for a Pin. */
export async function getAssistantPinText(sessionId:string, projectPath:string, entryId:string):Promise<string>{
  const cwd=path.resolve(resolveHome(projectPath));
  const info=(await listPiSessions(cwd)).find(s=>s.id===sessionId && path.resolve(s.cwd)===cwd);
  if(info){
    const SM=await getSessionManagerClass(),manager=SM.open(info.path,getPiSessionDir(cwd),cwd);
    const entry=manager.getBranch().find(e=>e.id===entryId);
    if(entry?.type==="message" && entry.message.role==="assistant" && !["error","aborted"].includes(entry.message.stopReason)){
      const text=entry.message.content.flatMap(c=>c.type==="text"?[c.text]:[]).join("\n").trim();
      if(text)return text;
    }
  }
  throw new Error("只能钉住当前项目、当前会话中的助手回复");
}

export async function getSessionMessages(
  sessionId: string,
  projectPath: string,
): Promise<SessionMessage[]> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved, { sidebar: true, id: sessionId });
  const info = sessions.find((s) => s.id === sessionId);
  if (!info) return [];
  try {
    const SM = await getSessionManagerClass();
    const mgr = SM.open(info.path, getPiSessionDir(resolved), resolved);
    // includeToolResult: 主会话历史也带工具结果(前端 mapSessionMessages 按 toolCallId 关联显示)
    return parseEntriesToMessages(mgr, sessionId, true);
  } catch {
    return [];
  }
}

/** 磁盘消息块归一化:Pi 磁盘 jsonl 的 toolCall+arguments → 统一 tool_use+input(保留 id/name/thinking)。
 *  流式路径已在 event-bridge 归一化,此处让磁盘历史与流式格式一致,前端只认一种。 */
function normalizeToolCallBlocks(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((b) => {
    if (typeof b !== "object" || b === null) return b;
    const block = b as Record<string, unknown>;
    if (block.type === "toolCall") {
      const { arguments: args, ...rest } = block;
      return { ...rest, type: "tool_use", input: (block.input as Record<string, unknown>) ?? (args as Record<string, unknown>) };
    }
    return block;
  });
}

/** 取当前分支（文件尾回溯到根）上的条目。
 *  会话文件是 append-only 树：打断撤回会把废弃分支留在文件里（消息+空回复）——
 *  直接读全部条目会把已作废的消息又显示出来，与上下文不一致。
 *
 *  **真相源是文件尾而不是 SessionManager 的 leaf**：leaf 只存内存、不落盘，SDK 重开文件时
 *  一律把它设成最后一条条目（`_buildIndex`），所以它并不可靠；而撤回成功后追加的
 *  `em_rewind_pin`（见 agent-service 的 rewindBranchTo）保证「文件尾 = 当前分支末端」。
 *  两者不一致时按文件尾解析并留痕——不一致本身就是「有撤回没被钉住」的信号。 */
export function currentBranchEntries(mgr: { getEntries(): unknown[]; getLeafId(): string | null }): unknown[] {
  const all = mgr.getEntries() as Array<{ id: string; parentId?: string | null }>;
  if (all.length === 0) return [];
  const byId = new Map(all.map((e) => [e.id, e]));
  const tail = all[all.length - 1];
  const leafId = mgr.getLeafId();
  if (leafId && leafId !== tail.id) {
    console.warn(
      `[session] 分支起点与文件尾不一致（leaf=${leafId} tail=${tail.id}）——按文件尾解析；` +
      `该组合通常意味着存在未被钉住的撤回`,
    );
  }
  let cur = byId.get(tail.id);
  const onPath = new Set<string>();
  while (cur) {
    if (onPath.has(cur.id)) throw new Error("会话分支记录存在循环。");
    onPath.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return all.filter((e) => onPath.has(e.id));
}

/** SessionManager entries → SessionMessage[](getSessionMessages / getSubagentMessages 共用)
    includeToolResult 为 true 时按 toolCallId 提供工具输出，供主会话和子 Agent 过程还原 */
async function parseEntriesToMessages(mgr: { getEntries(): unknown[]; getLeafId(): string | null }, sessionId: string, includeToolResult = false): Promise<SessionMessage[]> {
  const entries = currentBranchEntries(mgr) as Array<{
    type: string;
    thinkingLevel?: string;
    id: string;
    timestamp: string;
    message?: unknown;
    customType?: string;
    content?: unknown;
    details?: Record<string, unknown>;
  }>;
  // 被移出上下文的条目（轻档）：它们的条目还在文件里、还在分支上，光看历史分不出「在不在模型视野里」
  const dropped = droppedContextIds(entries);
  const imageStripped = imageStrippedContextIds(entries);
  const messages: SessionMessage[] = [];
  let thinkingLevel: string | undefined;
  for (const entry of entries) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
      continue;
    }
    if (entry.type === "message") {
      const msg = entry.message as unknown as Record<string, unknown>;
      const role = msg.role as string;
      if (role !== "user" && role !== "assistant") {
        if (!(includeToolResult && role === "toolResult")) continue;
      }
      // 磁盘块归一化(toolCall→tool_use)后再透传,前端只认归一化格式
      const outMsg = role === "assistant" && Array.isArray(msg.content)
        ? { ...msg, ...(thinkingLevel && { thinkingLevel }), content: normalizeToolCallBlocks(msg.content) }
        : role === "toolResult" ? toolMessageForUi(msg) : msg;
      const persistedAt = parseSessionEntryTime(entry.timestamp);

      messages.push({
        type: role,
        uuid: entry.id,
        session_id: sessionId,
        message: outMsg,
        parent_tool_use_id: null,
        created_at: (msg.created_at as number) ?? persistedAt,
        ...(persistedAt === undefined ? {} : { persisted_at: persistedAt }),
        ...(dropped.has(entry.id) ? { out_of_context: true } : {}),
        ...(imageStripped.has(entry.id) ? { image_stripped: true } : {}),
      });
    } else if (entry.type === "custom_message") {
      // 系统消息(customType: system_message):以 user 形态返回,
      // 前端按 customType/details 渲染;customType/details 透传供识别
      const custom = entry as unknown as {
        customType?: string;
        content?: unknown;
        details?: Record<string, unknown>;
        timestamp?: string;
      };
      // 历史注入的摘要卡（details.kind=summary）不再渲染：摘要卡统一从 compaction 条目生成
      // （同一份摘要只显示一张；旧会话里已注入过的那种仍旧留在文件里，但不再重复显示）
      if (custom.details?.kind === "summary" || custom.customType === "easymint_memory" || custom.customType === "mintbot-turn-guidance" ||
          custom.customType === "mintbot-inbox" || custom.customType === CONVERSATION_SETTINGS_MESSAGE_TYPE) continue;
      messages.push({
        type: "user",
        uuid: entry.id,
        session_id: sessionId,
        message: {
          role: "user",
          content: custom.content ?? [],
          customType: custom.customType === miboSteerType ? undefined : custom.customType,
          details: custom.details,
          timestamp: new Date(custom.timestamp ?? entry.timestamp).getTime(),
        },
        parent_tool_use_id: null,
        created_at: new Date(custom.timestamp ?? entry.timestamp).getTime(),
        ...(dropped.has(entry.id) ? { out_of_context: true } : {}),
        ...(imageStripped.has(entry.id) ? { image_stripped: true } : {}),
      });
    } else if (entry.type === "compaction") {
      // 压缩记录 = 模型的上下文记忆，同时也当摘要卡显示（用户在压缩后要看摘要）。
      // 显示这一份而不是另注入一条：注入的那条同样进模型上下文，等于同一份摘要存两遍。
      const comp = entry as unknown as { summary?: string; timestamp?: string };
      const summary = comp.summary?.trim();
      if (summary) {
        const ts = new Date(comp.timestamp ?? entry.timestamp).getTime();
        messages.push({
          type: "user",
          uuid: entry.id,
          session_id: sessionId,
          message: {
            role: "user",
            content: compactionSummaryNotice(summary),
            customType: "system_message",
            details: { kind: "summary" },
            timestamp: ts,
          },
          parent_tool_use_id: null,
          created_at: ts,
        });
      }
    }
  }
  return messages;
}

/** Decode and migrate only the in-memory copy. Opening a legacy journal for
 * writing here could migrate the user's file during a read-only Bot lookup. */
export async function decodeHistorySnapshot(entries: FileEntry[], cwd: string, id: string, evidence: boolean) {
  const SM = await getSessionManagerClass();
  const manager = SM.inMemory(cwd, undefined, entries);
  return { title: manager.getSessionName(), messages: await parseEntriesToMessages(manager, id, evidence) };
}

/** IPC callers resolve both live paths and persisted references under the current project.
 * Internal read_agent_log already obtains its absolute path from the owned task registry. */
export async function getSubagentMessages(sessionFile: string, projectPath?: string): Promise<SessionMessage[]> {
  if (!sessionFile) return [];
  if (projectPath) {
    const parent = path.basename(path.dirname(path.dirname(sessionFile)));
    const name = path.basename(sessionFile);
    if (!isSafeSessionId(parent) || !isSafeSessionId(name) || path.extname(name) !== ".jsonl"
      || path.basename(path.dirname(sessionFile)) !== "subagents") throw new Error("Invalid subagent session reference");
    await ensureSessionManagerClass();
    const root = realpathSync(getPiSessionDir(projectPath));
    sessionFile = path.join(root, parent, "subagents", name);
    if (existsSync(sessionFile) && realpathSync(sessionFile) !== sessionFile) throw new Error("Invalid subagent session path");
  }
  // Pi can initialize an empty file on open. Never write a header while merely viewing a task.
  const file = lstatSync(sessionFile, { throwIfNoEntry: false });
  if (!file || !file.size) return [];
  if (!file.isFile()) throw new Error("Invalid subagent session file");
  const SM = await getSessionManagerClass();
  const mgr = SM.open(sessionFile);
  return parseEntriesToMessages(mgr, mgr.getSessionId(), true);
}

export async function getSessionInfo(
  sessionId: string,
  projectPath: string,
): Promise<SessionListItem | null> {
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved, { sidebar: true, id: sessionId });
  const info = sessions.find((s) => s.id === sessionId);
  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  if (!info) {
    const draft = findProjectSessionDraft(sessionId,resolved);
    return draft ? draftListItem(draft,pinned,archived,titles) : null;
  }
  return toListItem(info, pinned, archived, titles, info.preview ?? await readSessionPreview(info.path));
}

/**
 * 活会话解析器：由主进程启动时接线（返回内存里的 AgentSession，取不到给 null）。
 * 用注入而不是 import agent-service（两者会成循环依赖），session-service 也不需要知道
 * 会话是怎么被管理起来的。
 */
let liveSessionLookup: ((sessionId: string) => AgentSession | null) | null = null;

export function setLiveSessionLookup(fn: (sessionId: string) => AgentSession | null): void {
  liveSessionLookup = fn;
}

export async function renameSession(
  sessionId: string,
  title: string,
  projectPath: string,
): Promise<void> {
  // 换行会把列表项撑破，与 SDK appendSessionInfo 同口径先归一
  const clean = title.replace(/[\r\n]+/g, " ").trim();

  // 有活实例 → 走 SDK 的 setSessionName：它写 session_info 条目并 emit session_info_changed
  // （event-bridge 转成前端事件）。不另开 SessionManager 直写文件——那样 SDK 内存态与文件分叉，
  // 也拿不到事件（原实现的问题，见待办 #55）。
  const live = liveSessionLookup?.(sessionId);
  if (live) {
    try {
      live.setSessionName(clean);
      clearTitleFallback(sessionId);
    } catch (error) {
      // 原生会话写入失败时仍保留用户的标题；下次原生写入成功后会重新成为标题来源。
      console.warn("[session] 原生会话改名失败，回退到标题记录:", error);
      const titles = readTitles();
      titles[sessionId] = clean;
      writeTitles(titles);
    }
  } else {
    // 无活实例（在列表里给未打开的会话改名）：直写文件，不为此新开一个 SessionManager 会话
    const resolved = path.resolve(resolveHome(projectPath));
    let written = false;
    try {
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (info) {
        const SM = await getSessionManagerClass();
        const mgr = SM.open(info.path, getPiSessionDir(resolved), resolved);
        mgr.appendSessionInfo(clean); // Pi 原生写入 session_info 条目
        clearTitleFallback(sessionId);
        written = true;
      }
    } catch { /* 回退到 metadata 文件 */ }
    if (!written) {
      // 找不到 Pi session 文件时回退
      const titles = readTitles();
      titles[sessionId] = clean;
      writeTitles(titles);
    }
  }

  // 渲染层的唯一改名广播：列表项 + 已打开 tab 标题由它统一更新（见 session-list-actions.applyTitle）。
  // 放在这里而不是各个调用处——所有改名入口（列表右键/远程命令/自动标题）与未来新增入口
  // 都只经过本函数，漏一处就是「列表变了 tab 没变」。无活实例时没有 SDK 事件，这条广播就是唯一通知。
  broadcast("agent:session-renamed", { sessionId, title: clean });
}

export async function deleteSession(
  sessionId: string,
  projectPath: string,
  onRemoved?: (root: string, sessionId: string) => Promise<void>,
): Promise<void> {
  // 缓存和子目录均使用该 ID，任何路径语法都必须在首次删除前拒绝。
  if (!isSafeSessionId(sessionId)) throw new Error("Invalid session identity");
  const resolved = path.resolve(resolveHome(projectPath));
  const sessions = await listPiSessions(resolved);
  const info = sessions.find((s) => s.id === sessionId);
  if (info) {
    const parent = path.resolve(path.dirname(info.path));
    const childDir = path.resolve(parent, sessionId);
    if (path.dirname(childDir) !== parent) throw new Error("Invalid session directory");
    // 自定义 ID 可能与另一条 JSONL 文件同名；普通文件不是子会话容器，不能递归删除。
    const childStat = lstatSync(childDir, { throwIfNoEntry: false });
    removeSessionTurnChanges(info.path);
    if (existsSync(info.path)) rmSync(info.path, { force: true });
    if (childStat?.isDirectory() || childStat?.isSymbolicLink()) {
      rmSync(childDir, { recursive: true, force: true });
    }
  }
  const removedDraft = removeProjectSessionDraft(sessionId,resolved);
  if (info || removedDraft) {
    // 清理 pin/archive/title 记录
    const pinned = readPinned();
    delete pinned[sessionId];
    writePinned(pinned);
    const archived = readArchived();
    delete archived[sessionId];
    writeArchived(archived);
    const titles = readTitles();
    delete titles[sessionId];
    writeTitles(titles);
    // 清理缓存
    deleteCache(sessionId);
    // 删除会话时一并回收该会话在旧版留下的步骤清单。
    deleteSessionTodos(resolved, sessionId);
    await onRemoved?.(resolved, sessionId);
  }
}

export function togglePin(id: string): boolean {
  const pinned = readPinned();
  let nowPinned: boolean;
  if (pinned[id]) {
    delete pinned[id];
    nowPinned = false;
  } else {
    pinned[id] = Date.now();
    nowPinned = true;
  }
  writePinned(pinned);
  return nowPinned;
}

export function archiveSession(sessionId: string): void {
  const archived = readArchived();
  archived[sessionId] = Date.now();
  writeArchived(archived);
  const pinned = readPinned();
  delete pinned[sessionId];
  writePinned(pinned);
}

export function unarchiveSession(sessionId: string): void {
  const archived = readArchived();
  delete archived[sessionId];
  writeArchived(archived);
}

export async function hasCustomTitle(sessionId: string, projectPath?: string): Promise<boolean> {
  // 检查 Pi 原生 session_info 条目
  const titles = readTitles();
  if (sessionId in titles) return true;
  // 检查 Pi SessionInfo.name（来自 session_info 条目）
  if (projectPath) {
    const resolved = path.resolve(resolveHome(projectPath));
    try {
      const sessions = await listPiSessions(resolved);
      const info = sessions.find((s) => s.id === sessionId);
      if (info?.name) return true;
    } catch { /* ignore */ }
  }
  return false;
}

/** 收集项目会话目录中所有 sessionId，清理对应元数据（cache/pinned/archived/titles），返回 sid 列表。
 *  供删除项目时调用；会话目录本身由调用方移废纸篓，session-types 由 agent-service 的 removeSessionTypes 清理。 */
export function cleanupProjectSessions(projectPath: string): string[] {
  const resolved = path.resolve(resolveHome(projectPath));
  // getPiSessionDir 经 SDK 取默认目录，副作用是会把该目录 mkdir 出来——空目录（含"本次刚被建出"的
  // 情况）查询完即回收，避免删项目/清理后留下空壳。
  // 用不抛的 tryGet：本函数是同步入口，启动期 SDK 预热未完成时（约前几秒）不能因取不到目录
  // 就把「删除项目」整条流程带崩——那种情况下本次不清理，返回空列表，元数据留待下次清理。
  const sessionDir = tryGetPiSessionDir(resolved);
  if (!sessionDir) {
    console.warn("[session] 会话目录未就绪（SDK 预热中），本次跳过会话元数据清理:", projectPath);
    return [];
  }
  // 空壳（含「本次算路径时刚被 mkdir 出来」的情况）直接回收，避免删项目/清理后留下空目录
  if (isEmptyDirShell(sessionDir)) {
    try {
      rmdirSync(sessionDir);
    } catch { /* 被占用则保留空目录，无数据损失 */ }
    return [];
  }

  const sids = new Set<string>();
  const collect = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(p);
      else if (entry.name.endsWith(".jsonl")) {
        const m = entry.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
        if (m) sids.add(m[0]);
      }
    }
  };
  collect(sessionDir);

  const list = [...sids];
  for (const sid of list) deleteCache(sid);

  const pinned = readPinned();
  const archived = readArchived();
  const titles = readTitles();
  let changed = false;
  for (const sid of list) {
    if (sid in pinned) { delete pinned[sid]; changed = true; }
    if (sid in archived) { delete archived[sid]; changed = true; }
    if (sid in titles) { delete titles[sid]; changed = true; }
  }
  if (changed) {
    writePinned(pinned);
    writeArchived(archived);
    writeTitles(titles);
  }
  return list;
}
