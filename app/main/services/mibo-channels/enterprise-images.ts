import { createDecipheriv } from "node:crypto";
import { channelImageLimit, channelImageMaxBytes, type ChannelImage } from "./types";
import { packet, request, string } from "./enterprise-http";
import { parseObject } from "./enterprise-connection";

type Body = Record<string, unknown>;
type Incoming = { text: string; images?: ChannelImage[] };
type Loader = ChannelImage["load"];
const invalid = () => new Error("Channel image unavailable");
function parts(text: string, images: ChannelImage[]): Incoming {
  return images.length ? { text: text.trim(), images } : { text: text.trim() };
}

// Only the fixed Lark/Feishu API gets a bearer token. CDN requests have no credentials,
// never follow redirects, and are bounded even on chunked or decompressed responses.
async function readImage(url: URL, signal: AbortSignal, headers: Record<string, string> = {}, extra = 0) {
  try {
    signal.throwIfAborted();
    const limit = channelImageMaxBytes + extra;
    const res = await fetch(url.href, { signal, headers, redirect: "error", credentials: "omit" });
    if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > limit) {
      await res.body?.cancel();
      throw invalid();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > limit) throw invalid();
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, size);
  } catch { throw invalid(); }
}

function mediaUrl(raw: unknown, provider: "ding" | "wecom") {
  let url: URL;
  try { url = new URL(string(raw)); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) throw invalid();
  const h = url.hostname;
  const trusted = provider === "ding"
    ? h.endsWith(".dingtalk.com") || h.endsWith(".alicdn.com") || /^[a-z0-9.-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(h)
    : h === "wework.qpic.cn" || h === "wwcdn.weixin.qq.com" ||
      h === "wwfile.work.weixin.qq.com" || h === "wwmedia.weixin.qq.com";
  if (!trusted) throw invalid();
  return url;
}

// https://github.com/larksuite/openclaw-lark/blob/main/src/messaging/converters/post.ts
export function feishuContent(message: Body, origin: string, authorize: () => Promise<Record<string, string>>): Incoming {
  const body = parseObject(string(message.content));
  const id = string(message.message_id);
  const images: ChannelImage[] = [];
  const seen = new Set<string>();
  function image(key: string) {
    if (images.length >= channelImageLimit || seen.has(key)) return;
    seen.add(key);
    images.push({ async load(signal) {
      signal.throwIfAborted();
      if (!/^[a-zA-Z0-9_-]{1,256}$/.test(id) || !/^img_[a-zA-Z0-9_-]{1,512}$/.test(key)) throw invalid();
      const url = new URL(origin + "/open-apis/im/v1/messages/" + id + "/resources/" + key + "?type=image");
      return readImage(url, signal, await authorize());
    } });
  }
  function nativeMarkdown(value: string): string {
    // The official adapter represents uploaded images in content_v2 Markdown
    // with image keys. Code samples and external URLs are not attachments.
    return value.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[^`\n]*`)|!\[([^\]\n]*)\]\((img_[a-zA-Z0-9_-]{1,512})\)/gu,
      (whole, code, alt: string, key: string, offset: number) => {
        if (code || value[offset - 1] === "\\" || value[offset - 1] === "!") return whole;
        image(key);
        return alt;
      });
  }
  if (message.message_type === "text") return parts(string(body.text), images);
  if (message.message_type === "image") image(string(body.image_key));
  if (message.message_type !== "post") return parts("", images);
  const post = [body, body.zh_cn, body.en_us, ...Object.values(body)].map(packet)
    .find(x => Array.isArray(x.content_v2) || Array.isArray(x.content));
  if (!post) return parts("", images);
  const lines = [string(post.title)];
  const rows = Array.isArray(post.content_v2) && post.content_v2.length ? post.content_v2 : post.content;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(row)) continue;
    let line = "";
    for (const item of row.map(packet)) {
      if (item.tag === "img") image(string(item.image_key));
      else if (item.tag === "md" && typeof item.text === "string") line += nativeMarkdown(item.text);
      else if (["text", "a", "code_block"].includes(string(item.tag)) && typeof item.text === "string") line += item.text;
    }
    lines.push(line);
  }
  return parts(lines.join("\n"), images);
}

