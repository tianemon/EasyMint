import { useCallback, useEffect, useId, useRef, useState } from "react";
import { voiceMaxSeconds } from "@shared/voice-input";
import { uiText, useUiLocale } from "../lib/i18n";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { ComposerPopover } from "./ui/ComposerPopover";
import { hasOpenModal } from "./ui/Modal";
import { toast } from "./ui/Toast";
import { useVoiceInputConfigured, VoiceInputSettingsDialog } from "./settings/VoiceInputSettings";

type VoicePhase = "idle" | "permission" | "recording" | "transcribing";
const waveWidth = 68;
const waveHeight = 24;
const waveCenter = waveHeight / 2;
const flatEndWidth = 8;
const waveSpan = waveWidth - flatEndWidth * 2;
const flatWave = `M0 ${waveCenter}H${waveWidth}`;

function wavePath(level: number, phase: number): string {
  const bendCount = 3;
  const path = [`M0 ${waveCenter}`];
  for (let index = 0; index < bendCount; index++) {
    const up = index % 2 === 0;
    const direction = up ? -1 : 1;
    const center = flatEndWidth + (index + 0.5) * waveSpan / bendCount;
    const height = level * (waveCenter - 2) * (0.78 + 0.22 * Math.sin(phase + index * Math.PI * 2 / bendCount));
    const radius = Math.min(2.25, height / 2);
    const join = Math.min(1.5, height / 4);
    const left = (center - radius).toFixed(2);
    const right = (center + radius).toFixed(2);
    const stem = (waveCenter + direction * join).toFixed(2);
    const turn = (waveCenter + direction * (height - radius)).toFixed(2);
    const arc = radius.toFixed(2);
    path.push(
      `H${(center - radius - join).toFixed(2)}`,
      `Q${left} ${waveCenter} ${left} ${stem}V${turn}`,
      `A${arc} ${arc} 0 0 ${up ? 1 : 0} ${right} ${turn}V${stem}`,
      `Q${right} ${waveCenter} ${(center + radius + join).toFixed(2)} ${waveCenter}`,
    );
  }
  path.push(`H${waveWidth}`);
  return path.join("");
}

interface Recording {
  id: string;
  owner: string;
  controller: AbortController;
  capture?: VoiceCapture;
  stopping?: boolean;
  transcribing?: boolean;
}

