import release from "../../../resources/mibo/release.json";
import type {MiBoDeviceSettingsResult} from "../../shared/mibo-runtime";
import { registerMiBoWorkspace } from "./mibo-workspace";
import { EventEmitter } from "node:events";
import { BrowserWindow } from "electron";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteAccess } from "./mibo-remote/controller";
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
  recovery:vi.fn(),
  witnessGuard:vi.fn(),
  closeRecovery:vi.fn(),
  createDevice: vi.fn(),
  closeDevice: vi.fn(),
  deploy: vi.fn(),
  testSsh:vi.fn(),
  uploadBundle: vi.fn(),
  installedVersion: vi.fn(),
  invite: vi.fn(),
  exchangeInvitation: vi.fn(),
  providerOptions: vi.fn(),
  spawn: vi.fn(),
  localEntry: false,
  systemOnline:true,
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
  resolveMiBoLanHost: (saved: string) => saved.startsWith("192.168.1.") ? "192.168.1.20" : undefined,
  miBoLanTls: async () => ({ cert: "fixture.crt", key: "fixture.key", certificate: "fixture cert" }),
}));

vi.mock("./workspace-confirmation", () => ({ confirmInWorkspace: f.grantDialog }));
vi.mock("./mibo-desktop-bundle", async original=>({
  ...await original<typeof import("./mibo-desktop-bundle")>(),uploadDesktopMiBoBundle:f.uploadBundle,
}));
vi.mock("./mibo-file-wire",()=>({downloadMiBoFile:f.download}));
vi.mock("./chat-asset-stream",()=>({leaseAsset:f.lease,releaseAsset:vi.fn()}));
vi.mock("electron", () => ({
  app: { once: (event:string, handler:()=>void) => { if(event==="before-quit") f.quitHooks.add(handler); }, getVersion: () => "1.8.0", isPackaged: false },
  dialog: { showSaveDialog:f.saveDialog },
  net:{isOnline:()=>f.systemOnline},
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

vi.mock("./mibo-desktop-recovery",()=>({watchDesktopMiBoRecovery:f.recovery,witnessDesktopMiBoGuard:f.witnessGuard}));
vi.mock("./mibo-link", async original => ({
  ...await original<typeof import("./mibo-link")>(),
  rpcRequest: f.rpc,
  watchMiBoEvents: f.watch,
  connectMiBoInvitation: async (input: {url: string; invite: string; certificate?: string;instanceId?:string}) => {
    const next=await f.exchangeInvitation(input.url,input.invite,input.certificate);
    if(input.instanceId&&next.instanceId!==input.instanceId)throw new Error("配对回执与预期的 MiBo 实例不符。");
    return next;
  },
  miboError: (error: unknown) => String(error),
}));

vi.mock("./mibo-ssh", async original => ({
  ...await original<typeof import("./mibo-ssh")>(), currentLinuxMiBoVersion: f.installedVersion, deployMiBoBySsh: f.deploy, inviteMiBoBySsh: f.invite,testMiBoSsh:f.testSsh,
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

function startController(projects = {list:()=>[]} as unknown as Parameters<typeof registerMiBoDesktop>[1],bundleDirectory?:string) {
  const store = {getDataDir:() => home} as Parameters<typeof registerMiBoDesktop>[0];
  return registerMiBoDesktop(store,projects,
    {} as Parameters<typeof registerMiBoDesktop>[2],renderer,"fixture-preload",undefined,bundleDirectory?{bundleDirectory}:undefined);
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(),"em-mibo-disable-"));
  f.handlers.clear();
  f.rpc.mockReset();
  f.download.mockReset();f.saveDialog.mockReset();f.lease.mockClear();
  f.watch.mockReset().mockReturnValue(f.stopWatching);
  f.recovery.mockReset().mockReturnValue(f.closeRecovery);
  f.closeRecovery.mockClear();
  f.createDevice.mockReset().mockReturnValue({close:f.closeDevice,online:() => true});
  f.deploy.mockReset();
  f.testSsh.mockReset().mockResolvedValue({tested:true,platform:"linux"});
  f.uploadBundle.mockReset();
  f.installedVersion.mockReset().mockResolvedValue("1.8.0");
  f.invite.mockReset();
  f.exchangeInvitation.mockReset();
  f.providerOptions.mockReset().mockReturnValue({ providers:[], defaultProvider:null });
  f.spawn.mockReset();
  f.localEntry = false;
  f.systemOnline=true;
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

async function setupFixture(choose?: () => Promise<"copy_provider">,ssh=true) {
  seed(true);
  f.rpc.mockImplementation(async (url, route) => route === "/status"
    ? { ...status, instanceId: url === installedHost.url ? installedHost.instanceId : instanceId } : {});
  const controller = startController();
  await vi.waitFor(() => expect(controller.status().connection.instanceId).toBe(instanceId));
  if(ssh)await callDeviceSettings({action:"ssh-config",request:{action:"enable",enabled:true}});
  return { controller, run: await setupRunner(choose) };
}

it("uses the legacy target as the first saved host, pairs without SSH, and switches without revoking either pairing",async()=>{
  const {controller,run}=await setupFixture(undefined,false);
  const view=await callDeviceSettings({action:"connection"}) as MiBoDeviceSettingsResult;
  if(!("connection" in view))throw Error("Connection settings did not return a connection view");
  const {connection:initial,savedHosts}=view;
  expect(initial.instanceId).toBe(instanceId);
  expect(savedHosts).toEqual([{instanceId,address:target.url,sshId:undefined}]);
  f.exchangeInvitation.mockResolvedValueOnce(installedHost);
  await run({action:"connect",url:installedHost.url,invite:"paired-from-existing"});
  expect(settings().target.instanceId).toBe(installedHost.instanceId);
  await expect(callDeviceSettings({action:"select-host",instanceId})).resolves.toEqual({status:"done"});
  expect(settings().target.instanceId).toBe(instanceId);
  expect(controller.savedHosts().map(row=>row.instanceId)).toEqual([instanceId,installedHost.instanceId]);
  expect(f.exchangeInvitation).toHaveBeenCalledTimes(1);
  expect(f.rpc.mock.calls.some(([,route])=>route==="/revoke")).toBe(false);
  expect(f.deploy).not.toHaveBeenCalled();
  f.rpc.mockImplementation(async(url,route)=>{if(url===installedHost.url)throw new Error("Remote unreachable");return route==="/status"?status:{};});
  await expect(callDeviceSettings({action:"select-host",instanceId:installedHost.instanceId})).rejects.toThrow("Remote unreachable");
  expect(settings().target.instanceId).toBe(instanceId);
  expect(controller.status().connection.instanceId).toBe(instanceId);
  f.rpc.mockResolvedValue(status); // reachable saved endpoint, now answering as another instance
  await expect(callDeviceSettings({action:"select-host",instanceId:installedHost.instanceId})).rejects.toThrow("实例或协议版本不匹配");
  expect(settings().target.instanceId).toBe(instanceId);
});

it("checks the requested instance for a Mint invitation and retains the previous connection on mismatch",async()=>{
  const {controller,run}=await setupFixture(undefined,false);
  f.exchangeInvitation.mockResolvedValueOnce(installedHost);
  await expect(run({action:"connect",url:installedHost.url,invite:"invitation",instanceId})).rejects.toThrow("预期的 MiBo 实例不符");
  expect(controller.status().connection.instanceId).toBe(instanceId);
});

it("keeps SSH disabled by default and uses the same scoped connection through the Settings and Mint actions",async()=>{
  const {controller,run}=await setupFixture(undefined,false);
  await expect(callDeviceSettings({action:"ssh-config",request:{action:"list"}})).resolves.toEqual({ssh:{enabled:false,profiles:[]}});
  await expect(run({action:"ssh",server})).rejects.toThrow("启用 SSH");
  await expect(run({action:"ssh_config",sshRequest:{action:"enable",enabled:true}})).rejects.toThrow("设置中更改 SSH");
  await callDeviceSettings({action:"ssh-config",request:{action:"enable",enabled:true}});
  const {platform:_hint,...address}=server;
  const {server:profile}=await run({action:"ssh_config",sshRequest:{action:"save",server:{...address,label:"Existing profile"}}});
  await expect(callDeviceSettings({action:"ssh-config",request:{action:"test",id:profile.id}})).resolves.toEqual({ssh:{tested:true,platform:"linux"}});
  expect(f.testSsh).toHaveBeenCalledExactlyOnceWith(address);
  f.deploy.mockResolvedValue({platform:"linux",lingering:true});
  f.invite.mockResolvedValue("setup-invite");f.exchangeInvitation.mockResolvedValueOnce(installedHost);
  const first=await run({action:"ssh",sshId:profile.id,sshOptions:{url:installedHost.url,connectAfterInstall:true}});
  await vi.waitFor(async()=>expect(await run({action:"verify",setupId:first.deployment.id})).toMatchObject({deployment:{sshId:profile.id,state:"connected"}}));
  expect(controller.savedHosts().find(row=>row.instanceId===installedHost.instanceId)?.sshId).toBe(profile.id);
  await callDeviceSettings({action:"ssh-config",request:{action:"save",id:profile.id,server:{...server,label:"Changed SSH",host:"other-server"}}});
  expect(controller.status().connection.instanceId).toBe(installedHost.instanceId);
  const archived=JSON.parse(readFileSync(path.join(home,"mibo-deployments.json"),"utf8"));
  expect(archived).toContainEqual(expect.objectContaining({id:first.deployment.id,server}));
  expect(f.deploy).toHaveBeenCalledTimes(1);
  const next=await run({action:"ssh",sshId:profile.id,sshOptions:{connectAfterInstall:false}});
  await vi.waitFor(async()=>expect(await run({action:"verify",setupId:next.deployment.id})).toMatchObject({deployment:{state:"installed"}}));
  expect((await run({action:"verify",setupId:first.deployment.id})).deployment.instanceId).toBe(installedHost.instanceId);
  await callDeviceSettings({action:"select-host",instanceId});
  expect(controller.status().connection.instanceId).toBe(instanceId);
  await expect(run({action:"connect",setupId:first.deployment.id})).resolves.toMatchObject({connection:{instanceId:installedHost.instanceId}});
  expect(f.invite).toHaveBeenCalledTimes(1);
  expect(f.exchangeInvitation).toHaveBeenCalledTimes(1);
  await callDeviceSettings({action:"ssh-config",request:{action:"enable",enabled:false}});
  expect(controller.status().connection.instanceId).toBe(installedHost.instanceId);
});

it("keeps the running embedded host and its LAN configuration when switching away and back",async()=>{
  const {controller}=await setupFixture(undefined,false);
  f.localEntry=true;
  f.grantDialog.mockClear();
  const embedded={...installedHost,url:"http://127.0.0.1:47779"};
  // Model an existing LAN preference from this desktop's previous local selection.
  writeFileSync(path.join(home,"mibo-desktop-hosts.json"),JSON.stringify({local:{mode:"local",lan:{host:"192.168.1.20",port:47779}},remotes:[]}));
  f.rpc.mockImplementation(async(_url,route)=>route==="/status"?{...status,instanceId:_url===target.url?target.instanceId:embedded.instanceId}:{});
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null as number|null,signalCode:null});
  child.stdin.once("finish",()=>{child.exitCode=0;child.emit("close",0);});
  f.spawn.mockImplementation(()=>{queueMicrotask(()=>child.stdout.write(JSON.stringify({...embedded,miboReady:true})+"\n"));return child;});
  await callDeviceSettings({action:"select-host",instanceId:null});
  expect(controller.status().connection).toMatchObject({mode:"local",instanceId:embedded.instanceId});
  expect(settings().target.lan).toEqual({host:"192.168.1.20",port:47779});
  await expect(callDeviceSettings({action:"select-host",instanceId})).resolves.toEqual({status:"done"});
  expect(child.stdin.writableEnded).toBe(false);
  expect(controller.status().connection.instanceId).toBe(instanceId);
  await callDeviceSettings({action:"select-host",instanceId:null});
  expect(controller.status().connection.instanceId).toBe(embedded.instanceId);
  expect(settings().target.lan).toEqual({host:"192.168.1.20",port:47779});
  expect(f.spawn).toHaveBeenCalledTimes(1);
  expect(f.grantDialog).not.toHaveBeenCalled();
  expect(f.rpc.mock.calls.some(([,route])=>route==="/revoke")).toBe(false);
});

it.each([
  ["192.168.1.12", "192.168.1.20"],
  ["192.168.8.12", "127.0.0.1"],
])("starts a local host after losing saved address %s", async (saved, current) => {
  writeFileSync(file(), JSON.stringify({enabled:true, target:{mode:"local", lan:{host:saved,port:47779}}}));
  f.localEntry = true;
  f.rpc.mockResolvedValue(status);
  f.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), exitCode:null as number | null, signalCode:null });
    child.stdin.once("finish", () => { child.exitCode = 0; child.emit("close", 0); });
    const url = (args.includes("--cert") ? "https://" : "http://") + current + ":47779";
    queueMicrotask(() => child.stdout.write(JSON.stringify({ ...target, miboReady:true, url }) + "\n"));
    return child;
  });
  const controller = startController();
  await vi.waitFor(() => expect(controller.status().connection.state).toBe("connected"));
  const args = f.spawn.mock.calls[0][1];
  expect(args[args.indexOf("--host")+1]).toBe(current);
  expect(args[args.indexOf("--port")+1]).toBe(current === "127.0.0.1" ? "0" : "47779");
  expect(settings().target.lan).toEqual({host:current === "127.0.0.1" ? saved : current, port:47779});
  await expect(controller.launchLocal({host:saved,port:47779})).rejects.toThrow("请选择");
});

