import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { SessionManager } from "./pi-sdk";
import type { mintBotProfileSections } from "./mintbot";

type Personalization = {
  profile: ReturnType<typeof mintBotProfileSections>;
  change?: string;
  growthScope?: string;
};

/** Provide domain data once at the SDK's run boundary. Pi owns session history,
 * prompt/tool changes, compaction and the provider's message format. */
export function personalizationExtension(input: Personalization): ExtensionFactory {
  return pi => {
    pi.on("before_agent_start", event => {
      const fields = {
        ...input.profile,
        mibo_change: event.messageType === "user" ? input.change : undefined,
      };
      for (const [key, value] of Object.entries(fields)) {
        if (value) event.systemPromptOptions.sections[key] = value;
        else delete event.systemPromptOptions.sections[key];
      }
    });
    // Redact only unauthorized notebook content after Pi restores its tool
    // and prompt deltas. A plain context rewrite would fold them into the head.
    pi.on("context_with_system", event => {
      const messages = protectGrowthNotes(event.messages, input.growthScope);
      return messages === event.messages ? undefined : { messages };
    });
  };
}

type History = ReturnType<SessionManager["buildSessionProjection"]>["messages"];

/** A notebook belongs to the grant of one character. Never hide the outcome,
 * or alter ordinary history simply because a new turn began. Withhold the personality text, edits and notes
 * from inactive modes, other characters, non-managers and summaries. */
export function protectGrowthNotes(messages: History, scope: string | undefined): History {
  const withheld = new Set<string>();
  for (const row of messages) {
    if (row.role!=="toolResult" || row.toolName!=="mibo_interaction") continue;
    if (scope && (row.details as {growthScope?:string}|undefined)?.growthScope===scope) continue;
    withheld.add(row.toolCallId);
  }
  if (!withheld.size) return messages;
  return messages.map(row=>{
    if (row.role==="assistant" && row.content.some(b=>b.type==="toolCall" && b.name==="mibo_interaction" && withheld.has(b.id))) {
      return {...row,content:row.content.map(block=>{
        if (block.type!=="toolCall" || block.name!=="mibo_interaction" || !withheld.has(block.id)) return block;
        const args={...block.arguments};
        delete args.notes;
        delete args.portrait;
        delete args.edits;
        return {...block,arguments:args};
      })};
    }
    if (row.role!=="toolResult" || row.toolName!=="mibo_interaction" || !withheld.has(row.toolCallId) || row.isError) return row;
    return {...row,content:row.content.map(block=>{
      if (block.type!=="text") return block;
      const stored=z.object({notes:z.string().optional(),portrait:z.string().optional()}).passthrough().safeParse(parseResult(block.text));
      if (!stored.success||stored.data.notes===undefined&&stored.data.portrait===undefined) return block;
      return {...block,text:JSON.stringify({...stored.data,notes:undefined,portrait:undefined})};
    })};
  });
}
const retiredSections=new Set(["mibo_character","mibo_personality","mibo_rules","mibo_growth","mibo_change","mibo_reference"]);
const retiredTool=(name:string,arguments_:Record<string,unknown>)=>
  name==="mibo_interaction"||["memory","write_memory"].includes(name)&&arguments_.scope!=="global"&&arguments_.action!=="read_history";

/** Leave original journal, public answers and task receipts intact. Retired
 * settings and memory-tool material are no longer supplied as active context. */
export function protectCandidateEvidence(messages:History):History{
  return messages.map(row=>row.role==="assistant"&&row.content.some(block=>block.type==="toolCall"&&
    (block.name==="record_memory_candidate"||block.name==="record_growth_signal"||block.name==="record_follow_up_signal"))
    ? {...row,content:row.content.map(block=>block.type==="toolCall"&&
      (block.name==="record_memory_candidate"||block.name==="record_growth_signal"||block.name==="record_follow_up_signal")?{...block,arguments:{}}:block)}
    : row);
}
export function protectResetPersonalization(messages:History,through?:number):History{
  // Stored system rows are historical, but the retired reference section must
  // not reach a provider. Do not modify the underlying journal or summaries.
  if(messages.some(row=>row.role==="system"&&row.sections?.mibo_reference!==undefined))
    messages=messages.map(row=>{
      if(row.role!=="system"||row.sections?.mibo_reference===undefined)return row;
      const sections={...row.sections};delete sections.mibo_reference;
      return {...row,sections};
    });
  if(through===undefined)return messages;
  const retired=new Set<string>();
  for(const row of messages){
    if(row.role!=="assistant"||row.timestamp>through)continue;
    for(const block of row.content){
      if(block.type==="toolCall"&&retiredTool(block.name,block.arguments))retired.add(block.id);
    }
  }
  return messages.map(row=>{
    if(row.role==="system"&&row.timestamp<=through&&row.sections){
      const sections=Object.fromEntries(Object.entries(row.sections).filter(([key])=>!retiredSections.has(key)));
      return {...row,sections};
    }
    if(row.role==="assistant"&&row.content.some(block=>block.type==="toolCall"&&retired.has(block.id)))
      return {...row,content:row.content.map(block=>block.type==="toolCall"&&retired.has(block.id)?{
        ...block,arguments:{...("action" in block.arguments?{action:block.arguments.action}:{})},
      }:block)};
    if(row.role==="toolResult"&&retired.has(row.toolCallId))return {
      ...row,details:undefined,content:[{type:"text" as const,text:"个性化已重置，历史资料不再作为当前参考。"}],
    };
    return row;
  });
}

function parseResult(text:string):unknown {
  try{return JSON.parse(text);}catch{return undefined;}
}
