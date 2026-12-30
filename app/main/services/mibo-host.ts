import {ordinaryTextResult} from "../../shared/mibo-ordinary-file";
import { supervisorClient } from "./mibo-update-control";
import { decodeMiBoUploads } from "./mintbot-attachments";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { featureIds } from "../../shared/mibo-features";
import { capabilityId, defaultMiBoCapabilities, miboCapabilities, miboProtocol, miBoVersionPrefix, qualifyMiBoProject, splitMiBoProject,
  type MiBoCapability, type MiBoHostRuntime } from "../../shared/mibo-runtime";
import type { MintBotProjectSessions, ProjectSessionCreated } from "../../shared/mintbot-project-sessions";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { parseMemorySettings } from "../../shared/memory";
import { AgentService } from "./agent-service";
import { miBoImageSettings } from "./mibo-image-settings";
import { Store } from "./store";
import { ProjectService } from "./project-service";
import { SessionCoordinator } from "./session-coordinator";
import { registerBotHost } from "./mintbot-lifecycle";
import { createBotRuntime, type MintBotDevice } from "./mintbot-service";
import { localMintBotProjectReader, type MintBotProjectReader } from "./mintbot-history-mcp";
import { atomicWrite, lockMiBoRuntimeDirectory } from "./native-config-storage";
import { resolveMintBotModel } from "./mintbot-model";
import { mintBotProfileStore } from "./mintbot-profile";
import { ScheduledTasks } from "./schedule/service";
import { runIndependentScheduledSession } from "./schedule/agent";
import { scheduledInstruction } from "./schedule/conversation";
import { bindProjectDirectory } from "./project-directory";
import { MiBoLink, loopback, miboError } from "./mibo-link";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { countMiBoUsage, type MiBoUsageSink } from "./mibo-token-usage";
import { transferredMiBo } from "./mibo-transfer";
import { miBoProviderSettings } from "./mibo-provider-settings";
import { localWebEnabled, miBoWebSettings } from "./mibo-web-settings";
import { MiBoChannelManager } from "./mibo-channels/manager";
import { enterpriseTransports } from "./mibo-channels/enterprise-transports";
import { personalTransports, startWeixinLogin } from "./mibo-channels/personal-transports";
import { channelAnswer } from "./mibo-channels/answer";
import {deviceTaskState as taskState, deviceReceipt, fullDeviceReceipt, legacyReceiptCoverage, type DeviceReceiptPreview} from "./mibo-device-receipt";

const modelSelection = z.object({ provider: z.string().min(1).max(128), id: z.string().min(1).max(256) }).strict();
const settingsPatch = z.object({ capabilities: z.partialRecord(capabilityId, z.boolean()).optional(), usage: z.literal(true).optional(), model: modelSelection.nullable().optional() }).strict();
const projectRows = z.array(z.object({ id: z.string(), name: z.string(), exists: z.boolean(), path: z.string() }));
const activeStates = new Set(["recorded", "queued", "submitted", "received", "running", "stopping", "uncertain"]);
const projectWorkDisabled = "普通开发会话能力已关闭。";

interface HostOptions { host: string; port: number; bootstrap: "true" | "false"; cert?: string; key?: string; deploymentMode?: MiBoHostRuntime["deploymentMode"] }

