import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Excel from "exceljs";
import JSZip from "jszip";
import { afterEach, expect, it, vi } from "vitest";
import { officeWorkbookTool, restoreOfficeFiles } from "./mibo-office";
import { MiBoFileStore } from "./mibo-file-store";
import { MintBotInputs } from "./mintbot-inputs";
import { attachmentHistory, attachmentPrompt, decodeMiBoUploads, uploadedAttachment } from "./mintbot-attachments";

const roots:string[]=[];
afterEach(()=>{vi.restoreAllMocks();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

async function setup(content?:Buffer) {
  const dir = mkdtempSync(path.join(tmpdir(),"em-mibo-office-"));
  roots.push(dir);
  const book = new Excel.Workbook();
  book.addWorksheet("明细").addRows([["单号","状态"],["001","完成"],["002","待处理"],["003","完成"]]);
  const bytes = content ?? Buffer.from(await book.xlsx.writeBuffer());
  const file = uploadedAttachment({name:"待处理.xlsx",data:Uint8Array.from(bytes).buffer,type:""});
  const owner=randomUUID(), generation=randomUUID(), clientId=randomUUID();
  const inputs = new MintBotInputs(dir,generation);
  inputs.accept({id:owner,files:[file],text:"各个状态有多少条？",clientId});
  const claimed=inputs.claimNext()!;
  const store=new MiBoFileStore(path.join(dir,"delivered-files"));
  const cancel = new AbortController();
  const scope={owner,inputs,store,files:claimed.files,signal:cancel.signal,guard:vi.fn(),notify:vi.fn()};
  const tool=officeWorkbookTool(scope);
  const run=async (args:Record<string,unknown>)=>{
    const reply=await tool.execute(randomUUID(),args,undefined,undefined,{} as never);
    return JSON.parse((reply.content[0] as {text:string}).text);
  };
  const job={action:"export",workbookId:file.id,name:"统计.xlsx",aggregate:{op:"count",by:[2],label:"数量"}};
  return {run,job,file,scope,dir,cancel,clientId};
}

it("checks the installed worker, keeps workbooks out of prompts and limits input authority",async()=>{
  const {run,job,file,scope,dir}=await setup();
  expect(await run({action:"capabilities"})).toMatchObject({available:true,engine:"exceljs",limits:{rows:10000,cells:50000}});
  const model=attachmentPrompt("看这个",scope.files);
  expect(model.text).not.toContain(file.workbook);
  expect(attachmentHistory(model.text,0).attachedFileNames).toEqual(["待处理.xlsx"]);
  await expect(run({...job, name:"../file.xlsx"})).rejects.toThrow();
  await expect(run({...job, path:"/etc"})).rejects.toThrow();
  const result=await run(job);
  expect(result).toMatchObject({rows:3,columns:2,stored:true});
  expect((await run({action:"read",workbookId:result.id})).rows).toEqual([["状态","数量"],["完成",2],["待处理",1]]);
  scope.inputs.finish(scope.owner,"done");
  const newTurn = randomUUID();
  scope.inputs.accept({id:newTurn,text:"查看这个",files:[],clientId:randomUUID()});
  scope.inputs.claimNext();
  const other=officeWorkbookTool({...scope,owner:newTurn,files:[]});
  expect(other.parameters).toEqual(officeWorkbookTool(scope).parameters);
  await expect(other.execute("other",{action:"read",workbookId:result.id},undefined,undefined,{} as never)).rejects.toThrow("本次上传");
  expect(new MintBotInputs(dir,randomUUID()).privateChatDigest(result.id)).toBeUndefined();
});

it("restores a verified file after a crash before publication and retries without re-running the workbook",async()=>{
  const {run,job,scope,dir}=await setup();
  vi.spyOn(scope.inputs,"registerFile").mockImplementationOnce(()=>{throw new Error("simulated crash");});
  await expect(run(job)).rejects.toThrow("simulated crash");
  const resumed={...scope,inputs:new MintBotInputs(dir,scope.inputs.generation),store:new MiBoFileStore(path.join(dir,"delivered-files")),files:[]};
  expect(resumed.inputs.deliveredFiles(scope.owner,1)).toHaveLength(0);
  const [intent]=resumed.inputs.officeFiles(scope.owner);
  restoreOfficeFiles(resumed);restoreOfficeFiles(resumed);
  expect(resumed.inputs.deliveredFiles(scope.owner,1)).toHaveLength(1);
  expect(resumed.inputs.privateChatDigest(intent.id)).toBe(intent.sha256);
  const reply=await officeWorkbookTool(resumed).execute("retry",job,undefined,undefined,{} as never);
  expect(JSON.parse((reply.content[0] as {text:string}).text)).toMatchObject({id:intent.id,reused:true});
  const file=resumed.store.get(intent.id)!;
  writeFileSync(file.path,Buffer.alloc(file.size));
  expect(()=>restoreOfficeFiles(resumed)).toThrow("校验和");
});

it("cancels a running job and releases the worker slot without publishing",async()=>{
  const {run,job,scope,cancel}=await setup();
  const pending=run(job);
  cancel.abort();
  await expect(pending).rejects.toMatchObject({name:"AbortError"});
  expect(scope.inputs.officeFiles(scope.owner)).toHaveLength(0);
  const next=await setup();
  expect(await next.run({action:"capabilities"})).toMatchObject({available:true});
});

it("rejects malformed, oversized and over-inflated inputs and refuses work with insufficient memory",async()=>{
  expect(()=>uploadedAttachment({name:"bad.xlsx",data:new ArrayBuffer(4),type:""})).toThrow("XLSX");
  expect(()=>decodeMiBoUploads([{name:"large.xlsx",type:"",data:"A".repeat(6000000)}])).toThrow("4 MB");
  const zip=new JSZip();
  zip.file("xl/worksheets/sheet1.xml"," ".repeat(12*1024**2 + 1));
  const {run,job,scope}=await setup(await zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"}));
  await expect(run(job)).rejects.toThrow("解压后超出");
  expect(scope.inputs.officeFiles(scope.owner)).toHaveLength(0);
  vi.spyOn(process,"availableMemory").mockReturnValue(32*1024**2);
  expect(await run({action:"capabilities"})).toMatchObject({available:false});
  await expect(run(job)).rejects.toThrow("内存不足");
});

it("accounts for repeated shared strings before materializing the transformed output",async()=>{
  const book=new Excel.Workbook(), sheet=book.addWorksheet("数据");
  sheet.addRow(["题目","状态"]);
  const repeated="a".repeat(30000);
  for(let i=0;i<150;i++) sheet.addRow([repeated,"已完成"]);
  const {run,job,scope}=await setup(Buffer.from(await book.xlsx.writeBuffer()));
  await expect(run(job)).rejects.toThrow("文本量超出");
  expect(scope.inputs.deliveredFiles(scope.owner,1)).toHaveLength(0);
});
