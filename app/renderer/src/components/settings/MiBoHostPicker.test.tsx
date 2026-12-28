// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {uiText} from "../../lib/i18n";
import {MiBoHostPicker} from "./MiBoHostPicker";
import {MiBoDeviceSettings} from "./MintBotDevices";
import type { MiBoLinkStatus } from "@shared/mibo-runtime";
import {EasyMintSshSettings} from "./EasyMintSshSettings";

const instanceId="123e4567-e89b-42d3-a456-426614174000",id="223e4567-e89b-42d3-a456-426614174000";
const profile={id,label:"Named SSH connection",host:"server-alias",platform:"linux"};
function fixture(){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const el=document.body.appendChild(document.createElement("div")),root=createRoot(el),previous=window.electronAPI;
  const byText=(text:string)=>[...el.querySelectorAll<HTMLButtonElement>("button")].find(item=>item.textContent?.trim()===text)!;
  const click=async(key:string)=>{await act(async()=>byText(uiText(key)).click());};
  const dispose=async()=>{await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:previous});vi.unstubAllGlobals();};
  return {el,root,byText,click,dispose};
}

const hostAddress="https://paired-host.invalid";
const radio=(el:HTMLElement,mode:string)=>el.querySelector<HTMLInputElement>(`input[type=radio][value=${mode}]`)!;
const dropdown=(el:HTMLElement,key:string)=>[...el.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]')]
  .find(button=>button.getAttribute("aria-label")===uiText(key))!;
async function pick(el:HTMLElement,key:string,name:string){
  await act(async()=>dropdown(el,key).click());
  const options=[...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  const option=options.find(item=>item.textContent?.trim()===name);
  expect(option).toBeDefined();
  await act(async()=>option!.click());
}

it("lists only paired hosts and Add Host under Remote, and reads SSH only inside the Add flow",async()=>{
  const {el,root,click,dispose}=fixture(),onSelect=vi.fn(),go=vi.fn(),openSetupChat=vi.fn(async()=>{});
  const deviceSettings=vi.fn(async()=>({ssh:{enabled:true,profiles:[profile]}}));
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings,openSetupChat}}});
  try{
    await act(async()=>root.render(createElement(MiBoHostPicker,{connection:{state:"unconfigured"},hosts:[{instanceId,address:hostAddress}],busy:false,
      onSelect,onGuidedChat:go,renderPairing:()=>createElement("p",{},"Remote pairing form")})));
    expect(el.textContent).toContain(uiText("mintbot.host.deployment"));
    expect(radio(el,"local").checked).toBe(true);
    expect(el.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    expect(deviceSettings).not.toHaveBeenCalled();
    await click("mintbot.host.startLocal");expect(onSelect).toHaveBeenLastCalledWith(null);
    onSelect.mockClear();

    await act(async()=>radio(el,"remote").click());
    expect(dropdown(el,"mintbot.host.address")).toBeDefined();
    expect(onSelect).not.toHaveBeenCalled();
    expect(el.textContent).not.toContain(uiText("mintbot.connectExisting"));
    expect(el.textContent).not.toContain(uiText("mintbot.host.addSsh"));
    expect(deviceSettings).not.toHaveBeenCalled();
    await pick(el,"mintbot.host.address",hostAddress);expect(onSelect).toHaveBeenCalledWith(instanceId);
    await pick(el,"mintbot.host.address",uiText("mintbot.host.addHost"));
    await click("mintbot.connectExisting");expect(el.textContent).toContain("Remote pairing form");
    expect(deviceSettings).not.toHaveBeenCalled();
    await click("common.back");await click("mintbot.host.viaSsh");
    expect(deviceSettings).toHaveBeenCalledExactlyOnceWith({action:"ssh-config",request:{action:"list"}});
    expect(el.textContent).not.toContain(uiText("mintbot.host.addSsh"));
    await pick(el,"mintbot.host.chooseSsh",profile.label);
    await click("mintbot.host.deploy");
    expect(openSetupChat).toHaveBeenCalledExactlyOnceWith(uiText("mintbot.host.deployPrompt",{id}));
    expect(go).toHaveBeenCalledOnce();

    await act(async()=>radio(el,"local").click());
    expect(el.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    expect(el.textContent).not.toContain(hostAddress);
  }finally{await dispose();}
});

