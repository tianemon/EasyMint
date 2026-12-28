const path = require("node:path");

exports.word = async function word({ page, app, send, outputs, wordName, check, counts, preview, sessionMenu, menu, evidence }) {
  await send("word");
  const word = (await outputs()).find((v) => v.filename === wordName);
  check(
    "终端生成的 Word 用普通文件链接交付",
    word?.kind === "document" && word.version === 1 && counts.get("word") === 2,
  );
  await page.locator('a[data-em-asset="' + word.assetId + '/1"]').click();
  await preview.frameLocator("iframe").locator("section.docx").first().waitFor();
  check(
    "Word 预览没有文件操作和缩放按钮",
    !(await preview.locator(".em-asset-panel-body button").count()),
  );
  await sessionMenu(/交付 Word 文件/);
  check(
    "文件操作集中在产出右键菜单",
    (await menu("在聊天中引用").isVisible()) && (await menu("定位来源").isVisible()),
  );
  await app.evaluate(({ shell }) => {
    const original = shell.openPath;
    globalThis.readerOpenResult = new Promise((resolve) => {
      shell.openPath = async (filename) => {
        shell.openPath = original;
        resolve(filename);
        return "";
      };
    });
  });
  await menu(/^(用默认应用打开|在.*中打开)$/).click();
  const opened = await app.evaluate(() =>
    Promise.race([
      globalThis.readerOpenResult,
      new Promise((resolve) => setTimeout(() => resolve(""), 2500)),
    ]),
  );
  check("右键打开将当前文件交给系统默认应用", path.basename(opened) === wordName);
  await page.getByRole("button", { name: "收起会话产出", exact: true }).click();
  async function fittedWordMargins() {
    const result = await page.waitForFunction(() => {
      const panel = document.querySelector("#em-asset-preview");
      const frame = panel?.querySelector("iframe.em-word-frame");
      const viewport = frame?.contentDocument?.documentElement;
      const paper = viewport?.querySelector("section.docx");
      if (!paper || !viewport) return false;
      const pane = panel.getBoundingClientRect(),
        inner = frame.getBoundingClientRect(),
        rect = paper.getBoundingClientRect();
      const left = inner.left + rect.left - pane.left;
      const scrollbar = inner.width - viewport.clientWidth;
      const right = pane.right - (inner.left + rect.right) - scrollbar;
      if (
        left < 0 ||
        left > 8 ||
        right < 0 ||
        right > 8 ||
        viewport.scrollWidth > viewport.clientWidth + 1
      )
        return false;
      return { width: pane.width, left, right, scrollbar };
    });
    return result.jsonValue();
  }
  const defaultMargins = await fittedWordMargins();
  await preview.screenshot({ path: path.join(evidence, "文件阅读栏.png") });
  const resize = preview.getByRole("separator");
  await resize.press("Home");
  const narrowMargins = await fittedWordMargins();
  check("Word 在默认及最窄栏宽都贴边适配", defaultMargins.width > narrowMargins.width);
  check(
    "最窄预览栏内长标题按一行省略",
    await preview
      .getByRole("heading", { name: wordName })
      .evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).whiteSpace === "nowrap"),
  );
  await resize.dblclick();
  await fittedWordMargins();
  const wordFrame = preview.locator("iframe.em-word-frame");
  const wordSize = () =>
    wordFrame.evaluate(
      (frame) => frame.contentDocument.querySelector("section.docx").getBoundingClientRect().width,
    );
  const initialSize = await wordSize();
  const frameBox = await wordFrame.boundingBox();
  const point = {
    x: Math.round(frameBox.x + frameBox.width / 2),
    y: Math.round(frameBox.y + frameBox.height / 3),
  };
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, 180);
  check("普通滚轮只用于阅读滚动", Math.abs((await wordSize()) - initialSize) < 1);
  const mainWidth = await page.evaluate(() => window.innerWidth);
  await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, -180);
  } finally {
    await page.keyboard.up("Control");
  }
  for (let attempt = 0; attempt < 25 && (await wordSize()) <= initialSize * 1.15; attempt++)
    await page.waitForTimeout(50);
  const zoomedSize = await wordSize();
  check(
    "Ctrl 加滚轮只放大 Word 阅读内容",
    zoomedSize > initialSize * 1.15 && (await page.evaluate(() => window.innerWidth)) === mainWidth,
  );
  const gestures = await page.context().newCDPSession(page);
  try {
    await gestures.send("Input.synthesizePinchGesture", {
      ...point,
      scaleFactor: 0.72,
      relativeSpeed: 800,
      gestureSourceType: "mouse",
    });
  } finally {
    await gestures.detach();
  }
  check("Chromium 触摸板捏合事件缩小 Word 阅读内容", (await wordSize()) < zoomedSize * 0.94);
  await preview.getByRole("button", { name: "关闭文件预览" }).click();
  return { default: defaultMargins, narrow: narrowMargins };
};
