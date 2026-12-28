import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { appEventBus } from "./app-event-bus";
import { backgroundShellRegistry } from "./background-shell/registry";
import { MintBotHandoff } from "./mintbot-handoff";
import { prepareWorkScope } from "./agent-templates";
import { ResearchInbox } from "./mintbot-inbox";
import { bindRegisteredWorkProject, openProjectWorker, planProjectVerification, workMode } from "./mintbot-project-work";
import { createPiSession } from "./pi-session";
import type { AgentSession } from "./pi-sdk";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";

vi.mock("./pi-session", () => ({ createPiSession: vi.fn() }));
vi.mock("./pi-init", () => ({ getActiveModel: () => ({ reasoning: false }), getModelRuntime: async () => ({getAvailable:async (provider:string) => [{provider,id:"from-developer",reasoning:true}]}) }));
const modes = vi.hoisted(() => new Map<string, string>());
vi.mock("./session-cache", () => ({ readCache: (id: string) => modes.has(id) ? { permissionMode: modes.get(id) } : null }));
vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));

let dir: string, a: string, b: string;
const getSettings = vi.fn(() => ({chatPermissionMode: "standard"}));
const store = {getSettings, getProjects: () => []} as unknown as Store;
function catalog() {
  return [{id: "pid-a", name: "A", path: a, exists: true}, {id: "pid-b", name: "B", path: b, exists: true}];
}
const projects = { list: catalog, get: (id: string) => catalog().find(p => p.id === id) } as unknown as ProjectService;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "em-work-test-"));
  a = path.join(dir, "a"); b = path.join(dir, "b"); mkdirSync(a); mkdirSync(b);
  vi.stubEnv("EASYMINT_HOME", dir);
  vi.mocked(createPiSession).mockReset().mockResolvedValue({subscribe: vi.fn()} as unknown as AgentSession);
  getSettings.mockReturnValue({chatPermissionMode: "standard"});
  modes.clear();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, {recursive: true, force: true}); });

it("resolves the registered project; rejects unknown, ambiguous and unavailable targets", () => {
  const rows=projects.list(), duplicate=[...rows,{...rows[1],id:"duplicate"}];
  expect(bindRegisteredWorkProject(rows,"B").project.id).toBe("pid-b");
  expect(bindRegisteredWorkProject(duplicate,"pid-b").project.id).toBe("pid-b");
  expect(() => bindRegisteredWorkProject(duplicate,"B")).toThrow("唯一");
  expect(() => bindRegisteredWorkProject(rows,b)).toThrow("唯一");
  expect(() => bindRegisteredWorkProject(rows)).toThrow("唯一");
  expect(() => bindRegisteredWorkProject([{...rows[1],exists:false}],"pid-b")).toThrow("不可用");
});

async function worker(sessionId?: string, overrides: Partial<MintBotTaskRun> = {}) {
  const {cwd, directoryId, project} = bindRegisteredWorkProject(projects.list(), "B");
  const id = randomUUID();
  const task: MintBotTaskRun = { id, runId: id, agentId: id, kind: "work", revision: 1, projectId: project.id,
    title: "验证", instruction: "验证", state: "running", workspace: {cwd, directoryId, permissionSessionId: sessionId, permissionMode: workMode(store,sessionId)},
    ...overrides };
  const ledger = new MintBotHandoff(path.join(dir, "tasks.json"), () => {});
  ledger.record(task);
  const control = new AbortController();
  const channel = await openProjectWorker({ store, projects, task, ledger, workCwd: dir, file: path.join(dir, id + ".jsonl"),
    inbox: new ResearchInbox(ledger,id,undefined,true), tools: [], control });
  const options = vi.mocked(createPiSession).mock.calls.at(-1)![0];
  const use = (name: string, args: Record<string, unknown>) => options.canUseTool!(name, args, {toolUseID: randomUUID(), signal: control.signal});
  return {channel, control, task, ledger, use, options};
}

