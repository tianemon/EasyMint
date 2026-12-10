import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, open, opendir, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { emHome, resolveHome } from "../utils/paths";
import { MACHINE_TOOL_COMMANDS } from "./memory/machine-profile";
import { MACHINE_CACHE_MS } from "./memory/memory-source";
import { isWithin, protectedControlPaths, protectedCredentialPaths, protectedWriteRoots } from "./permission/access-policy";
import { developmentRuntimeFor } from "./permission/development-runtime";
import { toolPathEntries } from "./permission/execution-context";
import { getDefineToolFn } from "./pi-sdk";
import type { ProjectDirectory } from "./project-directory";

const tools = [
  ...MACHINE_TOOL_COMMANDS.map(({name,command,pattern}) => {
    const [executable,...args] = command.split(" ");
    return {name,executables:[executable!],args,pattern};
  }),
  {name:"python",executables:["python3","python"],args:["-I","--version"],pattern:/\d+\.\d+(?:\.\d+)?/u},
];
type ToolObservation = {name:string;status:"detected";version:string;path:string}
  | {name:string;status:"not_found"}
  | {name:string;status:"probe_failed";path:string;reason:"timeout"|"version_unreadable"|"execution_failed"};

function launchVersion(file: string, args: string[], environment: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve,reject) => {
    execFile(file,args,{cwd:os.tmpdir(),shell:false,windowsHide:true,env:environment,encoding:"utf8",maxBuffer:4096,timeout:2500,signal},
      (error,stdout,stderr) => error ? reject(error) : resolve(stdout + "\n" + stderr));
  });
}

function versionEnvironment(directories: string[], source: NodeJS.ProcessEnv) {
  const environment: NodeJS.ProcessEnv = {PATH:directories.join(path.delimiter), LANG:"C", LC_ALL:"C",
    COREPACK_ENABLE_NETWORK:"0",COREPACK_ENABLE_AUTO_PIN:"0",npm_config_logs_max:"0",PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS:"false"};
  if (process.platform === "win32") {
    for (const key of ["SystemRoot","windir","ComSpec","PATHEXT","USERPROFILE","APPDATA","LOCALAPPDATA","TEMP","TMP"]) {
      const value = Object.entries(source).find(([actual]) => actual.toLowerCase() === key.toLowerCase())?.[1];
      if (value) environment[key] = value;
    }
  } else if (source.HOME) environment.HOME = source.HOME;
  return environment;
}

async function findExecutable(names: string[], directories: string[], signal?: AbortSignal) {
  const suffixes = process.platform === "win32" ? [".exe",".com",".cmd",".bat"] : [""];
  for (const directory of directories) for (const name of names) for (const suffix of suffixes) {
    signal?.throwIfAborted();
    if (process.platform === "win32" && name.startsWith("python") && /[\\/]Microsoft[\\/]WindowsApps(?:[\\/]|$)/iu.test(directory)) continue;
    const candidate = path.join(directory,name + suffix);
    try {
      const file = await realpath(candidate);
      await access(file,constants.X_OK);
      if ((await lstat(file)).isFile()) return {candidate,file};
    } catch { /* This directory does not provide an executable for the fixed probe. */ }
  }
}

