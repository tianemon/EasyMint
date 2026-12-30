import { getPromptDefaults } from "../../../../main/services/system-prompt-manager";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
const DEFAULT_MAIN_CHAT = getPromptDefaults().main;
// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationConfig } from "@shared/collaboration";
import type { MintBotAvailability } from "@shared/mintbot";

import { uiI18n } from "../../lib/i18n";
import { MainChatSettings, CollaborationSettings } from "./ConversationSettings";
import { MiBoPersonalizationSettings } from "./MiBoInteraction";
import { ConfirmHost } from "../ui/ConfirmDialog";
import { MintBotRoleButton } from "./MintBotRoleButton";
import { useTabStore } from "../../stores/tab-store";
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
const personalityPicker=()=>host.querySelector<HTMLButtonElement>('#mibo-personality-mode')!;
async function choosePersonality(mode:"自由编辑"|"详细定制"){
  await act(async()=>personalityPicker().click());
  const options=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-labelledby="mibo-personality-mode"] [role="option"]')];
  expect(options).toHaveLength(2);
  expect(options.filter(option=>option.getAttribute("aria-selected")==="true")).toHaveLength(1);
  await act(async()=>options.find(option=>option.textContent===mode)!.click());
}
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
  await clickText("工作规则");
  const rules=dialog().querySelector("textarea")!;
  expect(rules!.placeholder).toContain("可选");
  await input(rules!, "保留依据\n说明日期");
  const submit = () => act(async () => dialog().querySelector("form")!.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true })));
  save.mockRejectedValueOnce(new Error("配置已更新"));
  await submit();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("配置已更新");
  expect(rules!.value).toBe("保留依据\n说明日期");
  await submit();
  expect(save).toHaveBeenLastCalledWith({ rules: "保留依据\n说明日期" }, "first");
  expect(dialog()).toBeNull();
  await clickText("工作规则");
  expect(dialog().querySelector("textarea")?.value).toBe("保留依据\n说明日期");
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

