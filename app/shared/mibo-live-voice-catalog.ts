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
  // Built-in additions listed in the December 18 Live API changelog.
  voice("bailin","Bailin","zh",undefined,"feminine"),voice("tanyang","Tanyang","zh",undefined,"masculine"),
  voice("senda","Senda","es","ES","feminine"),voice("lino","Lino","es","ES","masculine"),
  voice("yaz","Yaz","tr",undefined,"feminine"),voice("orkun","Orkun","tr",undefined,"masculine"),
  voice("sandeul","Sandeul","ko",undefined,"masculine"),voice("aabha","Aabha","en","IN","feminine"),
  voice("yomna","Yomna","ar","EG","feminine"),voice("nader","Nader","ar","EG","masculine"),
];
// https://help.aliyun.com/zh/model-studio/qwen-audio-live-client-events#session-update
// Presentation labels reflect listening feedback, not provider-supplied metadata.
const qwen = [
  voice("zhixia","知夏",undefined,undefined,"feminine"),
  voice("yunshu","云舒",undefined,undefined,"feminine"),
  voice("xiaoman","小满",undefined,undefined,"feminine"),
  voice("wanfeng","晚风",undefined,undefined,"feminine"),
  voice("qingyou","青柚",undefined,undefined,"feminine"),
  voice("poxiao","破晓",undefined,undefined,"masculine"),
  voice("maiya","麦芽",undefined,undefined,"feminine"),
  voice("wulong","乌龙",undefined,undefined,"masculine"),
  voice("xuesong","雪松",undefined,undefined,"masculine"),
];
export const liveVoiceCatalog:Readonly<Record<"openai"|"qwen",readonly LiveVoiceEntry[]>> = {openai,qwen};
export function isMiBoLiveVoice(provider:string,value:string):boolean {
  if(provider!=="openai"&&provider!=="qwen")return false;
  return (provider==="openai"&&value==="default")||liveVoiceCatalog[provider].some(item=>item.id===value);
}
