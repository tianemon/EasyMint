import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket } from "ws";
import {
  computeRemoteSecret,
  decryptRemoteMessage,
  deriveRemoteKeys,
  encryptRemoteMessage,
  generateRemoteKeyPair,
  pairingCode,
  remoteProof,
} from "./remote-crypto";
import { RemoteTerminalService, unpackPairingPayload, type MobilePairRequest } from "./remote-terminal-service";
import { appEventBus } from "./app-event-bus";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function waitForMessage(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("message timeout")), 2_000);
    socket.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
  });
}

function waitForOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
}

interface PhoneConnection {
  socket: WebSocket;
  keys: ReturnType<typeof deriveRemoteKeys>;
  connectionId: string;
}

/** 扫码配对 + 加密连接（两个用例共用；配对过程的协议断言留在此处，调用方只关心拿到可用连接） */
async function connectPhone(
  service: RemoteTerminalService,
  offer: Awaited<ReturnType<RemoteTerminalService["createPairingOffer"]>>,
): Promise<PhoneConnection> {
  const deviceId = "phone-1";
  const phone = generateRemoteKeyPair();
  const keys = deriveRemoteKeys(computeRemoteSecret(phone.privateKey, offer.publicKey));
  const pairSocket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
  await waitForOpen(pairSocket);
  const pairRequestPromise = new Promise<MobilePairRequest>((resolve) => service.once("pair-request", resolve));
  pairSocket.send(JSON.stringify({
    type: "mobile-pair-init",
    token: offer.token,
    deviceId,
    deviceName: "Test Phone",
    publicKey: phone.publicKey,
  }));
  const pairRequest = await pairRequestPromise;
  expect(pairRequest.verificationCode).toBe(pairingCode(keys.auth, offer.token));
  const acceptedMessagePromise = waitForMessage(pairSocket);
  expect(service.acceptPair(pairRequest.requestId)).toBe(true);
  const accepted = await acceptedMessagePromise;
  expect(accepted.type).toBe("mobile-pair-accepted");

  const connectionId = "connection-1";
  const nonce = "nonce-1";
  const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
  await waitForOpen(socket);
  const ackPromise = waitForMessage(socket);
  socket.send(JSON.stringify({
    type: "mobile-hello",
    deviceId,
    connectionId,
    nonce,
    proof: remoteProof(keys.auth, `hello:${deviceId}:${connectionId}:${nonce}`),
  }));
  const ack = await ackPromise;
  expect(ack.type).toBe("mobile-hello-ack");
  pairSocket.close();
  return { socket, keys, connectionId };
}

/** 发一条加密命令并解出结果信封（服务端按 connectionId/sequence 校验，两者由此处统一回填） */
async function sendCommand(
  connection: PhoneConnection,
  sequence: number,
  envelope: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const encrypted = encryptRemoteMessage(
    connection.keys.clientToServer,
    "c2s",
    connection.connectionId,
    sequence,
    JSON.stringify({ ...envelope, connectionId: connection.connectionId, sequence }),
  );
  const responsePromise = waitForMessage(connection.socket);
  connection.socket.send(JSON.stringify({ type: "mobile-encrypted", ...encrypted }));
  const response = await responsePromise;
  const plaintext = decryptRemoteMessage(connection.keys.serverToClient, "s2c", connection.connectionId, {
    sequence: Number(response.sequence),
    iv: String(response.iv),
    tag: String(response.tag),
    data: String(response.data),
  });
  expect(plaintext).not.toBeNull();
  return JSON.parse(plaintext!) as Record<string, unknown>;
}

/** 解出下一条服务端事件信封 */
async function receiveEvent(connection: PhoneConnection): Promise<{ kind: string; payload: { channel: string; data: Record<string, unknown>; eventSequence?: number } }> {
  const response = await waitForMessage(connection.socket);
  const plaintext = decryptRemoteMessage(connection.keys.serverToClient, "s2c", connection.connectionId, {
    sequence: Number(response.sequence),
    iv: String(response.iv),
    tag: String(response.tag),
    data: String(response.data),
  });
  expect(plaintext).not.toBeNull();
  return JSON.parse(plaintext!) as { kind: string; payload: { channel: string; data: Record<string, unknown>; eventSequence?: number } };
}

