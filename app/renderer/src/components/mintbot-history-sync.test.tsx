// @vitest-environment happy-dom
import {avatarFixture} from "./settings/mibo-avatar-fixture.test-helper";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MiBoLinkState, MiBoLinkStatus } from "@shared/mibo-runtime";
import type { MintBotApi, MintBotCachedHistory, MintBotChatMessage, MintBotView } from "@shared/mintbot";
import type { MintBotVoiceAlpha, VoiceCallState } from "@shared/mibo-voice";
import { appText, uiText } from "../lib/i18n";
import { MintBotWindow } from "./MintBot";
import {useSettingsStore} from "../stores/settings-store";
import {DEFAULT_MIBO_COMPOSER_GLOW,MIBO_DEFAULT_GLOW_GROUP,MIBO_PROJECT_GRAY_GLOW_GROUP} from "@shared/mibo-composer-appearance";
import { MiBoDeviceSettings, MiBoPairingForm } from "./settings/MintBotDevices";

const instanceId = "11111111-1111-4111-8111-111111111111";
const deviceId = "22222222-2222-4222-8222-222222222222";
const draft = "Mac 在同步时写的消息";
const profile = { name: "MiBo", style: "maid" } as const;
const history = (generation: string, ...texts: string[]): MintBotCachedHistory => ({
  generation, profile, hasOlder: false,
  messages: texts.map((text, index) => ({ ref: `${generation}:${index}`, role: "user", text, timestamp: 1 })),
});
const liveView = (generation: string, ...texts: string[]): MintBotView => ({
  ...history(generation, ...texts), sequence: 12, target: null, busy: false, replyCount: 0, draftAttachments: [],
});
const sentMessage = (requestId: string, text = draft): MintBotChatMessage => ({
  ref: "initial:input/" + requestId, role: "user", text, timestamp: 2, requestId,
});

let previousApi: typeof window.electronAPI;

beforeEach(() => {
  previousApi = window.electronAPI;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage?.removeItem("mintbot.pending-request");
  Object.assign(window, { electronAPI: previousApi });
  vi.unstubAllGlobals();
});

