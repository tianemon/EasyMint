import { same, type AssetRef, type Box, type Layer, type Sheet } from "@shared/paper/model";
import { uid, type Words } from "../../../renderer/src/components/paper/common";
import { bookshop, breakfast, garden, line, railway, shape, specimen } from "./illustrations";
import { overlaps } from "./geometry";
import { layouts, makeLayout, type Illustration, type Layout } from "./layouts";
import { artId, bodyId, dateId, templateKey, templateLabel, templates, titleId } from "./template-labels";
export { templates } from "./template-labels";
export type Template = (typeof templates)[number] | "blank";
type Print = Exclude<Template, Layout | "blank">;
export function classic(key: Template): key is Layout {
  return key === "essay" || key === "wide" || key === "postcard" || key === "pair";
}
const palettes: Record<Print, { paper: string; ink: string; accent: string }> = {
  rail: { paper: "#FAF1D9", ink: "#173949", accent: "#BD4634" },
  flora: { paper: "#FAF6E8", ink: "#37472D", accent: "#AD4B30" },
  cinema: { paper: "#172234", ink: "#FFF2D4", accent: "#F6B761" },
  album: { paper: "#FFF8ED", ink: "#453432", accent: "#9D4832" },
  garden: { paper: "#E4F0D9", ink: "#214735", accent: "#874327" },
};
export function templatePaper(key: Template) {
  return key === "blank" || classic(key) ? "#FFFFFF" : palettes[key].paper;
}

export function darkPaper(hex: string) {
  const color = parseInt(hex.slice(1), 16);
  return 0.299 * (color >> 16) + 0.587 * ((color >> 8) & 255) + 0.114 * (color & 255) < 146;
}
type Frame = [x: number, y: number, width: number, height: number];
function rect(sheet: Sheet, [x, y, width, height]: Frame): Box {
  return { x: x * sheet.width, y: y * sheet.height, w: width * sheet.width, h: height * sheet.height };
}

// Keep the words intact in one editable layer. Leave a small allowance for
// different system fonts when the same page opens on Android and macOS.
export function fitText(text: string, box: Box, size: number) {
  const units = text
    .split("\n")
    .map((row) => Array.from(row).reduce((n, char) => n + (/[ -~]/.test(char) ? 0.71 : 1.04), 0));
  const fits = (s: number) =>
    units.reduce((n, length) => n + Math.max(1, Math.ceil(length / Math.max(1, Math.floor(box.w / s)))), 0) *
      1.3 *
      s <=
    box.h;
  if (fits(size)) return size;
  let min = 0,
    max = size;
  for (let i = 0; i < 16; i++) {
    const mid = (min + max) / 2;
    if (fits(mid)) min = mid;
    else max = mid;
  }
  return Math.max(0.1, Math.floor(min * 10) / 10);
}

function writingFrame(sheet: Sheet, key: Template): Frame {
  const side = sheet.width >= sheet.height;
  switch (key) {
    case "blank":
      return [0.09, 0.09, 0.82, 0.82];
    case "essay":
      return sheet.width > sheet.height ? [0.08, 0.27, 0.4, 0.63] : [0.08, 0.605, 0.84, 0.32];
    case "flora":
      return side ? [0.085, 0.394, 0.36, 0.485] : [0.085, 0.736, 0.82, 0.153];
    case "rail":
      return [0.065, 0.78, 0.62, 0.17];
    case "cinema":
      return [0.072, 0.813, 0.856, 0.154];
    case "garden":
      return side ? [0.089, 0.568, 0.34, 0.23] : [0.093, 0.746, 0.814, 0.164];
    case "album":
      return side ? [0.121, 0.367, 0.288, 0.513] : [0.123, 0.745, 0.784, 0.19];
    default:
      return [0.07, 0.758, 0.605, 0.194];
  }
}

// A real, named date layer makes the writing area discoverable after reopening
// without adding a hidden placeholder to the user's document or changing its schema.
export function openWritingSpace(sheet: Sheet, words: Words): Layer | undefined {
  const key = templateKey(sheet) ?? unmarkedLayout(sheet, words)?.key;
  if (!key) return;
  const box = rect(sheet, writingFrame(sheet, key));
  if (sheet.layers.some((l) => l.kind !== "rect" && overlaps(l, box))) return;
  return captionLayer(sheet, key, words.typeHere);
}

