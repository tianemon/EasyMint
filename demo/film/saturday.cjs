// Saturday morning · D major. Plucked strings, soft keys, bass, brushed kit.
const gufa = process.env.EM_FILM_CASE === "gufa";
const fs = require("fs"),
  { duration, typing, clicks, taps } = require(
    gufa ? "./gufa.cjs" : "./guide.cjs",
  ),
  rate = 48000,
  N = duration * rate,
  T = 2 * Math.PI,
  S = Math.sin,
  E = Math.exp;
let seed = 4801;
const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741824 - 1,
  r = () => noise() * 0.008,
  f = (n) => 440 * 2 ** ((n - 69) / 12),
  cl = (x) => Math.min(1, Math.max(x, 0));
const mix = new Float32Array(N * 2),
  rhythm = new Float32Array(N * 2);
function sound(b, t, len, v, pan, fn) {
  const offset = Math.round(rate * t),
    l = v * Math.sqrt(1 - pan),
    h = v * Math.sqrt(1 + pan);
  for (let k = 0; k < len * rate && k + offset < N; k++) {
    let u = k / rate,
      y = fn(u, u / len) * cl((len - u) * 65);
    if (k + offset >= 0) {
      let q = (k + offset) * 2;
      b[q] += l * y;
      b[q + 1] += h * y;
    }
  }
}
function acoustic(t, n, len, v, p) {
  let hz = f(n),
    w = T * hz,
    delay = rate / hz - 0.5,
    m = Math.floor(delay),
    part = delay - m,
    buf = new Float32Array(m + 2),
    k = 0,
    prev = 0;
  let phase = noise() * 0.037;
  for (let j = 0; j < buf.length; j++) {
    let a = (T * j) / (m + 0.5);
    buf[j] =
      0.68 * S(a) +
      0.28 * S(2 * a) +
      0.17 * S(3 * a + 0.28) +
      0.08 * S(5 * a) +
      noise() * 0.27;
  }
  sound(mix, t, len, v, p, (u, q) => {
    let a = w * (u + phase * 0.009 * (1 - E(-40 * u))),
      j = (k + 2) % buf.length,
      i = (k + 1) % buf.length;
    let y = buf[j] * (1 - part) + buf[i] * part;
    buf[k] = (y + prev) * 0.4978;
    prev = y;
    k = (k + 1) % buf.length;
    return (
      cl(u * 510) *
      cl((1 - q) * 7) *
      (0.55 * y * E(-1.9 * u) +
        (0.57 * S(a) + 0.22 * S(a * 2.003) + 0.17 * S(a * 3.004) * E(-7 * u)) *
          E(-2.95 * u))
    );
  });
}
function keys(t, n, d, v, p) {
  const w = T * f(n);
  sound(mix, t, d, v, p, (u, q) => {
    let a = w * u;
    return (
      cl(u * 124) *
      cl((1 - q) * 4) *
      E(-u * 1.88) *
      (S(a + 0.64 * S(2 * a) * E(-10 * u)) +
        0.35 * S(1.003 * a) +
        0.21 * S(2.004 * a) * E(-1.3 * u) +
        0.058 * S(a * 5.02) * E(-5 * u))
    );
  });
}
function bass(t, n, d, v) {
  const w = T * f(n);
  sound(mix, t, d, 0.193 * v, 0.03, (u, q) => {
    let a = w * u + 0.19 * S(19 * u) * E(-24 * u);
    return (
      (0.91 * S(a) +
        0.35 * S(2 * a) +
        0.16 * S(3 * a) * E(-8 * u) +
        noise() * 0.083 * E(-63 * u)) *
      cl(u * 137) *
      E(-u * 1.95) *
      cl((1 - q) * 5)
    );
  });
}
function reed(t, n, d, v, p) {
  let w = T * f(n);
  sound(mix, t, d, v, p, (u, q) => {
    let a =
      w * (u - 0.00072 * (1 - E(-58 * u))) + 0.107 * S(32 * u) * cl(u * 2);
    return (
      cl(u * 17) *
      cl(5.6 * (1 - q)) *
      E(-u * 0.58) *
      (0.89 * S(a) +
        0.25 * S(2.001 * a) +
        0.19 * S(3.006 * a) +
        0.037 * noise() * E(-1.8 * u))
    );
  });
}
function kick(t, v) {
  sound(
    rhythm,
    t,
    0.31,
    0.3 * v,
    0,
    (u) => S(T * (55 * u + 1.85 * (1 - E(-48 * u)))) * E(-14 * u),
  );
}
function brush(t, d, v, p) {
  let a = 0,
    b = 0;
  sound(rhythm, t, d, 0.116 * v, p, (u, q) => {
    let s = noise();
    a += 0.73 * (s - a);
    b += 0.21 * (s - b);
    return (a - b) * E(-4 * q) * cl(u * 45);
  });
}
function shaker(t, v, p) {
  let s = 0;
  sound(rhythm, t, 0.116, 0.032 * v, p, (u, q) => {
    let b = noise(),
      a = b - s;
    s = b;
    return a * E((-4 * u) / 0.09) * cl(u * 360);
  });
}
function rim(t, v) {
  sound(
    rhythm,
    t,
    0.126,
    0.063 * v,
    0.14,
    (u) => (S(u * 2857) + 0.68 * S(5987 * u) + 0.28 * noise()) * E(-66 * u),
  );
}
function pad(t, n, d, p) {
  let w = T * f(n);
  sound(
    mix,
    t,
    d,
    0.021,
    p,
    (u, q) =>
      cl(u * 2.3) *
      cl(4 * (1 - q)) *
      (S(w * u) + 0.64 * S(1.004 * w * u) + 0.29 * S(w * 1.997 * u)),
  );
}
const cadences = [
  [
    [38, 54, 57, 61, 64],
    [35, 54, 57, 59, 62],
    [40, 55, 59, 62, 66],
    [33, 55, 59, 61, 66],
  ],
  [
    [43, 54, 57, 59, 62],
    [42, 52, 57, 61, 64],
    [40, 55, 59, 62, 66],
    [33, 55, 57, 61, 64],
  ],
  [
    [35, 50, 54, 57, 61],
    [42, 52, 56, 57, 61],
    [43, 50, 54, 57, 59],
    [33, 49, 55, 59, 64],
  ],
  [
    [38, 54, 57, 59, 64],
    [36, 52, 55, 58, 62],
    [35, 51, 54, 57, 62],
    [40, 50, 55, 59, 62],
  ],
];
const motifs = [
  [
    [0, 2, 3],
    [3, 3, 1.55],
    [5, 4, 3.4],
    [10, 3, 2],
    [13, 2, 2],
  ],
  [
    [0, 1, 4],
    [4, 2, 2],
    [7, 3, 3.2],
    [12, 4, 3],
  ],
  [
    [0, 4, 6],
    [8, 3, 1.7],
    [11, 2, 1.8],
    [14, 3, 1.7],
  ],
  [
    [1, 3, 2],
    [5, 2, 3],
    [10, 1, 5],
  ],
  [
    [0, 2, 3],
    [4, 4, 5],
    [12, 3, 3],
  ],
  [
    [3, 2, 3],
    [6, 1, 2],
    [9, 2, 3.5],
    [14, 3, 2.5],
  ],
  [
    [0, 4, 7],
    [9, 3, 3],
    [13, 1, 2],
  ],
  [
    [0, 3, 3],
    [4, 2, 3],
    [8, 1, 6],
  ],
];
// Leave two bars for a resolving tag. The incoming package recaps the
// lead from the desktop, with lighter instrumentation under the two drafts.
const step = gufa ? 0.55 : 0.5;
const bars = Math.round(duration / (4 * step)) - 2;
for (let bar = 0; bar < bars; bar++) {
  const group = (gufa ? [1, 0, 2, 3, 0, 1, 3, 2, 1, 0] : [0, 1, 2, 0, 1, 0])[
    Math.floor(bar / 4)
  ];
  let chord = cadences[group][bar % 4],
    start = bar * step * 4;
  let time = (k) => start + (k * step) / 4 + (k % 2 ? 0.012 : 0) + r();
  let thin = (
    gufa ? [1, 4, 10, 11, 16, 20, 25, 30, 33, 37] : [0, 5, 9, 13, 16, 20]
  ).includes(bar);
  let mellow = (
    gufa
      ? [2, 3, 7, 8, 9, 13, 14, 18, 19, 21, 22, 25, 26, 27, 28, 29, 32, 36]
      : [3, 4, 10, 11, 12, 17, 18, 19]
  ).includes(bar);
  let mode = [1, 1, 0, 0, 2, 1, 0, 2, 1, 0, 2, 1, 1, 0, 1, 0, 1, 2, 2, 1, 0, 0][
    gufa ? (bar + 7) % 22 : bar
  ];
  bass(time(0), chord[0], 0.9, 1);
  bass(time(8), chord[0] + 7, 0.72, 0.77);
  if (!thin && bar % 2) bass(time(14), chord[0] + 12, 0.231, 0.62);
  for (let i = 1; i < 5; i++) {
    let p = (i - 2.5) * 0.34;
    if (mellow || bar === bars - 1) pad(start, chord[i], 2.35, -p);
    keys(time(0) + 0.019 * i, chord[i], 1.69, 0.036, p);
    if (!thin) keys(time(9) + i * 0.009, chord[i], 1.07, 0.032, -p);
    for (let at of thin
      ? [3, 9]
      : mellow
        ? [3, 6, 11, 14]
        : [0, 3, 6, 10, 12, 15])
      acoustic(
        time(at) + i * 0.009,
        chord[i] + 0,
        at % 3 === 0 ? 0.323 : 0.49,
        0.038,
        i % 2 ? 0.48 : -0.59,
      );
  }
  if (!thin && bar > 0) {
    kick(time(0), 0.82);
    kick(time(8), 0.59);
    if (!mellow) kick(time(6), 0.4);
    for (const j of [4, 12]) {
      brush(time(j), 0.2, 0.8, 0.11);
      if (bar % 4 === 2 || !mellow) rim(time(j), 0.29);
    }
    for (const j of [2, 6, 10, 14]) shaker(time(j), 0.59, -0.3);
  }
  if (thin) brush(time(11), 0.7, 0.46, 0.25);
  for (const [k, i, h] of motifs[(bar + group * 2 + (gufa ? 3 : 0)) % 8]) {
    if ((thin && k >= 9) || (mellow && k === 0 && bar % 2)) continue;
    const t = time(k),
      n = chord[i] + 12,
      len = (h * step) / 4;
    if (mode === 0) {
      keys(t, n, len + 0.46, 0.088, -0.07);
      acoustic(t + 0.017, n - 12, len + 0.15, 0.062, 0.29);
    }
    if (mode === 1) {
      acoustic(t, n, len + 0.29, 0.127, 0.17);
      keys(t + 0.012, n - 12, len + 0.32, 0.071, -0.21);
    }
    if (mode === 2) {
      reed(t, n - 12, len + 0.1, 0.083, 0.05);
      keys(t + 0.015, n, len + 0.39, 0.061, -0.06);
    }
  }
  if (!thin && bar % 4 === 2)
    for (const [i, n] of [2, 3, 4].entries())
      acoustic(time(10 + i * 2), chord[n], 0.45, 0.046, -0.33);
}
const finale = bars * 4 * step;
for (const [i, n] of [52, 55, 59, 62, 66, 71].entries()) {
  acoustic(finale + i * 0.032, n, 1.1, 0.078, -0.24 + i * 0.08);
  keys(finale + step * 1.96 + i * 0.027, n - 2, 0.9, 0.066, 0.21);
}
for (const [i, n] of [38, 50, 54, 57, 61, 64, 69, 74].entries()) {
  const p = (i - 3.5) * 0.15;
  acoustic(finale + step * 3.94 + i * 0.026, n, 1.95, 0.098, p);
  keys(finale + step * 4.28 + i * 0.013, n, 1.93, 0.067, -p);
}
for (const [i, n] of [76, 73, 69, 66, 64, 62].entries())
  keys(finale + 0.027 + i * 0.62 * step, n, 0.83, 0.087, 0.03);
