import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { hashText } from "./codec";
import { readDocument, writeDocument } from "./document-store";
import { legacyMemoryHistoryFile, memoryFile, memoryPath, readMemoryHistory } from "./markdown";
import { textFingerprint } from "./migration-cleanup";
import { migrateLegacyMemory, migrateLegacyProject } from "./migrate-markdown";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it("renames global and closed-project archives and preserves both contents on a retry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-history-name-"));
  roots.push(root);
  const history = memoryFile(root, undefined, true);
  const projectHistory = memoryFile(root, "closed-project", true);
  const legacy = legacyMemoryHistoryFile(history);
  const legacyProject = legacyMemoryHistoryFile(projectHistory);
  const shared = "# MEMORY\r\n\r\n- 之前的共用经验。\r\n";
  const project = "# MEMORY\n\n- 关闭项目的经验。\n";
  const current = "# MEMORY\r\n\r\n- 用户手工写进新文件的说明。\r\n\r\n";
  writeDocument(history, current);
  writeDocument(legacy, shared);
  writeDocument(legacyProject, project);
  expect(readMemoryHistory(history)).toBe(current + "- 之前的共用经验。\r\n");

  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(path.basename(history)).toBe("MEMORY_HISTORY.md");
  expect(path.basename(projectHistory)).toBe("MEMORY_HISTORY.md");
  expect(readDocument(history)).toBe(current + "- 之前的共用经验。\r\n");
  expect(readDocument(projectHistory)).toBe(project);
  expect(readDocument(legacy)).toBeNull();
  expect(readDocument(legacyProject)).toBeNull();
  // Recreate the source left by an interruption after the target was committed.
  writeDocument(legacy, shared);
  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(readDocument(history)).toBe(current + "- 之前的共用经验。\r\n");
  expect(readDocument(legacy)).toBeNull();
});

it("finishes a project checkpoint that points to the old archive before moving it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-old-history-checkpoint-"));
  roots.push(root);
  const project = { id: "project", path: path.join(root, "project") };
  const history = memoryFile(root, project.id, true);
  const legacy = legacyMemoryHistoryFile(history);
  const pending = path.join(path.dirname(history), "legacy-experience-cleanup");
  const content = "# MEMORY\n\n- 项目历史已经落盘。\n";
  writeDocument(legacy, content);
  writeDocument(pending, JSON.stringify({
    before: null, after: hashText(content),
    cleanup: { projectRoot: project.path, outputs: [textFingerprint(root, legacy, content)], sources: [] },
  }));
  migrateLegacyMemory(root);
  expect(readDocument(legacy)).toBe(content);
  expect(readDocument(history)).toBeNull();
  fs.mkdirSync(project.path);
  expect(migrateLegacyProject(root, project)).toBeUndefined();
  expect(readDocument(history)).toBe(content);
  expect(readDocument(legacy)).toBeNull();
  expect(readDocument(pending)).toBeNull();
});

it("migrates scoped facts and historical notes without reactivating expired content or clobbering user prose", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-migrate-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = [
    "# MEMORY", "", "> 用户手工写的段落。", "", "## 记忆",
    "- 全局约定 <!-- memory:global/a r:1 -->",
    '  <!-- memory-meta {"kind":"decision","scope":"global","confidence":"confirmed","lifecycle":"active"} -->',
    "- 项目条件 <!-- memory:project:alpha/b r:1 -->",
    "  详情：只应出现在项目 Alpha。",
    "- 旧计划 <!-- memory:project:alpha/c r:2 -->",
    "", "## 待生效", "- 尚未生效 <!-- memory:global/d r:1 -->", "",
  ].join("\n");
  writeDocument(main, original);
  const deep = path.join(root, "memory", "deep", "2026-11-22", "MEMORY.md");
  writeDocument(deep, "# MEMORY\n\n- 过去的决定 <!-- memory:project:alpha/old!r1 r:1 -->\n");
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("project:alpha/c",
    JSON.stringify({ revision: 2, scope: "project", projectId: "alpha", confidence: "confirmed", lifecycle: "active", expiresAt: 1 }));
  database.close();
  writeDocument(memoryFile(root, "alpha"), "# MEMORY\n\n项目里的人工补充。\n");
  migrateLegacyMemory(root);
  const active = readDocument(main)!;
  expect(active).toContain("> 用户手工写的段落。");
  expect(active).toContain("- 全局约定");
  expect(active).not.toMatch(/项目条件|尚未生效|<!-- memory/u);
  expect(readDocument(memoryFile(root, "alpha"))).toContain("项目里的人工补充。\n\n- 项目条件");
  expect(readDocument(memoryFile(root, "alpha", true))).toContain("- 旧计划");
  expect(readDocument(memoryFile(root, "alpha", true))).toContain("已过期的旧记忆");
  expect(readDocument(memoryFile(root, "alpha", true))).toContain("- 过去的决定");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("- 尚未生效");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("尚未生效的旧记忆");
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(false);
  expect(fs.existsSync(memoryPath(root, "memory.sqlite"))).toBe(false);
  expect(fs.existsSync(deep)).toBe(false);
  migrateLegacyMemory(root);
  expect(readDocument(main)).toBe(active);
});

