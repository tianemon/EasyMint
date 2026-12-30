import { createHash } from "node:crypto";
import path from "node:path";
import { BrowserWindow } from "electron";
import type { ProjectService } from "./project-service";
import { bindProjectDirectory, bindRegisteredWorkProject, sameProjectDirectory } from "./project-directory";
import { ensureSessionManagerClass, getPiSessionDir } from "./pi-session-dir";
import { getWindowProjectId } from "./window-manager";
import { bindPiExtensionWindow } from "./pi-extension-ui";
import { findProjectSessionJournal } from "./project-session-read";
import { findProjectSessionDraft, registerProjectSessionDraft } from "./project-session-drafts";
import { broadcast } from "./ipc-broadcast";
import type { AgentService } from "./agent-service";
import type { MintBotProjectSessions } from "../../shared/mintbot-project-sessions";
import { isSafeSessionId } from "../../shared/session-id";
import type { MintBotTaskRun } from "../../shared/mintbot";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotHandoff } from "./mintbot-handoff";
import type { MintBotAgentPool } from "./mintbot-agent-pool";
import type { Store } from "./store";
import { attachProjectTurn, type ProjectTurnControl } from "./mintbot-task-chat";
import { releaseCreationOwnership } from "./project-service";
import { readCache } from "./session-cache";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";

export type LocalSessionTarget = ReturnType<typeof bindRegisteredWorkProject>;

/** An invocation keeps the same identity on receipt retries. Two tool calls may intentionally have identical content. */
export function localSessionOperationId(requestId: string, callId: string, purpose: "create" | "send" | "follow") {
  const bytes = createHash("sha256").update(JSON.stringify(["mintbot", requestId, callId, purpose])).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

/** The device resolves registered project IDs to a local workspace; a foreground window is optional. */
export function localSessionTarget(projects: Pick<ProjectService, "list">, projectId: string | undefined, workspaceId?: string) {
  const target = bindRegisteredWorkProject(projects.list(), projectId);
  if (workspaceId !== undefined && target.directoryId !== workspaceId) throw new Error("原任务绑定的工作区已变化，请核对新的目标。");
  if (target.project.id !== projectId) throw new Error("请使用登记项目 ID 定位普通会话。");
  return target;
}

export function checkLocalSessionTarget(projects: Pick<ProjectService, "get">, target: LocalSessionTarget) {
  const project = projects.get(target.project.id);
  if (!project?.exists || project.id !== target.project.id || path.resolve(project.path) !== path.resolve(target.project.path)
      || !sameProjectDirectory(target, bindProjectDirectory(project.path))) {
    throw new Error("目标项目目录已变化，请重新核对。");
  }
}

export async function requireLocalProjectSession(target: LocalSessionTarget, sessionId: string, home?: string) {
  if (!isSafeSessionId(sessionId)) throw new Error("目标会话标识无效。");
  const journal = await findProjectSessionJournal(sessionId, target.project.path, home);
  const draft = !journal && findProjectSessionDraft(sessionId, target.project.path, home);
  if (journal) return journal;
  if (draft && draft.projectId === target.project.id) return { title: draft.title, file: undefined };
  throw new Error("普通会话不存在或不属于指定项目。请先核对项目和会话。");
}

async function createLocalProjectSession(target: LocalSessionTarget, sessionId: string, title: string, requestId: string, inputs: MintBotInputs,
  home: string, assertCurrent: () => void) {
  const SM = await ensureSessionManagerClass();
  assertCurrent();
  const cwd = path.resolve(target.project.path);
  const dir = getPiSessionDir(cwd);
  const creation = inputs.sessionCreation(requestId,sessionId,target.project.id,JSON.stringify([target.cwd,target.directoryId,title]));
  const existing = SM.findById(cwd,sessionId,dir);
  if (existing) {
    const journal = await requireLocalProjectSession(target,sessionId,home);
    assertCurrent();
    if (journal.file !== existing) throw new Error("会话标识有冲突，请重新定位。");
    if (creation === "pending") {
      const marker=SM.open(existing,dir,cwd).getEntries().find(entry=>entry.type==="custom"&&entry.customType==="mintbot-session-created");
      if (marker?.type !== "custom" || (marker.data as {requestId?:string})?.requestId !== requestId) throw new Error("该会话的创建来源不明，请先核对。");
      inputs.confirmSessionCreation(sessionId);
    }
    return sessionId;
  }
  if (findProjectSessionDraft(sessionId, cwd, home)) {
    inputs.confirmSessionCreation(sessionId);
    return sessionId;
  }
  if (creation === "created") throw new Error("此前创建的会话已经移动或删除，请重新核对。");
  registerProjectSessionDraft({id:sessionId,projectId:target.project.id,projectPath:cwd,
    directoryId:target.directoryId,title,createdAt:Date.now()},home);
  inputs.confirmSessionCreation(sessionId);
  broadcast("conv:session-created", { projectPath: target.project.path, sessionId });
  return sessionId;
}

/** Desktop extension prompts can only go to a real window for this target project. */
function targetSessionWindow(projectId: string, projectPath:string) {
  const window = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && getWindowProjectId(win.id) === projectId);
  if (window) bindPiExtensionWindow(projectPath,window.webContents.id);
  return window;
}

