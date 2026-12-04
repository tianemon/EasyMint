export interface ProjectFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface ProjectDirectoryRequest {
  cursor?: string;
  revision?: string;
}

export interface ProjectDirectoryPage {
  nodes: ProjectFileEntry[];
  cursor?: string;
  revision?: string;
  unchanged?: boolean;
  restart?: boolean;
}

export type ProjectFileKind = "text" | "image" | "audio" | "video" | "html" | "html-project" | "document" | "diagram";
export type ProjectFileProblem = "missing" | "outside-project" | "unsupported" | "too-large" | "unavailable";
export type ProjectFileInspection =
  | { ok: true; kind: ProjectFileKind; path: string }
  | { ok: false; reason: ProjectFileProblem };

export const MAX_PROJECT_TEXT_BYTES = 16 * 1024 * 1024;
