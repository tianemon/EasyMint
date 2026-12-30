// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatModelPicker } from "./ChatModelPicker";
import { uiI18n } from "../lib/i18n";

it("previews only supported thinking levels and applies a model and level together", async () => {
  const oldApi = window.electronAPI;
  const fixture = document.createElement("div");
  document.body.append(fixture);
  const root = createRoot(fixture);
  let slow!: (levels: string[]) => void;
  const getModelThinkingSupport = vi.fn((model: string) => model === "slow"
    ? new Promise<string[]>((resolve) => { slow = resolve; }) : Promise.resolve(["off", "high", "max"]));
  const select = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { agent: { getModelThinkingSupport } } });
  try {
    await uiI18n.changeLanguage("en");
    await act(async () => root.render(<ChatModelPicker active model="flash" models={["flash", "slow", "pro"]}
      labels={{ flash: "DeepSeek V4.1 Flash", slow: "Another model", pro: "DeepSeek V4 Pro" }}
      thinkingLevel="high" thinkingLevels={["off", "low", "high"]} onSelect={select} />));
    const trigger = fixture.querySelector<HTMLButtonElement>(".composer-model-trigger")!;
    expect(trigger.querySelector("svg")).toBeNull();
    expect(trigger.querySelector(".composer-model-name")?.textContent).toBe("DeepSeek V4.1 Flash");
    await act(async () => trigger.click());
    const models = document.querySelectorAll<HTMLButtonElement>(".composer-model-models button");
    for (const row of models) expect(row.querySelector("svg.lucide-chevron-right[aria-hidden=true]")).toBeTruthy();
    const grades = () => [...document.querySelectorAll<HTMLButtonElement>(".composer-model-levels button")];
    expect(document.querySelector(".composer-model-levels")).toBeNull();
    await act(async () => models[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(grades().map((button) => button.textContent)).toEqual(["Off", "Low", "High"]);
    expect(document.querySelector(".composer-model-popup")?.contains(grades()[0]!)).toBe(false);
    await act(async () => models[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await act(async () => models[2]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await act(async () => slow(["off", "low"]));
    expect(grades().map((button) => button.textContent)).toEqual(["Off", "High", "Maximum"]);
    expect(select).not.toHaveBeenCalled();
    await act(async () => grades().at(-1)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => grades().at(-1)!.click());
    expect(select).toHaveBeenCalledWith("pro", "max");
    expect(document.querySelector(".composer-model-popup")).toBeNull();
    await act(async () => trigger.click());
    const first = document.querySelector<HTMLButtonElement>(".composer-model-models button")!;
    expect(document.activeElement).toBe(first);
    expect(grades()).toHaveLength(0);
    await act(async () => first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(document.activeElement).toBe(grades()[2]);
    await act(async () => grades()[2]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector(".composer-model-levels")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger.click());
    const focused = document.querySelector<HTMLButtonElement>('[data-model="flash"]')!;
    const hovered = document.querySelector<HTMLButtonElement>('[data-model="pro"]')!;
    await act(async () => hovered.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(document.activeElement).toBe(focused);
    expect(grades().map(button => button.textContent)).toEqual(["Off", "High", "Maximum"]);
    await act(async () => focused.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(grades().map(button => button.textContent)).toEqual(["Off", "Low", "High"]);
    expect(document.activeElement).toBe(grades()[2]);
    await act(async () => grades()[2]!.click());
    expect(select).toHaveBeenLastCalledWith("flash", "high");
  } finally {
    await act(async () => root.unmount());
    fixture.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
    await uiI18n.changeLanguage("zh-CN");
  }
});

it("toggles minimal output independently of the selected model and thinking level", async () => {
  const fixture = document.createElement("div");
  document.body.append(fixture);
  const root = createRoot(fixture);
  const select = vi.fn();
  const toggle = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(<ChatModelPicker active model="fixture" models={["fixture"]}
      labels={{}} thinkingLevel="high" onSelect={select} outputMode="standard" onOutputModeChange={toggle} />));
    await act(async () => fixture.querySelector<HTMLButtonElement>(".composer-model-trigger")!.click());
    const switchButton = document.querySelector<HTMLButtonElement>(".composer-model-output button")!;
    expect(switchButton.getAttribute("role")).toBe("checkbox");
    expect(switchButton.getAttribute("aria-checked")).toBe("false");
    expect(switchButton.querySelector(".composer-model-output-check")).toBeTruthy();
    const help = switchButton.querySelector<HTMLElement>(".composer-model-output-help")!;
    const description = document.getElementById(switchButton.getAttribute("aria-describedby")!)!;
    expect(help.dataset.emTooltip).toBe(description.textContent);
    expect(description.textContent).toBe("极简输出只省去汇报中不必要的信息，不改变思考等级。");
    await act(async () => help.click());
    expect(toggle).not.toHaveBeenCalled();
    expect(switchButton.parentElement?.querySelector(".composer-model-levels-status")).toBeNull();
    await act(async () => switchButton.click());
    expect(toggle).toHaveBeenCalledWith("minimal");
    await act(async () => root.render(<ChatModelPicker active model="fixture" models={["fixture"]}
      labels={{}} thinkingLevel="high" onSelect={select} outputMode="minimal" onOutputModeChange={toggle} />));
    expect(switchButton.getAttribute("aria-checked")).toBe("true");
    expect(switchButton.querySelector(".composer-model-output-check svg")).toBeTruthy();
    await act(async () => switchButton.click());
    expect(toggle).toHaveBeenLastCalledWith("standard");
    expect(select).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    fixture.remove();
    vi.unstubAllGlobals();
  }
});