export interface LocalSessionHost {
  projects: Pick<ProjectService, "get" | "list">;
  agents: AgentService;
  store: Store;
  ledger: MintBotHandoff;
  inputs: MintBotInputs;
  pool: MintBotAgentPool;
  submissions: Map<string,AbortController>;
  turns: Map<string,ProjectTurnControl>;
  active(): boolean;
  waitEnabled(signal: AbortSignal): Promise<void>;
  changed(): void;
}

async function waitForTargetIdle(agents:AgentService, sessionId:string, signal:AbortSignal) {
  while (agents.getBusyState(sessionId).busy) {
    signal.throwIfAborted();
    const chat = agents.findActiveChat(sessionId);
    const idle = chat?.promptDone ?? chat?.session?.waitForIdle();
    if (!idle) throw new Error("无法核对目标会话的当前回合。");
    await new Promise<void>((resolve,reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort",abort,{once:true});
      idle.then(resolve,reject).finally(() => signal.removeEventListener("abort",abort));
    });
  }
}

type SendInput = Parameters<MintBotProjectSessions["send"]>[0];

function existingSubmission(ledger: MintBotHandoff, request: SendInput) {
  const saved = ledger.all().find(task => task.runId === request.operationId);
  if (saved && (saved.kind !== "session" || saved.requestId !== request.requestId || saved.projectId !== request.projectId ||
      saved.sessionId !== request.sessionId || (saved.sessionMode ?? "followUp") !== (request.mode ?? "followUp") || saved.instruction !== request.instruction ||
      (request.workspaceId !== undefined && saved.workspace?.directoryId !== request.workspaceId))) {
    throw new Error("代发操作已绑定其他内容。");
  }
  return saved;
}

/** The durable receipt precedes background submission. Ordinary EM owns the actual turn. */
async function submitLocalSessionMessage(host: LocalSessionHost, request: SendInput, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!host.active()) throw new Error("原对话已停用。");
  if (request.mode === "steer") await host.waitEnabled(signal);
  const previous = existingSubmission(host.ledger, request);
  if (previous) return previous;
  const target = localSessionTarget(host.projects, request.projectId, request.workspaceId);
  const { sessionId } = request;
  const journal = await requireLocalProjectSession(target, sessionId, host.store.getDataDir());
  signal.throwIfAborted();
  if (!host.active()) throw new Error("原对话已停用。");
  checkLocalSessionTarget(host.projects, target);
  const slot = JSON.stringify(["ordinary", target.project.id, sessionId]);
  // A concurrent call may already have recorded the same operation during the membership lookup.
  const admitted = existingSubmission(host.ledger, request);
  if (admitted) return admitted;
  const prior = request.continuation && host.ledger.all().filter(row => row.id === request.continuation?.taskId)
    .sort((a,b) => b.revision-a.revision)[0];
  if (request.continuation && (!prior?.trackedSession || prior.runId !== request.continuation.runId ||
    prior.projectId !== request.projectId || prior.sessionId !== sessionId ||
    ["recorded","queued","submitted","received","running","stopping"].includes(prior.state))) {
    throw new Error("请在原执行结束后续做同一条开发会话。");
  }
  const mode = () => normalizePermissionMode(readCache(sessionId)?.permissionMode ?? host.store.getSettings().chatPermissionMode);
  const granted = mode();
  const busy = host.agents.getBusyState(sessionId);
  const steering = request.mode === "steer" && busy.running;
  const task:MintBotTaskRun = {sessionMode:request.mode,id:prior?.id ?? request.operationId,runId:request.operationId,revision:(prior?.revision ?? 0)+1,kind:"session",trackedSession:true,
    projectId:target.project.id,projectName:target.project.name,sessionId,requestId:request.requestId,
    title:request.title || journal.title || request.instruction.slice(0,80),instruction:request.instruction,
    workspace:{cwd:target.cwd,directoryId:target.directoryId,permissionMode:granted,permissionSessionId:sessionId},
    parentRunId:prior?.runId,finalOnly:request.finalOnly ?? prior?.finalOnly,muted:request.muted ?? prior?.muted,
    state:!steering && (host.pool.busy(slot)||busy.busy)?"queued":"recorded"};
  host.ledger.record(task);
  if (steering) {
    // Bypass the per-session follow-up queue only for a live SDK turn.
    try {
      host.agents.observeCurrentTurn(target.project.path,sessionId,
        attachProjectTurn(task,host.ledger,host.turns,host.changed,"steer"));
      return host.ledger.all().find(row=>row.runId===task.runId)!;
    } catch (error) {
      host.ledger.transition({runId:task.runId,state:"failed",error:error instanceof Error?error.message:String(error)});
      throw error;
    }
  }
  const submission = new AbortController();
  host.submissions.set(task.runId,submission);
  function check() {
    submission.signal.throwIfAborted();
    if (!host.active()) throw new Error("原对话已停用。");
    checkLocalSessionTarget(host.projects,target);
    if (isPermissionModeTightening(mode(),granted)) throw new Error("目标会话权限已高于派单时的范围，请按当前权限重新确认。");
  }
  void host.pool.run(slot,async () => {
    let handedOff=false;
    try {
      await host.waitEnabled(submission.signal);
      check();
      do {
        await host.ledger.waitUntilResumed(task.runId,submission.signal);
        if (host.agents.getBusyState(sessionId).busy) {
          host.ledger.transition({runId:task.runId,state:"queued"});
          await waitForTargetIdle(host.agents,sessionId,submission.signal);
        }
        await requireLocalProjectSession(target,sessionId,host.store.getDataDir());
        check();
      } while (host.ledger.paused(task.runId) || host.agents.getBusyState(sessionId).busy);
      const win = targetSessionWindow(target.project.id,target.project.path);
      host.ledger.transition({runId:task.runId,state:"recorded"});
      const result=await host.agents.sendMessage(target.project.path,request.instruction,sessionId,
        readCache(sessionId)?.permissionMode ? undefined : mode(),win,
        undefined,undefined,undefined,undefined,undefined,"mintbot-"+task.runId,undefined,undefined,() => {
          check();
          const bound=host.agents.findActiveChat(sessionId);
          if (bound?.session?.sessionId !== sessionId || bound.projectPath !== path.resolve(target.project.path)) throw new Error("目标普通会话未能正常恢复。");
          if (host.agents.getBusyState(sessionId).busy) throw new Error("目标会话已开始另一项工作。");
          releaseCreationOwnership(host.store,target.project.path);
          handedOff=true;
        },undefined,undefined,attachProjectTurn(task,host.ledger,host.turns,host.changed),check);
      if (result.sessionId !== sessionId) throw new Error("目标会话已变化。");
      const latest=host.ledger.all().find(row=>row.runId===task.runId);
      if (latest?.state === "recorded") host.ledger.transition({runId:task.runId,state:"submitted"});
    } catch (error) {
      host.ledger.transition({runId:task.runId,state:submission.signal.aborted?"stopped":handedOff?"uncertain":"failed",
        error:error instanceof Error?error.message:String(error)});
    } finally { host.submissions.delete(task.runId); }
  }).catch(error=>console.error("[mintbot] 普通会话执行回执保存失败",error));
  return task;
}

