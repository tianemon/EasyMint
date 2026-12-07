import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import type { MintBotReadCheck, MintBotTaskRun } from "../../shared/mintbot";
import { MintBotHandoff } from "./mintbot-handoff";
import { decodeMintBotLedger } from "./mintbot-ledger-format";

let directory: string;
function open() { return new MintBotHandoff(path.join(directory,"tasks.json"),()=>{}); }
beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(),"mibo-event-")); });
afterEach(() => rmSync(directory,{recursive:true,force:true}));
function task(title:string, extra:Partial<MintBotTaskRun>={}) {
  const id = randomUUID();
  const run:MintBotTaskRun = {id,runId:id,revision:1,kind:"research",title,instruction:title,state:"running",requestId:randomUUID(),...extra};
  open().record(run);
  return run;
}
function finish(run:MintBotTaskRun, text:string, version=1) {
  open().report(run.runId,version,"terminal","final",text);
  open().transition({runId:run.runId,state:"result",result:text},version);
}
const check:MintBotReadCheck = {tool:"project_session_read",action:"list_sessions",projectId:"project-B",baselineCallId:"original-list",baseline:{total:27,returned:10,offset:0,nextOffset:10}};
function group(sources:MintBotTaskRun[],quiet=false) {
  return open().waitFor(sources.map(run=>run.id),"results","结束后在原项目复查列表","",randomUUID(),!quiet,quiet,false,false,check);
}

it("publishes only the original main assistant's explicitly verified post-check and preserves provenance", () => {
  const worker=task("文件探针"), wait=group([worker]);
  finish(worker,"文件已核对，列表比对由主会话处理");
  expect(open().publishPending()).toBe(0);
  const job=open().claimMainEvent()!;
  expect(job).toMatchObject({taskId:wait.id,kind:"wait-results",recheck:check,sources:[{runId:worker.runId,version:1}]});
  expect(open().isLegacyParentRunning(job.runId)).toBe(false);
  open().finishParent(job.runId,"旧的汇总不能代替新主会话");
  expect(open().details(wait.id)[0].state).toBe("running");
  expect(open().unfinishedMainEvents().map(event=>event.id)).toEqual([job.id]);
  expect(open().claimMainEvent()).toBeUndefined();
  for (const observation of [undefined,{...check,projectId:"project-C"}]) {
    expect(()=>open().settleMainEvent(job.id,{outcome:"delivered",text:"未提供相符复查",observation})).toThrow("复查");
  }
  const decision = {outcome:"delivered" as const,text:"原项目仍有 27 次会话。",observation:{...check,baselineCallId:"new-list"},projects:["project-B","project-C"]};
  expect(open().settleMainEvent(job.id,decision)).toBe(true);
  expect(open().settleMainEvent(job.id,decision)).toBe(true);
  expect(open().publishPending()).toBe(1);
  expect(open().notices()).toMatchObject([{id:wait.id,mainEventId:job.id,projects:decision.projects,text:decision.text}]);
  expect(open().hasPublishedMainEvent(job.id)).toBe(true);
  expect(open().details(worker.id)[0].result).toContain("文件已核对");
  expect(open().unfinishedMainEvents()).toHaveLength(0);
  expect(open().claimMainEvent()).toBeUndefined();
  expect(open().publishPending()).toBe(0);
});

it("returns a tracked ordinary project session as a main event without exposing output before adoption", () => {
  const session=task("export",{kind:"session",trackedSession:true,projectId:"B",sessionId:"ordinary"});
  finish(session,"普通会话自己的答复");
  const event=open().claimMainEvent()!;
  expect(event).toMatchObject({kind:"final",requestId:session.requestId,sources:[{id:session.id,runId:session.runId,version:1}]});
  expect(open().publishPending()).toBe(0);
  open().settleMainEvent(event.id,{outcome:"delivered"});
  expect(open().publishPending()).toBe(1);
  expect(open().notices()[0]).toMatchObject({text:"普通会话自己的答复",mainEventId:event.id});
  expect(open().notices()[0]?.unscopedSynthesis).toBeUndefined();
});

