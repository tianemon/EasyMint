// @vitest-environment happy-dom
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {MiBoBackgroundPersonalization} from "./MiBoBackgroundPersonalization";

let host:HTMLDivElement,root:Root;
const api=vi.fn(),manual=vi.fn();
const initial={configured:false,enabled:false,memoryEnabled:true,dailyRequests:1};
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  api.mockReset();manual.mockReset();
  Object.assign(window,{electronAPI:{mintBot:{backgroundPersonalization:api,savePersonaSettings:manual,saveMemory:manual}}});
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=()=>act(async()=>root.render(<MiBoBackgroundPersonalization instanceId="example"/>));
const toggle=()=>host.querySelector<HTMLButtonElement>('[role="switch"]')!;

it("only controls billable background work and reflects the host receipt after a retry",async()=>{
  api.mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({...initial,configured:true,enabled:true});
  await render();
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(host.textContent).toContain("没有候选不调用模型");
  expect(host.textContent).toContain("1 次");
  expect(host.textContent).not.toMatch(/手动|固定人格|试聊|润色/u);
  await act(async()=>toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await act(async()=>host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  await act(async()=>toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(api).toHaveBeenLastCalledWith("example",true);
  expect(manual).not.toHaveBeenCalled();
});

it("does not claim the new budget for an older host or implicitly enable disabled memory",async()=>{
  api.mockResolvedValueOnce({...initial,dailyRequests:undefined,memoryEnabled:false});
  await render();
  expect(toggle().disabled).toBe(true);
  expect(host.textContent).toContain("未提供每日上限");
  expect(host.textContent).not.toContain("1 次");
});

it("shows only the host's usage and pending work and refreshes on memory changes without polling",async()=>{
  let notify!:()=>void;
  const off=vi.fn();
  window.electronAPI.mintBot.onMemoryChanged=fn=>{notify=fn;return off;};
  api.mockResolvedValueOnce({...initial,usage:{calls:2,pending:3,failed:true}})
    .mockResolvedValueOnce({...initial,enabled:true,configured:true,usage:{calls:3,pending:0,failed:false}});
  await render();
  expect(host.textContent).toContain("今天已用 2 次");
  expect(host.textContent).toContain("待整理 3 条候选");
  expect(host.textContent).toContain("只收集新的候选");
  expect(host.textContent).toContain("上一次整理未完成");
  await act(async()=>notify());
  expect(host.textContent).toContain("今天已用 3 次");
  expect(host.textContent).not.toMatch(/积压|上一次整理未完成/u);
  expect(api).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(1);
  await act(async()=>root.render(null));
  expect(off).toHaveBeenCalledOnce();
});

it("rereads the host when a peer changes the switch during a pending save",async()=>{
  let notify!:()=>void,finish!:(value:typeof initial)=>void;
  window.electronAPI.mintBot.onProviderSettingsChanged=fn=>{notify=fn;return ()=>{};};
  api.mockResolvedValueOnce(initial).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;})).mockResolvedValueOnce(initial);
  await render();
  await act(async()=>toggle().click());
  await act(async()=>{notify();notify();finish({...initial,configured:true,enabled:true});});
  expect(api.mock.calls).toEqual([["example",undefined],["example",true],["example",undefined]]);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});


it("uses only the memory switch regardless of a legacy portrait setting on the host",async()=>{
  api.mockResolvedValueOnce({...initial,portraitConfigured:true,portraitEnabled:false,memoryEnabled:false});
  await act(async()=>root.render(<MiBoBackgroundPersonalization instanceId="example" section="memory"/>));
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  api.mockResolvedValueOnce({...initial,memoryEnabled:true});
  await act(async()=>toggle().click());
  expect(api).toHaveBeenLastCalledWith("example",{memory:true});
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(manual).not.toHaveBeenCalled();
});
