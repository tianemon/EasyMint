import release from "../../../resources/mibo/release.json";
import { registerMiBoWorkspace } from "./mibo-workspace";
import { EventEmitter } from "node:events";
import { BrowserWindow } from "electron";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMiBoSetupTool, registerMiBoDesktop } from "./mibo-desktop";
import { registerUnavailableMiBo } from "./mibo-desktop-settings";
import { bindProjectDirectory } from "./project-directory";

const f = vi.hoisted(() => ({
  quitHooks: new Set<() => void>(),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  rpc: vi.fn(),
  download: vi.fn(),
  saveDialog: vi.fn(),
  grantDialog: vi.fn<(...args: unknown[]) => Promise<boolean>>(async()=>true),
  lease: vi.fn((_entry:unknown)=> "em-asset://preview/desktop-test"),
  watch: vi.fn(),
  stopWatching: vi.fn(),
  createDevice: vi.fn(),
  closeDevice: vi.fn(),
  deploy: vi.fn(),
  installedVersion: vi.fn(),
  invite: vi.fn(),
  exchangeInvitation: vi.fn(),
  providerOptions: vi.fn(),
  spawn: vi.fn(),
  localEntry: false,
  windows: [] as BrowserWindow[],
  windowSender: undefined as { mainFrame: { url: string } } | undefined,
}));

vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn: f.spawn }));
vi.mock("node:fs", async original => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, existsSync: (file: Parameters<typeof real.existsSync>[0]) =>
    (f.localEntry && typeof file === "string" && /[\\/]mibo-host\.cjs$/u.test(file)) || real.existsSync(file) };
});
vi.mock("./mibo-lan", () => ({
  miBoLanAddresses: () => ["192.168.1.20"],
  miBoLanTls: async () => ({ cert: "fixture.crt", key: "fixture.key", certificate: "fixture cert" }),
}));

vi.mock("./workspace-confirmation", () => ({ confirmInWorkspace: f.grantDialog }));
vi.mock("./mibo-file-wire",()=>({downloadMiBoFile:f.download}));
vi.mock("./chat-asset-stream",()=>({leaseAsset:f.lease,releaseAsset:vi.fn()}));
vi.mock("electron", () => ({
  app: { once: (event:string, handler:()=>void) => { if(event==="before-quit") f.quitHooks.add(handler); }, getVersion: () => "1.8.0", isPackaged: false },
  dialog: { showSaveDialog:f.saveDialog },
  BrowserWindow: class extends EventEmitter {
    static getAllWindows() { return f.windows; }
    static getFocusedWindow(){return f.windows[0];}
    static fromWebContents(sender:unknown) { return f.windows.find(win=>win.webContents===sender); }
    isMinimized(){return false;} isVisible(){return true;} show(){} focus(){}
    webContents = Object.assign(new EventEmitter(), {id:42,send:vi.fn(),isDestroyed:()=>false, mainFrame: { url: "file:///fixture/index.html" }, setWindowOpenHandler: () => {} });
    constructor() { super(); f.windows.push(this as unknown as BrowserWindow); }
    async loadURL() {}
    removeMenu() {}
    isDestroyed() { return false; }
    destroy() { this.emit("closed"); }
  },
  safeStorage:{isEncryptionAvailable:()=>true,encryptString:(value:string)=>Buffer.from(value),decryptString:(value:Buffer)=>value.toString()},
  ipcMain: {
    on: (name:string,handler:(event:unknown,...args:unknown[])=>unknown)=>f.handlers.set(name,handler),
    handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => f.handlers.set(name, handler),
    removeHandler: (name: string) => f.handlers.delete(name),
  },
}));

vi.mock("./mibo-link", async original => ({
  ...await original<typeof import("./mibo-link")>(),
  rpcRequest: f.rpc,
  watchMiBoEvents: f.watch,
  connectMiBoInvitation: (input: {url: string; invite: string; certificate?: string}) => f.exchangeInvitation(input.url, input.invite, input.certificate),
  miboError: (error: unknown) => String(error),
}));

vi.mock("./mibo-ssh", async original => ({
  ...await original<typeof import("./mibo-ssh")>(), currentLinuxMiBoVersion: f.installedVersion, deployMiBoBySsh: f.deploy, inviteMiBoBySsh: f.invite,
}));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({
  providersForCopy: f.providerOptions,
  providerCopy: () => ({ id:"fixture-provider", model:"default-model" }),
}) }));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));

vi.mock("./mibo-device", () => ({ miBoDevice: f.createDevice }));
vi.mock("./mintbot-profile", async(importOriginal) => ({
  ...await importOriginal<typeof import("./mintbot-profile")>(),
  mintBotProfileStore: () => ({profile: () => ({name:"MiBo"})}),
}));

const instanceId = "123e4567-e89b-42d3-a456-426614174000";
const target = {
  mode: "remote", url: "https://mibo.invalid", instanceId,
  deviceId: "223e4567-e89b-42d3-a456-426614174000",
  credential: "fixture-desktop-credential", deviceCredential: "fixture-device-credential",
};
const status = {
  protocol: 1, instanceId, authPath: "/test/auth.json", modelsPath: "/test/models.json",
  state: "connected", model: null, capabilities: [],
};
const renderer = "file:///fixture/index.html#/mintbot";
const senderFrame = {url:"file:///fixture/index.html"};
const stranger = {senderFrame, sender:{mainFrame:senderFrame}};
const workspaceEvent=()=>({senderFrame:f.windowSender!.mainFrame,sender:f.windowSender!});
const turnOff = {enabled:false,clear:false,generation:"",revision:0};
const call = (method: string, ...args: unknown[]) => f.handlers.get("mintbot:" + method)!(workspaceEvent(), ...args);
async function callDeviceSettings(input: unknown) {

  const sender = f.windowSender!;
  return f.handlers.get("mintbot:device-settings")!({ sender, senderFrame: sender.mainFrame }, input);
}

let home: string;
const file = () => path.join(home,"mibo-desktop.json");
const settings = () => JSON.parse(readFileSync(file(),"utf8"));
const seed = (enabled: boolean) => writeFileSync(file(),JSON.stringify({enabled,target}));

function startController(projects = {} as Parameters<typeof registerMiBoDesktop>[1]) {
  const store = {getDataDir:() => home} as Parameters<typeof registerMiBoDesktop>[0];
  return registerMiBoDesktop(store,projects,
    {} as Parameters<typeof registerMiBoDesktop>[2],renderer,"fixture-preload");
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(),"em-mibo-disable-"));
  f.handlers.clear();
  f.rpc.mockReset();
  f.download.mockReset();f.saveDialog.mockReset();f.lease.mockClear();
  f.watch.mockReset().mockReturnValue(f.stopWatching);
  f.createDevice.mockReset().mockReturnValue({close:f.closeDevice,online:() => true});
  f.deploy.mockReset();
  f.installedVersion.mockReset().mockResolvedValue("1.8.0");
  f.invite.mockReset();
  f.exchangeInvitation.mockReset();
  f.providerOptions.mockReset().mockReturnValue({ providers:[], defaultProvider:null });
  f.spawn.mockReset();
  f.localEntry = false;
  f.windows.length=0;
  const workspace=new BrowserWindow();registerMiBoWorkspace(workspace.webContents,true);f.windowSender=workspace.webContents;
  f.stopWatching.mockClear();
  f.closeDevice.mockClear();
});

