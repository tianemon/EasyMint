import {petAvatars} from "../../shared/mibo-pet";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { isPathWithinDirectory } from "../utils/paths";
import { botConfiguration, botTaskFile } from "./mintbot-generation";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotHandoff, openRun } from "./mintbot-handoff";
import { atomicWrite, lockConfigDirectory } from "./native-config-storage";

export const transferredMiBo = "mibo-transferred.json";
const botFile = /^(?:mintbot_[0-9a-f-]{36}\.jsonl|control\.json|profile\.json|preferences\.json|inputs\.sqlite(?:-wal)?|personal-(?:todos|pages)\.sqlite)$/iu;
const botGroup = /^mintbot_[0-9a-f-]{36}$/iu;
const botChild = /^(?:(?:research|work|parent|peer)-[0-9a-f-]{36}\.jsonl|tasks\.json|dialogues\.sqlite)$/iu;
const memoryName = "BOT_MEMORY.md";
const scheduleLocation = path.join("scheduled-tasks","schedules.sqlite");

function copyFile(source: string, target: string) {
  if (!lstatSync(source).isFile()) throw new Error("MiBo 数据包含无法验证的文件引用。");
  cpSync(source, target);
}

function copyBot(source: string, target: string) {
  if (!lstatSync(source).isDirectory()) throw new Error("MiBo 数据目录已被替换。");
  mkdirSync(target);
  for (const name of readdirSync(source)) {
    const from = path.join(source,name), to = path.join(target,name);
    if (botFile.test(name)) copyFile(from, to);
    else if(name==="characters"){
      if(!lstatSync(from).isDirectory())throw new Error("形象目录无效");
      for(const avatar of petAvatars){
        const folder=path.join(from,avatar);
        if(!existsSync(folder))continue;
        if(!lstatSync(folder).isDirectory())throw new Error("形象目录无效");
        const output=path.join(to,avatar);
        mkdirSync(output,{recursive:true});
        for(const file of ["BASE.md","personality.json","GROWTH.md"]){
          const input=path.join(folder,file);
          if(existsSync(input))copyFile(input,path.join(output,file));
        }
      }
    }
    else if (botGroup.test(name)) {
      if (!lstatSync(from).isDirectory()) throw new Error("MiBo 会话目录已被替换。");
      mkdirSync(to);
      for (const child of readdirSync(from)) {
        if (botChild.test(child)) copyFile(path.join(from, child), path.join(to, child));
        if(child==="agents"){
          const agents=path.join(from,child), dest=path.join(to,child);
          if(!lstatSync(agents).isDirectory())throw Error("MiBo 会话目录已被替换。");
          mkdirSync(dest,{mode:0o700});
          for(const file of readdirSync(agents)){
            if(file==="index.sqlite"||/^[a-f0-9-]{36}\.jsonl$/iu.test(file))copyFile(path.join(agents,file),path.join(dest,file));
          }
        }
      }
    }
  }
}

function selectedSchedules(source: string, destination: string) {
  if (!existsSync(source)) return;
  mkdirSync(path.dirname(destination),{recursive:true});
  const old = new DatabaseSync(source,{readOnly:true});
  const next = new DatabaseSync(destination);
  try {
    old.exec("BEGIN");
    const plans = old.prepare("SELECT * FROM schedules WHERE json_extract(definition,'$.sessionTarget.kind')='mintbot' OR json_extract(definition,'$.botOrigin') IS NOT NULL").all();
    if (!plans.length) return;
    next.exec("BEGIN; CREATE TABLE schedules(id TEXT PRIMARY KEY, revision INTEGER NOT NULL,state TEXT NOT NULL,next_at INTEGER,definition TEXT NOT NULL,session_file TEXT); CREATE TABLE schedule_runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,scheduled_at INTEGER NOT NULL,state TEXT NOT NULL,result TEXT,UNIQUE(task_id,scheduled_at));");
    const plan = next.prepare("INSERT INTO schedules VALUES (?,?,?,NULL,?,NULL)");
    const history = next.prepare("INSERT INTO schedule_runs VALUES (?,?,?,?,?)");
    const compressed = old.prepare("PRAGMA table_info(schedule_runs)").all().some(item=>item.name==="result_body_id");
    const runs = old.prepare(compressed
      ? "SELECT r.id,r.scheduled_at,r.state,COALESCE(b.body,r.result) AS result FROM schedule_runs r LEFT JOIN schedule_result_bodies b ON b.id=r.result_body_id WHERE r.task_id=?"
      : "SELECT id,scheduled_at,state,result FROM schedule_runs WHERE task_id=?");
    for (const row of plans) {
      if (typeof row.id !== "string" || typeof row.revision !== "number" || typeof row.definition !== "string") throw new Error("不能保存未知格式的定时计划。");
      plan.run(row.id,row.revision,row.state==="ended"?"ended":"paused",row.definition);
      for (const run of runs.all(row.id)) {
        if (typeof run.id !== "string" || typeof run.scheduled_at !== "number" || typeof run.state !== "string") throw new Error("定时执行记录无效。");
        history.run(run.id,row.id,run.scheduled_at,["running","queued"].includes(run.state)?"interrupted":run.state,
          typeof run.result === "string" ? run.result : null);
      }
    }
    next.exec("COMMIT");
  } finally { old.close(); next.close(); }
}

