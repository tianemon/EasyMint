import { createHash, randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ImageContent } from "@earendil-works/pi-ai";
import { miboConnectionLimits, validMiBoSenderId, type MiBoChannelView, type MiBoGroupDefaults, type MiBoGroupTraffic } from "../../../shared/mibo-connections";
import { cancellable } from "../form-assist-service";
import { GroupContextBudgetError, type BotAnswer, type BotTurn } from "./answer";
import type { ChannelHistory, InboxRow } from "./history";
import { groupFeedbackIds } from "./group-feedback";
import { groupReferenceIds } from "./group-references";
import { groupTools, type GroupForward } from "./group-tools";
import { loadChannelImages, unreadableChannelImage, unprocessedChannelImage } from "./images";
import { groupId as groupIdSchema, groupPolicy, initialGroupDefaults, type ChannelConfig, type ChannelStore } from "./storage";
import { channelFileName, type ChannelAttachment, channelImageLimit, ChannelSupersededError, type ChannelMessage, type ChannelTransport, type GroupNameLookup, type RestoreChannelReply } from "./types";

export interface ChannelJob {
  notice: InboxRow;
  /** Private per-channel setting for this verified DM only. Never part of a history row. */
  images?: ImageContent[];
  signal: AbortSignal;
  history(query: string, limit: number): unknown;
  fileReplies?:boolean;
  reply(text: string, signal: AbortSignal, file?:ChannelAttachment): Promise<void>;
  saveLocalOutput(text: string): void;
  finish(noted: boolean): void;
}

type Activity = Pick<MiBoChannelView, "status" | "error" | "lastSenderId" | "lastSenderDirect" | "lastReceivedAt" | "lastReplyAt">;
export type BindGroupForward = () => ((eventId: string, text: string) => void) | undefined;
const fingerprint = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const connectionError = "连接中断，正在重试。请检查网络、机器人凭据和平台权限";
const qqPairingLifetime = 60_000;
const qqPairingAttemptLimit = 5;
const writeError = "主机无法保存接收记录，请检查数据目录权限和磁盘空间";
function replyFailure(error:unknown, active:AbortSignal):string {
  if(active.aborted && (active.reason as Error|undefined)?.name==="TimeoutError")
    return "发送等待超时，已保留原回复";
  if(active.aborted)return "发送已中断，已保留原回复";
  switch(error instanceof Error?error.message:""){
    case "CHANNEL_TIMEOUT": return "平台回执超时，已保留原回复";
    case "CHANNEL_UNAVAILABLE": return "平台连接不可用，已保留原回复";
    case "WEIXIN_REPLY_BUSY": return "微信发送队列正忙，已保留原回复";
    case "WEIXIN_REPLY_UNCONFIRMED": return "微信未确认全部文字送达，已保留原回复";
    case "CHANNEL_FILE_FAILED":return "平台未接受文件上传，请核对文件类型、大小和机器人权限。";
    case "QQ_REPLY_TOO_LONG": return "QQ 拒绝接收超过长度限制的回复，已保留完整原文";
    case "QQ_SEND_FAILED": return "QQ 未确认回复送达，已保留原回复";
    default: return "平台未确认送达，已保留原回复";
  }
}

/** 一份配置对应一个生命周期；保存、停用、移除权限或关闭主机都会销毁该代的队列和短期上下文。 */
export class ChannelRuntime {
  private readonly routes = new Map<string, ChannelMessage["reply"]>();
  private groupNameLookup?: GroupNameLookup;
  private groupNameRequests = 0;
  private readonly groupNameCache = new Map<string, { name?: string; expires: number; pending?: true }>();
  private restore?: RestoreChannelReply;
  private ownerSend?: (sender:string,text:string,signal:AbortSignal,file?:ChannelAttachment)=>Promise<void>;

