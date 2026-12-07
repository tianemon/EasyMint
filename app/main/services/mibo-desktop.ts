import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, clipboard, dialog, shell, BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { miboCapabilities, miboChatMethods, miboConnectionData as connectionData, miboProtocol, miBoDeviceAccess, miBoDeviceInfo, miBoDeviceSettingsAction,
  miBoHostRuntime, miBoPairingInput, capabilityId, defaultMiBoCapabilities, type MiBoConnection,
  type MiBoDeviceSettingsResult, type MiBoLinkStatus } from "../../shared/mibo-runtime";
import { imageExtensions, textExtensions, attachmentFormat, checkAttachmentCount, checkAttachmentSize } from "../../shared/mintbot-attachments";
import type { MintBotAvailability, MintBotCachedHistory, MintBotHistoryPage, MintBotUpload, MintBotView } from "../../shared/mintbot";
import type { AgentService } from "./agent-service";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";
import { getNativeConfig } from "./native-config";
import { getResourcesDir } from "../utils/paths";
import { mintBotProfileStore } from "./mintbot-profile";
import { miboConfigureInput, miboLanTarget, isMiBoRenderer, readMiBoDesktopSettings,
  saveMiBoDesktopSettings, type MiBoDesktopSettings, type MiBoLanTarget } from "./mibo-desktop-settings";
import { connectMiBoInvitation, loopback, miboError, miBoFingerprint, parseMiBoAddress, rpcRequest, unlinkMiBoConnection, watchMiBoEvents } from "./mibo-link";
import { miBoLanAddresses, miBoLanTls } from "./mibo-lan";
import { miBoDevice } from "./mibo-device";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { deployMiBoBySsh, inviteMiBoBySsh, sshTargetSchema } from "./mibo-ssh";
import { readMiBoDeployment, saveMiBoDeployment, type MiBoDeployment } from "./mibo-deployment";
import { getDefineToolFn } from "./pi-sdk";
import { MiBoHistoryCache } from "./mibo-history-cache";

const serviceStatus = z.object({ protocol: z.number(), instanceId: z.uuid(), authPath: z.string(), modelsPath: z.string(),
  state: z.enum(["connected", "needs-model"]), model: z.unknown(), modelError: z.string().optional(), capabilities: z.array(z.unknown()),
  activePlans: z.array(z.unknown()).optional(), providerConfigured: z.boolean().optional(), historyPaging: z.boolean().optional(),
  hostRuntime: miBoHostRuntime.optional(), ownerId: z.uuid().optional(), access: miBoDeviceAccess.optional() });
const historyLimit = z.number().int().positive().optional();
const replicaPageSize = 80;

function disconnectedLink({ target, paused }: MiBoDesktopSettings, localHost?: MiBoConnection): MiBoLinkStatus {
  if (!target) return { state: "unconfigured" };
  const host = target.mode === "remote" ? target : localHost;
  return { state: "offline", mode: target.mode, instanceId: host?.instanceId, address: host?.url, ...(paused ? { paused: true } : {}) };
}

type DeploymentReceipt = Omit<MiBoDeployment, "server" | "certificate"> & { target: string; platform: "windows" | "linux" };
type SetupStatus = { connection: MiBoLinkStatus; deployment?: DeploymentReceipt };
type ProviderCopyReceipt = { provider: string; copiedApiKey: boolean; setup: SetupStatus };
type DeploymentAddress = { url?: string; certificate?: string; fingerprint?: string };
type ProviderChoice = "copy_provider" | "new_provider";
interface ProviderSetup {
  choices: Array<{ action: string; label: string }>;
  providers: Array<{ id: string; name: string; model: string }>;
  defaultProvider: string | null;
  firstChoiceFor?: string;
  instanceId?: string;
  destination?: string;
  authPath?: string;
  modelsPath?: string;
}
interface SetupController {
  status(): SetupStatus;
  launchLocal(lan?: MiBoLanTarget | null): Promise<string>;
  pair(url: string, invite: string, certificate?: string, fingerprint?: string): Promise<void>;
  invite(instanceId?: string): Promise<{ status: "done"; expiresAt: number }>;
  providerOptions(instanceId?: string): Promise<ProviderSetup>;
  providerFiles(): { authPath?: string; modelsPath?: string };
  copyProvider(provider?: string, instanceId?: string): Promise<ProviderCopyReceipt>;
  install(target: z.infer<typeof sshTargetSchema>): Promise<SetupStatus | { cancelled: true }>;
  verify(id?: string): Promise<SetupStatus>;
  pairDeployment(id: string, address: DeploymentAddress): Promise<SetupStatus>;
  setupInstance(setupId?: string, instanceId?: string): string;
  config(patch: unknown, instanceId?: string): Promise<unknown>;
  grant(enabled: boolean, instanceId?: string): Promise<unknown>;
  devices(instanceId?: string): Promise<unknown>;
  revokeDevice(instanceId?: string): Promise<unknown>;
  models(query?: string, instanceId?: string): Promise<unknown>;
  localProjects(): unknown;
}
let current: SetupController | undefined;

