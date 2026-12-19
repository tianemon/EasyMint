import { afterEach, expect, it, vi } from "vitest";
import { createUsageRefresh } from "./usage-refresh";
import type { AccountUsageResult } from "../../shared/provider-usage";

afterEach(() => { vi.useRealTimers(); });

it("shares a five-minute deadline, pauses while hidden and resets the deadline on a manual request", async () => {
  vi.useFakeTimers();
  const query = vi.fn(async () => ({ok:false as const,reason:"unavailable" as const}));
  const clock = createUsageRefresh(query,vi.fn());
  clock.update("a",true); clock.update("a",true);
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledExactlyOnceWith("a",true);
  await vi.advanceTimersByTimeAsync(60_000);
  await clock.refresh("a");
  expect(query).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(299_999);
  expect(query).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(query).toHaveBeenCalledTimes(3);
  clock.update("a",false);
  await vi.advanceTimersByTimeAsync(900_000);
  expect(query).toHaveBeenCalledTimes(3);
  clock.update("a",true);
  await vi.advanceTimersByTimeAsync(0);
  expect(query).toHaveBeenCalledTimes(4);
  clock.update(undefined,false);
  expect(vi.getTimerCount()).toBe(0);
});

it("refreshes a switched account immediately and never publishes a previous account's late reply", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  let finish!: (value:AccountUsageResult)=>void;
  const clock=createUsageRefresh(async id=>id==="a" ? new Promise(resolve=>{finish=resolve;}) : {ok:true,providerId:id,rows:[],updatedAt:0},publish);
  clock.update("a",true);
  await vi.advanceTimersByTimeAsync(0);
  clock.update("b",true);
  await vi.advanceTimersByTimeAsync(0);
  finish({ok:true,providerId:"a",rows:[],updatedAt:0});
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledExactlyOnceWith("b",expect.objectContaining({providerId:"b"}));
});
