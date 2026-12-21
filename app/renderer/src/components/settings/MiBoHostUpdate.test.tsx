// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {it,expect,vi} from "vitest";
import type {MiBoHostUpdate} from "@shared/mibo-runtime";
import {uiText} from "../../lib/i18n";
import {MiBoHostUpdateSettings} from "./MiBoHostUpdate";

it("only offers a known update, sends its instance and version, and hides the CTA once the service confirms",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const el=document.body.appendChild(document.createElement("div")), root=createRoot(el), saved=window.electronAPI;
  let emit:((offer?:MiBoHostUpdate)=>void)|undefined;
  const deviceSettings=vi.fn(async()=>({status:"done"}));
  const off=vi.fn();
  Object.assign(window,{electronAPI:{mintBot:{availability:async()=>({enabled:true}),onHostUpdate:(fn:typeof emit)=>{emit=fn;return off;},deviceSettings}}});
  try {
    await act(async()=>root.render(createElement(MiBoHostUpdateSettings)));
    expect(el.textContent).toBe("");
    const offer:MiBoHostUpdate={instanceId:"fixture",current:"1.8.0",available:"1.9.0",actionable:true,liveProgress:true,detail:"mibo.update.restart",
      progress:{step:"verifying",confirmed:true,triggeredBy:"Previous desktop"}};
    await act(async()=>emit?.(offer));
    expect(el.textContent).toContain("1.8.0 → 1.9.0");
    expect(el.querySelector(".mibo-update-progress, bdi")).toBeNull();
    await act(async()=>el.querySelector("button")!.click());
    expect(deviceSettings).toHaveBeenCalledWith({action:"update-host",instanceId:"fixture",version:"1.9.0"});
    await act(async()=>emit?.({...offer,actionable:false,current:"1.9.0",available:undefined,detail:"mibo.update.current"}));
    expect(el.querySelector("button")).toBeNull();expect(el.textContent).toContain("1.9.0");
  } finally {await act(async()=>root.unmount());expect(off).toHaveBeenCalledOnce();el.remove();Object.assign(window,{electronAPI:saved});vi.unstubAllGlobals();}
});

