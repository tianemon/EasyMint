/** Chromium delivers both a trackpad pinch and Ctrl+wheel as a modified wheel event. */
export function bindPreviewZoom(target: Document | HTMLElement, scroller: Element, content: HTMLElement) {
  let scale = 1;
  const onWheel = (event: Event) => {
    const wheel = event as WheelEvent;
    if (!wheel.ctrlKey || !wheel.deltaY) return;
    wheel.preventDefault();
    const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? scroller.clientHeight : 1;
    const next = Math.min(2, Math.max(0.5, scale * Math.exp(-wheel.deltaY * unit * 0.002)));
    if (next === scale) return;

    const before = content.getBoundingClientRect();
    const ratio = next / scale;
    scale = next;
    content.style.setProperty("--em-preview-zoom", String(scale));
    const after = content.getBoundingClientRect();
    // Keep the point under the gesture in place as the scroll area grows.
    scroller.scrollBy({
      left: after.left + (wheel.clientX - before.left) * ratio - wheel.clientX,
      top: after.top + (wheel.clientY - before.top) * ratio - wheel.clientY,
      behavior: "instant",
    });
  };
  target.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    target.removeEventListener("wheel", onWheel);
    content.style.removeProperty("--em-preview-zoom");
  };
}
