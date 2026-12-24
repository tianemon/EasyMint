function e(e,t){function n(e,r,i=0,a=``){let o=e.content??[],s=[`listItem`,`taskItem`].includes(e.type),c=o.map((t,i)=>n(t,r+Number(s),i,e.type)),l=c.join(``);switch(e.type){case`doc`:return c.join(`

`);case`heading`:return`#`.repeat(Number(e.attrs?.level??1))+` `+l;case`text`:return(e.marks??[]).reduce((e,t)=>{if(t.type===`link`)return`[`+e+`](`+t.attrs?.href+`)`;let n={bold:`**`,italic:`_`,strike:`~~`,code:"`"}[t.type]??``;return n+e+n},e.text??``);case`hardBreak`:return`  
`;case`horizontalRule`:return`---`;case`blockquote`:return c.join(`

`).split(`
`).map(e=>`> `+e).join(`
`);case`codeBlock`:return"```"+(e.attrs?.language??``)+`
`+l+"\n```";case`orderedList`:case`bulletList`:case`taskList`:return c.join(`
`);case`listItem`:case`taskItem`:{let t=e.type===`taskItem`?e.attrs?.checked?`- [x] `:`- [ ] `:a===`orderedList`?i+1+`. `:`- `;return`  `.repeat(r)+t+c.join(`
`)}case`image`:case`attachment`:return(e.type===`image`?`!`:``)+`[`+e.attrs?.name+`](`+encodeURI(t.get(String(e.attrs?.assetId))??``)+`)`;default:return l}}return n(e,0)+`
`}export{e as markdown};