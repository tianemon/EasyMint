import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DialogueStore, type Actor } from "./store";
import { DialogueRuntime } from "./runtime";
import { MintBotAgentPool } from "../mintbot-agent-pool";
import { localRegistry } from "./registry";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "../pi-sdk";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function fixture() {
  const base = mkdtempSync(path.join(os.tmpdir(), "mibo-mailbox-"));
  folders.push(base);
  const actor: Actor = { sessionId: randomUUID(), requestId: randomUUID(), settings: {} };
  const store = new DialogueStore(base, actor.sessionId);
  const peer = store.create("create", actor, "旅行", {});
  const note = { to: peer.sessionId, text: "继续", delivery: "steer" as const };
  return { actor, base, store, peer, note };
}
it("resumes only unclaimed messages, never replays an uncertain action or orphan schedule", () => {
  const { store, actor, base, note } = fixture();
  const a = store.post("one", actor, note);
  expect(store.post("one", actor, note)).toEqual(a);
  expect(() => store.post("one", actor, { ...note, text: "改口" })).toThrow();
  expect(store.claim(a.messageId, a.messageId)).toBe(true);
  expect(store.claim(a.messageId, a.messageId)).toBe(false);
  const b = store.post("two", actor, note);
  const c = store.post("three", actor, note, "schedule");
  const restart = new DialogueStore(base, actor.sessionId);
  restart.recover();
  expect(restart.get(a.messageId)?.state).toBe("uncertain");
  expect(restart.pending(note.to)).toEqual([b]);
  expect(restart.get(c.messageId)?.state).toBe("interrupted");
  expect(new DialogueStore(base, randomUUID()).peers()).toEqual([]);
});
it("keeps mail during pause and rejects a stale revision or a reply from a different session", () => {
  const { store, actor, note, peer } = fixture();
  const target = { sessionId: peer.sessionId, revision: 1 };
  store.manage("pause", { ...target, action: "pause" }, false);
  const m = store.post("one", actor, note);
  expect(store.claim(m.messageId, m.messageId)).toBe(false);
  expect(() => store.manage("stale", { ...target, action: "resume" }, false)).toThrow();
  store.manage("resume", { ...target, revision: 2, action: "resume" }, false);
  expect(store.claim(m.messageId, m.messageId)).toBe(true);
  expect(() => store.post("forge", actor, { ...note, replyTo: m.messageId })).toThrow();
  store.change(m.messageId, { state: "completed" });
  expect(() => store.manage("close", { ...target, revision: 3, action: "close" }, true)).toThrow();
  store.manage("close", { ...target, revision: 3, action: "close" }, false);
  expect(() => store.post("another", actor, note)).toThrow();
  expect(store.messages(peer.sessionId)[0].state).toBe("completed");
});
it("interrupts a scheduled wait if dispatch is disabled before the session opens", async () => {
  const { store, actor, note } = fixture();
  let active = true;
  const open = vi.fn(async () => {
    throw Error("unexpected model activation");
  });
  const runtime = new DialogueRuntime(store, {
    pool: new MintBotAgentPool(),
    active: () => active,
    authorized: () => true,
    foreground: () => vi.fn(),
    open,
    wakeMain: vi.fn(),
    changed: vi.fn(),
    error: vi.fn(),
  });
  runtime.start();
  const receipt = runtime.send("run", actor, note, "schedule");
  const wait = runtime.wait(receipt.messageId, new AbortController().signal);
  active = false;
  runtime.refresh();
  expect((await wait).state).toBe("interrupted");
  expect(() => runtime.send("new", actor, note)).toThrow();
  await runtime.pause();
  expect(open).not.toHaveBeenCalled();
});
it("rejects executable definitions and checks stale calls from other sessions at execution", async () => {
  const { store } = fixture();
  const fn = localRegistry(store, randomUUID(), () => {});
  const definitions = new Map<string, ToolDefinition>();
  const sdk = {
    registerTool(t: ToolDefinition) {
      definitions.set(t.name, t);
    },
    getActiveTools() {
      return [...definitions.keys()];
    },
  } as unknown as ExtensionAPI;
  await fn.extension(sdk);
  const run = (t: ToolDefinition, args: object) => t.execute(randomUUID(), args, undefined, undefined, {} as never);
  const register = fn.tools.find((t) => t.name === "register_tool")!;
  const name = "local_fn_count";
  const definition = { name, description: "计数", steps: [{ op: "count" }] };
  await expect(run(register, { definition: { ...definition, script: "arbitrary" } })).rejects.toThrow();
  await expect(run(register, { definition: { ...definition, name: "send_message" } })).rejects.toThrow();
  await expect(
    run(register, { definition: { ...definition, tests: [{ text: "abc", expected: 4 }] } }),
  ).rejects.toThrow();
  expect(definitions.size).toBe(0);
  await run(register, { definition });
  const stale = definitions.get(name)!;
  const other = localRegistry(store, randomUUID(), () => {});
  await other.extension(sdk);
  await run(other.tools.find((t) => t.name === "manage_tool")!, { name, revision: 1, enabled: false });
  await expect(run(stale, { text: "abc" })).rejects.toThrow(/停用/);
});

