import WebSocket from "ws";
import { packet, request, string, type Packet } from "./personal-http";
import { groupDisplayName, channelImageLimit, channelImageMaxBytes, type ChannelImage, type ChannelMessage,
  type ChannelOptions, type ChannelTransport } from "./types";

// 对照腾讯 @tencent-connect/qqbot-nodejs 的 TokenManager、GatewayConnection 和 Messages。
const botApi = "https://api.sgroup.qq.com";

function client({ credentials, signal }: ChannelOptions) {
  const { appId, appSecret } = credentials;
  let cached: { value: string; refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;
  async function refresh() {
    const result = await request("https://bots.qq.com/app/getAppAccessToken", signal, {}, {
      appId, clientSecret: appSecret,
    });
    const token = string(result.access_token);
    const ttl = Number(result.expires_in);
    if (!token || !Number.isFinite(ttl) || ttl <= 0) throw new Error("QQ_TOKEN_FAILED");
    cached = { value: token, refreshAt: Date.now() + Math.min(ttl * 800, 3_600_000) };
    return token;
  }
  async function access() {
    signal.throwIfAborted();
    if (cached && cached.refreshAt > Date.now()) return cached.value;
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  }
  async function send(path: string, body: Packet) {
    const token = await access();
    const response = await request(botApi + path, signal, { Authorization: "QQBot " + token }, body);
    if (Number(response.code ?? 0) !== 0 || !string(response.id)) throw new Error("QQ_SEND_FAILED");
  }
  async function groupName(groupId: string, caller: AbortSignal) {
    if (!address(groupId)) return;
    const active = AbortSignal.any([signal, caller]);
    active.throwIfAborted();
    const token = await access();
    const data = await request(botApi + "/v2/groups/" + encodeURIComponent(groupId) + "/info",
      active, { Authorization: "QQBot " + token }, undefined, 5000);
    if (Number(data.code ?? 0) !== 0 || (data.group_openid !== undefined && address(data.group_openid) !== groupId)) return;
    return groupDisplayName(data.group_name);
  }
  return { access, send, groupName };
}

function address(value: unknown) {
  const id = string(value);
  return /^[a-zA-Z0-9_-]{1,256}$/u.test(id) ? id : "";
}

// READY.user is the connected bot account. A group member's author never supplies this name.
function displayName(value: unknown) {
  const label = string(value).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ").trim();
  return Array.from(label.slice(0, 128)).slice(0, 64).join("").trim() || undefined;
}

// https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html
const imageCdnHosts = new Set(["multimedia.nt.qq.com.cn", "multimedia.nt.qq.com", "gchat.qpic.cn", "c2cpicdw.qpic.cn"]);

function imageUrl(value: unknown): string | undefined {
  const raw = string(value);
  if (!raw || raw.length > 8192) return;
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
    if (url.protocol === "https:" && imageCdnHosts.has(url.hostname) &&
        !url.username && !url.password && !url.port && !url.hash) return url.href;
  } catch { /* invalid provider reference */ }
}

async function downloadImage(url: string | undefined, announcedSize: unknown, signal: AbortSignal): Promise<Uint8Array> {
  try {
    if (!url || (typeof announcedSize === "number" && announcedSize > channelImageMaxBytes)) throw new Error();
    const active = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    active.throwIfAborted();
    // No credentials to the CDN; signed URLs are only used by this local fetch.
    const response = await fetch(url, { redirect: "error", signal: active });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || !response.body || size > channelImageMaxBytes ||
        (type && !type.startsWith("image/") && type !== "application/octet-stream")) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let count = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > channelImageMaxBytes) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(value);
    }
    active.throwIfAborted();
    if (!count) throw new Error();
    return Buffer.concat(chunks, count);
  } catch {
    throw new Error("QQ_IMAGE_UNAVAILABLE");
  }
}

// Both GROUP_AT_MESSAGE_CREATE and C2C_MESSAGE_CREATE use explicit type-103 quote elements.
const quoteMessageType = 103;
const maxQuoteFields = 64;
const maxImageAttachments = 64;

function messageType(data: Packet) {
  return data.message_type ?? data.msg_type;
}

function quotedElement(data: Packet): Packet | undefined {
  if (messageType(data) !== quoteMessageType || !Array.isArray(data.msg_elements) ||
      data.msg_elements.length > maxQuoteFields) return;
  const ext = packet(data.message_scene).ext;
  if (Array.isArray(ext) && ext.length > maxQuoteFields) return;
  const references = Array.isArray(ext)
    ? ext.filter((value): value is string => typeof value === "string" && value.startsWith("ref_msg_idx="))
    : [];
  if (references.length > 1 || references[0] === "ref_msg_idx=") return;
  // The index is opaque (including any "=" padding). Never read auth_token or fetch a message by index.
  const index = references[0]?.slice("ref_msg_idx=".length);
  const members = data.msg_elements.map(packet);
  const matching = index ? members.filter(member => member.msg_idx === index) : [];
  if (matching.length > 1) return;
  // QQ documents a single inline element without its own index in a type-103 event.
  // Avoid inferring a quoted target from a list of recent/merged messages.
  const only = members.length === 1 ? members[0] : undefined;
  const quote = matching[0] ?? (only && (!index || only.msg_idx === undefined) ? only : undefined);
  if (!quote) return;
  const type = messageType(quote);
  return type === undefined || type === 0 || type === 3 || type === quoteMessageType ? quote : undefined;
}

