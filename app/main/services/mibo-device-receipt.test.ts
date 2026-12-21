import { randomUUID } from "node:crypto";
import { it,expect,vi } from "vitest";
import type { MintBotTaskRun } from "../../shared/mintbot";
import {deviceReceipt,deviceReceiptPage,deviceReceiptPreview,fullDeviceReceipt,legacyReceiptCoverage} from "./mibo-device-receipt";

const id=randomUUID();
const row:MintBotTaskRun={id,runId:id,kind:"session",projectId:"owned",sessionId:"session",trackedSession:true,revision:1,
  state:"result",title:"Example",instruction:"Read without using a model",result:"α😺".repeat(30_000)+"tail",error:"context".repeat(500),
  reports:Array.from({length:13},(_,i)=>({id:String(i),kind:"finding",version:1,text:"原始报告".repeat(3000)+i}))};

it("keeps real JSON frames bounded while recovering all original results, errors and ordered reports",async()=>{
  const preview=deviceReceipt.parse(deviceReceiptPreview(row));
  expect(preview).toMatchObject({result:row.result!.slice(0,24000),snapshot:{length:expect.any(Number)}});
  const read=vi.fn(async cursor=>deviceReceiptPage(row,cursor));
  const whole=await fullDeviceReceipt(preview,read);
  expect(read.mock.calls.length).toBeGreaterThan(2);
  expect(whole.result).toBe(row.result);
  expect(whole.error).toBe(row.error);
  expect(whole.reports?.map(r=>r.text)).toEqual(row.reports!.map(r=>r.text));
  expect(whole.legacyCoverage).toBeUndefined();
});

it("accepts old peers without calling a newer action and discloses exact legacy ceilings",async()=>{
  const modern=deviceReceiptPreview(row);
  const {snapshot:_,...legacy}=modern;
  const read=vi.fn();
  await expect(fullDeviceReceipt(legacy,read)).resolves.toMatchObject({legacyCoverage:{result:true,error:true,reports:true}});
  expect(read).not.toHaveBeenCalled();
  const exact=deviceReceiptPreview({...row,result:"a".repeat(24_000),error:undefined,reports:[]});
  expect(exact.snapshot).toBeUndefined();
  expect(legacyReceiptCoverage(exact)).toBeUndefined();
});

it("never returns a prefix if the captured run changes or a page fails integrity or authorization",async()=>{
  const preview=deviceReceiptPreview(row);
  await expect(fullDeviceReceipt(preview,async cursor=>deviceReceiptPage({...row,result:row.result+"changed"},cursor))).rejects.toThrow("已变化");
  await expect(fullDeviceReceipt(preview,async cursor=>{
    const page=deviceReceiptPage(row,cursor);
    return {...page,data:"x"+page.data.slice(1)};
  })).rejects.toThrow("不完整");
  const controller=new AbortController(), read=vi.fn(async cursor=>{
    controller.abort();
    return deviceReceiptPage(row,cursor);
  });
  await expect(fullDeviceReceipt(preview,read,controller.signal)).rejects.toHaveProperty("name","AbortError");
  expect(read).toHaveBeenCalledOnce();
});
