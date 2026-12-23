import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {clearVoiceHistory,voiceHistory} from "./mintbot-voice-history";
import { type MintBotChatMessage, type MintBotView } from "../../shared/mintbot";
import { type VoiceRecord } from "../../shared/mibo-voice";
type Handler=(...args:unknown[])=>unknown;
const control=vi.hoisted(()=>({handlers:new Map<string,Handler>(), sockets:[] as unknown[]}));
vi.mock("electron",()=>({ipcMain:{
  handle:(name:string,fn:Handler)=>control.handlers.set(name,fn),on:(name:string,fn:Handler)=>control.handlers.set(name,fn),
}}));
vi.mock("ws",async()=>{
  const {EventEmitter}=await import("node:events");
  return {default:class Socket extends EventEmitter{
    static OPEN=1;
    static CLOSED=3;
    readyState=1;
    sent:Array<{type:string;session?:{input:unknown[]}}>=[];
    bufferedAmount=0;
    constructor(readonly url:string){super();control.sockets.push(this);}
    send(raw:string){this.sent.push(JSON.parse(raw));}
    terminate(){this.readyState=3;this.emit("close");}
    message(event:object){this.emit("message",JSON.stringify(event));}
  }};
});
import { type DesktopVoiceModeEvent, permitsMiBoLiveAudio, registerMiBoLiveDesktop } from "./mibo-live-desktop";
import { miBoLiveCredentials } from "./mibo-live-settings";
import { buildLiveSeed } from "./mibo-live-seed";
import WebSocket from "ws";
type Socket=WebSocket&{sent:Array<{type:string;session?:{input:unknown[]}}>;message(event:object):void};
const audioSdp="v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const qwenSdp=audioSdp+"m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
type Command={type:string;session?:{input:unknown[]}};
type Peer={session:{input:unknown[]};ready:()=>void;closed:()=>void;message:(event:{type:string;[key:string]:unknown})=>void; readonly sent:Command[]};
const peers:Peer[]=[];
function fixture(options?:{supportsVoiceHandoff?:boolean;bindVoicePet?:()=>import("./mibo-live-pet-stage").VoiceStage|undefined;generation?:()=>string;localHost?:()=>string|undefined;assertWindow?:()=>void;withKey?:boolean;store?:(record:VoiceRecord)=>Promise<void>;seed?:(generation:string)=>Promise<import("./mibo-live-seed").LiveSeed>;reply?:(generation:string,requestId:string)=>Promise<string|import("../../shared/mibo-voice").MiBoVoiceReply|undefined>;messages?:MintBotChatMessage[];target?:()=>MintBotView["target"];beforeView?:()=>Promise<void>;mode?:(host:string,event:DesktopVoiceModeEvent)=>Promise<unknown>;inputReceipt?:(generation:string,id:string,requestId:string)=>Promise<{accepted:true;imageCount:number}|null>}){
  vi.useFakeTimers();
  const owner=Object.assign(new EventEmitter(),{send:vi.fn(),isDestroyed:()=>false});
  const args={sender:owner}, store=vi.fn(options?.store??(async(_record:VoiceRecord)=>{}));
  const submit=vi.fn(async (..._args:unknown[]):Promise<unknown>=>"accepted");
  const data=new Map<string,string>();
  const credentials=miBoLiveCredentials("/fixture",file=>({withLock(fn){
    const update=fn(data.get(file));if(update.next!==undefined)data.set(file,update.next);return update.result;
  }}));
  const localHost=options?.localHost??(()=>"local-fixture");
  if(options?.withKey!==false)credentials.change("local-fixture",{action:"save",provider:"openai",apiKey:"sk-FIXTURE-NOT-REAL",instanceId:"local-fixture"});
  const transport=registerMiBoLiveDesktop({assertWindow:options?.assertWindow??(()=>{}),enableGuidance:true,localHost,localReady:()=>true,credentials,store,submit,reply:options?.reply??(async()=>undefined),
    view:async()=>{
      await options?.beforeView?.();
      return {supportsVoiceHandoff:options?.supportsVoiceHandoff,generation:options?.generation?.()??"gen",messages:options?.messages??[],target:options?.target?.()??null} as unknown as MintBotView;
    },
    seed:options?.seed??(async()=>({identity:{name:"客人设定的 MiBo",personality:"",rules:""},rows:[]})),
    mode:options?.mode,bindVoicePet:options?.bindVoicePet,
    inputReceipt:options?.inputReceipt??(async()=>({accepted:true,imageCount:0})),
  });
  const ipc=(name:string,...params:unknown[])=>control.handlers.get("mintbot:"+name)!(args,...params);
  let session:{input:unknown[]};
  vi.stubGlobal("fetch",vi.fn(async(_url:unknown,init:RequestInit)=>{
    session=JSON.parse(String(init.body)).session;
    return new Response(JSON.stringify({session:{id:"remote-fixture"},transport:{sdp:audioSdp}}));
  }));
  const start=async()=>{
    const {id,provider}=await ipc("voice-start") as {id:string;provider:string};
    expect(provider).toBe("openai");
    await ipc("voice-rtc-offer",id,audioSdp);
    const signal=(kind:string,raw?:string)=>ipc("voice-rtc-event",id,kind,raw);
    peers.push({session,ready:()=>signal("ready"),closed:()=>signal("closed"),
      message:ev=>signal("message",JSON.stringify(ev.type==="session.started"?{session:{id:"remote-fixture"},...ev}:ev)),
      get sent(){return owner.send.mock.calls.filter(([c,turn,raw])=>c==="mintbot:voice-rtc-command"&&turn===id&&typeof raw==="string").map(([, ,raw])=>JSON.parse(raw));}});
    return id;
  };
  const invoke=(name:string,...params:unknown[])=>name==="voice-start"?start():ipc(name,...params);
  return {owner,store,invoke,ipc,submit,transport,credentials};
}
afterEach(()=>{vi.unstubAllGlobals();peers.length=0;control.sockets.length=0;control.handlers.clear();vi.useRealTimers();vi.unstubAllEnvs();});
it("keeps receiving the tail after hang-up, waits for persistence, and finalizes once on the close acknowledgement",async()=>{
  const {invoke,store,owner,submit}=fixture();
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();
  dc.message({type:"session.started"});
  invoke("voice-stop",id);
  expect(dc.sent.at(-1)?.type).toBe("session.close");
  await expect(invoke("voice-start")).rejects.toThrow();
  dc.message({type:"session.delegation.created",offset_ms:5,delegation:{id:"late-command",target:"client"}});
  dc.message({type:"session.output_transcript.delta",event_id:"tail",delta:"最后一句。",start_ms:3,end_ms:200});
  dc.message({type:"session.closed"});
  dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  expect(store.mock.calls.map(([r])=>r).filter(r=>r.completed)).toMatchObject([{id,complete:true,fragments:[{text:"最后一句。"}]}]);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("ended");
  expect(submit).not.toHaveBeenCalled();
  expect(await invoke("voice-start")).not.toBe(id);
});
it("seals without calling it complete when the server never acknowledges",async()=>{
  const {invoke,store}=fixture();
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"partial",delta:"已存转写",start_ms:1,end_ms:200});
  invoke("voice-stop",id);
  await vi.advanceTimersByTimeAsync(2500);
  expect(store.mock.calls.map(([r])=>r).filter(r=>r.completed)).toMatchObject([{id,complete:false}]);
});
it("seeds redial from bounded chronological typed messages and genuine speech from both speakers",()=>{
  const input=buildLiveSeed([{ref:"user",role:"user",text:"交付代号青柚",requestId:"request",timestamp:10}],{identity:{name:"客人设定的 MiBo",personality:"短答",rules:""},rows:[
    {id:"a",role:"assistant",text:"我刚说你可以用蓝夹子",start:30,end:40,timestamp:20,callId:"old",mirrored:false},
    {id:"b",role:"user",text:"你刚说的是周四",start:100,end:120,timestamp:22,callId:"old",mirrored:false},
    {id:"x",role:"user",text:"已有文字的一段",start:60,end:80,timestamp:21,callId:"old",mirrored:true,canonicalRequestId:"request"}
  ]});
  expect(input.instructions).toContain("短答");
  expect(input.input.map(m=>m.content[0]?.text)).toEqual(["交付代号青柚","我刚说你可以用蓝夹子","你刚说的是周四"]);
});


it("isolates immediate redial across Clear Chat from late close, transcript and summary callbacks",async()=>{
  const directory=mkdtempSync(path.join(tmpdir(),"mibo-live-clear-"));
  let generation="old";
  const received:VoiceRecord[]=[];
  const {invoke,owner,submit}=fixture({
    generation:()=>generation,
    store:async record=>{
      if(record.generation!==generation)throw new Error("stale generation");
      received.push(record);
      voiceHistory(directory,generation).append(record);
    },
    seed:async requested=>({identity:{name:"客人设定的 MiBo",personality:"",rules:""},rows:voiceHistory(directory,requested).rows(Infinity)})
  });
  try {
    const oldId=await invoke("voice-start") as string,old=peers[0]!;
    old.ready();old.message({type:"session.started"});
    old.message({type:"session.input_transcript.delta",event_id:"old-first",delta:"不要在新会话提到我",start_ms:1,end_ms:3});
    await vi.advanceTimersByTimeAsync(700);
    invoke("voice-stop",oldId);
    generation="new";clearVoiceHistory(directory,"old");
    const newId=await invoke("voice-start") as string,fresh=peers[1]!;
    fresh.ready();fresh.message({type:"session.started"});
    old.message({type:"session.output_transcript.delta",event_id:"old-tail",delta:"旧通话尾句",start_ms:20,end_ms:300});
    old.message({type:"session.closed"});
    expect(voiceHistory(directory,"old").completeSummary(oldId,"迟到摘要")).toBe(false);
    await vi.advanceTimersByTimeAsync(3);
    expect(voiceHistory(directory,"new").call(oldId)).toBeUndefined();
    expect(voiceHistory(directory,"new").calls()).toEqual([]);
    expect(voiceHistory(directory,"old").call(oldId)).toBeUndefined();
    expect(received.filter(r=>r.id===oldId&&r.completed)).toEqual([]);
    expect(fresh.session.input).toEqual([]);
    expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].id).toBe(newId);
    expect(permitsMiBoLiveAudio(owner as never)).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  }finally{rmSync(directory,{recursive:true,force:true});}
});


