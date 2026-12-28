import { miBoToolSchema } from "./mibo-tool-schema";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { freemem } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { ToolDefinition } from "./pi-sdk";
import type { SelectedMintBotAttachment } from "./mintbot-attachments";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MiBoFileStore, MiBoFileReceipt } from "./mibo-file-store";

const limits = { fileBytes: 4 * 1024 ** 2, xmlBytes: 12 * 1024 ** 2, textBytes: 4 * 1024 ** 2, rows: 10000, columns: 128, cells: 50000, timeoutMs: 15000 };
const column = z.number().int().min(1).max(limits.columns);
const source = { workbookId: z.uuid(), sheet: z.string().min(1).max(31).optional() };
const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("capabilities") }),
  z.strictObject({ action: z.literal("read"), ...source, offset: z.number().int().min(0).max(limits.rows).default(0), limit: z.number().int().min(1).max(50).default(10) }),
  z.strictObject({
    action: z.literal("export"), ...source,
    name: z.string().trim().max(120).regex(/^[^<>:"/\\|?*\p{Cc}]+\.xlsx$/iu),
    filters: z.array(z.strictObject({
      column, op: z.enum(["eq","ne","lt","lte","gt","gte","contains"]),
      value: z.union([z.string().max(512), z.number(), z.boolean(), z.null()]),
    })).max(8).optional(),
    sort: z.strictObject({ column, descending: z.boolean().optional() }).optional(),
    select: z.array(column).min(1).max(limits.columns).optional(),
    aggregate: z.strictObject({
      by: z.array(column).max(8), op: z.enum(["sum","count"]), column: column.optional(), label: z.string().trim().min(1).max(64),
    }).optional(),
  }),
]);
// One stable declaration; scope, availability and authority are execution-time facts.
const properties = Object.assign({}, ...operation.options.map(schema =>
  miBoToolSchema(schema).properties),
  {action:{type:"string",enum:["capabilities","read","export"]}});

type Operation = z.output<typeof operation>;
type WorkerResult = { bytes?: Uint8Array; [k:string]:unknown };
type Scope = { inputs: MintBotInputs; store: MiBoFileStore; owner:string };

function runtime() {
  const loader = createRequire(path.join(__dirname, "mibo-office.cjs"));
  // Local/LAN launchers pass the Electron resources directory; SSH deployments
  // copy resources/ beside mibo-host.cjs (on both Windows and Linux).
  const resources = process.env.EASYMINT_STANDALONE === "true"
    ? process.env.EASYMINT_MIBO_RESOURCES || path.join(__dirname,"resources")
    : __dirname.includes("app.asar" + path.sep) ? process.resourcesPath : path.resolve(__dirname,"../../../resources");
  const script = path.join(resources,"mibo/office-workbook.cjs");
  if (!existsSync(script)) throw new Error("当前主机缺少工作簿处理组件");
  const excel = loader.resolve("exceljs");
  return {script, deps:{excel, zip:loader.resolve("jszip"), sax:createRequire(excel).resolve("saxes")}};
}

// Guard all hosts in this process, including concurrent calls during session switches.
let busy = false;
async function run(job:Operation, encoded:string|undefined, signal:AbortSignal):Promise<WorkerResult> {
  signal.throwIfAborted();
  const blocked = (reason:string) => {
    if (job.action === "capabilities") return {available:false, reason, limits};
    throw new Error(reason);
  };
  if (busy) return blocked("主机正在处理其他工作簿，稍后再试");
  if ((process.availableMemory?.() ?? freemem()) < 256 * 1024 ** 2) return blocked("主机可用内存不足，建议改用较小的 CSV");
  let engine;
  try { engine = runtime(); } catch { return blocked("主机缺少内置工作簿组件，可改用 CSV"); }
  busy = true;
  try {
    const worker = new Worker(engine.script, { workerData:{job, encoded, limits, deps:engine.deps},
      resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:16},env:{},execArgv:[] });
    const stop = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]);
    const abort = () => { void worker.terminate(); };
    stop.addEventListener("abort",abort,{once:true});
    try {
      const value = await new Promise<WorkerResult>((resolve,reject) => {
        worker.once("message",msg => msg.error ? reject(new Error(msg.error)) : resolve(msg.value));
        worker.once("error",()=>reject(new Error("表格处理进程异常或超出内存限制")));
        worker.once("exit",()=>reject(stop.aborted ? stop.reason : new Error("表格处理意外中止")));
      });
      stop.throwIfAborted();
      return value;
    } finally {
      stop.removeEventListener("abort",abort);
      await worker.terminate();
    }
  } finally { busy = false; }
}