it.each([true, false])("uses one local host when sharing is enabled (explicit provider import: %s)", async reuseProvider => {
  writeFileSync(file(), JSON.stringify({ enabled: true }));
  f.localEntry = true;
  f.providerOptions.mockReturnValue({ providers: [{ id:"fixture-provider", name:"Fixture", model:"default-model" }], defaultProvider:"fixture-provider" });
  f.spawn.mockImplementation((_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), exitCode:null as number | null, signalCode:null });
    child.stdin.once("finish", () => { child.exitCode = 0; child.emit("close", 0); });
    const url = args.includes("--cert") ? "https://192.168.1.20:47780" : "http://127.0.0.1:47779";
    queueMicrotask(() => child.stdout.write(JSON.stringify({ ...target, miboReady:true, url }) + "\n"));
    return child;
  });
  let configured = false;
  f.rpc.mockImplementation(async (url, route, _credential, request) => {
    if (route === "/status") return { ...status, access:{manage:true,projects:true}, state:"needs-model", providerConfigured:configured, model:null,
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
    await run(reuseProvider ? { action:"local", reuseProvider:true } : { action:"local" });
    const expected = "needs-model";
    expect(configured).toBe(reuseProvider);
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected}, service:{hostRuntime:{listenScope:"loopback"}} });
    await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ canInvite:false, lan:{addresses:["192.168.1.20"]} });
    if(process.platform==="darwin" && reuseProvider){
      const enable=vi.spyOn(RemoteAccess.prototype,"set").mockResolvedValue();
      try{
        await expect(callDeviceSettings({action:"set-remote-access",instanceId,enabled:true,host:"192.168.1.99"})).rejects.toThrow();
        expect(enable).not.toHaveBeenCalled();
        await callDeviceSettings({action:"set-remote-access",instanceId,enabled:true});
        expect(enable).toHaveBeenCalledExactlyOnceWith(instanceId,true);
      }finally{enable.mockRestore();}
    }else await expect(callDeviceSettings({ action:"set-lan", host:"192.168.1.20" })).resolves.toEqual({ status:"done" });
    await expect(callDeviceSettings({ action:"connection" })).resolves.toMatchObject({ canInvite:true, lan:{host:"192.168.1.20"} });
    await run({ action:"local" });
    expect(await controller.verify()).toMatchObject({ connection:{instanceId, state:expected}, service:{hostRuntime:{hosting:"easymint",listenScope:"network"}} });
    expect(settings().target).toMatchObject({ mode:"local", lan:{ host:"192.168.1.20", port:47780 } });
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

