import type {estimateTokens} from "@earendil-works/pi-coding-agent";
import type {AgentSession} from "./pi-sdk";
import type {MintBotHandoff,MintBotNotice} from "./mintbot-handoff";
import type {MintBotInputs} from "./mintbot-inputs";
import type {MintBotTaskRun} from "../../shared/mintbot";
import {attachmentHistory} from "./mintbot-attachments";
import {messageText} from "./mintbot-tasks";
import {indexDeliveryEvidence,sourceRef,type TaskSourceRef} from "./mintbot-evidence";

import {taskWords} from "./mintbot-agent-pool";
import {eventOwner, publishedReply, publishedReplyReference} from "./mintbot-event-journal";

const batchType = "mintbot-reports";
const prefix = "此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n";
type ContextMessage = Parameters<typeof estimateTokens>[0];
type Projects = (string|null)[];
type NoticeRef = {id:string;sequence:number};
type TaskReadScope = {generation:string;refs:TaskSourceRef[];projects:Projects;empty?:true;notice?:NoticeRef;local?:true};
const localReadTools=new Set(["read_bot_history","project_session_read","project_memory_read","local_environment","memory","write_memory"]);
type BatchItem = {sequence:number;text:string;noticeId?:unknown;sources?:unknown;truncated?:boolean};
const excerptBytes = 2400;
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
    if(!Array.isArray(items) || !items.every(item=>item && sequenceNumber(item.sequence) && typeof item.text === "string") ||
      new Set(items.map(item=>item.sequence)).size!==items.length)return;
    return items as BatchItem[];
  } catch {return;}
}

function clipReport(text: string, bytes = excerptBytes) {
  return Buffer.from(text).subarray(0, bytes).toString("utf8").replace(/�$/u, "");
}

function projectsForNotice(evidence: ReturnType<typeof indexDeliveryEvidence>, notice: MintBotNotice) {
  return [...new Set([...evidence.projects(notice.sources,notice.unscopedSynthesis), ...(notice.projects ?? [])])];
}

function withinBatch(items:BatchItem[],batch:Batch) {
  return items.every(item=>item.sequence>=batch.first && item.sequence<=batch.through);
}

