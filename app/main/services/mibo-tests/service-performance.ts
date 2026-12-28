import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { MintBotView } from "../../../shared/mintbot";
import type { ToolDefinition } from "../pi-sdk";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerPerformance({ fixture, call, sendMessage, botRoot, botGeneration, botInputs, startHost }: ServiceFixture) {
  it.each(["live","typed","wrong-call","subscriber-only","revoked","ended","phone","phone-wrong-call","phone-stale-generation","phone-typed","phone-ended"])("scopes voice performance to the active device handoff: %s",async mode=>{
    const original=fixture.directory;
    const phone=mode.startsWith("phone");
    const client={id:randomUUID(),label:phone?"Phone":"Desktop",online:true,executionOnline:!phone&&mode!=="subscriber-only",access:{manage:!phone,projects:true}};
    const ticket={id:randomUUID(),persona:"free",protocol:2},sendPet=vi.fn(async()=>true);
    const id=randomUUID(),requestId=randomUUID(),text="打个招呼吧";
    const ipc=(name:string,input:unknown)=>call(name,input,undefined,client.id);
    fixture.directory=path.join(original,"voice-pet-host");
    mkdirSync(path.join(fixture.directory,"mintbot"),{recursive:true});
    try{
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
        enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:key=>key===client.id?client:undefined}});
      const generation=botGeneration(),record={generation,id,completed:false,fragments:[]};
      await ipc("voice-alpha-history",{kind:"store",record});
      await ipc("voice-alpha-mode",{generation,id,event:"started"});
      if(mode!=="typed"&&mode!=="phone-typed")await ipc("voice-alpha-history",{kind:"store",record:{...record,mediaStarted:Date.now()-1000,
        fragments:[{id:"talk",role:"user",text,start:2,end:10}],handoffs:[{requestId,fragments:["talk"],delivery:"voice"}]}});
      const observed:boolean[]=[];
      fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],async prompt(){
        const tool=customTools.find(t=>t.name==="mibo_perform");
        if(mode==="revoked")client.access.manage=false;
        if(mode==="ended"||mode==="phone-ended")await ipc("voice-alpha-mode",{generation,id,event:"ended"});
        try{await tool?.execute("gesture",{steps:[{action:"wave"}]},undefined,undefined,{} as never);}
        finally{observed.push(!!tool);}
      }}}));
      const phoneTicket={...ticket,id:requestId,phone:{generation:mode==="phone-stale-generation"?randomUUID():generation,subscriptionId:randomUUID()}};
      await ipc("send",phone?{requestId,text,petTicket:phoneTicket,mobileVoicePetCallId:mode==="phone-wrong-call"?randomUUID():id}
        :{requestId,text,voicePetTicket:{callId:mode==="wrong-call"?randomUUID():id,ticket}});
      await vi.waitFor(()=>expect(observed).toEqual([["live","revoked","ended","phone","phone-ended"].includes(mode)]));
      if(mode==="live"||mode==="phone")expect(sendPet).toHaveBeenCalledExactlyOnceWith(client.id,{ticket:phone?phoneTicket:ticket,performance:{steps:[{action:"wave"}]}},expect.any(AbortSignal));
      else expect(sendPet).not.toHaveBeenCalled();
      await vi.waitFor(async()=>expect((await ipc("view",undefined) as MintBotView).busy).toBe(false));
    }finally{fixture.directory=original;}
  });

  it("offers mibo_perform only to an opted-in desktop chat turn and binds it to that device",async()=>{
    const original=fixture.directory;
    const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true};
    const ticket={id:randomUUID(),persona:"cool"};
    const sendPet=vi.fn(async()=>true);
    const observed:{text:string;tool:boolean;prompt:string}[]=[];
    fixture.create.mockImplementation(async({customTools,resourceLoader}:{customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}})=>({
      session:{messages:[],async prompt(text:string){
        const tool=customTools.find(t=>t.name==="mibo_perform");
        if(tool)await tool.execute("gesture",{steps:[{action:"look_away"},{action:"look_back"}]},undefined,undefined,{} as never);
        observed.push({text,tool:!!tool,prompt:resourceLoader.turnPrompt});
      }},
    }));
    fixture.directory=path.join(original,"pet-host");
    mkdirSync(path.join(fixture.directory,"mintbot"),{recursive:true});
    try{
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
        enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
      await call("send",{text:"先装没看见，再偷偷瞄我一眼",petTicket:ticket,clientId:randomUUID()},undefined,client.id);
      // The current avatar, not an untrusted persona hint on the ticket, owns the desktop stage.
      await vi.waitFor(()=>expect(observed[0]).toMatchObject({tool:true,prompt:expect.stringContaining("当前形象：maid")}));
      expect(observed[0]!.prompt).toContain("动作轻柔舒展");
      expect(observed[0]!.prompt).not.toContain("克制");
      expect(sendPet).toHaveBeenCalledWith(client.id,{ticket,performance:{steps:[{action:"look_away"},{action:"look_back"}]}},expect.any(AbortSignal));
      await call("send",{text:"今天去哪里"},undefined,client.id);
      await vi.waitFor(()=>expect(observed[1]).toMatchObject({tool:false}));
      expect(observed[1].prompt).not.toContain("桌宠已开启");
      await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
    }finally{fixture.directory=original;}
  });

  it("exposes a direct chat performance on each capable turn, including a changed request",async()=>{
    const original=fixture.directory;
    const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true};
    const sendPet=vi.fn(async()=>true);
    // Script the model's choices, not a text matcher. Exercise the real turn loader and MCP dispatch.
    const turns=[
      {text:"送我一枝玫瑰吧",action:"offer_rose"},
      {text:"想看你递过来一朵玫瑰",action:"offer_rose"},
      {text:"改成一整束好了",action:"offer_bouquet"},
      {text:"假装生气给我看看",action:"angry"},
    ];
    const observed:{text:string;prompt:string;description:string;accepted:unknown}[]=[];
    fixture.create.mockImplementation(async({customTools,resourceLoader}:{customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}})=>({
      session:{messages:[],async prompt(text:string){
        const tool=customTools.find(t=>t.name==="mibo_perform")!;
        const result=await tool.execute("show",{steps:[{action:turns[observed.length].action}]},undefined,undefined,{} as never);
        observed.push({text,prompt:resourceLoader.turnPrompt,description:tool.description,accepted:result.details});
      }},
    }));
    fixture.directory=path.join(original,"pet-props-host");
    mkdirSync(botRoot(),{recursive:true});
    try{
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
        enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
      for(const [i,{text,action}] of turns.entries()){
        const ticket={id:randomUUID(),persona:"free",protocol:2,emotions:true,props:true};
        await call("send",{text,petTicket:ticket},undefined,client.id);
        await vi.waitFor(()=>expect(observed).toHaveLength(i+1));
        expect(observed[i]).toMatchObject({text:expect.stringContaining(text),prompt:expect.not.stringContaining("直接用 mibo_perform"),
          description:expect.stringContaining(action),accepted:{accepted:true}});
        expect(sendPet).toHaveBeenNthCalledWith(i+1,client.id,{ticket,performance:{steps:[{action}]}},expect.any(AbortSignal));
        await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
      }
      expect(sendPet).toHaveBeenCalledTimes(turns.length);
    }finally{fixture.directory=original;}
  });

  it("discovers a local clip through an opted-in host turn and dispatches only its portable timeline",async()=>{
    const original=fixture.directory;
    const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true,access:{manage:false,projects:true}};
    const ticket={id:randomUUID(),persona:"free",protocol:2};
    const sendPet=vi.fn(async()=>true);
    const steps=[{action:"wave",side:"right",durationMs:760,parallel:[{action:"blink",side:"left"}]}];
    let catalog="",receipt="";
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],async prompt(){
        const list=customTools.find(t=>t.name==="mibo_pet_capabilities")!;
        const perform=customTools.find(t=>t.name==="mibo_perform")!;
        catalog=JSON.stringify((await list.execute("list",{},undefined,undefined,{} as never)).content);
        const result=await perform.execute("action",{steps:[{action:"clip",clipId:"wink"}]},undefined,undefined,{} as never);
        receipt=JSON.stringify(result.content);
      }},
    }));
    fixture.directory=path.join(original,"pet-clip-host");
    mkdirSync(botRoot(),{recursive:true});
    writeFileSync(path.join(botRoot(),"mibo-pet-clips.json"),JSON.stringify({version:1,clips:[{id:"legacy",steps}]}));
    try{
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
        enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
      const pack={version:1,id:"demo",release:1,clips:[{id:"wink",steps}]};
      const change={kind:"install",revision:"empty",pack};
      await expect(call("pet-packs",change,undefined,client.id)).rejects.toThrow("管理设备");
      client.access.manage=true;
      expect(await call("pet-packs",change,undefined,client.id)).toMatchObject({active:[pack],legacy:["legacy"]});
      await call("send",{text:"做一下 wink",petTicket:ticket},undefined,client.id);
      await vi.waitFor(()=>expect(receipt).toContain("不代表播放完成"));
      expect(catalog).toContain("wink");
      expect(catalog).toContain("legacy");
      expect(sendPet).toHaveBeenCalledExactlyOnceWith(client.id,{ticket,performance:{steps}},expect.any(AbortSignal));
      await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
    }finally{fixture.directory=original;}
  });

  it("routes device_exec and rejects silent save_file redirection using the authenticated computer, explicit selection and persisted topic",async()=>{
    const previous=fixture.directory, previousDocs=fixture.documents;
    fixture.directory=path.join(previous,"cloud-route");
    fixture.documents=path.join(fixture.directory,"Documents");
    mkdirSync(fixture.documents,{recursive:true});
    const mac={id:randomUUID(),label:"Mac",platform:"darwin" as const,online:true,executionOnline:true,writeDocuments:true};
    const win={...mac,id:randomUUID(),label:"PC",platform:"win32" as const};
    const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false};
    const devices=[mac,win,phone];
    const results=new Map<string,string>();
    const writeDocument=vi.fn(async(id:string,{content,name}:{content:string;name:string})=>({
      stored:true,name,size:Buffer.byteLength(content),sha256:createHash("sha256").update(content).digest("hex"),
    }));
    const runCommand=vi.fn(async(id:string)=>({platform:id===win.id?"win32":"darwin",cwd:"/fixture",code:0,stdout:"",stderr:"",timedOut:false,truncated:false}));
    const readDeviceText=vi.fn(async()=>({name:"Temp.txt",text:"first",truncated:true}));
    const topicId=randomUUID(), originId=randomUUID();
    try {
      await startHost({projectHistory:{read:vi.fn()},writeDocument,runCommand,readDeviceText},undefined,
        {hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
          devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)}});
      fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
        const invoke=(name:string,args:object)=>customTools.find(t=>t.name===name)!.execute(randomUUID(),args,undefined,undefined,{} as never);
        try {
          await expect(invoke("save_file",{action:"create",path:"笔记.md",content:"示例"})).rejects.toThrow("device_exec");
          if(text==="读桌面第一行"){
            const readText={location:"desktop",relative:"Temp.txt",lines:1};
            const got=await invoke("device_exec",{deviceId:win.id,readText});
            expect(JSON.parse((got.content[0] as {text:string}).text)).toMatchObject({deviceId:win.id,operation:"readText",text:"first"});
            for(const extra of [{command:"echo example"},{cwd:"C:\\temp"},{project:"mixed"},{timeoutMs:1000}])
              await expect(invoke("device_exec",{deviceId:win.id,readText,...extra})).rejects.toThrow();
            results.set(text,win.id);return;
          }
          const saved=await invoke("device_exec",{command:"echo example",...(text==="存到 PC" ? {deviceId:win.id} : {})});
          results.set(text,JSON.parse((saved.content[0] as {text:string}).text).deviceId);
        } catch(error){results.set(text,String(error));}
      }}}));
      const send=async(text:string,id:string,more:object={})=>{
        const {generation,sequence}=await call("view",undefined,undefined,id) as MintBotView;
        await call("send",{text,clientId:phone.id,boundary:{generation,sequence,...more},...(text==="存到 PC"?{requestId:originId}:{})},undefined,id);
        await vi.waitFor(()=>expect(results.has(text)).toBe(true));
        return results.get(text);
      };
      expect(await send("保存一份笔记",mac.id)).toBe(mac.id);
      expect(await send("把会议记录写下来",win.id)).toBe(win.id);
      expect(await send("存到 PC",mac.id)).toBe(win.id);
      botInputs().topics.record(topicId,{id:randomUUID(),title:"测试记录"},[{kind:"request",ref:originId}]);
      expect(await send("接着刚才的工作",mac.id,{topicId})).toBe(win.id);
      expect(await send("引用原请求",mac.id,{replyToRef:botGeneration()+":input/"+originId})).toBe(win.id);
      const beforeRead=runCommand.mock.calls.length;
      expect(await send("读桌面第一行",mac.id)).toBe(win.id);
      expect(readDeviceText).toHaveBeenCalledExactlyOnceWith(win.id,{location:"desktop",relative:"Temp.txt",lines:1},expect.any(AbortSignal));
      expect(runCommand.mock.calls.length).toBe(beforeRead);
      win.executionOnline=false;
      expect(await send("保存补充",mac.id,{topicId})).toContain("离线");
      expect(await send("存到那台电脑",phone.id)).toContain("只有聊天连接");
      expect(writeDocument).not.toHaveBeenCalled();
      expect(readdirSync(fixture.documents)).toEqual([]);
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {fixture.directory=previous;fixture.documents=previousDocs;}
  });

  it("offers MiBo image generation on the private turn and withdraws access independently of project tools", async () => {
    const client = { id: randomUUID(), label:"image test", online:true };
    const imageStore = {getSettings:()=>({nativeAi:{imageModel:{provider:"image",model:"image"}}})} as unknown as import("../store").Store;
    let available = true;
    const seen: ToolDefinition[][] = [];
    const prompts:string[]=[];
    fixture.create.mockImplementation(async ({ customTools,resourceLoader }: {customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}}) => ({
      session:{messages:[], async prompt(){seen.push(customTools);prompts.push(resourceLoader.turnPrompt);}},
    }));
    const home=fixture.directory;
    fixture.directory=path.join(home,"image-host");
    mkdirSync(botRoot(),{recursive:true});
    try{
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
        enabled:()=>false, emit:()=>{}, imageStore:()=>available?imageStore:undefined,
        devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
      await call("send",{text:"画一张夜景"},undefined,client.id);
      await vi.waitFor(()=>expect(seen).toHaveLength(1));
      expect(prompts[0]).not.toContain("generate_image");
      const tool=seen[0]!.find(t=>t.name==="generate_image")!;
      expect(tool.parameters).toHaveProperty("properties.reference_ids");
      expect(tool.parameters).not.toHaveProperty("properties.reference_paths");
      expect(seen[0]!.some(t=>t.name==="list_image_models")).toBe(true);
      available=false;
      await expect(tool.execute("late",{prompt:"夜景"},undefined,undefined,{} as never)).rejects.toThrow();
      await call("send",{text:"换成日出"},undefined,client.id);
      await vi.waitFor(()=>expect(seen).toHaveLength(2));
      expect(prompts[1]).not.toContain("generate_image");
      expect(seen[1]!.some(t=>t.name==="generate_image"||t.name==="list_image_models")).toBe(false);
    }finally{fixture.directory=home;}
  });
}
