import type { MintBotStyle } from "@shared/mintbot";

const images = import.meta.glob<string>("../assets/mibo/*.png", { eager: true, query: "?url", import: "default" });
// Eye midpoints in the first 192 × 208 frame. Hair, hats and ears change the portrait crop.
const faces = {
  maid: [96, 67, 112], energy: [107, 62, 122], overtime: [98, 64, 110],
  builder: [96, 62, 104], teacher: [98, 55, 100], catgirl: [94, 79, 96],
} as const satisfies Record<MintBotStyle, readonly [number, number, number]>;

export function miboArt(style: MintBotStyle) {
  const prefix = "../assets/mibo/" + (style === "maid" ? "mibo" : style);
  const [eyeX, eyeY, crop] = faces[style];
  return { atlas: images[prefix + "-atlas.png"]!, poster: images[prefix + "-idle.png"]!, eyeX, eyeY, crop };
}
