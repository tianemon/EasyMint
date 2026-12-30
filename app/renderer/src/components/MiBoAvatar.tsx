import type {ChatPortrait} from "../lib/use-mibo-chat-avatar";
import { useEffect, useRef } from "react";
import type { MintBotStyle } from "@shared/mintbot";
import { petAvatar,type PetAvatar,type PetPerformance } from "@shared/mibo-pet";
import maidPoster from "../assets/mibo/chat/maid.png?url";
import energyPoster from "../assets/mibo/chat/energy.png?url";
import overtimePoster from "../assets/mibo/chat/overtime.png?url";
import builderPoster from "../assets/mibo/chat/builder.png?url";
import teacherPoster from "../assets/mibo/chat/teacher.png?url";
import catgirlPoster from "../assets/mibo/chat/cat.png?url";

/** A visible preview owns one GL renderer. Offscreen tabs keep their React state, not a GPU context. */
export function MiBoPreview({style, className, followState = false, plan}: {
  plan?:PetPerformance; style?: MintBotStyle; className: string; followState?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const player = useRef<((plan:PetPerformance)=>void)|undefined>(undefined);
  const latest = useRef(plan);
  useEffect(()=>{
    latest.current=plan;
    if(plan)player.current?.(plan);
  },[plan]);
  const avatar = petAvatar(style);
  useEffect(() => {
    const element = ref.current!;
    let cancel: (() => void) | undefined;
    let closed = false;
    let inView = typeof IntersectionObserver === "undefined";
    function refresh() {
      if (closed || document.hidden || !inView) {
        cancel?.();
        cancel = undefined;
        return;
      }
      if (cancel) return;
      let live = true;
      let dispose: (() => void) | undefined;
      let unsubscribe: (() => void) | undefined;
      cancel = () => {
        live = false;
        player.current=undefined;
        unsubscribe?.();
        dispose?.();
        element.replaceChildren();
      };
      void import("../pet/preview").then(({mountPetPreview}) => {
        if (!live) return;
        const preview = mountPetPreview(element, avatar);
        dispose = preview;
        player.current=preview.play;
        if(latest.current)preview.play(latest.current);
        if (!followState) return;
        const api = window.electronAPI?.mintBot;
        let pushed = false;
        unsubscribe = api?.onCompanionChanged?.(state => {
          pushed = true;
          if (live) preview.update(state);
        });
        // A push may arrive while the first snapshot is in flight.
        void api?.companionState?.().then(state => {
          if (live && !pushed) preview.update(state, true);
        }).catch(() => {});
      }).catch(() => {
        if (live) element.textContent = "M";
      });
    }
    const observer = inView ? undefined : new IntersectionObserver(entries => {
      inView = !!entries.at(-1)?.isIntersecting;
      refresh();
    });
    observer?.observe(element);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      closed = true;
      observer?.disconnect();
      document.removeEventListener("visibilitychange", refresh);
      cancel?.();
    };
  }, [avatar, followState]);
  return <span ref={ref} aria-hidden="true" className={`mintbot-preview ${className}`}
    data-avatar={avatar} data-framing="body" />;
}

// Keep the same 540 × 392 frame and horizontal centers as mobile MiBoChatAvatar.
const frameWidth = 540, frameHeight = 392;
const flatPortraits = {
  maid: [maidPoster, 625, 341], energy: [energyPoster, 608, 284],
  overtime: [overtimePoster, 549, 253], builder: [builderPoster, 537, 269],
  teacher: [teacherPoster, 580, 260], catgirl: [catgirlPoster, 607, 308],
} as const satisfies Record<PetAvatar, readonly [string, number, number]>;

export function MiBoAvatar({ size, style }: {size:number; style?: MintBotStyle}) {
  return <MiBoChatPortrait portrait={{kind:"preset",id:petAvatar(style)}} size={size}/>;
}

export function MiBoChatPortrait({portrait,size}:{portrait:ChatPortrait;size:number}) {
  if(portrait.kind==="upload")return <img className="mintbot-avatar mintbot-uploaded-portrait" src={portrait.image} width={size} height={size} style={{width:size,height:size}} alt=""/>;
  if(portrait.kind==="svg" || (portrait.kind==="appearance" && portrait.vector))return <span aria-hidden="true" className="mintbot-avatar mintbot-line-portrait" data-avatar={portrait.id}
    style={{width:size,height:size,backgroundImage:`url("./mibo-line-avatars/${portrait.id}-open.svg")`}}/>;
  const [poster,width,center] = flatPortraits[portrait.id];
  const scale = size / frameWidth;
  const inset = (size - frameHeight * scale) / 2;
  return <span aria-hidden="true" className="mintbot-avatar mintbot-color-portrait" data-avatar={portrait.id}
    style={{width:size,height:size,backgroundImage:`url("${poster}")`,
      backgroundSize:`${width * scale}px auto`,
      backgroundPosition:`${size / 2 - center * scale}px ${inset}px`,
      clipPath:`inset(${inset}px 0)`}}/>;
}
