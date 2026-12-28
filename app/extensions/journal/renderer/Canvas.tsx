import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Maximize, Minus, Plus } from "lucide-react";
import type { Annotation, Box, Layer, Sheet } from "@shared/paper/model";
import { Btn, uid, usePaper } from "../../../renderer/src/components/paper/common";
import { Art, LayerArt, transform } from "./Artwork";
import { bounds, inside, markAt, middle, pathFor, type Point } from "./geometry";

export type Mode = "pick" | "pen" | "marker" | "line" | "eraser" | "box" | "circle";
interface Props {
  sheet: Sheet;
  mode: Mode;
  ink: string;
  thickness: number;
  change: (layers: Layer[], from: Sheet) => void;
  selection: string[];
  select: (ids: string[]) => void;
  multi: boolean;
  edit: (layer: Layer) => void;
  annotate: (mark: Annotation) => void;
  preview?: Layer;
  replace?: string;
  moveProof: (draft: Layer) => void;
  art: RefObject<SVGSVGElement | null>;
  clean: boolean;
  zoomTarget: HTMLElement | null;
  turnPage: (step: number) => void;
}
type Gesture = {
  id: number;
  start: Point;
  points: Point[];
  items: Layer[];
  intent: "move" | "scale" | "rotate" | Mode | "pan";
  pan: Point;
  sheet: Sheet;
  frame: DOMRect;
};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const angle = (a: Point, b: Point) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
function strokeLayer(points: Point[], mode: Mode, ink: string, width: number): Layer {
  const stroke = mode === "line" ? [points[0]!, points[points.length - 1]!] : points;
  const box = bounds(stroke);
  return {
    ...box,
    id: "draft",
    kind: "path",
    path: pathFor(stroke, box),
    ink,
    weight: mode === "marker" ? width * 5 : width,
    alpha: mode === "marker" ? 0.34 : 1,
  };
}
export function Canvas({
  sheet,
  mode,
  ink,
  thickness,
  change,
  selection,
  select,
  multi,
  edit,
  annotate,
  preview,
  replace,
  moveProof,
  art,
  clean,
  zoomTarget,
  turnPage,
}: Props) {
  const { words: w } = usePaper();
  const frame = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const touches = useRef(new Map<number, Point>());
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fit, setFit] = useState(0.3);
  const [draft, setDraft] = useState<Layer[]>([]);
  const [outline, setOutline] = useState<{ rect: Box; trace?: string }>();
  const space = useRef(false);
  const pinch = useRef<{ gap: number; zoom: number; center: Point; pan: Point } | undefined>(undefined);
  const scale = zoom * fit;
  const u = 1 / scale;
  useEffect(() => {
    const host = frame.current!;
    const observer = new ResizeObserver(() => {
      setFit(Math.max(0.04, Math.min((host.clientWidth - 32) / sheet.width, (host.clientHeight - 32) / sheet.height)));
    });
    observer.observe(host);
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) > 35)
        setZoom((z) => Math.min(6, Math.max(0.4, z * Math.exp(-event.deltaY / 650))));
      else setPan((p) => ({ x: p.x - event.deltaX, y: p.y - event.deltaY }));
    };
    const key = (event: KeyboardEvent) => {
      if (event.code === "Space" && !document.querySelector("dialog[open]") && event.target === document.body) {
        event.preventDefault();
        space.current = event.type === "keydown";
      }
    };
    const reset = () => {
      space.current = false;
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", reset);
    return () => {
      observer.disconnect();
      host.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", reset);
    };
  }, [sheet.width, sheet.height]);
  function point(event: PointerEvent, r: DOMRect, page: Sheet) {
    return {
      x: ((event.clientX - r.left) * page.width) / r.width,
      y: ((event.clientY - r.top) * page.height) / r.height,
    };
  }
  const current = preview ? [...sheet.layers.filter((l) => l.id !== replace), preview] : sheet.layers;
  const visible = current.map((item) => draft.find((d) => d.id === item.id) ?? item);
  const selected = visible.filter((l) => (preview ? l.id === preview.id : selection.includes(l.id)));
  const hit = (event: PointerEvent) => {
    const element = (event.target as Element).closest("[data-layer]");
    const top = element?.closest("svg.pp-art > [data-layer]") ?? element;
    return visible.find((l) => l.id === top?.getAttribute("data-layer"));
  };
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (clean || event.button !== 0 || (event.target as Element).closest("button")) return;
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    const host = event.currentTarget;
    host.setPointerCapture(event.pointerId);
    const touch = { x: event.clientX, y: event.clientY };
    touches.current.set(event.pointerId, touch);
    if (touches.current.size >= 2) {
      const [a, b] = [...touches.current.values()] as [Point, Point];
      pinch.current = { gap: distance(a, b) || 1, zoom, pan, center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      gesture.current = undefined;
      setDraft([]);
      setOutline(undefined);
      return;
    }
    // Keep one coordinate system through pointerup, even if the toolbar or
    // the device viewport resizes the artwork in the middle of a gesture.
    const rect = art.current!.getBoundingClientRect();
    const p = point(event, rect, sheet);
    const g: Gesture = {
      id: event.pointerId,
      start: p,
      points: [p],
      items: [],
      intent: mode,
      pan,
      sheet,
      frame: rect,
    };
    gesture.current = g;
    if (space.current || p.x < 0 || p.y < 0 || p.x > sheet.width || p.y > sheet.height) {
      g.intent = "pan";
      g.start = touch;
      return;
    }
    const target = hit(event);
    const handle = (event.target as Element).closest("[data-handle]")?.getAttribute("data-handle");
    const marker = (event.target as Element).closest("[data-mark]")?.getAttribute("data-mark");
    if (marker) {
      const mark = sheet.annotations.find((a) => a.id === marker);
      gesture.current = undefined;
      if (mark) annotate(mark);
      return;
    }
    if (g.intent === "eraser") {
      if (target && !target.locked)
        change(
          sheet.layers.filter((l) => l.id !== target.id),
          sheet,
        );
      gesture.current = undefined;
      return;
    }
    if (g.intent !== "pick") return;
    if (handle && selected[0]) {
      g.items = selected;
      g.intent = handle === "scale" ? "scale" : "rotate";
      return;
    }
    if (!target || (preview && preview.id !== target.id)) {
      if (!preview) select([]);
      g.intent = "pan";
      g.start = touch;
      return;
    }
    const add = multi || event.shiftKey;
    if (add && !preview) {
      select(selection.includes(target.id) ? selection.filter((i) => i !== target.id) : [...selection, target.id]);
      gesture.current = undefined;
      return;
    }
    g.items = selected.includes(target) ? selected : [target];
    if (target.locked) {
      if (!preview) select(g.items.map((item) => item.id));
      gesture.current = undefined;
      return;
    }
    g.intent = "move";
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!touches.current.has(event.pointerId)) return;
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.current && touches.current.size >= 2) {
      const [a, b] = [...touches.current.values()] as [Point, Point];
      const pair = pinch.current;
      setZoom(Math.min(6, Math.max(0.4, (pair.zoom * distance(a, b)) / pair.gap)));
      setPan({ x: pair.pan.x + (a.x + b.x) / 2 - pair.center.x, y: pair.pan.y + (a.y + b.y) / 2 - pair.center.y });
      return;
    }
    const g = gesture.current;
    if (!g || event.pointerId !== g.id) return;
    if (g.intent === "pan") {
      setPan({ x: g.pan.x + event.clientX - g.start.x, y: g.pan.y + event.clientY - g.start.y });
      return;
    }
    const p = point(event, g.frame, g.sheet);
    if (distance(p, g.points[g.points.length - 1]!) >= u) g.points.push(p);
    if (g.intent === "box" || g.intent === "circle") {
      setOutline({
        rect: bounds(g.points),
        trace: g.intent === "circle" ? pathFor(g.points, { x: 0, y: 0, w: 1000, h: 1000 }) : undefined,
      });
      return;
    }
    if (g.items.length) {
      setDraft(changed(g, p));
    } else if (["pen", "marker", "line"].includes(g.intent)) setDraft([strokeLayer(g.points, mode, ink, thickness)]);
  }
  function changed(g: Gesture, p: Point) {
    return g.items.map((item) => {
      if (item.locked) return item;
      const center = middle(item);
      if (g.intent === "rotate")
        return { ...item, angle: (item.angle ?? 0) + angle(center, p) - angle(center, g.start) };
      if (g.intent === "scale") {
        const factor = Math.max(0.07, distance(center, p) / Math.max(1, distance(center, g.start)));
        const w = item.w * factor,
          h = item.h * factor;
        return {
          ...item,
          w,
          h,
          x: center.x - w / 2,
          y: center.y - h / 2,
          size: item.size ? item.size * factor : undefined,
          weight: item.weight ? item.weight * factor : undefined,
        };
      }
      return { ...item, x: item.x + p.x - g.start.x, y: item.y + p.y - g.start.y };
    });
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    touches.current.delete(event.pointerId);
    if (touches.current.size < 2) pinch.current = undefined;
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = undefined;
    setDraft([]);
    setOutline(undefined);
    if (g.intent === "pan") {
      // Only turn pages from empty space at fit zoom. Editing an object,
      // drawing and pinch-to-zoom retain their normal gesture ownership.
      if (event.pointerType === "touch" && mode === "pick" && !preview && zoom === 1 && !space.current) {
        const dx = event.clientX - g.start.x,
          dy = event.clientY - g.start.y;
        if (event.type === "pointerup" && Math.abs(dx) > 58 && Math.abs(dx) > 1.6 * Math.abs(dy)) {
          setPan(g.pan);
          turnPage(dx > 0 ? -1 : 1);
        }
      }
      return;
    }
    if (event.type !== "pointerup") return;
    const p = point(event, g.frame, g.sheet);
    if (g.items.length) {
      if (!preview && g.intent === "move") select(g.items.map((item) => item.id));
      if (distance(g.start, p) < 2 * u) return;
      const list = changed(g, p);
      if (preview) moveProof(list[0]!);
      else
        change(
          g.sheet.layers.map((l) => list.find((d) => l.id === d.id) ?? l),
          g.sheet,
        );
    } else if (g.intent === "box" || g.intent === "circle") {
      const raw = bounds([...g.points, p]);
      const tap = raw.w < 12 * u && raw.h < 12 * u;
      const area = inside(tap ? { x: p.x - 145, y: p.y - 120, w: 290, h: 240 } : raw, sheet.width, sheet.height);
      const trace = !tap && g.intent === "circle" ? pathFor(g.points, area) + "Z" : undefined;
      annotate({ ...area, id: uid(), message: "", trace });
    } else if (g.intent === "pen" || g.intent === "marker" || g.intent === "line") {
      const item = { ...strokeLayer([...g.points, p], g.intent, ink, thickness), id: uid() };
      change([...g.sheet.layers, item], g.sheet);
    }
  }
  return (
    <div
      className="pp-stage"
      ref={frame}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(e) => {
        if (mode !== "pick" || clean || preview) return;
        const el = (e.target as Element).closest("svg.pp-art > [data-layer]");
        const layer = visible.find((l) => l.id === el?.getAttribute("data-layer"));
        if (layer && !layer.locked) edit(layer);
      }}
    >
      <div
        className="pp-page"
        style={{
          width: sheet.width * scale,
          height: sheet.height * scale,
          transform: "translate(" + pan.x + "px," + pan.y + "px)",
        }}
      >
        <Art sheet={{ ...sheet, layers: visible }} innerRef={art}>
          {!clean && (
            <g data-helper="true">
              {draft[0]?.id === "draft" && <LayerArt item={draft[0]} />}
              {outline &&
                (outline.trace ? (
                  <path d={outline.trace} fill="#27ac7630" stroke="#138156" strokeWidth={u * 2} />
                ) : (
                  <rect
                    x={outline.rect.x}
                    y={outline.rect.y}
                    width={outline.rect.w}
                    height={outline.rect.h}
                    stroke="#138156"
                    strokeWidth={u * 2}
                    fill="#27ac7630"
                  />
                ))}
              {selected.map((item) => (
                <g transform={transform(item)} key={item.id}>
                  <rect
                    x={-3 * u}
                    y={-3 * u}
                    width={item.w + u * 6}
                    height={item.h + u * 6}
                    fill="none"
                    stroke="#138156"
                    strokeWidth={u * 1.8}
                    strokeDasharray={item.locked ? "8 6" : undefined}
                    pointerEvents="none"
                  />
                  {!item.locked && selected.length === 1 && (
                    <>
                      <circle
                        cx={item.w}
                        cy={item.h}
                        r={10 * u}
                        fill="#138156"
                        stroke="#fff"
                        strokeWidth={u * 2}
                        data-handle="scale"
                        cursor="nwse-resize"
                      />
                      <path d={"M" + item.w / 2 + " 0v" + -u * 26} stroke="#138156" strokeWidth={u * 1.5} />
                      <circle
                        cx={item.w / 2}
                        cy={-u * 26}
                        r={9 * u}
                        fill="#fff"
                        stroke="#138156"
                        strokeWidth={u * 2}
                        data-handle="rotate"
                        cursor="grab"
                      />
                    </>
                  )}
                </g>
              ))}
              {!preview &&
                sheet.annotations.map((mark, index) => {
                  const b = markAt(sheet, mark);
                  return (
                    <g key={mark.id} transform={transform(b)}>
                      <rect
                        width={b.w}
                        height={b.h}
                        stroke="#ab6022"
                        strokeDasharray="10 7"
                        strokeWidth={u * 1.4}
                        fill="none"
                        pointerEvents="none"
                      />
                      <g data-mark={mark.id} cursor="pointer" transform={"translate(" + 13 * u + " " + 13 * u + ")"}>
                        <circle r={12 * u} fill="#ab6022" />
                        <text fill="white" fontSize={13 * u} textAnchor="middle" y={4 * u}>
                          {index + 1}
                        </text>
                      </g>
                    </g>
                  );
                })}
            </g>
          )}
        </Art>
      </div>
      {!clean &&
        zoomTarget &&
        createPortal(
          <div className="pp-row pp-zoom">
            <Btn icon={Minus} label={w.sizeDown} quiet small onClick={() => setZoom((z) => Math.max(0.4, z / 1.2))} />
            <Btn
              icon={Maximize}
              label={w.fit}
              quiet
              small
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
            />
            <Btn icon={Plus} label={w.sizeUp} quiet small onClick={() => setZoom((z) => Math.min(6, z * 1.2))} />
          </div>,
          zoomTarget,
        )}
    </div>
  );
}
