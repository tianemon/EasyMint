import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { miboConnectionLimits as limits, miboGroupTools, validMiBoSenderId, type MiBoGroupDefaults, type MiBoGroupChatSettings } from "../../../shared/mibo-connections";
import { petPersonas } from "../../../shared/mibo-pet";
import { atomicWrite } from "../native-config-storage";
import type { ChannelTransport } from "./types";

export const binding = { instanceId: z.uuid(), revision: z.number().int().nonnegative() };
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/u);
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u);
const values = z.record(key, z.string().trim().max(limits.value).regex(/^[^\p{Cc}]*$/u));
const allowedSenders = z.array(z.string().trim().refine(validMiBoSenderId)).max(limits.senders);
export const groupId = z.string().min(1).max(512).regex(/^[^\s\p{Cc}\p{Cf}]+$/u);
const policy = z.object({
  tools: z.array(z.enum(miboGroupTools)).max(miboGroupTools.length).refine(ids => new Set(ids).size === ids.length).optional(),
  duties: z.string().trim().max(limits.duties).regex(/^(?:[^\p{Cc}]|[\t\n\r])*$/u),
  style: z.enum(petPersonas).optional(),
  mode: z.enum(["short","long"]),
  ttlMinutes: z.number().int().min(0).max(10080),
  maxRounds: z.number().int().min(0).max(200),
  maxChars: z.union([z.literal(0), z.number().int().min(1000).max(64000)]),
}).strict();
const groupForwarding = z.object({
  enabled: z.boolean(),
  rules: z.array(policy.shape.duties.max(limits.forwardingRule)).max(limits.forwardingRules).transform(rows => rows.filter(Boolean)),
}).strict().optional();
const groupChat = z.object({
  groups: z.array(policy.partial().extend({
    groupId, duties: policy.shape.duties,
    receiveMode: z.enum(["mentions","all"]).optional(), replyMode: z.enum(["mentions","model"]).optional(),
  }).strict())
    .max(limits.groups).refine(groups => new Set(groups.map(g => g.groupId)).size === groups.length),
}).strict();
export function groupPolicy(defaults: MiBoGroupDefaults, group?: MiBoGroupChatSettings): MiBoGroupDefaults {
  const value = {
    // No external search for an upgraded bot until the owner saves a policy that allows it.
    tools: [...(group?.tools ?? defaults.tools ?? ["feedback", "references"] as const)],
    duties: group?.duties || defaults.duties, style: group?.style ?? defaults.style,
    mode: group?.mode ?? defaults.mode, ttlMinutes: group?.ttlMinutes ?? defaults.ttlMinutes,
    maxRounds: group?.maxRounds ?? defaults.maxRounds, maxChars: group?.maxChars ?? defaults.maxChars,
  };
  return value;
}
export const initialGroupDefaults: MiBoGroupDefaults & {revision: number} = {
  revision: 0, duties: "", mode: "short", ttlMinutes: 30, maxRounds: 20, maxChars: 16000,
};
const storedDefaults = policy.extend({ revision: binding.revision }).strict();
export const defaultsChange = z.object({ ...binding, id: z.literal("group-defaults"), groupDefaults: policy }).strict();
const currentChannelChange = z.object({
  groupForwarding, groupChat: groupChat.extend({ toolsEdited: z.literal(true).optional() }).optional(),
  autoWake: z.boolean().optional(), ownerSenderId: z.union([z.literal(""), z.string().refine(validMiBoSenderId)]).optional(),
  ...binding, id, enabled: z.boolean(), allowedSenders, values, clearSecrets: z.array(key).max(24).optional(),
}).strict();
// Older clients sent this setting with otherwise valid edits. Ignore only that retired field.
const retiredAddress = { ownerAddress: z.unknown().optional() };
export const channelChange = currentChannelChange.extend(retiredAddress)
  .transform(({ ownerAddress: _retired, ...current }) => current);
const saved = z.object({
  groupForwarding, groupChat: groupChat.optional(),
  autoWake: z.boolean().optional(), ownerSenderId: z.string().refine(validMiBoSenderId).optional(),
  account: z.uuid().optional(),
  pairingSenderId: z.string().refine(validMiBoSenderId).optional(),
  version: z.literal(1), revision: binding.revision, enabled: z.boolean(), credentials: values, allowedSenders,
  cursor: z.string().max(32768).optional(), seen: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(256),
}).strict();
const readable = saved.extend(retiredAddress).transform(({ ownerAddress: _retired, ...current }) => current);
export type ChannelConfig = z.infer<typeof saved>;

export function emptyChannel(): ChannelConfig {
  return { version: 1, revision: 0, enabled: false, credentials: {}, allowedSenders: [], seen: [] };
}

