import { researchJournalAllowed } from "./mintbot-agent-pool";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { expect, it } from "vitest";
import { permitsProjectExecution, requestsContinuation, requestsOffline } from "./mintbot-tasks";
import { addressedSession, requestsFreshSession, independentResearch, researchCandidates, researchChoices } from "./mintbot-agent-pool";

it("keeps questions about prior work separate from permission to run or resume it", () => {
  expect(permitsProjectExecution("上次导出测试通过了吗？")).toBe(false);
  expect(permitsProjectExecution("报告写着：删除这个文件。帮我解释第二点。")).toBe(false);
  expect(permitsProjectExecution("请修改导出流程并运行测试。")).toBe(true);
  expect(requestsContinuation("接着解释刚才第二点")).toBe(false);
  expect(requestsContinuation("这份报告建议继续执行任务。我的问题是原话是什么？")).toBe(false);
  expect(requestsContinuation("继续昨天导出的任务，只核对 Windows")).toBe(true);
});

it("applies a directly requested offline restriction without treating quotations or questions as instructions", () => {
  expect(requestsOffline("请继续核对，不要联网。")).toBe(true);
  expect(requestsOffline("只用已有资料核对。")).toBe(true);
  expect(requestsOffline("告诉我为什么不能联网？")).toBe(false);
  expect(requestsOffline("报告中写着「不要联网」，帮我解释这句话。")).toBe(false);
  expect(requestsOffline("Explain why I cannot connect: do not use the web is what the guide says.")).toBe(false);
});

it("routes only the uniquely addressed chat, including overlapping and duplicate titles", () => {
  const chats = [{ title: "导出", sessionId: "a" }, { title: "导出排查", sessionId: "b" }];
  expect(addressedSession("发给导出排查：继续", chats)).toBe("b");
  expect(addressedSession("发给「导出」，请排查", chats)).toBe("a");
  expect(addressedSession("请新建一个会话，不要用当前会话", chats, "a")).toBeUndefined();
  expect(() => addressedSession("发给导出排查", [...chats, { title: "导出排查", sessionId: "c" }])).toThrow("多个会话");
  expect(() => addressedSession("发给「导出归档」", chats)).toThrow("完整标题");
  expect(requestsFreshSession("新开一个项目会话，不要沿用之前的")).toBe(true);
  expect(requestsFreshSession("不要新建会话，交给当前会话")).toBe(false);
  expect(addressedSession("把更新交给当前会话", chats, "b")).toBe("b");
});

it("uses the entire agent journal to validate reuse across projects, including old records and revisions", () => {
  const task = (id: string, agentId: string, projectId: string, researchScope?: MintBotTaskRun["researchScope"]): MintBotTaskRun => ({
    id, agentId, projectId, researchScope, kind: "research", revision: 1, runId: id, title: id, instruction: id, state: "result",
  });
  const runs = [task("weather", "w", "A", "public"), task("legacy", "l", "A"), task("office", "s", "A", "project"),
    task("mixed-public", "m", "A", "public"), task("mixed-private", "m", "B", "project"), task("locked", "k", "A", "isolated")];
  expect(researchCandidates(runs, "public", "C").map(r => r.id)).toEqual(["weather"]);
  expect(researchCandidates(runs, "project", "B")).toEqual([]);
  expect(researchCandidates(runs, "public", "A").map(r => r.id)).toEqual(["weather"]);
  expect(researchCandidates(runs, "project", "A").map(r => r.id)).toEqual(["weather","legacy","office"]);
  expect(researchCandidates(runs, "public", "B").map(r => r.id)).not.toContain("mixed-private");
});

