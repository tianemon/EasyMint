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
import type { Sheet } from "@shared/paper/model";
import { Btn, Dialog, usePaper } from "../../../renderer/src/components/paper/common";
import type { Illustration, Layout } from "./layouts";
import { applyTemplate, classic, reusableTemplate } from "./templates";
import { Scenes, TemplateGallery } from "./TemplateGallery";

export function PageLayouts({
  sheet,
  add,
  close,
}: {
  sheet: Sheet;
  add: (page: Sheet) => void;
  close: () => void;
}) {
  const { words: w } = usePaper();
  const original = useMemo(() => reusableTemplate(sheet, w), [sheet, w]);
  const [subject, choose] = useState<Illustration>(original?.subject ?? "coast");
  const [picked, pick] = useState<Layout>();
  const selected = picked ?? original?.key;
  return (
    <Dialog title={w.life.layout} close={close} wide>
      <div className="pp-stack journal-layout-picker">
        {sheet.layers.length > 0 && (
          <div className="journal-keep">{original ? w.life.reflowHint : w.life.layoutHint}</div>
        )}
        <TemplateGallery
          date={sheet.date}
          subject={subject}
          selected={selected}
          choose={(key) => {
            if (key === "blank") return;
            if (classic(key) && !original?.photo) pick(key);
            else add(applyTemplate(sheet, key, subject, w, original));
          }}
        />
        {selected && classic(selected) && !original?.photo && (
          <div className="journal-scene-choice">
            <Scenes subject={subject} choose={choose} />
            <Btn
              primary
              label={w.life.applyLayout}
              onClick={() => add(applyTemplate(sheet, selected, subject, w, original))}
            />
          </div>
        )}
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
