export const paperLooks = ["classic", "mono", "cream", "air"] as const;
export const paperModes = ["auto", "light", "dark"] as const;
export type PaperLook = (typeof paperLooks)[number];
export type PaperAppearance = { look: PaperLook; mode: (typeof paperModes)[number] };
export const paperAppearanceKey = "mibo.paper.appearance.v1";

export function readPaperAppearance(input: unknown): PaperAppearance {
  try {
    const value = typeof input === "string" ? JSON.parse(input) : input;
    if (value && paperLooks.includes(value.look) && paperModes.includes(value.mode))
      return { look: value.look, mode: value.mode };
  } catch {
    /* A preference from another version can be ignored. */
  }
  return { look: "classic", mode: "auto" };
}
