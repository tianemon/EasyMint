import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { cancellable } from "../form-assist-service";
import { packet, request, string, type Packet } from "./personal-http";
import { validMiBoSenderId } from "../../../shared/mibo-connections";
import { channelImageLimit, channelImageMaxBytes, type ChannelImage, type ChannelMessage,
  type ChannelOptions, type ChannelTransport } from "./types";

// https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
// 兼容协议号必须位于开头，bot_agent 标识实际宿主。
const common = { "iLink-App-Id": "bot", "iLink-App-ClientVersion": String(3 << 16) };
const baseInfo = { channel_version: "3.0.0/MiBo", bot_agent: "EasyMint/MiBo" };
const defaultHost = "ilinkai.weixin.qq.com";
const api = (host: string) => "https://" + host + "/ilink/bot/";

function headers(token?: string) {
  return {
    ...common,
    "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64"),
    AuthorizationType: "ilink_bot_token",
    ...(token ? { Authorization: "Bearer " + token } : {}),
  };
}

// 只信任微信 iLink 的分区；不要把任意回传 URL 当作携带凭据的请求目标。
function region(host: string): string {
  if (!/^ilinkai(?:[a-z\d-]{0,32})\.weixin\.qq\.com$/u.test(host)) throw new Error("WEIXIN_LOGIN_FAILED");
  return host;
}

function account(token: string) {
  // 手工输入为官方原始令牌；扫码遇到分区时把域名和令牌封装在同一密文字段里。
  const parts = token.match(/^mibo-ilink:([^:]+):(.+)$/u);
  if (!token || /\s/u.test(token)) throw new Error("WEIXIN_LOGIN_FAILED");
  return parts ? { host: region(parts[1]!), token: parts[2]! } : { host: defaultHost, token };
}

interface Login {
  signal: AbortSignal;
  onQR(content: string): void;
  onScanned(): void;
  onPIN?(): Promise<string>;
}

export async function startWeixinLogin(options: Login): Promise<Record<string, string>> {
  const deadline = AbortSignal.timeout(180_000);
  const signal = AbortSignal.any([options.signal, deadline]);
  let host = defaultHost;
  try {
    const challenge = await request(api(host) + "get_bot_qrcode?bot_type=3", signal, headers(), { local_token_list: [] });
    const qrCode = string(challenge.qrcode);
    const content = string(challenge.qrcode_img_content);
    if (!qrCode || !content || Buffer.byteLength(content) > 2048 || qrCode.length > 2048) throw new Error();
    options.onQR(content);
    let pin = "";
    let scanned = false;
    let redirects = 0;
    let backoff = 1000;
    for (;;) {
      signal.throwIfAborted();
      const query = new URLSearchParams({ qrcode: qrCode });
      if (pin) query.set("verify_code", pin);
      let result: Packet;
      try {
        result = await request(api(host) + "get_qrcode_status?" + query, signal, common, undefined, 35_000);
        backoff = 1000;
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof Error && err.message === "CHANNEL_TIMEOUT") continue;
        // 网关超时或临时断网不应让用户丢掉已扫码的流程。仅对状态查询退避，不重发申请或回复。
        if (!(err instanceof Error && err.message === "CHANNEL_UNAVAILABLE")) throw err;
        await delay(backoff, undefined, { signal });
        backoff = Math.min(8000, backoff * 2);
        continue;
      }
      const status = string(result.status);
      if (status === "confirmed") {
        const token = string(result.bot_token);
        if (!token || !string(result.ilink_bot_id) || /\s/u.test(token)) throw new Error();
        if (result.baseurl) {
          const base = new URL(string(result.baseurl));
          if (base.protocol !== "https:" || base.port || base.username || base.password || base.pathname !== "/") throw new Error();
          host = region(base.hostname);
        }
        signal.throwIfAborted();
        const ownerCandidate = string(result.ilink_user_id);
        return { botToken: host === defaultHost ? token : "mibo-ilink:" + host + ":" + token,
          ...(validMiBoSenderId(ownerCandidate) && { pairingSenderId: ownerCandidate }) };
      }
      if (status === "expired" || status === "verify_code_blocked") throw new Error("WEIXIN_QR_EXPIRED");
      if (status === "binded_redirect") throw new Error("WEIXIN_ALREADY_BOUND");
      if (status.includes("need_verifycode")) {
        if (!options.onPIN) throw new Error("WEIXIN_PIN_REQUIRED");
        pin = await cancellable(options.onPIN(), signal);
        if (!/^\d{1,12}$/u.test(pin)) throw new Error("WEIXIN_PIN_REQUIRED");
      } else if (status === "scaned" || status === "scaned_but_redirect") {
        if (status === "scaned_but_redirect") {
          if (++redirects > 3) throw new Error();
          host = region(string(result.redirect_host));
        }
        if (!scanned) options.onScanned();
        scanned = true;
        pin = "";
      } else if (status !== "wait") throw new Error();
      await delay(750, undefined, { signal });
    }
  } catch (err) {
    options.signal.throwIfAborted();
    if (deadline.aborted) throw new Error("WEIXIN_QR_EXPIRED");
    if (err instanceof Error && /^WEIXIN_(PIN_REQUIRED|QR_EXPIRED|ALREADY_BOUND)$/u.test(err.message)) throw err;
    throw new Error("WEIXIN_LOGIN_FAILED");
  }
}

