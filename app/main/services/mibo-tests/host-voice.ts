import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile } from "../mintbot-generation";
import { MintBotTimeline } from "../mintbot-timeline";
import type { MintBotView } from "../../../shared/mintbot";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerVoice({ fixtureGeneration, fixture, fixtureIpc, gate, wireToolPrefix, toolNames, openTopicFixture }: HostFixture) {
  it("projects durable scoped raw voice history once into the outgoing Pi provider request", async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-voice-pi-"));
    vi.useFakeTimers({toFake:["Date"]});
    try{
      const {ipc,faux,base}=await openTopicFixture(home);
      const {voiceHistory}=await import("../mintbot-voice-history");
      const start=Date.now()-30_000;
      voiceHistory(base,"unrelated").append({id:randomUUID(),generation:"unrelated",completed:true,complete:true,mediaStarted:start,
        fragments:[{id:"private",role:"user",start:0,end:100,text:"其他对话不应带入"}]});
      const store=voiceHistory(base,fixtureGeneration);
      const requestId=randomUUID();
      store.append({id:randomUUID(),generation:fixtureGeneration,completed:true,complete:true,mediaStarted:start,
        fragments:[
          {id:"user",role:"user",start:20,end:150,text:"授权查找周四资料"},
          {id:"assistant",role:"assistant",start:180,end:290,text:"文件名叫蓝夹子。"},
        ], handoffs:[{requestId,fragments:["user"]}]});
      const observed:string[]=[];
      faux.setResponses([context=>{
        observed.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("已看见之前的语音。");
      }]);
      const current=await ipc("view") as MintBotView;
      await ipc("send",{text:"授权查找周四资料",requestId,boundary:{generation:current.generation,sequence:current.sequence}});
      await vi.waitFor(()=>expect(observed).toHaveLength(1));
      expect(observed[0]).toContain("文件名叫蓝夹子。");
      expect(observed[0]).not.toContain("其他对话不应带入");
      expect(observed[0]?.match(/授权查找周四资料/gu)).toHaveLength(1);
      expect(await (await ipc("view") as MintBotView).messages.some(row=>row.text==="文件名叫蓝夹子。")).toBe(false);
    } finally {
      await fixture.pause?.(true);
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("reopens an intact Pi journal after voice hangup during a tool and sends DeepSeek one genuine result per call", async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-voice-tool-wire-"));
    const directory=path.join(home,"mintbot"), file=botSessionFile(directory,fixtureGeneration);
    mkdirSync(directory);vi.stubEnv("EASYMINT_HOME",home);vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const base=Date.now();vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(base);
    const signal=new AbortController().signal;
    try {
      const {botSessionFactory}=await import("../mintbot-session"),{voiceHistory}=await import("../mintbot-voice-history");
      const {Type}=await import("typebox");
      const {stream}=await import("@earendil-works/pi-ai/api/openai-completions");
      const {DEEPSEEK_MODELS}=await import("@earendil-works/pi-ai/providers/deepseek.models");
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-live-overlap",models:[{id:"fixture",contextWindow:64000,maxTokens:800,input:["text","image"]}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      const voice=voiceHistory(directory,fixtureGeneration), callId=randomUUID(), handoff=randomUUID();
      const host={base:home,generation:fixtureGeneration,active:()=>true,cycle:()=>0};
      const open=botSessionFactory(host,{getSettings:()=>({})} as Parameters<typeof botSessionFactory>[1],directory,file,
        ()=>({name:"MiBo",style:"maid"}),()=>true).openAgent;
      const entered=gate(),resume=gate();
      let captured:Parameters<FauxResponseFactory>[0]|undefined;
      const execute=vi.fn(async(id:string)=>{
        entered.release();await resume.ready;
        return {content:[{type:"text" as const,text:"GENUINE_RESULT_"+id}],details:{}};
      });
      const tool={name:"read_fixture",label:"Read sample",description:"read a synthetic sample",parameters:Type.Object({}),execute};
      faux.setResponses([fauxAssistantMessage("Screenshot received."),fauxAssistantMessage([
        fauxToolCall("read_fixture",{},{id:"one"}),fauxToolCall("read_fixture",{},{id:"two"}),
      ],{stopReason:"toolUse",timestamp:base+100}),fauxAssistantMessage("Finished.",{timestamp:base+210}),
        context=>{captured=context;return fauxAssistantMessage("Continued.");}]);
      const active=await open({systemPrompt:"offline fixture",file,customTools:[tool],foregroundPolicy:{signal}});
      try{
        await active.prompt("Look at the screenshot.",{images:[{type:"image",mimeType:"image/png",data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="}]});
        vi.setSystemTime(base+100);const replying=active.prompt("Check the sample.");
        await entered.ready;
        vi.setSystemTime(base+150);
        voice.append({generation:fixtureGeneration,id:callId,mediaStarted:base,completed:true,complete:true,handoffs:[{requestId:handoff,fragments:["delegated"]}],
          fragments:[{id:"delegated",role:"user",text:"Check the sample.",start:80,end:85},{id:"tail",role:"assistant",text:"REAL_VOICE_TAIL",start:150,end:152}]});
        vi.setSystemTime(base+200);resume.release();await replying;
      }finally{resume.release();active.dispose();}
      // Previously failed human turns may already be in this journal; the SDK handles them.
      const journal=SessionManager.open(file,directory);
      journal.appendMessage({role:"user",content:"Previous attempt",timestamp:base+220});
      journal.appendMessage(fauxAssistantMessage([],{stopReason:"error",errorMessage:"fixture previous HTTP 400",timestamp:base+222}));
      const oldJournal=readFileSync(file);
      vi.setSystemTime(base+300);
      const next=await open({systemPrompt:"offline fixture",file,customTools:[tool],foregroundPolicy:{signal,voiceRows:voice.rows(Infinity,id=>id===handoff)}});
      try {await next.prompt("Continue please.");} finally{next.dispose();}
      expect(readFileSync(file).subarray(0,oldJournal.length)).toEqual(oldJournal);
      type Wire={role:string;tool_calls?:{id:string}[];tool_call_id?:string;content?:unknown};
      let wire:Wire[]=[];
      const target=DEEPSEEK_MODELS["deepseek-flash"];
      const answer=await stream(target,captured!,{apiKey:"offline-fixture",fetch:async(_url,init)=>{
        wire=JSON.parse(String(init?.body)).messages;
        // This is the actual SDK's final HTTP request body. No network or API credential.
        return new Response('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          {headers:{"Content-Type":"text/event-stream"}});
      }}).result();
      expect(answer.stopReason).toBe("stop");
      const i=wire.findIndex(row=>row.tool_calls?.length===2);
      expect(i).toBeGreaterThan(-1);
      expect(wire.slice(i+1,i+3).map(r=>[r.role,r.tool_call_id,r.content])).toEqual([
        ["tool","one","GENUINE_RESULT_one"],["tool","two","GENUINE_RESULT_two"]]);
      expect(wire.filter(r=>r.role==="tool")).toHaveLength(2);
      expect(wire.findIndex(r=>JSON.stringify(r.content).includes("REAL_VOICE_TAIL"))).toBeGreaterThan(i+2);
      expect(JSON.stringify(wire).match(/REAL_VOICE_TAIL/g)).toHaveLength(1);
      expect(JSON.stringify(wire).match(/Check the sample\./g)).toHaveLength(1);
      expect(voice.call(callId)?.fragments).toHaveLength(2);
    }finally{vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("keeps current output and marks a steered send read only once its actual provider call starts",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-model-read-host-"));
    const firstSeen=gate(),releaseFirst=gate(),secondSeen=gate(),releaseSecond=gate();
    try{
      const {ipc,faux,base}=await openTopicFixture(home);
      const first=randomUUID(),second=randomUUID(),rejected=randomUUID();
      faux.setResponses([
        async()=>{firstSeen.release();await releaseFirst.ready;return fauxAssistantMessage("第一条完整答复");},
        async()=>{secondSeen.release();await releaseSecond.ready;return fauxAssistantMessage("第二条完整答复");},
      ]);
      const view=async()=>await ipc("view",30) as MintBotView;
      const read=async(id:string)=>(await view()).messages.find(m=>m.role==="user"&&m.requestId===id)?.read;
      expect(await ipc("send",{text:"第一条指令",requestId:first})).toBe("accepted");
      await firstSeen.ready;
      expect(await read(first)).toBe(true);
      expect(await ipc("send",{text:"第二条指令",requestId:second})).toBe("accepted");
      expect((await view()).messages.some(m=>m.requestId===second)).toBe(true);
      expect(await read(second)).toBeUndefined();
      expect(faux.state.callCount).toBe(1);
      releaseFirst.release();
      await secondSeen.ready;
      expect((await view()).messages.map(m=>m.text)).toContain("第一条完整答复");
      expect(await read(second)).toBe(true);
      expect((await view()).messages.map(m=>m.text)).not.toContain("第二条完整答复");
      releaseSecond.release();
      await vi.waitFor(async()=>expect((await view()).messages.map(m=>m.text)).toContain("第二条完整答复"));
      const reopened=new MintBotInputs(base,fixtureGeneration);
      const bound={at:Date.now(),throughRow:reopened.lastHistoryPosition()};
      expect(reopened.getHistoryInput(second,bound)?.read).toBe(true);

      // Validation is deliberately before the SDK's first accepted stream.
      fixture.model={...fixture.model!,input:["text"]};
      const png=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64")).buffer;
      const [image]=await ipc("add-attachments",[{name:"fixture.png",type:"image/png",data:png}]) as Array<{id:string}>;
      expect(await ipc("send",{text:"不支持的图片",requestId:rejected,attachmentIds:[image!.id]})).toBe("accepted");
      await vi.waitFor(async()=>expect((await view()).messages.find(m=>m.requestId===rejected)?.issue).toContain("不支持图片"));
      expect(await read(rejected)).toBeUndefined();
      expect(faux.state.callCount).toBe(2);
    } finally {
      releaseFirst.release();releaseSecond.release();
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("returns the exact published reply from the real MiBo queue and distinguishes a terminal failure from an answer",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-exact-voice-receipt-"));
    const release=gate(),entered=gate();
    try{
      const {ipc,inputs,ledger,faux,base}=await openTopicFixture(home);
      const timeline=new MintBotTimeline(botSessionFile(base,fixtureGeneration),base,fixtureGeneration,inputs,ledger);
      const unrelated=randomUUID(),requestId=randomUUID(),failure=randomUUID();
      faux.setResponses([
        fauxAssistantMessage("另一个请求的结论。"),
        async()=>{entered.release();await release.ready;return fauxAssistantMessage("完成了草案，正式验证尚未开始。");},
      ]);
      expect(await ipc("send",{text:"这是另一件事",requestId:unrelated})).toBe("accepted");
      await vi.waitFor(async()=>expect(await timeline.voiceReply(unrelated)).toMatchObject({text:"另一个请求的结论。"}));
      expect(await ipc("send",{text:"你帮我看一下这个项目现在什么状态",requestId})).toBe("accepted");
      await entered.ready;
      expect(await timeline.voiceReply(requestId)).toBeUndefined();
      release.release();
      await vi.waitFor(async()=>expect(await timeline.voiceReply(requestId)).toMatchObject({text:"完成了草案，正式验证尚未开始。",hasFiles:false}));
      fixture.model={...fixture.model!,input:["text"]};
      const bytes=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64")).buffer;
      const [image]=await ipc("add-attachments",[{name:"fixture.png",type:"image/png",data:bytes}]) as Array<{id:string}>;
      expect(await ipc("send",{text:"检查这个附件",requestId:failure,attachmentIds:[image!.id]})).toBe("accepted");
      await vi.waitFor(async()=>expect(await timeline.voiceReply(failure)).toMatchObject({outcome:"failed",text:expect.stringContaining("不支持图片")}));
    }finally{
      release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("conveys native call turns unaltered to the normal Pi host and proves a written answer was published without classifying a follow-up",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-voice-written-answer-"));
    try{
      const {ipc,faux,base,inputs,ledger}=await openTopicFixture(home);
      const timeline=new MintBotTimeline(botSessionFile(base,fixtureGeneration),base,fixtureGeneration,inputs,ledger);
      const {voiceHistory}=await import("../mintbot-voice-history");
      const requestId=randomUUID(), call=randomUUID();
      const spoken="刚才的结论是：保留现有项目授权，不增加默认写权限。";
      const request="  把刚才那段解释发到聊天  ";
      const ambient="原来是这么回事呀。", next=randomUUID(), typed=randomUUID();
      voiceHistory(base,fixtureGeneration).append({generation:fixtureGeneration,id:call,mediaStarted:Date.now()-2000,
        completed:false,handoffs:[{requestId,fragments:["asked"]}],fragments:[
          {id:"prior-answer",role:"assistant",text:spoken,start:10,end:30},
          {id:"asked",role:"user",text:request,start:300,end:400},
        ]});
      const expected="保留现有项目授权，不增加默认写权限。";
      faux.setResponses([context=>{
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).toContain("请写出请求的内容本身");
        expect(JSON.stringify(context.messages)).toContain(spoken);
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain(request);
        expect(context.messages.filter(m=>m.role==="user"&&JSON.stringify(m.content).includes(request))).toHaveLength(1);
        return fauxAssistantMessage(expected);
      },context=>{
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).toContain("本轮用户原话来自当前通话");
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain(ambient);
        return fauxAssistantMessage("对，默认权限不变。");
      },context=>{
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("本轮用户原话来自当前通话");
        return fauxAssistantMessage("文字渠道。");
      }]);
      expect(await ipc("send",{requestId,text:request})).toBe("accepted");
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.filter(row=>row.role==="assistant").some(row=>row.text===expected&&row.replyToRequestId===requestId)).toBe(true));
      expect(await timeline.voiceReply(requestId)).toEqual({text:expected,hasFiles:false,published:true});
      // A new native handoff can be ordinary conversation. An unrelated generation cannot mark a typed request as speech.
      voiceHistory(base,fixtureGeneration).append({generation:fixtureGeneration,id:call,completed:false,
        fragments:[{id:"follow",role:"user",text:ambient,start:500,end:600}],
        handoffs:[{requestId,fragments:["asked"]},{requestId:next,fragments:["follow"]}]});
      voiceHistory(base,"other").append({generation:"other",id:randomUUID(),completed:true,
        fragments:[{id:"same",role:"user",text:request,start:0,end:20}],handoffs:[{requestId:typed,fragments:["same"]}]});
      expect(await ipc("send",{requestId:next,text:ambient})).toBe("accepted");
      await vi.waitFor(async()=>expect((await timeline.voiceReply(next))?.text).toBe("对，默认权限不变。"));
      expect(await ipc("send",{requestId:typed,text:request})).toBe("accepted");
      await vi.waitFor(async()=>expect((await timeline.voiceReply(typed))?.text).toBe("文字渠道。"));
      expect(faux.state.callCount).toBe(3);
      expect((await ipc("view") as MintBotView).messages.map(row=>row.text)).toEqual([request,expected,ambient,"对，默认权限不变。",request.trim(),"文字渠道。"]);
    } finally {await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("binds ordinary multimodal chat to the authenticated connected call once, never from filenames or a retry on redial",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-call-input-")),owner=randomUUID(),id=randomUUID();
    const gateReply=gate(),entered=gate();
    try {
      const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      fixture.model={...fixture.model!,input:["image","text"]};
      const before=randomUUID(), imageRequest=randomUUID(),typed=randomUUID(),after=randomUUID();
      const generation=fixtureGeneration,receipt=(requestId:string,call=id)=>ipc("voice-alpha-input",{requestId,id:call,generation});
      const store=(call:string,mediaStarted?:number)=>ipc("voice-alpha-history",{kind:"store",record:{
        generation,id:call,mediaStarted,completed:false,fragments:[] }});
      const label="本轮是用户在同一通话期间通过文字聊天发来的输入";
      const getSystem=(ctx:Parameters<FauxResponseFactory>[0])=>getSystemMessageText(getCurrentSystemMessage(ctx.messages)!);
      const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";
      const analysis="图中是一个像素，并非实际游戏截图。";
      const written="这张是单像素图。";
      faux.setResponses([ctx=>{expect(getSystem(ctx)).not.toContain(label);return fauxAssistantMessage("连接前");},async ctx=>{
        expect(getSystem(ctx)).toContain(label);
        expect(getSystem(ctx)).toContain("只私下回到这通电话");
        expect(JSON.stringify(ctx.messages)).toContain("我们在说右上角那个图标");
        const current=ctx.messages.at(-1)!;
        expect(current.role).toBe("user");
        expect(current.content).toEqual(expect.arrayContaining([expect.objectContaining({type:"image",mimeType:"image/png",data:png})]));
        expect(JSON.stringify(current.content)).toContain("帮我看这张图");
        entered.release();await gateReply.ready;return fauxAssistantMessage(analysis);
      },ctx=>{expect(getSystem(ctx)).toContain(label);return fauxAssistantMessage("刚才的文字补充已收到。");},
      ctx=>{expect(getSystem(ctx)).not.toContain(label);return fauxAssistantMessage("已挂断");},ctx=>{
        expect(getSystem(ctx)).toContain(label);
        const current=ctx.messages.at(-1)!;expect(JSON.stringify(current.content)).toContain("Image omitted:");
        expect(current.content).not.toEqual(expect.arrayContaining([expect.objectContaining({type:"image"})]));
        return fauxAssistantMessage("图片未能读取，请重发。");
      },ctx=>{
        expect(getSystem(ctx)).toContain("只私下回到这通电话");
        expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain("只写到聊天里");
        return fauxAssistantMessage(fauxToolCall("call_chat",{action:"publish_draft",text:written},{id:"publishImageResult"}),{stopReason:"toolUse"});
      },()=>fauxAssistantMessage("已经发到聊天框")]);
      await store(id);
      await ipc("send",{text:"连接还没完成",requestId:before,voiceCallId:id});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("连接前"));
      expect(await receipt(before)).toBeNull();
      await ipc("voice-alpha-history",{kind:"store",record:{generation,id,mediaStarted:Date.now()-1000,completed:false,
        fragments:[{id:"topic",role:"assistant",text:"我们在说右上角那个图标",start:1,end:60}]}});
      const [image,doc]=await ipc("add-attachments",[{name:"fixture.png",type:"image/png",data:Uint8Array.from(Buffer.from(png,"base64")).buffer},
        {name:"fixture.png.txt",type:"text/plain",data:Uint8Array.from([65]).buffer}]) as {id:string}[];
      await ipc("send",{text:"帮我看这张图",requestId:imageRequest,attachmentIds:[image!.id,doc!.id]});
      expect(await receipt(imageRequest)).toEqual({accepted:true,imageCount:1});
      expect(await receipt(before)).toBeNull();
      expect(await receipt(imageRequest,randomUUID())).toBeNull();
      expect(await ipc("voice-alpha-input",{id,generation:"retired",requestId:imageRequest})).toBeNull();
      await expect(fixtureIpc(randomUUID())("voice-alpha-input",{id,generation,requestId:imageRequest})).rejects.toThrow("请先配对");
      await vi.waitFor(()=>expect(faux.state.callCount).toBe(2));
      await Promise.race([entered.ready,new Promise<never>((_,reject)=>{const t=setTimeout(()=>reject(new Error("fixture did not receive multimodal input")),1500);t.unref();})]);
      expect(await ipc("voice-alpha-reply",{generation,requestId:imageRequest})).toBeUndefined();
      await ipc("send",{text:"文字也补充在这里",requestId:typed});
      expect(await receipt(typed)).toEqual({accepted:true,imageCount:0});
      await ipc("voice-alpha-mode",{id,generation,event:"ended"});
      expect(await receipt(typed)).toBeNull(); // new calls must not read late results from the old call
      gateReply.release();
      await vi.waitFor(async()=>expect(await ipc("voice-alpha-reply",{generation,requestId:imageRequest})).toMatchObject({relay:true,text:analysis}));
      const messages=(await ipc("view") as MintBotView).messages;
      expect(messages.some(m=>m.role==="user"&&m.requestId===imageRequest&&m.imageCount===1)).toBe(true);
      expect(messages.some(m=>m.text===analysis)).toBe(false);
      expect(inputs.callInput(imageRequest,id,owner)).toEqual({accepted:true,imageCount:1}); // completion releases raw bytes, not the historic receipt
      await ipc("send",{requestId:after,text:"挂断之后",voiceCallId:id});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("已挂断"));
      const next=randomUUID();await store(next);await store(next,Date.now());
      expect(await ipc("send",{requestId:imageRequest,text:"帮我看这张图"})).toBe("accepted");
      expect(await receipt(imageRequest,next)).toBeNull();expect(await receipt(after,next)).toBeNull();
      expect(inputs.callInput(imageRequest,id,owner)).toEqual({accepted:true,imageCount:1});
      // Valid signature is sufficient for a host attachment receipt; the actual Pi SDK may later omit undecodable bytes.
      const broken=randomUUID(),[bad]=await ipc("add-attachments",[{name:"broken.png",type:"image/png",
        data:Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0]).buffer}]) as {id:string}[];
      await ipc("send",{requestId:broken,text:"这张呢",attachmentIds:[bad!.id]});
      expect(await receipt(broken,next)).toEqual({accepted:true,imageCount:1});
      await vi.waitFor(async()=>expect(await ipc("voice-alpha-reply",{generation,requestId:broken})).toEqual({
        text:"图片未能读取，请重发。",hasFiles:false,relay:true}));
      const explicit=randomUUID(),[again]=await ipc("add-attachments",[{name:"written.png",type:"image/png",
        data:Uint8Array.from(Buffer.from(png,"base64")).buffer}]) as {id:string}[];
      await ipc("send",{requestId:explicit,text:"把解读只写到聊天里",attachmentIds:[again!.id]});
      await vi.waitFor(async()=>expect(await ipc("voice-alpha-reply",{generation,requestId:explicit})).toMatchObject({text:written,delivery:"chat",published:true}));
      await vi.waitFor(()=>expect(faux.state.callCount).toBe(7));
      expect((await ipc("view") as MintBotView).messages.filter(m=>m.text===written)).toHaveLength(1);
    }finally{gateReply.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  }, 15_000);

  it("projects authenticated desktop call boundaries only as ordered system context and repairs a missing end after a host restart",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-mode-lifecycle-")),owner=randomUUID(),generation=fixtureGeneration;
    try{
      let host=await openTopicFixture(home,undefined,undefined,undefined,owner);
      const begin=async(id:string)=>{
        await host.ipc("voice-alpha-history",{kind:"store",record:{generation,id,completed:false,fragments:[]}});
        expect(await host.ipc("voice-alpha-mode",{generation,id,event:"started"})).toBe(true);
      };
      const end=(id:string)=>host.ipc("voice-alpha-mode",{generation,id,event:"ended"});
      const session=(id:string)=>host.ipc("voice-alpha-mode",{generation,id,event:"started"});
      const systems:string[]=[];
      const answer:FauxResponseFactory=ctx=>{
        systems.push(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!));
        expect(ctx.messages.filter(m=>m.role==="user").map(m=>JSON.stringify(m.content)).join("")).not.toContain("系统记录（该设备");
        return fauxAssistantMessage("好了");
      };
      let seq=0;
      const send=async(id=randomUUID())=>{
        const text="测试文字 "+(++seq);expect(await host.ipc("send",{requestId:id,text})).toBe("accepted");
        await vi.waitFor(async()=>expect(await host.ipc("voice-alpha-reply",{generation,requestId:id})).toMatchObject({published:true,text:"好了"}));
        return id;
      };
      const a=randomUUID(),b=randomUUID(),c=randomUUID();
      host.faux.setResponses(Array(5).fill(answer));await send();
      expect(systems.at(-1)).not.toContain("系统记录（该设备");
      await expect(fixtureIpc(randomUUID())("voice-alpha-mode",{generation,id:a,event:"started"})).rejects.toThrow("请先配对");
      expect(await session(a)).toBe(false);await begin(a);await session(a);
      await send();expect(systems.at(-1)).toContain("：进入语音模式。");await send();
      expect(systems.at(-1)).not.toContain("系统记录（该设备");
      await end(a);await end(a);expect(await session(a)).toBe(false);
      await send();expect(systems.at(-1)).toContain("：通话结束。");
      await begin(b);expect(await end(a)).toBe(false);
      expect(await host.ipc("voice-alpha-mode",{generation,event:"reconcile-idle",observedAt:Date.now()-60_000})).toBe(true);
      await send();expect(systems.at(-1)).toContain("：进入语音模式。");
      expect(host.faux.state.callCount).toBe(5);
      // No end record for B: restore the same generation's durable DB into a host with no live transport.
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();
      host=await openTopicFixture(home,undefined,undefined,undefined,owner);
      host.faux.setResponses(Array(3).fill(answer));
      expect(await host.ipc("voice-alpha-mode",{generation,id:b,event:"started"})).toBe(false);
      await send();expect(systems.at(-1)).toContain("：通话结束。");
      await send();expect(systems.at(-1)).not.toContain("系统记录（该设备");
      // Entirely between two text turns: both legitimate boundaries appear once and in order, no synthetic turn.
      await begin(c);await end(c);await send();
      expect(systems.at(-1)).toContain("：进入语音模式；通话结束。");
      expect(host.faux.state.callCount).toBe(3);
      const {messages}=await host.ipc("view") as MintBotView;
      expect(messages.map(m=>m.text)).toEqual(Array.from({length:8},(_,i)=>["测试文字 "+(i+1),"好了"]).flat());
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("runs the original spoken lookup through real Pi tools privately, publishes only explicitly requested text and preserves late results in call details",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-hidden-voice-")),owner=randomUUID(),generation=fixtureGeneration,id=randomUUID();
    const entered=gate(),finish=gate();
    try{
      const {ipc,faux,inputs,base,ledger}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      const timeline=new MintBotTimeline(botSessionFile(base,generation),base,generation,inputs,ledger);
      const voiceReq=randomUUID(),chatReq=randomUUID(),typed=randomUUID();
      const first="你查一下我有几个任务，不用发文字。",second="把刚才的结论发文字给我。",result="当前是零项。";
      const fragments=[{id:"one",role:"user" as const,text:first,start:20,end:120},
        {id:"two",role:"user" as const,text:second,start:160,end:400}];
      const store=(record:Record<string,unknown>)=>ipc("voice-alpha-history",{kind:"store",record:{generation,id,completed:false,fragments:[],...record}});
      const view=async()=>(await ipc("view") as MintBotView).messages.map(m=>m.text);
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).toContain("read_mintbot_tasks");
        expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(first);
        expect(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!)).not.toContain(first);
        expect(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!)).toContain("最终答复私下回到本通话");
        return fauxAssistantMessage([{type:"text",text:"我在查。"},fauxToolCall("read_mintbot_tasks",{},{id:"lookup"})],{stopReason:"toolUse"});
      },async ctx=>{
        expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"lookup"});
        entered.release();await finish.ready;return fauxAssistantMessage(result);
      },ctx=>{
        expect(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!)).toContain("只有最终答复发布");
        expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(second);
        return fauxAssistantMessage("任务数：0。");
      },()=>fauxAssistantMessage("普通文字答复。")]);
      await store({});await ipc("voice-alpha-mode",{id,generation,event:"started"});
      await store({mediaStarted:Date.now()-1200,fragments,handoffs:[
        {requestId:voiceReq,fragments:["one"],delivery:"voice"},{requestId:chatReq,fragments:["two"],delivery:"chat"}]});
      await ipc("send",{requestId:voiceReq,text:first});
      await vi.waitFor(()=>expect(faux.state.callCount).toBe(2));await entered.ready;
      expect(await view()).toEqual([]);expect(await timeline.replyCount()).toBe(0);
      expect(await ipc("voice-alpha-history",{kind:"detail",id})).toMatchObject({queryPending:true});
      await ipc("voice-alpha-mode",{id,generation,event:"ended"});
      finish.release();
      await vi.waitFor(async()=>expect(await timeline.voiceReply(voiceReq)).toEqual({relay:true,text:result,hasFiles:false}));
      expect(await view()).toEqual([]);expect(await timeline.replyCount()).toBe(0);
      const detail=await ipc("voice-alpha-history",{kind:"detail",id}) as {fragments:{text:string}[];queryResults:unknown};
      expect(detail.fragments.map(f=>f.text)).toEqual([first,second]);
      expect(detail.queryResults).toEqual([{requestId:voiceReq,text:result}]);
      expect(await ipc("send",{requestId:chatReq,text:second})).toBe("accepted"); // already-reserved handoff survives hangup
      await vi.waitFor(async()=>expect(await timeline.voiceReply(chatReq)).toEqual({published:true,text:"任务数：0。",hasFiles:false}));
      expect(await view()).toEqual(["任务数：0。"]);expect(await timeline.replyCount()).toBe(1);
      await ipc("send",{requestId:typed,text:"普通文字问题"});
      await vi.waitFor(async()=>expect(await view()).toEqual(["任务数：0。","普通文字问题","普通文字答复。"]));
      const reopened=new MintBotTimeline(botSessionFile(base,generation),base,generation,new MintBotInputs(base,generation),ledger);
      expect((await reopened.page()).messages.map(m=>m.text)).toEqual(["任务数：0。","普通文字问题","普通文字答复。"]);
      expect((await reopened.callResults(id,owner)).queryResults).toEqual([{requestId:voiceReq,text:result}]);
      expect(await reopened.callResults(id,randomUUID())).toEqual({});
      expect(faux.state.callCount).toBe(4);
    }finally{finish.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("one current Pi turn owns the native request, validates exact spoken publication and delivers a new written answer without shadow authorship",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-native-pi-")),owner=randomUUID(),id=randomUUID(),generation=fixtureGeneration;
    try{
      const {ipc,faux,base,inputs,ledger}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      const timeline=new MintBotTimeline(botSessionFile(base,generation),base,generation,inputs,ledger);
      const store=(record:Record<string,unknown>)=>ipc("voice-alpha-history",{kind:"store",record:{generation,id,completed:false,fragments:[],...record}});
      const first=randomUUID(),second=randomUUID();
      const raw="把刚才定的名字写出来",other="写一句新的介绍，顺便念给我听";
      const step=(action:string,args:Record<string,unknown>)=>fauxAssistantMessage([fauxToolCall("call_chat",{action,...args},{id:randomUUID()})],{stopReason:"toolUse"});
      let voiceToolPrefix: string;
      faux.setResponses([async ctx=>{
        voiceToolPrefix = await wireToolPrefix(ctx);
        expect(toolNames(ctx)).toContain("call_chat");expect(toolNames(ctx)).toContain("read_mintbot_tasks");
        expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(raw);
        return step("read_spoken",{});
      }, ctx=>{
        const quoted=JSON.stringify(ctx.messages.at(-1)?.content);
        expect(quoted).toContain("我选星芽");
        expect(quoted).not.toContain("好的，我发你。");
        return step("publish_quote",{lineId:"ack",text:"好的，我发你。"});
      },ctx=>{expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});return step("publish_quote",{lineId:"sp",text:"星芽"});},
      ctx=>{expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain("published");return fauxAssistantMessage("已发到聊天里。");},
      ctx=>{expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(other);return step("publish_draft",{text:"把今天的任务交给 MiBo。",alsoSpeak:true});},
      ()=>fauxAssistantMessage("已发。"),
      async ctx=>{
        expect(toolNames(ctx)).toContain("call_chat");
        expect(await wireToolPrefix(ctx)).toBe(voiceToolPrefix);
        const history=ctx.messages.flatMap(message=>{
          if(message.role!=="user")return [];
          const blocks=typeof message.content==="string"?[{type:"text",text:message.content}]:message.content;
          return blocks.flatMap(block=>{
            if(block.type!=="text"||!block.text.startsWith('{"kind":"call_publication_history"'))return [];
            const row=JSON.parse(block.text);
            return [{role:row.role,...JSON.parse(row.text)}];
          });
        });
        expect(history).toEqual(expect.arrayContaining([
          expect.objectContaining({role:"assistant",purpose:"publish-spoken-quote",excerpt:"星芽"}),
          expect.objectContaining({role:"assistant",purpose:"new-written-deliverable",excerpt:"把今天的任务交给 MiBo。"}),
        ]));
        return step("publish_draft",{text:"This ordinary chat must not publish a voice draft"});
      },ctx=>{
        expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",toolName:"call_chat",isError:true});
        return fauxAssistantMessage("文字接得上。");
      }]);
      const handoffs=[{requestId:first,fragments:["ask"],delivery:"voice"},{requestId:second,fragments:["ask2"],delivery:"voice"}];
      await store({});await ipc("voice-alpha-mode",{generation,id,event:"started"});
      await store({mediaStarted:Date.now()-6000,fragments:[
        {id:"sp",role:"assistant",text:"我选星",start:5,end:70},{id:"ack",role:"assistant",text:"好的，我发你。",start:460,end:580},
        {id:"ask",role:"user",text:raw,start:300,end:450},{id:"ask2",role:"user",text:other,start:1000,end:1200}],
        handoffs});
      expect(faux.state.callCount).toBe(0);
      await ipc("send",{text:raw,requestId:first});
      await vi.waitFor(()=>expect(faux.state.callCount).toBeGreaterThan(0));
      await store({handoffs,fragments:[{id:"sp2",role:"assistant",text:"芽，发芽的芽。",start:71,end:140}]});
      await vi.waitFor(async()=>expect(await timeline.voiceReply(first)).toMatchObject({text:"星芽",published:true,delivery:"chat"}),{timeout:3500});
      await ipc("send",{text:raw,requestId:first});
      await ipc("voice-alpha-mode",{generation,id,event:"ended"}); // accepted original request keeps its destination
      await ipc("send",{text:other,requestId:second});
      await vi.waitFor(async()=>expect(await timeline.voiceReply(second)).toMatchObject({text:"把今天的任务交给 MiBo。",published:true,delivery:"both"}));
      expect((await timeline.page()).messages.map(m=>[m.role,m.text])).toEqual([["assistant","星芽"],["assistant","把今天的任务交给 MiBo。"]]);
      await ipc("send",{text:"接得上吗？",requestId:randomUUID()});
      await vi.waitFor(async()=>expect((await timeline.page()).messages.at(-1)?.text).toBe("文字接得上。"));
      expect(faux.state.callCount).toBe(8);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();rmSync(home,{recursive:true,force:true});}
  });
}
