import { getPromptDefaults } from "../../../../main/services/system-prompt-manager";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
const DEFAULT_MAIN_CHAT = getPromptDefaults().main;
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationConfig } from "@shared/collaboration";
import type { MintBotAvailability } from "@shared/mintbot";

import { uiI18n } from "../../lib/i18n";
import { MainChatSettings, CollaborationSettings } from "./ConversationSettings";
import { MintBotRoleButton } from "./MintBotRoleButton";
import { AgentTab } from "./AgentTab";
import { CollaborationModePicker } from "../CollaborationModePicker";
import { useConversationStore } from "../../stores/conversation-store";
import { SettingsDialog } from "../SettingsDialog";
import { openMiBoSettings } from "../../lib/settings-navigation";
import { MintBotControls } from "./MintBotControls";
import { useCollaborationModes } from "../../hooks/useCollaborationModes";

let host: HTMLDivElement, root: Root;
let config: ConversationConfig;
const saveMain = vi.fn(), saveMode = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  config = { main: { ...DEFAULT_MAIN_CHAT, rules: "Existing rules" }, modes: [
    { id: "ui-design", name: "UI 设计", scenario: "设计新界面时", customizedFields: ["scenario"], prompt: "UI rules", defaultEnabled: false, builtin: true },
    { id: "domain-guidance", name: "领域引导", scenario: "进入陌生领域时", customizedFields: ["scenario"], prompt: "Guidance rules", defaultEnabled: false, builtin: true },
  ] };
  saveMain.mockReset().mockImplementation(async main => { config = { ...config, main }; return config; });
  saveMode.mockReset().mockResolvedValue(config);
  Object.assign(window, { electronAPI: {
    conversation: { get: async () => config, onChanged: () => () => {}, saveMain, saveMode },
  } });
  useConversationStore.getState().setConfig(config);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); await uiI18n.changeLanguage("zh-CN"); vi.unstubAllGlobals(); });
const clickText = async (label: string) => act(async () => {
  const button = [...host.querySelectorAll("button")].find(button => button.textContent === label);
  expect(button).toBeDefined(); button!.click();
});
const input = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});

it("saves nickname, user address, personality and rules as separate main-chat fields", async () => {
  await act(async () => root.render(createElement(MainChatSettings, { onSaved: () => {} })));
  expect(host.querySelectorAll('input:not([type="file"])')).toHaveLength(2);
  expect(host.querySelectorAll("textarea")).toHaveLength(2);
  await input(host.querySelectorAll<HTMLInputElement>('input:not([type="file"])')[0]!, "Mori");
  await input(host.querySelectorAll<HTMLInputElement>('input:not([type="file"])')[1]!, "Amon");
  await input(host.querySelectorAll("textarea")[0]!, "Concise style");
  await input(host.querySelectorAll("textarea")[1]!, "Updated rules");
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveMain).toHaveBeenCalledWith({ nickname: "Mori", userAddress: "Amon", avatar: "", personality: "Concise style", rules: "Updated rules" }, undefined);
  expect(host.textContent).not.toContain("适用范围");
});

it.each([false, true])("refreshes an untouched editor but preserves a dirty draft when the latest revision arrives (dirty=%s)", async dirty => {
  config.main = { ...config.main, nickname: "Cached" }; config.mainRevision = "old-revision";
  useConversationStore.getState().setConfig(config);
  let resolve!: (value: ConversationConfig) => void;
  window.electronAPI.conversation.get = () => new Promise(done => { resolve = done; });
  await act(async () => root.render(createElement(MainChatSettings, { onSaved: () => {} })));
  if (dirty) await input(host.querySelector('input:not([type="file"])')!, "Draft");
  const fresh = { ...config, main: { ...config.main, nickname: "Fresh" }, mainRevision: "fresh-revision" };
  await act(async () => resolve(fresh));
  expect((host.querySelector('input:not([type="file"])') as HTMLInputElement).value).toBe(dirty ? "Draft" : "Fresh");
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveMain.mock.lastCall?.[1]).toBe(dirty ? "old-revision" : "fresh-revision");
});

