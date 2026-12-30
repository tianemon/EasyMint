import {MiBoSettingsPageContent} from "./app/renderer/src/components/settings/MintBotSettings";
import catalog from './scenes.json';
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {NewProjectDialog} from './app/renderer/src/components/NewProjectDialog';
import {MintBotWindow} from './app/renderer/src/components/MintBot';
import {MiBoDeviceSettings} from './app/renderer/src/components/settings/MintBotDevices';
import {AskUserCard} from './app/renderer/src/components/AskUserCard';
import {Sidebar} from './app/renderer/src/components/Sidebar';
import {ImageViewer} from './app/renderer/src/components/ImageViewer';
import {useViewerStore} from './app/renderer/src/stores/viewer-store';
import {PinLayer} from './app/renderer/src/components/PinLayer';
import {BubbleActions} from './app/renderer/src/components/ChatBubbleActions';
import {usePinStore} from './app/renderer/src/stores/pin-store';
import {useAssets} from './app/renderer/src/components/chat-assets/asset-context';
import {WorkspaceTitle} from './app/renderer/src/components/WorkspaceTitle';
import {WorkspaceShell} from './app/renderer/src/components/WorkspaceShell';
import {AssetWorkspace} from './app/renderer/src/components/chat-assets/AssetWorkspace';
import {AssetPanelContent} from './app/renderer/src/components/chat-assets/AssetPanel';
import {UserBubble} from './app/renderer/src/components/UserBubble';import {AssistantIdentity} from './app/renderer/src/components/ChatPanel';
import {TextBlockView} from './app/renderer/src/components/ChatBlocks';
import {WebAccessSection} from './app/renderer/src/components/settings/WebAccessSection';
import {ChatTab} from './app/renderer/src/components/settings/ChatTab';
import {ProvidersTab} from './app/renderer/src/components/settings/ProvidersTab';
import {AppearanceTab} from './app/renderer/src/components/settings/AppearanceTab';
import {ToastHost,toast} from './app/renderer/src/components/ui/Toast';
import {applyUiLanguage,uiText} from './app/renderer/src/lib/i18n';
import {useSettingsStore} from './app/renderer/src/stores/settings-store';
import {initTheme,useThemeStore} from './app/renderer/src/stores/theme-store';
import {useTabStore} from './app/renderer/src/stores/tab-store';
import {PROJECT_CREATION_GUIDE_KEY} from './app/renderer/src/lib/onboarding-progress';
import {PROJECT_DRAFT_KEY} from './app/renderer/src/components/new-project/project-draft';
import {Composer,seedWorkspace} from './workspace';
import {Changes,QueueComposer,Snapshot} from './showcases';
import {pairingInfo,query,sessionId,pinSessionId,projectRoot} from './data';
import {installBridge} from './bridge';
import './app/renderer/src/index.css';
import './demo.css';

