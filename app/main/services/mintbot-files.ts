import path from "node:path";
import { z } from "zod";
import { resolveHome } from "../utils/paths";
import type { ProjectDirectory } from "./project-directory";
import { checkedFile, documentLocation, documentsDirectory, FileNotWrittenError, reportLocation, writeTextFile } from "./agent-materials";
import { getDefineToolFn } from "./pi-sdk";
import type { MintBotInputs } from "./mintbot-inputs";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";

export function saveDelivery(inputs: MintBotInputs, owner:string, version:number, root:ProjectDirectory,
    relative:string, action:"create"|"append", content:string, privateCreate = false, privateBase?: {identity:string;sha256:string}) {
  const target = checkedFile(root, relative, true);
  return inputs.saveFile(owner,version,target,action,content,
    () => writeTextFile(root,relative,action,content,{privateCreate,privateBase}),
    error => error instanceof FileNotWrittenError,privateCreate);
}

export async function createBotFileTool(options: {
  owner: string; inputs: MintBotInputs;
  mode?: "foreground" | "scheduled" | "private" | "blocked";
  pairedHost?:boolean;
  pairedHostDescription?:boolean;
  project(name?:string): Promise<ProjectDirectory>;
  writable(project: ProjectDirectory | undefined, target: string, privateDelivery: boolean): void;
}) {
  const define = await getDefineToolFn();
  return define({
    name:"save_file", label:"保存文件", executionMode:"sequential",
    description:"在 MiBo 主机用相对路径新建 UTF-8 聊天附件，保留指定文件名和后缀（如 .svg、.html、.json）。可追加到已核验的本对话私有文件。回执包含 id 与主机路径，保存本身不会发送文件。" +
      (options.pairedHost || options.pairedHostDescription ? "配对模式下仅支持主机附件，需传 destination=host。"
        : "主机项目文件传 project 与相对路径。已授权的定时回合只能在主机聊天附件目录新建文件。"),
    parameters:{type:"object",properties:{action:{type:"string",enum:["create","append"]},project:{type:"string"},path:{type:"string"},content:{description:"要新建或追加的 UTF-8 正文",type:"string"},
      destination:{type:"string",enum:["host"]}},required:["action","path","content"],additionalProperties:false},
    async execute(callId,raw,signal) {
      const input=z.object({action:z.enum(["create","append"]),project:z.string().min(1).optional(),path:z.string().trim().min(1).max(1024),content:z.string().min(1),
        destination:z.enum(["device","host"]).optional(),deviceId:z.uuid().optional(),taskId:z.string().min(1).optional()}).strict().parse(raw);
      if(options.pairedHost&&(input.destination!=="host"||input.deviceId||input.taskId))throw new Error("配对电脑的文件用 device_exec 保存；仅制作主机聊天附件时请明确使用 destination=host。");
      if(input.destination==="device"||input.deviceId||input.taskId)throw new Error("配对电脑的文件用 device_exec 保存。");
      const append = input.action === "append";
      const absolute = path.isAbsolute(input.path) || /^~[/\\]/u.test(input.path);
      signal?.throwIfAborted();
      if(options.mode==="private"&&(absolute||input.project||/^(?:[a-z]:|[/\\])/iu.test(input.path)))throw Error("需要私有附件的相对路径。");
      if(options.mode==="blocked")throw new Error("这个后台回报没有新建或改写文件的授权。");
      if(options.mode==="scheduled"&&(append||absolute||input.project||/^(?:[a-z]:|[/\\])/iu.test(input.path)))
        throw new Error("定时交付只能在主机聊天附件目录新建相对路径文件。");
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
