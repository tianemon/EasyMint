import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codegraphCandidates, codegraphEnvironment, codegraphInvocation } from "./codegraph-command";

vi.mock("node:fs", () => ({ default: { existsSync: vi.fn() } }));
const originalPlatform = process.platform;
const install = "C:\\Users\\Test User\\AppData\\Local\\codegraph\\current";
const launcher = `${install}\\bin\\codegraph.cmd`;
let files: Set<string>;
beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "win32" });
  vi.stubEnv("PATH", "C:\\Windows\\System32");
  vi.stubEnv("LOCALAPPDATA", "C:\\Users\\Test User\\AppData\\Local");
  vi.stubEnv("APPDATA", "C:\\Users\\Test User\\AppData\\Roaming");
  vi.stubEnv("CODEGRAPH_INSTALL_DIR", "");
  files = new Set([launcher, `${install}\\node.exe`, `${install}\\lib\\dist\\bin\\codegraph.js`]);
  vi.mocked(fs.existsSync).mockImplementation(value => files.has(String(value)));
});
afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform });
  vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks();
});

describe("CodeGraph launch for a manually configured MCP", () => {
  it("finds a newly installed standalone bundle with stale GUI PATH and uses its node", () => {
    expect(codegraphInvocation("codegraph", ["serve", "--mcp"], codegraphEnvironment())).toEqual({
      command: `${install}\\node.exe`, args: [`${install}\\lib\\dist\\bin\\codegraph.js`, "serve", "--mcp"],
    });
  });
  it("resolves an npm shim in a custom PATH directory with spaces", () => {
    const npm = "D:\\My Tools\\codegraph.cmd";
    files = new Set([npm, npm.slice(0, -4)]); vi.stubEnv("PATH", "D:\\My Tools");
    expect(codegraphInvocation("codegraph", [], codegraphEnvironment())).toEqual({
      command: npm, args: [], shellCommand: npm.slice(0, -4),
    });
  });
  it("reads the current install override on each launch", () => {
    const custom = "E:\\CodeGraph\\current\\bin\\codegraph.cmd";
    files.clear();
    expect(codegraphCandidates(codegraphEnvironment())).toEqual([]);
    files.add(custom);
    vi.stubEnv("CODEGRAPH_INSTALL_DIR", "E:\\CodeGraph");
    expect(codegraphInvocation("codegraph", ["serve", "--mcp"], codegraphEnvironment()).command).toBe(custom);
  });
  it("handles Windows Path casing without introducing undefined directories", () => {
    const env = codegraphEnvironment({ Path: `"${install}\\bin"` }, "win32");
    expect(env.Path).toBeUndefined(); expect(env.PATH).not.toContain("undefined");
    expect(codegraphCandidates(env, "win32")).toContain(launcher);
    expect(codegraphEnvironment({ Path: "C:\\host", PATH: "D:\\managed" }, "win32")).toEqual({ PATH: "D:\\managed" });
  });
  it("keeps Unix MCP launches as direct argv", () => {
    expect(codegraphInvocation("codegraph", ["serve", "--mcp"], {}, "darwin")).toEqual({
      command: "codegraph", args: ["serve", "--mcp"],
    });
  });
});
