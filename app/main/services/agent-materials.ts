import { maxMiBoFileBytes } from "./mibo-file-store";
import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, readSync, writeFileSync } from "node:fs";
import { open, opendir } from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { z } from "zod";
import { getDefineToolFn, type ToolDefinition } from "./pi-sdk";
import { canonicalPolicyPath, isWithin, protectedControlPaths, protectedCredentialPaths, protectedTargetsForMode } from "./permission/access-policy";
import { bindProjectDirectory, sameProjectDirectory, type ProjectDirectory } from "./project-directory";
import { emHome, nearestExistingDir } from "../utils/paths";

export const noteExtensions = [".md", ".txt", ".csv", ".tsv"];
const scriptExtensions = [".js", ".mjs", ".cjs", ".ts", ".py", ".sh", ".ps1", ".sql"];
const textLimit = 256 * 1024;
const checkText = (body: string) => {
  if (!body || Buffer.byteLength(body) > textLimit || body.includes("\0")) throw new Error("请提供 256 KB 内的文本。");
};

// A runtime-only capability for one host-generated output, never a project root.
// Standalone Documents live under emHome; generic project tools must still deny that tree.
const privateOutputs = new WeakMap<ProjectDirectory,string>();

export function documentsDirectory() { return app.getPath("documents"); }

export function documentLocation(relative: string) {
  const documents = path.resolve(documentsDirectory());
  const parent = nearestExistingDir(documents);
  if (!parent) throw new Error("个人文档目录当前不可用。");
  return {root:bindProjectDirectory(parent),relative:path.join(path.relative(parent,documents),relative)};
}

function protectedPaths(root: ProjectDirectory, write: boolean) {
  const paths = write ? protectedTargetsForMode("standard",root.cwd) : [...protectedCredentialPaths(), ...protectedControlPaths(root.cwd)];
  const output=privateOutputs.get(root);
  return [emHome(), ...paths].map(file => canonicalPolicyPath(file,root.cwd))
    .filter(file=>!output || !isWithin(file,output));
}

function checkRoot(root: ProjectDirectory, blocked: string[]) {
  if (!sameProjectDirectory(root, bindProjectDirectory(root.cwd))) throw new Error("资料目录已变化。");
  if (blocked.some(file => isWithin(file,root.cwd))) throw new Error("该目录不在本次文件操作范围内。");
}

function checkedPath(root: ProjectDirectory, relative: string, blocked: string[]) {
  const parts = relative.replace(/\\/g, "/").split("/");
  if (path.isAbsolute(relative) || parts.some(part => !part || part.startsWith(".") || /[:<>|?*"\x00-\x1f]/u.test(part) ||
      /[. ]$/u.test(part) || /^(?:con|nul|prn|aux|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/iu.test(part)))
    throw new Error("请使用授权目录内的正常相对路径。");
  let cursor = root.cwd;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const info = lstatSync(cursor, {throwIfNoEntry:false});
    if (!info) break;
    if (info.isSymbolicLink()) throw new Error("文件路径含重定向，请使用实际位置。");
  }
  const target = canonicalPolicyPath(path.resolve(root.cwd,...parts),root.cwd);
  if (!isWithin(root.cwd,target) || blocked.some(file => isWithin(file,target))) throw new Error("该位置不在本次文件操作范围内。");
  return target;
}

export function checkedFile(root: ProjectDirectory, relative: string, write = false) {
  const blocked = protectedPaths(root,write);
  checkRoot(root,blocked);
  const target=checkedPath(root,relative,blocked);
  const output=privateOutputs.get(root);
  if(output && target!==output)throw new Error("文件不属于本次私有交付范围。");
  return target;
}

/** The requested file was not created or changed, so an intent can be retried safely. */
export class FileNotWrittenError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause),{cause});
    this.name = "FileNotWrittenError";
  }
}

