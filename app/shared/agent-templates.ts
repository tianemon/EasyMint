export const TEMPLATE_CALLERS = ["em", "mintbot"] as const;
export type TemplateCaller = typeof TEMPLATE_CALLERS[number];
export const TEMPLATE_PROFILES = ["web-research", "project-read", "project-work"] as const;
export type TemplateProfile = typeof TEMPLATE_PROFILES[number];
export const RESEARCH_TEMPLATE_ID = "builtin:web-research";

/** A role supplied by the application. Execution and user settings never edit it. */
export interface AgentTemplate {
  id: string;
  name: string;
  description: string;
  prompt: string;
  agentType: string;
  profile: TemplateProfile;
  callers: readonly TemplateCaller[];
  revision: string;
}

export type TemplateCard = Pick<AgentTemplate, "id" | "revision" | "name" | "description" | "profile">;
export interface PreparedRole {
  template: { id: string; revision: string } | null;
  prompt: string;
  profile: TemplateProfile;
  profileRevision: string;
  readOnly: boolean;
  disableWeb: boolean;
  designer: boolean;
}

export type TemplateRoute = "any" | "project" | "materials";
export type TemplateChoice = { kind: "general" } | { kind: "template"; id: string; expectedRevision?: string };
export interface TemplateLimits { readOnly?: boolean; disableWeb?: boolean }
export type TemplateResolution =
  | { ok: true; value: PreparedRole }
  | { ok: false; code: "unavailable" | "wrong_route" | "revision_conflict" | "capability_unavailable"; message: string };
export interface CallableTemplates {
  list(): { revision: string; items: TemplateCard[] };
  resolve(choice: TemplateChoice, limits?: TemplateLimits): TemplateResolution;
}
