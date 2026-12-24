import { library } from "../extensions/library/manifest";
import { ledger } from "../extensions/ledger/manifest";
import { notes } from "../extensions/notes/manifest";
import { journal } from "../extensions/journal/manifest";

// Static registration only. The host owns activation and permission checks.
export const miBoFeatures = [notes, journal, ledger, library] as const;
export type MiBoFeature = (typeof miBoFeatures)[number];
export type FeatureId = MiBoFeature["id"];
export type PaperSection = Extract<MiBoFeature, { surface: "paper" }>["id"];
export const featureIds = miBoFeatures.map((item) => item.id);
export const featureDefaults = Object.fromEntries(
  miBoFeatures.map((item) => [item.id, item.defaultEnabled]),
) as Record<FeatureId, boolean>;
export function featureState(enabled: (id: FeatureId) => boolean) {
  return Object.fromEntries(featureIds.map((id) => [id, enabled(id)])) as Record<FeatureId, boolean>;
}