it("shows measured transfers, the actual device label and a failure/rollback without filling unproven steps",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const el=document.body.appendChild(document.createElement("div")), root=createRoot(el), saved=window.electronAPI;
  let emit:((offer?:MiBoHostUpdate)=>void)|undefined;
  const deviceSettings=vi.fn(async()=>({status:"done"}));
  Object.assign(window,{electronAPI:{mintBot:{availability:async()=>({enabled:true}),onHostUpdate:(fn:typeof emit)=>{emit=fn;return ()=>{};},deviceSettings}}});
  const step=(name:string)=>el.querySelector<HTMLElement>(`[data-step="${name}"]`)!;
  const update={instanceId:"host",current:"0.2.1",target:"0.2.2",actionable:false,liveProgress:true};
  try {
    await act(async()=>root.render(createElement(MiBoHostUpdateSettings)));
    await act(async()=>emit?.({...update,detail:"mibo.update.submitting",progress:{step:"sending",sent:{bytes:0,total:90}}}));
    expect(step("sending").dataset.state).toBe("active");
    expect(step("sending").querySelector<HTMLElement>("span span")?.style.width).toBe("0%");
    await act(async()=>emit?.({...update,detail:"mibo.update.submitting",progress:{step:"sending",sent:{bytes:90,total:90}}}));
    expect(step("sending").querySelector(".mibo-update-progress__spinner")).not.toBeNull();
    for(const idle of ["receiving","unpacking","installing","restarting","verifying"])
      expect(step(idle).dataset.state).toBe("waiting");
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"receiving",received:{bytes:30,total:90},triggeredBy:"Paired Mac"}}));
    expect(step("sending").dataset.state).toBe("waiting"); // observer cannot claim that every byte has been sent
    expect(step("receiving").dataset.state).toBe("active");
    const spinner=".mibo-update-progress__spinner";
    expect(step("receiving").querySelector(spinner)).not.toBeNull();
    expect(el.querySelectorAll(spinner)).toHaveLength(1);
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"receiving",sent:{bytes:40,total:90},received:{bytes:30,total:90},triggeredBy:"Paired Mac"}}));
    expect(step("sending").dataset.state).toBe("active"); // overlapping measured transfers still show only one spinner
    expect(step("sending").querySelector(spinner)).toBeNull();
    expect(el.querySelectorAll(spinner)).toHaveLength(1);
    expect(step("receiving").querySelector<HTMLElement>("span span")!.style.width).toBe(`${100*(30/90)}%`);
    expect(el.textContent).toContain("30 B / 90 B");
    expect(el.querySelector("bdi")?.textContent).toBe("Paired Mac");
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"receiving",received:{bytes:90,total:90}}}));
    expect(step("sending").dataset.state).toBe("done"); // the receiver has accounted for every byte
    expect(step("unpacking").dataset.state).toBe("waiting");
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"received"}}));
    expect(step("receiving").dataset.state).toBe("done");
    expect(step("unpacking").dataset.state).toBe("waiting");
    expect(el.querySelector(spinner)).toBeNull();
    expect(el.textContent).toContain(uiText("mibo.update.received"));
    expect(el.querySelector("bdi")).toBeNull();
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"unpacking",live:true}}));
    expect(step("unpacking").dataset.state).toBe("active");
    expect(step("unpacking").querySelector(spinner)).not.toBeNull();
    expect(step("installing").dataset.state).toBe("waiting");
    await act(async()=>emit?.({...update,detail:"mibo.update.reconnecting",progress:{step:"unpacking",live:true}}));
    expect(step("unpacking").querySelector(spinner)).not.toBeNull();
    await act(async()=>emit?.({...update,detail:"mibo.update.preparing",progress:{step:"unpacking",live:false}}));
    expect(step("unpacking").querySelector(spinner)).toBeNull();
    await act(async()=>emit?.({...update,detail:"mibo.update.reconnecting",progress:{step:"unpacking"}}));
    expect(step("unpacking").querySelector(spinner)).toBeNull();
    await act(async()=>emit?.({...update,detail:"mibo.update.failed",progress:{step:"installing",failedStep:"installing",rollback:"succeeded"}}));
    expect(step("installing").dataset.state).toBe("failed");
    expect(el.querySelector(spinner)).toBeNull();
    expect(step("verifying").dataset.state).toBe("waiting");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(uiText("mibo.update.failedAt",{step:uiText("mibo.update.step.installing")}));
    expect(el.textContent).toContain(uiText("mibo.update.rollback.succeeded"));
    await act(async()=>emit?.({...update,detail:"mibo.update.verifying",progress:{step:"verifying"}}));
    expect(step("verifying").dataset.state).toBe("active");
    expect(step("verifying").hasAttribute("data-measured")).toBe(false);
    expect(step("verifying").querySelector(spinner)).not.toBeNull();
    await act(async()=>emit?.({...update,detail:"mibo.update.reconnecting",progress:{step:"verifying"}}));
    expect(step("verifying").dataset.state).toBe("active");
    expect(el.querySelector(spinner)).toBeNull();
    await act(async()=>emit?.({...update,current:"0.2.2",target:undefined,detail:"mibo.update.succeeded",progress:{step:"verifying",confirmed:true}}));
    expect(el.querySelector(".mibo-update-progress")).toBeNull();
    expect(el.querySelector('[role="status"]')).toBeNull();
    expect(el.textContent).toBe(uiText("mibo.update.heading")+"0.2.2");
  } finally {await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:saved});vi.unstubAllGlobals();}
});

it("uses the normal update button for the bootstrap without showing unverified stages",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const el=document.body.appendChild(document.createElement("div")), root=createRoot(el), saved=window.electronAPI;
  let emit:((offer?:MiBoHostUpdate)=>void)|undefined;
  let finish!: ()=>void;
  const confirmation=new Promise<void>(resolve=>{finish=resolve;});
  const deviceSettings=vi.fn(async (value:{action:string})=>{
    if(value.action==="update-host")await confirmation;
    return {status:"done"};
  });
  Object.assign(window,{electronAPI:{mintBot:{availability:async()=>({enabled:true}),onHostUpdate:(fn:typeof emit)=>{emit=fn;return ()=>{};},deviceSettings}}});
  const offer={instanceId:"legacy",current:"0.2.1",available:"0.2.2",availableGuard:"0.1.0",actionable:true,detail:"mibo.update.restart"};
  try {
    await act(async()=>root.render(createElement(MiBoHostUpdateSettings)));
    await act(async()=>emit?.(offer));
    expect(el.querySelector("button")?.textContent).toBe(uiText("mibo.update.apply"));
    await act(async()=>el.querySelector("button")?.click());
    expect(deviceSettings).toHaveBeenCalledWith({action:"update-host",instanceId:"legacy",version:"0.2.2"});
    expect(el.querySelector("button")?.disabled).toBe(true);
    expect(el.querySelector("button")?.textContent).toBe(uiText("mibo.update.apply"));
    expect(el.querySelector('[role="progressbar"], .mibo-update-progress')).toBeNull();
    await act(async()=>finish());
    const updating={...offer,actionable:false,target:"0.2.2"};
    await act(async()=>emit?.({...updating,detail:"mibo.update.preparing",progress:{step:"installing"}}));
    expect(el.textContent).toContain(uiText("mibo.update.preparing"));
    expect(el.querySelector("[data-step]")).toBeNull();
    await act(async()=>emit?.({...updating,detail:"mibo.update.reconnecting"}));
    expect(el.textContent).toContain(uiText("mibo.update.reconnecting"));
    expect(el.querySelector("[data-step]")).toBeNull();
    await act(async()=>emit?.({...updating,liveProgress:true,detail:"mibo.update.succeeded",current:"0.2.2",guardVersion:"0.1.0"}));
    expect(el.textContent).not.toContain(uiText("mibo.update.succeeded"));
    expect(el.textContent).not.toContain("0.1.0");
    expect(el.querySelector('[role="status"]')).toBeNull();
    expect(el.textContent).toBe(uiText("mibo.update.heading")+"0.2.2");
    expect(el.textContent).not.toContain("。");
    expect(el.querySelector('[role="progressbar"], .mibo-update-progress')).toBeNull();
  } finally {finish();await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:saved});vi.unstubAllGlobals();}
});

