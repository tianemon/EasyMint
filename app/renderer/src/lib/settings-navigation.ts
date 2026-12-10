/** A route in this renderer only. Settings navigation must never open another window
 * or broadcast a UI action to other clients of the same MiBo host. */
export type MiBoSettingsSection = "general" | "glow" | "host" | "models" | "voice" | "devices";
export type MiBoSettingsDestination = { section?: MiBoSettingsSection; chooseStyle?: boolean };
const eventName = "em:open-mibo-settings";

export function openMiBoSettings(section?: MiBoSettingsSection, chooseStyle = false): void {
  window.dispatchEvent(new CustomEvent<MiBoSettingsDestination>(eventName, { detail: { section, chooseStyle } }));
}

export function onOpenMiBoSettings(open: (destination: MiBoSettingsDestination) => void): () => void {
  const handle = (event: Event) => open((event as CustomEvent<MiBoSettingsDestination>).detail);
  window.addEventListener(eventName, handle);
  return () => window.removeEventListener(eventName, handle);
}
