/** Orthographic orbit renderer, serialized with the scene. Coastlines are Natural Earth data. */
export function mountCyberpunkMotion(root: HTMLElement, english = false, coastlines: number[][][]): () => void {
  const canvas = root.querySelector<HTMLCanvasElement>('[data-cyber-canvas]');
  if (!canvas) return () => {};
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return () => {};
  const targetCanvas: HTMLCanvasElement = canvas;
  const ctx = context,
    holder = canvas.parentElement!;
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  const pi = Math.PI,
    tau = 2 * pi,
    rad = pi / 180;
  type Point = [number, number, number];
  const sphere = (lon: number, lat: number): Point => [
    Math.cos(lat * rad) * Math.sin(lon * rad),
    -Math.sin(lat * rad),
    Math.cos(lat * rad) * Math.cos(lon * rad),
  ];
  const nodes = [
    [139.7, 35.68],
    [103.8, 1.35],
    [8.68, 50.11],
    [-74, 40.7],
    [151.2, -33.9],
    [77.1, 28.7],
    [55.3, 25.2],
    [-0.12, 51.5],
    [126.97, 37.56],
    [121.48, 31.2],
    [31.2, 30.1],
    [-46.6, -23.5],
    [37.6, 55.75],
    [-122.4, 37.77],
    [18.42, -33.92],
    [32.85, 39.93],
  ] as const;
  const sites = nodes.map(([lon, lat]) => sphere(lon, lat));
  const tags = ['TYO · 07', 'SIN · 03', 'FRA · 02'];
  const view = (index: number) => ({ yaw: (21 - nodes[index]![0]) * rad, tilt: (nodes[index]![1] - 12) * rad });
  let selected =
    Number(root.querySelector<HTMLElement>('[data-cyber-node][aria-pressed=true]')?.dataset.cyberNode) || 0;
  let target = view(selected),
    yaw = target.yaw,
    tilt = target.tilt;
  let width = 0,
    height = 0,
    dpr = 1,
    frame = 0,
    last = 0,
    time = 0,
    scanAt = -10;
  let disposed = false,
    visible = true,
    paused = root.dataset.cyberPaused === 'true';
  let drag: { id: number; x: number; y: number; yaw: number; tilt: number } | undefined;
  const coast = coastlines.map((line) => line.map((pair) => sphere(pair[0]!, pair[1]!)));
  const grid: Point[][] = [];
  for (let lat = -75; lat <= 75; lat += 15) grid.push(Array.from({ length: 121 }, (_, n) => sphere(n * 3 - 180, lat)));
  for (let lon = -180; lon < 180; lon += 15) grid.push(Array.from({ length: 61 }, (_, n) => sphere(lon, n * 3 - 90)));
  // One pass per latitude through the coast edges. No point-in-polygon work per frame.
  const land: Point[] = [];
  {
    for (let lat = -63; lat < 80; lat += 1.45) {
      const step = 1.45 / Math.cos(lat * rad);
      for (const polygon of coastlines) {
        const xs: number[] = [];
        for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
          const a = polygon[i]!,
            b = polygon[j]!;
          if (a[1]! > lat !== b[1]! > lat) xs.push(a[0]! + ((lat - a[1]!) * (b[0]! - a[0]!)) / (b[1]! - a[1]!));
        }
        xs.sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i += 2)
          for (let x = Math.ceil(xs[i - 1]! / step) * step; x < xs[i]!; x += step) land.push(sphere(x, lat));
      }
    }
  }
  const stars = Array.from(
    { length: 350 },
    (_, i) => [(i * 0.618033989) % 1, (i * i * 0.42177831) % 1, 0.13 + (i % 11) * 0.056] as const,
  );
  const orbits = [-0.31, 0.34].map((angle, i) =>
    Array.from({ length: 181 }, (_, n): Point => {
      const a = (n * tau) / 180,
        x = Math.cos(a) * (1.42 + i * 0.14),
        y = Math.sin(a) * (0.24 + i * 0.14);
      return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), Math.sin(a)];
    }),
  );
  const routes = sites.slice(0, 3).map((a, i) =>
    sites.map((b, j) => {
      const values: Point[] = [];
      if (i === j) return values;
      const distance = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      for (let n = 0; n <= 52; n++) {
        const f = n / 52,
          k = Math.sin(f * pi) * (0.14 + distance * 0.115) + 1.004;
        const p = (Math.sin((1 - f) * distance) * k) / Math.sin(distance),
          q = (Math.sin(f * distance) * k) / Math.sin(distance);
        values.push([p * a[0] + q * b[0], p * a[1] + q * b[1], p * a[2] + q * b[2]]);
      }
      return values;
    }),
  );
  const rate = root.querySelector<HTMLElement>('[data-cyber-live-rate]');
  const waveform = root.querySelector('[data-nx-wave]');
  let lastReadout = -1;
  function draw(t: number) {
    if (width < 1 || height < 1) return;
    const hologram = root.dataset.effect !== 'subtle';
    const mobile = width < 550 || root.dataset.device === 'mobile',
      compact = height < 420;
    const cx = width * (mobile ? 0.5 : 0.51),
      cy = height * (mobile ? 0.49 : 0.5);
    const r = Math.min(width * (mobile ? 0.393 : 0.29), height * (hologram ? 0.421 : 0.382));
    const scan = performance.now() / 1000 - scanAt,
      scanning = !paused && !reduced.matches && scan >= 0 && scan < 4.5 && root.dataset.diagnosing === 'true';
    const scanIndex = Number(root.dataset.scanStation);
    const follow = !drag && !reduced.matches && !paused;
    const a = yaw + (follow ? 0.16 * Math.sin(t * 0.31) : 0),
      b = tilt + (follow ? 0.043 * Math.sin(t * 0.27) : 0);
    const ca = Math.cos(a),
      sa = Math.sin(a),
      cb = Math.cos(b),
      sb = Math.sin(b);
    function project(v: Point): Point {
      const x = v[0] * ca + v[2] * sa,
        z = v[2] * ca - v[0] * sa;
      return [cx + r * x, cy + r * (v[1] * cb + z * sb), z * cb - v[1] * sb];
    }
    function stroke(color: string | CanvasGradient, width = 1) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    function line(x: number, y: number, u: number, v: number) {
      ctx.moveTo(x, y);
      ctx.lineTo(u, v);
    }
    function circle(x: number, y: number, radius: number, fill: string) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, tau);
      ctx.fill();
    }
    function arc(radius: number, start: number, end: number, ink: string | CanvasGradient, weight = 1) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, end);
      stroke(ink, weight);
    }
    function glow(x: number, y: number, radius: number, color: string) {
      const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
      grad.addColorStop(0, color);
      grad.addColorStop(1, hologram ? '#00cdff00' : color.slice(0, 7) + '00');
      ctx.fillStyle = grad;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    function trace(lines: Point[][], ink: string | CanvasGradient, weight: number) {
      ctx.beginPath();
      for (const points of lines) {
        let active = false;
        for (const vertex of points) {
          const [x, y, z] = project(vertex);
          if (z < 0) {
            active = false;
            continue;
          }
          if (active) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          active = true;
        }
      }
      stroke(ink, weight);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Cool light locates land and stations, pink traces traffic and amber marks the live signal.
    const coastInk = ctx.createLinearGradient(cx - r * 0.85, cy - r * 0.35, cx + r * 0.72, cy + r * 0.75);
    coastInk.addColorStop(0, '#44fdff');
    coastInk.addColorStop(0.37, '#45e3ff');
    coastInk.addColorStop(0.57, '#938dff');
    coastInk.addColorStop(0.8, '#fe62ef');
    coastInk.addColorStop(1, '#ff4977');
    ctx.fillStyle = hologram ? '#020a13' : '#090719';
    ctx.fillRect(0, 0, width, height);
    for (const [x, y, s] of stars) {
      ctx.fillStyle = 'rgba(175,242,255,' + s + ')';
      ctx.fillRect(x * width, y * height, s * 1.8, s * 1.8);
    }
    if (hologram) {
      glow(cx, cy - r * 0.18, r * 1.82, '#0464ae99');
      glow(cx - r * 0.73, cy - r * 0.48, r * 0.84, '#00ccff55');
    } else {
      // A low horizon, a reflected violet grid and differently lit poles give
      // the projection depth. Lines fade into the instrument columns.
      const horizon = cy + r * 0.39;
      const neon = ctx.createLinearGradient(0, 0, 0, height);
      neon.addColorStop(0, '#08071a');
      neon.addColorStop(0.43, '#161038');
      neon.addColorStop(horizon / height, '#49164c');
      neon.addColorStop(0.79, '#1a0c36');
      neon.addColorStop(1, '#0b071d');
      ctx.fillStyle = neon;
      ctx.fillRect(0, 0, width, height);
      glow(cx - r * 0.72, cy - r * 0.35, r * 1.38, '#1434b998');
      glow(cx + r * 0.71, cy + r * 0.1, r * 1.25, '#fc1d9e72');
      for (const [x, y, s] of stars) {
        if (y * height > horizon) continue;
        ctx.fillStyle = `rgba(206,191,255,${s * 0.8})`;
        ctx.fillRect(x * width, y * height, s * 1.85, s * 1.85);
      }
      const floor = ctx.createLinearGradient(0, horizon, 0, height);
      floor.addColorStop(0, '#ff59b7a8');
      floor.addColorStop(0.15, '#ed32ed82');
      floor.addColorStop(0.55, '#8541fb80');
      floor.addColorStop(1, '#5931c050');
      ctx.beginPath();
      for (let i = -32; i <= 32; i++) line(cx + i * r * 0.064, horizon, cx + i * r * 0.32, height);
      for (let i = 0; i < 14; i++) {
        const depth = ((i + t * 0.43) % 14) / 14;
        const y = horizon + (height - horizon) * depth * depth;
        line(0, y, width, y);
      }
      stroke(floor, 0.78);
      const dusk = ctx.createLinearGradient(0, horizon - r * 0.33, 0, horizon + r * 0.12);
      dusk.addColorStop(0, '#ff378f00');
      dusk.addColorStop(0.63, '#ff338435');
      dusk.addColorStop(0.74, '#ff779979');
      dusk.addColorStop(1, '#ff117a00');
      ctx.fillStyle = dusk;
      ctx.fillRect(0, horizon - r * 0.33, width, r * 0.45);
      ctx.fillStyle = '#ff8badb0';
      ctx.fillRect(0, horizon - 0.65, width, 1.2);
      const shade = ctx.createLinearGradient(0, 0, width, 0);
      shade.addColorStop(0, mobile ? '#0a071a66' : '#080619fa');
      shade.addColorStop(0.17, mobile ? '#0a071a00' : '#09071abe');
      shade.addColorStop(0.36, '#0a071a00');
      shade.addColorStop(0.65, '#0a071a00');
      shade.addColorStop(0.84, mobile ? '#0a071a00' : '#09071ac7');
      shade.addColorStop(1, mobile ? '#0a071a66' : '#080619fa');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, width, height);
      // A soft, compressed footprint below the suspended globe.
      ctx.save();
      ctx.translate(cx, cy + r * 1.155);
      ctx.scale(1, 0.105);
      glow(0, 0, r * 1.25, '#f839e890');
      ctx.restore();
    }
    function rings(front: boolean) {
      for (let i = 0; i < orbits.length; i++) {
        const orbit = orbits[i]!;
        ctx.beginPath();
        for (let n = front ? 0 : 90; n <= (front ? 90 : 180); n++) {
          const p = orbit[n]!;
          ctx.lineTo(cx + p[0] * r, cy + p[1] * r);
        }
        stroke(front ? (i ? '#64e8ff52' : '#a1efff9e') : '#439ae066', i ? 0.8 : 1);
        const satellite = orbit[Math.floor((t * (6 + i) + 28 + i * 121) % 180)]!;
        if (satellite[2] >= 0 === front) {
          const x = cx + satellite[0] * r,
            y = cy + satellite[1] * r;
          glow(x, y, 14, '#63efff');
          circle(x, y, 2.3, 'white');
        }
      }
    }
    if (hologram) rings(false);
    // The limb and atmosphere use independent lighting. Clipping happens before orbital overlays.
    const edge = ctx.createRadialGradient(cx, cy, r * 0.94, cx, cy, r * 1.18);
    edge.addColorStop(0, '#00c5ff00');
    edge.addColorStop(0.25, hologram ? '#29cfff8a' : '#9366fd84');
    edge.addColorStop(0.39, hologram ? '#049ae53d' : '#792bff42');
    edge.addColorStop(1, '#098be400');
    ctx.fillStyle = edge;
    ctx.fillRect(cx - 1.2 * r, cy - 1.2 * r, 2.4 * r, 2.4 * r);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, tau);
    ctx.clip();
    const sea = ctx.createLinearGradient(cx - r * 0.68, cy - r * 0.68, cx + r * 0.65, cy + r * 0.65);
    sea.addColorStop(0, hologram ? '#198bc1' : '#094476');
    sea.addColorStop(0.38, hologram ? '#053462' : '#161b54');
    sea.addColorStop(0.72, hologram ? '#021121' : '#210d38');
    sea.addColorStop(1, hologram ? '#020812' : '#751958');
    ctx.fillStyle = sea;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    trace(grid, hologram ? '#8addff36' : '#8989fd6d', hologram ? 0.65 : 0.8);
    if (hologram) {
      const size = Math.max(1.15, r * 0.008);
      ctx.fillStyle = '#87f5ff';
      for (const v of land) {
        const [x, y, z] = project(v);
        if (z <= 0) continue;
        ctx.globalAlpha = Math.min(1, 0.26 + 0.69 * z - (0.21 * (x - cx + y - cy)) / r);
        const w = size * (0.35 + z * 0.75);
        ctx.fillRect(x - w / 2, y - w / 2, w, w);
      }
      ctx.globalAlpha = 1;
      trace(coast, '#75e7ff95', 0.78);
      const limb = ctx.createRadialGradient(cx, cy, r * 0.78, cx, cy, r);
      limb.addColorStop(0, '#14cdff00');
      limb.addColorStop(0.7, '#2eb5ed22');
      limb.addColorStop(0.96, '#48eaff7d');
      limb.addColorStop(1, '#c6fbff');
      ctx.fillStyle = limb;
      ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    } else {
      const edgeLight = ctx.createRadialGradient(cx, cy, r * 0.73, cx, cy, r);
      edgeLight.addColorStop(0, '#8245ff00');
      edgeLight.addColorStop(0.9, '#ae55f035');
      edgeLight.addColorStop(1, '#e981ff84');
      ctx.fillStyle = edgeLight;
      ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
      glow(cx - 0.76 * r, cy - 0.5 * r, r * 0.74, '#06dcff5a');
      glow(cx + 0.75 * r, cy + 0.61 * r, r * 0.86, '#fc228d8f');
      ctx.lineJoin = 'round';
      ctx.shadowColor = '#5554ff';
      ctx.shadowBlur = 7 * dpr;
      trace(coast, coastInk, compact ? 1.3 : 1.75);
      ctx.shadowBlur = 0;
      trace(coast, '#ffffff8a', 0.53);
    }
    if (scanning && scan < 2.8 && scanIndex === selected) {
      const y = cy - r + 2 * r * (scan / 2.8);
      const sweep = ctx.createLinearGradient(0, y - r * 0.42, 0, y);
      sweep.addColorStop(0, '#58f6ff00');
      sweep.addColorStop(1, hologram ? '#7afaff99' : '#ff70cd9e');
      ctx.fillStyle = sweep;
      ctx.fillRect(cx - r, y - r * 0.42, r * 2, r * 0.42);
      ctx.fillStyle = hologram ? '#e6ffff' : '#fff4a6';
      ctx.fillRect(cx - r, y, r * 2, 1.8);
    }
    ctx.restore();
    if (!hologram) {
      ctx.shadowColor = '#b241ff';
      ctx.shadowBlur = 8 * dpr;
      arc(r, 0, tau, coastInk, 2.5);
      ctx.shadowBlur = 0;
      glow(cx - r * 0.74, cy - r * 0.68, r * 0.19, '#43f8ffea');
      glow(cx + r * 0.81, cy + r * 0.585, r * 0.16, '#ff39adde');
    }
    arc(r, 0, tau, hologram ? '#95fcff' : '#fffbffb5', 1);
    if (hologram) {
      glow(cx - 0.72 * r, cy - 0.694 * r, r * 0.26, '#c7ffffbd');
      rings(true);
    }
    const rr = r * 1.112;
    for (let j = 0; j < 2; j++) {
      ctx.beginPath();
      for (let n = 0; n < 160; n++) {
        if ((n % 8 === 0) !== (j === 1)) continue;
        const theta = (n * pi) / 80,
          cs = Math.cos(theta),
          sn = Math.sin(theta),
          end = rr + (j ? 7 : 2);
        line(cx + cs * rr, cy + sn * rr, cx + cs * end, cy + sn * end);
      }
      stroke(hologram ? (j ? '#a3faffb0' : '#71efff60') : j ? '#f8ddffbe' : '#c68dff70', j ? 1.2 : 0.82);
    }
    for (let k = 0; k < 4; k++) {
      const start = (k * pi) / 2 + 0.25 + t * (k % 2 ? 0.037 : -0.021);
      if (hologram) arc(r * 1.063, start, start + 0.62, k % 2 ? '#b6fdff93' : '#46ecff68', k % 2 ? 1 : 2);
      else {
        const hue = ['#ff4fa0', '#af70ff', '#48eaff', '#ff70db'][k]!;
        ctx.shadowColor = hue;
        ctx.shadowBlur = 6 * dpr;
        arc(r * 1.063, start, start + 0.49, hue, 2);
        ctx.shadowBlur = 0;
        arc(r * 1.063, start + 0.54, start + 0.62, hue, 1.15);
      }
    }
    const routeTable = routes[selected]!;
    const lit = scanning && scanIndex === selected;
    for (let i = 0; i < routeTable.length; i++) {
      const path = routeTable[i]!;
      if (!path.length) continue;
      const step = Math.floor(((t * 0.3 + i * 0.231) % 1) * 52);
      let active = false;
      ctx.beginPath();
      for (let j = 0; j < path.length; j++) {
        const [x, y, z] = project(path[j]!);
        if (z < 0 && (x - cx) ** 2 + (y - cy) ** 2 < r * r) {
          active = false;
          continue;
        }
        if (active) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        active = true;
      }
      const routeColor = i % 3 === 0 ? '#fd82df' : i % 3 === 1 ? '#ffb46d' : '#ff4995';
      stroke(
        hologram ? (lit ? '#9ffaffaf' : '#46e9ff69') : routeColor + (lit ? 'dc' : 'b8'),
        lit ? 1.5 : hologram ? 0.86 : 1.03,
      );
      const [x, y, z] = project(path[step]!);
      if (z < 0 && (x - cx) ** 2 + (y - cy) ** 2 < r * r) continue;
      glow(x, y, hologram ? 6 : 9, hologram ? (lit ? '#afffff' : '#3bd5ffaa') : routeColor);
      circle(x, y, 1.45, '#efffff');
    }
    if (!hologram) {
      const fade = ctx.createLinearGradient(0, 0, 0, Math.max(20, r * 0.16));
      fade.addColorStop(0, '#090719');
      fade.addColorStop(1, '#09071900');
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, width, Math.max(20, r * 0.16));
    }
    sites.forEach((v, i) => {
      const [x, y, z] = project(v);
      if (z < 0) return;
      const focus = i === selected;
      glow(x, y, focus ? 21 : 8, hologram ? (focus ? '#ffffff' : '#24f8ffbd') : focus ? '#ffcc66' : '#ff68bc');
      circle(x, y, focus ? 3.6 : 1.9, '#f2ffff');
      if (!focus) return;
      const pulse = (t * 0.64) % 1;
      ctx.beginPath();
      ctx.arc(x, y, 9 + 16 * pulse, 0, tau);
      stroke((hologram ? 'rgba(156,255,255,' : 'rgba(255,202,100,') + (1 - pulse) * 0.82 + ')');
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, tau);
      stroke('#fff', 1.2);
      if (lit && scan > 2.8) {
        const s = 16 + Math.max(0, 3.8 - scan) * 20;
        ctx.strokeStyle = '#fff';
        ctx.strokeRect(x - s, y - s, s * 2, s * 2);
      }
      const dir = x > cx + r * 0.45 ? -1 : 1,
        dy = y < cy - r * 0.46 ? 1 : -1;
      const lx = x + dir * 22,
        ly = y + dy * 27;
      ctx.beginPath();
      ctx.moveTo(x + dir * 7, y + dy * 7);
      ctx.lineTo(lx, ly);
      ctx.lineTo(lx + dir * 12, ly);
      stroke('#c6ffff');
      const mark = compact || mobile ? 11 : 13;
      ctx.font = 'bold ' + mark + 'px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const len = ctx.measureText(tags[i]!).width + 14;
      const tx = Math.max(len / 2 + 2, Math.min(width - len / 2 - 2, lx + dir * (len / 2 + 12)));
      ctx.fillStyle = hologram ? '#051d2ce0' : '#271333f2';
      ctx.fillRect(tx - len / 2, ly - 10, len, 20);
      ctx.fillStyle = hologram ? '#affcff' : '#ffdf8b';
      ctx.fillText(tags[i]!, tx, ly);
    });
    if (rate && waveform && (lastReadout < 0 || t - lastReadout > 0.32)) {
      lastReadout = t;
      const base =
        Number(root.querySelector<HTMLElement>('[data-cyber-node][aria-pressed=true]')?.dataset.rate) || 1696;
      const value = (u: number) =>
        Math.sin(u * 0.7) * 0.37 + Math.cos(u * 2.9) * 0.31 + Math.sin(u * 6.8) * 0.25 + Math.sin(u * 12.5) * 0.14;
      rate.textContent = (base + value(t) * 32).toFixed(1);
      waveform.setAttribute(
        'd',
        Array.from(
          { length: 64 },
          (_, j) =>
            (j ? 'L' : 'M') + ((j * 210) / 63).toFixed(1) + ' ' + (24 - 21 * value(t + (j - 63) * 0.143)).toFixed(1),
        ).join(' '),
      );
    }
  }

  function tick(now: number) {
    frame = 0;
    if (disposed) return;
    if (!last) last = now;
    const dt = Math.min((now - last) / 1000, 0.08);
    if (now - last >= 1000 / 30 - 1) {
      time += dt;
      last = now;
      if (!drag) {
        const follow = 1 - Math.exp(-dt * 6.4);
        yaw += (target.yaw - yaw) * follow;
        tilt += (target.tilt - tilt) * follow;
      }
      draw(time);
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    if (disposed) return;
    const running = !document.hidden && visible && root.dataset.paused !== 'true' && !reduced.matches && !paused;
    targetCanvas.dataset.motionState = running ? 'running' : 'paused';
    if (running) frame = requestAnimationFrame(tick);
    else {
      yaw = target.yaw;
      tilt = target.tilt;
      draw(time);
    }
  }
  function resize() {
    const rect = holder.getBoundingClientRect();
    width = holder.clientWidth || rect.width;
    height = holder.clientHeight || rect.height;
    dpr = Math.min(devicePixelRatio || 1, 2);
    targetCanvas.width = Math.max(1, Math.round(width * dpr));
    targetCanvas.height = Math.max(1, Math.round(height * dpr));
    draw(time);
  }
  function recenter() {
    target = view(selected);
    target.yaw += Math.round((yaw - target.yaw) / tau) * tau;
    if (reduced.matches || paused) {
      yaw = target.yaw;
      tilt = target.tilt;
    }
    lastReadout = -1;
    draw(time);
  }
  function startScan() {
    scanAt = performance.now() / 1000;
    recenter();
  }
  function click(event: Event) {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!button) return;
    if (button.hasAttribute('data-cyber-motion-toggle')) {
      paused = !paused;
      root.dataset.cyberPaused = String(paused);
      button.setAttribute('aria-pressed', String(paused));
      button.setAttribute(
        'aria-label',
        english ? (paused ? 'Resume projection' : 'Pause projection') : paused ? '继续动态投影' : '暂停动态投影',
      );
      sync();
    } else if (button.hasAttribute('data-cyber-node') || button.hasAttribute('data-nx-reset')) {
      selected =
        Number(root.querySelector<HTMLElement>('[data-cyber-node][aria-pressed=true]')?.dataset.cyberNode) || 0;
      recenter();
    }
  }
  function down(event: PointerEvent) {
    if (event.target !== canvas || !event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw, tilt };
    holder.setPointerCapture(event.pointerId);
  }
  function pointer(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    const rect = holder.getBoundingClientRect();
    yaw = target.yaw = drag.yaw + ((event.clientX - drag.x) * 5) / Math.max(1, rect.width);
    tilt = target.tilt = Math.max(
      -1.25,
      Math.min(1.25, drag.tilt + ((event.clientY - drag.y) * 3) / Math.max(1, rect.height)),
    );
    draw(time);
  }
  function up() {
    drag = undefined;
  }
  const observer = new ResizeObserver(resize);
  observer.observe(holder);
  const intersection = new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? true;
    sync();
  });
  intersection.observe(holder);
  const state = new MutationObserver(sync);
  state.observe(root, { attributes: true, attributeFilter: ['data-paused', 'data-effect'] });
  root.addEventListener('click', click);
  root.addEventListener('nexus-view', resize);
  root.addEventListener('nexus-scan', startScan);
  holder.addEventListener('pointerdown', down);
  holder.addEventListener('pointermove', pointer);
  holder.addEventListener('lostpointercapture', up);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  resize();
  sync();
  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    intersection.disconnect();
    state.disconnect();
    root.removeEventListener('click', click);
    root.removeEventListener('nexus-view', resize);
    root.removeEventListener('nexus-scan', startScan);
    holder.removeEventListener('pointerdown', down);
    holder.removeEventListener('pointermove', pointer);
    holder.removeEventListener('lostpointercapture', up);
    document.removeEventListener('visibilitychange', sync);
    reduced.removeEventListener('change', sync);
  };
}
