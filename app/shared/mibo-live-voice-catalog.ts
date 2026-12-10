// Provider wire IDs, not the list of an unrelated TTS/Omni model. Keep the
// allowlist and the selector in sync. Region is speaking style, not nationality.
export interface LiveVoiceEntry {
  id: string; name: string; language?: string; region?: string; presentation?: "feminine" | "masculine";
}
const voice = (id:string,name:string,language?:string,region?:string,presentation?:LiveVoiceEntry["presentation"]):LiveVoiceEntry =>
  ({id,name,language,region,presentation});

// https://developers.openai.com/api/reference/resources/live/methods/create
// https://developers.openai.com/api/docs/guides/live-conversations (Voice options)
const openai:LiveVoiceEntry[] = [
  ...["alloy","ash","ballad","cedar","coral","echo","marin","sage","shimmer","verse"].map(id=>voice(id,id.charAt(0).toUpperCase()+id.slice(1))),
  voice("pearl","Pearl","en","AU","feminine"),voice("quartz","Quartz","en","AU","feminine"),voice("ripple","Ripple","en","AU","masculine"),
  voice("halo","Halo","en","GB","feminine"),voice("vesper","Vesper","en","GB","masculine"),
  voice("willow","Willow","en","IE","feminine"),voice("stone","Stone","en","IE","masculine"),
  voice("gleam","Gleam","en","northAmerica","feminine"),voice("meridian","Meridian","en","northAmerica","masculine"),
  voice("beacon","Beacon","en","PH","masculine"),voice("delta","Delta","en","usSouth","feminine"),voice("cinder","Cinder","en","usSouth","masculine"),
  voice("bossa","Bossa","pt","BR","feminine"),voice("tempo","Tempo","pt","BR","masculine"),
  voice("calandria","Calandria","es","AR","feminine"),voice("compas","Compás","es","AR","masculine"),voice("hornero","Hornero","es","AR","masculine"),
  voice("luciernaga","Luciérnaga","es","MX","feminine"),voice("destello","Destello","es","MX","masculine"),
  voice("nuri","Nuri","de",undefined,"feminine"),voice("juni","Juni","de",undefined,"feminine"),voice("flitz","Flitz","de",undefined,"masculine"),
  voice("brise","Brise","fr",undefined,"feminine"),voice("sillage","Sillage","fr",undefined,"masculine"),
  voice("nira","Nira","hi",undefined,"feminine"),voice("harema","Harema","ja",undefined,"feminine"),voice("shida","Shida","ja",undefined,"masculine"),
  voice("noeul","Noeul","ko",undefined,"feminine"),
];
// https://help.aliyun.com/zh/model-studio/qwen-audio-live-client-events#session-update
// The Live guide publishes these nine ID/name pairs but no per-voice region or gender.
const qwen = [voice("zhixia","知夏"),voice("yunshu","云舒"),voice("xiaoman","小满"),voice("wanfeng","晚风"),voice("qingyou","青柚"),
  voice("poxiao","破晓"),voice("maiya","麦芽"),voice("wulong","乌龙"),voice("xuesong","雪松")];
export const liveVoiceCatalog:Readonly<Record<"openai"|"qwen",readonly LiveVoiceEntry[]>> = {openai,qwen};
export function isMiBoLiveVoice(provider:string,value:string):boolean {
  if(provider!=="openai"&&provider!=="qwen")return false;
  return (provider==="openai"&&["default","gentle","cool"].includes(value))||liveVoiceCatalog[provider].some(item=>item.id===value);
}
