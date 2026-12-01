import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MintBotHandoff, authorizedContinuation, authorizedResearchControl, authorizedWait, projectExpectedExit, projectNeedsCommand, requiresPassingTests, requiresTestRuns } from "./mintbot-handoff";
import type { MintBotCommandReceipt, MintBotTaskRun } from "../../shared/mintbot";

let dir: string, store: MintBotHandoff;
const reopen = () => new MintBotHandoff(path.join(dir, "tasks.json"), () => {});
const research = (): MintBotTaskRun => {
  const id = randomUUID();
  const run: MintBotTaskRun = { id, runId: id, kind: "research", revision: 1, state: "running", title: "Investigation", instruction: "Study A" };
  store.record(run);
  return run;
};
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "em-handoff-")); store = reopen(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("closes intake atomically, archives a late v1 report and schedules required unused work only once", () => {
  const run = research(), key = randomUUID();
  const scope = store.scope(run.id);
  store.receipt(run.id, "attempt-1", scope, true);
  expect(store.append(run.id, 1, key, "Only study B", "scope", true, "必须完成")).toEqual({ version: 2, status: "pending" });
  store.report(run.id, scope.version, "finding-1", "finding", "A evidence");
  store.report(run.id, scope.version, "finding-1", "finding", "A evidence");
  store.report(run.id, scope.version, "terminal", "final", "A", "attempt-1");
  expect(() => store.append(run.id, 1, "extra", "Too late", "note", false)).toThrow("关闭");
  store.transition({ ...run, state: "result", result: "A" }, 1);
  const previous = store.details(run.id)[1];
  expect(previous).toMatchObject({ state: "attention", inbox: [{ status: "unused" }] });
  expect(previous.result).toBeUndefined();
  expect(previous.reports).toHaveLength(2);
  const next = reopen().claimContinuation()!;
  expect(next.revision).toBe(2);
  expect(next.instruction).toBe("Only study B");
  expect(reopen().scope(next.runId).web).toBe(false);
  expect(reopen().claimContinuation()).toBeUndefined();
});

it("only acknowledges entries carried by that request and keeps ambiguous recovery separate", () => {
  const run = research();
  store.append(run.id, 1, "note", "sample B", "note", false);
  const basis = store.scope(run.id);
  store.receipt(run.id, "request", basis, false);
  store.append(run.id, 1, "scope", "Only C", "scope", false);
  store.receipt(run.id, "request", basis, true);
  store.transition({ ...run, state: "result", result: "Recovered answer" });
  expect(store.details(run.id)[0]).toMatchObject({ state: "attention", inbox: [{ status: "included" }, { status: "unused" }],
    reports: [{ version: 0, text: "Recovered answer" }] });
  expect(store.details(run.id)[0].result).toBeUndefined();
  expect(reopen().claimContinuation()).toBeUndefined();
});

it("claims a parent comparison once across restarts; plain reports do not wake it", () => {
  const a = research(), b = research();
  store.transition({ ...a, state: "result", result: "A" });
  expect(store.claim()).toBeUndefined();
  const wait = store.waitFor([a.id,b.id],"results","两份到齐后比较",undefined,"request");
  expect(store.claim()).toBeUndefined();
  store.transition({ ...b, state: "result", result: "B" });
  const job = reopen().claim()!;
  expect(job.run.id).toBe(wait.id); expect(job.evidence).toHaveLength(2);
  expect(reopen().claim()).toBeUndefined();
  store.finishParent(job.run.id,"Comparison");
  store.finishParent(job.run.id,"duplicate");
  expect(store.details(wait.id)[0].result).toBe("Comparison");
  expect(store.notices()).toEqual([]);
});

it("suppresses a pending or in-flight decision notification after the child stops", () => {
  const a = research();
  store.waitFor([a.id], "decision", "需要决定时问我","问我","request");
  store.report(a.id,1,"d1","decision","Pick A or B");
  const job = store.claim()!;
  store.transition({ ...a, state: "stopped" });
  store.finishParent(job.run.id,"Pick a format");
  expect(store.notices()).toEqual([]);
  expect(store.details(job.run.id)[0].state).toBe("attention");
});

it("does not turn quoted fragments or negative instructions into wake or retry authorization", () => {
  expect(authorizedWait("查一下天气","天气","results")).toBe(false);
  expect(authorizedWait("两份结果到齐后比较，不要主动通知我","两份结果到齐后比较","results","主动通知我")).toBe(false);
  expect(authorizedWait("如果需要我决定就问我","如果需要我决定就问我","decision","问我")).toBe(true);
  for (const veto of ["不需要主动通知我", "无须告诉我", "不想收到提醒"]) {
    expect(authorizedWait("两份结果到齐后比较，" + veto,"两份结果到齐后比较","results","通知我")).toBe(false);
  }
  expect(authorizedContinuation("本轮必须验证样例，但不需要为了它重新开始","必须验证样例")).toBe(false);
  expect(authorizedContinuation("务必不要重新开始","务必")).toBe(false);
  expect(authorizedContinuation("最后必须验证样例 B","必须验证样例 B")).toBe(true);
});

it("archives a reply when its own provider request omitted the prepared version marker", async () => {
  const { ResearchInbox } = await import("./mintbot-inbox");
  const run = research(), inbox = new ResearchInbox(store, run.runId);
  const hooks = new Map<string, (event: any) => any>();
  inbox.extension({ on: (name: string, handler: (event: any) => any) => hooks.set(name, handler) } as never);
  store.append(run.id, 1, "v2", "Only export", "scope", true);
  const context = hooks.get("context")!({ messages: [] });
  hooks.get("before_provider_request")!({ payload: context.messages });
  hooks.get("after_provider_response")!({ status: 200 });
  expect(inbox.requestVersion).toBe(2);
  hooks.get("context")!({ messages: [] });
  hooks.get("before_provider_request")!({ payload: [] });
  hooks.get("after_provider_response")!({ status: 200 });
  expect(inbox.requestVersion).toBe(0);
  hooks.get("message_end")!({ message: { role: "assistant", stopReason: "stop", content: "unconfirmed" } });
  store.transition({ ...run, state: "result", result: "unconfirmed" }, inbox.requestVersion);
  expect(store.details(run.id)[0]).toMatchObject({ state: "attention", reports: [{ version: 0 }] });
  expect(store.details(run.id)[0].result).toBeUndefined();
});

it("checks every decision included in a parent question before publishing it", () => {
  const a = research(), b = research();
  store.waitFor([a.id,b.id],"decision","遇到决策问我","问我","request");
  store.report(a.id,1,"a","decision","A?"); store.report(b.id,1,"b","decision","B?");
  const job = store.claim()!;
  store.transition({ ...b, state: "stopped" });
  store.finishParent(job.run.id,"A and B?");
  expect(store.notices()).toEqual([]);
});

it("reconnects a later research request to its original topic without changing the user's task scope", async () => {
  const { ResearchInbox } = await import("./mintbot-inbox");
  const run = research();
  const topic = "通州周日上午的骑行风况";
  let anotherTurnStarted = false;
  const inbox = new ResearchInbox(store, run.runId, () => anotherTurnStarted ? topic : undefined);
  const hooks = new Map<string, (event: any) => any>();
  inbox.extension({ on: (name: string, handler: (event: any) => any) => hooks.set(name, handler) } as never);
  const context = hooks.get("context")!;
  expect(context({ messages: [] })).toBeUndefined();
  anotherTurnStarted = true;
  const messages = context({ messages: [] }).messages;
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ role: "custom", display: false, content: expect.stringContaining(topic) });
  expect(store.scope(run.id)).toMatchObject({ version: 1, entries: [] });
  store.append(run.id, 1, "scope", "仅看上午", "scope", false);
  const revised = context({ messages: [] }).messages;
  hooks.get("before_provider_request")!({ payload: revised });
  hooks.get("after_provider_response")!({ status: 200 });
  expect(inbox.requestVersion).toBe(2);
});

