// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {InstallerCacheRow} from "./InstallerCacheRow";
import {uiText} from "../../lib/i18n";
it("offers explicit cache clearing for pending and differential files without automatic-reclaim eligibility",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const old=window.electronAPI,scan=vi.fn(),clear=vi.fn(),open=vi.fn();
  let notify:(event:{status:string})=>void=()=>{};
  Object.assign(window,{electronAPI:{app:{updateCacheSummary:scan,clearUpdateCache:clear,openUpdateCache:open,onUpdateStatus:(fn:typeof notify)=>{notify=fn;return ()=>{};}}}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  try {
    const data={total:13,pending:8,base:5,reclaimable:0,other:0,recovery:0,incomplete:false,active:true};
    scan.mockResolvedValue(data);
    await act(async()=>root.render(<InstallerCacheRow/>));
    expect(host.textContent).toContain(uiText("settings.updateCachePending")+" 8 B");
    expect(host.textContent).toContain(uiText("settings.updateCacheBase")+" 5 B");
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
    await act(async()=>host.querySelectorAll("button")[1]?.click());expect(open).toHaveBeenCalledOnce();
    scan.mockResolvedValue({...data,active:false});
    await act(async()=>notify({status:"no-update"}));
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
    clear.mockResolvedValue({cleaned:[],errors:["changed"]});
    await act(async()=>host.querySelector("button")?.click());
    expect(host.textContent).toContain(uiText("settings.updateCacheCleanupFailed"));
    clear.mockResolvedValue({cleaned:["x"],errors:[]});scan.mockResolvedValue({...data,total:0,active:false,pending:0,base:0});
    await act(async()=>host.querySelector("button")?.click());
    expect(clear).toHaveBeenCalledTimes(2);expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
    expect(host.textContent).not.toContain(uiText("settings.updateCacheCleanupFailed"));
  }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();}
});
