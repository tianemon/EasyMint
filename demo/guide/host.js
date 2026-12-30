import { piImportExample } from "./pi-import";
import {projectTools} from "./project-tools";
import { searchSessions, searchExample } from "./session-search";
import {pluginSample} from "./plugins";
import { paperSample } from "./paper";
import noteCover from "./note-cover.png?inline";
import { petPreviewAsset } from "./pet";
import { chatAppearanceFixture } from "./chat-appearance";
import { responses } from "./responses.js";
import { development } from "./development.js";

// A renderer-only, in-memory transport. Only explicit actions have an effect.
// No generic IPC forwarding or caller-controlled URLs.
export function install(scene, demo) {
  const { vals, settings, project, sessions, conv, start, model, sessionId } =
    responses(scene, demo);
  const studio = !!demo.prelude;
  const imageSample = new URLSearchParams(location.search).get("sample")==="image";
  const editorSample = new URLSearchParams(location.search).get("sample")==="mibo-editors";
  let memory = {file:"BOT_MEMORY.md", content:"周报按项目分组。", hash:"a".repeat(64)};
  let rules = {rules:"先写结论，再说明原因。",revision:"1"};
  const imagePath = "/demo/generated.png";
  const events = new Map();
  const fire = (key, ...data) => events.get(key)?.forEach((fn) => fn(...data));
  const paired = ![
    "start",
    "workspace",
    "compose",
    "setup",
    "bakery",
    "message",
  ].includes(scene);
  const host = "192.0.2.8",
    instanceId = "bakery";
  const link = {
    state: "connected",
    mode: "local",
    instanceId,
    deviceId:"mac",
    access: { manage: true, editRole: editorSample },
    address: "http://127.0.0.1:47779",
  };
  const local = {
    enabled: !["devices", "host"].includes(scene),
    commandsEnabled: false,
    instanceId,
    deviceId: "mac",
  };
  const device = {
    id: "mac",
    label: demo.pc,
    platform: "darwin",
    online: true,
    currentClient: true,
    access: { manage: true, projects: local.enabled },
  };
  const app = {
    online: 0,
    enabled: scene === "qr",
    running: scene === "qr",
    lanAddresses: [host],
    port: 47777,
  };
  const env = {
    ...vals["env.state"],
    report: {
      items: [],
      probedAt: start,
      distro: { id: "darwin", autoInstallable: true },
    },
  };
  const preview = {
    id: 1,
    title: demo.project,
    url: studio
      ? "http://127.0.0.1:4173/index.html"
      : "http://127.0.0.1:4173/menu.html",
    loading: false,
    back: false,
    forward: false,
    agent: true,
  };
  let browser = { expanded: false, tabs: [], active: null };
  let slot;
  const openPage = () => {
    browser = { expanded: true, tabs: [preview], active: 1 };
    fire("linkBrowser.state", browser);
  };
  const web = {
    subscribe(listener) {
      return on("linkBrowser.state", listener);
    },
    send(command) {
      if (command.action === "bounds" && browser.expanded && browser.active) {
        if (!slot) {
          slot = document.createElement("iframe");
          slot.title = demo.project;
          // Studio resolves this fixed path to a local file in the capture browser only.
          // No project file, host directory or arbitrary URL is served by the site.
          slot.src = studio
            ? "./gufa-local.html"
            : "./menu.html" + (scene === "updated" ? "?sale=1" : "");
          slot.style.cssText =
            "position:fixed;z-index:2147483500;border:0;display:block;";
          document.body.append(slot);
        }
        const { x, y, width, height } = command;
        Object.assign(slot.style, {
          left: x + "px",
          top: y + "px",
          width: width + "px",
          height: height + "px",
        });
        return;
      }
      if (command.action === "expand") return openPage();
      if (command.action === "reload" && slot) {
        slot.src = slot.src;
        return;
      }
      if (command.action === "collapse" || command.action === "close") {
        slot?.remove();
        slot = null;
        browser = { expanded: false, tabs: [], active: null };
        fire("linkBrowser.state", browser);
      }
    },
  };
  const botImages={enabled:true,source:"own",nativeAi:{},apiProviders:{current:null,configs:{}},catalog:{chat:[],image:[],relay:[]}};
  const profile = vals["mintBot.profile"];
  const appearance=chatAppearanceFixture(profile.style);
  let view = {
    profile,
    generation: "guide",
    sequence: 1,
    replyCount: 0,
    hasOlder: false,
    busy: false,
    messages: [],
    target: null,
    draftAttachments: [],
    supportsMessageReply: true,
    supportsTodos: true,
    paperVersion: 1,
    extensions: { notes:true,journal:true,ledger:true,library:true },
  };
  const status = {
    enabled: true,
    generation: "guide",
    revision: 1,
    link: paired ? link : { state: "unconfigured" },
  };
  const lan = { host: null, addresses: [host], port: 47779 };
  if (scene !== "host") lan.host = host;
  Object.assign(vals, {
    "mintBot.availability": status,
    "mintBot.view": view,
    "mintBot.listTasks": [],
    "mintBot.models": [],
    "mintBot.voiceAlpha.calls": [],
    "mintBot.voiceAlpha.available": false,
    "mintBot.voiceAlpha.otherWindowCall": null,
    "mintBot.devices": [device],
    "mintBot.deviceSettings": {
      connection: link,
      localProjects: local,
      lan,
      remoteAccess: {enabled:false,state:"off"},
      canInvite: true,
    },
    "mintBot.mobilePairingTarget": {
      enabled: true,
      hosts: [host],
      port: app.port,
    },
    "env.probe": env,
    "env.state": env,
    "mobileTerminal.getStatus": app,
    "mobileTerminal.listDevices": [],
    "mobileWeb.getStatus": {
      enabled: false,
      running: false,
      port: 47778,
      lanAddresses: [host],
    },
    "project.checkDir": { conflict: false },
    "project.create": project,
    "project.saveProfile": { ok: true, creationRevision: "a".repeat(64) },
    "file.readTree": {
      nodes: [
        ...(studio
          ? ["android", "web"].map((name) => ({
              name,
              path: project.path + "/" + name,
              isDirectory: true,
            }))
          : []),
        {
          name: demo.file,
          path: project.path + "/" + demo.file,
          isDirectory: false,
        },
      ],
    },
    "file.inspectProjectFile": {
      ok: true,
      kind: studio ? "file" : "html",
      path: project.path + "/" + demo.file,
    },
    "provider.get": settings.apiProviders,
    "provider.usage": {
      ok: true,
      providerId: "deepseek",
      rows: [
        { label: "balance", currency: "CNY", value: "32.80", unit: "money" },
      ],
    },
    "composerDrafts.move": "",
    "device.getSelf": { id: "mac", name: demo.pc, discoverable: false },
    "device.listPaired": [],
    "device.listDiscovered": [],
    "agent.getPiProviders": [
      "deepseek",
      "openai",
      "openai-codex",
      "anthropic",
      "google",
      "zai",
      "moonshotai",
    ].map((id) => ({ id })),
    "agent.getPiProviderInfo": {
      name: "DeepSeek",
      apis: ["openai-completions"],
      baseUrl: "https://api.deepseek.com",
    },
    "provider.authStatus": [
      {
        providerId: "deepseek",
        name: "DeepSeek",
        type: null,
        supportsApiKey: true,
        supportsOAuth: false,
        hasCredential: false,
      },
    ],
    "settings.webAccess.get": {
      provider: "deepseek",
      fetchProvider: "off",
      keys: { deepseek: "", tavily: "", baidu: "", doubao: "" },
    },
    "settings.webAccess.canReuseDeepSeekKey": true,
    "agent.sendMessage": { sessionId, chatId: "guide" },
    "settings.fetchBalance": {
      balance_infos: [{ currency: "CNY", total_balance: "32.80" }],
    },
  });
  if (["start", "workspace", "compose"].includes(scene)) {
    vals["conv.list"] = [];
    vals["project.list"] = [];
  }
  if (scene === "configure" || scene === "choice")
    sessions[0].title = "配置 MiBo";
  if (scene === "choice")
    vals["conv.messages"] = conv([
      "请帮我配置 MiBo。我希望电脑和手机都能接上。",
      "这台电脑还没有连接 MiBo。你希望它在哪里运行？",
    ]);
  if (scene === "configure")
    vals["conv.messages"] = conv([
      "只在这台电脑上托管 MiBo，复用刚才的供应商，还要让我的手机接入。",
      "已在**烘焙室电脑**上启动 MiBo，沿用你的模型供应商。\n\n接下来，请在 MiBo 设置里检查局域网接入，并单独开启「操作项目」。",
    ]);
  function on(key, fn) {
    if (!events.has(key)) events.set(key, new Set());
    events.get(key).add(fn);
    return () => events.get(key)?.delete(fn);
  }
  const reply = (user, answer) => {
    view.messages.push(
      { role: "user", text: user, ref: "q" + view.sequence, timestamp: start },
      {
        role: "assistant",
        text: answer,
        ref: "r" + view.sequence,
        timestamp: start + 3000,
      },
    );
    view.sequence++;
    fire("mintBot.onChange");
  };
  if (scene === "connected")
    reply(
      "你连上哪台电脑了？",
      "烘焙室电脑在线。开启「操作项目」后，我就可以把工作交给这个项目的 Mint。",
    );
  if (scene === "dispatch" && imageSample) {
    view.busy=true;
    view.generatingImage="demo-image";
    view.messages.push({role:"user",text:"画一张应用图标",ref:"q1",timestamp:start});
    setTimeout(()=>{
      view.busy=false;
      delete view.generatingImage;
      view.messages.push({role:"assistant",ref:"r1",timestamp:start+3000,text:"画好了。",files:[{id:"sample",path:"mibo-image-11111111-1111-4111-8111-111111111111.png"}]});
      view.sequence++;
      fire("mintBot.onChange");
    },3600);
  } else if (scene === "dispatch") reply(demo.request, demo.result);
  function pair(kind) {
    const bot = kind === "mibo";
    const key = bot
      ? "mintBot.pendingMobilePairs"
      : "mobileTerminal.listPending";
    vals[key] = [
      {
        requestId: "example",
        deviceName: demo.phone,
        host: "https://192.0.2.8:47779",
        verificationCode: demo.code,
        expiresAt: Date.now() + 90000,
      },
    ];
    fire(bot ? "mintBot.onMobilePairRequest" : "mobileTerminal.onPairRequest");
  }
  // The demo transport advances cumulative message snapshots. The product
  // composer, outbox, conversation, Markdown renderer and file actions stay live.
  let nextSeq = 0;
  let pending;
  const turn = {
    manual: false,
    get sent() {
      return pending?.text;
    },
    advance() {
      return pending?.step();
    },
  };
  function send(projectPath, text, { tabId } = {}) {
    const id = { sessionId, chatId: "guide" };
    const stream = (type, payload = {}) =>
      fire("agent.onStream", {
        ...id,
        runId: id.chatId,
        seq: ++nextSeq,
        type,
        ...payload,
      });
    if(imageSample){
      const event={toolName:"generate_image",toolCallId:"sample-image-"+nextSeq};
      const input={prompt:text,size:"1080p",aspect_ratio:"9:16"};
      let step=0;
      const current={text,step(){
        if(pending!==current)return false;
        if(step===0){
          stream("turn_start");stream("message_start",{timestamp:Date.now()});
          stream("message",{blocks:[{type:"tool_use",id:event.toolCallId,name:event.toolName,input}],partial:false,stopReason:"toolUse"});
          stream("tool_progress",{...event,toolArgs:input});
        }else if(step===1){
          stream("tool_done",event);
          stream("tool_result",{...event,imagePath,content:"Saved image: "+imagePath,isError:false});
        }else{
          stream("message_start",{timestamp:Date.now()});
          stream("message",{blocks:[{type:"text",text:"已生成示例图片。"}],partial:false,stopReason:"stop"});
          stream("turn_end",{outcome:"completed",timestamp:Date.now()});
          fire("agent.onExit",{runId:id.chatId});pending=undefined;
          return false;
        }
        step++;
        if(!turn.manual)setTimeout(current.step,step===1?5600:400);
        return true;
      }};
      pending=current;
      if(!turn.manual)setTimeout(current.step,150);
      return id;
    }
    if (studio && turn.manual) {
      const run = development({
        stream,
        demo,
        openPage,
        closePage: () => web.send({ action: "collapse" }),
      });
      pending = {
        text,
        step() {
          const { done, value } = run.next();
          if (!done) return value;
          vals["conv.list"] = sessions;
          vals["conv.messages"] = conv([text, demo.answer]);
          stream("turn_end", { outcome: "completed", timestamp: Date.now() });
          fire("agent.onExit", { runId: id.chatId });
          pending = undefined;
          return false;
        },
      };
      return id;
    }
    // A hyperlink must be a complete Markdown token at every intermediate step.
    const lines = [];
    for (const unit of demo.answer.match(/\s*(?:\[[^\]]+\]\([^)]+\)|\S)/gu))
      lines.push((lines.at(-1) || "") + unit);
    let i = 0,
      timestamp;
    const current = {
      text,
      step() {
        if (current !== pending) return false;
        if (i === 0) {
          stream("turn_start");
        } else if (i === 1) {
          timestamp = Date.now();
          stream("message_start", { timestamp });
        } else if (i < lines.length + 2) {
          stream("message", {
            blocks: [{ type: "text", text: lines[i - 2] }],
            partial: i < lines.length + 1,
            timestamp,
            model,
            provider: "deepseek",
          });
        } else {
          vals["conv.list"] = sessions;
          vals["conv.messages"] = conv([text, demo.answer]);
          fire("agent.onChatSession", { ...id, projectPath, tabId });
          stream("turn_end", { outcome: "completed", timestamp: Date.now() });
          fire("agent.onExit", { runId: id.chatId });
          pending = undefined;
          return false;
        }
        i++;
        if (!turn.manual) setTimeout(current.step, i === 1 ? 400 : 72);
        return true;
      },
    };
    pending = current;
    if (!turn.manual) setTimeout(current.step, 100);
    return id;
  }
  const voiceSettings = {instanceId,scope:"local",provider:"qwen",voice:"yunshu",configured:false,
    profiles:{openai:{configured:false,voice:"marin"},qwen:{configured:false,voice:"yunshu"}}};
  const ssh={enabled:false,profiles:[]};
  const schedules=[];
  const plugins=pluginSample({samples:scene==="plugins",changed:()=>{
     view.sequence++;
     fire("mintBot.onChange");fire("mintBot.onProviderSettingsChanged");
  }});
  if(scene==="plugins")view.pluginDirectory=plugins.directory;
  const search = scene === "chatsearch" ? searchExample(sessions, conv, demo) : undefined;
  const projectExtensions=projectTools(project.path,scene==="projectplugins",sessionId);
  if(scene==="projectplugins"){
    const messages=conv(["把本轮改动列出来，我选几个文件让你复核。","这轮修改了菜单、样式和价格表。"]);
    messages[1].message.content.push({type:"tool_use",name:"render_ui",id:"ui1",input:{}},
      {type:"tool_result",name:"render_ui",tool_use_id:"ui1",content:JSON.stringify(projectExtensions.ref)});
    vals["conv.messages"]=messages;
  }
  const workingFolders=new Map();
  settings.importExternalSkills=false;
  const presets=["brand-tokens","code-review","dev-docs","software-health","ui-aesthetic","ui-ux-pro-max","untrusted-source-check"];
  const skillRows=presets.map(name=>({name,description:name,level:"builtin",source:"builtin",path:"/demo/skills/"+name,enabled:false}));
  skillRows.push({name:"mobile-preview",level:"project",source:"imported",importedFrom:"codex",path:"/demo/project/.codex/skills/mobile-preview",
    description:"核对手机上的布局和交互。",enabled:false,disableModelInvocation:true});

  const handlers = {
    "win.runWorkspaceCommand": id => {
      if (id === "settings") fire("win.onShowSettings");
      if (id === "about") fire("win.onShowAbout", false);
    },
    "skill.list":()=>structuredClone(skillRows.filter(row=>row.source!=="imported"||settings.importExternalSkills)),
    "skill.getStats":()=>({}),
    "skill.get":file=>({body:"示例技能 " + file.split("/").pop()}),
    "skill.toggle":(_name,value,file)=>{skillRows.find(row=>row.path===file).enabled=value;},
    "skill.restoreDefaults":()=>{settings.importExternalSkills=false;for(const row of skillRows)row.enabled=false;},
    "project.workspaces":(id,action)=>{
      let folders=workingFolders.get(id)??[];
      if(action.type==="add"&&!folders.length) folders=[{id:"mobile",path:"/Demo/星舟移动端",available:true}];
      if(action.type==="remove") folders=folders.filter(folder=>folder.id!==action.id);
      workingFolders.set(id,folders);
      return {folders};
    },
    ...(scene==="piimport"?{"settings.piImport":piImportExample,"dialog.openDirectory":()=>"/Demo/Relocated"}:{}),
    "conv.search": (_projectId, query) => searchSessions(vals["conv.list"], id => search?.get(id) ?? vals["conv.messages"], query),
    ...(search && {
      "conv.get": id => sessions.find(s => s.sessionId === id),
      "conv.messages": id => search.get(id) ?? [],
    }),
    "mintBot.plugins":plugins,"mintBot.pluginRuntime":plugins.runtime,"mintBot.pluginFrame":plugins.frame,
    "mintBot.releaseDeliveryPreview":plugins.release,
    "mintBot.paper": paperSample(()=>fire("mintBot.onChange"),text=>reply(text,"已收到这段笔记。这是离线示例。"),view.extensions,noteCover),
    "mintBot.setExtension":({id, enabled})=>{
      view.extensions[id] = enabled;
      view.paperChange = String(++view.sequence);
      fire("mintBot.onChange");
      return enabled;
    },
    ...(editorSample && {
      "mintBot.readMemory":()=>memory,
      "mintBot.saveMemory":(content,hash)=>{
        if(hash!==memory.hash)throw Error("记忆已更新");
        memory={...memory,content,hash:crypto.randomUUID().replaceAll("-","").repeat(2)};
        return memory;
      },
      "mintBot.roleSettings":()=>rules,
      "mintBot.saveRoleSettings":(next,revision)=>{
        if(revision!==rules.revision)throw Error("工作规则已更新");
        rules={rules:next?.rules??"",revision:crypto.randomUUID()};
        return rules;
      },
      "mintBot.personaSettings":()=>({bases:{maid:""},revision:"1",settings:{privateName:"",habits:[],characters:{}},unavailable:[]}),
    }),
    "mintBot.listTodos":()=>[],
    "scheduledTasks.list":()=>schedules,
    "scheduledTasks.options":()=>({projects:[{id:project.id,path:project.path,name:project.name}],models:[]}),
    "scheduledTasks.update":({action,id,input})=>{
      const task=schedules.find(row=>row.task.id===id)?.task;
      if(action==="create") schedules.push({task:{...input,id:crypto.randomUUID(),revision:1,nextAt:null,state:"active"},runs:[]});
      else if(task) {
        if(action==="edit")Object.assign(task,input);
        if(action==="pause"||action==="resume"||action==="end") task.state=action==="pause"?"paused":action==="end"?"ended":"active";
        task.revision++;
      }
      fire("scheduledTasks.onChanged");
    },
    "mintBot.voiceAlpha.settings":()=>voiceSettings,
    "mintBot.voiceAlpha.saveSettings":({action,provider,model,voice})=>{
      if(action==="select") Object.assign(voiceSettings,{provider,model,voice:voiceSettings.profiles[provider].voice});
      if(action==="voice") voiceSettings.voice=voiceSettings.profiles[provider].voice=voice;
      return voiceSettings;
    },
    "assets.preview":(_,target)=>imageSample&&target.path===imagePath?{kind:"image",mime:"image/png",name:"generated.png",path:imagePath,url:"./appicon-light.png"}:null,
    "agent.nativeAiModels":()=>({chat:[],image:[],relay:[]}),
    "settings.set": (key, value) => {
      if(key==="importExternalSkills"||key==="manageSkillEnabled")settings[key]=value;
      if(key==="nativeAi")settings.nativeAi={...settings.nativeAi,...value.changes};
      if (key === "apiProviders") settings.apiProviders = value;
      if (key === "setupComplete") settings.setupComplete = value;
    },
    "mintBot.providers":()=>botImages.apiProviders,
    "mintBot.importProvider":(_,id)=>{botImages.apiProviders.configs[id]={...settings.apiProviders.configs[id],apiKey:"",keyConfigured:true,keyLength:settings.apiProviders.configs[id].apiKey?.length};},
    "mintBot.hostWebSettings":()=>({instanceId,provider:"tavily",fetchProvider:"tavily",configured:{tavily:true},keyLengths:{tavily:29}}),
    "mintBot.imageSettings":()=>{
      const result=structuredClone(botImages);
      for(const item of result.nativeAi.customImages??[]){
        if(item.apiKey){item.keyConfigured=true;item.keyLength=item.apiKey.length;}
        item.apiKey="";
      }
      return result;
    },
    "mintBot.saveImageSettings":input=>Object.assign(input.changes?botImages.nativeAi:botImages,input.changes??input),
    "mintBot.previewDelivery":()=>({kind:"image",mime:"image/png",name:"generated.png",url:"./appicon-light.png"}),
    "mintBot.saveAppearance":style=>{profile.style=style;fire("mintBot.onChange");return style;},
    "mintBot.open": () => fire("mintBot.onWorkspaceView", true),
    "mintBot.openSetupChat": () => {
      location.replace("./guide.html?scene=choice");
    },
    "agent.respondAsk": (id, answers) => {
      if (id === "demo-start") {
        if (answers?.[0]?.values?.[0] === "local")
          location.replace("./guide.html?scene=configure");
        else location.replace("./guide.html?scene=setup");
      }
    },
    "mintBot.send": (text) => {
      reply(text, "这是离线演示。请用「周六面包摊」体验菜单和手机改价。");
      return { ok: true };
    },
    "mobileTerminal.createOffer": () => ({
      uri: "easymint://pair?h=192.0.2.8&p=47777&c=DEMO42",
      expiresAt: Date.now() + 90000,
    }),
    "mobileTerminal.setEnabled": (enabled) => {
      Object.assign(app, { enabled, running: enabled });
      return app;
    },
    "mintBot.deviceSettings": (action) => {
      if(action.action==="ssh-config"){
        const request=action.request;
        const entry=ssh.profiles.find(item=>item.id===request.id);
        if(request.action==="enable") ssh.enabled=request.enabled;
        if(request.action==="read") return {ssh:{server:entry}};
        if(request.action==="save"){
          const server={...request.server,id:request.id??crypto.randomUUID()};
          if(entry) Object.assign(entry,server); else ssh.profiles.push(server);
          return {ssh:{server}};
        }
        if(request.action==="remove") ssh.profiles=ssh.profiles.filter(item=>item.id!==request.id);
        if(request.action==="test") throw new Error("离线演示无法连接服务器");
        return {ssh:ssh.enabled?ssh:{enabled:false,profiles:[]}};
      }
      if (action.action === "connection") return vals["mintBot.deviceSettings"];
      if (action.action === "manage-projects")
        local.enabled = device.access.projects = action.enabled;
      if (action.action === "manage-device")
        local.commandsEnabled = action.enabled;
      if (action.action === "set-lan") lan.host = action.host;
      if (action.action === "set-remote-access" && action.enabled) lan.host??=action.host??lan.addresses[0];
      if (action.action === "set-remote-access") vals["mintBot.deviceSettings"].remoteAccess =
        {enabled:action.enabled,state:action.enabled?"waiting":"off"};
      return { status: "done" };
    },
    "assets.act": () => {
      openPage();
      return { ok: true };
    },
    "agent.sendMessage": send,
  };
  for (const [prefix, key] of [
    ["mintBot", "pendingMobilePairs"],
    ["mobileTerminal", "listPending"],
  ]) {
    for (const verb of ["accept", "reject"]) {
      handlers[
        prefix + "." + verb + (prefix === "mintBot" ? "MobilePair" : "Pair")
      ] = () => {
        vals[prefix + "." + key] = [];
        if (verb === "accept" && prefix === "mobileTerminal")
          vals["mobileTerminal.listDevices"] = [
            {
              id: "phone",
              deviceName: demo.phone,
              name: demo.phone,
              online: true,
              pairedAt: Date.now(),
            },
          ];
        return { ok: true };
      };
    }
  }
  const cache = new Map();
  const api = (base = "") =>
    new Proxy(() => {}, {
      get(_, key) {
        if (key === "then" || typeof key === "symbol") return;
        const id = base ? base + "." + key : key;
        if (id === "projectPlugins")return projectExtensions;
        if (id === "platform") return "darwin";
        if (id === "mintBot.petPreviewAsset") return petPreviewAsset;
        if (id === "linkBrowser") return web;
        if (id === "isWorkspaceWindow") return true;
        if (id === "isSecondaryWorkspace" || id === "isDev") return false;
        if(id==="mintBot.chatAvatar")return appearance.chatAvatar;
        if(id==="mintBot.desktopCompanion")return appearance.desktopCompanion;
        if (!cache.has(id)) cache.set(id, api(id));
        return cache.get(id);
      },
      apply(_, receiver, args) {
        if (base.endsWith(".subscribe")) return () => {};
        if (base === "onFirewallHint" || /\.on[A-Z]/.test(base)) return on(base, args.at(-1));
        const value = Object.hasOwn(handlers, base)
          ? handlers[base](...args)
          : vals[base];
        return value?.then?value.then(v=>structuredClone(v)):Promise.resolve(structuredClone(value));
      },
    });
  window.electronAPI = api();
  return {
    openPage,
    fire,
    pair,
    reply,
    turn,
    sessionId,
    settings,
    vals,
    project,
    model,
    conv,
  };
}
