import { z } from "zod";
import { memoryPassages, parseMemoryMarkdown } from "../../../shared/memory-passages";
import { containsMemory, type MemoryEdit } from "./markdown";

// These sections are editable like any other Markdown notes. Only the model
// and the user decide what happened and what to remember about it.
export const experienceKind = z.enum(["lesson", "moment"]);
type Kind = z.infer<typeof experienceKind>;
const sections = { lesson: "需要记住的教训", moment: "值得记住的时刻" };
export const experienceFilter = {
  type: "string", enum: experienceKind.options,
  description: "单独回看 MiBo 的教训（lesson）或值得记住的时刻（moment）。省略 query 看最近几条。",
};
export const experienceField = {
  ...experienceFilter,
  description: "lesson 只记 MiBo 自己有证据的判断或执行失误，写清影响和下次怎么避免；产品缺陷或验收发现不是 MiBo 本人的教训。moment 记录值得日后回想的真实共同经历；一次性提醒或功能测试成功留在任务或聊天，不当作共同经历。每条 480 字以内。更正或撤销时 replace 含整条列表项及线索。",
};
export const recallField = {
  type: "string", maxLength: 120,
  description: "可选。写下以后遇到哪些话题、操作或其他说法时值得对照这件事，也可带能查到原话的特征词。更正时省略会保留原线索。",
};
export const userUnderstandingPrefix = "**MiBo 对用户的理解** ";
export const noteSearchFields = {
  scope: {type:"string", enum:["bot","global"], description:"省略时查助手专属和全局。全局不含私人经历。"},
  query: {type:"string", maxLength:500, description:"原文关键词，空格分隔多个备选词。可换词重查。省略按文档从后往前读。"},
  experience: experienceFilter,
  offset: {type:"integer", minimum:0, description:"沿用相同查询，传上次返回的 nextOffset 续读。"},
};
export const noteSearch = z.object({
  scope:z.enum(["bot","global"]).optional(),
  query:z.string().trim().max(500).optional(),
  experience:experienceKind.optional(),
  offset:z.number().int().nonnegative().default(0),
}).strict();
type Scope = "bot" | "global";
type Notes = Partial<Record<Scope,string|null>>;
const names = {bot:"助手专属记忆", global:"全局记忆"};
const scopes: Scope[] = ["bot", "global"];

// Only deliberately standing material belongs in a session without a lookup.
// Do not turn the user's message into a search or pick an incident for them.
export function isStandingMemoryPassage(note:{title:string;section?:string}):boolean{
  return /^(常驻约定|always include)$/iu.test(note.section??note.title);
}
export function standingNotes(notes:Notes, limit:number):string {
  const parts:string[]=[];
  for(const scope of scopes){
    const body=notes[scope];
    if(!body || !/常驻约定|always include/iu.test(body))continue;
    for(const note of memoryPassages(body)){
      if(!isStandingMemoryPassage(note) || note.text.startsWith(userUnderstandingPrefix))continue;
      const text="## "+names[scope]+"\n"+note.text;
      const cost=Math.ceil(Buffer.byteLength(text+"\n\n")/3);
      if(cost<=limit){parts.push(text);limit-=cost;}
    }
  }
  return parts.join("\n\n");
}

// Both sessions read the same Markdown through one paged view. The caller
// supplies the query, the host limits bytes sent and never hides a long hit.
export function readNotes(notes:Notes, input:z.output<typeof noteSearch>, limit:number) {
  const {experience,query,offset}=input;
  if(experience&&input.scope==="global")throw new Error("共同经历只能在助手专属记忆中查找");
  const terms=query?.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean)??[];
  const matches:string[]=[];
  for(const scope of scopes){
    if(input.scope&&scope!==input.scope || experience&&scope!=="bot")continue;
    let header="";
    const body=notes[scope];
    if(!body)continue;
    for(const note of memoryPassages(body).reverse()){
      if(experience&&sections[experience]!==note.title&&sections[experience]!==note.section)continue;
      const title=[note.section,note.title].filter(Boolean).join(" / ");
      if(terms.length){
        const text=(title+" "+note.text).normalize("NFKC").toLowerCase();
        if(!terms.some(term=>text.includes(term)))continue;
      }
      const label="## "+names[scope]+" (scope="+scope+")"+(title?" · "+title:"");
      if(label!==header){matches.push(label);header=label;}
      matches.push(note.text);
    }
  }
  const text=matches.join("\n\n");
  if(offset && offset>=text.length)throw new Error("本页已不存在，请从头查询当前记忆");
  const end=Math.min(offset+limit,text.length);
  // A surrogate pair must not be broken at the page boundary.
  const cut=end<text.length&&/[\ud800-\udbff]/u.test(text[end-1]!)?end-1:end;
  return {content:text.slice(offset,cut),...(cut<text.length?{nextOffset:cut}:{})};
}

const plain = (s: string) => s.trim().replace(/\s*\r?\n\s*/gu, " ");
const cueSuffix = /  （回想线索 · (.+)）$/u;

export function experienceEdit(document: string, kind: Kind, body: string, recall?: string, replace?: string): MemoryEdit | undefined {
  const current = memoryPassages(document).filter(row => row.title === sections[kind] || row.section === sections[kind]);
  if (replace && !current.some(row => row.text === replace.trim())) throw new Error("待更正的经历已变化，请按当前内容核对");
  if (replace && !body.trim()) return { markdown: "", replace };
  const entry = plain(body).replace(/^[-*+]\s+/u, "");
  const text = entry.replace(cueSuffix, "").trim();
  if (!text || text.length > 480) throw new Error("请用 480 字以内的一个段落记录具体经历");
  const cues = plain(recall ?? entry.match(cueSuffix)?.[1] ?? replace?.match(cueSuffix)?.[1] ?? "");
  if (cues.length > recallField.maxLength) throw new Error("回想线索请控制在 120 字以内");
  const markdown = "- " + text + (cues ? "  （回想线索 · " + cues + "）" : "");
  if (!replace) {
    const same = current.find(row => containsMemory(row.text.replace(cueSuffix, ""), text));
    if (same) {
      if (cues && same.text.match(cueSuffix)?.[1] !== cues)
        throw new Error("正文已存在，更新回想线索请用 replace 更正整条原文：" + same.text);
      return;
    }
  }
  return replace ? { markdown, replace } : { markdown, section: sections[kind] };
}

// An ordinary append must not inherit the last heading, even when its last
// entry was just removed, or unintentionally become a standing instruction.
export function ordinaryBotEdit(document: string, markdown: string, replace?: string): MemoryEdit {
  if (!replace && markdown && !containsMemory(document, markdown)) {
    const title = parseMemoryMarkdown(document).headings.at(-1)?.title;
    if (title && title !== "MiBo 整理") return { markdown, section: "MiBo 整理" };
  }
  return { markdown, replace };
}
