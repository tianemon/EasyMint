import { CodeXml, X } from "lucide-react";
import { copyImage } from "../lib/image-clipboard";
import { toast } from "./ui/Toast";
import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export interface ImageViewerState { src: string; name?: string; path?: string; diagram?: boolean; fitToWindow?: boolean; }

// 缩放界限:下限可缩小看全貌,上限够看清长图细节;双击在「适应窗口 ↔ 原始像素」间切换
const MIN_SCALE = 0.2;
const MAX_SCALE = 12;
// 平滑过渡(双击/复位);滚轮与拖拽要求即时跟手,不带 transform 过渡
const SMOOTH_TRANSITION = "transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease";
const INSTANT_TRANSITION = "opacity 150ms ease";

// 自实现图片浏览器(不走系统预览渠道):磨砂遮罩 + 滚轮朝光标缩放 + 拖拽平移 +
// 双击适应/1:1 切换;Esc / 点击空白 / ✕ 关闭。遮罩与悬浮件全部走设计 token,随 data-theme 亮暗换肤。
// onOpenSource:仅对「文本型图片」开放（目前只有 svg）——位置量图没有可读文本形态，谈不上看源码。
function isTextBasedImage(p: string): boolean {
  return p.toLowerCase().endsWith(".svg");
}

interface ImageViewerProps {
  view: ImageViewerState | null;
  onClose: () => void;
  onOpenSource?: (path: string) => void;
  /** Additional actions from the owner of the opened image (for example saving a MiBo attachment). */
  actions?: ReactNode;
  placeholder?: ReactNode;
  onImageError?: () => void;
}

