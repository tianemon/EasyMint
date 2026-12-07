import { adoptPendingReports } from "./__fixtures__/mintbot-main-event";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { selectReport } from "./mintbot-delivery-context";
import type { MintBotTaskRun } from "../../shared/mintbot";

let directory: string;
const open = () => new MintBotHandoff(path.join(directory, "tasks.json"), () => {});
beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "mibo-continuity-")); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));
function record(id: string, extra: Partial<MintBotTaskRun> = {}) {
  const task: MintBotTaskRun = {id, runId: id, revision: 1, state: "running", kind: "research", title: id, instruction: id, ...extra};
  open().record(task);
  return task;
}
function finish(runId: string, version: number, result: string, request?: string) {
  open().report(runId, version, "terminal", "final", result, request);
  open().transition({runId, state: "result", result}, version);
}

it("holds subsequent task admission until resume and preserves the current outcome", async () => {
  const task = record("paused-work",{state:"queued"});
  const ledger = open();
  ledger.setPaused(task.runId,true);
  let admitted = false;
  const wait = ledger.waitUntilResumed(task.runId,new AbortController().signal).then(() => { admitted = true; });
  await Promise.resolve();
  expect(admitted).toBe(false);
  expect(open().details(task.id)[0]).toMatchObject({ state:"queued", paused:true });
  ledger.setPaused(task.runId,false);
  await wait;
  expect(admitted).toBe(true);
  ledger.setPaused(task.runId,true);
  const abort = new AbortController();
  const cancelled = ledger.waitUntilResumed(task.runId,abort.signal);
  abort.abort();
  await expect(cancelled).rejects.toHaveProperty("name","AbortError");
});

it("continues the latest unused scope on its own journal, with its materials, exactly once", () => {
  const task = record("source");
  open().append(task.id, 1, "amend1", "先查 PDF", "scope", false);
  open().append(task.id, 1, "amend2", "只查 CSV", "scope", false, undefined, 2,
    {publicOnly: true, materials: "CSV evidence"});
  finish(task.runId, 1, "旧报告");
  const next = open().claimContinuation();
  expect(next).toMatchObject({id:task.id,revision:2,agentId:task.runId,instruction:"只查 CSV",handoffMaterials:"CSV evidence"});
  expect(open().claimContinuation()).toBeUndefined();
  finish(task.runId, 1, "旧报告");
  expect(open().all()).toHaveLength(2);
  expect(open().publishPending()).toBe(0);
});

it("attributes each exchange, records ordinary progress silently, and keeps undelivered notes and the final report distinct", () => {
  const task:MintBotTaskRun = {id:"installer",runId:"installer-run",revision:1,kind:"research",state:"running",title:"验证",instruction:"查完整构建"};
  open().record(task,"mibo");
  open().report(task.runId,1,"progress","progress","打开了构建记录",undefined,undefined,"worker");
  expect(open().claimMainEvent()).toBeUndefined();
  const scope = open().append(task.id,1,"main/scope","只验证安装包","scope",false,undefined,1,{publicOnly:true,sender:"mibo",originRequestId:"main"});
  expect(scope).toEqual({version:2,status:"pending"});
  const snapshot = open().scope(task.runId);
  open().receipt(task.runId,"provider",snapshot,false);
  expect(open().details(task.id)[0].inbox?.[0]).toMatchObject({status:"attempted",sender:"mibo",order:2});
  expect(open().details(task.id)[0].inbox?.[0].includedAt).toBeUndefined();
  open().receipt(task.runId,"provider",snapshot,true);
  open().append(task.id,1,"dialog/extra","这里还有截图","note",false,undefined,2,{publicOnly:true,sender:"user"});
  open().report(task.runId,2,"terminal","final","已按新范围检查安装包","provider",undefined,"worker");
  open().transition({runId:task.runId,state:"result",result:"已按新范围检查安装包"},2);
  expect(open().details(task.id)[0]).toMatchObject({
    scopeVersion:3,requiredScopeVersion:2,
    assignment:{sender:"mibo",recordedAt:expect.any(Number)},
    inbox:[
      {sender:"mibo",version:2,order:2,status:"included",includedAt:expect.any(Number)},
      {sender:"user",version:3,order:3,status:"unused"},
    ],
    reports:[
      {id:"progress",sender:"worker",kind:"progress",version:1,order:1},
      {id:"terminal",sender:"worker",kind:"final",version:2,order:4},
    ],
  });
  expect(open().claimContinuation()).toBeUndefined();
  expect(open().claimMainEvent()).toMatchObject({kind:"final",runId:task.runId,sources:[{version:2}]});
  expect(open().claimMainEvent()).toBeUndefined();
});

