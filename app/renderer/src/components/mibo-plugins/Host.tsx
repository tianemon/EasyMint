import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  X,
  Blocks,
  ListChecks,
  Calculator,
  Wallet,
  BookHeart,
  FolderOpen,
  NotebookPen,
  ChartColumn,
  Languages,
  Clock,
  FileText,
  Image,
  Wrench,
  CalendarDays,
  Star,
  ClipboardList,
  Video,
  Music,
  Pencil,
  Timer,
  Search,
  Globe,
  Heart,
  Cloud,
  Camera,
  Sparkles,
  SquareCheck,
} from "lucide-react";
import {
  availablePlacements,
  createGuestChannel,
  invokePackage,
  launchAvailable,
  launchKey,
  loadPackagePage,
  type PackageIcon,
  type LaunchContext,
  type PackageDirectory,
  type PackageLaunch,
  type PackageRpc,
  type PackageSlot,
} from "@shared/mibo-package";
import type { MiBoLinkStatus } from "@shared/mibo-runtime";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { useThemeStore } from "../../stores/theme-store";
import { ContextMenu, type ContextMenuData } from "../ContextMenu";
import { desktopCache, removeStale } from "./cache";
import "./host.css";

const icons = {
  Blocks,
  ListChecks,
  Calculator,
  Wallet,
  BookHeart,
  FolderOpen,
  NotebookPen,
  ChartColumn,
  Languages,
  Clock,
  FileText,
  Image,
  Wrench,
  CalendarDays,
  Star,
  ClipboardList,
  Video,
  Music,
  Pencil,
  Timer,
  Search,
  Globe,
  Heart,
  Cloud,
  Camera,
  Sparkles,
  SquareCheck,
};
export function PluginIcon({ name, size = 18 }: { name: PackageIcon; size?: number }) {
  const Icon = Object.hasOwn(icons, name) ? icons[name] : Blocks;
  return <Icon size={size} strokeWidth={1.75} aria-hidden />;
}
const label = (s: string) => uiText("mibo.plugins." + s);
export function packageError(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  return msg === "PLUGIN_INTEGRITY" ? label("integrity") : msg === "PLUGIN_OFFLINE" ? label("offline") : appText(msg);
}
type Session = { launch: PackageLaunch; instanceId: string; deviceId: string; scope: string; requestId: string };
type Access = {
  directory?: PackageDirectory;
  rpc?: PackageRpc;
  open?: (l: PackageLaunch) => void;
  canManage?: boolean;
};
const Host = createContext<Access>({});
export function usePackageHost() {
  return useContext(Host);
}
export function usePackageSlot(slot: PackageSlot, context?: LaunchContext) {
  const host = usePackageHost();
  return useMemo(
    () =>
      availablePlacements(host.directory, slot).map((item) => ({
        key: launchKey(item),
        title: item.placement.title,
        icon: item.placement.icon,
        click: () => host.open?.({ ...item, context }),
      })),
    [host, slot, context],
  );
}
export function PackageActions({
  slot,
  context,
}: {
  slot: "mibo.message.actions" | "mibo.composer.actions";
  context: LaunchContext;
}) {
  const actions = usePackageSlot(slot, context);
  const [menu, set] = useState<ContextMenuData | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const host = usePackageHost();
  useEffect(() => {
    set(null);
  }, [host.directory?.revision]);
  if (!actions.length) return null;
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-expanded={!!menu}
        aria-haspopup="menu"
        aria-label={label("actions")}
        data-em-tooltip={label("actions")}
        className={slot === "mibo.message.actions" ? "mintbot-quote-action" : "sb-menu-btn"}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          set(
            menu
              ? null
              : {
                  x: rect.left,
                  y: rect.top,
                  anchor: e.currentTarget,
                  items: actions.map((a) => ({
                    id: a.key,
                    label: a.title,
                    icon: <PluginIcon name={a.icon} size={16} />,
                    onClick: a.click,
                  })),
                },
          );
        }}
      >
        <Blocks size={16} strokeWidth={1.7} aria-hidden />
      </button>
      {menu &&
        createPortal(
          <ContextMenu
            borderless
            keyboard
            menu={menu}
            onClose={() => {
              set(null);
              anchor.current?.focus();
            }}
          />,
          document.body,
        )}
    </>
  );
}
function cachedDirectory(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as PackageDirectory | null;
    return value?.protocol === 1 && Array.isArray(value.items) ? value : undefined;
  } catch {
    return;
  }
}