it("reports private cold-start stages through the local start button without treating them as a business connection",async()=>{
  writeFileSync(file(), JSON.stringify({enabled:true}));
  f.localEntry=true;f.rpc.mockResolvedValue(status);
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    exitCode:null as number|null,signalCode:null,connected:true,disconnect:vi.fn()});
  child.stdin.once("finish",()=>{child.exitCode=0;child.emit("close",0);});
  f.spawn.mockReturnValue(child);startController();
  const start=callDeviceSettings({action:"select-host",instanceId:null});
  try{
    await vi.waitFor(()=>expect(f.spawn).toHaveBeenCalledOnce());
    expect(f.spawn.mock.calls[0][2].stdio).toEqual(["pipe","pipe","pipe","ipc"]);
    const event=(state:string)=>({type:"mibo-boot/status",state});
    child.stdout.write(JSON.stringify(event("failed"))+"\n");
    child.emit("message",{...event("failed"),url:"not a field in this protocol"});
    expect(await call("availability")).toMatchObject({link:{state:"unconfigured",recovery:"starting"}});
    for(const stage of ["guard-starting","worker-starting","recovering"]){
      child.emit("message",event(stage));
      expect(await call("availability")).toMatchObject({link:{state:"unconfigured",recovery:stage}});
      expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"unconfigured",recovery:stage}});
    }
    expect(f.rpc).not.toHaveBeenCalled();expect(f.recovery).not.toHaveBeenCalled();
    child.stdout.write(JSON.stringify({...target,url:"http://127.0.0.1:47779",miboReady:true})+"\n");
    await start;
    expect(child.listenerCount("message")).toBe(0);expect(child.disconnect).toHaveBeenCalledOnce();
    child.emit("message",event("failed"));
    const result=await call("availability") as {link:{state:string;recovery?:string}};
    expect(result.link.state).toBe("connected");expect(result.link.recovery).toBeUndefined();
  }finally{await call("configure", turnOff);}
});

it("detaches an unfinished local boot immediately when disabled and can stop on exit without a close event",async()=>{
  writeFileSync(file(), JSON.stringify({enabled:true}));
  f.localEntry=true;
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    exitCode:null as number|null,signalCode:null,connected:true,disconnect:vi.fn()});
  child.stdin.once("finish",()=>{child.exitCode=0;child.emit("exit",0);});
  f.spawn.mockReturnValue(child);startController();
  const launched=expect(callDeviceSettings({action:"select-host",instanceId:null})).rejects.toThrow();
  await vi.waitFor(()=>expect(f.spawn).toHaveBeenCalledOnce());
  child.emit("message",{type:"mibo-boot/status",state:"worker-starting"});
  await call("configure",turnOff);await launched;
  expect(child.listenerCount("message")).toBe(0);
  child.emit("message",{type:"mibo-boot/status",state:"recovering"});
  expect((await call("availability") as {link:{recovery?:string}}).link.recovery).toBeUndefined();
  expect(f.rpc).not.toHaveBeenCalled();
});

it("retains a failed cold start without publishing a connected host; turning off clears the failure",async()=>{
  writeFileSync(file(),JSON.stringify({enabled:true}));
  f.localEntry=true;
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    exitCode:null as number|null,signalCode:null,connected:true,disconnect:vi.fn()});
  f.spawn.mockReturnValue(child);startController();
  const result=expect(callDeviceSettings({action:"select-host",instanceId:null})).rejects.toThrow();
  await vi.waitFor(()=>expect(f.spawn).toHaveBeenCalledOnce());
  child.emit("message",{type:"mibo-boot/status",state:"failed"});child.exitCode=1;child.emit("exit",1);
  await result;
  expect(await call("availability")).toMatchObject({link:{state:"unconfigured",recovery:"failed"}});
  expect(child.listenerCount("message")).toBe(0);
  expect(f.rpc).not.toHaveBeenCalled();
  await call("configure",turnOff);
  child.emit("message",{type:"mibo-boot/status",state:"recovering"});
  expect((await call("availability") as {link:{recovery?:string}}).link.recovery).toBeUndefined();
});

it("does not cut off an embedded supervisor's rollback startup or orderly shutdown at the old shorter limits",async()=>{
  vi.useFakeTimers();
  const ctlFile=file();writeFileSync(ctlFile,JSON.stringify({enabled:true}));
  f.localEntry=true;f.rpc.mockResolvedValue(status);
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null as number|null,signalCode:null,kill:vi.fn()});
  f.spawn.mockReturnValue(child);
  const controller=startController();
  try{
    const launched=controller.launchLocal();
    await vi.advanceTimersByTimeAsync(0);
    const result=expect(launched).resolves.toBe(instanceId);
    await vi.advanceTimersByTimeAsync(50_000);
    child.stdout.write(JSON.stringify({...target,url:"http://127.0.0.1:47779",miboReady:true})+"\n");
    await result;
    const stopping=call("configure",turnOff);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(child.kill).not.toHaveBeenCalled();
    child.exitCode=0;child.emit("close",0);await stopping;
  }finally{child.exitCode=0;child.emit("close",0);vi.useRealTimers();}
});

