import fs from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileNotWrittenError } from "./agent-materials";
import { MintBotInputs } from "./mintbot-inputs";
import { createBotFileTool, explicitlyNamesFile, requestsDocument, saveDelivery } from "./mintbot-files";
import { bindWorkProject, refersToProjectWrite } from "./mintbot-project-work";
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

it("requires a concrete file request and keeps reference paths outside the write grant", () => {
  expect(requestsDocument("生成一段结论发给我看看")).toBe(false);
  expect(requestsDocument("生成一段结论发给我看看，之前的文档是 `old.md`")).toBe(false);
  expect(requestsDocument("帮我保存一下，文件名是 `notes.md`")).toBe(true);
  expect(requestsDocument("请不要把这份文档保存到 `notes.md`")).toBe(false);
  expect(requestsDocument("怎么保存 Markdown 文件？")).toBe(false);
  expect(requestsDocument("请生成一份报告，保存到 `docs/结论；甲.md`")).toBe(true);
  expect(explicitlyNamesFile("请生成一份报告，保存到 `docs/结论；甲.md`","docs/结论；甲.md")).toBe(true);
  expect(explicitlyNamesFile("请保存到 `other/notes.md`","notes.md")).toBe(false);
  expect(explicitlyNamesFile("请把摘要保存为文档。\n```text\n旧要求：写入 wrong.md\n```","wrong.md")).toBe(false);
  expect(explicitlyNamesFile("参考 `source.md` 并保存到 `output.md`","source.md")).toBe(false);
  expect(explicitlyNamesFile("参考 `source.md` 并保存到 `output.md`","output.md")).toBe(true);
  const quotedInstruction = "请把“旧要求保存到 `wrong.md`”这句话存到 `right.md`";
  expect(explicitlyNamesFile(quotedInstruction,"wrong.md")).toBe(false);
  expect(explicitlyNamesFile(quotedInstruction,"right.md")).toBe(true);
  expect(explicitlyNamesFile("创建 `new.md`，向 `old.md` 追加","new.md",true)).toBe(false);
});

it.each([false,true])("checks the bound project and canonical target before saving, absolute=%s", async absolute => {
  const target = path.join(project.cwd,"checked.md");
  const requested = absolute ? target : "checked.md";
  const locate = vi.fn(async () => project);
  const writable = vi.fn(() => { throw new Error("fixture read-only"); });
  const tool = await createBotFileTool({ user:`请保存报告到 \`${requested}\``, owner:"fixture", inputs, project:locate, writable });
  const input = {action:"create",path:requested,content:"fixture",...(absolute ? {} : {project:"Fixture"})};
  await expect(tool.execute("fixture",input,undefined,undefined,{} as never)).rejects.toThrow("fixture read-only");
  expect(locate).toHaveBeenCalledWith(absolute ? undefined : "Fixture");
  expect(writable).toHaveBeenCalledWith(project,target);
  expect(fs.existsSync(target)).toBe(false);
});

it("checks personal default delivery with no project and returns the saved path", async () => {
  const locate = vi.fn(async () => project);
  const writable = vi.fn();
  const tool = await createBotFileTool({user:"请另存一份会议记录文档",owner:"fixture",inputs,project:locate,writable});
  const result = await tool.execute("fixture",{action:"create",path:"meeting.md",content:"meeting fixture"},undefined,undefined,{} as never);
  const saved = JSON.parse((result.content[0] as {text:string}).text);
  const expected = path.join(fs.realpathSync.native(directory),"Documents","EasyMint","MintBot","Notes","meeting.md");
  expect(locate).not.toHaveBeenCalled();
  expect(writable).toHaveBeenCalledWith(undefined,expected);
  expect(saved.path).toBe(expected);
  expect(fs.readFileSync(saved.path,"utf8")).toBe("meeting fixture");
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

it("keeps a named save project binding when the tool omits project and the absolute path is in Documents", async () => {
  const other = path.join(fixture.documents,"another-project");
  fs.mkdirSync(other,{recursive:true});
  const projects = fixtureProjects(other);
  const target = path.join(other,"wrong.md");
  const user = `请在 Beta 项目保存报告到 \`${target}\``;
  const locate = vi.fn(async (name?:string) => bindWorkProject(projects,name,"source",user));
  const writable = vi.fn();
  const tool = await createBotFileTool({user,owner:"fixture",inputs,project:locate,projectRequested:file=>refersToProjectWrite(projects,user,file),writable});
  await expect(tool.execute("fixture",{action:"create",path:target,content:"fixture"},undefined,undefined,{} as never)).rejects.toThrow("正常相对路径");
  expect(locate).toHaveBeenCalledWith(undefined);
  expect(writable).not.toHaveBeenCalled();
  expect(fs.existsSync(target)).toBe(false);
});

it("treats a project mentioned as the source as a personal-document save", async () => {
  const projects = fixtureProjects(directory);
  const user = "请把 Beta 项目的摘要保存到 `小结.md`";
  const locate = vi.fn(async (name?:string) => bindWorkProject(projects,name,"source",user));
  const writable = vi.fn();
  const tool = await createBotFileTool({user,owner:"fixture",inputs,project:locate,projectRequested:file=>refersToProjectWrite(projects,user,file),writable});
  const input = {action:"create",path:"小结.md",content:"fixture"};
  await tool.execute("fixture",input,undefined,undefined,{} as never);
  await expect(tool.execute("fixture",{...input,project:"Beta"},undefined,undefined,{} as never)).rejects.toThrow("指定保存目标项目");
  expect(locate).not.toHaveBeenCalled();
  const expected = path.join(fs.realpathSync.native(directory),"Documents","EasyMint","MintBot","Notes","小结.md");
  expect(writable).toHaveBeenCalledWith(undefined,expected);
  expect(fs.readFileSync(expected,"utf8")).toBe("fixture");
  expect(fs.existsSync(path.join(project.cwd,"小结.md"))).toBe(false);
});

it("appends to the unquoted file in a named project without an explicit tool project", async () => {
  const projects = fixtureProjects(directory);
  const user = "请在 Beta 项目的 note.md 追加第二行";
  const locate = vi.fn(async (name?:string) => bindWorkProject(projects,name,"source",user));
  const writable = vi.fn();
  const tool = await createBotFileTool({user,owner:"fixture",inputs,project:locate,projectRequested:file=>refersToProjectWrite(projects,user,file),writable});
  const target = path.join(project.cwd,"note.md");
  fs.writeFileSync(target,"第一行\n");
  await tool.execute("fixture",{action:"append",path:"note.md",content:"第二行"},undefined,undefined,{} as never);
  expect(writable).toHaveBeenCalledWith(expect.objectContaining(project),target);
  expect(fs.readFileSync(target,"utf8")).toBe("第一行\n第二行");
});