it("keeps restore and save directly below the development rules inside the editable form", async () => {
  const restoreMain = vi.fn(async () => config);
  window.electronAPI.conversation.restoreMain = restoreMain;
  await act(async () => root.render(createElement(SettingsDialog,{open:true,initialTab:"agent",onClose:()=>{}})));
  const form=host.querySelector<HTMLFormElement>('form[aria-label="开发对话"]')!;
  const rules=form.querySelector(".em-agent-rules")!;
  const actions=form.querySelector(".em-agent-profile-actions")!;
  expect(rules.nextElementSibling).toBe(actions);
  expect(actions.closest("form")).toBe(form);
  await act(async()=>actions.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(saveMain).toHaveBeenCalledOnce();
  await act(async()=>actions.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
  expect(restoreMain).toHaveBeenCalledOnce();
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
  expect(title()).toBe("本机语音"); expect(host.querySelectorAll("nav button")).toHaveLength(9);
  await clickText("界面");
  expect(title()).toBe("界面");
  expect(host.querySelector('[role="switch"][aria-label="输入框光效"]')).not.toBeNull();
  expect(availability).not.toHaveBeenCalled();
  await clickText("插件");
  expect(title()).toBe("插件");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("MiBo");
  await clickText("连接");
  expect(title()).toBe("连接");
  expect(host.querySelector('nav [aria-current="page"]')?.textContent).toBe(title());
  expect(host.querySelector('[role="status"]')?.textContent).toContain("MiBo");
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

it("previews and counts only active custom content without personalization separators", async () => {
  const { newCharacter, characterParts } = await import("@shared/mibo-character");
  const description="真实的分项设定";
  const base="内置基础气质哨兵";
  const core=characterParts(undefined,base).find(part=>part.source==="core")!.text;
  const initial={personalitySource:"maid",bases:{maid:base},revision:"first",canUndo:false,settings:{
    privateName:"",habits:[],characters:{maid:{...newCharacter(),enabled:true,mode:"detailed",description:"旧自由编辑稿",notes:{nature:description}}},
  }};
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const show=[...host.querySelectorAll<HTMLButtonElement>("button")].find(button=>button.textContent?.startsWith("当前生效内容"))!;
  const text=host.querySelector<HTMLTextAreaElement>("textarea[data-persona-text]")!;
  expect(show.getAttribute("aria-expanded")).toBe("false");
  await act(async()=>show.click());
  expect(show.getAttribute("aria-expanded")).toBe("true");
  expect(text.readOnly).toBe(true);
  expect(text.disabled).toBe(false);
  expect(host.textContent).not.toContain("只统计下方显示的内容");
  expect(text.value).toBe(description);
  expect(text.value).not.toContain(base);
  expect(text.value).not.toContain(core);
  expect(show.textContent).toContain(new TextEncoder().encode(text.value).length+" B");
  expect(host.querySelector(".mibo-personalization .border-t")).toBeNull();
});

it("folds work rules by default, preserves an inline draft across closing, and saves only work rules", async () => {
  const initial={bases:{maid:"内置"},revision:"first",canUndo:false,settings:{privateName:"",habits:[]}};
  const roleSettings=vi.fn(async()=>({rules:"旧工作规则",revision:"rule-1"}));
  const saveRoleSettings=vi.fn(async()=>({rules:"新工作规则",revision:"rule-2"}));
  const savePersonaSettings=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,roleSettings,saveRoleSettings,savePersonaSettings}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid",instanceId:"host-1",canEditRole:true})));
  const summary=[...host.querySelectorAll("summary")].find(el=>el.textContent==="工作规则")!;
  const disclosure=summary.parentElement as HTMLDetailsElement;
  const rules=()=>disclosure.querySelector<HTMLTextAreaElement>('textarea[aria-label="工作规则"]');
  const toggle=async(open:boolean)=>await act(async()=>{
    disclosure.open=open;disclosure.dispatchEvent(new Event("toggle"));
  });
  expect(disclosure.open).toBe(false);
  expect(rules()).toBeNull();
  expect(roleSettings).not.toHaveBeenCalled();
  await toggle(true);
  expect(roleSettings).toHaveBeenCalledExactlyOnceWith("host-1");
  expect(rules()?.value).toBe("旧工作规则");
  await input(rules()!,"撤销这次编辑");
  await act(async()=>[...disclosure.querySelectorAll("button")].find(node=>node.textContent==="取消")!.click());
  expect(disclosure.open).toBe(false);
  await toggle(true);
  expect(rules()?.value).toBe("旧工作规则");
  expect(saveRoleSettings).not.toHaveBeenCalled();
  await input(rules()!,"新工作规则");
  await toggle(false);
  await toggle(true);
  expect(rules()?.value).toBe("新工作规则");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await clickText("保存工作规则");
  expect(saveRoleSettings).toHaveBeenCalledExactlyOnceWith({rules:"新工作规则"},"rule-1","host-1");
  expect(savePersonaSettings).not.toHaveBeenCalled();
  expect(disclosure.open).toBe(true);
});

it("keeps an editable private-chat address above personality without adding a preview",async()=>{
  const initial={bases:{maid:"女仆基础气质"},revision:"first",canUndo:false,settings:{privateName:"",habits:["brief"]}};
  const save=vi.fn(async()=>initial),role=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,saveRoleSettings:role}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"teacher"})));
  const dialog=()=>host;
  const choose=(text:string)=>act(async()=>[...dialog().querySelectorAll("button")].find(b=>b.textContent===text)!.click());
  const address=dialog().querySelector<HTMLInputElement>("#mibo-private-address")!;
  const title=dialog().querySelector<HTMLLabelElement>('label[for="mibo-private-address"]')!;
  expect(title.textContent).toBe("如何称呼你？");
  expect(address.type).toBe("text");
  expect(address.hasAttribute("aria-describedby")).toBe(false);
  expect(dialog().textContent).not.toContain("用于 MiBo 私聊");
  expect(title.compareDocumentPosition(dialog().querySelector('h2')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(dialog().textContent).not.toMatch(/私聊偏好|试叫一次/u);
  expect(dialog().querySelector('[role="checkbox"]')).toBeNull();
  await input(address,"PrivateName");
  expect(address.value).toBe("PrivateName");
  expect(dialog().textContent).not.toContain("PrivateName");
  expect(save).not.toHaveBeenCalled();
  await choose("保存");
  expect(save).toHaveBeenCalledWith({revision:"first",action:"save",settings:{privateName:"PrivateName",habits:["brief"]}});
  expect(role).not.toHaveBeenCalled();
});


