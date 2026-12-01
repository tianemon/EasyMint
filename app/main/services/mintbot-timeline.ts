import {existsSync} from "node:fs";
import {z} from "zod";
import type { MintBotMessage } from "../../shared/mintbot";
import type { MintBotHandoff } from "./mintbot-handoff";
import type { MintBotInputs } from "./mintbot-inputs";
import { getDefineToolFn, getSessionManagerClass } from "./pi-sdk";
import {messageText} from "./mintbot-tasks";
import {attachmentHistory} from "./mintbot-attachments";

type Line = MintBotMessage & {ref:string;timestamp:number;replyTo?:string};

export function acceptanceMessage(details: unknown): { requestId: string; text: string } | undefined {
  if (typeof details !== "object" || !details || !("requestId" in details) || !("text" in details)) return;
  if (typeof details.requestId === "string" && typeof details.text === "string") return { requestId: details.requestId, text: details.text };
}

export class MintBotTimeline {
  constructor(private sessionFile:string, private directory:string, private generation:string, private inputs:MintBotInputs, private ledger:MintBotHandoff) {}

  sequence() { return this.ledger.notices().at(-1)?.sequence ?? 0; }
  legacyCutoff(at:number) {
    return this.ledger.notices().filter(n => n.timestamp < at).at(-1)?.sequence ?? 0;
  }

  async page(historyLimit?:number, cutoff=Infinity, throughInput?:string) {
    const notices = this.ledger.notices().filter(n => n.sequence<=cutoff);
    const recentInputs = this.inputs.history(historyLimit === undefined ? -1 : historyLimit + 1, throughInput);
    const messages: (Line & { fileRefs?: {owner:string;version:number}[] })[] = recentInputs.map(line => ({...line,ref:"input/"+line.requestId}));
    const inputReplies = new Set<string>();
    const coveredFiles = this.ledger.coveredFileRefs();
    if (existsSync(this.sessionFile)) {
      const SessionManager = await getSessionManagerClass();
      let inputMarker = false;
      let requestId: string | undefined;
      const branch = SessionManager.open(this.sessionFile, this.directory).getBranch();
      for (const entry of branch) {
        if (entry.type !== "custom" || entry.customType !== "mintbot-file-refs") continue;
        const data = z.object({requestId:z.string(),refs:z.array(z.object({owner:z.uuid(),version:z.number().int().positive()}))}).safeParse(entry.data);
        if (data.success) coveredFiles.set(data.data.requestId,[...(coveredFiles.get(data.data.requestId) ?? []),...data.data.refs]);
      }
      for (const entry of branch) {
        if (entry.type === "custom" && entry.customType === "mintbot-input") {
          requestId = typeof entry.data === "string" ? entry.data : undefined;
          inputMarker = recentInputs.length > 0;
          continue;
        }
        if (entry.type === "custom_message" && entry.customType === "mintbot-ack") {
          const ack = acceptanceMessage(entry.details);
          if (ack) messages.push({ role: "assistant", ref:"ack/"+ack.requestId,replyTo:ack.requestId,text: ack.text, timestamp: Date.parse(entry.timestamp) });
          continue;
        }
        if (entry.type !== "message") continue;
        if (inputMarker && entry.message.role === "user") { inputMarker = false; continue; }
        const { role, content, stopReason } = entry.message as { role: string; content?: unknown; stopReason?: string };
        if (role !== "assistant" && role !== "user") continue;
        if (role === "assistant" && stopReason !== "stop") continue;
        const text = messageText(content);
        if (text) {
          const fileRefs = role === "assistant" && requestId ? [{owner:requestId,version:1}] : undefined;
          if (fileRefs && requestId) {
            inputReplies.add(requestId);
            fileRefs.push(...(coveredFiles.get(requestId) ?? []));
          }
          messages.push({ role, ref:"pi/"+entry.id, replyTo:role==="assistant"?requestId:undefined, ...(role === "user" ? attachmentHistory(text) : {text}), fileRefs, timestamp:Date.parse(entry.timestamp) });
        }
      }
    }
    for (const notice of notices) {
      messages.push({ role:"assistant", ref:"delivery/"+notice.id, text:notice.text, timestamp:notice.timestamp,
        fileRefs:notice.withFiles ? notice.sources.map(source => ({owner:source.runId,version:source.version})) : undefined });
    }
    messages.sort((a,b) => a.timestamp - b.timestamp);
    const page = historyLimit === undefined ? messages : messages.slice(-historyLimit);
    for (const line of page) if (line.requestId && !inputReplies.has(line.requestId)) line.fileRefs = [{owner:line.requestId,version:1}];
    const fileIndex = this.inputs.deliveryIndex(page.flatMap(line => line.fileRefs ?? []));
    const visible = page.map(({fileRefs,...line}) => {
      const files = fileRefs?.flatMap(ref => fileIndex.get(ref.owner + "/" + ref.version) ?? []);
      return files?.length ? {...line,files:[...new Map(files.map(file=>[file.id,file])).values()]} : line;
    });
    return {messages:visible,hasOlder:historyLimit!==undefined && messages.length>historyLimit,sequence:notices.at(-1)?.sequence ?? 0};
  }

