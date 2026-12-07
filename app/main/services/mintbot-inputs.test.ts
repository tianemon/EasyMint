import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { MintBotInputs } from "./mintbot-inputs";

it("preserves each client's identity without admitting inputs from an unbound queue", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-mibo-input-origin-"));
  const file = path.join(root, "inputs.sqlite");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE inputs (
      id TEXT PRIMARY KEY,text TEXT NOT NULL,source TEXT,files TEXT,names TEXT,
      timestamp INTEGER NOT NULL,state TEXT NOT NULL,issue TEXT
    ); INSERT INTO inputs (id,text,files,timestamp,state) VALUES ('old','旧消息','[]',1,'queued');`);
    legacy.close();

    const mac = randomUUID(), win = randomUUID(), generation = randomUUID();
    const inputs = new MintBotInputs(root, generation);
    inputs.accept({ id: "first", clientId: mac, text: "Mac 发出的消息", files: [] });
    inputs.accept({ id: "second", clientId: win, text: "Windows 发出的消息", files: [] });
    const reopened = new MintBotInputs(root, generation);
    expect(reopened.current("old")).toBe(false);
    expect(reopened.claimNext()).toMatchObject({ id: "first", clientId: mac });
    expect(reopened.claimNext()).toMatchObject({ id: "second", clientId: win });
    expect(reopened.claimNext()).toBeUndefined();
    reopened.clearHistory();
    const cleared = new DatabaseSync(file);
    try { expect(cleared.prepare("SELECT client_id FROM inputs WHERE client_id IS NOT NULL").all()).toEqual([]); }
    finally { cleared.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("keeps one copy of a scheduled request through upgrades, repeated execution and clearing", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-mibo-request-ref-"));
  const file = path.join(root, "inputs.sqlite");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE task_authorities (
      id TEXT PRIMARY KEY, generation TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
      text TEXT NOT NULL, source TEXT, timestamp INTEGER NOT NULL
    )`);
    const generation = randomUUID();
    const text = "检查资料并按约定给出结果。".repeat(100);
    const source = { projectId: "em", sessionId: "original" };
    legacy.prepare("INSERT INTO task_authorities VALUES (?,?,?,?,?,?,?)")
      .run("earlier", generation, "plan", "earlier", text, JSON.stringify(source), 123);
    legacy.close();

    const inputs = new MintBotInputs(root, generation);
    inputs.accept({ id: "original", text, source, files: [] });
    const request = { id: "earlier", taskId: "plan", runId: "earlier", originRequestId: "original" };
    expect(inputs.rememberTaskRequest(request)).toMatchObject({ text, source, origin: "chat" });
    inputs.rememberTaskRequest(request);
    inputs.rememberTaskRequest({ id: "later", taskId: "plan", runId: "later", originRequestId: "earlier" });
    const other = new MintBotInputs(root, randomUUID());
    expect(() => other.rememberTaskRequest({ id: "unrelated", taskId: "plan", runId: "unrelated", originRequestId: "original" }))
      .toThrow("找不到原始委托");

    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT text, source, origin_request_id AS origin FROM task_authorities ORDER BY id").all())
      .toEqual([{ text: "", source: null, origin: "original" }, { text: "", source: null, origin: "original" }]);
    db.close();
    const reopened = new MintBotInputs(root, generation);
    expect(reopened.originalRequest("earlier")).toEqual({ text, source, origin: "task", receivedAt: 123 });
    expect(reopened.originalRequest("later")).toMatchObject({ text, source, origin: "task" });
    reopened.clearHistory();
    expect(reopened.originalRequest("earlier")).toBeUndefined();
    expect(reopened.originalRequest("original")).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
