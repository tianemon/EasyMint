import { useMemo, useState } from "react";
import {
  Layers,
  MessageSquare,
  Palette,
  PenLine,
  Scan,
  Shapes,
  Sailboat,
  Sprout,
  CloudRain,
  Citrus,
  Cat,
  LayoutTemplate,
} from "lucide-react";
import type { Layer, Sheet } from "@shared/paper/model";
import { Btn, Dialog, usePaper } from "../../../renderer/src/components/paper/common";
import { Art } from "./Artwork";
import { layouts, makeLayout, type Illustration } from "./layouts";

export function PageLayouts({
  sheet,
  add,
  close,
}: {
  sheet: Sheet;
  add: (layers: Layer[]) => void;
  close: () => void;
}) {
  const { words: w, appearance } = usePaper();
  const [subject, choose] = useState<Illustration>("coast");
  const examples = useMemo(
    () =>
      layouts.map((layout) => ({
        layout,
        layers: makeLayout(sheet, layout, subject, appearance.look, w),
      })),
    [sheet, subject, appearance.look, w],
  );
  return (
    <Dialog title={w.life.layout} close={close} wide>
      <div className="pp-stack">
        <div className="life-tabs" role="group" aria-label={w.life.addIllustration}>
          {(["coast", "citrus"] as const).map((k) => (
            <button type="button" key={k} aria-pressed={subject === k} onClick={() => choose(k)}>
              {w.life[k]}
            </button>
          ))}
        </div>
        <small>{w.life.layoutHint}</small>
        <div className="journal-layout-options">
          {examples.map(({ layout, layers }) => (
            <button type="button" key={layout} aria-label={w.life[layout]} onClick={() => add(layers)}>
              <Art sheet={{ ...sheet, layers }} />
              <span>{w.life[layout]}</span>
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

const ideas = [
  ["gouache", "ideaGouache", Citrus],
  ["night", "ideaNight", CloudRain],
  ["botanical", "ideaBotanical", Sprout],
  ["print", "ideaPrint", Sailboat],
  ["sticker", "ideaSticker", Cat],
] as const;

export function Studio({
  style,
  hasNotes,
  inspire,
  open,
  draw,
  comments,
  close,
}: {
  style: boolean;
  hasNotes: boolean;
  inspire: (text: string) => void;
  open: (type: "paper" | "layouts" | "materials" | "layers") => void;
  draw: () => void;
  comments: () => void;
  close: () => void;
}) {
  const { words: w } = usePaper();
  return (
    <Dialog title={style ? w.life.style : "MiBo " + w.life.studio} close={close}>
      <div className="pp-stack journal-studio">
        {!style && (
          <div className="journal-studio-actions">
            <Btn icon={Scan} label={w.whole} onClick={() => inspire("")}>
              {w.whole}
            </Btn>
            <Btn icon={Shapes} label={w.materials} onClick={() => open("materials")}>
              {w.materials}
            </Btn>
            <Btn icon={LayoutTemplate} label={w.life.layout} onClick={() => open("layouts")}>
              {w.life.layout}
            </Btn>
            <Btn icon={PenLine} label={w.sketch} onClick={draw}>
              {w.sketch}
            </Btn>
            <Btn icon={Layers} label={w.layers} onClick={() => open("layers")}>
              {w.layers}
            </Btn>
            <Btn icon={MessageSquare} label={w.messages} disabled={!hasNotes} onClick={comments}>
              {w.messages}
            </Btn>
          </div>
        )}
        <Btn icon={Palette} label={w.paper} onClick={() => open("paper")}>
          {w.paper}
        </Btn>
        <strong>{style ? w.life.style : w.life.inspire}</strong>
        <small>{style ? w.life.styleHint : w.life.artHints}</small>
        {ideas.map(([key, example, Icon]) => (
          <button
            type="button"
            key={key}
            className="journal-idea"
            onClick={() => inspire(w.life.drawSkill + " " + w.life[key] + " · " + w.life[example])}
          >
            <Icon aria-hidden="true" size={21} strokeWidth={1.6} />
            <span>
              <b>{w.life[key]}</b>
              <small>{w.life[example]}</small>
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
