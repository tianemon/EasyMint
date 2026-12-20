const assert = require("node:assert/strict");
const { chromium } = require(
  process.env.EM_PLAYWRIGHT_MODULE || "playwright-core",
);
const url = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
const { chapters, tracks, duration } = require("../film/gufa.cjs");
(async () => {
  const b = await chromium.launch({
    executablePath: process.env.EM_CHROME,
    headless: true,
  });
  try {
    for (const width of [1440, 390]) {
      const p = await b.newPage({
        viewport: { width, height: width > 600 ? 970 : 840 },
        isMobile: width < 600,
        hasTouch: width < 600,
        reducedMotion: "reduce",
      });
      p.setDefaultTimeout(8500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("response", (r) => {
        if (r.status() >= 400) errors.push(r.url());
      });
      await p.route("https://api.github.com/**", (r) =>
        r.fulfill({
          json: { tag_name: require("../versions.json").desktop, assets: [] },
        }),
      );
      await p.goto(new URL("#demo-video", url).href);
      const section = p.locator("#demo-video");
      await section.scrollIntoViewIfNeeded();
      await p.waitForTimeout(620);
      if (process.env.DEMO_SHOTS)
        await section.screenshot({
          path: process.env.DEMO_SHOTS + "/site" + width + ".jpg",
        });
      const video = p.locator("#starter-video");
      await video.evaluate((v) => {
        v.muted = true;
        v.textTracks[0].mode = "hidden";
        v.textTracks[1].mode = "hidden";
      });
      const controls = await section.locator("[data-seek]").all();
      assert.equal(controls.length, tracks.length);
      for (const [index, control] of controls.entries()) {
        const s = Number(await control.getAttribute("data-seek"));
        assert.equal(s, tracks[index][0]);
        assert((await control.textContent()).endsWith(tracks[index][2]));
        await control.click();
        await p.waitForFunction((time) => {
          let el = document.querySelector("video");
          return (
            !el.paused &&
            el.readyState >= 2 &&
            el.currentTime >= time &&
            el.currentTime < time + 3
          );
        }, s);
        assert.equal(await control.getAttribute("aria-current"), "step");
      }
      assert.equal(await video.evaluate((v) => v.duration), duration);
      await p.waitForFunction((count) => {
        const subtitles = Array.from(
          document.querySelector("video").textTracks,
        );
        return (
          subtitles.length === 2 &&
          subtitles.every((t) => t.cues?.length === count)
        );
      }, chapters.length);
      const cues = await video.evaluate((v) =>
        Array.from(v.textTracks, (track) => ({
          language: track.language,
          times: Array.from(track.cues, (cue) => [cue.startTime, cue.endTime]),
        })),
      );
      assert.deepEqual(cues.map((cue) => cue.language).sort(), ["en", "zh"]);
      for (const cue of cues)
        assert.deepEqual(
          cue.times,
          chapters.map(([time], i) => [time, chapters[i + 1]?.[0] ?? duration]),
        );
      await section.locator("[data-open-demo]").click();
      assert(await video.evaluate((v) => v.paused));
      const report = p
        .frameLocator("#demo-player")
        .frameLocator(".demo-native");
      await report.getByRole("heading", { name: "分数去哪了？" }).waitFor();
      for (const [label, key] of [
        ["横向查看", "shifted"],
        ["看修改请求", "receipt"],
        ["看交付文件", "returned"],
        ["看修订版", "fixed"],
        ["查看评分依据", "basis"],
      ]) {
        await report.getByRole("button", { name: label }).click();
        await report.locator('img[src$="gufa-' + key + '.webp"]').waitFor();
      }
      await report.getByRole("button", { name: "重新体验" }).click();
      await report.getByRole("heading", { name: "分数去哪了？" }).waitFor();
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.DEMO_SHOTS)
        await p.locator("[data-reel]").screenshot({
          path: process.env.DEMO_SHOTS + "/station" + width + ".jpg",
        });
      assert.deepEqual(errors, []);
      await p.close();
    }
    console.log(
      "PASS video playback, chapter seeks, subtitles, jump back to the demo on desktop and mobile",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
