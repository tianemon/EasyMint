// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import QRCode from "qrcode";
import type { MiBoChannelView, MiBoHostConnections } from "@shared/mibo-connections";
import { uiText } from "../../lib/i18n";
import { MiBoSettingsPageContent } from "./MintBotSettings";
import { MiBoConnectionsSettings } from "./MiBoConnectionsSettings";

vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "data:image/png;base64,AQ==") } }));
const electron = window.electronAPI;
let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
const qq: MiBoChannelView = {
  id: "qq", name: "QQ", description: "", status: "connected", enabled: true, revision: 7,
  fields: [{ key: "appId", label: "App ID", secret: false, required: true },
    { key: "appSecret", label: "App Secret", secret: true, required: true }],
  values: { appId: "123" }, configuredSecrets: ["appSecret"], allowedSenders: ["ABC"], lastSenderId: "XYZ",
};
const legacy = { ...qq, id: "feishu", name: "Feishu" };
const weixin: MiBoChannelView = {
  id: "weixin", name: "WeChat", description: "", status: "disabled", enabled: false, revision: 2,
  fields: [{ key: "botToken", label: "Bot Token", secret: true, required: true }],
  values: {}, configuredSecrets: [], allowedSenders: [],
};
const snapshot = (...channels: MiBoChannelView[]): MiBoHostConnections => ({ instanceId: "host", channels });
const read = vi.fn<() => Promise<MiBoHostConnections>>();
const save = vi.fn(), begin = vi.fn(), cancel = vi.fn(), submitPin = vi.fn(), availability = vi.fn();
const render = async () => act(async () => root.render(<MiBoConnectionsSettings instanceId="host" />));
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const byText = (key: string) => buttons().find(b => b.textContent === uiText(key))!;
const platformButtons = () => [...container.querySelectorAll<HTMLButtonElement>("nav button[aria-controls]")];
const activePanel = () => container.querySelector<HTMLElement>("section[id]:not([hidden])")!;
const platformButton = (id: string) => platformButtons().find(button => button.getAttribute("aria-controls")?.endsWith("-" + id))!;
const open = (id?: string) => act(async () => (id ? platformButton(id) : platformButtons().find(button => button.getAttribute("aria-current") === "true"))!.click());
const click = (key: string) => act(async () => byText(key).click());
const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!;
const password = () => container.querySelector<HTMLInputElement>('input[type="password"]')!;
const senders = () => container.querySelector("textarea")!;
async function enter(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  read.mockReset().mockResolvedValue(snapshot(qq, weixin));
  save.mockReset(); begin.mockReset(); cancel.mockReset(); submitPin.mockReset(); availability.mockReset();
  Object.assign(window, { electronAPI: { mintBot: {
    availability, hostConnections: read, saveHostConnection: save, beginWeixinLogin: begin, cancelWeixinLogin: cancel,
    submitWeixinLoginPin: submitPin,
  } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.assign(window, { electronAPI: electron });
  vi.useRealTimers(); vi.unstubAllGlobals();
});

it("exposes the workspace section to a connected manager only", async () => {
  async function show(key: string, state: string, manage: boolean) {
    availability.mockResolvedValue({ enabled: true, link: { state, instanceId: "host", access: { manage } } });
    await act(async () => root.render(<MiBoSettingsPageContent key={key} section="connections" chooseStyle={false} />));
  }
  await show("offline", "offline", true);
  expect(container.textContent).toContain(uiText("mintbot.linkOffline"));
  await show("guest", "connected", false);
  expect(container.textContent).toContain(uiText("mintbot.settingsNeedsManager"));
  expect(read).not.toHaveBeenCalled();
  await show("manager", "connected", true);
  expect(read).toHaveBeenCalledTimes(1);
  expect(platformButtons()).toHaveLength(2);
});

it("selects the first displayed platform on entry, not host order", async () => {
  read.mockResolvedValue(snapshot(feishu, qq, weixin));
  await render();
  expect(platformButtons()[0]).toBe(platformButton("weixin"));
  expect(platformButton("weixin").getAttribute("aria-current")).toBe("true");
  await open("qq");
  expect(platformButton("qq").getAttribute("aria-current")).toBe("true");
});

it("puts first-time connection above settings and unlocks enable only after the host connects", async () => {
  const fresh = { ...qq, enabled: false, status: "disabled" as const, values: {}, configuredSecrets: [], allowedSenders: [], autoWake: true };
  const connecting = { ...fresh, enabled: true, status: "connecting" as const, revision: 8, values: { appId: "123" }, configuredSecrets: ["appSecret"] };
  read.mockResolvedValueOnce(snapshot(fresh)).mockResolvedValue(snapshot({ ...connecting, status: "connected" }));
  save.mockResolvedValue(snapshot(connecting));
  await render();
  expect(activePanel().querySelector("form")!.firstElementChild!.contains(byText("mintbot.connections.setupConnect"))).toBe(true);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(toggle().disabled).toBe(true);
  expect(activePanel().querySelector<HTMLButtonElement>('[role="switch"][aria-label="' + uiText("mintbot.connections.wake") + '"]')?.disabled).toBe(true);
  await click("mintbot.connections.setupConnect");
  const appId = activePanel().querySelector<HTMLInputElement>('input[id$="-appId"]')!;
  expect(document.activeElement).toBe(appId);
  expect(save).not.toHaveBeenCalled();
  await enter(appId, "123");
  await enter(password(), "test-only-key");
  expect(activePanel().querySelector("form")!.firstElementChild!.contains(byText("mintbot.connections.saveConnect"))).toBe(true);
  await click("mintbot.connections.saveConnect");
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "qq", revision: 7, enabled: true,
    values: { appId: "123", appSecret: "test-only-key" } }));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(toggle().disabled).toBe(true);
  await click("mintbot.refreshDevices");
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(toggle().disabled).toBe(false);
});

it("keeps the disconnected WeChat scan above all switches", async () => {
  read.mockResolvedValue(snapshot({ ...weixin, autoWake: true }));
  await render();
  expect(activePanel().querySelector("form")!.firstElementChild!.contains(byText("mintbot.connections.scan"))).toBe(true);
  expect(toggle().disabled).toBe(true);
  expect(byText("mintbot.connections.scan").disabled).toBe(false);
});

it.each(["qq", "feishu", "lark", "wecom", "dingtalk"])("stops and reconnects %s with the saved credentials", async id => {
  const connected = { ...qq, id, autoWake: true, ownerSenderId: "ABC" };
  const stopped = { ...connected, revision: 8, status: "disabled" as const, enabled: false };
  const failed = { ...connected, revision: 9, status: "error" as const };
  read.mockResolvedValue(snapshot(connected));
  let finish!: (next: MiBoHostConnections) => void;
  save.mockReturnValueOnce(new Promise<MiBoHostConnections>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(failed))
    .mockResolvedValueOnce(snapshot({ ...connected, revision: 10 }));
  await render();
  await click("mintbot.connections.stopConnection");
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.disconnecting"));
  expect(byText("mintbot.connections.stopConnection").disabled).toBe(true);
  await act(async () => finish(snapshot(stopped)));
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.connectionStopped"));
  expect(save).toHaveBeenNthCalledWith(1, { instanceId: "host", id, revision: 7, enabled: false, values: {}, allowedSenders: ["ABC"] });
  expect(byText("mintbot.connections.retryConnection").disabled).toBe(false);
  await click("mintbot.connections.retryConnection");
  expect(save).toHaveBeenNthCalledWith(2, { instanceId: "host", id, revision: 8, enabled: true, values: {}, allowedSenders: ["ABC"] });
  expect(byText("mintbot.connections.retryConnection").disabled).toBe(false);
  await click("mintbot.connections.retryConnection");
  expect(save).toHaveBeenNthCalledWith(3, expect.objectContaining({ id, revision: 9, enabled: true }));
  expect(byText("mintbot.connections.retryConnection")).toBeUndefined();
});

