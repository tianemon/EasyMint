import { adoptPendingReports } from "./__fixtures__/mintbot-main-event";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MintBotHandoff } from "./mintbot-handoff";
import { decodeMintBotLedger } from "./mintbot-ledger-format";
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

it("isolates voice receipts across requests, quiet groups and stopped work",()=>{
  const start=(requestId:string,muted?:boolean)=>{
    const id=randomUUID();
    store.record({id,runId:id,revision:1,kind:"session",trackedSession:true,state:"running",requestId,muted,title:"Device",instruction:"read"});
    return id;
  };
  const live=start("spoken"),silent=start("quiet"),other=start("elsewhere");
  start("muted",true);
  store.waitFor([silent],"results","只记录",undefined,"quiet",false,true);
  store.transition({runId:other,state:"result",result:"raw"});
  const review=store.claimMainEvent()!;
  store.settleMainEvent(review.id,{outcome:"delivered",text:"another answer"});
  store.publishPending();
  const read=()=>reopen().voiceTaskReports(["spoken","quiet","muted","direct"]);
  expect([...read()]).toEqual([["spoken","pending"]]);
  store.transition({runId:live,state:"stopped"});
  expect([...read()]).toEqual([["spoken","stopped"]]);
});

it("a reviewed question reaches the call while the device is waiting for the user",()=>{
  const id=randomUUID();
  store.record({id,runId:id,revision:1,kind:"session",trackedSession:true,state:"running",requestId:"spoken",title:"Device",instruction:"read"});
  store.waitFor([id],"results","汇报结果",undefined,"spoken",true);
  store.report(id,1,"q","decision","worker question");
  const review=store.claimMainEvent()!;
  store.settleMainEvent(review.id,{outcome:"needs_user",text:"请选择目标目录。"});
  expect(reopen().voiceTaskReports(["spoken"]).get("spoken")).toBe("pending");
  store.publishPending();
  expect(reopen().voiceTaskReports(["spoken"]).get("spoken")).toMatchObject({text:"请选择目标目录。"});
});

it("shares a final report on disk, upgrades old rows, and preserves a distinct reply after reopening", () => {
  const run = research(), file = path.join(dir, "tasks.json");
  const report = ('验证结果与“原始证据”完全一致。\n').repeat(240);
  store.report(run.runId, 1, "terminal", "final", report);
  store.transition({ runId: run.runId, state: "result", result: report }, 1);
  const encoded = readFileSync(file, "utf8");
  expect(JSON.parse(encoded).texts).toEqual([report]);
  const original = decodeMintBotLedger(encoded);
  const legacy = JSON.stringify(original);
  expect(Buffer.byteLength(encoded)).toBeLessThan(Buffer.byteLength(legacy) / 2);

  writeFileSync(file, legacy);
  expect(reopen().details(run.id)[0]?.result).toBe(report);
  expect(readFileSync(file, "utf8")).toBe(legacy);
  reopen().compactLegacyStorage();
  expect(readFileSync(file, "utf8")).toBe(encoded);
  expect(decodeMintBotLedger(readFileSync(file, "utf8"))).toEqual(original);

  const next = reopen(), job = next.claimMainEvent()!;
  expect(job.evidence).toMatchObject([{ text: report }]);
  const reply = "验证已经通过，详细证据可以回看。";
  expect(next.settleMainEvent(job.id, { outcome: "delivered", text: reply })).toBe(true);
  expect(reopen().publishPending()).toBe(1);
  expect(reopen().notices()).toMatchObject([{ text: reply, mainEventId: job.id }]);
  expect(reopen().details(run.id)[0]?.result).toBe(report);
  expect(reopen().publishPending()).toBe(0);
});

it.each(["查当前项目", "能不能先看看手头这个工程？"])("preserves the selected scope and correction verbatim: %s", text => {
  const run = research();
  const correction = "不对，先别动文件，只说说你看到了什么。";
  store.append(run.id, run.revision, "scope", text, "scope", false);
  store.append(run.id, run.revision, "note", correction, "note", false);
  expect(() => store.append(run.id, run.revision + 1, "stale", text, "scope", false)).toThrow("目标执行已经变化");
  expect(reopen().scope(run.runId)).toMatchObject({ version: 3, entries: [
    { kind: "scope", text }, { kind: "note", text: correction },
  ] });
});

