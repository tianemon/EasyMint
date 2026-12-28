import { randomUUID, createCipheriv } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MiBoChannelManager } from "./manager";
import { loadChannelImages } from "./images";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelSupersededError, type ChannelMessage, type GroupNameLookup } from "./types";
import { decodeFrame, encodeFrame, type FeishuFrame } from "./enterprise-feishu-frame";
import { enterpriseTransports } from "./enterprise-transports";

const sockets: FakeSocket[] = [];
class FakeSocket extends EventEmitter {
  static OPEN = 1;
  readyState = FakeSocket.OPEN;
  sent: (Buffer | string)[] = [];
  ping = vi.fn();
  bufferedAmount = 0;
  terminate = vi.fn(() => { this.readyState = 3; this.emit("close"); });
  constructor(readonly url: URL) { super(); sockets.push(this); }
  send(data: Uint8Array | string, cb: () => void) {
    this.sent.push(typeof data === "string" ? data : Buffer.from(data));
    cb();
  }
  sendEvent(event: object) { this.emit("message", Buffer.from(JSON.stringify(event))); }
  json(index: number) { return JSON.parse(String(this.sent[index])); }
}
vi.mock("ws", () => ({ get default() { return FakeSocket; } }));

const http = vi.fn<typeof fetch>();
const mockResponse = (value: object) => http.mockResolvedValueOnce(Response.json(value));
const statuses = vi.fn();
const messages: ChannelMessage[] = [];
let controller: AbortController;

function start(id: string, resolveGroupName?: (lookup: GroupNameLookup) => void, receiveOrdinaryGroup?: (id: string) => boolean) {
  return enterpriseTransports.find(t => t.id === id)!.start({
    signal: controller.signal,
    credentials: { appId: "cli_demo", appSecret: "secret", botId: "bot", secret: "secret",
      clientId: "id", clientSecret: "secret" },
    status: statuses, resolveGroupName, receiveOrdinaryGroup,
    // Simulate a slow model to ensure transport ACK does not await generation.
    receive(message) { messages.push(message); return new Promise(() => {}); },
  });
}

