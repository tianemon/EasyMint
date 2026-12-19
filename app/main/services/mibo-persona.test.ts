import fs, { statSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {bindGrowth,interactionTool} from "./mibo-growth";
import { interactionStore } from "./mibo-persona";
import { mintBotProfileStore } from "./mintbot-profile";
import { buildLiveSeed } from "./mibo-live-seed";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
let base: string;
beforeEach(() => {base = mkdtempSync(path.join(os.tmpdir(), "mibo-interaction-"));});
afterEach(() => {rmSync(base, {recursive:true,force:true});});

it("keeps rules and preferences separate from the per-character data and rejects stale writes",()=>{
  const profile=mintBotProfileStore(base), store=profile.interaction;
  const role=profile.saveRole({revision:profile.role().revision,role:{rules:"保留原文"}});
  const initial=store.get();
  const chosen=store.save({revision:initial.revision,action:"save",settings:{...initial.settings,habits:["brief"],privateName:"PrivateName"}});
  expect(()=>store.save({action:"reset",revision:initial.revision})).toThrow("已更新");
  expect(profile.identity().personality).toContain("谈工作先给结论");
  expect(JSON.stringify(profile.sections())).not.toContain("PrivateName");
  const changed=store.save({action:"save",revision:chosen.revision,settings:{...chosen.settings,privateName:""}});
  expect(readFileSync(path.join(base,"preferences.json"),"utf8")).not.toContain("PrivateName");
  const undone=store.save({action:"undo",revision:changed.revision});
  expect(undone.settings.privateName).toBe("");
  expect(store.save({action:"reset",revision:undone.revision}).settings).toEqual(initial.settings);
  expect(profile.role()).toEqual(role);
  expect(existsSync(path.join(base,"SOUL.md"))).toBe(false);
});

it("preflights all reset files, refuses a redirected target and preserves unrelated originals",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const store=interactionStore(base),prior=store.get();
  const personality={...newCharacter(),enabled:true,growing:true,description:"仅本人个性"};
  store.save({revision:prior.revision,action:"save",settings:{...prior.settings,privateName:"私下称呼",
    characters:{maid:personality,teacher:personality}}});
  const dir=(name:string)=>path.join(base,"characters",name);
  const blocked=path.join(dir("teacher"),"GROWTH_REFLECTION.json"),outside=path.join(base,"unrelated.json");
  writeFileSync(outside,"must survive");
  fs.linkSync(outside,blocked);
  const before=store.get();
  expect(()=>store.verifyResetTargets()).toThrow("文件引用");
  expect(()=>store.clearAllPersonalization()).toThrow("文件引用");
  expect(store.get()).toEqual(before);
  expect(readFileSync(outside,"utf8")).toBe("must survive");
  fs.unlinkSync(blocked);
  writeFileSync(blocked,'{"notes":"legacy candidate"}');
  expect(()=>store.verifyResetTargets()).not.toThrow();
  store.clearAllPersonalization();
  expect(store.get().settings).toEqual({characters:{},habits:[],privateName:""});
  expect(existsSync(blocked)).toBe(false);
  expect(existsSync(path.join(dir("maid"),"BASE.md"))).toBe(true);
  expect(readFileSync(outside,"utf8")).toBe("must survive");
});

it("rejects arbitrary values and fails closed on damaged optional state without blocking chat", () => {
  const store=interactionStore(base), initial=store.get();
  for(const patch of [{preset:"invalid"},{habits:["quiet","quiet"]},{privateName:"a\nb"},{script:"x"}]){
    expect(()=>store.save({revision:initial.revision,action:"save",settings:{...initial.settings,...patch}})).toThrow();
  }
  writeFileSync(path.join(base,"preferences.json"),"{");
  expect(store.effective().growing).toBe(false);
  expect(()=>store.get()).toThrow();
});