it("keeps toolbar availability independent of keys and asks for configuration only on call",async()=>{
  let host:string|undefined="local-fixture", trusted=true;
  const f=fixture({generation:()=>"gen",withKey:false,localHost:()=>host,assertWindow:()=>{if(!trusted)throw new Error("Denied");},store:async()=>{},seed:async()=>({rows:[],identity:{name:"客人设定的 MiBo",personality:"",rules:""}})});
  const status=vi.spyOn(f.credentials,"status"), getConfig=vi.spyOn(f.credentials,"getConfig");
  expect(f.invoke("voice-available")).toBe(true);
  expect(status).not.toHaveBeenCalled();
  expect(getConfig).not.toHaveBeenCalled();
  expect(f.owner.send).not.toHaveBeenCalled();
  await expect(f.ipc("voice-start")).resolves.toEqual({status:"key-required"});
  expect(getConfig).toHaveBeenCalledTimes(1);
  expect(f.owner.send).not.toHaveBeenCalled();
  expect(control.sockets).toHaveLength(0);
  const change={action:"save",provider:"openai",instanceId:"local-fixture",apiKey:"sk-TEST-NOT-REAL"};
  expect(f.invoke("voice-save-settings",change)).toMatchObject({provider:"openai",scope:"local",instanceId:"local-fixture",configured:true,voice:"default"});
  expect(JSON.stringify(f.invoke("voice-settings"))).not.toContain(change.apiKey);
  const target = { instanceId: "local-fixture", provider: "openai" };
  expect(f.invoke("voice-reveal-key", target)).toBe(change.apiKey);
  expect(f.invoke("voice-reveal-key", { ...target, instanceId: "other" })).toBeUndefined();
  expect(f.invoke("voice-reveal-key", { ...target, provider: "qwen" })).toBeUndefined();
  expect(f.invoke("voice-available")).toBe(true);
  expect(()=>f.invoke("voice-save-settings",{...change,provider:"qwen"})).toThrow();
  expect(()=>f.invoke("voice-save-settings",{...change,url:"https://not-openai.example"})).toThrow();
  host="another-fixture";
  expect(()=>f.invoke("voice-save-settings",change)).toThrow("切换");
  host=undefined;
  expect(()=>f.invoke("voice-save-settings",change)).toThrow("连接 MiBo 主机");
  trusted=false;
  expect(()=>f.invoke("voice-settings")).toThrow("Denied");
  expect(()=>f.invoke("voice-reveal-key", target)).toThrow("Denied");
});

it("expires lost transcriptions without opening a candidate dialog and auto-enqueues the next direct task",async()=>{
  const {invoke,owner,submit}=fixture();
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"old",delta:"上一次普通聊天",start_ms:100,end_ms:200});
  dc.message({type:"session.delegation.created",offset_ms:15_000,delegation:{id:"lost",target:"client"}});
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].pending).toBeUndefined();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].pending).toBeUndefined();
  expect(submit).not.toHaveBeenCalled();
  dc.message({type:"session.delegation.created",offset_ms:15_000,delegation:{id:"lost",target:"client"}});
  await vi.advanceTimersByTimeAsync(10_000);
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toHaveLength(1);
  dc.message({type:"session.input_transcript.delta",event_id:"next",delta:"核对安排",start_ms:44_500,end_ms:44_900});
  dc.message({type:"session.delegation.created",offset_ms:45_000,delegation:{id:"next",target:"client"}});
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].pending).toBeUndefined();
  expect(control.handlers.has("mintbot:voice-confirm")).toBe(false);
  expect(submit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledExactlyOnceWith("核对安排",expect.any(String),expect.any(Object));
});

it("reports result wait timeout once without resubmitting or claiming an outcome",async()=>{
  const {invoke,submit,owner}=fixture();
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"matched",delta:"核对这项任务",start_ms:900,end_ms:1100});
  dc.message({type:"session.delegation.created",offset_ms:1000,delegation:{id:"job",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].pending).toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(1);
  const requestId=submit.mock.calls[0]?.[1];
  await vi.advanceTimersByTimeAsync(90_100);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].notice).toMatchObject({kind:"resultWaitTimedOut",id:requestId});
  const remarks=dc.sent.filter(row=>row.type==="session.commentary.append");
  expect(remarks).toHaveLength(0); // no timer-origin speech; timeout remains visible in the UI
  await vi.advanceTimersByTimeAsync(10_000);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toHaveLength(remarks.length);
});


it.each([
  ["default","marin"],
  ["voice_fixture_custom",{id:"voice_fixture_custom"}],
] as const)("uses the %s voice on the real startup IPC path",async(voice,output)=>{
  const {invoke}=fixture();
  if(voice.startsWith("voice_"))invoke("voice-save-settings",{action:"add-custom-voice",provider:"openai",instanceId:"local-fixture",id:voice,name:"Custom fixture"});
  const choose={action:"voice",provider:"openai",voice,instanceId:"local-fixture"};
  expect(invoke("voice-save-settings",choose)).toMatchObject({configured:true,voice});
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();
  expect(dc.session).toMatchObject({audio:{output:{voice:output}}});
  expect(()=>invoke("voice-save-settings",choose)).toThrow("结束当前");
  invoke("voice-stop",id);
  dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
});

it.each([false,true])("bridges a proven screenshot only once without resubmitting it (written only = %s)",async(writtenOnly)=>{
  const requestId=randomUUID(),replies=new Map<string,string|import("../../shared/mibo-voice").MiBoVoiceReply>(),readProof=vi.fn(async()=>({accepted:true as const,imageCount:1}));
  const {invoke,owner,transport,submit,store}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({identity:{name:"MiBo",personality:"",rules:""},rows:[]}),
    reply:async(_generation,id)=>replies.get(id),inputReceipt:readProof});
  const call=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  const input={requestId,text:"",attachmentIds:[randomUUID()],boundary:{generation:"gen"}};
  expect(transport.trackTypedSend(owner as never,{...input,boundary:{generation:"old"}})).toBeUndefined();
  const route=transport.trackTypedSend(owner as never,input);
  await route?.ready;
  route?.accept("accepted");
  transport.trackTypedSend(owner as never,input)?.accept("accepted");
  await vi.advanceTimersByTimeAsync(10);
  const received=dc.sent.filter(x=>x.type==="session.thinking.append");
  expect(received).toEqual([]);
  expect(readProof).toHaveBeenCalledWith("gen",call,requestId);
  expect(dc.sent.filter(x=>x.type==="session.commentary.append")).toHaveLength(0);
  replies.set(randomUUID(),"这是另一个问题");
  replies.set(requestId,writtenOnly?{text:"截图里有一只猫。",hasFiles:false,published:true,delivery:"chat"}:
    {text:"截图里有一只猫。",hasFiles:false,relay:true});
  await vi.advanceTimersByTimeAsync(1600);
  const facts=dc.sent.filter(x=>x.type==="session.thinking.append");
  expect(facts).toHaveLength(1);
  expect(facts[0]).toMatchObject({delegation_id:null,content:expect.stringContaining("实际文字处理结果：截图里有一只猫。")});
  expect(JSON.stringify(facts)).toContain("主聊天收到 1 张图片");
  expect(JSON.stringify(facts)).toContain("通话未收到图片原件");
  expect(JSON.stringify(facts)).not.toContain(input.attachmentIds[0]);
  expect(JSON.stringify(facts)).not.toContain("这是另一个问题");
  const factEvent=facts[0] as unknown as {event_id:string};
  expect(dc.sent.filter(x=>x.type==="session.commentary.append")).toHaveLength(0);
  dc.message({type:"session.commentary.appended",client_event_id:factEvent.event_id});
  expect(dc.sent.filter(x=>x.type==="session.commentary.append")).toHaveLength(0);
  dc.message({type:"session.thinking.appended",client_event_id:factEvent.event_id});
  dc.message({type:"session.thinking.appended",client_event_id:factEvent.event_id});
  const cues=dc.sent.filter(x=>x.type==="session.commentary.append");
  if(writtenOnly)expect(cues).toHaveLength(0);
  else expect(cues).toMatchObject([{delegation_id:null,content:expect.stringContaining("请依据实际文字处理结果作答")}]);
  expect(JSON.stringify(cues)).not.toContain("截图里有一只猫。");
  expect(submit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3000);
  expect(dc.sent.filter(x=>x.type==="session.commentary.append")).toHaveLength(writtenOnly?0:1);
  if(!writtenOnly){
    const cueEvent=cues[0] as unknown as {event_id:string};
    dc.message({type:"session.commentary.appended",client_event_id:cueEvent.event_id});
  }
  invoke("voice-stop",call);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const diagnostics=store.mock.calls.find(([record])=>record.completed)?.[0].diagnostics;
  expect(diagnostics?.map(x=>[x.stage,x.requestId])).toEqual([
    ["image-accepted",requestId],["image-result",requestId],["image-context-acked",requestId],...(writtenOnly?[]:[["image-speech-acked",requestId]]),
  ]);
  expect(JSON.stringify(diagnostics)).not.toContain("截图里有一只猫。");
});

it("only signals verified queue receipt; still seals durably while the exact Pi reply is pending",async()=>{
  const {invoke,owner,store,transport,submit}=fixture();
  let accept!:(receipt:unknown)=>void;
  submit.mockImplementationOnce(()=>new Promise(resolve=>{accept=resolve;}));
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"wanted",delta:"挂断后整理这个文件",start_ms:200,end_ms:400});
  dc.message({type:"session.delegation.created",offset_ms:350,delegation:{id:"wanted",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(dc.sent.filter(x=>x.type==="session.thinking.append")).toMatchObject([]);
  accept("accepted");
  await vi.advanceTimersByTimeAsync(1);
  expect(dc.sent.filter(x=>x.type==="session.thinking.append")).toMatchObject([
    {delegation_id:"wanted",content:expect.stringContaining("进入 MiBo 的对话队列")},
  ]);
  const late=transport.trackTypedSend(owner as never,{requestId:randomUUID(),text:"继续聊天",boundary:{generation:"gen"}});
  invoke("voice-stop",id);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  late?.accept("accepted");
  expect(store.mock.calls.map(([r])=>r).filter(r=>r.completed)).toMatchObject([{id,complete:true}]);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("ended");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(dc.sent.filter(x=>x.type==="session.commentary.append")).toHaveLength(0);
});

it("shares ordinary text silently, won't infer an image from an unproved attachment, and does not invent failed vision",async()=>{
  const plain=randomUUID(),failure=randomUUID(),untracked=randomUUID();
  const {invoke,owner,transport}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({identity:{name:"MiBo",personality:"",rules:""},rows:[]}),
    inputReceipt:async(_generation,_call,id)=>id===untracked?null:{accepted:true,imageCount:id===failure?1:0},
    reply:async(_generation,id)=>id===failure?{outcome:"failed",text:"当前模型不支持图片",hasFiles:false}:"可用于口头继续的问题答案。",
  });
  const call=await invoke("voice-start") as string,dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  const send=(id:string,text:string)=>transport.trackTypedSend(owner as never,{requestId:id,text,attachmentIds:[randomUUID()],boundary:{generation:"gen"}})?.accept("accepted");
  send(plain,"我发一张图");send(untracked,"不能推断为收到");send(failure,"看一下这张图");
  await vi.advanceTimersByTimeAsync(1600);
  const context=dc.sent.filter(row=>row.type==="session.thinking.append");
  expect(context.filter(x=>JSON.stringify(x).includes("主聊天收到 1 张图片"))).toHaveLength(1);
  expect(JSON.stringify(context)).toContain("用户刚刚在当前会话发了文字");
  expect(JSON.stringify(context)).toContain("没有得到可靠解读");
  expect(JSON.stringify(context)).toContain("当前模型不支持图片");
  expect(JSON.stringify(context)).not.toContain("不能推断为收到");
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toEqual([]);
  invoke("voice-stop",call);
});

