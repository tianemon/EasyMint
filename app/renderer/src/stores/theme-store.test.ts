import { afterEach, describe, expect, it, vi } from "vitest";

const celestial = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock("./theme-celestial", () => ({ mountThemeCelestial: celestial.mount }));

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}

async function fixture({ reduced = false, supported = true }: { reduced?: boolean; supported?: boolean } = {}) {
  vi.resetModules();
  const root = {
    dataset: { theme: "light", celestial: undefined as string | undefined },
    classList: { active: new Set<string>(), add(v: string) { this.active.add(v); }, remove(v: string) { this.active.delete(v); } },
    setAttribute: (_name: string, value: string) => { root.dataset.theme = value; },
  };
  celestial.mount.mockReset();
  celestial.mount.mockImplementation((_root, effective: string) => {
    if (root.dataset.celestial) throw new Error("old celestial planes leaked into the next capture");
    root.dataset.celestial = effective;
    return () => { root.dataset.celestial = undefined; };
  });
  const system = { matches: false, addEventListener: vi.fn() };
  const addEventListener = vi.fn();
  const write = vi.fn();
  const transitions: Array<{ apply: () => void; finish: () => void; reject: () => void; skip: ReturnType<typeof vi.fn> }> = [];
  const start = vi.fn((apply: () => void) => {
    const ready = deferred();
    const finished = deferred();
    const skip = vi.fn();
    transitions.push({ apply, finish: finished.resolve, skip, reject: () => {
      ready.reject(new Error("capture failed"));
      finished.reject(new Error("capture failed"));
    } });
    return { ready: ready.promise, finished: finished.promise, skipTransition: skip };
  });
  vi.stubGlobal("document", { documentElement: root, startViewTransition: start });
  vi.stubGlobal("window", {
    matchMedia: (key: string) => key.includes("reduced-motion") ? { matches: reduced } : system,
    CSS: { registerProperty: () => {}, supports: () => supported },
    addEventListener,
  });
  vi.stubGlobal("localStorage", { getItem: () => "light", setItem: write });
  const { useThemeStore: store, initTheme } = await import("./theme-store");
  return { root, system, addEventListener, write, transitions, start, store, initTheme };
}

afterEach(() => vi.unstubAllGlobals());

describe("desktop theme reveal", () => {
  it("commits the theme and React state together without showing the temporarily hidden sun or moon", async () => {
    const { root, store, transitions, write } = await fixture();
    store.getState().setMode("dark");
    expect(write).toHaveBeenLastCalledWith("easymint_theme", "dark");
    expect(store.getState()).toMatchObject({ mode: "dark", effective: "light" });
    expect(root.classList.active.has("theme-vt-freeze")).toBe(true);
    expect(root.dataset.theme).toBe("light");
    expect(root.dataset.celestial).toBeUndefined();
    transitions[0]!.apply();
    expect(store.getState().effective).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(celestial.mount).not.toHaveBeenCalled();
    transitions[0]!.finish();
    await Promise.resolve();
    expect(root.classList.active.size).toBe(0);
    expect(root.dataset.celestial).toBeUndefined();
  });

  it("rapid reversal supersedes old updates and stale completion cannot unfreeze a new capture", async () => {
    const { root, store, transitions } = await fixture();
    store.getState().setMode("dark");
    transitions[0]!.apply();
    store.getState().setMode("light");
    expect(root.dataset.celestial).toBeUndefined();
    expect(transitions[0]!.skip).toHaveBeenCalledTimes(1);
    transitions[1]!.apply();
    transitions[0]!.finish(); // stale finish must not unfreeze the new transition
    await Promise.resolve();
    expect(root.classList.active.has("theme-vt-freeze")).toBe(true);
    expect(celestial.mount).not.toHaveBeenCalled();
    transitions[1]!.finish();
    await Promise.resolve();
    expect(root.classList.active.size).toBe(0);

    store.getState().setMode("dark");
    store.getState().setMode("auto"); // system light, still the current visible theme
    expect(transitions).toHaveLength(3);
    expect(transitions[2]!.skip).toHaveBeenCalledTimes(1);
    transitions[2]!.apply(); // late old callback after the reversal
    transitions[2]!.reject();
    await Promise.resolve();
    expect(root.classList.active.size).toBe(0);
    expect(root.dataset.theme).toBe("light");
    expect(store.getState()).toMatchObject({ mode: "auto", effective: "light" });
  });

  it.each([{ reduced: true }, { supported: false }])("falls back immediately, without attaching animation (%j)", async (options) => {
    const { root, store, start } = await fixture(options);
    store.getState().setMode("dark");
    expect(start).not.toHaveBeenCalled();
    expect(celestial.mount).not.toHaveBeenCalled();
    expect(root.classList.active.size).toBe(0);
    expect(root.dataset.theme).toBe("dark");
    expect(store.getState().effective).toBe("dark");
  });

  it("uses the final theme if snapshot capture fails, and still follows system and other windows", async () => {
    const { root, start, store, system, addEventListener, initTheme, transitions } = await fixture();
    initTheme();

    store.getState().setMode("dark");
    transitions[0]!.reject();
    await Promise.resolve();
    expect(root.dataset.theme).toBe("dark");
    expect(root.classList.active.size).toBe(0);

    system.matches = true;
    const notifyStorage = addEventListener.mock.calls.find(call => call[0] === "storage")![1];
    notifyStorage({ key: "easymint_theme", newValue: "auto" });
    expect(store.getState().mode).toBe("auto");
    expect(start).toHaveBeenCalledTimes(1); // a preference change without an actual theme change
    system.matches = false;
    const notifySystem = system.addEventListener.mock.calls[0]![1];
    notifySystem();
    transitions[1]!.apply();
    expect(root.dataset.theme).toBe("light");
    expect(store.getState().effective).toBe("light");
    transitions[1]!.finish();
    await Promise.resolve();
    expect(root.classList.active.size).toBe(0);
  });
});
