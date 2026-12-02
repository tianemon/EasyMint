import { useEffect, useRef, type ReactNode } from "react";
import { bindPreviewZoom } from "./preview-zoom";

export function ZoomReadingSurface({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const surface = viewport.current;
    const page = content.current;
    if (!surface || !page) return;
    const measure = () => {
      page.style.width = surface.clientWidth + "px";
      page.style.minHeight = surface.clientHeight + "px";
      page.style.setProperty("--em-reading-height", surface.clientHeight + "px");
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(surface);
    const unbind = bindPreviewZoom(surface, surface, page);
    return () => {
      observer.disconnect();
      unbind();
    };
  }, []);
  return (
    <div className="em-reading-surface" ref={viewport}>
      <div className="em-reading-content" ref={content}>
        {children}
      </div>
    </div>
  );
}
