import {BrowserWindow,screen,type Point} from "electron";

/** Keep the desktop tray independently accessible, even if every workspace window is hidden. */
export function showDesktopTrayMenu(renderer:string,position:Point,labels:string[],run:(index:number)=>void,fallback:()=>void):()=>void {
  const page=new URL("companion-menu/tray.html",renderer);
  for(const label of labels)page.searchParams.append("item",label.slice(0,120));
  const point=position;
  const area=screen.getDisplayNearestPoint(point).workArea;
  const place=(at:number,size:number,min:number,length:number)=>Math.min(min+length-size,Math.max(min,at+size>min+length?at-size:at));
  // The hidden window is just a measuring surface on the destination monitor.
  const menu=new BrowserWindow({width:160,height:96,x:point.x,y:point.y,
    show:false,frame:false,transparent:true,backgroundColor:"#00000000",hasShadow:false,skipTaskbar:true,
    resizable:false,minimizable:false,maximizable:false,fullscreenable:false,alwaysOnTop:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"easymint-windows-tray-menu",zoomFactor:1}});
  const close=()=>{if(!menu.isDestroyed())menu.destroy();};
  const fail=()=>{if(menu.isDestroyed())return;close();fallback();};
  const wc=menu.webContents;
  wc.session.setPermissionCheckHandler(()=>false);
  wc.session.setPermissionRequestHandler((_w,_p,done)=>done(false));
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on("will-attach-webview",event=>event.preventDefault());
  wc.on("will-navigate",event=>{
    event.preventDefault();
    if(menu.isDestroyed()||wc.getURL()!==page.href||!event.isMainFrame)return;
    const index=labels.findIndex((_label,i)=>event.url===new URL("tray-action-"+i,page).href);
    if(index>=0){close();run(index);}
  });
  wc.on("before-input-event",(event,input)=>{
    if(input.type==="keyDown"&&input.key==="Escape"){event.preventDefault();close();}
  });
  wc.once("render-process-gone",fail);
  menu.once("blur",close);
  void menu.loadURL(page.href).then(async()=>{
    if(menu.isDestroyed())return;
    if(wc.getURL()!==page.href){fail();return;}
    const size=await wc.executeJavaScript(`(async()=>{
      await document.fonts.ready;
      const panel=document.querySelector("main");
      if(!panel?.children.length)return null;
      const original=panel.style.cssText;
      try{
        panel.style.width="max-content";
        panel.style.maxHeight="none";
        const bounds=panel.getBoundingClientRect();
        const css=getComputedStyle(panel);
        const horizontal=parseFloat(css.marginLeft)+parseFloat(css.marginRight);
        const vertical=parseFloat(css.marginTop)+parseFloat(css.marginBottom);
        const border=parseFloat(css.borderLeftWidth)+parseFloat(css.borderRightWidth);
        let scrollbar=0;
        if(bounds.height+vertical>${area.height}){
          panel.style.maxHeight=Math.max(1,${area.height}-vertical)+"px";
          scrollbar=Math.max(0,panel.offsetWidth-panel.clientWidth-border);
        }
        return {width:bounds.width+horizontal+scrollbar,height:bounds.height+vertical};
      }finally{panel.style.cssText=original;}
    })()`) as {width:number;height:number}|null;
    if(menu.isDestroyed())return;
    if(!size||!Number.isFinite(size.width)||!Number.isFinite(size.height)||size.width<=0||size.height<=0){fail();return;}
    const width=Math.min(area.width,Math.ceil(size.width));
    const height=Math.min(area.height,Math.ceil(size.height));
    menu.setBounds({width,height,x:place(point.x,width,area.x,area.width),y:place(point.y,height,area.y,area.height)});
    menu.show();
  }).catch(fail);
  return close;
}
