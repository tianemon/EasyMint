import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES } from "../../shared/mintbot";
import type { MintBotProfile, MintBotRoleSettings, MintBotRoleSnapshot } from "../../shared/mintbot";
import { mintbot, mintBotReplyPrompt } from "./mintbot";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";

type Stored = Partial<MintBotProfile> & { role?: Partial<MintBotRoleSettings> };
const styleSchema = z.enum(MINTBOT_STYLES);
const roleSchema = z.object({ personality: z.string(), rules: z.string() }).strict();
const roleChange = z.object({ role: roleSchema.nullable(), revision: z.string().regex(/^[0-9a-f]{64}$/u) }).strict();

function appearance(stored: Stored): MintBotProfile {
  const { model, chatThinking } = { ...mintbot.defaults, ...stored };
  const name = typeof stored.name === "string" ? stored.name.trim() : "";
  const style = styleSchema.safeParse(stored.style).data ?? DEFAULT_MINTBOT_STYLE;
  return { name: name || mintbot.defaults.name, style, model, chatThinking };
}

function resolvedRole(stored: Stored): MintBotRoleSettings {
  const { personality = "", rules = "" } = roleSchema.partial().parse(stored.role ?? {});
  return { personality, rules };
}

function snapshot(stored: Stored): MintBotRoleSnapshot {
  const { personality, rules } = resolvedRole(stored);
  return { personality, rules, revision: createHash("sha256").update(JSON.stringify([personality, rules])).digest("hex") };
}

export function mintBotProfileStore(base: string) {
  const file = path.join(base, "profile.json");
  const read = (): Stored => JSON.parse(readText(file) ?? "{}");
  const change = (edit: (current: Stored) => Stored) => {
    const release = lockConfigDirectory(base);
    try {
      const current = read(), next = edit(current);
      if (JSON.stringify(current) !== JSON.stringify(next)) atomicWrite(file, JSON.stringify(next));
      return next;
    } finally { release(); }
  };
  return {
    profile: () => appearance(read()),
    updateProfile: (patch: Partial<MintBotProfile>) => appearance(change(current => ({
      ...appearance(current), ...patch, role: current.role,
    }))),
    role: () => snapshot(read()),
    saveRole(input: unknown) {
      const { role, revision } = roleChange.parse(input);
      const stored = change(current => {
        if (snapshot(current).revision !== revision) throw new Error("提示词配置已更新，请重新加载后保存");
        const overrides: Partial<MintBotRoleSettings> = {};
        if (role?.personality.trim()) overrides.personality = role.personality;
        if (role?.rules.trim()) overrides.rules = role.rules;
        return { ...current, role: Object.keys(overrides).length ? overrides : undefined };
      });
      return snapshot(stored);
    },
    replyPrompt(turnInstructions?: string) {
      const current = read();
      return mintBotReplyPrompt(appearance(current).name, resolvedRole(current), turnInstructions);
    },
  };
}