const cdnDownload = "https://novac2c.cdn.weixin.qq.com/c2c/download";
const aesBlockBytes = 16;

function imageDownloadUrl(full: unknown, query: unknown) {
  if (full !== undefined && full !== null && full !== "") {
    if (typeof full !== "string" || full.length > 8192 || /[\p{Cc}\s]/u.test(full)) throw new Error();
    const url = new URL(full);
    if (url.protocol !== "https:" || !/^[a-z0-9-]+\.cdn\.weixin\.qq\.com$/u.test(url.hostname) ||
      url.username || url.password || url.port || url.hash) throw new Error();
    return url.href;
  }
  if (typeof query !== "string" || !query || query.length > 8192) throw new Error();
  return cdnDownload + "?encrypted_query_param=" + encodeURIComponent(query);
}

// iLink supplies image_item.aeskey as hex when available. Older images can
// supply media.aes_key as either base64(raw key) or base64(hex key).
function imageKey(hex: unknown, base64: unknown) {
  const isHexKey = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/iu.test(value);
  if (hex !== undefined && hex !== null && hex !== "") {
    if (!isHexKey(hex)) throw new Error();
    return Buffer.from(hex, "hex");
  }
  if (base64 === undefined || base64 === null || base64 === "") return;
  if (typeof base64 !== "string" || base64.length > 64 || !/^[a-z0-9+/]+={0,2}$/iu.test(base64)) throw new Error();
  const decoded = Buffer.from(base64, "base64");
  if (decoded.toString("base64").replace(/=+$/u, "") !== base64.replace(/=+$/u, "")) throw new Error();
  if (decoded.length === 16) return decoded;
  const value = decoded.toString("latin1");
  if (!isHexKey(value)) throw new Error();
  return Buffer.from(value, "hex");
}

function weixinImage(raw: unknown, connection: AbortSignal): ChannelImage {
  const image = packet(raw);
  const { full_url, encrypt_query_param, aes_key } = packet(image.media);
  const { aeskey } = image;
  return {
    async load(signal) {
      try {
        const active = AbortSignal.any([connection, signal, AbortSignal.timeout(12_000)]);
        active.throwIfAborted();
        const url = imageDownloadUrl(full_url, encrypt_query_param);
        const key = imageKey(aeskey, aes_key);
        const maxWireBytes = channelImageMaxBytes + (key ? aesBlockBytes : 0);
        // The signed CDN URL alone authorizes this download. The iLink login
        // token, context token and cookies must never go to a media endpoint.
        const response = await fetch(url, { method: "GET", credentials: "omit", redirect: "error", signal: active });
        if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > maxWireBytes) {
          await response.body?.cancel();
          throw new Error();
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxWireBytes) {
            await reader.cancel();
            throw new Error();
          }
          chunks.push(value);
        }
        active.throwIfAborted();
        if (!size || (key && size % aesBlockBytes !== 0)) throw new Error();
        const raw = Buffer.concat(chunks, size);
        if (!key) return raw;
        const decipher = createDecipheriv("aes-128-ecb", key, null);
        const clear = Buffer.concat([decipher.update(raw), decipher.final()]);
        if (!clear.length || clear.length > channelImageMaxBytes) throw new Error();
        return clear;
      } catch {
        // Never expose the signed URL, encryption material, or lower-level messages.
        throw new Error("WEIXIN_IMAGE_UNAVAILABLE");
      }
    },
  };
}