function captionLayer(sheet: Sheet, key: Template, text: string): Layer {
  const box = rect(sheet, writingFrame(sheet, key));
  const palette = classic(key) || key === "blank" ? undefined : palettes[key];
  const isDark = darkPaper(sheet.color);
  const ink = palette && isDark === darkPaper(palette.paper) ? palette.ink : isDark ? "#FFF4DA" : "#242D34";
  return {
    id: uid(),
    kind: "text",
    label: bodyId,
    ...box,
    text,
    ink,
    font: key === "album" ? "pen" : key === "flora" ? "serif" : "sans",
    size: fitText(text, box, 0.033 * Math.min(sheet.width, sheet.height)),
  };
}

export function asPhoto(layer: Layer, asset: AssetRef): Layer {
  const { id, x, y, w, h, angle, alpha } = layer;
  return { id, kind: "photo", label: asset.name, x, y, w, h, angle, alpha, asset };
}

export function templateLayers(sheet: Sheet, key: Template, art: Illustration, words: Words, body = ""): Layer[] {
  if (key === "blank") return body.trim() ? [captionLayer(sheet, key, body)] : [];
  const pictureLabel = artId(key);
  const { width: w, height: h, date, title } = sheet;
  const unit = Math.min(w, h);
  const landscape = w > h;
  const lightInk = darkPaper(sheet.color);
  const palette = classic(key) ? undefined : palettes[key];
  const invert = palette && darkPaper(palette.paper) !== lightInk;
  const ink = palette && !invert ? palette.ink : lightInk ? "#FFF4DA" : "#242D34";
  const accent = palette && !invert ? palette.accent : lightInk ? "#FADDA1" : "#784D37";
  const parts: Layer[] = [];
  const addText = (
    value: string,
    frame: Frame,
    size: number,
    font: Layer["font"],
    color = ink,
    align: Layer["align"] = "left",
  ) => {
    if (!value.trim()) return;
    const box = rect(sheet, frame);
    parts.push({
      id: uid(),
      kind: "text",
      ...box,
      text: value,
      ink: color,
      font,
      align,
      size: fitText(value, box, size * unit),
    });
  };
  function artFrame(frame: Frame, draw: (aspect: number) => Layer[], angle = 0) {
    const box = rect(sheet, frame);
    parts.push({
      id: uid(),
      kind: "group",
      label: pictureLabel,
      ...box,
      angle,
      clip: true,
      children: draw(box.w / box.h),
    });
  }
  function strip(frame: Frame, color: string, alpha = 1) {
    parts.push({ ...shape("M0 0H1000V1000H0Z", color, alpha), ...rect(sheet, frame) });
  }
  function stroke(frame: Frame, d: string, color: string, weight: number, alpha = 1) {
    parts.push({ ...line(d, color, weight, alpha), ...rect(sheet, frame) });
  }
  const dateTag = (frame: Frame) => addText(date, frame, 0.026, "mono", accent);
  const headline = (frame: Frame, sz = 0.075, font: Layer["font"] = "serif") => addText(title, frame, sz, font);
  if (classic(key)) {
    const classicLayers = makeLayout(sheet, key, art, words);
    const heading = classicLayers.at(-1);
    if (heading?.kind === "text" && title && heading.text === title) {
      // Leave room for a second line in longer headings, including Latin titles.
      heading.h = (key === "essay" ? 0.094 : key === "postcard" ? 0.08 : 0.112) * h;
      heading.size = fitText(title, heading, (key === "essay" ? 0.064 : 0.078) * unit);
    }
    parts.push(...classicLayers);
  } else if (key === "flora") {
    // The field guide has a large botanical plate and a narrow specimen label.
    const side = w >= h;
    strip([0.051, 0.068, 0.006, 0.09], accent);
    dateTag([0.086, 0.06, 0.38, 0.042]);
    headline([0.085, 0.108, side ? 0.43 : 0.82, 0.117], 0.07);
    artFrame(side ? [0.47, 0.075, 0.5, 0.825] : [0.326, 0.208, 0.643, 0.525], specimen);
    const seal = unit * 0.096;
    parts.push({
      kind: "stamp",
      id: uid(),
      x: w * 0.085,
      y: h * (side ? 0.248 : 0.31),
      w: seal,
      h: seal,
      text: date.slice(5),
      angle: -9,
      ink: accent,
      size: unit * 0.019,
      weight: 2.1,
    });
    stroke([0.085, 0.912, 0.83, 0.024], "M0 480H832 M869 480H1000", ink, unit * 0.0018, 0.58);
  } else if (key === "rail") {
    const start = landscape ? 0.265 : 0.235;
    strip([0, 0, 1, 0.015], accent);
    dateTag([0.069, 0.054, 0.53, 0.047]);
    headline([0.065, 0.097, 0.857, start - 0.113], 0.085, "sans");
    // Small route diagram and a perforated rail ticket.
    stroke([0.717, 0.058, 0.21, 0.026], "M0 500H1000", ink, unit * 0.004);
    for (let i = 0; i < 3; i++) {
      const r = unit * (i === 1 ? 0.007 : 0.009);
      parts.push({
        kind: "ellipse",
        id: uid(),
        x: (0.717 + i * 0.105) * w - r,
        y: 0.071 * h - r,
        w: r * 2,
        h: r * 2,
        color: i === 1 ? sheet.color : accent,
        ink: accent,
        weight: 2,
      });
    }
    artFrame([0, start, 1, 0.715 - start], railway);
    const cut = Array.from({ length: 26 }, (_, i) => "M" + i * 39 + " 500h18").join(" ");
    stroke([0.01, 0.737, 0.98, 0.016], cut, ink, unit * 0.002, 0.45);
    const bars = Array.from(
      { length: 26 },
      (_, i) =>
        "M" +
        i * 39 +
        " 0h" +
        [20, 12, 26, 8, 8, 15, 28][i % 7] +
        "v1000h-" +
        [20, 12, 26, 8, 8, 15, 28][i % 7] +
        "Z",
    ).join(" ");
    parts.push({ ...shape(bars, ink), ...rect(sheet, [0.752, 0.79, 0.18, 0.075]) });
    addText(date.replaceAll("-", ""), [0.74, 0.881, 0.202, 0.054], 0.022, "mono", ink, "center");
  } else if (key === "cinema") {
    const film = Array.from({ length: 20 }, (_, i) => "M" + (i * 50 + 9) + " 0h32v1000h-32Z").join(" ");
    for (const y of [0.054, 0.588])
      parts.push({ ...shape(film, ink, 0.75), ...rect(sheet, [0.047, y, 0.906, 0.018]) });
    artFrame([0.048, 0.093, 0.904, 0.474], bookshop);
    dateTag([0.072, 0.65, 0.386, 0.04]);
    headline([0.07, 0.699, 0.86, 0.103]);
    strip([0.748, 0.664, 0.18, 0.0025], accent);
  } else if (key === "garden") {
    const side = w >= h;
    const length = unit * (side ? 0.55 : 0.573);
    const x = side ? w * 0.445 : (w - length) / 2;
    artFrame([x / w, side ? 0.205 : 0.07, length / w, length / h], garden);
    dateTag(side ? [0.08, 0.211, 0.36, 0.06] : [0.093, 0.54, 0.8, 0.045]);
    headline(side ? [0.078, 0.295, 0.36, 0.206] : [0.09, 0.593, 0.83, 0.098], 0.071, "sans");
    const [px, py, pw, ph] = writingFrame(sheet, key);
    const panel: Frame = [px - 0.023, py - 0.027, pw + 0.046, ph + 0.054];
    parts.push({
      kind: "rect",
      id: uid(),
      ...rect(sheet, panel),
      color: lightInk ? "#111B25" : "#FFFFF8",
      alpha: 0.89,
      weight: 0,
    });
  } else {
    const side = w >= h;
    const dimension = unit * (side ? 0.45 : 0.513);
    const cx = w * (side ? 0.68 : 0.55),
      cy = h * (side ? 0.44 : 0.458);
    const photoWidth = dimension * 1.11,
      photoHeight = dimension * 1.2;
    const shadow = lightInk ? "#030A17" : "#897C68";
    // Shift the instant print down inside its white mat and tuck it under tape.
    strip([0.047, 0, 0.004, 1], "#CD7863", 0.43);
    for (const [dx, dy, color, alpha] of [
      [8, 11, shadow, 0.25],
      [0, 0, "#FFFFFC", 1],
    ] as const) {
      parts.push({
        ...shape("M0 0H1000V1000H0Z", color, alpha),
        x: cx - photoWidth / 2 + dx,
        y: cy - photoHeight / 2 + dy,
        w: photoWidth,
        h: photoHeight,
        angle: 4,
      });
    }
    artFrame(
      [(cx - dimension / 2 + dimension * 0.003) / w, (cy - dimension * 0.545) / h, dimension / w, dimension / h],
      breakfast,
      4,
    );
    parts.push({
      kind: "tape",
      id: uid(),
      x: cx - dimension * 0.25,
      y: cy - dimension * 0.657,
      w: dimension * 0.54,
      h: dimension * 0.138,
      color: "#A7C8DB",
      accent: "#5284A3",
      alpha: 0.86,
      angle: -7,
    });
    const rings = Array.from({ length: 11 }, (_, i) => "M120 " + (44 + i * 91) + "h680").join(" ");
    stroke([0, 0.023, 0.074, 0.954], rings, shadow, unit * 0.018, 0.5);
    stroke([0, 0.019, 0.074, 0.954], rings, "#8E9CA1", unit * 0.012);
    stroke([0, 0.017, 0.074, 0.954], rings, "#ECF1EF", unit * 0.004);
    dateTag([0.123, 0.064, 0.44, 0.052]);
    headline([0.12, 0.108, side ? 0.29 : 0.8, side ? 0.21 : 0.084], 0.065, "pen");
  }
  const dateLayer = parts.find((l) => l.kind === "text" && l.text === date);
  if (dateLayer) dateLayer.label = dateId(key);
  const heading = parts.find((l) => l !== dateLayer && l.kind === "text" && l.text === title);
  if (heading) heading.label = titleId;
  if (body.trim()) parts.push(captionLayer(sheet, key, body));
  return parts;
}