const scenes=[...catalog.map(s=>s.id),'searchconfig'];
const guides=new Set(catalog.filter(s=>s.guide).map(s=>s.id));
const params=new URLSearchParams(location.search);
const initial=scenes.find(x=>x===params.get('scene'))??'window';
const reference=params.get('reference');
type Scene=typeof scenes[number];
const chatScenes=['composer','pin','assets','features','html','links','changes','queue','search'];
const sceneExamples:Partial<Record<Scene,number>>={features:0,html:1,links:2,pin:3,assets:4,composer:5,changes:6,queue:7,search:8};
const exampleFor=(scene:Scene)=>sceneExamples[scene]??0;
type ProjectDemo={id:string;name:string;path:string};
const noop=()=>{};
const siteChannel='easymint.website.v1';
const tellSite=(type:string,scene?:Scene)=>{
 if(window.parent!==window)window.parent.postMessage({channel:siteChannel,type,scene},location.origin);
};
const hint=(data:string)=>window.dispatchEvent(new CustomEvent('em-demo', {detail:data}));
installBridge('darwin','mibo',()=>hint('setup'),()=>hint('devices'));
localStorage.setItem(PROJECT_CREATION_GUIDE_KEY,'dismissed');
if(params.has('reset')){sessionStorage.removeItem(PROJECT_DRAFT_KEY);}
document.documentElement.dataset.platform='darwin';
if(reference)document.documentElement.dataset.reference='true';
seedWorkspace();
initTheme();
const requestedTheme=params.get('theme');
if(requestedTheme==='light'||requestedTheme==='dark'||requestedTheme==='auto')useThemeStore.getState().setMode(requestedTheme);
if(reference==='task') (window as any).filmFixture.taskDemo(true);
if(reference==='host-recovery') (window as any).filmFixture.serviceRecovery();
useSettingsStore.setState({defaultProjectDir:'/demo/项目',theme:'light'} as never);
if(!chatScenes.includes(initial)) useTabStore.setState({tabs:[],activeTabId:null} as never);
const triple=String.fromCharCode(96).repeat(3);
const examples=[
 {title:'流程图',question:'把发版验收步骤画成流程图。',reply:'先通过验收，再打包发布。\n\n'+triple+'mermaid\nflowchart LR\n  A[提交修改] --> B[运行验收]\n  B --> C[打包发布]\n'+triple},
 {title:'内嵌 HTML',question:'做一个可以筛选的发布看板。',reply:'发布看板已经生成，可以直接在对话里筛选。\n\n'+triple+'em-preview\n12345678-1234-4234-a123-123456789012/1\n发布看板.html\n'+triple},
 {title:'文件引用',question:'发版前还需要检查什么？',reply:'先复核 Windows 端验收和待发布的包。具体步骤见 [发布检查清单.md](docs/release-checklist.md)。'},
 {title:'钉住消息',question:'发布前，帮我记住这两个必须检查的事项。',reply:'**发版前必查**\n\n1. Windows 端验收通过。\n2. 核对安装包和版本说明。'},
 {title:'文件与会话产物',question:'把这次用到的发布材料整理一下。',reply:'项目文件在「文件」里，生成的发布摘要和角色图在「聊天产物」里。两边都可以直接预览。也可以点 [发布检查清单.md](docs/release-checklist.md)，从这条回复直接打开文件。'},
 {title:'对话与模型',question:'今天的发布准备做到哪了？',reply:'Windows 验收和打包校验已完成，还差版本说明。可以在下方输入消息，或者切换模型和思考等级。'},
 {title:'查看本轮改动',question:'发版时遇到阻塞项就别放行，同时更新发布清单。',reply:'已更新发版检查和说明。可以展开下方的卡片，逐行查看改了哪里。'},
 {title:'消息队列',question:'核对一下发布清单。',reply:'正在核对。你可以继续写要补的内容，用 ⌘ + Enter 把它加入队列，不打断当前工作。'},
 {title:'联网搜索',question:'查一下 EasyMint '+__DEMO_RELEASE__+' 的发布页面和项目说明。',reply:'找到两个官方来源：\n\n**[1] EasyMint v'+__DEMO_RELEASE__+' 发布页** · 版本说明和各平台安装包。\n\n**[2] EasyMint 项目说明** · 使用方法与功能索引。'},
];

function ChatSample({project,name,index}:{project?:ProjectDemo;name:string;index:number}) {
 const root=project?.path??projectRoot;
 return <AssetWorkspace root={root} session={sessionId} onSource={noop}>
  <ChatSampleBody project={project} name={name} index={index}/>
 </AssetWorkspace>;
}

