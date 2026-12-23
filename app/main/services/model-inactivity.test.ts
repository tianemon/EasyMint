import {expect,it,vi} from "vitest";
import {idleWatch} from "./model-inactivity";
it("expires only after continuous inactivity and never extends cancellation",()=>{
  vi.useFakeTimers();
  try{
    const parent=new AbortController();
    const watch=idleWatch(parent.signal,100);
    for(let i=0;i<8;i++){vi.advanceTimersByTime(90);watch.progress();}
    expect(watch.signal.aborted).toBe(false);
    vi.advanceTimersByTime(101);
    expect(watch.signal.aborted).toBe(true);
    watch.close();
    const second=idleWatch(parent.signal,100);
    parent.abort();
    second.progress();
    expect(second.signal.aborted).toBe(true);
    second.close();
    expect(vi.getTimerCount()).toBe(0);
  }finally{vi.useRealTimers();}
});
