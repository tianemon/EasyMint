import fs from "node:fs";
import path from "node:path";
import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { isSafeSessionId } from "../../shared/session-id";
import { subagentPrompt } from "./subagent-attachments";
import { attachmentHistory } from "./mintbot-attachments";
import { bindWorkerMemory, workerMemoryScopes } from "./memory/worker-read";
import type { PreparedRole } from "../../shared/agent-templates";
import { messageText } from "./memory/source";
import { inlineImages } from "../../shared/inline-images";
import { childFollowUps, queueChildInput } from "./task/live-input";
import { type SubagentRecord, type SubagentUpload } from "../../shared/subagent-history";
import { emHome } from "../utils/paths";
import { prepareWorkScope } from "./agent-templates";
import { permissionService } from "./permission/agent-permission-service";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { ensureSessionManagerClass, getPiSessionDir } from "./pi-session-dir";
import { bindProjectDirectory } from "./project-directory";
import { readCache } from "./session-cache";
import { projectSubagentDirectories } from "./session-log-paths";
import { decodeHistorySnapshot } from "./session-service";
import type { Store } from "./store";
import { runSingleSubagent } from "./task/executor";
import { activeFollowUps, getRunningDelegations } from "./task/registry";

const valid = (id: unknown): id is string => typeof id === "string" && isSafeSessionId(id);
const unavailable = () => new Error("子会话不存在或不属于当前会话。");

function journal(file: string) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || !stat.size || stat.nlink !== 1n || fs.realpathSync(file) !== file) throw unavailable();
  return { file, identity: `${stat.dev}:${stat.ino}`, updatedAt: Number(stat.mtimeMs) };
}

// Read just through the first request for discovery. In particular, never open a
// placeholder with SessionManager.open: Pi would initialize or migrate the file.
async function snapshot(source: ReturnType<typeof journal>, scope: "header" | "preview" | "full" | "links") {
  const handle = await fs.promises.open(source.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (`${stat.dev}:${stat.ino}` !== source.identity || stat.nlink !== 1n) throw unavailable();
    const entries: FileEntry[] = [];
    for await (const line of handle.readLines({ autoClose: false })) {
      if (!line.trim()) continue;
      if (scope === "links" && entries.length && !line.includes('"subagents"')) continue;
      const entry: FileEntry = JSON.parse(line);
      if (!entries.length && entry.type !== "session") throw unavailable();
      entries.push(entry);
      if (scope === "header" || (scope === "preview" && entry.type === "message" && entry.message.role === "user")) break;
    }
    return entries;
  } finally { await handle.close(); }
}

interface ExecutionRole {
  parentId?: string; delegationId?: string; index?: number; title?: string;
  template?: { id: string; revision: string } | null; profile?: string; profileRevision?: string;
  mode?: string; disableWeb?: boolean; memory?: PreparedRole["memory"];
}

function currentWorker(role: ExecutionRole | undefined): role is ExecutionRole {
  return role?.template === null && role.profile === "project-work" &&
    role.profileRevision === prepareWorkScope("project-work").profileRevision;
}

