import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { PiSessionOptions } from "./pi-session";
import { prepareWorkScope } from "./agent-templates";
import { parentSubagents } from "./subagent-history";
import { abortDelegations, activeFollowUps, createDelegation, getOwnedSessionIds, resetRegistry } from "./task/registry";
import { projectSubagentDirectories } from "./session-log-paths";
import type { Store } from "./store";

const host = vi.hoisted(() => ({ root: "", mode: "full", create: vi.fn(), dispose: vi.fn(), broadcast: vi.fn(),
  model: vi.fn((): { id: string; provider: string } | undefined => ({ id: "model-1", provider: "provider-1" })) }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
vi.mock("./pi-session-dir", async () => ({ getPiSessionDir: () => host.root,
  ensureSessionManagerClass: async () => (await import("@earendil-works/pi-coding-agent")).SessionManager }));
vi.mock("./pi-session", () => ({ createPiSession: host.create, disposePiSession: host.dispose }));
vi.mock("./session-cache", () => ({ readCache: () => ({ permissionMode: host.mode }) }));
vi.mock("./pi-init", () => ({ getModelRuntime: async () => ({ getModel: host.model }) }));
vi.mock("./ipc-broadcast", () => ({ broadcast: host.broadcast }));

const store = {} as Store;
let cwd: string, parent: SessionManager, child: SessionManager, id: string, dir: string, legacy: string;
const user = (content: string) => ({ role: "user" as const, content, timestamp: Date.now() });
const scoped = () => parentSubagents(cwd, parent.getSessionId(), () => {});
function worker(folder: string, mode = "readonly") {
  const manager = SessionManager.create(cwd, folder);
  manager.appendModelChange("provider-1", "model-1");
  const role = prepareWorkScope("project-work");
  manager.appendCustomEntry("em-execution-role", { ...role, parentId: parent.getSessionId(), mode, title: "核查结果", delegationId: "original", index: 0 });
  manager.appendMessage(user("检查这份文件"));
  return manager;
}

beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "em-child-history-")));
  vi.stubEnv("EASYMINT_HOME", cwd);
  host.root = path.join(cwd, "sessions");
  host.mode = "full";
  parent = SessionManager.create(cwd, host.root);
  parent.appendMessage(user("请委派检查"));
  [dir, legacy] = projectSubagentDirectories(host.root, parent.getSessionId(), parent.getSessionFile());
  child = worker(dir);
  id = child.getSessionId();
});
afterEach(() => {
  resetRegistry();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  fs.rmSync(cwd, { recursive: true, force: true });
});

it("discovers only actual child requests, including legacy logs, without creating empty records", async () => {
  const old = SessionManager.create(cwd, legacy);
  old.appendMessage(user("旧任务"));
  parent.appendCustomMessageEntry("system_message", "完成", true, { kind: "delegation", subagents: [
    { sessionFile: `${parent.getSessionId()}/subagents/${path.basename(old.getSessionFile()!)}`, title: "旧标题", delegationId: "legacy", index: 1 },
    { sessionFile: "../../other.jsonl", title: "伪造", delegationId: "fake", index: 0 },
  ] });
  fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
  fs.writeFileSync(path.join(dir, "broken.jsonl"), "broken");
  const other = SessionManager.create(os.tmpdir(), dir);
  other.appendMessage(user("foreign"));
  const unrelated = SessionManager.create(cwd, dir);
  unrelated.appendCustomEntry("em-execution-role", { parentId: "another" });
  unrelated.appendMessage(user("another"));
  const records = await (await scoped()).list();
  expect(records).toHaveLength(2);
  expect(records).toContainEqual(expect.objectContaining({ id, title: "核查结果", running: false, delegationId: "original", index: 0 }));
  expect(records).toContainEqual(expect.objectContaining({ id: old.getSessionId(), title: "旧标题", delegationId: "legacy", index: 1 }));
  expect(JSON.stringify(records)).not.toContain(cwd);
  expect(fs.statSync(path.join(dir, "empty.jsonl")).size).toBe(0);
});

