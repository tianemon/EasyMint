// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScheduleDateField, TimeZoneField } from "./ScheduleFields";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("uses a themed leap-month calendar without changing the ISO calendar date or using a native popup", async () => {
  function DateFixture() {
    const [date, setDate] = useState("2024-02-28");
    return <><label htmlFor="date">Date</label><ScheduleDateField id="date" className="em-input" value={date}
      label="Date" previous="Previous month" next="Next month" invalid="Invalid date" onChange={setDate} /></>;
  }
  await act(async () => root.render(<DateFixture />));
  const date = host.querySelector<HTMLInputElement>("#date")!;
  expect(date.type).toBe("text");
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  await act(async () => trigger.click());
  const panel = host.querySelector('[role="dialog"]')!;
  expect(panel.querySelector('[aria-pressed="true"]')?.textContent).toBe("28");
  expect(panel.querySelectorAll("[data-calendar-day]")).toHaveLength(29);
  expect(document.activeElement?.textContent).toBe("28");
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
  expect(document.activeElement?.textContent).toBe("29");
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  expect(date.value).toBe("2024-02-29");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("keeps editable IANA time zone names and supports keyboard selection", async () => {
  function ZoneFixture() {
    const [zone, setZone] = useState("America/New");
    return <TimeZoneField id="zone" className="em-input" value={zone}
      onChange={setZone} zones={["UTC", "America/New_York", "Asia/Shanghai"]} />;
  }
  await act(async () => root.render(<ZoneFixture />));
  const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(input.hasAttribute("list")).toBe(false);
  await act(async () => input.focus());
  expect(host.querySelector('[role="option"]')?.textContent).toBe("America/New_York");
  const key = async (value: string) => act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })));
  await key("ArrowDown");
  expect(input.getAttribute("aria-activedescendant")).toBe("zone-zone-0");
  await key("Enter");
  expect(input.value).toBe("America/New_York");
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});
