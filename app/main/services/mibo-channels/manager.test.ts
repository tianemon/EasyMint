import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotAnswer } from "./answer";
import { ChannelStore } from "./storage";
import { ChannelHistory } from "./history";
import { connectionTool, noticeTools, platformTools } from "./tools";
import { MiBoChannelManager } from "./manager";
import { enterpriseTransports } from "./enterprise-transports";
import { personalTransports } from "./personal-transports";
import { ChannelSupersededError, type ChannelMessage, type ChannelOptions, type ChannelTransport } from "./types";

const owner = { clientId: "desktop", canManage: () => true };
const other = { clientId: "mobile", canManage: () => true };
const guest = { clientId: "guest", canManage: () => false };
const loginRequest = { instanceId: randomUUID(), revision: 0 };
const draft = { ...loginRequest, id: "qq", enabled: true, values: { appId: "qq-id", appSecret: "private-secret" }, allowedSenders: ["alice"] };
const roots: string[] = [], managers: MiBoChannelManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map(manager => manager.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function message(id: string, senderId = "alice", peerId = "room1") {
  return { externalId: id, text: "text-" + id, senderId, peerId, reply: vi.fn<ChannelMessage["reply"]>().mockResolvedValue() };
}

function roomMessage(id:string,sender="alice",groupId="room1"){
  return {...message(id,sender,"groups:"+groupId),direct:false,groupId};
}

function fixture(trafficAlert?: ConstructorParameters<typeof MiBoChannelManager>[7], extra: ChannelTransport[] = [], chatGeneration?:()=>string|undefined) {
  const root = mkdtempSync(join(tmpdir(), "mibo-test-channels-"));
  roots.push(root);
  const folder = join(root, ".mibo-connections");
  const answer = vi.fn<BotAnswer>(async (_source, text) => "response for " + text);
  const startLogin = vi.fn<ConstructorParameters<typeof MiBoChannelManager>[4]>();
  const changed = vi.fn();
  const running = (options: ChannelOptions) => {
    options.status("connected");
    return new Promise<void>(resolve => options.signal.addEventListener("abort", () => resolve(), { once: true }));
  };
  // Use the shipped field/capability definitions; only network transports are replaced.
  const transports = [...personalTransports, ...extra].map(platform => ({ ...platform, start: vi.fn(running) }));
  const starts = new Map(transports.map(transport => [transport.id, transport.start]));
  function create() {
    const manager = new MiBoChannelManager(root, loginRequest.instanceId, transports, answer, startLogin, changed, undefined, trafficAlert, undefined, chatGeneration);
    managers.push(manager);
    manager.start();
    return manager;
  }
  return { folder, answer, startLogin, changed, starts, qq: starts.get("qq")!, weixin: starts.get("weixin")!, create, manager: create() };
}

describe("channel host configuration", () => {
  it.each([...personalTransports, ...enterpriseTransports])("$name: persists a pause, reconnects with retained credentials, and forgets only on explicit unlink", async ({id, fields}) => {
    const { manager, create, starts, answer } = fixture(undefined, enterpriseTransports);
    const run = starts.get(id)!;
    let rejectOld!: (reason: Error) => void;
    run.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectOld = reject; }));
    const credentials = Object.fromEntries(fields.map(({key}) => [key, "fixture-" + key]));
    const publicFields = fields.filter(field => !field.secret).map(field => field.key);
    const clearSecrets = fields.filter(field => field.secret).map(field => field.key);
    const base = { instanceId:loginRequest.instanceId, id, allowedSenders:["alice"], values:{} };
    const row = (result: ReturnType<typeof manager.read>) => result.channels.find(channel => channel.id === id)!;

    expect(row(manager.save({ ...base, revision:0, enabled:true, values:credentials, ownerSenderId:"alice" }, owner)).status).toBe("connecting");
    const pending = run.mock.lastCall![0];
    const paused = row(manager.save({ ...base, revision:1, enabled:false }, owner));
    expect(paused).toMatchObject({ revision:2, enabled:false, status:"disabled", ownerSenderId:"alice", configuredSecrets:clearSecrets });
    expect(pending.signal.aborted).toBe(true);
    pending.status("connected");
    pending.status("error", "obsolete");
    pending.saveCursor?.("obsolete");
    rejectOld(new ChannelSupersededError("obsolete"));
    await pending.receive({ ...message("late"), direct:true });
    expect(answer).not.toHaveBeenCalled();
    expect(row(manager.read(owner))).toEqual(paused);

    await manager.close();
    const reopened = create();
    expect(row(reopened.read(owner))).toEqual(paused);
    expect(run).toHaveBeenCalledOnce();
    const connected = row(reopened.save({ ...base, revision:2, enabled:true }, owner));
    expect(connected).toMatchObject({ revision:3, status:"connected", configuredSecrets:clearSecrets, allowedSenders:["alice"], ownerSenderId:"alice" });
    expect(run).toHaveBeenCalledTimes(2);
    const active = run.mock.lastCall![0];
    expect(active.credentials).toEqual(credentials);
    expect(active.cursor).toBeUndefined();
    pending.status("error", "obsolete");
    expect(row(reopened.read(owner))).toEqual(connected);

    const unlink = { ...base, revision:3, enabled:false, clearSecrets, values:Object.fromEntries(publicFields.map(key => [key, ""])) };
    expect(() => reopened.save({...unlink,ownerSenderId:"alice"}, owner)).toThrow("重新绑定");
    expect(row(reopened.read(owner))).toEqual(connected);
    expect(active.signal.aborted).toBe(false);
    const removed = row(reopened.save({ ...unlink, allowedSenders:[], ownerSenderId:"" }, owner));
    expect(removed).toMatchObject({ revision:4, enabled:false, status:"disabled", values:{}, configuredSecrets:[], allowedSenders:[], ownerSenderId:"" });
    expect(active.signal.aborted).toBe(true);
    await reopened.close();
    const unlinked = create();
    active.status("error", "obsolete");
    expect(row(unlinked.read(owner))).toEqual(removed);
    expect(() => unlinked.save({ ...base, revision:4, enabled:true, allowedSenders:[] }, owner)).toThrow("必需");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("drops the previous attempt's failure while the next connection is pending", async () => {
    const { manager, qq } = fixture();
    qq.mockRejectedValueOnce(new Error("obsolete gateway failure")).mockImplementationOnce(({signal}) =>
      new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), {once:true})));
    manager.save(draft, owner);
    await vi.waitFor(() => expect(manager.read(owner).channels[0]).toMatchObject({status:"error", error:expect.stringContaining("重试")}));
    await vi.waitFor(() => expect(qq).toHaveBeenCalledTimes(2), {timeout:3500});
    expect(manager.read(owner).channels[0]?.status).toBe("connecting");
    expect(manager.read(owner).channels[0]?.error).toBeUndefined();
  });

  it("rejects untrusted clients, stale edits, wrong instances, malformed ACLs, unknown and missing fields", () => {
    const { manager, qq, folder } = fixture();
    expect(() => manager.read(guest)).toThrow("管理");
    expect(() => manager.save(draft, guest)).toThrow("管理");
    expect(() => manager.save({ ...draft, instanceId: randomUUID() }, owner)).toThrow("切换");
    for (const patch of [{ values: { appId: "id" } }, { values: { endpoint: "https://fake.invalid" } },
      { allowedSenders: ["a b"] }, { allowedSenders: ["a\u200bb"] }, { allowedSenders: Array(129).fill("a") },
      { id: "../qq" }, { clearSecrets: ["appSecret"] }, { extra: "field" }, { revision: 5 }]) {
      expect(() => manager.save({ ...draft, ...patch }, owner)).toThrow();
    }
    expect(existsSync(folder)).toBe(false);
    expect(qq).not.toHaveBeenCalled();
    manager.save(draft, owner);
    expect(() => manager.save(draft, other)).toThrow("已被修改");
    expect(() => manager.save({ ...draft, revision: 1, values: { appId: "new-id" } }, owner)).toThrow("更新或清除");
    expect(() => manager.save({ ...draft, revision: 1, values: { appId: "new-id", appSecret: "new" },ownerSenderId:"alice" }, owner)).toThrow("重新绑定");
    expect(qq).toHaveBeenCalledTimes(1);
  });

  it("persists encrypted values, blanks preserve secrets, explicit clearing cannot leave a channel enabled", async () => {
    const { folder, manager, create, qq } = fixture();
    expect(manager.save(draft, owner).channels[0]).toMatchObject({
      values: { appId: "qq-id" }, configuredSecrets: ["appSecret"], secretLengths: { appSecret: "private-secret".length }, revision: 1, status: "connected",
    });
    const next = { ...draft, revision: 1, values: { appSecret: "" } };
    expect(JSON.stringify(manager.save(next, owner))).not.toContain("private-secret");
    expect(qq.mock.calls[0]![0].signal.aborted).toBe(true);
    const file = join(folder, "qq.enc");
    expect(readFileSync(file, "utf8")).not.toMatch(/private-secret|alice|qq-id/);
    if (process.platform !== "win32") {
      expect(statSync(folder).mode & 0o077).toBe(0);
      expect(statSync(file).mode & 0o077).toBe(0);
      expect(statSync(join(folder, "local.key")).mode & 0o077).toBe(0);
    }
    await manager.close();
    const restarted = create();
    expect(qq.mock.lastCall![0].credentials).toEqual(draft.values);
    const clear = { ...next, revision: 2, clearSecrets: ["appSecret"], allowedSenders: [] };
    expect(() => restarted.save(clear, owner)).toThrow("必需");
    expect(restarted.save({ ...clear, enabled: false }, owner).channels[0]).toMatchObject({
      configuredSecrets: [], status: "disabled", revision: 3,
    });
    expect(qq.mock.lastCall![0].signal.aborted).toBe(true);
  });

  it("isolates unreadable settings and refuses to replace a missing encryption key", async () => {
    const { folder, manager, create, qq } = fixture();
    manager.save(draft, owner);
    await manager.close();
    const file = join(folder, "qq.enc");
    writeFileSync(file, "tampered");
    rmSync(join(folder, "local.key"));
    const second = create();
    expect(second.read(owner).channels.map(c => c.status)).toEqual(["error", "disabled"]);
    expect(qq).toHaveBeenCalledTimes(1);
    expect(() => second.save(draft, owner)).toThrow("无法读取");
    expect(() => second.save({ ...draft, id: "weixin", values: { botToken: "secret" } }, owner)).toThrow("未能保存");
    expect(readFileSync(file, "utf8")).toBe("tampered");
  });
});

