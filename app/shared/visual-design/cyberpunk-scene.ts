import { sceneIcon as icon } from './scene-icons';

const relays = [
  ['TYO', 'Tokyo', '东京', '07', 2, '35.68° N', '139.70° E', 98.4, 1696, 99.99],
  ['SIN', 'Singapore', '新加坡', '03', 18, '01.35° N', '103.80° E', 92.8, 1284, 99.97],
  ['FRA', 'Frankfurt', '法兰克福', '02', 82, '50.11° N', '08.68° E', 86.2, 1048, 99.95],
] as const;

export function renderCyberpunkScene(en: boolean): string {
  const copy = (a: string, b: string) => (en ? a : b);
  const tabs = [copy('Orbit', '轨道'), copy('Telemetry', '遥测'), copy('Events', '事件')];
  const names = relays.map((r) => (en ? r[1] : r[2]));
  const labels = [copy('Bandwidth', '带宽利用率'), copy('Latency', '往返延迟'), copy('Loss', '丢包率')];
  const traffic = copy('Inbound', '入站流量');
  return `<div class="nx-shell">
    <header class="nx-head">
      <h1>${icon('orbit')}NEXUS <small>09</small></h1>
      <div class="nx-tabs" role="group" aria-label="${copy('View', '视图')}">
        ${tabs.map((label, i) => `<button type="button" data-sc-mission-tab="${i}" aria-pressed="${!i}">${icon(['globe', 'pulse', 'log'][i]!)}${label}</button>`).join('')}
      </div>
      <span class="nx-sim"><i></i>${copy('Simulation', '模拟数据')}</span>
    </header>
    <div data-sc-mission-panel="0" class="nx-deck">
      <div class="sc-radar nx-space">
        <canvas data-cyber-canvas role="img" aria-label="${copy('Orbital relay projection. Drag to rotate or use the station controls.', '中继轨道投影，可拖动旋转或用站点按钮定位。')}"></canvas>
        <span class="nx-caption">NXS / EARTH　<span>${copy('Orbital link', '轨道链路')}</span></span>
        <div class="nx-lens">
          <button type="button" data-nx-reset aria-label="${copy('Recenter relay', '定位中继')}">${icon('locate')}</button>
          <button type="button" data-cyber-motion-toggle aria-pressed="false" aria-label="${copy('Pause or resume projection', '暂停或继续动态投影')}">${icon('pause')}${icon('play')}</button>
        </div>
      </div>
      <aside class="nx-nodes">
        <div class="nx-tag">${icon('satellite')} ${copy('Relay stations', '地面中继站')}</div>
        ${relays
          .map(
            (
              [code, , , number, ms, lat, lon, bw, rate, up],
              i,
            ) => `<button type="button" data-cyber-node="${i}" data-lat="${lat}" data-lon="${lon}" data-ms="${ms}" data-rate="${rate}" data-bw="${bw}" data-id="${number}" data-up="${up}" aria-pressed="${i === 0}">
            <span>${names[i]}</span><b>${code}</b><small>${ms} ms</small></button>`,
          )
          .join('')}
      </aside>
      <section class="nx-readout">
        <div class="nx-tag">${icon('radioTower')} <span data-cyber-node-title>TOKYO / 07</span></div>
        <h2 data-nx-city>${names[0]}</h2>
        <div data-nx-coords>35.68° N　139.70° E</div>
        <div class="nx-rate"><span>${traffic}</span><strong data-cyber-live-rate>1696.0</strong> MB/s</div>
        <svg class="nx-scope" viewBox="0 0 210 48" preserveAspectRatio="none" aria-hidden="true"><path data-nx-wave d="M0 30 L210 30"/></svg>
      </section>
      <div class="nx-stats">
        ${labels.map((label, i) => `<div><span>${label}</span><strong>${['98.4', '2', '0.00'][i]}</strong><small>${i === 1 ? 'ms' : '%'}</small><i class="nx-scale" aria-hidden="true"></i></div>`).join('')}
      </div>
      <div class="nx-actions">
        <div role="status" data-cyber-scan-phase>${copy('Link stable', '链路稳定')}</div>
        <button class="nx-command" type="button" data-sc-diagnostic>${icon('radar')}<span>${copy('Scan network', '扫描网络')}</span></button>
        <button class="nx-receipt" type="button" data-journey-atlas-report hidden>${copy('Report', '查看报告')}${icon('arrowUp')}</button>
      </div>
    </div>
    <section class="nx-view" data-sc-mission-panel="1" hidden>
      <h2>${copy('Relay telemetry', '中继遥测')} <small data-nx-station></small></h2>
      <div class="nx-values">${[labels[1], copy('Uptime', '在线率'), traffic].map((l, i) => `<div>${l}<strong data-nx-metric="${i}"></strong></div>`).join('')}</div>
      <div class="nx-tag">${copy('Traffic • last 24 h', '最近 24 小时流量')}　UTC</div>
      <div class="nx-history">${Array.from({ length: 24 }, (_, i) => `<div><i></i><span>${String(i).padStart(2, '0')}</span></div>`).join('')}</div>
      <div class="nx-stations">${relays.map(([code, , , number, ms, , , , , up], i) => `<button type="button" data-nx-select="${i}"><b>${code} / ${number}</b><span>${names[i]}</span><span>${ms} ms</span><span>${up}%</span>${icon('locate')}</button>`).join('')}</div>
    </section>
    <section class="nx-view" data-sc-mission-panel="2" hidden>
      <h2>${copy('Event log', '链路事件')} <small>UTC · ${copy('Simulated', '模拟')}</small></h2>
      <div class="nx-log" aria-live="polite"></div>
    </section>
    <section class="nx-report" hidden role="dialog" aria-label="${copy('Relay scan report', '中继扫描报告')}" aria-modal="true" data-overlay-escape="true">
      <div class="nx-tag">${icon('checkCircle')} ${copy('Scan complete', '扫描完成')}<button type="button" data-nx-dismiss aria-label="${copy('Close', '关闭')}">${icon('close')}</button></div>
      <h2></h2><p></p><div class="nx-values">${labels.map((label) => `<div>${label}<strong></strong></div>`).join('')}</div>
      <p>${copy('Signal locked. Simulated readings only.', '信号已锁定。仅展示模拟数据。')}</p>
    </section>
  </div>`;
}

