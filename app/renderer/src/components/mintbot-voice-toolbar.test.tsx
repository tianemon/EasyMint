// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import type {MintBotVoiceAlpha, VoiceCallState} from "@shared/mibo-voice";
import {uiText} from "../lib/i18n";
import {MintBotLiveVoice} from "./MintBotLiveVoice";
import {ToastHost} from "./ui/Toast";

const path="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384";

it("renders only the exact toolbar phone action, routes to settings until configured, and keeps an active call when the toolbar hides",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  const host=document.body.appendChild(document.createElement("div"));
  const bar=host.appendChild(document.createElement("header")),slot=bar.appendChild(document.createElement("span"));
  const tasks=bar.appendChild(document.createElement("button"));
  const body=host.appendChild(document.createElement("div")),voice=createRoot(body);
  let enabled:"key-required"|true="key-required",state:((value:VoiceCallState)=>void)|undefined;
  let resolveStart:(id:{id:string;provider:"openai"})=>void=()=>{};
  const start=vi.fn(()=>new Promise<{id:string;provider:"openai"}>(resolve=>{resolveStart=resolve;}));
  const stop=vi.fn(async()=>{});
  const openSettings=vi.fn();
  const api:MintBotVoiceAlpha={available:async()=>enabled,start,stop,
    subscribe:fn=>{state=fn;return ()=>{state=undefined;};},rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},
    settings:async()=>({provider:"openai",scope:"local",configured:false,voice:"default"}),saveSettings:async()=>({provider:"openai",scope:"local",configured:false,voice:"default"}),
    calls:async()=>[],details:async()=>undefined,
  };
  const render=(toolbar:HTMLSpanElement|null,showingSettings=false)=>act(async()=>voice.render(createElement(MintBotLiveVoice,{
    api,toolbar,showingSettings,onSettings:openSettings,statusKey:"local"
  })));
  try {
    await render(slot);
    const icon=slot.querySelector("button")!;
    expect(slot.nextElementSibling).toBe(tasks);
    expect(icon.classList.contains("sb-menu-btn")).toBe(true);
    expect(icon.querySelector("path")?.getAttribute("d")).toBe(path);
    expect(icon.querySelector<SVGSVGElement>("svg.lucide-phone")?.style.transform).toBe("scale(.9)");
    expect(icon.getAttribute("type")).toBe("button");
    expect(icon.getAttribute("aria-label")).toBe(uiText("miboLive.configure"));
    expect(body.querySelector("button")).toBeNull();
    expect(body.querySelector("[role=status]")).toBeNull();
    await act(async()=>icon.click());
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    await render(null,true);enabled=true;await render(slot);
    await act(async()=>slot.querySelector("button")!.click());
    const pill=slot.querySelector('[data-state="connecting"]')!;
    expect(pill.textContent).toBe(uiText("miboLive.connecting"));
    expect(pill.firstElementChild?.classList.contains("mintbot-voice-connect-spinner")).toBe(true);
    expect(pill.querySelector('button,canvas,[role=timer]')).toBeNull();
    await act(async()=>vi.advanceTimersByTimeAsync(3_000));
    expect(slot.querySelector('[role="timer"]')).toBeNull();
    await act(async()=>state?.({id:"call-id",phase:"connected",heard:"unknown",fragments:[]}));
    expect(slot.querySelector('[data-state="connecting"]')).toBeNull();
    expect(slot.querySelector('[role="timer"]')?.textContent).toBe("00:00");
    await act(async()=>vi.advanceTimersByTimeAsync(61_200));
    expect(slot.querySelector('[role="timer"]')?.textContent).toBe("01:01");
    expect(slot.querySelectorAll("button")).toHaveLength(2);
    expect(body.querySelector("button")).toBeNull();
    await act(async()=>state?.({id:"call-id",phase:"connected",heard:"unknown",fragments:[],
      pending:{id:"old",revision:1,text:"a legacy pending candidate"}}));
    expect(body.querySelector("button, [role=dialog], textarea")).toBeNull();
    expect(slot.querySelector(".mintbot-voice-toolbar-button")?.getAttribute("aria-label")).toBe(uiText("miboLive.hangUp"));
    expect(slot.querySelector<SVGSVGElement>("svg.lucide-phone")?.style.transform).toBe("rotate(135deg) scale(.74)");
    await render(null,true);
    expect(stop).not.toHaveBeenCalled();
    await render(slot);
    const hangup=slot.querySelector<HTMLButtonElement>(".mintbot-voice-toolbar-button")!;
    expect(hangup.getAttribute("data-active")).toBe("true");
    expect(hangup.parentElement?.querySelector('[role="timer"]')).not.toBeNull();
    await act(async()=>hangup.click());
    await act(async()=>resolveStart({id:"call-id",provider:"openai"}));
    expect(stop).toHaveBeenCalledWith("call-id");
  }finally{await act(async()=>voice.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();}
});

