const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
// Run against a built app executable or a .app. All data and the provider are isolated.
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { _electron } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright");
const { buildSync } = require("esbuild");
const JSZip = require("jszip");

const application = process.argv[2] && path.resolve(process.argv[2]);
if (!application)
  throw Error("Usage: node scripts/verify-chat-delivery.cjs <app or executable> [evidence directory]");
const executable = application.endsWith(".app")
  ? path.join(application, "Contents/MacOS/EasyMint")
  : application;
fs.accessSync(executable, fs.constants.X_OK);
const base = fs.mkdtempSync(path.join(os.tmpdir(), "em-chat-delivery-"));
const evidence = process.argv[3] ? path.resolve(process.argv[3]) : path.join(base, "evidence");
fs.mkdirSync(evidence, { recursive: true });
const bundledRules = path.join(base, "rules.mjs");
buildSync({
  entryPoints: [path.join(__dirname, "../app/main/services/agent-core.ts")],
  outfile: bundledRules,
  bundle: true,
  platform: "node",
  format: "esm",
});
const profile = path.join(base, "profile"),
  root = path.join(base, "project");
const existingReport = path.join(base, "reference.json");
const examplePdf = "分页样例.pdf";
const wordName = "聊天资产设计稿与跨会话版本管理演示文件.docx";
let ruleLines, expectedChars;
const projectId = crypto.randomUUID();
const checks = [],
  wire = [];
const cases = {
  web: "给我一个带章节的网页引用。",
  source: "只给我HTML写法和图源示例。",
  scope: "开启另一会话，简单回复即可。",
  ordinary: "只回答我收到了。",
  steps: "列出在项目中找到会话产出的操作步骤。",
  reference: "给我已有报告的链接。",
  document: "新写一份报告，以文件链接交给我。",
  browsing: "打开文件时问一个无关问题。",
  revise: "把带入提问的报告改成新版。",
  staleEdit: "参考旧留档修改当前源文件。",
  readArchive: "读取我引用的旧报告正文。",
  after: "再问一个无关问题。",
  word: "由本地命令生成一份 Word 给我。",
  fileOnly: "做一份资产筛选原型，给我文件，稍后发给同事。",
  temporary: "只在正文里试一个临时页面。",
  page: "交付单文件原型，并让我在正文试用。",
  dependent: "在回复中试用一份需要外部图片的页面。",
  diagram: "只在正文画一张简单流程图。",
  pageQuestion: "我选的原型选项是什么？",
  afterPage: "原型之后再问一个无关问题。",
  afterBlank: "点击页面留白后，再问一个无关问题。",
};
const reportFilename = "report.json";
const reportPath = path.join(root, reportFilename);
let archivedId;
let archivedTextRead = false;
const names = new Map(Object.entries(cases).map(([id, text]) => [text, id]));
const counts = new Map();
const pureText = (message) =>
  typeof message?.content === "string"
    ? message.content
    : Array.isArray(message?.content)
      ? message.content.map((part) => part.text ?? "").join("\n")
      : "";
const marker = (path) => "\uE200visualize\uE202" + JSON.stringify({ path }) + "\uE201";
const reportContext = (text) =>
  text.includes("[Selected EasyMint asset for this turn:") ||
  text.includes("[Selected EasyMint file for this turn]");