it("offers SSH setup only within an empty SSH step and rereads configured profiles after returning",async()=>{
  const {el,root,click,dispose}=fixture(),onSelect=vi.fn(),configure=vi.fn(),opened=vi.fn();
  let profiles:typeof profile[]=[];
  const deviceSettings=vi.fn(async()=>({ssh:{enabled:true,profiles}}));
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings}}});
  const props={connection:{state:"connected",mode:"remote",instanceId,address:hostAddress} as MiBoLinkStatus,hosts:[{instanceId,address:hostAddress}],busy:false,
    onSelect,onConfigureSsh:configure,renderPairing:()=>null};
  try{
    await act(async()=>root.render(createElement(MiBoHostPicker,props)));
    expect(radio(el,"remote").checked).toBe(true);
    expect(dropdown(el,"mintbot.host.address").textContent).toContain(hostAddress);
    expect(el.textContent).not.toContain(uiText("mintbot.connectExisting"));
    expect(deviceSettings).not.toHaveBeenCalled();
    await pick(el,"mintbot.host.address",uiText("mintbot.host.addHost"));
    await click("mintbot.host.viaSsh");
    await click("mintbot.host.addSsh");
    expect(configure).toHaveBeenCalledOnce();
    expect(dropdown(el,"mintbot.host.chooseSsh")).toBeUndefined();
    await act(async()=>root.render(null));
    profiles=[profile];
    await act(async()=>root.render(createElement(MiBoHostPicker,{...props,initialHostAdd:"ssh",onHostAddOpened:opened})));
    expect(opened).toHaveBeenCalledOnce();
    expect(deviceSettings).toHaveBeenCalledTimes(2);
    expect(dropdown(el,"mintbot.host.chooseSsh")).toBeDefined();
    expect(el.textContent).not.toContain(uiText("mintbot.host.addSsh"));
    expect(onSelect).not.toHaveBeenCalled();
  }finally{await dispose();}
});

it("SSH configuration Settings starts disabled and exercises enable, read/test and remove without using any MiBo host",async()=>{
  const {el,root,click,dispose}=fixture();
  let enabled=false;
  const deviceSettings=vi.fn(async({request})=>{
    if(request.action==="list")return {ssh:{enabled,profiles:enabled?[profile]:[]}};
    if(request.action==="enable"){enabled=request.enabled;return {ssh:{enabled,profiles:[profile]}};}
    if(request.action==="save")return {ssh:{server:{id,...request.server}}};
    if(request.action==="read")return {ssh:{server:profile}};
    if(request.action==="test")return {ssh:{tested:true,platform:"linux"}};
    return {ssh:{enabled:true,profiles:[]}};
  });
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings}}});
  try{
    await act(async()=>root.render(createElement(EasyMintSshSettings)));
    const toggle=el.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(el.textContent).not.toContain(profile.label);
    const help=el.querySelector(".em-ssh-help")!;
    expect(help.parentElement?.lastElementChild).toBe(help);
    await act(async()=>toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(help.parentElement?.lastElementChild).toBe(help);
    const add=[...el.querySelectorAll("button")].find(button=>button.textContent===uiText("settings.ssh.add"))!;
    expect(add.compareDocumentPosition(help)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click("settings.ssh.test");expect(el.textContent).toContain(uiText("settings.ssh.connected"));
    await click("settings.ssh.edit");expect(el.querySelector<HTMLInputElement>("form input")?.value).toBe(profile.label);
    expect(el.querySelector("form [aria-haspopup=listbox]")).toBeNull();
    expect(el.textContent).not.toContain(uiText("settings.ssh.platform"));
    await click("settings.ssh.save");
    expect(deviceSettings).toHaveBeenCalledWith({action:"ssh-config",request:{action:"save",id,server:{label:profile.label,host:profile.host,user:undefined,port:undefined}}});
    await click("settings.ssh.remove");
    expect(el.textContent).not.toContain(profile.label);
    expect(deviceSettings.mock.calls.map(([value])=>value.request)).toEqual([{action:"list"},{action:"enable",enabled:true},{action:"test",id},{action:"read",id},{action:"save",id,server:{label:profile.label,host:profile.host,user:undefined,port:undefined}},{action:"list"},{action:"remove",id}]);
  }finally{await dispose();}
});

