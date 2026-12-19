// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import type {CompanionActorAPI} from "@shared/mibo-desktop-companion";
import {mountPet,PetStageCancelled} from "./stage";
import {PetActivity} from "./activity";

const f=vi.hoisted(()=>({dispose:vi.fn(),free:vi.fn(),draw:vi.fn(),hit:vi.fn(()=>"hand"),alpha:0}));
vi.mock("three",async orig=>{
  const three=await orig<typeof import("three")>();
  return {...three,WebGLRenderer:class {
    domElement=document.createElement("canvas");
    setPixelRatio(){} setSize(){} forceContextLoss(){}
    render=f.draw;
    dispose=f.dispose;
    getContext(){return {drawingBufferWidth:180,drawingBufferHeight:180,
      readPixels(...args:unknown[]){(args.at(-1) as Uint8Array)[3]=f.alpha;}};}
  }};
});
vi.mock("./rig",async()=>{
  const {Group,Vector3}=await import("three");
  return {loadPetRig:async()=>({stage:new Group(),throwAnchors:()=>[],headTop:()=>new Vector3(0,.5,0),animate:vi.fn(),hit:f.hit}),disposeObject:f.free};
});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();document.body.textContent="";});
it("never initializes or attaches a stage after an obsolete asset reply or document cancellation",async()=>{
  let resolve!:(value:ArrayBuffer)=>void;
  const controller=new AbortController(),request=vi.fn().mockResolvedValueOnce(null)
    .mockReturnValueOnce(new Promise<ArrayBuffer>(done=>{resolve=done;}));
  const failed=vi.fn();
  const api={petAsset:request} as unknown as CompanionActorAPI;
  await expect(mountPet(document.body,api,new URLSearchParams(),()=>false,failed)).rejects.toBeInstanceOf(PetStageCancelled);
  const pending=mountPet(document.body,api,new URLSearchParams(),()=>false,failed,controller.signal);
  controller.abort();
  resolve(new ArrayBuffer(1));
  await expect(pending).rejects.toBeInstanceOf(PetStageCancelled);
  await expect(mountPet(document.body,api,new URLSearchParams(),()=>false,failed,controller.signal)).rejects.toBeInstanceOf(PetStageCancelled);
  expect(request).toHaveBeenCalledTimes(2);
  expect(f.draw).not.toHaveBeenCalled();
  expect(document.body.querySelector("canvas")).toBeNull();
  expect(failed).not.toHaveBeenCalled();
});

it("samples pointer alpha on frame boundaries and disposes GPU, IPC listeners and RAF on pagehide",async()=>{
  let frame!:FrameRequestCallback;
  const cancel=vi.fn();
  vi.stubGlobal("requestAnimationFrame",(fn:FrameRequestCallback)=>{frame=fn;return 4;});
  vi.stubGlobal("cancelAnimationFrame",cancel);
  const pass=vi.fn(async()=>true),ready=vi.fn(async()=>true),off=vi.fn(),failed=vi.fn();
  const api={petAsset:async()=>new ArrayBuffer(1),petPassThrough:pass,petReady:ready,
    onPetFlight:()=>vi.fn(),onPetPerformance:()=>off,petTouch:async()=>({source:"local",performance:{steps:[{action:"nod"}],bubble:"<b>hello</b>"}})} as unknown as CompanionActorAPI;
  const stage=await mountPet(document.body,api,new URLSearchParams(),()=>false,failed);
  const canvas=document.querySelector("canvas")!;
  canvas.getBoundingClientRect=()=>new DOMRect(0,0,180,180);
  expect(pass).toHaveBeenLastCalledWith(true);
  const movement=new MouseEvent("mousemove",{clientX:89,clientY:120});
  const now=performance.now();
  for(let i=0;i<10;i++)window.dispatchEvent(movement);
  expect(f.draw).toHaveBeenCalledOnce();
  frame(now+50);expect(f.hit).not.toHaveBeenCalled();
  f.alpha=255;
  window.dispatchEvent(movement);frame(now+100);
  expect(pass).toHaveBeenLastCalledWith(false);
  stage.touch(movement);await Promise.resolve();
  expect(document.querySelector(".pet-speech")!.textContent).toBe("<b>hello</b>");
  expect(document.querySelector(".pet-speech b")).toBeNull();
  document.dispatchEvent(new MouseEvent("mouseleave"));
  expect(pass).toHaveBeenLastCalledWith(true);
  window.dispatchEvent(new Event("pagehide"));
  stage.dispose();
  expect(ready).toHaveBeenLastCalledWith(false);
  expect(cancel).toHaveBeenCalledWith(4);
  expect(off).toHaveBeenCalledOnce();expect(f.free).toHaveBeenCalledOnce();expect(f.dispose).toHaveBeenCalledOnce();
  expect(document.querySelector("canvas")).toBeNull();
  expect(failed).not.toHaveBeenCalled();
});