it("provides exact published writing as contextual evidence and explicitly directs Live not to read it back",async()=>{
  const spoken="把结论发给我", written="供你复制的完整结论";
  const {invoke,submit}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({identity:{name:"客人设定的 MiBo",personality:"",rules:""},rows:[]}),reply:async()=>({text:written,hasFiles:false,published:true})});
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"conclusion",start_ms:1,end_ms:400,delta:spoken});
  dc.message({type:"session.delegation.created",offset_ms:350,delegation:{id:"conclusion",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledExactlyOnceWith(spoken,expect.any(String),expect.any(Object));
  const commentary=dc.sent.filter(row=>row.type==="session.commentary.append");
  expect(commentary).toMatchObject([{delegation_id:"conclusion",content:expect.stringContaining("只要文字时不朗读正文")}]);
  expect(JSON.stringify(commentary)).toContain(written);
});

it.each(["恢复工作模式", "咱们还是用正式一点的口吻吧", "别展开，算了，详细说。", "她说别展开", "挥挥手", "跟我打个招呼吧"])("keeps %s as user speech, not a privileged instruction or an unbound pet action",async text=>{
  const {invoke,submit}=fixture();
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"cue",start_ms:100,end_ms:900,delta:text});
  await vi.advanceTimersByTimeAsync(1600);
  expect(submit).not.toHaveBeenCalled();
  dc.message({type:"session.delegation.created",offset_ms:900,delegation:{id:"first",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledExactlyOnceWith(text,expect.any(String),expect.anything());
  expect(dc.sent.some(row=>row.type==="session.instructions.append")).toBe(false);
  invoke("voice-stop",id);
  dc.message({type:"session.closed"});
});

it("sends the scoped nickname and both role fields with budgeted edges and source-aware chronological history on the wire",async()=>{
  const request=randomUUID(),orphan=randomUUID();
  const messages:MintBotChatMessage[]=[
    {ref:"text",role:"user",text:"相同的内容",timestamp:100,requestId:request},
    {ref:"typed-answer",role:"assistant",text:"文字回话",timestamp:110,replyToRequestId:request},
    {ref:"report",role:"assistant",text:"任务报告：已经接单，尚未完成",timestamp:140,noticeId:"notice"},
    {ref:"image",role:"user",text:"",timestamp:150,imageCount:1,attachedFileNames:["secret-local-path.png"]},
  ];
  const {invoke}=fixture({generation:()=>"gen",messages,store:async()=>{},seed:async()=>({
    identity:{name:"VV",personality:"人格前缀，"+"性格".repeat(5000)+"；人格最终约束。",
      rules:"规则前缀，"+"安全".repeat(20000)+"；最终限制：不得代发。"},
    rows:[
      {id:"mirror",callId:"old",role:"user",text:"相同的内容",start:0,end:15,timestamp:101,mirrored:true,canonicalRequestId:request},
      {id:"similar",callId:"old",role:"assistant",text:"文字回话",start:15,end:40,timestamp:112,mirrored:false},
      {id:"said",callId:"old",role:"user",text:"恢复工作模式",start:36,end:60,timestamp:125,mirrored:false},
      {id:"orphan",callId:"older",role:"user",text:"保留尚无可见原消息的语音",start:22,end:52,timestamp:130,mirrored:true,canonicalRequestId:orphan},
    ],
  })});
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();
  const event={session:dc.session} as unknown as {session:{instructions:string;input:Array<{role:string;content:Array<{type:string;text:string}>}>}};
  expect(event.session.instructions).toContain('昵称是 "VV"');
  for (const rule of ["without personal forms of address", "resume the configured style", "without adding an acknowledgement", "or cancel background tasks"]) {
    expect(event.session.instructions).toContain(rule);
  }
  expect(event.session.instructions).toContain("人格前缀");
  expect(event.session.instructions).toContain("人格最终约束");
  expect(event.session.instructions).toContain("规则前缀");
  expect(event.session.instructions).toContain("最终限制：不得代发");
  expect(event.session.instructions).toContain("口吻切换不继承");
  expect(event.session.instructions).toContain("including verbatim reading when requested");
  expect(event.session.instructions).not.toContain("never recite Markdown");
  expect(event.session.instructions).toContain("Own voice is what you say here");
  expect(event.session.instructions).toContain("own written is your same MiBo answer");
  expect(event.session.instructions).toContain("Use first person throughout, including progress updates");
  expect(JSON.stringify(event.session.input)).not.toContain("lead with the actual conclusion");
  expect(event.session.instructions).not.toContain("中间部分超出");
  expect(event.session.input.map(m=>[m.role,m.content[0]?.type,m.content[0]?.text])).toEqual([
    ["user","input_text","相同的内容"],
    ["assistant","output_text","文字回话"],
    ["assistant","output_text","文字回话"],
    ["user","input_text","恢复工作模式"],
    ["user","input_text","保留尚无可见原消息的语音"],
    ["developer","input_text",expect.stringContaining("尚未收到本通的新输入")],
  ]);
  expect(JSON.stringify(event)).not.toContain("secret-local-path.png");
  expect(JSON.stringify(event)).not.toContain("canonicalRequestId");
});

it("does not bridge while dialing, from a different window, or from a closed call into an immediate redial",async()=>{
  let completeProof!:(value:{accepted:true;imageCount:number})=>void;
  const proof=new Promise<{accepted:true;imageCount:number}>(resolve=>{completeProof=resolve;});
  const {invoke,owner,transport}=fixture({generation:()=>"gen",store:async()=>{},inputReceipt:async()=>proof,
    seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),reply:async()=>"迟到的图像结果"});
  const input={requestId:randomUUID(),text:"图像",boundary:{generation:"gen"}};
  const call=await invoke("voice-start");
  const old=peers[0]!;
  old.ready();
  expect(transport.trackTypedSend(owner as never,input)).toBeUndefined();
  old.message({type:"session.started"});
  expect(transport.trackTypedSend({} as never,input)).toBeUndefined();
  const route=transport.trackTypedSend(owner as never,input);
  await route?.ready;route?.accept("accepted");
  invoke("voice-stop",call);
  old.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  await invoke("voice-start");
  const fresh=peers[1]!;
  fresh.ready();fresh.message({type:"session.started"});
  completeProof({accepted:true,imageCount:1});
  await vi.advanceTimersByTimeAsync(1700);
  expect(old.sent.filter(row=>row.type==="session.thinking.append"||row.type==="session.commentary.append")).toEqual([]);
  expect(fresh.sent.filter(row=>row.type==="session.thinking.append"||row.type==="session.commentary.append")).toEqual([]);
});

it("keeps seed history under its UTF-8/frame budget and excludes active calls and summary copies",()=>{
  const directory=mkdtempSync(path.join(tmpdir(),"mibo-live-seed-budget-"));
  const generation="scope";
  try {
    const calls=voiceHistory(directory,generation);
    const active= randomUUID(), closed=randomUUID();
    calls.append({generation,id:active,completed:false,fragments:[{id:"partial",role:"user",text:"不应进入新通话",start:1,end:2}]});
    calls.append({generation,id:closed,completed:true,complete:true,fragments:[{id:"known",role:"assistant",text:"已结束转写",start:1,end:2}]});
    expect(calls.completeSummary(closed,"摘要原文不重复")).toBe(true);
    const rows=calls.rows(Infinity,undefined,true);
    expect(rows.map(r=>r.text)).toEqual(["已结束转写"]);
    expect(voiceHistory(directory,"different").rows(Infinity,undefined,true)).toHaveLength(0);
    const n=Date.now()-1000;
    const messages:MintBotChatMessage[]=Array.from({length:75},(_,i)=>({ref:String(i),timestamp:n+i,role:i%2?"assistant":"user",text:"语🌙".repeat(700)}));
    const profile={name:"VV",personality:"人格配置",rules:"规则开始\n"+("约束\n".repeat(850))+"最后规则"};
    const seed=buildLiveSeed(messages,{rows,identity:profile});
    expect(seed.instructions).toContain(profile.rules);
    expect(seed.input.length).toBeGreaterThanOrEqual(75);
    expect(seed.input.map(x=>Buffer.byteLength(x.content[0]!.text)).reduce((a,b)=>a+b,0)).toBeGreaterThan(20_000);
    expect(JSON.stringify(seed.input)).not.toContain("摘要原文不重复");
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

it("retains the newest linked written exchange and tail even behind many recent speech fragments",()=>{
  const messages:MintBotChatMessage[]=[
    {ref:"q",role:"user",timestamp:1,text:"最近的文字问题",requestId:"request"},
    {ref:"a",role:"assistant",timestamp:2,text:"答案开头"+("字".repeat(2000))+"答案末尾标记",replyToRequestId:"request"},
    {ref:"notice",role:"assistant",timestamp:3,text:"运行结果",noticeId:"n"},
  ];
  const rows:Parameters<typeof buildLiveSeed>[1]["rows"]=Array.from({length:100},(_,i)=>({
    id:String(i),callId:"same",timestamp:10+i,role:i%2?"user":"assistant",start:i*2000,end:i*2000+1,
    text:"旧语音"+("文".repeat(800)),mirrored:false,
  }));
  rows.push({id:"mirror",callId:"other",timestamp:200,role:"user",start:0,end:1,text:"镜像不可重复",mirrored:true,canonicalRequestId:"request"});
  const seed=buildLiveSeed(messages,{rows,identity:{name:"MiBo",personality:"",rules:""}});
  const texts=seed.input.map(row=>row.content[0]!.text);
  expect(texts[0]).toBe("最近的文字问题");
  expect(texts[1]).toBe(messages[1]!.text);
  expect(texts.join()).not.toContain("镜像不可重复");
  expect(texts.reduce((fixed,text)=>fixed+Buffer.byteLength(text),0)).toBeGreaterThan(20_000);
  expect(seed.seededReplies.has("request")).toBe(true);
});

it("does not infer work from ordinary transcript and preserves corrections verbatim when the provider delegates",async()=>{
  const {invoke,submit,owner}=fixture();
  await invoke("voice-start");const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  function speech(id:string,text:string,start:number,end:number){
    dc.message({type:"session.input_transcript.delta",event_id:id,start_ms:start,end_ms:end,delta:text});
  }
  function delegate(id:string,offset:number){dc.message({type:"session.delegation.created",offset_ms:offset,delegation:{id,target:"client"}});}
  speech("description","我只是想知道为什么会弹出核对语音任务的窗口",100,1800);
  dc.message({type:"session.output_transcript.delta",event_id:"answer-to-description",start_ms:2200,end_ms:5200,delta:"那是语音任务的窗口。"});
  await vi.advanceTimersByTimeAsync(1900);
  expect(submit).not.toHaveBeenCalled();
  speech("first","帮我检查发布情况，",9000,9650);delegate("request",9650);
  await vi.advanceTimersByTimeAsync(500);
  speech("correction","不对，先别查了  ",9820,10300);
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledExactlyOnceWith("帮我检查发布情况，不对，先别查了  ",expect.any(String),expect.any(Object));
  delegate("request",10300);delegate("late-alias",11_000);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(owner.send.mock.calls.every(x=>!x[1]?.pending)).toBe(true);
});

it("hangup while resolving a live generation prevents an uncommitted automatic request",async()=>{
  let blocked=false, unblock!:()=>void;
  const {invoke,submit}=fixture({generation:()=>"gen",store:async(record)=>{
      if(blocked&&!record.completed&&record.handoffs?.length)await new Promise<void>(resolve=>{unblock=resolve;});
    },seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}})});
  const call=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});blocked=true;
  dc.message({type:"session.input_transcript.delta",event_id:"work",start_ms:10,end_ms:300,delta:"帮我查明天的天气"});
  dc.message({type:"session.delegation.created",offset_ms:300,delegation:{id:"task",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(unblock).toBeTypeOf("function");
  invoke("voice-stop",call);dc.message({type:"session.closed"});unblock();
  await vi.advanceTimersByTimeAsync(1);
  expect(submit).not.toHaveBeenCalled();
});

it.each([
  ["plain",{text:"今天只有一项例会。",hasFiles:false},true],
  ["formatted",{text:"# 今天的安排\n1. 例会",hasFiles:false},false],
  ["file",{text:"报告写好了。",hasFiles:true},false],
])("gives Live evidence for %s outputs without hiding the canonical answer",async(_kind,reply)=>{
  const {invoke}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),reply:async()=>reply});
  const call=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"work",start_ms:10,end_ms:300,delta:"查看今天的安排"});
  dc.message({type:"session.delegation.created",offset_ms:300,delegation:{id:"task",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  const speech=JSON.stringify(dc.sent.filter(x=>x.type==="session.commentary.append"));
  if(_kind==="formatted"){
    expect(speech).toContain("例会");
    expect(speech).toContain("# 今天的安排");
  }else expect(speech).toContain(reply.text);
  invoke("voice-stop",call);
});

it("passes the original no-reading direction and existence of the actual written answer to Live",async()=>{
  const {invoke,submit}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),reply:async()=>({text:"只在聊天显示的实际结果",hasFiles:false,published:true})});
  await invoke("voice-start");const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"work",start_ms:10,end_ms:600,delta:"把结论发给我，不用念"});
  dc.message({type:"session.delegation.created",offset_ms:600,delegation:{id:"task",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toMatchObject([{content:expect.stringContaining("只要文字时不朗读正文")}]);
  expect(JSON.stringify(dc.sent.filter(row=>row.type==="session.commentary.append"))).toContain("已显示在聊天");
});

it("keeps a connected call open past eight and twelve minutes and archives late turns on provider expiry",async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-long-call-"));
  const archive=voiceHistory(dir,"long");
  const {invoke,owner,submit}=fixture({generation:()=>"long",store:async record=>{archive.append(record);},
    seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}})});
  try {
    const id=await invoke("voice-start") as string,dc=peers[0]!;
    dc.ready();dc.message({type:"session.started"});
    await vi.advanceTimersByTimeAsync(8*60_000+1000);
    expect(dc.sent.some(row=>row.type==="session.close")).toBe(false);
    expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("connected");
    await vi.advanceTimersByTimeAsync(5*60_000);
    dc.message({type:"session.input_transcript.delta",event_id:"late",delta:"查一下最新进展",start_ms:780_000,end_ms:780_180});
    dc.message({type:"session.delegation.created",offset_ms:780_180,delegation:{target:"client",id:"late-job"}});
    await vi.advanceTimersByTimeAsync(1300);
    expect(submit).toHaveBeenCalledExactlyOnceWith("查一下最新进展",expect.any(String),expect.any(Object));
    invoke("voice-rtc-event",id,"playing");
    expect(control.handlers.has("mintbot:voice-audio")).toBe(false);
    dc.message({type:"session.output_transcript.delta",event_id:"late-answer",delta:"晚到答复",start_ms:781_000,end_ms:781_100});
    dc.message({type:"session.closed",reason:"expired"});
    await vi.advanceTimersByTimeAsync(1);
    expect(archive.call(id)).toMatchObject({completed:true,complete:true,fragments:[
      {text:"查一下最新进展",start:780_000},{text:"晚到答复",start:781_000},
    ]});
    expect(archive.rows(Infinity).map(row=>row.text)).toEqual(["查一下最新进展","晚到答复"]);
    expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("ended");
    expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].error).toBeUndefined();
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it("does not end a connected call at the former 1600-fragment transcript ceiling",async()=>{
  const {invoke,owner,store}=fixture();
  const id=await invoke("voice-start") as string,dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  for(let i=0;i<1605;i++)dc.message({type:"session.input_transcript.delta",event_id:String(i),delta:"甲",start_ms:i*500,end_ms:i*500+100});
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("connected");
  expect(dc.sent.some(row=>row.type==="session.close")).toBe(false);
  invoke("voice-stop",id);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const stored=store.mock.calls.flatMap(([record])=>record.fragments);
  expect(stored).toHaveLength(1605);
  expect(stored.at(-1)).toMatchObject({id:"1604",start:802_000});
});

