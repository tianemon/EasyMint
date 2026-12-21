import { dingContent, wecomContent } from "./enterprise-images";
import { randomUUID } from "node:crypto";
import { ChannelSupersededError, groupDisplayName, type ChannelOptions, type ChannelTransport } from "./types";
import { packet as object, request, string } from "./enterprise-http";
import { cachedToken, connect, gateway, parseObject, run } from "./enterprise-connection";
import { startFeishu } from "./enterprise-feishu";
import { channelPlainText, hasNativeMarkdown } from "./reply-text";

// https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs/blob/main/src/constants.ts
// https://github.com/DingTalk-Real-AI/dingtalk-openclaw-connector/blob/main/src/services/messaging/send.ts
const dingApi = "https://api.dingtalk.com/v1.0";
const dingTopic = "/v1.0/im/bot/messages/get";

function senderLabel(value: unknown) {
  const label = string(value).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ").trim();
  return Array.from(label).slice(0, 64).join("").trim() || undefined;
}

function sessionWebhook(raw: unknown): string | undefined {
  try {
    const url = new URL(string(raw));
    // Never follow an arbitrary callback or send the app token to an arbitrary URL.
    if (url.origin !== "https://oapi.dingtalk.com" || url.username || url.password ||
        url.pathname !== "/robot/sendBySession" || !url.search || url.hash) return;
    return url.href;
  } catch { return; }
}

async function startDingTalk(options: ChannelOptions) {
  const { credentials: { clientId, clientSecret }, signal } = options;
  const stream = await request(dingApi + "/gateway/connections/open", signal, { Accept: "application/json" }, {
    clientId, clientSecret, ua: "EasyMint/MiBo", subscriptions: [
      { type: "SYSTEM", topic: "ping" }, { type: "SYSTEM", topic: "disconnect" },
      { type: "CALLBACK", topic: dingTopic },
    ],
  });
  const ticket = string(stream.ticket);
  if (!ticket) throw new Error("No Stream ticket");
  const url = gateway(stream.endpoint, "dingtalk.com");
  url.searchParams.set("ticket", ticket);
  const token = cachedToken(async () => {
    const result = await request(dingApi + "/oauth2/accessToken", signal, {}, { appKey: clientId, appSecret: clientSecret }, 10_000);
    return { token: string(result.accessToken), seconds: Number(result.expireIn) };
  });
  const respond = async (webhook: string, expiresAt: number, content: string) => {
    const active = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    async function send(body: object) {
      active.throwIfAborted();
      if (expiresAt && expiresAt <= Date.now()) throw new Error("DingTalk reply unavailable");
      const accessToken = await token();
      if (expiresAt && expiresAt <= Date.now()) throw new Error("DingTalk reply unavailable");
      return request(webhook, active, { "x-acs-dingtalk-access-token": accessToken }, body, 10_000);
    }
    const plain = () => send({ msgtype: "text", text: { content: channelPlainText(content) } });
    if (!hasNativeMarkdown(content)) {
      if ((await plain()).errcode !== 0) throw new Error("DingTalk declined reply");
      return;
    }
    const result = await send({ msgtype: "markdown", markdown: { title: "MiBo", text: content } });
    if (result.errcode === 0) return;
    // Retry only a specific business rejection of the format, not an
    // unconfirmed HTTP reply, lost connection, expired route or rate limit.
    const reason = string(result.errmsg).slice(0, 256);
    if (typeof result.errcode !== "number" || !Number.isSafeInteger(result.errcode) ||
      !/(?:markdown|msgtype|message[ _-]?type|消息类型|消息格式)/iu.test(reason) ||
      !/(?:unsupported|not supported|invalid|不支持|无效|不合法|非法)/iu.test(reason) ||
      (await plain()).errcode !== 0) throw new Error("DingTalk declined reply");
  };
  options.restoreReply?.(async (route, content) => {
    const data = JSON.parse(route);
    const webhook = sessionWebhook(data.webhook);
    if (!webhook) throw new Error("Invalid DingTalk reply route");
    await respond(webhook, data.expiresAt, content);
  });
  return connect(options, url, io => ({
    // A successful WS handshake alone does not mean Stream registered our subscriptions.
    heartbeat() { io.ping(); return 30_000; },
    message(bytes) {
      const frame = parseObject(bytes.toString("utf8"));
      const headers = object(frame.headers);
      const { topic, messageId } = headers;
      if (frame.type === "SYSTEM") {
        if (topic === "REGISTERED") return io.ready();
        if (topic === "ping" || topic === "disconnect") {
          io.send({ code: 200, headers, message: "OK", data: frame.data }, topic === "disconnect" ? io.fail : undefined);
        }
        return;
      }
      if (frame.type !== "CALLBACK" || topic !== dingTopic || !string(messageId)) return;
      const body = parseObject(string(frame.data));
      const ack = () => io.send({
        code: 200, headers: { contentType: "application/json", messageId },
        message: "OK", data: JSON.stringify({ response: "OK" }),
      });
      if (!string(body.msgId) || !string(body.senderId) || !string(body.conversationId)) return ack();
      io.ready();
      if (body.senderId === body.chatbotUserId) return ack();
      if (body.conversationType !== "1" && !(body.conversationType === "2" && body.isInAtList === true)) return ack();
      const webhook = sessionWebhook(body.sessionWebhook);
      const expiresAt = Number(body.sessionWebhookExpiredTime);
      if (!webhook || (expiresAt && expiresAt <= Date.now())) return ack();
      io.receive({
        groupId: body.conversationType === "2" ? string(body.conversationId) : undefined,
        groupDisplayName: body.conversationType === "2" ? groupDisplayName(body.conversationTitle) : undefined,
        senderDisplayName: body.conversationType === "2" ? senderLabel(body.senderNick) : undefined,
        direct: body.conversationType === "1", route: JSON.stringify({ webhook, expiresAt }),
        externalId: string(body.msgId), peerId: string(body.conversationId),
        senderId: string(body.senderId), ...dingContent(body, clientId, token),
        reply: content => respond(webhook, expiresAt, content),
      });
      // The synchronous receive prefix commits before ACK; never wait for model generation.
      ack();
    },
  }));
}

