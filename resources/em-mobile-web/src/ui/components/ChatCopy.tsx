import { useEffect, useRef, useState } from 'react';
import { ChatDialog } from './ChatDialog';
import { Icon } from './icons';

function copySelection(text: string): boolean {
  // The existing LAN HTTP page cannot use navigator.clipboard. Select only the
  // requested text during the click, then restore the previous focus and selection.
  const focused = document.activeElement;
  const selection = document.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.className = 'chat-copy-buffer';
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    if (selection && ranges.length) {
      selection.removeAllRanges();
      ranges.forEach((range) => selection.addRange(range));
    }
  }
}

export async function writeChatClipboard(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission can be disabled even on HTTPS.
  }
  return copySelection(text);
}

export function ChatCopy({ text, label, className = 'chat-copy-action' }: {
  text: string; label: string; className?: string;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const [manualText, setManualText] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const current = useRef(0);
  useEffect(() => () => {
    current.current++;
    clearTimeout(timer.current);
  }, [text]);

  const copy = async (): Promise<void> => {
    const operation = ++current.current;
    clearTimeout(timer.current);
    setCopied(false);
    const success = await writeChatClipboard(text);
    if (operation !== current.current) return;
    if (success) {
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } else {
      setManualText(text);
    }
  };
  return <>
    <button type="button" className={className} onClick={() => void copy()} aria-label={copied ? '已复制' : label}>
      <Icon name={copied ? 'check' : 'copy'} size={13} />
      <span aria-live="polite">{copied ? '已复制' : label}</span>
    </button>
    {manualText !== undefined && <ChatDialog title="未能自动复制" onClose={() => setManualText(undefined)}>
      <span className="chat-detail-hint">可选择下方原文手动复制</span>
      <textarea readOnly className="chat-manual-copy" aria-label="待复制的原文" value={manualText} />
    </ChatDialog>}
  </>;
}