const resetDraft={bases:{maid:"女仆气质"},revision:"first",canUndo:true,
  settings:{privateName:"保存的称呼",habits:["brief"]}};
const confirmedResetDialog=()=>document.querySelector<HTMLElement>('div[aria-labelledby="confirm-title"]')!;
const answerReset=(label:string)=>act(async()=>{
  [...confirmedResetDialog().querySelectorAll("button")].find(button=>button.textContent===label)!.click();
});
const renderResetFixture=(instanceId:string,showSettings=true)=>act(async()=>root.render(createElement(Fragment,null,
  createElement(ConfirmHost),showSettings&&createElement(MiBoPersonalizationSettings,{key:instanceId,style:"maid",instanceId}),
)));

it("requires a scoped destructive confirmation, defaults to cancel, and refreshes after the reset receipt",async()=>{
  const read=vi.fn().mockResolvedValueOnce(resetDraft).mockResolvedValueOnce({
    ...resetDraft,revision:"after",canUndo:false,settings:{privateName:"",habits:[]},
  });
  let finish!:(result:{reset:true})=>void;
  const reset=vi.fn(()=>new Promise(resolve=>{finish=resolve;}));
  const save=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{personaSettings:read,savePersonaSettings:save,resetPersonalization:reset}});
  await renderResetFixture("chosen-host");
  expect(host.textContent).not.toContain("撤销上次更改");
  const address=()=>host.querySelector<HTMLInputElement>("#mibo-private-address")!;
  const resetButton=()=>host.querySelector<HTMLButtonElement>('button[data-tone="danger"]')!;
  await input(address(),"未保存的称呼");
  await clickText("重置个性化");
  expect(reset).not.toHaveBeenCalled();
  expect(confirmedResetDialog().textContent).toContain("专属记忆")
  expect(confirmedResetDialog().textContent).not.toContain("常驻约定");
  expect(confirmedResetDialog().textContent).toContain("人格和成长记录");
  expect(confirmedResetDialog().textContent).toContain("此操作不可撤销");
  expect(confirmedResetDialog().textContent).toContain("聊天记录、EasyMint 全局记忆、设备与模型设置不受影响");
  expect(document.activeElement?.textContent).toBe("取消");
  await answerReset("取消");
  expect(reset).not.toHaveBeenCalled();
  expect(address().value).toBe("未保存的称呼");
  await clickText("重置个性化");
  await answerReset("重置个性化");
  expect(reset).toHaveBeenCalledExactlyOnceWith("chosen-host");
  expect(resetButton().disabled).toBe(true);
  expect(address().disabled).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async()=>finish({reset:true}));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith("chosen-host");
  expect(address().value).toBe("");
  expect(host.textContent).toContain("MiBo 个性化已重置。");
  expect(host.textContent).not.toContain("撤销上次更改");
  expect(save).not.toHaveBeenCalled();
});

it("does not erase a draft or claim success when the host refuses or does not confirm the reset",async()=>{
  const read=vi.fn().mockResolvedValue(resetDraft);
  const reset=vi.fn().mockRejectedValueOnce(new Error("合成拒绝原因")).mockResolvedValueOnce({});
  Object.assign(window.electronAPI,{mintBot:{personaSettings:read,resetPersonalization:reset}});
  await renderResetFixture("chosen-host");
  const address=host.querySelector<HTMLInputElement>("#mibo-private-address")!;
  await input(address,"保留的草稿");
  for(const message of ["合成拒绝原因","主机未返回重置成功。"]){
    await clickText("重置个性化");
    await answerReset("重置个性化");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(host.textContent).not.toContain("MiBo 个性化已重置。");
    expect(address.value).toBe("保留的草稿");
    expect(address.disabled).toBe(false);
  }
  expect(read).toHaveBeenCalledTimes(1);
});