it("unbinds WeChat, confirms the token removal and offers a new scan without a refresh", async () => {
  const row = { ...weixin, configuredSecrets: ["botToken"], enabled: true, status: "connected" as const,
    autoWake: true, ownerSenderId: "alice", allowedSenders: ["alice"] };
  const cleared = { ...weixin, revision: 3, autoWake: true, ownerSenderId: "" };
  read.mockResolvedValue(snapshot(row));
  save.mockResolvedValueOnce(snapshot({ ...row, revision: 3 })).mockResolvedValueOnce(snapshot(cleared));
  begin.mockResolvedValue(snapshot({ ...cleared, login: { loginId: "new-qr", state: "pending", qrContent: "local-test" } }));
  await render();
  await click("mintbot.connections.weixinDisconnect");
  expect(save).not.toHaveBeenCalled();
  await click("mintbot.connections.unlinkPlatformConfirm");
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.saveError"));
  expect(byText("mintbot.connections.scan")).toBeUndefined();
  await click("mintbot.connections.weixinDisconnect");
  await click("mintbot.connections.unlinkPlatformConfirm");
  expect(save).toHaveBeenLastCalledWith({ instanceId: "host", id: "weixin", revision: 2, enabled: false,
    values: {}, allowedSenders: [], ownerSenderId: "", clearSecrets: ["botToken"] });
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.platformUnlinked"));
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.disabled"));
  expect(byText("mintbot.connections.weixinDisconnect")).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  await click("mintbot.connections.scan");
  expect(begin).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", revision: 3 });
});

it("clears saved non-WeChat credentials and leaves a fresh setup instead of a false reconnect", async () => {
  const row = { ...qq, autoWake: true, ownerSenderId: "ABC" };
  const cleared = { ...row, revision: 8, enabled: false, status: "disabled" as const,
    ownerSenderId: "", allowedSenders: [], values: {}, configuredSecrets: [] };
  read.mockResolvedValue(snapshot(row));
  save.mockResolvedValue(snapshot(cleared));
  await render();
  await click("mintbot.connections.unlinkPlatform");
  await click("common.cancel");
  expect(save).not.toHaveBeenCalled();
  await click("mintbot.connections.unlinkPlatform");
  await click("mintbot.connections.unlinkPlatformConfirm");
  expect(save).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", id: "qq", revision: 7, enabled: false,
    values: { appId: "" }, clearSecrets: ["appSecret"], ownerSenderId: "", allowedSenders: [] });
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.platformUnlinked"));
  expect(byText("mintbot.connections.retryConnection")).toBeUndefined();
  expect(password().disabled).toBe(false);
});

it("makes required token removal directly saveable without a second stop operation", async () => {
  const row = { ...weixin, configuredSecrets: ["botToken"], enabled: true, status: "connected" as const,
    autoWake: true, ownerSenderId: "alice", allowedSenders: ["alice"] };
  read.mockResolvedValue(snapshot(row));
  save.mockResolvedValue(snapshot({ ...weixin, revision: 3, autoWake: true, ownerSenderId: "" }));
  await render();
  await unfold(activePanel(), "manualToken");
  await click("mintbot.connections.clearKey");
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(submit().textContent).toBe(uiText("mintbot.connections.disconnect"));
  expect(submit().disabled).toBe(false);
  await click("mintbot.connections.undoClear");
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await click("mintbot.connections.clearKey");
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "weixin", revision: 2, enabled: false,
    values: {}, allowedSenders: [], clearSecrets: ["botToken"] }));
  expect(byText("mintbot.connections.scan").disabled).toBe(false);
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.credentialCleared"));
});

it("reauthorizes an errored WeChat row only after confirming it is stopped", async () => {
  const row = { ...weixin, configuredSecrets: ["botToken"], enabled: true, status: "error" as const };
  const stopped = { ...row, enabled: false, status: "disabled" as const, revision: 3 };
  read.mockResolvedValue(snapshot(row));
  save.mockResolvedValueOnce(snapshot(row)).mockResolvedValueOnce(snapshot(stopped));
  begin.mockResolvedValue(snapshot({ ...stopped, login: { loginId: "fresh", state: "pending" } }));
  await render();
  expect(byText("mintbot.connections.replace").disabled).toBe(false);
  await click("mintbot.connections.replace");
  expect(begin).not.toHaveBeenCalled();
  await click("mintbot.connections.replace");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ id: "weixin", revision: 2, enabled: false, values: {} }));
  expect(save.mock.lastCall![0]).not.toHaveProperty("clearSecrets");
  expect(begin).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", revision: 3 });
});

it("never prefills a secret, admits a discovered sender only on save and keeps other drafts separate", async () => {
  read.mockResolvedValueOnce(snapshot({ ...legacy, values: { appId: "123", appSecret: "never-render" } }, weixin));
  await render(); await open("feishu");
  expect(password().value).toBe("");
  expect(container.innerHTML).not.toContain("never-render");
  expect(password().placeholder).toBe("••••••••");
  expect(password().parentElement!.querySelector("button")).toBeNull();
  expect(container.querySelector<HTMLInputElement>('input[id$="-appId"]')!.value).toBe("123");
  await click("ui.TodoButton.add");
  expect(senders().value).toBe("ABC\nXYZ");
  expect(save).not.toHaveBeenCalled();
  await open("weixin");
  expect(container.querySelectorAll("form")).toHaveLength(1);
  expect(activePanel().getAttribute("aria-label")).toBe(uiText("mintbot.connections.weixin"));
  await unfold(activePanel(), "manualToken");
  await enter(password(), "second-draft");
  await open("feishu");
  save.mockResolvedValue(snapshot({ ...legacy, allowedSenders: ["ABC", "XYZ"], revision: 8 }, weixin));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledWith({ instanceId: "host", id: "feishu", revision: 7, enabled: true,
    values: { appId: "123" }, allowedSenders: ["ABC", "XYZ"] });
  expect(submit().disabled).toBe(true);
  await open("weixin");
  await unfold(activePanel(), "manualToken");
  expect(password().value).toBe("second-draft");
});

