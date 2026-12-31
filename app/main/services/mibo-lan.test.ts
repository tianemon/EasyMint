import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { miboProtocol } from "../../shared/mibo-runtime";
import type { AgentService } from "./agent-service";
import { grantMiBoDesktopProject, pairMiBoDesktopClient } from "./mibo-client-setup";
import { registerMiBoWorkspace } from "./mibo-workspace";
import { registerMiBoDesktop } from "./mibo-desktop";
import { readMiBoDesktopSettings, saveMiBoDesktopSettings } from "./mibo-desktop-settings";
import {closeProjectPlugins} from "./project-plugins/host";
import { miBoDevice } from "./mibo-device";
import {deviceReceipt,fullDeviceReceipt} from "./mibo-device-receipt";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { MiBoHistoryCache } from "./mibo-history-cache";
import { miBoLanAddresses, resolveMiBoLanHost, miBoLanTls } from "./mibo-lan";
import { claimMiBoManagement, connectMiBoInvitation, makeMiBoInvitation, MiBoLink, miBoFingerprint, readPinnedMiBoCertificate, rpcRequest, watchMiBoEvents } from "./mibo-link";
import { miBoModuleTools } from "./mibo-modules";
import { ProjectService } from "./project-service";
import { findProjectSessionDraft } from "./project-session-drafts";
import { Store } from "./store";
import { botSessionFile, botTaskFile } from "./mintbot-generation";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotTimeline } from "./mintbot-timeline";

const cleanup = vi.hoisted(() => ({ beforeQuit: [] as Array<() => void>, confirm: vi.fn(),
  owner: { webContents: {isDestroyed:()=>false,mainFrame:{url:"file:///fixture/index.html"}}, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false } }));
vi.mock("./workspace-confirmation",()=>({confirmInWorkspace:cleanup.confirm}));
vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "1.10.2-dev.1", once(event: string, callback: () => void) { if (event === "before-quit") cleanup.beforeQuit.push(callback); } },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => cleanup.owner },
  ipcMain: { handle: () => {}, on: () => {} },
}));