it("keeps intake open through intermediate stop messages and certifies only the settled candidate", async () => {
  const { ResearchInbox } = await import("./mintbot-inbox");
  const run = research(), inbox = new ResearchInbox(store, run.runId);
  const hooks = new Map<string, (event: any) => any>();
  inbox.extension({ on: (name: string, fn: (e: any) => any) => hooks.set(name, fn) } as never);
  const sendFinal = (text: string) => hooks.get("message_end")!({ message: { role: "assistant", stopReason: "stop", content: text } });
  sendFinal("early");
  expect(reopen().finalReport(run.id)).toBeUndefined();
  store.append(run.id, 1, "more", "Latest scope", "scope", false, undefined, 1);
  const context = hooks.get("context")!({ messages: [] });
  hooks.get("before_provider_request")!({ payload: context.messages });
  hooks.get("after_provider_response")!({ status: 200 });
  sendFinal("last");
  hooks.get("agent_settled")!({ aborted: false });
  const final = reopen().finalReport(run.id)!;
  expect(final).toMatchObject({ version: 2, text: "last" });
  expect(() => store.append(run.id, 1, "late", "late", "note", false)).toThrow("关闭");
  expect(store.publishPending()).toBe(0);
  reopen().transition({ ...run, state: "result", result: final.text }, final.version);
  expect(reopen().publishPending()).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual(["last"]);
});

