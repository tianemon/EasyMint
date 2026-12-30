// @vitest-environment happy-dom
import { act,createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import type { MiBoLiveSettings, MiBoLiveSettingsChange } from "@shared/mibo-voice";
import { isMiBoLiveVoice, liveVoiceCatalog } from "@shared/mibo-live-voice-catalog";
import { MintBotLiveSettings } from "./MintBotLiveSettings";
import { applyUiLanguage, uiText } from "../../lib/i18n";

async function setup(revealKey?: (id:string,provider:"openai"|"qwen")=>Promise<string>){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const container=document.body.appendChild(document.createElement("div")),root=createRoot(container);
  const profiles={openai:{configured:true,keyLength:11,voice:"marin"},qwen:{configured:false,keyLength:0,voice:"yunshu",workspaceId:""}};
  let model:"gpt-live-1.1"|"gpt-live-1.2"="gpt-live-1.1";
  let voice12:string|undefined;
  let customVoices:NonNullable<MiBoLiveSettings["customVoices"]>=[];
  function state(provider:"openai"|"qwen"):MiBoLiveSettings{return {provider,scope:"local",instanceId:"one",profiles,...profiles[provider],...(provider==="openai"&&{model,customVoices,voice:model==="gpt-live-1.2"?voice12??profiles.openai.voice:profiles.openai.voice})};}
  const saveSettings=vi.fn(async(change:MiBoLiveSettingsChange)=>{
    const profile=profiles[change.provider];
    switch(change.action){
      case "clear":profile.configured=false;break;
      case "save":profile.configured=true;profile.keyLength=change.apiKey.length;if(change.provider==="qwen")profiles.qwen.workspaceId=change.workspaceId??"";break;
      case "select":if(change.provider==="openai"&&change.model)model=change.model;break;
      case "add-custom-voice":customVoices=[...customVoices,{id:change.id,name:change.name}];break;
      case "remove-custom-voice":customVoices=customVoices.filter(v=>v.id!==change.id);if(voice12===change.id)voice12="default";if(profile.voice===change.id)profile.voice="default";break;
      case "voice":if(change.provider==="openai"&&model==="gpt-live-1.2")voice12=change.voice;else profile.voice=change.voice;break;
    }
    return state(change.provider);
  });
  await act(async()=>root.render(createElement(MintBotLiveSettings,{api:{settings:async()=>state("openai"),saveSettings,revealKey}})));
  const button=(sel:string)=>container.querySelector<HTMLButtonElement>(sel)!;
  const input=(sel:string)=>container.querySelector<HTMLInputElement>(sel)!;
  async function list(id:string){
    await act(async()=>button(id).click());
    const menu=document.body.querySelector<HTMLElement>('.mintbot-settings-options[role="listbox"]');
    expect(menu?.parentElement).toBe(document.body);
    expect(menu?.getAttribute("aria-labelledby")).toBe(id.slice(1));
    return [...menu!.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  }
  async function pick(id:string,regex:RegExp){
    const option=(await list(id)).find(x=>regex.test(x.textContent??""));
    expect(option).toBeDefined();await act(async()=>option!.click());
  }
  async function fill(sel:string,value:string){
    const element=input(sel);
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(element,value);
      element.dispatchEvent(new Event("input",{bubbles:true}));
    });
  }
  return {button,input,list,pick,fill,saveSettings,cleanup:async()=>{await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();}};
}

it("reveals only on demand, never submits a preview, and drops late replies after hiding or switching", async()=>{
  let resolve!:(key:string)=>void;
  const reveal=vi.fn(()=>new Promise<string>(done=>{resolve=done;}));
  const f=await setup(reveal);
  try{
    const field=()=>f.input("#mibo-live-key");
    const eye=()=>f.button("#mibo-live-key + button");
    expect(reveal).not.toHaveBeenCalled();
    await act(async()=>eye().click());
    expect(reveal).toHaveBeenCalledWith("one","openai");
    await act(async()=>resolve("fixture-key"));
    expect([field().value,field().type,field().readOnly]).toEqual(["fixture-key","text",true]);
    expect(f.button("button[type=submit]").disabled).toBe(true);
    await act(async()=>{window.dispatchEvent(new Event("blur"));});
    expect([field().value,field().type,field().placeholder]).toEqual(["","password","•".repeat(11)]);
    await act(async()=>eye().click());
    await act(async()=>eye().click());
    await act(async()=>resolve("late-key"));
    expect(field().value).toBe("");
    await act(async()=>eye().click());
    await f.pick("#mibo-live-api",/Qwen/);
    await act(async()=>resolve("wrong-provider"));
    expect([field().value,field().type,field().placeholder]).toEqual(["","password",""]);
  }finally{await f.cleanup();}
});