it("does not offer an unsupported reset or reset a host after leaving its settings",async()=>{
  const read=vi.fn().mockResolvedValue(resetDraft);
  const reset=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{personaSettings:read}});
  await renderResetFixture("host-without-reset-api");
  expect(host.textContent).not.toContain("重置个性化");
  Object.assign(window.electronAPI.mintBot,{resetPersonalization:reset});
  await renderResetFixture("first-host");
  await clickText("重置个性化");
  await renderResetFixture("second-host");
  await answerReset("重置个性化");
  expect(reset).not.toHaveBeenCalled();
});

it("previews foreign files only on request and saves only the explicit Mint draft", async ({ onTestFinished }) => {
  const previous = useTabStore.getState(), storage = useTabStore.persist.getOptions().storage;
  useTabStore.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  onTestFinished(() => {
    useTabStore.setState(previous);
    useTabStore.persist.setOptions({ storage });
  });
  const file = { path: "/agent/AGENTS.md", content: "", revision: "blank" };
  const read = vi.fn().mockResolvedValue(file);
  const preview = vi.fn().mockResolvedValue({ path: "/.codex/AGENTS.md", content: "REFERENCE ONLY" });
  const save = vi.fn().mockImplementation(async content => {
    const result = { ...file, content, revision: "edited" };
    read.mockResolvedValue(result);
    return result;
  });
  const session = vi.fn().mockResolvedValue({ pending: false, sources: [
    { scope: "project", state: "loaded", path: "/project/AGENTS.md", bytes: 80 },
    { scope: "project", state: "skipped", path: "/project/CLAUDE.md", selectedInstead: "/project/AGENTS.md" },
  ] });
  Object.assign(window.electronAPI, { mintRules: { read, preview, save, session } });
  useTabStore.setState({ tabs: [{ id: "t", type: "chat", title: "Current", sessionId: "s1" }], activeTabId: "t" });
  await act(async () => root.render(createElement(AgentTab)));
  expect(read).not.toHaveBeenCalled();
  await clickText("规则文件");
  expect(session).toHaveBeenCalledWith("s1");
  expect(host.textContent).toContain("已跳过");
  expect(host.textContent).toContain("优先使用：/project/AGENTS.md");
  await clickText("编辑");
  const editor = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const click = async (title: string) => act(async () => {
    [...editor().querySelectorAll("button")].find(button => button.textContent === title)!.click();
  });
  expect(preview).not.toHaveBeenCalled();
  await click("参考 Codex");
  expect(preview).toHaveBeenCalledWith("codex");
  expect(editor().querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value).toBe("REFERENCE ONLY");
  const draft = editor().querySelector<HTMLTextAreaElement>("textarea:not([readonly])")!;
  expect(draft.value).toBe("");
  await click("使用简短模板");
  expect(draft.value).toContain("工作偏好");
  await input(draft, "MY DRAFT");
  expect(save).not.toHaveBeenCalled();
  session.mockResolvedValue({ pending: true, sources: [] });
  await click("保存");
  expect(save).toHaveBeenCalledWith("MY DRAFT", "blank");
  expect(host.textContent).toContain("下一轮重新加载");
  await clickText("编辑");
  expect(editor().textContent).not.toMatch(/Codex|Claude/);
  await click("取消");
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => useTabStore.setState({ tabs: [], activeTabId: null }));
  expect(host.textContent).not.toContain("/project/");
});

