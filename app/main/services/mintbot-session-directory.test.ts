import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { bindProjectDirectory } from "./project-directory";
import { registerProjectSessionDraft } from "./project-session-drafts";
import { mintBotSessionDirectory } from "./mintbot-session-directory";

vi.mock("electron", () => ({app:{isPackaged:false}}));

it("groups journals by their owning workspace and relates tasks without reclassifying development sessions", async () => {
  const home = mkdtempSync(path.join(tmpdir(),"mibo-directory-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  try {
    const {SessionManager}=await import("@earendil-works/pi-coding-agent");
    const a=path.join(home,"A"), b=path.join(home,"B"), bot=path.join(home,"mintbot"), directory=path.join(bot,"conversations","fixture");
    mkdirSync(a); mkdirSync(b); mkdirSync(directory,{recursive:true});
    const message={role:"user" as const,content:"本地会话夹具",timestamp:Date.now()};
    const development=SessionManager.create(b);
    development.appendSessionInfo("B 导出");
    development.appendMessage(message);
    const worker=SessionManager.create(bot,directory), agentId=randomUUID(), taskId=randomUUID();
    worker.setSessionFile(path.join(directory,`work-${agentId}.jsonl`));
    worker.appendMessage(message);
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
    const groups=await mintBotSessionDirectory({
      directory,sessionFile:path.join(directory,"conversation.jsonl"),botName:"MiBo",projects:{list:()=>projects},
      running:id=>id===development.getSessionId(),tasks:[
        {id:taskId,runId:taskId,revision:1,kind:"work",agentId,projectId:"B",title:"核验 B 的结果",instruction:"核验",state:"running"},
      ],
    });
    expect(groups).toMatchObject([
      {id:"mintbot",sessions:[{kind:"main"},{kind:"temporary",id:worker.getSessionId(),taskId,title:"核验 B 的结果"}]},
      {id:"A",sessions:[{kind:"development",id:empty,state:"recorded"}]},
      {id:"B",sessions:[{kind:"development",id:development.getSessionId(),state:"running"}]},
    ]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
