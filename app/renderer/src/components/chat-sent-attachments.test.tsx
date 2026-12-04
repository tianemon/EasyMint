// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { UserBubble } from "./ChatPanel";
import type { ChatMessage } from "./chat-utils";

it("loads screenshots for a sent message, stacks them with files, and opens the original independently of the text bubble", async () => {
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
    const stack = host.querySelector<HTMLButtonElement>(".chat-attachment-stack")!;
    expect(stack.getAttribute("aria-expanded")).toBe("false");
    expect(stack.querySelector("img")?.getAttribute("src")).toBe(src);
    expect(host.querySelector(".msg-bubble-user")).toBeNull();

    await act(async () => stack.click());
    expect(onViewImage).not.toHaveBeenCalled();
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