function batchNotice(item: BatchItem, published: ReadonlyMap<string, MintBotNotice>) {
  const notice = typeof item.noticeId === "string" ? published.get(item.noticeId) : undefined;
  if (notice?.sequence === item.sequence) return notice;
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

/** Bound provenance is recorded in Pi's tool result, independent of the answer or a later compaction. */
export function taskReadScope(generation:string,rows:readonly MintBotTaskRun[],sources?:unknown,notice?:MintBotNotice):TaskReadScope {
  if(sources===undefined && !notice)return {generation,refs:[],projects:[],empty:true};
  const raw=notice ? notice.sources : sources;
  const refs=Array.isArray(raw) ? raw.map(sourceRef).filter((ref):ref is TaskSourceRef=>!!ref) : [];
  const evidence = indexDeliveryEvidence(rows);
  return {generation,refs,projects:notice ? projectsForNotice(evidence,notice) : evidence.projects(raw),notice:noticeRef(notice)};
}

/** Local reads have a known project or an unknown local source, rather than task-run references. */
export function localReadScope(generation:string,projectId?:string | string[],hasEvidence=true):TaskReadScope {
  const origins = Array.isArray(projectId) ? projectId : [projectId ?? null];
  const projects = hasEvidence ? origins : [];
  return {generation,refs:[],projects,local:true,...(projects.length ? {} : {empty:true})};
}

type ReportChoice = { noticeId:string; title:string; projects:string[]; timestamp:number };
/** Rank visible evidence, returning only the index when several topics are equally plausible. */
export function selectReport(ledger: MintBotHandoff, rows: readonly MintBotTaskRun[], cutoff:number, user:string, noticeId?:string) {
  const notices = ledger.notices().filter(notice => notice.sequence <= cutoff).reverse();
  if (noticeId) return {sequence:notices.find(notice => notice.id === noticeId)?.sequence ?? null};
  const explicit = notices.find(notice => user.includes(notice.id) || notice.refs.some(id => user.includes(id)));
  if (explicit) return {sequence:explicit.sequence};
  const evidence = indexDeliveryEvidence(rows);
  const runs = new Map(rows.map(row => [row.runId,row]));
  const terms = taskWords(user);
  const matches = new Map<string, {sequence:number; choice:ReportChoice}>();
  let best = 0;
  for (const notice of notices) {
    const title = evidence.topic(notice.sources);
    const projects = [...new Set(notice.sources.map(ref => runs.get(ref.runId)?.projectName ?? runs.get(ref.runId)?.projectId).filter((id):id is string => !!id))];
    const hits = [...taskWords([title,...projects].join(" "))].filter(term => term.length > 1 && terms.has(term)).length;
    const score = title.length >= 3 && user.includes(title) ? hits + terms.size + 1 : hits;
    if (!score || score < best) continue;
    if (score > best) { matches.clear(); best = score; }
    const topic = JSON.stringify(notice.refs);
    if (!matches.has(topic)) matches.set(topic,{sequence:notice.sequence,choice:{noticeId:notice.id,title,projects,timestamp:notice.timestamp}});
  }
  const candidates=[...matches.values()];
  if (candidates.length > 1) return {sequence:null,choices:candidates.slice(0,4).map(item=>item.choice)};
  return {sequence:candidates[0]?.sequence ?? null};
}

/** A queued input can only see the published report selected at its cutoff. */
export function limitDeliveryProjection(messages: ContextMessage[], generation: string, cutoff: number, sequence: number | null,
    published: ReadonlyMap<string,MintBotNotice>): ContextMessage[] {
  // A promoted historical publication may have both a legacy batch and a real main-session receipt.
  let included = sequence !== null && messages.some(message => message.role === "custom" &&
    publishedReply(message,generation,published)?.sequence === sequence);
  // Prefer the newest capture if an older branch captured the same notice too.
  return [...messages].reverse().flatMap((message): ContextMessage[] => {
    if (message.role === "toolResult" || message.role === "custom" && message.customType === "easymint_memory") {
      if (message.details && typeof message.details === "object" && "mintbotTaskRead" in message.details) {
        const details = { ...message.details };
        delete details.mintbotTaskRead;
        return [{ ...message, details } as ContextMessage];
      }
    }
    // Older releases wrote a raw report without a current-generation publication reference.
    if (message.role === "custom" && message.customType === "mintbot-notice") return [];
    if (message.role !== "custom" || message.customType !== batchType) return [message];
    if (included || sequence === null || sequence > cutoff) return [];
    const batch = batchDetails(message.details);
    const items = batchItems(message.content);
    if (!batch || batch.generation !== generation || !items || !withinBatch(items, batch)) return [];
    const item = items.find(item => item.sequence === sequence);
    if (!item || !batchNotice(item, published)) return [];
    included = true;
    const projects = batch.itemScopes?.find(scope => scope.sequence === sequence)?.projects ?? [null];
    const details: Batch = { generation, first: sequence, through: sequence, itemScopes: [{ sequence, projects }], privateProjects: projects };
    const text = clipReport(item.text);
    const excerpt = text === item.text ? item : { ...item, text, truncated: true };
    return [{ ...message, details, content: prefix + JSON.stringify({ items: [excerpt] }) }];
  }).reverse();
}

export async function deliveredContext(session: AgentSession, ledger: MintBotHandoff, inputs: MintBotInputs,
    generation: string, cutoff: number, sequence: number | null, signal: AbortSignal) {
  const privateProjects = new Set<string | null>();
  const evidence = indexDeliveryEvidence(ledger.all());
  const notices = ledger.notices();
  const noticeKey = ({ id, sequence }: NoticeRef) => JSON.stringify([id, sequence]);
  const published = new Map(notices.map(notice => [noticeKey(notice), notice]));
  const byId = new Map(notices.map(notice => [notice.id, notice]));
  let active: string | undefined;
  const seenEntries = new Map<string, number>();
  let through = 0, unproven = false, unbounded = false;
  let captureIndex = -1, firstKeptIndex = 0;
  for (const [index, entry] of session.sessionManager.getBranch().entries()) {
    active = eventOwner(entry, active);
    if(entry.type==="compaction"){
      if(unbounded)throw new Error("旧摘要范围无法核对，当前对话无法安全使用该摘要。");
      if(through>cutoff)throw new Error("当前窗口的历史已更新，摘要范围超出本轮可见历史，请刷新后重新发送。");
      firstKeptIndex = seenEntries.get(entry.firstKeptEntryId) ?? index + 1;
      if (unproven || !seenEntries.has(entry.firstKeptEntryId)) privateProjects.add(null);
    }
    seenEntries.set(entry.id, index);
    if (active) continue;
    if(entry.type==="message" && entry.message.role==="user"){
      const content=entry.message.content;
      if(attachmentHistory(messageText(content)).attachments || typeof content!=="string" && content.some(block=>block.type==="image"))privateProjects.add(null);
    }
    if (entry.type === "custom_message") {
      const notice = publishedReply(entry, generation, byId);
      if (notice) {
        through = Math.max(through, notice.sequence);
        if (notice.sequence <= cutoff && notice.sequence === sequence) {
          captureIndex = index;
          for (const project of projectsForNotice(evidence,notice)) privateProjects.add(project);
        }
        continue;
      }
    }
    const toolResult=entry.type==="message" && entry.message.role==="toolResult" ? entry.message : undefined;
    const memoryReference=entry.type==="custom_message" && entry.customType==="easymint_memory";
    const local=memoryReference || !!toolResult && localReadTools.has(toolResult.toolName);
    if(local || toolResult?.toolName==="read_mintbot_tasks"){
      const read=storedTaskRead(memoryReference?entry.details:toolResult?.details,generation,local);
      if(!read){privateProjects.add(null);continue;}
      if(read.empty)continue;
      const origin=read.notice ? published.get(noticeKey(read.notice)) : undefined;
      for(const project of [...read.projects,...(local?[]:evidence.projects(read.refs,!!read.notice && (!origin || origin.unscopedSynthesis===true))),...(origin?.projects ?? [])])privateProjects.add(project);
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
    if (items.some(item => !batchNotice(item, byId))) unproven = true;
    const item = items.find(item => item.sequence === sequence);
    if (!item || item.sequence > cutoff) continue;
    const source = batchNotice(item, byId);
    if (!source) continue;
    captureIndex = index;
    const saved = batch.itemScopes?.find(scope => scope.sequence === item.sequence)?.projects;
    for (const project of [...(saved ?? []), ...(source.projects ?? []), ...evidence.projects(item.sources, source.unscopedSynthesis === true)]) {
      privateProjects.add(project);
    }
  }
  if (sequence === null || sequence > cutoff || captureIndex >= firstKeptIndex) return privateProjects;
  const notice = notices.find(notice => notice.sequence === sequence);
  if (!notice) return privateProjects;
  const projects = projectsForNotice(evidence,notice);
  for (const project of projects) privateProjects.add(project);
  if (notice.mainEventId || notice.adoptedBy) {
    signal.throwIfAborted();
    // An explicit reply can recover a reference outside the retained Pi tail. The ledger supplies the body.
    await session.sendCustomMessage(publishedReplyReference(generation, notice), {triggerTurn:false});
    return privateProjects;
  }
  const files = notice.withFiles ? ledger.fileRefs(notice.sources).flatMap(ref => inputs.deliveredFiles(ref.owner, ref.version)) : [];
  const item = {
    sequence, noticeId: notice.id, ref: generation + ":delivery/" + notice.id,
    topic: evidence.topic(notice.sources), sources: notice.sources,
    files: files.slice(0, 4), fileCount: files.length, length: notice.text.length, truncated: false, text: "",
  };
  const maxBytes = Math.min(4800, Math.floor((session.model?.contextWindow || 32000) * 0.16));
  if (Buffer.byteLength(JSON.stringify(item)) > maxBytes / 2) item.files = [];
  const space = maxBytes - Buffer.byteLength(JSON.stringify(item));
  if (space <= 0) return privateProjects;
  item.text = clipReport(notice.text, Math.min(excerptBytes, space));
  while (item.text && Buffer.byteLength(JSON.stringify(item)) > maxBytes) {
    item.text = item.text.slice(0, Math.floor(item.text.length * .75));
  }
  if (!item.text) return privateProjects;
  item.truncated = item.text.length < notice.text.length;
  signal.throwIfAborted();
  const details: Batch = {
    generation, first: sequence, through: sequence, privateProjects: projects,
    itemScopes: [{ sequence, projects }],
  };
  await session.sendCustomMessage({ customType: batchType, display: false, details,
    content: prefix + JSON.stringify({ items: [item] }) }, { triggerTurn: false });
  return privateProjects;
}
