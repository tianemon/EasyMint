vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";


import { saveProjectDesign } from "../project-design";
import { runSubagents } from "./executor";
import { createDelegation, resetRegistry } from "./registry";
import type { Store } from "../store";

const mocks = vi.hoisted(() => ({ create: vi.fn(), dispose: vi.fn(async () => {}), sessionDir: "/fixture/sessions" }));
vi.mock("../pi-session", () => ({ createPiSession: mocks.create, disposePiSession: mocks.dispose, getPiSessionDir: () => mocks.sessionDir }));
vi.mock("../pi-init", () => ({ getActiveModel: async () => ({ id: "fixture", provider: "fixture", reasoning: false }), getModelRuntime: async () => ({ getModel: () => null }) }));
vi.mock("../enhanced-edit", () => ({ createEnhancedEditTool: async () => ({ name: "edit" }) }));
vi.mock("../ipc-broadcast", () => ({ broadcast: vi.fn() }));
afterEach(() => { mocks.sessionDir = "/fixture/sessions"; vi.unstubAllEnvs(); resetRegistry(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe("subagent lifecycle integration", () => {
  it("uses the parent journal's sibling directory for a new parent and retains a legacy child's directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-child-layout-"));
    try {
      mocks.sessionDir = path.join(root, "sessions");
      const session = { sessionId: "child", subscribe: () => () => {}, abort: async () => {}, prompt: async () => {} };
      const legacy = path.join(mocks.sessionDir, "older", "subagents");
      fs.mkdirSync(legacy, { recursive: true });
      for (const [id, expected] of [["newer", path.join(mocks.sessionDir, "time_newer", "subagents")], ["older", legacy]]) {
        mocks.create.mockResolvedValueOnce(session);
        const record = createDelegation(id, [{ task: "确认目录归属", readOnly: true }]);
        await runSubagents(record, { cwd: root, agentDir: root, store: {} as Store,
          parentSessionFile: path.join(mocks.sessionDir, "time_" + id + ".jsonl") });
        expect(mocks.create.mock.lastCall?.[0].sessionDir).toBe(expected);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it("keeps task inputs separate from role prompts in regular and structured children", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-child-visual-"));
    try {
      saveProjectDesign(root, { styleId: "glass" }, "technical", path.resolve("resources"));
      const task = "UNIQUE_CHILD_TASK_CONTEXT_20261029";
      vi.stubEnv("EASYMINT_HOME", root);
      fs.writeFileSync(path.join(root,"system-prompts-v2.json"),JSON.stringify({version:2,main:{},modes:[],templates:[{id:"role",name:"Role",description:"fixture",agentType:"builder",prompt:"ROLE_INSTRUCTIONS"}]}));
      for (const agent of [undefined, "builder"]) for (const outputSchema of [undefined, {}]) {
        const session = { sessionId: "child", model: { id: "fixture" }, subscribe: () => () => {}, abort: vi.fn(async () => {}), prompt: vi.fn(async (_task: string, _options?: unknown) => {}) };
        mocks.create.mockResolvedValueOnce(session);
        const record = createDelegation("parent", [{ task, agent, outputSchema, readOnly: true }]);
        await runSubagents(record, { cwd: root, agentDir: root, store: {} as Store });
        expect(mocks.create.mock.lastCall?.[0].cwd).toBe(root);

        expect(mocks.create.mock.lastCall?.[0].systemPrompt).not.toContain(task);
        expect(mocks.create.mock.lastCall?.[0].deliveryMode).toBe("task");
        if (agent) expect(mocks.create.mock.lastCall?.[0].systemPrompt).toContain("Builder");
        expect(mocks.create.mock.lastCall?.[0].systemPrompt).not.toContain("ROLE_INSTRUCTIONS");
        expect(session.prompt).toHaveBeenCalledTimes(1);
        expect(session.prompt.mock.calls[0]?.[0]).toBe(task);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it("reports the retired Designer ID before opening a child session", async () => {
    const record = createDelegation("parent", [{ agent: "mint-designer", task: "design the project", readOnly: true }]);
    await runSubagents(record, { cwd: "/fixture", agentDir: "/fixture/agent", store: {} as Store });
    expect(mocks.create).not.toHaveBeenCalled();
    expect((await record.completion).results[0]).toMatchObject({
      exitCode: 1,
      error: "指定角色不在本入口的内置目录中。",
    });
  });

  it("never prompts a child cancelled during session preparation", async () => {
    let prepared!: (session: object) => void;
    mocks.create.mockImplementationOnce(() => new Promise(resolve => { prepared = resolve; }));
    const record = createDelegation("parent", [{ task: "fixture", readOnly: true }]);
    const prompt = vi.fn(async () => {});
    const session = { sessionId: "child", model: { id: "fixture" }, subscribe: () => () => {}, abort: vi.fn(async () => {}), prompt };
    const work = runSubagents(record, { cwd: "/fixture", agentDir: "/fixture/agent", store: {} as Store });
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    record.taskAbortControllers[0]!.abort();
    prepared(session); await work;
    expect(prompt).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
    expect((await record.completion).results[0]?.aborted).toBe(true);
  });
  it("propagates a sibling preparation failure and waits for disposal before finishing the batch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: () => void, releasePrompt!: () => void, releaseCleanup!: () => void;
    const first = new Promise((_, reject) => { fail = () => reject(new Error("preparation failed")); });
    const cleanup = new Promise<void>(resolve => { releaseCleanup = resolve; });
    const session = { sessionId: "child", model: { id: "fixture" }, subscribe: () => () => {},
      prompt: vi.fn(() => new Promise<void>(resolve => { releasePrompt = resolve; })),
      abort: vi.fn(async () => { releasePrompt(); }),
    };
    mocks.create.mockImplementationOnce(() => first).mockResolvedValueOnce(session);
    mocks.dispose.mockImplementationOnce(async () => { await cleanup; });
    const record = createDelegation("parent", [{ task: "first", outputSchema: {}, readOnly: true }, { task: "second", outputSchema: {}, readOnly: true }]);
    let settled = false;
    const work = runSubagents(record, { cwd: "/fixture", agentDir: "/fixture/agent", store: {} as Store }).finally(() => { settled = true; });
    await vi.waitFor(() => expect(session.prompt).toHaveBeenCalledTimes(1));
    fail();
    await vi.waitFor(() => expect(session.abort).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false); expect(record.status).toBe("running");
    releaseCleanup(); await work;
    expect(record.status).toBe("failed");
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});

it("reports a queued user stop as aborted and keeps an unrelated subtask's completion", async () => {
  const {abortTask}=await import("./registry");
  const record=createDelegation("parent",[{task:"first",readOnly:true},{task:"cancel me",readOnly:true}]);
  let release!:()=>void;
  const prompt=vi.fn(()=>new Promise<void>(r=>{release=r;}));
  mocks.create.mockResolvedValueOnce({sessionId:"one",subscribe:()=>()=>{},abort:async()=>{},prompt});
  const onProgress=vi.fn();
  const work=runSubagents(record,{cwd:"/fixture",agentDir:"/fixture",store:{} as Store,concurrency:1,onProgress});
  await vi.waitFor(()=>expect(prompt).toHaveBeenCalledOnce());
  abortTask(record.delegationId,1);release();await work;
  expect(record.result?.results[1]).toMatchObject({aborted:true});
  expect(onProgress.mock.calls.filter(([ev])=>ev.index===1).at(-1)?.[0].status).toBe("aborted");
  expect(mocks.create).toHaveBeenCalledOnce();
});

it("pins the execution permission ceiling while allowing later tightening", async () => {
  let live="full";
  const prompt=vi.fn(async()=>{});
  mocks.create.mockResolvedValueOnce({sessionId:"bounded",subscribe:()=>()=>{},abort:async()=>{},prompt});
  const policy=vi.fn(()=>async()=>({behavior:"allow" as const}));
  const record=createDelegation("parent",[{task:"verify"}]);
  await runSubagents(record,{cwd:"/fixture",agentDir:"/fixture",store:{} as Store,parentPermissionMode:"standard",getPermissionMode:()=>live,createWorkerPermission:policy});
  const options=mocks.create.mock.lastCall?.[0];
  expect(options.getPermissionMode()).toBe("standard");
  options.workerRole.createPermission("bounded");
  expect(policy.mock.lastCall).toEqual(["bounded",expect.any(Function),"/fixture"]);
  live="readonly";expect(options.getPermissionMode()).toBe("readonly");
});

it("stopping one active task notifies once and cannot overwrite its next run", async () => {
  const { createTaskTool } = await import("./tool");
  const { abortTask } = await import("./registry");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "em-role-notice-"));
  vi.stubEnv("EASYMINT_HOME", cwd);
  try {
    const taskFile = path.join(cwd, "task.json");
    const setBuilding = () => fs.writeFileSync(taskFile, JSON.stringify({ tasks: [{ id: "T1", status: "building" }] }));
    const taskStatus = () => JSON.parse(fs.readFileSync(taskFile, "utf8")).tasks[0].status;
    setBuilding();
    let release!: () => void;
    let onEvent!: (event: unknown) => void;
    const prompt = vi.fn(() => new Promise<void>(resolve => {
      release = resolve;
      onEvent({ type: "tool_execution_start", toolName: "read" });
    }));
    mocks.create.mockResolvedValueOnce({
      sessionId: "child", prompt, abort: async () => release(),
      subscribe: (listener: typeof onEvent) => { onEvent = listener; return () => {}; },
    });
    const onTaskAborted = vi.fn(), onComplete = vi.fn();
    const tool = await createTaskTool({ cwd, agentDir: cwd, store: {} as Store, parentSessionId: "parent", onTaskAborted, onComplete });
    const ack = await tool.execute("fixture", { agent: "default-evaluator", description: "核对", taskId: "T1", readOnly: true }, undefined, undefined, {} as never);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    abortTask((ack.details as {delegationId:string}).delegationId, 0);
    await vi.waitFor(() => expect(onTaskAborted).toHaveBeenCalledWith("parent", expect.stringContaining("中止"), true));
    expect(taskStatus()).toBe("failed");
    setBuilding();
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(taskStatus()).toBe("building");
    expect(onTaskAborted).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

it("merges a late shell failure into one final state and retains the worker's structured evidence", async () => {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"em-shell-evidence-"));
  try {
    let listener:(event:unknown)=>void;
    mocks.create.mockImplementationOnce(async options=>({sessionId:"local-shell",subscribe:(cb:typeof listener)=>{listener=cb;return ()=>{};},abort:async()=>{},
      prompt:async()=>{
        const yieldTool=options.extraTools.find((tool:{name:string})=>tool.name==="yield");
        await yieldTool.execute("y",{data:{observed:"fixture evidence"}});
        listener({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"evidence returned"}]}});
        options.onShellExit({id:"fixture",exitCode:7,stopped:false});
      }}));
    const record=createDelegation("parent",[{task:"inspect",outputSchema:{observed:"string"}}]);
    const states:string[]=[];
    await runSubagents(record,{cwd,agentDir:cwd,store:{} as Store,onProgress:update=>states.push(update.status)});
    expect(states.filter(state=>["completed","failed","aborted"].includes(state))).toEqual(["failed"]);
    expect(record.result?.results[0]).toMatchObject({exitCode:1,error:expect.stringContaining("7"),structuredOutput:{status:"valid",data:{observed:"fixture evidence"}}});
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
});

it("discards throttled progress when a worker prompt throws", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "em-prompt-error-"));
  try {
    let onEvent!: (event: unknown) => void;
    mocks.create.mockResolvedValueOnce({
      sessionId: "throwing", abort: async () => {},
      subscribe: (listener: typeof onEvent) => { onEvent = listener; return () => {}; },
      prompt: async () => {
        onEvent({ type: "tool_execution_start", toolName: "read" });
        throw new Error("fixture failure");
      },
    });
    const record = createDelegation("parent", [{ task: "inspect", readOnly: true }]);
    const states: string[] = [];
    await runSubagents(record, { cwd, agentDir: cwd, store: {} as Store, onProgress: update => states.push(update.status) });
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(states).toEqual(["running", "failed"]);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});
