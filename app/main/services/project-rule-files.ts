import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {isWithin,pathHitsAny,protectedCredentialPaths} from "./permission/access-policy";
import {atomicWrite} from "./native-config-storage";
import type { MintRuleSource } from "../../shared/mint-rules";

export interface ProjectRuleFile {path:string;content:string}
const NATIVE_RULES = ["AGENTS.override.md","AGENTS.md","AGENTS.MD"];
const PRIMARY = [...NATIVE_RULES,"CLAUDE.md","CLAUDE.MD","CODEBUDDY.md","CODEBUDDY.MD"];
const ADDITIONAL = [".claude/CLAUDE.md",".codebuddy/CODEBUDDY.md",".cursorrules",".github/copilot-instructions.md"];
const UNSUPPORTED = [".cursor/rules",".github/instructions"];
const OPTIONAL = new Set(["ENOENT","ENOTDIR","EACCES","EPERM","EISDIR","ELOOP","EIO","EBUSY"]);
const revisions=new Map<string,number>();
export interface ProjectRuleOwnership {hash:string;baseBytes:number;revision?:string;preparedHash?:string}
const seededRules=new Map<string,ProjectRuleOwnership>();
const contentHash=(content:string|Buffer)=>createHash("sha256").update(content).digest("hex");
let revision=0;
export function markProjectRuleChanged(file:string):void {
  const absolute=path.resolve(file),base=path.basename(absolute);
  if(![...PRIMARY,".cursorrules","copilot-instructions.md"].some(name=>name.toLowerCase()===base.toLowerCase()))return;
  let dir=path.dirname(absolute);if([".claude",".codebuddy",".github"].includes(path.basename(dir).toLowerCase()))dir=path.dirname(dir);
  try{dir=fs.realpathSync(dir);}catch(error){if(!optional(error))throw error;}
  revisions.set(process.platform==="win32"?dir.toLowerCase():dir,++revision);
}
export function projectRuleRevision(cwd:string,agentDir?:string):number {
  const directories=projectRuleDirectories(cwd);
  if(agentDir)directories.push(canonicalDirectory(agentDir));
  return directories.reduce((value,dir)=>Math.max(value,revisions.get(process.platform==="win32"?dir.toLowerCase():dir) ?? 0),0);
}
function canonicalDirectory(dir:string):string {
  try{return fs.realpathSync(dir);}catch(error){if(!optional(error))throw error;return path.resolve(dir);}
}
function optional(error:unknown):error is NodeJS.ErrnoException {return error instanceof Error && OPTIONAL.has((error as NodeJS.ErrnoException).code ?? "");}
export function projectRuleDirectories(cwd:string,canonical=true):string[] {
  const result:string[]=[];let dir=path.resolve(cwd);if(canonical)try{dir=fs.realpathSync(dir);}catch(error){if(!optional(error))throw error;}
  for(;;){result.unshift(dir);const parent=path.dirname(dir);if(parent===dir)return result;dir=parent;}
}

export function candidatePath(dir:string,name:string):string {
  let current=dir;
  for(const part of name.split("/")){
    const direct=path.join(current,part);if(fs.lstatSync(direct,{throwIfNoEntry:false})){current=direct;continue;}
    const match=fs.readdirSync(current).find(entry=>entry.toLowerCase()===part.toLowerCase());current=path.join(current,match ?? part);
    if(!match)return direct;
  }return current;
}
function readRule(file:string,cwd:string,confinedRoot?:string):string {
  const canonical=fs.realpathSync(file);
  const relative = path.relative(canonicalDirectory(os.homedir()), canonical).split(path.sep).join("/").toLowerCase();
  if (relative === ".claude/claude.md" || relative === ".codex/agents.md" || relative === ".codex/agents.override.md") {
    throw Object.assign(new Error("其他工具的全局规则仅供用户预览"), { code: "EACCES" });
  }
  if (confinedRoot && !isWithin(fs.realpathSync(confinedRoot), canonical) &&
      canonical !== path.resolve(fs.realpathSync(cwd),path.relative(cwd,file))) {
    throw Object.assign(new Error("规则链接超出本次项目范围"),{code:"EACCES"});
  }
  if(pathHitsAny(canonical,protectedCredentialPaths(),cwd))throw Object.assign(new Error("规则目标属于受控或敏感资料"),{code:"EACCES"});
  return fs.readFileSync(canonical,"utf8").replace(/^\uFEFF/u,"");
}

