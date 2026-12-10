// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {it,expect,vi} from "vitest";
import type {MiBoHostUpdate} from "@shared/mibo-runtime";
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
    const offer={instanceId:"fixture",current:"1.8.0",available:"1.9.0",actionable:true,detail:"mibo.update.restart"};
    await act(async()=>emit?.(offer));
    expect(el.textContent).toContain("1.8.0 → 1.9.0");
    await act(async()=>el.querySelector("button")!.click());
    expect(deviceSettings).toHaveBeenCalledExactlyOnceWith({action:"update-host",instanceId:"fixture",version:"1.9.0"});
    await act(async()=>emit?.({...offer,actionable:false,current:"1.9.0",available:undefined,detail:"mibo.update.current"}));
    expect(el.querySelector("button")).toBeNull();expect(el.textContent).toContain("1.9.0");
  } finally {await act(async()=>root.unmount());expect(off).toHaveBeenCalledOnce();el.remove();Object.assign(window,{electronAPI:saved});vi.unstubAllGlobals();}
});
