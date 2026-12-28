import {searchExcerpt} from "./tool-text-page";
import {coveredVoiceRows} from "./mintbot-voice-history";
import {closeSync, createReadStream, openSync, readSync, statSync} from "node:fs";
import {open as openFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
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
import {inChannelTurn, backgroundOwner, backgroundPublications, eventOwner, mintBotSteerInput, mintBotTaskResume, resumedInputId, steeredInputId, readMintBotFixedReminder, mintBotFollowUpEnd, mintBotFollowUpStart, mintBotReactionType, mintBotScheduleEnd, mintBotScheduleStart, readMintBotReaction} from "./mintbot-event-journal";
import { MintBotHistoryArchive, stageMintBotHistoryArchive, type HistoryArchiveStage } from "./mintbot-history-archive";

type FileRef = {owner:string; version:number};
type Source = "input" | "pi" | "ack" | "delivery" | "voice" | "group";
type Line = MintBotMessage & {ref:string;timestamp:number;position:number;source:Source;read?:true;replyTo?:string;ownerRow?:number;sequence?:number;publication?:Pick<MintBotNotice,"sources"|"mainEventId"|"adoptedBy">;fileRefs?:FileRef[];state?:string;replyPart?:true;internalRelay?:true};
export type TimelineLine = Line;
const volumeMarker = "mintbot-volume";
const max = Number.MAX_SAFE_INTEGER;
const scanLimit = 500;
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
interface VoiceBoundary {from:number; covered:Set<string>}
interface ProjectedJournal {
  voiceBoundary?:VoiceBoundary;
  archive?:MintBotHistoryArchive;
  archivedImageCounts?:Map<string,number>;
  channelIds?:string[];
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
  voiceBoundary?:VoiceBoundary;
  archive?:MintBotHistoryArchive;
  archivedImageCounts?:Map<string,number>;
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
    const reports=this.ledger.notices();
    const notices=new Set(reports.map(n=>n.id));
    const {lines,scheduledReactionTimes,archive}=await this.journal();
    const published=lines.filter(l=>!l.internalRelay),bound=this.boundary();
    return this.inputs.groupForwardCount()+this.inputs.voicePublications(Date.now()).length+notices.size+published.filter(l=>l.role==="assistant").length+scheduledReactionTimes.length+
      this.fileOnlyReplies(bound,published,reports,archive).length+(archive?.replyCount(bound)??0);
  }
  legacyCutoff(at:number) {
    let sequence=0;
    for(const n of this.ledger.notices()){if(n.timestamp>=at)break;sequence=n.sequence;}
    return sequence;
  }

  private project(branch:SessionEntry[],sessionId:string,legacy:boolean,locations:WeakMap<FileEntry,ImageLocation>,welcome:ReturnType<MintBotInputs["channelWelcome"]>): ProjectedJournal {
    const markers=branch.flatMap(e=>{
      if(e.type==="custom" && e.customType==="mintbot-input" && typeof e.data==="string")return [e.data];
      const steering=steeredInputId(e);
      if(steering)return [steering];
      const resumed=resumedInputId(e);
      if(resumed)return [resumed];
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
    const channelIds:string[]=[];
    let inputId:string|undefined, replyTo:string|undefined, markedUser=false;
    let eventId: string | undefined;
    let backgroundRun: string | undefined;
    let channelTurn = false;
    for (const [position,entry] of branch.entries()) {
      if(entry.type==="custom" && entry.customType==="mintbot-channel-start" && typeof entry.data==="string")channelIds.push(entry.data);
      channelTurn = inChannelTurn(entry, channelTurn);
      eventId = eventOwner(entry, eventId);
      backgroundRun = backgroundOwner(entry, backgroundRun);
      if (entry.type === "custom" && (entry.customType === mintBotScheduleStart || entry.customType === mintBotFollowUpStart) && typeof entry.data === "string") {
        inputId = replyTo = undefined;
        markedUser = false;
        continue;
      }
      const reminder = readMintBotFixedReminder(entry);
      if (reminder) {
        inputId = replyTo = undefined;
        markedUser = false;
        lines.push({timestamp:Date.parse(entry.timestamp),position, source:"pi", ref:"pi/"+sessionId+"/"+entry.id,
          role:"assistant",text:reminder.text});
        continue;
      }
      if (eventId || channelTurn) {
        // The ledger owns publication for this work turn, including an explicitly adopted verbatim result.
        inputId=replyTo=undefined; markedUser=false;
        continue;
      }
      const published = backgroundRun ? publishedBackground.get(backgroundRun) : undefined;
      if (backgroundRun && entry.id !== published?.replyId) continue;
      const resumed=resumedInputId(entry);
      if(resumed && inputId){
        // The original message owns the conversation link. Only this new
        // execution owns its files, so earlier replies don't gain duplicates.
        replyTo=turns.has(resumed)?"input/"+resumed:undefined;
        markedUser=false;
        continue;
      }
      const steering=steeredInputId(entry);
      if(steering){
        const active=turns.get(steering);
        inputId=active?.position ? steering : undefined;
        replyTo=inputId ? "input/"+inputId : undefined;
        markedUser=false;
        continue;
      }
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
      const turn=replyTo?.startsWith("input/") ? turns.get(replyTo.slice(6)) : inputId ? turns.get(inputId) : undefined;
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
        ...(msg.role==="assistant" && welcome?.entryId===entry.id ? {text: visible.text+"\n\n"+welcome.text} : {}),
        ...(replyPart ? {replyPart:true} : {}),
        ...(turn?.relayDelivery&&(replyPart||turn.relayDelivery==="voice")?{internalRelay:true as const}:{}),
        fileRefs:msg.role==="assistant"&&replyOwner&&!replyPart?[{owner:replyOwner,version:1}]:undefined});
    }
    return {channelIds,lines,covered,images,attachedFileNames,reactions,scheduledReactionTimes,leaf:branch.at(-1)?.id};
  }

  async prepareArchive(stage:HistoryArchiveStage):Promise<void> {
    if (stage.originalFile!==this.sessionFile || !stage.volumeId) throw new Error("MiBo 归档来源不匹配。");
    await this.journal(stage);
  }

  private async journal(stage?:HistoryArchiveStage): Promise<ProjectedJournal> {
    const stat=statSync(this.sessionFile,{bigint:true,throwIfNoEntry:false});
    if(!stat){if(stage) throw new Error("MiBo 归档来源已不存在。");this.journalCache=undefined;return emptyJournal();}
    const signature=[stat.dev,stat.ino,stat.size,stat.mtimeNs].join("/");
    if(!stage && this.journalCache?.signature===signature)return this.journalCache.pending;
    const pending=(async()=>{
      const SM=await getSessionManagerClass();
      // The SDK projects the active branch from a read-only snapshot.
      const entries:FileEntry[]=[];
      const locations=new WeakMap<FileEntry,ImageLocation>();
      const parts=new Map<string,string[]>();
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
              if(stage && m.stopReason==="stop" && Array.isArray(m.content)) {
                const blocks=m.content.flatMap(block=>block.type==="text" && typeof block.text==="string"?[block.text]:[]);
                if (blocks.length>1) parts.set(e.id,blocks);
              }
              m.content=text ? [{type:"text",text}] : [];
            }
            else if(m.role==="toolResult"){m.content=[];m.details=undefined;}
          } else if(e.type==="custom_message") {e.content="";if(e.customType!=="mintbot-ack" && e.customType!==mintBotSteerInput && e.customType!==mintBotTaskResume && !readMintBotFixedReminder(e))e.details=undefined;}
          else if(e.type==="custom" && ![volumeMarker,"mibo-voice-coverage","mintbot-channel-start","mintbot-input","mintbot-input-end","mintbot-file-refs","mintbot-event-start","mintbot-event-end",mintBotReactionType,mintBotScheduleStart,mintBotScheduleEnd,mintBotFollowUpStart,mintBotFollowUpEnd].includes(e.customType))e.data=undefined;
          entries.push(e);
        } catch (error) { if(stage) throw error; /* ignore incomplete appends only during live reads */ }
      }
      const header=entries.find(e=>e?.type==="session");
      if(!header){if(stage) throw new Error("MiBo 归档缺少会话头。");return emptyJournal();}
      const legacy=(header.version??1)<2;
      const manager=SM.inMemory(this.directory,undefined,entries);
      const branch=manager.getBranch(),session=manager.getSessionId(),welcome=this.inputs.channelWelcome();
      const marker=branch.filter(e=>e.type==="custom" && e.customType===volumeMarker).at(-1);
      const ids=marker?.type==="custom"?z.object({volumeIds:z.array(z.string().min(1)).nonempty()}).parse(marker.data).volumeIds:[];
      const archive=ids.length?new MintBotHistoryArchive(this.directory,this.generation,session,ids):undefined;
      const offset=archive?.extras.at(-1)?.nextPosition??0;
      const file=stat.dev+"/"+stat.ino;
      if(stage) {
        const retained=new Set(stage.retainedIds);
        if (legacy || ids.includes(stage.volumeId) || retained.size!==stage.retainedIds.length || branch.filter(e=>retained.has(e.id)).length!==retained.size)
          throw new Error("MiBo 归档保留段与有效分支不匹配。");
        const prefix=branch.filter(e=>!retained.has(e.id));
        const old=this.project(prefix,session,false,locations,welcome);
        // A context-equivalent cut can still strand an owner/publication marker
        // and publish a private draft. Check the two visible projections too.
        const full=this.project(branch,session,false,locations,welcome);
        const tail=this.project(branch.filter(e=>retained.has(e.id)),session,false,locations,welcome);
        const visible=(rows:Line[])=>rows.filter(row=>!row.internalRelay).map(({position:_position,...row})=>row);
        if (!isDeepStrictEqual(visible(full.lines),visible([...old.lines,...tail.lines])) ||
            !isDeepStrictEqual(full.images,new Map([...old.images,...tail.images])) ||
            !isDeepStrictEqual(full.reactions,new Map([...old.reactions,...tail.reactions])) ||
            !isDeepStrictEqual(full.scheduledReactionTimes,[...old.scheduledReactionTimes,...tail.scheduledReactionTimes]))
          throw new Error("换卷会改变 MiBo 已发布消息。");
        const images=new Map<string,ReturnType<typeof attachmentImages>>();
        for(const [ref,source] of old.images) {
          if(ref.startsWith("input/") && !this.inputs.getHistoryInput(ref.slice(6),this.boundary())) continue;
          const data=await this.readActiveImages(source,file);
          if (data.length!==source.count) throw new Error("MiBo 归档图片读取失败。");
          images.set(ref,data);
        }
        const blocks=new Map<string,string[]>();
        for (const line of old.lines) {
          const entryId=prefix[line.position].id;
          const chunks=parts.get(entryId);
          if (chunks) blocks.set(line.ref,welcome?.entryId===entryId ? [...chunks,"\n"+welcome.text] : chunks);
          line.position+=offset;
        }
        const current=stamp(this.sessionFile);
        if (current?.file!==file || current.bytes!==Number(stat.size) || current.mtime!==stat.mtimeNs)
          throw new Error("MiBo 归档期间对话已变化。");
        stageMintBotHistoryArchive(this.directory,this.generation,session,stage.volumeId,{
          nextPosition:offset+prefix.length,channelIds:old.channelIds,
          replyCount:old.lines.filter(l=>l.role==="assistant"&&!l.internalRelay).length,
          maxOwnerRow:old.lines.reduce((n,l)=>Math.max(n,l.ownerRow??0),0),
          covered:[...old.covered],reactions:[...old.reactions],
          scheduledReactionTimes:old.scheduledReactionTimes,attachedFileNames:[...old.attachedFileNames],
          imageCounts:[...images].map(([key,data])=>[key,data.length]),
        },old.lines,blocks,images,ids);
        return old;
      }
      const live=this.project(branch,session,legacy,locations,welcome);
      // Only reuse the SDK's compaction boundary and coverage. The internal
      // summary can contain private work and cross-channel evidence.
      const cut=branch.slice().reverse().find(entry=>entry.type==="compaction");
      const first=cut&&branch.find(entry=>entry.id===cut.firstKeptEntryId);
      const from=first?Date.parse(first.timestamp):NaN;
      live.voiceBoundary={from:Number.isFinite(from)?from:-max,covered:coveredVoiceRows(branch)};
      if (!archive) return {...live,file};
      for (const line of live.lines) line.position+=offset;
      const archivedImageCounts=new Map<string,number>();
      for (const extra of [...archive.extras].reverse()) {
        for (const [key,count] of extra.imageCounts) archivedImageCounts.set(key,count);
        for (const [key,names] of extra.attachedFileNames) if(!live.attachedFileNames.has(key)) live.attachedFileNames.set(key,names);
        for (const [key,refs] of extra.covered) live.covered.set(key,[...refs,...(live.covered.get(key)??[])]);
        for (const [key,reaction] of extra.reactions) if (!live.reactions.has(key)) live.reactions.set(key,reaction);
        live.scheduledReactionTimes.push(...extra.scheduledReactionTimes);
      }
      return {...live,file,archive,archivedImageCounts};
    })();
    if(stage) return pending;
    this.journalCache={signature,pending};
    try {return await pending;}
    catch(error){if(this.journalCache?.pending===pending)this.journalCache=undefined;throw error;}
  }

  async channelReceiptIds() {
    const journal=await this.journal();
    return [...(journal.channelIds??[]),...(journal.archive?.extras.flatMap(extra=>extra.channelIds??[])??[])];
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
    if(!source)return journal.archive?.images(key)??[];
    return this.readActiveImages(source,journal.file);
  }

  private async readActiveImages(source:ImageLocation,file?:string) {
    const handle=await openFile(this.sessionFile,"r");
    try {
      const stat=await handle.stat({bigint:true});
      if(stat.dev+"/"+stat.ino!==file || BigInt(source.offset+source.length)>stat.size)return [];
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

  private fileOnlyReplies(bound:HistoryBound,rows:Line[],notices:MintBotNotice[],archive?:MintBotHistoryArchive):Line[]{
    const files=this.inputs.deliveredInputRows(bound);
    if(!files.length)return [];
    // A file is agent output. A normal user turn gives its card to the final reply;
    // if there is no visible reply (including a private call), show an assistant receipt.
    const finals=new Set(rows.filter(l=>l.source==="pi"&&!l.replyPart).map(l=>l.fileRefs?.[0]?.owner??l.replyTo?.slice(6)));
    const reportOwners=new Set(notices.map(n=>n.adoptedBy));
    const archived=archive?.finals(bound,files.map(row=>"input/"+row.requestId));
    return files.filter(row=>!finals.has(row.owner) && !archived?.has(row.owner) && !reportOwners.has(row.owner))
      .map(row=>({source:"pi",role:"assistant",text:"",
        ref:(row.voice?"voice-file/":"file-reply/")+row.owner,replyTo:"input/"+row.requestId,timestamp:row.timestamp,position:row.position,
        ownerRow:row.position,fileRefs:[{owner:row.owner,version:1}]}));
  }

  private async snapshot(bound:HistoryBound,cutoff:number,onlyDeliveries=false):Promise<Snapshot> {
    const branch=onlyDeliveries?undefined:stamp(this.sessionFile);
    const journal=onlyDeliveries?emptyJournal():await this.journal();
    const notices=this.ledger.notices().filter(n=>n.sequence<=cutoff && n.timestamp<=bound.at);
    const fileRefs=onlyDeliveries?new Map<string,FileRef[]>():this.ledger.coveredFileRefs();
    const noticeFiles=this.ledger.indexedFileRefs(notices.flatMap(n=>n.withFiles?n.sources:[]));
    for(const [id,refs] of journal.covered) fileRefs.set(id,[...(fileRefs.get(id)??[]),...refs]);
    const external:Line[]=journal.lines.filter(l=>!l.internalRelay&&l.timestamp<=bound.at && (l.ownerRow??0)<=bound.throughRow);
    if(!onlyDeliveries)external.push(...this.fileOnlyReplies(bound,external,notices,journal.archive));
    if(!onlyDeliveries)for(const p of this.inputs.groupForwards(bound.at))
      external.push({source:"group",role:"assistant",ref:"group/"+p.id,text:p.text,timestamp:p.timestamp,position:p.position});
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
    const replyCount = (journal.archive?.replyCount(bound)??0)+external.filter(line => line.role === "assistant").length + journal.scheduledReactionTimes.filter(at => at <= bound.at).length;
    return {voiceBoundary:journal.voiceBoundary,external,byRef,replies,users,deliveries,fileRefs,archive:journal.archive,archivedImageCounts:journal.archivedImageCounts,images:journal.images,attachedFileNames:journal.attachedFileNames,reactions:journal.reactions,bound,branch,replyCount,sequence:notices.at(-1)?.sequence??0};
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
    const archived=s.archive?.window(s.bound,count,range,anchor,newer)??[];
    return [...rows,...inputs,...archived].sort(newer?order:(a,b)=>order(b,a)).slice(0,count);
  }

  private resolve(s:Snapshot,id:string) {
    if(id.startsWith("input/")){
      const row=this.inputs.getHistoryInput(id.slice(6),s.bound);return row?rowLine(row):undefined;
    }
    const match=s.byRef.get(id)??s.archive?.resolve(s.bound,id);
    if(match)return match;
    // v1 references survive a later native migration to tree IDs. Recheck the
    // content fingerprint so a different branch cannot inherit the reference.
    const old=/^(pi\/[^/]+\/)legacy-(\d+)-[a-f0-9]{16}$/.exec(id);
    if(old) {
      const archived=s.archive?.atPosition(s.bound,Number(old[2]));
      return (archived?[archived]:s.external).find(l=>l.source==="pi" && l.position===Number(old[2]) && l.ref.startsWith(old[1])
      && old[1]+legacyId(l.position,l.role,l.timestamp,l.text)===id);
    }
  }

  private replies(s:Snapshot,ref:string) {
    return [...(s.archive?.replies(s.bound,ref)??[]),...(s.replies.get(ref)??[])].sort(order);
  }

  private withFiles(s:Snapshot,rows:Line[]) {
    const refs=rows.map(l=>{
      if(l.role!=="assistant" || l.replyPart) return [];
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
      const imageCount=s.images.get(line.ref)?.count??s.archivedImageCounts?.get(line.ref)??line.imageCount;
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

  async callPreviews(ids:string[],owner:string){
    const previews=new Map<string,string>();
    const refs=this.inputs.privateCallReplies(ids,owner);
    if(!refs.length)return previews;
    const reports=this.ledger.voiceTaskReports(refs.map(r=>r.requestId));
    const calls=new Map(refs.filter(r=>!reports.has(r.requestId)).map(r=>["input/"+r.requestId,r.callId]));
    // One pass for the list, with no duplicate writes or new model calls. The latest
    // private answer is visible while collapsed; expanding shows the full originals.
    for(const row of (await this.journal()).lines){
      const id=row.replyTo&&calls.get(row.replyTo);
      if(!id||!row.internalRelay||row.source!=="pi"||row.replyPart||!row.text)continue;
      const chars=Array.from(row.text.slice(0,500));
      previews.set(id,chars.length>240?chars.slice(0,240).join("")+"…":row.text);
    }
    return previews;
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
    if(this.inputs.historyTurns([requestId]).get(requestId)?.relayDelivery==="voice"){
      const report=this.ledger.voiceTaskReports([requestId]).get(requestId);
      if(report==="pending")return {pending:true as const,text:"",hasFiles:false};
      if(report==="stopped")return {outcome:"stopped" as const,text:"",hasFiles:false};
      if(report){
        const refs=[...this.ledger.fileRefs(report.sources),{owner:requestId,version:1}];
        if(report.mainEventId)refs.push({owner:report.mainEventId,version:1});
        const hasFiles=[...this.inputs.deliveryIndex(refs).values()].some(files=>files.length>0);
        return {text:report.text,hasFiles,published:true as const};
      }
    }
    const journal=await this.journal();
    const privateLine=journal.lines.filter(r=>r.internalRelay&&r.replyTo==="input/"+requestId&&r.source==="pi"&&!r.replyPart).at(-1);
    if(privateLine)return {text:privateLine.text,hasFiles:this.inputs.deliveredFiles(requestId,1).length>0,relay:true as const};
    const s=await this.snapshot(bound,Infinity);
    const line=this.replies(s,"input/"+requestId).filter(r=>r.source==="pi"&&!r.replyPart).at(-1);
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
    const reports=this.ledger.voiceTaskReports(refs.filter(r=>r.state==="done").map(r=>r.requestId));
    let pending=refs.some(r=>r.state==="running"||r.state==="queued");
    const queryResults=refs.flatMap(ref=>{
      const written=this.inputs.voicePublication(ref.requestId),report=reports.get(ref.requestId);
      if(written)return [{requestId:ref.requestId,text:written.text}];
      if(report==="pending"||report==="stopped"){
        pending ||= report==="pending";
        return [];
      }
      const text=report?.text??(ref.state==="done"?finals.get("input/"+ref.requestId):
        ref.state==="failed"||ref.state==="interrupted"||ref.state==="stopped"?ref.issue:undefined);
      return text?[{requestId:ref.requestId,text}]:[];
    });
    return {...(pending?{queryPending:true as const}:{}),...(queryResults.length?{queryResults}:{})};
  }

  /** Read the visible conversation at the call boundary, independent of UI pagination. */
  async voiceTail(until:number) {
    const bound=this.boundary();
    const s=await this.snapshot({...bound,at:Math.min(until,bound.at)},bound.cutoff??max);
    const {from,covered}=s.voiceBoundary??{from:-max,covered:new Set<string>()};
    const welcome=this.inputs.channelWelcome();
    const selected:Line[]=[];
    let anchor:Line|undefined;
    for(;;){
      const rows=this.window(s,scanLimit,anchor,false,{start:from,end:until});
      for(const row of rows){
        // A reminder or scheduled report can also carry the assistant role.
        // Select by origin before stripping timeline metadata or counting rounds.
        const dialogue=row.source==="input" || row.source==="voice" ||
          (row.source==="pi" && (row.role==="user" || (!!row.replyTo && !row.replyPart)));
        if(!dialogue || !row.text.trim())continue;
        const decoration=welcome&&row.source==="pi"&&row.ref.endsWith("/"+welcome.entryId)
          ? "\n\n"+welcome.text : undefined;
        selected.push(decoration&&row.text.endsWith(decoration)?{...row,text:row.text.slice(0,-decoration.length)}:row);
      }
      if(rows.length<scanLimit)break;
      anchor=rows.at(-1);
    }
    return {messages:this.chatMessages(s,selected.reverse()),covered};
  }

  async page(limit=80,cutoff=Infinity,throughInput?:string) {
    const bound=this.boundary(throughInput);
    const s=await this.snapshot(bound,Math.min(cutoff,bound.cutoff??max));
    const rows=this.window(s,limit+1);
    return {messages:this.chatMessages(s,rows.slice(0,limit).reverse()),hasOlder:rows.length>limit,sequence:s.sequence,
      replyCount:s.replyCount};
  }

  async quoteTarget(ref:string,cutoff:number):Promise<(import("../../shared/mintbot").MintBotQuote & { originalRequestId?:string })|undefined>{
    if(!ref.startsWith(this.generation+":"))return;
    const s=await this.snapshot(this.boundary(),cutoff),id=ref.slice(this.generation.length+1);
    const line=this.resolve(s,id);
    if(!line||line.ref!==id)return;
    const [message]=this.chatMessages(s,[line]);
    if(!message)return;
    const text=message.text||message.attachments||message.attachedFileNames?.join("、")||message.files?.map(f=>f.path.split(/[/\\]/).at(-1)).join("、")||(message.imageCount?"[图片]":"[附件]");
    const originalRequestId=message.requestId ?? message.replyToRequestId;
    return {ref,role:message.role,...(originalRequestId ? {originalRequestId} : {}),text};
  }
  async reactionContext(cutoff:number,receivedAt:number) {
    const reactions=this.inputs.recentUserReactions(receivedAt,8);
    if(!reactions.length)return [];
    const prefix=this.generation+":";
    const s=await this.snapshot(this.boundary(),cutoff);
    return reactions.flatMap(({ref,emoji})=>{
      if(!ref.startsWith(prefix))return [];
      const id=ref.slice(prefix.length),line=this.resolve(s,id);
      if(!line||line.ref!==id||line.role!=="assistant")return [];
      const excerpt=line.text;
      return [{ref,emoji,assistantReplyExcerpt:excerpt, truncated:excerpt.length<line.text.trim().length}];
    });
  }

  async hasDelivery(ref:string,fileId:string) {
    if(!ref.startsWith(this.generation+":"))return false;
    const snapshot=await this.snapshot(this.boundary(),max);
    const id=ref.slice(this.generation.length+1),line=this.resolve(snapshot,id);
    // Real assistant delivery receipts authorize this operation. User uploads never do.
    if(!line||line.ref!==id||line.role!=="assistant")return false;
    return !!this.chatMessages(snapshot,[line])[0]?.files?.some(file=>file.id===fileId);
  }

  async userReactionTarget(ref:string) {
    if (!ref.startsWith(this.generation+":")) return false;
    const s=await this.snapshot(this.boundary(),max);
    const id=ref.slice(this.generation.length+1);
    const line=this.resolve(s,id);
    return !!line && line.ref===id && line.role==="assistant";
  }

  async pinTarget(ref:string) {
    if(!ref.startsWith(this.generation+":")) return false;
    const s=await this.snapshot(this.boundary(),max);
    const id=ref.slice(this.generation.length+1);
    const line=this.resolve(s,id);
    return !!line && line.ref===id && line.role==="assistant" && !!line.text.trim();
  }

  async pinnedReplies() {
    const refs=this.inputs.pinRefs();
    if(!refs.length)return [];
    const s=await this.snapshot(this.boundary(),max);
    const edges=this.inputs.pinEdges();
    return this.chatMessages(s,refs.flatMap(ref=>{
      const id=ref.slice(this.generation.length+1), line=this.resolve(s,id);
      return ref===this.generation+":"+line?.ref && line?.role==="assistant" ? [line] : [];
    })).map(line=>{const pinEdge=edges.get(line.ref);return pinEdge?{...line,pinEdge}:line;});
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
      if (line.role==="user") for (const reply of this.replies(snapshot,line.ref)) selected.set(reply.ref,reply);
    }
    for (const line of snapshot.deliveries) {
      const sources=line.publication?.sources;
      if (sources?.length && sources.every(source=>taskIds.has(source.id))) selected.set(line.ref,line);
    }
    const query=options.query?.toLowerCase();
    const rows=[...selected.values()].filter(line=>!query || line.text.toLowerCase().includes(query)).sort(order);
    return {messages:this.chatMessages(snapshot,rows.slice(-options.limit)),hasOlder:rows.length>options.limit};
  }

  /** Narrow read_bot_history adapter: use the same native live/archive
   * projection, but return only this completed private input and its replies. */
  async privateCandidateRound(requestId:string,owner:string,signal:AbortSignal,allowed:()=>boolean){
    signal.throwIfAborted();
    const bound=allowed()?this.inputs.privateCandidateRound(requestId,owner):undefined;
    if(!bound)return;
    const snapshot=await this.snapshot(bound,0);
    signal.throwIfAborted();
    if(!allowed()||this.inputs.privateCandidateRound(requestId,owner)?.throughRow!==bound.throughRow)return;
    const user=this.resolve(snapshot,"input/"+requestId);
    if(!user)return;
    const replies=this.replies(snapshot,user.ref).filter(line=>line.source==="pi"&&line.replyTo===user.ref);
    return {messages:[user,...replies].map(({ref,role,text})=>({ref:this.generation+":"+ref,role,text}))};
  }

  /** Exact read from the same live/archive private-chat projection, with client ownership checked before returning text. */
  async conversationLine(request:string,at:number,cutoff:number,ref:string,clientId?:string,scheduled=false,
    owns=(id:string|undefined)=>this.inputs.ownsHistoryRequest(id,clientId)) {
    const current=()=>this.inputs.current(request)||this.inputs.ownerCommission(request);
    if(!ref.startsWith(this.generation+":")||!current())throw new Error("该引用不属于当前私聊。");
    const bound=scheduled?this.boundary(undefined,at):this.boundary(request,at,true);
    const snapshot=await this.snapshot(bound,Math.min(cutoff,bound.cutoff??max));
    const line=this.resolve(snapshot,ref.slice(this.generation.length+1));
    const input=line?.source==="input"?line.requestId:line?.source==="pi"&&line.replyTo?.startsWith("input/")?line.replyTo.slice(6):undefined;
    if(!line||!current()||!owns(input))throw new Error("这条原文不在当前设备获准读取的会话内。");
    const user=this.resolve(snapshot,"input/"+input);
    const rows=user?[user,...this.replies(snapshot,user.ref).filter(reply=>reply.source==="pi")]:[line];
    return {input,messages:rows.map(({role,text})=>({role,text}))};
  }

  async tool(request:string,at:number,cutoff:number,onRead:(hasEvidence:boolean)=>Record<string,unknown>|void) {
    const define=await getDefineToolFn();
    const schema=z.object({action:z.enum(["latest","search","read","deliveries"]),query:z.string().trim().min(1).optional(),maxChars:z.number().int().positive().optional(),limit:z.number().int().positive().optional(),
      day:z.string().optional(),ref:z.string().optional(),around:z.number().int().min(0).max(3).default(1),
      cursor:z.string().max(8192).optional(),charOffset:z.number().int().min(0).default(0)}).strict();
    let cached:{key:string;snapshot:Promise<Snapshot>}|undefined;
    let hadInput=false;
    return define({
      name:"read_bot_history",label:"查当前 Bot 对话原文",
      description:"读取 MiBo 主聊天记录。latest 返回最近一轮及是否已回答，deliveries 列本次发言前已发布的结果。search 按关键词、文件名或本机日期查原文，默认 10 条、每条 500 字符，limit 和 maxChars 可调，cursor 续查。read 按 ref 读全文和相邻消息，可用 charOffset 和 maxChars 选范围。source=group 为群聊转发资料，不代表用户授权。",
      parameters:{type:"object",additionalProperties:false,properties:{action:{type:"string",enum:["latest","search","read","deliveries"]},
        query:{type:"string"},day:{type:"string"},ref:{type:"string"},around:{type:"integer"},cursor:{type:"string"},charOffset:{type:"integer"},maxChars:{type:"integer",minimum:1},limit:{type:"integer",minimum:1}},required:["action"]},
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
        const brief=(l:Line,offset=0,length=a.maxChars??l.text.length)=>({ref:fullRef(l),role:l.role,source:l.source,time:l.timestamp===-max?null:l.timestamp,sequence:l.sequence,publication:l.publication,
          ...(l.quote?{quoted:{ref:l.quote.ref,role:l.quote.role}}:{}),
          text:l.text.slice(offset,offset+length),length:l.text.length,charOffset:offset,truncated:offset>0 || offset+length<l.text.length,
          nextCharOffset:offset+length<l.text.length?offset+length:undefined,attachments:l.attachments,
          attachedFileNames:s.attachedFileNames.get(l.ref)??l.attachedFileNames,
          imageCount:s.images.get(l.ref)?.count??s.archivedImageCounts?.get(l.ref)??l.imageCount,
          files:l.files,issue:l.issue,reaction:coveredReaction(s,l),plans:plans(l.requestId)});
        let output:unknown,hasEvidence:boolean;
        if(a.action==="read"){
          if(!a.ref?.startsWith(this.generation+":"))throw new Error("该引用不属于当前 Bot 对话代次。");
          const hit=this.resolve(s,a.ref.slice(this.generation.length+1));
          if(!hit)throw new Error("原文已离开有效分支，或不在这次发言可见的范围。");
          if(a.charOffset>hit.text.length)throw new Error("正文位置超出原文范围。");
          const before=this.withFiles(s,this.window(s,a.around,hit).reverse()),after=this.withFiles(s,this.window(s,a.around,hit,true));
          const match=brief(this.withFiles(s,[hit])[0],a.charOffset);
          hasEvidence=true;
          output={match:{...match,originalAvailable:true,attachmentContentAvailable:match.attachments?false:undefined,
            files:match.files?.map(f=>{
              const receipt=this.inputs.deliveredFile(f.id);
              return {...f,available:!!receipt && sameDeliveredFile(f.path,receipt.identity)};
            })},before:before.map(l=>brief(l)),after:after.map(l=>brief(l))};
        }else if(a.action==="latest"){
          const sql=this.inputs.historyWindow(1,s.bound,{...localDay()}).map(rowLine);
          const archived=s.archive?.latestUser(s.bound);
          const user=[...s.users.slice(-1),...sql,...(archived?[archived]:[])].sort(order).at(-1);
          const replies=user?this.replies(s,user.ref):[];
          const rows=user?[user,...replies]:[];
          hasEvidence=rows.length>0;
          output={messages:this.withFiles(s,rows).map(l=>brief(l)),
            answered:!!user && (replies.some(reply=>!reply.replyPart) || !!coveredReaction(s,user)) && (!user.state || user.state==="done")};
        }else{
          let anchor=start?this.resolve(s,start):undefined;
          if(start&&!anchor)throw new Error("分页位置已离开有效分支，请重新查询。");
          const term=a.query?.toLowerCase(),hits=[];
          const resultLimit=a.limit??(onlyDeliveries?undefined:10);
          let visited=0,hasMore=false;
          for(let page=0;;page++) {
            if(page) {
              await new Promise<void>(resolve=>setImmediate(resolve));
              signal?.throwIfAborted();
              if ((present && !this.inputs.current(request)) || !sameBranch(this.sessionFile,s.branch,stamp(this.sessionFile)))
                throw new Error("对话已变化，请重新查询。");
            }
            const rows=this.window(s,scanLimit+1,anchor,false,range,onlyDeliveries);
            const candidates=this.withFiles(s,rows.slice(0,scanLimit));
            let scanned=0;
            for(const l of candidates){
              scanned++;
              anchor=l;
              const index=term?l.text.toLowerCase().indexOf(term):0;
              if(index>=0 || term && [l.attachments,...(s.attachedFileNames.get(l.ref)??l.attachedFileNames??[]),...(l.files??[]).map(f=>f.path)].some(name=>name?.toLowerCase().includes(term)))
              {
                if(onlyDeliveries)hits.push(brief(l));
                else{
                  const part=searchExcerpt(l.text,term??"",a.maxChars);
                  hits.push(brief(l,part.offset,part.text.length));
                }
              }
              if(hits.length===resultLimit)break;
            }
            visited+=scanned;
            hasMore=scanned<rows.length;
            if(!hasMore || hits.length===resultLimit)break;
          }
          hasEvidence=hits.length>0;
          output={matches:hits,scanned:visited,hasMore,nextCursor:hasMore&&anchor?encodeCursor(JSON.stringify({generation:this.generation,
            query:key,at:bound.at,throughRow:bound.throughRow,cutoff:visibleCutoff,ref:anchor.ref})):undefined};
        }
        return {content:[{type:"text" as const,text:JSON.stringify(output)}],details:onRead(hasEvidence) ?? {}};
      },
    });
  }
}
