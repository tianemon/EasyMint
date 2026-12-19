const params=new URLSearchParams(location.search);
const main=document.querySelector("main"),hub=document.querySelector(".hub"),ring=document.querySelector(".ring");
const icons={motion:"↗",face:"☺",props:"✧",greet:"🙋",wave:"👋",high_five:"🙌",offer_hand:"🤝",nod:"🙂‍↕️",bow:"🙇",tilt:"🤔",peek:"🫣",
 joy:"🥳",smile:"😊",shy:"☺️",blink:"😉",surprise:"😮",angry:"😤",sulk:"😒",glance:"👀",
 offer_rose:"🌹",offer_bouquet:"💐",rip_icon:"📄",hammer_crack:"🔨",glass_climb:"🪟",take_seat:"🪑"};
let dispatched=false,keyboardMode=false;
document.title=params.get("wheel")||"MiBo";
main.setAttribute("aria-label",document.title);
main.tabIndex=-1;
const ns="http://www.w3.org/2000/svg",center=132,outer=132,inner=51;
function svg(tag,attrs){
  const element=document.createElementNS(ns,tag);
  for(const [name,value] of Object.entries(attrs))element.setAttribute(name,String(value));
  return element;
}
function point(radius,angle){
  return [center+radius*Math.sin(angle),center-radius*Math.cos(angle)].map(n=>n.toFixed(3)).join(" ");
}
function wedge(start,end){
  return "M"+point(outer,start)+"A132 132 0 0 1 "+point(outer,end)
    +"L"+point(inner,end)+"A51 51 0 0 0 "+point(inner,start)+"Z";
}
function navigate(action){
  if(dispatched)return;
  dispatched=true;
  location.assign(action);
}
function item(icon,label,click,back=false){
  const button=document.createElement("button"),mark=document.createElement("span");
  button.type="button";
  button.className=back?"item back":"item";
  if(back)button.setAttribute("aria-label",params.get("back")||"Back");
  mark.textContent=icon;
  mark.setAttribute("aria-hidden","true");
  if(icon)button.append(mark);
  button.append(label);
  button.onclick=event=>{if(event.button===0&&!dispatched)click();};
  return button;
}
function focusKeyboardItem(button){
  if(!button)return;
  button.focus();
  [...main.querySelectorAll(".sector")].forEach((sector,index)=>{
    sector.classList.toggle("keyboard",ring.children[index]===button);
  });
}
function display(level,label,items,back){
  hub.textContent=label;
  ring.dataset.level=level;
  ring.dataset.count=String(items.length);
  ring.replaceChildren(...items,...(back?[item("","↩",categories,true)]:[]));
  const wheel=svg("svg",{class:"slices",viewBox:"0 0 264 264","aria-hidden":true});
  const boundaries=svg("g",{class:"boundaries"});
  const step=2*Math.PI/items.length;
  items.forEach((button,index)=>{
    const start=(index-.5)*step,end=start+step;
    // Dividers sit inside the annulus; the clickable sectors share exact boundaries.
    const sector=svg("path",{class:"sector",d:wedge(start,end)});
    sector.addEventListener("click",event=>{if(event.button===0){event.stopPropagation();button.click();}});
    button.addEventListener("focus",()=>sector.classList.toggle("keyboard",keyboardMode));
    button.addEventListener("blur",()=>sector.classList.remove("keyboard"));
    wheel.append(sector);
    boundaries.append(svg("path",{d:"M"+point(inner+8,start)+"L"+point(outer-8,start)}));
  });
  wheel.append(boundaries);
  main.querySelector(".slices")?.remove();
  main.prepend(wheel);
  if(keyboardMode)focusKeyboardItem(ring.firstElementChild);
  else main.focus({preventScroll:true});
}
function categories(){
  display("category","MiBo",["motion","face","props"].map(group=>item(icons[group],params.get(group),()=>actions(group))));
}
function actions(group){
  display("action",params.get(group),params.getAll(group+"Item").map(entry=>{
    const sep=entry.indexOf(":"),id=entry.slice(0,sep);
    return item(icons[id],entry.slice(sep+1),()=>navigate(id));
  }),true);
}
categories();
function usePointer(event){
  keyboardMode=false;
  main.querySelector(".sector.keyboard")?.classList.remove("keyboard");
  if(event.type==="pointermove")main.querySelector(".slices")?.setAttribute("data-pointer","");
}
document.addEventListener("pointermove",usePointer);
document.addEventListener("pointerdown",usePointer);
document.addEventListener("keydown",event=>{
  if(event.key==="Tab")keyboardMode=true;
  const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
  if(step===undefined)return;
  const options=[...ring.children];
  if(!options.length)return;
  const current=options.indexOf(document.activeElement);
  keyboardMode=true;
  main.querySelector(".slices")?.removeAttribute("data-pointer");
  event.preventDefault();
  focusKeyboardItem(options[current<0?(step>0?0:options.length-1):(current+step+options.length)%options.length]);
});
document.addEventListener("click",event=>{
  if(event.button===0&&!event.target?.closest?.(".item"))navigate("close");
});
