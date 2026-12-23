import { createContext, useContext, type MouseEvent } from "react";
import type { AssetTarget, AssetVersion, FileAction } from "@shared/chat-assets";
import type { JsonValue } from "@shared/page-state";
import type { ProjectFileKind } from "@shared/project-files";
import { toast } from "../ui/Toast";
import { uiText as t } from "../../lib/i18n";

export interface Selection {
  projectFileKind?: ProjectFileKind;
  messageOnly?: boolean;
  at?: import("@shared/reply-parts").PagePlacement;
  target: AssetTarget;
  name: string;
  stamp?: AssetVersion;
  modelContent?: JsonValue;
}
interface Workspace {
  root: string;
  session?: string;
  selection: Selection | null;
  focusComposer: boolean;
  viewing: Selection | null;
  takeSelection: (item: Selection) => boolean;
  selectionRevision: () => number;
  select: (
    item: Selection | null,
    options?: { focusComposer?: boolean; expectedRevision?: number },
  ) => void;
  show: (item: Selection, origin?: "chat") => void;
  jump: AssetVersion | null;
  clearJump: () => void;
  close: () => void;
  act: (item: Selection, action: FileAction, application?: string) => void;
  menuAnchor?: HTMLElement;
  menu: (e: MouseEvent, item: Selection, options?: { card?: boolean; onBrowse?: () => void }) => void;
}
export const InspectInlinePage = createContext<() => void>(() => {});
export const ReplyAssetLinks = createContext<ReadonlyMap<string, string> | undefined>(undefined);
export const AssetContext = createContext<Workspace | null>(null);
export const useAssets = () => useContext(AssetContext);
export function assetErrorMessage(e: unknown) {
  const raw = e instanceof Error ? e.message : String(e);
  if (/Asset version changed|Another revision was published/.test(raw))
    return t("assets.versionConflict");
  if (/ENOENT|EACCES|Unknown asset version|File is unavailable/.test(raw)) return t("assets.unavailable");
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}
export function showAssetError(e: unknown) {
  toast(assetErrorMessage(e));
}