/** The foreground tool shares the established five-minute probe window with machine snapshots. */
export function createRuntimeReader(launch = launchVersion, now = Date.now, source = process.env) {
  const cache = new Map<string,{sampledAt:number;tools:ToolObservation[]}>();
  return async (project: ProjectDirectory | undefined, refresh: boolean, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const configured = process.platform === "win32" ? Object.entries(source).find(([key]) => key.toUpperCase()==="PATH")?.[1] : source.PATH;
    const managed = project ? toolPathEntries(developmentRuntimeFor(project.cwd)) : [];
    const pathEntries = [...new Set([...managed,...(configured ?? "").split(path.delimiter).filter(entry=>path.isAbsolute(entry))])];
    const directories = pathEntries.slice(0,128);
    const key = JSON.stringify(directories);
    for (const [id,value] of cache) if (now()-value.sampledAt >= MACHINE_CACHE_MS) cache.delete(id);
    const previous = cache.get(key);
    if (!refresh && previous) return {...previous,cached:true,limited:pathEntries.length > directories.length};
    const observations = await Promise.all(tools.map(async ({name,executables,args,pattern}): Promise<ToolObservation> => {
      const found = await findExecutable(executables,directories,signal);
      if (!found) return {name,status:"not_found"};
      try {
        // Batch launchers may run arbitrary commands through the user's shell. Report the path without running one.
        if (process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(found.candidate)) return {name,status:"probe_failed",path:found.file,reason:"execution_failed"};
        const output = await launch(found.file,args,versionEnvironment(directories,source),signal);
        const version = output.match(pattern)?.[0].replace(/^v/u,"");
        return version ? {name,status:"detected",version,path:found.file} : {name,status:"probe_failed",path:found.file,reason:"version_unreadable"};
      } catch (error) {
        signal?.throwIfAborted();
        return {name,status:"probe_failed",path:found.file,reason:(error as {killed?:boolean}).killed?"timeout":"execution_failed"};
      }
    }));
    signal?.throwIfAborted();
    const result = {sampledAt:now(),tools:observations};
    cache.set(key,result);
    return {...result,cached:false,limited:pathEntries.length > directories.length};
  };
}

async function protectedDirectories(root: string) {
  // On Windows the drive probe used by write policy can block. Environment discovery needs only the known system roots.
  const system = process.platform === "win32"
    ? [process.env.SystemRoot,process.env.WINDIR,process.env.ProgramData,process.env.ProgramFiles,process.env["ProgramFiles(x86)"]].filter((item): item is string => !!item)
    : protectedWriteRoots();
  return Promise.all([emHome(),...system,...protectedCredentialPaths(),...protectedControlPaths(root)].map(async file=>{
    const normalized = path.resolve(file);
    return realpath(normalized).catch(()=>normalized);
  }));
}

async function probeDirectory(directory: string, boundary: string, blocked: string[]) {
  const stat = await lstat(directory,{bigint:true});
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("目录不可扫描或包含重定向。");
  const actual = await realpath(directory);
  if (!isWithin(boundary,actual) || blocked.some(file=>isWithin(file,actual))) throw new Error("该目录超出本机查询范围。");
  return {cwd:actual,directoryId:stat.dev + ":" + stat.ino};
}

const manifestLimit = 96 * 1024;
async function readManifest(root: ProjectDirectory, file: string) {
  const target = path.join(root.cwd,file);
  try {
    const named = await lstat(target,{bigint:true});
    if (!named.isFile() || named.nlink !== 1n || named.size>BigInt(manifestLimit) || await realpath(target)!==target) return;
    const handle = await open(target,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const actual = await handle.stat({bigint:true});
      if (!actual.isFile() || actual.nlink!==1n || actual.dev!==named.dev || actual.ino!==named.ino) return;
      const bytes = Buffer.alloc(manifestLimit+1);
      const {bytesRead} = await handle.read(bytes,0,bytes.length,0);
      if (bytesRead > manifestLimit) return;
      return bytes.subarray(0,bytesRead).toString("utf8").replace(/^\uFEFF/u,"");
    } finally { await handle.close(); }
  } catch { /* Missing, inaccessible or replaced metadata is not a declaration. */ }
}

