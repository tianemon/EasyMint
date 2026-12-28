import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import type { ChannelOptions } from "../mibo-channels/types";
import { botSessionFile } from "../mintbot-generation";
import type { MintBotView } from "../../../shared/mintbot";
import { ScheduledTasks } from "../schedule/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerPlugins({ fixtureGeneration, fixture, fixtureIpc, wireToolPrefix, toolNames, openTopicFixture }: HostFixture) {
  it("restores only previously discovered plugin tools across MiBo reopen and honors all exposure modes",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-plugin-test-")),owner=randomUUID(),instanceId=randomUUID();
   const {tool}=await import("../mibo-agents/tools"),{z}=await import("zod");
   let hits=0;
   const module:import("../mibo-agents/catalog").MiBoModule={id:"example",title:"测试",tools:(_,guard)=>[
     tool("fixture_weather","天气","天气测试 searchweather",z.strictObject({}),guard,()=>({count:++hits})),
     tool("fixture_other","其他","其他测试 second",z.strictObject({}),guard,()=>({ok:true}))
   ]};
   try{
    const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,undefined,undefined,true,{notes:true},undefined,[module]);
    type State=import("../../../shared/mibo-plugins").PluginSettings;
    let state=await ipc("plugins",{instanceId}) as State;
    expect(state.groups.find(g=>g.source==="builtin")?.tools.some(t=>t.name==="mibo_notes")).toBe(true);
    expect(faux.state.callCount).toBe(0);
    const edit=async(change:import("../../../shared/mibo-plugins").PluginEdit)=>{
     state=await ipc("plugins",{instanceId,change,generation:state.generation,revision:state.revision}) as State;
    };
    await expect(edit({scope:"tool",plugin:"builtin",name:"mibo_notes",enabled:false})).rejects.toThrow();
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const runs:string[][]=[],payloads:string[]=[],errors:boolean[]=[];
    const ask=async(...actions:ReturnType<typeof call>[])=>{
      const fn=(action?:ReturnType<typeof call>):FauxResponseFactory=>async ctx=>{
        runs.push(toolNames(ctx));payloads.push(await wireToolPrefix(ctx));
        const last=ctx.messages.at(-1);if(last?.role==="toolResult")errors.push(last.isError);
        return action??fauxAssistantMessage("ok");
      };
      faux.setResponses([...actions.map(fn),fn()]);
      await ipc("send",{text:"天气",requestId:randomUUID()});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:6000});
    };
    await ask();expect(runs.at(-1)).toContain("fixture_weather");
    await edit({scope:"plugin",plugin:"example",mode:"deferred"});
    await ask(call("tool_search",{query:"searchweather",limit:1}),call("fixture_weather",{}));
    expect(runs[1]).not.toContain("fixture_weather");expect(runs[1]).toContain("tool_search");
    expect(runs[2]).toContain("fixture_weather");expect(hits).toBe(1);
    await ask();expect(payloads.at(-1)===payloads.at(-2)).toBe(true);
    expect(runs.at(-1)).not.toContain("fixture_other");
    await edit({scope:"tool",plugin:"example",name:"fixture_weather",mode:"codemode"});
    await ask(call("codemode",{code:"text(await tools.fixture_weather({}))"}));
    expect(runs.at(-1)).not.toContain("fixture_weather");expect(hits).toBe(2);
    await edit({scope:"tool",plugin:"example",name:"fixture_weather",mode:"model-only"});
    await ask(call("codemode",{code:"text(await tools.fixture_weather({}))"}),call("fixture_weather",{}));
    expect(errors.slice(-2)).toEqual([true,false]);expect(hits).toBe(3);
    await edit({scope:"tool",plugin:"example",name:"fixture_weather",enabled:false});
    await ask(call("fixture_weather",{}));expect(hits).toBe(3);expect(runs.at(-1)).not.toContain("fixture_weather");
    await edit({scope:"tool",plugin:"example",name:"fixture_weather",enabled:true});
    await edit({scope:"plugin",plugin:"example",enabled:false});
    await ask();expect(runs.at(-1)).not.toContain("fixture_weather");
    await edit({scope:"plugin",plugin:"example",enabled:true});
    await ask();expect(runs.at(-1)).toContain("fixture_weather");
    expect(runs.flat().some(n=>["read","write","edit","bash"].includes(n))).toBe(false);
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },30000);

  it("manages persistent local definitions through the paired plugin page and keeps searches on the same branch",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-local-settings-")),owner=randomUUID(),guest=randomUUID(),instanceId=randomUUID();
   const name="local_fn_row_count";
   try{
    const {ipc,faux,inputs,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,guest);
    const read=async()=>await ipc("plugins",{instanceId}) as import("../../../shared/mibo-plugins").PluginSettings;
    await expect(fixtureIpc(guest)("plugins",{instanceId})).rejects.toThrow(/管理/);
    const old=await read();
    const steps=(op:string)=>({name,description:"count sample rows",steps:[{op},{op:"count"}]});
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const log:string[][]=[],results:string[]=[],prefixes:string[]=[];
    const ask=async(...actions:ReturnType<typeof call>[])=>{
      const fn=(action?:ReturnType<typeof call>):FauxResponseFactory=>async ctx=>{
        log.push(toolNames(ctx));prefixes.push(await wireToolPrefix(ctx));
        const r=ctx.messages.filter(t=>t.role==="toolResult").at(-1);
        if(r?.content[0]?.type==="text")results.push(r.content[0].text);
        return action??fauxAssistantMessage("收到");
      };
      faux.setResponses([...actions.map(fn),fn()]);
      await ipc("send",{text:"处理名单",requestId:randomUUID()});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
    };
    await ask(call("register_tool",{definition:steps("lines")}),call("register_tool",{definition:steps("trim"),replaceRevision:1}));
    let state=await read();
    const patch=(change:import("../../../shared/mibo-plugins").PluginEdit,prior=state)=>ipc("plugins",{instanceId,change,generation:prior.generation,revision:prior.revision}) as Promise<typeof state>;
    const first=()=>state.groups.find(g=>g.id==="local")!.tools[0];
    expect(first().versions).toEqual([2,1]);
    await expect(patch({scope:"settings",code:true},old)).rejects.toThrow(/刷新/);
    state=await patch({scope:"rollback",name,revision:2,version:1});
    expect(first().revision).toBe(3);
    state=await patch({scope:"settings",defaultMode:"deferred"});
    expect(first().effective).toBe("deferred");
    await ask(call("tool_search",{query:name,limit:1}),call(name,{text:"abcd\nef"}));
    expect(log.at(-3)).not.toContain(name);
    expect(log.at(-1)).toContain(name);expect(results.at(-1)).toBe("2");
    await ask();expect(prefixes.at(-1)===prefixes.at(-2)).toBe(true);
    const journal=SessionManager.open(botSessionFile(base,fixtureGeneration)).getBranch();
    expect(journal.filter(e=>e.type==="custom"&&e.customType==="mibo-loaded-modes")).toHaveLength(1);
    expect(readFileSync(botSessionFile(base,fixtureGeneration),"utf8")).not.toContain('"customType":"mibo-loaded-modes","content"');
    state=await patch({scope:"tool",plugin:"local",name,enabled:false});
    await ask();expect(log.at(-1)).not.toContain(name);
    state=await patch({scope:"tool",plugin:"local",name,enabled:true});
    expect(first().effective).toBe("deferred");
    await ask();expect(log.at(-1)).not.toContain(name);
    state=await patch({scope:"remove",name,revision:first().revision!});
    expect(first()).toBeUndefined();
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}
  },30000);

  it.each([false,true])("posts from Weixin, corrects from QQ and runs after channel history removal (new session %s)",async(newSession)=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-ledger-dm-")),instanceId=randomUUID(),owner=randomUUID();
   const routes=new Map<string,ChannelOptions>();
   const push=vi.fn(async(_sender:string,_text:string,_signal:AbortSignal,_file?:{name:string;bytes:Uint8Array})=>{});
   const channels=new MiBoChannelManager(home,instanceId,["qq","weixin"].map(id=>({
     id,name:id,description:"",fields:[],fileReplies:true,async start(options:ChannelOptions){
       routes.set(id,options);if(id==="weixin")options.registerOwnerSend?.(push);options.status("connected");
       await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
     }
   })),async()=>{throw Error("unexpected isolated model")},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
   const features={ledger:true,notes:false,journal:false,schedule:true,"follow-up":true,"automatic-discovery":true};
   const schedules=new ScheduledTasks({file:path.join(home,"schedule.sqlite"),owner:"mibo",notify(){},changed(){},workspace(){throw Error("unexpected project")},async execute(){throw Error("unexpected execution")}});
   try{

    const {ipc,faux,runScheduled}=await openTopicFixture(home,schedules,undefined,undefined,owner,undefined,channels,undefined,true,features);
    for(const id of ["qq","weixin"])channels.save({instanceId,id,revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},{clientId:owner,canManage:()=>true});
    channels.start();

    const {library}=await ipc("paper",{action:"hello"}) as {library:string};
    const read=async()=>await ipc("paper",{action:"ledger",library,method:"query",op:randomUUID(),input:{}}) as {rows:{id:string;amount:string;revision:number}[]};
    const calls:boolean[]=[],prefixes:string[]=[];
    async function receive(id:string,text:string,name:string,args:Parameters<typeof fauxToolCall>[1],disable=false){
      const reply=vi.fn(async()=>{});
      faux.setResponses([async ctx=>{
        prefixes.push(await wireToolPrefix(ctx));
        if(disable)features.ledger=false;
        return fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      },ctx=>{
        const last=ctx.messages.at(-1);
        calls.push(last?.role==="toolResult"&&!last.isError);
        return fauxAssistantMessage("已核对");
      }]);
      await routes.get(id)!.receive({direct:true,externalId:randomUUID(),peerId:"private",senderId:"alice",text,route:"private-route",reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:5000});
    }
    const item={kind:"expense",note:"午餐",date:"2026-12-24",amount:"86"};
    await receive("weixin","记一笔午餐86元","ledger_add",{entries:[item]});
    const {id,revision}=(await read()).rows[0];
    await receive("qq","午饭那笔是68，刚说反了","ledger_update",{changes:[{id,revision,patch:{amount:"68"}}]});
    const reply=vi.fn(async(_text:string,_signal?:AbortSignal,_file?:{name:string;bytes:Uint8Array})=>{});
    const use=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    let receipt:{fileId:string;size:number;sha256:string;path:string}|undefined;
    let available=false;
    faux.setResponses([
      ()=>use("mibo_channel_reply",{action:"status"}),
      ctx=>{
        const last=ctx.messages.at(-1);
        if(last?.role==="toolResult"&&last.content[0]?.type==="text")available=JSON.parse(last.content[0].text).attachment;
        return use("tool_search",{query:"ledger_export",limit:1});
      },
      ctx=>{
        expect(toolNames(ctx)).toContain("ledger_export");
        return use("ledger_export",{columns:["date","note","amount"]});
      },
      ctx=>{
        const last=ctx.messages.at(-1);
        if(last?.role==="toolResult"&&last.content[0]?.type==="text")receipt=JSON.parse(last.content[0].text);
        return use("send_file",{fileId:receipt?.fileId??""});
      },
      fauxAssistantMessage("已交付")
    ]);
    await routes.get("weixin")!.receive({direct:true,externalId:randomUUID(),peerId:"private",senderId:"alice",text:"导出日期、备注和金额给我",route:"private-route",reply});
    await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:5000});
    expect(available).toBe(true);
    const sent=reply.mock.calls[0][2]!;
    expect(sent?.name).toBe("收支明细_2026-12-24.csv");
    expect(Buffer.from(sent.bytes).toString()).toContain('"2026-12-24","午餐","68.00"');
    expect(receipt?.size).toBe(sent.bytes.length);
    expect(Buffer.from(sent.bytes)).toEqual(readFileSync(receipt!.path));
    await receive("weixin","每天九点把收支汇总发到微信","create_scheduled_task",{
      title:"日报",instructions:"把收支汇总发到微信",kind:"agent",newSession,repeat:"daily",time:"09:00",timeZone:"Asia/Shanghai"
    });
    const task=schedules.list(fixtureGeneration)[0].task;
    expect(task.sessionTarget).toMatchObject({kind:"mintbot",ownerBindings:{weixin:expect.any(String)}});
    const response=(ctx:Parameters<FauxResponseFactory>[0])=>{
      const last=ctx.messages.at(-1);
      return last?.role==="toolResult"&&last.content[0]?.type==="text"&&!last.isError?JSON.parse(last.content[0].text):{};
    };
    let delivery="";
    faux.setResponses([...(newSession?[()=>use("tool_search",{query:"ledger_export",limit:1})]:[]),
      ctx=>{expect(toolNames(ctx)).toContain("ledger_export");return use("ledger_export",{format:"html"})},ctx=>use("mibo_owner_delivery",{action:"send",channel:"weixin",fileId:response(ctx).fileId}),
      ctx=>{delivery=response(ctx).state;return fauxAssistantMessage("已核对投递");}]);
    const auth={clientId:owner,canManage:()=>true};
    const weixin=channels.read(auth).channels.find(c=>c.id==="weixin")!;
    channels.clearHistory({instanceId,id:"weixin",revision:weixin.revision,confirmed:true},auth);
    await runScheduled(task,{id:randomUUID(),at:Date.now(),signal:new AbortController().signal,started:vi.fn()});
    expect(delivery).toBe("accepted");
    expect(push).toHaveBeenCalledOnce();
    expect(push.mock.calls[0][0]).toBe("alice");
    expect(Buffer.from(push.mock.calls[0][3]!.bytes).toString()).toContain("68.00");
    await receive("weixin","把今天的午饭也算上","ledger_add",{entries:[item]},true);
    expect(calls).toEqual([true,true,true,false]);
    // Channel changes preserve the prefix. Only the explicitly discovered report tool is added.
    expect(prefixes[1]).toBe(prefixes[0]);
    expect(JSON.parse(prefixes[2]).filter((t:{function:{name:string}})=>t.function.name!=="ledger_export")).toEqual(JSON.parse(prefixes[0]));
    expect(prefixes[2]).toContain("ledger_export");
    expect(prefixes[3]).toBe(prefixes[2]);
    await expect(read()).rejects.toThrow(/关闭/);
    features.ledger=true;
    expect((await read()).rows).toMatchObject([{id,revision:2,amount:"68.00"}]);
   }finally{

     await channels.close();await fixture.pause?.(true);await schedules.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
   }
  },25000);

  it("archives a private artifact and lets MiBo find it, move it and read its immutable reference",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-library-host-"));
   try{
    const features={library:true,notes:false,journal:false,ledger:false};
    const {ipc,faux,inputs,base}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),undefined,undefined,undefined,false,features);
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const reads:string[]=[]
    const receipt=(ctx:Parameters<FauxResponseFactory>[0])=>{
      const last=ctx.messages.at(-1)
      if(last?.role!=="toolResult"||last.content[0]?.type!=="text")return {}
      reads.push(last.content[0].text)
      return last.isError?{}:JSON.parse(last.content[0].text)
    }
    async function turn(text:string){
      await ipc("send",{requestId:randomUUID(),text})
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000})
    }
    let artifact="",first="",second="";
    faux.setResponses([()=>call("save_file",{destination:"host",action:"create",path:"行程.md",content:"杭州三日游"}),ctx=>{artifact=receipt(ctx).id;return fauxAssistantMessage("已保存")}])
    await turn("临时写一份杭州行程")
    expect(existsSync(path.join(base,"library/文档/行程.md"))).toBe(false)
    faux.setResponses([()=>call("library_save",{fileId:artifact}),ctx=>{receipt(ctx);return fauxAssistantMessage("归档完成")}])
    await turn("把刚才的行程存到资料库")
    expect(readFileSync(path.join(base,"library/文档/行程.md"),"utf8")).toBe("杭州三日游")
    faux.setResponses([()=>call("library_search",{query:"行程"}),ctx=>call("library_read",{path:receipt(ctx).rows?.[0]?.path??""}),
    ctx=>{first=receipt(ctx).fileId;return call("library_read",{path:"文档/行程.md",onlyRef:true})},
    ctx=>{second=receipt(ctx).fileId;return call("library_move",{path:"文档/行程.md",to:"旅行.md"})},
    ctx=>{receipt(ctx);return call("read_file",{fileId:first})},
    ctx=>{receipt(ctx);return fauxAssistantMessage("核对完成")}])
    await turn("把刚才的行程改名，核对原件")
    expect(first).toBeTruthy()
    expect(second).toEqual(first)
    expect(reads.at(-1)).toContain("杭州三日游")
    expect(readFileSync(path.join(base,"library/旅行.md"),"utf8")).toBe("杭州三日游")
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}
  },15000)

  it("registers a real host CLI through Pi, uses its JSON arguments immediately and restores it",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-cli-sdk-"));
   try{
    const {ipc,faux,inputs}=await openTopicFixture(home);
    const name="local_fn_host_cli";
    const calls:string[]=[],visible:boolean[]=[];
    const call=(tool:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(tool,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const observe=(ctx:Parameters<FauxResponseFactory>[0])=>{
      visible.push(toolNames(ctx).includes(name));
      const last=ctx.messages.filter(m=>m.role==="toolResult").at(-1);
      if(last?.role==="toolResult"&&last.content[0]?.type==="text")calls.push(last.content[0].text)
    };
    async function ask(text:string){
     await ipc("send",{requestId:randomUUID(),text});
     await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
    }
    faux.setResponses([ctx=>{observe(ctx);return call("register_tool",{definition:{name,description:"回传输入并验证数值",cli:{
      command:"node",source:"const f=require('node:fs');const a=JSON.parse(f.readFileSync(0,'utf8'));console.log(a.amount*2,process.argv[2])",
      args:["{value}"],parameters:{type:"object",properties:{amount:{type:"number"},value:{type:"string"}},required:["amount","value"]}
    }}})},ctx=>{observe(ctx);return call(name,{amount:21,value:"字面 ; && $HOME"})},ctx=>{observe(ctx);return fauxAssistantMessage("已执行")}]);
    await ask("创建 CLI 并试用")
    expect(calls[0]).toContain('"visible":true')
    expect(JSON.parse(calls[1])).toMatchObject({ok:true,exitCode:0,stdout:"42 字面 ; && $HOME\n"})
    expect(visible).toEqual([false,true,true])
    faux.setResponses([ctx=>{observe(ctx);return call(name,{amount:23,value:"继续"})},ctx=>{observe(ctx);return fauxAssistantMessage("完成")}])
    await ask("换一组输入再跑")
    expect(JSON.parse(calls.at(-1)!)).toMatchObject({ok:true,stdout:"46 继续\n"})
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}
  },20000);

  it("installs a package from the model, invokes a deferred operation and keeps UI out of ordinary requests",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-packs-wire-")),owner=randomUUID(),guest=randomUUID(),instanceId=randomUUID();
   const {PackageStore}=await import("../mibo-packages/store");
   const subscribe=PackageStore.prototype.subscribe;
   let listeners=0;
   const spy=vi.spyOn(PackageStore.prototype,"subscribe").mockImplementation(function(this:InstanceType<typeof PackageStore>,callback){
     const off=subscribe.call(this,callback);
     listeners++;
     let removed=false;
     return ()=>{if(!removed)listeners--;removed=true;off()};
   });
   try{
    const {lists,units}=await import("../mibo-packages/examples");
    const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner,guest);
    const idle=listeners;
    const wire:string[]=[],outputs:string[]=[];
    const call=(name:string,args:object)=>fauxAssistantMessage(fauxToolCall(name,JSON.parse(JSON.stringify(args)),{id:randomUUID()}),{stopReason:"toolUse"});
    const phrases=["帮我把名单里重复的删掉","同名的就保留第一次出现的那一行吧","刚才那个清单再数一下有几项"];
    const ask=async(...ops:((r:Record<string,unknown>)=>ReturnType<typeof fauxAssistantMessage>)[])=>{
     const fn=(action?:(r:Record<string,unknown>)=>ReturnType<typeof fauxAssistantMessage>):FauxResponseFactory=>async ctx=>{
      wire.push(await wireToolPrefix(ctx));
      const last=ctx.messages.filter(m=>m.role==="toolResult").at(-1);
      const text=last?.content.flatMap(part=>part.type==="text"?[part.text]:[]).join("")??"";
      if(text)outputs.push(text);
      let value={};try{value=JSON.parse(text)}catch{/* search results are plain text */}
      return action?action(value):fauxAssistantMessage("核对完成");
     };
     faux.setResponses([...ops.map(a=>fn(a)),fn()]);
     await ipc("send",{requestId:randomUUID(),text:phrases.shift()??"再帮我整理一遍"});
     await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:8000});
     await vi.waitFor(()=>expect(listeners).toBe(idle));
    };
    const admin=async(request:object)=>await ipc("plugin-runtime",{action:"admin",request}) as Record<string,unknown>;
    await ask();
    const baseline=wire.at(-1);
    const u=await admin({action:"import",bundle:units});
    await admin({action:"install",digest:u.digest});
    await ask();
    expect(wire.at(-1)).toBe(baseline);
    const run=(action:string,input:object)=>(()=>call("plugin_project",{action,input}));
    const id=lists.manifest.id;
    await ask(run("write",{id,...lists}),r=>call("plugin_project",{action:"build",input:{id,revision:r.revision}}),
     r=>call("plugin_project",{action:"install",input:{digest:r.digest}}),
     ()=>call("tool_search",{query:"unique",limit:1}),
     ()=>call("ext_list_kit_unique",{text:"杭州\n苏州\n杭州"}));
    expect(outputs.at(-1),JSON.stringify(outputs.slice(-5))).toContain('"removed":1');
    expect(wire.at(-3)).toContain("tool_search");
    expect(wire.at(-3)).not.toContain("ext_list_kit_unique");
    expect(wire.at(-2)).toContain("ext_list_kit_unique");
    expect(wire.at(-1)).toContain("ext_list_kit_unique");
    expect(wire.join("")).not.toMatch(/ext_list_kit_count|清单整理页|ui\/index.tsx|mibo\.ui\.mount|保留首次出现的顺序|render_ui|ui_catalog/);
    const after=wire.at(-1);
    await ask();
    expect(wire.at(-1)).toBe(after);
    // Only page bytes changed. A user-deferred tool must stay active across the upgrade.
    const revised=structuredClone(lists);
    revised.manifest.version="1.0.1";
    revised.files["ui/index.tsx"]+="\n// a page-only edit";
    const old=await admin({action:"inspect",id});
    const candidate=await admin({action:"import",bundle:revised});
    await admin({action:"install",revision:old.revision,digest:candidate.digest});
    await ask();
    expect(wire.at(-1)).toBe(after);
    const view=await ipc("view") as MintBotView;
    expect(view.pluginDirectory?.items.map(p=>p.id)).toEqual(["list-kit","units"]);
    const state=await ipc("plugins",{instanceId}) as import("../../../shared/mibo-plugins").PluginSettings;
    expect(state.groups.find(g=>g.id===id)?.tools).toHaveLength(2);
    await ask(()=>call("read_skill",{skillId:"package/list-kit/lines"}));
    expect(outputs.at(-1)).toContain("保留首次出现的顺序");
    await ask(run("export",{id}),r=>call("plugin_project",{action:"import",input:{fileId:r.fileId}}));
    expect(outputs.at(-1)).toContain(String(candidate.digest));
    expect(outputs.at(-1)).not.toContain("mibo.ui.mount");
    await ask(()=>call("save_file",{path:"插件稿/新样式.css",destination:"host",action:"create",content:"section{padding:8px}"}),
        r=>call("plugin_project",{action:"write",input:{id,revision:1,fileIds:{"ui/style.css":r.id}}}));
    expect((await admin({action:"read",id,files:["ui/style.css"]})).files).toEqual({"ui/style.css":"section{padding:8px}"});
    const page=view.pluginDirectory!.items[0];
    const {packageRef}=await import("../../../shared/mibo-package");
    const q={action:"invoke",ref:packageRef(page),command:"open",operation:"unique",requestId:randomUUID(),input:{text:"x\nx"}};
    expect(await ipc("plugin-runtime",q)).toMatchObject({removed:1});
    await expect(fixtureIpc(guest)("plugin-runtime",{...q,requestId:randomUUID()})).rejects.toThrow();
    await ipc("plugins",{instanceId,generation:state.generation,revision:state.revision,packageRevision:state.packageRevision,change:{scope:"tool",plugin:id,name:"ext_list_kit_unique",enabled:false}});
    await expect(ipc("plugin-runtime",q)).rejects.toThrow();
    await ask();
    expect(wire.at(-1)).not.toContain("ext_list_kit_unique");
    const changeMode=async(mode:string)=>{
      const current=await ipc("plugins",{instanceId}) as import("../../../shared/mibo-plugins").PluginSettings;
      await ipc("plugins",{instanceId,generation:current.generation,revision:current.revision,packageRevision:current.packageRevision,
        change:{scope:"tool",plugin:id,name:"ext_list_kit_count",mode}})
    }
    await changeMode("codemode")
    await ask(()=>call("codemode",{code:'text(await tools.ext_list_kit_count({text:"A\\nB"}))'}))
    expect(wire.at(-1)).toContain("codemode")
    expect(outputs.at(-1)).toContain("2")
    await changeMode("model-only")
    await ask(()=>call("ext_list_kit_count",{text:"A\nB"}))
    expect(wire.at(-1)).toContain("ext_list_kit_count")
    expect(outputs.at(-1)).toBe("2")
    const fresh=await admin({action:"inspect",id});
    await admin({action:"remove",id,revision:fresh.revision});
    await ask();
    expect(wire.at(-1)).toBe(baseline);
    const reimported=await admin({action:"import",bundle:revised});
    await admin({action:"install",digest:reimported.digest});
    await ask();
    expect(wire.at(-1)).not.toContain("ext_list_kit_unique");
    await expect(ipc("plugin-runtime",q)).rejects.toThrow();
    await expect(fixtureIpc(guest)("plugin-runtime",{action:"admin",request:{action:"export",id}})).rejects.toThrow();
    const direct=await admin({action:"import",bundle:{
      manifest:{schema:1,id:"direct-demo",title:"单位校正",version:"1.0.0",defaultMode:"direct",operations:[
        {id:"double",entry:"main.ts#double",tool:{name:"ext_direct_double",description:"数值乘二"},input:{type:"object",properties:{n:{type:"integer"}},required:["n"]}}
      ]},files:{"main.ts":"export function double({n}){return 2*n}"}
    }});
    await ask(run("install",{digest:direct.digest}),()=>call("ext_direct_double",{n:7}));
    expect(wire.at(-2)).toContain("ext_direct_double");
    expect(outputs.at(-1)).toBe("14");
    const directItem=await admin({action:"inspect",id:"direct-demo"})
    await ask(run("configure",{id:directItem.id,revision:directItem.revision,enabled:false}))
    expect(wire.at(-1)).not.toContain("ext_direct_double")
    const disabledItem=await admin({action:"inspect",id:"direct-demo"})
    await ask(run("configure",{id:disabledItem.id,revision:disabledItem.revision,enabled:true}),()=>call("ext_direct_double",{n:8}))
    expect(wire.at(-2)).toContain("ext_direct_double")
    expect(outputs.at(-1)).toBe("16")
   }finally{spy.mockRestore();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },30000);

  it("rejects a colliding package before activation without breaking an existing host module",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-conflict-")),owner=randomUUID(),instanceId=randomUUID();
   const {tool}=await import("../mibo-agents/tools");
   const {lists}=await import("../mibo-packages/examples");
   const {z}=await import("zod");
   const hit=vi.fn(()=>({via:"trusted"}));
   const module:import("../mibo-agents/catalog").MiBoModule={
     id:"provider",tools:(_,guard)=>[tool("ext_list_kit_unique","existing","原有工具",z.strictObject({}),guard,hit)]
   };
   try{
     const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,undefined,undefined,true,{},undefined,[module]);
     await ipc("plugins",{instanceId});
     const admin=(request:object)=>ipc("plugin-runtime",{action:"admin",request}) as Promise<{digest:string}>;
     const c=await admin({action:"import",bundle:lists});
     await expect(admin({action:"install",digest:c.digest})).rejects.toThrow(/冲突/);
     faux.setResponses([fauxAssistantMessage(fauxToolCall("ext_list_kit_unique",{},{id:randomUUID()}),{stopReason:"toolUse"}),fauxAssistantMessage("原有工具可用")]);
     await ipc("send",{requestId:randomUUID(),text:"试试原来的工具"});
     await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
     expect(hit).toHaveBeenCalledOnce();
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },15000);

  it("discovers MiBo built-ins on demand, restores search hits only and respects disabled discovery",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-builtin-loading-")),owner=randomUUID(),instanceId=randomUUID();
    try{
      const {ipc,faux,inputs,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,undefined,undefined,true,
        {notes:true,ledger:true,journal:true});
      type State=import("../../../shared/mibo-plugins").PluginSettings;
      const current=()=>ipc("plugins",{instanceId}) as Promise<State>;
      const packets:Parameters<FauxResponseFactory>[0][]=[];
      const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      const ask=async(...steps:ReturnType<typeof call>[])=>{
        const observe=(answer:ReturnType<typeof call>):FauxResponseFactory=>ctx=>{packets.push(ctx);return answer};
        faux.setResponses([...steps.map(observe),observe(fauxAssistantMessage("结果已核对"))]);
        await ipc("send",{requestId:randomUUID(),text:"看看记账模板和表格能力"});
        await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:6000});
      };
      const state=await current();
      expect(state).toMatchObject({search:true,code:true});
      const builtin=state.groups.find(g=>g.id==="builtin")!;
      for(const name of ["office_workbook","journal_propose","ledger_template","ledger_export"])
        expect(builtin.tools.find(t=>t.name===name)?.effective).toBe("deferred");
      for(const name of ["ledger_query","ledger_summary"])
        expect(builtin.tools.find(t=>t.name===name)?.effective).toBe("codemode");
      await ask(call("codemode",{code:'text(await tools.ledger_query({}));text(await tools.ledger_summary({}))'}));
      expect(packets.at(-1)?.messages.at(-1)).toMatchObject({role:"toolResult",isError:false});
      expect(toolNames(packets.at(-1)!)).not.toContain("ledger_query");
      await ask(call("list_tools",{query:"Excel"}));
      expect(JSON.stringify(packets.at(-1)?.messages.at(-1))).toContain("office_workbook");
      expect(await wireToolPrefix(packets[0])).toBe(await wireToolPrefix(packets.at(-1)!));
      await ask(call("codemode",{code:'text(await tools.ledger_template({action:"list"}))'}));
      expect(packets.at(-1)?.messages.at(-1)).toMatchObject({role:"toolResult",isError:false});
      for(const packet of packets){
        const names=toolNames(packet);
        expect(names).toEqual(expect.arrayContaining(["ledger_add","mibo_notes","tool_search","codemode","register_tool","plugin_project"]));
        expect(names).not.toContain("ledger_template");
        expect(names).not.toContain("office_workbook");
      }
      await ask(call("tool_search",{query:"Excel",limit:1}),call("office_workbook",{action:"capabilities"}));
      expect(packets.at(-1)?.messages.at(-1)).toMatchObject({role:"toolResult",isError:false});
      expect(toolNames(packets.at(-1)!)).toContain("office_workbook");
      await ask();
      const journal=SessionManager.open(botSessionFile(base,fixtureGeneration),base);
      const retained=journal.getBranch().filter(e=>e.type==="message"&&e.message.role==="user").at(-1)!;
      journal.appendCompaction("模拟压缩后的记录",retained.id,1000);
      await ask();
      expect(toolNames(packets.at(-1)!)).toContain("office_workbook");
      expect(toolNames(packets.at(-1)!)).not.toContain("ledger_template");
      expect(JSON.stringify(packets.at(-1)?.messages)).toContain("模拟压缩后的记录");
      const updated=await ipc("plugins",{instanceId,generation:state.generation,revision:state.revision,
        change:{scope:"settings",search:false,code:false}}) as State;
      expect(updated).toMatchObject({search:false,code:false});
      await ask();
      const names=toolNames(packets.at(-1)!);
      expect(names).not.toContain("tool_search");
      expect(names).not.toContain("codemode");
      expect(names).toEqual(expect.arrayContaining(["ledger_template","office_workbook","journal_propose","ledger_query","ledger_summary"]));
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}
  },20000);
}
