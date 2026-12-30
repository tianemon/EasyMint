import type { Layer, Sheet } from "@shared/paper/model";
import { uid, type Words } from "../../../renderer/src/components/paper/common";
import { artId } from "./template-labels";
import { oval, shape } from "./illustrations";

export const layouts = ["wide", "postcard", "pair", "essay"] as const;
export type Layout = (typeof layouts)[number];
export type Illustration = "coast" | "citrus";

// Editable illustrations. All points are native journal coordinates. Palette and typography belong to the layout, never to the host UI.
function landscape(layout: Layout, aspect: number) {
  const [sky, sun, far, mid, water, dark, white] = {
    essay: ["#DBE3EA", "#EC8768", "#9DB0C5", "#697D91", "#829FB1", "#24384D", "#FCFCFC"],
    wide: ["#BDE7FA", "#FFC87B", "#7ABEE4", "#438CBE", "#4FBDC2", "#19587B", "#FFFFFF"],
    pair: ["#BFD6CF", "#EE8857", "#75A2A1", "#477C81", "#197F84", "#123E45", "#F9F6DF"],
    postcard: ["#B5D6CF", "#E8663B", "#79A99E", "#4F8983", "#267C83", "#103F48", "#FFF2CD"],
  }[layout] as [string, string, string, string, string, string, string];
  const radius = Math.min(100, 136 / aspect);
  const parts = [
    shape("M0 0H1000V1000H0Z", sky),
    oval(692 - radius, 226 - radius * aspect, 2 * radius, 2 * radius * aspect, sun),
    shape("M0 240Q92 154 192 242Q240 196 365 266H0Z M598 274Q809 239 970 252L1000 270Z", white),
    shape("M0 428L204 340L426 459L575 377L642 421L848 278L1000 329V550H0Z", far),
    shape("M0 402L283 391L452 494L696 412L793 451L1000 343V573H0Z", mid),
    shape("M0 510H1000V1000H0Z", water),
    shape("M0 400Q113 371 278 480L432 554L518 656H0Z M824 549L917 452L1000 425V553Z", dark),
    shape("M0 586C135 576 380 614 372 685C349 800 125 773 215 1000H0Z", mid),
    shape(
      "M120 586C286 608 409 637 321 735C268 794 52 804 114 1000H178C93 818 310 822 362 721C423 634 272 586 120 586Z",
      white,
    ),
    shape("M222 522L239 233H281L302 522Z", white),
    shape("M236 292H284L288 350H232Z M226 416H293L297 480H223Z M207 215L259 129L315 215Z", sun),
    shape(
      "M215 209H305V228H215Z M238 229V270H250V229Z M271 229V270H282V229Z M219 269H298V287H219Z M247 522V481H259V522Z",
      dark,
    ),
    shape("M245 229H273V268H245Z", white),
    shape("M744 688L864 692L841 725H774Z", dark),
    shape("M754 675L804 542V675Z M815 567L857 679H815Z", white),
    shape(
      "M431 212Q462 171 499 195Q454 154 431 193Q399 151 372 182Q398 173 431 212Z M547 147Q567 104 601 130Q571 84 547 128Q528 96 501 114Q527 113 547 147Z",
      dark,
    ),
    shape(
      "M441 592H649V599H441Z M530 629H599V634H530Z M734 558H815V563H734Z M570 735H677V746H570Z M448 792H526V804H448Z M764 777H914V789H764Z M384 878H521V889H384Z M626 909H745V914H626Z M842 871H1000V877H842Z",
      white,
    ),
    {
      kind: "dots" as const,
      id: uid(),
      x: 0,
      y: 0,
      w: 1000,
      h: 1000,
      seed: 43,
      alpha: layout === "wide" ? 0.03 : 0.12,
      amount: 0.47,
      ink: dark,
    },
  ];
  return parts;
}
function oranges(aspect: number) {
  const parts: Layer[] = [
    shape("M0 0H1000V1000H0Z", "#F5E7C4"),
    shape("M0 666L1000 348V1000H0Z", "#EFC69B"),
    oval(180, 702, 674, 190, "#C98755"),
    oval(150, 540, 710, 290, "#245C71"),
    oval(130, 470, 730, 276, "#FFF9E0"),
  ];
  for (const [x, y, base] of [
    [487, 355, 153],
    [338, 510, 131],
    [655, 503, 124],
  ] as const) {
    const r = Math.min(base, (y - 60) / aspect, (740 - y) / aspect);
    parts.push(
      oval(x - r, y - r * aspect, r * 2, r * aspect * 2, "#DF6026"),
      oval(x - r, y - r * aspect, r * 1.9, r * aspect * 1.76, "#F69D2F"),
      oval(x - r * 0.67, y - r * aspect * 0.67, r * 0.4, r * 0.45, "#FFDB84"),
    );
  }
  parts.push(shape("M475 240Q248 258 182 72Q354 26 475 240Z M618 352Q739 84 896 240Q806 425 618 352Z", "#3D714B"));
  return parts;
}
export function makeLayout(sheet: Sheet, layout: Layout, art: Illustration, _words: Words): Layer[] {
  const { width: w, height: h } = sheet;
  const scale = Math.min(w, h);
  const group = (x: number, y: number, width: number, height: number, angle: number, subject: Illustration): Layer => ({
    id: uid(),
    kind: "group",
    x: x * w,
    y: y * h,
    w: width * w,
    h: height * h,
    angle,
    clip: true,
    label: artId(subject),
    children: subject === "coast" ? landscape(layout, (width * w) / (height * h)) : oranges((width * w) / (height * h)),
  });
  const bright =
    parseInt(sheet.color.slice(1, 3), 16) * 0.299 +
      parseInt(sheet.color.slice(3, 5), 16) * 0.587 +
      parseInt(sheet.color.slice(5), 16) * 0.114 >
    146;
  const ink = bright ? "#234047" : "#FFF2DD";
  const parts: Layer[] = [];
  if (layout === "essay") {
    // A quiet magazine spread with a small illustration and open writing space.
    const sideBySide = w > h;
    parts.push(group(sideBySide ? 0.54 : 0.08, sideBySide ? 0.10 : 0.22,
      sideBySide ? 0.39 : 0.84, sideBySide ? 0.80 : 0.34, 0, art));
    parts.push({ id: uid(), kind: "text", x: .08*w, y: .06*h, w: .40*w, h: .05*h,
      text: sheet.date, ink, font: "mono", size: .023*scale });
    if (sheet.title) parts.push({ id: uid(), kind: "text", x: .08*w, y: .115*h,
      w: (sideBySide ? .4 : .84)*w, h: .09*h, text: sheet.title, ink, font: "serif",
      size: Math.min(.061*scale, (sideBySide ? .38 : .82)*w / Array.from(sheet.title).length) });
    return parts;
  }
  if (layout === "wide") parts.push(group(0, 0.24, 1, 0.47, 0, art));
  if (layout === "postcard") {
    parts.push(group(0.06, 0.232, 0.88, 0.46, -2, art));
    parts.push({
      id: uid(),
      kind: "tape",
      x: 0.36 * w,
      y: 0.201 * h,
      w: 0.26 * w,
      h: 0.054 * h,
      color: "#EAC998",
      accent: "#B58C52",
      alpha: 0.88,
      angle: -6,
    });
  }
  if (layout === "pair") {
    parts.push(
      group(0.055, 0.252, 0.53, 0.45, -4, art),
      group(0.55, 0.312, 0.396, 0.4, 5, art === "coast" ? "citrus" : "coast"),
    );
  }
  parts.push({
    id: uid(),
    kind: "stamp",
    x: w - 0.25 * scale,
    y: h - 0.236 * scale,
    w: 0.174 * scale,
    h: 0.174 * scale,
    text: sheet.date.slice(5),
    angle: 12,
    ink: bright ? "#BE5334" : "#FFDA9B",
    weight: 3,
    size: 0.028 * scale,
  });
  parts.push({
    id: uid(),
    kind: "text",
    x: 0.07 * w,
    y: 0.045 * h,
    w: 0.8 * w,
    h: 0.05 * h,
    text: sheet.date,
    ink,
    font: "mono",
    size: 0.026 * scale,
  });
  if (sheet.title)
    parts.push({
      id: uid(),
      kind: "text",
      x: 0.066 * w,
      y: 0.09 * h,
      w: 0.88 * w,
      h: 0.106 * h,
      text: sheet.title,
      ink,
      font: layout === "wide" ? "sans" : "serif",
      size: Math.min(0.078 * scale, (0.8 * w) / Array.from(sheet.title).length),
    });
  return parts;
}