describe("incoming text boundaries", () => {
  it("loads QQ images only after admission, isolates groups and replies once to bad media",async()=>{
    const {manager,qq,answer}=fixture();
    manager.save({...draft,ownerSenderId:"alice"},owner);
    const receive=qq.mock.lastCall![0].receive;
    const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=","base64");
    const load=vi.fn(async()=>png);
    const stranger={...message("unknown","bob"),direct:true,text:"",images:[{load}]};
    await receive(stranger);
    expect(load).not.toHaveBeenCalled();
    expect(stranger.reply).not.toHaveBeenCalled();
    const group={...message("group","bob"),groupId:"group-room",direct:false,text:"",images:[{load}]};
    await receive(group);await receive(group);
    expect(load).toHaveBeenCalledOnce();
    expect(manager.claim()).toBeUndefined();
    expect(answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({direct:false}),"[图片]",[],expect.any(AbortSignal),
      [{type:"image",mimeType:"image/png",data:png.toString("base64")}]);
    expect(group.reply).toHaveBeenCalledOnce();
    const readError=vi.fn(async()=>{throw new Error("opaque URL auth");});
    const broken={...group,externalId:"broken",reply:vi.fn(async()=>{}),images:[{load:readError}]};
    await receive(broken);await receive(broken);
    expect(readError).toHaveBeenCalledOnce();
    expect(broken.reply).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("没能读取图片"), expect.any(AbortSignal));
    expect(answer).toHaveBeenCalledOnce();
    const failedModel={...group,externalId:"vision-error",reply:vi.fn(async()=>{})};
    answer.mockRejectedValueOnce(new Error("provider request with opaque private data"));
    await receive(failedModel);await receive(failedModel);
    expect(failedModel.reply).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("没能解析"), expect.any(AbortSignal));
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("does not count optional text-quote lookup as an image or fail the reply", async () => {
    const {manager,qq,answer}=fixture();
    manager.save({...draft,ownerSenderId:"alice"},owner);
    const receive=qq.mock.lastCall![0].receive;
    const load=vi.fn(async()=>null);
    const unknown={...message("unapproved","bob"),direct:true,images:[{load}]};
    const group={...message("quote","bob"),direct:false,groupId:"test-room",images:[{load}]};
    const self={...message("owner-quote"),direct:true,images:[{load}]};
    await receive(unknown);
    expect(load).not.toHaveBeenCalled();
    await receive(group);
    expect(group.reply).toHaveBeenCalledExactlyOnceWith("response for text-quote", expect.any(AbortSignal));
    expect(answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({direct:false}),"text-quote",[],expect.any(AbortSignal));
    await receive(self);
    expect(load).toHaveBeenCalledTimes(2);
    const pending=manager.claim();
    expect(pending?.notice).toMatchObject({text:"text-owner-quote"});
    expect(pending?.notice).not.toHaveProperty("imageCount");
    await receive({...group,externalId:"blank-quote",text:""});
    await receive({...self,externalId:"blank-owner-quote",text:""});
    expect(answer).toHaveBeenCalledTimes(1);
    expect(manager.claim()).toBeUndefined();
  });
  it("discovers senders without inference or replying; a probe never becomes a paid turn on save", async () => {
    const { manager, qq, answer } = fixture();
    manager.save({ ...draft, allowedSenders: [] }, owner);
    const probe = message("probe");
    await qq.mock.lastCall![0].receive(probe);
    const status = manager.read(owner);
    expect(status.channels[0]?.lastSenderId).toBe("alice");
    expect(JSON.stringify(status)).not.toContain(probe.text);
    manager.save({ ...draft, revision: 1 }, owner);
    await qq.mock.lastCall![0].receive(probe);
    await qq.mock.lastCall![0].receive(message("unknown", "bob"));
    expect(answer).not.toHaveBeenCalled();
    expect(probe.reply).not.toHaveBeenCalled();
  });

  it("never promotes legacy members or a group mention to private access, including after restart",async()=>{
    const {manager,create,qq,weixin,answer}=fixture();
    manager.save({...draft,allowedSenders:["alice","bob"]},owner);
    manager.save({...draft,id:"weixin",values:{botToken:"token"}},owner);
    const first=roomMessage("1"),second=roomMessage("2","bob"),another=roomMessage("1","alice","room2");
    const {receive}=qq.mock.lastCall![0];
    await Promise.all([receive(first),receive(second),receive(first),receive(another)]);
    expect(answer).toHaveBeenCalledTimes(3);
    expect(answer.mock.calls.find(([,text])=>text==="text-2")?.[2]).toMatchObject([{user:"text-1"}]);
    await manager.close();
    const next=create();
    for(const transport of [qq,weixin]){
      const incoming={...message("new-private","alice","users:alice"),direct:true};
      await transport.mock.lastCall![0].receive(incoming);
      expect(incoming.reply).not.toHaveBeenCalled();
    }
    expect(next.claim()).toBeUndefined();
    expect(answer).toHaveBeenCalledTimes(3);
    expect(next.read(owner).channels.every(c=>c.allowedSenders.length===0)).toBe(true);
  });

  it("keeps full group turns rather than clipping old text or retaining only five turns", async () => {
    const {manager,qq,answer} = fixture();
    manager.save(draft,owner);
    const {receive} = qq.mock.lastCall![0];
    const text = "字".repeat(2400) + "完整问题的尾部";
    const long = "文".repeat(9000) + "完整答复的尾部";
    answer.mockResolvedValueOnce(long);
    const first = {...roomMessage("full-start"),text};
    await receive(first);
    for(let i=0;i<6;i++) await receive(roomMessage("middle-"+i));
    await receive(roomMessage("read-back"));
    expect(first.reply).toHaveBeenCalledExactlyOnceWith(long,expect.any(AbortSignal));
    expect(answer.mock.lastCall?.[2]).toHaveLength(7);
    expect(answer.mock.lastCall?.[2][0]).toMatchObject({user:text,assistant:long});
  });

  it("does not cancel a slow valid model reply after an app-defined budget", async () => {
    vi.useFakeTimers();
    try {
      const {manager,qq,answer} = fixture();
      manager.save(draft,owner);
      let active:AbortSignal|undefined;
      answer.mockImplementationOnce(async (_source,_text,_history,signal) => {
        active=signal;
        return new Promise<string>(resolve=>setTimeout(()=>resolve("完整回复"),100_000));
      });
      const incoming=roomMessage("slow");
      const pending=qq.mock.lastCall![0].receive(incoming);
      await vi.advanceTimersByTimeAsync(80_000);
      expect(active?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      await pending;
      expect(incoming.reply).toHaveBeenCalledExactlyOnceWith("完整回复",expect.any(AbortSignal));
    } finally {vi.useRealTimers();}
  });

  it("persists cursor and bounded fingerprints across restarts without replaying group messages", async () => {
    const { manager, qq, create, answer } = fixture();
    manager.save(draft, owner);
    const old = qq.mock.lastCall![0];
    await old.receive(roomMessage("1"));
    old.saveCursor!("cursor-one");
    await manager.close();
    old.saveCursor!("cursor-after-close");
    const second = create();
    const active = qq.mock.lastCall![0];
    expect(active.cursor).toBe("cursor-one");
    await active.receive(roomMessage("1"));
    await active.receive(roomMessage("2"));
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer.mock.lastCall![2]).toMatchObject([{user:"text-1"}]);
    second.save({ ...draft, revision: 1, values: { appId: "new", appSecret: "secret" }, allowedSenders: [] }, owner);
    expect(qq.mock.lastCall![0].cursor).toBeUndefined();
  });

  it("aborts outstanding model turns and ignores callbacks from a superseded generation", async () => {
    const { manager, qq, answer } = fixture();
    manager.save(draft, owner);
    const old = qq.mock.lastCall![0];
    answer.mockImplementationOnce(() => new Promise(() => {}));
    const pending = roomMessage("1");
    const processing = old.receive(pending);
    await Promise.resolve();
    expect(answer).toHaveBeenCalledOnce();
    manager.save({ ...draft, revision: 1, enabled: false }, owner);
    await processing;
    expect(answer.mock.lastCall![3].aborted).toBe(true);
    expect(pending.reply).not.toHaveBeenCalled();
    old.status("error", "private-secret");
    await old.receive(roomMessage("2"));
    expect(answer).toHaveBeenCalledOnce();
    expect(manager.read(owner).channels[0]?.status).toBe("disabled");
  });

  it("bounds expensive calls and never exposes untrusted exception bodies", async () => {
    const { manager, qq, answer } = fixture();
    manager.save(draft, owner);
    const current = qq.mock.lastCall![0];
    current.status("error", "private-secret");
    expect(JSON.stringify(manager.read(owner))).not.toContain("private-secret");
    current.status("connected");
    answer.mockRejectedValueOnce(new Error("private-secret"));
    const failed = roomMessage("failed");
    await current.receive(failed);
    expect(failed.reply).not.toHaveBeenCalled();
    expect(manager.read(owner).channels[0]?.error).toMatch(/模型/);
    const replyFailure = roomMessage("no-confirm");
    replyFailure.reply.mockRejectedValueOnce(new Error("private-secret"));
    await current.receive(replyFailure);
    await current.receive(replyFailure);
    expect(replyFailure.reply).toHaveBeenCalledOnce();
    expect(manager.read(owner).channels[0]?.error).toMatch(/送达/);
    await current.receive({ ...roomMessage("long"), text: "a".repeat(8001) });
    for (let i = 0; i < 20; i++) await current.receive(roomMessage(String(i)));
    expect(answer).toHaveBeenCalledTimes(16);
    expect(manager.read(owner).channels[0]?.error).toMatch(/频繁/);
    expect(JSON.stringify(manager.read(owner))).not.toContain("private-secret");
  });

  it("does not retry a displaced socket, and reports iLink reauthorization without raw platform errors", async () => {
    const { manager, qq, weixin } = fixture();
    qq.mockRejectedValueOnce(new ChannelSupersededError("private-secret"));
    manager.save(draft, owner);
    await vi.waitFor(() => expect(manager.read(owner).channels[0]?.error).toMatch(/停止重连/));
    expect(qq.mock.lastCall![0].signal.aborted).toBe(true);
    manager.start();
    expect(qq).toHaveBeenCalledOnce();
    manager.save({ ...draft, id: "weixin", values: { botToken: "secret" } }, owner);
    weixin.mock.lastCall![0].status("error", "WEIXIN_SESSION_EXPIRED");
    expect(manager.read(owner).channels[1]?.error).toMatch(/重新扫码/);
    manager.save({ ...draft, revision: 1 }, owner);
    expect(qq).toHaveBeenCalledTimes(2);
    expect(manager.read(owner).channels[0]?.status).toBe("connected");
  });
});