it("keeps a decision separate from its answer and the executor confirmation", () => {
  const task = record("two-decisions");
  open().report(task.runId, 1, "qa", "decision", "选哪个环境？");
  open().report(task.runId, 1, "qb", "decision", "是否已经登录？");
  const answer = (key:string, ref:string) => open().append(task.id, 1, key, "我的答复", "note", false, undefined, undefined,
    {publicOnly:true,answerTo:ref});
  answer("answer-a","qa");
  let scope = open().scope(task.runId);
  open().receipt(task.runId,"provider-2",scope,true);
  open().resolveDecisions(task.runId,scope.version,["qa"],"provider-2");
  expect(open().openDecisions(task.runId).map(q=>q.key)).toEqual(["qb"]);
  answer("answer-b","qb");
  scope = open().scope(task.runId);
  expect(() => open().resolveDecisions(task.runId,scope.version,["qb"],"provider-2")).toThrow();
  open().receipt(task.runId,"provider-3",scope,true);
  open().resolveDecisions(task.runId,scope.version,["qb"],"provider-3");
  finish(task.runId, scope.version, "验证已通过", "provider-3");
  expect(open().details(task.id)[0].state).toBe("result");
  expect(adoptPendingReports(open())).toBe(1);
  expect(open().notices().map(n=>n.text)).toEqual(["验证已通过"]);
  expect(open().publishPending()).toBe(0);
});

it("never counts an unbound directory listing as a test run", () => {
  const t=record("project",{kind:"work"});
  const wait=open().waitFor([t.id],"results","比较实测",undefined,"wait",true,false,true,false);
  open().report(t.runId,1,"pwd","command_exit","pwd",undefined,{attemptId:"pwd",commandKey:"pwd",startedOrder:1,exitCode:0});
  finish(t.runId,1,"读到了工作目录");
  expect(open().claimMainEvent()?.kind).toBe("wait-results");
  expect(open().details(wait.id)[0].state).toBe("attention");
});

it("derives the character activity from live tasks and published delivery receipts", () => {
  const task = record("character",{finalOnly:true});
  open().report(task.runId,1,"question","decision","请选择地区");
  expect(open().companionActivity()).toEqual({working:true,waiting:true,notice:undefined});
  open().setMuted(task.id,task.runId,true);
  expect(open().companionActivity()).toEqual({working:false,waiting:false,notice:undefined});

  const quiet = record("quiet",{muted:true,finalOnly:true});
  finish(quiet.runId,1,"仅存入任务记录");
  const visible = record("visible");
  finish(visible.runId,1,"用户需要的结论");
  expect(open().companionActivity().notice).toBeUndefined();
  expect(adoptPendingReports(open())).toBe(1);
  expect(open().companionActivity().notice).toEqual({sequence:1,outcome:"completed"});
});

it("retains a declared check across an amendment and requires evidence from the new scope", () => {
  const targets=[{id:"verification-1",label:"读回 CSV",command:"verify-csv"}];
  const t=record("csv",{kind:"work",verificationTargets:targets});
  open().report(t.runId,1,"old-check","command_exit","old",undefined,{attemptId:"old",verificationId:"verification-1",startedOrder:1,exitCode:0});
  open().append(t.id,1,"v2","仍按读回标准查 CSV","scope",false);
  expect(open().verification(t.runId,2).targets).toEqual(targets);
  open().report(t.runId,2,"pwd","command_exit","pwd",undefined,{attemptId:"pwd",commandKey:"pwd",startedOrder:2,exitCode:0});
  finish(t.runId,2,"验证结束");
  expect(open().details(t.id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("读回 CSV")});
});

