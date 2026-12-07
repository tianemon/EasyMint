import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer as httpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as httpsServer, request as httpsRequest } from "node:https";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect as connectTls } from "node:tls";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import { deviceRequest, miboConnectionData, miboRequest, miBoDevicePlatform,
  miBoPairingInput, type MiBoConnection, type MiBoDeviceAccess, type MiBoDeviceAction, type MiBoDeviceInfo } from "../../shared/mibo-runtime";
import { atomicWrite } from "./native-config-storage";
import type { MiBoUsage } from "./mibo-token-usage";

export const loopback = (host: string) => ["127.0.0.1", "::1", "[::1]", "localhost"].includes(host);
export const miboError = (error: unknown) => error instanceof Error ? error.message : String(error);
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const limit = 48 * 1024 * 1024;
const events = ["mintbot:changed", "mintbot:tasks-changed", "mintbot:companion-changed", "memory:changed", "mintbot:schedule-notice",
  "mintbot:settings-changed", "mintbot:devices-changed"] as const;
type EventName = typeof events[number];
const eventMessage = z.object({ id: z.number().int(), channel: z.enum(events), value: z.unknown().optional() });
const resultMessage = z.object({ id: z.uuid(), ok: z.boolean(), value: z.unknown().optional(), error: z.string().optional() });
const deviceEvent = z.object({ task: z.unknown() }).strict();
const projectGrantsChanged = z.object({ projectGrantsChanged: z.literal(true) }).strict();
const approvalCancellation = z.object({ cancel: z.uuid() }).strict();
const platformHeader = "x-easymint-platform";
const approvalHeader = "x-easymint-mibo-project-approval";
const projectApprovalTimeout = 60_000;
type AccessRow = { can_manage: number };
type DeviceRow = AccessRow & { id: string; label: string; platform: MiBoDeviceInfo["platform"] | null };
type ClientRow = { role: "desktop" | "device"; device: string; platform: DeviceRow["platform"] };
type Handler = (method: string, args: unknown[], clientId?: string) => unknown;
type Peer = { id: string; socket: WebSocket; projectApproval: boolean };
type Pending = { peer: Peer; finish(error?: Error, value?: unknown): void };

export function parseMiBoAddress(raw: string) {
  const url = new URL(raw);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url.hostname))) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("MiBo 需要 HTTPS 地址。本机连接可使用回环地址。");
  }
  return url;
}

export function miBoFingerprint(certificate: string) {
  return new X509Certificate(certificate).fingerprint256.replaceAll(":", "").toLowerCase();
}

export async function readPinnedMiBoCertificate(raw: string, fingerprint: string) {
  const address = parseMiBoAddress(raw);
  if (address.protocol !== "https:") throw new Error("证书指纹只用于 HTTPS 配对。");
  const expected = fingerprint.replaceAll(":", "").toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(expected)) throw new Error("MiBo 证书指纹格式无效。");
  // Read the certificate without sending an invitation or credentials.
  return new Promise<string>((resolve, reject) => {
    const socket = connectTls({
      host: address.hostname.replace(/^\[|\]$/gu, ""), port: Number(address.port || 443), minVersion: "TLSv1.3", rejectUnauthorized: false,
    });
    const timeout = setTimeout(() => socket.destroy(new Error("读取 MiBo 证书超时。")), 8_000);
    socket.once("error", reject);
    socket.once("close", () => {
      clearTimeout(timeout);
      reject(new Error("未收到 MiBo 的证书。"));
    });
    socket.once("secureConnect", () => {
      try {
        const certificate = socket.getPeerX509Certificate()?.toString();
        if (!certificate || miBoFingerprint(certificate) !== expected) throw new Error("MiBo 证书指纹与配对信息不符。");
        resolve(certificate);
      } catch (error) {
        reject(error);
      } finally {
        socket.destroy();
      }
    });
  });
}

