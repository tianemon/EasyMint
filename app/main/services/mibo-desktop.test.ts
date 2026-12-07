import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMiBoSetupTool, registerMiBoDesktop } from "./mibo-desktop";
import { registerUnavailableMiBo } from "./mibo-desktop-settings";
import { bindProjectDirectory } from "./project-directory";

const f = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  rpc: vi.fn(),
  watch: vi.fn(),
  stopWatching: vi.fn(),
  createDevice: vi.fn(),
  closeDevice: vi.fn(),
  deploy: vi.fn(),
  invite: vi.fn(),
  exchangeInvitation: vi.fn(),
  providerOptions: vi.fn(),
  spawn: vi.fn(),
  localEntry: false,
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

vi.mock("electron", () => ({
  app: { once: vi.fn(), getVersion: () => "1.8.0", isPackaged: false },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  BrowserWindow: class extends EventEmitter {
    static getAllWindows() { return []; }
    static fromWebContents() { return undefined; }
    webContents = Object.assign(new EventEmitter(), { mainFrame: { url: "file:///fixture/index.html" }, setWindowOpenHandler: () => {} });
    constructor() { super(); f.windowSender = this.webContents; }
    async loadURL() {}
    removeMenu() {}
    isDestroyed() { return false; }
    destroy() { this.emit("closed"); }
  },
  ipcMain: {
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
  ...await original<typeof import("./mibo-ssh")>(), deployMiBoBySsh: f.deploy, inviteMiBoBySsh: f.invite,
}));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({
  providersForCopy: f.providerOptions,
  providerCopy: () => ({ id:"fixture-provider", model:"default-model" }),
}) }));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));

vi.mock("./mibo-device", () => ({ miBoDevice: f.createDevice }));
vi.mock("./mintbot-profile", () => ({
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
const event = {senderFrame, sender:{mainFrame:senderFrame}};
const turnOff = {enabled:false,clear:false,generation:"",revision:0};
const call = (method: string, ...args: unknown[]) => f.handlers.get("mintbot:" + method)!(event, ...args);
async function callDeviceSettings(input: unknown) {
  if (!f.windowSender) await call("open", undefined, true);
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
  f.watch.mockReset().mockReturnValue(f.stopWatching);
  f.createDevice.mockReset().mockReturnValue({close:f.closeDevice,online:() => true});
  f.deploy.mockReset();
  f.invite.mockReset();
  f.exchangeInvitation.mockReset();
  f.providerOptions.mockReset().mockReturnValue({ providers:[], defaultProvider:null });
  f.spawn.mockReset();
  f.localEntry = false;
  f.windowSender = undefined;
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
  f.windowSender = undefined;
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
afterEach(() => rmSync(home,{recursive:true,force:true}));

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
