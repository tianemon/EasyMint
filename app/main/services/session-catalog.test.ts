import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { sidebarSessions } from "./session-catalog";
import * as preview from "./session-preview";

let project: string, dir: string;
beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "em-rows-"));
  dir = path.join(project, "sessions");
  mkdirSync(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(project, { recursive: true, force: true });
});

function write(id: string, text = id, location = dir) {
  const file = path.join(location, id + ".jsonl");
  const timestamp = new Date(1000).toISOString();
  writeFileSync(
    file,
    [
      { type: "session", version: 3, cwd: project, id, timestamp },
      {
        type: "message",
        id: "1",
        parentId: null,
        timestamp,
        message: { role: "user", timestamp: 1000, content: text },
      },
    ]
      .map((i) => JSON.stringify(i))
      .join("\n") + "\n",
  );
  return file;
}
it("matches Pi list fields and preserves the original branch and bytes", async () => {
  const manager = SessionManager.create(project, dir);
  const root = manager.appendMessage({
    role: "user",
    content: [
      { type: "text", text: "first" },
      { type: "text", text: "line" },
    ],
    timestamp: 1234,
  });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "withdrawn" }],
    timestamp: 3210,
    stopReason: "stop",
  } as never);
  manager.branch(root);
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "**valid**" }],
    timestamp: 7654,
    stopReason: "stop",
  } as never);
  manager.appendSessionInfo("title");
  const file = manager.getSessionFile()!;
  const bytes = readFileSync(file);
  const native = await SessionManager.list(project, dir);
  const [row] = await sidebarSessions(project, dir);
  expect(row).toMatchObject({
    id: native[0].id,
    created: native[0].created,
    modified: native[0].modified,
    name: native[0].name,
    firstMessage: native[0].firstMessage,
    messageCount: native[0].messageCount,
    preview: "valid",
  });
  expect(row).not.toHaveProperty("allMessagesText");
  expect(JSON.stringify(row)).not.toContain("withdrawn");
  expect(readFileSync(file)).toEqual(bytes);
  expect(SessionManager.open(file, dir, project).getLeafId()).toEqual(manager.getLeafId());
});
it("shares discovery and only rescans the changed record across the old 256-row boundary", async () => {
  const spy = vi.spyOn(preview, "scanSidebarSession");
  const files = Array.from({ length: 260 }, (_, i) => write("s" + i));
  const [a, b] = await Promise.all([sidebarSessions(project, dir), sidebarSessions(project, dir, "s10")]);
  expect(a).toHaveLength(260);
  expect(b).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(260);
  spy.mockClear();
  await sidebarSessions(project, dir);
  await sidebarSessions(project, dir, "s1");
  expect(spy).not.toHaveBeenCalled();
  appendFileSync(
    files[10],
    JSON.stringify({
      type: "message",
      id: "2",
      parentId: "1",
      message: { role: "assistant", timestamp: 5432, content: "updated" },
    }) + "\n",
  );
  const updated = await sidebarSessions(project, dir, "s10");
  expect(updated[0]?.preview).toBe("updated");
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await sidebarSessions(project, dir))[0]?.id).toBe("s10");
  expect(spy).toHaveBeenCalledTimes(1);
});
it("invalidates same-size replacements, duplicate IDs, deletes and a swapped directory", async () => {
  const file = write("first", "original");
  const when = statSync(file);
  expect((await sidebarSessions(project, dir))[0].preview).toBe("original");
  const next = write("first", "replaced");
  utimesSync(next, when.atime, when.mtime);
  expect((await sidebarSessions(project, dir, "first"))[0].preview).toBe("replaced");
  copyFileSync(file, path.join(dir, "another.jsonl"));
  expect(await sidebarSessions(project, dir, "first")).toHaveLength(2);
  rmSync(file);
  expect(await sidebarSessions(project, dir, "first")).toHaveLength(1);
  renameSync(dir, dir + "-old");
  mkdirSync(dir);
  write("second");
  expect(await sidebarSessions(project, dir, "first")).toHaveLength(0);
  expect((await sidebarSessions(project, dir))[0].id).toBe("second");
});

it("does not hide a creation event behind an older directory scan", async () => {
  write("old");
  const scan = preview.scanSidebarSession;
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const spy = vi.spyOn(preview, "scanSidebarSession").mockImplementationOnce(async (file) => {
    entered();
    await gate;
    return scan(file);
  });
  const initial = sidebarSessions(project, dir);
  await started;
  write("fresh");
  const refresh = sidebarSessions(project, dir);
  const target = sidebarSessions(project, dir, "fresh");
  resume();
  await initial;
  expect((await refresh).map((row) => row.id).sort()).toEqual(["fresh", "old"]);
  expect((await target)[0]?.id).toBe("fresh");
  expect(spy).toHaveBeenCalledTimes(2);
});
