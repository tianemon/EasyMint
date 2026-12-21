// A picker item is not a conversation original until the user sends it. Keep the
// browser's immutable Blob snapshot instead of writing an upload for every cancelled draft.
import type { AttachItem } from "./chat-utils";
import { uploadExtension } from "../../../shared/chat-upload-types";

type Save = (name:string,data:Uint8Array)=>Promise<{path:string;dataUrl:string}>;
const pending=new WeakMap<AttachItem,{bytes:Blob;saved?:Promise<AttachItem>}>();
const mimes:Record<string,string>={png:"png",jpg:"jpeg",jpeg:"jpeg",gif:"gif",webp:"webp",bmp:"bmp",svg:"svg+xml"};

export async function preparePickerFile(file:File,kind:"image"|"doc"):Promise<AttachItem>{
  // Snapshot while the picker still grants access: moving the source before
  // Send must not invalidate an active draft. Blob storage dies with the draft.
  const type=kind==="image"?"image/"+mimes[uploadExtension(file.name)]:file.type;
  const bytes=await new Response(file.stream(),{headers:{"Content-Type":type}}).blob();
  let dataUrl:string|undefined;
  if(kind==="image"){
    const reader=new FileReader();
    dataUrl=await new Promise<string>((resolve,reject)=>{
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(reader.error??new Error("Cannot read attachment"));
      reader.readAsDataURL(bytes);
    });
  }
  const item:AttachItem={name:file.name,kind,path:"pending-upload:"+crypto.randomUUID(),dataUrl};
  pending.set(item,{bytes});
  return item;
}

export function hasPickerFiles(items:readonly AttachItem[]){return items.some(item=>pending.has(item));}

export async function materializePickerFiles(items:readonly AttachItem[],save:Save):Promise<AttachItem[]>{
  const result:AttachItem[]=[];
  for(const item of items){
    const entry=pending.get(item);
    if(!entry){ result.push(item);continue; }
    // Concurrent send/retry waits on the same copy; failure retains the draft.
    entry.saved??=entry.bytes.arrayBuffer().then(bytes=>save(item.name,new Uint8Array(bytes))).then(saved=>({
      ...item,path:saved.path,dataUrl:item.kind==="image"?saved.dataUrl:undefined,
    })).catch(error=>{entry.saved=undefined;throw error;});
    result.push(await entry.saved);
  }
  return result;
}