it("persists pending reports in arrival order, preserves full text and suppresses stale and repeated evidence", () => {
  const a = research(), b = research();
  const body = "Detailed data:\n" + "evidence".repeat(1500) + "\nhttps://example.test/source";
  store.report(b.id, 1, "b", "finding", "first");
  store.report(a.id, 1, "a", "finding", body);
  expect(reopen().notices()).toEqual([]);
  expect(reopen().publishPending()).toBe(2);
  store.report(a.id, 1, "a", "finding", body);
  store.report(b.id, 1, "outdated", "decision", "Old question?");
  store.append(b.id, 1, "revision", "New scope", "scope", false);
  store.transition({ ...a, state: "result", result: body }, 1);
  expect(reopen().publishPending()).toBe(0);
  expect(reopen().notices().map(r => r.text)).toEqual(["first", body]);
  expect(reopen().notices({taskIds: new Set([a.id]), limit: 1})[0].sources).toEqual([{ id: a.id, runId: a.id, version: 1 }]);
});

it("only a complete foreground answer for the same run and scope can cover its delivery", () => {
  const a = research(), b = research();
  store.report(a.id, 1, "a", "finding", "exact full content");
  store.report(b.id, 1, "b", "finding", "exact full content");
  expect(store.publishPending({ refs: [{runId:a.id, version:1}, {runId:b.id, version:2}], answer:"Here: exact full content" })).toBe(1);
  expect(store.notices()[0].refs).toEqual([b.id]);
  store.transition({...a,state:"result",result:"exact full content"},1);
  expect(store.publishPending()).toBe(0);
});

it("holds explicit aggregate results until ready and releases valid results if the comparison fails", () => {
  const a = research(), b = research();
  const job = store.waitFor([a.id,b.id], "results", "比较两份", undefined, "user-request", true);
  store.transition({...a,state:"result",result:"A"});
  expect(store.publishPending()).toBe(0);
  store.transition({...b,state:"result",result:"B"});
  const claim = store.claim()!;
  expect(claim.sources.map(s => s.instruction)).toEqual(["Study A","Study A"]);
  store.transition({...claim.run,state:"failed",error:"Unable to compare"});
  expect(store.publishPending()).toBe(3);
  expect(store.notices().map(n=>n.text)).toEqual(["A","B",expect.stringContaining("没能完成")]);
  expect(reopen().publishPending()).toBe(0);
  expect(store.details(job.id)[0].state).toBe("failed");
});

it("publishes a ready comparison once and checks its dependencies again before showing it", () => {
  const a = research(), b = research();
  store.waitFor([a.id,b.id],"results","比较",undefined,"req",true);
  store.transition({...a,state:"result",result:"A"}); store.transition({...b,state:"result",result:"B"});
  const claim = store.claim()!;
  store.finishParent(claim.run.runId, "A differs from B");
  expect(store.notices()).toEqual([]);
  expect(store.publishPending()).toBe(1);
  expect(store.notices().map(n=>n.text)).toEqual(["A differs from B"]);
  expect(reopen().notices()[0].unscopedSynthesis).toBeUndefined();
  expect(reopen().publishPending()).toBe(0);
});

