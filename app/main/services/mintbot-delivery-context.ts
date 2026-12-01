import type {estimateTokens} from "@earendil-works/pi-coding-agent";
import type {AgentSession} from "./pi-sdk";
import type {MintBotHandoff,MintBotNotice} from "./mintbot-handoff";
import type {MintBotInputs} from "./mintbot-inputs";
import type {MintBotTaskRun} from "../../shared/mintbot";
import {attachmentHistory} from "./mintbot-attachments";
import {messageText} from "./mintbot-tasks";

const batchType = "mintbot-reports";
const prefix = "此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n";
type ContextMessage = Parameters<typeof estimateTokens>[0];
type Projects = (string|null)[];
type SourceRef = {id:string;runId:string;version:number};
type NoticeRef = {id:string;sequence:number};
type TaskReadScope = {generation:string;refs:SourceRef[];projects:Projects;empty?:true;notice?:NoticeRef;local?:true};
const localReadTools=new Set(["read_bot_history","project_session_read","local_environment","memory"]);
type BatchItem = {sequence:number;noticeId?:unknown;sources?:unknown};
type ItemScope = {sequence:number;projects:Projects};
interface Batch {
  generation: string;
  first: number;
  through: number;
  privateProjects: Projects;
  itemScopes?: ItemScope[];
}

const sequenceNumber = (value:unknown):value is number => Number.isSafeInteger(value) && (value as number)>0;
const projectList = (value:unknown):value is Projects => Array.isArray(value) && value.every(item=>item===null || typeof item==="string" && item.length>0);

function batchDetails(data:unknown): Batch | undefined {
  if (typeof data !== "object" || !data) return;
  const {generation,first,through,privateProjects,itemScopes} = data as Partial<Batch>;
  if (typeof generation!=="string" || !sequenceNumber(first) || !sequenceNumber(through) || through<first || !projectList(privateProjects)) return;
  const scopes = Array.isArray(itemScopes) && itemScopes.every(item=>item && sequenceNumber(item.sequence) && item.sequence>=first && item.sequence<=through && projectList(item.projects))
    && new Set(itemScopes.map(item=>item.sequence)).size===itemScopes.length ? itemScopes : undefined;
  return {generation,first,through,privateProjects,...(scopes?{itemScopes:scopes}:{})};
}

function batchItems(content:unknown) {
  if(typeof content!=="string" || !content.startsWith(prefix))return;
  try {
    const {items} = JSON.parse(content.slice(prefix.length));
    if(!Array.isArray(items) || !items.every(item=>item && sequenceNumber(item.sequence)) ||
      new Set(items.map(item=>item.sequence)).size!==items.length)return;
    return items as BatchItem[];
  } catch {return;}
}

function withinBatch(items:BatchItem[],batch:Batch) {
  return items.every(item=>item.sequence>=batch.first && item.sequence<=batch.through);
}

function sourceRef(value:unknown):SourceRef|undefined {
  if(!value || typeof value!=="object")return;
  const {id,runId,version}=value as Partial<SourceRef>;
  if(typeof id==="string" && id && typeof runId==="string" && runId && sequenceNumber(version))return {id,runId,version};
}

function noticeRef(value:unknown):NoticeRef|undefined {
  if(!value || typeof value!=="object")return;
  const {id,sequence}=value as Partial<NoticeRef>;
  if(typeof id==="string" && id && sequenceNumber(sequence))return {id,sequence};
}

function storedTaskRead(details:unknown,generation:string,local:boolean):TaskReadScope|undefined {
  if(!details || typeof details!=="object")return;
  const read=(details as {mintbotTaskRead?:Partial<TaskReadScope>}).mintbotTaskRead;
  if(!read || read.generation!==generation || !Array.isArray(read.refs) || !read.refs.every(ref=>sourceRef(ref)) || !projectList(read.projects))return;
  if(read.empty!==undefined && (read.empty!==true || read.refs.length || read.projects.length || read.notice))return;
  if(local ? read.local!==true || read.refs.length || read.notice || (!read.empty&&!read.projects.length) : read.local!==undefined)return;
  if(read.notice!==undefined && !noticeRef(read.notice))return;
  return {generation,refs:read.refs,projects:read.projects,empty:read.empty,notice:read.notice,local:read.local};
}

