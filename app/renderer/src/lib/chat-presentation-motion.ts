// Fade the transcript at the rounded corner tangent, even when a quote,
// attachment or queue moves the card inside the floating composer.
export function updateComposerFade(list: HTMLElement, card: HTMLElement, cardTop?: number) {
  const box = card.getBoundingClientRect();
  const viewport = list.getBoundingClientRect();
  if (!box.height || !box.width || !viewport.height) return;
  const radius = Math.min(box.height / 2, box.width / 2,
    Number.parseFloat(getComputedStyle(card).borderTopLeftRadius) || 22);
  const top = (cardTop ?? box.top) - viewport.top;
  list.style.setProperty("--chat-fade-start", Math.max(0, top - radius * 2 / 3) + "px");
  list.style.setProperty("--chat-fade-edge", Math.max(0, top) + "px");
  list.style.setProperty("--chat-fade-end", Math.max(0, Math.min(viewport.height, top + radius)) + "px");
}

// One browser frame stream serves text presentation and timeline following.
// The transport/store retain full messages; presentation state is disposable.
export type MotionTask = (elapsedMs: number) => boolean;
export class MotionFrameLoop {
  private tasks = new Map<MotionTask, number | undefined>();
  private frame: number | undefined;
  constructor(
    private readonly request = (fn: FrameRequestCallback) => requestAnimationFrame(fn),
    private readonly cancel = (id: number) => cancelAnimationFrame(id),
  ) {}
  add(task: MotionTask): () => void {
    this.tasks.set(task, undefined);
    this.queue();
    return () => {
      this.tasks.delete(task);
      if (!this.tasks.size && this.frame !== undefined) {
        this.cancel(this.frame);
        this.frame = undefined;
      }
    };
  }
  private queue() {
    if (this.frame !== undefined || !this.tasks.size) return;
    this.frame = this.request(now => {
      this.frame = undefined;
      for (const [task, last] of [...this.tasks]) {
        if (!this.tasks.has(task)) continue;
        if (task(last === undefined ? 16 : Math.max(0, Math.min(100, now - last)))) {
          if (this.tasks.has(task)) this.tasks.set(task, now);
        } else this.tasks.delete(task);
      }
      this.queue();
    });
  }
}

export const motionFrames = new MotionFrameLoop();
export const prefersReducedMotion = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, {granularity: "grapheme"}) : undefined;
// Follow the incoming rate without a characters-per-second limit. Only inspect
// the grapheme at the cut, even when a single frame brings a large chunk.
export function advancePresentedText(visible: string, target: string, dt = 16): string {
  if (!target.startsWith(visible)) return target;
  if (visible === target) return visible;
  const pending = target.slice(visible.length);
  const count = Math.ceil(pending.length * (1 - Math.exp(-dt / 48)));
  if (!count) return visible;
  if (count >= pending.length) return target;
  const last = segmenter?.segment(pending).containing(count - 1);
  const end = last ? last.index + last.segment.length
    : count + (pending.codePointAt(count - 1)! > 0xffff ? 1 : 0);
  return target.slice(0, visible.length + end);
}

export const SEND_DURATION = 150;
const entranceEasing = "cubic-bezier(.2,.7,.2,1)";
// Same progress curve as the compositor-powered bubble flight; actual scroll
// remains owned by the timeline. No separately restarted browser smooth scroll.
function entranceProgress(time: number) {
  const bezier = (t:number,a:number,b:number) => 3*(1-t)*(1-t)*t*a + 3*(1-t)*t*t*b + t*t*t;
  let lo=0, hi=1;
  for(let i=0;i<16;i++) { const mid=(lo+hi)/2; if(bezier(mid,.2,.2)<time) lo=mid; else hi=mid; }
  return time>=1 ? 1 : bezier((lo+hi)/2,.7,1);
}

export class BottomFollower {
  private unsubscribe?: () => void;
  private element?: HTMLElement;
  private allowed = () => true;
  private updated?: (settled: boolean) => void;
  /** Reserve ownership before the new row commits. Wait for its measured
   * geometry, then move the actual list with the same short curve as its bubble. */
  prepareSend(element: HTMLElement, allowed: () => boolean): boolean {
    this.stop();
    if (!allowed() || !element.clientHeight || this.reduced()) return false;
    this.element = element;
    this.allowed = allowed;
    const start = element.scrollTop;
    let frames = 0, elapsed = 0;
    this.unsubscribe = this.frames.add(dt => {
      if (!this.allowed() || !element.clientHeight) { this.stop(); return false; }
      if (++frames <= 2) return true;
      const end = Math.max(0, element.scrollHeight-element.clientHeight);
      elapsed += dt;
      const settled = elapsed >= SEND_DURATION || this.reduced();
      element.scrollTop = settled ? end : Math.min(end, start+(end-start)*entranceProgress(elapsed/SEND_DURATION));
      if (settled) this.stop();
      this.updated?.(settled);
      return !settled;
    });
    return true;
  }
  get running() { return !!this.unsubscribe; }
  constructor(private readonly frames = motionFrames, private readonly reduced = prefersReducedMotion) {}

