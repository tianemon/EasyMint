const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

exports.restore = async function restore({
  app, page, send, check, wire, menu, root, composerReference, outputs, reportFilename,
  reportPath, assetFolder, evidence, readCompleted, saved,
}) {
  const { original, latest, archiveBytes, archivedId } = saved;
  const archivedVersions = () =>
    page.evaluate(([root, id]) => window.electronAPI.assets.versions(root, id), [root, archivedId]);
  await send("scope");
  const secondSession = await page.evaluate(() => window.__wire.at(-1).sessionId);
  assert(
    secondSession && secondSession !== original.sessionId,
    "Expected an independent restored-window chat",
  );
  const requestCount = wire.length;
  await page.getByRole("button", { name: "会话产出", exact: true }).click();
  const drawer = page.getByRole("complementary", { name: "会话产出", exact: true });
  await drawer.getByText("没有匹配的产出", { exact: true }).waitFor();
  check("另一个会话的产出列表为空", (await drawer.locator("li").count()) === 0);
  await drawer.getByRole("button", { name: "收起会话产出" }).click();
  await page.getByRole("button", { name: "文件", exact: true }).first().click();
  await page.getByRole("button", { name: "项目资产", exact: true }).click();
  const library = page.locator(".sidebar .em-asset-list");
  await library.getByRole("button", { name: "文档", exact: true }).click();
  const currentRow = () =>
    library.getByRole("button", { name: /交付报告/ }).filter({ hasNotText: / · V\d+ · / });
  await currentRow().click();
  const reader = page.getByRole("complementary", { name: "文件预览" });
  const body = reader.frameLocator("iframe").locator("pre");
  check("重启后从项目列表打开当前文件", JSON.parse(await body.innerText()).version === 2);
  const archivedRow = () => library.getByRole("button", { name: /交付报告.*V2/ });
  await app.evaluate(({ ipcMain }) => {
    const table = ipcMain._invokeHandlers;
    const handler = table.get("assets:openers");
    globalThis.reviewOpeners = handler;
    globalThis.openersResolved = false;
    table.set("assets:openers", async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
      const result = await handler(...args);
      globalThis.openersResolved = true;
      return result;
    });
  });
  try {
    await archivedRow().click({ button: "right" });
    await menu("打开方式…").focus();
    await menu("版本历史").waitFor();
    check(
      "系统应用查询延迟时版本历史独立到达，菜单焦点保持在同一动作",
      !(await app.evaluate(() => globalThis.openersResolved)) &&
        (await page.evaluate(() => document.activeElement.textContent)) === "打开方式…",
    );
    await page.keyboard.press("Escape");
  } finally {
    await app.evaluate(({ ipcMain }) =>
      ipcMain._invokeHandlers.set("assets:openers", globalThis.reviewOpeners),
    );
  }
  async function versionMenu(version) {
    await archivedRow().click({ button: "right" });
    await menu("版本历史").click();
    await menu(version).click();
  }
  await versionMenu("V1");
  await menu("保存当前文件为新版").click();
  await page.getByText("已有更新的留档，请从最新版继续", { exact: true }).waitFor();
  check(
    "尝试从旧版续档时界面提示冲突，V1 和 V2 保持有效",
    (await archivedVersions()).map((v) => v.version).join(",") === "2,1" && wire.length === requestCount,
  );
  await versionMenu("V1");
  await menu("预览文件").click();
  await reader
    .frameLocator("iframe")
    .getByText(/"version": 1/)
    .first()
    .waitFor();
  check("项目列表能切回旧快照", JSON.parse(await body.innerText()).version === 1);
  await versionMenu("V1");
  // Read the indicator when it appears, before the temporary location cue fades.
  const location = page.waitForFunction((versionRef) => {
    const marker = document.querySelector(".msg-conclusion[data-chat-located]");
    if (
      !marker ||
      !Array.from(marker.querySelectorAll("a[data-em-asset]")).some(
        (link) => link.getAttribute("data-em-asset") === versionRef,
      )
    )
      return false;
    const style = getComputedStyle(marker, "::before");
    return style.position === "absolute" && style.width === "2px" && Number(style.opacity) > 0;
  }, original.assetId + "/1");
  void location.catch(() => {});
  await menu("定位来源").click();
  check("定位标记只贴在交付正文，不覆盖整行", !!(await location));
  // A virtual row may be replaced during layout. Check the link a user can actually hit.
  await page.waitForFunction(async (versionRef) => {
    const onScreen = () =>
      Array.from(document.querySelectorAll("a[data-em-asset]")).some((link) => {
        if (link.getAttribute("data-em-asset") !== versionRef) return false;
        const pane = link.closest(".chat-messages");
        if (!pane) return false;
        const area = pane.getBoundingClientRect(),
          box = link.getBoundingClientRect();
        return (
          box.height > 0 &&
          box.top >= area.top &&
          box.bottom <= area.bottom &&
          link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        );
      });
    if (!onScreen()) return false;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return onScreen();
  }, original.assetId + "/1");
  check("从另一个会话返回 V1 对应的交付消息，浏览全程无模型请求", wire.length === requestCount);
  if (!(await library.isVisible())) {
    await page.getByRole("button", { name: "文件", exact: true }).first().click();
    if (!(await library.isVisible()))
      await page.getByRole("button", { name: "项目资产", exact: true }).click();
  }
  await library.getByRole("button", { name: "页面", exact: true }).click();
  await library.getByRole("button", { name: /下载原型/ }).click({ button: "right" });
  await menu("定位来源").click();
  const reopened = page
    .locator('.chat-messages:visible .em-inline-page iframe[title="下载原型"]')
    .last()
    .contentFrame();
  await reopened.getByRole("button", { name: "试用原型" }).waitFor();
  const restored = await reopened.locator("body").evaluate(() => window.openai.widgetState);
  check(
    "重启后原消息恢复同一交互页面及它的公开和私有选项",
    restored?.modelContent?.selected === "AUTOMATIC_WIDGET" &&
      restored?.privateContent?.hidden === "PRIVATE_ONLY" &&
      wire.length === requestCount,
  );
  await library.getByRole("button", { name: "文档", exact: true }).click();
  const activeTitle = await page.locator(".chat-session-title").innerText();
  await versionMenu("V1");
  await menu("在聊天中引用").click();
  await composerReference().waitFor();
  const draft = page.locator("[data-chat-active] .input-card textarea");
  await draft.fill("保留草稿和旧版引用");
  await page.getByRole("button", { name: "返回会话列表", exact: true }).click();
  const history = page.locator(".sb-session-history");
  await history.locator(".session-item.active").waitFor();
  await history.locator(".session-item:not(.active)").first().click();
  await composerReference().waitFor({ state: "detached" });
  await history.getByText(activeTitle, { exact: true }).click();
  await composerReference().waitFor();
  check(
    "切会话再返回，草稿和已选旧版引用一起恢复",
    (await draft.inputValue()) === "保留草稿和旧版引用" &&
      (await composerReference().getAttribute("title")).endsWith("V1"),
  );
  await send("readArchive");
  check(
    "引用 V1 时通过原有 read 读取冻结正文",
    readCompleted() &&
      wire
        .filter((x) => x.scenario === "readArchive")
        .every((x) => x.snapshotSelection && x.readAvailable),
  );
  await page.getByRole("button", { name: "文件", exact: true }).first().click();
  await page.getByRole("button", { name: "项目资产", exact: true }).click();
  await library.getByRole("button", { name: "文档", exact: true }).click();
  await versionMenu("V1");
  await menu("在聊天中引用").click();
  await composerReference().waitFor();
  await send("staleEdit");
  const edited = (await outputs()).find((v) => v.filename === reportFilename && v.referenceOnly);
  check(
    "引用旧版后普通编辑更新了源文件并正常登记，旧 V1 与 V2 仍完整",
    wire
      .filter((x) => x.scenario === "staleEdit")
      .every((x) => x.snapshotSelection && x.tool !== "chat_asset") &&
      JSON.parse(fs.readFileSync(reportPath, "utf8")).version === 3 &&
      edited?.currentFile &&
      edited.assetId !== latest[0].assetId &&
      archiveBytes().version === 1 &&
      JSON.parse(fs.readFileSync(path.join(assetFolder, archivedId, "2", "content.json"), "utf8"))
        .version === 2,
  );
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setSize(1024, 720);
    win.webContents.setZoomFactor(1.2);
  });
  await page.waitForFunction(() => innerWidth < 900);
  if (await reader.isVisible()) await reader.getByRole("button", { name: "关闭文件预览" }).click();
  const composer = page.locator("[data-chat-active] .input-card textarea");
  await composer.fill("暗色窄窗草稿\n第二行\n第三行\n第四行\n第五行");
  const beforeDrawer = await composer.boundingBox();
  await page.getByRole("button", { name: "会话产出", exact: true }).click();
  await drawer.waitFor();
  check(
    "暗色窄窗打开产出抽屉时输入框宽度保持一致",
    Math.abs((await composer.boundingBox()).width - beforeDrawer.width) < 1,
  );
  await drawer.getByRole("button", { name: "收起会话产出" }).click();
  await currentRow().click();
  await reader.frameLocator("iframe").locator("pre").waitFor();
  await page.waitForFunction(() =>
    document.querySelector("#em-asset-preview")?.hasAttribute("data-overlay"),
  );
  check(
    "暗色窄窗的阅读浮层和关闭按钮可用，输入框可命中",
    await reader.evaluate((panel) => {
      const box = panel.getBoundingClientRect();
      const close = panel.querySelector("header button").getBoundingClientRect();
      const input = document.querySelector("[data-chat-active] .input-card textarea");
      if (!input) return false;
      const rect = input.getBoundingClientRect();
      const anchors = [...document.querySelectorAll(".input-card")].filter(
        (card) => getComputedStyle(card).anchorName === "--asset-composer",
      );
      return (
        anchors.length === 1 &&
        anchors[0] === input.closest(".input-card") &&
        box.bottom < rect.top &&
        close.right <= innerWidth &&
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === input &&
        getComputedStyle(panel).borderTopWidth === "0px"
      );
    }),
  );
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, {
      stayHidden: true,
    });
    return image.toPNG().toString("base64");
  });
  fs.writeFileSync(path.join(evidence, "暗色窄窗.png"), Buffer.from(screenshot, "base64"));
};
