import { ArrowRightLeft, CalendarClock, PanelsTopLeft, Smartphone } from "lucide-react";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { useDeviceStore } from "../../stores/device-store";

/**
 * 工具箱弹层:侧边栏底部工具箱按钮弹出。
 * 「项目迁移」(电脑↔电脑迁移项目)与「连接手机」(电脑↔手机)是两条独立链路,各一个入口。
 */
interface ToolboxPanelProps {
  open: boolean;
  onClose: () => void;
  onOpenLibrary: () => void;
  onOpenSchedules: () => void;
  onOpenMigrationPanel: () => void;
  onOpenMobilePanel: () => void;
}

export function ToolboxPanel({ open, onClose, onOpenLibrary, onOpenSchedules, onOpenMigrationPanel, onOpenMobilePanel }: ToolboxPanelProps): JSX.Element | null {
  useUiLocale();
  const ref = useRef<HTMLDivElement>(null);
  const loadDevices = useDeviceStore((s) => s.load);

  // 点击外部 / Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  // 打开时预载设备列表(项目迁移面板随时可开)
  useEffect(() => {
    if (open) loadDevices();
  }, [open, loadDevices]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      className="absolute bottom-[54px] right-3 w-56 em-panel rounded-[var(--radius-lg)] shadow-[var(--surface-menu-shadow)] overflow-hidden z-float"
    >
      <div className="px-4 py-2.5 text-xs font-medium text-text-primary">{uiText("ui.ToolboxPanel.toolbox")}</div>
      <div className="p-1.5">
        <button type="button" aria-haspopup="dialog"
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-lg)] hover:bg-surface-hover transition-colors text-left"
          onClick={() => { onClose(); onOpenSchedules(); }}>
          <CalendarClock size={16} className="text-text-secondary shrink-0" aria-hidden="true" />
          <span>
            <span className="block text-xs text-text-primary leading-tight">{uiText("scheduledTasks.title")}</span>
            <span className="block text-[length:var(--text-2xs)] text-text-muted leading-tight">{uiText("scheduledTasks.toolboxHint")}</span>
          </span>
        </button>
        <button type="button" aria-haspopup="dialog"
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-lg)] hover:bg-surface-hover focus-visible:bg-surface-hover transition-colors text-left"
          data-design-library="" onClick={() => { onClose(); onOpenLibrary(); }}>
          <PanelsTopLeft size={16} className="text-text-secondary shrink-0" aria-hidden="true" />
          <span>
            <span className="block text-xs text-text-primary leading-tight">{uiText("ui.gallery.title")}</span>
            <span className="block text-[length:var(--text-2xs)] text-text-muted leading-tight">{uiText("ui.gallery.hint")}</span>
          </span>
        </button>
        <button
          type="button"
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-lg)] hover:bg-surface-hover transition-colors text-left"
          onClick={() => { onClose(); onOpenMigrationPanel(); }}
        >
          <ArrowRightLeft size={16} className="text-text-secondary shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-xs text-text-primary leading-tight">
              {uiText("ui.DevicePanel.projectTransfer")}<span className="ml-1.5 text-[length:var(--text-3xs)] px-1 py-px rounded-[var(--radius-lg)] bg-accent-soft text-accent align-middle">{uiText("ui.ToolboxPanel.experimental")}</span>
            </span>
            <span className="block text-[length:var(--text-2xs)] text-text-muted leading-tight">{uiText("ui.ToolboxPanel.transferSessionsAndProjectsBetweenDevices")}</span>
          </span>
        </button>
        <button
          type="button"
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-lg)] hover:bg-surface-hover transition-colors text-left"
          onClick={() => { onClose(); onOpenMobilePanel(); }}
        >
          <Smartphone size={16} strokeWidth={1.6} className="text-text-secondary shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-xs text-text-primary leading-tight">
              {uiText("ui.MobileTerminalPanel.connectPhone")}<span className="ml-1.5 text-[length:var(--text-3xs)] px-1 py-px rounded-[var(--radius-lg)] bg-accent-soft text-accent align-middle">{uiText("ui.ToolboxPanel.experimental")}</span>
            </span>
            <span className="block text-[length:var(--text-2xs)] text-text-muted leading-tight">{uiText("ui.ToolboxPanel.pairYourPhoneToViewConversations")}</span>
          </span>
        </button>
      </div>
    </div>
  );
}