it("edits one personality source across appearance changes and leaves earlier growth records intact",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={personalitySource:"teacher",bases:{teacher:"教师基础气质",catgirl:"猫娘基础气质"},revision:"first",canUndo:false,settings:{
    privateName:"",habits:[],characters:{
      teacher:{...newCharacter(),enabled:true,growing:true,growthText:"见到新故事就想先画出海岸线",growthNotes:"一起去看海的讨论"},
      catgirl:{...newCharacter(),description:"旧猫娘档案"},
    },
  }};
  const save=vi.fn(async()=>initial),saveAppearance=vi.fn(),previewPersona=vi.fn();
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,saveAppearance,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"teacher"})));
  expect(host.textContent).not.toContain("试聊预览");
  expect([...host.querySelectorAll("button")].some(button=>button.textContent==="一起成长")).toBe(false);
  expect(host.querySelector(".mibo-tuning-avatars")).toBeNull();
  await input(host.querySelector("textarea")!,"写给同一个人格");
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"catgirl"})));
  expect(host.querySelector("textarea")?.value).toBe("写给同一个人格");
  await clickText("保存");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({settings:expect.objectContaining({characters:{
    teacher:expect.objectContaining({growthText:"见到新故事就想先画出海岸线",growthNotes:"一起去看海的讨论",description:"写给同一个人格"}),
    catgirl:expect.objectContaining({description:"旧猫娘档案"}),
  }})}));
  expect(saveAppearance).not.toHaveBeenCalled();
  expect(previewPersona).not.toHaveBeenCalled();
});

it("shows one growth switch and expands its content without a disclosure button in either mode",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={personalitySource:"maid",bases:{maid:"女仆气质",teacher:"教师气质"},revision:"first",canUndo:false,settings:{
    privateName:"不要暴露称呼",habits:[],characters:{maid:{...newCharacter(),description:"只给主测试",growthNotes:"请勿发送札记",rapport:"已保存的旧约定"}},
  }};
  const save=vi.fn(async()=>initial),previewPersona=vi.fn(async()=>"试聊返回");
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"teacher",instanceId:"host-test"})));
  const dialog=host;
  const choose=(text:string)=>act(async()=>[...dialog.querySelectorAll("button")].find(b=>b.textContent===text)!.click());
  expect(personalityPicker().textContent).toBe("自由编辑");
  const grow=()=>dialog.querySelector<HTMLButtonElement>('[role="switch"][aria-label="角色成长"]')!;
  expect(dialog.querySelectorAll('[role="switch"][aria-label="角色成长"]')).toHaveLength(1);
  expect([...dialog.querySelectorAll("button[aria-expanded]")].some(b=>b.textContent==="角色成长")).toBe(false);
  expect(dialog.querySelector(".lucide-sprout")).not.toBeNull();
  expect(grow().disabled).toBe(false);
  expect(dialog.textContent).not.toContain("MiBo 的成长记录");
  await act(async()=>grow().click());
  expect(grow().getAttribute("aria-checked")).toBe("true");
  expect(dialog.textContent).toContain("MiBo 的成长记录");
  expect(dialog.querySelector('textarea[aria-label="我的固定要求"], textarea[aria-label="我想保留的相处约定"]')).toBeNull();
  await choosePersonality("详细定制");
  expect(grow().getAttribute("aria-checked")).toBe("true");
  expect(personalityPicker().textContent).toBe("详细定制");
  expect(save).not.toHaveBeenCalled();
  expect(dialog.textContent).not.toMatch(/自动更新用户画像|用当前设定试聊|试聊一句/u);
  expect(previewPersona).not.toHaveBeenCalled();
  await choose("保存");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({settings:expect.objectContaining({characters:{
    maid:expect.objectContaining({mode:"detailed",enabled:true,growing:true,description:"只给主测试",growthNotes:"请勿发送札记",rapport:"已保存的旧约定"}),
  }})}),"host-test");
});

