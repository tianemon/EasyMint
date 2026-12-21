import { DialogCloseButton } from "./ui/DialogCloseButton";
import { useId, type ReactNode } from "react";
import { Modal } from "./ui/Modal";

export function PromptEditorDialog({ title, onClose, children, busy = false, wide = false, compact = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
  wide?: boolean;
  compact?: boolean;
}): JSX.Element {
  const titleId = useId();
  const requestClose = () => { if (!busy) onClose(); };
  return <Modal tier="modal" overlayClassName="bg-black/40 backdrop-blur-sm" overlayClose="press-release" onClose={requestClose} canOverlayClose={() => !busy}>
    <section role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="relative bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl flex flex-col overflow-hidden [&_textarea]:resize-none"
      style={{ width: compact?416:wide?888:640, maxWidth: "calc(100vw - 32px)", maxHeight:compact?"calc(100vh - 48px)":undefined,
        height:compact?"auto":wide?"min(740px, calc(100vh - 44px))":"min(680px, calc(100vh - 96px))" }}>
      <div className={wide?"flex items-center gap-2 px-5 pt-4 pb-2 shrink-0":"flex items-center gap-2 px-4 py-1.5 shrink-0"}>
        <h3 id={titleId} className={wide?"text-base font-semibold text-text-primary truncate flex-1 min-w-0":"text-sm font-medium text-text-secondary truncate flex-1 min-w-0"}>{title}</h3>
        <DialogCloseButton disabled={busy} onClick={requestClose} />
      </div>
      {children}
    </section>
  </Modal>;
}