it.skipIf(process.platform === "win32")("pairs from the client settings path and authorizes one project without a desktop prompt", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "em-mibo-lan-"));
  let host: MiBoLink | undefined;
  let device: ReturnType<typeof miBoDevice> | undefined;
  try {
    const address = "127.0.0.1";
    const tls = await miBoLanTls(home, address);
    expect((await miBoLanTls(home, address)).certificate).toBe(tls.certificate);
    host = new MiBoLink(home, { cert: readFileSync(tls.cert), key: readFileSync(tls.key) }, () => ({}),
      async () => ({ protocol: miboProtocol, instanceId: host?.instanceId }), () => {});
    const url = "https://" + address + ":" + await host.listen(address, 0);
    // A pre-upgrade unused invitation promised restricted access, not host management.
    const oldInvite = makeMiBoInvitation(home);
    const invitePath = path.join(home, "mibo-invitation.json");
    const oldRecord = JSON.parse(readFileSync(invitePath, "utf8"));
    writeFileSync(invitePath, JSON.stringify({ ...oldRecord, access: { manage: false } }));
    await expect(rpcRequest(url, "/pair", undefined, { invite: oldInvite, label: "legacy" }, tls.certificate)).rejects.toThrow("无效或已过期");
    const invite = makeMiBoInvitation(home);
    const deviceHome = path.join(home, "device");
    const store = new Store(deviceHome);
    const projects = new ProjectService(store);
    const cwd = path.join(deviceHome, "fixture");
    mkdirSync(cwd);
    store.saveProjects([{ id: "fixture", name: "测试项目", path: cwd, description: "", status: "development",
      createdAt: "", lastOpenedAt: "" }]);
    const pairing = { url, invite, fingerprint: miBoFingerprint(tls.certificate) };
    await expect(pairMiBoDesktopClient(deviceHome, { ...pairing, fingerprint: "0".repeat(64) })).rejects.toThrow("指纹");
    const identity = await pairMiBoDesktopClient(deviceHome, pairing);
    expect(await pairMiBoDesktopClient(deviceHome, pairing)).toEqual(identity);
    const connection = readMiBoDesktopSettings(deviceHome, true).target;
    if (connection?.mode !== "remote") throw new Error("配对设置未保存。");
    const certificate = await readPinnedMiBoCertificate(url, pairing.fingerprint);
    await expect(rpcRequest(url, "/devices", connection.credential, undefined, certificate)).resolves.toMatchObject([
      { id: identity.deviceId, platform: process.platform, online: false, currentClient: true, access: { manage: true, projects: true, editRole: true } },
    ]);
    await expect(rpcRequest(url, "/pair", undefined, { invite, label: "重用邀请" }, certificate)).rejects.toThrow("已使用");
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(deviceHome, "agent"));
    device = miBoDevice(connection, store, projects, {} as AgentService);
    await vi.waitFor(() => expect(device?.online()).toBe(true));
    expect(host.device(identity.deviceId)).toMatchObject({ platform: process.platform, online: true });
    const create = { projectId: "fixture", requestId: randomUUID(), operationId: randomUUID(), title: "MiBo 联机验证" };
    await expect(host.request(identity.deviceId, "request-project-access", {})).rejects.toThrow("尚不支持");
    expect(await host.request(identity.deviceId, "projects", {})).toEqual([]);
    await expect(host.request(identity.deviceId, "create", create)).rejects.toThrow("未授权");
    const projectControls=(command:unknown,projectId="fixture")=>host!.request(identity.deviceId,"project-controls",{projectId,command});
    await expect(projectControls({action:"plugins"})).rejects.toThrow("未授权");
    await grantMiBoDesktopProject(deviceHome, { instanceId: identity.instanceId, enabled: true });
    await expect(projectControls({action:"plugins"},"other")).rejects.toThrow("未授权");
    const plugins=await projectControls({action:"plugins",query:"Vitest"}) as {id:string;installId:string;revision:number}[];
    expect(plugins).toMatchObject([{id:"test-kit",enabled:false}]);
    const {id,installId,revision}=plugins[0];
    const edit={action:"configure",id,installId,revision,enabled:true};
    await expect(projectControls({...edit,name:"ext_vitest_failures"})).rejects.toThrow("只读");
    await expect(projectControls(edit)).resolves.toMatchObject({enabled:true});
    await expect(projectControls(edit)).rejects.toThrow();
    await expect(projectControls({action:"tools",query:"ext_vitest_failures"})).resolves.toMatchObject({plugins:[{enabled:true}]});
    await expect(projectControls({action:"install",source:"untrusted"})).rejects.toThrow();
    expect(await host.request(identity.deviceId, "projects", {})).toMatchObject([{ id: "fixture" }]);
    await expect(host.request(identity.deviceId, "create", create)).resolves.toMatchObject({ sessionId: create.operationId });
    expect(findProjectSessionDraft(create.operationId, cwd, deviceHome)?.title).toBe(create.title);
    const deviceLedger=new MintBotHandoff(path.join(miBoDeviceGrants(deviceHome,connection.instanceId,connection.deviceId).directory,"tasks.json"),()=>{});
    const runId=randomUUID();
    const fullAnswer="原文😺\n".repeat(32_000)+"结束";
    const messages=Array.from({length:11},(_,i)=>"正式回报 "+i+"；"+ "我".repeat(8800+i));
    deviceLedger.record({id:runId,runId,revision:1,kind:"session",trackedSession:true,projectId:"fixture",sessionId:create.operationId,
      state:"running",title:"保留远端终稿",instruction:"回传全文"});
    for(const [i,text] of messages.entries())deviceLedger.report(runId,1,"fixture-"+i,"finding",text);
    deviceLedger.transition({runId,state:"result",result:fullAnswer},1);
    const receiptInput={projectId:"fixture",runId};
    const preview=deviceReceipt.parse(await host.request(identity.deviceId,"receipt",receiptInput));
    expect(preview.result).not.toBe(fullAnswer);
    const frames:string[]=[];
    const full=await fullDeviceReceipt(preview,async fullReceipt=>{
      const frame=await host!.request(identity.deviceId,"receipt",{...receiptInput,fullReceipt});
      frames.push(JSON.stringify(frame));return frame;
    });
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.every(f=>Buffer.byteLength(f)<=512*1024)).toBe(true);
    expect(full.result).toBe(fullAnswer);
    expect(full.reports?.map(r=>createHash("sha256").update(r.text).digest("hex")))
      .toEqual(messages.map(m=>createHash("sha256").update(m).digest("hex")));
    await expect(host.request(identity.deviceId,"receipt",{...receiptInput,projectId:"not-authorized",
      fullReceipt:{hash:preview.snapshot!.hash,offset:0}})).rejects.toThrow("未授权");
    await expect(host.request(identity.deviceId,"receipt",{...receiptInput,fullReceipt:{hash:"0".repeat(64),offset:0}})).rejects.toThrow("已变化");
    const nextInvite = await rpcRequest<{ invite: string; instanceId: string }>(url, "/invite", connection.credential, {}, certificate);
    const second = await connectMiBoInvitation({ url, invite: nextInvite.invite, instanceId: nextInvite.instanceId, fingerprint: pairing.fingerprint });
    expect(host.device(second.deviceId)?.access).toEqual({ manage: true, projects: true, editRole: true });
    const voiceState={generation:"fixture",id:randomUUID(),event:"started"};
    await expect(rpcRequest(url,"/chat",second.credential,{method:"voice-alpha-mode",args:[voiceState]},certificate)).resolves.toEqual({});
    await expect(rpcRequest(url,"/chat",undefined,{method:"voice-alpha-mode",args:[voiceState]},certificate)).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/invite", second.credential, {}, certificate)).resolves.toMatchObject({ instanceId: host.instanceId });
    await expect(rpcRequest(url, "/revoke", second.deviceCredential, { deviceId: identity.deviceId }, certificate)).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/config", second.credential, { model: null }, certificate)).resolves.toEqual({});
    await rpcRequest(url, "/revoke", second.credential, { deviceId: second.deviceId }, certificate);
    await expect(rpcRequest(url, "/status", second.credential, undefined, certificate)).rejects.toThrow("请先配对");
    await expect(rpcRequest(url,"/chat",second.credential,{method:"voice-alpha-mode",args:[voiceState]},certificate)).rejects.toThrow("请先配对");

    // The same Mac can pair again without silently reusing the revoked pairing's work grant.
    const replacementInvite = await rpcRequest<{ invite: string; instanceId: string }>(url, "/invite", connection.credential, {}, certificate);
    await rpcRequest(url, "/revoke", connection.credential, { deviceId: identity.deviceId }, certificate);
    saveMiBoDesktopSettings(deviceHome, { enabled: true });
    const replacement = await pairMiBoDesktopClient(deviceHome, { url, invite: replacementInvite.invite,
      instanceId: replacementInvite.instanceId, fingerprint: pairing.fingerprint });
    expect(replacement.deviceId).not.toBe(identity.deviceId);
    expect(miBoDeviceGrants(deviceHome, identity.instanceId, replacement.deviceId).read()).toBe(false);
  } finally {
    device?.close();
    await closeProjectPlugins();
    await host?.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
},30000);

