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
    relative:string, action:"create"|"append", content:string, privateCreate = false, privateBase?: {identity:string;sha256:string}) {
  const target = checkedFile(root, relative, true);
  return inputs.saveFile(owner,version,target,action,content,() => writeTextFile(root,relative,action,content,privateBase),error => error instanceof FileNotWrittenError,privateCreate);
}

export async function createBotFileTool(options: {
  user: string; owner: string; inputs: MintBotInputs;
  /** Legacy schedules carry immutable original user text, not a generic new-file grant. */
  historicalDestinationOnly?: boolean;
  project(name?:string): Promise<ProjectDirectory>;
  writable(project: ProjectDirectory | undefined, target: string, privateDelivery: boolean): void;
}) {
  const define = await getDefineToolFn();
  return define({
    name:"save_file", label:"保存文件",
    description:options.historicalDestinationOnly ? "仅在私有交付目录新建原始定时授权中明确指定名称的文件，不可覆盖、追加或改写项目文件。保存回执到达后再告知位置。" : "根据用户意图与对话上下文新建笔记、简单脚本草稿，或向已获授权的指定文档追加正文。默认在个人交付目录创建新文件，无需用户指定文件名；项目文件请传入已注册的目标项目和相对路径；未传项目的相对路径保存在个人交付目录，可含子目录。不能覆盖已有文件。保存回执到达后再告知位置。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["create","append"]},project:{type:"string"},path:{type:"string"},content:{type:"string"}},required:["action","path","content"]},
    async execute(_id,raw,signal) {
      const input=z.object({action:z.enum(["create","append"]),project:z.string().min(1).optional(),path:z.string().trim().min(1).max(1024),content:z.string().min(1)}).strict().parse(raw);
      const append = input.action === "append";
      const absolute = path.isAbsolute(input.path) || /^~[/\\]/u.test(input.path);
      if (options.historicalDestinationOnly && (append || absolute || input.project || /[/\\]/u.test(input.path) ||
          !requestsDocument(options.user) || !explicitlyNamesFile(options.user,input.path))) throw new Error("定时文件交付仅可新建原始授权的目标文件。");
      const projectTarget = !!input.project;
      let project: ProjectDirectory | undefined;
      let root: ProjectDirectory, relative: string;
      const absoluteTarget = absolute ? path.resolve(resolveHome(input.path)) : undefined;
      if (projectTarget || absoluteTarget) {
        const documents = projectTarget ? undefined : path.resolve(documentsDirectory());
        const docs = documents && absoluteTarget && (isWithin(documents,absoluteTarget) ? documents
          : canonicalPolicyPath(documents,documents));
        if (docs && absoluteTarget && isWithin(docs,absoluteTarget)) ({root,relative}=documentLocation(path.relative(docs,absoluteTarget)));
        else {
          root = project = await options.project(input.project);
          relative = absoluteTarget ? path.relative(root.cwd,absoluteTarget) : input.path;
        }
      } else {
        // Validate before path.join can normalize traversal away. checkedFile still
        // verifies every filesystem component and the resulting exact output.
        const parts = input.path.split(/[/\\]/u);
        if (parts.some(part => !part || part.startsWith("."))) throw new Error("请使用交付目录内的正常相对路径。");
        const name = parts.pop()!;
        ({root,relative}=reportLocation(["Notes",...parts].join("/"),name));
      }
      signal?.throwIfAborted();
      const privateCreate = !append && !projectTarget && !absolute;
      const target=checkedFile(root,relative,true);
      const privateBase=append && !projectTarget && !absolute ? options.inputs.privateChatSource(target) : undefined;
      options.writable(project,target,privateCreate || !!privateBase);
      const receipt = saveDelivery(options.inputs, options.owner,1,root,relative,input.action,input.content,privateCreate,privateBase);
      return {content:[{type:"text" as const,text:JSON.stringify(receipt)}],details:{}};
    },
  });
}
