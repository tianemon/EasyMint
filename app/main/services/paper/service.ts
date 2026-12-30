import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { MiBoFileReceipt } from "../mibo-file-store";
import { featureState, type FeatureId } from "../../../shared/mibo-features";
import { paperSection, partSize } from "../../../shared/paper/model";
import type { Job, Submission, Timing } from "../../../shared/paper/model";
import { scheduleSummary } from "../../../shared/scheduled-tasks";
import type { ScheduledTask } from "../../../shared/scheduled-tasks";
import type { ScheduledTasks } from "../schedule/service";
import type { MintBotInputs } from "../mintbot-inputs";
import type { ToolDefinition } from "../pi-sdk";
import { PaperStore } from "./store";
import { journalTools } from "./tools";
import { parsePaperRequest } from "./schema";

interface Scope {
  device: string;
  guard: () => void;
  send: (id: string, text: string) => Promise<unknown>;
  deliveries?: (limit: number) => Promise<unknown>;
  original?: (id: string) => Promise<MiBoFileReceipt>;
}
interface Options {
  store: PaperStore;
  inputs: MintBotInputs;
  generation: string;
  schedules?: ScheduledTasks;
  enabled?: (id: FeatureId) => boolean;
  scheduling: () => boolean;
  changed: () => void;
  paint: (id: string, prompt: string, tool: ToolDefinition, signal: AbortSignal) => Promise<void>;
}
function scheduleInfo(task: ScheduledTask): Job["plan"] {
  const { id, revision, nextAt, state, schedule, instructions } = task;
  if (schedule.repeat === "interval") return undefined;
  return { id, revision, state, nextAt, timing: schedule as Timing, text: instructions };
}

export class PaperService {
  private readonly running = new Map<string, AbortController>();
  private initialized = false;
  constructor(private readonly options: Options) {}