it("closes intake atomically, archives a late v1 report and schedules required unused work only once", () => {
  const run = research(), key = randomUUID();
  const scope = store.scope(run.id);
  store.receipt(run.id, "attempt-1", scope, true);
  expect(store.append(run.id, 1, key, "Only study B", "scope", true, "必须完成", undefined, {publicOnly:false,day:"2026-12-17"})).toEqual({ version: 2, status: "pending" });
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
  expect(next.instructionDays).toEqual([{start:0,end:"Only study B".length,day:"2026-12-17"}]);
  expect(reopen().scope(next.runId).web).toBe(false);
  expect(reopen().claimContinuation()).toBeUndefined();
});

it("delivers the same requirements when a reference note misses the last provider request", () => {
  const run = research();
  const attached = store.waitFor([run.id], "results", "结论出来后汇总", undefined, "wait");
  store.report(run.id, 1, "report-file:artifact", "operation", "/fixture/report.md");
  store.append(run.id, 1, "reference", "旧日志仅供参考", "note", false);
  store.report(run.id, 1, "terminal", "final", "Verification from the original request");
  reopen().transition({ runId: run.id, state: "result", result: "Verification from the original request" }, 1);
  expect(reopen().details(run.id)[0]).toMatchObject({ state: "result", scopeVersion: 2,
    inbox: [{ status: "unused", version: 2 }] });
  const grouped = reopen().claimMainEvent()!;
  expect(grouped.taskId).toBe(attached.id);
  reopen().settleMainEvent(grouped.id,{outcome:"delivered",text:"私有核对"});
  expect(adoptPendingReports(reopen())).toBe(1);
  const [notice] = reopen().notices();
  expect(notice.sources).toEqual([{ id: run.id, runId: run.id, version: 1 }]);
  expect(notice.withFiles).toBe(true);
  expect(reopen().fileRefs([{ runId: run.id, version: 2 }])).toEqual([
    { owner: run.id, version: 2 }, { owner: run.id, version: 1 },
  ]);
  expect(reopen().publishPending()).toBe(0);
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

it("claims a ready comparison once and requires an explicit disposition from its main turn", () => {
  const a = research(), b = research();
  const wait = store.waitFor([a.id,b.id],"results","两份到齐后比较",undefined,"request",true);
  store.transition({...a,state:"result",result:"A"});
  expect(store.claimMainEvent()).toBeUndefined();
  store.transition({...b,state:"result",result:"B"});
  const job = reopen().claimMainEvent()!;
  expect(job).toMatchObject({taskId:wait.id,kind:"wait-results",requestId:"request"});
  expect(job.evidence).toHaveLength(2);
  expect(reopen().claimMainEvent()).toBeUndefined();
  expect(reopen().unfinishedMainEvents().map(event=>event.id)).toEqual([job.id]);
  expect(reopen().publishPending()).toBe(0);
  expect(store.settleMainEvent(job.id,{outcome:"delivered",text:"Comparison"})).toBe(true);
  expect(store.settleMainEvent(job.id,{outcome:"delivered",text:"different"})).toBe(false);
  expect(store.details(wait.id)[0].result).toBe("Comparison");
  expect(store.publishPending()).toBe(1);
  expect(store.notices()).toMatchObject([{mainEventId:job.id,text:"Comparison"}]);
});

it("suppresses a pending or in-flight decision notification after the child stops", () => {
  const a = research();
  store.waitFor([a.id], "decision", "需要决定时问我","问我","request");
  store.report(a.id,1,"d1","decision","Pick A or B");
  const job = store.claimMainEvent()!;
  store.transition({ ...a, state: "stopped" });
  expect(store.settleMainEvent(job.id,{outcome:"needs_user",text:"Pick a format"})).toBe(false);
  expect(store.notices()).toEqual([]);
  expect(store.details(job.taskId)[0].state).toBe("attention");
});

it("archives a reply when its own provider request omitted the prepared version marker", async () => {
  const { ResearchInbox } = await import("./mintbot-inbox");
  const run = research(), inbox = new ResearchInbox(store, run.runId);
  const hooks = new Map<string, (event: any) => any>();
  inbox.extension({ on: (name: string, handler: (event: any) => any) => hooks.set(name, handler) } as never);
  store.append(run.id, 1, "v2", "Only export", "scope", true);
  const context = hooks.get("before_agent_start")!({});
  hooks.get("before_provider_request")!({ payload: [context.message] });
  hooks.get("after_provider_response")!({ status: 200 });
  expect(inbox.requestVersion).toBe(2);
  expect(hooks.get("before_agent_start")!({})).toBeUndefined();
  hooks.get("before_provider_request")!({ payload: [] });
  hooks.get("after_provider_response")!({ status: 200 });
  expect(inbox.requestVersion).toBe(0);
  hooks.get("message_end")!({ message: { role: "assistant", stopReason: "stop", content: "unconfirmed" } });
  store.transition({ ...run, state: "result", result: "unconfirmed" }, inbox.requestVersion);
  expect(store.details(run.id)[0]).toMatchObject({ state: "attention", reports: [{ version: 0 }] });
  expect(store.details(run.id)[0].result).toBeUndefined();
});

it("passes original worker and inbox instructions without assigning dates to keyword matches", async () => {
  const { ResearchInbox } = await import("./mintbot-inbox");
  const { taskInstructionDates } = await import("./mintbot-tasks");
  const run = research();
  const instruction = "检查 明天计划.md 的标题";
  const inbox = new ResearchInbox(store, run.runId, undefined, false, taskInstructionDates({receivedDay:"2026-12-18"}));
  const hooks = new Map<string, (event: any) => any>();
  inbox.extension({ on: (name: string, handler: (event: any) => any) => hooks.set(name, handler) } as never);
  store.append(run.id, 1, "v2", "明天再查", "note", false, undefined, undefined, {publicOnly:false,day:"2026-12-20"});
  const messages = [{role:"user",content:instruction}];
  const enriched = [...messages,hooks.get("before_agent_start")!({}).message];
  expect(enriched[0]).toEqual(messages[0]);
  expect(enriched[1].content).toContain('"requestDay":"2026-12-18"');
  expect(enriched[1].content).toContain('"text":"明天再查","kind":"note","day":"2026-12-20"');
  expect(enriched[1].content).not.toMatch(/2026-12-(19|21)/);
});

it("checks every decision included in a parent question before publishing it", () => {
  const a = research(), b = research();
  store.waitFor([a.id,b.id],"decision","遇到决策问我","问我","request");
  store.report(a.id,1,"a","decision","A?"); store.report(b.id,1,"b","decision","B?");
  const job = store.claimMainEvent()!;
  store.transition({ ...b, state: "stopped" });
  expect(store.settleMainEvent(job.id,{outcome:"needs_user",text:"A and B?"})).toBe(false);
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
  const context = hooks.get("before_agent_start")!;
  expect(context({ messages: [] })).toBeUndefined();
  anotherTurnStarted = true;
  const messages = [context({}).message];
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ display: false, content: expect.stringContaining(topic) });
  expect(store.scope(run.id)).toMatchObject({ version: 1, entries: [] });
  store.append(run.id, 1, "scope", "仅看上午", "scope", false);
  const revised = [context({}).message];
  expect(revised[0].content).not.toContain(topic);
  expect(context({})).toBeUndefined();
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
  const context = hooks.get("before_agent_start")!({});
  hooks.get("before_provider_request")!({ payload: [context.message] });
  hooks.get("after_provider_response")!({ status: 200 });
  sendFinal("last");
  hooks.get("agent_settled")!({ aborted: false });
  const final = reopen().finalReport(run.id)!;
  expect(final).toMatchObject({ version: 2, text: "last" });
  expect(() => store.append(run.id, 1, "late", "late", "note", false)).toThrow("关闭");
  expect(store.publishPending()).toBe(0);
  reopen().transition({ ...run, state: "result", result: final.text }, final.version);
  expect(adoptPendingReports(reopen())).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual(["last"]);
});