export async function parentSubagents(cwd: string, parentId: string, checkProject: () => void,
  parentSettings?: () => { model?: string; provider?: string; thinking?: string } | undefined) {
  if (!valid(parentId)) throw unavailable();
  const SM = await ensureSessionManagerClass();
  checkProject();
  const directory = bindProjectDirectory(cwd);
  const root = getPiSessionDir(cwd);
  if (!fs.lstatSync(root).isDirectory()) throw unavailable();
  const base = fs.realpathSync(root);
  const parentFile = SM.findById(cwd, parentId, base);
  if (!parentFile || path.dirname(parentFile) !== base) throw unavailable();
  const parent = journal(parentFile);
  // Pi's encoded project directories can collide; findById alone need not filter cwd.
  const [header] = await snapshot(parent, "header");
  if (header?.type !== "session" || header.id !== parentId || !path.isAbsolute(header.cwd) || path.relative(cwd, header.cwd)) throw unavailable();
  const children = new Map<string, { source: ReturnType<typeof journal>; role?: ExecutionRole; record: SubagentRecord }>();
  const duplicates = new Set<string>();
  for (const dir of projectSubagentDirectories(base, parentId, parentFile)) {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || fs.realpathSync(dir) !== dir) continue;
    // A legacy ID must not alias another parent's timestamped sibling directory.
    const sibling = path.dirname(dir) + ".jsonl";
    if (sibling !== parentFile && fs.existsSync(sibling)) continue;
    for (const name of await fs.promises.readdir(dir)) {
      if (!valid(name) || !name.endsWith(".jsonl")) continue;
      try {
        const source = journal(path.join(dir, name));
        const entries = await snapshot(source, "preview");
        const child = entries[0];
        const first = entries.at(-1);
        if (child?.type !== "session" || !valid(child.id) || child.id === parentId || first?.type !== "message" || first.message.role !== "user") continue;
        const meta = entries.find(e => e.type === "custom" && e.customType === "em-execution-role");
        const role = meta?.type === "custom" ? meta.data as ExecutionRole : undefined;
        if (role?.parentId !== undefined && role.parentId !== parentId) continue;
        const expected = role?.profile === "web-research" ? dir : directory.cwd;
        if (!path.isAbsolute(child.cwd) || (path.relative(expected, child.cwd) && (role?.profile === "web-research" || path.relative(cwd, child.cwd)))) continue;
        const id = child.id;
        if (children.has(id)) duplicates.add(id);
        const content = first.message.content;
        const text = typeof content === "string" ? content : content.find(block => block.type === "text")?.text;
        const title = (typeof role?.title === "string" && role.title.trim() || text?.trim() || "子代理").slice(0, 100);
        children.set(id, { source, role, record: { id, title, updatedAt: source.updatedAt, running: false,
          ...(!currentWorker(role) ? { archived: true } : {}),
          ...(valid(role?.delegationId) && Number.isSafeInteger(role?.index) ? { delegationId: role.delegationId, index: role.index } : {}) } });
      } catch { /* Ignore an incomplete or untrusted sibling, not the whole list. */ }
    }
  }
  for (const id of duplicates) children.delete(id);
  checkProject();
  if (journal(parentFile).identity !== parent.identity) throw unavailable();
  const running = getRunningDelegations(parentId);
  for (const { record, source } of children.values()) {
    for (const live of running) {
      const index = live.childSessionFiles.findIndex((file, i) => file === source.file || live.childSessionIds[i] === record.id);
      if (index < 0) continue;
      Object.assign(record, { delegationId: live.delegationId, index, running: ["pending", "running"].includes(live.taskStatuses[index]) });
      break;
    }
    if (activeFollowUps.get(record.id)?.file === source.file) record.running = true;
  }
  function find(id: string) {
    const child = valid(id) && children.get(id);
    if (!child || journal(child.source.file).identity !== child.source.identity) throw unavailable();
    return child;
  }
  return {
    async list() {
      // Pre-metadata workers have a reference in the parent notification. It can
      // label an independently verified file, never select a file to open.
      const legacy = new Map<string, SubagentRecord>();
      for (const { source, record } of children.values()) {
        if (!record.delegationId) legacy.set(path.relative(base, source.file).split(path.sep).join("/"), record);
      }
      if (legacy.size) {
        for (const entry of await snapshot(parent, "links")) {
          if (entry.type !== "custom_message" || entry.customType !== "system_message") continue;
          const details = entry.details as { kind?: string; subagents?: unknown } | undefined;
          if (details?.kind !== "delegation" || !Array.isArray(details.subagents)) continue;
          for (const ref of details.subagents) {
            const record = legacy.get(ref?.sessionFile);
            if (!record || !valid(ref.delegationId) || !Number.isSafeInteger(ref.index) || ref.index < 0) continue;
            record.delegationId = ref.delegationId;
            record.index = ref.index;
            if (typeof ref.title === "string" && ref.title.trim()) record.title = ref.title.trim().slice(0, 100);
          }
        }
      }
      checkProject();
      return [...children.values()].map(({ source, record }) => {
        const followUps = childFollowUps(source.file, parentId, record.id);
        return followUps ? { ...record, followUps } : record;
      }).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async historyBranch(id:string) {
      const { source } = find(id);
      const entries = await snapshot(source,"full");
      checkProject();
      if(journal(parentFile).identity!==parent.identity||journal(source.file).identity!==source.identity)throw unavailable();
      return SM.inMemory(cwd,undefined,entries).getBranch();
    },
    async history(id: string) {
      const { source } = find(id);
      const entries = await snapshot(source, "full");
      const { messages } = await decodeHistorySnapshot(entries, cwd, id, true);
      checkProject();
      for (const row of messages) {
        if (row.type !== "user") continue;
        const msg = row.message as {content: unknown};
        const images = inlineImages(msg.content);
        const shown = attachmentHistory(messageText(msg.content), images.length);
        if (shown.attachedFileNames) row.message = { ...msg, content:[{type:"text",text:shown.text},...images],
          subagentDocuments:shown.attachedFileNames };
      }
      return messages;
    },
    async followUp(id: string, text: string, store: Store, controller = new AbortController(), stream?: (event: import("./event-bridge").PiChatEvent) => void, files: SubagentUpload[] = [], delivery?: "steer" | "followUp") {
      if (typeof text !== "string" || (!text.trim() && !files.length)) throw new Error("请输入续聊内容。");
      const { source, role, record } = find(id);
      const check = () => {
        checkProject();
        if (journal(parentFile).identity !== parent.identity || journal(source.file).identity !== source.identity) throw unavailable();
      };
      check();
      if (!currentWorker(role)) throw new Error("旧子会话不能继续执行，请从主会话重新委派。");
      if (delivery) return queueChildInput(source.file, parentId, id, delivery, text, files, check, stream);
      if (record.running || activeFollowUps.has(id)) throw new Error("子智能体仍在执行中。");
      const liveMode = () => normalizePermissionMode(readCache(parentId)?.permissionMode);
      const ceiling = role.mode === "full" || role.mode === "standard" ? role.mode : "readonly";
      const live = liveMode();
      const mode = isPermissionModeTightening(ceiling, live) ? live : ceiling;
      let prepared = prepareWorkScope("project-work", { readOnly: mode === "readonly", disableWeb: role.disableWeb });
      if (role.memory?.parentSessionId === parentId) {
        const scopes = workerMemoryScopes.safeParse(role.memory.scopes);
        const projectId = scopes.success && scopes.data.includes("project")
          ? store.getProjects?.().find(project => project.id === role.memory?.projectId)?.id : undefined;
        if (scopes.success) prepared = bindWorkerMemory(prepared, scopes.data.filter(scope => scope !== "project" || !!projectId), parentId, projectId);
      }
      const manager = SM.open(source.file, path.dirname(source.file));
      if (manager.getSessionId() !== id) throw unavailable();
      activeFollowUps.set(id, { parentId, file: source.file, controller });
      try {
        const prompt = await subagentPrompt(text,files,controller.signal);
        check();
        // No delegation registration, taskId, progress callback or parent completion.
        const inherited = parentSettings?.();
        const result = await runSingleSubagent({ cwd, directory, store, agentDir: path.join(emHome(), "agent"),
          task: prompt.text, followUp: { manager, parentId, check, images: prompt.images, documents: prompt.documents, stream }, sessionDir: path.dirname(source.file),
          parentProvider: inherited?.provider, parentModel: inherited?.model,
          parentThinkingLevel: inherited?.thinking ?? manager.buildSessionProjection().thinkingLevel, preparedRole: prepared,
          signal: controller.signal, permissionMode: mode, getPermissionMode: liveMode,
          createWorkerPermission: (owner, getMode, bound) => permissionService.createCanUseTool(owner, bound, undefined, getMode),
          delegationId: "", index: 0, childSessionFiles: [], childSessionIds: [],
        });
        if (!controller.signal.aborted && result.exitCode) throw new Error(result.error || result.stderr || "子智能体续聊未完成。");
      } finally { activeFollowUps.delete(id); }
    },
  };
}