export function transferMiBoOut(root: string, output: string) {
  if (isPathWithinDirectory(root,output) || existsSync(output)) throw new Error("请选择数据目录外尚未创建的交接目录。");
  const release = lockConfigDirectory(path.join(root,".mibo-runtime-owner"));
  const id = randomUUID();
  let created = false;
  try {
    const bot = path.join(root,"mintbot");
    const config = botConfiguration(bot);
    if (!config) throw new Error("MiBo 尚未初始化，没有可交接的会话。");
    if (existsSync(path.join(root,transferredMiBo)) || config.purge) throw new Error("请先核对正在进行的 MiBo 数据交接或清理。");
    if (new MintBotInputs(bot,config.generation).pending() ||
      new MintBotHandoff(botTaskFile(bot,config.generation),() => {}).all().some(item=>openRun(item.state) || item.state==="waiting")) {
      throw new Error("请等待 MiBo 当前输入和任务收尾，再交接数据。");
    }
    mkdirSync(output,{mode:0o700});
    created = true;
    copyBot(bot,path.join(output,"mintbot"));
    const memory = path.join(root,"memory",memoryName);
    if (existsSync(memory)) cpSync(memory,path.join(output,memoryName));
    selectedSchedules(path.join(root,scheduleLocation),path.join(output,scheduleLocation));
    atomicWrite(path.join(output,"transfer.json"),JSON.stringify({version:1,id}));
    // Prevent two services from independently continuing this same conversation.
    atomicWrite(path.join(root,transferredMiBo),JSON.stringify({id,at:Date.now()}));
  } catch (error) {
    if (created) rmSync(output,{recursive:true,force:true});
    throw error;
  } finally { release(); }
  return {id,output};
}

export function transferMiBoIn(root: string, input: string) {
  if (isPathWithinDirectory(root,input)) throw new Error("请选择数据目录外的交接目录。");
  const release = lockConfigDirectory(path.join(root,".mibo-runtime-owner"));
  let stage: string | undefined;
  const bot = path.join(root,"mintbot");
  const mem = path.join(root,"memory",memoryName);
  const schedules = path.join(root,scheduleLocation);
  const moved: string[] = [];
  try {
    stage = mkdtempSync(path.join(root,".mibo-import-"));
    const token = path.join(input,"transfer.json");
    const {id} = z.object({version:z.literal(1),id:z.uuid()}).strict().parse(JSON.parse(readFileSync(token,"utf8")));
    if ([bot,mem,schedules,path.join(root,transferredMiBo)].some(existsSync)) throw new Error("请把会话接续到尚未初始化的 MiBo 数据目录。");
    const importedBot = path.join(stage,"mintbot");
    copyBot(path.join(input,"mintbot"),importedBot);
    if (!botConfiguration(importedBot)) throw new Error("交接包缺少 MiBo 会话配置。");
    for (const [relative,dest] of [[memoryName,mem],[scheduleLocation,schedules]]) {
      const file = path.join(input,relative);
      if (!existsSync(file)) continue;
      if (!lstatSync(file).isFile()) throw new Error("交接包包含无效的文件引用。");
      const next = path.join(stage,path.basename(dest));
      cpSync(file,next);
      mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
      renameSync(next,dest);
      moved.push(dest);
    }
    renameSync(importedBot,bot);
    moved.push(bot);
    renameSync(token,path.join(input,"transfer.applied.json"));
    return {id,root};
  } catch (error) {
    for (const place of moved.reverse()) rmSync(place,{recursive:true,force:true});
    throw error;
  } finally { if (stage) rmSync(stage,{recursive:true,force:true}); release(); }
}
