import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";
import { miBoCustomVoiceIdPattern, miBoLiveModels, miBoLiveProviders, miBoLiveVoices, miBoOpenAiLiveModels, type MiBoOpenAiLiveModel, type MiBoLiveProvider, type MiBoLiveProviderSettings, type MiBoLiveSettings } from "../../shared/mibo-voice";
import { isMiBoLiveVoice } from "../../shared/mibo-live-voice-catalog";

const provider=z.enum(miBoLiveProviders);
const openAiModel=z.enum(miBoOpenAiLiveModels);
const instanceId=z.string().min(1).max(128);
// 业务空间标识会用作官方固定域名的子域名，不接收 URL 或任意域名。
const workspaceId=z.string().trim().min(1).max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
const key=z.string().trim().min(10).max(512).regex(/^sk-[A-Za-z0-9_-]+$/u);
const customId=z.string().trim().regex(miBoCustomVoiceIdPattern);
const customName=z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const customVoice=z.object({id:customId,name:customName}).strict();
const storedOpenAiVoice=z.string().max(128).refine(v=>isMiBoLiveVoice("openai",v)||miBoCustomVoiceIdPattern.test(v)||v==="gentle"||v==="cool");
class CustomVoiceIssue extends Error {}
export const miBoVoiceSettingsChange=z.discriminatedUnion("action",[
  z.object({provider,action:z.literal("save"),instanceId,apiKey:key,workspaceId:workspaceId.optional(),addOnly:z.literal(true).optional()}).strict(),
  z.object({provider,action:z.literal("clear"),instanceId}).strict(),
  z.object({provider,action:z.literal("select"),instanceId,model:openAiModel.optional()}).strict(),
  z.object({provider,action:z.literal("voice"),instanceId,voice:z.string().max(128)}).strict(),
  z.object({provider:z.literal("openai"),action:z.literal("add-custom-voice"),instanceId,id:customId,name:customName}).strict(),
  z.object({provider:z.literal("openai"),action:z.literal("remove-custom-voice"),instanceId,id:customId}).strict(),
]).superRefine((value,ctx)=>{
  if(value.action==="save"&&(value.provider==="qwen")!==!!value.workspaceId)
    ctx.addIssue({code:"custom",path:["workspaceId"],message:"Invalid workspace"});
  if(value.action==="select"&&value.provider!=="openai"&&value.model!==undefined)
    ctx.addIssue({code:"custom",path:["model"],message:"Invalid model for provider"});
  if(value.action==="voice"&&!isMiBoLiveVoice(value.provider,value.voice)&&
    !(value.provider==="openai"&&miBoCustomVoiceIdPattern.test(value.voice)))
    ctx.addIssue({code:"custom",path:["voice"],message:"Invalid voice"});
});
const legacySchema=z.object({apiKey:z.string().min(1).optional(),voice:z.enum(miBoLiveVoices).optional()}).strict();
const storedProfile=(kind:MiBoLiveProvider)=>z.object({
  apiKey:z.string().min(1).optional(),voice:z.string().max(80).refine(v=>isMiBoLiveVoice(kind,v)).optional(),
}).strict();
const openAiProfile=storedProfile("openai").extend({
  model:openAiModel.optional(),
  voice:storedOpenAiVoice.optional(),
  voice12:storedOpenAiVoice.optional(),
  customVoices:z.array(customVoice).optional(),
});
const qwenProfile=storedProfile("qwen").extend({workspaceId:workspaceId.optional()});
const storageSchema=z.object({version:z.literal(2),provider,openai:openAiProfile,qwen:qwenProfile}).strict();
type Config=z.infer<typeof storageSchema>;
function openAiVoice(profile:Config["openai"]) {
  const selected=profile.model==="gpt-live-1.2" ? profile.voice12??profile.voice : profile.voice;
  if(selected===undefined||isMiBoLiveVoice("openai",selected)||profile.customVoices?.some(item=>item.id===selected))return selected;
  // Old releases stored private preset aliases. Devices without a local import use the default.
  return "default";
}
export function resolveMiBoOpenAiOutputVoice(voice="default"):string|{id:string} {
  if(miBoCustomVoiceIdPattern.test(voice))return {id:voice};
  return voice!=="default"&&isMiBoLiveVoice("openai",voice)?voice:"marin";
}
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
  function getConfig(hostId:string):{provider:MiBoLiveProvider;apiKey?:string;voice?:string;workspaceId?:string;model?:MiBoOpenAiLiveModel}{
    const config=stored(hostId);
    if(config.provider==="qwen")return {provider:"qwen",...config.qwen};
    const {apiKey,model}=config.openai,voice=openAiVoice(config.openai);
    return {provider:"openai",...(apiKey!==undefined&&{apiKey}),...(voice!==undefined&&{voice}),...(model!==undefined&&{model})};
  }
  const toStatus=(config:Config,hostId?:string):MiBoLiveSettings=>{
    const profiles:Record<MiBoLiveProvider,MiBoLiveProviderSettings>={
      openai:{keyLength:config.openai.apiKey?.length ?? 0,configured:!!config.openai.apiKey,voice:openAiVoice(config.openai)??"default"},
      qwen:{keyLength:config.qwen.apiKey?.length ?? 0,configured:!!config.qwen.apiKey&&!!config.qwen.workspaceId,voice:config.qwen.voice??"yunshu",
        ...(config.qwen.workspaceId&&{workspaceId:config.qwen.workspaceId})},
    };
    const model=config.provider==="openai"?config.openai.model??miBoLiveModels.openai:miBoLiveModels.qwen;
    return {provider:config.provider,model,scope:hostId?"local":"unavailable",instanceId:hostId,profiles,...profiles[config.provider],
      ...(config.provider==="openai"&&{customVoices:config.openai.customVoices??[]})};
  };
  const status=(hostId?:string)=>toStatus(hostId?stored(hostId):read(),hostId);
  function change(hostId:string,raw:unknown):MiBoLiveSettings{
    const candidate=miBoVoiceSettingsChange.safeParse(raw);
    if(!candidate.success)throw new Error("请检查全双工模型、音色和凭据；阿里模型需填写北京业务空间 ID。");
    const change=candidate.data;
    if(change.instanceId!==hostId)throw new Error("MiBo 主机已切换，请重新打开语音设置。");
    try{
      return backend(hostId).withLock(existing=>{
        const next=read(existing); // 无法读取的旧配置不覆盖。
        const profile=next[change.provider];
        if(change.action==="select"){
          next.provider=change.provider;
          if(change.provider==="openai"&&change.model)next.openai.model=change.model;
        }
        else if(change.action==="save"){
          if (change.addOnly && profile.apiKey) throw new CustomVoiceIssue("此语音服务已配置密钥，未覆盖。");
          profile.apiKey=change.apiKey;
          if(change.workspaceId)next.qwen.workspaceId=change.workspaceId;
        }else if(change.action==="clear")delete profile.apiKey;
        else if(change.action==="add-custom-voice"){
          const list=next.openai.customVoices??[];
          if(list.some(voice=>voice.id===change.id))throw new CustomVoiceIssue("这个音色已添加。");
          next.openai.customVoices=[...list,{id:change.id,name:change.name}];
        }else if(change.action==="remove-custom-voice"){
          next.openai.customVoices=next.openai.customVoices?.filter(voice=>voice.id!==change.id);
          if(next.openai.voice===change.id)next.openai.voice="default";
          if(next.openai.voice12===change.id)next.openai.voice12="default";
        }else {
          if(change.provider==="openai"&&miBoCustomVoiceIdPattern.test(change.voice)&&
            !next.openai.customVoices?.some(voice=>voice.id===change.voice))
            throw new CustomVoiceIssue("请先添加这个自定义音色。");
          const model=change.provider==="openai"?next.openai.model:undefined;
          if(model==="gpt-live-1.2")next.openai.voice12=change.voice;
          else profile.voice=change.voice;
        }
        return {result:toStatus(next,hostId),next:JSON.stringify(next)};
      });
    }catch(error){
      if(error instanceof CustomVoiceIssue)throw error;
      throw new Error("无法保存 MiBo 语音配置，未改动现有配置");
    }
  }
  return {status,change,getConfig};
}
export type MiBoLiveCredentialStore=ReturnType<typeof miBoLiveCredentials>;
