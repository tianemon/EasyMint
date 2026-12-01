import { mkdtempSync, mkdirSync, realpathSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ProjectService } from "./project-service";
import { historyServer, callLocalAab, localAabEntry } from "./mintbot-history-mcp";
import { readProjectSession, selectedRange } from "./project-session-read";

vi.mock("electron", () => ({ app: {}, ipcMain: {}, BrowserWindow: {} }));
let home: string, a: string, b: string;
let projects: Pick<ProjectService, "list">;
const day = new Date(2026, 11, 1, 12).toISOString(),
  next = new Date(2026, 11, 2, 9).toISOString();
const dir = (cwd: string) =>
  path.join(home, "agent", "sessions", "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--");
function journal(cwd: string, entries: object[], headerCwd = cwd, version = 3) {
  const id = randomUUID();
  mkdirSync(dir(cwd), { recursive: true });
  const file = path.join(dir(cwd), day.replaceAll(":", "-") + "_" + id + ".jsonl");
  writeFileSync(
    file,
    [{ type: "session", id, cwd: headerCwd, timestamp: day, version }, ...entries]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n",
  );
  return { file, id };
}
function msg(
  id: string,
  parentId: string | null,
  role: string,
  content: unknown,
  rest: Record<string, unknown> = {},
  timestamp = day,
) {
  return { type: "message", id, parentId, timestamp, message: { role, content, ...rest } };
}
function run(input: object) {
  return readProjectSession(projects, input, undefined, home);
}
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "em-history-test-"));
  a = path.join(home, "A");
  b = path.join(home, "B");
  const rows = [
    { id: "a", name: "已关闭的项目", path: a, exists: false },
    { id: "b", name: "导出项目", path: b, exists: true },
  ];
  projects = { list: () => rows } as Pick<ProjectService, "list">;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("lists all registered projects over MCP and leaves a closed project's filesystem untouched", async () => {
  const server = await historyServer(projects, () => {}, home),
    client = new Client({ name: "fixture", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(remote);
    await client.connect(local);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["project_session_read"]);
    const result = await client.callTool({ name: "project_session_read", arguments: { action: "list_projects" } });
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify({ projects: projects.list(), total: 2, nextOffset: null }) },
    ]);
    expect(await run({ action: "list_sessions", project: "a" })).toMatchObject({ sessions: [] });
    expect(readdirSync(home)).toEqual([]);
  } finally {
    await client.close();
    await server.close();
  }
});

it("searches the active branch by message date, then reads the exact turn and its evidence", async () => {
  const { id, file } = journal(b, [
    msg("u1", null, "user", "昨天的导出验证做到哪了"),
    msg("abandoned", "u1", "assistant", "两个平台全通过", { stopReason: "stop" }),
    msg(
      "t1",
      "u1",
      "assistant",
      [
        { type: "thinking", thinking: "SECRET" },
        { type: "toolCall", id: "c1", name: "bash", arguments: { command: "test export" } },
        { type: "text", text: "让我看看" },
      ],
      { stopReason: "toolUse" },
    ),
    msg("out", "t1", "toolResult", [{ type: "text", text: "macOS 12 checks passed" }], {
      toolCallId: "c1",
      toolName: "bash",
      isError: false,
    }),
    msg("reply", "out", "assistant", "macOS 导出通过。Windows 待验。", { stopReason: "stop" }),
    msg("u2", "reply", "user", "今天聊别的", {}, next),
    msg("retry", "u2", "assistant", "未完成的回答", { stopReason: "aborted" }, next),
  ]);
  const original = readFileSync(file, "utf8");
  const match = await run({ action: "search_turns", project: "导出项目", query: "导出", day: "2026-12-01" });
  expect(match).toMatchObject({ hits: [{ turnRef: "u1", sessionId: id }] });
  expect(await run({ action: "search_turns", project: "b", query: "导出", day: "2026-12-02" })).toMatchObject({
    hits: [],
  });
  expect(await run({ action: "read_turns", project: "b", sessionId: id })).toMatchObject({
    turns: [{ state: "aborted" }],
  });
  const normal = await run({ action: "read_turns", project: "b", sessionId: id, turnRef: "u1" });
  expect(normal).toMatchObject({ text: expect.stringContaining("Windows 待验") });
  expect(JSON.stringify(normal)).not.toMatch(/工具记录|两个平台全通过|SECRET|让我看看/);
  const details = await run({ action: "read_turns", project: "b", sessionId: id, turnRef: "u1", evidence: true });
  expect(details).toMatchObject({ text: expect.stringContaining("bash test export") });
  expect(details).toMatchObject({ text: expect.stringContaining("12 checks passed") });
  await expect(run({ action: "read_turns", project: "a", sessionId: id })).rejects.toThrow("定位");
  expect(readFileSync(file, "utf8")).toBe(original);
});

it("keeps legacy references stable without migrating the source or admitting colliding paths", async () => {
  const original = journal(
    b,
    [
      msg("ignored", null, "user", "验证导出"),
      msg("alsoIgnored", null, "assistant", "旧版结论", { stopReason: "stop" }),
    ],
    b,
    1,
  );
  journal(b, [msg("private", null, "user", "不属于此项目")], b + "-other");
  const before = readFileSync(original.file, "utf8");
  const hits = await run({ action: "search_turns", project: "b", query: "验证" });
  if (!("hits" in hits) || !hits.hits) throw new Error("missing hits");
  expect(
    await run({ action: "read_turns", project: "b", sessionId: original.id, turnRef: hits.hits[0].turnRef }),
  ).toMatchObject({ text: expect.stringContaining("旧版结论") });
  expect(await run({ action: "list_sessions", project: "b" })).toMatchObject({ total: 1 });
  expect(readFileSync(original.file, "utf8")).toEqual(before);
});

