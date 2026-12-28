import { expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectWorkspaces } from "./project-workspaces";
import { bindProjectDirectory } from "./project-directory";
import { setWorkspaceLookup } from "./workspace-paths";
import { AgentPermissionService, type CanUseToolOptions } from "./permission/agent-permission-service";
import { buildExecutionPolicy } from "./permission/access-policy";

vi.mock("./sandbox/manager", () => ({ isSandboxBypassedForMode: () => true }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));

it("binds extra roots to one project, persists choices and revokes without deleting files", async () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-roots-")));
  const mkdir = (name: string) => { const dir = path.join(tmp, name); fs.mkdirSync(dir); return dir; };
  try {
    const data = mkdir("data"), primary = mkdir("main"), mobile = mkdir("mobile"), other = mkdir("other");
    vi.stubEnv("EASYMINT_HOME", data);
    const project = { id: "desktop", path: primary };
    const main = bindProjectDirectory(primary);
    const open = () => new ProjectWorkspaces(data, () => [project]);
    const registry = open();
    expect(registry.change(project, main, { add: [mobile, data] })).toBe(false);
    expect(registry.paths(primary)).toEqual([]);
    expect(registry.change(project, main, { add: [mobile] })).toBe(true);
    const live = open();
    setWorkspaceLookup(cwd => live.grants(cwd));
    expect(live.paths(primary)).toEqual([mobile]);
    expect(live.paths(other)).toEqual([]);
    expect(live.change(project, main, { add: [primary] })).toBe(false);
    expect(live.change(project, main, { add: [mobile] })).toBe(false);
    const opts = { signal: new AbortController().signal, toolUseID: "test" } as CanUseToolOptions;
    const check = new AgentPermissionService().createCanUseTool("session-a", primary, undefined, () => "standard");
    const file = path.join(mobile, "page.txt");
    const mobileProject = { id: "mobile", path: mobile };
    const opened = registry.fileScope(project, file)!;
    expect(opened.root).toBe(mobile);
    expect(registry.fileScope(mobileProject, file)).toMatchObject({ root: mobile, grantId: undefined });
    expect((await check("write", { path: file }, opts)).behavior).toBe("allow");
    expect((await check("write", { path: path.join(mobile, ".mcp.json") }, opts)).behavior).toBe("deny");
    const bash = await check("bash", { command: "echo ok > ../mobile/page.txt" }, opts);
    if (bash.behavior !== "allow" || !bash.executionPolicy) throw Error(JSON.stringify(bash));
    expect(buildExecutionPolicy(bash.executionPolicy).filesystem.allowWrite).toContain(mobile);
    expect(buildExecutionPolicy({...bash.executionPolicy, workspaceFileOperation:true}).filesystem.allowWrite).toEqual([primary]);
    fs.writeFileSync(file, "kept");
    fs.renameSync(mobile, mobile + "-original");
    mkdir("mobile");
    expect(live.paths(primary)).toEqual([]);
    expect(live.list(project)[0]?.available).toBe(false);
    fs.rmdirSync(mobile);
    fs.renameSync(mobile + "-original", mobile);
    expect(live.paths(primary)).toEqual([mobile]);
    expect(live.change(project, main, { remove: live.list(project)[0]!.id })).toBe(true);
    expect(open().paths(primary)).toEqual([]);
    expect(bash.assertExecutionCanStart).toThrow(/工作目录/);
    expect(registry.fileScope(project, file)).toBeUndefined();
    expect(registry.fileScope(mobileProject, file)?.root).toBe(mobile);
    expect(registry.paths(primary)).toEqual([]);
    expect(registry.change(project, main, { add: [mobile] })).toBe(true);
    expect(live.fileScope(project, file)?.grantId).not.toBe(opened.grantId);
    expect(bash.assertExecutionCanStart).toThrow(/工作目录/);
    expect(fs.readFileSync(file, "utf8")).toBe("kept");
  } finally {
    setWorkspaceLookup(() => []);
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
