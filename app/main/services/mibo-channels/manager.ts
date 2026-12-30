import { validMiBoSenderId } from "../../../shared/mibo-connections";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { MiBoGroupTraffic, MiBoHostConnections, MiBoChannelView } from "../../../shared/mibo-connections";
import { groupReferenceLimits, type GroupResources } from "../../../shared/mibo-group-resources";
import { deleteGroupFeedback, listGroupFeedback } from "./group-feedback";
import { deleteGroupReference, listGroupReferences, uploadGroupReference } from "./group-references";
import type { BotAnswer } from "./answer";
import { ChannelHistory, type InboxRow } from "./history";
import { ChannelRuntime, type BindGroupForward, type ChannelJob } from "./runtime";
import { binding, channelChange, ChannelStore, defaultsChange, emptyChannel, groupId, groupPolicy, initialGroupDefaults, updateConfig, type ChannelConfig } from "./storage";
import type { ChannelTransport } from "./types";

type Channel = { transport: ChannelTransport; config: ChannelConfig; runtime: ChannelRuntime; unreadable: boolean };
type Owner = { clientId: string; canManage: () => boolean };
type Login = {
  owner: Owner; controller: AbortController; view: NonNullable<MiBoChannelView["login"]>;
  submit?: (pin: string) => void;
};
type BeginLogin = (options: {
  signal: AbortSignal;
  onQR(content: string): void;
  onScanned(): void;
  onPIN(): Promise<string>;
}) => Promise<Record<string, string>>;
const loginRequest = z.object(binding).strict();
const resourceTarget = loginRequest.extend({ id: z.string(), groupId });
const resourceRequest = z.discriminatedUnion("action", [
  resourceTarget.extend({ action: z.literal("list") }),
  resourceTarget.extend({ action: z.literal("upload"), name: z.string().max(groupReferenceLimits.name),
    text: z.string().max(groupReferenceLimits.bytes) }),
  resourceTarget.extend({ action: z.enum(["delete-reference", "delete-feedback"]), itemId: z.uuid(), confirmed: z.literal(true) }),
]);
const clearRequest = loginRequest.extend({ id: z.string(), confirmed: z.literal(true), groupId: groupId.optional() });
const loginCancel = loginRequest.extend({ loginId: z.uuid() });
const loginPin = loginCancel.extend({ challengeId: z.uuid(), pin: z.string().regex(/^[0-9]{1,12}$/u) });
const accessError = "请从管理设备修改 MiBo 设置";
const revisionError = "连接已被修改，请刷新后再试";
const storageError = "无法读取此连接的配置，未覆盖原文件";
const writeError = "主机未能保存连接，原配置未更改";

function loginError(error: unknown): string {
  switch (error instanceof Error ? error.message : "") {
    case "WEIXIN_QR_EXPIRED": return "二维码已过期，请重新获取";
    case "WEIXIN_ALREADY_BOUND": return "该微信已绑定机器人，请先检查原绑定";
    case "WEIXIN_PIN_REQUIRED": return "验证码尝试次数已达上限，请重新扫码";
    default: return "微信绑定失败，请检查网络后重试";
  }
}

export class MiBoChannelManager {
  private readonly channels = new Map<string, Channel>();
  private readonly store: ChannelStore;
  private readonly history: ChannelHistory;
  private notification?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;
  private polledThrough = 0;
  private active = false;
  private closed = false;
  private login?: Login;
  private defaults = { ...initialGroupDefaults };
  private defaultsUnreadable = false;
  private display?: {enabled:boolean;revision:number};

  constructor(root: string, private readonly instanceId: string, transports: ChannelTransport[],
    private readonly answer: BotAnswer, private readonly startLogin: BeginLogin, private readonly changed: () => void,
    private readonly wake: () => void = () => {},
    private readonly onTrafficAlert?: (group: MiBoGroupTraffic) => void,
    private readonly bindGroupForward?: BindGroupForward, private readonly chatGeneration?:()=>string|undefined) {
    this.store = new ChannelStore(root, instanceId);
    this.history = new ChannelHistory(this.store);
    try { this.display=this.store.readDisplay(); } catch { /* Fail closed for an unreadable preference. */ }
    try { this.defaults = this.store.readDefaults(); }
    catch { this.defaultsUnreadable = true; }
    for (const transport of transports) {
      let config: ChannelConfig, unreadable = false;
      try { config = this.store.read(transport); }
      catch { config = emptyChannel(); unreadable = true; }
      const runtime = new ChannelRuntime(transport, config, this.store, this.answer, this.history, this.statusChanged, this.wake, this.getDefaults, this.onTrafficAlert, this.bindGroupForward, this.bindQqOwner, this.chatGeneration);
      this.channels.set(transport.id, { transport, config, runtime, unreadable });
    }
  }

