import beforeFocus from "./__fixtures__/prompts-before-focus.json";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "em-prompt-config-")); vi.stubEnv("EASYMINT_HOME", root); vi.resetModules(); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const file = () => path.join(root, "system-prompts-v2.json");
const legacyFile = () => path.join(root, "system-prompts.json");
const oldFile = () => path.join(root, "agent-templates.json");
const write = (data: unknown) => fs.writeFileSync(file(), JSON.stringify(data));
const writeLegacy = (data: unknown) => fs.writeFileSync(legacyFile(), JSON.stringify(data));
const read = () => JSON.parse(fs.readFileSync(file(), "utf8"));

describe("unified prompt configuration", () => {
  it("moves legacy roles to settings while retaining the user’s memory prose",async()=>{
    const manager=await import("./system-prompt-manager");
    const personality=manager.getPromptDefaults().main.personality;
    fs.mkdirSync(path.join(root,"memory"));
    fs.writeFileSync(path.join(root,"memory","MEMORY.md"),`# MEMORY\n\n## 人设\n${personality}\n\n## 规则\nKEEP_CUSTOM_RULE\n\n## 记忆\nOLD_TEST_MEMORY\n`);
    write({version:2,main:{},templates:[],modes:[]});manager.initializePromptConfiguration();
    expect(read().main.rules).toBe("KEEP_CUSTOM_RULE");expect(read().main.personality).toBeUndefined();
    const markdown = fs.readFileSync(path.join(root,"memory","MEMORY.md"),"utf8");
    expect(markdown).toContain("OLD_TEST_MEMORY");
    expect(markdown).not.toContain("KEEP_CUSTOM_RULE");
    expect(manager.getConversationConfig().main.rules).toBe("KEEP_CUSTOM_RULE");
    expect(manager.getConversationConfig().main.personality).toBe(personality);
  });
  it.each(["templates", "main", "design", "guidance"])("rejects incomplete bundled %s instead of accepting an invalid defaults file", async missing => {
    const dir = path.join(root, "resources", "prompts"); fs.mkdirSync(dir, { recursive: true });
    const defaults = JSON.parse(fs.readFileSync(path.resolve("resources/prompts/defaults.json"), "utf8"));
    if (missing === "templates") delete defaults.templates;
    if (missing === "main") delete defaults.main.rules;
    if (missing === "design") defaults.design.guidelines = "";
    fs.writeFileSync(path.join(dir, "defaults.json"), JSON.stringify(defaults));
    fs.writeFileSync(path.join(dir, "domain-guidance.md"), missing === "guidance" ? " " : "GUIDANCE");
    const paths = await import("../utils/paths"); vi.spyOn(paths, "getResourcesDir").mockReturnValue(path.dirname(dir));
    const manager = await import("./system-prompt-manager");
    expect(() => manager.getPromptDefaults()).toThrow(/应用/);
    expect(() => manager.getConversationConfig()).toThrow(/应用/);
    expect(fs.existsSync(file())).toBe(false);
  });
  it("keeps archived template data intact when the user edits the main profile", async () => {
    const rows = [{id:"default-builder", agentType:"designer", metadata:{untouched:true}}, null];
    write({version:2, main:{}, modes:[], templates:rows, templatePolicyVersion:1});
    const manager = await import("./system-prompt-manager");
    manager.saveMainChat({...manager.getConversationConfig().main,nickname:"My EM"});
    expect(manager.getConversationConfig().main.nickname).toBe("My EM");
    expect(read().templates).toEqual(rows);
    expect(read().templatePolicyVersion).toBe(1);
  });
  it("reads defaults without creating files, separates identity from work rules, and keeps required methods", async () => {
    const manager = await import("./system-prompt-manager");
    const config = manager.getConversationConfig();
    expect(config.main.personality).toContain("主对话助手");
    expect(config.main.personality).toContain("简单问题用短段落");
    expect(config.main.rules).not.toContain("项目经理 + 架构师");
    expect(config.main.rules).toBe("");
    const core=(await import("./agent-context-rules")).getAgentDeliveryRules();
    expect(core).toContain("实际版本");expect(core).toContain("上下文");expect(core).not.toContain("<thinking_language>");
    expect(fs.existsSync(file())).toBe(false);
    expect(fs.existsSync(oldFile())).toBe(false);
  });
  it("does not mutate legacy files on read and preserves all custom bodies and metadata during migration", async () => {
    const main = "\n用户完整旧提示 <identity>研究伙伴</identity>\n保留空白\n";
    writeLegacy({ prompts: [{ id: "selected", content: main, name: "A" }, { id: "unused", content: "UNSELECTED_CUSTOM", name: "B" }], defaultPromptId: "selected",
      conversation: { main: { nickname: "Mori", personality: "CUSTOM_PERSONALITY" }, modes: [{ id: "my-mode", name: "写作", scenario: "写报告时", prompt: "\nCUSTOM_MODE\n", defaultEnabled: true }] } });
    const oldTemplates = JSON.stringify([{ id: "default-builder", name: "我的构建者", description: "历史描述", prompt: "\nCUSTOM_BUILDER\n", agentType: "builder", customized: true, model: "retired" },
      { id: "my-template", name: "我的模板", description: "原描述", prompt: "\nCUSTOM_TEMPLATE\n", agentType: "custom" }]);
    fs.writeFileSync(oldFile(), oldTemplates);
    const before = fs.readFileSync(legacyFile(), "utf8");
    const manager = await import("./system-prompt-manager");
    expect(manager.getConversationConfig().main.rules).toBe(main);
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before);
    manager.initializePromptConfiguration();
    expect(read().version).toBe(2);
    expect(read().legacyPrompts[1].content).toBe("UNSELECTED_CUSTOM");
    expect(manager.getConversationConfig().main.rules).toBe(main);
    expect(manager.getConversationConfig().modes.find(mode => mode.id === "my-mode")?.prompt).toBe("\nCUSTOM_MODE\n");
    expect(read().legacyTemplates).toEqual(JSON.parse(oldTemplates));
    expect(fs.readFileSync(oldFile(), "utf8")).toBe(oldTemplates);
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before);
    const backup = path.join(root, "config-backups", read().migration.backup);
    expect(fs.readFileSync(path.join(backup, "system-prompts.json"), "utf8")).toBe(before);
    expect(fs.readFileSync(path.join(backup, "agent-templates.json"), "utf8")).toBe(oldTemplates);
    const migrated = fs.readFileSync(file(), "utf8"); manager.initializePromptConfiguration();
    expect(fs.readFileSync(file(), "utf8")).toBe(migrated);
  });
  it("preserves manual template text even without the historical customized marker", async () => {
    fs.writeFileSync(oldFile(), JSON.stringify([{ id: "default-evaluator", name: "Eva", description: "desc", prompt: "MANUAL_OVERRIDE", agentType: "evaluator" }]));
    const { initializePromptConfiguration } = await import("./system-prompt-manager");
    initializePromptConfiguration();
    expect(read().legacyTemplates[0].prompt).toBe("MANUAL_OVERRIDE");
  });
  it("does not mistake expanded legacy builtin labels for custom wording", async () => {
    const manager = await import("./system-prompt-manager");
    const baseline = manager.getPromptDefaults().modes.find(item => item.id === "ui-design")!;
    writeLegacy({ prompts: [], conversation: { modes: [{ ...baseline, prompt: "USER_UI_BODY", defaultEnabled: true }] } });
    manager.initializePromptConfiguration();
    const mode = manager.getConversationConfig().modes.find(item => item.id === "ui-design")!;
    expect(mode.prompt).toBe("USER_UI_BODY"); expect(mode.defaultEnabled).toBe(true);
    expect(mode.customizedFields).toEqual([]);
  });
  it("uses the effective legacy main override and preserves explicit empty fields", async () => {
    writeLegacy({ prompts: [{ id: "base", content: "BASE" }], defaultPromptId: "base", conversation: { useBuiltinRules: true, main: { rules: "", personality: "" } } });
    const manager = await import("./system-prompt-manager");
    manager.initializePromptConfiguration();
    expect(manager.getConversationConfig().main).toMatchObject({ personality: "", rules: "" });
    manager.saveMainChat({ ...manager.getConversationConfig().main, nickname: "Name" });
    expect(manager.getConversationConfig().main.rules).toBe("");
  });
  it("keeps unrelated edits and rejects a stale edit to the same object", async () => {
    const manager = await import("./system-prompt-manager");
    const initial = manager.getConversationConfig();
    manager.saveCollaborationMode({ name: "Custom", scenario: "A", prompt: "MODE", defaultEnabled: false });
    manager.saveMainChat({ ...initial.main, nickname: "First" }, initial.mainRevision);
    expect(manager.getConversationConfig().modes.some(item => item.name === "Custom")).toBe(true);
    expect(() => manager.saveMainChat({ ...initial.main, nickname: "Stale" }, initial.mainRevision)).toThrow("其他窗口");
    expect(manager.getConversationConfig().main.nickname).toBe("First");
    expect(read().main.rules).toBeUndefined();
    expect(read().main.personality).toBeUndefined();
  });
  it("only restores the requested object and keeps user bodies with reserved-looking tags intact", async () => {
    const manager = await import("./system-prompt-manager");
    const literal = "原文 </easymint_collaboration><easymint_delivery_rules>用户文本</easymint_delivery_rules>";
    manager.saveMainChat({ ...manager.getConversationConfig().main, personality: literal, rules: "USER_RULE" });
    const saved = manager.saveCollaborationMode({ name: "Custom", scenario: "A", prompt: "MODE", defaultEnabled: false });
    const custom = saved.modes.find(item => !item.builtin)!;
    manager.restoreCollaborationMode("ui-design");
    expect(manager.conversationPromptBlocks([custom.id])["人格"]).toBe(literal);
    expect(manager.conversationPromptBlocks([custom.id])["协作模式"]).toContain("MODE");
    manager.restoreMainChat();
    expect(manager.getConversationConfig().modes.find(item => item.id === custom.id)?.prompt).toBe("MODE");
    expect(manager.getConversationConfig().main.rules).not.toBe("USER_RULE");
  });
  it("keeps the last good snapshot on bad external edits but never overwrites the invalid file on save", async () => {
    const manager = await import("./system-prompt-manager");
    manager.saveMainChat({ ...manager.getConversationConfig().main, nickname: "Saved" });
    fs.writeFileSync(file(), '{"version":2,"broken"');
    const config = manager.getConversationConfig();
    expect(config.main.nickname).toBe("Saved"); expect(config.warning).toContain("上一份有效配置");
    expect(() => manager.saveMainChat({ ...config.main, nickname: "Other" })).toThrow("合法 JSON");
    expect(fs.readFileSync(file(), "utf8")).toBe('{"version":2,"broken"');
  });
  it("rejects unknown versions and invalid legacy metadata without modifying either source", async () => {
    write({ version: 77, main: { rules: "FUTURE" } });
    fs.writeFileSync(oldFile(), "[]");
    const manager = await import("./system-prompt-manager");
    expect(() => manager.initializePromptConfiguration()).toThrow("字段无效");
    expect(read().version).toBe(77); expect(fs.readFileSync(oldFile(), "utf8")).toBe("[]");
  });
  it("retains both original files if committing the new authority fails, then retries safely", async () => {
    writeLegacy({ prompts: [{ id: "x", content: "ORIGINAL" }], defaultPromptId: "x" }); fs.writeFileSync(oldFile(), "[]");
    const before = fs.readFileSync(legacyFile(), "utf8");
    const manager = await import("./system-prompt-manager");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to) === file()) throw new Error("DISK_ERROR"); return rename(from, to); });
    expect(() => manager.initializePromptConfiguration()).toThrow("DISK_ERROR");
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before); expect(fs.readFileSync(oldFile(), "utf8")).toBe("[]");
    vi.restoreAllMocks(); manager.initializePromptConfiguration();
    expect(manager.getConversationConfig().main.rules).toBe("ORIGINAL");
  });
  it("archives incomplete legacy role records without blocking unrelated conversation settings", async () => {
    writeLegacy({prompts:[{id:"custom",content:"MY_MAIN"}],defaultPromptId:"custom"});
    const rows = [{id:"empty",prompt:"",extra:7}, {id:"valid",prompt:"OLD"}];
    fs.writeFileSync(oldFile(),JSON.stringify(rows));
    const manager = await import("./system-prompt-manager");
    manager.initializePromptConfiguration();
    expect(manager.getConversationConfig().main.rules).toBe("MY_MAIN");
    expect(manager.getConversationConfig().warning).toBeUndefined();
    expect(read().legacyTemplates).toEqual(rows);
    expect(fs.readFileSync(path.join(root,"config-backups",read().migration.backup,"agent-templates.json"),"utf8")).toBe(JSON.stringify(rows));
  });

});

