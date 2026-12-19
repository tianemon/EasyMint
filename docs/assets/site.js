(function () {
  'use strict';

  var REPO = 'tianemon/EasyMint';

  var MATCH = {
    mac: /^EasyMint-macos-arm64(?:-\d+\.\d+\.\d+)?\.dmg$/i,
    win: /^EasyMint-windows-x64(?:-\d+\.\d+\.\d+)?\.exe$/i,
    linux: /^EasyMint-linux-x86_64(?:-\d+\.\d+\.\d+)?\.AppImage$/i
  };

  function applyVersion(tagName, assets) {
    var badge = document.querySelector('[data-version]');
    if (badge && tagName) {
      badge.textContent = tagName;
      badge.hidden = false;
    }

    var byOS = {};
    (assets || []).forEach(function (asset) {
      Object.keys(MATCH).forEach(function (os) {
        if (!byOS[os] && MATCH[os].test(asset.name)) byOS[os] = asset.browser_download_url;
      });
    });

    ['mac', 'win', 'linux'].forEach(function (os) {
      var link = document.querySelector('[data-os="' + os + '"]');
      if (link && byOS[os]) link.href = byOS[os];
    });
  }

  function loadRelease() {
    if (!('fetch' in window)) return;
    fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' }
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        applyVersion(data.tag_name, data.assets);
      })
      .catch(function () { /* Keep the working Releases links if the API is unavailable. */ });
  }

  function loadStarCount() {
    var badge = document.querySelector('[data-star-count]');
    if (!badge || !('fetch' in window)) return;
    var key = 'easymint-star-count-v1';
    function show(count) {
      if (!Number.isSafeInteger(count) || count < 0) return false;
      badge.textContent = count.toLocaleString('zh-CN');
      badge.hidden = false;
      return true;
    }
    try {
      var cached = JSON.parse(sessionStorage.getItem(key));
      if (cached && Date.now() - cached.at < 15 * 60 * 1000 && show(cached.count)) return;
    } catch (e) { /* Storage can be disabled. */ }
    fetch('https://api.github.com/repos/' + REPO, {
      headers: { Accept: 'application/vnd.github+json' }
    })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data || !show(data.stargazers_count)) return;
        try {
          sessionStorage.setItem(key, JSON.stringify({ count: data.stargazers_count, at: Date.now() }));
        } catch (e) { /* Keep the visible count even without storage. */ }
      })
      .catch(function () { /* Keep the Star link if the API is unavailable. */ });
  }

  function initCopy() {
    var buttons = document.querySelectorAll('[data-copy]');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.addEventListener('click', function () {
        var text = btn.getAttribute('data-copy') || '';
        var done = function () {
          var old = btn.textContent;
          btn.textContent = '已复制';
          setTimeout(function () { btn.textContent = old; }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {});
          return;
        }
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); done(); } catch (e) {}
        document.body.removeChild(area);
      });
    });
  }

  function initDemo() {
    var station=document.querySelector('[data-reel]');
    if(!station)return;
    var stage=document.getElementById('reel-stage');
    var frame=document.getElementById('demo-player');
    var play=document.getElementById('reel-play');
    var announce=document.getElementById('reel-announce');
    var nav=station.querySelector('.reel-list');
    var markers=Array.from(station.querySelectorAll('[data-demo]'));
    var reduced=matchMedia('(prefers-reduced-motion:reduce)');
    var scenedata={
      window:['直接点「新建项目」或打开 MiBo。',9500],
      create:['填写名称，选好功能、界面风格和交付方式。',13000],
      mibo:['试一次后台派单，聊天不用等；也可以体验部署、配对与设备授权。',14500],
      pin:['拖动或收起展开的便签，点边缘的贴纸重新展开。',10500],
      assets:['浏览项目文件与聊天产物，或点回复中的引用打开同一份文档。',11000],
      changes:['展开本轮改动，逐行查看两个文件的前后差异。',10500],
      queue:['任务在跑时，试着加入一条消息，再引导、撤回编辑或删除。',12000],
      composer:['发送一条消息，或打开输入框下方的模型和思考等级菜单。',12500],
      html:['在聊天窗口里直接筛选发布看板。',9500],
      links:['点回复里的蓝色链接，打开项目文档的预览。',9500],
      features:['流程图直接显示在对话中。',9500],
      schedule:['看定时任务怎样回到原会话执行，以及 MiBo 怎样回报关注结果。',10500],
      quota:['并排对照 DeepSeek 的 API 余额和 Codex 套餐的剩余额度。',10500],
      input:['看录音、转写和优化前后的草稿。',10500],
      search:['看一条带来源的搜索回答，结果和出处在同一条消息里。',10000]
    };
    var scenes=markers.map(function(button){
      var id=button.dataset.demo;
      return [id,button.querySelector('span').textContent].concat(scenedata[id]);
    });
    var index=0,elapsed=0,last=0,raf=0,ready=false;
    var running=!reduced.matches,visible=!('IntersectionObserver' in window),hover=false,controlsFocused=false;
    var bridge='easymint.website.v1';
    var retry=0, failed=false;
    function reload(reset){
      ready=false;failed=false;
      var url=new URL(frame.src);url.searchParams.set('scene',scenes[index][0]);
      url.searchParams.set('retry',String(++retry));
      if(reset)url.searchParams.set('reset','1');else url.searchParams.delete('reset');
      frame.src=url.href;
    }
    function send(type){
      if(ready)frame.contentWindow.postMessage({channel:bridge,type:type,scene:scenes[index][0]},location.origin);
    }
    function progress(){markers[index].style.setProperty('--reel-progress',Math.min(1,elapsed/scenes[index][3]));}
    function paint(){
      var s=scenes[index];
      document.getElementById('reel-title').textContent=s[1];
      document.getElementById('demo-caption').textContent=s[2];
      markers.forEach(function(btn,i){
        btn.style.setProperty('--reel-progress','0');
        if(i===index)btn.setAttribute('aria-current','true');else btn.removeAttribute('aria-current');
      });
      progress();
      if(!nav.contains(document.activeElement)){
        var item=markers[index], rail=matchMedia('(max-width:1000px)').matches?item.parentElement:nav;
        var active=item.getBoundingClientRect(), bounds=rail.getBoundingClientRect();
        if(active.left<bounds.left)rail.scrollLeft+=active.left-bounds.left-8;
        else if(active.right>bounds.right)rail.scrollLeft+=active.right-bounds.right+8;
        if(active.top<bounds.top)rail.scrollTop+=active.top-bounds.top-6;
        else if(active.bottom>bounds.bottom)rail.scrollTop+=active.bottom-bounds.bottom+6;
      }
    }
    function sync(){
      var label=running?'暂停自动切换':'播放自动切换';
      play.dataset.running=String(running);play.title=label;play.setAttribute('aria-label',label);
      station.dataset.reelState=running?'playing':'paused';
      last=0;
      if(running&&ready&&visible&&!document.hidden&&!hover&&!controlsFocused){
        if(!raf)raf=requestAnimationFrame(tick);
      } else if(raf){cancelAnimationFrame(raf);raf=0;}
    }
    function select(next,user){
      if(user)running=false;
      index=(next+scenes.length)%scenes.length;elapsed=0;paint();if(failed)reload(false);else send('show');
      if(user){
        announce.textContent=scenes[index][1];sync();
        if(matchMedia('(max-width:800px)').matches){
          var bounds=station.getBoundingClientRect();if(bounds.top<65||bounds.top>innerHeight/2)station.scrollIntoView({block:'start',behavior:'instant'});
        }
      }
    }
    function tick(now){
      raf=0;
      if(!running||!ready||document.hidden||!visible||hover||controlsFocused)return;
      if(last)elapsed+=Math.min(now-last,180);
      last=now;
      if(elapsed>=scenes[index][3])select(index+1,false);
      else progress();
      raf=requestAnimationFrame(tick);
    }
    frame.addEventListener('load',function(){frame.contentWindow.postMessage({channel:bridge,type:'hello'},location.origin);});
    window.addEventListener('message',function(e){
      var d=e.data;
      if(e.origin!==location.origin||e.source!==frame.contentWindow||d?.channel!==bridge)return;
      if(d.type==='ready'){ready=true;failed=false;send('show');sync();}
      else if(d.type==='fault'){ready=false;failed=true;running=false;sync();}
      else if(d.type==='recover'){running=false;reload(true);sync();}
      else if(d.type==='interact'&&running){running=false;sync();}
      else if(d.type==='scene'){
        var next=scenes.findIndex(function(s){return s[0]===d.scene;});
        if(next>=0&&next!==index){index=next;elapsed=0;paint();}
      }
    });
    play.addEventListener('click',function(){running=!running;controlsFocused=false;sync();});
    document.getElementById('demo-reset').addEventListener('click',function(){
      running=false;elapsed=0;if(!ready||failed)reload(true);else send('reset');paint();sync();announce.textContent='已重置'+scenes[index][1];
    });
    markers.forEach(function(btn,i){btn.addEventListener('click',function(){select(i,true);});});
    nav.addEventListener('keydown',function(e){
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();select(index+(['ArrowRight','ArrowDown'].includes(e.key)?1:-1),true);markers[index].focus();
    });
    stage.addEventListener('pointerenter',function(e){if(e.pointerType==='mouse'){hover=true;sync();}});
    stage.addEventListener('pointerleave',function(){hover=false;sync();});
    nav.addEventListener('focusin',function(){controlsFocused=true;sync();});
    nav.addEventListener('focusout',function(e){if(!nav.contains(e.relatedTarget)){controlsFocused=false;sync();}});
    document.addEventListener('visibilitychange',sync);
    reduced.addEventListener('change',function(e){if(e.matches)running=false;sync();});
    paint();sync();
    if('IntersectionObserver' in window)new IntersectionObserver(function(entries){
      visible=entries[0].isIntersecting&&entries[0].intersectionRatio>=.24;sync();
    },{threshold:[0,.24,.55]}).observe(stage);
  }

  loadRelease();
  loadStarCount();
  initCopy();
  initDemo();
})();
