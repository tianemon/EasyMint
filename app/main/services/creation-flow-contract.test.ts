import fs from "node:fs";
import path from "node:path";
import {expect,it} from "vitest";

const skill = (name:string) => fs.readFileSync(path.resolve("resources/skills",name,"SKILL.md"),"utf8");

it("keeps project creation and maintenance independent of retired panel files", () => {
  const guide = skill("creation-guide"), techspec = skill("creation-flow-techspec");
  expect(guide).toContain("重新做其中一块");
  expect(techspec).toContain("提供实际可用的启动方法");
  for (const source of [guide,techspec,skill("creation-flow-features"),skill("creation-flow-prototype"),skill("dev-docs")]) {
    expect(source).not.toMatch(/task\.json|run\.json|ui-sync|project-run|正式任务/u);
  }
});

it("preserves design decisions in prototype handoffs without requiring a retired agent template", () => {
  const prototype = skill("creation-flow-prototype"), guide = skill("creation-guide");
  expect(prototype).not.toContain("Mint-D");
  expect(prototype).not.toMatch(/default-builder|default-evaluator|省略 agent|协作模式不会自动复制/u);
  expect(prototype).toMatch(/设计职责、真实功能、平台、尺寸、方向、文件路径、已选规范与需验证的状态/u);
  expect(prototype).toMatch(/跳过原型做成品/u);
  expect(guide).not.toContain("主提示词「任务执行」");
});

it("offers reversible experiments without a prescribed route or extra approval", () => {
  const texts = ["guide","flow-intent","flow-features","flow-prototype","flow-techspec","flow-cost"].map(id => skill("creation-" + id));
  expect(texts.join("\n")).not.toMatch(/Gate|判档|正式开发许可|show_confirm_dev|必须先|开发确认按钮/u);
  expect(skill("creation-flow-prototype")).toContain("不代表用户已经验收");
  expect(skill("creation-flow-techspec")).toContain("新的付费、对外发布或破坏性操作需要相应授权");
});
