import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MintBotInputs } from "./mintbot-inputs";
import type { FollowUpResult, MintBotFollowUps } from "./mintbot-follow-ups";
import { MintBotFollowUpClock } from "./mintbot-follow-up-worker";

let home: string;
let store: MintBotFollowUps;
const generation = randomUUID();
const question = { title: "Strata 格式支持", condition: "确认现有 GGUF 能否导入。", sources: ["https://example.test/release"] };
const evidence = [{ url: question.sources[0]!, excerpt: "支持导入指定格式。" }];
const progress: FollowUpResult = { kind: "progress", summary: "发布说明确认可以导入。", evidence, fact: "同一格式已受支持", complete: true };

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "mibo-follow-ups-"));
  store = new MintBotInputs(home, generation).followUps;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("limits discovery to a startup pass and one more after six hours in the same online cycle", () => {
  const opened = new Date(2026, 11, 6, 8).getTime();
  const hour = 3_600_000;
  expect(store.claimResearch(opened, "launch")).toEqual([]);
  for (let i = 1; i <= 3; i++) {
    store.observe({ ...question, title: `事项 ${i}`, condition: `核对版本 ${i}。`, baseline: "尚未支持。", decision: "是否升级。" },
      { requestId: `source-${i}`, operation: "discovery" }, undefined, opened, `pi/chat/source-${i}`);
  }
  expect(store.nextResearchAt(opened, "launch")).toBe(opened);
  const first = store.claimResearch(opened, "launch");
  expect(first).toHaveLength(2);
  for (const item of first) store.finishCheck(item, { kind: "unchanged", summary: "没有变化。", evidence }, opened);
  expect(store.claimResearch(opened + 6 * hour - 1, "launch")).toEqual([]);
  const reopened = new MintBotInputs(home, generation).followUps;
  expect(reopened.claimResearch(opened + 6 * hour, "another-launch")).toEqual([]);
  const second = store.claimResearch(opened + 6 * hour, "launch");
  expect(second).toHaveLength(2);
  for (const item of second) store.finishCheck(item, { kind: "unchanged", summary: "没有变化。", evidence }, opened + 6 * hour);
  expect(store.claimResearch(opened + 12 * hour, "launch")).toEqual([]);
  expect(reopened.claimResearch(opened + 24 * hour, "another-launch")).toHaveLength(2);
});

it("keeps a running check when a different item from its batch is closed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const now = new Date(2026, 11, 6, 8).getTime();
  vi.setSystemTime(now);
  const first = store.observe({ ...question, baseline: "尚未支持。", decision: "是否导入。" },
    { requestId: "one", operation: "discovery" }, undefined, now, "pi/chat/one").item;
  const second = store.observe({ ...question, title: "另一项检查", condition: "核对另一个工具。", baseline: "尚未核实。", decision: "是否继续使用。" },
    { requestId: "two", operation: "discovery" }, undefined, now, "pi/chat/two").item;
  const unchanged: FollowUpResult = { kind: "unchanged", summary: "没有变化。", evidence };
  let release!: () => void;
  let active: AbortSignal | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const clock = new MintBotFollowUpClock(store, () => true, () => true, () => true, async (item, signal) => {
    if (item.id === second.id) {
      active = signal;
      await gate;
    }
    return unchanged;
  }, () => {});
  try {
    clock.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.read(first.id)?.checked?.kind).toBe("unchanged");
    expect(active?.aborted).toBe(false);
    store.manage(first.id, first.version, "close");
    clock.change(first.id);
    expect(active?.aborted).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.read(second.id)?.checked?.kind).toBe("unchanged");
  } finally {
    release();
    await clock.sleep();
    vi.useRealTimers();
  }
});

it("keeps an unchanged result readable and preserves it after a failed fetch", () => {
  const origin = { requestId: "input-1", operation: "tool-1" };
  const item = store.add(question, origin);
  expect(store.add(question, origin).id).toBe(item.id);
  const first = store.claimCheck(item.nextAt!)!;
  expect(store.claimCheck(item.nextAt!)).toBeUndefined();
  expect(store.finishCheck(first, { kind: "unchanged", summary: "本次核对无变化。", evidence }, item.nextAt!)).toBe(false);
  expect(store.claimNotice()).toBeUndefined();

  const next = store.nextCheckAt()!;
  expect(store.finishCheck(store.claimCheck(next)!, { kind: "failed", summary: "来源超时。" }, next)).toBe(false);
  expect(store.read(item.id)).toMatchObject({ checked: { kind: "failed", detail: "来源超时。" },
    verified: { summary: "本次核对无变化。", evidence } });
});