  follow(element: HTMLElement, allowed: () => boolean, updated?: (settled: boolean) => void) {
    if (this.element !== element) this.stop();
    this.element = element;
    this.allowed = allowed;
    this.updated = updated;
    if (!allowed() || !element.clientHeight) { this.stop(); return; }
    if (this.unsubscribe) return; // The running loop reads the latest size every frame.
    const end = Math.max(0, element.scrollHeight - element.clientHeight);
    if (this.reduced() || end - element.scrollTop <= .5) {
      this.stop();
      element.scrollTop = end;
      updated?.(true);
      return;
    }
    // Keep subpixel position and velocity across line wraps and paragraph breaks.
    // A critically damped response starts gently and cannot overshoot the bottom.
    let position = element.scrollTop;
    let velocity = 0;
    this.unsubscribe = this.frames.add(dt => {
      const el = this.element;
      if (!el || !this.allowed() || !el.clientHeight) { this.stop(); return false; }
      const end = Math.max(0, el.scrollHeight - el.clientHeight);
      const gap = end - position;
      if (this.reduced() || gap <= .5) {
        this.stop();
        el.scrollTop = end;
        this.updated?.(true);
        return false;
      }
      const time = Math.min(dt, 34) / 58;
      const decay = Math.exp(-time);
      const remaining = (gap + (gap - velocity) * time) * decay;
      velocity = (velocity + (gap - velocity) * time) * decay;
      const settled = remaining <= .5;
      position = settled ? end : end - remaining;
      el.scrollTop = position;
      if (settled) this.stop();
      this.updated?.(settled);
      return !settled;
    });
  }
  stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.element = undefined;
  }
}

type EntranceOrigin = {left: number;top: number;bottom: number};
type EntranceShape = {left: number;top: number;width: number;height: number};

/** Only a marked owner send/live arrival is eligible. Never replay on
 * virtual row remount, history load, acknowledgement or edit/retry. */