it("keeps the personality owner through every visual and sleeping variant while preserving all prior drafts",async()=>{
  const {newCharacter,characterPrompt}=await import("../../shared/mibo-character");
  const {petAvatars}=await import("../../shared/mibo-pet");
  const profile=mintBotProfileStore(base), store=profile.interaction;
  const initial=store.get();
  const characters=Object.fromEntries(petAvatars.map(id=>[id,{...newCharacter(),mode:"detailed" as const,enabled:true,notes:{speech:"only-"+id}}]));
  const saved=interactionStore(base).save({action:"save",revision:initial.revision,settings:{...initial.settings,characters}});
  const sharedEdit={...saved.settings,habits:["listen"]};
  store.save({action:"save",revision:saved.revision,settings:sharedEdit});
  for (const id of petAvatars){
    profile.updateProfile({style:id});
    const reopened=mintBotProfileStore(base);
    const instructions=buildLiveSeed([],{identity:reopened.identity(),rows:[]}).instructions;
    const sections=reopened.sections();
    expect(sections.mibo_personality).toContain("先讲完");
    expect(instructions).toContain("先讲完");
    for(const value of [sections.mibo_character!,instructions]){
      expect(value).toContain(initial.bases[id]);
      expect(value).toContain("仅补充用户未设定的部分，与用户自定义人格冲突时以自定义为准");
      expect(value).toContain("only-maid");
      expect(value.match(/only-/g)).toHaveLength(1);
    }
  }
  profile.updateProfile({style:"catgirl-nap"});
  expect(profile.identity().character).toBe(characterPrompt(characters.maid,initial.bases.catgirl));
  expect(profile.identity().character).toContain("only-maid");
  expect(store.get().settings.characters).toEqual(characters);
});

it("saves and reloads a full 2000-character freeform personality and allows polishing it",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const {previewRequest}=await import("./mibo-persona");
  const store=mintBotProfileStore(base).interaction;
  const {revision,settings}=store.get();
  const description="写".repeat(1999)+"尾";
  const request={mode:"refine",field:"description",text:description,traits:[],limit:2000,locale:"zh-CN"};
  expect(previewRequest.safeParse(request).success).toBe(true);
  expect(previewRequest.safeParse({...request,limit:2001}).success).toBe(false);
  const saved=store.save({action:"save",revision,settings:{...settings,characters:{maid:{...newCharacter(),enabled:true,description}}}});
  expect(saved.settings.characters?.maid?.description).toBe(description);
  expect(mintBotProfileStore(base).interaction.get().settings.characters?.maid?.description).toBe(description);
  expect(()=>store.save({action:"save",revision:saved.revision,settings:{...settings,characters:{maid:{...newCharacter(),enabled:true,description:description+"超"}}}})).toThrow();
});

it("validates custom input as a whole, keeps the growth and voice budgets bounded",async()=>{
  const {newCharacter,traitIds,toggleTrait,characterPrompt,noteLimit,rapportLimit,descriptionLimit,growthTextLimit,growthNotesLimit}=await import("../../shared/mibo-character");
  const profile=mintBotProfileStore(base),store=profile.interaction;
  const {revision,settings}=store.get();
  const full={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true,description:"创".repeat(descriptionLimit),traits:traitIds.reduce(toggleTrait,[] as string[]),
    notes:{values:"创".repeat(noteLimit)},rapport:"梦".repeat(rapportLimit),growthText:"沉".repeat(growthTextLimit),growthNotes:"不".repeat(growthNotesLimit)};
  const save=(patch:unknown)=>store.save({action:"save",revision,settings:{...settings,characters:{maid:patch}}});
  for(const bad of [{traits:["typo"]},{traits:["calm","calm"]},{growthText:"长".repeat(growthTextLimit+1)},{growthNotes:"长".repeat(growthNotesLimit+1)},
    {description:"一".repeat(descriptionLimit+1)},{notes:{...full.notes,speech:"x"}},{dismissed:["space"]},{rapport:"长".repeat(rapportLimit+1)},{rules:"arbitrary"}]){
    expect(()=>save({...full,...bad})).toThrow();
  }
  const saved=save(full);
  const character=characterPrompt(saved.settings.characters?.maid,saved.bases.maid);
  expect(Buffer.byteLength(character)).toBeLessThan(6500);
  const live=buildLiveSeed([],{identity:{...profile.identity(),personality:"角色".repeat(8000),rules:"指令".repeat(8000)},rows:[]});
  expect(Buffer.byteLength(live.instructions)).toBeLessThanOrEqual(12000);
  expect(live.instructions).toContain(character);
});

