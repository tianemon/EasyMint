import { useState } from "react";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Check, Eye, EyeOff } from "lucide-react";
import { uiText, useUiLocale } from "../../lib/i18n";
import { Select } from "../Select";
import { ShowcasePreview } from "../new-project/ShowcasePreview";
import { createVisualSpec } from "@shared/visual-design/spec";

const sampleLabel = (key: string) => uiText("ui.gallery." + key);
const entries = [
  { day: "06.03", name: "travel", amount: 480, color: "#6383bf" },
  { day: "06.04", name: "stay", amount: 960, color: "#9e80bf" },
  { day: "06.05", name: "food", amount: 360, color: "#dc8441" },
  { day: "06.06", name: "other", amount: 120, color: "#8b9a64" },
];
const total = entries.reduce((sum, row) => sum + row.amount, 0);
const days = [0, 0, ...entries.map(row => row.amount), 0];

function CatalogSample() {
  const [styleId, pick] = useState("minimalism");
  const locale = useUiLocale();
  return <div className="dl-mini">
    <nav><b>{sampleLabel("collection")}</b>
      {["minimalism","editorial","flat"].map(key=>
        <button key={key} aria-pressed={styleId===key} onClick={()=>pick(key)}>
          {uiText("ui.ProjectFormTypes."+(key==="flat"?"flatDesign":key))}
        </button>)}
    </nav>
    <ShowcasePreview spec={createVisualSpec({styleId,locale})} device="web"/>
  </div>;
}

export function LibrarySample({ id }: { id: string }) {
  const [hidden, hide] = useState(false);
  const [curve, line] = useState(true);
  const [ascending, sort] = useState(false);
  const [selected, choose] = useState("travel");
  const [saved, save] = useState("");
  const locale = useUiLocale();
  if (id === "catalog") return <CatalogSample/>;
  const money = (n: number) => hidden ? "••••" : "¥" + n.toLocaleString(locale);
  const sorted = [...entries].sort((a,b)=>ascending ? a.amount-b.amount : b.amount-a.amount);
  return <div className="dl-sample">
    <article>
      <div className="dl-row"><small>{sampleLabel("sample")}</small>
        {id !== "controls" && <button aria-label={sampleLabel(hidden?"show":"hide")} onClick={()=>hide(!hidden)}>{hidden?<EyeOff size={17}/>:<Eye size={17}/>}</button>}
      </div>
      {id === "controls" ? <>
        <h3>{sampleLabel("choose")}</h3>
        <Select borderless block aria-label={sampleLabel("type")} options={entries.map(row=>({value:row.name,label:sampleLabel(row.name)}))}
          value={selected} onChange={key=>{choose(key);save("")}}/>
        <div className="dl-row">
          <button onClick={()=>{choose("travel");save("")}}>{sampleLabel("restore")}</button>
          <button className="dl-apply" onClick={()=>save(selected)}>{saved && <Check size={15}/>}{saved?sampleLabel(saved):sampleLabel("apply")}</button>
        </div>
      </> : <>
        <h3>{sampleLabel(id==="trend"?"week":id==="summary"?"net":"breakdown")}</h3>
        <div className="dl-row"><strong>{money(total)}</strong>
          {id==="trend" && <div className="dl-seg">
            <button aria-pressed={curve} onClick={()=>line(true)}>{sampleLabel("line")}</button>
            <button aria-pressed={!curve} onClick={()=>line(false)}>{sampleLabel("bars")}</button>
          </div>}
        </div>
        {id==="summary" && <>
          <div className="dl-row"><span>{sampleLabel("income")}　{money(8000)}</span><span>{sampleLabel("balance")}　{money(8000-total)}</span></div>
          <div className="dl-strip">{!hidden && sorted.map(row=><i key={row.name} style={{flex:row.amount,background:row.color}}/>)}</div>
          {sorted.map(row=><div className="dl-row" key={row.name}>
            <span><i style={{background:row.color}}/>{sampleLabel(row.name)}</span>
            <span>{hidden?"••":(row.amount/total*100).toFixed(1)+"%"}</span><b>{money(row.amount)}</b>
          </div>)}
        </>}
        {id==="breakdown" && <>
          <div className="dl-row"><span>{sampleLabel("time")}</span><span>{sampleLabel("type")}</span>
            <button aria-label={sampleLabel("sort")} onClick={()=>sort(!ascending)}>{sampleLabel("amount")}{ascending?<ArrowUpNarrowWide size={15}/>:<ArrowDownWideNarrow size={15}/>}</button>
          </div>
          {sorted.map(row=><div className="dl-row" key={row.name}>
            <span>{row.day}</span><span>{sampleLabel(row.name)}</span><b>{money(row.amount)}</b>
          </div>)}
        </>}
        {id==="trend" && <div className="dl-chart">
          <svg viewBox="0 0 360 156" aria-label={sampleLabel("week")}>
            {!hidden && curve && <polyline fill="none" stroke="#7388da" strokeWidth="3" strokeLinejoin="round"
              points={days.map((v,i)=>(i*50+30)+","+(128-v/10)).join(" ")}/>}
            {days.map((v,i)=><g key={i} transform={"translate("+(i*50+30)+" 0)"}>
              {!hidden && (curve ? <circle cy={128-v/10} r={4} fill="#7388da"/> :
                <rect x="-10" y={128-v/10} width="20" height={v/10} rx="7" fill="#7388da"/>)}
              {!hidden && v>0 && <text y={116-v/10}>{v}</text>}
              <text y="151">{i+1}</text>
            </g>)}
          </svg>
        </div>}
      </>}
    </article>
  </div>;
}
