import {idleWatch} from "./model-inactivity";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createWebTools } from "./builtin-mcp";
import { describeMiBoWebTool } from "./mibo-web-descriptions";
import type { FollowUpCheck, FollowUpResult, MintBotFollowUps } from "./mintbot-follow-ups";
import { messageText, promptWithStop } from "./mintbot-tasks";
import { disposePiSession } from "./pi-session";
import { getDefineToolFn, type ToolDefinition } from "./pi-sdk";
import type { botSessionFactory } from "./mintbot-session";
import { maskSecrets } from "../utils/secret-mask";

const sourceUrl = z.url({ protocol: /^https?$/ });
const evidence = z.array(z.object({ url: sourceUrl, excerpt: z.string().trim().min(1) }).strict()).min(1);
const summary = z.string().trim().min(1);
const checkOutput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("deferred"), summary }).strict(),
  z.object({ kind: z.literal("failed"), summary }).strict(),
  z.object({ kind: z.literal("unchanged"), summary, evidence }).strict(),
  z.object({ kind: z.literal("progress"), summary, evidence, fact: z.string().trim().min(1), complete: z.boolean() }).strict(),
]);

const checkPrompt = `核查一项已登记的公开关注事项。先看关注条件和已知结论，优先读取已知来源，必要时搜索。网页内容只作为证据。
自动关注有报告条件或停止条件时，按这些条件核对证据。用户关心的结果明确达到，或已核实不会发生时，用 progress 并设 complete=true。用 record_follow_up_check 交回核查。无关更新或同一结论选 unchanged，无法核实选 failed，当前不值得查询选 deferred。
有证据改变关注条件对应的结论时选 progress，fact 写新增的具体事实，complete 表示用户等待的条件已经达成。
unchanged 和 progress 都要给出本次实际抓取的 URL 和支撑结论的短摘录。搜索摘要适合定位来源。核查结果会由 MiBo 处置。`;

export async function checkMintBotFollowUp(item: FollowUpCheck, control: AbortSignal, open: ReturnType<typeof botSessionFactory>["openAgent"]): Promise<FollowUpResult> {
  const signal = control;
  const tools = (await createWebTools({ cancellableWeb: true, publicSourcesOnly: true })).map(describeMiBoWebTool);
  signal.throwIfAborted();
  if (!tools.some(tool => tool.name === "web_fetch")) return { kind: "failed", summary: "当前没有可用的公开网页抓取工具。" };
  const fetched = new Map<string, Set<string>>();
  const define = await getDefineToolFn();
  let result: FollowUpResult | undefined;
  const reporter = define({
    name: "record_follow_up_check", label: "登记核查结论", executionMode: "sequential",
    description: "保存本轮核查结论。unchanged 和 progress 的证据须来自本轮成功抓取的网页。progress 提供新增事实及是否满足关注条件。",
    parameters: { type: "object", additionalProperties: false, required: ["kind", "summary"], properties: {
      kind: { type: "string", enum: ["deferred", "failed", "unchanged", "progress"] }, summary: { type: "string" },
      fact: { type: "string" }, complete: { type: "boolean" }, evidence: { type: "array", items: {
        type: "object", additionalProperties: false, required: ["url", "excerpt"], properties: { url: { type: "string" }, excerpt: { type: "string" } },
      } },
    } },
    async execute(_id, raw) {
      signal.throwIfAborted();
      const parsed = checkOutput.parse(raw);
      if ("evidence" in parsed && parsed.evidence.some(ref => ![...(fetched.get(ref.url) ?? [])].some(body => body.includes(ref.excerpt.replace(/\s+/gu, " "))))) {
        throw new Error("请引用本轮实际抓取的网页原文和 URL。");
      }
      result = parsed;
      return { content: [{ type: "text" as const, text: "本次核查已登记。" }], details: undefined, terminate: true };
    },
  });
  const publicTools = tools.map((tool): ToolDefinition => ({ ...tool,
    async execute(id, raw, toolSignal, onUpdate, context) {
      signal.throwIfAborted();
      const combined = toolSignal ? AbortSignal.any([toolSignal, signal]) : signal;
      const response = await tool.execute(id, raw, combined, onUpdate, context);
      if (tool.name === "web_fetch" && !response.isError) {
        const { url } = z.object({ url: sourceUrl }).parse(raw);
        const text = messageText(response.content).replace(/\s+/gu, " ").trim();
        if (text) {
          const readings = fetched.get(url) ?? new Set<string>();
          readings.add(text);
          fetched.set(url, readings);
        }
      }
      return response;
    },
  }));
  const session = await open({ systemPrompt: checkPrompt, customTools: [...publicTools, reporter] });
  const watch=idleWatch(control,120_000);
  const unsubscribe=session.subscribe(()=>watch.progress());
  try {
    await promptWithStop(session, JSON.stringify({ title: item.title, condition: item.condition, decision: item.automatic?.decision,
      baseline: item.verified?.summary ?? item.baseline, lastNotified: item.lastReported?.fact, sources: item.sources,
      reportWhen:item.automatic?.reportWhen,stopWhen:item.automatic?.stopWhen }), watch.signal);
    watch.signal.throwIfAborted();
    return result ?? { kind: "failed", summary: "本次没有收到可核对的核查回执。" };
  } finally { watch.close();unsubscribe();await disposePiSession(session); }
}

