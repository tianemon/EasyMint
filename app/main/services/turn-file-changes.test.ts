import { setWorkspaceLookup } from "./workspace-paths";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { createGuardedFileTool } from "./permission/structured-file-tools";
import { wrapToolWithPermission } from "./permission/wrap-tool";
import { projectRuleRevision } from "./project-rule-files";
import { applyTurnFileChanges, beginDelegatedFileChanges, beginTurnFileChanges, finishDelegatedFileChanges, getTurnFileChangeDetails, listTurnFileChanges, observeTurnFileWrite, observeTurnPatchCommand } from "./turn-file-changes";
import { listTurnChangeLocations, writeTurnChangeJournal } from "./turn-file-change-store";

let root: string;
class Manager {
  entries: Array<{ type: string; customType: string; data: unknown }> = [];
  private readonly file = path.join(root, "parent.jsonl");
  constructor() { fs.writeFileSync(this.file, ""); }
  getSessionId() { return "parent"; }
  getSessionFile() { return this.file; }
  getBranch() { return [...["assistant-entry", "anchor", "origin", "unrelated"].map(id => ({ type: "message", id })), ...this.entries]; }
  appendCustomEntry(customType: string, data: unknown) {
    this.entries.push({ type: "custom", customType, data });
    return String(this.entries.length);
  }
}
beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-changes-"))); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe("per-turn file changes", () => {
  it("undo across folders requires the original grant even after re-adding the same path", async () => {
    const primary = path.join(root, "desktop"), cwd = path.join(root, "mobile");
    fs.mkdirSync(primary); fs.mkdirSync(cwd);
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, primary);
    try {
      setWorkspaceLookup(() => [{ id: "initial", cwd }]);
      const file = path.join(cwd, "index.txt");
      const finish = running.run.observe(file)!;
      fs.writeFileSync(file, "ok");
      finish(true);
      await running.run.commit(manager, "anchor");
      const id = running.run.id;
      await applyTurnFileChanges(manager, primary, id, "undo", () => {});
      expect(fs.existsSync(file)).toBe(false);
      await applyTurnFileChanges(manager, primary, id, "redo", () => {});
      for (const grants of [[], [{ id: "second", cwd }]]) {
        setWorkspaceLookup(() => grants);
        await expect(applyTurnFileChanges(manager, primary, id, "undo", () => {})).rejects.toThrow();
        expect(fs.readFileSync(file, "utf8")).toBe("ok");
      }
    } finally { running.release(); setWorkspaceLookup(() => []); }
  });

  it("records net changes, and undoes and reapplies a new file", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "created.txt");
    let finish = running.run.observe(file)!;
    fs.writeFileSync(file, "one\ntwo\n");
    finish();
    finish = running.run.observe(file)!;
    fs.writeFileSync(file, "one\nthree\n");
    finish();
    expect(await running.run.commit(manager, "assistant-entry")).toBe(true);
    running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files).toMatchObject([{ path: "created.txt", added: 2, removed: 0, state: "applied", hasDiff: true }]);
    expect(JSON.stringify(record)).not.toContain("three");
    expect(getTurnFileChangeDetails(manager, record.id)[0]?.diff).toContain("+three");
    await applyTurnFileChanges(manager, root, record.id, "undo", () => {});
    expect(fs.existsSync(file)).toBe(false);
    expect(listTurnFileChanges(manager)[0]!.files[0]!.state).toBe("reverted");
    await applyTurnFileChanges(manager, root, record.id, "redo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("one\nthree\n");
  });

  it("preserves original bytes and rejects a conflict before touching other files", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const first = path.join(root, "a.txt"), second = path.join(root, "b.txt");
    fs.writeFileSync(first, "\uFEFFold\r\n");
    fs.writeFileSync(second, "before\n");
    let finish = running.run.observe(first)!;
    fs.writeFileSync(first, "\uFEFFnew\r\n"); finish();
    finish = running.run.observe(second)!;
    fs.writeFileSync(second, "after\n"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    fs.writeFileSync(second, "someone else\n");
    await expect(applyTurnFileChanges(manager, root, id, "undo", () => {})).rejects.toThrow("b.txt");
    expect(fs.readFileSync(first, "utf8")).toBe("\uFEFFnew\r\n");
    fs.writeFileSync(second, "after\n");
    await applyTurnFileChanges(manager, root, id, "undo", () => {});
    expect(fs.readFileSync(first, "utf8")).toBe("\uFEFFold\r\n");
    expect(fs.readFileSync(second, "utf8")).toBe("before\n");
  });

  it("stores a small patch instead of duplicating unchanged file contents", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "large-source.txt");
    const original = Array.from({ length: 2000 }, (_, index) => `unchanged line ${index} with some source content\n`).join("");
    fs.writeFileSync(file, original);
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, original.replace("unchanged line 999", "changed line 999")); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const [location] = listTurnChangeLocations(manager.getSessionFile(), Date.now());
    expect(fs.statSync(location!.file).size).toBeLessThan(Buffer.byteLength(original) / 10);
    expect(manager.entries).toEqual([]);
    const id = listTurnFileChanges(manager)[0]!.id;
    await applyTurnFileChanges(manager, root, id, "undo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it("restores a file without a final newline in both directions", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "no-newline.txt");
    fs.writeFileSync(file, "before");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, "after"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    await applyTurnFileChanges(manager, root, id, "undo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("before");
    await applyTurnFileChanges(manager, root, id, "redo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("after");
  });

  it("restores and reapplies a recorded deletion", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "deleted.txt");
    fs.writeFileSync(file, "original\n");
    const finish = running.run.observe(file)!;
    fs.unlinkSync(file); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files).toMatchObject([{ added: 0, removed: 1 }]);
    await applyTurnFileChanges(manager, root, record.id, "undo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("original\n");
    await applyTurnFileChanges(manager, root, record.id, "redo", () => {});
    expect(fs.existsSync(file)).toBe(false);
  });

  it("restores both paths of a recorded move", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const from = path.join(root, "old.txt"), to = path.join(root, "new.txt");
    fs.writeFileSync(from, "content\n");
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: old.txt\n*** Move to: new.txt\n@@\n content\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.renameSync(from, to); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files.map(file => file.path).sort()).toEqual(["new.txt", "old.txt"]);
    await applyTurnFileChanges(manager, root, record.id, "undo", () => {});
    expect(fs.readFileSync(from, "utf8")).toBe("content\n");
    expect(fs.existsSync(to)).toBe(false);
    await applyTurnFileChanges(manager, root, record.id, "redo", () => {});
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.readFileSync(to, "utf8")).toBe("content\n");
  });

  it("does not reapply over a file created after undo", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "new.txt");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, "agent\n"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    await applyTurnFileChanges(manager, root, id, "undo", () => {});
    fs.writeFileSync(file, "user\n");
    await expect(applyTurnFileChanges(manager, root, id, "redo", () => {})).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("user\n");
  });

  it("invalidates project rule state after undo and reapply", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "AGENTS.md");
    fs.writeFileSync(file, "before\n");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, "after\n"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    const before = projectRuleRevision(root);
    await applyTurnFileChanges(manager, root, id, "undo", () => {});
    const afterUndo = projectRuleRevision(root);
    expect(afterUndo).toBeGreaterThan(before);
    await applyTurnFileChanges(manager, root, id, "redo", () => {});
    expect(projectRuleRevision(root)).toBeGreaterThan(afterUndo);
  });

  it("does not claim a guarded write if the final content differs from the tool output", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "raced.txt");
    fs.writeFileSync(file, "before\n");
    const finish = running.run.observe(file, "agent\n")!;
    fs.writeFileSync(file, "someone else\n"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files[0]!.unavailable).toBe(true);
  });

  it("marks overlapping writes as unsafe to restore", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "overlap.txt");
    fs.writeFileSync(file, "before");
    const a = running.run.observe(file)!;
    const b = running.run.observe(file)!;
    fs.writeFileSync(file, "after");
    a(); b();
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]!.unavailable).toBe(true);
    await expect(applyTurnFileChanges(manager, root, record.id, "undo", () => {})).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("after");
  });

  it("captures a guarded Pi write under its parent session", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const { createWriteToolDefinition } = await import("@earendil-works/pi-coding-agent");
    const write = createGuardedFileTool(createWriteToolDefinition, root, async () => ({ behavior: "allow" }), "parent");
    const context = { cwd: root, sessionManager: { getSessionId: () => "child" } } as unknown as ExtensionToolContext;
    await write.execute("write", { path: "child.txt", content: "from child\n" }, undefined, undefined, context);
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files).toMatchObject([{ path: "child.txt", added: 1, removed: 0 }]);
  });

  it("merges a completed child into the original parent turn while it is still active", async () => {
    const manager = new Manager();
    const parent = beginTurnFileChanges(manager, root);
    expect(beginDelegatedFileChanges("parent", "delegation-early")).toBe(true);
    const file = path.join(root, "child-early.txt");
    const finish = observeTurnFileWrite("child", "delegation-early", file, "child\n")!;
    fs.writeFileSync(file, "child\n"); finish(true);
    expect(finishDelegatedFileChanges("delegation-early")).toBeUndefined();
    await parent.run.commit(manager, "origin"); parent.release();
    expect(listTurnFileChanges(manager)[0]).toMatchObject({ anchorEntryId: "origin", files: [{ path: "child-early.txt", added: 1 }] });
  });

  it("keeps a late child out of a newer unrelated parent turn", async () => {
    const manager = new Manager();
    const parent = beginTurnFileChanges(manager, root);
    expect(beginDelegatedFileChanges("parent", "delegation-late")).toBe(true);
    expect(await parent.run.commit(manager, "origin")).toBe(false);
    parent.release();
    const unrelated = beginTurnFileChanges(manager, root);
    const file = path.join(root, "child-late.txt");
    const finish = observeTurnFileWrite("child", "delegation-late", file, "child\n")!;
    fs.writeFileSync(file, "child\n"); finish(true);
    const late = finishDelegatedFileChanges("delegation-late")!;
    expect(await unrelated.run.commit(manager, "unrelated")).toBe(false);
    unrelated.release();
    expect(late.anchorEntryId).toBe("origin");
    await late.run.commit(manager, late.anchorEntryId, "delegated");
    expect(listTurnFileChanges(manager)).toMatchObject([{ anchorEntryId: "origin", source: "delegated", files: [{ path: "child-late.txt", added: 1 }] }]);
  });

  it("recognizes a standalone apply_patch heredoc without treating arbitrary shell as a patch", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    expect(observeTurnPatchCommand("parent", undefined, root, "python3 edit.py")).toBeUndefined();
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: shell.txt\n+hello\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.writeFileSync(path.join(root, "shell.txt"), "hello\n");
    finish();
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files).toMatchObject([{ path: "shell.txt", added: 1, removed: 0 }]);
  });

  it("recognizes a literal PowerShell patch pipeline", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const command = "@'\n*** Begin Patch\n*** Add File: windows.txt\n+hello\n*** End Patch\n'@ | apply_patch";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.writeFileSync(path.join(root, "windows.txt"), "hello\n"); finish();
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files).toMatchObject([{ path: "windows.txt", added: 1, removed: 0 }]);
  });

  it("does not attribute or undo an unrelated edit made during a shell patch", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "concurrent.txt");
    fs.writeFileSync(file, "agent before\nuser before\n");
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: concurrent.txt\n@@\n-agent before\n+agent after\n user changed\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.writeFileSync(file, "agent before\nuser changed\n");
    fs.writeFileSync(file, "agent after\nuser changed\n");
    finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]).toMatchObject({ path: "concurrent.txt", unavailable: true, added: null, removed: null });
    await expect(applyTurnFileChanges(manager, root, record.id, "undo", () => {})).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("agent after\nuser changed\n");
  });

  it("does not undo an unrelated line reorder with matching added and removed lines", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "reordered.txt");
    fs.writeFileSync(file, "A\nB\n");
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: reordered.txt\n@@\n-B\n+C\n A\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.writeFileSync(file, "B\nA\n");
    fs.writeFileSync(file, "C\nA\n");
    finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]).toMatchObject({ path: "reordered.txt", unavailable: true, added: null, removed: null });
    await expect(applyTurnFileChanges(manager, root, record.id, "undo", () => {})).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("C\nA\n");
  });

  it("still restores a normal shell patch whose declared changes match", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "normal.txt");
    fs.writeFileSync(file, "before\ncontext\n");
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: normal.txt\n@@\n-before\n+after\n context\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.writeFileSync(file, "after\ncontext\n"); finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]).toMatchObject({ added: 1, removed: 1 });
    expect(record.files[0]!.unavailable).toBeUndefined();
    await applyTurnFileChanges(manager, root, record.id, "undo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("before\ncontext\n");
  });

  it("shows a shell deletion without offering an unsafe undo", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "removed.txt");
    fs.writeFileSync(file, "before\n");
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Delete File: removed.txt\n*** End Patch\nPATCH";
    const finish = observeTurnPatchCommand("parent", undefined, root, command)!;
    fs.unlinkSync(file); finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]).toMatchObject({ path: "removed.txt", added: 0, removed: 1, unavailable: true });
    await expect(applyTurnFileChanges(manager, root, record.id, "undo", () => {})).rejects.toThrow();
  });

  it("records a shell patch even when the command fails after writing", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: shell.txt\n+hello\n*** End Patch\nPATCH";
    const tool = wrapToolWithPermission({
      name: "bash",
      async execute(..._args: unknown[]) { fs.writeFileSync(path.join(root, "shell.txt"), "hello\n"); throw new Error("failed after write"); },
    }, { canUseTool: async () => ({ behavior: "allow" }) });
    await expect(tool.execute("call", { command }, undefined, undefined, { cwd: root, sessionManager: manager })).rejects.toThrow();
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files).toMatchObject([{ path: "shell.txt", added: 1, removed: 0 }]);
  });

  it("counts and restores a generated file with hundreds of added lines", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "report.txt");
    const contents = Array.from({ length: 512 }, (_, index) => `Row ${index + 1}\n`).join("");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, contents); finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const record = listTurnFileChanges(manager)[0]!;
    expect(record.files[0]).toMatchObject({ added: 512, removed: 0 });
    await applyTurnFileChanges(manager, root, record.id, "undo", () => {});
    await applyTurnFileChanges(manager, root, record.id, "redo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });

  it("shows an unavailable record instead of saving an oversized version", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "large.txt");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, "x".repeat(2 * 1024 * 1024 + 1)); finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    expect(listTurnFileChanges(manager)[0]!.files).toMatchObject([{ path: "large.txt", added: null, removed: null, unavailable: true }]);
    expect(getTurnFileChangeDetails(manager, listTurnFileChanges(manager)[0]!.id)).toEqual([]);
  });

  it("persists records and undo state with the session, without putting snapshots in model context", async () => {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const manager = SessionManager.create(root, path.join(root, "sessions"));
    manager.appendMessage({ role: "user", content: [{ type: "text", text: "change it" }], timestamp: Date.now() });
    const anchor = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "done" }],
      api: "openai-responses", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "saved.txt");
    const finish = running.run.observe(file)!;
    fs.writeFileSync(file, "saved content\n"); finish();
    await running.run.commit(manager, anchor); running.release();
    const sessionFile = manager.getSessionFile()!;
    expect(fs.readFileSync(sessionFile, "utf8")).not.toContain("em-turn-file-change");
    const reopened = SessionManager.open(sessionFile);
    const record = listTurnFileChanges(reopened)[0]!;
    expect(record.anchorEntryId).toBe(anchor);
    expect(JSON.stringify(reopened.buildSessionContext().messages)).not.toContain("saved content");
    await applyTurnFileChanges(reopened, root, record.id, "undo", () => {});
    expect(listTurnFileChanges(SessionManager.open(sessionFile))[0]!.files[0]!.state).toBe("reverted");
  });

  it("recovers redo after the final session journal write fails", async () => {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const manager = SessionManager.create(root, path.join(root, "sessions"));
    const anchor = manager.appendMessage({ role: "user", content: [{ type: "text", text: "change" }], timestamp: Date.now() });
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "created.txt"), finish = running.run.observe(file)!;
    fs.writeFileSync(file, "created\n"); finish(true);
    await running.run.commit(manager, anchor); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    const rename = fs.renameSync;
    let writes = 0;
    const mock = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith(".emchange.state") && ++writes === 2) throw new Error("fixture journal failure");
      rename(from, to);
    });
    try {
      await expect(applyTurnFileChanges(manager, root, id, "undo", () => {})).rejects.toThrow("fixture journal failure");
    } finally { mock.mockRestore(); }
    expect(fs.existsSync(file)).toBe(false);
    const reopened = SessionManager.open(manager.getSessionFile()!);
    expect(listTurnFileChanges(reopened, root)[0]!.files[0]!.state).toBe("reverted");
    await applyTurnFileChanges(reopened, root, id, "redo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("created\n");
    expect(listTurnFileChanges(reopened, root)[0]!.files[0]!.state).toBe("applied");
  });

  it("disables a pending restoration if the file no longer matches either recorded version", async () => {
    const manager = new Manager();
    const running = beginTurnFileChanges(manager, root);
    const file = path.join(root, "pending.txt"), finish = running.run.observe(file)!;
    fs.writeFileSync(file, "created\n"); finish(true);
    await running.run.commit(manager, "anchor"); running.release();
    const id = listTurnFileChanges(manager)[0]!.id;
    const [location] = listTurnChangeLocations(manager.getSessionFile(), Date.now(), id);
    writeTurnChangeJournal(location!, new Map([["pending.txt", { state: "reverted", phase: "pending" }]]));
    fs.writeFileSync(file, "someone else\n");
    expect(listTurnFileChanges(manager, root)[0]!.files[0]!.unavailable).toBe(true);
    await expect(applyTurnFileChanges(manager, root, id, "undo", () => {})).rejects.toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("someone else\n");
  });
});
