export const TEMPLATE_CALLERS = ["em", "mintbot"] as const;
export type TemplateCaller = typeof TEMPLATE_CALLERS[number];
export const TEMPLATE_PROFILES = ["web-research", "project-read", "project-work"] as const;
export type TemplateProfile = typeof TEMPLATE_PROFILES[number];
export const RESEARCH_TEMPLATE_ID = "builtin:web-research";

export interface TemplateInput {
  name: string;
  description: string;
  prompt: string;
  agentType?: string;
  profile?: TemplateProfile;
  callers?: TemplateCaller[];
  enabled?: boolean;
}

export interface AgentTemplate extends TemplateInput {
  id: string;
  agentType: string;
  profile: TemplateProfile;
  callers: TemplateCaller[];
  enabled: boolean;
  origin: "builtin" | "custom";
  createdBy?: "user";
  revision: string;
  customized?: boolean;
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

export interface ManagedTemplate extends AgentTemplate {
  editableFields: Array<keyof TemplateInput>;
  availableCallers: TemplateCaller[];
  canRemove: boolean;
  canRestorePrompt: boolean;
}

export interface TemplateAdminApi {
  list(): Promise<ManagedTemplate[]>;
  get(id: string): Promise<ManagedTemplate>;
  create(input: TemplateInput): Promise<ManagedTemplate>;
  update(id: string, input: Partial<TemplateInput>, revision: string): Promise<ManagedTemplate>;
  delete(id: string, revision: string): Promise<void>;
  restore(id: string, revision: string): Promise<ManagedTemplate>;
}