it("applies the source chat model to a worker targeting a different project", async () => {
  const {channel,options} = await worker(undefined,{workerSettings:{model:{provider:"source",id:"from-developer"},thinking:"high"}});
  try {
    expect(options.model).toMatchObject({provider:"source",id:"from-developer"});
    expect(options.thinkingLevel).toBe("high");
    expect(options.mintBotWorker?.manager.getCwd()).toBe(dir);
    expect(options.cwd).toBe(realpathSync(b));
  } finally { await channel.close(); }
});

it("uses the target permission policy and rejects a changed directory or a stale execution scope", async () => {
  const {channel, task, ledger, use} = await worker();
  try {
    expect(await use("write", {path: "inside.txt"})).toMatchObject({behavior: "allow"});
    // System temporary directories are writable in standard mode.
    const outsideProjectPath = path.join(path.parse(dir).root, "em-unrelated-workspace", task.id, "unrelated.txt");
    expect(await use("write", {path: outsideProjectPath})).toMatchObject({behavior: "deny", block: {rule: "standard.write_scope"}});
    ledger.append(task.id,1,"scope","只检查文档","scope",false,undefined,1);
    await expect(use("write", {path:"old-scope.txt"})).rejects.toThrow("最新要求");
    renameSync(b, b+"-original"); mkdirSync(b);
    await expect(use("read", {path:"readme"})).rejects.toThrow("目录已变化");
  } finally { await channel.close(); }
});

it("keeps an absent session cache at standard and revokes an active worker on a tighter session mode", async () => {
  getSettings.mockReturnValue({chatPermissionMode:"full"});
  expect(workMode(store,"missing")).toBe("standard");
  expect(workMode(store)).toBe("full");
  modes.set("b-session","full");
  const {channel, control, use} = await worker("b-session");
  try {
    const approved = await use("bash",{command:"echo receipt"});
    expect(approved.behavior).toBe("allow");
    modes.set("b-session","readonly");
    if (approved.behavior === "allow") expect(() => approved.assertExecutionCanStart!()).toThrow("收紧");
    expect(await use("write",{path:"blocked.txt"})).toMatchObject({behavior:"deny"});
    expect(await use("report_to_parent",{})).toMatchObject({behavior:"allow"});
    appEventBus.publish("agent:permission-mode-changed",{sessionId:"other",mode:"readonly"});
    expect(control.signal.aborted).toBe(false);
    appEventBus.publish("agent:permission-mode-changed",{sessionId:"b-session",mode:"readonly"});
    expect(control.signal.aborted).toBe(true);
  } finally { await channel.close(); }
});

it("applies a new global read-only setting to an active project worker without a selected session", async () => {
  const {channel, use} = await worker();
  try {
    const approved = await use("bash",{command:"echo receipt"});
    expect(approved.behavior).toBe("allow");
    getSettings.mockReturnValue({chatPermissionMode:"readonly"});
    if (approved.behavior === "allow") expect(() => approved.assertExecutionCanStart!()).toThrow("收紧");
    expect(await use("write",{path:"blocked.txt"})).toMatchObject({behavior:"deny"});
    expect(await use("report_to_parent",{})).toMatchObject({behavior:"allow"});
    getSettings.mockReturnValue({chatPermissionMode:"full"});
    expect(channel.mode()).toBe("standard");
  } finally {await channel.close();}
});

it("binds distinct supplied commands without requiring conventional script names", () => {
  expect(planProjectVerification([
    { label: "导出冒烟检查", command: "node scripts/smoke-export.js" },
    { label: "负例", command: "node scripts/invalid-input.js", expectedExitCode: 4 },
  ])).toMatchObject([{ id: "verification-1" }, { id: "verification-2", expectedExitCode: 4 }]);
  expect(() => planProjectVerification([
    { label: "第一项", command: "node smoke.js" }, { label: "第二项", command: "node smoke.js" },
  ])).toThrow("不同命令");
});

function observeWorker() {
  let listener!: (event: unknown) => void;
  vi.mocked(createPiSession).mockResolvedValueOnce({
    subscribe: (callback: (event: unknown) => void) => { listener = callback; return () => {}; },
  } as unknown as AgentSession);
  return (event: unknown) => listener(event);
}

