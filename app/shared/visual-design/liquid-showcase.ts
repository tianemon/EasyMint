import type { VisualSpec } from './spec';
import { sceneIcon } from './scene-icons';
import { renderLiquidIcon as icon, type LiquidIconName } from './liquid-icons';
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export function renderLiquidShowcase(spec: VisualSpec): string {
  const en = spec.selection.locale === 'en',
    copy = (a: string, b: string) => escape(en ? a : b);
  // Original sleeve artwork, used in the player and in the library.
  const grooves = Array.from(
    { length: 26 },
    (_, i) =>
      `M-15 ${(72 + i * 0.85).toFixed(1)}Q20 ${(78 - i * 1.8).toFixed(1)} 54 ${(41 + i * 0.7).toFixed(1)}T115 ${(9 + i * 2.1).toFixed(1)}`,
  ).join('');
  const art = (kind: string, title: string, subtitle: string) =>
    `<div class="ios-cover ios-cover-${kind}" aria-hidden="true"><i></i><b></b><em></em>${kind === 'blue' ? `<svg class="sonora-wave" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${grooves}"/></svg>` : ''}<strong>${title}</strong><span>${subtitle}</span></div>`;
  const albums = [
    ['blue', 'BLUE<br>HOUR', 'ASTER', 'Midnight City', '午夜漫游'],
    ['red', 'A LITTLE<br>CLOSER', 'JUNE PARK', 'A Little Closer', '靠近一点'],
    ['green', 'SLOW<br>MOTION', 'NOVA', 'Slow Motion', '慢一点'],
    ['mono', 'SOFT<br>SIGNAL', 'THE QUIET CLUB', 'Soft Signal', '温柔讯号'],
    ['violet', 'AFTER<br>HOURS', 'EVERYDAY', 'After Hours', '夜色之中'],
    ['orange', 'GOOD<br>TO GO', 'SUNROOM', 'Good to Go', '即刻出发'],
  ];
  const album = (row: string[], index: number) =>
    `<button type="button" class="ios-album" data-ios-album="${index}" data-ios-title="${copy(row[3]!, row[4]!)}" data-ios-artist="${row[2]}" data-ios-art="${row[0]}" data-ios-tone="${row[0] === 'orange' ? 'light' : 'dark'}">${art(row[0]!, row[1]!, row[2]!)}<h3>${copy(row[3]!, row[4]!)}</h3><p>${row[2]}</p></button>`;
  const optic = (name: LiquidIconName, label: string, attrs = '', classes = '') =>
    `<button type="button" class="ios-round ios-optic ${classes}" data-ios-optic data-liquid-profile="button" aria-label="${label}" ${attrs}><span class="ios-optic-light" aria-hidden="true"></span>${icon(name)}</button>`;
  const queue = albums
    .slice(1, 5)
    .map(
      (
        row,
        i,
      ) => `<button type="button" class="sonora-choice" data-ios-album="${i + 1}" data-ios-title="${copy(row[3]!, row[4]!)}" data-ios-artist="${row[2]}" data-ios-art="${row[0]}" data-ios-tone="dark">
    ${art(row[0]!, row[1]!, row[2]!)}
    <span><strong>${copy(row[3]!, row[4]!)}</strong><small>${row[2]}</small></span>${icon('play')}
  </button>`,
    )
    .join('');
  return `<div class="sc-page gx-page gx-liquid gx-ios" data-gx-root data-ios-root data-sc-scene="ios-music" data-style="liquid-glass" data-liquid-material="shared-droplet-v1" data-effect="${spec.selection.effect}" data-palette="${spec.selection.palette}" data-ios-playing="false" id="sc-top"><svg class="ios-optics-defs" aria-hidden="true"><defs data-ios-filters></defs></svg><div class="ios-content-scroll" data-ios-scroll><header class="ios-app-heading"><div><span class="ios-date">${copy('SATURDAY, OCTOBER 24', '10月24日 星期六')}</span><h1 data-ios-heading>${copy('Listen Now', '现在就听')}</h1></div><span class="ios-profile">SONORA</span></header><section class="ios-home-pane" data-ios-pane="home">
  <div class="ios-feature-grid">
    <button type="button" class="ios-feature" data-ios-album="0" data-ios-title="${copy('Midnight City', '午夜漫游')}" data-ios-artist="ASTER" data-ios-art="blue" data-ios-tone="dark">
      ${art('blue', 'BLUE<br>HOUR', 'ASTER / 01')}
      <div class="ios-feature-label"><span>${copy('DAILY MIX', '今日精选')}</span><h2>${copy('Midnight City', '午夜漫游')}</h2><p>ASTER · HELIOS · TYCHO</p></div>
      <span class="sonora-play">${icon('play')}</span>
    </button>
    <section class="sonora-editors">
      <div class="ios-section-title"><h2>${copy('On rotation', '本周推荐')}</h2><button type="button" class="ios-text-action" data-ios-see-all>${copy('Explore', '去发现')}${sceneIcon('chevron')}</button></div>
      ${queue}
    </section>
  </div>
  <div class="ios-section-title"><h2>${copy('Recently played', '最近常听')}</h2><button type="button" class="ios-text-action" data-ios-see-recent aria-label="${copy('See recently played', '查看最近播放')}">${sceneIcon('chevron')}</button></div><div class="ios-album-grid">${albums.map(album).join('')}</div><section class="ios-editorial"><span>${copy('THE QUIET HOURS', '属于自己的片刻')}</span><h2>${copy('Less noise.<br>More music.', '少一点纷扰，<br>多一点音乐。').replaceAll('&lt;br&gt;', '<br>')}</h2><p>${copy('A collection for slowing down, tuning in, and finding your own rhythm.', '慢慢来，听进去，找到自己的节奏。')}</p></section></section><section data-ios-pane="browse" hidden><div class="ios-section-title"><h2>${copy('New discoveries', '发现新的声音')}</h2></div><div class="ios-album-grid ios-browse-grid">${[
    ...albums,
  ]
    .reverse()
    .map((row, index) => album(row, albums.length - index - 1))
    .join(
      '',
    )}</div></section><section data-ios-pane="radio" hidden><div class="ios-section-title"><h2>${copy('Stay on the same wavelength.', '总有一种频率，与你相同。')}</h2></div><div class="ios-stations">${[
    ['red', 'SONORA 1', 'ALTERNATIVE & INDIE'],
    ['blue', 'SONORA CHILL', 'AMBIENT & ELECTRONIC'],
    ['orange', 'SONORA LIVE', 'LIVE SESSIONS'],
  ]
    .map(
      ([kind, title, sub], index) =>
        `<button type="button" data-ios-album="${index}" data-ios-title="${title}" data-ios-artist="LIVE RADIO" data-ios-art="${kind}" data-ios-tone="dark">${art(kind!, title!, sub!)}<div><h3>${title}</h3><span>${sub}</span></div>${icon('play')}</button>`,
    )
    .join(
      '',
    )}</div></section><section data-ios-pane="library" hidden><div class="ios-section-title"><h2>${copy('Your collection', '你的音乐资料库')}</h2></div><div class="ios-library-list">${albums.map((row, index) => `<button type="button" data-ios-album="${index}" data-ios-title="${copy(row[3]!, row[4]!)}" data-ios-artist="${row[2]}" data-ios-art="${row[0]}" data-ios-tone="dark">${art(row[0]!, row[1]!, row[2]!)}<div><h3>${copy(row[3]!, row[4]!)}</h3><p>${row[2]}</p></div>${icon('more')}</button>`).join('')}</div></section><p class="ios-search-empty" data-ios-search-empty hidden>${copy('No matching music. Try another title.', '没有找到相关音乐，换个关键词试试。')}</p><footer class="ios-content-end">SONORA · ${copy('Music for the way you feel.', '让音乐，懂此刻的你。')}</footer></div><div class="ios-bottom-fade" aria-hidden="true"></div><div class="ios-floating-controls" data-ios-controls><div class="ios-mini-player ios-optic" data-ios-optic data-liquid-profile="composer"><span class="ios-optic-light" aria-hidden="true"></span><button type="button" class="ios-mini-open" data-ios-expand aria-label="${copy('Open player', '展开播放器')}">${art('blue', 'BLUE<br>HOUR', 'ASTER')}<span><strong data-ios-now-title>${copy('Midnight City', '午夜漫游')}</strong><small data-ios-now-artist>ASTER</small></span><span class="ios-playing-bars" aria-hidden="true"><i></i><i></i><i></i></span></button><button type="button" class="ios-mini-play" data-ios-play aria-pressed="false" aria-label="${copy('Play or pause', '播放或暂停')}"><span data-ios-play-icon>${icon('play')}</span></button><button type="button" class="ios-mini-play" data-ios-next aria-label="${copy('Next track', '下一首')}">${icon('next')}</button></div><div class="ios-navigation-row"><nav class="ios-tabbar ios-optic" data-ios-optic data-liquid-profile="composer" data-ios-tabs aria-label="${copy('Music navigation', '音乐导航')}"><span class="ios-optic-light" aria-hidden="true"></span><span class="ios-tab-selection" data-ios-selection data-liquid-glass data-liquid-profile="selection" aria-hidden="true"></span>${[
    ['home', 'Listen Now', '现在就听'],
    ['browse', 'Browse', '发现'],
    ['radio', 'Radio', '广播'],
    ['library', 'Library', '资料库'],
  ]
    .map(
      ([key, a, b], index) =>
        `<button type="button" class="ios-tab" data-ios-tab="${key}" aria-pressed="${index === 0}">${icon(key as LiquidIconName)}<span>${copy(a!, b!)}</span></button>`,
    )
    .join(
      '',
    )}</nav>${optic('search', copy('Search music', '搜索音乐'), 'data-ios-search-open aria-expanded="false"', 'ios-search-launch')}<form class="ios-search-bar ios-optic" data-ios-optic data-liquid-profile="composer" data-ios-search-form data-overlay-escape="true" hidden>${icon('search')}<input type="search" data-ios-query aria-label="${copy('Search music', '搜索音乐')}" placeholder="${copy('Artists, songs, albums', '艺人、歌曲、专辑')}" autocomplete="off"><button type="button" data-ios-search-close aria-label="${copy('Close search', '关闭搜索')}">${icon('close')}</button></form></div></div><section class="ios-player-overlay" data-ios-player-overlay role="dialog" aria-modal="true" aria-label="${copy('Now Playing', '正在播放')}" data-overlay-escape="true" hidden><div class="ios-player-sheet"><div class="ios-player-backdrop" aria-hidden="true"><i></i><b></b></div><header class="ios-player-top">${optic('down', copy('Close player', '收起播放器'), 'data-ios-collapse')}<span>${copy('NOW PLAYING', '正在播放')}</span>${optic('more', copy('Playback queue', '播放队列'), 'data-ios-info')}</header><div class="ios-player-art">${art('blue', 'BLUE<br>HOUR', 'ASTER')}</div><div class="ios-player-title"><div><h2 data-ios-now-title>${copy('Midnight City', '午夜漫游')}</h2><p data-ios-now-artist>ASTER</p></div>${optic('heart', copy('Favourite track', '喜欢这首歌'), 'data-ios-like aria-pressed="false"')}</div><div class="ios-progress-control"><input type="range" data-ios-progress min="0" max="249" value="76" aria-label="${copy('Playback position', '播放进度')}"><div><output data-ios-time>1:16</output><span data-ios-remaining>−2:53</span></div></div><div class="ios-transport"><button type="button" data-ios-shuffle aria-pressed="false" aria-label="${copy('Shuffle', '随机播放')}">${icon('shuffle')}</button><button type="button" class="ios-previous" data-ios-prev aria-label="${copy('Previous track', '上一首')}">${icon('next')}</button>${optic('play', copy('Play or pause', '播放或暂停'), 'data-ios-play aria-pressed="false"', 'ios-main-play')}<button type="button" data-ios-next aria-label="${copy('Next track', '下一首')}">${icon('next')}</button><button type="button" data-ios-repeat aria-pressed="false" aria-label="${copy('Repeat', '循环播放')}">${icon('repeat')}</button></div><label class="ios-volume">${icon('speaker')}<input type="range" min="0" max="100" value="65" aria-label="${copy('Volume', '音量')}"></label><p class="ios-player-caption">${copy('Interactive player study · no audio', '播放器交互示例 · 无音频')}</p></div></section><div class="sc-notice ios-notice" role="status" aria-live="polite" hidden></div></div>`;
}