it.each(["host startup", "status request"])("finishes a LAN change paused during %s", async phase => {
  writeFileSync(file(), JSON.stringify({ enabled: true }));
  f.localEntry = true;
  const lanUrl = "https://192.168.1.20:47780";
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
    const url = args.includes("--cert") ? "https://192.168.1.20:47780" : "http://127.0.0.1:47779";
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
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed" } });
  const change = { action:"capabilities", capabilities:{ schedule:false } };
  await expect(run({ ...change, setupId:deployment.id })).rejects.toThrow("尚未与当前 EM 配对");
  expect(f.rpc.mock.calls.some(([, route]) => route === "/config")).toBe(false);
  await run(change);
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/config",target.credential,{ capabilities:{ schedule:false } },undefined);
  await run({ ...change, instanceId });
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/config",target.credential,{ capabilities:{ schedule:false } },undefined);

  f.invite.mockResolvedValue("fresh-invite");
  f.exchangeInvitation.mockResolvedValue(installedHost);
  await run({ action:"connect", setupId:deployment.id, url:installedHost.url });
  await run(change);
  expect(f.rpc).toHaveBeenCalledWith(installedHost.url,"/config",installedHost.credential,{ capabilities:{ schedule:false } },undefined);
});

it("follows the current desktop connection after switching away from the SSH installation",async()=>{
  const {run}=await setupFixture();
  f.deploy.mockResolvedValue({platform:"linux",lingering:true});
  f.invite.mockResolvedValue("install-invite");
  f.exchangeInvitation.mockResolvedValueOnce(installedHost).mockResolvedValueOnce(target);
  const {deployment}=await run({action:"ssh",server:{...server,url:installedHost.url,connectAfterInstall:true}});
  await vi.waitFor(async()=>expect(await run({action:"verify",setupId:deployment.id})).toMatchObject({deployment:{state:"connected"},connection:{instanceId:installedHost.instanceId}}));
  await callDeviceSettings({action:"pair",information:JSON.stringify({url:target.url,invite:"existing-host",instanceId})});
  const lookedUp=await run({action:"verify",setupId:deployment.id});
  expect(lookedUp.deployment.instanceId).toBe(installedHost.instanceId);expect(lookedUp).not.toHaveProperty("connection");
  expect(await run({action:"verify"})).toMatchObject({connection:{instanceId}});expect((await run({action:"status"})).setup).not.toHaveProperty("deployment");
  f.rpc.mockClear();
  await run({action:"usage"});await run({action:"capabilities",capabilities:{schedule:false}});
  expect(f.rpc.mock.calls.some(([url,route])=>url===target.url&&route==="/config")).toBe(true);
  expect(f.rpc.mock.calls.some(([url])=>url===installedHost.url)).toBe(false);
  await expect(run({action:"connect"})).rejects.toThrow("地址和配对邀请");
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
  await callDeviceSettings({action:"ssh-config",request:{action:"enable",enabled:false}});
  expect(await restarted.pairDeployment(deployment.id,{})).toMatchObject({deployment:{state:"installed",error:expect.stringContaining("启用 SSH")}});
  expect(f.invite).toHaveBeenCalledOnce();
  await callDeviceSettings({action:"ssh-config",request:{action:"enable",enabled:true}});
  expect(await restarted.pairDeployment(deployment.id,{})).toMatchObject({
    deployment:{ state:"connected",instanceId:installedHost.instanceId }, connection:{ instanceId:installedHost.instanceId },
  });
  expect(f.exchangeInvitation.mock.calls.map(([, invite]) => invite)).toEqual(["expired-invite","fresh-invite"]);
  expect(f.invite.mock.calls.map(([ssh]) => ssh)).toEqual([server,server]);
  expect(f.deploy).toHaveBeenCalledOnce();
});

it("requires a separate activation after a provider import", async () => {
  const { run } = await setupFixture(async () => "copy_provider");
  const requested = {provider:"fixture-provider",id:"selected-model"};
  f.providerOptions.mockReturnValue({ providers:[{id:"fixture-provider",name:"Fixture",model:"default-model"}], defaultProvider:"fixture-provider" });
  let model: typeof requested | undefined, imported=false;
  f.rpc.mockImplementation(async (_url, route, _key, data) => {
    if (route === "/status") return { ...status, state:model ? "connected" : "needs-model", providerConfigured:imported, model:model ?? null };
    if (route === "/chat" && data.method === "copy-provider") {
      imported=true;
      return {provider:"fixture-provider",copiedApiKey:false};
    }
    if (route === "/config") model = data.model;
    return {};
  });
  expect(await run({ action:"model", model:requested })).toMatchObject({ choice:"copy_provider" });
  expect(model).toBeUndefined();
  await run({action:"model",model:requested});
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/config",target.credential,{model:requested},undefined);
});

it("installs a Windows host without switching this EM when requested", async () => {
  const { controller, run } = await setupFixture();
  f.deploy.mockResolvedValue({platform:"windows",url:installedHost.url,certificate:"fixture cert"});
  const { deployment } = await run({ action:"ssh", server:{ ...server, platform:"windows", url:installedHost.url, connectAfterInstall:false } });
  expect(await controller.verify(deployment.id)).toMatchObject({ deployment:{ state:"installed", address:installedHost.url } });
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
  ["paired Mac",target,"linux","cloud",false],
  ["second Windows desktop",{...target,deviceId:"223e4567-e89b-42d3-a456-426614174099",deviceCredential:"fixture-other-device-credential",credential:"fixture-other-desktop-credential"},"win32","lan",true],
] as const)("lets %s apply a host-authorized release without a deployment receipt",async(_label,client,platform,deploymentMode,manage)=>{
  writeFileSync(file(),JSON.stringify({enabled:true,target:client}));
  const {dir,archive,manifest}=desktopBundle(),{version}=manifest;
  let actual="0.2.1", phase:"idle"|"preparing"|"succeeded"="idle";
  const updateState=()=>({protocol:1,instanceId,current:phase==="succeeded"?version:actual,phase,
    ...(phase==="idle"?{available:version,source:"bundle"}:{target:version})});
  f.rpc.mockImplementation(async(_url,route)=>{
    if(route==="/status")return {...status,access:{manage,projects:false},hostUpdateProtocol:2,hostUpdateProgress:1,
      hostRuntime:{version:"mibo/"+actual,hosting:"standalone",platform,listenScope:"network",deploymentMode}};
    if(route==="/host-update/status")return updateState();
    return {};
  });
  f.uploadBundle.mockImplementation(async()=>{phase="preparing";return updateState();});
  startController(undefined,dir);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{current:actual,available:version,actionable:true}}));
  await expect(callDeviceSettings({action:"update-host",instanceId:installedHost.instanceId,version})).rejects.toThrow("状态已变化");
  await expect(callDeviceSettings({action:"update-host",instanceId,version:"9.9.9"})).rejects.toThrow("状态已变化");
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).resolves.toEqual({status:"accepted"});
  expect(f.rpc).toHaveBeenCalledWith(client.url,"/host-update/status",client.credential,{instanceId,bundle:manifest,progress:true},undefined,30000,client.deviceCredential);
  expect(f.uploadBundle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(client),{archive,manifest},expect.any(AbortSignal),expect.any(Function));
  expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.preparing",actionable:false}});
  phase="succeeded";
  await callDeviceSettings({action:"check-host-update"});
  expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.verifying",actionable:false}});
  actual=version;
  await callDeviceSettings({action:"check-host-update"});
  expect(await call("availability")).toMatchObject({hostUpdate:{current:version,detail:"mibo.update.succeeded",actionable:false}});
  expect(f.deploy).not.toHaveBeenCalled();
  expect(f.installedVersion).not.toHaveBeenCalled();
});

