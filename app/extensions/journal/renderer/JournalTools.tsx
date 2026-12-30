import { useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Blend,
  Check,
  Circle,
  Crop,
  Eraser,
  Flower,
  Heart,
  Image,
  Leaf,
  Lock,
  LockOpen,
  Minus,
  Moon,
  PenLine,
  PencilLine,
  Scissors,
  Square,
  Star,
  StickyNote,
  Sun,
  Ticket,
  Trash2,
  Waves,
  type LucideIcon,
} from "lucide-react";
import type { Annotation, Layer, Motif, Sheet } from "@shared/paper/model";
import { papers } from "@shared/paper/model";
import { avatars, LayerArt, PhotoFrame, transform } from "./Artwork";
import { bodyId, layerName, templateLabel, titleId } from "./template-labels";
import { asPhoto, fitText } from "./templates";
import { inspectPhoto, photoTypes, usePhotoChoice } from "./PhotoChoice";
import { Btn, Dialog, Picker, Toggle, storeFile, uid, usePaper } from "../../../renderer/src/components/paper/common";
import type { Mode } from "./Canvas";
import { copyLayer, readyLayer } from "./geometry";

export const colors = [
  "#fff9ed",
  "#ffe5bc",
  "#f2d1d3",
  "#f4a586",
  "#d57d56",
  "#af5a57",
  "#f8ca5e",
  "#a3bc9b",
  "#527e65",
  "#a3cbd4",
  "#596f8f",
  "#b3a9e0",
  "#414856",
  "#533a2e",
  "#20282a",
  "#ffffff",
];
const inkColors = [...colors.slice(12, 15), ...colors.slice(3, 12), colors[15]!];
export function Swatches({
  value,
  change,
  palette = colors,
}: {
  value: string;
  change: (c: string) => void;
  palette?: string[];
}) {
  const { words: w } = usePaper();
  return (
    <div className="pp-colors">
      {palette.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={color}
          aria-pressed={value === color}
          style={{ backgroundColor: color }}
          onClick={() => change(color)}
        >
          {color === value && <Check size={17} />}
        </button>
      ))}
      <label className="pp-color-pick">
        <Blend size={17} />
        <input type="color" aria-label={w.color} value={value} onChange={(e) => change(e.target.value)} />
      </label>
    </div>
  );
}
export function Background({ sheet, save, close }: { sheet: Sheet; save: (s: Sheet) => void; close: () => void }) {
  const { words: w } = usePaper();
  const [color, setColor] = useState(sheet.color);
  const [paper, setPaper] = useState(sheet.paper);
  return (
    <Dialog title={w.paper} close={close}>
      <div className="pp-stack">
        <div className="pp-row pp-wrap">
          {papers.map((p) => (
            <Btn key={p} label={w[p]} active={p === paper} onClick={() => setPaper(p)} />
          ))}
        </div>
        <Swatches value={color} change={setColor} />
        <Btn
          primary
          label={w.done}
          onClick={() => {
            save({ ...sheet, paper, color });
            close();
          }}
        />
      </div>
    </Dialog>
  );
}
export function DrawBar({
  mode,
  ink,
  size,
  setMode,
  onInk,
  onSize,
}: {
  mode: Mode;
  ink: string;
  size: number;
  setMode: (m: Mode) => void;
  onInk: (c: string) => void;
  onSize: (v: number) => void;
}) {
  const { words: w } = usePaper();
  return (
    <div className="pp-scroller pp-toolbar">
      {(
        [
          ["pen", PenLine],
          ["marker", PencilLine],
          ["line", Minus],
          ["eraser", Eraser],
        ] as const
      ).map(([key, Icon]) => (
        <Btn key={key} label={w[key]} icon={Icon} active={mode === key} onClick={() => setMode(key)} />
      ))}
      <input
        aria-label={w.size}
        type="range"
        min={2}
        max={32}
        value={size}
        onChange={(e) => onSize(Number(e.target.value))}
      />
      <Swatches palette={inkColors} value={ink} change={onInk} />
    </div>
  );
}
export function Properties({ item, save, close }: { item: Layer; save: (layer: Layer) => void; close: () => void }) {
  const { port, words: w } = usePaper();
  const photo = usePhotoChoice();
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [draft, set] = useState(item);
  const tones = (["color", "ink", "accent"] as const).filter(tone => {
    if (tone === "ink") return item.kind !== "tape";
    if (tone === "accent") return ["sun", "flower", "memo", "frame", "tape", "ticket"].includes(item.kind);
    return !["text", "stamp", "rain", "dots"].includes(item.kind);
  });
  const [tone, setTone] = useState<"color" | "ink" | "accent">(item.kind === "path" ? "ink" : tones[0]!);
  const outline = ["path", "rect", "ellipse", "stamp", "star", "moon", "sun", "heart", "leaf", "flower"].includes(item.kind);
  const pad = Math.hypot(draft.w, draft.h) * 0.55;
  const put = (patch: Partial<Layer>) => set((d) => ({ ...d, ...patch }));
  const text = ["text", "stamp", "ticket", "memo", "frame"].includes(item.kind);
  const step = (
    label: string,
    attr: "alpha" | "angle" | "amount" | "size" | "weight",
    value: number,
    min: number,
    max: number,
    delta = 1,
  ) => (
    <label className="pp-range">
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={delta}
        value={draft[attr] ?? value}
        onChange={(e) => put({ [attr]: Number(e.target.value) })}
      />
      <span>{Math.round((draft[attr] ?? value) * 100) / 100}</span>
    </label>
  );
  const crop = draft.crop ?? { x: 0.5, y: 0.5, zoom: 1 };
  return (
    <Dialog title={w.edit} close={()=>{if(!saving)close()}}>
      <div className="pp-stack" inert={saving}>
        <svg className="pp-prop-preview" aria-hidden="true"
          viewBox={[draft.w/2-pad,draft.h/2-pad,2*pad,2*pad].join(" ")}>
          {photo.selection
            ? <g transform={transform({...draft,x:0,y:0})} opacity={draft.alpha}>
                <PhotoFrame layer={draft} uri={photo.selection.url}/>
              </g>
            : <LayerArt item={{ ...draft, x: 0, y: 0 }} />}
        </svg>
        {(draft.kind==="photo" || draft.kind==="group") && photo.control}
        {text && (
          <>
            <textarea
              rows={3}
              aria-label={w.text}
              value={draft.text ?? ""}
              onChange={(e) => put({ text: e.target.value })}
              autoFocus
              onFocus={(e) => {
                if (e.target.value === w.typeHere) e.target.select();
              }}
            />
            <div className="pp-row pp-wrap">
              <Picker
                label={w.font}
                value={draft.font ?? "pen"}
                items={[
                  ["pen", w.penFont],
                  ["sans", w.sans],
                  ["serif", w.serif],
                  ["mono", w.mono],
                ]}
                onPick={(font) => put({ font: font as Layer["font"] })}
              />
              {(["left", "center", "right"] as const).map((key) => (
                <Btn
                  key={key}
                  label={w[key]}
                  active={draft.align === key}
                  small
                  onClick={() => put({ align: key })}
                />
              ))}
            </div>
            {step(w.size, "size", 40, 10, 160)}
          </>
        )}
        {draft.kind === "mibo" && (
          <div className="pp-row pp-wrap">
            {Object.entries(avatars).map(([key, svg]) => (
              <button
                className="pp-avatar-pick"
                key={key}
                aria-label={key}
                aria-pressed={key === draft.text}
                onClick={() => put({ text: key })}
              >
                <img alt={key} src={"data:image/svg+xml," + encodeURIComponent(svg)} />
              </button>
            ))}
          </div>
        )}
        {(draft.kind === "photo" || photo.selection) && (
          <>
            <h3>
              <Crop size={16} />
              {w.crop}
            </h3>
            {(["zoom", "x", "y"] as const).map((key) => (
              <label className="pp-range" key={key}>
                {w[key]}
                <input
                  type="range"
                  min={key === "zoom" ? 1 : 0}
                  max={key === "zoom" ? 5 : 1}
                  step=".01"
                  value={crop[key]}
                  onChange={(e) => put({ crop: { ...crop, [key]: Number(e.target.value) } })}
                />
              </label>
            ))}
          </>
        )}
        {!["photo", "mibo", "group"].includes(draft.kind) && (
          <>
            <div className="pp-row">
              {tones.map((key) => (
                <Btn key={key} small label={key === "ink" && text ? w.textColor : w[key]} active={tone === key} onClick={() => setTone(key)} />
              ))}
            </div>
            <Swatches value={draft[tone] ?? "#533a2e"} change={(color) => put({ [tone]: color })} />
          </>
        )}
        {["rain", "dots"].includes(item.kind) && step(w.density, "amount", 0.45, 0, 1, 0.01)}
        {outline && step(w.weight, "weight", item.kind === "path" ? 3 : Math.min(item.w,item.h)*0.025, 0, Math.max(64, item.weight ?? 0), 0.5)}
        {step(w.rotate, "angle", 0, -180, 180)}
        {step(w.opacity, "alpha", 1, 0.05, 1, 0.01)}
        {error && <small role="alert">{error}</small>}
        <Btn
          label={w.done}
          primary
          disabled={photo.busy||saving}
          onClick={async () => {
            if (photo.selection) {
              setSaving(true);
              try {
                const asset=await storeFile(port,photo.selection.file);
                save({...asPhoto(draft,asset),crop:draft.crop});
                close();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally { setSaving(false); }
              return;
            }
            const next = { ...draft };
            if (next.kind==="text" && next.text && (templateLabel(next)===bodyId || templateLabel(next)===titleId) && next.size===item.size) {
              next.size=fitText(next.text,next,next.size??36);
            } else if (text && next.text) {
              const size = next.size ?? 36;
              const lines = next.text
                .split("\n")
                .reduce(
                  (count, line) => count + Math.max(1, Math.ceil((Array.from(line).length * size) / next.w)),
                  0,
                );
              next.h = Math.max(next.h, Math.ceil(size * lines * 1.35));
            }
            if(next.kind!=="photo")delete next.crop;
            save(next);
            close();
          }}
        />
      </div>
    </Dialog>
  );
}

const choices: [Motif, LucideIcon][] = [
  ["ticket", Ticket],
  ["memo", StickyNote],
  ["tape", Scissors],
  ["stamp", Circle],
  ["frame", Image],
  ["mibo", Heart],
  ["sun", Sun],
  ["flower", Flower],
  ["leaf", Leaf],
  ["heart", Heart],
  ["moon", Moon],
  ["star", Star],
  ["rain", Waves],
  ["dots", Blend],
  ["ellipse", Circle],
  ["rect", Square],
];
export function Materials({ sheet, add, close }: { sheet: Sheet; add: (value: Layer) => void; close: () => void }) {
  const { port, view, words: w, showError } = usePaper();
  const file = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  async function photo(picked: File) {
    setLoading(true);
    try {
      const url = URL.createObjectURL(picked);
      try {
        const image = await inspectPhoto(picked,url).catch(()=>{throw Error(w.life.invalidPhoto)});
        const asset = await storeFile(port, picked);
        const scale = Math.min((sheet.width * 0.68) / image.width, (sheet.height * 0.6) / image.height);
        const width = image.width * scale,
          height = image.height * scale;
        add({
          kind: "photo",
          id: uid(),
          asset,
          x: (sheet.width - width) / 2,
          y: (sheet.height - height) / 2,
          w: width,
          h: height,
        });
        close();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      showError(e);
    } finally {
      setLoading(false);
    }
  }
  const stickers = view.items.filter((i) => i.doc.kind === "sticker" && !i.doc.trashed);
  return (
    <Dialog title={w.materials} close={close}>
      <div className="pp-stack">
        <input
          hidden
          type="file"
          accept={photoTypes}
          ref={file}
          onChange={(e) => {
            const image = e.target.files?.[0];
            if (image) void photo(image);
            e.target.value = "";
          }}
        />
        <div className="pp-materials">
          <Btn icon={Image} label={w.photo} primary disabled={loading} onClick={() => file.current?.click()}>
            {loading ? w.loadingAsset : w.photo}
          </Btn>
          {choices.map(([kind, Icon]) => (
            <Btn
              key={kind}
              label={w[kind]}
              icon={Icon}
              onClick={() => {
                add(readyLayer(kind, sheet, w));
                close();
              }}
            >
              {w[kind]}
            </Btn>
          ))}
        </div>
        <strong>{w.saved}</strong>
        {!stickers.length && <small>{w.noStickers}</small>}
        {stickers.map((s) => (
          <div key={s.id} className="pp-row">
            <button
              className="pp-btn pp-grow"
              onClick={() => {
                if (s.doc.kind === "sticker") {
                  const layer = copyLayer(s.doc.layer);
                  add({ ...layer, x: (sheet.width - layer.w) / 2, y: (sheet.height - layer.h) / 2 });
                  close();
                }
              }}
            >
              {s.doc.title}
            </button>
            <Btn
              icon={Trash2}
              label={w.delete}
              onClick={() =>
                void port
                  .command({ type: "edit", id: s.id, from: s.doc, doc: { ...s.doc, trashed: true } })
                  .catch(showError)
              }
            />
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function Layers({
  sheet,
  select,
  change,
  close,
}: {
  sheet: Sheet;
  select: (ids: string[]) => void;
  change: (layers: Layer[]) => void;
  close: () => void;
}) {
  const { words: w } = usePaper();
  return (
    <Dialog title={w.layers} close={close}>
      <div className="pp-stack">
        {[...sheet.layers].reverse().map((l, i) => (
          <div className="pp-row" key={l.id}>
            <button
              type="button"
              className="pp-btn pp-grow"
              onClick={() => {
                select([l.id]);
                close();
              }}
            >
              {layerName(l,w)}
            </button>
            <Btn
              label={l.locked ? w.unlock : w.lock}
              icon={l.locked ? Lock : LockOpen}
              onClick={() =>
                change(sheet.layers.map((item) => (item.id === l.id ? { ...item, locked: !item.locked } : item)))
              }
            />
            {(
              [
                [-1, ArrowDown, w.lower],
                [1, ArrowUp, w.raise],
              ] as const
            ).map(([direction, Icon, label]) => (
              <Btn
                key={direction}
                label={label}
                icon={Icon}
                disabled={l.locked || i - direction < 0 || i - direction >= sheet.layers.length}
                onClick={() => {
                  const layers = sheet.layers.filter((item) => l !== item);
                  layers.splice(sheet.layers.length - i - 1 + direction, 0, l);
                  change(layers);
                }}
              />
            ))}
          </div>
        ))}
        {!sheet.layers.length && <small>{w.noLayers}</small>}
      </div>
    </Dialog>
  );
}

export function MarkEditor({
  mark,
  save,
  remove,
  close,
}: {
  mark: Annotation;
  save: (a: Annotation) => void;
  remove?: () => void;
  close: () => void;
}) {
  const { words: w } = usePaper();
  const [text, set] = useState(mark.message);
  const [clip, setClip] = useState(mark.clip ?? false);
  return (
    <Dialog title={w.comment} close={close}>
      <div className="pp-stack">
        <textarea
          aria-label={w.comment}
          placeholder={w.ask}
          value={text}
          onChange={(e) => set(e.target.value)}
          rows={4}
          autoFocus
        />
        {mark.trace && <Toggle label={w.clip} checked={clip} change={setClip} />}
        <div className="pp-row">
          {remove && <Btn label={w.remove} icon={Trash2} onClick={remove} />}
          <div className="pp-grow" />
          <Btn
            label={w.done}
            primary
            disabled={!text.trim()}
            onClick={() => save({ ...mark, message: text.trim(), clip })}
          />
        </div>
      </div>
    </Dialog>
  );
}
