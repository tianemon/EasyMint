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
import { miBoDevice } from "./mibo-device";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { MiBoHistoryCache } from "./mibo-history-cache";
import { miBoLanTls } from "./mibo-lan";
import { claimMiBoManagement, connectMiBoInvitation, makeMiBoInvitation, MiBoLink, miBoFingerprint, readPinnedMiBoCertificate, rpcRequest, watchMiBoEvents } from "./mibo-link";
import { miBoModuleTools } from "./mibo-modules";
import { ProjectService } from "./project-service";
import { findProjectSessionDraft } from "./project-session-drafts";
import { Store } from "./store";
import { botSessionFile, botTaskFile } from "./mintbot-generation";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotTimeline } from "./mintbot-timeline";

const cleanup = vi.hoisted(() => ({ beforeQuit: [] as Array<() => void>, showMessageBox: vi.fn(),
  owner: { webContents: {isDestroyed:()=>false,mainFrame:{url:"file:///fixture/index.html"}}, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false } }));
vi.mock("electron", () => ({
  app: { isPackaged: false, once(event: string, callback: () => void) { if (event === "before-quit") cleanup.beforeQuit.push(callback); } },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => cleanup.owner },
  dialog: { showMessageBox: cleanup.showMessageBox },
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
    await grantMiBoDesktopProject(deviceHome, { instanceId: identity.instanceId, enabled: true });
    expect(await host.request(identity.deviceId, "projects", {})).toMatchObject([{ id: "fixture" }]);
    await expect(host.request(identity.deviceId, "create", create)).resolves.toMatchObject({ sessionId: create.operationId });
    expect(findProjectSessionDraft(create.operationId, cwd, deviceHome)?.title).toBe(create.title);
    const nextInvite = await rpcRequest<{ invite: string; instanceId: string }>(url, "/invite", connection.credential, {}, certificate);
    const second = await connectMiBoInvitation({ url, invite: nextInvite.invite, instanceId: nextInvite.instanceId, fingerprint: pairing.fingerprint });
    expect(host.device(second.deviceId)?.access).toEqual({ manage: false, projects: true, editRole: true });
    const voiceState={generation:"fixture",id:randomUUID(),event:"started"};
    await expect(rpcRequest(url,"/chat",second.credential,{method:"voice-alpha-mode",args:[voiceState]},certificate)).resolves.toEqual({});
    await expect(rpcRequest(url,"/chat",undefined,{method:"voice-alpha-mode",args:[voiceState]},certificate)).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/invite", second.credential, {}, certificate)).rejects.toThrow("管理设备");
    await expect(rpcRequest(url, "/revoke", second.credential, { deviceId: identity.deviceId }, certificate)).rejects.toThrow("管理设备");
    await expect(rpcRequest(url, "/config", second.credential, { model: null }, certificate)).rejects.toThrow("管理设备");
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
    await host?.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
},30000);

it("serves deployment metadata only after pairing and still blocks watch settings for a non-manager", async () => {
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
      clientDevice: { sameHost: null }, access: { manage: false },
    });
    await expect(rpcRequest(url, "/chat", remote.credential, { method: "follow-up-settings", args: [] })).rejects.toThrow("管理设备");
    expect(invoke).not.toHaveBeenCalled();
    await expect(rpcRequest(url, "/chat", local.credential, { method: "follow-up-settings", args: [] })).resolves.toEqual({ accepted: true });
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("retains a legacy instance and its devices while the host account explicitly claims management", async () => {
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
    expect(host.device(deviceId)?.access).toEqual({ manage: false, projects: true, editRole: true });
    await expect(rpcRequest(url, "/invite", credential, {})).rejects.toThrow("管理设备");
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

    cleanup.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await expect(request()).resolves.toMatchObject({ status: "declined", deviceId: identity.deviceId });
    expect(cleanup.showMessageBox).toHaveBeenCalledWith(cleanup.owner, expect.objectContaining({
      message: "允许 MiBo 管理本机项目？", detail: expect.stringContaining(url), cancelId: 1,
    }));
    await expect(list()).resolves.toEqual([]);

    let dismissed: AbortSignal | undefined;
    cleanup.showMessageBox.mockImplementationOnce(async (_window, { signal }: { signal: AbortSignal }) => {
      dismissed = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve({ response: 0 }), { once: true }));
    });
    const stop = new AbortController();
    const cancelled = expect(request(stop.signal)).rejects.toThrow("已停止等待");
    await vi.waitFor(() => expect(dismissed).toBeDefined());
    stop.abort();
    await cancelled;
    await vi.waitFor(() => expect(dismissed?.aborted).toBe(true));
    await expect(host.request(identity.deviceId, "create", create)).rejects.toThrow("未授权");

    await expect(list()).resolves.toEqual([]);
    cleanup.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(request()).resolves.toMatchObject({ status: "granted", deviceId: identity.deviceId });
    await expect(request()).resolves.toMatchObject({ status: "already_granted" });
    expect(cleanup.showMessageBox).toHaveBeenCalledTimes(3);
    const rows = await list() as { id: string }[];
    expect(rows.map(row => row.id).sort()).toEqual([project.id, "second"].sort());
    await expect(host.request(identity.deviceId, "create", { ...create, projectId: "outside" })).rejects.toThrow("未授权");
    await expect(host.request(identity.deviceId, "create", create)).resolves.toMatchObject({ sessionId: create.operationId });
    await grantMiBoDesktopProject(home, { instanceId: identity.instanceId, enabled: false });
    await expect(list()).resolves.toEqual([]);
    await expect(host.request(identity.deviceId, "create", create)).rejects.toThrow("未授权");
  } finally {
    cleanup.showMessageBox.mockReset();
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
      const identity = host!.pair(label, undefined, label === "device-a");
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

it("allows paired clients to edit role and appearance without managing the host, and checks role revisions", async () => {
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
    const before = await invoke("role-settings"), input = [{ role: { personality: "清楚具体", rules: "回答简短" }, revision: before.revision }];
    await expect(rpcRequest(url,"/chat",undefined,{method:"save-role-settings",args:input})).rejects.toThrow("请先配对");
    await expect(rpcRequest(url, "/status", phone.credential)).resolves.toMatchObject({ access: { editRole: true, manage: false } });
    const saved = await invoke("save-role-settings", input);
    expect(saved.rules).toBe("回答简短");
    await expect(invoke("role-settings")).resolves.toEqual(saved);
    await expect(invoke("save-role-settings", input)).rejects.toThrow("已更新");
    for (const method of ["save-profile", "configure", "save-providers", "copy-provider"]) {
      await expect(invoke(method)).rejects.toThrow("管理设备");
    }
    await link.close(); link = open(); url = `http://127.0.0.1:${await link.listen("127.0.0.1", 0)}`;
    await expect(invoke("role-settings")).resolves.toEqual(saved);
    await rpcRequest(url,"/revoke",admin.credential,{deviceId:phone.deviceId});
    await expect(invoke("save-role-settings",[{role:null,revision:saved.revision}])).rejects.toThrow("请先配对");
    expect(roles.role()).toEqual(saved);
  } finally { await link.close(); rmSync(root, { recursive: true, force: true }); }
});