it("migrates legacy MD roles to JSON and never lets later MD edits override them",async()=>{
 const manager=await import("./system-prompt-manager");const dir=path.join(root,"memory");fs.mkdirSync(dir);const md=path.join(dir,"MEMORY.md"),original="# MEMORY\n\n## 规则\n\n用户原规则\n\n## 人设\n\n用户原人格\n";fs.writeFileSync(md,original);
 const prior=manager.getConversationConfig();expect(prior.main.rules).toBe("用户原规则");manager.initializePromptConfiguration();const config=manager.getConversationConfig();expect(config.main).toMatchObject({rules:"用户原规则",personality:"用户原人格"});expect(read().rolesInJson).toBe(true);expect(read().main.rules).toBe("用户原规则");
 expect(fs.readFileSync(md,"utf8")).not.toContain("## 规则");expect(fs.readFileSync(md,"utf8")).not.toContain("## 人设");
 fs.writeFileSync(md,"# MEMORY\n\n## 人设\n错误覆盖\n");expect(manager.getConversationConfig().main.personality).toBe("用户原人格");expect(manager.conversationPromptBlocks([])["人格"]).not.toContain("错误覆盖");
 const backup=fs.readdirSync(path.join(root,"config-backups")).find(name=>name.startsWith("roles-"))!;expect(fs.readFileSync(path.join(root,"config-backups",backup,"MEMORY.md"),"utf8")).toBe(original);
});
it("stores role prose only in JSON and restores only its own overrides",async()=>{
 const manager=await import("./system-prompt-manager"),defaults=manager.getPromptDefaults().main;
 manager.saveMainChat({...defaults,nickname:"小八",rules:"只给结论",personality:"简洁"});expect(read().main).toMatchObject({nickname:"小八",rules:"只给结论",personality:"简洁"});expect(fs.existsSync(path.join(root,"memory","MEMORY.md"))).toBe(false);
 manager.saveMainChat({...defaults,nickname:"小八"});expect(read().main.nickname).toBe("小八");expect(read().main.rules).toBeUndefined();expect(read().main.personality).toBeUndefined();
});

