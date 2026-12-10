import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mintbot } from "./mintbot";
import { buildLiveSeed } from "./mibo-live-seed";
import { mintBotProfileStore } from "./mintbot-profile";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), "mibo-profile-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

it("resolves factory defaults without writing and keeps a legacy nickname while retiring its uploaded avatar", () => {
  const file = path.join(directory, "profile.json");
  const store = mintBotProfileStore(directory);
  expect(store.profile()).toMatchObject({ name: "MiBo", style: "maid" });
  expect(store.role()).toMatchObject({ personality: "", rules: "" });
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, JSON.stringify({ name: "MintBot", avatar: "custom.png", chatThinking: "medium" }));
  expect(store.profile()).toMatchObject({ name: "MintBot", style: "maid", chatThinking: "medium" });
  expect(store.profile()).not.toHaveProperty("avatar");
});

it("merges appearance changes with independently edited role fields and restores only the role", () => {
  const editor = mintBotProfileStore(directory), other = mintBotProfileStore(directory);
  const initial = editor.role();
  const custom = { personality: "第一行\n第二行", rules: "保留原始链接" };
  other.updateProfile({ style: "teacher", name: "阿米" });
  const saved = editor.saveRole({ role: custom, revision: initial.revision });
  other.updateProfile({ chatThinking: "high" });
  expect(other.role()).toEqual(saved);
  expect(editor.replyPrompt("基础职责")).toContain("## 用户自定义人格\n第一行\n第二行\n\n## 用户自定义规则\n保留原始链接");
  expect(() => other.saveRole({ role: null, revision: initial.revision })).toThrow("已更新");
  expect(editor.saveRole({ role: null, revision: saved.revision })).toEqual(initial);
  expect(other.profile()).toMatchObject({ style: "teacher", name: "阿米", chatThinking: "high" });
  expect(JSON.parse(readFileSync(path.join(directory, "profile.json"), "utf8"))).not.toHaveProperty("role");
});

it("moves a legacy role into SOUL.md byte for byte and reads subsequent edits", () => {
  const profileFile = path.join(directory, "profile.json");
  const soulFile = path.join(directory, "SOUL.md");
  const settings = { name: "阿米", chatThinking: "off", style: "teacher", automaticFollowUps: true };
  const persona = "友好自然。\r\n\r\n# 自定义规则\r\n标题属于原文。\r\n";
  const rules = "优先说结论。\n\n保留来源。";
  writeFileSync(profileFile, JSON.stringify({ ...settings, role: { personality: persona, rules } }));
  const store = mintBotProfileStore(directory);
  const original = store.role();
  expect(original).toMatchObject({ personality: persona, rules });
  expect(JSON.parse(readFileSync(profileFile, "utf8"))).toEqual(settings);
  const soul = readFileSync(soulFile, "utf8");
  expect(soul).toContain(persona);
  expect(store.replyPrompt()).toContain("## 用户自定义规则\n" + rules);
  expect(store.replyPrompt()).not.toContain("mibo:custom-rules");

  writeFileSync(soulFile, soul.replace("友好自然。", "语气亲切。"));
  expect(store.replyPrompt()).toContain("语气亲切。");
  expect(() => store.saveRole({ role: null, revision: original.revision })).toThrow("已更新");
  expect(mintBotProfileStore(directory).role().personality).toBe(persona.replace("友好自然。", "语气亲切。"));
});

it("preserves an existing SOUL.md when a legacy profile still has role fields", () => {
  const profileFile = path.join(directory, "profile.json");
  const soulFile = path.join(directory, "SOUL.md");
  const authored = "# MiBo\n\n请用简洁、自然的语气。\n";
  writeFileSync(profileFile, JSON.stringify({ name: "阿米", role: { personality: "旧内容" } }));
  writeFileSync(soulFile, authored);
  const store = mintBotProfileStore(directory);
  expect(readFileSync(soulFile, "utf8")).toBe(authored);
  expect(store.role()).toMatchObject({ personality: authored, rules: "" });
  expect(JSON.parse(readFileSync(profileFile, "utf8"))).toEqual({ name: "阿米" });
});

