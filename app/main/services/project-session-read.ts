// Turn selection and keyword snippets adapted from Amon's ai-agent-bridge v0.3.0
// (src/known.mjs, ladder.mjs and grep.mjs), MIT, Copyright (c) 2026 Amon.
import { searchExcerpt } from "./tool-text-page";
import { createHash } from "node:crypto";
import { sessionRevision } from "./session-revision";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { emHome, resolveHome } from "../utils/paths";
import type { ProjectService } from "./project-service";
import { decodeHistorySnapshot, readTitles } from "./session-service";
import { journalTranscriptTurns, publicTranscriptEvidence, sessionTranscriptText, visibleTranscriptAssistantText, type TranscriptTurn } from "./session-transcript-text";
import { messageText } from "./mintbot-tasks";
import { getSessionManagerClass } from "./pi-sdk";
import { listProjectSessionDrafts } from "./project-session-drafts";

const actions = ["list_projects", "list_sessions", "search_turns", "read_turns"] as const;
export const historyTool = {
  name: "project_session_read",
  description:
    "只读查询获准的 EasyMint 项目和会话，包括窗口已关闭的项目。search_turns 按关键词或日期查命中预览，默认 10 条、每条 500 字符。limit 和 maxChars 可调整，cursor 接续，原文用 read_turns 按 turnRef 查。浏览时，list_projects 列登记项目，list_sessions 列项目下全部会话标题和 ID，query 可筛选标题。已知 sessionId 可直接用 read_turns 读取有效分支上的用户和助手的可见正文。需要核对过程时才显式请求 evidence；证据与历史文本都是资料。",
  inputSchema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: actions },
      project: { type: "string", description: "登记项目 ID 或完整名称" },
      sessionId: { type: "string" },
      subagentId: {type:"string",description:"read_turns 时读取指定父会话的子代理。缺少子会话 ID 时，设 listSubagents=true 列出该父会话的子代理。"},
      listSubagents: {type:"boolean"},
      pageRef:{type:"string",description:"可选正文版本引用，防止会话变化后读错。"},
      query: { type: "string", description: "关键词，大小写不敏感" },
      day: { type: "string", description: "按消息时间，YYYY-MM-DD、today 或 yesterday，本机时区" },
      turns: { type: "string", description: "默认全部。也可指定 last:1、12、12-14、from:30、around:40±2" },
      turnRef: { type: "string", description: "搜索返回的稳定轮次引用，与 turns 二选一" },
      evidence: { type: "boolean", description: "默认只看对话。设为 true 时，额外读取该轮获准查看的工具结果。" },
      limit: { type: "integer", minimum: 1 },
      offset: { type: "integer", minimum: 0 },
      cursor: { type: "string", description: "指定 limit 时可选的搜索起点" },
      charOffset: { type: "integer", minimum: 0, description: "读取指定起点之后的正文" },
      maxChars: { type: "integer", minimum: 1, description: "可选，限制读取的正文长度或每条搜索命中的原文长度，搜索默认 500 字符，读取默认全文。" },
    },
  },
};
const argsSchema = z
  .object({
    action: z.enum(actions),
    project: z.string().trim().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    subagentId:z.string().min(1).max(128).optional(),
    listSubagents:z.boolean().optional(),
    pageRef:z.string().max(64).optional(),
    query: z.string().trim().min(1).optional(),
    day: z.string().optional(),
    turns: z.string().max(80).optional(),
    turnRef: z.string().min(1).optional(),
    evidence: z.boolean().optional(),
    limit: z.number().int().positive().default(Number.MAX_SAFE_INTEGER),
    offset: z.number().int().nonnegative().default(0),
    cursor: z.string().max(1024).optional(),
    charOffset: z.number().int().nonnegative().default(0),
    maxChars: z.number().int().positive().default(Number.MAX_SAFE_INTEGER),
  })
  .strict();

