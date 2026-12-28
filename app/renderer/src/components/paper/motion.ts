import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { usePaper } from "./common";

type Anchor = string | HTMLElement;
type Flight = { committed: boolean; release: () => void };

function visible(root: HTMLElement, anchor: Anchor) {
  const node = typeof anchor === "string" ? root.querySelector<HTMLElement>(anchor) : anchor;
  if (!node || !root.contains(node)) return;
  const box = node.getBoundingClientRect();
  const clip = (node.closest(".pp-scroll, .lg-scroll") ?? root).getBoundingClientRect();
  if (box.width && box.height && box.bottom > clip.top && box.top < clip.bottom) return node;
}

/** Only pair the clicked card and its own detail. The rest of EasyMint stays live. */
export function usePageMotion() {
  const { frame, backStack } = usePaper();
  const active = useRef<Flight | null>(null);
  useLayoutEffect(() => () => active.current?.release(), []);

  return (from: Anchor, change: () => void, to: Anchor, reverse = false) => {
    const root = frame.current;
    const previous = active.current;
    if (previous && !previous.committed) return; // double click before the first capture
    previous?.release();
    const html = document.documentElement;
    const source = root && visible(root, from);
    if (
      !root ||
      !source ||
      !document.startViewTransition ||
      document.hidden ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      html.classList.contains("theme-vt-freeze") ||
      document.querySelector("dialog[open]")
    ) {
      change();
      return;
    }
    let target: HTMLElement | undefined;
    const reset = () => {
      source.style.removeProperty("view-transition-name");
      target?.style.removeProperty("view-transition-name");
      html.removeAttribute("data-pp-motion");
      html.style.removeProperty("--pp-motion-fill");
    };
    html.style.setProperty("--pp-motion-fill", getComputedStyle(root).getPropertyValue("--pp-paper"));
    html.dataset.ppMotion = reverse ? "return" : "open";
    source.style.viewTransitionName = "paper-card";
    try {
      const transition = document.startViewTransition(() => {
        if (active.current !== flight) return;
        backStack.delete(cancelOpening);
        source.style.removeProperty("view-transition-name");
        flight.committed = true;
        flushSync(change);
        target = visible(root, to);
        if (target) target.style.viewTransitionName = "paper-card";
        else transition.skipTransition();
      });
      const finish = () => {
        if (active.current !== flight) return;
        backStack.delete(cancelOpening);
        active.current = null;
        reset();
      };
      const flight: Flight = {
        committed: false,
        release() {
          transition.skipTransition();
          finish();
        },
      };
      // Before the browser captures the old card there is no detail route to
      // pop. Back during this frame should cancel opening, not exit MiBo.
      const cancelOpening = () => {
        flight.release();
        return true;
      };
      if (!reverse) backStack.add(cancelOpening);
      active.current = flight;
      void transition.ready.catch(() => {});
      void transition.finished.then(finish, finish);
    } catch {
      reset();
      change();
    }
  };
}
