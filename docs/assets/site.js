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
    var scenes=markers.map(function(button){
      var id=button.dataset.demo;
      return [id,button.querySelector('span').textContent,button.dataset.hint,Number(button.dataset.duration)];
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
      var expand=document.getElementById('demo-expand');
      var pages={report:'demo/guide.html?scene=report',menu:'demo/menu.html',updated:'demo/menu.html?sale=1',mobile:'demo/guide.html?scene=mobile'};
      expand.hidden=!pages[s[0]];
      if(pages[s[0]])expand.href=pages[s[0]];
      else expand.removeAttribute('href');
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
    document.querySelectorAll('[data-open-demo]').forEach(function(link){
      link.addEventListener('click',function(){
        var position=scenes.findIndex(function(item){return item[0]===link.dataset.openDemo;});
        if(position!==-1)select(position,true);
      });
    });
    paint();sync();
    if('IntersectionObserver' in window)new IntersectionObserver(function(entries){
      visible=entries[0].isIntersecting&&entries[0].intersectionRatio>=.24;sync();
    },{threshold:[0,.24,.55]}).observe(stage);
  }

  function initChapters() {
    var video = document.getElementById('starter-video');
    if (!video) return;
    var buttons = Array.from(document.querySelectorAll('#demo-video [data-seek]'));
    function mark() {
      var active = buttons.filter(function(button) { return Number(button.dataset.seek) <= video.currentTime + 0.02; }).pop();
      buttons.forEach(function(button) {
        if (button === active) button.setAttribute('aria-current','step');
        else button.removeAttribute('aria-current');
      });
    }
    buttons.forEach(function(button) {
      button.addEventListener('click', function() {
        video.currentTime = Number(button.dataset.seek);
        video.play().catch(function() { video.focus(); });
        mark();
      });
    });
    video.addEventListener('timeupdate',mark);
    document.querySelectorAll('[data-open-demo]').forEach(function(link) {
      link.addEventListener('click',function() { video.pause(); });
    });
  }
  initChapters();
  loadRelease();
  loadStarCount();
  initCopy();
  initDemo();
})();
