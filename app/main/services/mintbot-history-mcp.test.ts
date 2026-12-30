import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ProjectService } from "./project-service";
import { projectSessionStatus, createMintBotHistoryTools, historyServer, type MintBotProjectReader } from "./mintbot-history-mcp";
import { readProjectSession, readProjectSessionBranch, selectedRange } from "./project-session-read";
import { getDefineToolFn } from "./pi-sdk";
import { createProjectMemoryReadTool } from "./mintbot-project-memory";
import { memoryFile } from "./memory/markdown";
import { appendProjectHistory } from "./memory/project-history";
import { writeDocument } from "./memory/document-store";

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

it("searches project memory across closed projects only on demand and keeps each hit's scope", async () => {
  let enabled = true;
  const reader = createProjectMemoryReadTool(await getDefineToolFn(), projects, () => home,
    () => enabled, ids => ({ projects: ids }));
  const read = (input: Record<string, unknown>) => reader.execute("lookup", input, undefined, undefined, {} as never);
  const directory = await read({});
  expect(JSON.parse((directory.content[0] as {text:string}).text)).toEqual({
    projects:[{id:"a",name:"已关闭的项目"},{id:"b",name:"导出项目"}],
  });
  expect(directory.details).toEqual({});
  await read({ query: "还没有的记录" });
  expect(readdirSync(home)).toEqual([]);

  writeDocument(memoryFile(home), "- 全局专有词：客户甲。");
  writeDocument(memoryFile(home, "not-registered"), "- 未登记项目的客户甲。");
  writeDocument(memoryFile(home, "a"), "- 客户甲已经确认交期。");
  writeDocument(memoryFile(home, "b", true), "- 客户甲的导出报告。");
  const page = await read({ query: "客户甲" });
  expect(page.details).toEqual({ projects: ["a", "b"] });
  const text = (page.content[0] as {text:string}).text;
  expect(JSON.parse(text).hits).toHaveLength(2);
  expect(text).not.toMatch(/全局专有词|未登记项目/u);
  const scoped = await read({ project: "导出项目" });
  expect(scoped.details).toEqual({ projects: ["b"] });
  await expect(read({project:"../a"})).rejects.toThrow("未找到登记项目");
  enabled = false;
  await expect(read({})).rejects.toThrow("关闭记忆");
  await expect(read({query:"客户甲"})).rejects.toThrow("关闭记忆");
});

it("omits a source-backed history note after its chat is removed and preserves handwritten history", async () => {
  const {file,id} = journal(b, [msg("question",null,"user","客户乙关心交期。"), msg("answer","question","assistant","周三交付。",{stopReason:"stop"})]);
  const archive = memoryFile(home, "b", true);
  writeDocument(archive, "客户乙手工补充。\n");
  const note = { date:"2026-12-01", sessionId:id, turnRef:"question", summary:"客户乙确认周三交付。" };
  appendProjectHistory(archive, [note]);
  appendProjectHistory(archive, [{ ...note, summary:"同一轮重试时的另一种写法。" }]);
  const reader = createProjectMemoryReadTool(await getDefineToolFn(), projects, () => home, () => true, () => ({}));
  const search = async () => JSON.parse(((await reader.execute("lookup", {query:"客户乙"}, undefined, undefined, {} as never)).content[0] as {text:string}).text);
  expect((await search()).hits).toHaveLength(2);
  expect(readFileSync(archive,"utf8")).not.toContain("另一种写法");
  rmSync(file);
  expect((await search()).hits).toMatchObject([{ text:"客户乙手工补充。" }]);
});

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
  expect(match).toMatchObject({ hits: [{ turnRef: "u1", sessionId: id, kind:"user" },{ turnRef:"u1", kind:"final" }] });
  const search={action:"search_turns",project:"b",query:"导出",limit:1};
  const first=await run(search);
  if(!("nextCursor" in first)||!first.nextCursor)throw new Error("missing intra-turn cursor");
  expect(await run({...search,cursor:first.nextCursor})).toMatchObject({hits:[{kind:"final",turnRef:"u1"}]});
  expect(await run({ action: "search_turns", project: "b", query: "导出", day: "2026-12-02" })).toMatchObject({
    hits: [],
  });
  expect(await run({ action: "read_turns", project: "b", sessionId: id, turns:"last:1" })).toMatchObject({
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
  const branch = await readProjectSessionBranch(original.id,b,home);
  expect(branch.some(entry => entry.type === "message" && entry.message.role === "assistant")).toBe(true);
  expect(await readProjectSessionBranch(original.id,a,home)).toEqual([]);
  expect(readFileSync(original.file, "utf8")).toEqual(before);
});