const installedHost = {
  ...target, url: "https://new-mibo.invalid", instanceId: "ab741136-a159-44b4-9423-dcda2278d77e",
  credential: "fixture-new-desktop-credential", deviceCredential: "fixture-new-device-credential",
};
const server = { host:"fixture-ssh", user:"deploy", platform:"linux" as const };

async function setupRunner(choose?: () => Promise<"copy_provider">) {
  const tool = (await createMiBoSetupTool(choose))!;
  return async (args: unknown) => {
    const receipt = await tool.execute("fixture", args as never, undefined, undefined, {} as never);
    return JSON.parse((receipt.content[0] as { text: string }).text);
  };
}

async function setupFixture(choose?: () => Promise<"copy_provider">) {
  seed(true);
  f.rpc.mockImplementation(async (url, route) => route === "/status"
    ? { ...status, instanceId: url === installedHost.url ? installedHost.instanceId : instanceId } : {});
  const controller = startController();
  await vi.waitFor(() => expect(controller.status().connection.instanceId).toBe(instanceId));
  return { controller, run: await setupRunner(choose) };
}

it.each([true, false])("uses one local host when sharing is enabled (automatic provider copy: %s)", async reuseProvider => {
  writeFileSync(file(), JSON.stringify({ enabled: true }));
  f.localEntry = true;
  f.providerOptions.mockReturnValue({ providers: [{ id:"fixture-provider", name:"Fixture", model:"default-model" }], defaultProvider:"fixture-provider" });
  f.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), exitCode:null as number | null, signalCode:null });
    child.stdin.once("finish", () => { child.exitCode = 0; child.emit("close", 0); });
    const url = args.includes("--cert") ? "https://192.168.1.20:47779" : "http://127.0.0.1:47779";
    queueMicrotask(() => child.stdout.write(JSON.stringify({ ...target, miboReady:true, url }) + "\n"));
    return child;
  });
  let configured = false;
  f.rpc.mockImplementation(async (url, route, _credential, request) => {
    if (route === "/status") return { ...status, state:configured ? "connected" : "needs-model", providerConfigured:configured,
      model:configured ? { provider:"fixture-provider", id:"default-model" } : null,
      hostRuntime:{ hosting:"easymint", listenScope:url.startsWith("https:") ? "network" : "loopback", platform:process.platform } };
    if (route === "/chat" && request.method === "copy-provider") {
      configured = true;
      return { provider:"fixture-provider", copiedApiKey:false };
    }
    return {};
  });
  const controller = startController();
  const choose = vi.fn(async () => "copy_provider" as const);
  const run = await setupRunner(choose);
  try {
    await run(reuseProvider ? { action:"local" } : { action:"local", reuseProvider:false });
    const expected = reuseProvider ? "connected" : "needs-model";
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected}, service:{hostRuntime:{listenScope:"loopback"}} });
    await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ canInvite:false, lan:{addresses:["192.168.1.20"]} });
    await expect(callDeviceSettings({ action:"set-lan", host:"192.168.1.20" })).resolves.toEqual({ status:"done" });
    await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ canInvite:true, lan:{host:"192.168.1.20"} });
    await run({ action:"local" });
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected}, service:{hostRuntime:{hosting:"easymint",listenScope:"network"}} });
    expect(settings().target).toMatchObject({ mode:"local", lan:{ host:"192.168.1.20" } });
    expect(f.spawn).toHaveBeenCalledTimes(2);
    for (const [,args] of f.spawn.mock.calls) expect(args[args.indexOf("--version")+1]).toBe(release.version);
    await callDeviceSettings({ action:"set-paused", paused:true });
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:"offline", paused:true} });
    await callDeviceSettings({ action:"set-paused", paused:false });
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected} });
    expect(f.spawn).toHaveBeenCalledTimes(2);
    await callDeviceSettings({ action:"set-lan", host:null });
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected}, service:{hostRuntime:{listenScope:"loopback"}} });
    expect(settings().target).toEqual({ mode:"local" });
    expect(f.spawn).toHaveBeenCalledTimes(3);
    expect(f.rpc.mock.calls.filter(([, route]) => route === "/chat")).toHaveLength(reuseProvider ? 1 : 0);
    expect(choose).not.toHaveBeenCalled();
  } finally {
    await call("configure", turnOff);
  }
});

it.each(["host startup", "status request"])("finishes a LAN change paused during %s", async phase => {
  writeFileSync(file(), JSON.stringify({ enabled: true }));
  f.localEntry = true;
  const lanUrl = "https://192.168.1.20:47779";
  let finishLanStart: (() => void) | undefined;
  f.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), exitCode:null as number | null, signalCode:null });
    child.stdin.once("finish", () => { child.exitCode = 0; child.emit("close", 0); });
    const lan = args.includes("--cert");
    const url = lan ? lanUrl : "http://127.0.0.1:47779";
    const ready = () => child.stdout.write(JSON.stringify({ ...target, miboReady:true, url }) + "\n");
    if (lan && phase === "host startup") finishLanStart = ready;
    else queueMicrotask(ready);
    return child;
  });
  f.rpc.mockImplementation(async (url, route) => {
    if (phase === "status request" && url === lanUrl && route === "/status" && !finishLanStart) {
      return new Promise(resolve => { finishLanStart = () => resolve(status); });
    }
    return status;
  });
  const controller = startController();
  const run = await setupRunner();
  try {
    await run({ action:"local" });
    const switching = run({ action:"local", lan:{ host:"192.168.1.20" } });
    const expected = expect(switching).resolves.toMatchObject({ setup:{ connection:{ instanceId, paused:true, address:lanUrl } } });
    await vi.waitFor(() => expect(finishLanStart).toBeDefined());
    await callDeviceSettings({ action:"set-paused", paused:true });
    finishLanStart!();
    await expected;
    expect(settings().target).toMatchObject({ mode:"local", lan:{ host:"192.168.1.20" } });
    expect(f.createDevice).toHaveBeenCalledTimes(1);
    await callDeviceSettings({ action:"set-paused", paused:false });
    expect(f.spawn).toHaveBeenCalledTimes(2);
    expect(controller.status().connection).toMatchObject({ state:"connected", instanceId, address:lanUrl });
  } finally {
    finishLanStart?.();
    await call("configure", turnOff);
  }
});

it("discards a pending LAN change when MiBo is turned off and on during host shutdown", async () => {
  writeFileSync(file(), JSON.stringify({ enabled: true }));
  f.localEntry = true;
  let closePreviousHost: (() => void) | undefined;
  f.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), exitCode:null as number | null, signalCode:null });
    const first = f.spawn.mock.calls.length === 1;
    const url = args.includes("--cert") ? "https://192.168.1.20:47779" : "http://127.0.0.1:47779";
    child.stdin.once("finish", () => {
      const close = () => { child.exitCode = 0; child.emit("close", 0); };
      if (first) closePreviousHost = close;
      else close();
    });
    queueMicrotask(() => child.stdout.write(JSON.stringify({ ...target, miboReady:true, url }) + "\n"));
    return child;
  });
  f.rpc.mockResolvedValue(status);
  const controller = startController();
  const run = await setupRunner();
  try {
    await run({ action:"local" });
    const switching = run({ action:"local", lan:{ host:"192.168.1.20" } });
    const expected = expect(switching).rejects.toThrow("启动已取消");
    await vi.waitFor(() => expect(closePreviousHost).toBeDefined());
    await call("configure", turnOff);
    await call("configure", { ...turnOff, enabled:true });
    closePreviousHost!();
    await expected;
    await vi.waitFor(() => expect(controller.status().connection).toMatchObject({ state:"connected", address:"http://127.0.0.1:47779" }));
    expect(settings().target).toEqual({ mode:"local" });
    expect(f.spawn).toHaveBeenCalledTimes(2);
  } finally {
    await call("configure", turnOff);
    closePreviousHost?.();
  }
});

