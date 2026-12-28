import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { MintBotView } from "../../../shared/mintbot";
import type { ToolDefinition } from "../pi-sdk";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerDevices({ fixture, call, sendMessage, botRoot, botGeneration, taskFile, botInputs, startHost }: ServiceFixture) {
  it("routes a phone's remote project to the registered device and binds a follow-up stop to its actual send receipt",async()=>{
    const phone=randomUUID(), other=randomUUID(), win=randomUUID(), project=win+"/"+randomUUID();
    const direct="把 Windows 桌面上的 sample.txt 发到聊天";
    const denied="把 Windows 下载目录里的 sample.txt 发到聊天";
    const create=vi.fn(async(input:{projectId:string;operationId:string;title:string})=>({
      projectId:input.projectId,sessionId:input.operationId,title:input.title,
    }));
    const exportOrdinaryFile=vi.fn(async(deviceId:string,file:{location:string;relative:string},id:string,owner:string,signal?:AbortSignal)=>{
      expect(deviceId).toBe(win);
      if(file.location==="downloads")throw new Error("目标电脑未开启「读取本机文件」");
      const {MiBoFileStore}=await import("../mibo-file-store");
      return new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner,name:"sample.txt"},(async function*(){yield Buffer.from("x")})(),signal);
    });
    let directResult:unknown;
    const started="请在 Windows 项目新建会话，找 temp 里最小的文件";
    const stop=vi.fn(async()=>{}), guide=vi.fn(async()=>{});
    const later="另外一件事先不操作。", named="查文件那个旧任务补一句：先收集临时目录。", deniedNamed="把查文件那个执行停掉。", namedStop="把查文件那个较早开的任务停掉。";
    let run:string|undefined; let published:unknown; const errors=new Map<string,string>();
    const devices=[phone,other,win].map(id=>({id,label:id===phone?"Android phone":id===win?"Windows":"Other client",online:true,executionOnline:id===win}));
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const inputDir=fixture.directory; fixture.directory=path.join(inputDir,"remote-host");mkdirSync(botRoot(),{recursive:true});
    try {
      await startHost({projectHistory:{read:vi.fn()},stop,guide,receipt:async()=>({state:"running"}),exportOrdinaryFile,
        exportFile:async(task,relative,id,owner,signal)=>{
          expect(task.runId).toBe(run); expect(task.projectId).toBe(project);expect(relative).toBe("temp/tiny.txt");
          const {MiBoFileStore}=await import("../mibo-file-store");
          return new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner,name:"tiny.txt"},(async function*(){yield Buffer.from("x")})(),signal);
        },projectSessions:{
        create,
        send:async input=>{
          expect(input.projectId).toBe(project); expect(input.instruction).toBe(started);
          run=input.operationId;
          new MintBotHandoff(taskFile(),()=>{}).record({kind:"session",id:run,runId:run,revision:1,trackedSession:true,
            state:"running",title:"查文件",instruction:input.instruction,requestId:input.requestId,projectId:project,sessionId:input.sessionId});
          return {taskId:run,execution:1,state:"running",projectId:project,sessionId:input.sessionId,title:"查文件"};
        },
      }},undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
        devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id),requestProjectAccess:vi.fn()}});
      fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
        const invoke=(name:string,args:unknown)=>customTools.find(t=>t.name===name)!.execute(name,args,undefined,undefined,{} as never);
        if(text===direct) {
          expect(customTools.some(t=>t.name==="device_files")).toBe(false);
          const found=await invoke("send_file",{deviceId:win,path:"sample.txt",location:"desktop"});
          directResult=JSON.parse((found.content[0] as {text:string}).text);
        } else if(text===denied) {
          await expect(invoke("send_file",{deviceId:win,path:"sample.txt",location:"downloads"})).rejects.toThrow("读取本机文件");
          await expect(invoke("create_project_session",{projectId:project,instruction:text})).rejects.toThrow("本条用户消息中明确授权");
          await expect(invoke("create_project_session",{projectId:project,instruction:text,userAuthorization:started})).rejects.toThrow("本条用户消息中明确授权");
          errors.set("ordinary-file-fallback","blocked");
        } else if(text===started) {
          try { await invoke("dispatch_agent",{title:"查文件",instruction:text,project}); }
          catch(err){errors.set("dispatch",String(err));}
          const receipt=await invoke("create_project_session",{projectId:project,instruction:text,userAuthorization:started});
          const {taskId}=JSON.parse((receipt.content[0] as {text:string}).text);
          const result=await invoke("send_file",{taskId,path:"temp/tiny.txt"});
          published=JSON.parse((result.content[0] as {text:string}).text);
        } else if(text!==later) {
          const namedArgs=text===named||text===deniedNamed||text===namedStop?{runId:run,userAuthorization:text}:{};
          try {
            await invoke("update_task",{taskId:run,action:text===named?"note":"stop",
              ...(text===named?{text:"先收集临时目录。"}:{}),...namedArgs});
          }catch(err){errors.set(text,String(err));}
        }
      }}}));
      await call("send",{text:direct},undefined,phone);
      await vi.waitFor(()=>expect(directResult).toMatchObject({stored:true,name:"sample.txt",size:1}));
      await call("send",{text:denied},undefined,phone);
      await vi.waitFor(()=>expect(errors.get("ordinary-file-fallback")).toBe("blocked"));
      expect(exportOrdinaryFile).toHaveBeenCalledTimes(2);
      expect(create).not.toHaveBeenCalled();
      await call("send",{text:started},undefined,phone);
      await vi.waitFor(()=>expect(published).toMatchObject({stored:true,name:"tiny.txt",size:1}));
      expect(create).toHaveBeenCalledOnce();
      expect(errors.get("dispatch")).toContain("查找、读取远程普通文件用 device_exec");
      await call("send",{text:"停止别台设备的执行"},undefined,other);
      await vi.waitFor(()=>expect(errors.get("停止别台设备的执行")).toContain("从对应会话"));
      expect(stop).not.toHaveBeenCalled();
      await call("send",{text:"算了，停下吧"},undefined,phone);
      await vi.waitFor(()=>expect(stop).toHaveBeenCalledWith(expect.objectContaining({runId:run,projectId:project})));
      await call("send",{text:later},undefined,phone);
      await call("send",{text:deniedNamed},undefined,other);
      await vi.waitFor(()=>expect(errors.get(deniedNamed)).toContain("自己任务"));
      expect(stop).toHaveBeenCalledTimes(1);
      await call("send",{text:named},undefined,phone);
      await vi.waitFor(()=>expect(guide).toHaveBeenCalledWith(expect.objectContaining({runId:run,projectId:project}),
        "先收集临时目录。","note",expect.any(String),1,expect.any(AbortSignal)));
      await call("send",{text:namedStop},undefined,phone);
      await vi.waitFor(()=>expect(stop).toHaveBeenCalledTimes(2));
    } finally {fixture.directory=inputDir;}
  });

  it.each(["检查 Windows 上的 Node 版本","帮我看看 Windows 的 node 是哪一版","再看看这台电脑的 npm 版本"])("routes paired shell directly without project handoff: %s",async question=>{
    const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false,access:{manage:false,projects:true}};
    const win={id:randomUUID(),label:"Windows PC",platform:"win32" as const,online:true,executionOnline:true};
    const devices=[phone,win];
    const receipt={platform:"win32",cwd:"D:/fixture",code:0,stdout:"v22.0",stderr:"",timedOut:false,truncated:false};
    const runCommand=vi.fn(async()=>receipt),create=vi.fn(),send=vi.fn();
    let error:unknown,done=false;
    const home=fixture.directory;
    fixture.directory=path.join(home,"command-"+randomUUID());mkdirSync(botRoot(),{recursive:true});
    try{
      await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send},runCommand},undefined,{
        hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
        devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)},
      });
      fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
        if(text!==question)return;
        try {
          const tool=customTools.find(t=>t.name==="device_exec")!;
          const invoke=(args:object)=>tool.execute(randomUUID(),{deviceId:win.id,command:"node -v",...args},undefined,undefined,{} as never);
          await expect(invoke({deviceId:randomUUID()})).rejects.toThrow("未找到已配对");
          await expect(invoke({project:phone.id+"/wrong"})).rejects.toThrow("项目");
          await expect(invoke({cwd:"/"})).rejects.toThrow();
          const response=await invoke({});
          expect(JSON.parse((response.content[0] as {text:string}).text)).toEqual({...receipt,deviceId:win.id,device:win.label});
          phone.access.projects=false;
          await expect(invoke({})).rejects.toThrow("未获设备操作权限");
        }catch(e){error=e;}finally{done=true;}
      }}}));
      await call("send",{text:question},undefined,phone.id);
      await vi.waitFor(()=>{if(error)throw error;expect(done).toBe(true);});
      expect(runCommand).toHaveBeenCalledExactlyOnceWith(win.id,{command:"node -v",timeoutMs:60000,project:undefined},expect.any(AbortSignal));
      expect(create).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
    }finally{fixture.directory=home;}
  });

  it("reads paired Windows performance directly without starting or messaging a project session",async()=>{
    const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false,access:{manage:false,projects:true}};
    const win={id:randomUUID(),label:"Windows PC",platform:"win32" as const,online:true,executionOnline:true};
    const offline={...win,id:randomUUID(),online:false,executionOnline:false};
    const devices=[phone,win,offline];
    const snapshot={platform:"win32",cwd:"D:/fixture",code:0,stdout:"CPU 21%",stderr:"",timedOut:false,truncated:false};
    const readStatus=vi.fn(),runCommand=vi.fn(async()=>snapshot),create=vi.fn(),send=vi.fn();
    let result:unknown,error:unknown,done=false;
    const originalHome=fixture.directory,question="查下 Windows 的 CPU 内存";
    fixture.directory=path.join(originalHome,"device-status-host");mkdirSync(botRoot(),{recursive:true});
    try{
      await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send},readStatus,runCommand},undefined,{
        hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
        devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)},
      });
      fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
        if(text!==question)return;
        try {
          expect(customTools.some(t=>t.name==="device_status")).toBe(false);
          const status=customTools.find(t=>t.name==="device_exec");
          expect(status).toBeDefined();
          if(!status)return;
          const invoke=(args:object)=>status.execute(randomUUID(),{command:"Get-CimInstance Win32_Processor",...args},undefined,undefined,{} as never);
          await expect(invoke({deviceId:offline.id})).rejects.toThrow("离线");
          await expect(invoke({deviceId:randomUUID()})).rejects.toThrow("未找到已配对");
          const response=await invoke({deviceId:win.id});
          result=JSON.parse((response.content[0] as {text:string}).text);
          runCommand.mockImplementationOnce(async()=>{phone.access.projects=false;return snapshot;});
          await expect(invoke({deviceId:win.id})).rejects.toThrow("未获设备操作权限");
          await expect(invoke({deviceId:win.id})).rejects.toThrow("未获设备操作权限");
        }catch(e){error=e;}finally{done=true;}
      }}}));
      await call("send",{text:question},undefined,phone.id);
      await vi.waitFor(()=>{if(error)throw error;expect(done).toBe(true);});
      expect(result).toEqual({...snapshot,deviceId:win.id,device:win.label});
      expect(readStatus).not.toHaveBeenCalled();expect(runCommand).toHaveBeenCalledTimes(2);
      expect(create).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }finally{fixture.directory=originalHome;}
  });

  it("makes retention guidance part of the normal MiBo prompt without pinning a casual answer",async()=>{
    const {conversationArtifactGuidance}=await import("../conversation-artifact-guidance");
    let prompt="";
    fixture.create.mockImplementation(async options=>({session:{messages:[],async prompt(){
      prompt=options.resourceLoader.systemPrompt;
    }}}));
    await call("send",{text:"晚上好"});
    await vi.waitFor(()=>expect(prompt).toContain("用可勾选清单"));
    expect(prompt).not.toContain(conversationArtifactGuidance);
    expect(prompt).toContain("长报告可以主动钉住");
    expect(prompt).toContain("勾选本身不授予");
    expect(prompt).not.toContain("配对模式下，优先");
    expect(prompt).toContain("只要求创建就留下空会话");
    expect(prompt).toContain("已提交、已排队还是提交失败");
    expect(botInputs().pinRefs()).toEqual([]);
    expect(botInputs().pinChecklists()).toEqual([]);
  });

  it.each([false,true])("stages autonomous research artifacts only on the published report (muted: %s)",async silent=>{
    const {conversationArtifactGuidance}=await import("../conversation-artifact-guidance");
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{}),id=randomUUID();
    const report="资料对照和待确认结论。",items=["核对兼容范围","确认上线窗口"];
    let reviewed=false;
    fixture.reviewSession.mockImplementation(async(options,finish:ToolDefinition)=>{
      expect(options.resourceLoader.systemPrompt).not.toContain(conversationArtifactGuidance);
      expect(options.resourceLoader.systemPrompt).toContain("用可勾选清单");
      const tools=new Map<string,ToolDefinition>(options.customTools.map((t:ToolDefinition)=>[t.name,t]));
      const pin=tools.get("pin_chat_reply")!,check=tools.get("chat_confirmation_checklist")!;
      const messages:unknown[]=[],manager=SessionManager.inMemory(fixture.directory);
      return {session:{messages,sessionManager:manager,sendCustomMessage:async()=>{
        await expect(tools.get("dispatch_agent")!.execute("denied",{contextScope:"public",title:"Unauthorized",instruction:"Do not run"},undefined,undefined,{} as never)).rejects.toThrow();
        await expect(pin.execute("other",{ref:"some-old-reply"},undefined,undefined,{} as never)).rejects.toThrow("自己的最终回复");
        await expect(check.execute("old",{action:"remove",id:randomUUID()},undefined,undefined,{} as never)).rejects.toThrow("自己的最终回复");
        await pin.execute("retain",{},undefined,undefined,{} as never);
        await check.execute("review",{action:"create",items},undefined,undefined,{} as never);
        expect(botInputs().pinRefs()).toEqual([]);
        expect(botInputs().pinChecklists()).toEqual([]);
        const outcome="delivered";
        await finish.execute("finish",{outcome},undefined,undefined,{} as never);
        if(!silent){const m=fauxAssistantMessage(report);messages.push(m);manager.appendMessage(m);}
        reviewed=true;
      }}};
    });
    ledger.record({id,runId:id,agentId:id,kind:"research",revision:1,title:"专项调查",instruction:"核对兼容范围",state:"running",muted:silent});
    ledger.transition({runId:id,state:"result",result:"已核实资料。"},1);
    await call("refresh-tasks");
    if(silent){
      expect(reviewed).toBe(false);
      expect(botInputs().pinRefs()).toEqual([]);expect(botInputs().pinChecklists()).toEqual([]);
      expect(ledger.notices()).toHaveLength(0);
    } else {
      await vi.waitFor(()=>expect(reviewed).toBe(true));
      await vi.waitFor(()=>expect(botInputs().pinRefs()).toHaveLength(1));
      const notice=ledger.notices()[0]!;
      const ref=botGeneration()+":delivery/"+notice.id;
      expect(notice.text).toBe(report);
      expect(botInputs().pinRefs()).toEqual([ref]);
      expect(botInputs().pinChecklists()).toMatchObject([{ref,items:items.map(text=>({text,checked:false}))}]);
    }
  });

  it("requires current pairing to list dispatches or open a transcript, including after a remote read",async()=>{
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const paired=randomUUID(),stranger=randomUUID(),task=randomUUID(),project=randomUUID()+"/"+randomUUID(),session=randomUUID();
    const entry={id:paired,label:"PC",online:true};
    let allowed=true;
    const remote=vi.fn(async()=>{allowed=false;return [{role:"assistant" as const,text:"这项执行的私有回复"}];});
    await startHost({projectHistory:{read:vi.fn()},conversation:remote},undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>true,emit:()=>{},devices:{get:id=>allowed&&id===paired?entry:undefined,list:()=>allowed?[entry]:[],requestProjectAccess:vi.fn()}});
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    ledger.record({id:task,runId:task,revision:1,trackedSession:true,kind:"session",state:"result",projectId:project,sessionId:session,title:"执行",instruction:"查询文件"});
    const query={taskId:task,runId:task};
    await expect(call("tasks",undefined,undefined,stranger)).rejects.toThrow("配对");
    await expect(call("task-conversation",query,undefined,stranger)).rejects.toThrow("配对");
    await expect(call("task-conversation",{taskId:randomUUID(),runId:task},undefined,paired)).resolves.toEqual([]);
    expect(remote).not.toHaveBeenCalled();
    await expect(call("task-conversation",query,undefined,paired)).rejects.toThrow("配对");
    await expect(call("tasks",undefined,undefined,paired)).rejects.toThrow("配对");
  });

  it("returns two different XLSX results to a paired chat-only phone over the existing attachment and download routes",async()=>{
    const {MiBoLink,rpcRequest,miboSocket,watchMiBoDevice}=await import("../mibo-link");
    const {once}=await import("node:events");
    const {decodeMiBoUploads}=await import("../mintbot-attachments");
    const Excel=(await import("exceljs")).default;
    const source=new Excel.Workbook();
    source.addWorksheet("销售").addRows([["小组","状态","金额"],["乙","完成",5],["甲","待办",9],["乙","完成",2],["甲","完成",3]]);
    const data=Buffer.from(await source.xlsx.writeBuffer()).toString("base64");
    const gateway=new MiBoLink(fixture.directory,undefined,(method,args,id)=>
      method==="pet-throw-check"?Reflect.apply(fixture.handlers.get("mintbot:pet-throw-check")!,null,[{miboClientId:id},...args]):
      call(method,method==="add-attachments"?decodeMiBoUploads(args[0]):args[0],undefined,id),async()=>({}),()=>{});
    const pairing=gateway.pair("Phone");
    const device={id:pairing.deviceId,label:"Phone",online:true,access:{manage:false,projects:false}};
    const desktop=gateway.pair("Desktop","darwin");
    const manager={id:desktop.deviceId,label:"Desktop",online:true,access:{manage:true,projects:true}};
    let sender:ReturnType<typeof watchMiBoDevice>|undefined;
    let phone:ReturnType<typeof miboSocket>|undefined;
    let active=true;
    try {
      const url="http://127.0.0.1:"+await gateway.listen("127.0.0.1",0);
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>false,emit:()=>{},devices:{
        list:()=>active?[device,manager]:[],get:id=>!active?undefined:id===device.id?device:id===manager.id?manager:undefined,
      }});
      const rpc=(method:string,input:unknown)=>rpcRequest(url,"/chat",pairing.credential,{method,args:[input]});
      let lastId="";
      for(const scenario of [
        {text:"把完成的订单按小组汇总金额，发我 Excel",job:{filters:[{column:2,op:"eq",value:"完成"}],aggregate:{op:"sum",by:[1],column:3,label:"合计"}},expected:[["小组","合计"],["乙",7],["甲",3]]},
        {text:"挑出大于 3 的，按金额倒排，只留金额和小组",job:{filters:[{column:3,op:"gt",value:3}],sort:{column:3,descending:true},select:[3,1]},expected:[["金额","小组"],[9,"甲"],[5,"乙"]]},
      ]) {
        const [file]=await rpc("add-attachments",[{name:"示例.xlsx",type:"application/octet-stream",data}]) as {id:string}[];
        expect(file).not.toHaveProperty("workbook");
        const requestId=randomUUID();
        let error:unknown,id="";
        fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
          session:{messages:[],async prompt(text:string){
            try {
              expect(text).toContain(file.id);expect(text).not.toContain(data);
              const tool=customTools.find(t=>t.name==="office_workbook")!;
              expect(tool.parameters).toHaveProperty("properties.aggregate");
              const run=async (args:Record<string,unknown>)=>{
                const reply=await tool.execute(randomUUID(),args,undefined,undefined,{} as never);
                return JSON.parse((reply.content[0] as {text:string}).text);
              };
              const read=await run({action:"read",workbookId:file.id,limit:2});
              expect(read.rows).toEqual([["小组","状态","金额"],["乙","完成",5]]);
              if(lastId) expect((await run({action:"read",workbookId:lastId})).rows[1]).toEqual(["乙",7]);
              await expect(run({action:"read",workbookId:randomUUID()})).rejects.toThrow("本次上传");
              const args={action:"export",workbookId:file.id,name:"结果.xlsx",...scenario.job};
              const receipt=await run(args);
              expect(receipt).not.toHaveProperty("path");
              expect(await run(args)).toMatchObject({id:receipt.id,reused:true});
              id=receipt.id;
            } catch(e){error=e;}
          }},
        }));
        await rpc("send",{text:scenario.text,requestId,attachmentIds:[file.id]});
        await vi.waitFor(()=>{if(error)throw error;expect(id).toBeTruthy();},{timeout:10000});
        expect(botInputs().deliveredFiles(requestId,1)).toHaveLength(1);
        const page=await rpc("view",50) as MintBotView;
        expect(page.messages.flatMap(m=>m.files??[]).filter(f=>f.id===id)).toMatchObject([{path:"结果.xlsx"}]);
        expect(JSON.stringify(page)).not.toContain(data);
        expect(await rpc("delivery-info",id)).toMatchObject({name:"结果.xlsx",id});
        if(!lastId){
          sender=watchMiBoDevice({...desktop,url},async()=>{throw new Error("no work requested");});
          phone=miboSocket({...pairing,url},"/events?after=99999","desktop");
          await once(phone,"open");
          const subscriptionId=randomUUID();
          phone.send(JSON.stringify({channel:"mintbot:pet-throw-subscribe",value:{active:true,generation:page.generation,subscriptionId}}));
          phone.ping();await once(phone,"pong");
          await expect.poll(()=>sender?.online()).toBe(true);
          const messageRef=page.messages.find(m=>m.files?.some(f=>f.id===id))!.ref;
          const signal={id:randomUUID(),fileId:id,messageRef,generation:page.generation,instanceId:gateway.instanceId};
          const check=fixture.handlers.get("mintbot:pet-throw-check")!;
          const checkCard=(change:object)=>Reflect.apply(check,null,[{miboClientId:desktop.deviceId},{...signal,...change},device.id]);
          expect(await checkCard({messageRef:page.generation+":input/"+randomUUID()})).toBe(false);
          expect(await checkCard({generation:randomUUID()})).toBe(false);
          expect(await checkCard({fileId:randomUUID()})).toBe(false);
          const request={method:"pet-throw",args:[signal]};
          await expect(rpcRequest(url,"/chat",pairing.credential,request)).rejects.toThrow("管理桌面");
          const frames:unknown[]=[];
          phone.on("message",data=>frames.push(JSON.parse(data.toString())));
          await expect(rpcRequest(url,"/chat",desktop.credential,request)).resolves.toBe("queued");
          await expect(rpcRequest(url,"/chat",desktop.credential,request)).resolves.toBe("duplicate");
          await expect.poll(()=>frames).toEqual([{channel:"mintbot:pet-throw",value:{
            id:signal.id,fileId:id,generation:page.generation,instanceId:gateway.instanceId,subscriptionId}}]);
          expect((await rpc("view",50) as MintBotView).messages.flatMap(m=>m.files??[]).filter(f=>f.id===id)).toHaveLength(1);
        }
        const dl=await fetch(url+"/files/"+id,{headers:{authorization:"Bearer "+pairing.credential}});
        expect(dl.status).toBe(200);
        const out=new Excel.Workbook();await out.xlsx.load(await dl.arrayBuffer());
        expect(out.worksheets[0].getSheetValues().slice(1).map(row=>(row as unknown[]).slice(1))).toEqual(scenario.expected);
        lastId=id;
      }
      expect(sendMessage).not.toHaveBeenCalled();
      active=false;
      expect((await fetch(url+"/files/"+lastId,{headers:{authorization:"Bearer "+pairing.credential}})).status).toBeGreaterThanOrEqual(400);
    } finally {sender?.close();phone?.close();await gateway.close();}
  },30000);
}