/** Discovery and loading use the same ordered adapters. An unreadable/empty
 * selected file is still an existing user choice, never permission to seed. */
export function discoverProjectRules(cwd:string,ancestors=true,confinedRoot?:string,trace?:MintRuleSource[]) {
  const home=canonicalDirectory(os.homedir());
  // A worktree can itself live beneath ~/.codex or ~/.claude. These
  // global configuration directories are not project instruction layers.
  const dirs=(ancestors?projectRuleDirectories(cwd):[path.resolve(cwd)])
    .filter(dir => !["", ".claude", ".codex"].includes(
      path.relative(home, ancestors ? dir : canonicalDirectory(dir)).toLowerCase()));
  return discoverRuleFiles(dirs,[...PRIMARY,...ADDITIONAL],UNSUPPORTED,confinedRoot,trace);
}
function discoverRuleFiles(dirs: string[], candidates: string[], unsupported: string[], confinedRoot?: string,
  trace?: MintRuleSource[], scope: MintRuleSource["scope"] = "project") {
  const files: ProjectRuleFile[] = [], warnings: string[] = [];
  let hasExisting = false;
  for (const dir of dirs) {
    let selected: string | undefined;
    const seen = new Set<string>();
    for (const name of candidates) {
      if (selected && !trace) break;
      let file = path.join(dir, ...name.split("/"));
      try {
        file = candidatePath(dir, name);
        const entry = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!entry) continue;
        if (trace) {
          // On a case-insensitive volume AGENTS.md and AGENTS.MD can refer to one entry.
          const identity = entry.ino ? `${entry.dev}:${entry.ino}` : file;
          if (seen.has(identity)) continue;
          seen.add(identity);
        }
        if (selected) {
          // Probe names only. Never load the contents of a lower-priority file.
          trace?.push({ scope, path: file, state: "skipped", selectedInstead: selected });
          continue;
        }
        selected = file;
        hasExisting = true;
        if (!fs.statSync(file).isFile()) {
          warnings.push(`项目规则不是普通文件：${file}`);
          trace?.push({ scope, path: file, state: "unreadable" });
          continue;
        }
        const content = readRule(file, dir, confinedRoot);
        files.push({ path: file, content });
        trace?.push({ scope, path: file, state: content.trim() ? "loaded" : "empty", bytes: Buffer.byteLength(content) });
      } catch (error) {
        if (selected && selected !== file) continue;
        if (!optional(error)) throw error;
        if (!selected && (error.code === "ENOENT" || error.code === "ENOTDIR")) continue;
        hasExisting = true;
        selected = file;
        warnings.push(`项目规则未读取：${file}（${error.code}）`);
        trace?.push({ scope, path: file, state: "unreadable" });
      }
    }
    for (const name of unsupported) {
      let file = path.join(dir, ...name.split("/"));
      try {
        file = candidatePath(dir, name);
        if (fs.lstatSync(file, { throwIfNoEntry: false })) {
          hasExisting = true;
          warnings.push(`发现条件式项目规则，未自动解析，保留原入口：${file}`);
          trace?.push({ scope, path: file, state: "unsupported" });
        }
      } catch (error) {
        if (!optional(error)) throw error;
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") {
          hasExisting = true;
          warnings.push(`项目规则入口未检查：${file}（${error.code}）`);
          trace?.push({ scope, path: file, state: "unreadable" });
        }
      }
    }
  }
  return { files, warnings, hasExisting };
}

