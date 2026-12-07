import { useId, useState, type ReactNode } from "react";

/** A help button and its explanation for a wrapping settings row. */
export function SettingsHelp({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="settings-help-button" aria-label={label} aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(value => !value)}>
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M9.2 9a2.8 2.8 0 0 1 5.6 0c0 1.8-2.8 2.3-2.8 4" />
        <path d="M12 16.5h.01" />
      </svg>
    </button>
    <div id={id} hidden={!open} className="settings-help-panel">{children}</div>
  </>;
}