it("keeps development chat editable in EasyMint without duplicating MiBo settings",async()=>{
  Object.assign(window.electronAPI,{mintBot:{
    availability:async()=>({enabled:true,generation:"initial",revision:0}),
    onChange:()=>()=>{},
  }});
  await act(async()=>root.render(createElement(AgentTab)));
  expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe("聊天对话");
  expect([...host.querySelectorAll("section h3")].map(heading=>heading.textContent)).toEqual(["开发对话"]);
  const form=host.querySelector('form[aria-label="开发对话"]')!;
  expect(form).not.toBeNull();expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(form.closest("section")?.querySelector("h3")?.textContent).toBe("开发对话");
  expect(host.querySelector('[role="switch"][aria-label="MiBo"]')).toBeNull();
  expect(form.querySelector('input[type="file"]')).not.toBeNull();
  await input(form.querySelector('input:not([type="file"])')!,"Mori");
  await act(async()=>form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
  expect(saveMain.mock.lastCall?.[0].nickname).toBe("Mori");
  expect(form.querySelector<HTMLInputElement>('input:not([type="file"])')!.value).toBe("Mori");
  expect(host.textContent).not.toMatch(/新建角色|Builder|Evaluator/);
  expect(host.textContent).toContain("协作模式");
});

it("edits and restores the global assistant role independently of the development conversation", async () => {
  const initial = { personality: "", rules: "", revision: "first" };
  let bot = initial;
  const save = vi.fn(async (value: {personality: string; rules: string} | null) =>
    (bot = value ? { ...value, revision: "second" } : initial));
  Object.assign(window.electronAPI, { mintBot: {
    availability: async () => ({ enabled: true, generation: "initial", revision: 0 }),
    onChange: () => () => {}, roleSettings: async () => bot, saveRoleSettings: save,
  } });
  await act(async () => root.render(createElement(MintBotRoleButton, {})));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  await clickText("人格与规则");
  const [personality, rules] = [...dialog().querySelectorAll("textarea")];
  expect(personality!.value).toBe("");
  expect(personality!.placeholder).toContain("可选");
  expect(rules!.placeholder).toContain("可选");
  await input(personality!, "直说重点");
  await input(rules!, "保留依据\n说明日期");
  const submit = () => act(async () => dialog().querySelector("form")!.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true })));
  save.mockRejectedValueOnce(new Error("配置已更新"));
  await submit();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("配置已更新");
  expect(rules!.value).toBe("保留依据\n说明日期");
  await submit();
  expect(save).toHaveBeenLastCalledWith({ personality: "直说重点", rules: "保留依据\n说明日期" }, "first");
  expect(dialog()).toBeNull();
  await clickText("人格与规则");
  expect(dialog().querySelector("textarea")?.value).toBe("直说重点");
  await act(async () => [...dialog().querySelectorAll("button")].find(button => button.textContent === "恢复默认")!.click());
  expect(save).toHaveBeenLastCalledWith(null, "second");
  expect(dialog().querySelector("textarea")?.value).toBe("");
  expect(saveMain).not.toHaveBeenCalled();
  expect(config.main.rules).toBe("Existing rules");
});

