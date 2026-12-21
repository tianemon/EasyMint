import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

export function ChatDialog({ title, onClose, children }: {
  title: string; onClose: () => void; children: ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return createPortal(
    <dialog ref={ref} className="chat-detail-dialog" aria-labelledby={titleId} onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="chat-detail-panel">
        <div className="chat-detail-head">
          <strong id={titleId}>{title}</strong>
          <button type="button" aria-label="关闭" onClick={() => ref.current?.close()}>
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
