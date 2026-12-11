// @vitest-environment happy-dom
import {readFileSync} from "node:fs";
import {beforeAll,describe,expect,it,vi} from "vitest";

vi.mock("react-dom/client",()=>({createRoot:()=>({render:()=>{}})}));
vi.mock("./components/MiBoAvatar",()=>({MiBoAvatar:()=>null}));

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
    await import("./mibo-companion");
  });

  const pointer=(type:string,x:number,button=0,buttons=1)=>{
    const event=new PointerEvent(type,{pointerId:1,isPrimary:true,pointerType:"mouse",
      screenX:x,screenY:80,button,buttons,bubbles:true,cancelable:true});
    expect(open.dispatchEvent(event)).toBe(true);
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
    expect(click(1)).toBe(false);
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
    expect(click(0)).toBe(false);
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
