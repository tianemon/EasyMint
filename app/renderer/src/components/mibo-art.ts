import { MINTBOT_NAP_STYLE, type MintBotStyle } from "@shared/mintbot";
import layout from "../assets/mibo/frames.json";

type OriginalMiBoStyle = Exclude<MintBotStyle, typeof MINTBOT_NAP_STYLE>;
const decoded = new Map<string, Promise<void>>();

export function loadMiboAtlas(url: string) {
  let pending = decoded.get(url);
  if (!pending) {
    const image = new Image();
    image.src = url;
    pending = image.decode().catch(error => { decoded.delete(url); throw error; });
    decoded.set(url, pending);
  }
  return pending;
}

export function miboLookDirection(bounds: DOMRect, eyeX: number, eyeY: number, event: PointerEvent, previous?: number) {
  const dx = event.clientX - bounds.left - bounds.width * eyeX / layout.cellWidth;
  const dy = event.clientY - bounds.top - bounds.height * eyeY / layout.cellHeight;
  if (Math.hypot(dx, dy) < bounds.height * .075) return undefined;
  const deg = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
  if (previous !== undefined && Math.abs((deg - previous + 540) % 360 - 180) < 14) return previous;
  return Math.round(deg / 22.5) % 16 * 22.5;
}

export const miboLookStepMs = 28;
export function miboLookStep(current: number | undefined, target: number | undefined) {
  if (current === undefined || target === undefined || current === target) return target;
  const difference = (target - current + 540) % 360 - 180;
  return (current + Math.sign(difference) * 22.5 + 360) % 360;
}

const images = import.meta.glob<string>("../assets/mibo/*.png", { eager: true, query: "?url", import: "default" });
// Eye center, portrait crop, and highest visible head pixel across idle, wave and look frames (192 × 208).
const faces = {
  maid: [96, 67, 112, 6], energy: [107, 62, 122, 6], overtime: [98, 64, 110, 6],
  builder: [96, 62, 104, 6], teacher: [98, 55, 100, 6], catgirl: [94, 79, 96, 30],
} as const satisfies Record<OriginalMiBoStyle, readonly [number, number, number, number]>;

export function miboArt(style: OriginalMiBoStyle) {
  const prefix = "../assets/mibo/" + (style === "maid" ? "mibo" : style);
  const [eyeX, eyeY, crop, crownY] = faces[style];
  return { atlas: images[prefix + "-atlas.png"]!, poster: images[prefix + "-idle.png"]!, eyeX, eyeY, crop, crownY };
}
