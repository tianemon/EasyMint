import fs from "node:fs";
import path from "node:path";
import {expect,it} from "vitest";

const skill = (name:string) => fs.readFileSync(path.resolve("resources/skills",name,"SKILL.md"),"utf8");

it("keeps project creation and maintenance independent of retired panel files", () => {
  const guide = skill("creation-guide"), techspec = skill("creation-flow-techspec");
  const simpleRow = guide.split("\n").find(line => /^\| 简单 \|/u.test(line));
  expect(simpleRow).toContain("需求文档");
  expect(guide).toContain("沿用现有文档和脚本，完成适用实现与验证");
  expect(techspec).toContain("提供实际可用的启动方法");
  for (const source of [guide,techspec,skill("creation-flow-features"),skill("creation-flow-prototype"),skill("dev-docs"),skill("easymint-guide")]) {
    expect(source).not.toMatch(/task\.json|run\.json|ui-sync|project-run|正式任务/u);
  }
});

it("preserves design decisions in prototype handoffs without requiring a retired agent template", () => {
  const prototype = skill("creation-flow-prototype"), guide = skill("creation-guide");
  expect(prototype).not.toContain("Mint-D");
  expect(prototype).not.toMatch(/default-builder|default-evaluator|省略 agent|协作模式不会自动复制/u);
  expect(prototype).toMatch(/设计职责、真实功能、平台、尺寸、方向、文件路径、已选规范与需验证的状态/u);
  expect(prototype).toMatch(/重新委派，携带已有决定/u);
  expect(guide).not.toContain("主提示词「任务执行」");
});

it("preserves prototype acceptance and missing development authorization after retiring the button", () => {
  const guide = skill("creation-guide"), prototype = skill("creation-flow-prototype"), techspec = skill("creation-flow-techspec");
  expect(guide).toMatch(/G3 UI 原型[\s\S]*G4 用户验收原型[\s\S]*G5 方案[\s\S]*G6 正式开发[\s\S]*G7 实际验证/u);
  expect(prototype).toContain("同意制作不等于看过成果后的验收");
  expect(prototype).toContain("不自动扩大为正式开发许可");
  expect(techspec).toContain("必要原型验收、重要取舍和环境前提满足后");
  expect(techspec).toContain("尚缺正式开发授权时，在对话中简短确认一次");
  expect(techspec).toContain("取消或未回应不当同意");
  expect([guide,prototype,techspec].join("\n")).not.toMatch(/show_confirm_dev|开发确认按钮/u);
});
