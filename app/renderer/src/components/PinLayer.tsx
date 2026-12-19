import { MessageSquare, Minus, Pin as LucidePin, X } from "lucide-react";
import {plainMarkdownPreview} from "../lib/markdown-preview";
import { createContext, useContext, useEffect, useRef, useCallback, useMemo, useState, type MouseEvent } from "react";
import { usePinStore, type Pin } from "../stores/pin-store";
import { TextBlockView } from "./ChatBlocks";
import { ReplyAssetLinks } from "./chat-assets/asset-context";
import { PinChecklist, useChecklistDelivery, type ChecklistDeliveryResult, type ChecklistDispatch } from "./PinChecklist";
import { uiText } from "../lib/i18n";

const CARD_W = 320;
const EMPTY_PINS: Pin[] = [];

/** 便签调色板（Tailwind 内置色，全量类名映射防 purge）：索引 = colorIdx */
const TAB_COLORS = ["bg-sky-500", "bg-emerald-500", "bg-amber-500", "bg-purple-500", "bg-rose-500", "bg-teal-500", "bg-orange-500", "bg-indigo-500"] as const;
const CARD_COLORS = ["bg-sky-500", "bg-emerald-500", "bg-amber-500", "bg-purple-500", "bg-rose-500", "bg-teal-500", "bg-orange-500", "bg-indigo-500"] as const;

const TAB_W = 15;
const TAB_H = 40;
const EXT_W = 160;

type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const RESIZE_STYLES: Record<ResizeDir, string> = {
  n: "top-0 left-4 right-4 h-1.5 cursor-n-resize",
  s: "bottom-0 left-4 right-4 h-1.5 cursor-s-resize",
  e: "right-0 top-4 bottom-4 w-1.5 cursor-e-resize",
  w: "left-0 top-4 bottom-4 w-1.5 cursor-w-resize",
  ne: "top-0 right-0 w-4 h-4 cursor-ne-resize",
  nw: "top-0 left-0 w-4 h-4 cursor-nw-resize",
  se: "bottom-0 right-0 w-4 h-4 cursor-se-resize",
  sw: "bottom-0 left-0 w-4 h-4 cursor-sw-resize",
};

interface Viewport {
  store:typeof usePinStore;
  collapseEdge?: "left" | "right";
  sendResult?:(id:string,text:string,dispatch:ChecklistDispatch)=>Promise<ChecklistDeliveryResult>;
  jump?:(entryId:string)=>void;
  linksByEntry?:ReadonlyMap<string, ReadonlyMap<string, string>>;
  check?:(sessionId:string,id:string,item:string,checked:boolean)=>unknown;
}
const ViewportContext=createContext<Viewport>({store:usePinStore});
interface PinLayerProps {
  jump?:Viewport["jump"];
  sessionId: string;
}

/** 图钉图标（Lucide pin 风格：帽沿收腰 + 贯穿针） */
export function PinIcon({ className }: { className?: string }): JSX.Element {
  return (
    <LucidePin className={className} aria-hidden="true" />
  );
}

// ── 单个便签卡片 ─────────────────────────────────────

interface PinCardProps {
  delivery?:ReturnType<typeof useChecklistDelivery>;
  pin: Pin;
  sessionId: string;
  layerRef: React.RefObject<HTMLDivElement | null>;
  onMinimize: () => void;
  colorIdx: number;
}

// Local Markdown links use href="#". Without the project preview handler
// (e.g. standalone MiBo), following it would replace the workspace route.
function preventPinFileNavigation(e: MouseEvent) {
  if (e.target instanceof Element && e.target.closest("a[data-em-file],a[data-em-asset]")) e.preventDefault();
}

