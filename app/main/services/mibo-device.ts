import path from "node:path";
import { z } from "zod";
import type { MiBoConnection, MiBoDeviceAction } from "../../shared/mibo-runtime";
import type { MintBotTaskRun } from "../../shared/mintbot";

import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";
import { MintBotAgentPool } from "./mintbot-agent-pool";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotHandoff } from "./mintbot-handoff";
import { localMintBotProjectReader } from "./mintbot-history-mcp";
import { localMintBotProjectSessions } from "./mintbot-local-sessions";
import { ordinaryDeviceFiles } from "./mibo-ordinary-files";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { readProjectSessionBranch } from "./project-session-read";
import { projectOutcome, trackedConversation } from "./mintbot-task-chat";
import { openMiBoFile } from "./mibo-file-source";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
import { uploadMiBoFile } from "./mibo-file-wire";
import { watchMiBoDevice } from "./mibo-link";

const projectKey = z.string().min(1).max(500);
const sessionKey = z.string().min(1).max(256);
const baseTask = z.object({ projectId: projectKey, requestId: z.uuid(), operationId: z.uuid(), workspaceId: z.string().optional() });
const sendTask = baseTask.extend({ sessionId: sessionKey, instruction: z.string().min(1).max(12000), title: z.string().max(120).optional(),
  finalOnly: z.boolean().optional(), muted: z.boolean().optional(),
  continuation: z.object({ taskId: z.uuid(), runId: z.uuid() }).strict().optional(),
}).strict();

type ProjectAccessApproval = (signal: AbortSignal) => Promise<boolean>;