function ChatSampleBody({project,name,index}:{project?:ProjectDemo;name:string;index:number}) {
 const sample=examples[index];
 const noteSession=index===3?pinSessionId:sessionId;
 const addPin=(text:string)=>usePinStore.getState().addPin(noteSession,text);
 const root=project?.path??projectRoot;
 const q={id:1,role:'user',text:sample?.question??'我想做「'+name+'」，先帮我理一下实现范围。',timestamp:1796572200000};
 const a={id:2,role:'assistant',text:sample?.reply??'已记录项目设置。这个演示会话从核对需求开始，再决定哪些内容先做成可交互原型。',timestamp:1796572200000};
 const [turns,setTurns]=useState<{text:string;reply:string}[]>([]);
 const [fresh,setFresh]=useState(false);
 const [edited,setEdited]=useState(q.text),[editing,setEditing]=useState(false);
 const scroller=useRef<HTMLDivElement>(null);
 const shell=useRef<HTMLDivElement>(null);
 const assets=useAssets();
 const tab=useTabStore(s=>s.tabs.find(x=>x.id===s.activeTabId));
 const fileTab=tab?.type==='file'?tab:undefined;
 useEffect(()=>{if(turns.length&&scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight;},[turns]);
 function onSend(text:string){
  setTurns(prev=>[...prev,{text,reply:/验收|发布|发版/.test(text)
    ?'示例回复：Windows 端验收和安装包核验已通过，剩下版本说明待整理。'
    :'这是工作台里的示例回复。可继续试发消息、钉住内容，或在左侧打开项目文件。'}]);
 }
 useEffect(()=>{
  if(sample?.title==='文件与会话产物'&&!matchMedia('(max-width:600px)').matches){
    shell.current?.parentElement?.querySelector<HTMLButtonElement>('.sb-actions .sb-action:last-child')?.click();
    if(reference==='files')shell.current?.parentElement?.querySelector<HTMLButtonElement>('.em-asset-scope button:last-child')?.click();
  }
 },[]);
 function newChat(){if(index>5||index===0){hint('composer');return;}setFresh(true);setTurns([]);assets?.select(null);}
 function user(text:string,id:number){
  return <div className="demo-chat-user" key={id}><UserBubble msg={{...q,text,id} as never} editing={id===1&&editing} draft={id===1?edited:undefined} onStartEdit={id===1?()=>setEditing(true):undefined} onDraftChange={setEdited} onCommit={()=>setEditing(false)} onCancel={()=>{setEdited(text);setEditing(false);}} actions={{text,onPin:addPin,visible:true,sid:noteSession}}/></div>;
 }
 function bot(text:string,id:number){
  return <div key={id}><AssistantIdentity msg={{...a,text,id} as never} live={false}/><div className="msg-in msg-ai-flow"><div className="msg-agent-row"><div className="msg-agent-content min-w-0 relative"><div className="msg-conclusion"><TextBlockView block={{kind:'text',text}}/></div><BubbleActions text={text} onPin={addPin} sid={noteSession} visible/></div></div></div></div>;
 }
 return <WorkspaceShell miBoOpen={false} settingsOpen={false}>
   <Sidebar projectPath={root} projectId={project?.id??'demo-xingzhou'} projectName={name} projectExists activeSessionId={sessionId} mintBotSessionId={sessionId}
    onNewProject={()=>hint('create')} onNewSession={newChat} onSessionClick={()=>setFresh(false)} onOpenProject={()=>hint('assets')} onSettings={()=>hint('searchconfig')} onRenameProject={()=>toast("这是固定的示例项目。可在「创建项目」中体验自定义名称。")}/>
   <main ref={shell} className="main-area"><WorkspaceTitle/>
    <div className="demo-compact-launch"><button type="button" className="settings-action" onClick={()=>(shell.current?.parentElement?.querySelector<HTMLButtonElement>('.sb-back-action')??shell.current?.parentElement?.querySelector<HTMLButtonElement>('.sb-actions .sb-action:last-child'))?.click()}>文件</button></div>
    <div className="project-chat-area relative min-h-0 flex-1 demo-sample">
     {fileTab?<section className="demo-file-tab" aria-label="文件预览"><h3>{fileTab.title}</h3><TextBlockView block={{kind:'text',text:'这是星舟项目的示例说明。\n\n- Windows 端验收通过\n- 打包产物已核对\n- 更新说明待整理'}}/><button className="settings-action" onClick={()=>useTabStore.getState().closeTab(fileTab.id)}>关闭文件</button></section>:
     <div className="absolute inset-0 flex flex-col" data-chat-active="true">
      {sample && <header className="demo-sample-header"><strong>{sample.title}</strong><span>示例会话</span></header>}
      <div className="chat-messages flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-2" ref={scroller} style={{fontSize:'var(--text-body)'}}>
       <div className="chat-message-content demo-sample-messages">
        {!fresh&&<>{user(edited,1)}{bot(a.text,2)}{index===6&&<Changes root={root}/>}</>}
        {index===8&&<div className="demo-search-sources"><span>来源</span><code>github.com/tianemon/EasyMint/releases/tag/v{__DEMO_RELEASE__}</code><code>github.com/tianemon/EasyMint</code></div>}
        {turns.map((t,i)=><React.Fragment key={i}>{t.text&&user(t.text,i*2+3)}{bot(t.reply,i*2+4)}</React.Fragment>)}
       </div>
      </div>
      {index===7?<QueueComposer root={root} onMessage={(text,reply)=>setTurns(prev=>[...prev,{text,reply}])}/>
       :index===0||index===8?<div inert className="demo-frozen-composer"><Composer root={root} draftKey={'sample-'+index}/></div>
       :<Composer root={root} draftKey={'sample-'+index} onSend={onSend}/>}
      <PinLayer sessionId={noteSession}/>
     </div>}
    </div>
   </main>
   <AssetPanelContent/>
 </WorkspaceShell>;
}

const targets={
 local:{title:'本机',detail:'在这台电脑运行',name:'此电脑',address:'http://127.0.0.1:47779',plan:'启动本机 MiBo 进程，检查服务状态，完成后直接连接这台电脑。'},
 lan:{title:'局域网服务器',detail:'内网设备连接同一台主机',name:'示例局域网主机',address:'https://mibo.lan.example',plan:'在内网主机准备 MiBo 服务；检查主机可用后生成配对信息，供另一台电脑连接。'},
 cloud:{title:'个人云服务器',detail:'部署在自己的轻量云服务器',name:'示例云主机 · SSH 别名 mibo-demo',address:'https://mibo.example',plan:'通过已有 SSH 连接配置示例云主机，检查服务状态，再生成用于另一台电脑连接的配对信息。'},
} as const;
type Target=keyof typeof targets;
type SetupPhase='host'|'target'|'review'|'running'|'done';
function MintSetupChat({phase,target,onBack,onPair,onLocal,onRestart}:{phase:SetupPhase;target:Target;onBack:()=>void;onPair:()=>void;onLocal:()=>void;onRestart:()=>void}){
 const view=targets[target];
 const scroller=useRef<HTMLDivElement>(null);
 const first={id:1,role:'user',text:'帮我配置 MiBo。',timestamp:1796572200000};
 const answers:{role:'user'|'assistant';text:string}[]=[first as never,{role:'assistant',text:'我检查了连接状态：还没有连接 MiBo。先确认部署在哪台机器上。'}];
 if(phase!=='host')answers.push({role:'user',text:view.title},{role:'assistant',text:target==='local'?'本机不需要 SSH。确认用当前示例电脑运行。':'选一个演示主机。官网不会收集 SSH 账号或密钥。'});
 if(['review','running','done'].includes(phase))answers.push({role:'user',text:view.name},{role:'assistant',text:view.plan+' 这是模拟操作，不会改动真实设备。'});
 if(phase==='running'||phase==='done')answers.push({role:'user',text:'确认模拟部署'});
 if(phase==='done')answers.push({role:'assistant',text:target==='local'?'模拟部署完成。本机服务已就绪，可以打开 MiBo。':'模拟部署完成。用于另一台电脑连接的演示配对信息已生成。'});
 const q=phase==='host'?{id:'host',question:'你想把 MiBo 部署在哪里？',options:Object.entries(targets).map(([value,o])=>({value,label:o.title,description:o.detail}))}
 :phase==='target'?{id:'target',question:target==='local'?'使用这台电脑？':'选择要安装 MiBo 的主机',options:[{value:'sample',label:view.name,description:target==='local'?'直接在本机启动':view.address},{value:'back',label:'重新选择部署方式'}]}
 :phase==='review'?{id:'review',question:'按这个方案继续？',options:[{value:'run',label:'确认模拟部署'},{value:'back',label:'更换部署方式'}]}:null;
 useEffect(()=>{const e=scroller.current;if(e)e.scrollTop=e.scrollHeight;},[phase]);
 return <WorkspaceShell miBoOpen={false} settingsOpen={false}>
   <Sidebar projectExists={false} onNewProject={()=>hint('create')}/>
   <main className="main-area" aria-label="Mint 配置对话">
    <WorkspaceTitle/>
    <div className="project-chat-area relative min-h-0 flex-1">
     <div className="absolute inset-0 flex flex-col" data-chat-active="true">
      <div className="demo-config-nav"><strong>Mint · 配置 MiBo</strong><button className="settings-action" type="button" onClick={onBack}>返回 MiBo</button></div>
      <div className="chat-messages flex-1 overflow-y-auto overflow-x-hidden" ref={scroller}>
       <div className="chat-message-content demo-config-transcript">
        {answers.map((m,i)=>m.role==='user'
         ?<div key={i} className="demo-config-user"><UserBubble msg={{...m,id:i+1,timestamp:first.timestamp} as never} actions={{text:m.text,onPin:noop,visible:false,sid:sessionId}}/></div>
         :<div key={i}><AssistantIdentity msg={{...m,id:i+1,timestamp:first.timestamp} as never} live={false}/><div className="msg-in msg-ai-flow"><div className="msg-agent-row"><div className="msg-agent-content min-w-0 relative"><div className="msg-conclusion"><TextBlockView block={{kind:'text',text:m.text}}/></div></div></div></div></div>)}
       </div>
       {q&&<div className="mx-[var(--chat-content-inset)] pt-1 pb-2"><AskUserCard key={phase} request={{requestId:'mibo-setup-'+phase,sessionId,allowCustom:false,questions:[q]}}/></div>}
       {phase==='running'&&<p className="demo-config-result" role="status">正在检查示例服务…</p>}
       {phase==='done'&&<div className="demo-config-result">
        <button type="button" className="settings-action btn-accent" onClick={target==='local'?onLocal:onPair}>{target==='local'?'打开已连接的 MiBo':'在另一台设备试用配对'}</button>
        <button type="button" className="settings-action" onClick={onRestart}>重新选择部署方式</button>
       </div>}
      </div>
      <Composer/>
     </div>
    </div>
   </main>
  </WorkspaceShell>;
}

function DemoViewer(){
 const image=useViewerStore(state=>state.image);
 return <ImageViewer view={image} onClose={()=>useViewerStore.getState().closeImage()}/>;
}
function Demo(){
 const [scene,setScene]=useState<Scene>(initial),[wizard,setWizard]=useState(initial==='create'),[project,setProject]=useState<ProjectDemo>();
 const [mibo,setMibo]=useState(reference==='setup'?'setup':reference==='devices'?'devices':'chat');
 const [phase,setPhase]=useState<SetupPhase>(reference==='setup'?'review':'host'),[target,setTarget]=useState<Target>('cloud');
 const [resetKey,setResetKey]=useState(0);
 const [sampleReady,setSampleReady]=useState(false),[connected,setConnected]=useState(reference==='task'||reference==='host-recovery');
 const [taskDemo,setTaskDemo]=useState(reference==='task');
 const deployTimer=useRef<number>();
 const pairStart=useRef(false);
 useEffect(()=>{
  if(mibo!=='chat'||!sampleReady||!pairStart.current)return;
  const data=JSON.stringify({url:targets[target].address,invite:'demo-invite'},null,2);
  const activate=()=>{
   const field=document.querySelector<HTMLTextAreaElement>('.mintbot-pairing-form textarea');
   if(field){pairStart.current=false;fill(field,data);observer.disconnect();return;}
   document.querySelector<HTMLButtonElement>('.mintbot-setup-actions button[aria-expanded="false"]')?.click();
  };
  const observer=new MutationObserver(activate);
  observer.observe(document.getElementById('root')!,{childList:true,subtree:true});
  activate();
  return ()=>observer.disconnect();
 },[sampleReady,mibo,target]);
 const resetSetup=()=>{window.clearTimeout(deployTimer.current);pairStart.current=false;setPhase('host');setSampleReady(false);};
 const openSetup=()=>{resetSetup();(window as any).filmFixture.openSetup();setTaskDemo(false);setConnected(false);setMibo('setup');};
 const setScreen=(next:Scene)=>{
  setScene(next);
  setWizard(next==='create'&&!project);

 };
 useEffect(()=>{
  const tabs=scene==='mibo'&&mibo==='setup'?[{type:'chat',id:'setup-tab',sessionId,title:'配置 MiBo'}]:
   chatScenes.includes(scene)?[{type:'chat',id:'examples-tab',sessionId,title:'发布准备'}]:
   scene==='create'&&project?[{type:'chat',id:'created-tab',sessionId,title:project.name}]:[];
  useTabStore.setState({tabs,activeTabId:tabs[0]?.id??null} as never);
 },[scene,mibo,project]);
 useEffect(()=>{
  const act=(event:Event)=>{if(event.isTrusted)tellSite('interact');};
  document.addEventListener('pointerdown',act,true);
  document.addEventListener('keydown',act,true);
  return ()=>{document.removeEventListener('pointerdown',act,true);document.removeEventListener('keydown',act,true);window.clearTimeout(deployTimer.current);};
 },[]);
 useEffect(()=>{
  function receive(event:MessageEvent){
   if(event.origin!==location.origin||event.source!==window.parent||event.data?.channel!==siteChannel)return;
   if(event.data.type==='hello'){tellSite('ready');return;}
   if(!scenes.includes(event.data.scene))return;
   const next=event.data.scene as Scene;
   if(event.data.type==='reset'){
    sessionStorage.removeItem(PROJECT_DRAFT_KEY);
    
    (window as any).filmFixture.reset();useViewerStore.getState().closeImage();
    resetSetup();setConnected(false);setTaskDemo(false);setMibo('chat');setProject(undefined);usePinStore.getState().loadPins(sessionId,[]);
    setScene(next);setWizard(next==='create');setResetKey(x=>x+1);
   }else if(event.data.type==='show'&&next!==scene)setScreen(next);
  }
  window.addEventListener('message',receive);
  return ()=>window.removeEventListener('message',receive);
 },[scene,project]);
 useEffect(()=>{tellSite('ready');},[]);
 useEffect(()=>{document.documentElement.dataset.demoScene=scene;tellSite('scene',scene==='searchconfig'?'search':scene);},[scene]);
 useEffect(()=>{
  const fromBridge=(event:Event)=>{
   const type=(event as CustomEvent<string>).detail;
   if(type==='mibo'){setWizard(false);setScene('mibo');}
   else if(type==='create'){setScene('create');setWizard(true);}
   else if(type==='setup')openSetup();
   else if(type==='devices'){setConnected(true);setMibo('devices');}
   else if(type.startsWith('ask:')&&mibo==='setup'){
    const [,request,value]=type.split(':');
    if(request!=='mibo-setup-'+phase)return;
    if(!value||value==='back'){resetSetup();return;}
    if(phase==='host'&&Object.hasOwn(targets,value)){setTarget(value as Target);setPhase('target');}
    else if(phase==='target'&&value==='sample')setPhase('review');
    else if(phase==='review'&&value==='run'){
     setPhase('running');deployTimer.current=window.setTimeout(()=>setPhase('done'),580);
    }
   }
   else if(type==='new-window'){setProject(undefined);setWizard(false);sessionStorage.removeItem(PROJECT_DRAFT_KEY);useTabStore.setState({tabs:[],activeTabId:null} as never);setScene('window');}
   else if(type==='assets')setScreen('assets');
   else if(type==='searchconfig')setScreen('searchconfig');
  };
  window.addEventListener('em-demo',fromBridge);
  window.addEventListener('keydown',key); 
  function key(e:KeyboardEvent){ if(e.key==='Escape'&&scene==='mibo'&&mibo==='setup'){resetSetup();setMibo('chat');}; }
  return ()=>{window.removeEventListener('em-demo',fromBridge);window.removeEventListener('keydown',key);};
 },[scene,mibo,phase]);
 const activeFile=useTabStore(s=>s.tabs.find(tab=>tab.id===s.activeTabId&&tab.type==='file'));
 useEffect(()=>{
  const forward=(e:MessageEvent)=>{
   const active=document.querySelector<HTMLIFrameElement>('.demo-native');
   if(!active||e.source!==active.contentWindow||e.origin!==location.origin||e.data?.channel!==siteChannel)return;
   if(e.data.type==='interact'||e.data.type==='fault')tellSite(e.data.type);
  };
  window.addEventListener('message',forward);return ()=>window.removeEventListener('message',forward);
 },[]);
 if(reference==='chat-settings')return <main className="demo-web-settings"><header className="demo-sample-header"><strong>聊天</strong></header><ChatTab/><ToastHost/></main>;
 if(reference==='mibo-pet')return <main className="demo-web-settings em-flat-settings"><header className="demo-sample-header"><strong>MiBo · 桌面形象</strong></header><MiBoSettingsPageContent section="desktop" chooseStyle={false}/></main>;
 if(reference==='mibo-network')return <main className="demo-web-settings em-flat-settings"><header className="demo-sample-header"><strong>主机与设备</strong></header><MiBoSettingsPageContent section="host" chooseStyle={false}/></main>;
 if(reference==='mibo-plugins')return <main className="demo-web-settings em-flat-settings"><header className="demo-sample-header"><strong>MiBo · 插件</strong></header><MiBoSettingsPageContent section="plugins" chooseStyle={false}/></main>;
 if(reference==='image-models')return <main className="demo-web-settings"><header className="demo-sample-header"><strong>模型</strong></header><ProvidersTab/><ToastHost/></main>;
 if(reference==='app-icons')return <main className="demo-web-settings"><header className="demo-sample-header"><strong>界面设置</strong></header><AppearanceTab/><ToastHost/></main>;
 if(guides.has(scene))return <iframe className="demo-native" key={scene+resetKey} src={'./guide.html?'+new URLSearchParams({scene,...(requestedTheme?{theme:requestedTheme}:{}),...(reference?{reference}:{})})}
   sandbox="allow-same-origin allow-scripts allow-forms" title={catalog.find(item=>item.id===scene)?.label} />;
 const start=()=>{setScene('create');setProject(undefined);setWizard(true);};
 return <>
  {scene==='mibo'?mibo==='setup'?<MintSetupChat phase={phase} target={target}
   onBack={()=>{resetSetup();setMibo('chat');}} onRestart={resetSetup}
   onPair={()=>{pairStart.current=true;setSampleReady(true);setMibo('chat');}}
   onLocal={()=>{(window as any).filmFixture.attachLocal();setConnected(true);setMibo('chat');}}/>:<div className="mintbot-window demo-mibo">
   {mibo==='devices'?<div className="demo-mibo-stage">
    <header className="demo-mibo-nav"><strong>设备</strong><button className="settings-action" onClick={()=>setMibo('chat')}>进入聊天</button></header>
    <p className="demo-helper">现在模拟你在 Windows 工作站。打开「操作项目」，再回到聊天验证。</p>
    <MiBoDeviceSettings reachable/>
   </div>:<>
    <MintBotWindow key={resetKey}/>
    <div className="demo-mibo-guide" aria-label="演示操作">
     <button className="settings-action" onClick={()=>{
      const compose=document.querySelector<HTMLTextAreaElement>('.mintbot-compose textarea');
      if(compose){fill(compose,query);return;}
      const form=document.querySelector<HTMLTextAreaElement>('.mintbot-pairing-form textarea');
      const data=sampleReady?JSON.stringify({url:targets[target].address,invite:'demo-invite'},null,2):pairingInfo;
      if(form){fill(form,data);return;}
      document.querySelector<HTMLButtonElement>('.mintbot-setup-actions button[aria-expanded="false"]')?.click();
      window.setTimeout(()=>{
       const area=document.querySelector('.mintbot-pairing-form textarea') as HTMLTextAreaElement|null;
       if(area)fill(area,data);
      },40);
     }}>{connected?'填入示例问题':'填入演示配对信息'}</button>
     <button className="settings-action" onClick={()=>{if(connected)setMibo('devices');else openSetup();}}>{connected?'查看设备':'查看部署方式'}</button>
     {!connected&&<button className="settings-action btn-accent" onClick={()=>{
      (window as any).filmFixture.taskDemo();setTaskDemo(true);setConnected(true);
     }}>体验后台派单</button>}
     {taskDemo&&!reference&&<span className="demo-mibo-instruction">填入示例问题并发送，再用顶部「任务」查看进度。</span>}
    </div>
   </>}
  </div>:scene==='schedule'||scene==='quota'||scene==='input'?<Snapshot kind={scene}/>:scene==='searchconfig'?<main className="demo-web-settings"><header className="demo-sample-header"><strong>联网搜索与网页抓取</strong><span>示例设置 · 请勿输入真实密钥</span></header><WebAccessSection/></main>:chatScenes.includes(scene)||(scene==='create'&&project)?<ChatSample key={scene+':'+resetKey} project={project} name={project?.name??'星舟项目'} index={scene==='create'?-1:exampleFor(scene)}/>
  :<AssetWorkspace key={"home:"+resetKey} root={projectRoot} session={sessionId} onSource={noop}><WorkspaceShell miBoOpen={false} settingsOpen={false}><Sidebar projectExists projectPath={projectRoot} onNewProject={start} onNewSession={()=>setScreen('composer')} onOpenProject={()=>setScreen('assets')} onSettings={()=>setScreen('searchconfig')} onRenameProject={()=>toast('可在创建项目时填写自己的项目名称。')}/>
   <main className="main-area" tabIndex={-1}>
    <WorkspaceTitle/>
    <div className="demo-compact-launch"><button type="button" className="settings-action" onClick={()=>hint('mibo')}>打开 MiBo</button></div>
    {activeFile?<section className="demo-file-tab" aria-label="文件预览"><h3>{activeFile.title}</h3><TextBlockView block={{kind:'text',text:'星舟 · 示例项目说明'}}/><button className="settings-action" onClick={()=>useTabStore.getState().closeTab(activeFile.id)}>关闭文件</button></section>:<div className="project-chat-area flex-1 min-h-0 relative demo-welcome">
     <div className="creation-welcome">
      <div className="creation-welcome-copy">
       <span className="creation-eyebrow">{uiText('creation.welcome.eyebrow')}</span>
       <h2>{uiText('creation.welcome.title')}</h2><p>{uiText('creation.welcome.description')}</p>
      </div>
      <button type="button" className="creation-welcome-action btn-accent" onClick={start}>{uiText('creation.welcome.action')}</button>
     </div>
     <div className="demo-welcome-composer"><Composer onSend={()=>setScreen("composer")} /></div>
    </div>}
   </main>
   <AssetPanelContent/>
  </WorkspaceShell></AssetWorkspace>}
  {wizard && scene!=='mibo' && <NewProjectDialog key={"wizard:"+resetKey} onClose={()=>{setWizard(false);setScene('window');}} onCreated={p=>{
    setProject(p);setWizard(false);
    useTabStore.setState({tabs:[{type:'chat',id:'created-tab',sessionId,title:p.name}],activeTabId:'created-tab'});
  }}/>}
  <DemoViewer/>
  <ToastHost/>
 </>;
}
function fill(el:HTMLTextAreaElement,value:string){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')?.set?.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.focus();}
class DemoBoundary extends React.Component<React.PropsWithChildren,{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 componentDidCatch(){tellSite('fault');}
 render(){return this.state.failed
  ?<div className="demo-recovery" role="alert"><strong>互动工作台未能显示</strong><p>可重置当前示例，或从功能目录打开另一项。</p><button type="button" className="settings-action" onClick={()=>{if(window.parent===window)location.reload();else tellSite('recover');}}>重新载入</button></div>
  :this.props.children;}
}
void applyUiLanguage({locale:'zh-CN'} as never).then(()=>createRoot(document.getElementById('root')!).render(<DemoBoundary><Demo/></DemoBoundary>));