it("persists pending reports in arrival order, preserves full text and suppresses stale and repeated evidence", () => {
  const a = research(), b = research();
  const body = "Detailed data:\n" + "evidence".repeat(1500) + "\nhttps://example.test/source";
  store.report(b.id, 1, "b", "finding", "first");
  store.report(a.id, 1, "a", "finding", body);
  expect(reopen().notices()).toEqual([]);
  expect(adoptPendingReports(reopen())).toBe(2);
  store.report(a.id, 1, "a", "finding", body);
  store.report(b.id, 1, "outdated", "decision", "Old question?");
  store.append(b.id, 1, "revision", "New scope", "scope", false);
  store.transition({ ...a, state: "result", result: body }, 1);
  expect(reopen().publishPending()).toBe(0);
  expect(reopen().notices().map(r => r.text)).toEqual(["first", body]);
  expect(reopen().notices({taskIds: new Set([a.id]), limit: 1})[0].sources).toEqual([{ id: a.id, runId: a.id, version: 1 }]);
});

it("requires explicit foreground adoption by run and version even when two reports have identical text", () => {
  const a=research(), b=research();
  for (const run of [a,b]) store.transition({...run,state:"result",result:"exact full content"},1);
  expect(store.publishPending()).toBe(0);
  expect(store.presentFinal(a.runId,2,"user")).toBe(false);
  expect(store.presentFinal(b.runId,1,"user")).toBe(true);
  expect(store.publishPending()).toBe(1);
  expect(store.notices()).toMatchObject([{refs:[b.id],adoptedBy:"user"}]);
  expect(store.claimMainEvent()?.runId).toBe(a.runId);
});

