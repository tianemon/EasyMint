import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RemoteCommandRouter } from "./remote-command-router";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { createDelegation, resetRegistry } from "./task/registry";
import type { AgentService } from "./agent-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { Store } from "./store";
import type { RemoteCommandEnvelope, RemoteCommandName, RemoteProject } from "../../shared/remote-protocol";
import { isSessionOpenElsewhere, removeMobileConnection } from "./session-visibility";
import { appEventBus } from "./app-event-bus";

/**
 * 远程停止命令（shell.stop / delegation.stop）的归属校验。
 *
 * 停止是破坏性操作：远端只递交 ID，能不能停由 PC 判定——必须拒绝「不属于该会话」的目标，
 * 否则手机端可以凭任意 ID 停掉别的会话（甚至别的项目）正在跑的后台命令与委派。
 */

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
// 只用到 agent-service 的两个模块级函数；避免在测试里加载整个 agent-service（pi SDK / 会话栈）
vi.mock("./agent-service", () => ({
  getPendingAskSnapshots: () => [],
  respondAsk: vi.fn(() => null),
}));

afterEach(() => {
  vi.restoreAllMocks();
  resetRegistry();
});

function envelope(command: RemoteCommandName, data: Record<string, unknown>, sessionId = "session-1"): RemoteCommandEnvelope {
  return {
    version: 1,
    connectionId: "connection-1",
    sequence: 1,
    sentAt: Date.now(),
    kind: "command",
    requestId: "request-1",
    projectId: "project-1",
    sessionId,
    payload: { command, data },
  };
}

function createRouter() {
  const requireSession = vi.fn(async () => ({
    project: { path: "/tmp/project" },
    session: { sessionId: "session-1" },
  }));
  const stopDelegationTask = vi.fn(async () => {});
  const router = new RemoteCommandRouter(
    { requireSession } as unknown as SessionCoordinator,
    { stopDelegationTask } as unknown as AgentService,
    {} as unknown as Store,
    {} as unknown as Electron.BrowserWindow,
  );
  return { router, requireSession, stopDelegationTask };
}

it("returns bounded system resource diagnostics without project or session data", async () => {
  const { router } = createRouter();
  const result = await router.handle("device-1", envelope("diagnostic.sample", {})) as { cpuPercent: number | null; memoryPercent: number };
  expect(Object.keys(result).sort()).toEqual(["cpuPercent", "memoryPercent"]);
  if (result.cpuPercent !== null) {
    expect(result.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(result.cpuPercent).toBeLessThanOrEqual(100);
  }
  expect(result.memoryPercent).toBeGreaterThanOrEqual(0);
  expect(result.memoryPercent).toBeLessThanOrEqual(100);
});

it("keeps a remote image-only message's filename in the attachment payload", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-remote-image-"));
  vi.stubEnv("EASYMINT_HOME", root);
  const sendMessage = vi.fn(async () => ({ sessionId: "session-1", chatId: "chat-1" }));
  const router = new RemoteCommandRouter({
    getOpenProject: () => ({ path: root }), requireSession: async () => ({}),
  } as unknown as SessionCoordinator, { sendMessage } as unknown as AgentService, {} as Store, {} as Electron.BrowserWindow);
  const observe = vi.fn();
  const unsubscribe = appEventBus.subscribe(observe);
  const image = { name: "screenshot.png", kind: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
  try {
    await router.handle("device-1", envelope("session.send", { attachments: [image] }));
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      channel: "agent:stream",
      data: expect.objectContaining({
        type: "user_message", text: "",
        details: expect.objectContaining({ attachments: [expect.objectContaining({ name: image.name, kind: "image" })] }),
      }),
    }));
  } finally {
    unsubscribe();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true });
  }
});

function stubShells(shells: Array<{ id: string; sessionId?: string; logPath?: string }>): void {
  vi.spyOn(backgroundShellRegistry, "list")
    .mockReturnValue(shells.map((shell) => shell as unknown as BackgroundShell));
}

