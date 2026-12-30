const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||"playwright-core");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME});
 try{
 for(const width of [1120,390]){
 const page=await browser.newPage({viewport:{width,height:820},reducedMotion:"reduce"});
 page.setDefaultTimeout(7000);
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto(new URL("demo/guide.html?scene=library&theme="+(width===390?"dark":"light"),process.env.EM_DEMO_URL).href);
 const root=page.locator(".lib-page"),modal=root.locator("dialog[open]");
 const click=(name,scope=root)=>scope.getByRole("button",{name,exact:true}).click();
 const row=name=>root.locator(".lib-entry").filter({hasText:name});
 await row("文档").waitFor();
 await click("更多"); await click("新建文件夹",modal);
 await modal.locator("input").fill("旅行");await click("确定",modal);
 await row("旅行").waitFor();
 await root.locator('input[type="file"]').setInputFiles({name:"清单.txt",mimeType:"text/plain",buffer:Buffer.from("西湖")});
 await row("清单.txt").waitFor();
 await click("详情",row("清单.txt"));await click("预览",modal);
 await modal.getByText("西湖").waitFor();
 await click("移动或重命名",modal);await modal.locator("input").fill("旅行/清单.txt");await click("确定",modal);
 await modal.waitFor({state:"hidden"});
 await root.locator(".lib-search input").fill("清单");
 await row("旅行/清单.txt").waitFor();
 await click("详情",row("清单.txt"));await click("移入回收站",modal);await click("移入回收站",modal);
 await click("更多"); await click("回收站",modal);await click("恢复",row("清单.txt"));await click("确定",modal);await modal.waitFor({state:"hidden"});
 await page.locator(".mintbot-paper-navigation button").click();await row("旅行").waitFor();
 await click("类型筛选");await click("文档",modal);await row("清单.txt").waitFor();
 assert(await root.evaluate(n=>n.scrollWidth<=n.clientWidth+1));assert.deepEqual(errors,[]);
 if(process.env.LIB_PREVIEW)await page.screenshot({path:process.env.LIB_PREVIEW+"/"+width+".png"});
 await page.close()
 }
 console.log("PASS library browse create upload move search preview trash restore filter")
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
