import { lists } from "../mibo-packages/examples";

// Real, independently installable bundles. They are opt-in and contain no
// callbacks into Electron. The runner receives the bound project root.
export const projectLines = {
  ...lists,
  manifest: {
    ...lists.manifest,
    targets: ["easymint.project"],
    defaultEnabled: false,
    placements: lists.manifest.placements.map((p) => ({
      ...p,
      slot: p.slot === "mibo.features" ? "em.project" : p.slot.replace("mibo.", "em."),
    })),
  },
};
export const testKit = {
  manifest: {
    schema: 1,
    id: "test-kit",
    title: "Vitest",
    version: "1.0.0",
    targets: ["easymint.project"],
    defaultEnabled: false,
    operations: [
      {
        id: "failures",
        entry: "cases.js#failures",
        tool: {
          name: "ext_vitest_failures",
          title: "Vitest · 失败用例",
          description: "从项目根 vitest-results.json 获取失败用例数据引用。Vitest failed tests。",
        },
      },
      {
        id: "rerun",
        entry: "cases.js#rerun",
        input: {
          type: "object",
          properties: { caseIds: { type: "array", items: { type: "string" }, minItems: 1 } },
          required: ["caseIds"],
          additionalProperties: false,
        },
        tool: {
          name: "ext_vitest_rerun",
          title: "Vitest · 重跑",
          description: "在原项目重新执行所选 Vitest 失败用例，caseIds 来自同一批报告。",
        },
      },
    ],
    views: [{ id: "main", entry: "panel.html", operations: ["failures", "rerun"] }],
    commands: [{ id: "open", openView: "main" }],
    placements: [
      { slot: "em.project", command: "open", icon: "ListChecks" },
      { slot: "em.file.actions", command: "open", icon: "ListChecks" },
    ],
    components: [
      {
        id: "failures",
        version: "1.0.0",
        title: "失败用例",
        summary: "多选失败的测试用例并重跑或交给 Mint",
        aliases: ["测试", "重试", "失败", "重跑", "vitest"],
        entry: "picker.json",
        actions: { rerun: "rerun" },
        example: { type: "test-kit/failures@1", bind: { items: { ref: "<data.ref>" } } },
      },
    ],
    dataSources: [{ id: "failed", read: "failures", returns: "test.results@1" }],
    skills: [{ id: "testing", entry: "testing/SKILL.md" }],
  },
  files: {
    "testing/SKILL.md":
      "---\nname: vitest-results\ndescription: 生成结构化 Vitest 报告并复核所选用例\n---\n从项目目录用已有 Vitest 执行 vitest run --reporter=json --outputFile=vitest-results.json。已有报告可直接用。区分测试集加载失败和具体断言失败。按原批次引用展示选择器，核对实际执行数量。",
    "picker.json": JSON.stringify({
      type: "column",
      title: "Vitest",
      children: [
        { type: "checklist", id: "caseIds", groupBy: "detail", bind: { items: "items" } },
        {
          type: "row",
          children: [
            { type: "button", title: "重跑所选", action: "rerun" },
            { type: "button", title: "交给 Mint 分析", action: "submit" },
          ],
        },
      ],
    }),
    "panel.html": `<style>body{font:15px system-ui;padding:20px;margin:auto;max-width:760px}button,label{display:block;background:color-mix(in srgb,CanvasText 7%,Canvas);color:inherit;border:none;padding:10px 14px;margin:6px 0;border-radius:10px;cursor:pointer}button:hover,label:hover,:focus-visible{background:color-mix(in srgb,CanvasText 14%,Canvas);outline:none}pre{white-space:pre-wrap}input{accent-color:#288c67}</style>
      <h2>Vitest</h2><button id="load">读取 vitest-results.json</button><div id="rows"></div><button id="retry" disabled>重跑所选</button><pre id="out"></pre>
      <script>
      const get=id=>document.getElementById(id),rows=get("rows"),out=get("out"),retry=get("retry");
      get('load').onclick=async()=>{rows.replaceChildren();retry.disabled=true;out.textContent="";
        try{const list=await window.em.call('failures');
          for(const r of list){let l=document.createElement('label'),i=document.createElement('input');i.type='checkbox';i.value=r.id;l.append(i,' '+r.detail+' · '+r.label);rows.append(l)}
          if(!list.length)out.textContent="没有失败用例"
        }catch(e){out.textContent=e.message}};
      rows.onchange=()=>retry.disabled=!rows.querySelector(':checked');
      retry.onclick=async()=>{retry.disabled=true;out.textContent='运行中…';
        try{out.textContent=JSON.stringify(await window.em.call('rerun',{caseIds:Array.from(rows.querySelectorAll(':checked'),n=>n.value)}),null,2)}
        catch(e){out.textContent=e.message}finally{rows.onchange()}};
      </script>`,
    "cases.js": String.raw`
import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
function load(root){
  const file=path.join(root,"vitest-results.json");
  if(!fs.lstatSync(file).isFile())throw Error("请选择项目根目录中的普通报告文件");
  const body=fs.readFileSync(file,"utf8");
  const batch=createHash("sha256").update(body).digest("hex");
  const report=JSON.parse(body);
  const rows=[];
  for(const suite of report.testResults){
    const source=path.resolve(root,suite.name),rel=path.relative(root,source);
    if(rel.startsWith(".."+path.sep)||path.isAbsolute(rel)||rel.startsWith("-"))throw Error("测试路径与项目不匹配");
    for(const test of suite.assertionResults){
      if(test.status!=="failed")continue;
      const label=test.fullName;
      if(!label||suite.assertionResults.filter(a=>a.fullName===label).length!==1)throw Error("测试名称无法唯一定位");
      const id=createHash("sha256").update(JSON.stringify([batch,rel,label])).digest("hex");
      rows.push({id,label,detail:rel});
    }
  }
  if(!rows.length&&report.success===false)throw Error("报告未通过，缺少可单独重跑的失败用例");
  return rows;
}
export function failures(input,{projectRoot}){return load(projectRoot)}
export async function rerun({caseIds},{projectRoot:root,dataDir,signal,progress}){
 const all=load(root);
 const rows=all.filter(r=>caseIds.includes(r.id));
 if(!rows.length||rows.length!==caseIds.length)throw Error("测试批次已变化，请重新选择");
 const results=[];
 for(const rel of new Set(rows.map(r=>r.detail))){
   signal.throwIfAborted();
   const names=rows.filter(r=>r.detail===rel).map(r=>r.label);
   const target=fs.realpathSync(path.join(root,rel));
   if(!target.startsWith(fs.realpathSync(root)+path.sep))throw Error("测试文件已移出项目");
   const output=path.join(dataDir,randomUUID()+".json");
   const pattern="^(?:"+names.map(n=>n.replace(/[.*+?^$()|[\]{}\\]/g,"\\$&")).join("|")+")$";
   progress?.({file:rel,finished:results.length,total:rows.length});
   try{
     const code=await new Promise((resolve,reject)=>{
       const child=spawn(process.execPath,[path.join(root,"node_modules/vitest/vitest.mjs"),"run",target,"--testNamePattern",pattern,"--reporter=json","--outputFile",output],
        {cwd:root,signal,stdio:"ignore",windowsHide:true});
       child.once("error",reject);child.once("close",resolve);
     });
     if(!fs.existsSync(output))throw Error("未取得 Vitest 报告，请核对本地 Vitest 安装和配置");
     const report=JSON.parse(fs.readFileSync(output,"utf8"));
     const ran=report.testResults.flatMap(s=>s.assertionResults.filter(t=>["passed","failed"].includes(t.status)).map(t=>({file:s.name,name:t.fullName,status:t.status})));
     if(ran.length!==names.length||ran.some(t=>fs.realpathSync(path.resolve(root,t.file))!==target||!names.includes(t.name)))throw Error("实际执行范围与选择不一致，请核对本次运行");
     if(code!==0&&!ran.some(t=>t.status==="failed"))throw Error("测试进程异常退出，请检查环境");
     results.push(...ran);
   }finally{fs.rmSync(output,{force:true})}
 }
 return {total:results.length,results};
}
`,
  },
};