it("selects a live deep link without losing a pending draft or reopening a dismissed clear", async () => {
  const row = { ...qq, historyCount: 2 };
  read.mockResolvedValue(snapshot(row, weixin));
  await render(); await open("qq");
  await enter(password(), "unsaved");
  await open("weixin");
  expect(platformButton("qq").querySelector("[aria-label]")?.getAttribute("aria-label"))
    .toBe(uiText("ui.DevicePanel.unsavedChanges"));
  const target = { id: "qq", clear: true };
  await act(async () => root.render(<MiBoConnectionsSettings instanceId="host" target={target} />));
  expect(activePanel().getAttribute("aria-label")).toBe("QQ");
  expect(password().value).toBe("unsaved");
  expect(byText("mintbot.connections.clearConfirm")).toBeDefined();
  await open("weixin");
  await open("qq");
  expect(password().value).toBe("unsaved");
  expect(byText("mintbot.connections.clearConfirm")).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

it("requires explicit removal, stops in the same write and does not inherit access", async () => {
  await render(); await open("qq");
  await click("mintbot.connections.clearKey");
  expect(password().disabled).toBe(true);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(submit().disabled).toBe(false);
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.clearCredentialStops"));
  save.mockResolvedValue(snapshot({ ...qq, revision: 8, enabled: false, status: "disabled", allowedSenders: [], configuredSecrets: [] }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledWith({ instanceId: "host", id: "qq", revision: 7, enabled: false,
    values: { appId: "123" }, clearSecrets: ["appSecret"], allowedSenders: [] });
  expect(password().value).toBe("");
});

it("validates sender IDs and keeps a failed write private, then rejects stale draft revisions", async () => {
  read.mockResolvedValue(snapshot(legacy));
  await render(); await open("feishu");
  await enter(senders(), "bad id");
  expect(submit().disabled).toBe(true);
  await enter(senders(), "ABC\nABC");
  await enter(password(), "private-draft");
  save.mockRejectedValueOnce(new Error("do-not-echo"));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ values: { appId: "123", appSecret: "private-draft" }, allowedSenders: ["ABC"] }));
  expect(container.textContent).not.toContain("do-not-echo");
  expect(password().value).toBe("private-draft");
  read.mockResolvedValue(snapshot({ ...legacy, revision: 8, allowedSenders: ["other"] }));
  await click("mintbot.refreshDevices");
  expect(submit().disabled).toBe(true);
  expect(container.textContent).toContain(uiText("mintbot.connections.conflict"));
  await click("mintbot.connections.discard");
  expect(password().value).toBe("");
  expect(senders().value).toBe("other");
});

it("discards late reads after saving and does not accept a different host's response", async () => {
  read.mockResolvedValue(snapshot(legacy));
  await render(); await open();
  let deliver!:(next: MiBoHostConnections) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
  await click("mintbot.refreshDevices");
  await enter(senders(), "new");
  save.mockResolvedValue(snapshot({ ...legacy, revision: 8, allowedSenders: ["new"] }));
  await act(async () => submit().click());
  await act(async () => deliver(snapshot(legacy)));
  expect(senders().value).toBe("new");
  read.mockResolvedValueOnce({ instanceId: "other", channels: [legacy] });
  await click("mintbot.refreshDevices");
  expect(container.querySelector("form")).toBeNull();
  expect(container.textContent).toContain(uiText("mintbot.connections.loadError"));
});

it("draws QR text locally, polls only during login and leaves the newly linked bot disabled", async () => {
  vi.useFakeTimers();
  read.mockResolvedValueOnce(snapshot(weixin));
  await render(); await open();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(read).toHaveBeenCalledTimes(1);
  const content = "https://example.invalid/opaque";
  begin.mockResolvedValue(snapshot({ ...weixin, login: { loginId: "login", state: "pending", qrContent: content } }));
  await click("mintbot.connections.scan");
  expect(begin).toHaveBeenCalledWith({ instanceId: "host", revision: 2 });
  expect(QRCode.toDataURL).toHaveBeenCalledWith(content, expect.any(Object));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AQ==");
  expect(container.innerHTML).not.toContain(content);
  expect(toggle().disabled).toBe(true);
  read.mockResolvedValueOnce(snapshot({ ...weixin, login: { loginId: "login", state: "scanned" } }))
    .mockResolvedValueOnce(snapshot({ ...weixin, revision: 3, configuredSecrets: ["botToken"] }));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(container.textContent).toContain(uiText("mintbot.connections.scanned"));
  expect(container.querySelector("img")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(password().value).toBe("");
  expect(container.textContent).toContain(uiText("mintbot.connections.scanSuccess"));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(read).toHaveBeenCalledTimes(3);
  expect(save).not.toHaveBeenCalled();
});

it("shows the already linked Weixin scanner without a second confirmation", async () => {
  vi.useFakeTimers();
  read.mockResolvedValueOnce(snapshot(weixin));
  await render(); await open();
  begin.mockResolvedValue(snapshot({ ...weixin, login: { loginId: "login", state: "scanned" } }));
  await click("mintbot.connections.scan");
  read.mockResolvedValueOnce(snapshot({ ...weixin, revision: 3, enabled: true, status: "connected",
    configuredSecrets: ["botToken"], allowedSenders: ["scanner"], ownerSenderId: "scanner", autoWake: true }));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(container.textContent).toContain(uiText("mintbot.connections.scanOwnerLinked"));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector('.mintbot-confirm[role="dialog"]')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("cancels a pending QR request without a credential write", async () => {
  read.mockResolvedValueOnce(snapshot({ ...weixin, login: { loginId: "login", state: "pending" } }));
  cancel.mockResolvedValue(snapshot(weixin));
  await render();
  await click("mintbot.connections.cancelScan");
  expect(cancel).toHaveBeenCalledWith({ instanceId: "host", revision: 2, loginId: "login" });
  expect(save).not.toHaveBeenCalled();
  expect(byText("mintbot.connections.scan").disabled).toBe(false);
});

it("sends a PIN as digits only, preserves leading zeroes and forgets each entry immediately", async () => {
  read.mockResolvedValueOnce(snapshot({ ...weixin, login: { loginId: "login", challengeId: "challenge", state: "pin_required" } }));
  submitPin.mockRejectedValueOnce(new Error("sensitive error")).mockResolvedValue(snapshot({ ...weixin, login: { loginId: "login", state: "scanned" } }));
  await render();
  const pin = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  expect(pin.type).toBe("password");
  await enter(pin, "1a");
  expect(byText("common.confirm").disabled).toBe(true);
  await enter(pin, "0001");
  await click("common.confirm");
  expect(submitPin).toHaveBeenCalledWith({ instanceId: "host", revision: 2, loginId: "login", challengeId: "challenge", pin: "0001" });
  expect(pin.value).toBe("");
  expect(container.textContent).not.toContain("sensitive error");
  await enter(pin, "0012");
  await act(async () => { pin.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(submitPin).toHaveBeenLastCalledWith({ instanceId: "host", revision: 2, loginId: "login", challengeId: "challenge", pin: "0012" });
  expect(container.querySelector('input[inputmode="numeric"]')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("presents all host descriptors and prevents cross-host writes when switching during a save", async () => {
  const all = ["feishu", "lark", "dingtalk", "wecom", "qq", "weixin"].map(id => ({ ...qq, id }));
  read.mockResolvedValueOnce(snapshot(...all)).mockResolvedValueOnce({ instanceId: "second", channels: [weixin] });
  await render();
  expect(platformButtons()).toHaveLength(6);
  await open();
  let finish!: (host: MiBoHostConnections) => void;
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await enter(password(), "first-host-key");
  await act(async () => submit().click());
  expect(submit().disabled).toBe(true);
  await act(async () => root.render(<MiBoConnectionsSettings instanceId="second" />));
  await act(async () => finish(snapshot(...all)));
  expect(platformButtons()).toHaveLength(1);
  await open();
  expect(password().value).toBe("");
  expect(toggle().disabled).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
});

it("hides stale data during a refresh error, restores edits on retry and will not mark an unchanged receipt as saved", async () => {
  await render(); await open();
  await enter(password(), "unsaved-secret");
  read.mockRejectedValueOnce(new Error("sensitive"));
  await click("mintbot.refreshDevices");
  expect(container.querySelector("form")).toBeNull();
  expect(container.textContent).not.toContain("sensitive");
  await click("mintbot.hostWeb.retry");
  expect(password().value).toBe("unsaved-secret");
  save.mockResolvedValue(snapshot(qq));
  await act(async () => submit().click());
  expect(container.textContent).toContain(uiText("mintbot.connections.saveError"));
  expect(password().value).toBe("unsaved-secret");
});

it("never offers to approve a sender observed by a previous bot", async () => {
  read.mockResolvedValue(snapshot(legacy));
  await render(); await open("feishu");
  await enter(container.querySelector<HTMLInputElement>('input[type="text"]')!, "456");
  expect(byText("ui.TodoButton.add")).toBeUndefined();
  expect(container.textContent).toContain(uiText("mintbot.connections.resetSenders"));
  expect(submit().disabled).toBe(true);
  await enter(senders(), "");
  expect(submit().disabled).toBe(true);
  expect(container.textContent).toContain(uiText("mintbot.connections.updateKey"));
  await enter(password(), "new-key");
  expect(submit().disabled).toBe(false);
  expect(container.textContent).toContain(uiText("mintbot.connections.discover"));
});

it("drops an entered PIN on a new challenge or login and refuses a missing challenge ID", async () => {
  const challenge = (loginId: string, challengeId?: string) => snapshot({
    ...weixin, login: { state: "pin_required", loginId, challengeId },
  });
  read.mockResolvedValueOnce(challenge("one", "a")).mockResolvedValueOnce(challenge("one", "b"))
    .mockResolvedValueOnce(challenge("two", "b")).mockResolvedValueOnce(challenge("two"));
  await render();
  const pin = () => container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  for (const code of ["111", "222"]) {
    await enter(pin(), code);
    await click("mintbot.refreshDevices");
    expect(pin().value).toBe("");
    expect(byText("common.confirm").disabled).toBe(true);
  }
  await click("mintbot.refreshDevices");
  expect(pin()).toBeNull();
  expect(container.textContent).toContain(uiText("mintbot.connections.pinError"));
  expect(submitPin).not.toHaveBeenCalled();
});

it("preserves credential drafts and accepts QQ binding only from the host receipt", async () => {
  vi.useFakeTimers();
  const current = { ...qq, autoWake: true, ownerSenderId: "", qqPairing: { code: "045981", expiresAt: Date.now() + 60_000 } };
  let refresh!: () => void;
  const stop = vi.fn();
  window.electronAPI.mintBot.onProviderSettingsChanged = listener => { refresh = listener; return stop; };
  read.mockResolvedValueOnce(snapshot(current))
    .mockResolvedValueOnce(snapshot({ ...current, lastSenderId: "actual", lastSenderDirect: true }))
    .mockResolvedValueOnce(snapshot({ ...current, ownerSenderId: "actual", revision: 8 }));
  await render(); await open();
  await enter(password(), "draft");
  await act(async () => { refresh(); refresh(); await vi.advanceTimersByTimeAsync(200); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(password().value).toBe("draft");
  expect(container.textContent).not.toContain("actual");
  expect(ownerDialog()).toBeNull();
  expect(byText("mintbot.connections.confirmOwner")).toBeUndefined();
  await click("mintbot.connections.discard");
  expect(container.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("045981");
  await act(async () => { refresh(); await vi.advanceTimersByTimeAsync(200); });
  expect(container.textContent).toContain(uiText("mintbot.connections.ownerBound", { platform: uiText("mintbot.connections.qq") }));
  expect(container.querySelector("input[readonly]")).toBeNull();
  expect(senders()).toBeNull();
  expect(byText("mintbot.connections.unbindOwner")).toBeUndefined();
  expect(byText("mintbot.connections.unlinkPlatform")).toBeDefined();
  expect(save).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(stop).toHaveBeenCalledOnce();
});

it("accepts only known connection routes and never clears a scoped archive until confirmation", async () => {
  const { connectionTarget } = await import("../../lib/settings-navigation");
  const current = { ...qq, autoWake: false, historyCount: 4 };
  const clear = vi.fn().mockResolvedValue(snapshot({ ...current, historyCount: 0 }));
  window.electronAPI.mintBot.clearHostConnectionHistory = clear;
  read.mockResolvedValue(snapshot(weixin, current));
  for (const route of ["qq?target=all", "other", "weixin/clear/yes", "weixin/../qq"]) {
    expect(connectionTarget("[open](mibo://connections/" + route + ")")).toBeUndefined();
  }
  const target = connectionTarget("[open](mibo://connections/qq/clear)");
  expect(target).toEqual({ id: "qq", clear: true });
  await act(async () => root.render(<MiBoConnectionsSettings instanceId="host" target={target} />));
  expect(container.querySelector("nav [aria-current=true]")?.textContent).toContain("QQ");
  expect(clear).not.toHaveBeenCalled();
  await click("common.cancel");
  expect(clear).not.toHaveBeenCalled();
  await click("mintbot.connections.clearHistory");
  await click("mintbot.connections.clearConfirm");
  expect(clear).toHaveBeenCalledWith({ id: "qq", instanceId: "host", revision: 7, confirmed: true });
  expect(save).not.toHaveBeenCalled();
  expect(byText("mintbot.connections.clearHistory").disabled).toBe(true);
});

it("automatically refreshes a connecting host and persists a change to polling mode", async () => {
  vi.useFakeTimers();
  const current = { ...qq, autoWake: true, historyCount: 0 };
  read.mockResolvedValueOnce(snapshot({ ...current, status: "connecting" })).mockResolvedValue(snapshot(current));
  await render(); await open();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain(uiText("mintbot.connections.connected"));
  await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1]!.click());
  save.mockResolvedValue(snapshot({ ...current, autoWake: false, revision: 8 }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ autoWake: false }));
});

it("imports only a draft using the local picker, preserving manual edits and hiding the secret", async () => {
  const scan = vi.fn().mockResolvedValue([
    { text: "App ID: 123456789", confidence: 95 }, { text: "App Secret: Demo9Abc5678Xyz", confidence: 91 },
  ]);
  window.electronAPI.mintBot.recognizeConnectionImage = scan;
  read.mockResolvedValue(snapshot({ ...qq, enabled: false, values: {}, configuredSecrets: [], allowedSenders: [] }));
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", async () => ({ width: 512, height: 120, close }));
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["pixels"])));
  try {
    await render(); await open();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const trigger = async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["fake"], "test.png", { type: "image/png" })] });
      await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    };
    await trigger();
    expect(scan).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(password().value).toBe("Demo9Abc5678Xyz");
    expect(container.textContent).not.toContain("Demo9Abc5678Xyz");
    await enter(password(), "manually edited");
    await trigger();
    expect(password().value).toBe("manually edited");
    expect(save).not.toHaveBeenCalled();
  } finally { context.mockRestore(); toBlob.mockRestore(); }
});

it("keeps public QQ group settings distinct from owner binding and targets the selected group across refreshes", async () => {
  const first = { groupId: "first", duties: "帮助新成员" };
  const current = { ...qq, lastSenderDirect: false, autoWake: true,
    groupChat: { lastGroupId: "second", knownGroupIds: ["second", "first"], groups: [first] } };
  read.mockResolvedValue(snapshot(current));
  await render(); await open();
  expect(container.textContent).not.toContain(uiText("mintbot.connections.groupHint"));
  expect(byText("mintbot.connections.asOwner")).toBeUndefined();
  expect(container.querySelector('[id$="-address"]')).toBeNull();
  const duties = () => container.querySelector<HTMLTextAreaElement>('[id$="-duties"]')!;
  const choose = async (field: string, value: string) => {
    await act(async () => container.querySelector<HTMLButtonElement>('button[id$="-' + field + '"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b => b.textContent!.endsWith(value))!.click());
  };
  await enter(duties(), "  新同学答疑  ");
  const advanced = await openDialog("groupAdvanced");
  expect(advanced.textContent).toContain(uiText("mintbot.connections.groupHint"));
  await selectField(advanced, "style", uiText("mintbot.pet.gentle"));
  await click("common.done");
  const next = { ...current, groupChat: { ...current.groupChat, lastGroupId: "third", knownGroupIds: ["third", "second", "first"] } };
  read.mockResolvedValue(snapshot(next));
  await click("mintbot.refreshDevices");
  expect(duties().value).toBe("  新同学答疑  ");
  await choose("group", "first");
  expect(duties().value).toBe(first.duties);
  await choose("group", "second");
  expect(duties().value).toBe("  新同学答疑  ");
  const groups = [first, { groupId: "second", duties: "新同学答疑", style: "gentle" as const }];
  save.mockResolvedValue(snapshot({ ...next, revision: 8, groupChat: { ...next.groupChat, groups } }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", id: "qq", revision: 7, enabled: true, autoWake: true,
    values: { appId: "123" }, allowedSenders: ["ABC"], groupChat: { groups } });
  expect(submit().disabled).toBe(true);
  await openDialog("groupAdvanced");
  await click("mintbot.connections.groupReset");
  await click("common.done");
  save.mockResolvedValue(snapshot({ ...next, revision: 9 }));
  await act(async () => submit().click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ groupChat: { groups: [first] } }));
});

it("shows a group discovery hint only on hosts exposing the feature", async () => {
  await render(); await open();
  expect(container.textContent).not.toContain(uiText("mintbot.connections.groupTitle"));
  read.mockResolvedValue(snapshot({ ...qq, groupChat: { knownGroupIds: [], groups: [] } }));
  await click("mintbot.refreshDevices");
  expect(container.textContent).toContain(uiText("mintbot.connections.groupDiscover"));
  expect(container.querySelector('[id$="-duties"]')).toBeNull();
});

it("ignores an address reported by an older host and saves other settings without it", async () => {
  const current = { ...qq, autoWake:true, ownerSenderId:"ABC", ownerAddress:"legacy-name" };
  read.mockResolvedValue(snapshot(current));
  await render(); await open("qq");
  expect(activePanel().querySelector('input[id$="-owner-address"]')).toBeNull();
  expect(activePanel().textContent).not.toContain("legacy-name");
  const wake = activePanel().querySelector<HTMLButtonElement>('[aria-label="' + uiText("mintbot.connections.wake") + '"]')!;
  save.mockResolvedValue(snapshot({ ...current, autoWake:false, revision:8 }));
  await act(async () => wake.click());
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ instanceId:"host", id:"qq", revision:7, enabled:true, autoWake:false,
    values:{ appId:"123" }, allowedSenders:["ABC"] });
});

