import {EventEmitter} from "node:events";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const mock=vi.hoisted(()=>({
  windows:[] as Array<{showInactive:ReturnType<typeof vi.fn>;isDestroyed:()=>boolean;emit:(name:string)=>void;webContents:object;options:object;setBackgroundMaterial:ReturnType<typeof vi.fn>}>,
  backdrop:vi.fn<()=>{fit():void;release():void}|undefined>(),
  handlers:new Map<string,(...args:unknown[])=>unknown>(),
}));
vi.mock("electron",()=>({
  BrowserWindow:class FakeWindow extends EventEmitter {
    private destroyed=false;
    webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler:vi.fn()});
    showInactive=vi.fn();
    setBackgroundMaterial=vi.fn();
    constructor(readonly options:object){super();mock.windows.push(this);}
    loadURL=vi.fn(async()=>{});
    setAlwaysOnTop=vi.fn();
    isDestroyed=()=>this.destroyed;
    destroy(){this.destroyed=true;this.emit("closed");}
  },
  ipcMain:{handle:mock.handlers.set.bind(mock.handlers),removeHandler:mock.handlers.delete.bind(mock.handlers)},
  screen:{getDisplayMatching:()=>({workArea:{x:0,y:0,width:1000,height:800}})},
}));
vi.mock("./mibo-windows-backdrop",()=>({createMiBoWindowsBackdrop:mock.backdrop}));
import {CompanionBubble} from "./mibo-companion-bubble";
type Opts=ConstructorParameters<typeof CompanionBubble>[0];
const anchor={getBounds:()=>({x:400,y:400,width:100,height:100}),isDestroyed:()=>false} as ReturnType<Opts["anchor"]>;
const notice=()=>({text:"测试结果",reply:vi.fn(async()=>{})});
describe("MiBo 桌面通知窗口自动收起",()=>{
  let bubble:CompanionBubble;
  beforeEach(()=>{
    vi.useFakeTimers();mock.windows.length=0;mock.backdrop.mockReset();
    bubble=new CompanionBubble({renderer:"http://localhost:5173/index.html",anchor:()=>anchor,enabled:()=>true,preview:()=>true,onTop:()=>true,viewing:()=>false});
  });
  afterEach(()=>{bubble.dispose();vi.useRealTimers();});
  it("Windows 气泡保留逐像素透明，不启用矩形原生背景层",()=>{
    const platform=Object.getOwnPropertyDescriptor(process,"platform")!;
    try{
      Object.defineProperty(process,"platform",{...platform,value:"win32"});
      bubble.receive(notice());
      expect(mock.windows[0].options).toMatchObject({transparent:true,frame:false,backgroundColor:"#00000000"});
      expect(mock.windows[0].options).not.toHaveProperty("backgroundMaterial");
      expect(mock.windows[0].setBackgroundMaterial).not.toHaveBeenCalled();
      bubble.clear();
      Object.defineProperty(process,"platform",{...platform,value:"darwin"});
      bubble.receive(notice());
      expect(mock.windows[1].options).toMatchObject({visualEffectState:"active",roundedCorners:true});
    }finally{Object.defineProperty(process,"platform",platform);}
  });
  it("Windows 模糊在页面读取材质前就绪，显示和缩放时对齐，关闭时释放",async()=>{
    const platform=Object.getOwnPropertyDescriptor(process,"platform")!;
    try{
      Object.defineProperty(process,"platform",{...platform,value:"win32"});
      const fit=vi.fn(),release=vi.fn();
      mock.backdrop.mockReturnValueOnce({fit,release});
      bubble.receive(notice());
      expect(mock.backdrop).toHaveBeenCalledOnce();
      const win=mock.windows[0];
      expect(win.showInactive).not.toHaveBeenCalled();
      const frame={url:"http://localhost:5173/mibo-result.html"};
      const read=mock.handlers.get("mintbot:companion-result-read")!;
      expect(read({sender:Object.assign(win.webContents,{mainFrame:frame}),senderFrame:frame})).toMatchObject({platform:"win32",nativeMaterial:true});
      await Promise.resolve();
      win.emit("ready-to-show");
      expect(fit).toHaveBeenCalledOnce();
      win.emit("resize");
      expect(fit).toHaveBeenCalledTimes(2);
      bubble.clear();
      expect(release).toHaveBeenCalledOnce();
      bubble.receive(notice());
      const fallback=mock.windows[1];
      expect(read({sender:Object.assign(fallback.webContents,{mainFrame:frame}),senderFrame:frame})).toMatchObject({platform:"win32",nativeMaterial:false});
    }finally{Object.defineProperty(process,"platform",platform);}
  });
  it("只从显示后计时；到一分钟收起，不发送回复，下一条从头计时",async()=>{
    const first=notice();bubble.receive(first);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(mock.windows[0].isDestroyed()).toBe(false);
    mock.windows[0].emit("ready-to-show");
    expect(mock.windows[0].showInactive).toHaveBeenCalledOnce();
    bubble.receive(notice());
    await vi.advanceTimersByTimeAsync(59_999);
    expect(mock.windows[0].isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.windows[0].isDestroyed()).toBe(true);
    expect(first.reply).not.toHaveBeenCalled();
    expect(mock.windows).toHaveLength(2);
    mock.windows[1].emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(59_999);
    expect(mock.windows[1].isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.windows[1].isDestroyed()).toBe(true);
  });
  it("到时正在发送时让当前请求结束，不会额外发一遍",async()=>{
    let sent!:()=>void;
    const result={text:"测试结果",reply:vi.fn(()=>new Promise<void>(resolve=>{sent=resolve;}))};
    bubble.receive(result);await Promise.resolve();
    const win=mock.windows[0];win.emit("ready-to-show");
    const frame={url:"http://localhost:5173/mibo-result.html"};
    const handler=mock.handlers.get("mintbot:companion-result-reply")!;
    const request=handler({sender:Object.assign(win.webContents,{mainFrame:frame}),senderFrame:frame},"收到");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(win.isDestroyed()).toBe(false);
    sent();
    expect(await request).toBe(true);
    expect(result.reply).toHaveBeenCalledOnce();
    expect(win.isDestroyed()).toBe(true);
  });
  it("清除窗口也清掉计时，不会再打开排队的消息",async()=>{
    bubble.receive(notice());await Promise.resolve();
    mock.windows[0].emit("ready-to-show");
    bubble.receive(notice());
    bubble.clear();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mock.windows).toHaveLength(1);
  });
});
