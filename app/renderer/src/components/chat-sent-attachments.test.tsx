// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SentChatAttachments } from "./SentChatAttachments";
import { AttachPreview } from "./ChatInput";
import { projectUserChatText } from "./chat-utils";
import { UserBubble } from "./ChatPanel";
import type { ChatMessage } from "./chat-utils";

it("keeps a sent screenshot and document directly visible and previews the original independently of text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const src = "data:image/png;base64,iVBORw0KGgo=";
  const file = { kind: "image" as const, name: "Screenshot.png", path: "/fixture/Screenshot.png" };
  const readUpload = vi.fn(async () => src);
  vi.stubGlobal("electronAPI", { file: { readUpload } });
  const msg: ChatMessage = {
    id: 1, role: "user", timestamp: 1,
    attaches: [file, { kind: "doc", name: "验收记录.txt", path: "/fixture/notes.txt" }],
  };
  const onViewImage = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (message: ChatMessage) => act(async () => {
    root.render(<UserBubble msg={message} onViewImage={onViewImage}
      actions={{ text: message.text ?? "", onPin: () => {}, sid: "fixture", visible: false }} />);
  });
  try {
    await render(msg);
    expect(readUpload).toHaveBeenCalledExactlyOnceWith(file.path);
    expect(host.querySelector(".chat-photo-stack")).toBeNull();
    expect(host.querySelector(".chat-sent-image img")?.getAttribute("src")).toBe(src);
    expect(host.querySelector(".msg-bubble-user")).toBeNull();
    expect(host.querySelector(".chat-sent-file")?.textContent).toContain("验收记录.txt");
    expect(host.textContent).not.toContain(file.name);
    await act(async () => host.querySelector<HTMLButtonElement>(".chat-sent-image")!.click());
    expect(onViewImage).toHaveBeenCalledExactlyOnceWith(src);

    await render({ ...msg, text: "核对布局" });
    expect(host.querySelector(".msg-bubble-user")?.textContent?.trimEnd()).toBe("核对布局");
    expect(host.querySelector(".chat-sent-attachments")?.nextElementSibling?.classList.contains("msg-bubble-user")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});


it.each([1,2,3,4,6])("uses the approved fixed grid and overflow for %i images",async count=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host),preview=vi.fn();
  const images=Array.from({length:count},(_,i)=>({src:"fixture-image-"+i}));
  try {
    await act(async()=>root.render(<SentChatAttachments images={images} fileNames={["notes.txt"]} onPreview={preview}/>));
    expect(host.querySelectorAll(".chat-photo-tile")).toHaveLength(Math.min(3,count));
    expect(host.querySelector(".chat-sent-file")?.textContent).toContain("notes.txt");
    const overflow=host.querySelector<HTMLButtonElement>(".chat-photo-stack");
    if(count<=3){expect(overflow).toBeNull();return;}
    expect(overflow?.querySelector("img")?.getAttribute("src")).toBe("fixture-image-2");
    expect(overflow?.querySelector(".chat-photo-more-count")?.textContent).toBe("+"+(count-3));
    await act(async()=>host.querySelector<HTMLButtonElement>(".chat-sent-image")!.click());
    expect(preview).toHaveBeenCalledExactlyOnceWith("fixture-image-0");
    await act(async()=>overflow!.click());
    expect(host.querySelectorAll(".chat-photo-tile")).toHaveLength(count);
    expect(preview).toHaveBeenCalledTimes(1);
    const collapse=host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!;
    expect(document.activeElement).toBe(collapse);
    await act(async()=>collapse.click());
    expect(host.querySelectorAll(".chat-photo-tile")).toHaveLength(3);
    expect(document.activeElement).toBe(host.querySelector(".chat-photo-stack"));
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it.each(["draft", "history"])("opens, copies and saves full pasted TXT in %s without invoking the message menu",async mode=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const path = "/fixture/pasted-text/pasted-text-11111111-1111-4111-8111-111111111111.txt";
  const text = "<b>不是标签</b>\n" + "文字".repeat(12000) + "终点";
  const readPastedText = vi.fn(async()=>text), savePastedTextAs = vi.fn(async()=>true), writeText = vi.fn();
  vi.stubGlobal("electronAPI", {file:{readPastedText,savePastedTextAs}});
  vi.stubGlobal("navigator", {clipboard:{writeText}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  const parent=vi.fn();
  const msg:ChatMessage={id:1,role:"user",timestamp:1,...projectUserChatText(`[File #1: ${path}]`)};
  try {
    await act(async()=>root.render(<div onContextMenu={parent}>{mode==="draft" ? <AttachPreview attaches={msg.attaches!} setAttaches={()=>{}}/> :
      <UserBubble msg={msg} actions={{text:"",onPin:()=>{},sid:"fixture",visible:false}}/>}</div>));
    const card=host.querySelector<HTMLButtonElement>('button[data-em-tooltip$=".txt"]')!;
    expect(readPastedText).not.toHaveBeenCalled();
    const menu=async(index:number)=>{
      await act(async()=>{card.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));});
      await act(async()=>document.querySelectorAll<HTMLButtonElement>("[data-context-menu] button")[index]!.click());
    };
    await menu(1);expect(writeText).toHaveBeenCalledWith(text);
    await menu(2);expect(savePastedTextAs).toHaveBeenCalledWith(path);
    expect(parent).not.toHaveBeenCalled();
    await act(async()=>card.click());
    expect(readPastedText).toHaveBeenCalledWith(path);
    const dialog=document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(text);expect(dialog.querySelector("b")).toBeNull();
  } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
