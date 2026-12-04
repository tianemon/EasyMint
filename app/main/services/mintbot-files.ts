import path from "node:path";
import { z } from "zod";
import { resolveHome } from "../utils/paths";
import type { ProjectDirectory } from "./project-directory";
import { checkedFile, documentLocation, documentsDirectory, FileNotWrittenError, reportLocation, writeTextFile } from "./agent-materials";
import { getDefineToolFn } from "./pi-sdk";
import type { MintBotInputs } from "./mintbot-inputs";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";

const writeAction = /保存|另存|追加|新建|创建|记[在入到]|存[到为下]|留一份|写[一份个段到入成下]|生成|整理|交付|\b(?:write|save|append|create|draft|deliver)\b/iu;
const fileCue = /文件|笔记|报告|文档|备忘|脚本|表格|清单|Markdown|\.(?:md|txt|csv|tsv|js|mjs|cjs|ts|py|sh|ps1|sql)\b|\b(?:files?|notes?|reports?|documents?|scripts?|spreadsheets?)\b/iu;
const appendAction = /追加|补[到入充]|记[在入到]|写入|加[在到入]|\b(?:append|add to)\b/iu;
const destinationCue = /目标|文件名|路径|保存位置|\b(?:target|filename|path)\b/iu;
const excludedClause = /^(?:请\s*)?(?:仅供参考|仅作参考|只供参考|举例|例如|假设|引用|参考|对照|比照|借鉴|读取|查看|读一下|先讨论|只讨论|(?:for reference only|for example|refer to|read|compare with)\b)/iu;
const excludedAction = /(?:不要|别|不用|无需|请勿|不必|禁止|不能)[^，。；\n]{0,14}(?:创建|新建|写|存|追加|修改|动)|(?:怎么|如何)(?:创建|新建|写|保存|追加)|\b(?:don't|do not|never|how to)\s+(?:write|save|append|create)\b/iu;

function directText(text: string, fileName?: string) {
  return text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|(?<![a-z])'[^'\n]+'(?![a-z])|`[^`\n]*`/giu,
    quote => quote.slice(1,-1) === fileName ? quote : " ".repeat(quote.length));
}

function fileInstructions(user: string) {
  const raw = user.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu,"\n")
    .replace(/^[ \t]*(?:>|(?:用户|助手|User|Bot|Assistant)[：:])[^\n]*/gimu,"\n");
  const words = directText(raw);
  // Split prose using its original offsets so a quoted path keeps its punctuation.
  const slices: Array<{text:string; words:string}> = [];
  let start = 0;
  for (const segment of words.matchAll(/[，,。；;！？!?\n]|(?:而是|改为)|并(?=将|把|保存|另存|写|追加)|$/gu)) {
    const end = segment.index;
    const clause = words.slice(start,end).trim();
    const source = raw.slice(start,end).trim();
    if (source && !excludedClause.test(clause) && !excludedAction.test(clause)) slices.push({text:source,words:clause});
    start = end + segment[0].length;
  }
  return slices;
}

export function requestsDocument(text: string) {
  const instructions = fileInstructions(text);
  const hasAction = ({words}: {words:string}) => writeAction.test(words) || appendAction.test(words);
  return instructions.some(clause => hasAction(clause) && fileCue.test(clause.text)) ||
    (instructions.some(hasAction) && instructions.some(clause => fileCue.test(clause.text) && (!clause.words || destinationCue.test(clause.words))));
}

function fileMention(name: string) {
  const requested = name.trim();
  if (!requested || /[\r\n]/u.test(requested)) return;
  // Require the complete path. A matching basename inside another folder is not a target.
  const escaped = requested.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-zA-Z0-9_./\\\\~-])${escaped}(?=$|[^a-zA-Z0-9_./\\\\~-])`, "u");
}

export function explicitlyNamesFile(user: string, name: string, append = false) {
  const requested = name.trim();
  const mention = fileMention(requested);
  return !!mention && fileInstructions(user).some(clause => mention.test(directText(clause.text,requested)) && (
    (append ? appendAction : writeAction).test(clause.words) || destinationCue.test(clause.words) ||
    clause.text.replace(/^["'`“‘「『《]|["'`”’」』》]$/gu, "") === requested));
}

