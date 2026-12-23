import { dotBackground, sampleDots, motionFor } from "../../../shared/image-dot-motion";

function drawDots(
  ctx: CanvasRenderingContext2D,
  motion: ReturnType<typeof motionFor>,
  seconds: number,
  portrait: boolean,
  scheme: keyof typeof dotBackground,
) {
  const scale = ctx.canvas.width / (portrait ? 180 : 320);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = dotBackground[scheme];
  ctx.fillRect(0, 0, portrait ? 180 : 320, portrait ? 320 : 180);
  sampleDots(
    motion,
    seconds,
    (x, y, r, color) => {
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(portrait ? y : x, portrait ? x : y, r, 0, Math.PI * 2);
      ctx.fill();
    },
    scheme,
  );
}

export function startImageDots(canvas: HTMLCanvasElement | null, id: string, portrait = false) {
  const ctx = canvas?.getContext("2d", { alpha: false });
  if (!ctx) return;
  const motion = motionFor(id);
  ctx.canvas.dataset.motion = motion;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  const start = performance.now();
  let frame = 0,
    last = -Infinity;
  const tick = (now: number) => {
    if (document.hidden) return;
    const scheme = document.documentElement.dataset.theme ?? (systemDark.matches ? "dark" : "light");
    const palette = scheme === "dark" ? "dark" : "light";
    if (reduced.matches) {
      drawDots(ctx, motion, 1.06, portrait, palette);
      return;
    }
    if (now - last >= 32) {
      drawDots(ctx, motion, (now - start) / 1000, portrait, palette);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  };
  const resume = () => {
    cancelAnimationFrame(frame);
    last = -Infinity;
    tick(performance.now());
  };
  const observer = new MutationObserver(resume);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  systemDark.addEventListener("change", resume);
  document.addEventListener("visibilitychange", resume);
  reduced.addEventListener("change", resume);
  resume();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    systemDark.removeEventListener("change", resume);
    document.removeEventListener("visibilitychange", resume);
    reduced.removeEventListener("change", resume);
  };
}
