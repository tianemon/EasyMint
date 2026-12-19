// Standalone offline preview: intentionally never starts EasyMint, its store, a host or a model provider.
import {app,dialog} from "electron";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {petAvatars} from "../shared/mibo-pet";
import {MiBoDesktopCompanion} from "./services/mibo-desktop-companion";
import {mainUiI18n,t} from "./services/ui-language";

const home=mkdtempSync(path.join(tmpdir(),"mibo-pet-demo-"));
app.setPath("userData",home);
app.setPath("sessionData",home);
app.commandLine.appendSwitch("disable-background-networking");
const arg=process.argv.find(a=>a.startsWith("--avatar="))?.slice("--avatar=".length);
const avatar=petAvatars.find(id=>id===arg)??"maid";
let companion:MiBoDesktopCompanion|undefined;
app.on("window-all-closed",()=>app.quit());
app.on("before-quit",()=>companion?.beginQuit());
app.on("will-quit",()=>companion?.dispose());
app.on("quit",()=>{
  try{rmSync(home,{recursive:true,force:true});}catch{/* Chromium may still be releasing its cache on Windows. */}
});
void app.whenReady().then(async()=>{
  await mainUiI18n.changeLanguage(process.argv.includes("--en")?"en":"zh-CN");
  companion=new MiBoDesktopCompanion({
    renderer:pathToFileURL(path.resolve(__dirname,"../../renderer/dist/index.html")).href,
    demoHint:t("mintbot.pet.demoInteract"),
    demoThrow:process.argv.includes("--throw"),
    enabled:()=>true,
    read:()=>({enabled:true,pet3d:true,petModel:false,alwaysOnTop:true,size:160,style:avatar}),
    save:()=>{},
    open:async()=>{await dialog.showMessageBox({message:t("mintbot.pet.demo"),detail:t("mintbot.style."+avatar)});},
  });
  companion.refresh();
}).catch(error=>{console.error(error);app.quit();});
