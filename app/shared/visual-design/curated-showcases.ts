import { printScene } from './print-scenes';
import type { VisualSpec } from './spec';
import { renderCyberpunkScene } from './cyberpunk-scene';
import { renderSceneViews } from './scene-views';
import { sceneIcon as icon } from './scene-icons';

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Individually composed product pages. The local artwork is part of the reusable source. */
export function renderCuratedScene(spec: VisualSpec): string {
  const id = spec.selection.styleId,
    en = spec.selection.locale === 'en',
    copy = (a: string, b: string) => escape(en ? a : b).replaceAll('&lt;br&gt;', '<br>');
  const button = (label: string, attrs = '', secondary = false) =>
    `<button type="button" class="sc-button${secondary ? ' sc-secondary' : ''}" ${attrs}>${label}</button>`;
  const action = (name: string, label: string, attrs = '') =>
    `<button type="button" class="scene-icon-button" aria-label="${label}" ${attrs}>${icon(name)}</button>`;
  const tabs = (items: string[], attribute = 'data-sc-topic') =>
    `<div class="scene-tabs" role="group" aria-label="${copy('Choose a view', '切换视图')}">${items.map((label, i) => button(label, `${attribute}="${i}" aria-pressed="${i === 0}"`, true)).join('')}</div>`;
  const header = (brand: string, section: string, tail = '') =>
    `<header class="scene-header"><a href="#sc-top" class="scene-brand">${brand}</a><nav><a href="#scene-main">${section}</a><a href="#scene-secondary">${copy(...(({ minimalism: ['Essays', '文章'], flat: ['Collection', '全部商品'], material: ['Discussions', '讨论'], porcelain: ['Calendar', '日历'], neumorphism: ['Equalizer', '均衡器'], skeuomorphism: ['Notebook', '随记'], claymorphism: ['Habits', '我的习惯'], business: ['Project list', '项目列表'], luxury: ['Collection', '作品系列'], bento: ['Tasks', '待办'], colorful: ['Lessons', '课程'], retro: ['Programme', '活动日程'], soft: ['Reflection', '心绪记录'], editorial: ['Contents', '目录'], dark: ['Tracks', '轨道'], glass: ['Files', '文件'], 'liquid-glass': ['Library', '资料库'], tech: ['Events', '事件记录'] }[id] ?? ['Explore', '探索']) as [string, string]))}</a></nav>${tail}</header>`;
  const play = () =>
    `<span class="scene-play-icon">${icon('play')}</span><span class="scene-pause-icon">${icon('pause')}</span>`;
  const art = (variant: string) =>
    `<div class="scene-art scene-art-${variant}" aria-hidden="true"><i></i><b></b><em></em><span></span></div>`;
  const tasks = (labels: string[]) =>
    `<div class="scene-checklist">${labels.map((label, i) => `<label><input type="checkbox" ${i === 2 ? 'checked' : ''}><span>${label}</span>${icon('check')}</label>`).join('')}</div>`;
  const range = (label: string, value: number, attrs = '') =>
    `<label class="scene-range"><span>${label}<output>${value}%</output></span><input type="range" min="0" max="100" value="${value}" ${attrs} aria-label="${label}"></label>`;
  const publication = printScene(id, en, header);
  if (publication) return publication;

  if (id === 'material')
    return `<header class="scene-header"><a class="scene-brand" href="#sc-top">common ground</a>${button(`${icon('plus')}${copy('New topic', '发起讨论')}`, 'data-sc-compose')}</header><div class="material-workspace"><aside class="material-rail"><span class="scene-eyebrow">${copy('YOUR CORNER', '你的空间')}</span>${[
      ['home', copy('For you', '为你推荐')],
      ['browse', copy('All topics', '全部主题')],
      ['bookmark', copy('Saved', '收藏')],
    ]
      .map(([name, label], i) =>
        button(`${icon(name!)}${label}`, `data-sc-view="${i}" aria-pressed="${i === 0}"`, true),
      )
      .join(
        '',
      )}<div class="material-note">${icon('leaf')}<p>${copy('Community notes', '社区手记')}</p><small>${copy('Share a design detail you noticed today.', '分享一个今天注意到的设计细节。')}</small></div></aside><section class="material-feed" id="scene-main"><div class="scene-section-title"><div><small>${copy('MONDAY, OCTOBER 26', '10月26日，星期一')}</small><h1 data-community-heading>${copy('Design discussions', '设计讨论')}</h1></div><span class="scene-avatar">J</span></div>${tabs([copy('All', '全部'), copy('Design', '设计'), copy('Making', '创作')])}${renderSceneViews(id, en)}<div class="material-discussions" id="scene-secondary">${[copy('Which small detail made you love a product?', '哪个小细节，让你爱上了一款产品？'), copy('A corner of the internet worth keeping', '互联网里，值得留住的小角落'), copy('What did you make this week?', '这周，你做了什么？')].map((title, i) => `<article class="material-post" data-sc-topic-item="${i === 2 ? 2 : 1}"><header><span class="scene-avatar avatar-${i}">${['S', 'M', 'J'][i]}</span><div><strong>${['Sarah Chen', 'Morgan Lee', 'Jun Park'][i]}</strong><small>${copy('Today · Discussion', '今天 · 讨论')}</small></div><span class="scene-pill">${i === 2 ? copy('Making', '创作') : copy('Design', '设计')}</span></header><h2><button type="button" class="scene-title-link" data-journey-thread="${i}">${title}</button></h2><p>${copy(['Sometimes the smallest decision changes the whole experience. Share a detail you noticed recently.', 'Personal websites, independent journals and slowly updated spaces. Which corners of the internet do you return to?', 'A prototype, a sketch, a half-finished idea. Share something you made this week and the next step you want to try.'][i]!, ['有时，一个很小的决定，就改变了整个体验。来分享你最近留意到的细节。', '个人网站、独立日志，还有那些慢慢更新的小地方。你会反复回访互联网的哪些角落？', '一个原型、一张草图，或还没完成的想法。分享这周动手做的东西，以及接下来想尝试的一步。'][i]!)}</p><footer>${button(`${icon('heart')} <span>${[32, 18, 24][i]}</span>`, 'data-sc-like aria-pressed="false"', true)}<button type="button" class="scene-reply-link" data-journey-thread="${i}">2 ${copy('replies', '条回复')}</button>${action('bookmark', copy('Save discussion', '收藏讨论'), 'data-sc-toggle aria-pressed="false"')}</footer></article>`).join('')}</div></section></div>`;

  if (id === 'neumorphism')
    return `${header('FREQUENCY', copy('Your listening desk', '聆听控制台'), action('tune', copy('Equalizer settings', '均衡器设置'), 'data-sc-toggle aria-pressed="false"'))}<section class="neu-console" id="scene-main"><div class="neu-display"><h1>${copy('Monitor level', '监听音量')}</h1><div class="neu-dial">
  <input type="range" min="0" max="100" value="68" aria-label="${copy('Master volume', '主音量')}" data-sc-volume-range>
  <div class="neu-dial-track"></div><div class="neu-dial-face"><span>VOLUME</span><strong data-sc-volume>68</strong><small>%</small></div><i></i></div><div class="neu-transport">${action('next', copy('Previous track', '上一首'), 'data-sc-previous')}${button(play(), 'data-sc-play aria-pressed="false" aria-label="' + copy('Play or pause', '播放或暂停') + '"')}${action('next', copy('Next track', '下一首'), 'data-sc-next')}</div></div><aside class="neu-equalizer" id="scene-secondary"><span class="scene-eyebrow">${copy('FINE TUNE', '细调每一个频段')}</span><div class="neu-eq-bars">${[56, 72, 61, 83, 49, 66, 42].map((n, i) => `<label><input type="range" min="0" max="100" value="${n}" aria-label="${['60Hz', '150Hz', '400Hz', '1kHz', '2.4kHz', '6kHz', '15kHz'][i]}"><small>${['60', '150', '400', '1k', '2.4k', '6k', '15k'][i]}</small></label>`).join('')}</div>${tabs(['FLAT', 'WARM', 'FOCUS'], 'data-sc-view')}${renderSceneViews(id, en)}<div class="neu-track"><div class="neu-track-art">${art('vinyl')}</div><div><strong data-sc-now>First Light</strong><small>HELIOS</small></div><span>04:32</span></div><p class="scene-muted">${copy('An interaction study. No audio is streamed.', '交互示例，不会加载真实音频。')}</p></aside></section>`;

  if (id === 'skeuomorphism')
    return `${header('PAPER / DAY', copy('The notebook', '手账'), `<span class="paper-date">OCTOBER / 2026</span>`)}<section class="paper-desk" id="scene-main"><div class="paper-tabs">${[copy('Today', '今天'), copy('Notes', '随记'), copy('Ideas', '灵感')].map((x, i) => button(x, `data-sc-view="${i}" aria-pressed="${i === 0}"`, true)).join('')}</div><div class="paper-book"><div class="paper-binding" aria-hidden="true">${'<i></i>'.repeat(6)}</div><aside class="paper-margin"><strong>26</strong><span>MONDAY</span><div class="paper-stamp">MAKE<br>TIME.</div><div class="paper-hardware"><span class="paper-hardware-label">${copy('DESK CONTROLS', '桌面控件')}</span><button type="button" class="paper-reminder" data-paper-reminder aria-pressed="false" aria-label="${copy('Toggle daily reminder', '切换当日提醒')}"><span class="paper-switch-track" aria-hidden="true"><i></i></span><span><strong>${copy('Reminder', '提醒')}</strong><small data-paper-reminder-label>${copy('OFF', '关闭')}</small></span></button><div class="paper-ink-tools"><span>${copy('INK / PENCILS', '墨水 / 铅笔')}</span><div role="group" aria-label="${copy('Choose writing ink', '选择书写颜色')}">${[
      ['#343a48', copy('Graphite', '石墨')],
      ['#a02e40', copy('Burgundy', '酒红')],
      ['#365f78', copy('Blue black', '蓝黑')],
    ]
      .map(
        ([color, label], i) =>
          `<button type="button" data-paper-ink="${color}" style="--pen-color:${color}" aria-label="${label}" aria-pressed="${i === 0}"><i></i></button>`,
      )
      .join(
        '',
      )}</div></div></div><p>${copy('A little less.<br>A little better.', '少一点，<br>认真一点。')}</p></aside><div class="paper-page"><button type="button" class="paper-bookmark" data-paper-bookmark aria-pressed="false" aria-label="${copy('Bookmark this day', '收藏这一天')}" title="${copy('Bookmark this day', '收藏这一天')}"><span>${copy('KEEP', '留存')}</span></button><span class="scene-eyebrow">${copy('DAILY NOTES', '十月手记')}</span><h1>${copy('A page for today', '今天的清单')}</h1>${tasks([copy('Make something with your hands', '动手做一件小东西'), copy('Find a moment outside', '出门走走'), copy('Write a note to someone', '给某个人写一张便签')])}<label class="paper-writing" id="scene-secondary"><span>${copy('A thought to keep', '值得记住的想法')}</span><textarea rows="4" aria-label="${copy('Daily note', '今日随记')}" placeholder="${copy('Leave a little note…', '记下一点什么……')}">${copy('The persimmons have turned orange. Take the long way home.', '院子里的柿子红了。回去时绕一段路，带上相机。')}</textarea></label>${renderSceneViews(id, en)}<span class="paper-page-number">— 026 —</span></div></div></section>`;

  if (id === 'claymorphism')
    return `${header('bloom.', copy('Your daily garden', '你的日常花园'), `<span class="clay-avatar">J</span>`)}<section class="clay-dashboard" id="scene-main"><div class="clay-garden"><h1>${copy('Pocket garden', '口袋花园')}</h1>
    <div class="clay-flower" aria-hidden="true">
      <span class="bloom-base"></span>
      <span class="island-cloud"></span><span class="island-cloud island-far"></span>
      <span class="island-rocks"><i></i><i></i><i></i><i></i></span>
      <span class="bloom-droplet"></span><span class="bloom-orb"></span>
      ${['amber', 'lilac', 'coral']
        .map(
          (c) => `<span class="bloom-stalk bloom-${c}">
        <span class="bloom-leaves"></span>
        <span class="bloom-head">${Array.from({ length: 7 }, (_, i) => `<i style="--angle:${(i * 360) / 7}deg"></i>`).join('')}<b></b></span>
      </span>`,
        )
        .join('')}
      <span class="bloom-pot"></span>
    </div><div class="clay-progress"><span>${copy('Habits completed', '今日完成')}</span><strong><span data-sc-habit-count>1</span> / 3</strong><div><i data-sc-habit-fill style="width:33%"></i></div></div></div><div class="clay-habits" id="scene-secondary"><div class="scene-section-title"><h2>${copy('My habits', '每日习惯')}</h2>${icon('sun')}</div><div class="clay-week">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => button(`<small>${en ? d : '一二三四五六日'[i]}</small><strong>${26 + i > 31 ? 1 : 26 + i}</strong>`, `data-sc-hour aria-pressed="${i === 0}"`, true)).join('')}</div>${[
      [icon('water'), copy('Drink some water', '喝一杯水'), copy('A fresh start', '清爽地开始')],
      [icon('leaf'), copy('Take a little walk', '散步十分钟'), copy('A breath of fresh air', '给自己一点新鲜空气')],
      [icon('moon'), copy('Read a few pages', '读几页书'), copy('A quieter evening', '安静一点的夜晚')],
    ]
      .map(
        ([glyph, title, detail], i) =>
          `<label class="clay-habit habit-${i}"><span>${glyph}</span><div><strong>${title}</strong><small>${detail}</small></div><input type="checkbox" data-sc-habit ${i === 2 ? 'checked' : ''}><i>${icon('check')}</i></label>`,
      )
      .join('')}<p>${copy('Small steps count. So do you.', '每一小步，都值得被看见。')}</p></div></section>`;

  if (id === 'business')
    return `${header('Studio A', copy('Operations', '运营台'), button(`${icon('plus')}${copy('New project', '新建项目')}`, 'data-sc-compose'))}<div class="business-shell"><aside class="business-rail">${[
      ['browse', copy('Overview', '工作总览')],
      ['library', copy('Projects', '项目')],
      ['calendar', copy('Schedule', '日程')],
      ['dots', copy('Reports', '报告')],
    ]
      .map(([n, l], i) => button(`${icon(n!)}${l}`, `data-sc-view="${i}" aria-pressed="${i === 0}"`, true))
      .join(
        '',
      )}<span class="business-team">TEAM 01<br><small>${copy('Team workspace', '团队工作空间')}</small></span></aside><section class="business-main" id="scene-main"><div class="scene-section-title"><div><small>${copy('WORK / PROJECTS', '工作 / 项目')}</small><h1>${copy('Project overview', '项目总览')}</h1></div><span class="scene-pill">${copy('Studio A', '设计组')}</span></div><div class="business-summary">
    ${[copy('All projects', '全部项目'), copy('In progress', '进行中'), copy('Ready', '待交付')].map((title, i) => `<button type="button" data-summary-filter="${i}"><span>${title} ${icon('arrowUp')}</span><strong>${[4, 2, 2][i]}</strong></button>`).join('')}
    </div><div class="business-toolbar">${tabs([copy('All projects', '全部项目'), copy('In progress', '进行中'), copy('Ready', '待交付')], 'data-sc-status')}<label class="scene-search">${icon('search')}<input data-sc-search placeholder="${copy('Search projects', '搜索项目')}" aria-label="${copy('Search projects', '搜索项目')}"></label></div><div class="business-table" id="scene-secondary">
      ${[copy('In progress', '进行中'), copy('Ready', '待交付')].map((title, i) => `<h2 class="business-lane" data-lane="${i + 1}">${title}<small>2</small></h2>`).join('')}
      <div class="business-table-head"><span>${copy('Project', '项目')}</span><span>${copy('Owner', '负责人')}</span><span>${copy('Status', '状态')}</span><span>${copy('Due', '截止日期')}</span></div>${[
        [copy('Brand identity refresh', '品牌视觉升级'), 'Maya', '1', '28 OCT'],
        [copy('Website experience', '官网体验改版'), 'Jun', '2', '29 OCT'],
        [copy('Product launch', '产品发布准备'), 'Alex', '1', '30 OCT'],
        [copy('Design system', '设计系统整理'), 'Sarah', '2', '02 NOV'],
      ]
        .map(
          ([name, owner, status, date], i) =>
            `<label class="business-row" data-sc-work-item data-status="${status}"><span><input type="checkbox" aria-label="${copy('Select', '选择')} ${name}"><i class="business-project-icon project-${i}">${icon(i % 2 ? 'library' : 'browse')}</i><strong><button type="button" class="scene-title-link" data-journey-project="${i}">${name}</button></strong></span><span class="business-owner"><b>${owner![0]}</b>${owner}</span><span class="business-status status-${status}">${status === '1' ? copy('In progress', '进行中') : copy('Ready', '待交付')}</span><span data-due>${date}</span></label>`,
        )
        .join(
          '',
        )}</div><div class="business-bottom"><span data-sc-result-count>4 ${copy('projects', '个项目')}</span><span>${copy('Changes in this preview stay local', '预览中的修改仅在当前页面生效')}</span></div>${renderSceneViews(id, en)}</section></div>`;

  if (id === 'bento')
    return `${header('day / space', copy('Your day', '你的今天'), `<span class="scene-avatar">J</span>`)}<section class="bento-title" id="scene-main"><div><span class="scene-eyebrow" data-board-day>${copy('Monday, October 26', '10 月 26 日，星期一')}</span><h1>${copy('Good morning, Jun.', '早上好，Jun。')}</h1></div>${button(`${icon('plus')}${copy('Add a note', '添加笔记')}`, 'data-sc-compose', true)}</section><div class="dayboard-grid"><article class="dayboard-focus"><span class="scene-eyebrow">${copy('IN FOCUS', '现在，专注一件事')}</span><h2 data-focus-task>${copy('Review the first prototype', '看看第一版原型')}</h2><div class="dayboard-orbit" aria-hidden="true"><i></i><b></b></div>${button(`${play()}<span>${copy('Begin focus', '开始专注')}</span>`, 'data-sc-play aria-pressed="false"')}<small>25:00</small></article><article class="dayboard-weather">${icon('cloud')}<strong>22°</strong><span>${copy('Partly cloudy', '晴间多云')}</span><small>${copy('A good day for a walk.', '适合散步的一天。')}</small></article><article class="dayboard-calendar"><div><span>${copy('This week', '本周日程')}</span>${icon('calendar')}</div><div>${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => button(`<small>${en ? d : '一二三四五六日'[i]}</small><strong>${26 + i > 31 ? 1 : 26 + i}</strong>`, `data-sc-hour aria-pressed="${i === 0}"`, true)).join('')}</div><p>10:30 — ${copy('Design catch-up', '设计碰头会')}</p></article><article class="dayboard-note"><span class="scene-eyebrow">${copy('QUICK NOTE', '值得记住的想法')}</span><textarea aria-label="${copy('Personal note', '个人笔记')}" placeholder="${copy('Less noise. More meaning.', '少一些纷扰，多一些意义。')}"></textarea></article><article class="dayboard-tasks" id="scene-secondary"><div class="scene-section-title"><h2>${copy('On your desk', '手边的事')}</h2><small>03</small></div>${tasks([copy('Review the first prototype', '看看第一版原型'), copy('Gather some references', '收集一些参考'), copy('Make room for a break', '留一点休息时间')])}</article></div>`;

  if (id === 'colorful')
    return `${header('play / school', copy('Your learning path', '学习路径'), `<span class="learning-avatar">J</span>`)}<section class="learning-title" id="scene-main"><h1>${copy('Play with shapes', '图形实验室')}</h1><div class="learning-progress"><span>${copy('Your creative journey', '你的创意旅程')}</span><div><i></i></div><strong>2 / 4</strong></div></section><div class="learning-workspace"><article class="learning-feature" data-lesson="2"><div class="learning-print">
      <i class="cutout sun"></i><i class="cutout hill"></i><i class="cutout arch"></i><i class="cutout dot"></i>
      <div class="cutout steps"></div>
      <button type="button" class="learn-add" data-sc-expand aria-label="${copy('Open canvas', '打开画布')}">${icon('plus')}</button>
    </div><span class="scene-eyebrow">LESSON 03 / 15 MIN</span><h2>${copy('A world of shapes', '形状的奇妙世界')}</h2><p>${copy('Turn a circle, a line and a little imagination into something new.', '一个圆、一条线，加上一点想象，会变成什么？')}</p>${button(copy('Start this lesson', '开始这堂课'), 'data-sc-expand')}<div class="sc-post-detail" hidden><p>${copy('Use three shapes to make a familiar object.', '用三块几何图形拼出一件熟悉的物品。')}</p></div></article><aside class="learning-path" id="scene-secondary"><h2>${copy('Follow your curiosity', '跟着好奇心走')}</h2>${[copy('See things differently', '换个角度看世界'), copy('Meet your colours', '认识你的颜色'), copy('A world of shapes', '形状的奇妙世界'), copy('Bring it all together', '把想法组合起来')].map((label, i) => `<button type="button" data-sc-lesson="${i}" aria-pressed="${i === 2}"><span>${i < 2 ? icon('check') : `0${i + 1}`}</span><div><strong>${label}</strong><small>${[8, 12, 15, 20][i]} ${copy('minutes', '分钟')}</small></div>${icon('chevron')}</button>`).join('')}<div class="learning-tip">${icon('sun')}<p>${copy('There is no wrong first try.', '第一次尝试，没有标准答案。')}</p></div></aside></div>`;

  if (id === 'soft')
    return `${header('a little pause', copy('Your quiet space', '安静的空间'), action('moon', copy('Evening mode', '晚间模式'), 'data-sc-toggle aria-pressed="false"'))}<section class="soft-practice" id="scene-main"><div class="soft-intro"><h1>${copy('One calm breath', '呼吸练习')}</h1><p>${copy('Follow the light at your own pace.', '跟随光晕，慢慢呼吸。')}</p>${tabs([copy('2 minutes', '2 分钟'), copy('5 minutes', '5 分钟'), copy('10 minutes', '10 分钟')], 'data-sc-hour')}${button(`${play()}<span data-sc-breath-label>${copy('Begin breathing', '开始呼吸')}</span>`, 'data-sc-breath aria-pressed="false"')}</div><div class="soft-breath-orb">
  <div class="petal-field" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => `<i style="--step:${45 * i}deg"></i>`).join('')}</div><span data-sc-breath-phase>${copy('Find your rhythm', '找到自己的节奏')}</span></div></section><section class="soft-journal" id="scene-secondary"><div><span class="scene-eyebrow">${copy('A SMALL CHECK-IN', '问问今天的自己')}</span><h2>${copy('How are you, really?', '此刻的你，还好吗？')}</h2>${tabs([copy('Calm', '平静'), copy('A little tired', '有点累'), copy('Hopeful', '有期待')])}</div><label><span>${copy('A thought to leave here', '留下一点想法')}</span><textarea rows="3" placeholder="${copy('A word, a sentence, or nothing at all.', '一个词、一句话，或者什么都不写。')}" aria-label="${copy('Reflection note', '此刻记录')}"></textarea></label></section>`;

  if (id === 'dark')
    return `${header('NOCTURNE / STUDIO', copy('Session', '会话'), `<span class="studio-state"><i></i>${copy('Session saved', '会话已保存')}</span>`)}<section class="studio-heading" id="scene-main"><div><span class="scene-eyebrow">SESSION 024 / AMBIENT STUDIES</span><h1>${copy('After hours', '夜色之中')}</h1><p>48 kHz / 24 BIT / STEREO</p></div><span class="studio-time">0:00 / 04:32</span></section><div class="studio-workbench"><div><div class="studio-timeline"><span>00:00</span><span>01:08</span><span>02:16</span><span>03:24</span><span>04:32</span></div><div class="sc-track-list studio-tracks" id="scene-secondary">${[
      ['First Light', 'HELIOS'],
      ['Slow Motion', 'NOVA'],
      ['Open Window', 'HAMMOCK'],
    ]
      .map(
        ([name, artist], i) =>
          `<div class="studio-channel" style="--gain:${[0.76, 0.55, 0.87][i]}">
          <button type="button" class="sc-track studio-track" data-sc-track aria-pressed="${i === 0}"><span class="studio-track-number">0${i + 1}</span><strong>${name}<small>${artist}</small></strong><div class="studio-wave wave-${i}" aria-hidden="true">${Array.from({ length: 95 }, (_, n) => `<i style="--level:${Math.round(9 + 79 * Math.abs(Math.sin(n / (9 + 2 * i) + 0.35 * i)) * (0.26 + 0.74 * Math.abs(Math.cos(n * 1.74 + i))))}%"></i>`).join('')}</div><span>${['04:32', '06:18', '05:16'][i]}</span></button>
          <label class="studio-strip">
            <span class="strip-meter" aria-hidden="true"></span>
            <input data-channel-gain type="range" min="0" max="100" value="${[76, 55, 87][i]}" aria-label="${name} ${copy('channel level', '音轨电平')}">
            <output>${[76, 55, 87][i]}%</output>
          </label>
          </div>`,
      )
      .join(
        '',
      )}</div><div class="studio-transport"><span class="studio-now"><small>${copy('SELECTED TRACK', '当前轨道')}</small><strong data-sc-now>First Light</strong></span>${action('next', copy('Previous track', '上一轨'), 'data-sc-previous')}${button(play(), 'data-sc-play aria-pressed="false" aria-label="' + copy('Play or pause', '播放或暂停') + '"')}${action('next', copy('Next track', '下一轨'), 'data-sc-next')}</div></div><aside class="studio-master"><span class="scene-eyebrow">MASTER</span><div class="studio-meter"><i></i><i></i><div><span>0</span><span>−12</span><span>−24</span><span>−48</span></div></div>${range(copy('Output gain', '输出增益'), 68, 'data-monitor-gain')}<div class="studio-monitor">${icon('speaker')}<span>STEREO OUT</span><small data-monitor-db>−3.3 dB</small></div></aside></div><p class="scene-muted studio-footnote">${copy('Playback controls are interactive; this sample contains no audio.', '播放控件可交互；此示例不含真实音频。')}</p>`;

  return renderCyberpunkScene(en);
}