// https://open.dingtalk.com/document/orgapp/receive-message.md
// https://github.com/DingTalk-Real-AI/dingtalk-openclaw-connector/blob/main/src/core/message-handler.ts
export function dingContent(body: Body, clientId: string, token: () => Promise<string>): Incoming {
  const images: ChannelImage[] = [];
  const used = new Set<string>();
  const unpack = (raw: unknown) => typeof raw === "string" ? parseObject(raw) : packet(raw);
  const data = unpack(body.msgtype === "text" ? body.text : body.content);
  function image(item: Body) {
    const downloadCode = string(item.downloadCode);
    if (images.length >= channelImageLimit || (downloadCode && used.has(downloadCode))) return;
    if (downloadCode) used.add(downloadCode);
    // Only the bot's authorized download endpoint resolves picture references.
    images.push({ async load(signal) {
      signal.throwIfAborted();
      if (!downloadCode || downloadCode.length > 8192) throw invalid();
      const result = await request("https://api.dingtalk.com/v1.0/robot/messageFiles/download", signal,
        { "x-acs-dingtalk-access-token": await token() }, { downloadCode, robotCode: clientId }, 10_000);
      return readImage(mediaUrl(result.downloadUrl, "ding"), signal);
    } });
  }
  function richText(items: unknown, readText: boolean): string {
    if (!Array.isArray(items)) return "";
    let text = "";
    for (const item of items.map(packet)) {
      if (typeof item.text === "string" && item.type !== "skill" && item.msgType !== "skill" && !item.skillData && readText) text += item.text;
      const type = item.type ?? item.msgType;
      if (type === "picture" || (!type && (item.downloadCode || item.pictureUrl))) image(item);
    }
    return text;
  }
  let text = "";
  if (body.msgtype === "text") text = string(data.content);
  if (body.msgtype === "picture") image(data);
  if (body.msgtype === "richText") text = richText(data.richText ?? packet(body.richText).richTextList, true);
  // One explicitly quoted message in the authenticated callback, never a history lookup.
  if ((body.msgtype === "text" || body.msgtype === "richText") && data.isReplyMsg === true) {
    const quote = packet(data.repliedMsg), content = unpack(quote.content);
    if (quote.msgType === "picture") image(content);
    if (quote.msgType === "richText") richText(content.richText, false);
  }
  return parts(text, images);
}

// https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/crypto.ts
function wecomImage(image: Body): Loader {
  const { url, aeskey } = image;
  return async signal => {
    const encoded = string(aeskey);
    if (!/^[a-zA-Z0-9+/]{43}=?$/.test(encoded)) throw invalid();
    const key = Buffer.from(encoded, "base64");
    const bytes = await readImage(mediaUrl(url, "wecom"), signal, {}, 32);
    if (!bytes.length || bytes.length % 32) throw invalid();
    const decipher = createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(bytes), decipher.final()]);
    const n = plain[plain.length - 1]!;
    if (n < 1 || n > 32 || !plain.subarray(-n).every(b => b === n)) throw invalid();
    return plain.subarray(0, -n);
  };
}

// https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/types/message.ts
export function wecomContent(body: Body): Incoming {
  const images: ChannelImage[] = [];
  const used = new Set<string>();
  const lines: string[] = [];
  function collect(message: Body, readText: boolean) {
    const mixed = packet(message.mixed).msg_item;
    const items = message.msgtype === "mixed" && Array.isArray(mixed) ? mixed.map(packet) : [message];
    for (const item of items) {
      if (readText && item.msgtype === "text") lines.push(string(packet(item.text).content));
      if (item.msgtype !== "image" || images.length >= channelImageLimit) continue;
      const image = packet(item.image);
      const url = string(image.url);
      if (url && used.has(url)) continue;
      if (url) used.add(url);
      images.push({ load: wecomImage(image) });
    }
  }
  collect(body, true);
  collect(packet(body.quote), false);
  return parts(lines.join("\n"), images);
}
