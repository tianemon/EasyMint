import type { VisualSpec } from './spec';
import { sceneIcon } from './scene-icons';

export function renderGlassShowcase(spec: VisualSpec): string {
  const english = spec.selection.locale === 'en';
  const copy = (en: string, zh: string) => (english ? en : zh);
  const control = (icon: string, label: string, attrs: string) =>
    `<button type="button" aria-label="${label}" title="${label}" ${attrs}>${sceneIcon(icon)}</button>`;
  const tasks = [
    ['09:00', copy('Gather visual references', '收集视觉参考')],
    ['11:30', copy('Explore a new direction', '探索新的设计方向')],
    ['15:00', copy('Share with the team', '和团队分享想法')],
  ];
  const days = Array.from({ length: 35 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 9, i - 2));
    const label = date.toLocaleDateString(english ? 'en-US' : 'zh-CN', {
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });
    return `<button type="button" data-gx-date aria-label="${label}" aria-pressed="${i === 26}" class="${date.getUTCMonth() === 9 ? '' : 'is-muted'}">${date.getUTCDate()}</button>`;
  }).join('');
  return `<div class="sc-page gx-page gx-frost" data-gx-root data-sc-scene="glass-workspace" data-style="glass" data-effect="${spec.selection.effect}" data-palette="${spec.selection.palette}" id="sc-top">
    <div class="gx-frost-scene" data-gx-scene>
      <div class="gx-ambient" aria-hidden="true"><i></i><b></b><em></em><span></span></div>
      <header class="gx-masthead"><strong>aura</strong><span>${copy('Studio workspace', '创意工作台')}</span>
        <time>${copy('Saturday, Oct 24', '10月24日，星期六')}</time></header>
      <div class="gx-frost-layout">
        <aside class="gx-frost-rail gx-frost-surface" aria-label="${copy('Workspace navigation', '工作空间导航')}">
          ${control('browse', copy('Overview', '总览'), 'data-gx-workspace="overview" aria-pressed="true"')}
          ${control('calendar', copy('Schedule', '日程'), 'data-gx-workspace="calendar" aria-pressed="false"')}
          ${control('folder', copy('Files', '文件'), 'data-gx-workspace="files" aria-pressed="false"')}
          ${control('more', copy('More', '更多'), 'data-gx-more aria-expanded="false"')}
        </aside>
        <section class="gx-artboard">
          <small>01　/　STUDIO SERIES</small>
          <h1>${copy('Undertow', '潮汐')}</h1>
          <p>${copy('An identity study in light and water', '海岸音乐节 · 视觉提案')}</p>
          <button class="gx-focus gx-frost-surface" type="button" data-gx-file>
            ${sceneIcon('layers')}<span><strong>Moodboard.fig</strong><small>${copy('Open project file', '打开项目文件')}</small></span>${sceneIcon('arrowUp')}
          </button>
        </section>
        <div class="gx-frost-board gx-frost-surface">
          <div class="gx-board-heading"><h2>${copy('Today', '我的一天')}</h2>
            ${control('plus', copy('Add a task', '添加任务'), 'data-gx-add-task')}
          </div>
          <section data-gx-panel="overview">
            <div class="gx-section-title"><h3>${copy('Tasks', '待办事项')}</h3><span data-gx-count>1 / 3</span></div>
            <div data-gx-task-list>${tasks.map(([when, title], i) => `<label class="gx-task"><input type="checkbox" ${i === 0 ? 'checked' : ''}><span>${title}</span><small>${when}</small></label>`).join('')}</div>
          </section>
          <section data-gx-panel="calendar" hidden><span class="gx-eyebrow">${copy('October 24', '10月24日')}</span>
            <p data-gx-empty hidden>${copy('Nothing scheduled for this date.', '这一天暂无安排。')}</p>
            <div class="gx-agenda">${tasks.map(([when, title]) => `<time>${when}</time><strong>${title}</strong>`).join('')}</div>
          </section>
            <section class="gx-calendar">
              <div class="gx-section-title"><h3>${copy('October', '十月')}</h3><span>2026</span></div>
              <div class="gx-weekdays">${(english ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : Array.from('一二三四五六日')).map((v) => `<span>${v}</span>`).join('')}</div>
              <div class="gx-dates">${days}</div>
            </section>
          <section data-gx-panel="files" hidden>${['Moodboard.fig', 'Brand exploration.pdf', 'Notes.md'].map((name, i) => `<button type="button" data-gx-file>${sceneIcon('file')}<strong>${name}</strong><span>${[24, 12, 8][i]} MB</span></button>`).join('')}</section>
          <section data-gx-panel="about" hidden>
            <label>${copy('Workspace name', '空间名称')}<input type="text" value="aura" maxlength="24" aria-label="${copy('Workspace name', '空间名称')}"></label>
            <p>${copy('Storage', '已用空间')}　44 MB / 2 GB</p>
            <p>${copy('Changes stay in this preview.', '修改仅在当前预览中保留。')}</p>
          </section>
        </div>
      </div>
    </div>
    <div class="sc-notice gx-notice" role="status" aria-live="polite" hidden></div>
  </div>`;
}
