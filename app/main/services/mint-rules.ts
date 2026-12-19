import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { emAgentDir, emHome } from "../utils/paths";
import { atomicWrite } from "./native-config-storage";
import { candidatePath, markProjectRuleChanged } from "./project-rule-files";
import type { MintRuleDocument, MintRuleReference } from "../../shared/mint-rules";

// Only the settings editor has a size limit. Do not truncate existing user files.
const MAX_BYTES = 1024 * 1024;
function checkDirectory(dir: string) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Unsafe rules directory");
  return !!stat;
}

function readText(file: string): string | null {
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > MAX_BYTES) throw new Error("Unsupported rules file");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino || !opened.isFile() || opened.size > MAX_BYTES) {
      throw new Error("Rules file changed");
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(fd));
  } finally { fs.closeSync(fd); }
}

export function readMintRules(): MintRuleDocument {
  const dir = emAgentDir();
  const exists = checkDirectory(emHome()) && checkDirectory(dir);
  const file = exists ? candidatePath(dir, "AGENTS.md") : path.join(dir, "AGENTS.md");
  const override = exists ? candidatePath(dir, "AGENTS.override.md") : undefined;
  const content = exists ? readText(file) : null;
  return {
    path: file, content: content ?? "",
    revision: content === null ? null : createHash("sha256").update(file).update("\0").update(content).digest("hex"),
    overridePath: override && fs.lstatSync(override, { throwIfNoEntry: false }) ? override : undefined,
  };
}

export function previewMintReference(source: MintRuleReference) {
  if (source !== "codex" && source !== "claude") throw new Error("Unknown reference");
  if (readMintRules().content.trim()) throw new Error("Mint rules already exist");
  const dir = path.join(os.homedir(), source === "codex" ? ".codex" : ".claude");
  if (!checkDirectory(dir)) return null;
  const file = path.join(dir, source === "codex" ? "AGENTS.md" : "CLAUDE.md");
  const content = readText(file);
  return content?.trim() ? { path: file, content } : null;
}

export function saveMintRules(content: string, revision: string | null): MintRuleDocument {
  if (typeof content !== "string" || Buffer.byteLength(content) > MAX_BYTES) throw new Error("Invalid rules text");
  const current = readMintRules();
  if (current.revision !== revision) throw new Error("Rules file changed");
  if (content === current.content) return current;
  if (revision === null) {
    fs.mkdirSync(emAgentDir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(current.path, content, { flag: "wx", mode: 0o600 });
  } else {
    atomicWrite(current.path, content);
  }
  markProjectRuleChanged(current.path);
  return readMintRules();
}
