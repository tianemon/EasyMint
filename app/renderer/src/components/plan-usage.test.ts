// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as confirmation from "./ui/ConfirmDialog";
import { PlanUsageButton, usageTip } from "./PlanUsageButton";
import { useSettingsStore } from "../stores/settings-store";
import type { ApiProvidersData } from "@shared/platform-presets";

let container: HTMLDivElement;
let root: Root;
const snapshot = vi.fn();
const codexQuota = vi.fn();
const fetchBalance = vi.fn();
const providers: ApiProvidersData = { current: "codex", configs: {
  codex: { id: "codex", name: "Codex", presetId: "openai-codex", authType: "oauth", apiKey: "", model: "gpt", models: ["gpt"], createdAt: 0 },
  deepseek: { id:"deepseek",name:"DeepSeek",presetId:"deepseek",apiKey:"",model:"deepseek-chat",models:["deepseek-chat"],createdAt:0 },
  api: { id: "api", name: "API", presetId: "openai", apiKey: "", model: "gpt", models: ["gpt"], createdAt: 0 },
} };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  snapshot.mockReset().mockResolvedValue({ok:false,reason:"unavailable"});
  const usage = async (providerId:string, force:boolean, cachedOnly?:boolean) => {
    if (cachedOnly) return snapshot(providerId, force);
    if (providerId === "codex") {
      const result = await codexQuota(force);
      return result.ok ? {ok:true, providerId, codex:result.quota, rows:[], updatedAt:0} : result;
    }
    const result = await fetchBalance(force);
    return result ? {ok:true, providerId, updatedAt:0, rows:result.balance_infos.map((row:{currency:string;total_balance:string}) =>
      ({unit:"money", currency:row.currency, value:row.total_balance}))} : {ok:false,reason:"unavailable"};
  };
  Object.assign(window, { electronAPI: { provider: { usage } } });
  codexQuota.mockReset();
  fetchBalance.mockReset();
  useSettingsStore.setState({ apiProviders: providers });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads subscription windows from its own entry without a session and dismisses on provider switch", async () => {
  codexQuota.mockResolvedValue({ ok: true, quota: { plan: "plus", primary: { usedPercent: 25, windowSeconds: 18000, reached: false }, secondary: { usedPercent: 60, windowSeconds: 604800, reached: false }, credits: { available: 0, items: [] }, fetchedAt: 0 } });
  await act(async () => root.render(createElement(PlanUsageButton)));
  expect(codexQuota).not.toHaveBeenCalled();
  await act(async () => container.querySelector("button")!.click());
  // 标题带套餐等级（去括号，档位单独一段）；界面按剩余展示：已用 25% / 60% → 剩余 75% / 40%
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Codex 套餐");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Plus");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("75%");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("40%");
  const windows = [...document.querySelectorAll('[data-quota-window]')];
  expect(windows[0]?.textContent).toContain("5 小时额度");
  expect(windows[1]?.textContent).toContain("每周额度");
  expect(codexQuota).toHaveBeenCalledTimes(1);
  const popup = document.querySelector('[role="dialog"]')!;
  expect(popup.parentElement).toBe(container.firstElementChild);
  expect(popup.hasAttribute("aria-modal")).toBe(false);
  expect(container.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  await act(async () => useSettingsStore.setState({ apiProviders: { ...providers, current: "api" } }));
  expect(container.textContent).toBe("");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => useSettingsStore.setState({ apiProviders: providers }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows a loading state, then allows retry after an unavailable quota response", async () => {
  let resolveQuota!: (value: unknown) => void;
  codexQuota.mockImplementationOnce(() => new Promise(resolve => { resolveQuota = resolve; }));
  await act(async () => root.render(createElement(PlanUsageButton)));
  await act(async () => container.querySelector("button")!.click());
  const rows = [...document.querySelectorAll('[data-quota-window]')];
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("套餐额度");
  expect(rows.every(row => row.textContent?.includes("剩余 —"))).toBe(true);
  // 每组是「额度名 → 剩余值 → 重置时间」的顺序（时间在数值下方）
  const rowText = rows[0]?.textContent ?? "";
  expect(rowText.indexOf("套餐额度")).toBeLessThan(rowText.indexOf("剩余"));
  expect(rowText.indexOf("剩余")).toBeLessThan(rowText.indexOf("重置"));
  expect(document.querySelector('[data-quota-section]')?.getAttribute("aria-busy")).toBe("true");
  await act(async () => resolveQuota({ ok: false, reason: "network" }));
  const retry = document.querySelector<HTMLButtonElement>('[role="status"] button');
  expect(retry).not.toBeNull();
  codexQuota.mockResolvedValueOnce({ ok: true, quota: { credits: { available: 0, items: [] }, fetchedAt: 0 } });
  await act(async () => retry!.click());
  expect(codexQuota).toHaveBeenLastCalledWith(true);
  expect([...document.querySelectorAll('[data-quota-window]')]).toEqual(rows);
  // 成功后错误条整条移除：不再用固定高度空行撑出弹窗底部的空白
  expect(document.querySelector('[role="status"]')).toBeNull();
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(container.querySelector("button"));
  codexQuota.mockResolvedValueOnce(quotaResponse(10));
  await act(async () => container.querySelector("button")!.click());
  await act(async () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("shows a weekly primary window and names it correctly in the reset confirmation",async()=>{
  codexQuota.mockResolvedValue({ok:true,quota:{plan:"prolite",primary:{usedPercent:46,windowSeconds:604800,reached:false},credits:{available:1,items:[]},fetchedAt:0}});
  const confirm=vi.spyOn(confirmation,"confirmDialog").mockResolvedValue(false);
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  const rows=[...document.querySelectorAll('[data-quota-window]')];
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("每周额度");
  expect(rows[0]?.textContent).toContain("剩余 54%");
  expect(rows[0]?.textContent).not.toContain("5 小时额度");
  const reset=[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button=>button.textContent==="使用一次重置")!;
  await act(async()=>reset.click());
  const message=confirm.mock.calls[0]?.[0].message;
  expect(message).toContain("每周额度");
  expect(message).not.toContain("5 小时");
});

it("shows a single 5-hour window without inventing a weekly window",async()=>{
  codexQuota.mockResolvedValue({ok:true,quota:{primary:{usedPercent:25,windowSeconds:18000,reached:false},credits:{available:0,items:[]},fetchedAt:0}});
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  const rows=[...document.querySelectorAll('[data-quota-window]')];
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain("5 小时额度");
  expect(rows[0]?.textContent).toContain("剩余 75%");
  expect(rows[0]?.textContent).not.toContain("每周额度");
});

const quotaResponse = (usedPercent: number) => ({ ok: true, quota: { primary: {usedPercent,windowSeconds:18000,reached:false},secondary:{usedPercent:61,windowSeconds:604800,reached:false},credits:{available:0,items:[]},fetchedAt:0} });

it("updates only values on refresh, keeps the last usage on failure, and stops polling when closed", async () => {
  vi.useFakeTimers();
  Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
  let push!:(value:unknown)=>void;
  Object.assign(window.electronAPI.provider,{onUsageChanged:(cb:(id:string,r:unknown)=>void)=>{push=r=>cb("codex",r);return ()=>{};}});
  codexQuota.mockResolvedValue(quotaResponse(88));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  const rows=[...document.querySelectorAll('[data-quota-window]')];
  expect(rows[0]?.textContent).toContain("剩余 12%");
  expect(rows[0]?.textContent).not.toContain("39%");
  await act(async()=>push({ok:true, providerId:"codex", rows:[], updatedAt:1, codex:quotaResponse(90).quota}));
  expect(rows[0]?.textContent).toContain("剩余 10%");
  expect([...document.querySelectorAll('[data-quota-window]')]).toEqual(rows);
  await act(async()=>push({ok:false,reason:"unavailable"}));
  expect(rows[0]?.textContent).toContain("剩余 10%");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("上次用量");
  await act(async()=>container.querySelector("button")!.click());
  const count=codexQuota.mock.calls.length;
  await act(async()=>{vi.advanceTimersByTime(120_000);});
  expect(codexQuota).toHaveBeenCalledTimes(count);
});

it("does not overlap periodic requests or let a closed popup overwrite a newer one", async () => {
  vi.useFakeTimers();
  let resolveOld!: (value: unknown)=>void;
  codexQuota.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>{vi.advanceTimersByTime(120_000);});
  expect(codexQuota).toHaveBeenCalledTimes(1);
  await act(async()=>container.querySelector("button")!.click());
  codexQuota.mockResolvedValueOnce(quotaResponse(42));
  await act(async()=>container.querySelector("button")!.click());
  expect(document.querySelector('[data-quota-window="primary"]')?.textContent).toContain("剩余 58%");
  await act(async()=>resolveOld(quotaResponse(99)));
  expect(document.querySelector('[data-quota-window="primary"]')?.textContent).toContain("剩余 58%");
});

it("reloads fresh usage after reset without a second focus-triggered poll",async()=>{
  const initial=quotaResponse(90);initial.quota.credits.available=1;
  const consumed=vi.fn().mockResolvedValue({code:"reset",windowsReset:2});
  Object.assign(window.electronAPI.provider,{codexConsumeReset:consumed});
  codexQuota.mockResolvedValueOnce(initial);
  let confirm!: (value:boolean)=>void;
  vi.spyOn(confirmation,"confirmDialog").mockImplementationOnce(()=>new Promise(resolve=>{confirm=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  const reset=[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button=>button.textContent==="使用一次重置")!;
  await act(async()=>reset.click());
  await act(async()=>window.dispatchEvent(new Event("focus")));
  expect(codexQuota).toHaveBeenCalledTimes(1);
  codexQuota.mockResolvedValueOnce(quotaResponse(0));
  await act(async()=>confirm(true));
  expect(consumed).toHaveBeenCalledTimes(1);
  expect(codexQuota).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[data-quota-window="primary"]')?.textContent).toContain("剩余 100%");
});

it("uses the same account entry for DeepSeek balances and keeps all reported currencies",async()=>{
  useSettingsStore.setState({apiProviders:{...providers,current:"deepseek"}});
  fetchBalance.mockResolvedValue({balance_infos:[{currency:"CNY",total_balance:"0.00"},{currency:"USD",total_balance:"12.34"}]});
  await act(async()=>root.render(createElement(PlanUsageButton)));
  expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("余额与额度");
  expect(fetchBalance).not.toHaveBeenCalled();
  await act(async()=>container.querySelector("button")!.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("DeepSeek 账户余额");
  expect(document.querySelector('[data-account-balance]')?.textContent).toContain("CNY 0.00");
  expect(document.querySelector('[data-account-balance]')?.textContent).toContain("USD 12.34");
  expect(codexQuota).not.toHaveBeenCalled();
  await act(async()=>useSettingsStore.setState({apiProviders:providers}));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(codexQuota).not.toHaveBeenCalled();
  expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("余额与额度");
});
it("does not let a delayed previous-account balance leak into the Codex popup",async()=>{
  let resolveOld!:(value:unknown)=>void;
  useSettingsStore.setState({apiProviders:{...providers,current:"deepseek"}});
  fetchBalance.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>useSettingsStore.setState({apiProviders:providers}));
  codexQuota.mockResolvedValue(quotaResponse(25));
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>resolveOld({balance_infos:[{currency:"CNY",total_balance:"999.00"}]}));
  expect(document.querySelector('[data-account-balance]')).toBeNull();
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("999.00");
  expect(document.querySelector('[data-quota-section]')).not.toBeNull();
});
it("keeps the balance row visible on unavailable data and supports retry",async()=>{
  useSettingsStore.setState({apiProviders:{...providers,current:"deepseek"}});
  fetchBalance.mockResolvedValueOnce(null);
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  expect(document.querySelector('[data-account-balance]')?.textContent).toContain("账户余额");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("无法刷新余额");
  fetchBalance.mockResolvedValueOnce({balance_infos:[{currency:"CNY",total_balance:"110.00"}]});
  await act(async()=>document.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  expect(document.querySelector('[data-account-balance]')?.textContent).toContain("CNY 110.00");
  expect(document.querySelector('[role="status"]')).toBeNull();
});

it("coalesces DeepSeek refreshes and clears its timer when the account popup closes",async()=>{
  vi.useFakeTimers();
  Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
  useSettingsStore.setState({apiProviders:{...providers,current:"deepseek"}});
  let finish!:(value:unknown)=>void;
  fetchBalance.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>{vi.advanceTimersByTime(120_000);});
  expect(fetchBalance).toHaveBeenCalledTimes(1);
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>{vi.advanceTimersByTime(120_000);finish({balance_infos:[{currency:"CNY",total_balance:"42.00"}]});});
  expect(fetchBalance).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-account-balance]')).toBeNull();
});

it("renders a saved snapshot first on every open, refreshes even within a minute and clears it on auth loss", async()=>{
  const saved = (used:number)=>({ok:true,providerId:"codex",updatedAt:1,rows:[],codex:{...quotaResponse(used).quota,plan:"plus"}});
  snapshot.mockResolvedValueOnce(saved(20)).mockResolvedValueOnce(saved(44));
  let finish!:(result:unknown)=>void;
  codexQuota.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  const toggle=()=>act(async()=>container.querySelector("button")!.click());
  await toggle();
  expect(snapshot).toHaveBeenCalledWith("codex",false);
  expect(container.textContent).toContain("80%");expect(container.textContent).toContain("Plus");
  await act(async()=>finish(quotaResponse(44)));
  expect(container.textContent).toContain("56%");
  await toggle();await toggle();
  expect(codexQuota.mock.calls).toEqual([[true],[true]]);
  expect(container.textContent).toContain("56%");
  await act(async()=>finish({ok:false,reason:"auth"}));
  expect(container.textContent).not.toContain("56%");expect(container.textContent).not.toContain("Plus");
});

it("ignores a delayed snapshot after closing and switching accounts",async()=>{
  let finish!:(result:unknown)=>void;
  snapshot.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  await act(async()=>root.render(createElement(PlanUsageButton)));
  await act(async()=>container.querySelector("button")!.click());
  await act(async()=>useSettingsStore.setState({apiProviders:{...providers,current:"deepseek"}}));
  await act(async()=>finish({ok:true,providerId:"codex",codex:quotaResponse(44).quota}));
  expect(codexQuota).not.toHaveBeenCalled();expect(container.textContent).not.toContain("56%");
});

it("formats remaining quota and money in the existing tooltip without issuing a hover query",async()=>{
  vi.useFakeTimers();
  const saved={ok:true as const,providerId:"codex",updatedAt:0,rows:[{id:"primary",label:"fiveHour" as const,unit:"usedPercent" as const,value:"25"}]};
  snapshot.mockResolvedValue(saved);
  Object.assign(window.electronAPI.provider,{onUsageChanged:()=>()=>{}});
  await act(async()=>root.render(createElement(PlanUsageButton)));
  expect(snapshot).toHaveBeenCalledTimes(1);
  await act(async()=>container.querySelector("button")!.dispatchEvent(new MouseEvent("mouseover",{bubbles:true})));
  await act(async()=>{vi.advanceTimersByTime(240);});
  expect(container.querySelector('[role="tooltip"]')?.textContent).toContain("剩余 75%");
  expect(snapshot).toHaveBeenCalledTimes(1);expect(codexQuota).not.toHaveBeenCalled();
  expect(usageTip({...saved,rows:[{id:"c",label:"balance",unit:"money",currency:"CNY",value:"0.00"}]})).toContain("CNY 0.00");
});

it("tracks the lowest remaining percentage with a single needle, including zero, thresholds and non-quota fallback", async()=>{
  const listeners = new Set<(id:string,result:unknown)=>void>();
  Object.assign(window.electronAPI.provider,{onUsageChanged:(cb:(id:string,result:unknown)=>void)=>{listeners.add(cb);return ()=>listeners.delete(cb);}});
  await act(async()=>root.render(createElement(PlanUsageButton)));
  const gauge=()=>container.querySelector<SVGSVGElement>("svg[data-remaining]");
  const update=(value:string,unit="remainingPercent")=>act(async()=>{
    for(const cb of listeners)cb("codex",{ok:true,providerId:"codex",rows:[{id:"weekly",label:"weekly",unit,value},
      ...(unit==="money" ? [] : [{id:"primary",label:"fiveHour",unit:"usedPercent",value:"25"}])]});
  });
  expect(gauge()).toBeNull();
  await update("80");
  const icon=gauge()!;
  expect(icon.dataset.remaining).toBe("75");
  expect(icon.querySelector("[stroke-dasharray]")?.getAttribute("stroke-dashoffset")).toBe("25");
  expect(icon.querySelector<SVGElement>("path[style]")?.style.transform).toBe("rotate(60deg)");
  for(const [value,token] of [["20","accent"],["19","warning"],["10","warning"],["9","danger"],["0","danger"]]){
    await update(value!);expect(gauge()).toBe(icon);expect(icon.style.color).toBe(`var(--color-${token})`);
  }
  expect(icon.querySelector("[stroke-dasharray]")?.getAttribute("opacity")).toBe("0");
  await update("12","money");expect(gauge()).toBeNull();
  expect(container.querySelector("svg")?.getAttribute("width")).toBe("18");
  expect(codexQuota).not.toHaveBeenCalled();
});
