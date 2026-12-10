import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_MINTBOT_STYLE, MINTBOT_NAP_STYLE, type MintBotStyle, type MintBotApi } from "@shared/mintbot";
import { loadMiboAtlas, miboArt, miboLookDirection, miboLookStep, miboLookStepMs } from "./mibo-art";
import { MiBoNapCompanion, MiBoNapPortrait } from "./MiBoNapCompanion";
import layout from "../assets/mibo/frames.json";

type Frame = typeof layout.cells[number];
const frames = (state: string) => layout.cells.filter(cell => cell.state === state).sort((a, b) => a.column - b.column);
const idle = frames("idle"), wave = frames("waving");
const looks = new Map(frames("look").map(cell => [cell.angleDegrees, cell]));
const blinkMs = [3000, 42, 38, 45, 55, 65];
// Raise the hand, hold the wave, then settle into the front-facing pose before turning.
const waveMs = [140, 180, 260, 180];
const settleMs = 160;
const followAfterLeaveMs = 6_000;
export function MiBoAvatar({ size, style = DEFAULT_MINTBOT_STYLE, companion = false, badge, activation = 0, stateSource }: {
  size:number; style?:MintBotStyle; companion?:boolean; badge?:ReactNode; activation?:number; stateSource?:Pick<MintBotApi,"companionState"|"onCompanionChanged">;
}) {
  if (style === MINTBOT_NAP_STYLE) {
    return companion ? <MiBoNapCompanion size={size} badge={badge} activation={activation} stateSource={stateSource} /> : <MiBoNapPortrait size={size} />;
  }
  if (companion) return <Companion key={style} size={size} style={style} badge={badge} />;
  const art = miboArt(style), scale = size / art.crop;
  return <span aria-hidden="true" className="mintbot-avatar" style={{ width: size, height: size,
    backgroundImage: `url("${art.poster}")`, backgroundRepeat: "no-repeat",
    backgroundSize: `${layout.cellWidth * scale}px ${layout.cellHeight * scale}px`,
    backgroundPosition: `${-(art.eyeX - art.crop / 2) * scale}px ${-Math.max(0, art.eyeY - art.crop * .6) * scale}px`,
  }} />;
}

function Companion({ size, style, badge }: { size:number; style:Exclude<MintBotStyle, typeof MINTBOT_NAP_STYLE>; badge?:ReactNode }) {
  const { atlas, poster, eyeX, eyeY, crownY } = miboArt(style);
  const ref = useRef<HTMLSpanElement>(null);
  const sprite = useRef<HTMLSpanElement>(null);
  const [frame, setFrame] = useState<Frame>();
  useEffect(() => {
    const element = ref.current!;
    const artwork = sprite.current!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let active = true, ready = false, waving = false, following = false;
    let direction: number | undefined, shownDirection: number | undefined, timer: number | undefined;
    let followTimer: number | undefined;
    const playing = () => active && ready && !document.hidden && !motion.matches;
    const stop = () => window.clearTimeout(timer);
    function rest(index = 0) {
      stop();
      waving = false;
      if (!playing()) { setFrame(undefined); return; }
      if (direction !== undefined) {
        shownDirection = miboLookStep(shownDirection, direction);
        setFrame(looks.get(shownDirection!));
        if (shownDirection !== direction) timer = window.setTimeout(rest, miboLookStepMs);
        return;
      }
      shownDirection = undefined;
      setFrame(idle[index]);
      timer = window.setTimeout(() => rest((index + 1) % idle.length), blinkMs[index]);
    }
    function greet(index = 0) {
      stop();
      if (!playing()) { rest(); return; }
      waving = true;
      if (index === wave.length) {
        setFrame(idle[0]);
        timer = window.setTimeout(rest, settleMs);
      } else {
        setFrame(wave[index]);
        timer = window.setTimeout(() => greet(index + 1), waveMs[index]);
      }
    }
    function move(event: PointerEvent) {
      if (event.pointerType === "touch") return;
      const next = miboLookDirection(artwork.getBoundingClientRect(), eyeX, eyeY, event, direction);
      if (next === direction) return;
      direction = next;
      if (ready && !waving) rest();
    }
    function enter(event: PointerEvent) {
      if (document.hidden || motion.matches || event.pointerType === "touch") return;
      window.clearTimeout(followTimer);
      if (!following) {
        following = true;
        window.addEventListener("pointermove", move, { capture: true, passive: true });
        window.addEventListener("blur", stopFollowing);
        if (ready) greet();
      }
      move(event);
    }
    function leave(event: PointerEvent) {
      if (!following || event.pointerType === "touch") return;
      window.clearTimeout(followTimer);
      followTimer = window.setTimeout(stopFollowing, followAfterLeaveMs);
    }
    function stopFollowing() {
      window.clearTimeout(followTimer);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("blur", stopFollowing);
      following = false;
      direction = undefined;
      if (active) rest();
    }
    const sync = () => {
      stopFollowing();
      if (!ready && !document.hidden && !motion.matches) {
        void loadMiboAtlas(atlas).then(() => {
          if (!active || ready) return;
          ready = true;
          if (following) greet(); else rest();
        }, () => {});
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    return () => {
      active = false;
      stopFollowing();
      stop();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
    };
  }, [atlas, eyeX, eyeY]);
  const scale = size / layout.cellHeight;
  return <span ref={ref} className="mibo-companion" aria-hidden="true">
    <span ref={sprite} className="mibo-sprite" style={{
      width: layout.cellWidth * scale, height: size,
      backgroundImage: `url("${frame ? atlas : poster}")`, backgroundRepeat: "no-repeat",
      backgroundSize: frame ? `${layout.width * scale}px ${layout.height * scale}px` : "100% 100%",
      backgroundPosition: frame ? `${-frame.x * scale}px ${-frame.y * scale}px` : "0 0",
    }}>
      {badge && <span className="mibo-head-anchor" style={{ left: eyeX * scale, top: crownY * scale }}>{badge}</span>}
    </span>
  </span>;
}
