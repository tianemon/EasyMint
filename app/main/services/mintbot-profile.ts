import {petAvatar,petAvatars,type PetAvatar} from "../../shared/mibo-pet";
import {interactionStore} from "./mibo-persona";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES, MINTBOT_MIN_COMPACTION_TOKENS, MINTBOT_MAX_COMPACTION_TOKENS, DEFAULT_MINTBOT_COMPACTION_TOKENS } from "../../shared/mintbot";
import type { MintBotProfile } from "../../shared/mintbot";
import { mintbot, mintBotProfileSections } from "./mintbot";
import { atomicWrite, lockConfigDirectory, readText } from "./native-config-storage";

type Stored = Partial<MintBotProfile> & {personalitySource?:PetAvatar};
export const compactionThresholdSchema = z.number().int().min(MINTBOT_MIN_COMPACTION_TOKENS).max(MINTBOT_MAX_COMPACTION_TOKENS);
const styleSchema = z.enum(MINTBOT_STYLES);
export function parseMiBoAppearance(input:unknown):Pick<MintBotProfile,"style"> {
  return z.object({style:styleSchema}).strict().parse(input);
}
function appearance(stored: Stored): MintBotProfile {
  const { model, chatThinking } = { ...mintbot.defaults, ...stored };
  const name = typeof stored.name === "string" ? stored.name.trim() : "";
  const style = styleSchema.safeParse(stored.style).data ?? DEFAULT_MINTBOT_STYLE;
  return { name: name || mintbot.defaults.name, style, model, chatThinking,
    contextCompactionThresholdTokens: compactionThresholdSchema.safeParse(stored.contextCompactionThresholdTokens).data ?? DEFAULT_MINTBOT_COMPACTION_TOKENS,
    ...(stored.automaticFollowUps === true && { automaticFollowUps: true }) };
}

export function mintBotProfileStore(base: string) {
  const profileFile = path.join(base, "profile.json");
  const read = (): Stored => JSON.parse(readText(profileFile) ?? "{}");
  // Pin the existing profile owner on the first style change. No files are
  // copied, re-keyed or erased; the public appearance DTO stays unchanged.
  const owner=(stored:Stored)=>z.enum(petAvatars).parse(stored.personalitySource??petAvatar(appearance(stored).style));
  const interaction=interactionStore(base,()=>petAvatar(appearance(read()).style),()=>owner(read()));
  const locked = <T>(write: () => T): T => {
    const release = lockConfigDirectory(base);
    try { return write(); }
    finally { release(); }
  };
  function identity(effective=interaction.effective()) {
    return {name:appearance(read()).name,rules:interaction.activeRules(),character:effective.character,
      ...(effective.preset?{persona:effective.preset}:{}),personality:effective.summary};
  }
  return {
    interaction,
    profile: () => appearance(read()),
    updateProfile: (patch: Partial<MintBotProfile>) => locked(()=>{
      const previous=read();
      const next=appearance({...appearance(previous),...patch});
      const personalitySource=(previous.personalitySource||patch.style!==undefined)?owner(previous):undefined;
      atomicWrite(profileFile,JSON.stringify({...next,personalitySource}));
      return next;
    }),
    role: interaction.rules,
    saveRole: interaction.saveRules,
    identity,
    sections(effective=interaction.effective()) {
      return mintBotProfileSections(identity(effective),effective.parts);
    },
  };
}