function client(state: MiBoLinkState = "connected", manage = true, voiceAlpha?: MintBotVoiceAlpha, mode: "local"|"remote" = voiceAlpha?"local":"remote") {
  let resolveView!: (value: MintBotView) => void;
  const changeListeners = new Set<() => void>();
  const deviceListeners = new Set<() => void>();
  const firstView = new Promise<MintBotView>(resolve => { resolveView = resolve; });
  const view = vi.fn(() => firstView);
  const send = vi.fn<MintBotApi["send"]>().mockResolvedValue("accepted");
  const stopReply = vi.fn<MintBotApi["stopReply"]>().mockResolvedValue(undefined);
  const cachedHistory = vi.fn(async () => history("initial", "本机已同步的记录"));
  const link: MiBoLinkStatus = { state, mode, instanceId, access: { manage, projects: manage } };
  const deviceSettings = vi.fn(async ({ action }: { action: string }) => action === "connection"
    ? { connection: link, canInvite: manage, localProjects: { instanceId, deviceId, enabled: true } } : { status: "done" });
  Object.assign(window, { electronAPI: {
    platform: "darwin",
    composerDrafts: { read: async (key: string) => key === `mibo:${instanceId}` ? draft : "", save: async () => {} },
    mintBot: {
      ...avatarFixture(),
      availability: async () => ({ enabled: true, revision: 0, generation: "", link: { ...link } }),
      cachedHistory, view, send, stopReply, voiceAlpha, activity: async () => {}, deviceSettings,
      onDevicesChanged: (listener: () => void) => { deviceListeners.add(listener); return () => { deviceListeners.delete(listener); }; },
      onChange: (listener: () => void) => { changeListeners.add(listener); return () => { changeListeners.delete(listener); }; },
    },
  } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  return { host, link, view, send, stopReply, cachedHistory, resolveView, deviceSettings, refresh: () => { for (const listener of [...changeListeners,...deviceListeners]) listener(); },
    async open(embedded=false) { await act(async () => root.render(<MintBotWindow embedded={embedded}/>)); },
    async close() { await act(async () => root.unmount()); host.remove(); },
  };
}

it("shows a verified recovery stage in chat and host settings without implying an update succeeded",async()=>{
  const room=client("offline");
  room.link.recovery="restarting";
  const element=document.body.appendChild(document.createElement("div")),root=createRoot(element);
  try{
    await room.open();
    await act(async()=>root.render(<MiBoDeviceSettings reachable={false} section="host"/>));
    for(const surface of [room.host,element]){
      expect(surface.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.linkRecovery.restarting"));
      expect(surface.textContent).not.toContain(uiText("mibo.update.succeeded"));
    }
    await act(async()=>{room.link.recovery="network-offline";room.refresh();});
    expect(room.host.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.linkRecovery.network-offline"));
  }finally{await room.close();await act(async()=>root.unmount());element.remove();}
});

it("shows real guard and worker startup in the first-run chat and host settings",async()=>{
  const room=client("unconfigured",true,undefined,"local");
  room.link.recovery="guard-starting";
  const element=document.body.appendChild(document.createElement("div")),root=createRoot(element);
  try{
    await room.open();
    await act(async()=>root.render(<MiBoDeviceSettings reachable={false} section="host"/>));
    for(const surface of [room.host,element])
      expect(surface.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.linkRecovery.guard-starting"));
    await act(async()=>{room.link.recovery="worker-starting";room.refresh();});
    for(const surface of [room.host,element])
      expect(surface.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.linkRecovery.worker-starting"));
    expect(room.view).not.toHaveBeenCalled();
  }finally{await room.close();await act(async()=>root.unmount());element.remove();}
});

it("lists all devices and limits disconnect and project management to the current device", async () => {
  let paused = false;
  const deviceSettings = vi.fn(async (input: { action: string; paused?: boolean }) => {
    if (input.action === "set-paused") paused = !!input.paused;
    return input.action === "connection"
      ? { connection: { state: paused ? "offline" : "connected", mode: "remote", address: "https://mibo.example", paused, instanceId },
        canInvite: !paused, localProjects: { instanceId, deviceId, enabled: false } }
      : { status: "done" };
  });
  Object.assign(window, { electronAPI: { mintBot: {
    availability: async () => ({ link: { address: "https://mibo.example" } }),
    devices: async () => [
      { id: deviceId, label: "Fixture Mac", currentClient: true, online: true, access: { manage: true, projects: true } },
      { id: "other", label: "Fixture PC", online: false, access: { manage: false, projects: true } },
    ],
    deviceSettings,
  } } });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  try {
    await act(async () => root.render(createElement(MiBoDeviceSettings, { reachable: true })));
    const rows = element.querySelectorAll(".mintbot-device-list li");
    expect(rows).toHaveLength(2);
    expect(rows[1]!.textContent).toContain("Fixture PC");
    expect(rows[1]!.querySelector("button")).toBeNull();
    const help = element.querySelector<HTMLButtonElement>(`[aria-label="${uiText("mintbot.pairingHelpLabel")}"]`)!;
    await act(async () => help.click());
    const explanation = document.getElementById(help.getAttribute("aria-controls")!)!;
    expect(explanation.hidden).toBe(false);
    expect(explanation.textContent).toContain(uiText("mintbot.connectExisting"));
    expect(deviceSettings).not.toHaveBeenCalledWith({ action: "invite" });
    const invite = [...element.querySelectorAll("button")].find(button => button.textContent === uiText("mintbot.addDevice"));
    expect(invite).toBeDefined();
    await act(async () => invite!.click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "invite" });
    const toggle = element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.operateDevice")}"]`)!;
    await act(async () => toggle.click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "manage-device", enabled: true, instanceId, deviceId });
    const button = (key: string) => [...element.querySelectorAll("button")].find(item => item.textContent === uiText(key))!;
    await act(async () => button("mintbot.pauseConnection").click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-paused", paused: true });
    await act(async () => button("mintbot.startConnection").click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-paused", paused: false });
    await act(async () => button("mintbot.disconnectDevice").click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "disconnect", deviceId });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("does not show controls for a device roster fetched after a host switch", async () => {
  const newInstance = "33333333-3333-4333-8333-333333333333";
  const newDevice = "44444444-4444-4444-8444-444444444444";
  let switched = false;
  let refresh: () => void;
  Object.assign(window, { electronAPI: { mintBot: {
    deviceSettings: async () => ({
      connection: { state: "connected", instanceId: switched ? newInstance : instanceId,
        address: switched ? "https://second-mibo.example" : "https://first-mibo.example" },
      canInvite: true,
      localProjects: { instanceId: switched ? newInstance : instanceId, deviceId: switched ? newDevice : deviceId, enabled: true },
    }),
    devices: async () => [{ id: newDevice, label: "Another connection", currentClient: true, online: true, access: { manage: true, projects: true } }],
    onDevicesChanged: (listener: () => void) => { refresh = listener; return () => {}; },
  } } });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  try {
    await act(async () => root.render(createElement(MiBoDeviceSettings, { reachable: true })));
    expect(element.textContent).toContain("https://first-mibo.example");
    expect(element.textContent).not.toContain("Another connection");
    expect(element.querySelector(".mintbot-device-list button")).toBeNull();
    await act(async () => { switched = true; refresh(); });
    expect(element.textContent).toContain("https://second-mibo.example");
    expect(element.querySelector(".mintbot-device-list li")?.textContent).toContain("Another connection");
    expect(element.querySelector(".mintbot-device-list button")?.textContent).toBe(uiText("mintbot.disconnectDevice"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("submits pasted and manually entered pairing through the same entry point", async () => {
  const deviceSettings = vi.fn(async () => ({ status: "done" }));
  Object.assign(window, { electronAPI: { mintBot: { deviceSettings } } });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const done = vi.fn();
  try {
    await act(async () => root.render(createElement(MiBoPairingForm, { onDone: done })));
    const information = JSON.stringify({ url: "https://mibo.example", invite: "fixture-token", instanceId });
    const textarea = element.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, information);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = element.querySelector("form")!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(deviceSettings).toHaveBeenCalledWith({ action: "pair", information });
    expect(done).toHaveBeenCalledOnce();

    const manual = [...form.querySelectorAll("button")].find(button => button.textContent === uiText("mintbot.manualPairing"));
    await act(async () => manual!.click());
    const inputs = form.querySelectorAll("input");
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      for (const [index, value] of ["mibo.example:8443", "manual-invitation"].entries()) {
        set.call(inputs[index], value);
        inputs[index]!.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(deviceSettings).toHaveBeenLastCalledWith({ action: "pair", information: JSON.stringify({
      url: "https://mibo.example:8443", invite: "manual-invitation",
    }) });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it.each([false,true])("starts remote access after at most one address choice and shows pending phones (multiple addresses: %s)",async multiple=>{
  const ip="192.168.1.20";
  let shared=false;
  const deviceSettings=vi.fn(async(input:{action:string})=>{
    if(input.action==="connection")return {
      connection:{state:"connected",mode:"local",instanceId,access:{manage:true}},
      lan:{host:shared?ip:undefined,addresses:multiple?[ip,"10.0.0.4"]:[ip]},canInvite:shared,localProjects:{instanceId,deviceId,enabled:false},
      remoteAccess:shared?{enabled:true,state:"ready",pendingDevices:["phone"]}:{enabled:false,state:"off"},
    };
    if(input.action==="set-remote-access")shared=true;
    return {status:"done"};
  });
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings,devices:async()=>[
    {id:deviceId,label:"Mac",currentClient:true,online:true,access:{manage:true,projects:true}},
    {id:"phone",label:"Android",online:false,access:{manage:true,projects:false}},
  ]}}});
  const element=document.body.appendChild(document.createElement("div"));
  const root=createRoot(element);
  try{
    await act(async()=>root.render(createElement(MiBoDeviceSettings,{reachable:true})));
    const remote = element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.network.remote")}"]`)!;
    await act(async()=>remote.click());
    if(multiple){
      expect(shared).toBe(false);
      const item=[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(row=>row.textContent===ip);
      await act(async()=>item!.click());
    }
    expect(deviceSettings).toHaveBeenCalledWith({action:"set-remote-access",enabled:true,instanceId,host:ip});
    expect(element.textContent).toContain(uiText("mintbot.network.pending",{count:1}));
    const rows=[...element.querySelectorAll(".mintbot-device-list li")];
    expect(rows.find(row=>row.textContent?.includes("Android"))?.textContent).toContain(uiText("mintbot.network.unsynced"));
    expect(rows.find(row=>row.textContent?.includes("Mac"))?.textContent).not.toContain(uiText("mintbot.network.unsynced"));
  }finally{await act(async()=>root.unmount());element.remove();}
});

it("opens LAN access from device settings before offering a pairing invitation", async () => {
  const ip = "192.168.1.20";
  let shared = false;
  const deviceSettings = vi.fn(async (input: { action: string; host?: string | null }) => {
    if (input.action === "connection") return {
      connection: { state: "connected", mode: "local", instanceId, address: shared ? `https://${ip}:47779` : "http://127.0.0.1:4000" },
      canInvite: shared, lan: { host: shared ? ip : undefined, addresses: [ip] },
      localProjects: { instanceId, deviceId, enabled: false },
    };
    if (input.action === "set-lan") shared = input.host === ip;
    return { status: "done" };
  });
  Object.assign(window, { electronAPI: { mintBot: {
    devices: async () => [{ id: deviceId, label: "Fixture Mac", currentClient: true, online: true, access: { manage: true, projects: true } }],
    deviceSettings,
  } } });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const button = (key: string) => [...element.querySelectorAll("button")].find(candidate => candidate.textContent === uiText(key));
  try {
    await act(async () => root.render(createElement(MiBoDeviceSettings, { reachable: true })));
    expect(button("mintbot.addDevice")).toBeUndefined();
    const lan = () => element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.lanAccess")}"]`)!;
    expect(lan().getAttribute("aria-checked")).toBe("false");
    await act(async () => lan().click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-lan", host: ip });
    expect(lan().getAttribute("aria-checked")).toBe("true");
    expect(element.textContent).toContain(`https://${ip}:47779`);
    expect(button("mintbot.addDevice")).toBeDefined();
    await act(async () => lan().click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-lan", host: null });
    expect(lan().getAttribute("aria-checked")).toBe("false");
    expect(button("mintbot.addDevice")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("submits a click during synchronization after the live boundary, in server display order", async () => {
  const ui = client();
  try {
    await ui.open();
    expect(ui.cachedHistory).toHaveBeenCalledWith(instanceId, 80);
    expect(ui.host.textContent).toContain("本机已同步的记录");
    const button = ui.host.querySelector<HTMLButtonElement>(".send-btn")!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(ui.send).not.toHaveBeenCalled();
    expect(ui.host.textContent).toContain(uiText("mintbot.historySendWaiting"));
    await act(async () => {
      ui.resolveView(liveView("initial", "本机已同步的记录", "Windows 先发出的消息"));
      await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    });
    expect(ui.send.mock.calls[0]).toMatchObject({ 0: draft, 4: { generation: "initial", sequence: 12, instanceId } });
    ui.view.mockResolvedValue(liveView("initial", "本机已同步的记录", "Windows 先发出的消息", draft));
    await act(async () => ui.refresh());
    const log = ui.host.querySelector('[role="log"]')!.textContent!;
    expect(log.indexOf("Windows 先发出的消息")).toBeLessThan(log.indexOf(draft));
    expect(log.split(draft)).toHaveLength(2);
    expect(ui.host.querySelector("textarea")?.value).toBe("");
  } finally { await ui.close(); }
});

it("keeps a clicked draft when the authoritative conversation has been cleared", async () => {
  const ui = client();
  try {
    await ui.open();
    await act(async () => ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    await act(async () => ui.resolveView(liveView("new-conversation")));
    expect(ui.send).not.toHaveBeenCalled();
    expect(ui.host.querySelector("textarea")?.value).toBe(draft);
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.historySendRetry"));
    expect(ui.host.textContent).not.toContain("本机已同步的记录");
  } finally { await ui.close(); }
});

it("shows the local receipt for one second only after that input reaches the model", async () => {
  vi.useFakeTimers();
  const ui = client();
  ui.resolveView(liveView("initial"));
  try {
    await ui.open();
    await act(async () => {
      ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click();
      await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    });
    const requestId = ui.send.mock.calls[0]![1]!;
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [sentMessage("other-device"), sentMessage(requestId)] });
    await act(async () => ui.refresh());
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    // The preceding request has already had a response. The new row is present, but still queued.
    const previous = { ...sentMessage("other-device"), read: true };
    const answered = { ref: "answer", role: "assistant" as const, text: "已回复上一条", timestamp: 2 };
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [previous, answered, { ...sentMessage(requestId), read: false }] });
    await act(async () => ui.refresh());
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [previous, answered, { ...sentMessage(requestId), read: true }] });
    await act(async () => ui.refresh());
    const rows = ui.host.querySelectorAll(".mintbot-user-row");
    expect(rows[0]?.querySelector(".mintbot-read-receipt")).toBeNull();
    expect(rows[1]?.querySelector(".mintbot-read-receipt")?.textContent).toBe(uiText("mintbot.messageRead"));
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(ui.host.querySelectorAll(".mintbot-read-receipt")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
  } finally { await ui.close(); }
});

it("times out a click while waiting for history without sending it once sync resumes", async () => {
  vi.useFakeTimers();
  const ui = client();
  try {
    await ui.open();
    const button = ui.host.querySelector<HTMLButtonElement>(".send-btn")!;
    await act(async () => button.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(button.disabled).toBe(true);
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(button.disabled).toBe(false);
    expect(ui.host.querySelector("textarea")?.value).toBe(draft);
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.sendTimedOut"));
    await act(async () => ui.resolveView(liveView("initial")));
    expect(ui.send).not.toHaveBeenCalled();
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
  } finally { await ui.close(); }
});

it("reuses the request ID on timeout and accepts the synced message before either RPC finishes", async () => {
  vi.useFakeTimers();
  const ui = client();
  ui.resolveView(liveView("initial"));
  const replies: Array<() => void> = [];
  ui.send.mockImplementation(() => new Promise(resolve => { replies.push(() => resolve("accepted")); }));
  try {
    await ui.open();
    const button = ui.host.querySelector<HTMLButtonElement>(".send-btn")!;
    await act(async () => { button.click(); await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce()); });
    const requestId = ui.send.mock.calls[0]![1]!;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.sendTimedOut"));
    expect(ui.host.querySelector("textarea")?.value).toBe("");
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    expect(button.disabled).toBe(true);
    await act(async () => { ui.host.querySelector<HTMLButtonElement>(".mintbot-user-row button")!.click(); await vi.waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2)); });
    expect(ui.send.mock.calls[1]![1]).toBe(requestId);
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [{...sentMessage(requestId), read:true}] });
    await act(async () => ui.refresh());
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
    expect(ui.host.querySelector("textarea")?.value).toBe("");
    expect(ui.host.querySelector(".mintbot-read-receipt")?.textContent).toBe(uiText("mintbot.messageRead"));
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await act(async () => { for (const reply of replies) reply(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
  } finally { await ui.close(); }
});

it("shows a send error immediately and reconciles a later matching history row without erasing edits", async () => {
  const ui = client();
  ui.resolveView(liveView("initial"));
  ui.send.mockRejectedValueOnce(new Error("Fixtured connection loss"));
  try {
    await ui.open();
    const button = ui.host.querySelector<HTMLButtonElement>(".send-btn")!;
    await act(async () => {
      button.click();
      await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    });
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toBe("Fixtured connection loss");
    expect(button.disabled).toBe(true);
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    const input = ui.host.querySelector("textarea")!;
    expect(input.value).toBe("");
    expect(ui.host.querySelector('[role="log"]')?.textContent).toContain(draft);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "我还在编辑这条草稿");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [{...sentMessage(ui.send.mock.calls[0]![1]!), read:true}] });
    await act(async () => ui.refresh());
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
    expect(input.value).toBe("我还在编辑这条草稿");
    expect(ui.host.querySelector(".mintbot-read-receipt")?.textContent).toBe(uiText("mintbot.messageRead"));
  } finally { await ui.close(); }
});

