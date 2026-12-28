import fs from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileNotWrittenError } from "./agent-materials";
import { MintBotInputs } from "./mintbot-inputs";
import { MiBoFileStore } from "./mibo-file-store";
import { openMiBoReceiptFile } from "./mibo-file-source";
import { createBotFileTool, saveDelivery } from "./mintbot-files";
import { bindRegisteredWorkProject } from "./project-directory";
import { bindProjectDirectory } from "./project-directory";
import type { ProjectService } from "./project-service";
import type { ToolDefinition } from "./pi-sdk";

const fixture = vi.hoisted(() => ({ documents: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.documents } }));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: ToolDefinition) => tool }));

let directory: string;
let project: ReturnType<typeof bindProjectDirectory>;
let inputs: MintBotInputs;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(),"em-bot-file-fixture-"));
  vi.stubEnv("EASYMINT_HOME",path.join(directory,"protected"));
  fixture.documents = path.join(directory,"Documents");
  const cwd = path.join(directory,"project");
  fs.mkdirSync(cwd);
  project = bindProjectDirectory(cwd);
  inputs = new MintBotInputs(path.join(directory,"inputs"), randomUUID());
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(directory,{recursive:true,force:true}); });

it.each([false,true])("checks the bound project and canonical target before saving, absolute=%s", async absolute => {
  const target = path.join(project.cwd,"checked.md");
  const requested = absolute ? target : "checked.md";
  const locate = vi.fn(async () => project);
  const writable = vi.fn(() => { throw new Error("fixture read-only"); });
  const tool = await createBotFileTool({ owner:"fixture", inputs, project:locate, writable });
  const input = {action:"create",path:requested,content:"fixture",...(absolute ? {} : {project:"Fixture"})};
  await expect(tool.execute("fixture",input,undefined,undefined,{} as never)).rejects.toThrow("fixture read-only");
  expect(locate).toHaveBeenCalledWith(absolute ? undefined : "Fixture");
  expect(writable).toHaveBeenCalledWith(project,target,false);
  expect(fs.existsSync(target)).toBe(false);
});

it("checks personal default delivery with no project and returns the saved path", async () => {
  const locate = vi.fn(async () => project);
  const writable = vi.fn();
  const tool = await createBotFileTool({owner:"fixture",inputs,project:locate,writable});
  const result = await tool.execute("fixture",{action:"create",path:"meeting.md",content:"meeting fixture"},undefined,undefined,{} as never);
  const saved = JSON.parse((result.content[0] as {text:string}).text);
  const expected = path.join(fs.realpathSync.native(directory),"Documents","EasyMint","MintBot","Notes","meeting.md");
  expect(locate).not.toHaveBeenCalled();
  expect(writable).toHaveBeenCalledWith(undefined,expected,true);
  expect(saved.path).toBe(expected);
  expect(fs.readFileSync(saved.path,"utf8")).toBe("meeting fixture");
});

it.each(["poster.SVG","index.html","report.geojson","README"])("keeps the private attachment name and verifies appends for %s",async name=>{
  const tool=await createBotFileTool({owner:"fixture",inputs,pairedHost:true,project:async()=>project,writable:vi.fn()});
  const write=(action:string,content:string)=>tool.execute(randomUUID(),{action,content,path:name,destination:"host"},undefined,undefined,{} as never);
  const first=await write("create","图层");
  const {path:file}=JSON.parse((first.content[0] as {text:string}).text);
  expect(path.basename(file)).toBe(name);
  await write("append","一");
  expect(fs.readFileSync(file,"utf8")).toBe("图层一");
  fs.writeFileSync(file,"外部修改");
  await expect(write("append","二")).rejects.toThrow("内容已变化");
  expect(fs.readFileSync(file,"utf8")).toBe("外部修改");
});

it("allows a retry after a proved no-write failure and deduplicates the completed append", () => {
  const save = () => saveDelivery(inputs,"fixture",1,project,"notes.md","append"," addition");
  expect(save).toThrow(FileNotWrittenError);
  const file = path.join(project.cwd,"notes.md");
  expect(fs.existsSync(file)).toBe(false);
  fs.writeFileSync(file,"original");
  const receipt = save();
  expect(save()).toEqual(receipt);
  expect(fs.readFileSync(file,"utf8")).toBe("original addition");
});

function fixtureProjects(otherPath: string) {
  return {list:() => [
    {id:"source",name:"Alpha",path:otherPath,exists:true},
    {id:"destination",name:"Beta",path:project.cwd,exists:true},
  ]} as Pick<ProjectService,"list">;
}

