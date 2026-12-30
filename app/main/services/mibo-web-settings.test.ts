import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { isToolEnabled, setMiBoWebSettingsRoot } from "./api-clients";
import { Store } from "./store";
import { exchangeMiBoInvitation, makeMiBoInvitation, MiBoLink, rpcRequest } from "./mibo-link";
import { localWebEnabled, miBoWebSettings } from "./mibo-web-settings";

const rootPaths: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const path of rootPaths.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mibo-web-settings-"));
  rootPaths.push(root);
  return { root, store: new Store(root) };
}
it("routes write-only credentials across paired personal clients without probing the provider", async () => {
  const { root, store } = fixture();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const link: MiBoLink = new MiBoLink(root, undefined, (method, args, clientId) => method === "host-web-settings" ? api.read() :
    api.save(args[0], () => Boolean(clientId && link.access(clientId)?.manage)), async () => ({}), () => {});
  const api = miBoWebSettings(store, link.instanceId);
  try {
    const url = "http://127.0.0.1:" + await link.listen("127.0.0.1", 0);
    const owner = await exchangeMiBoInvitation(url, makeMiBoInvitation(root));
    const other = await exchangeMiBoInvitation(url, makeMiBoInvitation(root));
    const read = { method: "host-web-settings" };
    const view = await rpcRequest<ReturnType<typeof api.read>>(url, "/chat", owner.credential, read);
    expect(view).toMatchObject({ configured: { tavily: false }, provider: "tavily", fetchProvider: "tavily" });
    const next = { ...view, keys: { tavily: "fixture-key-use-on-host" } };
    const { configured: _, keyLengths: _lengths, ...draft } = next;
    const change = { method: "save-host-web-settings", args: [draft] };
    await expect(rpcRequest(url, "/chat", other.credential, read)).resolves.toEqual(view);
    await expect(rpcRequest(url, "/chat", other.deviceCredential, change)).rejects.toThrow("配对");
    await expect(rpcRequest(url, "/chat", undefined, change)).rejects.toThrow("配对");
    expect(fetch).not.toHaveBeenCalled();
    const result = await rpcRequest(url, "/chat", other.credential, change);
    await expect(rpcRequest(url, "/chat", owner.credential, read)).resolves.toEqual(result);
    expect(result).toMatchObject({ configured: { tavily: true }, keyLengths: {tavily:"fixture-key-use-on-host".length} });
    expect(JSON.stringify(result)).not.toContain("fixture-key-use-on-host");
    expect(fetch).not.toHaveBeenCalled();
    expect(store.getWebAccessSettings().keys.tavily).toBe("fixture-key-use-on-host");
    await expect(rpcRequest(url, "/chat", owner.credential, change)).rejects.toThrow("已更新");
  } finally { await link.close(); }
});

it("does not accept a key over plaintext when bound to the network", async () => {
  const { root } = fixture();
  const invoke = vi.fn();
  const link = new MiBoLink(root, undefined, invoke, async () => ({}), () => {});
  try {
    const url = "http://127.0.0.1:" + await link.listen("0.0.0.0", 0);
    const owner = await exchangeMiBoInvitation(url, makeMiBoInvitation(root));
    await expect(rpcRequest(url, "/chat", owner.credential, { method: "save-host-web-settings", args: [] })).rejects.toThrow("加密");
    expect(invoke).not.toHaveBeenCalled();
  } finally { await link.close(); }
});

it("keeps stored keys on invalid writes, wrong host, stale revision, and non-manager access", async () => {
  const { store } = fixture();
  const api = miBoWebSettings(store, randomUUID());
  store.updateWebAccessSettings({ action: "saveKey", provider: "tavily", key: "old-working-key" });
  const { revision, instanceId } = api.read();
  const draft = { revision, instanceId, action: "saveKey", provider: "tavily", key: "fixture-key-never-echo" };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(api.save({ ...draft, instanceId: randomUUID() }, () => true)).rejects.toThrow("主机已切换");
  await expect(api.save({ ...draft, key: "broken key" }, () => true)).rejects.toThrow("服务配置无效");
  await expect(api.save(draft, () => false)).rejects.toThrow("管理设备");
  store.updateWebAccessSettings({ action: "saveKey", provider: "deepseek", key: "changed-on-other-device" });
  await expect(api.save(draft, () => true)).rejects.toThrow("服务配置已更新");
  expect(store.getWebAccessSettings().keys.tavily).toBe("old-working-key");
  expect(fetch).not.toHaveBeenCalled();
});

it("saves Tavily after Doubao without selecting it, probing a provider, or echoing either key", async () => {
  const { store } = fixture();
  store.updateWebAccessSettings({ action: "saveKey", provider: "doubao", key: "working-doubao" });
  store.updateWebAccessSettings({ action: "select", provider: "doubao" });
  store.updateWebAccessSettings({ action: "selectFetch", provider: "doubao" });
  const api = miBoWebSettings(store, randomUUID());
  const { instanceId, revision } = api.read();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const result = await api.save({ instanceId, revision, action: "saveKey", provider: "tavily", key: "independent-tavily" }, () => true);
  expect(result).toMatchObject({ provider: "doubao", fetchProvider: "doubao", configured: { doubao: true, tavily: true } });
  expect(JSON.stringify(result)).not.toMatch(/working-doubao|independent-tavily/);
  expect(store.getWebAccessSettings().keys.doubao).toBe("working-doubao");
  expect(store.getWebAccessSettings().keys.tavily).toBe("independent-tavily");
  await expect(api.save({ instanceId, revision: result.revision, provider: "tavily", fetchProvider: "doubao", keys: {} },
    () => true)).resolves.toMatchObject({ provider: "tavily", fetchProvider: "doubao" });
  expect(fetch).not.toHaveBeenCalled();
});

it("isolates a local host's runtime web credentials and routing from EasyMint",async()=>{
  const {root,store}=fixture();
  const local=new Store(join(root,"mintbot"));
  store.updateWebAccessSettings({action:"saveKey",provider:"tavily",key:"desktop-only"});
  setMiBoWebSettingsRoot(local.getDataDir());
  try {
    const config=miBoWebSettings(local,randomUUID());
    expect(config.read().configured.tavily).toBe(false);
    expect(isToolEnabled("webSearch")).toBe(false);
    const {instanceId,revision}=config.read();
    await config.save({instanceId,revision,provider:"deepseek",fetchProvider:"off",keys:{deepseek:"host-key"}},()=>true);
    expect(isToolEnabled("webSearch")).toBe(true);
    expect(isToolEnabled("webFetch")).toBe(false);
    expect(store.getWebAccessSettings()).toMatchObject({provider:"tavily",keys:{tavily:"desktop-only",deepseek:""}});
  } finally {setMiBoWebSettingsRoot(undefined);}
});


it("retains saved web switches from 0.2.6 and enables local web when absent", () => {
  const oldSettings = {
    "project-read": true, "project-work": false, dispatch: false, web: false, memory: true, schedule: true,
    "memory-maintenance": false, "follow-up": false, "automatic-discovery": false, "idle-compaction": false,
    "host-info": false,
  };
  expect(localWebEnabled({})).toBe(true);
  expect(localWebEnabled({schedule:false})).toBe(true);
  expect(localWebEnabled(oldSettings)).toBe(false);
  expect(localWebEnabled({...oldSettings,web:true})).toBe(true);
  expect(localWebEnabled({...oldSettings,webExplicit:true})).toBe(false);
  expect(localWebEnabled({web:false})).toBe(false);
});
