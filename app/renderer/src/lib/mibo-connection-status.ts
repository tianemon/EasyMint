import type { MiBoLinkStatus, MiBoRecovery } from "@shared/mibo-runtime";
import { uiText } from "./i18n";

export function miBoRecoveryText(recovery?: MiBoRecovery) {
  return recovery ? uiText("mintbot.linkRecovery." + recovery) : undefined;
}

export function miBoLinkText(link: MiBoLinkStatus, unconfigured = "mintbot.linkSetup") {
  if (link.paused) return uiText("mintbot.connectionPaused");
  if (link.state === "offline") return miBoRecoveryText(link.recovery) ?? uiText("mintbot.linkOffline");
  return uiText(link.state === "needs-model" ? "mintbot.linkNeedsModel" : unconfigured);
}