it("grounds a short follow-up against the reports visible at admission", () => {
  for (const title of ["核验 CSV 导出与字段转义","核验 PDF 分页与嵌入字体"]) {
    const t=record(title); finish(t.runId,1,title); adoptPendingReports(open());
  }
  expect(selectReport(open(),open().all(),2,"CSV 那条的第二点呢？").sequence).toBe(1);
  expect(selectReport(open(),open().all(),1,"继续").sequence).toBeNull();
});

it("recovers a claimed but unstarted continuation and never replays after Pi started it", () => {
  const task=record("recover");
  open().append(task.id,1,"next","新范围","scope",false);
  finish(task.runId,1,"旧答复");
  const first=open().claimContinuation()!;
  expect(open().recoverUnstartedContinuation(first.runId)).toBe(true);
  const second=open().claimContinuation()!;
  expect(second.runId).toBe(first.runId);
  open().transition({runId:first.runId,state:"running"});
  expect(open().recoverUnstartedContinuation(first.runId)).toBe(false);
  expect(open().claimContinuation()).toBeUndefined();
});

it.each(["work", "research"] as const)("requires reconciliation of a missed change when %s may already have written to the project", kind => {
  const t=record("writes",{kind,reportPath:"report.md"});
  open().report(t.runId,1,"performed:write:call","operation","写入 report.md");
  open().append(t.id,1,"new","仅检查 CSV","scope",false);
  finish(t.runId,1,"已写入");
  expect(open().claimContinuation()).toBeUndefined();
  expect(open().details(t.id)[0]).toMatchObject({state:"attention",error:expect.stringContaining("核对上一轮"),
    reports:expect.arrayContaining([expect.objectContaining({text:"写入 report.md"})])});
});

it("resumes a closed decision in the same task without resolving its other question", () => {
  const t=record("closed");
  open().report(t.runId,1,"environment","decision","用哪个环境？");
  open().report(t.runId,1,"login","decision","是否已登录？");
  finish(t.runId,1,"等待两个答复");
  expect(open().details(t.id)[0]).toMatchObject({state:"attention",result:undefined});
  open().record({...t,revision:2,runId:"resumed",agentId:t.runId,carryDecisions:true,decisionAnswer:{id:"environment",text:"选 A"}});
  const scope=open().scope("resumed");
  expect(scope.entries[0]).toMatchObject({answerTo:"environment",text:"选 A"});
  open().receipt("resumed","provider",scope,true);
  open().resolveDecisions("resumed",scope.version,["environment"],"provider");
  expect(open().openDecisions("resumed").map(q=>q.key)).toEqual(["login"]);
  open().append(t.id,2,"new-goal","这次只比较样例","scope",false);
  expect(open().details(t.id)[0].reports?.find(r=>r.decision?.id==="login")?.decision?.state).toBe("superseded");
});

it("explicitly replaces and clears checks while keeping the old scope auditable", () => {
  const initial=[{id:"verification-1",label:"CSV",command:"csv"}];
  const revised=[{id:"verification-1",label:"PDF",command:"pdf"}];
  const t=record("change-checks",{kind:"work",verificationTargets:initial});
  open().append(t.id,1,"v2","改测 PDF","scope",false,undefined,1,{publicOnly:false,verificationTargets:revised});
  open().append(t.id,1,"v3","不再做文件读回","scope",false,undefined,2,{publicOnly:false,verificationTargets:[]});
  expect(open().verification(t.runId,1).targets).toEqual(initial);
  expect(open().verification(t.runId,2).targets).toEqual(revised);
  expect(open().verification(t.runId,3)).toMatchObject({targets:undefined,required:false});
  const wait=open().waitFor([t.id],"results","等验证全通过",undefined,"wait",true,false,true,true);
  expect(open().details(wait.id)[0].condition?.evidenceRequired).toBe("passing_tests");
});

