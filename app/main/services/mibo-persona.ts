import {lstatSync,unlinkSync} from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {z} from "zod";
import {petAvatars,type PetAvatar} from "../../shared/mibo-pet";
import {allowsGrowth,characterAxes,characterParts,personalityModes,descriptionLimit,noteLimit,rapportLimit,traitIds} from "../../shared/mibo-character";
import {interactionHabits,refinementFields,type InteractionSnapshot} from "../../shared/mibo-persona";
import {atomicWrite,lockConfigDirectory,readText} from "./native-config-storage";
import {getResourcesDir} from "../utils/paths";
import { readMiBoPersonalizationReset } from "./mibo-personalization-reset";
import type {CharacterSettings} from "../../shared/mibo-character";
import type {InteractionSettings} from "../../shared/mibo-persona";

import {relationship} from "../../shared/mibo-relationship";
const fingerprint=(value:string)=>createHash("sha256").update(value).digest("hex");
const preference=z.enum(interactionHabits);
const unique=(values:string[])=>new Set(values).size===values.length;
const characterSchema=z.object({
  enabled:z.boolean(),growing:z.boolean(),description:z.string().max(descriptionLimit).optional(),baseOnly:z.boolean().optional(),
  mode:z.enum(personalityModes),
  simpleTraits:z.array(z.enum(traitIds)).max(traitIds.length).refine(unique).optional(),
  traits:z.array(z.enum(traitIds)).max(traitIds.length).refine(unique),
  rapport:z.string().max(rapportLimit).optional(),
  notes:z.partialRecord(z.enum(characterAxes),z.string().max(noteLimit))
    .refine(notes=>Object.values(notes).join("").length<=noteLimit),
  growthText:z.string().optional(),
  growthNotes:z.string().optional(),
}).strict();
const settings=z.object({
  characters:z.partialRecord(z.enum(petAvatars),characterSchema).optional(),
  privateName:z.string().trim().max(28).regex(/^[^\p{Cc}\p{Cf}]*$/u),
  habits:z.array(preference).max(interactionHabits.length).refine(values=>values.length===new Set(values).size),
}).strict();
export const previewRequest=z.union([
  z.object({mode:z.literal("trial").optional(),avatar:z.enum(petAvatars),settings,text:z.string().trim().min(1)}).strict(),
  z.object({mode:z.literal("refine"),convert:z.boolean().optional(),field:z.enum(refinementFields),text:z.string(),
    traits:characterSchema.shape.traits,limit:z.number().int().min(1).max(descriptionLimit),locale:z.string().max(24)}).strict()
    .refine(value=>!!value.text.trim()||value.traits.length>0)
    .refine(value=>value.field==="description"||value.limit<=1200),
]);

const manualSchema=characterSchema.omit({growthText:true,growthNotes:true}).extend({epoch:z.uuid()});
const preferences=settings.omit({characters:true}).extend({rules:z.string(),addressRevision:z.uuid().optional()});
const edit=z.discriminatedUnion("action",[
  z.object({action:z.literal("save"),revision:z.string(),settings}).strict(),
  z.object({action:z.enum(["undo","reset"]),revision:z.string()}).strict(),
]);
const hash=(value:unknown)=>fingerprint(JSON.stringify(value)??"absent");
const conflict=()=>new Error("相处设置已更新，请重新载入");
type Notice={id:string;avatar:PetAvatar;before:string;after:string;kind:"avatar"|"custom"|"growth"|"undo";areas:string[]};
const divider="\n\n<!-- mibo:notes -->\n# 成长札记\n\n";
function parseGrowth(text:string|null){
  if(text===null)return {epoch:"initial",portrait:"",notes:""};
  text=text.replaceAll("\r\n","\n");
  const header=/^<!-- epoch: ([a-f0-9-]+|initial) -->\n# 成长个性\n\n/u.exec(text);
  const parts=text.slice(header?.[0].length).split(divider);
  if(!header||parts.length!==2)throw new Error("成长文件格式无效，未覆盖原文");
  return {epoch:header[1]!,portrait:parts[0]!,notes:parts[1]!};
}
function growthDocument(epoch:string,portrait="",notes=""){
  if([portrait,notes].some(s=>s.includes("<!-- mibo:notes -->")))throw new Error("成长内容包含保留分隔符");
  return "<!-- epoch: "+epoch+" -->\n# 成长个性\n\n"+portrait+divider+notes;
}

