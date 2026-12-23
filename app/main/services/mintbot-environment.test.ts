import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMintBotEnvironmentTool, createRuntimeReader } from "./mintbot-environment";
import type { ToolDefinition } from "./pi-sdk";
import { bindProjectDirectory } from "./project-directory";

vi.mock("./pi-sdk",()=>({getDefineToolFn:async()=> (tool:ToolDefinition)=>tool}));
vi.mock("electron",()=>({app:{isPackaged:false}}));
let directory:string,root:string;
beforeEach(()=>{
  directory=fs.mkdtempSync(path.join(os.tmpdir(),"em-env-fixture-"));
  vi.stubEnv("EASYMINT_HOME",path.join(directory,"protected"));
  root=path.join(directory,"projects");fs.mkdirSync(root);
});
afterEach(()=>{vi.unstubAllEnvs();fs.rmSync(directory,{recursive:true,force:true});});

function project(name:string,parent=root){
  const folder=path.join(parent,name);fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,"package.json"),JSON.stringify({name}));return folder;
}

async function callTool(user:string, over:Partial<Parameters<typeof createMintBotEnvironmentTool>[0]> = {}){
  const signal=new AbortController().signal;
  const tool=await createMintBotEnvironmentTool({user,signal,defaultProjectDir:()=>root,projects:()=>[],project:async()=>{throw new Error("not a registered fixture")},...over});
  return async (input:Record<string,unknown>)=>{
    const result=await tool.execute("fixture",input,undefined,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  };
}

it("probes fixed local tools without a project, separates outcomes and reuses a five-minute sample",async()=>{
  const bin=path.join(directory,"bin");fs.mkdirSync(bin);
  const suffix=process.platform==="win32"?".exe":"";
  for(const name of ["node","python3","git"])fs.writeFileSync(path.join(bin,name+suffix),"test fixture",{mode:0o700});
  const run=vi.fn(async(file:string,args:string[],_environment:NodeJS.ProcessEnv)=>{
    const name=path.basename(file,suffix);
    if(name==="git")throw Object.assign(new Error("hidden stderr"),{killed:true});
    if(name==="node"){expect(args).toEqual(["-v"]);return "v22.1.2";}
    expect(args).toEqual(["-I","--version"]);return "Python 3.12.8";
  });
  let now=1_000;
  const runtime=createRuntimeReader(run,()=>now,{PATH:bin,HOME:directory,FAKE_API_KEY:"fixture private value",NODE_OPTIONS:"do not inherit"});
  const get=await callTool("刚换过工具链，再看一眼。",{runtime});
  const first=await get({action:"query"});
  expect(first).toMatchObject({scope:"em_process_path",sampledAt:1_000,cached:false,tools:expect.arrayContaining([
    {name:"node",status:"detected",version:"22.1.2",path:expect.stringContaining("node")},
    {name:"python",status:"detected",version:"3.12.8",path:expect.stringContaining("python3")},
    {name:"npm",status:"not_found"},
    {name:"git",status:"probe_failed",path:expect.stringContaining("git"),reason:"timeout"},
  ])});
  expect(JSON.stringify(first)).not.toMatch(/fixture private value|hidden stderr|do not inherit/u);
  expect(run.mock.calls[0]?.[2]).not.toHaveProperty("FAKE_API_KEY");
  expect(run.mock.calls[0]?.[2]).not.toHaveProperty("NODE_OPTIONS");
  now++;
  await expect(get({action:"query"})).resolves.toMatchObject({cached:true,sampledAt:1_000});
  expect(run).toHaveBeenCalledTimes(3);
  await expect(get({action:"query",refresh:true})).resolves.toMatchObject({cached:false,sampledAt:1_001});
  expect(run).toHaveBeenCalledTimes(6);
});

it("reports project declarations separately from sampled binaries and omits other manifest values",async()=>{
  const folder=project("work"),bound=bindProjectDirectory(folder);
  fs.writeFileSync(path.join(folder,"package.json"),JSON.stringify({engines:{node:">=22.0.0"},packageManager:"pnpm@9.12.1",auth:{token:"do not expose me"}}));
  fs.writeFileSync(path.join(folder,"package-lock.json"),JSON.stringify({packages:{"":{engines:{node:"^21.0.0"}}}}));
  fs.writeFileSync(path.join(folder,".python-version"),"3.12.5\n");
  const runtime=vi.fn(async()=>({sampledAt:1_000,tools:[],cached:false,limited:false}));
  const noteLocalEvidence=vi.fn();
  const get=await callTool("查询 work 项目的运行环境",{project:async()=>({...bound,project:{id:"fixed-project",name:"work"}}),runtime,noteLocalEvidence});
  const result=await get({action:"query",project:"work"});
  expect(result).toMatchObject({scope:"project_runtime_and_em_path",project:{id:"fixed-project"},declarations:[
    {tool:"node",constraint:">=22.0.0",source:"package.json#engines.node"},
    {tool:"pnpm",constraint:"9.12.1",source:"package.json#packageManager"},
    {tool:"node",constraint:"^21.0.0",source:"package-lock.json#packages[''].engines.node"},
    {tool:"python",constraint:"3.12.5",source:".python-version"},
  ]});
  expect(JSON.stringify(result)).not.toContain("do not expose me");
  expect(runtime).toHaveBeenCalledWith(expect.objectContaining(bound),false,expect.any(AbortSignal));
  expect(noteLocalEvidence).toHaveBeenCalledWith("fixed-project");
});

it("returns all or matching candidate projects inside the configured shallow scope",async()=>{
  const registered=project("already-registered");
  for(let i=0;i<23;i++)project(`candidate-${String(i).padStart(2,"0")}`);
  project("hidden",path.join(root,".hidden"));project("dependency",path.join(root,"node_modules"));
  project("too-deep",path.join(root,"one","two"));
  const protectedDir=project("protected");vi.stubEnv("EASYMINT_HOME",protectedDir);
  const outside=project("outside",directory);
  if(process.platform!=="win32")fs.symlinkSync(outside,path.join(root,"redirect"));
  const noteLocalEvidence=vi.fn();
  const get=await callTool("查找未登记的工程",{projects:()=>[{id:"registered",name:"Already",path:registered,exists:true}],noteLocalEvidence});
  const first=await get({action:"find_projects"});
  expect(first).toMatchObject({scope:"configured_project_root",root:fs.realpathSync.native(root),limits:{depth:2}});
  expect(first.candidates).toHaveLength(23);
  expect(first).not.toHaveProperty("nextOffset");
  const filtered=await get({action:"find_projects",query:"candidate-22"});
  expect(filtered.candidates).toEqual([expect.objectContaining({name:"candidate-22"})]);
  expect(first.candidates.every((item:{name:string;markers:string[]})=>item.name.startsWith("candidate-")&&item.markers.includes("package.json"))).toBe(true);
  expect(noteLocalEvidence.mock.calls).toEqual([[undefined],[undefined]]);
});

it("requires a direct choice for a different scan root and otherwise exposes only the configured scope",async()=>{
  const other=project("other",directory);
  const rootQuery={action:"find_projects",root:other};
  const allowed=await callTool(`请在 \`${other}\` 查找未登记工程`);
  await expect(allowed(rootQuery)).resolves.toMatchObject({scope:"user_selected_directory",candidates:[{name:"other"}]});
  for(const text of ["查找未登记工程",`范围是 ${other}-unrelated`,`仅供参考：${other}`]){
    const query=await callTool(text);
    await expect(query(rootQuery)).rejects.toThrow("本轮用户明确指定");
  }
  for (const text of [`${other}，也算上这里。`, `换成 ${other} 吧。`]) {
    const query=await callTool(text);
    await expect(query(rootQuery)).resolves.toMatchObject({scope:"user_selected_directory"});
  }
  project("available");
  for (const text of ["看看还能开哪些。", "接着刚才的，再找一遍。"]) {
    const scan=await callTool(text);
    await expect(scan({action:"find_projects"})).resolves.toMatchObject({scope:"configured_project_root",candidates:[{name:"available"}]});
  }
});

it("allows a contextual scan of an already configured child, but not symlink escapes",async()=>{
  const child=project("child");
  const query=await callTool("就刚才那个目录，再查一下。");
  await expect(query({action:"find_projects",root:child})).resolves.toMatchObject({
    candidates:[{name:"child"}],
  });
  const other=project("external",directory);
  if(process.platform!=="win32"){
    const link=path.join(root,"linked");
    fs.symlinkSync(other,link);
    await expect(query({action:"find_projects",root:link})).rejects.toThrow("范围超出");
  }
  const background=await callTool("明早提醒我开会。",{background:true});
  await expect(background({action:"find_projects",root:child})).resolves.toMatchObject({candidates:[{name:"child"}]});
  await expect(background({action:"find_projects",root:other})).rejects.toThrow("范围超出");
});

it("honors the model’s refresh flag and bounded project query without parsing the request",async()=>{
  project("private-project-name");
  const runtime=vi.fn(async()=>({sampledAt:1,tools:[],cached:true,limited:false}));
  const tool=await callTool("明早提醒我开会。",{background:true,runtime});
  expect(await tool({action:"find_projects"})).toMatchObject({scope:"configured_project_root",candidates:[{name:"private-project-name"}]});
  await tool({action:"query",refresh:true});
  expect(runtime).toHaveBeenCalledWith(undefined,true,expect.any(AbortSignal));
});