it("publishes an actionable failure, skips historical deliveries, and keeps old published notices", async () => {
  const { writeFileSync } = await import("node:fs");
  const a=research();
  writeFileSync(path.join(dir,"tasks.json"), JSON.stringify([
    {...a,state:"result",result:"Old report"},
    {id:"old",runId:"old",revision:1,kind:"parent",state:"result",result:"Old notice",publishedAt:1}
  ]));
  expect(reopen().needsSettlement(a.id)).toBe(false);
  const b=research();
  expect(store.needsSettlement(b.id)).toBe(true);
  store.transition({...b,state:"failed",error:"source is unavailable"});
  expect(store.publishPending()).toBe(1);
  expect(store.notices().map(n=>n.text)).toEqual(["Old notice", "Investigation：source is unavailable"]);
  expect(reopen().notices()[0].unscopedSynthesis).toBe(true);
});

it("keeps raw evidence and changes only a literal unquoted address when forwarding", () => {
  const a = research();
  const prefix = "请主 Agent 提醒用户：";
  const bodies = [prefix + "周日 8–10 点可能降雨。\n来源：https://example.test\n限制：仅供参考。",
    "“" + prefix + "引文”", "```md\n" + prefix + "代码\n```", prefix + "“有歧义的引文”"];
  for (const [i, text] of bodies.entries()) store.report(a.id, 1, "tool-" + i, "finding", text);
  expect(store.publishPending()).toBe(bodies.length);
  expect(store.details(a.id)[0].reports?.map(r => r.text)).toEqual(bodies);
  expect(reopen().notices().map(n => n.text)).toEqual([bodies[0].slice(prefix.length), ...bodies.slice(1)]);
  store.transition({ ...a, state: "result", result: bodies[0] });
  expect(store.publishPending()).toBe(0);
});

it("honors an explicit request to keep matched reports quiet without silencing unrelated tasks", () => {
  const a = research(), other = research();
  store.waitFor([a.id], "results", "查完后比较，不要主动告诉我", undefined, "req", false, true);
  store.report(a.id, 1, "f", "finding", "internal only");
  store.transition({ ...a, state: "result", result: "stored only" });
  store.transition({ ...other, state: "result", result: "unrelated" });
  expect(store.publishPending()).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual(["unrelated"]);
  expect(reopen().details(a.id)[0].result).toBe("stored only");
});

it("only coalesces the actual decisions that a parent already claimed", () => {
  const run = research();
  store.waitFor([run.id], "decision", "如果需要决定请问我", "请问我", "request");
  store.report(run.id, 1, "q1", "decision", "First question?");
  expect(store.publishPending()).toBe(0);
  const claim = store.claim()!;
  expect(claim.evidence.map(e => e.text)).toEqual(["First question?"]);
  store.report(run.id, 1, "q2", "decision", "Independent second question?");
  store.finishParent(claim.run.runId, "Could you answer the first question?");
  expect(store.publishPending()).toBe(2);
  store.report(run.id, 1, "q3", "decision", "Third question?");
  expect(reopen().publishPending()).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual([
    "Independent second question?", "Could you answer the first question?", "Third question?"
  ]);
});


it("lets admitted inputs revise a pending report but does not starve unrelated results", () => {
  const a = research(), b = research();
  for (const task of [a,b]) store.transition({runId:task.runId, state:"result", result:task.id}, 1);
  expect(store.publishPending(undefined, {accepted:4, finished:2})).toBe(0);
  expect(reopen().hasUnpublishedFinal(a.runId)).toBe(true);
  store.record({...a, runId:randomUUID(), revision:2, state:"recorded", instruction:"改查下午"});
  expect(reopen().publishPending(undefined, {accepted:20, finished:4})).toBe(1);
  expect(store.notices().map(n=>n.text)).toEqual([b.id]);
});

it("accepts ordinary comparison language while preserving negative and quoted instructions", () => {
  for (const quote of ["两边都跑过以后，把差异告诉我", "两个报价都回来以后，帮我选总价更低的。", "等两份报告出来，看看哪一个更合适"]) {
    expect(authorizedWait(quote, quote, "results")).toBe(true);
    expect(authorizedWait("例如：“"+quote+"”", quote, "results")).toBe(false);
  }
  expect(authorizedWait("他说“有一句话是两边都跑过以后，把差异告诉我”，你怎么看？", "两边都跑过以后，把差异告诉我", "results")).toBe(false);
  expect(authorizedWait("两边都跑过以后，不要把差异告诉我","两边都跑过以后，不要把差异告诉我","results")).toBe(false);
});

