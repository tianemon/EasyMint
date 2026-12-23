import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkedFile, FileNotWrittenError, materialTools, reportLocation, sameDeliveredFile, writeTextFile } from "./agent-materials";
import { bindProjectDirectory } from "./project-directory";
import type { ToolDefinition } from "./pi-sdk";

const fixture = vi.hoisted(() => ({ documents: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.documents } }));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: ToolDefinition) => tool }));

let directory: string;
let project: ReturnType<typeof bindProjectDirectory>;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(),"em-material-fixture-"));
  vi.stubEnv("EASYMINT_HOME",path.join(directory,"protected"));
  fixture.documents = path.join(directory,"Documents");
  const cwd = path.join(directory,"project");
  fs.mkdirSync(cwd);
  project = bindProjectDirectory(cwd);
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(directory,{recursive:true,force:true}); });

async function reader(root = project) {
  const [tool] = await materialTools({directory:root,check:()=>{}});
  return async (input: Record<string,unknown>, signal?: AbortSignal) => {
    const result = await tool!.execute("fixture",input,signal,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  };
}

it("reads entire UTF-8 text and explicit ranges and rejects invalid binary bytes", async () => {
  const body = "a".repeat(15999) + "中文🙂末尾";
  fs.writeFileSync(path.join(project.cwd,"materials.md"),body);
  fs.writeFileSync(path.join(project.cwd,"bad.txt"),Buffer.from([0xff,0x81]));
  const read = await reader();
  const first = await read({action:"read",path:"materials.md"});
  expect(first.text).toBe(body);
  expect(first.nextOffset).toBeUndefined();
  const second = await read({action:"read",path:"materials.md",offset:15999});
  expect(second.text).toBe("中文🙂末尾");
  expect(second.nextOffset).toBeUndefined();
  await expect(read({action:"read",path:"bad.txt"})).rejects.toThrow(/utf-8|UTF-8/);
});

it("checks the root itself and lets the foreground cancel an asynchronous scan", async () => {
  const cwd = path.join(directory,"protected");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd,"fixture.txt"),"fixture");
  const protectedRead = await reader(bindProjectDirectory(cwd));
  await expect(protectedRead({action:"list"})).rejects.toThrow("操作范围");
  const read = await reader();
  fs.writeFileSync(path.join(project.cwd,"allowed.txt"),"fixture");
  await expect(read({action:"list"})).resolves.toMatchObject({paths:["allowed.txt"]});
  const control = new AbortController();
  const scan = read({action:"find",query:"allowed"},control.signal);
  control.abort(new Error("fixture canceled"));
  await expect(scan).rejects.toThrow("fixture canceled");
});

it("returns all matching files across requested ranges and skips dependencies", async () => {
  fs.mkdirSync(path.join(project.cwd,"sources"));
  fs.mkdirSync(path.join(project.cwd,"node_modules"));
  fs.writeFileSync(path.join(project.cwd,"node_modules","fixture.txt"),"fixture");
  for (let index = 0; index < 103; index++) fs.writeFileSync(path.join(project.cwd,"sources",`fixture-${index}.txt`),"fixture");
  const read = await reader();
  const first = await read({action:"find",query:"fixture"});
  expect(first.paths).toHaveLength(100);
  expect(first).toMatchObject({total:103,nextOffset:100,limited:true});
  const second = await read({action:"find",query:"fixture",offset:100});
  expect(second.paths).toHaveLength(3);
  expect(new Set([...first.paths,...second.paths]).size).toBe(103);
  expect(second.nextOffset).toBeUndefined();
});

it.skipIf(process.platform === "win32")("refuses redirected directories and multiply linked files", async () => {
  const external = path.join(directory,"external");
  fs.mkdirSync(external);
  const original = path.join(external,"example.md");
  fs.writeFileSync(original,"fixture");
  fs.symlinkSync(external,path.join(project.cwd,"redirect"));
  fs.linkSync(original,path.join(project.cwd,"linked.md"));
  const read = await reader();
  await expect(read({action:"list",path:"redirect"})).rejects.toThrow("重定向");
  await expect(read({action:"read",path:"linked.md"})).rejects.toThrow("普通文本文件");
  expect(() => writeTextFile(project,"redirect/output.md","create","fixture")).toThrow(FileNotWrittenError);
  expect(() => writeTextFile(project,"linked.md","append","fixture")).toThrow(FileNotWrittenError);
  expect(fs.readFileSync(original,"utf8")).toBe("fixture");
  expect(fs.readdirSync(external)).toEqual(["example.md"]);
});