it("echoes the exact file and clears the composer before acknowledgment, with no duplicate on history", async () => {
  const ui = client();
  const f = {id:"file-a",name:"note.txt",fingerprint:"fixture"};
  const base = {...liveView("initial"),draftAttachments:[f]};
  ui.resolveView(base);
  ui.send.mockImplementationOnce(() => new Promise(() => {}));
  try {
    await ui.open();
    await act(async () => ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    expect(ui.host.querySelector("textarea")?.value).toBe("");
    expect(ui.host.querySelector('[role="log"]')?.textContent).toContain("note.txt");
    await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    expect(ui.send.mock.calls[0]![3]).toEqual(["file-a"]);
    ui.view.mockResolvedValue({...base,draftAttachments:[],messages:[{...sentMessage(ui.send.mock.calls[0]![1]!),attachedFileNames:["note.txt"]}]});
    await act(async () => ui.refresh());
    expect(ui.host.querySelectorAll(".mintbot-user-row")).toHaveLength(1);
  } finally { await ui.close(); }
});

it("does not show or retry an old failed bubble in a replacement generation", async () => {
  const ui=client();
  ui.resolveView(liveView("initial"));
  ui.send.mockRejectedValueOnce(new Error("disconnected"));
  try {
    await ui.open();
    await act(async () => {ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click(); await vi.waitFor(()=>expect(ui.send).toHaveBeenCalledOnce());});
    expect(ui.host.querySelector(".mintbot-user-row button")?.textContent).toBe(uiText("ui.ChatPanel.retry"));
    ui.view.mockResolvedValue(liveView("replacement"));
    await act(async () => ui.refresh());
    expect(ui.host.querySelector(".mintbot-user-row")).toBeNull();
    expect(ui.send).toHaveBeenCalledTimes(1);
  } finally { await ui.close(); }
});

it("opens the local copy offline without querying or submitting to the host", async () => {
  const ui = client("offline");
  try {
    await ui.open();
    expect(ui.host.querySelector('[role="log"]')?.textContent).toContain("本机已同步的记录");
    expect(ui.host.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(true);
    const settings = ui.host.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("ui.MintBot.settings")}"]`)!;
    expect(settings.disabled).toBe(false);
    await act(async () => settings.click());
    const devices = [...ui.host.querySelectorAll<HTMLButtonElement>(".mintbot-settings-nav button")]
      .find(button => button.textContent === uiText("settings.workspace.host"));
    await act(async () => devices!.click());
    const toggle = ui.host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.operateDevice")}"]`)!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const project = ui.host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.operateProject")}"]`)!;
    expect(project.getAttribute("aria-checked")).toBe("true");
    expect(ui.host.querySelector(".mintbot-device-settings details")).toBeNull();
    await act(async () => project.click());
    expect(ui.deviceSettings).toHaveBeenCalledWith({ action: "manage-projects", enabled: false, instanceId, deviceId });
    expect(ui.view).not.toHaveBeenCalled();
    expect(ui.send).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});