function managers(db: DatabaseSync) {
  return Number(db.prepare("SELECT count(*) AS count FROM clients WHERE role='desktop' AND can_manage=1").get()?.count ?? 0);
}

function saveInvitation(root: string, manage: boolean) {
  const invite = token(), expiresAt = Date.now() + 10 * 60_000;
  atomicWrite(path.join(root, "mibo-invitation.json"), JSON.stringify({ hash: digest(invite), expiresAt, access: { manage, projects: true } }));
  return { invite, expiresAt };
}

/** The local service account is the recovery authority for an independent host. */
export function makeMiBoInvitation(root: string) {
  const db = new DatabaseSync(path.join(root, "mibo-links.sqlite"), { readOnly: true });
  try {
    return saveInvitation(root, !managers(db)).invite;
  } finally { db.close(); }
}

export function claimMiBoManagement(root: string, raw: unknown) {
  const { instanceId, deviceId } = z.object({ instanceId: z.uuid(), deviceId: z.uuid() }).strict().parse(raw);
  const db = new DatabaseSync(path.join(root, "mibo-links.sqlite"));
  try {
    if (db.prepare("SELECT id FROM instance LIMIT 1").get()?.id !== instanceId) throw new Error("指定的 MiBo 实例不符。");
    if (!db.prepare("UPDATE clients SET can_manage=1 WHERE device=? AND role='desktop'").run(deviceId).changes) {
      throw new Error("此 MiBo 未登记该设备。");
    }
    return { instanceId, deviceId, manage: true };
  } finally { db.close(); }
}

function deviceAccess(row: AccessRow): MiBoDeviceAccess {
  return { manage: row.can_manage === 1, projects: true };
}

export async function exchangeMiBoInvitation(url: string, invite: string, certificate?: string) {
  const identity = miboConnectionData.parse(await rpcRequest(url, "/pair", undefined, { invite, label: os.hostname() }, certificate));
  return { ...identity, url, certificate } satisfies MiBoConnection;
}

export async function connectMiBoInvitation(raw: unknown) {
  const input = miBoPairingInput.parse(raw);
  const url = parseMiBoAddress(input.url).origin;
  const certificate = input.fingerprint ? await readPinnedMiBoCertificate(url, input.fingerprint) : input.certificate;
  const connection = await exchangeMiBoInvitation(url, input.invite, certificate);
  if (input.instanceId && connection.instanceId !== input.instanceId) {
    await unlinkMiBoConnection(connection).catch(() => {});
    throw new Error("配对回执与预期的 MiBo 实例不符。");
  }
  return connection;
}

export function unlinkMiBoConnection(connection: MiBoConnection) {
  return rpcRequest(connection.url, "/revoke", connection.credential, { deviceId: connection.deviceId }, connection.certificate);
}

function response(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function body(request: IncomingMessage, maxBytes = limit) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("MiBo 请求过大。");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
}

export function rpcRequest<T>(base: string, route: string, credential?: string, data?: unknown, certificate?: string, timeout = 12_000): Promise<T> {
  const address = new URL(route, parseMiBoAddress(base));
  const payload = data === undefined ? undefined : Buffer.from(JSON.stringify(data));
  return new Promise((resolve, reject) => {
    const request = (address.protocol === "https:" ? httpsRequest : httpRequest)(address, {
      method: payload ? "POST" : "GET", ca: certificate,
      headers: {
        ...(credential ? { authorization: "Bearer " + credential } : {}),
        [platformHeader]: process.platform,
        ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
      },
    }, res => {
      void body(res).then(value => {
        const result = z.object({ result: z.unknown().optional(), error: z.string().optional() }).parse(value);
        if ((res.statusCode ?? 500) >= 400 || result.error) throw new Error(result.error ?? "MiBo 连接请求失败。");
        resolve(result.result as T);
      }).catch(reject);
    });
    request.on("error", reject);
    request.setTimeout(timeout, () => request.destroy(new Error("连接 MiBo 超时。")));
    request.end(payload);
  });
}

