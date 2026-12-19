// @vitest-environment happy-dom
import {act,createRef} from "react";
import {createRoot} from "react-dom/client";
import {it,vi,expect} from "vitest";
import {VoiceInputButton} from "./VoiceInputButton";
import {ChatInput} from "./ChatInput";
import {MintBotWindow} from "./MintBot";
import {startVoiceCapture} from "../lib/voice-capture";
vi.mock("./AgentBar",()=>({AgentBar:()=>null}));vi.mock("./ShellBar",()=>({ShellBar:()=>null}));
vi.mock("./TodoButton",()=>({TodoButton:()=>null,MiBoTodoButton:()=>null}));vi.mock("./PlanUsageButton",()=>({PlanUsageButton:()=>null}));
vi.mock("./settings/VoiceInputSettings",()=>({useVoiceInputConfigured:()=>true,VoiceInputSettingsDialog:()=>null}));
vi.mock("../lib/voice-capture",async importActual=>({...await importActual<typeof import("../lib/voice-capture")>(),startVoiceCapture:vi.fn()}));
it.each(["mint","mibo"])("%s real composer sends an empty draft's finished recording exactly once",async page=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  let finish!:(value:{ok:boolean;text:string})=>void;
  let fail!: (error: Error) => void;
  const send=vi.fn(async(..._args:unknown[])=>"accepted");
  const stop=vi.fn(async()=>new ArrayBuffer(46));let ready!:()=>void;
  vi.mocked(startVoiceCapture).mockResolvedValue({stop,level:()=>0})
    .mockImplementationOnce(()=>new Promise(resolve=>{ready=()=>resolve({stop,level:()=>0});}));
  const old=window.electronAPI;
  Object.assign(window,{electronAPI:{platform:"darwin",voiceInput:{transcribe:()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;}),cancel:async()=>{}},
    mintBot:{availability:async()=>({enabled:true,generation:"initial",revision:0,link:{state:"connected",mode:"local"}}),
      view:async()=>({profile:{name:"MiBo",style:"maid"},generation:"initial",sequence:0,messages:[],target:null,busy:false,hasOlder:false,replyCount:0,draftAttachments:[]}),onChange:()=>()=>{},activity:async()=>{},send}}});
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  const click=(sel:string)=>act(async()=>host.querySelector<HTMLButtonElement>(sel)!.click());
  try{
    await act(async()=>root.render(page==="mibo"?<MintBotWindow/>:<ChatInput projectPath="/project" sessionId="test" draftKey="session:test" busy={false}
      attaches={[]} setAttaches={()=>{}} onSend={text=>{void send(text);}} onOptimizePrompt={async v=>v}
      onStop={()=>{}} onPaste={()=>{}} imgInputRef={createRef()} docInputRef={createRef()} onImgChange={()=>{}} onDocChange={()=>{}}
      permissionMode="standard" onPermissionModeChange={()=>{}} chatModel="" onModelChange={()=>{}} thinkingLevel="off" onStatsClick={()=>{}}/>));
    expect(host.querySelector<HTMLButtonElement>(".send-btn")!.disabled).toBe(true);
    await click(".voice-input-trigger");expect(host.querySelector<HTMLButtonElement>(".send-btn")!.disabled).toBe(false);
    const mic=host.querySelector(".voice-input-trigger")!;
    expect(mic.getAttribute("data-recording")).toBe("false");expect(mic.getAttribute("aria-busy")).toBe("true");
    expect(mic.querySelector("svg > rect")).toBeNull();
    await click(".send-btn");expect(stop).not.toHaveBeenCalled();await act(async()=>ready());await click(".send-btn");expect(send).not.toHaveBeenCalled();
    const expectWaiting = (waiting: boolean) => {
      const button = host.querySelector<HTMLButtonElement>(".send-btn")!;
      expect(button.getAttribute("aria-busy")).toBe(String(waiting));
      expect(!!button.querySelector("svg.animate-spin")).toBe(waiting);
    };
    expectWaiting(true);
    await act(async()=>finish({ok:true,text:"真正的转写"}));
    expectWaiting(false);
    expect(stop).toHaveBeenCalledTimes(1);expect(send).toHaveBeenCalledTimes(1);expect(send.mock.calls[0]?.[0]).toEqual("真正的转写");
    await click(".voice-input-trigger"); await click(".send-btn");
    expectWaiting(true);
    await act(async () => fail(new Error("transcription failed")));
    expectWaiting(false);
    await click(".voice-input-trigger"); await click(".voice-input-trigger");
    expectWaiting(true);
    await click(".send-btn"); await click(".voice-input-trigger");
    expectWaiting(false);
    await act(async () => finish({ok:true,text:"已取消的转写"}));
    expectWaiting(false);
    expect(send).toHaveBeenCalledTimes(1);
  }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();}
});