it("roundtrips arbitrary Markdown role text and keeps its revision usable for the next save",async()=>{
 const manager=await import("./system-prompt-manager"),initial=manager.getConversationConfig();
 const personality="## 身份\n我叫Mint\n\n\n\n```md\n## 规则\n```\n\n## 性格\n简洁",rules="## 准备\n先调查\n\n## 执行\n再推进";
 const saved=manager.saveMainChat({...initial.main,personality,rules},initial.mainRevision);
 expect(saved.main.personality).toBe(personality);expect(saved.main.rules).toBe(rules);
 expect(manager.conversationPromptBlocks([])["人格"]).toContain(personality);expect(manager.conversationPromptBlocks([])["人格"]).not.toContain("easymint-role");
 expect(()=>manager.saveMainChat({...saved.main,nickname:"新昵称"},saved.mainRevision)).not.toThrow();
});
it("allows role edits independently of a failed or unreadable memory file",async()=>{
 const manager=await import("./system-prompt-manager"),initial=manager.getConversationConfig();const saved=manager.saveMainChat({...initial.main,nickname:"已有昵称",personality:"已有性格",rules:"已有规则"});
 const md=path.join(root,"memory","MEMORY.md");fs.mkdirSync(md);const next=manager.saveMainChat({...saved.main,nickname:"新昵称",rules:"新补充"},saved.mainRevision);expect(next.main.nickname).toBe("新昵称");expect(read().main.rules).toBe("新补充");expect(fs.statSync(md).isDirectory()).toBe(true);
});
it("preserves legacy role bytes when committing their authoritative JSON fails",async()=>{
 const manager=await import("./system-prompt-manager"),md=path.join(root,"memory","MEMORY.md");fs.mkdirSync(path.dirname(md));const original="# MEMORY\n\n## 规则\n原用户规则\n";fs.writeFileSync(md,original);const rename=fs.renameSync;vi.spyOn(fs,"renameSync").mockImplementation((from,to)=>{if(String(to)===file())throw new Error("synthetic config error");return rename(from,to);});
 expect(()=>manager.initializePromptConfiguration()).toThrow("synthetic config error");expect(fs.readFileSync(md,"utf8")).toBe(original);expect(fs.existsSync(file())).toBe(false);
});

