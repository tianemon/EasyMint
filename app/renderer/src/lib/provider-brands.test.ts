import { expect, it } from "vitest";
import { providerSelectOptions } from "./provider-brands";
it("hides Google Ultra until the desktop runtime advertises its approved app provider", () => {
  expect(providerSelectOptions().some(option => option.value === "google-ai-ultra")).toBe(false);
  expect(providerSelectOptions(["google-ai-ultra"]).find(option => option.value === "google-ai-ultra")).toMatchObject({ label: "Google AI Ultra" });
});