it("can note an advisory finding without replying and does not ask for a decision that never arose", () => {
  const run=task("quiz");
  open().report(run.runId,1,"progress","operation","运行日志");
  expect(open().claimMainEvent()).toBeUndefined();
  open().report(run.runId,1,"finding","finding","一条可存档的发现");
  const finding=open().claimMainEvent()!;
  expect(open().settleMainEvent(finding.id,{outcome:"noted"})).toBe(true);
  open().waitFor([run.id],"decision","仅有问题需要我决定时才问",undefined,"condition",true);
  finish(run,"正常收尾");
  const actual=open().claimMainEvent()!;
  expect(actual.kind).toBe("final");
  expect(open().settleMainEvent(actual.id,{outcome:"delivered"})).toBe(true);
  expect(open().publishPending()).toBe(1);
  expect(open().claimMainEvent()).toBeUndefined();
});

it("finishes a muted registered post-check privately, even if it was muted after claim", () => {
  const worker=task("原始会话"), wait=group([worker]);
  finish(worker,"raw"); const event=open().claimMainEvent()!;
  open().setMuted(worker.id,worker.runId,true);
  expect(open().mainEventCurrent(event.id)).toBe(true);
  open().settleMainEvent(event.id,{outcome:"delivered",text:"私有复查",observation:{...check,baselineCallId:"checked"}});
  expect(open().details(wait.id)[0].result).toBe("私有复查");
  open().setMuted(worker.id,worker.runId,false);
  expect(open().publishPending()).toBe(0);
  expect(open().claimMainEvent()).toBeUndefined();
});

it.each(["waiting","claimed","prepared"] as const)("follows a changed dependency from %s without publishing the old decision", phase => {
  const source=task("A"), wait=group([source]);
  if (phase !== "waiting") finish(source,"OLD");
  const stale=phase==="waiting" ? undefined : open().claimMainEvent();
  if (stale && phase==="prepared")open().settleMainEvent(stale.id,{outcome:"delivered",text:"OLD",observation:check});
  const next={...source,revision:2,runId:randomUUID(),requestId:"user-new",instruction:"新版范围",state:"running" as const};
  open().record(next);
  expect(open().publishPending()).toBe(0);
  expect(open().claimMainEvent()).toBeUndefined();
  if (stale) expect(open().mainEventCurrent(stale.id)).toBe(false);
  finish(next,"NEW");
  const resumed=open().claimMainEvent()!;
  expect(resumed).toMatchObject({taskId:wait.id,requestId:"user-new",recheck:check,kind:"wait-results",sources:[{runId:next.runId}],evidence:[{text:"NEW"}]});
  open().settleMainEvent(resumed.id,{outcome:"delivered",text:"NEW check",observation:{...check,baselineCallId:"latest"}});
  expect(open().publishPending()).toBe(1);
  expect(open().notices().map(n=>n.text)).toEqual(["NEW check"]);
});

it("nests a real follow-up under its authorizing user and carries the outstanding post-check exactly once", () => {
  const child=task("source"), wait=open().waitFor([child.id],"results","补齐后再查一次",undefined,"origin-user",true,false,false,false,check);
  finish(child,"执行报告"); const original=open().claimMainEvent()!;
  expect(()=>open().settleMainEvent(original.id,{outcome:"continued"})).toThrow("后续工作");
  const extra=task("补充证据",{requestId:original.id});
  expect(open().settleMainEvent(original.id,{outcome:"continued"})).toBe(true);
  expect(open().publishPending()).toBe(0);
  expect(open().claimMainEvent()).toBeUndefined();
  finish(extra,"补充结果"); const follow=open().claimMainEvent()!;
  expect(follow).toMatchObject({taskId:wait.id,requestId:"origin-user",recheck:check,sources:[{runId:extra.runId}]});
  expect(follow.id).not.toBe(original.id);
  open().settleMainEvent(follow.id,{outcome:"partial",text:"补充已得，列表仍待核对。"});
  expect(open().publishPending()).toBe(1);
  expect(open().details(wait.id)[0].state).toBe("attention");
  expect(open().claimMainEvent()).toBeUndefined();
});