export class SentEntrance {
  private pending = new Map<string, {origin?: EntranceOrigin; shape?: EntranceShape; expires: number; mode: "input" | "bottom"; allowed: () => boolean}>();
  private inFlight = new Set<() => void>();
  constructor(
    private readonly now = () => Date.now(),
    private readonly reduced = prefersReducedMotion,
    private readonly frames = motionFrames,
  ) {}
  remember(id: string, origin?: HTMLElement | null, mode: "input" | "bottom" = "input", card?: HTMLElement | null, allowed = () => true) {
    const now = this.now();
    for (const [key, value] of this.pending) if (value.expires < now) this.pending.delete(key);
    if (this.reduced()) return;
    const rect = origin?.getBoundingClientRect();
    const style = origin && mode === "input" && typeof getComputedStyle === "function" ? getComputedStyle(origin) : undefined;
    const start = rect ? {
      left: rect.left + (Number.parseFloat(style?.paddingLeft || "") || 0),
      top: rect.top + (Number.parseFloat(style?.paddingTop || "") || 0),
      bottom: mode === "bottom" && card ? card.getBoundingClientRect().top : rect.bottom,
    } : undefined;
    let shape: EntranceShape | undefined;
    if (mode === "input" && card && typeof getComputedStyle === "function") {
      const box = card.getBoundingClientRect(), css = getComputedStyle(card);
      const radius = (value: string) => {
        const first = value.split(" ")[0] || "0";
        const n = Number.parseFloat(first) || 0;
        return Math.min(box.width / 2, Math.max(0, first.endsWith("%") ? box.width * n / 100 : n));
      };
      const left = radius(css.borderTopLeftRadius), right = radius(css.borderTopRightRadius);
      if (box.width > left + right && box.height > 0) {
        shape = {left: box.left + left, top: box.top, width: box.width - left - right, height: box.height};
      }
    }
    this.pending.set(id, {origin:start, shape, expires: now + 1000, mode, allowed});
  }
  animate(node: HTMLElement | null, id: string) {
    if (!node) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (this.reduced() || entry.expires < this.now() || !entry.allowed() || typeof node.animate !== "function") return;
    // Give the measured timeline two frames to position this newly mounted row.
    // Never clone Markdown, transform the virtual outer row or change layout.
    const originalOpacity = node.style.opacity;
    node.style.opacity = "0";
    let frame = 0;
    let unsubscribe: (() => void) | undefined;
    const restore = () => {
      unsubscribe?.(); this.inFlight.delete(restore);
      node.style.opacity = originalOpacity;
    };
    this.inFlight.add(restore);
    unsubscribe = this.frames.add(() => {
      if (!node.isConnected || this.reduced() || entry.expires < this.now() || !entry.allowed()) { restore(); return false; }
      if (++frame < 2) return true;
      restore();
      const box = node.getBoundingClientRect();
      const bubble = entry.mode === "input" ? node.querySelector<HTMLElement>(".msg-bubble-user") : undefined;
      const target = bubble?.getBoundingClientRect() ?? box;
      const css = bubble && typeof getComputedStyle === "function" ? getComputedStyle(bubble) : undefined;
      const px = Number.parseFloat(css?.paddingLeft || "") || 0;
      const py = Number.parseFloat(css?.paddingTop || "") || 0;
      // User text moves unscaled from its real input field. A newly received
      // MiBo bubble enters at the composer edge, without a duplicate flight
      // if the timeline is already carrying it upwards from below that edge.
      const x = entry.mode === "input" && entry.origin ? entry.origin.left - target.left - px : 0;
      const y = entry.mode === "input" ? (entry.origin?.top ?? target.top + 24) - target.top - py
        : Math.max(0, (entry.origin?.bottom ?? box.top) - box.top);
      const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : undefined;
      // Give complete incoming messages a softer landing than a local send.
      const incoming = entry.mode === "bottom";
      const easing = incoming ? "cubic-bezier(.24,.12,.24,1)" : entranceEasing;
      const duration = incoming ? 240 : SEND_DURATION;
      // Paint-only pseudo-element: the colored background starts as the
      // straight top segment between the composer corners, shrinks separately
      // from the unscaled text, and swaps back to the normal bubble at landing.
      const props = new Map<string,string>();
      const shape = entry.shape;
      if (bubble && shape && css && target.width > 0 && target.height > 0 &&
          css.backgroundColor && !["transparent","rgba(0, 0, 0, 0)"].includes(css.backgroundColor)) {
        const length = (n: number) => n + "px";
        props.set("--sent-ghost-left", length(target.left - box.left));
        props.set("--sent-ghost-top", length(target.top - box.top));
        props.set("--sent-ghost-width", length(target.width));
        props.set("--sent-ghost-height", length(target.height));
        props.set("--sent-ghost-dx", length(shape.left - target.left - x));
        props.set("--sent-ghost-dy", length(shape.top - target.top - y));
        props.set("--sent-ghost-sx", String(shape.width / target.width));
        props.set("--sent-ghost-sy", String(Math.min(target.height, shape.height) / target.height));
        props.set("--sent-ghost-fill", css.backgroundColor);
        props.set("--sent-ghost-radius", css.borderRadius);
        props.set("--sent-ghost-shadow", css.boxShadow);
        for (const [key,value] of props) node.style.setProperty(key,value);
        node.classList.add("em-sent-morph");
        bubble.classList.add("em-sent-morph-body");
      }
      const clearShape = () => {
        node.classList.remove("em-sent-morph");
        bubble?.classList.remove("em-sent-morph-body");
        for (const key of props.keys()) node.style.removeProperty(key);
      };
      const animation = node.animate([
        {transform: `translate(${x}px, ${y}px)`, opacity: incoming ? 0 : props.size ? .8 : .15},
        {transform: "translate(0, 0)", opacity: 1},
      ], {duration, easing});
      if (animation && typeof animation.cancel === "function" && animation.finished) {
        const cancel = () => { animation.cancel(); clearShape(); this.inFlight.delete(cancel); };
        this.inFlight.add(cancel);
        const finish = () => { clearShape(); this.inFlight.delete(cancel); };
        void animation.finished.then(finish, finish);
      } else clearShape();
      return false;
    });
  }
  clear() {
    this.pending.clear();
    for (const restore of [...this.inFlight]) restore();
  }
}
