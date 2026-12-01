import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { appEventBus } from "./app-event-bus";
import { MintBotHandoff } from "./mintbot-handoff";
import { ResearchInbox } from "./mintbot-inbox";
import { bindWorkProject, openProjectWorker, workMode } from "./mintbot-project-work";
import { createPiSession } from "./pi-session";
import type { AgentSession } from "./pi-sdk";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";

vi.mock("./pi-session", () => ({ createPiSession: vi.fn() }));
vi.mock("./pi-init", () => ({ getActiveModel: () => ({ reasoning: false }) }));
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

it("binds a named closed project, detects ambiguity and rejects unrelated or raw path targets", () => {
  expect(bindWorkProject(projects, undefined, "pid-a", "现在去 B 再验证").project.id).toBe("pid-b");
  expect(bindWorkProject(projects, "pid-b", "pid-a", "接着再验证", "想看看 B 的导出")).toHaveProperty("project.id", "pid-b");
  expect(() => bindWorkProject(projects, "B", "pid-a", "build the app")).toThrow("确认");
  expect(bindWorkProject(projects, undefined, "pid-b", "run a build").project.id).toBe("pid-b");
  expect(bindWorkProject(projects, undefined, "pid-a", "现在再跑一次", "昨天 B 的导出做到哪了").project.id).toBe("pid-b");
  expect(() => bindWorkProject(projects,"pid-a","pid-a","现在再跑一次","昨天 B 的导出做到哪了")).toThrow("确认");
  expect(() => bindWorkProject(projects, "pid-a", "pid-a", "去 B 跑一次")).toThrow("确认");
  expect(() => bindWorkProject(projects, b, "pid-a", "去 B 跑一次")).toThrow("唯一");
  expect(() => bindWorkProject(projects, undefined, "pid-a", "在未知项目里跑一次验证")).toThrow("确认");
  expect(() => bindWorkProject(projects, undefined, "pid-a", "再跑一次", "昨天比较了 A 和 B")).toThrow("确认");
  expect(() => bindWorkProject(projects, "pid-a", "pid-a", "参考 A，在 B 跑一次验证")).toThrow("确认");
  const duplicate = { list: () => [...catalog(),{...catalog()[1], id: "other-b"}] } as unknown as ProjectService;
  expect(() => bindWorkProject(duplicate, "B", "pid-a", "去 B")).toThrow("唯一");
  expect(() => bindWorkProject(duplicate, "pid-b", "pid-a", "去 B")).toThrow("重名");
  expect(bindWorkProject(duplicate, "pid-b", "pid-a", "用 pid-b 去验证").project.id).toBe("pid-b");
});

it("binds only projects authorized in the direct instruction", () => {
  const use = (question: string, target?: string, previous?: string, continuing?: string) =>
    bindWorkProject(projects, target, "pid-a", question, previous, continuing).project.id;

  expect(use("不要在 B 项目跑，当前项目执行")).toBe("pid-a");
  expect(() => use("不要在 B 项目跑，当前项目执行", "pid-b")).toThrow("确认");
  expect(() => use("别在 B 运行")).toThrow("确认");
  expect(use("别在 B 执行而是在当前项目验证")).toBe("pid-a");
  expect(use("Don’t run in B, run in the current project")).toBe("pid-a");
  expect(use("记录里写着「在 B 执行」，请在当前项目验证")).toBe("pid-a");
  expect(() => use("参考资料：『在 B 执行』，继续整理", "pid-b")).toThrow("确认");
  expect(() => use("仅供参考：\n在 B 执行", "pid-b")).toThrow("确认");
  expect(() => use("继续验证", "pid-b", "「在 B 执行」只是引文")).toThrow("确认");
  expect(() => use("别在 B 执行，继续上一项", undefined, undefined, "pid-b")).toThrow("排除");
  expect(() => use("在 A 或 B 跑一次", "pid-a")).toThrow("不唯一");
  expect(() => use("在 pid-b 或 A 跑一次", "pid-b")).toThrow("不唯一");
  expect(use("请在「B」项目执行")).toBe("pid-b");
  expect(use("查看 B 的导出")).toBe("pid-b");
  expect(use("参考 A 在 B 运行验证")).toBe("pid-b");
  expect(use("参考在 B 运行的历史日志，在当前项目验证")).toBe("pid-a");
});

it.each(["```", "~~~", "````"])("keeps multiline %s references out of project bindings", fence => {
  const unclosed = [fence + "text", "旧记录", "去 B 项目运行测试"].join("\n");
  const closed = unclosed + "\n" + fence;
  const question = closed + "\n请在当前项目核对。";
  expect(bindWorkProject(projects, undefined, "pid-a", question).project.id).toBe("pid-a");
  expect(() => bindWorkProject(projects, "pid-b", "pid-a", question)).toThrow("确认");
  expect(() => bindWorkProject(projects, undefined, "pid-a", unclosed)).toThrow("确认");
  expect(() => bindWorkProject(projects, "pid-b", "pid-a", "继续核对", closed)).toThrow("确认");
});

async function worker(sessionId?: string) {
  const {cwd, directoryId, project} = bindWorkProject(projects, "B", "pid-a", "在 B 跑验证");
  const id = randomUUID();
  const task: MintBotTaskRun = { id, runId: id, agentId: id, kind: "work", revision: 1, projectId: project.id,
    title: "验证", instruction: "验证", state: "running", workspace: {cwd, directoryId, permissionSessionId: sessionId, permissionMode: workMode(store,sessionId)} };
  const ledger = new MintBotHandoff(path.join(dir, "tasks.json"), () => {});
  ledger.record(task);
  const control = new AbortController();
  const channel = await openProjectWorker({ store, projects, task, ledger, file: path.join(dir, id + ".jsonl"),
    inbox: new ResearchInbox(ledger,id,undefined,true), tools: [], control });
  const options = vi.mocked(createPiSession).mock.calls.at(-1)![0];
  const use = (name: string, args: Record<string, unknown>) => options.canUseTool!(name, args, {toolUseID: randomUUID(), signal: control.signal});
  return {channel, control, task, ledger, use};
}

it("uses the target permission policy and rejects a changed directory or a stale execution scope", async () => {
  const {channel, task, ledger, use} = await worker();
  try {
    expect(await use("write", {path: "inside.txt"})).toMatchObject({behavior: "allow"});
    if (process.platform !== "win32") expect(await use("write", {path: path.join(a,"unrelated.txt")})).toMatchObject({behavior: "deny"});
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