async function projectDeclarations(project: ProjectDirectory, signal?:AbortSignal) {
  const blocked = await protectedDirectories(project.cwd);
  const check = async () => {
    signal?.throwIfAborted();
    const current = await probeDirectory(project.cwd,project.cwd,blocked);
    if (current.directoryId!==project.directoryId) throw new Error("项目目录已变化，请重新查询。");
  };
  await check();
  const files = ["package.json","package-lock.json",".node-version",".nvmrc",".python-version","pyproject.toml"] as const;
  const [pkg,lock,node,nvm,python,pyproject] = await Promise.all(files.map(file=>readManifest(project,file)));
  await check();
  const rows: Array<{tool:string;constraint:string;source:string}> = [];
  const add = (tool: string, constraint: unknown, source: string) => {
    if (typeof constraint!=="string") return;
    const value = constraint.trim();
    if (/^(?=.{1,80}$)(?:lts\/[a-z*]+|[\d<>=~^vVxX.*|, +!\-]+)$/u.test(value)) rows.push({tool,constraint:value,source});
  };
  try {
    const object = JSON.parse(pkg ?? "null");
    add("node",object?.engines?.node,"package.json#engines.node");
    const manager = typeof object?.packageManager==="string" && /^(npm|pnpm|yarn|bun)@(\d+(?:\.\d+){0,2}(?:-[a-z0-9.]+)?)(?:\+sha\d+\.[a-f0-9]+)?$/iu.exec(object.packageManager);
    if (manager) rows.push({tool:manager[1]!,constraint:manager[2]!,source:"package.json#packageManager"});
  } catch { /* malformed manifest */ }
  try { add("node",JSON.parse(lock ?? "null")?.packages?.[""]?.engines?.node,"package-lock.json#packages[''].engines.node"); }
  catch { /* malformed lockfile */ }
  add("node",node,".node-version");add("node",nvm,".nvmrc");add("python",python,".python-version");
  add("python",/^\s*requires-python\s*=\s*['"]([^'"\n]+)['"]/mu.exec(pyproject ?? "")?.[1],"pyproject.toml#requires-python");
  return rows;
}

const scanDepth = 2, scanLimit = 1200, folderLimit = 180, pageSize = 20;
const skippedFolders = new Set(["node_modules","vendor","dist","build","out","target","coverage","pods","bower_components"]);
const projectMarkers = new Set([".git","package.json","pyproject.toml","requirements.txt","cargo.toml","go.mod","pom.xml","build.gradle","build.gradle.kts","cmakelists.txt","package.swift","pubspec.yaml","composer.json"]);
type RegisteredProject = {id:string;name:string;path:string;exists:boolean};

async function discoverProjects(inputRoot: string, registered: RegisteredProject[], query: string|undefined, signal?:AbortSignal, authorizedRoot?:string) {
  const requested = path.resolve(resolveHome(inputRoot));
  if (requested===path.parse(requested).root) throw new Error("请选择项目父目录或明确的子目录，查找不扫描整块磁盘。");
  const boundary = authorizedRoot ?? await realpath(requested);
  const blocked = await protectedDirectories(boundary);
  const root = await probeDirectory(requested,boundary,blocked);
  const known = new Set(await Promise.all(registered.map(p=>realpath(p.path).catch(()=>path.resolve(p.path)))));
  const folders = [{path:root.cwd,depth:0}], found: Array<{name:string;path:string;markers:string[]}> = [];
  let entries=0, scanned=0, skipped=0;
  for (const folder of folders) {
    signal?.throwIfAborted();
    if (entries>=scanLimit || scanned>=folderLimit) break;
    scanned++;
    try {
      const bound = await probeDirectory(folder.path,root.cwd,blocked);
      if (bound.cwd!==folder.path) continue;
      const dir = await opendir(bound.cwd), markers:string[]=[];
      for await (const entry of dir) {
        signal?.throwIfAborted();
        if (++entries>scanLimit) break;
        const lower = entry.name.toLowerCase();
        if (!entry.isSymbolicLink() && (entry.isFile() || lower===".git" && entry.isDirectory()) &&
            (projectMarkers.has(lower) || lower.endsWith(".sln"))) markers.push(entry.name);
        if (folder.depth<scanDepth && folders.length<folderLimit+1 && entry.isDirectory() && !entry.name.startsWith(".") && !skippedFolders.has(lower)) {
          const candidate = path.join(bound.cwd,entry.name);
          if (!blocked.some(file=>isWithin(file,candidate))) folders.push({path:candidate,depth:folder.depth+1});
        }
      }
      const name = path.basename(bound.cwd);
      if (markers.length && !known.has(bound.cwd) && (!query || name.toLowerCase().includes(query))) found.push({name,path:bound.cwd,markers:markers.sort()});
    } catch (error) {
      signal?.throwIfAborted();
      if (!folder.depth) throw error;
      skipped++;
    }
  }
  signal?.throwIfAborted();
  const current = await probeDirectory(requested,boundary,blocked);
  if (current.directoryId!==root.directoryId) throw new Error("查找目录在扫描期间变化，请重查。");
  return {root:root.cwd,candidates:found.sort((a,b)=>a.path.localeCompare(b.path)),scanned,skipped,sampledAt:Date.now(),
    limited:entries>=scanLimit || folders.length>scanned,limits:{depth:scanDepth,directories:folderLimit,entries:scanLimit}};
}

