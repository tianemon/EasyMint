import { Select, type SelectOption } from "../Select";
import { uiText } from "../../lib/i18n";

const brands: Record<string, string> = {
  openai: "OpenAI",
  google: "Google",
  qwen: "Qwen",
  "bytedance-seed": "ByteDance",
  "black-forest-labs": "Black Forest Labs",
  "x-ai": "xAI",
};
export function ImageModelPicker({
  ids,
  value,
  onChange,
  manual = false,
  disabled = false,
  label = uiText("pi.endpointModel"),
}: {
  ids: string[];
  value: string;
  onChange: (id: string) => void;
  manual?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const groups = new Map<string, SelectOption[]>();
  for (const id of ids) {
    const vendor = id.includes("/") ? id.split("/")[0]! : "";
    const group = brands[vendor] ?? vendor;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({value:id, label:id, group, menuLabel:id.slice(id.indexOf("/")+1)});
  }
  return (
    <Select
      block
      borderless
      aria-label={label}
      placeholder={value || label}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[...groups.values()].flat()}
      search={{
        placeholder: uiText(manual ? "pi.imageSearchCustom" : "pi.imageSearch"),
        empty: uiText("pi.noImageModel"),
        customLabel: manual ? uiText("pi.useId") : undefined,
      }}
    />
  );
}
