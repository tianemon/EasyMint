// Pixel hints are interpreted only at the tool boundary, never by inspecting chat text.
const targets: Record<string, [number, number]> = {
  "720": [1280, 720],
  "720p": [1280, 720],
  hd: [1280, 720],
  "1080": [1920, 1080],
  "1080p": [1920, 1080],
  fhd: [1920, 1080],
  fullhd: [1920, 1080],
  "1440": [2560, 1440],
  "1440p": [2560, 1440],
  qhd: [2560, 1440],
  "2160": [3840, 2160],
  "2160p": [3840, 2160],
  uhd: [3840, 2160],
};
export function imageDimensions(size: unknown, aspect: unknown) {
  const value = String(size ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s/g, "")
    .replace(/[×*]/g, "x");
  const match = /^(\d+)x(\d+)$/.exec(value);
  const ratioParts = typeof aspect === "string" ? /^(\d+)\s*[:：]\s*(\d+)$/.exec(aspect.trim()) : null;
  const ratio = ratioParts ? Number(ratioParts[1]) / Number(ratioParts[2]) : undefined;
  const tier = /^[124]k$/.test(value) ? value.toUpperCase() : undefined;
  const preset = Object.hasOwn(targets, value) ? targets[value] : undefined;
  let pixels: [number, number] | undefined = match ? [Number(match[1]), Number(match[2])] : preset;
  if (preset && ratio && Number.isFinite(ratio)) {
    const h = preset[1];
    pixels = ratio >= 1 ? [Math.round(h * ratio), h] : [h, Math.round(h / ratio)];
  }
  const shape = pixels ? pixels[0] / pixels[1] : ratio;
  return { value, tier, pixels, shape, ratio, preset: !!preset };
}

export function standardRatio(shape: number) {
  const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
  const distance = (r: string) => {
    const [w, h] = r.split(":").map(Number);
    return Math.abs(Math.log((shape * h!) / w!));
  };
  return ratios.sort((a, b) => distance(a) - distance(b))[0]!;
}