it("rejects path input, cross-parent and cross-project access and linked logs", async () => {
  const other = SessionManager.create(cwd, host.root);
  other.appendMessage(user("other"));
  await expect(parentSubagents(cwd, "../escape", () => {})).rejects.toThrow();
  await expect(parentSubagents(os.tmpdir(), parent.getSessionId(), () => {})).rejects.toThrow();
  await expect((await parentSubagents(cwd, other.getSessionId(), () => {})).history(id)).rejects.toThrow();
  const api = await scoped();
  await expect(api.followUp(child.getSessionFile()!, "继续", store)).rejects.toThrow();
  const file = child.getSessionFile()!;
  const outside = path.join(cwd, "outside.jsonl");
  fs.renameSync(file, outside);
  fs.linkSync(outside, file);
  expect(await (await scoped()).list()).toEqual([]);
  if (process.platform !== "win32") {
    fs.unlinkSync(file);
    fs.symlinkSync(outside, file);
    expect(await (await scoped()).list()).toEqual([]);
  }
  await expect(api.history(id)).rejects.toThrow();
  expect(host.create).not.toHaveBeenCalled();
});

it("resumes the same Pi branch twice without changing the original parent or dispatching task events", async () => {
  const before = fs.readFileSync(parent.getSessionFile()!);
  host.create.mockImplementation(async (options: PiSessionOptions) => {
    const manager = options.workerRole!.manager!;
    expect(manager.getSessionId()).toBe(id);
    expect(options.getPermissionMode?.()).toBe("readonly");
    expect(options.workerRole?.role.readOnly).toBe(true);
    let emit: (event: unknown) => void;
    return { sessionManager: manager, sessionId: id, sessionFile: manager.getSessionFile(),
      subscribe(fn: typeof emit) { emit = fn; return () => {}; },
      async prompt(text: string) {
        const request = user(text);
        manager.appendMessage(request);
        emit({ type: "message_start", message: request });
        const reply = { role: "assistant", content: [{ type: "text", text: "已核对" }], stopReason: "stop", model: "model-1", provider: "provider-1", timestamp: Date.now() };
        manager.appendMessage(reply as never);
        emit({ type: "message_end", message: reply });
      } };
  });
  const stream = vi.fn();
  for (const text of ["可以再看一遍吗？", "改成只看上一条吧"]) await (await scoped()).followUp(id, text, store, undefined, stream);
  expect(stream).toHaveBeenCalledWith(expect.objectContaining({type:"user_message",text:"改成只看上一条吧"}));
  expect(stream).toHaveBeenCalledWith(expect.objectContaining({type:"message",partial:false}));
  const history = await (await scoped()).history(id);
  expect(history.map(m => m.type)).toEqual(["user", "user", "assistant", "user", "assistant"]);
  expect(history[3].message).toMatchObject({ content: "改成只看上一条吧" });
  expect(host.model).toHaveBeenCalledWith("provider-1", "model-1");
  expect(host.dispose).toHaveBeenCalledTimes(2);
  expect(host.broadcast).not.toHaveBeenCalled();
  expect(fs.readFileSync(parent.getSessionFile()!)).toEqual(before);
  expect(activeFollowUps.size).toBe(0);
});

it("keeps retired child records read-only without changing their bytes", async () => {
  const legacyChild = SessionManager.create(cwd, dir);
  legacyChild.appendCustomEntry("em-execution-role", {
    parentId: parent.getSessionId(), mode: "readonly",
    template: { id: "default-builder", revision: "fixture" },
    profile: "project-work", profileRevision: prepareWorkScope("project-work").profileRevision,
  });
  legacyChild.appendMessage(user("之前的任务"));
  const before = fs.readFileSync(legacyChild.getSessionFile()!);
  const api = await scoped();
  expect(await api.list()).toContainEqual(expect.objectContaining({id:legacyChild.getSessionId(),archived:true}));
  await expect(api.followUp(legacyChild.getSessionId(), "继续", store)).rejects.toThrow("不能继续执行");
  await expect(api.followUp(legacyChild.getSessionId(), "插话", store, undefined, undefined, [], "steer")).rejects.toThrow("不能继续执行");
  expect(host.create).not.toHaveBeenCalled();
  expect(fs.readFileSync(legacyChild.getSessionFile()!)).toEqual(before);
});

