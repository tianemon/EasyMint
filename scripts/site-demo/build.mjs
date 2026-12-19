import {execFileSync} from 'node:child_process';
import {cpSync,copyFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const repo=path.resolve(import.meta.dirname,'../..');
const dir=mkdtempSync(path.join(tmpdir(),'em-site-fixture-'));
const sources=['app/renderer','app/shared','resources/visual-design','app/main/services/chat-diagram-renderer.ts'];
const run=(cmd,args,options={})=>execFileSync(cmd,args,{cwd:repo,maxBuffer:160e6,...options});
const version=process.env.EM_SITE_RENDERER_REF||'v1.8.0';
run('git',['rev-parse','--verify',version+'^{commit}']);
try {
  run('tar',['-xf','-','-C',dir],{input:run('git',['archive',version,...sources])});
  // The demo pins the surrounding UI, but its actionable menus must match the desktop.
  const renderer='app/renderer/src/';
  copyFileSync(path.join(repo,'app/shared/chat-assets.ts'),path.join(dir,'app/shared/chat-assets.ts'));
  for(const file of ['components/toolbox/ToolboxPanel.tsx','components/chat-assets/AssetWorkspace.tsx','lib/chat-control-icons.ts']) {
    copyFileSync(path.join(repo,renderer,file),path.join(dir,renderer,file));
  }
  // The pinned chat uses SVG paths; only the current asset menu uses the React glyph.
  const glyph=path.join(dir,renderer,'lib/asset-glyph.ts');
  copyFileSync(path.join(repo,renderer,'lib/asset-glyph.ts'),path.join(dir,renderer,'lib/menu-glyph.ts'));
  const pinnedGlyph=readFileSync(glyph,'utf8');
  if(!pinnedGlyph.includes('export function AssetGlyph(')) writeFileSync(glyph,pinnedGlyph+'\nexport {AssetGlyph} from "./menu-glyph";\n');
  for(const locale of ['en','zh-CN']) {
    const file=`app/shared/i18n/locales/${locale}.json`;
    const catalog=JSON.parse(readFileSync(path.join(dir,file),'utf8'));
    const current=JSON.parse(readFileSync(path.join(repo,file),'utf8'));
    catalog['assets.internalBrowser']=current['assets.internalBrowser'];
    for(const key of Object.keys(catalog)) {
      if(!(key in current)&&!key.startsWith('mintbot.')&&!key.startsWith('ui.SessionStatsPopup.')) delete catalog[key];
    }
    writeFileSync(path.join(dir,file),JSON.stringify(catalog));
  }
  symlinkSync(path.join(repo,'node_modules'),path.join(dir,'node_modules'),'junction');
  for (const n of ['entry.tsx','index.html','bridge.js','data.js','workspace.tsx','showcases.tsx','voice-source.ts','demo.css','vite.config.mjs']) copyFileSync(path.join(import.meta.dirname,n),path.join(dir,n));
  const vendor=path.join(repo,'node_modules/vite/bin/vite.js');
  run(process.execPath,[vendor,'build','--config','vite.config.mjs'],{cwd:dir,stdio:'inherit'});
  const built=path.join(dir,'site-dist'), out=path.join(repo,'docs/demo');
  if(!existsSync(path.join(built,'index.html')))throw Error('No generated entry in site-dist');
  copyFileSync(path.join(import.meta.dirname,'example-board.html'),path.join(built,'example-board.html'));
  const home=readFileSync(path.join(repo,'docs/index.html'),'utf8');
  const references=Array.from(home.matchAll(/data-demo="([a-z]+)"[^>]*>.*?<span>([^<]+)<\/span><\/button>/g),([,id,title])=>[id,title,'']);
  references.push(['mibo','Mint 配置 MiBo · 云部署确认','setup'],['mibo','MiBo · 设备授权','devices'],['mibo','MiBo · 后台任务回报','task']);
  const href=(id,reference)=>id+(reference?'-'+reference:'');
  const params={pin:'note',assets:'files'};
  const gallery=readFileSync(path.join(import.meta.dirname,'reference.html'),'utf8')
    .replace('<!-- SAMPLE_NAV -->',references.map(([id,title,ref])=>`<a href="#${href(id,ref)}">${title}</a>`).join('\n'))
    .replace('<!-- SAMPLE_FRAMES -->',references.map(([id,title,ref])=>`<section id="${href(id,ref)}"><h2>${title}</h2><div class="reference-frame em-frame-fit"><iframe title="${title}" src="./index.html?scene=${id}&amp;reference=${ref||params[id]||'static'}" sandbox="allow-scripts allow-same-origin" loading="lazy" inert tabindex="-1"></iframe></div></section>`).join('\n'));
  writeFileSync(path.join(built,'reference.html'),gallery);
  mkdirSync(out,{recursive:true});
  cpSync(built,out,{recursive:true,force:true});
  const assets=path.join(out,'assets'); const expected=new Set(readdirSync(path.join(built,'assets')));
  for(const f of readdirSync(assets))if(!expected.has(f)&&/^[.\w-]+\.(?:js|css|mjs|ttf|woff2|png|webp|svg)$/.test(f))rmSync(path.join(assets,f));
  console.log('Built docs/demo from '+version);
} finally {rmSync(dir,{recursive:true,force:true});}