  ownerDelivery(){
    const {enabled,ownerSenderId,account}=this.config;
    const send=this.ownerSend;
    if(!send||!enabled||!ownerSenderId||!account||this.activity.status!=="connected"||this.stop.signal.aborted)return;
    return (op:string,text:string,signal:AbortSignal,file?:ChannelAttachment)=>{
      if(send!==this.ownerSend||this.stop.signal.aborted||this.activity.status!=="connected"||
        !this.config.enabled||this.config.ownerSenderId!==ownerSenderId||this.config.account!==account)
        throw Error("原平台绑定或连接已变更，未发送。");
      if(!op|| (file ? !!text || !file.bytes.length : !text.trim()))throw Error("投递需要有效操作号及一份文字或附件。");
      if(file)channelFileName(file.name);
      const active=AbortSignal.any([signal,this.stop.signal]);
      active.throwIfAborted();
      const digest=fingerprint(this.transport.id,account,ownerSenderId,text,file?.name??"",file?createHash("sha256").update(file.bytes).digest("hex"):"");
      return this.history.deliverOwner(op,digest,()=>send(ownerSenderId,text,active,file));
    }
  }
  private current = new AbortController();
  private readonly stop = new AbortController();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly media = new Set<Promise<void>>();
  private readonly mediaSlots = new Array<Promise<void>|undefined>(8);
  private nextMediaSlot=0;
  private readonly groupControllers = new Map<string, AbortController>();

  private readonly observed = new Set<string>();
  private rate: Array<{ sender: string; at: number }> = [];
  private pending = 0;
  private qqCode?: { code: string; expiresAt: number; failed: number };
  private usedQqCode?: { code: string; expiresAt: number };
  private task?: Promise<void>;
  // Only explicit settings persist. Discovery does not write unapproved senders or content.
  readonly knownGroupIds: string[] = [];
  readonly activity: Activity;
  constructor(private readonly transport: ChannelTransport, private readonly config: ChannelConfig,
    private readonly store: ChannelStore, private readonly answer: BotAnswer,
    private readonly history: ChannelHistory, private readonly changed: () => void, private readonly wake: () => void,
    private readonly defaults: () => MiBoGroupDefaults = () => initialGroupDefaults,
    private readonly onTrafficAlert?: (group: MiBoGroupTraffic) => void,
    private readonly bindGroupForward?: BindGroupForward,
    private readonly bindQqOwner?: (runtime: ChannelRuntime, sender: string, fingerprint: string) => void,
    private readonly chatGeneration?:()=>string|undefined) {
    this.activity = { status: config.enabled ? "connecting" : "disabled" };
  }

  pairingSender() {
    if (this.config.ownerSenderId) return;
    return this.config.pairingSenderId;
  }

  private canPairQq() {
    return this.transport.id === "qq" && this.config.enabled && this.activity.status === "connected" &&
      !this.config.ownerSenderId && !this.stop.signal.aborted && !!this.bindQqOwner;
  }

  qqPairing(): MiBoChannelView["qqPairing"] {
    if (!this.canPairQq()) return;
    const now = Date.now();
    if (!this.qqCode || this.qqCode.expiresAt <= now) {
      const previous = this.qqCode?.code;
      let code: string;
      do { code = randomInt(0, 1_000_000).toString().padStart(6, "0"); } while (code === previous);
      this.qqCode = { code, expiresAt: now + qqPairingLifetime, failed: 0 };
    }
    if (this.qqCode.failed >= qqPairingAttemptLimit) return;
    return { code: this.qqCode.code, expiresAt: this.qqCode.expiresAt };
  }