it("creates a custom mode without configuring an icon and supports stacked selections", async () => {
  await act(async () => root.render(createElement(CollaborationSettings)));
  await clickText("新增模式");
  const editor = document.querySelector('[role="dialog"]')!;
  const fields = editor.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])');
  expect([...fields].every(field => field.placeholder.trim())).toBe(true);
  expect(editor.querySelector("textarea")!.placeholder).not.toBe("");
  await input(fields[0]!, "Writing"); await input(fields[1]!, "When writing reports");
  await input(editor.querySelector("textarea")!, "Write short paragraphs");
  expect(editor.querySelector('input[type="checkbox"]')).toBeNull();
  const defaultEnabled = editor.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  expect(defaultEnabled.getAttribute("aria-checked")).toBe("false");
  await act(async () => defaultEnabled.click());
  expect(defaultEnabled.getAttribute("aria-checked")).toBe("true");
  await act(async () => editor.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveMode).toHaveBeenCalledWith({ id: undefined, customizedFields: ["name", "scenario"], name: "Writing", scenario: "When writing reports", prompt: "Write short paragraphs", defaultEnabled: true, builtin: false });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const change = vi.fn();
  await act(async () => root.render(createElement(CollaborationModePicker, { modes: config.modes, selected: ["ui-design"], onChange: change })));
  await act(async () => host.querySelector("button")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect([...dialog.querySelectorAll("svg")].every(svg => svg.closest('[role="checkbox"]'))).toBe(true);
  expect(dialog.textContent).toContain("进入陌生领域时");
  expect(host.querySelector("button")!.textContent).not.toContain("协作模式");
  expect(dialog.classList.contains("w-max")).toBe(true);
  await act(async () => dialog.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[1]!.click());
  expect(change).toHaveBeenCalledWith(["ui-design", "domain-guidance"]);
  expect(change).toHaveBeenCalledOnce();
});

it("blocks empty and whitespace-only modes before calling the API, including direct form submission", async () => {
  await act(async () => root.render(createElement(CollaborationSettings)));
  await clickText("新增模式");
  const dialog = document.querySelector('[role="dialog"]')!;
  const form = dialog.querySelector("form")!;
  const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const name = dialog.querySelector<HTMLInputElement>("input")!;
  const prompt = dialog.querySelector("textarea")!;
  expect(form.noValidate).toBe(true);
  expect(submit.disabled).toBe(true);
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveMode).not.toHaveBeenCalled();
  await input(name, "Writing"); await input(prompt, "   ");
  expect(submit.disabled).toBe(true);
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(saveMode).not.toHaveBeenCalled();
  await input(prompt, "Write short paragraphs");
  expect(submit.disabled).toBe(false);
});

it("localizes untouched built-in mode labels while keeping user wording", async () => {
  config.modes[0] = { ...config.modes[0]!, name: getPromptDefaults().modes[0]!.name, scenario: getPromptDefaults().modes[0]!.scenario, customizedFields: [] };
  config.modes[1] = { ...config.modes[1]!, name: "我的引导", scenario: "我的场景", customizedFields: ["name", "scenario"] };
  await uiI18n.changeLanguage("en");
  await act(async () => root.render(createElement(CollaborationModePicker, { modes: config.modes, selected: [], onChange: () => {} })));
  await act(async () => host.querySelector("button")!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("UI design");
  expect(dialog.textContent).toContain("When designing an interface");
  expect(dialog.textContent).toContain("我的引导");
  expect(dialog.textContent).toContain("我的场景");
});

it("locks main profile fields during a request and retains an editable draft after failure", async () => {
  let fail!: (error: Error) => void;
  saveMain.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  const close = vi.fn();
  await act(async () => root.render(createElement(MainChatSettings, { onSaved: close })));
  await input(host.querySelectorAll("textarea")[1]!, "Draft retained after failure");
  const form = host.querySelector("form")!;
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(saveMain).toHaveBeenCalledOnce();
  expect([...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].every(field => field.disabled)).toBe(true);
  await act(async () => fail(new Error("synthetic write failure")));
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelectorAll("textarea")[1]!.value).toBe("Draft retained after failure");
  expect([...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].every(field => !field.disabled)).toBe(true);
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(close).toHaveBeenCalledOnce();
});