describe("RemoteCommandRouter · shell.stop", () => {
  it("停止本会话的后台命令：走 registry.stop 且来源记为用户", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-1" }]);
    const stop = vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(router.handle("device-1", envelope("shell.stop", { shellId: "shell-1" })))
      .resolves.toEqual({ ok: true });
    expect(stop).toHaveBeenCalledWith("shell-1", "user");
  });

  it("拒绝其他会话的后台命令，且不触发停止", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-2" }]);
    const stop = vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(router.handle("device-1", envelope("shell.stop", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    expect(stop).not.toHaveBeenCalled();
  });

  it("拒绝无会话归属（sessionId 缺失）与不存在的后台命令", async () => {
    stubShells([{ id: "shell-1" }]);
    vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(router.handle("device-1", envelope("shell.stop", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    await expect(router.handle("device-1", envelope("shell.stop", { shellId: "shell-404" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
  });
});

describe("RemoteCommandRouter · shell.readLog", () => {
  it("按 shellId 读本会话命令的日志尾部，不回传本机路径", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-shell-log-"));
    const logPath = path.join(dir, "shell.log");
    fs.writeFileSync(logPath, "line-1\nline-2\n");
    stubShells([{ id: "shell-1", sessionId: "session-1", logPath }]);
    const { router } = createRouter();

    const result = await router.handle("device-1", envelope("shell.readLog", { shellId: "shell-1" }));
    expect(result).toEqual({ content: "line-1\nline-2\n", truncated: false });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("拒绝其他会话的后台命令与不存在的命令（归属校验与 shell.stop 同一条）", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-2", logPath: "/tmp/whatever.log" }]);
    const { router } = createRouter();

    await expect(router.handle("device-1", envelope("shell.readLog", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    await expect(router.handle("device-1", envelope("shell.readLog", { shellId: "shell-404" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
  });
});

describe("RemoteCommandRouter · delegation.stop", () => {
  it("停止本会话的委派任务：复用主进程 stopDelegationTask", async () => {
    const record = createDelegation("session-1", [{ task: "做事" }], "session-1");
    const { router, stopDelegationTask } = createRouter();

    await expect(router.handle("device-1", envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 0,
    }))).resolves.toEqual({ ok: true });
    expect(stopDelegationTask).toHaveBeenCalledWith(record.delegationId, 0);
  });

  it("拒绝其他会话的委派，且不触发停止", async () => {
    const record = createDelegation("session-2", [{ task: "做事" }], "session-2");
    const { router, stopDelegationTask } = createRouter();

    await expect(router.handle("device-1", envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 0,
    }))).rejects.toMatchObject({ code: "DELEGATION_NOT_FOUND" });
    expect(stopDelegationTask).not.toHaveBeenCalled();
  });

  it("拒绝越界任务序号与非法委派 ID", async () => {
    const record = createDelegation("session-1", [{ task: "做事" }], "session-1");
    const { router, stopDelegationTask } = createRouter();

    await expect(router.handle("device-1", envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 3,
    }))).rejects.toMatchObject({ code: "DELEGATION_NOT_FOUND" });
    await expect(router.handle("device-1", envelope("delegation.stop", {
      delegationId: "not-a-uuid",
      taskIndex: 0,
    }))).rejects.toThrow();
    expect(stopDelegationTask).not.toHaveBeenCalled();
  });
});

describe("RemoteCommandRouter · 手机端列全部项目与开窗", () => {
  const routerWith = (
    coordinator: Partial<SessionCoordinator>,
    openProject?: (projectId: string) => Promise<void>,
  ) => new RemoteCommandRouter(
    coordinator as unknown as SessionCoordinator,
    {} as unknown as AgentService,
    {} as unknown as Store,
    {} as unknown as Electron.BrowserWindow,
    openProject,
  );

  it("advertises project browsing before clients use the new commands", async () => {
    const router = new RemoteCommandRouter(
      {} as SessionCoordinator, {} as AgentService,
      { getSettings: () => ({}) } as unknown as Store,
      {} as Electron.BrowserWindow,
    );
    await expect(router.handle("device-1", envelope("capability.models", {})))
      .resolves.toMatchObject({ features: { projectBrowse: true, sessionView: true, projectCards: true } });
  });

  it("keeps mobile presence independent from message subscriptions and supports leaving", async () => {
    const router = routerWith({ getOpenProject: vi.fn() as never });
    const command = envelope("session.view", { viewerId: "viewer-1" });
    command.sessionId = "view-session";
    await expect(router.handle("device-1", command)).resolves.toEqual({ ok: true });
    expect(isSessionOpenElsewhere("view-session")).toBe(true);
    const leave = envelope("session.view", { viewerId: "viewer-1" });
    delete leave.sessionId;
    leave.sequence = command.sequence + 1;
    await router.handle("device-1", leave);
    expect(isSessionOpenElsewhere("view-session")).toBe(false);
    removeMobileConnection("device-1", command.connectionId);
  });

  it("project.list 返回全部项目（含未打开的标记）", async () => {
    const projects: RemoteProject[] = [{ id: "p1", name: "P1", status: "development", open: false }];
    const listProjects = vi.fn(() => projects);
    const router = routerWith({ listProjects });
    await expect(router.handle("device-1", envelope("project.list", {}))).resolves.toEqual(projects);
    expect(listProjects).toHaveBeenCalledOnce();
  });

  it("project.open 调用注入的开窗回调并带上项目 ID", async () => {
    const openProject = vi.fn(async () => {});
    const router = routerWith({}, openProject);
    await expect(router.handle("device-1", envelope("project.open", {})))
      .resolves.toEqual({ ok: true, projectId: "project-1" });
    expect(openProject).toHaveBeenCalledExactlyOnceWith("project-1");
  });

  it("未注入开窗回调时明确拒绝，不静默成功", async () => {
    const router = routerWith({});
    await expect(router.handle("device-1", envelope("project.open", {})))
      .rejects.toThrow("不支持打开项目窗口");
  });

  it("缺少项目 ID 时拒绝开窗，且不触发回调", async () => {
    const openProject = vi.fn(async () => {});
    const router = routerWith({}, openProject);
    const command = envelope("project.open", {});
    command.projectId = undefined;
    await expect(router.handle("device-1", command)).rejects.toThrow();
    expect(openProject).not.toHaveBeenCalled();
  });

  it("开窗回调失败时不返回成功", async () => {
    const openProject = vi.fn(async () => { throw new Error("项目窗口未就绪"); });
    const router = routerWith({}, openProject);
    await expect(router.handle("device-1", envelope("project.open", {})))
      .rejects.toThrow("项目窗口未就绪");
  });
});

describe("paired mobile account usage", () => {
  const fixture = () => {
    const settings = {
      apiProviders: {
        current: "deepseek-1",
        configs: {
          "deepseek-1": {id:"deepseek-1", name:"DeepSeek", presetId:"deepseek", apiKey:"do-not-transfer"},
          "deepseek-2": {id:"deepseek-2", name:"Other", presetId:"deepseek", apiKey:"another-secret"},
        },
      },
    };
    const getOpenProject = vi.fn(() => ({}));
    const query = vi.fn(async (id: string) => ({
      ok: true as const, providerId:id, updatedAt:123,
      rows:[{id:"raw-id",scope:"private", label:"balance" as const,unit:"money" as const,value:"12.5",currency:"CNY"}],
    }));
    const router = new RemoteCommandRouter(
      { getOpenProject } as unknown as SessionCoordinator, {} as AgentService,
      {getSettings:()=>settings} as unknown as Store, {} as Electron.BrowserWindow, undefined, undefined, query,
    );
    return {router,query,settings,getOpenProject};
  };

  it("advertises only supported active providers and returns only display fields", async () => {
    const {router,query,getOpenProject} = fixture();
    await expect(router.handle("device", envelope("capability.models", {}))).resolves.toMatchObject({features:{accountUsage:true}});
    await expect(router.handle("device", envelope("account.usage", {providerId:"deepseek-1"}))).resolves.toEqual({
      ok:true,rows:[{label:"balance",unit:"money",value:"12.5",currency:"CNY"}],updatedAt:123,
    });
    expect(getOpenProject).toHaveBeenCalledWith("project-1");
    expect(query).toHaveBeenCalledExactlyOnceWith("deepseek-1");
  });

  it("rejects other provider IDs and discards a result after the current provider changes", async () => {
    const {router,query,settings} = fixture();
    await expect(router.handle("device", envelope("account.usage", {providerId:"deepseek-2"}))).resolves.toEqual({ok:false,reason:"changed"});
    expect(query).not.toHaveBeenCalled();
    const oldQuery = query.getMockImplementation()!;
    query.mockImplementationOnce(async (id: string) => {
      settings.apiProviders.current = "deepseek-2";
      return oldQuery(id);
    });
    await expect(router.handle("device", envelope("account.usage", {providerId:"deepseek-1"}))).resolves.toEqual({ok:false,reason:"changed"});
  });

  it("does not query after the requested project is unavailable", async () => {
    const {router,query,getOpenProject} = fixture();
    getOpenProject.mockImplementationOnce(() => { throw new Error("Project unavailable"); });
    await expect(router.handle("device", envelope("account.usage", {providerId:"deepseek-1"}))).rejects.toThrow("Project unavailable");
    expect(query).not.toHaveBeenCalled();
  });
});

describe("移动端提示词优化",()=>{
  const requestId="fb7daf09-6262-4aa5-9bd6-e712e900108e";
  const req={requestId,prompt:"整理这段需求",model:"text-model",thinkingLevel:"low"};
  function fixture() {
    const getOpenProject=vi.fn(()=>({path:"/tmp/project"}));
    const requireSession=vi.fn(async()=>({}));
    const optimizePrompt=vi.fn((_prompt:string,_model:string,_thinking:string,_signal:AbortSignal)=>Promise.resolve("整理后的提示词"));
    const router=new RemoteCommandRouter({getOpenProject,requireSession} as unknown as SessionCoordinator,
      {optimizePrompt} as unknown as AgentService,{} as Store,{} as Electron.BrowserWindow);
    return {router,getOpenProject,requireSession,optimizePrompt};
  }
  it("复用桌面优化器，不发送聊天，不接受跨项目会话",async()=>{
    const f=fixture();
    await expect(f.router.handle("device-1",envelope("prompt.optimize",req))).resolves.toEqual({text:"整理后的提示词"});
    expect(f.requireSession).toHaveBeenCalledWith("project-1","session-1");
    expect(f.optimizePrompt).toHaveBeenCalledWith(req.prompt,req.model,"low",expect.any(AbortSignal));
    f.requireSession.mockRejectedValueOnce(new Error("session not in project"));
    await expect(f.router.handle("device-1",envelope("prompt.optimize",req))).rejects.toThrow();
    expect(f.optimizePrompt).toHaveBeenCalledOnce();
  });
  it("仅允许相同设备连接和会话取消",async()=>{
    const f=fixture();
    let signal:AbortSignal|undefined;
    f.optimizePrompt.mockImplementation(async(_p,_m,_t,s)=>{signal=s;return new Promise(()=>{});});
    const running=f.router.handle("device-1",envelope("prompt.optimize",req)).catch(error=>error);
    await Promise.resolve();
    const cancel=envelope("prompt.optimize.cancel",{requestId});
    await f.router.handle("other-device",cancel);
    await f.router.handle("device-1",{...cancel,sessionId:"other-session"});
    await f.router.handle("device-1",{...cancel,connectionId:"other-connection"});
    expect(signal?.aborted).toBe(false);
    await f.router.handle("device-1",cancel);
    expect(signal?.aborted).toBe(true);
    expect(await running).toMatchObject({message:"提示词优化已停止"});
  });
});

it("uses the host model when resuming even for an older phone, but preserves new-chat selection",async()=>{
  const sendMessage=vi.fn(async(..._args:unknown[])=>({sessionId:"session-1",chatId:"chat-1"}));
  const router=new RemoteCommandRouter({
    getOpenProject:()=>({path:"/tmp/project"}),requireSession:async()=>({}),
  } as unknown as SessionCoordinator,{sendMessage} as unknown as AgentService,{} as Store,{} as Electron.BrowserWindow);
  const input=envelope("session.send",{text:"hello",model:"shared"});
  await router.handle("device-1",input);
  await router.handle("device-1",{...input,sessionId:undefined});
  expect(sendMessage.mock.calls.map(call=>[call[2],call[5]])).toEqual([["session-1",undefined],[null,"shared"]]);
});

it("scopes remote cards to the original session and submits only the host button's current fields", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"em-remote-cards-"));
  const {projectPlugins,closeProjectPlugins}=await import("./project-plugins/host");
  const project={id:"project-1",path:root}, session="session-1";
  const store={getProjects:()=>[project],getDataDir:()=>path.join(root,"profile")} as unknown as Store;
  const sendMessage=vi.fn(async(..._args:unknown[])=>({sessionId:session,chatId:"chat"}));
  const steer=vi.fn(async()=>{});
  let running=false;
  const router=new RemoteCommandRouter({
    getOpenProject:()=>project,requireSession:async()=>({project}),
  } as unknown as SessionCoordinator,{sendMessage,steer,isSessionRunning:()=>running} as unknown as AgentService,store,{} as Electron.BrowserWindow);
  const events=vi.fn(),off=appEventBus.subscribe(events);
  try{
    const host=projectPlugins(store,root);
    await host.packages.ready;
    const {uiId,revision}=host.cards.render(session,{fallback:"选项",root:{type:"column",children:[
      {type:"checklist",id:"rows",items:[{id:"a",label:"文件 A"}]},
      {type:"input",id:"private"},
      {type:"button",title:"交给 Mint",action:"submit",fields:["rows"]},
    ]}});
    const call=(action:string,params={},sid=session)=>router.handle("phone",envelope("session.card",{action,uiId,revision,...params},sid));
    await expect(call("card")).resolves.toMatchObject({version:0,revision});
    await expect(call("card",{},"other")).rejects.toThrow();
    await expect(call("install")).rejects.toThrow();
    await expect(call("select",{version:0,values:{rows:["fake"]}})).rejects.toThrow();
    await expect(call("select",{version:0,values:{rows:["a"],private:"not sent"}})).resolves.toMatchObject({version:1});
    expect(events).toHaveBeenCalledWith(expect.objectContaining({channel:"session:card-changed",data:{sessionId:session,uiId}}));
    await expect(call("submit",{version:0,path:[2]})).rejects.toThrow();
    await expect(call("submit",{version:1,path:[0]})).rejects.toThrow();
    await expect(call("submit",{version:1,path:[2],text:"forged"})).rejects.toThrow();
    await expect(call("act",{version:1,button:"not-installed"})).rejects.toThrow(/完全访问/);
    expect(sendMessage).not.toHaveBeenCalled();
    await expect(call("submit",{version:1,path:[2]})).resolves.toEqual({submitted:true});
    expect(sendMessage.mock.calls[0]![1]).toBe("交给 Mint\n"+JSON.stringify({uiId,revision,selection:{rows:["a"]}}));
    expect(sendMessage.mock.calls[0]![2]).toBe(session);
    running=true;
    await call("submit",{version:1,path:[2]});
    expect(steer).toHaveBeenCalledOnce();
    await expect(call("pin",{title:"复核"})).resolves.toMatchObject({pinned:true});
    await expect(router.handle("phone",envelope("session.card",{action:"card",uiId,revision}),AbortSignal.abort())).rejects.toThrow();
  }finally{off();await closeProjectPlugins();fs.rmSync(root,{recursive:true,force:true});}
});

it("only returns paired computer schedule summaries, without prompts, session paths or model configuration", async()=>{
  const {scheduleSummary}=await import("../../shared/scheduled-tasks");
  const input={id:"test",revision:2,title:"库存核对",instructions:"private instruction",kind:"agent" as const,
    state:"active" as const,schedule:{repeat:"daily" as const,time:"09:00",timeZone:"Asia/Shanghai"},
    nextAt:1234,projectId:"project",model:{id:"model",provider:"provider"}};
  const router=new RemoteCommandRouter({} as SessionCoordinator,{} as AgentService,{getSettings:()=>({})} as unknown as Store,
    {} as Electron.BrowserWindow,undefined,undefined,undefined,()=>[scheduleSummary(input)]);
  await expect(router.handle("device-1",envelope("capability.models",{})))
    .resolves.toMatchObject({ features: { scheduleList: true } });
  const rows=await router.handle("device-1",envelope("schedule.list",{}));
  expect(rows).toEqual([{id:input.id,revision:2,title:input.title,kind:"agent",state:"active",schedule:input.schedule,nextAt:1234}]);
  await expect(createRouter().router.handle("device-1",envelope("schedule.list",{}))).rejects.toThrow("不支持");
});