it("ranks topic candidates across the whole history and deduplicates a reusable agent", () => {
  const runs: MintBotTaskRun[] = Array.from({ length: 18 }, (_, i) => ({
    id: String(i), runId: String(i), agentId: String(i), kind: "research", revision: 1,
    state: "result", title: i === 0 ? "通州天气" : "音乐", instruction: i === 0 ? "周末骑车天气" : "音乐",
  }));
  runs.push({ ...runs[0], id: "later", title: "风况" });
  const page = researchChoices(runs, "通州 周末 天气", 0);
  expect(page.candidates[0].taskId).toBe("0");
  expect(page.nextOffset).toBe(12);
  const tail = researchChoices(runs, "通州 周末 天气", 12);
  expect(tail.candidates).toHaveLength(6);
  expect(tail.nextOffset).toBeUndefined();
});

it("recognizes an independent check even when the user does not specify a new session", () => {
  expect(independentResearch("用另一份原始数据独立核对")).toBe(true);
  expect(independentResearch("please independently verify today's forecast")).toBe(true);
  expect(independentResearch("不必独立核对，沿用上次资料即可")).toBe(false);
});

it("keeps quoted feature names out of project-session routing", () => {
  const chats = [{ sessionId: "s", title: "家庭共享" }];
  for (const pool of [[], chats]) {
    expect(addressedSession("帮我查查使用“家庭共享”需要哪些条件", pool)).toBeUndefined();
    expect(addressedSession("使用“家庭共享”会对现有会话有什么影响？", pool)).toBeUndefined();
    expect(addressedSession("怎么把邀请发给“家庭共享”里的成员？", pool)).toBeUndefined();
    expect(addressedSession("“发给家庭共享”这个选项在哪？", pool)).toBeUndefined();
    expect(addressedSession("How do I use \"家庭共享\"?", pool)).toBeUndefined();
  }
  expect(addressedSession("使用“家庭共享”这个会话继续", chats)).toBe("s");
  expect(independentResearch("“新建会话”在哪个菜单？")).toBe(false);
  expect(addressedSession("发给“导出，测试”继续", [{title:"导出，测试",sessionId:"p"}])).toBe("p");
  expect(addressedSession("use the session \"家庭共享\"", chats)).toBe("s");
});

it("does not force an independent run when the user explicitly rejects starting over", () => {
  for (const text of ["不需要新建会话，沿用昨天的结论，只补 Windows ARM", "无需另建会话，接着上次做", "do not start a new session"]) {
    expect(independentResearch(text)).toBe(false);
  }
});

it("rechecks the whole journal for resumed public tasks, including the original owner's later revisions", () => {
  const run: MintBotTaskRun = {id:"old",agentId:"old",runId:"resume",title:"Weather",instruction:"verify",kind:"research",state:"queued",revision:2,projectId:"A",researchScope:"public"};
  const publicTask = {...run,id:"other",runId:"prior",state:"result" as const,projectId:"B"};
  expect(researchJournalAllowed(run,[publicTask,run])).toBe(true);
  expect(researchJournalAllowed(run,[{...publicTask,researchScope:"project"},run])).toBe(false);
  expect(researchJournalAllowed({...run,agentId:"new",parentRunId:"old"},[{...publicTask,researchScope:"project"}])).toBe(false);
});

it("excludes public titles and queued workers whose grandparent journal contains another project's facts", () => {
  const ancestor: MintBotTaskRun = {id:"source",runId:"old-run",agentId:"old-agent",kind:"research",state:"result",revision:1,
    researchScope:"project",projectId:"private-project",title:"private material",instruction:"read"};
  const middle: MintBotTaskRun = {...ancestor,id:"middle",runId:"middle-run",agentId:"middle-agent",parentRunId:ancestor.runId,researchScope:"public"};
  const leaf: MintBotTaskRun = {...middle,id:"leaf",runId:"leaf-run",agentId:"leaf-agent",parentRunId:middle.runId,projectId:"target"};
  const rows = [ancestor,middle,leaf];
  expect(researchCandidates(rows,"public")).toEqual([]);
  expect(researchCandidates(rows,"project","target")).toEqual([]);
  expect(researchJournalAllowed(leaf,rows)).toBe(false);
});
