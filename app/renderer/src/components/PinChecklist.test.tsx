// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {pinChecklistSchema} from "@shared/pin-checklist";
import {PinChecklist} from "./PinChecklist";

it("shows authoritative confirmation separately from chat text and sends a stable item ID",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const onCheck=vi.fn(),item={id:"confirm-build",text:"Verify the build",checked:false};
  try{
    await act(async()=>root.render(<PinChecklist checklist={{items:[item]}} onCheck={onCheck}/>));
    const checkbox=host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    await act(async()=>checkbox.click());
    expect(onCheck).toHaveBeenCalledExactlyOnceWith(item.id,true);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    await act(async()=>root.render(<PinChecklist checklist={{items:[{...item,checked:true}]}} onCheck={onCheck} readOnly/>));
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(checkbox.disabled).toBe(true);
    expect(pinChecklistSchema.safeParse({items:[item,{...item,text:"Another step"}]}).success).toBe(false);
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