it("serves deployment metadata only after pairing and allows all paired clients but not execution credentials to manage settings", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-mibo-host-metadata-"));
  let host: MiBoLink | undefined;
  let localDeviceId: string | undefined;
  try {
    const invoke = vi.fn(() => ({ accepted: true }));
    host = new MiBoLink(root, undefined, invoke, async clientId => ({
      hostRuntime: { hosting: "easymint", listenScope: "loopback", platform: process.platform,
        deploymentMode: "local", host: { hostname: "fixture-host" } },
      clientDevice: { sameHost: clientId === localDeviceId ? true : null },
    }), () => {});
    const local = host.localOwner(), remote = host.pair("Fixture phone");
    localDeviceId = local.deviceId;
    const url = `http://127.0.0.1:${await host.listen("127.0.0.1", 0)}`;
    await expect(rpcRequest(url, "/status")).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/status", local.credential)).resolves.toMatchObject({
      hostRuntime: { deploymentMode: "local", host: { hostname: "fixture-host" } }, clientDevice: { sameHost: true },
    });
    await expect(rpcRequest(url, "/status", remote.credential)).resolves.toMatchObject({
      clientDevice: { sameHost: null }, access: { manage: true },
    });
    await expect(rpcRequest(url, "/chat", remote.deviceCredential, { method: "follow-up-settings", args: [] })).rejects.toThrow("请先配对");
    expect(invoke).not.toHaveBeenCalled();
    await expect(rpcRequest(url, "/chat", remote.credential, { method: "save-providers", args: [] })).resolves.toEqual({ accepted: true });
    await expect(rpcRequest(url, "/chat", local.credential, { method: "follow-up-settings", args: [] })).resolves.toEqual({ accepted: true });
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("retains a legacy instance and its devices with immediate management and backward-compatible claims", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-mibo-claim-owner-"));
  const instanceId = randomUUID(), deviceId = randomUUID();
  const credential = "only-a-test-device-credential";
  const legacy = new DatabaseSync(path.join(root, "mibo-links.sqlite"));
  legacy.exec("CREATE TABLE instance (id TEXT PRIMARY KEY); CREATE TABLE clients (hash TEXT PRIMARY KEY, role TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL)");
  legacy.prepare("INSERT INTO instance VALUES (?)").run(instanceId);
  legacy.prepare("INSERT INTO clients VALUES (?, 'desktop', ?, 'Existing Mac')")
    .run(createHash("sha256").update(credential).digest("hex"), deviceId);
  legacy.close();
  let host: MiBoLink | undefined;
  try {
    host = new MiBoLink(root, undefined, () => ({}), async () => ({}), () => {});
    const owner = host.ownerId;
    const url = `http://127.0.0.1:${await host.listen("127.0.0.1", 0)}`;
    expect(host.instanceId).toBe(instanceId);
    expect(host.device(deviceId)?.access).toEqual({ manage: true, projects: true, editRole: true });
    await expect(rpcRequest(url, "/invite", credential, {})).resolves.toMatchObject({ instanceId });
    expect(() => claimMiBoManagement(root, { instanceId: randomUUID(), deviceId })).toThrow("实例不符");
    claimMiBoManagement(root, { instanceId, deviceId });
    await expect(rpcRequest(url, "/invite", credential, {})).resolves.toMatchObject({ instanceId });

    const clientHome = path.join(root, "desktop");
    const grants = miBoDeviceGrants(clientHome, instanceId, deviceId);
    mkdirSync(grants.directory, { recursive: true });
    writeFileSync(path.join(grants.directory, "grants.json"), JSON.stringify({ project: { scope: "read", workspaceId: "1:2" } }));
    expect(grants.read()).toBe(false);
    grants.change(true);
    expect(grants.read()).toBe(true);
    expect(miBoDeviceGrants(clientHome, instanceId, randomUUID()).read()).toBe(false);

    await host.close();
    host = new MiBoLink(root, undefined, () => ({}), async () => ({}), () => {});
    expect(host.ownerId).toBe(owner);
    expect(host.device(deviceId)?.access).toEqual({ manage: true, projects: true, editRole: true });
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("requests one device-level project permission and never grants it when approval is cancelled", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-mibo-project-approval-"));
  let host: MiBoLink | undefined;
  try {
    const home = path.join(root, "client");
    const store = new Store(home);
    const cwd = path.join(home, "fixture");
    mkdirSync(cwd);
    const project = { id: "fixture", name: "测试项目", path: cwd, description: "", status: "development" as const,
      createdAt: "", lastOpenedAt: "" };
    const second = path.join(home, "second-project");
    mkdirSync(second);
    store.saveProjects([project, { ...project, id: "second", name: "第二个项目", path: second }]);
    host = new MiBoLink(root, undefined, () => ({}), async () => ({ protocol: miboProtocol, instanceId: host!.instanceId,
      authPath: "/fixture/auth.json", modelsPath: "/fixture/models.json", state: "connected", model: null, capabilities: [] }), () => {});
    const identity = host.pair("fixture-client");
    const url = `http://127.0.0.1:${await host.listen("127.0.0.1", 0)}`;
    saveMiBoDesktopSettings(home, { enabled: true, target: { mode: "remote", ...identity, url } });
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "agent"));
    registerMiBoWorkspace(cleanup.owner.webContents as Electron.WebContents);
    registerMiBoDesktop(store, new ProjectService(store), {} as AgentService, "file:///fixture/index.html", "fixture-preload");
    await vi.waitFor(() => expect(host?.device(identity.deviceId)?.online).toBe(true));
    const tool = miBoModuleTools({ hosting: "standalone", listenScope: "network", platform: "linux" }, {
      list: () => host!.devices(), get: id => host!.device(id),
      requestProjectAccess: (id, signal) => host!.request(id, "request-project-access", {}, signal),
    }, identity.deviceId).find(item => item.name === "request_project_access")!;
    async function request(signal?: AbortSignal) {
      const result = await tool.execute("approval-fixture", {}, signal, undefined, {} as never);
      return JSON.parse((result.content[0] as { text: string }).text);
    }
    const list = () => host!.request(identity.deviceId, "projects", {});
    const create = { projectId: project.id, requestId: randomUUID(), operationId: randomUUID(), title: "只在测试目录创建" };

    cleanup.confirm.mockResolvedValueOnce(false);
    await expect(request()).resolves.toMatchObject({ status: "declined", deviceId: identity.deviceId });
    expect(cleanup.confirm).toHaveBeenCalledWith(cleanup.owner, expect.objectContaining({
      title: "允许 MiBo 操作本机项目？", message: expect.stringContaining(url), permissionConfirm: true,
    }),expect.any(AbortSignal));
    await expect(list()).resolves.toEqual([]);

    let dismissed: AbortSignal | undefined;
    cleanup.confirm.mockImplementationOnce(async (_window, _options, signal: AbortSignal) => {
      dismissed = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve(true), { once: true }));
    });
    const stop = new AbortController();
    const cancelled = expect(request(stop.signal)).rejects.toThrow("已停止等待");
    await vi.waitFor(() => expect(dismissed).toBeDefined());
    stop.abort();
    await cancelled;
    await vi.waitFor(() => expect(dismissed?.aborted).toBe(true));
    await expect(host.request(identity.deviceId, "create", create)).rejects.toThrow("未授权");

    await expect(list()).resolves.toEqual([]);
    cleanup.confirm.mockResolvedValueOnce(true);
    await expect(request()).resolves.toMatchObject({ status: "granted", deviceId: identity.deviceId });
    await expect(request()).resolves.toMatchObject({ status: "already_granted" });
    expect(cleanup.confirm).toHaveBeenCalledTimes(3);
    const rows = await list() as { id: string }[];
    expect(rows.map(row => row.id).sort()).toEqual([project.id, "second"].sort());
    await expect(host.request(identity.deviceId, "create", { ...create, projectId: "outside" })).rejects.toThrow("未授权");
    await expect(host.request(identity.deviceId, "create", create)).resolves.toMatchObject({ sessionId: create.operationId });
    await grantMiBoDesktopProject(home, { instanceId: identity.instanceId, enabled: false });
    await expect(list()).resolves.toEqual([]);
    await expect(host.request(identity.deviceId, "create", create)).rejects.toThrow("未授权");
  } finally {
    cleanup.confirm.mockReset();
    for (const quit of cleanup.beforeQuit.splice(0)) quit();
    await host?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it.skipIf(process.platform === "win32")("keeps other desktop replicas connected when one device leaves", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-mibo-sync-"));
  const clients: MiBoHistoryCache[] = [];
  let host: MiBoLink | undefined;
  let stopWatching: (() => void) | undefined;
  try {
    const address = "127.0.0.1";
    const tls = await miBoLanTls(root, address);
    const generation = randomUUID();
    const profile = { name: "MiBo", style: "maid" };
    const inputs = new MintBotInputs(root, generation);
    const ledger = new MintBotHandoff(botTaskFile(root, generation), () => {});
    const timeline = new MintBotTimeline(botSessionFile(root, generation), root, generation, inputs, ledger);
    const texts = Array.from({ length: 87 }, (_, index) => `历史消息 ${index}`);
    const acceptedClients: Array<string | undefined> = [];
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try { for (const text of texts) inputs.accept({ id: randomUUID(), text, files: [] }); }
    finally { now.mockRestore(); }

    host = new MiBoLink(root, { cert: readFileSync(tls.cert), key: readFileSync(tls.key) }, async (method, args, clientId) => {
      if (method === "history-page") {
        const { before, limit } = args[0] as { before?: string; limit: number };
        return before ? timeline.pageBefore(before, limit) : { ...await timeline.page(limit), generation, profile };
      }
      if (method === "send") {
        const { requestId, text } = args[0] as { requestId: string; text: string };
        if (!inputs.has(requestId)) {
          inputs.accept({ id: requestId, text, files: [], clientId });
          acceptedClients.push(clientId);
          host!.emit("mintbot:changed");
        }
        return "accepted";
      }
      throw new Error(`Unexpected fixture method ${method}`);
    }, async () => ({ protocol: miboProtocol, instanceId: host!.instanceId, authPath: "/fixture/auth.json",
      modelsPath: "/fixture/models.json", state: "connected", model: null, historyPaging: true, capabilities: [] }), () => {});
    const instanceId = host.instanceId;
    const url = `https://${address}:${await host.listen(address, 0)}`;
    const peers = ["device-a", "device-b"].map(label => {
      const home = path.join(root, label);
      const store = new Store(home);
      const identity = host!.pair(label);
      saveMiBoDesktopSettings(home, { enabled: true, target: { mode: "remote", ...identity, url, certificate: tls.certificate } });
      registerMiBoDesktop(store, new ProjectService(store), {} as AgentService, "file:///fixture/index.html", "fixture-preload");
      clients.push(new MiBoHistoryCache(home));
      return identity;
    });
    function expectCopies() {
      return vi.waitFor(() => {
        for (const client of clients) {
          expect(client.read(instanceId, 200)?.messages.map(message => message.text)).toEqual(texts);
        }
      }, { timeout: 7_000 });
    }
    await expectCopies();

    const send = (text: string, requestId = randomUUID(), index = 0) => rpcRequest(url, "/chat", peers[index]!.credential,
      { method: "send", args: [{ requestId, text }] }, tls.certificate);
    const id = randomUUID();
    await expect(send("A 发出的消息", id)).resolves.toBe("accepted");
    await expect(send("B 随后发出的消息", undefined, 1)).resolves.toBe("accepted");
    await expect(send("A 发出的消息", id)).resolves.toBe("accepted");
    texts.push("A 发出的消息", "B 随后发出的消息");
    await expectCopies();
    expect(acceptedClients).toEqual(peers.map(peer => peer.deviceId));

    const states: boolean[] = [];
    stopWatching = watchMiBoEvents({ ...peers[0]!, url, certificate: tls.certificate }, () => {}, open => states.push(open));
    await vi.waitFor(() => expect(states).toEqual([true]));
    const spare = host.pair("fixture spare");
    await rpcRequest(url, "/revoke", spare.credential, { deviceId: spare.deviceId }, tls.certificate);
    await expect(send("其他设备仍然在线")).resolves.toBe("accepted");
    texts.push("其他设备仍然在线");
    await expectCopies();
    expect(states).toEqual([true]);
  } finally {
    stopWatching?.();
    for (const quit of cleanup.beforeQuit.splice(0)) quit();
    for (const client of clients) client.close();
    await host?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it("allows paired clients to edit role and appearance, and checks role revisions", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mibo-device-role-access-"));
  const { mintBotProfileStore,parseMiBoAppearance } = await import("./mintbot-profile");
  const roles = mintBotProfileStore(root);
  const open = () => new MiBoLink(root, undefined, (method, args) => {
    if (method === "profile") return roles.profile();
    if (method === "save-appearance") return roles.updateProfile(parseMiBoAppearance(args[0])).style;
    if (method === "role-settings") return roles.role();
    if (method === "save-role-settings") return roles.saveRole(args[0]);
    throw new Error("unexpected handler");
  }, async () => ({}), () => {});
  let link = open();
  try {
    const admin = link.localOwner(), phone = link.pair("phone");
    let url = `http://127.0.0.1:${await link.listen("127.0.0.1", 0)}`;
    const invoke = (method: string, args: unknown[] = []) => rpcRequest<ReturnType<typeof roles.role>>(url, "/chat", phone.credential, { method, args });
    await expect(rpcRequest(url,"/chat",undefined,{method:"save-appearance",args:[{style:"teacher"}]})).rejects.toThrow("请先配对");
    await expect(invoke("save-appearance",[{style:"teacher"}])).resolves.toBe("teacher");
    await expect(rpcRequest(url,"/chat",admin.credential,{method:"profile",args:[]})).resolves.toMatchObject({style:"teacher"});
    const before = await invoke("role-settings"), input = [{ role: { rules: "回答简短" }, revision: before.revision }];
    await expect(rpcRequest(url,"/chat",undefined,{method:"save-role-settings",args:input})).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/status", phone.credential)).resolves.toMatchObject({ access: { editRole: true, manage: true } });
    const saved = await invoke("save-role-settings", input);
    expect(saved.rules).toBe("回答简短");
    await expect(invoke("role-settings")).resolves.toEqual(saved);
    await expect(invoke("save-role-settings", input)).rejects.toThrow("已更新");
    for (const method of ["save-profile", "configure", "save-providers", "copy-provider", "pet-packs"]) {
      await expect(rpcRequest(url, "/chat", phone.deviceCredential, { method, args: [] })).rejects.toThrow("请先配对");
    }
    await link.close(); link = open(); url = `http://127.0.0.1:${await link.listen("127.0.0.1", 0)}`;
    await expect(invoke("role-settings")).resolves.toEqual(saved);
    await rpcRequest(url,"/revoke",admin.credential,{deviceId:phone.deviceId});
    await expect(invoke("save-role-settings",[{role:null,revision:saved.revision}])).rejects.toThrow("请先配对");
    expect(roles.role()).toEqual(saved);
  } finally { await link.close(); rmSync(root, { recursive: true, force: true }); }
});


it("sends opted-in group traffic hints to both paired clients and does not replay on the normal event stream", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"em-mibo-traffic-"));
  const host=new MiBoLink(home,undefined,()=>({}),async()=>({}),()=>{});
  const close:Array<()=>void>=[];
  try {
    const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const owner=await connectMiBoInvitation({url,invite:makeMiBoInvitation(home),instanceId:host.instanceId});
    const invite=await rpcRequest<{invite:string;instanceId:string}>(url,"/invite",owner.credential,{});
    const other=await connectMiBoInvitation({url,invite:invite.invite,instanceId:host.instanceId});
    const managed=vi.fn(), otherSubscriber=vi.fn(), legacy=vi.fn(), open=[vi.fn(),vi.fn(),vi.fn()];
    close.push(watchMiBoEvents(owner,legacy,open[0]!));
    close.push(watchMiBoEvents(owner,vi.fn(),open[1]!,managed));
    close.push(watchMiBoEvents(other,vi.fn(),open[2]!,otherSubscriber));
    await vi.waitFor(()=>open.forEach(callback=>expect(callback).toHaveBeenCalledExactlyOnceWith(true)));
    const at=Date.now();
    const group={channel:"qq" as const,groupId:"room",received:8,blocked:1,lastAt:at,
      alert:{id:"incident",at,lastAt:at,kind:"member" as const,count:8,member:"anon"}};
    host.notifyGroupTraffic(group);
    await vi.waitFor(()=>expect(managed).toHaveBeenCalledExactlyOnceWith(group));
    host.emit("mintbot:settings-changed");
    await vi.waitFor(()=>expect(legacy).toHaveBeenCalledWith("mintbot:settings-changed",undefined));
    await vi.waitFor(()=>expect(otherSubscriber).toHaveBeenCalledExactlyOnceWith(group));
    expect(open[0]).toHaveBeenCalledExactlyOnceWith(true);
    close.splice(0).forEach(stop=>stop());
    const replay=vi.fn(), fresh=vi.fn();
    close.push(watchMiBoEvents(owner,replay,vi.fn(),fresh));
    await vi.waitFor(()=>expect(replay).toHaveBeenCalledWith("mintbot:settings-changed",undefined));
    expect(fresh).not.toHaveBeenCalled();
  }finally {
    close.splice(0).forEach(stop=>stop());
    await host.close();
    rmSync(home,{recursive:true,force:true});
  }
});

