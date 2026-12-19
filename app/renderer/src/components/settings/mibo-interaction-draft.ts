import type {InteractionSettings} from "@shared/mibo-persona";

const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);

// Merge independent edits only. Collections such as selected traits are atomic.
// The host still checks the new revision on the retry.
export function mergeInteraction(base:InteractionSettings,mine:InteractionSettings,latest:InteractionSettings){
  let conflict=false;
  function merge(old:unknown,local:unknown,remote:unknown):unknown{
    if(equal(local,old))return remote;
    if(equal(remote,old)||equal(local,remote))return local;
    if(record(local)&&record(remote)&&(record(old)||old===undefined)){
      const keys=new Set([...Object.keys(local),...Object.keys(remote)]);
      return Object.fromEntries([...keys].map(key=>[key,merge(old?.[key],local[key],remote[key])]));
    }
    conflict=true;
    return local;
  }
  const settings=merge(base,mine,latest) as InteractionSettings;
  return {settings,conflict};
}
