// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PromptOptimizationButton } from "./PromptOptimizationButton";

it("submits one draft per click, discards a late result after edits, and allows a fresh rewrite", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fixture = document.createElement("div");
  document.body.append(fixture);
  const root = createRoot(fixture);
  let finish!: (text: string) => void;
  const onOptimize = vi.fn((_draft: string, _signal: AbortSignal) => new Promise<string>(resolve => { finish = resolve; }));
  const onOptimized = vi.fn();
  const render = (draft: string) => act(async () => root.render(
    <PromptOptimizationButton owner="one" active draft={draft} onOptimize={onOptimize} onOptimized={onOptimized} />,
  ));
  try {
    await render("");
    const button = fixture.querySelector("button")!;
    expect(button.disabled).toBe(true);
    await render("第一次草稿");
    await act(async () => { button.click(); button.click(); });
    expect(onOptimize).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await render("新的草稿");
    expect(onOptimize.mock.calls[0]?.[1].aborted).toBe(true);
    await act(async () => finish("迟到的结果"));
    expect(onOptimized).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    await act(async () => finish("新的改写结果"));
    expect(onOptimize.mock.calls[1]?.[0]).toBe("新的草稿");
    expect(onOptimized).toHaveBeenCalledExactlyOnceWith("新的草稿", "新的改写结果");
  } finally {
    await act(async () => root.unmount());
    fixture.remove();
    vi.unstubAllGlobals();
  }
});