it("uses one local project switch offline without expanding legacy grants", async () => {
  seed(true);
  f.rpc.mockRejectedValue(new Error("Offline"));
  const project = { id:"fixture", name:"Fixture", path:home, exists:true };
  const grantsDirectory = path.join(home,"mibo-devices",instanceId);
  mkdirSync(grantsDirectory,{recursive:true});
  writeFileSync(path.join(grantsDirectory,"grants.json"),JSON.stringify({ fixture:{scope:"work",workspaceId:bindProjectDirectory(home).directoryId} }));
  startController({ get:() => project,list:() => [project] } as unknown as Parameters<typeof registerMiBoDesktop>[1]);
  const binding = { instanceId,deviceId:target.deviceId };
  await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ localProjects:{...binding,enabled:false} });
  await expect(callDeviceSettings({ action:"manage-projects", ...binding, enabled:true })).resolves.toEqual({status:"done"});
  await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ localProjects:{...binding,enabled:true} });
  await expect(callDeviceSettings({ action:"manage-projects", ...binding, enabled:false })).resolves.toEqual({status:"done"});
  await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ localProjects:{...binding,enabled:false} });
});

it("keeps project access separate from computer access, shell and documents", async () => {
  seed(true);
  f.rpc.mockRejectedValue(new Error("Offline"));
  startController();
  const binding = { instanceId, deviceId: target.deviceId };
  const access = { ...binding, action: "manage-device", enabled: true };
  const verify = (enabled: boolean, filesEnabled: boolean, writeDocuments: boolean) =>
    expect(callDeviceSettings({ action: "connection" })).resolves.toMatchObject({ localProjects: { enabled, filesEnabled, writeDocuments } });
  await callDeviceSettings({ ...binding, action: "manage-projects", enabled: true });
  await verify(true, false, false);
  f.grantDialog.mockResolvedValueOnce(false);
  await expect(callDeviceSettings(access)).resolves.toEqual({ status: "declined" });
  expect(f.grantDialog).toHaveBeenLastCalledWith(expect.anything(),expect.objectContaining({
    title:"允许 MiBo 操作这台电脑？",cancelText:"取消",permissionConfirm:true,
  }));
  await verify(true, false, false);
  await expect(callDeviceSettings({ ...access, instanceId: installedHost.instanceId })).rejects.toThrow("配对");
  await callDeviceSettings(access);
  await verify(true, true, true);
  await callDeviceSettings({ ...access, enabled: false });
  await verify(true, false, false);
  await callDeviceSettings({ ...binding, action: "manage-projects", enabled: false });
  await callDeviceSettings(access);
  await verify(false, true, true);
  await expect(callDeviceSettings({action:"connection"})).resolves.toMatchObject({ localProjects:{commandsEnabled:true} });
  for (const action of ["manage-documents","manage-files","add-files-folder"])
    await expect(callDeviceSettings({...access,action})).rejects.toThrow();
});

it("keeps a remote pairing paused after restart and starts the same connection explicitly", async () => {
  const { controller } = await setupFixture();
  await callDeviceSettings({ action:"set-paused", paused:true });
  expect(settings().target).toEqual(target);
  expect(settings().paused).toBe(true);
  f.rpc.mockClear();
  expect(await controller.verify()).toMatchObject({ connection:{ instanceId, paused:true, state:"offline" } });
  const restarted = startController();
  expect(await restarted.verify()).toMatchObject({ connection:{ instanceId, paused:true, state:"offline" } });
  expect(f.rpc).not.toHaveBeenCalled();

  await callDeviceSettings({ action:"set-paused", paused:false });
  expect(restarted.status().connection).toMatchObject({ instanceId, state:"connected" });
  expect(settings().target).toEqual(target);
  expect(settings().paused).toBeUndefined();
});

it("scopes new setup settings to the paired deployment and preserves intentional current-host operations", async () => {
  const { controller, run } = await setupFixture();
  f.deploy.mockResolvedValue({ platform:"linux", lingering:true });
  const { deployment } = await run({ action:"ssh", server });
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed" }, connection:{ instanceId } });
  const change = { action:"capabilities", capabilities:{ schedule:false } };
  await expect(run({ ...change, setupId:deployment.id })).rejects.toThrow("尚未与当前 EM 配对");
  await expect(run(change)).rejects.toThrow("尚未与当前 EM 配对");
  expect(f.rpc.mock.calls.some(([, route]) => route === "/config")).toBe(false);
  await run({ ...change, instanceId });
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/config",target.credential,{ capabilities:{ schedule:false } },undefined);

  f.invite.mockResolvedValue("fresh-invite");
  f.exchangeInvitation.mockResolvedValue(installedHost);
  await run({ action:"connect", setupId:deployment.id, url:installedHost.url });
  await run(change);
  expect(f.rpc).toHaveBeenCalledWith(installedHost.url,"/config",installedHost.credential,{ capabilities:{ schedule:false } },undefined);
});

