// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { MintBotVoiceAlpha, VoiceCallState, VoiceCard } from "@shared/mibo-voice";
import { MintBotVoiceCard, useMintBotVoiceCards } from "./MintBotLiveVoice";
it("shows one persisted main-chat card and expands both speakers, not while still finishing",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const entries=[{id:"call",started:1000,completed:false,complete:false,summary:"周四交付 / 蓝夹子",count:2,queryPreview:"私下查到的结果…"}];
  let listener:((value:VoiceCallState)=>void)|undefined;
  const read=vi.fn(async()=>({id:"call",started:1000,completed:true,complete:true,fragments:[
    {id:"a",role:"user" as const,start:500,end:700,text:"原话是周四交付"},
    {id:"b",role:"assistant" as const,start:1100,end:1500,text:"文件原名是蓝夹子"}
  ],queryResults:[{requestId:"private",text:"私下查到的结果，未记作已播出。"}]}));
  const api:MintBotVoiceAlpha={
    calls:async()=>entries,details:read,subscribe:fn=>{listener=fn;return ()=>{listener=undefined;};},
    settings:async()=>({provider:"openai",scope:"local",configured:true,voice:"default"}),saveSettings:async()=>({provider:"openai",scope:"local",configured:true,voice:"default"}),
    available:async()=>true,start:async()=>({id:"call",provider:"openai"}),stop:async()=>{},rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},
  };
  function Chat(){
    const cards=useMintBotVoiceCards(api,"gen","host-a");
    return <section className="mintbot-thread">{cards.map(card=><MintBotVoiceCard key={card.id} api={api} card={card}/>)}</section>;
  }
  try{
    await act(async()=>root.render(createElement(Chat)));
    expect(host.querySelector("details")).toBeNull();
    entries[0]!.completed=true;entries[0]!.complete=true;
    await act(async()=>listener?.({id:"call",phase:"ended",fragments:[],heard:"unknown"}));
    await act(async()=>listener?.({id:"call",phase:"ended",fragments:[],heard:"unknown"}));
    expect(host.querySelectorAll(".mintbot-thread details")).toHaveLength(1);
    expect(host.textContent).toContain("周四交付 / 蓝夹子");
    expect(host.querySelector("time")?.dateTime).toBe(new Date(1000).toISOString());
    expect(host.querySelector(".mintbot-voice-card-text")?.textContent?.trim()).toBe("周四交付 / 蓝夹子");
    expect(host.querySelector("summary")?.nextElementSibling?.tagName).not.toBe("OL");
    expect(host.textContent).toContain("私下查到的结果…");
    expect(read).not.toHaveBeenCalled();
    const details=host.querySelector("details")!;
    read.mockRejectedValueOnce(new Error("offline"));
    await act(async()=>{details.open=true;details.dispatchEvent(new Event("toggle"));});
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    const retry=details.querySelector("button")!;
    await act(async()=>retry.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("原话是周四交付");
    expect(host.textContent).toContain("文件原名是蓝夹子");
    const speakers=Array.from(details.querySelectorAll(".mintbot-voice-card-line-meta b"),line=>line.textContent);
    expect(speakers[0]).toMatch(/^(用户|User)$/);
    expect(speakers[1]).toBe("MiBo");
    expect(Array.from(details.querySelectorAll(".mintbot-voice-card-lines > li .prose"),line=>line.textContent?.trim())).toEqual(["原话是周四交付","文件原名是蓝夹子"]);
    expect(host.textContent).not.toContain("私下查到的结果…");
    expect(details.querySelector(".mintbot-voice-results")?.textContent).toContain("私下查到的结果");
    expect(details.querySelector("ol")?.textContent).not.toContain("私下查到的结果");
    const summary=details.querySelector("summary")!;
    const collapse=details.querySelector<HTMLButtonElement>(".mintbot-voice-card-collapse")!;
    expect(collapse.textContent).toMatch(/收起转写|Collapse transcript/);
    expect(details.querySelector(".mintbot-voice-results")!.nextElementSibling).toBe(collapse);
    collapse.focus();
    await act(async()=>collapse.click());
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    await act(async()=>{details.open=true;details.dispatchEvent(new Event("toggle"));});
    expect(details.open).toBe(true);
    await act(async()=>{details.open=false;details.dispatchEvent(new Event("toggle"));});
    expect(details.open).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});


it("an old list response cannot replace a published summary, including when the call ended during a chat turn",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const reads:Array<(cards:VoiceCard[])=>void>=[];
  let onChange:(()=>void)|undefined;
  const changed=(fn:()=>void)=>{onChange=fn;return ()=>{onChange=undefined;};};
  const api:Pick<MintBotVoiceAlpha,"calls"|"subscribe">={calls:()=>new Promise(resolve=>reads.push(resolve)),subscribe:()=>()=>{}};
  const closed={id:"old-call",started:1000,completed:true,complete:false,summary:"落盘摘录",count:2};
  function Chat(){
    const cards=useMintBotVoiceCards(api as MintBotVoiceAlpha,"gen","host-a",changed);
    return <>{cards.map(card=><MintBotVoiceCard api={api as MintBotVoiceAlpha} key={card.id} card={card}/>)}</>;
  }
  try{
    await act(async()=>root.render(<Chat/>));
    await act(async()=>onChange?.());await act(async()=>onChange?.());
    await act(async()=>reads[2]!([{...closed,summary:"语义摘要",generated:true}]));
    await act(async()=>reads[1]!([closed]));await act(async()=>reads[0]!([]));
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.querySelector(".mintbot-voice-card-text")?.textContent?.trim()).toBe("语义摘要");
    expect(host.querySelector(".mintbot-voice-card-partial")).not.toBeNull();
    expect(host.querySelector("details")).not.toBeNull();
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("shows a downward horizontal handset, connected duration, then Call ended even without a transcript",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  try{
    const card={id:"silent",started:1000,endedAt:64000,completed:true,complete:true,summary:"",count:0};
    await act(async()=>root.render(<MintBotVoiceCard api={{} as MintBotVoiceAlpha} card={card}/>));
    const children=host.querySelector("header")!.children;
    expect(Array.from(children).map(element=>element.tagName)).toEqual(["SPAN","TIME","STRONG"]);
    expect(children[0]?.querySelector("svg.lucide-phone")?.getAttribute("width")).toBe("17");
    expect(children[0]?.querySelector<SVGSVGElement>("svg")?.style.transform).toBe("rotate(135deg) scale(.67)");
    expect(children[1]?.textContent?.trim()).toBe("01:03");
    expect(children[1]?.getAttribute("datetime")).toBe("PT63S");
    expect(children[2]?.textContent).toMatch(/通话结束|Call ended/);
    expect(host.querySelector("p, details")).toBeNull();
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
