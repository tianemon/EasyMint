import type {CompanionBubbleAPI} from "@shared/mibo-desktop-companion";
import {chatSendPath} from "./lib/chat-control-icons";
import {renderMarkdownPreview} from "./lib/markdown-preview";
import "./mibo-result.css";

export async function mountResult(api:CompanionBubbleAPI,doc:Document){
  const copy=await api.read();
  doc.documentElement.dataset.platform=copy.platform;
  doc.documentElement.toggleAttribute("data-native-material",copy.nativeMaterial===true);
  doc.getElementById("body")!.replaceChildren(...Array.from(renderMarkdownPreview(copy.body).childNodes));
  doc.getElementById("name")!.textContent=copy.title;
  const close=doc.querySelector<HTMLButtonElement>("#dismiss")!,send=doc.querySelector<HTMLButtonElement>("#send")!;
  send.querySelector("path")!.setAttribute("d",chatSendPath);
  const form=doc.querySelector("form")!,field=doc.querySelector<HTMLInputElement>("#reply")!,error=doc.querySelector("small")!;
  close.setAttribute("aria-label",copy.dismiss);close.title=copy.dismiss;send.setAttribute("aria-label",copy.send);send.title=copy.send;
  field.placeholder=copy.reply;field.setAttribute("aria-label",copy.reply);
  close.onclick=()=>void api.dismiss();
  doc.addEventListener("keydown",e=>{if(e.key==="Escape"&&!e.isComposing)void api.dismiss();});
  let pending=false;
  field.addEventListener("input",()=>{send.disabled=pending||!field.value.trim();error.hidden=true;});
  form.onsubmit=async event=>{
    event.preventDefault();
    if(pending||!field.value.trim())return;
    pending=true;send.disabled=true;field.readOnly=true;error.hidden=true;
    try{if(await api.reply(field.value))return;}catch{/* Window may have closed or the target gone away. */}
    pending=false;field.readOnly=false;send.disabled=!field.value.trim();
    error.textContent=copy.error;error.hidden=false;
  };
}
const bridge=(window as Window&{companionResult?:CompanionBubbleAPI}).companionResult;
if(bridge)void mountResult(bridge,document).catch(()=>{}); // A revoked notice has no content to restore.
