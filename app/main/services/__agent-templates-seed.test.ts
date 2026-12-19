import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "em-template-config-")); vi.stubEnv("EASYMINT_HOME", root); vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
describe("packaged execution templates", () => {
  it("initializes the current scope even when old user configuration cannot be parsed", async () => {
    const file = path.join(root, "system-prompts.json");
    fs.writeFileSync(file, "{broken");
    const manager = await import("./system-prompt-manager");
    expect(manager.initializePromptConfigurationForStartup()).toContain("初始化未完成");
    expect(manager.getConversationConfig().main.nickname).toBe("Mint");
    const {prepareWorkScope} = await import("./agent-templates");
    expect(prepareWorkScope("project-work").template).toBeNull();
    expect(fs.readFileSync(file, "utf8")).toBe("{broken");
  });
  it("builds the current execution scope from the build without reading loose runtime resources", async () => {
    const paths = await import("../utils/paths");
    const externalResources = vi.spyOn(paths, "getResourcesDir").mockImplementation(() => { throw new Error("unexpected file read"); });
    try {
      const {prepareWorkScope} = await import("./agent-templates");
      const role = prepareWorkScope("project-work");
      expect(role.template).toBeNull();
      expect(role.prompt).toBe("");
      expect(externalResources).not.toHaveBeenCalled();
    } finally { externalResources.mockRestore(); }
  });
  it("ignores historical custom IDs and overrides without changing their stored bytes", async () => {
    const rows = [
      { id:"default-builder", prompt:"OLD_BUILDER" },
      { id:"builder", name:"Old alias", prompt:"OLD_ALIAS" },
      { id:"custom", name:"Historical", description:"Desc", prompt:"PRIVATE_TEXT" },
    ];
    const raw = JSON.stringify({version:2, main:{}, modes:[], templates:rows});
    const file = path.join(root,"system-prompts-v2.json");
    fs.writeFileSync(file, raw);
    fs.writeFileSync(path.join(root,"agent-templates.json"), JSON.stringify(rows));
    const {prepareWorkScope} = await import("./agent-templates");
    expect(prepareWorkScope("project-work").prompt).toBe("");
    expect(prepareWorkScope("web-research").prompt).toBe("");
    expect(fs.readFileSync(file,"utf8")).toBe(raw);
  });
});
