// @vitest-environment happy-dom
import { act } from "react";
import {createRoot} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {MintBotProfile} from "@shared/mintbot";
import {MintBotSettings} from "./MintBotSettings";
import {uiText} from "../../lib/i18n";

const initial:MintBotProfile={name:"Mint",style:"maid",model:{id:"alpha",provider:"fixture"},chatThinking:"low"};
let profile:MintBotProfile, host:HTMLDivElement, root:ReturnType<typeof createRoot>;
const electron=window.electronAPI;
const save=vi.fn();
const render=async()=>act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage/>));
beforeEach(async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  profile={...initial};save.mockReset();
  Object.assign(window,{electronAPI:{mintBot:{
    availability:async()=>({enabled:true}),onChange:()=>()=>{},saveProfile:save,
    providers:async()=>({current:"fixture",configs:{}}),
    models:async()=>["alpha","beta","gamma"].map(id=>({id,label:id,provider:"fixture"})),
    hostWebSettings:()=>new Promise(()=>{}),
  }}});
  await render();
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:electron});vi.unstubAllGlobals();});
async function models(){
  const b=[...host.querySelectorAll<HTMLButtonElement>("nav button")].find(btn=>btn.textContent===uiText("mintbot.settingsSection.models"))!;
  await act(async()=>b.click());
}
const select=(field:string)=>host.querySelector<HTMLButtonElement>("#mintbot-settings-"+field)!;
async function choose(field:string,label:string){
  await act(async()=>select(field).click());
  const item=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] button')].find(btn=>btn.textContent===label)!;
  expect(item).toBeDefined();await act(async()=>item.click());
}
const result=(field:string)=>host.querySelector("#mintbot-pref-status-"+field)!;
function pending(){
  let done!:(value:MintBotProfile)=>void,fail!:(reason:Error)=>void;
  save.mockImplementationOnce(()=>new Promise<MintBotProfile>((resolve,reject)=>{done=resolve;fail=reject;}));
  return {resolve:async(value:MintBotProfile)=>act(async()=>done(value)),reject:async(reason:string)=>act(async()=>fail(new Error(reason)))};
}
it("marks only the changing field, displays its own receipt, and keeps the last confirmed value after an error",async()=>{
  await models();expect(result("model").textContent).toBe(uiText("settings.workspace.autosave"));
  let p=pending();await choose("model","beta");expect(save).toHaveBeenCalledWith(undefined,{model:{id:"beta",provider:"fixture"}});
  expect(result("model").textContent).toBe(uiText("pi.saving")); expect(result("chatThinking").textContent).toBe(uiText("settings.workspace.autosave"));
  await p.resolve({...profile,model:{id:"beta",provider:"fixture"}});
  expect(result("model").textContent).toBe(uiText("ui.EditorPanel.saved"));expect(select("model").textContent).toBe("beta");
  p=pending();await choose("thinking",uiText("thinking.high"));
  expect(result("chatThinking").textContent).toBe(uiText("pi.saving"));
  await p.reject("Host unavailable");expect(result("chatThinking").getAttribute("role")).toBe("alert");expect(result("chatThinking").textContent).toBe("Host unavailable");
  expect(select("thinking").textContent).toBe(uiText("thinking.low"));expect(select("model").textContent).toBe("beta");
  p=pending();await choose("thinking",uiText("thinking.high"));await p.resolve({...profile,chatThinking:"high"});
  expect(result("chatThinking").textContent).toBe(uiText("ui.EditorPanel.saved"));expect(select("thinking").textContent).toBe(uiText("thinking.high"));
});
it("does not overwrite a newer profile broadcast with an older selection receipt",async()=>{
  await models();const p=pending();await choose("model","beta");
  profile={...profile,model:{id:"gamma",provider:"fixture"}};await render();
  await p.resolve({...profile,model:{id:"beta",provider:"fixture"}});
  expect(select("model").textContent).toBe("gamma");expect(result("model").textContent).toBe(uiText("settings.workspace.autosave"));
});
it("saves the name only on submit; a failed save leaves the draft editable and retryable",async()=>{
  const name=host.querySelector<HTMLInputElement>("#mintbot-settings-name")!,form=name.closest("form")!,btn=form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const edit=async(value:string)=>act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(name,value);name.dispatchEvent(new Event("input",{bubbles:true}));});
  await edit("New name");expect(save).not.toHaveBeenCalled();expect(host.querySelector("#mintbot-name-status")?.textContent).toBe(uiText("ui.DevicePanel.unsavedChanges"));
  let p=pending();await act(async()=>form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
  expect(save).toHaveBeenCalledWith("New name");expect(btn.disabled).toBe(true);await p.reject("Not permitted");
  expect(host.querySelector('#mintbot-name-status[role="alert"]')?.textContent).toBe("Not permitted");expect(name.value).toBe("New name");expect(btn.disabled).toBe(false);
  p=pending();await act(async()=>btn.click());await p.resolve({...profile,name:"New name"});
  expect(name.value).toBe("New name");expect(btn.disabled).toBe(true);expect(host.querySelector("#mintbot-name-status")).toBeNull();
});

it("requires independent role authorization rather than host management in both settings views",async()=>{
  const {MiBoSettingsPageContent}=await import("./MintBotSettings");
  const roleSettings=vi.fn();
  const api=window.electronAPI.mintBot;
  Object.assign(api,{profile:async()=>profile,roleSettings});
  const roleButton=()=>[...host.querySelectorAll<HTMLButtonElement>("button")]
    .find(button=>button.textContent===uiText("mintbot.personalityAndRules"));
  await act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage={false} canEditRole/>));
  expect(roleButton()).toBeDefined();
  expect(host.querySelector<HTMLInputElement>("#mintbot-settings-name")?.readOnly).toBe(true);
  await act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage canEditRole={false}/>));
  expect(roleButton()).toBeUndefined();
  Object.assign(api,{availability:async()=>({enabled:true,link:{state:"connected",instanceId:"fixture",access:{manage:false,editRole:true}}})});
  await act(async()=>root.render(<MiBoSettingsPageContent section="general" chooseStyle={false}/>));
  expect(roleButton()).toBeDefined();
  expect(host.querySelector<HTMLInputElement>("#mintbot-settings-name")?.readOnly).toBe(true);
  expect(roleSettings).not.toHaveBeenCalled();
});
