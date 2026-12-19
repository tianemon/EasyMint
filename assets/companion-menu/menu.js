const params=new URLSearchParams(location.search);
if(document.body.classList.contains("tray-menu")){
  const menu=document.querySelector("main");
  for(const [index,label] of params.getAll("item").entries()){
    const item=document.createElement("a");
    item.href="tray-action-"+index;
    item.setAttribute("role","menuitem");
    const caption=document.createElement("span");
    caption.textContent=label;
    item.append(caption);
    menu.append(item);
  }
}
let items=Array.from(document.querySelectorAll("a"));
for(const item of items){
  if(document.body.classList.contains("tray-menu"))continue;
  const id=item.getAttribute("href");
  (item.querySelector("span")??item).textContent=params.get(id)??id;
  if(id==="model")item.setAttribute("aria-checked",String(params.get("modelChecked")==="true"));
  if(id==="toggle")item.setAttribute("aria-checked",String(params.get("checked")==="true"));
}
document.addEventListener("keydown",event=>{
  const index=items.indexOf(document.activeElement);
  const last=items.length-1;
  const next={ArrowDown:(index+1)%items.length,ArrowUp:index<0?last:(index+last)%items.length,Home:0,End:last}[event.key];
  if(next!==undefined){event.preventDefault();items[next].focus();}
  else if(event.key===" "&&index>=0){event.preventDefault();items[index].click();}
});