it("opens one guardian only after update/transport interruption, rejects late frames and never resends the package",async()=>{
  seed(true);
  const {dir,manifest:{version}}=desktopBundle();
  const updateId="623e4567-e89b-42d3-a456-426614174000";
  let online=true,running="0.2.1",phase="idle";
  const ledger=()=>({protocol:1,instanceId,current:running,phase,
    ...(phase==="idle"?{available:version,source:"bundle"}:{target:version,updateId,step:"restarting"})});
  f.rpc.mockImplementation(async(_url,route)=>{
    if(!online)throw Error("abnormal disconnect");
    if(route==="/status")return {...status,hostUpdateEvents:{protocol:1},hostUpdateProtocol:2,hostUpdateProgress:1,
      hostRuntime:{version:"mibo/"+running,hosting:"standalone",platform:"linux",listenScope:"network"}};
    if(route==="/host-update/status")return ledger();
    return {};
  });
  f.uploadBundle.mockImplementation(async()=>{
    expect(f.recovery).toHaveBeenCalledTimes(1); // Start observing before the first bytes are uploaded.
    phase="restarting";
    return ledger();
  });
  startController(undefined,dir);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{available:version,actionable:true}}));
  expect(f.recovery).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).resolves.toEqual({status:"accepted"});
  expect(f.recovery).toHaveBeenCalledTimes(1);
  const capture=f.recovery.mock.calls[0];
  online=false;f.watch.mock.calls[0][2](false);
  await vi.waitFor(async()=>expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"offline"}}));
  capture[3]({protocol:1,epoch:instanceId,sequence:0,workerReady:false,guardVersion:"1.0.0",state:ledger()});
  expect(await call("availability")).toMatchObject({link:{recovery:"restarting"},hostUpdate:{detail:"mibo.update.reconnecting",recovery:"restarting",progress:{updateId}}});
  capture[3]({protocol:1,epoch:instanceId,sequence:1,workerReady:false,guardVersion:"1.0.0",state:{...ledger(),phase:"failed",updateId:installedHost.instanceId}});
  expect(await call("availability")).toMatchObject({link:{recovery:"restarting"}});
  capture[3]({protocol:1,epoch:instanceId,sequence:2,workerReady:true,guardVersion:"1.0.0",state:{...ledger(),phase:"succeeded"}});
  expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.reconnecting"}});
  expect(f.uploadBundle).toHaveBeenCalledTimes(1);
  online=true;running=version;phase="succeeded";f.watch.mock.calls[0][2](true);
  await callDeviceSettings({action:"check-host-update"});
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.succeeded",current:version}}));
  expect(f.closeRecovery).toHaveBeenCalledTimes(1);
  expect(f.recovery).toHaveBeenCalledTimes(1);
  await callDeviceSettings({action:"set-paused",paused:true});
  capture[3]({protocol:1,epoch:instanceId,sequence:5,workerReady:false,guardVersion:"1.0.0",state:ledger()});
  const view=await call("availability") as {link:{paused:boolean;recovery?:string};hostUpdate?:unknown};
  expect(view.link.paused).toBe(true);expect(view.link.recovery).toBeUndefined();
});

it("projects live unpack/restart while business stays online, freezes a lost stream and never replaces version proof",async()=>{
  seed(true);
  const {dir,manifest:{version}}=desktopBundle();
  const old="523e4567-e89b-42d3-a456-426614174000",updateId="623e4567-e89b-42d3-a456-426614174000";
  let running="0.2.1", phase="idle", step="receiving";
  const ledger=()=>({protocol:1,instanceId,current:running,phase,
    ...(phase==="idle"?{available:version,source:"bundle",updateId:old}:{target:version,updateId,step})});
  f.rpc.mockImplementation(async(_url,route)=>{
    if(route==="/status")return {...status,hostUpdateEvents:{protocol:1},hostUpdateProtocol:2,hostUpdateProgress:1,
      hostRuntime:{version:"mibo/"+running,hosting:"standalone",platform:"linux",listenScope:"network"}};
    if(route==="/host-update/status")return ledger();
    return {};
  });
  let finish!:()=>void;
  f.uploadBundle.mockImplementation(async()=>{
    await new Promise<void>(resolve=>{finish=resolve;});
    return ledger();
  });
  startController(undefined,dir);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{available:version,actionable:true}}));
  expect(f.recovery).not.toHaveBeenCalled();
  const updating=callDeviceSettings({action:"update-host",instanceId,version});
  await vi.waitFor(()=>expect(f.uploadBundle).toHaveBeenCalledOnce());
  const capture=f.recovery.mock.calls[0];
  const notify=vi.mocked(f.windowSender as unknown as {send:typeof f.rpc}).send;
  let sequence=0;
  const emit=(step:string,phase="preparing",id=updateId)=>capture[3]({
    protocol:1,epoch:instanceId,sequence:++sequence,workerReady:false,guardVersion:"1.0.0",
    state:{protocol:1,instanceId,current:running,target:version,updateId:id,phase,step},
  });
  const pollCount=()=>f.rpc.mock.calls.filter(([,route])=>route==="/host-update/status").length;
  const reads=pollCount();
  emit("installing","preparing",old); // historical same-version operation cannot claim this turn
  expect(await call("availability")).toMatchObject({link:{state:"connected"},hostUpdate:{progress:{step:"sending"}}});
  emit("received");
  expect(await call("availability")).toMatchObject({hostUpdate:{progress:{step:"received",live:true}}});
  emit("unpacking");
  const unpack={hostUpdate:{detail:"mibo.update.preparing",progress:{updateId,step:"unpacking",live:true}}};
  expect(await call("availability")).toMatchObject({link:{state:"connected"},...unpack});
  expect(notify).toHaveBeenCalledWith("mibo:host-update-notice",expect.objectContaining({
    detail:unpack.hostUpdate.detail,progress:expect.objectContaining(unpack.hostUpdate.progress),
  }));
  emit("installing");
  expect(await call("availability")).toMatchObject({hostUpdate:{progress:{step:"installing",live:true}}});
  expect(pollCount()).toBe(reads);

  capture[4](); // last authenticated progress is useful but not moving without a stream
  const frozen=await call("availability");
  expect(frozen).toMatchObject({hostUpdate:{progress:{updateId,step:"installing",live:false}}});
  expect(frozen).not.toMatchObject({hostUpdate:{progress:{live:true}}});

  phase="restarting";step="restarting";
  await callDeviceSettings({action:"check-host-update"});
  emit("installing");
  const newerHttp=await call("availability");
  expect(newerHttp).toMatchObject({hostUpdate:{detail:"mibo.update.restarting",progress:{updateId,step:"restarting"}}});
  expect(newerHttp).not.toMatchObject({hostUpdate:{progress:{live:true}}});
  emit("restarting","restarting");
  expect(await call("availability")).toMatchObject({hostUpdate:{progress:{step:"restarting",live:true}}});

  emit("restarting","succeeded");
  expect(await call("availability")).not.toMatchObject({hostUpdate:{detail:"mibo.update.succeeded"}});
  expect(await call("availability")).not.toMatchObject({hostUpdate:{progress:{live:true}}});
  phase="succeeded";running=version;finish();
  await expect(updating).resolves.toEqual({status:"accepted"});
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.succeeded",current:version}}));
  expect(f.uploadBundle).toHaveBeenCalledOnce();
});