/** A receipt identifies the original run, and its journal may include other runs or a forked ancestor. */
export function indexDeliveryEvidence(rows:readonly MintBotTaskRun[]) {
  const runs=new Map<string,MintBotTaskRun|undefined>(),journals=new Map<string,MintBotTaskRun[]>();
  for(const row of rows){
    runs.set(row.runId,runs.has(row.runId)?undefined:row);
    const journal=row.agentId || row.runId;
    const members=journals.get(journal) ?? [];
    members.push(row);journals.set(journal,members);
  }
  function runFor(reference:unknown) {
    const source=sourceRef(reference);
    if(!source)return;
    const run=runs.get(source.runId);
    return run?.id===source.id?run:undefined;
  }
  function projects(sources:unknown,untracked=false): Projects {
      if(!Array.isArray(sources) || !sources.length)return [null];
      const affected=new Set<string|null>(), seen=new Set<MintBotTaskRun>(), scanned=new Set<string>();
      if(untracked)affected.add(null);
      const pending=sources.map(runFor);
      for(let i=0;i<pending.length;i++){
        const run=pending[i];
        if(!run){affected.add(null);continue;}
        if(seen.has(run))continue;
        seen.add(run);
        const knownProject=typeof run.projectId==="string" && run.projectId ? run.projectId : null;
        if(run.kind==="parent" || run.researchScope==="isolated" || run.kind==="research" && !run.agentId)affected.add(null);
        else if(run.kind!=="research" || run.researchScope!=="public" || run.workspace)affected.add(knownProject);
        if(run.parentRunId)pending.push(runs.get(run.parentRunId));
        const journal=run.agentId || run.runId;
        if(!scanned.has(journal)){
          scanned.add(journal);
          for(const member of journals.get(journal) ?? [])pending.push(member);
        }
      }
      return [...affected];
  }
  return {
    topic(sources:unknown):string {
      return Array.isArray(sources)?sources.map(ref=>runFor(ref)?.title).filter(Boolean).join("、").slice(0,240):"";
    },
    projects,
    forRun(task:MintBotTaskRun) {
      return projects([{id:task.id,runId:task.runId,version:task.scopeVersion ?? 1}]);
    },
  };
}

/** Bound provenance is recorded in Pi's tool result, independent of the answer or a later compaction. */
export function taskReadScope(generation:string,rows:readonly MintBotTaskRun[],sources?:unknown,notice?:MintBotNotice):TaskReadScope {
  if(sources===undefined && !notice)return {generation,refs:[],projects:[],empty:true};
  const raw=notice ? notice.sources : sources;
  const refs=Array.isArray(raw) ? raw.map(sourceRef).filter((ref):ref is SourceRef=>!!ref) : [];
  return {generation,refs,projects:indexDeliveryEvidence(rows).projects(raw,notice?.unscopedSynthesis),notice:noticeRef(notice)};
}

/** Local reads have a known project or an unknown local source, rather than task-run references. */
export function localReadScope(generation:string,projectId?:string,hasEvidence=true):TaskReadScope {
  return {generation,refs:[],projects:hasEvidence?[projectId ?? null]:[],local:true,...(hasEvidence?{}:{empty:true})};
}

/** A delayed client may have seen only a prefix of a batch that a previous input saw in full. */
export function limitDeliveryProjection(messages:ContextMessage[],generation:string,cutoff:number):ContextMessage[] {
  return messages.flatMap((message): ContextMessage[] => {
    if (message.role==="toolResult" || message.role==="custom" && message.customType==="easymint_memory") {
      if (message.details && typeof message.details==="object" && "mintbotTaskRead" in message.details) {
        const details={...message.details};
        delete details.mintbotTaskRead;
        return [{...message,details} as ContextMessage];
      }
    }
    if (message.role!=="custom" || message.customType!==batchType) return [message];
    const batch=batchDetails(message.details);
    if (!batch || batch.generation!==generation || batch.first>cutoff) return [];
    const valid=batchItems(message.content);
    if(!valid || !withinBatch(valid,batch))return [];
    if (batch.through<=cutoff) return [message];
    const items=valid.filter(item=>item.sequence<=cutoff);
    const retained=new Set(items.map(item=>item.sequence));
    const known=new Map(batch.itemScopes?.map(item=>[item.sequence,item.projects]));
    const itemScopes=[...retained].map(sequence=>({sequence,projects:known.get(sequence) ?? [null]}));
    return [{...message,details:{...batch,through:cutoff,itemScopes,privateProjects:[...new Set(itemScopes.flatMap(item=>item.projects))]},
      content:prefix+JSON.stringify({first:batch.first,through:cutoff,items})}];
  });
}

