import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect,it,vi } from "vitest";
const encryption=vi.hoisted(()=>({available:true,fail:false}));
vi.mock("electron",()=>({safeStorage:{
  isEncryptionAvailable:()=>encryption.available,
  encryptString:(value:string)=>{if(encryption.fail)throw new Error("test");return Buffer.from(Array.from(value).reverse().join(""));},
  decryptString:(value:Buffer)=>Array.from(value.toString()).reverse().join(""),
  getSelectedStorageBackend:()=>"keychain",
}}));
import { miBoLiveCredentials } from "./mibo-live-settings";
it("stores scoped OpenAI credentials through OS encryption, masks IPC status and preserves the prior key on failed replacement",()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-voice-credential-"));
  try{
    const store=miBoLiveCredentials(dir),instanceId="test-host-a",previous="sk-FIRST-FIXTURE",replacement="sk-SECOND-FIXTURE";
    const save=(apiKey:string)=>({provider:"openai",action:"save",apiKey,instanceId});
    expect(store.status(instanceId).configured).toBe(false);
    expect(store.change(instanceId,save(previous))).toMatchObject({provider:"openai",scope:"local",configured:true,voice:"default",instanceId});
    expect(store.status("test-host-b").configured).toBe(false);
    expect(store.getConfig(instanceId).apiKey).toBe(previous);
    const stored=readdirSync(dir).find(f=>f.endsWith(".json"))!;
    expect(readFileSync(path.join(dir,stored),"utf8")).not.toContain(previous);
    expect(JSON.stringify(store.status(instanceId))).not.toContain(previous);
    const choose=(voice:string)=>({provider:"openai",action:"voice",voice,instanceId});
    expect(store.change(instanceId,choose("gentle"))).toMatchObject({configured:true,voice:"gentle"});
    expect(miBoLiveCredentials(dir).getConfig(instanceId)).toEqual({provider:"openai",apiKey:previous,voice:"gentle"});
    expect(store.status("test-host-b").voice).toBe("default");
    expect(()=>store.change("test-host-b",choose("cool"))).toThrow("切换");
    expect(()=>store.change(instanceId,choose("other"))).toThrow();
    encryption.fail=true;
    expect(()=>store.change(instanceId,save(replacement))).toThrow("未改动现有配置");
    expect(store.getConfig(instanceId).apiKey).toBe(previous);
    expect(()=>store.change("test-host-b",save(replacement))).toThrow("切换");
    encryption.fail=false;encryption.available=false;
    expect(()=>store.change(instanceId,save(replacement))).toThrow("未改动现有配置");
    expect(()=>store.status(instanceId)).toThrow("系统加密");
    encryption.available=true;
    expect(store.change(instanceId,{provider:"openai",action:"clear",instanceId}).configured).toBe(false);
    expect(store.getConfig(instanceId)).toEqual({provider:"openai",voice:"gentle"});
    expect(store.change(instanceId,save(replacement))).toMatchObject({configured:true,voice:"gentle"});
  }finally{encryption.available=true;encryption.fail=false;rmSync(dir,{recursive:true,force:true});}
});

it("migrates legacy encrypted OpenAI settings and keeps model credentials independent",()=>{
  let raw:string|undefined=JSON.stringify({apiKey:"sk-LEGACY-FIXTURE",voice:"cool"});
  const store=miBoLiveCredentials("/fixture",()=>({withLock(fn){
    const update=fn(raw);
    if(update.next!==undefined)raw=update.next;
    return update.result;
  }}));
  const instanceId="host-a";
  const select=(provider:"openai"|"qwen")=>store.change(instanceId,{provider,action:"select",instanceId});
  expect(store.getConfig(instanceId)).toEqual({provider:"openai",voice:"cool",apiKey:"sk-LEGACY-FIXTURE"});
  expect(select("qwen")).toMatchObject({configured:false,model:"qwen-audio-4.0-realtime-preview",voice:"yunshu"});
  const save={action:"save",provider:"qwen",instanceId,apiKey:"sk-QWEN-FIXTURE"} as const;
  expect(()=>store.change(instanceId,save)).toThrow();
  expect(()=>store.change(instanceId,{...save,workspaceId:"a.example.com"})).toThrow();
  expect(store.change(instanceId,{...save,workspaceId:"llm-workspace-1"})).toMatchObject({configured:true,workspaceId:"llm-workspace-1"});
  expect(()=>store.change(instanceId,{provider:"qwen",instanceId,action:"voice",voice:"marin"})).toThrow();
  expect(store.change(instanceId,{provider:"qwen",instanceId,action:"voice",voice:"wanfeng"}).voice).toBe("wanfeng");
  expect(store.getConfig(instanceId)).toEqual({provider:"qwen",apiKey:"sk-QWEN-FIXTURE",voice:"wanfeng",workspaceId:"llm-workspace-1"});
  expect(select("openai")).toMatchObject({configured:true,voice:"cool",profiles:{qwen:{configured:true,voice:"wanfeng"}}});
  expect(store.getConfig(instanceId).apiKey).toBe("sk-LEGACY-FIXTURE");
  expect(JSON.stringify(store.status(instanceId))).not.toMatch(/sk-/u);
});

it("accepts the official Qwen recommended zhixia without replacing the default",()=>{
 let raw:string|undefined;
 const store=miBoLiveCredentials("/fixture",()=>({withLock(fn){const update=fn(raw);if(update.next!==undefined)raw=update.next;return update.result;}}));
 const instanceId="qwen-fixture";
 expect(store.change(instanceId,{provider:"qwen",action:"select",instanceId}).voice).toBe("yunshu");
 expect(store.change(instanceId,{provider:"qwen",action:"voice",instanceId,voice:"zhixia"}).voice).toBe("zhixia");
 expect(store.getConfig(instanceId).voice).toBe("zhixia");
});