it("coalesces only effective changes, keeps a newer cue on a late receipt and forwards the character to voice exactly once",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const {voiceIdentity}=await import("./mibo-live-seed");
  const profile=mintBotProfileStore(base),s=profile.interaction;
  const save=(patch:object)=>{const {settings,revision}=s.get();s.save({action:"save",settings:{...settings,...patch},revision});};
  const custom={...newCharacter(),mode:"detailed",enabled:true,traits:["proud","calm"],notes:{speech:"只讲星星"}};
  save({privateName:"hidden"});
  expect(s.effective().notice).toBeUndefined();
  save({habits:["brief"]});
  const old=s.effective().notice!;
  save({habits:[],characters:{maid:custom}});
  s.acknowledge(old.id);
  const current=s.effective().notice!;
  expect(current.id).not.toBe(old.id);
  expect(profile.identity().personality).toBe("");
  const seed=voiceIdentity(profile.identity());
  expect(seed.personality).toContain("只讲星星");
  expect(seed.personality).not.toContain("hidden");
  expect(buildLiveSeed([],{identity:seed,rows:[]}).instructions.split("只讲星星")).toHaveLength(2);
  s.acknowledge(current.id);
  expect(s.effective().notice).toBeUndefined();
  save({habits:["quiet"]});save({habits:[]});
  expect(s.effective().notice).toBeUndefined();
});

it("assembles expressive traits only when selected, including seemingly opposite tendencies, with identical voice and text personalities",async()=>{
  const {newCharacter,portraitIds}=await import("../../shared/mibo-character");
  const {voiceIdentity}=await import("./mibo-live-seed");
  const p=mintBotProfileStore(base);
  const {settings,revision}=p.interaction.get();
  const words=["文艺范","科技狂","爱唠嗑","文静害羞","急性子"];
  for(const word of words)expect(p.identity().character).not.toContain(word);
  const maid={...newCharacter(),mode:"detailed",enabled:true,traits:["literary","techie","talkative","shy","impatient"]};
  const next=p.interaction.save({revision,action:"save",settings:{...settings,characters:{maid}}});
  const packet=voiceIdentity(p.identity());
  const instructions=buildLiveSeed([],{identity:packet,rows:[]}).instructions;
  for(const sample of [p.sections().mibo_character!,instructions,packet.personality]){
    for(const word of [...words,"光影","原理","收尾","腼腆","不催人"])expect(sample).toContain(word);
    expect(sample).not.toContain("考据派");
  }
  expect(portraitIds.length).toBeGreaterThan(words.length);
  p.interaction.save({revision:next.revision,action:"save",settings:{...settings,characters:{maid:{...maid,baseOnly:true}}}});
  for(const word of words)expect(p.identity().character).not.toContain(word);
});

it("lets the model write, combine, replace and forget entirely novel traits without tags or approval",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const p=mintBotProfileStore(base),s=p.interaction;
  const initial=s.get();
  expect(bindGrowth(s,s.effective(),()=>true)).toBeUndefined();
  const manual={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true,notes:{nature:"温和而坦率"},rapport:"不用假装赞成我"};
  s.save({revision:initial.revision,action:"save",settings:{...initial.settings,characters:{maid:manual}}});
  const tool=interactionTool(bindGrowth(s,s.effective(),()=>true)!);
  const call=(raw:unknown)=>tool.execute("test",raw,undefined,undefined,{} as never);
  expect(JSON.stringify(tool.parameters)).not.toMatch(/nuance|brief|habit|space|suggestion/u);
  const first="听他讲旧城时，我越来越喜欢用街角的声音给每一条街取名字。";
  const notes="从那段夹着自行车铃声的录音开始。";
  await call({action:"update",portrait:first,notes});
  expect(JSON.stringify(p.sections())).toContain(first);
  expect(JSON.stringify(p.sections())).not.toContain(notes);
  expect(JSON.stringify((await call({action:"read"})).content)).toContain(notes);
  const changed="我现在会先等他给街巷取名，再用一声小小的和弦回应。";
  await call({action:"update",portrait:changed});
  expect(JSON.stringify(p.sections())).not.toContain(first);
  expect(p.identity().character).toContain(changed);
  expect(s.get().settings.characters!.maid).toMatchObject({...manual,growthNotes:notes,growthText:changed});
  await call({action:"update",notes:""});
  expect(s.get().settings.characters!.maid?.growthNotes).toBeUndefined();
  await expect(call({action:"update",portrait:"ok",habits:["brief"]})).rejects.toThrow();
  await expect(call({action:"update",portrait:"ok",avatar:"teacher"})).rejects.toThrow();
  await call({action:"update",portrait:""});
  expect(p.identity().character).not.toContain(changed);
  expect(p.identity().character).toContain("不用假装赞成我");
  expect(p.identity().character).toContain("温和而坦率");
});