it("discards checks for edited, closed or deleted items and clears the old conversation's records", () => {
  const item = store.add(question, { requestId: "input-1", operation: "tool-1" });
  const old = store.claimCheck(item.nextAt!)!;
  const updated = store.manage(item.id, item.version, "update", { condition: "改查实际跑 64K 的测试。" })!;
  expect(store.finishCheck(old, progress, Date.now())).toBe(false);
  const next = store.claimCheck(updated.nextAt!)!;
  const closed = store.manage(item.id, updated.version, "close")!;
  expect(store.finishCheck(next, progress, Date.now())).toBe(false);
  expect(store.nextCheckAt()).toBeUndefined();
  const resumed = store.manage(item.id, closed.version, "resume")!;
  const pending = store.claimCheck(resumed.nextAt!)!;
  store.manage(item.id, resumed.version, "delete");
  expect(store.finishCheck(pending, progress, Date.now())).toBe(false);
  expect(store.claimNotice()).toBeUndefined();

  store.add(question, { requestId: "input-2", operation: "tool-2" });
  const another = new MintBotInputs(home, randomUUID()).followUps;
  another.add(question, { requestId: "input-3", operation: "tool-3" });
  new MintBotInputs(home, generation).clearHistory();
  expect(store.list()).toHaveLength(0);
  expect(another.list()).toHaveLength(1);
});

it("reconciles a saved reply on restart and skips the same fact after resuming", () => {
  const item = store.add(question, { requestId: "input-1", operation: "tool-1" });
  expect(store.finishCheck(store.claimCheck(item.nextAt!)!, progress, item.nextAt!)).toBe(true);
  const notice = store.claimNotice()!;
  const reopened = new MintBotInputs(home, generation).followUps;
  reopened.recover(new Map([[notice.notice.id, { replyId: "pi-reply", publishedAt: item.nextAt! }]]));
  expect(reopened.claimNotice()).toBeUndefined();
  expect(reopened.read(item.id)).toMatchObject({ closed: true, lastReported: { at: item.nextAt } });
  const resumed = reopened.manage(item.id, item.version, "resume")!;
  expect(reopened.finishCheck(reopened.claimCheck(resumed.nextAt!)!, { ...progress, summary: "另一个公告确认了同一事实。" }, resumed.nextAt!)).toBe(false);
  expect(reopened.claimNotice()).toBeUndefined();
});

it("keeps the same notice and evidence for two bounded delivery retries", () => {
  const item = store.add(question, { requestId: "input-1", operation: "tool-1" });
  const at = item.nextAt!;
  expect(store.finishCheck(store.claimCheck(at)!, progress, at)).toBe(true);
  const notice = store.claimNotice(false, at)!;
  store.retryNotice(notice, at);
  expect(store.noticeRetrySchedule(false, at)).toEqual({ due: false, next: at + 5_000 });
  expect(store.claimNotice(false, at + 4_999)).toBeUndefined();
  const firstRetry = store.claimNotice(false, at + 5_000)!;
  expect(firstRetry.notice.id).toBe(notice.notice.id);
  expect(firstRetry.verified.evidence).toEqual(notice.verified.evidence);
  store.retryNotice(firstRetry, at + 5_000);
  const secondRetry = store.claimNotice(false, at + 35_000)!;
  expect(secondRetry.notice.id).toBe(notice.notice.id);
  store.retryNotice(secondRetry, at + 35_000);
  store.recover(new Map());
  expect(store.claimNotice(false, at + 90_000)).toBeUndefined();
  expect(store.read(item.id)).toMatchObject({ verified: { evidence }, notice: { state: "interrupted" } });
});

it("deduplicates automatic observations against existing and closed items", () => {
  const observation = { ...question, baseline: "格式能否导入尚未核实。", decision: "能导入就使用现有文件。" };
  const first = store.observe(observation, { requestId: "input-1", operation: "tool-1" });
  expect(first.created).toBe(true);
  const repeat = store.observe({ ...observation, title: "  STRATA 格式支持 " }, { requestId: "input-2", operation: "tool-2" });
  expect(repeat).toMatchObject({ created: false, item: { id: first.item.id, nextAt: first.item.nextAt } });
  store.manage(first.item.id, first.item.version, "close");
  const later = store.observe(observation, { requestId: "input-3", operation: "tool-3" });
  expect(later).toMatchObject({ created: false, item: { id: first.item.id, closed: true, nextAt: null } });
});