it("keeps the call open if an unusually large transcript exhausts the archive and seals it as partial",async()=>{
  const {invoke,owner,store}=fixture();
  const id=await invoke("voice-start") as string,dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  const text="语".repeat(4000);
  for(let i=0;i<705;i++)dc.message({type:"session.input_transcript.delta",event_id:String(i),delta:text,start_ms:i*1000,end_ms:i*1000+100});
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].phase).toBe("connected");
  expect(dc.sent.some(row=>row.type==="session.close")).toBe(false);
  invoke("voice-rtc-event",id,"playing");
    expect(control.handlers.has("mintbot:voice-audio")).toBe(false);
  invoke("voice-stop",id);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const completed=store.mock.calls.map(([record])=>record).find(record=>record.completed)!;
  expect(completed.complete).toBe(false);
  expect(store.mock.calls.flatMap(([r])=>r.fragments).length).toBe(699);
});

it("still releases a connection when the negotiated provider never sends session.started",async()=>{
  const {invoke,owner,store}=fixture();
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1]).toMatchObject({phase:"ended",error:"WebRTC 语音服务未确认接通。"});
  expect(store.mock.calls.some(([record])=>record.completed&&!record.complete)).toBe(true);
});

it("submits inline despite a blocked archive, reads the same request and retains only safe provider error codes",async()=>{
  let release!:()=>void;
  const blocked=new Promise<void>(resolve=>{release=resolve;}),beforeView=vi.fn(async()=>{});
  const reply=vi.fn(async()=>({text:"原文结果".repeat(500),relay:true as const,hasFiles:false}));
  const {invoke,submit,store}=fixture({generation:()=>"g",supportsVoiceHandoff:true,beforeView,reply,
    store:async record=>{if(record.fragments.length)await blocked;},
    seed:async()=>({identity:{name:"MiBo",rules:"",personality:""},rows:[]})});
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  await vi.advanceTimersByTimeAsync(2);
  expect(JSON.stringify(dc.session)).toContain("initiate the native client delegation in this same turn");
  expect(JSON.stringify(dc.session)).not.toContain("Before delegating, briefly acknowledge");
  const text="帮我看一眼";
  dc.message({type:"session.input_transcript.delta",event_id:"speech",delta:text,start_ms:10,end_ms:800});
  dc.message({type:"session.delegation.created",offset_ms:800,delegation:{target:"client",id:"delegation"}});
  await vi.advanceTimersByTimeAsync(1250);
  expect(beforeView).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledExactlyOnceWith(text,expect.any(String),expect.anything(),undefined,
    {callId:id,refs:["speech"],fragments:[expect.objectContaining({role:"user",id:"speech",text})]});
  expect(reply).toHaveBeenCalledExactlyOnceWith("g",submit.mock.calls[0]![1],{waitMs:4000,linked:false});
  const append=dc.sent.at(-1) as unknown as {event_id:string;content:string};
  expect(Buffer.byteLength(append.content)).toBeLessThanOrEqual(500);
  expect(append.content).toContain("原文结果");
  dc.message({type:"error",error:{code:"invalid_event",client_event_id:append.event_id,message:"secret body"}});
  release();dc.message({type:"session.closed"});await vi.advanceTimersByTimeAsync(10);
  const archive=store.mock.calls.at(-1)![0];
  expect(archive.diagnostics?.at(-1)).toMatchObject({providerCode:"invalid_event",stage:"result-rejected"});
  expect(JSON.stringify(archive)).not.toContain("secret body");
});