const defaults = { revision: 4, duties: "公开答疑", mode: "short" as const, ttlMinutes: 30, maxRounds: 20, maxChars: 16000 };
const publicGroup = "cid:/+ABC==";
const feishu = { ...qq, id: "feishu", name: "飞书", lastSenderDirect: false, autoWake: true,
  groupChat: { knownGroupIds: [publicGroup, "other"], groups: [] } };
const hostView = { ...snapshot(feishu, weixin), groupDefaults: defaults };
const fieldFor = (scope: Element, key: string) => scope.querySelector<HTMLInputElement>('input[id$="-' + key + '"],textarea[id$="-' + key + '"]')!;
async function unfold(scope: Element, key: string) {
  const summary = [...scope.querySelectorAll("summary")].find(item => item.textContent!.startsWith(uiText("mintbot.connections." + key)))!;
  await act(async () => summary.click());
  return summary.parentElement!;
}
async function openDialog(key: "groupGeneral" | "groupAdvanced") {
  await click("mintbot.connections." + key);
  const dialog = document.querySelector<HTMLElement>(".mintbot-settings-dialog[role=dialog]");
  expect(dialog).not.toBeNull();
  return dialog!;
}
async function selectField(scope: Element, key: string, text: string) {
  await act(async () => scope.querySelector<HTMLButtonElement>('button[id$="-' + key + '"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(b => b.textContent!.endsWith(text))!.click());
}
it("saves only the common public policy and never overwrites a changed revision or a pending channel draft", async () => {
  read.mockResolvedValue(hostView);
  await render(); await open("feishu");
  await enter(password(), "pending");
  const general = await openDialog("groupGeneral");
  const saveDefaults = () => [...general.querySelectorAll("button")].find(b => b.textContent === uiText("ui.MintBot.save"))!;
  await enter(fieldFor(general, "duties"), "  记录问题  ");
  expect(saveDefaults().disabled).toBe(false);
  expect(general.querySelector('button[id$="-mode"], input[type="number"]')).toBeNull();
  const { revision, ...existingPolicy } = defaults;
  const policy = { ...existingPolicy, duties: "记录问题" };
  save.mockResolvedValue({ ...hostView, groupDefaults: { ...policy, revision: revision + 1 } });
  await act(async () => saveDefaults().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ id: "group-defaults", instanceId: "host", revision: 4, groupDefaults: policy });
  expect(password().value).toBe("pending");
  await enter(fieldFor(general, "duties"), "draft");
  read.mockResolvedValue({ ...hostView, groupDefaults: { ...defaults, revision: 6 } });
  await click("mintbot.refreshDevices");
  expect(fieldFor(general, "duties").value).toBe("draft");
  expect(general.textContent).toContain(uiText("mintbot.connections.conflict"));
  expect(saveDefaults().disabled).toBe(true);
});
it.each(["qq", "feishu", "lark", "dingtalk", "wecom"])("supports %s overrides without duplicating inherited values or authorizing anyone", async id => {
  const row = { ...feishu, id };
  read.mockResolvedValue({ ...snapshot(row, weixin), groupDefaults: defaults });
  await render();
  await open("weixin");
  expect(activePanel().textContent).not.toContain(uiText("mintbot.connections.groupTitle"));
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.manualToken"));
  await open(id);
  const platform = activePanel();
  expect(fieldFor(platform, "duties").placeholder).toBe(defaults.duties);
  expect(fieldFor(platform, "ttlMinutes")).toBeNull();
  const override = await openDialog("groupAdvanced");
  expect(override.textContent).toContain(uiText("mintbot.connections.groupInherit"));
  expect(override.textContent).toContain(uiText("mintbot.connections.groupAutoCompact"));
  expect(override.querySelector('button[id$="-mode"], input[type="number"]')).toBeNull();
  await selectField(override, "style", uiText("mintbot.pet.gentle"));
  await click("common.done");
  const groups = [{ groupId: publicGroup, duties: "", style: "gentle" as const }];
  save.mockResolvedValue({ ...snapshot({ ...row, revision: 8, groupChat: { ...row.groupChat, groups } }, weixin), groupDefaults: defaults });
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", id, revision: 7, enabled: true,
    values: { appId: "123" }, autoWake: true, allowedSenders: ["ABC"], groupChat: { groups } });
  expect(platform!.textContent).toContain(uiText("ui.EditorPanel.saved"));
});
const forwardingSwitch = (scope: Element = container) =>
  [...scope.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(item =>
    item.getAttribute("aria-label") === uiText("mintbot.connections.groupForwarding"));
const forwardingInputs = () => [...container.querySelectorAll<HTMLTextAreaElement>("ol li textarea")];

it.each(["qq", "feishu", "lark", "dingtalk", "wecom"])("edits %s forwarding per platform before group discovery, without exposing it on private or older channels", async id => {
  const row = { ...feishu, id, groupChat: { knownGroupIds: [], groups: [] }, groupForwarding: { enabled: false, rules: [] } };
  const old = { ...feishu, id: "older-host" };
  read.mockResolvedValue(snapshot(row, weixin, old));
  await render();
  await open("weixin");
  expect(forwardingSwitch(activePanel())).toBeUndefined();
  await open("older-host");
  expect(forwardingSwitch(activePanel())).toBeUndefined();
  await open(id);
  const platform = activePanel();
  expect(forwardingSwitch(platform)?.getAttribute("aria-checked")).toBe("false");
  expect(forwardingInputs()).toHaveLength(0);
  await act(async () => forwardingSwitch(platform)!.click());
  expect(platform!.textContent).toContain(uiText("mintbot.connections.forwardingHint"));
  expect(forwardingInputs()[0]!.maxLength).toBe(500);
  await enter(forwardingInputs()[0]!, "  反馈软件问题  ");
  await click("mintbot.connections.addForwardingRule");
  expect(document.activeElement).toBe(forwardingInputs()[1]);
  await enter(forwardingInputs()[1]!, "寻求合作");
  await click("mintbot.connections.groupForwarding");
  expect(forwardingInputs()).toHaveLength(0);
  expect(forwardingSwitch(platform)?.getAttribute("aria-checked")).toBe("true");
  await click("mintbot.connections.groupForwarding");
  expect(forwardingInputs().map(item => item.value)).toEqual(["  反馈软件问题  ", "寻求合作"]);
  await click("mintbot.connections.addForwardingRule");
  expect(save).not.toHaveBeenCalled();
  const groupForwarding = { enabled: true, rules: ["反馈软件问题", "寻求合作"] };
  save.mockResolvedValue(snapshot({ ...row, revision: 8, groupForwarding }, weixin, old));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", id, revision: 7, enabled: true,
    values: { appId: "123" }, autoWake: true, allowedSenders: ["ABC"], groupForwarding });
  expect(platform!.textContent).toContain(uiText("ui.EditorPanel.saved"));
  expect(forwardingInputs().map(item => item.value)).toEqual(groupForwarding.rules);
});