it("rolls back tools, removes old definitions and rejects stale bindings after a same-name reinstall", async () => {
  const { store } = fixture(),
    defs = new Map<string, ToolDefinition>(),
    id = "local_fn_folders";
  const sdk = {
    registerTool(t: ToolDefinition) {
      defs.set(t.name, t);
    },
    getActiveTools() {
      return [...defs.keys()];
    },
    getAllTools() {
      return [...defs.values()];
    },
  } as unknown as ExtensionAPI;
  const registry = localRegistry(store, randomUUID(), () => {});
  await registry.extension(sdk);
  const exec = async (name: string, args: object, call: string = randomUUID()) => {
    const t = registry.tools.find((t) => t.name === name) ?? defs.get(name)!;
    const out = await t.execute(call, args, undefined, undefined, {} as never);
    return JSON.parse((out.content[0] as { text: string }).text);
  };
  const definition = { name: id, description: "整理", steps: [{ op: "lower" }] };
  const first = randomUUID();
  await exec("register_tool", { definition }, first);
  const old = defs.get(id)!;
  await exec("register_tool", { definition: { ...definition, steps: [{ op: "upper" }] }, replaceRevision: 1 });
  expect(await exec(id, { text: "aB" })).toBe("AB");
  expect((await exec("list_tools", { name: id, revision: 1 })).local.definition).toEqual(definition);
  await exec("manage_tool", { name: id, revision: 2, action: "rollback", version: 1 });
  expect(await exec(id, { text: "aB" })).toBe("ab");
  expect((await exec("list_tools", { name: id })).versions).toEqual([3, 2, 1]);
  await exec("manage_tool", { name: id, revision: 3, action: "remove" });
  await exec("register_tool", { definition }, first);
  expect((await exec("list_tools", {})).local).toEqual([]);
  await exec("register_tool", { definition });
  await expect(old.execute("old", { text: "old" }, undefined, undefined, {} as never)).rejects.toThrow(/停用/);
  expect((await exec("list_tools", { name: id })).versions).toEqual([1]);
});

it("runs a CLI from PATH, preserves long output, rejects stale definitions, and reports process failures", async () => {
  const { store } = fixture(),
    defs = new Map<string, ToolDefinition>();
  const sdk = {
    registerTool(t: ToolDefinition) {
      defs.set(t.name, t);
    },
    getActiveTools() {
      return [...defs.keys()];
    },
    getAllTools() {
      return [...defs.values()];
    },
  } as unknown as ExtensionAPI;
  const registry = localRegistry(store, randomUUID(), () => {});
  await registry.extension(sdk);
  const invoke = async (t: ToolDefinition, args: object, signal?: AbortSignal) => {
    const out = await t.execute(randomUUID(), args, signal, undefined, {} as never);
    return JSON.parse((out.content[0] as { text: string }).text);
  };
  const reg = registry.tools.find((t) => t.name === "register_tool")!,
    manage = registry.tools.find((t) => t.name === "manage_tool")!,
    name = "local_fn_runner";
  const cli = {
    command: "node",
    args: ["-e", "process.stdout.write('x'.repeat(18000)+'END');process.stderr.write('oops');process.exitCode=7"],
  };
  await invoke(reg, { definition: { name, description: "first", cli } });
  const first = defs.get(name)!;
  const run = await invoke(first, {});
  expect(run).toMatchObject({ ok: false, exitCode: 7, stderr: "oops" });
  expect(run.stdout).toHaveLength(18003);
  await invoke(reg, {
    definition: { name, description: "next", cli: { command: "node", args: ["-e", "setTimeout(()=>{},30000)"] } },
    replaceRevision: 1,
  });
  await expect(invoke(first, {})).rejects.toThrow(/更新/);
  const stop = new AbortController();
  const work = invoke(defs.get(name)!, {}, stop.signal);
  stop.abort();
  await expect(work).rejects.toThrow();
  await invoke(manage, { name, action: "rollback", revision: 2, version: 1 });
  expect((await invoke(defs.get(name)!, {})).exitCode).toBe(7);
  await invoke(manage, { name, revision: 3, enabled: false });
  await expect(invoke(defs.get(name)!, {})).rejects.toThrow(/停用/);
});

it("checks CLI authority before registering and again before executing a script", async () => {
  const { store } = fixture();
  const defs = new Map<string, ToolDefinition>();
  const api = {
    registerTool(t: ToolDefinition) {
      defs.set(t.name, t);
    },
    getActiveTools() {
      return [...defs.keys()];
    },
  } as unknown as ExtensionAPI;
  let allowed = false;
  const registry = localRegistry(
    store,
    randomUUID(),
    () => {},
    new Map(),
    undefined,
    () => {
      if (!allowed) throw Error("revoked");
    },
  );
  await registry.extension(api);
  const invoke = (tool: ToolDefinition, args: object) =>
    tool.execute(randomUUID(), args, undefined, undefined, {} as never);
  const reg = registry.tools.find((t) => t.name === "register_tool")!;
  const name = "local_fn_echo_cli",
    definition = { name, description: "output", cli: { command: "node", source: "console.log(123)" } };
  await expect(invoke(reg, { definition })).rejects.toThrow("revoked");
  expect(defs.has(name)).toBe(false);
  allowed = true;
  await invoke(reg, { definition });
  allowed = false;
  await expect(invoke(defs.get(name)!, {})).rejects.toThrow("revoked");
});