const discoveryIntent = /(?:查找|找|扫描|搜索|列出|有哪些|在哪|未登记|没登记).{0,30}(?:项目|工程|仓库)|(?:项目|工程|仓库).{0,20}(?:在哪|未登记|没登记|有哪些)|\b(?:find|search|scan|list|locate|unregistered)\b.{0,48}\b(?:project|repo|repository)s?\b/iu;
const negativeScan = /(?:不要|不用|请勿|禁止|不需要|不必).{0,12}(?:找|扫描|列出|搜索)|\b(?:do not|don't|never)\s+(?:scan|search|find|list)\b/iu;
const quotedDiscovery = /假设|举例|例如|转述|(?:同事|别人|客户|对方|他|她).{0,18}(?:说|写|要求)|\b(?:suppose|example|said|wrote)\b/iu;
function userWords(user: string, literal?: string) {
  const omitted = (text: string) => " ".repeat(text.length);
  return user.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu,omitted).replace(/^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu,omitted)
    .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|(?<![a-z])'[^'\n]+'(?![a-z])|`[^`\n]*`/giu,quote=>quote.slice(1,-1)===literal?quote:omitted(quote))
    .split(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu)[0] ?? "";
}

function discoveryClauses(prose: string) {
  return prose.split(/[。；;！!？?\n]/u).filter(sentence=>!quotedDiscovery.test(sentence)).flatMap(sentence=>sentence.split(/[，,]/u))
    .filter(clause=>discoveryIntent.test(clause) && !negativeScan.test(clause));
}

function rootPermission(user: string, root: string) {
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const exact = new RegExp(`(?<![a-zA-Z0-9_./\\\\~:-])${escaped}(?![a-zA-Z0-9_./\\\\~:-])`,process.platform==="win32"?"giu":"gu");
  const prose = userWords(user,root);
  let marker = "\uE000";
  while (prose.includes(marker)) marker += "\uE000";
  return discoveryClauses(prose.replace(exact,marker)).some(clause=>clause.includes(marker));
}

