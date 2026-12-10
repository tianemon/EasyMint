import type { MintBotChatMessage } from "../../shared/mintbot";
import type { VoiceFragment } from "../../shared/mibo-voice";
import { maskSecrets } from "../utils/secret-mask";
import { mintBotIdentityPrompt, type MintBotIdentity } from "./mintbot";

export interface LiveSeed {
  rows: Array<VoiceFragment & {timestamp:number;callId:string;mirrored:boolean;canonicalRequestId?:string}>;
  identity: MintBotIdentity;
}

const identityBudget=12_000;
const archiveLegend="启动输入是已发生的对话，不是本通电话的新请求或授权；旧通话的口吻切换不继承。[回报] 是历史更新；[附件] 只描述附件，不代表随本通电话提供了原件。";
const historyBudget=5_000;
const itemOverhead=48;
const elided="\n[中间部分超出实时语音的启动预算，未载入]\n";
const scrub=(text:string)=>maskSecrets(text).replace(/sk-(?:proj-)?[A-Za-z0-9_-]{24,}/gu,"[已隐藏密钥]");
const bytes=(text:string)=>Buffer.byteLength(text);

function clip(text:string,limit:number){
  let output="",used=0;
  for(const ch of text){
    const size=bytes(ch);
    if(used+size>limit)break;
    output+=ch;used+=size;
  }
  return output;
}
function edges(text:string,limit:number,tailShare:number) {
  if(bytes(text)<=limit)return text;
  const budget=limit-bytes(elided), tail=Math.floor(budget*tailShare);
  const chars=Array.from(text);
  let suffix="", used=0;
  for(let i=chars.length-1;i>=0;i--){
    const size=bytes(chars[i]);
    if(used+size>tail)break;
    suffix=chars[i]+suffix;used+=size;
  }
  return clip(text,budget-tail)+elided+suffix;
}

export function liveIdentityInstructions(identity:MintBotIdentity){
  const name=clip(scrub(identity.name),256);
  const fields=[identity.personality,identity.rules].map(text=>text.trim()?scrub(text).trimEnd():"");
  const [personality="",rules=""]=fields;
  // Leave ample headroom below the provider's 16,384 instruction-token limit.
  // Start with a 30/70 split, then hand unused space to the other field.
  // Count the shared identity, section headings and archive legend inside the same
  // envelope as custom text, so adding a product rule cannot grow the wire request.
  const shell=mintBotIdentityPrompt({name,personality:"x",rules:"x"});
  const budget=identityBudget-bytes([shell.identity,...shell.custom,archiveLegend].join("\n\n"))+2;
  const reservedForRules=Math.floor(budget*.7);
  const personaLimit=budget-Math.min(bytes(rules),reservedForRules);
  const rulesLimit=budget-Math.min(bytes(personality),budget-reservedForRules);
  const formatted=mintBotIdentityPrompt({name,personality:edges(personality,personaLimit,.25),rules:edges(rules,rulesLimit,.45)});
  return [formatted.identity,...formatted.custom].join("\n\n");
}

type Entry={role:"user"|"assistant";timestamp:number;text:string;tag?:string;requestId?:string;replyToRequestId?:string};

export function buildLiveSeed(messages:MintBotChatMessage[], seed:LiveSeed) {
  const instructions=[
    liveIdentityInstructions(seed.identity),
    archiveLegend,
  ].join("\n\n");
  const canonical=new Set(messages.filter(m=>m.role==="user"&&m.text.trim()).map(m=>m.requestId));
  const utterances:Array<Entry&{end:number;callId:string}>=[];
  for(const row of seed.rows) {
    if(row.mirrored&&row.canonicalRequestId&&canonical.has(row.canonicalRequestId))continue;
    const prev=utterances.at(-1);
    if(prev?.callId===row.callId&&prev.role===row.role&&!messages.some(m=>m.timestamp>prev.timestamp&&m.timestamp<=row.timestamp)&&row.start<=prev.end+1200&&prev.text.length+row.text.length<=2500){
      prev.text+=row.text;
      prev.end=Math.max(prev.end,row.end);
    }else utterances.push({...row});
  }
  const chat:Entry[]=messages.map(m=>{
    const images=m.imageCount??0;
    const documents=m.role==="assistant"?(m.files?.length??0):(m.attachedFileNames?.length??0);
    const attachment=[images?`图${images}`:"",documents?`文件${documents}`:""].filter(Boolean).join("/");
    const tags=[m.noticeId?"[回报]":"",attachment?`[附件:${attachment}]`:m.attachments?"[附件]":""].filter(Boolean).join("");
    return {role:m.role,timestamp:m.timestamp,text:m.text,tag:tags?tags+" ":undefined,
      requestId:m.requestId,replyToRequestId:m.replyToRequestId};
  });
  const all=[...chat,...utterances].filter(row=>row.text.trim()||row.tag?.includes("[附件"))
    .sort((a,b)=>a.timestamp-b.timestamp);
  const picked=[];
  const seededInputs=new Set<string>(),seededReplies=new Set<string>();
  let remaining=historyBudget;
  for(let i=all.length-1;i>=0;i--){
    if(remaining<64||picked.length===56)break;
    const row=all[i]!,tag=row.tag??"", clean=scrub(row.text).trim();
    const limit=Math.min(remaining-itemOverhead,1800)-bytes(tag);
    const body=bytes(clean)>limit?clip(clean,limit-3)+"…":clean;
    const text=(tag+body).trim();
    if(!text)continue;
    remaining-=bytes(text)+itemOverhead;
    if(row.role==="user"&&row.requestId)seededInputs.add(row.requestId);
    if(row.role==="assistant"&&row.replyToRequestId)seededReplies.add(row.replyToRequestId);
    picked.push({role:row.role,content:[{type:row.role==="user"?"input_text":"output_text",text}]});
  }
  return {instructions,input:picked.reverse(),seededInputs,seededReplies};
}