it.each(["acked","rejected","unconfirmed"] as const)("relays only the matching native delegation result and archives it as %s",async(receipt)=>{
  const target={projectId:"current-authorized",sessionId:"active-session"};
  const replies=new Map<string,string|import("../../shared/mibo-voice").MiBoVoiceReply>();
  const {invoke,submit,store}=fixture({generation:()=>"gen",target:()=>target,store:async()=>{},seed:async()=>({rows:[],identity:{name:"Mip",personality:"",rules:""}}),
    reply:async(_generation,id)=>replies.get(id)});
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  expect({session:dc.session}).toMatchObject({session:{delegation:{type:"client",acknowledgement_delay_ms:800},
    instructions:expect.stringContaining("listing this device's configured MiBo projects")}});
  expect(JSON.stringify(dc.session)).toContain("unless I receive its matching publication or completion receipt");
  expect((dc.session as unknown as {instructions:string}).instructions).not.toMatch(/Delegate only|direct request for work|not quotes/u);
  const words=["嗯，就查所有的吧，","先看看都有哪些项目，项目列表列出来"];
  dc.message({type:"session.input_transcript.delta",event_id:"first",delta:words[0],start_ms:800,end_ms:1000});
  dc.message({type:"session.delegation.created",offset_ms:1000,delegation:{target:"client",id:"real-id"}});
  dc.message({type:"session.input_transcript.delta",event_id:"last",delta:words[1],start_ms:1040,end_ms:1600});
  const statuses=()=>dc.sent.filter(row=>(row as unknown as {delegation_id:string}).delegation_id==="real-id");
  expect(statuses()).toMatchObject([]);
  expect(submit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1250);
  expect(submit).toHaveBeenCalledExactlyOnceWith(words.join(""),expect.any(String),expect.objectContaining({target}));
  const actual=submit.mock.calls[0]![1] as string;
  expect(statuses()).toMatchObject([{type:"session.thinking.append",content:expect.stringContaining("原始请求已进入 MiBo 的对话队列")}]);
  replies.set(randomUUID(),"不是本请求的结果");
  replies.set(actual,"已授权项目：项目甲、项目乙。");
  await vi.advanceTimersByTimeAsync(1600);
  const returned=statuses().at(-1) as {type:string;event_id:string;content:string};
  expect(returned).toMatchObject({type:"session.commentary.append",content:expect.stringContaining("项目甲、项目乙")});
  expect(JSON.stringify(statuses())).not.toContain("不是本请求");
  dc.message({type:"session.thinking.appended",client_event_id:returned.event_id});
  dc.message({type:"session.commentary.appended",client_event_id:randomUUID()});
  invoke("voice-stop",id);
  if(receipt==="acked"){
    dc.message({type:"session.commentary.appended",client_event_id:returned.event_id});
    dc.message({type:"session.commentary.appended",client_event_id:returned.event_id});
  }else if(receipt==="rejected"){
    dc.message({type:"error",error:{client_event_id:returned.event_id,message:"不要存服务商返回的正文"}});
    dc.message({type:"session.commentary.appended",client_event_id:returned.event_id});
  }
  dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const record=store.mock.calls.map(([r])=>r).find(r=>r.completed)!;
  expect(record.handoffs).toEqual([{requestId:actual,fragments:["first","last"],delivery:"voice"}]);
  expect(record.diagnostics?.map(d=>d.stage)).toEqual(["native","accepted","result","result-sent",`result-${receipt}`]);
  expect(record.diagnostics?.slice(-2)).toMatchObject(Array.from({length:2},()=>({
    delegationId:"real-id",requestId:actual,clientEventId:returned.event_id,
  })));
  expect(JSON.stringify(record.diagnostics)).not.toMatch(/项目甲|不要存服务商返回的正文/u);
  expect(statuses().filter(row=>row.type==="session.commentary.append")).toHaveLength(1);
});

it("does not submit a recognized status query or a text request without a real native delegation",async()=>{
  const {invoke,submit}=fixture();
  await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"status",delta:"你帮我看一下这个项目现在什么状态",start_ms:100,end_ms:900});
  await vi.advanceTimersByTimeAsync(3000);
  dc.message({type:"session.input_transcript.delta",event_id:"written",delta:"把你刚才说的结论发到聊天里",start_ms:4500,end_ms:5000});
  await vi.advanceTimersByTimeAsync(3000);
  expect(submit).not.toHaveBeenCalled();
  expect(dc.sent.filter(row=>row.type==="session.thinking.append"||row.type==="session.commentary.append")).toEqual([]);
});

it("distinguishes actual Pi failure from a queue receipt without inferring project scope locally",async()=>{
  const {invoke,submit}=fixture({generation:()=>"gen",target:()=>null,store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    reply:async()=>({text:"当前设备没有该项目的查看授权。",hasFiles:false,outcome:"failed"})});
  await invoke("voice-start");
  const dc=peers[0]!;dc.ready();dc.message({type:"session.started"});
  const spoken="项目现在做到哪儿了";
  dc.message({type:"session.input_transcript.delta",event_id:"ask",delta:spoken,start_ms:20,end_ms:780});
  dc.message({type:"session.delegation.created",offset_ms:780,delegation:{target:"client",id:"denied"}});
  await vi.advanceTimersByTimeAsync(1250);
  expect(submit).toHaveBeenCalledExactlyOnceWith(spoken,expect.any(String),expect.objectContaining({target:null}));
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toMatchObject([{delegation_id:"denied",
    content:expect.stringContaining("没有该项目的查看授权")}]);
});

it("rechecks the latest same native utterance if speech arrives while fetching the MiBo boundary",async()=>{
  let views=0,release!:()=>void;
  const viewBarrier=new Promise<void>(resolve=>{release=resolve;});
  const {invoke,submit}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    beforeView:async()=>{if(++views>1)await viewBarrier;}
  });
  const call=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"first",delta:"帮我看当前项目，",start_ms:100,end_ms:500});
  dc.message({type:"session.delegation.created",offset_ms:500,delegation:{id:"once",target:"client"}});
  await vi.advanceTimersByTimeAsync(1205);
  expect(views).toBe(2);
  dc.message({type:"session.input_transcript.delta",event_id:"tail",delta:"记得用刚才约定的范围。",start_ms:760,end_ms:990});
  await vi.advanceTimersByTimeAsync(1205);
  expect(views).toBe(3);
  release();await vi.advanceTimersByTimeAsync(3);
  expect(submit).toHaveBeenCalledExactlyOnceWith("帮我看当前项目，记得用刚才约定的范围。",expect.any(String),expect.any(Object));
  invoke("voice-stop",call);dc.message({type:"session.closed"});
});

it.each([false,true])("waits for a slow boundary without expiring a genuine transcript (hangup=%s)",async hangup=>{
  let views=0,release!:()=>void;
  const gate=new Promise<void>(r=>{release=r;});
  const {invoke,submit}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    beforeView:async()=>{if(++views>1)await gate;}});
  const call=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.delegation.created",offset_ms:500,delegation:{id:"slow",target:"client"}});
  await vi.advanceTimersByTimeAsync(9300);
  dc.message({type:"session.input_transcript.delta",event_id:"spoken",delta:"核对安排",start_ms:120,end_ms:520});
  await vi.advanceTimersByTimeAsync(7200);
  expect(submit).not.toHaveBeenCalled();
  const remarks=()=>dc.sent.filter(row=>row.type==="session.commentary.append");
  expect(remarks()).toHaveLength(0);
  if(hangup)invoke("voice-stop",call);
  release();await vi.advanceTimersByTimeAsync(5);
  if(hangup){expect(submit).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(11000);expect(remarks()).toHaveLength(0);}
  else {expect(submit).toHaveBeenCalledExactlyOnceWith("核对安排",expect.any(String),expect.any(Object));invoke("voice-stop",call);}
});

it("keeps an accepted image linked in the same call if a real answer takes longer than 90 seconds",async()=>{
  const reply: {answer?: string} = {};
  const {invoke,owner,transport}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    reply:async()=>reply.answer,inputReceipt:async()=>({accepted:true,imageCount:1})});
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  transport.trackTypedSend(owner as never,{requestId:randomUUID(),text:"这张图里是什么",boundary:{generation:"gen"}})?.accept("accepted");
  await vi.advanceTimersByTimeAsync(94_000);
  expect(dc.sent.filter(row=>row.type==="session.thinking.append")).toEqual([]);
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toHaveLength(0);
  const answer="图里有一个只读的状态卡。"; reply.answer=answer;
  await vi.advanceTimersByTimeAsync(6500);
  const latest=dc.sent.at(-1) as unknown as {type:string;event_id:string;content:string};
  expect(latest).toMatchObject({type:"session.thinking.append",content:expect.stringContaining(answer)});
  dc.message({type:"error",error:{client_event_id:latest.event_id}});
  expect(dc.sent.filter(row=>row.type==="session.commentary.append")).toMatchObject([{content:expect.stringContaining(answer)}]);
  invoke("voice-stop",id);
});

it("notifies the same hidden mode once on connected and once immediately on hangup, independently of the transcript tail",async()=>{
  const mode=vi.fn(async (_host:string,_event:DesktopVoiceModeEvent)=>true);
  const {invoke,transport,store}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),mode});
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();
  expect(mode).not.toHaveBeenCalled();
  expect(transport.reconcileIdle({boundary:{generation:"gen"}})).toBeUndefined();
  dc.message({type:"session.started"});dc.message({type:"session.started"});
  invoke("voice-stop",id);
  expect(mode.mock.calls.map(([host,e])=>[host,"id" in e?e.id:undefined,e.generation,e.event])).toEqual([
    ["local-fixture",id,"gen","started"],["local-fixture",id,"gen","ended"],
  ]);
  expect(dc.sent.at(-1)?.type).toBe("session.close");
  expect(transport.reconcileIdle({boundary:{generation:"gen"}})).toBeUndefined();
  dc.message({type:"session.output_transcript.delta",event_id:"tail",delta:"tail",start_ms:3,end_ms:200});
  dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(0);
  expect(mode).toHaveBeenCalledTimes(2);
  expect(store.mock.calls.flatMap(([record])=>record.fragments).filter(fragment=>fragment.id==="tail")).toHaveLength(1);
  await transport.reconcileIdle({boundary:{generation:"gen"}});
  expect(mode).toHaveBeenLastCalledWith("local-fixture",{generation:"gen",event:"reconcile-idle",observedAt:expect.any(Number)});
});

it("never enters mode when an unconnected call stops, but ends a connected call on socket disconnect",async()=>{
  const mode=vi.fn(async (_host:string,_event:DesktopVoiceModeEvent)=>true);
  const {invoke}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),mode});
  const pending=await invoke("voice-start");
  invoke("voice-stop",pending);
  await vi.advanceTimersByTimeAsync(0);
  expect(mode).not.toHaveBeenCalled();
  const connected=await invoke("voice-start");
  const dc=peers[1]!;
  dc.ready();dc.message({type:"session.started"});
  dc.closed();
  expect(mode.mock.calls.map(([,e])=>["id" in e?e.id:undefined,e.event])).toEqual([[connected,"started"],[connected,"ended"]]);
  await vi.advanceTimersByTimeAsync(0);
});

it.each(["voice","chat","both","unconfirmed"] as const)("routes a model-selected native delivery %s without guessing words or publication",async(destination)=>{
  const raw="原始口述内容，含空白  ";
  const answer="真实处理结果，正文不重复。";

  const {invoke,store,submit}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    reply:async()=>({text:answer,hasFiles:false,...(destination==="voice"?{}:{delivery:destination==="both"?"both":"chat"}),...(destination==="voice"?{relay:true as const}:destination==="chat"||destination==="both"?{published:true as const}:{})}),
  });
  const call=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"native-turn",delta:raw,start_ms:100,end_ms:950});
  dc.message({type:"session.delegation.created",offset_ms:950,delegation:{id:"native-destination",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit).toHaveBeenCalledExactlyOnceWith(raw,expect.any(String),expect.any(Object));
  const remarks=dc.sent.filter(row=>row.type==="session.commentary.append");
  if(destination==="voice"||destination==="both"){
    expect(remarks).toMatchObject([{content:expect.stringContaining(answer)}]);
    expect(JSON.stringify(remarks)).toContain(destination==="both"?"唯一已发布正文":"未显示在主聊天");
  }else{
    expect(remarks).toHaveLength(0); // silent receipt, not another reply
    expect(dc.sent.some(row=>row.type==="session.thinking.append"&&String("content" in row ? row.content : "").includes(destination==="chat"?"书面答复已显示在主聊天":"没有实际发布到主聊天的回执"))).toBe(true);
    if(destination==="chat"){
      expect(dc.sent.filter(row=>row.type==="session.thinking.append")).toEqual(expect.arrayContaining([
        expect.objectContaining({content:expect.stringContaining(answer)}),
      ]));
    }else expect(JSON.stringify(dc.sent)).not.toContain(answer);
  }
  invoke("voice-stop",call);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const final=store.mock.calls.find(([r])=>r.completed)?.[0];
  expect(final?.handoffs).toMatchObject([{requestId:submit.mock.calls[0]?.[1],fragments:["native-turn"],delivery:"voice"}]);
});