it("imports older database-only Markdown content without promoting unconfirmed or archived records", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-database-only-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=1; CREATE TABLE memory(key TEXT, json TEXT); CREATE TABLE revisions(key TEXT, revision INTEGER, json TEXT)");
  const insert = database.prepare("INSERT INTO memory VALUES (?, ?)");
  insert.run("global/current", JSON.stringify({ state: "confirmed", lifecycle: "active", scope: "global", text: "记录当前事实", details: "仅在本机适用" }));
  insert.run("project:p/active", JSON.stringify({ state: "confirmed", lifecycle: "active", scope: "project", projectId: "p", text: "项目事实" }));
  insert.run("global/candidate", JSON.stringify({ state: "candidate", lifecycle: "active", scope: "global", text: "待确认的旧内容" }));
  insert.run("global/revoked", JSON.stringify({ confidence: "confirmed", lifecycle: "archived", scope: "global",
    kind: "preference", revokedAt: 10, text: "MintBot 已撤销的偏好" }));
  database.prepare("INSERT INTO revisions VALUES (?, ?, ?)").run("global/current", 1, JSON.stringify({ scope: "global", text: "已被更正的旧内容" }));
  database.close();

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root))).toContain("记录当前事实");
  expect(readDocument(memoryFile(root))).toContain("仅在本机适用");
  expect(readDocument(memoryFile(root))).not.toContain("待确认的旧内容");
  expect(readDocument(memoryFile(root))).not.toContain("MintBot 已撤销的偏好");
  expect(readDocument(memoryFile(root, "p"))).toContain("项目事实");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("待确认的旧内容");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("待核实的旧记忆");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("已被更正的旧内容");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("用户已撤销的旧记忆。\n\n- MintBot 已撤销的偏好");
  expect(fs.existsSync(file)).toBe(false);
});

it("converts escaped markers and isolated metadata without losing the user's own Markdown", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-escaped-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = [
    "# MEMORY", "", "用户自己的段落。", "",
    "\\",
    "\\- [2026-11-22] 需要记住的内容。 \\<!-- memory:global/escaped r:1 -->\\",
    '&#x20; \\<!-- memory-meta {"scope":"global","confidence":"confirmed","lifecycle":"active"} -->\\',
    "\\", "", "另一条手写内容。", "",
  ].join("\n");
  writeDocument(main, original);

  migrateLegacyMemory(root);

  const migrated = readDocument(main)!;
  expect(migrated).toContain("- [2026-11-22] 需要记住的内容。");
  expect(migrated).toContain("用户自己的段落。");
  expect(migrated).toContain("另一条手写内容。");
  expect(migrated).not.toMatch(/\\?- \[2026.*\\<!--|<!--\s*(?:m:|memory[:-])|&#x20;/u);
  expect(migrated.split("\n")).not.toContain("\\");
});

it("converts JSON detail comments and detached metadata to readable Markdown", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-body-"));
  roots.push(root);
  const main = memoryFile(root);
  writeDocument(main, [
    "# MEMORY", "", "- 简短决定 <!-- m:abc123 -->",
    '  <!-- memory-body {"details":"保留第一行\\n保留第二行","summary":"简要说明"} -->',
    "", '  <!-- memory-meta {"scope":"global","confidence":"confirmed"} -->',
    "", "用户原有的结语。", "",
  ].join("\n"));

  migrateLegacyMemory(root);

  const output = readDocument(main)!;
  expect(output).toContain("- 简短决定");
  expect(output).toContain("保留第一行");
  expect(output).toContain("保留第二行");
  expect(output).toContain("简要说明");
  expect(output).toContain("用户原有的结语。");
  expect(output).not.toMatch(/<!--\s*(?:memory|m)[:-]/u);
});

it("removes old metadata comments when an editor has placed them on the entry line", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-inline-comments-"));
  roots.push(root);
  const main = memoryFile(root);
  writeDocument(main, [
    "# MEMORY", "",
    '- 合并过的记忆 <!-- memory:global/inline r:1 --> <!-- memory-meta {"scope":"global","confidence":"confirmed"} -->',
    '- 另一条记忆 <!-- m:second --> <!-- memory-body {"details":"需要保留的细节"} -->',
    "用户自己的文本 <!-- memory-meta {\"scope\":\"global\"} -->",
  ].join("\n"));

  migrateLegacyMemory(root);

  const output = readDocument(main)!;
  expect(output).toContain("- 合并过的记忆");
  expect(output).toContain("- 另一条记忆");
  expect(output).toContain("需要保留的细节");
  expect(output).toContain("用户自己的文本");
  expect(output).not.toMatch(/<!--\s*(?:memory|m)[:-]/u);
});

it("retains ordinary prose found alongside legacy history and unmarked experience files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-plain-history-"));
  roots.push(root);
  writeDocument(memoryFile(root), "# MEMORY\n\n- 全局条目 <!-- memory:global/a r:1 -->\n");
  const deep = path.join(root, "memory", "deep", "2026-11-22", "MEMORY.md");
  writeDocument(deep, "# MEMORY\n\n- 旧项目决定 <!-- memory:project:p/a!r1 r:1 -->\n\n用户对旧决定的手写说明。\n");
  const experience = path.join(root, "experiences", "note.md");
  writeDocument(experience, "# 经验\n\n用户写下的完整排错过程。\n");

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root, "p", true))).toContain("旧项目决定");
  expect(readDocument(memoryFile(root, "p", true))).toContain("用户对旧决定的手写说明");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("用户写下的完整排错过程");
});

it("keeps mixed project histories isolated without turning generated headings into global memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-mixed-project-history-"));
  roots.push(root);
  const deep = path.join(root, "memory", "deep", "2026-11-22", "MEMORY.md");
  writeDocument(deep, [
    "# MEMORY", "", "## 记忆",
    "- 项目 A 旧结论 <!-- memory:project:a/one!r1 r:1 -->",
    "- 项目 B 旧结论 <!-- memory:project:b/two!r1 r:1 -->", "",
  ].join("\n"));

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root, "a", true))).toContain("项目 A 旧结论");
  expect(readDocument(memoryFile(root, "a", true))).not.toContain("项目 B");
  expect(readDocument(memoryFile(root, "b", true))).toContain("项目 B 旧结论");
  expect(readDocument(memoryFile(root, "b", true))).not.toContain("项目 A");
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
});

