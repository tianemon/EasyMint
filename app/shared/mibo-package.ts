/** Client projection only. A paired view never receives the host bundle, secrets or a generic RPC handle. */
export const packageSlots = [
  "mibo.features",
  "mibo.settings",
  "mibo.message.actions",
  "mibo.composer.actions",
  "mibo.file.actions",
] as const;
export type PackageSlot = (typeof packageSlots)[number];
export const packageIcons = [
  "Blocks",
  "ListChecks",
  "Calculator",
  "Wallet",
  "BookHeart",
  "FolderOpen",
  "NotebookPen",
  "ChartColumn",
  "Languages",
  "Clock",
  "FileText",
  "Image",
  "Wrench",
  "CalendarDays",
  "Star",
  "ClipboardList",
  "Video",
  "Music",
  "Pencil",
  "Timer",
  "Search",
  "Globe",
  "Heart",
  "Cloud",
  "Camera",
  "Sparkles",
  "SquareCheck",
] as const;
export type PackageIcon = (typeof packageIcons)[number];
export interface PackageRef {
  id: string;
  installId: string;
  digest: string;
  revision: number;
}
export interface PackagePlacement {
  slot: PackageSlot;
  command: string;
  title: string;
  icon: PackageIcon;
  // A direct action returns a receipt in a dialog, a view renders its own UI.
  view?: { id: string; digest: string; dialog: boolean; offline: boolean };
}
export interface PackageEntry extends PackageRef {
  // Individual tool settings have their own revision. A running page can
  // keep its draft while the same installed release remains enabled.
  activeSince?: number;
  title: string;
  version: string;
  enabled: boolean;
  builtin: boolean;
  placements: PackagePlacement[];
}
export interface PackageDirectory {
  protocol: 1;
  revision: number;
  items: PackageEntry[];
}
export type LaunchContext = { text?: string; file?: { id: string; name: string }; messageRef?: string };
export interface PackageLaunch {
  entry: PackageEntry;
  placement: PackagePlacement;
  context?: LaunchContext;
}
export interface PackagePage {
  html: string;
  digest: string;
}
export type PackageRequest =
  | { action: "page"; ref: PackageRef; command: string }
  | {
      action: "invoke";
      ref: PackageRef;
      command: string;
      operation?: string;
      input: Record<string, unknown>;
      requestId: string;
    }
  | { action: "directory" }
  | { action: "admin"; request: Record<string, unknown> };
export type PackageRpc = <T>(request: PackageRequest) => Promise<T>;
export function availablePlacements(directory: PackageDirectory | undefined, slot: PackageSlot): PackageLaunch[] {
  return directory?.protocol === 1
    ? directory.items.flatMap((entry) =>
        entry.enabled ? entry.placements.filter((p) => p.slot === slot).map((placement) => ({ entry, placement })) : [],
      )
    : [];
}
export function packageRef({ id, installId, digest, revision }: PackageRef): PackageRef {
  return { id, installId, digest, revision };
}
export const packageBridge = "mibo.plugin.page.v1";
export type GuestRequest =
  | { channel: typeof packageBridge; type: "ready" | "close" | "back" }
  | { channel: typeof packageBridge; type: "call"; operation: string; input: Record<string, unknown>; id: number };
