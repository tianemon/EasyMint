import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryDatabase } from "./database";
import { MemoryService, type MemorySessionContext } from "./service";
import type { MemoryPort } from "./client";
import { readConclusionEntries } from "./source-reader";
import type { MemoryConclusion, MemorySource } from "../../../shared/memory";
import type { Store } from "../store";

vi.mock("electron",()=>({app:{isPackaged:false}}));
vi.mock("../session-cache",()=>({readCache:()=>null}));

let directory:string, dbFile:string, db:MemoryDatabase;
beforeEach(()=>{
  directory=fs.mkdtempSync(path.join(os.tmpdir(),"em-bot-memory-fixture-"));
  vi.stubEnv("EASYMINT_HOME",directory);
  dbFile=path.join(directory,"memory","index.sqlite");db=new MemoryDatabase(dbFile);
});
afterEach(()=>{db.close();vi.unstubAllEnvs();fs.rmSync(directory,{recursive:true,force:true});});

function source(id:string):MemorySource {
  return {ref:`assistant:fixture:${id}`,anchorRef:`user:fixture:${id}`,type:"session",role:"user",mintBot:true,sessionId:"fixture",entryId:id};
}
function job(id:string,origin=source(id)): MemoryConclusion {
  return {ref:`assistant:fixture:${id}`,sessionId:"fixture",sessionFile:path.join(directory,"mintbot","conversation.jsonl"),entryId:id,
    anchorRef:origin.anchorRef,projectPath:"/fixture",hash:id,timestamp:Date.now(),mintBot:true};
}
const english={kind:"preference" as const,text:"以后默认使用英文"};
const chinese={kind:"preference" as const,text:"以后默认使用中文"};

function serviceFixture(background=false){
  const store={getDataDir:()=>directory,getProjects:()=>[],getSettings:()=>({memory:{enabled:true,background,enabledAt:1}})} as unknown as Store;
  const getBackend=vi.fn(async()=>{throw new Error("a memory command must not invoke a model");});
  const port={call:async(method:keyof MemoryDatabase|"readSource",...args:unknown[])=>{
    if(method==="readSource")return readConclusionEntries(...args as Parameters<typeof readConclusionEntries>);
    const operation=db[method] as (...values:unknown[])=>unknown;
    return operation.apply(db,args);
  }} as MemoryPort;
  return {memory:new MemoryService(store,{getBackend,busy:()=>false,port}),getBackend};
}

it("retires all previous sources atomically, then survives restart without recalling or replaying them",()=>{
  const first=source("old"), second=source("new"), revoke=source("revoke");
  const original=db.save(chinese,{source:first,confirmed:true}).item;
  const corrected=db.update(original.key,undefined,original.revision,{...english,sources:[second]});
  const pending=job("running-replay",first);
  db.enqueue(pending);
  const claimed=db.claim()!;
  expect(claimed.ref).toBe(pending.ref);
  const archived=db.revokeGlobal(original.key,corrected.revision,revoke);
  expect(archived).toMatchObject({key:original.key,revision:corrected.revision+1,lifecycle:"archived",revokedAt:expect.any(Number)});
  expect(db.revokeGlobal(original.key,corrected.revision,revoke).revision).toBe(archived.revision);
  expect(db.finishJob(claimed,[{input:chinese,context:{source:{...first,ref:claimed.ref},confirmed:true}}],0,"2026-12-01")).toBe(false);
  expect(db.enqueue(job("later-replay",first))).toBeUndefined();
  expect(db.enqueue(job("later-correction-replay",second))).toBeUndefined();
  db.close();db=new MemoryDatabase(dbFile);
  expect(db.query({scope:"global"}).items).toEqual([]);
  expect(db.query({scope:"global",history:true}).items).toMatchObject([{key:original.key,lifecycle:"archived",revokedAt:archived.revokedAt}]);
  expect(db.getRevision(original.key,original.revision)?.text).toBe(chinese.text);
  expect(db.getRevision(original.key,corrected.revision)?.text).toBe(english.text);
  expect(()=>db.save(english,{source:second,confirmed:true})).toThrow("旧来源");
  expect(()=>db.save(english,{source:source("assistant-replay"),confirmed:true})).toThrow("已撤销");
  const adopted=db.save(english,{source:{...source("explicit-new-adoption"),mintBot:false},confirmed:true,allowRevokedReuse:true}).item;
  expect(adopted).toMatchObject({key:original.key,lifecycle:"active",text:english.text});
  expect(adopted.revokedAt).toBeUndefined();
});