it("never revives a previously published or cancelled parent; an interrupted event is inspectable after restart", () => {
  const run=task("old");
  const waiting=group([run]);finish(run,"old");
  const event=open().claimMainEvent()!;
  open().transition({runId:waiting.id,state:"stopped"});
  expect(open().mainEventCurrent(event.id)).toBe(false);
  expect(open().settleMainEvent(event.id,{outcome:"partial",text:"stale"})).toBe(false);
  expect(open().publishPending()).toBe(0);
  const history=task("another task");finish(history,"raw");
  let claimed=open().claimMainEvent()!;
  if (claimed.taskId===run.id) {open().settleMainEvent(claimed.id,{outcome:"delivered"});open().publishPending();claimed=open().claimMainEvent()!;}
  open().interruptMainEvent(claimed.id,"主回合已启动，等待核对");
  expect(open().details(history.id)[0]).toMatchObject({state:"result",mainReview:{outcome:"interrupted"}});
  expect(open().claimMainEvent()).toBeUndefined();
  expect(open().publishPending()).toBe(0);
});

it("opens existing legacy parent files only for recovery and does not blindly publish their terminal text", () => {
  const run=task("legacy"), wait=open().waitFor([run.id],"results","旧承诺",undefined,"user",true);
  finish(run,"raw");
  const file=path.join(directory,"tasks.json");
  const rows = decodeMintBotLedger<Record<string, any>>(readFileSync(file, "utf8"));
  rows.find(row=>row.id===wait.id)!.state="running";
  writeFileSync(file,JSON.stringify(rows));
  expect(open().isLegacyParentRunning(wait.id)).toBe(true);
  open().finishParent(wait.id,"旧轮的报告并未证明查过");
  expect(open().isLegacyParentRunning(wait.id)).toBe(false);
  expect(open().publishPending()).toBe(0);
  const recovery=open().claimMainEvent()!;
  expect(recovery.evidence.map(row=>row.text)).toContain("旧轮的报告并未证明查过");
});

it("an answer arriving between claim and session startup releases the stale decision writer", () => {
  const blocked=task("waiting"), other=task("other");
  open().report(blocked.runId,1,"login","decision","已登录吗？");
  const decision=open().claimMainEvent()!;
  open().append(blocked.id,1,"answer","已登录","note",false,undefined,1,{publicOnly:true,answerTo:"login"});
  expect(open().mainEventCurrent(decision.id)).toBe(false);
  finish(other,"已核对");
  expect(open().claimMainEvent()?.runId).toBe(other.runId);
  expect(open().notices()).toHaveLength(0);
});

it("uses the current user's request when a closed decision carries answers into its next execution", () => {
  const before=task("decision");
  open().report(before.runId,1,"pick","decision","采用哪一份资料？");
  finish(before,"请先确认");
  const next={...before,revision:2,runId:randomUUID(),requestId:"user-answer",state:"running" as const,
    carryDecisions:true,decisionAnswer:{id:"pick",text:"采用 B"}};
  open().record(next);
  const scope=open().scope(next.runId);
  open().receipt(next.runId,"provider",scope,true);
  open().resolveDecisions(next.runId,scope.version,["pick"],"provider");
  finish(next,"采用 B 后完成",scope.version);
  expect(open().claimMainEvent()).toMatchObject({runId:next.runId,requestId:"user-answer"});
});

it("waits for the later results when one member of a comparison fails early", () => {
  const a=task("A");
  const b=task("B");
  const wait=open().waitFor([a.id,b.id],"results","等两份收尾后比较。",undefined,randomUUID(),true,false,false,false);
  open().transition({runId:a.runId,state:"failed",error:"A 无法打开资料"},1);
  expect(open().claimMainEvent()).toBeUndefined();
  expect(open().details(wait.id)[0].state).toBe("waiting");

  finish(b,"B 已核对到三条记录");
  const combined=open().claimMainEvent();
  expect(combined).toMatchObject({taskId:wait.id,kind:"wait-results"});
  expect(combined?.evidence).toEqual(expect.arrayContaining([
    {title:"A",text:"A 无法打开资料"},
    expect.objectContaining({title:"B",text:expect.stringContaining("B 已核对到三条记录")}),
  ]));
  expect(open().settleMainEvent(combined!.id,{outcome:"partial",text:"A 无法打开资料。B 已核对到三条记录。"})).toBe(true);
  expect(open().publishPending()).toBe(1);
  expect(open().notices()).toHaveLength(1);
  expect(open().claimMainEvent()).toBeUndefined();
});

