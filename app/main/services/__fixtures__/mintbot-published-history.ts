import {readFileSync, writeFileSync} from "node:fs";
import { decodeMintBotLedger } from "../mintbot-ledger-format";

/** The pre-main-event format. Create a previously published history fixture without invoking a model. */
export function seedLegacyPublication(file:string, runId:string, text:string) {
  type Delivery = {key:string; version:number; kind:string; text:string; order:number; publishedAt?:number; publishedSeq?:number};
  const rows: {runId:string; state:string; result?:string; kind:string; scopedSynthesis?:boolean; deliveries?:Delivery[]}[] =
    decodeMintBotLedger(readFileSync(file, "utf8"));
  const row = rows.find(item => item.runId === runId)!;
  const all = rows.flatMap(item => item.deliveries ?? []);
  const sequence = Math.max(0,...all.map(item=>item.publishedSeq ?? 0)) + 1;
  row.state = "result"; row.result = text;
  if (row.kind === "parent") row.scopedSynthesis = true;
  row.deliveries = [{key:row.kind === "parent" ? "parent" : "terminal", kind:row.kind === "parent" ? "parent" : "final",
    version:1, order:Math.max(0,...all.map(item=>item.order))+1, text, publishedAt:Date.now(), publishedSeq:sequence}];
  writeFileSync(file,JSON.stringify(rows));
}
