import {expect,it,vi} from "vitest";
import {MiBoActorFeed} from "./mibo-actor-feed";

it("projects only abstract state, deduplicates, ignores invalid or inactive updates",async()=>{
  let active=false;
  const read=vi.fn(async()=>({generation:"g",phase:"idle"})),send=vi.fn();
  const feed=new MiBoActorFeed(()=>active,read,send);
  await feed.snapshot();expect(read).not.toHaveBeenCalled();
  active=true;const next={generation:"g",phase:"working",notice:{sequence:8,outcome:"completed"}};
  feed.accept({...next,text:"private",notice:{...next.notice,path:"private"}});
  feed.accept(next);feed.accept({...next,phase:"unrecognized"});
  expect(send.mock.calls).toEqual([[next]]);
  feed.reset();expect(send).toHaveBeenLastCalledWith({generation:"",phase:"idle"});
});
it("coalesces bursty legacy changes, prioritizes a live push over an older read and discards a disconnected host",async()=>{
  const read=vi.fn<()=>Promise<unknown>>(),send=vi.fn();let first!:(s:unknown)=>void,second!:(s:unknown)=>void;
  read.mockImplementationOnce(()=>new Promise(r=>first=r)).mockImplementationOnce(()=>new Promise(r=>second=r));
  const feed=new MiBoActorFeed(()=>true,read,send);
  const p=feed.snapshot();for(let i=0;i<30;i++)void feed.snapshot(true);
  expect(read).toHaveBeenCalledOnce();
  feed.accept({generation:"g",phase:"waiting"});
  first({generation:"stale",phase:"reviewing"});await p;
  expect(read).toHaveBeenCalledTimes(2);expect(send).toHaveBeenCalledOnce();
  const follow=feed.snapshot();feed.reset();second({generation:"old-host",phase:"working"});await follow;
  expect(send).toHaveBeenLastCalledWith({generation:"",phase:"idle"});expect(send).toHaveBeenCalledTimes(2);
});
it("coalesces old-host changes into an authoritative RPC, skips the read if a native push follows, and never polls",async()=>{
  vi.useFakeTimers();
  try{
    const read=vi.fn(async()=>({generation:"rc4",phase:"waiting",notice:{sequence:3,outcome:"failed"}})),send=vi.fn();
    const feed=new MiBoActorFeed(()=>true,read,send);
    for(let i=0;i<50;i++)feed.changed(); await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledOnce();expect(send).toHaveBeenCalledWith({generation:"rc4",phase:"waiting",notice:{sequence:3,outcome:"failed"}});
    feed.changed();feed.accept({generation:"rc4",phase:"reviewing"});await vi.advanceTimersByTimeAsync(8000);
    expect(read).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
    feed.changed();feed.reset();await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledOnce();
  } finally{vi.useRealTimers();}
});
