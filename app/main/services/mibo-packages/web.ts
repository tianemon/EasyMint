import { packageBridge } from "../../../shared/mibo-package";
// The guest only knows its own command names. It gets no generic desktop or phone bridge.
// All RPC authority and request identifiers are assigned outside this frame.
const client = (project:boolean) => String.raw`(()=>{
 const channel='mibo.plugin.page.v1'
 let serial=0,ready,back
 const waiting=new Map(),listeners=new Set()
 const started=new Promise(resolve=>{ready=resolve})
 function send(v){ parent.postMessage({...v,channel},'*') }
 function el(tag,attrs,...kids){
   if(typeof tag==="function")return tag({...attrs,children:kids.flat(Infinity)})
   const e=tag==="fragment"?document.createDocumentFragment():document.createElement(tag)
   for(const [key,value] of Object.entries(attrs||{})){
     if(key.startsWith("on")&&typeof value==="function")e.addEventListener(key.slice(2).toLowerCase(),value)
     else if(key==="style"&&value&&typeof value==="object")Object.assign(e.style,value)
     else if(key==="className")e.setAttribute("class",value)
     else if(key==="ref"&&typeof value==="function")value(e)
     else if(key in e)e[key]=value
     else if(value!==false&&value!=null)e.setAttribute(key,String(value))
   }
   for(const child of kids.flat(Infinity))if(child!=null&&typeof child!=="boolean")e.append(child)
   return e
 }
 const api={ready:()=>started,call(operation,input={}){return started.then(()=>new Promise((resolve,reject)=>{
  const id=++serial;waiting.set(id,{resolve,reject});try{send({type:"call",operation,id,input})}catch(e){waiting.delete(id);reject(e)}
 }))},close:()=>send({type:"close"}),onBack(fn){back=fn},onChange(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
 ui:{el,Fragment:"fragment",mount(...items){document.getElementById("app").replaceChildren(...items)}}}
 Object.defineProperty(window,'mibo',{value:api})
${project?" Object.defineProperty(window,'em',{value:api})\n":""} addEventListener('message',async e=>{
   const v=e.data
   if(e.source!==parent||v?.channel!==channel)return
   if(v.type==="init"){
    api.context=v.context;api.online=v.online;api.locale=v.locale;api.dark=v.dark
    document.documentElement.style.colorScheme=v.dark?"dark":"light"
    document.documentElement.dataset.theme=v.dark?"dark":"light"
    ready(api);for(const f of listeners)f(api)
   }else if(v.type==="back"){
    let handled=false;try{handled=!!(await back?.())}finally{if(!handled)api.close()}
   }else if(v.type==="result"){
    const p=waiting.get(v.id)
    if(!p)return
    waiting.delete(v.id)
    if(v.error)p.reject(Error(v.error));else p.resolve(v.value)
   }
 })
 const hello=()=>send({type:"ready"})
 hello();addEventListener("DOMContentLoaded",hello,{once:true})
})()`;
export const guestPolicy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-src 'none'; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
export function pageHtml(body: string, style = "", script = "", project = false) {
  const boot = client(project).replace("mibo.plugin.page.v1", packageBridge);
  const head =
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="' +
    guestPolicy +
    '"><script>' +
    boot +
    "</script>";
  if (!script) {
    // Existing full pages retain their own styles, language and markup.
    const src = body.replace(/^\uFEFF/, "").replace(/^\s*<!doctype[^>]*>/i, "");
    return "<!doctype html>" + head + src;
  }
  const css = `
    html{font:15px/1.5 system-ui,sans-serif;color:CanvasText;background:Canvas}
    body{margin:16px}
    *{box-sizing:border-box}
    button,input,select,textarea{font:inherit;color:inherit;background:color-mix(in srgb,CanvasText 7%,Canvas);padding:9px 12px;border-radius:8px;border:none;max-width:100%}
    button:enabled{cursor:pointer}
    button:enabled:hover{background:color-mix(in srgb,CanvasText 12%,Canvas)}
    :where(button,input,select,textarea):focus-visible{outline:none;background:color-mix(in srgb,Highlight 16%,Canvas)}
    button:enabled:active{opacity:.74}
    @media(prefers-reduced-motion:no-preference){button,input,select,textarea{transition:background-color 120ms,opacity 85ms}}
  `;
  return (
    "<!doctype html>" +
    head +
    "<style>" +
    css +
    style.replace(/<\/style/gi, "<\\/style") +
    '</style><body><main id="app"></main><script>' +
    script.replace(/<\/script/gi, "<\\/script") +
    "</script></body>"
  );
}