const qwenUpdated={type:"session.updated",session:{model:"qwen-audio-4.0-realtime-preview",delegation:{type:"client"},transport:{type:"rtc",sdp:qwenSdp}}};
async function openQwen(ipc:(name:string,...params:unknown[])=>unknown){
  const {id,provider}=await ipc("voice-start") as {id:string;provider:string};
  expect(provider).toBe("qwen");
  const answer=ipc("voice-rtc-offer",id,qwenSdp);
  const ws=control.sockets[0] as Socket;
  ws.emit("open");
  ws.message({type:"session.created"});
  ws.message(qwenUpdated);
  expect(await answer).toBe(qwenSdp);
  ipc("voice-rtc-event",id,"ready");
  return {id,ws};
}

it("runs BaiLian through the desktop entry: workspace/RTC handshake, media isolation, native delegation, scoped result and archive", async()=>{
  const {ipc:invoke,store,submit,owner}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({identity:{name:"MiBo",personality:"",rules:""},rows:[]}),reply:async()=>"三个项目"});
  for(const change of [{action:"save",workspaceId:"ws-fixture",apiKey:"sk-fixture-test"}, {action:"voice",voice:"qingyou"},{action:"select"}])
    invoke("voice-save-settings",{provider:"qwen",instanceId:"local-fixture",...change});
  const {id,ws}=await openQwen(invoke);
  expect(ws.url).toBe("wss://ws-fixture.cn-beijing.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live");
  expect(ws.sent[0]).toMatchObject({type:"session.update",session:{model:"qwen-audio-4.0-realtime-preview",voice:"qingyou",turn_detection:{type:"duplex"},delegation:{type:"client"},transport:{type:"rtc",sdp:qwenSdp}}});
  expect(ws.sent[0]?.session).not.toHaveProperty("input");
  expect(control.handlers.has("mintbot:voice-audio")).toBe(false);
  ws.message({type:"session.output_audio.delta",delta:"AAAAAA=="});
  expect(owner.send.mock.calls.some(([c])=>c==="mintbot:voice-output")).toBe(false);
  expect(fetch).not.toHaveBeenCalled(); // The OpenAI offer endpoint must not see Qwen credentials.
  ws.message({type:"session.input_transcript.delta",event_id:"user-1",start_ms:100,end_ms:1250,delta:"查我实际的项目。"});
  ws.message({type:"session.delegation.created",event_id:"evt-1",delegation_id:"task-1",offset_ms:1250,summary:"查项目"});
  await vi.advanceTimersByTimeAsync(1350);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(ws.sent).toContainEqual(expect.objectContaining({type:"session.commentary.append",delegation_id:"task-1",content:expect.stringContaining("三个项目")}));
  invoke("voice-stop",id);expect(ws.sent.at(-1)).toMatchObject({type:"session.close",event_id:expect.any(String)});
  ws.message({type:"session.closed"});await vi.advanceTimersByTimeAsync(1);
  expect(store.mock.calls.some(([r])=>r.completed)).toBe(true);
  expect(store.mock.calls.some(([r])=>r.fragments.some(f=>f.text==="查我实际的项目。"))).toBe(true);
});


it("does not queue or falsely deduplicate unsupported silent Qwen typed updates",async()=>{
  let imageCount=0;
  const reply=vi.fn(async()=>"已核实的答复");
  const {ipc:invoke,owner,transport}=fixture({generation:()=>"gen",store:async()=>{},
    seed:async()=>({identity:{name:"MiBo",personality:"",rules:""},rows:[]}),
    reply,inputReceipt:async()=>({accepted:true,imageCount})});
  invoke("voice-save-settings",{provider:"qwen",instanceId:"local-fixture",action:"save",workspaceId:"ws-fixture",apiKey:"sk-fixture-test"});
  invoke("voice-save-settings",{provider:"qwen",instanceId:"local-fixture",action:"select"});
  const {id:callId,ws}=await openQwen(invoke);
  const input={requestId:randomUUID(),text:"普通文字留言",boundary:{generation:"gen"}};
  const accept=()=>transport.trackTypedSend(owner as never,input)?.accept("accepted");
  accept();
  await vi.advanceTimersByTimeAsync(10000);
  accept();
  await vi.advanceTimersByTimeAsync(10000);
  expect(reply).not.toHaveBeenCalled(); // no orphan queue or repeated polling
  expect(ws.sent.map(event=>event.type)).toEqual(["session.update"]);
  // A corrected authoritative attachment receipt remains eligible. The skipped
  // update must not poison typedDelivered or leave the ID in the pending map.
  imageCount=1;
  accept();
  await vi.advanceTimersByTimeAsync(1);
  expect(reply).toHaveBeenCalledTimes(1);
  expect(ws.sent.at(-1)).toMatchObject({type:"session.commentary.append",content:expect.stringContaining("已核实的答复")});
  invoke("voice-stop",callId);ws.message({type:"session.closed"});
});

it("mirrors only the phase and connected time to other windows; observers cannot own audio or end a call",async()=>{
  const {owner,invoke,store}=fixture();
  const observer=Object.assign(new EventEmitter(),{send:vi.fn(),isDestroyed:()=>false});
  const fromOther=(method:string,...args:unknown[])=>control.handlers.get("mintbot:"+method)!({sender:observer},...args);
  expect(fromOther("voice-presence")).toBeNull();
  const id=await invoke("voice-start");
  expect(fromOther("voice-presence")).toMatchObject({phase:"connecting"});
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  expect(invoke("voice-presence")).toBeNull();
  expect(fromOther("voice-presence")).toEqual({phase:"connected",connectedAt:expect.any(Number)});
  expect(permitsMiBoLiveAudio(observer as never)).toBe(false);
  fromOther("voice-stop",id);observer.emit("destroyed");
  expect(fromOther("voice-presence")).toMatchObject({phase:"connected"});
  await expect(fromOther("voice-start")).rejects.toThrow();
  expect(peers).toHaveLength(1);expect(control.sockets).toHaveLength(0);
  owner.emit("destroyed");dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  expect(fromOther("voice-presence")).toBeNull();
  expect(store.mock.calls.filter(([record])=>record.completed)).toHaveLength(1);
});

it("uses the independent WebRTC offer and keeps the same MiBo delegation and archival lifecycle",async()=>{
  const {ipc:invoke,owner,submit,store}=fixture();
  const sdp="v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
  const fetcher=vi.fn(async()=>new Response(JSON.stringify({session:{id:"livesession-remote"},transport:{sdp}})));
  vi.stubGlobal("fetch",fetcher);
  try{
    const {id,provider}=await invoke("voice-start") as {id:string;provider:string};
    expect(provider).toBe("openai");
    expect(control.sockets).toHaveLength(0);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await invoke("voice-rtc-offer",id,sdp)).toBe(sdp);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://api.openai.com/v1/live/sessions",expect.objectContaining({method:"POST",redirect:"error"}));
    const request=fetcher.mock.calls as unknown as Array<[string,{body:string}]>;
    expect(JSON.parse(request[0]![1].body)).toMatchObject({session:{model:"gpt-live-1.1",store:false,delegation:{type:"client"}},transport:{sdp,type:"webrtc"}});
    expect(JSON.parse(request[0]![1].body).session.audio.format).toBeUndefined();
    const relay=(event:object)=>invoke("voice-rtc-event",id,"message",JSON.stringify(event));
    invoke("voice-rtc-event",id,"ready");
    relay({type:"session.started",session:{id:"different-session"}});
    expect(owner.send.mock.calls.some(([channel,state])=>channel==="mintbot:voice-state"&&state.phase==="connected")).toBe(false);
    relay({type:"session.started",session:{id:"livesession-remote"}});
    expect(owner.send.mock.calls.some(([channel,state])=>channel==="mintbot:voice-state"&&state.phase==="connected")).toBe(true);
    invoke("voice-rtc-event",id,"playing");
    relay({type:"session.input_transcript.delta",event_id:"request",delta:"核对安排",start_ms:900,end_ms:1100});
    relay({type:"session.delegation.created",offset_ms:1020,delegation:{id:"rtc-delegation",target:"client"}});
    await vi.advanceTimersByTimeAsync(1300);
    expect(submit).toHaveBeenCalledExactlyOnceWith("核对安排",expect.any(String),expect.any(Object));
    const commands=()=>owner.send.mock.calls.filter(([channel,_id,raw])=>channel==="mintbot:voice-rtc-command"&&typeof raw==="string").map(row=>JSON.parse(row[2]));
    expect(commands()).toContainEqual(expect.objectContaining({type:"session.thinking.append",delegation_id:"rtc-delegation"}));
    invoke("voice-stop",id);
    expect(commands().at(-1)).toEqual({type:"session.close"});
    relay({type:"session.output_transcript.delta",event_id:"rtctail",delta:"收尾。",start_ms:1200,end_ms:1400});
    relay({type:"session.closed"});
    await vi.advanceTimersByTimeAsync(2);
    expect(store.mock.calls.map(([r])=>r).filter(r=>r.completed)).toMatchObject([{id,complete:true,fragments:expect.arrayContaining([{id:"rtctail",role:"assistant",text:"收尾。",start:1200,end:1400}])}]);
  }finally{vi.unstubAllGlobals();}
});


it("passes the selected 1.2 model and its voice through the actual WebRTC session request",async()=>{
  const {ipc,invoke}=fixture();
  const instanceId="local-fixture";
  expect(ipc("voice-save-settings",{provider:"openai",instanceId,action:"select",model:"gpt-live-1.2"})).toMatchObject({model:"gpt-live-1.2",configured:true});
  ipc("voice-save-settings",{provider:"openai",instanceId,action:"voice",voice:"bailin"});
  const id=await invoke("voice-start");
  const call=peers[0]!;
  expect(call.session).toMatchObject({model:"gpt-live-1.2",audio:{output:{voice:"bailin"}}});
  invoke("voice-stop",id);
  call.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
});

it("never falls back to a WebSocket media connection when the SDP offer fails",async()=>{
  const {ipc,owner}=fixture();
  const {id}=await ipc("voice-start") as {id:string};
  const fetcher=vi.fn(async()=>new Response(null,{status:403}));
  vi.stubGlobal("fetch",fetcher);
  await expect(ipc("voice-rtc-offer",id,audioSdp)).rejects.toThrow("403");
  await vi.advanceTimersByTimeAsync(30000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(control.sockets).toHaveLength(0);
  expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1]).toMatchObject({phase:"ended"});
});