function ImageViewer_({ view, onClose, onOpenSource, actions, placeholder, onImageError }: ImageViewerProps): JSX.Element | null {
  useUiLocale();
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [smooth, setSmooth] = useState(false);
  const [dragging, setDragging] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // Ref 为准(State 仅供渲染):滚轮高频事件下避免闭包取到过期值
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  // 遮罩完整点击:仅 mousedown 也在遮罩上才算点外部关闭(拖选/拖图移出遮罩松开不误关)
  const overlayDownRef = useRef(false);
  // 「看源码」只在文本型图片（svg）上出现；位图不提供这个入口
  const sourcePath = onOpenSource && view?.path && isTextBasedImage(view.path) ? view.path : null;

  const commit = useCallback((s: number, o: { x: number; y: number }, isSmooth = false) => {
    scaleRef.current = s;
    offsetRef.current = o;
    setSmooth(isSmooth);
    setScale(s);
    setOffset(o);
  }, []);

  // 平移夹取:未放大时归中,放大后限制在图片自身范围内
  const clampOffset = useCallback((o: { x: number; y: number }, s: number) => {
    const el = imgRef.current;
    if (!el || s <= 1) return { x: 0, y: 0 };
    const mx = (el.offsetWidth * (s - 1)) / 2;
    const my = (el.offsetHeight * (s - 1)) / 2;
    return { x: Math.max(-mx, Math.min(mx, o.x)), y: Math.max(-my, Math.min(my, o.y)) };
  }, []);

  // 打开/换图:复位变换与加载态;缓存图可能在 onLoad 挂上之前已完成,用 complete 兜底
  useEffect(() => {
    commit(1, { x: 0, y: 0 });
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setNatural({ w: el.naturalWidth, h: el.naturalHeight });
      setLoaded(true);
    } else {
      setNatural(null);
      setLoaded(false);
    }
  }, [view?.src, commit]);

  // Esc 关闭:capture 捕获,查看器为顶层模态时优先于下层弹窗的 Escape 处理
  useEffect(() => {
    if (!view) return;
    const restore = view.diagram && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (view.diagram) rootRef.current?.focus({preventScroll:true});
    const onKey = (e: KeyboardEvent) => {
      if (view.diagram && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && imgRef.current) {
        e.preventDefault(); void copyImage(imgRef.current).catch(err=>toast(String(err)));
      }
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {window.removeEventListener("keydown", onKey, true); if (restore?.isConnected) restore.focus({preventScroll:true});};
  }, [view, onClose]);

  // 滚轮缩放(朝光标):React 的 wheel 为 passive,须原生监听才能 preventDefault
  useEffect(() => {
    const root = rootRef.current;
    if (!root || view?.fitToWindow) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // 图片 flex 居中 → 基准中心=视口中心;缩放后保持光标下的内容点不动:o' = c − k·(c − o)
      const cx = e.clientX - window.innerWidth / 2;
      const cy = e.clientY - window.innerHeight / 2;
      const prev = scaleRef.current;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev * Math.exp(-e.deltaY * 0.0015)));
      const k = next / prev;
      const o = offsetRef.current;
      commit(next, clampOffset({ x: cx - k * (cx - o.x), y: cy - k * (cy - o.y) }, next));
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [view, commit, clampOffset]);

  // 双击:适应窗口 ↔ 原始像素(小图显示已达原始大小时不放大)
  const handleDoubleClick = useCallback(() => {
    if (scaleRef.current !== 1) { commit(1, { x: 0, y: 0 }, true); return; }
    const el = imgRef.current;
    if (!el || !natural || natural.w === 0) return;
    const target = natural.w / el.offsetWidth;
    if (target > 1.01) commit(Math.min(MAX_SCALE, target), { x: 0, y: 0 }, true);
  }, [natural, commit]);

  // 拖拽平移(仅放大后):pointer capture 保证移出图片仍跟手
  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (scaleRef.current <= 1) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 捕获失败不阻断拖拽,光标在图内仍跟手 */ }
    dragRef.current = { px: e.clientX, py: e.clientY, ox: offsetRef.current.x, oy: offsetRef.current.y };
    setDragging(true);
  }, []);
  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    commit(scaleRef.current, clampOffset({ x: d.ox + e.clientX - d.px, y: d.oy + e.clientY - d.py }, scaleRef.current));
  }, [commit, clampOffset]);
  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    setDragging(false);
  }, []);

  if (!view) return null;
  const imageSize = view.fitToWindow ? "max-w-[100vw] max-h-[100vh]" : "max-w-[75vw] max-h-[75vh]";
  const cursor = dragging ? "cursor-grabbing" : scale > 1 ? "cursor-grab" : "cursor-zoom-in";

  return (
    <div
      ref={rootRef}
      data-diagram-view={view.diagram || undefined}
      tabIndex={view.diagram ? -1 : undefined}
      role="dialog" aria-modal="true" aria-label={view.name || uiText("ui.ImageViewer.imagePreview")}
      onContextMenu={view.diagram ? e => e.preventDefault() : undefined}
      // no-drag:遮罩盖住顶部 TabBar 拖拽区(40px),否则关闭按钮上半段与遮罩顶部点击会被拖窗口拦截(参考 QuestionHistory 抽屉同款处理)
      className="no-drag fixed inset-0 z-top flex items-center justify-center bg-surface/70 backdrop-blur-[2px] modal-overlay"
      onMouseDown={(e) => { overlayDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && overlayDownRef.current) onClose(); }}
    >
      {view.src ? <img
        ref={imgRef}
        src={view.src}
        alt={view.name ?? uiText("ui.ImageViewer.imagePreview")}
        draggable={false}
        className={`${imageSize} object-contain rounded-[var(--radius-lg)] shadow-2xl select-none ${view.fitToWindow ? "" : cursor}`}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          transformOrigin: "center center",
          opacity: loaded ? 1 : 0,
          transition: smooth && !dragging ? SMOOTH_TRANSITION : INSTANT_TRANSITION,
        }}
        onLoad={(e) => {
          setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
          setLoaded(true);
        }}
        onError={onImageError}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={view.fitToWindow ? undefined : handleDoubleClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      /> : placeholder}
      {view.diagram && <button type="button" className="em-viewer-copy" onClick={e=>{
        e.stopPropagation();
        if(imgRef.current)void copyImage(imgRef.current).then(()=>toast(uiText("common.copied"))).catch(err=>toast(String(err)));
      }}>{uiText("assets.copyPicture")}</button>}
      {sourcePath && (
        <button
          type="button"
          className="absolute top-4 right-16 h-9 px-3 rounded-full bg-surface-elevated/90 text-xs text-text-secondary hover:text-text-primary hover:bg-surface-hover shadow-lg transition-colors flex items-center gap-1.5"
          onClick={(e) => { e.stopPropagation(); onOpenSource?.(sourcePath); }}
        >
          <CodeXml size={13} aria-hidden="true" />
          {uiText("ui.ImageViewer.viewSource")}</button>
      )}
      {actions && (
        <div className="absolute top-4 right-16 flex items-start gap-2 max-w-[calc(100vw-80px)]" onClick={e => e.stopPropagation()}>
          {actions}
        </div>
      )}
      <button
        data-preview-close
        type="button"
        aria-label={uiText("common.close")}
        className="absolute top-4 right-4 w-9 h-9 rounded-full bg-surface-elevated/90 text-text-secondary hover:text-text-primary hover:bg-surface-hover shadow-lg transition-colors flex items-center justify-center"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
      >
        <X size={15} aria-hidden="true" />
      </button>
      {/* 底部信息条:文件名 · 原始尺寸 · 缩放提示/比例(纯展示,pointer-events 穿透点击即关闭) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[80vw] flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-surface-elevated/90 shadow-lg text-xs text-text-secondary pointer-events-none">
        {view.name && <span className="truncate">{view.name}</span>}
        {natural && natural.w > 0 && (
          <span className="min-w-0 truncate tabular-nums">
            {view.name ? "· " : ""}{natural.w}×{natural.h}
            {!view.fitToWindow && (scale === 1 ? uiText("ui.ImageViewer.scrollToZoomDoubleClickFor1") : ` · ${Math.round(scale * 100)}%`)}
          </span>
        )}
      </div>
    </div>
  );
}

export const ImageViewer = memo(ImageViewer_);
