export type LoadingMode = "direct" | "model-only" | "deferred" | "codemode";
export type ModeChoice = LoadingMode | "inherit";
export interface PluginTool {
  name: string;
  title: string;
  description: string;
  parameters: unknown;
  enabled: boolean;
  mode: ModeChoice;
  effective: LoadingMode | "hidden";
  revision?: number;
  versions?: number[];
}
export interface PluginGroup {
  id: string;
  title: string;
  source: "builtin" | "local" | "extension" | "package";
  pack?: {
    revision: number;
    installId: string;
    version: string;
    versions: { version: string; revision: number; digest: string }[];
    running: boolean;
    views: number;
  };
  enabled: boolean;
  available: boolean;
  mode: ModeChoice;
  tools: PluginTool[];
}
export interface PluginSettings {
  packageRevision?: number;
  directory?: import("./mibo-package").PackageDirectory;
  generation: string;
  revision: number;
  defaultMode: LoadingMode;
  search: boolean;
  code: boolean;
  groups: PluginGroup[];
}
export type PluginEdit =
  | { scope: "settings"; defaultMode?: LoadingMode; search?: boolean; code?: boolean }
  | { scope: "plugin" | "tool"; plugin: string; name?: string; enabled?: boolean; mode?: ModeChoice }
  | { scope: "remove" | "rollback"; name: string; revision: number; version?: number };
export type PluginRequest = {
  instanceId: string;
  generation?: string;
  revision?: number;
  packageRevision?: number;
  change?: PluginEdit;
};
