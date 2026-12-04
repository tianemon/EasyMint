import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDependencyTool, dependencyToolInternals } from "./dependency-tool";
import { wrapToolWithPermission } from "../permission/wrap-tool";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), windowsSpawn: vi.fn(), wrap: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("cross-spawn", () => ({ default: mocks.windowsSpawn }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp", isPackaged: false } }));
vi.mock("../pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));
vi.mock("../project-rule-files", () => ({ markProjectRuleChanged: vi.fn() }));
vi.mock("../background-shell/registry", () => ({ backgroundShellRegistry: {}, resolveSpawn: vi.fn() }));
vi.mock("../sandbox/manager", () => ({
  isSandboxBypassedForMode: () => true,
  wrapForSandbox: mocks.wrap,
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("受管理依赖安装", () => {
  it("包名始终作为单个 shell 参数，不能注入命令", () => {
    const command = dependencyToolInternals.installCommand("npm", ["a; touch /tmp/pwn", "@scope/pkg@1"], "project", true, "/work");
    expect(command).toBe("npm install --save-dev 'a; touch /tmp/pwn' '@scope/pkg@1'");
  });

  it("用户级安装使用包管理器的用户范围", () => {
    expect(dependencyToolInternals.installCommand("cargo", ["cargo-edit"], "user", false, "/work"))
      .toBe("cargo install 'cargo-edit'");
    expect(dependencyToolInternals.installCommand("mise", ["node@22"], "user", false, "/work"))
      .toBe("mise use --global 'node@22'");
  });

  it("拒绝空列表和换行参数", () => {
    expect(() => dependencyToolInternals.packageArgs([])).toThrow("至少提供");
    expect(() => dependencyToolInternals.packageArgs(["ok\nevil"])).toThrow("格式无效");
  });

  it("把 Windows 沙盒租约传递给执行层", () => {
    const release = async (): Promise<void> => {};
    const target = dependencyToolInternals.executionTarget({
      kind: "argv",
      argv: ["srt-win.exe", "run"],
      env: {},
      release,
    });
    expect(target.release).toBe(release);
  });

  it("权限在安装准备期间收紧时释放租约并拒绝启动", async () => {
    let prepared!: (target: unknown) => void;
    let revoked = false;
    const startCheck = vi.fn(() => {
      if (revoked) throw new Error("mock permission revoked");
    });
    const release = vi.fn(async () => {});
    mocks.wrap.mockReturnValue(new Promise(resolve => { prepared = resolve; }));
    const tool = wrapToolWithPermission(await createDependencyTool("/fixture"), {
      canUseTool: async (_name, input) => ({
        behavior: "allow",
        updatedInput: input,
        executionPolicy: { workspaceRealPath: "/fixture", mode: "full" } as never,
        assertExecutionCanStart: startCheck,
      }),
    });
    const result = tool.execute("fixture", { manager: "cargo", scope: "user", packages: ["fixture-test"] }, undefined, undefined, {} as never);
    const rejected = expect(result).rejects.toThrow("mock permission revoked");
    await vi.waitFor(() => expect(mocks.wrap).toHaveBeenCalledOnce());
    revoked = true;
    prepared({ kind: "argv", argv: ["mock-only"], env: {}, release });
    await rejected;
    expect(startCheck).toHaveBeenCalledOnce();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it("passes npm arguments and the compiled environment to the Windows launcher without preparing Bash", async () => {
    const windows = Object.create(process);
    Object.defineProperty(windows, "platform", { value: "win32" });
    vi.stubGlobal("process", windows);
    mocks.windowsSpawn.mockImplementationOnce(() => { throw new Error("stop before spawn"); });
    const environment = { Path: "C:\\Program Files\\nodejs", NPM_CONFIG_CACHE: "F:\\project-cache" };
    const argv = ["npm", "install", "--save-dev", "file:../Local dependency"];
    mocks.wrap.mockResolvedValueOnce({ kind: "argv", argv, env: environment, windowsCommand: true });
    const tool = wrapToolWithPermission(await createDependencyTool("F:\\project"), {
      canUseTool: async (_name, input) => ({
        behavior: "allow",
        updatedInput: input,
        executionPolicy: { workspaceRealPath: "F:\\project", mode: "full", environment } as never,
      }),
    });
    await expect(tool.execute("fixture", {
      manager: "npm", scope: "project", dev: true, packages: ["file:../Local dependency"],
    }, undefined, undefined, {} as never)).rejects.toThrow("stop before spawn");
    expect(mocks.wrap).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ windowsArgv: argv }));
    expect(mocks.windowsSpawn).toHaveBeenCalledWith("npm", ["install", "--save-dev", "file:../Local dependency"], expect.objectContaining({
      cwd: "F:\\project", env: environment,
    }));
  });
});