it("cannot start or cancel an active original delegation via the independent API", async () => {
  const record = createDelegation(parent.getSessionId(), [{ task: "original" }]);
  record.childSessionFiles[0] = child.getSessionFile()!;
  record.childSessionIds[0] = id;
  const api = await scoped();
  expect((await api.list())[0].running).toBe(true);
  await expect(api.followUp(id, "继续", store)).rejects.toThrow("执行中");
  expect(record.taskAbortControllers[0].signal.aborted).toBe(false);
});

it.each(["stop", "revoke"])("serializes writers, respects tightened parent mode and releases after %s", async stop => {
  const target = worker(legacy, "full").getSessionId();
  host.mode = "readonly";
  let finish!: () => void;
  const abort = vi.fn(async () => finish());
  host.create.mockImplementation(async (opts: PiSessionOptions) => {
    expect(opts.getPermissionMode?.()).toBe("readonly");
    return { sessionManager: opts.workerRole!.manager, sessionId: target, subscribe: () => () => {}, abort,
      prompt: () => new Promise<void>(resolve => { finish = resolve; }) };
  });
  const controller = new AbortController();
  const running = (await scoped()).followUp(target, "继续", store, controller);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const api = await scoped();
  expect((await api.list()).find(r => r.id === target)?.running).toBe(true);
  expect(getOwnedSessionIds(parent.getSessionId()).has(target)).toBe(true);
  await expect(api.followUp(target, "再继续", store)).rejects.toThrow("执行中");
  if (stop === "stop") controller.abort();
  else abortDelegations(parent.getSessionId(), "revoke");
  await running;
  expect(abort).toHaveBeenCalledOnce();
  expect(host.dispose).toHaveBeenCalledOnce();
  expect(activeFollowUps.size).toBe(0);
});


it("does not silently switch providers, create a new journal, or retry a changed project", async () => {
  const before = fs.readFileSync(child.getSessionFile()!);
  host.model.mockReturnValueOnce(undefined);
  await expect((await scoped()).followUp(id, "继续", store)).rejects.toThrow("原模型不可用");
  expect(activeFollowUps.size).toBe(0);
  let current = true;
  const api = await parentSubagents(cwd, parent.getSessionId(), () => { if (!current) throw new Error("项目已变化"); });
  current = false;
  await expect(api.followUp(id, "接着做", store)).rejects.toThrow("项目已变化");
  expect(host.create).not.toHaveBeenCalled();
  expect(fs.readFileSync(child.getSessionFile()!)).toEqual(before);
  expect(fs.readdirSync(dir)).toHaveLength(1);
});