it("preserves mixed-project handwritten prose when its ownership cannot be determined", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-ambiguous-project-history-"));
  roots.push(root);
  const deep = path.join(root, "memory", "deep", "2026-11-22", "MEMORY.md");
  const original = [
    "# MEMORY", "", "## 记忆",
    "- 项目 A 旧结论 <!-- memory:project:a/one!r1 r:1 -->",
    "- 项目 B 旧结论 <!-- memory:project:b/two!r1 r:1 -->",
    "", "用户写的归属不明说明。", "",
  ].join("\n");
  writeDocument(deep, original);

  expect(() => migrateLegacyMemory(root)).toThrow("项目归属不明确");
  expect(readDocument(deep)).toBe(original);
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
});

it("imports older globally archived experiences as readable history", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-old-archive-"));
  roots.push(root);
  const old = path.join(root, "experiences", "archive", "retired.md");
  writeDocument(old, "# 旧经验\n\n历史上的排错方法。\n");

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root, undefined, true))).toContain("历史上的排错方法。");
  expect(readDocument(memoryFile(root))).toBeNull();
  expect(fs.existsSync(old)).toBe(false);
});

it("imports an opened project's older experience files only into that project and does not resurrect deleted history", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-old-project-"));
  roots.push(root);
  const project = path.join(root, "work");
  const old = path.join(project, ".easymint", "experiences", "archive", "retired.md");
  writeDocument(old, "# 项目经验\n\n- 项目里保留的步骤 <!-- memory:project:p/old r:1 -->\n");

  migrateLegacyProject(root, { id: "p", path: project });

  const history = memoryFile(root, "p", true);
  expect(readDocument(history)).toContain("项目里保留的步骤");
  expect(readDocument(history)).not.toContain("<!-- memory");
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
  expect(readDocument(memoryFile(root, "other", true))).toBeNull();
  writeDocument(history, "# MEMORY\n\n用户留下的其他内容。\n");
  migrateLegacyProject(root, { id: "p", path: project });
  expect(readDocument(history)).toBe("# MEMORY\n\n用户留下的其他内容。\n");
  expect(fs.existsSync(old)).toBe(false);
});

it("does not mark a missing project as migrated so its experience can be imported when it returns", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-offline-project-"));
  roots.push(root);
  const project = path.join(root, "later");
  migrateLegacyProject(root, { id: "p", path: project });
  expect(readDocument(memoryFile(root, "p", true))).toBeNull();
  writeDocument(path.join(project, ".easymint", "experiences", "later.md"), "# 项目经验\n\n回来后仍可读取。");
  migrateLegacyProject(root, { id: "p", path: project });
  expect(readDocument(memoryFile(root, "p", true))).toContain("回来后仍可读取。");
});

it("does not duplicate an old project experience already imported from a previous database", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-imported-project-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const project = path.join(root, "work");
  const original = "# 缓存问题\n\n遇到问题时先用新进程对照。\n";
  writeDocument(path.join(project, ".easymint", "experiences", "cache.md"), original);
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=1; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("project:p/legacy",
    JSON.stringify({ revision: 1, state: "candidate", lifecycle: "archived", scope: "project", projectId: "p",
      kind: "lesson", text: "缓存问题", details: original }));
  database.close();

  migrateLegacyMemory(root);
  migrateLegacyProject(root, { id: "p", path: project });

  const history = readDocument(memoryFile(root, "p", true))!;
  expect(history.match(/遇到问题时先用新进程对照/gu)).toHaveLength(1);
  expect(history).not.toContain("<!-- memory");
});

it("keeps a distinct shorter experience even when its text appears inside a longer note", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-distinct-project-"));
  roots.push(root);
  const project = path.join(root, "work");
  writeDocument(path.join(project, ".easymint", "experiences", "short.md"), "检查网络");
  writeDocument(memoryFile(root, "p", true), "# MEMORY\n\n以前的计划是检查网络并等待窗口出现。\n");

  migrateLegacyProject(root, { id: "p", path: project });

  const history = readDocument(memoryFile(root, "p", true))!;
  expect(history).toContain("以前的计划是检查网络并等待窗口出现。");
  expect(history).toContain("\n\n检查网络\n");
});

it("recognizes an exact previously migrated experience spanning several Markdown paragraphs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-identical-project-"));
  roots.push(root);
  const project = path.join(root, "work");
  const original = "# 排查记录\n\n先检查环境。\n\n再检查加载路径。\n";
  writeDocument(path.join(project, ".easymint", "experiences", "same.md"), original);
  writeDocument(memoryFile(root, "p", true), "# MEMORY\n\n" + original);

  migrateLegacyProject(root, { id: "p", path: project });

  const history = readDocument(memoryFile(root, "p", true))!;
  expect(history.match(/先检查环境/gu)).toHaveLength(1);
  expect(history.match(/再检查加载路径/gu)).toHaveLength(1);
});