it("marks only a real remote network outage and falls back for a legacy or LAN host without an advertised guard",async()=>{
  seed(true);
  let reachable=true;
  f.rpc.mockImplementation(async (_url,route)=>{
    if(!reachable)throw Error("abnormal disconnect");
    if(route==="/status")return {...status,hostRuntime:{version:"mibo/0.2.1",hosting:"standalone",platform:"linux",listenScope:"network",deploymentMode:"lan"}};
    return {};
  });
  startController();
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({link:{state:"connected"}}));
  f.systemOnline=false;reachable=false;f.watch.mock.calls[0][2](false);
  await vi.waitFor(async()=>expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"offline",recovery:"network-offline"}}));
  expect(f.recovery).not.toHaveBeenCalled();
  f.systemOnline=true;
  expect(await call("availability")).toMatchObject({link:{state:"offline",recovery:"lan-unreachable"}});
  reachable=true;f.watch.mock.calls[0][2](true);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({link:{state:"connected"}}));
  expect(f.recovery).not.toHaveBeenCalled();
});

it("does not let a historical failed update hide a later worker crash or impersonate its progress",async()=>{
  seed(true);
  const {dir,manifest:{version}}=desktopBundle();
  const failedAttempt="723e4567-e89b-42d3-a456-426614174000";
  const history={protocol:1,instanceId,current:"0.2.1",phase:"failed",target:version,updateId:failedAttempt,
    step:"installing",failedStep:"installing",rollback:"succeeded",error:"Previous update failed"};
  let online=true;
  f.rpc.mockImplementation(async(_url,route)=>{
    if(!online)throw Error("worker unavailable");
    if(route==="/status")return {...status,hostUpdateEvents:{protocol:1},hostUpdateProtocol:2,hostUpdateProgress:1,
      hostRuntime:{version:"mibo/0.2.1",hosting:"standalone",platform:"linux",listenScope:"network"}};
    if(route==="/host-update/status")return history;
    return {};
  });
  startController(undefined,dir);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.failed",target:version}}));
  online=false;f.watch.mock.calls[0][2](false);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({link:{state:"offline"}}));
  const witness=f.recovery.mock.calls[0][3];
  const frame={protocol:1,epoch:instanceId,sequence:0,workerReady:false,guardVersion:"1.0.0",state:history};
  witness({...frame,workerState:"starting"});
  const recovering=await call("availability") as {link:unknown;hostUpdate:{target?:string;detail:string;error?:string;progress?:unknown}};
  expect(recovering).toMatchObject({link:{state:"offline",recovery:"starting"},hostUpdate:{detail:"mibo.update.offline",recovery:"starting"}});
  expect(recovering.hostUpdate.target).toBeUndefined();
  expect(recovering.hostUpdate.error).toBeUndefined();
  expect(recovering.hostUpdate.progress).toBeUndefined();
  witness({...frame,sequence:1,workerState:"stopped"});
  expect(await call("availability")).toMatchObject({link:{recovery:"stopped"},hostUpdate:{detail:"mibo.update.offline",recovery:"stopped"}});
  expect(f.uploadBundle).not.toHaveBeenCalled();
});

it("uses only previously verified same-origin capability on cold start, then closes after authenticated service comes back",async()=>{
  seed(true);
  let online=true;
  f.rpc.mockImplementation(async(_url,route)=>{
    if(!online)throw Error("temporarily down");
    if(route==="/status")return {...status,hostUpdateEvents:{protocol:1}};
    return {};
  });
  startController();
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({link:{state:"connected"}}));
  expect(f.recovery).not.toHaveBeenCalled();
  for(const quit of f.quitHooks)quit();
  f.quitHooks.clear();online=false;
  startController();
  await vi.waitFor(()=>expect(f.recovery).toHaveBeenCalledTimes(1));
  const capture=f.recovery.mock.calls[0];
  const state={protocol:1,epoch:instanceId,sequence:1,guardVersion:"1.0.0",state:{protocol:1,instanceId,current:"0.2.2",phase:"idle"}};
  capture[3]({...state,workerReady:false,workerState:"stopped"});
  expect(await call("availability")).toMatchObject({link:{state:"offline",recovery:"stopped"}});
  online=true;
  capture[3]({...state,sequence:2,workerReady:true,workerState:"ready"});
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({link:{state:"connected"}}));
  expect(f.closeRecovery).toHaveBeenCalledTimes(1);
});

it("close scope for saved-host changes: a delayed guardian frame cannot mark the next host offline",async()=>{
  seed(true);
  let aReachable=true;
  f.rpc.mockImplementation(async(url,route)=>{
    if(url===target.url&&!aReachable)throw Error("host A unavailable");
    if(route==="/status")return {...status,instanceId:url===target.url?instanceId:installedHost.instanceId,
      hostUpdateEvents:{protocol:1}};
    return {};
  });
  const controller=startController();
  await vi.waitFor(()=>expect(controller.status().connection.state).toBe("connected"));
  f.exchangeInvitation.mockResolvedValueOnce(installedHost);
  await controller.pair(installedHost.url,"temporary-invitation");
  await callDeviceSettings({action:"select-host",instanceId});
  const businessA=f.watch.mock.calls.at(-1)!;
  aReachable=false;businessA[2](false);
  await vi.waitFor(()=>expect(f.recovery).toHaveBeenCalledTimes(1));
  const old=f.recovery.mock.calls[0][3];
  await callDeviceSettings({action:"select-host",instanceId:installedHost.instanceId});
  old({protocol:1,epoch:instanceId,sequence:99,workerReady:false,workerState:"failed",guardVersion:"1.0.0",
    state:{protocol:1,instanceId,current:"0.2.2",phase:"failed"}});
  expect(await call("availability")).toMatchObject({link:{state:"connected",instanceId:installedHost.instanceId}});
  expect(f.closeRecovery).toHaveBeenCalledTimes(1);
  expect(f.uploadBundle).not.toHaveBeenCalled();
});

