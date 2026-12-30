import { miBoClientTls } from "./mibo-client-tls";
import { checkServerIdentity } from "node:tls";
import { miBoHostUpdateQuery,miBoBundledRelease,miBoBundleOfferHeader,miBoBundleInstanceHeader } from "../../shared/mibo-host-update";
import type { HostUpdateControl } from "./mibo-update-control";
import { assertMiBoBundleUpload, MiBoBundleReceiveError, updateFolder, withUploadedMiBoBundle } from "./mibo-bundle-update";
import {setTimeout as delay} from "node:timers/promises";
import {exitAt} from "../../shared/mibo-file-throw";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { createReadStream, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer as httpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as httpsServer, request as httpsRequest } from "node:https";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect as connectTls } from "node:tls";
import WebSocket, { WebSocketServer } from "ws";
import { ordinaryMatches } from "./mibo-ordinary-file-tool";
import { ordinaryExportPathInput, type OrdinaryExportPath } from "../../shared/mibo-ordinary-file";
import { z } from "zod";
import { deviceRequest, miboConnectionData, miboConnectionMethods, miboRequest, miBoDevicePlatform,
  miBoPairingInput, type MiBoConnection, type MiBoDeviceAccess, type MiBoDeviceAction, type MiBoDeviceInfo } from "../../shared/mibo-runtime";
import { deviceCommandRequest, deviceCommandResult } from "../../shared/mibo-device-command";
import { miBoDeviceStatus, miBoDeviceStatusInput } from "../../shared/mibo-device-status";
import type { MiBoGroupTraffic } from "../../shared/mibo-connections";
import { control as remoteControl, RemoteProfiles } from "./mibo-remote/profiles";
import { atomicWrite } from "./native-config-storage";
import type { MiBoUsage } from "./mibo-token-usage";

import type {PetTicket,PetPerformance} from "../../shared/mibo-pet";
import {ThrowSubscribers,throwSignal} from "./mibo-file-throw";
import { FileLinks } from "./mibo-file-links";
import { MiBoFileStore } from "./mibo-file-store";
import { pipeline } from "node:stream/promises";

export const loopback = (host: string) => ["127.0.0.1", "::1", "[::1]", "localhost"].includes(host);
export const miboError = (error: unknown) => error instanceof Error ? error.message : String(error);
const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const limit = 48 * 1024 * 1024;
const events = ["mintbot:changed", "mintbot:tasks-changed", "mintbot:companion-changed", "memory:changed", "mintbot:schedule-notice",
  "mintbot:settings-changed", "mintbot:devices-changed"] as const;
type EventName = typeof events[number];
const notificationPath = "/notifications";
const groupTrafficHeader = "x-easymint-mibo-group-traffic";
const groupTrafficAlertFrame = z.object({
  kind: z.literal("group-traffic-alert"),
  group: z.object({
    channel: z.literal("qq"), groupId: z.string().min(1).max(512),
    received: z.number().int().nonnegative(), blocked: z.number().int().nonnegative(), lastAt: z.number().int().nonnegative(),
    alert: z.object({id:z.string().min(1).max(128),at:z.number().int().nonnegative(),lastAt:z.number().int().nonnegative(),
      kind:z.enum(["member","group"]),count:z.number().int().positive(),member:z.string().max(128).optional()}).strict(),
  }).strict(),
}).strict();
const eventMessage = z.object({ id: z.number().int(), channel: z.enum(events), value: z.unknown().optional() });
const resultMessage = z.object({ id: z.uuid(), ok: z.boolean(), value: z.unknown().optional(), error: z.string().optional() });
const deviceEvent = z.object({ task: z.unknown() }).strict();
const projectGrantsChanged = z.object({ projectGrantsChanged: z.literal(true), writeDocuments: z.boolean().optional() }).strict();
const approvalCancellation = z.object({ cancel: z.uuid() }).strict();
const platformHeader = "x-easymint-platform";
const documentHeader = "x-easymint-mibo-document-write";
const commandHeader = "x-easymint-mibo-command";
const deviceStatusHeader = "x-easymint-mibo-device-status";
const approvalHeader = "x-easymint-mibo-project-approval";
const projectApprovalTimeout = 60_000;
type DeviceRow = { id: string; label: string; platform: MiBoDeviceInfo["platform"] | null };
type ClientRow = { role: "desktop" | "device"; device: string; platform: DeviceRow["platform"] };
type Handler = (method: string, args: unknown[], clientId?: string) => unknown;
type Peer = { id: string; socket: WebSocket; projectApproval: boolean; writeDocuments?: boolean; deviceStatus: boolean; commands: boolean };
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

function saveInvitation(root: string) {
  const invite = token(), expiresAt = Date.now() + 10 * 60_000;
  atomicWrite(path.join(root, "mibo-invitation.json"), JSON.stringify({ hash: digest(invite), expiresAt, access: { manage: true, projects: true } }));
  return { invite, expiresAt };
}

export function makeMiBoInvitation(root: string) {
  return saveInvitation(root).invite;
}

// Compatibility for older CLI clients and hosts reading the same database.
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

// Only paired personal clients (historically called "desktop", including mobile).
// The companion execution credential uses role="device" and cannot manage the host.
// Ignore legacy can_manage for existing pairings; keep the column for rollback.
function pairedClientAccess(): MiBoDeviceAccess {
  return { manage: true, projects: true, editRole: true };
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
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown; }
  catch { throw new Error("MiBo 请求格式无效。"); }
}

