import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { uiText as t } from "../../lib/i18n";
import { ZoomReadingSurface } from "./ZoomReadingSurface";

GlobalWorkerOptions.workerSrc = workerUrl;
export default function PdfReader({ url, name }: { url: string; name: string }) {
  const holder = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(1),
    [width, setWidth] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = getDocument({ url, isEvalSupported: false, useSystemFonts: true, useWorkerFetch: false });
    load.promise
      .then((value) => {
        if (live) setPdf(value);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
      void load.destroy();
    };
  }, [url]);
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!pdf || !width || !canvas.current) return;
    let live = true,
      cancel: (() => void) | undefined;
    const el = canvas.current;
    void pdf
      .getPage(page)
      .then(async (p) => {
        if (!live) return;
        const base = p.getViewport({ scale: 1 }),
          scale = Math.min(2, window.devicePixelRatio || 1);
        const viewport = p.getViewport({ scale: (width / base.width) * scale });
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        const render = p.render({ canvas: el, viewport });
        cancel = () => render.cancel();
        await render.promise;
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
      cancel?.();
    };
  }, [pdf, page, width]);
  return (
    <div ref={holder} className="em-pdf-reader">
      {error && <p role="alert">{error}</p>}
      {pdf && (
        <div className="em-pdf-pagination">
          <button aria-label={t("assets.prev")} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span>
            {page} / {pdf.numPages}
          </span>
          <button
            aria-label={t("assets.next")}
            disabled={page >= pdf.numPages}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
      <ZoomReadingSurface>
        <canvas ref={canvas} style={{ width: "100%", height: "auto" }} aria-label={name} />
      </ZoomReadingSurface>
    </div>
  );
}
