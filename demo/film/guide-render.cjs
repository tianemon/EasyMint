// 60 fps in the final timebase. There are no separately rebuilt product layers:
// every zoom, pan, dissolve and match uses an entire captured page.
const { createCanvas } = require("@napi-rs/canvas");
const phonePlate = createCanvas(1920, 1080);
const { duration, typing, clicks, taps } = require("./guide.cjs");
const {
  W,
  H,
  c,
  canvas,
  asset,
  init,
  ink,
  pine,
  paper,
  mint,
  rust,
  gold,
  clamp,
  ease,
  mix,
  step,
  bell,
  smooth,
  at,
  rect,
  circle,
  alpha,
  tr,
  clip,
  text,
  rise,
  brand,
  shade,
  photo,
  image,
  layers,
  drawLayers,
  camera,
  press,
  pointer,
} = require("./stage.cjs");
const { sin, cos, PI } = Math;
function inputKeys(times, key, exposure) {
  return times.map((time, i) => [
    time,
    key + (i + 1),
    Math.min(exposure, (times[i + 1] ?? time + 1) - time),
  ]);
}
function animation(time, len, frames, key) {
  const dt = len / frames;
  return Array.from({ length: frames }, (_, i) => [
    time + i * dt,
    key + (i + 1),
    dt,
    "linear",
  ]);
}
function order(prefix, open, a, b) {
  return [
    [open, prefix + "-open-0", 0.17],
    ...animation(open + 0.17, 0.63, 20, prefix + "-open-"),
    [a - 0.065, prefix + "-down-0", 0.061],
    [a, prefix + "-one-0", 0.063],
    ...animation(a + 0.064, 0.36, 12, prefix + "-one-"),
    [b - 0.065, prefix + "-down-1", 0.061],
    [b, prefix + "-both-0", 0.063],
    ...animation(b + 0.064, 0.36, 12, prefix + "-both-"),
    [b + 0.47, prefix + "-total", 0.16],
  ];
}
const desktopKeys = [
  [0, "desk"],
  [3.17, "name-0", 0.24],
  ...inputKeys(typing.name, "name-", 0.079),
  [5.4, "draft-0", 0.29],
  ...inputKeys(typing.draft, "draft-", 0.048),
  [11.755, "send-0", 0.086],
  ...animation(11.841, 0.535, 21, "send-"),
  [12.38, "outgoing", 0.057],
  [12.445, "reply-0", 0.059],
  [12.514, "reply-1", 0.06],
  ...typing.reply.map((t, i) => [t, "reply-" + (i + 2), 0.063]),
  [14, "ready", 0.18],
  ...order("before", 14.73, 16.58, 17.68),
  [20.42, "20-setup", 0.2],
  [21.95, "20b-select", 0.22],
  [23.29, "21-configure", 0.245],
  [24.77, "25-project-off", 0.24],
  [26.418, "26-project-on", 0.123],
  ...order("after", 41.2, 42.76, 43.77),
];
// [time, center x, center y, source scale, visible stage width]
const lenses = [
  [2.32, 700, 450, 1.04, 1438],
  [2.73, 657, 407, 1.24, 1664],
  [3.19, 564, 259, 1.96, 1740],
  [3.62, 532, 274, 2.22, 1756],
  [4.5, 518, 275, 2.26, 1756],
  [4.93, 784, 471, 1.38, 1660],
  [5.34, 904, 655, 1.87, 1682],
  [5.47, 910, 660, 1.87, 1682],
  [5.99, 846, 480, 1.92, 1740],
  [6.43, 850, 475, 2.18, 1780],
  [7.45, 850, 472, 2.229, 1780],
  [8.38, 850, 468, 2.252, 1780],
  [10.3, 850, 471, 2.271, 1780],
  [11.13, 850, 484, 2.234, 1776],
  [11.53, 850, 462, 2.1, 1776],
  [11.81, 858, 345, 1.62, 1758],
  [12.01, 878, 298, 1.54, 1754],
  [12.29, 883, 246, 1.95, 1740],
  [12.66, 877, 187, 2.13, 1722],
  [13.6, 866, 183, 2.235, 1740],
  [14.5, 861, 191, 2.282, 1754],
  [14.77, 862, 205, 2.278, 1754],
  [15.41, 760, 440, 1.182, 1594],
  [15.92, 866, 463, 1.267, 1588],
  [16.48, 1030, 391, 1.88, 1560],
  [16.94, 1032, 401, 1.91, 1560],
  [17.65, 1030, 558, 1.845, 1552],
  [18.43, 1045, 607, 2.11, 1620],
  [19.08, 1065, 641, 2.18, 1620],
  [19.72, 715, 429, 1.086, 1510],
  [20.35, 366, 245, 1.78, 1694],
  [20.43, 366, 245, 1.78, 1694],
  [20.96, 800, 438, 1.52, 1656],
  [21.67, 838, 469, 1.95, 1662],
  [21.98, 838, 469, 1.95, 1662],
  [22.48, 836, 305, 2.1, 1716],
  [23.29, 835, 302, 2.17, 1722],
  [23.94, 842, 203, 2.1, 1722],
  [24.72, 820, 208, 2.18, 1740],
  [25.16, 785, 225, 1.75, 1714],
  [25.82, 865, 232, 2.04, 1742],
  [26.36, 849, 237, 2.119, 1750],
  [26.9, 850, 239, 2.16, 1750],
  [27.75, 1080, 251, 2.98, 1766],
  [41.19, 783, 447, 1.16, 1586],
  [41.81, 915, 460, 1.4, 1645],
  [42.48, 1015, 407, 1.994, 1620],
  [42.92, 1020, 416, 2.02, 1620],
  [43.75, 1030, 565, 1.845, 1552],
  [44.46, 1042, 627, 2.14, 1620],
  [44.94, 1044, 630, 2.12, 1620],
  [45.62, 941, 463, 1.33, 1446],
];
// Pointer positions are interpolated in the same product coordinate system
// as the lens, so the hotspot and the original control stay attached.
const pathKeys = [
  [2.3, 820, 440, 0],
  [2.63, 739, 356, 1],
  [3.14, 518, 219, 1],
  [3.24, 518, 219, 1],
  [3.56, 415, 246, 1],
  [3.63, 415, 246, 1],
  [3.93, 468, 276, 0],
  [4.45, 496, 293, 0],
  [4.69, 591, 384, 1],
  [5.08, 941, 646, 1],
  [5.36, 1060, 748, 1],
  [5.48, 1060, 748, 1],
  [5.7, 894, 640, 0],
  [5.77, 785, 570, 0],
  [5.92, 684, 509, 1],
  [6.08, 583, 450, 1],
  [6.13, 583, 450, 1],
  [6.41, 614, 533, 0],
  [10.94, 887, 590, 0],
  [11.16, 932, 590, 1],
  [11.5, 1120, 583, 1],
  [11.72, 1188, 545, 1],
  [11.8, 1188, 545, 1],
  [12.17, 1152, 410, 0],
  [13.87, 868, 347, 0],
  [14.19, 817, 326, 1],
  [14.68, 653, 255, 1],
  [14.79, 653, 255, 1],
  [15.21, 742, 333, 0],
  [15.64, 965, 445, 0],
  [15.9, 1097, 445, 1],
  [16.39, 1314, 383, 1],
  [16.54, 1332, 377, 1],
  [16.7, 1332, 377, 1],
  [17.15, 1302, 438, 1],
  [17.63, 1332, 513, 1],
  [17.74, 1332, 513, 1],
  [18.2, 1266, 671, 0.04],
  [18.4, 1253, 715, 0],
  [19.37, 679, 471, 0],
  [19.72, 480, 352, 1],
  [20.05, 265, 180, 1],
  [20.35, 150, 131, 1],
  [20.47, 150, 131, 1],
  [20.82, 449, 285, 0],
  [20.94, 555, 390, 0],
  [21.29, 572, 543, 1],
  [21.9, 733, 617, 1],
  [22.03, 733, 617, 1],
  [22.31, 737, 513, 0],
  [22.56, 796, 441, 0],
  [22.81, 777, 387, 1],
  [23.24, 706, 344, 1],
  [23.36, 706, 344, 1],
  [23.7, 700, 410, 0],
  [25.57, 867, 381, 0],
  [25.82, 976, 373, 1],
  [26.33, 1190, 264, 1],
  [26.53, 1190, 264, 1],
  [26.93, 1134, 332, 0],
  [41.45, 1028, 424, 0],
  [42.04, 1144, 490, 1],
  [42.72, 1332, 377, 1],
  [42.89, 1332, 377, 1],
  [43.27, 1300, 430, 1],
  [43.73, 1332, 513, 1],
  [43.86, 1332, 513, 1],
  [44.3, 1248, 686, 0],
];
const headings = [
  [2.35, "连好模型，建一个白板项目"],
  [5.82, "想做什么？直接告诉 Mint"],
  [11.86, "发出需求，等 Mint 写好菜单"],
  [14.46, "打开菜单，试着点两份"],
  [18.04, "海盐卷加红豆包，18 元"],
  [19.58, "出门前，先把 MiBo 连上"],
  [22.21, "让这台电脑托管 MiBo"],
  [24.74, "开启局域网接入，允许操作项目"],
  [27.23, "同一网络下，先扫电脑的 App 码"],
  [29.13, "核对两端的六位数，再确认"],
  [30.63, "再扫一次，连接 MiBo"],
  [32.14, "核对设备，只允许自己的手机"],
  [41.36, "回到原来的菜单，再点一次"],
  [44.05, "海盐卷 6 元，红豆包还是 10 元"],
];
function caption(t, dark = false) {
  let i = Math.max(
    0,
    headings.findLastIndex((v) => v[0] <= t),
  );
  const [s, copy] = headings[i],
    q = step(t, s, s + 0.3);
  brand(80, 70, dark, 0.79);
  const tint = dark ? paper : ink;
  const leave = smooth(q * 2),
    enter = smooth(q * 2 - 1);
  if (i && leave < 1)
    alpha(1 - leave, () =>
      text(headings[i - 1][1], 960, 68 - leave * 17, 45, tint, 710, "center"),
    );
  alpha(enter, () =>
    text(copy, 960, 68 + (1 - enter) * 21, 45, tint, 710, "center"),
  );
  text("周六面包摊", 1840, 70, 28, dark ? "#c6ddcf" : "#586b5b", 560, "right");
}
function deskBox(t) {
  let [x, y, z, w] = at(t, lenses);
  return [
    [(W - w) / 2, 141, w, 890, 25],
    [x, y, z],
  ];
}
async function desk(t) {
  c.drawImage(asset.light, 0, 0);
  const [box, lens] = deskBox(t);
  const [x, y, w, h, r] = box;
  const pics = await layers(t, desktopKeys);
  const reveal =
    t >= 14.73 && t < 15.18
      ? "menu"
      : t >= 20.42 && t < 20.88
        ? "assistant"
        : null;
  const [px, py, show] = at(t, pathKeys);
  const click = clicks.find(([when]) => Math.abs(when - t) < 0.45)?.[0] ?? -9;
  shade(x, y, w, h, r);
  const drawCursor = (ox, oy, z) => pointer(t, ox, oy, z, px, py, show, click);
  if (reveal) {
    // The menu opens from the right. MiBo grows from the sidebar launcher.
    // Both sides of the wipe use complete, identically framed product pages.
    const browser = reveal === "menu";
    const q = browser ? step(t, 14.73, 15.18) : step(t, 20.42, 20.88);
    const old = await image(browser ? "ready" : "before-total");
    const next = await layers(
      Math.max(t, browser ? 14.9 : 20.625),
      desktopKeys,
    );
    const [ox, oy, z] = camera(box, lens, [[old, 1]]);
    clip(...box, () => {
      c.save();
      if (browser) rect(x + w * (1 - q), y, w * q, h, 0);
      else circle(ox + 150 * z, oy + 131 * z, 1 + q * (w + h));
      if (q > 0) {
        c.clip();
        camera(box, lens, next);
      }
      c.restore();
      if (browser) {
        const edge = x + w * (1 - q);
        alpha(sin(PI * q), () => rect(edge - 4, y, 8, h, 0, "#ffdf9d"));
      } else if (q > 0) {
        alpha(sin(PI * q), () =>
          circle(ox + 150 * z, oy + 131 * z, 1 + q * (w + h), null, mint, 11),
        );
      }
      drawCursor(ox, oy, z);
    });
  } else camera(box, lens, pics, drawCursor);
  rect(x - 0.8, y - 0.8, w + 1.6, h + 1.6, r + 1, null, "#27433726", 1.6);
  caption(t);
}
// The menu is always a camera crop from the complete desktop. The same crop
// returns in both halves of the final comparison.
function menuCard(pics, x, y, w, angle = 0) {
  const h = w * 1.045;
  tr(x, y, 1, angle, () => {
    const z = w / 746;
    const box = [-w / 2, -h / 2, w, h, 28];
    shade(...box);
    camera(box, [1023, 480, z], pics);
    rect(...box, null, "#84482529", 1.5);
  });
}
function stripedRoof(t, y, depth) {
  const w = 96;
  for (let j = -1; j < 21; j++) {
    const dy = y + depth * (0.5 + 0.5 * sin(j * 0.53 + t * 3.8));
    rect(
      j * w,
      -120,
      w + 1,
      dy + 120,
      Math.min(45, (dy + 120) * 0.4),
      j % 2 ? "#ffdc9a" : "#d25832",
    );
  }
}
async function intro(t, cover = false) {
  c.drawImage(asset.light, 0, 0);
  const a = cover ? 1 : step(t, -0.43, 0.49),
    b = cover ? 1 : step(t, -0.22, 0.72);
  const pics = cover
    ? [[await image("before-total"), 1]]
    : await layers(t, [
        [0, "before-open-8"],
        ...Array.from({ length: 12 }, (_, i) => [
          i * 0.041,
          "before-open-" + (i + 9),
          0.041,
          "linear",
        ]),
        [1.09, "before-one-0", 0.08],
        ...animation(1.17, 0.34, 12, "before-one-"),
        [1.66, "before-both-0", 0.08],
        ...animation(1.74, 0.34, 12, "before-both-"),
      ]);
  const x = 1429 + 112 * (1 - a),
    y = 569 + 94 * (1 - a) - 6 * sin(t * 2.5);
  menuCard(
    pics,
    x,
    y,
    cover ? 798 : 765 + 29 * a + 12 * t,
    cover ? 0.021 : 0.074 * (1 - a) + 0.018 - 0.01 * t,
  );
  stripedRoof(t, 42, 8);
  brand(108, 153, false, 1.03);
  text("你可以用", 101, 342 + 19 * (1 - a), 112, ink, 740);
  text("EasyMint", 94, 524 + 32 * (1 - a), 183, ink, 800);
  text("做什么？", 101, 709 + 49 * (1 - a), 123, ink, 760);
  const q = cover ? 1 : step(t, 0.52, 1.05);
  rect(112, 814, 505 * q, 9, 4, rust);
  alpha(q, () =>
    text("开个面包摊，顺手做张菜单。", 108, 898 + 24 * (1 - q), 42, ink, 560),
  );
  const size = 323 * (0.68 + 0.32 * b);
  if (size > 3)
    photo(
      asset.maid,
      863,
      786 + 50 * (1 - b) - 9 * sin(t * 4),
      size,
      -0.054 + 0.018 * sin(t * 5),
    );
}
const phoneKeys = [
  [0, "welcome"],
  [29.02, "digits", 0.23],
  [30.67, "second", 0.33],
  [31.975, "waiting", 0.21],
  [33.15, "chat", 0.28],
  [34.29, "type-0", 0.24],
  ...inputKeys(typing.phone, "type-", 0.069),
  [38.018, "posted", 0.15],
  [38.78, "receipt", 0.235],
  [39.96, "answered", 0.24],
];
// Actual positions of the first outgoing bubble in three consecutive full
// Android states. Account for the native list scroll by moving the camera, not
// by moving a message or cutting the phone apart.
const offsets = { posted: 0, receipt: 313, answered: 687 };
function handset(t, im, id, x, focus, width, opacity) {
  const z = width / 1080,
    r = width * 0.067,
    trim = 88;
  let y = focus;
  if (id === "chat") y += 638 * step(t, 34.04, 34.29);
  if (id in offsets) y -= offsets[id];
  const top = H / 2 - (y - trim) * z,
    left = x - width / 2,
    h = 2190 * z,
    bezel = width * 0.022;
  // A single alpha operation on the *completed* incoming device is essential.
  // Fading its black chassis underneath a second fade of the screen causes a
  // brief drop in luminance on every keystroke.
  const layer = opacity >= 1 ? c : phonePlate.getContext("2d");
  if (layer !== c) layer.clearRect(0, 0, W, H);
  function shell(b, col) {
    layer.beginPath();
    layer.roundRect(left - b, top - b, width + 2 * b, h + 2 * b, r + b);
    layer.fillStyle = col;
    layer.fill();
  }
  shell(bezel + 4, "#93a69f");
  shell(bezel, "#161a19");
  layer.save();
  layer.beginPath();
  layer.roundRect(left, top, width, h, r);
  layer.clip();
  layer.drawImage(im, left, top - trim * z, width, 2400 * z);
  layer.restore();
  if (layer !== c) {
    if (id === "receipt" || id === "answered") {
      // As the two real Android snapshots align on the outgoing bubble,
      // follow the incoming reply down from the shared message. A broad cross-fade here
      // would double the translucent keyboard and input for several frames.
      const edge = -55 + (H + 127) * opacity;
      const fade = layer.createLinearGradient(0, edge - 36, 0, edge + 36);
      fade.addColorStop(0, "#000000ff");
      fade.addColorStop(1, "#00000000");
      layer.save();
      layer.globalCompositeOperation = "destination-in";
      layer.fillStyle = fade;
      layer.fillRect(0, 0, W, H);
      layer.restore();
      c.drawImage(phonePlate, 0, 0);
    } else alpha(opacity, () => c.drawImage(phonePlate, 0, 0));
  }
  for (const [when, k, tx, ty] of taps)
    if (k === id) press(t, left + tx * z, top + (ty - trim) * z, when, true);
}
function mobileCopy(t, q) {
  if (q <= 0) return;
  const second = step(t, 40.06, 40.52);
  tr(90 - 86 * (1 - q), 0, 1, 0, () =>
    alpha(q, () => {
      brand(0, 120, true, 0.93);
      function line(q, y, h, from, to, n1, n2, fg1, fg2, bold) {
        // Retire the whole line before the new words enter. Keeping glyphs
        // intact also avoids strobing at the edges of the large Chinese title.
        const leave = smooth(q / 0.48);
        const enter = smooth((q - 0.48) / 0.52);
        alpha(1 - leave, () =>
          text(from, 0, y - 0.23 * h * leave, n1, fg1, bold),
        );
        alpha(enter, () =>
          text(to, 0, y + 0.25 * h * (1 - enter), n2, fg2, bold),
        );
      }
      line(second, 311, 135, "出摊后，", "改好了。", 99, 103, paper, gold, 740);
      line(
        step(t, 40.105, 40.565),
        449,
        138,
        "临时改价。",
        "再核对一下。",
        114,
        96,
        gold,
        paper,
        760,
      );
      const aside = step(t, 38.68, 39);
      if (t < 39.98)
        line(
          aside,
          580,
          65,
          "用手机给 MiBo 发消息",
          "MiBo 交给电脑上的 Mint",
          42,
          42,
          "#c2e7cd",
          "#c2e7cd",
          540,
        );
      else
        line(
          step(t, 40.15, 40.61),
          580,
          65,
          "MiBo 交给电脑上的 Mint",
          "回到「周六面包摊」",
          42,
          42,
          "#c2e7cd",
          "#c2e7cd",
          540,
        );
      const pop = bell(t, 38.2, 0.2) + bell(t, 40.35, 0.2);
      photo(
        asset.maid,
        198,
        828 + 10 * sin(t * 3) - 22 * pop,
        350,
        0.043 * sin(t * 2.2) - 0.06 * pop,
      );
      const update = step(t, 36.46, 36.85);
      alpha(update, () => {
        text("海盐卷", 405, 765 + 22 * (1 - update), 38, "#cee6cf", 610);
        text("¥6", 397, 855 + 30 * (1 - update), 134, paper, 740);
      });
    }),
  );
}
const pairCards = [
  [0, "29-code", [1237, 308, 2.13]],
  [29.045, "30-match", [700, 450, 1.93]],
  [30.66, "31-mibo-code", [700, 450, 1.54]],
  [31.98, "32-accept", [700, 450, 2.09]],
];
async function connection(t) {
  c.drawImage(asset.dark, 0, 0);
  const enter = step(t, 26.93, 27.88),
    shift = step(t, 33.18, 34.16);
  const ySlide = (1 - enter) * 80 - 73 * shift;
  const x = 128 - (1 - enter) * 155 - 1300 * step(t, 33.24, 33.9),
    w = 1020,
    y = 189 + ySlide,
    h = 723;
  if (shift < 1) {
    const i = Math.max(
      0,
      pairCards.findLastIndex((v) => t >= v[0]),
    );
    const q = i ? step(t, pairCards[i][0], pairCards[i][0] + 0.315) : 1;
    const imgs = [
      await image(pairCards[i][1]),
      q < 1 ? await image(pairCards[i - 1][1]) : null,
    ];
    alpha(1 - shift, () => {
      shade(x, y, w, h, 26, true);
      const layer = (j, im, dx, fade) => {
        const [s, k, [cx, cy, z]] = pairCards[j];
        const extra = clamp((t - Math.max(27, s)) / 1.82);
        alpha(fade, () =>
          camera(
            [x + dx, y, w, h, 26],
            [cx, cy, z * (1 + 0.038 * extra)],
            [[im, 1]],
            (ox, oy, scale) => {
              const action = clicks.find((v) => v[1] === k);
              if (!action) return;
              const [when, , px, py] = action;
              const p = step(t, when - 0.68, when - 0.072);
              pointer(
                t,
                ox,
                oy,
                scale,
                px - 92 * (1 - p),
                py + 50 * (1 - p),
                step(t, when - 0.74, when - 0.43) *
                  (1 - step(t, when + 0.06, when + 0.29)),
                when,
              );
            },
          ),
        );
      };
      clip(x, y, w, h, 26, () => {
        if (q < 1) layer(i - 1, imgs[1], -w * q, 1);
        layer(i, imgs[0], w * (1 - q), 1);
        if (q < 1) rect(x + w * (1 - q) - 16, y, 32, h, 1, gold);
      });
      const desc =
        i < 2 ? "工具箱里的「连接手机」" : "MiBo 设置里的「设备与权限」";
      alpha(i === 2 ? q : 1, () =>
        text(desc, x + w / 2, y + h + 66, 37, "#d9eddc", 570, "center"),
      );
      rect(x, y, w, h, 26, null, "#ffffff40", 1.5);
    });
    alpha(1 - step(t, 33.15, 33.46), () => caption(t, true));
  }
  const [cx, focal, width] = at(t, [
    [26.9, 1767, 1183, 397],
    [27.71, 1520, 1183, 420],
    [29.83, 1503, 1183, 433],
    [31.6, 1516, 1183, 422],
    [33.15, 1507, 1183, 427],
    [33.66, 1420, 1425, 621],
    [34.04, 1356, 1690, 846],
    [34.29, 1350, 1074, 886],
    [34.88, 1353, 1444, 931],
    [36.46, 1345, 1456, 987],
    [37.87, 1343, 1408, 1004],
    [38.37, 1346, 1172, 996],
    [38.77, 1346, 1168, 994],
    [39.26, 1346, 1310, 993],
    [39.76, 1348, 1361, 985],
    [39.97, 1348, 1538, 983],
    [40.2, 1349, 1615, 978],
    [40.38, 1349, 1626, 974],
    [41.38, 1354, 1635, 982],
    [41.85, 1356, 1636, 944],
  ]);
  const shots = await layers(t, phoneKeys, true);
  const active = Math.max(
    0,
    phoneKeys.findLastIndex((k) => t >= k[0]),
  );
  const start = active - shots.length + 1;
  for (const [j, [im, f]] of shots.entries())
    handset(t, im, phoneKeys[start + j][1], cx, focal, width, f);
  mobileCopy(t, step(t, 33.75, 34.25));
}
async function ending(t) {
  const trans = step(t, 44.92, 45.78);
  const prev = await image("before-total"),
    next = await image("after-total");
  c.drawImage(asset.light, 0, 0);
  const w = 683 + 13 * step(t, 45.25, 47.88);
  const lX = 504 - (1 - trans) * 906,
    rX = 1416 + (1 - trans) * 815;
  const bounce = bell(t, 45.89, 0.18);
  const q = step(t, 45.24, 45.86);
  menuCard(
    [[prev, 1]],
    lX,
    579 + 20 * (1 - trans),
    w,
    -0.014 - 0.014 * (1 - trans),
  );
  menuCard(
    [[next, 1]],
    rX,
    579 + 20 * (1 - trans),
    w,
    0.014 + 0.014 * (1 - trans),
  );
  rise("改价前  ¥18", q, lX, 132, 64, ink, 730, "center");
  rise("改价后  ¥16", q, rX, 132, 64, rust, 730, "center");
  const enter = step(t, 45.57, 46.12);
  if (enter > 0.01)
    photo(
      asset.energy,
      960,
      724 - 19 * bounce + 111 * (1 - enter) + 5 * sin(6 * t),
      289 * enter,
      0.11 - 0.06 * enter,
    );
  const close = step(t, 46.05, 46.48);
  alpha(close, () => {
    rect(580, 959, 760, 94, 47, pine);
    text(
      "你的第一个项目，想做什么？",
      960,
      1005 + 22 * (1 - close),
      44,
      paper,
      680,
      "center",
    );
  });
  stripedRoof(t, 26, 6);
}
// The awning belongs to the bakery. A set of staggered cloth panels covers
// the lens before the incoming shot is exposed; the return travels in reverse.
function awning(t, center, back) {
  const u = t - center;
  if (Math.abs(u) > 0.51) return;
  const pitch = 120;
  const time = Math.abs(u);
  for (let j = -1; j < 17; j++) {
    const d = ((back ? 15 - j : j) / 16) * 0.125;
    const pass = 1 - ease((time - 0.018 - d) / 0.325);
    if (pass <= 0) continue;
    const edge = -67 + pass * (H + 169),
      r = 60;
    const x = j * pitch;
    c.save();
    if (back) {
      c.translate(0, H);
      c.scale(1, -1);
    }
    rect(
      x - 0.5,
      edge - H - 280,
      pitch + 1,
      H + 280,
      r,
      j % 2 ? "#ffce82" : "#db6034",
    );
    c.restore();
  }
}
async function frame(t) {
  if (t < 2.412) await intro(t);
  else if (t < 26.91) await desk(t);
  else if (t < 27.72) {
    await desk(t);
    const a = step(t, 26.91, 27.72);
    const radius = 2095 * a;
    circle(1549, 645, radius, gold);
    circle(1549, 645, radius - 42, mint);
    if (radius > 78) {
      c.save();
      circle(1549, 645, radius - 78);
      c.clip();
      await connection(t);
      c.restore();
    }
  } else if (t < 41.47) await connection(t);
  else if (t < 44.92) await desk(t);
  else if (t < 45.72) {
    const u = step(t, 44.92, 45.72);
    await desk(t);
    c.save();
    // Open the two receipts from the edges into a side-by-side comparison.
    c.beginPath();
    c.rect(0, 0, (W / 2) * u, H);
    c.rect(W - (W / 2) * u, 0, (W / 2) * u, H);
    c.clip();
    await ending(t);
    c.restore();
    const width = 19 * sin(PI * u);
    rect((W / 2) * u - width / 2, 0, width, H, 0, rust);
    rect(W - (W / 2) * u - width / 2, 0, width, H, 0, rust);
  } else await ending(t);
  awning(t, 2.412, false);
  awning(t, 41.47, true);
}
require("./encode.cjs")({
  duration,
  frame,
  cover: () => intro(1, true),
  name: "bakery-guide",
});