it("chooses an independent 2D portrait from a chat row, without changing the desktop character", async () => {
  const ui=client("connected",false);
  const fixture=avatarFixture(),saveAppearance=vi.fn();
  Object.assign(window.electronAPI.mintBot,{...fixture,saveAppearance});
  try{
    await ui.open();
    await act(async()=>ui.resolveView({...liveView("initial"),profile:{...profile,style:"teacher"},
      messages:[{role:"assistant",ref:"initial:reply",text:"ok",timestamp:1}]}));
    const chatAvatar=ui.host.querySelector<HTMLButtonElement>(".mintbot-chat-avatar")!;
    expect(chatAvatar.querySelector<HTMLElement>(".mintbot-avatar")?.style.backgroundImage).toContain("/maid-open.svg");
    expect(chatAvatar.querySelector("canvas")).toBeNull();
    await act(async()=>chatAvatar.click());
    const picker=document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(picker.querySelectorAll(".mintbot-appearance-grid button")).toHaveLength(12);
    expect(picker.querySelectorAll(".mintbot-line-portrait")).toHaveLength(6);
    expect([...picker.querySelectorAll<HTMLElement>(".mintbot-appearance-grid .mintbot-avatar:not(.mintbot-line-portrait)")]
      .every(node=>node.style.backgroundImage.includes(`/chat/${node.dataset.avatar==="catgirl"?"cat":node.dataset.avatar}.png`))).toBe(true);
    expect(picker.querySelector("canvas")).toBeNull();
    await act(async()=>picker.querySelector<HTMLElement>('[data-avatar="builder"]')!.closest("button")!.click());
    expect(fixture.chatAvatar.edit).toHaveBeenCalledExactlyOnceWith({kind:"select",selected:"builder"});
    expect(chatAvatar.querySelector<HTMLElement>(".mintbot-avatar")?.style.backgroundImage).toContain("/chat/builder.png");
    const changeAvatar=[...ui.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(button=>button.textContent===uiText("collaboration.changeAvatar"))!;
    await act(async()=>changeAvatar.click());
    const vector=document.querySelector<HTMLElement>('[role="dialog"] .mintbot-line-portrait[data-avatar="builder"]')!;
    await act(async()=>vector.closest("button")!.click());
    expect(fixture.chatAvatar.edit).toHaveBeenLastCalledWith({kind:"select",selected:"builder",variant:"svg"});
    expect(chatAvatar.querySelector<HTMLElement>(".mintbot-line-portrait")?.style.backgroundImage).toContain("/builder-open.svg");
    expect(saveAppearance).not.toHaveBeenCalled();
    expect(ui.send).not.toHaveBeenCalled();
  }finally{await ui.close();}
});

it("keeps local appearance available and explains host settings on a chat-only device", async () => {
  const ui = client("connected", false);
  try {
    await ui.open();
    await act(async () => ui.resolveView(liveView("initial", "已连接")));
    await act(async () => ui.host.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("ui.MintBot.settings")}"]`)!.click());
    expect(ui.host.querySelector<HTMLInputElement>("#mintbot-settings-name")?.readOnly).toBe(true);
    expect([...ui.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(b=>b.textContent===uiText("collaboration.changeAvatar"))?.disabled).toBe(false);
    const models = [...ui.host.querySelectorAll<HTMLButtonElement>(".mintbot-settings-nav button")]
      .find(button => button.textContent === uiText("mintbot.settingsSection.models"));
    await act(async () => models!.click());
    expect(ui.host.textContent).toContain(uiText("mintbot.settingsNeedsManager"));
  } finally { await ui.close(); }
});

it("offers a jump back to the latest MiBo message only while reading older history", async () => {
  const fixture = client();
  try {
    await fixture.open();
    await act(async () => fixture.resolveView(liveView("initial", "旧消息", "最新消息")));
    const list = fixture.host.querySelector<HTMLDivElement>(".mintbot-messages")!;
    Object.defineProperties(list, { scrollHeight: { value: 1_000 }, clientHeight: { value: 300 } });
    let position = 700;
    Object.defineProperty(list, "scrollTop", {
      get: () => position,
      set: (value: number) => { position = Math.min(value, 700); },
    });
    const jump = () => fixture.host.querySelector<HTMLButtonElement>(`[aria-label="${uiText("ui.MintBot.jumpToLatest")}"]`);
    await act(async () => { list.dispatchEvent(new Event("scroll")); });
    expect(jump()).toBeNull();

    await act(async () => {
      position = 320;
      list.dispatchEvent(new Event("scroll"));
    });
    expect(jump()).not.toBeNull();
    expect(position).toBe(320);
    await act(async () => jump()!.click());
    expect(position).toBe(700);
    expect(jump()).toBeNull();
  } finally {
    await fixture.close();
  }
});

it("shows returned file cards only on the corresponding MiBo reply",async()=>{
  const page=client("connected",true);
  const delivered={id:"file",path:"returned-windows.txt"};
  const request={ref:"request",role:"user" as const,text:"发我文件",requestId:"request",timestamp:1,attachedFileNames:["参考.md"]};
  try{
    await page.open();
    const pending=liveView("initial");
    // Older hosts can temporarily put the receipt on the user line.
    pending.messages=[{...request,files:[delivered]}];
    await act(async()=>page.resolveView(pending));
    expect(page.host.querySelector(".mintbot-user-row")?.textContent).toContain("参考.md");
    expect(page.host.querySelector(".mintbot-user-row")?.textContent).not.toContain(delivered.path);
    const completed=liveView("initial");
    completed.messages=[request,{role:"assistant",ref:"reply",text:"文件在这里。",replyToRequestId:request.requestId,timestamp:2,files:[delivered]}];
    await act(async()=>{page.view.mockResolvedValue(completed);page.refresh();});
    expect(page.host.querySelector(".mintbot-user-row")?.textContent).not.toContain(delivered.path);
    expect(page.host.querySelector(".mintbot-reply[data-message-ref='reply']")?.textContent).toContain(delivered.path);
  }finally{await page.close();}
});

it("keeps the same normal composer and all written results visible during a call",async()=>{
  const listeners=new Set<(state:VoiceCallState)=>void>();
  const callId="33333333-3333-4333-8333-333333333333";
  const audio:MintBotVoiceAlpha={available:async()=>true,start:()=>new Promise(()=>{}),stop:async()=>{},
    subscribe:fn=>{listeners.add(fn);return ()=>{listeners.delete(fn);};},rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},
    settings:async()=>({provider:"openai",scope:"local",configured:true,voice:"default"}),
    saveSettings:async()=>({provider:"openai",scope:"local",configured:true,voice:"default"}),
    calls:async()=>[],details:async()=>undefined,
  };
  const page=client("connected",true,audio);
  const voiceButton=()=>[...page.host.querySelectorAll("button")].find(b=>/发给通话|Send to call/.test(b.textContent??""));
  const event=(phase:VoiceCallState["phase"])=>act(async()=>{
    for(const listener of listeners)listener({id:callId,phase,heard:"unknown",fragments:[]});
  });
  try{
    await page.open();
    await act(async()=>page.resolveView(liveView("initial")));
    expect(voiceButton()).toBeUndefined();
    await act(async()=>page.host.querySelector<HTMLButtonElement>(".mintbot-voice-toolbar-button")!.click());
    await event("connected");
    expect(voiceButton()).toBeUndefined();
    await act(async()=>page.host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    const requestId=page.send.mock.calls[0]![1]!;
    expect(page.send).toHaveBeenCalledWith(draft,requestId,expect.anything(),[],expect.objectContaining({generation:"initial"}));

    const withReplies=liveView("initial");
    withReplies.messages=[sentMessage(requestId),{ref:"voice",role:"assistant",text:"Call answer",replyToRequestId:requestId,timestamp:3},
      {ref:"normal",role:"assistant",text:"Normal chat",replyToRequestId:"normal-request",timestamp:4},
      {ref:"file",role:"assistant",text:"File delivery",replyToRequestId:requestId,timestamp:5,files:[{id:"file",path:"report.md"}]}];
    await act(async()=>{page.view.mockResolvedValue(withReplies);page.refresh();});
    expect(page.send.mock.calls[0]![4]).not.toHaveProperty("voiceCallId");
    expect(page.host.querySelector("details.mintbot-voice-reply-folded")).toBeNull();
    expect(page.host.textContent).toContain("Call answer");
    expect(page.host.textContent).toContain("Normal chat");
    expect(page.host.textContent).toContain("report.md");
    await event("finishing");
    expect(voiceButton()).toBeUndefined();
    expect(page.host.querySelector("details.mintbot-voice-reply-folded")).toBeNull();
    expect(page.host.querySelector(".mintbot-reply-bubble")?.textContent).toContain("Call answer");
  }finally{await page.close();}
});

it.each(["local","remote"] as const)("places the saved %s host call card after in-call messages and updates it in place", async mode => {
  let listener: (state: VoiceCallState) => void = () => {};
  let card: Awaited<ReturnType<MintBotVoiceAlpha["calls"]>>[number] | undefined;
  const voice: MintBotVoiceAlpha = {
    settings: async () => ({ provider: "openai", scope: "local", configured: true, voice: "default" }),
    saveSettings: async () => ({ provider: "openai", scope: "local", configured: true, voice: "default" }),
    available: async () => true,
    calls: async () => card ? [card] : [],
    details: async () => undefined,
    start: async () => ({id:"call",provider:"openai"}),
    stop: async () => {},
    subscribe: cb => { listener = cb; return () => {}; },
    rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},
  };
  const page = client("connected", mode==="local", voice, mode);
  const between = "MiBo 在通话中写的消息";
  try {
    await page.open();
    const view = liveView("initial");
    view.messages = [{ ref: "during", role: "assistant", text: between, timestamp: 2000 }];
    await act(async () => page.resolveView(view));
    expect(page.host.querySelector(".mintbot-voice-card")).toBeNull();
    const log = page.host.querySelector<HTMLDivElement>(".mintbot-messages")!;
    let height = 600, top = 300;
    Object.defineProperties(log, {
      clientHeight: {get:()=>300},
      scrollHeight: {get:()=>height},
      scrollTop: {get:()=>top,set:(value:number)=>{top=Math.max(0,Math.min(value,height-300));}},
    });
    const scroll = () => log.dispatchEvent(new Event("scroll"));
    await act(async () => {scroll();});
    card = { id: "call", started: 1000, endedAt: 3000, completed: true, complete: false, summary: "通话摘录", count: 1 };
    await act(async () => {
      // The renderer refreshes immediately when the host announces the saved transcript.
      height = 825;
      listener({ id: "call", phase: "ended", fragments: [], heard: "unknown" });
      page.refresh();
    });
    expect(top).toBe(525);
    const thread = page.host.querySelector(".mintbot-thread")!;
    expect(thread.textContent).toContain("通话摘录");
    expect(thread.textContent!.indexOf(between)).toBeLessThan(thread.textContent!.indexOf("通话摘录"));
    // A queued layout scroll may arrive before the resize observer notification.
    await act(async () => {height=1000;scroll();});
    expect(top).toBe(700);
    // A genuine upward scroll suspends following even if the card grows again.
    await act(async () => {top=405;scroll();});
    card = { ...card, summary: "生成的摘要", generated: true };
    await act(async () => {height=1100;page.refresh();});
    expect(top).toBe(405);
    expect(log.dataset.followLatest).toBe("false");
    expect(thread.querySelectorAll(".mintbot-voice-card")).toHaveLength(1);
    expect(thread.textContent!.indexOf(between)).toBeLessThan(thread.textContent!.indexOf("生成的摘要"));
    await act(async () => {top=800;scroll();});
    expect(log.dataset.followLatest).toBe("true");
  } finally { await page.close(); }
});

it("animates only the freshly sent local MiBo row, follows a live host reply and yields to manual scroll", async () => {
  const ui = client();
  ui.resolveView(liveView("initial", "Existing conversation"));
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  const entrance = vi.fn(), received = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: function(this: HTMLElement) {
      if (this.classList.contains("mintbot-user-row")) entrance(this);
      if(this.dataset.messageRef) received(this);
      return {cancel() {}, finished: Promise.resolve()} as unknown as Animation;
    },
  });
  let next=0, now=0;
  const frames = new Map<number, FrameRequestCallback>();
  const raf=vi.spyOn(globalThis,"requestAnimationFrame").mockImplementation(fn=>{frames.set(++next,fn);return next;});
  const cancel=vi.spyOn(globalThis,"cancelAnimationFrame").mockImplementation(id=>{frames.delete(id);});
  const step=()=>act(async()=>{
    now+=16; const pending=[...frames.values()]; frames.clear(); for(const fn of pending) fn(now);
  });
  try {
    await ui.open();
    expect(entrance).not.toHaveBeenCalled();
    const log=ui.host.querySelector<HTMLDivElement>(".mintbot-messages")!;
    let height=600, top=300;
    Object.defineProperties(log,{
      clientHeight:{get:()=>300}, scrollHeight:{get:()=>height},
      scrollTop:{get:()=>top,set:(n:number)=>{top=Math.max(0,Math.min(n,height-300));}},
    });
    await act(async()=>ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    expect(ui.send).toHaveBeenCalledOnce();
    expect(top).toBe(300);
    await step(); await step();
    expect(entrance).toHaveBeenCalledTimes(1);
    for(let i=0;i<12;i++) await step();
    const id=ui.send.mock.calls[0]![1]!;
    // The real host acknowledgement replaces the optimistic row, never replays its entrance.
    const reply = {role:"assistant",ref:"new-answer",text:"Complete host answer",timestamp:3,replyToRequestId:id} as const;
    const confirmed={...liveView("initial","Existing conversation"),messages:[sentMessage(id)]};
    ui.view.mockResolvedValue(confirmed);
    await act(async()=>ui.refresh());
    expect(entrance).toHaveBeenCalledTimes(1);
    height=720;
    ui.view.mockResolvedValue({...confirmed,messages:[...confirmed.messages,reply]});
    await act(async()=>ui.refresh());
    // The complete host message is immediately present, but its timeline position is eased.
    expect(ui.host.textContent).toContain(reply.text);
    expect(top).toBe(300);
    await step(); await step();
    expect(received).toHaveBeenCalledTimes(1);
    expect(top).toBeGreaterThan(300);
    expect(top).toBeLessThan(420);
    await act(async()=>{
      log.dispatchEvent(new WheelEvent("wheel",{deltaY:-32,bubbles:true}));
      top=270;
      log.dispatchEvent(new Event("scroll"));
    });
    await step();
    expect(top).toBe(270);
    expect(log.dataset.followLatest).toBe("false");
    await act(async()=>ui.host.querySelector<HTMLButtonElement>(".mintbot-compose .new-msg-bubble")!.click());
    expect(top).toBe(420);
    expect(log.dataset.followLatest).toBe("true");
    expect(entrance).toHaveBeenCalledTimes(1);
  } finally {
    await ui.close();
    raf.mockRestore(); cancel.mockRestore();
    if(original)Object.defineProperty(HTMLElement.prototype,"animate",original);
    else Reflect.deleteProperty(HTMLElement.prototype,"animate");
  }
});

