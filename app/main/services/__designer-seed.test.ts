import { afterEach, describe, it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));

describe("ensureDesignerTemplates", () => {
  const roots: string[] = [];
  const newProject = (): string => { const root = mkdtempSync(path.join(os.tmpdir(), "em-designer-seed-")); roots.push(root); return root; };
  afterEach(()=>{ for (const root of roots.splice(0)) rmSync(root,{recursive:true,force:true}); });

  it("模板从安装目录按需读，打开设计模式不创建 .easymint", async () => {
    const { ensureDesignerTemplates } = await import("./designer-seed");
    const { DESIGNER_TEMPLATE_FILES } = await import("../../shared/designer-templates");
    const {getPromptDefaults} = await import("./system-prompt-manager");
    const prompt = getPromptDefaults().modes.find(m=>m.id==='ui-design')!.prompt;
    expect(prompt).toContain(path.resolve('resources/designer-templates'));
    const project = newProject();

    ensureDesignerTemplates(project);

    for (const f of DESIGNER_TEMPLATE_FILES) {
      const p = path.join(project, ".easymint", "templates", f);
      expect(existsSync(p)).toBe(false);
      expect(readFileSync(path.resolve("resources/designer-templates",f),"utf8")).toContain("<");
    }
    // 反向锚定：品牌库已改为内置 skill，项目里重新出现这个目录就是回退
    expect(existsSync(path.join(project, ".easymint", "brand-tokens"))).toBe(false);
    expect(existsSync(path.join(project, ".easymint"))).toBe(false);
  });

  it("重复调用是幂等的，且不覆盖项目里已存在的模板（用户改过的要留住）", async () => {
    const { ensureDesignerTemplates } = await import("./designer-seed");
    const project = newProject();
    const dest = path.join(project, ".easymint", "templates");
    mkdirSync(dest, { recursive: true });
    writeFileSync(path.join(dest, "template-landing.html"), "<!-- 用户改过的 -->", "utf-8");

    ensureDesignerTemplates(project);
    ensureDesignerTemplates(project);

    expect(readFileSync(path.join(dest, "template-landing.html"), "utf-8")).toBe("<!-- 用户改过的 -->");
    // 不补写未选择的资源
    expect(existsSync(path.join(dest, "template-dashboard.html"))).toBe(false);
  });

  it("项目路径为空/异常也不抛（播种失败不该拦住设计任务）", async () => {
    const { ensureDesignerTemplates } = await import("./designer-seed");
    expect(() => ensureDesignerTemplates("\u0000bad\u0000path")).not.toThrow();
  });
});

it.skipIf(process.platform === "win32")("never follows or writes an existing linked legacy template directory", async () => {
  const fs = await import("node:fs");
  const { ensureDesignerTemplates } = await import("./designer-seed");
  const root = mkdtempSync(path.join(os.tmpdir(),"em-seed-boundary-"));
  const project = path.join(root,"project"), shared = path.join(root,"shared");
  try {
    mkdirSync(path.join(project,".easymint"),{recursive:true});mkdirSync(shared);
    fs.symlinkSync(shared,path.join(project,".easymint","templates"));
    expect(()=>ensureDesignerTemplates(project)).not.toThrow();
    expect(fs.readdirSync(shared)).toEqual([]);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