it("shows a transient first-upgrade report only for the initiating click when progress is unconfirmed",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  const el=document.body.appendChild(document.createElement("div")), root=createRoot(el), saved=window.electronAPI;
  let emit:((offer?:MiBoHostUpdate)=>void)|undefined;
  const offer:MiBoHostUpdate={instanceId:"first",current:"0.2.1",available:"0.2.2",actionable:true,detail:"mibo.update.restart"};
  const after:MiBoHostUpdate={instanceId:"first",current:"0.2.2",actionable:false,detail:"mibo.update.current"};
  const deviceSettings=vi.fn(async (action:{action:string})=>{
    if(action.action!=="update-host") return {status:"done"};
    emit?.(after);
    return {status:"updated-reporting-unconfirmed"};
  });
  Object.assign(window,{electronAPI:{mintBot:{availability:async()=>({enabled:true,hostUpdate:after}),onHostUpdate:(fn:typeof emit)=>{emit=fn;return ()=>{};},deviceSettings}}});
  try {
    await act(async()=>root.render(createElement(MiBoHostUpdateSettings)));
    expect(el.querySelector('[role="status"]')).toBeNull();
    await act(async()=>emit?.(offer));
    await act(async()=>el.querySelector("button")?.click());
    expect(el.querySelector('[role="status"]')?.textContent).toBe(uiText("mibo.update.reportingUnconfirmed"));
    expect(el.querySelector('[role="alert"], .mibo-update-progress, .mibo-update-progress__spinner')).toBeNull();
    expect(el.textContent).not.toContain(uiText("mibo.update.succeeded"));
    await act(async()=>{vi.advanceTimersByTime(12_000);});
    expect(el.textContent).toBe(uiText("mibo.update.heading")+"0.2.2");
  } finally {await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:saved});vi.useRealTimers();vi.unstubAllGlobals();}
});

it("starts the spinner immediately at every real stage without waiting on a timer",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const el=document.body.appendChild(document.createElement("div")),root=createRoot(el),saved=window.electronAPI;
  let emit:((offer?:MiBoHostUpdate)=>void)|undefined;
  Object.assign(window,{electronAPI:{mintBot:{availability:async()=>({enabled:true}),onHostUpdate:(fn:typeof emit)=>{emit=fn;return ()=>{};},deviceSettings:vi.fn(async()=>({status:"done"}))}}});
  const steps=["sending","receiving","unpacking","installing","restarting","verifying"] as const;
  try{
    await act(async()=>root.render(createElement(MiBoHostUpdateSettings)));
    for(let index=0;index<steps.length;index++){
      const step=steps[index]!;
      await act(async()=>emit?.({instanceId:"host",current:"0.2.1",target:"0.2.2",actionable:false,liveProgress:true,
        detail:"mibo.update.preparing",progress:{step,live:true}}));
      expect(el.querySelectorAll(".mibo-update-progress__spinner")).toHaveLength(1);
      expect(el.querySelector(`[data-step="${step}"][data-state="active"] .mibo-update-progress__spinner`)).not.toBeNull();
      for(const waiting of steps.slice(index+1))expect(el.querySelector(`[data-step="${waiting}"][data-state="waiting"]`)).not.toBeNull();
    }
  }finally{await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:saved});vi.unstubAllGlobals();}
});
