// @vitest-environment happy-dom
import { act,createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect,it,vi } from "vitest";
import { MintBotCallMeter,outputLevel,meterSampleSize } from "./MintBotCallMeter";

it("preserves the difference between silence, quiet and loud actual output",()=>{
  const samples=new Float32Array(meterSampleSize);
  expect(outputLevel(samples)).toBe(0);
  samples.fill(.025);const quiet=outputLevel(samples);
  samples.fill(.26);expect(outputLevel(samples)).toBeGreaterThan(quiet+.5);
});

it("a pulse arrives on the right, travels left, and clears on interruption; reduced motion does not scroll",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let onFrame:FrameRequestCallback|undefined, reduced=false, amplitude=.48;
  vi.spyOn(window,"requestAnimationFrame").mockImplementation(fn=>{onFrame=fn;return 42;});
  const cancel=vi.spyOn(window,"cancelAnimationFrame").mockImplementation(()=>{});
  vi.spyOn(window,"matchMedia").mockImplementation(()=>({get matches(){return reduced;}} as MediaQueryList));
  const playback={current:{outputEpoch:0,readOutput(samples:Float32Array){samples.fill(amplitude);return amplitude!==0;}}};
  const el=document.createElement("div"),root=createRoot(el);
  try{
    await act(async()=>root.render(createElement(MintBotCallMeter,{clock:"01:08",playback})));
    const wave=el.querySelector("span[aria-hidden]") as HTMLElement;
    const heights=()=>Array.from(wave.children,e=>parseFloat((e as HTMLElement).style.height));
    const peak=()=>heights().indexOf(Math.max(...heights()));
    onFrame!(20);const newest=heights().length-1;
    expect(peak()).toBe(newest);expect(heights()[newest]).toBeGreaterThan(22);
    amplitude=0;onFrame!(20+54);expect(peak()).toBe(newest-1);
    onFrame!(20+108);expect(peak()).toBe(newest-2);
    playback.current.outputEpoch++;onFrame!(139);expect(Math.max(...heights())).toBe(2);
    amplitude=.32;reduced=true;onFrame!(400);expect(Math.max(...heights())).toBe(2);expect(wave.dataset.speaking).toBe("true");
    expect(wave.nextElementSibling?.querySelector("[role=timer]")).not.toBeNull();
    expect(el.querySelector("[role=timer]")?.textContent).toBe("01:08");
  }finally{await act(async()=>root.unmount());expect(cancel).toHaveBeenCalledWith(42);vi.restoreAllMocks();vi.unstubAllGlobals();}
});
