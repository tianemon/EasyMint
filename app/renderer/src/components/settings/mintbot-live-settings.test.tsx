// @vitest-environment happy-dom
import { act,createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import type { MiBoLiveSettings, MiBoLiveSettingsChange } from "@shared/mibo-voice";
import { isMiBoLiveVoice, liveVoiceCatalog } from "@shared/mibo-live-voice-catalog";
import { MintBotLiveSettings } from "./MintBotLiveSettings";
import { applyUiLanguage } from "../../lib/i18n";

async function setup(){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const container=document.body.appendChild(document.createElement("div")),root=createRoot(container);
  const profiles={openai:{configured:true,voice:"cool"},qwen:{configured:false,voice:"yunshu",workspaceId:""}};
  function state(provider:"openai"|"qwen"):MiBoLiveSettings{return {provider,scope:"local",instanceId:"one",profiles,...profiles[provider]};}
  const saveSettings=vi.fn(async(change:MiBoLiveSettingsChange)=>{
    const profile=profiles[change.provider];
    switch(change.action){
      case "clear":profile.configured=false;break;
      case "save":profile.configured=true;if(change.provider==="qwen")profiles.qwen.workspaceId=change.workspaceId??"";break;
      case "voice":profile.voice=change.voice;break;
    }
    return state(change.provider);
  });
  await act(async()=>root.render(createElement(MintBotLiveSettings,{api:{settings:async()=>state("openai"),saveSettings}})));
  const button=(sel:string)=>container.querySelector<HTMLButtonElement>(sel)!;
  const input=(sel:string)=>container.querySelector<HTMLInputElement>(sel)!;
  async function list(id:string){
    await act(async()=>button(id).click());
    return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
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

it("switches models without transferring a secret draft, scopes save/remove independently, and restores that provider's voice",async()=>{
  const f=await setup();try{
    const key=()=>f.input("#mibo-live-key"), submit=()=>f.button("button[type=submit]");
    expect([key().type,key().value,key().placeholder]).toEqual(["password","","••••••••"]);
    await f.fill("#mibo-live-key","unsaved-openai-test-value");
    await f.pick("#mibo-live-api",/qwen-audio-4.0/);
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"select",instanceId:"one"});
    expect(key().value).toBe("");expect(key().placeholder).toBe("");
    await f.fill("#mibo-live-key","test-qwen-key");expect(submit().disabled).toBe(true);
    await f.fill("#mibo-live-workspace","ws-test");expect(submit().disabled).toBe(false);
    await act(async()=>submit().click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"save",instanceId:"one",apiKey:"test-qwen-key",workspaceId:"ws-test"});
    expect([key().value,key().placeholder]).toEqual(["","••••••••"]);
    await f.pick("#mibo-live-voice",/青柚/);
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"qwen",action:"voice",instanceId:"one",voice:"qingyou"});
    await f.pick("#mibo-live-api",/OpenAI/);
    expect(f.button("#mibo-live-voice").textContent).toMatch(/Cool|清冷/);
    expect(f.input("#mibo-live-workspace")).toBeNull();
    await act(async()=>f.button("button.settings-action[type=button]").click());
    expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",action:"clear",instanceId:"one"});
    await f.pick("#mibo-live-api",/Qwen/);
    expect(f.button("#mibo-live-voice").textContent).toMatch(/青柚/);
    expect(f.input("#mibo-live-workspace").value).toBe("ws-test");expect(key().placeholder).toBe("••••••••");
  }finally{await f.cleanup();}
});

it("shows all documented wire IDs, labelled regional influence and strictly unknown metadata, with two separate custom choices",async()=>{
  await applyUiLanguage({locale:"zh-CN",preference:"zh-CN"});
  const f=await setup();try{
    const options=await f.list("#mibo-live-voice"),labels=options.map(x=>x.textContent);
    expect(options).toHaveLength(41);expect(labels.filter(x=>x?.includes("MiBo 自定义"))).toHaveLength(2);
    expect(labels).toContain("Bossa · 葡萄牙语 · 巴西 · 女声");expect(labels).toContain("Shida · 日语 · 地区官方未公布 · 男声");
    expect(labels).toContain("Marin · 地区、性别官方未公布");
    const bossa=options[labels.indexOf("Bossa · 葡萄牙语 · 巴西 · 女声")];
    await act(async()=>bossa!.click());expect(f.saveSettings).toHaveBeenLastCalledWith({provider:"openai",action:"voice",instanceId:"one",voice:"bossa"});
    await f.pick("#mibo-live-api",/Qwen/);
    const qwenOptions=await f.list("#mibo-live-voice");
    expect(qwenOptions.map(option=>option.textContent?.split(" · ")[0])).toEqual(liveVoiceCatalog.qwen.map(voice=>voice.name));
    expect(qwenOptions.every(x=>x.textContent?.includes("官方未公布"))).toBe(true);
    expect(new Set(liveVoiceCatalog.openai.map(x=>x.id)).size).toBe(38);
    expect(isMiBoLiveVoice("openai","cool")).toBe(true);expect(isMiBoLiveVoice("qwen","cool")).toBe(false);
    expect(isMiBoLiveVoice("qwen","qingyou")).toBe(true);expect(isMiBoLiveVoice("qwen","Cherry")).toBe(false);
  }finally{await f.cleanup();}
});