// https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/ws.ts
// https://github.com/WecomTeam/aibot-node-sdk#replystream-详细说明
// WeCom auth, heartbeats and reply acknowledgements all arrive over the same socket.
// stream.content renders Markdown natively without changing the callback command.
async function startWeCom(options: ChannelOptions) {
  const { credentials: { botId, secret } } = options;
  const subscribe = "aibot_subscribe_" + randomUUID();
  const pending = new Map<string, (success: boolean) => void>();
  let authenticated = false;
  let pingId = "";
  return connect(options, new URL("wss://openws.work.weixin.qq.com"), io => ({
    open() {
      io.send({ cmd: "aibot_subscribe", headers: { req_id: subscribe }, body: { bot_id: botId, secret } });
    },
    heartbeat() {
      pingId = "ping_" + randomUUID();
      io.send({ cmd: "ping", headers: { req_id: pingId } });
      return 30_000;
    },
    cleanup() { for (const settle of pending.values()) settle(false); },
    message(bytes) {
      const frame = parseObject(bytes.toString("utf8"));
      const body = object(frame.body);
      // Another active client superseded this session. An automatic retry would kick it off.
      if (frame.cmd === "aibot_event_callback" && object(body.event).eventtype === "disconnected_event") {
        return io.fail(new ChannelSupersededError());
      }
      const reqId = string(object(frame.headers).req_id);
      if (!reqId) return;
      if (!frame.cmd) {
        if (reqId === subscribe && !authenticated) {
          if (frame.errcode !== 0) return io.fail();
          authenticated = true;
          io.ready();
        } else if (reqId === pingId) {
          if (frame.errcode !== 0) io.fail();
        } else {
          pending.get(reqId)?.(frame.errcode === 0);
        }
        return;
      }
      if (!authenticated) return;
      if (frame.cmd !== "aibot_msg_callback") return;
      if (body.chattype !== "single" && body.chattype !== "group") return;
      const senderId = string(object(body.from).userid);
      if (senderId === botId || senderId === body.aibotid) return;
      io.receive({
        groupId: body.chattype === "group" ? string(body.chatid) : undefined,
        direct: body.chattype === "single", externalId: string(body.msgid), senderId,
        peerId: body.chattype === "group" ? string(body.chatid) : senderId,
        ...wecomContent(body),
        reply(content) {
          return new Promise<void>((resolve, reject) => {
            if (pending.has(reqId) || pending.size >= 128) return reject(new Error("WeCom reply busy"));
            const settle = (ok: boolean) => {
              clearTimeout(timer);
              pending.delete(reqId);
              if (ok) resolve();
              else reject(new Error("WeCom reply not acknowledged"));
            };
            const timer = setTimeout(() => settle(false), 10_000);
            pending.set(reqId, settle);
            try {
              io.send({
                cmd: "aibot_respond_msg", headers: { req_id: reqId },
                body: { msgtype: "stream", stream: { id: randomUUID(), content, finish: true } },
              });
            } catch { settle(false); }
          });
        },
      });
    },
  }));
}

const field = (key: string, label: string, secret = false) => ({ key, label, secret, required: true });

function feishuTransport(id: "feishu" | "lark"): ChannelTransport {
  return {
    id, supportsGroups: true, supportsOrdinaryGroups: true, name: id === "feishu" ? "飞书" : "Lark",
    description: "自建应用启用机器人，使用长连接订阅接收消息事件",
    fields: [field("appId", "App ID"), field("appSecret", "App Secret", true)],
    start: run(options => startFeishu(id, options)),
  };
}

export const enterpriseTransports: ChannelTransport[] = [
  feishuTransport("feishu"),
  {
    id: "dingtalk", supportsGroups: true, name: "钉钉", description: "为应用机器人启用 Stream 模式",
    fields: [field("clientId", "Client ID"), field("clientSecret", "Client Secret", true)],
    start: run(startDingTalk),
  },
  {
    id: "wecom", supportsGroups: true, name: "企业微信", description: "创建智能机器人，选择 API 模式下的长连接",
    fields: [field("botId", "Bot ID"), field("secret", "Secret", true)],
    start: run(startWeCom),
  },
  feishuTransport("lark"),
];
