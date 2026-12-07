import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RESEARCH_TEMPLATE_ID } from "../../shared/agent-templates";
import { callableTemplates, prepareTemplate, assertBundledRole } from "./agent-templates";
import { bindWorkerToolset } from "./tool-registry";
vi.mock("electron", () => ({ app: { isPackaged: false } }));

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "em-role-catalog-")); vi.stubEnv("EASYMINT_HOME", home); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

it("shares the packaged roles and rejects the retired Designer ID", () => {
  const em = callableTemplates("em"), bot = callableTemplates("mintbot", "materials");
  const research = prepareTemplate(bot, RESEARCH_TEMPLATE_ID);
  expect(bot.list().items.map(item => item.id)).toEqual([RESEARCH_TEMPLATE_ID]);
  expect(prepareTemplate(em, RESEARCH_TEMPLATE_ID)).toEqual(research);
  expect(JSON.stringify(em.list())).not.toContain(research.prompt);
  expect(bot.resolve({kind:"template",id:"builder"})).toMatchObject({ok:false,code:"wrong_route"});
  expect(em.resolve({kind:"template",id:"mint-designer"})).toMatchObject({ok:false,code:"unavailable"});
  expect(callableTemplates("mintbot").resolve({kind:"template",id:"mint-designer"})).toMatchObject({ok:false,code:"unavailable"});
  expect(fs.readdirSync(home)).toEqual([]);
});

it("refuses stored roles outside the current packaged definition, including unrecognized IDs and changed prompt text", () => {
  const catalog = callableTemplates("mintbot","materials");
  const role = prepareTemplate(catalog, RESEARCH_TEMPLATE_ID);
  expect(() => assertBundledRole(role)).not.toThrow();
  const earlier = {...role, template:{id:RESEARCH_TEMPLATE_ID,revision:"previous-metadata-format"}};
  expect(() => assertBundledRole(earlier)).not.toThrow();
  expect(earlier.template.revision).toBe("previous-metadata-format");
  expect(() => assertBundledRole({...earlier, profileRevision:"different-capabilities"})).toThrow("内置定义");
  expect(() => assertBundledRole({...role, prompt:"OLD_USER_OVERRIDE"})).toThrow("内置定义");
  expect(() => assertBundledRole({...role, template:{id:"user-role",revision:"old"}})).toThrow("内置目录");
  expect(() => assertBundledRole({...role, template:null})).toThrow();
});

it("enforces the final tool list and live mode before an admitted command starts", async () => {
  let mode = "full";
  const check = vi.fn(), authorize = vi.fn(async () => ({behavior:"allow" as const, executionPolicy: {} as never}));
  const role = prepareTemplate(callableTemplates("mintbot","project"), "builder");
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
