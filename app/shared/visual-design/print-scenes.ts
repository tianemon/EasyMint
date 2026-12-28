import { sceneIcon as icon } from './scene-icons';

type Header = (brand: string, section: string, tail?: string) => string;

// Five editorial and store compositions. They share navigation semantics, not a page grid.
export function printScene(id: string, en: boolean, header: Header): string | undefined {
  const copy = (a: string, b: string) => (en ? a : b);
  const story = (n: number, title: string, meta: string) => `
    <article class="scene-story">
      <span>0${n}</span><div><small>${meta}</small><h3>${title}</h3></div>
      <button type="button" class="scene-icon-button" data-sc-expand aria-label="${copy('Read', '阅读')} ${title}">${icon('arrowUp')}</button>
    </article>`;
  const subscribe = (label: string) =>
    `<form class="scene-letter"><label>${label}<input type="email" required placeholder="you@example.com" aria-label="${copy('Email address', '邮箱地址')}"></label><button type="submit" aria-label="${copy('Subscribe', '订阅')}">${icon('mail')}</button></form>`;

  if (id === 'minimalism')
    return `
    ${header('fieldnotes.', copy('Journal', '日志'), '<span class="scene-issue">VOL. 24</span>')}
    <article class="folio-entry" id="scene-main">
      <div class="folio-date"><time datetime="2026-10-01">01</time> OCT 2026</div>
      <div>
        <small>${copy('Spaces　 /　 6 min read', '空间　 /　 阅读 6 分钟')}</small>
        <h1>${copy('The space between things', '物件之间的空间')}</h1>
        <p>${copy('A shelf can hold a hundred objects and still feel empty. What changes a room is often the distance between the things we choose to keep.', '架子上可以放一百件物品，却仍让人觉得空。改变一个房间的，往往是我们决定留下的物件，以及它们之间的距离。')}</p>
        <button type="button" data-sc-expand>${copy('Keep reading', '继续阅读')} ${icon('arrow')}</button>
      </div>
    </article>
    <section class="minimal-essays" id="scene-secondary">
      ${story(1, copy('The space between things', '物件之间的空间'), copy('Spaces · 6 min', '空间 · 6 分钟'))}
      ${story(2, copy('An ordinary morning', '一个普通的清晨'), copy('Daily life · 4 min', '日常 · 4 分钟'))}
      ${story(3, copy('Keep what matters', '留下真正重要的'), copy('Objects · 8 min', '物件 · 8 分钟'))}
    </section>
    ${subscribe(copy('Letters from the journal', '订阅下一篇随笔'))}`;

  if (id === 'editorial')
    return (
      `
    ${header('THE MARGIN', copy('Issue 24', '本期封面'), '<span>OCT 2026</span>')}
    <section class="edition-feature margin-story" id="scene-main">
      <button class="edition-architecture" type="button" aria-label="${copy('Read the cover story', '打开封面文章')}" data-sc-expand></button>
      <div class="margin-lead">
        <strong>024</strong>
        <span>${copy('Architecture　/　Places', '建筑　/　地方')}</span>
        <h1>${copy('The places<br>we become', '我们栖居的，<br>也是我们。')}</h1>
        <p>${copy('A pine, a sliver of sea and a home shaped by the afternoon sun.', '一棵松、一线海面，和一间由午后阳光塑造的家。')}</p>
        <button type="button" data-sc-expand>${copy('Read the story', '翻开封面故事')} ${icon('arrowUp')}</button>
      </div>
    </section>
    <section class="edition-contents" id="scene-secondary">
      <span class="scene-eyebrow">${copy('In this issue', '本期目录')}</span>
      ${story(1, copy('A room of one’s own', '属于自己的房间'), copy('Spaces · 08 pages', '空间 · 08 页'))}
      ${story(2, copy('Objects with a second life', '物件的第二次生命'), copy('Objects · 06 pages', '物件 · 06 页'))}
    </section>` + subscribe(copy('The next issue, in your inbox', '接收下期电子刊'))
    );

  if (id === 'luxury') {
    const editions = [
      ['FORM / 014', copy('Celadon', '青釉花器'), copy('Glazed stoneware', '开片青釉 · 炻器'), '24 cm', '07 / 40'],
      ['LOOP / 002', copy('Fold light', '折光台灯'), copy('Brushed aluminium', '拉丝铝 · 暖光'), '42 cm', '02 / 60'],
      ['STILL / 008', copy('Basalt', '玄岩浅钵'), copy('Textured stoneware', '火山釉 · 炻器'), '32 cm', '08 / 25'],
    ];
    const plate = (index: number) => `<span class="atelier-photo piece-${index}" aria-hidden="true"></span>`;
    return `
      ${header('ÉDITION', copy('Atelier', '器物'), `<button type="button" class="scene-icon-button" aria-label="${copy('Save collection', '收藏系列')}" data-sc-toggle aria-pressed="false">${icon('bookmark')}</button>`)}
      <section class="atelier" id="scene-main">
        <h1 class="print-visually-hidden">${copy('Atelier collection', '器物收藏展')}</h1>
        <div class="luxury-collection-grid">
          ${editions
            .map(
              ([code, name, material, size, edition], i) => `
            <article data-atelier-plate="${i}" ${i ? 'hidden' : ''}>
              <button type="button" class="atelier-zoom" data-atelier-zoom aria-pressed="false" aria-label="${copy('Magnify the finish', '放大材质细节')}">
                ${plate(i)}<span>${icon('zoom')}</span>
              </button>
              <div class="atelier-label">
                <h3>${code}</h3><h2>${name}</h2>
                <p>${material}　/　${size}</p><small>${copy('Edition', '限量编号')}　${edition}</small>
                <button type="button" data-sc-expand>${copy('Details & enquiries', '了解这件器物')} ${icon('arrowUp')}</button>
              </div>
            </article>`,
            )
            .join('')}
        </div>
      </section>
      <section class="atelier-films" id="scene-secondary">
        ${editions.map(([code, name], i) => `<button type="button" data-atelier-item="${i}" aria-label="${name}" aria-pressed="${i === 0}">${plate(i)}<span>${code}</span></button>`).join('')}
      </section>`;
  }

  if (id === 'flat') {
    const items = [
      ['lamp', 'LOOP', 'Home', 280, copy('Desk lamp', '折叠台灯')],
      ['bag', 'ARC', 'Carry', 168, copy('Everyday tote', '帆布袋')],
      ['vase', 'FORM', 'Home', 360, copy('Ceramic vessel', '陶瓷花器')],
    ] as const;
    return `
      ${header('OBJECT / CLUB', copy('Shop', '选购好物'), `<button type="button" class="scene-bag" data-sc-bag aria-label="${copy('Shopping bag', '购物袋')}">${icon('bag')}<span data-sc-cart-count>0</span></button>`)}
      <section class="flat-stage" id="scene-main">
        <h1 class="print-visually-hidden">${copy('Everyday objects', '日常好物')}</h1>
        ${items
          .map(
            ([kind, name, , price, desc], i) => `
          <div class="flat-pair tone-${i}" data-feature-product="${i}" ${i ? 'hidden' : ''}>
            <button type="button" data-journey-product="${i}" class="flat-object" aria-label="${desc}">${productArt(kind)}</button>
            <div class="flat-copy"><small>OBJECT　/　00${i + 1}</small>
              <h2>${name}</h2><strong>${desc}　¥${price}</strong>
              <p>${copy(['A warm pool of light for the last page of the day.', 'Room for a paperback, keys and the walk home.', 'An ordinary branch becomes the centrepiece.'][i]!, ['把暖光留给睡前的最后一页。', '装下一本书和沿途的小发现。', '一根枝条，就能改变桌面的风景。'][i]!)}</p>
              <button type="button" data-feature-buy="${i}">${icon('plus')} ${copy('Add to bag', '加入购物袋')}</button>
            </div>
          </div>`,
          )
          .join('')}
        <span class="flat-feedback" role="status" data-feature-feedback></span>
      </section>
      <section id="scene-secondary">
        <div class="scene-section-title"><h2>${copy('Collection', '日常精选')}</h2>
          <div class="scene-tabs">${[copy('All', '全部'), copy('Home', '居家'), copy('Carry', '随行')].map((name, i) => `<button type="button" class="sc-button sc-secondary" data-sc-filter="${i}" aria-pressed="${i === 0}">${name}</button>`).join('')}</div>
        </div>
        <div class="sc-products curated-products">
          ${items
            .map(
              ([kind, name, group, price, desc], i) => `<article data-sc-product="${group}">
            <div class="product-object tone-${i}"><button type="button" data-feature-pick="${i}" aria-label="${copy('Feature', '展示')} ${name}">${productArt(kind)}</button>
            <button type="button" class="scene-icon-button" data-sc-add aria-label="${copy(`Add ${name} to bag`, `将 ${name} 加入购物袋`)}">${icon('plus')}</button></div>
            <div class="product-caption"><h3><button type="button" class="scene-title-link" data-journey-product="${i}">${name}</button></h3><span>¥${price}</span></div><small>${desc}</small>
          </article>`,
            )
            .join('')}
        </div>
      </section>`;
  }

  if (id === 'retro')
    return `
    ${header('OFF / GRID', copy('Poster', '主视觉'), `<span>24—26 OCT　2026</span>`)}
    <section class="print-festival" id="scene-main">
      <div class="print-festival-copy">
        <small>${copy('Independent art & design weekend', '独立艺术与设计周末')}</small>
        <h1>MAKE<br>SOME<br><em>NOISE.</em></h1>
        <strong>10.24 — 10.26</strong>
      </div>
      <svg viewBox="0 0 300 450" preserveAspectRatio="xMidYMid slice" class="print-blocks" aria-hidden="true">
        <path d="M0 0H300V450H0Z" fill="#f3e8cb"/>
        <circle cx="150" cy="75" r="150" fill="#ef5030"/>
        <path d="M0 0H150L0 150Z" fill="#163cb1"/>
        <path d="M150 0H300V150Z" fill="#ffc854"/>
        <circle cx="150" cy="75" r="46" fill="#111930"/>
        <path d="M0 150H150V300H0Z" fill="#ffbf42"/>
        <path d="M150 150H300V300H150Z" fill="#2865e4"/>
        ${Array.from({ length: 8 }, (_, i) => `<path d="M${i * 18.75} 150v150" stroke="#121c3e" stroke-width="9"/>`).join('')}
        <path d="M150 150A150 150 0 0 0 300 300V150Z" fill="#f3e8cb"/>
        <path d="M150 300A75 75 0 0 1 300 300Z" fill="#172649"/>
        <path d="M0 300H300V450H0Z" fill="#ed502f"/>
        <path d="M0 450A150 150 0 0 1 150 300V450ZM150 450A150 150 0 0 1 300 300V450Z" fill="#0f1b38"/>
        <circle cx="75" cy="375" r="40" fill="#f1e0bc"/><circle cx="225" cy="375" r="40" fill="#ffb942"/>
      </svg>
      <svg viewBox="0 0 380 420" class="print-grooves" aria-hidden="true">
        <g transform="rotate(-19 190 210)">
          ${Array.from({ length: 14 }, (_, i) => `<circle cx="193" cy="202" r="${49 + i * 11}" fill="none" stroke="currentColor" stroke-width="${3 + i * 0.29}"/>`).join('')}
          <path d="M-30 152H405V253H-30Z" fill="var(--poster-red)"/>
          <circle cx="193" cy="202" r="54" fill="var(--poster-ink)"/><circle cx="193" cy="202" r="15" fill="var(--poster-paper)"/>
        </g>
      </svg>
    </section>
    <section class="retro-programme" id="scene-secondary">
      <div class="scene-section-title"><h2>${copy('Programme', '现场日程')}</h2><div class="scene-tabs">${['ALL', 'TALKS', 'LIVE'].map((label, i) => `<button type="button" class="sc-button sc-secondary" data-sc-programme="${i}" aria-pressed="${i === 0}">${label}</button>`).join('')}</div></div>
      ${[
        ['14:00', 'IN GOOD SHAPE', 'TALKS'],
        ['16:30', 'OUT OF OFFICE', 'TALKS'],
        ['19:00', 'AFTER THE GRID', 'LIVE'],
      ]
        .map(
          ([time, title, group], i) =>
            `<article data-sc-programme-item="${group}"><strong>${time}</strong><h3><button type="button" class="scene-title-link" data-journey-programme="${i}">${title}</button></h3><small>${group}</small></article>`,
        )
        .join('')}
      <button type="button" class="sc-button" data-sc-ticket>${copy('Reserve a seat', '预留席位')} ${icon('arrowUp')}</button>
    </section>`;
}