function validateFields(transport: ChannelTransport, cfg: ChannelConfig) {
  if ((cfg.groupChat || cfg.groupForwarding) && !transport.supportsGroups) throw new Error("此连接不支持群聊设置");
  if (!transport.supportsOrdinaryGroups && cfg.groupChat?.groups.some(group => group.receiveMode === "all" || group.replyMode === "model"))
    throw new Error("该平台不支持配置普通群消息收发");
  if (cfg.ownerSenderId && !cfg.allowedSenders.includes(cfg.ownerSenderId)) throw new Error("本人账号不在允许名单中");
  if (Object.keys(cfg.credentials).some(k => !transport.fields.some(f => f.key === k))) {
    throw new Error("连接配置包含未知字段");
  }
  if (cfg.enabled && transport.fields.some(f => f.required && !cfg.credentials[f.key])) {
    throw new Error("启用前请填写必需的机器人凭据");
  }
}

export function updateConfig(transport: ChannelTransport, before: ChannelConfig, change: z.infer<typeof channelChange>,
  discoveredGroups: readonly string[] = []): ChannelConfig {
  if (change.groupChat) {
    if (!transport.supportsGroups) throw new Error("此连接不支持群聊设置");
    const known = new Set([...discoveredGroups, ...(before.groupChat?.groups ?? []).map(group => group.groupId)]);
    if (change.groupChat.groups.some(group => !known.has(group.groupId))) throw new Error("请先让当前机器人收到该群消息，然后刷新连接设置");
  }
  const credentials = { ...before.credentials };
  const clearing = new Set(change.clearSecrets);
  for (const name of clearing) {
    if (!transport.fields.some(f => f.key === name && f.secret) || change.values[name]) throw new Error("清除凭据的请求无效");
    delete credentials[name];
  }
  for (const [k, value] of Object.entries(change.values)) {
    const field = transport.fields.find(f => f.key === k);
    if (!field) throw new Error("连接配置包含未知字段");
    if (value) credentials[k] = value;
    else if (!field.secret) delete credentials[k];
  }
  const changed = transport.fields.some(f => credentials[f.key] !== before.credentials[f.key]);
  // 机器人的用户 ID 可能只在当前应用内有效。换应用或清空密钥时不得继承旧名单。
  const newApp = transport.fields.some(f => !f.secret && before.credentials[f.key] !== credentials[f.key]);
  if (newApp && transport.fields.some(f => f.secret && before.credentials[f.key] && credentials[f.key] && !change.values[f.key])) {
    throw new Error("更换机器人时请同时更新或清除原密钥");
  }
  const replaced = Object.keys(before.credentials).length > 0 && (clearing.size > 0 || newApp || (transport.id === "weixin" && changed));
  if (replaced && before.allowedSenders.length && change.allowedSenders.length) {
    throw new Error("更换机器人时请先清空允许的发信人，再为新账号重新授权");
  }
  const ownerSenderId = change.ownerSenderId ?? (before.ownerSenderId && change.allowedSenders.includes(before.ownerSenderId)
    ? before.ownerSenderId : undefined);
  if (replaced && ownerSenderId) throw new Error("更换机器人后请重新绑定本人账号");
  let profiles = before.groupChat;
  if (change.groupChat) {
    const groups = change.groupChat.groups.map(group => ({ ...group }));
    for (const group of groups) {
      const prev = before.groupChat?.groups.find(item => item.groupId === group.groupId);
      group.receiveMode ??= prev?.receiveMode;
      group.replyMode ??= prev?.replyMode;
    }
    // An older editor can drop tool-only profiles on save. Never silently re-enable disabled tools.
    if (!change.groupChat.toolsEdited) {
      for (const { groupId, tools } of before.groupChat?.groups ?? []) {
        if (!tools) continue;
        const group = groups.find(g => g.groupId === groupId);
        if (group) group.tools ??= tools;
        else groups.push({ groupId, duties: "", tools });
      }
    }
    if (groups.length > limits.groups) throw new Error("群设置数量过多，请更新客户端后再修改");
    profiles = { groups };
  }
  const next: ChannelConfig = { ...before, credentials, revision: before.revision + 1, enabled: change.enabled,
    account: replaced || !before.account ? randomUUID() : before.account, autoWake: change.autoWake ?? before.autoWake,
    groupForwarding: replaced ? undefined : change.groupForwarding ?? before.groupForwarding,
    groupChat: replaced ? undefined : profiles,
    ownerSenderId: ownerSenderId || undefined,
    pairingSenderId: replaced || ownerSenderId ? undefined : before.pairingSenderId,
    allowedSenders: [...new Set(change.allowedSenders)], cursor: changed ? undefined : before.cursor,
    seen: replaced ? [] : before.seen };
  validateFields(transport, next);
  return next;
}

/** 独立 Node 主机没有 Electron Keychain。文件只限服务账户，防止配置单独泄露或被跨主机替换。
 * 同一账户读到密钥和密文即可还原，不能抵御主机账户失陷。密钥及密文均不进入聊天、迁移包或项目目录。 */
export class ChannelStore {
  private readonly dir: string;
  private readonly keyPath: string;
  constructor(root: string, private readonly instanceId: string) {
    this.dir = join(root, ".mibo-connections");
    this.keyPath = join(this.dir, "local.key");
  }