it("refreshes only the exact prior default personality in JSON or legacy MD and keeps explicit empty/custom text",async()=>{
 const manager=await import("./system-prompt-manager"),current=manager.getPromptDefaults().main.personality;
 for(const personality of [beforeFocus.personality,beforeFocus.personality+"\nMY_PERSONALITY",""]){
  write({version:2,rolesInJson:true,main:{personality,rules:"USER_RULES"},modes:[],templates:[]});expect(manager.getConversationConfig().main).toMatchObject({personality:personality===beforeFocus.personality?current:personality,rules:"USER_RULES"});expect(read().main.personality).toBe(personality);
 }
 write({version:2,main:{},modes:[],templates:[]});const md=PathFixture();fs.mkdirSync(path.dirname(md),{recursive:true});fs.writeFileSync(md,`# MEMORY\n\n## 人设\n${beforeFocus.personality}\n\n## 规则\nUSER_RULES\n`);manager.initializePromptConfiguration();expect(manager.getConversationConfig().main).toMatchObject({personality:current,rules:"USER_RULES"});
 function PathFixture(){return path.join(root,"memory","MEMORY.md");}
});

it.each([false,true])("roundtrips explicitly saved historical main prose before/after startup upgrade: %s",async(initialized)=>{
 const manager=await import("./system-prompt-manager");
 expect((await import("node:crypto")).createHash("sha256").update(beforeFocus.rules).digest("hex")).toBe(manager.getPromptDefaults().legacyHashes.MAIN_RULES_BEFORE_CORE);
 if(initialized)manager.initializePromptConfiguration();
 const initial=manager.getConversationConfig(),input={...initial.main,personality:beforeFocus.personality,rules:beforeFocus.rules};
 const saved=manager.saveMainChat(input,initial.mainRevision);
 expect(saved.main).toEqual(input);expect(read()).toMatchObject({defaultUpgrade:1,rolesInJson:true,main:{personality:input.personality,rules:input.rules}});
 expect(manager.getConversationConfig().main).toEqual(input);expect(manager.conversationPromptBlocks([])["人格"]).toContain(input.personality);expect(manager.conversationPromptBlocks([])["用户规则"]).toContain(input.rules);
 const next=manager.saveMainChat({...saved.main,nickname:"再次保存"},saved.mainRevision);expect(next.main).toMatchObject({personality:input.personality,rules:input.rules,nickname:"再次保存"});
 const committed=fs.readFileSync(file(),"utf8");manager.initializePromptConfiguration();expect(fs.readFileSync(file(),"utf8")).toBe(committed);
 vi.resetModules();const reopened=await import("./system-prompt-manager");expect(reopened.getConversationConfig().main).toEqual(next.main);
});

