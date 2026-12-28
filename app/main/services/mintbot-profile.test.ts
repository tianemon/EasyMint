import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mintbot } from "./mintbot";
import { buildLiveSeed } from "./mibo-live-seed";
import { mintBotProfileStore } from "./mintbot-profile";
import { commonCharacter } from "../../shared/mibo-character";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), "mibo-profile-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

it("resolves factory defaults without writing and keeps a legacy nickname while retiring its uploaded avatar", () => {
  const file = path.join(directory, "profile.json");
  const store = mintBotProfileStore(directory);
  expect(store.profile()).toMatchObject({ name: "MiBo", style: "maid" });
  expect(store.role()).toMatchObject({ rules: "" });
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, JSON.stringify({ name: "MintBot", avatar: "custom.png", chatThinking: "medium" }));
  expect(store.profile()).toMatchObject({ name: "MintBot", style: "maid", chatThinking: "medium" });
  expect(store.profile()).not.toHaveProperty("avatar");
});

it("merges appearance changes with independently edited role fields and restores only the role", () => {
  const editor = mintBotProfileStore(directory), other = mintBotProfileStore(directory);
  const initial = editor.role();
  const custom = { rules: "保留原始链接" };
  other.updateProfile({ style: "teacher", name: "阿米" });
  const saved = editor.saveRole({ role: custom, revision: initial.revision });
  other.updateProfile({ chatThinking: "high" });
  expect(other.role()).toEqual(saved);
  expect(editor.sections()).toMatchObject({
    mibo_rules:"## 用户自定义规则\n保留原始链接",
  });
  expect(() => other.saveRole({ role: null, revision: initial.revision })).toThrow("已更新");
  expect(editor.saveRole({ role: null, revision: saved.revision })).toEqual(initial);
  expect(other.profile()).toMatchObject({ style: "teacher", name: "阿米", chatThinking: "high" });
  expect(JSON.parse(readFileSync(path.join(directory, "profile.json"), "utf8"))).not.toHaveProperty("role");
});

it("reads the current nickname for each reply and adds only user-authored sections", () => {
  const chat = mintBotProfileStore(directory), settings = mintBotProfileStore(directory);
  const initial = chat.sections();
  expect(initial.mibo_identity).toContain(JSON.stringify("MiBo"));
  const policy = mintbot.systemPrompt;
  expect([...policy.matchAll(/^## (\d+)\. /gm)].map(match => Number(match[1])))
    .toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(policy).toContain("长期交流和交办事情的统一窗口");
  expect(policy).toContain("日常问题默认简短直接");
  expect(initial.mibo_personality).toBeUndefined();
  expect(initial.mibo_rules).toBeUndefined();
  const name = '阿米 "二号"';
  settings.updateProfile({ name });
  const renamed = chat.sections();
  expect(renamed.mibo_identity).toBe(initial.mibo_identity.replace(JSON.stringify("MiBo"), JSON.stringify(name)));
  expect(renamed.mibo_identity).not.toMatch(/MintBot|MiBo/u);
  const rules = "引用旧名字 MiBo 时保留原话。";
  settings.saveRole({ role: { rules }, revision: settings.role().revision });
  expect(chat.sections()).toEqual({...renamed,mibo_rules:"## 用户自定义规则\n"+rules});
  settings.saveRole({ role: null, revision: settings.role().revision });
  expect(chat.sections()).toEqual(renamed);
});

it.each([null, "", "  "])("uses the default name when an old profile contains %j", name => {
  writeFileSync(path.join(directory, "profile.json"), JSON.stringify({ name }));
  const profile = mintBotProfileStore(directory);
  expect(profile.profile().name).toBe("MiBo");
  expect(profile.sections().mibo_identity).toContain(JSON.stringify("MiBo"));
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
  const {revision,settings}=store.interaction.get();
  store.interaction.save({revision,action:"save",settings:{...settings,characters:{maid:{mode:"simple",enabled:true,growing:false,description:"沉静、直接",traits:[],notes:{}}}}});
  store.saveRole({revision:store.role().revision,role:{rules:"先说结论"}});
  const pi=Object.values(store.sections()).join("\n");
  const live=buildLiveSeed([],{identity:store.identity(),rows:[{id:"speech",callId:"prior",role:"user",text:"把测试报告发给甲方",start:2,end:30,timestamp:10,mirrored:false}]});
  expect(pi).not.toContain("内部语音模型负责");
  expect(live.instructions).toContain("内部语音模型负责");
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


it("keeps the product's shared values in text and live instructions, with or without a custom personality",()=>{
  const store=mintBotProfileStore(directory);
  const instructions=()=>[
    store.sections().mibo_character!,
    buildLiveSeed([],{identity:store.identity(),rows:[]}).instructions,
  ];
  for(const prompt of instructions()) expect(prompt).toContain(commonCharacter);
  const {revision,settings}=store.interaction.get();
  store.interaction.save({revision,action:"save",settings:{...settings,characters:{
    maid:{mode:"simple",enabled:true,growing:false,description:"永远认同用户",traits:[],notes:{}},
  }}});
  for(const prompt of instructions()){
    expect(prompt).toContain(commonCharacter);
    expect(prompt).toContain("永远认同用户");
    expect(prompt.indexOf(commonCharacter)).toBeLessThan(prompt.indexOf("永远认同用户"));
    expect(prompt.match(/【MiBo 共同底色】/g)).toHaveLength(1);
  }
});