  private readonly bindQqOwner = (runtime: ChannelRuntime, sender: string, fingerprint: string) => {
    const channel = this.channels.get("qq");
    if (!this.active || this.closed || !channel || channel.unreadable || channel.runtime !== runtime ||
        !channel.config.enabled || channel.config.ownerSenderId || runtime.activity.status !== "connected") {
      throw new Error(revisionError);
    }
    const next = updateConfig(channel.transport, { ...channel.config,
      seen: [...runtime.recentFingerprints(), fingerprint].slice(-256),
    }, {
      instanceId: this.instanceId, revision: channel.config.revision, id: "qq",
      enabled: true, values: {}, ownerSenderId: sender,
    });
    // This changes the caller mapping, not the QQ connection. Publish only after durable save.
    try { this.store.write("qq", next); } catch { throw new Error(writeError); }
    Object.assign(channel.config, next);
    this.statusChanged();
  };

  private readonly getDefaults = () => {
    if (this.defaultsUnreadable) throw new Error(storageError);
    return this.defaults;
  };

  private readonly statusChanged = () => {
    if (this.closed || this.notification) return;
    this.notification = setTimeout(() => {
      this.notification = undefined;
      if (!this.closed) this.changed();
    }, 200);
    this.notification.unref();
  };

  private nextMessage() {
    if (!this.active || this.closed) return;
    let first: { runtime: ChannelRuntime; row: InboxRow } | undefined;
    for (const { runtime } of this.channels.values()) {
      try {
        const row = runtime.next(this.polledThrough);
        if (row && (!first || row.received < first.row.received)) first = { runtime, row };
      } catch { runtime.activity.error = "无法读取平台消息记录"; }
    }
    return first;
  }

  hasPending() {
    return !!this.nextMessage();
  }

  claim(): ChannelJob | undefined {
    const first = this.nextMessage();
    return first?.runtime.claim(first.row);
  }

  start() {
    if (this.closed || this.active) return;
    this.active = true;
    this.poll = setInterval(() => {
      this.polledThrough = Date.now();
      for (const { runtime } of this.channels.values()) runtime.sweep();
      if ([...this.channels.values()].some(({config}) => config.enabled && config.ownerSenderId)) this.wake();
    }, 60_000);
    this.poll.unref();
    for (const { runtime } of this.channels.values()) runtime.start();
  }

  async close() {
    this.closed = true;
    clearTimeout(this.notification);
    clearInterval(this.poll);
    this.cancelLogin();
    await Promise.all([...this.channels.values()].map(channel => channel.runtime.close()));
    this.history.close();
  }

  private checkOwner(owner: Owner) {
    if (this.closed) throw new Error("MiBo 主机已关闭");
    if (!owner.clientId || !owner.canManage()) throw new Error(accessError);
  }

  private checked(id: string, input: z.infer<typeof loginRequest>, owner: Owner) {
    this.checkOwner(owner);
    if (input.instanceId !== this.instanceId) throw new Error("目标 MiBo 主机已切换，未保存");
    const channel = this.channels.get(id);
    if (!channel) throw new Error("当前主机不支持此连接");
    if (channel.unreadable) throw new Error(storageError);
    if (channel.config.revision !== input.revision) throw new Error(revisionError);
    return channel;
  }

