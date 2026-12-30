// The transparent companion menu has a same-origin CSP and no renderer bundle.
// Keep only the selected Lucide symbols. No font/emoji or runtime React dependency.
import {readFileSync,writeFileSync} from "node:fs";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import * as lucide from "lucide-react";

const icons={
  motion:"PersonStanding", face:"Smile", props:"Box", routines:"Clapperboard", back:"CornerUpLeft",
  greet:"HandHeart", wave:"Hand", high_five:"HandHelping", offer_hand:"Handshake",
  nod:"ChevronsDown", bow:"ArrowDownFromLine", tilt:"CircleHelp", peek:"ScanEye",
  joy:"PartyPopper", smile:"SmilePlus", shy:"Heart", blink:"EyeClosed", surprise:"Sparkles",
  angry:"Angry", sulk:"Frown", glance:"Eye", offer_rose:"Flower", offer_bouquet:"Flower2",
  rip_icon:"FileX2", hammer_crack:"Hammer", glass_climb:"AppWindow", take_seat:"Armchair",
  thank_you:"HeartHandshake", ponder:"Lightbulb", cheer_on:"Megaphone", goodnight:"MoonStar",
};
const page=new URL("../assets/companion-menu/drag-wheel.html",import.meta.url);
const input=readFileSync(page,"utf8");
const symbols=Object.entries(icons).map(([id,name])=>{
  const icon=renderToStaticMarkup(createElement(lucide[name]));
  return '<symbol id="pet-'+id+'" viewBox="0 0 24 24">'+icon.slice(icon.indexOf(">")+1,-6)+'</symbol>';
});
const start="<!-- Lucide wheel symbols -->",end="<!-- End wheel symbols -->";
const header=readFileSync(new URL("../node_modules/lucide-react/LICENSE",import.meta.url),"utf8").replaceAll("---","").trim();
const sprite=[start,"<!--\n"+header+"\n-->",'<svg width="0" height="0" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs>',
  ...symbols,"</defs></svg>",end].join("\n");
const output=input.includes(start)?input.slice(0,input.indexOf(start))+sprite+input.slice(input.indexOf(end)+end.length)
  :input.replace("</body>",sprite+"\n</body>");
if(process.argv.includes("--check")){
  if(input!==output)throw new Error("Refresh the MiBo wheel symbols with node scripts/build-mibo-wheel-icons.mjs");
}else writeFileSync(page,output);
