import type {ReactNode} from "react";
import type { MainChatProfile } from "@shared/collaboration";
import { uiText } from "../../lib/i18n";

type RoleFields = Pick<MainChatProfile, "personality" | "rules">;
export const roleInputClass = "em-input w-full px-2.5 py-1.5 text-xs text-text-primary disabled:opacity-60";
export const roleLabelClass = "block text-[length:var(--text-11)] text-text-secondary mb-1";

export function ConversationRoleFields({ value, disabled, onChange, personalityPlaceholder, rulesPlaceholder,personalityAction }: {
  value: RoleFields; disabled: boolean; onChange: (patch: Partial<RoleFields>) => void;
  personalityAction?:ReactNode; personalityPlaceholder?: string; rulesPlaceholder?: string;
}) {
  return <>
    <label className="block shrink-0"><span className={roleLabelClass}>{uiText("collaboration.personality")}</span>
      <textarea className={`${roleInputClass} em-content-input em-agent-personality h-28 resize-none`} disabled={disabled}
        placeholder={personalityPlaceholder ?? uiText("collaboration.personalityPlaceholder")} value={value.personality}
        onChange={event => onChange({ personality: event.target.value })} /></label>
    {personalityAction}
    <label className="em-agent-rules flex flex-col"><span className={roleLabelClass}>{uiText("collaboration.mainRules")}</span>
      <textarea className={`${roleInputClass} em-content-input h-[17.5rem] min-h-16 resize-none`} disabled={disabled}
        placeholder={rulesPlaceholder ?? uiText("collaboration.instructionsPlaceholder")} value={value.rules}
        onChange={event => onChange({ rules: event.target.value })} /></label>
  </>;
}