function PinCard({ pin, sessionId, layerRef, onMinimize, colorIdx, delivery }: PinCardProps): JSX.Element {
  const {store:viewport,jump,check,linksByEntry}=useContext(ViewportContext);
  const cardRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const checkPending = useRef(false);
  const [checking,setChecking] = useState(false);
  const [checkError,setCheckError] = useState(false);
  async function checkItem(itemId:string,checked:boolean) {
    if(!check || checkPending.current)return;
    checkPending.current=true;setChecking(true);setCheckError(false);
    try {
      const receipt=await check(sessionId,pin.id,itemId,checked);
      if(receipt===false)throw new Error("not saved");
      if(pin.checklist)delivery?.confirmed(pin.checklist,itemId,checked,receipt);
    }
    catch {setCheckError(true);}
    finally {checkPending.current=false;setChecking(false);}
  }
  // 渲染 clamp：窗口缩小后便签不丢失（只影响显示，不改持久化坐标）。
  // 左右放开——允许移出边缘隐藏(露出 20px 可拖回)；上锁死不出界(y≥0)；下贴底(现状)
  const layer = layerRef.current;
  const HIDDEN_SLIVER = 20;
  const cardW = pin.width || CARD_W;
  const x = layer
    ? Math.min(Math.max(-(cardW - HIDDEN_SLIVER), pin.x), layer.clientWidth - HIDDEN_SLIVER)
    : pin.x;
  const y = layer ? Math.min(Math.max(0, pin.y), Math.max(0, layer.clientHeight - 100)) : pin.y;

  // 拖动：delta 方式（起点 + 位移），与坐标系无关；pointer capture 保证拖出卡片不丢
  const onDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      // 拖动即置顶(原卡片根 onPointerDown 置顶,为拖选对齐移到拖动/resize/click 触发)
      viewport.getState().bringToFront(sessionId, pin.id);
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startPinX = pin.x;
      const startPinY = pin.y;
      // 吸附只做一次：吸附后卡片即被卸载成贴纸，但 pointer capture 失效前还会派发几次
      // pointermove——重复 minimizePin 会用后续的 y 覆盖贴纸位置（现象=吸附后跳一下）
      let snapped = false;

      const onMove = (ev: PointerEvent) => {
        const layerEl = layerRef.current;
        if (!layerEl || snapped) return;
        // 左右可移出窗口边缘隐藏(露出 HIDDEN_SLIVER 可拖回)；上锁死不出界(y≥0)；下贴底(现状)
        const HIDDEN_SLIVER = 20;
        const cardW = pin.width || CARD_W;
        const mx = layerEl ? Math.max(0, layerEl.clientWidth - HIDDEN_SLIVER) : Infinity;
        const my = layerEl ? Math.max(0, layerEl.clientHeight - 100) : Infinity;
        const nx = Math.min(Math.max(-(cardW - HIDDEN_SLIVER), startPinX + (ev.clientX - startClientX)), mx);
        const ny = Math.min(Math.max(0, startPinY + (ev.clientY - startClientY)), my);
        // 鼠标指针碰到窗口左/右边缘(8px) 且当前帧朝边缘外移动 → 收起成贴纸。
        // 用瞬时移动方向(ev.movementX):便签常在边缘附近,整体方向判断会把
        // 抖动/回拉误判成朝外移动——只有当前帧真正朝窗外移才收起
        const layerRect = layerEl.getBoundingClientRect();
        const pointerX = ev.clientX - layerRect.left;
        if (pointerX <= 8 && ev.movementX < 0) {
          snapped = true;
          // 贴纸落在便签当前高度（跟手），不再用固定堆叠槽位
          viewport.getState().minimizePin(sessionId, pin.id, "left", ny);
        } else if (pointerX >= layerRect.width - 8 && ev.movementX > 0) {
          snapped = true;
          viewport.getState().minimizePin(sessionId, pin.id, "right", ny);
        } else {
          viewport.getState().movePin(sessionId, pin.id, nx, ny);
        }
      };
      const onUp = () => {
        if (released) return;
        released = true;
        target.removeEventListener("pointermove", onMove);
        target.removeEventListener("pointerup", onUp);
        target.removeEventListener("pointercancel", onUp);
        window.removeEventListener("pointerup", onUp);
        viewport.getState().persistPins(sessionId);
      };
      let released = false;
      target.addEventListener("pointermove", onMove);
      target.addEventListener("pointerup", onUp);
      target.addEventListener("pointercancel", onUp);
      window.addEventListener("pointerup", onUp);
    },
    [pin.id, pin.x, pin.y, pin.width, sessionId, layerRef],
  );

  // 四周/拐角 resize：按方向计算新几何（西/北含坐标移动），delta 方式；宽 clamp 240-容器 80%、高 clamp 100-容器 80%
  const onResizeStart = useCallback((dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // resize 即置顶(同 onDragStart)
    viewport.getState().bringToFront(sessionId, pin.id);
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startX = x;
    const startY = y;
    // height 保存的是内容区高度；首次为 auto，必须从当前布局测量。
    const startW = cardRef.current?.getBoundingClientRect().width ?? cardW;
    const startH = contentRef.current?.getBoundingClientRect().height ?? 100;
    const minW = Math.min(240, startW);
    const minH = Math.min(100, startH);
    let released = false;

    const onMove = (ev: PointerEvent) => {
      const layerEl = layerRef.current;
      if (!layerEl) return;
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      // 宽高上限自适应容器(80%)——放大窗口便签可更大
      const maxW = Math.max(startW, layerEl.clientWidth * 0.8);
      const maxH = Math.max(startH, 100, layerEl.clientHeight * 0.8);

      let nx = startX;
      let ny = startY;
      let nw = startW;
      let nh = startH;

      if (dir.includes("e")) nw = startW + dx;
      if (dir.includes("s")) nh = startH + dy;
      if (dir.includes("w")) {
        // 西拖：右边界固定，只动左边界。
        // 先 clamp 左边界(保证 ≥ 0、宽度 ≥ 240)，宽度 = 右边界 - 左边界；
        // 宽度触上限时左边界锁定，右边界保持——右边界恒 = startX+startW 不变
        nx = Math.min(Math.max(0, startX + dx), startX + startW - minW);
        nw = startX + startW - nx;
        if (nw > maxW) {
          nw = maxW;
          nx = startX + startW - maxW;
        }
      } else if (dir.includes("e")) {
        nw = Math.min(Math.max(minW, nw), maxW);
        nw = Math.min(nw, Math.max(startW, layerEl.clientWidth - startX));
      }
      if (dir.includes("n")) {
        // 北拖：底边界固定，只动顶边界（与西拖对称）
        ny = Math.min(Math.max(0, startY + dy), startY + startH - minH);
        nh = startY + startH - ny;
        if (nh > maxH) {
          nh = maxH;
          ny = startY + startH - maxH;
        }
      } else if (dir.includes("s")) {
        nh = Math.min(Math.max(minH, nh), maxH);
      }

      const store = viewport.getState();
      if (dir.includes("w") || dir.includes("n")) store.movePin(sessionId, pin.id, nx, ny);
      store.resizePin(sessionId, pin.id, nw, nh);
    };
    // onUp 幂等:拖动中 re-render 可能换函数/重建 DOM 导致 capture 丢失,
    // pointerup 不到 target——window 兜底监听保证任何情况都释放
    const onUp = () => {
      if (released) return;
      released = true;
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      window.removeEventListener("pointerup", onUp);
      viewport.getState().persistPins(sessionId);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
    window.addEventListener("pointerup", onUp);
  }, [pin.id, x, y, cardW, sessionId, layerRef]);

  // 置顶(bringToFront)在 onClick 触发而非 onPointerDown:pointerdown 时 reorder 卡片 DOM
  // 会与浏览器建立选择锚点竞态,拖选表现为必须先点击一次才能选——挪到 click(拖选完成后)
  // 让 mousedown 阶段 DOM 静止,与消息气泡的拖选路径一致;拖动/resize 路径仍按下即置顶
  return (
    <div
      className="absolute rounded-[var(--radius-lg)] bg-surface-elevated shadow-xl overflow-hidden animate-[card-in_200ms_ease-out] motion-reduce:animate-none"
      style={{ left: x, top: y, width: pin.width || CARD_W, zIndex: viewport.getState().getPinZ(pin.id) ?? (pin.z || 0) }}
      ref={cardRef}
      data-pin-id={pin.id} data-pin-scope={sessionId}
      onClick={() => viewport.getState().bringToFront(sessionId, pin.id)}
    >
      {/* 颜色标识条 */}
      <div className={`absolute left-0 top-0 bottom-0 w-[3px] ${CARD_COLORS[colorIdx]}`} />
      {/* 编辑后的标题独立显示，未编辑的原文不重复首行。 */}
      <div
        className="flex justify-end items-center gap-1 px-2.5 pt-1.5 cursor-grab active:cursor-grabbing select-none"
        data-pin-controls=""
        onPointerDown={onDragStart}
      >
        {pin.revision ? <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary" data-em-tooltip={pin.title}>{pin.title}</span> : null}
        {pin.sourceEntryId && jump && <button type="button" aria-label={uiText("mibo.pinOriginal")} data-em-tooltip={uiText("mibo.pinOriginal")}
          className="w-5 h-5 grid place-items-center rounded text-text-secondary hover:bg-surface-hover hover:text-text-primary"
          onPointerDown={e=>e.stopPropagation()} onClick={()=>jump(pin.sourceEntryId!)}>
          <MessageSquare strokeWidth={1.6} className="w-3.5 h-3.5" aria-hidden="true" />
        </button>}
        <button
          className="w-5 h-5 flex items-center justify-center rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
         
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={uiText("pin.collapse")} data-em-tooltip={uiText("pin.collapse")} onClick={onMinimize}
        >
          <Minus className="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          className="w-5 h-5 flex items-center justify-center rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
         
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={uiText("ui.SessionHistory.unpin")} data-em-tooltip={uiText("ui.SessionHistory.unpin")} onClick={() => viewport.getState().removePin(sessionId, pin.id)}
        >
          <X className="w-3 h-3" aria-hidden="true" />
        </button>
      </div>
      {/* 内容区：Markdown 快照，超高滚动 */}
      <div ref={contentRef} data-pin-content="" onClick={preventPinFileNavigation} onAuxClick={preventPinFileNavigation} className="px-3 pt-1 pb-2 overflow-y-auto selectable" style={pin.height ? { height: pin.height } : { maxHeight: layer ? layer.clientHeight * 0.4 : "40vh" }}>
        {pin.checklist
          ? <PinChecklist checklist={pin.checklist} delivery={delivery} onCheck={checkItem} readOnly={checking || !check}/>
          : <ReplyAssetLinks.Provider value={pin.sourceEntryId ? linksByEntry?.get(pin.sourceEntryId) : undefined}>
            <TextBlockView block={{ kind: "text", text: pin.content }} />
          </ReplyAssetLinks.Provider>}
        {checkError && <p className="mt-1 text-xs text-danger" role="alert">{uiText("pin.checklist.saveFailed")}</p>}
      </div>
      {/* 四周/拐角 resize 拖拽区（透明，hover 显示光标） */}
      {(Object.keys(RESIZE_STYLES) as ResizeDir[]).map((dir) => (
        <div
          key={dir}
          className={`absolute ${RESIZE_STYLES[dir]} z-float`}
          onPointerDown={onResizeStart(dir)}
         
        />
      ))}
    </div>
  );
}

// ── 书签贴纸 ─────────────────────────────────────────

function visiblePinTitle(pin:Pin):string {
  if (pin.revision && pin.title) return pin.title;
  return (pin.content?plainMarkdownPreview(pin.content,true).slice(0,60):"")
    || plainMarkdownPreview(pin.title,true) || uiText("ui.pin-store.note");
}

interface PinTabProps {
  pin: Pin;
  sessionId: string;
  layerRef: React.RefObject<HTMLDivElement | null>;
  /** 层叠偏移 y（同边未单独定位时由 PinLayer 计算传入）；未传则用 pin.y */
  slotY?: number;
  colorIdx: number;
}

/** 书签贴纸：吸附在容器左右边缘的矩形贴纸；同边默认层叠（露出 10px 下缘），
    可沿边缘拖动单独吸附；hover 向容器内侧平滑抽出横条显示标题；点击展开 */
function PinTab({ pin, sessionId, layerRef, slotY, colorIdx }: PinTabProps): JSX.Element {
  const {store:viewport}=useContext(ViewportContext);
  const edge = pin.edge || "right";
  const layer = layerRef.current;
  const x = edge === "right" ? (layer ? layer.clientWidth - TAB_W : 0) : 0;
  const y = slotY ?? (pin.y < 0 || !layer ? 16 : Math.min(Math.max(0, pin.y), Math.max(0, layer.clientHeight - TAB_H - 4)));
  const [hovered, setHovered] = useState(false);

  const expand=useCallback(()=>{
    const width=layerRef.current?.clientWidth??0;
    viewport.getState().expandPin(sessionId,pin.id,edge==="right"?Math.max(16,width-(pin.width||CARD_W)-16):16,pin.y<0?16:pin.y);
  },[viewport,sessionId,pin.id,pin.width,pin.y,edge,layerRef]);

  // 贴纸拖动：只改 y（沿边缘滑动），位移 > 3px 视为拖动，否则视为点击展开
  const onDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startClientY = e.clientY;
    const startPinY = y;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const layerEl = layerRef.current;
      if (!layerEl) return;
      const dy = ev.clientY - startClientY;
      if (Math.abs(dy) > 3) moved = true;
      const ny = Math.min(Math.max(0, startPinY + dy), Math.max(0, layerEl.clientHeight - TAB_H - 4));
      const nx = edge === "left" ? 0 : layerEl.clientWidth - TAB_W;
      viewport.getState().movePin(sessionId, pin.id, nx, ny);
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      if (moved) {
        const store = viewport.getState();
        const cur = store.pinsBySession[sessionId]?.find((p) => p.id === pin.id);
        // 手动叠放自动错开：与同边已定位贴纸重叠（<10px）时下移 10px
        let finalY = cur?.y ?? 16;
        for (let i = 0; i < 8; i++) {
          const clash = (store.pinsBySession[sessionId] || []).find(
            (p) => p.minimized && (p.edge || "right") === edge && p.id !== pin.id && p.y >= 0 && Math.abs(p.y - finalY) < 10
          );
          if (!clash) break;
          finalY = clash.y + 10;
        }
        const layerEl = layerRef.current;
        if (layerEl && finalY !== cur?.y) {
          // finalY clamp 容器（movePin 不做 clamp）
          finalY = Math.min(Math.max(0, finalY), Math.max(0, layerEl.clientHeight - TAB_H - 4));
          store.movePin(sessionId, pin.id, edge === "left" ? 0 : layerEl.clientWidth - TAB_W, finalY);
        }
        store.persistPins(sessionId);
      } else {
        expand();
      }
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  }, [viewport,expand,pin.id,y,sessionId,edge,layerRef]);

  return (
    <div
      className={`absolute ${TAB_COLORS[colorIdx]} ${edge === "right" ? "rounded-l-[var(--radius-lg)]" : "rounded-r-[var(--radius-lg)]"} shadow-md cursor-pointer overflow-hidden animate-[tab-in_200ms_ease-out]`}
      style={{
        left: x,
        top: y,
        height: TAB_H,
        width: hovered ? EXT_W : TAB_W,
        transform: hovered && edge === "right" ? `translateX(-${EXT_W - TAB_W}px)` : "none",
        transition: "width 200ms ease-out, transform 200ms ease-out",
        zIndex: viewport.getState().getPinZ(pin.id) ?? (pin.z || 0), // 与卡片共用层级,贴纸/卡片层叠顺序一致
      }}
      data-pin-id={pin.id} data-pin-scope={sessionId}
      
      onPointerDown={onDragStart}
      role="button" aria-label={visiblePinTitle(pin)} tabIndex={0}
      onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();expand();}}}
      onFocus={()=>setHovered(true)} onBlur={()=>setHovered(false)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div className="flex items-center gap-1.5 h-full px-1.5">
        <PinIcon className={`w-3 h-3 text-white shrink-0 transition-opacity duration-200 ${hovered ? "opacity-100" : "opacity-0"}`} />
        <span className={`text-[length:var(--text-11)] text-white truncate min-w-0 transition-opacity duration-200 ${hovered ? "opacity-100" : "opacity-0"}`}>{visiblePinTitle(pin)}</span>
      </div>
    </div>
  );
}

