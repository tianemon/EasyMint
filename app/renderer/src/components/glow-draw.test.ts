import { expect, it, vi } from "vitest";
import { drawGlow, type GlowCtx } from "./glow-draw";

it("strokes the slide underlay once with seamless gradients at either end of its cycle", () => {
  const size = { cssW: 640, cssH: 88, radius: 12, dpr: 2 };
  for (const now of [0, 1_000, 5_999, 6_000]) {
    const base = { addColorStop: vi.fn<(position: number, color: string) => void>() };
    const core = { addColorStop: vi.fn() };
    const ctx = {
      createLinearGradient: vi.fn().mockReturnValue(core).mockReturnValueOnce(base),
      clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(),
      closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(),
      stroke: vi.fn(), fill: vi.fn(),
    };
    drawGlow(ctx as unknown as GlowCtx, "slide", now, size, ["#818cf8", "#a78bfa", "#f472b6"]);
    expect(ctx.stroke).toHaveBeenCalledOnce();
    expect(ctx.arc).toHaveBeenCalledTimes(2);
    expect(ctx.fill).toHaveBeenCalled();
    const stops = base.addColorStop.mock.calls;
    expect(stops[0]![0]).toBeCloseTo(0);
    expect(stops.at(-1)![0]).toBeCloseTo(1);
    expect(stops[0]![1]).toMatch(/,0\)$/);
    expect(stops.at(-1)![1]).toMatch(/,0\)$/);
    expect(stops.every(([offset], index) => index === 0 || offset >= stops[index - 1]![0])).toBe(true);
    expect(Math.max(...stops.map(([, color]) => Number(color.slice(color.lastIndexOf(",") + 1, -1))))).toBeCloseTo(0.28);
    expect(ctx.restore).toHaveBeenCalledOnce();
  }
});
