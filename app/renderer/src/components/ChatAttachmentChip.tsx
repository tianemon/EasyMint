import { PastedTextAttachment } from "./PastedTextAttachment";
import { X } from "lucide-react";
import { uiText } from "../lib/i18n";

interface Props {
  name: string;
  path?: string;
  image?: string;
  onPreview?: (src: string, name: string) => void;
  onRemove?: () => void;
  disabled?: boolean;
}

export function ChatAttachmentChip({ name, path, image, onPreview, onRemove, disabled }: Props) {
  let content = <span data-em-tooltip={name} className="truncate w-full px-1 text-center text-[length:var(--text-11)] text-text-primary leading-tight">{name}</span>;
  if (image) {
    const thumbnail = <img src={image} alt={name} className="w-full h-full object-contain transition-opacity group-hover:opacity-85" />;
    content = onPreview
      ? <button type="button" className="w-full h-full cursor-zoom-in" onClick={() => onPreview(image, name)}>{thumbnail}</button>
      : thumbnail;
  }
  return <div className="group relative shrink-0 w-16 h-16 rounded-[var(--radius-lg)] bg-surface-alt overflow-hidden flex items-center justify-center">
    {image ? content : <PastedTextAttachment name={name} path={path} compact>{content}</PastedTextAttachment>}
    {onRemove && <button type="button" disabled={disabled} aria-label={uiText("ui.ChatInput.removeAttachment", { name })}
      className="absolute top-0 right-0 w-5 h-5 rounded-tr-[var(--radius-lg)] bg-surface-alt/95 text-text-secondary hover:text-danger transition-colors flex items-center justify-center text-[length:var(--text-11)] leading-none"
      onClick={onRemove}><X size={12} aria-hidden /></button>}
  </div>;
}