it("shows the online dot by the remote address; Pause remains outside the host picker",async()=>{
  const {el,root,click,dispose}=fixture();
  let notify=()=>{};
  const base:MiBoLinkStatus={state:"connected",mode:"remote",instanceId,address:hostAddress};
  let current=base;
  const deviceSettings=vi.fn(async(input:{action:string;paused?:boolean})=>{
    if(input.action==="set-paused"){current={...base,paused:input.paused};return {status:"done"};}
    return {connection:current,savedHosts:[{instanceId,address:hostAddress}]};
  });
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings,onDevicesChanged:(fn:()=>void)=>{notify=fn;return ()=>{};}}}});
  try{
    await act(async()=>root.render(createElement(MiBoDeviceSettings,{reachable:true,section:"host"})));
    const host=dropdown(el,"mintbot.host.address");
    expect(host.querySelector(".mintbot-device-online-dot")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.textContent).toContain(hostAddress);
    expect(el.textContent?.split(hostAddress)).toHaveLength(2); // Address is printed only once, in the selector.
    expect(host.textContent).toContain(uiText("mintbot.deviceOnline"));
    const pause=[...el.querySelectorAll("button")].find(button=>button.textContent===uiText("mintbot.pauseConnection"));
    expect(pause?.parentElement?.closest("section")).toBeNull();
    await click("mintbot.pauseConnection");
    expect(deviceSettings).toHaveBeenCalledWith({action:"set-paused",paused:true});
    expect(el.querySelector(".mintbot-device-online-dot")).toBeNull();
    expect(el.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.connectionPaused"));
    current={...base,state:"offline"};await act(async()=>notify());
    expect(el.querySelector('[role="status"]')?.textContent).toBe(uiText("mintbot.linkOffline"));
  }finally{await dispose();}
});

it("refreshes and selects a newly paired remote host after Add finishes",async()=>{
  const {el,root,click,dispose}=fixture();
  let paired=false;
  const deviceSettings=vi.fn(async({action}:{action:string})=>{
    if(action==="pair"){paired=true;return {status:"done"};}
    return paired?{connection:{state:"connected",mode:"remote",instanceId,address:hostAddress},
      savedHosts:[{instanceId,address:hostAddress}]}:{connection:{state:"unconfigured"},savedHosts:[]};
  });
  Object.assign(window,{electronAPI:{mintBot:{deviceSettings}}});
  try{
    await act(async()=>root.render(createElement(MiBoDeviceSettings,{reachable:false,section:"host"})));
    await act(async()=>radio(el,"remote").click());
    await pick(el,"mintbot.host.address",uiText("mintbot.host.addHost"));
    await click("mintbot.connectExisting");
    const input=el.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,'{"url":"https://paired-host.invalid","invite":"fixture"}');
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await click("mintbot.connectExisting");
    expect(deviceSettings).toHaveBeenCalledWith({action:"pair",information:'{"url":"https://paired-host.invalid","invite":"fixture"}'});
    expect(dropdown(el,"mintbot.host.address").textContent).toContain(hostAddress);
    expect(el.querySelector("textarea")).toBeNull();
    expect(el.textContent).not.toContain(uiText("mintbot.connectExisting"));
  }finally{await dispose();}
});

it("offers restarting the independent monitor only for a healthy authorized host, never just for an offline host",async()=>{
  const {root,byText,click,dispose}=fixture();
  const makeHost=(state:MiBoLinkStatus["state"],canRestartGuard?:boolean)=>({
    connection:{state,instanceId,address:hostAddress,mode:"remote",access:{manage:true,projects:false}},canInvite:false,canRestartGuard,
    savedHosts:[{instanceId,address:hostAddress}],
  });
  let info=makeHost("offline",true);
  let change:(()=>void)|undefined;
  const api={deviceSettings:vi.fn(async(request:{action:string})=>{
    if(request.action==="restart-guard"){info=makeHost("connected");return {status:"done"};}
    return info;
  }),onDevicesChanged:(callback:()=>void)=>{change=callback;return ()=>{};}};
  Object.assign(window,{electronAPI:{mintBot:api}});
  const text=uiText("mibo.guard.restart");
  try{
    await act(async()=>root.render(createElement(MiBoDeviceSettings,{reachable:false,section:"host"})));
    expect(byText(text)).toBeUndefined();
    info=makeHost("connected");
    await act(async()=>change?.());
    expect(byText(text)).toBeUndefined();
    info=makeHost("connected",true);
    await act(async()=>change?.());
    expect(byText(text)).toBeDefined();
    expect(api.deviceSettings.mock.calls.some(([request])=>request.action==="restart-guard")).toBe(false);
    await click("mibo.guard.restart");
    expect(api.deviceSettings).toHaveBeenCalledWith({action:"restart-guard",instanceId});
    expect(byText(text)).toBeUndefined();
  }finally{await dispose();}
});