it("keeps forwarding rules when switched off and rejects a host receipt that failed to disable them", async () => {
  const rules = Array.from({ length: 20 }, (_, i) => "规则 " + i);
  const row = { ...feishu, groupForwarding: { enabled: true, rules } };
  read.mockResolvedValue(snapshot(row));
  await render(); await open();
  expect(byText("mintbot.connections.addForwardingRule").disabled).toBe(true);
  await act(async () => forwardingInputs()[0]!.parentElement!.querySelector("button")!.click());
  expect(byText("mintbot.connections.addForwardingRule").disabled).toBe(false);
  await act(async () => forwardingSwitch()!.click());
  expect(forwardingInputs()).toHaveLength(0);
  save.mockResolvedValue(snapshot({ ...row, revision: 8 }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ groupForwarding: { enabled: false, rules: rules.slice(1) } }));
  expect(container.textContent).toContain(uiText("mintbot.connections.saveError"));
  await act(async () => forwardingSwitch()!.click());
  expect(forwardingInputs().map(item => item.value)).toEqual(rules.slice(1));
  await click("mintbot.connections.discard");
  expect(forwardingInputs().map(item => item.value)).toEqual(rules);
});

it("allows an enabled empty list and prevents carrying a forwarding draft to a replacement bot", async () => {
  const row = { ...feishu, groupForwarding: { enabled: false, rules: [] } };
  read.mockResolvedValue(snapshot(row));
  await render(); await open();
  await act(async () => forwardingSwitch()!.click());
  const appId = fieldFor(container, "appId");
  await enter(appId, "another");
  expect(submit().disabled).toBe(true);
  expect(container.textContent).toContain(uiText("mintbot.connections.groupConflict"));
  await enter(appId, "123");
  const groupForwarding = { enabled: true, rules: [] };
  save.mockResolvedValue(snapshot({ ...row, revision: 8, groupForwarding }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ groupForwarding }));
  expect(container.textContent).toContain(uiText("ui.EditorPanel.saved"));
});

