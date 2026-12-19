export const TEMPLATE_CALLERS = ["em", "mintbot"] as const;
export type TemplateCaller = typeof TEMPLATE_CALLERS[number];
export const TEMPLATE_PROFILES = ["web-research", "project-read", "project-work"] as const;
export type TemplateProfile = typeof TEMPLATE_PROFILES[number];
export const WORKER_MEMORY_SCOPES = ["project", "global"] as const;
export type WorkerMemoryScope = typeof WORKER_MEMORY_SCOPES[number];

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

export interface PreparedRole {
  template: { id: string; revision: string } | null;
  prompt: string;
  profile: TemplateProfile;
  profileRevision: string;
  readOnly: boolean;
  disableWeb: boolean;
  designer: boolean;
  /** Resolved for this execution. Older snapshots have no memory reader. */
  memory?: { scopes: WorkerMemoryScope[]; parentSessionId: string; projectId?: string };
}

export interface TemplateLimits { readOnly?: boolean; disableWeb?: boolean }