it("continues hits and long text without substituting a recent answer", async () => {
  const long = "正".repeat(240);
  const { id } = journal(b, [
    msg("one", null, "user", "核对1"),
    msg("first", "one", "assistant", long, { stopReason: "stop" }),
    msg("two", "first", "user", "核对2"),
  ]);
  const page = await run({ action: "search_turns", project: "b", query: "核对", limit: 1 });
  if (!("nextCursor" in page)) throw new Error("missing cursor");
  expect(
    await run({ action: "search_turns", project: "b", query: "核对", limit: 1, cursor: page.nextCursor }),
  ).toMatchObject({ hits: [{ turnRef: "one" }] });
  const request = { action: "read_turns", project: "b", sessionId: id, turns: "1" };
  const result = await run({ ...request, maxChars: 200 });
  if (!("nextCharOffset" in result) || !result.nextCharOffset) throw new Error("missing continuation");
  const rest = await run({ ...request, charOffset: result.nextCharOffset });
  expect(result.text + ("text" in rest ? rest.text : "")).toContain(long);
  expect(selectedRange("around:4±2", 9)).toEqual([2, 6]);
});

it("keeps the full installed AAB behind its own MCP entry and supports cancellation", async () => {
  const old = process.env.PATH;
  try {
    process.env.PATH = home;
    await expect(localAabEntry()).rejects.toThrow("没有找到");
    const pkg = path.join(home, "node_modules", "@tianemon", "ai-agent-bridge");
    mkdirSync(path.join(pkg, "bin"), { recursive: true });
    writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@tianemon/ai-agent-bridge" }));
    const entry = path.join(pkg, "bin", "aab.mjs");
    writeFileSync(
      entry,
      `import readline from "node:readline";readline.createInterface({input:process.stdin}).on("line",l=>{const m=JSON.parse(l);if(m.id===undefined)return;const result=m.method==="initialize"?{protocolVersion:m.params.protocolVersion,serverInfo:{name:"aab",version:"fixture"},capabilities:{tools:{}}}:{content:[{type:"text",text:m.params.name+" "+m.params.arguments.query}]};console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}));});`,
    );
    expect(await localAabEntry()).toBe(realpathSync(entry));
    expect(
      (await callLocalAab({ action: "session_grep", agent: "codex", query: "export" }, home)).content[0].text,
    ).toBe("session_grep export");
    await expect(callLocalAab({ action: "session_list" }, home, AbortSignal.abort())).rejects.toThrow();
  } finally {
    process.env.PATH = old;
  }
});

it("resolves duplicate names explicitly and reports unreadable sessions alongside healthy ones", async () => {
  const rows = projects.list();
  projects = { list: () => [...rows, { ...rows[0], name: rows[1].name, id: "duplicate" }] };
  expect(await run({ action: "list_sessions", project: "导出项目" })).toMatchObject({
    status: "ambiguous_project",
    projects: [{ id: "b" }, { id: "duplicate" }],
  });
  const bad = journal(b, []),
    good = journal(b, [msg("user", null, "user", "检查导出")]);
  writeFileSync(bad.file, readFileSync(bad.file, "utf8") + "{unfinished");
  writeFileSync(path.join(home, "session-titles.json"), JSON.stringify({ [good.id]: "导出检查" }));
  expect(await run({ action: "list_sessions", project: "b" })).toMatchObject({
    sessions: expect.arrayContaining([
      expect.objectContaining({ sessionId: bad.id, readable: false }),
      expect.objectContaining({ sessionId: good.id, title: "导出检查" }),
    ]),
  });
  expect(await run({ action: "search_turns", project: "b", query: "检查" })).toMatchObject({
    hits: [{ sessionId: good.id }],
    unavailable: [bad.id],
  });
});

it("continues from the saved turn after another message is appended", async () => {
  const j = journal(b, [msg("one", null, "user", "核对原版"), msg("two", "one", "user", "核对新版")]);
  const request = { action: "search_turns", project: "b", query: "核对", limit: 1 };
  const first = await run(request);
  if (!("nextCursor" in first)) throw new Error("missing cursor");
  writeFileSync(
    j.file,
    readFileSync(j.file, "utf8") + JSON.stringify(msg("three", "two", "user", "核对追加")) + "\n",
  );
  expect(await run({ ...request, cursor: first.nextCursor })).toMatchObject({
    hits: [{ turnRef: "one" }],
    nextCursor: null,
  });
});

it("uses the question's local day when a relative history search runs after midnight", async () => {
  journal(b,[msg("y",null,"user","核对第一份"),msg("today","y","user","核对第二份",{},next)]);
  const requestedAt = new Date(2026,11,2,23,58);
  const result = await readProjectSession(projects,{action:"search_turns",project:"b",query:"核对",day:"昨天"},undefined,home,requestedAt);
  expect(result).toMatchObject({hits:[{turnRef:"y"}]});
});