export async function startMiBoHost(root: string, options: HostOptions) {
  if (Boolean(options.cert) !== Boolean(options.key)) throw new Error("需要同时配置 TLS 证书和私钥。");
  const localListener = loopback(options.host);
  if (!options.cert && !localListener) {
    throw new Error("跨设备监听必须配置 TLS。");
  }
  const hostRuntime: MiBoHostRuntime = {
    version: process.env.EASYMINT_MIBO_VERSION,
    hosting: options.bootstrap === "true" ? "easymint" : "standalone",
    listenScope: loopback(process.env.EASYMINT_MIBO_ORIGINAL_LISTEN??options.host) ? "loopback" : "network",
    platform: process.platform,
    deploymentMode: options.bootstrap === "true" ? "local" : options.deploymentMode,
    host: { hostname: hostname() },
  };
  const tls = options.cert && options.key ? { cert: readFileSync(options.cert), key: readFileSync(options.key) } : undefined;
  const botRoot = path.join(root, "mintbot");
  mkdirSync(botRoot, { recursive: true, mode: 0o700 });
  const release = await lockMiBoRuntimeDirectory(path.join(root, ".mibo-runtime-owner"));
  if (existsSync(path.join(root,transferredMiBo))) {
    release();
    throw new Error("此 MiBo 对话已交接，请连接接管实例。");
  }
  const settings = path.join(botRoot, "capabilities.json");
  let configured = { ...defaultMiBoCapabilities };
  let runtime: ReturnType<typeof createBotRuntime> | undefined;
  let lifecycle: ReturnType<typeof registerBotHost>;
  let schedules: ScheduledTasks | undefined;
  let agents: AgentService | undefined;
  let link: MiBoLink | undefined;
  let channels: MiBoChannelManager | undefined;
  let desktopOwner: ReturnType<MiBoLink["localOwner"]> | undefined;

  const enabled = (id: string): boolean => {
    if (id === "automatic-discovery") return configured[id] && enabled("follow-up");
    if (id === "follow-up") return configured[id] && configured.web;
    if (id === "memory-maintenance") return configured[id] && configured.memory;
    return configured[id as MiBoCapability] ?? false;
  };
  const capabilities = () => Object.entries(miboCapabilities).map(([id, item]) => ({
    id, ...item, configured: configured[id as MiBoCapability], enabled: enabled(id),
  }));
  function localProjectCatalogState() {
    if (options.bootstrap !== "true") return "available";
    const owner = desktopOwner;
    if (!owner) return "device_offline";
    if (!miBoDeviceGrants(root, owner.instanceId, owner.deviceId).read()) return "project_access_denied";
    return link?.device(owner.deviceId)?.executionOnline ? "available" : "device_offline";
  }
  class MiBoStore extends Store {
    override get useMintModelDefaults() { return false; }
    override getProjects() {
      return localProjectCatalogState() === "available" ? super.getProjects() : [];
    }
    override getSettings() {
      const existing = super.getSettings();
      return { ...existing, ...(options.bootstrap === "true" ? { defaultProjectDir: botRoot } : {}),
        memory: { ...parseMemorySettings(existing.memory), enabled: enabled("memory"), background: false } };
    }
  }
  const receiptPulls=new Map<string,{latest?:DeviceReceiptPreview}>();
  function readFullReceipt(deviceId:string, preview:DeviceReceiptPreview, signal?:AbortSignal) {
    const connection=link;
    if(!connection)throw new Error("设备连接已结束。");
    return fullDeviceReceipt(preview,fullReceipt=>connection.request(deviceId,"receipt",
      {projectId:preview.projectId,runId:preview.runId,fullReceipt},signal),signal);
  }
  const applyReceipt = (deviceId:string,value:unknown) => {
    const parsed=deviceReceipt.safeParse(value);
    if(!parsed.success)return;
    const preview=parsed.data;
    const id=qualifyMiBoProject(deviceId,preview.projectId), key=id+"/"+preview.runId;
    const pending=receiptPulls.get(key);
    if(!preview.snapshot){
      if(pending)pending.latest=undefined;
      runtime?.receiveDeviceReceipt(id,preview.runId,{...preview,legacyCoverage:legacyReceiptCoverage(preview)});
      return;
    }
    const task=runtime?.remoteTasks().find(row=>row.projectId===id&&row.runId===preview.runId);
    if(!task||task.sessionId!==preview.sessionId||!activeStates.has(task.state))return;
    if(pending){
      if(pending.latest?.snapshot?.hash!==preview.snapshot.hash)pending.latest=preview;
      return;
    }
    const pull:{latest?:DeviceReceiptPreview}={latest:preview};
    receiptPulls.set(key,pull);
    void (async()=>{
      while(pull.latest){
        const next:DeviceReceiptPreview=pull.latest;
        try{
          const result=await readFullReceipt(deviceId,next);
          if(pull.latest===next)runtime?.receiveDeviceReceipt(id,next.runId,result);
        }catch {
          // Never adopt the truncated preview. The regular receipt read or a
          // device reconnect can resume from its actual durable task record.
        }
        if(pull.latest===next)pull.latest=undefined;
      }
      receiptPulls.delete(key);
    })();
  };
  const routes = new Map<string, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown>();

  async function invoke(method: string, args: unknown[], clientId?: string): Promise<unknown> {
    if(method==="plugins"&&(!clientId||!link||!link.access(clientId)?.manage||z.object({instanceId:z.uuid()}).parse(args[0]).instanceId!==link.instanceId))throw Error("请从当前主机管理设备操作。");
    if (method === "set-extension") {
      const input = z.object({ instanceId: z.uuid(), id: z.enum(featureIds), enabled: z.boolean() }).strict().parse(args[0]);
      if (!clientId || !link || input.instanceId !== link.instanceId || !link.access(clientId)?.manage)
        throw new Error("请从当前 MiBo 的管理设备修改扩展。");
      await invoke("config", [{ capabilities: { [input.id]: input.enabled } }], clientId);
      return enabled(input.id);
    }
    if (method === "config") {
      const config = settingsPatch.parse(args[0]);
      if (config.usage) return { usage: link?.usage() ?? [] };
      if (config.model !== undefined) await invoke("save-profile", [{ preferences: { model: config.model } }]);
      if (config.capabilities) {
        const next = { ...configured, ...config.capabilities };
        const persisted = options.bootstrap === "true" && !next.web ? { ...next, webExplicit: true } : next;
        atomicWrite(settings, JSON.stringify(persisted));
        configured = next;
        if (enabled("schedule")) schedules?.wake();
        else schedules?.sleep();
        agents?.memory.frontActivity();
        if (enabled("memory")) void agents?.memory.resume().catch(console.warn);
        runtime?.capabilityChanged();
        link?.emit("mintbot:settings-changed");
      }
      return { capabilities: capabilities(), maintenance:runtime?.candidateUsage() };
    }
    if (method === "read-memory") return agents?.memory.readDocument("bot");
    if (method === "save-memory") {
      if (!enabled("memory")) throw new Error("MiBo 记忆已停用。");
      const input = z.object({ content: z.string().max(1_000_000), hash: z.string() }).strict().parse(args[0]);
      return agents?.memory.saveDocument(input.content, input.hash, "bot");
    }
    const handler = routes.get("mintbot:" + method);
    if (!handler) throw new Error("该操作在当前 MiBo 运行时中不可用。");
    if (method === "add-attachments") {
      args = [decodeMiBoUploads(args[0])];
    } else if (method === "send") {
      const original = z.record(z.string(), z.unknown()).parse(args[0]);
      const { source: _localWindow, ...input } = original;
      args = [input];
    }
    // Authorization was completed at the service transport. No DOM event crosses the boundary.
    const event = clientId ? { miboClientId: clientId } : undefined;
    const result = await handler(event as unknown as Electron.IpcMainInvokeEvent, ...args);
    if (method === "save-persona-settings" || method === "save-role-settings" || method === "save-appearance" || method === "save-profile") link?.emit("mintbot:settings-changed");
    return result;
  }

  try {
    const hasSettings = existsSync(settings);
    const persisted = hasSettings
      ? z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(settings, "utf8")))
      : {};
    for (const id of capabilityId.options) if (typeof persisted[id] === "boolean") configured[id] = persisted[id];
    if (options.bootstrap === "true") configured.web = localWebEnabled(persisted);
    const store = new MiBoStore(root, options.bootstrap === "true" ? botRoot : undefined);
    const projects = new ProjectService(store);
    const localHistory = localMintBotProjectReader(projects, root);
    const profile = mintBotProfileStore(botRoot);
    const images = miBoImageSettings(store,options.bootstrap==="true");
    const providerSettings = miBoProviderSettings(store, profile);
    const workspace = bindProjectDirectory(botRoot);
    const updateControl=supervisorClient();
    const gateway: MiBoLink = link = new MiBoLink(root, tls, invoke, async (clientId) => {
      const modelDir = path.join(store.getModelDataDir(), "agent");
      let model: Awaited<ReturnType<typeof resolveMintBotModel>> | null = null, modelError: string | undefined;
      let providerConfigured = false;
      try {
        providerConfigured = await providerSettings.configured();
        model = await resolveMintBotModel(store, profile.profile().model);
      }
      catch (error) { modelError = miboError(error); }
      return { protocol: miboProtocol, ...(updateControl?{hostUpdateProtocol:updateControl.protocol,
        hostUpdateProgress:updateControl.progress,hostUpdateEvents:updateControl.events,
        hostUpdateComponents:updateControl.components,hostGuardVersion:updateControl.guardVersion,
        ...(process.env.EASYMINT_MIBO_UPGRADE_PROBE==="1"?{hostUpgradeProbe:1}:{}), ...(process.env.EASYMINT_MIBO_SPLIT_WORKER==="1"?{hostUpdateTopology:1 as const}:{}), ...(process.env.EASYMINT_MIBO_HOST_RECOVERY_PROTOCOL==="1"?{hostRecoveryProtocol:1 as const}:{})}:{}), petProtocol:2, petEmotions:true, petProps:true, mobilePetProtocol:2, personaPreset:profile.interaction.effective().preset??undefined, instanceId: gateway.instanceId, state: model ? "connected" : "needs-model",
        model: model && { provider: model.provider, id: model.id }, modelError, authPath: path.join(modelDir, "auth.json"),
        modelsPath: path.join(modelDir, "models.json"), providerConfigured,
        hostRuntime: { ...hostRuntime, version: hostRuntime.version && miBoVersionPrefix + hostRuntime.version },
        clientDevice: { sameHost: clientId && clientId === desktopOwner?.deviceId ? true : null }, historyPaging: true, imageSettings: true, appearanceStyle:profile.profile().style, capabilities: capabilities(),
        activePlans: schedules?.list(undefined,"status").filter(entry => entry.task.state === "active").slice(0,12)
          .map(({task}) => ({id:task.id,title:task.title,nextAt:task.nextAt,target:task.sessionTarget})) ?? [] };
    }, applyReceipt, deviceId => {
      for (const task of runtime?.remoteTasks() ?? []) {
        if (!task.projectId || !activeStates.has(task.state) || splitMiBoProject(task.projectId)?.deviceId !== deviceId) continue;
        const projectId = task.projectId;
        void device.receipt?.(task).then(receipt => {
          if (receipt) runtime?.receiveDeviceReceipt(projectId, task.runId, receipt);
        }).catch(() => {});
      }
    },updateControl);

    const webStore = options.bootstrap === "true" ? new Store(botRoot) : store;
    (await import("./api-clients")).setMiBoWebSettingsRoot(webStore.getDataDir());
    const hostWeb = miBoWebSettings(webStore, gateway.instanceId);
    const fileLinks=gateway.configureFileLinks(process.env.EASYMINT_MIBO_SHARE_ORIGIN,()=>runtime?.chatGeneration());
    routes.set("mintbot:host-web-settings", () => hostWeb.read());
    routes.set("mintbot:save-host-web-settings", async (event, input) => {
      const { miboClientId } = event as unknown as { miboClientId?: string };
      const result = await hostWeb.save(input, () => Boolean(miboClientId && gateway.access(miboClientId)?.manage));
      gateway.emit("mintbot:settings-changed");
      return result;
    });
    routes.set("mintbot:image-settings",()=>images.read());
    routes.set("mintbot:save-image-settings",async(event,input)=>{
      const {miboClientId}=event as unknown as {miboClientId?:string};
      await images.save(input,()=>Boolean(miboClientId&&gateway.access(miboClientId)?.manage));
      gateway.emit("mintbot:settings-changed");
    });
    routes.set("mintbot:providers", () => providerSettings.read());
    routes.set("mintbot:provider-catalog", (_event, provider) => providerSettings.catalog(provider));
    routes.set("mintbot:save-providers", async (_event, input) => {
      const saved = await providerSettings.save(input);
      gateway.emit("mintbot:settings-changed");
      return saved;
    });
    routes.set("mintbot:copy-provider", async (_event, input) => {
      const copied = await providerSettings.copy(input);
      gateway.emit("mintbot:settings-changed");
      return copied;
    });

    const projectHistory: MintBotProjectReader = {
      async read(raw, signal, requestedAt, transcript) {
        const args = z.object({ action: z.string(), project: z.string().optional(), limit: z.number().optional(),
          query: z.string().optional(), offset: z.number().optional() }).passthrough().parse(raw);
        if (args.action === "list_projects") {
          const state = localProjectCatalogState();
          const local = state === "available" ? await localHistory.read({ action: "list_projects" }, signal, requestedAt) : undefined;
          const rows = local && "projects" in local ? projectRows.parse(local.projects) : [];
          const blocked = state === "available" ? undefined : {
            status: state,
            message: state === "project_access_denied"
              ? "MiBo 尚未获准查看本机项目。可在 MiBo 设置 → 设备中开启「操作项目」。未授权不能判断本机有没有项目。"
              : "本机 EasyMint 设备暂未连接，无法读取项目目录。",
          } as const;
          const remote = await Promise.all(gateway.devices().filter(device => device.executionOnline && device.id !== desktopOwner?.deviceId).map(async device => {
            const projects = await gateway.request(device.id, "projects", {}, signal).catch(() => []);
            return projectRows.parse(projects).map(project => ({
              ...project, id: qualifyMiBoProject(device.id, project.id), name: project.name + " · " + device.label, deviceId: device.id,
            }));
          }));
          signal?.throwIfAborted();
          const filter = args.query?.toLowerCase() ?? "";
          const all = [...rows, ...remote.flat()].filter(p => p.name.toLowerCase().includes(filter) || p.id === args.query);
          if (blocked && !all.length) return blocked;
          const offset = args.offset ?? 0, limit = args.limit ?? all.length;
          return { projects: all.slice(offset, offset + limit), total: all.length, nextOffset: offset + limit < all.length ? offset + limit : null,
            ...(blocked ? { localProjectAccess: blocked } : {}) };
        }
        const target = args.project && splitMiBoProject(args.project);
        if (!target) return localHistory.read(raw, signal, requestedAt, transcript);
        const page = z.record(z.string(), z.unknown()).parse(await gateway.request(target.deviceId, "history", { ...args, project: target.projectId, ...(transcript?{transcript:true}:{}) }, signal));
        if (Array.isArray(page.sessions)) page.sessions = page.sessions.map(session => {
          const row = z.record(z.string(), z.unknown()).parse(session);
          return { ...row, path: undefined, file: undefined };
        });
        return { ...page, projectId: args.project, path: undefined, file: undefined } as unknown as Awaited<ReturnType<MintBotProjectReader["read"]>>;
      },
    };

    function remoteTarget(id: string) {
      const target = splitMiBoProject(id);
      if (!target) throw new Error("请从已授权 EM 设备的会话目录选择目标。");
      return target;
    }
    function remoteWorkTarget(id: string) {
      if (!enabled("project-work")) throw new Error(projectWorkDisabled);
      return remoteTarget(id);
    }
    async function submit(action: "send" | "follow", input: Parameters<MintBotProjectSessions["send"]>[0], signal: AbortSignal) {
      const target = remoteWorkTarget(input.projectId);
      const taskId = input.continuation?.taskId ?? input.operationId;
      const previous = runtime?.remoteTasks().find(task => task.id === taskId);
      runtime?.rememberDeviceTask({ id: taskId, runId: input.operationId, revision: previous ? previous.revision + 1 : 1,
        kind: "session", title: input.title || input.instruction.slice(0, 60), instruction: input.instruction,
        projectId: input.projectId, sessionId: input.sessionId, requestId: input.requestId, trackedSession: true,
        state: "recorded", muted: input.muted, finalOnly: input.finalOnly });
      try {
        const result = z.object({ receipt: z.object({ sessionId: z.string(), execution: z.number(), state: taskState, title: z.string() }),
          run: deviceReceipt.optional() }).parse(await gateway.request(target.deviceId, action, { ...input, projectId: target.projectId }, signal));
        if (result.receipt.sessionId !== input.sessionId) throw new Error("目标设备回执和原会话不匹配。");
        if (result.run) applyReceipt(target.deviceId, result.run);
        return { ...result.receipt, taskId, projectId: input.projectId };
      } catch (error) {
        runtime?.receiveDeviceReceipt(input.projectId, input.operationId, { state: "uncertain", error: miboError(error) });
        throw error;
      }
    }

    const projectSessions: MintBotProjectSessions = {
      async create(input, signal) {
        const target = remoteWorkTarget(input.projectId);
        const receipt = z.object({ sessionId: z.string(), title: z.string() }).parse(
          await gateway.request(target.deviceId, "create", { ...input, projectId: target.projectId }, signal));
        return { ...receipt, projectId: input.projectId } satisfies ProjectSessionCreated;
      },
      send: (input, signal) => submit("send", input, signal),
      follow: (input, signal) => submit("follow", input, signal),
    };
    const device: MintBotDevice = {
      projectHistory, projectSessions,
      projectControls(project,command,signal){
        const target=splitMiBoProject(project)??(desktopOwner?{deviceId:desktopOwner.deviceId,projectId:project}:undefined);
        if(!target)throw Error("请选择已配对电脑上的项目");
        return gateway.request(target.deviceId,"project-controls",{projectId:target.projectId,command},signal);
      },
      runCommand:(deviceId,payload,signal)=>gateway.deviceCommand(deviceId,payload,signal),
      readStatus:(deviceId,signal)=>gateway.deviceStatus(deviceId,{},signal),
      writeDocument:(deviceId,payload,signal)=>gateway.request(deviceId,"ordinary-file-write",payload,signal),
      exportOrdinaryFile:(...args)=>gateway.ordinaryExportPath(...args),
      readDeviceText:async(deviceId,payload,signal)=>ordinaryTextResult.parse(
        await gateway.request(deviceId,"ordinary-file-read",payload,signal)),
      ordinaryFiles:{
        search:(...args)=>gateway.ordinarySearch(...args),
        read:async(deviceId,ref,signal,range)=>ordinaryTextResult.parse(await gateway.request(deviceId,"ordinary-file-read",{ref,...range},signal)),
        export:(...args)=>gateway.ordinaryExport(...args),
      },
      async exportFile(task,relative,id,owner,signal) {
        const target=remoteTarget(task.projectId??"");
        return gateway.exportFile(target.deviceId,{id,owner,name:path.basename(relative),projectId:target.projectId,runId:task.runId,relative},signal);
      },
      async receipt(task) {
        if (!task.projectId) return;
        const target = remoteTarget(task.projectId);
        const raw = await gateway.request(target.deviceId, "receipt", { projectId: target.projectId, runId: task.runId });
        if (raw == null) return;
        const receipt = deviceReceipt.parse(raw);
        if (receipt.projectId !== target.projectId || receipt.runId !== task.runId ||
          receipt.sessionId && receipt.sessionId !== task.sessionId) throw new Error("设备回执和原任务不匹配。");
        return readFullReceipt(target.deviceId,receipt);
      },
      async conversation(task) {
        const target = remoteTarget(task.projectId ?? "");
        return z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })).parse(
          await gateway.request(target.deviceId, "conversation", {projectId:target.projectId,runId:task.runId}));
      },
      async guide(task,text,kind,key,version,signal) {
        const target = remoteTarget(task.projectId ?? "");
        await gateway.request(target.deviceId,"guide",{projectId:target.projectId,runId:task.runId,text,kind,key,version},signal);
      },
      async hold(task,paused) {
        const target = remoteTarget(task.projectId ?? "");
        await gateway.request(target.deviceId,"hold",{projectId:target.projectId,runId:task.runId,paused});
      },
      async stop(task) {
        const target = remoteTarget(task.projectId ?? "");
        await gateway.request(target.deviceId, "stop", { projectId: target.projectId, runId: task.runId });
      },
      async scheduleTarget(projectId, sessionId, signal) {
        const page = await projectHistory.read({ action: "read_turns", project: projectId, sessionId, maxChars: 200 }, signal);
        if (!("sessionId" in page) || page.sessionId !== sessionId) throw new Error("目标设备尚未返回该会话。");
        return { kind: "development", sessionId, projectId, cwd: workspace.cwd };
      },
    };
    const timer = schedules = new ScheduledTasks({
      file: path.join(root, "scheduled-tasks", "schedules.sqlite"), owner: "mibo",
      workspace: (_project, target) => target?.kind === "development" && !splitMiBoProject(target.projectId ?? "")
        ? bindProjectDirectory(target.cwd) : bindProjectDirectory(botRoot),
      interruption(origin) {
        const clientId = runtime?.requestClient(origin?.requestId);
        if (clientId && !gateway.access(clientId)?.projects) return "发起设备已解除配对或失去项目操作权限。";
      },
      async execute(task, run, validate) {
        if (!enabled("schedule")) return { text: "定时任务能力已关闭。", interrupted: true };
        const target = task.sessionTarget;
        if (target?.kind === "mintbot") {
          if (!runtime) throw new Error("MiBo 对话未就绪。");
          return runtime.schedule(task, run);
        }
        if (target?.kind === "development" && target.projectId && splitMiBoProject(target.projectId)) {
          if (!enabled("project-work")) return { text: projectWorkDisabled + "本次定时执行已跳过。", interrupted: true };
          const receipt = await projectSessions.send({ requestId: run.id, operationId: run.id, projectId: target.projectId,
            sessionId: target.sessionId, instruction: scheduledInstruction(task, run), title: task.title, muted: true }, run.signal);
          run.started();
          try {
            while (true) {
              run.signal.throwIfAborted();
              const current = runtime?.remoteTasks().find(item => item.runId === receipt.taskId);
              if (current && !activeStates.has(current.state)) {
                return { text: current.result ?? current.error ?? "", failed: current.state !== "result" };
              }
              if (current) {
                const next = await device.receipt?.(current).catch(() => undefined);
                if (next) runtime?.receiveDeviceReceipt(target.projectId, current.runId, next);
              }
              await delay(2000, undefined, { signal: run.signal });
            }
          } finally {
            if (run.signal.aborted) await device.stop?.({ projectId: target.projectId, runId: run.id } as MintBotTaskRun).catch(() => {});
          }
        }
        if (target?.kind === "development") return { text: "请在 MiBo 中重新绑定该计划的开发会话与设备。", failed: true };
        if (!target && task.kind === "agent" && task.newSession) {
          // 旧计划每次独立运行，仍由 validate 核对原工作区身份。
          return runIndependentScheduledSession(store, path.join(root, "scheduled-tasks"), task, run, validate, undefined, () => enabled("web"));
        }
        return {text:"计划缺少所属的 MiBo 会话，无法确认来源。",interrupted:true};
      },
      notify(notice, publication) {
        if (publication) gateway.notifyMessage(publication);
        gateway.emit("mintbot:schedule-notice", notice);
      },
      changed() { gateway.emit("mintbot:changed"); },
    });
    const usage: MiBoUsageSink = entry => {
      try { gateway.countUsage(entry); } catch(error) { console.warn("[mibo] 用量记录暂不可用",miboError(error)); }
    };
    const connections = channels = new MiBoChannelManager(root, gateway.instanceId, [...enterpriseTransports, ...personalTransports],
      channelAnswer(store, () => profile.profile().model, usage), startWeixinLogin, () => gateway.emit("mintbot:settings-changed"),
      () => runtime?.wakeConnections(), group => gateway.notifyGroupTraffic(group), () => runtime?.bindGroupForward(), () => runtime?.chatGeneration());
    const manager = (event: Electron.IpcMainInvokeEvent) => {
      const clientId = (event as unknown as { miboClientId?: string } | undefined)?.miboClientId ?? "";
      return { clientId, canManage: () => Boolean(clientId && gateway.access(clientId)?.manage) };
    };
    routes.set("mintbot:host-connections", event => connections.read(manager(event)));
    routes.set("mintbot:clear-host-connection-history", (event, input) => connections.clearHistory(input, manager(event)));
    routes.set("mintbot:host-group-resources", (event, input) => connections.groupResources(input, manager(event)));
    routes.set("mintbot:save-host-connection", (event, input) => connections.saveFromClient(input, manager(event)));
    routes.set("mintbot:begin-weixin-login", (event, input) => connections.weixinLogin(input, manager(event), "begin"));
    routes.set("mintbot:submit-weixin-login-pin", (event, input) => connections.submitPin(input, manager(event)));
    routes.set("mintbot:cancel-weixin-login", (event, input) => connections.weixinLogin(input, manager(event), "cancel"));
    const serviceAgents = agents = new AgentService(store, timer, "mibo",
      (reference,message) => countMiBoUsage(usage,"memory-maintenance",reference,message));
    const coordinator = new SessionCoordinator(projects, serviceAgents);
    lifecycle = registerBotHost(botRoot, host => {
      runtime = createBotRuntime(host, store, coordinator, projects, serviceAgents, "", "", device, timer, {
        // Internal owner turn only. Client RPC still requires its own paired-device grant.
        async setExtension(id,active,check){
          check();
          await invoke("config",[{capabilities:{[id]:active}}]);
          return enabled(id);
        },
        fileLinks,imageStore: images.current, channels: connections, enabled, usage, hostRuntime, emit: (channel, value) => gateway.emit(channel, value),
        notifyMessage: id => gateway.notifyMessage(id),
        sendPet: (client,payload,signal)=>payload.ticket.phone?gateway.performMobilePet(client,payload,signal):gateway.performDesktopPet(client,payload,signal),
        devices: {
          list: () => gateway.devices(), get: id => gateway.device(id),
          sameHost: id => id && id === desktopOwner?.deviceId ? true : null,
          requestProjectAccess(deviceId, signal) {
            if (!enabled("project-work") && !enabled("project-read")) throw new Error("MiBo 的项目能力已停用。");
            return gateway.request(deviceId, "request-project-access", {}, signal);
          },
        },
      });
      return runtime;
    }, {
      handle(channel, handler) { routes.set(channel, handler); },
      changed() { gateway.emit("mintbot:changed"); },
    });
    if (!lifecycle) throw new Error("MiBo 本机数据尚未就绪。");
    if (!hasSettings) {
      // Pause pre-existing plans only on first adoption. Remember that decision
      // even on an empty host so its first note reminder survives a restart.
      if (timer.list(undefined,"status").some(entry => entry.task.state === "active")) configured.schedule = false;
      atomicWrite(settings,JSON.stringify({schedule:configured.schedule}));
    }
    timer.start(!enabled("schedule"));

    const port = await gateway.listen(options.host, options.port);
    const hostName = options.host.includes(":") ? "[" + options.host + "]" : options.host;
    if (options.bootstrap === "true") {
      desktopOwner = gateway.localOwner();
      if (process.platform === "darwin") gateway.enableRemoteProfiles(desktopOwner.deviceId);
    }
    const address = { url: (tls ? "https://" : "http://") + hostName + ":" + port, instanceId: gateway.instanceId,
      ...desktopOwner };
    connections.start();
    return { address, async close() {
      await connections.close();
      await timer.close();
      await lifecycle?.close();
      await gateway.close();
      await serviceAgents.shutdown();
      release();
    } };
  } catch (error) {
    await channels?.close().catch(() => {});
    await schedules?.close().catch(() => {});
    await lifecycle?.close().catch(() => {});
    await link?.close().catch(() => {});
    await agents?.shutdown().catch(() => {});
    release();
    throw error;
  }
}