it("drops a late profile load after a switch and frees the current preview once",async()=>{
  const {mountPetPreview}=await import("./preview");
  vi.stubGlobal("requestAnimationFrame",()=>1);
  let resolve!:(data:ArrayBuffer)=>void;
  const first=new Promise<ArrayBuffer>(r=>{resolve=r;});
  const read=vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(new ArrayBuffer(1));
  vi.stubGlobal("electronAPI",{mintBot:{petPreviewAsset:read}});
  const host=document.createElement("span");
  const cancel=mountPetPreview(host,"teacher");
  expect(host.dataset.pet).toBe("loading");cancel();
  const current=mountPetPreview(host,"catgirl-nap");
  await vi.waitFor(()=>expect(host.dataset.pet).toBe("ready"));
  resolve(new ArrayBuffer(1));await Promise.resolve();
  expect(read.mock.calls).toEqual([["teacher"],["catgirl"]]);
  expect(host.childElementCount).toBe(1);
  expect(f.draw).toHaveBeenCalledOnce();
  current();current();
  expect(host.childElementCount).toBe(0);
  expect(f.free).toHaveBeenCalledOnce();
});

it("revokes model gestures and stale replies without clearing a newer local gesture",async()=>{
  vi.stubGlobal("requestAnimationFrame",()=>1);
  let perform!:Parameters<CompanionActorAPI["onPetPerformance"]>[0];
  let resolve!:(value:Awaited<ReturnType<CompanionActorAPI["petTouch"]>>)=>void;
  const api:CompanionActorAPI={petAsset:async()=>new ArrayBuffer(1),petPassThrough:async()=>true,petReady:async()=>true,
    avatarDrag:async()=>true,companionState:async()=>({phase:"idle",generation:"g"}),onCompanionChanged:()=>vi.fn(),
    onPetFlight:()=>vi.fn(),onPetPerformance:fn=>{perform=fn;return vi.fn();},
    petTouch:()=>new Promise(done=>{resolve=done;})};
  const stage=await mountPet(document.body,api,new URLSearchParams(),()=>false,vi.fn());
  const canvas=document.querySelector("canvas")!;
  canvas.getBoundingClientRect=()=>new DOMRect(0,0,180,180);
  const bubble=document.querySelector<HTMLElement>(".pet-speech")!;
  const movement=new MouseEvent("mousemove",{clientX:89,clientY:120});
  const plan={steps:[{action:"wave" as const}],bubble:"hello"};
  try{
    perform(plan);
    expect(bubble.hidden).toBe(false);
    perform(null);
    expect(bubble.textContent).toBe("");
    expect(bubble.hidden).toBe(true);
    f.alpha=255;
    stage.touch(movement);
    perform(null);
    resolve({source:"model",performance:plan});await Promise.resolve();
    expect(bubble.hidden).toBe(true);
    stage.touch(movement);
    resolve({source:"local",performance:plan});await Promise.resolve();
    perform(null);
    expect(bubble.hidden).toBe(false);
    expect(bubble.textContent).toBe("hello");
  }finally{stage.dispose();f.alpha=0;}
});


it("starts a requested clip once the rig is ready and replays in the same preview",async()=>{
  const {mountPetPreview}=await import("./preview");
  const perform=vi.spyOn(PetActivity.prototype,"perform");
  vi.stubGlobal("requestAnimationFrame",()=>1);
  const read=vi.fn(async()=>new ArrayBuffer(1));
  vi.stubGlobal("electronAPI",{mintBot:{petPreviewAsset:read}});
  const host=document.createElement("span");
  const preview=mountPetPreview(host,"teacher");
  try{
    preview.play({steps:[{action:"wave"}]});
    preview.play({steps:[{action:"nod"}]});
    expect(perform).not.toHaveBeenCalled();
    await vi.waitFor(()=>expect(host.dataset.pet).toBe("ready"));
    expect(perform).toHaveBeenCalledExactlyOnceWith({steps:[{action:"nod"}]},expect.any(Number));
    preview.play({steps:[{action:"tilt"}]});
    expect(perform).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledOnce();
    preview();preview.play({steps:[{action:"wave"}]});
    expect(perform).toHaveBeenCalledTimes(2);
  }finally{preview();perform.mockRestore();}
});

it("defers a single pointer tap, cancels it for double-click/drag, never renders fallback provenance",async()=>{
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame",()=>1);
  let dragging=false;
  const petTouch=vi.fn().mockResolvedValue({source:"fallback",performance:{steps:[{action:"wave"}]}});
  const api={petAsset:async()=>new ArrayBuffer(1),petPassThrough:async()=>true,petReady:async()=>true,
    onPetFlight:()=>vi.fn(),onPetPerformance:()=>vi.fn(),petTouch} as unknown as CompanionActorAPI;
  const stage=await mountPet(document.body,api,new URLSearchParams("local=本地"),()=>dragging,vi.fn());
  try{
    f.alpha=255;
    document.querySelector("canvas")!.getBoundingClientRect=()=>new DOMRect(0,0,180,180);
    const click=new MouseEvent("click",{detail:1,clientX:90,clientY:120});
    stage.touch(click);
    await vi.advanceTimersByTimeAsync(120);
    stage.cancelTouch();
    await vi.advanceTimersByTimeAsync(500);
    expect(petTouch).not.toHaveBeenCalled();
    stage.touch(click);dragging=true;
    await vi.advanceTimersByTimeAsync(500);
    expect(petTouch).not.toHaveBeenCalled();
    dragging=false;stage.touch(click);
    await vi.advanceTimersByTimeAsync(500);
    expect(petTouch).toHaveBeenCalledExactlyOnceWith("hand");
    const speech=document.querySelector<HTMLElement>(".pet-speech")!;
    expect(speech.dataset.source).toBeUndefined();
    expect(speech.hidden).toBe(true);
    stage.touch(click);stage.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(petTouch).toHaveBeenCalledOnce();
  }finally{stage.dispose();f.alpha=0;vi.useRealTimers();}
});