export function rpcRequest<T>(base: string, route: string, credential?: string, data?: unknown, certificate?: string, timeout = 12_000, updateDeviceCredential?: string, privatePort?: number): Promise<T> {
  const address = new URL(route, parseMiBoAddress(base));
  const payload = data === undefined ? undefined : Buffer.from(JSON.stringify(data));
  return new Promise((resolve, reject) => {
    const request = (address.protocol === "https:" ? httpsRequest : httpRequest)(address, {
      method: payload ? "POST" : "GET", ...miBoClientTls(certificate),
      // Dial the supervisor locally even if the LAN changed. Its certificate
      // still identifies the original paired address, not the loopback IP.
      ...(privatePort && route==="/remote-access/control" && address.protocol==="https:" && certificate ? {
        hostname:"127.0.0.1", port:privatePort, agent:false as const,
        checkServerIdentity:(_host,cert)=>checkServerIdentity(address.hostname,cert),
      } : {}),
      headers: {
        ...(credential ? { authorization: "Bearer " + credential } : {}),
        [platformHeader]: process.platform,
        ...(updateDeviceCredential && (route === "/host-update/status" || route === "/host-update/restart-guard") ? { "x-easymint-update-device": updateDeviceCredential } : {}),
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

export function miboSocket(connection: MiBoConnection, route: string, role: "desktop" | "device", projectApproval = false, writeDocuments?: boolean, groupTraffic = false, deviceStatus = false, commands = false) {
  const address = new URL(route, parseMiBoAddress(connection.url));
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(address, {
    headers: { authorization: "Bearer " + (role === "device" ? connection.deviceCredential : connection.credential),
      ...(writeDocuments === undefined ? {} : { [documentHeader]: writeDocuments ? "1" : "0" }),
      [platformHeader]: process.platform, ...(projectApproval ? { [approvalHeader]: "2" } : {}),
      ...(groupTraffic ? { [groupTrafficHeader]: "1" } : {}),
      ...(role === "device" && commands ? { [commandHeader]: "1" } : {}),
      ...(role === "device" && deviceStatus ? { [deviceStatusHeader]: "1" } : {}) },
    ...miBoClientTls(connection.certificate), maxPayload: limit, handshakeTimeout: 8_000, perMessageDeflate: false,
  });
}

export class MiBoLink {
  private remote?: { owner: string; profiles: RemoteProfiles };
  enableRemoteProfiles(owner: string) {
    const profiles = new RemoteProfiles(this.db, this.instanceId);
    profiles.initialize();
    this.remote = { owner, profiles };
  }
  private readonly db: DatabaseSync;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: limit, perMessageDeflate: false });
  private readonly throwSubscribers=new ThrowSubscribers();
  private readonly subscribers = new Map<WebSocket, string>();
  private readonly groupTrafficSockets = new Set<WebSocket>();
  private readonly notificationSockets = new Map<WebSocket, string>();
  private readonly peers = new Map<string, Peer>();
  private readonly pending = new Map<string, Pending>();
  private nextEvent?: ReturnType<typeof setTimeout>;
  private closing = false;
  private readonly fileUploads = new Map<string,{
    deviceId:string; id:string; owner:string; name:string; expires:number; cancel:AbortController; peer?:Peer;
    started?:boolean; progress?:()=>void;
  }>();
  private fileLinks?:FileLinks;
  configureFileLinks(origin:string|undefined,generation:()=>string|undefined){
    return this.fileLinks=FileLinks.configured(this.db,origin,generation);
  }
  private readonly fileStore:MiBoFileStore;
  private heartbeat: ReturnType<typeof setInterval>;
  private readonly http;
  readonly instanceId: string;
  readonly ownerId: string;

  constructor(private readonly root: string, private readonly tls: { key: Buffer; cert: Buffer } | undefined,
    private readonly invoke: Handler, private readonly status: (clientId?: string) => Promise<unknown>,
    private readonly receiveTask: (deviceId: string, task: unknown) => void,
    private readonly connected?: (deviceId: string) => void,
    private readonly hostUpdate?: HostUpdateControl) {
    this.fileStore=new MiBoFileStore(path.join(root,"mintbot","delivered-files"));
    this.db = new DatabaseSync(path.join(root, "mibo-links.sqlite"));
    this.db.exec("PRAGMA busy_timeout=250");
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
    // Advertise the extended grant-change frame only to peers that understand it.
    // Older hosts strictly reject unknown keys, so devices wait for this handshake.
    this.sockets.on("headers", (headers,req) => {
      if (req.headers[documentHeader] !== undefined) headers.push(documentHeader + ": 1");
    });
    this.sockets.on("connection", (socket: WebSocket) => {
      responding.add(socket);
      socket.on("pong", () => responding.add(socket));
      socket.on("close", () => responding.delete(socket));
    });
    this.heartbeat = setInterval(() => {
      try { this.fileLinks?.clearExpired(); } catch { /* Expiry is also checked at read time. */ }
      for (const socket of this.sockets.clients) {
        if (!responding.delete(socket)) socket.terminate();
        else socket.ping();
      }
    }, 25_000);
    this.heartbeat.unref();
    this.http.on("upgrade", (req, socket, head) => {
      const client = this.client(req);
      const url = new URL(req.url ?? "/", "http://localhost");
      const notification = url.pathname === notificationPath;
      if (!client || (client.role === "device" ? url.pathname !== "/device" : !notification && url.pathname !== "/events")) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      this.sockets.handleUpgrade(req, socket, head, ws => {
        ws.on("error", () => ws.close());
        this.sockets.emit("connection", ws, req);
        if (client.role === "device") this.attachPeer(client.device, ws, req.headers[approvalHeader] === "2",
          req.headers[documentHeader] === undefined ? undefined : req.headers[documentHeader] === "1", req.headers[deviceStatusHeader] === "1", req.headers[commandHeader] === "1");
        else if (notification) {
          this.notificationSockets.set(ws, client.device);
          ws.on("close", () => this.notificationSockets.delete(ws));
          ws.on("message", () => ws.close(1008, "receive only"));
        } else {
          this.subscribers.set(ws, client.device);
          this.throwSubscribers.watch(ws,client.device);
          if (req.headers[groupTrafficHeader]==="1") this.groupTrafficSockets.add(ws);
          ws.on("close", () => { this.subscribers.delete(ws); this.groupTrafficSockets.delete(ws); });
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

  pair(label: string, platform?: MiBoDeviceInfo["platform"]) {
    const device = randomUUID();
    const credential = token(), deviceCredential = token();
    const insert = this.db.prepare("INSERT INTO clients (hash, role, device, label, platform, can_manage) VALUES (?,?,?,?,?,?)");
    this.db.exec("BEGIN");
    try {
      insert.run(digest(credential), "desktop", device, label, platform ?? null, 1);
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
        return saved;
      }
    }
    const owner = this.pair("本机 EasyMint");
    atomicWrite(file, JSON.stringify(owner));
    return owner;
  }

  private readonly ordinaryNames=new WeakMap<Peer,Map<string,{name:string;until:number}>>();
  async ordinarySearch(deviceId:string,query:string,location?:string,signal?:AbortSignal,dir?:string,sort?:"size-asc"|"size-desc",offset?:number,limit?:number){
    const peer=this.peers.get(deviceId);
    const result=ordinaryMatches.parse(await this.request(deviceId,"ordinary-file-search",{query,location,dir,sort,offset,limit},signal));
    if(!peer || this.peers.get(deviceId)!==peer)throw new Error("设备连接已变化。");
    const names=this.ordinaryNames.get(peer)??new Map<string,{name:string;until:number}>();
    const now=Date.now();
    for(const [key,row] of names)if(row.until<=now)names.delete(key);
    for(const file of result.files)names.set(file.ref,{name:file.name,until:now+900_000});
    this.ordinaryNames.set(peer,names);
    return result;
  }
  async ordinaryExport(deviceId:string,ref:string,id:string,owner:string,signal?:AbortSignal){
    const peer=this.peers.get(deviceId),name=peer&&this.ordinaryNames.get(peer)?.get(ref)?.name;
    if(!name)throw new Error("文件引用无效，请在目标设备重新查找。");
    return this.exportFile(deviceId,{id,owner,name,ref},signal);
  }
  async ordinaryExportPath(deviceId:string,file:OrdinaryExportPath,id:string,owner:string,signal?:AbortSignal){
    const {location,relative}=ordinaryExportPathInput.parse(file);
    // The host may be POSIX while the device sends Windows paths.
    const name=relative.split(/[\\/]/).at(-1);
    if(!name)throw new Error("请选择要发送的文件，不是目录。");
    return this.exportFile(deviceId,{id,owner,name,location,relative},signal);
  }
  async exportFile(deviceId:string, input:{id:string;owner:string;name:string}&({projectId:string;runId:string;relative:string}|{ref:string}|OrdinaryExportPath),signal?:AbortSignal) {
    for(const [key,value] of this.fileUploads) if(!value.started && value.expires<Date.now()) this.fileUploads.delete(key);
    if(this.fileUploads.size>=32) throw new Error("正在传输的文件过多，请稍后重试。");
    const ticket=token();
    const cancel=new AbortController();
    this.fileUploads.set(ticket,{deviceId,id:input.id,owner:input.owner,name:input.name,expires:Date.now()+60_000,cancel,peer:this.peers.get(deviceId)});
    try {
      if("ref" in input)z.object({stored:z.literal(true)}).parse(await this.request(deviceId,"ordinary-file-export",{ref:input.ref,ticket},signal));
      else if("location" in input)z.object({stored:z.literal(true)}).parse(await this.request(deviceId,"ordinary-file-export",{location:input.location,relative:input.relative,ticket},signal));
      else await this.request(deviceId,"export-file",{projectId:input.projectId,runId:input.runId,relative:input.relative,ticket},signal);
      signal?.throwIfAborted();
      const receipt=this.fileStore.get(input.id);
      if(!receipt || receipt.owner!==input.owner || receipt.name!==input.name) throw new Error("未收到主机文件保存回执。");
      return receipt;
    } finally {this.fileUploads.delete(ticket);cancel.abort();}
  }

  private receivingUpdateBundle=false;
  private async handle(req: IncomingMessage, res: ServerResponse) {
    if(this.fileLinks?.serve(req,res))return;
    if (req.url === "/health" && req.method === "GET") return response(res, 200, { result: true });
    if (req.url === "/pair" && req.method === "POST") {
      const input = z.object({ invite: z.string().max(128), label: z.string().min(1).max(128) }).strict().parse(await body(req, 4096));
      const file = path.join(this.root, "mibo-invitation.json");
      if (!existsSync(file)) return response(res, 403, { error: "配对邀请不存在或已使用。" });
      const record = z.object({ hash: z.string(), expiresAt: z.number(), access: z.object({ manage: z.boolean() }).optional() }).parse(JSON.parse(readFileSync(file, "utf8")));
      if (record.access?.manage !== true || record.expiresAt < Date.now() || digest(input.invite) !== record.hash) return response(res, 403, { error: "配对邀请无效或已过期。" });
      unlinkSync(file);
      const platform = miBoDevicePlatform.safeParse(req.headers[platformHeader]).data;
      const pair = this.pair(input.label, platform);
      // Personal clients (including phones) can chat. A mobile/web pairing never needs a workstation key.
      if (!platform) {
        const {deviceCredential: _unused,...personal}=pair;
        return response(res,200,{result:personal});
      }
      return response(res,200,{result:pair});
    }
    const client = this.client(req);
    if(req.url?.startsWith("/file-upload/") && req.method==="PUT") {
      const key=req.url.slice("/file-upload/".length),ticket=this.fileUploads.get(key);
      if(client?.role!=="device" || !ticket || ticket.started || ticket.deviceId!==client.device || ticket.expires<Date.now()) return response(res,403,{error:"文件传输授权已失效。"});
      const size=Number(req.headers["content-length"]);
      if(!Number.isSafeInteger(size) || size<0) return response(res,400,{error:"缺少有效的文件长度。"});
      ticket.started=true;
      const progress=ticket.progress;
      progress?.();
      const controller=new AbortController();
      req.once("aborted",()=>controller.abort());
      const interrupt=()=>{if(!req.complete)req.destroy();};
      ticket.cancel.signal.addEventListener("abort",interrupt,{once:true});
      const authorized=()=>this.client(req)?.device===ticket.deviceId && this.fileUploads.get(key)===ticket && this.peers.get(ticket.deviceId)===ticket.peer;
      async function* bytes(){
        for await(const chunk of req){
          if(!authorized()) throw new Error("文件传输授权已失效。");
          progress?.();
          yield chunk as Buffer;
        }
        if(!authorized()) throw new Error("设备配对已解除。");
      }
      try {
        await this.fileStore.receive(ticket,bytes(),AbortSignal.any([controller.signal,ticket.cancel.signal]),{size});
      } finally {
        ticket.cancel.signal.removeEventListener("abort",interrupt);
      }
      return response(res,200,{result:true});
    }
    if (client?.role !== "desktop") return response(res, 401, { error: "请先配对 MiBo。" });
    if (this.remote && req.url?.startsWith("/remote-access/")) {
      const { profiles, owner } = this.remote;
      if (req.url === "/remote-access/control" && req.method === "POST") {
        if (client.device !== owner || !this.access(owner)?.manage) return response(res,403,{error:"仅本机可管理远程访问。"});
        const input = remoteControl.parse(await body(req, 4096));
        if (this.client(req)?.device !== owner || !this.access(owner)?.manage) return response(res,403,{error:"配对已解除。"});
        profiles.change(input);
        this.emit("mintbot:settings-changed");
        return response(res,200,{result:true});
      }
      if (req.url === "/remote-access/profile" && req.method === "POST" && this.tls) {
        const request = z.strictObject({ instanceId:z.uuid(), deviceId:z.uuid(), ack:z.uuid().optional() }).parse(await body(req, 1024));
        if(request.instanceId!==this.instanceId || request.deviceId!==client.device || this.client(req)?.device!==client.device)
          return response(res,403,{error:"设备配对不匹配。"});
        if(request.ack) {
          const ok = profiles.acknowledge(client.device,request.ack);
          if(ok)this.emit("mintbot:devices-changed");
          return response(res,200,{result:ok});
        }
        return response(res,200,{result:profiles.profile(client.device)});
      }
      return response(res,404,{error:"当前连接不支持远程配置。"});
    }
    if(req.url==="/host-update/restart-guard"&&req.method==="POST"&&process.env.EASYMINT_MIBO_SPLIT_WORKER==="1"){
      if(!this.tls&&["forwarded","x-forwarded-for","x-forwarded-proto"].some(name=>req.headers[name]!==undefined)&&
        !(process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1"&&req.headers["x-forwarded-proto"]==="https"))
        return response(res,403,{error:"需要可信连接"});
      const proof=req.headers["x-easymint-update-device"];
      if(req.headers.origin!==undefined||typeof proof!=="string"||proof.length<24||proof.length>512||
        !this.db.prepare("SELECT 1 FROM clients c JOIN clients d ON d.device=c.device AND d.role='device' AND d.hash=? WHERE c.device=? AND c.role='desktop' AND c.can_manage=1").get(digest(proof),client.device))
        return response(res,403,{error:"此操作需要已配对桌面的管理权限"});
      const {instanceId}=z.object({instanceId:z.uuid()}).strict().parse(await body(req,1024));
      if(instanceId!==this.instanceId)return response(res,409,{error:"MiBo 主机已切换"});
      const {splitGuardManagement}=await import("./mibo-update-control");
      return (await splitGuardManagement({deviceId:client.device,instanceId})).ok?response(res,200,{result:true}):response(res,409,{error:"无法确认更新监控可重启"});
    }
    const bundlePut=req.method==="PUT" && req.url==="/host-update/bundle";
    if (bundlePut || (req.method==="POST" && req.url==="/host-update/status")) {
      if (this.hostUpdate?.protocol!==2) return response(res,404,{error:"此主机尚未安装随包更新协议。"});
      const proof=req.headers["x-easymint-update-device"];
      if (req.headers.origin!==undefined || typeof proof!=="string" || proof.length>512 || proof.length<24)
        return response(res,403,{error:"此操作需要已配对桌面端的设备凭据。"});
      const forwarded=req.headers["x-forwarded-for"]!==undefined||req.headers["x-forwarded-proto"]!==undefined||req.headers.forwarded!==undefined;
      const bound=this.http.address();
      const local=bound&&typeof bound!=="string"&&loopback(bound.address)&&loopback(req.socket.remoteAddress??"");
      const trusted=process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1"&&req.headers["x-forwarded-proto"]==="https";
      if(!this.tls && !(local&&(!forwarded||trusted))) return response(res,403,{error:"主机更新需要加密连接。"});
      const authorized=()=>this.client(req)?.device===client.device && !!this.access(client.device) &&
        !!this.db.prepare("SELECT 1 FROM clients WHERE device=? AND role='device' AND hash=?").get(client.device,digest(proof));
      if(!authorized()) return response(res,403,{error:"桌面端配对已失效或设备凭据不匹配。"});
      if(bundlePut){
        if(req.headers[miBoBundleInstanceHeader]!==this.instanceId)return response(res,409,{error:"MiBo 主机已切换。"});
        const header=req.headers[miBoBundleOfferHeader];
        if(typeof header!=="string" || header.length>1024 || !/^[A-Za-z0-9_-]+$/u.test(header))
          return response(res,400,{error:"缺少 MiBo 随包版本清单。"});
        const bundle=miBoBundledRelease.parse(JSON.parse(Buffer.from(header,"base64url").toString("utf8")));
        assertMiBoBundleUpload(req,bundle);
        if(this.receivingUpdateBundle)return response(res,409,{error:"主机正在接收更新包，请重新检查状态。"});
        this.receivingUpdateBundle=true;
        const send=this.hostUpdate;
        let assigned:string|undefined,lastReport=0;
        try {
          if(send.progress){
            const receiving=await send(client.device,this.instanceId,bundle,undefined,{progress:true,update:{kind:"receive"}});
            if(!receiving.updateId)return response(res,409,{error:"主机正在接收或安装 MiBo 更新，请重新检查状态。"});
            assigned=receiving.updateId;
          }
          const result=await withUploadedMiBoBundle(updateFolder(this.root),req,bundle,assigned,authorized,count=>{
            if(!assigned || Date.now()-lastReport<180)return;
            lastReport=Date.now();
            void send(client.device,this.instanceId,undefined,undefined,{update:{kind:"bytes",updateId:assigned,receivedBytes:count}}).catch(()=>{});
          },id=>send(client.device,this.instanceId,bundle,id));
          return response(res,200,{result});
        }catch(error){
          if(assigned)await send(client.device,this.instanceId,undefined,undefined,
            {update:{kind:"receive-failed",updateId:assigned,reason:error instanceof MiBoBundleReceiveError?error.reason:"storage"}}).catch(()=>{});
          if(!res.destroyed)throw error;
          return;
        }finally{this.receivingUpdateBundle=false;}
      }
      const {instanceId,bundle,progress,components}=miBoHostUpdateQuery.parse(await body(req,2048));
      if(instanceId!==this.instanceId)return response(res,409,{error:"MiBo 主机已切换。"});
      if(!authorized())return response(res,403,{error:"桌面端配对已失效。"});
      const result=await this.hostUpdate(client.device,instanceId,bundle,undefined,{
        ...(progress&&this.hostUpdate.progress?{progress}:{}),...(components&&this.hostUpdate.components?{components}:{})});
      return response(res,200,{result});
    }
    if(req.url?.startsWith("/files/") && req.method==="GET") {
      const id=z.uuid().parse(req.url.slice("/files/".length));
      const file=z.object({path:z.string(),name:z.string(),size:z.number(),sha256:z.string()}).parse(await this.invoke("delivery-download",[id],client.device));
      if(!this.access(client.device)) return response(res,403,{error:"设备配对已解除。"});
      res.writeHead(200,{"content-type":"application/octet-stream","content-length":file.size,"cache-control":"no-store","x-content-sha256":file.sha256});
      await pipeline(createReadStream(file.path),res);
      return;
    }
    if (req.url === "/status" && req.method === "GET") {
      const status = z.record(z.string(), z.unknown()).parse(await this.status(client.device));
      const access = this.access(client.device);
      if (!access) return response(res, 401, { error: "设备配对已解除。" });
      const guard=process.env.EASYMINT_MIBO_SPLIT_WORKER==="1"&&(await import("./mibo-update-control")).splitGuardState();
      const mayRestart=guard&&guard.ok&&!!this.db.prepare("SELECT 1 FROM clients WHERE device=? AND role='desktop' AND can_manage=1").get(client.device);
      return response(res, 200, { result: { ...status, ...(this.remote?{remoteAccess:this.remote.profiles.status(client.device)}:{}), ...(guard?{hostGuardVersion:guard.version}:{}),
        ...(mayRestart?{hostGuardRestartAvailable:1}:{}), ownerId: this.ownerId, access } });
    }
    if (req.url === "/chat" && req.method === "POST") {
      const request = miboRequest.parse(await body(req));
      const access = this.access(client.device);
      if (!access) return response(res, 401, { error: "设备配对已解除。" });
      if(request.method==="pet-throw"){
        const [signal]=z.tuple([throwSignal]).parse(request.args);
        const canSend=()=>!res.destroyed&&!this.closing&&signal.instanceId===this.instanceId&&!!this.access(client.device)?.manage&&
          this.peers.get(client.device)?.socket.readyState===WebSocket.OPEN;
        if(!canSend())return response(res,403,{error:"请从当前主机的管理桌面发起接力。"});
        const result=await this.throwSubscribers.relay(client.device,signal,canSend,async target=>{
          // Pin the eligible phone at click time. Never retarget to a different foreground
          // session during the throw. The cue is timed, never a playback or file receipt.
          await delay(exitAt+120);
          if(!canSend()||!this.access(target))return false;
          // Both peers must still be allowed to see this exact card, not just this filename.
          return await this.invoke("pet-throw-check",[signal,target],client.device)===true&&canSend()&&!!this.access(target);
        });
        return response(res,200,{result});
      }
      // A chat ticket can only play on the authenticated sender's own desktop.
      // A standalone paid touch still requires host management access.
      const desktopOnline=this.peers.get(client.device)?.socket.readyState===WebSocket.OPEN;
      const input=request.args[0];
      // An unavailable animation must not block sending a legitimate text message.
      if(request.method==="send"&&input&&typeof input==="object"&&"petTicket" in input){
        const ticket=input.petTicket;
        if(ticket&&typeof ticket==="object"&&"phone" in ticket){
          if(!this.throwSubscribers.admits(client.device,input))delete input.petTicket;
        }else if(!desktopOnline)delete input.petTicket;
      }
      if(request.method==="pet-packs"&&!access.manage)
        return response(res,403,{error:"请从管理设备操作 MiBo 动作包。"});
      if(request.method==="pet-direct"&&(!access.manage||!desktopOnline))
        return response(res,403,{error:"请从已连接的管理桌面端使用桌宠模型互动。"});
      if((request.method==="voice-mobile"||request.method.startsWith("voice-alpha-"))&&!this.tls){
        const bound=this.http.address();
        const local=bound&&typeof bound!=="string"&&loopback(bound.address)&&loopback(req.socket.remoteAddress??"");
        const trustedProxy=local&&process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1"&&req.headers["x-forwarded-proto"]==="https";
        if(!trustedProxy&&!(local&&request.method!=="voice-mobile"))return response(res,403,{error:"全双工通话需要加密的 MiBo 连接。"});
      }
      const connections = miboConnectionMethods.some(method => method === request.method);
      const displayRequested=request.method==="view" && request.args[1]===true;
      const images = request.method==="image-settings" || request.method==="save-image-settings";
      // Plugin operations can run programs as the host service account. Use
      // the existing local / TLS / explicitly trusted reverse-proxy boundary.
      const packageRpc=request.method==="plugin-runtime";
      if ((packageRpc || images || connections || displayRequested || request.method === "save-host-web-settings" || request.method === "save-providers") && !this.tls) {
        const bound = this.http.address();
        const local = bound && typeof bound !== "string" && loopback(bound.address) && loopback(req.socket.remoteAddress ?? "");
        const forwarded = req.headers["x-forwarded-for"] !== undefined || req.headers["x-forwarded-proto"] !== undefined || req.headers.forwarded !== undefined;
        const trustedProxy = process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY === "1" && req.headers["x-forwarded-proto"] === "https";
        if (!local || (forwarded && !trustedProxy)) {
          if(packageRpc)return response(res,403,{error:"使用主机插件需要加密连接。"});
          if(displayRequested) request.args[1]=false; // Still serve the ordinary chat.
          else return response(res, 403, { error: connections ? "管理机器人需要加密的 MiBo 连接。" : "保存主机 API Key 需要加密的 MiBo 连接。" });
        }
      }
      const managesHost = request.method === "plugins" || request.method === "set-extension" || images || connections || ["persona-settings", "save-persona-settings", "reset-personalization", "preview-persona", "configure", "save-profile", "save-providers", "copy-provider", "follow-ups", "follow-up-settings", "voice-mobile", "host-web-settings", "save-host-web-settings"].includes(request.method);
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
      return response(res, 200, { result: { instanceId: this.instanceId, ...saveInvitation(this.root) } });
    }
    if (req.url === "/revoke" && req.method === "POST") {
      const { deviceId } = z.object({ deviceId: z.uuid() }).strict().parse(await body(req));
      const access = this.access(client.device);
      if (!access || (!access.manage && deviceId !== client.device)) return response(res, 403, { error: "请从管理设备解除其他设备的配对。" });
      this.db.prepare("DELETE FROM clients WHERE device=?").run(deviceId);
      this.peers.get(deviceId)?.socket.close();
      this.emit("mintbot:devices-changed");
      for (const [socket, owner] of this.subscribers) if (owner === deviceId) socket.close();
      for (const [socket, owner] of this.notificationSockets) if (owner === deviceId) socket.terminate();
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

  /**
   * 设备是否连着主机。
   *
   * `peers` 只记 **device 角色**的连接（`/device`）；desktop 角色的客户端（手机 App、EM 的 MiBo 窗口）
   * 走的是 `/events` 订阅，不在这里。只看 `peers` 会让手机永远显示离线——这正是「MiBo 说无法获取手机在线情况」的来源。
   */
  private isOnline(id: string): boolean {
    // peers 里的连接可能半开/正在关闭：只有 OPEN 才算在线，否则 /devices 说在线、request() 却报离线
    if (this.peers.get(id)?.socket.readyState === WebSocket.OPEN) return true;
    for (const [socket, device] of this.subscribers) if (device === id && socket.readyState === WebSocket.OPEN) return true;
    return false;
  }

  private deviceInfo(row: DeviceRow): MiBoDeviceInfo {
    const { id, label, platform } = row;
    const peer=this.peers.get(id);
    const executionOnline=peer?.socket.readyState===WebSocket.OPEN;
    return { id, label, access: pairedClientAccess(), online: this.isOnline(id), executionOnline,
      ...(executionOnline && peer.writeDocuments!==undefined ? {writeDocuments:peer.writeDocuments} : {}),
      ...(platform ? { platform } : {}) };
  }

  access(deviceId: string): MiBoDeviceAccess | undefined {
    const row = this.db.prepare("SELECT 1 FROM clients WHERE role='desktop' AND device=?").get(deviceId);
    return row ? pairedClientAccess() : undefined;
  }

  devices(): MiBoDeviceInfo[] {
    const rows = this.db.prepare("SELECT device AS id,label,platform FROM clients WHERE role='desktop' ORDER BY label,device").all() as DeviceRow[];
    return rows.map(row => this.deviceInfo(row));
  }

  device(id: string): MiBoDeviceInfo | undefined {
    const row = this.db.prepare("SELECT device AS id,label,platform FROM clients WHERE role='desktop' AND device=?").get(id) as DeviceRow | undefined;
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

  private attachPeer(id: string, socket: WebSocket, projectApproval: boolean, writeDocuments: boolean | undefined, deviceStatus: boolean, commands: boolean) {
    this.peers.get(id)?.socket.close();
    const peer:Peer = { id, socket, projectApproval, writeDocuments, deviceStatus, commands };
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
        } else {
          const grants=projectGrantsChanged.safeParse(payload);
          if (grants.success) {
            if (peer.writeDocuments !== undefined && grants.data.writeDocuments !== undefined) peer.writeDocuments=grants.data.writeDocuments;
            this.emit("mintbot:devices-changed");
            return;
          }
          const event = deviceEvent.parse(payload);
          this.receiveTask(id, event.task);
        }
      } catch { socket.close(1003, "invalid device event"); }
    });
    this.connected?.(id);
  }

  async performDesktopPet(deviceId:string,payload:{ticket:PetTicket;performance:PetPerformance},signal?:AbortSignal){
    if(this.closing||payload.ticket.phone||!this.access(deviceId))return false;
    return this.request(deviceId,"perform-pet",payload,signal);
  }

  performMobilePet(deviceId:string,payload:{ticket:PetTicket;performance:PetPerformance},signal?:AbortSignal){
    return this.throwSubscribers.perform(deviceId,payload.ticket,payload.performance,()=>!this.closing&&!!this.access(deviceId),signal);
  }

  async deviceCommand(deviceId: string, payload: unknown, signal?: AbortSignal) {
    const input = deviceCommandRequest.parse(payload);
    const peer = this.peers.get(deviceId);
    if (!this.access(deviceId)) throw new Error("设备配对已解除。");
    const result = await this.request(deviceId, "device-command", input, signal);
    signal?.throwIfAborted();
    if (!this.access(deviceId) || this.peers.get(deviceId) !== peer || peer?.socket.readyState !== WebSocket.OPEN)
      throw new Error("设备连接已变化。");
    return deviceCommandResult.parse(result);
  }

  async deviceStatus(deviceId: string, payload: unknown, signal?: AbortSignal) {
    const input = miBoDeviceStatusInput.parse(payload);
    const peer = this.peers.get(deviceId);
    if (!this.access(deviceId)) throw new Error("设备配对已解除。");
    const result = await this.request(deviceId, "device-status", input, signal);
    signal?.throwIfAborted();
    if (!this.access(deviceId) || this.peers.get(deviceId) !== peer || peer?.socket.readyState !== WebSocket.OPEN)
      throw new Error("设备连接已变化。");
    return miBoDeviceStatus.parse(result);
  }

  request(deviceId: string, action: MiBoDeviceAction, payload: unknown, signal?: AbortSignal) {
    const peer = this.peers.get(deviceId);
    if (!peer || peer.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("目标设备离线。"));
    if (action === "device-command" && !peer.commands)
      return Promise.reject(new Error("目标设备尚不支持命令执行，请更新 EasyMint。"));
    if (action === "device-status" && !peer.deviceStatus)
      return Promise.reject(new Error("目标设备的 EasyMint 尚不支持读取设备状态，请更新该设备。"));
    if (action==="ordinary-file-write" && !peer.writeDocuments) return Promise.reject(new Error(
      peer.writeDocuments===undefined ? "目标电脑的 EasyMint 不支持保存文档，请更新。" : "请在目标电脑上开启「操作电脑」。"));
    const approval = action === "request-project-access";
    if (approval && !peer.projectApproval) return Promise.reject(new Error("目标设备的 EM 尚不支持弹出项目授权申请，请更新该设备或用它的 Mint 办理。"));
    signal?.throwIfAborted();
    const id = randomUUID();
    const command = action === "device-command" ? deviceCommandRequest.parse(payload) : undefined;
    const transfer = action === "export-file" || action === "ordinary-file-export";
    const timeoutMs = command && "timeoutMs" in command ? command.timeoutMs + 7000 : approval ? projectApprovalTimeout : transfer ? 60_000 : 15_000;
    const expiresAt = Date.now() + timeoutMs;
    return new Promise<unknown>((resolve, reject) => {
      const cancelApproval = () => {
        if ((approval || transfer || action === "device-command") && peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify({ cancel: id }), () => {});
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
      // Expiry limits when the ticket can start. Once claimed, use inactivity
      // rather than elapsed time while waiting for the device's final receipt.
      if (transfer) {
        const ticket = this.fileUploads.get((payload as {ticket:string}).ticket);
        if (ticket?.peer === peer) ticket.progress = () => timeout.refresh();
      }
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

  private publish(channel: EventName, value?: unknown, retry=0) {
    let id:number;
    try {
      const saved = this.db.prepare("INSERT INTO events(channel,value) VALUES (?,?)").run(channel, value === undefined ? null : JSON.stringify(value));
      id = Number(saved.lastInsertRowid);
    } catch(error) {
      if((error as {errcode?:number}).errcode!==5)throw error;
      if(channel==="mintbot:changed" && retry<4){
        // Coalesced invalidations are safe to retry after the writer releases its lock.
        this.nextEvent ??= setTimeout(()=>{
          this.nextEvent=undefined;
          if(!this.closing)this.publish(channel,undefined,retry+1);
        },100 * 2**retry);
        return;
      }
      // No durable cursor was allocated. Reconnect subscribers for a fresh
      // snapshot instead of sending a fictitious event ID.
      for(const socket of this.subscribers.keys())socket.close(1013,"Refresh snapshot");
      return;
    }
    if (id % 64 === 0) {
      try {this.db.prepare("DELETE FROM events WHERE id <= ?").run(id - 512);}
      catch(error){if((error as {errcode?:number}).errcode!==5)throw error;}
    }
    const event = JSON.stringify({ id, channel, value });
    for (const socket of this.subscribers.keys()) {
      if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 2 * 1024 * 1024) socket.send(event);
      else socket.close();
    }
  }

  /** Live owner hint; the management-only traffic store handles history and offline recovery. */
  notifyGroupTraffic(group: MiBoGroupTraffic) {
    if (this.closing || !this.groupTrafficSockets.size) return;
    const packet=groupTrafficAlertFrame.safeParse({kind:"group-traffic-alert",group});
    if (!packet.success) return;
    const frame=JSON.stringify(packet.data);
    for (const ws of this.groupTrafficSockets) {
      const deviceId=this.subscribers.get(ws);
      if (deviceId && this.access(deviceId)?.manage && ws.readyState===WebSocket.OPEN && ws.bufferedAmount<64*1024)
        ws.send(frame,()=>{});
    }
  }

  /** Ephemeral wake-up only. The normal authenticated chat API is the source of message content. */
  notifyMessage(publication: string) {
    if (this.closing || !this.notificationSockets.size) return;
    const frame = JSON.stringify({ kind: "message", id: digest(publication), instanceId: this.instanceId });
    for (const ws of this.notificationSockets.keys()) {
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 64 * 1024) ws.send(frame);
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
  projectApproval = false, writeDocuments?: () => boolean, deviceStatus = false, commands = false) {
  let socket: WebSocket | undefined, closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let supportsDocumentGrant=false;
  function currentGrant() {
    try { return writeDocuments?.(); }
    catch { return false; }
  }
  function grantsChanged() {
    if (socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify({projectGrantsChanged:true,
      ...(supportsDocumentGrant ? {writeDocuments:currentGrant()} : {})}));
  }
  function connect() {
    supportsDocumentGrant=false;
    const initial=currentGrant();
    const peer = socket = miboSocket(connection, "/device", "device", projectApproval,initial,false,deviceStatus,commands);
    peer.on("upgrade",response=>{supportsDocumentGrant=response.headers[documentHeader]==="1";});
    peer.on("open",()=>{if (supportsDocumentGrant && initial!==currentGrant()) grantsChanged();});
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
        const transfer = request.action === "export-file" || request.action === "ordinary-file-export";
        const approval = transfer || request.action === "request-project-access" || request.action === "device-command" ? new AbortController() : undefined;
        if (approval) approvals.set(request.id, approval);
        try {
          const remaining = request.expiresAt - Date.now();
          if (remaining <= 0) throw new Error("设备指令已过期。");
          const signal = transfer ? approval?.signal : approval && AbortSignal.any([approval.signal, AbortSignal.timeout(Math.min(request.action === "device-command" ? 307000 : projectApprovalTimeout, remaining))]);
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
    projectGrantsChanged: grantsChanged,
    documentGrantsChanged: () => { if (supportsDocumentGrant) grantsChanged(); },
    close: () => { closed = true; clearTimeout(retry); socket?.close(); },
  };
}

export function watchMiBoEvents(connection: MiBoConnection, onEvent: (channel: EventName, value?: unknown) => void, onState: (open: boolean) => void,
  onGroupTrafficAlert?: (group: MiBoGroupTraffic) => void, cursor = { after: 0 }) {
  let socket: WebSocket | undefined, closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function connect() {
    const stream = socket = miboSocket(connection, "/events?after=" + cursor.after, "desktop",false,undefined,!!onGroupTrafficAlert);
    stream.on("open", () => { if (!closed) onState(true); });
    stream.on("message", data => {
      try {
        const raw=JSON.parse(data.toString());
        const alert=groupTrafficAlertFrame.safeParse(raw);
        if (alert.success) { if (!closed) onGroupTrafficAlert?.(alert.data.group); return; }
        const event = eventMessage.parse(raw);
        if (!closed && stream === socket && event.id > cursor.after) { cursor.after = event.id; onEvent(event.channel, event.value); }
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