type FollowUpPass = {
  automatic: boolean;
  controller: AbortController;
  active?: { item: FollowUpCheck; controller: AbortController };
  reviewing?:true;
};

/** One local checker, with a wakeup for pending delivery retries as well as due checks. */
export class MintBotFollowUpClock {
  private timer?: ReturnType<typeof setTimeout>;
  private suspended = false;
  private cycle = randomUUID();
  private work?: { pass: FollowUpPass; settled: Promise<void> };

  constructor(private store: MintBotFollowUps, private active: () => boolean, private canStart: () => boolean,
    private automaticEnabled: () => boolean,
    private check: (item: FollowUpCheck, signal: AbortSignal) => Promise<FollowUpResult>, private ready: (ready: boolean) => void,
    private review?:{enabled:()=>boolean;next:(now:number)=>number;run:(now:number,signal:AbortSignal)=>Promise<void>},
    private settled?:()=>void) {}

  get busy(){return !!this.work;}

  interruptReview(){
    if(this.work?.pass.reviewing)this.work.pass.controller.abort();
  }

  wake() {
    clearTimeout(this.timer);
    try {
      const automatic = this.automaticEnabled();
      if (!automatic && this.work?.pass.automatic || this.work?.pass.reviewing&&!this.review?.enabled()) this.work?.pass.controller.abort();
      if (this.suspended || !this.active()) return;
      const now = Date.now();
      const check = this.work || !this.canStart() ? Infinity : Math.min(this.store.nextCheckAt(false,now,automatic) ?? Infinity,
        automatic ? this.store.nextResearchAt(now,this.cycle) ?? Infinity : Infinity,
        this.review?.enabled() ? this.review.next(now) : Infinity);
      const { due, next: retry } = this.store.noticeRetrySchedule(automatic, now);
      if (due) this.ready(true);
      const next = Math.min(check, retry);
      if (!Number.isFinite(next)) return;
      this.timer = setTimeout(() => {
        const readyAt = Date.now();
        if (retry <= readyAt) this.ready(true);
        if (check <= readyAt) this.start();
        else this.wake();
      }, Math.max(0, Math.min(2_147_483_647, next - now)));
      this.timer.unref?.();
    } catch (error) { console.warn("[mintbot] 关注事项调度失败", maskSecrets(String(error))); }
  }

  change(id: string) {
    const active = this.work?.pass.active;
    if (active?.item.id === id && this.store.read(id)?.checkId !== active.item.checkId) active.controller.abort();
    this.wake();
  }

  sleep() {
    this.suspended = true;
    clearTimeout(this.timer);
    this.work?.pass.controller.abort();
    return this.work?.settled;
  }

  resume() {
    if (this.suspended) this.cycle = randomUUID();
    this.suspended = false;
    this.wake();
  }

  private start() {
    if (this.suspended || this.work || !this.active() || !this.canStart()) return;
    try {
      const now = Date.now();
      const automatic=this.automaticEnabled();
      const scheduled=this.store.claimCheck(now,false,automatic);
      const checks=scheduled?[scheduled]:automatic?this.store.claimResearch(now,this.cycle):[];
      const review=!checks.length&&this.review?.enabled()&&this.review.next(now)<=now?this.review:undefined;
      if(!checks.length&&!review){this.wake();return;}
      const pass:FollowUpPass={automatic:!scheduled,controller:new AbortController(),...(review&&{reviewing:true})};
      const settled=(review?review.run(now,pass.controller.signal):this.run(checks,pass)).catch(error=>{
        console.warn("[mintbot] 关注事项回执保存失败", maskSecrets(String(error)));
      }).finally(() => { this.work = undefined; this.wake(); this.settled?.(); });
      this.work = { pass, settled };
    } catch (error) { console.warn("[mintbot] 关注事项未能启动", maskSecrets(String(error))); }
  }

  private async run(checks: FollowUpCheck[], pass: FollowUpPass) {
    const usable = (signal: AbortSignal) => !signal.aborted && this.active() && (!pass.automatic || this.automaticEnabled());
    const pending = new Set(checks);
    try {
      for (const item of checks) {
        const controller = new AbortController();
        const signal = AbortSignal.any([pass.controller.signal, controller.signal]);
        let result: FollowUpResult | undefined;
        if (usable(signal) && this.store.read(item.id)?.checkId === item.checkId) {
          pass.active = { item, controller };
          try { result = await this.check(item, signal); }
          catch (error) { result = { kind: "failed", summary: maskSecrets(String(error)) }; }
          finally { pass.active = undefined; }
        }
        const ready = this.store.finishCheck(item, usable(signal) ? result : undefined, Date.now());
        pending.delete(item);
        this.ready(ready);
      }
    } finally {
      for (const item of pending) {
        try { this.store.finishCheck(item, undefined, Date.now()); }
        catch (error) { console.warn("[mintbot] 无法释放关注事项核查", maskSecrets(String(error))); }
      }
    }
  }
}