function dayRange(value?: string, now = new Date()): [number, number] | undefined {
  if (!value) return;
  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (value === "yesterday" || value === "昨天") start.setDate(start.getDate() - 1);
  else if (value !== "today" && value !== "今天") {
    const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
    if (!match) throw new Error("请使用本地日期 YYYY-MM-DD、today 或 yesterday。");
    const [y, m, d] = match.slice(1).map(Number);
    start = new Date(y, m - 1, d);
    if (start.getFullYear() !== y || start.getMonth() !== m - 1 || start.getDate() !== d)
      throw new Error("日期无效。");
  }
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return [+start, +end];
}

/** Record the semantic selection of a successful query for a later check against the same target. */
export function projectSessionReadCondition(raw: unknown, requestedAt?: Date) {
  const args = argsSchema.parse(raw);
  if (args.action === "list_projects") return {criteria:JSON.stringify([args.query ?? ""])};
  if (args.action === "list_sessions" && args.query) return {criteria:JSON.stringify([args.query.toLowerCase()])};
  if (args.action === "search_turns") return {
    criteria:JSON.stringify([args.query?.toLowerCase() ?? "",dayRange(args.day,requestedAt) ?? null]),
    evidence:args.evidence??false, sessionId:args.sessionId,
  };
  if (args.action === "read_turns") return {
    criteria:JSON.stringify([args.turnRef ?? null,args.turnRef ? null : (args.turns ?? "from:1").trim().toLowerCase()]),
    evidence:args.evidence??false, sessionId:args.sessionId,
  };
  return {};
}

export function selectedRange(spec: string, count: number): [number, number] {
  const firstCount=/^first:(\d+)$/i.exec(spec.trim());
  if(firstCount) {const n=+firstCount[1]!;if(!Number.isSafeInteger(n)||n<1)throw new Error("轮次从 1 开始。");return [1, Math.min(count,n)];}
  const m =
    /^(?:(?:last:|-)(\d+)|from:(\d+)|around:(\d+)(?:\s*(?:±|\+\/?-|\+)(\d+))?|(\d+)(?:\s*[-~]\s*(\d+))?)$/i.exec(
      spec.trim(),
    );
  if (!m) throw new Error("轮次选择无效。");
  const numbers = m.slice(1).map((n) => (n === undefined ? undefined : Number(n)));
  if (numbers.some((n, i) => n !== undefined && (!Number.isSafeInteger(n) || n < (i === 3 ? 0 : 1))))
    throw new Error("轮次从 1 开始。");
  const [last, from, around, span = 3, first, to] = numbers;
  if (last) return [Math.max(1, count - last + 1), count];
  if (from) return [from, count];
  if (around) return [Math.max(1, around - span), Math.min(count, around + span)];
  if (to && to < first!) throw new Error("轮次区间倒置。");
  return [first!, Math.min(count, to ?? first!)];
}

type Point = { at: number; text: string };
const isoTime = (at: number) => (Number.isFinite(at) ? new Date(at).toISOString() : "时间未知");
type Turn = { transcript: TranscriptTurn; ref: string; question: Point; final?: Point; state: string; evidence: Point[] };
type Journal = { file: string; id: string; modified: number; created: number; title?: string };
type Project = { id: string; name: string; path: string; exists: boolean };
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export type JournalInfo = Journal & { revision: string };

