import type {BrowserWindow} from "electron";
import {existsSync} from "node:fs";
import {createRequire} from "node:module";
import path from "node:path";
import {getResourcesDir} from "../utils/paths";

type NativeLayer={fit():void;release():void};
type Ffi={load(file:string):{func<T>(signature:string):T}};

function load() {
  const resources=getResourcesDir();
  const packaged=process.resourcesPath&&resources===process.resourcesPath;
  const stage=path.resolve(resources,"..","temp","runtime-resources","windows",process.arch);
  const dll=path.join(packaged?resources:path.join(stage,"mibo-backdrop"),"mibo-windows-backdrop.dll");
  if(!existsSync(dll))return;
  const sdk=createRequire(path.join(packaged?path.join(resources,"windows-mxc"):path.join(stage,"mxc-sdk"),"package.json"));
  const ffi=sdk("koffi") as Ffi;
  const module=ffi.load(dll);
  return {
    attach:module.func<(hwnd:number|bigint)=>object|null>("void * em_mibo_backdrop_attach(uintptr_t)"),
    fit:module.func<(handle:object)=>void>("void em_mibo_backdrop_fit(void *)"),
    release:module.func<(handle:object)=>void>("void em_mibo_backdrop_release(void *)"),
  };
}
let api:ReturnType<typeof load>;

export function createMiBoWindowsBackdrop(win:BrowserWindow):NativeLayer|undefined {
  if(process.platform!=="win32")return;
  try{
    const native=api??=load();
    if(!native)return;
    const raw=win.getNativeWindowHandle();
    let layer=native.attach(raw.length===8?raw.readBigUInt64LE():raw.readUInt32LE())??undefined;
    if(!layer)return;
    return {fit:()=>{if(layer)native.fit(layer);},release:()=>{if(layer){native.release(layer);layer=undefined;}}};
  }catch(error){
    console.warn("[MiBo] Native Windows backdrop unavailable:",error);
  }
}
