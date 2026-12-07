import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { bindProjectDirectory } from "./project-directory";
import { createMintBotHistoryTools } from "./mintbot-history-mcp";
import { registerProjectSessionDraft } from "./project-session-drafts";
import { botDirectory, botChildSessionFile, botSessionFile, botTaskFile } from "./mintbot-generation";
import { mintBotSessionDirectory } from "./mintbot-session-directory";
import { getDefineToolFn } from "./pi-sdk";

vi.mock("electron", () => ({app:{isPackaged:false}}));

it("groups journals by their owning workspace and relates tasks without reclassifying development sessions", async () => {
  const home = mkdtempSync(path.join(tmpdir(),"mibo-directory-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  try {
    const {SessionManager}=await import("@earendil-works/pi-coding-agent");
    const a=path.join(home,"A"), b=path.join(home,"B"), bot=path.join(home,"mintbot");
    const generation = randomUUID();
    const stem = "mintbot_" + generation;
    const sessionFile = botSessionFile(bot, generation);
    const directory = botDirectory(bot, generation);
    expect(sessionFile).toBe(path.join(bot, stem + ".jsonl"));
    expect(botTaskFile(bot, generation)).toBe(path.join(bot, stem, "tasks.json"));
    mkdirSync(a); mkdirSync(b); mkdirSync(directory,{recursive:true});
    const message={role:"user" as const,content:"本地会话夹具",timestamp:Date.now()};
    const main = SessionManager.create(bot, bot);
    main.setSessionFile(sessionFile);
    main.appendMessage(message);
    const unrelated = SessionManager.create(bot, bot);
    unrelated.setSessionFile(path.join(bot, "work-" + randomUUID() + ".jsonl"));
    unrelated.appendMessage(message);
    const development=SessionManager.create(b);
    development.appendSessionInfo("B 导出");
    development.appendMessage(message);
    const idle=SessionManager.create(b);
    idle.appendSessionInfo("B 旧会话");
    idle.appendMessage(message);
    const worker=SessionManager.create(bot,directory), agentId=randomUUID(), taskId=randomUUID();
    worker.setSessionFile(path.join(directory,`work-${agentId}.jsonl`));
    worker.appendMessage(message);
    expect(botChildSessionFile(bot, generation, "work", agentId)).toBe(worker.getSessionFile());
    const legacyDirectory = path.join(bot, "conversations", generation);
    mkdirSync(legacyDirectory, { recursive: true });
    const legacyWorker = SessionManager.create(bot, legacyDirectory);
    legacyWorker.setSessionFile(path.join(legacyDirectory, `work-${agentId}.jsonl`));
    legacyWorker.appendMessage(message);
    writeFileSync(path.join(legacyDirectory, "tasks.json"), "[]");
    expect(botTaskFile(bot, generation)).toBe(path.join(directory, "tasks.json"));
    expect(botChildSessionFile(bot, generation, "work", agentId)).toBe(worker.getSessionFile());
    const researchFile = botChildSessionFile(bot, generation, "research", randomUUID());
    const research = SessionManager.create(bot, path.dirname(researchFile));
    research.setSessionFile(researchFile);
    research.appendSessionInfo("新目录里的调查");
    research.appendMessage(message);
    expect(path.dirname(researchFile)).toBe(path.join(bot, stem));
    const empty=registerDraft(a);
    function registerDraft(projectPath:string) {
      const id=randomUUID();
      registerProjectSessionDraft({id,projectPath,projectId:"A",directoryId:bindProjectDirectory(projectPath).directoryId,
        title:"待启动会话",createdAt:Date.now()});
      return id;
    }
    const projects=[{id:"A",name:"A",path:a},{id:"B",name:"B",path:b}].map(project=>({
      ...project,exists:true,createdAt:"",lastOpenedAt:"",description:"",status:"development" as const,
    }));
    const catalog={list:()=>projects};
    const running=(id:string)=>id===development.getSessionId();
    const readDirectory=(signal?:AbortSignal)=>mintBotSessionDirectory({
      sessionFile, childDirectory: directory, botName:"MiBo",projects:catalog,
      running,signal,tasks:[
        {id:taskId,runId:taskId,revision:1,kind:"work",agentId,projectId:"B",title:"核验 B 的结果",instruction:"核验",state:"running"},
        {id:"follow",runId:"follow",revision:1,kind:"session",trackedSession:true,projectId:"B",sessionId:development.getSessionId(),title:"跟进导出",instruction:"跟进",state:"running"},
      ],
      followed:id=>id==="follow",
    });
    const groups=await readDirectory();
    expect(groups[0]?.sessions).toHaveLength(3);
    expect(groups).toMatchObject([
      {id:"mintbot",sessions:expect.arrayContaining([
        expect.objectContaining({kind:"main",id:main.getSessionId()}),
        expect.objectContaining({kind:"temporary",id:worker.getSessionId(),taskId,title:"核验 B 的结果"}),
        expect.objectContaining({kind:"temporary",id:research.getSessionId(),title:"新目录里的调查"}),
      ])},
      {id:"A",sessions:[{kind:"development",id:empty,state:"recorded"}]},
      {id:"B",sessions:expect.arrayContaining([
        expect.objectContaining({kind:"development",id:development.getSessionId(),state:"running",taskId:"follow"}),
        expect.objectContaining({kind:"development",id:idle.getSessionId(),state:"idle"}),
      ])},
    ]);
    const [tool]=createMintBotHistoryTools(await getDefineToolFn(),catalog,()=>{},undefined,{
      source:()=>({projectId:"A",sessionId:empty}), status:id=>running(id)?"running":"idle",
      recent:async()=>({messages:[]}), directory:readDirectory,
    });
    async function read(input:Record<string,unknown>) {
      const result=await tool!.execute("directory",input,undefined,undefined,{} as never);
      const part=result.content[0];
      if (part?.type !== "text") throw new Error("Expected a directory result");
      return JSON.parse(part.text);
    }
    expect(await read({action:"list_directory",project:"B",limit:1,query:"导出"})).toMatchObject({
      total:1,nextOffset:null,sessions:[{workspace:{id:"B"},projectId:"B",sessionId:development.getSessionId(),kind:"development",state:"running",taskId:"follow"}],
    });
    expect(await read({action:"list_directory",project:"mintbot",limit:2,offset:1})).toMatchObject({
      total:3,nextOffset:null,sessions:expect.arrayContaining([
        expect.objectContaining({sessionId:worker.getSessionId(),kind:"temporary",taskId}),
        expect.objectContaining({sessionId:research.getSessionId(),kind:"temporary"}),
      ]),
    });
    expect(await read({action:"list_sessions",project:"B"})).toMatchObject({
      sessions:expect.arrayContaining([
        expect.objectContaining({sessionId:development.getSessionId(),status:"running"}),
        expect.objectContaining({sessionId:idle.getSessionId(),status:"idle"}),
      ]),
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