it("switches models without transferring a secret draft, scopes save/remove independently, and restores that provider's voice",async()=>{
  const f=await setup();try{
    const key=()=>f.input("#mibo-live-key"), submit=()=>f.button("button[type=submit]");
    expect([key().type,key().value,key().placeholder]).toEqual(["password","","•".repeat(11)]);
    await f.fill("#mibo-live-key","unsaved-openai-test-value");
    const providers=await f.list("#mibo-live-api");
    expect(providers.map(option=>option.textContent)).toEqual(["千问 Qwen · Audio 4.0 Realtime Preview","OpenAI · GPT-Live-1.1","OpenAI · GPT-Live-1.2"]);
    expect(providers[1]?.getAttribute("aria-selected")).toBe("true");
    await act(async()=>providers[0]?.click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"select",instanceId:"one"});
    expect(key().value).toBe("");expect(key().placeholder).toBe("");
    await f.fill("#mibo-live-key","test-qwen-key");expect(submit().disabled).toBe(true);
    await f.fill("#mibo-live-workspace","ws-test");expect(submit().disabled).toBe(false);
    await act(async()=>submit().click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"save",instanceId:"one",apiKey:"test-qwen-key",workspaceId:"ws-test"});
    expect([key().value,key().placeholder]).toEqual(["","•".repeat(13)]);
    await f.pick("#mibo-live-voice",/青柚/);
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"voice",instanceId:"one",voice:"qingyou"});
    await f.pick("#mibo-live-api",/OpenAI/);
    expect(f.button("#mibo-live-voice").textContent).toMatch(/Marin/);
    expect(f.input("#mibo-live-workspace")).toBeNull();
    await act(async()=>f.button("button[data-action=clear-key]").click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",action:"clear",instanceId:"one"});
    await f.pick("#mibo-live-api",/Qwen/);
    expect(f.button("#mibo-live-voice").textContent).toMatch(/青柚/);
    expect(f.input("#mibo-live-workspace").value).toBe("ws-test");expect(key().placeholder).toBe("•".repeat(13));
  }finally{await f.cleanup();}
});

it("shows all documented wire IDs, labelled regional influence and strictly unknown metadata, without bundled user voices",async()=>{
  await applyUiLanguage({locale:"zh-CN",preference:"zh-CN"});
  const f=await setup();try{
    const options=await f.list("#mibo-live-voice"),labels=options.map(x=>x.textContent);
    expect(options).toHaveLength(49);expect(labels.slice(0,2).map(text=>text?.split(" · ")[0])).toEqual(["Bailin","Tanyang"]);
    // Region-documented voices stay ahead of every incomplete entry, apart from Mandarin.
    const names=labels.map(text=>text?.split(" · ")[0]);
    const documented=liveVoiceCatalog.openai.filter(v=>v.language!=="zh"&&v.region&&v.presentation);
    expect(names.slice(2,2+documented.length)).toEqual(documented.map(v=>v.name));
    expect(names.indexOf("Marin")).toBeGreaterThan(names.indexOf("Bossa"));
    expect(names.indexOf("Shida")).toBeGreaterThan(names.indexOf("Bossa"));expect(labels.filter(x=>x?.includes("MiBo 自定义"))).toHaveLength(0);
    expect(labels).toContain("Bossa · 葡萄牙语 · 巴西 · 女声");expect(labels).toContain("Shida · 日语 · 男声");
    expect(labels).toContain("Marin");
    const bossa=options[labels.indexOf("Bossa · 葡萄牙语 · 巴西 · 女声")];
    await act(async()=>bossa!.click());expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",action:"voice",instanceId:"one",voice:"bossa"});
    await f.pick("#mibo-live-api",/Qwen/);
    const qwenOptions=await f.list("#mibo-live-voice");
    expect(qwenOptions.map(option=>option.textContent?.split(" · ")[0])).toEqual(liveVoiceCatalog.qwen.map(voice=>voice.name));
    expect(qwenOptions.filter(x=>x.textContent?.includes("男声")).map(x=>x.textContent)).toEqual(["破晓 · 男声","乌龙 · 男声","雪松 · 男声"]);
    expect(qwenOptions.filter(x=>x.textContent?.includes("女声"))).toHaveLength(6);
    expect(labels.join(" ")).not.toContain("未公布");
    expect(new Set(liveVoiceCatalog.openai.map(x=>x.id)).size).toBe(48);
    expect(isMiBoLiveVoice("openai","cool")).toBe(false);expect(isMiBoLiveVoice("qwen","cool")).toBe(false);
    expect(isMiBoLiveVoice("qwen","qingyou")).toBe(true);expect(isMiBoLiveVoice("qwen","Cherry")).toBe(false);
  }finally{await f.cleanup();}
});

