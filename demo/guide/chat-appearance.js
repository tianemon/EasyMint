// Workbench-only fixture. Its images and switches never leave the current demo page.
export function chatAppearanceFixture(style) {
  let avatar={selected:"maid",variant:"svg",followAppearance:false};
  let desktop={enabled:false,style,alwaysOnTop:false,size:96};
  const avatars=new Set(),pets=new Set();
  function watch(list,fn){list.add(fn);return ()=>list.delete(fn);}
  function publish(list,value){for(const fn of list)fn(value);return value;}
  return {
    chatAvatar:{get:async()=>avatar,onChange:fn=>watch(avatars,fn),edit:async change=>{
      if(change.kind==="upload")avatar={...avatar,selected:"custom",variant:undefined,custom:change.image};
      if(change.kind==="select")avatar={...avatar,selected:change.selected,variant:change.variant};
      if(change.kind==="follow-variant")avatar={...avatar,followVariant:change.variant};
      if(change.kind==="follow")avatar={...avatar,followAppearance:change.enabled};
      return publish(avatars,avatar);
    }},
    desktopCompanion:{get:async()=>desktop,onChange:fn=>watch(pets,fn),set:async change=>{
      desktop={...desktop,...change};return publish(pets,desktop);
    }},
  };
}