it("shows connecting and routes missing keys to settings",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  const host=document.body.appendChild(document.createElement("div"));
  const slot=host.appendChild(document.createElement("span")),body=host.appendChild(document.createElement("div")),root=createRoot(body);
  let resolveStart:(result:{status:"key-required"})=>void=()=>{};
  const openSettings=vi.fn();
  const start=vi.fn(()=>new Promise<{status:"key-required"}>(resolve=>{resolveStart=resolve;}));
  const api={
    available:async()=>true,start,stop:async()=>{},
    subscribe:()=>()=>{},rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},
  } as unknown as MintBotVoiceAlpha;
  try{
    await act(async()=>root.render(<MintBotLiveVoice api={api} statusKey="local" toolbar={slot} showingSettings={false} onSettings={openSettings}/>));
    expect(start).not.toHaveBeenCalled();
    await act(async()=>slot.querySelector("button")!.click());
    expect(slot.querySelector('[data-state="connecting"]')?.textContent).toBe(uiText("miboLive.connecting"));
    await act(async()=>resolveStart({status:"key-required"}));
    expect(slot.querySelector('[data-state="connecting"]')).toBeNull();
    expect(openSettings).toHaveBeenCalledTimes(1);
  }finally{await act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();}
});

it.each(["normal","timeout","failure","start-denied"] as const)("keeps %s lifecycle silent: no toast, alert, dialog or automatic settings",async(reason)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div"));
  const slot=host.appendChild(document.createElement("span")),body=host.appendChild(document.createElement("div")),root=createRoot(body);
  let listener:((state:VoiceCallState)=>void)|undefined;
  const openSettings=vi.fn();
  const api={
    available:async()=>true,
    start:()=>reason==="start-denied"?Promise.reject(new Error("Microphone unavailable")):new Promise<string>(()=>{}),
    stop:async()=>{},rtc:{offer:async()=>"", signal:()=>{}, commands:()=>()=>{}},subscribe:(fn:(value:VoiceCallState)=>void)=>{listener=fn;return ()=>{listener=undefined;};},
  } as unknown as MintBotVoiceAlpha;
  const observe=()=>expect(host.querySelector(".z-toast, .mibo-live-alpha, [role=alert], [role=dialog], dialog, [popover]")).toBeNull();
  try{
    await act(async()=>root.render(<><ToastHost/><MintBotLiveVoice api={api} statusKey="local" toolbar={slot} showingSettings={false} onSettings={openSettings}/></>));
    const phone=slot.querySelector("button")!;
    await act(async()=>phone.click());
    if(reason!=="start-denied"){
      await act(async()=>listener?.({id:"fixture",phase:"connected",heard:"unknown",fragments:[]}));
      expect(slot.querySelector('[role="timer"]')).not.toBeNull();observe();
      if(reason==="timeout"){
        await act(async()=>listener?.({id:"fixture",phase:"connected",heard:"unknown",fragments:[],notice:{kind:"resultWaitTimedOut",id:"wait"}}));observe();
        expect(phone.getAttribute("aria-description")).toBe(uiText("miboLive.resultWaitTimedOut"));
      }
      const error=reason==="timeout"?"语音试用达到 8 分钟时限。":reason==="failure"?"Connection interrupted":undefined;
      await act(async()=>listener?.({id:"fixture",phase:"ended",heard:"unknown",fragments:[],error}));
      expect(phone.getAttribute("aria-description")).toBe(error??null);
    }else expect(phone.getAttribute("aria-description")).toBe("Microphone unavailable");
    observe();expect(openSettings).not.toHaveBeenCalled();
    expect(phone.getAttribute("aria-label")).toBe(uiText("miboLive.start"));
    expect(slot.querySelector('[role="timer"]')).toBeNull();
    expect(slot.querySelector('[data-state="connecting"]')).toBeNull();
    expect(body.textContent).toBe("");
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
