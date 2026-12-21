import { LoaderCircle, Mic, Square, X } from "lucide-react";
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { voiceMaxSeconds, type VoiceHoldShortcut } from "@shared/voice-input";
import { uiText, useUiLocale } from "../lib/i18n";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { ComposerPopover } from "./ui/ComposerPopover";
import { modalAllowsShortcut, registerLocalEscape } from "./ui/Modal";
import { toast } from "./ui/Toast";
import { useVoiceInputConfigured, VoiceInputSettingsDialog } from "./settings/VoiceInputSettings";

export type VoicePhase = "idle" | "permission" | "recording" | "transcribing";
const waveWidth = 68;
const waveHeight = 26;
const waveCenter = waveHeight / 2;
const flatEndWidth = 8;
const maxPeakSpacing = 4;
// Halving both the peak spacing and step duration preserves horizontal speed.
const scrollStepMs = 115 / 2;
const waveformGain = 1.12;
const flatWavePath = (width: number) => `M0 ${waveCenter}H${width}`;
const flatWave = flatWavePath(waveWidth);

function wavePath(samples: readonly number[], offset: number, width: number, peakSpacing: number): string {
  const waveSpan = width - flatEndWidth * 2;
  let path = `M0 ${waveCenter}H${flatEndWidth}`;
  let previousX = flatEndWidth, previousY = waveCenter;
  function curveTo(x: number, y: number) {
    // Longer horizontal tangents steepen the middle of each transition while rounding its ends.
    const tangent = (x - previousX) * 0.8;
    const startControl = (previousX + tangent).toFixed(2);
    const endControl = (x - tangent).toFixed(2);
    path += `C${startControl} ${previousY.toFixed(2)} ${endControl} ${y.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)}`;
    previousX = x;
    previousY = y;
  }
  for (const [index, sample] of samples.entries()) {
    const x = waveSpan - (samples.length - index - 0.5) * peakSpacing - offset;
    if (x <= 0 || x >= waveSpan) continue;
    // Ease history out on the left without hiding new peaks on the right.
    const taper = Math.min(1, x / (peakSpacing * 6));
    curveTo(flatEndWidth + x, waveCenter + sample * taper * (waveCenter - 2));
  }
  curveTo(width - flatEndWidth, waveCenter);
  return `${path}H${width}`;
}

interface Recording {
  id: string;
  owner: string;
  mode: "toggle" | "hold";
  controller: AbortController;
  capture?: VoiceCapture;
  sendWhenReady?: boolean;
  stopping?: boolean;
  transcribing?: boolean;
}

