import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MintBotCompanionState, MintBotApi } from "@shared/mintbot";
import atlas from "../assets/mibo/catgirl-nap-atlas.webp";
import layout from "../assets/mibo/frames.json";
import { loadMiboAtlas, miboLookDirection, miboLookStep, miboLookStepMs } from "./mibo-art";

type Frame = typeof layout.cells[number];
const frames = (state: Frame["state"]) => layout.cells.filter(cell => cell.state === state).sort((a,b) => a.column - b.column);
const actions = {
  idle: { frames:frames("idle"), durations:[1680,660,660,840,840,1920] },
  waving: { frames:frames("waving"), durations:[140,140,140,280] },
  running: { frames:frames("running"), durations:[120,120,120,120,120,220] },
  waiting: { frames:frames("waiting"), durations:[150,150,150,150,150,260] },
  review: { frames:frames("review"), durations:[150,150,150,150,150,280] },
  jumping: { frames:frames("jumping"), durations:[140,140,140,140,280] },
  failed: { frames:frames("failed"), durations:[140,140,140,140,140,140,140,240] },
};
type Action = keyof typeof actions;
type Gesture = "waving" | "jumping" | "failed";
const sleeping = actions.idle.frames[0]!;
const standing = actions.running.frames[0]!;
const gaze = new Map(frames("look").map(frame => [frame.angleDegrees,frame]));
const eyeX = 96, eyeY = 67;
const hoverDelayMs = 450;
const followAfterLeaveMs = 6_000;

export function MiBoNapPortrait({size}: {size:number}) {
  const crop = 104;
  const scale = size / crop;
  return <span aria-hidden="true" className="mintbot-avatar" style={{
    width:size,height:size,backgroundImage:'url("' + atlas + '")',backgroundRepeat:"no-repeat",
    backgroundSize:layout.width * scale + "px " + layout.height * scale + "px",
    backgroundPosition:-(standing.x + eyeX - crop / 2) * scale + "px " + -(standing.y + eyeY - crop * .6) * scale + "px",
  }}/>;
}