it.each(["aux.md","COM¹.txt","CONOUT$.md","COM1 .txt"])("rejects a Windows device name %s", relative => {
  expect(() => checkedFile(project,relative,true)).toThrow("正常相对路径");
});

it("reports known no-write failures without overwriting files or creating an append directory", () => {
  const file = writeTextFile(project,"existing.txt","create","original");
  expect(() => writeTextFile(project,"existing.txt","create","replacement")).toThrow(FileNotWrittenError);
  expect(() => writeTextFile(project,"missing/report.md","append","fixture")).toThrow(FileNotWrittenError);
  expect(() => writeTextFile(project,"other/image.bin","create","fixture")).toThrow(FileNotWrittenError);
  expect(fs.readdirSync(project.cwd)).toEqual(["existing.txt"]);
  expect(fs.readFileSync(file.path,"utf8")).toBe("original");
  expect(writeTextFile(project,"existing.txt","append"," addition").identity).toBe(file.identity);
});

it("creates default delivery directories only when writing and rejects a replaced receipt target", () => {
  const location = reportLocation("fixture","report.md");
  expect(fs.existsSync(fixture.documents)).toBe(false);
  const receipt = writeTextFile(location.root,location.relative,"create","report fixture");
  expect(receipt.path).toBe(path.join(fs.realpathSync.native(directory),"Documents","EasyMint","MintBot","fixture","report.md"));
  expect(sameDeliveredFile(receipt.path,receipt.identity)).toBe(true);
  fs.renameSync(receipt.path,receipt.path + ".old");
  expect(sameDeliveredFile(receipt.path,receipt.identity)).toBe(false);
  fs.writeFileSync(receipt.path,"replacement");
  expect(sameDeliveredFile(receipt.path,receipt.identity)).toBe(false);
});

it("grants only the exact host-owned output inside standalone Documents, never the protected host tree",()=>{
  const home=path.join(directory,"protected");fs.mkdirSync(home);
  fixture.documents=path.join(home,"documents");
  const location=reportLocation("Notes","mibo-file-test.txt");
  const receipt=writeTextFile(location.root,location.relative,"create","standalone output");
  expect(fs.readFileSync(receipt.path,"utf8")).toBe("standalone output");
  expect(()=>checkedFile(location.root,path.relative(location.root.cwd,path.join(home,"em-settings.json")),true)).toThrow();
  expect(()=>checkedFile(location.root,location.relative.replace("mibo-file-test","another"),true)).toThrow("私有交付范围");
  expect(()=>checkedFile(bindProjectDirectory(home),"documents/EasyMint/MintBot/Notes/mibo-file-test.txt",true)).toThrow("不在本次");
  expect(()=>writeTextFile(location.root,location.relative,"create","replace")).toThrow("已存在");
  expect(()=>reportLocation("../mintbot","state.txt")).toThrow();
});

it.each(["documents","nested"])("rejects redirected standalone delivery directories: %s",mode=>{
  const home=path.join(directory,"protected");fs.mkdirSync(home);
  fixture.documents=path.join(home,"documents");
  const outside=path.join(directory,"outside");fs.mkdirSync(outside);
  if(mode==="documents")fs.symlinkSync(outside,fixture.documents);
  else {
    fs.mkdirSync(path.join(fixture.documents,"EasyMint"),{recursive:true});
    fs.symlinkSync(outside,path.join(fixture.documents,"EasyMint","MintBot"));
  }
  expect(()=>{
    const location=reportLocation("Notes","test.txt");
    writeTextFile(location.root,location.relative,"create","must not escape");
  }).toThrow();
  expect(fs.readdirSync(outside)).toEqual([]);
});