it("retains a failed pairing across restart and uses a fresh invitation only on explicit continuation", async () => {
  const { controller, run } = await setupFixture();
  f.deploy.mockResolvedValue({ platform:"linux", lingering:true });
  f.invite.mockResolvedValueOnce("expired-invite").mockResolvedValueOnce("fresh-invite");
  f.exchangeInvitation.mockRejectedValueOnce(new Error("邀请已过期")).mockResolvedValueOnce(installedHost);
  const { deployment } = await run({ action:"ssh", server:{ ...server, url:installedHost.url, connectAfterInstall:true } });
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed", error:expect.stringContaining("已过期") } });
  const record = readFileSync(path.join(home,"mibo-deployment.json"),"utf8");
  expect(JSON.parse(record).version).toBe(release.version);
  expect(f.deploy.mock.calls[0]?.[1]).toBe(release.version);
  expect(record).not.toContain("expired-invite");
  expect(record).not.toContain(target.credential);
  expect(record).not.toContain(installedHost.credential);

  const restarted = startController();
  expect(await restarted.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed" } });
  expect(f.invite).toHaveBeenCalledOnce();
  expect(await restarted.pairDeployment(deployment.id,{})).toMatchObject({
    deployment:{ state:"connected",instanceId:installedHost.instanceId }, connection:{ instanceId:installedHost.instanceId },
  });
  expect(f.exchangeInvitation.mock.calls.map(([, invite]) => invite)).toEqual(["expired-invite","fresh-invite"]);
  expect(f.invite.mock.calls.map(([ssh]) => ssh)).toEqual([server,server]);
  expect(f.deploy).toHaveBeenCalledOnce();
});

it("applies the selected model after the provider copy", async () => {
  const { run } = await setupFixture(async () => "copy_provider");
  const requested = {provider:"fixture-provider",id:"selected-model"};
  f.providerOptions.mockReturnValue({ providers:[{id:"fixture-provider",name:"Fixture",model:"default-model"}], defaultProvider:"fixture-provider" });
  let model: typeof requested | undefined;
  f.rpc.mockImplementation(async (_url, route, _key, data) => {
    if (route === "/status") return { ...status, state:model ? "connected" : "needs-model", providerConfigured:!!model, model:model ?? null };
    if (route === "/chat" && data.method === "copy-provider") {
      model = {provider:"fixture-provider",id:"default-model"};
      return {provider:"fixture-provider",copiedApiKey:false};
    }
    if (route === "/config") model = data.model;
    return {};
  });
  expect(await run({ action:"model", model:requested })).toMatchObject({ choice:"copy_provider", setup:{ service:{ model:requested } } });
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/config",target.credential,{model:requested},undefined);
});

it("installs a Windows host without switching this EM when requested", async () => {
  const { controller, run } = await setupFixture();
  f.deploy.mockResolvedValue({platform:"windows",url:installedHost.url,certificate:"fixture cert"});
  const { deployment } = await run({ action:"ssh", server:{ ...server, platform:"windows", url:installedHost.url, connectAfterInstall:false } });
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed", address:installedHost.url }, connection:{ instanceId } });
  expect(f.invite).not.toHaveBeenCalled();
  expect(f.exchangeInvitation).not.toHaveBeenCalled();
  expect(settings().target).toMatchObject({ instanceId });
});

it("pairs a Windows host using its returned address when explicitly requested", async () => {
  const { controller, run } = await setupFixture();
  f.deploy.mockResolvedValue({platform:"windows",url:installedHost.url,certificate:"fixture cert"});
  f.invite.mockResolvedValue("fresh-invite");
  f.exchangeInvitation.mockResolvedValue(installedHost);
  const { deployment } = await run({ action:"ssh", server:{ ...server, platform:"windows", connectAfterInstall:true } });
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"connected" }, connection:{ instanceId:installedHost.instanceId } });
  expect(f.exchangeInvitation).toHaveBeenCalledWith(installedHost.url, "fresh-invite", "fixture cert");
});
afterEach(() => {
  // Exercise Electron's real shutdown lifecycle so SQLite is closed before Windows unlinks the fixture.
  try { for (const quit of f.quitHooks) quit(); }
  finally { f.quitHooks.clear(); rmSync(home,{recursive:true,force:true}); }
});

