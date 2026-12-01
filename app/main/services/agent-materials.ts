import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { z } from "zod";
import { getDefineToolFn, type ToolDefinition } from "./pi-sdk";
import { isWithin, pathHitsAny, protectedControlPaths, protectedCredentialPaths, protectedTargetsForMode } from "./permission/access-policy";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";
import { emHome } from "../utils/paths";

export const noteExtensions = [".md", ".txt", ".csv", ".tsv"];
const scriptExtensions = [".js", ".mjs", ".cjs", ".ts", ".py", ".sh", ".ps1", ".sql"];
const textLimit = 256 * 1024;
const checkText = (body: string) => {
  if (!body || Buffer.byteLength(body) > textLimit || body.includes("\0")) throw new Error("请提供 256 KB 内的文本。");
};

export function documentsDirectory() { return app.getPath("documents"); }

export function checkedFile(root: ProjectDirectory, relative: string, write = false) {
  if (!sameProjectDirectory(root, bindProjectDirectory(root.cwd))) throw new Error("资料目录已变化。");
  const parts = relative.replace(/\\/g, "/").split("/");
  if (path.isAbsolute(relative) || parts.some(part => !part || part.startsWith(".") || /[:<>|?*"\x00-\x1f]/u.test(part) ||
      /[. ]$/u.test(part) || /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) throw new Error("请使用授权目录内的正常相对路径。");
  const target = path.resolve(root.cwd, ...parts);
  if (!isWithin(root.cwd, target) || pathHitsAny(target, [emHome(), ...protectedCredentialPaths(), ...protectedControlPaths(root.cwd),
    ...(write ? protectedTargetsForMode("standard",root.cwd) : [])], root.cwd)) throw new Error("该位置不在本次文件操作范围内。");
  let cursor = root.cwd;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const info = lstatSync(cursor, {throwIfNoEntry:false});
    if (!info) break;
    if (info.isSymbolicLink()) throw new Error("文件路径含重定向，请使用实际位置。");
  }
  return target;
}

export function ensureOutputParent(root: ProjectDirectory, relative: string) {
  const target = checkedFile(root, relative, true);
  mkdirSync(path.dirname(target), {recursive:true, mode:0o700});
  return checkedFile(root, relative, true);
}

export function writeTextFile(root: ProjectDirectory, relative: string, mode: "create"|"append", body: string) {
  checkText(body);
  const ext = path.extname(relative).toLowerCase();
  if (!noteExtensions.includes(ext) && !(mode === "create" && scriptExtensions.includes(ext))) throw new Error("支持新建文本笔记、表格或脚本草稿；追加仅用于文档。");
  const target = ensureOutputParent(root, relative);
  const flags = constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) |
    (mode === "create" ? constants.O_CREAT | constants.O_EXCL : constants.O_APPEND);
  const fd = openSync(target, flags, 0o600);
  try {
    const actual = fstatSync(fd);
    const named = lstatSync(checkedFile(root, relative, true));
    if (!actual.isFile() || actual.nlink !== 1 || named.dev !== actual.dev || named.ino !== actual.ino) throw new Error("目标必须为本次指定的普通文件。");
    writeFileSync(fd, body, "utf8");
    fsyncSync(fd);
    return {path:target, identity:actual.dev + ":" + actual.ino};
  } finally {closeSync(fd);}
}

export interface MaterialAccess {
  directory?: ProjectDirectory;
  /** Checks cancellation, current project identity, host permissions and task scope. */
  check(write: boolean): void;
  save?: (name: string, body: string) => {path:string};
}

