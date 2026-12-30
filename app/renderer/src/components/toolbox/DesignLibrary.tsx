import { useMemo, useState } from "react";
import { Check, Copy, Layers, Monitor, PanelLeft, RotateCcw, Search, Smartphone, X } from "lucide-react";
import catalog from "../../../../../resources/skills/ui-aesthetic/references/gallery.json";
import { availableStyleEffects, defaultStyleEffect, type StyleEffect } from "@shared/visual-design/appearance";
import { previewDevice } from "@shared/visual-design/presentation";
import { createVisualSpec } from "@shared/visual-design/spec";
import { sceneDefinition } from "@shared/visual-design/scene-contract";
import { uiText, useUiLocale } from "../../lib/i18n";
import { STYLE_PRESETS, type PreviewDevice } from "../new-project/style-presets";
import { ShowcasePreview } from "../new-project/ShowcasePreview";
import { PreviewViewport } from "../new-project/PreviewViewport";
import { Modal } from "../ui/Modal";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { LibrarySample } from "./LibrarySample";
import "../new-project/preview-chrome.css";
import "./design-library.css";

const groups = ["pages", "apps", "desktop", "components", "reports"];
const preset = (id: string) => STYLE_PRESETS.find(p => p.id === id);
const label = (key: string) => uiText("ui.gallery." + key);
const family = (id: string) => id === "porcelain" || id === "neumorphism";
const caption = (id: string) => preset(id)?.label ?? label(id);
const color = (id: string) => preset(id)?.artwork?.color ?? "var(--color-text-secondary)";

export default function DesignLibrary({ onClose }: { onClose: () => void }) {
  const locale = useUiLocale();
  const lang = locale === "en" ? 1 : 0;
  const [group, setGroup] = useState("all");
  const [query, search] = useState("");
  const [selected, choose] = useState("editorial");
  const [drawer, setDrawer] = useState(false);
  const [wide, setWide] = useState(false);
  const [version, reset] = useState(0);
  const [views, setViews] = useState<Record<string, {device?: PreviewDevice; effect?: StyleEffect}>>({});
  const [notice, notify] = useState("");
  const matches = catalog.filter(item => {
    if (group === "styles" ? !preset(item.id) : group !== "all" && !item.groups.includes(group)) return false;
    const terms = [item.id, caption(item.id), ...item.title, ...item.usage, item.keywords, ...item.groups.map(label)];
    return terms.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  const item = matches.find(row => row.id === selected) ?? matches[0];
  const id = item?.id ?? "";
  const native = !!preset(id);
  const device = views[id]?.device ?? previewDevice(id);
  const effect = views[id]?.effect ?? defaultStyleEffect(id);
  const effects = availableStyleEffects(id);
  const spec = useMemo(() => native ? createVisualSpec({ styleId: id, locale, effect }) : null, [id, locale, native, effect]);
  const update = (next: {device?: PreviewDevice; effect?: StyleEffect}) => {
    setViews(old => ({...old, [id]: {...old[id], ...next}}));
    notify("");
  };
  function select(key: string) {
    choose(key);
    setDrawer(false);
    notify("");
  }
  async function copy() {
    if (!item) return;
    const info = spec && sceneDefinition(id, locale);
    const body = [item.title[lang], caption(id), "ui-aesthetic / " + id, label(device === "mobile" ? "phone" : "web"),
      effects.length > 1 && uiText("catalog.effect." + id + "." + effect), item.usage[lang],
      info?.signature, info?.composition, info?.controls].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(body);
      notify("copied");
    } catch { notify("failed"); }
  }
  const nav = (group === "all" || group === "styles") ? groups : [group];
  return <Modal onClose={onClose} overlayClassName="dl-overlay" overlayClose="press-release">
    <section className="dl-library" data-wide={wide} data-drawer={drawer} role="dialog" aria-modal="true" aria-label={label("title")}>
      <aside className="dl-rail">
        <div className="dl-brand"><Layers size={19} />{label("title")}<span>{matches.length}</span>
          <button className="dl-dismiss" aria-label={uiText("common.close")} onClick={() => setDrawer(false)}><X size={16}/></button>
        </div>
        <label className="dl-search"><Search size={15}/><input value={query} placeholder={label("search")} aria-label={label("search")}
          onChange={e=>{search(e.target.value);notify("");}}/>
          {query && <button aria-label={label("clear")} onClick={()=>search("")}><X size={14}/></button>}
        </label>
        <div className="dl-filters">
          {["all","styles",...groups].map(key => <button key={key} aria-pressed={group===key} onClick={()=>{
            setGroup(key); notify("");
          }}>{label(key)}</button>)}
        </div>
        <div className="dl-scroll">
          {nav.map(key => {
            const rows = matches.filter(row => group === "all" || group === "styles" ? row.groups[0] === key : row.groups.includes(key));
            return !rows.length ? null : <section key={key}>
              <h3>{label(key)}</h3>
              {rows.map(row => <button key={row.id} aria-pressed={id===row.id} className="dl-entry" onClick={()=>select(row.id)}>
                <i style={{background: color(row.id)}}/><span>{row.title[lang]}</span><small>{caption(row.id)}</small>
              </button>)}
            </section>;
          })}
          {!item && <p>{label("empty")}</p>}
        </div>
      </aside>
      <div className="dl-main">
        <div className="dl-head">
          <button className="dl-open" title={label("more")} aria-label={label("more")} aria-expanded={drawer}
            onClick={()=>{setWide(false);setDrawer(!drawer)}}><PanelLeft size={17}/></button>
          {item && <div className="dl-heading"><h2>{item.title[lang]}</h2><small>{family(id) ? label("relief") : caption(id)}</small></div>}
          <div className="dl-tools">
            {item && <><div className="dl-seg" role="group" aria-label={label("device")}>
              {(["web","mobile"] as const).map(d=><button key={d} aria-pressed={device===d}
                aria-label={label(d==="web"?"web":"phone")} title={label(d==="web"?"web":"phone")}
                onClick={()=>update({device:d})}>{d==="web"?<Monitor size={16}/>:<Smartphone size={16}/>}</button>)}
            </div>
            <button title={label("reset")} aria-label={label("reset")} onClick={()=>reset(n=>n+1)}><RotateCcw size={16}/></button>
            <button className="dl-expand" title={label("more")} aria-label={label("more")} aria-pressed={!wide} onClick={()=>setWide(!wide)}><PanelLeft size={16}/></button>
            </>}
            <DialogCloseButton onClick={onClose}/>
          </div>
        </div>
        {item && <>
          <div className="dl-meta">
            <p>{item.usage[lang]}</p>
            {effects.length>1 && <div className="dl-seg">
              {effects.map(e=><button key={e} aria-pressed={effect===e} onClick={()=>update({effect:e})}>{uiText("catalog.effect."+id+"."+e)}</button>)}
            </div>}
          </div>
          <div className="dl-stage" data-device={device} key={id+version}>
            <PreviewViewport device={device} width={390} height={780}>
              {spec ? <ShowcasePreview spec={spec} device={device}/> : <LibrarySample id={id}/>}
            </PreviewViewport>
          </div>
          <footer className="dl-footer">
            <span>{family(id) ? label("relief") : item.groups.map(label).join(" · ")}</span>
            <button onClick={()=>void copy()}>{notice==="copied"?<Check size={15}/>:<Copy size={15}/>}<span aria-live="polite">{label(notice||"copy")}</span></button>
          </footer>
        </>}
      </div>
    </section>
  </Modal>;
}
