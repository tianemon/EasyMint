// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { advancePresentedText, BottomFollower, MotionFrameLoop, SentEntrance } from "./chat-presentation-motion";

function testClock() {
  let next = 0, now = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const clock = new MotionFrameLoop(fn => { pending.set(++next, fn); return next; }, id => pending.delete(id));
  return { clock, pending, step(dt = 16) {
    now += dt;
    const work = [...pending.values()];
    pending.clear();
    for (const fn of work) fn(now);
  }};
}

it("uses one frame stream for concurrent presentation tasks and cancels the last pending frame", () => {
  const {clock,pending,step} = testClock();
  const one=vi.fn(()=>true), two=vi.fn(()=>false);
  const stop=clock.add(one);
  clock.add(two);
  expect(pending.size).toBe(1);
  step();
  expect(one).toHaveBeenCalledTimes(1);
  expect(two).toHaveBeenCalledTimes(1);
  expect(pending.size).toBe(1);
  stop();
  expect(pending.size).toBe(0);
});

it("reveals complete graphemes, catches up on bursts and immediately replaces a corrected prefix", () => {
  expect(advancePresentedText("", "👩‍💻汉字")).toBe("👩‍💻");
  expect(advancePresentedText("已有", "已有e\u0301🙂")).toBe("已有e\u0301");
  const target = "汉".repeat(120);
  const first = advancePresentedText("", target);
  expect(first.length).toBeGreaterThan(1);
  expect(first.length).toBeLessThan(target.length);
  let visible = first;
  for (let i=0; i<100 && visible!==target; i++) visible=advancePresentedText(visible,target);
  expect(visible).toBe(target);
  expect(advancePresentedText("old", "corrected")).toBe("corrected");
});

it("tracks sustained high throughput without growing a backlog", () => {
  let visible = "", received = "";
  for (let frame = 0; frame < 120; frame++) {
    const previous = visible.length;
    received += "字".repeat(16);
    visible = advancePresentedText(visible, received, 1000 / 60);
    expect(received.length - visible.length).toBeLessThan(48);
    if (frame > 20) expect(visible.length - previous).toBe(16);
  }
});

it("eases into a new paragraph, preserves velocity across remeasurement and settles on rounded scroll offsets", () => {
  const {clock, step} = testClock();
  const follower = new BottomFollower(clock, () => false);
  let top = 0, height = 160;
  const list = document.createElement("div");
  Object.defineProperties(list, {
    clientHeight: {value: 100},
    scrollHeight: {get: () => height},
    scrollTop: {get: () => top, set: (value: number) => { top = Math.round(value); }},
  });
  follower.follow(list, () => true);
  step();
  const first = top;
  expect(first).toBeLessThan(4);
  step();
  expect(top - first).toBeGreaterThan(first);
  const previous = top;
  height += 30;
  follower.follow(list, () => true);
  step();
  expect(top - previous).toBeGreaterThan(first);
  expect(top - previous).toBeLessThan(12);
  for (let i = 0; i < 60 && follower.running; i++) step();
  expect(top).toBe(90);
  expect(follower.running).toBe(false);
});

it("continuously follows new measured height with one loop and immediately yields to user scroll", () => {
  const {clock,pending,step} = testClock();
  const follower=new BottomFollower(clock,()=>false);
  let allowed = true;
  const el = document.createElement("div");
  let height=350, top=200;
  Object.defineProperties(el,{
    clientHeight:{get:()=>100},
    scrollHeight:{get:()=>height},
    scrollTop:{get:()=>top,set:(n:number)=>{top=n;}},
  });
  const updated=vi.fn();
  follower.follow(el,()=>allowed,updated);
  step();
  expect(top).toBeGreaterThan(200);
  expect(top).toBeLessThan(250);
  const old=top;
  height=400;
  follower.follow(el,()=>allowed,updated);
  expect(pending.size).toBe(1);
  step();
  expect(top).toBeGreaterThan(old);
  expect(top).toBeLessThan(300);
  allowed=false;
  follower.stop();
  top=150;
  step();
  expect(top).toBe(150);
  expect(pending.size).toBe(0);
  allowed=true;
  follower.follow(el,()=>allowed,updated);
  for(let i=0;i<100&&follower.running;i++)step();
  expect(top).toBe(300);
  expect(updated).toHaveBeenLastCalledWith(true);
});

it("reduced motion puts the viewport directly at its target; does not schedule frames",()=>{
  const {clock,pending}=testClock();
  const follower=new BottomFollower(clock,()=>true);
  const el=document.createElement("div");
  let top=0;
  Object.defineProperties(el,{clientHeight:{get:()=>100},scrollHeight:{get:()=>350},scrollTop:{get:()=>top,set:(n:number)=>{top=n;}}});
  follower.follow(el,()=>true);
  expect(top).toBe(250);
  expect(pending.size).toBe(0);
});

