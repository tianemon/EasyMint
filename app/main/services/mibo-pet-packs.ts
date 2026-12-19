import {randomUUID} from "node:crypto";
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync} from "node:fs";
import path from "node:path";
import {z} from "zod";
import type {PetStep} from "../../shared/mibo-pet";
import {legacyPack,packBytes,packRequest,petPack,validatePacks,type PackView} from "../../shared/mibo-pet-packs";
import {atomicWrite,lockConfigDirectory} from "./native-config-storage";

export const petPackName="mibo-pet-clips.json";
const registryName="mibo-pet-installed.json";
const list=z.array(petPack).max(32);
const registry=z.object({version:z.literal(1),revision:z.uuid(),active:list,previous:list.optional()}).strict();

// Only the two fixed app-owned names below are ever opened. A missing file is empty;
// a bad file is left untouched. Bound allocation and reject symlinks, devices and hardlinks.
function read(file:string,limit:number):unknown{
  const before=lstatSync(file,{throwIfNoEntry:false});
  if(!before)return undefined;
  if(!before.isFile()||before.nlink!==1||before.size>limit)throw Error("Invalid clip file");
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.ino!==before.ino||stat.dev!==before.dev||stat.size>limit)throw Error("Invalid clip file");
    const bytes=Buffer.alloc(stat.size+1);
    if(readSync(fd,bytes,0,bytes.length,0)!==stat.size)throw Error("Clip file changed");
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,stat.size)));
  }finally{closeSync(fd);}
}

function readState(base:string){
  const file=path.join(base,registryName);
  const original=read(path.join(base,petPackName),packBytes);
  const legacy=original===undefined?[]:legacyPack.parse(original).clips;
  const data=read(file,2*packBytes+256);
  const current=data===undefined?undefined:registry.parse(data);
  const active=current?.active??[],previous=current?.previous;
  const ids=legacy.map(c=>c.id);
  if(validatePacks(active,ids)||(previous&&validatePacks(previous,[])))throw Error("Invalid clip registry");
  const view:PackView={revision:current?.revision??"empty",active,legacy:ids,
    previous:previous?.map(({id,release})=>({id,release}))};
  return {file,view,previous,legacy};
}

export function managePetPacks(base:string,raw:unknown):PackView{
  const request=packRequest.parse(raw);
  if(request.kind==="list")return readState(base).view;
  const release=lockConfigDirectory(base);
  try{
    const {file,view,previous}=readState(base);
    if(view.revision!==request.revision)throw Error("动作包已更新，请刷新后重试");
    let active;
    if(request.kind==="undo"){
      if(!previous)throw Error("没有可撤销的更改");
      active=previous;
    }else if(request.kind==="remove"){
      active=view.active.filter(pack=>pack.id!==request.id);
      if(active.length===view.active.length)throw Error("动作包不存在");
    }else{
      const incoming=request.pack;
      const old=view.active.find(pack=>pack.id===incoming.id);
      if(old&&old.release>=incoming.release)throw Error("请使用更高版本的动作包");
      active=[...view.active.filter(pack=>pack.id!==incoming.id),incoming];
    }
    const conflict=validatePacks(active,view.legacy);
    if(conflict)throw Error(conflict==="duplicate"?"动作 ID 重复":"动作包超出容量");
    // A single same-directory rename commits both the change and one full undo point.
    // Never overwrite the user's independent legacy file.
    const next={version:1,revision:randomUUID(),active,previous:request.kind==="undo"?undefined:view.active};
    atomicWrite(file,JSON.stringify(next));
    return {...view,active,revision:next.revision,previous:next.previous?.map(({id,release})=>({id,release}))};
  }finally{release();}
}

export type PetMount={state:"empty"|"ready"|"invalid";clips:ReadonlyMap<string,PetStep[]>;current?:()=>boolean};
export async function loadPetMount(base:string):Promise<PetMount>{
  try{
    const {view,legacy}=readState(base);
    const clips=new Map([...legacy,...view.active.flatMap(pack=>pack.clips)].map(clip=>[clip.id,clip.steps]));
    return {state:clips.size?"ready":"empty",clips,current:()=>readState(base).view.revision===view.revision};
  }catch{
    return {state:"invalid",clips:new Map()};
  }
}