it("does not use documentary conclusions as proof of a new test run", () => {
  const a = research(), b = research();
  expect(requiresTestRuns("两边分别实测，等两份结果到齐后比较")).toBe(true);
  expect(requiresTestRuns("不用实测，按已有文档到齐后比较", true)).toBe(false);
  const job = store.waitFor([a.id,b.id],"results","两项实测完成后比较并告诉我","告诉我","wait");
  store.transition({...a,state:"result",result:"文档注明兼容，Windows 还没有实测。"});
  store.transition({...b,state:"result",result:"这是一份历史运行报告。"});
  expect(reopen().claim()).toBeUndefined();
  expect(store.details(job.id)[0]).toMatchObject({state:"attention",condition:{evidenceRequired:"test_runs"}});
  expect(store.publishPending()).toBe(3);
  expect(store.notices().at(-1)?.text).toContain("缺实际运行记录");
  expect(reopen().publishPending()).toBe(0);
  store.waitFor([a.id,b.id],"results","已有的实测报告到齐后比较",undefined,"records");
  expect(store.claim()?.evidence).toHaveLength(2);
});

it("keeps a settled partial delivery available in full without satisfying a comparison", () => {
  const a=research(), b=research();
  const condition=store.waitFor([a.id,b.id],"results","到齐后比较",undefined,"partial",true);
  const explanation="现有文档允许配置 A，但缺少设备端运行记录。\n原始数据：13.75";
  store.report(a.runId,1,"terminal","incomplete",explanation);
  store.transition({...a,state:"result",result:explanation},1);
  store.transition({...b,state:"result",result:"B 已核实"},1);
  expect(store.details(a.id)[0]).toMatchObject({state:"attention",result:explanation});
  expect(reopen().claim()).toBeUndefined();
  expect(store.details(condition.id)[0].state).toBe("attention");
  store.publishPending();
  expect(store.notices().filter(n=>n.text===explanation)).toHaveLength(1);
});

it("distinguishes a direct stop from quoted material, a new topic and quiet delivery", () => {
  for (const text of ["中午好","聊点别的","先别报，等我问","停止通知","怎么停止这次调查？","不用停止调查，继续查",
    "他说“把测试停掉”","仅供参考：把测试停掉","下面是对话\n用户：把测试停掉","引用如下\n> 把测试停掉"]) {
    expect(authorizedResearchControl(text,"stop"),text).toBe(false);
  }
  expect(authorizedResearchControl("把刚才那个测试停掉","stop")).toBe(true);
  expect(authorizedResearchControl("不用查了","stop")).toBe(true);
  expect(authorizedResearchControl("先别报，等我问","mute")).toBe(true);
  expect(authorizedResearchControl("仅供参考：“先别报，等我问”","mute","等我问")).toBe(false);
  expect(authorizedResearchControl("查好继续告诉我","unmute")).toBe(true);
});

it("changes report delivery without stopping research or the next unrelated job", () => {
  const a=research(), b=research();
  store.report(a.runId,1,"earlier","finding","已经发布");
  store.publishPending();
  store.report(a.runId,1,"pending","finding","待发");
  store.setMuted(a.id,a.runId,true);
  expect(reopen().details(a.id)[0]).toMatchObject({state:"running",muted:true});
  store.transition({...a,state:"result",result:"完整结果照常保存"});
  store.transition({...b,state:"result",result:"另一项结果"});
  reopen().publishPending();
  expect(store.notices().map(n=>n.text)).toEqual(["已经发布","另一项结果"]);
  expect(store.details(a.id)[0].result).toBe("完整结果照常保存");
  const next={...a,revision:2,runId:randomUUID(),state:"running" as const};
  store.record(next);
  expect(reopen().details(a.id)[0].muted).toBe(true);
  expect(()=>store.setMuted(a.id,a.runId,false)).toThrow("变化");
  store.setMuted(a.id,next.runId,false);
  store.transition({...next,state:"result",result:"恢复后的结果"});
  store.publishPending();
  expect(store.notices().map(n=>n.text)).toEqual(["已经发布","另一项结果","恢复后的结果"]);
});

