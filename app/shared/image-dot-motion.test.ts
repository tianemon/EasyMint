import { expect, it, vi } from "vitest";
import { sampleDots, motionFor, motions } from "./image-dot-motion";

it("selects once per generation and keeps that choice across remounts", () => {
  const random = vi.spyOn(Math, "random");
  try {
    motions.forEach((m, i) => {
      random.mockReturnValueOnce((i + 0.5) / motions.length);
      expect(motionFor("test-" + i)).toBe(m);
      expect(motionFor("test-" + i)).toBe(m);
    });
    expect(random).toHaveBeenCalledTimes(4);
  } finally {
    random.mockRestore();
  }
});
it("keeps every dot inside the frame throughout both diagonals and gives each expansion its own shape", () => {
  const samples = new Set<string>();
  for (const motion of motions) {
    let pattern = "";
    for (let t = 0; t < 8.72; t += 0.08) {
      let count = 0;
      sampleDots(motion, t, (x, y, r, color) => {
        if (x < r || x + r > 320 || y < r || y + r > 180 || !Number.isFinite(x + y + r)) throw Error("clipped dot");
        if (t > 2.7 && t < 2.8) pattern += color;
        count++;
      });
      expect(count).toBe(23 * 13);
    }
    samples.add(pattern);
  }
  expect(samples.size).toBe(4);
});
