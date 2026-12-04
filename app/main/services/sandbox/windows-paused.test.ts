import { afterEach, expect, it, vi } from "vitest";
import type { ExecutionContext } from "../permission/execution-context";
import { ensureSandbox, prepareWindowsSessionSandbox, wrapForSandbox } from "./manager";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
const mxc = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("./windows-mxc", () => ({ checkWindowsMxc: mxc.check }));

afterEach(() => vi.unstubAllGlobals());

it("keeps Windows standard protected and restricts explicit Bash to compatible permissions", async () => {
  const win = Object.create(process);
  Object.defineProperty(win, "platform", { value: "win32" });
  vi.stubGlobal("process", win);
  const standard: ExecutionContext = {
    mode: "standard", workspaceRealPath: "C:\\work", runtimeRoot: "C:\\runtime", environment: {}, policyVersion: "2",
  };
  await expect(prepareWindowsSessionSandbox(standard)).resolves.toBeUndefined();
  mxc.check.mockResolvedValueOnce({ ok: false, reason: "MXC unavailable" });
  await expect(ensureSandbox(standard.workspaceRealPath, "standard")).resolves.toEqual({ ok: false, reason: "MXC unavailable" });
  await expect(wrapForSandbox("Write-Output test", { context: standard, windowsShell: "powershell" })).resolves.toMatchObject({ kind: "managed" });
  await expect(wrapForSandbox("echo test", { context: standard, windowsShell: "bash" })).rejects.toThrow("不支持 Git Bash");
  await expect(ensureSandbox(standard.workspaceRealPath, "readonly")).resolves.toEqual({ ok: false, reason: "只读模式禁止执行命令。" });
  await expect(wrapForSandbox("Write-Output test", { context: { ...standard, mode: "readonly" }, windowsShell: "powershell" }))
    .rejects.toThrow("只读模式禁止执行命令。");
  await expect(wrapForSandbox("Write-Output test", { context: { ...standard, mode: "full" }, windowsShell: "powershell" }))
    .resolves.toMatchObject({ kind: "argv", argv: expect.arrayContaining([expect.stringMatching(/powershell\.exe$/i)]) });
});
