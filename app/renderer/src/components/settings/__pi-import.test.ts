// Onboarding guards and static entry points. The interactive flow is tested in PiImportDialog.test.tsx.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PiImportCard, PiImportSection, envAutoAdvanceAllowed, manualSkipDropsAutoAdvance } from "./PiImport";

describe("Step 2 自动跳转门控（envAutoAdvanceAllowed）", () => {
  it("pi 检测未落定 → 不放行（先记账，等探测落定后重放）", () => {
    expect(envAutoAdvanceAllowed("pending", false)).toBe(false);
  });

  it("命中且未导入 → 不放行：跳过只由「下一步」或导入完成触发（不锁定）", () => {
    expect(envAutoAdvanceAllowed("hit", false)).toBe(false);
  });

  it("命中且已导入 → 放行（导入完成即进 Step 3 展示导入的供应商）", () => {
    expect(envAutoAdvanceAllowed("hit", true)).toBe(true);
  });

  it("未命中 → 放行：Step 2 保持纯过场原行为（大多数用户无感知）", () => {
    expect(envAutoAdvanceAllowed("miss", false)).toBe(true);
  });
});

describe("手动跳过后的自动跳转收敛（manualSkipDropsAutoAdvance）", () => {
  it("命中且未导入 → 收走：返回重挂走普通态，不再发被门控拦的 onReady", () => {
    expect(manualSkipDropsAutoAdvance("hit", false)).toBe(true);
  });

  it("未命中 / 已导入 / 探测未落定 → 保持既有语义（跳过不影响自动跳转）", () => {
    expect(manualSkipDropsAutoAdvance("miss", false)).toBe(false);
    expect(manualSkipDropsAutoAdvance("hit", true)).toBe(false);
    expect(manualSkipDropsAutoAdvance("pending", false)).toBe(false);
  });
});

describe("两个宿主的静态渲染", () => {
  it("引导页卡片：含检测结论、「导入 pi 配置」按钮与跳过指引（命中才由宿主渲染）", () => {
    const html = renderToStaticMarkup(createElement(PiImportCard, { onImported: () => {} }));
    expect(html).toContain("检测到本机 pi 配置");
    expect(html).toContain("导入 pi 配置");
    expect(html).toContain("下一步");
  });

  it("设置页小节：标题 + 手动「检测」按钮 + 说明（手动触发，不随挂载自动弹窗）", () => {
    const html = renderToStaticMarkup(createElement(PiImportSection));
    expect(html).toContain("原生 pi 配置");
    expect(html).toContain("一次性复制");
    expect(html).toContain(">检测<");
  });
});
