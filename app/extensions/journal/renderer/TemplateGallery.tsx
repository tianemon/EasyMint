import { useMemo } from "react";
import { Check, Plus } from "lucide-react";
import type { Sheet } from "@shared/paper/model";
import { usePaper } from "../../../renderer/src/components/paper/common";
import { Art } from "./Artwork";
import type { Illustration } from "./layouts";
import { templates, templateLayers, templatePaper, type Template } from "./templates";

export function Scenes({ subject, choose }: { subject: Illustration; choose: (key: Illustration) => void }) {
  const { words: w } = usePaper();
  return (
    <div className="life-tabs" role="group" aria-label={w.life.addIllustration}>
      {(["coast", "citrus"] as const).map((key) => (
        <button type="button" key={key} aria-pressed={subject === key} onClick={() => choose(key)}>
          {w.life[key]}
        </button>
      ))}
    </div>
  );
}

// Stable thumbnails don't rebuild the illustrations on each title keystroke.
// Only the large preview contains the user's title, caption and selected image.
export function TemplateGallery({
  date,
  subject,
  selected,
  allowBlank,
  choose,
}: {
  date: string;
  subject: Illustration;
  selected?: Template;
  allowBlank?: boolean;
  choose: (key: Template) => void;
}) {
  const { words: w } = usePaper();
  const examples = useMemo(
    () =>
      templates.map((key) => {
        const sheet: Sheet = {
          kind: "sheet",
          book: "",
          title: w.life[key],
          order: 1,
          date,
          width: 900,
          height: 1200,
          color: templatePaper(key),
          paper: "plain",
          layers: [],
          annotations: [],
          applied: [],
        };
        sheet.layers = templateLayers(sheet, key, subject, w);
        return { key, art: <Art sheet={sheet} miniature /> };
      }),
    [date, subject, w],
  );
  return (
    <div className="journal-layout-options" role="group" aria-label={w.life.templates}>
      {[...examples, ...(allowBlank ? [{ key: "blank" as const, art: <Plus size={18} /> }] : [])].map(
        ({ key, art }) => (
          <button
            type="button"
            key={key}
            aria-label={w.life[key]}
            aria-pressed={selected === undefined ? undefined : selected === key}
            data-template={key}
            onClick={() => choose(key)}
          >
            <span className="journal-print" aria-hidden="true">
              {art}
            </span>
            <span>{w.life[key]}</span>
            {selected === key && (
              <i>
                <Check size={13} strokeWidth={2.5} />
              </i>
            )}
          </button>
        ),
      )}
    </div>
  );
}
