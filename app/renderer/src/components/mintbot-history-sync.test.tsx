// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MiBoLinkState } from "@shared/mibo-runtime";
import type { MintBotApi, MintBotCachedHistory, MintBotChatMessage, MintBotView } from "@shared/mintbot";
import { uiText } from "../lib/i18n";
import { MintBotWindow } from "./MintBot";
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

function client(state: MiBoLinkState = "connected", manage = true) {
  let resolveView!: (value: MintBotView) => void;
  let changed = () => {};
  const firstView = new Promise<MintBotView>(resolve => { resolveView = resolve; });
  const view = vi.fn(() => firstView);
  const send = vi.fn<MintBotApi["send"]>().mockResolvedValue("accepted");
  const cachedHistory = vi.fn(async () => history("initial", "本机已同步的记录"));
  const link = { state, mode: "remote", instanceId, access: { manage, projects: manage } };
  const deviceSettings = vi.fn(async ({ action }: { action: string }) => action === "connection"
    ? { connection: link, canInvite: manage, localProjects: { instanceId, deviceId, enabled: true } } : { status: "done" });
  Object.assign(window, { electronAPI: {
    platform: "darwin",
    composerDrafts: { read: async (key: string) => key === `mibo:${instanceId}` ? draft : "", save: async () => {} },
    mintBot: {
      availability: async () => ({ enabled: true, revision: 0, generation: "", link }),
      cachedHistory, view, send, activity: async () => {}, deviceSettings,
      onChange: (listener: () => void) => { changed = listener; return () => {}; },
    },
  } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  return { host, view, send, cachedHistory, resolveView, deviceSettings, refresh: () => changed(),
    async open() { await act(async () => root.render(createElement(MintBotWindow))); },
    async close() { await act(async () => root.unmount()); host.remove(); },
  };
}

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
    const toggle = element.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.manageLocalProjects")}"]`)!;
    await act(async () => toggle.click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "manage-projects", enabled: true, instanceId, deviceId });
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
    await act(async () => button("mintbot.startLan")!.click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-lan", host: ip });
    expect(element.textContent).toContain(`https://${ip}:47779`);
    expect(button("mintbot.addDevice")).toBeDefined();
    await act(async () => button("mintbot.stopLan")!.click());
    expect(deviceSettings).toHaveBeenCalledWith({ action: "set-lan", host: null });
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

it("shows the receipt for one second after the matching message appears", async () => {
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
    expect(ui.host.querySelector("textarea")?.value).toBe(draft);
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    expect(button.disabled).toBe(false);
    await act(async () => { button.click(); await vi.waitFor(() => expect(ui.send).toHaveBeenCalledTimes(2)); });
    expect(ui.send.mock.calls[1]![1]).toBe(requestId);
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [sentMessage(requestId)] });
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
    expect(button.disabled).toBe(false);
    expect(ui.host.querySelector(".mintbot-read-receipt")).toBeNull();
    const input = ui.host.querySelector("textarea")!;
    expect(input.value).toBe(draft);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "我还在编辑这条草稿");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    ui.view.mockResolvedValue({ ...liveView("initial"), messages: [sentMessage(ui.send.mock.calls[0]![1]!)] });
    await act(async () => ui.refresh());
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
    expect(input.value).toBe("我还在编辑这条草稿");
    expect(ui.host.querySelector(".mintbot-read-receipt")?.textContent).toBe(uiText("mintbot.messageRead"));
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
      .find(button => button.textContent === uiText("mintbot.settingsSection.devices"));
    await act(async () => devices!.click());
    const toggle = ui.host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.manageLocalProjects")}"]`)!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(ui.deviceSettings).toHaveBeenCalledWith({ action: "manage-projects", enabled: false, instanceId, deviceId });
    expect(ui.view).not.toHaveBeenCalled();
    expect(ui.send).not.toHaveBeenCalled();
  } finally { await ui.close(); }
});

it("keeps local appearance available and explains host settings on a chat-only device", async () => {
  const ui = client("connected", false);
  try {
    await ui.open();
    await act(async () => ui.resolveView(liveView("initial", "已连接")));
    await act(async () => ui.host.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("ui.MintBot.settings")}"]`)!.click());
    expect(ui.host.querySelector<HTMLInputElement>("#mintbot-settings-name")?.readOnly).toBe(true);
    expect(ui.host.querySelector<HTMLButtonElement>(".mintbot-avatar-picker")?.disabled).toBe(false);
    const models = [...ui.host.querySelectorAll<HTMLButtonElement>(".mintbot-settings-nav button")]
      .find(button => button.textContent === uiText("mintbot.settingsSection.models"));
    await act(async () => models!.click());
    expect(ui.host.textContent).toContain(uiText("mintbot.settingsNeedsManager"));
  } finally { await ui.close(); }
});