it("reserves the changing floating composer height without dragging a reader back to the latest message", async () => {
  let notifyComposer: (() => void) | undefined;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      if (target.classList.contains("mintbot-compose")) {
        notifyComposer = () => this.callback([], this as unknown as ResizeObserver);
      }
    }
    unobserve() {}
    disconnect() {}
  });
  const page = client();
  try {
    await page.open();
    await act(async () => page.resolveView(liveView("initial", "first", "second")));
    const log = page.host.querySelector<HTMLDivElement>(".mintbot-messages")!;
    const compose = page.host.querySelector<HTMLDivElement>(".mintbot-compose")!;
    let composerHeight = 66, top = 300, historyHeight = 600;
    const card = page.host.querySelector<HTMLElement>(".mintbot-card")!;
    card.style.borderTopLeftRadius="22px";
    vi.spyOn(log, "getBoundingClientRect").mockImplementation(() => new DOMRect(0,0,400,400));
    vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => new DOMRect(0,400-composerHeight,400,composerHeight-22));
    vi.spyOn(compose, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 300, 400, composerHeight));
    Object.defineProperties(log, {
      clientHeight: {get: () => 300},
      scrollHeight: {get: () => historyHeight + Number.parseFloat(log.style.getPropertyValue("--mintbot-composer-clearance") || "0")},
      scrollTop: {get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, log.scrollHeight - log.clientHeight)); }},
    });
    expect(notifyComposer).toBeTypeOf("function");
    await act(async () => notifyComposer!());
    expect(log.style.getPropertyValue("--mintbot-composer-clearance")).toBe("66px");
    expect(Number.parseFloat(log.style.getPropertyValue("--chat-fade-start"))).toBeCloseTo(334-22*2/3);
    expect(log.style.getPropertyValue("--chat-fade-edge")).toBe("334px");
    expect(log.style.getPropertyValue("--chat-fade-end")).toBe("356px");
    expect(top).toBe(366);
    // An attachment or multiline input grows the real composer.
    composerHeight = 113.2;
    await act(async () => notifyComposer!());
    expect(log.style.getPropertyValue("--mintbot-composer-clearance")).toBe("114px");
    expect(Number.parseFloat(log.style.getPropertyValue("--chat-fade-end")) -
      Number.parseFloat(log.style.getPropertyValue("--chat-fade-edge"))).toBe(22);
    expect(top).toBe(414);
    // Reading older content is not interrupted by a later composer resize.
    await act(async () => { top = 103; log.dispatchEvent(new Event("scroll")); });
    expect(log.dataset.followLatest).toBe("false");
    composerHeight = 58;
    historyHeight = 690;
    await act(async () => notifyComposer!());
    expect(log.style.getPropertyValue("--mintbot-composer-clearance")).toBe("58px");
    expect(top).toBe(103);
    // A hidden tab reports zero geometry: retain prior clearance.
    composerHeight = 0;
    await act(async () => notifyComposer!());
    expect(log.style.getPropertyValue("--mintbot-composer-clearance")).toBe("58px");
    expect(top).toBe(103);
    // The existing jump button resumes follow and makes the last message visible.
    const jump = page.host.querySelector<HTMLButtonElement>(".mintbot-compose .new-msg-bubble")!;
    await act(async () => jump.click());
    expect(top).toBe(448);
    expect(log.dataset.followLatest).toBe("true");
  } finally {
    await page.close();
  }
});

