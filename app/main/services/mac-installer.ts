// Each swap owns a private, same-volume staging directory. Never reuse ".new" / ".bak":
// those may be a prior installation's only recoverable copy.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
const manifest="install.json", ownerFile=".easymint-owner";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function isMacInstallWorkName(name:string){
  return name.startsWith("install-")&&uuid.test(name.slice(8));
}
const dir=(file:string)=>fs.lstatSync(file,{throwIfNoEntry:false})?.isDirectory()===true;
function small(file:string){
  const s=fs.lstatSync(file,{throwIfNoEntry:false});
  return s?.isFile() && s.size<=8192 ? fs.readFileSync(file,"utf8") : undefined;
}
function stageFor(app:string,id:string){return path.join(path.dirname(app),`.${path.basename(app)}.install-${id}`);}
function quote(s:string){return "'"+s.replace(/'/g,"'\\''")+"'";}
export function prepareMacInstall(root:string,app:string,zip:string,version:string){
  if(!path.isAbsolute(app)||!app.endsWith(".app")||!dir(app)||!/^\d+\.\d+\.\d+$/u.test(version))throw new Error("Invalid application bundle");
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(!dir(root))throw new Error("Unsafe updater cache");
  const id=randomUUID(), work=path.join(root,"install-"+id), stage=stageFor(app,id);
  fs.mkdirSync(work,{mode:0o700});
  const script=path.join(work,"install.sh");
  try {
    fs.writeFileSync(path.join(work,manifest),JSON.stringify({app,version,id}),{flag:"wx",mode:0o600});
    fs.writeFileSync(script,[
      "#!/bin/bash","set -eu","umask 077",
      `APP=${quote(app)}`,`ZIP=${quote(zip)}`,`STAGE=${quote(stage)}`,`WORK=${quote(work)}`,`VER=${quote(version)}`,`ID=${quote(id)}`,
      'exec >>"$WORK/install.log" 2>&1','printf "%s" "$$" > "$WORK/pid"',
      // Only remove our private scratch. After moving the old app, preserve it until confirmed startup.
      'cleanup(){ rm -rf "$WORK/extract"; if [ "${own:-0}" = 1 ] && [ ! -e "$STAGE/previous.app" ] && [ ! -e "$STAGE/swapped" ]; then rm -rf "$STAGE"; fi; }',
      'trap cleanup EXIT','sleep 4','mkdir -m 700 "$STAGE"','own=1','printf "%s" "$ID" > "$STAGE/.easymint-owner"',
      'mkdir "$WORK/extract"','ditto -xk "$ZIP" "$WORK/extract"','NEW="$STAGE/next.app"',
      'ditto "$WORK/extract/EasyMint.app" "$NEW"','rm -rf "$WORK/extract"',
      'PLIST=Contents/Info.plist','PB=/usr/libexec/PlistBuddy',
      'BUNDLE_ID="$("$PB" -c "Print CFBundleIdentifier" "$APP/$PLIST")"',
      '[ -n "$BUNDLE_ID" ] && [ "$("$PB" -c "Print CFBundleIdentifier" "$NEW/$PLIST")" = "$BUNDLE_ID" ] || exit 1',
      '[ "$("$PB" -c "Print CFBundleShortVersionString" "$NEW/$PLIST")" = "$VER" ] || exit 1',
      'mv "$APP" "$STAGE/previous.app"',
      'if ! mv "$NEW" "$APP"; then mv "$STAGE/previous.app" "$APP"; open "$APP"; exit 1; fi',
      'printf "%s" "$ID" > "$STAGE/swapped"',
      'if open "$APP"; then exit 0; fi',
      // Launch request failed: restore the original if possible, otherwise leave all recovery pieces.
      'mv "$APP" "$STAGE/failed.app" && mv "$STAGE/previous.app" "$APP" && { rm -f "$STAGE/swapped"; open "$APP"; }',
      'exit 1',
    ].join("\n"),{flag:"wx",mode:0o700});
    return {script,work};
  } catch(e){fs.rmSync(work,{recursive:true,force:true});throw e;}
}
function shellHasExited(work:string){
  const pid=small(path.join(work,"pid"));
  if(pid===undefined)return !fs.lstatSync(path.join(work,"pid"),{throwIfNoEntry:false});
  if(!/^[1-9]\d{0,8}$/u.test(pid))return false;
  try {process.kill(Number(pid),0);return false;}catch(e){return (e as NodeJS.ErrnoException).code==="ESRCH";}
}
export async function finishMacInstalls(root:string,app:string,running:string,now=Date.now()){
  if(!dir(root)||!dir(app))return;
  for(const name of fs.readdirSync(root)){
    const id=name.slice(8);
    if(!isMacInstallWorkName(name))continue;
    const work=path.join(root,name),stage=stageFor(app,id);
    try{
      if(!dir(work))continue;
      const data=JSON.parse(small(path.join(work,manifest))??"null");
      if(data?.app!==app || data.id!==id || typeof data.version!=="string")continue;
      // Shell records the swap before opening the target app. Confirmation comes from that running version.
      if(dir(stage) && data.version===running && small(path.join(stage,ownerFile))===id &&
        small(path.join(stage,"swapped"))===id && dir(path.join(stage,"previous.app"))){
        await fs.promises.rm(stage,{recursive:true});await fs.promises.rm(work,{recursive:true});
      } else if(now-fs.statSync(work).mtimeMs>7*86400_000 && shellHasExited(work)) {
        // Retire a proven dead pre-swap extraction only. Preserve any rollback / ambiguous stage indefinitely.
        const stageStat=fs.lstatSync(stage,{throwIfNoEntry:false});
        if(stageStat){
          if(!stageStat.isDirectory() || small(path.join(stage,ownerFile))!==id ||
            !fs.readdirSync(stage).every(entry=>entry===ownerFile||entry==="next.app"))continue;
          await fs.promises.rm(stage,{recursive:true});
        }
        await fs.promises.rm(work,{recursive:true});
      }
    }catch{ /* An interrupted operation or unreadable ownership proof is preserved for recovery. */ }
  }
}
