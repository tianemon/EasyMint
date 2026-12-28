const fs = require("node:fs");

// Reply rules are individual lines. The inline-page instruction is one
// multi-line block, including its internal line break in the report.
exports.presentationRules = function presentationRules({ CHAT_REPLY_RULES, INLINE_PAGE_RULES }) {
  const parts = [...CHAT_REPLY_RULES.split(/\r?\n/), INLINE_PAGE_RULES.replaceAll("\r\n", "\n")];
  const lengths = parts.map(part => [...part].length);
  const blocks = parts.map(part => "\n" + part + "\n");
  return {
    expectedChars: lengths.reduce((sum, length) => sum + length, 0),
    measure(system) {
      const text = "\n" + system.replaceAll("\r\n", "\n") + "\n";
      const ruleCopies = blocks.map(block => {
        let count = 0;
        // Adjacent copies share a newline. Don't count substrings inside a longer line.
        for (let at = text.indexOf(block); at !== -1; at = text.indexOf(block, at + block.length - 1)) count++;
        return count;
      });
      const systemChars = ruleCopies.reduce((sum, count, i) => sum + count * lengths[i], 0);
      return { ruleCopies, systemChars };
    },
  };
};

exports.text = async function text({ page, send, outputs, counts, check }) {
  await send("ordinary");
  await send("steps");
  const steps = page.locator(".chat-messages ol").filter({ hasText: "选择项目资产" }).last();
  await steps.waitFor();
  check(
    "普通操作步骤在正文显示为列表",
    (await steps.locator("li").count()) === 3 &&
      (await page.locator(".em-diagram,.em-inline-page").count()) === 0 &&
      counts.get("steps") === 1,
  );
  await send("web");
  const href = "https://example.org/doc?lang=zh#links";
  const web = page.getByRole("link", { name: "链接规范", exact: true });
  check("网页蓝链保留查询和章节", (await web.getAttribute("href")) === href && !(await outputs()).length);
  await send("source");
  await page.locator("code").filter({ hasText: "<button>仅展示源码</button>" }).first().waitFor();
  check(
    "源码和图源示例按字面显示",
    (await page.locator("code").filter({ hasText: "Source-->Example" }).count()) > 0 &&
      !(await page.locator(".em-inline-page,.em-diagram").count()) &&
      !(await outputs()).length,
  );
};

exports.references = async function references({ page, app, send, outputs, existingReport, check }) {
  await send("reference");
  const external = page.getByRole("link", { name: "验收记录", exact: true });
  await external.waitFor();
  check(
    "JSON 绝对路径直接显示蓝链和悬停路径",
    (await external.getAttribute("title")) === existingReport &&
      (await external.locator(".em-asset-glyph svg path").count()) === 1 &&
      (await outputs()).length === 0,
  );
  const grantedPath = fs.realpathSync(existingReport);
  await app.evaluate(({ dialog }, file) => {
    globalThis.__openedFileRequests = 0;
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async (...args) => {
      const options = args.at(-1);
      if (options?.defaultPath !== file) return original.apply(dialog, args);
      globalThis.__openedFileRequests++;
      return { canceled: false, filePaths: [file] };
    };
  }, grantedPath);
  await external.click();
  const externalPreview = page.getByRole("complementary", { name: "文件预览" });
  const externalText = await externalPreview.frameLocator("iframe").locator("pre").innerText();
  check(
    "授权选择项目外文件后，打开正确的 JSON 内容",
    JSON.parse(externalText).status === "existing reference" &&
      (await app.evaluate(() => globalThis.__openedFileRequests)) === 1,
  );
  await externalPreview.getByRole("button", { name: "关闭文件预览" }).click();
  await page.getByRole("link", { name: "分页样例", exact: true }).click();
  const pdfReader = externalPreview.locator(".em-pdf-reader");
  await pdfReader.getByRole("button", { name: "下一页" }).click();
  await pdfReader.getByText("2 / 2", { exact: true }).waitFor();
  const pdfCanvas = pdfReader.locator("canvas");
  await pdfCanvas.waitFor();
  const canvasRect = await pdfCanvas.boundingBox();
  await page.mouse.move(canvasRect.x + 30, canvasRect.y + 50);
  await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, -180);
  } finally {
    await page.keyboard.up("Control");
  }
  await page.waitForFunction(() => {
    const content = document.querySelector(".em-pdf-reader .em-reading-content");
    return content && Number(getComputedStyle(content).zoom) > 1;
  });
  check("PDF 第二页可继续阅读并在内容区缩放", (await pdfCanvas.boundingBox()).width > canvasRect.width);
  await externalPreview.getByRole("button", { name: "关闭文件预览" }).click();
};