/** Only these narrow local tools can accompany the research role. No shell, edits or workspace extensions. */
export async function materialTools(access: MaterialAccess): Promise<ToolDefinition[]> {
  const define = await getDefineToolFn();
  const tools: ToolDefinition[] = [];
  if (access.directory) {
    const root = access.directory;
    tools.push(define({
      name:"read_material",label:"查本机资料",description:"在本次绑定项目内列目录、按文件名查找或分段读取文本。path 为相对路径，省略时从项目根开始。",
      parameters:{type:"object",properties:{action:{type:"string",enum:["list","find","read"]},path:{type:"string"},query:{type:"string"},offset:{type:"integer",minimum:0}},required:["action"]},
      async execute(_id, raw, signal) {
        const input = z.object({action:z.enum(["list","find","read"]),path:z.string().optional(),query:z.string().min(1).optional(),offset:z.number().int().nonnegative().default(0)}).strict().parse(raw);
        access.check(false); signal?.throwIfAborted();
        const target = input.path && input.path !== "." ? checkedFile(root,input.path) : root.cwd;
        let result: unknown;
        if (input.action === "read") {
          const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
          try {
            const stat = fstatSync(fd);
            const named = lstatSync(checkedFile(root,input.path ?? ""));
            if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== named.dev || stat.ino !== named.ino) throw new Error("请选择项目中的普通文本文件。");
            const buf = Buffer.alloc(Math.min(16000, Math.max(0,stat.size-input.offset)));
            const count = readSync(fd,buf,0,buf.length,input.offset);
            if (buf.includes(0)) throw new Error("不支持二进制资料。");
            result = {path:input.path,text:buf.subarray(0,count).toString("utf8"),nextOffset:input.offset+count<stat.size ? input.offset+count : undefined};
          } finally {closeSync(fd);}
        } else {
          if (input.action === "find" && !input.query) throw new Error("查找文件需要 query。");
          const paths: string[] = [], queue = [target];
          let scanned = 0;
          while (queue.length && scanned < 5000 && paths.length < input.offset + 101) {
            const dir = queue.shift()!;
            for (const entry of readdirSync(dir,{withFileTypes:true})) {
              if (++scanned > 5000) break;
              if (entry.name.startsWith(".") || entry.isSymbolicLink() || entry.name === "node_modules") continue;
              const relative = path.relative(root.cwd,path.join(dir, entry.name));
              let file: string;
              try {file=checkedFile(root,relative);} catch {continue;}
              if (!input.query || entry.name.toLowerCase().includes(input.query.toLowerCase())) paths.push(relative);
              if (input.action === "find" && entry.isDirectory()) queue.push(file);
            }
          }
          result = {paths:paths.slice(input.offset,input.offset+100),nextOffset:paths.length > input.offset+100 ? input.offset+100 : undefined,limited:scanned>=5000};
        }
        access.check(false); signal?.throwIfAborted();
        return {content:[{type:"text" as const,text:JSON.stringify(result)}],details:{}};
      },
    }));
  }
  if (access.save) {
    const save = access.save;
    tools.push(define({
      name:"save_report",label:"保存调查文档",description:"把调查正文新建为 Markdown 或文本报告。返回实际保存位置，保留来源和未核实项。",
      parameters:{type:"object",properties:{name:{type:"string"},content:{type:"string"}},required:["name","content"]},
      async execute(_id, raw, signal) {
        const {name,content} = z.object({name:z.string().trim().min(1).max(160),content:z.string().min(1)}).strict().parse(raw);
        if (path.basename(name)!==name || name.includes("\\") || !/\.(?:md|txt)$/iu.test(name)) throw new Error("报告名称须为单个 .md 或 .txt 文件名。");
        checkText(content); signal?.throwIfAborted(); access.check(true);
        return {content:[{type:"text" as const,text:JSON.stringify(save(name,content))}],details:{}};
      },
    }));
  }
  return tools;
}

export function reportLocation(owner: string, name: string) {
  const root = bindProjectDirectory(documentsDirectory());
  return {root, relative:path.join("EasyMint","MintBot",owner,name)};
}

export function sameDeliveredFile(file: string, identity: string) {
  if (!existsSync(file) || realpathSync.native(file) !== file) return false;
  const stat = statSync(file);
  return stat.isFile() && identity === stat.dev + ":" + stat.ino;
}
