import { expect, it, vi } from "vitest";
import { drawGlow } from "./glow-draw";

vi.mock("./glow-draw", () => ({ drawGlow: vi.fn() }));

it("keeps each composer drawing across overlap, hiding, resume and delayed detach", async () => {
  const worker = { onmessage: (_event: {data: unknown}) => {} };
  vi.stubGlobal("self", worker);
  vi.useFakeTimers();
  try {
    await import("./glow.worker");
    const send = (type: string, id: number, props = {}) => worker.onmessage({data: {type, id, ...props}});
    const size = {cssW: 480, cssH: 96, radius: 8, dpr: 2};
    const params = {...size, preset: "orbit", colors: ["#16a34a"]};
    const attach = (id: number) => {
      const ctx = {canvas: {width: 0, height: 0}, setTransform: vi.fn()};
      send("attach", id, {...params, canvas: {getContext: () => ctx}});
      return ctx;
    };
    const frames = () => {
      vi.mocked(drawGlow).mockClear();
      vi.advanceTimersByTime(80);
      return new Set(vi.mocked(drawGlow).mock.calls.map(args => args[0]));
    };
    const a = attach(1), b = attach(2);
    expect(frames()).toEqual(new Set([a,b]));
    send("pause", 2);
    expect(frames()).toEqual(new Set([a]));
    send("resume", 2, params);
    send("resize", 1, {...size, cssW: 0});
    expect(frames()).toEqual(new Set([b]));
    send("detach", 2);
    expect(vi.getTimerCount()).toBe(0);
    send("resize", 1, size);
    send("pause", 2);
    expect(frames()).toEqual(new Set([a]));
    send("detach", 1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
