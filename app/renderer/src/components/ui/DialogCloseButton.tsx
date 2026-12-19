import { X } from "lucide-react";
import { uiText, useUiLocale } from "../../lib/i18n";

export function DialogCloseButton({ onClick, disabled }: {
  onClick: () => void;
  disabled?: boolean;
}): JSX.Element {
  useUiLocale();
  return <button type="button" className="dialog-close-button no-drag" aria-label={uiText("common.close")}
    onClick={onClick} disabled={disabled}>
    <X size={16} aria-hidden="true" />
  </button>;
}