it("deduplicates a new source for a long-running lead and preserves the already reported fact", () => {
  const now = new Date(2026, 11, 6, 8).getTime();
  const observation = { ...question, baseline: "尚待核实支持。", decision: "能导入就使用现有文件。" };
  const original = { requestId: "one", operation: "discovery" };
  const first = store.observe(observation, original, undefined, now, "pi/chat/one").item;
  const running = store.claimResearch(now, "launch")[0]!;
  expect(store.finishCheck(running, { ...progress, complete: false }, now)).toBe(true);
  store.finishNotice(store.claimNotice(true, now)!, "reported", now);

  const later = now + 30 * 86_400_000;
  const next = store.observe(observation, { requestId: "two", operation: "discovery" }, undefined, later, "pi/chat/two");
  expect(next.created).toBe(false);
  expect(next.item.id).toBe(first.id);
  expect(store.observe(observation, original, undefined, later, "pi/chat/one").item.id).toBe(first.id);
  expect(store.finishCheck(store.claimResearch(later, "another-launch")[0]!, progress, later)).toBe(false);
  expect(store.claimNotice(true, later)).toBeUndefined();
});

it("gates automatic checks and notices without affecting explicit work, and keeps checks and notices eligible after a long pause", () => {
  const now = Date.now();
  const automatic = store.observe({ ...question, baseline: "目前没有导入证据。", decision: "确定能否复用本机分片。" },
    { requestId: "auto", operation: "tool-1" }, undefined, now).item;
  const due = automatic.nextAt!;
  const later = now+30*86_400_000;
  expect(due - now).toBe(86_400_000);
  expect(automatic.automatic).not.toHaveProperty("expiresAt");
  expect(store.nextCheckAt(false, now)).toBeUndefined();
  expect(store.nextCheckAt(true, now)).toBe(due);
  expect(store.claimCheck(due, false)).toBeUndefined();

  const explicit = store.add({ ...question, condition: "核对实机数据。" }, { requestId: "user-asked", operation: "tool-2" });
  const ordinary = store.claimCheck(due, false)!;
  expect(ordinary.id).toBe(explicit.id);
  store.manage(explicit.id, explicit.version, "close");

  const check = store.claimCheck(later, true)!;
  expect(check.id).toBe(automatic.id);
  expect(store.finishCheck(check, progress, later)).toBe(true);
  expect(store.claimNotice(false, due)).toBeUndefined();
  expect(store.claimNotice(true, later+30*86_400_000)?.id).toBe(automatic.id);
});

it("queues a frequency suggestion based on verified outcomes without changing user-owned fields", () => {
  const item = store.add(question, { requestId: "settings", operation: "test" });
  const configured = store.editSettings({ action: "edit", id: item.id, version: item.version,
    changes: { intervalMinutes: 12, notification: "changes" } }, false, item.nextAt!);
  const unchanged: FollowUpResult = { kind: "unchanged", summary: "没有变化。", evidence };
  for (let i = 0; i < 5; i++) {
    // Start after the field's cooldown; the five checks can now support a suggestion.
    const at = item.nextAt! + 3 * 86_400_000 + i * 12 * 60_000;
    expect(store.finishCheck(store.claimCheck(at)!, unchanged, at)).toBe(false);
  }
  const reopened = new MintBotInputs(home, generation).followUps;
  const [row] = reopened.settingsList(false);
  expect(row).toMatchObject({ version: configured.version, settings: { intervalMinutes: 12, notification: "changes" },
    locks: ["intervalMinutes", "notification"], suggestions: [{ field: "intervalMinutes", value: 24 }] });
  const approved = reopened.editSettings({ action: "approve", id: item.id, version: row.version,
    suggestionId: row.suggestions[0].id }, false);
  expect(approved).toMatchObject({ settings: { intervalMinutes: 24 }, locks: ["intervalMinutes", "notification"], suggestions: [] });
  expect(reopened.proposeSettings(item.id, approved.version, { intervalMinutes: 12 }, "改回来")).toEqual([]);
  expect(() => reopened.editSettings({ action: "edit", id: item.id, version: row.version, changes: { intervalMinutes: 8 } }, false)).toThrow();
});

it("removes an unsafe slow-down proposal and escalates three failed checks without substituting old evidence", () => {
  const item = store.add(question, { requestId: "failure", operation: "test" });
  expect(store.proposeSettings(item.id, item.version, { intervalMinutes: 2880 }, "减少重复查看")).toHaveLength(1);
  const at = item.nextAt!;
  const unchanged: FollowUpResult = { kind: "unchanged", summary: "没有变化。", evidence };
  expect(store.finishCheck(store.claimCheck(at)!, unchanged, at)).toBe(false);
  for (let i = 1; i <= 3; i++) {
    const next = store.nextCheckAt()!;
    expect(store.finishCheck(store.claimCheck(next)!, { kind: "failed", summary: "来源超时。" }, next)).toBe(i === 3);
  }
  expect(store.settingsList(false)[0]).toMatchObject({ checked: { kind: "failed" }, consecutiveFailures: 3, suggestions: [] });
  expect(store.read(item.id)?.verified?.summary).toBe("没有变化。");
  const notice = store.claimNotice()!;
  expect(notice).toMatchObject({ notice: { kind: "health" }, verified: { summary: "来源超时。", evidence: [] } });
  store.finishNotice(notice, "reported");
  expect(store.read(item.id)?.lastReported).toBeUndefined();
  expect(store.read(item.id)?.closed).toBe(false);
});

