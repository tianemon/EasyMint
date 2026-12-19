import { z } from "zod";
import type { MemoryService, MemorySessionContext } from "./memory/service";
import { getDefineToolFn } from "./pi-sdk";
import { memoryAllowance } from "./memory/context";

export type MintBotMemoryContext = Pick<MemorySessionContext,"sessionId"|"usage"> & { readOnly: boolean; signal?: AbortSignal };
export type BotMemorySnapshot = {content:string;revision:string};
export const botMemoryReadArgs=z.object({keyword:z.string().min(1).refine(s=>!!s.trim()).optional()}).strict();
export const botMemoryEditArgs=z.discriminatedUnion("mode",[
  z.object({mode:z.literal("replace"),revision:z.string().min(1),before:z.string().min(1),after:z.string()}).strict(),
  z.object({mode:z.literal("replace_all"),revision:z.string().min(1),content:z.string()}).strict(),
]);
export function readBotMemory(snapshot:BotMemorySnapshot,keyword?:string){
  if(keyword===undefined)return snapshot;
  const term=keyword.toLowerCase();
  const matches=snapshot.content.split(/\r?\n[ \t]*\r?\n/u).filter(text=>text.toLowerCase().includes(term));
  return {revision:snapshot.revision,matches};
}
export function uniqueBotMemoryRange(content:string,before:string){
  if(!before)throw new Error("请提供非空的待替换原文。");
  const at=content.indexOf(before);
  if(at<0||content.indexOf(before,at+1)>=0)throw new Error("待替换原文不存在或不唯一，请重新读取并扩大原文范围。");
  return {at,end:at+before.length};
}
export function editBotMemory(snapshot:BotMemorySnapshot,input:z.infer<typeof botMemoryEditArgs>){
  if(snapshot.revision!==input.revision)throw new Error("MiBo 记忆已更新，请重新读取。");
  if(input.mode==="replace_all")return input.content;
  const {at,end}=uniqueBotMemoryRange(snapshot.content,input.before);
  return snapshot.content.slice(0,at)+input.after+snapshot.content.slice(end);
}

export async function createMintBotMemoryTools(memory: MemoryService, context: () => MintBotMemoryContext,
    { readOnly = false, readEvidence }: { readOnly?: boolean; readEvidence?: (hasEvidence: boolean) => Record<string, unknown> } = {}) {
  const define = await getDefineToolFn();
  function current(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const ctx=context();
    ctx.signal?.throwIfAborted();
    if(!memory.canRead(ctx.sessionId))throw new Error("MiBo 专属记忆已停用。");
    return ctx;
  }
  function snapshot():BotMemorySnapshot{
    const {content,hash}=memory.readDocument("bot");
    return {content,revision:hash};
  }
  return [
    define({
      name:"memory",label:"读取 MiBo 专属记忆",
      description:"只读 BOT_MEMORY.md。不传 keyword 返回完整 Markdown 及 revision，传 keyword 返回含此字面的原文列表及 revision，不是摘要。空间不足明确报错；聊天原话用 read_bot_history。",
      parameters:{type:"object",additionalProperties:false,properties:{keyword:{type:"string",description:"查找所需原文的非空字面关键词。"}}},
      async execute(_id,raw,signal){
        const ctx=current(signal),input=botMemoryReadArgs.parse(raw);
        const result=readBotMemory(snapshot(),input.keyword),text=JSON.stringify(result);
        if(!ctx.usage||ctx.usage.tokens===null||Buffer.byteLength(text)>memoryAllowance(ctx.usage,ctx.usage.contextWindow)*2)
          throw new Error("上下文空间不足，无法完整返回 MiBo 记忆；可指定 keyword 缩小查找范围。");
        return {content:[{type:"text" as const,text}],details:readEvidence?.("matches" in result?!!result.matches.length:!!result.content)};
      },
    }),
    define({
      name:"write_memory",label:"编辑 MiBo 专属记忆",
      description:"只编辑 BOT_MEMORY.md。用户明确要求记住、更正或忘记时，当轮读取原文和 revision 后直接编辑，不用候选。replace 精确替换唯一连续原文 before（短词、整句或多段）；after 空串删除，也可把原文和新内容合为 after 来增加。replace_all 只在明确选择全文替换时传完整 content；不因缺少参数自动覆盖。",
      parameters:{type:"object",additionalProperties:false,properties:{
        mode:{type:"string",enum:["replace","replace_all"]},revision:{type:"string"},before:{type:"string"},after:{type:"string"},content:{type:"string"},
      },required:["mode","revision"]},
      async execute(_id,raw,signal){
        const ctx=current(signal),input=botMemoryEditArgs.parse(raw);
        if(readOnly||ctx.readOnly||!memory.canRecord(ctx.sessionId))throw new Error("当前会话不允许写入 MiBo 记忆。");
        const doc=snapshot(),next=editBotMemory(doc,input),changed=doc.content!==next;
        const forget=input.mode==="replace"?input.after==="":!input.content.trim();
        const saved=changed?memory.saveDocument(next,input.revision,"bot",forget?"revoke":undefined):undefined;
        return {content:[{type:"text" as const,text:JSON.stringify({changed,revision:saved?.hash??doc.revision})}],details:readEvidence?.(true)};
      },
    }),
  ];
}