it("uses the shell sidebar for navigation without a second Back control in the embedded chat",async()=>{
  const ui=client();
  try{
    ui.resolveView(liveView("initial"));
    await ui.open(true);
    const header=ui.host.querySelector(".mintbot-header")!;
    expect(header).not.toBeNull();
    expect(header.textContent).not.toMatch(/返回工作区|Back to workspace/i);
    expect(header.querySelector('[aria-label="'+uiText("ui.MintBot.settings")+'"]')).toBeNull();
    // Owner-designed list + robot. It is not the standard Bot or ListTodo glyph.
    const tasks = header.querySelector('[aria-label="'+uiText("ui.MintBot.tasks")+'"] svg')!;
    expect(tasks.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(tasks.querySelector("g")?.getAttribute("stroke-width")).toBe("1.5");
    expect([...tasks.querySelectorAll("path")].map(p => p.getAttribute("d"))).toEqual([
      "M3 5h18", "M3 12h5", "M3 19h5", "M16.5 12V8.5H14", "M10.5 15.75H12", "M21 15.75h1.5", "M15 15v1.5", "M18 15v1.5",
    ]);
    const face = tasks.querySelector("g rect")!;
    expect(["x", "y", "width", "height", "rx"].map(a => face.getAttribute(a))).toEqual(["12", "12", "9", "7.5", "1.5"]);
  }finally{await ui.close();}
});

it("keeps send available while the same capable host turn is working, without an implicit stop", async () => {
  const ui = client();
  ui.resolveView({ ...liveView("initial"), busy: true, turnId: "old-work", supportsContinuousChat: true });
  try {
    await ui.open();
    const input = ui.host.querySelector<HTMLTextAreaElement>("textarea")!;
    const send = () => ui.host.querySelector<HTMLButtonElement>(".send-btn")!;
    expect(ui.host.querySelector(".stop-btn")).toBeNull();
    expect(ui.host.querySelector(".mintbot-card .glow-canvas")).not.toBeNull();
    expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(ui.stopReply).not.toHaveBeenCalled();
    expect(send().disabled).toBe(false);
    await act(async () => send().click());
    await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "结果改成一句话");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(send().disabled).toBe(false);
    await act(async () => send().click());
    await vi.waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2));
    expect(ui.send.mock.calls.map(([text]) => text)).toEqual([draft, "结果改成一句话"]);
    expect(ui.send.mock.calls[0]?.[1]).not.toBe(ui.send.mock.calls[1]?.[1]);
    expect(ui.stopReply).not.toHaveBeenCalled();
    expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
  } finally { await ui.close(); }
});

it("does not present durable queued input as actively generating on a capable host", async () => {
  const ui = client();
  ui.resolveView({ ...liveView("initial"), busy: true, supportsContinuousChat: true });
  try {
    await ui.open();
    const statuses = () => [...ui.host.querySelectorAll('[role="status"]')].map(el => el.textContent);
    expect(statuses()).not.toContain(uiText("ui.MintBot.state.queued"));
    expect(ui.host.querySelector(".mintbot-foreground-status")).toBeNull();
    ui.view.mockResolvedValue({ ...liveView("initial"), busy: true, turnId: "running", supportsContinuousChat: true });
    await act(async () => ui.refresh());
    expect(statuses()).not.toContain(uiText("ui.MintBot.state.queued"));
    expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
  } finally { await ui.close(); }
});

it("keeps queued messages silent while the earlier reply continues", async () => {
  const ui = client();
  const first = sentMessage("first", "核对原来的文件");
  const next = sentMessage("next", "然后给我一个摘要");
  const base: MintBotView = { ...liveView("initial"), messages: [first, next],
    busy: true, turnId: "first", supportsContinuousChat: true, queuedRequestIds: ["next"] };
  ui.resolveView(base);
  try {
    await ui.open();
    const row = (message: MintBotChatMessage) => ui.host.querySelector(`[data-message-ref="${message.ref}"]`)!;
    const statuses = (message: MintBotChatMessage) => [...row(message).querySelectorAll('[role="status"]')].map(s => s.textContent);
    expect(statuses(first)).not.toContain(uiText("ui.MintBot.state.queued"));
    expect(statuses(next)).not.toContain(uiText("ui.MintBot.state.queued"));
    expect(statuses(next)).not.toContain(uiText("mintbot.messageRead"));
    expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
    expect(ui.stopReply).not.toHaveBeenCalled();
    ui.view.mockResolvedValue({ ...base, turnId: "next", queuedRequestIds: [] });
    await act(async () => ui.refresh());
    expect(statuses(next)).not.toContain(uiText("ui.MintBot.state.queued"));
    expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
  } finally { await ui.close(); }
});

it("retains the previous stop control until the connected host advertises support", async () => {
  const ui = client();
  ui.resolveView({ ...liveView("initial"), busy: true, turnId: "legacy-turn" });
  try {
    await ui.open();
    const legacyStop = ui.host.querySelector<HTMLButtonElement>(".stop-btn")!;
    expect(legacyStop).not.toBeNull();
    expect(ui.host.querySelector(".send-btn")).toBeNull();
    await act(async () => legacyStop.click());
    expect(ui.stopReply).toHaveBeenCalledWith("legacy-turn");
  } finally { await ui.close(); }
});

it("distinguishes delivery from the host actually working, including simultaneous states",async()=>{
  const ui=client();ui.resolveView(liveView("initial"));let accept!:()=>void;
  ui.send.mockImplementationOnce(()=>new Promise(resolve=>{accept=()=>resolve("accepted");}));
  try {
    await ui.open();
    await act(async()=>{ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click();await vi.waitFor(()=>expect(ui.send).toHaveBeenCalledOnce());});
    const sending=()=>Array.from(ui.host.querySelectorAll('.mintbot-user-row [role="status"]')).find(el=>el.textContent===uiText("mintbot.sendingMessage"));
    expect(sending()).toBeDefined();expect(ui.host.querySelector(".mintbot-foreground-status")).toBeNull();
    ui.view.mockResolvedValue({...liveView("initial"),busy:true,turnId:"foreground"});await act(async()=>ui.refresh());
    expect(sending()).toBeDefined();expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
    await act(async()=>accept());expect(ui.host.querySelector(".mintbot-foreground-status")).not.toBeNull();
    ui.view.mockResolvedValue(liveView("initial"));await act(async()=>ui.refresh());
    expect(ui.host.querySelector(".mintbot-foreground-status")).toBeNull();
  }finally{await ui.close();}
});

