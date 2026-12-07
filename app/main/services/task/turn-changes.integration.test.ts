import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createTaskTool } from "./tool";
import { resetRegistry } from "./registry";
import { beginTurnFileChanges, listTurnFileChanges, observeTurnFileWrite, type TurnFileChangeRun } from "../turn-file-changes";
import type { Store } from "../store";

const mocks = vi.hoisted(() => ({ create: vi.fn(), dispose: vi.fn(async () => {}) }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
vi.mock("../pi-session", () => ({ createPiSession: mocks.create, disposePiSession: mocks.dispose, getPiSessionDir: (cwd: string) => cwd }));
vi.mock("../pi-init", () => ({ getActiveModel: async () => ({ id: "fixture", provider: "fixture", reasoning: false }), getModelRuntime: async () => ({ getModel: () => null }) }));
vi.mock("../ipc-broadcast", () => ({ broadcast: vi.fn() }));
afterEach(() => { resetRegistry(); vi.clearAllMocks(); vi.unstubAllEnvs(); });

it("keeps a child that finishes after the parent tied to its originating turn", async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-task-turn-changes-")));
  vi.stubEnv("EASYMINT_HOME", root);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  const sessionFile = path.join(root, "parent.jsonl");
  fs.writeFileSync(sessionFile, "");
  const manager = {
    getSessionId: () => "parent", getSessionFile: () => sessionFile, getBranch: () => [{ type: "message", id: "origin" }],
    appendCustomEntry: () => { throw new Error("New change records belong outside the chat log"); },
  };
  let listener: (event: unknown) => void = () => {};
  mocks.create.mockImplementationOnce(async options => ({
    sessionId: "child", model: { id: "fixture" }, abort: async () => {},
    subscribe: (callback: typeof listener) => { listener = callback; return () => {}; },
    prompt: async () => {
      started(); await gate;
      const file = path.join(root, "child.txt");
      const finish = observeTurnFileWrite("child", options.changeOwner, file, "child\n")!;
      fs.writeFileSync(file, "child\n"); finish(true);
      listener({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } });
    },
  }));
  const onFileChanges = vi.fn(async (_sid: string, changes: TurnFileChangeRun, anchor?: string) => {
    await changes.commit(manager, anchor, "delegated");
  });
  const parent = beginTurnFileChanges(manager, root);
  try {
    const store = { getProjects: () => [{ id: "project", path: root }], getSettings: () => ({ memory: { enabled: false } }), getDataDir: () => root } as unknown as Store;
    const tool = await createTaskTool({ cwd: root, agentDir: root, store, parentSessionId: "parent", onFileChanges });
    const receipt = await tool.execute("task", { description: "write a file" }, undefined, undefined, {} as never);
    await entered;
    const delegationId = (receipt.details as { delegationId: string }).delegationId;
    expect(mocks.create.mock.lastCall?.[0].changeOwner).toBe(delegationId);
    await parent.run.commit(manager, "origin"); parent.release();
    const unrelated = beginTurnFileChanges(manager, root);
    try {
      release();
      await vi.waitFor(() => expect(onFileChanges).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(listTurnFileChanges(manager)).toMatchObject([
        { anchorEntryId: "origin", source: "delegated", files: [{ path: "child.txt" }] },
      ]));
      expect(unrelated.run.changedPaths()).toEqual([]);
    } finally { unrelated.release(); }
  } finally {
    release(); parent.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
