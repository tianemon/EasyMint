import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { MintBotCachedHistory } from "../../shared/mintbot";
import { MiBoHistoryCache } from "./mibo-history-cache";

const profile = { name: "MiBo", style: "maid" } as const;
const page = (generation: string, hasOlder: boolean, ...refs: string[]): MintBotCachedHistory => ({
  generation, hasOlder, profile,
  messages: refs.map(ref => ({ ref: `${generation}:${ref}`, text: ref, role: "user", timestamp: 100 })),
});

it("retains a contiguous prefix, replaces a missed gap and survives reopening", () => {
  const home = mkdtempSync(path.join(tmpdir(), "em-mibo-replica-"));
  const cache = new MiBoHistoryCache(home);
  const texts = (limit = 80) => cache.read("server-a", limit)?.messages.map(message => message.text);
  try {
    cache.accept("server-a", page("g", true, "a", "d"));
    expect(cache.prepend("server-a", "g:a", page("g", false, "z", "c"))).toBe(true);
    cache.accept("server-a", page("g", true, "d", "b"));
    expect(texts()).toEqual(["z", "c", "a", "d", "b"]);
    expect(cache.oldestPending("server-a")).toBeUndefined();
    expect(cache.read("server-a", 1)).toMatchObject({ hasOlder: true, messages: [{ text: "b" }] });
    expect(cache.read("server-b", 80)).toBeUndefined();

    cache.accept("server-a", page("g", true, "near", "latest"));
    expect(texts()).toEqual(["near", "latest"]);
    expect(cache.prepend("server-a", "g:d", page("g", false, "old response"))).toBe(false);
    expect(cache.prepend("server-a", "g:near", page("g", false, "z", "c", "a", "d", "b", "missed"))).toBe(true);
    cache.close();
    expect(texts()).toEqual(["z", "c", "a", "d", "b", "missed", "near", "latest"]);
  } finally {
    cache.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it("keeps a delayed page or clear operation scoped to the original conversation", () => {
  const home = mkdtempSync(path.join(tmpdir(), "em-mibo-replica-"));
  const cache = new MiBoHistoryCache(home);
  try {
    cache.accept("server-a", page("old", true, "old-suffix"));
    cache.accept("server-b", page("old", false, "other-host"));
    cache.accept("server-a", page("new", false));
    expect(cache.prepend("server-a", "old:old-suffix", page("old", false, "late"))).toBe(false);
    cache.remove("server-a", "old");
    expect(cache.read("server-a", 80)).toMatchObject({ generation: "new", messages: [] });
    expect(cache.read("server-b", 80)?.messages.map(message => message.text)).toEqual(["other-host"]);
    cache.remove("server-a", "new");
    expect(cache.read("server-a", 80)).toBeUndefined();
  } finally {
    cache.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it("never replicates transient platform display data into the desktop offline transcript",()=>{
  const home=mkdtempSync(path.join(tmpdir(),"em-mibo-platform-display-")),cache=new MiBoHistoryCache(home);
  try {
    const view={...page("g",false,"ordinary"),platformMessages:[{ref:"g:platform/p/user",role:"user",platform:"qq",text:"only in live overlay",timestamp:99}]};
    cache.accept("host",view);cache.close();
    expect(cache.read("host",90)?.messages.map(row=>row.text)).toEqual(["ordinary"]);
    expect(cache.read("host",90)).not.toHaveProperty("platformMessages");
  } finally {cache.close();rmSync(home,{recursive:true,force:true});}
});
