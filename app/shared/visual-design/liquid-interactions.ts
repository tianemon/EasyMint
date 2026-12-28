import type { renderLiquidIcon } from './liquid-icons';

/** Self-contained scene interaction; the optical renderer is supplied explicitly. */
export function mountLiquidShowcase(
  root: HTMLElement,
  english: boolean,
  makeIcon: typeof renderLiquidIcon,
  mountGlass?: (
    root: HTMLElement,
    options: { onBackdrop: (target: HTMLElement, image: HTMLCanvasElement) => void },
  ) => () => void,
): () => void {
  const scroll = root.querySelector<HTMLElement>('[data-ios-scroll]')!;
  const controls = root.querySelector<HTMLElement>('[data-ios-controls]')!;
  const overlay = root.querySelector<HTMLElement>('[data-ios-player-overlay]')!;
  const tabs = root.querySelector<HTMLElement>('[data-ios-tabs]')!;
  const optics = [...root.querySelectorAll<HTMLElement>('[data-ios-optic]')];
  let disposed = false,
    frame = 0,
    pointerFrame = 0,
    noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let previousScroll = 0,
    activeTab = root.querySelector<HTMLElement>('[data-ios-tab][aria-pressed="true"]')?.dataset.iosTab ?? 'home',
    searching = root.dataset.iosSearching === 'true',
    playing = root.dataset.iosPlaying === 'true',
    currentTrack = Number(root.dataset.iosIndex) || 0;
  let focusOrigin: HTMLElement | null = null;
  let tabDrag: { pointerId: number; x: number } | null = null;
  const originals = [...root.querySelectorAll<HTMLElement>('.ios-home-pane .ios-album')];
  const playSvg = makeIcon('play');
  const pauseSvg = makeIcon('pause');
  const say = (a: string, b: string) => {
    const notice = root.querySelector<HTMLElement>('.ios-notice');
    if (!notice) return;
    clearTimeout(noticeTimer);
    notice.textContent = english ? a : b;
    notice.hidden = false;
    noticeTimer = setTimeout(() => {
      notice.hidden = true;
    }, 2300);
  };
  const liked = new Set<number>((root.dataset.iosLiked ?? '').split(',').filter(Boolean).map(Number));
  let likedOnly = root.dataset.iosLibraryFilter === 'liked';
  const queue = document.createElement('section');
  queue.className = 'ios-queue-view';
  queue.hidden = true;
  queue.dataset.overlayEscape = 'true';
  root.querySelector('.ios-player-sheet')?.append(queue);
  const filterLibrary = () => {
    root.querySelectorAll<HTMLElement>('.ios-library-list>[data-ios-album]').forEach((row) => {
      row.hidden = likedOnly && !liked.has(Number(row.dataset.iosAlbum));
    });
    let empty = root.querySelector<HTMLElement>('.ios-liked-empty');
    if (!empty) {
      empty = document.createElement('p');
      empty.className = 'ios-liked-empty';
      empty.textContent = english
        ? 'Like a track in the player to keep it here.'
        : '在播放器里喜欢一首歌，它就会来到这里。';
      root.querySelector('[data-ios-pane="library"]')?.append(empty);
    }
    empty.hidden = !likedOnly || liked.size > 0;
  };
  const libraryFilters = document.createElement('div');
  libraryFilters.className = 'ios-library-filters';
  libraryFilters.innerHTML = `<button type="button" data-ios-library-filter="all" aria-pressed="true">${english ? 'All music' : '全部音乐'}</button><button type="button" data-ios-library-filter="liked" aria-pressed="false">${english ? 'Favourites' : '喜欢的音乐'}</button>`;
  root.querySelector('[data-ios-pane="library"]>.ios-section-title')?.after(libraryFilters);
  const showQueue = (shown: boolean) => {
    const sheet = queue.parentElement;
    if (!sheet) return;
    for (const node of sheet.children)
      if (node instanceof HTMLElement && !node.matches('.ios-player-top,.ios-queue-view')) node.hidden = shown;
    queue.hidden = !shown;
    if (shown) {
      const rows = root.querySelectorAll<HTMLElement>('.ios-library-list>[data-ios-album]');
      queue.innerHTML = `<header><h2>${english ? 'Up next' : '接下来播放'}</h2><button type="button" data-ios-queue-close>${english ? 'Back to player' : '返回播放器'}</button></header><div class="ios-library-list">${[...rows].map((row, i) => `<button type="button" data-ios-queue-track="${i}" aria-pressed="${i === currentTrack}">${row.innerHTML}</button>`).join('')}</div>`;
    }
    const info = overlay.querySelector<HTMLElement>('[data-ios-info]');
    info?.setAttribute('aria-expanded', String(shown));
    if (!disposed) {
      sheet.scrollTop = 0;
      const destination = shown ? queue.querySelector<HTMLElement>('[data-ios-queue-close]') : info;
      destination?.focus({ preventScroll: true });
      schedule();
    }
  };
  const setPlaying = (next: boolean) => {
    playing = next;
    root.dataset.iosPlaying = String(next);
    root.querySelectorAll<HTMLElement>('[data-ios-play]').forEach((button) => {
      button.setAttribute('aria-pressed', String(next));
      const svg = button.querySelector('svg');
      if (svg) svg.outerHTML = next ? pauseSvg : playSvg;
    });
  };
  const setTrack = (source: HTMLElement) => {
    const title = source.dataset.iosTitle ?? '',
      artist = source.dataset.iosArtist ?? '',
      kind = source.dataset.iosArt ?? 'blue';
    currentTrack = Math.max(0, Number(source.dataset.iosAlbum) || 0);
    root.dataset.iosIndex = String(currentTrack);
    root.querySelectorAll('[data-ios-now-title]').forEach((node) => {
      node.textContent = title;
    });
    root.querySelectorAll('[data-ios-now-artist]').forEach((node) => {
      node.textContent = artist;
    });
    const cover = originals[currentTrack]?.querySelector('.ios-cover') ?? source.querySelector('.ios-cover');
    for (const target of root.querySelectorAll('.ios-mini-open>.ios-cover,.ios-player-art>.ios-cover'))
      if (cover) target.outerHTML = cover.outerHTML;
    root.dataset.iosTrack = kind;
    root.querySelector('[data-ios-like]')?.setAttribute('aria-pressed', String(liked.has(currentTrack)));
    const progress = root.querySelector<HTMLInputElement>('[data-ios-progress]');
    if (progress) {
      progress.value = '0';
      progress.style.setProperty('--ios-progress', '0%');
    }
    root.querySelector('[data-ios-time]')!.textContent = '0:00';
    root.querySelector('[data-ios-remaining]')!.textContent = '−4:09';
    setPlaying(true);
  };
  const chooseTab = (name: string) => {
    activeTab = name;
    root
      .querySelectorAll<HTMLElement>('[data-ios-tab]')
      .forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.iosTab === name)));
    root.querySelectorAll<HTMLElement>('[data-ios-pane]').forEach((pane) => {
      pane.hidden = pane.dataset.iosPane !== name;
    });
    const title = root.querySelector('[data-ios-heading]');
    const selected = tabs.querySelector<HTMLElement>(`[data-ios-tab="${name}"]`);
    if (title) title.textContent = selected?.textContent?.trim() ?? '';
    if (name === 'library') filterLibrary();
    scroll.scrollTop = 0;
    root.dataset.iosMinimized = 'false';
    schedule();
  };
  let searchOrigin = scroll.scrollTop;
  const closeSearch = () => {
    searching = false;
    root.dataset.iosSearching = 'false';
    const form = root.querySelector<HTMLElement>('[data-ios-search-form]')!;
    form.hidden = true;
    const launch = root.querySelector<HTMLElement>('[data-ios-search-open]')!;
    launch.setAttribute('aria-expanded', 'false');
    tabs.inert = false;
    launch.inert = false;
    root.querySelectorAll<HTMLElement>('[data-ios-album]').forEach((album) => {
      album.hidden = false;
    });
    root.querySelector<HTMLElement>('[data-ios-search-empty]')!.hidden = true;
    filterLibrary();
    root.querySelector<HTMLInputElement>('[data-ios-query]')!.value = '';
    scroll.scrollTop = searchOrigin;
    launch.focus({ preventScroll: true });
    schedule();
  };
  const openSearch = () => {
    if (activeTab !== 'home') chooseTab('home');
    searchOrigin = scroll.scrollTop;
    scroll.scrollTop = 0;
    searching = true;
    root.dataset.iosSearching = 'true';
    root.dataset.iosMinimized = 'false';
    root.querySelector<HTMLElement>('[data-ios-search-form]')!.hidden = false;
    const launch = root.querySelector<HTMLElement>('[data-ios-search-open]')!;
    launch.setAttribute('aria-expanded', 'true');
    tabs.inert = true;
    launch.inert = true;
    root.querySelector<HTMLInputElement>('[data-ios-query]')!.focus({ preventScroll: true });
    schedule();
  };
  const sheet = overlay.querySelector<HTMLElement>('.ios-player-sheet')!;
  const art = overlay.querySelector<HTMLElement>('.ios-player-art')!;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let transitions: Animation[] = [];
  // Measure once in the local, unscaled viewport. The floating controls stay live
  // under the overlay so a reverse transition lands on the current cover.
  function playerTransition(open: boolean) {
    if ((root.dataset.iosPlayerOpen === 'true') === open) return;
    if (open) {
      focusOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      overlay.hidden = false;
      scroll.inert = true;
      controls.inert = true;
      sheet.scrollTop = 0;
    }
    root.dataset.iosPlayerOpen = String(open);
    const finish = () => {
      if (open || root.dataset.iosPlayerOpen === 'true') return;
      overlay.hidden = true;
      scroll.inert = false;
      controls.inert = false;
      if (focusOrigin?.isConnected) focusOrigin.focus({ preventScroll: true });
      schedule();
    };
    if (open) overlay.querySelector<HTMLElement>('[data-ios-collapse]')?.focus({ preventScroll: true });
    const reverse = transitions.length > 0 && transitions.every((a) => a.playState === 'running');
    if (reverse && !motion.matches) {
      for (const anim of transitions) anim.reverse();
    } else {
      transitions.forEach((a) => a.cancel());
      transitions = [];
      if (motion.matches) {
        finish();
        schedule();
        return;
      }
      const panel = root.getBoundingClientRect(),
        from = controls.getBoundingClientRect();
      const sx = panel.width / root.offsetWidth || 1,
        sy = panel.height / root.offsetHeight || 1;
      const crop = [from.top - panel.top, panel.right - from.right, panel.bottom - from.bottom, from.left - panel.left]
        .map((n, i) => Math.max(0, n / (i % 2 ? sx : sy)) + 'px')
        .join(' ');
      const opts: KeyframeAnimationOptions = {
        duration: open ? 440 : 310,
        easing: 'cubic-bezier(.21,.95,.27,1)',
        direction: open ? 'normal' : 'reverse',
      };
      transitions.push(
        overlay.animate(
          [
            { clipPath: 'inset(' + crop + ' round 28px)', opacity: 0.1 },
            { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 },
          ],
          opts,
        ),
      );
      const a = root.querySelector('.ios-mini-open .ios-cover')!.getBoundingClientRect(),
        b = art.getBoundingClientRect();
      if (b.width > 0 && a.width > 0) {
        const dx = (a.left + a.width / 2 - b.left - b.width / 2) / sx,
          dy = (a.top + a.height / 2 - b.top - b.height / 2) / sy;
        const origin = `translate(${dx}px, ${dy}px) scale(${a.width / b.width})`;
        transitions.push(art.animate([{ transform: origin }, { transform: 'translate(0,0) scale(1)' }], opts));
      }
    }
    const active = transitions;
    active[0]!.onfinish = () => {
      if (active === transitions) {
        transitions = [];
        finish();
      }
    };
    schedule();
  }
  const closePlayer = () => {
    if (!queue.hidden) showQueue(false);
    playerTransition(false);
  };
  const openPlayer = () => playerTransition(true);
  // Cache a low-resolution copy of the captured background. Reading it once per
  // content change avoids reading pixels synchronously from the GPU during a scroll.
  let preview: ImageData | undefined;
  const onBackdrop = (target: HTMLElement, image: HTMLCanvasElement) => {
    if (disposed || target !== scroll) return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(target.offsetWidth / 4));
    canvas.height = Math.max(1, Math.ceil(target.scrollHeight / 4));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      preview = ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch {
      // A restricted canvas may still display a backdrop. Use the cover geometry below.
      preview = undefined;
    }
    schedule();
  };
  const adaptInk = () => {
    const box = scroll.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const sx = scroll.offsetWidth / box.width,
      sy = scroll.offsetHeight / box.height;
    const sample = root.dataset.liquidBackend === 'webgl2' ? preview : undefined;
    const covers = sample
      ? []
      : [...scroll.querySelectorAll<HTMLElement>('[data-ios-tone="dark"] .ios-cover')]
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width > 0);
    // Evaluate each icon and label against its own footprint. Use a little
    // hysteresis so a boundary between two sleeves cannot flicker repeatedly.
    const changes: [Element, boolean][] = [];
    const w = scroll.offsetWidth,
      h = scroll.scrollHeight,
      left = scroll.scrollLeft,
      top = scroll.scrollTop;
    for (const node of controls.querySelectorAll(
      '[data-ios-now-title], [data-ios-now-artist], .ios-mini-play svg, .ios-tab>svg, .ios-tab>span, .ios-search-launch svg, .ios-search-bar',
    )) {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      let lightness = 0;
      for (let j = 0; j < 5; j++)
        for (let i = 0; i < 5; i++) {
          const x = rect.left + rect.width * (0.26 + 0.12 * i),
            y = rect.top + rect.height * (0.34 + 0.08 * j);
          if (!sample) {
            lightness += covers.some((r) => r.left < x && r.right > x && r.top < y && r.bottom > y) ? 0.25 : 0.94;
            continue;
          }
          const u = Math.floor((((x - box.left) * sx + left) * sample.width) / w);
          const v = Math.floor((((y - box.top) * sy + top) * sample.height) / h);
          if (u < 0 || v < 0 || u >= sample.width || v >= sample.height) {
            lightness += 0.96;
            continue;
          }
          const at = 4 * (v * sample.width + u);
          lightness += (0.213 * sample.data[at]! + 0.715 * sample.data[at + 1]! + 0.072 * sample.data[at + 2]!) / 255;
        }
      const wasLight = node.hasAttribute('data-light-ink');
      const useLight = lightness / 25 < (wasLight ? 0.52 : 0.46);
      if (wasLight !== useLight) changes.push([node, useLight]);
    }
    for (const [node, light] of changes) node.toggleAttribute('data-light-ink', light);
  };
  const adapt = () => {
    adaptInk();
    const selected = tabs.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (selected && !tabDrag) {
      tabs.style.setProperty('--ios-tab-left', `${selected.offsetLeft}px`);
      tabs.style.setProperty('--ios-tab-width', `${selected.offsetWidth}px`);
    }
  };
  function schedule() {
    if (disposed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(adapt);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(root);
  optics.forEach((node) => observer.observe(node));
  const settled = (event: TransitionEvent) => {
    if (['height', 'min-height', 'scale', 'padding-top', 'padding-bottom'].includes(event.propertyName)) schedule();
  };
  const onScroll = () => {
    const next = scroll.scrollTop;
    if (!searching && Math.abs(next - previousScroll) > 3) {
      root.dataset.iosMinimized = String(next > 70 && next > previousScroll);
    }
    previousScroll = next;
    schedule();
  };
  const onPointer = (event: PointerEvent) => {
    if (tabDrag?.pointerId === event.pointerId) {
      tabDrag.x = event.clientX;
      const bounds = tabs.getBoundingClientRect(),
        selected = tabs.querySelector<HTMLElement>('[aria-pressed="true"]');
      const scale = tabs.offsetWidth ? bounds.width / tabs.offsetWidth : 1;
      if (selected && scale > 0) {
        const left = Math.max(
          6,
          Math.min(
            tabs.clientWidth - selected.offsetWidth - 6,
            (event.clientX - bounds.left) / scale - selected.offsetWidth / 2,
          ),
        );
        tabs.style.setProperty('--ios-tab-left', `${left}px`);
      }
    }
    if (event.pointerType === 'touch') return;
    const optic = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ios-optic]') : null;
    if (!optic || !root.contains(optic)) return;
    const b = optic.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((event.clientX - b.left) / b.width) * 100)),
      y = Math.max(-30, Math.min(100, ((event.clientY - b.top) / b.height) * 100));
    cancelAnimationFrame(pointerFrame);
    pointerFrame = requestAnimationFrame(() => {
      optic.style.setProperty('--ios-light-x', `${x}%`);
      optic.style.setProperty('--ios-light-y', `${y}%`);
    });
  };
  const onTabDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ios-tab]') : null;
    if (!button || !tabs.contains(button)) return;
    tabDrag = { pointerId: event.pointerId, x: event.clientX };
    root.dataset.iosDragging = 'true';
    tabs.setPointerCapture(event.pointerId);
  };
  const onTabEnd = (event: PointerEvent) => {
    if (tabDrag?.pointerId !== event.pointerId) return;
    const x = event.clientX;
    tabDrag = null;
    root.dataset.iosDragging = 'false';
    if (tabs.hasPointerCapture(event.pointerId)) tabs.releasePointerCapture(event.pointerId);
    if (event.type === 'pointerup') {
      const buttons = [...tabs.querySelectorAll<HTMLElement>('[data-ios-tab]')];
      const button = buttons.reduce<HTMLElement | undefined>((best, candidate) => {
        const b = candidate.getBoundingClientRect(),
          a = best?.getBoundingClientRect();
        return !a || Math.abs(x - b.left - b.width / 2) < Math.abs(x - a.left - a.width / 2) ? candidate : best;
      }, undefined);
      if (button) {
        chooseTab(button.dataset.iosTab!);
        button.focus({ preventScroll: true });
      }
    }
    schedule();
  };
  const onClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button') : null;
    if (!target || !root.contains(target)) return;
    if (target.dataset.iosTab) chooseTab(target.dataset.iosTab);
    if (target.hasAttribute('data-ios-album')) {
      setTrack(target);
      if (searching) closeSearch();
    }
    if (target.hasAttribute('data-ios-play')) setPlaying(!playing);
    if (target.hasAttribute('data-ios-next') || target.hasAttribute('data-ios-prev')) {
      const step = target.hasAttribute('data-ios-next')
        ? root.querySelector('[data-ios-shuffle]')?.getAttribute('aria-pressed') === 'true'
          ? 1 + Math.floor(Math.random() * Math.max(1, originals.length - 1))
          : 1
        : -1;
      const source = originals[(currentTrack + step + originals.length) % originals.length];
      if (source) setTrack(source);
    }
    if (target.hasAttribute('data-ios-expand')) openPlayer();
    if (target.hasAttribute('data-ios-collapse')) closePlayer();
    if (target.hasAttribute('data-ios-search-open')) openSearch();
    if (target.hasAttribute('data-ios-search-close')) closeSearch();
    if (
      target.hasAttribute('data-ios-like') ||
      target.hasAttribute('data-ios-shuffle') ||
      target.hasAttribute('data-ios-repeat')
    ) {
      const selected = target.getAttribute('aria-pressed') !== 'true';
      target.setAttribute('aria-pressed', String(selected));
      if (target.hasAttribute('data-ios-like')) {
        if (selected) liked.add(currentTrack);
        else liked.delete(currentTrack);
        root.dataset.iosLiked = [...liked].join(',');
        filterLibrary();
      } else
        say(
          selected
            ? target.hasAttribute('data-ios-shuffle')
              ? 'Shuffle enabled.'
              : 'Repeat track enabled.'
            : 'Playback mode disabled.',
          selected
            ? target.hasAttribute('data-ios-shuffle')
              ? '已开启随机播放，下一首将使用随机顺序'
              : '已开启单曲循环'
            : '已关闭此播放模式',
        );
    }
    if (target.hasAttribute('data-ios-info')) showQueue(!!queue.hidden);
    if (target.hasAttribute('data-ios-queue-close')) showQueue(false);
    if (target.hasAttribute('data-ios-queue-track')) {
      const source = originals[Number(target.dataset.iosQueueTrack)];
      if (source) setTrack(source);
      showQueue(false);
    }
    if (target.hasAttribute('data-ios-see-all')) chooseTab('browse');
    if (target.hasAttribute('data-ios-see-recent')) chooseTab('library');
    if (target.hasAttribute('data-ios-library-filter')) {
      likedOnly = target.dataset.iosLibraryFilter === 'liked';
      root.dataset.iosLibraryFilter = target.dataset.iosLibraryFilter!;
      libraryFilters
        .querySelectorAll('button')
        .forEach((button) => button.setAttribute('aria-pressed', String(button === target)));
      filterLibrary();
    }
    schedule();
  };
  const onInput = (event: Event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.hasAttribute('data-ios-query')) {
      const query = input.value.trim().toLocaleLowerCase();
      let visible = 0;
      root.querySelectorAll<HTMLElement>('.ios-home-pane .ios-album').forEach((album) => {
        album.hidden = !`${album.dataset.iosTitle} ${album.dataset.iosArtist}`.toLocaleLowerCase().includes(query);
        if (!album.hidden) visible++;
      });
      root.querySelector<HTMLElement>('[data-ios-search-empty]')!.hidden = visible > 0;
    }
    if (input.type === 'range')
      input.style.setProperty('--ios-progress', `${(Number(input.value) / Number(input.max)) * 100}%`);
    if (input.hasAttribute('data-ios-progress')) {
      const value = Number(input.value),
        remaining = root.querySelector('[data-ios-remaining]'),
        output = root.querySelector('[data-ios-time]');
      if (output) output.textContent = `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
      if (remaining) {
        const left = 249 - value;
        remaining.textContent = `−${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      }
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !queue.hidden) {
      event.preventDefault();
      event.stopPropagation();
      showQueue(false);
      return;
    }
    if (event.key === 'Escape' && !overlay.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closePlayer();
      return;
    }
    if (event.key === 'Escape' && searching) {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
      return;
    }
    if (event.key === 'Tab' && !overlay.hidden) {
      const focusable = [...overlay.querySelectorAll<HTMLElement>('button,input')].filter(
        (node) =>
          !node.closest('[hidden]') &&
          node.getBoundingClientRect().width > 0 &&
          !(node instanceof HTMLButtonElement && node.disabled),
      );
      const first = focusable[0],
        last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    if (
      ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) &&
      event.target instanceof HTMLElement &&
      event.target.hasAttribute('data-ios-tab')
    ) {
      const buttons = [...tabs.querySelectorAll<HTMLElement>('[data-ios-tab]')],
        index = buttons.indexOf(event.target);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      event.preventDefault();
      const button = buttons[next];
      if (button) {
        chooseTab(button.dataset.iosTab!);
        button.focus();
      }
    }
  };
  const onSubmit = (event: Event) => {
    if (event.target instanceof Element && event.target.matches('[data-ios-search-form]')) event.preventDefault();
  };
  libraryFilters
    .querySelectorAll('button')
    .forEach((button) =>
      button.setAttribute(
        'aria-pressed',
        String((button as HTMLElement).dataset.iosLibraryFilter === (likedOnly ? 'liked' : 'all')),
      ),
    );
  filterLibrary();
  tabs.inert = searching;
  root.querySelector<HTMLElement>('[data-ios-search-open]')!.inert = searching;
  scroll.inert = !overlay.hidden;
  controls.inert = !overlay.hidden;
  const playbackTimer = setInterval(() => {
    if (!playing || document.hidden || root.dataset.paused === 'true') return;
    const input = root.querySelector<HTMLInputElement>('[data-ios-progress]');
    if (!input) return;
    let next = Number(input.value) + 1;
    if (next >= 249) {
      if (root.querySelector('[data-ios-repeat]')?.getAttribute('aria-pressed') === 'true') next = 0;
      else {
        const step =
          root.querySelector('[data-ios-shuffle]')?.getAttribute('aria-pressed') === 'true'
            ? 1 + Math.floor(Math.random() * Math.max(1, originals.length - 1))
            : 1;
        const source = originals[(currentTrack + step) % originals.length];
        if (source) setTrack(source);
        next = 0;
      }
    }
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, 1000);
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKey);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('pointermove', onPointer);
  root.addEventListener('pointerdown', onTabDown);
  root.addEventListener('pointerup', onTabEnd);
  root.addEventListener('pointercancel', onTabEnd);
  scroll.addEventListener('scroll', onScroll, { passive: true });
  controls.addEventListener('transitionend', settled);
  schedule();
  const disposeGlass = mountGlass?.(root, { onBackdrop });
  return () => {
    disposeGlass?.();
    disposed = true;
    clearInterval(playbackTimer);
    showQueue(false);
    queue.remove();
    libraryFilters.remove();
    root.querySelector('.ios-liked-empty')?.remove();
    transitions.forEach((a) => a.cancel());
    transitions = [];
    root.removeEventListener('click', onClick);
    root.removeEventListener('input', onInput);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('pointermove', onPointer);
    root.removeEventListener('pointerdown', onTabDown);
    root.removeEventListener('pointerup', onTabEnd);
    root.removeEventListener('pointercancel', onTabEnd);
    if (tabDrag && tabs.hasPointerCapture(tabDrag.pointerId)) tabs.releasePointerCapture(tabDrag.pointerId);
    scroll.removeEventListener('scroll', onScroll);
    controls.removeEventListener('transitionend', settled);
    observer.disconnect();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(pointerFrame);
    clearTimeout(noticeTimer);
    scroll.inert = false;
    controls.inert = false;
  };
}