function desktopBundle(){
  const dir=path.join(home,"bundle"),version="0.2.2";
  const archive=path.join(dir,"mibo-deploy.tar.gz"),sha="a".repeat(64);
  const bytes="isolated test fixture";
  mkdirSync(dir);
  writeFileSync(archive,bytes);
  writeFileSync(path.join(dir,"mibo-release.json"),JSON.stringify({schema:2,version,sha256:sha}));
  return {dir,archive,manifest:{schema:2,version,sha256:sha,size:Buffer.byteLength(bytes)}};
}

function legacyFixture(receiptPatch?:{address?:string;instanceId?:string;state?:string},manage=true){
  seed(true);
  const {dir,archive,manifest:{version,sha256:sha}}=desktopBundle();
  const receipt=path.join(home,"mibo-deployment.json");
  if(receiptPatch)writeFileSync(receipt,JSON.stringify({id:"aac4116c-50f5-4718-bd3d-af3388f91782",instanceId,address:target.url,server,state:"connected",version:"0.2.1",...receiptPatch}));
  let running="0.2.1",supportsUpdate=false;
  f.rpc.mockImplementation(async(_url,route)=>{
    if(route==="/status")return {...status,access:{manage,projects:false},...(supportsUpdate?{hostUpdateProtocol:2}:{}),
      hostRuntime:{version:"mibo/"+running,hosting:"standalone",listenScope:"network",platform:"linux"}};
    if(route==="/host-update/status")return {protocol:1,instanceId,current:running,phase:"idle"};
    return {};
  });
  f.installedVersion.mockImplementation(async()=>running);
  startController(undefined,dir);
  return {archive,sha,receipt,version,promote:()=>{running=version;supportsUpdate=true;}};
}

it("offers the bundled 0.2.2 and crosses the old 0.2.1 host once through its trusted SSH receipt",async()=>{
  const {archive,sha,receipt,version,promote}=legacyFixture({});
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{current:"0.2.1",available:version,actionable:true}}));
  expect(f.installedVersion).not.toHaveBeenCalled();
  expect(f.deploy).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"update-host",instanceId,version:"9.9.9"})).rejects.toThrow("状态已变化");
  f.grantDialog.mockResolvedValueOnce(false);
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).resolves.toEqual({status:"declined"});
  expect(f.installedVersion).not.toHaveBeenCalled();
  let finish!:()=>void;
  f.deploy.mockImplementation(async()=>{await new Promise<void>(resolve=>{finish=resolve;});promote();});
  const updating=callDeviceSettings({action:"update-host",instanceId,version});
  await vi.waitFor(()=>expect(f.deploy).toHaveBeenCalledWith(server,version,archive,sha,undefined,expect.any(Function)));
  const progress=f.deploy.mock.calls.at(-1)![5];
  for(const step of ["sending","receiving","unpacking","installing","restarting"]) {
    progress(step);
    expect(await call("availability")).toMatchObject({hostUpdate:{target:version,liveProgress:true,progress:{step,live:true}}});
  }
  expect(await call("availability")).toMatchObject({hostUpdate:{current:"0.2.1",target:version,actionable:false,detail:"mibo.update.preparing"}});
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).rejects.toThrow("状态已变化");
  finish();
  await expect(updating).resolves.toEqual({status:"done"});
  expect(JSON.parse(readFileSync(receipt,"utf8"))).toMatchObject({version,instanceId});
  expect(f.installedVersion).toHaveBeenCalledTimes(2);
  expect(f.rpc.mock.calls.filter(([,route])=>route==="/host-update/apply")).toHaveLength(0);
  expect(await call("availability")).toMatchObject({hostUpdate:{current:version,actionable:false,detail:"mibo.update.succeeded"}});
});

it.each([undefined,{address:"https://other.invalid"},{instanceId:installedHost.instanceId},{state:"failed"}])(
  "keeps the old host bridge read-only without a trustworthy current receipt (%j)",async(receipt)=>{
    const {version}=legacyFixture(receipt);
    await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.legacy",current:"0.2.1",actionable:false}}));
    await expect(callDeviceSettings({action:"update-host",instanceId,version})).rejects.toThrow("状态已变化");
    expect(f.installedVersion).not.toHaveBeenCalled();
    expect(f.deploy).not.toHaveBeenCalled();
  });

it("does not use the old SSH bridge with a paired nonmanager",async()=>{
  const {version}=legacyFixture({},false);
  await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:{detail:"mibo.update.manager",actionable:false}}));
  await expect(callDeviceSettings({action:"update-host",instanceId,version})).rejects.toThrow("状态已变化");
  expect(f.installedVersion).not.toHaveBeenCalled();
  expect(f.deploy).not.toHaveBeenCalled();
});

