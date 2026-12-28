// Reusable, self-contained examples. Imported by tests and SDK samples, never loaded into the prompt.
export const lists = {
  manifest: {
    schema: 1,
    id: "list-kit",
    version: "1.0.0",
    title: "清单整理",
    targets: ["mibo.personal"],
    operations: [
      {
        id: "unique",
        entry: "host/lines.ts#unique",
        input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        tool: { name: "ext_list_kit_unique", title: "清单去重", description: "按行去重，保留顺序。unique lines" },
      },
      {
        id: "count",
        entry: "host/lines.ts#count",
        input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        tool: { name: "ext_list_kit_count", description: "统计非空行数。countlines" },
      },
    ],
    views: [{ id: "main", entry: "ui/index.tsx", operations: ["unique", "count"] }],
    commands: [{ id: "open", openView: "main" }],
    placements: [
      { slot: "mibo.features", command: "open", icon: "ListChecks" },
      { slot: "mibo.composer.actions", command: "open", icon: "ListChecks" },
      { slot: "mibo.message.actions", command: "open", icon: "ListChecks" },
    ],
    skills: [{ id: "lines", entry: "skills/lines/SKILL.md" }],
    tests: [{ operation: "unique", input: { text: "a\nb\na" }, expected: { text: "a\nb", removed: 1 } }],
  },
  files: {
    "host/split.ts": "export const split = (v:string)=>v.split(/\\r?\\n/).filter(Boolean);",
    "host/lines.ts":
      'import {split} from "./split"; export function unique({text}:{text:string}){const all=split(text),rows=Array.from(new Set(all)); return {text:rows.join("\\n"),removed:all.length-rows.length}}; export function count({text}){return split(text).length}',
    "ui/index.tsx": `import "./style.css"
mibo.ready().then(({context})=>{
 const field=<textarea rows={6} aria-label="待整理的清单" placeholder="每行一项" value={context.text||""}/>
 const output=<output aria-live="polite"/>
 const result=<pre/>
 async function run(op){
  try{
   const r=await mibo.call(op,{text:field.value})
   if(op==="unique"){result.textContent=r.text;output.textContent="已移除 "+r.removed+" 行"}
   else{output.textContent="共 "+r+" 行";result.textContent=""}
  }catch(e){output.textContent=e.message}
 }
 mibo.ui.mount(<section><h2>清单整理</h2><p>每行一项，去重后保留第一次出现的顺序。</p>
  {field}<div><button onClick={()=>run("unique")}>去重</button><button onClick={()=>run("count")}>计数</button></div>{output}{result}</section>)
})`,
    "ui/style.css":
      "section{max-width:600px;margin:24px auto;padding:0 8px}h2{font-size:1.25rem;margin:0}p{margin:6px 0 16px;opacity:.74}textarea{display:block;width:100%;resize:vertical}div{display:flex;gap:8px;margin:16px 0}button:first-child{background:#26685b;color:white}button:first-child:is(:hover,:focus-visible){background:#1e554b}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}",
    "skills/lines/SKILL.md": "---\nname: 名单整理\ndescription: 名单清理经验\n---\n保留首次出现的顺序。",
    "skills/lines/references/example.md": "A B A → A B",
  },
};
export const units = {
  manifest: {
    schema: 1,
    id: "units",
    version: "1.0.0",
    title: "单位换算",
    targets: ["mibo.personal"],
    views: [{ id: "main", entry: "ui.html", offline: true, dialog: true }],
    commands: [{ id: "open", openView: "main" }],
    placements: [
      { slot: "mibo.features", command: "open", icon: "Calculator" },
      { slot: "mibo.settings", command: "open", icon: "Calculator" },
    ],
  },
  files: {
    "ui.html":
      '<style>body{font:16px/1.6 system-ui;color:CanvasText;background:Canvas;margin:24px}h2{font-size:1.2rem}input{width:100%;box-sizing:border-box;padding:12px;background:color-mix(in srgb,CanvasText 7%,Canvas);color:inherit;border:0;border-radius:8px;font:inherit}output{font-size:1.75rem}input:focus-visible{outline:none;background:color-mix(in srgb,Highlight 14%,Canvas)}</style><h2>厘米换算</h2><label>厘米 <input type="number" inputmode="decimal" oninput="document.getElementById(\'result\').value=this.value/100"></label><p><output id="result">0</output> 米</p>',
  },
};
