import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { getResourcesDir } from "../utils/paths";

export function windowsToolchainAt(root: string) {
  const nodeDir = path.join(root, "node");
  const gitDir = path.join(root, "git", "cmd");
  return {
    root,
    node: path.join(nodeDir, "node.exe"),
    npm: path.join(nodeDir, "npm.cmd"),
    npmCli: path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    playwrightMcp: path.join(root, "playwright-mcp", "node_modules", "@playwright", "mcp", "cli.js"),
    git: path.join(gitDir, "git.exe"),
    pathEntries: [nodeDir, gitDir],
  };
}

export function bundledWindowsToolchain(): ReturnType<typeof windowsToolchainAt> | undefined {
  if (process.platform !== "win32") return undefined;
  const root = app.isPackaged ? path.join(getResourcesDir(), "windows-runtime")
    : path.resolve(getResourcesDir(), "..", "temp", "runtime-resources", "windows", process.arch, "toolchain");
  // Dev can still use the host's tools before beforePack has staged the Windows distribution.
  if (!app.isPackaged && !fs.existsSync(path.join(root, "manifest.json"))) return undefined;
  return windowsToolchainAt(root);
}

export function windowsToolchainEnvironment(env: NodeJS.ProcessEnv, tools = bundledWindowsToolchain()): NodeJS.ProcessEnv {
  const result = { ...env };
  const previous = env.PATH ?? Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1];
  for (const name of Object.keys(result)) {
    if (name.toUpperCase() === "PATH" || (tools && name.toUpperCase() === "GIT_EXEC_PATH")) delete result[name];
  }
  const seen = new Set<string>();
  result.PATH = [...(tools?.pathEntries ?? []), ...(previous?.split(";") ?? [])]
    .filter(dir => {
      const key = dir.toLowerCase();
      if (!dir || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).join(";");
  return result;
}