describe("MiBo local disable", () => {
  it("turns off an established but now unresponsive service locally and stays off on restart", async () => {
    seed(true);
    f.rpc.mockImplementation(async (_url, route) => {
      if (route === "/status") return status;
      throw new Error("the host has stopped responding");
    });
    startController();
    await vi.waitFor(() => expect(f.createDevice).toHaveBeenCalledOnce());
    f.rpc.mockClear();

    expect(await call("availability")).toMatchObject({enabled:true});
    await call("configure",turnOff);
    expect(await call("availability")).toMatchObject({enabled:false});
    expect(settings()).toMatchObject({enabled:false,target});
    expect(f.closeDevice).toHaveBeenCalledOnce();
    expect(f.stopWatching).toHaveBeenCalledOnce();
    expect(f.rpc).not.toHaveBeenCalled();

    startController();
    expect(await call("availability")).toMatchObject({enabled:false});
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("ignores a delayed first connection after the user turns the feature off", async () => {
    seed(true);
    let complete!: (value: unknown) => void;
    f.rpc.mockImplementation(() => new Promise(resolve => {complete = resolve;}));
    startController();
    expect(f.rpc).toHaveBeenCalledOnce();

    await call("configure",turnOff);
    complete(status);
    await Promise.resolve();
    expect(await call("availability")).toMatchObject({enabled:false});
    expect(f.createDevice).not.toHaveBeenCalled();
    expect(f.watch).not.toHaveBeenCalled();
  });

  it("reports a failed clear separately after closing the local feature", async () => {
    seed(true);
    let rejectClear!: (reason: Error) => void;
    f.rpc.mockImplementation(async (_url, route, _credential, payload) => {
      if (route === "/status") return status;
      if (payload.method === "availability") return {enabled:true,generation:"fixture-generation",revision:2};
      return new Promise((_, reject) => {rejectClear = reject;});
    });
    startController();
    await vi.waitFor(() => expect(f.createDevice).toHaveBeenCalledOnce());
    const {generation,revision} = await call("availability","history") as {generation:string; revision:number};
    const clearing = Promise.resolve(call("configure",{
      ...turnOff, generation, revision, clear:true, instanceId,
    }));
    // Only the remote history operation can be pending at this point.
    expect(await call("availability")).toMatchObject({enabled:false});
    expect(settings().enabled).toBe(false);
    expect(f.closeDevice).toHaveBeenCalledOnce();
    const check = expect(clearing).rejects.toThrow("MiBo 已关闭。历史清除结果待确认。");
    rejectClear(new Error("the host disappeared"));
    await check;
  });

  it("still exposes the off switch after the optional controller fails to load", async () => {
    seed(true);
    registerUnavailableMiBo(home,renderer);
    expect(await call("availability")).toMatchObject({enabled:true});
    await call("configure",turnOff);
    expect(await call("availability")).toMatchObject({enabled:false});
    expect(settings()).toMatchObject({enabled:false,target});
  });
});

it.each(["https://mibo.invalid","https://192.168.1.20:47401"])("starts a paired chat-only desktop call on %s without forwarding the device's provider key",async url=>{
  writeFileSync(file(),JSON.stringify({enabled:true,target:{...target,url}}));
  const key="sk-VOICE-ONLY-FIXTURE",generation="gen-a";
  f.rpc.mockImplementation(async (_url,route,_credential,payload)=>{
    if(route==="/status")return {...status,access:{manage:false,projects:false}};
    if(payload?.method==="view")return {generation,sequence:1,messages:[],target:null};
    if(payload?.method==="voice-alpha-history"&&payload.args[0].kind==="seed")return {identity:{name:"MiBo",rules:"",personality:""},rows:[]};
    return true;
  });
  const controller=startController();
  await vi.waitFor(()=>expect(controller.status().connection.state).toBe("connected"));
  await call("open");
  const sender=f.windowSender!,ctx={sender,senderFrame:sender.mainFrame};
  const invoke=(method:string,...args:unknown[])=>f.handlers.get("mintbot:"+method)!(ctx,...args);
  expect(invoke("voice-available")).toBe(true);
  expect(invoke("voice-save-settings",{action:"save",provider:"openai",instanceId,apiKey:key})).toMatchObject({configured:true});
  expect(invoke("voice-available")).toBe(true);
  const sdp="v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
  const remote="livesession-voice-fixture";
  const provider=vi.fn(async()=>new Response(JSON.stringify({session:{id:remote},transport:{sdp}})));
  vi.stubGlobal("fetch",provider);
  try {
    const start=await invoke("voice-start") as {id:string;provider:string};
    expect(start.provider).toBe("openai");
    const {id}=start;
    expect(await invoke("voice-rtc-offer",id,sdp)).toBe(sdp);
    expect(provider).toHaveBeenCalledExactlyOnceWith("https://api.openai.com/v1/live/sessions",expect.objectContaining({headers:expect.objectContaining({Authorization:`Bearer ${key}`})}));
    const relay=(event:object)=>invoke("voice-rtc-event",id,"message",JSON.stringify(event));
    invoke("voice-rtc-event",id,"ready");
    relay({type:"session.started",session:{id:remote}});
    await vi.waitFor(()=>expect(f.rpc.mock.calls.some(([host,,credential,body])=>host===url&&credential===target.credential&&body?.method==="voice-alpha-mode"&&body.args[0].event==="started")).toBe(true));
    invoke("voice-stop",id);relay({type:"session.closed"});
    await vi.waitFor(()=>expect(f.rpc.mock.calls.some(([, , ,body])=>body?.args?.[0]?.record?.completed===true)).toBe(true));
    expect(JSON.stringify(f.rpc.mock.calls)).not.toContain(key);
    expect(()=>f.handlers.get("mintbot:voice-settings")!(stranger)).toThrow("EasyMint");
  } finally {vi.unstubAllGlobals();}
});

it("binds every channel write, QR and PIN action to the original host before IPC forwarding", async () => {
  await setupFixture();
  await call("open", undefined, true);
  const methods = ["save-host-connection", "clear-host-connection-history", "begin-weixin-login", "cancel-weixin-login", "submit-weixin-login-pin"];
  for (const method of methods) {
    f.rpc.mockClear();
    const draft = { instanceId, revision: 2 };
    await expect(call(method, { ...draft, instanceId: installedHost.instanceId })).rejects.toThrow("实例不符");
    await expect(call(method, { revision: 2 })).rejects.toThrow("未指定");
    expect(f.rpc).not.toHaveBeenCalled();
    await call(method, draft);
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(target.url, "/chat", target.credential, { method, args: [draft] }, undefined, 15_000);
  }
  await call("host-connections");
  expect(f.rpc).toHaveBeenLastCalledWith(target.url, "/chat", target.credential, { method: "host-connections", args: [] }, undefined, undefined);
});

it("does not send provider key drafts to a newly selected host", async () => {
  await setupFixture();
  await call("open", undefined, true);
  const sender = f.windowSender!;
  const event = { sender, senderFrame: sender.mainFrame };
  const web = f.handlers.get("mintbot:save-host-web-settings")!;
  const model = f.handlers.get("mintbot:save-providers")!;
  const key = "test-draft-not-for-active-host";
  f.rpc.mockClear();
  await expect(web(event, { instanceId: installedHost.instanceId, keys: { tavily: key } })).rejects.toThrow("实例不符");
  await expect(model(event, { configs: { sample: { apiKey: key } } }, installedHost.instanceId)).rejects.toThrow("实例不符");
  expect(f.rpc).not.toHaveBeenCalled();
  const update = { instanceId, keys: { tavily: key } };
  await web(event, update);
  expect(f.rpc).toHaveBeenCalledWith(target.url, "/chat", target.credential, { method: "save-host-web-settings", args: [update] }, undefined, 15_000);
});


it.each([
  ["1.8.0","0.2.1-rc.1",false],
  ["1.10.1","0.2.1",true],
] as const)("migrates SSH-managed %s to %s only on the selected instance, without pairing",async(initial,version,reportsVersion)=>{
  seed(true);
  writeFileSync(path.join(home,"mibo-deployment.json"),JSON.stringify({id:"aac4116c-50f5-4718-bd3d-af3388f91782",instanceId,address:target.url,server,state:"connected",version:"1.7.0"}));
  writeFileSync(path.join(home,"mibo-deploy.tar.gz"),"fixture");
  writeFileSync(path.join(home,"mibo-release.json"),JSON.stringify({schema:2,version,sha256:"a".repeat(64)}));
  const originalSettings=readFileSync(file(),"utf8");
  let current: string = initial;
  f.installedVersion.mockImplementation(async()=>current);
  f.rpc.mockImplementation(async(_url,route)=>route==="/status"?{...status,access:{manage:true,projects:false},hostRuntime:{
    hosting:"standalone",platform:"linux",listenScope:"network",deploymentMode:"cloud",...(current===version?{version:"mibo/"+version}:reportsVersion?{version:initial}:{})
  }}:{});
  f.deploy.mockImplementation(async()=>{current=version;return {platform:"linux",lingering:true};});
  registerMiBoDesktop({getDataDir:()=>home} as Parameters<typeof registerMiBoDesktop>[0],{} as Parameters<typeof registerMiBoDesktop>[1],
    {} as Parameters<typeof registerMiBoDesktop>[2],renderer,"fixture",undefined,{bundleDirectory:home});
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{current:initial,available:version,actionable:true}}));
  await expect(callDeviceSettings({action:"update-host",instanceId:installedHost.instanceId,version})).rejects.toThrow("状态已变化");
  if (reportsVersion) {
    f.installedVersion.mockResolvedValueOnce("1.10.0");
    await expect(callDeviceSettings({action:"update-host",instanceId,version})).rejects.toThrow("无法确认主机仍需要更新");
  }
  expect(f.deploy).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).resolves.toEqual({status:"done"});
  expect(f.deploy).toHaveBeenCalledExactlyOnceWith(server,version,path.join(home,"mibo-deploy.tar.gz"),"a".repeat(64));
  expect(f.invite).not.toHaveBeenCalled();expect(f.exchangeInvitation).not.toHaveBeenCalled();
  expect(readFileSync(file(),"utf8")).toBe(originalSettings);
  expect(await call("availability")).toMatchObject({hostUpdate:{current:version,actionable:false}});
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).rejects.toThrow("状态已变化");
  expect(f.deploy).toHaveBeenCalledTimes(1);
});


it("previews an authenticated archived attachment in cache and only saves on the explicit action",async()=>{
  await setupFixture();
  const id="d2c3c786-cbb0-4a69-a9fb-3f6078b3eb5b";
  const bytes=Buffer.from("exact original bytes");
  const receipt={id,name:"long".repeat(100)+".txt",size:bytes.length,sha256:"a".repeat(64)};
  f.rpc.mockImplementation(async (_url,route,_credential,body)=>{
    if(route==="/status")return status;
    if(route==="/chat"&&body.method==="delivery-info")return receipt;
    return {};
  });
  f.download.mockImplementation(async (_connection,_receipt,file:string)=>{writeFileSync(file,bytes);});
  await call("open",undefined,true);
  const sender=f.windowSender!,ctx={sender,senderFrame:sender.mainFrame};
  const preview=await f.handlers.get("mintbot:preview-delivery")!(ctx,id) as {url:string;name:string};
  const cached=f.lease.mock.calls.at(-1)![0] as unknown as {file:string};
  expect(readFileSync(cached.file)).toEqual(bytes);
  expect(preview.name).toBe(receipt.name);
  expect(f.saveDialog).not.toHaveBeenCalled();
  expect(f.download.mock.calls[0][0]).toMatchObject(target);
  await f.handlers.get("mintbot:release-delivery-preview")!(ctx,preview.url);
  expect(()=>readFileSync(cached.file)).toThrow();
  const output=path.join(home,"saved.txt");
  f.saveDialog.mockResolvedValue({canceled:false,filePath:output});
  await f.handlers.get("mintbot:open-delivery")!(ctx,id);
  expect(readFileSync(output)).toEqual(bytes);
  f.saveDialog.mockResolvedValue({canceled:true});
  const count=f.download.mock.calls.length;
  await f.handlers.get("mintbot:open-delivery")!(ctx,id);
  expect(f.download).toHaveBeenCalledTimes(count);
  await call("configure",turnOff);
});

