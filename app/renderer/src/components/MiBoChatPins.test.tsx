// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {MiBoChatPins} from "./MiBoChatPins";

it("opens proactive pins as edge tabs while leaving old pins expanded and honoring a user expansion",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const saved=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>saved.get(k)??null,setItem:(k:string,v:string)=>saved.set(k,v)});
  const host=document.body.appendChild(document.createElement("div"));
  const scope="mibo-pin-edge-test";
  const props={scope,pins:[
    {ref:"a",role:"assistant" as const,timestamp:1,text:"left",pinEdge:"left" as const},
    {ref:"b",role:"assistant" as const,timestamp:2,text:"legacy"},
  ],checklists:[{id:"c",ref:"a",items:[{id:"i",text:"check",checked:false}],pinEdge:"right" as const}],
  remove:vi.fn(),removeChecklist:vi.fn(),check:vi.fn(),jump:vi.fn()};
  const current=(id:string)=>host.querySelector(`[data-pin-id="${id}"]`)!;
  let root=createRoot(host);
  try{
    await act(async()=>root.render(<MiBoChatPins {...props}/>));
    expect(current("reply:a").className).toContain("rounded-r-");
    expect(current("list:c").className).toContain("rounded-l-");
    expect(current("reply:b").querySelector("[data-pin-controls]")).not.toBeNull();
    await act(async()=>current("reply:a").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    expect(current("reply:a").querySelector("[data-pin-controls]")).not.toBeNull();
    await act(async()=>root.unmount());
    root=createRoot(host);
    await act(async()=>root.render(<MiBoChatPins {...props}/>));
    expect(current("reply:a").querySelector("[data-pin-controls]")).not.toBeNull();
  }finally{
    await act(async()=>root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
