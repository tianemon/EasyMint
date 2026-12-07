import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { structuredPatch } from "diff";
import { migrationService, type MigrationManifest } from "./migration-service";
import { broadcast } from "./ipc-broadcast";
import { LEGACY_TURN_CHANGE, listTurnChangeLocations, saveTurnChange, turnChangeDirectory, writeTurnChangeJournal } from "./turn-file-change-store";
import { applyTurnFileChanges, beginTurnFileChanges, listTurnFileChanges } from "./turn-file-changes";

const fixture = vi.hoisted(() => ({ receiver: "" }));
vi.mock("./network-service", async () => {
  const { EventEmitter } = await import("node:events");
  return { networkService: Object.assign(new EventEmitter(), { sendToDevice: vi.fn() }) };
});
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./pi-session", () => ({ tryGetPiSessionDir: vi.fn() }));
vi.mock("./pi-session-dir", () => ({ ensureSessionManagerClass: async () => {}, getPiSessionDir: () => fixture.receiver }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));

// Keep the archive and restore implementation real; no network or user workspace is involved.
const service = migrationService as unknown as {
  handleProtocolMessage(peerId: string, msg: Record<string, unknown>): Promise<void>;
  pending: Map<string, { peerId: string; chunks: Buffer[]; receivedBytes: number; completeArrived?: boolean }>;
  acceptWaiters: Map<string, { peerId: string; resolve: (value: string) => void; timer: ReturnType<typeof setTimeout> }>;
  sentTransfers: Map<string, { peerId: string; projectPath: string; manifest: Pick<MigrationManifest, "fileCount" | "sessionFiles" | "turnChanges"> }>;
  buildZip(files: [], sessionFiles: string[], zipPath: string, sessionDir: string): Promise<NonNullable<MigrationManifest["turnChanges"]>>;
  restoreSessionsFromZip(zipPath: string, projectPath: string, selected: Pick<MigrationManifest, "sessionFiles" | "turnChanges">):
    Promise<{ sessionRestoredCount: number; turnChangesRestored: number; turnChangesExpired: number }>;
};
const temporary: string[] = [];
afterEach(() => {
  service.pending.clear();
  for (const waiter of service.acceptWaiters.values()) clearTimeout(waiter.timer);
  service.acceptWaiters.clear(); service.sentTransfers.clear();
  migrationService.removeAllListeners(); vi.clearAllMocks();
  for (const root of temporary.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
const request = (extra: Record<string, unknown> = {}) => ({
  type: "transfer-request", transferId: "transfer-one", manifest: { projectName: "example", zipSize: 5, sessionFiles: [] }, ...extra,
});

async function transferFixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-transfer-changes-")));
  temporary.push(root);
  const workspace = path.join(root, "sender-project"), target = path.join(root, "receiver-project");
  const sessionDir = path.join(root, "src-sessions");
  fixture.receiver = path.join(root, "dst-sessions");
  fs.mkdirSync(workspace); fs.mkdirSync(target);
  const manager = SessionManager.create(workspace, sessionDir);
  const anchor = manager.appendMessage({ role: "user", content: [{ type: "text", text: "change the project" }], timestamp: Date.now() });
  const projectFile = path.join(workspace, "notes.txt");
  const recording = beginTurnFileChanges(manager, workspace);
  try {
    const finish = recording.run.observe(projectFile)!;
    fs.writeFileSync(projectFile, "project changes\r\n");
    finish(true);
    await recording.run.commit(manager, anchor);
  } finally { recording.release(); }
  const sessionFile = manager.getSessionFile()!;
  return { root, workspace, target, sessionDir, manager, sessionFile, name: path.basename(sessionFile),
    id: listTurnFileChanges(manager)[0]!.id };
}

describe("migration of per-turn file changes", () => {
  it("moves a selected session and its unexpired patch and journal, preserving redo after import", async () => {
    const f = await transferFixture();
    const legacy = SessionManager.create(f.workspace, f.sessionDir);
    const legacyAnchor = legacy.appendMessage({ role: "user", content: [{ type: "text", text: "old format" }], timestamp: Date.now() });
    legacy.appendCustomEntry(LEGACY_TURN_CHANGE, { id: randomUUID(), anchorEntryId: legacyAnchor, files: [{ path: "legacy.txt", added: 1, removed: 0 }] });
    const [location] = listTurnChangeLocations(f.sessionFile, Date.now(), f.id);
    const unjournaled = path.join(f.root, "before-undo.zip");
    const unjournaledEntries = await service.buildZip([], [f.name], unjournaled, f.sessionDir);
    await applyTurnFileChanges(f.manager, f.workspace, f.id, "undo", () => {});
    const names = [f.name, path.basename(legacy.getSessionFile()!)];
    const zip = path.join(f.root, "with-undo.zip");
    const turnChanges = await service.buildZip([], names, zip, f.sessionDir);
    await service.restoreSessionsFromZip(zip, f.target, { sessionFiles: names, turnChanges });
    const restoredFile = path.join(fixture.receiver, f.name);
    const restored = SessionManager.open(restoredFile);
    const rows = listTurnFileChanges(restored, f.target);
    expect(rows).toMatchObject([{ id: f.id, expiresAt: location!.expiresAt, files: [{ path: "notes.txt", state: "reverted" }] }]);
    expect(listTurnFileChanges(SessionManager.open(path.join(fixture.receiver, names[1]!)))).toMatchObject([{ files: [{ path: "legacy.txt" }] }]);
    await applyTurnFileChanges(restored, f.target, f.id, "redo", () => {});
    expect(fs.readFileSync(path.join(f.target, "notes.txt"), "utf8")).toBe("project changes\r\n");

    // A sender without a journal for this record must not inherit a previous import's journal.
    await service.restoreSessionsFromZip(unjournaled, f.target, { sessionFiles: [f.name], turnChanges: unjournaledEntries });
    expect(fs.readdirSync(turnChangeDirectory(restoredFile))).toEqual([path.basename(location!.file)]);
  });

  it("rejects a missing declared journal before restoring any sessions", async () => {
    const f = await transferFixture();
    const zip = path.join(f.root, "incomplete.zip");
    const turnChanges = await service.buildZip([], [f.name], zip, f.sessionDir);
    expect(turnChanges).toHaveLength(1);
    await expect(service.restoreSessionsFromZip(zip, f.target, {
      sessionFiles: [f.name], turnChanges: [{ ...turnChanges[0]!, hasJournal: true }],
    })).rejects.toThrow("文件变更记录缺失");
    expect(fs.existsSync(path.join(fixture.receiver, f.name))).toBe(false);
  });

  it("reapplies a Windows record inside the intended directory on the receiving platform", async () => {
    const f = await transferFixture();
    const windows = SessionManager.create(f.workspace, f.sessionDir);
    const anchor = windows.appendMessage({ role: "user", content: [{ type: "text", text: "Windows edit" }], timestamp: Date.now() });
    const sessionFile = windows.getSessionFile()!, sessionFiles = [path.basename(sessionFile)];
    const id = randomUUID(), windowsPath = path.win32.join("src", "notes.txt"), contents = "nested file\r\n";
    await saveTurnChange(sessionFile, { id, anchorEntryId: anchor, files: [{
      path: windowsPath, added: 1, removed: 0, before: null, after: { hash: createHash("sha256").update(contents).digest("hex"), mode: 0o666 },
      patch: structuredPatch(windowsPath, windowsPath, "", contents),
    }] });
    const [location] = listTurnChangeLocations(sessionFile, Date.now(), id);
    writeTurnChangeJournal(location!, new Map([[windowsPath, { state: "reverted", phase: "committed" }]]));
    const zip = path.join(f.root, "windows.zip");
    const turnChanges = (await service.buildZip([], sessionFiles, zip, f.sessionDir)).map(row => ({ ...row, sourceWindows: true }));
    await service.restoreSessionsFromZip(zip, f.target, { sessionFiles, turnChanges });
    await service.restoreSessionsFromZip(zip, f.target, { sessionFiles, turnChanges });
    const restored = SessionManager.open(path.join(fixture.receiver, sessionFiles[0]!));
    const targetFile = path.join(f.target, "src", "notes.txt");
    expect(listTurnFileChanges(restored, f.target)).toMatchObject([{ id, expiresAt: location!.expiresAt,
      files: [{ path: path.join("src", "notes.txt"), state: "reverted" }] }]);
    await applyTurnFileChanges(restored, f.target, id, "redo", () => {});
    expect(fs.readFileSync(targetFile, "utf8")).toBe(contents);
    if (process.platform !== "win32") {
      expect(fs.existsSync(path.join(f.target, windowsPath))).toBe(false);
      expect(fs.statSync(targetFile).mode & 0o777).toBe(0o666 & ~process.umask());
    }
    await applyTurnFileChanges(restored, f.target, id, "undo", () => {});
    expect(fs.existsSync(targetFile)).toBe(false);
  });

  it("does not revive a record that expires during transfer", async () => {
    const f = await transferFixture();
    const zip = path.join(f.root, "expired-in-transit.zip");
    const turnChanges = await service.buildZip([], [f.name], zip, f.sessionDir);
    const [location] = listTurnChangeLocations(f.sessionFile, Date.now(), f.id);
    const clock = vi.spyOn(Date, "now").mockReturnValue(location!.expiresAt + 1);
    try {
      await expect(service.restoreSessionsFromZip(zip, f.target, { sessionFiles: [f.name], turnChanges })).resolves.toEqual({
        sessionRestoredCount: 1, turnChangesRestored: 0, turnChangesExpired: 1,
      });
      const restoredFile = path.join(fixture.receiver, f.name);
      expect(fs.existsSync(restoredFile)).toBe(true);
      expect(fs.existsSync(turnChangeDirectory(restoredFile))).toBe(false);
      const afterExpiry = path.join(f.root, "packed-after-expiry.zip");
      await expect(service.buildZip([], [f.name], afterExpiry, f.sessionDir)).resolves.toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it("requires recipient support before sending sidecars and rejects a success receipt without their counts", async () => {
    const transferId = "with-change-records";
    const manifest = { fileCount: 1, sessionFiles: ["a.jsonl"], turnChanges: [{
      sessionFile: "a.jsonl", record: "record.emchange", hasJournal: true, sourceWindows: false,
    }] };
    const sent = { peerId: "owner", projectPath: "/project", manifest };
    service.sentTransfers.set(transferId, sent);
    const settle = vi.fn();
    const wait = () => service.acceptWaiters.set(transferId, { peerId: "owner", resolve: settle, timer: setTimeout(() => {}, 30000) });
    wait();
    await service.handleProtocolMessage("owner", { type: "transfer-accept", transferId });
    expect(settle).toHaveBeenLastCalledWith("unsupported");
    wait();
    await service.handleProtocolMessage("owner", { type: "transfer-accept", transferId, turnChangesVersion: 2 });
    expect(settle).toHaveBeenLastCalledWith("accepted");
    const failed = vi.fn(), done = vi.fn();
    migrationService.on("failed", failed).on("done", done);
    const receipt = { type: "transfer-done", transferId, restoredCount: 1, sessionRestoredCount: 1 };
    await service.handleProtocolMessage("owner", receipt);
    expect(failed).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    service.sentTransfers.set(transferId, sent);
    await service.handleProtocolMessage("owner", { ...receipt, turnChangesRestored: 0, turnChangesExpired: 1 });
    expect(done).toHaveBeenCalledOnce();
  });
});

describe("migration transfer ownership", () => {
  it("takes sender identity from the authenticated channel, ignoring payload fromId", async () => {
    await service.handleProtocolMessage("owner", request({ fromId: "other" }));
    expect(service.pending.get("transfer-one")?.peerId).toBe("owner");
  });

  it("does not replace an existing request or discard its received chunks", async () => {
    await service.handleProtocolMessage("owner", request());
    migrationService.handleChunk("owner", { transferId: "transfer-one", index: 0, data: Buffer.from("hello").toString("base64") });
    const pending = service.pending.get("transfer-one");
    await service.handleProtocolMessage("other", request());
    await service.handleProtocolMessage("owner", request());
    expect(service.pending.get("transfer-one")).toBe(pending);
    expect(pending?.receivedBytes).toBe(5);
  });

  it("ignores another device's chunks and completion but accepts the owner's messages", async () => {
    await service.handleProtocolMessage("owner", request());
    migrationService.handleChunk("other", { transferId: "transfer-one", index: 0, data: "YQ==" });
    await migrationService.completeTransfer("other", { transferId: "transfer-one" });
    const pending = service.pending.get("transfer-one")!;
    expect(pending.chunks).toEqual([]); expect(pending.receivedBytes).toBe(0);
    expect(pending.completeArrived).toBeUndefined();
    migrationService.handleChunk("owner", { transferId: "transfer-one", index: 0, data: "YQ==" });
    await migrationService.completeTransfer("owner", { transferId: "transfer-one" });
    expect(pending.chunks[0]?.toString()).toBe("a");
    expect(pending.completeArrived).toBe(true);
  });

  it.each(["transfer-accept", "transfer-reject"])("only the intended recipient can answer %s", async type => {
    const resolve = vi.fn();
    service.acceptWaiters.set("transfer-one", { peerId: "owner", resolve, timer: setTimeout(() => {}, 30000) });
    await service.handleProtocolMessage("other", { type, transferId: "transfer-one" });
    expect(resolve).not.toHaveBeenCalled();
    await service.handleProtocolMessage("owner", { type, transferId: "transfer-one" });
    expect(resolve).toHaveBeenCalledWith(type === "transfer-accept" ? "accepted" : "rejected");
  });

  it.each(["transfer-done", "transfer-failed"])("checks the recipient of %s and keeps event identity authoritative", async type => {
    const listener = vi.fn();
    migrationService.on(type === "transfer-done" ? "done" : "failed", listener);
    service.sentTransfers.set("transfer-one", { peerId: "owner", projectPath: "/expected-project", manifest: { fileCount: 1, sessionFiles: [] } });
    const msg = { type, transferId: "transfer-one", restoredCount: 1, peerId: "spoof", projectPath: "/spoof" };
    await service.handleProtocolMessage("other", msg);
    expect(listener).not.toHaveBeenCalled();
    await service.handleProtocolMessage("owner", msg);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ peerId: "owner", projectPath: "/expected-project" }));
    expect(service.sentTransfers.has("transfer-one")).toBe(false);
    await service.handleProtocolMessage("owner", msg);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("settles the handshake when the intended recipient reports failure before acceptance", async () => {
    const resolve = vi.fn();
    service.acceptWaiters.set("transfer-one", { peerId: "owner", resolve, timer: setTimeout(() => {}, 30000) });
    service.sentTransfers.set("transfer-one", { peerId: "owner", projectPath: "/expected-project", manifest: { fileCount: 1, sessionFiles: [] } });
    await service.handleProtocolMessage("owner", { type: "transfer-failed", transferId: "transfer-one", failures: ["receiver failure"] });
    expect(resolve).toHaveBeenCalledWith("rejected");
    expect(service.acceptWaiters.has("transfer-one")).toBe(false);
    expect(service.sentTransfers.has("transfer-one")).toBe(false);
  });
});
