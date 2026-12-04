import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { saveLauncherPosition, type LauncherPosition } from "../stores/mintbot-launcher-layout";

const dragThreshold = 5;
const fraction = (offset: number, span: number) => span > 0 ? Math.max(0, Math.min(1, offset / span)) : 0;

export function useMintBotLauncherDrag(saved: LauncherPosition | null, enabled: boolean, onSaveError: () => void) {
  const [preview, setPreview] = useState<LauncherPosition | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const gesture = useRef<AbortController | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => gesture.current?.abort(), [enabled]);

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return;
    const plane = area.current;
    if (!plane) return;
    gesture.current?.abort();
    const button = event.currentTarget, rect = button.getBoundingClientRect();
    const { pointerId, clientX: startX, clientY: startY } = event;
    const offsetX = startX - rect.left, offsetY = startY - rect.top;
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    const end = () => controller.abort();
    let moved = false;
    let last: LauncherPosition | null = null;
    function finish() {
      if (last) {
        try { saveLauncherPosition(last); } catch { onSaveError(); }
      }
      end();
    }
    suppressClick.current = false;
    gesture.current = controller;
    // Fast movements can put the pointer over a different element before the next paint.
    // Observe the original pointer for the whole gesture, including the final release.
    const track = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (e.type === "pointercancel") { end(); return; }
      if (e.type === "pointermove" && !(e.buttons & 1)) { finish(); return; }
      moved ||= Math.hypot(e.clientX - startX, e.clientY - startY) >= dragThreshold;
      if (moved) {
        suppressClick.current = true;
        const { width, height } = button.getBoundingClientRect();
        const bounds = plane.getBoundingClientRect();
        last = {
          x: fraction(e.clientX - offsetX - bounds.left, bounds.width - width),
          y: fraction(e.clientY - offsetY - bounds.top, bounds.height - height),
        };
        if (e.type !== "pointerup") setPreview(last);
      }
      if (e.type === "pointerup") finish();
    };
    controller.signal.addEventListener("abort", () => {
      gesture.current = null;
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId);
      setPreview(null);
    }, { once: true });
    window.addEventListener("pointermove", track, options);
    window.addEventListener("pointerup", track, options);
    window.addEventListener("pointercancel", track, options);
    window.addEventListener("blur", finish, { signal: controller.signal });
    try { button.setPointerCapture(pointerId); } catch { /* Window listeners still own this gesture. */ }
  }
  const position = preview ?? saved;
  const style: CSSProperties | undefined = position ? {
    right: "auto", bottom: "auto",
    left: position.x * 100 + "%", top: position.y * 100 + "%",
    transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
  } : undefined;

  return {
    area, dragging: !!preview, style,
    handlers: {
      onPointerDown,
      onClickCapture: (event: MouseEvent<HTMLButtonElement>) => {
        if (suppressClick.current && event.detail > 0) { event.preventDefault(); event.stopPropagation(); }
        suppressClick.current = false;
      },
    },
  };
}