it("uses available width for group IDs and restores a group draft when switching platforms", async () => {
  const id = "fixture-long-group-ABCDEF";
  const other = "fixture-another-group-XBCDEF";
  const row = { ...feishu, groupChat: { lastGroupId: id, knownGroupIds: [id, other], groups: [] } };
  read.mockResolvedValue({ ...snapshot(row, weixin), groupDefaults: defaults });
  await render(); await open("feishu");
  const groupSelect = activePanel().querySelector('button[id$="-group"]')!;
  expect(groupSelect.textContent).toContain(id);
  expect(groupSelect.querySelector(".truncate")?.textContent).toBe(id);
  expect(fieldFor(activePanel(), "ttlMinutes")).toBeNull();
  await selectField(activePanel(), "group", "XBCDEF");
  await enter(fieldFor(activePanel(), "duties"), " draft for the second room ");
  let dialog = await openDialog("groupAdvanced");
  const details = await unfold(dialog, "groupIdDetails");
  expect(details.textContent).toContain(other);
  await selectField(dialog, "style", uiText("mintbot.pet.gentle"));
  await click("common.done");
  await open("weixin");
  await open("feishu");
  expect(fieldFor(activePanel(), "duties").value).toBe(" draft for the second room ");
  dialog = await openDialog("groupAdvanced");
  expect(dialog.querySelector('button[id$="-style"]')?.textContent).toBe(uiText("mintbot.pet.gentle"));
  expect(save).not.toHaveBeenCalled();
});

const groupSwitch = (key: "groupReceiveAll" | "groupModelReply") =>
  [...activePanel().querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    .find(button => button.getAttribute("aria-label") === uiText("mintbot.connections." + key));

it("keeps normal-message reception and optional replies scoped to the selected group and verified on save", async () => {
  const groupChat = { ...feishu.groupChat, capabilities: { receiveAll: true, modelReply: true } as const };
  const row = { ...feishu, groupChat };
  read.mockResolvedValue(snapshot(row, weixin));
  await render(); await open("feishu");
  expect(groupSwitch("groupReceiveAll")?.getAttribute("aria-checked")).toBe("false");
  expect(groupSwitch("groupModelReply")).toBeUndefined();
  await act(async () => groupSwitch("groupReceiveAll")!.click());
  expect(groupSwitch("groupModelReply")?.getAttribute("aria-checked")).toBe("false");
  await act(async () => groupSwitch("groupModelReply")!.click());
  await selectField(activePanel(), "group", "other");
  expect(groupSwitch("groupReceiveAll")?.getAttribute("aria-checked")).toBe("false");
  expect(groupSwitch("groupModelReply")).toBeUndefined();
  await selectField(activePanel(), "group", publicGroup);
  expect(groupSwitch("groupModelReply")?.getAttribute("aria-checked")).toBe("true");
  expect(save).not.toHaveBeenCalled();
  const groups = [{ groupId: publicGroup, duties: "", receiveMode: "all" as const, replyMode: "model" as const }];
  save.mockResolvedValueOnce(snapshot({ ...row, revision: 8 }, weixin));
  await act(async () => submit().click());
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.saveError"));
  save.mockResolvedValueOnce(snapshot({ ...row, revision: 8, groupChat: { ...groupChat, groups } }, weixin));
  await act(async () => submit().click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ groupChat: { groups } }));
  await act(async () => groupSwitch("groupReceiveAll")!.click());
  expect(groupSwitch("groupModelReply")).toBeUndefined();
  save.mockResolvedValueOnce(snapshot({ ...row, revision: 9 }, weixin));
  await act(async () => submit().click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ groupChat: { groups: [] } }));
  expect(activePanel().textContent).toContain(uiText("ui.EditorPanel.saved"));
});

it("explains context-only reception and hides unsupported controls, rather than inferring capability from a provider name", async () => {
  const setup = (id: string, capabilities?: { receiveAll?: true; modelReply?: true }) =>
    ({ ...feishu, id, groupChat: { ...feishu.groupChat, capabilities } });
  const q = setup("qq", { receiveAll: true });
  read.mockResolvedValue(snapshot(q, setup("dingtalk"), setup("wecom"), weixin, setup("lark")));
  await render(); await open("qq");
  await act(async () => groupSwitch("groupReceiveAll")!.click());
  expect(groupSwitch("groupModelReply")).toBeUndefined();
  expect(activePanel().textContent).toContain(uiText("mintbot.connections.groupContextOnly"));
  for (const id of ["dingtalk", "wecom", "weixin", "lark"]) {
    await open(id);
    expect(groupSwitch("groupReceiveAll")).toBeUndefined();
    expect(groupSwitch("groupModelReply")).toBeUndefined();
  }
  expect(save).not.toHaveBeenCalled();
});

it("resets the hidden reply preference when disabling general group reception without clearing duties", async () => {
  const groupChat = { ...feishu.groupChat, capabilities: { receiveAll: true, modelReply: true } as const };
  const group = { groupId: publicGroup, duties: "供测试职责", receiveMode: "all" as const, replyMode: "model" as const };
  const row = { ...feishu, groupChat: { ...groupChat, groups: [group] } };
  read.mockResolvedValue(snapshot(row));
  await render();
  await act(async () => groupSwitch("groupReceiveAll")!.click());
  expect(groupSwitch("groupModelReply")).toBeUndefined();
  // The host may omit defaults from the response; compare effective settings.
  save.mockResolvedValueOnce(snapshot({ ...row, revision: 8,
    groupChat: { ...groupChat, groups: [{ groupId: publicGroup, duties: group.duties }] } }));
  await act(async () => submit().click());
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    groupChat: { groups: [{ ...group, receiveMode: "mentions", replyMode: "mentions" }] },
  }));
  expect(activePanel().textContent).toContain(uiText("ui.EditorPanel.saved"));
});

it("requires a second click for the current group and checks the exact reset receipt", async () => {
  read.mockResolvedValue(hostView);
  const clear = vi.fn().mockResolvedValueOnce({ ...hostView, resetGroup: { id: "feishu", groupId: publicGroup } })
    .mockResolvedValueOnce({ ...hostView, resetGroup: { id: "feishu", groupId: "other" } });
  window.electronAPI.mintBot.clearHostConnectionHistory = clear;
  await render(); await open("feishu");
  let specific = await openDialog("groupAdvanced");
  await click("mintbot.connections.groupClear");
  expect(specific.querySelector("[role=alert]")?.textContent)
    .toBe(uiText("mintbot.connections.groupClearPrompt", { group: publicGroup }));
  await click("common.done");
  await selectField(activePanel(), "group", "other");
  specific = await openDialog("groupAdvanced");
  expect(clear).not.toHaveBeenCalled();
  expect(byText("mintbot.connections.groupClearConfirm")).toBeUndefined();
  await click("mintbot.connections.groupClear");
  await click("mintbot.connections.groupClearConfirm");
  expect(clear).toHaveBeenCalledExactlyOnceWith({ instanceId: "host", id: "feishu", revision: 7, groupId: "other", confirmed: true });
  expect(specific.textContent).toContain(uiText("mintbot.connections.clearFailed"));
  await click("mintbot.connections.groupClear");
  await click("mintbot.connections.groupClearConfirm");
  expect(specific.textContent).toContain(uiText("mintbot.connections.groupCleared"));
});