// Reflow only an intact template. A handwritten change, a new layer, a lock,
// or a pending annotation must survive, even if all the layer names still match.
function withoutIds(layers: Layer[], legacy = false): unknown[] {
  return layers.map(({ id: _id, children, ...props }) => ({
    ...props,
    label: templateLabel(props),
    // The original four layouts omitted these default values on the wire.
    ...(legacy && props.kind === "path" ? { alpha: props.alpha ?? 1 } : {}),
    ...(legacy && props.kind === "ellipse" ? { angle: props.angle ?? 0 } : {}),
    children: children && withoutIds(children, legacy),
  }));
}

// Before named date layers, only the illustration had a label. Never infer a
// layout from that name or a few coordinates alone: match every original part.
function unmarkedLayout(sheet: Sheet, words: Words) {
  const first = sheet.layers[0];
  if (first?.kind !== "group" || sheet.layers.length > 5 || sheet.layers.some((l) => l.kind === "text" && l.label))
    return;
  const subject = (["coast", "citrus"] as const).find((id) => artId(id) === templateLabel(first));
  if (!subject) return;
  const current = withoutIds(sheet.layers, true);
  for (const key of layouts) {
    if (same(current, withoutIds(makeLayout(sheet, key, subject, words), true))) {
      return { key, subject, body: "", photo: undefined };
    }
  }
}
export function reusableTemplate(sheet: Sheet, words: Words) {
  if (sheet.annotations.length || sheet.applied.length || sheet.layers.some((l) => l.locked)) return;
  const key = templateKey(sheet);
  if (!key) return unmarkedLayout(sheet, words);
  const body = sheet.layers.find((l) => l.kind === "text" && templateLabel(l) === bodyId)?.text ?? "";
  const photo = sheet.layers.find((l) => l.kind === "photo");
  const current = withoutIds(sheet.layers);
  for (const subject of ["coast", "citrus"] as const) {
    const original = templateLayers(sheet, key, subject, words, body);
    if (photo?.asset) {
      const index = original.findIndex((l) => l.kind === "group");
      if (index < 0) return;
      original[index] = { ...asPhoto(original[index]!, photo.asset), crop: photo.crop };
    }
    if (same(current, withoutIds(original))) return { key, subject, body, photo };
    if (!classic(key)) break;
  }
}

export function applyTemplate(
  sheet: Sheet,
  key: Exclude<Template, "blank">,
  subject: Illustration,
  words: Words,
  original: ReturnType<typeof reusableTemplate>,
): Sheet {
  const base = templatePaper(original?.key ?? "blank");
  const usePalette = (original || !sheet.layers.length) && sheet.color.toLowerCase() === base.toLowerCase();
  const page = usePalette ? { ...sheet, color: templatePaper(key) } : sheet;
  const layers = templateLayers(page, key, subject, words, original?.body);
  const photo = original?.photo;
  if (photo?.asset) {
    const index = layers.findIndex((l) => l.kind === "group");
    if (index < 0) throw Error(words.stale);
    layers[index] = { ...asPhoto(layers[index]!, photo.asset), crop: photo.crop };
  }
  return { ...page, layers: original ? layers : [...layers, ...page.layers] };
}
