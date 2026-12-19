import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { startFeishu } from "./enterprise-feishu";
import { decodeFrame, encodeFrame } from "./enterprise-feishu-frame";
import { loadChannelImages } from "./images";
import type { ChannelMessage } from "./types";

let socket: FakeSocket;
class FakeSocket extends EventEmitter {
  static OPEN = 1;
  readyState = FakeSocket.OPEN;
  bufferedAmount = 0;
  sent: Uint8Array[] = [];
  constructor() { super(); FakeSocket.register(this); }
  private static register(instance: FakeSocket) { socket = instance; }
  send(frame: Uint8Array, acknowledge: () => void) { this.sent.push(frame); acknowledge(); }
  terminate() { this.emit("close"); }
}
vi.mock("ws", () => ({ get default() { return FakeSocket; } }));

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRVsAAAAASUVORK5CYII=", "base64");
const expected = { type: "image", mimeType: "image/png", data: png.toString("base64") };
const imageResponse = () => new Response(new Uint8Array(png));
const post = { title: "说明", content: [[{tag:"text",text:"两张图"},{tag:"img",image_key:"img_a"},{tag:"img",image_key:"img_b"}]] };
const parent = (msg_type: string, body: object, chat_id = "oc_original", message_id = "om_parent") =>
  ({ message_id, chat_id, msg_type, body: { content: JSON.stringify(body) } });
const messageResponse = (...items: unknown[]) => Response.json({ code: 0, data: { items } });

afterEach(() => vi.unstubAllGlobals());

async function harness(provider: "feishu" | "lark") {
  const domain = provider === "feishu" ? "feishu.cn" : "larksuite.com";
  const origin = "https://open." + domain + "/open-apis/im/v1/messages/";
  const http = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 0, tenant_access_token: "fixture", expire: 7200 }))
    .mockResolvedValueOnce(Response.json({ code: 0, bot: { open_id: "bot" } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: {URL:"wss://msg-frontier."+domain+"/?service_id=42"} }));
  vi.stubGlobal("fetch", http);
  const ctrl = new AbortController(), messages: ChannelMessage[] = [];
  const running = startFeishu(provider,{credentials:{appId:"app",appSecret:"fixture"},signal:ctrl.signal,
    status:vi.fn(),receive:async m=>{messages.push(m);}});
  await vi.waitFor(()=>expect(http).toHaveBeenCalledTimes(3));
  socket.emit("open");
  function push(message: Record<string, unknown>, mention = "bot", chatType = "group") {
    const payload = { header:{event_type:"im.message.receive_v1",app_id:"app"}, event:{
      sender:{sender_type:"user",sender_id:{open_id:"sender"}},
      message:{message_type:"text",message_id:"om_reply", chat_id:"oc_original",chat_type:chatType,
        content:'{"text":"@_bot 看一下"}',mentions:[{key:"@_bot",id:{open_id:mention}}],...message},
    }};
    const frame = { seqId:"1",logId:"1",service:42,method:1,headers:new Map([["type","event"]]),
      payload:Buffer.from(JSON.stringify(payload)) };
    socket.emit("message", encodeFrame(frame));
    expect(JSON.parse(Buffer.from(decodeFrame(socket.sent.at(-1)!).payload!).toString())).toStrictEqual({code:200});
  }
  return {http, ctrl, messages, origin, push, close:async()=>{ctrl.abort();await running;}};
}

it.each(["feishu", "lark"] as const)("%s lazily resolves exact same-room quote for a real group @, with at most one lookup", async provider => {
  const f = await harness(provider);
  try {
    f.push({parent_id:"om_parent"}, "someone-else");
    expect(f.messages).toHaveLength(0);
    f.push({parent_id:"om_parent",root_id:"om_root"});
    expect(f.messages).toHaveLength(1);
    expect(f.messages[0]).toMatchObject({text:"看一下",direct:false,groupId:"oc_original",route:"om_reply"});
    expect(f.http).toHaveBeenCalledTimes(3); // receipt and ACK precede any attachment IO
    const original = parent("post", post);
    f.http.mockResolvedValueOnce(messageResponse(parent("image",{image_key:"img_not_exact"},"oc_original","om_root"),original));
    f.http.mockResolvedValueOnce(imageResponse()).mockResolvedValueOnce(imageResponse());
    await expect(loadChannelImages(f.messages[0]!.images!,f.ctrl.signal)).resolves.toEqual([expected,expected]);
    expect(f.http.mock.calls.slice(3).map(([url])=>url)).toEqual([
      f.origin+"om_parent",f.origin+"om_parent/resources/img_a?type=image",f.origin+"om_parent/resources/img_b?type=image",
    ]);
    for(const [,args] of f.http.mock.calls.slice(3))expect(args).toMatchObject({headers:{Authorization:"Bearer fixture"},redirect:"error"});
    f.http.mockResolvedValueOnce(Response.json({code:0}));
    await f.messages[0]!.reply("收到");
    expect(f.http.mock.calls.at(-1)![0]).toBe(f.origin+"om_reply/reply");
  } finally { await f.close(); }
});

