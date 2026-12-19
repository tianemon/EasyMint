import { useLayoutEffect, useRef, useState } from "react";
import type { MiBoChannelView } from "@shared/mibo-connections";
import { screenshotDraft, screenshotFields } from "../../lib/channel-screenshot";
import { uiText } from "../../lib/i18n";

type Props = {
  channel: MiBoChannelView;
  values: Record<string, string>;
  clearing: string[];
  disabled: boolean;
  onFill: (values: Record<string, string>) => void;
};

// Decode in Chromium, then pass only bounded, re-encoded pixels to a local worker.
async function pngPixels(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12 * 1024 * 1024) throw new Error();
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const { width, height } = image;
    if (!width || !height || width * height > 16_000_000) throw new Error();
    const scale = Math.min(2, 5000 / Math.max(width, height), Math.sqrt(6_000_000 / (width * height)));
    canvas.width = Math.floor(width * scale); canvas.height = Math.floor(height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), "image/png"));
    return await png.arrayBuffer();
  } finally {
    image.close();
    canvas.width = canvas.height = 0;
  }
}

export function ConnectionScreenshot(props: Props) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"error" | number>();
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef<Props | undefined>(props);
  useLayoutEffect(() => { latest.current = props; return () => { latest.current = undefined; }; }, [props]);
  if (!screenshotFields(props.channel.id, props.channel.fields).length) return null;
  const recognize = window.electronAPI.mintBot.recognizeConnectionImage;
  async function fill(image: File) {
    if (!recognize || busy || props.disabled) return;
    setBusy(true); setResult(undefined);
    try {
      const png = await pngPixels(image);
      if (!latest.current || latest.current.disabled) return;
      const rows = await recognize(png);
      if (!rows) throw new Error();
      const now = latest.current;
      if (!now || now.disabled || now.channel.revision !== props.channel.revision) return;
      const patch = screenshotDraft(now.channel.id, now.channel.fields, rows, now.values, now.clearing);
      const count = Object.keys(patch).length;
      if (count) now.onFill({ ...now.values, ...patch });
      setResult(count);
    } catch {
      if (latest.current) setResult("error");
    } finally {
      if (latest.current) setBusy(false);
    }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
    {recognize && <>
      <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={file}
        onChange={event => {
          const image = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (image) void fill(image);
        }} />
      <button className="settings-action settings-action--compact" type="button" disabled={busy || props.disabled}
        onClick={() => file.current?.click()}>
        {uiText(busy ? "mintbot.connections.reading" : "mintbot.connections.screenshot")}
      </button>
    </>}
    <span role="status">{!recognize || result === "error" ? uiText("mintbot.connections.scanUnavailable")
      : result === undefined ? uiText("mintbot.connections.scanPrivate") : result === 0 ? uiText("mintbot.connections.scanEmpty")
      : uiText("mintbot.connections.scanFilled", { count: result })}</span>
  </div>;
}