  private requireExtension(id: FeatureId) {
    if (this.options.enabled?.(id) === false) throw new Error(id === "notes" ? "笔记扩展已关闭。" : "手账扩展已关闭。");
  }
  private withPlan(job: Job): Job {
    if (!job.plan) return job;
    const task = this.options.schedules?.read(job.plan.id, this.options.generation, 0, "status")?.task;
    return task
      ? { ...job, plan: scheduleInfo(task) }
      : { ...job, status: "failed", plan: undefined, error: "原计划已停止或会话已清空。" };
  }
  private finish(job: Job) {
    const result = this.options.store.finish(job);
    this.options.changed();
    return result;
  }
  private async importFile(id: string, scope: Scope) {
    if (!scope.original) throw new Error("当前主机不支持导入聊天附件。");
    const file = await scope.original(id);
    const types: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
      avif: "image/avif",
    };
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const asset = {
      id: randomUUID(),
      size: file.size,
      name: file.name,
      mime: Object.hasOwn(types, ext) ? types[ext] : "application/octet-stream",
    };
    const handle = await open(file.path, "r");
    try {
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(partSize);
      for (let offset = 0; offset < file.size || offset === 0; offset += partSize) {
        const length = Math.min(partSize, file.size - offset);
        let filled = 0;
        while (filled < length) {
          const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
          if (!bytesRead) throw new Error("聊天附件不完整。");
          filled += bytesRead;
        }
        scope.guard();
        hash.update(buffer.subarray(0, length));
        this.options.store.putAsset(asset, offset, buffer.toString("base64", 0, length));
      }
      if (hash.digest("hex") !== file.sha256 || (await scope.original(id)).sha256 !== file.sha256)
        throw new Error("原附件内容已变化。");
      return asset;
    } catch (error) {
      this.options.store.discardAsset(asset.id);
      throw error;
    } finally {
      await handle.close();
    }
  }
  private async submit(scope: Scope, request: Submission) {
    const { store, generation, schedules, inputs } = this.options;
    if (request.generation !== generation) throw new Error("MiBo 会话已切换，请重新提交。");
    const current = store.read(request.page);
    if (!current || current.doc.trashed) throw new Error("来源已移除。");
    this.requireExtension(paperSection(current.doc));
    const { data, id } = request;
    const { job, fresh } = store.reserve(request, scope.device);
    if (!fresh && (job.status !== "running" || data.kind === "draw")) return this.withPlan(job);
    try {
      if (data.kind === "draw") {
        if (current.doc.kind !== "sheet") throw new Error("请从手账页提交留言。");
        const last = data.previous ? store.job(data.previous)?.job : undefined;
        if (last && last.page !== job.page) throw new Error("这份候选属于另一页。");
        const controller = new AbortController();
        const check = () => {
          controller.signal.throwIfAborted();
          this.requireExtension("journal");
          scope.guard();
          const row = store.read(job.page);
          if (!row || row.doc.trashed || row.doc.kind !== "sheet") throw new Error("手账页已移除。");
          const book = store.read(row.doc.book);
          if (!book || book.doc.trashed) throw new Error("手账已移除。");
        };
        const draft = journalTools(current.doc, data, last, check);
        check();
        this.running.set(id, controller);
        void this.options
          .paint(id, draft.prompt, draft.tool, controller.signal)
          .then(() => {
            check();
            if (!draft.proofs.size) throw new Error("模型没有返回可试贴的图层，请修改留言后重试。");
            this.finish({ ...job, status: "ready", proofs: [...draft.proofs.values()] });
          })
          .catch((error) => {
            this.finish({
              ...job,
              status: controller.signal.aborted ? "cancelled" : "failed",
              error: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => this.running.delete(id));
        return job;
      }
      if (current.doc.kind !== "note") throw new Error("请从笔记提交。");
      if (data.kind === "message") {
        await scope.send(id, data.text);
        return this.finish({ ...job, status: "sent" });
      }
      if (!data.timing || !schedules || !this.options.scheduling())
        throw new Error("请开启 MiBo 定时任务并选择有效的触发时间。");
      inputs.rememberTaskRequest({ id, taskId: id, runId: id, clientId: scope.device, text: data.text });
      const plan = schedules.createForBot(
        {
          kind: data.kind,
          title: data.text.split("\n")[0],
          instructions: data.text,
          schedule: data.timing,
          notification: "all",
          ...(data.kind === "reminder" ? { reminderDelivery: "notification" } : {}),
        },
        { kind: "mintbot", generation, requestId: id },
        id,
      );
      return this.finish({ ...job, status: "sent", plan: scheduleInfo(plan) });
    } catch (error) {
      return this.finish({ ...job, status: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }
  async handle(raw: unknown, scope: Scope) {
    scope.guard();
    const { store, generation, schedules, changed } = this.options;
    const query = parsePaperRequest(raw);
    if (!this.initialized) {
      store.interruptDrawing();
      this.initialized = true;
    }
    const extensions = featureState(this.options.enabled ?? (() => true));
    const hello = { ...store.hello(), extensions, noteStationery: true, emptyTrash: true };
    if (query.action === "hello") return hello;
    if (z.object({ library: z.uuid() }).parse(raw).library !== hello.library) throw new Error("原资料库已切换。");
    if (query.action === "schedule-list") {
      return { enabled: !!schedules && this.options.scheduling(), generation,
        tasks: schedules?.list(generation, "status").map(({task}) => scheduleSummary(task)) ?? [] };
    }
    if (query.action === "schedule-reminder" || query.action === "schedule-state") {
      if (query.generation !== generation) throw Error("会话已经切换，请刷新。");
      if (!schedules || !this.options.scheduling()) throw Error("请先开启 MiBo 定时任务。");
      scope.guard();
      if (query.action === "schedule-state") {
        const task = schedules.setState(query.id, query.rev, query.change, generation);
        changed();
        return scheduleSummary(task);
      }
      const {op, text, timing} = query;
      // Fixed reminders need a durable receipt even when no conversation file exists yet.
      const { job } = store.reserve({id:op,page:"schedule",generation,data:{kind:"reminder",text,timing}},scope.device);
      if (job.plan) {
        const existing = schedules.read(job.plan.id,generation,0,"status");
        if (!existing) throw Error("原计划已移除。");
        return scheduleSummary(existing.task);
      }
      if (job.status === "failed") throw Error(job.error);
      try {
        this.options.inputs.rememberTaskRequest({id:op,taskId:op,runId:op,clientId:scope.device,text});
        const task = schedules.createForBot({
          kind:"reminder", title:text.split("\n")[0], instructions:text, schedule:timing,
          reminderDelivery:"notification", notification:"all",
        }, {kind:"mintbot",generation,requestId:op}, op);
        this.finish({...job,status:"sent",plan:scheduleInfo(task)});
        return scheduleSummary(task);
      } catch(error) {
        this.finish({...job,status:"failed",error:error instanceof Error?error.message:String(error)});
        throw error;
      }
    }
    if (query.action === "empty-trash") {
      this.requireExtension(query.section);
      scope.guard();
      const count = store.emptyTrash(query.section, query.entries);
      changed();
      return count;
    }
    if (query.action === "library") {
      const check=()=>{
        scope.guard();
        if(this.options.enabled?.("library")===false)throw Error("资料库已关闭。");
      };
      check();
      const value=await store.library.run(query.input,scope.device,check);
      check();
      return value;
    }
    if (query.action === "ledger") {
      if (!extensions.ledger) throw Error("记账扩展已关闭。");
      scope.guard();
      const result = store.ledger.run(query.method, query.input, JSON.stringify(["device",scope.device,query.op]), scope.device);
      if (query.method !== "query" && query.method !== "summary") changed();
      return result;
    }
    if (query.action === "jobs" || query.action === "previous") {
      const row = store.read(query.action === "jobs" ? query.page : query.id);
      if (row) this.requireExtension(paperSection(row.doc));
    }
    if (!extensions.notes && !extensions.journal && query.action !== "pull" && query.action !== "cancel") {
      throw new Error("笔记与手账扩展已关闭。");
    }
    switch (query.action) {
      case "pull": {
        const feed = store.pull(query.since, query.until);
        return { ...feed, extensions, entries: feed.entries.filter(entry => extensions[paperSection(entry.doc)]) };
      }
      case "save": {
        this.requireExtension(paperSection(query.edit.doc));
        const result = store.save(query.edit);
        if (result.ok) changed();
        return result;
      }
      case "asset-get":
        return store.getAsset(query.id, query.offset);
      case "asset-put":
        return store.putAsset(query.asset, query.offset, query.data);
      case "deliveries":
        return scope.deliveries?.(query.limit);
      case "import":
        return this.importFile(query.id, scope);
      case "previous":
        return store.previous(query.id, query.rev);
      case "jobs":
        return store.jobs(query.page).map((job) => this.withPlan(job));
      case "submit":
        return this.submit(scope, query.request);
      case "cancel": {
        const current = store.job(query.id)?.job;
        if (!current || current.kind !== "draw") throw new Error("找不到绘制请求。");
        this.running.get(query.id)?.abort();
        return this.finish({ ...current, status: "cancelled" });
      }
      case "plan": {
        this.requireExtension("notes");
        const job = store.job(query.id)?.job;
        if (!job?.plan || !schedules || schedules.originRequest(job.plan.id, generation) !== job.id)
          throw new Error("找不到这篇笔记的计划。");
        if (query.change === "reschedule") {
          if (!query.timing) throw new Error("请设置新时间。");
          schedules.patch(job.plan.id, { schedule: query.timing }, generation, query.rev);
        } else schedules.setState(job.plan.id, query.rev, query.change, generation);
        changed();
        return this.withPlan(job);
      }
    }
  }
  stop() {
    for (const controller of this.running.values()) controller.abort();
  }
}
