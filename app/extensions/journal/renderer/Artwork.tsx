import { useEffect, useId, useMemo, useState, type ReactNode, type Ref } from "react";
import type { Box, Layer, Sheet } from "@shared/paper/model";
import { fetchFile, usePaper } from "../../../renderer/src/components/paper/common";
import maid from "../../../../assets/mibo-line-avatars/maid-open.svg?raw";
import teacher from "../../../../assets/mibo-line-avatars/teacher-open.svg?raw";
import builder from "../../../../assets/mibo-line-avatars/builder-open.svg?raw";
import catgirl from "../../../../assets/mibo-line-avatars/catgirl-open.svg?raw";
import energy from "../../../../assets/mibo-line-avatars/energy-open.svg?raw";
import overtime from "../../../../assets/mibo-line-avatars/overtime-open.svg?raw";

export const avatars = { maid, teacher, builder, catgirl, energy, overtime };
const portrait = (key?: string) =>
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(key && Object.hasOwn(avatars, key) ? avatars[key as keyof typeof avatars] : maid);

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function texture(seed: number, count: number, w: number, h: number, stroke: boolean) {
  const r = random(seed);
  const paths = [];
  for (let i = 0; i < count; i++) {
    const x = Math.round(r() * w),
      y = Math.round(r() * h);
    paths.push("M" + x + " " + y + (stroke ? "l-9 " + Math.round(14 + r() * 35) : "h" + (1 + r() * 2).toFixed(1)));
  }
  return paths.join("");
}

// Keep the grain as one reusable stroke path per page size, including exports.
function Background({ sheet, miniature }: { sheet: Sheet; miniature?:boolean }) {
  const { width: w, height: h, paper, color } = sheet;
  const grain = useMemo(() => miniature ? "" : texture(491, 6500, w, h, false), [w, h, miniature]);
  const ruling = useMemo(() => {
    const lines: string[] = [];
    if (paper === "grid" || paper === "ruled") {
      for (let y = 36; y < h; y += 36) lines.push("M0 " + y + "H" + w);
      if (paper === "grid") for (let x = 36; x < w; x += 36) lines.push("M" + x + " 0V" + h);
    }
    if (paper === "dots") {
      for (let y = 18; y < h; y += 36) for (let x = 18; x < w; x += 36) lines.push("M" + x + " " + y + "h.2");
    }
    return lines.join("");
  }, [w, h, paper]);
  return (
    <>
      <rect width={w} height={h} fill={color} />
      {ruling && (
        <path
          d={ruling}
          stroke="#485b62"
          strokeWidth={paper === "dots" ? 3.5 : 1.5}
          strokeLinecap="round"
          opacity=".25"
        />
      )}
      {paper === "cloth" && (
        <>
          <rect width="58" height={h} fill="#f6d6bd" />
          <path d={"M6 0V" + h + " M30 0V" + h + " M54 0V" + h} stroke="#b3422b" strokeWidth="12" opacity=".46" />
          <path d={"M29 0V" + h} stroke="#b3422b" strokeDasharray="12 12" strokeWidth="58" opacity=".43" />
          <path d={"M51 0V" + h} stroke="#fff9e3" strokeWidth="3" strokeDasharray="9 6" />
          <path d={"M61 0V" + h} stroke="#54311a" strokeWidth="6" opacity=".12" />
        </>
      )}
      <path d={grain} stroke="#68512d" strokeWidth="1.15" opacity=".09" />
    </>
  );
}

