export type DesktopAppIconIssue = "window" | "shortcuts" | "commonStart" | "commonStartDesktopApplied" | "save";

export type DesktopAppIconPreference = { legacy: boolean; dark: boolean };
export type DesktopAppIconChange = Partial<DesktopAppIconPreference>;
export type DesktopAppIconState =
  | { supported: false }
  | ({ supported: true; platform: "mac" | "windows" | "linux"; issue?: DesktopAppIconIssue } & DesktopAppIconPreference);
