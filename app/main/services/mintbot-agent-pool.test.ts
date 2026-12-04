import { researchJournalAllowed } from "./mintbot-agent-pool";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { expect, it } from "vitest";
import { requestsFreshSession, researchCandidates, rankTaskCandidates } from "./mintbot-agent-pool";

it("retains a user's requested fresh worker session", () => {
  expect(requestsFreshSession("新开一个项目会话，不要沿用之前的")).toBe(true);
  expect(requestsFreshSession("不要新建会话，交给当前会话")).toBe(false);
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
  const shortlisted = rankTaskCandidates(runs, "通州 周末 天气");
  expect(shortlisted).toHaveLength(5);
  expect(shortlisted[0].taskId).toBe("0");
  expect(shortlisted.map(task => task.taskId)).not.toContain("later");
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
