#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";

const SOUL = "mintbot/SOUL.md";
const PROFILE = "mintbot/profile.json";
const PREFS = "mintbot/preferences.json";
const RESET = "mintbot/personalization-reset.json";
const OWNER_LOCK = ".mibo-runtime-owner";
const HABITS = new Set(["brief", "own_mistakes", "listen", "playful", "quiet"]);
const AVATARS = new Set(["maid", "energy", "overtime", "builder", "teacher", "catgirl"]);
const LIMIT = 2_000; // current app/shared/mibo-character.ts descriptionLimit
const DISK_LIMIT = 4 * 1024 * 1024;
const object = value => !!value && typeof value === "object" && !Array.isArray(value);

class Stop extends Error {}
function exists(file, directory = false) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > DISK_LIMIT) {
    throw new Stop("unsafe-path");
  }
  return true;
}
function read(file) {
  return exists(file) ? fs.readFileSync(file, "utf8") : null;
}
function jsonFile(file) {
  const raw = read(file);
  if (raw === null) return null;
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Stop("invalid-json"); }
  if (!object(data)) throw new Stop("invalid-json");
  return data;
}
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
function tryLock(dir) {
  try { return lockfile.lockSync(dir, { realpath: true, stale: 30_000 }); }
  catch (error) {
    if (error?.code === "ELOCKED") throw new Stop("in-use");
    throw error;
  }
}

// v1.10.1 treated the entire SOUL as custom persona if not explicitly separated.
function previousRole(soul, profile) {
  if (soul !== null) {
    const head = /^# 人格\r?\n\r?\n/u.exec(soul)?.[0];
    const divider = /\r?\n\r?\n<!-- mibo:custom-rules -->\r?\n# 自定义规则\r?\n\r?\n/u.exec(soul);
    if (!head || !divider || divider.index < head.length) return { personality: soul, rules: "" };
    return { personality: soul.slice(head.length, divider.index), rules: soul.slice(divider.index + divider[0].length) };
  }
  const role = profile?.role ?? {};
  if (!object(role) || Object.keys(role).some(key => !["personality", "rules"].includes(key) || typeof role[key] !== "string")) {
    throw new Stop("invalid-legacy-role");
  }
  return { personality: role.personality ?? "", rules: role.rules ?? "" };
}

function avatarFor(profile) {
  const preferred = profile?.personalitySource;
  if (preferred !== undefined && preferred !== null && !AVATARS.has(preferred)) {
    throw new Stop("invalid-profile-owner");
  }
  const style = profile?.style === "catgirl-nap" ? "catgirl" : profile?.style;
  return preferred ?? (AVATARS.has(style) ? style : "maid");
}

function availablePreferences(file) {
  const prefs = jsonFile(file) ?? { privateName: "", habits: [] };
  // The runtime uses a strict schema. Keep unfamiliar files byte-for-byte, not
  // by adding a migrated rule to a destination the host still cannot load.
  if (Object.keys(prefs).some(key => !["privateName", "habits", "rules"].includes(key))) {
    throw new Stop("unsupported-fields");
  }
  if (typeof prefs.privateName !== "string" || prefs.privateName.trim().length > 28 ||
    /[\p{Cc}\p{Cf}]/u.test(prefs.privateName.trim()) ||
    !Array.isArray(prefs.habits) || new Set(prefs.habits).size !== prefs.habits.length ||
    prefs.habits.some(value => !HABITS.has(value)) ||
    (Object.hasOwn(prefs, "rules") && typeof prefs.rules !== "string")) {
    throw new Stop("invalid-preferences");
  }
  return prefs;
}

function run(root, apply) {
  let warnings = false;
  const emit = (at, action, status) => console.log(JSON.stringify({ path: at, action, status }));
  const block = (at, action, error) => {
    warnings = true;
    emit(at, action, error instanceof Stop ? error.message : "io-error");
  };
  const at = relative => path.join(root, relative);
  function inspect() {
    // A successful reset is also a deliberate choice not to import the old text.
    if (exists(at(RESET))) {
      emit(RESET, "inspect", "reset-preserved");
      return;
    }
    const profile = jsonFile(at(PROFILE));
    const soul = read(at(SOUL));
    const source = soul !== null ? SOUL : profile?.role != null ? PROFILE : null;
    if (!source) {
      emit(SOUL, "inspect", "no-legacy-settings");
      return;
    }
    emit(source, "retain-source", "present");
    const result = previousRole(soul, profile);

    // Decide each field independently; a blocked role need not block a rule.
    if (result.personality.trim()) {
      let target = "mintbot/characters";
      try {
        const avatar = avatarFor(profile);
        const folder = `mintbot/characters/${avatar}`;
        target = `${folder}/personality.json`;
        exists(at("mintbot/characters"), true);
        exists(at(folder), true);
        const current = jsonFile(at(target));
        if (current !== null || exists(at(`${folder}/GROWTH.md`))) {
          emit(target, "migrate-persona", current?.description === result.personality ? "already-present" : "conflict-preserved");
        } else if (result.personality.length > LIMIT) {
          block(target, "migrate-persona", new Stop("too-long"));
        } else {
          if (apply) write(at(target), { enabled: true, growing: false, mode: "simple", description: result.personality, traits: [], notes: {}, epoch: randomUUID() });
          emit(target, "migrate-persona", apply ? "applied" : "would-write");
        }
      } catch (error) { block(target, "migrate-persona", error); }
    }
    if (result.rules.trim()) {
      try {
        const prefs = availablePreferences(at(PREFS));
        if (Object.hasOwn(prefs, "rules")) {
          emit(PREFS, "migrate-rules", prefs.rules === result.rules ? "already-present" : "conflict-preserved");
        } else {
          if (apply) write(at(PREFS), { ...prefs, rules: result.rules });
          emit(PREFS, "migrate-rules", apply ? "applied" : "would-write");
        }
      } catch (error) { block(PREFS, "migrate-rules", error); }
    }
  }
  let releaseOwner, releaseBot;
  try {
    if (!exists(root, true)) throw new Stop("missing-root");
    if (exists(at("mintbot"), true)) {
      if (apply) {
        const owner = at(OWNER_LOCK);
        if (!exists(owner, true)) fs.mkdirSync(owner, { recursive: true, mode: 0o700 });
        releaseOwner = tryLock(owner);
        releaseBot = tryLock(at("mintbot"));
      }
      inspect();
    } else emit("mintbot", "inspect", "missing");
  } catch (error) {
    block(".", "inspect", error);
  } finally {
    try { releaseBot?.(); } catch (error) { block("mintbot", "unlock", error); }
    try { releaseOwner?.(); } catch (error) { block(OWNER_LOCK, "unlock", error); }
  }
  return warnings ? 1 : 0;
}

const usage = "Usage: node scripts/migrate-mibo-settings.mjs --root <EasyMint-or-MiBo-data-directory> [--apply]";
function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  let root, apply = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root" && !root && args[i + 1] && !args[i + 1].startsWith("--")) root = args[++i];
    else if (args[i] === "--apply" && !apply) apply = true;
    else return 2;
  }
  return root ? run(path.resolve(root), apply) : 2;
}
process.exitCode = main(process.argv.slice(2));
if (process.exitCode === 2) console.error(usage);
