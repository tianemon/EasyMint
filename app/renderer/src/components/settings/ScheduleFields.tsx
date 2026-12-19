import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface FieldProps {
  id: string;
  className: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}
const popupClass = "em-menu-enter absolute inset-x-0 top-full z-dropdown mt-1 rounded-[var(--radius-lg)] bg-surface-elevated shadow-xl";
const pickClass = "rounded-[var(--radius-md)] text-text-primary hover:bg-surface-hover focus-visible:bg-surface-hover";

function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith("0000")) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = calendarDate(year!, month! - 1, day!);
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

function monthFor(value: string) {
  const [year, month] = (validDate(value) ? value : new Date().toLocaleDateString("sv-SE")).split("-").map(Number);
  return calendarDate(year!, month! - 1, 1);
}

export function ScheduleDateField({ id, className, value, disabled, onChange, label, previous, next, invalid }: FieldProps & {
  label: string; previous: string; next: string; invalid: string;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => monthFor(value));
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });
  useEffect(() => {
    input.current?.setCustomValidity(!value || validDate(value) ? "" : invalid);
  }, [invalid, value]);
  useEffect(() => {
    if (open) (panel.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
      panel.current?.querySelector<HTMLButtonElement>('[data-calendar-day]'))?.focus();
  }, [open]);
  return <div className="relative" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <input id={id} ref={input} required inputMode="numeric" placeholder="YYYY-MM-DD" maxLength={10}
      className={className + " pr-10"} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} />
    <button type="button" ref={trigger} className={`${pickClass} absolute inset-y-1 right-1 grid w-8 place-items-center disabled:opacity-50`}
      aria-label={label} aria-haspopup="dialog" data-overlay-escape={open || undefined} aria-expanded={open} aria-controls={id + "-calendar"} disabled={disabled}
      onClick={() => { if (!open) setMonth(monthFor(value)); setOpen(!open); }}><CalendarDays size={14} aria-hidden="true" /></button>
    {open && !disabled && <div ref={panel} id={id + "-calendar"} role="dialog" aria-label={label} data-overlay-escape="true"
      className={popupClass + " min-w-48 p-2 text-xs"}>
      <div className="flex items-center justify-between gap-1 p-1">
        <button type="button" aria-label={previous} className={pickClass + " p-1"} disabled={year <= 1 && monthIndex === 0}
          onClick={() => setMonth(calendarDate(year, monthIndex - 1, 1))}><ChevronLeft size={14} aria-hidden="true" /></button>
        <span aria-live="polite">{new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(month)}</span>
        <button type="button" aria-label={next} className={pickClass + " p-1"} disabled={year >= 9999 && monthIndex === 11}
          onClick={() => setMonth(calendarDate(year, monthIndex + 1, 1))}><ChevronRight size={14} aria-hidden="true" /></button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center" onKeyDown={event => {
        const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const move = moves[event.key];
        if (move === undefined) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-calendar-day]"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        buttons[index + move]?.focus();
      }}>
        {Array.from({ length: 7 }, (_, index) => <span key={index} className="py-1 text-text-secondary">
          {new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" }).format(calendarDate(2024, 0, 7 + index))}
        </span>)}
        {Array.from({ length: month.getUTCDay() }, (_, index) => <span key={index} />)}
        {Array.from({ length: calendarDate(year, monthIndex + 1, 0).getUTCDate() }, (_, index) => {
          const date = calendarDate(year, monthIndex, index + 1);
          const iso = date.toISOString().slice(0, 10);
          return <button type="button" key={iso} aria-label={format.format(date)} aria-pressed={iso === value} data-calendar-day
            className={`${pickClass} py-1 tabular-nums ${iso === value ? "bg-accent-bg text-accent font-medium" : ""}`}
            onClick={() => { onChange(iso); setOpen(false); trigger.current?.focus(); }}>{index + 1}</button>;
        })}
      </div>
    </div>}
  </div>;
}

export function TimeZoneField({ id, className, value, disabled, onChange, zones }: FieldProps & { zones: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const optionId = (index: number) => `${id}-zone-${index}`;
  const query = value.toLowerCase().trim().replaceAll(" ", "_");
  const choices = (zones.includes(value) ? zones : zones.filter(zone => zone.toLowerCase().includes(query))).slice(0, 50);
  const visible = open && choices.length > 0 && !disabled;
  useEffect(() => { if (visible && highlight >= 0) document.getElementById(optionId(highlight))?.scrollIntoView?.({ block: "nearest" }); }, [visible, highlight, id]);
  return <div className="relative" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <input id={id} className={className} required role="combobox" aria-autocomplete="list" autoComplete="off" spellCheck={false}
      aria-expanded={visible} aria-controls={visible ? id + "-choices" : undefined}
      aria-activedescendant={visible && highlight >= 0 ? optionId(highlight) : undefined}
      value={value} disabled={disabled} onFocus={() => { setOpen(true); setHighlight(-1); }}
      onChange={event => { onChange(event.target.value); setOpen(true); setHighlight(-1); }}
      onKeyDown={event => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (!choices.length) return;
          event.preventDefault();
          setOpen(true);
          const delta = event.key === "ArrowDown" ? 1 : -1;
          setHighlight(index => index < 0 || !visible ? (delta > 0 ? 0 : choices.length - 1) : (index + delta + choices.length) % choices.length);
        } else if (event.key === "Enter" && visible && highlight >= 0 && choices[highlight]) {
          event.preventDefault();
          onChange(choices[highlight]!);
          setOpen(false);
        }
      }} />
    {visible && <ul id={id + "-choices"} role="listbox" aria-labelledby={id}
      className={popupClass + " max-h-48 overflow-auto py-1 text-xs"}>
      {choices.map((zone, index) => <li key={zone} id={optionId(index)} role="option" aria-selected={highlight === index}
        className={`cursor-pointer break-all px-3 py-1.5 hover:bg-surface-hover ${highlight === index ? "bg-accent-bg text-accent" : ""}`}
        onMouseDown={event => event.preventDefault()}
        onClick={() => { onChange(zone); setOpen(false); }}>{zone}</li>)}
    </ul>}
  </div>;
}