const referenceLifetime = 10 * 60_000;
const referenceLimit = 64;
type ImageReferences = Map<string, { expiresAt: number; refs: ChannelImage[] }>;
function mediaIdentity(raw: unknown) {
  const id = string(raw);
  return id.length <= 256 && !/[\s\p{Cc}]/u.test(id) ? id : "";
}
function imageReferenceKey(senderId: string, id: string) {
  return JSON.stringify([senderId, id]);
}

// iLink can send the quoted image item itself or only its server message ID.
// In the latter case reuse only previously read media from this sender and
// connection. No saved payloads, content guessing, or extra WeChat requests.
function weixinImages(items: Packet[], senderId: string, messageId: string, signal: AbortSignal, previous: ImageReferences) {
  const now = Date.now();
  for (const [key, record] of previous) if (record.expiresAt <= now) previous.delete(key);
  const images: ChannelImage[] = [];
  const seen = new Set<string>();
  const media = (raw: unknown, keys: string[] = []) => {
    const original = packet(raw);
    const descriptor = packet(original.media);
    const url = string(descriptor.full_url) || string(descriptor.encrypt_query_param);
    if (url && seen.has(url)) return;
    if (url && url.length <= 8192) seen.add(url);
    const ref = weixinImage(raw, signal);
    images.push(keys.length ? { async load(active) {
      const bytes = await ref.load(active);
      if (bytes !== null && !active.aborted && !signal.aborted) {
        for (const id of keys) {
          const k = imageReferenceKey(senderId, id);
          const last = previous.get(k);
          if (last?.refs.includes(ref)) continue;
          previous.delete(k);
          previous.set(k, { expiresAt:Date.now() + referenceLifetime,
            refs:[...(last?.refs ?? []), ref].slice(0,channelImageLimit) });
          if (previous.size > referenceLimit) previous.delete(previous.keys().next().value!);
        }
      }
      return bytes;
    }} : ref);
  };
  for (const item of items) {
    if (images.length >= channelImageLimit) break;
    if (item.type !== 2) continue;
    media(item.image_item, [...new Set([messageId, mediaIdentity(item.msg_id)].filter(Boolean))]);
  }
  for (const item of items) {
    if (images.length >= channelImageLimit) break;
    const reference = packet(item.ref_msg);
    const quoted = packet(reference.message_item);
    if (quoted.type !== undefined && quoted.type !== 2) continue;
    const image = packet(quoted.image_item);
    const descriptor = packet(image.media);
    if (quoted.type === 2 && (string(descriptor.full_url) || string(descriptor.encrypt_query_param))) {
      media(image);
      continue;
    }
    const matched = [mediaIdentity(quoted.msg_id), mediaIdentity(reference.svr_id)]
      .filter(Boolean).map(id => previous.get(imageReferenceKey(senderId, id))).find(Boolean);
    if (matched) {
      for (const ref of matched.refs) {
        if (images.length >= channelImageLimit) break;
        if (!images.includes(ref)) images.push(ref);
      }
    } else if (quoted.type === 2) {
      // This is an explicitly advertised image, but no retrievable original
      // was supplied. Pass the unreadable marker through the normal receipt.
      images.push(weixinImage(undefined,signal));
    }
  }
  return images;
}

function weixinMessage(raw: unknown, send: (body: Packet) => Promise<void>, signal: AbortSignal, previous: ImageReferences): ChannelMessage | undefined {
  const msg = packet(raw);
  const senderId = string(msg.from_user_id);
  if (msg.message_type !== 1 || !senderId || msg.group_id || senderId === string(msg.to_user_id)) return;
  const items = Array.isArray(msg.item_list) ? msg.item_list.map(packet) : [];
  const text = items.filter(item => item.type === 1)
    .map(item => string(packet(item.text_item).text)).filter(Boolean).join("\n");
  const externalId = string(msg.message_id) || items.map(item => string(item.msg_id)).find(Boolean) || string(msg.client_id);
  const context = string(msg.context_token);
  const images = weixinImages(items, senderId, mediaIdentity(msg.message_id), signal, previous);
  if (!externalId || (!text && !images.length)) return;
  return {
    direct: true, route: JSON.stringify({senderId,context}),
    externalId, peerId: senderId, senderId, text,
    ...(images.length ? { images } : {}),
    reply: content => send(weixinReply(senderId, context, content)),
  };
}

