// Authoring only. The desktop accepts the generated JSON, never this program.
// node scripts/mibo-pet-pack-example.mjs [--stage] > pack.json
const greet = (side, intensity) => ({
  id: "hello_" + side,
  steps: [
    // Handedness belongs to MiBo. A gaze target names the viewer's side.
    {action: "glance", target: side === "left" ? "right" : "left", durationMs: 310, intensity: .46},
    {action: "wave", side, intensity, durationMs: 830, repeat: 2, parallel: [
      {action: "blink", side}, {action: "smile", intensity: .58}
    ]},
    {action: "bow", durationMs: 695, intensity: .51, parallel: [{action: "smile", intensity: .74}]}
  ]
});
const smile = {action:"smile",intensity:.59};
const stage = [
  {id:"stage_iron",steps:[
    {action:"glance",target:"right",durationMs:425,intensity:.55},
    {action:"hammer_crack",durationMs:2650,holdMs:176},
    {action:"glance",target:"down",durationMs:450,intensity:.64},
    {action:"shy",durationMs:1330,intensity:.81},
  ]},
  {id:"stage_peek",steps:[
    {action:"look_away",durationMs:309,holdMs:380},
    {action:"glance",target:"front",durationMs:700,holdMs:150,intensity:.84},
    {action:"look_back",durationMs:350,parallel:[smile]},
    {action:"wave",side:"left",durationMs:820,parallel:[smile,{action:"blink",side:"right"}]},
  ]},
  {id:"stage_encore",steps:[
    {action:"wave",side:"both",repeat:2,durationMs:709,parallel:[smile]},
    {action:"joy",durationMs:1090},
    {action:"bow",holdMs:119,durationMs:813,parallel:[{action:"blink"},smile]},
  ]},
  {id:"stage_for_you",steps:[
    {action:"tilt",intensity:.44,durationMs:478,parallel:[smile]},
    {action:"offer_rose",durationMs:2180,holdMs:208},
    {action:"shy",durationMs:1120,intensity:.74},
  ]},
  {id:"stage_thanks",steps:[
    {action:"nod",intensity:.74,parallel:[smile]},
    {action:"offer_bouquet",holdMs:238},
    {action:"bow",durationMs:963,parallel:[{action:"blink"},smile]},
  ]},
  {id:"stage_window",steps:[
    {action:"glance",target:"up",durationMs:372,intensity:.72},
    {action:"glass_climb",durationMs:2564},
    {action:"surprise",durationMs:893,intensity:.84},
  ]},
  {id:"stage_oops",steps:[
    {action:"rip_icon",holdMs:155},
    {action:"glance",target:"down",durationMs:618,holdMs:194},
    {action:"bow",intensity:.82,parallel:[{action:"blink"}]},
  ]},
  {id:"stage_drowsy",steps:[
    {action:"chair_in",durationMs:594},
    {action:"sit",durationMs:803,holdMs:164},
    {action:"blink",durationMs:470,holdMs:695,parallel:[{action:"nod",intensity:.76}]},
    {action:"tilt",durationMs:741,parallel:[smile]},
    {action:"stand",durationMs:734},
    {action:"chair_out",durationMs:549},
  ]},
];
const pack=process.argv.includes("--stage")
  ? {version:1,id:"mibo_stage",release:1,clips:stage}
  : {version:1,id:"hello",release:2,clips:[greet("left",.66),greet("right",.91)]};
process.stdout.write(JSON.stringify(pack,null,2)+"\n");
