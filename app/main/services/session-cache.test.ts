import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isolated = vi.hoisted(() => ({ root: "" }));
vi.mock("../utils/paths", () => ({ emHome: () => isolated.root }));
let cache: typeof import("./session-cache");
beforeEach(async () => {
  isolated.root = fs.mkdtempSync(path.join(os.tmpdir(), "em-cache-quality-"));
  vi.resetModules();
  cache = await import("./session-cache");
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(isolated.root, { recursive: true, force: true }); });

describe("session cache persistence boundaries", () => {
  it("rejects identifiers that escape the cache directory", () => {
    for (const id of ["../outside", "nested/id", "nested\\id", "", ".."])
      expect(() => cache.writeCache(id, { model: "fixture" })).toThrow();
    expect(fs.existsSync(path.join(isolated.root, "outside.json"))).toBe(false);
  });
  it("recovers from malformed UI cache without leaking the file contents", () => {
    cache.writeCache("session", { model: "fixture" });
    fs.writeFileSync(path.join(isolated.root, "session-cache", "session.json"), '{"secret-fragment');
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(cache.readCache("session")).toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-fragment");
    cache.writeCache("session", { model: "replacement" });
    expect(cache.readCache("session")?.model).toBe("replacement");
  });
  it("preserves all caches when the session scan cannot complete", async () => {
    cache.writeCache("session", { model: "fixture" });
    fs.mkdirSync(path.join(isolated.root, "agent"));
    fs.writeFileSync(path.join(isolated.root, "agent", "sessions"), "not a directory");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await cache.cleanupOrphanCaches()).toBe(0);
    expect(cache.readCache("session")?.model).toBe("fixture");
  });
  it("removes proven orphans while retaining live and temporary cache identities", async () => {
    const id = "12345678-1234-1234-1234-123456789abc";
    const sessions = path.join(isolated.root, "agent", "sessions", "project");
    fs.mkdirSync(sessions, { recursive: true });
    fs.writeFileSync(path.join(sessions, `2026-10-10_${id}.jsonl`), JSON.stringify({ type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: "/fixture" }) + "\n");
    for (const sid of [id, "orphan", "__new_fixture"]) cache.writeCache(sid, { model: "fixture" });
    const old = new Date(Date.now() - 1000);
    fs.utimesSync(path.join(isolated.root, "session-cache", "orphan.json"), old, old);
    expect(await cache.cleanupOrphanCaches()).toBe(1);
    expect(cache.readCache(id)?.model).toBe("fixture");
    expect(cache.readCache("__new_fixture")?.model).toBe("fixture");
  });
  it("recognizes SDK header identity for an imported dotted ID and renamed transcript", async () => {
    const dir = path.join(isolated.root, "agent", "sessions", "imported"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "renamed.jsonl"), JSON.stringify({ type: "session", version: 3, id: "custom.json.session", timestamp: new Date().toISOString(), cwd: "/fixture" }) + "\n");
    cache.writeCache("custom.json.session", { model: "fixture" });
    const old = new Date(Date.now() - 1000);
    fs.utimesSync(path.join(isolated.root, "session-cache", "custom.json.session.json"), old, old);
    expect(await cache.cleanupOrphanCaches()).toBe(0);
    expect(cache.readCache("custom.json.session")?.model).toBe("fixture");
  });
  it("preserves the previous cache when atomic replacement fails", () => {
    cache.writeCache("session", { model: "old" });
    const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("replacement failed"); });
    expect(() => cache.writeCache("session", { model: "new" })).toThrow("replacement failed");
    rename.mockRestore();
    expect(cache.readCache("session")?.model).toBe("old");
    expect(fs.readdirSync(path.join(isolated.root, "session-cache"))).toEqual(["session.json"]);
  });
  it("retains caches written while asynchronous SDK discovery is in progress", async () => {
    const dir = path.join(isolated.root, "agent", "sessions", "project"); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "fixture.jsonl");
    fs.writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "fixture", timestamp: new Date().toISOString(), cwd: "/fixture" }) + "\n");
    cache.writeCache("orphan", { model: "old" });
    const old = new Date(Date.now() - 1000); fs.utimesSync(path.join(isolated.root, "session-cache", "orphan.json"), old, old);
    const { getSessionManagerClass } = await import("./pi-sdk"); const SM = await getSessionManagerClass();
    const sessions = await SM.listAll(dir);
    vi.spyOn(SM, "listAll").mockImplementationOnce(async () => {
      cache.writeCache("concurrent", { model: "new" });
      return sessions;
    });
    // Wall-clock timestamps and filesystem timestamps are different observations.
    // Force a mismatch instead of relying on the host filesystem's precision.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    expect(await cache.cleanupOrphanCaches()).toBe(1);
    expect(cache.readCache("concurrent")?.model).toBe("new");
  });
  it.each([false, true])("retains an existing cache rewritten during discovery (in-place=$0)", async inPlace => {
    const dir = path.join(isolated.root, "agent", "sessions", "project"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "fixture.jsonl"), JSON.stringify({ type: "session", version: 3, id: "fixture", timestamp: new Date().toISOString(), cwd: "/fixture" }) + "\n");
    cache.writeCache("changed", { model: "old" });
    const file = path.join(isolated.root, "session-cache", "changed.json");
    const previous = fs.statSync(file);
    const { getSessionManagerClass } = await import("./pi-sdk"); const SM = await getSessionManagerClass();
    const sessions = await SM.listAll(dir);
    vi.spyOn(SM, "listAll").mockImplementationOnce(async () => {
      if (inPlace) fs.writeFileSync(file, JSON.stringify({ model: "new" }));
      else cache.writeCache("changed", { model: "new" });
      // Even a preserved mtime must not turn a rewritten cache into an orphan.
      fs.utimesSync(file, previous.atime, previous.mtime);
      return sessions;
    });
    expect(await cache.cleanupOrphanCaches()).toBe(0);
    expect(cache.readCache("changed")?.model).toBe("new");
  });
});