it("keeps the same Mandarin-first API list across versions and restores the saved choice",async()=>{
  const f=await setup();try{
    await f.pick("#mibo-live-api",/GPT-Live-1[.]2/);
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",model:"gpt-live-1.2",action:"select",instanceId:"one"});
    const options=await f.list("#mibo-live-voice");
    expect(options).toHaveLength(49);
    const ids=["Bailin","Tanyang","Senda","Lino","Yaz","Orkun","Sandeul","Aabha","Yomna","Nader"];
    for(const name of ids)expect(options.some(o=>o.textContent?.startsWith(name+" · "))).toBe(true);
    expect(options.some(o=>o.textContent?.includes("Viola"))).toBe(false);
    await act(async()=>options.find(x=>x.textContent?.startsWith("Bailin · "))!.click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",action:"voice",instanceId:"one",voice:"bailin"});
    await f.pick("#mibo-live-api",/GPT-Live-1[.]1/);
    expect(f.button("#mibo-live-voice").textContent).toMatch(/Marin/);
    expect((await f.list("#mibo-live-voice")).map(o=>o.textContent)).toEqual(options.map(o=>o.textContent));
  }finally{await f.cleanup();}
});

it("adds a custom voice by name and pasted ID, and keeps it out of the Qwen menu",async()=>{
  const f=await setup();try{
    expect(f.button("#mibo-live-api")).not.toBeNull();
    const summary=document.querySelector<HTMLElement>("summary")!;
    expect(summary.textContent).toBe("自定义音色");
    expect(summary.matches(".settings-summary.list-none")).toBe(true);
    expect(summary.querySelector("svg.lucide-chevron-right")).not.toBeNull();
    expect(summary.querySelector("svg.lucide-chevron-down")).not.toBeNull();
    summary.click();
    await f.fill('input[aria-label="名称"]',"我的测试音色");
    const input=f.input('input[aria-label="名称"]');
    await act(async()=>{
      const paste=new Event("paste",{bubbles:true,cancelable:true});
      Object.defineProperty(paste,"clipboardData",{value:{getData:()=>"voice_fixture_custom"}});
      input.dispatchEvent(paste);
    });
    expect(f.saveSettings).not.toHaveBeenCalled();
    const add=[...document.querySelectorAll<HTMLButtonElement>("details button")].find(b=>b.textContent===uiText("ui.StepComponents.add"))!;
    await act(async()=>add.click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",instanceId:"one",action:"add-custom-voice",id:"voice_fixture_custom",name:"我的测试音色"});
    await f.pick("#mibo-live-voice",/^我的测试音色$/);
    const remove=f.button('button[aria-label="删除 我的测试音色"]');
    await act(async()=>remove.click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",instanceId:"one",action:"remove-custom-voice",id:"voice_fixture_custom"});
    await f.pick("#mibo-live-api",/Qwen/);
    expect(document.querySelector("summary")).toBeNull();
  }finally{await f.cleanup();}
});

it("imports an official voice key as an unsaved draft and drops it on provider change",async()=>{
  const f=await setup();
  expect(document.body.textContent).not.toContain(uiText("mintbot.importFrom"));
  await act(async()=>f.button("button[data-action=clear-key]").click());
  f.saveSettings.mockClear();
  const previous=window.electronAPI;
  Object.assign(window,{electronAPI:{settings:{get:async()=>({apiProviders:{configs:{
    relay:{id:"other",baseUrl:"https://relay.invalid",apiKey:"wrong-key"},
    openai:{id:"openai",name:"OpenAI",apiKey:"test-only"}
  }}})}}});
  try {
    for(const label of ["mintbot.importFrom","mintbot.importConfirm"] as const)
      await act(async()=>[...document.querySelectorAll("button")].find(el=>el.textContent===uiText(label))!.click());
    expect(f.input("#mibo-live-key").value).toBe("test-only");
    expect(f.saveSettings).not.toHaveBeenCalled();
    await f.pick("#mibo-live-api",/Qwen/);
    expect(f.input("#mibo-live-key").value).toBe("");
  } finally {Object.assign(window,{electronAPI:previous});await f.cleanup();}
});
