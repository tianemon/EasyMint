import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionSearch } from "./session-search";
import { selectionContext } from "../../shared/page-state";
import { bindProjectDirectory } from "./project-directory";
import { registerProjectSessionDraft } from "./project-session-drafts";

vi.mock("electron", () => ({ app: {}, ipcMain: {}, BrowserWindow: {} }));

let home: string, root: string, search: SessionSearch;
const time = new Date().toISOString();
const text = (value: string, phase?: string) => ({
  type: "text",
  text: value,
  ...(phase ? { textSignature: JSON.stringify({ v: 1, phase }) } : {}),
});
const msg = (id: string, parentId: string | null, role: string, content: unknown, stopReason?: string) => ({
  type: "message",
  id,
  parentId,
  timestamp: time,
  message: { role, content, stopReason, timestamp: Date.now() },
});
function write(entries: object[], cwd = root) {
  const id = randomUUID();
  const directory = path.join(
    home,
    "agent",
    "sessions",
    "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--",
  );
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, id + ".jsonl");
  writeFileSync(
    file,
    [{ type: "session", version: 3, cwd, id, timestamp: time }, ...entries].map((e) => JSON.stringify(e)).join("\n") +
      "\n",
  );
  return { file, id };
}
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "em-search-test-"));
  root = path.join(home, "demo", "project");
  mkdirSync(root, { recursive: true });
  search = new SessionSearch(root, () => false, home);
});
afterEach(() => {
  search.close();
  rmSync(home, { recursive: true, force: true });
});

it("matches only user input and the chat's final conclusion on the current branch", async () => {
  const context = selectionContext({ path: "omitted-file.md" });
  const { file, id } = write([
    { type: "session_info", id: "t", timestamp: time, parentId: null, name: "周末 MENU" },
    msg("q", "t", "user", [text("帮我查一下海盐卷 [File #1: /omitted-path.txt]\n" + context)]),
    msg(
      "work",
      "q",
      "assistant",
      [text("omitted-progress"), { type: "toolCall", id: "call", name: "read", arguments: { file: "omitted" } }],
      "toolUse",
    ),
    msg("r", "work", "toolResult", [text("omitted-tool")]),
    msg("branch", "r", "assistant", [text("omitted-rewound")], "stop"),
    {
      type: "custom_message",
      id: "system",
      parentId: "r",
      customType: "system_message",
      timestamp: time,
      content: "omitted-background",
    },
    msg(
      "a",
      "system",
      "assistant",
      [
        { type: "thinking", thinking: "omitted-analysis" },
        text("omitted-commentary", "commentary"),
        text("海盐卷每个 8 元", "final_answer"),
        text("omitted-untagged"),
      ],
      "stop",
    ),
    msg("q2", "a", "user", "换种说法，盐面包呢？"),
    msg("a2", "q2", "assistant", [text("盐面包也叫海盐卷")], "stop"),
  ]);
  const before = readFileSync(file);
  expect(await search.search("omitted")).toEqual({ hits: [], unavailable: 0 });
  expect((await search.search("海盐卷")).hits).toMatchObject([
    { sessionId: id, kind: "assistant", entryId: "a2", excerpt: "盐面包也叫海盐卷" },
    { sessionId: id, kind: "assistant", entryId: "a", excerpt: "海盐卷每个 8 元" },
    { sessionId: id, kind: "user", entryId: "q", excerpt: "帮我查一下海盐卷" },
  ]);
  expect((await search.search("  menu ")).hits).toMatchObject([{ kind: "title", title: "周末 MENU" }]);
  expect(readFileSync(file)).toEqual(before);
});

it("does not return a previous model step, a failed answer or an unfinished reply", async () => {
  write([
    msg("q", null, "user", "哪一条"),
    msg("a", "q", "assistant", [text("跳过早先文字")], "stop"),
    msg("b", "a", "assistant", [text("最后结论")], "stop"),
    msg("c", "b", "user", "下一个"),
    msg("d", "c", "assistant", [text("跳过错误")], "error"),
    msg("e", "d", "user", "再试"),
    msg("f", "e", "assistant", [text("跳过工具")], "toolUse"),
  ]);
  expect((await search.search("跳过")).hits).toEqual([]);
  expect((await search.search("最后结论")).hits[0]?.entryId).toBe("b");
});

