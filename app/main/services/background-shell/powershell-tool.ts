import { createEnhancedShellTool, type EnhancedBashOptions } from "./tool";

export function createEnhancedPowerShellTool(cwd: string, options?: EnhancedBashOptions) {
  return createEnhancedShellTool(cwd, "powershell", options);
}
