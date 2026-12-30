import {expect,it,vi} from "vitest";
import {EventEmitter} from "node:events";

const globalMocks=vi.hoisted(()=>({create:vi.fn(),display:vi.fn()}));
vi.mock("electron",()=>({
  screen:Object.assign(new (require("node:events").EventEmitter)(),{
    getDisplayMatching:(...args:unknown[])=>globalMocks.display(...args),
  }),
  BrowserWindow:function(opts:unknown){return globalMocks.create(opts);},
}));
import {screenPetCue,screenPetOrigin,showScreenPetEffect} from "./mibo-screen-overlay";

it("translates actor-relative contact from a negative display origin and native overlay clamp",()=>{
  expect(screenPetOrigin({x:-380,y:720,width:180,height:180},{x:-1550,y:26,width:1550,height:970},{x:.75,y:.65})).toEqual({x:1305,y:811});
  expect(screenPetCue.safeParse({kind:"fracture",origin:{x:.4,y:.5},delay:900}).success).toBe(false);
  expect(screenPetCue.safeParse({kind:"fracture",origin:{x:.4,y:.5},delay:450,path:"/private/file"}).success).toBe(false);
});

it("creates exactly one bounded click-through overlay and cancels on actor movement",async()=>{
  vi.useFakeTimers();
  const actor=Object.assign(new EventEmitter(),{
    isDestroyed:()=>false,isVisible:()=>true,
    getBounds:()=>({x:800,y:600,width:200,height:200}),
    getContentBounds:()=>({x:800,y:600,width:200,height:200}),
  });
  const overlay=Object.assign(new EventEmitter(),{
    setIgnoreMouseEvents:vi.fn(),setAlwaysOnTop:vi.fn(),isDestroyed:()=>false,
    getContentBounds:()=>({x:0,y:20,width:1200,height:900}),
    showInactive:vi.fn(),loadURL:vi.fn(async()=>{}),destroy:vi.fn(),
    webContents:Object.assign(new EventEmitter(),{
      setWindowOpenHandler:vi.fn(),send:vi.fn(),
      session:{setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn()},
    }),
  });
  globalMocks.create.mockReturnValueOnce(overlay);
  globalMocks.display.mockReturnValueOnce({bounds:{x:0,y:0,width:1200,height:900}});
  const closed=vi.fn();
  try{
    const session=showScreenPetEffect("file:///tmp/fake/index.html",actor as never,{kind:"fracture",origin:{x:.7,y:.75},delay:650},closed);
    await vi.advanceTimersByTimeAsync(0);
    expect(globalMocks.create).toHaveBeenCalledWith(expect.objectContaining({
      focusable:false,transparent:true,show:false,webPreferences:expect.objectContaining({sandbox:true,nodeIntegration:false}),
    }));
    expect(overlay.setIgnoreMouseEvents).toHaveBeenCalledExactlyOnceWith(true);
    expect(overlay.showInactive).toHaveBeenCalledOnce();
    expect(overlay.webContents.send).toHaveBeenCalledExactlyOnceWith("mintbot:screen-effect",{
      kind:"fracture",origin:{x:940,y:730},start:Date.now()+650,
    });
    expect(session.enqueue({kind:"tap",origin:{x:.39,y:.45},delay:106,radius:.045})).toBe(true);
    expect(globalMocks.create).toHaveBeenCalledTimes(1);
    expect(overlay.webContents.send).toHaveBeenLastCalledWith("mintbot:screen-effect",{
      kind:"tap",origin:{x:878,y:670},radius:9,start:Date.now()+106,
    });
    actor.emit("move");
    expect(session.enqueue({kind:"tear",origin:{x:.5,y:.5},delay:0})).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(overlay.destroy).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
    expect(actor.listenerCount("hide")).toBe(0);
  }finally{vi.useRealTimers();}
});
