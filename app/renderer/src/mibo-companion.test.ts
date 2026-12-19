// @vitest-environment happy-dom
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {beforeAll,describe,expect,it,vi} from "vitest";

const actor=vi.hoisted(()=>({touch:vi.fn(),cancelTouch:vi.fn(),dispose:vi.fn()}));
vi.mock("./pet/stage",async importOriginal=>({
  ...await importOriginal<typeof import("./pet/stage")>(),
  mountPet:async()=>actor,
}));

describe("MiBo 桌面形象",()=>{
  const drag=vi.fn(async (_phase:string)=>true);
  let open:HTMLAnchorElement;
  let captured:number|undefined;
  beforeAll(async()=>{
    document.body.innerHTML='<a id="open" draggable="false"><span id="avatar"></span></a>';
    open=document.querySelector("a")!;
    open.setPointerCapture=(id)=>{captured=id;};
    open.hasPointerCapture=(id)=>captured===id;
    open.releasePointerCapture=()=>{captured=undefined;};
    Object.defineProperty(window,"miboActorState",{value:{avatarDrag:drag},configurable:true});
    const previous=location.href;
    const url=new URL(previous);
    url.searchParams.set("interact","Double-click to chat · Right-click → Action wheel → Props");
    history.replaceState(null,"",url.href);
    try { await import("./mibo-companion"); }
    finally { history.replaceState(null,"",previous); }
    // Loading the lazy module does not settle the async mount chain. Wait for the ready UI.
    await vi.waitFor(()=>expect(open.hasAttribute("aria-description")).toBe(true));
  });

  it("shows the action wheel hint on hover without replacing the accessible open label",()=>{
    const hint="Double-click to chat · Right-click → Action wheel → Props";
    expect(open.title).toBe("");
    expect(open.querySelector(".pet-controls-hint")?.textContent).toBe(hint);
    expect(open.getAttribute("aria-description")).toBe(hint);
    expect(open.getAttribute("aria-label")).toBe("MiBo");
  });

  const pointer=(type:string,x:number,button=0,buttons=1,altKey=false)=>{
    const event=new PointerEvent(type,{pointerId:1,isPrimary:true,pointerType:"mouse",
      screenX:x,screenY:80,button,buttons,altKey,bubbles:true,cancelable:true});
    open.dispatchEvent(event);
  };
  const click=(detail:number)=>{
    const event=new MouseEvent("click",{detail,cancelable:true,bubbles:true});
    open.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("left click stays a click after small jitter; drag prevents opening chat",async()=>{
    pointer("pointerdown",50);
    pointer("pointermove",52);
    pointer("pointerup",52,0,0);
    expect(click(1)).toBe(true);
    expect(actor.touch).toHaveBeenCalledOnce();
    expect(drag.mock.calls.map(([phase])=>phase)).toEqual(["begin","cancel"]);
    drag.mockClear();

    pointer("pointerdown",50);
    pointer("pointermove",66);
    expect(open.getAttribute("data-dragging")).toBe("");
    pointer("pointerup",68,0,0);
    expect(click(1)).toBe(true);
    expect(drag.mock.calls.map(([phase])=>phase)).toEqual(["begin","end"]);
    expect(open.hasAttribute("data-dragging")).toBe(false);
    expect(captured).toBeUndefined();
    expect(actor.touch).toHaveBeenCalledOnce();
    expect(click(0)).toBe(false);
  });

  it("uses Option drag only to open and arm the wheel, then leaves it open on key-up",()=>{
    drag.mockClear();actor.touch.mockClear();
    pointer("pointerdown",50,0,1,true);
    pointer("pointermove",52,0,1,true);
    pointer("pointermove",66,0,1,true);
    pointer("pointerup",70,0,0,true);
    expect(click(1)).toBe(true);
    expect(actor.touch).not.toHaveBeenCalled();
    expect(drag.mock.calls.map(([phase])=>phase)).toEqual(["wheel-track","wheel-begin","wheel-arm"]);
    expect(captured).toBeUndefined();
    window.dispatchEvent(new KeyboardEvent("keyup",{key:"Alt"}));
    expect(drag.mock.lastCall).toEqual(["wheel-arm"]);
  });
  it("arms after a real gesture even if the modifier was released first",()=>{
    drag.mockClear();
    pointer("pointerdown",50,0,1,true);
    pointer("pointermove",70,0,1,true);
    window.dispatchEvent(new KeyboardEvent("keyup",{key:"Alt"}));
    pointer("pointermove",74,0,1,false);
    pointer("pointerup",75,0,0,false);
    expect(drag.mock.calls.map(([phase])=>phase)).toEqual(["wheel-track","wheel-begin","wheel-arm"]);
    expect(click(1)).toBe(true);
  });

  it("does not open the wheel if the key is released before crossing the threshold",()=>{
    drag.mockClear();
    pointer("pointerdown",50,0,1,true);
    pointer("pointermove",52,0,1,true);
    window.dispatchEvent(new KeyboardEvent("keyup",{key:"Alt"}));
    pointer("pointermove",70,0,1,false);
    pointer("pointerup",70,0,0,false);
    expect(drag.mock.calls.map(([phase])=>phase)).toEqual(["wheel-track","wheel-cancel"]);
    expect(click(1)).toBe(true);
  });

  it("reserves the guarded MiBo link for the second click and cancels the pending single",()=>{
    actor.touch.mockClear();actor.cancelTouch.mockClear();
    expect(click(1)).toBe(true);
    expect(click(2)).toBe(false);
    expect(open.href).toBe("https://mibo-companion.invalid/open");
    expect(actor.cancelTouch).toHaveBeenCalledOnce();
    expect(actor.touch).toHaveBeenCalledOnce();
    expect(click(3)).toBe(true);
  });

  it("keeps both native viewport axes free of scrollbars",()=>{
    const css=readFileSync("app/renderer/src/mibo-companion.css","utf8");
    expect(css).toMatch(/html, body \{[^}]*margin: 0;[^}]*overflow: hidden;/u);
    expect(css).not.toMatch(/html, body \{[^}]*padding:/u);
  });

  it("leaves right-click and keyboard activation alone",()=>{
    drag.mockClear();
    pointer("pointerdown",50,2,2);
    pointer("pointerup",50,2,0);
    const menu=new MouseEvent("contextmenu",{button:2,cancelable:true,bubbles:true});
    expect(open.dispatchEvent(menu)).toBe(true);
    expect(drag).not.toHaveBeenCalled();
    expect(click(0)).toBe(false);
  });
});