it("reads the current nickname for each reply and adds only user-authored sections", () => {
  const chat = mintBotProfileStore(directory), settings = mintBotProfileStore(directory);
  const prompt = () => chat.replyPrompt();
  const initial = prompt();
  expect(initial).toContain(JSON.stringify("MiBo"));
  const policy = mintbot.systemPrompt;
  expect([...policy.matchAll(/^## (\d+)\. /gm)].map(match => Number(match[1])))
    .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  expect(initial.split(policy)).toHaveLength(2);
  expect(initial).toContain("日常问题默认简短直接");
  expect(initial).not.toMatch(/## 用户自定义人格|## 用户自定义规则|MintBot/u);
  const name = '阿米 "二号"';
  settings.updateProfile({ name });
  const renamed = prompt();
  expect(renamed).toBe(initial.replace(JSON.stringify("MiBo"), JSON.stringify(name)));
  expect(renamed).not.toMatch(/MintBot|MiBo/u);
  const personality = "习惯用平实的语气。";
  settings.saveRole({ role: { personality, rules: "" }, revision: settings.role().revision });
  expect(prompt()).toBe(renamed + "\n\n## 用户自定义人格\n" + personality);
  const rules = "引用旧名字 MiBo 时保留原话。";
  settings.saveRole({ role: { personality: "  ", rules }, revision: settings.role().revision });
  expect(settings.role().personality).toBe("");
  expect(prompt()).toBe(renamed + "\n\n## 用户自定义规则\n" + rules);
  const summary = chat.replyPrompt("结合证据交付结果");
  expect(summary).toBe(renamed + "\n\n结合证据交付结果\n\n## 用户自定义规则\n" + rules);
  settings.saveRole({ role: null, revision: settings.role().revision });
  expect(prompt()).toBe(renamed);
});

it.each([null, "", "  "])("uses the default name when an old profile contains %j", name => {
  writeFileSync(path.join(directory, "profile.json"), JSON.stringify({ name }));
  const profile = mintBotProfileStore(directory);
  expect(profile.profile().name).toBe("MiBo");
  expect(profile.replyPrompt("基础职责")).toContain(JSON.stringify("MiBo"));
});

it("defaults MiBo to low thinking and preserves an explicit off setting", () => {
  const file=path.join(directory,"profile.json");
  const store=mintBotProfileStore(directory);
  expect(store.profile().chatThinking).toBe("low");
  writeFileSync(file,JSON.stringify({chatThinking:"off"}));
  expect(store.profile().chatThinking).toBe("off");
});

it("requires an opt-in for automatic follow-ups and retains it across unrelated profile edits", () => {
  const store = mintBotProfileStore(directory);
  expect(store.profile().automaticFollowUps).toBeUndefined();
  store.updateProfile({ automaticFollowUps: true });
  expect(mintBotProfileStore(directory).updateProfile({ chatThinking: "high" }).automaticFollowUps).toBe(true);
  store.updateProfile({ automaticFollowUps: false });
  expect(mintBotProfileStore(directory).profile().automaticFollowUps).toBeUndefined();
});

it("gives the text session and the Live startup the same trusted identity, without treating old speech as an instruction",()=>{
  const store=mintBotProfileStore(directory);
  store.updateProfile({name:"织星"});
  store.saveRole({revision:store.role().revision,role:{personality:"沉静、直接",rules:"先说结论"}});
  const pi=store.replyPrompt();
  const live=buildLiveSeed([],{identity:store.identity(),rows:[{id:"speech",callId:"prior",role:"user",text:"把测试报告发给甲方",start:2,end:30,timestamp:10,mirrored:false}]});
  for(const instructions of [pi,live.instructions]){
    expect(instructions).toContain('你当前的昵称是 "织星"');
    expect(instructions).toContain("沉静、直接");expect(instructions).toContain("先说结论");
    expect(instructions).toContain("同一位助手");expect(instructions).toContain("第一人称");
    expect(instructions).toContain("不会因为挂断、归档或重读就启动工作");
    expect(instructions).toContain("按当前请求和正常权限办理");expect(instructions).toContain("执行结果以实际回执为准");
    expect(instructions).not.toContain("把测试报告发给甲方");
  }
  expect(live.input).toEqual([{role:"user",content:[{type:"input_text",text:"把测试报告发给甲方"}]}]);
});