it("preserves a passing-tests condition even on an untracked legacy project session", () => {
  const ordinary=task("旧普通会话",{kind:"session",trackedSession:false});
  const wait=open().waitFor([ordinary.id],"results","验证通过后汇报",undefined,randomUUID(),true,false,true,true);
  expect(wait.evidenceRequired).toBe("passing_tests");
  finish(ordinary,"普通会话里写了测试通过。");
  const review=open().claimMainEvent();
  expect(review?.taskId).toBe(wait.id);
  expect(()=>open().settleMainEvent(review!.id,{outcome:"delivered",text:"测试通过。"})).toThrow("尚未取得证据");
  expect(open().publishPending()).toBe(0);
});

it("keeps a decision condition waiting while the accepted user input can answer it", () => {
  const child=task("Waiting for a format");
  const rule=open().waitFor([child.id],"decision","有问题需要我决定时再问",undefined,"original-user",true);
  open().report(child.runId,1,"choose","decision","选 CSV 还是 PDF？");
  expect(open().claimMainEvent({accepted:2,finished:1})).toBeUndefined();
  expect(open().details(rule.id)[0]?.state).toBe("waiting");

  const update={originRequestId:"answer-user",answerTo:"choose",publicOnly:true};
  open().append(child.id,1,"answer-user/input","只用 CSV","note",false,undefined,1,update);
  const scope=open().scope(child.runId);
  open().receipt(child.runId,"confirmed-answer",scope,true);
  open().resolveDecisions(child.runId,scope.version,["choose"],"confirmed-answer");
  finish(child,"已按 CSV 核对",scope.version);
  const ready=open().claimMainEvent({accepted:2,finished:2});
  expect(ready).toMatchObject({taskId:child.id,kind:"final"});
  expect(open().details(rule.id)[0]?.state).toBe("result");
});

it.each(["mute","withdraw"] as const)("can %s a confirmed group reply while newer user input is still waiting", action => {
  const child=task("Summary source");
  const groupTask=open().waitFor([child.id],"results","核对后汇报",undefined,"original-user",true);
  finish(child,"执行结果");
  const main=open().claimMainEvent()!;
  expect(open().settleMainEvent(main.id,{outcome:"delivered",text:"主会话核对结果"})).toBe(true);
  expect(open().publishPending({accepted:2,finished:1})).toBe(0);
  if (action==="mute") expect(open().setMuted(groupTask.id,groupTask.id,true).muted).toBe(true);
  else expect(open().withdrawUndelivered(groupTask.id)).toBe(true);
  expect(open().publishPending({accepted:2,finished:2})).toBe(0);
  expect(open().notices()).toEqual([]);
  expect(open().details(groupTask.id)[0]).toMatchObject({state:"result",result:"主会话核对结果"});
});

it.each([true, false])("retains a source's latest mute=%s while its combined report is silenced", muted => {
  const a = task("A"), b = task("B");
  const group = open().waitFor([a.id,b.id], "results", "两份核对结束后一起汇报", undefined, randomUUID(), true);
  if (!muted) open().setMuted(a.id,a.runId,true);
  open().setMuted(group.id,group.id,true);
  open().setMuted(a.id,a.runId,muted);
  open().setMuted(group.id,group.id,false);

  finish(a,"A 核对完成");
  finish(b,"B 核对完成");
  const event = open().claimMainEvent()!;
  expect(event).toMatchObject({taskId:group.id,kind:"wait-results",notify:!muted});
  expect(open().details(a.id)[0].muted).toBe(muted);
  expect(open().settleMainEvent(event.id,{outcome:"delivered",text:"A、B 均已核对"})).toBe(true);
  expect(open().publishPending()).toBe(muted ? 0 : 1);
  expect(open().notices().map(n => n.text)).toEqual(muted ? [] : ["A、B 均已核对"]);
});