describe("iLink login ownership and cancellation", () => {
  it("keeps the QR and PIN challenge on the initiating device; binds disabled and removes previous ACLs", async () => {
    const { manager, startLogin, weixin } = fixture();
    manager.save({ ...draft, id: "weixin", enabled: false, values: { botToken: "old-secret" } }, owner);
    const request = { ...loginRequest, revision: 1 };
    let scanned!: () => void;
    const scannedEvent = new Promise<void>(resolve => { scanned = resolve; });
    const received = vi.fn();
    startLogin.mockImplementationOnce(async ({ onQR, onScanned, onPIN }) => {
      onQR("private-qr");
      await scannedEvent;
      onScanned();
      received(await onPIN());
      return { botToken: "new-secret" };
    });
    expect(() => manager.weixinLogin(request, guest, "begin")).toThrow("管理");
    const { loginId } = manager.weixinLogin(request, owner, "begin").channels[1]!.login!;
    expect(manager.read(owner).channels[1]?.login).toEqual({ loginId, state: "pending", qrContent: "private-qr" });
    expect(manager.read(other).channels[1]?.login).toBeUndefined();
    expect(() => manager.weixinLogin({ ...request, loginId }, other, "cancel")).toThrow("另一台");
    scanned();
    await Promise.resolve();
    const { challengeId } = manager.read(owner).channels[1]!.login!;
    expect(manager.read(owner).channels[1]?.login).toEqual({ loginId, challengeId, state: "pin_required" });
    const submission = { ...request, loginId, challengeId, pin: "001234" };
    expect(() => manager.submitPin(submission, guest)).toThrow("管理");
    expect(() => manager.submitPin(submission, other)).toThrow("发起扫码");
    expect(() => manager.submitPin({ ...submission, pin: "1111a" }, owner)).toThrow("格式");
    expect(() => manager.submitPin({ ...submission, revision: 0 }, owner)).toThrow("修改");
    const result = manager.submitPin(submission, owner);
    expect(result.channels[1]?.login).toEqual({ loginId, state: "scanned" });
    expect(JSON.stringify(result)).not.toMatch(/private-qr|001234|old-secret/);
    expect(() => manager.submitPin(submission, owner)).toThrow("发起扫码");
    await vi.waitFor(() => expect(manager.read(owner).channels[1]?.revision).toBe(2));
    expect(received).toHaveBeenCalledExactlyOnceWith("001234");
    expect(manager.read(owner).channels[1]).toMatchObject({ status: "disabled", allowedSenders: [], configuredSecrets: ["botToken"] });
    expect(manager.read(owner).channels[1]?.login).toBeUndefined();
    expect(JSON.stringify(manager.read(owner))).not.toContain("new-secret");
    expect(weixin).not.toHaveBeenCalled();
    manager.save({ ...draft, revision: 2, id: "weixin", values: {} }, owner);
    expect(weixin.mock.lastCall![0].credentials).toEqual({ botToken: "new-secret" });
    expect(() => manager.weixinLogin({ ...request, revision: 3 }, owner, "begin")).toThrow("停用");
  });

  it("does not bind an abandoned QR even if a late provider response arrives", async () => {
    const { manager, startLogin, changed } = fixture();
    let confirm!: (credentials: Record<string, string>) => void;
    startLogin.mockImplementation(() => new Promise(resolve => { confirm = resolve; }));
    manager.weixinLogin(loginRequest, owner, "begin");
    manager.weixinLogin({ ...loginRequest, loginId: manager.read(owner).channels[1]!.login!.loginId }, owner, "cancel");
    expect(startLogin.mock.lastCall![0].signal.aborted).toBe(true);
    confirm({ botToken: "private-secret" });
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    const temporary = { clientId: "lost", canManage: vi.fn(() => true) };
    manager.weixinLogin(loginRequest, temporary, "begin");
    temporary.canManage.mockReturnValue(false);
    confirm({ botToken: "private-secret" });
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    manager.weixinLogin(loginRequest, owner, "begin");
    manager.save({ ...draft, id: "weixin", enabled: false, values: {} }, other);
    confirm({ botToken: "private-secret" });
    await Promise.resolve();
    expect(changed).toHaveBeenCalledOnce();
    expect(manager.read(owner).channels[1]?.configuredSecrets).toEqual([]);
  });

  it("rejects stale QR cancellations and PIN submissions across attempts and rounds on the same device", async () => {
    const { manager, startLogin } = fixture();
    startLogin.mockImplementation(async ({ onPIN }) => {
      await onPIN();
      return { botToken: await onPIN() };
    });
    const pin = () => {
      const { loginId, challengeId } = manager.read(owner).channels[1]!.login!;
      return { ...loginRequest, loginId, challengeId, pin: "0001" };
    };
    manager.weixinLogin(loginRequest, owner, "begin");
    const old = pin();
    const cancel = { ...loginRequest, loginId: old.loginId };
    manager.weixinLogin(loginRequest, owner, "begin");
    expect(pin()).toEqual(old);
    manager.weixinLogin(cancel, owner, "cancel");
    manager.weixinLogin(loginRequest, owner, "begin");
    const first = pin();
    expect(first.loginId).not.toBe(old.loginId);
    expect(() => manager.weixinLogin(cancel, owner, "cancel")).toThrow("已变更");
    expect(() => manager.submitPin(old, owner)).toThrow("发起扫码");
    manager.submitPin(first, owner);
    await Promise.resolve();
    const second = pin();
    expect(second.loginId).toBe(first.loginId);
    expect(second.challengeId).not.toBe(first.challengeId);
    expect(() => manager.submitPin(first, owner)).toThrow("发起扫码");
    manager.submitPin(second, owner);
    await vi.waitFor(() => expect(manager.read(owner).channels[1]?.revision).toBe(1));
  });

  it("caps PIN attempts, maps expiration, masks provider errors and aborts a pending PIN on close", async () => {
    const { manager, startLogin } = fixture();
    startLogin.mockImplementationOnce(async ({ onPIN }) => {
      for (let i = 0; i < 4; i++) await onPIN();
      return { botToken: "unexpected" };
    });
    manager.weixinLogin(loginRequest, owner, "begin");
    for (let i = 0; i < 3; i++) {
      const { loginId, challengeId } = manager.read(owner).channels[1]!.login!;
      manager.submitPin({ ...loginRequest, loginId, challengeId, pin: "1" }, owner);
      await Promise.resolve();
    }
    await vi.waitFor(() => expect(manager.read(owner).channels[1]?.login?.error).toMatch(/次数/));
    startLogin.mockRejectedValueOnce(new Error("WEIXIN_QR_EXPIRED"));
    manager.weixinLogin(loginRequest, owner, "begin");
    await Promise.resolve();
    expect(manager.read(owner).channels[1]?.login?.error).toMatch(/过期/);
    startLogin.mockRejectedValueOnce(new Error("private-secret"));
    manager.weixinLogin(loginRequest, owner, "begin");
    await Promise.resolve();
    expect(JSON.stringify(manager.read(owner))).not.toContain("private-secret");
    startLogin.mockImplementationOnce(async ({ onPIN }) => ({ botToken: await onPIN() }));
    manager.weixinLogin(loginRequest, owner, "begin");
    await manager.close();
    expect(startLogin.mock.lastCall![0].signal.aborted).toBe(true);
    expect(() => manager.submitPin({ ...loginRequest, pin: "1" }, owner)).toThrow("关闭");
  });
});