it("shares one host profile across paired devices, including reconnect and host restart",async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"mibo-profile-sync-"));
  const {interactionStore}=await import("./mibo-persona");
  function open(){
    const store=interactionStore(root);
    const host:MiBoLink=new MiBoLink(root,undefined,(method,args)=>{
      if(method==="persona-settings")return store.get();
      if(method==="save-persona-settings"){
        const result=store.save(args[0]);
        host.emit("mintbot:settings-changed");
        return result;
      }
      throw new Error("unexpected method");
    },async()=>({}),()=>{});
    return host;
  }
  let host=open(),stop:(()=>void)|undefined;
  try{
    let url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const desktop=await connectMiBoInvitation({url,invite:makeMiBoInvitation(root),instanceId:host.instanceId});
    const invite=await rpcRequest<{invite:string}>(url,"/invite",desktop.credential,{});
    const phone=await connectMiBoInvitation({url,invite:invite.invite,instanceId:host.instanceId});
    type Snapshot=import("../../shared/mibo-persona").InteractionSnapshot;
    const read=(credential:string)=>rpcRequest<Snapshot>(url,"/chat",credential,{method:"persona-settings",args:[]});
    const write=(credential:string,{settings,revision}:Snapshot)=>rpcRequest<Snapshot>(url,"/chat",credential,{method:"save-persona-settings",args:[{action:"save",settings,revision}]});
    const opened=vi.fn(),event=vi.fn();
    stop=watchMiBoEvents(phone,event,opened);
    await vi.waitFor(()=>expect(opened).toHaveBeenCalledWith(true));
    const first=await read(desktop.credential);
    first.settings.characters={maid:{enabled:true,growing:true,mode:"simple",description:"一起看海",traits:[],notes:{}}};
    await write(desktop.credential,first);
    await vi.waitFor(()=>expect(event).toHaveBeenCalledWith("mintbot:settings-changed",undefined));
    const next=await read(phone.credential);
    expect(next.settings.characters?.maid?.growing).toBe(true);
    stop();stop=undefined;
    next.settings.characters!.maid!.growing=false;
    await write(phone.credential,next);
    expect((await read(desktop.credential)).settings.characters?.maid).toMatchObject({growing:false,description:"一起看海"});
    await host.close();
    host=open();url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    expect((await read(phone.credential)).settings.characters?.maid).toMatchObject({growing:false,description:"一起看海"});
  }finally{stop?.();await host.close();rmSync(root,{recursive:true,force:true});}
});

