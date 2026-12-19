import { drawGlow, type GlowPreset, type GlowSize } from "./glow-draw";

/** Worker 全局作用域的最小类型：不引入 webworker lib，避免与 DOM lib 的全局声明重复冲突 */
interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
}
const scope = self as unknown as WorkerScope;

type InMsg =
  | { type: "attach"; id: number; preset: GlowPreset; canvas: OffscreenCanvas; colors: string[]; cssW: number; cssH: number; radius: number; dpr: number }
  | { type: "resume"; id: number; preset: GlowPreset; colors: string[]; cssW: number; cssH: number; radius: number; dpr: number }
  | { type: "resize"; id: number; cssW: number; cssH: number; radius: number; dpr: number }
  | { type: "colors"; id: number; colors: string[] }
  | { type: "pause"; id: number }
  | { type: "detach"; id: number };

// Tabs stay mounted. The embedded MiBo composer can also share this worker.
interface Surface {
  ctx: OffscreenCanvasRenderingContext2D;
  size: GlowSize;
  preset: GlowPreset;
  colors: string[];
  paused: boolean;
}
const surfaces = new Map<number, Surface>();
let timer: ReturnType<typeof setTimeout> | null = null;
const frameMs = 1000 / 60;

function drawable(s: Surface) {
  return !s.paused && s.size.cssW > 0 && s.size.cssH > 0;
}

function tick() {
  const now = performance.now();
  for (const surface of surfaces.values()) {
    if (!drawable(surface)) continue;
    const {ctx, preset, size, colors} = surface;
    drawGlow(ctx, preset, now, size, colors);
  }
  // Skip missed frames after throttling rather than replaying the backlog.
  timer = setTimeout(tick, Math.max(0, frameMs - (performance.now() - now)));
}

function syncLoop() {
  if (Array.from(surfaces.values()).some(drawable)) {
    if (timer === null) tick();
  } else if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function resize(surface: Surface, {cssW, cssH, radius, dpr}: GlowSize) {
  surface.size = {cssW, cssH, radius, dpr};
  const {ctx} = surface;
  const w = Math.max(1, Math.round(cssW * dpr));
  const h = Math.max(1, Math.round(cssH * dpr));
  if (ctx.canvas.width !== w) ctx.canvas.width = w;
  if (ctx.canvas.height !== h) ctx.canvas.height = h;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

scope.onmessage = (e: MessageEvent<InMsg>) => {
  const m = e.data;
  if (m.type === "attach") {
    const ctx = m.canvas.getContext("2d");
    if (!ctx) return;
    const surface: Surface = {ctx, preset: m.preset, colors: m.colors, size: m, paused: false};
    resize(surface, m);
    surfaces.set(m.id, surface);
  } else {
    const surface = surfaces.get(m.id);
    if (!surface) return;
    switch (m.type) {
      case "resume":
        surface.paused = false;
        surface.preset = m.preset;
        surface.colors = m.colors;
        resize(surface, m);
        break;
      case "resize": resize(surface, m); break;
      case "colors": surface.colors = m.colors; return;
      case "pause": surface.paused = true; break;
      case "detach": surfaces.delete(m.id); break;
    }
  }
  syncLoop();
};