it("opens the embedded view only in the invoking workspace and never trusts a preview or subframe",async()=>{
  await setupFixture();
  const a=f.windows[0]!, b=new BrowserWindow(), preview=new BrowserWindow();
  registerMiBoWorkspace(b.webContents);
  const ctx=(win:BrowserWindow)=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
  const open=f.handlers.get("mintbot:open")!;
  const total=f.windows.length;
  open(ctx(a));open(ctx(b),undefined,true);
  expect(a.webContents.send).toHaveBeenCalledWith("mintbot:open-view");
  expect(b.webContents.send).toHaveBeenCalledWith("mintbot:open-settings");
  expect(b.webContents.send).not.toHaveBeenCalledWith("mintbot:open-view");
  expect(f.windows).toHaveLength(total);
  expect(()=>open(ctx(preview))).toThrow("EasyMint");
  expect(()=>open({...ctx(b),senderFrame:{url:b.webContents.mainFrame.url}})).toThrow("EasyMint");
  await call("configure",turnOff);
  expect(a.isDestroyed()).toBe(false);
});

it("shows the same submitted history in two workspaces without mirroring unsent attachments",async()=>{
  await setupFixture();
  const a=f.windows[0]!,b=new BrowserWindow();
  registerMiBoWorkspace(b.webContents);
  const invoke=(win:BrowserWindow,method:string,...args:unknown[])=>f.handlers.get("mintbot:"+method)!({sender:win.webContents,senderFrame:win.webContents.mainFrame},...args);
  const legacy={id:"223e4567-e89b-42d3-a456-426614174001",name:"old.txt"};
  const fresh={id:"223e4567-e89b-42d3-a456-426614174002",name:"new.txt"};
  const messages:{id:string;text:string}[]=[];
  let files=[legacy];
  f.rpc.mockImplementation(async(_url,route,_cred,payload)=>{
    if(route==="/status")return status;
    switch(payload?.method){
      case "view":return {generation:instanceId,sequence:messages.length,messages:[...messages],target:null,draftAttachments:[...files]};
      case "add-attachments":files.push(fresh);return [fresh];
      case "send":messages.push({id:payload.args[0].requestId,text:payload.args[0].text});files=files.filter(file=>!payload.args[0].attachmentIds.includes(file.id));return "accepted";
      default:return true;
    }
  });
  await invoke(b,"add-attachments",[{name:"new.txt",type:"text/plain",data:new ArrayBuffer(1)}]);
  expect(await invoke(a,"view")).toMatchObject({draftAttachments:[legacy],messages:[]});
  expect(await invoke(b,"view")).toMatchObject({draftAttachments:[fresh],messages:[]});
  await invoke(b,"send",{text:"shared",requestId:"223e4567-e89b-42d3-a456-426614174003",attachmentIds:[fresh.id]});
  expect(await invoke(a,"view")).toMatchObject({messages:[{text:"shared"}],draftAttachments:[legacy]});
  expect(await invoke(b,"view")).toMatchObject({messages:[{text:"shared"}],draftAttachments:[]});
  await call("configure",turnOff);
});

it("observes only new host results and posts a quick reply through the canonical send boundary",async()=>{
  seed(true);
  const generation="companion-fixture-generation";
  const now=21;
  const row=(ref:string,role:"assistant"|"user",text:string)=>({ref,role,text,timestamp:now});
  const view={generation,sequence:7,target:null,replyCount:1,hasOlder:false,profile:{name:"fixture",style:"maid"},
    messages:[row("1","assistant","previous")],draftAttachments:[]};
  f.rpc.mockImplementation(async (_url,route,_credential,payload)=>{
    if(route==="/status")return status;
    if(payload?.method==="view")return structuredClone(view);
    if(payload?.method==="send")return "accepted";
    return {};
  });
  const companion={enabled:()=>true,clear:vi.fn(),receive:vi.fn()};
  const store={getDataDir:()=>home} as Parameters<typeof registerMiBoDesktop>[0];
  registerMiBoDesktop(store,{} as never,{} as never,renderer,"fixture-preload",undefined,undefined,undefined,companion);
  await vi.waitFor(()=>expect(f.watch).toHaveBeenCalled());
  const [,change,connection]=f.watch.mock.calls[0];
  connection(true);
  await vi.waitFor(()=>expect(f.rpc.mock.calls.some(c=>c[3]?.method==="view")).toBe(true));
  expect(companion.receive).not.toHaveBeenCalled();
  view.messages.push(row("2","user","hello"));change("mintbot:changed");await new Promise(r=>setTimeout(r,5));
  expect(companion.receive).not.toHaveBeenCalled();
  view.replyCount++;view.messages.push(row("3","assistant","new result"));change("mintbot:changed");
  await vi.waitFor(()=>expect(companion.receive).toHaveBeenCalledTimes(1));
  const delivery=companion.receive.mock.calls[0][0];
  expect(delivery.text).toBe("new result");
  change("mintbot:changed");await new Promise(r=>setTimeout(r,5));
  expect(companion.receive).toHaveBeenCalledTimes(1);
  const id="6063063d-91fe-4263-a11d-45176affee21";
  await delivery.reply("thanks",id);
  const sent=f.rpc.mock.calls.filter(c=>c[3]?.method==="send");
  expect(sent).toHaveLength(1);
  expect(sent[0][3].args[0]).toMatchObject({text:"thanks",requestId:id,attachmentIds:[],boundary:{instanceId,generation,sequence:7}});
  connection(false);
  await expect(delivery.reply("stale",id)).rejects.toThrow();
  connection(true);await new Promise(r=>setTimeout(r,5));
  expect(companion.receive).toHaveBeenCalledTimes(1);
});

it("updates the desktop nap animation from RC4 chat and task-only changes without changing the host's maid profile",async()=>{
  seed(true);
  let phase="idle",watching=true;
  const actorState=vi.fn();
  const payload=()=>({generation:"rc4",phase,privateText:"never forward"});
  f.rpc.mockImplementation(async(_url,route,_credential,data)=>{
    if(route==="/status")return status;
    if(data?.method==="companion-state")return payload();
    if(data?.method==="view")return {generation:"rc4",sequence:0,replyCount:0,messages:[],profile:{name:"fixture",style:"maid"}};
    return {};
  });
  const controller=registerMiBoDesktop({getDataDir:()=>home} as never,{} as never,{} as never,renderer,"fixture",undefined,undefined,undefined,
    {enabled:()=>false,receive:vi.fn(),clear:vi.fn(),actorEnabled:()=>watching,actorState});
  await vi.waitFor(()=>expect(f.watch).toHaveBeenCalled());
  const [,event]=f.watch.mock.calls[0]!;
  await expect(controller.actorSnapshot!()).resolves.toEqual({generation:"rc4",phase:"idle"});
  phase="working";event("mintbot:changed");await vi.waitFor(()=>expect(actorState).toHaveBeenLastCalledWith({generation:"rc4",phase:"working"}));
  phase="waiting";for(let i=0;i<15;i++)event("mintbot:tasks-changed");
  await vi.waitFor(()=>expect(actorState).toHaveBeenLastCalledWith({generation:"rc4",phase:"waiting"}));
  const calls=()=>f.rpc.mock.calls.map(c=>c[3]?.method);
  expect(calls().filter(m=>m==="companion-state")).toHaveLength(3);
  watching=false;event("mintbot:tasks-changed");await new Promise(r=>setTimeout(r,200));
  expect(calls().filter(m=>m==="companion-state")).toHaveLength(3);
  expect(calls()).not.toContain("save-profile");
});