it("honors archive, edited titles, drafts, rewinds, and distinct directories with the same Pi folder name", async () => {
  const hidden = write([msg("q", null, "user", "清单的旧版本")]);
  write([msg("q", null, "user", "清单在另一个窗口")], path.join(home, "demo-project"));
  const live = write([
    msg("q", null, "user", "明天买什么？"),
    msg("a", "q", "assistant", [text("清单里有咖啡")], "stop"),
  ]);
  const draftId = randomUUID();
  registerProjectSessionDraft(
    {
      id: draftId,
      projectId: "a",
      projectPath: root,
      directoryId: bindProjectDirectory(root).directoryId,
      title: "清单草稿",
      createdAt: Date.now(),
    },
    home,
  );
  writeFileSync(path.join(home, "archived-sessions.json"), JSON.stringify({ [hidden.id]: Date.now() }));
  const expected = [live.id, draftId];
  expect((await search.search("清单")).hits.map((r) => r.sessionId)).toEqual(expected);
  appendFileSync(live.file, JSON.stringify(msg("new", "q", "assistant", [text("改成茶叶")], "stop")) + "\n");
  expect((await search.search("清单")).hits.map((r) => r.sessionId)).toEqual([draftId]);
  expect((await search.search("茶叶")).hits[0]?.entryId).toBe("new");
  writeFileSync(path.join(home, "session-titles.json"), JSON.stringify({ [live.id]: "周末采购" }));
  expect((await search.search("采购")).hits[0]?.title).toBe("周末采购");
  rmSync(live.file);
  expect((await search.search("采购")).hits).toEqual([]);
});

it("cancels superseded reads and searches literal characters at the end of a long answer", async () => {
  const { file } = write([
    msg("q", null, "user", "长文"),
    msg("a", "q", "assistant", [text("正文".repeat(16000) + "C++(x)[1].*?")], "stop"),
  ]);
  const previous = search.search("长");
  const current = search.search("c++(x)[1].*?");
  await expect(previous).rejects.toMatchObject({ name: "AbortError" });
  const result = await current;
  expect(result.hits).toHaveLength(1);
  expect(result.hits[0]?.excerpt).toContain("C++(x)[1].*?");
  expect(result.hits[0]?.excerpt?.length).toBeLessThan(150);
  const broken = write([msg("q", null, "user", "test")]);
  appendFileSync(broken.file, "{");
  expect((await search.search("正文")).unavailable).toBe(1);
  const abandoned = search.search("长");
  search.close();
  await expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
  expect(readFileSync(file, "utf8")).toContain("正文");
});

it("keeps the last in-progress reply out of search until it is final, without hiding prior answers", async () => {
  let running = true;
  const live = new SessionSearch(root, () => running, home);
  try {
    write([
      msg("first", null, "user", "之前的价格"),
      msg("before", "first", "assistant", [text("之前的海盐卷 8 元")], "stop"),
      msg("update", "before", "user", "帮我改一下海盐卷的价格"),
      msg("fresh", "update", "assistant", [text("现在海盐卷 6 元")], "stop"),
    ]);
    expect((await live.search("海盐卷")).hits.map((m) => m.entryId)).toEqual(["update", "before"]);
    running = false;
    expect((await live.search("海盐卷")).hits.map((m) => m.entryId)).toEqual(["fresh", "update", "before"]);
  } finally {
    live.close();
  }
});

it("reuses the same-window index after dialog close while invalidating changed ownership, revisions and archive state",async()=>{
  const journal=write([{type:"session_info",id:"t",parentId:null,name:"项目记录"},msg("u","t","user","查找原稿")]);
  const io=await import("./project-session-read");
  const read=vi.spyOn(io,"readJournalEntries");
  try{
    expect((await search.search("原稿")).hits).toHaveLength(1);
    search.close(true);
    expect((await search.search("查找")).hits).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    const original=readFileSync(journal.file,"utf8");
    writeFileSync(journal.file,original.replace("原稿","终稿"));
    expect((await search.search("原稿")).hits).toHaveLength(0);
    expect((await search.search("终稿")).hits).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(2);
    writeFileSync(path.join(home,"archived-sessions.json"),JSON.stringify({[journal.id]:Date.now()}));
    expect((await search.search("终稿")).hits).toHaveLength(0);
    writeFileSync(path.join(home,"archived-sessions.json"),"{}");
    writeFileSync(journal.file,original.replace(JSON.stringify(root),JSON.stringify(path.join(home,"demo-project"))));
    expect((await search.search("原稿")).hits).toHaveLength(0);
    search.close();
    writeFileSync(journal.file,original);
    expect((await search.search("原稿")).hits).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(3);
  }finally{read.mockRestore()}
});