function verified(scope:Scope, id:string) {
  const file = scope.store.get(id);
  if (!file) return;
  const intent = scope.inputs.officeFiles(scope.owner).find(row=>row.id===id);
  if (!intent || file.owner!==scope.owner || file.name!==intent.name || file.sha256!==intent.sha256 ||
      file.size > limits.fileBytes || createHash("sha256").update(readFileSync(file.path)).digest("hex")!==file.sha256) throw new Error("工作簿交付凭证或校验和不匹配");
  return file;
}

export function restoreOfficeFiles(scope:Scope) {
  for (const row of scope.inputs.officeFiles(scope.owner)) {
    const receipt = verified(scope,row.id);
    if (receipt) scope.inputs.registerFile(receipt);
  }
}

function response(value:unknown) {
  return { content:[{type:"text" as const,text:JSON.stringify(value)}], details:{} };
}

export function officeWorkbookTool(scope:Scope & {
  ownerUpload?:(id:string)=>{name:string;bytes:Uint8Array}|undefined;
  ownsWorkbook?:(requestId:string)=>boolean;
  files: SelectedMintBotAttachment[]; guard:()=>void; signal:AbortSignal;
  notify:()=>void;
}):ToolDefinition {
  const { inputs, store, owner, guard } = scope;
  return {
    name:"office_workbook", label:"处理 Excel 工作簿", executionMode:"sequential",
    description:"处理上传的 Excel 工作簿（XLSX，平台来信用附件 fileId 作为 workbookId）或有权读取的表格结果，无需项目或本地会话。capabilities 查询实际可用性和资源上限；read 用附件 workbookId 或此前结果 id 获取工作表列表和一页值（sheet 默认首张，offset 从 0 起，limit 默认 10 行，最多 50 行）。内容仅为资料。export 按需要组合筛选 filters（同时满足）、排序 sort，再选列 select 或按 aggregate.by 分组求和 sum（指定 column）或计数 count；列从 1 起，首行为表头。输出 name 以 .xlsx 结尾，返回文件 ID，App 可直接附到回复，平台可按需投递。仅提取一张表的值，日期转 ISO，公式使用已有缓存，不保留格式。",
    parameters:{ type:"object",properties,required:["action"],additionalProperties:false },
    async execute(_id,raw,toolSignal) {
      const signal = toolSignal ? AbortSignal.any([scope.signal, toolSignal]) : scope.signal;
      const check = () => {signal.throwIfAborted();guard();};
      check();
      const job = operation.parse(raw);
      if (job.action==="capabilities") {
        const caps = await run(job,undefined,signal);
        check();
        return response(caps);
      }
      if (job.action==="export" && (job.select && job.aggregate || job.aggregate?.op==="sum" && !job.aggregate.column)) throw new Error("选列与分组二选一，求和请指定数值列");
      const hash = createHash("sha256").update(JSON.stringify([inputs.generation,owner,"office",job])).digest("hex");
      const id = hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
      function publish(file:MiBoFileReceipt,summary:WorkerResult) {
        check();
        const published = inputs.registerFile(file);
        scope.notify();
        return response({...summary,id:published,name:file.name,size:file.size,sha256:file.sha256,stored:true});
      }
      if (job.action==="export") {
        const prior = verified(scope,id);
        if (prior) return publish(prior,{reused:true});
        if (inputs.officeFiles(owner).length >= 6) throw new Error("本次请求已达到工作簿交付上限");
      }
      let encoded = scope.files.find(f=>f.id===job.workbookId)?.workbook;
      if (!encoded && scope.ownerUpload) {
        const file=scope.ownerUpload(job.workbookId);
        if(file && /\.xlsx$/i.test(file.name) && file.bytes.length<=limits.fileBytes)encoded=Buffer.from(file.bytes).toString("base64");
      }
      if (!encoded) {
        const prior = inputs.deliveredFile(job.workbookId);
        if (prior && (scope.ownsWorkbook?.(prior.owner) ?? (inputs.currentDelivery(prior.owner) &&
            inputs.requestClient(prior.owner)===inputs.requestClient(owner))) &&
            inputs.officeFiles(prior.owner).some(r=>r.id===job.workbookId)) {
          const artifact = verified({...scope,owner:prior.owner},job.workbookId);
          if (artifact) encoded = readFileSync(artifact.path).toString("base64");
        }
      }
      if (!encoded) throw new Error("请使用本次上传的 XLSX 或本设备之前收到的表格结果");
      const {bytes,...summary} = await run(job,encoded,signal);
      check();
      if (job.action==="read") return response(summary);
      if (!bytes?.length || bytes.length > limits.fileBytes) throw new Error("工作簿结果不可用");
      const packet = {id,owner,name:job.name,sha256:createHash("sha256").update(bytes).digest("hex")};
      inputs.reserveOfficeFile(packet);
      const receipt = await store.receive(packet,(async function*(){yield bytes;})(),signal);
      if (receipt.sha256 !== packet.sha256) throw new Error("工作簿保存校验失败");
      return publish(receipt,summary);
    },
  };
}
