import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { INLINE_PAGE_CHANNEL, type AssetPreview } from "@shared/chat-assets";
import { parsePageState, type JsonValue } from "@shared/page-state";
import { uiText as t } from "../../lib/i18n";
import { Compass } from "lucide-react";
import { AssetIcon } from "./AssetIcon";
import { InspectInlinePage, useAssets, showAssetError, type Selection } from "./asset-context";

/** Promote the existing frame for one compositor capture. Keep its form state, scroll
 * and CSS viewport; the floating copy control stays outside the captured surface. */
async function copyPreview(surface: HTMLDivElement, project: string, url: string) {
  const rect = surface.getBoundingClientRect();
  if (!rect.width || !rect.height) throw new Error(t("assets.unavailable"));
  const prior = surface.style.cssText;
  surface.style.width = rect.width + "px";
  surface.style.height = rect.height + "px";
  surface.style.left =
    Math.floor(Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))) + "px";
  surface.style.top =
    Math.floor(Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))) + "px";
  surface.setAttribute("popover", "manual");
  try {
    surface.showPopover();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await window.electronAPI.assets.copyInlineImage(project, url);
  } finally {
    if (surface.matches(":popover-open")) surface.hidePopover();
    surface.removeAttribute("popover");
    surface.style.cssText = prior;
  }
}

export function InlinePage({ preview, item }: { preview: AssetPreview; item: Selection }) {
  const ctx = useAssets()!;
  const inspect = useContext(InspectInlinePage);
  const frame = useRef<HTMLIFrameElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const syncFrame = useCallback(() => {
    const theme = document.documentElement.dataset.theme;
    const scheme =
      theme === "dark" || (!theme && window.matchMedia("(prefers-color-scheme: dark)").matches)
        ? "dark"
        : "light";
    frame.current?.contentWindow?.postMessage(
      { channel: INLINE_PAGE_CHANNEL, type: "measure", scheme },
      "*",
    );
  }, []);
  useEffect(() => {
    syncFrame();
    const observer = new MutationObserver(syncFrame);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, [syncFrame]);
  const [frameHovered, setFrameHovered] = useState(false);
  const [height, setHeight] = useState(220);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const workspace = useRef(ctx);
  workspace.current = ctx;
  const pageItem = useRef(item);
  pageItem.current = item;

  const { root } = ctx;
  useEffect(() => {
    let leaving: number | undefined;
    let latestChoice = 0;
    let live = true;
    const setHovered = (hover: boolean) => {
      window.clearTimeout(leaving);
      if (hover) setFrameHovered(true);
      else leaving = window.setTimeout(() => setFrameHovered(false), 90);
    };
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node) setHovered(!!surface.current?.parentElement?.contains(e.target));
    };
    const blur = () => setHovered(false);
    const receive = (event: MessageEvent) => {
      if (event.origin !== "null" || !frame.current || event.source !== frame.current.contentWindow)
        return;
      const data = event.data;
      if (!data || data.channel !== INLINE_PAGE_CHANNEL) return;
      if (data.type === "state" && Number.isSafeInteger(data.id) && typeof data.raw === "string") {
        const source = frame.current.contentWindow;
        const selection = pageItem.current;
        const at = selection.at;
        const revision = workspace.current.selectionRevision();
        let selected: JsonValue | undefined;
        if (
          at &&
          data.userSelection === true &&
          navigator.userActivation?.isActive &&
          document.activeElement === frame.current
        ) {
          try {
            selected = parsePageState(data.raw).modelContent;
          } catch {
            /* The privileged handler rejects the invalid write. */
          }
        }
        const choice = selected === undefined ? null : { serial: ++latestChoice, modelContent: selected };
        const ack = (ok: boolean) =>
          source?.postMessage(
            {
              channel: INLINE_PAGE_CHANNEL,
              type: "state-result",
              id: data.id,
              ok,
            },
            "*",
          );
        void window.electronAPI.assets.savePageState(root, preview.url, data.raw).then(
          () => {
            ack(true);
            if (!live || !choice || choice.serial !== latestChoice) return;
            const active = workspace.current;
            const options = { expectedRevision: revision };
            if (choice.modelContent !== null) {
              active.select(
                {
                  ...selection,
                  name: preview.stamp?.title || preview.name,
                  stamp: preview.stamp,
                  messageOnly: preview.stamp?.inlineOnly,
                  modelContent: choice.modelContent,
                },
                options,
              );
            } else {
              const previous = active.selection?.at;
              if (
                previous &&
                at &&
                previous.sessionId === at.sessionId &&
                previous.entryId === at.entryId &&
                previous.slot === at.slot
              )
                active.select(null, options);
            }
          },
          () => ack(false),
        );
      }
      if (data.type === "inspect" && document.activeElement === frame.current) inspect();
      if (data.type === "enter") setHovered(true);
      if (data.type === "leave") setHovered(false);
      if (data.type === "size" && Number.isFinite(data.height))
        setHeight(Math.max(40, Math.min(4096, Math.ceil(data.height))));
    };
    window.addEventListener("message", receive);
    window.addEventListener("pointerover", outside, true);
    window.addEventListener("blur", blur);
    return () => {
      live = false;
      window.removeEventListener("message", receive);
      window.removeEventListener("pointerover", outside, true);
      window.removeEventListener("blur", blur);
      window.clearTimeout(leaving);
      window.clearTimeout(timer.current);
    };
  }, [root, preview, inspect]);

  const copy = async () => {
    if (!surface.current || copying || surface.current.hasAttribute("popover")) return;
    setCopying(true);
    try {
      await copyPreview(surface.current, ctx.root, preview.url);
      if (!surface.current?.isConnected) return;
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch (e) {
      showAssetError(e);
    } finally {
      setCopying(false);
    }
  };
  return (
    <div
      className="em-inline-page em-visual"
      data-frame-hover={frameHovered || undefined}
      style={{ height: "min(" + height + "px, 68vh)" }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="em-html-surface" ref={surface}>
        <iframe
          ref={frame}
          className="em-html-live"
          title={preview.stamp?.title || preview.name}
          sandbox="allow-scripts"
          src={preview.url + "?inline"}
          onLoad={syncFrame}
        />
      </div>
      <div className="em-visual-actions" onPointerEnter={() => setFrameHovered(true)}>
        <button type="button" className="em-overlay-button" aria-label={t("assets.internalBrowser")}
          data-em-tooltip={t("assets.internalBrowser")} onClick={() => ctx.act(item, "open")}>
          <Compass size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="em-overlay-button"
          aria-label={t("assets.copyPicture")}
          data-em-tooltip={t("assets.copyPicture")}
          aria-busy={copying}
          onClick={() => void copy()}
        >
          <AssetIcon name={copied ? "done" : "copy"} />
        </button>
      </div>
      <span className="sr-only" role="status">
        {copied ? t("common.copied") : ""}
      </span>
    </div>
  );
}
