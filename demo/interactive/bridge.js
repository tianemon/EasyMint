import { searchSessions } from "./guide/session-search";
import {pluginSample} from "./guide/plugins";
import {paperSample} from "./guide/paper";
import noteCover from "./guide/note-cover.png?inline";
import {petPreviewAsset} from './guide/pet';
import {chatAppearanceFixture} from './guide/chat-appearance';
import energyImage from './app/renderer/src/assets/mibo/energy-idle.png';
import {files,host,profile,query,session,transcript,deepseekLevels,pinSessionId,examplePins,conclusion,taskTitle,taskStarted,taskProgress,turnChanges,turnChangeDetails} from './data';
const noop=()=>{};
const subscribe=()=>noop;
const asyncNoop=async()=>{};

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

import {renderArchitecture} from './app/main/services/chat-diagram-renderer';

export function installBridge(platform,screen, goSetup, onPaired) {
  const networkSample=new URLSearchParams(location.search).get('reference')==='mibo-network';
  const connectedSample=networkSample||['mibo-pet','mibo-plugins'].includes(new URLSearchParams(location.search).get('reference'));
  const current=connectedSample?'mac':'win';
  const devices=[{id:'mac',label:'MacBook',platform:'darwin'},{id:'win',label:'Windows 工作站',platform:'win32'}];
  const fileChanges=new Set(), audio=new Set(),voiceChanges=new Set(),changes=new Set(),deviceChanges=new Set();
  const iconChanges=new Set();
  const iconPlatform=new URLSearchParams(location.search).get("iconPlatform");
  let appIcon={supported:true,platform:["mac","windows","linux"].includes(iconPlatform)?iconPlatform:platform==="darwin"?"mac":"windows",legacy:false,dark:false};
  const on=(listeners,listener)=>{listeners.add(listener);return ()=>listeners.delete(listener);};
  const show=(listeners)=>listeners.forEach(listener=>listener());
  const makeWebConfig=()=>({provider:'tavily',fetchProvider:'tavily',keys:{deepseek:'demo-deepseek',tavily:'demo-tavily',baidu:'demo-baidu',doubao:'demo-doubao'}});
  let nativeAi={imageEnabled:false};
  const imageFixture=new URLSearchParams(location.search).get("reference")==="image-models";
  const imageProviders={current:"openai",configs:{openai:{id:"openai",name:"OpenAI",presetId:"openai",apiKey:"demo-invalid-key",model:"demo",models:["demo"]}}};
  let pins={[pinSessionId]:examplePins()}, todos=[], scheduledSessions=[{...session}], web=makeWebConfig();
  let voiceEnabled=true;
  const initialMobile=port=>({enabled:false,running:false,port,lanAddresses:[],error:null});
  let mobileWeb=initialMobile(47778),mobileTerminal=initialMobile(47777);
  let self={id:'demo-mac',name:'示例 MacBook',discoverable:false};
  const defaultIgnore='# 示例迁移忽略项\nnode_modules/\n.git/';let ignore=defaultIgnore;
  const drafts=new Map();
  let connected=connectedSample||screen!=='mibo', projects=[];
  const workspaceFolders = new Map();
  let allowed=false, epoch=0;
  const plugins=pluginSample({samples:new URLSearchParams(location.search).get("reference")==="mibo-plugins",changed:()=>changeView({})});
  const network={lan:{addresses:['192.0.2.8']},remoteAccess:{enabled:false,state:'off'}};
  const link={deviceId:current,state:'connected',mode:networkSample?'local':'remote',address:networkSample?'https://192.0.2.8:47780':host,instanceId:'mibo-film',access:{manage:current==='mac'}};
  let sshEnabled=false;
  const sshProfiles=[];
  const savedHosts=new Map(connected?[[link.instanceId,{instanceId:link.instanceId,address:host}]]:[]);
  const local={enabled:false,instanceId:link.instanceId,deviceId:current};
  const extensions={notes:true,journal:true,ledger:true,library:true};
  let view={profile,generation:'demo-generation',sequence:1,replyCount:0,hasOlder:false,busy:false,messages:[],target:null,draftAttachments:[]};
  function changeView(data) {view={...view,...data,sequence:view.sequence+1};show(changes);}
  let topic, topicMessages=[], serial=0, taskMode=false, taskTimer=0, taskProgressTimer=0, changeState='applied';
  const addMessage=(role,text,extra={})=>({role,text,ref:'demo-message-'+(++serial),timestamp:Date.now(),...extra});
  const append=(message,patch={})=>changeView({...patch,messages:[...view.messages,message]});
  function clearTask(){clearTimeout(taskTimer);clearTimeout(taskProgressTimer);topic=undefined;topicMessages=[];taskMode=false;}
  function finishTask(keepVisible=true){
    if(!topic)return;
    const timestamp=Date.now();
    topic={...topic,state:'completed',summary:'验收通过，无阻塞项',updatedAt:timestamp,
      progress:[...topic.progress,{id:'done',text:conclusion,timestamp}]};
    const message=addMessage('assistant',conclusion,{replyTopic:{id:topic.id,title:topic.title}});
    topicMessages=[...topicMessages,message];
    if(keepVisible)append(message,{replyCount:view.replyCount+1});
  }
  function stopReply(){epoch++;changeView({busy:false,turnId:undefined});}
  // Every call is handled in the page. No local files, credentials, devices, or network are consulted.
  window.electronAPI={
    platform,
    app:{icon:{get:async()=>({...appIcon}),set:async change=>{
      appIcon={...appIcon,...(typeof change==="boolean"?{legacy:change}:change)};
      iconChanges.forEach(listener=>listener({...appIcon}));
      return {...appIcon};
    },onChange:listener=>on(iconChanges,listener)}},
    mintBot:{plugins,pluginRuntime:plugins.runtime,pluginFrame:plugins.frame,releaseDeliveryPreview:plugins.release,petPreviewAsset,...chatAppearanceFixture(profile.style),
      paper:paperSample(()=>show(changes),text=>append(addMessage('user',text)),extensions,noteCover),
      setExtension:async({id,enabled})=>{extensions[id]=enabled;changeView({paperChange:String(view.sequence+1)});return enabled;},
      saveAppearance:async style=>{profile.style=style;changeView({profile});return style;},
      availability:async()=>({enabled:true,generation:view.generation,revision:view.sequence,link:connected?link:{state:'unconfigured'}}), profile:async()=>profile, open:async()=>window.dispatchEvent(new CustomEvent('em-demo',{detail:'mibo'})),
      view:async()=>({...view,paperVersion:1,extensions:{...extensions}}), onChange:listener=>on(changes,listener), onDevicesChanged:listener=>on(deviceChanges,listener),
      markRead:async()=>true, unread:async()=>0,
      // MintBotSetup 用它判断「让 Mint 帮我配置 MiBo」主按钮是否出现（typeof === "function"）
      openSetupChat:async()=>goSetup?.(),
      mobilePairingTarget:async()=>({enabled:true,hosts:['192.0.2.8'],port:47778}),
      devices:async()=>devices.map(device=>({...device,currentClient:device.id===current,online:true,access:{manage:device.id===(networkSample?'mac':'win')}})),
      deviceSettings:async action=>{
        if(networkSample&&action.action==='set-remote-access'){
          if(action.enabled)network.lan.host??=action.host??network.lan.addresses[0];
          network.remoteAccess={enabled:action.enabled,state:action.enabled?'ready':'off'};
          show(deviceChanges);return {status:'done'};
        }
        if(networkSample&&action.action==='set-lan'){
          network.lan.host=action.host;show(deviceChanges);return {status:'done'};
        }
        if(action.action==='connection')return {...(networkSample?network:{}),connection:connected?link:{state:'unconfigured'},localProjects:local,canInvite:current==='mac'&&(!networkSample||!!network.lan.host),savedHosts:[...savedHosts.values()]};
        if(action.action==='restart-service'){
          if(!connected||link.state!=='offline'||!link.canRestartService||action.instanceId!==link.instanceId)
            throw new Error('示例主机的守护进程当前不可用');
          link.state='connected';delete link.recovery;delete link.canRestartService;
          changeView({});show(deviceChanges);return {status:'done'};
        }
        if(action.action==='ssh-config'){
          const req=action.request;
          const state=()=>({ssh:{enabled:sshEnabled,profiles:sshEnabled?[...sshProfiles]:[]}});
          if(req.action==='enable'){sshEnabled=req.enabled;return state();}
          if(req.action==='list')return state();
          if(!sshEnabled)throw new Error('请先启用 SSH。');
          const position=sshProfiles.findIndex(profile=>profile.id===req.id);
          if(req.action==='save'){
            const server={...req.server,id:req.id??crypto.randomUUID()};
            if(position<0)sshProfiles.push(server);else sshProfiles[position]=server;
            return {ssh:{server}};
          }
          const server=sshProfiles[position];
          if(!server)throw new Error('找不到这个演示 SSH 连接。');
          if(req.action==='read')return {ssh:{server}};
          if(req.action==='test')return {ssh:{tested:true,platform:server.platform}}; // fixed local simulation, not a network test
          if(req.action==='remove'){sshProfiles.splice(position,1);return state();}
        }
        if(action.action==='select-host'){
          const row=action.instanceId?savedHosts.get(action.instanceId):undefined;
          if(action.instanceId&&!row)throw new Error('找不到这台演示主机。');
          connected=true;link.mode=row?'remote':'local';link.instanceId=row?.instanceId??'mibo-demo-local';
          link.address=row?.address;local.instanceId=link.instanceId;show(changes);show(deviceChanges);onPaired?.();return {status:'done'};
        }
        if(action.action==='pair'){
          let info;
          try {info=JSON.parse(action.information);} catch {throw Error('配对信息不是有效的演示 JSON。');}
          if(![host,'https://mibo.lan.example'].includes(info.url) || info.invite!=='demo-invite') throw Error('这里不会连接真服务器，请用页面提供的演示配对信息。');
          const pairing=epoch;
          await wait(350); if(pairing!==epoch)return {status:'cancelled'};
          connected=true;link.mode='remote';link.instanceId='mibo-film';link.address=info.url;local.instanceId=link.instanceId;
          savedHosts.set(link.instanceId,{instanceId:link.instanceId,address:info.url});onPaired?.();show(deviceChanges);return {status:'done'};
        }
        if(action.action==='manage-device'){local.commandsEnabled=action.enabled;show(deviceChanges);return {status:'done'};}
        if(action.action==='manage-projects'){local.enabled=action.enabled;allowed=action.enabled;show(deviceChanges);return {status:'done'};}
        throw new Error('Unexpected device intent in fixture');
      },
      activity:async()=>({}), stopReply:async()=>stopReply(),
      topics:async()=>topic?[topic]:[],
      topic:async(id,limit)=>{if(topic?.id!==id)throw Error('找不到示例主题');return {topic,messages:limit?topicMessages.slice(-limit):[],hasOlder:false};},
      send:async(text,requestId,_source,_attachments,boundary)=>{
        const sent=epoch, topicId=boundary?.topicId;
        const user=addMessage('user',text,{requestId,...(topicId&&topic?{replyTopic:{id:topic.id,title:topic.title}}:{})});
        append(user,{busy:true,turnId:user.ref});
        setTimeout(()=>{
          if (!view.busy || sent!==epoch) return;
          if (topicId&&topic?.id===topicId) {
            const answer=addMessage('assistant',topic.state==='completed'
              ?'核对了安装包构建、启动和更新检查记录，三项均通过。'
              :'正在核对安装包构建、启动和更新检查记录。',{replyTopic:{id:topic.id,title:topic.title}});
            topicMessages=[...topicMessages,user,answer];
            append(answer,{busy:false,turnId:undefined,replyCount:view.replyCount+1});return;
          }
          if (/验收|发版|星舟/u.test(text)&&allowed&&!topic) {
            const timestamp=Date.now(), pendingId='demo-windows-check';
            topic={id:pendingId,title:taskTitle,state:'running',summary:'已交给 Windows 工作站',updatedAt:timestamp,
              progress:[{id:'sent',text:taskStarted,timestamp}]};
            const ack=addMessage('assistant',taskStarted,{replyTopic:{id:pendingId,title:taskTitle}});
            topicMessages=[user,ack];
            append(ack,{busy:false,turnId:undefined,replyCount:view.replyCount+1});
            taskProgressTimer=setTimeout(()=>{
              if(topic?.id!==pendingId||topic.state!=='running')return;
              const timestamp=Date.now();
              topic={...topic,summary:'找到记录，正在核对',updatedAt:timestamp,progress:[...topic.progress,{id:'checking',text:taskProgress,timestamp}]};
              append(addMessage('assistant',taskProgress,{replyTopic:{id:topic.id,title:topic.title}}),{replyCount:view.replyCount+1});
            },1900);
            taskTimer=setTimeout(()=>finishTask(),taskMode?5200:2400);
            return;
          }
          const reply=/验收|发版|星舟/u.test(text)&&!allowed
            ? 'Windows 工作站尚未授权访问项目。请先在演示设备页打开「操作项目」。'
            :topic?.state==='running'?'你可以继续问别的，Windows 核对任务会在后台继续。'
            : '这是示例会话。可以试试问我「'+query+'」';
          window.filmFixture.reply(reply);
        },480);
        return 'accepted';
      },
    },
    device:{
      onPairRequest:subscribe,onChanged:subscribe,onOnline:subscribe,onOffline:subscribe,
      getSelf:async()=>self,listPaired:async()=>[],listDiscovered:async()=>[],
      setName:async name=>{self={...self,name};},
      startPair:async()=>{self={...self,discoverable:true};},
      stopPair:async()=>{self={...self,discoverable:false};},
      manualScan:asyncNoop,
    },
    mobileWeb:{
      getStatus:async()=>mobileWeb,onStatusChanged:subscribe,
      setEnabled:async enabled=>(mobileWeb={...mobileWeb,enabled}),setPort:async port=>(mobileWeb={...mobileWeb,port}),
    },
    mobileTerminal:{
      getStatus:async()=>mobileTerminal,onChanged:subscribe,onPairRequest:subscribe,onError:subscribe,listDevices:async()=>[],
      setEnabled:async enabled=>(mobileTerminal={...mobileTerminal,enabled}),setPort:async port=>(mobileTerminal={...mobileTerminal,port}),
      createOffer:async()=>{throw Error('官网示例不会生成可用的连接二维码。');},
    },
    migration:{onSendProgress:subscribe,onProgress:subscribe,onStage:subscribe,getIgnore:async()=>ignore,saveIgnore:async value=>{ignore=value;},resetIgnore:async()=>ignore=defaultIgnore},
    paths:{home:()=>'/demo',workspace:()=>'/demo/项目'},
    dialog:{openDirectory:async()=>'/demo/项目'},
    file:{
      readTree:async directory=>{
        const node=(name,isDirectory=false)=>({name,path:directory+'/'+name,isDirectory});
        return {nodes:directory.endsWith('/docs')?[node('release-checklist.md')]:[node('docs',true),node('README.md'),node('发布看板.html'),node(files[1].filename)]};
      },
      releaseTreeCursor:asyncNoop,
      inspectProjectFile:async path=>({ok:true,path,kind:/\.html$/.test(path)?'html':/\.webp$/.test(path)?'image':'text'}),
      savePastedText:async (text,key)=>{
        throw Error('示例不写入长文本附件，请粘贴少量文字。');
      },
    },
    pin:{get:async sid=>pins[sid]??[],set:async(sid,values)=>{pins[sid]=values;}},

    project:{
      workspaces:async(id,action)=>{
        let folders=workspaceFolders.get(id)??[];
        if(action.type==='add'&&!folders.length) folders=[{id:'mobile',path:'/demo/项目/星舟移动端',available:true}];
        if(action.type==='remove') folders=folders.filter(folder=>folder.id!==action.id);
        workspaceFolders.set(id,folders);
        return {folders};
      },
      onWorkspacesChanged:subscribe,
      list:async()=>projects, get:async id=>projects.find(p=>p.id===id),
      checkDir:async(_base,_dir,name)=>({conflict:name==='已存在的示例'}),
      create:async arg=>{
        const p={id:crypto.randomUUID(),name:arg.name,path:'/demo/项目/'+arg.name,exists:true,createdAt:Date.now()};
        projects=[p]; return p;
      },
      saveProfile:async()=>({ok:true,creationRevision:'a'.repeat(64)}),
    },
    window:{newWindow:async()=>window.dispatchEvent(new CustomEvent('em-demo',{detail:'new-window'}))},
    agent:{
      nativeAiModels:async()=>({chat:[],image:[],relay:["google/gemini-3-pro-image","qwen/qwen-image-3","openai/gpt-image-2.6-flare"].map(model=>({provider:"openrouter",model,name:model,custom:false}))}),
      killSession:asyncNoop,
      getModelThinkingSupport:async id=>deepseekLevels[id]??null,
      getModelInfo:async id=>({name:id,contextWindow:131072,maxTokens:8192}),
      sessionStats:async()=>({userMessages:1,assistantMessages:1,toolCalls:2,totalMessages:2,tokens:{input:2372,output:684,cacheRead:0,cacheWrite:0,total:3056},contextUsage:{percent:2.33,tokens:3056,contextWindow:131072}}),
      respondAsk:(request,list)=>window.dispatchEvent(new CustomEvent('em-demo',{detail:'ask:'+request+':'+(list?.[0]?.values?.[0]??'')})),
      formAssist:async()=>'- 上传照片\n- 切换相册布局\n- 浏览照片详情',
      cancelFormAssist:asyncNoop,
      sendMessage:async()=>({sessionId:'demo-created-session'}),
    },
    voiceInput:{configured:async()=>voiceEnabled,onConfigured:listener=>on(voiceChanges,listener),saveKey:async value=>{voiceEnabled=Boolean(value);voiceChanges.forEach(fn=>fn(voiceEnabled));},canReuseDeepSeekKey:async()=>true,useDeepSeekKey:async()=>{voiceEnabled=true;voiceChanges.forEach(fn=>fn(true));return true;},setHoldShortcutActive:asyncNoop,
      onHoldShortcut:listener=>on(audio,listener),transcribe:async()=>{await wait(480);return {ok:true,text:transcript};},cancel:asyncNoop},
    composerDrafts:{read:async key=>drafts.get(key)??'',save:async(key,text)=>{drafts.set(key,text);}},
    conv:{list:async root=>root?scheduledSessions:[],
      search:async(_projectId,term)=>searchSessions(scheduledSessions,()=>[
        {type:"user",uuid:"demo-question",message:{content:query}},
        {type:"assistant",uuid:"demo-answer",message:{content:conclusion,stopReason:"stop"}}
      ],term),togglePin:async(id)=>{const item=scheduledSessions.find(x=>x.sessionId===id);if(item)item.pinned=!item.pinned;return Boolean(item?.pinned);},
      rename:async(id,title)=>{scheduledSessions=scheduledSessions.map(x=>x.sessionId===id?{...x,title}:x);},
      delete:async id=>{scheduledSessions=scheduledSessions.filter(x=>x.sessionId!==id);},
      archiveSession:async id=>{scheduledSessions=scheduledSessions.filter(x=>x.sessionId!==id);},
      messages:async()=>[]},
    todos:{
      list:async()=>({ok:true,data:{todos}}),onChanged:subscribe,
      add:async (_root,title)=>{const item={id:1+Math.max(0,...todos.map(t=>t.id)),title,status:'open',createdAt:Date.now()};todos=[...todos,item];return {ok:true,data:item};},
      toggle:async(_root,id)=>{todos=todos.map(item=>item.id===id?{...item,status:item.status==='done'?'open':'done'}:item);return {ok:true};},
      update:async(_root,id,title)=>{todos=todos.map(item=>item.id===id?{...item,title}:item);return {ok:true};},
      remove:async(_root,id)=>{todos=todos.filter(item=>item.id!==id);return {ok:true};},
    },

    turnFileChanges:{
      list:async()=>[{...turnChanges,files:turnChanges.files.map(file=>({...file,state:changeState}))}],
      details:async()=>turnChangeDetails,onChange:listener=>on(fileChanges,listener),onError:subscribe,
      apply:async(_root,_session,_id,action)=>{changeState=action==='undo'?'reverted':'applied';show(fileChanges);},
    },
    assets:{
      list:async()=>files,onChange:subscribe,release:asyncNoop,
      openers:async()=>[],
      act:async(root,target,action)=>{
        if(action==='copyPath'){await navigator.clipboard.writeText(target.path??root);return;}
        throw Error('这是网页示例。请在工作台里预览，不会打开本机应用。');
      },
      diagram:async(source)=>renderArchitecture(source),
      preview:async(_root,target)=>(target?.assetId==='12345678-1234-4234-a123-123456789012'||target?.path?.endsWith('发布看板.html'))?{
        kind:'page',name:'发布看板.html',path:'/demo/星舟/发布看板.html',url:'example-board.html',mime:'text/html',standalone:true,
        stamp:{assetId:'12345678-1234-4234-a123-123456789012',version:1,title:'发布看板.html',display:'inline'},
      }:target?.path?.endsWith('release-checklist.md')||target?.assetId===files[0].assetId||target?.path?.endsWith(files[0].filename)?{
        kind:'document',name:target?.assetId===files[0].assetId?'发布摘要.md':'发布检查清单.md',path:'/demo/星舟/docs/release-checklist.md',mime:'text/markdown',
        extractedText:'星舟 · 发布检查清单\n\n✓ Windows 端验收通过\n✓ 打包产物已核对\n○ 更新说明待整理',
      }:({kind:'image',name:files[1].filename,path:`${session.projectPath}/${files[1].filename}`,url:energyImage,mime:'image/png',stamp:files[1]}),
    },
    settings:{webAccess:{get:async()=>web,canReuseDeepSeekKey:async()=>true,
      update:async change=>{
        if(change.action==='saveKey')web={...web,keys:{...web.keys,[change.provider]:change.key?'demo-'+change.provider:''}};
        else if(change.action==='select')web={...web,provider:change.provider};
        else web={...web,fetchProvider:change.provider};
        return web;
      },
      useDeepSeekKey:async()=>{web={...web,keys:{...web.keys,deepseek:'demo-deepseek'}};return web;},
      },
      fetchBalance:async()=>({balance_infos:[{currency:'CNY',total_balance:'32.80'}]}),
      get:async()=>({...(imageFixture?{nativeAi,apiProviders:imageProviders}:{}),mobileConnectionGuideDismissed:new URLSearchParams(location.search).get('reference')!=='mobile-guide' }),set:async(key,value)=>{if(imageFixture&&key==="nativeAi")nativeAi={...nativeAi,...structuredClone(value.changes)}},getThinkingLevels:async model=>deepseekLevels[model]??deepseekLevels['deepseek-flash']},
    provider:{onAuthEvent:subscribe,onUsageChanged:subscribe,watchUsage:asyncNoop,
      usage:async providerId=>({ok:true,providerId,rows:providerId==='deepseek'?[{label:'balance',unit:'money',value:'32.80',currency:'CNY'}]:
        [{label:'quota',unit:'remainingPercent',value:'72',windowSeconds:18000},{label:'quota',unit:'remainingPercent',value:'86',windowSeconds:604800}],
        codex:(await window.electronAPI.provider.codexQuota()).quota}),
      codexQuota:async()=>({ok:true,quota:{plan:'pro',
        primary:{usedPercent:28,windowSeconds:18000,resetAt:1796715000,reached:false},
        secondary:{usedPercent:14,windowSeconds:604800,resetAt:1797058800,reached:false},
        credits:{available:1,items:[{id:'film-credit',expiresAt:'2026-12-22T12:00:00+08:00'}]},fetchedAt:1796700000}})},
    win:{isMaximized:async()=>false,onMaximizedChanged:subscribe},
  };
  Object.assign(window,{
    filmFixture:{
      reset:()=>{epoch++;clearTask();changeState='applied';connected=false;allowed=false;projects=[];workspaceFolders.clear();pins={[pinSessionId]:examplePins()};drafts.clear();todos=[];scheduledSessions=[{...session}];web=makeWebConfig();voiceEnabled=true;mobileWeb=initialMobile(47778);mobileTerminal=initialMobile(47777);self={id:'demo-mac',name:'示例 MacBook',discoverable:false};ignore=defaultIgnore;local.enabled=false;link.mode='remote';link.address=host;link.state='connected';delete link.recovery;delete link.canRestartService;link.access.manage=current==='mac';
        changeView({generation:'demo-'+epoch,replyCount:0,busy:false,messages:[],turnId:undefined});show(deviceChanges);},
      attachLocal:()=>{connected=true;link.mode='local';link.address='http://127.0.0.1:47779';changeView({});},
      serviceRecovery:()=>{
        epoch++;clearTask();connected=true;link.mode='remote';link.address=host;
        link.state='offline';link.recovery='stopped';link.canRestartService=true;link.access.manage=true;
        savedHosts.set(link.instanceId,{instanceId:link.instanceId,address:host});
        changeView({busy:false,messages:[addMessage('assistant','这份示例对话保留在原主机。')]});show(deviceChanges);
      },
      taskDemo:(snapshot=false)=>{
        epoch++;clearTask();taskMode=true;allowed=true;local.enabled=true;connected=true;
        link.mode='remote';link.address=host;changeView({busy:false,turnId:undefined,messages:[],replyCount:0});
        if(snapshot){
          const timestamp=Date.now();
          topic={id:'demo-windows-check',title:taskTitle,state:'running',summary:'已找到记录',updatedAt:timestamp,
            progress:[{id:'sent',text:taskStarted,timestamp},{id:'checking',text:taskProgress,timestamp}]};
          topicMessages=[addMessage('user',query),addMessage('assistant',taskStarted)];
          changeView({messages:topicMessages});
          finishTask();
        }
      },
      openSetup:()=>{epoch++;clearTask();connected=false;allowed=false;local.enabled=false;changeView({busy:false,turnId:undefined,messages:[],replyCount:0});},
      voice:action=>audio.forEach(listener=>listener(action)),
      reply:text=>append(addMessage('assistant',text),{busy:false,turnId:undefined,replyCount:view.replyCount+1}),
    },
  });
}
