import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { browserAssetMime, type AssetPreview } from "@shared/chat-assets";
import { uiText as t } from "../../lib/i18n";
import { renderMarkdownToHtml } from "../../lib/markdown";
import { DiagramSource } from "./DiagramView";
import { assetErrorMessage, type Selection } from "./asset-context";
import { bindPreviewZoom } from "./preview-zoom";
import { ZoomReadingSurface } from "./ZoomReadingSurface";

const PdfReader = lazy(() => import("./PdfReader"));

export function useAssetPreview(root: string, item: Selection, interactive: boolean) {
  const [preview, setPreview] = useState<AssetPreview | null>(null);
  const [error, setError] = useState("");
  const target = item.target;
  const key = JSON.stringify([target, item.at]);
  const projectPage = item.projectFileKind === "html" || item.projectFileKind === "html-project";
  useEffect(() => {
    let active = true,
      url = "";
    setPreview(null);
    setError("");
    const pending = projectPage
      ? window.electronAPI.assets.preview(root, target, false, item.at, true)
      : window.electronAPI.assets.preview(root, target, interactive, item.at);
    pending
      .then((value) => {
        if (!active) {
          if (value) void window.electronAPI.assets.release(value.url);
          return;
        }
        if (value) {
          url = value.url;
          setPreview(value);
        } else setError(t("assets.canceled"));
      })
      .catch((e) => {
        if (active) setError(assetErrorMessage(e));
      });
    return () => {
      active = false;
      if (url) void window.electronAPI.assets.release(url);
    };
  }, [root, key, interactive, projectPage]);
  return { preview, error };
}

const documentShell = `<!doctype html>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none'">
  <style>
    :root { color-scheme: light; }
    *, *::before, *::after { scrollbar-width: none !important; }
    *::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
    body {
      margin: 0; color: #252525; font: 16px/1.55 system-ui;
      zoom: calc(var(--em-document-fit, 1) * var(--em-preview-zoom, 1));
    }
    pre { white-space: pre-wrap; }
    .text-document { padding-inline: 1em; min-height: 100vh; background: white; }
    .word-pages {
      display: grid;
      justify-items: center;
      gap: 16px;
      box-sizing: border-box;
      min-width: 100%;
      width: max-content;
      padding-block-end: 8px;
    }
    .word-pages > section.docx { background: white; }
  </style>`;

export function DocumentView({ preview }: { preview: AssetPreview }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const isWord = preview.name.toLowerCase().endsWith(".docx");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [pageWidth, setPageWidth] = useState(0);
  useEffect(() => {
    const el = frame.current;
    const doc = el?.contentDocument;
    if (!el || !doc || !pageWidth) return;
    const viewport = doc.documentElement;
    const measure = () => {
      const fit = Math.min(1, Math.max(0.15, (viewport.clientWidth - 2) / pageWidth));
      doc.body.style.setProperty("--em-document-fit", String(fit));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [pageWidth]);
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!ready || !doc) return;
    const stop = new AbortController();
    const content = doc.createElement("div");
    content.className = isWord ? "word-pages" : "text-document";
    doc.body.replaceChildren(content);
    const prevent = (e: Event) => {
      const link = (e.target as HTMLElement).closest?.("a");
      if (!link) return;
      e.preventDefault();
      if (e.isTrusted && /^https?:\/\//i.test(link.href)) window.open(link.href, "_blank", "noopener");
    };
    doc.addEventListener("click", prevent);
    const unbindZoom = bindPreviewZoom(doc, doc.scrollingElement ?? doc.documentElement, doc.body);
    void (async () => {
      const response = await fetch(preview.url, { signal: stop.signal });
      if (!response.ok) throw new Error(t("assets.unavailable"));
      if (isWord) {
        const { renderAsync } = await import("docx-preview");
        const bytes = await response.arrayBuffer();
        if (stop.signal.aborted) return;
        await renderAsync(bytes, content, content, {
          inWrapper: false,
          renderAltChunks: false,
          useBase64URL: true,
          ignoreLastRenderedPageBreak: false,
        });
        if (!stop.signal.aborted)
          setPageWidth(
            Math.max(
              0,
              ...Array.from(content.querySelectorAll<HTMLElement>("section.docx"), (s) => s.offsetWidth),
            ),
          );
      } else {
        const text = await response.text();
        if (stop.signal.aborted) return;
        if (preview.mime === "text/markdown") content.innerHTML = renderMarkdownToHtml(text);
        else {
          const pre = doc.createElement("pre");
          pre.textContent = text;
          content.append(pre);
        }
      }
    })().catch((e) => {
      if (!stop.signal.aborted) setError(assetErrorMessage(e));
    });
    return () => {
      stop.abort();
      unbindZoom();
      doc.removeEventListener("click", prevent);
      content.remove();
    };
  }, [ready, preview, isWord]);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <iframe
        ref={frame}
        className={isWord ? "em-doc-frame em-word-frame" : "em-doc-frame"}
        title={preview.name}
        sandbox="allow-same-origin"
        onLoad={() => setReady(true)}
        srcDoc={documentShell}
      />
    </>
  );
}

