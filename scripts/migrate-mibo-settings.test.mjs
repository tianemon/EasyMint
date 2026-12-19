import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";

const script = fileURLToPath(new URL("./migrate-mibo-settings.mjs", import.meta.url));
const src = "mintbot/SOUL.md";
const prefs = "mintbot/preferences.json";
const profile = "mintbot/profile.json";
const avatar = id => `mintbot/characters/${id}/personality.json`;
const split = (personality, rules, nl = "\n") => ["# 人格", "", personality, "", "<!-- mibo:custom-rules -->", "# 自定义规则", "", rules].join(nl);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-settings-migration-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = p => path.join(root, p);
  const put = (p, value) => {
    fs.mkdirSync(path.dirname(at(p)), { recursive: true });
    fs.writeFileSync(at(p), typeof value === "string" ? value : JSON.stringify(value));
  };
  const get = p => fs.readFileSync(at(p), "utf8");
  const json = p => JSON.parse(get(p));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8" });
    assert.equal(result.error, undefined);
    assert.equal(result.stderr, "");
    const rows = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    for (const row of rows) assert.deepEqual(Object.keys(row), ["path", "action", "status"]);
    return { code: result.status, rows, stdout: result.stdout };
  };
  return { at, put, get, json, run };
}

test("dry run writes nothing; apply preserves user text and the selected source; rerun makes no writes", t => {
  const f = fixture(t);
  const own = "PRIVATE-PERSONA\r\n# 我自己的标题";
  const rules = "PRIVATE-RULE\r\n# 保留末尾\r\n";
  f.put(src, split(own, rules, "\r\n"));
  f.put(profile, { name: "PRIVATE-NAME", style: "catgirl-nap", personalitySource: "teacher" });
  f.put(prefs, { privateName: "PRIVATE-NAME", habits: ["listen", "brief"] });
  const list = fs.readdirSync(f.at("."), { recursive: true }).sort();
  const original = f.get(src);
  const previousProfile = f.get(profile);
  const dry = f.run();
  assert.equal(dry.code, 0);
  assert.deepEqual(dry.rows.map(row => row.status), ["present", "would-write", "would-write"]);
  assert.deepEqual(fs.readdirSync(f.at("."), { recursive: true }).sort(), list);
  assert.doesNotMatch(dry.stdout, /PRIVATE/);
  const apply = f.run("--apply");
  assert.equal(apply.code, 0);
  assert.doesNotMatch(apply.stdout, /PRIVATE/);
  assert.deepEqual(f.json(prefs), { privateName: "PRIVATE-NAME", habits: ["listen", "brief"], rules });
  const migrated = f.json(avatar("teacher"));
  assert.equal(migrated.mode, "simple");
  assert.equal(migrated.enabled, true);
  assert.equal(migrated.growing, false);
  assert.equal(migrated.description, own);
  assert.match(migrated.epoch, /^[\da-f-]{36}$/u);
  assert.equal(fs.existsSync(f.at(avatar("catgirl"))), false);
  assert.equal(f.get(src), original);
  assert.equal(f.get(profile), previousProfile);
  assert.deepEqual(f.run("--apply").rows.map(row => row.status), ["present", "already-present", "already-present"]);
  assert.deepEqual(f.json(avatar("teacher")), migrated);
});

test("plain SOUL is authoritative; missing SOUL falls back to the old profile.role shape", t => {
  const f = fixture(t);
  f.put(src, "纯自定义文案。");
  f.put(profile, { style: "catgirl-nap", role: { personality: "ignored", rules: "ignored-rule" } });
  assert.equal(f.run("--apply").code, 0);
  assert.equal(f.json(avatar("catgirl")).description, "纯自定义文案。");
  assert.equal(fs.existsSync(f.at(prefs)), false);
  const early = fixture(t);
  early.put(profile, { style: "not-a-real-style", role: { personality: "旧人格", rules: "旧规则" } });
  assert.equal(early.run("--apply").code, 0);
  assert.equal(early.json(avatar("maid")).description, "旧人格");
  assert.deepEqual(early.json(prefs), { privateName: "", habits: [], rules: "旧规则" });
  assert.equal(early.json(profile).role.rules, "旧规则");
});

test("new persona and both new populated and explicitly cleared rules remain byte-for-byte", t => {
  for (const rules of ["new rule", ""]) {
    const f = fixture(t);
    f.put(src, split("旧人格", "旧规则"));
    f.put(avatar("maid"), { enabled: true, growing: true, mode: "detailed", traits: [], notes: {} });
    f.put(prefs, { rules, privateName: "", habits: [] });
    const before = [f.get(avatar("maid")), f.get(prefs)];
    assert.deepEqual(f.run("--apply").rows.map(row => row.status), ["present", "conflict-preserved", "conflict-preserved"]);
    assert.deepEqual([f.get(avatar("maid")), f.get(prefs)], before);
  }
});

test("skip unknown data and invalid inputs without printing their contents", t => {
  const f = fixture(t);
  f.put(src, split("人".repeat(2001), "规则"));
  f.put(prefs, { privateName: "", habits: [], futureField: "PRIVATE-FUTURE-FIELD" });
  const run = f.run("--apply");
  assert.equal(run.code, 1);
  assert.deepEqual(run.rows.map(row => row.status), ["present", "too-long", "unsupported-fields"]);
  assert.equal(f.json(prefs).futureField, "PRIVATE-FUTURE-FIELD");
  assert.equal(fs.existsSync(f.at(avatar("maid"))), false);
  assert.doesNotMatch(run.stdout, /PRIVATE/);
  f.put(prefs, '{"privateName":"DO-NOT-ECHO');
  assert.equal(f.run("--apply").rows.at(-1).status, "invalid-json");
  const invalid = fixture(t);
  invalid.put(profile, { role: { personality: "存在", rules: 2 } });
  const outcome = invalid.run("--apply");
  assert.equal(outcome.code, 1);
  assert.equal(outcome.rows.at(-1).status, "invalid-legacy-role");
  assert.equal(fs.existsSync(invalid.at(prefs)), false);
});

test("does not revive a reset and will not apply while the host owns the data root", t => {
  const f = fixture(t);
  f.put(src, split("旧人格", "旧规则"));
  f.put("mintbot/personalization-reset.json", "{}");
  assert.deepEqual(f.run("--apply").rows.map(row => row.status), ["reset-preserved"]);
  assert.equal(fs.existsSync(f.at(prefs)), false);
  const busy = fixture(t);
  busy.put(src, split("旧人格", "旧规则"));
  fs.mkdirSync(busy.at(".mibo-runtime-owner"));
  const unlock = lockfile.lockSync(busy.at(".mibo-runtime-owner"), { realpath: true, stale: 30_000 });
  try {
    const result = busy.run("--apply");
    assert.equal(result.code, 1);
    assert.deepEqual(result.rows.map(row => row.status), ["in-use"]);
    assert.equal(fs.existsSync(busy.at(prefs)), false);
  } finally { unlock(); }
});

test("refuses linked storage and retains unaffected fields", { skip: process.platform === "win32" }, t => {
  const f = fixture(t);
  f.put(src, split("旧人格", "旧规则"));
  f.put("outside.json", { privateName: "same", habits: [] });
  fs.symlinkSync(f.at("outside.json"), f.at(prefs));
  const before = f.get("outside.json");
  const result = f.run("--apply");
  assert.equal(result.code, 1);
  assert.deepEqual(result.rows.map(row => row.status), ["present", "applied", "unsafe-path"]);
  assert.equal(f.get("outside.json"), before);
  assert.equal(f.json(avatar("maid")).description, "旧人格");
});