  private consumeQqPairing(message: ChannelMessage, text: string, eventId: string, now: number) {
    if (!/^[0-9]{6}$/u.test(text) || this.transport.id !== "qq") return false;
    if (this.usedQqCode?.code === text && this.usedQqCode.expiresAt > now) return true;
    const challenge = this.qqCode;
    if (!this.canPairQq()) return false;
    // QQ private routes are namespaced; the binding stores the raw sender ID.
    // Group codes never become chat prompts or pairing attempts.
    if (message.direct !== true || message.groupId || message.peerId !== "users:" + message.senderId ||
        message.images?.length||message.files?.length) return challenge?.code === text;
    // Unbound direct verification input never reaches history, tools, or the model.
    if (!challenge || now >= challenge.expiresAt || challenge.failed >= qqPairingAttemptLimit) return true;
    if (challenge.code !== text) {
      // Provider retransmissions don't spend another guess.
      if (!this.observed.has(eventId)) {
        this.observed.add(eventId);
        if (this.observed.size > 512) this.observed.delete(this.observed.values().next().value!);
        if (++challenge.failed === qqPairingAttemptLimit) this.changed();
      }
      return true;
    }
    this.bindQqOwner!(this, message.senderId, eventId);
    this.usedQqCode = challenge;
    this.qqCode = undefined;
    return true;
  }

  recentFingerprints() {
    // Permission changes do not authorize the discovery message that prompted them.
    return [...new Set([...this.config.seen, ...[...this.observed].slice(-32)])].slice(-256);
  }

  private ref(groupId: string) {
    return { groupId, channel: this.transport.id, account: this.config.account ?? "legacy" };
  }

  private profile(groupId: string) {
    return this.config.groupChat?.groups.find(group => group.groupId === groupId);
  }

  private receivesOrdinary(groupId: string) {
    return this.transport.supportsOrdinaryGroups && this.profile(groupId)?.receiveMode === "all";
  }

  private policy(groupId: string) {
    return groupPolicy(this.defaults(), this.profile(groupId));
  }

  availableGroups() {
    const known = new Set(this.knownGroupIds);
    for (const group of this.config.groupChat?.groups ?? []) known.add(group.groupId);
    const account = this.config.account ?? "legacy";
    for (const group of this.history.groups(this.transport.id, account)) known.add(group.groupId);
    for (const id of groupFeedbackIds(this.store, this.transport.id, account)) known.add(id);
    for (const id of groupReferenceIds(this.store, this.transport.id, account)) known.add(id);
    return [...known];
  }

  /** An edit to the same linked bot should not drop names already displayed. */
  inheritGroupNames(previous: ChannelRuntime) {
    if (previous.transport.id !== this.transport.id || previous.config.account !== this.config.account) return;
    for (const [id, entry] of previous.groupNameCache) if (entry.name) {
      this.groupNameCache.set(id, {name: entry.name, expires: entry.expires});
    }
  }

  /** Settings-only lookup for group IDs already observed by this account. */
  groupNames(known: readonly string[]): Record<string, string> | undefined {
    if (!this.transport.supportsGroups || this.stop.signal.aborted) return;
    const groups = known.slice(0, miboConnectionLimits.groups);
    const keep = new Set(groups);
    for (const id of this.groupNameCache.keys()) if (!keep.has(id)) this.groupNameCache.delete(id);
    const names: Array<[string, string]> = [];
    for (const id of groups) {
      const previous = this.groupNameCache.get(id);
      if (previous?.name) names.push([id, previous.name]);
      this.refreshGroupName(id);
    }
    return names.length ? Object.fromEntries(names) : undefined;
  }

  private refreshGroupName(id: string) {
    const now = Date.now(), previous = this.groupNameCache.get(id), lookup = this.groupNameLookup;
    if (!lookup || this.activity.status !== "connected" || this.groupNameRequests >= 2 || previous?.pending ||
        (previous?.expires ?? 0) > now || !/^[a-zA-Z0-9_-]{1,256}$/u.test(id)) return;
    const active = AbortSignal.any([this.stop.signal, this.current.signal]);
    const entry = { name: previous?.name, expires: now + 5 * 60_000, pending: true as const };
    if (!previous && this.groupNameCache.size >= miboConnectionLimits.groups) {
      this.groupNameCache.delete(this.groupNameCache.keys().next().value!);
    }
    this.groupNameCache.set(id, entry);
    this.groupNameRequests++;
    void Promise.resolve().then(() => lookup(id, active)).catch(() => undefined).then(name => {
      if (active.aborted || this.groupNameCache.get(id) !== entry) return;
      this.groupNameCache.set(id, { name: name ?? entry.name, expires: Date.now() + (name ? 60 : 5) * 60_000 });
      if (name && name !== entry.name) this.changed();
    }).finally(() => { this.groupNameRequests--; }).catch(() => {});
  }