export function AssetReader({ root, item }: { root: string; item: Selection }) {
  const { preview, error } = useAssetPreview(root, item, true);
  const [actionError, setActionError] = useState("");
  if (!preview && !error) return <p>{t("assets.loading")}</p>;
  const mode = item.projectFileKind;
  const filename = mode ? item.name : preview?.name ?? item.name;
  const sourcePath = "path" in item.target ? item.target.path : undefined;
  const filePath = preview?.path ?? sourcePath ?? filename;
  const projectPage = mode === "html" || mode === "html-project";
  const systemFallback = (actionError || error) && (mode === "audio" || mode === "video" || mode === "image");

  function tryAlternative() {
    setActionError("");
    const open = projectPage ? window.electronAPI.file.openProjectPage : window.electronAPI.file.openProjectMedia;
    void open(projectPage ? sourcePath ?? filePath : filePath).catch((reason: unknown) => setActionError(assetErrorMessage(reason)));
  }
  return (
    <>
      <div className="em-asset-details">
        <h2 className="em-asset-filename" data-em-tooltip={filePath}>
          {filename}
        </h2>
      </div>
      {actionError && <p role="alert">{actionError}</p>}
      {!preview ? (
        <p role="alert">{error}</p>
      ) : preview.standalone === false ? (
        <p>{t("assets.openComplete")}</p>
      ) : preview.extractedText !== undefined ? (
        <ZoomReadingSurface>
          <pre className="em-asset-text">{preview.extractedText}</pre>
        </ZoomReadingSurface>
      ) : preview.kind === "diagram" && preview.mime === "image/svg+xml" ? (
        <ZoomReadingSurface>
          {preview.diagramSource ? (
            <DiagramSource
              source={preview.diagramSource}
              fallbackUrl={preview.url}
              title={preview.stamp?.title || preview.name}
              readOnly
            />
          ) : (
            <img className="em-asset-image" data-diagram-preview src={preview.url} alt={preview.stamp?.title || preview.name} />
          )}
        </ZoomReadingSurface>
      ) : preview.kind === "diagram" ? (
        <DiagramFile url={preview.url} />
      ) : preview.kind === "image" ? (
        <ZoomReadingSurface>
          <img className="em-asset-image" src={preview.url} alt={filename}
            onError={mode === "image" ? () => setActionError(t("assets.unavailable")) : undefined} />
        </ZoomReadingSurface>
      ) : preview.kind === "video" ? (
        <video
          onError={() => setActionError(t("assets.formatError"))}
          src={preview.url}
          controls
          preload="metadata"
          aria-label={preview.name}
        />
      ) : preview.kind === "audio" ? (
        <audio
          onError={() => setActionError(t("assets.formatError"))}
          src={preview.url}
          controls
          preload="metadata"
          aria-label={preview.name}
        />
      ) : preview.mime === "application/pdf" ? (
        <Suspense fallback={<p>{t("assets.loading")}</p>}>
          <PdfReader url={preview.url} name={preview.name} />
        </Suspense>
      ) : preview.kind === "page" ? (
        <iframe className="em-doc-frame" sandbox={projectPage ? "" : "allow-scripts"} src={preview.url} title={filename} />
      ) : (
        <DocumentView preview={preview} />
      )}
      {!projectPage && browserAssetMime(filename) && (
        <button type="button" className="settings-action" onClick={() => {
          void window.electronAPI.assets.act(root, item.target, "open").catch(reason => setActionError(assetErrorMessage(reason)));
        }}>{t("assets.internalBrowser")}</button>
      )}
      {(systemFallback || projectPage) && (
        <button type="button" className="settings-action" onClick={tryAlternative}>
          {t(projectPage ? "ui.FileTreePanel.openInBrowser" : "ui.FileTreePanel.openInSystem")}
        </button>
      )}
    </>
  );
}

function DiagramFile({ url }: { url: string }) {
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const cancel = new AbortController();
    fetch(url, { signal: cancel.signal })
      .then((r) => {
        if (!r.ok) throw new Error(t("assets.unavailable"));
        return r.text();
      })
      .then((s) => {
        if (!cancel.signal.aborted) setSource(s);
      })
      .catch((e) => {
        if (!cancel.signal.aborted) setError(String(e));
      });
    return () => cancel.abort();
  }, [url]);
  return error ? (
    <p role="alert">{error}</p>
  ) : source ? (
    <ZoomReadingSurface>
      <DiagramSource source={source} readOnly />
    </ZoomReadingSurface>
  ) : null;
}
