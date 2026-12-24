import versions from "./versions.json" with { type: "json" };
import { catalog, scenes } from "./catalog.mjs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Minus, Plus } from "lucide-react";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const repo = path.resolve(import.meta.dirname, "..");
const customOutput = process.env.EM_DEMO_OUT;
const out = path.resolve(customOutput || path.join(repo, "docs/demo"));
if (customOutput && existsSync(out) && readdirSync(out).length)
  throw Error("For a preview, set EM_DEMO_OUT to a new or empty directory.");
const interactive = path.join(import.meta.dirname, "interactive");
const sources = [
  "assets/appicon-dark.png",
  "assets/appicon-light.png",
  "assets/mibo-pet",
  "assets/mibo-line-avatars",
  "app/renderer",
  "app/shared",
  "app/extensions",
  "resources/visual-design",
  "app/main/services/chat-diagram-renderer.ts",
];
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { cwd: repo, maxBuffer: 160e6, ...options });
const version = process.env.EM_SITE_RENDERER_REF || versions.desktop;
const revision = run("git", [
  "rev-parse",
  "--verify",
  "--end-of-options",
  version + "^{commit}",
])
  .toString()
  .trim();
const release = JSON.parse(
  run("git", ["show", revision + ":package.json"]),
).version;
const dir = mkdtempSync(path.join(tmpdir(), "em-site-fixture-"));
try {
  run("tar", ["-xf", "-", "-C", dir], {
    input: run("git", ["archive", revision, ...sources]),
  });
  symlinkSync(
    path.join(repo, "node_modules"),
    path.join(dir, "node_modules"),
    "junction",
  );
  for (const n of [
    "entry.tsx",
    "index.html",
    "bridge.js",
    "data.js",
    "workspace.tsx",
    "showcases.tsx",
    "voice-source.ts",
    "demo.css",
    "vite.config.mjs",
  ])
    copyFileSync(path.join(interactive, n), path.join(dir, n));
  cpSync(path.join(import.meta.dirname, "guide"), path.join(dir, "guide"), {
    recursive: true,
  });
  copyFileSync(
    path.join(dir, "guide", "guide.html"),
    path.join(dir, "guide.html"),
  );
  const menu = readFileSync(path.join(dir, "guide", "menu.html"), "utf8");
  const { prices, updated } = JSON.parse(
    readFileSync(path.join(dir, "guide/bakery.json"), "utf8"),
  );
  writeFileSync(
    path.join(dir, "menu.html"),
    menu
      .replace("__BAKERY_DATA__", JSON.stringify({ prices, updated }))
      .replace(
        "__CONTROL_ICONS__",
        JSON.stringify(
          [Minus, Plus].map((icon) =>
            renderToStaticMarkup(React.createElement(icon)),
          ),
        ),
      ),
  );
  copyFileSync(
    path.join(import.meta.dirname, "scenes.json"),
    path.join(dir, "scenes.json"),
  );
  const vendor = path.join(repo, "node_modules/vite/bin/vite.js");
  run(process.execPath, [vendor, "build", "--config", "vite.config.mjs"], {
    cwd: dir,
    stdio: "inherit",
    env: { ...process.env, EM_DEMO_VERSION: release },
  });
  const built = path.join(dir, "site-dist");
  if (!existsSync(path.join(built, "index.html")))
    throw Error("No generated entry in site-dist");
  copyFileSync(
    path.join(interactive, "example-board.html"),
    path.join(built, "example-board.html"),
  );
  for (const name of [
    "appicon-dark.png",
    "appicon-light.png",
  ]) {
    mkdirSync(path.dirname(path.join(built, name)), { recursive: true });
    copyFileSync(path.join(dir, "assets", name), path.join(built, name));
  }
  for (const sub of ["mibo-pet", "mibo-line-avatars"]) {
    const source = path.join(dir, "assets", sub);
    mkdirSync(path.join(built, sub), { recursive: true });
    for (const file of readdirSync(source))
      if (/\.(svg|png|glb)$/.test(file))
        copyFileSync(path.join(source, file), path.join(built, sub, file));
  }
  cpSync(
    path.join(import.meta.dirname, "mobile/frames"),
    path.join(built, "phone"),
    { recursive: true },
  );
  copyFileSync(path.join(dir, "menu.html"), path.join(built, "menu.html"));
  const homePath = path.join(repo, "docs/index.html");
  const home = catalog(readFileSync(homePath, "utf8"));
  const references = scenes.map((s) => [s.id, s.label, ""]);
  references.push(
    ["mibo", "Mint 配置 MiBo · 云部署确认", "setup"],
    ["mibo", "MiBo · 设备授权", "devices"],
    ["mibo", "MiBo · 后台任务回报", "task"],
    ["mibo", "MiBo · 主机服务恢复", "host-recovery"],
    ["window", "设置 · 聊天", "chat-settings"],
    ["window", "设置 · 模型与生图", "image-models"],
    ["window", "设置 · 界面与图标", "app-icons"],
  );
  const href = (id, reference) => id + (reference ? "-" + reference : "");
  const params = { pin: "note", assets: "files" };
  const gallery = readFileSync(path.join(interactive, "reference.html"), "utf8")
    .replace(
      "<!-- SAMPLE_NAV -->",
      references
        .map(([id, title, ref]) => `<a href="#${href(id, ref)}">${title}</a>`)
        .join("\n"),
    )
    .replace(
      "<!-- SAMPLE_FRAMES -->",
      references
        .map(
          ([id, title, ref]) =>
            `<section id="${href(id, ref)}"><h2>${title}</h2><div class="reference-frame em-frame-fit"><iframe title="${title}" src="./index.html?scene=${id}&amp;reference=${ref || params[id] || "static"}" sandbox="allow-scripts allow-same-origin" loading="lazy" inert tabindex="-1"></iframe></div></section>`,
        )
        .join("\n"),
    );
  writeFileSync(path.join(built, "reference.html"), gallery);
  mkdirSync(out, { recursive: true });
  cpSync(built, out, { recursive: true, force: true });
  // All four subdirectories are generated. Remove obsolete bundles and
  // portraits only after the new build has been copied successfully.
  if (!customOutput) {
    for (const sub of ["assets", "mibo-pet", "mibo-line-avatars", "phone"]) {
      const expected = new Set(readdirSync(path.join(built, sub)));
      for (const file of readdirSync(path.join(out, sub))) {
        if (!expected.has(file)) rmSync(path.join(out, sub, file), { recursive: true });
      }
    }
  }
  writeFileSync(
    path.join(out, "sources.json"),
    JSON.stringify(
      { desktop: "v" + release, rendererRef: version, revision, android: versions.android },
      null,
      2,
    ) + "\n",
  );
  if (!customOutput) writeFileSync(homePath, home);
  console.log("Built " + out + " from " + version);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
