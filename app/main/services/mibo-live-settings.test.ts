import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect,it,vi } from "vitest";
const osEncryption=vi.hoisted(()=>vi.fn(()=>{throw new Error("Voice must not access the OS keychain");}));
vi.mock("electron",()=>({safeStorage:{isEncryptionAvailable:osEncryption,encryptString:osEncryption,decryptString:osEncryption}}));
import { miBoLiveCredentials } from "./mibo-live-settings";

it("saves, reloads, and clears a host-scoped local voice key without accessing OS encryption",()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-voice-credential-"));
  try{
    const instanceId="test-host-a", key="sk-FIRST-FIXTURE";
    const suffix=createHash("sha256").update(instanceId).digest("hex")+".json";
    const oldFile=path.join(dir,"mibo-live-auth-"+suffix);
    const oldEnvelope=JSON.stringify({version:2,encrypted:"old-encrypted-fixture"});
    writeFileSync(oldFile,oldEnvelope,{mode:0o600});
    const store=miBoLiveCredentials(dir);
    expect(store.status(instanceId).configured).toBe(false);
    const saved=store.change(instanceId,{provider:"openai",action:"save",apiKey:key,instanceId});
    expect(saved).toMatchObject({configured:true,keyLength:key.length,voice:"default",scope:"local",instanceId});
    expect(JSON.stringify(saved)).not.toContain(key);
    expect(()=>store.change(instanceId,{provider:"openai",action:"save",apiKey:"sk-SECOND-FIXTURE",instanceId,addOnly:true})).toThrow("未覆盖");
    const file=path.join(dir,"mibo-live-local-"+suffix);
    expect(JSON.parse(readFileSync(file,"utf8")).openai.apiKey).toBe(key);
    if(process.platform!=="win32")expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.status("test-host-b").configured).toBe(false);
    const voice={provider:"openai",action:"voice",voice:"bossa",instanceId};
    expect(store.change(instanceId,voice)).toMatchObject({configured:true,voice:"bossa"});
    expect(()=>store.change("test-host-b",voice)).toThrow("切换");
    const reopened=miBoLiveCredentials(dir);
    expect(reopened.getConfig(instanceId)).toEqual({provider:"openai",apiKey:key,voice:"bossa"});
    expect(reopened.change(instanceId,{provider:"openai",action:"clear",instanceId}).configured).toBe(false);
    expect(readFileSync(file,"utf8")).not.toContain(key);
    expect(readFileSync(oldFile,"utf8")).toBe(oldEnvelope);
    expect(osEncryption).not.toHaveBeenCalled();

    const invalid='{"openai":{"apiKey":"not-for-logs"';
    writeFileSync(file,invalid);
    expect(()=>store.getConfig(instanceId)).toThrow("无法读取本机的 MiBo 语音配置");
    expect(()=>store.change(instanceId,{provider:"openai",action:"save",apiKey:key,instanceId})).toThrow("未改动现有配置");
    expect(readFileSync(file,"utf8")).toBe(invalid);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it("reads unversioned OpenAI settings and keeps model credentials independent",()=>{
  let raw:string|undefined=JSON.stringify({apiKey:"sk-LEGACY-FIXTURE",voice:"cool"});
  const store=miBoLiveCredentials("/fixture",()=>({withLock(fn){
    const update=fn(raw);
    if(update.next!==undefined)raw=update.next;
    return update.result;
  }}));
  const instanceId="host-a";
  const select=(provider:"openai"|"qwen")=>store.change(instanceId,{provider,action:"select",instanceId});
  expect(store.getConfig(instanceId)).toEqual({provider:"openai",voice:"default",apiKey:"sk-LEGACY-FIXTURE"});
  expect(select("qwen")).toMatchObject({configured:false,model:"qwen-audio-4.0-realtime-preview",voice:"yunshu"});
  const save={action:"save",provider:"qwen",instanceId,apiKey:"sk-QWEN-FIXTURE"} as const;
  expect(()=>store.change(instanceId,save)).toThrow();
  expect(()=>store.change(instanceId,{...save,workspaceId:"a.example.com"})).toThrow();
  expect(store.change(instanceId,{...save,workspaceId:"llm-workspace-1"})).toMatchObject({configured:true,workspaceId:"llm-workspace-1"});
  expect(()=>store.change(instanceId,{provider:"qwen",instanceId,action:"voice",voice:"marin"})).toThrow();
  expect(store.change(instanceId,{provider:"qwen",instanceId,action:"voice",voice:"wanfeng"}).voice).toBe("wanfeng");
  expect(store.getConfig(instanceId)).toEqual({provider:"qwen",apiKey:"sk-QWEN-FIXTURE",voice:"wanfeng",workspaceId:"llm-workspace-1"});
  expect(select("openai")).toMatchObject({configured:true,voice:"default",profiles:{qwen:{configured:true,voice:"wanfeng"}}});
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

it("shares the OpenAI key but remembers separate voices for 1.1 and 1.2",()=>{
  let raw:string|undefined=JSON.stringify({version:2,provider:"openai",openai:{apiKey:"sk-LEGACY-FIXTURE",voice:"bossa"},qwen:{}});
  const store=miBoLiveCredentials("/fixture",()=>({withLock(fn){
    const update=fn(raw);if(update.next!==undefined)raw=update.next;return update.result;
  }}));
  const instanceId="host-model";
  const select=(model:"gpt-live-1.1"|"gpt-live-1.2")=>store.change(instanceId,{provider:"openai",action:"select",model,instanceId});
  const voice={provider:"openai",action:"voice",voice:"bailin",instanceId};
  expect(store.status(instanceId)).toMatchObject({model:"gpt-live-1.1",voice:"bossa",configured:true});
  expect(store.change(instanceId,{...voice,voice:"tanyang"}).voice).toBe("tanyang");
  expect(select("gpt-live-1.2")).toMatchObject({model:"gpt-live-1.2",voice:"tanyang",configured:true});
  expect(store.change(instanceId,voice).voice).toBe("bailin");
  expect(store.getConfig(instanceId)).toMatchObject({model:"gpt-live-1.2",voice:"bailin",apiKey:"sk-LEGACY-FIXTURE"});
  expect(select("gpt-live-1.1")).toMatchObject({voice:"tanyang",configured:true});
  expect(select("gpt-live-1.2")).toMatchObject({voice:"bailin",configured:true});
  expect(()=>store.change(instanceId,{provider:"qwen",action:"select",model:"gpt-live-1.2",instanceId})).toThrow();
  expect(JSON.stringify(store.status(instanceId))).not.toContain("sk-");
});

it("persists only explicitly added custom voices and deletes them without affecting either provider key",()=>{
  let raw:string|undefined;
  const store=miBoLiveCredentials("/fixture",()=>({withLock(fn){const update=fn(raw);if(update.next!==undefined)raw=update.next;return update.result;}}));
  const instanceId="fixture-host", provider="openai" as const, id="voice_record_fixture";
  const save=(change:Record<string,unknown>)=>store.change(instanceId,{provider,instanceId,...change});
  expect(store.status(instanceId).customVoices).toEqual([]);
  save({action:"save",apiKey:"sk-FIXTURE-API"});
  expect(()=>save({action:"voice",voice:id})).toThrow("先添加");
  expect(()=>save({action:"add-custom-voice",name:"名字",id:"https://invalid"})).toThrow();
  expect(save({action:"add-custom-voice",name:" 测试音色 ",id})).toMatchObject({customVoices:[{id,name:"测试音色"}],voice:"default"});
  expect(()=>save({action:"add-custom-voice",name:"重复项",id})).toThrow("已添加");
  save({action:"voice",voice:id});
  save({action:"select",model:"gpt-live-1.2"});
  save({action:"voice",voice:id});
  expect(store.getConfig(instanceId).voice).toBe(id);
  expect(save({action:"remove-custom-voice",id})).toMatchObject({customVoices:[],voice:"default",configured:true});
  expect(save({action:"select",model:"gpt-live-1.1"}).voice).toBe("default");
  expect(()=>save({action:"voice",voice:id})).toThrow("先添加");
  expect(store.getConfig(instanceId).apiKey).toBe("sk-FIXTURE-API");
});