it("checks avatar, permission, pause, undo and concurrent edits at the write boundary",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const p=mintBotProfileStore(base),s=p.interaction;
  const save=(patch:object)=>{
    const {revision,settings}=s.get();
    return s.save({action:"save",revision,settings:{...settings,characters:{...settings.characters,...patch}}});
  };
  const active={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true};
  save({maid:active});
  let allowed=true;
  const open=()=>bindGrowth(s,s.effective(),()=>allowed)!;
  const old=open(),writer=open();
  interactionStore(base).save({action:"save",revision:s.get().revision,settings:{...s.get().settings,characters:{maid:active,teacher:active}}});
  writer.update({portrait:"我们都喜欢倒着念新发明的名字"});
  expect(()=>old.update({portrait:"late"})).toThrow("变化");
  const undo=s.save({revision:s.get().revision,action:"undo"});
  expect(undo.settings.characters?.maid?.growthText).toBeUndefined();
  expect(()=>writer.update({portrait:"late"})).toThrow("变化");
  const live=open();
  live.update({portrait:"相处后更耐心"});
  const paused=save({maid:{...s.get().settings.characters!.maid!,growing:false}});
  expect(JSON.stringify(p.sections())).toContain("相处后更耐心");
  expect(bindGrowth(s,s.effective(),()=>true)).toBeUndefined();
  expect(()=>live.update({portrait:"late"})).toThrow();
  save({maid:{...paused.settings.characters!.maid!,growing:true}});
  const next=open();
  p.updateProfile({style:"teacher"});
  expect(()=>next.read()).toThrow();
  expect(()=>next.update({portrait:"late"})).toThrow();
  const revoked=open();
  allowed=false;
  expect(()=>revoked.update({portrait:"late"})).toThrow();
  expect(JSON.stringify(p.sections())).toContain("相处后更耐心");
});

it("keeps only the active manual draft in text, trial, growth and voice across reloads",async()=>{
  const {trialPrompt}=await import("./mibo-persona-draft");
  const p=mintBotProfileStore(base),store=p.interaction;
  const role=p.saveRole({role:{rules:"保留通用规则"},revision:p.role().revision});
  const mixed={mode:"simple",enabled:true,growing:true,description:"手写整体",traits:["subtle","vivid"],notes:{emotion:"独立分项"},growthText:"共同经历"};
  const save=(patch:object)=>{
    const {revision,settings}=store.get();
    return store.save({revision,action:"save",settings:{...settings,characters:{maid:{...mixed,...patch}}}});
  };
  save({});
  const check=(active:string,inactive:string)=>{
    const profile=mintBotProfileStore(base),s=profile.interaction;
    const settings=s.get().settings;
    const growth=bindGrowth(s,s.effective(),()=>true)!.context();
    const trial=trialPrompt({settings,avatar:"maid",text:"你好"},"MiBo",role.rules,s.baseText("maid")).systemPrompt;
    expect(trial).toContain("保留通用规则");
    expect(profile.identity().rules).toContain("保留通用规则");
    for(const output of [trial,JSON.stringify(profile.sections()),buildLiveSeed([],{identity:profile.identity(),rows:[]}).instructions,JSON.stringify(growth)]){
      expect(output).toContain(active);
      expect(output).toContain("共同经历");
      expect(output).not.toContain(inactive);
      expect(output).not.toMatch(/旧默认文字|活泼主动|科技狂/);
    }
  };
  check("手写整体","独立分项");
  const before=store.effective();
  store.acknowledge(before.notice!.id);
  save({simpleTraits:["techie"]});
  expect(store.effective().epoch).toBe(before.epoch);
  expect(store.effective().notice).toBeUndefined();
  save({mode:"detailed"});
  check("独立分项","手写整体");
  expect(store.effective().character).toContain("喜形于色");
  expect(store.effective().character).not.toContain("含蓄");
  save({mode:"simple",description:""});
  expect(p.identity().personality).toBe("");
  expect(p.identity().character).not.toContain("独立分项");
});