const toolsHost = { ...hostView, groupDefaults: { ...defaults, tools: ["feedback", "references"] as const } };
const enabledHost = { ...toolsHost, groupDefaults: { ...defaults, tools: [...toolsHost.groupDefaults.tools] } };
const toolSwitch = (scope: Element, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(item =>
    item.getAttribute("aria-label") === uiText("mintbot.connections.tool_" + name))!;

it("saves a common tool choice, can disable every tool for one group and restore inheritance", async () => {
  read.mockResolvedValue(enabledHost);
  await render(); await open("feishu");
  const general = await openDialog("groupGeneral");
  const tools = await unfold(general, "groupTools");
  expect(toolSwitch(tools, "web").getAttribute("aria-checked")).toBe("false");
  await act(async () => toolSwitch(tools, "web").click());
  const groupDefaults = { ...defaults, tools: ["web", "feedback", "references"], revision: 5 };
  save.mockResolvedValue({ ...enabledHost, groupDefaults });
  await act(async () => [...general.querySelectorAll("button")].find(b => b.textContent === uiText("ui.MintBot.save"))!.click());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ groupDefaults: expect.objectContaining({ tools: groupDefaults.tools }) }));
  await act(async () => general.querySelector<HTMLButtonElement>("[aria-label]")!.click());
  const override = await openDialog("groupAdvanced");
  const picker = await unfold(override, "groupTools");
  expect(picker.textContent).toContain(uiText("mintbot.connections.groupInherit"));
  for (const name of groupDefaults.tools) await act(async () => toolSwitch(picker, name).click());
  await click("common.done");
  const groups = [{ groupId: publicGroup, duties: "", tools: [] }];
  save.mockResolvedValue({ ...snapshot({ ...feishu, revision: 8, groupChat: { ...feishu.groupChat, groups } }), groupDefaults });
  await act(async () => submit().click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ groupChat: { groups, toolsEdited: true } }));
  const restored = await unfold(await openDialog("groupAdvanced"), "groupTools");
  await click("mintbot.connections.resetTools");
  expect(toolSwitch(restored, "web").getAttribute("aria-checked")).toBe("true");
  await click("common.done");
  save.mockResolvedValue({ ...snapshot({ ...feishu, revision: 9 }), groupDefaults });
  await act(async () => submit().click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ groupChat: { groups: [], toolsEdited: true } }));
});

