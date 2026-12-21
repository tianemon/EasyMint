import { constants as bufferLimits } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { MintBotTaskRun } from "../../shared/mintbot";

export const deviceTaskState = z.enum(["recorded", "submitted", "received", "running", "queued", "stopping", "stopped",
  "uncertain", "result", "failed", "interrupted", "waiting", "attention"]);
const report = z.object({id:z.string().max(1024).optional(),kind:z.enum(["progress","finding"]),
  text:z.string(),version:z.number().int().positive()}).strict();
const fullReceipt = z.object({projectId:z.string().min(1).max(500),sessionId:z.string().optional(),runId:z.uuid(),state:deviceTaskState,
  result:z.string().optional(),error:z.string().optional(),basis:z.number().int().positive().optional(),reports:z.array(report).optional()}).strict();
type FullReceipt = z.infer<typeof fullReceipt>;

const legacyResultChars=24_000,legacyErrorChars=2_000,legacyReportCount=8,legacyReportChars=8_000;
// JSON quoting can expand each UTF-16 code unit to six bytes. This is still
// well below the existing 48 MiB authenticated device-frame limit.
const pageChars=64*1024;
const snapshotHash=z.string().regex(/^[0-9a-f]{64}$/u);
const snapshot=z.object({hash:snapshotHash,length:z.number().int().min(1).max(bufferLimits.MAX_STRING_LENGTH)}).strict();
export const receiptPageRequest=z.object({hash:snapshotHash,offset:z.number().int().min(0).max(bufferLimits.MAX_STRING_LENGTH)}).strict();
export const deviceReceipt=fullReceipt.extend({
  result:z.string().max(legacyResultChars).optional(),error:z.string().max(legacyErrorChars).optional(),
  reports:z.array(report.extend({text:z.string().max(legacyReportChars)})).max(legacyReportCount).optional(),
  complete:z.literal(true).optional(),snapshot:snapshot.optional(),
}).strip();
export type DeviceReceiptPreview=z.infer<typeof deviceReceipt>;
const pageResponse=z.object({snapshot,offset:receiptPageRequest.shape.offset,data:z.string().min(1).max(pageChars)}).strict();
const hash=(data:string)=>createHash("sha256").update(data).digest("hex");

function receipt(row:MintBotTaskRun):FullReceipt {
  const reports=row.reports?.filter(r=>r.kind==="progress"||r.kind==="finding").map(r=>({
    id:r.id,text:r.text,kind:r.kind as "progress"|"finding",version:r.version,
  }));
  return {projectId:row.projectId!,sessionId:row.sessionId,runId:row.runId,state:row.state,
    result:row.result,error:row.error,basis:row.reports?.filter(r=>r.kind==="final").at(-1)?.version,reports};
}

export function deviceReceiptPreview(row:MintBotTaskRun):DeviceReceiptPreview {
  const item=receipt(row);
  if((item.result?.length??0)<=legacyResultChars&&(item.error?.length??0)<=legacyErrorChars &&
    (item.reports?.length??0)<=legacyReportCount&&!item.reports?.some(r=>r.text.length>legacyReportChars))
    return {...item,complete:true};
  const json=JSON.stringify(item);
  // Old hosts ignore snapshot and still get their expected bounded preview.
  return {...item,result:item.result?.slice(0,legacyResultChars),error:item.error?.slice(0,legacyErrorChars),
    reports:item.reports?.slice(-legacyReportCount).map(r=>({...r,text:r.text.slice(0,legacyReportChars)})),
    snapshot:{hash:hash(json),length:json.length}};
}

/** Read from the device's already persisted run. No new temp file or shared
 * cursor state; mutation/revocation during retrieval invalidates this page. */
export function deviceReceiptPage(row:MintBotTaskRun,input:z.infer<typeof receiptPageRequest>) {
  const json=JSON.stringify(receipt(row));
  if(input.hash!==hash(json)||input.offset>=json.length)throw new Error("设备执行回执已变化，请重新核对。");
  return {snapshot:{hash:input.hash,length:json.length},offset:input.offset,data:json.slice(input.offset,input.offset+pageChars)};
}

export function legacyReceiptCoverage(item:DeviceReceiptPreview) {
  if(item.complete||item.snapshot)return;
  const result=item.result?.length===legacyResultChars,error=item.error?.length===legacyErrorChars;
  const reports=item.reports?.length===legacyReportCount||item.reports?.some(r=>r.text.length===legacyReportChars);
  if(result||error||reports)return {result:!!result,error:!!error,reports:!!reports};
}

export async function fullDeviceReceipt(preview:DeviceReceiptPreview,read:(cursor:z.infer<typeof receiptPageRequest>)=>Promise<unknown>,signal?:AbortSignal) {
  const expected=preview.snapshot;
  if(!expected)return {...preview,legacyCoverage:legacyReceiptCoverage(preview)};
  const parts:string[]=[];
  for(let offset=0;offset<expected.length;){
    signal?.throwIfAborted();
    const page=pageResponse.parse(await read({hash:expected.hash,offset}));
    if(page.snapshot.hash!==expected.hash||page.snapshot.length!==expected.length||page.offset!==offset||
      page.data.length!==Math.min(pageChars,expected.length-offset))throw new Error("设备回执页不匹配。");
    parts.push(page.data);
    offset+=page.data.length;
  }
  signal?.throwIfAborted();
  const json=parts.join("");
  if(hash(json)!==expected.hash)throw new Error("设备回执内容不完整。");
  const full=fullReceipt.parse(JSON.parse(json));
  if(full.projectId!==preview.projectId||full.runId!==preview.runId||full.sessionId!==preview.sessionId||full.state!==preview.state||
    full.basis!==preview.basis)throw new Error("设备回执和原任务不匹配。");
  return {...full,legacyCoverage:undefined};
}