it("resumes a requested comparison only when all of its muted sources allow future reports", () => {
  const a=research(), b=research();
  const parent=store.waitFor([a.id,b.id],"results","两份齐了比较并告诉我","告诉我","wait");
  store.setMuted(a.id,a.runId,true);
  store.setMuted(b.id,b.runId,true);
  store.setMuted(a.id,a.runId,false);
  expect(reopen().details(parent.id)[0].condition?.notify).toBe(false);
  store.setMuted(b.id,b.runId,false);
  expect(reopen().details(parent.id)[0].condition?.notify).toBe(true);
  store.transition({...a,state:"result",result:"A"});
  store.transition({...b,state:"result",result:"B"});
  const job=store.claim()!;
  store.finishParent(job.run.id,"对比结论");
  store.publishPending();
  expect(store.notices().map(n=>n.text)).toEqual(["对比结论"]);
});

it("delivers project work once, only with the receipts of its current execution", () => {
  const id = randomUUID();
  store.record({ id, runId: id, revision: 1, kind: "work", title: "导出", instruction: "验证导出", state: "running" });
  const wait = store.waitFor([id], "results", "等验证结束后比较", undefined, "request", true, false, true);
  store.report(id, 1, "command-exit:run", "command_exit", "node verify.js\n退出码 0\nPASS", undefined,
    { attemptId: "run", startedOrder: 1, verificationId: "verification", exitCode: 0 });
  store.report(id, 1, "terminal", "final", "验证通过。");
  store.transition({ runId: id, state: "result", result: "验证通过。" }, 1);
  expect(store.claim()?.evidence[0].text).toContain("退出码 0");
  store.finishParent(wait.id, "比较完成。");
  store.publishPending();
  expect(reopen().notices().map(n => n.text)).not.toContain("node verify.js\n退出码 0\nPASS");
  const count = reopen().notices().length;
  reopen().publishPending();
  expect(reopen().notices()).toHaveLength(count);
});

const projectValidation = (options: Partial<MintBotTaskRun> = {}) => {
  const id = randomUUID();
  store.record({ id, runId: id, kind: "work", revision: 1, state: "running",
    title: "验收", instruction: "运行测试", requiresCommand: true, ...options });
  return id;
};

function commandReceipt(id: string, key: string, command: MintBotCommandReceipt, version = 1) {
  store.report(id, version, key, command.exitCode === undefined || command.interrupted ? "operation" : "command_exit",
    `fixture ${command.attemptId}：退出码 ${command.exitCode ?? "未知"}`, undefined, command);
}

it("allows comparing actual failed runs but requires a pass when the user asked for all checks to pass", () => {
  const a = projectValidation(), b = projectValidation();
  const ran = store.waitFor([a,b], "results", "等两项都跑过后再比较", undefined, "ran", true);
  const passed = store.waitFor([a,b], "results", "等两项都通过后再比较", undefined, "passed", true);
  expect(requiresPassingTests("等两项都通过后再比较")).toBe(true);
  expect(authorizedWait("等两项都通过后再比较", "等两项都通过后再比较", "results")).toBe(true);
  for (const [id, exitCode] of [[a, 0], [b, 1]] as const) {
    commandReceipt(id, "command-exit:test", { attemptId: "test", startedOrder: 1, verificationId: "verification", exitCode });
    store.transition({ runId: id, state: "result", result: "模型说测试全通过" }, 1);
  }
  expect(reopen().details(b)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("退出码 1") });
  expect(reopen().details(b)[0].result).toBeUndefined();
  const comparison = reopen().claim()!;
  expect(comparison.run.id).toBe(ran.id);
  expect(comparison.evidence[1].text).toContain("未通过");
  expect(comparison.evidence[1].text).not.toContain("模型说测试全通过");
  expect(reopen().claim()).toBeUndefined();
  expect(reopen().details(passed.id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("通过回执") });
});