  read(owner: Owner): MiBoHostConnections {
    this.checkOwner(owner);
    const tools = this.defaultsUnreadable ? undefined : groupPolicy(this.defaults).tools;
    const groupDefaults = this.defaultsUnreadable ? undefined : { ...this.defaults, tools: tools?.slice() };
    const groupTraffic: MiBoGroupTraffic[] = [];
    return { instanceId: this.instanceId, platformChatDisplay:this.display && {...this.display}, groupDefaults, groupTraffic, channels: [...this.channels.values()].map(({ transport, config, runtime, unreadable }) => {
      const { id, name, description, fields } = transport;
      const values: Record<string, string> = {}, secretLengths: Record<string, number> = {};
      for (const field of fields) {
        const value = config.credentials[field.key];
        if (!value) continue;
        if (field.secret) secretLengths[field.key] = value.length;
        else values[field.key] = value;
      }
      // Compatibility for older clients only. No guest identities are stored or accepted.
      const item: MiBoChannelView = { id, name, description, fields, values, configuredSecrets: Object.keys(secretLengths), secretLengths, enabled: config.enabled,
        revision: config.revision, allowedSenders: config.ownerSenderId?[config.ownerSenderId]:[], ownerSenderId: config.ownerSenderId ?? "",
        autoWake: config.autoWake !== false, ...runtime.activity,
        pairingSenderId: unreadable || id === "qq" ? undefined : runtime.pairingSender(),
        ...(id === "qq" && !unreadable && { qqPairing: runtime.qqPairing() }),
        ...(id === "qq" && transport.supportsGroups ? {groupMentionsOpen:true as const}:{}) };
      if (transport.supportsGroups) item.groupForwarding = {
        enabled: config.groupForwarding?.enabled ?? false, rules: [...(config.groupForwarding?.rules ?? [])],
      };
      if (transport.supportsGroups) item.groupChat = {
        ...(transport.supportsOrdinaryGroups ? { capabilities: { receiveAll: true, modelReply: true } } : {}),
        lastGroupId: runtime.knownGroupIds[0], knownGroupIds: [...runtime.knownGroupIds],
        groups: config.groupChat?.groups.map(group => ({ ...group, ...(group.tools && { tools: group.tools.slice() }) })) ?? [],
      };
      try {
        item.historyCount = this.history.count(id);
        if (id === "qq" && transport.supportsGroups && !unreadable) {
          groupTraffic.push(...this.history.groupTraffic(config.account ?? "legacy"));
        }
        if (item.groupChat) {
          item.groupChat.knownGroupIds = runtime.availableGroups();
          if (!unreadable) item.groupChat.groupNames = runtime.groupNames(item.groupChat.knownGroupIds);
          if (id === "qq") for (const {groupId} of groupTraffic) {
            if (!item.groupChat.knownGroupIds.includes(groupId)) item.groupChat.knownGroupIds.push(groupId);
          }
        }
      }
      catch { item.error = "无法读取平台消息记录"; }
      if (unreadable) { item.status = "error"; item.error = storageError; }
      if (id === "weixin" && this.login?.owner.clientId === owner.clientId) item.login = { ...this.login.view };
      return item;
    }) };
  }

  private replace(channel: Channel, next: ChannelConfig, owner: Owner) {
    this.checkOwner(owner);
    try {
      // Persist fresh-install defaults once. Existing connections without a policy keep web search off.
      if (!this.defaultsUnreadable && this.defaults.revision === 0 && this.defaults.tools &&
          ![...this.channels.values()].some(item => item.config.revision || item.unreadable)) {
        this.store.writeDefaults(this.defaults);
      }
      this.store.write(channel.transport.id, next);
    }
    catch { throw new Error(writeError); }
    if (channel.transport.id === "weixin") this.cancelLogin();
    void channel.runtime.close();
    if (!next.enabled || channel.config.account !== next.account || channel.config.ownerSenderId !== next.ownerSenderId) {
      try { this.history.cancel(channel.transport.id); }
      catch { /* Account and sender checks independently prevent delivery to another recipient. */ }
    }
    const previous = channel.runtime;
    const knownGroupIds = next.account === channel.config.account ? previous.knownGroupIds : [];
    channel.config = next;
    channel.runtime = new ChannelRuntime(channel.transport, next, this.store, this.answer, this.history, this.statusChanged, this.wake, this.getDefaults, this.onTrafficAlert, this.bindGroupForward, this.bindQqOwner, this.chatGeneration);
    channel.runtime.knownGroupIds.push(...knownGroupIds);
    channel.runtime.inheritGroupNames(previous);
    if (this.active) channel.runtime.start();
    this.changed();
  }

