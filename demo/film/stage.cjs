// Editorial stage. Coordinates inside a product always refer to its full page.
// Camera interpolation, masks, pointer and fades happen outside those pages.
const fs = require("node:fs");
const path = require("node:path");
const { createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas");
const { previewDirectory } = require("./guide.cjs");
const pf = fs.globSync(
  "/System/Library/AssetsV2/com_apple_MobileAsset_Font*/**/PingFang.ttc",
)[0];
if (pf) GlobalFonts.registerFromPath(pf, "Ping");
const W = 1920,
  H = 1080,
  canvas = createCanvas(W, H),
  c = canvas.getContext("2d");
const clamp = (x) => Math.max(0, Math.min(x, 1)),
  mix = (a, b, p) => a + (b - a) * p;
const ease = (x) => clamp(x) ** 3 * (10 + clamp(x) * (-15 + 6 * clamp(x)));
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const step = (t, a, b) => ease((t - a) / (b - a));
const bell = (t, s, d) => Math.exp(-(((t - s) / d) ** 2));
const ink = "#143b30",
  rust = "#c34623",
  paper = "#fff9ec",
  mint = "#a1edbd",
  gold = "#ffd58f",
  pine = "#11372d";
const asset = {},
  cache = new Map();
// Shape-preserving cubic spline. Keep velocity across points moving in the
// same direction, stop at intentional holds and reversals.
function at(t, points) {
  if (t <= points[0][0]) return points[0].slice(1);
  let i = points.findIndex((v) => v[0] > t);
  if (i < 0) return points.at(-1).slice(1);
  let a = points[i - 1],
    b = points[i],
    dur = b[0] - a[0],
    u = (t - a[0]) / dur;
  function slope(k, q) {
    const l = points[k - 1],
      m = points[k],
      r = points[k + 1];
    if (!l || !r) return 0;
    const left = (m[q] - l[q]) / (m[0] - l[0]),
      right = (r[q] - m[q]) / (r[0] - m[0]);
    return left * right <= 0 ? 0 : (2 * left * right) / (left + right);
  }
  return a.slice(1).map((v, n) => {
    const k = n + 1;
    return (
      mix(v, b[k], smooth(u)) +
      dur * u * (1 - u) * ((1 - u) * slope(i - 1, k) - u * slope(i, k))
    );
  });
}
function paint(g, x, y, w, h, r, color, border, line = 1) {
  g.beginPath();
  if (r) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
  if (color) {
    g.fillStyle = color;
    g.fill();
  }
  if (border) {
    g.lineWidth = line;
    g.strokeStyle = border;
    g.stroke();
  }
}
const rect = (...args) => paint(c, ...args);
function circle(x, y, r, col, border, width = 1) {
  if (r <= 0) return;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  if (col) {
    c.fillStyle = col;
    c.fill();
  }
  if (border) {
    c.lineWidth = width;
    c.strokeStyle = border;
    c.stroke();
  }
}
function clip(x, y, w, h, r, draw) {
  c.save();
  rect(x, y, w, h, r);
  c.clip();
  draw();
  c.restore();
}
function alpha(p, draw) {
  if (p <= 0.0001) return;
  c.save();
  c.globalAlpha *= clamp(p);
  draw();
  c.restore();
}
function tr(x, y, s, angle, draw) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.scale(s, s);
  draw();
  c.restore();
}
function text(
  str,
  x,
  y,
  n,
  col = ink,
  b = 650,
  align = "left",
  family = "Helvetica Neue",
) {
  c.textAlign = align;
  c.textBaseline = "middle";
  c.font = b + " " + n + 'px "' + family + '","Ping","PingFang SC","Heiti SC"';
  c.fillStyle = col;
  c.fillText(str, x, y);
  return c.measureText(str).width;
}
function rise(str, p, x, y, n, color, b, align = "left") {
  const q = clamp(p);
  if (q <= 0) return;
  clip(-200, y - n * 0.69, 2400, n * 1.43, 0, () =>
    alpha(Math.min(1, q * 1.85), () =>
      text(str, x, y + n * 1.21 * (1 - q), n, color, b, align),
    ),
  );
}
function brand(x, y, dark = false, s = 0.8) {
  tr(x, y, s, 0, () => {
    c.drawImage(dark ? asset.white : asset.black, 0, -21, 44, 42);
    text("EasyMint", 59, 1, 43, dark ? paper : "#171f1a", 730);
  });
}
function shade(x, y, w, h, r = 28, dark = false) {
  c.save();
  c.shadowColor = dark ? "#00100763" : "#342c202e";
  c.shadowBlur = 33;
  c.shadowOffsetY = 17;
  rect(x, y, w, h, r, dark ? "#14231e" : "#ffffff");
  c.restore();
}
function photo(img, cx, cy, size, angle = 0) {
  tr(cx, cy, size, angle, () => {
    const h = img.height / img.width;
    c.drawImage(img, -0.5, -h * 0.5, 1, h);
  });
}
function backdrop(dark) {
  const plate = createCanvas(W, H),
    g = plate.getContext("2d");
  const gr = g.createLinearGradient(0, H, W, 0);
  const colors = dark
    ? ["#0a2c26", "#133f35", "#164e40"]
    : ["#fff4dc", "#fffaf0", "#eef7df"];
  colors.forEach((v, i) => gr.addColorStop(i * 0.5, v));
  g.fillStyle = gr;
  g.fillRect(0, 0, W, H);
  function light(x, y, r, rgb) {
    const a = g.createRadialGradient(x, y, 0, x, y, r);
    a.addColorStop(0, rgb + "58");
    a.addColorStop(1, rgb + "00");
    g.fillStyle = a;
    g.fillRect(0, 0, W, H);
  }
  light(50, 1010, 980, dark ? "#267754" : "#f6cfa4");
  light(1760, 130, 819, dark ? "#317c61" : "#daefd9");
  // Very fine stipple keeps the paper and dark gradients clean on large screens.
  let seed = 2718;
  const pixels = g.getImageData(0, 0, W, H);
  for (let i = 0; i < pixels.data.length; i += 4) {
    let noise = ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 4;
    for (let j = 0; j < 3; j++) pixels.data[i + j] += noise;
  }
  g.putImageData(pixels, 0, 0);
  return plate;
}
async function init() {
  const demo = path.resolve(__dirname, "..");
  for (const name of ["energy", "maid"])
    asset[name] = await loadImage(path.join(demo, "characters", name + ".png"));
  asset.pointer = await loadImage(path.join(__dirname, "pointer.svg"));
  for (const [id, k] of [
    ["black", "黑"],
    ["white", "白"],
  ]) {
    const brand = fs.readFileSync(
      path.resolve(demo, "../assets/icon/M-标志-" + k + ".svg"),
      "utf8",
    );
    asset[id] = await loadImage(Buffer.from(brand.replace(/<rect[^>]+>/, "")));
  }
  asset.light = backdrop(false);
  asset.dark = backdrop(true);
}
async function image(name, phone = false) {
  const k = (phone ? "mobile/" : "desktop/") + name;
  if (!cache.has(k)) {
    const web = phone && !process.env.EM_PHONE_DIR;
    const dir = phone
      ? process.env.EM_PHONE_DIR ||
        path.join(__dirname, "../mobile", previewDirectory(name))
      : process.env.EM_CAPTURE_DIR;
    const img = await loadImage(
      path.resolve(dir, name + (web ? ".webp" : ".png")),
    );
    const [w, h] = phone ? (web ? [810, 1800] : [1080, 2400]) : [2800, 1800];
    if (img.width !== w || img.height !== h)
      throw Error("Full frame required for " + k);
    if (cache.size >= 9) {
      cache.delete(cache.keys().next().value);
      global.gc?.();
    }
    cache.set(k, img);
  }
  return cache.get(k);
}
// Resolve the two neighboring full frames and the fraction of the exposure.
// Text crosses a few output frames. Real animation samples are linearly retimed.
async function layers(t, keys, phone = false) {
  let i = Math.max(
      0,
      keys.findLastIndex((v) => t >= v[0]),
    ),
    [start, name, span = 0.1, mode] = keys[i];
  let f = i ? clamp((t - start) / span) : 1;
  if (mode !== "linear") f = smooth(f);
  const a = await image(name, phone);
  if (f >= 1) return [[a, 1]];
  return [
    [await image(keys[i - 1][1], phone), 1],
    [a, f],
  ];
}
function drawLayers(images, x, y, w, h) {
  for (const [img, f] of images) {
    if (f > 0) alpha(f, () => c.drawImage(img, x, y, w, h));
  }
}
function camera(box, lens, images, drawPointer) {
  const [x, y, w, h, r] = box;
  let [cx, cy, z] = lens;
  z = Math.max(z, w / 1400, h / 900);
  cx = Math.min(1400 - w / (2 * z), Math.max(w / (2 * z), cx));
  cy = Math.min(900 - h / (2 * z), Math.max(h / (2 * z), cy));
  const ox = x + w * 0.5 - cx * z,
    oy = y + h * 0.5 - cy * z;
  clip(x, y, w, h, r, () => {
    drawLayers(images, ox, oy, 1400 * z, 900 * z);
    if (drawPointer) drawPointer(ox, oy, z);
  });
  return [ox, oy, z];
}
function press(t, x, y, when, touch = false) {
  const age = t - when;
  if (age < -0.115 || age > 0.44) return;
  const q = smooth((age + 0.01) / 0.39);
  alpha(step(age, -0.115, 0) * (1 - q), () => {
    circle(x, y, 20 + 42 * q, "#fe9e2a20", "#fffbdf", 7 - 3 * q);
    circle(x, y, 18 + 42 * q, null, "#ec6c31", 4 - 2.5 * q);
    if (touch) circle(x, y, 16 * (1 - 0.55 * q), "#ef803bde", "#fff9ed", 3);
  });
}
function pointer(t, ox, oy, z, x, y, opacity, when) {
  if (opacity <= 0) return;
  const tx = ox + x * z,
    ty = oy + y * z;
  const k =
    1 - 0.18 * bell(t, when, 0.065) + 0.055 * bell(t, when + 0.097, 0.072);
  alpha(opacity, () => {
    press(t, tx, ty, when);
    tr(tx, ty, k, 0, () => {
      c.shadowColor = "#07120d66";
      c.shadowBlur = 4;
      c.shadowOffsetY = 3;
      c.drawImage(asset.pointer, -7.25, -7.25, 55, 55);
    });
  });
}
module.exports = {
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
};
