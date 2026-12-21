import { afterEach, expect, it, vi } from "vitest";
import { waitForMiBoHealth } from "./mibo-health";

afterEach(() => vi.useRealTimers());

it("lets the Linux service come online after the previous ten probes would have failed", async () => {
  vi.useFakeTimers();
  const probe = vi.fn(async () => {
    if (probe.mock.calls.length <= 12) throw new Error("ECONNREFUSED");
  });
  const ready = waitForMiBoHealth(probe, true);
  await vi.advanceTimersByTimeAsync(6000);
  await ready;
  expect(probe).toHaveBeenCalledTimes(13);
});

it("reports the real failure at the service startup deadline and retains ordinary health behavior", async () => {
  vi.useFakeTimers();
  const failure = new Error("ECONNREFUSED");
  const probe = vi.fn(async () => { throw failure; });
  const ordinary = waitForMiBoHealth(probe, false).catch(error => error);
  await vi.advanceTimersByTimeAsync(4500);
  expect(await ordinary).toBe(failure);
  expect(probe).toHaveBeenCalledTimes(10);
  probe.mockClear();
  const service = waitForMiBoHealth(probe, true).catch(error => error);
  await vi.advanceTimersByTimeAsync(85000);
  expect(await service).toBe(failure);
  expect(probe).toHaveBeenCalledTimes(171);
});
