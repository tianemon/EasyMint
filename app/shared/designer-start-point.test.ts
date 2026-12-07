import { getPromptDefaults } from "../main/services/system-prompt-manager";
import { vi } from "vitest";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" } }));
const UI_DESIGN_PROMPT = getPromptDefaults().modes.find(item => item.id === "ui-design")!.prompt;
/**
 * 「设计起点由谁定」的契约锚定（2026-09-16）。
 *
 * UI 设计模式由主会话选定起点和品牌参考，再将已确认的选择写进委派任务。
 */
import { describe, it, expect } from "vitest";

import { DESIGNER_TEMPLATE_FILES } from "./designer-templates";

describe("设计起点契约", () => {
  it("主会话将选定的品牌一并写入委派任务", () => {
    expect(UI_DESIGN_PROMPT).toContain("委派时把品牌名一并写进 prompt");
  });

  it("UI 设计模式通过内置技能定位品牌资料", () => {
    expect(UI_DESIGN_PROMPT).toContain("available_skills");
    expect(UI_DESIGN_PROMPT).toContain("brands/<品牌>/DESIGN.md");
    expect(UI_DESIGN_PROMPT).not.toContain(".easymint/brand-tokens");
    expect(UI_DESIGN_PROMPT).not.toContain("74 个品牌");
  });

  it("主会话版给出清单 + 指定要求（含委派写法）", () => {
    for (const f of DESIGNER_TEMPLATE_FILES) {
      expect(UI_DESIGN_PROMPT).toContain(f);
    }
    expect(UI_DESIGN_PROMPT).toContain("你负责指定");
    expect(UI_DESIGN_PROMPT).toContain("必须写进子任务的 prompt");
  });
});
