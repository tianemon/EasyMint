import type { StylePreset } from "./presets";

export const STYLE_PALETTES = ["default", "mono", "coral", "green", "violet"] as const;
export const STYLE_EFFECTS = ["subtle", "standard"] as const;
export type StylePalette = (typeof STYLE_PALETTES)[number];
export type StyleEffect = (typeof STYLE_EFFECTS)[number];
export interface StyleAppearance {
  palette: StylePalette;
  effect: StyleEffect;
}
export const DEFAULT_APPEARANCE: StyleAppearance = { palette: "default", effect: "standard" };

/** Use the same initial variant in the project creator and an exported preset. */
export function defaultStyleEffect(id: string): StyleEffect {
  return id === "liquid-glass" ? "subtle" : DEFAULT_APPEARANCE.effect;
}

// Existing documents keep their serialized "standard"/"subtle" keys. A new
// project only offers two choices when there are two distinct presentations.
const VARIANTS = {
  tech: {
    standard: "Hologram uses cyan dots, a translucent atmosphere and suspended orbital rings.",
    subtle: "Neon uses illuminated cyan and pink coastlines, amber packets and a violet perspective grid.",
  },
  dark: {
    standard: "Place horizontal waveforms on a shared time axis with transport below.",
    subtle: "Use a mixer with independent vertical channel faders, meters and a shared output section.",
  },
  neumorphism: {
    standard: "Use a silver control surface with cool blue scale markings.",
    subtle: "Use a graphite surface with warm amber position markers. Preserve the same light direction.",
  },
  business: {
    standard: "Organize work in one aligned table with a filterable summary.",
    subtle: "Group work by status in side-by-side columns. Stack those groups on phones.",
  },
  "liquid-glass": {
    standard: "Frosted uses a fixed frost layer at 50% opacity over the same transparent lens.",
    subtle:
      "Clear keeps the frost layer at 0% opacity. Preserve the original optical pixels and change only foreground contrast over content.",
  },
  claymorphism: {
    standard: "Use a warm sculpted planter and growing flowers as the progress illustration.",
    subtle: "Use a floating meadow, sculpted fruit trees and soft clouds. Growth follows task completion.",
  },
  glass: {
    standard: "Use a tinted panel with light ink on a dusk landscape.",
    subtle: "Use daylight, a pale translucent panel and deep blue ink on a coastal landscape.",
  },
  bento: {
    standard: "Balance a short timer tile with the weekly planner and several smaller tiles.",
    subtle: "Lead with a large mint focus tile and a graduated countdown. Keep the checklist adjacent.",
  },
  skeuomorphism: {
    standard: "Combine an ivory paper leaf with a warm margin and small brass rings.",
    subtle: "Combine a dark tactile spine, a light leaf and silver hardware.",
  },
  editorial: {
    standard: "Give the lead image and headline separate columns.",
    subtle: "Use a full-bleed photographic cover with the masthead and title on the image. Keep articles on paper.",
  },
  luxury: {
    standard: "Use a warm gallery, a square image and a quiet object label.",
    subtle: "Place the full-colour work inside an illuminated arch, with charcoal walls and the label to the left.",
  },
  retro: {
    standard: "Use a yellow vinyl print with dense grooves and condensed lettering.",
    subtle: "Build a cropped geometric print from vermilion, ochre, blue and ink blocks.",
  },
} as const satisfies Partial<Record<StylePreset["id"], Record<StyleEffect, string>>>;

export function availableStyleEffects(id: string): readonly StyleEffect[] {
  if (!Object.hasOwn(VARIANTS, id)) return ["standard"];
  return defaultStyleEffect(id) === "subtle" ? STYLE_EFFECTS : ["standard", "subtle"];
}
export function styleEffectGuidance(id: string, effect: StyleEffect): string | undefined {
  return Object.hasOwn(VARIANTS, id) ? VARIANTS[id as keyof typeof VARIANTS][effect] : undefined;
}