function productArt(kind: string) {
  const shapes: Record<string, string> = {
    lamp: '<path d="M56 220h137v13H56zM73 219l77-88-6-6-83 94zM149 129L86 77l7-9 65 54Z"/><circle cx="155" cy="129" r="13"/><circle cx="155" cy="129" r="5" fill="var(--paper)"/><g transform="rotate(28 86 86)"><path d="M57 60Q85 19 113 60l20 48H37Z"/><path d="M70 105a16 16 0 0 0 32 0" fill="#fff7ca"/></g>',
    bag: '<path d="M42 82h166l-13 146H55Z"/><path d="M88 106V74a37 37 0 0 1 74 0v32" stroke="currentColor" stroke-width="12" fill="none"/><path d="M82 135a43 43 0 0 0 86 0" fill="var(--paper)"/>',
    vase: '<path d="M94 30h62v35c0 25 60 26 60 97 0 26-10 53-35 70H69c-25-17-35-44-35-70 0-71 60-72 60-97Z"/><ellipse cx="125" cy="30" rx="31" ry="6" fill="#122745"/><path d="M34 155h182v17H34Z" fill="var(--paper)"/>',
  };
  return `<svg class="scene-object" viewBox="0 0 250 260" fill="currentColor" aria-hidden="true">${shapes[kind]}</svg>`;
}
