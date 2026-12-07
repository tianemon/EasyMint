import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { structuredPatch } from "diff";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getTurnFileChangeDetails, listTurnFileChanges } from "./turn-file-changes";
import { pruneLegacyTurnChanges, sweepTurnFileChanges } from "./turn-file-change-maintenance";
import {
  LEGACY_TURN_CHANGE, LEGACY_TURN_STATE, TURN_CHANGE_RETENTION_MS, listTurnChangeLocations, readTurnChange,
  saveTurnChange, turnChangeDirectory, writeTurnChangeJournal,
} from "./turn-file-change-store";

let root: string;
beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-retention-"))); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

function createFixture() {
  const workspace = path.join(root, "workspace");
  const sessions = path.join(root, "sessions");
  fs.mkdirSync(workspace);
  const manager = SessionManager.create(workspace, path.join(sessions, "--workspace--"));
  const anchor = manager.appendMessage({ role: "user", content: [{ type: "text", text: "保留的聊天\r\n" }], timestamp: Date.now() });
  return { workspace, sessions, manager, anchor, sessionFile: manager.getSessionFile()! };
}

it("stores a compressed body once, loads details separately and physically purges the expired record and journal", async () => {
  const { workspace, sessions, manager, anchor, sessionFile } = createFixture();
  const originalLog = fs.readFileSync(sessionFile);
  const projectFile = path.join(workspace, "report.txt");
  const contents = Array.from({ length: 5000 }, (_, n) => `row-${n} data emitted by the fixture\n`).join("");
  fs.writeFileSync(projectFile, contents);
  const patch = structuredPatch("report.txt", "report.txt", "", contents);
  const now = Date.now();
  const oldId = randomUUID(), recentId = randomUUID();
  const expiredAt = now - TURN_CHANGE_RETENTION_MS;
  vi.spyOn(Date, "now").mockReturnValueOnce(expiredAt);
  const row = { anchorEntryId: anchor, files: [{ path: "report.txt", added: 5000, removed: 0, patch }] };
  await saveTurnChange(sessionFile, { ...row, id: oldId });
  await saveTurnChange(sessionFile, { ...row, id: recentId });
  const [older] = listTurnChangeLocations(sessionFile, expiredAt, oldId);
  const [recent] = listTurnChangeLocations(sessionFile, now, recentId);
  writeTurnChangeJournal(older!, new Map([["report.txt", { state: "reverted", phase: "committed" }]]));
  expect(fs.existsSync(older!.file + ".state")).toBe(true);
  expect(fs.statSync(recent!.file).size).toBeLessThan(Buffer.byteLength(JSON.stringify(patch)) / 4);
  expect(readTurnChange(recent!).files[0]).toMatchObject({ hasPatch: true });
  expect(readTurnChange(recent!).files[0]!.patch).toBeUndefined();
  expect(getTurnFileChangeDetails(manager, recentId)[0]!.diff).toContain("+row-4999 data emitted by the fixture");
  expect(() => getTurnFileChangeDetails(manager, oldId)).toThrow();

  await sweepTurnFileChanges(sessions, () => true, new AbortController().signal, now);
  expect(fs.readdirSync(turnChangeDirectory(sessionFile))).toEqual([path.basename(recent!.file)]);
  expect(listTurnFileChanges(manager).map(turn => turn.id)).toEqual([recentId]);
  expect(fs.readFileSync(sessionFile)).toEqual(originalLog);
  expect(fs.readFileSync(projectFile, "utf8")).toBe(contents);
});