it("keeps an interrupted group and its worker evidence for reconciliation without automatic replay", () => {
  const a=research(), b=research();
  const group=store.waitFor([a.id,b.id],"results","比较两份",undefined,"req",true);
  store.transition({...a,state:"result",result:"A"});
  expect(store.claimMainEvent()).toBeUndefined();
  store.transition({...b,state:"result",result:"B"});
  const job=store.claimMainEvent()!;
  expect(job.sources.map(ref=>ref.id)).toEqual([a.id,b.id]);
  reopen().interruptMainEvent(job.id,"处理曾启动，没有已登记的主会话处置");
  expect(reopen().claimMainEvent()).toBeUndefined();
  expect(reopen().publishPending()).toBe(0);
  expect(reopen().details(group.id)[0]).toMatchObject({state:"attention",mainReview:{outcome:"interrupted"}});
  expect(reopen().details(a.id)[0].result).toBe("A");
});

it("publishes a ready comparison once and checks its dependencies again before showing it", () => {
  const a = research(), b = research();
  store.waitFor([a.id,b.id],"results","比较",undefined,"req",true);
  store.transition({...a,state:"result",result:"A"}); store.transition({...b,state:"result",result:"B"});
  const claim = store.claimMainEvent()!;
  store.settleMainEvent(claim.id,{outcome:"delivered",text:"A differs from B",projects:[]});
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
  expect(adoptPendingReports(store)).toBe(1);
  expect(store.notices().map(n=>n.text)).toEqual(["Old notice", "Investigation：source is unavailable"]);
  expect(reopen().notices()[0].unscopedSynthesis).toBe(true);
});

it("keeps original wording and quotations intact when the main assistant adopts their text", () => {
  const a = research();
  const prefix = "请主 Agent 提醒用户：";
  const bodies = [prefix + "周日 8–10 点可能降雨。\n来源：https://example.test\n限制：仅供参考。",
    "“" + prefix + "引文”", "```md\n" + prefix + "代码\n```", prefix + "“有歧义的引文”"];
  for (const [i, text] of bodies.entries()) store.report(a.id, 1, "tool-" + i, "finding", text);
  expect(adoptPendingReports(store)).toBe(bodies.length);
  expect(store.details(a.id)[0].reports?.map(r => r.text)).toEqual(bodies);
  expect(reopen().notices().map(n => n.text)).toEqual(bodies);
  store.transition({ ...a, state: "result", result: bodies[0] });
  expect(store.publishPending()).toBe(0);
});

it("honors an explicit request to keep matched reports quiet without silencing unrelated tasks", () => {
  const a = research(), other = research();
  store.waitFor([a.id], "results", "查完后比较，不要主动告诉我", undefined, "req", false, true);
  store.report(a.id, 1, "f", "finding", "internal only");
  store.transition({ ...a, state: "result", result: "stored only" });
  store.transition({ ...other, state: "result", result: "unrelated" });
  expect(adoptPendingReports(store)).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual(["unrelated"]);
  expect(reopen().details(a.id)[0].result).toBe("stored only");
});

