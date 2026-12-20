const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
const url=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
(async()=>{
const b=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
try {
 const p=await b.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
 p.setDefaultTimeout(8000);
 await p.route('https://api.github.com/**',r=>r.fulfill({json:{tag_name:require('../versions.json').desktop,assets:[]}}));
 const errors=[],outside=[];
 p.on('pageerror',e=>errors.push(e.message));
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 p.on('request',r=>{if(r.frame().parentFrame()&&/^https?:/.test(r.url())&&new URL(r.url()).origin!==new URL(url).origin)outside.push(r.url());});
 await p.goto(url+'#tour',{waitUntil:'domcontentloaded'});
 const f=p.frameLocator('#demo-player');
 const tab=async id=>{await p.locator('[data-demo="'+id+'"]').click();await f.locator('html[data-demo-scene="'+id+'"]').waitFor();};
 const catalog=require('../scenes.json');
 for(const group of ['可互动','静态展示']){
   const expected=catalog.filter(scene=>scene.group===group).map(scene=>scene.id);
   const actual=await p.getByRole('group',{name:group,exact:true}).getByRole('button').evaluateAll(buttons=>buttons.map(button=>button.dataset.demo));
   assert.deepEqual(actual,expected);
 }
 assert.equal(await p.locator('#demo-player').count(),1);

 await tab('changes');
 await f.getByRole('button',{name:'查看变更'}).click();
 const code=f.locator('.turn-file-changes').getByText('&& report.blockers.length === 0;', {exact:false});
 await code.waitFor();
 assert.equal(await f.locator('.turn-file-changes-diff .font-mono').count(),2);
 await f.getByRole('button',{name:'撤销',exact:true}).click();
 await f.getByRole('button',{name:'重新应用',exact:true}).click();
 await f.getByRole('button',{name:'撤销',exact:true}).waitFor();

 await tab('queue');
 const composer=f.getByRole('textbox',{name:'与 EasyMint 一起工作'});
 const queued=f.getByRole('list',{name:'待发送消息'});
 await queued.getByRole('button',{name:'撤回并编辑'}).click();
 assert.match(await composer.inputValue(),/检查更新链接/);
 await composer.fill('检查帮助链接');
 await composer.press('Meta+Enter');
 await queued.getByText('检查帮助链接').waitFor();
 assert.equal(await composer.inputValue(),'');
 await queued.getByRole('button',{name:'删除排队消息'}).click();
 await queued.waitFor({state:'hidden'});
 await composer.fill('核对更新包签名');
 await composer.press('Meta+Enter');
 await queued.getByText('核对更新包签名').waitFor();
 await queued.getByRole('button',{name:'引导'}).click();
 await f.getByText('已把这条补充交给正在工作的 Agent。').waitFor();
 await composer.fill('补一条安装说明');
 await f.getByRole('button',{name:'加入队列',exact:true}).click();
 await queued.getByText('补一条安装说明').waitFor();
 await f.getByRole('button',{name:'模拟当前任务完成'}).click();
 await f.getByText(/随后从队列继续：补一条安装说明/).waitFor();

 await tab('mibo');
 await f.getByRole('button',{name:'体验后台派单'}).click();
 await f.getByRole('button',{name:'填入示例问题'}).click();
 const mibo=f.locator('.mintbot-compose textarea');
 await mibo.press('Enter');
 await f.getByText(/你可以继续和我聊天/).waitFor();
 await mibo.fill('先告诉我这次还有什么要准备？');await mibo.press('Enter');
 await f.getByText(/Windows 核对任务会在后台继续/).waitFor();
 const topics=f.getByRole('button',{name:'任务',exact:true});
 await topics.click();
 await f.locator('#mintbot-tasks').getByRole('button',{name:/核对 Windows 发版验收/}).click();
 const panel=f.locator('#mintbot-tasks');
 await panel.getByText('进行中',{exact:true}).waitFor();
 await panel.getByText('验收通过，无阻塞项',{exact:true}).waitFor({timeout:9500});
 await panel.getByRole('button',{name:'相关对话'}).click();
 await panel.getByText(/没有阻塞发版的问题/).waitFor();
 const follow=panel.getByRole('textbox');
 await follow.fill('核对了哪些项目？');await follow.press('Enter');
 await f.locator('.mintbot-thread').getByText(/三项均通过/).waitFor();
 await topics.click();
 await f.locator('#mintbot-tasks').getByRole('button',{name:/核对 Windows 发版验收/}).click();
 await panel.getByRole('button',{name:'相关对话'}).click();
 await panel.getByText(/三项均通过/).waitFor();
 await p.keyboard.press('Escape');
 await f.locator('.mintbot-thread').getByText(/没有阻塞发版的问题/).waitFor();

 await tab('schedule');await f.getByText(/继续原会话/).waitFor();await f.getByText(/有进展/).waitFor();
 await tab('quota');await f.getByText('CNY 32.80').waitFor();assert.deepEqual(await f.locator('[data-quota-value]').allTextContents(),['剩余 72%','剩余 86%']);
 await tab('input');await f.getByText('优化后的草稿').waitFor();
 await tab('search');await f.getByText('来源',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 assert.deepEqual(outside,[]);
 if(process.env.EM_SHOWCASE_SHOT)await p.locator('[data-reel]').screenshot({path:process.env.EM_SHOWCASE_SHOT});

 const mobile=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
 await mobile.goto(url+'#tour',{waitUntil:'domcontentloaded'});
 for(const id of ['mibo','queue','quota','search']){
  await mobile.locator('[data-demo="'+id+'"]').tap();
  await mobile.frameLocator('#demo-player').locator('html[data-demo-scene="'+id+'"]').waitFor();
 }
 assert(await mobile.evaluate(()=>document.documentElement.scrollWidth===innerWidth));
 console.log('PASS both groups, diff and undo, queue guide/edit/delete/send, MiBo background progress and topic follow-up, snapshots, no external requests, mobile switches');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