it("animates each owner-marked new send once, without animating history, retry, late mount or reduced motion",()=>{
  let now=100, reduced=false;
  const {clock,step}=testClock();
  const entrance=new SentEntrance(()=>now,()=>reduced,clock);
  const node=document.createElement("div");
  document.body.append(node);
  const animate=vi.fn();
  Object.defineProperty(node,"animate",{value:animate});
  entrance.animate(node,"history");
  expect(animate).not.toHaveBeenCalled();
  entrance.remember("sent");
  entrance.animate(node,"sent");
  entrance.animate(node,"sent");
  step(); step();
  expect(animate).toHaveBeenCalledTimes(1);
  entrance.remember("late");
  now+=1001;
  entrance.animate(node,"late");
  reduced=true;
  entrance.remember("disabled");
  entrance.animate(node,"disabled");
  step();step();
  expect(animate).toHaveBeenCalledTimes(1);
  node.remove();
});

it("starts incoming MiBo replies at the visible composer edge and leaves rows below it to scroll into view", () => {
  const {clock, step} = testClock();
  const entrance = new SentEntrance(() => 0, () => false, clock);
  const list = document.createElement("div");
  const card = document.createElement("div");
  const row = document.createElement("div");
  document.body.append(list, card);
  list.append(row);
  let top = 350;
  list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600);
  card.getBoundingClientRect = () => new DOMRect(0, 430, 300, 160);
  row.getBoundingClientRect = () => new DOMRect(0, top, 200, 40);
  const animate = vi.fn();
  Object.defineProperty(row, "animate", {value: animate});
  for (const position of [350, 500]) {
    top = position;
    const id = String(top);
    entrance.remember(id, list, "bottom", card);
    entrance.animate(row, id);
    step(); step();
  }
  expect(animate.mock.calls[0]?.[0][0]).toEqual({transform: "translate(0px, 80px)", opacity: 0});
  expect(animate.mock.calls[1]?.[0][0].transform).toBe("translate(0px, 0px)");
  list.remove();
  card.remove();
});

it("holds old position until measured, then sends smoothly to bottom without restarting on resize",()=>{
  const {clock,step}=testClock();
  const follower=new BottomFollower(clock,()=>false);
  let top=200,height=300,allowed=true;
  const node=document.createElement("div");
  Object.defineProperties(node,{clientHeight:{get:()=>100},scrollHeight:{get:()=>height},scrollTop:{get:()=>top,set:(n:number)=>{top=n;}}});
  expect(follower.prepareSend(node,()=>allowed)).toBe(true);
  height=420;
  follower.follow(node,()=>allowed);
  expect(top).toBe(200);
  step();step();
  expect(top).toBe(200);
  step();
  expect(top).toBeGreaterThan(200);
  expect(top).toBeLessThan(320);
  for(let i=0;i<12;i++)step();
  expect(top).toBe(320);
  expect(follower.running).toBe(false);
  follower.prepareSend(node,()=>allowed);
  height=550;
  step();step();step();
  allowed=false;
  const before=top;step();expect(top).toBe(before);
});

it("starts background at the actual straight segment and moves text without scale",()=>{
  const {clock,step}=testClock();
  const entrance=new SentEntrance(()=>100,()=>false,clock);
  const field=document.createElement("textarea"),card=document.createElement("div");
  const node=document.createElement("div"),bubble=document.createElement("div");
  field.style.padding="4px"; card.style.borderRadius="22px";
  card.append(field); bubble.className="msg-bubble-user";
  bubble.style.backgroundColor="rgb(0, 100, 200)"; bubble.style.padding="8px";
  node.append(bubble);document.body.append(card,node);
  vi.spyOn(card,"getBoundingClientRect").mockReturnValue(new DOMRect(10,300,300,44));
  vi.spyOn(field,"getBoundingClientRect").mockReturnValue(new DOMRect(22,304,250,30));
  vi.spyOn(node,"getBoundingClientRect").mockReturnValue(new DOMRect(100,200,100,44));
  vi.spyOn(bubble,"getBoundingClientRect").mockReturnValue(new DOMRect(100,200,100,44));
  const animate=vi.fn(()=>({cancel(){},finished:new Promise(()=>{})}));
  Object.defineProperty(node,"animate",{value:animate});
  entrance.remember("sent",field,"input",card);
  entrance.animate(node,"sent");
  step();step();
  expect(node.classList.contains("em-sent-morph")).toBe(true);
  expect(Number(node.style.getPropertyValue("--sent-ghost-sx"))).toBeCloseTo(2.56);
  const [keyframes,opts]=animate.mock.calls[0] as unknown as [Keyframe[],KeyframeAnimationOptions];
  expect(keyframes[0]?.transform).toBe("translate(-82px, 100px)");
  expect(opts.duration).toBe(150);
  expect(node.style.getPropertyValue("--sent-ghost-dx")).toBe("14px");
  expect(node.style.getPropertyValue("--sent-ghost-dy")).toBe("0px");
  entrance.clear();
  expect(node.classList.contains("em-sent-morph")).toBe(false);
  card.remove();node.remove();
});