const callOptions={generation:()=>"gen",store:async()=>{},seed:async()=>({
  identity:{name:"MiBo",personality:"",rules:"",persona:"cool" as const},rows:[],
})};
const enableQwen=(f:ReturnType<typeof fixture>)=>{
  f.ipc("voice-save-settings",{provider:"qwen",instanceId:"local-fixture",action:"save",workspaceId:"ws-fixture",apiKey:"sk-fixture-test"});
  f.ipc("voice-save-settings",{provider:"qwen",instanceId:"local-fixture",action:"select"});
};
const frontendPet=(id:string,raw:unknown,name="mibo_perform")=>({
  type:"session.event",event:{type:"response.output_item.added",item:{
    type:"function_call",status:"completed",call_id:id,name,arguments:JSON.stringify(raw),
  }},
});

it("routes only Qwen frontend calls through actual MCP with a single scoped receipt, without dispatching text",async()=>{
  const send=vi.fn(()=>true);
  let busy=false;
  const f=fixture({...callOptions,bindVoicePet:()=>({avatar:"maid",persona:"gentle",reserve:()=>busy?undefined:send})});
  enableQwen(f);
  const {ws,id}=await openQwen(f.ipc);
  vi.useRealTimers();
  expect(ws.sent[0]?.session).toMatchObject({tools:[{type:"function",name:"mibo_perform",parameters:{required:["steps"]}}]});
  expect(JSON.stringify(ws.sent[0])).toContain("parallel");
  const message=frontendPet("first",{steps:[{action:"greet"},{action:"wave",side:"right",parallel:[{action:"blink"}]}]});
  f.ipc("voice-rtc-event",id,"message",JSON.stringify(message));
  ws.message({...message,type:"response.event"});
  ws.message({...message,event:{...message.event,item:{...message.event.item,status:"in_progress"}}});
  expect(send).not.toHaveBeenCalled();
  ws.message(message);ws.message(message);
  await vi.waitFor(()=>expect(ws.sent).toHaveLength(2));
  expect(send).toHaveBeenCalledExactlyOnceWith({steps:[
    {action:"bow"},{action:"smile"},
    {action:"wave",side:"right",parallel:[{action:"blink"}]},
  ]});
  const result=(call_id:string,accepted:boolean)=>expect.objectContaining({type:"session.item.create",item:{
    type:"function_call_output",call_id,output:JSON.stringify({accepted,receipt:accepted?"received":"not_delivered"}),
  }});
  expect(ws.sent).toContainEqual(result("first",true));
  const denied=[frontendPet("target",{deviceId:"foreign",steps:[{action:"wave"}]}),
    frontendPet("task",{steps:[{action:"complete"}]}),frontendPet("code",{steps:[{action:"eval"}]}),
    frontendPet("send",{text:"work"},"send")];
  for(const [i,ev] of denied.entries()){
    ws.message(ev);await vi.waitFor(()=>expect(ws.sent).toHaveLength(i+3));
    expect(ws.sent).toContainEqual(result(ev.event.item.call_id,false));
  }
  busy=true;
  ws.message(frontendPet("busy",{steps:[{action:"wave"}]}));
  await vi.waitFor(()=>expect(ws.sent).toContainEqual(result("busy",false)));
  f.ipc("voice-stop",id);
  busy=false;
  ws.message(frontendPet("late",{steps:[{action:"wave"}]}));
  ws.message({type:"session.closed"});
  expect(send).toHaveBeenCalledOnce();
  expect(f.submit).not.toHaveBeenCalled();
});

it("does not offer tools on a disabled desktop or claim receipt on an unsolicited call",async()=>{
  const f=fixture(callOptions);
  enableQwen(f);
  const {ws}=await openQwen(f.ipc);
  expect(ws.sent[0]?.session).not.toHaveProperty("tools");
  ws.message(frontendPet("disabled",{steps:[{action:"wave"}]}));
  await vi.advanceTimersByTimeAsync(10);
  expect(ws.sent.at(-1)).toMatchObject({item:{output:expect.stringContaining('"accepted":false')}});
  expect(f.submit).not.toHaveBeenCalled();
  ws.message({type:"session.closed"});
});

it.each(["请先挥挥手，再点点头。","跟我打个招呼吧","挥手，帮我查一下报表。","不对，还是算了。"])("dispatches bound GPT speech once without a local gesture: %s",async text=>{
  const send=vi.fn(()=>true),reserve=vi.fn(()=>send);
  const f=fixture({...callOptions,bindVoicePet:()=>({avatar:"teacher",persona:"free",reserve})});
  const callId=await f.invoke("voice-start");const dc=peers[0]!;
  expect(dc.session).not.toHaveProperty("tools");
  dc.ready();dc.message({type:"session.started"});
  dc.message(frontendPet("spoof",{steps:[{action:"wave"}]}));
  dc.message({type:"session.input_transcript.delta",event_id:"t1",start_ms:1,end_ms:500,delta:text});
  await vi.advanceTimersByTimeAsync(1600);
  expect(reserve).not.toHaveBeenCalled();expect(f.submit).not.toHaveBeenCalled();
  dc.message({type:"session.delegation.created",offset_ms:500,delegation:{id:"first",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  expect(f.submit).toHaveBeenCalledExactlyOnceWith(text,expect.any(String),expect.anything(),{callId,ticket:expect.objectContaining({id:expect.any(String),persona:"free"})});
  expect(send).not.toHaveBeenCalled();
  const {ticket}=f.submit.mock.calls[0]![3] as {ticket:object};
  const performance={steps:[{action:"nod"}]};
  expect(f.transport.performVoicePet({ticket:{...ticket,id:randomUUID()},performance})).toBe(false);
  expect(f.transport.performVoicePet({ticket,performance})).toBe(true);
  expect(f.transport.performVoicePet({ticket,performance})).toBe(false);
  expect(send).toHaveBeenCalledExactlyOnceWith(performance);
  dc.message({type:"session.input_transcript.delta",event_id:"t2",start_ms:4000,end_ms:5000,delta:"再来一次"});
  dc.message({type:"session.delegation.created",offset_ms:5000,delegation:{id:"second",target:"client"}});
  await vi.advanceTimersByTimeAsync(1400);
  const next=f.submit.mock.calls[1]![3] as {ticket:object};
  dc.message({type:"session.closed"});
  expect(f.transport.performVoicePet({ticket:next.ticket,performance})).toBe(false);
  expect(send).toHaveBeenCalledOnce();
});

it.each(["overdue","hung-up"] as const)("does not keep waiting on a stalled result RPC after the call is %s",async(end)=>{
  let respond!:(result:string)=>void;
  const hit=vi.fn(async(_generation:string,_requestId:string)=>new Promise<string>(resolve=>{respond=resolve;}));
  const {invoke,submit,owner,store}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),reply:hit});
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"test-user",delta:"检查一下结果",start_ms:0,end_ms:400});
  dc.message({type:"session.delegation.created",offset_ms:400,delegation:{target:"client",id:"blocked"}});
  const callState=()=>owner.send.mock.calls.filter(([ch])=>ch==="mintbot:voice-state").at(-1)![1];
  await vi.advanceTimersByTimeAsync(1200);
  const requestId=submit.mock.calls[0]![1];
  expect(hit).toHaveBeenCalledExactlyOnceWith("gen",requestId);
  if(end==="overdue"){
    await vi.advanceTimersByTimeAsync(90_000);
    expect(callState().submitted).toBeUndefined();
    expect(callState().notice).toEqual({id:requestId,kind:"resultWaitTimedOut"});
  }else{
    invoke("voice-stop",id);
    dc.message({type:"session.closed"});
    await vi.advanceTimersByTimeAsync(1);
  }
  respond("late unique body");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(hit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(dc.sent)).not.toContain("late unique body");
  if(end==="overdue"){
    invoke("voice-stop",id);
    dc.message({type:"session.closed"});
    await vi.advanceTimersByTimeAsync(1);
  }
  const record=store.mock.calls.find(([r])=>r.completed)?.[0];
  expect(record?.diagnostics?.map(x=>x.stage)).toEqual(["native","accepted",...(end==="overdue"?["timeout"]:[])]);
});

it("recovers from a rejected result append and a failed read across three separate requests",async()=>{
  const attempts=new Map<string,number>();
  const {invoke,submit,owner,store}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),
    reply:async(_gen,req)=>{
      const count=(attempts.get(req)??0)+1;
      attempts.set(req,count);
      if(count===1)throw Error("transient read error");
      return "verified result "+attempts.size;
    }});
  const id=await invoke("voice-start");
  const dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  const state=()=>owner.send.mock.calls.filter(([ch])=>ch==="mintbot:voice-state").at(-1)![1];
  for(let i=1;i<=3;i++){
    const del="request-"+i;
    dc.message({type:"session.input_transcript.delta",event_id:"line-"+i,delta:"检查第 "+i+" 个结果",start_ms:10_000*i,end_ms:10_000*i+400});
    dc.message({type:"session.delegation.created",offset_ms:10_000*i+400,delegation:{target:"client",id:del}});
    await vi.advanceTimersByTimeAsync(2_701);
    const result=dc.sent.filter(x=>x.type==="session.commentary.append").at(-1) as {event_id:string;content:string;delegation_id:string}|undefined;
    expect(result).toMatchObject({delegation_id:del,content:expect.stringContaining("verified result "+i)});
    const event=(type:string)=>dc.message({type,client_event_id:result!.event_id});
    if(i===1){
      event("error");event("error");
      expect(state().notice).toEqual({id:submit.mock.calls[0]![1],kind:"resultDeliveryFailed"});
    }else{
      event("session.commentary.appended");event("error");
      expect(state().notice).toBeUndefined();
    }
    expect(state().phase).toBe("connected");
  }
  expect(submit).toHaveBeenCalledTimes(3);
  expect([...attempts.values()]).toEqual([2,2,2]);
  invoke("voice-stop",id);dc.message({type:"session.closed"});
  await vi.advanceTimersByTimeAsync(1);
  const record=store.mock.calls.find(([r])=>r.completed)?.[0];
  expect(record?.diagnostics?.filter(x=>x.stage.startsWith("result-")).map(x=>x.stage)).toEqual([
    "result-sent","result-rejected","result-sent","result-acked","result-sent","result-acked",
  ]);
});

