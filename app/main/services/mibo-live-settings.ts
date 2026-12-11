import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";
import { miBoLiveModels, miBoLiveProviders, miBoLiveVoices, type MiBoLiveProvider, type MiBoLiveProviderSettings, type MiBoLiveSettings } from "../../shared/mibo-voice";
import { isMiBoLiveVoice, liveVoiceCatalog } from "../../shared/mibo-live-voice-catalog";

export const miBoVoiceModel=miBoLiveModels.openai;
const provider=z.enum(miBoLiveProviders);
const instanceId=z.string().min(1).max(128);
// 工作空间标识会用作官方固定域名的子域名，不接收 URL 或任意域名。
const workspaceId=z.string().trim().min(1).max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
const key=z.string().trim().min(10).max(512).regex(/^sk-[A-Za-z0-9_-]+$/u);
export const miBoVoiceSettingsChange=z.discriminatedUnion("action",[
  z.object({provider,action:z.literal("save"),instanceId,apiKey:key,workspaceId:workspaceId.optional()}).strict(),
  z.object({provider,action:z.literal("clear"),instanceId}).strict(),
  z.object({provider,action:z.literal("select"),instanceId}).strict(),
  z.object({provider,action:z.literal("voice"),instanceId,voice:z.string().max(80)}).strict(),
]).superRefine((value,ctx)=>{
  if(value.action==="save"&&(value.provider==="qwen")!==!!value.workspaceId)
    ctx.addIssue({code:"custom",path:["workspaceId"],message:"Invalid workspace"});
  if(value.action==="voice"&&!isMiBoLiveVoice(value.provider,value.voice))
    ctx.addIssue({code:"custom",path:["voice"],message:"Invalid voice"});
});
const legacySchema=z.object({apiKey:z.string().min(1).optional(),voice:z.enum(miBoLiveVoices).optional()}).strict();
const storedProfile=(kind:MiBoLiveProvider)=>z.object({
  apiKey:z.string().min(1).optional(),voice:z.string().max(80).refine(v=>isMiBoLiveVoice(kind,v)).optional(),
  workspaceId:workspaceId.optional(),
}).strict().refine(value=>kind==="qwen"||value.workspaceId===undefined);
const storageSchema=z.object({version:z.literal(2),provider,openai:storedProfile("openai"),qwen:storedProfile("qwen")}).strict();
type Config=z.infer<typeof storageSchema>;
export const miBoLiveOutputVoices: Record<string, string | { id: string }> = {
  ...Object.fromEntries(liveVoiceCatalog.openai.map(voice=>[voice.id,voice.id])),
  default: "marin",
  gentle: { id: "voice_6b18f139cfc88191bcbd209337103cce" },
  cool: { id: "voice_6b18fadfbc948191aab614abfcb42add" },
};
type Backend={
  withLock<T>(fn:(current:string|undefined)=>{result:T;next?:string}):T;
};
function localBackend(file:string):Backend{
  return {withLock(fn){
    const release=lockConfigDirectory(file+".lockdir");
    try{
      const update=fn(readText(file)??undefined);
      if(update.next!==undefined)atomicWrite(file,update.next);
      return update.result;
    }finally{release();}
  }};
}
export function miBoLiveCredentials(root:string,createBackend:(file:string)=>Backend=localBackend){
  // Use a separate local file; opening or replacing a key never decrypts the old Keychain-backed file.
  const backend=(hostId:string)=>createBackend(path.join(root,"mibo-live-local-"+createHash("sha256").update(hostId).digest("hex")+".json"));
  const read=(raw?:string):Config=>{
    if(raw===undefined)return {version:2,provider:"openai",openai:{},qwen:{}};
    const value:unknown=JSON.parse(raw);
    const versioned=storageSchema.safeParse(value);
    if(versioned.success)return versioned.data;
    return {version:2,provider:"openai",openai:legacySchema.parse(value),qwen:{}};
  };
  function stored(hostId:string){
    try{return backend(hostId).withLock(raw=>({result:read(raw)}));}
    catch{throw new Error("无法读取本机的 MiBo 语音配置");}
  }
  function getConfig(hostId:string):{provider:MiBoLiveProvider;apiKey?:string;voice?:string;workspaceId?:string}{
    const config=stored(hostId);
    return {provider:config.provider,...config[config.provider]};
  }
  const toStatus=(config:Config,hostId?:string):MiBoLiveSettings=>{
    const toProfile=(kind:MiBoLiveProvider):MiBoLiveProviderSettings=>{
      const {apiKey,voice,workspaceId}=config[kind];
      return {configured:!!apiKey&&(kind==="openai"||!!workspaceId),voice:voice??(kind==="qwen"?"yunshu":"default"),
        ...(workspaceId?{workspaceId}:{})};
    };
    const profiles={openai:toProfile("openai"),qwen:toProfile("qwen")};
    return {provider:config.provider,model:miBoLiveModels[config.provider],scope:hostId?"local":"unavailable",instanceId:hostId,profiles,...profiles[config.provider]};
  };
  const status=(hostId?:string)=>toStatus(hostId?stored(hostId):read(),hostId);
  function change(hostId:string,raw:unknown):MiBoLiveSettings{
    const candidate=miBoVoiceSettingsChange.safeParse(raw);
    if(!candidate.success)throw new Error("请检查全双工模型、音色和凭据；阿里模型需填写北京工作空间 ID。");
    const change=candidate.data;
    if(change.instanceId!==hostId)throw new Error("MiBo 主机已切换，请重新打开语音设置。");
    try{
      return backend(hostId).withLock(existing=>{
        const next=read(existing); // 无法读取的旧配置不覆盖。
        const profile=next[change.provider];
        if(change.action==="select")next.provider=change.provider;
        else if(change.action==="save"){
          profile.apiKey=change.apiKey;
          if(change.workspaceId)profile.workspaceId=change.workspaceId;
        }else if(change.action==="clear")delete profile.apiKey;
        else profile.voice=change.voice;
        return {result:toStatus(next,hostId),next:JSON.stringify(next)};
      });
    }catch{throw new Error("无法保存 MiBo 语音密钥，未改动现有配置");}
  }
  return {status,change,getConfig};
}
export type MiBoLiveCredentialStore=ReturnType<typeof miBoLiveCredentials>;