it("uses the structured project target, never a project guessed from the latest sentence", async () => {
  const catalog=fixtureProjects(directory);
  const locate=vi.fn(async (name?:string)=>bindRegisteredWorkProject(catalog.list(),name));
  const writable=vi.fn();
  const tool=await createBotFileTool({owner:"fixture",inputs,project:locate,writable});
  const run=(data:Record<string,unknown>)=>tool.execute("fixture",{action:"create",path:"note.md",content:"第一行",...data},undefined,undefined,{} as never);
  await run({project:"Beta"});
  const target=path.join(project.cwd,"note.md");
  expect(fs.readFileSync(target,"utf8")).toBe("第一行");
  await run({action:"append",project:"Beta",content:"第二行"});
  expect(fs.readFileSync(target,"utf8")).toBe("第一行第二行");
  await expect(run({project:"Beta",path:path.join(directory,"outside.md")})).rejects.toThrow();
  await run({path:"sub/file.md"});
  expect(fs.existsSync(path.join(fixture.documents,"EasyMint/MintBot/Notes/sub/file.md"))).toBe(true);
});

it.each([
  ["会议要点.md", "# 会议要点\n周五回访。"],
  ["notes.md", "context-resolved content"],
  ["图案.svg", '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>'],
  ["清单.json", JSON.stringify({ items: ["🍊", "咖啡"] })],
])("preserves the name and UTF-8 bytes of a private delivery through publication: %s", async (name, content) => {
  const locate = vi.fn(async () => project);
  const writable = vi.fn();
  const tool = await createBotFileTool({owner:"fixture",inputs,project:locate,writable});
  const result = await tool.execute("fixture",{action:"create",path:name,content},undefined,undefined,{} as never);
  const saved = JSON.parse((result.content[0] as {text:string}).text);
  expect(fs.readFileSync(saved.path,"utf8")).toBe(content);
  expect(inputs.deliveredFiles("fixture",1)).toHaveLength(1);
  expect(writable).toHaveBeenCalledWith(undefined,saved.path,true);
  expect(locate).not.toHaveBeenCalled();
  // Exercise the same receipt -> secure source -> durable host publication used
  // by send_file(fileId), so successful creation is also deliverable.
  const source = await openMiBoReceiptFile(inputs.deliveredFile(saved.id)!);
  const store = new MiBoFileStore(path.join(directory,"host-files"));
  const receipt = await store.receive({id:randomUUID(),owner:"fixture",name:path.basename(saved.path)},source.handle.createReadStream());
  expect(receipt).toMatchObject({name, size:Buffer.byteLength(content)});
  const published = inputs.registerFile(receipt);
  expect(published).toBe(receipt.id);
  expect(fs.readFileSync(store.get(receipt.id)!.path,"utf8")).toBe(content);
});

it("keeps write capability enforcement for contextual new deliveries", async () => {
  const tool = await createBotFileTool({owner:"fixture",inputs,project:async()=>project,
    writable:()=>{throw new Error("readonly capability");}});
  await expect(tool.execute("fixture",{action:"create",path:"notes.md",content:"no"},undefined,undefined,{} as never)).rejects.toThrow("readonly capability");
  expect(inputs.deliveredFiles("fixture",1)).toHaveLength(0);
});

it("does not let contextual delivery create cross project, escape, overwrite, follow links", async () => {
  const locate = vi.fn(async () => {throw new Error("project unauthorized");});
  const tool = await createBotFileTool({owner:"fixture",inputs,project:locate,writable:vi.fn()});
  const run = (data:Record<string,unknown>)=>tool.execute("fixture",{action:"create",path:"notes.md",content:"new",...data},undefined,undefined,{} as never);
  for (const file of ["../escape.md","..\\escape.md",path.join(directory,"outside.md")]) {
    await expect(run({path:file})).rejects.toThrow();
  }
  await expect(run({project:"Unauthorized"})).rejects.toThrow();
  expect(locate).toHaveBeenCalledWith("Unauthorized");
  const targetDir=path.join(fixture.documents,"EasyMint","MintBot","Notes");
  fs.mkdirSync(targetDir,{recursive:true});
  fs.writeFileSync(path.join(targetDir,"notes.md"),"original");
  await expect(run({})).rejects.toThrow("文件已存在");
  expect(fs.readFileSync(path.join(targetDir,"notes.md"),"utf8")).toBe("original");
  const external=path.join(directory,"external.md");
  fs.writeFileSync(external,"untouched");
  fs.symlinkSync(external,path.join(targetDir,"linked.md"));
  await expect(run({path:"linked.md"})).rejects.toThrow();
  expect(fs.readFileSync(external,"utf8")).toBe("untouched");
  expect(inputs.deliveredFiles("fixture",1)).toHaveLength(0);
});