it.each(["mint","mibo"])("%s places its existing waveform in the right recording surface and restores the draft on cancel or stop", async page=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  const old=window.electronAPI;
  const stop=vi.fn(async()=>new ArrayBuffer(46)),transcribe=vi.fn(async()=>({ok:true,text:"录好的词"})),send=vi.fn();
  vi.mocked(startVoiceCapture).mockResolvedValue({stop,level:()=>0});
  Object.assign(window,{electronAPI:{platform:"darwin",voiceInput:{transcribe,cancel:async()=>{}},
    mintBot:{availability:async()=>({enabled:true,generation:"initial",revision:0,link:{state:"connected",mode:"local"}}),
      view:async()=>({profile:{name:"MiBo",style:"maid"},generation:"initial",sequence:0,messages:[],target:null,busy:false,hasOlder:false,replyCount:0,draftAttachments:[]}),onChange:()=>()=>{},activity:async()=>{},send}}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const click=(selector:string)=>act(async()=>host.querySelector<HTMLButtonElement>(selector)!.click());
  try{
    await act(async()=>root.render(page==="mibo"?<MintBotWindow/>:<ChatInput projectPath="/project" sessionId="test" draftKey="session:recording-view" busy={false}
      attaches={[]} setAttaches={()=>{}} onSend={send} onOptimizePrompt={async v=>v}
      onStop={()=>{}} onPaste={()=>{}} imgInputRef={createRef()} docInputRef={createRef()} onImgChange={()=>{}} onDocChange={()=>{}}
      permissionMode="standard" onPermissionModeChange={()=>{}} chatModel="" onModelChange={()=>{}} thinkingLevel="off" onStatsClick={()=>{}}/>));
    const area=host.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,"现有草稿");
      area.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await click(".voice-input-trigger");
    const controls=host.querySelector(".voice-input-controls[data-phase=recording]")!;
    const wave=controls.querySelector("svg.voice-input-wave")!;
    expect(wave.getAttribute("preserveAspectRatio")).toBe("none");
    expect(wave.querySelector("path")?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    expect(controls.closest(page==="mibo"?".mintbot-card":".input-bar")).toBeTruthy();
    if(page==="mint")expect(area.closest(".input-top")).toBeTruthy();
    expect(host.querySelector("textarea")).toBe(area); // No draft remount when the surface changes.
    expect(area.value).toBe("现有草稿");
    await click(".voice-input-cancel");expect(stop).not.toHaveBeenCalled();expect(transcribe).not.toHaveBeenCalled();
    expect(host.querySelector(".voice-input-wave")).toBeNull();expect(area.value).toBe("现有草稿");
    await click(".voice-input-trigger");await click(".voice-input-trigger");
    expect(transcribe).toHaveBeenCalledOnce();expect(send).not.toHaveBeenCalled();
    expect(host.querySelector(".voice-input-wave")).toBeNull();
    expect(area.value).toContain("现有草稿");expect(area.value).toContain("录好的词");
  }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();}
});


it.each([280,640])("keeps a dense, slow leftward waveform across a %ipx recording bar",async width=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  const old=window.electronAPI;
  Object.assign(window,{electronAPI:{platform:"darwin",voiceInput:{transcribe:vi.fn(),cancel:async()=>{}}}});
  let level=0;
  vi.mocked(startVoiceCapture).mockResolvedValue({level:()=>level,stop:async()=>new ArrayBuffer(46)});
  const frames:FrameRequestCallback[]=[];
  let id=0;
  const raf=vi.spyOn(window,"requestAnimationFrame").mockImplementation(callback=>{frames.push(callback);return ++id;});
  const widthDescriptor=Object.getOwnPropertyDescriptor(SVGSVGElement.prototype,"clientWidth");
  Object.defineProperty(SVGSVGElement.prototype,"clientWidth",{configurable:true,get:()=>width});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  try {
    await act(async()=>root.render(<VoiceInputButton owner="test" active onText={()=>{}}/>));
    await act(async()=>host.querySelector<HTMLButtonElement>(".voice-input-trigger")!.click());
    const svg=host.querySelector<SVGSVGElement>(".voice-input-wave")!;
    expect(svg.getAttribute("viewBox")).toBe(`0 0 ${width} 26`);
    const points=()=>[...svg.querySelector("path")!.getAttribute("d")!.matchAll(/C[\d.]+ [\d.]+ [\d.]+ [\d.]+ ([\d.]+) ([\d.]+)/g)]
      .map(match=>({x:Number(match[1]),y:Number(match[2])}));
    frames.shift()!(1);
    expect(points()).toHaveLength(0);
    level=1;
    frames.shift()!(17);
    const rightmostPeak=points().at(-2)!;
    expect(rightmostPeak.x).toBeGreaterThan(width-18);
    expect(Math.abs(rightmostPeak.y-13)).toBe(11);
    level=0.6;
    for(let i=2;i<305;i++)frames.shift()!(1+i*16);
    const before=points();
    expect(before[6]!.x-before[5]!.x).toBeCloseTo(4,1);
    expect(before.length).toBeGreaterThanOrEqual((width-16)/4);
    expect(Math.min(...before.map(point=>point.y))).toBeLessThan(7);
    expect(Math.max(...before.map(point=>point.y))).toBeGreaterThan(19);
    frames.shift()!(1+305*16);
    const expectedX=before[5]!.x-8*16/115;
    expect(Math.min(...points().map(point=>Math.abs(point.x-expectedX)))).toBeLessThan(0.02);
  }finally{await act(async()=>root.unmount());host.remove();raf.mockRestore();
    if(widthDescriptor)Object.defineProperty(SVGSVGElement.prototype,"clientWidth",widthDescriptor);
    else Reflect.deleteProperty(SVGSVGElement.prototype,"clientWidth");
    Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();}
});