function wrap(text: string, width: number, font: string) {
  const canvas = document.createElement("canvas").getContext("2d");
  if (canvas) canvas.font = font;
  const lines: string[] = [];
  for (const row of text.split("\n")) {
    let line = "";
    for (const char of row) {
      if (line && canvas && canvas.measureText(line + char).width > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}
const fonts = {
  pen: '"HanziPen SC","Kaiti SC","STKaiti","KaiTi",cursive',
  serif: '"Songti SC","Noto Serif CJK SC",serif',
  sans: "system-ui,sans-serif",
  mono: "ui-monospace,monospace",
};
function Writing({ layer, box }: { layer: Layer; box: Box }) {
  const requested = layer.size ?? Math.min(box.h * 0.67, Math.max(17, box.w / 9));
  const font = fonts[layer.font ?? "pen"];
  const { size, lines } = useMemo(() => {
    const fit = (size: number) => ({ size, lines: wrap(layer.text ?? "", box.w, size + "px " + font) });
    const initial = fit(requested);
    // Keep the chosen size in the document. Only fit the caption within a
    // fixed decoration. Free text can be resized explicitly by the author.
    if (layer.kind === "text" || initial.lines.length * requested * 1.25 <= box.h + 1) return initial;
    let best = fit(requested * 0.6);
    let high = requested;
    for (let i = 0; i < 7; i++) {
      const candidate = fit((best.size + high) / 2);
      if (candidate.lines.length * candidate.size * 1.25 <= box.h) best = candidate;
      else high = candidate.size;
    }
    return best;
  }, [layer.kind, layer.text, box.w, box.h, requested, font]);
  const align = layer.align ?? (layer.kind === "text" ? "left" : "center");
  const x = box.x + (align === "left" ? 0 : align === "right" ? box.w : box.w / 2);
  return (
    <text
      data-overflow={((lines.length - 1) * 1.25 + 1.12) * size > box.h + 1 || undefined}
      fill={layer.ink ?? (layer.kind === "text" ? layer.color : undefined) ?? "#46382e"}
      fontSize={size}
      fontFamily={font}
      textAnchor={align === "left" ? "start" : align === "center" ? "middle" : "end"}
    >
      {lines.map((line, i) => (
        <tspan key={i} x={x} y={box.y + size + i * 1.25 * size} xmlSpace="preserve">
          {line}
        </tspan>
      ))}
    </text>
  );
}
function Photo({ layer }: { layer: Layer }) {
  const { port, view } = usePaper();
  const [uri, setUri] = useState("");
  const file = layer.asset!;
  useEffect(() => {
    let live = true;
    void fetchFile(port, file)
      .then((blob) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (live) setUri(String(reader.result));
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        if (live) setUri("");
      });
    return () => {
      live = false;
    };
  }, [port, file.id, view.connected]);
  if (!uri) return <rect width={layer.w} height={layer.h} fill="#dadbd5" data-loading="true" />;
  return <PhotoFrame layer={layer} uri={uri}/>;
}

export function PhotoFrame({ layer, uri }: {layer:Layer;uri:string}) {
  const { w, h, crop } = layer;
  const factor = crop?.zoom ?? 1;
  return (
    <svg width={w} height={h} overflow="hidden">
      <image
        href={uri}
        width={w * factor}
        height={h * factor}
        preserveAspectRatio="xMidYMid slice"
        x={(1 - factor) * w * (crop?.x ?? 0.5)}
        y={(1 - factor) * h * (crop?.y ?? 0.5)}
      />
    </svg>
  );
}
export function transform(item: Box & { angle?: number }) {
  return (
    "translate(" + item.x + " " + item.y + ") rotate(" + (item.angle ?? 0) + " " + item.w / 2 + " " + item.h / 2 + ")"
  );
}

function Motif({ item }: { item: Layer }) {
  const { w, h, kind } = item;
  const ink = item.ink ?? "#49392f",
    fill = item.color ?? "#ecc28b",
    accent = item.accent ?? "#b85037";
  const stroke = item.weight ?? Math.min(w, h) * 0.025;
  const id = useId().replace(/\W/g, "");
  const box = { x: 0, y: 0, w, h };
  switch (kind) {
    case "text":
      return <Writing layer={item} box={box} />;
    case "photo":
      return <Photo layer={item} />;
    case "mibo":
      return <image width={w} height={h} href={portrait(item.text)} />;
    case "ellipse":
      return <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={fill} stroke={ink} strokeWidth={stroke} />;
    case "rect":
      return <rect width={w} height={h} stroke={ink} strokeWidth={stroke} fill={fill} rx={Math.min(w, h) * 0.09} />;
    case "group":
      return (
        <>
          <clipPath id={id}>
            <path d={item.clip && item.path ? item.path : "M0 0H1000V1000H0Z"} />
          </clipPath>
          <g
            transform={"scale(" + w / 1000 + " " + h / 1000 + ")"}
            clipPath={item.clip ? "url(#" + id + ")" : undefined}
          >
            {item.children?.map((c) => (
              <LayerArt item={c} key={c.id} />
            ))}
          </g>
        </>
      );
    case "path":
      return (
        <path
          d={item.path}
          transform={"scale(" + w / 1000 + " " + h / 1000 + ")"}
          fill={item.color ?? "none"}
          stroke={ink}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={((item.weight ?? 3) * 1000) / Math.max(w, h)}
        />
      );
    case "rain":
    case "dots": {
      const path = texture(
        item.seed ?? 4,
        Math.floor((item.amount ?? 0.45) * (kind === "rain" ? 820 : 2700)),
        1000,
        1000,
        kind === "rain",
      );
      return (
        <svg width={w} height={h} viewBox="0 0 1000 1000" preserveAspectRatio="none" overflow="hidden">
          <path d={path} fill="none" stroke={ink} strokeLinecap="round" strokeWidth={kind === "rain" ? 2 : 5} />
        </svg>
      );
    }
    case "tape": {
      const edge = Array.from({ length: 10 }, (_, i) => (i % 2 ? 10 : 0) + " " + i * 10).join(" ");
      return (
        <svg width={w} height={h} viewBox="0 0 400 100" preserveAspectRatio="none">
          <path
            d={"M" + edge + " 0 100H400l-10-10 10-10-10-10 10-10-10-10 10-10-10-10 10-10-10-10 10-10Z"}
            fill={fill}
          />
          <path
            d={Array.from({ length: 12 }, (_, i) => "M" + (i * 29 + 55) + " 0l-41 100").join("")}
            fill="none"
            stroke={accent}
            strokeWidth="11"
            opacity=".32"
          />
        </svg>
      );
    }
    case "frame":
      return (
        <>
          <rect x={5} y={7} width={w} height={h} opacity=".14" />
          <rect width={w} height={h} fill={fill} />
          <rect x={w * 0.052} y={h * 0.045} width={w * 0.896} height={h * 0.76} fill={accent} />
          <Writing layer={item} box={{ x: w * 0.06, y: h * 0.83, w: w * 0.88, h: h * 0.145 }} />
        </>
      );
    case "ticket":
      return (
        <>
          <svg width={w} height={h} viewBox="0 0 360 158" preserveAspectRatio="none">
            <path
              d="M3 4H357V62a17 17 0 0 0 0 34V154H3V96a17 17 0 0 0 0-34Z"
              fill={fill}
              stroke={ink}
              strokeWidth="1.6"
            />
            <path
              d="M26 30H257 M26 129H257 M280 4V154"
              fill="none"
              stroke={ink}
              strokeWidth="2"
              strokeDasharray="6 4"
              opacity=".58"
            />
            <circle cx="318" cy="78" r="26" fill="none" stroke={accent} strokeWidth="2.5" />
            <path d="M303 78h30m-15-15v30" stroke={accent} strokeWidth="2" />
          </svg>
          <Writing layer={item} box={{ x: 0.08 * w, y: 0.25 * h, w: 0.64 * w, h: 0.55 * h }} />
        </>
      );
    case "stamp":
      return (
        <>
          <ellipse cx={w / 2} cy={h / 2} rx={w * 0.48} ry={h * 0.48} stroke={ink} strokeWidth={stroke} fill="none" />
          <ellipse
            cx={w / 2}
            cy={h / 2}
            rx={w * 0.428}
            ry={h * 0.406}
            stroke={ink}
            strokeDasharray="3 5"
            strokeWidth={stroke * 0.6}
            fill="none"
          />
          <Writing layer={item} box={{ x: w * 0.15, y: h * 0.3, w: w * 0.7, h: h * 0.42 }} />
        </>
      );
    case "memo":
      return (
        <>
          <rect x="6" y="8" width={w} height={h} opacity=".1" />
          <path fill={fill} d={"M0 0H" + w + "V" + h * 0.91 + "L" + w * 0.9 + " " + h + "H0Z"} />
          <path d={"M" + w * 0.9 + " " + h + "v-" + h * 0.09 + "h" + w * 0.1} fill={accent} opacity=".23" />
          <rect x={w * 0.3} width={w * 0.4} y={-h * 0.06} height={h * 0.14} fill={accent} opacity=".74" />
          <Writing layer={item} box={{ x: w * 0.08, y: h * 0.15, w: w * 0.84, h: h * 0.72 }} />
        </>
      );
  }
  return (
    <svg width={w} height={h} viewBox="0 0 120 120" preserveAspectRatio="none" overflow="visible">
      <g fill={fill} stroke={ink} strokeWidth={(stroke * 120) / w} strokeLinecap="round" strokeLinejoin="round">
        {kind === "heart" && <path d="M60 107C29 82 4 67 7 39C10 14 41 4 60 34C82 3 117 15 114 47Q111 75 60 107Z" />}
        {kind === "star" && <path d="M58 5Q68 26 76 39L113 44L88 71L95 108L60 91L25 107L31 70L6 44L44 39Z" />}
        {kind === "moon" && <path d="M74 7C13 33 61 110 110 69C97 126 8 120 8 61Q11 6 74 7Z" />}
        {kind === "leaf" && (
          <>
            <path d="M13 100C3 33 74 22 109 9C103 57 80 114 13 100Z" />
            <path d="M5 114Q30 71 93 28M24 89L63 80M46 66L43 47M64 49L85 47" fill="none" />
          </>
        )}
        {kind === "flower" && (
          <>
            {Array.from({ length: 7 }, (_, i) => (
              <ellipse key={i} cx="60" cy="30" rx="17" ry="25" transform={"rotate(" + (i * 360) / 7 + " 60 60)"} />
            ))}
            <circle cx="60" cy="60" r="19" fill={accent} />
          </>
        )}
        {kind === "sun" && (
          <>
            {Array.from({ length: 12 }, (_, i) => (
              <path key={i} d="M59 4L60 15" transform={"rotate(" + i * 30 + " 60 60)"} />
            ))}
            <circle cx="60" cy="60" r="34" />
            <path d="M48 54v5 M72 54v5 M54 70q6 6 12 0" fill="none" />
            <g fill={accent} stroke="none">
              <circle cx="41" cy="67" r="5" />
              <circle cx="79" cy="67" r="5" />
            </g>
          </>
        )}
      </g>
    </svg>
  );
}

export function LayerArt({ item }: { item: Layer }) {
  return (
    <g transform={transform(item)} opacity={item.alpha ?? 1} data-layer={item.id}>
      <rect width={item.w} height={item.h} fill="transparent" />
      <Motif item={item} />
    </g>
  );
}

export function Art({
  sheet,
  children,
  innerRef,
  miniature,
  localPhoto,
}: {
  miniature?:boolean;
  localPhoto?:{id:string;url:string};
  sheet: Sheet;
  children?: ReactNode;
  innerRef?: Ref<SVGSVGElement>;
}) {
  return (
    <svg
      ref={innerRef}
      className="pp-art"
      xmlns="http://www.w3.org/2000/svg"
      viewBox={"0 0 " + sheet.width + " " + sheet.height}
      width={sheet.width}
      height={sheet.height}
      style={{ aspectRatio: sheet.width + "/" + sheet.height }}
    >
      <Background sheet={sheet} miniature={miniature} />
      {sheet.layers.map((item) => (
        localPhoto?.id === item.id ?
          <g key={item.id} transform={transform(item)}><PhotoFrame layer={item} uri={localPhoto.url}/></g> :
          <LayerArt item={item} key={item.id} />
      ))}
      {children}
    </svg>
  );
}

export async function exportArt(element: SVGSVGElement, missing: string) {
  await document.fonts.ready;
  if (element.querySelector("[data-loading]")) throw new Error(missing);
  const copy = element.cloneNode(true) as SVGSVGElement;
  copy.querySelectorAll("[data-helper]").forEach((node) => node.remove());
  const width = element.viewBox.baseVal.width,
    height = element.viewBox.baseVal.height;
  const scale = 2880 / Math.max(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  copy.setAttribute("width", String(canvas.width));
  copy.setAttribute("height", String(canvas.height));
  const svg = new XMLSerializer().serializeToString(copy);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(missing))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}