function messageImages(data: Packet): ChannelImage[] {
  const images: ChannelImage[] = [];
  const seen = new Set<string>();
  let inaccessible = false;
  const quote = quotedElement(data);
  for (const source of quote ? [data, quote] : [data]) {
    for (const raw of Array.isArray(source.attachments) ? source.attachments.slice(0, maxImageAttachments) : []) {
      const image = packet(raw);
      if (!string(image.content_type).toLowerCase().startsWith("image/")) continue;
      const url = imageUrl(image.url);
      const size = image.size;
      if (!url || (typeof size === "number" && size > channelImageMaxBytes)) {
        inaccessible = true;
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      images.push({ load: signal => downloadImage(url, size, signal) });
      if (images.length >= channelImageLimit) return images;
    }
  }
  // A structured picture card can identify a quoted photo without providing the original.
  // A bare ref_msg_idx or arbitrary user text cannot prove an image exists.
  if (!images.length && (inaccessible || (quote && packet(quote.ark_data).ark_type === "picture"))) {
    images.push({ load: signal => downloadImage(undefined, undefined, signal) });
  }
  return images;
}

function asMessage(event: string, data: Packet, self: string, botDisplayName: string | undefined,
  send: ReturnType<typeof client>["send"], receiveOrdinary?: ChannelOptions["receiveOrdinaryGroup"]): ChannelMessage | undefined {
  // QQ only emits the full-feed event if the account has enabled it in its console.
  // Structured targeted mentions differ from ordinary events. Only explicitly configured rooms accept those.
  // https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html
  const fullGroup = event === "GROUP_MESSAGE_CREATE";
  const targeted = fullGroup && Array.isArray(data.mentions) && data.mentions.length <= maxQuoteFields
    ? data.mentions.map(packet).find(mention => mention.is_you === true &&
      (mention.scope === undefined || mention.scope === "single"))
    : undefined;
  const group = event === "GROUP_AT_MESSAGE_CREATE" || fullGroup;
  if (!group && event !== "C2C_MESSAGE_CREATE") return;
  const author = packet(data.author);
  const senderId = address(group ? author.member_openid : author.user_openid);
  const destination = group ? address(data.group_openid) : senderId;
  if (fullGroup && !targeted && !receiveOrdinary?.(destination)) return;
  if (!senderId || !destination || author.bot || author.is_bot === true || (self && (self === senderId || self === string(author.id)))) return;
  const externalId = string(data.id);
  const content = string(data.content);
  const selfMention = targeted ? address(targeted.member_openid) : "";
  const text = fullGroup ? (selfMention ? content.replaceAll("<@" + selfMention + ">", "").trim() : content)
    : group ? content.replace(/^<@!?\d+>\s*/u, "").trim() : content;
  const images = messageImages(data);
  // Empty @s are still inbound traffic. The runtime counts but never answers them.
  if (!externalId || (!group && !text && !images.length)) return;
  const scope = group ? "groups" : "users";
  const path = "/v2/" + scope + "/" + destination + "/messages";
  let seq = 0;
  return {
    groupId: group ? destination : undefined,
    ...(fullGroup && !targeted ? {groupMentioned: false as const} : {}),
    senderDisplayName: group ? (displayName(author.member_nickname) ?? displayName(author.username)) : undefined,
    botDisplayName: group ? botDisplayName : undefined,
    direct: !group, route: group ? undefined : JSON.stringify({senderId,externalId}),
    externalId, peerId: scope + ":" + destination, senderId, text, images: images.length ? images : undefined,
    reply: content => send(path, { content, msg_type: 0, msg_id: externalId, msg_seq: ++seq }),
  };
}

// 短暂断线才请求补发；部署、主动停用、换凭据或失效会话走全新 Identify。
function resumeSession(appId: string, cursor?: string) {
  if (!cursor) return;
  try {
    const saved = packet(JSON.parse(cursor));
    if (saved.appId !== undefined && saved.appId !== appId) return;
    const session = string(saved.session);
    const seq = saved.seq;
    if (!session || session.length > 512 || typeof seq !== "number" || !Number.isSafeInteger(seq) ||
        typeof saved.until !== "number" || Date.now() >= saved.until) return;
    return { session, seq, self: string(saved.self),
      botDisplayName: saved.appId === appId ? displayName(saved.botDisplayName) : undefined };
  } catch { return; }
}

async function listen(options: ChannelOptions) {
  const { signal, status, receive } = options;
  const { access, send, groupName } = client(options);
  options.resolveGroupName?.(groupName);
  options.restoreReply?.(async (route, content) => {
    const { senderId, externalId } = JSON.parse(route);
    if (!address(senderId) || !externalId) throw new Error("Invalid QQ reply route");
    await send("/v2/users/" + senderId + "/messages", { content, msg_type: 0, msg_id: externalId, msg_seq: 1 });
  });
  const token = "QQBot " + await access();
  const gateway = await request(botApi + "/gateway", signal, { Authorization: token });
  const url = new URL(string(gateway.url));
  if (url.protocol !== "wss:" || url.hostname !== "api.sgroup.qq.com" || url.port || url.username || url.password) {
    throw new Error("QQ_INVALID_GATEWAY");
  }
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url.href, {
      handshakeTimeout: 15_000, maxPayload: 1024 * 1024, followRedirects: false, perMessageDeflate: false,
    });
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let waiting = false;
    let ready = false;
    let finished = false;
    const { appId } = options.credentials;
    const resume = resumeSession(appId, options.cursor);
    let botDisplayName = resume?.botDisplayName;
    let sequence: number | null = resume?.seq ?? null;
    let self = resume?.self ?? "";
    let session = resume?.session ?? "";
    const startup = setTimeout(stop, 30_000);
    function stop() {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", stop);
      clearInterval(heartbeat);
      clearTimeout(startup);
      socket.terminate();
      if (signal.aborted) return resolve();
      // 只在断线时写一次，不为未授权群消息逐条写盘。恢复失败不再次使用同一个会话。
      if (ready && session && sequence != null) {
        try {
          options.saveCursor?.(JSON.stringify({ appId, session, seq: sequence, self, botDisplayName, until: Date.now() + 60_000 }));
        } catch { /* 下次重新 Identify */ }
      }
      reject(new Error("QQ_DISCONNECTED"));
    }
    signal.addEventListener("abort", stop, { once: true });
    socket.on("error", stop);
    socket.on("close", code => {
      if ([4006, 4007, 4009].includes(code) || (code >= 4900 && code <= 4915)) session = "";
      stop();
    });
    const write = (op: number, d: unknown) => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1_048_576) return stop();
      socket.send(JSON.stringify({ op, d }), error => { if (error) stop(); });
    };
    const ping = () => {
      if (waiting) return stop();
      waiting = true;
      write(1, sequence);
    };
    socket.on("message", raw => {
      if (finished || signal.aborted) return;
      const previous = sequence;
      try {
        const frame = packet(JSON.parse(raw.toString()));
        const data = packet(frame.d);
        if (typeof frame.s === "number" && Number.isSafeInteger(frame.s)) sequence = frame.s;
        switch (frame.op) {
          case 10: {
            const ms = Number(data.heartbeat_interval);
            if (heartbeat || !Number.isFinite(ms) || ms < 1000 || ms > 300_000) return stop();
            if (options.cursor) options.saveCursor?.("");
            if (resume) write(6, { token, session_id: resume.session, seq: resume.seq });
            // 只订阅私聊和群机器人事件，不申请频道、成员列表等权限。
            else write(2, { token, intents: 1 << 25, shard: [0, 1] });
            if (!finished) heartbeat = setInterval(ping, ms);
            return;
          }
          case 11: waiting = false; return;
          case 1: write(1, sequence); return;
          case 7: return stop();
          case 9:
            if (frame.d !== true) session = "";
            return stop();
          case 0: {
            if (!heartbeat) return;
            if (frame.t === "READY" || (resume && frame.t === "RESUMED")) {
              if (frame.t === "READY") {
                session = string(data.session_id);
                const user = packet(data.user);
                self = string(user.id);
                botDisplayName = displayName(user.username);
              }
              clearTimeout(startup);
              ready = true;
              status("connected");
            } else if (ready || resume) {
              // 网关可能先投递补发事件，最后才发送 RESUMED。
              if (frame.t === "FRIEND_ADD") {
                // https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/friend_add.html
                const sender = address(data.openid);
                const time = typeof data.timestamp === "number" ? data.timestamp * 1000 : NaN;
                if (sender && self !== sender && Number.isSafeInteger(time) && time > 0)
                  options.observePairingSender?.(sender,time);
                return;
              }
              const message = asMessage(string(frame.t), data, self, botDisplayName, send, options.receiveOrdinaryGroup);
              if (message) void receive(message).catch(() => {
                if (!signal.aborted && !finished) status("error", "QQ 消息处理失败");
              });
            }
          }
        }
      } catch {
        // A rejected synchronous inbox commit must not advance the QQ resume cursor.
        sequence = previous;
        stop();
      }
    });
  });
}

export const qq: ChannelTransport = {
  id: "qq", name: "QQ", supportsGroups: true, supportsOrdinaryGroups: true, description: "接收 QQ 机器人私聊和群内 @ 消息",
  fields: [
    { key: "appId", label: "App ID", required: true, secret: false, hint: "在 QQ 开放平台的机器人开发设置中获取" },
    { key: "appSecret", label: "App Secret", required: true, secret: true },
  ],
  async start(options) {
    try {
      await listen(options);
    } catch {
      if (!options.signal.aborted) throw new Error("QQ_CONNECTION_FAILED");
    }
  },
};
