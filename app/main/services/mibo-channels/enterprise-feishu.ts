import { channelPlainText, hasNativeMarkdown } from "./reply-text";
import { feishuContent } from "./enterprise-images";
import { randomUUID } from "node:crypto";
import {channelFileName,channelImageFile,type ChannelAttachment,groupDisplayName, channelImageLimit, type ChannelImage, type ChannelMessage, type ChannelOptions } from "./types";
import { packet as object, request, string } from "./enterprise-http";
import { cachedToken, connect, gateway, parseObject } from "./enterprise-connection";
import { decodeFrame, encodeFrame, FeishuFragments } from "./enterprise-feishu-frame";

// Feishu and Lark self-built apps use the same event protocol on separate domains.
// https://github.com/larksuite/node-sdk/tree/main/ws-client
const origins = { feishu: "feishu.cn", lark: "larksuite.com" } as const;

// parent_id identifies the exact quoted message. root_id may be an unrelated
// topic opener and must not be expanded into context or used to search history.
function quotedImages(
  message: Record<string, unknown>, origin: string, authorize: () => Promise<Record<string, string>>, room: string, count: number,
): ChannelImage[] {
  const parent = string(message.parent_id);
  if (!/^om_[a-zA-Z0-9_-]{1,253}$/u.test(parent) || parent === message.message_id || count <= 0) return [];
  let lookup: Promise<readonly ChannelImage[]> | undefined;
  async function read(signal: AbortSignal): Promise<readonly ChannelImage[]> {
    const response = await request(origin + "/open-apis/im/v1/messages/" + parent, signal, await authorize(), undefined, 5_000);
    if (response.code !== 0) return [];
    const items = object(response.data).items;
    if (!Array.isArray(items)) return [];
    const original = items.map(object).find(row => row.message_id === parent && row.chat_id === room);
    if (!original || original.deleted === true || (original.msg_type !== "image" && original.msg_type !== "post")) return [];
    return feishuContent({
      message_id: parent, message_type: original.msg_type, content: object(original.body).content,
    }, origin, authorize).images ?? [];
  }
  return Array.from({ length: count }, (_, i) => ({
    async load(signal: AbortSignal) {
      signal.throwIfAborted();
      // Looking up a reply is optional until its image is verified. A bot may
      // receive the reply event without having permission to read its parent.
      const refs = await (lookup ??= read(signal).catch(() => []));
      signal.throwIfAborted();
      return refs[i] ? refs[i].load(signal) : null;
    },
  }));
}

function messageFrom(
  event: Record<string, unknown>,
  appId: string,
  botId: string,
  origin: string, authorize: () => Promise<Record<string, string>>,
  respond: (messageId: string, text: string,signal?:AbortSignal,file?:ChannelAttachment) => Promise<void>,
  receiveOrdinary?: ChannelOptions["receiveOrdinaryGroup"],
): ChannelMessage | undefined {
  const header = object(event.header);
  if (header.event_type !== "im.message.receive_v1" || header.app_id !== appId) return;
  const body = object(event.event);
  const sender = object(body.sender);
  const message = object(body.message);
  if (sender.sender_type !== "user") return;
  const senderId = string(object(sender.sender_id).open_id);
  const externalId = string(message.message_id);
  const peerId = string(message.chat_id);
  if (!senderId || senderId === botId || !externalId || !peerId) return;
  if (message.chat_type !== "p2p" && message.chat_type !== "group") return;
  // Subscribing to all group messages is possible; never treat someone else's @ as a request.
  const botKeys = Array.isArray(message.mentions) ? message.mentions.map(object)
    .filter(mention => object(mention.id).open_id === botId)
    .map(mention => string(mention.key)).filter(Boolean) : [];
  const ordinary = message.chat_type === "group" && !botKeys.length;
  if (ordinary && !receiveOrdinary?.(peerId)) return;
  const content = feishuContent(message, origin, authorize);
  let text = content.text;
  for (const key of botKeys) text = text.replaceAll(key, " ");
  text = text.trim();
  const attached = content.images ?? [];
  const images = [...attached, ...quotedImages(message, origin, authorize, peerId, channelImageLimit - attached.length)];
  if (!text && !images.length&&!content.files?.length) return;
  return {
    ...(ordinary ? {groupMentioned: false as const} : {}),
    direct: message.chat_type === "p2p", groupId: message.chat_type === "group" ? peerId : undefined,
    images: images.length ? images : undefined,files:content.files,route:externalId,externalId,peerId,senderId,text,
    reply:(text,active,file)=>respond(externalId,text,active,file),
  };
}

function pingSeconds(value: unknown, fallback: number): number {
  return typeof value === "number" && value >= 5 && value <= 600 ? value : fallback;
}