it("reclaims a notice by the same id, with reconciliation, if the user dismisses a proposal during delivery", () => {
  const item = store.add(question, { requestId: "dismiss-race", operation: "test" });
  store.proposeSettings(item.id, item.version, { notification: "all" }, "有更多同步需求");
  const at = item.nextAt!;
  expect(store.finishCheck(store.claimCheck(at)!, progress, at)).toBe(true);
  const first = store.claimNotice()!;
  const suggestion = store.settingsList(false)[0].suggestions[0];
  store.editSettings({ id: item.id, version: item.version, action: "dismiss", suggestionId: suggestion.id }, false);
  // An old completion cannot erase the new claim or drop it from the queue.
  store.finishNotice(first, "reported");
  const retried = store.claimNotice()!;
  expect(retried.notice).toMatchObject({ id: first.notice.id, reconcile: true, state: "claimed" });
  expect(retried.version).toBe(item.version + 1);
  store.finishNotice(retried, "reported");
  expect(store.read(item.id)?.closed).toBe(true);
});

it.each(["unchanged", "progress", "failed"] as const)("all → changes rechecks the pending %s notice against the new policy", kind => {
  const item = store.add(question, { requestId: kind, operation: "test" });
  const configured = store.editSettings({ action: "edit", id: item.id, version: item.version, changes: { notification: "all" } }, false);
  const result: FollowUpResult = kind === "progress" ? progress : kind === "unchanged" ?
    { kind, summary: "无变化", evidence } : { kind, summary: "无法查询" };
  for (let i = 0; i < (kind === "failed" ? 3 : 1); i++) {
    const at = store.nextCheckAt()!;
    store.finishCheck(store.claimCheck(at)!, result, at);
  }
  const first = store.claimNotice()!;
  const now = Date.now();
  store.editSettings({ action: "edit", id: item.id, version: configured.version, changes: { notification: "changes" } }, false, now);
  expect(store.currentNotice(first)).toBe(false);
  store.retryNotice(first, now);
  if (kind === "unchanged") {
    expect(store.claimNotice()).toBeUndefined();
    expect(store.read(item.id)?.nextAt).toBe(now + 86_400_000);
  } else {
    expect(store.claimNotice()?.notice).toMatchObject({ id: first.notice.id, reconcile: true });
  }
});

it("settles a terminal fact silently when the user mutes an already claimed notice, even with a frequency edit", () => {
  const item = store.add(question, { requestId: "terminal", operation: "test" });
  const at = item.nextAt!;
  store.finishCheck(store.claimCheck(at)!, progress, at);
  const first = store.claimNotice()!;
  store.editSettings({ action: "edit", id: item.id, version: item.version, changes: { notification: "none", intervalMinutes: 15 } }, false, at);
  expect(store.currentNotice(first)).toBe(false);
  store.finishNotice(first, "reported", at);
  const reopened = new MintBotInputs(home, generation).followUps;
  expect(reopened.read(item.id)).toMatchObject({ closed: true, nextAt: null, handledFact: first.notice.fact });
  expect(reopened.read(item.id)?.lastReported).toBeUndefined();
  expect(reopened.claimNotice()).toBeUndefined();
  expect(reopened.claimCheck(at + 86_400_000)).toBeUndefined();
});

it("recovers only open legacy watches that lost their schedule to expiry",()=>{
  const active=store.observe({...question,decision:"核对",baseline:"未知"},{requestId:"legacy",operation:"one"}).item;
  const stopped=store.observe({...question,title:"旧事项",condition:"另一条件",decision:"另一个决定",baseline:"未知"},{requestId:"legacy",operation:"two"}).item;
  store.manage(stopped.id,stopped.version,"close");
  const db=new DatabaseSync(path.join(home,"inputs.sqlite"));
  try{
    db.prepare("UPDATE mintbot_follow_ups SET due_at=NULL,data=json_set(data,'$.automatic.expiresAt',1,'$.nextAt',NULL) WHERE generation=?").run(generation);
  }finally{db.close();}
  const reopened=new MintBotInputs(home,generation).followUps;
  reopened.recover(undefined);
  expect(reopened.read(active.id)?.automatic).not.toHaveProperty("expiresAt");
  expect(reopened.claimCheck(Date.now(),true)?.id).toBe(active.id);
  expect(reopened.read(stopped.id)).toMatchObject({closed:true,nextAt:null});
  expect(reopened.claimCheck(Date.now(),true)).toBeUndefined();
});