export async function deliveredContext(session:AgentSession,ledger:MintBotHandoff,inputs:MintBotInputs,
    generation:string,cutoff:number,user:string,signal:AbortSignal) {
  const privateProjects=new Set<string|null>();
  const evidence=indexDeliveryEvidence(ledger.all());
  const notices=ledger.notices();
  const noticeKey=({id,sequence}:NoticeRef)=>JSON.stringify([id,sequence]);
  const published=new Map(notices.map(notice=>[noticeKey(notice),notice]));
  const ranges:Array<{first:number;through:number}>=[],seenEntries=new Set<string>();
  let through=0,unproven=false,unbounded=false;
  for (const entry of session.sessionManager.getBranch()) {
    if(entry.type==="compaction"){
      if(unbounded)throw new Error("旧摘要范围无法核对，当前对话无法安全使用该摘要。");
      if(through>cutoff)throw new Error("当前窗口的历史已更新，摘要范围超出本轮可见历史，请刷新后重新发送。");
      if(unproven || !seenEntries.has(entry.firstKeptEntryId))privateProjects.add(null);
    }
    seenEntries.add(entry.id);
    if(entry.type==="message" && entry.message.role==="user"){
      const content=entry.message.content;
      if(attachmentHistory(messageText(content)).attachments || typeof content!=="string" && content.some(block=>block.type==="image"))privateProjects.add(null);
    }
    const toolResult=entry.type==="message" && entry.message.role==="toolResult" ? entry.message : undefined;
    const memoryReference=entry.type==="custom_message" && entry.customType==="easymint_memory";
    const local=memoryReference || !!toolResult && localReadTools.has(toolResult.toolName);
    if(local || toolResult?.toolName==="read_mintbot_tasks"){
      const read=storedTaskRead(memoryReference?entry.details:toolResult?.details,generation,local);
      if(!read){privateProjects.add(null);continue;}
      if(read.empty)continue;
      const origin=read.notice ? published.get(noticeKey(read.notice)) : undefined;
      for(const project of [...read.projects,...(local?[]:evidence.projects(read.refs,!!read.notice && (!origin || origin.unscopedSynthesis===true)))])privateProjects.add(project);
      continue;
    }
    if (entry.type!=="custom_message" || entry.customType!==batchType) continue;
    const batch=batchDetails(entry.details);
    const items=batchItems(entry.content);
    if(!batch || batch.generation!==generation || !items || !withinBatch(items,batch)){
      // Current projection removes this row. An older compactor may have seen its actual body.
      unproven=true;
      if(!items)unbounded=true;
      else for(const item of items)through=Math.max(through,item.sequence);
      continue;
    }
    through=Math.max(through,batch.through);
    ranges.push(batch);
    if(batch.first>cutoff)continue;
    const captured=new Map(batch.itemScopes?.map(item=>[item.sequence,item.projects]));
    for(const item of items)if(item.sequence<=cutoff){
      const saved=captured.get(item.sequence);
      const source=typeof item.noticeId==="string" ? published.get(noticeKey({id:item.noticeId,sequence:item.sequence})) : undefined;
      const untracked=source?.unscopedSynthesis===true || (!source && saved===undefined);
      for(const project of [...(saved ?? []),...evidence.projects(item.sources,untracked)])privateProjects.add(project);
    }
  }
  ranges.sort((a,b)=>a.first-b.first);
  let range=0;
  const backlog=notices.filter(notice=>{
    if(notice.sequence>cutoff)return false;
    while(range<ranges.length && ranges[range]!.through<notice.sequence)range++;
    return range===ranges.length || ranges[range]!.first>notice.sequence;
  });
  if (!backlog.length) return privateProjects;
  const ranked=backlog.map(notice=>{
    const topic=evidence.topic(notice.sources);
    return {notice,topic,mentioned:!!topic && user.includes(topic)};
  }).sort((a,b)=>Number(b.mentioned)-Number(a.mentioned) || b.notice.sequence-a.notice.sequence);
  const maxBytes=Math.max(64,Math.min(16000,Math.floor((session.model?.contextWindow || 32000)*0.16)));
  let left=maxBytes;
  const items=[];
  const itemScopes:ItemScope[]=[];
  for(const {notice,topic} of ranked){
    if(left<192)break;
    const files=notice.withFiles?notice.sources.flatMap(ref=>inputs.deliveredFiles(ref.runId,ref.version)):[];
    const item={sequence:notice.sequence,noticeId:notice.id,ref:generation+":delivery/"+notice.id,topic,
      sources:notice.sources,files:files.slice(0,8),fileCount:files.length,length:notice.text.length,truncated:false,text:""};
    let space=left-Buffer.byteLength(JSON.stringify(item))-1;
    if(space<=0 && item.files.length){item.files=[];space=left-Buffer.byteLength(JSON.stringify(item))-1;}
    if(space<=0)continue;
    item.text=Buffer.from(notice.text).subarray(0,Math.min(8000,space)).toString("utf8").replace(/�$/u,"");
    item.truncated=item.text.length<notice.text.length;
    // JSON escaping can expand dense code or quoted evidence; account for the actual serialized form.
    while(item.text.length && Buffer.byteLength(JSON.stringify(item))>left){
      item.text=item.text.slice(0,Math.floor(item.text.length*.75));item.truncated=true;
    }
    if (!item.text.length)continue;
    left-=Buffer.byteLength(JSON.stringify(item))+1;
    items.push(item);
    itemScopes.push({sequence:notice.sequence,projects:evidence.projects(notice.sources,notice.unscopedSynthesis)});
  }
  signal.throwIfAborted();
  const details:Batch={generation,first:backlog[0].sequence,through:cutoff,itemScopes,privateProjects:[...new Set(itemScopes.flatMap(item=>item.projects))]};
  await session.sendCustomMessage({customType:batchType,display:false,details,
    content:prefix+JSON.stringify({first:details.first,through:cutoff,total:backlog.length,
      items:items.sort((a,b)=>a.sequence-b.sequence)})},{triggerTurn:false});
  for(const id of details.privateProjects)privateProjects.add(id);
  return privateProjects;
}
