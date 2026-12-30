// @vitest-environment happy-dom
import {avatarFixture} from "./mibo-avatar-fixture.test-helper";
import { act } from "react";
import {createRoot} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {MintBotProfile} from "@shared/mintbot";
import {MiBoSettingsPageContent, MintBotSettings} from "./MintBotSettings";
import {uiI18n, uiText} from "../../lib/i18n";

const initial:MintBotProfile={name:"Mint",style:"maid",model:{id:"alpha",provider:"fixture"},chatThinking:"low"};
let profile:MintBotProfile, host:HTMLDivElement, root:ReturnType<typeof createRoot>;
const electron=window.electronAPI;
const save=vi.fn();
const render=async()=>act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage/>));
beforeEach(async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  profile={...initial};save.mockReset();
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{...avatarFixture(),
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

it("offers original 2D, SVG presets and a raster upload under the independent avatar",async()=>{
  const avatar=host.querySelector<HTMLElement>(".mintbot-profile-row .mintbot-avatar")!;
  const trigger=avatar.nextElementSibling as HTMLButtonElement;
  expect(trigger.textContent).toBe(uiText("collaboration.changeAvatar"));
  expect(avatar.style.backgroundImage).toContain("/maid-open.svg");
  expect(host.textContent).not.toContain(uiText("mibo.avatar.follow"));
  expect(host.textContent).not.toContain(uiText("mintbot.appearance"));
  await act(async()=>trigger.click());
  const dialog=document.querySelector('[role="dialog"]')!;
  const presets = [...dialog.querySelectorAll<HTMLElement>(".mintbot-appearance-grid .mintbot-avatar:not(.mintbot-line-portrait)")];
  expect(presets).toHaveLength(6);
  expect(presets.every(preset=>preset.style.backgroundImage.includes(`/chat/${preset.dataset.avatar==="catgirl"?"cat":preset.dataset.avatar}.png`))).toBe(true);
  expect(dialog.querySelectorAll(".mintbot-appearance-grid .mintbot-line-portrait")).toHaveLength(6);
  expect(dialog.querySelector('input[type=file]')?.getAttribute("accept")).toBe("image/png,image/jpeg,image/webp");
  const cat=dialog.querySelector(".mintbot-appearance-grid button:has([data-avatar='catgirl'])") as HTMLButtonElement;
  await act(async()=>cat.click());
  expect(avatar.style.backgroundImage).toContain("/chat/cat.png");
  expect(save).not.toHaveBeenCalled();
});

async function openMemory() {
  Object.assign(window.electronAPI.mintBot, {
    readMemory: async () => ({ file: "/synthetic/BOT_MEMORY.md", content: "Synthetic memory", hash: "a".repeat(64) }),
    onMemoryChanged: () => () => {},
  });
  const summary = [...host.querySelectorAll("summary")].find(node => node.textContent === uiText("memory.botDocument"))!;
  const details = summary.parentElement as HTMLDetailsElement;
  await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
  return details;
}

const threshold = () => document.querySelector<HTMLInputElement>("#mintbot-compaction-threshold")!;
const editThreshold = async (value: string) => act(async () => {
  const field = threshold();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

it("saves only an in-range integer on explicit submit, without modifying the MiBo memory draft", async () => {
  await act(async () => { await uiI18n.changeLanguage("zh-CN"); });
  Object.assign(window.electronAPI.mintBot, {
    profile: async () => profile,
    availability: async () => ({ enabled: true, link: { state: "connected", instanceId: "fixture", access: { manage: true } } }),
  });
  await act(async () => root.render(<MiBoSettingsPageContent section="general" chooseStyle={false} />));
  const form = threshold().form!;
  expect(form.textContent).toContain("会话压缩阈值");
  expect(form.textContent).toContain("300,000–500,000 tokens，默认 500,000");
  expect(form.textContent).toContain("建议保留默认值。长会话响应变慢时，可适当调低。模型的可用上下文更小时，以模型上限为准。");
  const dialog = await openMemory();
  expect(dialog.textContent).not.toContain("会话压缩阈值");
  expect(dialog.contains(form)).toBe(false);
  expect(threshold().value).toBe("500000");
  const submit = () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const editor = dialog.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "Unsaved draft");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { dialog.open = false; dialog.dispatchEvent(new Event("toggle")); });
  await act(async () => { dialog.open = true; dialog.dispatchEvent(new Event("toggle")); });
  expect(dialog.querySelector("textarea")?.value).toBe("Unsaved draft");
  for (const invalid of ["", "299999", "500001", "350000.1"]) {
    await editThreshold(invalid);
    expect(submit().disabled).toBe(true);
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  }
  expect(save).not.toHaveBeenCalled();
  for (const tokens of [300000, 431234, 500000]) {
    await editThreshold(String(tokens));
    const p = pending();
    await act(async () => submit().click());
    expect(save).toHaveBeenLastCalledWith(undefined, { contextCompactionThresholdTokens: tokens });
    expect(threshold().disabled).toBe(true);
    await p.resolve({ ...profile, contextCompactionThresholdTokens: tokens });
    expect(threshold().value).toBe(String(tokens));
    expect(submit()).toBeNull();
    expect(editor.value).toBe("Unsaved draft");
  }
  expect(save).toHaveBeenCalledTimes(3);
});

it("rejects unconfirmed saves on an older host and does not overwrite a newer threshold broadcast", async () => {
  profile = { ...profile, contextCompactionThresholdTokens: 400000 };
  await render();
  expect(threshold().value).toBe("400000");
  await editThreshold("350000");
  const submit = () => threshold().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  save.mockResolvedValueOnce(initial);
  await act(async () => submit().click());
  expect(threshold().form!.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.compactionUnconfirmed"));
  const p = pending();
  await act(async () => submit().click());
  profile = { ...profile, contextCompactionThresholdTokens: 370000 };
  await render();
  await p.resolve({ ...profile, contextCompactionThresholdTokens: 350000 });
  expect(threshold().value).toBe("370000");
});

it("keeps the dedicated MiBo document accessible without showing host management controls to a non-manager", async () => {
  await act(async () => root.render(<MintBotSettings profile={profile} reachable canManage={false} />));
  const dialog = await openMemory();
  expect(threshold()).toBeNull();
  expect(dialog.querySelector("textarea")?.value).toBe("Synthetic memory");
});

it("requires independent role authorization rather than host management in both settings views",async()=>{
  const roleSettings=vi.fn();
  const api=window.electronAPI.mintBot;
  Object.assign(api,{profile:async()=>profile,roleSettings});
  const roleButton=()=>[...host.querySelectorAll("summary")]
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

it("puts the MiBo version after all host and connection controls", async () => {
  Object.assign(window.electronAPI.mintBot, {
    availability: async () => ({
      enabled: true,
      hostUpdate: { instanceId: "fixture", current: "0.2.2", actionable: false, detail: "mibo.update.current" },
    }),
    deviceSettings: async () => ({}),
    devices: async () => [],
  });
  await act(async () => root.render(<MiBoSettingsPageContent section="host" chooseStyle={false} />));
  const content = host.querySelector(".em-settings-mibo-content")!;
  expect(content.children.length).toBeGreaterThan(1);
  expect(content.lastElementChild?.querySelector(".mh-card > .mh-row > label")?.textContent).toBe(uiText("mibo.update.heading"));
  expect(content.lastElementChild?.textContent).toContain("0.2.2");
});

it.each(["MIBO_IMAGE_UNSUPPORTED", 'Error invoking remote method mintbot:image-settings: [{"code":"invalid_value","values":["availability","configure"],"path":["method"]}]'])("shows a short upgrade hint for an older image host (%#)",async message=>{
  Object.assign(window.electronAPI.mintBot,{imageSettings:async()=>{throw new Error(message)}});
  await act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage instanceId="old-host"/>));
  await models();
  expect(host.textContent).toContain(uiText("mintbot.imageUpgrade"));
  expect(host.textContent).not.toContain(message);
});

it("does not fall back to desktop settings when the MiBo host lacks image support",async()=>{
  Object.assign(window.electronAPI.mintBot,{imageSettings:async()=>null});
  await act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage instanceId="old-host"/>));
  await models();
  expect(host.textContent).toContain(uiText("mintbot.imageUpgrade"));
});

it("adds an image endpoint and prompt without selecting either, even on an empty host",async()=>{
  const desktop={
    nativeAi:{customImages:[{id:"em-image-sample",protocol:"openai",name:"Example",model:"gpt-image-2",baseUrl:"https://api.openai.com/v1",keySource:"openai",apiKey:""}],
      imagePrompts:[{id:"example",title:"Example",prompt:"test prompt",isDefault:true}]},
    apiProviders:{configs:{openai:{id:"openai",apiKey:"test-only"}}}
  };
  const remote={enabled:true,source:"own",nativeAi:{},apiProviders:{configs:{}},catalog:{image:[],chat:[],relay:[]}};
  const saveImageSettings=vi.fn(async({changes})=>{remote.nativeAi={...remote.nativeAi,...changes};});
  Object.assign(window.electronAPI,{settings:{get:async()=>desktop}});
  Object.assign(window.electronAPI.mintBot,{imageSettings:async()=>remote,saveImageSettings});
  await act(async()=>root.render(<MintBotSettings profile={profile} reachable canManage instanceId="test-host"/>));
  await models();
  for(let i=0;i<2;i++) {
    for(const label of ["mintbot.importFrom","mintbot.importConfirm"] as const)
      await act(async()=>[...host.querySelectorAll("button")].find(el=>el.textContent===uiText(label))!.click());
  }
  expect(saveImageSettings).toHaveBeenCalledTimes(2);
  expect(remote.nativeAi).toEqual({
    customImages:[{id:"em-image-sample",protocol:"openai",name:"Example",model:"gpt-image-2",baseUrl:"https://api.openai.com/v1",apiKey:"test-only"}],
    imagePrompts:[{id:"example",title:"Example",prompt:"test prompt",isDefault:false}],
  });
  expect(desktop.nativeAi.imagePrompts[0]?.isDefault).toBe(true);
  desktop.nativeAi.imagePrompts[0]!.id="different-id";
  await act(async()=>[...host.querySelectorAll("button")].find(el=>el.textContent===uiText("mintbot.importFrom"))!.click());
  expect(host.textContent).toContain(uiText("mintbot.importEmpty"));
  expect(saveImageSettings).toHaveBeenCalledTimes(2);
});
