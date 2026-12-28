import { useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { renderShowcase } from "../../../../shared/visual-design/showcase";
import { mountShowcasePreview } from "../../../../shared/visual-design/showcase-runtime";
import { previewVisualVariables, type VisualSpec } from "../../../../shared/visual-design/spec";
import { usePreviewScroll, type PreviewScrollMemory } from "./use-preview-scroll";
import "../../../../../resources/visual-design/porcelain.css";
import "../../../../../resources/visual-design/showcase.css";
import "../../../../../resources/visual-design/scene-showcase.css";
import "../../../../../resources/visual-design/glass-showcase.css";
import "../../../../../resources/visual-design/liquid-showcase.css";
import "../../../../../resources/visual-design/orbit.css";
import "../../../../../resources/visual-design/scene-layouts.css";
import "../../../../../resources/visual-design/print-scenes.css";
import "../../../../../resources/visual-design/workbench.css";
import "../../../../../resources/visual-design/tactile.css";
import "../../../../../resources/visual-design/community.css";

export function ShowcasePreview({
  spec,
  device,
  motion = false,
  active = true,
  scrollMemory,
}: {
  spec: VisualSpec;
  device: "web" | "mobile";
  motion?: boolean;
  active?: boolean;
  scrollMemory?: PreviewScrollMemory;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLDivElement>(null);
  // Device and finish are live attributes. Switching a finish must leave
  // the mounted scene, edits, scroll position and optical capture intact.
  const html = useMemo(
    () => renderShowcase({ ...spec, selection: { ...spec.selection, effect: "standard" } }, motion),
    [spec, motion],
  );
  const markup = useMemo(() => ({ __html: html }), [html]);
  useLayoutEffect(() => {
    const root = host.current?.querySelector<HTMLElement>(".sc-page");
    if (root) root.dataset.effect = spec.selection.effect;
  }, [html, spec.selection.effect]);
  useLayoutEffect(() => {
    const root = host.current?.querySelector<HTMLElement>(".sc-page");
    if (!root) return;
    root.dataset.device = device;
    root.dataset.paused = String(!active);
    const syncHeight = () => {
      const height = scroller.current?.clientHeight ?? 0;
      root.style.setProperty("--gx-preview-height", `${height}px`);
      root.style.setProperty("--scene-preview-height", `${height}px`);
      root.dataset.sceneCompact = String(
        device === "web" && height > 0 && height < 500 && (scroller.current?.clientWidth ?? 0) > 600,
      );
      root.dataset.gxCompact = String(
        device === "web" && height > 0 && height < 500 && (scroller.current?.clientWidth ?? 0) > 670,
      );
    };
    const observer = new ResizeObserver(syncHeight);
    if (host.current) observer?.observe(host.current);
    syncHeight();
    const dispose = active ? mountShowcasePreview(root, spec.selection.locale === "en") : undefined;
    return () => {
      dispose?.();
      observer?.disconnect();
    };
  }, [html, device, spec.selection.locale, active]);
  usePreviewScroll(
    scroller,
    active ? scrollMemory : undefined,
    `showcase:${spec.selection.styleId}:${device}:${motion}`,
    spec.selection.styleId,
  );
  return (
    <div
      ref={host}
      className="sc-preview-host"
      data-device={device}
      data-style={spec.selection.styleId}
      style={previewVisualVariables(spec, document.baseURI) as CSSProperties}
    >
      <div ref={scroller} className="sc-preview-scroll" dangerouslySetInnerHTML={markup} />
    </div>
  );
}
