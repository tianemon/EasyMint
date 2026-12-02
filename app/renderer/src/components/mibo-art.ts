import type { MintBotStyle } from "@shared/mintbot";

const images = import.meta.glob<string>("../assets/mibo/*.png", { eager: true, query: "?url", import: "default" });
// Eye center, portrait crop, and highest visible head pixel across idle, wave and look frames (192 × 208).
const faces = {
  maid: [96, 67, 112, 6], energy: [107, 62, 122, 6], overtime: [98, 64, 110, 6],
  builder: [96, 62, 104, 6], teacher: [98, 55, 100, 6], catgirl: [94, 79, 96, 30],
} as const satisfies Record<MintBotStyle, readonly [number, number, number, number]>;

export function miboArt(style: MintBotStyle) {
  const prefix = "../assets/mibo/" + (style === "maid" ? "mibo" : style);
  const [eyeX, eyeY, crop, crownY] = faces[style];
  return { atlas: images[prefix + "-atlas.png"]!, poster: images[prefix + "-idle.png"]!, eyeX, eyeY, crop, crownY };
}
