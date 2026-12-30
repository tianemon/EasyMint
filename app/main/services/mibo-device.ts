import { mkdirSync, lstatSync } from "node:fs";
import { ordinaryReadPathInput,textRangeFields } from "../../shared/mibo-ordinary-file";
import {DeviceCommandLogs} from "./device-command-log";
import { deviceCommandRequest } from "../../shared/mibo-device-command";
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
import { projectSessionStatus, localMintBotProjectReader } from "./mintbot-history-mcp";
import { localMintBotProjectSessions } from "./mintbot-local-sessions";
import { isWithin } from "./permission/access-policy";
import { ordinaryExportPathInput } from "../../shared/mibo-ordinary-file";
import { ordinaryDeviceFiles, validateOrdinaryFolder } from "./mibo-ordinary-files";
import { saveDeviceDocument } from "./mibo-device-document";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { readProjectSessionBranch } from "./project-session-read";
import { projectOutcome, trackedConversation } from "./mintbot-task-chat";
import { openMiBoFile } from "./mibo-file-source";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
import { uploadMiBoFile } from "./mibo-file-wire";
import { watchMiBoDevice } from "./mibo-link";
import {deviceReceiptPage,deviceReceiptPreview,receiptPageRequest} from "./mibo-device-receipt";
import { readMiBoDeviceStatus, supportsMiBoDeviceStatus } from "./mibo-device-status";

const projectKey = z.string().min(1).max(500);
const sessionKey = z.string().min(1).max(256);
const baseTask = z.object({ projectId: projectKey, requestId: z.uuid(), operationId: z.uuid(), workspaceId: z.string().optional() });
const sendTask = baseTask.extend({ mode:z.enum(["steer","followUp"]).optional(), sessionId: sessionKey, instruction: z.string().min(1), title: z.string().optional(),
  finalOnly: z.boolean().optional(), muted: z.boolean().optional(),
  continuation: z.object({ taskId: z.uuid(), runId: z.uuid() }).strict().optional(),
}).strict();

type ProjectAccessApproval = (signal: AbortSignal) => Promise<boolean>;

