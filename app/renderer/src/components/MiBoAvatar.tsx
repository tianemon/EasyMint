import { useEffect, useRef, useState } from "react";
import atlasUrl from "../assets/mibo/mibo-atlas.png?url";
import posterUrl from "../assets/mibo/mibo-idle.png?url";
import layout from "../assets/mibo/frames.json";

type Frame = typeof layout.cells[number];
const frames = (state: string) => layout.cells.filter(cell => cell.state === state).sort((a, b) => a.column - b.column);
const idle = frames("idle"), wave = frames("waving");
const looks = new Map(frames("look").map(cell => [cell.angleDegrees, cell]));
const blinkMs = [3000, 42, 38, 45, 55, 65];
let atlas: Promise<void> | undefined;
function loadAtlas() {
  if (!atlas) {
    const image = new Image();
    image.src = atlasUrl;
    atlas = image.decode().catch(error => { atlas = undefined; throw error; });
  }
  return atlas;
}

/** Static chat portraits share a fixed head crop. Only the launcher runs an animation. */
export function MiBoAvatar({ size, companion = false }: { size: number; companion?: boolean }) {
  if (companion) return <Companion size={size} />;
  const scale = size / 112;
  return <span aria-hidden="true" className="mintbot-avatar" style={{ width: size, height: size,
    backgroundImage: `url("${posterUrl}")`, backgroundRepeat: "no-repeat",
    backgroundSize: `${layout.cellWidth * scale}px ${layout.cellHeight * scale}px`, backgroundPosition: `${-40 * scale}px 0`,
  }} />;
}

function Companion({ size }: { size: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [frame, setFrame] = useState<Frame>();
  useEffect(() => {
    const element = ref.current!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let active = true, ready = false, waving = false;
    let direction: number | undefined, timer: number | undefined;
    const playing = () => active && ready && !document.hidden && !motion.matches;
    const stop = () => window.clearTimeout(timer);
    function rest(index = 0) {
      stop();
      waving = false;
      if (!playing()) { setFrame(undefined); return; }
      if (direction !== undefined) { setFrame(looks.get(direction)); return; }
      setFrame(idle[index]);
      timer = window.setTimeout(() => rest((index + 1) % idle.length), blinkMs[index]);
    }
    function greet(index = 0) {
      stop();
      if (!playing() || index >= wave.length) { rest(); return; }
      waving = true;
      setFrame(wave[index]);
      timer = window.setTimeout(() => greet(index + 1), 140);
    }
    function move(event: PointerEvent) {
      if (!playing() || event.pointerType === "touch") return;
      const bounds = element.getBoundingClientRect();
      const dx = event.clientX - bounds.left - bounds.width / 2, dy = event.clientY - bounds.top - bounds.height / 2;
      const deg = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
      const next = Math.hypot(dx, dy) < size * .09 ? undefined : Math.round(deg / 22.5) % 16 * 22.5;
      if (next === direction || (next !== undefined && direction !== undefined && Math.abs((deg - direction + 540) % 360 - 180) < 14)) return;
      direction = next;
      if (!waving) rest();
    }
    function enter(event: PointerEvent) {
      if (!playing() || event.pointerType === "touch") return;
      move(event);
      greet();
    }
    const leave = () => { direction = undefined; rest(); };
    const sync = () => {
      leave();
      if (!ready && !document.hidden && !motion.matches) {
        void loadAtlas().then(() => { if (active && !ready) { ready = true; rest(); } }, () => {});
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    return () => {
      active = false; stop();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
    };
  }, [size]);
  const scale = size / layout.cellHeight;
  return <span ref={ref} className="mibo-companion" aria-hidden="true" style={{
    width: layout.cellWidth * scale, height: size,
    backgroundImage: `url("${frame ? atlasUrl : posterUrl}")`, backgroundRepeat: "no-repeat",
    backgroundSize: frame ? `${layout.width * scale}px ${layout.height * scale}px` : "100% 100%",
    backgroundPosition: frame ? `${-frame.x * scale}px ${-frame.y * scale}px` : "0 0",
  }} />;
}