export function MiBoNapCompanion({size,badge,activation,stateSource:api}: {size:number;badge?:ReactNode;activation:number;stateSource?:Pick<MintBotApi,"companionState"|"onCompanionChanged">}) {
  const pet = useRef<HTMLSpanElement>(null);
  const sprite = useRef<HTMLSpanElement>(null);
  const greet = useRef<() => void>(() => {});
  const lastActivation = useRef(activation);
  const [frame,setFrame] = useState<Frame>(sleeping);

  useEffect(()=>{
    const element = pet.current!;
    const artwork = sprite.current!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let alive = true, ready = false, following = false;
    let phase:MintBotCompanionState["phase"] = "idle";
    let gesture:Gesture | undefined;
    let playing:Action | undefined;
    let frameTimer:number | undefined, followTimer:number | undefined, hoverTimer:number | undefined;
    let direction:number | undefined, shownDirection:number | undefined;
    let generation:string | undefined, noticeSequence = 0, receivedUpdate = false;

    function stopFrames() {
      window.clearTimeout(frameTimer);
      playing = undefined;
    }

    function play(action:Action,index=0) {
      const clip = actions[action];
      playing = action;
      setFrame(clip.frames[index]!);
      frameTimer = window.setTimeout(()=>{
        const next = index + 1;
        if (next < clip.frames.length) { play(action,next); return; }
        if (gesture === action) {
          gesture = undefined;
          stopFrames();
          sync();
        } else if (action !== "waiting") play(action);
      },clip.durations[index]);
    }

    function selectedAction(): Action | undefined {
      if (phase === "waiting") return "waiting";
      if (gesture) return gesture;
      if (phase === "reviewing") return "review";
      if (phase === "working") return "running";
      if (!following) return "idle";
    }

    function sync() {
      const action = selectedAction();
      if (!ready || document.hidden || motion.matches || action === undefined) {
        stopFrames();
        shownDirection = action ? undefined : miboLookStep(shownDirection, direction);
        setFrame(action ? actions[action].frames[0]! : gaze.get(shownDirection) ?? standing);
        if (ready && !document.hidden && !motion.matches && !action && shownDirection !== direction)
          frameTimer = window.setTimeout(sync, miboLookStepMs);
      } else if (playing !== action) {
        shownDirection = undefined;
        stopFrames();
        play(action);
      }
    }

    function move(event:PointerEvent) {
      if (event.pointerType === "touch") return;
      const next = miboLookDirection(artwork.getBoundingClientRect(),eyeX,eyeY,event,direction);
      if (next === direction) return;
      direction = next;
      if (following && phase === "idle" && !gesture) sync();
    }

    function stopTracking() {
      window.clearTimeout(hoverTimer);
      window.clearTimeout(followTimer);
      window.removeEventListener("pointermove",move,true);
      following = false;
      direction = undefined;
    }
    function endFollowing() {
      stopTracking();
      sync();
    }

    function leave(event:PointerEvent) {
      if (event.pointerType === "touch") return;
      window.clearTimeout(hoverTimer);
      if (!following) { stopTracking(); return; }
      window.clearTimeout(followTimer);
      followTimer = window.setTimeout(endFollowing,followAfterLeaveMs);
    }

    function enter(event:PointerEvent) {
      if (document.hidden || motion.matches || event.pointerType === "touch") return;
      window.clearTimeout(followTimer);
      window.addEventListener("pointermove",move,{capture:true,passive:true});
      move(event);
      if (following) return;
      window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(()=>{
        following = true;
        wave();
      },hoverDelayMs);
    }

    function wave() {
      if (document.hidden || motion.matches) return;
      if (phase === "idle" && !gesture) gesture = "waving";
      sync();
    }
    greet.current = wave;

    function receive(state:MintBotCompanionState) {
      phase = state.phase;
      if (generation !== state.generation) {
        if (generation !== undefined) gesture = undefined;
        generation = state.generation;
        noticeSequence = state.notice?.sequence ?? 0;
      } else if (state.notice && state.notice.sequence > noticeSequence) {
        noticeSequence = state.notice.sequence;
        if (phase !== "waiting" && !document.hidden && !motion.matches) {
          gesture = state.notice.outcome === "completed" ? "jumping" : "failed";
          stopFrames();
        }
      }
      if (phase === "waiting") gesture = undefined;
      sync();
    }
    const unsubscribe = api?.onCompanionChanged?.(state=>{
      receivedUpdate = true;
      receive(state);
    });
    void api?.companionState?.().then(state=>{
      if (alive && !receivedUpdate) receive(state);
    }).catch(()=>{});

    function updateVisibility() {
      if (document.hidden || motion.matches) {
        gesture = undefined;
        stopTracking();
      }
      sync();
    }
    document.addEventListener("visibilitychange",updateVisibility);
    motion.addEventListener("change",updateVisibility);
    window.addEventListener("blur",endFollowing);
    element.addEventListener("pointerenter",enter);
    element.addEventListener("pointerleave",leave);
    void loadMiboAtlas(atlas).then(()=>{
      if (!alive) return;
      ready = true;
      sync();
    }).catch(()=>{});

    return ()=>{
      alive = false;
      greet.current = () => {};
      unsubscribe?.();
      stopFrames();
      stopTracking();
      document.removeEventListener("visibilitychange",updateVisibility);
      motion.removeEventListener("change",updateVisibility);
      window.removeEventListener("blur",endFollowing);
      element.removeEventListener("pointerenter",enter);
      element.removeEventListener("pointerleave",leave);
    };
  },[api]);

  useEffect(()=>{
    if (lastActivation.current === activation) return;
    lastActivation.current = activation;
    greet.current();
  },[activation]);

  const scale = size / layout.cellHeight;
  const crownY = frame.state === "idle" ? 79 : 17;
  return <span ref={pet} className="mibo-companion" aria-hidden="true">
    <span ref={sprite} className="mibo-sprite" style={{
      width:layout.cellWidth * scale,height:size,backgroundImage:'url("' + atlas + '")',backgroundRepeat:"no-repeat",
      backgroundSize:layout.width * scale + "px " + layout.height * scale + "px",
      backgroundPosition:-frame.x * scale + "px " + -frame.y * scale + "px",
    }}>
      {badge && <span className="mibo-head-anchor" style={{left:eyeX * scale,top:crownY * scale}}>{badge}</span>}
    </span>
  </span>;
}
