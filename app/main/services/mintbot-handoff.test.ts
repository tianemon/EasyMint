import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MintBotHandoff, authorizedContinuation, authorizedWait } from "./mintbot-handoff";
import type { MintBotTaskRun } from "../../shared/mintbot";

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
