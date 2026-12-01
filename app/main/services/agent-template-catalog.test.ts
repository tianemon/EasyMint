import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RESEARCH_TEMPLATE_ID } from "../../shared/agent-templates";
import { callableTemplates, prepareTemplate, templateAdmin, watchTemplate, assertTemplateCurrent } from "./agent-templates";
import { bindWorkerToolset } from "./tool-registry";
vi.mock("electron", () => ({ app: { isPackaged: false } }));

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "em-role-catalog-")); vi.stubEnv("EASYMINT_HOME", home); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

it("resolves caller and route at dispatch time, preserving IDs, pure listing and the user's editable overrides", () => {
  const em = callableTemplates("em"), bot = callableTemplates("mintbot", "materials");
  expect(bot.list().items.map(item => item.id)).toEqual([RESEARCH_TEMPLATE_ID]);
  expect(fs.readdirSync(home)).toEqual([]);
  const custom = templateAdmin.create({ name: "Release", description: "Versions", prompt: "PRIVATE_ROLE_TEXT", profile: "web-research" });
  expect(bot.resolve({ kind: "template", id: custom.id })).toMatchObject({ ok: false, code: "unavailable" });
  expect(prepareTemplate(em, custom.id).prompt).toBe("PRIVATE_ROLE_TEXT");
  const changed = templateAdmin.update(custom.id, { callers: ["em", "mintbot"] }, custom.revision);
  const list = bot.list();
  expect(list.items.some(item => item.id === custom.id)).toBe(true);
  expect(JSON.stringify(list)).not.toContain("PRIVATE_ROLE_TEXT");
  expect(callableTemplates("mintbot", "project").resolve({kind:"template",id:custom.id})).toMatchObject({ok:false,code:"wrong_route"});
  expect(bot.resolve({kind:"template",id:custom.id,expectedRevision:custom.revision})).toMatchObject({ok:false,code:"revision_conflict"});
  const role = prepareTemplate(bot, custom.id);
  const cancel = vi.fn(), release = watchTemplate("mintbot", role, cancel);
  try {
    const edited = templateAdmin.update(custom.id, {prompt:"NEXT"}, changed.revision);
    expect(role.prompt).toBe("PRIVATE_ROLE_TEXT");
    expect(prepareTemplate(bot, custom.id).prompt).toBe("NEXT");
    expect(cancel).not.toHaveBeenCalled();
    templateAdmin.update(custom.id, {enabled:false}, edited.revision);
    expect(cancel).toHaveBeenCalledOnce();
    expect(() => assertTemplateCurrent("mintbot", role)).toThrow();
    expect(bot.list().items.map(item => item.id)).not.toContain(custom.id);
  } finally { release(); }
});

it("rejects a corrupt policy row instead of restoring powers from a previous good snapshot", () => {
  const admin = templateAdmin.create({name:"mine",description:"",prompt:"role",profile:"project-read"});
  const file = path.join(home, "system-prompts-v2.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  delete data.templates[0].profile;
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(data));
  const catalog = callableTemplates("em");
  expect(catalog.resolve({kind:"template",id:admin.id}).ok).toBe(false);
  expect(prepareTemplate(catalog, "builder").template?.id).toBe("default-builder");
  expect(JSON.parse(fs.readFileSync(file, "utf8").trimStart()).templates[0]).not.toHaveProperty("profile");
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
