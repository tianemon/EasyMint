import {describe,expect,it} from "vitest";
import {CompanionResults} from "./mibo-companion-results";
import {bubbleBounds} from "./mibo-companion-bubble";
import {vi} from "vitest";
vi.mock("electron",()=>({}));
const row=(ref:string,reply?:string)=>({text:"fixture",ref,role:"assistant" as const,timestamp:9,replyToRequestId:reply});
const base={generation:"g",sequence:2,busy:false,target:null,replyCount:1,messages:[row("g:pi/0","first")]};
describe("companion notification projection",()=>{
  it("skips first snapshot, historical expansion, receipts, tool stages and old generations",()=>{
    const feed=new CompanionResults();expect(feed.observe(base)).toBeUndefined();
    const rows=[row("g:pi/old","old"),...base.messages];
    expect(feed.observe({...base,messages:rows})).toBeUndefined();
    rows.push(row("g:ack/123"));expect(feed.observe({...base,messages:rows,replyCount:2})).toBeUndefined();
    rows.push(row("g:pi/tool"));expect(feed.observe({...base,messages:rows,replyCount:3,busy:true})).toBeUndefined();
    rows.push(row("g:pi/final","uuid"));const after={...base,replyCount:4,messages:rows};
    expect(feed.observe(after)?.ref).toBe("g:pi/final");expect(feed.observe(after)).toBeUndefined();
    expect(feed.observe({...after,generation:"new"})).toBeUndefined();
    feed.reset();expect(feed.observe(after)).toBeUndefined();
  });
  it("places a compact panel relative to the avatar without moving it at either edge of a secondary display",()=>{
    const area={x:-1000,y:40,width:700,height:600};
    const top={x:-980,y:40,width:100,height:120},bottom={...top,x:-400,y:510};
    expect(bubbleBounds(top,area)).toMatchObject({x:-1000,y:164});
    expect(bubbleBounds(bottom,area)).toMatchObject({x:-592,y:350});
  });
});
