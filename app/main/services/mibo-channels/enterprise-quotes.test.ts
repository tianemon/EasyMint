import { createCipheriv } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { enterpriseTransports } from "./enterprise-transports";
import { loadChannelImages } from "./images";
import type { ChannelMessage } from "./types";

const sockets: Socket[] = [];
class Socket extends EventEmitter {
  static OPEN = 1;
  readyState = Socket.OPEN;
  sent: string[] = [];
  constructor(_url: URL) { super(); sockets.push(this); }
  send(data: string, cb: () => void) { this.sent.push(data); cb(); }
  terminate() { this.readyState = 3; this.emit("close"); }
  ping() {}
  push(frame: object) { this.emit("message", Buffer.from(JSON.stringify(frame))); }
}
vi.mock("ws", () => ({ get default() { return Socket; } }));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRVsAAAAASUVORK5CYII=", "base64");
const image = { type: "image", mimeType: "image/png", data: png.toString("base64") };
const http = vi.fn<typeof fetch>();
const messages: ChannelMessage[] = [];
let controller: AbortController;
const load = (i: number) => loadChannelImages(messages[i].images!, controller.signal);
function start(id: string) {
  return enterpriseTransports.find(t => t.id === id)!.start({
    signal: controller.signal, credentials: { clientId: "bot", clientSecret: "secret", botId: "bot", secret: "secret" },
    receive: async message => { messages.push(message); }, status: () => {},
  });
}
beforeEach(() => {
  controller = new AbortController();
  sockets.length = messages.length = 0;
  http.mockReset();
  vi.stubGlobal("fetch", http);
});
afterEach(() => { controller.abort(); vi.unstubAllGlobals(); });

it("DingTalk delivers explicit picture and rich-text quotes without following message URLs or handling unmentioned group messages", async () => {
  http.mockResolvedValueOnce(Response.json({ endpoint:"wss://wss-open-connection.dingtalk.com/connect", ticket:"t" }));
  const task = start("dingtalk");
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  socket.emit("open");
  const send = (msgtype: string, payload: object, group = false, at = false) => socket.push({
    type:"CALLBACK",headers:{messageId:"event",topic:"/v1.0/im/bot/messages/get"},
    data:JSON.stringify({conversationType:group?"2":"1",isInAtList:at,conversationId:"room",senderId:"user",
      msgId:"m",sessionWebhook:"https://oapi.dingtalk.com/robot/sendBySession?session=a",msgtype,...payload}),
  });
  const picture = { msgType:"picture",content:JSON.stringify({downloadCode:"quoted"}) };
  send("text", {text:{content:"看看之前那张",isReplyMsg:true,repliedMsg:picture}}, true);
  send("text", {text:{content:"看看之前那张",isReplyMsg:true,repliedMsg:picture}}, true, true);
  send("richText",{content:{richText:[{text:"对比这两张"},{type:"picture",downloadCode:"inline"}],isReplyMsg:true,
    repliedMsg:{msgType:"richText",content:{richText:[{type:"picture",downloadCode:"inline"},{type:"picture",downloadCode:"previous"},{type:"audio",downloadCode:"not-picture"}]}}}});
  send("text",{text:{content:"这里没有引用",repliedMsg:picture}});
  send("text",{text:{content:"没给下载码",isReplyMsg:true,repliedMsg:{msgType:"picture",content:{pictureUrl:"https://evil.invalid/user"}}}});
  expect(messages.map(m=>m.text)).toEqual(["看看之前那张","对比这两张","这里没有引用","没给下载码"]);
  expect(messages.map(m=>m.images?.length ?? 0)).toEqual([1,2,0,1]);
  expect(http).toHaveBeenCalledTimes(1);
  http.mockResolvedValueOnce(Response.json({accessToken:"token",expireIn:7200}));
  const mediaUrl = "https://bucket.oss-cn-hangzhou.aliyuncs.com/a";
  const codes = ["quoted", "inline", "previous"];
  for (const code of codes) {
    http.mockResolvedValueOnce(Response.json({downloadUrl:mediaUrl + "/" + code})).mockResolvedValueOnce(new Response(Uint8Array.from(png)));
  }
  expect(await load(0)).toEqual([image]);
  expect(await load(1)).toEqual([image,image]);
  expect(await load(3)).toBeUndefined();
  expect(http.mock.calls.filter(([url])=>String(url).endsWith("/robot/messageFiles/download")).map(([,opts])=>JSON.parse(String(opts?.body)).downloadCode)).toEqual(codes);
  expect(http.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith(mediaUrl + "/"))).toEqual(codes.map(code => mediaUrl + "/" + code));
  expect(http.mock.calls.every(([url])=>!String(url).includes("evil.invalid"))).toBe(true);
  controller.abort(); await task;
});

it("WeCom delivers encrypted image and mixed quotes after authenticated callback, preserving current text and provider-host checks", async () => {
  const task = start("wecom");
  const socket = sockets[0];
  socket.emit("open");
  const key = Buffer.alloc(32, 7);
  const picture = (url: string) => ({ msgtype:"image",image:{url,aeskey:key.toString("base64")} });
  const inline = picture("https://wework.qpic.cn/wwpic/new");
  const quoted = picture("https://wework.qpic.cn/wwpic/old");
  const send = (msg: object) => socket.push({cmd:"aibot_msg_callback",headers:{req_id:"r"},
    body:{msgid:"m",chattype:"single",from:{userid:"user"},msgtype:"text",text:{content:"你看这个"},...msg}});
  send({quote:quoted});
  socket.push({headers:JSON.parse(socket.sent[0]).headers,errcode:0});
  send({quote:quoted});
  send({chattype:"group",chatid:"room",msgtype:"mixed",mixed:{msg_item:[inline,{msgtype:"text",text:{content:"对比两张"}}]},
    quote:{msgtype:"mixed",mixed:{msg_item:[inline,quoted,{msgtype:"text",text:{content:"旧消息"}}]}}});
  send({quote:picture("https://wework.qpic.cn.evil.invalid/u")});
  expect(messages.map(m=>m.text)).toEqual(["你看这个","对比两张","你看这个"]);
  expect(messages.map(m=>m.images?.length)).toEqual([1,2,1]);
  expect(http).not.toHaveBeenCalled();
  const cipher=createCipheriv("aes-256-cbc",key,key.subarray(0,16));
  const pad=32-png.length%32;
  cipher.setAutoPadding(false);
  const blob=Uint8Array.from(Buffer.concat([cipher.update(Buffer.concat([png,Buffer.alloc(pad,pad)])),cipher.final()]));
  for(let i=0;i<3;i++) http.mockResolvedValueOnce(new Response(blob));
  expect(await load(0)).toEqual([image]);
  expect(await load(1)).toEqual([image,image]);
  expect(await load(2)).toBeUndefined();
  expect(http.mock.calls.map(([url])=>url)).toEqual([quoted.image.url,inline.image.url,quoted.image.url]);
  expect(http.mock.calls.every(([,opts])=>opts?.redirect==="error" && !Object.keys(opts?.headers??{}).length)).toBe(true);
  controller.abort(); await task;
});