export function saveDelivery(inputs: MintBotInputs, owner:string, version:number, root:ProjectDirectory,
    relative:string, action:"create"|"append", content:string) {
  const target = checkedFile(root, relative, true);
  return inputs.saveFile(owner,version,target,action,content,() => writeTextFile(root,relative,action,content),error => error instanceof FileNotWrittenError);
}

export async function createBotFileTool(options: {
  user: string; owner: string; inputs: MintBotInputs;
  project(name?:string): Promise<ProjectDirectory>;
  projectRequested?: (file: string) => boolean;
  writable(project: ProjectDirectory | undefined, target: string): void;
}) {
  const define = await getDefineToolFn();
  return define({
    name:"save_file", label:"保存文件",
    description:"按本轮用户要求新建笔记、简单脚本草稿，或向点名的文档追加正文。默认保存到个人文档；项目文件须给出项目和用户指定的相对路径。保存回执到达后再告知位置。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["create","append"]},project:{type:"string"},path:{type:"string"},content:{type:"string"}},required:["action","path","content"]},
    async execute(_id,raw,signal) {
      const input=z.object({action:z.enum(["create","append"]),project:z.string().min(1).optional(),path:z.string().trim().min(1).max(1024),content:z.string().min(1)}).strict().parse(raw);
      if (!requestsDocument(options.user)) throw new Error("当前消息没有要求保存文件。");
      const append = input.action === "append";
      if (append && !fileInstructions(options.user).some(clause => appendAction.test(clause.words))) throw new Error("向已有文件追加需要本轮用户的追加要求。");
      const named = explicitlyNamesFile(options.user,input.path,append);
      if ((input.project || input.action === "append") && !named) throw new Error("请核对用户指定的目标文件。");
      if (!named && fileMention(input.path)?.test(options.user)) throw new Error("请核对用户指定的目标文件。");
      const absolute = path.isAbsolute(input.path) || /^~[/\\]/u.test(input.path);
      const projectRequested = options.projectRequested?.(input.path);
      if (input.project && !absolute && projectRequested === false) throw new Error("请在本轮明确指定保存目标项目。");
      const projectTarget = !!input.project || projectRequested;
      let project: ProjectDirectory | undefined;
      let root: ProjectDirectory, relative: string;
      const absoluteTarget = absolute ? path.resolve(resolveHome(input.path)) : undefined;
      if (projectTarget || absoluteTarget) {
        if (!named) throw new Error("请使用用户明确指定的文件位置。");
        const documents = projectTarget ? undefined : path.resolve(documentsDirectory());
        const docs = documents && absoluteTarget && (isWithin(documents,absoluteTarget) ? documents
          : canonicalPolicyPath(documents,documents));
        if (docs && absoluteTarget && isWithin(docs,absoluteTarget)) ({root,relative}=documentLocation(path.relative(docs,absoluteTarget)));
        else {
          root = project = await options.project(input.project);
          relative = absoluteTarget ? path.relative(root.cwd,absoluteTarget) : input.path;
        }
      } else {
        if (path.basename(input.path)!==input.path || input.path.includes("\\")) throw new Error("项目内的相对路径需要指定项目。");
        ({root,relative}=reportLocation("Notes",input.path));
      }
      signal?.throwIfAborted();
      options.writable(project,checkedFile(root,relative,true));
      const receipt = saveDelivery(options.inputs, options.owner,1,root,relative,input.action,input.content);
      return {content:[{type:"text" as const,text:JSON.stringify(receipt)}],details:{}};
    },
  });
}