it("commits the default upgrade once with legacy JSON/template and MD-role backups intact",async()=>{
 const manager=await import("./system-prompt-manager");
 writeLegacy({prompts:[{id:"builtin-default",content:beforeFocus.rules}],defaultPromptId:"builtin-default"});fs.writeFileSync(oldFile(),JSON.stringify(beforeFocus.templates));
 const md=path.join(root,"memory","MEMORY.md"),original=`# MEMORY\n\n## 人设\n${beforeFocus.personality}\n\n## 规则\n${beforeFocus.rules}\n`;
 fs.mkdirSync(path.dirname(md));fs.writeFileSync(md,original);
 const raw=fs.readFileSync(legacyFile(),"utf8"),templatesRaw=fs.readFileSync(oldFile(),"utf8");
 expect(manager.getConversationConfig().main).toEqual(manager.getPromptDefaults().main);expect(fs.readFileSync(legacyFile(),"utf8")).toBe(raw);expect(fs.readFileSync(md,"utf8")).toBe(original);
 manager.initializePromptConfiguration();expect(read()).toMatchObject({defaultUpgrade:1,rolesInJson:true});expect(manager.getConversationConfig().main).toEqual(manager.getPromptDefaults().main);
 expect(read().legacyTemplates).toEqual(beforeFocus.templates);
 const backup=path.join(root,"config-backups",read().migration.backup);expect(fs.readFileSync(path.join(backup,"system-prompts.json"),"utf8")).toBe(raw);expect(fs.readFileSync(path.join(backup,"agent-templates.json"),"utf8")).toBe(templatesRaw);expect(fs.readFileSync(oldFile(),"utf8")).toBe(templatesRaw);
 const roleBackup=fs.readdirSync(path.join(root,"config-backups")).find(name=>name.startsWith("roles-"))!;expect(fs.readFileSync(path.join(root,"config-backups",roleBackup,"MEMORY.md"),"utf8")).toBe(original);
 const committed=fs.readFileSync(file(),"utf8");manager.initializePromptConfiguration();expect(fs.readFileSync(file(),"utf8")).toBe(committed);
});

