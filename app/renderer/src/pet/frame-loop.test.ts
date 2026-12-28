// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from "vitest";
import {blinkAt,petFrames} from "./frame-loop";

afterEach(()=>{
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(){
  vi.useFakeTimers();
  let next=0,playing=false;
  const pending=new Map<number,FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame",(fn:FrameRequestCallback)=>{
    pending.set(++next,fn);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame",(id:number)=>pending.delete(id));
  const media=matchMedia("(prefers-reduced-motion: reduce)");
  const paint=vi.fn();
  const loop=petFrames(media,()=>playing,paint,()=>60);
  function tick(time:number){
    expect(pending.size).toBe(1);
    const frames=[...pending.values()];
    pending.clear();
    frames[0]!(time);
  }
  return {loop,media,pending,paint,tick,play:(active:boolean)=>{playing=active;loop.wake();}};
}

it("sleeps between blinks and paints a final open-eyed frame",()=>{
  const {loop,tick,pending,paint}=setup();
  loop.wake();tick(1000);
  vi.advanceTimersByTime(3394);
  expect(pending.size).toBe(0);
  vi.advanceTimersByTime(1);
  tick(4400);tick(4500);tick(4610);
  expect(paint.mock.calls.map(([t])=>blinkAt(t))).toEqual([0,expect.any(Number),1,0]);
  expect(pending.size).toBe(0);
  loop.dispose();
  vi.advanceTimersByTime(6000);
  expect(pending.size).toBe(0);
});

it("coalesces input, wakes for playback and settles without polling under reduced motion",()=>{
  const {loop,tick,media,pending,paint,play}=setup();
  Object.defineProperty(media,"matches",{value:true});
  media.dispatchEvent(new Event("change"));
  tick(1000);
  vi.advanceTimersByTime(10000);
  expect(pending.size).toBe(0);
  play(true);loop.wake();loop.wake();tick(11000);tick(11017);
  play(false);tick(11034);tick(11051);
  expect(paint).toHaveBeenCalledTimes(4);
  expect(pending.size).toBe(0);
  loop.dispose();
});

it("cancels pending draws while hidden and refreshes on return",()=>{
  const {loop,tick,pending,paint,play}=setup();
  const hidden=vi.spyOn(document,"hidden","get");
  play(true);tick(610);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  play(false);
  expect(pending.size).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  tick(8000);
  expect(paint).toHaveBeenLastCalledWith(8000);
  loop.dispose();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pending.size).toBe(0);
});