export function localMintBotProjectSessions(host: LocalSessionHost): MintBotProjectSessions {
  return {
    async create(input,signal) {
      const target = localSessionTarget(host.projects,input.projectId,input.workspaceId);
      const check = () => {
        signal.throwIfAborted();
        if (!host.active()) throw new Error("原对话已停用。");
        checkLocalSessionTarget(host.projects,target);
      };
      const sessionId=await createLocalProjectSession(target,input.operationId,input.title,input.requestId,host.inputs,host.store.getDataDir(),check);
      return {projectId:target.project.id,sessionId,title:input.title};
    },
    async send(input,signal) {
      const task = await submitLocalSessionMessage(host,input,signal);
      return {projectId:input.projectId, sessionId:input.sessionId, taskId:task.id, state:task.state,
        execution:task.revision, title:task.title};
    },
    async follow(input,signal) {
      const target = localSessionTarget(host.projects,input.projectId,input.workspaceId);
      const journal = await requireLocalProjectSession(target,input.sessionId,host.store.getDataDir());
      signal.throwIfAborted();
      if (!host.active()) throw new Error("原对话已停用。");
      checkLocalSessionTarget(host.projects,target);
      const existing = host.ledger.all().find(row => row.projectId === input.projectId && row.sessionId === input.sessionId &&
        row.trackedSession && host.turns.get(row.runId)?.live());
      if (existing) return {projectId:input.projectId,sessionId:input.sessionId,taskId:existing.id,execution:existing.revision,state:existing.state,title:existing.title};
      if (!host.agents.getBusyState(input.sessionId).running) throw new Error("目标会话当前没有可跟进的回合。");
      const task: MintBotTaskRun = {id:input.operationId,runId:input.operationId,revision:1,kind:"session",trackedSession:true,
        title:journal.title || "跟进开发会话",instruction:input.instruction,projectId:target.project.id,
        projectName:target.project.name,sessionId:input.sessionId,requestId:input.requestId,state:"recorded",
        workspace:{cwd:target.cwd,directoryId:target.directoryId,permissionSessionId:input.sessionId,
          permissionMode:normalizePermissionMode(readCache(input.sessionId)?.permissionMode ?? host.store.getSettings().chatPermissionMode)}};
      host.ledger.record(task);
      try {
        host.agents.observeCurrentTurn(target.project.path,input.sessionId,attachProjectTurn(task,host.ledger,host.turns,host.changed,"follow"));
      } catch (error) {
        host.ledger.transition({runId:task.runId,state:"failed",error:error instanceof Error ? error.message : String(error)});
        throw error;
      }
      return {projectId:input.projectId,sessionId:input.sessionId,taskId:task.id,execution:task.revision,state:"running",title:task.title};
    },
  };
}