  groupResources(input: unknown, owner: Owner): GroupResources {
    this.checkOwner(owner);
    const parsed = resourceRequest.safeParse(input);
    if (!parsed.success) throw new Error("群资料请求无效");
    const request = parsed.data;
    const { instanceId, revision, id, groupId } = request;
    const channel = this.checked(id, request, owner);
    if (!channel.transport.supportsGroups || !channel.runtime.availableGroups().includes(groupId)) {
      throw new Error("该群不是当前机器人的已知群，请刷新后再试");
    }
    const ref = { channel: id, account: channel.config.account ?? "legacy", groupId };
    this.checkOwner(owner);
    try {
      switch (request.action) {
        case "upload": uploadGroupReference(this.store, ref, request.name, request.text); break;
        case "delete-reference": deleteGroupReference(this.store, ref, request.itemId); break;
        case "delete-feedback": deleteGroupFeedback(this.store, ref, request.itemId); break;
      }
      if (request.action !== "list") this.statusChanged();
      return { instanceId, revision, id, groupId,
        references: listGroupReferences(this.store, ref), feedback: listGroupFeedback(this.store, ref) };
    } catch { throw new Error("未能确认群资料状态，请刷新后再试"); }
  }

  clearHistory(input: unknown, owner: Owner) {
    this.checkOwner(owner);
    const request = clearRequest.safeParse(input);
    if (!request.success) throw new Error("请先确认要清除的平台记录");
    const channel = this.checked(request.data.id, request.data, owner);
    const target = request.data.groupId;
    if (target !== undefined) {
      if (!channel.transport.supportsGroups || (!channel.runtime.availableGroups().includes(target) &&
        !(channel.transport.id === "qq" && this.history.groupTraffic(channel.config.account ?? "legacy", target).length))) {
        throw new Error("该群不是当前机器人的已知群，请刷新后再试");
      }
      channel.runtime.resetGroup(target);
      this.statusChanged();
      return { ...this.read(owner), resetGroup: { id: channel.transport.id, groupId: target } };
    }
    if ("groupId" in request.data) throw new Error("请指定要重置的群");
    try { channel.runtime.clear(); }
    catch { throw new Error("未能清除平台记录"); }
    this.statusChanged();
    return this.read(owner);
  }

  toolChannels() {
    return [...this.channels.values()].map(({transport})=>({id:transport.id,name:transport.name}));
  }

  // No credentials, QR/PIN or mutable destination ever cross the model boundary.
  ownerBindings():Record<string,string>{
    const result:Record<string,string>={};
    for(const [id,{config,unreadable}] of this.channels){
      if(unreadable||!config.enabled||!config.ownerSenderId||!config.account)continue;
      result[id]=createHash("sha256").update(JSON.stringify([this.instanceId,id,config.account,config.ownerSenderId])).digest("hex");
    }
    return result;
  }
  ownerRoutes(){
    const routes=new Map<string,NonNullable<ReturnType<ChannelRuntime["ownerDelivery"]>>>();
    if(this.active&&!this.closed)for(const [id,channel] of this.channels){
      const deliver=!channel.unreadable&&channel.runtime.ownerDelivery();
      if(deliver)routes.set(id,deliver);
    }
    return routes;
  }

  toolAccess(id: string, owner: Owner, action: "status" | "history" | "configure" | "request_clear", query: string, limit: number) {
    // These model tools only read owner state or return a settings link.
    // Interactive configuration/login still uses checkOwner and a device ID.
    if(this.closed||!owner.canManage())throw new Error(accessError);
    const channel = this.channels.get(id);
    if (!channel || channel.unreadable) throw new Error("未找到可用的平台连接");
    const { config, transport, runtime } = channel;
    if (action === "status") {
      const missingRequiredFields=transport.fields.filter(field=>field.required&&!config.credentials[field.key]).map(field=>field.label);
      return { channel:id, enabled:config.enabled, status:runtime.activity.status,
        ownerLinked:!!config.ownerSenderId, pairingCandidateAvailable:id!=="qq" && !!runtime.pairingSender(), privateSenderAvailable:runtime.activity.lastSenderDirect===true && !!runtime.activity.lastSenderId,
        autoWake:config.autoWake!==false, mode:id==="weixin"?"qr":"credentials",
        credentialsReady:missingRequiredFields.length===0, ...(id!=="weixin" && {missingRequiredFields}),
        ...(id==="weixin" && this.login?.owner.clientId===owner.clientId ? {loginState:this.login.view.state}:{}),
      };
    }
    if (action === "history") {
      if (!config.ownerSenderId || !config.account) throw new Error("请先在连接设置中指定本人账号");
      return this.history.read(id, config.account, config.ownerSenderId, query, limit);
    }
    const clear = action === "request_clear";
    return { requiresUserAction: true, link: "[" + (clear ? "确认清除" : "打开") + transport.name +
      (clear ? "的主机记录" : "连接") + "](mibo://connections/" + id + (clear ? "/clear" : "") + ")" };
  }