export function registerMiBoDesktop(store: Store, projects: ProjectService, agents: AgentService, renderer: string, preload: string): SetupController {
  const home = store.getDataDir();
  const localRoot = path.join(home, "mintbot");
  const history = new MiBoHistoryCache(home);
  let configuration = readMiBoDesktopSettings(home);
  let socket: (() => void) | undefined;
  let device: ReturnType<typeof miBoDevice> | undefined;
  let connection: MiBoConnection | undefined;
  let state = disconnectedLink(configuration);
  let service: z.infer<typeof serviceStatus> | undefined;
  let local: ChildProcessWithoutNullStreams | undefined;
  let localHost: MiBoConnection | undefined;
  let window: BrowserWindow | undefined;
  let setupOwner: BrowserWindow | undefined;
  let starting: Promise<MiBoConnection> | undefined;
  let launching: Promise<string> | undefined;
  let stoppingLocal: Promise<void> | undefined;
  let connectAttempt = 0;
  let deployment = readMiBoDeployment(home);
  let installation: Promise<void> | undefined;
  let pairingDeployment: Promise<void> | undefined;
  let pendingDeploymentConnection: MiBoConnection | undefined;
  let lifecycle = 0;
  let localHostGeneration = 0;
  let update: Promise<void> | undefined;
  let quitting = false;
  let latestHistoryRequest = 0;
  let backfilling: MiBoConnection | undefined;
  let backgroundHistory: { target: MiBoConnection; refreshAgain: boolean } | undefined;

  function save(next: MiBoDesktopSettings) {
    saveMiBoDesktopSettings(home,next);
    configuration = next;
  }
  function requireEnabled() {
    if (!configuration.enabled || quitting) throw new Error("请在 EasyMint 设置中启用 MiBo。");
  }
  function announce(channel = "mintbot:changed", value?: unknown) {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(channel, value);
    }
  }
  function disconnect() {
    ++lifecycle;
    ++connectAttempt;
    const dispose = socket;
    socket = undefined;
    connection = undefined;
    service = undefined;
    device?.close();
    device = undefined;
    dispose?.();
    state = disconnectedLink(configuration, localHost);
  }
  function stopLocal(after?: Promise<unknown>) {
    ++localHostGeneration;
    const child = local;
    local = undefined;
    localHost = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<void>(resolve => child.once("close",() => {
      clearTimeout(timer);
      resolve();
    }));
    stoppingLocal = stopped;
    void stopped.then(() => { if (stoppingLocal === stopped) stoppingLocal = undefined; });
    const end = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); },5000);
      timer.unref?.();
      if (!child.stdin.destroyed) child.stdin.end();
    };
    if (after) void after.then(end,end);
    else end();
  }
  function updateStatus() {
    if (!connection || quitting) return Promise.resolve();
    if (update) return update;
    const target = connection;
    update = (async () => {
      try {
        const status = serviceStatus.parse(await rpcRequest(target.url, "/status", target.credential, undefined, target.certificate));
        if (target !== connection) return;
        if (status.instanceId !== target.instanceId || status.protocol !== miboProtocol) throw new Error("MiBo 实例身份或协议版本已变化。");
        service = status;
        const changed = state.state !== status.state || state.access?.manage !== status.access?.manage ||
          state.access?.projects !== status.access?.projects;
        state = { state: status.state, mode: configuration.target?.mode, instanceId: target.instanceId, address: target.url, access: status.access };
        if (changed) announce();
      } catch {
        if (target !== connection) return;
        if (state.state !== "offline") {
          state = { ...state, state: "offline" };
          announce();
        }
      }
    })().finally(() => { update = undefined; });
    return update;
  }

  async function confirmProjectAccess(address: string, signal?: AbortSignal) {
    const options: Electron.MessageBoxOptions = {
      type: "question", buttons: ["授权", "取消"], defaultId: 1, cancelId: 1,
      message: "允许 MiBo 管理本机项目？",
      detail: "允许查看本机已登记的项目并操作开发会话。\n" + address,
    };
    if (!signal) return (await dialog.showMessageBox(options)).response === 0;
    signal.throwIfAborted();
    const owner = [BrowserWindow.getFocusedWindow(), window, ...BrowserWindow.getAllWindows()]
      .find(candidate => candidate && !candidate.isDestroyed() && candidate.isVisible() && !candidate.isMinimized());
    if (!owner) throw new Error("请先在目标设备上打开 EasyMint 窗口确认项目授权。");
    return (await dialog.showMessageBox(owner, { ...options, signal })).response === 0;
  }

  function checkedHostStatus(next: MiBoConnection, raw: unknown) {
    const status = serviceStatus.parse(raw);
    if (status.instanceId !== next.instanceId || status.protocol !== miboProtocol) throw new Error("MiBo 实例或协议版本不匹配。");
    return status;
  }

  async function connect(next: MiBoConnection, mode: "local" | "remote", persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    if (configuration.paused) throw new Error("MiBo 连接已暂停，请先启动连接。");
    const attempt = ++connectAttempt;
    const raw = await rpcRequest(next.url, "/status", next.credential, undefined, next.certificate);
    if (attempt !== connectAttempt) throw new Error("MiBo 连接目标已变化。");
    attachClient(next, checkedHostStatus(next, raw), mode, persist, lan);
  }

  function attachClient(next: MiBoConnection, status: z.output<typeof serviceStatus>, mode: "local" | "remote", persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    const nextDevice = miBoDevice(next, store, projects, agents,
      signal => confirmProjectAccess(next.url, signal), !!status.ownerId);
    try {
      if (persist) save({ enabled: configuration.enabled, target: mode === "local" ? { mode, lan } : { ...next, mode } });
    } catch (error) {
      nextDevice.close();
      throw error;
    }
    disconnect();
    if (mode === "remote") stopLocal();
    connection = next;
    service = status;
    state = { state: status.state, mode, instanceId: next.instanceId, address: next.url, access: status.access };
    device = nextDevice;
    socket = watchMiBoEvents(next, (channel, value) => {
      if (connection !== next) return;
      if (channel === "mintbot:schedule-notice") announce("schedule:notice", value);
      else if (channel === "mintbot:settings-changed") void Promise.resolve(update).then(async () => {
        if (connection !== next) return;
        await updateStatus();
        if (connection === next) {
          announce(channel);
          announce();
        }
      });
      else {
        announce(channel, value);
        if (channel === "mintbot:changed") refreshBackgroundHistory();
        else if (channel === "mintbot:devices-changed") void Promise.resolve(update).then(() => {
          if (connection === next) return updateStatus();
        });
      }
    }, open => {
      if (connection !== next) return;
      void updateStatus().then(() => {
        if (connection !== next || !open) return;
        // A fresh snapshot closes any gap left by the bounded event journal.
        announce();
        refreshBackgroundHistory();
      });
    });
    announce();
    announce("mintbot:devices-changed");
  }

  function startLocal(stillRequested: () => boolean, lan?: MiBoLanTarget, tls?: Awaited<ReturnType<typeof miBoLanTls>>): Promise<MiBoConnection> {
    requireEnabled();
    if (!stillRequested()) return Promise.reject(new Error("MiBo 的本机主机启动已取消。"));
    if (stoppingLocal) return stoppingLocal.then(() => startLocal(stillRequested, lan, tls));
    if (starting) return starting;
    if (local && localHost) return Promise.resolve(localHost);
    const entry = path.join(__dirname, "mibo-host.cjs");
    if (!existsSync(entry)) return Promise.reject(new Error("当前 EM 安装包缺少 MiBo 运行件。"));
    const version = app.getVersion();
    const args = [entry, "serve", "--root", home, "--bootstrap", "true", "--resources", getResourcesDir(), "--version", version];
    if (lan && tls) args.push("--host", lan.host, "--port", String(lan.port), "--cert", tls.cert, "--key", tls.key);
    else args.push("--host", "127.0.0.1", "--port", "0");
    const child = spawn(process.execPath, args,
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    local = child;
    child.stdin.on("error",() => {});
    child.on("error",() => {});
    const ready = connectionData.extend({ miboReady: z.literal(true), url: z.string() });
    let errors = "";
    child.stderr.on("data", data => { errors = (errors + data.toString()).slice(-2500); });
    child.on("exit", () => {
      if (local !== child) return;
      local = undefined;
      localHost = undefined;
      if (configuration.target?.mode === "local") {
        disconnect();
        announce();
      }
    });
    starting = new Promise<MiBoConnection>((resolve, reject) => {
      let buffered = "";
      const timer = setTimeout(() => { done(new Error("启动 MiBo 超时。")); }, 35_000);
      const onError = (error: Error) => done(error);
      const onExit = () => done(new Error(errors.trim() || "MiBo 进程未能启动。"));
      function done(error?: Error, next?: MiBoConnection) {
        clearTimeout(timer);
        child.stdout.off("data", output);
        child.stdout.resume();
        child.off("error", onError);
        child.off("exit", onExit);
        if (error) reject(error); else resolve(next!);
      }
      function output(chunk: Buffer) {
        buffered += chunk.toString("utf8");
        const lines = buffered.split(/\r?\n/u);
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          try {
            const parsed = ready.safeParse(JSON.parse(line));
            if (parsed.success) {
              const { miboReady: _ready, ...next } = parsed.data;
              const target = { ...next, certificate: tls?.certificate };
              if (local === child) localHost = target;
              done(undefined, target);
              return;
            }
          } catch { /* Other service start messages are not control records. */ }
        }
        if (buffered.length > 8192) buffered = buffered.slice(-8192);
      }
      child.once("error", onError);
      child.once("exit", onExit);
      child.stdout.on("data", output);
    }).finally(() => { starting = undefined; });
    return starting;
  }

  function launchLocal(persist: boolean, lan?: MiBoLanTarget) {
    requireEnabled();
    const target = configuration.target, owner = lifecycle, generation = localHostGeneration;
    // Pausing a desktop connection does not cancel work on its configured local host.
    const stillRequested = () => configuration.enabled && !quitting && configuration.target === target &&
      generation === localHostGeneration && (target?.mode === "local" || owner === lifecycle);
    launching ??= (async () => {
      if (lan && !miBoLanAddresses().includes(lan.host)) throw new Error("请选择这台设备的局域网地址。");
      const tls = lan && await miBoLanTls(localRoot, lan.host);
      const next = await startLocal(stillRequested, lan, tls);
      if (!stillRequested() || next !== localHost) throw new Error("MiBo 的本机主机启动已取消。");
      if (target?.mode !== "local") {
        await connect(next, "local", persist, lan);
        return next.instanceId;
      }
      const raw = await rpcRequest(next.url, "/status", next.credential, undefined, next.certificate);
      if (!stillRequested() || next !== localHost) throw new Error("MiBo 的本机主机启动已取消。");
      const status = checkedHostStatus(next, raw);
      if (configuration.paused) {
        if (persist) save({ ...configuration, target: { mode: "local", lan } });
        state = disconnectedLink(configuration, next);
        announce();
      } else attachClient(next, status, "local", persist, lan);
      return next.instanceId;
    })().catch(error => {
      if (stillRequested()) stopLocal();
      throw error;
    }).finally(() => { launching = undefined; });
    return launching;
  }

  async function pair(url: string, invite: string, certificate?: string, fingerprint?: string,
    remember?: (next: MiBoConnection) => void, instanceId?: string) {
    requireEnabled();
    if (configuration.paused) throw new Error("MiBo 连接已暂停，请先启动连接。");
    const owner = lifecycle;
    const next = await connectMiBoInvitation({ url, invite, certificate, fingerprint, instanceId });
    try {
      if (owner !== lifecycle) throw new Error("MiBo 的本机连接已关闭。");
      remember?.(next);
      await connect(next, "remote", true);
    } catch (error) {
      if (pendingDeploymentConnection !== next) await unlinkMiBoConnection(next).catch(() => {});
      throw error;
    }
  }

  const allowed = new Set<string>(miboChatMethods);
  function assertWindow(event: Electron.IpcMainInvokeEvent, botOnly = false) {
    if (!isMiBoRenderer(event,renderer) || (botOnly && event.sender !== window?.webContents)) throw new Error("请通过 EasyMint 操作 MiBo。");
  }

  async function listDevices(instanceId?: string) {
    const target = setupConnection(instanceId);
    const rows = z.array(miBoDeviceInfo).parse(await rpcRequest(target.url, "/devices", target.credential, undefined, target.certificate));
    if (target !== connection) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    return rows;
  }
  function canInviteDevice() {
    if (!connection || state.state === "offline" || loopback(new URL(connection.url).hostname)) return false;
    const target = configuration.target;
    return target?.mode !== "local" || !!target.lan && miBoLanAddresses().includes(target.lan.host);
  }
  async function inviteDevice(instanceId?: string) {
    const target = setupConnection(instanceId);
    if (!canInviteDevice()) throw new Error("从其他设备连接前，请先开启局域网接入或配置可达的主机地址。");
    const invitation = z.object({ invite: z.string(), instanceId: z.uuid(), expiresAt: z.number() })
      .parse(await rpcRequest(target.url, "/invite", target.credential, {}, target.certificate));
    if (connection !== target) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    if (invitation.instanceId !== target.instanceId) throw new Error("配对邀请来自另一台 MiBo 主机。");
    clipboard.writeText(JSON.stringify({ url: target.url, invite: invitation.invite, instanceId: invitation.instanceId,
      fingerprint: target.certificate ? miBoFingerprint(target.certificate) : undefined }));
    return { status: "done" as const, expiresAt: invitation.expiresAt };
  }
  const grantIdentity = connectionData.pick({ instanceId: true, deviceId: true });
  function localGrantIdentity() {
    if (connection) return connection;
    const target = configuration.target;
    if (target?.mode === "remote") return target;
    const file = path.join(home, "mibo-local-owner.json");
    if (target?.mode === "local" && existsSync(file)) return grantIdentity.parse(JSON.parse(readFileSync(file, "utf8")));
  }
  function setProjectManagement(target: z.output<typeof grantIdentity>, enabled: boolean) {
    if (device && connection) device.change(enabled);
    else miBoDeviceGrants(home, target.instanceId, target.deviceId).change(enabled);
    announce("mintbot:devices-changed");
  }
  const publicMethods = new Set(["availability", "configure", "profile", "role-settings", "save-role-settings",
    "unread", "companion-state", "models", "save-profile", "read-memory", "save-memory"]);

  async function rpc(method: string, args: unknown[]) {
    requireEnabled();
    if (!allowed.has(method)) throw new Error("未知的 MiBo 操作。");
    if (!connection) throw new Error("请让 Mint 配置 MiBo，或检查已保存的连接。");
    const target = connection, version = lifecycle;
    if (method === "send") {
      const { boundary } = z.object({ boundary: z.object({ instanceId: z.uuid().optional() }).optional() }).parse(args[0]);
      if (boundary?.instanceId && boundary.instanceId !== target.instanceId) {
        throw new Error("MiBo 实例已经切换，草稿已保留。");
      }
    }
    if (method === "add-attachments") {
      const files = z.array(z.object({ name: z.string(), type: z.string(), data: z.instanceof(ArrayBuffer), pastedText: z.literal(true).optional() })).parse(args[0]);
      checkAttachmentCount(files.length);
      for (const item of files) checkAttachmentSize(item.data.byteLength, attachmentFormat(item.name));
      args = [files.map(item => ({ ...item, data: Buffer.from(item.data).toString("base64") }))];
    }
    const value = await rpcRequest<unknown>(target.url, "/chat", target.credential, { method, args }, target.certificate);
    if (version !== lifecycle) throw new Error("MiBo 实例已经切换，请刷新后再试。");
    return value;
  }

  function syncOlderHistory(target: MiBoConnection) {
    if (!service?.historyPaging || backfilling === target) return;
    backfilling = target;
    void (async () => {
      while (connection === target && !quitting) {
        const edge = history.oldestPending(target.instanceId);
        if (!edge) break;
        const page = await rpc("history-page", [{ before: edge.ref, limit: 128 }]) as MintBotHistoryPage | null;
        if (connection !== target || quitting) break;
        if (history.oldestPending(target.instanceId)?.ref !== edge.ref) continue;
        if (!page || !history.prepend(target.instanceId, edge.ref, page)) break;
      }
    })().catch(() => {
      if (connection === target && !quitting) console.warn("[mibo] 未能同步较早的聊天记录");
    })
      .finally(() => { if (backfilling === target) backfilling = undefined; });
  }

  function recordHistory(target: MiBoConnection, request: number, snapshot: MintBotCachedHistory) {
    if (connection !== target || state.mode !== "remote" || quitting || request !== latestHistoryRequest) return;
    try {
      history.accept(target.instanceId, snapshot);
      syncOlderHistory(target);
    } catch { console.warn("[mibo] 未能保存本机聊天副本"); }
  }

  async function synchronizedView(args: unknown[]) {
    const target = connection;
    const request = ++latestHistoryRequest;
    const view = await rpc("view", args) as MintBotView;
    if (target) recordHistory(target, request, view);
    return view;
  }

  function refreshBackgroundHistory() {
    const target = connection;
    if (!target || quitting || !configuration.enabled || state.mode !== "remote" || state.state === "offline") return;
    if (window && !window.isDestroyed()) return;
    if (backgroundHistory?.target === target) {
      backgroundHistory.refreshAgain = true;
      return;
    }
    const job = backgroundHistory = { target, refreshAgain: false };
    const request = ++latestHistoryRequest;
    const read = service?.historyPaging ? rpc("history-page", [{ limit: replicaPageSize }]) : rpc("view", [replicaPageSize]);
    void read.then(value => {
      if (value) recordHistory(target, request, value as MintBotCachedHistory);
    }).catch(() => { /* The next host event or connection refresh will fetch again. */ }).finally(() => {
      if (backgroundHistory !== job) return;
      backgroundHistory = undefined;
      if (job.refreshAgain && connection === target) refreshBackgroundHistory();
    });
  }

  function discardClearedHistory(target: MiBoConnection, generation: string) {
    if (connection?.instanceId === target.instanceId) latestHistoryRequest++;
    try { history.remove(target.instanceId, generation); }
    catch { console.warn("[mibo] 未能清理本机聊天副本"); }
  }

  function shutDownDesktop(after?: Promise<unknown>) {
    disconnect();
    stopLocal(after);
    if (window && !window.isDestroyed()) window.destroy();
    announce();
  }

  function saveEnabled(enabled: boolean) {
    const next = { ...configuration,enabled };
    try { save(next); }
    catch (error) {
      if (enabled) throw error;
      configuration = next;
      shutDownDesktop();
      throw new Error("MiBo 已在本次运行中关闭，关闭设置未能保存。", { cause: error });
    }
  }

  async function configure(value: unknown) {
    const { enabled, clear, instanceId, generation, revision } = miboConfigureInput.parse(value);
    if (!clear) {
      if (enabled === configuration.enabled) return;
      saveEnabled(enabled);
      if (enabled) { announce(); startConfigured(); }
      else shutDownDesktop();
      return;
    }
    const target = connection;
    const canClear = configuration.enabled && target && generation && instanceId === target.instanceId;
    const change = {enabled:true,clear:true,generation,revision};
    if (enabled) {
      if (!canClear) throw new Error("请连接当前 MiBo 实例后清除历史。");
      await rpc("configure",[change]);
      discardClearedHistory(target, generation);
      return;
    }
    saveEnabled(false);
    // Clearing history is a separately confirmed server operation. Local disable
    // takes effect immediately, including when that operation cannot finish.
    const purge = canClear && rpcRequest(target.url,"/chat",target.credential,{method:"configure",args:[change]},target.certificate);
    shutDownDesktop(purge || undefined);
    if (!purge) throw new Error("MiBo 已关闭。历史已保留，请连接后清除。");
    await purge.catch(error => { throw new Error("MiBo 已关闭。历史清除结果待确认。", {cause:error}); });
    discardClearedHistory(target, generation);
  }

  for (const method of miboChatMethods) {
    ipcMain.handle("mintbot:" + method, async (event, ...args: unknown[]) => {
      assertWindow(event, !publicMethods.has(method));
      if (method === "availability") {
        const local: MintBotAvailability = { enabled: configuration.enabled, generation: "", revision: 0, link: state };
        if (args[0] !== "history" || !configuration.enabled || !connection || state.state === "offline") return local;
        const remote = await rpc(method,[]) as MintBotAvailability;
        return { ...local, generation: remote.generation,revision:remote.revision };
      }
      if (method === "configure") return configure(args[0]);
      if (method === "unread" && (!connection || state.state === "offline")) return 0;
      if (method === "profile" && (!connection || state.state === "offline")) return mintBotProfileStore(localRoot).profile();
      if (method === "companion-state" && (!connection || state.state === "offline")) return { generation: "", phase: "idle" };
      if (method === "view") return synchronizedView(args);
      if (method === "open-delivery") {
        const file = z.object({ name: z.string(), base64: z.string() }).parse(await rpc(method, args));
        const target = await dialog.showSaveDialog(window!, { defaultPath: path.basename(file.name) });
        if (!target.canceled && target.filePath) (await import("node:fs")).writeFileSync(target.filePath, Buffer.from(file.base64, "base64"));
        return;
      }
      return rpc(method,args);
    });
  }
  ipcMain.handle("mintbot:cached-history", (event, instanceId: unknown, raw: unknown) => {
    assertWindow(event, true);
    const limit = historyLimit.parse(raw) ?? replicaPageSize;
    const target = configuration.target;
    if (!configuration.enabled || target?.mode !== "remote" || target.instanceId !== instanceId) return;
    try { return history.read(target.instanceId, limit); }
    catch { console.warn("[mibo] 未能读取本机聊天副本"); }
  });
  ipcMain.handle("mintbot:pick-attachments", async (event, raw: unknown) => {
    assertWindow(event, true);
    const kind = z.enum(["image", "file"]).parse(raw);
    const selected = await dialog.showOpenDialog(window!, { properties: ["openFile", "multiSelections"],
      filters: [{ name: kind === "image" ? "Images" : "Text files", extensions: kind === "image" ? imageExtensions : textExtensions }] });
    if (selected.canceled) return [];
    checkAttachmentCount(selected.filePaths.length);
    const fs = await import("node:fs");
    const uploads: MintBotUpload[] = [];
    for (const file of selected.filePaths) {
      checkAttachmentSize(fs.statSync(file).size, attachmentFormat(file));
      uploads.push({ name: path.basename(file), type: "", data: Uint8Array.from(fs.readFileSync(file)).buffer });
    }
    assertWindow(event, true);
    return rpc("add-attachments", [uploads]);
  });

  ipcMain.handle("mintbot:devices", event => {
    assertWindow(event, true);
    return listDevices();
  });
  ipcMain.handle("mintbot:device-settings", async (event, raw: unknown): Promise<MiBoDeviceSettingsResult> => {
    assertWindow(event, true);
    requireEnabled();
    const input = miBoDeviceSettingsAction.parse(raw);
    switch (input.action) {
      case "connection": {
        if (connection && state.state !== "offline") await updateStatus();
        const target = configuration.target;
        const identity = localGrantIdentity();
        const localProjects = identity && { instanceId: identity.instanceId, deviceId: identity.deviceId,
          enabled: miBoDeviceGrants(home, identity.instanceId, identity.deviceId).read() };
        return { connection: state, canInvite: canInviteDevice(), localProjects, ...(target?.mode === "local"
          ? { lan: { host: target.lan?.host, addresses: [...new Set(miBoLanAddresses())] } } : {}) };
      }
      case "set-paused": {
        await setConnectionPaused(input.paused);
        break;
      }
      case "set-lan": {
        await configureLocalNetwork(input.host);
        break;
      }
      case "pair": {
        let pairing: z.infer<typeof miBoPairingInput>;
        try { pairing = miBoPairingInput.parse(JSON.parse(input.information)); }
        catch { throw new Error("请粘贴完整的 MiBo 配对信息。"); }
        const previous = configuration.target;
        if (connection && connection.url === parseMiBoAddress(pairing.url).origin &&
          (!pairing.instanceId || pairing.instanceId === connection.instanceId) &&
          (!pairing.fingerprint || connection.certificate && miBoFingerprint(connection.certificate) === pairing.fingerprint.replaceAll(":", "").toLowerCase())) {
          await updateStatus();
          if (configuration.target === previous && state.state !== "offline") return { status: "done" };
        }
        if (previous) {
          const options: Electron.MessageBoxOptions = { type: "question", message: "连接到另一台 MiBo 主机？",
            detail: parseMiBoAddress(pairing.url).origin, buttons: ["连接", "取消"], cancelId: 1, defaultId: 1 };
          if ((await dialog.showMessageBox(window!, options)).response !== 0) return { status: "declined" };
          assertWindow(event, true);
          if (configuration.target !== previous) throw new Error("当前主机已切换，请刷新后再试。");
        }
        await pair(pairing.url, pairing.invite, pairing.certificate, pairing.fingerprint, undefined, pairing.instanceId);
        break;
      }
      case "invite": return inviteDevice();
      case "disconnect": {
        const target = configuration.target;
        if (!target) throw new Error("当前设备没有连到 Bot 主机。");
        if (localGrantIdentity()?.deviceId !== input.deviceId) throw new Error("只能断开当前设备的连接。");
        if (target.mode === "local") {
          await setConnectionPaused(true);
          break;
        }
        const options: Electron.MessageBoxOptions = { type: "question", message: "断开这台设备的连接？",
          detail: "下次连接此 Bot 主机时需要重新配对。",
          buttons: ["断开连接", "取消"], cancelId: 1, defaultId: 1 };
        if ((await dialog.showMessageBox(window!, options)).response !== 0) return { status: "declined" };
        assertWindow(event, true);
        await disconnectCurrentDevice(target);
        break;
      }
      case "manage-projects": {
        const target = localGrantIdentity();
        if (!target || target.instanceId !== input.instanceId || target.deviceId !== input.deviceId) throw new Error("本机配对已变化，请刷新项目授权。");
        setProjectManagement(target, input.enabled);
        break;
      }
    }
    return { status: "done" };
  });
  ipcMain.handle("mintbot:open-setup-chat", (event, raw: unknown) => {
    assertWindow(event, true);
    const prompt = z.string().trim().min(1).max(2400).parse(raw);
    const owner = setupOwner && !setupOwner.isDestroyed() ? setupOwner :
      BrowserWindow.getAllWindows().find(candidate => candidate !== window && !candidate.isDestroyed() &&
        isMiBoRenderer({ sender: candidate.webContents, senderFrame: candidate.webContents.mainFrame }, renderer));
    if (!owner || owner.webContents.isDestroyed()) throw new Error("请先打开 Mint 对话窗口。");
    if (owner.isMinimized()) owner.restore();
    owner.show();
    owner.focus();
    owner.webContents.send("mintbot:setup-prompt", prompt);
  });
  ipcMain.handle("mintbot:open", async (event, _sessionId, settings) => {
    assertWindow(event);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (owner && owner !== window) setupOwner = owner;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      if (settings === true) window.webContents.send("mintbot:open-settings");
      return;
    }
    if (!configuration.enabled) return;
    const bot = window = new BrowserWindow({
      width: 960, height: 780, minWidth: 400, minHeight: 360, show: false, autoHideMenuBar: true,
      title: "MiBo", titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
      ...(process.platform === "linux" ? { frame: false } : {}),
      webPreferences: { preload, additionalArguments: ["--em-mintbot-window"], contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    if (process.platform !== "darwin") bot.removeMenu();
    bot.on("maximize", () => bot.webContents.send("win:maximized-changed", true));
    bot.on("unmaximize", () => bot.webContents.send("win:maximized-changed", false));
    bot.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//iu.test(url)) void shell.openExternal(url).catch(console.error);
      return { action: "deny" };
    });
    bot.webContents.on("will-navigate", event => event.preventDefault());
    bot.once("ready-to-show", () => bot.show());
    bot.once("closed", () => {
      if (window !== bot) return;
      window = undefined;
      refreshBackgroundHistory();
    });
    try { await bot.loadURL(settings === true ? renderer + "?settings=1" : renderer); }
    catch (error) { bot.destroy(); throw error; }
  });

  function status() {
    let receipt: DeploymentReceipt | undefined;
    if (deployment) {
      const { server, certificate: _certificate, ...progress } = deployment;
      receipt = { ...progress, target: server.host, platform: server.platform };
    }
    return { connection: state, service, deployment: receipt,
      deviceOnline: device?.online() ?? false, capabilities: service?.capabilities ?? Object.entries(miboCapabilities).map(([id, item]) => ({
        id, ...item, configured: defaultMiBoCapabilities[id as keyof typeof defaultMiBoCapabilities],
      })), lanAddresses: miBoLanAddresses(), keyLocation: service?.authPath };
  }

  async function configureLocal(requestedLan?: MiBoLanTarget | null) {
    await launching?.catch(() => {});
    return switchLocalNetwork(requestedLan);
  }

  async function configureLocalNetwork(host: string | null) {
    await launching?.catch(() => {});
    const target = configuration.target;
    if (target?.mode !== "local") throw new Error("当前连接不由这台 EM 托管。");
    if (connection && state.state !== "offline") await updateStatus();
    if (target !== configuration.target) throw new Error("当前主机已切换，请刷新后再试。");
    if (state.access?.manage === false) throw new Error("请从管理设备调整 MiBo 接入设置。");
    return switchLocalNetwork(host ? { host, port: target.lan?.port ?? 47779 } : null);
  }

  async function switchLocalNetwork(requestedLan?: MiBoLanTarget | null) {
    requireEnabled();
    const target = configuration.target;
    const savedLan = target?.mode === "local" ? target.lan : undefined;
    const lan = requestedLan === undefined ? savedLan : requestedLan ?? undefined;
    if (lan && !miBoLanAddresses().includes(lan.host)) throw new Error("请选择这台设备的局域网地址。");
    if ((connection || configuration.paused) && localHost && target?.mode === "local" &&
      target.lan?.host === lan?.host && target.lan?.port === lan?.port) return localHost.instanceId;
    disconnect();
    stopLocal();
    try {
      return await launchLocal(true, lan);
    } catch (error) {
      startConfigured();
      throw error;
    }
  }

  function providerFiles() {
    if (configuration.target?.mode === "remote") return { authPath: service?.authPath, modelsPath: service?.modelsPath };
    return { authPath: path.join(localRoot, "agent", "auth.json"), modelsPath: path.join(localRoot, "agent", "models.json") };
  }

  function canCopyProvider(target = connection) {
    return configuration.target?.mode !== "remote" || target?.url.startsWith("https://") === true;
  }

  async function providerOptions(instanceId?: string) {
    const target = instanceId ? setupConnection(instanceId) : connection;
    const source = canCopyProvider(target) ? await getNativeConfig(store) : undefined;
    const { providers, defaultProvider } = source?.providersForCopy() ?? { providers: [], defaultProvider: null };
    const choices = [{ action: "new_provider", label: "新配置" }];
    if (providers.length) choices.unshift({ action: "copy_provider", label: "复用本机配置" });
    let firstChoiceFor: string | undefined;
    if (target && providers.length) {
      await updateStatus();
      const configured = service?.providerConfigured || service?.state === "connected";
      if (connection === target && state.state !== "offline" && !configured) firstChoiceFor = target.instanceId;
    }
    if (instanceId) setupConnection(instanceId);
    const destination = configuration.target?.mode === "remote" ? connection?.url : undefined;
    return { choices, providers, defaultProvider, firstChoiceFor, destination, instanceId: connection?.instanceId, ...providerFiles() };
  }

  function deploymentFor(id: string) {
    if (deployment?.id !== id) throw new Error("找不到该次 MiBo 部署。请先查看部署状态。");
    return deployment;
  }

  function setupConnection(instanceId?: string) {
    if (!connection) throw new Error("请先连接 MiBo。");
    if (instanceId && connection.instanceId !== instanceId) throw new Error("当前 EM 连接的 MiBo 与指定实例不符。");
    return connection;
  }

  function setupInstance(setupId?: string, instanceId?: string) {
    if (!setupId) return setupConnection(instanceId).instanceId;
    const record = deploymentFor(setupId);
    if (record.state !== "connected" || !record.instanceId) {
      throw new Error("该次部署尚未与当前 EM 配对。请先连接目标 MiBo，再通过 EM 修改它的设置。");
    }
    if (instanceId && instanceId !== record.instanceId) throw new Error("指定的实例与该次 MiBo 部署不符。");
    return setupConnection(record.instanceId).instanceId;
  }

  function persistDeployment(record: MiBoDeployment) {
    try { saveMiBoDeployment(home, record); }
    catch {
      record.error ??= "无法保存 MiBo 部署记录。重开 EasyMint 前请核对目标机的服务状态。";
      console.warn("[mibo] 无法保存部署记录");
    }
  }

  async function connectDeployment(record: MiBoDeployment, requested: DeploymentAddress = {}) {
    requireEnabled();
    if (record.state === "running") throw new Error("MiBo 仍在安装，请先查看安装回执。");
    if (pairingDeployment) throw new Error("MiBo 正在配对，请先查看当前状态。");
    const rawAddress = requested.url ?? record.address;
    if (!rawAddress) throw new Error("请提供当前 EM 可访问的目标 MiBo 服务地址。");
    const address = parseMiBoAddress(rawAddress).origin;
    const pending = pendingDeploymentConnection;
    if ((pending && parseMiBoAddress(pending.url).origin !== address) ||
        (record.server.platform === "windows" && record.address && parseMiBoAddress(record.address).origin !== address)) {
      throw new Error("请使用该次部署的 MiBo 服务地址继续配对。");
    }
    if (!requested.certificate && !requested.fingerprint && record.instanceId && connection?.instanceId === record.instanceId &&
        state.state !== "offline" && parseMiBoAddress(connection.url).origin === address) {
      record.state = "connected";
      pendingDeploymentConnection = undefined;
      delete record.error;
      persistDeployment(record);
      return;
    }
    const certificate = requested.certificate ?? (record.address === address ? record.certificate : undefined);
    const owner = lifecycle;
    pairingDeployment = (async () => {
      try {
        if (pending) await connect(pending, "remote", true);
        else {
          const invite = await inviteMiBoBySsh(record.server, record.version);
          if (owner !== lifecycle) throw new Error("MiBo 连接目标已变化，请重新核对后继续。");
          // The SSH target has confirmed the installed service, even if client pairing fails.
          record.state = "installed";
          record.address = address;
          record.certificate = certificate;
          await pair(address, invite, certificate, requested.fingerprint, next => {
            if (record.instanceId && record.instanceId !== next.instanceId) {
              throw new Error("服务地址上的实例与该次 MiBo 部署不符。");
            }
            record.instanceId = next.instanceId;
            record.certificate = next.certificate;
            pendingDeploymentConnection = next;
            persistDeployment(record);
          });
        }
        if (!pendingDeploymentConnection || connection !== pendingDeploymentConnection) {
          throw new Error("MiBo 连接目标已变化，请重新核对后继续。");
        }
        record.state = "connected";
        pendingDeploymentConnection = undefined;
        delete record.error;
      } catch (error) { record.error = miboError(error); }
      finally {
        persistDeployment(record);
        announce();
      }
    })();
    try { await pairingDeployment; }
    finally { pairingDeployment = undefined; }
  }

  async function install(target: z.infer<typeof sshTargetSchema>): Promise<SetupStatus | { cancelled: true }> {
    requireEnabled();
    if (installation || pairingDeployment) throw new Error("已有 MiBo 部署在处理，请先查看当前状态。");
    const connectAfterInstall = target.connectAfterInstall ?? Boolean(target.url);
    const address = target.url ? parseMiBoAddress(target.url).origin : undefined;
    const approval = await dialog.showMessageBox({
      type: "question", buttons: ["安装 MiBo", "取消"], defaultId: 1, cancelId: 1,
      message: "在 " + (target.user ? target.user + "@" : "") + target.host + " 安装 MiBo",
      detail: connectAfterInstall ? "使用本机 SSH 身份安装 MiBo，服务地址就绪后将此 EM 配对到该主机。"
        : "使用本机 SSH 身份安装 MiBo 服务。配对可在安装后单独进行。",
    });
    if (approval.response !== 0) return { cancelled: true };
    requireEnabled();
    if (installation || pairingDeployment) throw new Error("已有 MiBo 部署在处理，请先查看当前状态。");
    const owner = lifecycle;
    const { host, user, port, platform } = target;
    const record: MiBoDeployment = {
      id: randomUUID(), state: "running", server: { host, user, port, platform }, version: app.getVersion(),
      address, certificate: target.certificate,
    };
    saveMiBoDeployment(home, record);
    deployment = record;
    pendingDeploymentConnection = undefined;
    installation = (async () => {
      try {
        const deploymentDirectory = app.isPackaged ? path.join(getResourcesDir(), "mibo-deploy") : __dirname;
        const deployed = await deployMiBoBySsh(target, record.version, path.join(deploymentDirectory, "mibo-deploy.tar.gz"));
        record.state = "installed";
        if (deployed.platform === "windows") {
          record.address = parseMiBoAddress(deployed.url).origin;
          record.certificate = deployed.certificate;
          record.cleanup = deployed.cleanup;
        } else record.lingering = deployed.lingering;
        persistDeployment(record);
        if (connectAfterInstall && record.address && configuration.enabled && owner === lifecycle) await connectDeployment(record);
      } catch (error) {
        if (record.state === "running") record.state = "failed";
        record.error = miboError(error);
      } finally { persistDeployment(record); installation = undefined; announce(); }
    })();
    return status();
  }

  function startConfigured() {
    const target = configuration.target, owner = lifecycle;
    const stillRequested = () => configuration.enabled && configuration.target === target && owner === lifecycle && !connection && !quitting &&
      (target?.mode === "local" || !configuration.paused);
    if (!target || !stillRequested()) return;
    if (target.mode === "local") {
      void (launching?.catch(() => {}) ?? Promise.resolve()).then(() => {
        if (stillRequested()) return launchLocal(false,target.lan);
      }).catch(error => console.warn("[mibo]",miboError(error)));
    } else {
      const retry = () => {
        if (stillRequested()) void connect(target,"remote",false).catch(() => {});
      };
      void connect(target,"remote",false).catch(() => {
        if (stillRequested()) socket = watchMiBoEvents(target,retry,retry);
      });
    }
  }
  startConfigured();
  app.once("before-quit", () => { quitting = true; disconnect(); stopLocal(); history.close(); });

  async function setConnectionPaused(paused: boolean) {
    const target = configuration.target;
    if (!target) throw new Error("请先连接 Bot 主机。");
    if (paused ? configuration.paused : !configuration.paused && connection && state.state !== "offline") return;
    save({ ...configuration, paused: paused || undefined });
    disconnect();
    announce();
    if (paused) return;
    try {
      if (target.mode === "remote") await connect(target, "remote", false);
      else {
        await launching?.catch(() => {});
        if (configuration.target !== target || configuration.paused || connection) return;
        await launchLocal(false, target.lan);
      }
    } catch (error) {
      if (configuration.target === target) startConfigured();
      throw error;
    }
  }

  async function disconnectCurrentDevice(target: Extract<MiBoDesktopSettings["target"], { mode: "remote" }>) {
    if (configuration.target !== target) throw new Error("当前主机已切换，请刷新后再试。");
    await unlinkMiBoConnection(target);
    if (configuration.target === target) {
      save({ enabled: configuration.enabled });
      disconnect();
      announce();
    }
  }

  async function revokeDevice(instanceId?: string) {
    setupConnection(instanceId);
    const saved = configuration.target;
    if (saved?.mode === "remote") await disconnectCurrentDevice(saved);
    else await setConnectionPaused(true);
    return { status: "done" };
  }

  current = {
    status, launchLocal: configureLocal, pair, install, providerOptions, providerFiles, setupInstance, invite: inviteDevice,
    async copyProvider(provider, instanceId) {
      const target = setupConnection(instanceId);
      if (!canCopyProvider(target)) throw new Error("请先连接本机 MiBo 或通过 HTTPS 连接远端主机。");
      const source = await getNativeConfig(store);
      if (connection !== target) throw new Error("MiBo 实例已经切换，请刷新后再试。");
      const copied = z.object({ provider: z.string(), copiedApiKey: z.boolean() })
        .parse(await rpc("copy-provider", [source.providerCopy(provider)]));
      await update;
      await updateStatus();
      return { ...copied, setup: status() };
    },
    async verify(id) {
      if (id) {
        const record = deploymentFor(id);
        const pending = installation ?? pairingDeployment;
        if (pending) await Promise.race([pending, delay(2500, undefined, { ref: false })]);
        deploymentFor(id);
        if (record.state === "connected" && connection?.instanceId === record.instanceId) await updateStatus();
        return status();
      }
      if (configuration.paused) return status();
      if (configuration.target?.mode === "local" && !connection) await launchLocal(false,configuration.target.lan);
      else if (configuration.target?.mode === "remote" && !connection) await connect(configuration.target, "remote", false);
      await updateStatus();
      return status();
    },
    async pairDeployment(id, address) {
      await connectDeployment(deploymentFor(id), address);
      return status();
    },
    async config(patch, instanceId) {
      const target = setupConnection(instanceId);
      const result = await rpcRequest(target.url, "/config", target.credential, patch, target.certificate);
      await update;
      if (connection === target) await updateStatus();
      return result;
    },
    async grant(enabled, instanceId) {
      const target = setupConnection(instanceId);
      const selected = device;
      if (!selected) throw new Error("请先连接 MiBo。");
      if (enabled && !await confirmProjectAccess(target.url)) return { cancelled: true };
      if (device !== selected) throw new Error("当前 MiBo 实例已切换，请重新核对授权。");
      setProjectManagement(target, enabled);
      return { enabled };
    },
    devices: listDevices,
    async models(query, instanceId) {
      setupConnection(instanceId);
      const rows = z.array(z.object({provider:z.string(),id:z.string(),providerLabel:z.string(),label:z.string()}).passthrough())
        .parse(await rpc("models",[]));
      const filter = query?.trim().toLowerCase() ?? "";
      return rows.filter(model=>[model.provider,model.id,model.providerLabel,model.label].some(value=>value.toLowerCase().includes(filter))).slice(0,80);
    },
    revokeDevice,
    localProjects: () => projects.list().filter(p => p.exists).map(({ id, name, path }) => ({ id, name, path })),
  };
  return current;
}