  resetGroup(groupId: string) {
    this.history.clearGroup(this.ref(groupId));
    this.groupControllers.get(groupId)?.abort();
    this.groupControllers.delete(groupId);
  }

  sweep() {
    if (!this.transport.supportsGroups || this.stop.signal.aborted) return;
    try {
      if (this.transport.id === "qq") this.history.sweepTraffic();
    }
    catch { this.activity.error = "无法清理群聊记录"; }
  }

  start() {
    this.sweep();
    if (this.config.enabled && !this.task && !this.stop.signal.aborted) this.task = this.maintain();
  }

  close() {
    this.qqCode = undefined;
    this.usedQqCode = undefined;
    this.stop.abort();
    this.routes.clear();
    return Promise.allSettled([this.task, ...this.queues.values(), ...this.media]);
  }

  private checkpoint(patch: Pick<ChannelConfig, "cursor"> | Pick<ChannelConfig, "seen">) {
    try {
      this.store.write(this.transport.id, { ...this.config, ...patch });
      Object.assign(this.config, patch);
      return true;
    } catch {
      this.activity.error = writeError;
      return false;
    }
  }

  private connectionState(status: "connecting" | "connected" | "error", error = connectionError) {
    if (status !== "connected") this.qqCode = undefined;
    if (status === "error") this.activity.error = error;
    else if (status === "connected" || this.activity.status === "error") delete this.activity.error;
    this.activity.status = status;
    this.changed();
  }

  private async maintain() {
    let failures = 0;
    const life = this.stop.signal;
    while (!life.aborted) {
      const attempt = new AbortController();
      const signal = AbortSignal.any([life, attempt.signal]);
      let connectedAt: number | undefined;
      let displaced = false;
      this.connectionState("connecting");
      try {
        await cancellable(this.transport.start({
          credentials: { ...this.config.credentials }, signal, cursor: this.config.cursor,
          receiveOrdinaryGroup: id => !signal.aborted && !!this.receivesOrdinary(id),
          resolveGroupName: lookup => { if (!signal.aborted) this.groupNameLookup = lookup; },
          registerOwnerSend: send => { if(!signal.aborted)this.ownerSend=send; },
          restoreReply: send => { if (!signal.aborted) this.restore = send; },
          saveCursor: cursor => {
            if (signal.aborted || this.config.cursor === cursor) return;
            if (typeof cursor !== "string" || cursor.length > 32768 || !this.checkpoint({ cursor })) {
              throw new Error(writeError);
            }
          },
          status: (state, reason) => {
            if (signal.aborted) return;
            // Third-party reasons can contain tokens or request paths; only expose our own messages.
            this.connectionState(state, this.transport.id === "weixin" && reason === "WEIXIN_SESSION_EXPIRED"
              ? "微信登录已失效，请停用后重新扫码" : connectionError);
            if (state === "connected") {
              connectedAt = Date.now();
              if (this.config.ownerSenderId && this.config.autoWake !== false) this.wake();
            }
          },
          receive: message => signal.aborted ? Promise.resolve() : this.receive(message, signal),
        }), signal);
      } catch (error) {
        displaced = error instanceof ChannelSupersededError;
      } finally { attempt.abort(); this.ownerSend=undefined; this.groupNameLookup = undefined; this.restore = undefined; this.routes.clear(); }
      if (life.aborted) return;
      this.connectionState("error", displaced ? "此机器人已在其他设备连接，已停止重连。如需接管，请重新启用" : connectionError);
      if (displaced) return;
      if (connectedAt && Date.now() - connectedAt > 60_000) failures = 0;
      await delay(Math.min(60_000, 1000 * 2 ** Math.min(failures++, 6)), undefined, { signal: life, ref: false }).catch(() => {});
    }
  }