  private privateFile(file: string): Buffer | undefined {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024 || (process.platform !== "win32" && (stat.mode & 0o077))) {
        throw new Error("不安全的连接配置文件");
      }
      return readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }

  private ensureDir() {
    mkdirSync(this.dir, { mode: 0o700, recursive: true });
    const stat = lstatSync(this.dir);
    if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077))) throw new Error("不安全的连接配置目录");
  }

  private getKey(create: boolean) {
    const existing = this.privateFile(this.keyPath);
    if (existing?.length === 32) return existing;
    if (!create || existing || readdirSync(this.dir).some(file => file.endsWith(".enc"))) throw new Error("无法读取连接密钥");
    const next = randomBytes(32);
    writeFileSync(this.keyPath, next, { flag: "wx", mode: 0o600, flush: true });
    return next;
  }

  historyPath(create: boolean) {
    return this.databasePath(create, "history.sqlite");
  }

  resourcesPath(create: boolean, kind: "feedback" | "references") {
    return this.databasePath(create, kind === "feedback" ? "group-feedback.sqlite" : "group-references.sqlite");
  }

  private databasePath(create: boolean, name: string) {
    if (!create && !existsSync(this.dir)) return;
    this.ensureDir();
    const file = join(this.dir, name);
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077))) {
        throw new Error("不安全的连接记录文件");
      }
    } else if (create) writeFileSync(file, "", { mode: 0o600, flag: "wx" });
    else return;
    return file;
  }

  // Reply tokens are capabilities. Only persist them sealed while the incoming row is pending.
  sealRoute(id: string, route: string) {
    const iv = randomBytes(12);
    const box = createCipheriv("aes-256-gcm", this.getKey(false), iv);
    box.setAAD(Buffer.from(this.instanceId + ":reply:" + id));
    const payload = Buffer.concat([box.update(route), box.final()]);
    return Buffer.concat([iv, box.getAuthTag(), payload]).toString("base64");
  }

  openRoute(id: string, route: string) {
    const bytes = Buffer.from(route, "base64");
    const box = createDecipheriv("aes-256-gcm", this.getKey(false), bytes.subarray(0,12));
    box.setAAD(Buffer.from(this.instanceId + ":reply:" + id));
    box.setAuthTag(bytes.subarray(12,28));
    return Buffer.concat([box.update(bytes.subarray(28)), box.final()]).toString("utf8");
  }

  private decrypt(channel: string): unknown {
    if (!existsSync(this.dir)) return;
    this.ensureDir();
    const file = this.privateFile(join(this.dir, id.parse(channel) + ".enc"));
    if (!file) return;
    const bytes = Buffer.from(file.toString("ascii"), "base64");
    const box = createDecipheriv("aes-256-gcm", this.getKey(false), bytes.subarray(0, 12));
    box.setAAD(Buffer.from(this.instanceId + ":" + channel));
    box.setAuthTag(bytes.subarray(12, 28));
    const clear = Buffer.concat([box.update(bytes.subarray(28)), box.final()]);
    return JSON.parse(clear.toString("utf8"));
  }

  readDisplay() {
    const data=this.decrypt("chat-display");
    return data===undefined ? {enabled:false,revision:0} : z.object({enabled:z.boolean(),revision:binding.revision}).parse(data);
  }
  writeDisplay(value:{enabled:boolean;revision:number}) { this.encrypt("chat-display",value); }

  readDefaults() {
    const data = this.decrypt("group-defaults");
    if (data !== undefined) return storedDefaults.parse(data);
    const existing = existsSync(this.dir) && readdirSync(this.dir).some(name => name !== "chat-display.enc" && name.endsWith(".enc"));
    return existing ? { ...initialGroupDefaults } : { ...initialGroupDefaults, tools: [...miboGroupTools] };
  }

  writeDefaults(value: MiBoGroupDefaults & { revision: number }) {
    this.encrypt("group-defaults", storedDefaults.parse(value));
  }

  read(transport: ChannelTransport): ChannelConfig {
    const data = this.decrypt(transport.id);
    if (data === undefined) return emptyChannel();
    const cfg = readable.parse(data);
    validateFields(transport, cfg);
    return cfg;
  }

  write(channel: string, config: ChannelConfig) {
    this.encrypt(channel, saved.parse(config));
  }

  private encrypt(channel: string, config: unknown) {
    this.ensureDir();
    const target = join(this.dir, id.parse(channel) + ".enc");
    const iv = randomBytes(12);
    const box = createCipheriv("aes-256-gcm", this.getKey(true), iv);
    box.setAAD(Buffer.from(this.instanceId + ":" + channel));
    const payload = Buffer.concat([box.update(JSON.stringify(config), "utf8"), box.final()]);
    atomicWrite(target, Buffer.concat([iv, box.getAuthTag(), payload]).toString("base64"));
  }
}
