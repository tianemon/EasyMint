import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, ChevronLeft, Monitor, Moon, Palette, Sun, type LucideIcon } from "lucide-react";
import { paperLooks, paperModes } from "@shared/paper/appearance";
import { Btn, Dialog, usePaper } from "./common";

const modes = { auto: Monitor, dark: Moon, light: Sun };

export function AppearancePanel({ close }: { close: () => void }) {
  const { words, appearance, setAppearance } = usePaper();
  const labels = words.life;
  return (
    <Dialog title={labels.look} close={close}>
      <div className="pp-stack life-preferences">
        <div className="life-swatches">
          {paperLooks.map((look) => (
            <button
              type="button"
              key={look}
              data-sample={look}
              aria-pressed={appearance.look === look}
              onClick={() => setAppearance({ ...appearance, look })}
            >
              <div className="life-swatch-art" aria-hidden="true">
                <div />
                <i />
                <i />
                <i />
              </div>
              <span>
                {labels[look]}
                {look === appearance.look && <Check size={16} aria-hidden="true" />}
              </span>
            </button>
          ))}
        </div>
        <div role="group" className="life-tabs" aria-label={labels.display}>
          {paperModes.map((mode) => {
            const Icon = modes[mode];
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={appearance.mode === mode}
                onClick={() => setAppearance({ ...appearance, mode })}
              >
                <Icon size={15} />
                {labels[mode]}
              </button>
            );
          })}
        </div>
        <small>{labels.lookTip}</small>
        <Btn label={words.done} primary onClick={close} />
      </div>
    </Dialog>
  );
}

export function BackAction() {
  const { mobile, goBack, words } = usePaper();
  return mobile ? <Btn icon={ChevronLeft} quiet label={words.back} onClick={goBack} /> : null;
}

export function LifeHeader({ title, next, children }: { title: string; next?: ReactNode; children?: ReactNode }) {
  const { words, dark, appearance, setAppearance } = usePaper();
  const [open, show] = useState(false);
  return (
    <header className="pp-row pp-nav life-heading">
      <BackAction />
      <h1>{title}</h1>
      {next}
      <div className="life-actions">
        {children}
        <Btn quiet icon={Palette} label={words.life.look} onClick={() => show(true)} />
        <span className="life-quick-mode">
          <Btn
            quiet
            icon={dark ? Sun : Moon}
            label={dark ? words.life.light : words.life.dark}
            onClick={() => setAppearance({ ...appearance, mode: dark ? "light" : "dark" })}
          />
        </span>
      </div>
      {open && <AppearancePanel close={() => show(false)} />}
    </header>
  );
}

export function LifeDock({
  hint,
  context,
  studio,
  icon: Icon,
  label,
  action,
  text,
  disabled,
}: {
  hint: string;
  context?: string;
  studio?: () => void;
  icon: LucideIcon;
  label: string;
  text?: string;
  action: () => void;
  disabled?: boolean;
}) {
  const { words, onChat } = usePaper();
  const [asking, show] = useState(false);
  const [draft, write] = useState("");
  return (
    <div className="life-dock">
      <button
        type="button"
        className="life-mibo"
        onClick={studio ?? (() => show(true))}
        aria-label={studio ? hint : words.life.askTitle}
      >
        <b>MiBo</b>
        <span>{hint}</span>
      </button>
      <button type="button" className="life-create" aria-label={label} onClick={action} disabled={disabled}>
        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
        {text ?? label}
      </button>
      {asking && (
        <Dialog title={words.life.askTitle} close={() => show(false)}>
          <div className="pp-stack">
            <textarea
              autoFocus
              value={draft}
              aria-label={hint}
              placeholder={hint}
              onChange={(e) => write(e.target.value)}
            />
            <small>{words.life.draftHint}</small>
            <Btn
              primary
              icon={ArrowUpRight}
              label={words.life.toChat}
              onClick={() => {
                const content = draft.trim() || hint;
                show(false);
                onChat(context ? context + "\n" + content : content);
              }}
            >
              {words.life.toChat}
            </Btn>
          </div>
        </Dialog>
      )}
    </div>
  );
}