  async tool(request:string, at:number, cutoff:number, onRead:()=>void) {
    const define = await getDefineToolFn();
    const schema = z.object({action:z.enum(["latest","search","read"]),query:z.string().trim().min(1).optional(),day:z.string().optional(),ref:z.string().optional(),
      around:z.number().int().min(0).max(3).default(1),cursor:z.string().optional(),charOffset:z.number().int().min(0).default(0)}).strict();
    return define({
      name:"read_bot_history",label:"查当前 Bot 对话原文",
      description:"只读本次 MintBot 对话的可见原文。latest 回看最近发言，search 按关键词或本机日期找，read 按 ref 读命中及前后文。长正文用 charOffset 续读。",
      parameters:{type:"object",additionalProperties:false,properties:{action:{type:"string",enum:["latest","search","read"]},query:{type:"string"},day:{type:"string"},ref:{type:"string"},around:{type:"integer"},cursor:{type:"string"},charOffset:{type:"integer"}},required:["action"]},
      execute: async (_id, raw, signal) => {
        const args=schema.parse(raw);
        signal?.throwIfAborted();
        if (args.action==="search" && !args.query && !args.day) throw new Error("请提供关键词或日期。");
        if (args.day && !/^\d{4}-\d{2}-\d{2}$/.test(args.day)) throw new Error("日期请使用 YYYY-MM-DD。");
        const {messages}=await this.page(undefined,cutoff,request);
        signal?.throwIfAborted(); onRead();
        const rows=messages.filter(line=>line.timestamp<=at && line.requestId!==request);
        const ref=(line:Line)=>this.generation+":"+line.ref;
        const brief=(line:Line,offset=0,length=800)=>({ref:ref(line),role:line.role,time:line.timestamp,text:line.text.slice(offset,offset+length),
          length:line.text.length,nextCharOffset:offset+length<line.text.length?offset+length:undefined,files:line.files});
        let output: unknown;
        if(args.action==="read"){
          const i=rows.findIndex(line=>ref(line)===args.ref);
          if(i<0) throw new Error("该原文引用不属于当前可见对话。");
          output={match:brief(rows[i],args.charOffset,6000),before:rows.slice(Math.max(0,i-args.around),i).map(line=>brief(line)),after:rows.slice(i+1,i+1+args.around).map(line=>brief(line))};
        } else if(args.action==="latest"){
          const lastUser=rows.map(line=>line.role).lastIndexOf("user");
          const tail=rows.slice(Math.max(0,lastUser));
          output={messages:tail.slice(-8).map(line=>brief(line)),answered:tail.some(line=>line.replyTo===rows[lastUser]?.requestId && line.role==="assistant" && !line.ref.startsWith("delivery/"))};
        } else {
          const newest=[...rows].reverse();
          const start=args.cursor?newest.findIndex(line=>ref(line)===args.cursor)+1:0;
          if(args.cursor && !start) throw new Error("分页位置已失效，请重新查询。");
          const hits=[];let i=start;
          for(;i<Math.min(start+500,newest.length)&&hits.length<8;i++){
            const line=newest[i],date=new Date(line.timestamp);
            const day=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
            const index=args.query?line.text.toLowerCase().indexOf(args.query.toLowerCase()):0;
            if(index>=0 && (!args.day||args.day===day)) hits.push(brief(line,Math.max(0,index-100)));
          }
          output={matches:hits,nextCursor:i<newest.length?ref(newest[i-1]):undefined};
        }
        return {content:[{type:"text" as const,text:JSON.stringify(output)}],details:{}};
      },
    });
  }
}
