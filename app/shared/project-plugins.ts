import type { PackageRef, PackageIcon } from "./mibo-package";
export const projectSlots = [
  "em.project",
  "em.file.actions",
  "em.message.actions",
  "em.composer.actions",
  "em.settings",
] as const;
export type ProjectSlot = (typeof projectSlots)[number];
export const modes = ["inherit", "direct", "model-only", "deferred", "codemode"] as const;
export type ProjectMode = (typeof modes)[number];
export type ProjectEntry = PackageRef & {
  title: string;
  version: string;
  enabled: boolean;
  builtin: boolean;
  mode: ProjectMode;
  versions: { revision: number; version: string }[];
  tools: {
    name: string;
    title: string;
    description: string;
    mode: ProjectMode;
    effective: string;
    enabled: boolean;
  }[];
  placements: { slot: ProjectSlot; command: string; title: string; icon: PackageIcon; view?: string }[];
  components: string[];
  skills: string[];
};
export type ProjectCommand = {
  entry: ProjectEntry;
  placement: ProjectEntry["placements"][number];
  context?: { path?: string; text?: string };
};
export type ToolRow = {
  name: string;
  label: string;
  source: string;
  mode: string;
  active: boolean;
  description: string;
  server?: string;
};
export type CardItem = { id: string; label: string; detail?: string; value?: number };
export type CardNode = {
  type: "column" | "row" | "text" | "metric" | "list" | "checklist" | "input" | "button" | "bars";
  id?: string;
  title?: string;
  text?: string;
  items?: CardItem[];
  children?: CardNode[];
  action?: string;
  fields?: string[];
  placeholder?: string;
  dataRef?: string;
  groupBy?: "folder" | "detail";
};
export type ProjectCard = {
  uiId: string;
  revision: number;
  fallback: string;
  root: CardNode;
  values: Record<string, string[] | string>;
  version: number;
  pinned?: boolean;
  stale?: boolean;
  receipt?: string;
};
export type ProjectDirectoryView = {
  entries: ProjectEntry[];
  tools: ToolRow[];
  pins: { id: string; title: string; sessionId: string; revision: number }[];
};
export type ProjectApi = {
  request: <T = unknown>(project: string, payload: Record<string, unknown>) => Promise<T>;
  changed: (listener: (project: string, uiId?: string) => void) => () => void;
};