it("renders a separately checked, keyboard-accessible model switch in the Windows menu",()=>{
  const menu=document.implementation.createHTMLDocument();
  const html=readFileSync("assets/companion-menu/index.html","utf8");
  menu.body.innerHTML=html.slice(html.indexOf("<body>")+6,html.indexOf("</body>"));
  runInNewContext(readFileSync("assets/companion-menu/menu.js","utf8"),{
    document:menu,URLSearchParams,location:{search:"?model=AI+interaction&modelChecked=true&checked=false"},
  });
  const model=menu.querySelector('main > a[href="model"]')!;
  expect(model.getAttribute("role")).toBe("menuitemcheckbox");
  expect(model.getAttribute("aria-checked")).toBe("true");
  expect(model.textContent).toBe("AI interaction");
  expect(menu.querySelector('a[href="toggle"]')!.getAttribute("aria-checked")).toBe("false");
  menu.dispatchEvent(new KeyboardEvent("keydown",{key:"Home"}));
  menu.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown"}));
  expect(menu.activeElement).toBe(menu.querySelector('a[href="wheel"]'));
  menu.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown"}));
  expect(menu.activeElement).toBe(model);
});

it("right-click wheel uses the same layers and supports keyboard navigation",()=>{
  const doc=document.implementation.createHTMLDocument();
  doc.body.innerHTML='<main><strong class="hub"></strong><div class="ring"></div></main>';
  const assign=vi.fn();
  runInNewContext(readFileSync("assets/companion-menu/drag-wheel.js","utf8"),{
    document:doc,URLSearchParams,location:{assign,search:"?gesture=0&motion=Motion&face=Face&props=Props&faceItem=shy:Shy"},
  });
  expect(doc.activeElement).toBe(doc.querySelector("main"));
  expect(doc.querySelector(".sector.keyboard")).toBeNull();
  doc.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight"}));
  expect(doc.activeElement?.textContent).toBe("↗Motion");
  expect(doc.querySelectorAll(".sector")[0]?.classList.contains("keyboard")).toBe(true);
  doc.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight"}));
  expect(doc.activeElement?.textContent).toBe("☺Face");
  (doc.activeElement as HTMLButtonElement).click();
  expect(doc.querySelector(".hub")?.textContent).toBe("Face");
  expect(doc.activeElement?.textContent).toBe("☺️Shy");
  (doc.activeElement as HTMLButtonElement).click();
  expect(assign).toHaveBeenCalledExactlyOnceWith("shy");
});