it.each(["delegated", "resumed"])("uses one real Pi %s child for live steering and native follow-up", async origin => {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { fauxAssistantMessage, fauxProvider, fauxToolCall } = await import("@earendil-works/pi-ai/providers/faux");
  const { runSingleSubagent } = await import("./task/executor");
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(cwd, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "provider-1", tokensPerSecond: 0, models: [{ id: "model-1", input: ["text", "image"] }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const model = runtime.getModel("provider-1", "model-1")!;
  host.model.mockReturnValueOnce(model);
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager: settings, noExtensions: true });
  await loader.reload();
  let entered = false, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const manager = origin === "delegated" ? SessionManager.create(cwd, dir) : child;
  const target = manager.getSessionId();
  const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime: runtime, model,
    resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "builtin",
    customTools: [{ name: "wait", label: "Wait", description: "Fixture", parameters: { type: "object", properties: {} },
      execute: async () => { entered = true; await gate; return { content: [{type:"text",text:"ok"}],details:undefined }; } }] });
  host.create.mockResolvedValueOnce(session);
  const stream = vi.fn();
  const before = fs.readFileSync(parent.getSessionFile()!);
  const inputs: string[] = [];
  faux.setResponses([fauxAssistantMessage(fauxToolCall("wait", {}, {id:"wait"}), {stopReason:"toolUse"}),
    ...[1, 2].map(() => (context: import("@earendil-works/pi-ai").Context) => {
      inputs.push(JSON.stringify(context.messages.filter(m=>m.role==="user").at(-1)?.content));
      return fauxAssistantMessage("done");
    })]);
  const api = await scoped();
  const start = async () => {
    if (origin === "resumed") return api.followUp(target, "开始", store, undefined, stream);
    const record = createDelegation(parent.getSessionId(), [{task:"开始"}]);
    return runSingleSubagent({ cwd, agentDir:cwd, sessionDir:dir, task:"开始", store, index:0, readOnly:true,
      delegationId:record.delegationId, childSessionFiles:record.childSessionFiles, childSessionIds:record.childSessionIds,
      parentProvider:"provider-1",parentModel:"model-1" });
  };
  const running = start();
  try {
    await vi.waitFor(()=>expect(entered).toBe(true));
    const busy = await scoped();
    const send = (text:string, mode:"steer"|"followUp", files:import("../../shared/subagent-history").SubagentUpload[]=[]) =>
      busy.followUp(target,text,store,undefined,stream,files,mode);
    await send("最后总结", "followUp", [{name:"资料.md", data:new TextEncoder().encode("文件正文")}]);
    await send("先看这里", "steer", [{name:"shot.png",data:new Uint8Array(fs.readFileSync("assets/icon.png"))}]);
    expect(inputs).toEqual([]);
    expect((await busy.list()).find(entry=>entry.id===target)?.followUps).toEqual([
      {id:"0",text:"最后总结",filenames:["资料.md"],nativeFollowUp:true}]);
    release();
    await running;
    expect(inputs).toHaveLength(2);
    expect((await busy.list()).find(entry=>entry.id===target)?.followUps).toBeUndefined();
    expect(inputs[0]).toContain("先看这里");
    expect(inputs[0]).toContain('"type":"image"');
    expect(inputs[1]).toContain("最后总结");
    expect(inputs[1]).toContain("文件正文");
    expect(stream.mock.calls.map(([ev])=>ev).filter(ev=>ev.type==="user_message").slice(-2)).toMatchObject([
      {text:"先看这里", images:[{type:"image"}]}, {text:"最后总结", details:{subagentDocuments:["资料.md"]}}]);
    await expect(send("late", "steer")).rejects.toThrow("已结束");
    expect(host.create).toHaveBeenCalledOnce();
    expect(fs.readFileSync(parent.getSessionFile()!)).toEqual(before);
  } finally { release(); await running; session.dispose(); }
}, 15_000);

it("bounds the transcript read branch to the exact authorized parent and child", async () => {
  const api=await scoped();
  const branch=await api.historyBranch(id);
  expect(branch.some(e=>e.type==="message"&&e.message.role==="user"&&e.message.content==="检查这份文件")).toBe(true);
  await expect(api.historyBranch(parent.getSessionId())).rejects.toThrow("不属于");
  const other=SessionManager.create(cwd,host.root);
  other.appendMessage(user("不属于这个父会话"));
  await expect((await parentSubagents(cwd,other.getSessionId(),()=>{})).historyBranch(id)).rejects.toThrow("不属于");
});

it("routes an authorized project transcript query through the existing child ownership lookup", async () => {
  const {readProjectSession}=await import("./project-session-read");
  host.root=path.join(cwd,"agent","sessions","--"+cwd.replace(/^[/\\]/u,"").replace(/[/\\:]/gu,"-")+"--");
  parent=SessionManager.create(cwd,host.root);
  parent.appendMessage(user("房间内的原始父会话"));
  [dir]=projectSubagentDirectories(host.root,parent.getSessionId(),parent.getSessionFile());
  child=worker(dir);
  child.appendMessage({role:"assistant",content:[{type:"text",text:'结束\n{"结果":true}'}],stopReason:"stop",timestamp:Date.now()} as never);
  const project={list:()=>[{id:"project",path:cwd,name:"项目",exists:true}]} as never;
  const query={action:"read_turns",project:"project",sessionId:parent.getSessionId()};
  expect(await readProjectSession(project,{...query,listSubagents:true},undefined,cwd,undefined,undefined,true)).toMatchObject({plainText:expect.stringContaining(child.getSessionId())});
  expect(await readProjectSession(project,{...query,subagentId:child.getSessionId()},undefined,cwd,undefined,undefined,true)).toMatchObject({plainText:expect.stringContaining('结束\n{"结果":true}')});
  await expect(readProjectSession(project,{...query,subagentId:"../foreign"},undefined,cwd,undefined,undefined,true)).rejects.toThrow("不属于");
});