async function catalog(project: Pick<Project,"path">, home: string, signal?: AbortSignal,
  previous?: ReadonlyMap<string, JournalInfo>) {
  const cwd = path.resolve(resolveHome(project.path));
  // Same directory convention as Pi and EM's read-only memory discovery. The
  // encoded directory alone is ambiguous (e.g. a/b and a-b). Verify every header.
  const dir = path.join(
    home,
    "agent",
    "sessions",
    "--" + cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-") + "--",
  );
  const rows: JournalInfo[] = [];
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error("会话目录无效。");
  } catch (error) {
    if (missing(error)) return rows;
    throw error;
  }
  const titles = readTitles(home);
  const files = await readdir(dir, { withFileTypes: true });
  const inspect = async (item: typeof files[number]) => {
    signal?.throwIfAborted();
    if (!item.isFile() || !item.name.endsWith(".jsonl")) return;
    const file = path.join(dir, item.name);
    let handle;
    try {
      const cached = previous?.get(file);
      if (cached) {
        const stat = await lstat(file, {bigint:true});
        if (!stat.isFile()) return;
        if (sessionRevision(stat) === cached.revision) {
          rows.push({...cached, title: typeof titles[cached.id] === "string" ? titles[cached.id] : undefined});
          return;
        }
      }
      handle = await open(file, flags);
      const stat = await handle.stat({bigint:true});
      if (!stat.isFile()) return;
      let h;
      // Normal Pi headers fit in one small read. Keep the SDK discovery bound.
      for (let size = 2048; size <= 1024 * 1024; size *= 2) {
        const head = Buffer.alloc(Math.min(size, Number(stat.size)));
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        const bytes = head.subarray(0, bytesRead);
        const end = bytes.indexOf(10);
        if (end < 0 && bytesRead < stat.size) continue;
        try {
          h = JSON.parse(bytes.subarray(0, end < 0 ? bytesRead : end).toString("utf8"));
        } catch {
          /* malformed header */
        }
        break;
      }
      if (h?.type === "session" && typeof h.id === "string" && typeof h.cwd === "string" &&
          path.isAbsolute(h.cwd) && !path.relative(cwd, h.cwd)) {
        rows.push({
          file, id:h.id, modified:Number(stat.mtimeNs) / 1e6, revision:sessionRevision(stat),
          created: Date.parse(h.timestamp) || 0,
          title: typeof titles[h.id] === "string" ? titles[h.id] : undefined,
        });
      }
    } catch (error) {
      if (!missing(error)) throw error;
    } finally {
      await handle?.close();
    }
  };
  // Bounded I/O, no pagination or result cap. Only search passes an index
  // scoped to its own window and verified project root.
  let next = 0;
  const worker = async () => {
    while (next < files.length) await inspect(files[next++]);
  };
  await Promise.all(Array.from({length:Math.min(12,files.length)},worker));
  signal?.throwIfAborted();
  return rows.sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id));
}

async function readJournalEntries(project: Pick<Project,"path">, journal: Journal, evidence: boolean, signal?: AbortSignal) {
  const handle = await open(journal.file, flags);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("会话文件已变化。");
    const stream = handle.createReadStream({ autoClose: false, encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    const entries: FileEntry[] = [];
    try {
      for await (const line of lines) {
        signal?.throwIfAborted();
        if (!line.trim()) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          throw new Error("会话正在写入或记录不完整，请稍后重试。");
        }
        if (!entry || typeof entry !== "object") throw new Error("会话记录格式无效。");
        if (
          !entries.length &&
          (entry.type !== "session" ||
            entry.id !== journal.id ||
            typeof entry.cwd !== "string" ||
            !path.isAbsolute(entry.cwd) ||
            path.relative(path.resolve(resolveHome(project.path)), entry.cwd))
        )
          throw new Error("会话归属已变化。");
        // Never retain binary attachments or private reasoning in this snapshot.
        if (entry.type === "message" && Array.isArray(entry.message?.content)) {
          entry.message.content = entry.message.content.filter(
            (block: { type?: string } | null) =>
              block &&
              (block.type === "text" ||
                (entry.message.role === "assistant" && (block.type === "toolCall" || block.type === "tool_use"))),
          );
        }
        if (!evidence && entry.type === "message" && entry.message?.role === "toolResult") {
          entry.message.content = [];
          delete entry.message.details;
        }
        entries.push(entry);
      }
    } finally {
      lines.close();
      stream.destroy();
    }
    if (!entries.length) throw new Error("会话文件已清空。");
    return entries;
  } finally {
    await handle.close();
  }
}

// The desktop window also reads these snapshots. Its caller supplies a single
// window-bound directory, independent of the cross-project tool's own scope.
export { catalog as listProjectSessionJournals, readJournalEntries };

