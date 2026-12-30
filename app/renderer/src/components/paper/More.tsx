import {usePackageHost, usePackageSlot, PluginIcon} from "../mibo-plugins/Host";
import { useEffect, useId, useRef, useState } from "react";
import { CalendarClock, BookHeart, Ellipsis, FolderOpen, Wallet, NotebookPen, SlidersHorizontal, ToggleLeft, ToggleRight, ArrowLeft } from "lucide-react";
import { miBoFeatures, type FeatureId } from "@shared/mibo-features";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "../ui/ComposerPopover";

const icons = { FolderOpen, Wallet, NotebookPen, BookHeart };

export function MiBoMore({ active, onOpen, state, toggle }: {
  active: boolean;
  onOpen: (which: FeatureId | "schedule") => void;
  state: Record<FeatureId, boolean>;
  toggle?: (id: FeatureId, enabled: boolean) => Promise<void>;
}) {
  const [managing, manage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = miBoFeatures.filter(item => state[item.id]);
  const actions=usePackageSlot("mibo.features");
  const {rpc,directory,canManage}=usePackageHost();
  const packaged=directory?.items.filter(item=>item.builtin)??[];
  const editing = managing;
  async function change(run:()=>Promise<unknown>) {
    if (busy || !toggle) return;
    setBusy(true);
    setError("");
    try { await run(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!active) setOpen(false);
    if (!open) { manage(false); setError(""); }
  }, [active, open]);
  const label = uiText("mibo.paper.more");
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="sb-menu-btn"
        aria-label={label}
        data-em-tooltip={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={(event) => {
          setOpen((value) => !value);
          if (event.detail === 0) requestAnimationFrame(() => panel.current?.querySelector("button")?.focus());
        }}
      >
        <Ellipsis size={19} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && active && (
        <ComposerPopover
          id={id}
          panel={panel}
          anchor={anchor}
          align="end"
          side="bottom"
          aria-label={label}
          className="mibo-more-grid"
          onDismiss={(reason) => {
            setOpen(false);
            if (reason === "escape") anchor.current?.focus();
          }}
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              const buttons = panel.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
              const at = Array.from(buttons).findIndex((b) => b === document.activeElement);
              const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
              buttons[at < 0 ? 0 : (at + step + buttons.length) % buttons.length]?.focus();
            }
          }}
        >
          {editing && <strong className="mibo-ext-title">{uiText("mibo.paper.manage")}</strong>}
          {editing && miBoFeatures.map(({ id, label }) => {
            const Switch = state[id] ? ToggleRight : ToggleLeft;
            return <button key={id} role="switch" className="mibo-ext-action" disabled={!toggle || busy}
              aria-checked={state[id]} onClick={() => void change(()=>toggle!(id,!state[id]))}>
              {uiText(label)}<Switch size={22} aria-hidden="true" />
            </button>;
          })}
          {editing && packaged.map(item=>{
            const Switch=item.enabled?ToggleRight:ToggleLeft;
            return <button key={item.installId} role="switch" className="mibo-ext-action" disabled={!canManage||!rpc||!toggle||busy}
              aria-checked={item.enabled} onClick={()=>void change(()=>rpc!({action:"admin",request:{action:"configure",
                id:item.id,revision:item.revision,enabled:!item.enabled}}))}>
              {item.title}<Switch size={22} aria-hidden="true" />
            </button>
          })}
          {editing && <small className="mibo-ext-help">{error || uiText(toggle ? "mibo.paper.effect" : "mibo.paper.manager")}</small>}
          {!editing && visible.map(({ id: key, label, icon }) => {
            const Icon = icons[icon];
            return (
              <button
                className="mibo-feature-tile" key={key}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpen(key);
                }}
              >
                <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
                {uiText(label)}
              </button>
            );
          })}
          {!editing && <button type="button" data-schedules="" className="mibo-feature-tile" onClick={()=>{setOpen(false);onOpen("schedule")}}>
            <CalendarClock size={22} strokeWidth={1.75}/>{uiText("scheduledTasks.title")}
          </button>}
          {!editing && actions.map(action=>
            <button className="mibo-feature-tile" key={action.key} type="button"
              onClick={()=>{setOpen(false);action.click()}}>
              <PluginIcon name={action.icon} size={22}/>{action.title}
            </button>
          )}
          {toggle && (
            <button className="mibo-ext-action" onClick={() => {
              manage(!managing);
              requestAnimationFrame(() => panel.current?.querySelector("button")?.focus());
            }}>
              {editing ? <ArrowLeft size={16} /> : <SlidersHorizontal size={16} />}
              {uiText(editing ? "ui.MintBot.back" : "mibo.paper.manage")}
            </button>
          )}
        </ComposerPopover>
      )}
    </>
  );
}