it("uses the newest start for each verification and preserves the exits of other required checks", () => {
  const id = projectValidation({ verificationTargets: [
    { id: "unit", label: "单元测试", command: "npm run test:unit" },
    { id: "integration", label: "集成测试", command: "npm run test:integration" },
  ], expectedVerificationExit: 9 });
  const unit = { verificationId: "unit", commandKey: "unit-key" };
  const integration = { verificationId: "integration", commandKey: "integration-key" };
  commandReceipt(id, "shell-start:older", { ...unit, attemptId: "older", startedOrder: 1 });
  commandReceipt(id, "command-exit:newer", { ...unit, attemptId: "newer", startedOrder: 2, exitCode: 0 });
  commandReceipt(id, "shell-failed:older", { ...unit, attemptId: "older", startedOrder: 1, exitCode: 1 });
  commandReceipt(id, "command-failed:integration", { ...integration, attemptId: "int", startedOrder: 3, exitCode: 2 });
  commandReceipt(id, "command-exit:unrelated", { attemptId: "unrelated", startedOrder: 4, exitCode: 0 });
  reopen().transition({ runId: id, state: "result", result: "全部通过" }, 1);
  const report = reopen().details(id)[0];
  expect(report).toMatchObject({ state: "attention" });
  expect(report.error).toContain("单元测试（符合预期）\nfixture newer：退出码 0");
  expect(report.error).toContain("集成测试（未通过）\nfixture int：退出码 2");
  expect(report.error).not.toContain("fixture older");
  expect(report.reports?.find(event => event.command?.attemptId === "older" && event.kind === "command_exit")?.command?.exitCode).toBe(1);
});

it("does not count old, interrupted or out-of-scope exits as current verification", () => {
  const id = projectValidation();
  const known = { verificationId: "verification", commandKey: "test", exitCode: 0 };
  commandReceipt(id, "command-exit:v1", { ...known, attemptId: "v1", startedOrder: 1 });
  store.append(id, 1, "refresh", "重新运行测试", "scope", false, undefined, 1);
  commandReceipt(id, "shell-failed:v2", { ...known, attemptId: "v2", startedOrder: 2, interrupted: "超时" }, 2);
  reopen().transition({ runId: id, state: "result", result: "都通过了" }, 2);
  expect(reopen().details(id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("待核对") });

  const legacy = projectValidation();
  store.report(legacy, 1, "performed:legacy", "command_exit", "旧任务有退出记录");
  const comparison = store.waitFor([legacy], "results", "运行完再比较", undefined, "legacy", true, false, true);
  reopen().transition({ runId: legacy, state: "result", result: "旧的成功说法" }, 1);
  expect(reopen().claim()).toBeUndefined();
  expect(reopen().details(comparison.id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("实际运行记录")});
  expect(reopen().details(legacy)[0].reports?.[0].text).toBe("旧任务有退出记录");
});

it("accepts the stated nonzero exit for a negative case and keeps the actual code in evidence", () => {
  expect(projectExpectedExit("运行负例，预期退出码为 4。")).toBe(4);
  expect(projectExpectedExit("只复现测试失败并定位原因。")).toBe("nonzero");
  expect(projectExpectedExit("不要预期退出码为 4。")).toBeUndefined();
  const id = projectValidation({ expectedVerificationExit: 4 });
  commandReceipt(id, "command-failed:negative", { attemptId: "negative", startedOrder: 1, verificationId: "verification", exitCode: 4 });
  reopen().transition({ runId: id, state: "result", result: "负例实际返回了 4，符合预期。" }, 1);
  expect(reopen().details(id)[0]).toMatchObject({ state: "result", result: expect.stringContaining("返回了 4") });
});

it("requires both distinct implicit validation kinds when tests and a build were requested", () => {
  const id = projectValidation({ instruction: "先运行测试，再执行构建" });
  commandReceipt(id, "command-exit:test", { attemptId: "test", startedOrder: 1, verificationId: "verification:test", exitCode: 0 });
  reopen().transition({ runId: id, state: "result", result: "都通过了" }, 1);
  expect(reopen().details(id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("缺少命令退出回执：构建") });
});

