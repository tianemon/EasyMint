// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import type {PackRequest,PackView,PetPack} from "@shared/mibo-pet-packs";
import {uiText} from "../../lib/i18n";
import {MintBotLayoutControls} from "./MintBotLayoutControls";

const f=vi.hoisted(()=>({play:vi.fn(),dispose:vi.fn()}));
vi.mock("../../pet/preview",()=>({mountPetPreview:()=>Object.assign(f.dispose,{play:f.play})}));

it("previews an import on the active settings path before saving, confirming removal and undo separately",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("IntersectionObserver",undefined);
  const sample:PetPack={version:1,id:"hello",release:1,clips:[{id:"hello_left",steps:[{action:"wave",side:"left"}]}]};
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const request=vi.fn(async(change:PackRequest,instanceId:string):Promise<PackView>=>{
    expect(instanceId).toBe("current");
    if(change.kind==="list")return {revision:"empty",legacy:[],active:[]};
    if(change.kind==="remove")return {revision:crypto.randomUUID(),active:[],previous:[{id:"hello",release:1}],legacy:[]};
    return {revision:crypto.randomUUID(),active:[sample],legacy:[]};
  });
  const desktopCompanion={set:vi.fn(),throwCard:vi.fn(),onChange:()=>()=>{},get:async()=>({enabled:true,style:"maid",size:114,petModel:false})};
  vi.stubGlobal("electronAPI",{platform:"darwin",mintBot:{desktopCompanion,petPacks:request}});
  const click=async(key:string)=>{
    const button=[...host.querySelectorAll("button")].find(button=>button.textContent?.startsWith(uiText(key)));
    expect(button).toBeDefined();
    await act(async()=>button!.click());
  };
  const choose=async(value:unknown)=>{
    const input=host.querySelector("input[type=file]")!;
    Object.defineProperty(input,"files",{value:[new File([JSON.stringify(value)],"hello.json")],configurable:true});
    await act(async()=>input.dispatchEvent(new Event("change",{bubbles:true})));
    await vi.dynamicImportSettled();
  };
  try{
    await act(async()=>root.render(<MintBotLayoutControls managerId="current" />));
    expect(request).not.toHaveBeenCalled();
    await click("mintbot.packs.title");
    expect(request).toHaveBeenCalledExactlyOnceWith({kind:"list"},"current");
    await choose({...sample,script:"x"});
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.packs.invalid"));
    expect(f.play).not.toHaveBeenCalled();
    await choose(sample);
    expect(request).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(f.play).toHaveBeenCalledWith({steps:sample.clips[0]!.steps});
    await click("mintbot.packs.install");
    expect(request).toHaveBeenLastCalledWith({kind:"install",revision:"empty",pack:sample},"current");
    expect(f.dispose).toHaveBeenCalledOnce();
    await click("mintbot.packs.remove");
    expect(request).toHaveBeenCalledTimes(2);
    await click("common.confirm");
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({kind:"remove",id:"hello"}),"current");
    await click("mintbot.packs.undo");
    expect(request).toHaveBeenCalledTimes(3);
    await click("common.confirm");
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({kind:"undo"}),"current");
    expect(host.textContent).toContain("hello_left");
    expect(desktopCompanion.set).not.toHaveBeenCalled();
    expect(desktopCompanion.throwCard).not.toHaveBeenCalled();
    await act(async()=>root.render(<MintBotLayoutControls/>));
    expect(host.querySelector("input[type=file]")).toBeNull();
  }finally{
    await act(async()=>root.unmount());
    host.remove();vi.unstubAllGlobals();
  }
});
