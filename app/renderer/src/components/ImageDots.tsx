import { useRef, useEffect } from "react";
import { startImageDots } from "./image-dot-canvas";

export function ImageDots({ id, label }: { id: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => startImageDots(ref.current, id), [id]);
  return <canvas width={960} height={540} ref={ref} className="generation-dots" role="status" aria-label={label} />;
}