const setupActions = ["status", "local", "invite", "connect", "ssh", "verify", "capabilities", "model", "models",
  "copy_provider", "new_provider", "grant", "usage", "devices", "revoke_device"] as const;
const action = z.object({ action: z.enum(setupActions),
  url: z.string().optional(), invite: z.string().optional(), certificate: z.string().optional(), fingerprint: z.string().optional(), setupId: z.uuid().optional(),
  instanceId: z.uuid().optional(),
  lan: miboLanTarget.nullable().optional(), provider: z.string().min(1).max(128).optional(), reuseProvider: z.boolean().optional(),
  server: sshTargetSchema.optional(), model: z.object({ provider: z.string(), id: z.string() }).strict().optional(),
  capabilities: z.partialRecord(capabilityId, z.boolean()).optional(), manageProjects: z.boolean().optional(),
  query: z.string().max(200).optional() }).strict();

export async function createMiBoSetupTool(chooseProvider?: (providerName: string, destination?: string, signal?: AbortSignal) => Promise<ProviderChoice | undefined>) {
  if (!current) return;
  const defineTool = await getDefineToolFn();
  let startNewFor: string | undefined;
  let activeDeploymentId: string | undefined;
  async function firstProviderChoice(controller: SetupController, options: ProviderSetup, provider?: string, signal?: AbortSignal,
    reconsider = false) {
    const instanceId = options.firstChoiceFor ?? (reconsider && options.destination && options.providers.length ? options.instanceId : undefined);
    if (!instanceId) return;
    const candidate = options.providers.find(row => row.id === (provider ?? options.defaultProvider)) ?? (provider ? undefined : options.providers[0]);
    if (!candidate) return;
    const choice = startNewFor === instanceId && !reconsider ? "new_provider" : await chooseProvider?.(candidate.name, options.destination, signal);
    signal?.throwIfAborted();
    if (!choice) return { setup: controller.status(), providerSetup: options, choiceRequired: true };
    const latest = await controller.providerOptions(instanceId);
    if (latest.instanceId !== instanceId || (options.firstChoiceFor && latest.firstChoiceFor !== instanceId)) {
      throw new Error("MiBo 的配置状态已变化，请重新核对。");
    }
    if (choice === "copy_provider") return { choice, ...await controller.copyProvider(candidate.id, instanceId) };
    startNewFor = instanceId;
    return { choice, setup: controller.status(), ...controller.providerFiles() };
  }
  return defineTool({
    name: "mibo_setup", label: "配置 MiBo",
    executionMode: "sequential",
    description: "配置 MiBo 主机、模型、能力和项目授权。新装先用 status 了解现状。local 启动同一个 EM 主机，首次默认复用本机已配置的默认供应商。要开放局域网接入时给 local 提供 lan。ssh 安装独立服务，server.connectAfterInstall 决定装好后是否配对。verify 查询部署状态，connect 携带 setupId 可续配。缺少依赖或操作报错时，先向用户说明并询问，再修复或重试。",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { type: "string", enum: [...setupActions] },
      url: { type: "string" }, invite: { type: "string" }, certificate: { type: "string" }, fingerprint: { type: "string" },
      setupId: { type: "string", description: "SSH 部署回执的 deployment.id。用于查询、继续配对或配置该部署对应的已连接实例。" },
      instanceId: { type: "string", description: "status 中当前连接的实例 ID。可明确把配置动作指向该实例。" },
      lan: { anyOf: [
        { type: "object", properties: { host: { type: "string" }, port: { type: "integer" } }, required: ["host"], additionalProperties: false },
        { type: "null" },
      ], description: "开启局域网时从 status 的 lanAddresses 选择 host，端口默认 47779。省略时沿用本机已保存的接入设置，null 关闭局域网接入。" },
      provider: { type: "string", description: "local 首次初始化或 copy_provider 要复制的本机供应商 ID。省略时使用本机默认供应商。" },
      reuseProvider: { type: "boolean", description: "local 首次自动复用本机供应商，用户明确要单独配置时填 false。已有 MiBo 配置会继续使用。" },
      server: { type: "object", properties: {
        host: { type: "string", description: "SSH 地址或本机 OpenSSH 已配置的别名。" },
        user: { type: "string", description: "SSH 登录账号。已在别名中设置时可省略。" },
        port: { type: "integer", description: "SSH 端口。省略时沿用本机 SSH 设置。" },
        platform: { type: "string", enum: ["windows", "linux"] },
        url: { type: "string", description: "安装成功后可用于配对的 MiBo 服务地址。" },
        certificate: { type: "string", description: "MiBo HTTPS 使用自签证书时提供可信的 PEM 证书。" },
        connectAfterInstall: { type: "boolean", description: "用户选择安装后立即连接时填 true，只安装时填 false。省略时仅在明确给出服务地址时尝试配对。" },
      }, required:["host"], additionalProperties:false },
      model: { type: "object", properties:{provider:{type:"string"},id:{type:"string"}},required:["provider","id"],additionalProperties:false },
      capabilities: { type: "object", additionalProperties: { type: "boolean" } },
      query: { type: "string", description: "按供应商或模型名称查询当前可用模型。" },
      manageProjects: { type: "boolean", description: "grant 开启或关闭管理本机项目。" },
    }},
    async execute(_id, raw, signal) {
      const args = action.parse(raw);
      const controller = current;
      if (!controller) throw new Error("当前没有 EasyMint 桌面配置入口。");
      const setupId = args.setupId ?? (args.instanceId ? undefined : activeDeploymentId);
      const instance = () => controller.setupInstance(setupId, args.instanceId);
      let result: unknown;
      switch (args.action) {
        case "status": result = { setup: controller.status(), providerSetup: await controller.providerOptions(), localProjects: controller.localProjects() }; break;
        case "local": {
          const id = await controller.launchLocal(args.lan);
          activeDeploymentId = undefined;
          const setup = controller.status();
          if (setup.connection.paused) { result = { setup }; break; }
          if (args.reuseProvider === false) startNewFor = id;
          const options = await controller.providerOptions(id);
          const provider = args.provider ?? options.defaultProvider;
          const reuse = args.reuseProvider ?? (startNewFor !== id);
          if (reuse && options.firstChoiceFor === id && provider && options.providers.some(row => row.id === provider)) {
            signal?.throwIfAborted();
            result = { choice: "copy_provider", ...await controller.copyProvider(provider, id) };
          } else result = { setup: controller.status(), providerSetup: options };
          break;
        }
        case "invite": result = await controller.invite(instance()); break;
        case "connect": {
          const resumeId = args.setupId ?? (args.invite ? undefined : activeDeploymentId);
          if (resumeId) {
            if (args.invite) throw new Error("续接 SSH 部署时只需 setupId，配对邀请由原服务器生成。");
            const resumed = await controller.pairDeployment(resumeId, args);
            activeDeploymentId = resumeId;
            result = resumed;
            if (resumed.deployment?.state === "connected" && resumed.connection.instanceId === resumed.deployment.instanceId) {
              result = await firstProviderChoice(controller, await controller.providerOptions(resumed.connection.instanceId), args.provider, signal) ?? resumed;
            }
            break;
          }
          if (!args.url || !args.invite) throw new Error("连接已有服务需要地址和配对邀请。");
          await controller.pair(args.url, args.invite, args.certificate, args.fingerprint);
          activeDeploymentId = undefined;
          result = await firstProviderChoice(controller, await controller.providerOptions(), args.provider, signal) ?? controller.status();
          break;
        }
        case "ssh": {
          if (!args.server) throw new Error("请指定 SSH 主机名或别名。");
          const installed = await controller.install(args.server);
          if ("deployment" in installed) activeDeploymentId = installed.deployment?.id;
          result = installed;
          break;
        }
        case "verify": {
          if (args.url) throw new Error("若要使用该地址继续配对，请调用 connect。verify 用于核对状态。");
          result = await controller.verify(setupId);
          if (args.setupId) activeDeploymentId = args.setupId;
          break;
        }
        case "capabilities":
          if (!args.capabilities) throw new Error("请提交要修改的能力。");
          result = await controller.config({ capabilities: args.capabilities }, instance()); break;
        case "model": {
          if (!args.model) throw new Error("请选择模型和供应商。");
          const id = instance();
          const selection = await firstProviderChoice(controller, await controller.providerOptions(id), args.model.provider, signal);
          if (selection && (!("choice" in selection) || selection.choice !== "copy_provider")) { result = selection; break; }
          const saved = await controller.config({ model: args.model }, id);
          result = selection ? { ...selection, setup: controller.status(), modelConfiguration: saved } : saved;
          break;
        }
        case "usage": result = await controller.config({ usage: true }, instance()); break;
        case "models": result = await controller.models(args.query, instance()); break;
        case "copy_provider": {
          const id = instance();
          result = await firstProviderChoice(controller, await controller.providerOptions(id), args.provider, signal, true) ??
            await controller.copyProvider(args.provider, id);
          break;
        }
        case "new_provider": result = await firstProviderChoice(controller, await controller.providerOptions(instance()), args.provider, signal) ??
          { provider: args.provider, ...controller.providerFiles() }; break;
        case "devices": result = await controller.devices(instance()); break;
        case "revoke_device": result = await controller.revokeDevice(instance()); break;
        case "grant":
          if (args.manageProjects === undefined) throw new Error("请选择是否允许管理本机项目。");
          result = await controller.grant(args.manageProjects, instance()); break;
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: {} };
    },
  });
}