it("only coalesces the actual decisions that a parent already claimed", () => {
  const run = research();
  store.waitFor([run.id], "decision", "如果需要决定请问我", "请问我", "request");
  store.report(run.id, 1, "q1", "decision", "First question?");
  expect(store.publishPending()).toBe(0);
  const claim = store.claimMainEvent()!;
  expect(claim.evidence.map(e => e.text)).toEqual(["First question?"]);
  store.report(run.id, 1, "q2", "decision", "Independent second question?");
  store.settleMainEvent(claim.id,{outcome:"needs_user",text:"Could you answer the first question?"});
  expect(adoptPendingReports(store)).toBe(2);
  store.report(run.id, 1, "q3", "decision", "Third question?");
  expect(adoptPendingReports(reopen())).toBe(1);
  expect(reopen().notices().map(n => n.text)).toEqual([
    "Could you answer the first question?", "Independent second question?", "Third question?"
  ]);
});


it("gives admitted requests an opportunity before both claim and publication without starving a report", () => {
  const a=research(), b=research();
  for(const task of [a,b])store.transition({...task,state:"result",result:task.id},1);
  expect(store.claimMainEvent({accepted:4,finished:2})).toBeUndefined();
  store.record({...a,runId:randomUUID(),revision:2,state:"recorded",instruction:"改查下午"});
  const current=store.claimMainEvent({accepted:20,finished:4})!;
  expect(current.taskId).toBe(b.id);
  store.settleMainEvent(current.id,{outcome:"delivered"});
  expect(store.publishPending({accepted:20,finished:4})).toBe(0);
  expect(store.publishPending({accepted:24,finished:20})).toBe(1);
  expect(store.notices().map(notice=>notice.text)).toEqual([b.id]);
});

it("does not use documentary conclusions as proof of a new test run", () => {
  const a = research(), b = research();
  const job = store.waitFor([a.id,b.id],"results","两项实测完成后比较并告诉我","告诉我","wait",false,false,true);
  store.transition({...a,state:"result",result:"文档注明兼容，Windows 还没有实测。"});
  store.transition({...b,state:"result",result:"这是一份历史运行报告。"});
  const missing=reopen().claimMainEvent()!;
  expect(missing.taskId).toBe(job.id);
  expect(store.details(job.id)[0]).toMatchObject({state:"attention",condition:{evidenceRequired:"test_runs"}});
  expect(()=>store.settleMainEvent(missing.id,{outcome:"delivered",text:"已测"})).toThrow("证据");
  store.settleMainEvent(missing.id,{outcome:"partial",text:missing.evidence[0].text});
  expect(store.publishPending()).toBe(1);
  expect(store.notices().at(-1)?.text).toContain("缺实际运行记录");
  expect(reopen().publishPending()).toBe(0);
  store.waitFor([a.id,b.id],"results","引用原文：两项实测完成后比较",undefined,"records");
  expect(store.claimMainEvent()?.evidence).toHaveLength(2);
});

it("keeps a settled partial delivery available in full without satisfying a comparison", () => {
  const a=research(), b=research();
  const condition=store.waitFor([a.id,b.id],"results","到齐后比较",undefined,"partial",true);
  const explanation="现有文档允许配置 A，但缺少设备端运行记录。\n原始数据：13.75";
  store.report(a.runId,1,"terminal","incomplete",explanation);
  store.transition({...a,state:"result",result:explanation},1);
  store.transition({...b,state:"result",result:"B 已核实"},1);
  expect(store.details(a.id)[0]).toMatchObject({state:"attention",result:explanation});
  const partial=reopen().claimMainEvent()!;
  expect(partial.evidence.some(item=>item.text.includes(explanation))).toBe(true);
  expect(store.details(condition.id)[0].state).toBe("attention");
  store.settleMainEvent(partial.id,{outcome:"partial",text:explanation});
  store.publishPending();
  expect(store.notices().filter(n=>n.text===explanation)).toHaveLength(1);
});