export function parseGuest(value: unknown): GuestRequest | undefined {
  if (typeof value !== "object" || !value || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (v.channel !== packageBridge) return;
  if (v.type === "ready" || v.type === "close" || v.type === "back") return { channel: packageBridge, type: v.type };
  if (
    v.type !== "call" ||
    typeof v.operation !== "string" ||
    !v.operation ||
    !Number.isSafeInteger(v.id) ||
    typeof v.input !== "object" ||
    !v.input ||
    Array.isArray(v.input)
  )
    return;
  return {
    channel: packageBridge,
    type: "call",
    operation: v.operation,
    id: Number(v.id),
    input: v.input as Record<string, unknown>,
  };
}
export type GuestReply =
  | {
      channel: typeof packageBridge;
      type: "init";
      context: LaunchContext;
      locale: string;
      dark: boolean;
      online: boolean;
    }
  | { channel: typeof packageBridge; type: "result"; id: number; value?: unknown; error?: string }
  | { channel: typeof packageBridge; type: "back" };
export interface AssetCache {
  read(key: string): Promise<string | undefined>;
  write(key: string, html: string): Promise<void>;
  sha(text: string): Promise<string>;
}
export function cacheKey(scope: string, { entry, placement }: PackageLaunch) {
  return JSON.stringify([scope, entry.id, entry.installId, entry.digest, placement.view?.id, placement.view?.digest]);
}
export async function loadPackagePage(scope: string, launch: PackageLaunch, cache: AssetCache, rpc?: PackageRpc) {
  const { entry, placement } = launch,
    view = placement.view;
  if (!entry.enabled || !view) throw Error("PLUGIN_DISABLED");
  const key = cacheKey(scope, launch);
  if (!rpc && !view.offline) throw Error("PLUGIN_OFFLINE");
  const cached = await cache.read(key).catch(() => undefined);
  if (cached && (await cache.sha(cached)) === view.digest) return cached;
  if (!rpc) throw Error("PLUGIN_OFFLINE");
  const page = await rpc<PackagePage>({ action: "page", ref: packageRef(entry), command: placement.command });
  if (page?.digest !== view.digest || !page.html || (await cache.sha(page.html)) !== view.digest)
    throw Error("PLUGIN_INTEGRITY");
  await cache.write(key, page.html).catch(() => {});
  return page.html;
}
export async function invokePackage(
  rpc: PackageRpc | undefined,
  launch: PackageLaunch,
  requestId: string,
  input: Record<string, unknown>,
  operation?: string,
) {
  if (!rpc) throw Error("PLUGIN_OFFLINE");
  const { entry, placement } = launch;
  if (!entry.enabled) throw Error("PLUGIN_DISABLED");
  return rpc({ action: "invoke", ref: packageRef(entry), command: placement.command, input, operation, requestId });
}

export type PackagePreview = {
  id: string;
  version: string;
  title: string;
  digest: string;
  tools: string[];
  views: string[];
  skills: string[];
  tests: number;
  executesOnHost: boolean;
};
export function launchKey({ entry, placement }: PackageLaunch) {
  return JSON.stringify([
    entry.installId,
    entry.activeSince ?? entry.revision,
    entry.digest,
    placement.slot,
    placement.command,
  ]);
}
export function launchAvailable(directory: PackageDirectory | undefined, launch: PackageLaunch) {
  const key = launchKey(launch);
  return availablePlacements(directory, launch.placement.slot).some((item) => launchKey(item) === key);
}
export function allPageKeys(scope: string, dir: PackageDirectory) {
  return [
    ...new Set(
      dir.items.flatMap((entry) =>
        entry.placements.flatMap((placement) => (placement.view ? [cacheKey(scope, { entry, placement })] : [])),
      ),
    ),
  ];
}
// Each mounted document has its own channel. Only bridge messages reach this
// parser. The host supplies the request id, version and operation namespace.
export function createGuestChannel(
  launch: PackageLaunch,
  uuid: () => string,
  post: (reply: GuestReply) => void,
  close: () => void,
) {
  let active = true,
    ready = false,
    last = 0,
    rpc: PackageRpc | undefined;
  let init: Extract<GuestReply, { type: "init" }> | undefined;
  return {
    update(call: PackageRpc | undefined, dark: boolean, locale: string) {
      if (!active) return;
      rpc = call;
      init = { channel: packageBridge, type: "init", context: launch.context ?? {}, online: !!rpc, dark, locale };
      if (ready) post(init);
    },
    back() {
      if (!active) return;
      if (ready) post({ channel: packageBridge, type: "back" });
      else close();
    },
    dispose() {
      active = false;
      rpc = undefined;
    },
    async receive(raw: unknown) {
      const message = parseGuest(raw);
      if (!message || !active) return;
      if (message.type === "ready") {
        ready = true;
        if (init) post(init);
        return;
      }
      if (message.type === "close" || message.type === "back") {
        close();
        return;
      }
      if (!ready || message.type !== "call" || message.id <= last) return;
      const { id, input, operation } = message;
      last = id;
      try {
        const value = await invokePackage(rpc, launch, uuid(), input, operation);
        if (active) post({ channel: packageBridge, type: "result", id, value });
      } catch (e) {
        if (active)
          post({ channel: packageBridge, type: "result", id, error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}