export async function startFeishu(id: keyof typeof origins, options: ChannelOptions): Promise<void> {
  const { credentials: { appId, appSecret }, signal } = options;
  const origin = "https://open." + origins[id];
  const token = cachedToken(async () => {
    const result = await request(origin + "/open-apis/auth/v3/tenant_access_token/internal", signal, {}, {
      app_id: appId, app_secret: appSecret,
    }, 10_000);
    if (result.code !== 0) throw new Error("Invalid app credentials");
    return { token: string(result.tenant_access_token), seconds: Number(result.expire) };
  });
  const authorization = async () => ({ Authorization: "Bearer " + await token() });
  options.resolveGroupName?.(async (chatId, caller) => {
    if (!/^oc_[a-zA-Z0-9_-]{1,253}$/u.test(chatId)) return;
    const active = AbortSignal.any([signal, caller]);
    active.throwIfAborted();
    const response = await request(origin + "/open-apis/im/v1/chats/" + encodeURIComponent(chatId),
      active, await authorization(), undefined, 5_000);
    if (response.code !== 0) return;
    return groupDisplayName(object(response.data).name);
  });
  const info = await request(origin + "/open-apis/bot/v3/info", signal, await authorization());
  const botId = string(object(info.bot).open_id);
  if (info.code !== 0 || !botId) throw new Error("Missing bot identity");

  const result = await request(origin + "/callback/ws/endpoint", signal, { locale: "zh" }, {
    AppID: appId, AppSecret: appSecret,
  });
  const data = object(result.data);
  if (result.code !== 0) throw new Error("Endpoint unavailable");
  const url = gateway(data.URL, origins[id]);
  const serviceId = url.searchParams.get("service_id");
  if (!serviceId || !/^\d{1,10}$/.test(serviceId)) throw new Error("Invalid service ID");
  const fragments = new FeishuFragments();
  let interval = pingSeconds(object(data.ClientConfig).PingInterval, 120);

  const respond = async (messageId:string,text:string,cancel?:AbortSignal,file?:ChannelAttachment) => {
    const active=cancel?AbortSignal.any([signal,cancel]):signal;
    active.throwIfAborted();
    const endpoint = origin + "/open-apis/im/v1/messages/" + encodeURIComponent(messageId) + "/reply";
    const uuid=randomUUID();
    const headers=await authorization();
    const msg=async(msg_type:"post"|"text"|"image"|"file", content:object)=>request(endpoint,active,headers,
      {msg_type,content:JSON.stringify(content),uuid},10_000,msg_type==="post"?400:undefined);
    if(file){
      const name=channelFileName(file.name);
      if(!file.bytes.length||file.bytes.length>30*1024*1024)throw Error("CHANNEL_FILE_FAILED");
      const image=channelImageFile(file)&&file.bytes.length<=10*1024*1024;
      const kind=image?"image":"file";
      const form=new FormData();
      if(image)form.set("image_type","message");
      else{form.set("file_type","stream");form.set("file_name",name)}
      form.set(kind,new Blob([Uint8Array.from(file.bytes)]),name);
      const uploaded=await request(origin+"/open-apis/im/v1/"+kind+"s",active,headers,form)
        .catch(()=>{throw Error("CHANNEL_FILE_FAILED")});
      const key=string(object(uploaded.data)[kind+"_key"]);
      if(uploaded.code!==0||!key)throw Error("CHANNEL_FILE_FAILED");
      const receipt=await msg(kind,{[kind+"_key"]:key});
      if(receipt.code!==0||!string(object(receipt.data).message_id))throw Error("Feishu did not acknowledge attachment");
      return;
    }
    // Both platforms accept Markdown in post/md at this same reply endpoint. Do
    // not turn model-authored special tags into actual platform mentions.
    const literal=text.replace(/<(?=\/?at\b)/gi,"＜");
    if(hasNativeMarkdown(text)) {
      const posted=await msg("post",{[id==="feishu"?"zh_cn":"en_us"]:{content:[[{tag:"md",text:literal}]]}});
      if(posted.code===0)return;
      const details=JSON.stringify([posted.error,posted.ext,posted.msg]);
      // 230001 may be unrelated to content. Only the documented format
      // rejection is eligible; timeout/permission/unknown never resends.
      if(posted.code!==230001||!/invalid message content|validate content fail|content format|markdown parse|invalid message type/i.test(details))
        throw new Error("Feishu declined reply");
    }
    const posted=await msg("text",{text:channelPlainText(literal)});
    if(posted.code!==0)throw new Error("Feishu declined reply");
  };
  options.restoreReply?.(respond);
  return connect(options, url, io => ({
    open: io.ready,
    heartbeat() {
      io.send(encodeFrame({
        seqId: "0", logId: "0", service: Number(serviceId), method: 0, headers: new Map([["type", "ping"]]),
      }));
      return interval * 1000;
    },
    message(bytes) {
      const frame = decodeFrame(bytes);
      const type = frame.headers.get("type");
      if (frame.method === 0 && type === "pong" && frame.payload) {
        interval = pingSeconds(parseObject(Buffer.from(frame.payload).toString()).PingInterval, interval);
        return;
      }
      if (frame.method !== 1 || type !== "event") return;
      const payload = fragments.join(frame);
      if (!payload) return;
      const started = Date.now();
      const event = parseObject(Buffer.from(payload).toString("utf8"));
      const message = messageFrom(event, appId, botId, origin, authorization, respond, options.receiveOrdinaryGroup);
      if (message) io.receive(message);
      frame.headers.set("biz_rt", String(Date.now() - started));
      io.send(encodeFrame({ ...frame, payload: Buffer.from(JSON.stringify({ code: event.header ? 200 : 500 })) }));
    },
  }));
}
