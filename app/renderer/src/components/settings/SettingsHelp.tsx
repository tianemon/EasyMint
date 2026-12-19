import { CircleQuestionMark } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

/** A help button and its explanation for a wrapping settings row. */
export function SettingsHelp({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="settings-help-button" aria-label={label} aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(value => !value)}>
      <CircleQuestionMark size={15} strokeWidth={1.8} aria-hidden="true" />
    </button>
    <div id={id} hidden={!open} className="settings-help-panel">{children}</div>
  </>;
}