  ownerFile(id:string,generation:string){
    if(this.closed||!this.active)return;
    return this.history.file(id,generation,(channel,account,sender)=>{
      const entry=this.channels.get(channel);
      return !!entry&&!entry.unreadable&&entry.config.enabled&&entry.config.account===account&&entry.config.ownerSenderId===sender;
    });
  }
  bindChatGeneration(id:string,generation:string) { this.history.bindChatGeneration(id,generation); }
  appendContinuation(id:string,generation:string,text:string) {
    if(!this.closed)this.history.appendContinuation(id,generation,text);
  }
  chatDisplayEnabled() { return !this.closed && this.display?.enabled===true; }
  chatDisplay(owner:Owner,generation:string,legacyIds:string[],limit:number) {
    if(!this.chatDisplayEnabled() || !owner.clientId || !owner.canManage()) return {};
    const messages=(["qq","weixin"] as const).flatMap(id=>{
      const item=this.channels.get(id),cfg=item?.config;
      if(!cfg?.ownerSenderId || !cfg.account || item?.unreadable)return [];
      return this.history.displayed(id,cfg.account,cfg.ownerSenderId,generation,legacyIds,limit+1);
    }).sort((a,b)=>b.timestamp-a.timestamp || (a.role===b.role ? b.ref.localeCompare(a.ref) : a.role==="assistant" ? -1 : 1));
    return {platformMessages:messages.slice(0,limit).reverse(),hasOlderPlatformMessages:messages.length>limit};
  }

  saveFromClient(input: unknown, owner: Owner) {
    this.checkOwner(owner);
    const change=z.object({...binding,id:z.literal("chat-display"),enabled:z.boolean()}).strict().safeParse(input);
    if(change.success){
      const {instanceId,revision,enabled}=change.data;
      if(instanceId!==this.instanceId || this.display?.revision!==revision) throw new Error(revisionError);
      const next={enabled,revision:revision+1};
      this.store.writeDisplay(next);this.display=next;this.changed();
      return this.read(owner);
    }
    return this.save(input, owner, true);
  }

  save(input: unknown, owner: Owner, fromClient = false) {
    this.checkOwner(owner);
    const common = defaultsChange.safeParse(input);
    if (common.success) {
      const { instanceId, revision, groupDefaults } = common.data;
      if (instanceId !== this.instanceId || revision !== this.defaults.revision) throw new Error(revisionError);
      if (this.defaultsUnreadable) throw new Error(storageError);
      const next = { ...groupDefaults, tools: groupDefaults.tools ?? this.defaults.tools, revision: revision + 1 };
      this.checkOwner(owner);
      try { this.store.writeDefaults(next); } catch { throw new Error(writeError); }
      this.defaults = next;
      for (const { runtime } of this.channels.values()) runtime.sweep();
      this.changed();
      return this.read(owner);
    }
    const request = channelChange.safeParse(input);
    if (!request.success) throw new Error("连接配置无效，请检查凭据与发信人 ID");
    const channel = this.checked(request.data.id, request.data, owner);
    const next = updateConfig(channel.transport, { ...channel.config, seen: channel.runtime.recentFingerprints() }, request.data, request.data.groupChat ? channel.runtime.availableGroups() : []);
    if (fromClient && channel.transport.id === "qq" && next.ownerSenderId !== channel.config.ownerSenderId &&
        (next.ownerSenderId || next.enabled)) throw new Error("请在 QQ 私聊发送连接页的验证码");
    if(fromClient && next.ownerSenderId && channel.config.ownerSenderId!==next.ownerSenderId){
      const runtime=channel.runtime;
      const candidate=runtime.pairingSender() ?? (runtime.activity.status==="connected" && runtime.activity.lastSenderDirect===true
        ? runtime.activity.lastSenderId : undefined);
      if(channel.config.ownerSenderId||candidate!==next.ownerSenderId||channel.config.account!==next.account)
        throw new Error("请核对当前机器人的本人私聊账号后重新绑定");
    }
    this.replace(channel, next, owner);
    return this.read(owner);
  }

