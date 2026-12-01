import { z } from "zod";
import { design, templates as packagedTemplates } from "../../../resources/prompts/defaults.json";
import { TEMPLATE_CALLERS, TEMPLATE_PROFILES } from "../../shared/agent-templates";
import { DESIGNER_TEMPLATE_DIR } from "../../shared/designer-templates";
import { DOMAIN_GUIDANCE_MODE_ID, UI_DESIGN_MODE_ID } from "../../shared/collaboration";

export const mainSchema = z.object({
  nickname: z.string().trim().min(1).max(40),
  userAddress: z.string().trim().max(40),
  avatar: z.string().max(1024 * 1024).refine(value => !value || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)),
  personality: z.string(), rules: z.string(),
});
export const modeFields = z.object({ name: z.string().trim().min(1).max(40), scenario: z.string().max(200),
  prompt: z.string().refine(value => !!value.trim()), defaultEnabled: z.boolean() });
const id = z.string().min(1);
export const bundledTemplateSchema = z.object({
  id, name: z.string().min(1), description: z.string(), prompt: z.string().refine(value => !!value.trim()),
  agentType: z.string().min(1), profile: z.enum(TEMPLATE_PROFILES), callers: z.array(z.enum(TEMPLATE_CALLERS)).min(1),
});
export const bundledRoleDefinitions = z.array(bundledTemplateSchema).parse(packagedTemplates);
export const bundledDesignerPrompt = [
  design.legacyPrefix, design.guidelines, design.legacySuffix, `## 设计资源说明\n模板目录：${DESIGNER_TEMPLATE_DIR}/`,
].join("\n\n");

export const modeOverride = modeFields.partial().extend({ id });
export const storeSchema = z.object({ version: z.literal(2), templatePolicyVersion: z.literal(1).optional(), rolesInJson:z.literal(true).optional(), defaultUpgrade:z.literal(1).optional(), main: mainSchema.partial(),
  templates: z.array(z.unknown()), modes: z.array(modeOverride),
  legacyPrompts: z.array(z.unknown()).optional(), legacyTemplates: z.array(z.unknown()).optional(),
  migration: z.object({ backup: z.string().regex(/^prompts-v2-[a-f0-9]{16}$/), templateHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), skippedTemplates: z.number().int().positive().optional() }).optional(),
}).strict();
export type PromptStore = z.infer<typeof storeSchema>;

export function matchesBundledTemplates(rows: z.infer<typeof bundledTemplateSchema>[]): boolean {
  if (rows.length !== packagedTemplates.length) return false;
  return packagedTemplates.every(expected => {
    const row = rows.find(item => item.id === expected.id);
    return row?.name === expected.name && row.description === expected.description && row.prompt === expected.prompt &&
      row.agentType === expected.agentType && row.profile === expected.profile &&
      JSON.stringify(row.callers) === JSON.stringify(expected.callers);
  });
}
const builtinModes = new Set([UI_DESIGN_MODE_ID, DOMAIN_GUIDANCE_MODE_ID]);

/** Shared by configuration loading and the memory worker's role-preservation check. */
export function assertPromptStoreEntries(config: PromptStore): void {
  // Retired user-template records are opaque data, preserved when conversation settings are saved.
  if (new Set(config.modes.map(item => item.id)).size !== config.modes.length) throw new Error("协作模式包含重复 ID");
  for (const mode of config.modes) if (!builtinModes.has(mode.id)) modeFields.parse(mode);
}

/** A pre-upgrade memory cleanup may discard old role text. Keep its original v2 validity check. */
export function assertArchivedRolesForCleanup(rows: unknown[]): void {
  const fields = z.object({ name: z.string().min(1), description: z.string(), prompt: z.string().refine(value => !!value.trim()), agentType: z.string().optional() });
  const entry = fields.partial().extend({ id });
  const seen = new Set<string>();
  for (const raw of rows) {
    const row = entry.parse(raw);
    if (seen.has(row.id) || ["mint", "mint-designer", "default-orchestrator"].includes(row.id)) throw new Error("旧执行模板记录无效");
    seen.add(row.id);
    const builtin = bundledRoleDefinitions.find(role => role.id === row.id);
    if (!builtin) fields.parse(raw);
    else if (row.agentType !== undefined && row.agentType !== builtin.agentType) throw new Error("旧内置模板的执行类型无效");
  }
}