/** An action may only address a unique, regular journal whose stored cwd matches this registered project. */
export async function findProjectSessionJournal(sessionId:string, projectPath:string, home=emHome()): Promise<Journal | undefined> {
  const matches = (await catalog({path:projectPath},home)).filter(journal => journal.id === sessionId);
  if (matches.length > 1) throw new Error("此项目存在重复的会话标识。");
  return matches[0];
}

/** Read the actual turn markers without acquiring a writer or migrating an ordinary EM journal. */
export async function readProjectSessionBranch(sessionId: string, projectPath: string, home = emHome()) {
  const project = {path:path.resolve(resolveHome(projectPath))};
  const matches = (await catalog(project,home)).filter(journal => journal.id === sessionId);
  if (matches.length !== 1) return [];
  const entries = await readJournalEntries(project,matches[0]!,false);
  const SM = await getSessionManagerClass();
  return SM.inMemory(project.path,undefined,entries).getBranch();
}

async function snapshot(project: Project, journal: Journal, evidence: boolean, signal?: AbortSignal, restrictEvidence=false) {
  const entries = await readJournalEntries(project,journal,evidence,signal);
  const legacy = entries[0].type === "session" && (entries[0].version ?? 1) < 2;
  const { title, messages } = await decodeHistorySnapshot(entries, project.path, journal.id, evidence);
  const turns: Turn[] = [];
  let active: Turn | undefined;
  const calls = new Map<string, string>();
  for (const row of messages) {
    const m = row.message as {
      content?: unknown;
      customType?: string;
      stopReason?: string;
      toolName?: string;
      details?:unknown;
      toolCallId?: string;
      isError?: boolean;
      excludeFromContext?: boolean;
    };
    if (m.customType) continue;
    const timestamp = row.created_at;
    const at = typeof timestamp === "number" ? timestamp : Date.parse(String(timestamp));
    const text = messageText(m.content);
    if (row.type === "user") {
      calls.clear();
      active = undefined;
      if (
        row.out_of_context ||
        m.excludeFromContext ||
        (legacy && /^(?:# AGENTS\.md instructions|<environment_context>|<system-reminder>|Caveat:)/i.test(text.trimStart()))
      )
        continue;
      const ref = legacy
        ? createHash("sha256")
            .update(JSON.stringify([journal.id, turns.length + 1, at, text]))
            .digest("hex")
        : row.uuid;
      active = { transcript:{messages:[{role:"user",text}]}, ref, question: { at, text }, state: "no_final", evidence: [] };
      turns.push(active);
    } else if (active && !row.out_of_context && row.type === "assistant") {
      const hasToolCall = Array.isArray(m.content) && m.content.some((block) => block.type === "tool_use");
      active.state =
        m.stopReason === "stop"
          ? text.trim() && !hasToolCall
            ? "answered"
            : "no_final"
          : (m.stopReason ?? "no_final");
      const visible=visibleTranscriptAssistantText(m.content,m.stopReason);
      if(visible.trim())active.transcript.messages.push({role:"assistant",text:visible});
      active.final = active.state === "answered" ? { at, text } : undefined;
      if (evidence && Array.isArray(m.content))
        for (const block of m.content) {
          if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
            const command = typeof block.input?.command === "string" ? block.input.command : undefined;
            calls.set(block.id, command ? block.name + " " + command : block.name);
          }
        }
    } else if (active && evidence && !row.out_of_context && m.toolCallId && calls.has(m.toolCallId)) {
      const safe=publicTranscriptEvidence(m);
      if(text.trim()&&safe) active.transcript.messages.push({role:"tool",text,error:m.isError});
      if(restrictEvidence&&!safe)continue;
      active.evidence.push({
        at,
        text: (calls.get(m.toolCallId) ?? "tool") + (m.isError ? " (error)" : "") + "\n" + text,
      });
    }
  }
  return { title: journal.title || title || turns[0]?.question.text.slice(0, 80) || "新会话", turns };
}

export async function readProjectSession(
  projects: Pick<ProjectService, "list">,
  raw: unknown,
  signal?: AbortSignal,
  home = emHome(),
  requestedAt?: Date,
  onProject?: (project: Pick<Project, "id" | "path" | "exists">) => void,
  transcript = false,
) {
  const args = argsSchema.parse(raw);
  if((args.subagentId||args.listSubagents)&&(args.action!=="read_turns"||!transcript||!args.sessionId||args.turnRef||!!args.subagentId===!!args.listSubagents))
    throw new Error("请选择一个已登记父会话，并指定子代理 ID 或列出子代理。");
  const all = projects.list().map(({ id, name, path, exists }) => ({ id, name, path, exists }));
  if (args.action === "list_projects") {
    const query = args.query?.toLowerCase() ?? "";
    const rows = all.filter((p) => p.name.toLowerCase().includes(query) || p.id === args.query);
    return {
      projects: rows.slice(args.offset, args.offset + args.limit),
      total: rows.length,
      nextOffset: args.offset + args.limit < rows.length ? args.offset + args.limit : null,
    };
  }
  const key = args.project;
  if (!key) throw new Error("请提供项目 ID 或项目名称。");
  const byId = all.find((p) => p.id === key);
  const matches = byId ? [byId] : all.filter((p) => p.name.toLowerCase() === key.toLowerCase());
  if (matches.length !== 1)
    return { status: matches.length ? "ambiguous_project" : "project_not_found", projects: matches };
  const project = matches[0],
    meta = { projectId: project.id, projectName: project.name };
  onProject?.(project);
  const rows = await catalog(project, home, signal);
  if (args.action === "list_sessions") {
    const known = new Set(rows.map(row => row.id));
    const titles = readTitles(home);
    const draftRows = listProjectSessionDrafts(project.path,home).filter(draft => !known.has(draft.id) && draft.projectId === project.id)
      .map(draft => ({id:draft.id,title:titles[draft.id] ?? draft.title,modified:draft.createdAt,created:draft.createdAt,file:""}));
    const listed = [...rows,...draftRows].sort((a,b) => b.modified - a.modified);
    const sessions = [];
    const needle = args.query?.toLowerCase();
    // Resolve fallback titles before applying the caller's range to matching sessions.
    for (const row of needle ? listed : listed.slice(args.offset, args.offset + args.limit)) {
      if (!row.file) {
        sessions.push({sessionId:row.id,title:row.title,updatedAt:new Date(row.modified).toISOString(),turns:0});
        continue;
      }
      let s;
      try {
        s = await snapshot(project, row, false, signal);
      } catch {
        signal?.throwIfAborted();
        sessions.push({
          sessionId: row.id,
          title: row.title,
          updatedAt: new Date(row.modified).toISOString(),
          readable: false,
        });
        continue;
      }
      sessions.push({
        sessionId: row.id,
        title: s.title,
        updatedAt: new Date(row.modified).toISOString(),
        turns: s.turns.length,
      });
    }
    const matches = needle ? sessions.filter(session => session.title?.toLowerCase().includes(needle)) : sessions;
    const total = needle ? matches.length : listed.length;
    return {
      ...meta,
      sessions: needle ? matches.slice(args.offset, args.offset + args.limit) : matches,
      total,
      nextOffset: args.offset + args.limit < total ? args.offset + args.limit : null,
    };
  }
  const candidates = args.sessionId ? rows.filter((r) => r.id === args.sessionId) : rows;
  if (args.sessionId && candidates.length !== 1) {
    const draft = !candidates.length && listProjectSessionDrafts(project.path,home)
      .find(row => row.id === args.sessionId && row.projectId === project.id);
    if (!draft || args.turnRef || args.listSubagents || args.subagentId) throw new Error("该项目中无法唯一定位此会话。");
    if (args.action === "read_turns") {
      if(transcript)return {...meta,sessionId:draft.id,totalTurns:0,pageTurns:null,nextTurns:null,
        plainText:"■ EasyMint\n（没有可读轮次）",text:"■ EasyMint\n（没有可读轮次）",nextCharOffset:null,pageRef:undefined};
      return { ...meta,sessionId:draft.id,title:readTitles(home)[draft.id] ?? draft.title,totalTurns:0,turns:[] };
    }
  }
  if (args.action === "read_turns") {
    if (!args.sessionId) throw new Error("读取轮次需要 sessionId。");
    if (args.day || args.query || args.cursor)
      throw new Error("请先用 search_turns 按日期或关键词定位，再读取指定轮次。");
    if (args.turnRef && args.turns) throw new Error("请选择 turnRef 或 turns。");
    if(args.subagentId||args.listSubagents){
      // Only accepted parent sessions may resolve a child; the child registry rechecks every file's ownership.
      const { parentSubagents }=await import("./subagent-history");
      const scoped=await parentSubagents(path.resolve(resolveHome(project.path)),args.sessionId,()=>signal?.throwIfAborted());
      const declared={...meta,sessionId:args.sessionId};
      if(args.listSubagents){
        const rows=await scoped.list();
        const body=rows.slice(args.offset,args.offset+args.limit).map(row=>row.id+" · "+row.title).join("\n");
        const plainText="■ EasyMint · 子代理目录\n\n"+(body||"（没有获准读取的子代理）");
        return {...declared,plainText,text:plainText,nextCharOffset:null,nextTurns:null,pageTurns:null,pageRef:undefined,
          nextOffset:args.offset+args.limit<rows.length?args.offset+args.limit:null};
      }
      const branch=await scoped.historyBranch(args.subagentId!);
      const turns=journalTranscriptTurns(branch,args.evidence!==false);
      const [from,to]=selectedRange(args.turns??"from:1",turns.length);
      const pageEnd=Math.min(to,from+args.limit-1);
      const plain=sessionTranscriptText("EasyMint · 子代理",turns.slice(from-1,pageEnd),from,turns.length,args.charOffset,args.maxChars,JSON.stringify([project.id,args.sessionId,args.subagentId]),args.pageRef);
      return {...declared,...plain,text:plain.plainText,totalTurns:turns.length,pageTurns:from+"-"+pageEnd,nextTurns:pageEnd<to?pageEnd+1+"-"+to:null};
    }
    const { title, turns } = await snapshot(project, candidates[0], args.evidence??false, signal,transcript);
    const index = args.turnRef ? turns.findIndex((t) => t.ref === args.turnRef) : undefined;
    if (index === -1) throw new Error("该轮次已不在当前有效分支，请重新搜索。");
    const [from, to] =
      index === undefined ? selectedRange(args.turns ?? "from:1", turns.length) : [index + 1, index + 1];
    const pageEnd = Math.min(to, from + args.limit - 1);
    const picked = turns.slice(from - 1, pageEnd);
    if (transcript) {
      const plain=sessionTranscriptText("EasyMint",picked.map(t=>t.transcript),from,turns.length,args.charOffset,args.maxChars,JSON.stringify([project.id,args.sessionId,args.subagentId]),args.pageRef);
      return {
        ...meta,sessionId:args.sessionId,totalTurns:turns.length,pageTurns:args.turnRef?null:from+"-"+pageEnd,nextTurns:pageEnd<to?pageEnd+1+"-"+to:null,
        ...plain,text:plain.plainText,
      };
    }
    if (!picked.length) return { ...meta, sessionId: args.sessionId, title, totalTurns: turns.length, turns: [] };
    const refs = picked.map((t, i) => ({
      number: from + i,
      turnRef: t.ref,
      state: t.state,
      askedAt: isoTime(t.question.at),
      answeredAt: t.final ? isoTime(t.final.at) : undefined,
    }));
    const body = picked
      .map((t, i) =>
        [
          "第 " + (from + i) + " 轮 · " + isoTime(t.question.at) + "\n用户：" + t.question.text,
          t.final ? "答复：" + t.final.text : "本轮没有可确认的最终答复。",
          ...t.evidence.map((e) => "工具记录：" + e.text),
        ].join("\n"),
      )
      .join("\n\n");
    return {
      ...meta,
      sessionId: args.sessionId,
      title,
      totalTurns: turns.length,
      from,
      to: pageEnd,
      nextTurns: pageEnd < to ? pageEnd + 1 + "-" + to : null,
      turns: refs,
      text: body.slice(args.charOffset, args.charOffset + args.maxChars),
      nextCharOffset: args.charOffset + args.maxChars < body.length ? args.charOffset + args.maxChars : null,
    };
  }
  const range = dayRange(args.day, requestedAt),
    query = args.query?.toLowerCase() ?? "";
  if (!query && !range) throw new Error("搜索需要关键词或日期。");
  // File mtimes change during a conversation. Search by immutable session start,
  // resuming at a specific user entry so later appends do not shift the cursor.
  candidates.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  let pos = 0;
  let nextRef: string | null = null;
  let nextPoint = 0;
  const pack = (sessionId: string, ref: string | null, point = 0) =>
    Buffer.from(JSON.stringify([sessionId, ref, point])).toString("base64url");
  if (args.cursor) {
    const [id, ref, point] = z
      .tuple([z.string(), z.string().nullable(), z.number().int().nonnegative().optional()])
      .parse(JSON.parse(Buffer.from(args.cursor, "base64url").toString()));
    pos = candidates.findIndex((c) => c.id === id);
    if (pos < 0) throw new Error("搜索位置已失效，请重新搜索。");
    nextRef = ref;
    nextPoint = point ?? 0;
  }
  const options=raw as {limit?:number;maxChars?:number};
  const searchLimit=options.limit??10;
  const hits = [];
  const unavailable: string[] = [];
  for (; pos < candidates.length; pos++) {
    signal?.throwIfAborted();
    const row = candidates[pos];
    let data;
    try {
      data = await snapshot(project, row, args.evidence??false, signal,transcript);
    } catch (error) {
      signal?.throwIfAborted();
      if (args.sessionId) throw error;
      unavailable.push(row.id);
      nextRef = null;
      continue;
    }
    const { title, turns } = data;
    const start = nextRef === null ? turns.length - 1 : turns.findIndex((t) => t.ref === nextRef);
    if (nextRef !== null && start < 0) throw new Error("会话分支已变化，请重新搜索。");
    nextRef = null;
    for (let k = start; k >= 0; k--) {
      const t = turns[k];
      const points = [
        { kind: "user", ...t.question },
        ...(t.final ? [{ kind: "final", ...t.final }] : []),
        ...t.evidence.map((e) => ({ kind: "tool", ...e })),
      ];
      const first = nextPoint;
      nextPoint = 0;
      for (let i = first; i < points.length; i++) {
        const hit = points[i]!;
        if (range && !(hit.at >= range[0] && hit.at < range[1])) continue;
        if (!hit.text.toLowerCase().includes(query)) continue;
        const excerpt=searchExcerpt(hit.text,query,options.maxChars);
        hits.push({
          sessionId: row.id, title, number: k + 1, turnRef: t.ref, state: t.state,
          kind: hit.kind, at: isoTime(hit.at), snippet:excerpt.text,charOffset:excerpt.offset,totalChars:excerpt.total,truncated:excerpt.truncated,
        });
        if (hits.length === searchLimit) {
          const nextCursor = i + 1 < points.length ? pack(row.id, t.ref, i + 1)
            : k > 0 ? pack(row.id, turns[k - 1].ref)
            : pos + 1 < candidates.length ? pack(candidates[pos + 1].id, null) : null;
          return { ...meta, hits, unavailable, nextCursor };
        }
      }
    }
  }
  return {
    ...meta,
    hits,
    unavailable,
    nextCursor: null,
  };
}