let holdUsers = 0;
export interface DictationSendControl { finishForSend():boolean }
export function VoiceInputButton({ active, owner, onText, onStart, control, onPhaseChange, onReadyToSend }: { active: boolean; owner: string; onText: (text: string) => void; onStart?: () => void; control?:React.Ref<DictationSendControl>; onPhaseChange?: (phase: VoicePhase) => void; onReadyToSend?:()=>void }): JSX.Element | null {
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

  const callbacks=useRef({onText,onStart,onReadyToSend});
  callbacks.current={onText,onStart,onReadyToSend};
  useEffect(() => { onPhaseChange?.(phase); }, [phase, onPhaseChange]);
  useEffect(() => () => onPhaseChange?.("idle"), [onPhaseChange]);
  useImperativeHandle(control,()=>({finishForSend(){
    const recording=pending.current;
    if(!recording)return false;
    if(current(recording)){
      recording.sendWhenReady=true;
      if(recording.capture)void finish(recording);
    }
    return true;
  }}));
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
      if (result.ok && result.text.trim()) { callbacks.current.onText(result.text); if(recording.sendWhenReady)callbacks.current.onReadyToSend?.(); }
      else if (result.ok) toast(uiText("voiceInput.empty"));
      else if (result.reason !== "cancelled") toast(uiText(`voiceInput.error.${result.reason}`));
    } catch {
      if (current(recording)) toast(uiText("voiceInput.error.unavailable"));
    } finally {
      if (current(recording)) { pending.current = undefined; setPhase("idle"); }
    }
  }

  function prepareRecording(): boolean {
    if (!api || !active) return false;
    setPopover(false);
    if (configured) return true;
    setSettings(true);
    return false;
  }

  async function startRecording(mode: Recording["mode"]) {
    if (!navigator.mediaDevices?.getUserMedia) { toast(uiText("voiceInput.error.noDevice")); return; }
    callbacks.current.onStart?.();
    const recording: Recording = { id: crypto.randomUUID(), owner, mode, controller: new AbortController() };
    pending.current = recording;
    setPhase("permission");
    try {
      const capture = await startVoiceCapture(recording.controller.signal, () => void finish(recording), () => {
        if (current(recording)) { cancel(); toast(uiText("voiceInput.error.noDevice")); }
      });
      if (!current(recording)) { recording.controller.abort(); return; }
      recording.capture = capture;
      setPhase("recording");
      if(recording.sendWhenReady)void finish(recording);
    } catch (error) {
      if (!current(recording)) return;
      cancel();
      const name = error instanceof Error ? error.name : "";
      toast(uiText(name === "NotAllowedError" || name === "SecurityError" ? "voiceInput.error.permission"
        : name === "NotFoundError" || name === "NotReadableError" ? "voiceInput.error.noDevice" : "voiceInput.error.capture"));
    }
  }

  async function toggle() {
    if (!prepareRecording()) return;
    const existing = pending.current;
    if (!existing) await startRecording("toggle");
    else if (existing.capture && !existing.stopping) await finish(existing);
    else cancel();
  }

  function holdShortcut(action: VoiceHoldShortcut) {
    const recording = pending.current;
    if (action === "press") {
      if (!recording && modalAllowsShortcut(trigger.current) && !document.querySelector("[data-settings-workspace]") && prepareRecording()) {
        void startRecording("hold");
      }
    } else if (recording?.mode === "hold") {
      if (action === "release" && recording.capture) void finish(recording);
      else if (!recording.stopping) cancel();
    }
  }

  useEffect(() => {
    if (phase !== "idle" && trigger.current?.closest('[aria-modal="true"]')) return registerLocalEscape(trigger.current, cancel);
  }, [phase,cancel]);
  const actions = useRef({ toggle, finish, holdShortcut });
  actions.current = { toggle, finish, holdShortcut };
  useEffect(() => {
    if (!mac || !active || !api?.onHoldShortcut || !api.setHoldShortcutActive) return;
    const unsubscribe = api.onHoldShortcut(action => actions.current.holdShortcut(action));
    if (++holdUsers === 1) void api.setHoldShortcutActive(true).catch(console.error);
    return () => {
      unsubscribe();
      if (pending.current?.mode === "hold") cancel();
      if (--holdUsers === 0) void api.setHoldShortcutActive(false).catch(() => {});
    };
  }, [active, api, cancel, mac, owner]);
  useEffect(() => {
    if (!api || !active) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || !modalAllowsShortcut(trigger.current) || document.querySelector("[data-settings-workspace]")) return;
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
    const svg = path.ownerSVGElement!;
    let width = waveWidth;
    let peakSpacing = 0;
    const samples: number[] = [];
    let livePeak = 0;
    let offset = 0;
    let direction = 1;
    let previousTime = 0;
    let previousPath = flatWave;
    let frame = 0;
    // Keep the pitch in CSS pixels instead of stretching a fixed set of peaks across the composer.
    const resize = () => {
      const nextWidth = Math.max(waveWidth, svg.clientWidth || 0);
      if (peakSpacing && nextWidth === width) return;
      const nextSpacing = Math.min(maxPeakSpacing, (nextWidth - flatEndWidth * 2) / 30);
      offset = peakSpacing ? offset * nextSpacing / peakSpacing : 0;
      width = nextWidth;
      peakSpacing = nextSpacing;
      const count = Math.ceil((width - flatEndWidth * 2) / peakSpacing) + 1;
      if (count > samples.length) samples.unshift(...Array<number>(count - samples.length).fill(0));
      else samples.splice(0, samples.length - count);
      svg.setAttribute("viewBox", `0 0 ${width} ${waveHeight}`);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(svg);
    const draw = (now: number) => {
      const level = capture.level();
      const elapsed = previousTime ? Math.min(50, now - previousTime) : 16;
      previousTime = now;
      const sample = level > 0.04 ? Math.min(1, level * waveformGain) : 0;
      if (reducedMotion) {
        for (let index = 0; index < samples.length; index++) samples[index] = index % 2 ? -sample : sample;
      } else {
        offset += elapsed * peakSpacing / scrollStepMs;
        while (offset >= peakSpacing) {
          offset -= peakSpacing;
          samples.shift();
          samples.push(0);
          direction = -direction;
          livePeak = 0;
        }
        // Update the active peak on the next frame; only history advances on the scroll clock.
        livePeak = Math.max(livePeak, sample);
        samples[samples.length - 1] = direction * livePeak;
      }
      const nextPath = samples.some(Boolean) ? wavePath(samples, offset, width, peakSpacing) : flatWavePath(width);
      if (nextPath !== previousPath) path.setAttribute("d", nextPath);
      previousPath = nextPath;
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    const timer = window.setTimeout(() => void actions.current.finish(recording), voiceMaxSeconds * 1000);
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [phase]);

  if (!api) return null;
  const showPopover = () => { window.clearTimeout(hideTimer.current); if (active && phase === "idle" && !settings) setPopover(true); };
  const hidePopover = () => { window.clearTimeout(hideTimer.current); hideTimer.current = window.setTimeout(() => setPopover(false), 240); };
  const label = phase === "permission" ? uiText("voiceInput.preparing") : phase === "idle" ? uiText("voiceInput.title") : phase === "recording" ? uiText("voiceInput.stop") : uiText("common.cancel");
  return (
    <div className="voice-input-controls flex shrink-0 items-center gap-1" data-phase={phase} onMouseEnter={showPopover} onMouseLeave={hidePopover}
      onBlur={(event) => { if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget) && !panel.current?.contains(event.relatedTarget)) hidePopover(); }}>
      {phase === "recording" && <>
        <button type="button" className="inp-icon-btn voice-input-cancel" aria-label={uiText("voiceInput.cancelRecording")} onClick={cancel}>
          <X size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <svg className="voice-input-wave" width={waveWidth} height={waveHeight} viewBox={`0 0 ${waveWidth} ${waveHeight}`}
          preserveAspectRatio="none" aria-hidden="true">
          <path ref={wave} d={flatWave} vectorEffect="non-scaling-stroke" />
        </svg>
      </>}
      <button ref={trigger} type="button" className="inp-icon-btn voice-input-trigger" disabled={!active}
        data-unconfigured={!configured} data-recording={phase === "recording"} aria-label={label}
        aria-description={phase === "transcribing" ? uiText("voiceInput.transcribing") : undefined}
        aria-busy={phase === "permission" || phase === "transcribing"}
        aria-expanded={popover} aria-controls={popover ? popupId : undefined} aria-keyshortcuts={mac ? "Meta+M Meta+Shift+M" : "Control+Shift+M"}
        onFocus={showPopover} onClick={() => void toggle()}>
        {phase === "permission" ? <LoaderCircle size={15} strokeWidth={1.8} className="animate-spin origin-center" aria-hidden="true" />
          : phase === "recording" ? <Square size={15} fill="currentColor" stroke="none" aria-hidden="true" />
            : <Mic size={15} strokeWidth={1.8} aria-hidden="true" />}
      </button>
      {popover && <ComposerPopover anchor={trigger} panel={panel} align="center" id={popupId} onDismiss={() => setPopover(false)} aria-label={uiText("voiceInput.title")}>
        <div className="voice-input-popover" onMouseEnter={showPopover} onMouseLeave={hidePopover}>
          <span className="voice-input-shortcuts">
            {mac && <>
              <kbd>⌘M</kbd>
              <span>{uiText("voiceInput.holdToRecord")}</span>
            </>}
            <kbd>{shortcut}</kbd>
            <span>{uiText("voiceInput.toggleRecording")}</span>
          </span>
          <button type="button" className="settings-action settings-action--compact" onClick={() => { setPopover(false); setSettings(true); }}>{uiText("voiceInput.settings")}</button>
        </div>
      </ComposerPopover>}
      {settings && <VoiceInputSettingsDialog configured={configured} onClose={() => setSettings(false)} />}
    </div>
  );
}