it("changes report delivery without stopping research or the next unrelated job", () => {
  const a=research(), b=research();
  store.report(a.runId,1,"earlier","finding","已经发布");
  adoptPendingReports(store);
  store.report(a.runId,1,"pending","finding","待发");
  store.setMuted(a.id,a.runId,true);
  expect(reopen().details(a.id)[0]).toMatchObject({state:"running",muted:true});
  store.transition({...a,state:"result",result:"完整结果照常保存"});
  store.transition({...b,state:"result",result:"另一项结果"});
  adoptPendingReports(reopen());
  expect(store.notices().map(n=>n.text)).toEqual(["已经发布","另一项结果"]);
  expect(store.details(a.id)[0].result).toBe("完整结果照常保存");
  const next={...a,revision:2,runId:randomUUID(),state:"running" as const};
  store.record(next);
  expect(reopen().details(a.id)[0].muted).toBe(true);
  expect(()=>store.setMuted(a.id,a.runId,false)).toThrow("变化");
  store.setMuted(a.id,next.runId,false);
  store.transition({...next,state:"result",result:"恢复后的结果"});
  adoptPendingReports(store);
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
  const job=store.claimMainEvent()!;
  store.settleMainEvent(job.id,{outcome:"delivered",text:"对比结论"});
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
  const job=store.claimMainEvent()!;
  expect(job.taskId).toBe(wait.id);
  expect(job.evidence[0].text).toContain("退出码 0");
  store.settleMainEvent(job.id,{outcome:"delivered",text:"比较完成。"});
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
  const ran = store.waitFor([a,b], "results", "等两项都跑过后再比较", undefined, "ran", true,false,true);
  const passed = store.waitFor([a,b], "results", "等两项都通过后再比较", undefined, "passed", true,false,true,true);
  for (const [id, exitCode] of [[a, 0], [b, 1]] as const) {
    commandReceipt(id, "command-exit:test", { attemptId: "test", startedOrder: 1, verificationId: "verification", exitCode });
    store.transition({ runId: id, state: "result", result: "模型说测试全通过" }, 1);
  }
  expect(reopen().details(b)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("退出码 1") });
  expect(reopen().details(b)[0].result).toBeUndefined();
  const comparison = reopen().claimMainEvent()!;
  expect(comparison.taskId).toBe(ran.id);
  expect(comparison.evidence[1].text).toContain("未通过");
  expect(comparison.evidence[1].text).not.toContain("模型说测试全通过");
  expect(reopen().claimMainEvent()).toBeUndefined();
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
  expect(reopen().claimMainEvent()?.taskId).toBe(comparison.id);
  expect(reopen().details(comparison.id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("实际运行记录")});
  expect(reopen().details(legacy)[0].reports?.[0].text).toBe("旧任务有退出记录");
});

it("keeps the Agent's final explanation when an exploratory command is followed by a successful check", () => {
  const id = projectValidation({ instruction: "运行项目自带的脚本验证导出" });
  const passing = store.waitFor([id], "results", "通过后比较", undefined, "pass", true, false, true, true);
  commandReceipt(id, "command-exit:explore", { attemptId: "missing-test", commandKey: "missing", startedOrder: 1, exitCode: 1 });
  commandReceipt(id, "command-exit:smoke", { attemptId: "smoke-export", commandKey: "smoke", startedOrder: 2, exitCode: 0 });
  commandReceipt(id, "unconfirmed:explore", { attemptId: "unused-command", startedOrder: 3, interrupted: "命令未获准启动" });
  const conclusion = "试探脚本不存在。项目的导出冒烟检查已通过。";
  reopen().transition({ runId: id, state: "result", result: conclusion }, 1);
  expect(reopen().details(id)[0]).toMatchObject({ state: "result", result: conclusion,
    reports: [{ command: { exitCode: 1 } }, { command: { exitCode: 0 } }, { command: { interrupted: "命令未获准启动" } }] });
  const pending=reopen().claimMainEvent()!;
  expect(pending.taskId).toBe(passing.id);
  expect(pending.evidence.some(item=>item.text.includes(conclusion))).toBe(true);
  expect(reopen().details(passing.id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("通过回执") });
  store.settleMainEvent(pending.id,{outcome:"partial",text:"待核对。"+conclusion});
  expect(reopen().publishPending()).toBe(1);
  expect(reopen().notices()[0].text).toContain(conclusion);
});

