import type { EventEmitter } from "node:events";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { qq } from "./personal-qq";
import type { ChannelMessage } from "./types";

const render=vi.hoisted(()=>vi.fn(async(_tex:string)=>Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1mQAAAAASUVORK5CYII=","base64")));
vi.mock("./formula-png",()=>({renderChannelFormula:render}));
const sockets=vi.hoisted(()=>[] as (EventEmitter&{readyState:number})[]);
vi.mock("ws",async()=>{
  const {EventEmitter}=await import("node:events");
  return {default:class extends EventEmitter{
    static OPEN=1;
    readyState=1;
    constructor(){super();sockets.push(this);}
    send(_data:string){}
    terminate(){this.readyState=3;this.emit("close");}
  }};
});
const web=vi.fn<typeof fetch>();
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
const body=(i:number)=>JSON.parse(String(web.mock.calls[i]?.[1]?.body));
const md="## 示例\n\n这是 **重点**，公式 $x^2$";
const plain="示例\n\n这是 重点，公式 $x^2$";
let stop:()=>Promise<void>;
beforeEach(()=>{render.mockClear();web.mockReset();sockets.length=0;vi.stubGlobal("fetch",web);});
afterEach(async()=>{await stop?.();vi.restoreAllMocks();vi.unstubAllGlobals();});

async function ready(){
  const incoming=vi.fn(async(_message:ChannelMessage)=>{});
  const controller=new AbortController();
  const captureRestore=vi.fn();
  web.mockResolvedValueOnce(json({access_token:"test-token",expires_in:"7200"}))
     .mockResolvedValueOnce(json({url:"wss://api.sgroup.qq.com/websocket"}));
  const running=qq.start({credentials:{appId:"test",appSecret:"test"},signal:controller.signal,receive:incoming,status:()=>{},restoreReply:captureRestore});
  stop=async()=>{controller.abort();await running;};
  await vi.waitFor(()=>expect(sockets).toHaveLength(1));
  const emit=(object:unknown)=>sockets[0]!.emit("message",Buffer.from(JSON.stringify(object)));
  emit({op:10,d:{heartbeat_interval:30_000}});
  emit({op:0,t:"READY",s:1,d:{user:{id:"test-bot"},session_id:"test-session"}});
  return {captureRestore,inbound:(scope:"private"|"group",id:string,room="room",timestamp:string|null=new Date().toISOString())=>{
    emit({op:0,t:scope==="group"?"GROUP_AT_MESSAGE_CREATE":"C2C_MESSAGE_CREATE",s:2,d:{
      author:scope==="group"?{member_openid:"sender"}:{user_openid:"sender"},group_openid:scope==="group"?room:undefined,
      id,content:"请格式化",timestamp,
    }});
    const target=incoming.mock.calls.at(-1)?.[0];
    if(!target||target.externalId!==id)throw new Error("Missing QQ event");
    return target;
  }};
}

describe("QQ Markdown outbound",()=>{
  it.each(["private","group"] as const)("native %s uses just one passive Markdown request then preserves the sequence",async scope=>{
    const {inbound}=await ready(), message=inbound(scope,"m1");
    const path="https://api.sgroup.qq.com/v2/"+(scope==="group"?"groups/room":"users/sender")+"/messages";
    web.mockResolvedValueOnce(json({id:"md1"})).mockResolvedValueOnce(json({id:"text1"}));
    await message.reply(md);
    await message.reply("普通正文");
    expect(web.mock.calls.slice(2).map(row=>row[0])).toEqual([path,path]);
    expect(web.mock.calls[2]?.[1]).toMatchObject({redirect:"error",headers:{Authorization:"QQBot test-token"}});
    expect(body(2)).toEqual({markdown:{content:md},msg_type:2,msg_id:"m1",msg_seq:1});
    expect(body(3)).toEqual({content:"普通正文",msg_type:0,msg_id:"m1",msg_seq:2});
  });

  it.each([
    ["SDK permission code",{code:40034090},403],
    ["literal provider denial",{code:50056,err_code:40034012,message:"不允许发送原生 markdown"},400],
  ] as const)("%s falls back once with the identical passive address and message sequence",async(_kind,receipt,status)=>{
    const {inbound}=await ready();
    web.mockResolvedValueOnce(json(receipt,status)).mockResolvedValueOnce(json({id:"fallback"}))
       .mockResolvedValueOnce(json({id:"same-group-plain"})).mockResolvedValueOnce(json({id:"different-group-md"}));
    await inbound("group","one").reply(md);
    await inbound("group","two").reply(md);
    await inbound("group","three","other").reply(md);
    expect(web.mock.calls.slice(2).map(row=>row[0])).toEqual([
      ...Array(3).fill("https://api.sgroup.qq.com/v2/groups/room/messages"),
      "https://api.sgroup.qq.com/v2/groups/other/messages",
    ]);
    expect(body(2)).toMatchObject({msg_type:2,msg_id:"one",msg_seq:1});
    expect(body(3)).toEqual({content:plain,msg_type:0,msg_id:"one",msg_seq:1});
    expect(body(4)).toEqual({content:plain,msg_type:0,msg_id:"two",msg_seq:1});
    expect(body(5)).toMatchObject({msg_type:2,msg_id:"three",msg_seq:1});
  });

  it.each([
    [403,{code:0}],[409,{code:40034090}],[429,{code:40034090}],[500,{code:40034090}],
    [200,{code:0}],[200,{id:"contradictory",code:40034090}],[400,{code:40034012,message:"unknown"}],
  ])("never replays ambiguous or unrelated failure (%s %j)",async(status,receipt)=>{
    const {inbound}=await ready();
    web.mockResolvedValueOnce(json(receipt,status));
    await expect(inbound("private","one").reply(md)).rejects.toThrow();
    expect(web.mock.calls).toHaveLength(3);
  });

  it("never replays a transport failure or falls back when the passive window expires",async()=>{
    const {inbound}=await ready();
    web.mockRejectedValueOnce(new Error("unconfirmed transport"));
    await expect(inbound("private","one").reply(md)).rejects.toThrow();
    const stamp=Date.now(), two=inbound("private","two","room",new Date(stamp).toISOString());
    web.mockImplementationOnce(async()=>{
      vi.spyOn(Date,"now").mockReturnValue(stamp+3_600_001);
      return json({code:40034090},400);
    });
    await expect(two.reply(md)).rejects.toThrow("QQ_SEND_FAILED");
    expect(web.mock.calls).toHaveLength(4);
  });

  it.each(["private","group"] as const)("keeps an original %s reply eligible after five minutes, up to Tencent's actual expiry",async scope=>{
    const {inbound}=await ready();
    const stamp=Date.now();
    const older=inbound(scope,"older","room",new Date(stamp-10*60_000).toISOString());
    const expired=inbound(scope,"expired","room",new Date(stamp-61*60_000).toISOString());
    web.mockResolvedValueOnce(json({id:"still-valid"}));
    await expect(older.reply("还在有效期")).resolves.toBeUndefined();
    expect(body(2)).toMatchObject({content:"还在有效期",msg_id:"older",msg_seq:1});
    await expect(expired.reply("超时")).rejects.toThrow("QQ_SEND_FAILED");
    expect(web.mock.calls).toHaveLength(3);
  });

  it("plain fallback preserves a formula, never embeds an image, and does not change restored pairing acknowledgments",async()=>{
    const {inbound,captureRestore}=await ready();
    web.mockResolvedValueOnce(json({id:"plain-formula"}))
       .mockResolvedValueOnce(json({id:"safe-alt"}))
       .mockResolvedValueOnce(json({id:"pairing"}));
    await inbound("private","one","room",null).reply(md);
    await inbound("private","two").reply("**提示**：![说明](https://public.invalid/figure.png)");
    await captureRestore.mock.calls[0]?.[0](JSON.stringify({senderId:"sender",externalId:"one"}),"配对完成");
    expect(body(2)).toEqual({content:plain,msg_type:0,msg_id:"one",msg_seq:1});
    expect(body(3)).toEqual({content:"提示：说明",msg_type:0,msg_id:"two",msg_seq:1});
    expect(body(4)).toEqual({content:"配对完成",msg_type:0,msg_id:"one",msg_seq:1});
    expect(web.mock.calls.slice(2).every(([url])=>String(url).endsWith("/messages"))).toBe(true);
  });
});

describe("QQ displayed formulas (ordered native reply)",()=>{
  const raw="$$\nx^2+1\n$$";
  const sample="## 前文\n\n"+raw+"\n\n**结论**";
  const textReceipt=(id:string)=>json({id});
  const mediaReceipt=(file_info:string)=>json({file_info,ttl:10});
  it.each(["private","group"] as const)("sends original plaintext formula before native media with Markdown prose (%s)",async scope=>{
    const {inbound}=await ready();
    web.mockResolvedValueOnce(textReceipt("prefix")).mockResolvedValueOnce(textReceipt("literal"))
       .mockImplementationOnce(async (_url, request)=>{
         const payload=JSON.parse(String(request?.body));
         // Match Tencent's real binary-upload rule, not a permissive happy-path fixture.
         return payload.file_name==="mibo-formula.png"
           ?mediaReceipt("native")
           :json({message:"file_name required for binary upload"},400);
       }).mockResolvedValueOnce(textReceipt("png")).mockResolvedValueOnce(textReceipt("suffix"));
    await inbound(scope,"formula").reply(sample);
    const base="https://api.sgroup.qq.com/v2/"+(scope==="group"?"groups/room":"users/sender");
    expect(web.mock.calls.slice(2).map(([url])=>url)).toEqual([base+"/messages",base+"/messages",base+"/files",base+"/messages",base+"/messages"]);
    expect(body(2)).toMatchObject({msg_type:2,msg_id:"formula",msg_seq:1,markdown:{content:expect.stringContaining("## 前文")}});
    expect(body(3)).toEqual({msg_type:0,msg_id:"formula",msg_seq:2,content:expect.stringContaining(raw)});
    expect(body(4)).toEqual({file_type:1,file_name:"mibo-formula.png",file_data:(await render.mock.results[0]?.value)?.toString("base64"),srv_send_msg:false});
    expect(body(5)).toEqual({content:" ",msg_type:7,msg_id:"formula",msg_seq:3,media:{file_info:"native"}});
    expect(body(6)).toMatchObject({msg_type:2,msg_id:"formula",msg_seq:4,markdown:{content:expect.stringContaining("**结论**")}});
    expect(render).toHaveBeenCalledTimes(1);
  });

  const displayed=(names:readonly string[])=>names.map(name=>"$$\n"+name+"^2 = 1\n$$");
  const complete=(names:readonly string[])=>"## 原始标题\n\n"+displayed(names).join("\n\n说明 **保持**\n\n")+"\n\n最后一句不能丢。";
  const outbound=()=>web.mock.calls.flatMap(([url],i)=>String(url).endsWith("/messages")?[body(i)]:[]);
  const acceptReplies=()=>{
    let text=0, files=0;
    web.mockImplementation(async url=>String(url).endsWith("/files")?mediaReceipt("file"+(++files)):textReceipt("message"+(++text)));
  };

  it("fits three display images and complete source in four replies to a QQ group",async()=>{
    const {inbound}=await ready(), message=inbound("group","three");
    const content=complete(["a","b","c"]);
    acceptReplies();
    await message.reply(content);
    const sends=outbound();
    expect(sends.map(x=>[x.msg_type,x.msg_seq])).toEqual([[0,1],[7,2],[7,3],[7,4]]);
    expect(sends[0]).toEqual({content,msg_type:0,msg_id:"three",msg_seq:1});
    expect(sends.slice(1).map(x=>x.media.file_info)).toEqual(["file1","file2","file3"]);
    expect(render.mock.calls.map(([tex])=>tex)).toEqual(["a^2 = 1","b^2 = 1","c^2 = 1"]);
    await message.reply("还有一条");
    expect(outbound().at(-1)).toEqual({content:"还有一条",msg_type:0,msg_id:"three",msg_seq:5});
  });

  it.each([["group",5],["private",4]] as const)
  ("reserves one full text slot and fills only actual remaining %s QQ slots",async(scope,budget)=>{
    const {inbound}=await ready(), message=inbound(scope,"budget"), names=["a","b","c","d","e","f"];
    const content=complete(names);
    acceptReplies();
    await message.reply(content);
    const sends=outbound();
    expect(sends.map(x=>x.msg_seq)).toEqual(Array.from({length:budget},(_,i)=>i+1));
    expect(sends.map(x=>x.msg_type)).toEqual([0,...Array(budget-1).fill(7)]);
    expect(sends[0]).toEqual({content,msg_type:0,msg_id:"budget",msg_seq:1});
    expect(sends.slice(1).map(x=>x.media.file_info)).toEqual(Array.from({length:budget-1},(_,i)=>"file"+(i+1)));
    expect(render.mock.calls.map(([tex])=>tex)).toEqual(names.slice(0,budget-1).map(name=>name+"^2 = 1"));
    await expect(message.reply("满了就不额外发送")).rejects.toThrow("QQ_SEND_FAILED");
    expect(outbound()).toEqual(sends);
  });

  it("honors sequences already consumed by earlier replies on the same inbound message",async()=>{
    const {inbound}=await ready(), message=inbound("private","used"), content=complete(["a","b","c"]);
    acceptReplies();
    await message.reply("第一条");
    await message.reply("第二条");
    await message.reply(content);
    const sends=outbound();
    expect(sends.map(x=>[x.msg_type,x.msg_seq])).toEqual([[0,1],[0,2],[0,3],[7,4]]);
    expect(sends[2].content).toBe(content);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("uses the last passive slot for text without rendering or uploading optional pictures",async()=>{
    const {inbound}=await ready(), message=inbound("group","last-slot"), content=complete(["a","b"]);
    acceptReplies();
    for(let i=1;i<=4;i++)await message.reply("已有回复 "+i);
    await message.reply(content);
    expect(outbound().map(x=>x.msg_seq)).toEqual([1,2,3,4,5]);
    expect(render).not.toHaveBeenCalled();
    expect(web.mock.calls.slice(2).every(([url])=>String(url).endsWith("/messages"))).toBe(true);
  });

  it("never retries an uncertain compact image and still delivers later images and the exact complete text",async()=>{
    const {inbound}=await ready(), message=inbound("group","ambiguous"), content=complete(["a","b","c"]);
    web.mockResolvedValueOnce(textReceipt("whole"))
       .mockResolvedValueOnce(mediaReceipt("first"))
       .mockRejectedValueOnce(new Error("unconfirmed media receipt"))
       .mockResolvedValueOnce(mediaReceipt("second"))
       .mockResolvedValueOnce(textReceipt("second-png"))
       .mockResolvedValueOnce(mediaReceipt("third"))
       .mockResolvedValueOnce(textReceipt("third-png"));
    await message.reply(content);
    const sends=outbound();
    expect(sends.map(x=>[x.msg_type,x.msg_seq])).toEqual([[0,1],[7,2],[7,3],[7,4]]);
    expect(sends[0].content).toBe(content);
    expect(sends.slice(1).map(x=>x.media.file_info)).toEqual(["first","second","third"]);
  });

  it("treats cancellation after compact text as stopping media, not delivering the text again",async()=>{
    const {inbound}=await ready(), content=complete(["a","b","c"]);
    const caller=new AbortController();
    web.mockResolvedValueOnce(textReceipt("whole"))
       .mockImplementationOnce(async(_url,options)=>{
         caller.abort();
         expect(options?.signal?.aborted).toBe(true);
         return mediaReceipt("not-to-send");
       });
    await inbound("group","compact-cancel").reply(content,caller.signal);
    expect(outbound()).toEqual([{content,msg_type:0,msg_id:"compact-cancel",msg_seq:1}]);
    expect(web.mock.calls.slice(2).map(([url])=>String(url).split("/").at(-1))).toEqual(["messages","files"]);
  });

  it("Markdown permission rejection retains the same sequence without changing the formula/media order",async()=>{
    const {inbound}=await ready();
    web.mockResolvedValueOnce(json({code:40034090},403))
       .mockResolvedValueOnce(textReceipt("plain-prefix")).mockResolvedValueOnce(textReceipt("literal"))
       .mockResolvedValueOnce(mediaReceipt("native")).mockResolvedValueOnce(textReceipt("png")).mockResolvedValueOnce(textReceipt("plain-suffix"));
    await inbound("group","no-md").reply(sample);
    const sends=web.mock.calls.flatMap(([url],i)=>String(url).endsWith("/messages")?[body(i)]:[]);
    expect(sends.map(x=>[x.msg_type,x.msg_seq])).toEqual([[2,1],[0,1],[0,2],[7,3],[0,4]]);
    expect(sends[2].content).toContain(raw);
    expect(sends[4].content).toBe("结论");
  });

  it.each(["upload","final"] as const)("an uncertain %s receipt never retries the image/source or drops suffix",async stage=>{
    const {inbound}=await ready();
    web.mockResolvedValueOnce(textReceipt("prefix")).mockResolvedValueOnce(textReceipt("literal"));
    if(stage==="final")web.mockResolvedValueOnce(mediaReceipt("native"));
    web.mockRejectedValueOnce(new Error("unconfirmed")).mockResolvedValueOnce(textReceipt("suffix"));
    await inbound("private","unconfirmed").reply(sample);
    const sends=web.mock.calls.flatMap(([url],i)=>String(url).endsWith("/messages")?[body(i)]:[]);
    expect(sends.map(x=>x.msg_type)).toEqual(stage==="final"?[2,0,7,2]:[2,0,2]);
    expect(sends.filter(x=>x.msg_type===0&&x.content.includes(raw))).toHaveLength(1);
    expect(sends.at(-1).markdown.content).toContain("结论");
  });

  it("stops optional media and later suffix if the caller cancels during upload",async()=>{
    const {inbound}=await ready();
    const caller=new AbortController();
    web.mockResolvedValueOnce(textReceipt("prefix")).mockResolvedValueOnce(textReceipt("literal"))
       .mockImplementationOnce(async(_url,options)=>{
         caller.abort();
         expect(options?.signal?.aborted).toBe(true);
         return mediaReceipt("should-never-be-sent");
       });
    await expect(inbound("private","cancel").reply(sample,caller.signal)).rejects.toMatchObject({name:"AbortError"});
    expect(web.mock.calls.slice(2).map(([url])=>String(url).split("/").at(-1))).toEqual(["messages","messages","files"]);
  });
});

it("keeps the actual typeset equation on the native QQ media path after file support",async()=>{
  const {renderChannelFormula}=await vi.importActual<typeof import("./formula-png")>("./formula-png");
  render.mockImplementationOnce(async tex=>{
    const png=await renderChannelFormula(tex,()=>true);
    if(!png)throw Error("Missing equation");
    return Buffer.from(png);
  });
  const {inbound}=await ready();
  const raw="$$\\frac{a}{b}=c$$";
  web.mockResolvedValueOnce(json({id:"source"})).mockResolvedValueOnce(json({file_info:"eq"}))
    .mockResolvedValueOnce(json({id:"image"})).mockResolvedValueOnce(json({id:"suffix"}));
  await inbound("private","math-file").reply(raw+"\n\n结论");
  expect(body(2)).toMatchObject({msg_type:0,content:expect.stringContaining(raw)});
  expect(body(3)).toMatchObject({file_type:1,file_name:"mibo-formula.png",srv_send_msg:false});
  const png=Buffer.from(body(3).file_data,"base64");
  expect(png.subarray(0,8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png.readUInt32BE(16)).toBeGreaterThan(1);
  expect(body(4)).toMatchObject({msg_type:7,media:{file_info:"eq"},msg_id:"math-file"});
  expect(body(5).content).toContain("结论");
});
