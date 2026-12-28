import { ChevronDown, Search } from "lucide-react";
import { Fragment, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface SelectOption {
  value: string;
  label: string;
  /** A short non-truncated status preceding a label which can use the remaining width. */
  prefix?: string;
  /** 选项图标(品牌 logo 等) */
  icon?: string;
  disabled?: boolean;
  group?: string;
  menuLabel?: string;
  menuAction?: ReactNode;
}

interface SelectProps {
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  search?: { placeholder: string; empty: string; customLabel?: string };
  className?: string;
  /** Optional status shown before the selected value, not in the list. */
  triggerLeading?: ReactNode;
  /** Optional scope for the menu, which is portaled outside the form. */
  menuClassName?: string;
  /** block 模式:触发器撑满 + input 样式(表单字段用),否则紧凑 inp-sel */
  block?: boolean;
  placeholder?: string;
  /** 禁用(只读浏览用) */
  disabled?: boolean;
  /** 菜单与触发器左缘或中心对齐（输入栏的紧凑选择器使用中心对齐） */
  align?: "left" | "center";
  /** 所有菜单都无边框。原有表单 (block) 使用该选项时保持与字段等宽。 */
  borderless?: boolean;
  /** Allow a host with a hardware Back button to dismiss the popup first. */
  registerDismiss?: (dismiss: () => void) => () => void;
}

const MAX_PANEL_H = 280;

/** 自绘下拉选择：触发器 + fixed 面板（与 ContextMenu 同风格），点击外部/Escape/失焦关闭 */
export function Select({ id, "aria-label": label, "aria-describedby": describedBy, value, onChange, options, search, className, triggerLeading, menuClassName, block, placeholder, disabled, align = "left", borderless = false, registerDismiss }: SelectProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [settingsMenu, setSettingsMenu] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.trim();
  const filtered = search && term ? options.filter(o =>
    [o.value, o.label, o.group].some(text => text?.toLowerCase().includes(term.toLowerCase()))) : options;
  const visible: SelectOption[] = search?.customLabel && term && !options.some(o => o.value === term)
    ? [{value:term,label:search.customLabel+" "+term},...filtered] : filtered;
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number } | null>(null);

  const close = () => { setOpen(false); setPos(null); setQuery(""); };
  const focusTrigger = () => ref.current?.querySelector("button")?.focus({preventScroll:true});
  useLayoutEffect(() => {
    if (open && registerDismiss) return registerDismiss(() => { close(); focusTrigger(); });
  }, [open, registerDismiss]);

  useEffect(() => {
    if (open) {
      const input = panelRef.current?.querySelector("input");
      if (input) { input.focus({preventScroll:true}); return; }
      const selected = panelRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]:not(:disabled)');
      (selected ?? panelRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    }
  }, [open]);

  // 打开时计算 fixed 坐标：先按触发器左缘定位；minWidth 用触发器宽度（fixed 元素 min-w-full 会解析为视口宽度）
  const toggle = () => {
    // 没有可选项目时不展开空菜单。
    if (open) { close(); return; }
    if (options.length === 0 && !search?.customLabel) return;
    // The portal loses the field's settings ancestors.
    setSettingsMenu(!!ref.current?.closest(".em-settings-main, .mintbot-settings, .mintbot-settings-dialog, .em-flat-settings"));
    setOpen((o) => {
      if (!o && ref.current) {
        const r = ref.current.getBoundingClientRect();
        setPos({ left: align === "center" ? r.left + r.width / 2 : r.left, top: r.bottom + 4, minWidth: r.width });
      }
      return !o;
    });
  };

  // 面板渲染后测量实际尺寸修正位置：
  // ① 右缘超出视口 → 左移（保持右缘贴边，且与按钮左缘脱开最少）
  // ② 底部空间不足 → 向上弹出（菜单在窗口底部工具栏，向下会被截断）
  useLayoutEffect(() => {
    if (!open || !pos || !panelRef.current) return;
    const rect = panelRef.current.getBoundingClientRect();
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    let nextLeft = pos.left;
    let nextTop = pos.top;
    if (align === "center" && rect.left < 8) {
      nextLeft = rect.width / 2 + 8;
    } else if (align === "center" && rect.right > window.innerWidth - 8) {
      nextLeft = window.innerWidth - rect.width / 2 - 8;
    } else if (rect.right > window.innerWidth - 8) {
      nextLeft = window.innerWidth - rect.width - 8;
    }
    if (rect.bottom > window.innerHeight || (search && pos.top < r.top)) {
      nextTop = Math.max(4, r.top - rect.height - 4);
    }
    if (nextLeft !== pos.left || nextTop !== pos.top) {
      setPos({ ...pos, left: nextLeft, top: nextTop });
    }
  }, [align, open, pos, query]);

  // Long searchable lists must not detach from the trigger when the settings page scrolls.
  useEffect(() => {
    if (!open || (!search && !registerDismiss)) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
      close();
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open, !!search, registerDismiss]);

  // 点击外部 / Escape / 失焦关闭
  // 注意:面板 Portal 到 body,须把 panelRef 也视为内部——否则点击面板 option 会先触发
  // mousedown 的 close(option 不在触发器 ref 内)卸载面板,导致后续 click 的 onChange 丢失
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const inTrigger = ref.current?.contains(e.target as Node);
      const inPanel = panelRef.current?.contains(e.target as Node);
      if (!inTrigger && !inPanel) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (ref.current?.closest("dialog[open]")) e.preventDefault();
      close();
      focusTrigger();
    };
    const onBlur = () => close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div ref={ref} className={`relative ${block ? "w-full" : "inline-block"} ${className ?? ""}`}>
      <button
        id={id}
        type="button"
        aria-label={label}
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-controls={open && id ? id + "-options" : undefined}
        aria-expanded={open}
        disabled={disabled}
        className={block
          ? `em-select-trigger w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-lg)] bg-surface border-0 text-text-primary text-sm outline-none ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`
          : `inp-sel flex items-center gap-1 ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
        onClick={toggle}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <span className={`flex items-center gap-1.5 ${block ? "min-w-0" : ""}`}>
          {triggerLeading}
          {current?.icon && <img src={current.icon} className="w-3.5 h-3.5 shrink-0 object-contain" alt="" />}
          {current?.prefix && <span className="shrink-0 text-text-secondary">{current.prefix} ·</span>}
          <span className={block ? "min-w-0 truncate" : "truncate max-w-[160px]"}>{current?.label ?? placeholder ?? value}</span>
        </span>
        <ChevronDown size={10} className={`shrink-0 text-text-secondary ${block ? "" : ""}`} aria-hidden="true" />
      </button>
      {open && pos && createPortal(
        <div
          ref={panelRef}
          id={id ? id + "-options" : undefined}
          role="listbox"
          aria-labelledby={id}
          aria-label={!id ? label : undefined}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if ((search || registerDismiss) && event.key === "Escape") {
              event.preventDefault(); event.stopPropagation(); close(); focusTrigger(); return;
            }
            if (registerDismiss && event.key === "Tab") {
              close(); focusTrigger(); return;
            }
            if (event.target instanceof HTMLInputElement) {
              if (event.nativeEvent.isComposing || event.key === "Home" || event.key === "End") return;
              if (event.key === "Enter") {
                event.preventDefault();
                const option = visible.find(o => o.value === term && !o.disabled) ?? visible.find(o => !o.disabled);
                if (option) { onChange(option.value); close(); focusTrigger(); }
                return;
              }
            }
            const buttons = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? []);
            if (!buttons.length) return;
            const index = buttons.indexOf((document.activeElement?.closest("[role=option]") ?? document.activeElement?.previousElementSibling) as HTMLButtonElement);
            const next = event.key === "ArrowDown" ? (index + 1) % buttons.length
              : event.key === "ArrowUp" ? (index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length)
              : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : -1;
            if (next >= 0) { event.preventDefault(); buttons[next]?.focus(); }
          }}
          className={`em-menu-enter fixed z-dropdown w-max py-0 overflow-hidden rounded-[var(--radius-lg)] bg-surface-elevated shadow-xl ${settingsMenu ? "em-settings-options" : "em-flat-menu"} ${menuClassName ?? ""}`}
          style={{ left: pos.left, top: pos.top, minWidth: pos.minWidth, width: block && (borderless || search) ? pos.minWidth : undefined, maxHeight: MAX_PANEL_H, transform: align === "center" ? "translateX(-50%)" : undefined }}
        >
          {search && <div className="flex items-center gap-2 h-10 px-3 text-text-secondary">
            <Search size={14} className="shrink-0" />
            <input className={`w-full min-w-0 text-sm text-text-primary outline-none ${settingsMenu ? "em-input px-2 py-1" : "bg-transparent"}`}
              placeholder={search.placeholder} aria-label={search.placeholder}
              value={query} onChange={event => setQuery(event.target.value)} />
          </div>}
          <div className="overflow-y-auto" style={{ maxHeight: search ? MAX_PANEL_H - 42 : MAX_PANEL_H }}>
            {search && !visible.length && <div className="p-2 text-xs text-text-secondary">{search.empty}</div>}
            {visible.map((o,index) => {
              const option = <button
                type="button"
                role="option"
                aria-selected={o.value === value}
                disabled={o.disabled}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left transition-colors ${
                  o.disabled ? "opacity-50 cursor-not-allowed" : o.value === value
                    ? "bg-accent-bg text-accent font-medium"
                    : "text-text-primary hover:bg-surface-hover"
                }`}
                onClick={() => { onChange(o.value); close(); focusTrigger(); }}
              >
                {o.icon && <img src={o.icon} className="w-3.5 h-3.5 shrink-0 object-contain" alt="" />}
                {o.prefix && <span className="shrink-0 text-text-secondary">{o.prefix} ·</span>}
                <span className="min-w-0 truncate">{o.menuLabel ?? o.label}</span>
              </button>;
              return <Fragment key={o.value}>
                {o.group && visible[index-1]?.group !== o.group && <div className="px-3 pt-2 pb-1 text-xs font-medium text-text-secondary">{o.group}</div>}
                {o.menuAction ? <div className="flex items-center [&>button:first-child]:min-w-0">{option}{o.menuAction}</div> : option}
              </Fragment>;
            })}
          </div>
        </div>,
        // A modal dialog makes the rest of the document inert, including
        // listboxes mounted on body. Stay inside its native top layer.
        ref.current?.closest("dialog[open]") ?? document.body
      )}
    </div>
  );
}
