import {closeSync, createReadStream, openSync, readSync, statSync} from "node:fs";
import {open as openFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import type {FileEntry, SessionEntry} from "@earendil-works/pi-coding-agent";
import {z} from "zod";
import type { MintBotMessage } from "../../shared/mintbot";
import type { MintBotHandoff, MintBotNotice } from "./mintbot-handoff";
import type { MintBotInputs, HistoryBound, HistoryInput } from "./mintbot-inputs";
import type { MintBotTopicReference } from "./mintbot-topics";
import { getDefineToolFn, getSessionManagerClass } from "./pi-sdk";
import {assistantStageText,messageText} from "./mintbot-tasks";
import {sameDeliveredFile} from "./agent-materials";
import {attachmentHistory,attachmentImages} from "./mintbot-attachments";
import {backgroundOwner, backgroundPublications, eventOwner, mintBotFollowUpEnd, mintBotFollowUpStart, mintBotReactionType, mintBotScheduleEnd, mintBotScheduleStart, readMintBotReaction} from "./mintbot-event-journal";

type FileRef = {owner:string; version:number};
type Source = "input" | "pi" | "ack" | "delivery" | "voice";
type Line = MintBotMessage & {ref:string;timestamp:number;position:number;source:Source;read?:true;replyTo?:string;ownerRow?:number;sequence?:number;publication?:Pick<MintBotNotice,"sources"|"mainEventId"|"adoptedBy">;fileRefs?:FileRef[];state?:string;replyPart?:true;internalRelay?:true};
const max = Number.MAX_SAFE_INTEGER;
const scanLimit = 500, resultLimit = 8;
const fileDetails=z.object({requestId:z.string(),refs:z.array(z.object({owner:z.uuid(),version:z.number().int().positive()}))});
const rank = (s:Source) => s==="input"?0:s==="delivery"?2:1;
const order=(a:Line,b:Line) => a.timestamp-b.timestamp || rank(a.source)-rank(b.source) || a.position-b.position || a.ref.localeCompare(b.ref);
const rowLine=(row:HistoryInput):Line=>({...row,ref:"input/"+row.requestId,source:"input"});
const encodeCursor=(text:string)=>Buffer.from(text).toString("base64url");
const legacyId=(pos:number,role:string,time:number,text:string)=>
  "legacy-"+pos+"-"+createHash("sha256").update([role,time,text].join("\0")).digest("hex").slice(0,16);

export function acceptanceMessage(details: unknown): { requestId: string; text: string } | undefined {
  if (typeof details !== "object" || !details || !("requestId" in details) || !("text" in details)) return;
  if (typeof details.requestId === "string" && typeof details.text === "string") return { requestId: details.requestId, text: details.text };
}

function lowerBound(rows:Line[],before:(line:Line)=>boolean) {
  let left=0,right=rows.length;
  while(left<right){const mid=left+Math.floor((right-left)/2);if(before(rows[mid]))left=mid+1;else right=mid;}
  return left;
}

function localDay(day?:string) {
  if (!day) return {start:-max,end:max};
  const [y,m,d]=day.split("-").map(Number);
  const start=new Date(y,m-1,d),next=new Date(y,m-1,d+1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || start.getFullYear()!==y || start.getMonth()!==m-1 || start.getDate()!==d)
    throw new Error("日期请使用有效的本机日期 YYYY-MM-DD。");
  return {start:start.getTime(),end:next.getTime()-1};
}

interface BranchStamp { file:string; bytes:number; mtime:bigint; leaf?:string }
type ImageLocation = {offset:number; length:number; count:number; id?:string; timestamp:string};
type Reaction = {emoji:string; at:number};
interface ProjectedJournal {
  lines:Line[];
  covered:Map<string,FileRef[]>;
  images:Map<string,ImageLocation>;
  attachedFileNames:Map<string,string[]>;
  reactions:Map<string,Reaction>;
  scheduledReactionTimes:number[];
  leaf?:string;
  file?:string;
}
interface Snapshot {
  external:Line[]; byRef:Map<string,Line>; replies:Map<string,Line[]>;users:Line[];deliveries:Line[];
  fileRefs:Map<string,FileRef[]>;images:Map<string,ImageLocation>;attachedFileNames:Map<string,string[]>;reactions:Map<string,Reaction>;bound:HistoryBound;sequence:number;replyCount:number;branch?:BranchStamp;
}
const emptyJournal = (): ProjectedJournal =>
  ({lines:[],covered:new Map(),images:new Map(),attachedFileNames:new Map(),reactions:new Map(),scheduledReactionTimes:[]});
function coveredReaction(snapshot:Snapshot, line:Line) {
  const reaction=line.source==="input" && line.requestId ? snapshot.reactions.get(line.requestId) : undefined;
  return reaction && reaction.at<=snapshot.bound.at ? reaction.emoji : undefined;
}
function stamp(file:string):BranchStamp|undefined {
  const stat=statSync(file,{bigint:true,throwIfNoEntry:false});
  return stat?{file:stat.dev+"/"+stat.ino,bytes:Number(stat.size),mtime:stat.mtimeNs}:undefined;
}
/** Use byte offsets so previews can read just their own JSONL entry, including on CRLF journals. */
async function* journalLines(file:string,size:number) {
  const stream = createReadStream(file,{end:Math.max(0,size-1)});
  let offset=0;
  const parts:Buffer[]=[];
  for await(const chunk of stream) {
    let start=0;
    while(start<chunk.length) {
      const newline=chunk.indexOf(10,start);
      if(newline<0) {parts.push(chunk.subarray(start));break;}
      const tail=chunk.subarray(start,newline);
      const bytes=parts.length?Buffer.concat([...parts,tail]):tail;
      yield {offset,bytes};
      offset+=bytes.length+1;
      parts.length=0;
      start=newline+1;
    }
  }
  if(parts.length) yield {offset,bytes:Buffer.concat(parts)};
}

/** Appending regular tool turns preserves the frozen lookup. A fork changes parentId;
 * invalidate rather than serving an abandoned branch. Large/ambiguous edits are rebuilt. */
function sameBranch(file:string,previous:BranchStamp|undefined,now:BranchStamp|undefined) {
  if(!previous||!now)return previous===now;
  if(previous.file!==now.file)return false;
  if(previous.bytes===now.bytes)return previous.mtime===now.mtime;
  const delta=now.bytes-previous.bytes;
  if(!previous.leaf||delta<=0||delta>128*1024||previous.bytes<1)return false;
  const fd=openSync(file,"r");
  try {
    const bytes=Buffer.alloc(delta+1);
    if(readSync(fd,bytes,0,bytes.length,previous.bytes-1)!==bytes.length || bytes[0]!==10 || bytes.at(-1)!==10)return false;
    let leaf=previous.leaf;
    for(const line of bytes.toString("utf8",1).trimEnd().split("\n")){
      const entry=JSON.parse(line);
      if(typeof entry.id!=="string" || entry.parentId!==leaf)return false;
      leaf=entry.id;
    }
    Object.assign(previous,now,{leaf});
    return true;
  }catch{return false;}finally{closeSync(fd);}
}
const cursorSchema=z.object({generation:z.string(),query:z.string(),at:z.number().safe(),throughRow:z.number().safe(),
  cutoff:z.number().safe(),ref:z.string()}).strict();

export class MintBotTimeline {
  private journalCache?: {signature:string; pending:Promise<ProjectedJournal>};
  constructor(private sessionFile:string, private directory:string, private generation:string, private inputs:MintBotInputs, private ledger:MintBotHandoff) {}

  sequence() { return this.ledger.notices().at(-1)?.sequence ?? 0; }
  /** A generation appends replies and deliveries to the same visible history, including after compaction. */
  async replyCount() {
    const notices=new Set(this.ledger.notices().map(n=>n.id));
    const {lines,scheduledReactionTimes}=await this.journal();
    const published=lines.filter(l=>!l.internalRelay);
    return this.inputs.voicePublications(Date.now()).length+notices.size+published.filter(l=>l.role==="assistant").length+scheduledReactionTimes.length+
      this.fileOnlyRelays(this.boundary(),published).length;
  }
  legacyCutoff(at:number) {
    let sequence=0;
    for(const n of this.ledger.notices()){if(n.timestamp>=at)break;sequence=n.sequence;}
    return sequence;
  }

  private project(branch:SessionEntry[],sessionId:string,legacy:boolean,locations:WeakMap<FileEntry,ImageLocation>): ProjectedJournal {
    const markers=branch.flatMap(e=>{
      if(e.type==="custom" && e.customType==="mintbot-input" && typeof e.data==="string")return [e.data];
      if(e.type==="custom_message" && e.customType==="mintbot-ack"){const ack=acceptanceMessage(e.details);return ack?[ack.requestId]:[];}
      return [];
    });
    const turns=this.inputs.historyTurns(markers);
    const publishedBackground = backgroundPublications(branch);
    const lines:Line[]=[],covered=new Map<string,FileRef[]>(),acks=new Set<string>();
    const images=new Map<string,ImageLocation>();
    const attachedFileNames=new Map<string,string[]>();
    const reactions=new Map<string,Reaction>();
    const scheduledReactionTimes: number[] = [];
    let inputId:string|undefined, replyTo:string|undefined, markedUser=false;
    let eventId: string | undefined;
    let backgroundRun: string | undefined;
    for (const [position,entry] of branch.entries()) {
      eventId = eventOwner(entry, eventId);
      backgroundRun = backgroundOwner(entry, backgroundRun);
      if (entry.type === "custom" && (entry.customType === mintBotScheduleStart || entry.customType === mintBotFollowUpStart) && typeof entry.data === "string") {
        inputId = replyTo = undefined;
        markedUser = false;
        continue;
      }
      if (eventId) {
        // The ledger owns publication for this work turn, including an explicitly adopted verbatim result.
        inputId=replyTo=undefined; markedUser=false;
        continue;
      }
      const published = backgroundRun ? publishedBackground.get(backgroundRun) : undefined;
      if (backgroundRun && entry.id !== published?.replyId) continue;
      if(entry.type==="custom"){
        if(entry.customType==="mintbot-input") {
          inputId=typeof entry.data==="string"?entry.data:undefined; markedUser=true;replyTo=undefined;
        } else if(entry.customType==="mintbot-input-end"){
          inputId=undefined;replyTo=undefined;markedUser=false;
        } else if(entry.customType==="mintbot-file-refs"){
          const data=fileDetails.safeParse(entry.data);
          if(data.success)covered.set(data.data.requestId,[...(covered.get(data.data.requestId)??[]),...data.data.refs]);
        } else if(entry.customType===mintBotReactionType){
          const reaction=readMintBotReaction(entry);
          const scheduled = backgroundRun && reaction && turns.get(reaction.requestId)?.position;
          if (reaction && (scheduled || reaction.requestId === inputId && !markedUser)) {
            const at = published?.publishedAt ?? Date.parse(entry.timestamp);
            reactions.set(reaction.requestId, { emoji: reaction.emoji, at });
            if (scheduled) scheduledReactionTimes.push(at);
          }
        }
        continue;
      }
      const turn=inputId ? turns.get(inputId) : undefined;
      if(turn?.position===0) continue;
      const timestamp=published?.publishedAt ?? Date.parse(entry.timestamp);
      const point={timestamp:Number.isFinite(timestamp)?timestamp:-max,position};
      if(entry.type==="custom_message" && entry.customType==="mintbot-ack"){
        const ack=acceptanceMessage(entry.details);
        if(ack && !turns.get(ack.requestId)?.relayDelivery && turns.get(ack.requestId)?.position!==0 && !acks.has(ack.requestId)) lines.push({...point,source:"ack",ref:"ack/"+ack.requestId,role:"assistant",replyTo:"input/"+ack.requestId,
          ownerRow:turns.get(ack.requestId)?.position,text:ack.text});
        if(ack)acks.add(ack.requestId);
        continue;
      }
      if(entry.type!=="message") continue;
      const msg=entry.message;
      const replyPart=msg.role==="assistant" && msg.stopReason==="toolUse" && turn?.visibleReplyParts;
      if(msg.role!=="user" && (msg.role!=="assistant" || (msg.stopReason!=="stop" && !replyPart)))continue;
      const body=messageText(msg.content);
      const location=locations.get(entry);
      const visible=msg.role==="user"?attachmentHistory(body,location?.count ?? 0):{text:body};
      const ref="pi/"+sessionId+"/"+(legacy || !entry.id ? legacyId(position,msg.role,point.timestamp,visible.text) : entry.id);
      if(msg.role==="user"){
        if(markedUser && inputId && turn){
          markedUser=false;replyTo="input/"+inputId;
          if(location) images.set(replyTo,location);
          if("attachedFileNames" in visible && visible.attachedFileNames) attachedFileNames.set(replyTo,visible.attachedFileNames);
          continue;
        }
        markedUser=false;inputId=undefined;replyTo=ref;
        if(location) images.set(ref,location);
      }
      if(!visible.text && !("attachments" in visible && visible.attachments) && !images.has(ref))continue;
      const replyOwner = inputId ?? backgroundRun;
      lines.push({...point,source:"pi",ref,role:msg.role,replyTo:msg.role==="assistant"?replyTo:undefined,
        ownerRow:inputId?turn?.position:undefined, ...visible,
        ...(replyPart ? {replyPart:true} : {}),
        ...(turn?.relayDelivery&&(replyPart||turn.relayDelivery==="voice")?{internalRelay:true as const}:{}),
        fileRefs:msg.role==="assistant"&&replyOwner&&!replyPart?[{owner:replyOwner,version:1}]:undefined});
    }
    return {lines,covered,images,attachedFileNames,reactions,scheduledReactionTimes,leaf:branch.at(-1)?.id};
  }

  private async journal(): Promise<ProjectedJournal> {
    const stat=statSync(this.sessionFile,{bigint:true,throwIfNoEntry:false});
    if(!stat){this.journalCache=undefined;return emptyJournal();}
    const signature=[stat.dev,stat.ino,stat.size,stat.mtimeNs].join("/");
    if(this.journalCache?.signature===signature)return this.journalCache.pending;
    const pending=(async()=>{
      const SM=await getSessionManagerClass();
      // The SDK projects the active branch from a read-only snapshot.
      const entries:FileEntry[]=[];
      const locations=new WeakMap<FileEntry,ImageLocation>();
      for await(const {offset,bytes} of journalLines(this.sessionFile,Number(stat.size))) {
        const line=bytes.toString("utf8");
        if(!line.trim()) continue;
        try {
          const e: FileEntry=JSON.parse(line);
          if(e.type==="message") {
            const m=e.message;
            if(m.role==="user") {
              const count=attachmentImages(m.content).length;
              if(count)locations.set(e,{offset,length:bytes.length,count,id:e.id,timestamp:e.timestamp});
              m.content=messageText(m.content);
            } else if(m.role==="assistant") {
              const text=m.stopReason==="stop" ? messageText(m.content) : assistantStageText(m);
              m.content=text ? [{type:"text",text}] : [];
            }
            else if(m.role==="toolResult"){m.content=[];m.details=undefined;}
          } else if(e.type==="custom_message") {e.content="";if(e.customType!=="mintbot-ack")e.details=undefined;}
          else if(e.type==="custom" && !["mintbot-input","mintbot-input-end","mintbot-file-refs","mintbot-event-start","mintbot-event-end",mintBotReactionType,mintBotScheduleStart,mintBotScheduleEnd,mintBotFollowUpStart,mintBotFollowUpEnd].includes(e.customType))e.data=undefined;
          entries.push(e);
        } catch { /* an incomplete trailing append is invisible until the next revision */ }
      }
      const header=entries.find(e=>e?.type==="session");
      if(!header)return emptyJournal();
      const legacy=(header.version??1)<2;
      const manager=SM.inMemory(this.directory,undefined,entries);
      return {...this.project(manager.getBranch(),manager.getSessionId(),legacy,locations),file:stat.dev+"/"+stat.ino};
    })();
    this.journalCache={signature,pending};
    try {return await pending;}
    catch(error){if(this.journalCache?.pending===pending)this.journalCache=undefined;throw error;}
  }

  async sentImages(ref:string) {
    const prefix=this.generation+":";
    if(!ref.startsWith(prefix))return [];
    const key=ref.slice(prefix.length);
    if(key.startsWith("input/")) {
      const id=key.slice(6);
      if(!this.inputs.current(id))return [];
      const pending=this.inputs.pendingImages(id);
      if(pending.length)return pending;
    }
    const journal=await this.journal();
    const source=journal.images.get(key);
    if(!source)return [];
    const handle=await openFile(this.sessionFile,"r");
    try {
      const stat=await handle.stat({bigint:true});
      if(stat.dev+"/"+stat.ino!==journal.file || BigInt(source.offset+source.length)>stat.size)return [];
      const bytes=Buffer.alloc(source.length);
      let loaded=0;
      while(loaded<bytes.length) {
        const {bytesRead}=await handle.read(bytes,loaded,bytes.length-loaded,source.offset+loaded);
        if(!bytesRead)return [];
        loaded+=bytesRead;
      }
      const entry:FileEntry=JSON.parse(bytes.toString("utf8"));
      if(entry.type==="message" && entry.message.role==="user" && entry.timestamp===source.timestamp && entry.id===source.id) {
        return attachmentImages(entry.message.content);
      }
      return [];
    } finally {await handle.close();}
  }

  private boundary(request?:string,at=max,exclude=false) {
    const input=request?this.inputs.inputBoundary(request):undefined;
    return {at:Math.min(at,input?.timestamp??(request && at<max?at-1:at)),throughRow:input?input.position-Number(exclude):this.inputs.lastHistoryPosition(),cutoff:input?.cutoff};
  }

  private fileOnlyRelays(bound:HistoryBound,rows:Line[]):Line[]{
    const files=this.inputs.relayFileRows(bound);
    if(!files.length)return [];
    // Speech has no chat bubble to carry a file. Present only the proven file, not the private draft.
    const finals=new Set(rows.filter(l=>l.source==="pi"&&!l.replyPart).map(l=>l.replyTo));
    return files.filter(row=>!finals.has("input/"+row.requestId)).map(row=>({source:"pi",role:"assistant",text:"",
      ref:"voice-file/"+row.requestId,replyTo:"input/"+row.requestId,timestamp:row.timestamp,position:row.position,
      ownerRow:row.position,fileRefs:[{owner:row.requestId,version:1}]}));
  }

  private async snapshot(bound:HistoryBound,cutoff:number,onlyDeliveries=false):Promise<Snapshot> {
    const branch=onlyDeliveries?undefined:stamp(this.sessionFile);
    const journal=onlyDeliveries?emptyJournal():await this.journal();
    const notices=this.ledger.notices().filter(n=>n.sequence<=cutoff && n.timestamp<=bound.at);
    const fileRefs=onlyDeliveries?new Map<string,FileRef[]>():this.ledger.coveredFileRefs();
    const noticeFiles=this.ledger.indexedFileRefs(notices.flatMap(n=>n.withFiles?n.sources:[]));
    for(const [id,refs] of journal.covered) fileRefs.set(id,[...(fileRefs.get(id)??[]),...refs]);
    const external:Line[]=journal.lines.filter(l=>!l.internalRelay&&l.timestamp<=bound.at && (l.ownerRow??0)<=bound.throughRow);
    if(!onlyDeliveries)external.push(...this.fileOnlyRelays(bound,external));
    if(!onlyDeliveries)for(const p of this.inputs.voicePublications(bound.at))
      external.push({source:"voice",role:"assistant",ref:"voice/"+p.operation,text:p.text,timestamp:p.timestamp,position:p.position});
    const noticeIds=new Set<string>();
    const owners=this.inputs.historyTurns(notices.flatMap(n => n.adoptedBy ? [n.adoptedBy] : []));
    for(const n of notices){
      const ownerRow = n.adoptedBy ? owners.get(n.adoptedBy)?.position : undefined;
      if (noticeIds.has(n.id) || ownerRow === 0 || (ownerRow ?? 0) > bound.throughRow) continue;
      noticeIds.add(n.id);
      external.push({source:"delivery",role:"assistant",ref:"delivery/"+n.id,text:n.text,timestamp:n.timestamp,
        replyTo:n.adoptedBy ? "input/"+n.adoptedBy : undefined, ownerRow,
        publication:{sources:n.sources,mainEventId:n.mainEventId,adoptedBy:n.adoptedBy},
        position:n.sequence,sequence:n.sequence,fileRefs:[
          ...(n.withFiles ? n.sources.flatMap(source => noticeFiles.get(source.runId+"/"+source.version) ?? []) : []),
          ...[n.mainEventId, n.adoptedBy].flatMap(owner => owner ? [{owner,version:1}] : []),
        ]});
    }
    external.sort(order);
    const byRef=new Map<string,Line>(),replies=new Map<string,Line[]>(),users:Line[]=[],deliveries:Line[]=[];
    for(const line of external){
      byRef.set(line.ref,line);
      if(line.source==="pi")byRef.set("pi/"+line.ref.slice(line.ref.lastIndexOf("/")+1),line);
      if(line.role==="user")users.push(line);
      if(line.source==="delivery")deliveries.push(line);
      if(line.replyTo){const group=replies.get(line.replyTo); if(group)group.push(line);else replies.set(line.replyTo,[line]);}
    }
    if(branch)branch.leaf=journal.leaf;
    const replyCount = external.filter(line => line.role === "assistant").length + journal.scheduledReactionTimes.filter(at => at <= bound.at).length;
    return {external,byRef,replies,users,deliveries,fileRefs,images:journal.images,attachedFileNames:journal.attachedFileNames,reactions:journal.reactions,bound,branch,replyCount,sequence:notices.at(-1)?.sequence??0};
  }

  private window(s:Snapshot,count:number,anchor?:Line,newer=false,range=localDay(),onlyDeliveries=false) {
    const list=onlyDeliveries?s.deliveries:s.external;
    const first=lowerBound(list,l=>l.timestamp<range.start);
    const last=lowerBound(list,l=>l.timestamp<=range.end);
    const edge=anchor?lowerBound(list,l=>newer?order(l,anchor)<=0:order(l,anchor)<0):newer?first:last;
    const rows=newer ? list.slice(Math.max(first,edge),Math.min(last,Math.max(first,edge)+count))
      : list.slice(Math.max(first,Math.min(last,edge)-count),Math.min(last,edge)).reverse();
    if(onlyDeliveries)return rows;
    const inputs=this.inputs.historyWindow(count,s.bound,{...range,newer,anchor:anchor?{time:anchor.timestamp,
      position:anchor.source==="input"?anchor.position:max}:undefined}).map(rowLine);
    return [...rows,...inputs].sort(newer?order:(a,b)=>order(b,a)).slice(0,count);
  }

  private resolve(s:Snapshot,id:string) {
    if(id.startsWith("input/")){
      const row=this.inputs.getHistoryInput(id.slice(6),s.bound);return row?rowLine(row):undefined;
    }
    const match=s.byRef.get(id);
    if(match)return match;
    // v1 references survive a later native migration to tree IDs. Recheck the
    // content fingerprint so a different branch cannot inherit the reference.
    const old=/^(pi\/[^/]+\/)legacy-(\d+)-[a-f0-9]{16}$/.exec(id);
    if(old) return s.external.find(l=>l.source==="pi" && l.position===Number(old[2]) && l.ref.startsWith(old[1])
      && old[1]+legacyId(l.position,l.role,l.timestamp,l.text)===id);
  }

  private withFiles(s:Snapshot,rows:Line[]) {
    const refs=rows.map(l=>{
      if(l.replyPart) return [];
      if(l.source==="input" && !s.replies.get(l.ref)?.some(r=>r.source==="pi" && !r.replyPart)) return [{owner:l.requestId!,version:1}];
      const owner = l.source === "pi" ? l.fileRefs?.[0]?.owner : undefined;
      return [...(l.fileRefs??[]),...(owner ? s.fileRefs.get(owner) ?? [] : [])];
    });
    const files=this.inputs.deliveryIndex(refs.flat());
    return rows.map((l,i)=>{
      const found=refs[i].flatMap(r=>files.get(r.owner+"/"+r.version)??[]);
      return found.length?{...l,files:[...new Map(found.map(f=>[f.id,f])).values()]}:l;
    });
  }

  private chatMessages(s:Snapshot,rows:Line[]) {
    const topicByRequest=new Map<string,{id:string;title:string}>();
    const requests=rows.filter(line=>line.role==="user" && line.requestId).map(line=>line.requestId!);
    // Topic metadata decorates the conversation. A failed read must not hide the chat.
    try {
      const bindings=this.inputs.historyTurns(requests);
      if ([...bindings.values()].some(row=>row.topicId)) {
        const published=new Set(s.deliveries.flatMap(line=>line.publication?.mainEventId ? [line.publication.mainEventId] : []));
        const titles=new Map(this.inputs.topics.list(published).map(({id,title})=>[id,title]));
        for (const [request,{topicId}] of bindings) {
          const title=topicId ? titles.get(topicId) : undefined;
          if (topicId && title) topicByRequest.set(request,{id:topicId,title});
        }
      }
    } catch (error) { console.warn("[mintbot] Could not read topic labels",error); }
    const userReactions=this.inputs.userReactions(rows.filter(line=>line.role==="assistant").map(line=>this.generation+":"+line.ref));
    return this.withFiles(s,rows).map(line=>{
      const userReaction=line.role==="assistant"?userReactions.get(this.generation+":"+line.ref):undefined;
      const imageCount=s.images.get(line.ref)?.count??line.imageCount;
      const reaction=coveredReaction(s,line);
      const replyTopic=line.requestId ? topicByRequest.get(line.requestId) : undefined;
      return {
        ref:this.generation+":"+line.ref, ...(line.source === "delivery" ? {noticeId:line.ref.slice("delivery/".length)} : {}), role:line.role, text:line.text, timestamp:line.timestamp, requestId:line.requestId,
        ...(line.source==="input"&&line.read?{read:true}:{}),
        ...(line.source==="pi"&&!line.replyPart&&line.replyTo?.startsWith("input/") ? {replyToRequestId:line.replyTo.slice(6)} : {}),
        ...(line.quote?{quote:line.quote}:{}),
        attachments:line.attachments, attachedFileNames:s.attachedFileNames.get(line.ref)??line.attachedFileNames,
        ...(imageCount ? {imageCount} : {}), ...(reaction ? {reaction} : {}), ...(userReaction ? {userReaction} : {}), ...(replyTopic ? {replyTopic} : {}), files:line.files, issue:line.issue,
      };
    });
  }

  async voiceReply(requestId:string) {
    const bound=this.boundary();
    const turn=this.inputs.getHistoryInput(requestId,bound,true);
    if(!turn)return undefined;
    const written=this.inputs.voicePublication(requestId);
    if(written)return {...written,hasFiles:this.inputs.deliveredFiles(requestId,1).length>0,published:true as const};
    if(turn.state==="failed"||turn.state==="stopped"||turn.state==="interrupted")
      return {text:turn.issue??"",hasFiles:false,outcome:turn.state==="failed"?"failed" as const:"stopped" as const};
    if(turn.state!=="done")return undefined;
    const journal=await this.journal();
    const privateLine=journal.lines.filter(r=>r.internalRelay&&r.replyTo==="input/"+requestId&&r.source==="pi"&&!r.replyPart).at(-1);
    if(privateLine)return {text:privateLine.text,hasFiles:this.inputs.deliveredFiles(requestId,1).length>0,relay:true as const};
    const s=await this.snapshot(bound,Infinity);
    const line=s.replies.get("input/"+requestId)?.filter(r=>r.source==="pi"&&!r.replyPart).at(-1);
    const alreadyDelivered=this.inputs.deliveredFiles(requestId,1).length>0;
    if(!line)return alreadyDelivered?{text:"",hasFiles:true,published:true as const}:{text:"",hasFiles:false,outcome:"no-answer" as const};
    const [published]=this.withFiles(s,[line]);
    return {text:line.text,hasFiles:!!published?.files?.length||alreadyDelivered,published:true as const};
  }

  async callResults(callId:string,owner:string){
    const refs=this.inputs.callRelays(callId,owner).filter(r=>r.delivery==="voice");
    if(!refs.length)return {};
    const finals=new Map((await this.journal()).lines.filter(row=>row.source==="pi"&&!row.replyPart&&row.replyTo)
      .map(row=>[row.replyTo,row.text]));
    const queryResults=refs.flatMap(ref=>{
      const text=this.inputs.voicePublication(ref.requestId)?.text??(ref.state==="done"?finals.get("input/"+ref.requestId):
        ref.state==="failed"||ref.state==="interrupted"||ref.state==="stopped"?ref.issue:undefined);
      return text?[{requestId:ref.requestId,text}]:[];
    });
    return {...(refs.some(r=>r.state==="running"||r.state==="queued")?{queryPending:true as const}:{}),...(queryResults.length?{queryResults}:{})};
  }

  async page(limit=80,cutoff=Infinity,throughInput?:string) {
    const bound=this.boundary(throughInput);
    const s=await this.snapshot(bound,Math.min(cutoff,bound.cutoff??max));
    const rows=this.window(s,limit+1);
    return {messages:this.chatMessages(s,rows.slice(0,limit).reverse()),hasOlder:rows.length>limit,sequence:s.sequence,
      replyCount:s.replyCount};
  }

  async quoteTarget(ref:string,cutoff:number):Promise<import("../../shared/mintbot").MintBotQuote|undefined>{
    if(!ref.startsWith(this.generation+":"))return;
    const s=await this.snapshot(this.boundary(),cutoff),id=ref.slice(this.generation.length+1);
    const line=this.resolve(s,id);
    if(!line||line.ref!==id)return;
    const [message]=this.chatMessages(s,[line]);
    if(!message)return;
    const text=message.text||message.attachments||message.attachedFileNames?.join("、")||message.files?.map(f=>f.path.split(/[/\\]/).at(-1)).join("、")||(message.imageCount?"[图片]":"[附件]");
    return {ref,role:message.role,text:text.slice(0,2000),...(text.length>2000?{truncated:true}:{})};
  }
  async reactionContext(cutoff:number,receivedAt:number) {
    const reactions=this.inputs.recentUserReactions(receivedAt,8);
    if(!reactions.length)return [];
    const prefix=this.generation+":";
    const s=await this.snapshot(this.boundary(),cutoff);
    return reactions.flatMap(({ref,emoji})=>{
      if(!ref.startsWith(prefix))return [];
      const id=ref.slice(prefix.length),line=s.byRef.get(id);
      if(!line||line.ref!==id||line.role!=="assistant")return [];
      const excerpt=Array.from(line.text.trim()).slice(0,240).join("");
      return [{ref,emoji,assistantReplyExcerpt:excerpt, truncated:excerpt.length<line.text.trim().length}];
    });
  }

  async userReactionTarget(ref:string) {
    if (!ref.startsWith(this.generation+":")) return false;
    const s=await this.snapshot(this.boundary(),max);
    const id=ref.slice(this.generation.length+1);
    const line=s.byRef.get(id);
    return !!line && line.ref===id && line.role==="assistant";
  }

  async pinTarget(ref:string) {
    if(!ref.startsWith(this.generation+":")) return false;
    const s=await this.snapshot(this.boundary(),max);
    const id=ref.slice(this.generation.length+1);
    const line=s.byRef.get(id);
    return !!line && line.ref===id && line.role==="assistant" && !!line.text.trim();
  }

  async pinnedReplies() {
    const refs=this.inputs.pinRefs();
    if(!refs.length)return [];
    const s=await this.snapshot(this.boundary(),max);
    return this.chatMessages(s,refs.flatMap(ref=>{
      const id=ref.slice(this.generation.length+1), line=s.byRef.get(id);
      return ref===this.generation+":"+line?.ref && line?.role==="assistant" ? [line] : [];
    }));
  }

  async pageBefore(before: string, limit: number) {
    const prefix = this.generation + ":";
    if (!before.startsWith(prefix)) return null;
    const snapshot = await this.snapshot(this.boundary(), max);
    const anchor = this.resolve(snapshot, before.slice(prefix.length));
    if (!anchor) return null;
    const rows = this.window(snapshot, limit + 1, anchor);
    return {
      generation: this.generation,
      messages: this.chatMessages(snapshot, rows.slice(0, limit).reverse()),
      hasOlder: rows.length > limit,
    };
  }

  async topicReferences(refs:string[],cutoff:number,requestId:string,at:number): Promise<MintBotTopicReference[]> {
    if (!refs.length) return [];
    const snapshot=await this.snapshot(this.boundary(requestId,at,true),cutoff);
    const prefix=this.generation+":";
    return refs.map(ref=>{
      const line=ref.startsWith(prefix) && this.resolve(snapshot,ref.slice(prefix.length));
      if (!line) throw new Error("请引用当前主聊天中可读的原文。");
      return line.source==="input" && line.requestId ? {kind:"request",ref:line.requestId} : {kind:"message",ref:line.ref};
    });
  }

  async topicPage(references:readonly MintBotTopicReference[],options:{limit:number;requestId?:string;at?:number;cutoff?:number;query?:string}) {
    if (!references.length) return {messages:[],hasOlder:false};
    const bound=this.boundary(options.requestId,options.at,!!options.requestId);
    const snapshot=await this.snapshot(bound,Math.min(options.cutoff??max,bound.cutoff??max));
    const selected=new Map<string,Line>();
    const taskIds=new Set<string>();
    for (const {kind,ref} of references) {
      if (kind==="task") { taskIds.add(ref);continue; }
      const line=this.resolve(snapshot,kind==="request" ? "input/"+ref : ref);
      if (!line) continue;
      selected.set(line.ref,line);
      if (line.role==="user") for (const reply of snapshot.replies.get(line.ref) ?? []) selected.set(reply.ref,reply);
    }
    for (const line of snapshot.deliveries) {
      const sources=line.publication?.sources;
      if (sources?.length && sources.every(source=>taskIds.has(source.id))) selected.set(line.ref,line);
    }
    const query=options.query?.toLowerCase();
    const rows=[...selected.values()].filter(line=>!query || line.text.toLowerCase().includes(query)).sort(order);
    return {messages:this.chatMessages(snapshot,rows.slice(-options.limit)),hasOlder:rows.length>options.limit};
  }

  async tool(request:string,at:number,cutoff:number,onRead:(hasEvidence:boolean)=>Record<string,unknown>|void) {
    const define=await getDefineToolFn();
    const schema=z.object({action:z.enum(["latest","search","read","deliveries"]),query:z.string().trim().min(1).max(4000).optional(),
      day:z.string().optional(),ref:z.string().optional(),around:z.number().int().min(0).max(3).default(1),
      cursor:z.string().max(8192).optional(),charOffset:z.number().int().min(0).default(0)}).strict();
    let cached:{key:string;snapshot:Promise<Snapshot>}|undefined;
    let hadInput=false;
    return define({
      name:"read_bot_history",label:"查当前 Bot 对话原文",
      description:"latest 返回最近一轮及是否已回答；search 按关键词、文件名或本机日期查原文；deliveries 分页列出此次发言前已发布的结果；read 按 ref 读原文和相邻消息。nextCursor 与 nextCharOffset 可续查。",
      parameters:{type:"object",additionalProperties:false,properties:{action:{type:"string",enum:["latest","search","read","deliveries"]},
        query:{type:"string"},day:{type:"string"},ref:{type:"string"},around:{type:"integer"},cursor:{type:"string"},charOffset:{type:"integer"}},required:["action"]},
      execute:async(_id,raw,signal)=>{
        const a=schema.parse(raw),range=localDay(a.day);
        if(a.action==="search"&&!a.query&&!a.day)throw new Error("请提供关键词或日期。");
        signal?.throwIfAborted();
        const present=this.inputs.current(request);
        if(!present && (hadInput || this.inputs.has(request)))throw new Error("该次输入所属的对话已清空。");
        hadInput ||= present;
        const current=this.boundary(request,at,true);
        const key=createHash("sha256").update(JSON.stringify([a.action,a.query,a.day])).digest("hex");
        let bound:HistoryBound=current,visibleCutoff=Math.min(cutoff,current.cutoff??max,max),start:string|undefined;
        if(a.cursor){
          let c:z.infer<typeof cursorSchema>;
          try {c=cursorSchema.parse(JSON.parse(Buffer.from(a.cursor,"base64url").toString()));}
          catch {throw new Error("分页位置无效，请重新查询。");}
          if(c.generation!==this.generation || c.query!==key || c.at>current.at || c.throughRow>current.throughRow || c.cutoff>visibleCutoff)
            throw new Error("分页位置不属于当前可见查询。");
          bound={at:c.at,throughRow:c.throughRow};visibleCutoff=c.cutoff;start=c.ref;
        }
        const onlyDeliveries=a.action==="deliveries";
        const cacheKey=JSON.stringify([bound.at,bound.throughRow,visibleCutoff,onlyDeliveries]);
        if(cached?.key===cacheKey && !onlyDeliveries && !sameBranch(this.sessionFile,(await cached.snapshot).branch,stamp(this.sessionFile))) cached=undefined;
        if(cached?.key!==cacheKey)cached={key:cacheKey,snapshot:this.snapshot(bound,visibleCutoff,onlyDeliveries)};
        const s=await cached.snapshot;signal?.throwIfAborted();
        const fullRef=(l:Line)=>this.generation+":"+l.ref;
        const planningRefs=new Map<string, ReturnType<MintBotInputs["planRefs"]>>();
        const plans=(requestId?:string)=>{
          if(!requestId)return;
          let refs=planningRefs.get(requestId);
          if(!refs){refs=this.inputs.planRefs(requestId,bound.at);planningRefs.set(requestId,refs);}
          return refs.length?refs:undefined;
        };
        const brief=(l:Line,offset=0,length=800)=>({ref:fullRef(l),role:l.role,source:l.source,time:l.timestamp===-max?null:l.timestamp,sequence:l.sequence,publication:l.publication,
          ...(l.quote?{quoted:{ref:l.quote.ref,role:l.quote.role}}:{}),
          text:l.text.slice(offset,offset+length),length:l.text.length,charOffset:offset,truncated:offset>0 || offset+length<l.text.length,
          nextCharOffset:offset+length<l.text.length?offset+length:undefined,attachments:l.attachments,files:l.files,reaction:coveredReaction(s,l),plans:plans(l.requestId)});
        let output:unknown,hasEvidence:boolean;
        if(a.action==="read"){
          if(!a.ref?.startsWith(this.generation+":"))throw new Error("该引用不属于当前 Bot 对话代次。");
          const hit=this.resolve(s,a.ref.slice(this.generation.length+1));
          if(!hit)throw new Error("原文已离开有效分支，或不在这次发言可见的范围。");
          if(a.charOffset>hit.text.length)throw new Error("正文位置超出原文范围。");
          const before=this.withFiles(s,this.window(s,a.around,hit).reverse()),after=this.withFiles(s,this.window(s,a.around,hit,true));
          const match=brief(this.withFiles(s,[hit])[0],a.charOffset,6000);
          hasEvidence=true;
          output={match:{...match,originalAvailable:true,attachmentContentAvailable:match.attachments?false:undefined,
            files:match.files?.map(f=>{
              const receipt=this.inputs.deliveredFile(f.id);
              return {...f,available:!!receipt && sameDeliveredFile(f.path,receipt.identity)};
            })},before:before.map(l=>brief(l)),after:after.map(l=>brief(l))};
        }else if(a.action==="latest"){
          const sql=this.inputs.historyWindow(1,s.bound,{...localDay()}).map(rowLine);
          const user=[...s.users.slice(-1),...sql].sort(order).at(-1);
          const replies=user?s.replies.get(user.ref)??[]:[];
          const rows=user?[user,...replies.slice(-7)]:[];
          hasEvidence=rows.length>0;
          output={messages:this.withFiles(s,rows).map(l=>brief(l)),
            answered:!!user && (replies.some(reply=>!reply.replyPart) || !!coveredReaction(s,user)) && (!user.state || user.state==="done")};
        }else{
          const anchor=start?this.resolve(s,start):undefined;
          if(start&&!anchor)throw new Error("分页位置已离开有效分支，请重新查询。");
          const rows=this.window(s,scanLimit+1,anchor,false,range,a.action==="deliveries");
          const candidates=this.withFiles(s,rows.slice(0,scanLimit));
          const term=a.query?.toLowerCase(),hits=[];
          let visited=0;
          for(const l of candidates){
            visited++;
            const index=term?l.text.toLowerCase().indexOf(term):0;
            if(index>=0 || term && [l.attachments,...(l.files??[]).map(f=>f.path)].some(name=>name?.toLowerCase().includes(term)))
              hits.push(brief(l,Math.max(0,index-100)));
            if(hits.length===resultLimit)break;
          }
          const hasMore=visited<rows.length;
          hasEvidence=hits.length>0;
          output={matches:hits,scanned:visited,hasMore,nextCursor:hasMore?encodeCursor(JSON.stringify({generation:this.generation,
            query:key,at:bound.at,throughRow:bound.throughRow,cutoff:visibleCutoff,ref:candidates[visited-1].ref})):undefined};
        }
        return {content:[{type:"text" as const,text:JSON.stringify(output)}],details:onRead(hasEvidence) ?? {}};
      },
    });
  }
}
