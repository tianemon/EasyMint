const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

exports.assets = async function assets({ page, check, send, outputs, counts, reportFilename, assetFolder, recordFiles, root, composerReference, preview, wire, menu, sessionMenu }) {
  await send("document");
  const original = (await outputs()).find((v) => v.filename === reportFilename);
  check(
    "普通交付在两次请求中完成，只有来源与路径记录",
    original?.referenceOnly &&
      original.currentFile &&
      counts.get("document") === 2 &&
      recordFiles(original).every((name) => !name.startsWith("content.")),
  );
  const pinned = (value) =>
    page.locator('a[data-em-asset="' + original.assetId + "/" + value + '"]').first();
  check(
    "本轮生成的 JSON 沿普通链接自动登记，悬停保留原路径",
    (await pinned(1).getAttribute("title")) === path.join(root, "report.json"),
  );
  check(
    "表格交付链接绑定本轮交付来源",
    (await page.locator('table a[data-em-asset="' + original.assetId + '/1"]').count()) === 1,
  );
  await pinned(1).click();
  await preview.waitFor();
  const jsonPreview = preview.frameLocator("iframe").locator("pre");
  check(
    "项目内 JSON 打开文本预览，可读取原始内容",
    JSON.parse(await jsonPreview.innerText()).version === 1,
  );
  check(
    "文本预览只保留文件名与阅读内容",
    (await preview.getByRole("heading", { name: "report.json" }).isVisible()) &&
      !(await preview.locator(".em-asset-panel-body button").count()),
  );
  check("从蓝链打开文件不选择资产", (await composerReference().count()) === 0);
  await send("browsing");
  check("浏览时无关提问保持干净", !wire.find((x) => x.scenario === "browsing").activeSelection);
  const wireBeforeArchive = wire.length;
  await sessionMenu(/交付报告/, true);
  await menu("保存交付快照").click();
  await page
    .getByRole("complementary", { name: "会话产出" })
    .getByRole("button", { name: /交付报告.*V1/ })
    .waitFor();
  const archive = (await outputs()).find((v) => v.filename === reportFilename && !v.currentFile);
  assert(archive && archive.version === 1);
  const archivedId = archive.assetId;
  const archiveBytes = () =>
    JSON.parse(fs.readFileSync(path.join(assetFolder, archivedId, "1", "content.json"), "utf8"));
  check(
    "右键明确留档保存 V1，界面动作不产生模型请求",
    archiveBytes().version === 1 && wire.length === wireBeforeArchive,
  );
  await page.getByRole("button", { name: "收起会话产出" }).click();
  const input = page.locator("[data-chat-active] .input-card textarea");
  await input.fill("保留这段草稿");
  await sessionMenu(/交付报告/, true);
  await menu("在聊天中引用").waitFor();
  check(
    "会话产出右键能引用和定位来源，单版本没有历史入口",
    (await menu("定位来源").isVisible()) && !(await menu("版本历史").count()),
  );
  await menu("在聊天中引用").click();
  await composerReference().waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".input-card textarea"));
  check(
    "显式引用进入输入卡，文件和版本可识别，草稿继续可编辑",
    (await composerReference().innerText()).includes("report.json") &&
      (await composerReference().getAttribute("title")) === reportFilename &&
      (await input.inputValue()) === "保留这段草稿",
  );
  await composerReference().getByRole("button", { name: "移除引用" }).click();
  await composerReference().waitFor({ state: "detached" });
  check("移除引用保留草稿", (await input.inputValue()) === "保留这段草稿");
  await sessionMenu(/交付报告/, true);
  await menu("在聊天中引用").click();
  await composerReference().waitFor();
  await send("revise");
  check("发送后引用从输入框清除", !(await composerReference().count()));
  const latest = (await outputs()).filter((v) => v.filename === reportFilename && v.referenceOnly);
  check(
    "同一路径连续交付在项目中只列一条当前文件，普通修订无副本",
    latest.length === 1 &&
      latest[0].assetId !== original.assetId &&
      recordFiles(latest[0]).every((name) => !name.startsWith("content.")) &&
      counts.get("revise") === 2,
  );
  check(
    "普通修订的请求直接携带源路径",
    wire.filter((x) => x.scenario === "revise").every((x) => x.sourcePathSelection),
  );
  await send("after");
  const after = wire.find((x) => x.scenario === "after");
  check("历史里的选择不再随新的无关问题发送", !after.activeSelection && after.previousSelections === 0);
  await preview.getByRole("button", { name: "关闭文件预览" }).click();
  await pinned(1).click();
  check(
    "旧普通蓝链跟随当前文件，显式留档的 V1 原样保留",
    JSON.parse(await jsonPreview.innerText()).version === 2 && archiveBytes().version === 1,
  );
  await preview.getByRole("button", { name: "关闭文件预览" }).click();
  const wireBeforeRevision = wire.length;
  await sessionMenu(/交付报告.*V1/);
  await menu("保存当前文件为新版").click();
  await page
    .getByRole("complementary", { name: "会话产出" })
    .getByRole("button", { name: /交付报告.*V2/ })
    .waitFor();
  const archivedVersions = () =>
    page.evaluate(([root, id]) => window.electronAPI.assets.versions(root, id), [root, archivedId]);
  check(
    "界面续版保留 V1 与 V2，保存动作没有模型请求",
    (await archivedVersions()).map((v) => v.version).join(",") === "2,1" &&
      (await archivedVersions())[0].entryId === latest[0].entryId &&
      archiveBytes().version === 1 &&
      wire.length === wireBeforeRevision,
  );
  await page.getByRole("button", { name: "收起会话产出" }).click();
  return { original, latest, archiveBytes, archivedId };
};
