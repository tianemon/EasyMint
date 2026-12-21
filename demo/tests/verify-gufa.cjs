const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { chromium } = require(
  process.env.EM_PLAYWRIGHT_MODULE || "playwright-core",
);
const {
  desktopKeys,
  phoneKeys,
  typing,
  taps,
  clicks,
  chapters,
  tracks,
  duration,
} = require("../film/gufa.cjs");
const app = require("../guide/gufa.json");
const origin = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
const web = path.join(__dirname, "../../docs");
const at = (frames, name) => frames.find((row) => row[1] === name)[0];
for (const keys of [desktopKeys, phoneKeys, chapters, tracks]) {
  for (let i = 0; i < keys.length; i++) {
    assert(keys[i][0] >= 0 && keys[i][0] < duration);
    if (i) assert(keys[i][0] > keys[i - 1][0], "Cue order " + keys[i][1]);
  }
}
const lastDraft = "draft-" + app.prompt.length;
assert.equal(typing.draft.length, Array.from(app.prompt).length);
assert.equal(typing.phone.length, Array.from(app.request).length);
const send = clicks.find(([, key]) => key === lastDraft)[0],
  wait = at(desktopKeys, "plan-0") - send;
assert(
  wait >= 1 && wait <= 2,
  "First response should follow the request by one to two seconds",
);
for (const [keys, names] of [
  [
    desktopKeys,
    [
      "provider",
      "saved",
      "desk",
      lastDraft,
      "pending",
      "plan-0",
      "page-running",
      "preview",
      "package-running",
      "handoff-0",
      "delivered",
      "folder",
    ],
  ],
  [
    phoneKeys,
    [
      "apps",
      "home",
      "flaw",
      "shifted",
      "mi-chat",
      "chooser",
      "type-0",
      "posted",
      "receipt",
      "returned",
      "save-1",
      "home-new",
      "fixed",
      "details",
      "basis",
    ],
  ],
]) {
  const order = names.map((k) => at(keys, k));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
}
assert(taps.find((t) => t[1] === "returned")[0] > at(phoneKeys, "returned"));
for (const name of ["mp4", "en.vtt", "zh.vtt"])
  assert(fs.statSync(path.join(web, "assets", "gufa-guide." + name)).size > 0);
const readmeThumbnails = ["README.md", "README.en.md"].map((readme) => {
  const markdown = fs.readFileSync(path.join(web, "..", readme), "utf8");
  const thumbnail = markdown.match(
    /\[!\[[^\]\n]*\]\(docs\/(assets\/[^)\s]+)\)\]\(https:\/\/tianemon\.github\.io\/EasyMint\/#demo-video\)/,
  )?.[1];
  assert(thumbnail, `${readme} must link a local thumbnail to #demo-video`);
  return { readme, thumbnail };
});
(async () => {
  const b = await chromium.launch({
    executablePath: process.env.EM_CHROME,
    headless: true,
  });
  try {
    const p = await b.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "no-preference",
    });
    p.setDefaultTimeout(6500);
    await p.goto(new URL("#demo-video", origin).href);
    const poster = await p.locator("#demo-video video").getAttribute("poster");
    assert(poster, "The website demo video must have a poster");
    for (const { readme, thumbnail } of [
      { readme: "Website video poster", thumbnail: poster },
      ...readmeThumbnails,
    ]) {
      const src = new URL(thumbnail, origin);
      assert.equal(src.origin, new URL(origin).origin, `${readme}: local image required`);
      assert(
        await p.evaluate(async (url) => {
          const image = new Image();
          image.src = url;
          return image.decode().then(() => image.naturalWidth > 0, () => false);
        }, src.href),
        `${readme}: image did not load: ${src.pathname}`,
      );
    }
    await p.goto(new URL("demo/guide.html?scene=report", origin).href);
    const loaded = (key) =>
      p.waitForFunction((k) => {
        const img = document.querySelector("figure img");
        return (
          img?.complete &&
          img.naturalWidth > 0 &&
          img.currentSrc.endsWith("/gufa-" + k + ".webp")
        );
      }, key);
    await loaded("flaw");
    await p.getByRole("button", { name: "横向查看" }).tap();
    await loaded("pan");
    await p.emulateMedia({ reducedMotion: "reduce" });
    await loaded("shifted");
    await p.getByRole("button", { name: "上一步" }).tap();
    await loaded("flaw");
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    console.log(
      "PASS GuFa delivery order, input timing, published media, one-hand report controls and reduced motion",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