export function loadProjectRuleFiles(cwd: string, agentDir?: string, warn: (message: string) => void = console.warn,
  confined = false, trace?: MintRuleSource[]): ProjectRuleFile[] {
  const user = agentDir && fs.existsSync(agentDir)
    ? discoverRuleFiles([canonicalDirectory(agentDir)], NATIVE_RULES, [], agentDir, trace, "global")
    : { files: [], warnings: [] };
  const project = discoverProjectRules(cwd, true, confined ? cwd : undefined, trace);
  for (const warning of [...user.warnings, ...project.warnings]) warn(warning);
  return [...new Map([...user.files, ...project.files].map(file => [file.path, file])).values()];
}

export function initializeProjectRules(cwd:string,template:string,name:string,ancestors=true):string|undefined {
  const existing=discoverProjectRules(cwd,ancestors);if(existing.hasExisting)return existing.warnings.join("\n") || undefined;
  const file=path.join(cwd,"AGENTS.md");
  try {const content=template.replaceAll("{{PROJECT_NAME}}",()=>name);fs.writeFileSync(file,content,{flag:"wx",mode:0o600});seededRules.set(path.resolve(file),{hash:contentHash(content),baseBytes:Buffer.byteLength(content.trimEnd())});markProjectRuleChanged(file);}
  catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")return `默认项目规则未创建，原项目未覆盖：${(error as Error).message}`;}
}

export function initialProjectRuleOwnership(cwd:string):ProjectRuleOwnership|undefined {const owned=seededRules.get(path.resolve(cwd,"AGENTS.md"));return owned?{...owned}:undefined;}
export function finishInitialProjectProfile(cwd:string):void {seededRules.delete(path.resolve(cwd,"AGENTS.md"));}

/** The project registry, not setup status or a project-owned JSON file, supplies
 * this content proof. Changed text and non-regular replacements remain untouched. */
export function assertInitialProjectRules(cwd:string,owned:ProjectRuleOwnership):Buffer {
  const file=path.resolve(cwd,"AGENTS.md"),conflict=()=>new Error("项目规则已被修改、替换或无法验证所有权，已保留原文件；新配置未应用，请先核对项目规则");
  if(!owned||!/^[a-f0-9]{64}$/u.test(owned.hash)||!Number.isSafeInteger(owned.baseBytes)||owned.baseBytes<0)throw conflict();
  const selected=discoverProjectRules(cwd,false);if(selected.warnings.length||path.resolve(selected.files[0]?.path ?? cwd)!==file)throw conflict();
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});if(!stat?.isFile()||stat.isSymbolicLink())throw conflict();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW ?? 0));
  try{const opened=fs.fstatSync(fd),content=fs.readFileSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino||owned.baseBytes>content.length||contentHash(content)!==owned.hash)throw conflict();return content;}
  finally{fs.closeSync(fd);}
}
export function initialProjectProfileContent(content:Buffer,baseBytes:number,specification:string):string {return `${content.subarray(0,baseBytes).toString("utf8")}\n\n## 项目形态约定\n\n${specification.trim()}\n`;}
export function restoreInitialProjectRules(cwd:string,expected:ProjectRuleOwnership,previous:Buffer):void {assertInitialProjectRules(cwd,expected);const file=path.resolve(cwd,"AGENTS.md");atomicWrite(file,previous.toString("utf8"));seededRules.set(file,{hash:contentHash(previous),baseBytes:expected.baseBytes});markProjectRuleChanged(file);}

/** Retry may replace only the still-owned generated suffix, until session start
 * explicitly closes creation. Metadata is returned for the existing registry. */
export function applyInitialProjectProfile(cwd:string,specification:string,ownership=initialProjectRuleOwnership(cwd)):ProjectRuleOwnership|undefined {
  if(!ownership)return;
  const file=path.resolve(cwd,"AGENTS.md"),content=assertInitialProjectRules(cwd,ownership);
  const next=initialProjectProfileContent(content,ownership.baseBytes,specification),hash=contentHash(next);
  if(hash===ownership.hash)return {...ownership};
  atomicWrite(file,next);const owned={hash,baseBytes:ownership.baseBytes};seededRules.set(file,owned);markProjectRuleChanged(file);return {...owned};
}
