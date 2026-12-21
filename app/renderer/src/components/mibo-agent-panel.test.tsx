// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {MintBotWindow} from "./MintBot";
import {uiText} from "../lib/i18n";

it.each(["current","old","denied","unsupported"])("opens the MiBo toolbar robot in %s mode, read only",async(mode)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI;
  const key=(k:string)=>uiText("mibo.agents."+k);
  const row={id:"a",runId:"r",kind:"work",state:"running",agentId:"a",roleName:"Builder",title:"Package",instruction:"Build release",revision:1,
    ...(mode==="current"?{executedModel:{provider:"pi",id:"actual-model",name:"Actual model"},executedThinking:"high"}:{})};
  let changed:(()=>void)|undefined, ended=false;
  const listTasks=vi.fn(async()=>[{...row,state:ended?"result":"running"},{...row,id:"b",runId:"z",roleName:"Reader",agentId:"b",state:ended?"stopped":"running"},
    {...row,id:"history",title:"查十二月十号的天气预报",state:"result"},{...row,id:"waiting",title:"排队任务",state:"queued"},
    {...row,id:"paused",title:"暂停任务",paused:true},{...row,id:"session",kind:"session"}]);
  const taskConversation=vi.fn(async()=>{if(mode==="denied")throw new Error("Not permitted to read run");return [{role:"user",text:"original assignment"},{role:"assistant",text:"verified output"}]});
  const write=vi.fn();
  Object.assign(window,{electronAPI:{platform:"win32",win:{isMaximized:async()=>false,onMaximizedChanged:()=>()=>{}},mintBot:{availability:async()=>({link:{state:"connected",instanceId:"host"}}),
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation:"g",sequence:1,busy:false,hasOlder:false,draftAttachments:[],target:null,messages:[]}),
    ...(mode==="unsupported"?{}:{listTasks,taskConversation}),onTasksChanged:(fn:()=>void)=>{changed=fn;return ()=>{changed=undefined;};},onChange:()=>()=>{},activity:async()=>{},taskInput:write,stopTask:write,send:write}}});
  const host=document.body.appendChild(document.createElement("div"));const root=createRoot(host);
  try{
    await act(async()=>root.render(<MintBotWindow/>));
    const button=host.querySelector<HTMLButtonElement>(".mibo-agent-trigger")!;
    expect(button.nextElementSibling?.getAttribute("aria-label")).toBe(uiText("ui.MintBot.tasks"));
    vi.spyOn(button,"getBoundingClientRect").mockReturnValue(new DOMRect(420,24,26,28));
    await act(async()=>button.click());
    const panel=document.querySelector<HTMLElement>(".mibo-agent-panel")!;
    expect(panel.classList.contains("composer-popover")).toBe(true);
    expect(panel.style.top).toBe("58px");
    expect(panel.style.bottom).toBe("auto");
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    if(mode==="unsupported"){expect(panel.querySelector("[role=alert]")?.textContent).toContain(key("unavailable"));expect(panel.textContent).not.toContain(key("empty"));return;}
    expect(button.textContent).toBe("2");expect(panel.querySelectorAll("nav button")).toHaveLength(2);
    expect(panel.textContent).not.toMatch(/天气预报|排队任务|暂停任务|Builder|Reader/);
    expect(panel.querySelector("nav strong")?.textContent).toBe("Package");
    const first=panel.querySelector<HTMLButtonElement>("nav button")!,swatches=panel.querySelectorAll<HTMLElement>("nav i");
    expect(swatches[0]!.style.background).not.toBe(swatches[1]!.style.background);
    await act(async()=>first.click());
    expect(taskConversation).toHaveBeenCalledExactlyOnceWith("a","r");
    if(mode==="denied"){expect(panel.querySelector("[role=alert]")?.textContent).toContain("Not permitted");}
    else {
      expect(panel.querySelector(".msg-bubble-user")?.textContent?.trimEnd()).toBe("original assignment");
      expect(panel.querySelector(".subagent-ai-content")?.textContent).toContain("verified output");
      expect(panel.querySelector(".mibo-agent-meta")?.textContent).toContain(mode==="current"?"Actual model":key("unrecorded"));
      if(mode==="current")expect(panel.querySelector(".mibo-agent-meta")?.textContent).toContain("high");
    }
    if(mode==="current"){
      await act(async()=>{ended=true;changed?.();});
      expect(button.querySelector(".mibo-agent-count")).toBeNull();
      expect(panel.querySelector(".mibo-agent-detail")).toBeNull();
      expect(panel.textContent).toContain(key("empty"));
    }
    expect(panel.querySelector("textarea,input")).toBeNull();expect(write).not.toHaveBeenCalled();
    await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",cancelable:true})));
    expect(document.querySelector(".mibo-agent-panel")).toBeNull();
    expect(document.activeElement).toBe(button);
  }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});