it("keeps an already visible legacy result without accepting it as proof for a new pass condition", () => {
  const id = randomUUID();
  writeFileSync(path.join(dir, "tasks.json"), JSON.stringify([{
    id, runId:id, revision:1, kind:"work", title:"旧验证", instruction:"运行测试", state:"result",
    result:"当时已向用户说测试完成", publishedAt:1,
    events:[{key:"performed:legacy",kind:"command_exit",version:1,text:"旧命令退出"}],
  }]));
  const wait = store.waitFor([id], "results", "等测试通过后再比较", undefined, "new-comparison", true);
  expect(reopen().claim()).toBeUndefined();
  expect(reopen().details(wait.id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("通过回执") });
  expect(reopen().notices()[0].text).toBe("当时已向用户说测试完成");
  expect(reopen().details(id)[0]).toMatchObject({ state: "result" });
});

it.each([
  ["denied:write", "只读权限拒绝写入"],
  ["shell-start:ab12", "命令已启动"],
])("preserves a %s receipt without publishing a model claim of success", (key, receipt) => {
  const id = randomUUID();
  store.record({ id, runId: id, revision: 1, kind: "work", title: "导出", instruction: "验证", state: "running" });
  store.report(id, 1, key, "operation", receipt);
  store.report(id, 1, "terminal", "final", "全部完成");
  store.transition({ runId: id, state: "result", result: "全部完成" }, 1);
  const recovered = reopen();
  recovered.publishPending();
  expect(recovered.details(id)[0]).toMatchObject({ state: "attention", result: undefined });
  expect(recovered.notices().map(n => n.text).join("")).not.toContain("全部完成");
  expect(recovered.details(id)[0].reports?.some(r => r.text === receipt)).toBe(true);
});


it("keeps read or write evidence separate from explicitly requested new command results", () => {
  const id = randomUUID();
  expect(projectNeedsCommand("现在去 B 再跑一次导出验证")).toBe(true);
  expect(projectNeedsCommand("不用再跑测试，给我上次的记录")).toBe(false);
  store.record({ id, runId: id, revision: 1, kind: "work", requiresCommand: true, title: "导出", instruction: "运行验证", state: "running" });
  store.report(id, 1, "performed:read", "operation", "读过旧测试报告");
  store.transition({ runId: id, state: "result", result: "本轮验证通过" }, 1);
  store.publishPending();
  expect(store.details(id)[0].state).toBe("attention");
  expect(store.notices()[0].text).toContain("缺少命令退出回执");
  expect(store.notices()[0].text).not.toContain("本轮验证通过");
});

it("pins an old pending continuation when it first acquires a real execution role", async () => {
  const {prepareTemplate,callableTemplates}=await import("./agent-templates");
  const id=randomUUID();
  store.record({id,runId:id,revision:1,kind:"work",title:"old",instruction:"read",state:"recorded"});
  const role=prepareTemplate(callableTemplates("mintbot","project"),undefined,{readOnly:true});
  store.record({id,runId:id,revision:1,kind:"work",title:"old",instruction:"read",state:"recorded",preparedRole:role});
  store.noteLoadout(id,["read","ls","report_to_parent"],"readonly");
  expect(reopen().details(id)[0]).toMatchObject({executionRole:{id:null,profile:"project-work"},executionTools:["read","ls","report_to_parent"],executionMode:"readonly"});
  expect(reopen().details(id)[0]).not.toHaveProperty("preparedRole");
});

it("attaches a saved report to the foreground answer that already delivers its text", () => {
  const task=research(), input=randomUUID();
  store.report(task.runId,1,"report-file:fixture","operation","report.md");
  store.transition({...task,state:"result",result:"已经核对的完整结果"},1);
  expect(store.publishPending({requestId:input,refs:[{runId:task.runId,version:1}],answer:"已经核对的完整结果"})).toBe(0);
  expect(reopen().coveredFileRefs().get(input)).toEqual([{owner:task.runId,version:1}]);
});

it("keeps a result-only job quiet until its final; a required report needs a write receipt", () => {
  const task=research(), id=randomUUID();
  store.record({...task,id,runId:id,finalOnly:true,requiresReport:true});
  store.report(id,1,"found","finding","阶段进展");
  expect(store.publishPending()).toBe(0);
  store.transition({runId:id,state:"result",result:"未经核对的已保存声明"},1);
  expect(reopen().details(id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("保存回执")});
  expect(store.publishPending()).toBe(1);
  expect(store.notices()[0].text).not.toContain("未经核对");
});
