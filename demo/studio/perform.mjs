// One browser tab from New Project through the first order. Each captured state
// is the whole application. Nothing is drawn in the composer or message list.
export async function perform(page, save, data, sale) {
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const settle = (ms) => page.waitForTimeout(ms);
  const snap = (name, details) => save(page, name, details);
  async function type(input, key, line) {
    await input.click();
    await settle(90);
    let text = "";
    await snap(key + "-0", { input: text });
    for (const letter of line) {
      if (letter === "\n") await page.keyboard.press("Shift+Enter");
      else await page.keyboard.insertText(letter);
      text += letter;
      if ((await input.inputValue()) !== text)
        throw Error("Uncommitted input: " + key);
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      await snap(key + "-" + text.length, { input: text });
    }
  }
  if (!sale) {
    await snap("desk");
    await button("新建项目").click();
    await page.getByRole("button", {name:/直接新建/}).click();
    await settle(300);
    await type(page.getByPlaceholder("例如：个人记账本"), "name", data.project);
    await button("创建项目").click();
    await settle(380);
    await type(
      page.locator("textarea.chat-input").first(),
      "draft",
      data.prompt,
    );
    await page.evaluate(() => {
      window.demoStudio.turn.manual = true;
    });
    await button("发送").click();
    await page.waitForFunction(() => window.demoStudio.turn.sent);
    await page.locator(".msg-bubble-user").first().waitFor();
    // Sample ChatPanel's own first-send FLIP from the initial composer
    // position to its resting place. Do not approximate it with a CSS clone.
    const slide = await page.waitForFunction(
      () => {
        const input = document.querySelector(".input-card");
        const anim = document
          .getAnimations()
          .find(
            (a) =>
              a.effect?.target?.contains(input) &&
              a.effect
                .getKeyframes()
                .some((f) => f.transform?.startsWith("translateY(")),
          );
        if (anim) {
          anim.pause();
          return anim;
        }
      },
      undefined,
      { timeout: 2200 },
    );
    for (let i = 0; i <= 21; i++) {
      const ms = await slide.evaluate((animation, frame) => {
        animation.currentTime =
          (animation.effect.getTiming().duration * frame) / 21;
        return animation.currentTime;
      }, i);
      await snap("send-" + i, { transitionMs: ms });
    }
    await slide.evaluate((animation) => animation.finish());
    await slide.dispose();
    await snap("outgoing");
    if (data.prelude) {
      for (let i = 0; i < 150; i++) {
        const name = await page.evaluate(() =>
          window.demoStudio.turn.advance(),
        );
        if (!name) break;
        if (name === "preview") {
          await page.frameLocator("iframe").locator("#example").waitFor();
          await settle(680);
        } else if (name.endsWith("-running") || name.endsWith("-done")) {
          await settle(480);
        } else await settle(89);
        await snap(name);
        if (name === "page-running" || name === "package-running") {
          const label =
            name === "page-running" ? /正在写入 index\.html/ : /正在运行命令/;
          const row = page.getByRole("button", { name: label }).first();
          if (await row.isVisible()) {
            await row.click();
            await settle(390);
            await snap(name + "-open");
            await row.click();
            await settle(260);
          }
        }
      }
      await page.getByText(data.file, { exact: true }).first().waitFor();
      await settle(400);
      await snap("delivered");
      const history = page.locator(".execution-turn-time").first();
      await history.click();
      await settle(420);
      await snap("transcript");
      await page
        .getByText("写入文件、调用工具、运行命令", { exact: true })
        .first()
        .click();
      await settle(380);
      await snap("tools");
      await history.click();
      await settle(300);
      await button("文件").click();
      await settle(580);
      await snap("folder");
      return;
    }
    for (let i = 0; ; i++) {
      if (i > data.answer.length + 3) throw Error("Preview did not finish");
      const more = await page.evaluate(() => window.demoStudio.turn.advance());
      if (!more) break;
      await settle(69);
      await snap("reply-" + i);
    }
    const link = page.getByText(data.file, { exact: true }).first();
    await link.waitFor();
    await settle(360);
    await snap("ready");
    await link.click();
  }
  const menu = page.frameLocator("iframe");
  await menu.locator("main").waitFor();
  const child = page
    .frames()
    .find((f) => new URL(f.url()).pathname.endsWith("/menu.html"));
  if (!child) throw Error("Missing local menu");
  const prefix = sale ? "after" : "before";
  // Seek the actual menu's Web Animations timeline so a slow capture machine
  // has exactly the same intermediate states as a fast one.
  async function sample(keys, label, count) {
    for (let i = 0; i <= count; i++) {
      const time = (i * 1000) / 30;
      const n = await child.evaluate(
        ({ keys, time }) => {
          const group = document
            .getAnimations()
            .filter((a) => keys.includes(a.animationName));
          for (const a of group) {
            a.pause();
            a.currentTime = time;
          }
          return group.length;
        },
        { keys, time },
      );
      if (!n) throw Error("No menu motion at " + label);
      await snap(prefix + "-" + label + "-" + i, { menuTime: time });
    }
  }
  await sample(["arrive"], "open", 20);
  for (const [i, title] of ["海盐卷", "红豆包"].entries()) {
    const plus = menu.getByRole("button", { name: "增加" + title });
    await plus.hover();
    await page.mouse.down();
    await snap(prefix + "-down-" + i);
    await page.mouse.up();
    await sample(["lift", "grow"], i ? "both" : "one", 12);
  }
  const sum = (sale ? data.updated : data.prices[0]) + data.prices[1];
  if ((await menu.locator("#sum").textContent()) !== "合计 ¥" + sum)
    throw Error("Check total");
  await page.mouse.move(602, 266);
  await settle(150);
  await snap(prefix + "-total", { sum });
}