  weixinLogin(input: unknown, owner: Owner, action: "begin" | "cancel") {
    this.checkOwner(owner);
    const request = (action === "begin" ? loginRequest : loginCancel).safeParse(input);
    if (!request.success) throw new Error("微信绑定请求无效");
    const channel = this.checked("weixin", request.data, owner);
    if (this.login && !this.login.owner.canManage()) this.cancelLogin();
    if (this.login && this.login.view.state !== "error" && this.login.owner.clientId !== owner.clientId) {
      throw new Error("另一台管理设备正在绑定微信");
    }
    if (action === "cancel") {
      if (!this.login || this.login.owner.clientId !== owner.clientId ||
          !("loginId" in request.data) || this.login.view.loginId !== request.data.loginId) {
        throw new Error("扫码请求已变更，请刷新后再试");
      }
      this.cancelLogin();
    } else {
      // Duplicate begins from the same paired device reuse the pending QR, never abort it.
      if (this.login && this.login.view.state !== "error") return this.read(owner);
      this.cancelLogin();
      if (channel.config.enabled) throw new Error("请先停用微信连接再重新绑定");
      const login: Login = { owner, controller: new AbortController(), view: { loginId: randomUUID(), state: "pending" } };
      this.login = login;
      void this.bindWeixin(channel, login);
    }
    return this.read(owner);
  }

  submitPin(input: unknown, owner: Owner) {
    this.checkOwner(owner);
    const request = loginPin.safeParse(input);
    if (!request.success) throw new Error("微信验证码格式不正确");
    this.checked("weixin", request.data, owner);
    const login = this.login;
    if (!login?.submit || login.owner.clientId !== owner.clientId || !login.owner.canManage() ||
        login.controller.signal.aborted || login.view.state !== "pin_required" ||
        request.data.loginId !== login.view.loginId || request.data.challengeId !== login.view.challengeId) {
      throw new Error("请在发起扫码的设备上提交有效验证码");
    }
    login.view = { loginId: login.view.loginId, state: "scanned" };
    login.submit(request.data.pin);
    return this.read(owner);
  }

  private cancelLogin() {
    const previous = this.login;
    this.login = undefined;
    previous?.controller.abort();
  }

  private async bindWeixin(channel: Channel, login: Login) {
    const { controller, owner, view: { loginId } } = login;
    const revision = channel.config.revision;
    let attempts = 0;
    const valid = () => this.login === login && !controller.signal.aborted && !this.closed && owner.canManage();
    try {
      const {pairingSenderId,...credentials} = await this.startLogin({
        signal: controller.signal,
        onQR: content => {
          if (!valid()) { controller.abort(); return; }
          if (!content || content.length > 2048) throw new Error("二维码无效");
          this.statusChanged();
          login.view = { loginId, state: "pending", qrContent: content };
        },
        onScanned: () => { this.statusChanged(); if (valid()) login.view = { loginId, state: "scanned" }; else controller.abort(); },
        onPIN: () => new Promise<string>((resolve, reject) => {
          if (!valid() || login.submit || ++attempts > 3) return reject(new Error("WEIXIN_PIN_REQUIRED"));
          // 验证码仅经当前等待中的回调传递，不加入视图、日志或持久化对象。
          this.statusChanged();
          login.view = { loginId, challengeId: randomUUID(), state: "pin_required" };
          const cancel = () => { delete login.submit; reject(new Error("WEIXIN_QR_EXPIRED")); };
          controller.signal.addEventListener("abort", cancel, { once: true });
          login.submit = pin => {
            controller.signal.removeEventListener("abort", cancel);
            delete login.submit;
            resolve(pin);
          };
        }),
      });
      if (!valid() || revision !== channel.config.revision || channel.config.enabled) return;
      // The managing device requested this scan, and iLink authenticated the scanner.
      // A missing/invalid scanner identity never authorizes a guessed sender or an old account.
      const verifiedOwner=pairingSenderId && validMiBoSenderId(pairingSenderId) ? pairingSenderId : undefined;
      const result = channelChange.safeParse({ instanceId: this.instanceId, revision, id: "weixin",
        enabled: !!verifiedOwner,
        ...(verifiedOwner && {ownerSenderId:verifiedOwner}), values: credentials });
      if (!result.success || !result.data.values.botToken) throw new Error("微信凭据无效");
      const next = updateConfig(channel.transport, { ...emptyChannel(), revision }, result.data);
      this.replace(channel, next, owner);
    } catch (error) {
      if (this.login === login) {
        controller.abort();
        this.statusChanged();
        login.view = { loginId, state: "error", error: error instanceof Error && error.message === writeError ? writeError : loginError(error) };
      }
    }
  }
}