it.each(["ready","probe-migration","public","same-worker","missing-receipt","busy","guard-unconfirmed","missing-socket","wrong-instance","wrong-worker","needs-model"] as const)(
  "boots the guardian once on the original desktop even if protocol 2 already updates the worker (%s)",async scenario=>{
    seed(true);
    const {dir,archive,manifest:{version,sha256}}=desktopBundle();
    const guardVersion="1.0.0", runningBefore=scenario==="public"?"0.2.1":scenario==="same-worker"?version:"0.2.2-dev.9";
    const receipt=path.join(home,"mibo-deployment.json");
    writeFileSync(path.join(dir,"mibo-release.json"),JSON.stringify({schema:2,version,sha256,guardVersion}));
    if(scenario!=="missing-receipt")
      writeFileSync(receipt,JSON.stringify({id:"aac4116c-50f5-4718-bd3d-af3388f91782",instanceId,address:target.url,server,state:"connected",version:"0.2.1"}));
    let migrated=false;
    f.witnessGuard.mockReset().mockResolvedValue(!["missing-socket","wrong-instance","wrong-worker","needs-model"].includes(scenario));
    f.installedVersion.mockImplementation(async()=>migrated?version:"0.2.1");
    f.rpc.mockImplementation(async(_url,route,_credential,body)=>{
      if(route==="/status")return {...status,access:{manage:true,projects:false},...(scenario==="public"&&!migrated?{}:{hostUpdateProtocol:2}),
        ...(scenario==="probe-migration"?{hostUpdateTopology:1,hostRecoveryProtocol:1,hostUpdateComponents:1,hostGuardVersion:guardVersion,hostUpgradeProbe:migrated?1:undefined}:{}),
        ...(migrated&&scenario==="wrong-instance"?{instanceId:installedHost.instanceId}:{}),
        ...(migrated&&scenario==="needs-model"?{state:"needs-model"}:{}),
        ...(migrated&&scenario!=="guard-unconfirmed"?{hostUpdateProgress:1,hostUpdateComponents:1,hostGuardVersion:guardVersion,hostUpdateEvents:{protocol:1}}:{}),
        hostRuntime:{version:"mibo/"+(migrated&&scenario!=="wrong-worker"?version:runningBefore),hosting:"standalone",listenScope:"network",platform:"linux"}};
      if(route==="/host-update/status")return {protocol:1,instanceId,current:migrated?version:runningBefore,
        phase:scenario==="busy"?"preparing":"idle", ...(migrated&&(body as {components?:boolean})?.components?{guardVersion}:{})};
      return {};
    });
    f.deploy.mockImplementation(async()=>{migrated=true;});
    startController(undefined,dir);
    await vi.waitFor(async()=>expect(await call("availability")).toMatchObject({hostUpdate:scenario==="missing-receipt"
      ?{current:runningBefore,actionable:false,detail:"mibo.update.guardBootstrapOriginal"}
      :{current:runningBefore,available:version,actionable:true}}));
    const update=()=>callDeviceSettings({action:"update-host",instanceId,version});
    if(scenario==="missing-receipt") await expect(update()).rejects.toThrow("状态已变化");
    else if(scenario==="busy") await expect(update()).rejects.toThrow("正在更新");
    else if(scenario==="guard-unconfirmed"||scenario==="missing-socket"){
      await expect(update()).resolves.toEqual({status:"updated-reporting-unconfirmed"});
      expect(JSON.parse(readFileSync(receipt,"utf8")).version).toBe("0.2.1");
      expect(f.deploy).toHaveBeenCalledOnce();
      expect(await call("availability")).not.toMatchObject({hostUpdate:{detail:"mibo.update.succeeded"}});
    }
    else if(scenario==="wrong-instance"||scenario==="wrong-worker"||scenario==="needs-model"){
      await expect(update()).rejects.toThrow("原连接尚未确认新版主机正常运行");
      expect(JSON.parse(readFileSync(receipt,"utf8")).version).toBe("0.2.1");
      expect(f.deploy).toHaveBeenCalledOnce();
    }
    else {
      f.grantDialog.mockResolvedValueOnce(false);
      await expect(update()).resolves.toEqual({status:"declined"});
      expect(f.deploy).not.toHaveBeenCalled();
      await expect(update()).resolves.toEqual({status:"done"});
      expect(f.deploy).toHaveBeenCalledExactlyOnceWith(server,version,archive,sha256,undefined,expect.any(Function));
      expect(f.witnessGuard).toHaveBeenCalledWith(expect.objectContaining({url:target.url,instanceId}),{protocol:1},version,guardVersion,expect.any(Function));
      expect(f.rpc).toHaveBeenCalledWith(target.url,"/host-update/status",target.credential,{instanceId,components:true},undefined,6000,target.deviceCredential);
      expect(await call("availability")).toMatchObject({hostUpdate:{current:version,actionable:false,detail:"mibo.update.succeeded"}});
    }
    if(scenario==="busy"||scenario==="missing-receipt")expect(f.deploy).not.toHaveBeenCalled();
    expect(f.uploadBundle).not.toHaveBeenCalled();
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
  receipt.size=21*1024*1024;
  const beforeLarge=f.download.mock.calls.length;
  await expect(f.handlers.get("mintbot:preview-delivery")!(ctx,id)).rejects.toThrow("保存");
  expect(f.download).toHaveBeenCalledTimes(beforeLarge);
  await f.handlers.get("mintbot:open-delivery")!(ctx,id);
  expect(f.download).toHaveBeenCalledTimes(beforeLarge+1);
  expect(f.download.mock.calls.at(-1)![1]).toMatchObject({id,size:receipt.size});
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

it("keeps business connected when the independent monitor is stopped and restarts only the monitor on explicit paired action",async()=>{
  seed(true);
  let guardStopped=true, validInstance=true, healthy=true, manage=true, topology=true;
  const ack=vi.fn(()=>{guardStopped=false;return true;});
  f.rpc.mockImplementation(async(_url,route)=>{
    if(route==="/status")return {...status,state:healthy?"connected":"needs-model",instanceId:validInstance?instanceId:installedHost.instanceId,
      access:{manage,projects:false},hostGuardRestartAvailable:guardStopped?1:undefined,hostUpdateTopology:topology?1:undefined};
    if(route==="/host-update/restart-guard")return ack();
    return {};
  });
  startController();
  await vi.waitFor(async()=>expect(await callDeviceSettings({action:"connection"})).toMatchObject({
    canRestartGuard:true,connection:{instanceId,state:"connected"},
  }));
  expect(ack).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"restart-guard",instanceId:installedHost.instanceId})).rejects.toThrow();
  manage=false;
  await expect(callDeviceSettings({action:"restart-guard",instanceId})).rejects.toThrow();
  manage=true;healthy=false;
  await expect(callDeviceSettings({action:"restart-guard",instanceId})).rejects.toThrow();
  healthy=true;validInstance=false;
  await expect(callDeviceSettings({action:"restart-guard",instanceId})).rejects.toThrow();
  validInstance=true;topology=false;
  await expect(callDeviceSettings({action:"restart-guard",instanceId})).rejects.toThrow();
  topology=true;
  expect(ack).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"restart-guard",instanceId})).resolves.toEqual({status:"done"});
  expect(ack).toHaveBeenCalledOnce();
  expect(f.rpc).toHaveBeenCalledWith(target.url,"/host-update/restart-guard",target.credential,{instanceId},undefined,12_000,target.deviceCredential);
  expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"connected",instanceId}});
  expect(await callDeviceSettings({action:"connection"})).not.toHaveProperty("canRestartGuard");
  expect(f.deploy).not.toHaveBeenCalled();
  expect(f.uploadBundle).not.toHaveBeenCalled();
});

it("offers service recovery only for an authenticated reachable guard and reconnects the original paired host after a click",async()=>{
  seed(true);
  let running=true,guardOnline=true,delayed=false;
  const start=vi.fn(()=>{running=true;delayed=true;return true;});
  f.rpc.mockImplementation(async(_url,route,_credential,body)=>{
    if(route==="/status"){if(delayed){delayed=false;throw Error("listener reconnecting");}if(!running)throw Error("worker offline");return status;}
    if(route==="/host-recovery/status"){
      if(!guardOnline)throw Error("guard offline");
      return {instanceId,workerState:running?"ready":"stopped",canRestart:!running};
    }
    if(route==="/host-recovery/restart"){
      expect(body).toEqual({instanceId});return start();
    }
    return {};
  });
  startController();
  await vi.waitFor(async()=>expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"connected",instanceId}}));
  running=false;f.watch.mock.calls[0][2](false);
  await vi.waitFor(async()=>expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"offline",recovery:"stopped",canRestartService:true}}));
  expect(start).not.toHaveBeenCalled();
  await expect(callDeviceSettings({action:"restart-service",instanceId:installedHost.instanceId})).rejects.toThrow();
  guardOnline=false;
  await expect(callDeviceSettings({action:"restart-service",instanceId})).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
  guardOnline=true;
  await expect(callDeviceSettings({action:"restart-service",instanceId})).resolves.toEqual({status:"done"});
  expect(start).toHaveBeenCalledTimes(1);
  expect(f.watch).toHaveBeenCalledTimes(2);
  expect(f.watch.mock.calls[0][4]).toBeDefined();
  expect(f.watch.mock.calls[1][4]).toBe(f.watch.mock.calls[0][4]);
  f.watch.mock.calls[0][2](false);
  expect(await callDeviceSettings({action:"connection"})).toMatchObject({connection:{state:"connected",instanceId}});
});