it("does not duplicate a global legacy experience present in both Markdown and an old database", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-imported-global-"));
  roots.push(root);
  const original = "# 经验\n\n遇到全局配置问题先检查权限。\n";
  writeDocument(path.join(root, "experiences", "legacy.md"), original);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=1; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/legacy",
    JSON.stringify({ revision: 1, state: "candidate", lifecycle: "archived", scope: "global",
      kind: "lesson", text: "旧经验标题", details: original }));
  database.close();

  migrateLegacyMemory(root);

  const history = readDocument(memoryFile(root, undefined, true))!;
  expect(history.match(/遇到全局配置问题先检查权限/gu)).toHaveLength(1);
  expect(history).toContain("旧经验标题");
  expect(history).toContain("待核实");
});

it("recovers a pending legacy transaction before removing the database and its recovery files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-legacy-journal-"));
  roots.push(root);
  const main = memoryFile(root);
  const before = "# MEMORY\n\n- 旧决定 <!-- memory:global/a r:1 -->\n";
  const after = "# MEMORY\n\n- 新决定 <!-- memory:global/a r:2 -->\n";
  writeDocument(main, before);
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT PRIMARY KEY, json TEXT); CREATE TABLE metadata(key TEXT PRIMARY KEY, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/a", JSON.stringify({ scope: "global", revision: 1, confidence: "confirmed", lifecycle: "active" }));
  const session = database.createSession();
  database.exec("BEGIN");
  database.prepare("UPDATE memory SET json=? WHERE key=?").run(JSON.stringify({ scope: "global", revision: 2, confidence: "confirmed", lifecycle: "active" }), "global/a");
  database.prepare("INSERT INTO metadata VALUES (?, ?)").run("documentCommit", JSON.stringify("commit-fixture"));
  const changes = Buffer.from(session.changeset()).toString("base64");
  database.exec("ROLLBACK");
  session.close();
  database.close();
  const temporary = `${main}.commit-fixture.fixture.pending`;
  writeDocument(temporary, after);
  writeDocument(memoryPath(root, "index-commit.json"), JSON.stringify({
    id: "commit-fixture", changes, files: [{ file: "MEMORY.md", before: hashText(before), after: hashText(after), temporary }],
  }));

  migrateLegacyMemory(root);

  expect(readDocument(main)).toContain("- 新决定");
  expect(readDocument(main)).not.toMatch(/旧决定|<!-- memory/u);
  expect(fs.existsSync(file)).toBe(false);
  expect(fs.existsSync(temporary)).toBe(false);
  expect(readDocument(memoryPath(root, "index-commit.json"))).toBeNull();
});

it("sanitizes previously migrated visible documents without reimporting records the user subsequently removed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-migrated-v1-"));
  roots.push(root);
  writeDocument(memoryFile(root), "# MEMORY\n\n- 保留的正文 <!-- memory:global/current r:1 -->\n");
  writeDocument(path.join(root, "memory", "deep", "2026-11-22", "MEMORY.md"),
    "# MEMORY\n\n- 用户后来移除的旧正文 <!-- memory:global/removed!r1 r:1 -->\n");
  writeDocument(memoryPath(root, "markdown-migrated"), "");

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root))).toContain("- 保留的正文");
  expect(readDocument(memoryFile(root))).not.toContain("<!-- memory");
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
});

it("combines an older Markdown entry with the complete details kept only in its database record", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-mixed-"));
  roots.push(root);
  writeDocument(memoryFile(root), "# MEMORY\n\n- [2026-11-22] 项目阶段结论 <!-- memory:global/stored r:1 -->\n");
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=2; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/stored",
    JSON.stringify({ revision: 1, confidence: "confirmed", lifecycle: "active", scope: "global",
      text: "项目阶段结论", details: "需要保留的限定条件" }));
  database.close();

  migrateLegacyMemory(root);

  const result = readDocument(memoryFile(root))!;
  expect(result).toContain("项目阶段结论");
  expect(result).toContain("需要保留的限定条件");
  expect(result.match(/项目阶段结论/gu)).toHaveLength(1);
  expect(result).not.toContain("<!-- memory");
});

it("preserves a different old database value in history when the user had edited the Markdown", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-user-edit-"));
  roots.push(root);
  const main = memoryFile(root);
  writeDocument(main, "# MEMORY\n\n- 用户后来编辑的内容 <!-- memory:global/stored r:1 -->\n");
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=2; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/stored",
    JSON.stringify({ revision: 1, confidence: "confirmed", lifecycle: "active", scope: "global",
      text: "数据库中的旧内容 <!-- memory:global/stored r:1 -->" }));
  database.close();

  migrateLegacyMemory(root);

  expect(readDocument(main)).toContain("用户后来编辑的内容");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("数据库中的旧内容");
  expect(readDocument(memoryFile(root, undefined, true))).not.toContain("<!-- memory");
});

it("keeps a pending database-only correction in history without activating it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-pending-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const database = new DatabaseSync(memoryPath(root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=2; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/decision",
    JSON.stringify({ revision: 2, state: "confirmed", lifecycle: "active", scope: "global",
      text: "当前决定", pending: { at: 9999999999999, patch: { text: "未来决定", details: "仅在新条件下" } } }));
  database.close();

  migrateLegacyMemory(root);

  expect(readDocument(memoryFile(root))).toContain("当前决定");
  expect(readDocument(memoryFile(root))).not.toContain("未来决定");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("尚未生效：未来决定");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("仅在新条件下");
});

