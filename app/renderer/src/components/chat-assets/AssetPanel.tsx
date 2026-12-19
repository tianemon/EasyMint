import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { uiText as t } from "../../lib/i18n";
import { AssetIcon } from "./AssetIcon";
import { AssetReader } from "./AssetReader";
import { useAssets, type Selection } from "./asset-context";

const savedWidthKey = "em.asset-preview.width";
const minPreview = 280;
const minConversation = 460;

function readPreferredWidth() {
  try {
    const px = Number(localStorage.getItem(savedWidthKey));
    return Number.isFinite(px) && px > 0 ? px : null;
  } catch {
    return null;
  }
}

export function AssetPanelContent() {
  const ctx = useAssets();
  return ctx?.viewing ? <OpenAssetPanel root={ctx.root} item={ctx.viewing} onClose={ctx.close} /> : null;
}

function OpenAssetPanel({ root, item, onClose }: { root: string; item: Selection; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [preferred, setPreferred] = useState(readPreferredWidth);
  const [space, setSpace] = useState({ shell: window.innerWidth, available: window.innerWidth });

  useLayoutEffect(() => {
    const shell = panel.current!.parentElement!;
    const sidebar = shell.querySelector(":scope > .sidebar");
    const measure = () => {
      const width = shell.clientWidth;
      const available = width - (sidebar?.getBoundingClientRect().width ?? 0);
      setSpace((old) =>
        old.shell === width && old.available === available ? old : { shell: width, available },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    if (sidebar) observer.observe(sidebar);
    return () => observer.disconnect();
  }, []);

  const overlay = space.available < minPreview + minConversation;
  const max = Math.max(1, Math.floor(overlay ? space.shell - 16 : space.available - minConversation));
  const min = Math.min(minPreview, max);
  const clamp = (px: number) => Math.round(Math.max(min, Math.min(max, px)));
  const automatic = overlay ? Math.min(440, space.shell * 0.84) : Math.min(640, space.available * 0.49);
  const width = clamp(dragWidth ?? preferred ?? automatic);

  function save(next: number | null) {
    setPreferred(next);
    try {
      if (next === null) localStorage.removeItem(savedWidthKey);
      else localStorage.setItem(savedWidthKey, String(next));
    } catch {
      /* The width still applies in this window. */
    }
  }
  function cancelDrag() {
    const active = drag.current;
    drag.current = null;
    if (active && handle.current?.hasPointerCapture(active.id))
      handle.current.releasePointerCapture(active.id);
    setDragWidth(null);
  }
  // Chromium sometimes transfers pointer capture to an embedded document while
  // resizing it. Track the original pointer for the whole gesture.
  useEffect(() => {
    const track = (e: PointerEvent) => {
      const active = drag.current;
      if (!active || e.pointerId !== active.id) return;
      if (e.type === "pointercancel" || (e.type === "pointermove" && !(e.buttons & 1))) {
        cancelDrag();
        return;
      }
      const next = clamp(active.width + active.x - e.clientX);
      if (e.type === "pointerup") {
        save(next);
        cancelDrag();
      } else setDragWidth(next);
    };
    window.addEventListener("pointermove", track, true);
    window.addEventListener("pointerup", track, true);
    window.addEventListener("pointercancel", track, true);
    window.addEventListener("blur", cancelDrag);
    return () => {
      window.removeEventListener("pointermove", track, true);
      window.removeEventListener("pointerup", track, true);
      window.removeEventListener("pointercancel", track, true);
      window.removeEventListener("blur", cancelDrag);
    };
  }, [min, max]);

  function start(e: ReactPointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, width };
    setDragWidth(width);
  }
  return (
    <aside
      ref={panel}
      id="em-asset-preview"
      className="em-asset-panel"
      aria-label={t("assets.previewTitle")}
      data-compact-chat={space.available - (overlay ? 0 : width) < 660 || undefined}
      data-overlay={overlay || undefined}
      data-resizing={dragWidth !== null || undefined}
      style={{ width }}
    >
      <div
        ref={handle}
        className="em-asset-resizer"
        role="separator"
        tabIndex={0}
        aria-label={t("assets.resizePreview")}
        aria-orientation="vertical"
        aria-controls="em-asset-preview"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        aria-valuetext={width + " px"}
        onPointerDown={start}
        onDoubleClick={() => save(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && drag.current) {
            e.preventDefault();
            cancelDrag();
            return;
          }
          const step = e.shiftKey ? 48 : 16;
          const sizes: Record<string, number> = {
            ArrowLeft: width + step,
            ArrowRight: width - step,
            Home: min,
            End: max,
          };
          if (!Object.hasOwn(sizes, e.key)) return;
          e.preventDefault();
          save(clamp(sizes[e.key]!));
        }}
      />
      <header className="em-asset-panel-header">
        <strong>{t("assets.previewTitle")}</strong>
        <button
          type="button"
          className="em-asset-icon-button"
          onClick={() => {
            onClose();
            panel.current?.parentElement
              ?.querySelector<HTMLButtonElement>("#em-session-outputs-trigger")
              ?.focus({ preventScroll: true });
          }}
          aria-label={t("assets.closePreview")}
          data-em-tooltip={t("assets.closePreview")}
        >
          <AssetIcon name="close" />
        </button>
      </header>
      <div className="em-asset-panel-body">
        <AssetReader key={JSON.stringify(item.target)} root={root} item={item} />
      </div>
    </aside>
  );
}
