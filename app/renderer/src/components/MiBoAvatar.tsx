import { useEffect, useRef } from "react";
import type { MintBotStyle } from "@shared/mintbot";
import { petAvatar,type PetPerformance } from "@shared/mibo-pet";

/** A visible preview owns one GL renderer. Offscreen tabs keep their React state, not a GPU context. */
export function MiBoPreview({style, className, size, followState = false, plan}: {
  plan?:PetPerformance; style?: MintBotStyle; className: string; size?: number; followState?: boolean;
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
    data-avatar={avatar} data-framing={size ? "head" : "body"} style={size ? {width:size,height:size} : undefined} />;
}

/** Repeated message rows and picker choices share small portraits rendered from the same GLBs. */
export function MiBoAvatar({ size, style, active = false }: {size:number; style?: MintBotStyle; active?: boolean}) {
  if (active) return <MiBoPreview style={style} size={size} className="mintbot-avatar" followState />;
  const avatar = petAvatar(style);
  return <span aria-hidden="true" className="mintbot-avatar" data-avatar={avatar}
    style={{width:size,height:size,backgroundImage:`url("./mibo-pet/${avatar}.png")`}} />;
}