it("only sends appearance updates to a connected host advertising appearance sync, without requiring manager rights",async()=>{
  seed(true);const appearance: {style?: string} = {};
  f.rpc.mockImplementation(async (_url,route,_credential,req)=>{
    if(route==="/status")return {...status,appearanceStyle:appearance.style,access:{manage:false,projects:true}};
    if(route==="/chat"&&req.method==="save-appearance")return req.args[0].style;
    return {};
  });
  const controller=startController();
  await vi.waitFor(()=>expect(controller.status().connection.state).toBe("connected"));
  await expect(call("save-appearance",{style:"energy"})).rejects.toThrow("不支持此设备同步修改形象");
  appearance.style="teacher";await controller.verify();
  expect(controller.appearanceStyle?.()).toBe("teacher");
  await expect(call("save-appearance",{style:"energy"})).resolves.toBe("energy");
  await callDeviceSettings({action:"set-paused",paused:true});
  await expect(call("save-appearance",{style:"energy"})).rejects.toThrow("未连接");
});

it("refreshes the desktop pet's host appearance through the settings event, not a local preference write",async()=>{
  seed(true);
  let style="maid";
  const changed=vi.fn();
  f.rpc.mockImplementation(async (_url,route,_credential,req)=>{
    if(route==="/status")return {...status,appearanceStyle:style};
    if(route==="/chat"&&req.method==="save-appearance"){
      style=req.args[0].style;
      return style;
    }
    return {};
  });
  const ctl=registerMiBoDesktop({getDataDir:()=>home} as never,{} as never,{} as never,renderer,"fixture",undefined,undefined,changed);
  await vi.waitFor(()=>expect(f.watch).toHaveBeenCalled());
  expect(ctl.appearanceStyle?.()).toBe("maid");
  changed.mockClear();
  const [,event]=f.watch.mock.calls[0]!;
  expect(await call("save-appearance",{style:"teacher"})).toBe("teacher");
  // The rendered companion still uses the last observed host appearance until status is refreshed.
  expect(ctl.appearanceStyle?.()).toBe("maid");
  event("mintbot:settings-changed");
  await vi.waitFor(()=>expect(ctl.appearanceStyle?.()).toBe("teacher"));
  expect(changed).toHaveBeenCalledOnce();
});

it("on an older host a manager can save only the chosen style via the existing profile RPC",async()=>{
  seed(true);let style="maid";
  f.rpc.mockImplementation(async (_url,route,_credential,req)=>{
    if(route==="/status")return {...status,access:{manage:true,projects:true}};
    if(route==="/chat"&&req.method==="save-profile")style=req.args[0].preferences.style;
    return {style};
  });
  const ctl=startController();await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  await call("profile");expect(ctl.appearanceStyle?.()).toBe("maid");
  await expect(call("save-appearance",{style:"teacher",model:null})).rejects.toThrow();
  await expect(call("save-appearance",{style:"teacher"})).resolves.toBe("teacher");
  expect(ctl.appearanceStyle?.()).toBe("teacher");
  expect(f.rpc.mock.calls.filter(row=>row[3]?.method==="save-profile").map(row=>row[3].args)).toEqual([[{preferences:{style:"teacher"}}]]);
});

it("sends only the live local ticket for a paired non-manager without unlocking paid touches",async()=>{
  seed(true);
  const ticket={id:"223e4567-e89b-42d3-a456-426614174005",persona:"free" as const};
  f.rpc.mockImplementation(async(_url,route,_credential,req)=>{
    if(route==="/status")return {...status,petProtocol:2,petEmotions:true,petProps:true,appearanceStyle:"maid",access:{manage:false,projects:true}};
    if(req?.method==="send")return "accepted";
    return {};
  });
  const companion={enabled:()=>true,clear:vi.fn(),receive:vi.fn(),petTicket:vi.fn<()=>typeof ticket|undefined>().mockReturnValueOnce(ticket)};
  const store={getDataDir:()=>home} as Parameters<typeof registerMiBoDesktop>[0];
  const ctl=registerMiBoDesktop(store,{} as never,{} as never,renderer,"fixture-preload",undefined,undefined,undefined,companion);
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  for(const suffix of ["7","8"])await call("send",{text:"挥挥手",requestId:"223e4567-e89b-42d3-a456-42661417400"+suffix,petTicket:{id:"forged"}});
  expect(f.rpc.mock.calls.filter(row=>row[3]?.method==="send").map(row=>row[3].args[0].petTicket))
    .toStrictEqual([{...ticket,protocol:2,emotions:true,props:true},undefined]);
  await expect(ctl.directPet!({part:"head",persona:"free",locale:"zh"})).resolves.toBeNull();
  await call("configure",turnOff);
});

it.each([[undefined,false,false],[2,false,false],[2,true,false],[2,true,true]] as const)("negotiates pet protocol %s (emotions %s, props %s) on the trusted desktop rather than accepting workspace tickets",async (petProtocol,petEmotions,petProps)=>{
  seed(true);
  const ticket={id:"223e4567-e89b-42d3-a456-426614174005",persona:"free" as const};
  const touch={part:"head" as const,persona:"free" as const,locale:"zh" as const};
  f.rpc.mockImplementation(async(_url,route,_credential,req)=>{
    if(route==="/status")return {...status,petProtocol,petEmotions,petProps,appearanceStyle:"maid",access:{manage:true,projects:true}};
    if(req?.method==="send")return "accepted";
    return {};
  });
  const companion={enabled:()=>true,clear:vi.fn(),receive:vi.fn(),petTicket:()=>ticket};
  const store={getDataDir:()=>home} as Parameters<typeof registerMiBoDesktop>[0];
  const ctl=registerMiBoDesktop(store,{} as never,{} as never,renderer,"fixture-preload",undefined,undefined,undefined,companion);
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  await call("send",{text:"挥挥手",requestId:"223e4567-e89b-42d3-a456-426614174007",petTicket:{id:"forged",protocol:2},voicePetTicket:{callId:instanceId,ticket}});
  await ctl.directPet!(touch);
  await expect(call("pet-packs",{kind:"list"},installedHost.instanceId)).rejects.toThrow("实例不符");
  await call("pet-packs",{kind:"list"},instanceId);
  expect(f.rpc.mock.calls.filter(row=>row[3]?.method==="pet-packs").map(row=>row[3].args)).toEqual([[{kind:"list"}]]);
  const args=(name:string)=>f.rpc.mock.calls.find(row=>row[3]?.method===name)?.[3].args[0];
  expect(args("send")).not.toHaveProperty("voicePetTicket");
  expect(args("send").petTicket).toStrictEqual(petProtocol?{...ticket,protocol:2,...(petEmotions?{emotions:true}:{}),...(petProps?{props:true}:{})}:ticket);
  expect(args("pet-direct")).toStrictEqual(petProtocol?{...touch,protocol:2,...(petEmotions?{emotions:true}:{})}:touch);
  await call("configure",turnOff);
});

