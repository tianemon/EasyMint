import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { CHAT_REPLY_RULES, INLINE_PAGE_RULES } from "./agent-core";
import { getAgentDeliveryRules } from "./agent-context-rules";
import { WindowsSandboxChild } from "./sandbox/windows-command";

const load = createRequire(path.resolve("package.json"));
const { presentationRules } = load("./scripts/test-support/chat/reply.cjs");
const { verifyCancellation } = load("./scripts/ci-windows-mxc.cjs");

it("counts the real multi-line inline-page instruction once, including its internal newline", () => {
  const rules = presentationRules({ CHAT_REPLY_RULES, INLINE_PAGE_RULES });
  const actual = rules.measure(getAgentDeliveryRules("conversation", true));
  expect(actual.ruleCopies).toEqual([...CHAT_REPLY_RULES.split("\n").map(() => 1), 1]);
  expect(actual.systemChars).toBe(Array.from(CHAT_REPLY_RULES.replaceAll("\n", "") + INLINE_PAGE_RULES).length);
  expect(actual.systemChars).toBe(rules.expectedChars);
});

it("keeps exact line boundaries and counts Unicode code points with Windows line endings", () => {
  const rules = presentationRules({ CHAT_REPLY_RULES: "A", INLINE_PAGE_RULES: "B\r\n🌿" });
  expect(rules.measure("A\r\nB\r\n🌿")).toEqual({ ruleCopies: [1, 1], systemChars: 4 });
  expect(rules.measure("AA\nB\n🌿")).toEqual({ ruleCopies: [0, 1], systemChars: 3 });
  expect(rules.measure("A\nB\n🌿\nB\n🌿")).toEqual({ ruleCopies: [1, 2], systemChars: 7 });
});

it("detects a missing, interrupted or repeated inline block even when the lines still occur", () => {
  const rules = presentationRules({ CHAT_REPLY_RULES, INLINE_PAGE_RULES });
  const full = getAgentDeliveryRules("conversation", true);
  const broken = full.replace(INLINE_PAGE_RULES, INLINE_PAGE_RULES.replace("\n", "\nunrelated\n"));
  for (const text of [getAgentDeliveryRules("conversation", false), broken]) {
    expect(rules.measure(text).ruleCopies.at(-1)).toBe(0);
    expect(rules.measure(text).systemChars).toBeLessThan(rules.expectedChars);
  }
  const repeated = rules.measure(full + "\n" + INLINE_PAGE_RULES);
  expect(repeated.ruleCopies.at(-1)).toBe(2);
  expect(repeated.systemChars).toBeGreaterThan(rules.expectedChars);
});

// Exercise the actual wait(signal) implementation with a controlled workload.
// No native worker, executable, or OS process is started.
async function cancelFixture(outcome: "stopped" | "ignored" | "orphan" | "early" | "unresponsive") {
  const cwd = mkdtempSync(path.join(tmpdir(), "em-mxc-cancel-"));
  let alive = outcome !== "early";
  let exited = false;
  const run = async () => {
    if (alive) writeFileSync(path.join(cwd, "cancel-ready.txt"), "ready");
    return new WindowsSandboxChild({
      pid: 123, stdin: null, stdout: null, stderr: null,
      wait: async () => {
        if (outcome === "unresponsive") return new Promise<never>(() => {});
        exited = true;
        if (outcome === "ignored") alive = false;
        return { exitCode: outcome === "ignored" ? 0 : -1, timedOut: false };
      },
      kill: () => { if (outcome === "stopped") alive = false; },
      dispose: () => {},
    }, () => {});
  };
  try {
    await verifyCancellation(run, cwd, () => {
      if (exited && outcome === "orphan") vi.advanceTimersByTime(30_000);
      return alive;
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it("accepts an interrupted workload only once the command has exited", async () => {
  await expect(cancelFixture("stopped")).resolves.toBeUndefined();
});

it("rejects a workload that ignored cancellation and exited normally despite AbortError", async () => {
  await expect(cancelFixture("ignored")).rejects.toThrow(/completed normally/);
});

it("rejects a process that never reached the cancellation point", async () => {
  await expect(cancelFixture("early")).rejects.toThrow(/exited before/);
});

it("fails promptly if cancellation never returns an exit status", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const check = expect(cancelFixture("unresponsive")).rejects.toThrow(/cancellation timed out/);
    await vi.advanceTimersByTimeAsync(6_000);
    await check;
  } finally {
    vi.useRealTimers();
  }
});

it("rejects a stopped launcher with a surviving command PID", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    await expect(cancelFixture("orphan")).rejects.toThrow(/still running/);
  } finally {
    vi.useRealTimers();
  }
});
