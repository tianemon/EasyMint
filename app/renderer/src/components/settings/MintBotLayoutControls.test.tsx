// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import type {MiBoDesktopCompanionPreferences} from "@shared/mibo-desktop-companion";
import {MintBotLayoutControls} from "./MintBotLayoutControls";
import {uiText} from "../../lib/i18n";

it("keeps click style bound to the avatar and preserves chat interaction and preview opt-ins",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const original=window.electronAPI;
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  let publish!:(value:MiBoDesktopCompanionPreferences)=>void;
  let state:MiBoDesktopCompanionPreferences={enabled:true,alwaysOnTop:false,size:100,style:"teacher",resultBubbles:false};
  const set=vi.fn(async change=>{state={...state,...change};publish(state);return state;});
  const api={set,get:async()=>state,onChange:(fn:typeof publish)=>{publish=fn;return ()=>{};}};
  const button=(key:string)=>[...host.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")===uiText(key)||b.textContent===uiText(key));
  try{
    Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{desktopCompanion:api,petPacks:vi.fn()}}});
    await act(async()=>{root.render(<MintBotLayoutControls managerId="host-test"/>);});
    expect(button("mintbot.companion.desktop")).toBeDefined();
    expect([...host.querySelectorAll("h3")].some(h=>h.textContent===uiText("mintbot.pet.title"))).toBe(false);
    const interaction=button("mintbot.pet.model")!.closest("section");
    expect(interaction?.contains(button("mintbot.packs.title")!)).toBe(true);
    expect(interaction?.lastElementChild?.contains(button("mintbot.packs.title")!)).toBe(true);
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    expect(host.textContent).not.toContain("点击反应");
    const help=[...host.querySelectorAll("p")].find(p=>p.textContent===uiText("mintbot.pet.cost"))!;
    expect(help.parentElement?.classList.contains("bg-surface-alt")).toBe(true);
    expect(help.parentElement?.contains(button("mintbot.pet.model")!)).toBe(false);
    expect(help.closest("section")).toBe(interaction);
    expect(interaction?.parentElement?.lastElementChild).toBe(interaction);
    expect(host.querySelector("input[type=range]")?.compareDocumentPosition(button("mintbot.pet.model")!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(button("mintbot.pet.model")!.getAttribute("aria-checked")).toBe("false");
    // Right-clicking the desktop character broadcasts the same persisted preference.
    await act(async()=>publish(state={...state,petModel:true}));
    expect(button("mintbot.pet.model")!.getAttribute("aria-checked")).toBe("true");
    expect(button("mintbot.companion.preview")).toBeDefined();
    await act(async()=>publish(state={...state,petModel:false}));
    expect(button("mintbot.pet.model")!.getAttribute("aria-checked")).toBe("false");
    expect(button("mintbot.companion.preview")).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
    await act(async()=>button("mintbot.pet.model")!.click());
    await act(async()=>button("mintbot.companion.preview")!.click());
    expect(state).toMatchObject({previewResults:false,style:"teacher",petModel:true});
    await act(async()=>{root.render(<MintBotLayoutControls/>);});
    await act(async()=>button("mintbot.companion.desktop")!.click());
    expect(set).toHaveBeenLastCalledWith({enabled:false});
    expect(button("mintbot.pet.model")?.getAttribute("aria-checked")).toBe("true");
    await act(async()=>button("mintbot.companion.desktop")!.click());
    expect(set).toHaveBeenLastCalledWith({enabled:true});
    expect(button("mintbot.pet.model")?.getAttribute("aria-checked")).toBe("true");
    await act(async()=>{root.render(<MintBotLayoutControls/>);});
    expect(button("mintbot.companion.preview")!.getAttribute("aria-checked")).toBe("false");
  }finally{
    await act(async()=>root.unmount());host.remove();
    Object.assign(window,{electronAPI:original});vi.unstubAllGlobals();
  }
});


it("paints range progress on input without saving and restores the latest confirmed value after rejection",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const original=window.electronAPI;
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  let publish!:(value:MiBoDesktopCompanionPreferences)=>void;
  let reject!:()=>void;
  const initial:MiBoDesktopCompanionPreferences={enabled:true,alwaysOnTop:false,size:100,style:"teacher"};
  const set=vi.fn(()=>new Promise<void>((_,fail)=>{reject=()=>fail(new Error("denied"));}));
  const progress=(slider:HTMLInputElement)=>slider.style.getPropertyValue("--mibo-size-progress");
  try{
    Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{desktopCompanion:{
      get:async()=>initial,set,onChange:(fn:typeof publish)=>{publish=fn;return ()=>{};},
    }}}});
    await act(async()=>root.render(<MintBotLayoutControls/>));
    const slider=host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(progress(slider)).toBe("37.5%");
    await act(async()=>{slider.value="112";slider.dispatchEvent(new Event("input",{bubbles:true}));});
    expect(progress(slider)).toBe("50%");
    expect(set).not.toHaveBeenCalled();
    await act(async()=>slider.dispatchEvent(new Event("change",{bubbles:true})));
    expect(set).toHaveBeenCalledExactlyOnceWith({size:112});
    await act(async()=>reject());
    expect(slider.value).toBe("100");
    expect(progress(slider)).toBe("37.5%");
    await act(async()=>{slider.value="112";slider.dispatchEvent(new Event("change",{bubbles:true}));});
    await act(async()=>publish({...initial,size:124}));
    expect(progress(slider)).toBe("62.5%");
    await act(async()=>reject());
    expect(slider.value).toBe("124");
    expect(progress(slider)).toBe("62.5%");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.layoutSaveFailed"));
  }finally{
    await act(async()=>root.unmount());host.remove();
    Object.assign(window,{electronAPI:original});vi.unstubAllGlobals();
  }
});