it("keeps a history refresh failure in the connection area outside the composer, and clears it on recovery",async()=>{
  const ui=client();ui.resolveView(liveView("initial"));
  try {
    await ui.open();
    ui.view.mockRejectedValueOnce(new Error("fixture sync failed"));await act(async()=>ui.refresh());
    expect(ui.host.querySelector('.mintbot-link-hint[role="alert"]')?.textContent).toBe(appText("fixture sync failed"));
    expect(ui.host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    await act(async()=>ui.refresh());
    expect(ui.host.querySelector('.mintbot-link-hint[role="alert"]')).toBeNull();
  }finally{await ui.close();}
});

it("adds, replaces and removes a reply reaction through the same capability-gated toolbar", async()=>{
  const c=client();
  const item:MintBotChatMessage={ref:"initial:reply-a",role:"assistant",text:"核对好了",timestamp:2};
  const result:MintBotView={...liveView("initial","原问题"),supportsMessageReply:true,supportsUserReactions:true,
    messages:[...liveView("initial","原问题").messages,item]};
  const save=vi.fn<MintBotApi["setUserReaction"]>().mockImplementation(async({emoji})=>{
    item.userReaction=emoji??undefined;return true;
  });
  window.electronAPI.mintBot.setUserReaction=save;
  try{
    await c.open();await act(async()=>c.resolveView(result));
    const trigger=c.host.querySelector<HTMLButtonElement>('.mibo-reaction-trigger')!;
    expect(trigger.previousElementSibling?.classList.contains("mintbot-quote-action")).toBe(true);
    expect(c.host.querySelectorAll(".mibo-reaction-trigger")).toHaveLength(1);
    const picker=()=>document.querySelector('[role="dialog"][aria-label="'+uiText("mibo.reaction.add")+'"]')!;
    await act(async()=>trigger.click());
    expect(picker().querySelectorAll(".mibo-reaction-option")).toHaveLength(6);
    await act(async()=>picker().querySelector<HTMLButtonElement>(".mibo-reaction-option")!.click());
    expect(save).toHaveBeenLastCalledWith({generation:"initial",ref:item.ref,emoji:"❤️"});
    expect(c.host.querySelector(".mintbot-reply-bubble > .mibo-own-reaction")?.textContent).toBe("❤️");
    await act(async()=>trigger.click());
    await act(async()=>picker().querySelector<HTMLButtonElement>(".mibo-reaction-more")!.click());
    const search=picker().querySelector<HTMLInputElement>("input")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(search,"猫");
      search.dispatchEvent(new Event("input",{bubbles:true}));
    });
    expect([...picker().querySelectorAll(".mibo-reaction-option")].map(x=>x.textContent)).toEqual(["🐱"]);
    await act(async()=>picker().querySelector<HTMLButtonElement>(".mibo-reaction-option")!.click());
    expect(save).toHaveBeenLastCalledWith({generation:"initial",ref:item.ref,emoji:"🐱"});
    await act(async()=>c.host.querySelector<HTMLButtonElement>(".mibo-own-reaction button")!.click());
    expect(save).toHaveBeenLastCalledWith({generation:"initial",ref:item.ref,emoji:null});
    expect(c.host.querySelector(".mibo-own-reaction")).toBeNull();
  }finally{await c.close();}
});

it("keeps the shared composer glow after a visible intermediate reply and removes it at the end of the main turn",async()=>{
  const ui=client();
  const partial:MintBotView={...liveView("initial","查询时间"),busy:true,turnId:"self",supportsContinuousChat:true,messages:[
    ...liveView("initial","查询时间").messages,{ref:"initial:stage",role:"assistant",text:"已经找到一条线索。",timestamp:2},
  ]};
  ui.resolveView(partial);
  try{
    await ui.open();
    expect(ui.host.textContent).toContain("已经找到一条线索。");
    expect(ui.host.querySelector(".mintbot-card .glow-canvas")).not.toBeNull();
    expect(ui.host.querySelector(".mintbot-waiting")).toBeNull();
    ui.view.mockResolvedValue({...partial,turnId:undefined,queuedRequestIds:["other"]});
    await act(async()=>ui.refresh());
    expect(ui.host.textContent).toContain("已经找到一条线索。");
    expect(ui.host.querySelector(".mintbot-card .glow-canvas")).toBeNull();
  }finally{await ui.close();}
});

it("offers independent MiBo glow settings in MiBo and leaves the project effect unchanged",async()=>{
  const ui=client(),before=useSettingsStore.getState();
  let persisted:unknown,acceptWrites=false;
  const save=vi.fn(async(_key:string,value:unknown)=>{if(acceptWrites)persisted=structuredClone(value);});
  Object.assign(window.electronAPI,{settings:{set:save,get:async()=>({
    miboComposerGlow:persisted,glowEffect:"off",glowColorMode:"solid",glowColorLight:"#111111",
  })}});
  useSettingsStore.setState({miboComposerGlow:DEFAULT_MIBO_COMPOSER_GLOW,glowEffect:"off",glowColorMode:"solid",glowColorLight:"#111111"});
  ui.resolveView({...liveView("initial"),busy:true,turnId:"foreground",supportsContinuousChat:true});
  try{
    await ui.open();
    expect(ui.host.querySelector(".mintbot-card .glow-canvas")).not.toBeNull();
    await act(async()=>ui.host.querySelector<HTMLButtonElement>('[aria-label="'+uiText("ui.MintBot.settings")+'"]')!.click());
    const toggleSelector='[role="switch"][aria-label="'+uiText("mibo.glow.title")+'"]';
    expect(ui.host.querySelector(toggleSelector)).toBeNull();
    const glowTab=[...ui.host.querySelectorAll<HTMLButtonElement>(".mintbot-settings-nav button")]
      .find(button=>button.textContent===uiText("mintbot.settingsSection.glow"))!;
    await act(async()=>glowTab.click());
    const saveButton=[...ui.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(button=>button.textContent===uiText("ui.MintBot.save"))!;
    expect(saveButton.disabled).toBe(true);
    const commit=async()=>act(async()=>saveButton.click());
    const toggle=ui.host.querySelector<HTMLButtonElement>(toggleSelector)!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const defaultGroup=ui.host.querySelector<HTMLElement>(`[data-glow-group="${MIBO_DEFAULT_GLOW_GROUP}"]`)!;
    expect(defaultGroup.textContent).toBe(uiText("ui.AgentTemplateSettings.default"));
    expect(defaultGroup.querySelector("button")).toBeNull();
    const single=[...ui.host.querySelectorAll("button")].find(node=>node.textContent===uiText("ui.AppearanceTab.singleColor"))!;
    await act(async()=>single.click());
    expect(saveButton.disabled).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(ui.host.querySelector('[aria-label="'+uiText("ui.ColorPicker.chooseColor")+'"]')).not.toBeNull();
    const multi=[...ui.host.querySelectorAll("button")].find(node=>node.textContent===uiText("ui.AppearanceTab.multipleColors"))!;
    await act(async()=>multi.click());
    const gray=ui.host.querySelector<HTMLElement>(`[data-glow-group="${MIBO_PROJECT_GRAY_GLOW_GROUP.id}"]`)!;
    expect(gray.textContent).toContain(uiText("mibo.glow.presetOne"));
    await act(async()=>gray.click());
    expect(ui.host.querySelectorAll("[data-cidx]")).toHaveLength(3);
    await commit(); // Older main process acknowledges, but does not persist.
    expect(ui.host.querySelector('[role="alert"]')?.textContent).toContain(uiText("mibo.glow.saveNotPersisted"));
    expect(ui.host.querySelectorAll("[data-cidx]")).toHaveLength(3);
    expect(useSettingsStore.getState().miboComposerGlow).toEqual(DEFAULT_MIBO_COMPOSER_GLOW);
    acceptWrites=true;
    await commit();
    expect(save).toHaveBeenLastCalledWith("miboComposerGlow",{enabled:true,effect:"orbit",colorMode:"multi",activeId:MIBO_PROJECT_GRAY_GLOW_GROUP.id});
    expect(saveButton.disabled).toBe(true);
    await act(async()=>useSettingsStore.getState().loadFromElectron());
    await act(async()=>[...ui.host.querySelectorAll<HTMLButtonElement>(".mintbot-settings-nav button")][0]!.click());
    await act(async()=>glowTab.click());
    expect(ui.host.querySelectorAll("[data-cidx]")).toHaveLength(3);
    await act(async()=>ui.host.querySelector<HTMLButtonElement>(`[data-glow-group="${MIBO_PROJECT_GRAY_GLOW_GROUP.id}"] button`)!.click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(ui.host.querySelector(`[data-glow-group="${MIBO_PROJECT_GRAY_GLOW_GROUP.id}"]`)).toBeNull();
    const addGroup=[...ui.host.querySelectorAll("button")].find(node=>node.textContent===uiText("ui.StepComponents.add"))!;
    await act(async()=>addGroup.click());
    const addColor=[...ui.host.querySelectorAll("button")].find(node=>node.textContent==="+")!;
    await act(async()=>addColor.click());await act(async()=>addColor.click());
    await act(async()=>ui.host.querySelector<HTMLButtonElement>(toggleSelector)!.click());
    await act(async()=>[...ui.host.querySelectorAll<HTMLButtonElement>("button")]
      .find(button=>button.textContent===uiText("ui.MintBot.save"))!.click());
    const custom=useSettingsStore.getState().miboComposerGlow;
    expect(custom.groups?.find(group=>group.id===custom.activeId)?.colors).toHaveLength(2);
    expect(custom.enabled).toBe(false);
    expect(save).toHaveBeenLastCalledWith("miboComposerGlow",custom);
    expect(useSettingsStore.getState()).toMatchObject({glowEffect:"off",glowColorMode:"solid",glowColorLight:"#111111"});
    await act(async()=>ui.host.querySelector<HTMLButtonElement>(".mintbot-settings-back")!.click());
    expect(ui.host.querySelector(".mintbot-card .glow-canvas")).toBeNull();
  }finally{await ui.close();useSettingsStore.setState({miboComposerGlow:before.miboComposerGlow,glowEffect:before.glowEffect,
      glowColorMode:before.glowColorMode,glowColorLight:before.glowColorLight});}
});

it("renders a local channel shortcut only for assistant replies and sends no chat contents to settings", async () => {
  const { onOpenMiBoSettings } = await import("../lib/settings-navigation");
  const navigate = vi.fn();
  const stop = onOpenMiBoSettings(navigate);
  const c = client();
  try {
    await c.open(true);
    const text = "private text [review](mibo://connections/weixin/clear)";
    const view = liveView("initial", text);
    view.messages.push({ ref: "initial:1", role: "assistant", text, timestamp: 2 });
    await act(async () => c.resolveView(view));
    const actions = Array.from(c.host.querySelectorAll("button")).filter(button =>
      button.textContent === uiText("mintbot.connections.review", { name: uiText("mintbot.connections.weixin") }));
    expect(actions).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => actions[0]!.click());
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ section: "connections", chooseStyle: false,
      connection: { id: "weixin", clear: true } });
    expect(c.send).not.toHaveBeenCalled();
  } finally { stop(); await c.close(); }
});