it("isolates concurrent editors, local bases and precise growth edits at the filesystem boundary",async()=>{
  const a=interactionStore(base),b=interactionStore(base);
  const initial=a.get();
  const manual={mode:"detailed",enabled:true,growing:true,description:"话少",traits:[],notes:{}};
  const first=a.save({action:"save",revision:initial.revision,settings:{...initial.settings,characters:{maid:manual}}});
  const folder=path.join(base,"characters","maid");
  const personality=path.join(folder,"personality.json"),growth=path.join(folder,"GROWTH.md");
  const inode=statSync(personality).ino;
  const second=b.save({action:"save",revision:initial.revision,settings:{...initial.settings,characters:{teacher:manual}}});
  expect(second.settings.characters?.maid).toEqual(first.settings.characters?.maid);
  expect(()=>a.save({action:"save",revision:initial.revision,settings:{...initial.settings,characters:{maid:{...manual,description:"冲突"}}}})).toThrow("已更新");
  const other=path.join(base,"characters","teacher","personality.json");
  const otherInode=statSync(other).ino;
  writeFileSync(path.join(folder,"BASE.md"),"喜欢看海");
  expect(a.effective().character).toContain("喜欢看海");
  expect(a.effective("teacher").character).not.toContain("喜欢看海");
  const writer=bindGrowth(a,a.effective(),()=>true)!;
  writer.update({portrait:"甲\n乙\n丙",notes:"札记原文"});
  writer.update({edits:[{field:"portrait",before:"乙",after:"丁"}]});
  expect(writer.read()).toEqual({portrait:"甲\n丁\n丙",notes:"札记原文"});
  expect(()=>writer.update({edits:[{field:"portrait",before:"乙",after:"失效"}]})).toThrow("原文");
  expect(statSync(personality).ino).toBe(inode);
  expect(readFileSync(personality,"utf8")).not.toMatch(/札记原文|growthText|growthNotes/);
  expect(readFileSync(growth,"utf8")).not.toContain("话少");
  const saved=a.get(),before=statSync(growth).ino;
  const characters=saved.settings.characters!;
  a.save({action:"save",revision:saved.revision,settings:{...saved.settings,characters:{...characters,maid:{...characters.maid!,description:"精简"}}}});
  expect(statSync(growth).ino).toBe(before);
  expect(statSync(other).ino).toBe(otherInode);
  expect(existsSync(path.join(base,"preferences.json"))).toBe(false);
  expect(existsSync(path.join(base,"interaction.json"))).toBe(false);
  writeFileSync(other,"{");
  const isolated=bindGrowth(a,a.effective(),()=>true)!;
  expect(isolated.update({notes:"仅写当前形象"})).toBe(true);
  expect(readFileSync(other,"utf8")).toBe("{");
});

it("resets only the selected avatar and can undo without disturbing another avatar or shared rules",()=>{
  const store=interactionStore(base);
  const item={mode:"simple",enabled:true,growing:true,description:"自己的语气",growthText:"成长正文",growthNotes:"私有札记",traits:[],notes:{}};
  const {settings,revision}=store.get();
  const saved=store.save({action:"save",revision,settings:{...settings,characters:{maid:item,teacher:item}}});
  const file=(avatar:string,name:string)=>path.join(base,"characters",avatar,name);
  const files=[file("teacher","personality.json"),file("teacher","GROWTH.md"),file("maid","BASE.md")];
  const stamps=()=>files.map(f=>statSync(f).ino);
  const before=stamps();
  store.saveRules({role:{rules:"校对日期"},revision:store.rules().revision});
  const reset=store.save({action:"save",revision:saved.revision,settings:{...saved.settings,characters:{teacher:item}}});
  expect(reset.settings.characters?.maid).toBeUndefined();
  expect(existsSync(file("maid","GROWTH.md"))).toBe(false);
  expect(existsSync(file("maid","personality.json"))).toBe(false);
  expect(stamps()).toEqual(before);
  expect(store.save({action:"undo",revision:reset.revision}).settings.characters?.maid).toEqual(item);
  expect(stamps()).toEqual(before);
  expect(store.rules().rules).toBe("校对日期");
});

function pairedProfiles(){
  const store=interactionStore(base);
  const item={mode:"detailed",enabled:true,growing:true,description:"独立设定",traits:[],notes:{},growthText:"正文",growthNotes:"札记"};
  const initial=store.get();
  const saved=store.save({action:"save",revision:initial.revision,settings:{...initial.settings,characters:{maid:item,teacher:item}}});
  const file=(avatar:string,name="GROWTH.md")=>path.join(base,"characters",avatar,name);
  return {store,item,saved,file};
}

