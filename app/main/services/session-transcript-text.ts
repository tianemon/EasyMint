import { miboSteerType } from "./mibo-project-source";
import type { FileEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { maskSecrets } from "../utils/secret-mask";
import { getSessionManagerClass } from "./pi-sdk";
import { messageText } from "./mintbot-tasks";

export function redactTranscriptSecrets(text:string) {
  return maskSecrets(text)
    .replace(/("(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|session[_-]?token)"\s*:\s*")(?:(?:\\.)|[^"\\])*"/gi,'$1***"')
    .replace(/(\bBearer[ \t]+)[A-Za-z0-9._~+/=-]{8,}/gi,"$1***")
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g,"$1\n***\n$2");
}
export type RecordedToolEvidence = {toolName?:string; details?:unknown};
export function publicTranscriptEvidence({toolName,details}:RecordedToolEvidence):boolean {
  if(!details||typeof details!=="object")return false;
  const receipt=details as {presentation?:{kind?:string}; publicWebResult?:true};
  return toolName==="web_search"&&receipt.presentation?.kind==="web_search" ||
    toolName==="web_fetch"&&receipt.publicWebResult===true;
}
export type TranscriptEvidencePolicy=(message:RecordedToolEvidence)=>boolean;

export type TranscriptMessage = {role:"user"|"assistant"|"tool"|"notice"|"plan"; text:string; error?:boolean};
export type TranscriptTurn = {messages:TranscriptMessage[]};
export function sessionTranscriptText(label:string, turns:readonly TranscriptTurn[], from:number, total:number, offset:number, maxChars:number, scope?:string, expectedPageRef?:string) {
  const labels={user:"用户",assistant:"助手",tool:"工具结果",notice:"已保存结果",plan:"本次计划"};
  const body = turns.map((turn,i) => ["── 第 "+(from+i)+" 轮 ──",
    ...turn.messages.map(({role,text,error})=>(role==="tool"&&error?"工具错误":labels[role])+"：\n"+text),
  ].join("\n\n")).join("\n\n");
  const safe=redactTranscriptSecrets(body);
  const pageRef=createHash("sha256").update(JSON.stringify([scope,from,safe])).digest("base64url");
  if(expectedPageRef&&expectedPageRef!==pageRef)throw new Error("分页对应的会话正文已变化，请重新读取。");
  if (offset>safe.length) throw new Error("正文位置超出可读范围。");
  const title = "■ " + label + "\n" + (turns.length ? "【第 " + from + "-" + (from+turns.length-1) + " 轮 · 共 " + total + " 轮】" : "（没有可读轮次）");
  let end = offset + maxChars;
  if(end<safe.length && /[\uD800-\uDBFF]/u.test(safe[end-1]!))end--;
  return {plainText:title+(body?"\n\n"+safe.slice(offset,end):""), nextCharOffset:end<safe.length?end:null,pageRef};
}

/** The written message can be retained, but not a private worker report or aborted provider draft. */
export function visibleTranscriptAssistantText(content:unknown, stopReason?:string):string {
  if(stopReason==="error"||stopReason==="aborted")return "";
  if(stopReason==="toolUse"&&Array.isArray(content)&&content.some(block=>
    (block?.type==="toolCall"||block?.type==="tool_use")&&block.name==="report_to_parent"))return "";
  return messageText(content);
}

export function journalTranscriptTurns(entries:readonly SessionEntry[], evidence:boolean, firstUserText?:string, allow:TranscriptEvidencePolicy=publicTranscriptEvidence): TranscriptTurn[] {
  const turns:TranscriptTurn[]=[];
  let active:TranscriptTurn|undefined;
  const ensure=()=>{if(!active){active={messages:[]};turns.push(active);}return active;};
  const calls = new Set<string>();
  let firstUser=true;
  for(const entry of entries){
    if (entry.type === "custom_message" && entry.customType === miboSteerType) {
      ensure().messages.push({role:"user", text:messageText(entry.content)});
      continue;
    }
    if(entry.type!=="message")continue;
    const message=entry.message;
    if(message.role==="user"){
      active=undefined;calls.clear();
      if((message as {excludeFromContext?:boolean}).excludeFromContext)continue;
      const text=firstUser&&firstUserText!==undefined ? firstUserText : messageText(message.content);
      firstUser=false;
      if(text.trim())ensure().messages.push({role:"user",text});
    }else if(message.role==="assistant"){
      for(const block of message.content) if(block.type==="toolCall")calls.add(block.id);
      const text=visibleTranscriptAssistantText(message.content,message.stopReason);
      if(text.trim()) ensure().messages.push({role:"assistant",text});
    }else if(evidence&&message.role==="toolResult"&&calls.has(message.toolCallId)&&allow(message)){
      const text=messageText(message.content);
      if(text.trim()) ensure().messages.push({role:"tool",text,error:message.isError});
    }
  }
  return turns;
}

/** For paths already resolved by the owning task/generation registry. Never opens a user-selected path or mutates a journal. */
export async function readOwnedTranscriptJournal(file:string, signal?:AbortSignal){
  const handle=await open(file, constants.O_RDONLY|(constants.O_NOFOLLOW??0)).catch(()=>{throw new Error("该会话记录当前不可读。");});
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.nlink!==1||!stat.size) throw new Error("该会话记录当前不可读。");
    const stream=handle.createReadStream({autoClose:false,encoding:"utf8",end:stat.size-1});
    const reader=createInterface({input:stream,crlfDelay:Infinity});
    const entries:FileEntry[]=[];
    try{for await(const line of reader){signal?.throwIfAborted();if(line.trim())entries.push(JSON.parse(line) as FileEntry);}}
    finally{reader.close();stream.destroy();}
    if(entries[0]?.type!=="session")throw new Error("该会话记录当前不可读。");
    const SM=await getSessionManagerClass();
    return SM.inMemory(path.dirname(file),undefined,entries).getBranch();
  }catch{signal?.throwIfAborted();throw new Error("会话正在写入或记录不可读，请稍后重试。");}
  finally{await handle.close();}
}