it("immediately shows existing growth, then hides it on pause without deleting the text",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={personalitySource:"maid",bases:{maid:"女仆气质"},revision:"first",canUndo:false,settings:{
    privateName:"",habits:[],characters:{maid:{...newCharacter(),enabled:true,mode:"detailed",growing:true,growthText:"会等我把话说完。"}},
  }};
  const save=vi.fn(async()=>initial);
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const grow=()=>host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="角色成长"]')!;
  expect(grow().disabled).toBe(false);
  expect(grow().getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("会等我把话说完。");
  expect(host.textContent).toContain("不改手写人格，也不依赖记忆");
  await act(async()=>grow().click());
  expect(host.textContent).not.toContain("MiBo 的成长记录");
  await clickText("保存");
  expect(save.mock.calls[0]).toMatchObject([{settings:{characters:{maid:{growing:false,growthText:"会等我把话说完。"}}}}]);
  expect(JSON.stringify(save.mock.calls[0])).not.toContain("independentGrowth");
});

it("merges independent updated growth data while editing and keeps a failed draft until explicitly discarded",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={bases:{teacher:"教师基础气质"},revision:"first",canUndo:false,settings:{
    privateName:"",habits:[],characters:{maid:{...newCharacter(),enabled:true,growing:true}},
  }};
  const remote=structuredClone(initial);
  remote.revision="second";
  remote.settings.characters.maid.growthText="习惯多举例子";
  const get=vi.fn().mockResolvedValueOnce(initial).mockResolvedValue(remote);
  const save=vi.fn().mockRejectedValueOnce(new Error("stale")).mockRejectedValueOnce(new Error("offline"));
  Object.assign(window.electronAPI,{mintBot:{personaSettings:get,savePersonaSettings:save}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const dialog=host;
  const choose=(s:string)=>act(async()=>[...dialog.querySelectorAll("button")].find(b=>b.textContent===s)!.click());
  await choosePersonality("详细定制");
  await choose("性格");
  const draft=dialog.querySelector("textarea")!;
  await input(draft,"新草稿");
  await choose("保存");
  expect(save.mock.calls[1]?.[0]).toMatchObject({revision:"second",settings:{characters:{maid:{notes:{nature:"新草稿"},growthText:"习惯多举例子"}}}});
  expect(dialog.querySelector('[role="alert"]')).toBeTruthy();
  expect(draft.value).toBe("新草稿");
  await choose("放弃更改");
  expect(dialog.querySelector("textarea")?.value).toBe("");
});

it("keeps refinement optional, discards a delayed suggestion after changing modes and saves only adopted text",async()=>{
  const initial={bases:{maid:"女仆基础气质"},revision:"one",canUndo:false,settings:{privateName:"secret-input",habits:[]}};
  let resolve!:(text:string)=>void;
  const previewPersona=vi.fn().mockImplementationOnce(()=>new Promise<string>(r=>{resolve=r;}))
    .mockResolvedValueOnce("字".repeat(2001)).mockResolvedValueOnce("嘴硬心软，喜欢琢磨机械原理。");
  const save=vi.fn(async()=>initial);
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const button=(s:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent===s)!;
  const choose=(s:string)=>act(async()=>button(s).click());
  const draft=()=>host.querySelector("textarea")!;
  expect(button("润色输入文字").disabled).toBe(true);
  expect(draft().maxLength).toBe(2000);
  const polishRow=button("润色输入文字").parentElement!.parentElement!;
  expect(polishRow.lastElementChild?.textContent).toBe("0/2000");
  expect(draft().compareDocumentPosition(polishRow)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.textContent).not.toContain("润色只发送");
  await input(draft(),"科技狂");
  await choose("润色输入文字");
  expect(previewPersona).toHaveBeenCalledWith(expect.objectContaining({mode:"refine",field:"description",text:"科技狂",limit:2000}));
  expect(JSON.stringify(previewPersona.mock.calls)).not.toContain("secret-input");
  await choosePersonality("详细定制");
  await act(async()=>resolve("迟到稿"));
  expect(host.textContent).not.toContain("迟到稿");
  await choosePersonality("自由编辑");
  expect(draft().value).toBe("科技狂");
  await input(draft(),"喜欢研究机械");
  await choose("润色输入文字");
  expect(button("采用建议").disabled).toBe(true);
  await choose("再来一版");
  await choose("采用建议");
  expect(draft().value).toContain("嘴硬心软");
  await choose("撤回润色");
  expect(draft().value).toBe("喜欢研究机械");
  expect(save).not.toHaveBeenCalled();
  await choose("保存");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({settings:expect.objectContaining({characters:{
    maid:expect.objectContaining({description:"喜欢研究机械"}),
  }})}));
});