function weixinReply(senderId: string, context: string, content: string) {
  return { msg: {
    from_user_id: "", to_user_id: senderId, client_id: randomUUID(),
    message_type: 2, message_state: 2, context_token: context || undefined,
    item_list: [{ type: 1, text_item: { text: content } }],
  } };
}

function checkResult(data: Packet) {
  const ret = Number(data.ret ?? 0);
  const error = Number(data.errcode ?? 0);
  if (ret === -14 || error === -14) throw new Error("WEIXIN_SESSION_EXPIRED");
  if (ret !== 0 || error !== 0) throw new Error("WEIXIN_API_FAILED");
}

async function poll(options: ChannelOptions): Promise<void> {
  const { signal, credentials, status } = options;
  const { token, host } = account(string(credentials.botToken));
  const references: ImageReferences = new Map();
  let cursor = options.cursor || "";
  let timeout = 40_000;
  let timeouts = 0;
  let online = false;
  const send = async (body: Packet) => {
    const response = await request(api(host) + "sendmessage", signal, headers(token), { ...body, base_info: baseInfo });
    checkResult(response);
  };
  options.restoreReply?.((route, content) => {
    const { senderId, context } = JSON.parse(route);
    return send(weixinReply(senderId, context, content));
  });
  while (!signal.aborted) {
    const start = Date.now();
    let updates: Packet;
    try {
      updates = await request(api(host) + "getupdates", signal, headers(token),
        { get_updates_buf: cursor, base_info: baseInfo }, timeout);
    } catch (error) {
      // 服务端长轮询超时并不消费游标。
      if (error instanceof Error && error.message === "CHANNEL_TIMEOUT" && ++timeouts < 3) continue;
      throw error;
    }
    timeouts = 0;
    checkResult(updates);
    if (updates.ret == null && !Array.isArray(updates.msgs) && typeof updates.get_updates_buf !== "string") throw new Error("WEIXIN_API_FAILED");
    if (updates.msgs != null && !Array.isArray(updates.msgs)) throw new Error("WEIXIN_API_FAILED");
    const next = string(updates.get_updates_buf);
    if (next.length > 32768) throw new Error("WEIXIN_CURSOR_LIMIT");
    if (!online) status("connected");
    online = true;
    const suggested = Number(updates.longpolling_timeout_ms);
    if (Number.isFinite(suggested) && suggested > 0) timeout = Math.min(90_000, Math.max(15_000, suggested + 5_000));
    for (const raw of Array.isArray(updates.msgs) ? updates.msgs : []) {
      signal.throwIfAborted();
      const message = weixinMessage(raw, send, signal, references);
      if (message) await options.receive(message);
    }
    // 整批交给主机并完成去重处理，才提交新游标。
    signal.throwIfAborted();
    if (next && next !== cursor) {
      options.saveCursor?.(next);
      cursor = next;
    }
    const pause = 300 - (Date.now() - start);
    if (pause > 0) await delay(pause, undefined, { signal });
  }
}

export const weixin: ChannelTransport = {
  id: "weixin", name: "个人微信", description: "接收个人微信发给机器人的私聊消息",
  fields: [
    { key: "botToken", label: "Bot Token", required: true, secret: true, hint: "使用微信 iLink 扫码授权获得的机器人令牌，勿填微信密码" },
  ],
  async start(options) {
    try {
      await poll(options);
    } catch (error) {
      if (options.signal.aborted) return;
      if (error instanceof Error && error.message === "WEIXIN_SESSION_EXPIRED") {
        options.status("error", "WEIXIN_SESSION_EXPIRED");
        // 官方协议要求 -14 暂停一小时；管理端重配凭据时会提前中止。
        await delay(3_600_000, undefined, { signal: options.signal }).catch(() => undefined);
        if (options.signal.aborted) return;
      }
      throw new Error("WEIXIN_CONNECTION_FAILED");
    }
  },
};