/** 「不应收到」的反向断言：ms 内收不到则 resolve，收到了则 reject */
function receiveNothing(connection: PhoneConnection, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { connection.socket.off("message", onMessage); resolve(); }, ms);
    const onMessage = (): void => { clearTimeout(timer); reject(new Error("收到了不该收到的事件")); };
    connection.socket.on("message", onMessage);
  });
}

describe("RemoteTerminalService", () => {
  it("快照生成后、订阅生效前的流式帧从事件游标补齐", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(async () => {
      const eventSequence = appEventBus.currentSequence();
      appEventBus.publish("agent:stream", { sessionId:"other", type:"user_message", text:"另一会话" });
      appEventBus.publish("agent:stream", { sessionId:"session-1", type:"user_message", text:"先核对手机端",
        details:{source:"mintbot",messageId:"steer-1"} });
      appEventBus.publish("agent:stream", { sessionId: "session-1", type: "message", blocks: [{ type: "text", text: "补帧" }] });
      return { messages: [], bufferedEvents: [], eventSequence };
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    const response = await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "snapshot-catchup",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });
    const payload = response.payload as { ok: boolean; data: { bufferedEvents: Array<{ type: string; eventSequence: number }> } };
    expect(payload.ok).toBe(true);
    expect(payload.data.bufferedEvents).toMatchObject([
      {type:"user_message",text:"先核对手机端",details:{source:"mintbot",messageId:"steer-1"}},
      {type:"message"},
    ]);
    expect(payload.data.bufferedEvents[0]?.eventSequence).toBeGreaterThan(0);
    connection.socket.close();
  });

  it("在首次订阅前补齐会话列表的运行状态，不混入其他项目或正文", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    let latest = 0;
    const service = new RemoteTerminalService(async () => {
      const runningEventSequence = appEventBus.currentSequence();
      appEventBus.publish("session:running-changed", { projectId: "project-1", sessionId: "finished", running: true });
      latest = appEventBus.publish("session:running-changed", { projectId: "project-1", sessionId: "finished", running: false, path: "/private" }).sequence;
      appEventBus.publish("session:running-changed", { projectId: "project-2", sessionId: "finished", running: true });
      return [{ sessionId: "finished", running: true, runningEventSequence }, { sessionId: "other", running: true, runningEventSequence }];
    }, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const connection = await connectPhone(service, await service.createPairingOffer());
    const response = await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "list-catchup",
      projectId: "project-1", payload: { command: "session.list", data: {} },
    });
    expect(response.payload).toEqual({ ok: true, data: [
      { sessionId: "finished", running: false, runningEventSequence: latest },
      { sessionId: "other", running: true, runningEventSequence: latest - 2 },
    ] });
    connection.socket.close();
  });

  it("完成扫码配对、认证和加密命令往返", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const handler = vi.fn(async () => [{ id: "project-1", name: "Demo", status: "development" }]);
    const service = new RemoteTerminalService(handler, { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);

    const response = await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      payload: { command: "project.listOpen", data: {} },
    });
    const payload = response.payload as { ok: boolean; data: Array<{ id: string }> };
    expect(payload.ok).toBe(true);
    expect(payload.data[0].id).toBe("project-1");
    expect(handler).toHaveBeenCalledTimes(1);
    connection.socket.close();
  });

  it("压缩状态事件随会话下发（载荷缺 sessionId 会被订阅过滤丢弃）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 先发一条带 sessionId 的命令登记会话订阅（对应手机进会话后的首次命令），再推压缩事件
    await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      projectId: "project-1",
      sessionId: "session-1",
      payload: { command: "session.snapshot", data: {} },
    });

    service.forwardAppEvent({
      sequence: 7,
      channel: "agent:context-summarizing",
      data: { chatId: "chat-1", sessionId: "session-1", type: "compact" },
      emittedAt: Date.now(),
    });
    const envelope = await receiveEvent(connection);
    expect(envelope.kind).toBe("event");
    expect(envelope.payload.channel).toBe("agent:context-summarizing");
    service.forwardAppEvent({sequence:8,channel:"agent:provider-changed",data:{model:"new-default",apiKey:"never-forward"},emittedAt:Date.now()});
    const changed = await receiveEvent(connection);
    expect(changed.payload.channel).toBe("agent:provider-changed");
    expect(changed.payload.data).toEqual({model:"new-default"});
    expect(envelope.payload.data).toMatchObject({ chatId: "chat-1", sessionId: "session-1", type: "compact" });
    connection.socket.close();
  });

  it("流式正文只按会话订阅放行：只有项目订阅的手机收不到（避免灌死手机端 JS）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 手机在首页拉一次会话列表：命令带 projectId、不带 sessionId → 只登记「项目订阅」
    await sendCommand(connection, 1, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-1",
      projectId: "project-1",
      payload: { command: "session.list", data: { projectId: "project-1" } },
    });

    // 列表类事件仍按项目放行（手机要能跟着刷新列表）
    service.forwardAppEvent({
      sequence: 1,
      channel: "session:list-changed",
      data: { projectId: "project-1" },
      emittedAt: Date.now(),
    });
    expect((await receiveEvent(connection)).payload.channel).toBe("session:list-changed");

    for (const [running, sequence] of [[true, 20], [false, 21]] as const) {
      service.forwardAppEvent({
        sequence, channel: "session:running-changed",
        data: { projectId: "project-1", sessionId: "session-1", running, content: "never sent" },
        emittedAt: Date.now(),
      });
      const { payload } = await receiveEvent(connection);
      expect(payload).toMatchObject({ channel: "session:running-changed", eventSequence: sequence });
      expect(payload.data).toEqual({ projectId: "project-1", sessionId: "session-1", running });
    }
    service.forwardAppEvent({
      sequence: 22, channel: "session:running-changed",
      data: { projectId: "project-2", sessionId: "session-2", running: true }, emittedAt: Date.now(),
    });
    await expect(receiveNothing(connection, 120)).resolves.toBeUndefined();

    // 流式正文是高频大载荷（每帧全量累计正文）：没打开该会话就不推——否则手机逐帧解密+解析，JS 线程被吃死
    const streamEvent = {
      sequence: 2,
      channel: "agent:stream" as const,
      data: { sessionId: "session-1", projectId: "project-1", type: "turn_start" },
      emittedAt: Date.now(),
    };
    service.forwardAppEvent(streamEvent);
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();

    // 打开会话后（带 sessionId 的命令登记会话订阅）才放行
    await sendCommand(connection, 2, {
      version: 1,
      sentAt: Date.now(),
      kind: "command",
      requestId: "request-2",
      projectId: "project-1",
      sessionId: "session-1",
      payload: { command: "session.snapshot", data: {} },
    });
    service.forwardAppEvent({ ...streamEvent, sequence: 3 });
    expect((await receiveEvent(connection)).payload.channel).toBe("agent:stream");
    connection.socket.close();
  });

  it("切换会话后旧会话不再推送事件", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(async () => ({})), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);

    for (const [sequence, sessionId] of [[1, "session-1"], [2, "session-2"]] as const) {
      await sendCommand(connection, sequence, {
        version: 1, sentAt: Date.now(), kind: "command", requestId: `request-${sequence}`,
        projectId: "project-1", sessionId, payload: { command: "session.snapshot", data: {} },
      });
    }
    const stream = (sessionId: string, sequence: number) => ({
      sequence, channel: "agent:stream", data: { sessionId, type: "turn_start" }, emittedAt: Date.now(),
    });
    service.forwardAppEvent(stream("session-1", 10));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    service.forwardAppEvent(stream("session-2", 11));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 3, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-3",
      projectId: "project-1", payload: { command: "session.list", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 12));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 4, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-4",
      projectId: "project-2", payload: { command: "session.list", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 13));
    expect((await receiveEvent(connection)).payload.data.sessionId).toBe("session-2");
    await sendCommand(connection, 5, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-5",
      projectId: "project-2", sessionId: "session-3", payload: { command: "session.snapshot", data: {} },
    });
    service.forwardAppEvent(stream("session-2", 14));
    await expect(receiveNothing(connection, 150)).resolves.toBeUndefined();
    connection.socket.close();
  });

  it("forwardAppEvent 脱敏：shell-count 剥 logPath 且按订阅过滤，delegation-count 不泄露未订阅会话", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // 登记 session-1 的会话订阅
    await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-1",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });

    // shell-count：非对象元素丢弃、未订阅会话剔除、logPath 剥离
    service.forwardAppEvent({
      sequence: 1, channel: "agent:shell-count",
      data: [
        { sessionId: "session-1", id: "s1", logPath: "/Users/me/secret.log" },
        { sessionId: "session-2", id: "s2", logPath: "/Users/me/other.log" },
        "not-an-object",
      ],
      emittedAt: Date.now(),
    });
    const shell = await receiveEvent(connection);
    expect(shell.payload.channel).toBe("agent:shell-count");
    expect(shell.payload.data as unknown).toEqual([{ sessionId: "session-1", id: "s1" }]);
    expect(JSON.stringify(shell.payload.data)).not.toContain("secret.log");

    // delegation-count 仍在转发白名单内：tasks 只含订阅会话、count 按 delegationId 去重
    service.forwardAppEvent({
      sequence: 2, channel: "agent:delegation-count",
      data: { tasks: [
        { sessionId: "session-1", delegationId: "d1", label: "A" },
        { sessionId: "session-1", delegationId: "d1", label: "A2" },
        { sessionId: "session-2", delegationId: "d2", label: "SECRET_OTHER_SESSION" },
      ] },
      emittedAt: Date.now(),
    });
    const delegation = await receiveEvent(connection);
    expect(delegation.payload.channel).toBe("agent:delegation-count");
    const dData = delegation.payload.data as unknown as { count: number; tasks: Array<Record<string, unknown>> };
    expect(dData.count).toBe(1);
    expect(dData.tasks).toEqual([
      { sessionId: "session-1", delegationId: "d1", label: "A" },
      { sessionId: "session-1", delegationId: "d1", label: "A2" },
    ]);
    expect(JSON.stringify(dData)).not.toContain("SECRET_OTHER_SESSION");
    connection.socket.close();
  });

  it("forwardAppEvent 脱敏：delegation-init 剥 prompt、delegation-progress 剥 sessionFile/prompt 且兼容缺失/非对象载荷", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    service.on("error", () => {});
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    await sendCommand(connection, 1, {
      version: 1, sentAt: Date.now(), kind: "command", requestId: "request-1",
      projectId: "project-1", sessionId: "session-1", payload: { command: "session.snapshot", data: {} },
    });

    service.forwardAppEvent({
      sequence: 1, channel: "agent:delegation-init",
      data: { sessionId: "session-1", tasks: [{ prompt: "SECRET_PROMPT", id: "t1" }] },
      emittedAt: Date.now(),
    });
    const init = await receiveEvent(connection);
    expect(init.payload.channel).toBe("agent:delegation-init");
    expect((init.payload.data as unknown as { tasks: unknown[] }).tasks).toEqual([{ id: "t1" }]);
    expect(JSON.stringify(init.payload.data)).not.toContain("SECRET_PROMPT");

    service.forwardAppEvent({
      sequence: 2, channel: "agent:delegation-progress",
      data: { sessionId: "session-1", progress: { sessionFile: "/Users/me/secret", prompt: "SECRET_PROMPT", pct: 50 } },
      emittedAt: Date.now(),
    });
    const progress = await receiveEvent(connection);
    expect((progress.payload.data as unknown as { progress: unknown }).progress).toEqual({ pct: 50 });
    expect(JSON.stringify(progress.payload.data)).not.toContain("sessionFile");

    // progress 字段缺失 → 空对象，不抛异常
    service.forwardAppEvent({
      sequence: 3, channel: "agent:delegation-progress",
      data: { sessionId: "session-1" },
      emittedAt: Date.now(),
    });
    const empty = await receiveEvent(connection);
    expect((empty.payload.data as unknown as { progress: unknown }).progress).toEqual({});

    // event.data 非对象：shell-count 原样透传（filteredTaskEvent 仍放行），不崩
    service.forwardAppEvent({
      sequence: 4, channel: "agent:shell-count",
      data: "not-an-object",
      emittedAt: Date.now(),
    });
    const raw = await receiveEvent(connection);
    expect(raw.payload.data as unknown).toBe("not-an-object");
    connection.socket.close();
  });

  it("零连接时畸形 delegation-init 载荷不抛异常（脱敏外提须与原实现执行时机一致）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    // 原实现的脱敏在连接循环体内，零连接时不计算；外提后若无连接门控，解构 null 会抛 TypeError。
    expect(() => service.forwardAppEvent({
      sequence: 1, channel: "agent:delegation-init",
      data: { tasks: [null] },
      emittedAt: Date.now(),
    })).not.toThrow();
  });

  it("关闭通道必须真正释放端口：close 后同端口能被重新占用", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await service.ensureStarted();
    expect(service.isRunning()).toBe(true);
    const port = service.listeningPortNumber();
    service.close();
    expect(service.isRunning()).toBe(false);

    // 再用同一端口起一个新实例：起得来 = 上一个监听确实释放了（否则 EADDRINUSE）
    const again = new RemoteTerminalService(vi.fn(), { port, pairedFile: path.join(dir, "paired2.json") });
    cleanup.push(() => again.close());
    await again.ensureStarted();
    expect(again.listeningPortNumber()).toBe(port);
  });

  it("同一实例 close 后可以重新 ensureStarted（开关来回切换）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await service.ensureStarted();
    service.close();
    expect(service.isRunning()).toBe(false);
    await service.ensureStarted();
    expect(service.isRunning()).toBe(true);
    // port:0 每次重新监听会拿到新的临时端口，这里只证明「能再起来」，端口复用由上一个用例证明
    expect(service.listeningPortNumber()).toBeGreaterThan(0);
  });

  it("短码二维码：手机连上来用短码换完整载荷，码里不含公钥", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const offer = await service.createPairingOffer("192.168.1.8");
    // 二维码只带地址/端口/6 位短码——公钥与 token 都不能出现在码里，否则模块数翻倍
    expect(offer.uri).toMatch(/^easymint:\/\/pair\?h=192\.168\.1\.8&p=\d+&c=[A-Z0-9]{6}$/);
    expect(offer.uri.length).toBeLessThan(70);
    expect(offer.uri).not.toContain(offer.publicKey);

    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const reply = waitForMessage(socket);
    socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    const message = await reply;
    expect(message.type).toBe("mobile-pair-offer");
    const payload = unpackPairingPayload(String(message.payload));
    // 载荷是查表这一刻**现场签发**的：地址与端口沿用二维码里的，
    // token/公钥必然是最新那对（最初那份已经用于生成二维码，用户可能隔几分钟才点配对）
    expect(payload.addresses).toEqual(["192.168.1.8"]);
    expect(payload.port).toBe(offer.port);
    expect(payload.pcId).toBe(offer.pcId);
    expect(payload.token).not.toBe(offer.token);
    expect(payload.publicKey).not.toBe(offer.publicKey);
  });

  it("同一短码可反复查表：每次现场签发新 offer（要把「添加到主屏幕」的时间等进去）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];

    const tokens = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
      cleanup.push(() => socket.close());
      await waitForOpen(socket);
      const reply = waitForMessage(socket);
      socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
      const message = await reply;
      expect(message.type).toBe("mobile-pair-offer");
      tokens.add(unpackPairingPayload(String(message.payload)).token);
    }
    // 两次都是可用的不同 token：用户先装到主屏、再回来配对，短码不能因为「用过一次」就废
    expect(tokens.size).toBe(2);
  });

  it("短码查表：未知短码回 lookup-failed，且不消耗真实短码", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    const bad = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => bad.close());
    await waitForOpen(bad);
    const failed = waitForMessage(bad);
    bad.send(JSON.stringify({ type: "mobile-pair-lookup", code: "ZZZZZZ" }));
    expect((await failed).type).toBe("mobile-pair-lookup-failed");

    // 查表失败不影响真实短码：同一条连接再查一次仍能拿到载荷
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    const okReply = waitForMessage(bad);
    bad.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    expect((await okReply).type).toBe("mobile-pair-offer");
  });

  it("短码查表限次：同一连接试错超过 5 次即被断开", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    for (let i = 0; i < 6; i += 1) {
      socket.send(JSON.stringify({ type: "mobile-pair-lookup", code: "ZZZZZZ" }));
    }
    // 6 位短码不设上限就能被当字典猛试：第 6 次必须直接断开（1008）
    await expect(closed).resolves.toBe(1008);
  });

  it("关掉 App 通道后，已连接的手机立刻被断开（准入不是装饰）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    const closed = new Promise<number>((resolve) => connection.socket.once("close", (code) => resolve(code)));
    service.setAccessPolicy({ allowApp: false, allowWeb: true });
    await expect(closed).resolves.toBe(1008);
  });

  it("浏览器设备在浏览器通道关闭时同样被拒（accessPolicy 按前缀分流）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const connection = await connectPhone(service, offer);
    // web- 前缀设备由浏览器开关管：允许 app、禁 web，不影响手机 App 连接
    service.setAccessPolicy({ allowApp: true, allowWeb: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connection.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("关闭 App 通道会撤掉待确认的配对请求并断开那条连接", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();

    // 停在「手机已发起、电脑还没点允许」：这条连接未认证，不在 connections 里
    const phone = generateRemoteKeyPair();
    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const pairRequest = new Promise<MobilePairRequest>((resolve) => service.once("pair-request", resolve));
    socket.send(JSON.stringify({
      type: "mobile-pair-init",
      token: offer.token,
      deviceId: "phone-1",
      deviceName: "Test Phone",
      publicKey: phone.publicKey,
    }));
    await pairRequest;
    expect(service.listPendingPairs()).toHaveLength(1);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));

    service.setAccessPolicy({ allowApp: false, allowWeb: true });

    // 弹窗必须跟着消失：留着它会让人点「允许」，点了什么也不会发生
    expect(service.listPendingPairs()).toHaveLength(0);
    await expect(closed).resolves.toBe(1008);
  });

  it("App 通道关闭时短码查表不返回配对材料", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const offer = await service.createPairingOffer();
    const code = /c=([A-Z0-9]{6})$/.exec(offer.uri)![1];
    service.setAccessPolicy({ allowApp: false, allowWeb: true });

    const socket = new WebSocket(`ws://127.0.0.1:${offer.port}`);
    cleanup.push(() => socket.close());
    await waitForOpen(socket);
    const reply = waitForMessage(socket);
    socket.send(JSON.stringify({ type: "mobile-pair-lookup", code }));
    // 端口因浏览器通道还开着所以在听，但 App 通道关着就不该把公钥与 token 发出去
    expect((await reply).type).toBe("mobile-pair-lookup-failed");
  });

  it("两条通道都关时拒绝签发配对材料（否则刷新二维码会偷偷把端口听起来）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-mobile-terminal-"));
    const service = new RemoteTerminalService(vi.fn(), { port: 0, pairedFile: path.join(dir, "paired.json") });
    cleanup.push(() => { service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    service.setAccessPolicy({ allowApp: false, allowWeb: false });
    expect(service.isRunning()).toBe(false);
    await expect(service.createPairingOffer()).rejects.toThrow();
    expect(service.isRunning()).toBe(false);
  });
});