export function miBoDevice(connection: MiBoConnection, store: Store, projects: ProjectService, agents: AgentService,
  approveProjectAccess?: ProjectAccessApproval, reportGrantChanges = false, performPet?:(payload:unknown)=>boolean) {
  const grants = miBoDeviceGrants(store.getDataDir(), connection.instanceId, connection.deviceId);
  const root = grants.directory;
  let stopped = false;
  let statusSampling = false;
  let projectLifecycle = new AbortController();
  let statusLifecycle = new AbortController();
  let fileLifecycle = new AbortController();
  const commandLogs=new DeviceCommandLogs();
  const ordinaryFiles=ordinaryDeviceFiles(()=>stopped?undefined:grants.fileGrant());
  const changedRows = new Map<string,{state:MintBotTaskRun["state"];signature:string}>();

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
    for (const row of ledger.deviceRuns()) {
      if (!row.projectId || !allowed(row.projectId, snapshot)) continue;
      const previous=changedRows.get(row.runId);
      if(previous?.state===row.state&&["result","failed","stopped","interrupted"].includes(row.state))continue;
      const value = deviceReceiptPreview(row);
      const signature = JSON.stringify(value);
      if (previous?.signature !== signature) {
        changedRows.set(row.runId,{state:row.state,signature});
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

  function requireWork(id: string) {
    if (stopped || !allowed(id)) throw new Error("本机未授权 MiBo 管理该项目。");
  }
  const execute = async (action: MiBoDeviceAction, payload: unknown, expiresAt: number, approvalSignal?: AbortSignal) => {
    const signal = approvalSignal ?? AbortSignal.timeout(Math.max(1, Math.min((action === "export-file" || action === "ordinary-file-export") ? 60_000 : 15_000, expiresAt - Date.now())));
    if (stopped) throw new Error("设备连接已结束。");
    switch (action) {
      case "perform-pet":
        signal.throwIfAborted();
        return expiresAt>Date.now() && !!performPet?.(payload);
      case "device-command": {
        const input = deviceCommandRequest.parse(payload);
        if("logRef" in input){
          const active=AbortSignal.any([signal,statusLifecycle.signal,projectLifecycle.signal]);
          const data=await commandLogs.read(input.logRef,input,active,project=>{
            if(stopped||!grants.commands()||store.getSettings().chatPermissionMode==="readonly"||project&&!allowed(project))
              throw new Error("设备或项目授权已失效。");
          });
          return {code:0,stdout:data.text,stderr:"",truncated:data.truncated,nextOffset:data.nextOffset,notice:data.notice,platform:process.platform,cwd:"",timedOut:false};
        }
        const timeout = AbortSignal.timeout(input.timeoutMs);
        if (input.project && input.cwd) throw new Error("请只指定项目或目录之一。");
        const active = AbortSignal.any([signal, statusLifecycle.signal, timeout, ...(input.project ? [projectLifecycle.signal] : [])]);
        const guard = () => {
          if (stopped || !grants.commands()) throw new Error("未获准操作电脑。请在目标电脑的 MiBo 设备设置中开启「操作电脑」。");
          if (store.getSettings().chatPermissionMode === "readonly") throw new Error("目标电脑为只读模式。");
          if (input.project && !allowed(input.project)) throw new Error("目标项目不可用或未授权。");
        };
        guard();
        const cwd = input.project ? allowed(input.project)!.path : input.cwd ?? path.join(store.getDataDir(),"device-workspaces",connection.instanceId);
        if (input.cwd) {
          if (path.resolve(cwd)===path.parse(cwd).root) throw new Error("请选择普通资料目录。");
          const chosen = validateOrdinaryFolder(cwd);
          if (projects.list().some(p => p.exists && (isWithin(chosen.cwd,p.path)||isWithin(p.path,chosen.cwd))))
            throw new Error("工作目录与登记项目重叠，请使用项目 ID。");
        } else if (!input.project) {
          mkdirSync(cwd,{recursive:true});
          if (lstatSync(cwd).isSymbolicLink()) throw new Error("设备工作目录不可用。");
        }
        const dir=bindProjectDirectory(cwd);
        const {execShell}=await import("./shell-service");
        const capture=commandLogs.capture(input.project);
        const result=await execShell(dir.cwd,input.command,()=>{},()=>{},{
          capture:capture.append,
          signal:active, ownerId:"mibo-device-"+connection.deviceId, guard:()=>{
            guard();
            if (!sameProjectDirectory(dir,bindProjectDirectory(cwd))) throw new Error("工作目录已改变。");
          },
        });
        const logs=capture.finish();
        guard();
        signal.throwIfAborted();
        if (active.aborted && !timeout.aborted) throw new Error("设备授权已经变化。");
        return {...result,...(logs.length?{logs,notice:"大输出已转存到本设备临时日志，15 分钟内用 logRef 读取。truncated=true 表示写入失败，输出不完整。"}:{}),truncated:!!result.truncated,timedOut:timeout.aborted,platform:process.platform,cwd:dir.cwd};
      }
      case "device-status": {
        if (statusSampling) throw new Error("这台设备正在采集状态。");
        statusSampling = true;
        try { return await readMiBoDeviceStatus(payload, expiresAt, AbortSignal.any([signal, statusLifecycle.signal]), () => !stopped && grants.commands()); }
        finally { statusSampling = false; }
      }
      case "project-controls": {
        const grant=projectLifecycle.signal;
        const {projectCommand,manageProject}=await import("./project-plugins/management");
        const {projectId,command}=z.strictObject({projectId:projectKey,command:projectCommand}).parse(payload);
        const project=allowed(projectId);
        if(!project)throw Error("项目不可用或未授权。");
        const check=()=>{
          signal.throwIfAborted();grant.throwIfAborted();
          requireWork(projectId);
          if(allowed(projectId)?.path!==project.path)throw Error("项目目录已变化。");
          if((command.action==="configure"||command.action==="schedule")&&store.getSettings().chatPermissionMode==="readonly")
            throw Error("目标电脑为只读模式。");
        };
        check();
        // Only a paired desktop owns project directories and the project plugin host.
        const desktop=process.env.EASYMINT_STANDALONE==="true"?undefined:await import("./project-plugins/host");
        if(!desktop)throw Error("目标设备未提供项目工作台。");
        check();
        const result=await manageProject(desktop.projectPlugins(store,project.path),projectId,command,check,agents.desktopSchedules);
        check();
        return result;
      }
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
        const {transcript,...args} = z.object({ project: projectKey,transcript:z.literal(true).optional() }).passthrough().parse(payload);
        if (!allowed(args.project)) throw new Error("目标项目未授权读取。");
        const page = await history.read(args, signal, undefined, transcript);
        if (!allowed(args.project)) throw new Error("目标项目授权已经变化。");
        if (args.action === "list_sessions" && "sessions" in page && Array.isArray(page.sessions)) {
          return { ...page, sessions: page.sessions.map(row => ({
            ...row, status: projectSessionStatus(agents.getBusyState(row.sessionId)),
          })) };
        }
        return page;
      }
      case "create": {
        const args = baseTask.extend({ title: z.string().min(1) }).strict().parse(payload);
        requireWork(args.projectId);
        return local.create(args, signal);
      }
      case "send":
      case "follow": {
        const args = sendTask.parse(payload);
        requireWork(args.projectId);
        const receipt = await (action === "send" ? local.send(args, signal) : local.follow!(args, signal));
        const [run] = ledger.deviceRuns(args.projectId,args.operationId);
        return { receipt, run: run && deviceReceiptPreview(run) };
      }
      case "ordinary-file-write":
        return saveDeviceDocument(root, () => stopped ? undefined : grants.documentGrant(), payload, expiresAt, signal);
      case "ordinary-file-search": {
        const args=z.object({query:z.string().trim().default(""),location:z.string().max(2048).optional(),dir:z.string().max(1024).optional(),sort:z.enum(["size-asc","size-desc"]).optional(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().positive().optional()}).strict().parse(payload);
        return ordinaryFiles.search(args.query,args.location,AbortSignal.any([signal,fileLifecycle.signal]),args.dir,args.sort,args.offset,args.limit);
      }
      case "ordinary-file-read": {
        const args=z.union([z.object({ref:z.uuid(),...textRangeFields}).strict(),ordinaryReadPathInput]).parse(payload);
        return ordinaryFiles.read("ref" in args?args.ref:args,AbortSignal.any([signal,fileLifecycle.signal]),args);
      }
      case "ordinary-file-export": {
        const ticket=z.string().min(24).max(128);
        const args=z.union([z.object({ref:z.uuid(),ticket}).strict(),ordinaryExportPathInput.extend({ticket})]).parse(payload);
        const active=AbortSignal.any([signal,fileLifecycle.signal]);
        active.throwIfAborted();
        const source=await ordinaryFiles.open("ref" in args?args.ref:{location:args.location,relative:args.relative});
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
          await uploadMiBoFile(connection,args.ticket,source.handle.createReadStream({autoClose:false}),source.size,AbortSignal.any([signal,projectLifecycle.signal]));
          requireWork(args.projectId);
          return {stored:true};
        } finally {await source.handle.close();}
      }
      case "receipt": {
        const { runId, projectId, fullReceipt } = z.object({ runId: z.uuid(), projectId: projectKey,
          fullReceipt:receiptPageRequest.optional() }).strict().parse(payload);
        requireWork(projectId);
        signal.throwIfAborted();
        const [run] = ledger.deviceRuns(projectId,runId);
        if(fullReceipt){
          if(!run)throw new Error("找不到该项目的任务回执。");
          const page=deviceReceiptPage(run,fullReceipt);
          signal.throwIfAborted();
          requireWork(projectId);
          return page;
        }
        if (run?.sessionId && !submissions.has(runId) && !turns.has(runId) &&
          ["recorded", "queued", "submitted", "received", "running", "uncertain"].includes(run.state)) {
          const project = allowed(projectId);
          const proof = project && projectOutcome(await readProjectSessionBranch(run.sessionId,project.path,store.getDataDir()),runId);
          requireWork(projectId);
          if (proof) ledger.transition({runId,...proof.outcome},proof.basis);
        }
        const [current] = ledger.deviceRuns(projectId,runId);
        return current && deviceReceiptPreview(current);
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
        const args = z.object({ runId:z.uuid(), projectId:projectKey, text:z.string().trim().min(1),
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
        return trackedConversation(entries,runId,run.instruction,turns.get(runId)?.live() ?? false);
      }
    }
  };
  const link = watchMiBoDevice(connection, execute, !!approveProjectAccess, () => !stopped && !!grants.documentGrant(), supportsMiBoDeviceStatus, true);
  function revokeStatus() {
    commandLogs.clear();
    statusLifecycle.abort(new Error("设备状态读取授权已撤回。"));
    statusLifecycle = new AbortController();
  }
  function change(enabled: boolean) {
    grants.change(enabled);
    if (!enabled) {
      commandLogs.clear();
      projectLifecycle.abort();
      projectLifecycle = new AbortController();
      for (const request of submissions.values()) request.abort();
    }
    if (reportGrantChanges) link.projectGrantsChanged();
  }
  function changeDevice(enabled: boolean) {
    grants.changeDevice(enabled);
    revokeStatus();
    fileLifecycle.abort();
    fileLifecycle = new AbortController();
    link.documentGrantsChanged();
  }
  return { change, changeDevice, online: link.online, close() {
    revokeStatus();
    fileLifecycle.abort();
    stopped = true;
    for (const request of submissions.values()) request.abort();
    link.close();
  }};
}