it("lets the verified schedule choose a safe relative name, without granting writes to events or other paths",async()=>{
  const locate=vi.fn(async()=>project);
  const scheduled=await createBotFileTool({owner:"schedule",inputs,mode:"scheduled",project:locate,writable:vi.fn()});
  const run=(extra:Record<string,unknown>,signal?:AbortSignal)=>scheduled.execute("schedule",
    {action:"create",path:"weekly/runtime-name.md",content:"verified release",...extra},signal,undefined,{} as never);
  for(const args of [{project:"Project"},{path:"../escape.md"},{path:"nested/../../escape.md"},
    {path:path.join(project.cwd,"absolute.md")},{path:"C:\\outside.md"},{action:"append"},{destination:"device"}])
    await expect(run(args)).rejects.toThrow();
  const aborted=new AbortController();aborted.abort();
  await expect(run({},aborted.signal)).rejects.toMatchObject({name:"AbortError"});
  expect(inputs.deliveredFiles("schedule",1)).toHaveLength(0);
  const result=await run({});
  const receipt=JSON.parse((result.content[0] as {text:string}).text);
  expect(receipt.path).toBe(path.join(fs.realpathSync.native(fixture.documents),"EasyMint","MintBot","Notes","weekly","runtime-name.md"));
  expect(fs.readFileSync(receipt.path,"utf8")).toBe("verified release");
  expect(locate).not.toHaveBeenCalled();
  const event=await createBotFileTool({owner:"event",inputs,mode:"blocked",project:locate,writable:vi.fn()});
  await expect(event.execute("event",{action:"create",path:"event.md",content:"untrusted"},undefined,undefined,{} as never))
    .rejects.toThrow("没有新建或改写文件的授权");
  expect(inputs.deliveredFiles("event",1)).toHaveLength(0);
});

it("creates and publishes the exact live bare filename with standalone host Documents mapping",async()=>{
  const home=path.join(directory,"protected");fs.mkdirSync(home);
  fixture.documents=path.join(home,"documents");
  const tool=await createBotFileTool({owner:"fixture",inputs,project:async()=>{throw new Error("no project grant");},writable:vi.fn()});
  const result=await tool.execute("create",{action:"create",path:"mibo-file-test.txt",content:"host layout"},undefined,undefined,{} as never);
  const saved=JSON.parse((result.content[0] as {text:string}).text);
  expect(saved.path).toBe(path.join(fs.realpathSync.native(home),"documents/EasyMint/MintBot/Notes/mibo-file-test.txt"));
  const source=await openMiBoReceiptFile(inputs.deliveredFile(saved.id)!);
  const store=new MiBoFileStore(path.join(home,"delivered-files"));
  const receipt=await store.receive({id:randomUUID(),owner:"fixture",name:"mibo-file-test.txt"},source.handle.createReadStream());
  expect(inputs.registerFile(receipt)).toBe(receipt.id);
  expect(fs.readFileSync(receipt.path,"utf8")).toBe("host layout");
  await tool.execute("other",{action:"create",path:"notes/other.txt",content:"inside"},undefined,undefined,{} as never);
  expect(fs.readFileSync(path.join(path.dirname(saved.path),"notes/other.txt"),"utf8")).toBe("inside");
  await expect(tool.execute("escape",{action:"create",path:"notes/../../escape.txt",content:"no"},undefined,undefined,{} as never)).rejects.toThrow("正常相对路径");
});

it("reports committed UTF-8 byte lengths, including the full appended file, without changing replay metadata",()=>{
  const first=saveDelivery(inputs,"msg1",1,project,"note.md","create","甲🙂");
  const size=Buffer.byteLength("甲🙂");
  expect(inputs.deliveredFiles("msg1",1)).toEqual([{...first,size}]);
  const next=saveDelivery(inputs,"msg2",1,project,"note.md","append","乙");
  expect(inputs.deliveredFiles("msg2",1)).toEqual([{...next,size:Buffer.byteLength("甲🙂乙")}]);
  expect(saveDelivery(inputs,"msg1",1,project,"note.md","create","甲🙂")).toEqual(first);
  expect(inputs.deliveredFiles("msg1",1)).toEqual([{...first,size}]);
});

it("distinguishes a zero-byte receipt from unknown legacy metadata",()=>{
  const zero=inputs.saveFile("msg",1,"z.txt","create","",()=>({identity:"1:2",size:0}),()=>false);
  const old=inputs.saveFile("msg",1,"old.txt","create","",()=>({identity:"1:3"}),()=>false);
  expect(inputs.deliveredFiles("msg",1)).toEqual([{...zero,size:0},old]);
});