let app;
const server = http.createServer(async (req, res) => {
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    const input = data.messages.findLast(
      (message) => message.role === "user" && names.has(pureText(message).split("\n")[0]),
    );
    const scenario = names.get(pureText(input).split("\n")[0]);
    assert(scenario, "Expected loopback request only");
    const number = (counts.get(scenario) ?? 0) + 1;
    counts.set(scenario, number);
    let tool;
    let answer = "收到。";
    if (scenario === "steps") answer = "1. 打开项目文件。\n2. 选择项目资产。\n3. 按产出类型筛选。";
    if (scenario === "web") answer = "[链接规范](https://example.org/doc?lang=zh#links)";
    if (scenario === "source")
      answer =
        "~~~html\n<button>仅展示源码</button>\n~~~\n\n~~~text\nflowchart LR\nSource-->Example\n~~~";
    if (scenario === "reference")
      answer = "[验收记录](" + existingReport + ") · [分页样例](" + examplePdf + ")";
    if (["document", "revise", "staleEdit"].includes(scenario)) {
      const content = JSON.stringify(
        { status: "验收通过", version: scenario === "staleEdit" ? 3 : scenario === "revise" ? 2 : 1 },
        null,
        2,
      );
      if (number === 1) tool = { name: "write", arguments: { path: reportFilename, content } };
      else {
        const file = "[交付报告](<" + reportPath + ">)";
        answer = scenario === "document" ? "| 本轮交付 |\n| --- |\n| " + file + " |" : file;
      }
    }
    const selectedFileLine = pureText(input)
      .split("\n")
      .find((line) => line.startsWith("[Selected EasyMint file for this turn] "));
    const selectedFile =
      selectedFileLine &&
      JSON.parse(selectedFileLine.slice("[Selected EasyMint file for this turn] ".length));
    const snapshotSelection =
      typeof selectedFile === "string" &&
      selectedFile.includes(path.sep + "chat-assets" + path.sep) &&
      selectedFile.endsWith(path.join("1", "content.json"));
    if (scenario === "readArchive") {
      assert(snapshotSelection, "The saved version must resolve to a readable snapshot path");
      if (number === 1) tool = { name: "read", arguments: { path: selectedFile } };
      else {
        const result = pureText(data.messages.findLast((message) => message.role === "tool"));
        archivedTextRead = result.includes('"version": 1');
        answer = "已读取留档报告。";
      }
    }
    if (scenario === "word") {
      if (number === 1)
        tool = {
          name: "bash",
          arguments: { command: `cat existing.docx > "${wordName}"`, timeout: 10 },
        };
      else answer = `[交付 Word 文件](<${wordName}>)`;
    }
    const htmlFiles = {
      temporary: "transient.html",
      page: "prototype.html",
      fileOnly: "handoff.html",
      dependent: "dependent.html",
    };
    if (Object.hasOwn(htmlFiles, scenario)) {
      const file = htmlFiles[scenario];
      if (number === 1)
        tool = {
          name: "write",
          arguments: {
            path: file,
            content:
              scenario === "dependent"
                ? '<!doctype html><picture><source srcset="./wide.png 2x"><img alt="示例" srcset="./narrow.png"></picture>'
                : `<!DOCTYPE html><html><body><button onclick="window.openai.setWidgetState({modelContent:{selected:'ACTIVE_WIDGET'},privateContent:{hidden:'PRIVATE_ONLY'}})">试用原型</button></body></html>`,
          },
        };
      else if (scenario === "fileOnly") answer = "[同事评审稿](handoff.html)";
      else answer = marker(file) + (scenario === "page" ? "\n\n[下载原型](prototype.html)" : "");
    }
    if (scenario === "diagram") answer = "~~~mermaid\nflowchart LR\nA[聊天] --> B[预览]\n~~~";
    const toolNames = (data.tools ?? []).map((t) => (t.function || t).name);
    assert(
      !toolNames.includes("chat_asset"),
      "The retired asset tool was registered in the model request",
    );
    const system = data.messages
      .filter((m) => ["system", "developer"].includes(m.role))
      .map(pureText)
      .join("\n");
    wire.push({
      scenario,
      number,
      tool: tool?.name ?? null,
      activeSelection: reportContext(pureText(input)),
      previousSelections: data.messages.filter(
        (m) => m.role === "user" && m !== input && reportContext(pureText(m)),
      ).length,
      widget: pureText(input).includes("ACTIVE_WIDGET"),
      overwrittenWidget: pureText(input).includes("AUTOMATIC_WIDGET"),
      sourcePathSelection: pureText(input).includes(
        '[Selected EasyMint file for this turn] "report.json"',
      ),
      privateLeaked: data.messages.some((m) => m.role === "user" && pureText(m).includes("PRIVATE_ONLY")),
      hasAssetTool: toolNames.includes("chat_asset"),
      readAvailable: toolNames.includes("read"),
      snapshotSelection,
      ruleCopies: ruleLines.map((rule) => system.split(rule).length - 1),
      systemChars: system
        .split("\n")
        .filter((line) => ruleLines.includes(line))
        .reduce((sum, line) => sum + [...line].length, 0),
    });
    const delta = tool
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "qa-" + wire.length,
              type: "function",
              function: { name: tool.name, arguments: JSON.stringify(tool.arguments) },
            },
          ],
        }
      : { role: "assistant", content: answer };
    const event = (d, f) => ({
      id: "local-qa",
      object: "chat.completion.chunk",
      created: 0,
      model: "local-test",
      choices: [{ index: 0, delta: d, finish_reason: f }],
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: " + JSON.stringify(event(delta, null)) + "\n\n");
    res.write("data: " + JSON.stringify(event({}, tool ? "tool_calls" : "stop")) + "\n\n");
    res.end("data: [DONE]\n\n");
  } catch (error) {
    console.error(error.message);
    res.writeHead(500);
    res.end();
  }
});

