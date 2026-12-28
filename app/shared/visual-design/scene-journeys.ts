/** Complete local journeys. Capturing handlers replace illustrative toast-only actions. */
export function mountSceneJourneys(root: HTMLElement, english: boolean, icon: (name: string) => string): () => void {
  const copy = (en: string, zh: string) => (english ? en : zh);
  const remembered = (() => {
    try {
      return JSON.parse(root.dataset.journeyState ?? '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const button = (label: string, attrs = '', secondary = false) =>
    `<button ${attrs.includes('type=') ? '' : 'type="button"'} class="sc-button${secondary ? ' sc-secondary' : ''}" ${attrs}>${label}</button>`;
  const field = (label: string, name: string, value = '', area = false) =>
    `<label class="journey-field"><span>${label}</span>${area ? `<textarea name="${name}" required rows="5">${escape(value)}</textarea>` : `<input name="${name}" required value="${escape(value)}">`}</label>`;
  const stack: Array<{ page: HTMLElement; origin: HTMLElement | null; scroll: number }> = [],
    hidden = new Map<HTMLElement, HTMLElement['hidden']>(),
    animations = new Set<Animation>();
  const scroller =
    root.closest<HTMLElement>('.sc-preview-scroll, .visual-showcase-project > .sample-main') ??
    (document.scrollingElement as HTMLElement);
  const back = () => {
    const item = stack.pop();
    if (!item) return;
    item.page.remove();
    if (stack.length) {
      stack.at(-1)!.page.hidden = false;
      root.dataset.journey = stack.at(-1)!.page.dataset.journeyPage!;
    } else {
      hidden.forEach((was, node) => {
        node.hidden = was;
      });
      hidden.clear();
      delete root.dataset.journey;
    }
    if (scroller) scroller.scrollTop = item.scroll;
    if (item.origin?.isConnected && !item.origin.closest('[hidden]')) item.origin.focus({ preventScroll: true });
  };
  const open = (title: string, body: string, kind = 'detail') => {
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null,
      scroll = scroller?.scrollTop ?? 0;
    if (stack.length) stack.at(-1)!.page.hidden = true;
    else
      for (const node of root.children) {
        if (node instanceof HTMLElement && !node.matches('.scene-header,.sc-notice')) {
          hidden.set(node, node.hidden);
          node.hidden = true;
        }
      }
    root.dataset.journey = kind;
    const page = document.createElement('section');
    page.className = `scene-journey scene-view-${kind}`;
    page.dataset.journeyPage = kind;
    page.dataset.overlayEscape = 'true';
    page.innerHTML = `<div class="journey-breadcrumb">${button(copy('Back', '返回'), 'data-journey-back', true)}<span>${copy('PREVIEW / ', '预览 / ')}${escape(title)}</span></div><header class="journey-heading"><h1 tabindex="-1">${escape(title)}</h1></header>${body}`;
    root.append(page);
    stack.push({ page, origin, scroll });
    if (scroller) scroller.scrollTop = 0;
    page.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    if (!matchMedia('(prefers-reduced-motion:reduce)').matches) {
      const animation = page.animate?.(
        [
          { opacity: 0.2, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 220, easing: 'cubic-bezier(.22,.8,.2,1)' },
      );
      if (animation) {
        animations.add(animation);
        void animation.finished.then(
          () => animations.delete(animation),
          () => animations.delete(animation),
        );
      }
    }
    return page;
  };
  const current = () => stack.at(-1)?.page;
  const enquiries = new Map<string, string>(Array.isArray(remembered.enquiries) ? remembered.enquiries : []);
  const products = [
    {
      name: 'LOOP',
      price: 280,
      desc: copy(
        'A folded aluminium task lamp with a warm, adjustable light.',
        '折叠铝制台灯，提供柔和、可调的桌面照明。',
      ),
      spec: copy('Aluminium / 32 cm / warm white', '铝材 / 32 cm / 暖白光'),
    },
    {
      name: 'ARC',
      price: 168,
      desc: copy(
        'A sturdy canvas tote, made for books, groceries and everyday detours.',
        '结实耐用的帆布袋，装下书本、采购和日常的小小绕行。',
      ),
      spec: copy('Cotton canvas / 14 L / washable', '棉帆布 / 14 L / 可水洗'),
    },
    {
      name: 'FORM',
      price: 360,
      desc: copy(
        'A hand-finished ceramic vessel. Every piece keeps a trace of its making.',
        '手工完成的陶瓷花器，每一件都留有制作的痕迹。',
      ),
      spec: copy('Stoneware / 24 cm / handmade', '炻器 / 24 cm / 手工制作'),
    },
  ];
  const cart = new Map<number, number>(Array.isArray(remembered.cart) ? remembered.cart : []);
  const updateCart = () => {
    const count = [...cart.values()].reduce((a, b) => a + b, 0);
    root.querySelectorAll('[data-sc-cart-count]').forEach((n) => (n.textContent = String(count)));
  };
  const cartPage = () => {
    const total = [...cart].reduce((sum, [id, n]) => sum + products[id]!.price * n, 0);
    const rows = [...cart]
      .map(([id, n]) => {
        const p = products[id]!;
        return `<article class="journey-cart-row"><div><h2>${p.name}</h2><p>${p.spec}</p></div><span>¥${p.price}</span><div class="journey-stepper">${button(icon('minus'), `data-journey-cart="${id}" data-delta="-1" aria-label="${copy('Decrease quantity', '减少数量')}"`, true)}<output>${n}</output>${button(icon('plus'), `data-journey-cart="${id}" data-delta="1" aria-label="${copy('Increase quantity', '增加数量')}"`, true)}</div>${button(copy('Remove', '移除'), `data-journey-remove="${id}"`, true)}</article>`;
      })
      .join('');
    return `<div data-cart-body>${rows || `<div class="journey-empty"><h2>${copy('Room for something good.', '还没有挑选物件。')}</h2><p>${copy('Explore the collection and add an object you like.', '去精选系列看看，把喜欢的物件放进来。')}</p>${button(copy('Continue shopping', '继续选购'), 'data-journey-back')}</div>`}${cart.size ? `<div class="journey-order-total" role="status"><span>${copy('Total', '合计')}</span><strong>¥${total}</strong></div>${button(copy('Review demo order', '确认演示订单'), 'data-journey-checkout')}<p class="journey-caption">${copy('Local demonstration. No payment or real order is submitted.', '本地演示，不支付、不提交真实订单。')}</p>` : ''}</div>`;
  };
  const refreshCart = () => {
    const body = current()?.querySelector('[data-cart-body]');
    if (body) body.outerHTML = cartPage();
    updateCart();
  };
  const addProduct = (id: number) => {
    cart.set(id, (cart.get(id) ?? 0) + 1);
    updateCart();
    const product = root.querySelectorAll('.curated-products>article')[id];
    if (product) {
      let feedback = product.querySelector<HTMLElement>('.journey-added');
      if (!feedback) {
        feedback = document.createElement('p');
        feedback.className = 'journey-added';
        feedback.setAttribute('role', 'status');
        product.append(feedback);
      }
      feedback.textContent = copy(`In your bag · ${cart.get(id)}`, `已加入购物袋 · ${cart.get(id)} 件`);
    }
  };
  const articleBodies = [
    [
      copy('The space between things', '物件之间的空间'),
      copy(
        'A shelf can hold a hundred objects and still feel empty. What changes a room is often the distance between the things we choose to keep.',
        '架子上可以放一百件物品，却仍让人觉得空。改变一个房间的，往往是我们决定留下的物件，以及它们之间的距离。',
      ),
      copy('Make room for attention', '给注意力留出位置'),
      copy(
        'Start with a single surface. Move everything away, then return only what has a purpose, a memory, or a shape you enjoy. The space you leave is useful too.',
        '从一个小台面开始。先移走所有东西，再放回有用途、有记忆，或让你喜欢的物件。那些留下的空白，同样有用。',
      ),
    ],
    [
      copy('An ordinary morning', '一个普通的清晨'),
      copy(
        'Before the screen lights up, there is a brief kind of quiet. Water boils, a window opens, and the room slowly becomes part of the day.',
        '在屏幕亮起之前，有一小段安静。水开始沸腾，窗户被推开，房间慢慢成为这一天的一部分。',
      ),
      copy('Keep one small ritual', '留住一个小仪式'),
      copy(
        'Choose something that asks for your hands: grinding coffee, watering a plant, folding a blanket. Repetition can be a gentle way of arriving in the present.',
        '选一件需要动手的小事：磨咖啡、浇花、叠好毯子。重复，有时是温柔地回到当下的方法。',
      ),
    ],
    [
      copy('Keep what matters', '留下真正重要的'),
      copy(
        'The most useful object is rarely the newest one. It is the bowl that fits your hands, the lamp you repair, the bag that travels with you.',
        '最有用的物件，很少是最新的那一件。它是合手的碗、修过的灯，还有陪你走过很多地方的包。',
      ),
      copy('Care as a design choice', '把照顾，也当作设计'),
      copy(
        'Before replacing an object, learn how it is made. Tighten a joint, mend a seam, or ask its maker for a spare part. A longer life gives an object a deeper meaning.',
        '在替换之前，先了解它是怎么做出来的。拧紧连接、缝好开线，或向制作者询问零件。更长的使用时间，让物件有了更深的意义。',
      ),
    ],
  ];
  const readArticle = (trigger: HTMLElement) => {
    const owner = trigger.closest<HTMLElement>('article,.edition-feature')!,
      siblings = [...root.querySelectorAll('.scene-story')],
      index = Math.max(0, siblings.indexOf(owner));
    const base = owner.classList.contains('edition-feature')
        ? [
            copy('The places we become', '我们栖居的，也是我们'),
            copy(
              'A doorway frames the afternoon. As light moves across a wall, a familiar room becomes new again. We visit a home that has been made slowly, one decision at a time.',
              '一道门框住午后。光沿着墙移动，熟悉的房间又有了新面貌。我们走进一个慢慢建立起来的家，每个决定都留下了痕迹。',
            ),
            copy('A conversation with light', '与光相处'),
            copy(
              'The people who live here resisted the urge to finish everything at once. They learned where the morning sun lands, which chair a guest chooses, and how a shared table changes an evening.',
              '住在这里的人，没有急着一次完成所有布置。他们先了解晨光落在哪里，客人更喜欢哪张椅子，一张共享的桌子如何改变夜晚。',
            ),
          ]
        : articleBodies[(root.dataset.style === 'editorial' && index === 1 ? 2 : index) % 3]!,
      title =
        owner
          .querySelector<HTMLElement>('h1,h2,h3')
          ?.innerText?.trim()
          .replace(/\n/g, english ? ' ' : '') ?? base[0]!;
    const art = owner.querySelector('.edition-architecture')
      ? '<div class="edition-architecture" aria-hidden="true"></div>'
      : '';
    open(
      title,
      `<article class="journey-reader">${art}<p class="journey-lead">${base[1]}</p><p>${copy('This journal follows the way ordinary spaces and objects shape the days we live. Each detail is an invitation to notice, rather than collect.', '这本日志关注普通空间和物件，如何塑造我们度过的每一天。每一个细节，都邀请我们多看一眼，而不是多拥有一件。')}</p><h2>${base[2]}</h2><p>${base[3]}</p><blockquote>${copy('A little less, with a little more attention.', '少一点，认真一点。')}</blockquote><p>${copy('Try it today. Choose one corner, spend ten quiet minutes with it, and leave something better than you found it.', '今天就可以试试。选一个角落，安静地待上十分钟，让它比原来更好一点。')}</p><div class="journey-reader-end"><span>${copy('You reached the end.', '已读到文末。')}</span>${button(copy('Back to the issue', '返回本期目录'), 'data-journey-back', true)}</div></article>`,
      'reader',
    );
  };
  const projects = () => [...root.querySelectorAll<HTMLElement>('[data-sc-work-item]')];
  const projectDrafts = new Map<number, { checks: boolean[]; note: string }>(
    Array.isArray(remembered.projectDrafts) ? remembered.projectDrafts : [],
  );
  const projectPage = (row: HTMLElement) => {
    const index = projects().indexOf(row),
      draft = projectDrafts.get(index),
      taskSets = english
        ? [
            ['Confirm the identity direction', 'Set typography and colour rules', 'Deliver the brand asset pack'],
            ['Review navigation and content', 'Build the responsive home page', 'Run accessibility checks'],
            ['Prepare the release announcement', 'Collect channel assets', 'Rehearse the release flow'],
            ['Unify semantic colour tokens', 'Review component states', 'Publish the change log'],
          ]
        : [
            ['确认品牌标识方向', '确定字体与色彩规范', '交付品牌资产包'],
            ['评审导航和内容结构', '完成响应式首页', '执行可访问性检查'],
            ['准备发布公告', '整理渠道素材', '演练发布流程'],
            ['统一语义色变量', '检查组件状态', '整理版本变更记录'],
          ];
    const projectTasks =
      taskSets[index] ??
      (english
        ? ['Define project scope', 'Build the first prototype', 'Review the handoff']
        : ['明确项目范围', '完成首轮原型', '评审交付内容']);
    const title = row.querySelector('strong')?.textContent ?? '',
      owner = row.querySelector('.business-owner')?.lastChild?.textContent ?? 'Jun';
    const page = open(
      title,
      `<div class="journey-project-meta"><span>${copy('Owner', '负责人')}<strong>${escape(owner)}</strong></span><span>${copy('Stage', '阶段')}<strong>${escape(row.querySelector('.business-status')?.textContent ?? '')}</strong></span><span>${copy('Delivery', '交付')}<strong>${escape(row.querySelector('[data-due]')?.textContent ?? '28 OCT')}</strong></span></div><div class="journey-project-columns"><section><h2>${copy('Delivery checklist', '交付清单')}</h2>${projectTasks.map((name, i) => `<label class="journey-task"><input type="checkbox" data-journey-project-check="${i}" ${(draft?.checks[i] ?? i === 0) ? 'checked' : ''}><span>${name}</span></label>`).join('')}</section><section><h2>${copy('Project notes', '项目记录')}</h2><p>${row.dataset.projectBrief ? escape(row.dataset.projectBrief) : copy(['Review the visual identity before delivering the final brand assets.', 'Make the core website journey clear across desktop and mobile.', 'Bring the release plan, channels and assets into one delivery.', 'Keep components, semantic tokens and release notes consistent.'][index] ?? 'Define a clear first delivery.', ['交付品牌资产前，先确认整套视觉识别方向。', '让官网核心路径在桌面和移动端都清晰可用。', '将发布计划、渠道和素材汇合到一次交付中。', '保持组件、语义变量和版本说明的一致性。'][index] ?? '先明确第一次交付的目标。')}</p><label class="journey-field"><span>${copy('Add a working note', '补充项目记录')}</span><textarea rows="4" data-journey-project-note placeholder="${copy('Write a decision or next step…', '写下决定或下一步……')}">${escape(draft?.note ?? '')}</textarea></label></section></div>`,
      'project',
    );
    page.dataset.projectIndex = String(index);
  };
  const threads = new Map<number, Array<{ name: string; text: string }>>(
    Array.isArray(remembered.threads) ? remembered.threads : [],
  );
  let activeThread = 0;
  const threadPage = (id: number) => {
    activeThread = id;
    const post = root.querySelectorAll<HTMLElement>('.material-post')[id];
    if (!post) return;
    const title = post.querySelector('h2')?.textContent ?? '',
      author = post.querySelector('header strong')?.textContent ?? '';
    const replies = threads.get(id) ?? [
      {
        name: 'Maya',
        text: copy(
          [
            'For me, it was a small interaction that remembered what I was doing.',
            'I return to personal websites that change slowly and keep their own point of view.',
            'I made a small prototype this week. Getting one complete flow working was the best part.',
          ][id % 3]!,
          [
            '对我来说，是一个能记住操作状态的小交互。',
            '我会反复回访那些慢慢更新、有自己视角的个人网站。',
            '这周做了个小原型，把一条完整流程走通，是最有收获的部分。',
          ][id % 3]!,
        ),
      },
      {
        name: 'Jun',
        text: copy(
          [
            'The details work best when they make the next action feel obvious.',
            'I keep a short reading list and revisit a few favourites each month.',
            'Work in progress is worth sharing too. I would love to see the process.',
          ][id % 3]!,
          [
            '细节最好的状态，是让下一步变得自然。',
            '我会整理一份短短的阅读清单，每个月回访几个喜欢的角落。',
            '没有完成的过程也值得分享，很期待看看你怎么做的。',
          ][id % 3]!,
        ),
      },
    ];
    threads.set(id, replies);
    open(
      title,
      `<article class="journey-thread"><span class="scene-pill">${escape(author)}</span><p class="journey-lead">${escape(post.querySelector(':scope>p')?.textContent ?? '')}</p><section data-journey-replies>${replies.map((reply) => `<article class="journey-reply"><strong>${escape(reply.name)}</strong><p>${escape(reply.text)}</p></article>`).join('')}</section><form data-journey-form="reply">${field(copy('Join the discussion', '参与讨论'), 'reply', '', true)}${button(copy('Post reply', '发布回复'), 'type="submit"')}</form></article>`,
      'thread',
    );
  };
  const tracks = [
    ['First Light', 'HELIOS', '04:32'],
    ['Slow Motion', 'NOVA', '06:18'],
    ['Open Window', 'HAMMOCK', '05:16'],
  ];
  let track = Number(root.dataset.audioTrack) || 0,
    elapsed = Number(root.dataset.audioElapsed) || 0,
    transportTimer: ReturnType<typeof setInterval> | undefined;
  const updateHead = () => {
    const length = tracks[track]![2]!.split(':');
    const limit = Number(length[0]) * 60 + Number(length[1]);
    root.style.setProperty('--play-head', `${(elapsed / limit) * 100}%`);
    root
      .querySelectorAll('.studio-timeline span')
      .forEach((span, i) => (span.textContent = time(Math.round((i * limit) / 4))));
  };
  const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const setTrack = (index: number) => {
    track = (index + tracks.length) % tracks.length;
    elapsed = 0;
    const row = tracks[track]!;
    root.querySelectorAll('[data-sc-now]').forEach((node) => (node.textContent = row[0]!));
    const artist = root.querySelector('.neu-track strong+small');
    if (artist) artist.textContent = row[1]!;
    const length = root.querySelector('.neu-track>span');
    if (length) length.textContent = row[2]!;
    root.dataset.audioTrack = String(track);
    root.dataset.audioElapsed = '0';
    updateHead();
    root
      .querySelectorAll('[data-sc-track]')
      .forEach((node, i) => node.setAttribute('aria-pressed', String(i === track)));
    const output = root.querySelector('[data-journey-audio-time]'),
      studio = root.querySelector('.studio-time'),
      progress = root.querySelector<HTMLInputElement>('[data-journey-audio-progress]');
    if (output) output.textContent = `0:00 / ${row[2]}`;
    if (studio) studio.textContent = `0:00 / ${row[2]}`;
    if (progress) {
      progress.value = '0';
      progress.max = String(Number(row[2]!.split(':')[0]) * 60 + Number(row[2]!.split(':')[1]));
    }
  };
  const audioClock = () => {
    if (root.dataset.playing !== 'true') return;
    elapsed++;
    root.dataset.audioElapsed = String(elapsed);
    updateHead();
    const row = tracks[track]!,
      limit = Number(row[2]!.split(':')[0]) * 60 + Number(row[2]!.split(':')[1]);
    if (elapsed >= limit) setTrack(track + 1);
    const output = root.querySelector('[data-journey-audio-time]');
    if (output) output.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
    const progress = root.querySelector<HTMLInputElement>('[data-journey-audio-progress]');
    if (progress) progress.value = String(elapsed);
    const studio = root.querySelector('.studio-time');
    if (studio) studio.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
  };
  if (['neumorphism', 'dark'].includes(root.dataset.style ?? '')) {
    const box = document.createElement('div');
    box.className = 'journey-audio-status';
    box.innerHTML = `<div><span data-journey-audio-time>0:00 / 04:32</span>${button(copy('Queue', '播放列表'), 'data-journey-queue', true)}</div><input type="range" min="0" max="272" value="0" aria-label="${copy('Demo playback progress', '演示播放进度')}" data-journey-audio-progress><small>${copy('Interactive transport simulation · no audio', '播放交互模拟 · 无真实音频')}</small>`;
    root.querySelector('.neu-transport,.studio-transport')?.after(box);
    const studio = root.querySelector('.studio-time'),
      initial = box.querySelector('[data-journey-audio-time]'),
      progress = box.querySelector<HTMLInputElement>('input');
    if (studio) studio.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
    if (initial) initial.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
    if (progress) {
      progress.value = String(elapsed);
      progress.max = String(Number(tracks[track]![2]!.split(':')[0]) * 60 + Number(tracks[track]![2]!.split(':')[1]));
    }
    updateHead();
    transportTimer = setInterval(audioClock, 1000);
  }
  const queuePage = () =>
    open(
      copy('Your listening queue', '播放列表'),
      `<div class="journey-queue">${tracks.map(([title, artist, length], i) => button(`<span>0${i + 1}</span><div><strong>${title}</strong><small>${artist}</small></div><span>${length}</span>`, `data-journey-track="${i}" aria-pressed="${track === i}"`, true)).join('')}</div>`,
      'queue',
    );
  // Store positions as fractions so the composition survives a window resize.
  const moveShape = (shape: HTMLElement, x: number, y: number) => {
    const board = shape.parentElement;
    if (!board || !board.clientWidth || !board.clientHeight) return;
    const clamp = (value: number, limit: number) => Math.max(0, Math.min(value, limit));
    shape.style.left = `${(100 * clamp(x, board.clientWidth - shape.offsetWidth)) / board.clientWidth}%`;
    shape.style.top = `${(100 * clamp(y, board.clientHeight - shape.offsetHeight)) / board.clientHeight}%`;
  };
  const addShape = (tool: HTMLElement) => {
    const canvas = current()?.querySelector<HTMLElement>('[data-journey-canvas]');
    if (!canvas) return;
    canvas.querySelector(':scope>span')?.remove();
    const shape = document.createElement('i');
    shape.className = `journey-shape shape-${tool.dataset.journeyShape}`;
    shape.style.background = paint;
    shape.tabIndex = 0;
    shape.setAttribute('role', 'group');
    shape.setAttribute(
      'aria-label',
      tool.textContent + copy('. Drag or move with arrows. Delete to remove.', '，拖动或用方向键移动，删除键移除'),
    );
    canvas.append(shape);
    moveShape(
      shape,
      canvas.clientWidth * (0.13 + ((shapeCount * 23) % 60) / 100),
      canvas.clientHeight * (0.17 + ((shapeCount * 17) % 55) / 100),
    );
    shapeCount++;
    let dx = 0,
      dy = 0;
    shape.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      shape.setPointerCapture(event.pointerId);
      const box = shape.getBoundingClientRect();
      dx = event.clientX - box.left;
      dy = event.clientY - box.top;
    };
    shape.onpointermove = (event) => {
      if (!shape.hasPointerCapture(event.pointerId)) return;
      const box = canvas.getBoundingClientRect();
      moveShape(
        shape,
        ((event.clientX - box.left - dx) * canvas.offsetWidth) / box.width,
        ((event.clientY - box.top - dy) * canvas.offsetHeight) / box.height,
      );
    };
    shape.onkeydown = (event) => {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        shape.remove();
        tool.focus();
        return;
      }
      const step = event.shiftKey ? 10 : 3;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const move = delta[event.key];
      if (!move) return;
      event.preventDefault();
      moveShape(
        shape,
        (parseFloat(shape.style.left) * canvas.clientWidth) / 100 + move[0],
        (parseFloat(shape.style.top) * canvas.clientHeight) / 100 + move[1],
      );
    };
  };
  const lessonPage = () => {
    paint = '#f06062';
    shapeCount = 0;
    lessonVisits.clear();
    paletteColors.clear();
    const index = Number(root.querySelector<HTMLElement>('.learning-feature')?.dataset.lesson ?? 2);
    activeLesson = index;
    const title = root.querySelector('.learning-feature h2')?.textContent ?? '';
    const page = open(
      title,
      `<div class="journey-lesson"><section><span class="scene-eyebrow">${copy('YOUR STUDIO', '你的创作台')}</span><div class="journey-canvas" data-journey-canvas><span>${copy('Add a shape to begin.', '添加一个形状，开始创作。')}</span></div><div class="journey-shape-tools">${[copy('Circle', '圆形'), copy('Square', '方形'), copy('Triangle', '三角形')].map((shape, i) => button(shape, `data-journey-shape="${i}"`, true)).join('')}${button(copy('Clear', '清空'), 'data-journey-clear', true)}</div><div class="journey-paints">${['#f06062', '#edca40', '#5082d6', '#664dbb'].map((color) => `<button type="button" data-journey-paint="${color}" style="background:${color}" aria-label="${copy('Choose colour', '选择颜色')} ${color}" aria-pressed="${color === '#f06062'}"></button>`).join('')}</div></section><aside><h2>${copy('The brief', '这次的挑战')}</h2><p>${escape(root.querySelector('.learning-feature .sc-post-detail')?.textContent ?? '')}</p><ol><li>${copy('Choose your shapes.', '选择想使用的形状。')}</li><li>${copy('Drag the shapes, or use the arrow keys.', '拖动图形，或用方向键调整位置。')}</li><li>${copy('Keep a version you like.', '留下一个喜欢的版本。')}</li></ol>${button(copy('Complete exercise', '完成练习'), `data-journey-complete-lesson="${index}"`)}<p role="status" data-journey-lesson-status></p></aside></div>`,
      'lesson',
    );
    const studio = page.querySelector('.journey-lesson>section')!;
    if (index === 0)
      studio.innerHTML = `<div class="journey-observation" data-observation-view="front"><div class="journey-cup"><i></i><b></b></div><span data-observation-caption>${copy('FRONT VIEW', '正视图')}</span></div><div class="journey-shape-tools">${[copy('Front', '正面'), copy('From above', '俯视'), copy('Side', '侧面')].map((name, i) => button(name, `data-journey-viewpoint="${i}" aria-pressed="${i === 0}"`, true)).join('')}</div><p>${copy('Visit all three viewpoints and notice what changes.', '切换三个视角，观察杯口、杯身与把手如何变化。')}</p>`;
    if (index === 0) lessonVisits.add(0);
    if (index === 0 || index === 1) page.querySelector('.journey-lesson ol')?.remove();
    if (index === 1)
      studio.innerHTML = `<div class="journey-palette-board"><i data-palette-slot="0"></i><i data-palette-slot="1"></i><i data-palette-slot="2"></i><span>${copy('A palette, in your own words.', '搭配属于自己的色彩。')}</span></div><div class="journey-paints">${['#f06062', '#edca40', '#5082d6', '#664dbb', '#6b9f79', '#f2bfa1'].map((color) => `<button type="button" data-journey-paint="${color}" style="background:${color}" aria-label="${copy('Choose colour', '选择颜色')} ${color}" aria-pressed="false"></button>`).join('')}</div><p data-palette-status>${copy('Choose three colours to build your palette.', '选择三种颜色，组成一套配色。')}</p>`;
    if (index === 3) {
      const label = document.createElement('label');
      label.className = 'journey-field';
      label.innerHTML = `<span>${copy('Your poster title', '海报标题')}</span><input data-journey-poster-title value="MAKE / PLAY">`;
      studio.prepend(label);
      const title = document.createElement('strong');
      title.dataset.posterWordmark = 'true';
      title.textContent = 'MAKE / PLAY';
      page.querySelector('[data-journey-canvas]')?.prepend(title);
      const layouts = document.createElement('div');
      layouts.className = 'journey-shape-tools';
      layouts.innerHTML = [copy('Diagonal', '对角构图'), copy('Centred', '居中构图'), copy('Stacked', '层叠构图')]
        .map((name, i) => button(name, `data-journey-layout="${i}" aria-pressed="${i === 0}"`, true))
        .join('');
      studio.append(layouts);
    }
  };
  let paint = '#f06062',
    shapeCount = 0,
    activeLesson = 2;
  const lessonVisits = new Set<number>(),
    paletteColors = new Set<string>();
  const festival = ['IN GOOD SHAPE', 'OUT OF OFFICE', 'AFTER THE GRID'];
  let ticketEvent = '0';
  const ticketForm = (id: string) => {
    ticketEvent = id;
    open(
      copy('Reserve your place', '预留你的席位'),
      `<form data-journey-form="ticket"><div class="journey-ticket-choice"><span>OFF / GRID — 2026</span><h2>${festival[Number(id)]}</h2><p>${['24 OCT · 14:00 · STUDIO A', '25 OCT · 16:30 · STUDIO B', '26 OCT · 19:00 · MAIN STAGE'][Number(id)]}</p></div><div class="journey-event-options" role="group" aria-label="${copy('Choose an event', '选择场次')}">${festival.map((title, i) => button(title, `data-journey-ticket-choice="${i}" aria-pressed="${Number(id) === i}"`, true)).join('')}</div>${field(copy('Name on your demo ticket', '演示票券姓名'), 'name')}<label class="journey-field"><span>${copy('Seats', '席位数量')}</span><input type="hidden" name="seats" value="1"><div class="journey-seat-options" role="group" aria-label="${copy('Seats', '席位数量')}">${[1, 2, 3].map((n) => button(String(n), `data-journey-seats="${n}" aria-pressed="${n === 1}"`, true)).join('')}</div></label>${button(copy('Create demo ticket', '生成演示票券'), 'type="submit"')}<p class="journey-caption">${copy('Local preview only. No payment or real reservation.', '仅本地预览，不付费，不占用真实席位。')}</p></form>`,
      'ticket',
    );
  };
  type PaperDay = {
    note: string;
    tasks: Array<{ text: string; done: boolean }>;
    reminder?: boolean;
    bookmarked?: boolean;
    ink?: string;
  };
  const paperDays = new Map<number, PaperDay>(Array.isArray(remembered.paperDays) ? remembered.paperDays : []);
  let paperDay = typeof remembered.paperDay === 'number' ? remembered.paperDay : 26;
  const paperInputs = () => [...root.querySelectorAll<HTMLInputElement>('.paper-page>.scene-checklist input')];
  const paperStatus = (message?: string) => {
    const output = root.querySelector('[data-paper-status]');
    if (output)
      output.textContent =
        message ??
        copy(
          `${paperInputs().filter((input) => input.checked).length} / ${paperInputs().length} complete`,
          `${paperInputs().filter((input) => input.checked).length} / ${paperInputs().length} 项已完成`,
        );
  };
  const appendTask = (text: string, checked = false) => {
    const list = root.querySelector('.paper-page>.scene-checklist,.dayboard-tasks .scene-checklist');
    if (!list) return;
    const label = document.createElement('label'),
      input = document.createElement('input'),
      span = document.createElement('span');
    input.type = 'checkbox';
    input.checked = checked;
    span.textContent = text;
    label.append(input, span);
    label.insertAdjacentHTML(
      'beforeend',
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>',
    );
    list.append(label);
    paperStatus();
  };
  const paintPaperHardware = () => {
    const reminder = root.dataset.paperReminder === 'true',
      bookmarked = root.dataset.paperBookmark === 'true',
      ink = root.dataset.paperInk ?? '#343a48';
    const toggle = root.querySelector('[data-paper-reminder]');
    toggle?.setAttribute('aria-pressed', String(reminder));
    const label = root.querySelector('[data-paper-reminder-label]');
    if (label) label.textContent = copy(reminder ? 'ON · 18:00' : 'OFF', reminder ? '18:00 提醒' : '关闭');
    const bookmark = root.querySelector('[data-paper-bookmark]');
    bookmark?.setAttribute('aria-pressed', String(bookmarked));
    const bookmarkLabel = bookmark?.querySelector('span');
    if (bookmarkLabel) bookmarkLabel.textContent = copy(bookmarked ? 'KEPT' : 'KEEP', bookmarked ? '已存' : '留存');
    root
      .querySelectorAll('[data-paper-ink]')
      .forEach((node) => node.setAttribute('aria-pressed', String(node.getAttribute('data-paper-ink') === ink)));
    root.querySelector<HTMLElement>('.paper-page')?.style.setProperty('--paper-ink', ink);
  };
  const loadPaperHardware = (data?: Partial<PaperDay>) => {
    root.dataset.paperReminder = String(data?.reminder ?? false);
    root.dataset.paperBookmark = String(data?.bookmarked ?? false);
    root.dataset.paperInk = data?.ink ?? '#343a48';
    paintPaperHardware();
  };
  const paperSaveDay = () => {
    paperDays.set(paperDay, {
      note: root.querySelector<HTMLTextAreaElement>('.paper-writing textarea')?.value ?? '',
      tasks: paperInputs().map((input) => ({
        text: input.closest('label')?.querySelector('span')?.textContent ?? '',
        done: input.checked,
      })),
      reminder: root.dataset.paperReminder === 'true',
      bookmarked: root.dataset.paperBookmark === 'true',
      ink: root.dataset.paperInk ?? '#343a48',
    });
  };
  const changePaperDate = (delta: number) => {
    paperSaveDay();
    paperDay += delta;
    const date = new Date(Date.UTC(2026, 9, paperDay)),
      data = paperDays.get(paperDay) ?? {
        note: '',
        tasks: [
          copy('Make something with your hands', '动手做一件小东西'),
          copy('Find a moment outside', '出门走走'),
          copy('Write a note to someone', '给某个人写一张便签'),
        ].map((text) => ({ text, done: false })),
      };
    const number = root.querySelector('.paper-margin>strong'),
      weekday = root.querySelector('.paper-margin>span'),
      month = root.querySelector('.paper-date');
    if (number) number.textContent = String(date.getUTCDate());
    const pageNumber = root.querySelector('.paper-page-number');
    if (pageNumber) pageNumber.textContent = `— ${String(date.getUTCDate()).padStart(3, '0')} —`;
    root.querySelector('.paper-save-stamp')?.classList.remove('is-stamped');
    if (weekday)
      weekday.textContent = date
        .toLocaleDateString(english ? 'en-US' : 'zh-CN', { weekday: 'long', timeZone: 'UTC' })
        .toUpperCase();
    if (month)
      month.textContent = date
        .toLocaleDateString(english ? 'en-US' : 'zh-CN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        .toUpperCase();
    const note = root.querySelector<HTMLTextAreaElement>('.paper-writing textarea');
    if (note) note.value = data.note;
    root.querySelector('.paper-page>.scene-checklist')?.replaceChildren();
    data.tasks.forEach((item) => appendTask(item.text, item.done));
    loadPaperHardware(data);
    paperStatus(
      copy(
        'Opened a different day. Notes and desk settings stay with their date.',
        '已切换日期，随记、任务与桌面设置按日期保留。',
      ),
    );
    const page = root.querySelector<HTMLElement>('.paper-page');
    if (page && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
      const animation = page.animate?.(
        [
          { opacity: 0.25, transform: `perspective(900px) rotateY(${delta > 0 ? -9 : 9}deg)` },
          { opacity: 1, transform: 'perspective(900px) rotateY(0deg)' },
        ],
        { duration: 340, easing: 'cubic-bezier(.22,.8,.2,1)' },
      );
      if (animation) {
        animations.add(animation);
        void animation.finished.then(
          () => animations.delete(animation),
          () => animations.delete(animation),
        );
      }
    }
  };
  if (root.dataset.style === 'skeuomorphism') {
    const dates = document.createElement('div');
    dates.className = 'paper-date-controls';
    dates.innerHTML = `${button(copy('Previous day', '前一天'), 'data-paper-date="-1" aria-label="' + copy('Previous day', '前一天') + '"', true)}${button(copy('Next day', '后一天'), 'data-paper-date="1" aria-label="' + copy('Next day', '后一天') + '"', true)}`;
    root.querySelector('.paper-margin')?.prepend(dates);
    const tools = document.createElement('div');
    tools.className = 'paper-action-tools';
    tools.innerHTML = `${button(copy('New task', '新任务'), 'data-paper-new-task')}${button(copy('Write a note', '写便签'), 'data-paper-note', true)}${button(copy('Completed', '完成夹'), 'data-paper-completed', true)}`;
    root.querySelector('.paper-page>h1')?.after(tools);
    const note = root.querySelector('.paper-writing');
    if (note) {
      const save = document.createElement('button');
      save.type = 'button';
      save.dataset.paperSave = 'true';
      save.className = 'paper-save-stamp';
      save.textContent = copy('Keep this note', '保存随记');
      note.after(save);
    }
    const ideas = root.querySelector('[data-sc-paper-ideas]');
    if (ideas) {
      const add = document.createElement('button');
      add.type = 'button';
      add.dataset.paperNewIdea = 'true';
      add.className = 'paper-idea-add';
      add.textContent = copy('Add an idea card', '新增灵感卡');
      ideas.append(add);
    }
    const status = document.createElement('p');
    status.dataset.paperStatus = 'true';
    status.className = 'paper-save-status';
    status.setAttribute('role', 'status');
    root.querySelector('.paper-page')?.append(status);
    loadPaperHardware(paperDays.get(paperDay));
    paperStatus();
  }
  if (root.dataset.style === 'soft') {
    const meter = document.createElement('div');
    meter.className = 'soft-session-meter';
    meter.innerHTML =
      '<output data-breath-clock>2:00</output><span>' +
      copy('4s in / 4s out', '吸气 4 秒 / 呼气 4 秒') +
      '</span><div><i data-breath-progress></i></div>';
    root.querySelector('.soft-breath-orb')?.append(meter);
    const label = root.querySelector('.soft-journal>label');
    if (label) {
      const actions = document.createElement('div');
      actions.className = 'journey-journal-actions';
      actions.innerHTML = `${button(copy('Keep this reflection', '保存心绪'), 'data-journey-save-reflection')}${button(copy('My reflections', '我的记录'), 'data-journey-reflections', true)}`;
      label.append(actions);
    }
  }
  if (root.dataset.style === 'claymorphism') {
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'sc-button sc-secondary';
    report.dataset.journeyGarden = 'true';
    report.textContent = copy('Garden record', '花园记录');
    root.querySelector('.clay-progress')?.after(report);
  }
  const reflections: Array<{ mood: string; text: string }> = Array.isArray(remembered.reflections)
    ? remembered.reflections
    : [];
  const completedLessons = new Set<number>(
    Array.isArray(remembered.completedLessons) ? remembered.completedLessons : [0, 1],
  );
  const updateLearningProgress = () => {
    const output = root.querySelector('.learning-progress>strong'),
      bar = root.querySelector<HTMLElement>('.learning-progress i');
    if (output) output.textContent = `${completedLessons.size} / 4`;
    if (bar) bar.style.width = `${(completedLessons.size / 4) * 100}%`;
  };
  if (root.dataset.style === 'colorful') updateLearningProgress();
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  if (root.dataset.style === 'business') {
    const view = root.querySelector<HTMLElement>('[data-sc-view][aria-pressed="true"]')?.dataset.scView ?? '0';
    root
      .querySelectorAll<HTMLElement>('.business-summary,.business-toolbar,.business-table,.business-bottom')
      .forEach((node) => {
        node.hidden = node.classList.contains('business-summary') ? view !== '0' : !['0', '1'].includes(view);
      });
    root.querySelectorAll<HTMLElement>('[data-sc-business-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.scBusinessPanel !== view;
    });
  }
  const click = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button,a') : null;
    if (!target || !root.contains(target)) return;
    if (root.dataset.style === 'skeuomorphism' && target.matches('.scene-header nav a')) {
      stop(event);
      while (stack.length) back();
      root.querySelectorAll('.scene-header nav a').forEach((link) => {
        if (link === target) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      root
        .querySelector<HTMLElement>(
          target.getAttribute('href') === '#scene-secondary' ? '[data-sc-view="1"]' : '[data-sc-view="0"]',
        )
        ?.click();
      return;
    }
    if (root.dataset.style === 'business' && target.matches('.scene-header nav a')) {
      stop(event);
      while (stack.length) back();
      root.querySelectorAll('.scene-header nav a').forEach((link) => {
        if (link === target) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      root
        .querySelector<HTMLElement>(
          target.getAttribute('href') === '#scene-secondary' ? '[data-sc-view="1"]' : '[data-sc-view="0"]',
        )
        ?.click();
      return;
    }
    if (target.hasAttribute('data-journey-business-view')) {
      stop(event);
      root.querySelector<HTMLElement>(`[data-sc-view="${target.dataset.journeyBusinessView}"]`)?.click();
      return;
    }
    if (target.hasAttribute('data-journey-ticket-choice')) {
      stop(event);
      ticketEvent = target.dataset.journeyTicketChoice!;
      const card = current()?.querySelector('.journey-ticket-choice');
      if (card)
        card.innerHTML = `<span>OFF / GRID — 2026</span><h2>${festival[Number(ticketEvent)]}</h2><p>${['24 OCT · 14:00 · STUDIO A', '25 OCT · 16:30 · STUDIO B', '26 OCT · 19:00 · MAIN STAGE'][Number(ticketEvent)]}</p>`;
      current()
        ?.querySelectorAll('[data-journey-ticket-choice]')
        .forEach((n) => n.setAttribute('aria-pressed', String(n === target)));
      return;
    }
    if (target.hasAttribute('data-journey-seats')) {
      stop(event);
      const form = target.closest('form'),
        input = form?.querySelector<HTMLInputElement>('[name="seats"]');
      if (input) input.value = target.dataset.journeySeats!;
      form
        ?.querySelectorAll('[data-journey-seats]')
        .forEach((n) => n.setAttribute('aria-pressed', String(n === target)));
      return;
    }
    if (target.hasAttribute('data-journey-back')) {
      stop(event);
      back();
      return;
    }
    if (stack.length && target.matches('.scene-brand,.scene-header nav a')) {
      while (stack.length) back();
    }
    if (target.hasAttribute('data-paper-reminder')) {
      stop(event);
      root.dataset.paperReminder = String(root.dataset.paperReminder !== 'true');
      paintPaperHardware();
      paperSaveDay();
      paperStatus(
        copy(
          root.dataset.paperReminder === 'true'
            ? 'Reminder set for 18:00 on this date.'
            : 'Reminder switched off for this date.',
          root.dataset.paperReminder === 'true' ? '已设为当天 18:00 提醒。' : '已关闭当天提醒。',
        ),
      );
      return;
    }
    if (target.hasAttribute('data-paper-bookmark')) {
      stop(event);
      root.dataset.paperBookmark = String(root.dataset.paperBookmark !== 'true');
      paintPaperHardware();
      paperSaveDay();
      paperStatus(
        copy(
          root.dataset.paperBookmark === 'true'
            ? 'This day is marked in your notebook.'
            : 'Bookmark removed from this day.',
          root.dataset.paperBookmark === 'true' ? '这一天已夹上书签。' : '已取下这一天的书签。',
        ),
      );
      return;
    }
    if (target.hasAttribute('data-paper-ink')) {
      stop(event);
      root.dataset.paperInk = target.dataset.paperInk;
      paintPaperHardware();
      paperSaveDay();
      paperStatus(copy('Writing colour changed for this date.', '已更换这一天的书写颜色。'));
      return;
    }
    if (target.hasAttribute('data-paper-date')) {
      stop(event);
      changePaperDate(Number(target.dataset.paperDate));
      return;
    }
    if (target.hasAttribute('data-paper-new-task')) {
      stop(event);
      open(
        copy('One thing to do', '认真做一件事'),
        `<form data-journey-form="paper-task"><div class="journey-note-paper">${field(copy('What would you like to do?', '今天想完成什么？'), 'title')}<p>${copy('A small, specific action is enough.', '一件具体的小事，就很好。')}</p></div>${button(copy('Add to this day', '放进今日任务'), 'type="submit"')}</form>`,
        'paper-editor',
      );
      return;
    }
    if (target.hasAttribute('data-paper-note')) {
      stop(event);
      open(
        copy('A note for this day', '写给今天的便签'),
        `<form data-journey-form="paper-note"><div class="journey-note-paper">${field(copy('Write with a little room to think', '留一点空间，写下想法'), 'note', root.querySelector<HTMLTextAreaElement>('.paper-writing textarea')?.value ?? '', true)}</div>${button(copy('Keep in the notebook', '收进手账'), 'type="submit"')}</form>`,
        'paper-editor',
      );
      return;
    }
    if (target.hasAttribute('data-paper-new-idea')) {
      stop(event);
      open(
        copy('An idea worth keeping', '给灵感一张纸'),
        `<form data-journey-form="paper-idea"><div class="journey-idea-paper">${field(copy('A short title', '灵感标题'), 'title')}${field(copy('What could it become?', '它可以变成什么？'), 'body', '', true)}</div>${button(copy('Pin to ideas', '贴进灵感页'), 'type="submit"')}</form>`,
        'paper-editor',
      );
      return;
    }
    if (target.hasAttribute('data-paper-save')) {
      stop(event);
      paperSaveDay();
      paperStatus(copy('Note kept for this date in the preview.', '随记已保留在本次预览的当前日期。'));
      target.classList.add('is-stamped');
      return;
    }
    if (target.hasAttribute('data-paper-completed')) {
      stop(event);
      const completed = paperInputs().flatMap((input, i) =>
        input.checked ? [{ title: input.closest('label')?.querySelector('span')?.textContent ?? '', id: i }] : [],
      );
      open(
        copy('The completed folder', '今日完成夹'),
        `<div class="journey-paper-archive">${completed.length ? completed.map((item) => `<article><span>${icon('check')}</span><h2>${escape(item.title)}</h2>${button(copy('Return to tasks', '恢复为待办'), `data-paper-restore="${item.id}"`, true)}</article>`).join('') : `<h2>${copy('Room for your first little win.', '完成第一件小事后，它会来到这里。')}</h2><p>${copy('Tick a task in your notebook to file it here.', '在手账中勾选完成的任务，就能收进完成夹。')}</p>`}</div>`,
        'paper-archive',
      );
      return;
    }
    if (target.hasAttribute('data-paper-restore')) {
      stop(event);
      const input = paperInputs()[Number(target.dataset.paperRestore)];
      if (input) input.checked = false;
      back();
      paperStatus();
      return;
    }
    if (target.hasAttribute('data-paper-convert')) {
      stop(event);
      const card = target.closest<HTMLElement>('.paper-idea-card');
      appendTask(card?.querySelector('h3')?.textContent ?? '');
      target.textContent = copy('Added to this day', '已放进今日任务');
      (target as HTMLButtonElement).disabled = true;
      root.querySelector<HTMLElement>('[data-sc-view="0"]')?.click();
      root.querySelector('.paper-page>.scene-checklist label:last-child')?.scrollIntoView({ block: 'nearest' });
      paperStatus(copy('Idea moved into the day’s task list.', '灵感已转入今天的任务清单。'));
      return;
    }
    if (root.dataset.style === 'luxury' && target.hasAttribute('data-sc-toggle')) {
      stop(event);
      const saved = target.getAttribute('aria-pressed') !== 'true';
      target.setAttribute('aria-pressed', String(saved));
      open(
        copy('Your saved collection', '收藏的器物系列'),
        saved
          ? `<div class="journey-saved-objects">${[...root.querySelectorAll('.luxury-collection-grid>article')].map((card) => `<article><div>${card.querySelector('.atelier-photo,svg')?.outerHTML ?? ''}</div><h3>${escape(card.querySelector('h3')?.textContent ?? '')}</h3>${button(copy('Explore this object', '了解这件器物'), 'data-sc-expand', true)}</article>`).join('')}</div>`
          : `<div class="journey-empty"><h2>${copy('Collection removed from saved.', '已取消收藏这一系列。')}</h2><p>${copy('You can keep it again from the collection header.', '喜欢时，可以从系列页头重新收藏。')}</p></div>`,
        'collection',
      );
      return;
    }
    if (target.dataset.atelierItem !== undefined) {
      if (root.dataset.sceneRoute) root.querySelector<HTMLElement>('.scene-brand')?.click();
      stop(event);
      root
        .querySelectorAll<HTMLElement>('[data-atelier-item]')
        .forEach((choice) => choice.setAttribute('aria-pressed', String(choice === target)));
      root
        .querySelectorAll<HTMLElement>('[data-atelier-plate]')
        .forEach((item) => (item.hidden = item.dataset.atelierPlate !== target.dataset.atelierItem));
      return;
    }
    if (target.hasAttribute('data-atelier-zoom')) {
      stop(event);
      target.setAttribute('aria-pressed', String(target.getAttribute('aria-pressed') !== 'true'));
      return;
    }
    if (target.hasAttribute('data-sc-bag')) {
      stop(event);
      open(copy('Your shopping bag', '购物袋'), cartPage(), 'cart');
      return;
    }
    if (target.hasAttribute('data-feature-pick')) {
      stop(event);
      if (root.dataset.sceneRoute) root.querySelector<HTMLElement>('.scene-brand')?.click();
      root
        .querySelectorAll<HTMLElement>('[data-feature-product]')
        .forEach((item) => (item.hidden = item.dataset.featureProduct !== target.dataset.featurePick));
      const message = root.querySelector('[data-feature-feedback]');
      if (message) message.textContent = '';
      if (scroller) scroller.scrollTop = 0;
      root
        .querySelector<HTMLElement>('[data-feature-product]:not([hidden]) [data-feature-buy]')
        ?.focus({ preventScroll: true });
      return;
    }
    if (target.hasAttribute('data-feature-buy')) {
      stop(event);
      const id = Number(target.dataset.featureBuy);
      addProduct(id);
      const message = root.querySelector<HTMLElement>('[data-feature-feedback]');
      if (message)
        message.textContent = copy(
          `${products[id]!.name} in bag · ${cart.get(id)}`,
          `${products[id]!.name} 已加入购物袋 · ${cart.get(id)}`,
        );
      return;
    }
    if (target.hasAttribute('data-sc-add')) {
      stop(event);
      const owner = target.closest('[data-sc-product]'),
        index = [...root.querySelectorAll('[data-sc-product]')].indexOf(owner!);
      addProduct(Math.max(0, index));
      return;
    }
    if (target.hasAttribute('data-journey-product')) {
      stop(event);
      const id = Number(target.dataset.journeyProduct),
        p = products[id]!;
      const art = root.querySelectorAll('.product-object')[id]?.querySelector('svg')?.outerHTML ?? '';
      open(
        p.name,
        `<div class="journey-product"><div class="journey-product-art tone-${id}">${art}</div><section><span class="scene-eyebrow">OBJECT / ${String(id + 1).padStart(3, '0')}</span><p class="journey-lead">${p.desc}</p><p>${p.spec}</p><strong class="journey-price">¥${p.price}</strong>${button(copy('Add to bag', '加入购物袋'), `data-journey-add-product="${id}"`)}${button(copy('View bag', '查看购物袋'), 'data-sc-bag', true)}<p role="status" data-product-status></p></section></div>`,
        'product',
      );
      return;
    }
    if (target.hasAttribute('data-journey-add-product')) {
      stop(event);
      addProduct(Number(target.dataset.journeyAddProduct));
      const status = current()?.querySelector('[data-product-status]');
      if (status)
        status.textContent = copy(
          'Added to your bag. Continue shopping or review your items.',
          '已加入购物袋，可以继续选购或查看物件清单。',
        );
      return;
    }
    if (target.hasAttribute('data-journey-cart') || target.hasAttribute('data-journey-remove')) {
      stop(event);
      const id = Number(target.dataset.journeyCart ?? target.dataset.journeyRemove),
        next = target.hasAttribute('data-journey-remove') ? 0 : (cart.get(id) ?? 0) + Number(target.dataset.delta);
      if (next > 0) cart.set(id, next);
      else cart.delete(id);
      refreshCart();
      const focus =
        current()?.querySelector<HTMLElement>(
          `[data-journey-cart="${id}"][data-delta="${target.dataset.delta ?? 1}"]`,
        ) ?? current()?.querySelector<HTMLElement>('[data-journey-back]');
      focus?.focus({ preventScroll: true });
      return;
    }
    if (target.hasAttribute('data-journey-checkout')) {
      stop(event);
      const total = [...cart].reduce((sum, [id, n]) => sum + products[id]!.price * n, 0);
      open(
        copy('Demo order ready', '演示订单已生成'),
        `<div class="journey-receipt"><span>OBJECT / CLUB</span><h2>${copy('A good choice, on paper.', '把喜欢的物件，留在清单里。')}</h2>${[...cart].map(([id, n]) => `<p><span>${products[id]!.name} × ${n}</span><strong>¥${products[id]!.price * n}</strong></p>`).join('')}<p><span>${copy('Total', '合计')}</span><strong>¥${total}</strong></p><small>${copy('DEMO-1026 · No charge. No real order.', 'DEMO-1026 · 未扣款，未生成真实订单。')}</small></div>`,
        'receipt',
      );
      return;
    }
    if (target.hasAttribute('data-journey-thread')) {
      stop(event);
      threadPage(Number(target.dataset.journeyThread));
      return;
    }
    if (target.hasAttribute('data-sc-compose')) {
      if (['material', 'business', 'bento'].includes(root.dataset.style ?? '')) {
        stop(event);
        const style = root.dataset.style!;
        open(
          style === 'material'
            ? copy('Start a conversation', '发起一段讨论')
            : style === 'business'
              ? copy('Create a project', '新建项目')
              : copy('A note for your day', '写一则日常笔记'),
          `<form data-journey-form="${style}">${field(copy('Title', '标题'), 'title')}${field(style === 'business' ? copy('Project brief', '项目目标') : copy('Your thoughts', '写下内容'), 'body', '', true)}${style === 'business' ? field(copy('Owner', '负责人'), 'owner', 'Jun') : ''}${button(style === 'material' ? copy('Publish in this preview', '发布到当前社区') : style === 'business' ? copy('Create local project', '创建演示项目') : copy('Keep this note', '保存笔记'), 'type="submit"')}</form>`,
          'compose',
        );
        return;
      }
    }
    if (target.hasAttribute('data-journey-project')) {
      stop(event);
      const row =
        target.closest<HTMLElement>('[data-sc-work-item]') ?? projects()[Number(target.dataset.journeyProject)];
      if (row) projectPage(row);
      return;
    }
    if (target.hasAttribute('data-journey-queue')) {
      stop(event);
      queuePage();
      return;
    }
    if (target.hasAttribute('data-journey-track')) {
      stop(event);
      setTrack(Number(target.dataset.journeyTrack));
      back();
      return;
    }
    if (
      root.dataset.style === 'neumorphism' &&
      (target.hasAttribute('data-sc-previous') || target.hasAttribute('data-sc-next'))
    ) {
      stop(event);
      setTrack(track + (target.hasAttribute('data-sc-next') ? 1 : -1));
      return;
    }
    if (target.hasAttribute('data-sc-track')) {
      const index = [...root.querySelectorAll('[data-sc-track]')].indexOf(target);
      if (index >= 0) setTrack(index);
    }
    if (target.hasAttribute('data-sc-expand')) {
      if (['minimalism', 'editorial'].includes(root.dataset.style ?? '')) {
        stop(event);
        readArticle(target);
        return;
      }
      if (root.dataset.style === 'colorful') {
        stop(event);
        lessonPage();
        return;
      }
      if (root.dataset.style === 'luxury') {
        stop(event);
        const card = target.closest('article')!,
          title = card.querySelector('h3')?.textContent ?? '',
          art = card.querySelector('.atelier-photo,svg')?.outerHTML ?? '',
          objectIndex = Number(card.dataset.atelierPlate);
        open(
          title,
          `<div class="journey-atelier"><div class="journey-atelier-art">${art}</div><section><span class="scene-eyebrow">ATELIER / SMALL EDITION</span><p class="journey-lead">${copy(['A wheel-thrown vessel with a narrow opening, made for a single branch or a quiet corner.', 'A folded aluminium task light, balanced for a desk and finished with a warm, dimmable glow.', 'A shallow stoneware bowl with a volcanic glaze and a broad, steady base.'][objectIndex]!, ['手工拉坯、窄口收束，为一枝花或一个安静角落而制作。', '折弯铝材构成平衡的桌面灯具，暖光可调，陪伴夜间阅读。', '火山釉保留了细小的气孔，宽而浅的钵身适合盛几枚时令果子。'][objectIndex]!)}</p><dl><dt>${copy('Material', '材质')}</dt><dd>${copy(['Glazed stoneware', 'Brushed aluminium', 'Textured stoneware'][objectIndex]!, ['釉面炻器', '拉丝铝材', '肌理炻器'][objectIndex]!)}</dd><dt>${copy('Edition', '版本')}</dt><dd>${['07 / 40', '02 / 60', '08 / 25'][objectIndex]}</dd><dt>${copy('Dimensions', '规格')}</dt><dd>${copy(['24 cm / narrow mouth', '42 cm / 2700 K', '32 cm / wide mouth'][objectIndex]!, ['24 cm / 窄口', '42 cm / 2700 K', '32 cm / 宽口'][objectIndex]!)}</dd><dt>${copy('Availability', '制作周期')}</dt><dd>${copy(['Made to order · 4 weeks', 'Ready in 2 weeks', 'Made to order · 6 weeks'][objectIndex]!, ['接单制作 · 4 周', '2 周内完成', '接单制作 · 6 周'][objectIndex]!)}</dd></dl><form data-journey-form="enquiry">${field(copy('What would you like to know?', '想了解这件器物的哪些细节？'), 'body', enquiries.get(title) ?? '', true)}${button(copy('Keep enquiry draft', '保存咨询草稿'), 'type="submit"')}<p class="journey-caption">${copy('Saved locally in this preview; nothing is sent.', '仅在本次预览保留，不发送真实咨询。')}</p></form></section></div>`,
          'atelier',
        );
        return;
      }
    }
    if (target.hasAttribute('data-journey-viewpoint')) {
      stop(event);
      const index = Number(target.dataset.journeyViewpoint);
      lessonVisits.add(index);
      current()
        ?.querySelector('[data-observation-view]')
        ?.setAttribute('data-observation-view', ['front', 'top', 'side'][index]!);
      const caption = current()?.querySelector('[data-observation-caption]');
      if (caption)
        caption.textContent = (english ? ['FRONT VIEW', 'TOP VIEW', 'SIDE VIEW'] : ['正视图', '俯视图', '侧视图'])[
          index
        ]!;
      current()
        ?.querySelectorAll('[data-journey-viewpoint]')
        .forEach((n) => n.setAttribute('aria-pressed', String(n === target)));
      return;
    }
    if (target.hasAttribute('data-journey-layout')) {
      stop(event);
      const index = Number(target.dataset.journeyLayout);
      current()
        ?.querySelectorAll<HTMLElement>('.journey-shape')
        .forEach((shape, i) => {
          const board = shape.parentElement!;
          const count = board.querySelectorAll('.journey-shape').length;
          const t = count === 1 ? 0.5 : i / (count - 1);
          moveShape(
            shape,
            (board.clientWidth - shape.offsetWidth) * (index === 0 ? 0.1 + t * 0.8 : index === 1 ? 0.5 : 0.3 + t * 0.4),
            (board.clientHeight - shape.offsetHeight) *
              (index === 0 ? 0.1 + t * 0.8 : index === 1 ? t : 0.36 + t * 0.28),
          );
        });
      current()
        ?.querySelectorAll('[data-journey-layout]')
        .forEach((n) => n.setAttribute('aria-pressed', String(n === target)));
      return;
    }
    if (target.hasAttribute('data-journey-shape')) {
      stop(event);
      addShape(target);
      return;
    }
    if (target.hasAttribute('data-journey-paint')) {
      stop(event);
      paint = target.dataset.journeyPaint!;
      if (activeLesson === 1) {
        if (paletteColors.size === 3 && !paletteColors.has(paint))
          paletteColors.delete(paletteColors.values().next().value!);
        paletteColors.add(paint);
        [...paletteColors].forEach((color, i) => {
          const slot = current()?.querySelector<HTMLElement>(`[data-palette-slot="${i}"]`);
          if (slot) slot.style.background = color;
        });
        const status = current()?.querySelector('[data-palette-status]');
        if (status)
          status.textContent = copy(
            `${paletteColors.size} / 3 colours chosen`,
            `${paletteColors.size} / 3 种颜色已选择`,
          );
      }
      current()
        ?.querySelectorAll('[data-journey-paint]')
        .forEach((n) =>
          n.setAttribute(
            'aria-pressed',
            String(activeLesson === 1 ? paletteColors.has(n.getAttribute('data-journey-paint')!) : n === target),
          ),
        );
      return;
    }
    if (target.hasAttribute('data-journey-clear')) {
      stop(event);
      current()
        ?.querySelectorAll('.journey-shape')
        .forEach((n) => n.remove());
      shapeCount = 0;
      return;
    }
    if (target.hasAttribute('data-journey-complete-lesson')) {
      stop(event);
      const status = current()?.querySelector('[data-journey-lesson-status]');
      if (
        (activeLesson === 0 && lessonVisits.size < 3) ||
        (activeLesson === 1 && paletteColors.size < 3) ||
        (activeLesson === 2 && (current()?.querySelectorAll('.journey-shape').length ?? 0) < 3) ||
        (activeLesson === 3 && !current()?.querySelector('.journey-shape'))
      ) {
        if (status)
          status.textContent =
            activeLesson === 0
              ? copy('Visit all three viewpoints first.', '先观察三个不同视角。')
              : activeLesson === 1
                ? copy('Choose three colours first.', '先选择三种颜色。')
                : activeLesson === 2
                  ? copy('Use at least three shapes.', '试试用三块图形拼出一个物件。')
                  : copy('Add at least one shape before completing the exercise.', '先添加一个形状，再完成练习。');
        return;
      }
      completedLessons.add(activeLesson);
      updateLearningProgress();
      if (status)
        status.textContent = copy(
          'Exercise complete. Your composition stays here until you return.',
          '练习已完成，作品会保留在当前练习中。',
        );
      const lesson = root.querySelector<HTMLElement>(
        `[data-sc-lesson="${target.dataset.journeyCompleteLesson}"] small`,
      );
      if (lesson) lesson.textContent = copy('Completed', '已完成');
      target.textContent = copy('Completed', '已完成');
      return;
    }
    if (target.hasAttribute('data-journey-programme')) {
      stop(event);
      const id = target.dataset.journeyProgramme!;
      open(
        festival[Number(id)]!,
        `<div class="journey-festival"><span>OFF / GRID — DAY 0${Number(id) + 1}</span><h2>${copy(['A conversation about shapes, meaning and useful design.', 'A studio visit beyond the ordinary working day.', 'An evening of sound, light and independent music.'][Number(id)]!, ['聊聊形状、意义，以及好用的设计。', '走出日常，拜访一个认真创作的工作室。', '属于声音、光线和独立音乐的夜晚。'][Number(id)]!)}</h2><dl><dt>${copy('Time', '时间')}</dt><dd>${['14:00 — 15:30', '16:30 — 18:00', '19:00 — 22:00'][Number(id)]}</dd><dt>${copy('Location', '地点')}</dt><dd>${['STUDIO A', 'STUDIO B', 'MAIN STAGE'][Number(id)]}</dd></dl>${button(copy('Reserve this event', '预留本场席位'), `data-journey-ticket="${id}"`)}</div>`,
        'festival',
      );
      return;
    }
    if (target.hasAttribute('data-sc-ticket') || target.hasAttribute('data-journey-ticket')) {
      stop(event);
      ticketForm(
        target.dataset.journeyTicket ??
          root.querySelector<HTMLElement>('[data-sc-programme-item]:not([hidden]) [data-journey-programme]')?.dataset
            .journeyProgramme ??
          '0',
      );
      return;
    }
    if (target.hasAttribute('data-gx-file')) {
      stop(event);
      const name = target.querySelector('strong')?.textContent ?? 'Notes.md';
      open(
        name,
        `<div class="journey-file-view"><span class="scene-eyebrow">AURA / ${copy('FILE PREVIEW', '文件预览')}</span>${name.endsWith('.md') ? `<article class="journey-reader"><h2>${copy('Notes for a quieter workspace', '一个安静工作空间的笔记')}</h2><ul><li>${copy('Keep one clear task in focus.', '把一件重要的事放在眼前。')}</li><li>${copy('Collect references before choosing a direction.', '先收集参考，再选择方向。')}</li><li>${copy('Share a finished thought with the team.', '把整理好的想法分享给团队。')}</li></ul></article>` : name.endsWith('.pdf') ? `<article class="journey-brand-document"><span>AURA / BRAND EXPLORATION</span><h2>${copy('A calmer place to create.', '更从容的创造空间。')}</h2><div class="journey-brand-palette"><i></i><b></b><em></em></div><h3>Aa / ${copy('Room for ideas', '给想法留点空间')}</h3><p>${copy('A quiet identity built from clear space, a soft light palette and simple typography.', '清晰留白、柔和浅色与简单排版，构成一套安静的视觉识别。')}</p><footer>01 / ${copy('IDENTITY DIRECTION', '视觉识别方向')}</footer></article>` : `<div class="journey-moodboard"><i></i><b></b><em></em><span>${copy('Shape / Light / Material', '形状 / 光线 / 材质')}</span></div><h2>${name === 'Moodboard.fig' ? copy('Visual direction board', '视觉方向板') : copy('Brand exploration', '品牌探索')}</h2><p>${copy('A curated preview of the material, colour and composition studies in this workspace.', '当前工作空间的材质、色彩与构图探索预览。')}</p>`}<p class="journey-caption">${copy('Demonstration document; no local file is opened.', '演示文档，不读取真实本地文件。')}</p></div>`,
        'file',
      );
      return;
    }
    if (target.hasAttribute('data-journey-save-reflection')) {
      stop(event);
      const note = root.querySelector<HTMLTextAreaElement>('.soft-journal textarea'),
        mood = root.querySelector('[data-sc-topic][aria-pressed="true"]')?.textContent ?? '';
      if (!note?.value.trim()) {
        note?.focus();
        if (!root.querySelector('.journey-reflection-error')) {
          const error = document.createElement('p');
          error.className = 'journey-reflection-error';
          error.setAttribute('role', 'alert');
          error.textContent = copy(
            'Write a word or a sentence before saving.',
            '先写下一个词或一句话，再保存这份心绪。',
          );
          note?.after(error);
        }
        note?.setAttribute('aria-invalid', 'true');
        return;
      }
      reflections.push({ mood, text: note.value });
      note.value = '';
      open(
        copy('A moment, kept.', '这一刻，已经留下。'),
        `<div class="journey-reflection"><span>${escape(mood)}</span><blockquote>${escape(reflections.at(-1)!.text)}</blockquote><p>${copy('Your reflection is kept in this preview session.', '这份记录会在本次预览中保留。')}</p>${button(copy('See my reflections', '查看我的记录'), 'data-journey-reflections', true)}</div>`,
        'reflection',
      );
      return;
    }
    if (target.hasAttribute('data-journey-reflections')) {
      stop(event);
      open(
        copy('My reflections', '我的心绪记录'),
        `<div class="journey-reflections">${reflections.length ? reflections.map((item, i) => `<article><span>0${i + 1} / ${escape(item.mood)}</span><p>${escape(item.text)}</p></article>`).join('') : `<div class="journey-empty"><h2>${copy('A page waiting for you.', '这里，等着你的第一条记录。')}</h2><p>${copy('Write a reflection and keep it to see it here.', '在心绪页写下一点想法并保存，就能在这里回看。')}</p></div>`}</div>`,
        'reflections',
      );
      return;
    }
    if (target.hasAttribute('data-journey-garden')) {
      stop(event);
      const checks = [...root.querySelectorAll<HTMLInputElement>('[data-sc-habit]')],
        done = checks.filter((n) => n.checked).length;
      open(
        copy('Your growing garden', '正在生长的花园'),
        `<div class="journey-garden"><div class="journey-garden-flower">${root.querySelector('.clay-flower')?.outerHTML ?? ''}</div><section><span class="scene-eyebrow">TODAY / ${copy('YOUR CARE COUNTS', '每一份照顾，都算数')}</span><h2>${done} / ${checks.length}</h2><p>${copy('Habits completed for the selected day.', '当前所选日期已完成的习惯。')}</p>${checks.map((check) => `<p class="journey-habit-line"><span role="img" aria-label="${check.checked ? copy('Completed', '已完成') : copy('Open', '未完成')}">${icon(check.checked ? 'checkCircle' : 'circle')}</span>${escape(check.closest('label')?.querySelector('strong')?.textContent ?? '')}</p>`).join('')}</section></div>`,
        'garden',
      );
      return;
    }
  };
  const notes = new Map<string, { title: string; body: string }>(
    Array.isArray(remembered.notes) ? remembered.notes : [],
  );
  let noteSerial = Number(remembered.noteSerial) || 0;
  const starterNote = notes.get('starter');
  if (starterNote) {
    const title = root.querySelector('.dayboard-note .scene-eyebrow');
    if (title) title.textContent = starterNote.title;
    const body = root.querySelector<HTMLTextAreaElement>('.dayboard-note textarea');
    if (body) body.value = starterNote.body;
  }
  const onSubmit = (event: Event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !root.contains(form)) return;
    const kind = form.dataset.journeyForm;
    if (!kind && !form.matches('.scene-letter')) return;
    stop(event);
    if (!form.reportValidity()) return;
    for (const input of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[required],textarea[required]',
    )) {
      if (!input.value.trim()) {
        input.setCustomValidity(copy('Please enter some content.', '请填写有效内容。'));
        input.setAttribute('aria-invalid', 'true');
        input.reportValidity();
        return;
      }
    }
    const values = new FormData(form),
      value = (name: string) => String(values.get(name) ?? '').trim();
    if (form.matches('.scene-letter')) {
      const email = form.querySelector<HTMLInputElement>('input')?.value ?? '';
      const recommendations =
        root.dataset.style === 'editorial'
          ? [...root.querySelectorAll('.scene-story')].map((story, index) => ({
              title: escape(story.querySelector('h3')?.textContent ?? ''),
              index,
            }))
          : articleBodies.map((story, index) => ({ title: story[0], index }));
      open(
        copy('A letter, when it matters.', '下次来信，留给重要的事。'),
        `<div class="journey-subscription"><span>FIELDNOTES / LETTER</span><h2>${copy('Your reading list is ready.', '你的阅读清单已准备好。')}</h2><p>${copy('This preview has kept the address below locally. It has not subscribed or sent an email.', '当前预览已保留下面的地址，没有真实订阅或发送邮件。')}</p><strong>${escape(email)}</strong><h3>${copy('Start with these stories', '可以从这些文章开始')}</h3>${recommendations.map((item) => `<button type="button" class="scene-title-link" data-journey-read-index="${item.index}">${item.title}</button>`).join('')}</div>`,
        'subscription',
      );
      return;
    }
    if (kind === 'reply') {
      const reply = { name: copy('You', '你'), text: value('reply') };
      threads.get(activeThread)?.push(reply);
      const replyLink = root
        .querySelectorAll('.material-post')
        [activeThread]?.querySelector('footer [data-journey-thread]');
      if (replyLink) {
        const count = Number.parseInt(replyLink.textContent ?? '0', 10) || 0;
        replyLink.textContent = copy(`${count + 1} replies`, `${count + 1} 条回复`);
      }
      const article = document.createElement('article');
      article.className = 'journey-reply';
      article.innerHTML = `<strong>${reply.name}</strong><p>${escape(reply.text)}</p>`;
      current()?.querySelector('[data-journey-replies]')?.append(article);
      (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
      article.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (kind === 'material') {
      const id = root.querySelectorAll('.material-post').length;
      threads.set(id, []);
      const post = root.querySelector('.material-post')!.cloneNode(true) as HTMLElement;
      post.querySelector('h2')!.innerHTML =
        `<button type="button" class="scene-title-link" data-journey-thread="${id}">${escape(value('title'))}</button>`;
      post.querySelector(':scope>p')!.textContent = value('body');
      post.querySelector('header strong')!.textContent = copy('You', '你');
      post.querySelector('.scene-avatar')!.textContent = 'J';
      post.dataset.scTopicItem = '2';
      post.querySelector('.scene-pill')!.textContent = copy('Making', '创作');
      post.querySelectorAll('[aria-pressed]').forEach((n) => n.setAttribute('aria-pressed', 'false'));
      post.querySelector('[data-sc-like] span')!.textContent = '0';
      post.querySelector('[data-journey-thread]')?.setAttribute('data-journey-thread', String(id));
      post.querySelector('footer [data-journey-thread]')?.setAttribute('data-journey-thread', String(id));
      post.querySelector('footer [data-journey-thread]')!.textContent = copy('0 replies', '0 条回复');
      while (stack.length) back();
      root.querySelector('.material-discussions')!.append(post);
      root.querySelector<HTMLElement>('[data-sc-view="0"]')?.click();
      root.querySelector<HTMLElement>('[data-sc-topic="0"]')?.click();
      post.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (kind === 'business') {
      const row = projects()[0]!.cloneNode(true) as HTMLElement;
      row.querySelector('strong')!.innerHTML =
        `<button type="button" class="scene-title-link" data-journey-project="${projects().length}">${escape(value('title'))}</button>`;
      row.querySelector<HTMLInputElement>('input')!.checked = false;
      row.querySelector('input')!.setAttribute('aria-label', copy('Select ', '选择 ') + value('title'));
      row.dataset.status = '1';
      row.querySelector('.business-owner')!.textContent = value('owner');
      row.querySelector('.business-status')!.textContent = copy('In progress', '进行中');
      row.querySelector('[data-due]')!.textContent = copy('UNSCHEDULED', '待排期');
      row.dataset.projectBrief = value('body');
      while (stack.length) back();
      root.querySelector('.business-table')!.append(row);
      root.querySelector<HTMLElement>('[data-sc-view="1"]')?.click();
      root.querySelector<HTMLElement>('[data-sc-status="0"]')?.click();
      const search = root.querySelector<HTMLInputElement>('[data-sc-search]');
      if (search) {
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
      }
      row.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (kind === 'bento') {
      const title = value('title'),
        body = value('body'),
        id = value('id') || String(++noteSerial);
      notes.set(id, { title, body });
      back();
      if (id === 'starter') {
        const heading = root.querySelector('.dayboard-note .scene-eyebrow');
        if (heading) heading.textContent = title;
        const input = root.querySelector<HTMLTextAreaElement>('.dayboard-note textarea');
        if (input) input.value = body;
        return;
      }
      let card = root.querySelector<HTMLElement>(`[data-note-id="${id}"]`);
      if (!card) {
        card = document.createElement('article');
        card.className = 'dayboard-note journey-note-card';
        card.dataset.noteId = id;
        root.querySelector('.dayboard-grid')?.append(card);
      }
      card.innerHTML = `<span class="scene-eyebrow">NOTE / ${id.padStart(2, '0')}</span><h3>${escape(title)}</h3><p>${escape(body)}</p>${button(copy('Edit note', '编辑笔记'), `data-journey-edit-note="${id}"`, true)}`;
      card.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (kind === 'paper-task') {
      const text = value('title');
      back();
      appendTask(text);
      root.querySelector<HTMLElement>('[data-sc-view="0"]')?.click();
      paperSaveDay();
      paperStatus(copy('A new task is on your page.', '新任务已放进今天的手账。'));
      return;
    }
    if (kind === 'paper-note') {
      const note = value('note');
      back();
      const input = root.querySelector<HTMLTextAreaElement>('.paper-writing textarea');
      if (input) input.value = note;
      paperSaveDay();
      root.querySelector<HTMLElement>('[data-sc-view="1"]')?.click();
      paperStatus(copy('Your note is kept with this date.', '便签已收进当前日期的随记。'));
      return;
    }
    if (kind === 'paper-idea') {
      const title = value('title'),
        body = value('body');
      back();
      const card = document.createElement('article');
      card.className = 'paper-idea-card';
      card.innerHTML = `<span>IDEA / ${String(root.querySelectorAll('.paper-idea-card').length + 1).padStart(2, '0')}</span><h3>${escape(title)}</h3><p>${escape(body)}</p>${button(copy('Make it a task', '放进今日任务'), 'data-paper-convert', true)}`;
      root.querySelector('[data-sc-paper-ideas]')?.append(card);
      root.querySelector<HTMLElement>('[data-sc-view="2"]')?.click();
      card.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (kind === 'ticket') {
      const name = value('name'),
        seats = value('seats');
      open(
        copy('Your demo ticket', '你的演示票券'),
        `<article class="journey-ticket-stub"><div><span>OFF / GRID — 2026</span><h2>${festival[Number(ticketEvent)]}</h2><p>${['24 OCT / 14:00', '25 OCT / 16:30', '26 OCT / 19:00'][Number(ticketEvent)]}</p></div><dl><dt>${copy('Guest', '来宾')}</dt><dd>${escape(name)}</dd><dt>${copy('Seats', '席位')}</dt><dd>${seats}</dd><dt>${copy('Reference', '编号')}</dt><dd>DEMO / 1026—0${Number(ticketEvent) + 1}</dd></dl><div class="journey-ticket-code" aria-hidden="true"></div><small>${copy('Demonstration only · not an admission ticket', '仅供演示 · 不能用于真实入场')}</small></article>`,
        'ticket-stub',
      );
      return;
    }
    if (kind === 'enquiry') {
      const body = value('body');
      enquiries.set(current()?.querySelector('h1')?.textContent ?? '', body);
      form.innerHTML = `<div class="journey-enquiry-kept" role="status"><span>ATELIER / NOTE KEPT</span><h2>${copy('An enquiry, ready when you are.', '想了解的，已整理成草稿。')}</h2><blockquote>${escape(body)}</blockquote><p>${copy('This draft remains in the preview. No request has been sent.', '草稿保留在当前预览，没有发送咨询。')}</p></div>`;
      return;
    }
  };
  const extraClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
    if (!target || !root.contains(target)) return;
    if (target.hasAttribute('data-journey-edit-note')) {
      stop(event);
      const id = target.dataset.journeyEditNote!,
        note = notes.get(id);
      if (!note) return;
      open(
        copy('Edit your note', '编辑这则笔记'),
        `<form data-journey-form="bento"><input type="hidden" name="id" value="${id}">${field(copy('Title', '标题'), 'title', note.title)}${field(copy('Your thoughts', '写下内容'), 'body', note.body, true)}${button(copy('Save changes', '保存修改'), 'type="submit"')}</form>`,
        'compose',
      );
    }
    if (target.hasAttribute('data-journey-read-index')) {
      stop(event);
      const index = Number(target.dataset.journeyReadIndex),
        trigger = root.querySelectorAll<HTMLElement>('.scene-story [data-sc-expand]')[index];
      if (trigger) readArticle(trigger);
    }
  };
  const noteEditor = root.querySelector('.dayboard-note');
  if (noteEditor && !noteEditor.querySelector('[data-journey-edit-starter]')) {
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'scene-title-link';
    expand.dataset.journeyEditStarter = 'true';
    expand.textContent = copy('Open note editor', '展开笔记');
    noteEditor.append(expand);
  }
  const onStarter = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-journey-edit-starter]') : null;
    if (!target) return;
    stop(event);
    const note = notes.get('starter');
    open(
      copy('A thought to keep', '值得记住的想法'),
      `<form data-journey-form="bento"><input type="hidden" name="id" value="starter">${field(copy('Title', '标题'), 'title', note?.title ?? copy('A thought to keep', '值得记住的想法'))}${field(copy('Your thoughts', '写下内容'), 'body', root.querySelector<HTMLTextAreaElement>('.dayboard-note textarea')?.value ?? note?.body ?? '', true)}${button(copy('Keep this note', '保存笔记'), 'type="submit"')}</form>`,
      'compose',
    );
  };
  const input = (event: Event) => {
    const node = event.target;
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return;
    if (node.matches('.dayboard-note textarea'))
      notes.set('starter', {
        title:
          root.querySelector('.dayboard-note .scene-eyebrow')?.textContent ??
          copy('A thought to keep', '值得记住的想法'),
        body: node.value,
      });
    if (node.matches('[data-journey-project-note],[data-journey-project-check]')) {
      const page = node.closest<HTMLElement>('.scene-view-project'),
        index = Number(page?.dataset.projectIndex);
      if (page && Number.isInteger(index))
        projectDrafts.set(index, {
          checks: [...page.querySelectorAll<HTMLInputElement>('[data-journey-project-check]')].map(
            (input) => input.checked,
          ),
          note: page.querySelector<HTMLTextAreaElement>('[data-journey-project-note]')?.value ?? '',
        });
    }
    if (node.hasAttribute('data-journey-poster-title')) {
      const wordmark = current()?.querySelector('[data-poster-wordmark]');
      if (wordmark) wordmark.textContent = node.value;
    }
    node.setCustomValidity('');
    node.removeAttribute('aria-invalid');
    if (node.matches('.soft-journal textarea')) root.querySelector('.journey-reflection-error')?.remove();
    if (node.matches('.paper-writing textarea')) {
      root.querySelector('.paper-save-stamp')?.classList.remove('is-stamped');
      paperStatus(copy('Unsaved note · keep it when ready.', '随记有修改，写好后可以保存。'));
    }
    if (node.matches('.paper-page>.scene-checklist input,.paper-page .scene-checklist input')) paperStatus();
    if (node.hasAttribute('data-journey-audio-progress')) {
      elapsed = Number(node.value);
      root.dataset.audioElapsed = String(elapsed);
      updateHead();
      const output = root.querySelector('[data-journey-audio-time]');
      if (output) output.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
      const studio = root.querySelector('.studio-time');
      if (studio) studio.textContent = `${time(elapsed)} / ${tracks[track]![2]}`;
    }
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && stack.length) {
      stop(event);
      back();
    }
  };
  root.addEventListener('click', click, true);
  root.addEventListener('click', extraClick, true);
  root.addEventListener('click', onStarter, true);
  root.addEventListener('submit', onSubmit, true);
  root.addEventListener('input', input);
  root.addEventListener('keydown', key);
  return () => {
    if (root.dataset.style === 'skeuomorphism') paperSaveDay();
    root.dataset.journeyState = JSON.stringify({
      cart: [...cart],
      enquiries: [...enquiries],
      threads: [...threads],
      notes: [...notes],
      noteSerial,
      projectDrafts: [...projectDrafts],
      paperDays: [...paperDays],
      paperDay,
      reflections,
      completedLessons: [...completedLessons],
    });
    root.removeEventListener('click', click, true);
    root.removeEventListener('click', extraClick, true);
    root.removeEventListener('click', onStarter, true);
    root.removeEventListener('submit', onSubmit, true);
    root.removeEventListener('input', input);
    root.removeEventListener('keydown', key);
    clearInterval(transportTimer);
    animations.forEach((animation) => animation.cancel());
    while (stack.length) back();
    root
      .querySelectorAll(
        '.paper-action-tools,.paper-date-controls,.paper-save-stamp,.paper-idea-add,.paper-save-status,.journey-audio-status,.journey-journal-actions,.soft-session-meter,[data-journey-garden],[data-journey-edit-starter]',
      )
      .forEach((node) => node.remove());
  };
}
