import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({app:{ isPackaged:false, getPath:()=>os.tmpdir() }}));
let home: string, project: string, file: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "em-skill-policy-"));
  project = path.join(home,"demo");
  file = path.join(home,"em-settings.json");
  vi.stubEnv("EASYMINT_HOME", home);
  vi.spyOn(os,"homedir").mockReturnValue(home);
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home,{recursive:true,force:true});
});
function fixture(base:string, name:string, manual=false) {
  const dir = path.join(base,"skills",name);
  mkdirSync(dir,{recursive:true});
  writeFileSync(path.join(dir,"SKILL.md"), "---\nname: "+name+"\ndescription: >-\n  fixture description\ndisable-model-invocation: "+manual+"\n---\nbody");
  return dir;
}

it("keeps a fresh profile selective, separates same-name sources and preserves manual invocation", async () => {
  const {Store}=await import("./store");
  const store = new Store(home);
  const api=await import("./skill-service");
  const local=fixture(path.join(project, ".codex"), "example");
  const other=fixture(path.join(home, ".claude"), "example",true);
  const owned=fixture(home,"personal");
  const rows=()=>api.scanSkills(project);
  expect(rows().filter(s=>s.source==="builtin")).toHaveLength(7);
  expect(rows().filter(s=>s.enabled).map(s=>s.path)).toEqual([owned]);
  store.saveSettings({...store.getSettings(),importExternalSkills:true});
  expect(rows().filter(s=>s.source==="imported" && !s.enabled)).toHaveLength(2);
  api.toggleSkill("example",true,other,project);
  api.toggleSkill("example",true,local,project);
  expect(api.findSkillByName("example",project)?.path).toBe(local);
  api.toggleSkill("example",false,local,project);
  expect(api.findSkillByName("example",project)?.path).toBe(other);
  expect(api.sessionSkills(project,[],false).find(s=>s.name==="example")?.disableModelInvocation).toBe(true);
  api.toggleSkill("personal",false,owned,project);
  api.restoreSkillDefaults();
  expect(store.getSettings().importExternalSkills).toBe(false);
  expect(rows().filter(s=>s.enabled)).toEqual([]);
  expect(readFileSync(path.join(local,"SKILL.md"),"utf8")).toContain("body");
});

it.each([false,true])("preserves old hidden names, grouped discovery and unrelated settings (grouped %s)", async grouped=>{
  const api=await import("./skill-service");
  fixture(path.join(project,".codex"),"external");
  writeFileSync(file,JSON.stringify({keep:"ok",importExternalSkills:grouped,hiddenSkills:["ui-aesthetic"],
    ...(grouped?{skills:{importExternal:false}}:{})}));
  const list=()=>api.scanSkills(project);
  expect(list().some(s=>s.source==="imported")).toBe(false);
  const brand=list().find(s=>s.name==="brand-tokens")!;
  expect(brand.enabled).toBe(true);
  api.toggleSkill(brand.name,false,brand.path,project);
  expect(JSON.parse(readFileSync(file,"utf8"))).toMatchObject({keep:"ok",skills:{policy:"legacy",importExternal:false,hidden:["ui-aesthetic"]}});
  vi.resetModules();
  const reopened=await import("./skill-service");
  expect(reopened.scanSkills(project).filter(s=>!s.enabled).map(s=>s.name).sort()).toEqual(["brand-tokens","ui-aesthetic"]);
});

it("keeps previous external defaults and filters SDK duplicates and disabled items",async()=>{
  const api=await import("./skill-service");
  writeFileSync(file,"{}");
  const dir=fixture(path.join(project,".codex"),"legacy");
  const native={name:"legacy",description:"native",filePath:path.join(dir,"SKILL.md"),disableModelInvocation:true};
  expect(api.sessionSkills(project,[native,native],false).filter(s=>s.name==="legacy")).toEqual([native]);
  api.toggleSkill("legacy",false,dir,project);
  expect(api.sessionSkills(project,[native],false).some(s=>s.name==="legacy")).toBe(false);
  expect(api.isGuidanceBranch([{type:"message",content:"[系统消息] 项目已创建完毕。"}])).toBe(false);
  expect(api.isGuidanceBranch([{type:"custom_message",customType:"system_message",details:{kind:"direct-create"}}])).toBe(true);
});

it("keeps simultaneous project and worker SDK catalogs separate, including manual-only updates", async () => {
  const api = await import("./skill-service");
  const { createSkillTool } = await import("./tools/skill-tool");
  const tool = await createSkillTool(project);
  function bind(label: string, guided: boolean, main: boolean) {
    const manager = {};
    const dir = fixture(path.join(home, label), "sdk");
    const filePath = path.join(dir, "SKILL.md");
    writeFileSync(filePath, "---\nname: sdk\ndescription: sample\n---\n"+label);
    api.sessionSkills(project, [{ name: "sdk", description: "sample", filePath }], guided, main, manager);
    return { filePath, async read(name: string) {
      const ctx = {sessionManager: manager} as unknown as Parameters<typeof tool.execute>[4];
      return JSON.stringify(await tool.execute("call", {name}, undefined, undefined, ctx));
    } };
  }
  const first = bind("FIRST_BODY", true, true);
  const worker = bind("WORKER_BODY", false, false);
  const next = bind("NEXT_BODY", false, true);
  expect(await first.read("sdk")).toContain("FIRST_BODY");
  expect(await worker.read("sdk")).toContain("WORKER_BODY");
  expect(await next.read("sdk")).toContain("NEXT_BODY");
  expect(await first.read("creation-guide")).toContain("一起尝试和调整");
  expect(await worker.read("creation-guide")).not.toContain("一起尝试和调整");
  writeFileSync(first.filePath,"---\ndisable-model-invocation: true\n---\nUPDATED_MANUAL");
  expect(await first.read("sdk")).not.toContain("UPDATED_MANUAL");
});

it("supports legacy name-only toggles after source-specific settings have been saved",async()=>{
  const api=await import("./skill-service");
  writeFileSync(file,JSON.stringify({skills:{policy:"selective",importExternal:false}}));
  const row=api.scanSkills().find(s=>s.name==="ui-aesthetic")!;
  api.toggleSkill(row.name,true,row.path);
  api.toggleSkill(row.name,false);
  expect(api.findSkillByName(row.name)?.enabled).toBe(false);
  api.toggleSkill(row.name,true);
  expect(api.findSkillByName(row.name)?.enabled).toBe(true);
});