it("accepts the stated nonzero exit for a negative case and keeps the actual code in evidence", () => {
  const id = projectValidation({ expectedVerificationExit: 4 });
  commandReceipt(id, "command-failed:negative", { attemptId: "negative", startedOrder: 1, verificationId: "verification", exitCode: 4 });
  reopen().transition({ runId: id, state: "result", result: "负例实际返回了 4，符合预期。" }, 1);
  expect(reopen().details(id)[0]).toMatchObject({ state: "result", result: expect.stringContaining("返回了 4") });
});

it("does not infer a legacy verification manifest from the wording of an instruction", () => {
  const id = projectValidation({ instruction: "先运行测试，再执行构建" });
  commandReceipt(id, "command-exit:test", { attemptId: "test", startedOrder: 1, verificationId: "verification:test", exitCode: 0 });
  reopen().transition({ runId: id, state: "result", result: "都通过了" }, 1);
  expect(reopen().details(id)[0]).toMatchObject({ state: "attention", error: expect.stringContaining("旧记录未登记验证清单") });
});

it("keeps an already visible legacy result without accepting it as proof for a new pass condition", () => {
  const id = randomUUID();
  writeFileSync(path.join(dir, "tasks.json"), JSON.stringify([{
    id, runId:id, revision:1, kind:"work", title:"旧验证", instruction:"运行测试", state:"result",
    result:"当时已向用户说测试完成", publishedAt:1,
    events:[{key:"performed:legacy",kind:"command_exit",version:1,text:"旧命令退出"}],
  }]));
  const wait = store.waitFor([id], "results", "等测试通过后再比较", undefined, "new-comparison", true,false,true,true);
  expect(reopen().claimMainEvent()?.taskId).toBe(wait.id);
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
  store.record({ id, runId: id, revision: 1, kind: "work", requiresCommand: true, title: "导出", instruction: "运行验证", state: "running" });
  store.report(id, 1, "performed:read", "operation", "读过旧测试报告");
  store.transition({ runId: id, state: "result", result: "本轮验证通过" }, 1);
  adoptPendingReports(store);
  expect(store.details(id)[0].state).toBe("attention");
  expect(store.notices()[0].text).toContain("缺少命令退出回执");
  expect(store.notices()[0].text).not.toContain("本轮验证通过");
});

it("pins an old pending continuation when it first acquires a real execution role", async () => {
  const {prepareWorkScope}=await import("./agent-templates");
  const id=randomUUID();
  store.record({id,runId:id,revision:1,kind:"work",title:"old",instruction:"read",state:"recorded"});
  const role=prepareWorkScope("project-work",{readOnly:true});
  store.record({id,runId:id,revision:1,kind:"work",title:"old",instruction:"read",state:"recorded",preparedRole:role});
  store.noteLoadout(id,["read","ls","report_to_parent"],"readonly");
  expect(reopen().details(id)[0]).toMatchObject({executionRole:{id:null,profile:"project-work"},executionTools:["read","ls","report_to_parent"],executionMode:"readonly"});
  expect(reopen().details(id)[0]).not.toHaveProperty("preparedRole");
});

it("attaches a saved report to the foreground answer that already delivers its text", () => {
  const task=research(), input=randomUUID();
  store.report(task.runId,1,"report-file:fixture","operation","report.md");
  store.transition({...task,state:"result",result:"已经核对的完整结果"},1);
  expect(store.presentFinal(task.runId,1,input)).toBe(true);
  expect(store.publishPending()).toBe(1);
  const notice = reopen().notices()[0]!;
  expect(notice).toMatchObject({adoptedBy:input,withFiles:true});
  expect(reopen().fileRefs(notice.sources)).toEqual([{owner:task.runId,version:1}]);
});

it("keeps a result-only job quiet until its final; a required report needs a write receipt", () => {
  const task=research(), id=randomUUID();
  store.record({...task,id,runId:id,finalOnly:true,requiresReport:true});
  store.report(id,1,"found","finding","阶段进展");
  expect(store.publishPending()).toBe(0);
  store.transition({runId:id,state:"result",result:"未经核对的已保存声明"},1);
  expect(reopen().details(id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("保存回执")});
  expect(adoptPendingReports(store)).toBe(1);
  expect(store.notices()[0].text).not.toContain("未经核对");
});

