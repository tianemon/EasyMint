// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TextBlockView } from "./ChatBlocks";

it("buffers only new live graphemes, then immediately renders the complete final reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let next=0, now=0;
  const frames=new Map<number,FrameRequestCallback>();
  const raf=vi.spyOn(globalThis,"requestAnimationFrame").mockImplementation(fn=>{frames.set(++next,fn);return next;});
  const cancel=vi.spyOn(globalThis,"cancelAnimationFrame").mockImplementation(id=>{frames.delete(id);});
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const render=(text:string,streaming=true)=>act(async()=>root.render(<TextBlockView block={{kind:"text",text,keyPrefix:"test-reply"}} streaming={streaming} tail={streaming}/>));
  const step=(dt=32)=>act(async()=>{
    now+=dt; const pending=[...frames.values()]; frames.clear(); for(const fn of pending) fn(now);
  });
  try {
    await render("Base");
    expect(host.textContent?.trim()).toBe("Base");
    await render("Base换段");
    await step(16);
    expect(host.textContent?.trim()).toBe("Base换");
    const complete="Base换段\n\n" + "汉".repeat(36);
    await render(complete);
    expect(host.textContent?.trim()).toBe("Base换");
    await step(); await step();
    expect(host.textContent?.trim()).toContain("段");
    expect(host.textContent?.trim()).not.toBe(complete);
    expect(host.querySelector(".stream-tail-fade")).not.toBeNull();
    await render(complete,false);
    const rendered = complete.replace("\n\n", "\n");
    expect(host.textContent?.trim()).toBe(rendered);
    expect(host.querySelector(".stream-tail-fade")).toBeNull();
    expect(frames.size).toBe(0);
    await render(complete,true);
    expect(host.textContent?.trim()).toBe(rendered);
  } finally {
    await act(async()=>root.unmount());
    host.remove(); raf.mockRestore(); cancel.mockRestore(); vi.unstubAllGlobals();
  }
});
