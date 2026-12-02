import {MintBotControls} from "./MintBotControls";
import { useId, useState } from "react";
import { CollaborationSettings, MainChatSettings, type RoleFooterSlots } from "./ConversationSettings";
import { uiText, useUiLocale } from "../../lib/i18n";

/** Agent 设置：聊天对话与协作模式 */
export function AgentTab({onSavingChange, roleFooter}:{onSavingChange?:(saving:boolean)=>void; roleFooter?: RoleFooterSlots}={}): JSX.Element {
  useUiLocale();
  const sectionId = useId();
  const [tab, setTab] = useState<"chat" | "modes">("chat");
  const [saving,setSaving]=useState(false);
  const savingChanged=(value:boolean)=>{setSaving(value);onSavingChange?.(value);};
  return (
    <div className="space-y-3">
      <div className="flex justify-center px-6">
        <div className="inline-flex rounded-[var(--radius-lg)] overflow-hidden">
          {(["chat", "modes"] as const).map(value => <button key={value} type="button" aria-pressed={tab === value} disabled={saving}
            onClick={() => setTab(value)} className={`px-4 py-1.5 text-xs font-medium transition-colors ${tab === value
              ? "bg-[color-mix(in_oklab,var(--color-accent)_15%,transparent)] text-accent"
              : "text-text-secondary hover:bg-surface-hover"}`}>
            {uiText(value === "chat" ? "collaboration.chatSettings" : "collaboration.title")}
          </button>)}
        </div>
      </div>
      {tab === "chat" ? (
        <div className="space-y-5">
          <section aria-labelledby={sectionId + "-assistant"}>
            <h3 id={sectionId + "-assistant"} className="text-sm font-medium text-text-secondary mb-2">{uiText("collaboration.globalAssistant")}</h3>
            <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
              <MintBotControls />
            </div>
          </section>
          <section aria-labelledby={sectionId + "-development"}>
            <h3 id={sectionId + "-development"} className="text-sm font-medium text-text-secondary mb-2">{uiText("collaboration.developmentChat")}</h3>
            <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
              <MainChatSettings onSavingChange={savingChanged} roleFooter={roleFooter} />
            </div>
          </section>
        </div>
      ) : <CollaborationSettings />}
    </div>
  );
}