/** Self-contained for the HTML export. All readings are local fixtures. */
export function mountRelayDesk(root: HTMLElement, en: boolean): () => void {
  if (!root.querySelector('.nx-deck')) return () => {};
  const copy = (a: string, b: string) => (en ? a : b);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const all = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const controls = all('[data-cyber-node]');
  const sites = controls.map((button) => ({
    code: button.querySelector('b')!.textContent!,
    city: button.querySelector('span')!.textContent!,
    id: button.dataset.id!,
    ms: button.dataset.ms!,
    bw: button.dataset.bw!,
    up: button.dataset.up!,
    rate: Number(button.dataset.rate),
    lat: button.dataset.lat!,
    lon: button.dataset.lon!,
  }));
  type Receipt = { index: number; time: string };
  const stamp = () => new Date().toISOString().slice(11, 19);
  const device = get('.nx-deck'),
    phase = get('[data-cyber-scan-phase]'),
    report = get('.nx-report');
  const start = get<HTMLButtonElement>('[data-sc-diagnostic]'),
    receipt = get<HTMLButtonElement>('[data-journey-atlas-report]');
  const life = new AbortController();
  let selected = 0,
    job: number | undefined,
    last: Receipt | undefined,
    trigger: HTMLElement | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];
  const entries = new Map<HTMLElement, Receipt>();
  function toggleReport(open: boolean, item?: Receipt) {
    if (open && item) {
      const station = sites[item.index]!;
      report.querySelector('h2')!.textContent = station.city + ' / ' + station.code;
      report.querySelector('p')!.textContent = item.time + ' UTC　' + station.lat + '　' + station.lon;
      report
        .querySelectorAll('strong')
        .forEach((el, i) => (el.textContent = [station.bw + '%', station.ms + ' ms', '0.00%'][i]!));
      trigger = document.activeElement as HTMLElement | null;
    }
    for (const element of all('.nx-head,[data-sc-mission-panel]')) element.inert = open;
    report.hidden = !open;
    if (open) get('[data-nx-dismiss]').focus({ preventScroll: true });
    else if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  function log(index: number, message: string, item?: Receipt) {
    const el = document.createElement(item ? 'button' : 'div');
    if (item) {
      entries.set(el, item);
      el.setAttribute('type', 'button');
    }
    for (const value of [item?.time ?? stamp(), sites[index]!.code, message]) {
      const text = document.createElement('span');
      text.textContent = value;
      el.append(text);
    }
    get('.nx-log').prepend(el);
  }
  function view(index: number) {
    all('[data-sc-mission-tab]').forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
    all('[data-sc-mission-panel]').forEach((panel, i) => (panel.hidden = i !== index));
    root.dataset.missionView = String(index);
    root.dispatchEvent(new Event('nexus-view'));
  }
  function select(index: number) {
    const site = sites[index];
    if (!site) return;
    selected = index;
    controls.forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    all('[data-nx-select]').forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    get('[data-cyber-node-title]').textContent = site.code + ' / ' + site.id;
    get('[data-nx-city]').textContent = site.city;
    get('[data-nx-coords]').textContent = site.lat + '　' + site.lon;
    get('[data-cyber-live-rate]').textContent = site.rate.toFixed(1);
    root.dataset.cyberLatency = site.ms;
    all('.nx-stats strong').forEach((el, i) => (el.textContent = [site.bw, site.ms, '0.00'][i]!));
    all('.nx-scale').forEach((bar, i) => {
      const value = [Number(site.bw), Number(site.ms), 0][i]!;
      bar.style.setProperty('--nx-level', Math.min(100, value) + '%');
    });
    get('[data-nx-station]').textContent = site.city + ' / ' + site.code;
    all('[data-nx-metric]').forEach(
      (el, i) => (el.textContent = [site.ms + ' ms', site.up + '%', site.rate + ' MB/s'][i]!),
    );
    all('.nx-history i').forEach((el, i) => {
      const level =
        0.42 + 0.23 * Math.sin(i * 0.47 + index) + 0.18 * Math.sin(i * 1.87 + index) + 0.12 * Math.cos(i * 0.8);
      el.style.height = Math.max(7, Math.round(100 * level)) + '%';
      el.parentElement!.title = String(i).padStart(2, '0') + ':00 · ' + Math.round(site.rate * level) + ' MB/s';
    });
    if (job === undefined)
      phase.textContent = last
        ? sites[last.index]!.code + '  /  ' + copy('Complete', '扫描完成')
        : copy('Link stable', '链路稳定');
  }
  function scan() {
    if (job !== undefined) return;
    const index = selected,
      site = sites[index]!;
    job = index;
    root.dataset.scanStation = String(index);
    root.dataset.diagnosing = 'true';
    root.dispatchEvent(new Event('nexus-scan'));
    receipt.hidden = true;
    start.setAttribute('aria-busy', 'true');
    start.setAttribute('aria-disabled', 'true');
    start.querySelector('span')!.textContent = copy('Scanning', '扫描中');
    const stage = (text: string) => (phase.textContent = site.code + '  /  ' + text);
    stage(copy('Probing relay', '探测中继'));
    log(index, copy('Diagnostics started', '开始诊断'));
    timers = [
      setTimeout(() => stage(copy('Tracing route', '追踪路径')), 1400),
      setTimeout(() => stage(copy('Signal locked', '信号锁定')), 2800),
      setTimeout(() => {
        job = undefined;
        root.dataset.diagnosing = 'false';
        delete root.dataset.scanStation;
        last = { index, time: stamp() };
        log(index, copy('Scan complete · View report', '扫描完成 · 查看报告'), last);
        stage(copy('Complete', '扫描完成'));
        start.removeAttribute('aria-busy');
        start.removeAttribute('aria-disabled');
        start.querySelector('span')!.textContent = copy('Scan network', '扫描网络');
        receipt.hidden = false;
        receipt.setAttribute('aria-label', site.code + ' ' + copy('View scan report', '查看扫描报告'));
      }, 4500),
    ];
  }
  root.addEventListener(
    'click',
    (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!button) return;
      const data = button.dataset;
      if (data.scMissionTab !== undefined) view(Number(data.scMissionTab));
      if (data.cyberNode !== undefined) select(Number(data.cyberNode));
      if (data.nxSelect !== undefined) {
        view(0);
        controls[Number(data.nxSelect)]?.click();
        controls[selected]?.focus({ preventScroll: true });
      }
      if (data.scDiagnostic !== undefined) scan();
      if (data.journeyAtlasReport !== undefined && last) toggleReport(true, last);
      if (entries.has(button)) toggleReport(true, entries.get(button));
      if (data.nxDismiss !== undefined) toggleReport(false);
    },
    { signal: life.signal },
  );
  root.addEventListener(
    'keydown',
    (event) => {
      if (report.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        toggleReport(false);
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        get('[data-nx-dismiss]').focus();
      }
    },
    { signal: life.signal },
  );
  // Reusing the preview after a modal closes must never leave its controls inert.
  const saved = controls.findIndex((button) => button.getAttribute('aria-pressed') === 'true');
  report.hidden = true;
  root.dataset.diagnosing = 'false';
  delete root.dataset.scanStation;
  start.removeAttribute('aria-busy');
  start.removeAttribute('aria-disabled');
  start.querySelector('span')!.textContent = copy('Scan network', '扫描网络');
  receipt.hidden = true;
  get('.nx-log').replaceChildren();
  for (const [i, label] of [
    copy('Uplink established', '上行链路已建立'),
    copy('Route synchronized', '路径已同步'),
    copy('Heartbeat received', '收到心跳'),
  ].entries())
    log(i, label);
  select(Math.max(0, saved));
  view(device.hidden ? Number(root.dataset.missionView ?? 0) : 0);
  return () => {
    life.abort();
    timers.forEach((timer) => clearTimeout(timer));
    if (!report.hidden) toggleReport(false);
  };
}