it.each([
  { file: "smoke-export.js", instruction: "运行验证", requiresCommand: true },
  { file: "process-input.js", instruction: "运行本地处理脚本", requiresCommand: false },
])("does not use a real failure of $file as proof of a successful task", async ({file,instruction,requiresCommand}) => {
  const emit = observeWorker();
  const {channel, task, ledger} = await worker(undefined, { requiresCommand, instruction });
  try {
    writeFileSync(path.join(b, file), "console.error('REAL_CHECK_FAILED password: string'); process.exit(3);\n");
    emit({ type: "tool_execution_start", toolName: "bash", toolCallId: "actual", args: { command: "node " + file } });
    const run = spawnSync(process.execPath, [file], { cwd: b, encoding: "utf8" });
    expect(run.status).toBe(3);
    emit({ type: "tool_execution_end", toolName: "bash", toolCallId: "actual", isError: true,
      result: { details: { phase: "exited", exitCode: run.status, interrupted: false }, content: [{ type: "text", text: run.stderr }] } });
    ledger.transition({ runId: task.runId, state: "result", result: "测试全通过。" }, 1);
    const detail = ledger.details(task.id)[0];
    expect(detail).toMatchObject({ state: "attention", error: expect.stringContaining("REAL_CHECK_FAILED password: string") });
    expect(detail.reports).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "command_exit",
      command: expect.objectContaining({ attemptId: "actual", startedOrder: 1, exitCode: 3 }),
    })]));
  } finally { await channel.close(); }
});

it.each(["verify.js", "local-process.js"])("joins a fast background exit from %s to its launch and accepts a later successful retry", async (file) => {
  const emit = observeWorker();
  const {channel, task, ledger, options} = await worker(undefined, { requiresCommand: file==="verify.js", instruction: "运行本地脚本" });
  try {
    writeFileSync(path.join(b, file), "console.log('secret: false'); process.exit(2);\n");
    const tool = { toolName: "bash", toolCallId: "background-check", args: { command: "node " + file } };
    emit({type:"tool_execution_start", ...tool});
    const background = backgroundShellRegistry.start({
      argv: [process.execPath, path.join(b,file)], env: {},
    }, b, options.onShellExit, options.mintBotWorker!.manager.getSessionId());
    await channel.waitForShells();
    emit({ type: "tool_execution_end", ...tool, result: { details: { phase: "accepted", backgroundId: background.id } } });
    const receipts = ledger.details(task.id)[0].reports?.filter(event => event.command?.processId === background.id);
    expect(receipts?.at(-1)?.text).toContain("secret: false");
    expect(receipts?.map(event => [event.command?.attemptId,event.command?.exitCode])).toEqual([
      ["background-check",undefined],["background-check",2],
    ]);
    writeFileSync(path.join(b, file), "process.exit(0);\n");
    const retry = spawnSync(process.execPath, [file], { cwd: b });
    expect(retry.status).toBe(0);
    emit({ type: "tool_execution_start", ...tool, toolCallId: "retry" });
    emit({ type: "tool_execution_end", ...tool, toolCallId: "retry", result: { details: { phase: "exited", exitCode: retry.status } } });
    ledger.transition({ runId: task.runId, state: "result", result: "修复后验证通过。" },1);
    expect(ledger.details(task.id)[0]).toMatchObject({state:"result",result:"修复后验证通过。"});
  } finally { await channel.close(); }
});

it.each([false, true])("can finish a conditional update with a read receipt alone (readOnly=%s)", async readOnly => {
  const emit=observeWorker();
  const role=prepareWorkScope("project-work",{readOnly});
  const {channel, task, ledger}=await worker(undefined,{preparedRole:role,instruction:"核对启动说明。已经写明启动命令就保留原样。"});
  try {
    const tool={toolName:"read",toolCallId:"file",args:{path:"README.md"}};
    emit({type:"tool_execution_start",...tool});
    emit({type:"tool_execution_end",...tool,result:{content:[{type:"text",text:"运行 npm start 启动。"}]}});
    ledger.transition({runId:task.runId,state:"result",result:"已核对启动说明，无需修改。"},1);
    expect(ledger.details(task.id)[0]).toMatchObject({state:"result",result:"已核对启动说明，无需修改。"});
  } finally {await channel.close();}
});