it("drops old inline payloads and their newer journal entries while preserving current and alternate branches", async () => {
  const { manager, anchor, sessionFile } = createFixture();
  const now = Date.now();
  const oldId = randomUUID(), recentId = randomUUID();
  vi.useFakeTimers({ toFake: ["Date"], now: now - TURN_CHANGE_RETENTION_MS - 1000 });
  try { manager.appendCustomEntry(LEGACY_TURN_CHANGE, { id: oldId, anchorEntryId: anchor, files: [{ path: "expired-secret.txt" }] }); }
  finally { vi.useRealTimers(); }
  const branch = manager.appendMessage({ role: "user", content: [{ type: "text", text: "另一条分支仍可打开" }], timestamp: now });
  manager.appendCustomEntry(LEGACY_TURN_CHANGE, { id: recentId, anchorEntryId: branch, files: [{ path: "recent.txt", added: 1, removed: 0 }] });
  manager.branch(anchor);
  manager.appendCustomEntry(LEGACY_TURN_STATE, { id: oldId, state: "reverted", path: "expired-secret.txt", phase: "committed" });
  const signal = new AbortController().signal;
  const before = fs.readFileSync(sessionFile);

  await pruneLegacyTurnChanges(sessionFile, now, () => false, signal);
  expect(fs.readFileSync(sessionFile)).toEqual(before);
  await pruneLegacyTurnChanges(sessionFile, now, () => true, signal);
  const after = fs.readFileSync(sessionFile, "utf8");
  expect(after).not.toContain(oldId);
  expect(after).not.toContain("expired-secret.txt");
  expect(after).toContain(recentId);
  const reopened = SessionManager.open(sessionFile);
  expect(reopened.getBranch().filter(entry => entry.type === "message").map(entry => entry.id)).toEqual([anchor]);
  const recent = reopened.getEntries().find(entry => entry.type === "custom" && entry.customType === LEGACY_TURN_CHANGE);
  reopened.branch(recent!.id);
  expect(reopened.getBranch().filter(entry => entry.type === "message").map(entry => entry.id)).toEqual([anchor, branch]);
  expect(listTurnFileChanges(reopened)[0]?.id).toBe(recentId);
  expect(fs.readdirSync(path.dirname(sessionFile)).some(name => name.endsWith(".tmp"))).toBe(false);
});

it("skips checked transcripts across starts but reopens due legacy records and newly imported old logs", async () => {
  const { workspace, sessions, sessionFile } = createFixture();
  const sessionDir = path.dirname(sessionFile);
  const legacy = SessionManager.create(workspace, sessionDir);
  const now = Date.now(), due = now + 60_000;
  const anchor = legacy.appendMessage({ role: "user", content: [{ type: "text", text: "legacy edit" }], timestamp: now });
  const changeId = randomUUID();
  vi.useFakeTimers({ toFake: ["Date"], now: due - TURN_CHANGE_RETENTION_MS });
  try { legacy.appendCustomEntry(LEGACY_TURN_CHANGE, { id: changeId, anchorEntryId: anchor, files: [{ path: "legacy.txt" }] }); }
  finally { vi.useRealTimers(); }
  const legacyLog = legacy.getSessionFile()!;
  const recorded = fs.readFileSync(legacyLog, "utf8");
  // Keep the discovery timestamp above the files' millisecond-resolution change times.
  await new Promise(resolve => setTimeout(resolve, 5));

  const reads: string[] = [];
  const open = fs.promises.open.bind(fs.promises);
  const probe = vi.spyOn(fs.promises, "open").mockImplementation(async (...args) => {
    if (typeof args[0] === "string" && args[0].endsWith(".jsonl")) reads.push(args[0]);
    return open(...args);
  });
  const signal = new AbortController().signal;
  try {
    await sweepTurnFileChanges(sessions, () => true, signal, now);
    expect(new Set(reads)).toEqual(new Set([sessionFile, legacyLog]));
    expect(fs.readFileSync(legacyLog, "utf8")).toContain(changeId);
    reads.length = 0;
    // Each call has a fresh in-process state, as after restarting the desktop.
    await sweepTurnFileChanges(sessions, () => true, signal, now);
    expect(reads).toEqual([]);

    const imported = path.join(sessionDir, "imported.jsonl");
    const [header, ...entries] = recorded.split("\n");
    fs.writeFileSync(imported, [JSON.stringify({ ...JSON.parse(header!), id: randomUUID() }), ...entries].join("\n"));
    fs.utimesSync(imported, new Date(1000), new Date(1000));
    await sweepTurnFileChanges(sessions, sid => sid !== legacy.getSessionId(), signal, due + 1);
    expect(new Set(reads)).toEqual(new Set([legacyLog, imported]));
    expect(fs.readFileSync(legacyLog, "utf8")).toContain(changeId);
    expect(fs.readFileSync(imported, "utf8")).not.toContain(changeId);
    reads.length = 0;
    await sweepTurnFileChanges(sessions, () => true, signal, due + 1);
    expect(reads).toContain(legacyLog);
    expect(reads).not.toContain(sessionFile);
    expect(fs.readFileSync(legacyLog, "utf8")).not.toContain(changeId);
  } finally { probe.mockRestore(); }
});