it("steers only new input through Pi and never duplicates it on tool continuations",async()=>{
  const { ResearchInbox }=await import("./mintbot-inbox");
  const {ModelRuntime,SessionManager,SettingsManager,DefaultResourceLoader,createAgentSession}=await import("@earendil-works/pi-coding-agent");
  const {fauxProvider,fauxAssistantMessage,fauxToolCall}=await import("@earendil-works/pi-ai/providers/faux");
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(dir,"auth.json"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"inbox-test",models:[{id:"local"}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({allowNetwork:false});
  const run=research(),inbox=new ResearchInbox(store,run.id,undefined,true,"DAY_MARKER");
  const settingsManager=SettingsManager.inMemory({cacheWarming:"off"});
  const loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager,noExtensions:true,extensionFactories:[{name:"intake",factory:inbox.extension}]});
  await loader.reload();
  const {session}=await createAgentSession({cwd:dir,agentDir:dir,modelRuntime:runtime,model:faux.getModel(),
    sessionManager:SessionManager.inMemory(dir),resourceLoader:loader,settingsManager,tools:["lookup"],customTools:[
      {name:"lookup",label:"lookup",description:"lookup",parameters:{type:"object",properties:{}},execute:async()=>{
        store.append(run.id,1,"one-addition","EXTRA_MARKER","note",false);
        return {content:[{type:"text",text:"done"}],details:{}};
      }}]});
  try{
    await session.bindExtensions({mode:"rpc"});inbox.attach(session);
    const messages:string[]=[];
    faux.setResponses(Array.from({length:3},(_,i)=>ctx=>{
      messages.push(JSON.stringify(ctx.messages));
      return i<2?fauxAssistantMessage(fauxToolCall("lookup",{},{id:"lookup"+i}),{stopReason:"toolUse"}):fauxAssistantMessage("done");
    }));
    await session.prompt("start");
    expect(messages.map(m=>m.split("EXTRA_MARKER").length-1)).toEqual([0,1,1]);
    expect(messages.map(m=>m.split("DAY_MARKER").length-1)).toEqual([1,1,1]);
    expect(messages.join("")).not.toMatch(/mintbot-input-[a-f0-9-]{36}/);
  }finally{inbox.dispose();session.dispose();}
});

it("records handovers in one task, notifies once after durable completion, and keeps old runs",()=>{
 const main=randomUUID(),other=randomUUID(),taskId=randomUUID();
 const source={sessionId:main,main,requestId:randomUUID(),executionId:randomUUID(),taskId};
 const first=store.dialogueTask({...source,operation:randomUUID(),action:"create",title:"校对",text:"完成校对"});
 expect(first.state).toBe("recorded");
 store.dialogueTask({...source,operation:randomUUID(),action:"progress",text:"检查封面"});
 expect(store.claimMainEvent()).toBeUndefined();
 const finish={...source,operation:randomUUID(),sessionId:other,executionId:randomUUID(),action:"complete" as const,text:"校对完成",refs:["/library/封面.svg"]};
 store.dialogueTask(finish);
 store=reopen();
 expect(store.dialogueTask(finish).state).toBe("result");
 expect(()=>store.dialogueTask({...finish,text:"伪造的重放"})).toThrow();
 const event=store.claimMainEvent()!;
 expect(event).toMatchObject({taskId,dialogue:true,kind:"final",requestId:source.requestId,evidence:[{title:"校对",text:"校对完成"}]});
 expect(store.settleMainEvent(event.id,{outcome:"noted"})).toBe(true);
 expect(reopen().claimMainEvent()).toBeUndefined();
 expect(store.notices()).toHaveLength(0);
 const next=store.dialogueTask({...source,action:"continue",operation:randomUUID(),text:"改字号"});
 expect(next.revision).toBe(2);
 expect(()=>store.dialogueTask({...finish,operation:randomUUID(),runId:first.runId})).toThrow();
 store.dialogueTask({...source,action:"complete",operation:randomUUID(),text:"改好了",runId:next.runId});
 expect(store.claimMainEvent()).toBeUndefined();
 const runs=reopen().details(taskId);
 expect(runs.map(r=>r.sessionId)).toEqual([main,other]);
 expect(runs[1].reports?.at(-1)).toMatchObject({refs:finish.refs,sessionId:other,executionId:finish.executionId});
});