it("locks mode edits during save and preserves them for retry after failure", async () => {
  let fail!: (error: Error) => void;
  saveMode.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  await act(async () => root.render(createElement(CollaborationSettings)));
  await clickText("新增模式");
  const dialog = document.querySelector('[role="dialog"]')!, form = dialog.querySelector("form")!;
  await input(dialog.querySelector("input")!, "Test mode"); await input(dialog.querySelector("textarea")!, "Mode draft");
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(saveMode).toHaveBeenCalledOnce();
  expect([...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].every(field => field.disabled)).toBe(true);
  expect(dialog.querySelector<HTMLButtonElement>('[role="checkbox"]')!.disabled).toBe(true);
  await act(async () => fail(new Error("synthetic mode failure")));
  expect(dialog.querySelector("textarea")!.value).toBe("Mode draft");
  expect([...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].every(field => !field.disabled)).toBe(true);
  await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("focuses and navigates mode options, then returns focus on Escape", async () => {
  await act(async () => root.render(createElement(CollaborationModePicker, { modes: config.modes, selected: ["ui-design"], onChange: vi.fn() })));
  const trigger = host.querySelector("button")!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
  const options = document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
  expect(document.activeElement).toBe(options[0]);
  await act(async () => options[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(options[1]);
  await act(async () => options[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(options[0]);
  await act(async () => options[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(trigger);
});

it.each([false, true])("restores picker focus after the real mode hook finishes writing (closed during save=%s)", async closeDuringSave => {
  let finish!: () => void;
  window.electronAPI.conversation.getModes = async () => ["ui-design"];
  window.electronAPI.sessionCache = { write: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })) } as unknown as ElectronAPI["sessionCache"];
  function Harness() {
    const state = useCollaborationModes("__new_fixture-session");
    return createElement(CollaborationModePicker, { modes: config.modes, selected: state.ids, disabled: !state.ready, onChange: ids => { void state.change(ids); } });
  }
  await act(async () => root.render(createElement(Harness)));
  const trigger = host.querySelector<HTMLButtonElement>("button")!;
  await act(async () => trigger.click());
  await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')[1]!.click());
  expect(trigger.disabled).toBe(true);
  if (closeDuringSave) {
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
  await act(async () => finish());
  expect(trigger.disabled).toBe(false);
  if (closeDuringSave) expect(document.activeElement).toBe(trigger);
  else {
    expect(document.activeElement).toBe(document.querySelectorAll('[role="checkbox"]')[1]);
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
  }
});

it("keeps an existing conversation's modes read-only while displaying its saved selection",async()=>{
 const write=vi.fn();window.electronAPI.sessionCache={write} as unknown as ElectronAPI['sessionCache'];
 window.electronAPI.conversation.getModes=async()=>['ui-design'];
 let current!:ReturnType<typeof useCollaborationModes>;
 function Harness(){current=useCollaborationModes('created-session');return createElement(CollaborationModePicker,{modes:config.modes,selected:current.ids,disabled:!current.ready||!current.editable,onChange:ids=>{void current.change(ids);}});}
 await act(async()=>root.render(createElement(Harness)));
 expect(host.querySelector('button')!.disabled).toBe(true);expect(host.querySelector('button')!.textContent).toBe('UI 设计');
 await act(async()=>current.change(['domain-guidance']));expect(write).not.toHaveBeenCalled();expect(current.ids).toEqual(['ui-design']);
});
it("freezes a draft selection while creation is pending, unlocks on failure, and stays fixed after identity binding",async()=>{
 const write=vi.fn(async()=>{});window.electronAPI.sessionCache={write} as unknown as ElectronAPI['sessionCache'];
 window.electronAPI.conversation.getModes=async()=>['ui-design'];
 let current!:ReturnType<typeof useCollaborationModes>;
 function Harness({id}:{id:string}){current=useCollaborationModes(id);return createElement(CollaborationModePicker,{modes:config.modes,selected:current.ids,disabled:!current.ready||!current.editable,onChange:ids=>{void current.change(ids);}});}
 await act(async()=>root.render(createElement(Harness,{id:'__new_draft'})));
 expect(current.editable).toBe(true);
 await act(async()=>{expect(await current.getIds()).toEqual(['ui-design']);});
 expect(current.editable).toBe(false);await act(async()=>current.change([]));expect(write).not.toHaveBeenCalled();
 await act(async()=>current.cancelCreation());expect(current.editable).toBe(true);
 await act(async()=>current.change(['domain-guidance']));expect(write).toHaveBeenCalledOnce();
 await act(async()=>root.render(createElement(Harness,{id:'created-real'})));
 expect(current.editable).toBe(false);await act(async()=>current.cancelCreation());expect(current.editable).toBe(false);
});

it("keeps the inline profile mounted while saving and releases settings navigation after failure",async()=>{
 let fail!:(error:Error)=>void;saveMain.mockImplementationOnce(()=>new Promise((_done,reject)=>{fail=reject;}));
 const close=vi.fn();await act(async()=>root.render(createElement(SettingsDialog,{open:true,initialTab:'agent',onClose:close})));
 const form=host.querySelector('form[aria-label="开发对话"]')!;await input(form.querySelectorAll('textarea')[1]!,'Inline draft protected');
 await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect([...host.querySelectorAll<HTMLButtonElement>('.em-settings-sidebar button')].every(button=>button.disabled)).toBe(true);
 expect([...host.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='协作模式')!.disabled).toBe(true);
 await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
 expect(close).not.toHaveBeenCalled();expect(form.isConnected).toBe(true);
 await act(async()=>fail(new Error('synthetic inline save failure')));
 expect(form.querySelectorAll('textarea')[1]!.value).toBe('Inline draft protected');
 expect(host.querySelector<HTMLButtonElement>('.em-settings-back')!.disabled).toBe(false);
 await act(async()=>host.querySelector<HTMLButtonElement>('.em-settings-back')!.click());expect(close).toHaveBeenCalledOnce();
});

it("binds the destructive MintBot confirmation to the chat displayed when it opened", async () => {
  const original: MintBotAvailability = {enabled:true,generation:"initial",revision:1};
  let state = original, refresh = () => {};
  const configure = vi.fn(async (change: MintBotAvailability & {clear:boolean}) => {
    if (change.generation !== state.generation || change.revision !== state.revision) throw new Error("状态已变化");
  });
  Object.assign(window.electronAPI,{mintBot:{availability:async () => state, configure,
    onChange:(listener:()=>void) => {refresh=listener;return () => {};}}});
  await act(async () => root.render(createElement(MintBotControls)));
  await act(async () => host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="MiBo"]')!.click());
  const dialog=document.querySelector<HTMLElement>('.mintbot-confirm[role="dialog"]')!;
  expect(dialog.closest(".z-modal")).toBeTruthy();
  state = {enabled:true,generation:"new-conversation",revision:3};
  await act(async () => refresh());
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-tone="danger"]')!.click());
  expect(configure).toHaveBeenCalledExactlyOnceWith({...original,enabled:false,clear:true});
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("状态已变化");
});
it("does not confuse temporary send blocking with a created conversation",async()=>{
 const get=vi.fn(async()=>['ui-design']);window.electronAPI.conversation.getModes=get;
 let current!:ReturnType<typeof useCollaborationModes>;
 function Harness({blocked}:{blocked:boolean}){current=useCollaborationModes('__new_waiting',undefined,{blocked});return createElement('span',null,String(current.editable));}
 await act(async()=>root.render(createElement(Harness,{blocked:true})));
 expect(get).toHaveBeenCalledExactlyOnceWith('__new_waiting',undefined,false);expect(current.editable).toBe(false);
 await act(async()=>root.render(createElement(Harness,{blocked:false})));
 expect(current.editable).toBe(true);expect(get).toHaveBeenCalledOnce();
});

it("opens MiBo settings in this workspace, remembers independent categories, and returns focus without clearing the source draft", async () => {
  const React=await import("react");
  const availability=vi.fn(async()=>({enabled:false,generation:"1",revision:0}));
  Object.assign(window.electronAPI,{mintBot:{availability,onChange:()=>()=>{}}});
  function Harness(){
    const [open,setOpen]=React.useState(false);
    return createElement(React.Fragment,null,
      createElement("input",{id:"source-draft",hidden:open,defaultValue:"unsent draft"}),
      createElement(SettingsDialog,{open,initialTab:"agent",onClose:()=>setOpen(false),onRequestOpen:()=>setOpen(true)}));
  }
  await act(async()=>root.render(createElement(Harness)));
  const source=host.querySelector<HTMLInputElement>("#source-draft")!;
  source.focus();
  await act(async()=>openMiBoSettings("voice"));
  const title=()=>host.querySelector("h1")?.textContent;
  expect(title()).toBe("本机语音");expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".em-settings-back"));
  expect(availability).not.toHaveBeenCalled();
  expect(host.querySelector(".em-settings-title > span")).toBeNull();
  await clickText("EasyMint");
  expect(host.querySelector(".em-settings-title > span")).toBeNull();
  expect(host.querySelector('nav [aria-current="page"]')?.textContent).toBe(title());
  expect(host.querySelector('form[aria-label="开发对话"]')).not.toBeNull();
  await clickText("MiBo");
  expect(title()).toBe("本机语音"); expect(host.querySelectorAll("nav button")).toHaveLength(6);
  await clickText("界面");
  expect(title()).toBe("界面");
  expect(host.querySelector('[role="switch"][aria-label="输入框光效"]')).not.toBeNull();
  expect(availability).not.toHaveBeenCalled();
  await clickText("返回主界面");
  expect(host.querySelector("[data-settings-workspace]")).toBeNull();
  expect(source.value).toBe("unsent draft");expect(document.activeElement).toBe(source);
});

it("shows the permission reason rather than loading private provider data for a connected non-manager", async()=>{
  const providers=vi.fn(), models=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{
    availability:async()=>({enabled:true,link:{state:"connected",instanceId:"fixture-remote",access:{manage:false}}}),
    profile:async()=>({name:"Fixture",style:"maid"}),onChange:()=>()=>{},providers,models,
  }});
  await act(async()=>root.render(createElement(SettingsDialog,{open:true,initialTab:"agent",onClose:()=>{}})));
  await act(async()=>openMiBoSettings("models"));
  expect(host.querySelector("h1")!.textContent).toBe("模型与工具");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("权限");
  expect(providers).not.toHaveBeenCalled();expect(models).not.toHaveBeenCalled();
});

it.each([false,true])("returns a removed MiBo context-menu item to the sidebar launcher without using its label (MiBo open=%s)", async(active)=>{
  const React=await import("react");Object.assign(window.electronAPI,{mintBot:{}});
  function MenuFixture(){
    const [open,setOpen]=React.useState(false),[menu,setMenu]=React.useState(true);
    return createElement("div",{className:"shell-v3","data-mibo-open":active||undefined},
      createElement("aside",{className:"sidebar",hidden:open},
        createElement("button",{className:"mintbot-launcher","aria-label":"Personal name"},"Launch"),
        createElement("button",{"data-settings-launcher":"easymint"},"EM")),
      menu && createElement("button",{id:"gone",onClick:()=>{setMenu(false);openMiBoSettings("voice");}},"Option"),
      createElement(SettingsDialog,{open,onRequestOpen:()=>setOpen(true),onClose:()=>setOpen(false)}));
  }
  await act(async()=>root.render(createElement(MenuFixture)));
  const item=host.querySelector<HTMLButtonElement>("#gone")!;
  await act(async()=>{item.focus();item.click();});
  expect(item.isConnected).toBe(false);await clickText("返回主界面");
  expect(document.activeElement).toBe(host.querySelector(".mintbot-launcher"));
});
