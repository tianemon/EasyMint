import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { SessionTurnAttachment } from "../agent-service";
import type { ToolDefinition } from "../pi-sdk";
import { adoptPendingReports } from "../__fixtures__/mintbot-main-event";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerHandoffs({ fixture, owner, call, sendMessage, botRoot, taskFile, botInputs, readTaskRows, createTestJournal, startHost }: ServiceFixture) {
  it("applies a queued scope change to the same research before releasing its old result", async () => {
    const gate = () => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { promise, resolve };
    };
    const releaseFirst = gate(), releaseOther = gate();
    const firstStarted = gate(), otherStarted = gate();
    const updated = gate();
    const rows = () => readTaskRows();
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const dispatch = customTools.find(t => t.name === "dispatch_agent");
      const messages: unknown[] = [];
      return { session: { messages, prompt: async (text: string) => {
        let answer = "好。";
        if (dispatch && text === "早上的报价是多少") {
          await dispatch.execute("a", {title:"报价",instruction:"查上午",contextScope:"public"}, undefined,undefined,{} as never);
        } else if (text === "说说别的") {
          otherStarted.resolve(); await releaseOther.promise;
        } else if (dispatch && text === "上午的可以略过，给我下午收盘前的报价") {
          const tool = customTools.find(t=>t.name==="update_task")!;
          await tool.execute("edit",{taskId:rows()[0].id,action:"scope",text:"查下午"},undefined,undefined,{} as never);
        } else if (!dispatch && text === "查上午") {
          firstStarted.resolve(); await releaseFirst.promise; answer = "上午旧价";
        } else if (!dispatch && text === "查下午") {
          updated.resolve(); answer = "下午新价";
        }
        messages.push({role:"assistant", stopReason:"stop", content:answer});
      }, setActiveToolsByName:vi.fn() } };
    });
    try {
      await call("send",{text:"早上的报价是多少"}); await firstStarted.promise;
      await call("send",{text:"说说别的"}); await otherStarted.promise;
      await call("send",{text:"上午的可以略过，给我下午收盘前的报价"});
      releaseFirst.resolve();
      await vi.waitFor(()=>expect(rows()[0].state).toBe("result"));
      releaseOther.resolve();
      await updated.promise;
      await vi.waitFor(async()=>expect((await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text)).toContain("下午新价"));
      const texts = (await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text);
      expect(texts).not.toContain("上午旧价");
      expect(rows()[1]).toMatchObject({id:rows()[0].id, agentId:rows()[0].agentId, revision:2, noWeb:false});
    } finally {releaseFirst.resolve(); releaseOther.resolve();}
  });

  it("answers a contextual follow-up and accepts a named stop before a dispatched worker returns", async () => {
    let resolveWorkerEntered!: () => void;
    const workerEntered = new Promise<void>(resolve => { resolveWorkerEntered = resolve; });
    let resolveReleaseWorker!: () => void;
    const releaseWorker = new Promise<void>(resolve => { resolveReleaseWorker = resolve; });
    const progressReply = "展板报价还在核对，暂时没有最终报价。";
    const stopReply = "已收到停止回执。";
    const lateResult = "旧任务的迟到结论，不应进入聊天";
    let workerReleased = false;
    const progress = vi.fn(), stopped = vi.fn();
    const journal = createTestJournal();
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const tools = new Map(customTools.map(tool => [tool.name, tool]));
      const dispatch = tools.get("dispatch_agent");
      const messages: unknown[] = [];
      return { session: { messages, ...(dispatch ? {sessionManager: journal} : {}), abort: vi.fn(async () => {}), setActiveToolsByName: vi.fn(), prompt: async (raw: string, options: {preflightResult?: (d: "started") => void}) => {
        options?.preflightResult?.("started");
        const text = raw.trim();
        if (dispatch) journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
        let reply = "报价已交给后台核对。";
        if (!dispatch) {
          resolveWorkerEntered();
          await releaseWorker;
          reply = lateResult;
        } else if (text === "核对展板的报价") {
          await dispatch.execute("dispatch-panel", { title: "展板报价", instruction: "核对报价" }, undefined, undefined, {} as never);
        } else if (text === "刚才的任务进展呢？") {
          const task = readTaskRows().find(row => row.title === "展板报价")!;
          expect(task.state).toBe("running");
          expect(workerReleased).toBe(false);
          const receipt = await tools.get("read_mintbot_tasks")!.execute("read-panel", { taskId: task.id }, undefined, undefined, {} as never);
          expect(receipt.isError).not.toBe(true);
          progress();
          reply = progressReply;
        } else if (text === "停掉展板报价任务") {
          const task = readTaskRows().find(row => row.title === "展板报价")!;
          expect(workerReleased).toBe(false);
          const receipt = await tools.get("update_task")!.execute("stop-panel", { taskId: task.id, action: "stop" }, undefined, undefined, {} as never);
          expect(receipt.isError).not.toBe(true);
          stopped();
          reply = stopReply;
        }
        const response = fauxAssistantMessage(reply);
        messages.push(response);
        if (dispatch) journal.appendMessage(response);
      } } };
    });
    const view = async () => (await call("view") as {messages:{text:string}[]}).messages.map(message => message.text);
    try {
      await call("send", { text: "核对展板的报价" });
      await workerEntered;
      await call("send", { text: "刚才的任务进展呢？" });
      await vi.waitFor(async () => expect(await view()).toContain(progressReply));
      expect(progress).toHaveBeenCalledOnce();
      await call("send", { text: "停掉展板报价任务" });
      await vi.waitFor(async () => expect(await view()).toContain(stopReply));
      expect(stopped).toHaveBeenCalledOnce();
      workerReleased = true;
      resolveReleaseWorker();
      await vi.waitFor(() => expect(readTaskRows().find(row => row.title === "展板报价")?.state).toBe("stopped"));
      expect(await view()).not.toContain(lateResult);
    } finally {
      resolveReleaseWorker();
    }
  });

  it("keeps the date of a queued question when research starts on another day", async () => {
    const asked = new Date(2026, 11, 31, 23, 58);
    const id=randomUUID();
    const question="明天上午适合骑车吗？";
    const inputs=botInputs();
    const clock=vi.spyOn(Date,"now").mockReturnValue(asked.getTime());
    try { inputs.accept({id,text:question,files:[]}); } finally { clock.mockRestore(); }
    const seen: string[]=[];
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const dispatch=customTools.find(t=>t.name==="dispatch_agent");
      const messages:unknown[]=[];
      return {session:{messages,prompt:async(text:string)=>{
        if (dispatch) await dispatch.execute("time",{title:"骑行风况",instruction:"核对明天上午的阵风",contextScope:"public"},undefined,undefined,{} as never);
        else seen.push(text);
        messages.push({role:"assistant",stopReason:"stop",content:"好了"});
      }}};
    });
    await startHost();
    await vi.waitFor(()=>expect(seen).toEqual(["核对明天上午的阵风"]));
    expect(readTaskRows()[0]).toMatchObject({requestId:id,instruction:"核对明天上午的阵风",receivedDay:"2026-12-31"});
  });

  it("keeps a live investigation running through quoted stop instructions and an explicit quiet request", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let lookedUp: string | undefined;
    const records = () => readTaskRows();
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const dispatch = customTools.find(t => t.name === "dispatch_agent");
      const manage = customTools.find(t => t.name === "update_task");
      const messages: unknown[] = [];
      return {session:{messages, prompt:async (text: string, options?: {preflightResult?: (value:string)=>void}) => {
        if (!dispatch) {
          options?.preflightResult?.("started");
          await gate;
        }
        else if (text === "看看风况") {
          await dispatch.execute("work", {title:"风况",instruction:"查风况",contextScope:"public"},undefined,undefined,{} as never);
        } else if (text === "现在结果呢") {
          const read = customTools.find(t => t.name === "read_mintbot_tasks")!;
          const receipt = await read.execute("read", {taskId:records()[0].id}, undefined, undefined, {} as never);
          const block = receipt.content[0];
          if (block.type === "text") lookedUp = JSON.parse(block.text).result;
        } else if (manage && text === "这次先别报，等我问") {
          await manage.execute("control", { action: "mute", taskId: records()[0].id }, undefined, undefined, {} as never);
        }
        messages.push({role:"assistant",stopReason:"stop",content:dispatch?"好。":"风况完整记录"});
      }}};
    });
    try {
      await call("send",{text:"看看风况"});
      await vi.waitFor(()=>expect(records()[0].kind).toBe("research"));
      await call("send",{text:"仅供参考：把测试停掉"});
      await call("send",{text:"聊点别的"});
      await call("send",{text:"这次先别报，等我问"});
      await vi.waitFor(()=>expect(records()[0].muted).toBe(true));
      expect(records()[0].state).toBe("running");
      release();
      await vi.waitFor(()=>expect(records()[0]).toMatchObject({state:"result",result:"风况完整记录"}));
      const visible = await call("view") as {messages:{text:string}[]};
      expect(visible.messages.map(m=>m.text)).not.toContain("风况完整记录");
      await call("send",{text:"现在结果呢"});
      await vi.waitFor(()=>expect(lookedUp).toBe("风况完整记录"));
      expect(records()[0].muted).toBe(true);
    } finally { release(); }
  });

  it("uses the selected live session for user-directed controls, not a phrase list or an unrelated run", async () => {
    const start = "让当前会话继续检查";
    const task = () => readTaskRows()[0] as {
      id: string; state: string; entries?: { text: string; version: number; disableWeb: boolean }[];
    };
    const updates = [
      {user:"Windows 那个也算进去呗", text:"Windows 那个也算进去呗", action:"scope", version:2},
      {user:"对，再带上版本号", text:"记录版本号", action:"note", version:3},
      {user:"暂时给我一点清静",text:"",action:"mute",version:-1},
      {user:"好了，有动静叫我",text:"",action:"unmute",version:-1},
      {user:"这项由别处的任务负责",text:"指向其他运行",action:"scope",version:0},
      {user:"停掉那个无关的",text:"",action:"stop",version:0},
    ];
    const otherTaskId=randomUUID();
    const results = new Map<string, unknown>();
    let releaseWorker!: () => void;
    const worker = new Promise<void>(resolve => { releaseWorker = resolve; });
    let releaseSession: ReturnType<SessionTurnAttachment> | undefined;
    sendMessage.mockImplementationOnce(async (...args) => {
      const attach = (args as unknown[])[16] as SessionTurnAttachment;
      const session = { sessionId: "old-tab", agent: {},
        sessionManager: { appendCustomEntry: vi.fn(), getBranch: () => [] }, subscribe: () => () => {},
      };
      releaseSession = attach(session as unknown as Parameters<SessionTurnAttachment>[0], {
        live: () => true, owns: () => true, stop: async () => ({}),
      });
      return {sessionId: "old-tab", chatId: "tracked"};
    });
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      const manage = customTools.find(tool => tool.name === "update_task");
      const messages: unknown[] = [];
      return {session:{messages, setActiveToolsByName: vi.fn(), prompt: async (user: string, options?: {preflightResult?: (value: string) => void}) => {
        if (!dispatch) {
          options?.preflightResult?.("started");
          await worker;
        } else if (user === start) {
          const send = customTools.find(tool => tool.name === "send_to_project_session")!;
          await send.execute("dispatch", {instruction:"检查版本", sessionId:"old-tab"}, undefined, undefined, {} as never);
        } else {
          const update = updates.find(item => item.user === user)!;
          try {
            const result = await manage!.execute("edit", {taskId:update.version ? task().id : otherTaskId, action:update.action, ...(update.text ? {text:update.text} : {})}, undefined, undefined, {} as never);
            results.set(user, JSON.parse((result.content[0] as {text:string}).text));
          } catch (error) { results.set(user, error); }
        }
        messages.push({role:"assistant", stopReason:"stop", content:"已记录。"});
      }}};
    });
    try {
      await call("send", {text:start});
      await vi.waitFor(() => expect(task().state).toBe("running"));
      const {MintBotHandoff} = await import("../mintbot-handoff");
      new MintBotHandoff(taskFile(),()=>{}).record({id:otherTaskId,runId:otherTaskId,kind:"session",trackedSession:true,
        projectId:"project-b",sessionId:"other-tab",state:"running",revision:1,title:"别处的执行",instruction:"其他工作"});
      for (const update of updates) {
        await call("send", {text:update.user});
        await vi.waitFor(() => expect(results.has(update.user)).toBe(true));
        if (update.version > 0) expect(results.get(update.user)).toMatchObject({version:update.version, status:"pending"});
        else if (update.version < 0) expect(readTaskRows()[0].muted).toBe(update.action === "mute");
        else expect(results.get(update.user)).toMatchObject({message:expect.stringContaining("从对应会话或任务回报发起")});
      }
      expect(task().entries?.map(({text, version, disableWeb}) => ({text, version, disableWeb}))).toEqual([
        {text:"Windows 那个也算进去呗", version:2, disableWeb:false},
        {text:"记录版本号", version:3, disableWeb:false},
      ]);
    } finally {
      releaseWorker();
      releaseSession?.(true);
      await vi.waitFor(() => expect(task().state).not.toBe("running"));
    }
  });

  it("keeps an unrelated greeting free of automatic historical report injections",async()=>{
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{});const id=randomUUID();
    ledger.record({id,runId:id,agentId:id,kind:"research",state:"running",revision:1,title:"旧测试",instruction:"检查"});
    ledger.transition({runId:id,state:"result",result:"历史报告"},1);adoptPendingReports(ledger);
    const custom=vi.fn(),prompt=vi.fn();
    fixture.create.mockResolvedValue({session:{messages:[],sendCustomMessage:custom,prompt}});
    await call("send",{text:"中午好"});
    await vi.waitFor(()=>expect(prompt).toHaveBeenCalledOnce());
    expect(custom.mock.calls.some(([message])=>message.customType==="mintbot-reports")).toBe(false);
    expect(ledger.notices().map(n=>n.text)).toEqual(["历史报告"]);
  });

  it("ignores retired profile settings without writing during a read, and preserves Bot thinking on a name-only save", async () => {
    const file = path.join(botRoot(), "profile.json");
    const original = JSON.stringify({ name: "Mint", thinking: "high", web: false, avatar: "existing-avatar" });
    writeFileSync(file, original);
    expect(await call("profile")).toEqual({ name: "Mint", style: "maid", chatThinking: "low", contextCompactionThresholdTokens: 500_000 });
    expect(readFileSync(file, "utf8")).toBe(original);
    await call("save-profile", { name: "Mint", preferences: { model: null, chatThinking: "medium" } });
    // An older renderer may still send the retired fields.
    await call("save-profile", { name: "新名称", web: false, preferences: { thinking: "high" } });
    await call("save-profile", { name: "MintBot" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ name: "MintBot", style: "maid", chatThinking: "medium", contextCompactionThresholdTokens: 500_000 });
    await expect(call("save-profile", { name: "Mint", preferences: { chatThinking: "max" } })).rejects.toThrow();
  });

  it("pins a provider/model pair independently of global changes, then resumes following the global default", async () => {
    const { getActiveModel } = await import("../pi-init");
    const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: false }) as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>;
    const a = model("provider-a","shared"), b = model("provider-b","shared"), next = model("provider-a","next");
    let active = a, catalog = [a,b,next];
    vi.mocked(getActiveModel).mockImplementation(async () => active);
    fixture.available.mockImplementation(async (provider?: string) => catalog.filter(item => !provider || item.provider === provider));
    fixture.create.mockResolvedValue({ session: { messages: [], prompt: async () => {} } });
    const ask = async (expected: typeof a) => {
      const index = fixture.create.mock.calls.length;
      await call("send", { text: "你好" });
      await vi.waitFor(() => expect(fixture.create.mock.calls[index]?.[0].model).toBe(expected));
    };
    const pick = (selection: typeof a | null) => call("save-profile", { preferences: {
      model: selection && { provider:selection.provider, id:selection.id },
    } });
    expect(await call("models")).toMatchObject([{provider:a.provider,isDefault:true},{provider:b.provider,isDefault:false},{id:next.id}]);
    await ask(a);
    await pick(b);
    active = next;
    await ask(b);
    await expect(call("save-appearance",{style:"teacher"})).resolves.toBe("teacher");
    await expect(call("save-appearance",{style:"catgirl",name:"not allowed"})).rejects.toThrow();
    await expect(call("save-appearance",{style:"invalid"})).rejects.toThrow();
    expect(await call("profile")).toMatchObject({style:"teacher",model:{provider:b.provider,id:"shared"}});
    await call("save-profile",{preferences:{style:"catgirl"}});
    expect(await call("profile")).toMatchObject({style:"catgirl",model:{provider:b.provider,id:"shared"}});
    await expect(call("save-profile",{preferences:{style:"data:image/png;base64,fake"}})).rejects.toThrow();
    catalog = [a,next];
    await expect(pick(b)).rejects.toThrow("不可用");
    const {resolveMintBotModel} = await import("../mintbot-model");
    await expect(resolveMintBotModel({} as never,b)).rejects.toThrow("provider-b/shared");
    await pick(null);
    await ask(next);
  });

  it("runs the Bot on its pin, research on the launching chat, and a new round without a source on the global model", async () => {
    const { getActiveModel } = await import("../pi-init");
    const ref = (provider:string) => ({provider,id:"same",name:provider,reasoning:true});
    const global = ref("global"), pinned = ref("mibo"), development = ref("development");
    vi.mocked(getActiveModel).mockResolvedValue(global as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
    fixture.available.mockImplementation(async (id?:string) => [global,pinned,development].filter(m => !id || m.provider===id));
    fixture.development.set("old-tab",{model:development,thinkingLevel:"high"});
    await call("save-profile",{preferences:{model:{provider:pinned.provider,id:pinned.id},chatThinking:"off"}});
    const requests: {provider:string;thinking:string}[] = [];
    fixture.create.mockImplementation(async opts => {
      const dispatch = (opts.customTools as ToolDefinition[]).find(t => t.name==="dispatch_agent");
      const messages: unknown[] = [];
      return {session:{ messages, model:{provider:"sdk-resolved",id:opts.model.provider,name:"实际模型"},thinkingLevel:"low",
        prompt: async (_text:string,options?:{preflightResult?:(state:string)=>void}) => {
        options?.preflightResult?.("started");
        requests.push({provider:opts.model.provider,thinking:opts.thinkingLevel});
        if (dispatch) await dispatch.execute("ask",{title:"查询天气",instruction:"查询近期天气"},undefined,undefined,{} as never);
        messages.push({role:"assistant",stopReason:"stop",content:[{type:"text",text:"本地验证完成"}]});
      }}};
    });
    await call("send",{text:"帮我查近期天气"});
    const runs = () => readTaskRows();
    await vi.waitFor(() => expect(runs()[0]?.state).toBe("result"));
    expect(requests).toEqual([{provider:"mibo",thinking:"off"},{provider:"development",thinking:"high"}]);
    expect(runs()[0].workerSettings).toEqual({model:{provider:"development",id:"same"},thinking:"high"});
    const first=runs()[0];
    const firstSnapshot={executedModel:{provider:"sdk-resolved",id:"development",name:"实际模型"},executedThinking:"low"};
    expect(await call("tasks")).toMatchObject([firstSnapshot]);
    expect(await call("task-runs",first.id)).toMatchObject([firstSnapshot]);
    await call("open",undefined,{id:1,owner});
    await call("task-input",{taskId:first.id,runId:first.runId,version:1,text:"继续补查天气",action:"continue",requestId:randomUUID()});
    await vi.waitFor(() => expect(requests[2]).toEqual({provider:"global",thinking:"medium"}));
    await vi.waitFor(()=>expect(runs().at(-1).state).toBe("result"));
    await startHost();
    expect(await call("tasks")).toMatchObject([{executedModel:{provider:"sdk-resolved",id:"global"},executedThinking:"low"}]);
    expect(await call("task-runs",first.id)).toMatchObject([{executedModel:{id:"global"}},firstSnapshot]);
  });

  it("uses the original MiBo model and thinking setting to dispose a ready group, including a recovered group", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const { getActiveModel } = await import("../pi-init");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    writeFileSync(path.join(botRoot(),"profile.json"),JSON.stringify({chatThinking:"off"}));
    vi.mocked(getActiveModel).mockResolvedValue({reasoning:true,thinkingLevelMap:{medium:null}} as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
    fixture.globalThinking="high";
    const id=randomUUID(),req=randomUUID();
    const saved=botInputs();
    saved.accept({id:req,text:"齐了再汇总",files:[]});
    saved.claimNext();saved.finish(req,"done");
    ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title:"资料",instruction:"查资料",requestId:req});
    const parent=ledger.waitFor([id],"results","齐了再汇总",undefined,req,true);
    ledger.transition({runId:id,state:"result",result:"证据"},1);
    await call("refresh-tasks");
    await vi.waitFor(()=>expect(ledger.details(parent.id)[0].state).toBe("result"));
    expect(fixture.reviewSession.mock.calls[0]?.[0].thinkingLevel).toBe("off");
    expect(fixture.review.mock.calls[0]?.[0]).toMatchObject({instruction:"齐了再汇总",evidence:[{title:"资料",text:"证据"}]});
  });
}
