// GuFa. Every product surface is an entire desktop or native Android frame.
const { createCanvas } = require("@napi-rs/canvas");
const {
  duration,
  typing,
  clicks,
  taps,
  desktopKeys,
  phoneKeys,
} = require("./gufa.cjs");
const {
  W,
  H,
  c,
  asset,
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
const navy = "#142845",
  blue = "#3f628f",
  apricot = "#ffbe61",
  amber = "#c66b18",
  silver = "#bdcde8",
  paper = "#f8faff";
const { sin, cos, PI } = Math;
const twoPi = 2 * PI;
let plates;
function backdrop(dark) {
  const cv = createCanvas(W, H),
    g = cv.getContext("2d");
  const grad = g.createLinearGradient(0, H, W, 0);
  const colors = dark
    ? ["#0b182a", "#122643", "#224265"]
    : ["#f8f3eb", "#f0f4fc", "#e0e9f8"];
  colors.forEach((v, i) => grad.addColorStop(i * 0.5, v));
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  for (const [x, y, r, col] of [
    [1579, 348, 620, dark ? "#4574a5" : "#fbfcff"],
    [269, 1004, 520, dark ? "#183a5d" : "#ffdfba"],
  ]) {
    const glow = g.createRadialGradient(x, y, 1, x, y, r);
    glow.addColorStop(0, col + "7d");
    glow.addColorStop(1, col + "00");
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);
  }
  let seed = 98173;
  const px = g.getImageData(0, 0, W, H);
  for (let i = 0; i < px.data.length; i += 4) {
    const v = ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 3.3;
    for (let ch = 0; ch < 3; ch++) px.data[i + ch] += v;
  }
  g.putImageData(px, 0, 0);
  return cv;
}
function background(dark = false) {
  if (!plates) plates = [backdrop(false), backdrop(true)];
  c.drawImage(plates[+dark], 0, 0);
}
function arc(x, y, r, a, b, col, width = 1) {
  c.save();
  c.lineWidth = width;
  c.lineCap = "round";
  c.strokeStyle = col;
  c.beginPath();
  c.arc(x, y, r, a, b);
  c.stroke();
  c.restore();
}
// An extension of the five report colors, used only on the editorial stage.
function orbit(t, x, y, r, dark) {
  const tone = dark ? "#ffffff1d" : "#3d679825",
    spin = t * 0.083;
  for (const radius of [r, r + 55, r + 135])
    circle(x, y, radius, null, tone, 1.7);
  const palette = dark
    ? ["#7498c9", apricot, "#9e90c5", "#7896a1", "#c58289"]
    : ["#84a7d7", "#f5b350", "#aea1d4", "#82a2b9", "#dfa09f"];
  for (let j = 0; j < 5; j++) {
    const a = -2.8 + (j * twoPi) / 5 + spin;
    const k = r + 55;
    arc(x, y, k, a, a + 0.88, palette[j], dark ? 7 : 10);
    circle(x + cos(a + 0.99) * k, y + sin(a + 0.99) * k, 6, palette[j]);
  }
  for (let j = 0; j < 64; j++) {
    const a = (twoPi * j) / 64 - spin * 0.65;
    arc(x, y, r + 105, a, a + 0.003, tone, j % 4 ? 4 : 10);
  }
}
function transitionLine(
  t,
  start,
  prev,
  current,
  x,
  y,
  n,
  col,
  align = "left",
  weight = 700,
  delay = 0,
) {
  const q = clamp((t - start - delay) / 0.46);
  if (q < 0.48 && prev) {
    const p = smooth(q / 0.48);
    alpha(1 - p, () => text(prev, x, y - p * 21, n, col, weight, align));
  } else {
    const p = prev ? smooth((q - 0.43) / 0.57) : smooth(q);
    alpha(p, () => text(current, x, y + (1 - p) * 22, n, col, weight, align));
  }
}
const deskHeading = [
  [2.66, "首次打开，选择 DeepSeek"],
  [4.93, "填入自己的 API Key，保存配置"],
  [8.19, "确认已启用，进入工作台"],
  [10.42, "为「古法」新建一个白板项目"],
  [15.34, "告诉 Mint，你想做什么"],
  [23.3, "把需求发给 Mint"],
  [25.72, "先做分析页，再接入示例数据"],
  [28.67, "写入页面"],
  [30.72, "在内置浏览器里检查首页"],
  [34.66, "构建安卓安装包"],
  [37.36, "第一版，交付了"],
  [41.08, "点开用时，回看这次开发"],
  [44.06, "在项目文件里找到安装包"],
];
function desktopHeading(t) {
  const i = Math.max(
    0,
    deskHeading.findLastIndex((v) => v[0] <= t),
  );
  const [s, txt] = deskHeading[i];
  brand(80, 69, false, 0.82);
  transitionLine(
    t,
    s,
    deskHeading[i - 1]?.[1],
    txt,
    960,
    70,
    46,
    navy,
    "center",
  );
  text(
    t < 10.15 ? "示例密钥" : "古法  /  演示项目",
    1833,
    70,
    28,
    blue,
    540,
    "right",
  );
}
// The camera is always cropped from the native 1400 × 900 workspace.
const lensKeys = [
  [2.8, 700, 450, 1.035, 1418],
  [3.8, 700, 390, 1.4, 1596],
  [4.75, 700, 377, 2.17, 1640],
  [5.55, 700, 402, 2.24, 1652],
  [6.93, 699, 425, 2.34, 1668],
  [7.78, 700, 601, 2.06, 1668],
  [7.97, 700, 600, 2.03, 1668],
  [8.57, 700, 450, 1.06, 1450],
  [9.15, 700, 450, 1.06, 1450],
  [9.88, 1025, 705, 1.64, 1630],
  [10.02, 1025, 697, 1.64, 1630],
  [10.58, 700, 450, 1.04, 1450],
  [11.15, 640, 367, 1.468, 1650],
  [11.72, 566, 264, 2.02, 1710],
  [12.38, 510, 269, 2.24, 1730],
  [13.46, 511, 276, 2.34, 1730],
  [14.07, 710, 458, 1.352, 1620],
  [14.78, 913, 653, 1.99, 1670],
  [14.96, 913, 648, 1.99, 1670],
  [15.57, 853, 478, 1.78, 1736],
  [16.43, 850, 478, 2.16, 1772],
  [18.78, 850, 475, 2.216, 1780],
  [21.8, 850, 475, 2.275, 1780],
  [23.3, 850, 479, 2.22, 1776],
  [23.99, 855, 424, 1.92, 1750],
  [24.31, 865, 298, 1.515, 1720],
  [24.91, 877, 216, 2.025, 1730],
  [25.89, 862, 201, 2.128, 1740],
  [27.58, 855, 197, 2.246, 1752],
  [28.69, 851, 200, 2.236, 1752],
  [29.49, 718, 303, 2.944, 1728],
  [30.65, 720, 305, 3.024, 1714],
  [31.37, 831, 375, 1.55, 1657],
  [31.99, 859, 443, 1.177, 1572],
  [32.84, 871, 451, 1.287, 1640],
  [33.96, 1001, 475, 1.693, 1628],
  [34.65, 791, 421, 1.296, 1644],
  [35.41, 743, 304, 2.893, 1699],
  [36.98, 739, 306, 3.019, 1712],
  [37.61, 790, 315, 2.902, 1758],
  [39.85, 785, 317, 2.878, 1758],
  [40.64, 784, 300, 2.842, 1750],
  [41.52, 773, 300, 2.772, 1722],
  [42.44, 760, 318, 2.539, 1718],
  [43.75, 754, 342, 2.52, 1725],
  [44.19, 721, 338, 1.633, 1651],
  [44.84, 528, 282, 1.548, 1665],
  [45.68, 298, 305, 2.365, 1608],
  [46.65, 289, 332, 2.592, 1586],
];
const pathKeys = [
  [3.45, 925, 298, 0],
  [4, 824, 370, 1],
  [4.87, 573, 513, 1],
  [5.02, 573, 513, 1],
  [5.39, 658, 555, 0],
  [7.05, 740, 544, 0],
  [7.31, 818, 623, 1],
  [7.81, 900, 753, 1],
  [7.99, 900, 753, 1],
  [8.4, 918, 697, 0],
  [9.14, 998, 784, 0],
  [9.44, 1082, 857, 1],
  [9.91, 1322, 869, 1],
  [10.05, 1322, 869, 1],
  [10.36, 1233, 759, 0],
  [10.6, 892, 493, 0],
  [10.97, 701, 323, 1],
  [11.68, 518, 219, 1],
  [11.82, 518, 219, 1],
  [12.42, 386, 245, 1],
  [12.51, 386, 245, 1],
  [12.84, 446, 298, 0],
  [13.51, 484, 322, 0],
  [13.92, 655, 495, 1],
  [14.49, 975, 694, 1],
  [14.79, 1062, 749, 1],
  [14.93, 1062, 749, 1],
  [15.28, 861, 631, 0],
  [15.37, 813, 589, 0],
  [15.56, 735, 528, 1],
  [15.89, 570, 455, 1],
  [15.98, 570, 455, 1],
  [16.37, 688, 510, 0],
  [23.1, 970, 591, 0],
  [23.43, 1042, 595, 1],
  [24.01, 1188, 545, 1],
  [24.15, 1188, 545, 1],
  [24.5, 1113, 427, 0],
  [40.71, 719, 450, 0],
  [40.98, 646, 329, 1],
  [41.49, 561, 220, 1],
  [41.61, 561, 220, 1],
  [42.26, 617, 293, 1],
  [42.41, 617, 293, 1],
  [42.78, 693, 361, 0],
  [43.29, 806, 366, 0],
  [43.65, 694, 285, 1],
  [43.94, 562, 220, 1],
  [44.06, 562, 220, 1],
  [44.79, 149, 166, 1],
  [44.94, 149, 166, 1],
  [45.54, 115, 333, 1],
  [45.82, 115, 333, 1],
  [46.18, 179, 392, 0],
];
async function desk(t) {
  background(false);
  desktopHeading(t);
  const [cx, cy, z, w] = at(t, lensKeys),
    box = [(W - w) / 2, 141, w, 890, 25],
    lens = [cx, cy, z];
  const [px, py, opacity] = at(t, pathKeys);
  const click = clicks.find(([s]) => Math.abs(s - t) < 0.47)?.[0] ?? -8;
  shade(...box);
  const shots = await layers(t, desktopKeys);
  // Reveal the browser from its real docking edge, then retract it.
  if ((t >= 31.35 && t <= 31.96) || (t >= 34.73 && t <= 35.27)) {
    const enter = t < 33;
    const left = await image(enter ? "show-done" : "package-running");
    const right = await image(enter ? "preview" : "probe-done");
    camera(box, lens, [[left, 1]]);
    const p = enter ? step(t, 31.35, 31.96) : 1 - step(t, 34.73, 35.27);
    const edge = box[0] + w * (1 - p);
    if (p > 0)
      clip(...box, () => {
        clip(edge, box[1], w * p, box[3], 0, () =>
          camera(box, lens, [[right, 1]]),
        );
        alpha(sin(p * PI), () => rect(edge - 3, box[1], 6, box[3], 0, apricot));
      });
  } else {
    camera(box, lens, shots, (ox, oy, k) =>
      pointer(t, ox, oy, k, px, py, opacity, click),
    );
  }
  rect(...box, null, "#172e4c23", 1.8);
}
// The black and silver edge belongs to the stage. Composite the device only
// once per output frame; double-fading a chassis makes typing flicker.
function device(x, width, focus, angle, draw, center = 540) {
  const z = width / 1080,
    trim = 126,
    left = -width / 2,
    top = (trim - focus) * z,
    h = 2145 * z,
    b = width * 0.023,
    r = 0.072 * width;
  tr(x, center, 1, angle, () => {
    const metal = c.createLinearGradient(left - 8, 0, -left + 8, 0);
    ["#6b7c93", "#e1e8ef", "#7d8a9c", "#e3e8ed", "#76869f"].forEach((k, i) =>
      metal.addColorStop(i / 4, k),
    );
    c.save();
    c.shadowColor = "#03122d4d";
    c.shadowOffsetY = 20;
    c.shadowBlur = 39;
    rect(
      left - b - 4,
      top - b - 4,
      width + 2 * b + 8,
      h + 2 * b + 8,
      r + b + 5,
      metal,
      "#1b263c",
      1.6,
    );
    c.restore();
    rect(left - b, top - b, width + 2 * b, h + 2 * b, r + b, "#101824");
    clip(left, top, width, h, r, () => draw(left, -focus * z, z));
  });
}
function phoneStill(img, x, width, focus, rotation = 0, y = 540) {
  device(
    x,
    width,
    focus,
    rotation,
    (left, top, z) => c.drawImage(img, left, top, 1080 * z, 2400 * z),
    y,
  );
}
async function intro(t, cover = false) {
  background(false);
  const a = cover ? 1 : step(t, -0.56, 0.94),
    q = cover ? 1 : step(t, 0.12, 0.95);
  orbit(t, 1454, 552, 423, false);
  brand(108, 145, false, 1.06);
  tr(107, 0, 1, 0, () => {
    text("你可以用", 0, 333 + 15 * (1 - a), 107, navy, 705);
    text("EasyMint", -7, 514 + 36 * (1 - a), 184, navy, 790);
    text("做什么？", 0, 689 + 49 * (1 - a), 126, navy, 750);
    rect(5, 803, 118 * q, 10, 5, "#e49328");
    alpha(q, () =>
      text("电脑上开发，手机上验收。", 2, 882 + 24 * (1 - q), 48, blue, 550),
    );
  });
  const face = await image("fixed", true);
  phoneStill(
    face,
    1436 + 113 * (1 - a),
    439 + 20 * a,
    1201,
    0.056 + (1 - a) * 0.072 - 0.012 * sin(t * 1.66),
    537 + 14 * (1 - a) - 4 * sin(t * 2.11),
  );
  // The supplied 2D MiBo stays outside the renderer throughout the film.
  photo(
    asset.energy,
    1048,
    725 + 31 * (1 - q) + 9 * sin(t * 3.5),
    378 + 17 * q,
    -0.1 + 0.024 * sin(t * 2.63),
  );
}
const cues = [
  [46.12, "首版装好了。", "拿手机试试。", "打开「古法」"],
  [48.47, "先跑一份", "示例报告。", "点「分析演示」"],
  [52.2, "分数呢？", "跑到屏幕外了。", "首版的评分区太宽"],
  [55.56, "拖到右边，", "名字又没了。", "截个图，告诉 MiBo"],
  [57.34, "给 MiBo", "发张截图。", "让它直接看到问题"],
  [61.12, "再说清楚", "想怎么改。", "五项评分，一屏放下"],
  [66.64, "截图和要求", "一起发出。", "交给已经连接的 MiBo"],
  [68.21, "MiBo 接手，", "交给电脑改。", "继续原来的「古法」项目"],
  [70.52, "修订版", "发回手机了。", "长按安装包，保存到下载目录"],
  [74.65, "安装修订版，", "再试一次。", "同一份分析演示"],
  [78.06, "五项评分，", "一屏看全。", "名字和分数都在"],
  [80.55, "点开一项，", "还能看依据。", "「财报质量」有 12 个分项"],
];
function mobileWords(t) {
  const i = Math.max(
      0,
      cues.findLastIndex((v) => v[0] <= t),
    ),
    row = cues[i];
  const prev = cues[i - 1],
    start = row[0];

  brand(93, 105, true, 0.89);
  transitionLine(t, start, prev?.[1], row[1], 93, 303, 91, paper, "left", 735);
  transitionLine(
    t,
    start,
    prev?.[2],
    row[2],
    91,
    430,
    94,
    apricot,
    "left",
    745,
    0.059,
  );
  transitionLine(
    t,
    start,
    prev?.[3],
    row[3],
    95,
    566,
    39,
    silver,
    "left",
    515,
    0.11,
  );
  const mascot = step(t, 57.6, 58.16) * (1 - step(t, 74.19, 74.63));
  if (mascot > 0)
    alpha(mascot, () => {
      photo(
        asset.maid,
        242,
        804 + 81 * (1 - mascot) + 6 * sin(3 * t) - 19 * bell(t, 70.91, 0.29),
        337,
        0.034 * sin(2.2 * t),
      );
    });
  const note =
    step(t, 46.33, 47.13) * (1 - step(t, 57.12, 57.58) + step(t, 74.69, 75.17));
  alpha(note, () => {
    rect(98, 857, 66, 7, 4, apricot);
    text("古法  /  离线演示", 94, 922, 32, "#cfddf4", 575);
    text("示例数据，不代表实时分析", 94, 976, 28, "#abbfda", 480);
  });
}
// [time, screen center, full-height source focal point, device width]
const mobileLens = [
  [45.9, 1695, 1199, 384],
  [46.9, 1397, 1199, 457],
  [47.43, 1365, 1036, 830],
  [47.71, 1369, 1058, 839],
  [48.17, 1361, 1196, 458],
  [48.83, 1361, 1196, 466],
  [49.55, 1358, 1154, 745],
  [50.42, 1354, 1087, 842],
  [51.59, 1358, 1077, 882],
  [52.07, 1360, 1066, 709],
  [52.88, 1357, 1184, 473],
  [53.47, 1357, 1202, 485],
  [54.58, 1351, 1682, 878],
  [55.46, 1351, 1660, 900],
  [56.64, 1350, 1609, 903],
  [57.43, 1359, 1213, 456],
  [57.77, 1361, 1198, 464],
  [58.36, 1363, 1674, 798],
  [59.18, 1360, 1692, 853],
  [59.6, 1360, 1170, 525],
  [59.94, 1360, 1048, 611],
  [60.52, 1360, 1391, 594],
  [60.98, 1357, 1390, 793],
  [61.53, 1353, 1445, 950],
  [64.52, 1352, 1412, 981],
  [66.29, 1350, 1371, 997],
  [66.47, 1350, 1342, 973],
  [67.05, 1353, 993, 963],
  [67.39, 1355, 965, 955],
  [68.24, 1351, 958, 946],
  [68.52, 1351, 973, 955],
  [69.17, 1355, 1273, 911],
  [70.54, 1354, 1240, 947],
  [70.84, 1354, 1259, 946],
  [71.52, 1359, 1675, 859],
  [72.2, 1356, 1840, 936],
  [73.26, 1356, 1854, 945],
  [73.66, 1355, 2035, 894],
  [74.59, 1359, 2035, 874],
  [75.25, 1358, 1198, 462],
  [75.48, 1359, 1195, 462],
  [76.22, 1352, 1157, 761],
  [76.99, 1353, 1098, 796],
  [77.78, 1357, 1084, 750],
  [78.66, 1356, 1198, 463],
  [79.33, 1357, 1208, 474],
  [80.53, 1358, 1604, 829],
  [80.73, 1358, 1594, 809],
  [81.39, 1358, 790, 817],
  [82.44, 1358, 816, 843],
  [83.37, 1357, 1115, 566],
  [84.16, 1357, 1194, 478],
];
// Keep the original user bubble stationary through list auto-scroll, including
// the keyboard dismissal. Values measured on the full 1080 × 2400 AVD images.
const scroll = {
  posted: 0,
  sent: 646,
  receipt: 272,
  returned: -253,
  "save-1": -350,
};
function projectY(t, id) {
  // The Android navigation region stays on the device during the tracked pan.
  if (t >= 74.59 && id === "save-1") return 1685;
  if (id === "home-new" && t < 75.32) return 1195;
  const y = at(t, mobileLens)[1];
  if (id === "posted") return y;
  return y + (scroll[id] || 0);
}
function touch(t, key, left, top, z) {
  for (const [s, k, tx, ty] of taps) {
    if (k !== key) continue;
    const x = left + z * tx,
      y = top + z * ty;
    if (k === "returned") {
      const on =
        step(t, s - 0.09, s + 0.04) * (1 - step(t, s + 0.68, s + 0.83));
      alpha(on, () => {
        circle(x, y, 16, "#f8a946cf", "#fffbf2", 3);
        arc(
          x,
          y,
          37,
          -PI / 2,
          -PI / 2 + twoPi * step(t, s, s + 0.71),
          apricot,
          6,
        );
      });
    } else press(t, x, y, s, true);
  }
  if (t >= 54.59 && t <= 56.63) {
    const u = clamp((t - 54.74) / 1.69);
    const x = left + (962 - 614 * u) * z,
      y = top + 1645 * z;
    const p = step(t, 54.59, 54.8) * (1 - step(t, 56.39, 56.63));
    alpha(p, () => {
      const trail = c.createLinearGradient(x, y, x + 149, y);
      trail.addColorStop(0, "#ed942baa");
      trail.addColorStop(1, "#ef972200");
      rect(x, y - 7, 149, 14, 7, trail);
      circle(x, y, 22, "#e28a28cc", "#ffffff", 4);
    });
  }
}
async function mobile(t) {
  background(true);
  const [cx, fy, w] = at(t, mobileLens);
  alpha(0.49, () => orbit(t, 1440, 571, 539, true));
  mobileWords(t);
  const index = Math.max(
    0,
    phoneKeys.findLastIndex((v) => v[0] <= t),
  );
  const key = phoneKeys[index][1];
  const shots = await layers(t, phoneKeys, true);
  const inputs = shots.map(([img, amount], n) => {
    const id = phoneKeys[index - shots.length + 1 + n][1];
    return { img, amount, id, center: projectY(t, id) };
  });
  // One chassis with two neighboring full display exposures. Different scroll
  // positions are reconciled on the outgoing bubble using a traveling edge.
  const focus =
    inputs.length === 1
      ? inputs[0].center
      : mix(inputs[0].center, inputs[1].center, inputs[1].amount);
  device(cx, w, focus, 0, (left, top, z) => {
    // Never expose a system bar or the uncovered edge of the adjacent frame.
    const low = 126 + Math.min(H / 2 / z, focus - 126);
    const high = 2271 - Math.min(H / 2 / z, 2271 - focus);
    const place = (p) =>
      c.drawImage(
        p.img,
        left,
        -Math.max(low, Math.min(high, p.center)) * z,
        1080 * z,
        2400 * z,
      );
    for (const [idx, p] of inputs.entries()) {
      const next = idx === 1;
      if (
        next &&
        [
          "receipt",
          "returned",
          "save-1",
          "sent",
          "mi-chat",
          "type-0",
          "home-new",
        ].includes(p.id)
      ) {
        const h = p.amount * (H + 70);
        clip(left, -H / 2, w, h, 0, () => place(p));
        if (["mi-chat", "home-new"].includes(p.id)) {
          const stripe = c.createLinearGradient(
            left,
            h - H / 2 - 77,
            left,
            h - H / 2 + 13,
          );
          stripe.addColorStop(0, "#ffffff00");
          stripe.addColorStop(0.88, "#ffdd95cc");
          stripe.addColorStop(1, apricot);
          alpha(sin(PI * p.amount), () =>
            rect(left, h - H / 2 - 77, w, 90, 0, stripe),
          );
        }
      } else if (next && p.id === "home") {
        const radius = 1470 * p.amount;
        if (radius > 0) {
          c.save();
          circle(0, top + 1047 * z, radius);
          c.clip();
          place(p);
          c.restore();
        }
      } else alpha(p.amount, () => place(p));
    }
    for (const p of inputs) touch(t, p.id, left, -p.center * z, z);
  });
}
async function comparison(t) {
  background(false);
  const q = step(t, 83.64, 84.97),
    hold = step(t, 84.18, 85.09);
  const left = await image("flaw", true),
    right = await image("fixed", true);
  const a = 435 + 7 * step(t, 84.97, 87.95);
  const x1 = 502 - 616 * (1 - q),
    x2 = 1418 + 626 * (1 - q);
  const y = 589;
  phoneStill(left, x1, a, 1198, 0, y);
  phoneStill(right, x2, a, 1198, 0, y);
  alpha(hold, () => {
    text("首版", x1, 72, 48, blue, 690, "center");
    text("修订版", x2, 72, 48, navy, 730, "center");
    rect(x1 - 35, 119, 70, 6, 3, "#9facc1");
    rect(x2 - 35, 119, 70, 6, 3, amber);
  });
  const b = step(t, 84.53, 85.22);
  alpha(b, () => {
    brand(823, 340 + 18 * (1 - b), false, 1.06);
    text("同一份报告", 960, 476 + 30 * (1 - b), 49, navy, 705, "center");
    text("现在一屏看全", 960, 555 + 35 * (1 - b), 57, amber, 750, "center");
    text("古法  /  离线示例数据", 960, 658, 28, blue, 540, "center");
    photo(
      asset.energy,
      960,
      849 + 39 * (1 - b) + 6 * sin(t * 3.2),
      294,
      0.053 * sin(t * 1.4),
    );
  });
}
// A score arc becomes an iris. The later pane change travels along the same
// direction as the data transfer; the final pair opens out from the center.
async function iris(t, s, d, first, last, x, y) {
  const q = step(t, s, s + d),
    r =
      (Math.max(
        Math.hypot(x, y),
        Math.hypot(W - x, y),
        Math.hypot(x, H - y),
        Math.hypot(W - x, H - y),
      ) +
        137) *
      q;
  await first(t);
  circle(x, y, r, "#6f95c7");
  circle(x, y, r - 45, apricot);
  circle(x, y, r - 86, paper);
  if (r > 113) {
    c.save();
    circle(x, y, r - 113);
    c.clip();
    await last(t);
    c.restore();
  }
}
async function split(t) {
  const p = step(t, 83.68, 84.57),
    w = (p * W) / 2;
  await mobile(t);
  c.save();
  c.beginPath();
  c.rect(0, 0, w, H);
  c.rect(W - w, 0, w, H);
  c.clip();
  await comparison(t);
  c.restore();
  const d = 31 * sin(p * PI);
  rect(w - d / 2, 0, d, H, 0, apricot);
  rect(W - w - d / 2, 0, d, H, 0, apricot);
}
async function frame(t) {
  if (t < 2.9) return intro(t);
  if (t < 3.74) return iris(t, 2.9, 0.84, intro, desk, 1302, 325);
  if (t < 45.99) return desk(t);
  if (t < 46.89) return iris(t, 45.99, 0.9, desk, mobile, 408, 590);
  if (t < 83.68) return mobile(t);
  if (t < 84.57) return split(t);
  return comparison(t);
}
require("./encode.cjs")({
  duration,
  frame,
  cover: () => intro(1, true),
  name: "gufa-guide",
});