export function miboSocket(connection: MiBoConnection, route: string, role: "desktop" | "device", projectApproval = false) {
  const address = new URL(route, parseMiBoAddress(connection.url));
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(address, {
    headers: { authorization: "Bearer " + (role === "device" ? connection.deviceCredential : connection.credential),
      [platformHeader]: process.platform, ...(projectApproval ? { [approvalHeader]: "2" } : {}) },
    ca: connection.certificate, maxPayload: limit, handshakeTimeout: 8_000, perMessageDeflate: false,
  });
}

export class MiBoLink {
  private readonly db: DatabaseSync;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: limit, perMessageDeflate: false });
  private readonly subscribers = new Map<WebSocket, string>();
  private readonly peers = new Map<string, Peer>();
  private readonly pending = new Map<string, Pending>();
  private nextEvent?: ReturnType<typeof setTimeout>;
  private closing = false;
  private heartbeat: ReturnType<typeof setInterval>;
  private readonly http;
  readonly instanceId: string;
  readonly ownerId: string;

  constructor(private readonly root: string, tls: { key: Buffer; cert: Buffer } | undefined,
    private readonly invoke: Handler, private readonly status: () => Promise<unknown>,
    private readonly receiveTask: (deviceId: string, task: unknown) => void,
    private readonly connected?: (deviceId: string) => void) {
    this.db = new DatabaseSync(path.join(root, "mibo-links.sqlite"));
    this.db.exec("CREATE TABLE IF NOT EXISTS instance (id TEXT PRIMARY KEY, owner_id TEXT); CREATE TABLE IF NOT EXISTS clients (hash TEXT PRIMARY KEY, role TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL, platform TEXT); CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, value TEXT)");
    const clientColumns = new Set(this.db.prepare("PRAGMA table_info(clients)").all().map(column => column.name));
    if (!clientColumns.has("platform")) {
      this.db.exec("ALTER TABLE clients ADD COLUMN platform TEXT");
    }
    if (!clientColumns.has("can_manage")) this.db.exec("ALTER TABLE clients ADD COLUMN can_manage INTEGER NOT NULL DEFAULT 0");
    if (!this.db.prepare("PRAGMA table_info(instance)").all().some(column => column.name === "owner_id")) {
      this.db.exec("ALTER TABLE instance ADD COLUMN owner_id TEXT");
    }
    this.db.exec("CREATE TABLE IF NOT EXISTS token_usage (feature TEXT, reference TEXT, provider TEXT, model TEXT, prompts INTEGER, input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER, recorded_at INTEGER, PRIMARY KEY (feature, reference, provider, model))");
    const instance = this.db.prepare("SELECT id, owner_id FROM instance LIMIT 1").get() as { id: string; owner_id?: string } | undefined;
    this.instanceId = instance?.id ?? randomUUID();
    this.ownerId = instance?.owner_id ?? randomUUID();
    if (!instance) this.db.prepare("INSERT INTO instance (id, owner_id) VALUES (?, ?)").run(this.instanceId, this.ownerId);
    else if (!instance.owner_id) this.db.prepare("UPDATE instance SET owner_id=? WHERE id=?").run(this.ownerId, this.instanceId);
    const listen = (req: IncomingMessage, res: ServerResponse) => {
      void this.handle(req, res).catch(error => response(res, 400, { error: miboError(error) }));
    };
    this.http = tls ? httpsServer({ ...tls, minVersion: "TLSv1.3" }, listen) : httpServer(listen);
    const responding = new Set<WebSocket>();
    this.sockets.on("connection", (socket: WebSocket) => {
      responding.add(socket);
      socket.on("pong", () => responding.add(socket));
      socket.on("close", () => responding.delete(socket));
    });
    this.heartbeat = setInterval(() => {
      for (const socket of this.sockets.clients) {
        if (!responding.delete(socket)) socket.terminate();
        else socket.ping();
      }
    }, 25_000);
    this.heartbeat.unref();
    this.http.on("upgrade", (req, socket, head) => {
      const client = this.client(req);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!client || url.pathname !== (client.role === "device" ? "/device" : "/events")) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      this.sockets.handleUpgrade(req, socket, head, ws => {
        ws.on("error", () => ws.close());
        this.sockets.emit("connection", ws, req);
        if (client.role === "device") this.attachPeer(client.device, ws, req.headers[approvalHeader] === "2");
        else {
          this.subscribers.set(ws, client.device);
          ws.on("close", () => this.subscribers.delete(ws));
          const after = Number(url.searchParams.get("after") ?? 0);
          for (const row of this.db.prepare("SELECT * FROM events WHERE id > ? ORDER BY id").all(Number.isSafeInteger(after) ? after : 0)) {
            ws.send(JSON.stringify({ id: row.id, channel: row.channel, value: typeof row.value === "string" ? JSON.parse(row.value) : undefined }));
          }
        }
      });
    });
  }

  private client(req: IncomingMessage) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 512) return;
    const client = this.db.prepare("SELECT role,device,platform FROM clients WHERE hash=?").get(digest(header.slice(7))) as ClientRow | undefined;
    const platform = miBoDevicePlatform.safeParse(req.headers[platformHeader]).data;
    if (client && platform && platform !== client.platform) {
      this.db.prepare("UPDATE clients SET platform=? WHERE device=?").run(platform, client.device);
      this.emit("mintbot:devices-changed");
    }
    return client;
  }

  pair(label: string, platform?: MiBoDeviceInfo["platform"], manage = false) {
    const device = randomUUID();
    const credential = token(), deviceCredential = token();
    const insert = this.db.prepare("INSERT INTO clients (hash, role, device, label, platform, can_manage) VALUES (?,?,?,?,?,?)");
    this.db.exec("BEGIN");
    try {
      insert.run(digest(credential), "desktop", device, label, platform ?? null, Number(manage));
      insert.run(digest(deviceCredential), "device", device, label, platform ?? null, 0);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.emit("mintbot:devices-changed");
    return { instanceId: this.instanceId, credential, deviceCredential, deviceId: device };
  }

  localOwner() {
    const file = path.join(this.root, "mibo-local-owner.json");
    const schema = z.object({ instanceId: z.uuid(), deviceId: z.uuid(), credential: z.string(), deviceCredential: z.string() });
    if (existsSync(file)) {
      const saved = schema.parse(JSON.parse(readFileSync(file, "utf8")));
      const clients = this.db.prepare("SELECT count(*) AS count FROM clients WHERE device=? AND hash IN (?,?)")
        .get(saved.deviceId, digest(saved.credential), digest(saved.deviceCredential));
      if (saved.instanceId === this.instanceId && clients?.count === 2) {
        if (!managers(this.db)) this.db.prepare("UPDATE clients SET can_manage=1 WHERE device=? AND role='desktop'").run(saved.deviceId);
        return saved;
      }
    }
    const owner = this.pair("本机 EasyMint", undefined, true);
    atomicWrite(file, JSON.stringify(owner));
    return owner;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (req.url === "/health" && req.method === "GET") return response(res, 200, { result: true });
    if (req.url === "/pair" && req.method === "POST") {
      const input = z.object({ invite: z.string().max(128), label: z.string().min(1).max(128) }).strict().parse(await body(req, 4096));
      const file = path.join(this.root, "mibo-invitation.json");
      if (!existsSync(file)) return response(res, 403, { error: "配对邀请不存在或已使用。" });
      const record = z.object({ hash: z.string(), expiresAt: z.number(), access: z.object({ manage: z.boolean() }).optional() }).parse(JSON.parse(readFileSync(file, "utf8")));
      if (record.expiresAt < Date.now() || digest(input.invite) !== record.hash) return response(res, 403, { error: "配对邀请无效或已过期。" });
      unlinkSync(file);
      return response(res, 200, { result: this.pair(input.label, miBoDevicePlatform.safeParse(req.headers[platformHeader]).data, record.access?.manage) });
    }
    const client = this.client(req);
    if (client?.role !== "desktop") return response(res, 401, { error: "请先配对 MiBo。" });
    if (req.url === "/status" && req.method === "GET") {
      const status = z.record(z.string(), z.unknown()).parse(await this.status());
      const access = this.access(client.device);
      if (!access) return response(res, 401, { error: "设备配对已解除。" });
      return response(res, 200, { result: { ...status, ownerId: this.ownerId, access } });
    }
    if (req.url === "/chat" && req.method === "POST") {
      const request = miboRequest.parse(await body(req));
      const access = this.access(client.device);
      if (!access) return response(res, 401, { error: "设备配对已解除。" });
      const managesHost = ["configure", "save-profile", "save-role-settings", "save-providers", "copy-provider"].includes(request.method);
      if (managesHost && !access.manage) return response(res, 403, { error: "请从管理设备修改 MiBo 设置。" });
      return response(res, 200, { result: await this.invoke(request.method, request.args, client.device) });
    }
    if (req.url === "/config" && req.method === "POST") {
      const patch = await body(req);
      if (!this.access(client.device)?.manage) return response(res, 403, { error: "请从管理设备修改 MiBo 设置。" });
      return response(res, 200, { result: await this.invoke("config", [patch], client.device) });
    }
    if (req.url === "/devices" && req.method === "GET") {
      return response(res, 200, { result: this.devices().map(device => device.id === client.device ? { ...device, currentClient: true } : device) });
    }
    if (req.url === "/invite" && req.method === "POST") {
      if (!this.access(client.device)?.manage) return response(res, 403, { error: "请从管理设备添加新设备。" });
      return response(res, 200, { result: { instanceId: this.instanceId, ...saveInvitation(this.root, false) } });
    }
    if (req.url === "/revoke" && req.method === "POST") {
      const { deviceId } = z.object({ deviceId: z.uuid() }).strict().parse(await body(req));
      const access = this.access(client.device);
      if (!access || (!access.manage && deviceId !== client.device)) return response(res, 403, { error: "请从管理设备解除其他设备的配对。" });
      this.db.prepare("DELETE FROM clients WHERE device=?").run(deviceId);
      this.peers.get(deviceId)?.socket.close();
      this.emit("mintbot:devices-changed");
      for (const [socket, owner] of this.subscribers) if (owner === deviceId) socket.close();
      return response(res, 200, { result: true });
    }
    response(res, 404, { error: "MiBo 接口不存在。" });
  }

  async listen(host: string, port: number) {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, host, () => { this.http.off("error", reject); resolve(); });
    });
    const bound = this.http.address();
    if (!bound || typeof bound === "string") throw new Error("MiBo 监听地址不可用。");
    return bound.port;
  }

  private deviceInfo(row: DeviceRow): MiBoDeviceInfo {
    const { id, label, platform } = row;
    return { id, label, access: deviceAccess(row), online: this.peers.has(id), ...(platform ? { platform } : {}) };
  }

  access(deviceId: string): MiBoDeviceAccess | undefined {
    const row = this.db.prepare("SELECT can_manage FROM clients WHERE role='desktop' AND device=?").get(deviceId) as AccessRow | undefined;
    return row && deviceAccess(row);
  }

  devices(): MiBoDeviceInfo[] {
    const rows = this.db.prepare("SELECT device AS id,label,platform,can_manage FROM clients WHERE role='desktop' ORDER BY label,device").all() as DeviceRow[];
    return rows.map(row => this.deviceInfo(row));
  }

  device(id: string): MiBoDeviceInfo | undefined {
    const row = this.db.prepare("SELECT device AS id,label,platform,can_manage FROM clients WHERE role='desktop' AND device=?").get(id) as DeviceRow | undefined;
    if (row) return this.deviceInfo(row);
  }

  countUsage({feature,reference,provider,model,usage}: MiBoUsage) {
    if (!usage) return;
    this.db.prepare(`INSERT INTO token_usage VALUES(?,?,?,?,1,?,?,?,?,?)
      ON CONFLICT(feature,reference,provider,model) DO UPDATE SET
      prompts=prompts+1,input=input+excluded.input,output=output+excluded.output,
      cache_read=cache_read+excluded.cache_read,cache_write=cache_write+excluded.cache_write,recorded_at=excluded.recorded_at`)
      .run(feature,reference,provider,model,usage.input??0,usage.output??0,usage.cacheRead??0,usage.cacheWrite??0,Date.now());
  }

  usage() { return this.db.prepare("SELECT * FROM token_usage ORDER BY recorded_at DESC LIMIT 100").all(); }

  private attachPeer(id: string, socket: WebSocket, projectApproval: boolean) {
    this.peers.get(id)?.socket.close();
    const peer = { id, socket, projectApproval };
    this.peers.set(id, peer);
    this.emit("mintbot:devices-changed");
    socket.on("close", () => {
      if (this.peers.get(id) === peer) {
        this.peers.delete(id);
        this.emit("mintbot:devices-changed");
      }
      for (const current of this.pending.values()) if (current.peer === peer) current.finish(new Error("目标设备已断开，请核对回执。"));
    });
    socket.on("message", data => {
      if (this.peers.get(id) !== peer) return;
      try {
        const payload: unknown = JSON.parse(data.toString());
        const parsed = resultMessage.safeParse(payload);
        if (parsed.success) {
          const current = this.pending.get(parsed.data.id);
          if (current?.peer === peer) current.finish(parsed.data.ok ? undefined : new Error(parsed.data.error ?? "设备操作失败。"), parsed.data.value);
        } else if (projectGrantsChanged.safeParse(payload).success) {
          this.emit("mintbot:devices-changed");
        } else {
          const event = deviceEvent.parse(payload);
          this.receiveTask(id, event.task);
        }
      } catch { socket.close(1003, "invalid device event"); }
    });
    this.connected?.(id);
  }

  request(deviceId: string, action: MiBoDeviceAction, payload: unknown, signal?: AbortSignal) {
    const peer = this.peers.get(deviceId);
    if (!peer || peer.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("目标设备离线。"));
    const approval = action === "request-project-access";
    if (approval && !peer.projectApproval) return Promise.reject(new Error("目标设备的 EM 尚不支持弹出项目授权申请，请更新该设备或用它的 Mint 办理。"));
    signal?.throwIfAborted();
    const id = randomUUID();
    const timeoutMs = approval ? projectApprovalTimeout : 15_000;
    const expiresAt = Date.now() + timeoutMs;
    return new Promise<unknown>((resolve, reject) => {
      const cancelApproval = () => {
        if (approval && peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify({ cancel: id }), () => {});
      };
      const abort = () => {
        cancelApproval();
        finish(new Error("已停止等待设备回执。"));
      };
      const finish = (error?: Error, value?: unknown) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        this.pending.delete(id);
        if (error) reject(error); else resolve(value);
      };
      const timeout = setTimeout(() => {
        cancelApproval();
        finish(new Error(approval ? "项目授权申请已超时。" : "目标设备未及时返回回执。"));
      }, timeoutMs);
      this.pending.set(id, { peer, finish });
      signal?.addEventListener("abort", abort, { once: true });
      peer.socket.send(JSON.stringify({ id, action, payload, expiresAt }), error => { if (error) finish(error); });
    });
  }

  emit(channel: string, value?: unknown) {
    if (this.closing) return;
    const name = z.enum(events).safeParse(channel);
    if (!name.success) return;
    if (name.data === "mintbot:changed") {
      this.nextEvent ??= setTimeout(() => { this.nextEvent = undefined; this.publish(name.data); }, 45);
      return;
    }
    this.publish(name.data, value);
  }

  private publish(channel: EventName, value?: unknown) {
    const saved = this.db.prepare("INSERT INTO events(channel,value) VALUES (?,?)").run(channel, value === undefined ? null : JSON.stringify(value));
    const id = Number(saved.lastInsertRowid);
    if (id % 64 === 0) this.db.prepare("DELETE FROM events WHERE id <= ?").run(id - 512);
    const event = JSON.stringify({ id, channel, value });
    for (const socket of this.subscribers.keys()) {
      if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 2 * 1024 * 1024) socket.send(event);
      else socket.close();
    }
  }

  async close() {
    this.closing = true;
    clearTimeout(this.nextEvent);
    clearInterval(this.heartbeat);
    for (const pending of this.pending.values()) pending.finish(new Error("MiBo 正在退出。"));
    for (const socket of this.sockets.clients) socket.terminate();
    await new Promise<void>(resolve => this.http.close(() => resolve()));
    this.sockets.close();
    this.db.close();
  }
}

