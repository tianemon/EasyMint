import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock("./session-cache", () => ({ readCache: mocks.read, writeClientCache: mocks.write }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));
import { applySessionPermissionTransition, pendingProcessRevocationError, waitForSessionPermissionTransition } from "./session-permission-transition";
import { permissionService } from "./permission/agent-permission-service";
import { withSessionCreationLock } from "./session-permission-gate";
const activeSession = {};
const service = { sandboxSessionIdentity: () => activeSession, stopSandboxPrewarm: vi.fn(), revokeElevatedExecution: vi.fn(), schedulePermissionToolRebuild: vi.fn(), refreshPermissionMcp: vi.fn() };
beforeEach(() => { mocks.read.mockReset().mockReturnValue({ permissionMode: "standard" }); mocks.write.mockReset(); service.stopSandboxPrewarm.mockReset().mockResolvedValue(undefined); service.revokeElevatedExecution.mockReset().mockResolvedValue(undefined); service.schedulePermissionToolRebuild.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
it("waits for prewarm cleanup before committing standard to full", async () => {
  let finish!: () => void; service.stopSandboxPrewarm.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const changing = applySessionPermissionTransition("session", { permissionMode: "full" }, service);
  const sent = vi.fn(() => mocks.write.mock.lastCall?.[1]);
  const send = waitForSessionPermissionTransition("session").then(sent);
  await vi.waitFor(() => expect(service.stopSandboxPrewarm).toHaveBeenCalledWith("session"));
  // A session in a different project can be created while the slow cleanup is pending.
  await expect(withSessionCreationLock(async () => "other session created")).resolves.toBe("other session created");
  expect(mocks.write).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  finish(); await changing; expect(mocks.write).toHaveBeenCalledWith("session", { permissionMode: "full" });
  expect(service.schedulePermissionToolRebuild).toHaveBeenCalledWith("session", false);
  expect(service.refreshPermissionMcp).toHaveBeenCalledWith("session");
  await expect(send).resolves.toEqual({ permissionMode: "full" });
});
it("keeps the prior cached mode when prewarm cleanup fails", async () => {
  service.stopSandboxPrewarm.mockRejectedValue(new Error("cleanup failed"));
  await expect(applySessionPermissionTransition("session", { permissionMode: "full" }, service)).rejects.toThrow("cleanup failed");
  expect(mocks.write).not.toHaveBeenCalled(); expect(service.schedulePermissionToolRebuild).not.toHaveBeenCalled();
});
it("preserves the full-to-standard revocation and rebuild sequence", async () => {
  mocks.read.mockReturnValue({ permissionMode: "full" });
  await applySessionPermissionTransition("session", { permissionMode: "standard" }, service);
  expect(service.stopSandboxPrewarm).not.toHaveBeenCalled(); expect(mocks.write).toHaveBeenCalledOnce();
  expect(service.revokeElevatedExecution).toHaveBeenCalledWith("session"); expect(service.schedulePermissionToolRebuild).toHaveBeenCalledWith("session", true);
});

it("retries a committed readonly transition without changing the permission again", async () => {
  let permissionMode = "standard";
  mocks.read.mockImplementation(() => ({ permissionMode }));
  mocks.write.mockImplementation((_sessionId, data) => { permissionMode = data.permissionMode; });
  service.revokeElevatedExecution.mockRejectedValueOnce(new Error("close failed"));
  await expect(applySessionPermissionTransition("job-retry", { permissionMode: "readonly" }, service)).rejects.toThrow("close failed");
  expect(permissionMode).toBe("readonly");
  await applySessionPermissionTransition("job-retry", { permissionMode: "readonly" }, service);
  expect(service.revokeElevatedExecution).toHaveBeenCalledTimes(2);
  await applySessionPermissionTransition("job-retry", { permissionMode: "readonly" }, service);
  expect(service.revokeElevatedExecution).toHaveBeenCalledTimes(2);
});

it("lets a new message use the committed readonly mode while revocation is still running", async () => {
  const win = Object.create(process);
  Object.defineProperty(win, "platform", { value: "win32" });
  vi.stubGlobal("process", win);
  let mode = "standard";
  mocks.read.mockImplementation(() => ({ permissionMode: mode }));
  mocks.write.mockImplementation((_sessionId, data) => { mode = data.permissionMode; });
  let finish!: () => void;
  service.revokeElevatedExecution.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const notify = vi.fn();
  const changing = applySessionPermissionTransition("while-revoking", { permissionMode: "readonly" }, service, notify);
  try {
    await vi.waitFor(() => expect(service.revokeElevatedExecution).toHaveBeenCalledWith("while-revoking"));
    await waitForSessionPermissionTransition("while-revoking");
    expect(mode).toBe("readonly");
    expect(notify).toHaveBeenCalledWith("readonly");
  } finally {
    finish?.();
    await changing;
  }
});

it("checks old Windows processes at command execution and retries only the affected session", async () => {
  const win = Object.create(process);
  Object.defineProperty(win, "platform", { value: "win32" });
  vi.stubGlobal("process", win);
  const session = "retry-windows-processes";
  let mode = "full";
  mocks.read.mockImplementation(() => ({ permissionMode: mode }));
  mocks.write.mockImplementation((_sessionId, data) => { mode = data.permissionMode; });
  service.revokeElevatedExecution.mockRejectedValueOnce(new Error("process is still running"));
  const canUseTool = permissionService.createCanUseTool(session, process.cwd());
  const options = { toolUseID: "test", signal: new AbortController().signal };
  const command = { command: "echo check" };
  const authorized = await canUseTool("bash", command, options);
  if (authorized.behavior !== "allow" || !authorized.assertExecutionCanStart) throw new Error("Expected a command with a live start check");

  await expect(applySessionPermissionTransition(session, { permissionMode: "standard" }, service)).rejects.toThrow("process is still running");
  await waitForSessionPermissionTransition(session);
  expect(mode).toBe("standard");
  expect(pendingProcessRevocationError("other-session")).toBeUndefined();
  expect(authorized.assertExecutionCanStart).toThrow("会话权限已收紧");
  await expect(canUseTool("read", { path: "package.json" }, options)).resolves.toMatchObject({ behavior: "allow" });
  await expect(canUseTool("bash", command, options)).resolves.toMatchObject({ behavior: "deny", block: { rule: "backend.revocation_pending" } });
  await expect(canUseTool("install_dependency", {}, options)).resolves.toMatchObject({ behavior: "deny", block: { rule: "backend.revocation_pending" } });

  await applySessionPermissionTransition(session, { permissionMode: "standard" }, service);
  expect(pendingProcessRevocationError(session)).toBeUndefined();
  expect(service.revokeElevatedExecution).toHaveBeenCalledTimes(2);
});