  clear() {
    this.history.clear(this.transport.id);
    this.knownGroupIds.length = 0;
    this.groupNameCache.clear();
    this.groupControllers.clear();
    this.current.abort();
    this.current = new AbortController();
    this.routes.clear();
  }

  next(polledThrough: number) {
    const { enabled, account, ownerSenderId, autoWake } = this.config;
    if (!enabled || !ownerSenderId || !account || this.stop.signal.aborted || this.activity.status !== "connected") return;
    return this.history.next(this.transport.id, account, ownerSenderId, autoWake === false ? polledThrough : Number.MAX_SAFE_INTEGER);
  }

  claim(notice: InboxRow): ChannelJob | undefined {
    const { id, sender, peer, channel } = notice;
    const signal = AbortSignal.any([this.stop.signal, this.current.signal]);
    if (signal.aborted || !this.history.claim(id)) return;
    const live = this.routes.get(id);
    const adapter = this.restore;
    this.routes.delete(id);
    let attempted = false;
    return {
      notice, signal,
      ...(notice.imageCount ? {images:this.history.images(id)} : {}),
      history: (query, limit) => {
        signal.throwIfAborted();
        return this.history.read(channel, this.config.account!, sender, query, limit, peer, id);
      },
      fileReplies:this.transport.fileReplies,
      reply: async (text, turnSignal, file) => {
        if(file&&!this.transport.fileReplies)throw Error("当前平台不支持回复文件。");
        const active = AbortSignal.any([signal, turnSignal, AbortSignal.timeout(file?180_000:25_000)]);
        active.throwIfAborted();
        if (attempted || !file&&!text.trim()) throw new Error("回复无效或已尝试");
        const restore = this.restore;
        const original = adapter === restore ? live : undefined;
        const route = original ? undefined : this.history.route(id);
        const send = original ?? (route && restore ? (body: string, budget?: AbortSignal) => file?restore(route,body,budget,file):restore(route,body,budget) : undefined);
        if (!this.history.beginReply(id, file?[text,"[文件] "+channelFileName(file.name)].filter(Boolean).join("\n"):text)) throw new Error("原消息回复通道已失效");
        attempted = true;
        if(!send){
          this.activity.error="原消息通道已失效，已保留原回复";
          this.history.finish(id,"failed",this.activity.error);
          this.changed();
          throw new Error(this.activity.error);
        }
        try {
          await cancellable(file?send(text,active,file):send(text, active), active);
          this.history.finish(id, "sent");
          this.activity.lastReplyAt = Date.now();
          delete this.activity.error;
        } catch(error) {
          this.activity.error=replyFailure(error,active);
          this.history.finish(id,error instanceof Error&&error.message==="CHANNEL_FILE_FAILED"?"failed":"unknown",this.activity.error);
          throw new Error(this.activity.error);
        } finally { this.changed(); }
      },
      saveLocalOutput: text => {
        signal.throwIfAborted();
        if(text.trim())this.history.saveLocalOutput(id,text);
        this.changed();
      },
      finish: noted => {
        if (!attempted) {
          this.history.finish(id, noted ? "noted" : "failed");
          if (!noted && !signal.aborted) this.activity.error = "未能完成主会话回复，请检查模型配置和原消息通道";
        }
        this.changed();
      },
    };
  }

  private receive(message: ChannelMessage, signal: AbortSignal): Promise<void> {
    try { return this.accept(message, AbortSignal.any([signal, this.current.signal])) ?? Promise.resolve(); }
    catch {
      this.activity.error = writeError;
      this.changed();
      throw new Error(writeError);
    }
  }