export function miBoDevice(connection: MiBoConnection, store: Store, projects: ProjectService, agents: AgentService,
  approveProjectAccess?: ProjectAccessApproval, reportGrantChanges = false) {
  const grants = miBoDeviceGrants(store.getDataDir(), connection.instanceId, connection.deviceId);
  const root = grants.directory;
  let stopped = false;
  let fileLifecycle = new AbortController();
  const ordinaryFiles=ordinaryDeviceFiles(()=>stopped?undefined:grants.fileGrant());
  const changedRows = new Map<string, string>();

  function allowed(projectId: string, enabled = grants.read()) {
    if (enabled && projects.list().some(project => project.id === projectId && project.exists)) return projects.get(projectId);
  }
  function listGranted() {
    return grants.read() ? projects.list().filter(project => project.exists) : [];
  }
  const registeredProjects = { get: (id: string) => allowed(id), list: listGranted };
  const history = localMintBotProjectReader(registeredProjects, store.getDataDir());
  const ledger = new MintBotHandoff(path.join(root, "tasks.json"), () => {
    if (stopped || !link.online()) return;
    const snapshot = grants.read();
    for (const row of ledger.all()) {
      if (row.kind !== "session" || !row.projectId || !allowed(row.projectId, snapshot)) continue;
      const value = publicTask(row);
      const signature = JSON.stringify(value);
      if (changedRows.get(row.runId) !== signature) {
        changedRows.set(row.runId, signature);
        link.report(value);
      }
    }
  });
  const submissions = new Map<string, AbortController>();
  const turns = new Map<string, import("./mintbot-task-chat").ProjectTurnControl>();
  const inputs = new MintBotInputs(root, connection.instanceId);
  const local = localMintBotProjectSessions({
    projects: registeredProjects, agents, store, ledger, inputs, pool: new MintBotAgentPool(), submissions, turns,
    active: () => !stopped, waitEnabled: async signal => {
      signal.throwIfAborted();
      if (stopped) throw new Error("MiBo 设备连接已结束。");
    }, changed: () => {},
  });

  function publicTask(row: MintBotTaskRun) {
    return { projectId: row.projectId, sessionId: row.sessionId, runId: row.runId,
      state: row.state, basis: row.reports?.filter(report=>report.kind==="final").at(-1)?.version, result: row.result?.slice(0, 24000), error: row.error?.slice(0, 2000), reports: row.reports?.filter(report => report.kind === "progress" || report.kind === "finding").slice(-8)
        .map(report => ({ id:report.id, text:report.text.slice(0,8000), kind:report.kind, version:report.version })) };
  }
  function requireWork(id: string) {
    if (stopped || !allowed(id)) throw new Error("本机未授权 MiBo 管理该项目。");
  }
  const execute = async (action: MiBoDeviceAction, payload: unknown, expiresAt: number, approvalSignal?: AbortSignal) => {
    const signal = approvalSignal ?? AbortSignal.timeout(Math.max(1, Math.min((action === "export-file" || action === "ordinary-file-export") ? 60_000 : 15_000, expiresAt - Date.now())));
    if (stopped) throw new Error("设备连接已结束。");
    switch (action) {
      case "projects": return listGranted().map(({ id, name, exists }) => ({ id, name, exists, path: "" }));
      case "request-project-access": {
        z.object({}).strict().parse(payload);
        if (!approveProjectAccess) throw new Error("当前 EM 没有项目授权确认入口。");
        signal.throwIfAborted();
        if (grants.read()) return { status: "already_granted" };
        const approved = await approveProjectAccess(signal);
        signal.throwIfAborted();
        if (stopped) throw new Error("设备连接已结束。");
        if (!approved) return { status: "declined" };
        change(true);
        return { status: "granted" };
      }
      case "history": {
        const args = z.object({ project: projectKey }).passthrough().parse(payload);
        if (!allowed(args.project)) throw new Error("目标项目未授权读取。");
        const page = await history.read(args, signal);
        if (!allowed(args.project)) throw new Error("目标项目授权已经变化。");
        return page;
      }
      case "create": {
        const args = baseTask.extend({ title: z.string().min(1).max(120) }).strict().parse(payload);
        requireWork(args.projectId);
        return local.create(args, signal);
      }
      case "send":
      case "follow": {
        const args = sendTask.parse(payload);
        requireWork(args.projectId);
        const receipt = await (action === "send" ? local.send(args, signal) : local.follow!(args, signal));
        const run = ledger.all().find(row => row.runId === args.operationId);
        return { receipt, run: run && publicTask(run) };
      }
      case "ordinary-file-search": {
        const args=z.object({query:z.string().trim().max(256).default(""),location:z.string().max(2048).optional(),dir:z.string().max(1024).optional(),sort:z.enum(["size-asc","size-desc"]).optional()}).strict().parse(payload);
        return ordinaryFiles.search(args.query,args.location,AbortSignal.any([signal,fileLifecycle.signal]),args.dir,args.sort);
      }
      case "ordinary-file-read": {
        const {ref}=z.object({ref:z.uuid()}).strict().parse(payload);
        return ordinaryFiles.read(ref,AbortSignal.any([signal,fileLifecycle.signal]));
      }
      case "ordinary-file-export": {
        const args=z.object({ref:z.uuid(),ticket:z.string().min(24).max(128)}).strict().parse(payload);
        const active=AbortSignal.any([signal,fileLifecycle.signal]);
        const source=await ordinaryFiles.open(args.ref);
        try {
          active.throwIfAborted();source.check();
          await uploadMiBoFile(connection,args.ticket,source.handle.createReadStream({autoClose:false}),source.size,active);
          source.check();return {stored:true};
        } finally {await source.handle.close();}
      }
      case "export-file": {
        const args=z.object({projectId:projectKey,runId:z.uuid(),relative:z.string().min(1).max(1024),ticket:z.string().min(24).max(128)}).strict().parse(payload);
        requireWork(args.projectId);
        const run=ledger.all().find(row=>row.runId===args.runId&&row.projectId===args.projectId);
        if(!run) throw new Error("该文件没有已授权的任务来源。");
        const project=allowed(args.projectId)!;
        const bound=bindProjectDirectory(project.path);
        if(run.workspace&&!sameProjectDirectory(bound,run.workspace))throw new Error("任务项目目录已经变化。");
        const source=await openMiBoFile(bound,args.relative);
        try {
          requireWork(args.projectId);
          await uploadMiBoFile(connection,args.ticket,source.handle.createReadStream({autoClose:false}),source.size,signal);
          requireWork(args.projectId);
          return {stored:true};
        } finally {await source.handle.close();}
      }
      case "receipt": {
        const { runId, projectId } = z.object({ runId: z.uuid(), projectId: projectKey }).strict().parse(payload);
        requireWork(projectId);
        const run = ledger.all().find(row => row.runId === runId && row.projectId === projectId);
        if (run?.sessionId && !submissions.has(runId) && !turns.has(runId) &&
          ["recorded", "queued", "submitted", "received", "running", "uncertain"].includes(run.state)) {
          const project = allowed(projectId);
          const proof = project && projectOutcome(await readProjectSessionBranch(run.sessionId,project.path,store.getDataDir()),runId);
          requireWork(projectId);
          if (proof) ledger.transition({runId,...proof.outcome},proof.basis);
        }
        const current = ledger.all().find(row => row.runId === runId);
        return current && publicTask(current);
      }
      case "stop": {
        const { runId, projectId } = z.object({ runId: z.uuid(), projectId: projectKey }).strict().parse(payload);
        requireWork(projectId);
        const run = ledger.all().find(row => row.runId === runId && row.projectId === projectId);
        if (!run) throw new Error("目标设备没有该执行回执。");
        const controller = submissions.get(runId);
        if (controller) controller.abort();
        const turn = turns.get(runId);
        if (turn?.live()) {
          const reply = await turn.stop();
          if (reply.stopTimedOut) throw new Error("停止已请求，原执行尚待确认。");
          return { stopped: true };
        }
        if (!controller && ["queued", "recorded", "running", "submitted"].includes(run.state)) {
          throw new Error("原执行状态尚待核对。");
        }
        return { stopped: true };
      }
      case "guide": {
        const args = z.object({ runId:z.uuid(), projectId:projectKey, text:z.string().trim().min(1).max(12000),
          kind:z.enum(["note","scope"]), key:z.string().min(1).max(300), version:z.number().int().positive() }).strict().parse(payload);
        requireWork(args.projectId);
        const run = ledger.all().find(row => row.runId === args.runId && row.projectId === args.projectId);
        if (!run) throw new Error("目标设备没有该执行回执。");
        const duplicate = ledger.inputReceipt(run.id,run.runId,args.key,args);
        if (duplicate) return duplicate;
        if (!turns.get(run.runId)?.live()) throw new Error("原执行已经结束。");
        return ledger.append(run.id,run.revision,args.key,args.text,args.kind,false,undefined,args.version,{ sender:"user",publicOnly:false,projectId:args.projectId });
      }
      case "hold": {
        const args = z.object({ runId:z.uuid(), projectId:projectKey, paused:z.boolean() }).strict().parse(payload);
        requireWork(args.projectId);
        if (!ledger.all().some(row => row.runId === args.runId && row.projectId === args.projectId)) throw new Error("目标设备没有该执行回执。");
        return ledger.setPaused(args.runId,args.paused);
      }
      case "conversation": {
        const { runId, projectId } = z.object({ runId: z.uuid(), projectId: projectKey }).strict().parse(payload);
        const project = allowed(projectId);
        const run = ledger.all().find(row => row.runId === runId && row.projectId === projectId);
        if (!project || !run?.sessionId) throw new Error("没有获准读取的会话执行记录。");
        const entries = await readProjectSessionBranch(run.sessionId,project.path,store.getDataDir());
        if (!allowed(projectId)) throw new Error("目标项目授权已经变化。");
        return trackedConversation(entries,runId,run.instruction,turns.get(runId)?.live() ?? false).map(row => ({
          ...row, text: row.text.slice(0,40000),
        }));
      }
    }
  };
  const link = watchMiBoDevice(connection, execute, !!approveProjectAccess);
  function change(enabled: boolean) {
    grants.change(enabled);
    if (!enabled) for (const request of submissions.values()) request.abort();
    if (reportGrantChanges) link.projectGrantsChanged();
  }
  function changeFiles(enabled:boolean,folders?:string[]){
    grants.changeFiles(enabled,folders);fileLifecycle.abort();fileLifecycle=new AbortController();
    if(reportGrantChanges)link.projectGrantsChanged();
  }
  return { change, changeFiles, online: link.online, close() {
    fileLifecycle.abort();
    stopped = true;
    for (const request of submissions.values()) request.abort();
    link.close();
  }};
}
