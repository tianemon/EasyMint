import {pluginSample} from "./plugins";
import { paperSample } from "./paper";
// Only the test transport and scan event are replaced. The Expo entry, App, screens,
// view models, navigation, UI resources and typography all come from the mobile tag.
const demo = require("./sample.json");
const plugins=pluginSample({samples:!!demo.plugins,changed:()=>event?.onEvent({channel:"mintbot:changed"})});
const demoId = demo.delivery?.name?.endsWith(".html") ? "html" : demo.delivery ? "gufa" : "bakery";
let draft = null;
const sentImages = new Map();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let scanned = false,
  sequence = 1,
  messages = [],
  event;
const instanceId = "demo-" + demoId;
const profile = {name:"MiBo",style:"energy"};
if (demo.portraits) publish("assistant","今天想换个形象吗？");
const stub = () => () => {};
export const device = {
  version: 1,
  pcName: demo.pc,
  pcId: "bread",
  addresses: ["192.0.2.8"],
  port: 47777,
  sharedSecret: "offline-example-only",
  deviceId: "phone",
  phoneId: "phone",
  pairedAt: Date.now(),
};
export async function pairWithPc(_target, _name, display) {
  display(demo.code);
  await sleep(10500);
  return device;
}
export class RemoteClient {
  onStatus(fn) {
    this.status = fn;
    return () => {};
  }
  onEvent = stub;
  onPairingRevoked = stub;
  async connect() {
    this.status("connected");
  }
  close() {}
  async command(op) {
    if (op === "schedule.list") return [{id:"local-demo",title:"整理周末清单",kind:"reminder",
      revision:1,state:"active",nextAt:null,schedule:{repeat:"weekly",weekday:5,time:"18:30",timeZone:"Asia/Shanghai"}}];
    if (op === "capability.models")
      return { models: [], features: { projectBrowse: true } };
    if (op === "mibo.pairing") {
      await sleep(6100);
      return {
        url: "https://demo.invalid",
        invite: "offline",
        fingerprint: "example",
        instanceId,
      };
    }
    if (op.startsWith("project.list"))
      return [
        {
          id: "bread",
          name: demo.project,
          path: "/Demo/" + demo.project,
          open: true,
          isOpen: true,
        },
      ];
    if (op === "session.list")
      return [
        {
          title: demo.session,
          sessionId: "menu",
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
      ];
    return [];
  }
}
export class MiBoError extends Error {}
export async function pairWithMiBo() {
  return {
    version: 1,
    url: "https://demo.invalid",
    instanceId,
    deviceId: "phone",
    credential: "offline-example-only",
    pairedAt: Date.now(),
    fingerprint: "example",
  };
}
const extensions={notes:true,journal:true,ledger:true,library:true};
const paper=paperSample(()=>event?.onEvent({channel:"mintbot:changed"}),text=>{
  messages.push({role:"user",text,ref:"q"+sequence++,timestamp:Date.now()});
},extensions);
export class MiBoLink {
  constructor(pairing) {
    this.pairing = pairing;
  }
  matchesPairing(value) {
    return this.pairing === value;
  }
  matchesInstance(id) {
    return id === instanceId;
  }
  subscribeEvents(h) {
    event = h;
    setTimeout(() => h.onState(true), 80);
    return () => {};
  }
  retryNow() {
    event?.onState(true);
  }
  suspend() {}
  watchThrows = stub;
  async status() {
    return {
      instanceId,
      protocol: 1,
      state: "connected",
      providerConfigured: true,
      ...(demo.portraits && {appearanceStyle:profile.style}),
      hostRuntime: {deploymentMode:"local",host:{hostname:"Mac"}},
      remoteAccess: {version:1,enabled:false},
      access: { manage: !demo.portraits, projects: true },
    };
  }
  async rpc(method, args) {
    if (demo.portraits && method === "providers") return {current:null,configs:{},revision:"demo"};
    if (demo.portraits && method === "read-memory") return {file:"",content:"",hash:"demo"};
    if (demo.portraits && method === "role-settings") return {rules:"",revision:"demo"};
    if (demo.portraits && method === "profile") return {...profile};
    if (demo.portraits && method === "save-appearance") {
      profile.style = args[0].style;
      sequence++;
      event?.onEvent({channel:"mintbot:settings-changed"});
      return profile.style;
    }
    if(method==="plugins")return plugins(args[0]);
    if(method==="plugin-runtime")return plugins.runtime(args[0]);
    if (method === "set-extension") {
      const {id,enabled}=args[0];
      extensions[id]=enabled;
      sequence++;
      event?.onEvent({channel:"mintbot:changed"});
      return enabled;
    }
    if (method === "paper") return paper(args[0]);
    if (method === "list-todos") return [];
    if (method === "unread") return 0;
    if (method === "add-attachments" && demoId === "gufa") {
      const [{ name, type, data }] = args[0];
      if (!type?.startsWith("image/")) throw Error("演示使用一张截图。");
      draft = { name, url: "data:" + type + ";base64," + data };
      return true;
    }
    if (method === "remove-attachment") {
      draft = null;
      return true;
    }
    if (method === "attachment-image") return draft?.url;
    if (method === "sent-attachment-images")
      return sentImages.get(args[0]) || [];
    if (method === "view")
      return {
        profile: {...profile},
        sequence,
        generation: demoId,
        hasOlder: false,
        target: null,
        busy: false,
        supportsTodos: true,
        pluginDirectory:plugins.directory, paperVersion: 1, extensions: {...extensions}, paperChange:String(sequence),
        supportsMessageReply: true,
        supportsContinuousChat: true,
        messages: [...messages],
        draftAttachments: draft
          ? [
              {
                name: draft.name,
                id: "screen",
                fingerprint: "demo-shot",
                isImage: true,
              },
            ]
          : [],
      };
    if (method === "send") {
      // Let the real Android composer and outbox initiate the turn.
      const { text, requestId } = args[0];
      if (messages.some((m) => m.requestId === requestId)) return "recorded";
      const ref = publish(
        "user",
        text,
        requestId,
        draft ? { imageCount: 1 } : {},
      );
      if (draft) {
        sentImages.set(ref, [draft.url]);
        draft = null;
      }
      // Leave time to capture each independent device state even on a slow AVD.
      setTimeout(() => publish("assistant", demo.receipt), 8000);
      setTimeout(
        () =>
          publish(
            "assistant",
            demo.result,
            undefined,
            demo.delivery
              ? {
                  files: [
                    {
                      id: "revised",
                      path: demo.delivery.name,
                      size: demo.delivery.size,
                    },
                  ],
                }
              : {},
          ),
        16000,
      );
      return "accepted";
    }
    return [];
  }
  async openDelivery(id) {
    if (
      id !== "revised" ||
      !demo.delivery ||
      !messages.some((m) => m.files?.some((f) => f.id === id))
    )
      throw Error("尚未收到文件");
    return demo.delivery;
  }
}
function publish(role, text, requestId, extra) {
  const ref = "msg" + sequence++;
  messages.push({
    role,
    ref,
    text,
    requestId,
    timestamp: Date.now(),
    ...extra,
  });
  event?.onEvent({ channel: "mintbot:changed" });
  return ref;
}
export function sampleCode() {
  const uri = scanned
    ? "easymint://mibo?h=192.0.2.8&p=47777"
    : "easymint://pair?h=192.0.2.8&p=47777&c=DEMO42";
  scanned = true;
  return uri;
}