bass(finale, 40, 0.83, 0.82);
bass(finale + 2 * step, 33, 0.79, 0.84);
bass(finale + 4 * step, 38, 1.85, 0.97);
function touch(t, vol, n, pan) {
  let last = 0;
  sound(rhythm, t, 0.072, vol, pan, (u, q) => {
    last += 0.41 * (noise() - last);
    return (
      (last * 0.83 + S(T * n * u) * 0.52 + S(T * 1.38 * n * u) * 0.23) *
      E(-85 * u) *
      cl(u * 2500)
    );
  });
}
// Strokes are irregular, very short and dry. No repeated high-pitched tick.
for (const [name, events] of Object.entries(typing)) {
  if (name === "reply") continue;
  for (const [i, t] of events.entries()) {
    if (i % 7 === 3 || (name === "draft" && i % 5 === 2)) continue;
    const power = name === "phone" ? 0.037 : 0.055;
    touch(
      t + 0.024,
      power * (1 + noise() * 0.31),
      288 + noise() * 102 + 60 * (i % 3),
      0.23 * noise(),
    );
    if (i % 3 === 1) touch(t + 0.048, 0.022, 534 + noise() * 82, 0.29);
  }
}
for (const [t] of clicks) touch(t, 0.082, 576 + noise() * 110, 0.1);
for (const [t] of taps) touch(t, 0.086, 362 + noise() * 72, 0.25);
for (const [t, n] of gufa
  ? [
      [8.08, 76],
      [14.98, 69],
      [25.87, 69],
      [31.75, 74],
      [37.36, 76],
      [40.52, 81],
      [45.12, 78],
      [47.73, 69],
      [52.59, 74],
      [57.91, 78],
      [60.85, 74],
      [66.53, 69],
      [68.45, 74],
      [70.87, 78],
      [73.27, 81],
      [78.43, 74],
      [80.71, 78],
      [84.67, 81],
    ]
  : [
      [1.1, 74],
      [1.67, 78],
      [16.59, 69],
      [17.69, 74],
      [30.46, 78],
      [33.08, 81],
      [38.84, 74],
      [40.09, 78],
      [42.78, 69],
      [43.78, 74],
      [45.64, 78],
    ]) {
  keys(t, n, 0.51, 0.091, 0.2);
  acoustic(t + 0.06, n - 12, 0.34, 0.067, -0.19);
}
function swish(center, d, strength, rev = false) {
  let fast = 0,
    slow = 0;
  sound(rhythm, center - d * 0.54, d, strength * 0.57, 0.04, (u, k) => {
    const q = rev ? 1 - k : k;
    const phase = S(Math.PI * k);
    fast += (0.07 + 0.27 * q) * (noise() - fast);
    slow += 0.029 * (fast - slow);
    return (fast - slow) * phase ** 3;
  });
}
for (const [t, d, v] of gufa
  ? [
      [3.31, 0.79, 0.165],
      [10.09, 0.51, 0.102],
      [11.86, 0.52, 0.079],
      [14.99, 0.55, 0.091],
      [24.28, 0.58, 0.122],
      [31.59, 0.74, 0.118],
      [34.94, 0.58, 0.116],
      [42.53, 0.44, 0.067],
      [46.38, 0.82, 0.177],
      [47.82, 0.45, 0.103],
      [52.36, 0.72, 0.074],
      [55.62, 1.61, 0.06],
      [57.64, 0.65, 0.158],
      [59.39, 0.47, 0.093],
      [60.78, 0.44, 0.07],
      [66.64, 0.46, 0.088],
      [70.82, 0.61, 0.083],
      [75.02, 0.7, 0.143],
      [78.23, 0.54, 0.071],
      [80.8, 0.53, 0.087],
      [84.16, 0.93, 0.184],
    ]
  : [
      [2.42, 0.72, 0.18],
      [5.61, 0.38, 0.066],
      [11.91, 0.59, 0.122],
      [14.97, 0.57, 0.125],
      [19.68, 0.76, 0.123],
      [20.62, 0.52, 0.082],
      [22.12, 0.43, 0.064],
      [24.9, 0.44, 0.065],
      [27.29, 0.76, 0.195],
      [29.16, 0.36, 0.091],
      [30.81, 0.37, 0.106],
      [32.1, 0.4, 0.1],
      [33.62, 0.86, 0.143],
      [38.03, 0.27, 0.079],
      [39.98, 0.36, 0.062],
      [41.45, 0.77, 0.195],
      [45.34, 0.77, 0.184],
    ]) {
  swish(t, d, v);
  if (v > 0.16) swish(t + 0.154, d * 0.8, v * 0.65, true);
}
let delay = [1409, 1763, 2145, 3043, 3877].map((n) => new Float32Array(n * 2)),
  pcm = Buffer.alloc(N * 4);
for (let i = 0; i < N * 2; i++) {
  let r = 0;
  for (let d of delay) {
    let j = i % d.length,
      s = d[j];
    r += s;
    d[j] = mix[i] * 0.16 + s * 0.67;
  }
  let x =
    (mix[i] + rhythm[i] + r * 0.2) * cl(i / 1600) * cl((N * 2 - i) / 86000);
  pcm.writeInt16LE(Math.round(28460 * Math.tanh(x * 1.97)), i * 2);
}
fs.writeFileSync(process.env.SCRATCH + "/saturday.pcm", pcm);
