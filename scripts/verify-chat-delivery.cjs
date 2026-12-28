const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
// Run against a built app executable or a .app. All data and the provider are isolated.
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { hideTestWindows, windowState } = require("./test-support/electron-background.cjs");
const { buildSync } = require("esbuild");

const { text, references, presentationRules } = require("./test-support/chat/reply.cjs");
const { assets } = require("./test-support/chat/assets.cjs");
const { word } = require("./test-support/chat/word.cjs");
const { html, diagram } = require("./test-support/chat/pages.cjs");
const { restore } = require("./test-support/chat/restore.cjs");
const groups = ["text", "references", "assets", "word", "html", "diagram", "restore"];
const args = process.argv.slice(2);
if (args.includes("--list")) {
  console.log(groups.join(", "));
  process.exit(0);
}
const selected = new Set();
const paths = [];
for (const arg of args) {
  if (arg.startsWith("--only=")) {
    for (const name of arg.slice(7).split(",")) {
      if (!groups.includes(name)) throw Error("Unknown delivery check: " + name);
      selected.add(name);
    }
  } else paths.push(arg);
}
// Restoring a version or widget requires a real earlier publication in this profile.
const wants = name => !selected.size || selected.has(name) ||
  (selected.has("restore") && (name === "assets" || name === "html"));
const application = paths[0] && path.resolve(paths[0]);
if (!application || paths.length > 2)
  throw Error("Usage: node scripts/verify-chat-delivery.cjs <app or executable> [evidence directory] [--only=text,word,...]");
const { _electron } = require(process.env.EM_PLAYWRIGHT_MODULE ||
  require.resolve("playwright-core", { paths: [path.resolve(__dirname, "../demo")] }));
const executable = application.endsWith(".app")
  ? path.join(application, "Contents/MacOS/EasyMint")
  : application;
fs.accessSync(executable, fs.constants.X_OK);
const evidence = paths[1] ? path.resolve(paths[1]) : fs.mkdtempSync(path.join(os.tmpdir(), "em-chat-evidence-"));
fs.mkdirSync(evidence, { recursive: true });
const base = fs.mkdtempSync(path.join(os.tmpdir(), "em-chat-delivery-"));
const bundledRules = path.join(base, "rules.mjs");
const profile = path.join(base, "profile"),
  root = path.join(base, "project");
const existingReport = path.join(base, "reference.json");
const examplePdf = "分页样例.pdf";
const wordName = "聊天资产设计稿与跨会话版本管理演示文件.docx";
let rules;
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
      ...rules.measure(system),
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
  buildSync({
    entryPoints: [path.join(__dirname, "../app/main/services/agent-core.ts")],
    outfile: bundledRules,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  rules = presentationRules(await import(pathToFileURL(bundledRules)));
  const { expectedChars } = rules;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.mkdirSync(root, { recursive: true });
  if (wants("references")) {
    fs.writeFileSync(existingReport, JSON.stringify({ status: "existing reference" }));
    writePdfExample(path.join(root, examplePdf));
  }
  if (wants("word")) {
    const JSZip = require("jszip");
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
  }
  config("em-settings.json", {
    uiLanguage: "zh-CN",
    migration: { schemaVersion: 1, nativeConfigVersion: 1 },
    project: { setupComplete: true, lastId: projectId },
    mcp: { hidden: ["playwright"] },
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
    config("electron/window-state.json", windowState);
    app = await _electron.launch({
      executablePath: executable,
      args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
      env,
      timeout: 40000,
    });
    await app.evaluate(hideTestWindows);
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setSize(1320, 820);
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
  const assetFolder = path.join(
    profile,
    "chat-assets",
    crypto.createHash("sha256").update(projectId).digest("hex"),
  );
  const recordFiles = (stamp) =>
    fs.readdirSync(path.join(assetFolder, stamp.assetId, String(stamp.version)));
  const preview = page.getByRole("complementary", { name: "文件预览" });
  const menu = (name) => page.getByRole("menuitem", { name, exact: typeof name === "string" });
  async function sessionMenu(name, currentOnly = false) {
    await page.getByRole("button", { name: "会话产出", exact: true }).click();
    const list = page.getByRole("complementary", { name: "会话产出" });
    const row = list.getByRole("button", { name });
    await (currentOnly ? row.filter({ hasNotText: / · V\d+ · / }) : row).click({ button: "right" });
  }
  const context = {
    page, app, send, check, outputs, counts, reportFilename, reportPath, wordName, existingReport,
    assetFolder, recordFiles, root, composerReference, preview, wire, menu, sessionMenu, evidence,
  };
  if (wants("text")) await text(context);
  if (wants("references")) await references(context);
  const saved = wants("assets") ? await assets(context) : undefined;
  const wordMargins = wants("word") ? await word(context) : undefined;
  if (wants("html")) await html(context);
  if (wants("diagram")) await diagram(context);
  if (wants("restore")) {
    await app.close();
    page = await launch();
    await restore({ ...context, app, page, saved, readCompleted: () => archivedTextRead });
  }
  check(
    "本轮实际请求均无 chat_asset 注册，基础规则恰好一份",
    expectedChars > 0 && wire.length > 0 &&
      wire.every(
        (x) => !x.hasAssetTool && x.systemChars === expectedChars && x.ruleCopies.every((n) => n === 1),
      ),
  );
  const report = {
    checks,
    wire,
    realModelCalls: 0,
    requests: Object.fromEntries(counts),
    presentationCharacters: expectedChars,
    registeredAssetToolRequests: wire.filter((x) => x.hasAssetTool).length,
    platform: process.platform,
    arch: process.arch,
    groups: groups.filter(wants),
    wordMargins,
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
    console.log("Delivery checks failed. Evidence:", evidence);
    fs.writeFileSync(path.join(evidence, "failure.json"), JSON.stringify({ checks, wire }, null, 2));
    process.exitCode = 1;
  })
  .finally(async () => {
    await app?.close().catch(() => {});
    server.close();
    server.closeAllConnections();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