it.each(["answer","hangup","timeout"] as const)("follows a real child-task receipt silently past 90 seconds (%s)",async ending=>{
  let final=false;
  const body="Windows 性能快照返回：CPU 2%，内存 31%。";
  const reply=vi.fn(async(_generation:string,_id:string)=>final
    ?{text:body,hasFiles:false,published:true as const}
    :{text:"",hasFiles:false,pending:true as const});
  const {invoke,submit,owner}=fixture({generation:()=>"gen",store:async()=>{},seed:async()=>({rows:[],identity:{name:"MiBo",personality:"",rules:""}}),reply});
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"status",delta:"查一下 Windows 当前性能",start_ms:0,end_ms:400});
  dc.message({type:"session.delegation.created",offset_ms:400,delegation:{target:"client",id:"windows-performance"}});
  const state=()=>owner.send.mock.calls.filter(([ch])=>ch==="mintbot:voice-state").at(-1)![1];
  const audible=()=>dc.sent.filter(row=>row.type==="session.commentary.append");
  await vi.advanceTimersByTimeAsync(95_000);
  const requestId=submit.mock.calls[0]![1];
  expect(state().submitted).toBe(requestId);
  expect(state().notice).toBeUndefined();
  expect(audible()).toEqual([]);
  const polls=reply.mock.calls.length;
  if(ending==="hangup"){
    invoke("voice-stop",id);dc.message({type:"session.closed"});
    final=true;await vi.advanceTimersByTimeAsync(15_000);
    expect(reply).toHaveBeenCalledTimes(polls);
    expect(audible()).toEqual([]);
  }else if(ending==="timeout"){
    await vi.advanceTimersByTimeAsync(510_000);
    expect(state().notice).toEqual({id:requestId,kind:"resultWaitTimedOut"});
    expect(audible()).toEqual([]);
    const lastPoll=reply.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reply).toHaveBeenCalledTimes(lastPoll);
    invoke("voice-stop",id);dc.message({type:"session.closed"});
  }else{
    final=true;await vi.advanceTimersByTimeAsync(4_000);
    expect(audible()).toMatchObject([{delegation_id:"windows-performance",content:expect.stringContaining(body)}]);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(audible()).toHaveLength(1);
    expect(state().submitted).toBeUndefined();
    invoke("voice-stop",id);dc.message({type:"session.closed"});
  }
  expect(submit).toHaveBeenCalledTimes(1);
  expect(reply.mock.calls.every(([gen,request])=>gen==="gen"&&request===requestId)).toBe(true);
});

it.each(["voice","chat","rejected","timeout"] as const)("preserves multipart live result data with ordered receipts and %s delivery",async(mode)=>{
  const answer='## 结果\n'+('“ '+"路径\\根"+" ❗ ").repeat(175)+'\n第 161 行：只有满足限制才执行 🧪';
  const {invoke,owner}=fixture({generation:()=>"gen",reply:async()=>({text:answer,hasFiles:false,
    ...(mode==="chat"?{published:true as const,delivery:"chat" as const}:{relay:true as const})})});
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"req",start_ms:20,end_ms:90,delta:"把详细结果留给我"});
  dc.message({type:"session.delegation.created",offset_ms:90,delegation:{id:"long-result",target:"client"}});
  await vi.advanceTimersByTimeAsync(1300);
  type Frame={type:string;event_id:string;content:string;delegation_id:string};
  const sent=()=>dc.sent as Frame[];
  const parts=()=>sent().filter(f=>f.content?.startsWith("[结果正文资料"));
  const audible=()=>sent().filter(f=>f.type==="session.commentary.append");
  expect(parts()).toHaveLength(1);
  expect(audible()).toHaveLength(0);
  const first=parts()[0]!;
  if(mode==="rejected"||mode==="timeout"){
    if(mode==="rejected")dc.message({type:"error",error:{client_event_id:first.event_id,code:"invalid_event"}});
    else await vi.advanceTimersByTimeAsync(8100);
    dc.message({type:"session.thinking.appended",client_event_id:first.event_id});
    expect(parts()).toHaveLength(1);
    expect(audible()).toHaveLength(0);
    expect(owner.send.mock.calls.filter(([channel])=>channel==="mintbot:voice-state").at(-1)?.[1].notice.kind).toBe("resultDeliveryFailed");
  }else{
    for(let i=0;i<parts().length;i++){
      const part=parts()[i]!;
      expect(part.type).toBe("session.thinking.append");
      expect(part.delegation_id).toBe("long-result");
      expect(Buffer.byteLength(part.content)).toBeLessThanOrEqual(500);
      expect(audible()).toHaveLength(0);
      dc.message({type:"session.commentary.appended",client_event_id:part.event_id});
      expect(parts()).toHaveLength(i+1);
      dc.message({type:"session.thinking.appended",client_event_id:part.event_id});
      dc.message({type:"session.thinking.appended",client_event_id:part.event_id});
    }
    const data=parts().map(p=>JSON.parse(p.content.split("\n")[1]!) as {part:number;total:number;text:string});
    expect(data.map(row=>row.part)).toEqual(data.map((_,i)=>i+1));
    expect(data.every(row=>row.total===data.length)).toBe(true);
    expect(data.map(row=>row.text).join("")).toBe(answer);
    expect(audible()).toHaveLength(mode==="chat"?0:1);
    expect(sent().at(-1)?.content).toContain("完整提供");
  }
  invoke("voice-stop",id);dc.message({type:"session.closed"});
});

it("keeps a late spoken qualification with its native delegation without a consecutive task cap",async()=>{
  const {invoke,submit}=fixture({generation:()=>"gen",reply:async()=>new Promise<string>(()=>{})});
  const id=await invoke("voice-start"),dc=peers[0]!;
  dc.ready();dc.message({type:"session.started"});
  dc.message({type:"session.input_transcript.delta",event_id:"first",start_ms:1,end_ms:400,delta:"不要改正式配置。"});
  dc.message({type:"session.delegation.created",offset_ms:400,delegation:{id:"ask-0",target:"client"}});
  dc.message({type:"session.output_transcript.delta",event_id:"native-ack",start_ms:500,end_ms:650,delta:"我看看"});
  dc.message({type:"session.input_transcript.delta",event_id:"last",start_ms:2300,end_ms:3050,delta:"只看服务是否在线。  "});
  await vi.advanceTimersByTimeAsync(1300);
  expect(submit.mock.calls[0]?.[0]).toBe("不要改正式配置。只看服务是否在线。  ");
  for(let i=1;i<=10;i++){
    const offset=4500+4000*i;
    dc.message({type:"session.input_transcript.delta",event_id:"later-"+i,start_ms:offset-400,end_ms:offset,delta:"后续请求 "+i});
    dc.message({type:"session.delegation.created",offset_ms:offset,delegation:{id:"ask-"+i,target:"client"}});
    await vi.advanceTimersByTimeAsync(1300);
  }
  expect(submit).toHaveBeenCalledTimes(11);
  invoke("voice-stop",id);dc.message({type:"session.closed"});
});

it("keeps complete turns under the OpenAI input limit and keeps Qwen independent of it",async()=>{
  const {prepareVoiceContinuation}=await import("./mibo-live-seed");
  const seed={identity:{name:"MiBo",personality:"",rules:""},rows:[]};
  const messages:MintBotChatMessage[]=Array.from({length:140},(_,i)=>({
    ref:String(i),role:i%2?"assistant":"user",text:"line "+i,timestamp:i,
    ...(i%2?{replyToRequestId:String(i-1)}:{requestId:String(i)}),
  }));
  const result=await prepareVoiceContinuation(messages,seed,"openai");
  expect(result.input).toHaveLength(40);
  expect(result.input[0]?.role).toBe("user");
  expect(result.seededReplies).toContain("138");
  expect(result.seededReplies).not.toContain("0");
  expect((await prepareVoiceContinuation(messages,seed,"qwen")).input).toHaveLength(40);
  const largeTurn=messages.slice(0,128).map((message,i)=>({...message,role:i===0?"user" as const:"assistant" as const}));
  expect((await prepareVoiceContinuation(largeTurn,seed,"openai")).input.map(m=>m.content[0]!.text)).toEqual(["line 0"]);
  expect((await prepareVoiceContinuation(largeTurn,seed,"qwen")).input).toHaveLength(128);
  const long=[{...messages[0]!,text:"长内容🙂".repeat(6000)},...messages.slice(1,4)];
  const short=await prepareVoiceContinuation(long,seed,"openai");
  expect(short.input.map(row=>row.content[0]?.text)).toEqual(["line 2","line 3"]);
  expect(short.partial).toBe(true);
  expect((await prepareVoiceContinuation(long,seed,"qwen")).input[0]?.content[0]?.text).toBe(long[0]!.text);
});

it("uses host continuation once and negotiates the actual session only from the client",async()=>{
  const input=[{role:"assistant" as const,content:[{type:"output_text" as const,text:"已核对的结论"}]}];
  const {invoke}=fixture({messages:[{ref:"outside",role:"user",timestamp:1,text:"界面历史不应再次加入"}],
    seed:async()=>({identity:{name:"MiBo",personality:"",rules:""},rows:[],continuation:{input,partial:false,seededReplies:[]}})});
  await invoke("voice-start");
  expect(peers[0]!.session.input).toMatchObject([...input,{role:"developer"}]);
  expect(JSON.stringify(peers[0]!.session)).not.toContain("界面历史不应再次加入");
});

it("applies the OpenAI token budget even to fewer than twenty complete exchanges",async()=>{
  const {prepareVoiceContinuation}=await import("./mibo-live-seed");
  const messages:MintBotChatMessage[]=Array.from({length:36},(_,i)=>({
    ref:String(i),role:i%2?"assistant":"user",timestamp:i,text:String(i)+"🙂".repeat(500),
  }));
  const openai=await prepareVoiceContinuation(messages,{rows:[]},"openai");
  expect(openai.partial).toBe(true);
  expect(openai.input.length).toBeGreaterThan(0);
  expect(openai.input.length).toBeLessThan(36);
  expect(openai.input.length%2).toBe(0);
  expect(openai.input.map(m=>m.content[0]!.text)).toEqual(messages.slice(-openai.input.length).map(m=>m.text));
  expect((await prepareVoiceContinuation(messages,{rows:[]},"qwen")).input).toHaveLength(36);
});

it("preserves an intact question or only the history marker when the newest exchange exceeds startup capacity",async()=>{
  const {prepareVoiceContinuation}=await import("./mibo-live-seed");
  const seed={identity:{name:"MiBo",personality:"",rules:""},rows:[]};
  const long="a long report ".repeat(5000);
  const messages:MintBotChatMessage[]=[
    {ref:"q",requestId:"request",timestamp:100,role:"user",text:"分析这个项目"},
    {ref:"a",replyToRequestId:"request",timestamp:200,role:"assistant",text:long},
  ];
  const continuation=await prepareVoiceContinuation(messages,seed,"openai");
  expect(continuation).toMatchObject({partial:true,omittedAt:200,seededReplies:[]});
  expect(continuation.input.map(row=>row.content[0]!.text)).toEqual(["分析这个项目"]);
  expect(buildLiveSeed([],{...seed,continuation}).instructions).toContain("回复未载入");
  messages[0]!.text=long;
  const omitted=await prepareVoiceContinuation(messages,seed,"openai");
  expect(omitted.input).toEqual([]);
  expect(buildLiveSeed([],{...seed,continuation:omitted}).instructions).toContain("未载入正文");
  expect((await prepareVoiceContinuation([],seed,"openai")).omittedAt).toBeUndefined();
});
