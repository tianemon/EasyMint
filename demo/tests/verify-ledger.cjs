const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||"playwright-core");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME});
 try{
 for(const width of [1120,390]){
 const page=await browser.newPage({viewport:{width,height:820},reducedMotion:"reduce"});
 page.setDefaultTimeout(6000);
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto(new URL("demo/guide.html?scene=ledger&theme="+(width===390?"dark":"light"),process.env.EM_DEMO_URL).href);
 const root=page.locator(".lg-page");
 const click=name=>root.getByRole("button",{name,exact:true}).click();
 const total=value=>root.locator(".lg-primary").getByText(value.replace(/\.00$/, ""),{exact:true}).waitFor();
 await total("228.00");
 await click("记一笔");
 const form=root.locator(".lg-form");
 await form.getByLabel("金额").fill("12.50");
 await form.getByLabel("备注").fill("咖啡");
 await form.getByLabel("分类").fill("餐饮");
 await click("保存");await total("240.50");
 await root.locator(".lg-row").filter({hasText:"咖啡"}).click();
 await form.getByLabel("金额").fill("15");
 await click("保存");await total("243.00");
 await click("统计");await root.getByText("CNY 83",{exact:true}).click();
 await root.locator(".lg-row").filter({hasText:"咖啡"}).click();await click("作废");await total("228.00");
 await click("已作废");await root.locator(".lg-row").filter({hasText:"咖啡"}).click();await click("恢复");await total("243.00");
 assert(await root.evaluate(n=>n.scrollWidth<=n.clientWidth+1));assert.deepEqual(errors,[]);
 if(process.env.LEDGER_PREVIEW)await page.screenshot({path:process.env.LEDGER_PREVIEW+"/"+width+".png"});
 await page.close()
 }
 console.log("PASS ledger add edit drill-down void restore");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