describe("collaboration mode cache fields", () => {
  const invalidSelections = ["ui-design", null, 1, {}, ["ui-design", null], new Array(1)].map(invalid => ({invalid}));
  it.each(invalidSelections)("ignores an invalid nested field without rewriting the cache: $invalid", ({invalid}) => {
    const file = path.join(isolated.root, "session-cache", "session.json");
    fs.mkdirSync(path.dirname(file));
    const original = JSON.stringify({model:"kept",permissionMode:"standard",contextUsage:12,collaborationModeIds:invalid});
    fs.writeFileSync(file, original);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(cache.readCache("session")).toEqual({model:"kept",permissionMode:"standard",contextUsage:12});
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it.each(invalidSelections)("rejects invalid writes without replacing prior cache bytes: $invalid", ({invalid}) => {
    cache.writeCache("session", {model:"kept",collaborationModeIds:["ui-design"]});
    const file = path.join(isolated.root, "session-cache", "session.json"), before = fs.readFileSync(file,"utf8");
    expect(() => cache.writeCache("session", {collaborationModeIds:invalid as never})).toThrow("字符串数组");
    expect(fs.readFileSync(file,"utf8")).toBe(before);
  });

  it("roundtrips custom and empty selections while preserving unrelated fields", () => {
    cache.writeCache("session", {model:"kept",collaborationModeIds:["custom-mode", "ui-design"]});
    expect(cache.readCache("session")).toMatchObject({model:"kept",collaborationModeIds:["custom-mode", "ui-design"]});
    cache.writeCache("session", {collaborationModeIds:[]});
    expect(cache.readCache("session")).toMatchObject({model:"kept",collaborationModeIds:[]});
  });
});

it("allows draft mode changes but refuses all client mode writes on created sessions",()=>{
 cache.writeClientCache("__new_draft",{collaborationModeIds:["ui-design"]});
 cache.writeClientCache("__new_draft",{collaborationModeIds:[]});
 expect(cache.readCache("__new_draft")?.collaborationModeIds).toEqual([]);
 cache.writeCache("created",{collaborationModeIds:["ui-design"],collaborationModesLocked:true,model:"kept"});
 const file=path.join(isolated.root,"session-cache","created.json"),before=fs.readFileSync(file,"utf8");
 for(const patch of [{permissionMode:"full",collaborationModeIds:[]},{collaborationModeIds:[]},{collaborationModeIds:["ui-design"]},{collaborationModeIds:undefined},{collaborationModesLocked:false}])expect(()=>cache.writeClientCache("created",patch)).toThrow("创建会话前");
 expect(fs.readFileSync(file,"utf8")).toBe(before);
 cache.writeClientCache("created",{thinkingLevel:"high"});expect(cache.readCache("created")).toMatchObject({model:"kept",thinkingLevel:"high",collaborationModeIds:["ui-design"]});
});
it("keeps a persisted mode lock across reopen, including a legacy identifier with the draft prefix",async()=>{
 cache.writeCache("__new_imported",{collaborationModeIds:["ui-design","domain-guidance"],collaborationModesLocked:true});
 vi.resetModules();const reopened=await import("./session-cache");
 expect(()=>reopened.writeClientCache("__new_imported",{collaborationModeIds:[]})).toThrow("创建会话前");
 expect(()=>reopened.writeCache("__new_imported",{collaborationModeIds:[]})).toThrow("创建会话前");
 expect(()=>reopened.writeCache("__new_imported",{collaborationModesLocked:undefined})).toThrow("创建会话前");
 reopened.writeCache("__new_imported",{collaborationModeIds:["domain-guidance","ui-design"]});
 expect(reopened.readCache("__new_imported")?.collaborationModesLocked).toBe(true);
});

it("keeps output preference independent from the immutable collaboration selection", () => {
  cache.writeCache("session", { collaborationModeIds: ["ui-design"], collaborationModesLocked: true });
  expect(cache.readCache("session")?.outputMode).toBeUndefined();
  cache.writeClientCache("session", { outputMode: "minimal" });
  cache.writeClientCache("session", { outputMode: "standard" });
  expect(cache.readCache("session")).toMatchObject({ collaborationModeIds: ["ui-design"], outputMode: "standard" });
  expect(() => cache.writeClientCache("session", { outputMode: "wrong" as never })).toThrow();
  expect(cache.readCache("session")?.outputMode).toBe("standard");
});

it("ages out orphan composer state without deleting a real imported ID with the same prefix", async () => {
  const dir = path.join(isolated.root, "agent", "sessions", "project");
  fs.mkdirSync(dir, { recursive: true });
  const id = "__new_restored";
  fs.writeFileSync(path.join(dir, "renamed.jsonl"), JSON.stringify({
    type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: "/fixture",
  }) + "\n");
  const now = Date.now();
  for (const sessionId of [id, "__new_orphan", "__new_active"]) cache.writeCache(sessionId, { model: "kept" });
  const old = new Date(now - 25 * 60 * 60 * 1000);
  for (const name of [id, "__new_orphan"])
    fs.utimesSync(path.join(isolated.root, "session-cache", name + ".json"), old, old);
  expect(await cache.cleanupOrphanCaches(now)).toBe(1);
  expect(cache.readCache(id)?.model).toBe("kept");
  expect(cache.readCache("__new_active")?.model).toBe("kept");
  expect(cache.readCache("__new_orphan")).toBeNull();
});