describe("public QQ group settings", () => {
  const profile = { groupId: "room_A", duties: "项目答疑", style: "witty" };
  const group = (id: string, room = "room_A", sender = "alice") =>
    ({ ...message(id, sender, "groups:" + room), direct: false, groupId: room });

  const common = { ...loginRequest, id:"group-defaults", groupDefaults: {
    duties:"通用职责", style:"gentle", mode:"short", ttlMinutes:0, maxRounds:2, maxChars:0,
  } };

  it("persists unique blocked mentions before model admission and alerts only management across reconnects", async () => {
    const alert = vi.fn();
    const { manager, create, qq, answer, folder } = fixture(alert);
    manager.save(draft, owner);
    const { receive } = qq.mock.lastCall![0];
    const blocked = (id: string) => ({ ...group(id, "room_A", "privateSender"), text: "" });
    await receive({ ...message("dm", "stranger"), direct: true });
    await receive({ ...group("unknown"), groupId: undefined });
    for (let i = 0; i < 7; i++) await receive(blocked("event" + i));
    await receive(blocked("event1"));
    expect(alert).not.toHaveBeenCalled();
    await manager.close();
    const restarted = create();
    const next = qq.mock.lastCall![0].receive;
    await next(blocked("event1"));
    expect(restarted.read(owner).groupTraffic).toMatchObject([{ received: 7, blocked: 7 }]);
    await next({ ...blocked("event8"), text: "" });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toMatchObject({ channel: "qq", groupId: "room_A", received: 8,
      blocked: 8, alert: { kind: "member", count: 8, member: expect.stringMatching(/^[a-f0-9]{8}$/) } });
    await next(blocked("event9"));
    expect(() => restarted.read(guest)).toThrow("管理");
    expect(restarted.claim()).toBeUndefined();
    expect(answer).not.toHaveBeenCalled();
    await restarted.close();
    const fresh = create();
    const summary = fresh.read(owner).groupTraffic;
    expect(summary).toMatchObject([{ received: 9, blocked: 9, alert: { id: alert.mock.calls[0]![0].alert.id, count: 9 } }]);
    expect(JSON.stringify(summary)).not.toMatch(/privateSender|privateBody|event9/);
    expect(readFileSync(join(folder, "history.sqlite"), "utf8")).not.toMatch(/privateSender|privateBody|event9/);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(fresh.read(owner).channels[0]?.groupChat?.knownGroupIds).toContain("room_A");
    const reset = fresh.clearHistory({ instanceId: draft.instanceId, id: "qq", revision: 1,
      groupId: "room_A", confirmed: true }, owner);
    expect(reset.groupTraffic).toEqual(summary);
  });

  it("aggregates distinct members by room, counts rate rejects, expires incidents and resets cooldown", async () => {
    const alert = vi.fn();
    const { manager, qq, answer } = fixture(alert);
    manager.save(draft, owner);
    const receive = qq.mock.lastCall![0].receive;
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    try {
      clock.mockReturnValue(start);
      for (let i = 0; i < 19; i++) await receive(group("event" + i, "room_A", "person" + i));
      await receive(group("separate", "room_B", "person0"));
      expect(alert).not.toHaveBeenCalled();
      await receive(group("event19", "room_A", "person19"));
      expect(alert.mock.calls[0]![0].alert).toMatchObject({ kind: "group", count: 20 });
      for (let i = 0; i < 17; i++) await receive(group("next" + i, "room_A", "repeat"));
      expect(manager.read(owner).groupTraffic![0]).toMatchObject({ received: 37, blocked: 1, alert: { count: 37 } });
      expect(answer).toHaveBeenCalledTimes(37);
      expect(alert).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(start + 600_001);
      for (let i = 0; i < 8; i++) await receive(group("fresh" + i));
      expect(alert).toHaveBeenCalledTimes(2);
      expect(alert.mock.calls[1]![0].alert).toMatchObject({ kind: "member", count: 8 });
      clock.mockReturnValue(start + 90_000_000);
      expect(manager.read(owner).groupTraffic).toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it("keeps shared group history past legacy round and character settings without mixing rooms", async () => {
    const { manager, qq, answer, create, folder } = fixture();
    expect(() => manager.save(common, guest)).toThrow("管理");
    expect(() => manager.save({ ...common, instanceId: randomUUID() }, owner)).toThrow("刷新");
    expect(manager.save(common,owner).groupDefaults).toMatchObject({revision:1,duties:"通用职责"});
    expect(() => manager.save(common,owner)).toThrow("刷新");
    const both = { ...draft,allowedSenders:["alice","bob"] };
    manager.save(both, owner);
    await qq.mock.lastCall![0].receive(group("probe","room_B","other"));
    manager.save({...both,revision:1,groupChat:{groups:[{groupId:"room_B",duties:"",maxRounds:0,maxChars:1000}]}},owner);
    const {receive} = qq.mock.lastCall![0];
    answer.mockClear(); // A verified discovery @ now receives an ordinary group reply.
    await Promise.all([receive(group("FIRST")), receive(group("SECOND","room_A","bob"))]);
    expect(answer.mock.calls[0]![0].group).toEqual({duties:"通用职责",style:"gentle"});
    const first = answer.mock.calls[0]![0].session!.sender;
    expect(answer.mock.calls[1]![0].session!.sender).not.toBe(first);
    expect(answer.mock.calls[1]![2]).toEqual([{user:"text-FIRST",assistant:"response for text-FIRST",sender:first}]);
    expect(manager.read(owner).channels[0]!.historyCount).toBe(3); // two in A, one in B
    expect(readFileSync(join(folder,"history.sqlite")).includes(Buffer.from("text-FIRST"))).toBe(true);
    await receive(group("third"));
    expect(answer.mock.lastCall![2].map(turn=>turn.user)).toEqual(["text-FIRST","text-SECOND"]);
    await receive(group("four","room_B"));
    await receive(group("five","room_B"));
    expect(manager.read(owner).channels[0]!.historyCount).toBe(6);
    await receive({...group("large","room_B"),text:"汉".repeat(1000)});
    expect(manager.read(owner).channels[0]!.historyCount).toBe(7);
    await manager.close();
    const restarted = create();
    expect(restarted.read(owner).groupDefaults).toMatchObject({revision:1,duties:"通用职责"});
    await qq.mock.lastCall![0].receive(group("sixth"));
    expect(answer.mock.lastCall![2].map(turn=>turn.user)).toEqual(["text-FIRST","text-SECOND","text-third"]);
  });

  it("keeps group history beyond the old TTL and ignores unbound DMs", async () => {
    vi.useFakeTimers();
    const { manager, qq, folder } = fixture();
    try {
      manager.save({...common,groupDefaults:{...common.groupDefaults,ttlMinutes:1,maxRounds:0}}, owner);
      manager.save(draft,owner);
      const {receive} = qq.mock.lastCall![0];
      await receive(group("expired-data"));
      await receive({...message("retained-dm","alice","users:alice"),direct:true});
      expect(manager.read(owner).channels[0]!.historyCount).toBe(1);
      await vi.advanceTimersByTimeAsync(31*60_000);
      expect(manager.read(owner).channels[0]!.historyCount).toBe(1);
      const bytes=readFileSync(join(folder,"history.sqlite"));
      expect(bytes.includes(Buffer.from("expired-data"))).toBe(true);
      expect(bytes.includes(Buffer.from("retained-dm"))).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("keeps failed deliveries out of the model context while retaining records", async () => {
    const { manager, qq, answer, folder } = fixture();
    manager.save({...common,groupDefaults:{...common.groupDefaults,mode:"long",maxRounds:0}},owner);
    manager.save(draft,owner);
    const {receive}=qq.mock.lastCall![0];
    await receive(group("kept"));
    for (let i=0; i<10; i++) {
      answer.mockRejectedValueOnce(new Error("offline"));
      await receive(group("failed-marker-" + i));
    }
    expect(manager.read(owner).channels[0]!.historyCount).toBe(11);
    expect(readFileSync(join(folder,"history.sqlite")).toString()).toContain("failed-marker-0");
    await receive(group("recovered"));
    expect(answer.mock.lastCall![2].map(turn=>turn.user)).toEqual(["text-kept"]);
  });

  it("keeps a rolling summary per room, resets pending work safely, and never revives old deliveries", async () => {
    const { manager, qq, answer, folder, create } = fixture();
    manager.save({...common,groupDefaults:{...common.groupDefaults,mode:"long",maxRounds:0}},owner);
    const bound = {...draft,ownerSenderId:"alice",allowedSenders:["alice","bob"]};
    manager.save(bound,owner);
    await qq.mock.lastCall![0].receive(group("probe","room_A","guest"));
    manager.save({...bound,revision:1,groupChat:{groups:[profile]}},owner);
    const {receive}=qq.mock.lastCall![0];
    await receive(group("summarized-away"));
    answer.mockImplementationOnce(async source=>{
      source.session!.compact!(2,"room-private-summary");
      return "ok";
    });
    await receive(group("recent-turn","room_A","bob"));
    await receive(group("other-room","room_B"));
    expect(answer.mock.lastCall![0].session!.summary).toBeUndefined();
    await manager.close();
    expect(readFileSync(join(folder,"history.sqlite")).includes(Buffer.from("summarized-away"))).toBe(true);
    const restarted = create();
    const inbox=qq.mock.lastCall![0];
    await inbox.receive({...message("untouched-dm","alice","users:alice"),direct:true});
    const reset={...loginRequest,revision:2,id:"qq",groupId:"room_A",confirmed:true};
    for (const groupId of ["", undefined, "absent", "x y"]) {
      expect(()=>restarted.clearHistory({...reset,groupId},owner)).toThrow();
    }
    expect(()=>restarted.clearHistory(reset,guest)).toThrow("管理");
    expect(()=>restarted.clearHistory({...reset,revision:1},owner)).toThrow("修改");
    let release!: (value:string)=>void;
    answer.mockImplementationOnce(() => new Promise<string>(resolve => {release=resolve;}));
    const running=group("slow"), waiting=group("waiting","room_A","bob");
    const pending=[inbox.receive(running),inbox.receive(waiting)];
    await Promise.resolve();
    const [source,,oldHistory] = answer.mock.lastCall!;
    expect(source.session?.summary).toBe("room-private-summary");
    expect(oldHistory.map(turn=>turn.user)).toEqual(["text-recent-turn"]);
    expect(restarted.clearHistory(reset,owner).resetGroup).toEqual({id:"qq",groupId:"room_A"});
    expect(()=>source.session!.compact!(1,"late-summary")).toThrow();
    release("late");
    await Promise.all(pending);
    await inbox.receive(waiting);
    expect(running.reply).not.toHaveBeenCalled();
    expect(waiting.reply).not.toHaveBeenCalled();
    const bytes = readFileSync(join(folder,"history.sqlite")).toString();
    expect(bytes).not.toMatch(/room-private-summary|summarized-away|recent-turn|late-summary|text-slow|text-waiting/u);
    expect(restarted.claim()!.notice.text).toBe("text-untouched-dm");
    await inbox.receive(group("after-reset"));
    expect(answer.mock.lastCall![2]).toEqual([]);
    expect(answer.mock.lastCall![0].session!.summary).toBeUndefined();
    expect(answer.mock.lastCall![0].group?.duties).toBe("项目答疑");
    await inbox.receive(group("after-other","room_B"));
    expect(answer.mock.lastCall![2][0]!.user).toBe("text-other-room");
  });

  it("lets unlisted QQ members talk only through a verified group @ while keeping configuration and owner DMs separate", async () => {
    const { manager, qq, answer } = fixture();
    const setup = { ...draft, allowedSenders: [] };
    const request = { ...setup, revision: 1, groupChat: { groups: [profile] } };
    manager.save(setup, owner);
    const { receive } = qq.mock.lastCall![0];
    const ownDM = { ...group("spoof"), senderId:"my-private-id", direct: true, text: "groups:room_A" };
    await receive(ownDM);
    expect(() => manager.save(request, owner)).toThrow("该群");
    const member = group("1","room_A","unlisted-member");
    await receive(member);
    await receive(group("2", "room_B"));
    await receive(group("3"));
    expect(member.reply).toHaveBeenCalledExactlyOnceWith("response for text-1", expect.any(AbortSignal));
    expect(ownDM.reply).not.toHaveBeenCalled();
    expect(manager.read(owner).channels[0]).toMatchObject({
      lastSenderId:"my-private-id", lastSenderDirect:true, historyCount: 3,
      groupChat: { lastGroupId: "room_A", knownGroupIds: ["room_A","room_B"], groups: [] },
    });
    expect(manager.read(owner).channels[1]?.groupChat).toBeUndefined();
    expect(() => manager.save(request, guest)).toThrow("管理");
    for (const groups of [[profile,profile], [{...profile,style:"private"}], [{...profile,address:"禁用的群称呼"}],
      [{...profile,duties:"x".repeat(2001)}], [{...profile,ownerSenderId:"alice"}]]) {
      expect(() => manager.save({ ...request, groupChat: { groups } }, owner)).toThrow("无效");
    }
    expect(() => manager.save({ ...draft, id: "weixin", values: { botToken: "fake" },
      groupChat: { groups: [] } }, owner)).toThrow("不支持");
    manager.save(request, owner);
    await qq.mock.lastCall![0].receive(group("4"));
    expect(answer).toHaveBeenCalledTimes(4);
    expect(manager.claim()).toBeUndefined();
  });

  it("persists per-room public fields without leaking them to DMs, other rooms, or a new bot", async () => {
    const { manager, create, folder, qq, answer } = fixture();
    manager.save(draft, owner);
    await qq.mock.lastCall![0].receive(group("1", "room_A", "guest"));
    await qq.mock.lastCall![0].receive(group("2", "room_B", "guest"));
    const groups = [profile,{ groupId: "room_B", duties: "答数学问题" }];
    manager.save({ ...draft, revision: 1, groupChat: { groups } }, owner);
    manager.save({ ...draft, revision: 2 }, owner); // Older clients omit the new field.
    await manager.close();
    expect(readFileSync(join(folder, "qq.enc"), "utf8")).not.toContain(profile.duties);
    const restarted = create();
    expect(restarted.read(owner).channels[0]?.groupChat?.groups).toEqual(groups);
    answer.mockClear();
    const { receive } = qq.mock.lastCall![0];
    await receive(group("3"));
    await receive(group("4", "room_B"));
    await receive(group("5", "room_C"));
    await receive({ ...message("6", "alice", "users:alice"), direct: true });
    expect(answer.mock.calls.map(([source]) => source.group)).toEqual([
      { duties: profile.duties, style: profile.style },
      { duties: "答数学问题" }, {duties:""},
    ]);
    restarted.save({ ...draft, revision: 3, groupChat: {groups: []} }, owner);
    expect(restarted.read(owner).channels[0]?.groupChat?.groups).toEqual([]);
    restarted.save({ ...draft, revision: 4, groupChat: {groups: [{...profile,groupId:"room_C"}]} }, owner);
    restarted.save({ ...draft, revision: 5, allowedSenders: [], values: { appId: "new", appSecret: "new" } }, owner);
    expect(restarted.read(owner).channels[0]?.groupChat).toMatchObject({ knownGroupIds: [], groups: [] });
  });
});

describe("bound owner inbox", () => {
  const bound = { ...draft, ownerSenderId: "alice", allowedSenders: ["alice","bob"] };
  const direct = (id: string) => ({ ...message(id), direct: true, route: "private-provider-token" });
  const clear = { ...loginRequest, revision: 1, id: "qq", confirmed: true };
  const signal = new AbortController().signal;
  it("restores queued owner images and releases the media bytes after the original reply",async()=>{
    const {manager,qq,create,folder}=fixture();
    manager.save(bound,owner);
    const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=","base64");
    const incoming={...direct("media"),text:"",images:[{load:async()=>png}]};
    await qq.mock.lastCall![0].receive(incoming);
    await manager.close();
    const restarted=create();
    const send=vi.fn(async()=>{});
    qq.mock.lastCall![0].restoreReply!(send);
    const job=restarted.claim()!;
    expect(job.notice).toMatchObject({text:"[图片]",imageCount:1});
    expect(job.images).toEqual([{type:"image",mimeType:"image/png",data:png.toString("base64")}]);
    await job.reply("收到原图",signal);
    expect(send).toHaveBeenCalledExactlyOnceWith("private-provider-token","收到原图",expect.any(AbortSignal));
    expect(incoming.reply).not.toHaveBeenCalled();
    const db=new DatabaseSync(join(folder,"history.sqlite"),{readOnly:true});
    try {expect(db.prepare("SELECT state, images FROM messages").get()).toMatchObject({state:"sent",images:null});}
    finally{db.close();}
  });
  it("keeps legacy platform configurations working without retaining or exposing the old address", async () => {
    const { manager, qq, answer, create, folder } = fixture();
    const retired = "never-use-legacy-name";
    // Older clients can still save unrelated settings, without bringing the old feature back.
    expect(manager.save({ ...bound, ownerAddress: retired }, owner).channels[0]?.ownerSenderId).toBe("alice");
    await manager.close();
    // A real encrypted configuration left by an older host must remain readable.
    const box = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", readFileSync(join(folder, "local.key")), box);
    cipher.setAAD(Buffer.from(loginRequest.instanceId + ":qq"));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({
      version:1, revision:1, enabled:true, credentials:draft.values, ownerSenderId:"alice",
      allowedSenders:bound.allowedSenders, seen:[], account:randomUUID(), ownerAddress:retired,
    })), cipher.final()]);
    writeFileSync(join(folder, "qq.enc"), Buffer.concat([box, cipher.getAuthTag(), ciphertext]).toString("base64"));
    const restarted = create();
    const { receive } = qq.mock.lastCall![0];
    expect(qq.mock.lastCall![0].credentials).toEqual(draft.values);
    expect(restarted.read(owner).channels[0]).toMatchObject({ ownerSenderId:"alice", status:"connected", revision:1 });
    expect(restarted.read(owner).channels[0]).not.toHaveProperty("ownerAddress");
    await receive({ ...message("group", "alice", "groups:room"), direct:false, groupId:"room" });
    await receive({ ...message("guest", "bob", "users:bob"), direct:true });
    expect(restarted.read(owner).channels[0]?.allowedSenders).toEqual(["alice"]);
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0]![0].direct).toBe(false);
    expect(JSON.stringify(answer.mock.calls)).not.toContain(retired);
    await receive(direct("owner"));
    const job = restarted.claim()!;
    expect(job).not.toHaveProperty("ownerAddress");
    expect(JSON.stringify(job.notice)).not.toContain(retired);
    job.finish(true);
    expect(restarted.save({ ...bound, revision:1, autoWake:false, ownerAddress:retired }, owner).channels[0])
      .toMatchObject({ ownerSenderId:"alice", autoWake:false, revision:2 });
  });

  it("labels WeChat separately, displays queued verified user DMs before a reply, and hides prior bindings",async()=>{
    const gen=randomUUID();
    const {manager,weixin}=fixture(undefined,[],()=>gen);
    const cfg={...bound,id:"weixin",values:{botToken:"fixture-only"}};
    manager.save(cfg,owner);
    const inbox=weixin.mock.lastCall![0];
    await inbox.receive(direct("wx"));
    await inbox.receive({...direct("not-owner"),senderId:"bob"});
    manager.saveFromClient({...loginRequest,id:"chat-display",enabled:true},owner);
    const rows=()=>manager.chatDisplay(owner,gen,[],80).platformMessages;
    expect(rows()).toMatchObject([{platform:"weixin",role:"user",text:"text-wx"}]);
    const turn=manager.claim()!;await turn.reply("微信已发送",signal);turn.finish(true);
    expect(rows()).toMatchObject([{role:"user"},{platform:"weixin",role:"assistant",text:"微信已发送"}]);
    manager.save({...cfg,revision:1,values:{},ownerSenderId:"bob"},owner);
    expect(rows()).toEqual([]);
  });

  it("opt-in chat projection is generation-, account- and manager-scoped and keeps the exact original on a real-route delivery failure", async()=>{
    const {manager,create,qq}=fixture();
    const gen=randomUUID();
    let tick=Date.now();vi.spyOn(Date,"now").mockImplementation(()=>++tick);
    manager.save(bound,owner);
    const display=(enabled:boolean,revision:number)=>({...loginRequest,id:"chat-display",revision,enabled});
    const page=()=>manager.chatDisplay(owner,gen,[],80);
    expect(manager.read(owner).platformChatDisplay).toEqual({enabled:false,revision:0});
    const online=qq.mock.lastCall![0];
    await online.receive(direct("one"));
    const one=manager.claim()!;
    manager.bindChatGeneration(one.notice.id,gen);
    await one.reply("sent by tool, not the model draft",signal);one.finish(true);
    await online.receive({...direct("two"),reply:async()=>{throw Error("network");}});
    const two=manager.claim()!;
    manager.bindChatGeneration(two.notice.id,gen);
    await expect(two.reply("unconfirmed reply",signal)).rejects.toThrow();two.finish(false);
    await online.receive(roomMessage("group"));
    await online.receive({...message("guest","bob"),direct:true});
    expect(page()).toEqual({});
    expect(()=>manager.saveFromClient(display(true,0),guest)).toThrow();
    expect(()=>manager.saveFromClient({...display(true,0),instanceId:randomUUID()},owner)).toThrow();
    manager.saveFromClient(display(true,0),owner);
    expect(()=>manager.saveFromClient(display(false,0),owner)).toThrow();
    expect(manager.chatDisplay(guest,gen,[],80)).toEqual({});
    expect(manager.chatDisplay(owner,randomUUID(),[one.notice.id],80).platformMessages).toEqual([]);
    expect(page().platformMessages?.map(m=>[m.platform,m.role,m.text])).toEqual([
      ["qq","user","text-one"],["qq","assistant","sent by tool, not the model draft"],["qq","user","text-two"],["qq","assistant","unconfirmed reply"]]);
    expect(page().platformMessages?.at(-1)).toMatchObject({issue:"平台未确认送达，已保留原回复"});
    expect(manager.toolAccess("qq",owner,"history","unconfirmed reply",1)).toMatchObject([
      {reply:"unconfirmed reply",state:"unknown",deliveryError:"平台未确认送达，已保留原回复"},
    ]);
    expect(manager.chatDisplay(owner,gen,[],1)).toMatchObject({hasOlderPlatformMessages:true,platformMessages:[{}]});
    await online.receive(direct("legacy"));
    const legacy=manager.claim()!;legacy.finish(true);
    expect(page().platformMessages).toHaveLength(4);
    expect(manager.chatDisplay(owner,gen,[legacy.notice.id],80).platformMessages).toHaveLength(5);
    await manager.close();const next=create();
    expect(next.read(owner).platformChatDisplay).toEqual({enabled:true,revision:1});
    expect(next.chatDisplay(owner,gen,[],80).platformMessages).toHaveLength(4);
    next.saveFromClient(display(false,1),owner);
    expect(next.chatDisplay(owner,gen,[],80)).toEqual({});
    next.saveFromClient(display(true,2),owner);
    next.clearHistory(clear,owner);
    expect(next.chatDisplay(owner,gen,[legacy.notice.id],80).platformMessages).toEqual([]);
    vi.restoreAllMocks();
  });

  it("blocks non-owner DMs, exposes only owner history and scopes management to a paired manager", async () => {
    const { manager, qq, answer, folder } = fixture();
    expect(() => manager.saveFromClient({ ...bound, ownerSenderId:"unknown" }, owner)).toThrow("验证码");
    manager.save(bound,owner);
    const incoming = direct("first");
    const online = qq.mock.lastCall![0];
    await online.receive(incoming);
    await online.receive(incoming);
    await online.receive(roomMessage("group"));
    await online.receive({ ...message("guest","bob"), direct:true });
    await online.receive({ ...message("bystander","mallory"), direct:true });
    expect(answer).toHaveBeenCalledOnce();
    expect(manager.read(owner).channels[0]).toMatchObject({ ownerSenderId:"alice", historyCount:2, autoWake:true });
    const status = manager.toolAccess("qq",owner,"status","",4);
    expect(status).toMatchObject({channel:"qq", enabled:true, status:"connected", ownerLinked:true,
      privateSenderAvailable:true, mode:"credentials", credentialsReady:true, missingRequiredFields:[]});
    expect(JSON.stringify(status)).not.toMatch(/alice|mallory|private-provider-token|private-secret|text-first/);
    expect(() => manager.toolAccess("qq",guest,"status","",2)).toThrow("管理");
    const job = manager.claim()!;
    expect(job.notice.text).toBe("text-first");
    expect(manager.claim()).toBeUndefined();
    expect(job.history("",4)).toEqual([]);
    expect(JSON.stringify(job.notice)).not.toMatch(/private-provider-token|private-secret/);
    expect(readFileSync(join(folder,"history.sqlite")).toString()).not.toContain("private-provider-token");
    await job.reply("original-route",signal);
    await expect(job.reply("again",signal)).rejects.toThrow();
    job.finish(true);
    expect(incoming.reply).toHaveBeenCalledExactlyOnceWith("original-route", expect.any(AbortSignal));
    const history = () => manager.toolAccess("qq",owner,"history","",4);
    expect(history()).toMatchObject([{ sender:"alice",text:"text-first",reply:"original-route",state:"sent" }]);
    expect(manager.toolAccess("qq",owner,"history","Route",1)).toEqual(history());
    expect(() => manager.toolAccess("qq",guest,"history","",2)).toThrow("管理");
    expect(manager.toolAccess("qq",owner,"request_clear","",2)).toMatchObject({
      requiresUserAction:true, link:expect.stringContaining("mibo://connections/qq/clear"),
    });
    expect(history()).toHaveLength(1);
    expect(() => manager.clearHistory(clear,guest)).toThrow("管理");
    expect(() => manager.clearHistory({ ...clear, confirmed:false },owner)).toThrow("确认");
    expect(() => manager.clearHistory({ ...clear, instanceId:randomUUID() },owner)).toThrow("切换");
    manager.save({ ...bound, revision:1, values:{} },other);
    expect(() => manager.clearHistory(clear,owner)).toThrow("修改");
    expect(history()).toHaveLength(1);
    expect(manager.clearHistory({...clear,revision:2},owner).channels[0]?.historyCount).toBe(0);
    await qq.mock.lastCall![0].receive(incoming);
    expect(manager.claim()).toBeUndefined();
    expect(history()).toEqual([]);
  });

  it("keeps the sender captured by the manager when discovery changes and cancels an in-flight route on clear", async () => {
    const { manager, qq, changed } = fixture();
    manager.save({ ...draft, allowedSenders:[] },owner);
    const online = qq.mock.lastCall![0];
    await online.receive(direct("probe"));
    const snapshot = manager.read(owner).channels[0]!;
    await online.receive({ ...direct("second"), senderId:"other" });
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    const stored=manager.save({ ...draft, revision:snapshot.revision, ownerSenderId:snapshot.lastSenderId, allowedSenders:[snapshot.lastSenderId!] },owner);
    expect(stored.channels[0]).toMatchObject({ownerSenderId:"alice",allowedSenders:["alice"]});
    const accepted = qq.mock.lastCall![0];
    await accepted.receive(direct("probe"));
    await accepted.receive({ ...direct("no"), senderId:"other" });
    expect(manager.claim()).toBeUndefined();
    const incoming = direct("first");
    await accepted.receive(incoming);
    const job = manager.claim()!;
    expect(job.notice.sender).toBe("alice");
    manager.clearHistory({...clear,revision:2},owner);
    expect(job.signal.aborted).toBe(true);
    await expect(job.reply("too late",signal)).rejects.toThrow();
    job.finish(false);
    expect(incoming.reply).not.toHaveBeenCalled();
    expect(manager.read(owner).channels[0]?.historyCount).toBe(0);
  });

  it("reclaims queued or interrupted work after restart but never repeats an uncertain send", async () => {
    const { manager, create, qq } = fixture();
    manager.save(bound,owner);
    const online = qq.mock.lastCall![0];
    await online.receive(direct("queued"));
    expect(manager.claim()?.notice.text).toBe("text-queued");
    await manager.close();
    const restarted = create(), send = vi.fn(async () => { throw new Error("private-provider-error"); });
    qq.mock.lastCall![0].restoreReply!(send);
    const job = restarted.claim()!;
    await expect(job.reply("once",signal)).rejects.toThrow("送达");
    job.finish(false);
    expect(send).toHaveBeenCalledExactlyOnceWith("private-provider-token","once",expect.any(AbortSignal));
    await restarted.close();
    const again = create();
    await qq.mock.lastCall![0].receive(direct("queued"));
    expect(again.claim()).toBeUndefined();
    expect(again.toolAccess("qq",owner,"history","",4)).toMatchObject([{state:"unknown",reply:"once"}]);
    expect(JSON.stringify(again.read(owner))).not.toMatch(/private-provider/);
  });

  it.each(["live", "restored"] as const)("forwards the owner cancellation budget to a %s multipart reply", async route => {
    const {manager,qq,create}=fixture();
    const turn=new AbortController(), expiry=new AbortController();
    const timeout=AbortSignal.timeout;
    const timer=vi.spyOn(AbortSignal,"timeout").mockImplementation(ms=>ms===25_000?expiry.signal:timeout(ms));
    try {
      manager.save(bound,owner);
      const incoming=direct("multipart");
      const pieces:string[]=[];
      const delivery=vi.fn(async (_text:string, active?:AbortSignal)=>{
        expect(active).toBeInstanceOf(AbortSignal);
        active!.throwIfAborted();
        pieces.push("first");
        // Complete the first request as cancellation occurs. The adapter must
        // see the same aborted budget before it can start a later segment.
        await new Promise<void>(resolve=>active!.addEventListener("abort",()=>resolve(),{once:true}));
        active!.throwIfAborted();
        pieces.push("second");
      });
      incoming.reply.mockImplementation(delivery);
      await qq.mock.lastCall![0].receive(incoming);
      let current=manager;
      if(route==="restored"){
        await manager.close();
        current=create();
        qq.mock.lastCall![0].restoreReply!((_path,text,active)=>delivery(text,active));
      }
      const job=current.claim()!;
      const reply=job.reply("only start once",turn.signal);
      const failed=expect(reply).rejects.toThrow("发送已中断，已保留原回复");
      await vi.waitFor(()=>expect(pieces).toEqual(["first"]));
      if(route==="live")turn.abort();else expiry.abort();
      await failed;
      job.finish(false);
      expect(delivery.mock.calls[0]?.[1]?.aborted).toBe(true);
      expect(pieces).toEqual(["first"]);
      expect(delivery).toHaveBeenCalledOnce();
      expect(current.toolAccess("qq",owner,"history","",4)).toMatchObject([{state:"unknown",reply:"only start once"}]);
    } finally { timer.mockRestore(); }
  });

  it("aborts independent multipart delivery when the channel is disabled", async () => {
    const {manager,qq,folder}=fixture();
    manager.save(draft,owner);
    const incoming=roomMessage("independent");
    const pieces:string[]=[];
    let active:AbortSignal|undefined;
    incoming.reply.mockImplementation(async (_text,signal)=>{
      active=signal;
      expect(signal).toBeInstanceOf(AbortSignal);
      signal!.throwIfAborted();
      pieces.push("first");
      await new Promise<void>(resolve=>signal!.addEventListener("abort",()=>resolve(),{once:true}));
      signal!.throwIfAborted();
      pieces.push("second");
    });
    const work=qq.mock.lastCall![0].receive(incoming);
    await vi.waitFor(()=>expect(pieces).toEqual(["first"]));
    manager.save({...draft,revision:1,enabled:false,values:{}},owner);
    await work;
    expect(active?.aborted).toBe(true);
    expect(pieces).toEqual(["first"]);
    expect(incoming.reply).toHaveBeenCalledOnce();
    const db=new DatabaseSync(join(folder,"history.sqlite"),{readOnly:true});
    try {expect(db.prepare("SELECT state FROM messages").get()).toMatchObject({state:"unknown"});}
    finally {db.close();}
  });

  it("passes a long owner reply through the actual tool and reads the complete sent receipt", async () => {
    const {manager,qq} = fixture();
    manager.save(bound,owner);
    const incoming = direct("long-tool-input");
    await qq.mock.lastCall![0].receive(incoming);
    const job = manager.claim()!;
    const text = "合规长回复。".repeat(2200) + "\npassword: string\n收尾";
    const deliver = noticeTools(job,signal);
    const state=async(binding=deliver)=>{
      const tool=binding.tools.find(t=>t.name==="mibo_channel_reply")!;
      const part=(await tool.execute("status",{action:"status"},signal,undefined,{} as never)).content[0];
      if(part.type!=="text")throw Error("expected reply status");
      return JSON.parse(part.text);
    };
    expect(await state()).toMatchObject({available:true,attempted:false,text:true,attachment:true});
    const textOnly=noticeTools({...job,fileReplies:false},signal);
    expect(await state(textOnly)).toMatchObject({text:true,attachment:false});
    await expect(textOnly.file({name:"账单.csv",bytes:Buffer.from("test")})).rejects.toThrow(/文件/);
    expect(textOnly.attempted()).toBe(false);
    expect(deliver.attempted()).toBe(false);
    expect(incoming.reply).not.toHaveBeenCalled();
    await deliver.reply(text);
    expect(await state()).toMatchObject({available:false,attempted:true,complete:true});
    expect(deliver.complete()).toBe(true);
    expect(incoming.reply).toHaveBeenCalledExactlyOnceWith(text,expect.any(AbortSignal));
    expect(manager.toolAccess("qq",owner,"history","",1)).toMatchObject([{reply:text,truncated:false}]);
  });

  it("polls only on the minute and never promotes an old allowlist to owner by default", async () => {
    vi.useFakeTimers();
    try {
      const { manager, qq, answer } = fixture();
      manager.save(draft,owner);
      await qq.mock.lastCall![0].receive(direct("legacy"));
      expect(answer).not.toHaveBeenCalled();
      expect(manager.claim()).toBeUndefined();
      manager.save({ ...bound, revision:1, autoWake:false },owner);
      await qq.mock.lastCall![0].receive(direct("poll"));
      expect(manager.claim()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(59999);
      expect(manager.claim()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      const job = manager.claim()!;
      expect(job.notice.text).toBe("text-poll");
      expect(job.history("",4)).toEqual([]);
      job.finish(true);
      expect(manager.toolAccess("qq",owner,"history","",4)).toMatchObject([{state:"noted"}]);
    } finally { vi.useRealTimers(); }
  });
});

it("keeps only scoped non-content fingerprints for delayed redelivery across clears and restarts", () => {
  const root = mkdtempSync(join(tmpdir(),"mibo-cleared-"));
  roots.push(root);
  const store = new ChannelStore(root,loginRequest.instanceId);
  const first = new ChannelHistory(store);
  const row = {channel:"qq",account:"app1",fingerprint:"original",owner:true,sender:"alice",peer:"private",received:1,text:"deleted-body"};
  try {
    expect(first.add(row)).toBeTruthy();
    expect(first.add({...row,channel:"weixin"})).toBeTruthy();
    first.clear("qq");
    expect(first.count("qq")).toBe(0);
    expect(first.count("weixin")).toBe(1);
  } finally { first.close(); }
  const reopened = new ChannelHistory(store);
  try {
    expect(reopened.add(row)).toBeUndefined();
    expect(reopened.add({...row,account:"app2"})).toBeTruthy();
  } finally { reopened.close(); }
});

it("MCP rejects model-supplied approval or recipient; links require a live manager and cannot clear history", async () => {
  const { manager, qq } = fixture();
  manager.save({ ...draft,ownerSenderId:"alice" },owner);
  const dm = { ...message("mcp"), direct:true, route:"provider-private" };
  await qq.mock.lastCall![0].receive(dm);
  const job = manager.claim()!;
  const signal = new AbortController().signal;
  const tools = noticeTools(job,signal);
  let authorized = true;
  const admin = connectionTool(manager,"desktop",() => authorized);
  const invoke = (tool: typeof admin, args: object) => tool.execute("call",args,signal,undefined,{} as never);
  await expect(invoke(tools.tools[1]!,{ action:"reply",text:"changed",sender:"mallory" })).rejects.toThrow();
  await expect(invoke(tools.tools[0]!,{ channel:"weixin" })).rejects.toThrow();
  expect(dm.reply).not.toHaveBeenCalled();
  expect(tools.attempted()).toBe(false);
  const qqTool=platformTools(manager,"desktop",()=>authorized).find(t=>t.name==="qq")!;
  await expect(invoke(qqTool,{channel:"weixin",action:"status"})).rejects.toThrow();
  expect(JSON.stringify(await invoke(qqTool,{action:"status"}))).toContain("qq");
  expect(JSON.stringify(await invoke(qqTool,{action:"history",limit:25}))).toContain("mcp");
  const request = { channel:"qq",action:"request_clear" };
  await expect(invoke(admin,{ ...request,confirmed:true })).rejects.toThrow();
  const link = JSON.stringify(await invoke(admin,request));
  expect(link).toContain("mibo://connections/qq/clear");
  expect(link).not.toMatch(/provider-private|private-secret/);
  expect(manager.read(owner).channels[0]?.historyCount).toBe(1);
  authorized = false;
  await expect(invoke(admin,{ channel:"qq",action:"history" })).rejects.toThrow();
  await expect(invoke(qqTool,{action:"history"})).rejects.toThrow();
  await invoke(tools.tools[1]!,{ action:"note" });
  job.finish(tools.complete());
  expect(dm.reply).not.toHaveBeenCalled();
});


it("atomically enables Weixin and links only the verified scanner without waiting for a text message", async () => {
  const {manager,startLogin,weixin,answer}=fixture();
  startLogin.mockResolvedValueOnce({botToken:"scanner-secret",pairingSenderId:"scanner@im.wechat"});
  expect(()=>manager.weixinLogin(loginRequest,guest,"begin")).toThrow("管理");
  manager.weixinLogin(loginRequest,owner,"begin");
  await vi.waitFor(()=>expect(manager.read(owner).channels[1]).toMatchObject({
    revision:1,status:"connected",ownerSenderId:"scanner@im.wechat",allowedSenders:["scanner@im.wechat"],
  }));
  expect(manager.read(owner).channels[1]?.pairingSenderId).toBeUndefined();
  const status=manager.toolAccess("weixin",owner,"status","",4);
  expect(status).toMatchObject({pairingCandidateAvailable:false,ownerLinked:true});
  expect(JSON.stringify(status)).not.toMatch(/scanner|im.wechat/);
  expect(weixin).toHaveBeenCalledTimes(1);
  expect(weixin.mock.lastCall?.[0].credentials).toEqual({botToken:"scanner-secret"});
  expect(answer).not.toHaveBeenCalled();
});

it("does not expose QQ friend events as pairing candidates or grant permission", async () => {
  const {manager,qq,answer}=fixture();
  manager.save({...draft,allowedSenders:[]},owner);
  const connection=qq.mock.lastCall![0];
  connection.observePairingSender?.("old",Date.now()-11*60_000);
  expect(manager.read(owner).channels[0]?.pairingSenderId).toBeUndefined();
  connection.observePairingSender?.("new-friend",Date.now());
  expect(manager.read(owner).channels[0]).toMatchObject({
    groupMentionsOpen:true, allowedSenders:[], ownerSenderId:"",historyCount:0,
  });
  expect(manager.read(owner).channels[0]?.pairingSenderId).toBeUndefined();
  expect(manager.claim()).toBeUndefined();
  expect(answer).not.toHaveBeenCalled();
});

it("pairs QQ only by a live management code in a real private event and does not store the code", async () => {
  const { manager, qq, answer, create } = fixture();
  const row = () => manager.read(owner).channels.find(item => item.id === "qq")!;
  expect(row().qqPairing).toBeUndefined();
  expect(() => manager.read(guest)).toThrow("管理");
  manager.saveFromClient({...draft, allowedSenders: []}, owner);
  const bot = qq.mock.lastCall![0];
  const code = row().qqPairing!;
  expect(code.code).toMatch(/^[0-9]{6}$/u);
  expect(code.expiresAt - Date.now()).toBeGreaterThan(59_000);
  expect(row().qqPairing).toEqual(code);
  expect(manager.toolAccess("qq",owner,"status","",1)).not.toHaveProperty("qqPairing");
  expect(() => manager.saveFromClient({...draft, revision:1, ownerSenderId:"alice"}, owner)).toThrow("验证码");
  const send = (id: string, sender: string, value: string, fields: Partial<ChannelMessage> = {}) =>
    bot.receive({ ...message(id,sender,"users:"+sender), direct:true, text:value, ...fields });
  await send("first","stranger","你好");
  await send("group","stranger",code.code,{direct:false,groupId:"room",peerId:"groups:room"});
  await send("wrong-peer","stranger",code.code,{peerId:"users:someone-else"});
  await send("untrusted","stranger",code.code,{direct:undefined});
  expect(row().ownerSenderId).toBe("");
  expect(row().historyCount).toBe(0);
  await send("pair","alice",code.code);
  expect(row()).toMatchObject({revision:2, status:"connected", ownerSenderId:"alice", allowedSenders:["alice"], historyCount:0});
  expect(row().qqPairing).toBeUndefined();
  expect(qq).toHaveBeenCalledOnce();
  await send("pair","alice",code.code);
  await send("again","alice",code.code);
  expect(row().historyCount).toBe(0);
  expect(answer).not.toHaveBeenCalled();
  expect(manager.claim()).toBeUndefined();
  await manager.close();
  const restarted = create();
  expect(restarted.read(owner).channels[0]).toMatchObject({ownerSenderId:"alice", historyCount:0});
  expect(restarted.read(owner).channels[0]?.qqPairing).toBeUndefined();
});

it("expires QQ codes after one minute, invalidates on disconnect, and caps failed guesses", async () => {
  const { manager, qq } = fixture();
  let time=Date.now();
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>time);
  try {
    const row = () => manager.read(owner).channels[0]!;
    manager.saveFromClient({...draft, allowedSenders: []}, owner);
    const first = qq.mock.lastCall![0];
    const code = row().qqPairing!;
    expect(code.expiresAt).toBe(time+60_000);
    const wrong = code.code==="999999"?"000000":"999999";
    for(let i=0;i<5;i++) await first.receive({...message("guess-"+i,"someone","users:someone"),direct:true,text:wrong});
    expect(row().qqPairing).toBeUndefined();
    await first.receive({...message("locked","alice","users:alice"),direct:true,text:code.code});
    expect(row().ownerSenderId).toBe("");
    time=code.expiresAt;
    await first.receive({...message("expired","alice","users:alice"),direct:true,text:code.code});
    const renewed = row().qqPairing!;
    expect(renewed.code).not.toBe(code.code);
    expect(renewed.expiresAt).toBe(time+60_000);
    const paused=manager.saveFromClient({...draft, revision:1, enabled:false, allowedSenders:[],values:{}}, owner).channels[0]!;
    expect(paused.qqPairing).toBeUndefined();
    await first.receive({...message("old-connection","alice","users:alice"),direct:true,text:renewed.code});
    expect(row()).toMatchObject({ownerSenderId:"",status:"disabled",historyCount:0});
  } finally { clock.mockRestore(); }
});

it("looks up known QQ group names asynchronously after owner authorization and caches them", async () => {
  const { manager, qq, changed } = fixture();
  manager.save(draft, owner);
  const bot = qq.mock.lastCall![0];
  let release!: (name: string | undefined) => void;
  const lookup = vi.fn(() => new Promise<string | undefined>(resolve => { release = resolve; }));
  bot.resolveGroupName?.(lookup);
  expect(manager.read(owner).channels[0]?.groupChat?.groupNames).toBeUndefined();
  await Promise.resolve();
  expect(lookup).not.toHaveBeenCalled();
  await bot.receive({ ...message("observed", "member", "groups:known"), direct: false, groupId: "known" });
  expect(() => manager.read(guest)).toThrow("管理");
  await Promise.resolve();
  expect(lookup).not.toHaveBeenCalled();
  expect(manager.read(owner).channels[0]?.groupChat?.groupNames).toBeUndefined();
  manager.read(owner);
  await Promise.resolve();
  expect(lookup).toHaveBeenCalledExactlyOnceWith("known", expect.any(AbortSignal));
  changed.mockClear();
  release("显示名称");
  await vi.waitFor(() => expect(manager.read(owner).channels[0]?.groupChat?.groupNames).toEqual({ known: "显示名称" }));
  await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(manager.save({ ...draft, revision: 1, autoWake:false }, owner).channels[0]?.groupChat?.groupNames).toEqual({ known: "显示名称" });
  expect(manager.save({ ...draft, revision: 2, values: { appId:"different", appSecret:"different" }, allowedSenders:[] }, owner)
    .channels[0]?.groupChat?.groupNames).toBeUndefined();
});

it("opt-in ordinary group messages are deduplicated context, not replies or image downloads; reset only clears that room", async () => {
  const { manager, qq, answer } = fixture();
  manager.save(draft, owner);
  const target = (id: string, room = "room") => ({ ...message(id,"guest","groups:"+room), direct:false, groupId:room });
  const normal = (id: string, room?: string) => ({...target(id,room),groupMentioned:false as const});
  let bot = qq.mock.lastCall![0];
  await bot.receive(normal("initial"));
  expect(answer).not.toHaveBeenCalled();
  await bot.receive(target("hello"));
  await bot.receive(target("other","other"));
  manager.save({ ...draft, revision:1, groupChat: {groups:[{groupId:"room", duties:"test",receiveMode:"all",replyMode:"mentions"}]} }, owner);
  bot = qq.mock.lastCall![0];
  const load = vi.fn(async () => null);
  const photo = {...normal("context"),images:[{load}]};
  await bot.receive(photo);
  await bot.receive({...photo,senderId:"different-delivery-label"});
  await bot.receive(normal("foreign","other"));
  expect(answer).toHaveBeenCalledTimes(2);
  expect(load).not.toHaveBeenCalled();
  expect(photo.reply).not.toHaveBeenCalled();
  const mention=target("directed");
  await bot.receive(mention);
  expect(mention.reply).toHaveBeenCalledOnce();
  expect(answer.mock.lastCall![2].map(turn => [turn.user,turn.assistant])).toEqual([
    ["text-hello","response for text-hello"],["text-context",""],
  ]);
  manager.clearHistory({ id:"qq",groupId:"room",instanceId:draft.instanceId,revision:2,confirmed:true },owner);
  await bot.receive(photo);
  await bot.receive(target("after-reset"));
  expect(answer.mock.lastCall![2]).toEqual([]);
  expect(manager.read(owner).channels[0]?.groupChat?.groups).toMatchObject([{groupId:"room",receiveMode:"all"}]);
  await bot.receive(target("still-has-history","other"));
  expect(answer.mock.lastCall![2].map(turn=>turn.user)).toEqual(["text-other"]);
});

it("lets the selected group decide on replies without sending the no-reply outcome", async () => {
  const { manager, qq, answer } = fixture();
  const target = (id: string) => ({ ...message(id,"guest","groups:room"),direct:false,groupId:"room" });
  manager.save(draft,owner);
  await qq.mock.lastCall![0].receive(target("probe"));
  expect(manager.read(owner).channels[0]?.groupChat?.capabilities).toEqual({receiveAll:true,modelReply:true});
  manager.save({ ...draft, revision:1, groupChat:{groups:[{groupId:"room",duties:"",receiveMode:"all",replyMode:"model"}]} },owner);
  const bot = qq.mock.lastCall![0];
  const ordinary = {...target("ordinary"),groupMentioned:false as const};
  answer.mockResolvedValueOnce(null);
  await bot.receive(ordinary);
  expect(answer.mock.lastCall![0]).toMatchObject({ordinary:true,modelReply:true});
  expect(ordinary.reply).not.toHaveBeenCalled();
  const at = target("directed-always-reply");
  await bot.receive(at);
  expect(answer.mock.lastCall![0]).toMatchObject({ordinary:false,modelReply:false});
  expect(at.reply).toHaveBeenCalledOnce();
  const next = {...target("answer"),groupMentioned:false as const};
  await bot.receive(next);
  expect(next.reply).toHaveBeenCalledExactlyOnceWith("response for text-answer", expect.any(AbortSignal));
  expect(answer.mock.lastCall![2].some(turn => turn.user==="text-ordinary" && turn.assistant==="")).toBe(true);
  manager.save({ ...draft, revision:2, groupChat:{groups:[{groupId:"room",duties:"",receiveMode:"mentions"}]} },owner);
  const mention=target("again");
  await qq.mock.lastCall![0].receive(mention);
  expect(answer.mock.lastCall![0]).toMatchObject({ordinary:false,modelReply:false});
});

it("does not insert a later passive group message into an earlier queued mention's context", async () => {
  const { manager, qq, answer } = fixture();
  const target = (id: string) => ({...message(id,"guest","groups:room"),direct:false,groupId:"room"});
  manager.save(draft,owner);
  await qq.mock.lastCall![0].receive(target("probe"));
  manager.save({...draft,revision:1,groupChat:{groups:[{groupId:"room",duties:"",receiveMode:"all"}]}},owner);
  const bot=qq.mock.lastCall![0];
  let release!: (reply: string) => void;
  answer.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
  const earlier=bot.receive(target("first")), queued=bot.receive(target("second"));
  await bot.receive({...target("later"),groupMentioned:false});
  release("first reply");
  await Promise.all([earlier, queued]);
  expect(answer.mock.lastCall![2].map(turn=>turn.user)).toEqual(["text-probe", "text-first"]);
  await bot.receive(target("third"));
  expect(answer.mock.lastCall![2].map(turn=>turn.user)).toContain("text-later");
});

it.each([...personalTransports,...enterpriseTransports])("$name: only verified owner DMs reach main, and group @ cannot authorize DMs",async({id,fields,supportsGroups})=>{
  const {manager,starts,answer}=fixture(undefined,enterpriseTransports);
  const config={...loginRequest,id,enabled:true,values:Object.fromEntries(fields.map(field=>[field.key,"fixture-"+field.key])),
    allowedSenders:["member","legacy"]};
  const current=()=>manager.read(owner).channels.find(channel=>channel.id===id)!;
  const receive=(event:ChannelMessage)=>starts.get(id)!.mock.lastCall![0].receive(event);
  const dm=(key:string,user:string)=>({...message(key,user,"users:"+user),direct:true,route:"test-route"});
  manager.saveFromClient(config,owner);
  expect(current().allowedSenders).toEqual([]);
  if(supportsGroups){
    await receive(roomMessage("mention","member"));
    expect(answer).toHaveBeenCalledOnce();
    expect(current().ownerSenderId).toBe("");
  }
  answer.mockClear();
  const load=vi.fn();
  await receive({...dm("stranger","member"),images:[{load}]});
  expect(load).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();
  expect(manager.claim()).toBeUndefined();
  if(id==="qq"){
    await receive({...dm("pair","alice"),text:current().qqPairing!.code});
  }else{
    await receive(dm("probe","alice"));
    const change={...config,revision:current().revision,values:{}};
    expect(()=>manager.saveFromClient({...change,ownerSenderId:"legacy"},owner)).toThrow("核对");
    manager.saveFromClient({...change,ownerSenderId:"alice"},owner);
  }
  expect(current()).toMatchObject({ownerSenderId:"alice",allowedSenders:["alice"]});
  await receive(dm("ignored","legacy"));
  await receive(dm("mine","alice"));
  expect(answer).not.toHaveBeenCalled();
  await receive(dm("ignored-again","legacy"));
  expect(current().lastSenderId).toBe("alice");
  const job=manager.claim()!;
  expect(job.notice.text).toBe("text-mine");
  job.finish(true);
  expect(manager.claim()).toBeUndefined();
});

it("binds proactive delivery to the live owner, persists receipts and never guesses a passive route", async()=>{
  const {manager,weixin,create}=fixture();
  const send=vi.fn(async(_owner:string,_text:string)=>{});
  weixin.mockImplementation(options=>{
    options.registerOwnerSend?.(send);
    options.status("connected");
    return new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
  });
  manager.save({...draft,ownerSenderId:"alice"},owner);
  const cfg={...loginRequest,id:"weixin",enabled:true,ownerSenderId:"alice",allowedSenders:["alice"],values:{botToken:"private-token"}};
  manager.save(cfg,owner);
  const routes=manager.ownerRoutes();
  expect(routes.has("qq")).toBe(false);
  const emit=routes.get("weixin")!;
  const signal=new AbortController().signal;
  expect(await emit("a","文字",signal)).toMatchObject({state:"accepted"});
  expect(send).toHaveBeenCalledWith("alice","文字",expect.any(AbortSignal),undefined);
  await expect(emit("a","不同",signal)).rejects.toThrow(/编号/);
  send.mockRejectedValueOnce(Error("connection lost"));
  expect(await emit("b","投递结果不确定",signal)).toMatchObject({state:"unknown"});
  await manager.close();
  expect(()=>emit("c","文字",signal)).toThrow();
  const next=create().ownerRoutes().get("weixin")!;
  expect(await next("a","文字",signal)).toMatchObject({state:"accepted",replayed:true});
  expect(await next("b","投递结果不确定",signal)).toMatchObject({state:"unknown",replayed:true});
  expect(send).toHaveBeenCalledTimes(2);
});

it("reports notification preferences and device availability without sending; background text can reach the bound owner",async()=>{
 const {ownerDeliveryTool,notificationPreferences}=await import("./owner-delivery")
 const {manager,weixin}=fixture()
 const send=vi.fn(async()=>{})
 weixin.mockImplementation(options=>{
  options.registerOwnerSend?.(send)
  options.status("connected")
  return new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}))
 })
 manager.save({...loginRequest,id:"weixin",enabled:true,ownerSenderId:"alice",allowedSenders:["alice"],values:{botToken:"private-token"}},owner)
 const signal=new AbortController().signal
 const read=vi.fn(async()=>({name:"a",bytes:Buffer.from("a")}))
 let live=true
 const preferences=notificationPreferences("## 其他内容\n私人\n## 通知偏好\n必要时发微信\n## 家庭\n私密")
 const tool=ownerDeliveryTool(manager,manager.ownerBindings(),read,()=>{if(!live)throw Error("expired")},signal,id=>id,()=>({onlineDevices:0,preferences}),true)
 const run=(args:object)=>tool.execute(randomUUID(),args,signal,undefined,{} as never)
 const value=JSON.stringify(await run({action:"status"}))
 expect(value).toContain("必要时发微信")
 expect(value).not.toMatch(/私密|私人/)
 expect(value).toContain("onlineDevices")
 expect(send).not.toHaveBeenCalled()
 await expect(run({action:"send",channel:"weixin",fileId:"other"})).rejects.toThrow()
 expect(read).not.toHaveBeenCalled()
 const text="secret: false\napi_key=process.env.API_KEY"
 await run({action:"send",channel:"weixin",text})
 expect(send.mock.calls[0]).toContain(text)
 expect(send).toHaveBeenCalledTimes(1)
 live=false
 await expect(run({action:"send",channel:"weixin",text:"迟到结果"})).rejects.toThrow(/expired/)
 expect(send).toHaveBeenCalledTimes(1)
})

it("keeps bound owner instructions after a busy group and a burst of follow-ups",async()=>{
  const {manager,qq,answer}=fixture();
  manager.save({...draft,ownerSenderId:"alice"},owner);
  const {receive}=qq.mock.lastCall![0];
  for(let i=0;i<17;i++)await receive(roomMessage("group-"+i));
  expect(answer).toHaveBeenCalledTimes(16);
  for(let i=0;i<20;i++)await receive({...message("private-"+i),direct:true});
  for(let i=0;i<20;i++){
    const job=manager.claim();
    expect(job?.notice.text).toBe("text-private-"+i);
    job!.finish(true);
  }
  expect(manager.claim()).toBeUndefined();
});