it("uploads only a selected text file to the selected room, verifies the receipt and scopes removal", async () => {
  read.mockResolvedValue(enabledHost);
  const target = { instanceId: "host", id: "feishu", groupId: publicGroup, revision: 7 };
  const empty = { ...target, references: [], feedback: [] };
  const note = { id: "note", sender: "alias", createdAt: 100, text: "<img src=x> manager-only" };
  const api = vi.fn().mockResolvedValue(empty);
  window.electronAPI.mintBot.hostGroupResources = api;
  await render(); await open("feishu");
  const specific = await openDialog("groupAdvanced");
  expect(api).not.toHaveBeenCalled();
  const panel = await unfold(specific, "groupResources");
  expect(api).toHaveBeenLastCalledWith({ ...target, action: "list" });
  const upload = async (file: File) => act(async () => {
    const input = panel.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await upload(new File(["bad"], "unsupported.exe"));
  await upload(new File([new Uint8Array([0xFF])], "bad.txt"));
  expect(panel.textContent).toContain(uiText("mintbot.connections.invalidReference"));
  expect(api).toHaveBeenCalledTimes(1);
  const name = "常见问答.md", text = "Q: 如何操作？\nA: 点击菜单";
  api.mockResolvedValueOnce({ ...empty, feedback: [note], references: [{ id: "doc", name, bytes: 42 }] });
  await upload(new File([text], name));
  expect(api).toHaveBeenLastCalledWith({ ...target, action: "upload", name, text });
  expect(panel.textContent).toContain(name);
  expect(panel.textContent).toContain(note.text);
  expect(panel.querySelector("img")).toBeNull();
  expect(panel.textContent).not.toContain(text);
  await click("mintbot.connections.removeResource");
  expect(api).toHaveBeenCalledTimes(2);
  api.mockResolvedValueOnce({ ...empty, feedback: [note] });
  await click("mintbot.connections.confirmRemoval");
  expect(api).toHaveBeenLastCalledWith({ ...target, action: "delete-reference", itemId: "doc", confirmed: true });
  expect(panel.textContent).not.toContain(name);
  await click("mintbot.connections.removeResource");
  await click("common.done");
  await selectField(activePanel(), "group", "other");
  const another = await openDialog("groupAdvanced");
  expect(byText("mintbot.connections.confirmRemoval")).toBeUndefined();
  expect(another.textContent).not.toContain(note.text);
  api.mockResolvedValueOnce({ ...empty, feedback: [note] });
  const next = await unfold(another, "groupResources");
  expect(api).toHaveBeenLastCalledWith({ ...target, groupId: "other", action: "list" });
  expect(next.textContent).toContain(uiText("mintbot.connections.groupResourceError"));
  expect(next.textContent).not.toContain(note.text);
  expect(save).not.toHaveBeenCalled();
});

it("guides the current host through a normal platform-specific chat without sharing IDs or files", async () => {
  const send = vi.fn().mockResolvedValue("accepted"), show = vi.fn(), close = vi.fn();
  const view = vi.fn().mockResolvedValue({ generation: "g", sequence: 42, target: { projectId: "p", sessionId: "s" },
    draftAttachments: [{ id: "private" }] });
  Object.assign(window.electronAPI.mintBot, { view, send, open: show });
  read.mockResolvedValue(snapshot({ ...qq, historyCount: 4, autoWake: true }));
  await act(async () => root.render(<MiBoConnectionsSettings instanceId="host" onGuidedChat={close} />));
  await open();
  expect(container.textContent).toContain(uiText("mintbot.connections.history", { name: "QQ", count: 4 }));
  expect(container.textContent).toContain(uiText("mintbot.connections.retained"));
  expect(submit().textContent).toBe(uiText("mintbot.connections.saveChannel", { name: "QQ" }));
  await enter(password(), "private-key");
  await click("mintbot.connections.guide");
  expect(view).not.toHaveBeenCalled();
  expect(password().value).toBe("private-key");
  await click("mintbot.connections.discard");
  await act(async () => { const button = byText("mintbot.connections.guidePlatform"); button.click(); button.click(); });
  expect(send).toHaveBeenCalledExactlyOnceWith(uiText("mintbot.connections.guidePrompt", { name: "QQ" }),
    expect.any(String), { projectId: "p", sessionId: "s" }, [], { instanceId: "host", generation: "g", sequence: 42 });
  expect(show).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it("keeps settings open for unconfirmed delivery and reuses a request for the same host and generation", async () => {
  const send = vi.fn().mockResolvedValueOnce("recorded").mockResolvedValue("accepted"), show = vi.fn(), close = vi.fn();
  const view = vi.fn().mockResolvedValue({ generation: "g", sequence: 10 });
  Object.assign(window.electronAPI.mintBot, { view, send, open: show });
  await act(async () => root.render(<MiBoConnectionsSettings instanceId="host" onGuidedChat={close} />));
  await click("mintbot.connections.guide");
  expect(container.textContent).toContain(uiText("mintbot.connections.guideFailed"));
  expect(close).not.toHaveBeenCalled();
  await click("mintbot.connections.guide");
  expect(send.mock.calls[0]![1]).toEqual(send.mock.calls[1]![1]);
  expect(show).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

const ownerDialog = () => document.querySelector<HTMLElement>('.mintbot-confirm[role="dialog"]');
const dialogAction = (key: string) => [...ownerDialog()!.querySelectorAll('button')].find(b => b.textContent === uiText(key))!;
async function refreshChannel(row: MiBoChannelView) {
  read.mockResolvedValue(snapshot(row));
  await click("mintbot.refreshDevices");
}

it("offers the QR account without a first DM and explicitly enables and binds it in one write", async () => {
  const paired: MiBoChannelView = { ...weixin, autoWake: true, configuredSecrets: ["botToken"], revision: 3, pairingSenderId: "wx-account" };
  read.mockResolvedValue(snapshot({ ...weixin, autoWake: true, login: { loginId: "login", state: "scanned" } }));
  await render();
  await refreshChannel(paired);
  expect(ownerDialog()?.textContent).toContain("wx-account");
  expect(ownerDialog()?.textContent).toContain(uiText("mintbot.connections.enableAndLink"));
  expect(save).not.toHaveBeenCalled();
  save.mockResolvedValue(snapshot({ ...paired, revision: 4, enabled: true, allowedSenders: ["wx-account"], ownerSenderId: "wx-account" }));
  await act(async () => dialogAction("mintbot.connections.confirmOwner").click());
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith({ instanceId: "host", id: "weixin", revision: 3, enabled: true, values: {},
    allowedSenders: ["wx-account"], ownerSenderId: "wx-account" });
  expect(ownerDialog()).toBeNull();
  expect(container.textContent).toContain(uiText("mintbot.connections.ownerBound", { platform: uiText("mintbot.connections.weixin") }));
});

it("shows a live QQ code only for a connected unbound bot; adding a friend or sending a DM never prompts", async () => {
  const row: MiBoChannelView = { ...qq, autoWake: true, qqPairing: { code: "012345", expiresAt: Date.now() + 60_000 }, groupMentionsOpen: true };
  const input = () => container.querySelector<HTMLInputElement>("input[readonly]");
  read.mockResolvedValue(snapshot(row));
  await render(); await open();
  expect(input()?.value).toBe("012345");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await click("common.copy");
    expect(copy).toHaveBeenCalledExactlyOnceWith("012345");
    expect(byText("common.copied")).toBeDefined();
  } finally { copy.mockRestore(); }
  expect(container.textContent).not.toMatch(/群成员 @ 机器人|Group members can mention the bot/u);
  for (const event of [{ pairingSenderId: "friend" }, { lastSenderId: "group-user", lastSenderDirect: false }, { lastSenderId: "private-user", lastSenderDirect: true }]) {
    await refreshChannel({ ...row, ...event });
    expect(input()?.value).toBe("012345");
    expect(ownerDialog()).toBeNull();
    expect(byText("mintbot.connections.confirmOwner")).toBeUndefined();
    expect(byText("mintbot.connections.asOwner")).toBeUndefined();
  }
  for (const status of ["disabled", "connecting", "error"] as const) {
    await refreshChannel({ ...row, status });
    expect(input()).toBeNull();
  }
  await refreshChannel({ ...row, enabled: false });
  expect(input()).toBeNull();
  await refreshChannel({ ...row, qqPairing: undefined });
  expect(input()).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("counts down from the host deadline, hides an expired QQ code and displays the new one on refresh", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const row = { ...qq, autoWake: true, qqPairing: { code: "001237", expiresAt: now + 1800 } };
  read.mockResolvedValue(snapshot(row));
  await render();
  expect(container.textContent).toContain(uiText("mintbot.connections.qqPairRemaining", { seconds: 2 }));
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(container.textContent).toContain(uiText("mintbot.connections.qqPairRemaining", { seconds: 1 }));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(container.querySelector("input[readonly]")).toBeNull();
  expect(container.textContent).toContain(uiText("mintbot.connections.qqPairExpired"));
  await refreshChannel({ ...row, qqPairing: { code: "097662", expiresAt: Date.now() + 60_000 } });
  expect(container.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("097662");
  expect(container.textContent).toContain(uiText("mintbot.connections.qqPairRemaining", { seconds: 60 }));
  expect(save).not.toHaveBeenCalled();
});

it("recovers QQ alerts in management settings and refreshes counts without showing message content", async () => {
  vi.useFakeTimers();
  let notify!: Parameters<NonNullable<typeof window.electronAPI.mintBot.onGroupTrafficAlert>>[0];
  const off = vi.fn();
  window.electronAPI.mintBot.onGroupTrafficAlert = listener => { notify = listener; return off; };
  const now = Date.now();
  const group = {
    channel: "qq" as const, groupId: "room-1", received: 10, blocked: 2, lastAt: now,
    alert: { id: "warning-1", kind: "member" as const, member: "abcde123", count: 8, at: now, lastAt: now },
    text: "private-inbound-message",
  };
  read.mockResolvedValueOnce({ ...snapshot(qq, weixin), groupTraffic: [group] });
  await render(); await open("qq");
  const panel = container.querySelector('section[aria-label="' + uiText("mintbot.connections.trafficTitle") + '"]')!;
  expect(panel.textContent).toContain("room-1");
  expect(panel.textContent).not.toContain("abcde123");
  expect(panel.textContent).toContain(uiText("mintbot.connections.trafficTotal", { received: 10, blocked: 2 }));
  expect(panel.textContent).not.toContain(group.text);
  const next = { ...group, received: 21, alert: { ...group.alert, kind: "group" as const, count: 20 } };
  read.mockResolvedValueOnce({ ...snapshot(qq, weixin), groupTraffic: [next] });
  await act(async () => { notify(next); notify(next); await vi.advanceTimersByTimeAsync(200); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(panel.textContent).toContain(uiText("mintbot.connections.trafficGroup", { count: 20 }));
  expect(panel.textContent).not.toContain("abcde123");
  await act(async () => root.render(null));
  expect(off).toHaveBeenCalledOnce();
});

it("keeps the right-hand Lucide arrows independent for nested group tools", async () => {
  read.mockResolvedValue(enabledHost);
  await render(); await open("feishu");
  const style = document.createElement("style");
  style.textContent = readFileSync("app/renderer/src/components/settings/SettingsSummary.css", "utf8");
  document.head.appendChild(style);
  try {
    const general = await openDialog("groupGeneral");
    const tools = general.querySelector("details")!;
    const checkArrow = (details: Element, open: boolean) => {
      const summary = details.querySelector("summary")!;
      const right = summary.querySelector(".lucide-chevron-right")!;
      const down = summary.querySelector(".lucide-chevron-down")!;
      expect(summary.classList.contains("list-none")).toBe(true);
      expect(summary.firstElementChild?.nextElementSibling).toBe(right.parentElement);
      expect(summary.classList.contains("gap-1")).toBe(true);
      expect(getComputedStyle(right).display === "none").toBe(open);
      expect(getComputedStyle(down).display === "none").toBe(!open);
    };
    expect(tools.querySelector("summary")?.textContent).toContain(uiText("mintbot.connections.groupTools"));
    checkArrow(tools, false);
    await unfold(general, "groupTools");
    checkArrow(tools, true);
  } finally {
    style.remove();
  }
});


it("lists connection platforms in the fixed owner-facing order", async () => {
  const ids = ["lark", "wecom", "dingtalk", "feishu"] as const;
  const platforms = ids.map(id => ({ ...qq, id, name: id }));
  read.mockResolvedValue(snapshot(...platforms, qq, weixin));
  await render();
  const nav = container.querySelector("nav");
  const entries = Array.from(nav?.querySelectorAll("button") ?? []).map(button => {
    const panel = container.querySelector<HTMLElement>(`[id="${button.getAttribute("aria-controls")}"]`);
    return panel?.getAttribute("aria-label");
  });
  expect(entries).toEqual([
    uiText("mintbot.connections.weixin"), uiText("mintbot.connections.qq"), uiText("mintbot.connections.feishu"),
    uiText("mintbot.connections.dingtalk"), uiText("mintbot.connections.wecom"), uiText("mintbot.connections.lark"),
  ]);
});


it("prefers a group name when available and keeps the full ID in details", async () => {
  const room = "fixture-group-0123456789ABCDEF";
  const row = { ...feishu, groupChat: { knownGroupIds: [room], lastGroupId: room, groups: [],
    groupNames: { [room]: "产品讨论群" } } };
  read.mockResolvedValue({ ...snapshot(row), groupDefaults: defaults });
  await render();
  const trigger = activePanel().querySelector('button[id$="-group"]')!;
  expect(trigger.textContent).toContain("产品讨论群");
  expect(trigger.textContent).not.toContain(room);
  const more = await openDialog("groupAdvanced");
  const details = await unfold(more, "groupIdDetails");
  expect(details.textContent).toContain(room);
});


it("does not show group configuration on personal WeChat even when other platforms support it", async () => {
  read.mockResolvedValue({ ...snapshot(feishu, weixin), groupDefaults: defaults });
  await render(); await open("feishu");
  expect(byText("mintbot.connections.groupGeneral")).toBeDefined();
  await open("weixin");
  expect(byText("mintbot.connections.groupGeneral")).toBeUndefined();
  expect(activePanel().querySelector('button[id$="-group"]')).toBeNull();
  await open("feishu");
  expect(byText("mintbot.connections.groupGeneral")).toBeDefined();
});

it("places the confirmed platform display switch below the connection panels, absent on legacy hosts",async()=>{
  const find=()=>container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${uiText("mintbot.connections.showPlatformChat")}"]`);
  await render();expect(find()).toBeNull();
  await act(async()=>root.render(null));
  const result=(enabled:boolean,revision:number)=>({...snapshot(qq,weixin),platformChatDisplay:{enabled,revision}});
  read.mockResolvedValue(result(false,0));save.mockResolvedValueOnce(result(true,1)).mockResolvedValueOnce(result(false,2));
  await render();
  expect(find()?.getAttribute("aria-checked")).toBe("false");
  expect(activePanel().compareDocumentPosition(find()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async()=>find()!.click());
  expect(save).toHaveBeenLastCalledWith({id:"chat-display",instanceId:"host",revision:0,enabled:true});
  expect(find()?.getAttribute("aria-checked")).toBe("true");
  await act(async()=>find()!.click());expect(find()?.getAttribute("aria-checked")).toBe("false");
});
