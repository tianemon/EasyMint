export const motions = ["bloom", "sweep", "fan", "curve"] as const;
type Motion = (typeof motions)[number];

// Keep the same selection if the virtual list remounts a running tool.
const choices = new Map<string, Motion>();
export function motionFor(id: string): Motion {
  const prior = choices.get(id);
  if (prior) return prior;
  const motion = motions[Math.floor(Math.random() * motions.length)]!;
  if (choices.size >= 128) choices.delete(choices.keys().next().value!);
  choices.set(id, motion);
  return motion;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
type Scheme = "light" | "dark";
export const dotBackground = { light: "rgb(249,252,249)", dark: "rgb(12,15,20)" };
const darkPalette = [
  [0, 55, 60, 68],
  [0.12, 49, 69, 98],
  [0.38, 37, 90, 168],
  [0.7, 36, 119, 220],
  [0.91, 63, 148, 237],
  [1, 91, 170, 245],
];
const mintPalette = [
  [0, 202, 228, 214],
  [0.12, 178, 224, 200],
  [0.38, 132, 218, 176],
  [0.7, 93, 211, 154],
  [0.91, 110, 226, 165],
  [1, 143, 237, 184],
];
const restingRadius = (2.23 * 2) / 3;
const peakRadius = 4.28;
function makeDots(palette: number[][]) {
  return Array.from({ length: 129 }, (_, index) => {
    const v = index / 128;
    let i = 1;
    while (i < palette.length - 1 && palette[i]![0]! < v) i++;
    const a = palette[i - 1]!,
      b = palette[i]!;
    const u = (v - a[0]!) / (b[0]! - a[0]!);
    const rgb = a.slice(1).map((c, n) => Math.round(c + (b[n + 1]! - c) * u));
    return { color: "rgb(" + rgb.join(",") + ")", radius: restingRadius + (peakRadius - restingRadius) * v ** 0.83 };
  });
}
const palettes = { light: makeDots(mintPalette), dark: makeDots(darkPalette) };

function light(x: number, y: number, r: number) {
  const d2 = (x * x + y * y) / (r * r);
  return d2 < 1 ? (1 - d2) ** 2.65 : 0;
}

export function sampleDots(
  motion: Motion,
  seconds: number,
  plot: (x: number, y: number, radius: number, color: string) => void,
  scheme: Scheme = "dark",
) {
  const dots = palettes[scheme];
  const cycle = 4.36;
  const round = Math.floor(seconds / cycle),
    phase = seconds - round * cycle;
  const side = round % 2 ? -1 : 1;
  const seed = round * 2.39996323 + 0.48;
  const ox = 10 * Math.sin(seed),
    oy = 5 * Math.cos(seed * 1.5);
  const travel = 2.01 + 0.11 * Math.sin(seed + 0.6);
  const t = phase - travel,
    reach = 62 + 3 * Math.cos(seed);
  const merge = smooth((t + 0.29) / 0.46);
  const arrival = smooth(phase / 0.32);
  const trail = [0, 0.09, 0.18, 0.28, 0.39].map((lag) => {
    const f = clamp((phase - lag) / travel);
    const left = 1 - (0.6 * f + 0.4 * smooth(f));
    return { x: 158 * left, y: side * 86 * left, r: reach + 3 * Math.sin(Math.PI * f) };
  });
  const u = clamp((t + 0.095) / (cycle - travel + 0.095));
  const spread = 1 - (1 - u) ** 1.45;
  const sweep = smooth(u / 0.13) * (1 - smooth((u - 0.59) / 0.27));
  const sweepX = 92 - 306 * smooth((u - 0.015) / 0.77);
  const axis = 0.38 + 2.45 * smooth((u + 0.035) / 0.79);
  const fade = 0.94 * (1 - smooth((u - 0.035) / 0.965));
  const wide = motion === "sweep" || motion === "fan";
  const rx = 66 + (wide ? 284 : 222) * spread,
    ry = 41 + (wide ? 164 : 132) * spread;
  for (let row = -6; row <= 6; row++)
    for (let col = -11; col <= 11; col++) {
      const x = col * 13.1 - ox,
        y = row * 13.1 - oy;
      let energy = 0,
        drift = 0;
      if (merge < 1) {
        let spot = 0;
        for (const [i, p] of trail.entries()) {
          const a = light(x - p.x, y - p.y, p.r),
            b = light(x + p.x, y + p.y, p.r);
          const v = a + b - a * b;
          spot = i === 0 ? v : spot + Math.max(0, v - spot) * (0.3 - i * 0.05);
        }
        energy = arrival * spot * (1 - merge);
      }
      if (merge > 0) {
        const radial = Math.hypot(x / rx, y / ry);
        const field = Math.max(0, 1 - radial * radial);
        let weight = field ** 1.65;
        if (motion === "sweep") {
          const top = 0.5 - 0.5 * Math.tanh(y / 23);
          const band = top * Math.exp(-(((x - sweepX) / 76) ** 2)) + (1 - top) * Math.exp(-(((x + sweepX) / 76) ** 2));
          const accent = sweep * smooth(Math.abs(y) / 53);
          weight = weight * (1 - 0.36 * accent) + 0.58 * accent * band * field;
        } else if (motion === "fan") {
          const direction = Math.atan2(-y / ry, x / rx) - axis;
          const fan = Math.cos(direction) ** 2;
          const accent = sweep * smooth(radial / 0.42);
          weight = weight * (1 - 0.58 * accent) + 0.7 * accent * fan * field;
        } else {
          // The curved variant bends only at the outer edge. No orbit or hollow ring.
          const angle = -side * 0.42 * (1 - smooth(spread));
          const turn = motion === "curve" ? angle + side * sweep * (0.64 - 1.62 * smooth(radial)) : angle;
          const across = y * Math.cos(turn) - x * Math.sin(turn);
          const along = x * Math.cos(turn) + y * Math.sin(turn);
          const width = ry * (motion === "curve" ? 1 - 0.23 * sweep : 1);
          weight = Math.max(0, 1 - (along / rx) ** 2 - (across / width) ** 2) ** 1.75;
        }
        energy += merge * fade * weight;
        drift = (1.8 * Math.sin(Math.PI * spread) * weight) / Math.max(48, Math.hypot(x, y));
      }
      const dot = dots[Math.round(clamp(energy) * 128)]!;
      plot(160 + col * 13.1 + x * drift, 90 + row * 13.1 + y * drift, dot.radius, dot.color);
    }
}