// ── 悬浮层 ───────────────────────────────────────────

export function PinLayer({sessionId,messages,onJump,onMissing,sendResult,linksByEntry}:{
  linksByEntry?:Viewport["linksByEntry"];
  sessionId:string;
  sendResult?:Viewport["sendResult"];
  messages:readonly {id:number;entryId?:string}[];
  onJump:(id:number)=>void;
  onMissing:()=>void;
}){
  function jump(entryId:string){
    const source=messages.find(message=>message.entryId===entryId);
    if(source)onJump(source.id);else onMissing();
  }
  // 挂载 / 切会话时加载便签
  useEffect(() => {
    if (!window.electronAPI?.pin?.get) return;
    const api=window.electronAPI.pin;
    let live=true,revision=0;
    function refresh(){
      const current=++revision;
      return api.get(sessionId).then(loaded=>{
        if(live && current===revision)usePinStore.getState().loadPins(sessionId,loaded);
      }).catch((error:unknown)=>console.error("[pin] load failed",error));
    }
    const off=api.onChanged?.(changed=>{if(changed===sessionId)void refresh();});
    void refresh();
    return ()=>{live=false;off?.();};
  }, [sessionId]);

  return <SharedPinLayer sessionId={sessionId} store={usePinStore} collapseEdge="right" sendResult={sendResult} jump={jump} linksByEntry={linksByEntry} check={window.electronAPI?.pin?.check}/>;
}