it("survives a competing SQLite writer during deferred startup notifications", async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"mibo-busy-"));
  const host=new MiBoLink(root,undefined,()=>({}),async()=>({}),()=>{});
  const lock=new DatabaseSync(path.join(root,"mibo-links.sqlite"));
  try {
    const port=await host.listen("127.0.0.1",0);
    lock.exec("BEGIN IMMEDIATE");
    host.emit("mintbot:changed");
    await new Promise(resolve=>setTimeout(resolve,350));
    lock.exec("ROLLBACK");
    await vi.waitFor(()=>expect(lock.prepare("SELECT id FROM events WHERE channel='mintbot:changed'").get()).toBeDefined());
    expect(await rpcRequest("http://127.0.0.1:"+port,"/health")).toBe(true);
  } finally {
    lock.close();
    await host.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it("resumes the event cursor after a worker restart without replaying delivered notices or losing offline ones",async()=>{
  const home=mkdtempSync(path.join(os.tmpdir(),"em-recovery-events-"));
  const start=()=>new MiBoLink(home,undefined,()=>({}),async()=>({}),()=>{});
  let host=start();
  let close:(()=>void)|undefined;
  const received:unknown[]=[];
  const cursor={after:0};
  const notice=(title:string)=>({title,body:"fixture"});
  const onEvent=(name:string,value?:unknown)=>{if(name==="mintbot:schedule-notice")received.push(value)};
  try{
    const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const owner=await connectMiBoInvitation({url,invite:makeMiBoInvitation(home),instanceId:host.instanceId});
    close=watchMiBoEvents(owner,onEvent,()=>{},undefined,cursor);
    host.emit("mintbot:schedule-notice",notice("before"));
    await vi.waitFor(()=>expect(received).toEqual([notice("before")]));
    close();
    await host.close();
    host=start();
    const next="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    host.emit("mintbot:schedule-notice",notice("offline"));
    close=watchMiBoEvents({...owner,url:next},onEvent,()=>{},undefined,cursor);
    await vi.waitFor(()=>expect(received).toEqual([notice("before"),notice("offline")]));
    host.emit("mintbot:schedule-notice",notice("after"));
    await vi.waitFor(()=>expect(received).toEqual([notice("before"),notice("offline"),notice("after")]));
  }finally{close?.();await host.close();rmSync(home,{recursive:true,force:true});}
});

it("serves only explicit private file snapshots with expiration and revocation",async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),"mibo-links-"));
 const host=new MiBoLink(root,undefined,()=>({}),async()=>({}),()=>{});
 try{
  const base="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
  let generation=randomUUID();
  expect(host.configureFileLinks(undefined,()=>generation)).toBeUndefined();
  expect(()=>host.configureFileLinks("http://example.invalid",()=>generation)).toThrow();
  const links=host.configureFileLinks("https://private.invalid",()=>generation)!;
  const file={name:"收支.html",bytes:Buffer.from("<main>68.00</main>")};
  const create=()=>links.create(generation,file,1);
  const get=(link:{url:string})=>fetch(base+new URL(link.url).pathname);
  const first=create();
  const response=await get(first);
  expect(await response.text()).toBe(file.bytes.toString());
  expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(JSON.stringify(links.list(generation))).not.toContain(first.url);
  expect(links.revoke(generation,first.id)).toEqual({revoked:true});
  expect((await get(first)).status).toBe(404);
  const next=create();
  generation=randomUUID();
  expect((await get(next)).status).toBe(404);
  const expiring=create();
  const clock=vi.spyOn(Date,"now").mockReturnValue(expiring.expires+1);
  try{expect((await get(expiring)).status).toBe(404)}finally{clock.mockRestore()}
 }finally{await host.close();rmSync(root,{recursive:true,force:true})}
})