it("saves a free-form personality exactly as typed without a model call",async()=>{
  const initial={bases:{maid:"女仆基础气质"},revision:"start",canUndo:false,settings:{privateName:"",habits:[]}};
  const previewPersona=vi.fn(),save=vi.fn(async()=>initial);
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const dialog=host;
  await input(dialog.querySelector("textarea")!,"文静一点，但不要替我做决定。");
  await act(async()=>dialog.querySelector<HTMLButtonElement>(".mibo-tuning-footer .btn-accent")!.click());
  expect(previewPersona).not.toHaveBeenCalled();
  expect(save.mock.calls[0]).toMatchObject([{settings:{characters:{maid:{description:"文静一点，但不要替我做决定。",enabled:true,growing:false}}}}]);
});

it("preserves both drafts and does not offer conversion from detailed settings into free text",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={bases:{maid:"女仆基础气质"},revision:"one",canUndo:false,settings:{
    privateName:"",habits:[],characters:{maid:{...newCharacter(),simpleTraits:["techie"]}},
  }};
  const previewPersona=vi.fn(),save=vi.fn(async()=>initial);
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const dialog=host;
  const choose=(s:string)=>act(async()=>[...dialog.querySelectorAll("button")].find(b=>b.textContent===s)!.click());
  const prompt=()=>dialog.querySelector<HTMLTextAreaElement>("textarea[data-persona-text]")?.value;
  await input(dialog.querySelector("textarea")!,"写在简单模式");
  expect(dialog.querySelector('button[aria-label="科技狂"]')).toBeNull();
  expect(prompt()).toBeUndefined();
  await choosePersonality("详细定制");
  await choose("情绪");
  await choose("含蓄");
  await choose("喜形于色");
  expect(prompt()).toContain("喜形于色");
  expect(prompt()).not.toMatch(/含蓄|写在简单模式/);
  await choosePersonality("自由编辑");
  expect(dialog.querySelector("textarea")?.value).toBe("写在简单模式");
  expect(prompt()).toBeUndefined();
  expect(dialog.textContent).not.toMatch(/当前生效内容|保存后的内容预览/);
  expect(previewPersona).not.toHaveBeenCalled();
  expect(dialog.textContent).not.toContain("用详细定制生成草稿");
  expect(dialog.querySelector(".lucide-arrow-right-left")).toBeNull();
  await choose("保存");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({settings:expect.objectContaining({characters:{
    maid:expect.objectContaining({mode:"simple",description:"写在简单模式",traits:["vivid"],simpleTraits:["techie"]}),
  }})}));
});