beforeEach(() => {
  controller = new AbortController();
  sockets.length = messages.length = 0;
  statuses.mockReset();
  http.mockReset();
  vi.stubGlobal("fetch", http);
});
afterEach(() => {
  controller.abort();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mockFeishu(domain: string) {
  mockResponse({ code: 0, tenant_access_token: "token", expire: 7200 });
  mockResponse({ code: 0, bot: { open_id: "bot" } });
  mockResponse({ code: 0, data: { URL: "wss://msg-frontier." + domain + "/ws/v2?service_id=42",
    ClientConfig: { PingInterval: 5 } } });
}

function eventFrame(payload: Uint8Array, index = 0, count = 1): FeishuFrame {
  return {
    seqId: "18446744073709551614", logId: "1609007199254740993", service: 42, method: 1,
    headers: new Map([["type", "event"], ["sum", String(count)], ["seq", String(index)], ["message_id", "delivery1"]]),
    payload,
  };
}
const feishuEvent = (sender = "user", at = "bot", chatType = "group") => Buffer.from(JSON.stringify({
  header: { event_type: "im.message.receive_v1", app_id: "cli_demo" },
  event: {
    sender: { sender_type: sender, sender_id: { open_id: "sender" } },
    message: {
      message_type: "text", message_id: "om_42", chat_id: "oc_id", chat_type: chatType,
      content: JSON.stringify({ text: "@_user_1 你好" }), mentions: [{ id: { open_id: at }, key: "@_user_1" }],
    },
  },
}));

describe("MiBo enterprise channels (mocked transports only)", () => {
  it.each([["feishu","feishu.cn"], ["lark","larksuite.com"]])(
    "%s uses the corresponding tenant and fails quietly when group metadata is unavailable", async (id, domain) => {
      mockFeishu(domain);
      let lookup!: GroupNameLookup;
      const task = start(id, value => { lookup = value; });
      try {
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        await expect(lookup("oc_bad/path", controller.signal)).resolves.toBeUndefined();
        mockResponse({ code: 0, data: { name: " 产品群 " } });
        expect(await lookup("oc_id", controller.signal)).toBe("产品群");
        expect(http).toHaveBeenCalledTimes(4);
        expect(http.mock.lastCall?.[0]).toBe("https://open." + domain + "/open-apis/im/v1/chats/oc_id");
        expect(http.mock.lastCall?.[1]).toMatchObject({ method: "GET", headers: { Authorization: "Bearer token" }, redirect: "error" });
        mockResponse({ code: 99991672, data: { name: "不可用" } });
        await expect(lookup("oc_id", controller.signal)).resolves.toBeUndefined();
      } finally { controller.abort(); await task; }
    },
  );

  it.each([["feishu", "feishu.cn"], ["lark", "larksuite.com"]])(
    "%s uses signed-in bot identity, ACKs fragmented messages and replies to the original message", async (id, domain) => {
      mockFeishu(domain);
      const task = start(id);
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      const socket = sockets[0];
      socket.emit("open");
      const heartbeat = decodeFrame(socket.sent[0] as Buffer);
      expect(heartbeat.headers.get("type")).toBe("ping");
      expect(heartbeat.service).toBe(42);
      const bytes = feishuEvent();
      const part = Math.floor(bytes.length / 2);
      socket.emit("message", encodeFrame(eventFrame(bytes.subarray(part), 1, 2)));
      socket.emit("message", encodeFrame(eventFrame(bytes.subarray(part), 1, 2)));
      expect(messages).toHaveLength(0);
      socket.emit("message", encodeFrame(eventFrame(bytes.subarray(0, part), 0, 2)));
      const ack = decodeFrame(socket.sent[1] as Buffer);
      expect(ack).toMatchObject({ seqId: "18446744073709551614", logId: "1609007199254740993" });
      expect(JSON.parse(Buffer.from(ack.payload!).toString())).toEqual({ code: 200 });
      socket.emit("message", encodeFrame(eventFrame(feishuEvent("app"))));
      socket.emit("message", encodeFrame(eventFrame(feishuEvent("user", "other"))));
      expect(messages).toHaveLength(1);
      expect(enterpriseTransports.find(t => t.id === id)?.supportsGroups).toBe(true);
      expect(messages[0]).toMatchObject({ direct: false, groupId: "oc_id" });
      socket.emit("message", encodeFrame(eventFrame(feishuEvent("user", "other", "unknown"))));
      socket.emit("message", encodeFrame(eventFrame(feishuEvent("user", "other", "p2p"))));
      expect(messages).toHaveLength(2);
      expect(messages[1]?.direct).toBe(true);
      expect(messages[1]?.groupId).toBeUndefined();
      expect(messages[0]).toMatchObject({ externalId: "om_42", senderId: "sender", peerId: "oc_id", text: "你好" });
      mockResponse({ code: 0 });
      await messages[0].reply("收到");
      expect(http.mock.calls.map(([url]) => url)).toEqual([
        "https://open." + domain + "/open-apis/auth/v3/tenant_access_token/internal",
        "https://open." + domain + "/open-apis/bot/v3/info",
        "https://open." + domain + "/callback/ws/endpoint",
        "https://open." + domain + "/open-apis/im/v1/messages/om_42/reply",
      ]);
      expect(JSON.parse(String(http.mock.calls[3][1]?.body))).toMatchObject({ content: '{"text":"收到"}', msg_type: "text" });
      controller.abort();
      await task;
      expect(socket.terminate).toHaveBeenCalledOnce();
    });

  it.each([["feishu","feishu.cn","zh_cn"],["lark","larksuite.com","en_us"]])(
    "%s sends native rich Markdown on the original authenticated reply",async(id,domain,locale)=>{
      mockFeishu(domain);
      const task=start(id);
      try{
        await vi.waitFor(()=>expect(sockets).toHaveLength(1));
        sockets[0].emit("open");
        sockets[0].emit("message",encodeFrame(eventFrame(feishuEvent())));
        const markdown="# 汇总\n\n- **完成**\n\n| A | B |\n|---|---|\n| 1 | 2 |";
        mockResponse({code:0});
        await messages[0].reply(markdown);
        const [url,call]=http.mock.lastCall!;
        expect(url).toBe("https://open."+domain+"/open-apis/im/v1/messages/om_42/reply");
        expect(call?.headers).toMatchObject({Authorization:"Bearer token"});
        const request=JSON.parse(String(call?.body));
        expect(request.msg_type).toBe("post");
        expect(JSON.parse(request.content)).toEqual({[locale]:{content:[[{tag:"md",text:markdown}]]}});
      }finally{controller.abort();await task;}
    });

  it.each(["format-rejected","unrelated-invalid","ambiguous-network","permission"] as const)(
    "Feishu only falls back once for a definitively rejected rich-text format (%s)",async scenario=>{
      mockFeishu("feishu.cn");
      const task=start("feishu");
      try{
        await vi.waitFor(()=>expect(sockets).toHaveLength(1));
        sockets[0].emit("open");
        sockets[0].emit("message",encodeFrame(eventFrame(feishuEvent())));
        const first=()=>{
          if(scenario==="ambiguous-network")http.mockRejectedValueOnce(new Error("timeout"));
          else http.mockResolvedValueOnce(Response.json(scenario==="permission"?{code:230017}:
            {code:230001,error:{details:scenario==="format-rejected"?"invalid message content: validate content fail":"invalid chat_id"}},
          {status:400}));
        };
        first();
        if(scenario==="format-rejected") {
          mockResponse({code:0});
          await messages[0].reply("## 标题\n\n**可读内容**");
          expect(http).toHaveBeenCalledTimes(5);
          const [a,b]=http.mock.calls.slice(3);
          expect(b[0]).toBe(a[0]);
          const original=JSON.parse(String(a[1]?.body)),fallback=JSON.parse(String(b[1]?.body));
          expect(fallback).toEqual({msg_type:"text",uuid:original.uuid,content:JSON.stringify({text:"标题\n\n可读内容"})});
        } else {
          await expect(messages[0].reply("**原始回复**")).rejects.toThrow();
          expect(http).toHaveBeenCalledTimes(4);
        }
      }finally{controller.abort();await task;}
    });

  it.each([["feishu","feishu.cn"], ["lark","larksuite.com"]])(
    "%s admits ordinary events only in the selected room and uses the original message reply endpoint", async (id, domain) => {
      mockFeishu(domain);
      const task = start(id, undefined, chatId => chatId === "oc_id");
      try {
        await vi.waitFor(() => expect(sockets).toHaveLength(1));
        const socket = sockets[0]!;
        socket.emit("open");
        const otherRoom = Buffer.from(feishuEvent("user","other").toString().replace("oc_id","oc_other"));
        socket.emit("message",encodeFrame(eventFrame(otherRoom)));
        socket.emit("message",encodeFrame(eventFrame(feishuEvent("app","other"))));
        socket.emit("message",encodeFrame(eventFrame(feishuEvent("user","other"))));
        expect(messages).toMatchObject([{groupId:"oc_id",groupMentioned:false,externalId:"om_42"}]);
        mockResponse({code:0});
        await messages[0]!.reply("reply");
        expect(http.mock.lastCall?.[0]).toBe("https://open." + domain + "/open-apis/im/v1/messages/om_42/reply");
      } finally { controller.abort(); await task; }
    });

  it("DingTalk acknowledges ping and callbacks independently, refuses echoes and off-domain webhooks", async () => {
    mockResponse({ endpoint: "wss://wss-open-connection.dingtalk.com:443/connect", ticket: "a&b" });
    const task = start("dingtalk");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    expect(socket.url.searchParams.get("ticket")).toBe("a&b");
    socket.emit("open");
    expect(statuses).toHaveBeenLastCalledWith("connecting");
    socket.sendEvent({ type: "SYSTEM", headers: { topic: "ping", messageId: "ping1" }, data: "pulse" });
    expect(socket.json(0)).toMatchObject({ code: 200, data: "pulse" });
    const webhook = "https://oapi.dingtalk.com/robot/sendBySession?session=abc";
    const push = (extra = {}) => socket.sendEvent({
      type: "CALLBACK", headers: { messageId: "delivery", topic: "/v1.0/im/bot/messages/get" },
      data: JSON.stringify({ senderId: "sender", chatbotUserId: "bot", conversationType: "1", conversationId: "peer", conversationTitle:"private title",
        msgtype: "text", text: { content: "hi" }, msgId: "msg", sessionWebhook: webhook, ...extra }),
    });
    push();
    expect(statuses).toHaveBeenLastCalledWith("connected");
    expect(socket.json(1)).toEqual({ code: 200, message: "OK",
      headers: { messageId: "delivery", contentType: "application/json" }, data: '{"response":"OK"}' });
    push({ senderId: "bot" });
    push({ conversationType: "2", isInAtList: false });
    push({ msgId: "bad", sessionWebhook: "https://oapi.dingtalk.com.evil.example/robot/sendBySession?a=1" });
    push({ msgId: "expired", sessionWebhookExpiredTime: Date.now() - 10_000 });
    expect(messages).toHaveLength(1);
    expect(enterpriseTransports.find(t => t.id === "dingtalk")?.supportsGroups).toBe(true);
    expect(messages[0]?.direct).toBe(true);
    expect(messages[0]?.groupId).toBeUndefined();
    push({ conversationType: "2", isInAtList: true, conversationId: "" });
    push({ conversationType: "2", isInAtList: true, conversationId: "cid+/=", senderNick: "A\nB", conversationTitle: " 群\u202e名称 " });
    expect(messages).toHaveLength(2);
    expect(messages[0]?.groupDisplayName).toBeUndefined();
    expect(messages[1]).toMatchObject({ direct: false, groupId: "cid+/=", peerId: "cid+/=", senderDisplayName: "A B", groupDisplayName:"群 名称" });
    expect(http).toHaveBeenCalledOnce();
    mockResponse({ accessToken: "reply-token", expireIn: 7200 });
    mockResponse({ errcode: 0 });
    await messages[0].reply("hello");
    expect(http).toHaveBeenLastCalledWith(webhook, expect.objectContaining({
      redirect: "error", body: JSON.stringify({ msgtype: "text", text: { content: "hello" } }),
    }));
    const markdown = "## 状态\n\n**完成**\n\n- 项目 A\n\n`x+y`";
    mockResponse({ errcode: 0 });
    await messages[1].reply(markdown);
    expect(http).toHaveBeenLastCalledWith(webhook, expect.objectContaining({
      headers: expect.objectContaining({ "x-acs-dingtalk-access-token": "reply-token" }),
      redirect: "error", body: JSON.stringify({ msgtype: "markdown", markdown: { title: "MiBo", text: markdown } }),
    }));
    expect(http.mock.calls.filter(([url]) => url === webhook)).toHaveLength(2);
    mockResponse({ errcode: 42, errmsg: "不支持 Markdown 消息类型" });
    mockResponse({ errcode: 0 });
    await messages[0].reply("**完成**");
    expect(http.mock.calls.filter(([url]) => url === webhook).slice(-2).map(([,req]) => JSON.parse(String(req?.body))))
      .toEqual([{ msgtype: "markdown", markdown: { title: "MiBo", text: "**完成**" } }, { msgtype: "text", text: { content: "完成" } }]);
    let attempts=http.mock.calls.length;
    mockResponse({ errcode: 300001, errmsg: "session 不存在" });
    await expect(messages[0].reply(markdown)).rejects.toThrow("DingTalk declined reply");
    expect(http.mock.calls).toHaveLength(attempts + 1);
    attempts=http.mock.calls.length;
    http.mockRejectedValueOnce(new Error("connection lost after enqueue"));
    await expect(messages[0].reply(markdown)).rejects.toThrow("Platform request failed");
    expect(http.mock.calls).toHaveLength(attempts + 1);
    controller.abort();
    await task;
  });

  it("DingTalk reports connected only once Stream confirms registration", async () => {
    mockResponse({ endpoint: "wss://wss-open-connection.dingtalk.com/connect", ticket: "demo" });
    const task = start("dingtalk");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    socket.emit("open");
    socket.sendEvent({ type: "SYSTEM", headers: { topic: "CONNECTED" } });
    expect(statuses).toHaveBeenLastCalledWith("connecting");
    socket.sendEvent({ type: "SYSTEM", headers: { topic: "REGISTERED" } });
    expect(statuses).toHaveBeenLastCalledWith("connected");
    controller.abort();
    await task;
  });

  it("WeCom waits for auth and confirms the exact reply by request id", async () => {
    const task = start("wecom");
    const socket = sockets[0];
    socket.emit("open");
    const sub = socket.json(0);
    expect(sub).toMatchObject({ cmd: "aibot_subscribe", body: { bot_id: "bot", secret: "secret" } });
    const push = (user: string) => socket.sendEvent({ cmd: "aibot_msg_callback", headers: { req_id: "request" },
      body: { msgid: "1", aibotid: "bot", msgtype: "text", text: { content: "go" }, chattype: "single", from: { userid: user } } });
    push("sender");
    expect(messages).toHaveLength(0);
    socket.sendEvent({ headers: sub.headers, errcode: 0 });
    expect(statuses).toHaveBeenLastCalledWith("connected");
    push("bot");
    push("sender");
    expect(messages).toHaveLength(1);
    expect(enterpriseTransports.find(t => t.id === "wecom")?.supportsGroups).toBe(true);
    expect(messages[0]?.direct).toBe(true);
    expect(messages[0]?.groupId).toBeUndefined();
    const group = { msgid: "2", chattype: "group", from: { userid: "sender" }, msgtype: "text", text: { content: "hi" } };
    for (const chatid of [undefined, "room"]) {
      socket.sendEvent({ cmd: "aibot_msg_callback", headers: { req_id: "group" }, body: { ...group, chatid } });
    }
    expect(messages).toHaveLength(2);
    expect(messages[0]?.groupDisplayName).toBeUndefined();
    expect(messages[1]).toMatchObject({ direct: false, groupId: "room", peerId: "room", senderId: "sender" });
    const reply = messages[0].reply("好的");
    expect(socket.json(2)).toMatchObject({ cmd: "aibot_respond_msg", headers: { req_id: "request" },
      body: { msgtype: "stream", stream: { content: "好的", finish: true } } });
    socket.sendEvent({ headers: { req_id: "request" }, errcode: 0 });
    await reply;
    const markdown = "## 状态\n\n**完成**\n\n- 项目 A\n\n`x+y`";
    const formatted = messages[1].reply(markdown);
    expect(socket.json(3)).toEqual({ cmd: "aibot_respond_msg", headers: { req_id: "group" },
      body: { msgtype: "stream", stream: { id: expect.any(String), content: markdown, finish: true } } });
    socket.sendEvent({ headers: { req_id: "group" }, errcode: 0 });
    await formatted;
    const failed = messages[0].reply("bad");
    socket.sendEvent({ headers: { req_id: "request" }, errcode: 10, errmsg: "private" });
    await expect(failed).rejects.toThrow("not acknowledged");
    controller.abort();
    await task;
  });

  it("stops WeCom retries when another device takes over this bot", async () => {
    const task = start("wecom");
    const socket = sockets[0];
    socket.emit("open");
    socket.sendEvent({ headers: socket.json(0).headers, errcode: 0 });
    socket.sendEvent({ cmd: "aibot_event_callback", headers: { req_id: "event" },
      body: { msgtype: "event", event: { eventtype: "disconnected_event" } } });
    await expect(task).rejects.toBeInstanceOf(ChannelSupersededError);
    expect(socket.terminate).toHaveBeenCalledOnce();
    expect(messages).toHaveLength(0);
  });

  it("fails closed on an invalid stream URL without exposing the short-lived ticket", async () => {
    mockResponse({ endpoint: "wss://dingtalk.com.evil.example/", ticket: "SENSITIVE" });
    await expect(start("dingtalk")).rejects.toThrow("无法连接平台，请检查凭据、机器人设置和网络");
    expect(sockets).toHaveLength(0);
    expect(JSON.stringify(statuses.mock.calls)).not.toContain("SENSITIVE");
  });

  it("aborts before socket creation, terminates half-open connections and times out silent peers", async () => {
    controller.abort();
    await start("wecom");
    expect(sockets).toHaveLength(0);
    controller = new AbortController();
    const handshaking = start("wecom");
    controller.abort();
    await handshaking;
    expect(sockets[0].terminate).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    controller = new AbortController();
    const running = start("wecom");
    const socket = sockets[1];
    socket.emit("open");
    const timedOut = expect(running).rejects.toThrow("无法连接平台");
    await vi.advanceTimersByTimeAsync(16_000);
    await timedOut;
    expect(socket.terminate).toHaveBeenCalledOnce();
  });
});

describe("Enterprise image ingress (synthetic platform frames, no live network)", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRVsAAAAASUVORK5CYII=", "base64");
  const expected = [{ type: "image", mimeType: "image/png", data: png.toString("base64") }];
  const load = (index: number) => loadChannelImages(messages[index].images!, controller.signal);
  const media = (bytes = png) => http.mockResolvedValueOnce(new Response(new Uint8Array(bytes)));

  it.each([["feishu", "feishu.cn"], ["lark", "larksuite.com"]])("%s resolves direct images and mentioned rich posts by message ID only", async (id, domain) => {
    mockFeishu(domain);
    const task = start(id);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    socket.emit("open");
    const send = (kind: string, content: object, chat = "p2p", mention = "bot") => {
      const raw = JSON.parse(feishuEvent("user", mention, chat).toString());
      Object.assign(raw.event.message, { message_type: kind, content: JSON.stringify(content) });
      socket.emit("message", encodeFrame(eventFrame(Buffer.from(JSON.stringify(raw)))));
    };
    send("image", { image_key: "img_direct" });
    const post = { zh_cn: { title: "标题", content: [[{ tag: "text", text: "看看" }, { tag: "img", image_key: "img_group" }]] } };
    send("post", post, "group", "someone-else");
    send("post", post, "group");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ direct: true, text: "" });
    expect(messages[0]?.groupDisplayName).toBeUndefined();
    expect(messages[1]).toMatchObject({ direct: false, text: "标题\n看看", groupId: "oc_id" });
    expect(http).toHaveBeenCalledTimes(3);
    for (const [i, key] of ["img_direct", "img_group"].entries()) {
      media();
      expect(await load(i)).toEqual(expected);
      expect(http).toHaveBeenLastCalledWith("https://open." + domain + "/open-apis/im/v1/messages/om_42/resources/" + key + "?type=image",
        expect.objectContaining({ headers: { Authorization: "Bearer token" }, redirect: "error" }));
    }
    send("image", { image_key: "img_../../invalid" });
    expect(await load(2)).toBeUndefined();
    send("image", { image_key: "img_pending" });
    controller.abort();
    expect(await load(3)).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(5);
    await task;
  });

  it("DingTalk resolves downloadCode only, with no token forwarded to the temporary URL", async () => {
    mockResponse({ endpoint: "wss://wss-open-connection.dingtalk.com/connect", ticket: "abc" });
    const task = start("dingtalk");
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    socket.emit("open");
    const send = (msgtype: string, content: unknown, conversationType = "1", isInAtList = false) => socket.sendEvent({
      type: "CALLBACK", headers: { messageId: "event", topic: "/v1.0/im/bot/messages/get" },
      data: JSON.stringify({ conversationType, isInAtList, conversationId: "room", senderId: "s", msgId: "m",
        sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=a", msgtype, content }),
    });
    send("picture", { downloadCode: "single" });
    send("picture", { downloadCode: "not-for-us" }, "2");
    send("richText", JSON.stringify({ richText: [{ text: "看图" }, { downloadCode: "mixed" }] }), "2", true);
    send("picture", { pictureUrl: "https://evil.invalid/u" });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ text: "", direct: true });
    expect(messages[1]).toMatchObject({ text: "看图", groupId: "room" });
    expect(await load(2)).toBeUndefined();
    expect(http).toHaveBeenCalledOnce();
    mockResponse({ accessToken: "secret", expireIn: 7200 });
    for (const [i, downloadCode] of ["single", "mixed"].entries()) {
      const downloadUrl = "https://bucket.oss-cn-hangzhou.aliyuncs.com/temporary";
      mockResponse({ downloadUrl });
      media();
      expect(await load(i)).toEqual(expected);
      expect(http).toHaveBeenCalledWith("https://api.dingtalk.com/v1.0/robot/messageFiles/download",
        expect.objectContaining({ body: JSON.stringify({ downloadCode, robotCode: "id" }) }));
      expect(http).toHaveBeenLastCalledWith(downloadUrl, expect.objectContaining({ headers: {}, redirect: "error" }));
    }
    mockResponse({ downloadUrl: "https://169.254.169.254/" });
    expect(await load(0)).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(7);
    controller.abort();
    await task;
  });

  it("WeCom requires authenticated callbacks, encrypted image and mixed content with checked PKCS#7 padding", async () => {
    const task = start("wecom");
    const socket = sockets[0];
    socket.emit("open");
    const key = Buffer.alloc(32, 7);
    const url = "https://wework.qpic.cn/wwpic/example/0";
    const image = { msgtype: "image", image: { url, aeskey: key.toString("base64") } };
    const push = (event: object) => socket.sendEvent({ cmd: "aibot_msg_callback", headers: { req_id: "req" },
      body: { msgid: "m", chattype: "single", from: { userid: "user" }, ...event } });
    push(image);
    socket.sendEvent({ headers: socket.json(0).headers, errcode: 0 });
    push(image);
    push({ msgtype: "mixed", chattype: "group", chatid: "room",
      mixed: { msg_item: [image, { msgtype: "text", text: { content: "hi" } }] } });
    push({ ...image, image: { ...image.image, url: "https://wework.qpic.cn.evil.invalid/file" } });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatchObject({ direct: true, text: "" });
    expect(messages[1]).toMatchObject({ text: "hi", groupId: "room" });
    expect(await load(2)).toBeUndefined();
    expect(http).not.toHaveBeenCalled();
    const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const n = 32 - png.length % 32;
    const encrypted = Buffer.concat([cipher.update(Buffer.concat([png, Buffer.alloc(n, n)])), cipher.final()]);
    for (const index of [0, 1]) {
      media(encrypted);
      expect(await load(index)).toEqual(expected);
      expect(http).toHaveBeenLastCalledWith(url, expect.objectContaining({ headers: {}, redirect: "error" }));
    }
    encrypted[encrypted.length - 17] ^= n;
    media(encrypted);
    expect(await load(0)).toBeUndefined();
    controller.abort();
    await task;
  });
});

