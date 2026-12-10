import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES } from "../../shared/mintbot";
import type { MintBotProfile, MintBotRoleSettings, MintBotRoleSnapshot } from "../../shared/mintbot";
import { mintbot, mintBotReplyPrompt } from "./mintbot";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";

type Stored = Partial<MintBotProfile> & { role?: Partial<MintBotRoleSettings> };
const styleSchema = z.enum(MINTBOT_STYLES);
export function parseMiBoAppearance(input:unknown):Pick<MintBotProfile,"style"> {
  return z.object({style:styleSchema}).strict().parse(input);
}
const roleSchema = z.object({ personality: z.string(), rules: z.string() }).strict();
const roleChange = z.object({ role: roleSchema.nullable(), revision: z.string().regex(/^[0-9a-f]{64}$/u) }).strict();
const soulHeading = "# 人格\n\n";
const rulesHeading = "\n\n<!-- mibo:custom-rules -->\n# 自定义规则\n\n";

function appearance(stored: Stored): MintBotProfile {
  const { model, chatThinking } = { ...mintbot.defaults, ...stored };
  const name = typeof stored.name === "string" ? stored.name.trim() : "";
  const style = styleSchema.safeParse(stored.style).data ?? DEFAULT_MINTBOT_STYLE;
  return { name: name || mintbot.defaults.name, style, model, chatThinking,
    ...(stored.automaticFollowUps === true && { automaticFollowUps: true }) };
}

function resolvedRole(stored: Stored): MintBotRoleSettings {
  const { personality = "", rules = "" } = roleSchema.partial().parse(stored.role ?? {});
  return { personality, rules };
}

function snapshot({ personality, rules }: MintBotRoleSettings): MintBotRoleSnapshot {
  return { personality, rules, revision: createHash("sha256").update(JSON.stringify([personality, rules])).digest("hex") };
}

function formatSoul({ personality, rules }: MintBotRoleSettings): string {
  return personality || rules ? soulHeading + personality + rulesHeading + rules : "";
}

function parseSoul(text: string): MintBotRoleSettings {
  const start = /^# 人格\r?\n\r?\n/u.exec(text)?.[0];
  const heading = /\r?\n\r?\n<!-- mibo:custom-rules -->\r?\n# 自定义规则\r?\n\r?\n/u.exec(text);
  if (!start || !heading || heading.index < start.length) return { personality: text, rules: "" };
  // Preserve the user's text verbatim, including headings within either section.
  return { personality: text.slice(start.length, heading.index), rules: text.slice(heading.index + heading[0].length) };
}

export function mintBotProfileStore(base: string) {
  const profileFile = path.join(base, "profile.json");
  const soulFile = path.join(base, "SOUL.md");
  const read = (): Stored => JSON.parse(readText(profileFile) ?? "{}");
  const roleFrom = (stored: Stored): MintBotRoleSettings => {
    const soul = readText(soulFile);
    return soul === null ? resolvedRole(stored) : parseSoul(soul);
  };
  const locked = <T>(write: () => T): T => {
    const release = lockConfigDirectory(base);
    try { return write(); }
    finally { release(); }
  };
  const changeProfile = (edit: (current: Omit<Stored, "role">) => Omit<Stored, "role">) => locked(() => {
    const current = read();
    const { role, ...settings } = current;
    // Write the new source before dropping the legacy fields. A retry preserves an existing SOUL.md.
    if (role !== undefined && readText(soulFile) === null) atomicWrite(soulFile, formatSoul(resolvedRole(current)));
    const next = edit(settings);
    if (JSON.stringify(current) !== JSON.stringify(next)) atomicWrite(profileFile, JSON.stringify(next));
    return next;
  });
  try {
    if (read().role !== undefined) changeProfile(settings => settings);
  } catch {
    // Keep reading the available source when an upgrade cannot save yet.
    console.warn("[mintbot] 目前无法迁移个性化设置。保留已有配置。");
  }
  return {
    profile: () => appearance(read()),
    updateProfile: (patch: Partial<MintBotProfile>) => appearance(changeProfile(current => ({
      ...appearance(current), ...patch,
    }))),
    role: () => snapshot(roleFrom(read())),
    identity() {
      const current=read();
      return {name:appearance(current).name,...roleFrom(current)};
    },
    saveRole(input: unknown) {
      const { role, revision } = roleChange.parse(input);
      return locked(() => {
        const stored = read();
        const current = snapshot(roleFrom(stored));
        if (current.revision !== revision) throw new Error("提示词配置已更新，请重新加载后保存");
        const next = snapshot({
          personality: role?.personality.trim() ? role.personality : "",
          rules: role?.rules.trim() ? role.rules : "",
        });
        const { role: legacy, ...settings } = stored;
        if (legacy !== undefined || current.revision !== next.revision) atomicWrite(soulFile, formatSoul(next));
        if (legacy !== undefined) atomicWrite(profileFile, JSON.stringify(settings));
        return next;
      });
    },
    replyPrompt(turnInstructions?: string) {
      const current = read();
      return mintBotReplyPrompt(appearance(current).name, roleFrom(current), turnInstructions);
    },
  };
}
