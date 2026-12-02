import path from "node:path";
import { stat } from "node:fs/promises";
import { parse as parseShell, type ParseEntry } from "shell-quote";
import type { Stats } from "node:fs";
import { assetFormat, type AssetVersion } from "../../shared/chat-assets";
import { resolveHome } from "../utils/paths";
import { resolveAssetFile } from "./chat-asset-files";
import { fileIdentity, type AssetProject, type AssetSource } from "./chat-asset-store";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";
import type { ToolDefinition } from "./pi-sdk";

type ToolSession = Parameters<ToolDefinition["execute"]>[4]["sessionManager"];

export function toolAssetSource(manager: ToolSession, callId: string): AssetSource {
  const entry = manager
    .getBranch()
    .slice()
    .reverse()
    .find(
      (e) =>
        e.type === "message" &&
        e.message.role === "assistant" &&
        Array.isArray(e.message.content) &&
        e.message.content.some((block) => block.type === "toolCall" && block.id === callId),
    );
  if (!entry || !manager.getSessionFile()) throw new Error("No saved message for this delivery");
  return { sessionId: manager.getSessionId(), entryId: entry.id, callId };
}
const bySession = new Map<string, ReplyFileWrites>();
interface ToolWrite {
  file?: string;
  ambiguous: boolean;
}
const activeWrites = new Map<string, Set<ToolWrite>>();
const fileTools = new Set(["write", "edit"]);
const shellTools = new Set(["bash", "powershell"]);

/** Only literal, unconditional output destinations qualify for automatic delivery.
 * Permission analysis may inspect possible branches; a possible write is not a receipt. */
function shellOutput(name: string, command: unknown): string | undefined {
  if (typeof command !== "string" || /[\r\n$`{}~]/.test(command)) return;
  const powershell = name === "powershell";
  if (powershell && /''|""|--%/.test(command)) return;
  let tokens: ParseEntry[];
  try {
    tokens = parseShell(command, {}, powershell ? { escape: "`" } : {});
  } catch {
    return;
  }
  const destination = tokens.at(-1);
  if (typeof destination !== "string" || !destination || /[*?\[\]]/.test(destination)) return;
  const prefix = tokens.slice(0, -2);
  const redirect = tokens.at(-2);
  if (
    prefix.length &&
    prefix.every((token) => typeof token === "string") &&
    typeof redirect === "object" &&
    "op" in redirect &&
    [">", ">>"].includes(redirect.op)
  )
    return destination;
  if (!tokens.every((token): token is string => typeof token === "string")) return;
  if (powershell) {
    const [cmd, inputFlag, , outputFlag] = tokens.map((token) => token.toLowerCase());
    if (
      tokens.length === 5 &&
      (cmd === "copy-item" || cmd === "move-item") &&
      inputFlag === "-literalpath" &&
      outputFlag === "-destination"
    )
      return destination;
    if (
      tokens.length === 5 &&
      (cmd === "set-content" || cmd === "add-content") &&
      inputFlag === "-literalpath" &&
      outputFlag === "-value"
    )
      return tokens[2];
  } else if (
    tokens.length === 3 &&
    /^(?:\/bin\/)?(?:cp|mv)$/.test(tokens[0]!) &&
    !tokens[1]!.startsWith("-") &&
    !destination.startsWith("-")
  ) {
    return destination;
  }
}

export class ReplyFileWrites {
  private readonly files = new Map<string, string>();
  private readonly published = new Map<string, string>();

  constructor(readonly project: AssetProject) {}

  get produced(): boolean {
    return this.files.size > 0;
  }

  async start(name: string, input: Record<string, unknown>, cwd: string | undefined) {
    const shell = shellTools.has(name);
    if ((!shell && !fileTools.has(name)) || input?.background === true) return;
    const target = shell ? shellOutput(name, input?.command) : (input?.path ?? input?.file_path);
    let file: string | undefined;
    let requested: string | undefined;
    if (
      typeof target === "string" &&
      target.trim() === target &&
      assetFormat(target) &&
      (cwd || path.isAbsolute(target))
    ) {
      requested = path.resolve(cwd ?? this.project.path, resolveHome(target));
      const resolved = canonicalPolicyPath(requested, this.project.path);
      if (isWithin(canonicalPolicyPath(this.project.path, this.project.path), resolved)) file = resolved;
    }
    if (!file && !shell) return;

    const operation: ToolWrite = { file, ambiguous: false };
    const peers = activeWrites.get(this.project.id) ?? new Set<ToolWrite>();
    for (const peer of peers) {
      if (!file || !peer.file || file === peer.file) {
        operation.ambiguous = true;
        peer.ambiguous = true;
      }
    }
    peers.add(operation);
    activeWrites.set(this.project.id, peers);
    let before: string | undefined;
    if (shell && file) {
      try {
        before = fileIdentity(await stat(file));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") operation.ambiguous = true;
      }
    }
    return async (success: boolean) => {
      try {
        if (!success || !file || !requested || operation.ambiguous) return;
        const resolved = await resolveAssetFile(this.project.path, requested);
        if (!resolved.inside || resolved.file !== file) return;
        const identity = fileIdentity(await stat(file));
        if (!operation.ambiguous && identity !== before) this.files.set(file, identity);
      } catch {
        /* A vanished or replaced output is still a normal file link. */
      } finally {
        peers.delete(operation);
        if (!peers.size) activeWrites.delete(this.project.id);
      }
    };
  }

  proves(file: string, info: Stats): boolean {
    return this.files.get(file) === fileIdentity(info);
  }

  markPublished(stamp: AssetVersion): void {
    if (stamp.sourceIdentity && !stamp.inlineOnly)
      this.published.set(stamp.sourcePath, stamp.sourceIdentity);
  }

  alreadyPublished(relative: string, info: Stats): boolean {
    return this.published.get(relative) === fileIdentity(info);
  }
}

export function beginReplyFileWrites(manager: ToolSession, project: AssetProject) {
  const writes = new ReplyFileWrites(project);
  const sessionId = manager.getSessionId();
  bySession.set(sessionId, writes);
  return {
    writes,
    release() {
      if (bySession.get(sessionId) === writes) bySession.delete(sessionId);
    },
  };
}

export function observeReplyFileTool(
  manager: ToolSession | undefined,
  name: string,
  input: Record<string, unknown>,
  cwd: string | undefined,
) {
  const sessionId = manager?.getSessionId?.();
  return sessionId ? bySession.get(sessionId)?.start(name, input, cwd) : undefined;
}

export function rememberReplyPublication(manager: ToolSession, stamp: AssetVersion): void {
  bySession.get(manager.getSessionId())?.markPublished(stamp);
}
