import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "em-template-config-")); vi.stubEnv("EASYMINT_HOME", root); vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
describe("packaged execution templates", () => {
  it("loads the catalog even when old user configuration cannot be parsed", async () => {
    const file = path.join(root, "system-prompts.json");
    fs.writeFileSync(file, "{broken");
    const manager = await import("./system-prompt-manager");
    expect(manager.initializePromptConfigurationForStartup()).toContain("初始化未完成");
    expect(manager.getConversationConfig().main.nickname).toBe("Mint");
    const {callableTemplates, prepareTemplate} = await import("./agent-templates");
    expect(prepareTemplate(callableTemplates("em"), "builder").template?.id).toBe("default-builder");
    expect(fs.readFileSync(file, "utf8")).toBe("{broken");
  });
  it("resolves current execution roles from the build without reading loose runtime resources", async () => {
    const paths = await import("../utils/paths");
    const externalResources = vi.spyOn(paths, "getResourcesDir").mockImplementation(() => { throw new Error("unexpected file read"); });
    try {
      const {callableTemplates, prepareTemplate} = await import("./agent-templates");
      const catalog = callableTemplates("em");
      for (const id of ["default-builder", "default-evaluator"]) {
        const role = prepareTemplate(catalog, id);
        expect(role.template?.id).toBe(id);
        expect(role.prompt.trim()).not.toBe("");
      }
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
    const {callableTemplates, prepareTemplate} = await import("./agent-templates");
    for (const caller of ["em","mintbot"] as const) {
      const catalog = callableTemplates(caller);
      const role = prepareTemplate(catalog, "builder");
      expect(role.template?.id).toBe("default-builder");
      expect(role.prompt).toContain("Builder");
      expect(role.prompt).not.toContain("OLD_");
      expect(prepareTemplate(catalog,"evaluator").template?.id).toBe("default-evaluator");
      for (const id of ["custom", "mint", "constructor", "toString"])
        expect(catalog.resolve({kind:"template",id})).toMatchObject({ok:false,code:"unavailable"});
    }
    expect(fs.readFileSync(file,"utf8")).toBe(raw);
  });
});