it("uses equal clickable annular sectors with inset dividers and dispatches a plain click once",()=>{
  const doc=document.implementation.createHTMLDocument();
  doc.body.innerHTML='<main><strong class="hub"></strong><div class="ring"></div></main>';
  const assign=vi.fn();
  const faceEntries=["smile:Smile","shy:Shy","blink:Blink","joy:Joy","angry:Angry","sulk:Sulk","surprise:Surprise","glance:Glance"];
  const query=new URLSearchParams({motion:"Motion",face:"Face",props:"Props"});
  faceEntries.forEach(item=>query.append("faceItem",item));
  runInNewContext(readFileSync("assets/companion-menu/drag-wheel.js","utf8"),{
    document:doc,URLSearchParams,location:{assign,search:"?"+query},
  });
  const click=(el:Element)=>el.dispatchEvent(new MouseEvent("click",{detail:1,bubbles:true,cancelable:true}));
  const slices=()=>Array.from(doc.querySelectorAll("path.sector"));
  const labels=()=>Array.from(doc.querySelectorAll("button"),b=>b.textContent);
  expect(labels()).toEqual(["↗Motion","☺Face","✧Props"]);
  expect(doc.querySelectorAll(".boundaries path")).toHaveLength(3);
  expect(slices().map(p=>p.getAttribute("d")?.match(/A132 132/g)?.length)).toEqual([1,1,1]);
  const face=slices()[1]!;
  expect(doc.querySelector(".slices")?.hasAttribute("data-pointer")).toBe(false);
  face.dispatchEvent(new MouseEvent("pointermove",{bubbles:true}));
  expect(doc.querySelector(".slices")?.hasAttribute("data-pointer")).toBe(true);
  expect(doc.querySelector(".sector.keyboard")).toBeNull();
  expect(labels()).toHaveLength(3);
  click(face);
  expect(slices()).toHaveLength(8);
  expect(doc.querySelector(".sector.keyboard")).toBeNull();
  expect(doc.querySelector(".slices")?.hasAttribute("data-pointer")).toBe(false);
  const divider=doc.querySelector(".boundaries path")!.getAttribute("d")!;
  const [x1,y1,x2,y2]=divider.match(/[\d.]+/g)!.map(Number);
  expect(Math.hypot(x1!-132,y1!-132)).toBeCloseTo(59,2);
  expect(Math.hypot(x2!-132,y2!-132)).toBeCloseTo(124,2);
  const shy=slices()[1]!;
  click(shy);click(shy);
  expect(assign).toHaveBeenCalledExactlyOnceWith("shy");
});

it("dismisses instead of choosing when an empty part of the wheel is clicked",()=>{
  const doc=document.implementation.createHTMLDocument();
  doc.body.innerHTML='<main><strong class="hub"></strong><div class="ring"></div></main>';
  const assign=vi.fn();
  runInNewContext(readFileSync("assets/companion-menu/drag-wheel.js","utf8"),{
    document:doc,URLSearchParams,location:{assign,search:"?motion=Motion&face=Face&props=Props"},
  });
  doc.querySelector("main")!.dispatchEvent(new MouseEvent("click",{detail:1,bubbles:true}));
  expect(assign).toHaveBeenCalledExactlyOnceWith("close");
});
