import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { callableTemplates, prepareTemplate } from "../agent-templates";
import { bindProjectDirectory } from "../project-directory";
import type { Store } from "../store";
import { writeDocument } from "./document-store";
import { memoryDocumentFile, memoryFile } from "./markdown";
import { bindWorkerMemory, workerMemoryScopes, workerMemoryTools } from "./worker-read";

const blocked = vi.hoisted(() => new Set<string>());
vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("../session-cache", async original => ({...await original<object>(),
  readCache: (id: string) => blocked.has(id) ? { memoryMode:"off" } : null,
}));

it("resolves one set of scopes for a new task and preserves an older run's original access", () => {
  const builder = prepareTemplate(callableTemplates("mintbot"), "builder");
  const research = prepareTemplate(callableTemplates("mintbot"), "builtin:web-research");
  expect(bindWorkerMemory(builder, undefined, "parent", "A").memory?.scopes).toEqual(["project"]);
  expect(bindWorkerMemory(research, undefined, "parent", "A").memory).toBeUndefined();
  expect(bindWorkerMemory(builder, [], "parent", "A").memory).toBeUndefined();
  expect(bindWorkerMemory(builder, undefined, "parent", "A", builder).memory).toBeUndefined();
  expect(bindWorkerMemory(builder, undefined, "parent").memory).toBeUndefined();
  expect(() => bindWorkerMemory(research, ["project"], "parent")).toThrow("绑定一个登记项目");
  expect(workerMemoryScopes.parse(["global","project","global"])).toEqual(["project","global"]);
  expect(() => workerMemoryScopes.parse(["bot"])).toThrow();
});

it("reads only the selected documents, checks the parent setting live and never edits or initializes storage", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"worker-memory-"));
  try {
    const cwd = path.join(root,"B");
    fs.mkdirSync(cwd);
    const directory = bindProjectDirectory(cwd);
    let enabled = true, projectId = "B";
    const store = {getDataDir:()=>root, getProjects:()=>[{id:projectId,path:cwd}],
      getSettings:()=>({memory:{enabled,background:false}})} as unknown as Store;
    const role = prepareTemplate(callableTemplates("em"),"evaluator",{readOnly:true});
    const grant = bindWorkerMemory(role, ["project","global"], "parent", "B").memory;
    const [reader] = await workerMemoryTools(store, grant, directory, () => {});
    const read = (args:Record<string, unknown>) => reader.execute("memory-read", args, undefined, undefined, {} as never);
    await read({action:"read"});
    expect(fs.readdirSync(root)).toEqual(["B"]);
    writeDocument(memoryFile(root,"B"), "- 项目当前约定。");
    writeDocument(memoryFile(root), "- 全局共用约定。");
    writeDocument(memoryFile(root,"B",true), "- 项目历史约定。");
    writeDocument(memoryFile(root,undefined,true), "- 全局旧约定。");
    writeDocument(memoryDocumentFile(root,"bot"), "- 私人助手记录。");
    const current = JSON.stringify((await read({action:"read"})).content);
    expect(current).toContain("项目当前约定");
    expect(current).toContain("全局共用约定");
    expect(current).not.toMatch(/历史约定|旧约定|私人助手/u);
    const history = JSON.stringify((await read({action:"read",scope:"project",history:true})).content);
    expect(history).toContain("项目历史约定");
    expect(history).not.toMatch(/全局|私人助手/u);
    const [onlyProject] = await workerMemoryTools(store,{...grant!,scopes:["project"]},directory,()=>{});
    await expect(onlyProject.execute("denied",{action:"read",scope:"global"},undefined,undefined,{} as never)).rejects.toThrow("未在本次派单");
    await expect(read({action:"save",scope:"global",markdown:"覆盖正文"})).rejects.toThrow();
    await expect(read({action:"read",scope:"bot"})).rejects.toThrow();
    await expect(read({action:"read",project:"A"})).rejects.toThrow();
    expect(fs.readFileSync(memoryFile(root),"utf8")).toBe("- 全局共用约定。");
    blocked.add("parent");
    await expect(read({action:"read"})).rejects.toThrow("关闭记忆");
    expect(await workerMemoryTools(store,grant,directory,()=>{})).toEqual([]);
    blocked.clear();
    enabled = false;
    await expect(read({action:"read"})).rejects.toThrow("关闭记忆");
    enabled = true;
    projectId = "different-registration";
    await expect(read({action:"read",scope:"project"})).rejects.toThrow("绑定的记忆项目已变化");
  } finally {
    blocked.clear();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
