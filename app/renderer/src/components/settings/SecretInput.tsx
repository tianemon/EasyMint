import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";
import { uiText } from "../../lib/i18n";

export const savedKeyMask = "••••••••";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  configured?: boolean;
  revealSaved?: () => Promise<string | undefined>;
  containerClass?: string;
};

// A saved-only value is never copied into the draft. Remote credentials have no
// revealSaved callback; the eye can inspect only the user's new input there.
export function SecretInput({ configured, revealSaved, containerClass = "", ...props }: Props) {
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const [typed, setTyped] = useState(false);
  const savedOnly = !!configured && !(props.value ?? (typed || props.defaultValue));
  const canShow = !savedOnly || !!revealSaved;
  function hide() {
    ++request.current;
    setVisible(false);
    setPreview(undefined);
    setFailed(false);
  }
  useEffect(() => {
    hide();
    window.addEventListener("blur", hide);
    return () => { ++request.current; window.removeEventListener("blur", hide); };
  }, [configured, props.disabled, savedOnly]);
  async function toggle() {
    if (visible) { hide(); return; }
    setVisible(true);
    if (!savedOnly || !revealSaved) return;
    const ticket = ++request.current;
    const value = await revealSaved().catch(() => undefined);
    if (ticket !== request.current) return;
    if (value) setPreview(value);
    else { hide(); setFailed(true); }
  }
  const showing = visible && canShow && !props.disabled;
  const revealed = showing && savedOnly ? preview : undefined;
  const label = uiText(showing ? "ui.WebCapabilityConfig.hideKey" : "ui.WebCapabilityConfig.showKey");
  return <div className={"relative min-w-0 " + containerClass}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) hide(); }}>
    <input autoComplete="new-password" autoCapitalize="none" spellCheck={false} {...props}
      onInput={event => {
        if (props.value === undefined) setTyped(!!event.currentTarget.value);
        props.onInput?.(event);
      }}
      style={{ ...props.style, ...(canShow ? { paddingInlineEnd: "2rem" } : {}) }}
      type={showing && (!savedOnly || revealed) ? "text" : "password"}
      placeholder={savedOnly ? savedKeyMask : props.placeholder}
      {...(revealed ? { value: revealed, readOnly: true } : {})} />
    {canShow && <button type="button" disabled={props.disabled} aria-pressed={showing}
      aria-label={[props["aria-label"], label].filter(Boolean).join(" ")} data-em-tooltip={label}
      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-text-secondary hover:text-text-primary"
      onClick={() => void toggle()}>
      {showing ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
    </button>}
    {failed && <span role="alert" className="text-xs text-danger">{uiText("ui.SessionHistory.couldNotLoad")}</span>}
  </div>;
}
