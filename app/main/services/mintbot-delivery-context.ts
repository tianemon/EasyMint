import type {estimateTokens} from "@earendil-works/pi-coding-agent";
import type {AgentSession} from "./pi-sdk";
import type {MintBotHandoff} from "./mintbot-handoff";
import type {MintBotInputs} from "./mintbot-inputs";
import type {MintBotTaskRun} from "../../shared/mintbot";

const batchType = "mintbot-reports";
const prefix = "此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n";
type ContextMessage = Parameters<typeof estimateTokens>[0];
type Projects = (string|null)[];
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

function batchItems(content:unknown,batch:Batch) {
  if(typeof content!=="string" || !content.startsWith(prefix))return;
  try {
    const {items} = JSON.parse(content.slice(prefix.length));
    if(!Array.isArray(items) || !items.every(item=>item && sequenceNumber(item.sequence) && item.sequence>=batch.first && item.sequence<=batch.through) ||
      new Set(items.map(item=>item.sequence)).size!==items.length)return;
    return items as Array<{sequence:number;sources?:unknown}>;
  } catch {return;}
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
    if(!reference || typeof reference!=="object")return;
    const {id,runId,version}=reference as {id?:unknown;runId?:unknown;version?:unknown};
    if(typeof id!=="string" || !id || typeof runId!=="string" || !runId || !sequenceNumber(version))return;
    const run=runs.get(runId);
    return run?.id===id?run:undefined;
  }
  return {
    topic(sources:unknown):string {
      return Array.isArray(sources)?sources.map(ref=>runFor(ref)?.title).filter(Boolean).join("、").slice(0,240):"";
    },
    projects(sources:unknown): Projects {
      if(!Array.isArray(sources) || !sources.length)return [null];
      const affected=new Set<string|null>(), seen=new Set<MintBotTaskRun>(), scanned=new Set<string>();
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
    },
  };
}

/** A delayed client may have seen only a prefix of a batch that a previous input saw in full. */
export function limitDeliveryProjection(messages:ContextMessage[],generation:string,cutoff:number):ContextMessage[] {
  return messages.flatMap((message): ContextMessage[] => {
    if (message.role!=="custom" || message.customType!==batchType) return [message];
    const batch=batchDetails(message.details);
    if (!batch || batch.generation!==generation || batch.first>cutoff) return [];
    if (batch.through<=cutoff) return [message];
    const items=batchItems(message.content,batch)?.filter(item=>item.sequence<=cutoff);
    if(!items)return [];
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
  let through=0;
  for (const entry of session.sessionManager.getBranch()) {
    if (entry.type==="compaction" && through>cutoff) throw new Error("当前窗口的历史已更新，请刷新后重新发送。");
    if (entry.type!=="custom_message" || entry.customType!==batchType) continue;
    const batch=batchDetails(entry.details);
    if (batch?.generation===generation) {
      through=Math.max(through,batch.through);
      if(batch.first>cutoff)continue;
      const items=batchItems(entry.content,batch);
      if(!items){
        // A full older message can be visible even when original provenance cannot be recovered.
        if(batch.through<=cutoff)privateProjects.add(null);
        continue;
      }
      const captured=new Map(batch.itemScopes?.map(item=>[item.sequence,item.projects]));
      for(const item of items)if(item.sequence<=cutoff){
        for(const project of [...(captured.get(item.sequence) ?? []),...evidence.projects(item.sources)])privateProjects.add(project);
      }
    }
  }
  const backlog=ledger.notices().filter(n=>n.sequence>through && n.sequence<=cutoff);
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
    itemScopes.push({sequence:notice.sequence,projects:evidence.projects(notice.sources)});
  }
  signal.throwIfAborted();
  const details:Batch={generation,first:backlog[0].sequence,through:cutoff,itemScopes,privateProjects:[...new Set(itemScopes.flatMap(item=>item.projects))]};
  await session.sendCustomMessage({customType:batchType,display:false,details,
    content:prefix+JSON.stringify({first:details.first,through:cutoff,total:backlog.length,
      items:items.sort((a,b)=>a.sequence-b.sequence)})},{triggerTurn:false});
  for(const id of details.privateProjects)privateProjects.add(id);
  return privateProjects;
}