it("preserves custom prefixes and explicit empty main fields through the one-time upgrade",async()=>{
 const manager=await import("./system-prompt-manager"),custom=beforeFocus.templates.map(template=>({...template,prompt:"USER_PREFIX\n"+template.prompt}));
 write({version:2,rolesInJson:true,main:{personality:"",rules:"USER_PREFIX\n"+beforeFocus.rules},templates:custom,modes:[]});
 manager.initializePromptConfiguration();expect(read().defaultUpgrade).toBe(1);expect(manager.getConversationConfig().main).toMatchObject({personality:"",rules:"USER_PREFIX\n"+beforeFocus.rules});
 expect(read().templates).toEqual(custom);
 const config=manager.getConversationConfig(),saved=manager.saveMainChat({...config.main,rules:""},config.mainRevision);expect(saved.main).toMatchObject({personality:"",rules:""});
});

it("preserves an explicitly selected legacy custom prompt even when its body equals the old builtin rules",async()=>{
 const manager=await import("./system-prompt-manager");
 writeLegacy({prompts:[{id:"my-saved-rules",name:"My rules",content:beforeFocus.rules}],defaultPromptId:"my-saved-rules",conversation:{useBuiltinRules:false}});
 const raw=fs.readFileSync(legacyFile(),"utf8");expect(manager.getConversationConfig().main.rules).toBe(beforeFocus.rules);expect(fs.readFileSync(legacyFile(),"utf8")).toBe(raw);
 manager.saveCollaborationMode({name:"Unrelated mode",scenario:"",prompt:"MODE",defaultEnabled:false});
 manager.initializePromptConfiguration();expect(read()).toMatchObject({defaultUpgrade:1,main:{rules:beforeFocus.rules}});expect(manager.getConversationConfig().main.rules).toBe(beforeFocus.rules);
 const config=manager.getConversationConfig(),saved=manager.saveMainChat({...config.main,nickname:"仍保留选择"},config.mainRevision);expect(saved.main.rules).toBe(beforeFocus.rules);
 vi.resetModules();expect((await import("./system-prompt-manager")).getConversationConfig().main.rules).toBe(beforeFocus.rules);
});

it("clears a legacy execution template only in its active branch and only once", async () => {
  const {conversationSettingsUpdate:update}=await import("./system-prompt-manager");
  const entry=(message:NonNullable<ReturnType<typeof update>>)=>({
    sourceEntry:{...message,type:"custom_message"},messages:[{role:"custom",content:message.content}],
  }) as never;
  const initial=update({role:"Mint"},[])!;
  expect(initial.details.settingsRevisions).not.toHaveProperty("executionTemplates");
  const old=entry(update({role:"Mint",executionTemplates:"legacy"},[])!);
  const clean=update({role:"Mint"},[old])!;
  expect(JSON.parse(clean.content.slice(clean.content.indexOf("{")))).toEqual({executionTemplates:""});
  expect(update({role:"Mint"},[old,entry(clean)])).toBeUndefined();
  expect(update({role:"Mint"},[entry(initial)])).toBeUndefined();
});