it("prefers the home LAN and follows DHCP only on an unambiguous subnet", () => {
  const ip = (address: string) => ({ family: "IPv4", address, netmask: "255.255.255.0", internal: false } as os.NetworkInterfaceInfo);
  const inventory = vi.spyOn(os, "networkInterfaces").mockReturnValue({
    DriftVPN: [ip("10.0.0.1")], vEthernet: [ip("172.26.128.1")], Ethernet: [ip("192.168.5.6")],
  });
  try {
    expect(miBoLanAddresses()).toEqual(["192.168.5.6"]);
    expect(miBoLanAddresses("10.0.0.1")).toContain("10.0.0.1");
    expect(resolveMiBoLanHost("192.168.5.2")).toBe("192.168.5.6");
    expect(resolveMiBoLanHost("192.168.50.2")).toBeUndefined();
    expect(resolveMiBoLanHost("10.0.0.2")).toBeUndefined();
    inventory.mockReturnValue({ Ethernet: [ip("192.168.5.6")], WiFi: [ip("192.168.5.7")] });
    expect(resolveMiBoLanHost("192.168.5.2")).toBeUndefined();
    expect(resolveMiBoLanHost("192.168.5.7")).toBe("192.168.5.7");
    inventory.mockReturnValue({ Ethernet: [ip("10.1.2.3")], vEthernet: [ip("192.168.4.1")] });
    expect(miBoLanAddresses()).toEqual(["10.1.2.3"]);
    inventory.mockReturnValue({});
    expect(miBoLanAddresses()).toEqual([]);
    expect(resolveMiBoLanHost("192.168.5.2")).toBeUndefined();
  } finally { inventory.mockRestore(); }
});
