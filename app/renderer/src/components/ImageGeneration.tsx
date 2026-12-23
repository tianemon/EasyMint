import { ImageDots } from "./ImageDots";
import { useEffect, useState, useCallback } from "react";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";
import { imageDimensions } from "@shared/image-dimensions";
import { useAssets } from "./chat-assets/asset-context";
import { useAssetPreview } from "./chat-assets/AssetReader";
import { useViewerStore } from "../stores/viewer-store";
import { uiText, useUiLocale } from "../lib/i18n";
import "./image-generation.css";

interface Canvas {
  id: string;
  ratio: number;
  paths: string[];
}

export function imageGenerationRows(
  messages: readonly ChatMessage[],
  turns: ReadonlyMap<number, TurnPresentation>,
  busy: boolean,
) {
  const rows = new Map<number, Canvas[]>();
  messages.forEach((msg, index) => {
    if (msg.role !== "ai" || !msg.entries) return;
    for (const call of msg.entries) {
      if (call.kind !== "tool_use" || call.name !== "generate_image" || !call.id) continue;
      const result = msg.entries.find((e) => e.kind === "tool_result" && e.toolUseId === call.id);
      const files =
        result?.kind === "tool_result"
          ? result.imagePaths?.length
            ? result.imagePaths
            : result.imagePath
              ? [result.imagePath]
              : []
          : [];
      const paths = Array.isArray(files)
        ? files.filter((p) => typeof p === "string" && /\.(?:png|jpe?g|webp|gif)$/i.test(p))
        : [];
      if (!paths.length && (result || !busy || !turns.get(index)?.active)) continue;
      const args = call.input as Record<string, unknown> | undefined;
      const { shape, tier } = imageDimensions(args?.size, args?.aspect_ratio);
      const ratio =
        shape && Number.isFinite(shape) ? Math.min(3, Math.max(1 / 3, shape)) : tier && tier !== "1K" ? 16 / 9 : 1;
      const items = rows.get(index) ?? [];
      items.push({ id: call.id, ratio, paths });
      rows.set(index, items);
    }
  });
  return rows;
}

function SavedImage({ file, root, ready }: { file: string; root: string; ready: (ratio?: number) => void }) {
  const workspace = useAssets();
  const name = file.split(/[\\/]/).pop() || file;
  const item = { target: { path: file }, name };
  // Use the same project-scoped preview lease as the asset reader, also for replay.
  const { preview, error } = useAssetPreview(root, item, false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (error || failed || (preview && preview.kind !== "image")) ready();
  }, [error, failed, preview, ready]);
  if (error || failed || (preview && preview.kind !== "image"))
    return (
      <span className="text-sm text-text-secondary">
        {uiText("ui.ChatBlocks.imagePreviewUnavailable")} · {name}
      </span>
    );
  if (!preview) return null;
  return (
    <button
      type="button"
      className="generation-open"
      aria-label={name}
      onClick={() =>
        workspace ? workspace.show(item, "chat") : useViewerStore.getState().openImage(preview.url, name)
      }
      onContextMenu={(e) => workspace?.menu(e, item)}
    >
      <img
        src={preview.url}
        alt={name}
        decoding="async"
        onLoad={(e) => ready(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
        onError={() => setFailed(true)}
      />
    </button>
  );
}

function Frame({ id, file, root, ratio }: { id: string; file: string; root: string; ratio: number }) {
  const [actual, setActual] = useState<number>();
  const ready = actual !== undefined;
  const [showDots, setShowDots] = useState(!file);
  useEffect(() => {
    if (!ready || !showDots) return;
    const timer = setTimeout(() => setShowDots(false), 300);
    return () => clearTimeout(timer);
  }, [ready, showDots]);
  const reveal = useCallback((size?: number) => setActual(size && Number.isFinite(size) ? size : ratio), [ratio]);
  return (
    <div
      className="generation-frame"
      data-ready={ready}
      style={ready ? { aspectRatio: actual, width: `min(100%, 480px, ${Math.round(420 * actual)}px)` } : undefined}
    >
      {showDots && <ImageDots id={id} label={uiText("pi.generatingImage")} />}
      {file && <SavedImage key={file} file={file} root={root} ready={reveal} />}
    </div>
  );
}

export function ImageGeneration({ canvas, root }: { canvas: Canvas; root: string }) {
  useUiLocale();
  return (
    <div className="generation-gallery" data-generation={canvas.paths.length ? "saved" : "pending"}>
      {(canvas.paths.length ? canvas.paths : [""]).map((file, i) => (
        <Frame key={canvas.id + ":" + i} id={canvas.id} file={file} root={root} ratio={canvas.ratio} />
      ))}
    </div>
  );
}
