// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatAttachmentMenu } from "./ChatAttachmentMenu";

it.each(["drawer", "balance"] as const)("preserves layout and keyboard selection with the %s surface", async (appearance) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const choose = vi.fn(), dismiss = vi.fn();
  const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(180, 160, 22, 24));
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(156);
  function Fixture() {
    const anchor = useRef<HTMLButtonElement>(null);
    return <><button type="button" ref={anchor}>+</button><ChatAttachmentMenu
      appearance={appearance} anchor={anchor} id="attachment-glass-test" imageLabel="图片" fileLabel="文档"
      onClose={dismiss} onChoose={choose}/></>;
  }
  try {
    await act(async () => root.render(<Fixture/>));
    const popup = document.getElementById("attachment-glass-test")!;
    const [image, file] = popup.querySelectorAll("button");
    expect(popup.classList.contains("chat-attachment-glass-menu")).toBe(true);
    expect(popup.style.left).toBe("113px"); // 191px trigger center minus half the menu.
    expect(popup.style.bottom).toBe(`${window.innerHeight - 160 + 11}px`);
    expect(image?.classList.contains("chat-attachment-glass-action")).toBe(true);
    expect(file?.classList.contains("chat-attachment-glass-action")).toBe(true);
    expect(image?.textContent).toBe("图片");
    expect(file?.textContent).toBe("文档");
    expect(file?.querySelector("svg.lucide-file-text path:last-child")?.getAttribute("d"))
      .toBe("M16 17H8");
    expect(popup.classList.contains("em-glass")).toBe(appearance === "drawer");
    expect(popup.classList.contains("plan-usage-surface")).toBe(appearance === "balance");
    expect(popup.querySelector("filter")).toBeNull();
    for (const button of [image, file]) {
      expect(button?.querySelectorAll(":scope > .chat-attachment-foreground")).toHaveLength(2);
    }
    expect(document.activeElement).toBe(image);
    await act(async () => image!.dispatchEvent(new KeyboardEvent("keydown", { key:"ArrowDown", bubbles:true })));
    expect(document.activeElement).toBe(file);
    await act(async () => file!.click());
    expect(choose).toHaveBeenCalledOnce();
    expect(choose).toHaveBeenCalledWith("file");
    expect(dismiss).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(host.querySelector("button"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    box.mockRestore();
    width.mockRestore();
    vi.unstubAllGlobals();
  }
});