it("validates all growth documents before a reset and rolls back a later disk failure",()=>{
  const {store,item,saved,file}=pairedProfiles();
  const files=[file("maid"),file("maid","personality.json"),file("teacher"),file("teacher","personality.json")];
  const bytes=()=>files.map(f=>readFileSync(f,"utf8"));
  const original=bytes();
  const save=(growthNotes:string)=>store.save({action:"save",revision:saved.revision,
    settings:{...saved.settings,privateName:"新称呼",characters:{teacher:{...item,growthNotes,description:"新设定"}}}});
  expect(()=>save("<!-- mibo:notes -->")).toThrow("保留分隔符");
  expect(bytes()).toEqual(original);
  const rename=fs.renameSync;
  const failure=vi.spyOn(fs,"renameSync").mockImplementation((from,to)=>{
    if(to===path.join(base,"preferences.json"))throw new Error("late failure");
    rename(from,to);
  });
  try{expect(()=>save("新札记")).toThrow("late failure");}finally{failure.mockRestore();}
  expect(bytes()).toEqual(original);
  expect(store.get()).toEqual(saved);
  expect(save("新札记").settings.characters?.maid).toBeUndefined();
});

it("reads CRLF and isolates an unreadable avatar while preserving the source across saves",()=>{
  const {store,saved,file}=pairedProfiles();
  const journal=file("maid");
  const crlf=readFileSync(journal,"utf8").replaceAll("\n","\r\n");
  writeFileSync(journal,crlf);
  expect(store.get()).toEqual(saved);
  expect(store.effective().character).toContain("正文");
  writeFileSync(journal,"损坏的档案");
  const damaged=store.get();
  expect(damaged.unavailable).toEqual(["maid"]);
  expect(store.effective().growing).toBe(false);
  const teacher={...damaged.settings.characters!.teacher!,notes:{nature:"只改教师"}};
  const update=store.save({action:"save",revision:damaged.revision,settings:{...damaged.settings,characters:{teacher}}});
  expect(store.effective("teacher").character).toContain("只改教师");
  expect(()=>store.save({action:"save",revision:update.revision,settings:saved.settings})).toThrow("已更新");
  expect(readFileSync(journal,"utf8")).toBe("损坏的档案");
  writeFileSync(journal,crlf);
  expect(store.get().unavailable).toEqual([]);
  expect(store.get().settings.characters?.maid).toEqual(saved.settings.characters?.maid);
});