export function VoiceInputButton({ active, owner, onText }: { active: boolean; owner: string; onText: (text: string) => void }): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI?.voiceInput;
  const mac = window.electronAPI?.platform === "darwin";
  const shortcut = mac ? "⌘⇧M" : "Ctrl+Shift+M";
  const configured = useVoiceInputConfigured();
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [popover, setPopover] = useState(false);
  const [settings, setSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wave = useRef<SVGPathElement>(null);
  const popupId = useId();
  const hideTimer = useRef<number | undefined>(undefined);
  const pending = useRef<Recording | undefined>(undefined);
  const target = useRef({ active, owner });
  target.current = { active, owner };

  const abort = useCallback(() => {
    const recording = pending.current;
    pending.current = undefined;
    if (!recording) return;
    recording.controller.abort();
    if (recording.transcribing) void api?.cancel(recording.id).catch(() => {});
  }, [api]);
  const cancel = useCallback(() => { abort(); setPhase("idle"); }, [abort]);

  useEffect(() => { cancel(); }, [owner, cancel]);
  useEffect(() => {
    if (!active || !configured) { cancel(); setPopover(false); }
    if (!active) setSettings(false);
  }, [active, configured, cancel]);
  useEffect(() => () => { abort(); window.clearTimeout(hideTimer.current); }, [abort]);

  function current(recording: Recording) {
    return pending.current === recording && target.current.active && target.current.owner === recording.owner;
  }

  async function finish(recording: Recording) {
    if (!api || !current(recording) || !recording.capture || recording.stopping) return;
    recording.stopping = true;
    setPhase("transcribing");
    try {
      const wav = await recording.capture.stop();
      if (!current(recording)) return;
      if (!wav) { toast(uiText("voiceInput.empty")); return; }
      recording.transcribing = true;
      const result = await api.transcribe(recording.id, wav);
      if (!current(recording)) return;
      if (result.ok && result.text) onText(result.text);
      else if (result.ok) toast(uiText("voiceInput.empty"));
      else if (result.reason !== "cancelled") toast(uiText(`voiceInput.error.${result.reason}`));
    } catch {
      if (current(recording)) toast(uiText("voiceInput.error.unavailable"));
    } finally {
      if (current(recording)) { pending.current = undefined; setPhase("idle"); }
    }
  }

  async function toggle() {
    if (!api || !active) return;
    setPopover(false);
    if (!configured) { setSettings(true); return; }
    const existing = pending.current;
    if (existing) {
      if (existing.capture && !existing.stopping) await finish(existing);
      else cancel();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) { toast(uiText("voiceInput.error.noDevice")); return; }
    const recording: Recording = { id: crypto.randomUUID(), owner, controller: new AbortController() };
    pending.current = recording;
    setPhase("permission");
    try {
      const capture = await startVoiceCapture(recording.controller.signal, () => void finish(recording), () => {
        if (current(recording)) { cancel(); toast(uiText("voiceInput.error.noDevice")); }
      });
      if (!current(recording)) { recording.controller.abort(); return; }
      recording.capture = capture;
      setPhase("recording");
    } catch (error) {
      if (!current(recording)) return;
      cancel();
      const name = error instanceof Error ? error.name : "";
      toast(uiText(name === "NotAllowedError" || name === "SecurityError" ? "voiceInput.error.permission"
        : name === "NotFoundError" || name === "NotReadableError" ? "voiceInput.error.noDevice" : "voiceInput.error.capture"));
    }
  }

  const actions = useRef({ toggle, finish });
  actions.current = { toggle, finish };
  useEffect(() => {
    if (!api || !active) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || hasOpenModal() || document.querySelector(".settings-overlay-v3.open")) return;
      const shortcutModifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (pending.current && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (shortcutModifier && event.code === "KeyM" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        void actions.current.toggle();
      }
    };
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [active, api, cancel, mac]);
  useEffect(() => {
    const recording = pending.current, path = wave.current;
    if (phase !== "recording" || !recording?.capture || !path) return;
    const capture = recording.capture;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let amplitude = 0;
    let previousTime = 0;
    let previousPath = flatWave;
    let frame = 0;
    const draw = (now: number) => {
      const level = capture.level();
      const elapsed = previousTime ? Math.min(50, now - previousTime) : 16;
      previousTime = now;
      amplitude += ((level > 0.04 ? level : 0) - amplitude) * (1 - Math.exp(-elapsed / 65));
      const nextPath = amplitude > 0.02 ? wavePath(amplitude, reducedMotion ? 0 : now * 0.011) : flatWave;
      if (nextPath !== previousPath) path.setAttribute("d", nextPath);
      previousPath = nextPath;
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    const timer = window.setTimeout(() => void actions.current.finish(recording), voiceMaxSeconds * 1000);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [phase]);

  if (!api) return null;
  const showPopover = () => { window.clearTimeout(hideTimer.current); if (active && phase === "idle" && !settings) setPopover(true); };
  const hidePopover = () => { window.clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setPopover(false), 240); };
  const label = phase === "idle" ? uiText("voiceInput.title") : phase === "recording" ? uiText("voiceInput.stop") : uiText("common.cancel");
  return (
    <div className="flex shrink-0 items-center gap-1" onMouseEnter={showPopover} onMouseLeave={hidePopover}
      onBlur={(event) => { if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget) && !panel.current?.contains(event.relatedTarget)) hidePopover(); }}>
      {(phase === "permission" || phase === "recording") && <svg className="voice-input-wave" width={waveWidth} height={waveHeight} viewBox={`0 0 ${waveWidth} ${waveHeight}`} aria-hidden="true">
        <path ref={wave} d={flatWave} />
      </svg>}
      {phase === "transcribing" && <span className="text-xs text-text-secondary" role="status">{uiText("voiceInput.transcribing")}</span>}
      <button ref={trigger} type="button" className="inp-icon-btn voice-input-trigger" disabled={!active}
        data-unconfigured={!configured} data-recording={phase === "recording"} aria-label={label}
        aria-busy={phase === "permission" || phase === "transcribing"}
        aria-expanded={popover} aria-controls={popover ? popupId : undefined} aria-keyshortcuts={mac ? "Meta+Shift+M" : "Control+Shift+M"}
        onFocus={showPopover} onClick={() => void toggle()}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {phase === "recording" ? <rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" stroke="none" />
            : <><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6" /></>}
        </svg>
      </button>
      {popover && <ComposerPopover anchor={trigger} panel={panel} align="center" id={popupId} onDismiss={() => setPopover(false)} aria-label={uiText("voiceInput.title")}>
        <div className="voice-input-popover" onMouseEnter={showPopover} onMouseLeave={hidePopover}>
          <kbd>{shortcut}</kbd>
          <button type="button" className="settings-action settings-action--compact" onClick={() => { setPopover(false); setSettings(true); }}>{uiText("voiceInput.settings")}</button>
        </div>
      </ComposerPopover>}
      {settings && <VoiceInputSettingsDialog configured={configured} onClose={() => setSettings(false)} />}
    </div>
  );
}