it("previews authorized matches, exposing the next cursor and explicit full results", async () => {
  const body = "开".repeat(400) + "核对" + "末".repeat(500);
  for(let i=0;i<23;i++) journal(b,[msg("one",null,"user",body)]);
  journal(a,[msg("one",null,"user","核对另一项目")]);
  const request = {action:"search_turns",project:"b",query:"核对"};
  const result = await run(request);
  if (!("hits" in result)) throw new Error("missing search results");
  expect(result.hits).toHaveLength(10);
  expect(result.hits.every(hit=>hit.truncated && hit.snippet.includes("核对"))).toBe(true);
  expect(result.nextCursor).toBeTruthy();
  const all=await run({...request,limit:30,maxChars:1000});
  if(!("hits" in all))throw new Error("no results");
  expect(all.hits).toHaveLength(23);
  expect(all.hits.every(hit=>hit.snippet===body)).toBe(true);
  expect(all.nextCursor).toBeNull();
  expect(await run({...request,limit:1,maxChars:3})).toMatchObject({hits:[{snippet:"核对末",truncated:true}]});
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

it("offers all titles without bodies, filters resolved titles, and searches text directly",async()=>{
  const first=journal(b,[msg("one",null,"user","正文关键词")]);
  const second=journal(b,[msg("two",null,"user","Fallback 主题")]);
  writeFileSync(path.join(home,"session-titles.json"),JSON.stringify({[first.id]:"接口方案"}));
  const list={action:"list_sessions",project:"b"};
  const directory=await run(list);
  expect(directory).toMatchObject({total:2});
  expect(JSON.stringify(directory)).not.toContain("正文关键词");
  expect(await run({...list,query:"FALLBACK",limit:1})).toMatchObject({total:1,sessions:[{sessionId:second.id}]});
  expect(await run({...list,query:"正文关键词"})).toMatchObject({total:0,sessions:[]});
  expect(await run({action:"search_turns",project:"b",query:"正文关键词"})).toMatchObject({hits:[{sessionId:first.id}]});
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

it.each(["project_access_denied","device_offline"] as const)("passes %s to the model without inventing an empty-catalog receipt", async status => {
  const onRead = vi.fn();
  const restricted = {status,message:"本机项目目录未读到。"};
  const reader: MintBotProjectReader = {read:async()=>restricted};
  const [tool] = createMintBotHistoryTools(await getDefineToolFn(),projects,onRead,undefined,undefined,reader);
  const response = await tool.execute("lookup",{action:"list_projects"},undefined,undefined,{} as never);
  expect((response.content[0] as {text:string}).text).toBe(JSON.stringify(restricted));
  expect(response.details).toEqual({});
  expect(onRead).not.toHaveBeenCalled();
});

it("preserves target device status and only resolves missing states locally", async () => {
  const busy = {busy:true,running:true,sdkIdle:false,waiting:false,compacting:false,pendingAsks:[]};
  expect(projectSessionStatus({...busy,waiting:true})).toBe("waiting");
  expect(projectSessionStatus({...busy,compacting:true})).toBe("compacting");
  expect(projectSessionStatus({...busy,running:false,busy:false})).toBe("idle");
  const reader = {read:async()=>({projectId:"b", sessions:[{sessionId:"remote",status:"waiting"},
    {sessionId:"local"},{sessionId:"offline"}]})} as unknown as MintBotProjectReader;
  const status=vi.fn((id:string)=>id==="local"?projectSessionStatus(busy):undefined);
  const [tool]=createMintBotHistoryTools(await getDefineToolFn(),projects,()=>({}),undefined,
    {source:()=>undefined,recent:async()=>null,status},reader);
  const result=await tool.execute("list",{action:"list_sessions",project:"b"},undefined,undefined,{} as never);
  expect(JSON.parse((result.content[0] as {text:string}).text).sessions).toMatchObject([
    {status:"waiting"},{status:"running"},{status:"unknown"}]);
  expect(status).not.toHaveBeenCalledWith("remote","b");
});

it("returns plain native MCP text without journal fields or escape noise", async () => {
  mkdirSync(b);
  const code='结果：\n```json\n{"answer": "正常"}\n```';
  const {id}=journal(b,[
    msg("one",null,"user","用户原文，不能省略"),
    msg("step","one","assistant",[{type:"text",text:code},{type:"thinking",thinking:"PRIVATE_REASONING"},
      {type:"toolCall",id:"TOOL_ID",name:"web_search",arguments:{command:"PRIVATE_COMMAND"}}],{stopReason:"toolUse"}),
    msg("out","step","toolResult",[{type:"text",text:'error:\n{"result":2,"api_key":"redactme"}'}],
      {toolCallId:"TOOL_ID",toolName:"web_search",isError:true,details:{presentation:{kind:"web_search"},internal:"PRIVATE_DETAILS"}}),
    msg("privatecall","out","assistant",[{type:"toolCall",id:"private-call",name:"read",arguments:{path:"DO_NOT_REPLAY_PATH"}}],{stopReason:"toolUse"}),
    msg("privateout","privatecall","toolResult",[{type:"text",text:"WITHDRAWN_PRIVATE_FILE"}],{toolCallId:"private-call",toolName:"read"}),
    msg("final","privateout","assistant",[{type:"text",text:"最终答复"}],{stopReason:"stop"}),
  ]);
  const [local,remote]=InMemoryTransport.createLinkedPair();
  const server=await historyServer(projects,()=>{},home);
  const client=new Client({name:"test-transcript",version:"1"});
  await server.connect(remote);await client.connect(local);
  try {
    const result=await client.callTool({name:"project_session_read",arguments:{action:"read_turns",project:"b",sessionId:id}});
    const first=(result.content as {text:string}[])[0]!.text;
    expect(first).toContain("── 第 1 轮 ──");
    expect(first).toContain(code);
    expect(first.indexOf("用户原文，不能省略")).toBeGreaterThan(0);
    expect(first.indexOf("用户原文，不能省略")).toBeLessThan(first.indexOf(code));
    expect(first.indexOf(code)).toBeLessThan(first.indexOf("最终答复"));
    expect(first).not.toMatch(/工具错误|error:|WITHDRAWN_PRIVATE_FILE/);
    expect(first).not.toMatch(/PRIVATE_|TOOL_ID|redactme|WITHDRAWN_PRIVATE_FILE|DO_NOT_REPLAY_PATH|\\\\n/);
    expect(result.structuredContent).toBeUndefined();
    const args={action:"read_turns",project:"b",sessionId:id} as const;
    const evidence=await client.callTool({name:"project_session_read",arguments:{...args,evidence:true}});
    const evidenceText=(evidence.content as {text:string}[])[0]!.text;
    expect(evidenceText.indexOf(code)).toBeLessThan(evidenceText.indexOf("工具错误"));
    expect(evidenceText.indexOf("工具错误")).toBeLessThan(evidenceText.indexOf("最终答复"));
    expect(evidenceText).toContain('error:\n{"result":2,"api_key":"***"}');
    expect(evidenceText).not.toMatch(/PRIVATE_|TOOL_ID|redactme|WITHDRAWN_PRIVATE_FILE|DO_NOT_REPLAY_PATH/);
    const machine=await run(args);
    expect(machine).toMatchObject({sessionId:id,turns:[{turnRef:"one",state:"answered"}]});
    expect(machine).not.toHaveProperty("plainText");
    const [tool]=createMintBotHistoryTools(await getDefineToolFn(),projects,()=>({}),undefined,undefined,{
      read(raw,signal,at,transcript) {return readProjectSession(projects,raw,signal,home,at,undefined,transcript);},
    });
    const adapted=await tool.execute("test",args,undefined,undefined,{} as never);
    expect(adapted.content[0]).toMatchObject({type:"text",text:first});
    expect(adapted.details).toMatchObject({mintbotDeviceRead:{action:"read_turns",sessionId:id,evidence:false}});
    const explicit=await tool.execute("test",{...args,evidence:true},undefined,undefined,{} as never);
    expect(explicit.content[0]).toMatchObject({type:"text",text:evidenceText});
    expect(explicit.details).toMatchObject({mintbotDeviceRead:{action:"read_turns",sessionId:id,evidence:true}});
    await expect(run({action:"read_turns",project:"a",sessionId:id})).rejects.toThrow("无法唯一定位");
  } finally {await client.close();await server.close();}
});
