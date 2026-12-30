// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {MiBoChatAvatarSettings} from "./MiBoChatAvatarSettings";
import {MintBotLayoutControls} from "./MintBotLayoutControls";
import {avatarFixture} from "./mibo-avatar-fixture.test-helper";
import {uiText} from "../../lib/i18n";

it("follows only an enabled desktop character, restores the independent image, and preserves both choices after reopening",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const original=window.electronAPI;
  const fixture=avatarFixture(),saveAppearance=vi.fn(async id=>id);
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{...fixture,saveAppearance}}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const show=()=>root.render(<><MiBoChatAvatarSettings initiallyOpen={false} style="teacher"/><MintBotLayoutControls style="teacher"/></>);
  const button=(key:string)=>[...document.querySelectorAll<HTMLButtonElement>("button")].find(el=>el.getAttribute("aria-label")===uiText(key)||el.textContent===uiText(key));
  const portrait=()=>host.querySelector<HTMLElement>(".mintbot-avatar")!;
  const click=async(key:string)=>act(async()=>button(key)!.click());
  const upload=async(file:File)=>{
    const input=document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input,"files",{configurable:true,value:[file]});
    await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}));});
  };
  const webp="data:image/webp;base64,UklGRg==",close=vi.fn();
  const draw=vi.fn();
  vi.stubGlobal("createImageBitmap",vi.fn(async()=>({width:1024,height:512,close})));
  const canvas=vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({drawImage:draw} as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype,"toDataURL").mockReturnValue(webp);
  try{
    await act(async()=>show());
    expect(button("mibo.avatar.follow")).toBeUndefined();
    expect(button("mintbot.appearance")).toBeUndefined();
    expect(portrait().style.backgroundImage).toContain("/maid-open.svg");
    await click("collaboration.changeAvatar");
    await upload(new File(["invalid"],"demo.svg",{type:"image/svg+xml"}));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(uiText("collaboration.avatarInvalid"));
    expect(fixture.chatAvatar.edit).not.toHaveBeenCalled();
    await upload(new File(["pixels"],"fixture.png",{type:"image/png"}));
    expect(draw).toHaveBeenCalledWith(expect.anything(),0,0,256,128);
    expect(close).toHaveBeenCalledOnce();expect(canvas).toHaveBeenCalledOnce();
    expect((portrait() as HTMLImageElement).src).toBe(webp);
    await click("mintbot.companion.desktop");
    expect(button("mintbot.appearance")).toBeDefined();
    expect(button("mibo.avatar.follow")?.getAttribute("aria-checked")).toBe("false");
    await click("mintbot.appearance");
    expect(document.querySelectorAll('[role="dialog"] .mintbot-appearance-grid button')).toHaveLength(6);
    const dialog=document.querySelector('[role="dialog"]')!;
    await act(async()=>dialog.querySelector<HTMLElement>('[data-avatar="builder"]')!.closest("button")!.click());
    await click("mintbot.character.useAppearance");
    expect(saveAppearance).toHaveBeenCalledExactlyOnceWith("builder");
    await act(async()=>dialog.querySelector<HTMLButtonElement>("button")!.click());
    await click("mibo.avatar.follow");
    expect(portrait().style.backgroundImage).toContain("/chat/teacher.png");
    expect(button("collaboration.changeAvatar")?.disabled).toBe(true);
    expect(button("mibo.avatar.illustrated")?.getAttribute("aria-pressed")).toBe("true");
    await click("mibo.avatar.vector");
    expect(portrait().style.backgroundImage).toContain("/teacher-open.svg");
    await click("mibo.avatar.illustrated");
    expect(portrait().style.backgroundImage).toContain("/chat/teacher.png");
    await click("mintbot.companion.desktop");
    expect(button("mibo.avatar.follow")).toBeUndefined();
    expect((portrait() as HTMLImageElement).src).toBe(webp);
    expect(button("collaboration.changeAvatar")?.disabled).toBe(false);
    await act(async()=>root.render(null));await act(async()=>show());
    expect((portrait() as HTMLImageElement).src).toBe(webp);
    await click("mintbot.companion.desktop");expect(button("mibo.avatar.follow")?.getAttribute("aria-checked")).toBe("true");
    await click("mibo.avatar.follow");await click("collaboration.changeAvatar");
    await act(async()=>document.querySelector<HTMLElement>('[role="dialog"] [data-avatar="catgirl"]')!.closest("button")!.click());
    expect(portrait().style.backgroundImage).toContain("/chat/cat.png");
    await click("collaboration.changeAvatar");await click("mibo.avatar.custom");
    expect((portrait() as HTMLImageElement).src).toBe(webp);
  }finally{
    await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:original});vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});
