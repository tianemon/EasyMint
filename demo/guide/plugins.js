// Offline service fixture. The screen and selectors are the product components.
import pages from "./plugin-samples.json";
export function pluginSample(options={}){
 const installed=options.samples?JSON.parse(JSON.stringify(pages)):[];
 const tool=(name,title,description,mode="inherit")=>({name,title,description,mode,effective:"direct",enabled:true,parameters:{type:"object",properties:{text:{type:"string"}}}});
 const group=(id,title,source,tools)=>({id,title,source,tools,enabled:true,available:true,mode:"inherit"});
 const state={revision:0,generation:"demo",defaultMode:"direct",search:true,code:false,groups:[
 group("local","MiBo 自建","local",[{...tool("local_fn_unique_lines","按行去重","去除空行，保留第一次出现的内容。"),revision:2,versions:[2,1]}]),
 group("docs","文档助手","extension",[tool("read_summary","摘要提取","从文档中提取章节摘要。","deferred"),tool("word_count","字数统计","统计中文字符和英文单词。")]),
 group("builtin","内置工具","builtin",[tool("list_agents","会话池","查询可用的会话地址、名称和最近活动。","direct")])
 ]};
 const directory={protocol:1,revision:2,items:installed.map(({entry})=>entry)};
 if(installed.length){
   state.directory=directory;
   state.packageRevision=directory.revision;
   for(const {entry,tools} of installed){
     const {id,title,revision,version,installId}=entry;
     state.groups.push({...group(id,title,"package",tools),mode:"deferred",
       pack:{revision,version,installId,running:false,views:1,versions:[{version,revision,digest:entry.digest}]}});
   }
 }
 const settings=async request=>{
  const c=request?.change;
  if(c){
    const g=state.groups.find(g=>g.id===c.plugin);
    const row=g?.tools.find(t=>t.name===c.name);
    if(c.scope==="settings"){for(const k of ["search","code","defaultMode"])if(k in c)state[k]=c[k]}
    if(g&&g.id!=="builtin")for(const k of ["enabled","mode"])if(k in c)(row??g)[k]=c[k];
    if(c.scope==="remove")state.groups[0].tools=state.groups[0].tools.filter(t=>t.name!==c.name);
    if(c.scope==="rollback"){const t=state.groups[0].tools[0];t.versions.unshift(++t.revision)}
    if((c.mode??c.defaultMode)==="codemode")state.code=true;
    if((c.mode??c.defaultMode)==="deferred")state.search=true;
    if(g?.pack){
     const e=directory.items.find(v=>v.id===g.id);
     e.enabled=g.enabled;
     e.revision=g.pack.revision=state.packageRevision=++directory.revision;
     options.changed?.(directory);
    }
    state.revision++;
  }
  for(const g of state.groups)for(const t of g.tools){
    const m=t.mode!=="inherit"?t.mode:g.mode!=="inherit"?g.mode:state.defaultMode;
    t.effective=g.enabled&&t.enabled&&(m!=="deferred"||state.search)&&(m!=="codemode"||state.code)?m:"hidden";
  }
  return JSON.parse(JSON.stringify(state));
 };
 const runtime=async request=>{
   if(request.action==="directory")return directory;
   if(request.action==="admin"&&request.request.action==="logs")return {items:[]};
   const selected=installed.find(v=>v.entry.installId===request.ref?.installId);
   if(!selected?.entry.enabled||selected.entry.revision!==request.ref?.revision)throw Error("离线演示只支持清单整理和单位换算。");
   if(request.action==="page")return selected.page;
   const {operation,input}=request;
   const name="ext_list_kit_"+operation;
   if(request.action!=="invoke"||!selected.tools.some(t=>t.name===name&&t.enabled))throw Error("此操作已停用。");
   const list=input.text.split(/\r?\n/).filter(Boolean);
   if(operation==="count")return list.length;
   const items=[...new Set(list)];
   return {text:items.join("\n"),removed:list.length-items.length};
 };
 const frame=async html=>{
   const found=installed.find(v=>v.page.html===html);
   if(!found)throw Error("仅支持示例页面");
   return {url:"./plugin-"+found.entry.id+".html"};
 };
 return Object.assign(settings,{directory,runtime,frame,release:async ()=>{}});
}
