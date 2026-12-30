const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
const lines=n=>Array.from({length:n},(_,i)=>'正文第'+(i+1)+'行').join('\n');
const block=n=>'~~~text\n'+lines(n)+'\n~~~';
const message=[lines(28),block(20),block(55),'后面的正文',block(1)].join('\n\n');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME});
 try {
  for(const [width,theme] of [[1200,'light'],[660,'dark']]){
   const page=await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce'});
   page.setDefaultTimeout(5500);
   await page.goto(new URL('demo/index.html?scene=mibo&theme='+theme,process.env.EM_DEMO_URL||'http://127.0.0.1:8794/').href);
   await page.getByRole('button',{name:'体验后台派单'}).click();
   const input=page.locator('.mintbot-compose textarea');
   await input.fill(message);
   await input.press('Enter');
   await page.locator('.mintbot-thread .mintbot-user-row pre').first().waitFor();
   await page.evaluate(text=>window.filmFixture.reply(text),message);
   for(const side of ['.msg-bubble-user','.mintbot-reply-body']){
    const bubble=page.locator('.mintbot-thread '+side).filter({hasText:'后面的正文'}).first();
    await bubble.locator('pre').nth(2).waitFor();
    const state=await bubble.evaluate(root=>{
      const blocks=[...root.querySelectorAll('pre')];
      const sizes=blocks.map(el=>{
        const css=getComputedStyle(el);
        return {lines:(el.clientHeight-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom))/parseFloat(css.lineHeight),
          overflow:el.scrollHeight-el.clientHeight,chain:css.overscrollBehaviorY};
      });
      blocks[1].scrollTop=blocks[1].scrollHeight;
      return {sizes,scroll:blocks[1].scrollTop,outer:root.scrollHeight-root.clientHeight,
        nested:!!root.querySelector('.user-message-scroll'),full:blocks[1].textContent.includes('正文第55行')};
    });
    const [exact,long,short]=state.sizes;

    assert(!state.nested && state.outer<=1 && state.full);
    assert(exact.overflow<=1 && short.overflow<=1 && short.lines<2);
    assert(Math.abs(long.lines-20)<.1 && state.scroll>0 && long.chain==='auto');
   }
   const longBlock=page.locator('.mintbot-thread .mintbot-user-row pre').nth(1);
   await longBlock.evaluate(el=>el.scrollIntoView({block:'center'}));
   await longBlock.hover();
   const list=page.locator('.mintbot-messages');
   const before=await list.evaluate(el=>el.scrollTop);
   await page.mouse.wheel(0,160);
   await page.waitForFunction(top=>document.querySelector('.mintbot-messages').scrollTop>top,before);
   console.log('PASS MiBo independent text blocks and scroll chaining',theme,width);
   await page.close();
  }
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