export function watchMiBoDevice(connection: MiBoConnection,
  execute: (action: MiBoDeviceAction, payload: unknown, expiresAt: number, approvalSignal?: AbortSignal) => Promise<unknown>,
  projectApproval = false) {
  let socket: WebSocket | undefined, closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function connect() {
    const peer = socket = miboSocket(connection, "/device", "device", projectApproval);
    const approvals = new Map<string, AbortController>();
    peer.on("message", data => {
      void (async () => {
        const frame = JSON.parse(data.toString());
        const cancellation = approvalCancellation.safeParse(frame);
        if (cancellation.success) {
          approvals.get(cancellation.data.cancel)?.abort();
          return;
        }
        const request = deviceRequest.parse(frame);
        const finish = (value: unknown) => { if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify(value)); };
        const approval = request.action === "request-project-access" ? new AbortController() : undefined;
        if (approval) approvals.set(request.id, approval);
        try {
          const remaining = request.expiresAt - Date.now();
          if (remaining <= 0) throw new Error("设备指令已过期。");
          const signal = approval && AbortSignal.any([approval.signal, AbortSignal.timeout(Math.min(projectApprovalTimeout, remaining))]);
          finish({ id: request.id, ok: true, value: await execute(request.action, request.payload, request.expiresAt, signal) });
        } catch (error) { finish({ id: request.id, ok: false, error: miboError(error) }); }
        finally { if (approval) approvals.delete(request.id); }
      })().catch(() => peer.close(1003, "invalid request"));
    });
    peer.on("error", () => peer.close());
    peer.on("close", () => {
      for (const approval of approvals.values()) approval.abort();
      if (!closed) retry = setTimeout(connect, 2500);
    });
  }
  connect();
  return {
    online: () => socket?.readyState === WebSocket.OPEN,
    report: (task: unknown) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ task })); },
    projectGrantsChanged: () => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ projectGrantsChanged: true })); },
    close: () => { closed = true; clearTimeout(retry); socket?.close(); },
  };
}

export function watchMiBoEvents(connection: MiBoConnection, onEvent: (channel: EventName, value?: unknown) => void, onState: (open: boolean) => void) {
  let socket: WebSocket | undefined, closed = false, after = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function connect() {
    const stream = socket = miboSocket(connection, "/events?after=" + after, "desktop");
    stream.on("open", () => { if (!closed) onState(true); });
    stream.on("message", data => {
      try {
        const event = eventMessage.parse(JSON.parse(data.toString()));
        if (event.id > after) { after = event.id; onEvent(event.channel, event.value); }
      } catch { stream.close(1003, "invalid event"); }
    });
    stream.on("error", () => stream.close());
    stream.on("close", () => {
      if (closed) return;
      onState(false);
      if (!closed) retry = setTimeout(connect, 2500);
    });
  }
  connect();
  return () => { closed = true; clearTimeout(retry); socket?.close(); };
}
