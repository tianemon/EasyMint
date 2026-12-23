import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it, vi } from "vitest";
import { createTaskTool } from "./tool";
import { resetRegistry } from "./registry";

const mocks=vi.hoisted(()=>({broadcast: vi.fn(), create:vi.fn()}));
vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>"/tmp"}}));
vi.mock("../pi-sdk",()=>({getDefineToolFn:async ()=> (tool:unknown)=>tool}));
vi.mock("../pi-session",()=>({getPiSessionDir:(cwd:string)=>cwd,createPiSession:mocks.create}));
vi.mock("../pi-init",()=>({getActiveModel:async()=>undefined,getModelRuntime:async()=>({})}));
vi.mock("../ipc-broadcast",()=>({broadcast:mocks.broadcast}));
it("reports failure without altering legacy project files when no model is available before SDK startup", async()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"em-task-no-model-"));
 try{
  vi.stubEnv("EASYMINT_HOME",cwd);
  const taskFile=path.join(cwd,"task.json");
  fs.writeFileSync(taskFile,JSON.stringify({tasks:[{id:"T1",status:"building"}]}));
  if (process.platform !== "win32") fs.chmodSync(taskFile, 0o664);
  const onComplete=vi.fn();
  const tool=await createTaskTool({cwd,agentDir:cwd,store:{} as never,parentSessionId:"fixture",onComplete});
  const ack=await tool.execute("tool-fixture",{description:"Fixture"},undefined,undefined,{} as never);
  expect(ack.content[0]).toMatchObject({text:expect.stringContaining("已启动")});
  await vi.waitFor(()=>expect(onComplete).toHaveBeenCalledWith("fixture",expect.stringContaining("未配置 AI 模型"),[expect.objectContaining({index:0,title:"Fixture",sessionFile:undefined})]));
  const events=mocks.broadcast.mock.calls.filter(call=>call[0]==="agent:delegation-progress").map(call=>call[1].progress.status);
  expect(events).toEqual(["running","failed"]);
  expect(JSON.parse(fs.readFileSync(taskFile,"utf8")).tasks[0].status).toBe("building");
  if (process.platform !== "win32") expect(fs.statSync(taskFile).mode & 0o777).toBe(0o664);
  expect(mocks.create).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();resetRegistry();fs.rmSync(cwd,{recursive:true,force:true});}
});
