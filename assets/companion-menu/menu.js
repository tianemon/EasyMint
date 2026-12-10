const params=new URLSearchParams(location.search);
const items=Array.from(document.querySelectorAll("a"));
for(const item of items){
  const id=item.getAttribute("href");
  (item.querySelector("span")??item).textContent=params.get(id)??id;
  if(id==="toggle")item.setAttribute("aria-checked",String(params.get("checked")==="true"));
}
document.addEventListener("keydown",event=>{
  const index=items.indexOf(document.activeElement);
  const last=items.length-1;
  const next={ArrowDown:(index+1)%items.length,ArrowUp:index<0?last:(index+last)%items.length,Home:0,End:last}[event.key];
  if(next!==undefined){event.preventDefault();items[next].focus();}
  else if(event.key===" "&&index>=0){event.preventDefault();items[index].click();}
});