  private accept(message: ChannelMessage, signal: AbortSignal) {
    const { externalId, senderId, peerId } = message;
    if (!validMiBoSenderId(senderId) || !peerId || peerId.length > 512 || !externalId || externalId.length > 1024) return;
    const text = message.text.trim();
    const images = message.images;
    const imageCount = images?.length ?? 0;
    const attachments=message.direct===true&&!message.groupId?message.files??[]:[];
    const fileCount=attachments.length;
    if (!text && !imageCount && !fileCount && !(this.transport.id === "qq" && this.transport.supportsGroups && message.direct === false)) return;
    // Group-only mode comes from a registered authenticated adapter, never from message text.
    const groupId = this.transport.supportsGroups && message.direct === false
      ? groupIdSchema.safeParse(message.groupId).data : undefined;
    const ordinary = message.groupMentioned === false;
    if ((message.direct === false && this.transport.supportsGroups && !groupId) ||
        (ordinary && (!groupId || !this.receivesOrdinary(groupId)))) return;
    const modelReply = !!(groupId && ordinary && this.receivesOrdinary(groupId) && this.profile(groupId)?.replyMode === "model");
    const contextOnly = ordinary && !modelReply;
    const legacyFingerprint = fingerprint(peerId, senderId, externalId);
    // Group native IDs are unique in their authenticated room (the channel/account scope is in SQLite).
    const id = groupId ? fingerprint("group", groupId, externalId) : legacyFingerprint;
    const now = Date.now();
    if (this.config.seen.includes(id) || this.config.seen.includes(legacyFingerprint) || this.observed.has(id)) return;
    if (this.consumeQqPairing(message, text, id, now)) return;
    this.observed.add(id);
    if (this.observed.size > 512) this.observed.delete(this.observed.values().next().value!);
    this.changed();
    this.activity.lastReceivedAt = now;
    // QQ public groups never establish a private binding, and traffic alarms count only directed mentions.
    const qqGroup = this.transport.id === "qq" && !!groupId;
    if (!groupId && (!this.config.ownerSenderId || senderId===this.config.ownerSenderId)) {
      this.activity.lastSenderId = senderId;
      this.activity.lastSenderDirect = message.direct;
    }
    if (groupId) {
      const index = this.knownGroupIds.indexOf(groupId);
      if (index >= 0) this.knownGroupIds.splice(index, 1);
      this.knownGroupIds.unshift(groupId);
      // DingTalk supplies a title on the authenticated group callback. No lookup or DM title is used.
      if (message.groupDisplayName && this.transport.id === "dingtalk") {
        const label = this.groupNameCache.get(groupId);
        this.groupNameCache.delete(groupId);
        this.groupNameCache.set(groupId, { name: message.groupDisplayName, expires: Infinity });
        if (this.groupNameCache.size > miboConnectionLimits.groups) this.groupNameCache.delete(this.groupNameCache.keys().next().value!);
        if (label?.name !== message.groupDisplayName) this.changed();
      }
      if (this.knownGroupIds.length > miboConnectionLimits.groups) this.knownGroupIds.pop();
    }
    // A platform-authenticated group event never grants DM or management access.
    // Only the bound owner may enter the main conversation from a private event.
    const owner = message.direct === true && !message.groupId && senderId === this.config.ownerSenderId;
    if (!owner && !groupId) return;
    this.rate = this.rate.filter(entry => entry.at > now - 60_000);
    const blocked = (!text && !imageCount && !fileCount) || (!owner && !contextOnly &&
      (this.pending >= 8 || this.rate.length >= 60 || this.rate.filter(r => r.sender === senderId).length >= 16));
    if (qqGroup && !ordinary) {
      const account = this.config.account ?? "legacy";
      const member = fingerprint("qq", account, groupId, senderId);
      const traffic = this.history.recordMention(account, groupId, member, id, now, blocked);
      if (traffic.duplicateBlocked) return;
      if (traffic.alert) {
        try { this.onTrafficAlert?.(traffic.alert); }
        catch { this.activity.error = "群聊预警已记录，未能即时通知管理设备"; }
      }
    }
    if (!text && !imageCount && !fileCount) return;
    if (blocked) {
      this.activity.error = "消息过于频繁，已跳过本条";
      return;
    }
    const body = text || (fileCount?"[文件]":"[图片]");
    // Commit the incoming message before advancing a transport cursor. SQLite uniqueness also
    // covers the crash gap between this insert and the bounded config fingerprint cache.
    this.observed.delete(id);
    const row = this.history.add({ channel: this.transport.id, account: this.config.account ?? "legacy",
      chatGeneration:owner && (this.transport.id==="qq" || this.transport.id==="weixin") ? this.chatGeneration?.() : undefined,
      text:body, peer: peerId, sender: senderId, fingerprint: id, legacyFingerprint: groupId ? legacyFingerprint : undefined, owner, groupId, received: now, route: message.route, fileCount, imageCount:Math.min(imageCount,channelImageLimit) });
    if (!row) return;
    if (contextOnly) {
      // Context-only ingestion never invokes a model, resolves media, or sends anything.
      this.history.finish(row, "noted");
      return;
    }
    this.checkpoint({ seen: [...this.config.seen.slice(-255), id] });
    if(!owner)this.rate.push({ sender: senderId, at: now });
    if (owner) {
      // Never retain an unbounded list of sockets/callbacks. Persisted provider routes can
      // be reconstituted by the same authenticated adapter after a reconnect.
      this.routes.set(row, message.reply);
      if (this.routes.size > 256) this.routes.delete(this.routes.keys().next().value!);
      if (fileCount||imageCount && images) {
        // Queue bursts behind existing downloads without dropping owner input.
        const slot=this.nextMediaSlot;
        this.nextMediaSlot=(slot+1)%this.mediaSlots.length;
        const predecessor=this.mediaSlots[slot];
        // Persist an owner file with the accepted row. Never persist download
        // URLs. A disconnect must release the media barrier even on failure,
        // otherwise the oldest pending item blocks every later message.
        const storing = (async()=>{
          if(predecessor)await predecessor;
          for(const ref of attachments){
            if(signal.aborted)break;
            try{
              channelFileName(ref.name);
              const budget=AbortSignal.any([signal,AbortSignal.timeout(90_000)]);
              const bytes=await cancellable(ref.load(budget),budget);
              budget.throwIfAborted();
              this.history.saveFile(row,{name:channelFileName(ref.name),bytes});
            }catch{
              if(signal.aborted)break;
              this.activity.error="部分文件未能读取，已保留原消息。";
            }
          }
          const loaded=images?.length?await loadChannelImages(images,signal):undefined;
          if (!text && !fileCount && loaded?.length === 0) { this.history.discardEmptyQuote(row); return; }
          this.history.saveImages(row,loaded);
          if (this.config.autoWake !== false) this.wake();
        })().catch(() => {
          this.activity.error = writeError;
        }).finally(() => {this.media.delete(storing);this.changed();});
        this.mediaSlots[slot]=storing;
        this.media.add(storing);
        return storing;
      }
      if (this.config.autoWake !== false) this.wake();
      return;
    }
    if (!groupId) return;
    this.pending++;
    const key = fingerprint("group", groupId);
    const turn = this.groupControllers.get(groupId) ?? new AbortController();
    this.groupControllers.set(groupId, turn);
    signal = AbortSignal.any([signal, turn.signal]);
    const previous = this.queues.get(key) ?? Promise.resolve();
    // Pin both the source and the destination before waiting on any earlier group turn.
    const settings = this.config.groupForwarding;
    const write = settings?.enabled && settings.rules.length ? this.bindGroupForward?.() : undefined;
    if (write) this.refreshGroupName(groupId);
    const forward = write && settings ? {
      rules: settings.rules, platform: this.transport.name, groupName: () => this.groupNameCache.get(groupId)?.name,
      senderDisplayName: this.transport.id === "qq" ? message.senderDisplayName : undefined,
      publish: (receipt: string) => write(fingerprint(this.transport.id, this.config.account ?? "legacy", groupId, id), receipt),
    } : undefined;
    const current = previous.then(() => this.respond(row, body, message, signal, groupId, forward, modelReply));
    this.queues.set(key, current);
    return current.finally(() => {
      this.pending--;
      if (this.queues.get(key) === current) {
        this.queues.delete(key);
        this.groupControllers.delete(groupId);
      }
      this.changed();
    });
  }