it("imports uncheckpointed WAL content and removes the closed database and its sidecars", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-wal-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const file = memoryPath(root, "memory.sqlite");
  const writer = path.join(root, "writer.sqlite");
  const database = new DatabaseSync(writer);
  database.exec("PRAGMA journal_mode=WAL; PRAGMA application_id=1162693937; PRAGMA user_version=1; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/wal",
    JSON.stringify({ state: "confirmed", lifecycle: "active", scope: "global", text: "只写进 WAL 的内容" }));
  try {
    for (const suffix of ["", "-wal", "-shm"]) fs.copyFileSync(writer + suffix, file + suffix);
  } finally { database.close(); }
  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(readDocument(memoryFile(root))).toContain("只写进 WAL 的内容");
  for (const suffix of ["", "-wal", "-shm"]) expect(fs.existsSync(file + suffix)).toBe(false);
  fs.writeFileSync(file, "旧数据库已不可用");
  expect(() => migrateLegacyMemory(root)).not.toThrow();
  expect(readDocument(memoryFile(root))).toContain("只写进 WAL 的内容");
});

it("fails without touching readable user data if an existing old database cannot be interpreted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-bad-db-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = "# MEMORY\n\n- 需保留的条目 <!-- memory:global/x r:1 -->\n";
  writeDocument(main, original);
  fs.writeFileSync(memoryPath(root, "memory.sqlite"), "not a database");

  expect(() => migrateLegacyMemory(root)).toThrow("原文件已保留");
  expect(readDocument(main)).toBe(original);
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
});

it("does not mark an old database migrated if a referenced Markdown body is missing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-missing-body-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/missing",
    JSON.stringify({ scope: "global", revision: 1, confidence: "confirmed", lifecycle: "active",
      bodyFile: "deep/2026-11-22/MEMORY.md", bodyKey: "global/missing!r1" }));
  database.close();

  expect(() => migrateLegacyMemory(root)).toThrow("旧记忆正文缺失");
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
  expect(fs.existsSync(file)).toBe(true);
});

it("preserves the source without marking success if an interrupted legacy commit is incomplete", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-bad-journal-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = "# MEMORY\n\n- 条件 <!-- memory:global/a r:1 -->\n";
  writeDocument(main, original);
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT PRIMARY KEY, json TEXT); CREATE TABLE metadata(key TEXT PRIMARY KEY, json TEXT)");
  database.close();
  writeDocument(memoryPath(root, "index-commit.json"), JSON.stringify({
    id: "missing", changes: "AA==",
    files: [{ file: "MEMORY.md", before: hashText(original), after: hashText("missing content"), temporary: main + ".missing.x.pending" }],
  }));

  expect(() => migrateLegacyMemory(root)).toThrow("缺失或不完整");
  expect(readDocument(main)).toBe(original);
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
  expect(readDocument(memoryPath(root, "index-commit.json"))).not.toBeNull();
});

it("preserves unsupported literal legacy markers instead of presenting them as migrated memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-literal-marker-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = "# MEMORY\n\n```text\n- 用户的示例 <!-- memory:global/example r:1 -->\n```\n";
  writeDocument(main, original);
  const oldHistory = path.join(root, "experiences", "archive", "old.md");
  writeDocument(oldHistory, "# 历史经验\n\n需要保留的旧内容。");

  expect(() => migrateLegacyMemory(root)).toThrow("移除记忆内部标记");
  expect(readDocument(main)).toBe(original);
  expect(readDocument(oldHistory)).toContain("需要保留的旧内容。");
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
});
it("rejects records with an unknown project scope instead of putting them into global memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-missing-scope-"));
  roots.push(root);
  const main = memoryFile(root);
  const original = "# MEMORY\n\n- 项目内容 <!-- m:unknown -->\n  <!-- memory-meta {\"scope\":\"project\"} -->\n";
  writeDocument(main, original);

  expect(() => migrateLegacyMemory(root)).toThrow("缺少项目归属");
  expect(readDocument(main)).toBe(original);
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
});

it("marks an empty old database as processed, so a later launch does not reopen it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-empty-db-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT, json TEXT)");
  database.close();

  migrateLegacyMemory(root);

  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBe("verified\n");
  fs.writeFileSync(file, "数据库已不可用");
  expect(() => migrateLegacyMemory(root)).not.toThrow();
});

it("finishes a migration interrupted after replacing the main file without reapplying the old transaction", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-migration-resume-"));
  roots.push(root);
  const main = memoryFile(root);
  const before = "# MEMORY\n\n- 旧值 <!-- memory:global/a r:1 -->\n";
  const after = "# MEMORY\n\n- 新值 <!-- memory:global/a r:2 -->\n";
  writeDocument(main, before);
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT PRIMARY KEY, json TEXT); CREATE TABLE metadata(key TEXT PRIMARY KEY, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/a", JSON.stringify({ scope: "global", revision: 1 }));
  const session = database.createSession();
  database.exec("BEGIN");
  database.prepare("UPDATE memory SET json=? WHERE key=?").run(JSON.stringify({ scope: "global", revision: 2 }), "global/a");
  database.prepare("INSERT INTO metadata VALUES (?, ?)").run("documentCommit", JSON.stringify("retry"));
  const changes = Buffer.from(session.changeset()).toString("base64");
  database.exec("ROLLBACK");
  session.close();
  database.close();
  const temporary = `${main}.retry.fixture.pending`;
  writeDocument(temporary, after);
  writeDocument(memoryPath(root, "index-commit.json"), JSON.stringify({
    id: "retry", changes, files: [{ file: "MEMORY.md", before: hashText(before), after: hashText(after), temporary }],
  }));
  const marker = memoryPath(root, "markdown-migrated-v2");
  const rename = fs.renameSync;
  const interrupted = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to) === marker) throw new Error("模拟写入完成标记前中断");
    return rename(from, to);
  });
  try { expect(() => migrateLegacyMemory(root)).toThrow("模拟写入完成标记前中断"); }
  finally { interrupted.mockRestore(); }
  expect(readDocument(main)).toContain("- 新值");
  expect(fs.existsSync(file)).toBe(true);
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(true);

  expect(() => migrateLegacyMemory(root)).not.toThrow();
  expect(readDocument(main)?.match(/新值/gu)).toHaveLength(1);
  expect(readDocument(main)).not.toContain("<!-- memory");
  expect(readDocument(marker)).toBe("verified\n");
  expect(readDocument(memoryPath(root, "markdown-migration-pending"))).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
  expect(fs.existsSync(temporary)).toBe(false);
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(false);
});

