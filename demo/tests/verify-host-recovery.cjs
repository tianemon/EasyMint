const assert=require('node:assert/strict');
const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');

(async()=>{
  const base=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
  const sources=await fetch(new URL('demo/sources.json',base)).then(res=>res.json());
  if(sources.desktop==='v1.10.2'){
    console.log('SKIP service recovery scene until the public renderer includes it');
    return;
  }
  const browser=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
  try{
    const page=await browser.newPage({viewport:{width:1200,height:800},reducedMotion:'reduce'});
    await page.goto(new URL('demo/index.html?scene=mibo&reference=host-recovery',base).href);
    await page.getByText('MiBo 服务未运行',{exact:false}).first().waitFor();
    await page.getByRole('button',{name:'打开主机设置',exact:true}).click();
    const restart=page.getByRole('button',{name:'重启 MiBo 服务',exact:true});
    await restart.waitFor();
    await restart.click();
    await restart.waitFor({state:'hidden'});
    const info=await page.evaluate(()=>window.electronAPI.mintBot.deviceSettings({action:'connection'}));
    assert.equal(info.connection.state,'connected');
    assert.equal(info.connection.instanceId,'mibo-film');
    assert.equal(info.connection.canRestartService,undefined);
    console.log('PASS simulated stopped service and explicit recovery from the original host settings');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
