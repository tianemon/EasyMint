import { chromium } from "playwright-core";
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { take } from "./steps.mjs";
import { preview } from "../serve.mjs";
const root = path.resolve(import.meta.dirname, "..");
const gufa = process.argv.includes("--gufa");
const data = JSON.parse(
  readFileSync(
    path.join(root, "guide", gufa ? "gufa.json" : "bakery.json"),
    "utf8",
  ),
);
const prototype = gufa
  ? readFileSync(process.env.EM_GUFA_HTML || "gufa/web/index.html", "utf8")
  : null;
if (gufa && !prototype.includes("function demoReport()"))
  throw Error("Use the original offline GuFa demonstration page");
const dest = process.env.EM_CAPTURE_DIR;
if (!dest)
  throw Error(
    "Set EM_CAPTURE_DIR to a new output directory outside the checkout.",
  );
const output = path.resolve(dest);
const repo = path.resolve(root, "..");
if (output === repo || output.startsWith(repo + path.sep))
  throw Error("Keep exported frames outside the checkout.");
if (existsSync(path.join(output, "capture.json")))
  throw Error("Use a new capture directory for this set of frames.");
mkdirSync(output, { recursive: true });
const server = process.env.EM_DEMO_URL ? null : await preview();
const base = new URL("demo/", process.env.EM_DEMO_URL || server.url);
if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))
  throw Error("Only a local preview is supported.");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  executablePath:
    process.env.EM_CHROME || (existsSync(chrome) ? chrome : undefined),
  headless: true,
  args: ["--no-proxy-server", "--enable-unsafe-swiftshader"],
});
const catalog = JSON.parse(
  readFileSync(path.join(root, "scenes.json"), "utf8"),
);
const requested = process.argv.slice(2);
const scenes = gufa
  ? ["gufa"]
  : requested.includes("--film")
    ? [
        "story",
        "setup",
        "configure",
        "host",
        "devices",
        "phone",
        "botpair",
        "sale",
      ]
    : requested.includes("--catalog")
      ? catalog.map((s) => s.id)
      : requested;
const chosen = scenes.length
  ? scenes
  : [
      "start",
      "workspace",
      "compose",
      "bakery",
      "menu",
      "setup",
      "configure",
      "connected",
      "host",
      "devices",
      "phone",
      "botpair",
      "dispatch",
      "updated",
    ];
const errors = [];
try {
  for (const scene of chosen) {
    if (!/^[a-z]+$/.test(scene)) throw Error("Invalid scene");
    const p = await browser.newPage({
      viewport: { width: 1400, height: 900 },
      deviceScaleFactor: Number(process.env.EM_SCALE || 2),
      locale: "zh-CN",
      colorScheme: "light",
    });
    p.setDefaultTimeout(5400);
    await p.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (prototype && url.href === new URL("gufa-local.html", base).href)
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: prototype,
          headers: {
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
          },
        });
      if (
        url.origin === base.origin ||
        ["blob:", "data:"].includes(url.protocol)
      )
        return route.continue();
      errors.push("Unexpected request " + url.origin);
      return route.abort();
    });
    p.on("pageerror", (e) => errors.push(scene + ": " + e.message));
    p.on("response", (res) => {
      if (res.status() >= 400)
        errors.push(scene + ": " + res.status() + " " + res.url());
    });
    p.on("console", (message) => {
      if (message.type() === "error")
        errors.push(scene + ": " + message.text().slice(0, 128));
    });
    try {
      const save = async (page, key, details = {}) => {
        await page.evaluate(() => document.fonts.ready);
        const rows = [];
        for (const frame of page.frames()) {
          const offset =
            frame === page.mainFrame()
              ? { x: 0, y: 0 }
              : await (await frame.frameElement()).boundingBox();
          const entry = await frame.evaluate(() =>
            Array.from(
              document.querySelectorAll(
                "button,input,textarea,a,[role=dialog],[role=option],h1,h2,.msg-bubble-user,.input-card,article,footer",
              ),
            )
              .filter((el) => el.offsetWidth)
              .map((el) => {
                const { x, y, width, height } = el.getBoundingClientRect();
                return {
                  label: (
                    el.getAttribute("aria-label") ||
                    el.getAttribute("data-em-tooltip") ||
                    el.title ||
                    el.placeholder ||
                    el.innerText ||
                    ""
                  ).slice(0, 112),
                  x,
                  y,
                  width,
                  height,
                };
              }),
          );
          for (const row of entry)
            rows.push({ ...row, x: row.x + offset.x, y: row.y + offset.y });
        }
        const body = await page.locator("body").innerText();
        if (/出了点问题|加载新版联网设置|undefined|发送失败/.test(body))
          throw Error(key + " rendered an error");
        const file = path.join(output, key);
        if (existsSync(file + ".png") || existsSync(file + ".json"))
          throw Error("Output already exists: " + key);
        await page.screenshot({
          path: file + ".png",
          caret: details.input !== undefined ? "initial" : "hide",
        });
        writeFileSync(
          file + ".json",
          JSON.stringify({ scene, key, rows, body, ...details }, null, 2),
        );
        console.log(key);
      };
      const previous = catalog.find((item) => item.id === scene);
      if (
        previous &&
        (!previous.guide || scene === "mobile" || scene === "report") &&
        !["workspace", "setup"].includes(scene)
      ) {
        const url = new URL("index.html", base);
        url.searchParams.set("scene", scene);
        url.searchParams.set(
          "reference",
          { assets: "files", pin: "note" }[scene] || "static",
        );
        await p.goto(url.href);
        await p.locator("html[data-demo-scene=" + scene + "]").waitFor();
        if (scene === "mobile" || scene === "report")
          await p
            .frameLocator(".demo-native")
            .getByRole("heading", {
              name: scene === "report" ? "分数去哪了？" : "先连电脑",
            })
            .waitFor();
        if (scene === "mibo")
          await p.locator("[data-pet=ready]").waitFor({ timeout: 8000 });
        await p.waitForTimeout(580);
        await save(p, "catalog-" + scene);
      } else {
        await take(p, scene, save, { base: base.href, data });
      }
    } finally {
      await p.close();
    }
  }
  if (errors.length) throw Error(errors.join("\n"));
  const source = await fetch(new URL("sources.json", base)).then((res) => {
    if (!res.ok) throw Error("Build the demo first");
    return res.json();
  });
  writeFileSync(
    path.join(output, "capture.json"),
    JSON.stringify(
      {
        ...source,
        scenes: chosen,
        viewport: [1400, 900],
        scale: Number(process.env.EM_SCALE || 2),
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  server?.close();
}
