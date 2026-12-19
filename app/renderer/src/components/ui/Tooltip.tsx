import { createPortal } from "react-dom";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * 低延迟悬浮提示（替代原生 title——OS 延迟约 1s 不可调，本组件 hover 即显）。
 * drop-in：<Tooltip tip="说明"><按钮/></Tooltip>（原 title 移除，避免双浮层）。
 * 默认 200ms 显示 / 200ms 消失；浮层淡入淡出（opacity 过渡 180ms，非硬出现）。
 * 样式全内联（背景/字号/行高不依赖类名与继承，避免被容器类覆盖或变量失效）；
 * 宽度 max-content 脱离包含块钳制 + 水平居中。
 * 注意：wrapper 为 inline-flex——外包时原元素的 flex 布局类（shrink-0 等）需移到 className。
 */
interface TooltipProps {
  tip: ReactNode;
  children: ReactNode;
  /** 浮层方向（相对被包元素） */
  side?: "top" | "bottom";
  /** 显示延迟 ms（默认 200——原生 title 的 ~1s 感知对比） */
  delay?: number;
  /** 消失延迟 ms（默认 200） */
  hideDelay?: number;
  /** wrapper 附加类（外包后原元素的 flex 布局类如 shrink-0 需移到这里） */
  className?: string;
}

const tooltipStyle: CSSProperties = {
  zIndex: "var(--z-index-dropdown)",
  width: "max-content",
  maxWidth: "min(300px, calc(100vw - 16px))",
  padding: "4px 8px",
  borderRadius: "var(--radius-lg)",
  fontSize: 11,
  lineHeight: 1.5,
  whiteSpace: "pre-line",
  overflowWrap: "break-word",
  boxShadow: "0 4px 12px rgba(0,0,0,0.18)",
  background: "var(--color-tooltip-bg)",
  color: "var(--color-tooltip-text)",
  pointerEvents: "none",
  transition: "opacity 180ms ease",
};

function useTooltipVisibility(delay = 200, hideDelay = 200) {
  // 双状态实现淡入淡出：rendered 控制挂载（卸载前的淡出窗口），shown 驱动 opacity
  const [rendered, setRendered] = useState(false);
  const [shown, setShown] = useState(false);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showFrame = useRef<number | null>(null);

  const clearPending = useCallback(() => {
    for (const timer of [showTimer, hideTimer, unmountTimer]) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    }
    if (showFrame.current !== null) cancelAnimationFrame(showFrame.current);
    showFrame.current = null;
  }, []);
  const dismiss = useCallback(() => {
    clearPending();
    setShown(false);
    setRendered(false);
  }, [clearPending]);

  useEffect(() => {
    function visibilityChanged() {
      if (document.hidden) dismiss();
    }
    window.addEventListener("blur", dismiss);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("visibilitychange", visibilityChanged);
      clearPending();
    };
  }, [clearPending, dismiss]);

  const enter = useCallback(() => {
    clearPending();
    showTimer.current = setTimeout(() => {
      showTimer.current = null;
      setRendered(true);
      showFrame.current = requestAnimationFrame(() => {
        showFrame.current = null;
        setShown(true);
      });
    }, delay);
  }, [clearPending, delay]);
  const leave = useCallback(() => {
    clearPending();
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null;
      setShown(false);
      unmountTimer.current = setTimeout(() => {
        unmountTimer.current = null;
        setRendered(false);
      }, 220);
    }, hideDelay);
  }, [clearPending, hideDelay]);

  return { rendered, shown, enter, leave, dismiss };
}

function TooltipSurface({ shown, children, style }: { shown: boolean; children: ReactNode; style: CSSProperties }) {
  return <span role="tooltip" style={{ ...tooltipStyle, ...style, opacity: shown ? 1 : 0 }}>{children}</span>;
}

export const Tooltip = memo(function Tooltip({ tip, children, side = "top", delay = 200, hideDelay = 200, className }: TooltipProps): JSX.Element {
  const { shown, rendered, enter, leave, dismiss } = useTooltipVisibility(delay, hideDelay);
  return (
    <span
      className={`relative inline-flex ${className ?? ""}`}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={event => { if (event.target.matches(":focus-visible")) enter(); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) leave(); }}
      onPointerDownCapture={dismiss}
      onKeyDown={event => { if (event.key === "Escape") dismiss(); }}
    >
      {children}
      {rendered && tip != null && (
        <TooltipSurface shown={shown} style={{
          position: "absolute",
          ...(side === "top" ? { bottom: "100%", marginBottom: 6 } : { top: "100%", marginTop: 6 }),
          left: "50%",
          transform: "translateX(-50%)",
        }}>{tip}</TooltipSurface>
      )}
    </span>
  );
});

/** Same tooltip surface and interaction as Tooltip, anchored without a layout-changing wrapper. */
export function DeclarativeTooltips(): JSX.Element | null {
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [offset, setOffset] = useState<{ left: number; top: number } | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const { shown, rendered, enter, leave, dismiss } = useTooltipVisibility();

  useEffect(() => {
    const find = (target: EventTarget | null) => target instanceof HTMLElement || target instanceof SVGElement
      ? target.closest<HTMLElement>("[data-em-tooltip]") : null;
    const start = (e: PointerEvent | FocusEvent) => {
      if (e instanceof PointerEvent ? e.pointerType === "touch" : !(e.target instanceof Element && e.target.matches(":focus-visible"))) return;
      const target = find(e.target);
      if (!target?.dataset.emTooltip || target === find(e.relatedTarget)) return;
      dismiss();
      setAnchor(target);
      setOffset(null);
      enter();
    };
    const end = (e: PointerEvent | FocusEvent) => {
      const target = find(e.target);
      if (target && target !== find(e.relatedTarget)) leave();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };
    document.addEventListener("pointerover", start, true);
    document.addEventListener("pointerout", end, true);
    document.addEventListener("focusin", start);
    document.addEventListener("focusout", end);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerover", start, true);
      document.removeEventListener("pointerout", end, true);
      document.removeEventListener("focusin", start);
      document.removeEventListener("focusout", end);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [dismiss, enter, leave]);

  useLayoutEffect(() => {
    if (!rendered || !anchor?.isConnected || !element.current) return;
    const target = anchor.getBoundingClientRect();
    const tip = element.current.getBoundingClientRect();
    const middle = target.left + (target.width - tip.width) / 2;
    setOffset({
      left: Math.max(8, Math.min(window.innerWidth - tip.width - 8, middle)),
      top: target.top - tip.height > 12 ? target.top - tip.height - 6 : target.bottom + 6,
    });
    const observer = new MutationObserver(() => {
      if (!anchor.isConnected || !anchor.dataset.emTooltip) dismiss();
    });
    observer.observe(anchor, { attributes: true, attributeFilter: ["data-em-tooltip"] });
    if (anchor.parentNode) observer.observe(anchor.parentNode, { childList: true });
    return () => observer.disconnect();
  }, [rendered, anchor, dismiss]);

  if (!rendered || !anchor?.isConnected || !anchor.dataset.emTooltip) return null;
  return createPortal(<div ref={element} style={{
    position: "fixed", zIndex: "var(--z-index-dropdown)", width: "max-content", pointerEvents: "none",
    left: offset?.left ?? 0, top: offset?.top ?? 0, visibility: offset ? undefined : "hidden",
  }}><TooltipSurface shown={shown} style={{ display: "block" }}>{anchor.dataset.emTooltip}</TooltipSurface></div>, document.body);
}