export function writeTextFile(root: ProjectDirectory, relative: string, mode: "create"|"append", body: string, privateBase?: {identity:string;sha256:string}) {
  const flags = (privateBase ? constants.O_RDWR : constants.O_WRONLY) | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) |
    (mode === "create" ? constants.O_CREAT | constants.O_EXCL : constants.O_APPEND);
  let target: string;
  let fd: number;
  try {
    checkText(body);
    const ext = path.extname(relative).toLowerCase();
    if (!noteExtensions.includes(ext) && !(mode === "create" && scriptExtensions.includes(ext))) throw new Error("支持新建文本笔记、表格或脚本草稿；追加仅用于文档。");
    target = checkedFile(root,relative,true);
    const existing = lstatSync(target,{throwIfNoEntry:false});
    if (mode === "create" && existing) throw new Error("文件已存在，请使用新文件名。");
    if (mode === "append" && (!existing?.isFile() || existing.nlink !== 1)) throw new Error("追加需要指定现有的普通文件。");
    if (mode === "create") {
      mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      target = checkedFile(root,relative,true);
    }
    fd = openSync(target,flags,0o600);
  } catch (error) { throw new FileNotWrittenError(error); }
  let started = false;
  try {
    const actual = fstatSync(fd,{bigint:true});
    const named = lstatSync(checkedFile(root, relative, true),{bigint:true});
    if (!actual.isFile() || actual.nlink !== 1n || named.dev !== actual.dev || named.ino !== actual.ino) throw new Error("目标必须为本次指定的普通文件。");
    let contentDigest: string | undefined;
    if(privateBase) {
      if(privateBase.identity!==actual.dev+":"+actual.ino || mode!=="append") throw new Error("原私人交付已被替换。");
      if(actual.size + BigInt(Buffer.byteLength(body)) > BigInt(maxMiBoFileBytes)) throw new Error("交付文件超过 20 MB。");
      const hash=createHash("sha256"),buffer=Buffer.alloc(64*1024);
      for(let at=0;at<Number(actual.size);) {
        const read=readSync(fd,buffer,0,Math.min(buffer.length,Number(actual.size)-at),at);
        if(!read) throw new Error("原私人交付内容已变化。");
        hash.update(buffer.subarray(0,read)); at+=read;
      }
      if(hash.copy().digest("hex")!==privateBase.sha256) throw new Error("原私人交付内容已变化。");
      contentDigest=hash.update(body).digest("hex");
    }
    started = true;
    writeFileSync(fd, body, "utf8");
    fsyncSync(fd);
    return {path:target, identity:actual.dev + ":" + actual.ino, size:fstatSync(fd).size,...(contentDigest?{contentDigest}:{})};
  } catch (error) {
    if (!started && mode === "append") throw new FileNotWrittenError(error);
    // Only remove an empty file that is still the regular file we just created.
    if (!started) {
      let removed = false;
      try {
        const actual = fstatSync(fd,{bigint:true});
        const file = checkedFile(root,relative,true);
        const named = lstatSync(file,{bigint:true});
        if (actual.isFile() && actual.nlink === 1n && actual.size === 0n && named.dev === actual.dev && named.ino === actual.ino) {
          unlinkSync(file);
          removed = true;
        }
      } catch { /* Identity could not be confirmed. Preserve the uncertain receipt. */ }
      if (removed) throw new FileNotWrittenError(error);
    }
    throw error;
  } finally {closeSync(fd);}
}

export interface MaterialAccess {
  directory?: ProjectDirectory;
  /** Checks cancellation, current project identity, host permissions and task scope. */
  check(write: boolean): void;
  save?: (name: string, body: string) => {path:string};
}