it.each(["feishu", "lark"] as const)("%s keeps directly attached and quoted photos in one inbound message", async provider => {
  const f = await harness(provider);
  try {
    f.push({parent_id:"om_parent",message_type:"post",content:JSON.stringify({...post,content:[post.content[0]!.slice(0,2)]})},"other","p2p");
    expect(f.messages[0]).toMatchObject({text:"说明\n两张图",direct:true});
    f.http.mockResolvedValueOnce(imageResponse()).mockResolvedValueOnce(messageResponse(parent("image",{image_key:"img_quoted"}))).mockResolvedValueOnce(imageResponse());
    await expect(loadChannelImages(f.messages[0]!.images!,f.ctrl.signal)).resolves.toEqual([expected,expected]);
    expect(f.http.mock.calls.slice(3).map(([url])=>url)).toEqual([
      f.origin+"om_reply/resources/img_a?type=image",f.origin+"om_parent",f.origin+"om_parent/resources/img_quoted?type=image",
    ]);
  } finally { await f.close(); }
});

it("ignores an unreferenced root, invalid parent path, wrong room, denied/deleted parent and non-image replies",async()=>{
  const f=await harness("feishu");
  try {
    for(const extra of [{root_id:"om_parent"},{parent_id:"om_../../api"},{parent_id:"om_reply"}]){
      f.push(extra);
      expect(f.messages.at(-1)!.images).toBeUndefined();
    }
    expect(f.http).toHaveBeenCalledTimes(3);
    for(const response of [
      messageResponse(parent("image",{image_key:"img_wrong_room"},"oc_other")),
      messageResponse(parent("image",{image_key:"img_wrong_id"},"oc_original","om_stranger")),
      messageResponse({...parent("image",{image_key:"img_deleted"}),deleted:true}),
      messageResponse(parent("text",{text:"只是一条文字"})),
      messageResponse(parent("merge_forward",{}),parent("image",{image_key:"img_forwarded"},"oc_original","om_child")),
      Response.json({code:99991672},{status:403}),
    ]){
      f.push({parent_id:"om_parent"});
      f.http.mockResolvedValueOnce(response);
      await expect(loadChannelImages(f.messages.at(-1)!.images!,f.ctrl.signal)).resolves.toEqual([]);
    }
    const urls=f.http.mock.calls.slice(3).map(([url])=>url);
    expect(urls).toHaveLength(6);
    expect(new Set(urls)).toEqual(new Set([f.origin+"om_parent"]));
  }finally{await f.close();}
});

it("reports unreadable when the exact quoted image was disclosed but its download fails",async()=>{
  const f=await harness("lark");
  try{
    f.push({parent_id:"om_parent"});
    f.http.mockResolvedValueOnce(messageResponse(parent("image",{image_key:"img_quoted"}))).mockResolvedValueOnce(new Response(null,{status:403}));
    await expect(loadChannelImages(f.messages[0]!.images!,f.ctrl.signal)).resolves.toBeUndefined();
    expect(f.http.mock.calls.at(-1)![0]).toBe(f.origin+"om_parent/resources/img_quoted?type=image");
  }finally{await f.close();}
});

it.each(["feishu", "lark"] as const)("%s resolves provider Markdown image keys in content_v2, not URLs or code",async provider=>{
  const f=await harness(provider);
  try{
    f.push({message_type:"post",content:JSON.stringify({zh_cn:{content_v2:[
      [{tag:"md",text:"内容 ![照片](img_markdown) ![重复](img_markdown) ![外链](https://example.org/photo.png)\n\`![示例](img_inline)\`\n\`\`\`\n![示例](img_fenced)\n\`\`\`"}],
      [{tag:"img",image_key:"img_markdown"},{tag:"img",image_key:"img_block"}],
    ]}})});
    expect(f.messages[0]?.text).toContain("内容 照片 重复");
    expect(f.messages[0]?.images).toHaveLength(2);
    f.http.mockResolvedValueOnce(imageResponse()).mockResolvedValueOnce(imageResponse());
    await expect(loadChannelImages(f.messages[0]!.images!,f.ctrl.signal)).resolves.toEqual([expected,expected]);
    expect(f.http.mock.calls.slice(3).map(([url])=>url)).toEqual([
      f.origin+"om_reply/resources/img_markdown?type=image",f.origin+"om_reply/resources/img_block?type=image",
    ]);
  }finally{await f.close();}
});