it("cleans the old database, recovery files and backup only after checking the new Markdown", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-clean-on-success-"));
  roots.push(root);
  const main = memoryFile(root);
  writeDocument(main, "# MEMORY\n\n- 旧正文 <!-- memory:global/a r:1 -->\n");
  const databaseFile = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(databaseFile);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/a",
    JSON.stringify({ revision: 1, scope: "global", confidence: "confirmed", lifecycle: "active" }));
  database.close();
  const old = path.join(root, "experiences", "old.md");
  writeDocument(old, "# 旧经验\n\n用户手写的内容。");
  const originalUnlink = fs.unlinkSync;
  const deletions: string[] = [];
  const spy = vi.spyOn(fs, "unlinkSync").mockImplementation(file => {
    const name = String(file);
    if (name === databaseFile || name === old || name.includes("legacy")) {
      expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBe("verified\n");
      expect(readDocument(main)).toContain("旧正文");
      expect(readDocument(memoryFile(root, undefined, true))).toContain("用户手写的内容。");
      deletions.push(name);
    }
    return originalUnlink(file);
  });
  try { migrateLegacyMemory(root); }
  finally { spy.mockRestore(); }

  expect(deletions).toContain(databaseFile);
  expect(deletions).toContain(old);
  expect(deletions.some(file => file.includes("legacy"))).toBe(true);
  expect(fs.existsSync(databaseFile)).toBe(false);
  expect(fs.existsSync(old)).toBe(false);
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(false);
});

it("reports a cleanup failure without losing new memory and retries the removal later", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-clean-retry-"));
  roots.push(root);
  writeDocument(memoryFile(root), "# MEMORY\n\n- 待转换 <!-- memory:global/a r:1 -->\n");
  const databaseFile = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(databaseFile);
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT, json TEXT)");
  database.prepare("INSERT INTO memory VALUES (?, ?)").run("global/a",
    JSON.stringify({ revision: 1, scope: "global", confidence: "confirmed", lifecycle: "active" }));
  database.close();
  const originalUnlink = fs.unlinkSync;
  const spy = vi.spyOn(fs, "unlinkSync").mockImplementation(file => {
    if (String(file) === databaseFile) throw Object.assign(new Error("synthetic unlink failure"), { code: "EACCES" });
    return originalUnlink(file);
  });
  let warning: string | undefined;
  try { warning = migrateLegacyMemory(root); }
  finally { spy.mockRestore(); }

  expect(warning).toContain("清理");
  expect(readDocument(memoryFile(root))).toContain("- 待转换");
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBe("verified\n");
  expect(fs.existsSync(databaseFile)).toBe(true);
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(true);
  writeDocument(memoryFile(root), "# MEMORY\n\n用户在清理重试前调整了记忆。\n");
  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(readDocument(memoryFile(root))).toContain("用户在清理重试前调整了记忆。");
  expect(fs.existsSync(databaseFile)).toBe(false);
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(false);
});

it("upgrades a previous completion marker and removes only identifiable program backups", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-backup-formats-"));
  roots.push(root);
  const current = "# MEMORY\n\n用户手动修订后的内容。\n";
  const old = "# 经验\n\n已经从历史中删除的内容。\n";
  writeDocument(memoryFile(root), current);
  const source = path.join(root, "experiences", "old.md");
  writeDocument(source, old);
  const flat = memoryPath(root, "legacy", "MEMORY-" + hashText(old).slice(0, 16) + ".md");
  writeDocument(flat, old);
  const dir = memoryPath(root, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const uuid = "47c38698-981a-4f4c-92dc-c148921beab1";
  const archive = path.join(dir, "memory-v1-12345-" + uuid + ".sqlite");
  const dbFile = memoryPath(root, "memory.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA application_id=1162693937; CREATE TABLE memory(key TEXT, json TEXT)");
  db.prepare("VACUUM INTO ?").run(archive);
  db.close();
  const suffix = path.join("archive", "old.md");
  const hash = hashText(JSON.stringify({ [suffix]: hashText(Buffer.from(old).toString("base64")) }));
  const snapshot = path.join(dir, hash.slice(0, 16) + "-" + uuid);
  writeDocument(path.join(snapshot, suffix), old);
  const unrelated = path.join(dir, "我的备份.md");
  writeDocument(unrelated, "单独保存的资料");
  const changedCopy = path.join(dir, hash.slice(0, 16) + "-47c38698-981a-4f4c-92dc-c148921beab2", suffix);
  writeDocument(changedCopy, "用户修改过这份副本。");
  const custom = path.join(root, "experiences", "user.json");
  writeDocument(custom, '{"private":true}');
  writeDocument(memoryPath(root, "markdown-migrated-v2"), "");

  expect(migrateLegacyMemory(root)).toBeUndefined();

  for (const file of [archive, snapshot, source, flat, dbFile, memoryPath(root, "legacy"), memoryPath(root, "markdown-migration-pending")]) {
    expect(fs.existsSync(file), file).toBe(false);
  }
  expect(readDocument(memoryFile(root))).toBe(current);
  expect(readDocument(memoryFile(root, undefined, true))).toBeNull();
  expect(readDocument(changedCopy)).toBe("用户修改过这份副本。");
  expect(readDocument(unrelated)).toBe("单独保存的资料");
  expect(readDocument(custom)).toContain("private");
});