it("reports only committed portrait changes even when the model resubmits unchanged text",async()=>{
  const {store}=pairedProfiles();
  const tool=interactionTool(bindGrowth(store,store.effective(),()=>true)!);
  async function update(body:object){
    const result=await tool.execute("id",{action:"update",...body},undefined,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  }
  expect(await update({portrait:" 正文 ",notes:"新札记"})).toEqual({applied:true,portraitUpdated:false,availableNextTurn:false});
  expect(await update({edits:[{field:"portrait",before:"正文",after:"正文"}],notes:"再改"})).toMatchObject({applied:true,portraitUpdated:false});
  expect(await update({notes:"再改"})).toMatchObject({applied:false,portraitUpdated:false});
  expect(await update({portrait:""})).toEqual({applied:true,portraitUpdated:true,availableNextTurn:true});
});

it("upgrades the active legacy owner lazily without re-keying profiles or overwriting other drafts",()=>{
  const {store,file}=pairedProfiles();
  const profile=path.join(base,"profile.json");
  const original=JSON.stringify({style:"teacher",name:"小米"});
  writeFileSync(profile,original);
  const before=store.get();
  store.save({revision:before.revision,action:"save",settings:{...before.settings,habits:["brief"],characters:{
    ...before.settings.characters,teacher:{...before.settings.characters!.teacher!,notes:{speech:"老师设定"},growthText:"老师成长"},
  }}});
  const snapshot=()=>["maid","teacher"].flatMap(avatar=>["personality.json","GROWTH.md"].map(name=>readFileSync(file(avatar,name),"utf8")));
  const bytes=snapshot();
  const old=mintBotProfileStore(base);
  expect(old.interaction.get().personalitySource).toBe("teacher");
  expect(readFileSync(profile,"utf8")).toBe(original);
  const stale=bindGrowth(old.interaction,old.interaction.effective(),()=>true)!;
  old.updateProfile({style:"maid"});
  expect(()=>stale.update({portrait:"超时结果"})).toThrow();
  const reopened=mintBotProfileStore(base);
  expect(reopened.interaction.get().personalitySource).toBe("teacher");
  expect(reopened.identity().character).toContain(before.bases.maid);
  expect(reopened.identity().character).toContain("老师设定");
  expect(reopened.identity().character).toContain("老师成长");
  expect(reopened.identity().personality).toContain("谈工作先给结论");
  expect(snapshot()).toEqual(bytes);
  const active=bindGrowth(reopened.interaction,reopened.interaction.effective(),()=>true)!;
  active.update({portrait:"新成长"});
  expect(reopened.interaction.get().settings.characters!.teacher!.growthText).toBe("新成长");
  expect(snapshot().slice(0,2)).toEqual(bytes.slice(0,2));
});

it("rejects a legacy phone edit on the visual key and excludes hidden archives from reset and partial saves",()=>{
  const {file}=pairedProfiles(),profiles=mintBotProfileStore(base);
  profiles.updateProfile({style:"teacher"});
  const s=profiles.interaction,{revision,settings}=s.get();
  const archive=()=>["GROWTH.md","personality.json"].map(name=>readFileSync(file("teacher",name),"utf8"));
  const was=archive();
  const wrong={...settings,characters:{...settings.characters,teacher:{...settings.characters!.teacher!,description:"来自旧版"}}};
  expect(()=>s.save({action:"save",revision,settings:wrong})).toThrow("已更新");
  expect(archive()).toEqual(was);
  const partial=s.save({action:"save",revision,settings:{...settings,characters:{teacher:settings.characters!.teacher}}});
  expect(partial.settings.characters!.maid).toEqual(settings.characters!.maid);
  expect(archive()).toEqual(was);
  const saved=s.save({action:"save",revision,settings:{...settings,characters:{maid:{...settings.characters!.maid!,description:"正确草稿"}}}});
  expect(archive()).toEqual(was);
  const cleared=s.save({action:"reset",revision:saved.revision});
  expect(archive()).toEqual(was);
  expect(cleared.settings.characters!.teacher).toEqual(settings.characters!.teacher);
  expect(cleared.settings.characters!.maid).toBeUndefined();
});

it("invalidates in-progress writes when two visually empty mode drafts are switched back and forth",async()=>{
  const {newCharacter}=await import("../../shared/mibo-character");
  const store=mintBotProfileStore(base).interaction;
  function set(mode:"simple"|"detailed"){
    const {revision,settings}=store.get();
    store.save({action:"save",revision,settings:{...settings,characters:{maid:{...newCharacter(),enabled:true,growing:true,mode}}}});
  }
  set("detailed");
  const prior=store.effective();
  const writer=bindGrowth(store,prior,()=>true)!;
  set("simple");
  expect(bindGrowth(store,store.effective(),()=>true)).toBeDefined();
  expect(()=>writer.update({portrait:"迟到的结果"})).toThrow();
  set("detailed");
  expect(store.effective().epoch).not.toBe(prior.epoch);
  expect(()=>writer.update({portrait:"迟到的结果"})).toThrow();
  expect(store.get().settings.characters!.maid!.growthText).toBeUndefined();
});

it("preserves tool receipts but excludes role edits, notes and content from stale grants and summaries",async()=>{
  const {protectGrowthNotes}=await import("./mibo-personalization");
  const history=[
    {role:"assistant",content:[{type:"toolCall",id:"old",name:"mibo_interaction",arguments:{action:"update",
      portrait:"旧个性",notes:"旧札记",edits:[{field:"portrait",before:"旧词",after:"新词"}]}}]},
    {role:"toolResult",toolName:"mibo_interaction",toolCallId:"old",details:{growthScope:"old-scope"},
      content:[{type:"text",text:JSON.stringify({portrait:"旧个性",notes:"旧札记",applied:true})}]},
  ] as unknown as Parameters<typeof protectGrowthNotes>[0];
  const before=JSON.stringify(history);
  expect(protectGrowthNotes(history,"old-scope")).toBe(history);
  for(const scope of [undefined,"changed-scope"]){
    const projected=JSON.stringify(protectGrowthNotes(history,scope));
    expect(projected).not.toMatch(/旧个性|旧札记|旧词|新词/);
    expect(projected).toContain("applied");
    expect(projected).toContain("update");
  }
  expect(JSON.stringify(history)).toBe(before);
});