export function PackageHost({
  link,
  live,
  directory,
  visible,
  onOpenChange,
  children,
}: {
  link?: MiBoLinkStatus;
  live: boolean;
  directory?: PackageDirectory;
  visible: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [session, set] = useState<Session>();
  const instanceId = link?.instanceId,
    deviceId = link?.deviceId;
  const scope = instanceId && deviceId ? JSON.stringify([instanceId, deviceId]) : "";
  const supported = !!window.electronAPI?.mintBot?.pluginRuntime;
  const online = live && (link?.state === "connected" || link?.state === "needs-model");
  const canManage = online && link?.access?.manage === true;
  const key = "mibo.plugins/" + scope;
  const cached = useMemo(
    () => (scope && !online && link?.state === "offline" ? cachedDirectory(key) : undefined),
    [key, scope, online, link?.state],
  );
  const current = scope && supported ? (online ? directory : cached) : undefined;
  const revision = current?.revision;
  useEffect(() => {
    if (!scope || !online || !supported) return;
    if (!directory) {
      try {
        localStorage.removeItem(key);
      } catch {
        /* Cache is optional. */
      }
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(directory));
    } catch {
      /* Cache is optional. */
    }
    void removeStale(scope, directory).catch(() => {});
  }, [scope, revision, key, online, supported]);
  const rpc = useMemo<PackageRpc | undefined>(
    () =>
      online && supported && instanceId && deviceId
        ? (q) => window.electronAPI.mintBot.pluginRuntime!(q, instanceId, deviceId)
        : undefined,
    [instanceId, deviceId, online, supported],
  );
  const open = useCallback(
    (launch: PackageLaunch) => {
      if (instanceId && deviceId && visible)
        set({ launch, scope, deviceId, instanceId, requestId: crypto.randomUUID() });
    },
    [scope, instanceId, deviceId, visible],
  );
  const close = useCallback(() => set(undefined), []);
  const available = !!session && launchAvailable(current, session.launch);
  const retained =
    !!session?.launch.placement.view &&
    !!current?.items.some((p) => p.enabled && p.installId === session.launch.entry.installId);
  const value = useMemo(
    () => ({ directory: current, open, rpc, canManage }),
    [revision, scope, open, rpc, canManage, !!current],
  );
  const showing = visible && session?.scope === scope && !!scope;
  useEffect(() => {
    if (!showing) set(undefined);
    onOpenChange?.(showing);
  }, [showing, onOpenChange]);
  return (
    <Host.Provider value={value}>
      {children}
      {showing && session && (
        <Surface
          key={session.requestId}
          session={session}
          rpc={available ? rpc : undefined}
          available={available}
          retained={retained}
          close={close}
        />
      )}
    </Host.Provider>
  );
}

function Surface({
  session,
  rpc,
  available,
  close,
  retained,
}: {
  session: Session;
  rpc?: PackageRpc;
  available: boolean;
  retained: boolean;
  close: () => void;
}) {
  const { scope, launch, instanceId, deviceId, requestId } = session;
  const { placement } = launch;
  const modal = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<ReturnType<typeof createGuestChannel>>(undefined);
  const [source, show] = useState("");
  const [error, fail] = useState("");
  const [receipt, report] = useState<string>();
  const locale = useUiLocale(),
    dark = useThemeStore((s) => s.effective === "dark");
  const live = useRef(rpc);
  const back = () => (channel.current ? channel.current.back() : close());
  useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    live.current = rpc;
    channel.current?.update(rpc, dark, locale);
  }, [rpc, dark, locale]);
  useLayoutEffect(() => {
    if (!retained || !placement.view) return;
    const bridge = createGuestChannel(
      launch,
      () => crypto.randomUUID(),
      (reply) => frame.current?.contentWindow?.postMessage(reply, "*"),
      close,
    );
    channel.current = bridge;
    bridge.update(live.current, dark, locale);
    const receive = (event: MessageEvent) => {
      if (event.source && event.source === frame.current?.contentWindow && event.origin === "null")
        void bridge.receive(event.data);
    };
    window.addEventListener("message", receive);
    return () => {
      bridge.dispose();
      channel.current = undefined;
      window.removeEventListener("message", receive);
    };
  }, [retained, launch, placement, close]);
  useEffect(() => {
    if (!available) return;
    let cancelled = false,
      url: string | undefined;
    const api = window.electronAPI.mintBot;
    function release() {
      if (url) void api.releaseDeliveryPreview(url).catch(() => {});
    }
    async function run() {
      if (!placement.view) {
        const response = await invokePackage(live.current, launch, requestId, launch.context ?? {});
        if (!cancelled)
          report(typeof response === "string" ? response : (JSON.stringify(response, null, 2) ?? label("receipt")));
        return;
      }
      if (!api.pluginFrame) throw Error(label("unavailable"));
      const html = await loadPackagePage(scope, launch, desktopCache, live.current);
      if (cancelled) return;
      const lease = await api.pluginFrame(html, placement.view.digest, instanceId, deviceId);
      url = lease.url;
      if (cancelled) release();
      else show(url);
    }
    // React may replay the mount in development. Only a live user click starts work.
    void Promise.resolve()
      .then(() => {
        if (!cancelled) return run();
      })
      .catch((e) => {
        if (!cancelled) fail(packageError(e));
      });
    return () => {
      cancelled = true;
      release();
    };
  }, [requestId, launch, placement, instanceId, deviceId, scope]);
  const compact = !placement.view || placement.view.dialog;
  return (
    <dialog
      className="mibo-plugin-surface"
      data-compact={compact}
      ref={modal}
      aria-label={placement.title}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
    >
      <header>
        <button onClick={back} aria-label={uiText("ui.MintBot.back")}>
          <ArrowLeft size={18} />
        </button>
        <strong>{placement.title}</strong>
        {!available ? <small role="alert">{label("updated")}</small> : !rpc && <small>{label("offline")}</small>}
        <button aria-label={label("close")} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {!available && !(retained && source) ? null : error ? (
        <p role="alert">{error}</p>
      ) : receipt !== undefined ? (
        <pre role="status">{receipt || label("receipt")}</pre>
      ) : source ? (
        <iframe title={placement.title} sandbox="allow-scripts" referrerPolicy="no-referrer" ref={frame} src={source} />
      ) : (
        <p role="status">{label("pending")}</p>
      )}
    </dialog>
  );
}