it("stores readable index fields in the right history before removing global and project sources", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-index-migration-"));
  roots.push(root);
  const project = { path: path.join(root, "example"), id: "example" };
  const local = path.join(project.path, ".easymint", "experiences");
  const global = path.join(root, "experiences");
  const globalRow = { id: "a", file: "a.md", title: "部署经验", tags: ["离线安装"] };
  const projectRow = { id: "b", file: "old.md", title: "打包经验", tags: ["桌面端"], retiredReason: "已采用新版打包脚本" };
  writeDocument(path.join(global, "a.md"), "先缓存安装包。\n\n<!-- id 17ab89cd · 记录 2026-10-17 · 更新 2026-10-19 -->\n");
  writeDocument(path.join(global, "index.json"), JSON.stringify({ version: 1, items: [globalRow] }));
  writeDocument(path.join(local, "archive", "old.md"), "先核对资源路径。");
  writeDocument(path.join(local, "archive", "index.json"), JSON.stringify([projectRow]));
  const unrelated = path.join(local, "留存的附件.txt");
  writeDocument(unrelated, "附件");
  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(fs.existsSync(global)).toBe(false);
  expect(fs.existsSync(path.join(local, "archive", "old.md"))).toBe(true);
  expect(migrateLegacyProject(root, project)).toBeUndefined();
  expect(fs.existsSync(path.join(local, "archive"))).toBe(false);
  expect(readDocument(unrelated)).toBe("附件");
  const globalHistory = readDocument(memoryFile(root, undefined, true))!;
  const projectHistory = readDocument(memoryFile(root, project.id, true))!;
  for (const text of ["部署经验", "离线安装", "先缓存安装包。"]) expect(globalHistory).toContain(text);
  expect(globalHistory).toContain("更新于 2026-10-19");
  expect(globalHistory).not.toContain("<!--");
  for (const text of ["打包经验", "桌面端", "已采用新版打包脚本", "先核对资源路径。"]) expect(projectHistory).toContain(text);
  expect(globalHistory).not.toContain("打包经验");
  expect(projectHistory).not.toMatch(/部署经验|memory-meta|retiredReason/u);
});

it("converts the early JSON-only experience format even if the newer experiences directory never existed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-json-only-"));
  roots.push(root);
  const project = { path: path.join(root, "work"), id: "p" };
  const former = path.join(root, "experiences.json");
  const retired = path.join(project.path, ".easymint", "experiences-archive.json");
  writeDocument(former, JSON.stringify([{ id: "g", memory: "先缓存依赖。", context: "断网时可继续工作。", createdAt: 1 }]));
  writeDocument(retired, JSON.stringify([{ id: "p", memory: "保留旧编译命令。", retiredReason: "项目已升级。", retiredAt: 1 }]));
  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(migrateLegacyProject(root, project)).toBeUndefined();
  expect(readDocument(memoryFile(root, undefined, true))).toContain("断网时可继续工作。");
  const projectHistory = readDocument(memoryFile(root, "p", true));
  expect(projectHistory).toContain("保留旧编译命令。");
  expect(projectHistory).toContain("项目已升级。");
  expect(projectHistory).not.toContain("缓存依赖");
  expect(fs.existsSync(former) || fs.existsSync(retired)).toBe(false);
});

it("keeps a handwritten addition to an unrecognized old index and never marks it converted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-unknown-index-"));
  roots.push(root);
  const index = path.join(root, "experiences", "index.json");
  const body = path.join(root, "experiences", "a.md");
  writeDocument(index, JSON.stringify({ items: [], note: "用户在索引里手写的解释。" }));
  writeDocument(body, "旧正文。");
  expect(() => migrateLegacyMemory(root)).toThrow("原文件已保留");
  expect(readDocument(index)).toContain("手写的解释");
  expect(readDocument(body)).toBe("旧正文。");
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
});

it("retains a source edited after an earlier converter's completion marker", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-previous-source-edit-"));
  roots.push(root);
  const marker = memoryPath(root, "markdown-migrated-v2");
  const old = path.join(root, "experiences", "note.md");
  writeDocument(memoryFile(root), "# MEMORY\n\n已迁入的正文。\n");
  writeDocument(marker, "");
  fs.utimesSync(marker, 10, 10);
  writeDocument(old, "上次升级后补充了新的说明。");
  expect(migrateLegacyMemory(root)).toContain("上次迁移后修改");
  expect(readDocument(old)).toContain("新的说明");
  expect(readDocument(marker)).toBe("");
});

it("cleans the WAL and SHM sidecars a read-only connection may create after a normal legacy exit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-closed-wal-"));
  roots.push(root);
  fs.mkdirSync(memoryPath(root, ""), { recursive: true });
  const file = memoryPath(root, "memory.sqlite");
  const database = new DatabaseSync(file);
  database.exec("PRAGMA journal_mode=WAL; PRAGMA application_id=1162693937; CREATE TABLE memory(key TEXT, json TEXT)");
  database.close();
  expect(fs.existsSync(file + "-wal")).toBe(false);
  expect(migrateLegacyMemory(root)).toBeUndefined();
  for (const suffix of ["", "-wal", "-shm"]) expect(fs.existsSync(file + suffix)).toBe(false);
});

