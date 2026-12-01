import path from "node:path";
import { z } from "zod";
import { resolveHome } from "../utils/paths";
import { bindProjectDirectory, type ProjectDirectory } from "./project-directory";
import { checkedFile, documentsDirectory, reportLocation, writeTextFile } from "./agent-materials";
import { unquotedUserText } from "./mintbot-tasks";
import { getDefineToolFn } from "./pi-sdk";
import type { MintBotInputs } from "./mintbot-inputs";
import { isWithin } from "./permission/access-policy";

export function requestsDocument(text: string) {
  const direct = unquotedUserText(text.replace(/```[\s\S]*?(?:```|$)/gu," ").replace(/^(?:>|(?:用户|助手|User|Bot)[：:]).*$/gimu," "));
  if (/仅供参考|仅作参考|举例|例如|假设|不要(?:创建|写|保存)|不用(?:写|保存)|别(?:写|存)|先讨论|只讨论|怎么写|如何写|don't (?:write|save)|do not (?:write|save)/iu.test(direct)) return false;
  return /保存|另存|追加|新建|创建|记到|记在|记入|存到|存为|存下|留[一份下]|写[一份个段到入成下]|生成|整理.{0,16}(?:笔记|报告|文档)|\b(?:write|save|append|create|draft)\b/iu.test(direct);
}

export function explicitlyNamesFile(user: string, name: string) {
  const requested = name.trim();
  if (!requested || /[\r\n]/u.test(requested)) return false;
  // Require the complete path. A matching basename inside another folder is not a target.
  const escaped = requested.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-zA-Z0-9_./\\\\~-])${escaped}(?=$|[^a-zA-Z0-9_./\\\\~-])`, "u").test(user);
}

export function saveDelivery(inputs: MintBotInputs, owner:string, version:number, root:ProjectDirectory,
    relative:string, action:"create"|"append", content:string) {
  const target = checkedFile(root, relative, true);
  return inputs.saveFile(owner,version,target,action,content,() => writeTextFile(root,relative,action,content));
}

export async function createBotFileTool(options: {
  user: string; owner: string; inputs: MintBotInputs;
  project(name?:string): Promise<ProjectDirectory>;
  writable(project?:string): void;
}) {
  const define = await getDefineToolFn();
  return define({
    name:"save_file", label:"保存文件",
    description:"按本轮用户要求新建笔记、简单脚本草稿，或向点名的文档追加正文。默认保存到个人文档；项目文件须给出项目和用户指定的相对路径。保存回执到达后再告知位置。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["create","append"]},project:{type:"string"},path:{type:"string"},content:{type:"string"}},required:["action","path","content"]},
    async execute(_id,raw,signal) {
      const input=z.object({action:z.enum(["create","append"]),project:z.string().min(1).optional(),path:z.string().trim().min(1).max(1024),content:z.string().min(1)}).strict().parse(raw);
      if (!requestsDocument(options.user)) throw new Error("当前消息没有要求保存文件。");
      if (input.action === "append" && !/追加|补[到入充]|记[在入到]|写入|加[在到入]|append|add to/iu.test(unquotedUserText(options.user))) throw new Error("向已有文件追加需要本轮用户的追加要求。");
      const named = explicitlyNamesFile(options.user,input.path);
      if ((input.project || input.action === "append") && !named) throw new Error("请核对用户指定的目标文件。");
      const absolute = path.isAbsolute(input.path) || /^~[/\\]/u.test(input.path);
      let root:ProjectDirectory, relative:string;
      if (input.project) {
        root = await options.project(input.project);
        relative = absolute ? path.relative(root.cwd,resolveHome(input.path)) : input.path;
      } else if (absolute) {
        if (!named) throw new Error("请使用用户明确指定的文件位置。");
        const docs = bindProjectDirectory(documentsDirectory()), target = resolveHome(input.path);
        if (isWithin(docs.cwd,target)) root = docs;
        else root = await options.project();
        relative = path.relative(root.cwd,target);
      } else {
        if (path.basename(input.path)!==input.path || input.path.includes("\\")) throw new Error("项目内的相对路径需要指定项目。");
        ({root,relative}=reportLocation("Notes",input.path));
      }
      signal?.throwIfAborted();
      options.writable(input.project);
      const receipt = saveDelivery(options.inputs, options.owner,1,root,relative,input.action,input.content);
      return {content:[{type:"text" as const,text:JSON.stringify(receipt)}],details:{}};
    },
  });
}