const readRuntime = createRuntimeReader();
export async function createMintBotEnvironmentTool(options: {
  user:string;signal:AbortSignal; background?:boolean;
  defaultProjectDir:()=>string;projects:()=>RegisteredProject[];
  project:(name:string)=>Promise<ProjectDirectory & {project:{id:string;name:string}}>;
  noteLocalEvidence?:(projectId?:string)=>Record<string,unknown>|void;
  runtime?: ReturnType<typeof createRuntimeReader>;
}) {
  const define = await getDefineToolFn();
  const scanCache = new Map<string,Awaited<ReturnType<typeof discoverProjects>>>();
  const inputSchema = z.discriminatedUnion("action",[
    z.object({action:z.literal("query"),project:z.string().trim().min(1).max(300).optional(),refresh:z.boolean().optional()}).strict(),
    z.object({action:z.literal("find_projects"),root:z.string().trim().min(1).max(1024).optional(),query:z.string().trim().max(200).optional(),offset:z.number().int().min(0).max(folderLimit).default(0)}).strict(),
  ]);
  return define({
    name:"local_environment",label:"查看本机环境",
    description:"按需只读查询 MiBo 运行主机的工具与版本，或浅层查找该主机上未登记的工程。query 可指定主机的登记项目以查看运行区和版本声明，明确问现状时设 refresh；find_projects 默认使用设置中的项目路径，可选择范围内的子目录；扩大范围需要用户指定目录。返回采样时间和可见范围。",
    parameters:{type:"object",properties:{action:{type:"string",enum:["query","find_projects"]},project:{type:"string"},refresh:{type:"boolean"},root:{type:"string"},query:{type:"string"},offset:{type:"integer",minimum:0}},required:["action"]},
    async execute(_id,raw,signal) {
      const stop = signal ? AbortSignal.any([signal,options.signal]) : options.signal;
      stop.throwIfAborted();
      const input = inputSchema.parse(raw);
      let result: unknown;
      let projectEvidence: string|undefined;
      if (input.action==="query") {
        const project = input.project ? await options.project(input.project) : undefined;
        projectEvidence=project?.project.id;
        const refresh = !!input.refresh && (!options.background || /现在|当前|最新|刷新|重新(?:检查|检测|查询)|\b(?:now|refresh|current|latest)\b/iu.test(userWords(options.user)));
        const declarations = project ? await projectDeclarations(project,stop) : undefined;
        const snapshot = await (options.runtime ?? readRuntime)(project,refresh,stop);
        result = {scope:project?"project_runtime_and_em_path":"em_process_path",platform:process.platform,arch:process.arch,...snapshot,
          ...(project ? {project:{id:project.project.id,name:project.project.name,path:project.cwd},declarations} : {})};
      } else {
        const configuredRoot = options.defaultProjectDir();
        const root = input.root ?? configuredRoot;
        if (!root) throw new Error("未设置默认项目路径，请给出明确的查找目录。");
        let withinConfigured = !input.root;
        let authorizedRoot: string | undefined;
        if (input.root) {
          if (!path.isAbsolute(input.root) && !/^~[/\\]/u.test(input.root)) throw new Error("请使用绝对查找目录。");
          if (configuredRoot) {
            const configured = await realpath(path.resolve(resolveHome(configuredRoot))).catch(()=>undefined);
            const requested = await realpath(path.resolve(resolveHome(input.root))).catch(()=>undefined);
            withinConfigured = !!configured && !!requested && isWithin(configured,requested);
            if (withinConfigured) authorizedRoot = configured;
          }
          if (!withinConfigured && !rootPermission(options.user,input.root))
            throw new Error("查找范围超出默认项目目录，请在本轮用户明确指定另一个绝对目录。");
        }
        if (options.background && withinConfigured && !discoveryClauses(userWords(options.user)).length) {
          return {content:[{type:"text" as const,text:JSON.stringify({scope:"configured_project_root",status:"scope_only"})}],details:{}};
        }
        const key = JSON.stringify([root,input.query,authorizedRoot]);
        const scan = (input.offset>0 ? scanCache.get(key) : undefined) ?? await discoverProjects(root,options.projects(),input.query?.toLowerCase(),stop,authorizedRoot);
        scanCache.set(key,scan);
        const {candidates,...info} = scan;
        const end = input.offset+pageSize;
        result = {scope:input.root?"user_selected_directory":"configured_project_root",...info,candidates:candidates.slice(input.offset,end),nextOffset:end<candidates.length?end:undefined};
      }
      stop.throwIfAborted();
      return {content:[{type:"text" as const,text:JSON.stringify(result)}],details:options.noteLocalEvidence?.(projectEvidence) ?? {}};
    },
  });
}