it("opens a saved detailed draft, shows writing above its cues, and polishes only written text",async()=>{
  const {newCharacter}=await import("@shared/mibo-character");
  const initial={bases:{maid:"女仆基础气质"},revision:"one",canUndo:false,settings:{
    privateName:"",habits:[],characters:{maid:{...newCharacter(),enabled:true,mode:"detailed",description:"不生效的旧自写稿"}},
  }};
  const previewPersona=vi.fn(async()=>"需要展开时再问我，不要替我决定。");
  const save=vi.fn(async({settings})=>({...initial,revision:"two",settings}));
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial,savePersonaSettings:save,previewPersona}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid"})));
  const button=(label:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent===label)!;
  const draft=()=>host.querySelector<HTMLTextAreaElement>(".mibo-tuning section textarea")!;
  expect(personalityPicker().textContent).toBe("详细定制");
  expect(button("性格").getAttribute("aria-pressed")).toBe("true");
  expect(personalityPicker().hasAttribute("aria-describedby")).toBe(false);
  expect(host.textContent).not.toContain("两种草稿都保留");
  expect(host.textContent).toContain("当前生效内容");
  expect(host.textContent).not.toContain("保存后的内容预览");
  await clickText("情绪");
  const option=button("含蓄");
  expect(draft().compareDocumentPosition(option)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.textContent).toContain("补充参考（与输入框一起生效）");
  await clickText("含蓄");
  expect(button("润色输入文字").disabled).toBe(true);
  await input(draft(),"需要展开再问我，别替我决定");
  await clickText("润色输入文字");
  expect(previewPersona).toHaveBeenCalledExactlyOnceWith({
    mode:"refine",field:"emotion",text:"需要展开再问我，别替我决定",traits:[],limit:240,locale:"zh-CN",
  });
  expect(draft().value).toBe("需要展开再问我，别替我决定");
  expect(option.getAttribute("aria-pressed")).toBe("true");
  expect(host.textContent).toContain("保存后的内容预览");
  await clickText("采用建议");
  expect(draft().value).toBe("需要展开时再问我，不要替我决定。");
  expect(option.getAttribute("aria-pressed")).toBe("true");
  expect(save).not.toHaveBeenCalled();
  await choosePersonality("自由编辑");
  expect(draft().value).toBe("不生效的旧自写稿");
  expect(host.querySelector("button[aria-label='含蓄']")).toBeNull();
  await choosePersonality("详细定制");
  expect(button("性格").getAttribute("aria-pressed")).toBe("true");
  expect(button("情绪").getAttribute("aria-pressed")).toBe("false");
  await clickText("情绪");
  expect(draft().value).toBe("需要展开时再问我，不要替我决定。");
  expect(host.querySelector<HTMLTextAreaElement>("textarea[data-persona-text]")?.value).toContain("含蓄");
  expect(host.querySelector<HTMLTextAreaElement>("textarea[data-persona-text]")?.value).not.toContain("不生效的旧自写稿");
  await clickText("保存");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({settings:expect.objectContaining({characters:{
    maid:expect.objectContaining({mode:"detailed",description:"不生效的旧自写稿",traits:["subtle"],notes:{emotion:"需要展开时再问我，不要替我决定。"}}),
  }})}));
  expect(host.textContent).toContain("当前生效内容");
});

it("never offers editing for an unavailable source when the displayed appearance is different",async()=>{
  const initial={personalitySource:"maid",bases:{maid:"",teacher:"教师气质"},unavailable:["maid"],revision:"one",canUndo:false,
    settings:{privateName:"",habits:[],characters:{}}};
  Object.assign(window.electronAPI,{mintBot:{personaSettings:async()=>initial}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"teacher"})));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("原文件已保留");
  expect(host.querySelector("textarea")).toBeNull();
});

it("refreshes a clean settings panel on peer changes and preserves unsaved edits",async()=>{
  let changed!:()=>void;
  let generation=0;
  const read=vi.fn(async()=>({revision:String(generation),bases:{maid:"基础气质"},unavailable:[],canUndo:false,
    settings:{habits:[],privateName:"",characters:{maid:{mode:"simple",enabled:true,growing:false,traits:[],notes:{},description:"主机"+generation}}}}));
  Object.assign(window.electronAPI,{mintBot:{personaSettings:read,onProviderSettingsChanged:(cb:()=>void)=>{changed=cb;return ()=>{};}}});
  await act(async()=>root.render(createElement(MiBoPersonalizationSettings,{style:"maid",instanceId:"host-a"})));
  const field=()=>host.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(field().value).toBe("主机0");
  await act(async()=>{generation++;changed();});
  expect(read).toHaveBeenLastCalledWith("host-a");
  expect(field().value).toBe("主机1");
  await input(field(),"修改中");
  await act(async()=>{generation++;changed();});
  expect(field().value).toBe("修改中");
});
