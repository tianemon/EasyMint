import { it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, renameSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Store } from "./store";

const admission = vi.hoisted(() => {
  let entered!: () => void, resume!: () => void;
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  return { entered: enteredPromise, async wait() { entered(); await gate; }, resume: () => resume() };
});
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./session-permission-transition", async importOriginal => ({
  ...await importOriginal<typeof import("./session-permission-transition")>(),
  waitForSessionPermissionTransition: admission.wait,
}));

it("does not recreate a bound project removed during ordinary session admission", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "mibo-target-race-"));
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  try {
    const [{ AgentService }, { localMintBotProjectSessions }, { MintBotInputs }, { MintBotHandoff }, { MintBotAgentPool }] =
      await Promise.all([import("./agent-service"), import("./mintbot-local-sessions"),
        import("./mintbot-inputs"), import("./mintbot-handoff"), import("./mintbot-agent-pool")]);
    const target = path.join(root, "target");
    mkdirSync(target);
    const project = { id: "project-B", name: "B", path: target, exists: true,
      createdAt: "now", lastOpenedAt: "now", status: "development" as const, description: "" };
    const store = { getSettings: () => ({ memory: { enabled: false }, chatPermissionMode: "readonly" }),
      getDataDir: () => root, getProjects: () => [project] } as unknown as Store;
    const agents = new AgentService(store);
    const getModel = vi.spyOn(agents as unknown as { getModel: () => Promise<unknown> }, "getModel")
      .mockRejectedValue(new Error("The fixture must end before model selection"));
    const ledger = new MintBotHandoff(path.join(root, "tasks.json"), () => {});
    const sessions = localMintBotProjectSessions({
      projects: { get: () => ({ ...project, canResumeCreation:false }), list: () => [project] }, agents, ledger,
      inputs: new MintBotInputs(path.join(root, "bot"), randomUUID()), pool: new MintBotAgentPool(), store,
      submissions: new Map(), turns: new Map(), active: () => true, waitEnabled: async () => {}, changed: () => {},
    });
    const signal = new AbortController().signal;
    const created = await sessions.create({
      projectId: project.id, requestId: randomUUID(), operationId: randomUUID(), title: "target",
    }, signal);
    const sent = await sessions.send({ projectId: project.id, sessionId: created.sessionId,
      instruction: "read sample", requestId: randomUUID(), operationId: randomUUID() }, signal);
    await admission.entered;
    renameSync(target, target + "-moved");
    admission.resume();
    await vi.waitFor(() => expect(ledger.details(sent.taskId)[0]?.state).toBe("failed"));
    expect(existsSync(target)).toBe(false);
    expect(getModel).not.toHaveBeenCalled();
  } finally {
    admission.resume();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