async function readMaterial(root: ProjectDirectory, relative: string | undefined, offset: number, blocked: string[]) {
  if (!relative || relative === ".") throw new Error("请选择要读取的项目文件。");
  const target = checkedPath(root,relative,blocked);
  const expected = lstatSync(target,{bigint:true});
  if (!expected.isFile() || expected.nlink !== 1n) throw new Error("请选择项目中的普通文本文件。");
  const file = await open(target,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat({bigint:true});
    checkRoot(root,blocked);
    const named = lstatSync(checkedPath(root,relative,blocked),{bigint:true});
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== expected.dev || stat.ino !== expected.ino || stat.dev !== named.dev || stat.ino !== named.ino)
      throw new Error("请选择项目中的普通文本文件。");
    const size = Number(stat.size);
    const buf = Buffer.alloc(Math.min(16000,Math.max(0,size-offset)));
    const { bytesRead } = await file.read(buf,0,buf.length,offset);
    const bytes = buf.subarray(0,bytesRead);
    if (bytes.includes(0)) throw new Error("不支持二进制资料。");
    const hasMore = bytesRead > 0 && bytesRead === buf.length && offset + bytesRead < size;
    let text: string;
    try { text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes,{stream:hasMore}); }
    catch { throw new Error("不支持二进制或非 UTF-8 资料，请使用工具返回的下一页偏移。"); }
    // The decoder retains an incomplete character at the end of a page. Read its bytes on the next page.
    return {path:relative,text,nextOffset:hasMore ? offset + Buffer.byteLength(text) : undefined};
  } finally { await file.close(); }
}

async function scanMaterials(root: ProjectDirectory, relative: string | undefined, query: string | undefined,
    find: boolean, offset: number, blocked: string[], signal?: AbortSignal) {
  const folders = [relative === "." ? undefined : relative];
  const paths: string[] = [];
  const scanLimit = 5000, pageEnd = offset+100;
  let scanned = 0, skipped = 0;
  for (const folder of folders) {
    if (scanned >= scanLimit || paths.length > pageEnd) break;
    signal?.throwIfAborted();
    checkRoot(root,blocked);
    try {
      const dir = await opendir(folder ? checkedPath(root,folder,blocked) : root.cwd);
      for await (const entry of dir) {
        signal?.throwIfAborted();
        if (++scanned > scanLimit) break;
        const lower = entry.name.toLowerCase();
        if (entry.name.startsWith(".") || (!entry.isFile() && !entry.isDirectory()) || lower === "node_modules") continue;
        const candidate = path.join(folder ?? "",entry.name);
        try { checkedPath(root,candidate,blocked); } catch { continue; }
        if (!query || lower.includes(query)) paths.push(candidate);
        if (find && entry.isDirectory()) folders.push(candidate);
        if (paths.length > pageEnd) break;
      }
    } catch (error) {
      if (folder === folders[0] || !["ENOENT","EACCES","EPERM","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      skipped++;
    }
  }
  return {paths:paths.slice(offset,pageEnd),nextOffset:paths.length > pageEnd ? pageEnd : undefined,
    limited:scanned >= scanLimit || skipped > 0, ...(skipped ? { skipped } : {})};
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
        const input = z.object({action:z.enum(["list","find","read"]),path:z.string().max(1024).optional(),query:z.string().min(1).max(1024).optional(),offset:z.number().int().nonnegative().default(0)}).strict().parse(raw);
        access.check(false); signal?.throwIfAborted();
        const blocked = protectedPaths(root,false);
        checkRoot(root,blocked);
        if (input.action === "find" && !input.query) throw new Error("查找文件需要 query。");
        const result = input.action === "read" ? await readMaterial(root,input.path,input.offset,blocked)
          : await scanMaterials(root,input.path,input.query?.toLowerCase(),input.action === "find",input.offset,blocked,signal);
        checkRoot(root,blocked);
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
  const location=documentLocation(path.join("EasyMint","MintBot",owner,name));
  const home=path.resolve(emHome());
  if(path.resolve(documentsDirectory())===path.join(home,"documents")){
    // This mapping is supplied by the standalone host, not by model tool arguments.
    if(path.isAbsolute(owner)||owner.split(/[/\\]/u).some(part=>!part||part.startsWith("."))||
      path.basename(name)!==name||name.includes("\\"))throw new Error("无效的私有交付位置。");
    const output=path.join(canonicalPolicyPath(home,home),"documents","EasyMint","MintBot",owner,name);
    if(!isWithin(location.root.cwd,output))throw new Error("私有交付目录含重定向。");
    privateOutputs.set(location.root,output);
  }
  return location;
}

export function sameDeliveredFile(file: string, identity: string) {
  try {
    if (realpathSync.native(file) !== file) return false;
    const stat = lstatSync(file,{bigint:true});
    return stat.isFile() && stat.nlink === 1n && identity === stat.dev + ":" + stat.ino;
  } catch { return false; }
}