it("refreshes cards only for subscribed sessions and replays only the submit receipt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-card-terminal-"));
  let submits = 0, reads = 0;
  const service = new RemoteTerminalService(async (_device, envelope) => {
    if (envelope.payload.command === "session.snapshot") return { messages: [] };
    if ((envelope.payload.data as {action:string}).action === "submit") return { submitted: ++submits };
    return { version: ++reads };
  }, { port: 0, pairedFile: path.join(dir, "paired.json") });
  service.on("error", () => {});
  cleanup.push(() => { service.close(); fs.rmSync(dir, {recursive:true,force:true}); });
  const connection = await connectPhone(service, await service.createPairingOffer());
  const base = { version: 1, sentAt: Date.now(), kind: "command", projectId:"p", sessionId:"s" };
  try {
    await sendCommand(connection, 1, {...base,requestId:"snapshot",payload:{command:"session.snapshot",data:{}}});
    const change = (sessionId:string) => service.forwardAppEvent({
      channel:"session:card-changed", sequence:3, emittedAt:Date.now(), data:{sessionId,uiId:"card"},
    });
    change("other");
    await receiveNothing(connection, 40);
    const event=receiveEvent(connection);
    change("s");
    expect(await event).toMatchObject({payload:{channel:"session:card-changed",data:{sessionId:"s",uiId:"card"}}});
    for (const [index,action] of ["card","card","submit","submit"].entries()) {
      const result=await sendCommand(connection,2+index,{...base,requestId:action,payload:{command:"session.card",data:{action}}});
      expect(result.payload).toMatchObject({ok:true});
    }
    expect([reads,submits]).toEqual([2,1]);
  }finally{connection.socket.close();}
});
