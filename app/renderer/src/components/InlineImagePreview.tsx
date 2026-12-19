import { ChevronRight, Image as ImageIcon } from "lucide-react";
import type { InlineImage } from "@shared/inline-images";
import { inlineImageSrc } from "@shared/inline-images";
import { uiText, useUiLocale } from "../lib/i18n";
import { useViewerStore } from "../stores/viewer-store";
import { useState } from "react";

/** Only decoded-on-demand thumbnails are mounted inside an expanded process item. */
export function InlineImagePreview({ images }: { images?: readonly InlineImage[] }): JSX.Element {
  useUiLocale();
  if (!images?.length) return <span className="text-text-muted">{uiText("ui.ChatBlocks.imagePreviewUnavailable")}</span>;
  return <div className="flex flex-wrap gap-2 min-w-0">
    {images.map((image, index) => {
      const src = inlineImageSrc(image);
      const name = uiText("ui.ChatBlocks.imageNumber", { v0: index + 1 });
      return <button key={index} type="button" aria-label={name}
        className="max-w-full rounded-[var(--radius-lg)] border border-border bg-surface-alt p-1 cursor-zoom-in hover:border-text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        onClick={() => useViewerStore.getState().openImage(src, name)}>
        <img src={src} alt="" className="block max-w-full max-h-[140px] rounded-[var(--radius-lg)] object-contain" />
      </button>;
    })}
  </div>;
}

/** Used where an individual tool result appears outside the grouped process. */
export function InlineImageCard({ images, count }: { images?: readonly InlineImage[]; count: number }): JSX.Element {
  useUiLocale();
  const [open, setOpen] = useState(false);
  return <details className="execution-process-record my-1" data-image-result="true" open={open}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <ImageIcon strokeWidth={1.5} aria-hidden="true" />
      <span>{uiText("ui.ChatBlocks.imageCount", { v0: count })}</span>
      <ChevronRight style={{ transform: open ? "rotate(90deg)" : undefined }} aria-hidden="true" />
    </summary>
    {open && <div className="execution-process-detail"><InlineImagePreview images={images} /></div>}
  </details>;
}
