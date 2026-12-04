import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({app:{isPackaged:false},BrowserWindow:{getAllWindows:()=>[]}}));
vi.mock("./ipc-broadcast", () => ({broadcast:vi.fn()}));

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of directories.splice(0)) rmSync(dir,{recursive:true,force:true});
});

it("creates one ordinary zero-message Pi journal on the target device and recovers the same receipt after reopening", async () => {
  const home=mkdtempSync(path.join(tmpdir(),"mibo-device-session-"));
  directories.push(home);
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const a=path.join(home,"A"), b=path.join(home,"B");
  mkdirSync(a);mkdirSync(b);
  const projects = [{id:"registered-a",name:"A",path:a,exists:true},{id:"registered-b",name:"B",path:b,exists:true}].map(p => ({...p,createdAt:new Date().toISOString(),lastOpenedAt:new Date().toISOString(),status:"development" as const,description:""}));
  const [{localMintBotProjectSessions,localSessionOperationId},{MintBotInputs},{listSessions},{readProjectSession},
    {SessionManager}] = await Promise.all([import("./mintbot-local-sessions"),import("./mintbot-inputs"),import("./session-service"),
      import("./project-session-read"),import("@earendil-works/pi-coding-agent")]);
  const projectService={list:()=>projects,get:(id:string)=>projects.find(p=>p.id===id)};
  const { MintBotHandoff }=await import("./mintbot-handoff");
  const make=()=>localMintBotProjectSessions({
    ledger:new MintBotHandoff(path.join(home,"tasks.json"),()=>{}),
    projects:projectService,active:()=>true,inputs:new MintBotInputs(path.join(home,"mintbot")),
  } as unknown as Parameters<typeof localMintBotProjectSessions>[0]);
  const requestId=randomUUID(), operationId=localSessionOperationId(requestId,"create","create");
  const input={projectId:"registered-b",title:"普通会话样本",requestId,operationId};
  const signal=new AbortController().signal;
  await expect(make().create({...input,workspaceId:"retired-directory"},signal)).rejects.toThrow("工作区已变化");
  await expect(make().send({...input,workspaceId:"retired-directory",sessionId:randomUUID(),instruction:"检查"},signal)).rejects.toThrow("工作区已变化");
  const [first,parallel]=await Promise.all([make().create(input,signal),make().create(input,signal)]);
  expect(parallel).toEqual(first);
  expect(await make().create(input,signal)).toEqual(first);
  expect(await listSessions(a)).toEqual([]);
  expect(await listSessions(b)).toMatchObject([{sessionId:first.sessionId,title:input.title,messageCount:0}]);
  expect(await readProjectSession(projectService,
    {action:"list_sessions",project:"registered-b"},undefined,home)).toMatchObject({total:1,sessions:[{sessionId:first.sessionId,title:input.title,turns:0}]});
  const [file]=await SessionManager.list(b);
  const disk=SessionManager.open(file!.path);
  expect(disk.getBranch().filter(entry=>entry.type==="message")).toEqual([]);
  expect(disk.getBranch().some(entry=>entry.type==="custom" && entry.customType==="mintbot-session-created")).toBe(true);
  await expect(make().create({...input,projectId:"registered-a"},signal)).rejects.toThrow("已绑定");
  await expect(make().create({...input,title:"另一项操作"},signal)).rejects.toThrow("已绑定");
  expect(await listSessions(a)).toEqual([]);
  const msg={role:"user" as const,content:"直接续聊",timestamp:Date.now()};
  disk.appendMessage(msg);
  const reopened=SessionManager.open(file!.path);
  expect(reopened.getSessionId()).toBe(first.sessionId);
  expect(reopened.getBranch().at(-1)).toMatchObject({type:"message",message:msg});
  rmSync(file!.path);
  await expect(make().create(input,signal)).rejects.toThrow("移动或删除");
  expect(await listSessions(b)).toEqual([]);
});