it("never downloads media for disabled accounts, denied users, or stale sockets after disable", async () => {
  const root = mkdtempSync(join(tmpdir(), "mibo-image-guard-"));
  const instanceId = randomUUID();
  const owner = { clientId: "desktop", canManage: () => true };
  const answer = vi.fn();
  const manager = new MiBoChannelManager(root, instanceId, enterpriseTransports, answer, vi.fn(), vi.fn());
  try {
    manager.start();
    const draft = { instanceId, id: "feishu", revision: 0, enabled: true,
      values: { appId: "cli_demo", appSecret: "fixture" }, allowedSenders: ["alice"] };
    expect(http).not.toHaveBeenCalled();
    mockFeishu("feishu.cn");
    manager.save(draft, owner);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    socket.emit("open");
    const push = (user: string) => {
      const raw = JSON.parse(feishuEvent().toString());
      raw.event.sender.sender_id.open_id = user;
      Object.assign(raw.event.message, { chat_type:"p2p",message_id: "om_" + user, message_type: "image", content: '{"image_key":"img_1"}' });
      socket.emit("message", encodeFrame(eventFrame(Buffer.from(JSON.stringify(raw)))));
    };
    push("notAllowed");
    await new Promise(resolve => setImmediate(resolve));
    expect(manager.read(owner).channels.find(c => c.id === "feishu")?.groupChat?.lastGroupId).toBeUndefined();
    manager.save({ ...draft, revision: 1, enabled: false }, owner);
    push("alice");
    await new Promise(resolve => setImmediate(resolve));
    expect(http).toHaveBeenCalledTimes(3);
    expect(answer).not.toHaveBeenCalled();
  } finally {
    await manager.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([["feishu","feishu.cn"],["lark","larksuite.com"]])("%s handles direct files via exact tenant endpoints and the original reply ID",async(id,domain)=>{
  mockFeishu(domain);
  const task=start(id);
  try{
    await vi.waitFor(()=>expect(sockets).toHaveLength(1));
    const socket=sockets[0],bytes=Buffer.from("校对原稿");
    socket.emit("open");
    const envelope=JSON.parse(feishuEvent("user","bot","p2p").toString());
    envelope.event.message.message_type="file";
    envelope.event.message.content=JSON.stringify({file_key:"file_v2_demo",file_name:"行程.md",file_size:bytes.length});
    socket.emit("message",encodeFrame(eventFrame(Buffer.from(JSON.stringify(envelope)))));
    const dm=messages[0];
    expect(dm.direct).toBe(true);
    expect(http).toHaveBeenCalledTimes(3);
    http.mockResolvedValueOnce(new Response(Uint8Array.from(bytes)));
    const original=await dm.files![0].load(controller.signal);
    expect(original).toEqual(bytes);
    const api="https://open."+domain+"/open-apis/im/v1/";
    expect(http.mock.lastCall?.[0]).toBe(api+"messages/om_42/resources/file_v2_demo?type=file");
    mockResponse({code:0,data:{file_key:"file_v2_uploaded"}});
    mockResponse({code:0,data:{message_id:"om_delivered"}});
    await dm.reply("",controller.signal,{name:"行程.md",bytes:original});
    expect(http.mock.calls[4][0]).toBe(api+"files");
    const form=http.mock.calls[4][1]?.body as FormData;
    expect(form.get("file_name")).toBe("行程.md");
    expect(form.get("file_type")).toBe("stream");
    expect(Buffer.from(await (form.get("file") as Blob).arrayBuffer())).toEqual(bytes);
    expect(http.mock.lastCall?.[0]).toBe(api+"messages/om_42/reply");
    expect(JSON.parse(String(http.mock.lastCall?.[1]?.body))).toMatchObject({msg_type:"file",content:JSON.stringify({file_key:"file_v2_uploaded"})});
    mockResponse({code:1234});
    await expect(dm.reply("",controller.signal,{name:"失败.md",bytes})).rejects.toThrow("CHANNEL_FILE_FAILED");
    expect(http.mock.calls).toHaveLength(7);
  }finally{controller.abort();await task}
});

it("WeCom downloads a direct document and confirms multipart media on the callback, not the upload",async()=>{
 const task=start("wecom");
 try{
  await vi.waitFor(()=>expect(sockets).toHaveLength(1));
  const socket=sockets[0];
  socket.emit("open");
  socket.sendEvent({headers:socket.json(0).headers,errcode:0});
  const key=Buffer.alloc(32,15),data=Buffer.alloc(512*1024+14,7),padding=32-data.length%32;
  const enc=createCipheriv("aes-256-cbc",key,key.subarray(0,16));enc.setAutoPadding(false);
  const encrypted=Buffer.concat([enc.update(Buffer.concat([data,Buffer.alloc(padding,padding)])),enc.final()]);
  socket.sendEvent({cmd:"aibot_msg_callback",headers:{req_id:"work-file"},body:{
    msgtype:"file",file:{url:"https://wwfile.work.weixin.qq.com/doc",aeskey:key.toString("base64")},
    msgid:"id",chattype:"single",from:{userid:"alice"}
  }});
  const dm=messages[0],ref=dm.files![0];
  expect(http).not.toHaveBeenCalled();
  http.mockResolvedValueOnce(new Response(Uint8Array.from(encrypted),{headers:{"Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent("草稿.md")}}));
  const bytes=await ref.load(controller.signal);
  expect(ref.name).toBe("草稿.md");
  expect(Buffer.compare(data,bytes)).toBe(0);
  const send=dm.reply("",controller.signal,{name:ref.name,bytes});
  let index=socket.sent.length-1;
  function ack(cmd:string,body:object){
    const frame=socket.json(index++);
    expect(frame.cmd).toBe(cmd);
    socket.sendEvent({headers:frame.headers,errcode:0,body});
    return frame;
  }
  expect(ack("aibot_upload_media_init",{upload_id:"upload"}).body).toMatchObject({filename:ref.name,total_size:bytes.length,total_chunks:2});
  const chunks:Buffer[]=[];
  for(let n=0;n<2;n++){
    await Promise.resolve();
    const frame=ack("aibot_upload_media_chunk",{});
    expect(frame.body.chunk_index).toBe(n);
    chunks.push(Buffer.from(frame.body.base64_data,"base64"));
  }
  expect(Buffer.compare(Buffer.concat(chunks),data)).toBe(0);
  await Promise.resolve();
  ack("aibot_upload_media_finish",{media_id:"result"});
  await Promise.resolve();
  expect(ack("aibot_respond_msg",{})).toMatchObject({headers:{req_id:"work-file"},body:{msgtype:"file",file:{media_id:"result"}}});
  await send;
 }finally{controller.abort();await task}
});

it("only resolves a DingTalk file download through a private authorized download code",async()=>{
 const {dingContent}=await import("./enterprise-images");
 const body={conversationType:"1",msgtype:"file",content:{downloadCode:"not-for-the-model",fileName:"行程.md"}};
 const token=vi.fn(async()=>"test-token");
 const msg=dingContent(body,"client",token);
 expect(dingContent({...body,conversationType:"2"},"client",token).files).toBeUndefined();
 expect(token).not.toHaveBeenCalled();
 expect(JSON.stringify(msg)).not.toContain("not-for-the-model");
 mockResponse({downloadUrl:"https://bucket.oss-cn-hangzhou.aliyuncs.com/temporary"});
 http.mockResolvedValueOnce(new Response("sample"));
 expect(Buffer.from(await msg.files![0].load(controller.signal)).toString()).toBe("sample");
 expect(http.mock.lastCall?.[1]?.headers).toEqual({});
 mockResponse({downloadUrl:"https://not.example.com/redirect"});
 await expect(msg.files![0].load(controller.signal)).rejects.toThrow();
 expect(http).toHaveBeenCalledTimes(3);
});