function config(file, data) {
  const target = path.join(profile, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(data));
}
function check(label, ok) {
  assert(ok, label);
  checks.push(label);
  console.log("PASS", label);
}

function writePdfExample(file) {
  const paint = "0 0 1 rg\n100 100 240 150 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>",
    `<< /Length ${paint.length} >>\nstream\n${paint}endstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(file, pdf, "ascii");
}

async function main() {
  const { CHAT_REPLY_RULES, INLINE_PAGE_RULES } = await import(pathToFileURL(bundledRules));
  ruleLines = [...CHAT_REPLY_RULES.split("\n"), INLINE_PAGE_RULES];
  expectedChars = ruleLines.reduce((sum, line) => sum + [...line].length, 0);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(existingReport, JSON.stringify({ status: "existing reference" }));
  writePdfExample(path.join(root, examplePdf));
  const wordZip = new JSZip();
  wordZip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  wordZip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  wordZip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>EasyMint 文件交付验收</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>',
  );
  fs.writeFileSync(path.join(root, "existing.docx"), await wordZip.generateAsync({ type: "nodebuffer" }));
  config("em-settings.json", {
    uiLanguage: "zh-CN",
    migration: { schemaVersion: 1, nativeConfigVersion: 1 },
    project: { setupComplete: true, lastId: projectId },
    mcp: { hidden: ["codegraph", "playwright"] },
  });
  config("projects.json", {
    projects: [
      {
        id: projectId,
        name: "本地交付验证",
        path: root,
        status: "development",
        createdAt: new Date().toISOString(),
        lastOpenedAt: new Date().toISOString(),
      },
    ],
  });
  config("agent/settings.json", {
    defaultModel: "local-test",
    defaultProvider: "fixture",
    defaultThinkingLevel: "off",
  });
  config("agent/models.json", {
    providers: {
      fixture: {
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        models: [
          {
            id: "local-test",
            name: "本机模拟",
            reasoning: false,
            input: ["text"],
            contextWindow: 128000,
            maxTokens: 8192,
          },
        ],
      },
    },
  });
  config("agent/auth.json", { fixture: { type: "api_key", key: "loopback-placeholder" } });
  config("agent/mcp.json", { mcpServers: {} });
  const env = {
    ...process.env,
    EASYMINT_HOME: profile,
    PI_CODING_AGENT_DIR: path.join(profile, "agent"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  async function launch() {
    app = await _electron.launch({
      executablePath: executable,
      args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
      env,
      timeout: 40000,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setIgnoreMouseEvents(true);
      win.setOpacity(0.02);
      win.webContents.setBackgroundThrottling(false);
      win.setSize(1320, 820);
      win.showInactive();
    });
    await page.waitForFunction(() => document.querySelector("textarea") && window.electronAPI);
    await page.evaluate(() => {
      window.__wire = [];
      window.electronAPI.agent.onExit((event) => window.__wire.push(event));
    });
    return page;
  }
  let page = await launch();
  async function send(id) {
    const n = await page.evaluate(() => window.__wire.length);
    const input = page.locator("[data-chat-active] .input-card textarea");
    await input.fill(cases[id]);
    await input.press("Enter");
    await page.waitForFunction((n) => window.__wire.length > n, n, { timeout: 32000 });
    assert.equal(await page.evaluate(() => window.__wire.at(-1).code), 0);
  }
  const outputs = () => page.evaluate((root) => window.electronAPI.assets.list(root), root);
  const composerReference = () => page.locator(".input-card:visible .em-composer-reference");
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
  await send("document");
  const original = (await outputs()).find((v) => v.filename === reportFilename);
  const assetFolder = path.join(
    profile,
    "chat-assets",
    crypto.createHash("sha256").update(projectId).digest("hex"),
  );
  const recordFiles = (stamp) =>
    fs.readdirSync(path.join(assetFolder, stamp.assetId, String(stamp.version)));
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
  const preview = page.getByRole("complementary", { name: "文件预览" });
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
  const menu = (name) => page.getByRole("menuitem", { name, exact: typeof name === "string" });
  async function sessionMenu(name, currentOnly = false) {
    await page.getByRole("button", { name: "会话产出", exact: true }).click();
    const list = page.getByRole("complementary", { name: "会话产出" });
    const row = list.getByRole("button", { name });
    await (currentOnly ? row.filter({ hasNotText: / · V\d+ · / }) : row).click({ button: "right" });
  }
  const wireBeforeArchive = wire.length;
  await sessionMenu(/交付报告/, true);
  await menu("保存交付快照").click();
  await page
    .getByRole("complementary", { name: "会话产出" })
    .getByRole("button", { name: /交付报告.*V1/ })
    .waitFor();
  const archive = (await outputs()).find((v) => v.filename === reportFilename && !v.currentFile);
  assert(archive && archive.version === 1);
  archivedId = archive.assetId;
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
  await app.close();
  page = await launch();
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
  const activeTab = await page.locator(".tab-v3.active .tab-text-inner").innerText();
  const otherTab = (await page.locator(".tab-v3:visible .tab-text-inner").allTextContents()).find(
    (name) => name !== activeTab,
  );
  assert(otherTab, "The probe requires two open sessions");
  await versionMenu("V1");
  await menu("在聊天中引用").click();
  await composerReference().waitFor();
  const draft = page.locator("[data-chat-active] .input-card textarea");
  await draft.fill("保留草稿和旧版引用");
  await page.locator(".tab-v3:visible").filter({ hasText: otherTab }).click();
  await composerReference().waitFor({ state: "detached" });
  await page.locator(".tab-v3:visible").filter({ hasText: activeTab }).click();
  await composerReference().waitFor();
  check(
    "切会话再返回，草稿和已选旧版引用一起恢复",
    (await draft.inputValue()) === "保留草稿和旧版引用" &&
      (await composerReference().getAttribute("title")).endsWith("V1"),
  );
  await send("readArchive");
  check(
    "引用 V1 时通过原有 read 读取冻结正文",
    archivedTextRead &&
      wire
        .filter((x) => x.scenario === "readArchive")
        .every((x) => x.snapshotSelection && x.readAvailable),
  );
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
  check(
    "新建与恢复的实际请求均无 chat_asset 注册，基础规则恰好一份",
    expectedChars > 0 &&
      wire.every(
        (x) => !x.hasAssetTool && x.systemChars === expectedChars && x.ruleCopies.every((n) => n === 1),
      ),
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
  const report = {
    checks,
    wire,
    realModelCalls: 0,
    requests: Object.fromEntries(counts),
    presentationCharacters: expectedChars,
    registeredAssetToolRequests: wire.filter((x) => x.hasAssetTool).length,
    platform: process.platform,
    arch: process.arch,
    wordMargins: { default: defaultMargins, narrow: narrowMargins },
  };
  fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(
    JSON.stringify({
      requests: Object.fromEntries(counts),
      systemChars: wire[0].systemChars,
      registeredAssetToolRequests: report.registeredAssetToolRequests,
      checks: checks.length,
      evidence,
    }),
  );
}

main()
  .catch((e) => {
    console.error(e);
    console.log(JSON.stringify({ base, wire }, null, 2));
    process.exitCode = 1;
  })
  .finally(async () => {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
  });
