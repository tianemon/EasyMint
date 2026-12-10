// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SentChatAttachments } from "./SentChatAttachments";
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
    expect(host.querySelector(".msg-bubble-user")?.textContent).toBe("核对布局");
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
