import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareWorkScope, assertBundledRole, sameTemplateHistory } from "./agent-templates";
import { bindWorkerToolset } from "./tool-registry";
vi.mock("electron", () => ({ app: { isPackaged: false } }));

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "em-role-catalog-")); vi.stubEnv("EASYMINT_HOME", home); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

it("rejects every persisted role template without rewriting it", () => {
  for (const profile of ["project-work", "web-research"] as const) {
    const current = prepareWorkScope(profile);
    expect(() => assertBundledRole(current)).not.toThrow();
    expect(() => assertBundledRole({...current, prompt:"OLD_USER_OVERRIDE"})).toThrow("不能继续运行");
    for (const id of ["default-builder", "default-evaluator", "builtin:web-research", "mint-designer", "custom"]) {
      const stored = {...current, template:{id,revision:"old"}};
      expect(() => assertBundledRole(stored)).toThrow("不能继续运行");
      expect(sameTemplateHistory(stored, current)).toBe(false);
      expect(stored.template).toEqual({id,revision:"old"});
    }
  }
  expect(fs.readdirSync(home)).toEqual([]);
});

it("enforces the final tool list and live mode before an admitted command starts", async () => {
  let mode = "full";
  const check = vi.fn(), authorize = vi.fn(async () => ({behavior:"allow" as const, executionPolicy: {} as never}));
  const role = prepareWorkScope("project-work");
  const bound = bindWorkerToolset({caller:"mintbot",role,cwd:home,owner:"worker",getMode:()=>mode,check,authorize});
  const ctx = {signal:new AbortController().signal,toolUseID:"fixture"};
  expect(await bound.authorizeExternal("custom_external",{},ctx)).toMatchObject({behavior:"deny"});
  const permission = await bound.authorize("bash",{command:"echo fixture"},ctx);
  expect(permission.behavior).toBe("allow");
  mode = "readonly";
  if(permission.behavior==="allow") expect(()=>permission.assertExecutionCanStart!()).toThrow();
  expect(await bound.authorize("write",{path:"x"},ctx)).toMatchObject({behavior:"deny"});
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("admits browser tools only for live EM project work", async () => {
  let mode = "standard";
  const role = prepareWorkScope("project-work");
  const base = { caller: "em" as const, role, cwd: home, owner: "worker", getMode: () => mode,
    check: () => {}, authorize: async () => ({ behavior: "allow" as const }) };
  const bound = bindWorkerToolset(base);
  const context = { signal: new AbortController().signal, toolUseID: "browser-check" };
  for (const name of ["show_prototype", "browser", "web_search", "web_fetch"]) {
    mode = "standard";
    expect(bound.admits(name)).toBe(true);
    expect((await bound.authorize(name, {}, context)).behavior).toBe("allow");
    expect(bindWorkerToolset({ ...base, role: { ...role, disableWeb: true } }).admits(name)).toBe(false);
    mode = "readonly";
    expect((await bound.authorize(name, {}, context)).behavior).toBe("deny");
    expect(bindWorkerToolset(base).admits(name)).toBe(false);
  }
});