export function SharedPinLayer({sessionId,...view}:Viewport & PinLayerProps){
  return <ViewportContext.Provider value={view}><PinSurface sessionId={sessionId}/></ViewportContext.Provider>;
}

function PinSurface({sessionId}:PinLayerProps){
  const {store:viewport,collapseEdge}=useContext(ViewportContext);
  const pins = viewport((s) => s.pinsBySession[sessionId]) || EMPTY_PINS;
  const layerRef = useRef<HTMLDivElement>(null);

  // 贴纸层叠偏移：同边未单独定位（y<0）的贴纸层叠在同一锚点，第 c 张露出 10px 下缘
  const tabSlots = useMemo(() => {
    const slots: Record<string, number> = {};
    const counts: Record<string, number> = {};
    for (const p of pins) {
      if (!p.minimized) continue;
      const edge = p.edge || "right";
      const c = counts[edge] || 0;
      if (p.y < 0) slots[p.id] = 16 + c * 10;
      counts[edge] = c + 1;
    }
    return slots;
  }, [pins]);

  // 给初始展开的便签分配卡片位置；初始贴边的便签继续沿用上面的贴纸槽位。
  // 注意:不能只用 x<0 判断——便签拖出左边缘隐藏时 x 也为负,会被误当成新便签拉回右上角
  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const unpositioned = pins.filter((p) => !p.minimized && p.x === -1 && p.y === -1);
    if (unpositioned.length === 0) return;
    const store = viewport.getState();
    const positionedCount = pins.length - unpositioned.length;
    unpositioned.forEach((p, i) => {
      const idx = (positionedCount + i) % 5;
      store.movePin(sessionId, p.id, Math.max(16, el.clientWidth - CARD_W - 16 - idx * 24), 16 + idx * 24);
    });
    store.persistPins(sessionId);
  }, [pins, sessionId]);

  // 折叠为贴纸：Mint 固定收至右边，未指定时吸附到最近边缘，高度沿用卡片当前位置（与拖动吸附同一口径）
  const handleMinimize = useCallback((pinId: string) => {
    const el = layerRef.current;
    if (!el) return;
    const pin = viewport.getState().pinsBySession[sessionId]?.find((p) => p.id === pinId);
    if (!pin) return;
    const cardW = pin.width || CARD_W;
    const edge = collapseEdge ?? (pin.x < el.clientWidth - pin.x - cardW ? "left" : "right");
    viewport.getState().minimizePin(sessionId, pinId, edge, pin.y);
  }, [sessionId, viewport, collapseEdge]);

  return (
    // z-dialog：高过 ChatPanel 内的常规工作区浮层（输入历史按钮 z-float=40），
    // 但仍低于历史抽屉/弹窗（同为 z-dialog，DOM 在其后）/下拉/Toast——便签不该压住弹窗
    <div ref={layerRef} className="absolute inset-0 pointer-events-none z-dialog overflow-hidden">
      {pins.map((pin, i) => {
        const colorIdx = pin.colorIdx ?? (i % 8);
        return (
          <PinItem key={JSON.stringify([sessionId,pin.id])} pin={pin} sessionId={sessionId} layerRef={layerRef}
            slotY={tabSlots[pin.id]} colorIdx={colorIdx} onMinimize={()=>handleMinimize(pin.id)}/>
        );
      })}
    </div>
  );
}

function PinItem({slotY,...props}:PinCardProps & {slotY?:number}){
  const {pin}=props;
  const {sendResult}=useContext(ViewportContext);
  const delivery=useChecklistDelivery(pin.checklist,sendResult?(text,dispatch)=>sendResult(pin.id,text,dispatch):undefined);
  return <div className="pointer-events-auto contents">
    {pin.minimized?<PinTab {...props} slotY={slotY}/>:<PinCard {...props} delivery={delivery}/>}
  </div>;
}