it("keeps the desktop composer hint generic without loading a nickname or showing a temporary visibility button",async()=>{
  const ui=client();
  const focus=vi.spyOn(document,"hasFocus").mockReturnValue(true);
  const get=vi.fn(async()=>({settings:{privateName:"LocalNickname",habits:["playful"]}}));
  Object.assign(window.electronAPI.mintBot,{personaSettings:get,markRead:async()=>true});
  ui.resolveView(liveView("initial"));
  try{
    await ui.open();
    const composer=ui.host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(composer.placeholder).toBe(uiText("ui.MintBot.placeholder",{name:profile.name}));
    expect(composer.value).toBe(draft);
    expect(ui.host.querySelector(".mintbot-header-actions :is(.lucide-eye,.lucide-eye-off)")).toBeNull();
    expect(get).not.toHaveBeenCalled();
    await act(async()=>composer.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    expect(ui.send).toHaveBeenCalledOnce();
    expect(ui.send.mock.calls[0]?.[0]).toBe(draft);
    expect(get).not.toHaveBeenCalled();
  }finally{focus.mockRestore();await ui.close();}
});

it("recovers the reply on its sending desktop when the final push is missing, without resending or idle polling", async () => {
  vi.useFakeTimers();
  const ui = client();
  window.electronAPI.mintBot.markRead = vi.fn(async () => true);
  try {
    await ui.open();
    await act(async () => ui.resolveView(liveView("initial")));
    await act(async () => ui.host.querySelector<HTMLButtonElement>(".send-btn")!.click());
    await vi.waitFor(() => expect(ui.send).toHaveBeenCalledOnce());
    const id = ui.send.mock.calls[0]![1]!;
    const reply = { role: "assistant", text: "补回来自主机的回复", timestamp: 3, ref: "initial:answer", replyToRequestId: id } as const;
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [sentMessage(id), reply], replyCount: 1 });
    expect(ui.host.textContent).not.toContain(reply.text);
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(ui.host.textContent).toContain(reply.text);
    expect(ui.send).toHaveBeenCalledOnce();
    const count = ui.view.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(ui.view.mock.calls.length).toBe(count);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(ui.view.mock.calls.length).toBeGreaterThan(count);
  } finally { await ui.close(); }
}, 7_000);

it("renders live channel DMs and delivered responses with separate platform labels, hides both on disable",async()=>{
  const room=client();
  try {
    await room.open();
    const normal=liveView("initial","普通消息");
    const next={...normal,platformMessages:[
      {ref:"initial:platform/1/user",role:"user" as const,platform:"qq" as const,text:"QQ 里的问题",timestamp:2},
      {ref:"initial:platform/2/assistant",role:"assistant" as const,platform:"weixin" as const,text:"微信上的回复",issue:"平台回执超时，已保留原回复",timestamp:3},
    ]};
    await act(async()=>room.resolveView(next));
    const rows=Array.from(room.host.querySelectorAll<HTMLElement>("[data-message-ref]"));
    expect(rows.map(e=>e.dataset.messageRef)).toEqual(["initial:0","initial:platform/1/user","initial:platform/2/assistant"]);
    expect(rows[1]?.querySelector("small")?.textContent).toBe(uiText("mintbot.connections.qq"));
    expect(rows[2]?.querySelector("small")?.textContent).toBe(uiText("mintbot.connections.weixinBadge"));
    expect(rows[2]?.querySelector('[role="status"]')?.textContent).toBe(appText("平台回执超时，已保留原回复"));
    expect(rows[2]?.querySelector(".mintbot-reply-body")?.textContent?.trim()).toBe("微信上的回复");
    room.view.mockResolvedValue(normal);await act(async()=>room.refresh());
    expect(room.host.textContent).not.toContain("QQ 里的问题");
    expect(room.host.textContent).not.toContain("微信上的回复");
    expect(room.host.textContent).toContain("普通消息");
  } finally {await room.close();}
});

it("typesets both speakers' Markdown and formulas in the embedded MiBo chat without turning user markup into file actions", async () => {
  const c = client();
  try {
    const text = "## 推导\n\n> **结果**：$x^2$\n\n- 预算 $5 到 $10\n- [文档](https://example.org)\n\n`$literal$`\n\n|A|B|\n|-|-|\n|1|2|";
    const view = liveView("initial", text + "\n\n[本地](em-card:test.txt)", text);
    view.messages[1] = {...view.messages[1]!, role:"assistant"};
    await c.open(true);
    await act(async () => c.resolveView(view));
    for (const selector of [".mintbot-user-row", ".mintbot-reply"]) {
      const bubble = c.host.querySelector(selector);
      expect(bubble?.textContent).toContain("推导");
      expect(bubble?.querySelector("blockquote strong")?.textContent).toBe("结果");
      expect(bubble?.querySelector("math msup")).not.toBeNull();
      expect(bubble?.querySelector("li")?.textContent).toContain("$5 到 $10");
      expect(bubble?.querySelector("code")?.textContent).toBe("$literal$");
      expect(bubble?.querySelector("table td")?.textContent).toBe("1");
      expect(bubble?.querySelector('a[href="https://example.org"]')).not.toBeNull();
    }
    expect(c.host.querySelector(".mintbot-user-row [data-em-file]")).toBeNull();
    expect(c.send).not.toHaveBeenCalled();
  } finally { await c.close(); }
});