it.each([true,false])("scopes private address reads to the connected management device (%s)",async manage=>{
  seed(true);
  f.rpc.mockImplementation(async (_url,route,_credential,req)=>{
    if(route==="/status")return {...status,access:{manage,projects:true}};
    if(route==="/chat"&&req.method==="persona-settings")return {settings:{privateName:"local-only"}};
    return {};
  });
  const ctl=startController();
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  await expect(call("persona-settings",installedHost.instanceId)).rejects.toThrow("管理设备");
  if(manage)await expect(call("persona-settings",instanceId)).resolves.toEqual({settings:{privateName:"local-only"}});
  else await expect(call("persona-settings",instanceId)).rejects.toThrow("管理设备");
  expect(f.rpc.mock.calls.filter(row=>row[3]?.method==="persona-settings").map(row=>row[3].args)).toEqual(manage?[[]]:[]);
});

it.each([true,false])("sends a personalization reset only to the explicitly selected management host (%s)",async manage=>{
  seed(true);
  let result:unknown={reset:true};
  f.rpc.mockImplementation(async(_url,route,_credential,request)=>{
    if(route==="/status")return {...status,access:{manage,projects:true}};
    if(route==="/chat"&&request.method==="reset-personalization")return result;
    return {};
  });
  const ctl=startController();
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  await expect(call("reset-personalization",installedHost.instanceId)).rejects.toThrow("实例不符");
  await expect(call("reset-personalization")).rejects.toThrow();
  if(manage){
    await expect(call("reset-personalization",instanceId)).resolves.toEqual({reset:true});
    result={reset:false};
    await expect(call("reset-personalization",instanceId)).rejects.toThrow();
  }else await expect(call("reset-personalization",instanceId)).rejects.toThrow("管理设备");
  expect(f.rpc.mock.calls.filter(row=>row[3]?.method==="reset-personalization").map(row=>row[3].args)).toEqual(manage?[[],[]]:[]);
});

it.each([true,false])("uses only the connected manager's existing memory-maintenance capability and checks the receipt (%s)",async manage=>{
  seed(true);
  let active=false,memory=true;
  const capabilities=()=>[
    {id:"memory",configured:memory,enabled:memory},
    {id:"memory-maintenance",configured:active,enabled:active&&memory,dailyRequests:1},
    {id:"automatic-discovery",configured:false,enabled:false},
  ];
  f.rpc.mockImplementation(async(_url,route,_credential,request)=>{
    if(route==="/status")return {...status,access:{manage,projects:true},capabilities:capabilities()};
    if(route==="/config"){
      if(request.capabilities){
        active=request.capabilities["memory-maintenance"]??active;
        memory=request.capabilities.memory??memory;
      }
      return {capabilities:capabilities(),maintenance:{calls:1,pending:5,failed:false}};
    }
    return {};
  });
  const ctl=startController();
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  const change=(enabled?:boolean|{memory:boolean}|{portrait:boolean})=>call("background-personalization",{instanceId,enabled});
  await expect(call("background-personalization",{instanceId:installedHost.instanceId,enabled:true})).rejects.toThrow();
  await expect(call("background-personalization",{instanceId,enabled:true,capabilities:{web:true}})).rejects.toThrow();
  if(!manage){
    await expect(change({memory:false})).rejects.toThrow("管理设备");
    await expect(change({portrait:true})).rejects.toThrow();
    await expect(change(true)).rejects.toThrow("管理设备");
    expect(f.rpc.mock.calls.some(row=>row[1]==="/config")).toBe(false);
    return;
  }
  await expect(change()).resolves.toMatchObject({configured:false,memoryEnabled:true,dailyRequests:1,usage:{calls:1,pending:5,failed:false}});
  await expect(change(true)).resolves.toMatchObject({configured:true,enabled:true});
  await expect(change(false)).resolves.toMatchObject({configured:false,enabled:false});
  await expect(change({portrait:true})).rejects.toThrow();
  await expect(change({memory:false})).resolves.toMatchObject({memoryEnabled:false,configured:false});
  await expect(change({memory:true})).resolves.toMatchObject({memoryEnabled:true,configured:false});
  await expect(call("background-personalization",{instanceId,enabled:{memory:false,web:true}})).rejects.toThrow();
  expect(f.rpc.mock.calls.filter(row=>row[1]==="/config").map(row=>row[3])).toEqual([
    {},{capabilities:{"memory-maintenance":true}},{capabilities:{"memory-maintenance":false}},
    {capabilities:{memory:false}},{capabilities:{memory:true}},
  ]);
});

it("ties the real computer-access prompt to its requesting window and leaves grants disabled after navigation", async () => {
  const {confirmInWorkspace,answerWorkspaceConfirmation} = await vi.importActual<typeof import("./workspace-confirmation")>("./workspace-confirmation");
  const {workspaceConfirmationChannels: channels} = await import("../../shared/workspace-confirmation");
  const bridge = (owner: unknown, opts: unknown) => confirmInWorkspace(owner as BrowserWindow,opts as Parameters<typeof confirmInWorkspace>[1]);
  seed(true);
  f.rpc.mockRejectedValue(new Error("Offline"));
  startController();
  const owner = BrowserWindow.getFocusedWindow()!;
  const other = new BrowserWindow();
  const binding = { action:"manage-device", instanceId, deviceId:target.deviceId, enabled:true };
  const event = (win: BrowserWindow) => ({sender:win.webContents,senderFrame:win.webContents.mainFrame}) as Electron.IpcMainInvokeEvent;
  const next = () => {
    f.grantDialog.mockImplementationOnce(bridge);
    const done = callDeviceSettings(binding);
    const requests=vi.mocked(owner.webContents.send).mock.calls.filter(([channel])=>channel===channels.request);
    return {done, id: (requests.at(-1)?.[1] as {id:string}).id};
  };
  const cancelled=next();
  expect(answerWorkspaceConfirmation(event(other),{id:cancelled.id,accepted:true})).toBe(false);
  owner.webContents.emit("did-start-navigation");
  await expect(cancelled.done).resolves.toMatchObject({status:"declined"});
  expect(answerWorkspaceConfirmation(event(owner),{id:cancelled.id,accepted:true})).toBe(false);
  await expect(callDeviceSettings({action:"connection"})).resolves.toMatchObject({localProjects:{commandsEnabled:false}});
  const approved=next();
  expect(answerWorkspaceConfirmation(event(owner),{id:approved.id,accepted:true})).toBe(true);
  await expect(approved.done).resolves.toMatchObject({status:"done"});
  await expect(callDeviceSettings({action:"connection"})).resolves.toMatchObject({localProjects:{commandsEnabled:true,enabled:false}});
});

it("rejects persona drafts for a different host before forwarding them",async()=>{
  seed(true);
  f.rpc.mockImplementation(async (_url,route)=>route==="/status"?status:{});
  const ctl=startController();
  await vi.waitFor(()=>expect(ctl.status().connection.state).toBe("connected"));
  for(const method of ["save-persona-settings","preview-persona","save-role-settings"]){
    await expect(call(method,{draft:"private"},installedHost.instanceId)).rejects.toThrow("实例不符");
    expect(f.rpc.mock.calls.some(row=>row[3]?.method===method)).toBe(false);
    await call(method,{draft:"private"},instanceId);
    expect(f.rpc.mock.calls.find(row=>row[3]?.method===method)?.[3].args).toEqual([{draft:"private"}]);
  }
});