it("preserves all remaining sources and backups when an original changes during conversion", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-changed-source-"));
  roots.push(root);
  writeDocument(memoryFile(root), "# MEMORY\n\n- 全局条件 <!-- memory:global/a r:1 -->\n");
  const dir = path.join(root, "experiences");
  const old = path.join(dir, "b.md");
  writeDocument(path.join(dir, "a.md"), "旧经验甲。");
  writeDocument(old, "旧经验乙。");
  const marker = memoryPath(root, "markdown-migrated-v2");
  const rename = fs.renameSync;
  const changed = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to);
    if (String(to) === marker) fs.writeFileSync(old, "操作期间新增的手写内容。");
  });
  try { expect(migrateLegacyMemory(root)).toContain("清理"); }
  finally { changed.mockRestore(); }
  expect(readDocument(old)).toBe("操作期间新增的手写内容。");
  expect(readDocument(path.join(dir, "a.md"))).toBe("旧经验甲。");
  expect(fs.existsSync(memoryPath(root, "legacy"))).toBe(true);
  expect(readDocument(memoryFile(root, undefined, true))).toContain("旧经验乙。");
});

it("keeps an offline project's pending cleanup until it can verify the original directory again", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-project-clean-retry-"));
  roots.push(root);
  const project = { path: path.join(root, "work"), id: "project" };
  const old = path.join(project.path, ".easymint", "experiences", "step.md");
  writeDocument(old, "在该项目中保留的步骤。");
  const unlink = fs.unlinkSync;
  const busy = vi.spyOn(fs, "unlinkSync").mockImplementation(file => {
    if (String(file) === old) throw Object.assign(new Error("file busy"), { code: "EBUSY" });
    return unlink(file);
  });
  try { expect(migrateLegacyProject(root, project)).toContain("清理"); }
  finally { busy.mockRestore(); }
  const detached = path.join(root, "disconnected");
  fs.renameSync(project.path, detached);
  expect(migrateLegacyProject(root, project)).toContain("不可访问");
  fs.renameSync(detached, project.path);
  expect(migrateLegacyProject(root, project)).toBeUndefined();
  expect(readDocument(memoryFile(root, project.id, true))?.match(/在该项目中保留的步骤/gu)).toHaveLength(1);
  expect(fs.existsSync(old)).toBe(false);
});

it("does not delete any originals if an installed secondary document fails read-back", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-readback-"));
  roots.push(root);
  const old = path.join(root, "experiences", "user.md");
  const history = memoryFile(root, undefined, true);
  writeDocument(old, "旧经验中手写的内容。");
  const rename = fs.renameSync;
  const changed = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to);
    if (String(to) === history) fs.writeFileSync(history, "校验前被替换的内容。");
  });
  try { expect(() => migrateLegacyMemory(root)).toThrow("未通过校验"); }
  finally { changed.mockRestore(); }
  expect(readDocument(old)).toBe("旧经验中手写的内容。");
  expect(readDocument(memoryPath(root, "markdown-migrated-v2"))).toBeNull();
});

it("keeps already-converted Markdown readable if the former converter left an unreadable database", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-old-receipt-db-"));
  roots.push(root);
  const current = "# MEMORY\n\n用户在上次升级后编辑的内容。\n";
  writeDocument(memoryFile(root), current);
  writeDocument(memoryPath(root, "memory.sqlite"), "无法识别的旧文件");
  writeDocument(memoryPath(root, "markdown-migrated-v2"), "");
  expect(migrateLegacyMemory(root)).toContain("旧文件尚未清理");
  expect(readDocument(memoryFile(root))).toBe(current);
  expect(readDocument(memoryPath(root, "memory.sqlite"))).toContain("无法识别");
});

it("migrates memory alongside an empty legacy experiences placeholder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-experiences-placeholder-"));
  roots.push(root);
  const placeholder = path.join(root, "experiences");
  const catalog = placeholder + ".json";
  const database = memoryPath(root, "memory.sqlite");
  const source = memoryFile(root);
  fs.writeFileSync(placeholder, "");
  writeDocument(catalog, JSON.stringify([{ id: "old", memory: "旧经验单文件内容。" }]));
  writeDocument(source, "# MEMORY\n\n- 用户保留的正文。 <!-- memory:global/note r:1 -->\n");
  const legacy = new DatabaseSync(database);
  legacy.exec("PRAGMA application_id=1162693937; CREATE TABLE memory(key TEXT, json TEXT)");
  legacy.close();

  expect(migrateLegacyMemory(root)).toBeUndefined();
  expect(readDocument(source)).toContain("- 用户保留的正文。\n");
  expect(readDocument(memoryFile(root, undefined, true))).toContain("旧经验单文件内容。");
  expect(fs.readFileSync(placeholder, "utf8")).toBe("");
  expect(fs.existsSync(database)).toBe(false);
  expect(fs.existsSync(catalog)).toBe(false);
  expect(migrateLegacyMemory(root)).toBeUndefined();
});

it("preserves memory when a nonempty file occupies the legacy experiences directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-experiences-conflict-"));
  roots.push(root);
  const conflict = path.join(root, "experiences");
  const original = "# MEMORY\n\n- 用户保留的正文。 <!-- memory:global/note r:1 -->\n";
  writeDocument(conflict, "未知的用户文件。");
  writeDocument(memoryFile(root), original);

  expect(() => migrateLegacyMemory(root)).toThrow("旧记忆目录须为普通目录");
  expect(readDocument(conflict)).toBe("未知的用户文件。");
  expect(readDocument(memoryFile(root))).toBe(original);
});