it("publishes a complete foreground rendition once, with original file sources after restart", () => {
  const t=record("present");
  open().report(t.runId,1,"report-file:csv","operation","out.csv");
  finish(t.runId,1,"CSV 已读回，共 3 行。");
  expect(open().presentFinal(t.runId,1,"input","我重新打开了 CSV，读到了 3 行。")).toBe(true);
  expect(open().presentFinal(t.runId,1,"another","第二遍")).toBe(false);
  expect(open().publishPending({accepted:2,finished:1})).toBe(0);
  expect(open().hasPresentedReply("input")).toBe(true);
  expect(open().publishPending({accepted:2,finished:2})).toBe(1);
  const [notice]=open().notices();
  expect(notice).toMatchObject({text:"我重新打开了 CSV，读到了 3 行。",withFiles:true});
  expect(notice.sources).toEqual([{id:t.id,runId:t.runId,version:1}]);
  expect(open().details(t.id)[0].result).toBe("CSV 已读回，共 3 行。");
  expect(open().publishPending()).toBe(0);
  expect(open().presentFinal(t.runId,1,"late")).toBe(false);
});

it("retains complete results after a partial reply; selected references take priority over text", () => {
  const a=record("CSV"), b=record("PDF");
  finish(a.runId,1,"CSV 已保存，读回 3 行。");
  expect(open().publishPending()).toBe(0);
  expect(adoptPendingReports(open())).toBe(1);
  const id=open().notices()[0].id;
  finish(b.runId,1,"PDF 已读回"); adoptPendingReports(open());
  expect(selectReport(open(),open().all(),2,"和 PDF 对比一下",id).sequence).toBe(1);
  expect(selectReport(open(),open().all(),0,"继续",id).sequence).toBeNull();
});

it("keeps ambiguous report bodies out of the projection and offers their project identities", () => {
  for (const project of ["North","South"]) {
    const task=record(project,{title:"导出验证",projectName:project});
    finish(task.runId,1,"独立结论"); adoptPendingReports(open());
  }
  const selected=selectReport(open(),open().all(),2,"导出验证的第二点？");
  expect(selected.sequence).toBeNull();
  expect(selected.choices?.map(item=>item.projects)).toEqual([["South"],["North"]]);
  expect(selectReport(open(),open().all(),2,"North 的导出验证").sequence).toBe(1);
});

it("keeps the visible notice and cutoff on a queued SQLite input after reopening", () => {
  const generation = randomUUID();
  new MintBotInputs(directory, generation).accept({id:"queued",text:"其中的第二条？",files:[],cutoff:7,replyToNotice:"older-notice"});
  expect(new MintBotInputs(directory, generation).claimNext()).toMatchObject({id:"queued",cutoff:7,replyToNotice:"older-notice"});
});

it("keeps the ledger unchanged across requests with no new intake while retaining the first confirmed receipt", () => {
  const t=record("quiet"), file=path.join(directory,"tasks.json");
  const baseline=readFileSync(file);
  const requests=(prefix:string) => {
    for(let i=0;i<10;i++) {
      const scope=open().scope(t.runId);
      open().receipt(t.runId,prefix+i,scope,false);
      open().receipt(t.runId,prefix+i,scope,true);
    }
  };
  requests("empty");
  expect(readFileSync(file).equals(baseline)).toBe(true);
  open().append(t.id,1,"sample","补一条资料","note",false);
  const scope=open().scope(t.runId);
  open().receipt(t.runId,"first",scope,false);
  open().receipt(t.runId,"first",scope,true);
  const received=readFileSync(file);
  expect(open().details(t.id)[0].inbox).toMatchObject([{status:"included"}]);
  requests("seen");
  expect(readFileSync(file).equals(received)).toBe(true);
});