  private async respond(row: string, text: string, message: ChannelMessage, signal: AbortSignal, groupId: string,
    forward?: GroupForward, modelReply = false) {
    if (signal.aborted) { this.history.finish(row, "failed"); return; }
    let delivery:AbortSignal|undefined;
    try {
      const modelSignal = signal; // disconnect, revocation and user cancellation only, not reply length/time
      const images = message.images?.length ? await loadChannelImages(message.images,modelSignal) : undefined;
      modelSignal.throwIfAborted();
      if (!message.text.trim() && images?.length === 0) { this.history.discardEmptyQuote(row); return; }
      const policy = this.policy(groupId);
      const context = this.history.groupContext(this.ref(groupId), row);
      const actor = (sender: string) => fingerprint(this.transport.id, this.config.account ?? "legacy", groupId, sender).slice(0,12);
      const positions: number[] = [];
      let nextPosition = context.through, readAll = false;
      const more = (): BotTurn[] => {
        if (readAll) return [];
        const rows = context.page(nextPosition);
        readAll = rows.length < 128;
        return rows.map(({ n, user, assistant, sender }) => {
          positions.push(n);
          nextPosition = n;
          return { user, assistant, sender: actor(sender) };
        });
      };
      const turns = more();
      const source = { channelId: this.transport.id, platform: this.transport.name, direct: false as const,
        ordinary: message.groupMentioned === false, modelReply, botDisplayName: message.botDisplayName,
        group: { duties: policy.duties, style: policy.style },
        session: {
          sender: actor(message.senderId), summary: context.summary, more,
          tools: groupTools(this.store, this.ref(groupId), () => this.policy(groupId).tools ?? [],
            row, actor(message.senderId), text, modelSignal, forward, images?.length),
          compact: (count: number, summary: string) => {
            modelSignal.throwIfAborted();
            const through = positions[count - 1];
            if (!through || !summary.trim()) throw new Error("群摘要无效");
            this.history.saveGroupSummary(this.ref(groupId), through, summary);
          },
        } };
      let answer: string | null;
      if (images !== undefined && message.images?.length) this.history.resolveGroupImageCount(row, images.length);
      if (message.images?.length && images === undefined) answer = message.groupMentioned === false ? null : unreadableChannelImage;
      else {
        try {
          answer = await cancellable(images?.length ? this.answer(source,text,turns,modelSignal,images) : this.answer(source,text,turns,modelSignal),modelSignal);
        } catch (error) {
          if (!images?.length || modelSignal.aborted || error instanceof GroupContextBudgetError) throw error;
          answer = message.groupMentioned === false ? null : unprocessedChannelImage;
        }
      }
      modelSignal.throwIfAborted();
      if (answer === null) { this.history.finish(row, "noted"); return; }
      if (!this.history.beginReply(row, answer)) return;
      delivery = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      await cancellable(message.reply(answer, delivery), delivery);
      signal.throwIfAborted();
      this.history.finish(row, "sent");
      this.activity.lastReplyAt = Date.now();
      delete this.activity.error;
    } catch (error) {
      const reason=delivery ? replyFailure(error,delivery) : undefined;
      this.history.finish(row,delivery ? "unknown" : "failed",reason);
      if (!signal.aborted) this.activity.error = reason ??
        (error instanceof GroupContextBudgetError ? error.message : "未能生成回复，请检查 MiBo 模型配置和用量");
    }
  }
}