// Prepare the entire save under the config lock before changing any file.
// Keep rollback data in memory only; private journals must not leave backup copies.
type Changes=Map<string,string|null>;
function commit<T>(changes:Changes,verify:()=>T):T{
  const originals=new Map([...changes.keys()].map(file=>[file,readText(file)]));
  const applied:string[]=[];
  const replace=(file:string,content:string|null)=>{
    if(content===null)unlinkSync(file);
    else atomicWrite(file,content);
  };
  try{
    for(const [file,content] of changes){
      if(originals.get(file)===content)continue;
      replace(file,content);
      applied.push(file);
    }
    return verify();
  }catch(error){
    const failures:unknown[]=[];
    for(const file of applied.reverse()){
      try{replace(file,originals.get(file)??null);}catch(reason){failures.push(reason);}
    }
    if(failures.length)throw new AggregateError([error,...failures],"保存失败，部分档案未能恢复");
    throw error;
  }
}

export function interactionStore(base:string,activeAvatar:()=>PetAvatar=()=>"maid",profileOwner?:()=>PetAvatar){
  const sourceFor=(avatar:PetAvatar)=>profileOwner?.()??avatar;
  const prefsFile=path.join(base,"preferences.json");
  const dir=(avatar:PetAvatar)=>path.join(base,"characters",z.enum(petAvatars).parse(avatar));
  const locked=<T>(fn:()=>T)=>{
    const unlock=lockConfigDirectory(base);
    try{return fn();}finally{unlock();}
  };
  const prefs=()=>preferences.parse(JSON.parse(readText(prefsFile)??'{"habits":[],"privateName":"","rules":""}'));
  const resetState=()=>readMiBoPersonalizationReset(base);
  const requireSettledReset=()=>{if(resetState()?.pending)throw new Error("MiBo 个性化重置尚未完成，请重试重置。");};
  const ruleRevision=(rules:string)=>hash([resetState()?.id??null,rules]);
  const rules=()=>{
    const {rules}=resetState()?.pending?{rules:""}:prefs();
    return {rules,revision:ruleRevision(rules)};
  };
  const saveRules=(raw:unknown)=>locked(()=>{
    const input=z.object({role:z.object({rules:z.string()}).strict().nullable(),revision:z.string()}).strict().parse(raw);
    requireSettledReset();
    const current=prefs();
    if(ruleRevision(current.rules)!==input.revision)throw conflict();
    const value=input.role?.rules??"";
    if(current.rules!==value)atomicWrite(prefsFile,JSON.stringify({...current,rules:value}));
    return rules();
  });
  function baseText(avatar:PetAvatar){
    const file=path.join(dir(avatar),"BASE.md");
    const body=readText(file)??readText(path.join(getResourcesDir(),"prompts","characters",avatar,"BASE.md"));
    if(!body?.trim())throw new Error("缺少形象基础人格 "+avatar);
    return body.trim();
  }
  function load(avatar:PetAvatar){
    const folder=dir(avatar);
    const raw=readText(path.join(folder,"personality.json"));
    const growth=parseGrowth(readText(path.join(folder,"GROWTH.md")));
    const manual=raw===null?undefined:manualSchema.parse(JSON.parse(raw));
    const {epoch="initial",...fields}=manual??{};
    const value=manual?characterSchema.parse({...fields,...(growth.portrait?{growthText:growth.portrait}:{}),...(growth.notes?{growthNotes:growth.notes}:{})}):undefined;
    const basis=baseText(avatar);
    const generation=hash([epoch,growth.epoch,value?.growing,characterParts(manualFields(value),basis)]);
    return {value,basis,epoch,growth,generation,revision:hash([generation,growth.portrait,growth.notes])};
  }
  type Loaded=ReturnType<typeof load>;
  function manualFields(item?:CharacterSettings){
    if(!item)return;
    const {growthText:_portrait,growthNotes:_notes,...rest}=item;
    return rest;
  }
  function stage(files:Changes,avatar:PetAvatar,old:Loaded,item:CharacterSettings|undefined,model=false){
    const folder=dir(avatar);
    if(!item){
      if(old.value){
        const journal=path.join(folder,"GROWTH.md");
        files.set(journal,null);
        files.set(path.join(folder,"personality.json"),null);
      }
      return;
    }
    const changed=old.growth.portrait!==(item?.growthText??"")||old.growth.notes!==(item?.growthNotes??"");
    const growth=changed?growthDocument(model?old.growth.epoch:randomUUID(),item?.growthText,item?.growthNotes):undefined;
    if(!model&&hash(manualFields(old.value))!==hash(manualFields(item))){
      const input=(c?:CharacterSettings)=>[c?.enabled,c?.mode,c?.baseOnly,c?.growing,characterParts(manualFields(c),old.basis)];
      const epoch=old.epoch!=="initial"&&hash(input(old.value))===hash(input(item))?old.epoch:randomUUID();
      const file=path.join(folder,"BASE.md");
      if(readText(file)===null)files.set(file,old.basis+"\n");
      files.set(path.join(folder,"personality.json"),JSON.stringify({...manualFields(item),epoch},null,2));
    }
    if(growth!==undefined)files.set(path.join(folder,"GROWTH.md"),growth);
  }
  // Only the current process holds an undo record. Never persist another copy of private notes.
  let undo:{revision:string;settings:InteractionSettings}|{avatar:PetAvatar;revision:string;prior:CharacterSettings}|undefined;
  let notice:Notice|undefined;
  function project(avatar:PetAvatar,row=load(sourceFor(avatar)),shared=prefs()){
    return relationship({...shared,characters:{[avatar]:row.value}},avatar,baseText(avatar));
  }
  const digest=(id:PetAvatar,plan:ReturnType<typeof project>)=>hash([id,plan.character,plan.summary]);
  function notify(before:ReturnType<typeof project>,after:ReturnType<typeof project>,kind:Notice["kind"],previous=activeAvatar()){
    const avatar=activeAvatar(),prior=digest(previous,before),next=digest(avatar,after);
    if(prior===next)return;
    const pending=notice?.after===prior?notice:undefined;
    const start=pending?.before??prior;
    const parts=(p:typeof before)=>new Map(p.parts.map(part=>[part.source,part.text]));
    const a=parts(before),b=parts(after);
    const areas=["description",...characterAxes,"growth","rapport"].filter(k=>a.get(k)!==b.get(k));
    notice=start===next?undefined:{id:randomUUID(),avatar,before:start,after:next,kind,areas:[...new Set([...(pending?.areas??[]),...areas])]};
  }
  function all(){
    const rows:Partial<Record<PetAvatar,Loaded>>={};
    for(const id of petAvatars){
      try{rows[id]=load(id);}catch{/* An unavailable profile is never treated as an empty one. */}
    }
    return rows;
  }
  const sharedFields=({habits,privateName}:InteractionSettings)=>({habits,privateName});
  function snapshot(rows=all(),shared=prefs()):InteractionSnapshot{
    const unavailable:PetAvatar[]=[];
    const bases={} as Record<PetAvatar,string>,characters:NonNullable<InteractionSettings["characters"]>={};
    const versions:Record<string,string>={shared:hash(sharedFields(shared)),reset:resetState()?.id??""};
    for(const id of petAvatars){
      const row=rows[id];
      if(!row){
        unavailable.push(id);
        versions[id]="unavailable";
        bases[id]="";
        continue;
      }
      bases[id]=row.basis;
      if(row.value)characters[id]=row.value;
      versions[id]=hash(row.value);
    }
    const revision=JSON.stringify(versions);
    const canUndo=!!undo&&("avatar" in undo?rows[undo.avatar]?.revision===undo.revision:undo.revision===revision);
    return {bases,unavailable,personalitySource:sourceFor(activeAvatar()),revision,settings:{...sharedFields(shared),characters},canUndo};
  }
  function save(raw:unknown){
    const request=edit.parse(raw);
    return locked(()=>{
      requireSettledReset();
      const rows=all(),shared=prefs(),current=snapshot(rows,shared);
      const versions=z.record(z.string(),z.string()).parse(JSON.parse(request.revision));
      if((versions.reset??"")!==(resetState()?.id??"")||
        request.action!=="save"&&current.revision!==request.revision)throw conflict();
      const previous=undo&&"avatar" in undo?
        {...current.settings,characters:{...current.settings.characters,[undo.avatar]:undo.prior}}:undo?.settings;
      const target:InteractionSettings|undefined=request.action==="save"?request.settings:
        request.action==="reset"?{habits:[],privateName:"",characters:{}}:previous;
      if(!target||request.action==="undo"&&!current.canUndo)throw conflict();
      // Compare scopes against the editor's original hashes. Untouched drafts never overwrite concurrent edits.
      function dirty(key:string,old:unknown,next:unknown){
        if(hash(next)===versions[key]||hash(old)===hash(next))return false;
        if(hash(old)!==versions[key])throw conflict();
        return true;
      }
      const id=activeAvatar(),source=sourceFor(id);
      const changeShared=dirty("shared",sharedFields(shared),sharedFields(target));
      const changes=petAvatars.filter(id=>{
        if(request.action==="save"&&(!target.characters||profileOwner&&!Object.hasOwn(target.characters,id)))return false;
        const next=target.characters?.[id];
        // Legacy clients may still edit the visible avatar or send a
        // partial document. Hidden archives are not save/reset targets.
        if(profileOwner && id!==source){
          if(next && dirty(id,rows[id]?.value,next))throw conflict();
          return false;
        }
        if(!rows[id]||versions[id]==="unavailable"){
          if(request.action==="reset"||next||(!rows[id]&&versions[id]!=="unavailable"))throw conflict();
          return false;
        }
        return dirty(id,rows[id].value,next);
      });
      if(!changes.length&&!changeShared)return current;
      const before=rows[source]?project(id,rows[source],shared):undefined;
      const files:Changes=new Map();
      for(const key of changes)stage(files,key,rows[key]!,target.characters?.[key]);
      if(changeShared)files.set(prefsFile,JSON.stringify({...shared,...sharedFields(target),addressRevision:target.privateName===shared.privateName?shared.addressRevision:randomUUID()}));
      const result=commit(files,()=>{
        const updated=all(),preferences=prefs();
        if(changes.some(key=>!updated[key]))throw new Error("无法读取刚保存的形象档案");
        const saved=snapshot(updated,preferences);
        if(before&&updated[source])notify(before,project(id,updated[source],preferences),request.action==="undo"?"undo":"custom");
        return saved;
      });
      if(current.settings.privateName!==result.settings.privateName)current.settings.privateName="";
      undo=request.action==="save"?{settings:current.settings,revision:result.revision}:undefined;
      return {...result,canUndo:!!undo};
    });
  }
  function effective(forAvatar?:PetAvatar){
    const avatar=forAvatar??activeAvatar();
    try{
      requireSettledReset();
      const row=load(sourceFor(avatar)),plan=project(avatar,row);
      return {...plan,avatar,revision:row.revision,epoch:row.generation,
        notice:!forAvatar&&notice?.avatar===avatar&&notice.after===digest(avatar,plan)?notice:undefined};
    }catch{
      // A broken optional profile must not enable writes or block normal conversation.
      const plan=relationship({habits:[],privateName:""},avatar,readText(path.join(getResourcesDir(),"prompts","characters",z.enum(petAvatars).parse(avatar),"BASE.md"))??"");
      return {...plan,avatar,revision:"",epoch:"",notice:undefined};
    }
  }
  function growth(avatar:PetAvatar,revision:string,allowed:()=>boolean,sourceEpoch?:string){
    const source=sourceFor(avatar),reset=resetState()?.id;
    function check(){
      requireSettledReset();
      const row=load(source);
      if(!allowed()||resetState()?.id!==reset||sourceFor(avatar)!==source||row.revision!==revision||(sourceEpoch===undefined?activeAvatar()!==avatar:row.generation!==sourceEpoch))
        throw new Error("当前形象、相处设置或管理权限已变化");
      if(!allowsGrowth(row.value))throw new Error("此形象未开启自由成长");
      return row;
    }
    return {
      read(){
        const {portrait,notes}=check().growth;
        return {portrait,notes};
      },
      context(){
        const row=check();
        const {character,summary}=project(avatar,{...row,value:manualFields(row.value)});
        return {avatar,character,summary,portrait:row.growth.portrait,notes:row.growth.notes};
      },
      update(change:{portrait?:string;notes?:string}){
        return locked(()=>{
          const row=check(),prior=row.growth;
          const portrait=change.portrait?.trim()??prior.portrait,notes=change.notes?.trim()??prior.notes;
          const portraitUpdated=portrait!==prior.portrait;
          const applied=portraitUpdated||notes!==prior.notes;
          if(!applied)return {applied,portraitUpdated};
          const next=characterSchema.parse({...row.value,growthText:portrait,growthNotes:notes});
          const before=project(avatar,row);
          const files:Changes=new Map();
          stage(files,source,row,next,true);
          const saved=commit(files,()=>{
            const updated=load(source);
            const current=activeAvatar();
            if(sourceFor(current)===source)notify(current===avatar?before:project(current,row),project(current,updated),"growth");
            return updated;
          });
          revision=saved.revision;
          undo={avatar:source,revision,prior:row.value!};
          return {applied,portraitUpdated};
        });
      }
    };
  }
  function resetFiles(){
    const files:Changes=new Map();
    const add=(file:string)=>{
      const stat=lstatSync(file,{throwIfNoEntry:false});
      if(!stat)return;
      if(!stat.isFile()||stat.nlink!==1)throw new Error("MiBo 个性化目录包含无效文件引用，已保留现有设置。");
      files.set(file,null);
    };
    const root=lstatSync(path.join(base,"characters"),{throwIfNoEntry:false});
    if(root&&!root.isDirectory())throw new Error("MiBo 形象目录已被重定向。");
    add(prefsFile);
    for(const avatar of petAvatars){
      const folder=dir(avatar),stat=lstatSync(folder,{throwIfNoEntry:false});
      if(!stat)continue;
      if(!stat.isDirectory())throw new Error("MiBo 形象目录已被重定向。");
      // BASE.md and every unrelated file remain untouched.
      for(const name of ["personality.json","GROWTH.md","GROWTH_REFLECTION.json"])add(path.join(folder,name));
    }
    return files;
  }
  return {rules,saveRules,baseText,get:()=>snapshot(),save,effective,growth,
    resetState,
    verifyResetTargets(){resetFiles();},
    clearAllPersonalization:()=>locked(()=>{
      commit(resetFiles(),()=>{
        if(resetFiles().size)throw new Error("未能核对 MiBo 个性化清理结果。");
      });
      undo=undefined;
      notice=undefined;
    }),
    activeRules(){try{requireSettledReset();return prefs().rules;}catch{return "";}},
    addressRevision(){try{requireSettledReset();return prefs().addressRevision??"initial";}catch{return undefined;}},
    privateAddress(){try{requireSettledReset();return prefs().privateName || undefined;}catch{return undefined;}},

    profileChanged({avatar}:{avatar:PetAvatar}){if(!resetState()?.pending)notify(project(avatar),project(activeAvatar()),"avatar",avatar);},
    acknowledge(id:string){if(notice?.id===id)notice=undefined;},
  };
}

export type InteractionStore=ReturnType<typeof interactionStore>;

export function personaCue({kind,areas}:Notice){
  const names:Record<string,string>={description:"整体个性",values:"看重的事",nature:"性格",relation:"相处态度",speech:"说话习惯",emotion:"情绪表达",growth:"成长人格",rapport:"默契"};
  const changed=areas?.map(id=>names[id]).filter(Boolean).join("、");
  const change={avatar:"用户切换了你的形象",growth:"你在长期相处中形成的个性有了变化",custom:"用户调整了你的相处方式",undo:"用户撤销了一次相处设置"}[kind];
  return "主机动态（仅本轮，非用户请求）："+change+(changed?"（"+changed+"）":"")+"，已按当前人格生效。"+
    "看当下气氛，可以用自己的口吻、一个小动作或俏皮的联想回应这点变化，也可以不提。"+
    "不打断正事，不索取安抚，不编造共同经历。称呼沿用用户已允许的方式。这不是新任务或授权。";
}
