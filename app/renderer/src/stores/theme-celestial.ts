import "./theme-celestial.css";

type Theme = "light" | "dark";
type Layer = "halo" | "rays" | "disk";

const svgNamespace = "http://www.w3.org/2000/svg";
const owners = new WeakMap<HTMLElement, () => void>();

function svgElement<K extends keyof SVGElementTagNameMap>(
  doc: Document, name: K, attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = doc.createElementNS(svgNamespace, name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function gradient(
  doc: Document, art: SVGSVGElement, attrs: Record<string, string>,
  stops: ReadonlyArray<readonly [string, string, number?]>,
): void {
  const tint = svgElement(doc, "radialGradient", attrs);
  for (const [offset, color, opacity = 1] of stops) {
    tint.append(svgElement(doc, "stop", { offset, "stop-color": color, "stop-opacity": opacity }));
  }
  const defs = svgElement(doc, "defs", {});
  defs.append(tint);
  art.append(defs);
}

function artwork(doc: Document, layer: Layer, size: number): HTMLDivElement {
  const plane = doc.createElement("div");
  plane.className = `em-theme-celestial em-theme-celestial--${layer}`;
  plane.setAttribute("aria-hidden", "true");
  const art = svgElement(doc, "svg", { viewBox: `0 0 ${size} ${size}`, focusable: "false" });
  const center = size / 2;
  if (layer === "halo") {
    gradient(doc, art, { id: "em-theme-celestial-glow" }, [
      ["0%", "#ffedcc", .20], ["52%", "#ffd5a0", .11], ["100%", "#ffca91", 0],
    ]);
    art.append(svgElement(doc, "circle", {
      cx: center, cy: center, r: center, fill: "url(#em-theme-celestial-glow)",
    }));
  } else if (layer === "rays") {
    for (let i = 0; i < 8; i++) {
      art.append(svgElement(doc, "line", {
        x1: center, y1: center - 55, x2: center, y2: center - 63,
        transform: `rotate(${i * 45} ${center} ${center})`,
        stroke: "#ffedcf", "stroke-width": 2.5, "stroke-linecap": "round",
      }));
    }
  } else {
    gradient(doc, art, { id: "em-theme-celestial-face", cx: "36%", cy: "27%", r: "75%" }, [
      ["0%", "#fffaf0"], ["55%", "#ffefd1"], ["100%", "#ffdbab"],
    ]);
    art.append(svgElement(doc, "circle", {
      cx: center, cy: center, r: center - .65, fill: "url(#em-theme-celestial-face)",
      stroke: "#fff3df", "stroke-width": 1,
    }));
  }
  plane.append(art);
  return plane;
}

/** Add only new-snapshot planes, inside the View Transition update callback. */
export function mountThemeCelestial(root: HTMLElement, target: Theme): () => void {
  owners.get(root)?.();
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!doc.body || view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    || !view?.CSS?.supports("mask-composite", "subtract")) return () => {};

  const planes = [
    artwork(doc, "halo", 176),
    artwork(doc, "rays", 132),
    artwork(doc, "disk", 96),
  ];
  const cleanup = () => {
    for (const plane of planes) plane.remove();
    if (owners.get(root) !== cleanup) return;
    owners.delete(root);
    delete root.dataset.themeCelestial;
  };
  owners.set(root, cleanup);
  root.dataset.themeCelestial = target;
  doc.body.append(...planes);
  return cleanup;
}