it("keeps manual document content and rejects a stale explicit write or revoke",()=>{
  const original=db.save(chinese,{source:source("original"),confirmed:true}).item;
  const snapshot=db.scopeDocument();
  db.editDocument(snapshot.content.replace(chinese.text,"手工改为日语"),snapshot.hash);
  expect(()=>db.revokeGlobal(original.key,original.revision,source("wrong-revision"))).toThrow("已变更");
  expect(db.getRevision(original.key,original.revision)?.text).toBe(chinese.text);
  const edited=db.get(original.key)!;
  const external=fs.readFileSync(db.documentFile!,"utf8").replace("手工改为日语","人工文件内容");
  fs.writeFileSync(db.documentFile!,external);
  expect(()=>db.update(edited.key,undefined,edited.revision,{...english,sources:[source("stale-update")]})).toThrow("手工修改");
  expect(()=>db.revokeGlobal(edited.key,edited.revision,source("stale-revoke"))).toThrow("手工修改");
  db.compact();
  expect(fs.readFileSync(db.documentFile!,"utf8")).toBe(external);
  expect(db.get(edited.key)?.revision).toBe(edited.revision);
});

it("keeps a conflicting automatic suggestion as a candidate and does not overwrite the confirmed text",()=>{
  const existing=db.save(chinese,{source:source("confirmed"),confirmed:true}).item;
  const newEvidence=job("new-suggestion");
  db.enqueue(newEvidence);const pending=db.claim()!;
  db.finishBatch([{job:pending}],[{input:english,context:{source:source("new-suggestion"),confirmed:true},target:{key:existing.key,revision:existing.revision}}],0,"2026-12-01");
  expect(db.query({scope:"global"}).items).toMatchObject([{key:existing.key,text:chinese.text,revision:existing.revision}]);
  expect(db.query({scope:"global",confidence:"unconfirmed"}).items).toMatchObject([{text:english.text,confidence:"unconfirmed"}]);
});

it("keeps an active confirmed preference when its original Bot chat generation has been cleared",async()=>{
  const base=path.join(directory,"mintbot"),generation=randomUUID();
  fs.mkdirSync(path.join(base,"conversations",generation),{recursive:true});
  fs.writeFileSync(path.join(base,"conversation.jsonl"),[
    {type:"session",id:"fixture",version:3},
    {type:"message",id:"cleared-chat",parentId:null,timestamp:new Date().toISOString(),message:{role:"user",content:"我曾要求记住中文偏好",timestamp:Date.now()}},
  ].map(item=>JSON.stringify(item)).join("\n")+"\n");
  const original=db.save(chinese,{source:source("cleared-chat"),confirmed:true}).item;
  const {memory,getBackend}=serviceFixture(true);
  const ctx={mintBot:true,sessionId:"new-chat",projectPath:path.join(base,"conversations",generation),entries:[],projection:[]} as MemorySessionContext;
  try {
    await memory.initialize();
    await expect(memory.evidence(ctx,original,0,true)).resolves.toBe("我曾要求记住中文偏好");
    fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({enabled:true,generation}));
    await expect(memory.evidence(ctx,original,0,true)).rejects.toThrow("原对话已清空或原文已不可用");
    await expect(memory.query(ctx,{scope:"global"})).resolves.toMatchObject({items:[{key:original.key,text:chinese.text,lifecycle:"active"}]});
    db.enqueue(job("old-generation-job"));
    await memory.pump(true);
    expect(db.status().pending).toBe(0);
    expect(getBackend).not.toHaveBeenCalled();
  } finally {await memory.close();}
});

it("checks the current user and actual tool-call identity before the host commits revocation",async()=>{
  const {memory,getBackend}=serviceFixture();
  const original=db.save(chinese,{source:source("initial"),confirmed:true}).item;
  const quote="请忘掉这条偏好",date=new Date().toISOString(),now=Date.now();
  const entries=[
    {type:"message",id:"user-one",parentId:null,timestamp:date,message:{role:"user",timestamp:now,content:quote}},
    {type:"message",id:"assistant-one",parentId:"user-one",timestamp:date,message:{role:"assistant",timestamp:now,stopReason:"toolUse",content:[
      {type:"toolCall",id:"revoke-call",name:"memory",arguments:{action:"revoke",key:original.key,revision:original.revision,quote}}]}},
  ];
  const ctx={sessionId:"fixture-bot",projectPath:path.join(directory,"mintbot"),mintBot:true,entries,projection:entries} satisfies MemorySessionContext;
  try {
    await expect(memory.revokeGlobalFromBot(ctx,original.key,original.revision,quote,{toolCallId:"not-real"})).rejects.toThrow("真实工具调用");
    await expect(memory.revokeGlobalFromBot({...ctx,readOnly:true},original.key,original.revision,quote,{toolCallId:"revoke-call"})).rejects.toThrow("不允许");
    const revoked=await memory.revokeGlobalFromBot(ctx,original.key,original.revision,quote,{toolCallId:"revoke-call"});
    expect(revoked).toMatchObject({lifecycle:"archived",revision:original.revision+1});
    expect(revoked.sources.at(-1)).toMatchObject({mintBot:true,sessionId:"fixture-bot",evidenceEntryId:"user-one"});
    expect(getBackend).not.toHaveBeenCalled();
  } finally {await memory.close();}
});
