const assert = require("node:assert/strict");
const path = require("node:path");

exports.html = async function html({ page, send, outputs, check, counts, recordFiles, evidence, composerReference, wire, preview }) {
  await send("fileOnly");
  const fileOnly = (await outputs()).find((v) => v.filename === "handoff.html");
  assert(fileOnly, "Expected the HTML file in project outputs");
  const fileLink = page.locator('a[data-em-asset="' + fileOnly.assetId + '/1"]').first();
  await fileLink.waitFor();
  check(
    "同一份自包含原型只给文件链接时登记为卡片，聊天内没有嵌入页面",
    fileOnly.kind === "page" &&
      fileOnly.display === "card" &&
      !fileOnly.inlineOnly &&
      (await page.locator(".em-inline-page").count()) === 0 &&
      counts.get("fileOnly") === 2,
  );
  await send("temporary");
  check("临时正文 HTML 不进入列表", !(await outputs()).some((v) => v.filename === "transient.html"));
  await send("page");
  const html = (await outputs()).find((v) => v.filename === "prototype.html");
  check(
    "正文试用留一份快照，下载链接引用当前 HTML",
    html?.referenceOnly &&
      html.currentFile &&
      html.replyLinks?.[0] === "prototype.html" &&
      recordFiles(html).every((name) => !name.startsWith("content.")),
  );
  const live = page.locator('.em-inline-page iframe[title="下载原型"]');
  await page.locator(".chat-messages:visible").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await live.waitFor();
  await page.waitForTimeout(550);
  const control = live.contentFrame().getByRole("button", { name: "试用原型" });
  await live.scrollIntoViewIfNeeded();
  await live.screenshot({ path: path.join(evidence, "正文交互页面.png") });
  await control.focus();
  await control.press("Enter");
  await composerReference().waitFor();
  check(
    "正文交互也带入输入框，页面控件保留焦点",
    await live.evaluate((frame) => frame.ownerDocument.activeElement === frame),
  );
  await live
    .contentFrame()
    .locator("body")
    .evaluate(async () => {
      await window.openai.setWidgetState({
        modelContent: { selected: "AUTOMATIC_WIDGET" },
        privateContent: { hidden: "PRIVATE_ONLY" },
      });
    });
  await send("pageQuestion");
  const question = wire.find((x) => x.scenario === "pageQuestion");
  check(
    "交互页面的选中项只在下一条消息可见，私有状态留在本地",
    question.activeSelection && question.widget && !question.overwrittenWidget && !question.privateLeaked,
  );
  await send("afterPage");
  const afterInteraction = wire.find((x) => x.scenario === "afterPage");
  check(
    "点击预览页不会把历史 JSON 回填到后续无关消息",
    !afterInteraction.activeSelection &&
      !afterInteraction.widget &&
      afterInteraction.previousSelections === 0,
  );
  await live.scrollIntoViewIfNeeded();
  await live
    .contentFrame()
    .locator("body")
    .click({ position: { x: Math.round((await live.boundingBox()).width * 0.72), y: 18 } });
  check("点击 HTML 留白不产生引用", !(await composerReference().count()));
  await send("afterBlank");
  const afterBlank = wire.find((x) => x.scenario === "afterBlank");
  check(
    "空白点击后的请求不携带旧数据",
    !afterBlank.activeSelection && !afterBlank.widget && !afterBlank.overwrittenWidget,
  );
  await send("dependent");
  const fallback = page.locator(".em-asset-card").filter({ hasText: "dependent.html" });
  await fallback.waitFor();
  check(
    "有 srcset 外部依赖的页面出现完整文件入口",
    !(await page.locator('iframe.em-html-live[title="dependent.html"]').count()),
  );
  await fallback.getByRole("button", { name: "dependent.html", exact: false }).first().click();
  await preview.getByText(/页面使用了其他资源/).waitFor();
  await preview.getByRole("button", { name: "关闭文件预览" }).click();
};

exports.diagram = async function diagram({ page, send, check, counts, wire, evidence }) {
  await send("diagram");
  check(
    "直接 Mermaid 一次回复，无专门工具",
    counts.get("diagram") === 1 && wire.every((x) => x.tool !== "chat_asset"),
  );
  const diagram = page.locator(".em-diagram").last();
  await diagram.scrollIntoViewIfNeeded();
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".em-diagram img")].some((img) => img.complete && img.naturalWidth > 0),
  );
  check(
    "打包版绘制流程图，图面只提供两个悬浮操作",
    (await diagram.getByRole("button").count()) === 2 &&
      (await diagram.evaluate((el) => getComputedStyle(el).borderTopWidth)) === "0px",
  );
  await diagram.screenshot({ path: path.join(evidence, "正文流程图.png") });
};
