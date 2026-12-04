import { WINDOWS_SANDBOX_ENABLED } from "../../../shared/windows-sandbox";

export function usesWindowsMxc(platform: string, mode = "standard"): boolean {
  return platform === "win32" && mode === "standard" && !WINDOWS_SANDBOX_ENABLED;
}
