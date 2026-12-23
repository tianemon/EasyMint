import { Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import type { ImagePrompt } from "@shared/native-ai";
import { uiText } from "../../lib/i18n";

export function ImagePromptList({
  prompts,
  disabled,
  save,
}: {
  prompts: ImagePrompt[];
  disabled: boolean;
  save: (next: ImagePrompt[]) => Promise<void>;
}) {
  const original = useRef<ImagePrompt | undefined>(undefined);
  const [draft, setDraft] = useState<ImagePrompt>();
  const [deleting, setDeleting] = useState<string>();
  const [error, setError] = useState("");
  const reset = () => {
    original.current = undefined;
    setDraft(undefined);
    setDeleting(undefined);
    setError("");
  };
  const persist = async (items: ImagePrompt[]) => {
    setError("");
    try {
      if (
        original.current &&
        JSON.stringify(prompts.find((p) => p.id === original.current?.id)) !== JSON.stringify(original.current)
      ) {
        throw new Error(uiText("pi.settingsConflict"));
      }
      await save(items);
      reset();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const button = "p-1.5 rounded-md hover:bg-surface-hover disabled:opacity-50 focus-visible:bg-surface-hover";
  const locked = disabled || !!draft || !!deleting;
  return (
    <section className="space-y-2 pt-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-text-primary">{uiText("pi.imagePrompts")}</h3>
        <button
          type="button"
          className="settings-action settings-action--compact"
          disabled={locked}
          onClick={() => setDraft({ id: crypto.randomUUID(), title: "", prompt: "" })}
        >
          <Plus size={14} />
          {uiText("pi.imagePromptAdd")}
        </button>
      </div>
      {prompts.map((item) => {
        const label = uiText(item.isDefault ? "pi.imagePromptClear" : "pi.imagePromptDefault");
        return (
          <div key={item.id} className="flex items-center gap-1 text-text-secondary">
            <span className="flex-1 min-w-0 truncate text-sm text-text-primary" data-em-tooltip={item.title}>
              {item.title}
            </span>
            {deleting === item.id ? (
              <>
                <button
                  type="button"
                  className="settings-action settings-action--compact"
                  disabled={disabled}
                  onClick={reset}
                >
                  {uiText("common.cancel")}
                </button>
                <button
                  type="button"
                  className="settings-action settings-action--compact"
                  data-tone="danger"
                  disabled={disabled}
                  onClick={() => void persist(prompts.filter((p) => p.id !== item.id))}
                >
                  {uiText("pi.imagePromptDelete")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={button + (item.isDefault ? " text-accent" : "")}
                  aria-label={label + " · " + item.title}
                  aria-pressed={!!item.isDefault}
                  data-em-tooltip={label}
                  disabled={locked}
                  onClick={() =>
                    void persist(prompts.map((p) => ({ ...p, isDefault: p.id === item.id && !item.isDefault })))
                  }
                >
                  <Star size={15} fill={item.isDefault ? "currentColor" : "none"} />
                </button>
                <button
                  type="button"
                  className={button}
                  aria-label={uiText("menu.edit") + " · " + item.title}
                  data-em-tooltip={uiText("menu.edit")}
                  disabled={locked}
                  onClick={() => {
                    original.current = item;
                    setDraft(item);
                  }}
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  className={button + " hover:text-danger"}
                  aria-label={uiText("ui.AgentTemplateSettings.delete") + " · " + item.title}
                  data-em-tooltip={uiText("ui.AgentTemplateSettings.delete")}
                  disabled={locked}
                  onClick={() => setDeleting(item.id)}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </div>
        );
      })}
      {draft && (
        <div className="space-y-2">
          <input
            autoFocus
            className="em-input w-full px-3 py-2 text-sm"
            aria-label={uiText("pi.imagePromptTitle")}
            placeholder={uiText("pi.imagePromptTitle")}
            disabled={disabled}
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <textarea
            className="em-input w-full resize-y px-3 py-2 text-sm"
            rows={5}
            aria-label={uiText("pi.imagePromptText")}
            placeholder={uiText("pi.imagePromptText")}
            disabled={disabled}
            value={draft.prompt}
            onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
          />
          <div className="flex justify-end gap-2">
            <button type="button" className="settings-action" disabled={disabled} onClick={reset}>
              {uiText("common.cancel")}
            </button>
            <button
              type="button"
              className="settings-action btn-accent"
              disabled={disabled || !draft.title.trim() || !draft.prompt.trim()}
              onClick={() =>
                void persist(
                  prompts.some((p) => p.id === draft.id)
                    ? prompts.map((p) => (p.id === draft.id ? draft : p))
                    : [...prompts, draft],
                )
              }
            >
              {uiText("ui.AgentTemplateSettings.save")}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
