import * as THREE from 'three';

/* ==================================================================
   Akhil Rajan — portfolio scene
   An RViz-style map: obstacle blocks on a metric grid with a costmap
   under them. A small wheeled robot with a spinning LiDAR drives a
   planned route between the blocks as you scroll, casting a live laser
   scan. Its pose covariance grows while it dead-reckons and collapses
   at each waypoint. Each section's block lifts; Experience and Projects
   slide out one slab per role / project group.
================================================================== */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const mqReduce = matchMedia('(prefers-reduced-motion: reduce)');
let reduce = mqReduce.matches;
mqReduce.addEventListener('change', (e) => { reduce = e.matches; });
const mqNarrow = matchMedia('(max-width: 900px)');

/* ------------------------------------------------------------------
   Page UI that works with or without WebGL
------------------------------------------------------------------- */
const sections = $$('.chapter');
const navLinks = $$('.topbar__nav a[data-nav]');
const page = { active: 'hero', sub: -1, scrollY: 0, vh: innerHeight };
let fieldPreview = -1;                 // field card under the pointer / keyboard focus
const fieldPick = { idx: -1, t: 0 };   // field card just clicked (seconds left)

function readScroll() {
  page.scrollY = scrollY;
  page.vh = innerHeight;
  const mid = page.vh * 0.5;
  let active = 'hero';
  let sub = -1;
  for (const s of sections) {
    const r = s.getBoundingClientRect();
    if (r.top <= mid && r.bottom > mid) {
      active = s.dataset.block;
      for (const el of s.querySelectorAll('[data-sub]')) {
        if (el.getBoundingClientRect().top <= mid + 40) sub = +el.dataset.sub;
      }
      if (sub < 0 && s.querySelector('[data-sub]')) sub = 0;
    }
  }
  if (active !== page.active) {
    navLinks.forEach((a) => a.setAttribute('aria-current', a.dataset.nav === active ? 'true' : 'false'));
  }
  page.active = active;
  page.sub = sub;
  document.body.classList.toggle('past-hero', page.scrollY > page.vh * 0.5);
}
addEventListener('scroll', readScroll, { passive: true });
addEventListener('resize', readScroll);
readScroll();

// Lightbox
(() => {
  const dlg = $('#lightbox');
  if (!dlg) return;
  const img = dlg.querySelector('img');
  let opener = null;
  $$('.shot').forEach((b) => b.addEventListener('click', () => {
    opener = b;
    const src = b.querySelector('img');
    img.src = b.dataset.full;
    img.alt = src ? src.alt : '';
    dlg.showModal();
  }));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => opener && opener.focus());
})();

// Email: mailto opens nothing when no mail app is set up, so every email
// control also copies the address and says so.
(() => {
  const addr = 'v.akhilrajan@gmail.com';
  const status = $('.copy-status');
  let timer = 0;
  async function copy() {
    let ok = false;
    try { await navigator.clipboard.writeText(addr); ok = true; } catch {
      const sel = getSelection(), r = document.createRange(), el = $('#mail-addr');
      if (el) { r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r); ok = document.execCommand('copy'); }
    }
    if (status) {
      status.textContent = ok ? 'Address copied' : 'Select the address to copy it';
      clearTimeout(timer); timer = setTimeout(() => { status.textContent = ''; }, 3500);
    }
  }
  $$('[data-copy-email]').forEach((el) => el.addEventListener('click', copy)); // the link still opens the mail app
})();

// Mission select: a card sets the robot's nav goal for that field, then
// scrolls there; the card of the field in view stays marked.
(() => {
  const cards = $$('.mission');
  if (!cards.length) return;
  cards.forEach((c) => {
    const i = +c.dataset.mission;
    c.addEventListener('click', () => {
      fieldPick.idx = i; fieldPick.t = 1.8; fieldPreview = -1;
      dispatchEvent(new CustomEvent('mission', { detail: i }));
    });
    // hover or keyboard focus previews that field's slab as a glassy ghost
    c.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') fieldPreview = i; });
    c.addEventListener('pointerleave', () => { if (fieldPreview === i) fieldPreview = -1; });
    c.addEventListener('focus', () => { fieldPreview = i; });
    c.addEventListener('blur', () => { if (fieldPreview === i) fieldPreview = -1; });
  });
  let last = -2;
  const mark = () => {
    const idx = page.active === 'projects' ? page.sub : -1;
    if (idx === last) return;
    last = idx;
    cards.forEach((c) => {
      const on = +c.dataset.mission === idx;
      c.classList.toggle('is-active', on);
      if (on) c.setAttribute('aria-current', 'location'); else c.removeAttribute('aria-current');
    });
  };
  addEventListener('scroll', mark, { passive: true });
  mark();
})();

/* ------------------------------------------------------------------
   WebGL scene
------------------------------------------------------------------- */
const canvas = $('#scene');
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
} catch (err) {
  renderer = null;
}
if (!renderer) {
  document.documentElement.classList.add('no-webgl');
  canvas?.remove();
} else {
  initScene();
}

function initScene() {
  const COL = {
    edge: new THREE.Color('#9aa5b1'),
    signal: new THREE.Color('#f5b300'),
    scan: new THREE.Color('#3ee08a'),
    plan: new THREE.Color('#4f9dff'),
    cost: new THREE.Color('#2fd3e6'),
    lethal: new THREE.Color('#d95fe8'),
    sideX: new THREE.Color('#3d444c'),
    sideZ: new THREE.Color('#31373e'),
    top: new THREE.Color('#4e5761'),
    hidden: new THREE.Color('#1d2125'),
    hot: new THREE.Color('#6a7784'),
  };

  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x23272b, 34, 66);
  const camera = new THREE.PerspectiveCamera(28, innerWidth / innerHeight, 0.1, 200);

  /* ---------- layout ---------- */
  const CELL = 3.1, FOOT = 2.15, HALF = FOOT / 2, GAP = 0.07;
  const DEFS = [
    { key: 'about',      cx: -1, cz: 0,  h: 2.5, n: 3, out: [1, 0, 0] },
    { key: 'experience', cx: 0,  cz: -1, h: 3.6, n: 5, out: [0, 0, 1], reverse: true },
    { key: 'projects',   cx: 1,  cz: 0,  h: 3.7, n: 5, out: [0, 0, 1], reverse: true }, // slides toward the viewer
    { key: 'toolkit',    cx: 0,  cz: 1,  h: 1.9, n: 3, out: [0, 0, -1] },
  ];
  const FILLERS = [
    { cx: -1, cz: -1, h: 1.6 }, { cx: 1, cz: -1, h: 2.2 }, { cx: -1, cz: 1, h: 1.1 }, { cx: 1, cz: 1, h: 0.8 },
    { cx: -2, cz: 0, h: 0.55, dim: true }, { cx: 2, cz: -1, h: 0.9, dim: true }, { cx: 0, cz: -2, h: 0.7, dim: true },
    { cx: -1, cz: -2, h: 0.4, dim: true }, { cx: 2, cz: 1, h: 0.45, dim: true }, { cx: -2, cz: 1, h: 0.35, dim: true },
    { cx: 2, cz: 0, h: 0.6, dim: true }, { cx: 1, cz: -2, h: 0.5, dim: true },
  ];
  const boxes2D = [...DEFS, ...FILLERS].map((d) => ({ x: d.cx * CELL, z: d.cz * CELL }));

  /* ---------- floor: metric grid + costmap ---------- */
  const grid = new THREE.GridHelper(32, 32, 0x5b636c, 0x3a4047);
  grid.material.transparent = true;
  grid.material.opacity = 0.55;
  scene.add(grid);

  const EXT = 15;
  {
    const S = 512;
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d');
    const img = g.createImageData(S, S);
    const INSCRIBED = 0.22, INFL = 1.15;
    for (let py = 0; py < S; py++) {
      for (let px = 0; px < S; px++) {
        const wx = (px / S) * 2 * EXT - EXT;
        const wz = (py / S) * 2 * EXT - EXT;
        let d = Infinity;
        for (const b of boxes2D) {
          const dx = Math.max(Math.abs(wx - b.x) - HALF, 0);
          const dz = Math.max(Math.abs(wz - b.z) - HALF, 0);
          const inside = Math.abs(wx - b.x) <= HALF && Math.abs(wz - b.z) <= HALF;
          d = Math.min(d, inside ? 0 : Math.hypot(dx, dz));
        }
        const i = (py * S + px) * 4;
        let c = null, a = 0;
        if (d <= INSCRIBED) { c = COL.lethal; a = d === 0 ? 0.3 : 0.26; }
        else if (d < INFL) {
          const k = 1 - (d - INSCRIBED) / (INFL - INSCRIBED);
          c = COL.cost; a = 0.24 * k * k;
        }
        if (c) {
          img.data[i] = c.r * 255; img.data[i + 1] = c.g * 255; img.data[i + 2] = c.b * 255; img.data[i + 3] = a * 255;
        }
      }
    }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const costmap = new THREE.Mesh(
      new THREE.PlaneGeometry(EXT * 2, EXT * 2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    costmap.rotation.x = -Math.PI / 2;
    costmap.position.y = 0.004;
    scene.add(costmap);
  }

  /* ---------- obstacle blocks made of slabs ---------- */
  const stripeCanvas = document.createElement('canvas');
  stripeCanvas.width = 4; stripeCanvas.height = 64;
  {
    const g = stripeCanvas.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 0, 64);
    grd.addColorStop(0, '#ffffff'); grd.addColorStop(1, '#d4d9de');
    g.fillStyle = grd; g.fillRect(0, 0, 4, 64);
    g.fillStyle = 'rgba(255,255,255,0.5)';
    for (let y = 0; y < 64; y += 8) g.fillRect(0, y, 4, 1);
  }
  function stripeTex(repeatY) {
    const t = new THREE.CanvasTexture(stripeCanvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1, repeatY);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  const blocks = [];
  const allBlocks = [];
  const pickables = [];

  function makeSlab(h, dim) {
    const geo = new THREE.BoxGeometry(FOOT, h, FOOT);
    const rep = Math.max(1, h * 2.4);
    const f = dim ? 0.72 : 1;
    const mX = new THREE.MeshBasicMaterial({ color: COL.sideX.clone().multiplyScalar(f), map: stripeTex(rep) });
    const mZ = new THREE.MeshBasicMaterial({ color: COL.sideZ.clone().multiplyScalar(f), map: stripeTex(rep) });
    const mT = new THREE.MeshBasicMaterial({ color: COL.top.clone().multiplyScalar(f) });
    const mH = new THREE.MeshBasicMaterial({ color: COL.hidden });
    [mX, mZ, mT, mH].forEach((m) => { m.transparent = true; });
    const mesh = new THREE.Mesh(geo, [mX, mH, mT, mH, mZ, mH]);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: COL.edge.clone(), transparent: true, opacity: dim ? 0.35 : 0.9 })
    );
    const g = new THREE.Group();
    g.add(mesh, edges);
    return { group: g, mesh, edges, mats: { mX, mZ, mT, mH }, base: { x: mX.color.clone(), z: mZ.color.clone(), t: mT.color.clone() }, glow: 0, slide: 0, restY: h / 2 };
  }

  for (const d of DEFS) {
    const root = new THREE.Group();
    root.position.set(d.cx * CELL, 0, d.cz * CELL);
    const scaler = new THREE.Group();
    root.add(scaler);
    const sh = (d.h - GAP * (d.n - 1)) / d.n;
    const slabs = [];
    for (let i = 0; i < d.n; i++) {
      const s = makeSlab(sh, false);
      s.restY = i * (sh + GAP) + sh / 2;
      s.group.position.y = s.restY;
      s.mesh.userData.key = d.key;
      pickables.push(s.mesh);
      scaler.add(s.group);
      slabs.push(s);
    }
    if (d.reverse) slabs.reverse(); // sub 0 = top slab (latest role / first group)
    scene.add(root);
    const b = { ...d, root, scaler, slabs, lift: 0, out: new THREE.Vector3(...d.out) };
    blocks.push(b);
    allBlocks.push(b);
  }
  for (const f of FILLERS) {
    const root = new THREE.Group();
    root.position.set(f.cx * CELL, 0, f.cz * CELL);
    const scaler = new THREE.Group();
    const s = makeSlab(f.h, f.dim);
    s.group.position.y = f.h / 2;
    scaler.add(s.group);
    root.add(scaler);
    scene.add(root);
    allBlocks.push({ root, scaler, slabs: [s], filler: true, dim: f.dim, h: f.h });
  }
  const blockByKey = Object.fromEntries(blocks.map((b) => [b.key, b]));

  /* ---------- slab faces carry the content ----------
     Each Experience slab shows that role's logo, name and colour; each
     Projects slab shows its field's icon and colour. Faces stay dim until
     their slab is the one being read (or previewed from a field card). */
  // role colours: Caterpillar yellow, MDOT red, UMD research mild orange, Robocon teal, IIT white
  const BRAND_FALLBACK = { caterpillar: '#ffcd11', mdot: '#d7263d', umd: '#f2a65a', robocon: '#2bb5a8', iit: '#f2f4f6' };
  function brandFromLogo(img, fallback) {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 40;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 40, 40);
      const d = g.getImageData(0, 0, 40, 40).data, bins = new Map();
      for (let k = 0; k < d.length; k += 4) {
        if (d[k + 3] < 128) continue;
        const col = new THREE.Color(d[k] / 255, d[k + 1] / 255, d[k + 2] / 255), hsl = {};
        col.getHSL(hsl);
        if (hsl.s < 0.45 || hsl.l < 0.22 || hsl.l > 0.82) continue; // skip greys, black ink, white paper
        const key = Math.round(hsl.h * 24);
        const bin = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
        bin.n++; bin.r += col.r; bin.g += col.g; bin.b += col.b; bins.set(key, bin);
      }
      let best = null;
      for (const bin of bins.values()) if (!best || bin.n > best.n) best = bin;
      if (best && best.n > 12) return new THREE.Color(best.r / best.n, best.g / best.n, best.b / best.n);
    } catch { /* tainted or not decoded: use the fallback */ }
    return new THREE.Color(fallback);
  }
  function makeDecal(spec) {
    const W = 512, H = 160, cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    let pic = null;
    const paint = () => {
      const col = '#' + spec.color.getHexString();
      // quiet face: the slab's own grey, one faded mark, a hairline in its colour
      g.fillStyle = '#3c434b'; g.fillRect(0, 0, W, H);
      g.fillStyle = 'rgba(255,255,255,0.045)';
      for (let y = 8; y < H; y += 12) g.fillRect(0, y, W, 1);
      g.globalAlpha = 0.5; g.fillStyle = col; g.fillRect(0, H - 4, W, 4);
      const L = 78, lx = (W - L) / 2, ly = (H - L) / 2 - 2;
      if (!spec.icon) {
        g.globalAlpha = 0.32; g.fillStyle = '#f2f4f6';
        g.beginPath(); g.roundRect(lx, ly, L, L, 10); g.fill();
      }
      if (pic) {
        g.globalAlpha = spec.icon ? 0.55 : 0.5;
        const pad = spec.icon ? 4 : 9, bw = L - pad * 2, k = Math.min(bw / pic.width, bw / pic.height);
        g.drawImage(pic, lx + (L - pic.width * k) / 2, ly + (L - pic.height * k) / 2, pic.width * k, pic.height * k);
      }
      g.globalAlpha = 1;
      tex.needsUpdate = true;
    };
    if (spec.src) {
      const im = new Image();
      im.onload = () => { pic = im; if (spec.sample) spec.color.copy(brandFromLogo(im, spec.fallback)); paint(); };
      im.src = spec.src;
    }
    paint();
    document.fonts && document.fonts.ready.then(paint);
    return tex;
  }
  function dressSlab(s, spec) {
    const tex = makeDecal(spec);
    s.mats.mX.map = tex; s.mats.mZ.map = tex;
    s.mats.mX.needsUpdate = s.mats.mZ.needsUpdate = true;
    s.decal = true; s.brand = spec.color; s.ghost = 0; s.pick = 0;
  }
  $$('#experience .role[data-sub]').forEach((el) => {
    const i = +el.dataset.sub, s = blockByKey.experience.slabs[i];
    const logo = el.querySelector('img.role__logo');
    if (!s) return;
    const src = logo ? logo.getAttribute('src') : null;
    const k = src && Object.keys(BRAND_FALLBACK).find((n) => src.includes(n));
    const meta = (el.querySelector('.role__meta')?.textContent || '').replace(/\s+/g, ' ').trim();
    dressSlab(s, {
      title: el.querySelector('h3').textContent.replace(/\s+/g, ' ').trim(),
      meta: meta.split('/').pop().trim(),
      src, sample: false, fallback: BRAND_FALLBACK[k] || '#9aa5b1',
      color: new THREE.Color(BRAND_FALLBACK[k] || '#9aa5b1'),
    });
  });
  $$('.mission[data-mission]').forEach((el) => {
    const i = +el.dataset.mission, s = blockByKey.projects.slabs[i];
    if (!s) return;
    const color = new THREE.Color(getComputedStyle(el).getPropertyValue('--c').trim() || '#4f9dff');
    const use = el.querySelector('.mission__ill use');
    const sym = use && document.querySelector(use.getAttribute('href'));
    const svg = sym ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${sym.getAttribute('viewBox')}" fill="none" stroke="#${color.getHexString()}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">${sym.innerHTML}</svg>` : null;
    dressSlab(s, {
      title: el.querySelector('.mission__title').textContent.trim(),
      meta: el.querySelector('.mission__count').firstChild.textContent.trim(),
      src: svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : null,
      icon: true, color,
    });
  });

  /* ---------- route ---------- */
  const S = CELL / 2;
  const WP = [[8.5, S], [-S, S], [-S, 0], [-S, -S], [0, -S], [3 * S, -S], [3 * S, -0.9], [3 * S, S], [0, S], [0, 0]];
  const STOP_WP = { about: 2, experience: 4, projects: 6, toolkit: 8, contact: 9 };
  const path = new THREE.CurvePath();
  for (let i = 0; i < WP.length - 1; i++) {
    path.add(new THREE.LineCurve3(new THREE.Vector3(WP[i][0], 0.03, WP[i][1]), new THREE.Vector3(WP[i + 1][0], 0.03, WP[i + 1][1])));
  }
  const N = 900;
  const pts = path.getSpacedPoints(N);
  const totalLen = path.getLength();
  const stopU = {};
  // a stop's place on the route is the arc length up to its own waypoint.
  // (Searching for the nearest route point broke when the route crosses a stop
  // earlier on: Toolkit's corner is also on the entry leg, so the robot drove
  // all the way back to the start to reach it.)
  const lens = path.getCurveLengths();
  for (const [k, wi] of Object.entries(STOP_WP)) stopU[k] = (wi === 0 ? 0 : lens[wi - 1]) / totalLen;
  const fixes = Object.values(stopU);

  const planned = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineDashedMaterial({ color: COL.plan, dashSize: 0.18, gapSize: 0.12, transparent: true, opacity: 0.85 })
  );
  planned.computeLineDistances();
  scene.add(planned);
  const trailGeo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => p.clone().setY(0.045)));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: COL.signal }));
  trailGeo.setDrawRange(0, 1);
  scene.add(trail);

  // goal at the end of the route (contact): a quiet nav-goal marker on the floor,
  // a thin ring with a centre dot and a slow ripple, instead of a big arrow
  const goal = new THREE.Group();
  {
    const flat = (geo, op) => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: COL.plan, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.y = 0.025; goal.add(m); return m;
    };
    const ring = flat(new THREE.RingGeometry(0.34, 0.37, 48), 0.75);
    flat(new THREE.CircleGeometry(0.07, 20), 0.9);
    const ripple = flat(new THREE.RingGeometry(0.34, 0.355, 48), 0.5);
    for (let k = 0; k < 4; k++) { // four short ticks, like a target reticle
      const tk = flat(new THREE.PlaneGeometry(0.025, 0.12), 0.75);
      const a = k * Math.PI / 2;
      tk.position.set(Math.sin(a) * 0.47, 0.025, Math.cos(a) * 0.47);
      tk.rotation.z = a;
    }
    goal.userData = { ring, ripple };
  }
  goal.position.set(WP[WP.length - 1][0], 0, WP[WP.length - 1][1]);
  scene.add(goal);

  /* ---------- mission planner (projects) ----------
     Each project field has an inspection pose around the projects block.
     Picking a field runs A* on an occupancy grid: the expanded cells light
     up as a wavefront, the found path is drawn, then the robot drives it. */
  const PB = DEFS.find((d) => d.key === 'projects');
  const PX = PB.cx * CELL, PZ = PB.cz * CELL, AISLE = CELL / 2;
  // inspection poses along the east aisle, the side that faces the camera,
  // so the robot never parks behind the block whose labels it is reading
  const MISSION_GOALS = [
    [PX + AISLE, PZ - 0.9],  // planning
    [PX + AISLE, PZ - 0.3],  // perception
    [PX + AISLE, PZ + 0.3],  // ML
    [PX + AISLE, PZ + 0.9],  // XR
    [PX + AISLE, PZ + AISLE], // controls: south-east corner
  ];
  const PG = 0.2, PN = Math.round((2 * EXT) / PG);
  const occ = new Uint8Array(PN * PN);
  const CLEAR = HALF + 0.22; // leaves a ~0.5 m lane in each aisle
  for (let j = 0; j < PN; j++) for (let i = 0; i < PN; i++) {
    const wx = -EXT + (i + 0.5) * PG, wz = -EXT + (j + 0.5) * PG;
    for (const b of boxes2D) if (Math.abs(wx - b.x) < CLEAR && Math.abs(wz - b.z) < CLEAR) { occ[j * PN + i] = 1; break; }
  }
  const toCell = (x, z) => {
    const i = Math.min(PN - 1, Math.max(0, Math.floor((x + EXT) / PG)));
    const j = Math.min(PN - 1, Math.max(0, Math.floor((z + EXT) / PG)));
    return j * PN + i;
  };
  const cellX = (c) => -EXT + ((c % PN) + 0.5) * PG;
  const cellZ = (c) => -EXT + (Math.floor(c / PN) + 0.5) * PG;
  function lineFree(ax, az, bx, bz) {
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / (PG * 0.5));
    for (let k = 0; k <= n; k++) if (occ[toCell(ax + (bx - ax) * k / n, az + (bz - az) * k / n)]) return false;
    return true;
  }
  function astar(sx, sz, gx, gz) {
    const start = toCell(sx, sz), goalC = toCell(gx, gz);
    const g = new Float32Array(PN * PN).fill(Infinity), from = new Int32Array(PN * PN).fill(-1);
    const closed = new Uint8Array(PN * PN), order = [];
    const heap = []; // [f, cell] binary min-heap
    const push = (f, c) => { heap.push([f, c]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    const h = (c) => { const dx = Math.abs((c % PN) - (goalC % PN)), dz = Math.abs(Math.floor(c / PN) - Math.floor(goalC / PN)); return (dx + dz + (Math.SQRT2 - 2) * Math.min(dx, dz)) * 0.8; }; // under-weighted so the search fans out visibly
    g[start] = 0; push(h(start), start);
    while (heap.length) {
      const [, c] = pop();
      if (closed[c]) continue;
      closed[c] = 1; order.push(c);
      if (c === goalC) break;
      const ci = c % PN, cj = Math.floor(c / PN);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= PN || nj >= PN) continue;
        const n = nj * PN + ni;
        if (closed[n] || (occ[n] && n !== goalC)) continue;
        if (di && dj && (occ[cj * PN + ni] || occ[nj * PN + ci])) continue; // no corner cutting
        const ng = g[c] + (di && dj ? Math.SQRT2 : 1);
        if (ng < g[n]) { g[n] = ng; from[n] = c; push(ng + h(n), n); }
      }
    }
    if (from[goalC] < 0 && goalC !== start) return null;
    const raw = [];
    for (let c = goalC; c >= 0; c = from[c]) raw.unshift([cellX(c), cellZ(c)]);
    raw[0] = [sx, sz]; raw[raw.length - 1] = [gx, gz];
    const pts = [raw[0]]; // string-pull to the fewest straight legs
    let a = 0;
    while (a < raw.length - 1) {
      let b = raw.length - 1;
      while (b > a + 1 && !lineFree(raw[a][0], raw[a][1], raw[b][0], raw[b][1])) b--;
      pts.push(raw[b]); a = b;
    }
    return { order, pts };
  }

  const waveCv = document.createElement('canvas');
  waveCv.width = waveCv.height = PN;
  const waveG = waveCv.getContext('2d');
  const waveImg = waveG.createImageData(PN, PN);
  const waveTex = new THREE.CanvasTexture(waveCv);
  waveTex.magFilter = THREE.NearestFilter; waveTex.colorSpace = THREE.SRGBColorSpace;
  const wave = new THREE.Mesh(new THREE.PlaneGeometry(EXT * 2, EXT * 2), new THREE.MeshBasicMaterial({ map: waveTex, transparent: true, depthWrite: false }));
  wave.rotation.x = -Math.PI / 2; wave.position.y = 0.008;
  scene.add(wave);
  const missionLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: COL.plan, transparent: true, opacity: 0 }));
  scene.add(missionLine);
  const mission = { idx: -1, plan: null, reveal: 0, drawn: 0, drive: 0, legLen: [], total: 0, pos: new THREE.Vector3(), w: 0, age: 0, want: -1, wantT: 0 };
  const PLAN_RGB = [COL.plan.r * 255, COL.plan.g * 255, COL.plan.b * 255].map(Math.round);
  function startMission(idx, from) {
    const [gx, gz] = MISSION_GOALS[idx];
    const plan = astar(from.x, from.z, gx, gz);
    if (!plan) return;
    Object.assign(mission, { idx, plan, reveal: 0, drawn: 0, drive: 0, age: 0 });
    mission.legLen = []; mission.total = 0;
    for (let k = 1; k < plan.pts.length; k++) {
      const L = Math.hypot(plan.pts[k][0] - plan.pts[k - 1][0], plan.pts[k][1] - plan.pts[k - 1][1]);
      mission.legLen.push(L); mission.total += L;
    }
    waveImg.data.fill(0);
    missionLine.geometry.dispose();
    missionLine.geometry = new THREE.BufferGeometry().setFromPoints(plan.pts.map(([x, z]) => new THREE.Vector3(x, 0.05, z)));
  }
  function missionPoint(d, out) {
    const P = mission.plan.pts;
    for (let k = 0; k < mission.legLen.length; k++) {
      if (d <= mission.legLen[k] || k === mission.legLen.length - 1) {
        const f = Math.min(1, d / (mission.legLen[k] || 1));
        return out.set(P[k][0] + (P[k + 1][0] - P[k][0]) * f, 0, P[k][1] + (P[k + 1][1] - P[k][1]) * f);
      }
      d -= mission.legLen[k];
    }
    return out.set(P[P.length - 1][0], 0, P[P.length - 1][1]);
  }
  function stepMission(dt, inProj, sub, routeP) {
    // hand over from the route only once the robot has reached the projects stop
    if (mission.w < 0.01 || (inProj && mission.idx < 0)) mission.pos.copy(routeP); // ride along with the route until a plan exists
    if (mission.lockT > 0) { mission.lockT -= dt; if (inProj) sub = mission.lock; }
    if (inProj && sub !== mission.want) { mission.want = sub; mission.wantT = 0; }
    mission.wantT += dt;
    if (inProj && sub >= 0 && sub !== mission.idx && mission.wantT > 0.25) { mission.pos.copy(robot.position); startMission(sub, mission.pos); }
    if (!inProj) mission.idx = -1;
    mission.w += ((inProj ? 1 : 0) - mission.w) * damp(4, dt);
    if (!mission.plan) return;
    mission.age += dt;
    const P = mission.plan;
    if (mission.reveal < 1) {
      mission.reveal = reduce ? 1 : Math.min(1, mission.reveal + dt / 0.75);
      const upto = Math.floor(P.order.length * mission.reveal);
      const d = waveImg.data;
      for (let k = mission.drawn; k < upto; k++) {
        const c = P.order[k], cy = Math.floor(c / PN), q = (cy * PN + (c % PN)) * 4;
        d[q] = PLAN_RGB[0]; d[q + 1] = PLAN_RGB[1]; d[q + 2] = PLAN_RGB[2]; d[q + 3] = 70;
      }
      mission.drawn = upto;
      waveG.putImageData(waveImg, 0, 0);
      waveTex.needsUpdate = true;
      mission.age = 0;
    } else if (mission.idx >= 0) {
      mission.drive = reduce ? mission.total : Math.min(mission.total, mission.drive + dt * 2.4);
      missionPoint(mission.drive, mission.pos);
    }
    const live = mission.idx >= 0 ? 1 : 0;
    wave.material.opacity = live * Math.max(0, 1 - Math.max(0, mission.age - 0.6) / 1.2);
    missionLine.material.opacity = live * (mission.reveal >= 1 ? 0.9 : 0) * (mission.drive >= mission.total ? Math.max(0.25, 1 - mission.age * 0.3) : 1);
  }
  // cards ask for a field directly, so the robot doesn't replan for every group scrolled past
  addEventListener('mission', (e) => { mission.lock = e.detail; mission.lockT = 1.6; });

  /* ---------- mobile robot ---------- */
  const robot = new THREE.Group();
  const wheels = [];
  let lidarHead;
  {
    const yellow = new THREE.MeshBasicMaterial({ color: COL.signal });
    const dark = new THREE.MeshBasicMaterial({ color: 0x24282c });
    const tyre = new THREE.MeshBasicMaterial({ color: 0x121417 });
    const outline = new THREE.LineBasicMaterial({ color: 0x1b1400 });

    const chassisGeo = new THREE.BoxGeometry(0.42, 0.14, 0.56);
    const chassis = new THREE.Mesh(chassisGeo, yellow);
    chassis.position.y = 0.14;
    const chassisEdges = new THREE.LineSegments(new THREE.EdgesGeometry(chassisGeo), outline);
    chassisEdges.position.copy(chassis.position);

    const deck = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.025, 0.42), dark);
    deck.position.y = 0.222;

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.06, 10), dark);
    mast.position.set(0, 0.26, 0.1);
    lidarHead = new THREE.Group();
    const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.07, 18), dark);
    const window_ = new THREE.Mesh(new THREE.CylinderGeometry(0.077, 0.077, 0.022, 18), new THREE.MeshBasicMaterial({ color: COL.scan }));
    const notch = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.075, 0.03), new THREE.MeshBasicMaterial({ color: 0xf2f2f0 }));
    notch.position.z = 0.07;
    lidarHead.add(puck, window_, notch);
    lidarHead.position.set(0, 0.325, 0.1);

    const light = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.01), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    light.position.set(0, 0.16, 0.285);

    robot.add(chassis, chassisEdges, deck, mast, lidarHead, light);

    const wheelGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.05, 16);
    for (const [x, z] of [[0.235, 0.17], [-0.235, 0.17], [0.235, -0.17], [-0.235, -0.17]]) {
      const w = new THREE.Group();
      const m = new THREE.Mesh(wheelGeo, tyre);
      m.rotation.z = Math.PI / 2;
      const hub = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.09, 0.012), dark);
      w.add(m, hub);
      w.position.set(x, 0.075, z);
      robot.add(w);
      wheels.push(w);
    }

    // base_link frame axes, ROS convention: x forward (red), y left (green), z up (blue)
    const axes = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0, 0.02, 0.62),
        new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0.45, 0.02, 0),
        new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0, 0.75, 0),
      ]),
      new THREE.LineBasicMaterial({ vertexColors: true })
    );
    axes.geometry.setAttribute('color', new THREE.Float32BufferAttribute([
      1, 0.25, 0.25, 1, 0.25, 0.25,
      0.3, 0.9, 0.4, 0.3, 0.9, 0.4,
      0.3, 0.55, 1, 0.3, 0.55, 1,
    ], 3));
    robot.add(axes);
  }
  robot.scale.setScalar(1.5);
  scene.add(robot);

  // pose covariance ellipse
  const ellipseRoot = new THREE.Group();
  const ellipseRing = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1, 72),
    new THREE.MeshBasicMaterial({ color: COL.signal, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false })
  );
  const ellipseFill = new THREE.Mesh(
    new THREE.CircleGeometry(1, 72),
    new THREE.MeshBasicMaterial({ color: COL.signal, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false })
  );
  for (const m of [ellipseRing, ellipseFill]) { m.rotation.x = -Math.PI / 2; m.position.y = 0.012; ellipseRoot.add(m); }
  scene.add(ellipseRoot);

  /* ---------- laser scan ---------- */
  const RAYS = 240, RANGE = 8, SCAN_Y = 0.48;
  const scanPos = new Float32Array(RAYS * 3);
  const scanGeo = new THREE.BufferGeometry();
  scanGeo.setAttribute('position', new THREE.BufferAttribute(scanPos, 3));
  const scanPts = new THREE.Points(scanGeo, new THREE.PointsMaterial({
    color: COL.scan, size: 3.5 * renderer.getPixelRatio(), sizeAttenuation: false, transparent: true, depthWrite: false,
  }));
  const fanPos = new Float32Array(RAYS * 6);
  const fanGeo = new THREE.BufferGeometry();
  fanGeo.setAttribute('position', new THREE.BufferAttribute(fanPos, 3));
  const fan = new THREE.LineSegments(fanGeo, new THREE.LineBasicMaterial({ color: COL.scan, transparent: true, opacity: 0.1, depthWrite: false }));
  scene.add(scanPts, fan);

  function castScan(ox, oz, yawOffset) {
    for (let r = 0; r < RAYS; r++) {
      const a = (r / RAYS) * Math.PI * 2 + yawOffset;
      const dx = Math.sin(a), dz = Math.cos(a);
      let tHit = RANGE;
      for (const b of boxes2D) {
        // slab test against the box footprint
        let t0 = -Infinity, t1 = Infinity;
        if (Math.abs(dx) < 1e-6) { if (Math.abs(ox - b.x) > HALF) continue; }
        else {
          let ta = (b.x - HALF - ox) / dx, tb = (b.x + HALF - ox) / dx;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        }
        if (Math.abs(dz) < 1e-6) { if (Math.abs(oz - b.z) > HALF) continue; }
        else {
          let ta = (b.z - HALF - oz) / dz, tb = (b.z + HALF - oz) / dz;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        }
        if (t1 >= t0 && t0 > 0 && t0 < tHit) tHit = t0;
      }
      const j = r * 3, k = r * 6;
      const hit = tHit < RANGE;
      const tDraw = hit ? tHit - 0.04 : tHit; // sit just in front of the face so it isn't z-fought
      const hx = ox + dx * tDraw, hz = oz + dz * tDraw;
      scanPos[j] = hx; scanPos[j + 1] = hit ? SCAN_Y : -50; scanPos[j + 2] = hz;
      fanPos[k] = ox; fanPos[k + 1] = SCAN_Y; fanPos[k + 2] = oz;
      fanPos[k + 3] = hx; fanPos[k + 4] = SCAN_Y; fanPos[k + 5] = hz;
    }
    scanGeo.attributes.position.needsUpdate = true;
    fanGeo.attributes.position.needsUpdate = true;
  }

  /* ---------- hero labels (RViz-style text markers) ---------- */
  const tags = $$('.tag').map((el) => ({ el, key: el.dataset.key, w: 0, h: 0 }));
  function measureTags() { tags.forEach((t) => { t.w = t.el.offsetWidth; t.h = t.el.offsetHeight; }); }
  document.fonts?.ready.then(measureTags);
  measureTags();

  let hovered = null, tagHover = null, canvasHover = null;
  tags.forEach((t) => {
    const on = () => { tagHover = t.key; };
    const off = () => { if (tagHover === t.key) tagHover = null; };
    t.el.addEventListener('pointerenter', on);
    t.el.addEventListener('pointerleave', off);
    t.el.addEventListener('focus', on);
    t.el.addEventListener('blur', off);
  });

  /* ---------- pointer: parallax + picking ---------- */
  const pointer = new THREE.Vector2(0, 0);
  const ndc = new THREE.Vector2();
  const ray = new THREE.Raycaster();
  let pointerOnCanvas = false;
  addEventListener('pointermove', (e) => {
    pointer.set(e.clientX / innerWidth - 0.5, e.clientY / innerHeight - 0.5);
    pointerOnCanvas = e.target === canvas;
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  }, { passive: true });
  canvas.addEventListener('pointerleave', () => { pointerOnCanvas = false; });
  canvas.addEventListener('click', () => {
    if (!canvasHover) return;
    document.getElementById(canvasHover)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  });

  /* ---------- 3D / map toggle ---------- */
  let mapTarget = 0;
  $$('.view-toggle button').forEach((btn) => btn.addEventListener('click', () => {
    mapTarget = btn.dataset.view === 'map' ? 1 : 0;
    $$('.view-toggle button').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
  }));

  /* ---------- scroll -> route progress ---------- */
  let keyframes = [[0, 0]];
  function buildKeyframes() {
    const vh = innerHeight;
    keyframes = [[0, 0]];
    for (const s of sections) {
      const u = stopU[s.dataset.block];
      const top = s.offsetTop;
      const bottom = top + s.offsetHeight;
      const arrive = Math.max(keyframes[keyframes.length - 1][0] + 1, top - vh * 0.5);
      const leave = Math.max(arrive + 1, bottom - vh * 0.95);
      keyframes.push([arrive, u], [leave, u]);
    }
  }
  function routeU(y) {
    if (y <= keyframes[0][0]) return keyframes[0][1];
    for (let i = 1; i < keyframes.length; i++) {
      const [y1, u1] = keyframes[i];
      if (y <= y1) {
        const [y0, u0] = keyframes[i - 1];
        return u0 + (u1 - u0) * ((y - y0) / (y1 - y0));
      }
    }
    return keyframes[keyframes.length - 1][1];
  }

  /* ---------- resize ---------- */
  // does the segment from the camera to the robot (sampled at two heights) cross a block's box?
  function segHitsBox(a, rp, ry, x0, x1, z0, z1, top) {
    for (const yy of [0.12, ry]) {
      const d = [rp.x - a.x, yy - a.y, rp.z - a.z], o = [a.x, a.y, a.z];
      const lo = [x0, 0, z0], hi = [x1, top, z1];
      let t0 = 0, t1 = 1, ok = true;
      for (let k = 0; k < 3 && ok; k++) {
        if (Math.abs(d[k]) < 1e-9) { if (o[k] < lo[k] || o[k] > hi[k]) ok = false; continue; }
        let ta = (lo[k] - o[k]) / d[k], tb = (hi[k] - o[k]) / d[k];
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        if (t0 > t1) ok = false;
      }
      if (ok && t1 > 0 && t0 < 0.985) return true;
    }
    return false;
  }

  function resize() {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    buildKeyframes();
    measureTags();
  }
  addEventListener('resize', resize);
  addEventListener('load', buildKeyframes);
  new ResizeObserver(buildKeyframes).observe(document.querySelector('main'));
  resize();

  /* ---------- animation ---------- */
  const isoDir = new THREE.Vector3(1, 0.92, 1).normalize();
  const mapDir = new THREE.Vector3(0.03, 1, 0.16).normalize();
  const SECTION_YAW = { hero: 0, about: 0.1, experience: -0.6, projects: 0.35, toolkit: -0.15, contact: 0 };
  const cam = { target: new THREE.Vector3(0, 1.2, 0), dist: 30, shift: 0, vshift: 0, yaw: 0, map: 0 };
  const goalCam = { target: new THREE.Vector3(), dist: 30, shift: 0, vshift: 0, yaw: 0 };
  let robotU = 0, heading = 0, odom = 0, driveDir = 1;
  const introStart = performance.now();
  const tmp = new THREE.Vector3();
  const clock = new THREE.Clock();
  let frame = 0;

  const roX = $('#ro-x'), roZ = $('#ro-z'), roS = $('#ro-s');
  const ease = (t) => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
  const damp = (k, dt) => (reduce ? 1 : 1 - Math.exp(-k * dt));
  function fitDist(wWorld, hWorld, usableFrac) {
    const vf = THREE.MathUtils.degToRad(camera.fov) / 2;
    const hf = Math.atan(Math.tan(vf) * camera.aspect * usableFrac);
    return Math.max(hWorld / 2 / Math.tan(vf), wWorld / 2 / Math.tan(hf));
  }

  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    readScroll();
    const narrow = mqNarrow.matches;
    const wide = !narrow;
    frame++;

    /* intro: blocks rise from the floor, staggered */
    const since = (performance.now() - introStart) / 1000;
    allBlocks.forEach((b, i) => {
      b.scaler.scale.y = Math.max(reduce ? 1 : ease((since - 0.15 - i * 0.06) / 1.1), 0.001);
    });
    const introDone = reduce || since > 1.7;

    /* picking */
    if (pointerOnCanvas) {
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(pickables, false)[0];
      canvasHover = hit ? hit.object.userData.key : null;
    } else {
      canvasHover = null;
    }
    hovered = tagHover || canvasHover;
    canvas.style.cursor = canvasHover ? 'pointer' : '';

    /* camera goal from the active section */
    const act = page.active;
    if (act === 'hero') {
      goalCam.shift = wide ? 0.2 : 0; goalCam.vshift = wide ? -0.05 : -0.14;
      goalCam.target.set(0, 1.4, 0.6);
      goalCam.dist = narrow ? fitDist(12, 17, 1) : fitDist(21, 17, 1 - goalCam.shift * 2);
    } else if (act === 'contact') {
      goalCam.shift = wide ? 0.2 : 0; goalCam.vshift = 0;
      goalCam.target.set(0, 1.2, 0);
      goalCam.dist = fitDist(17, 14, 1 - goalCam.shift * 2);
    } else {
      const b = blockByKey[act];
      goalCam.shift = wide ? 0.27 : 0; goalCam.vshift = 0;
      goalCam.target.set(b.root.position.x * 0.8, b.h * 0.5, b.root.position.z * 0.8);
      goalCam.dist = fitDist(13, 11, 1 - goalCam.shift * 2);
    }
    goalCam.yaw = SECTION_YAW[act] || 0;
    const kc = damp(2.6, dt);
    cam.target.lerp(goalCam.target, kc);
    cam.dist += (goalCam.dist - cam.dist) * kc;
    cam.shift += (goalCam.shift - cam.shift) * kc;
    cam.vshift += (goalCam.vshift - cam.vshift) * kc;
    cam.yaw += (goalCam.yaw - cam.yaw) * kc;
    cam.map += (mapTarget - cam.map) * damp(3, dt);

    const dir = tmp.copy(isoDir).lerp(mapDir, ease(cam.map)).normalize();
    const yaw = cam.yaw * (1 - cam.map) + (reduce ? 0 : (pointer.x * -0.12 + Math.sin(t * 0.15) * 0.03) * (1 - cam.map));
    dir.applyAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
    dir.y += reduce ? 0 : pointer.y * 0.06 * (1 - cam.map);
    camera.position.copy(cam.target).addScaledVector(dir.normalize(), cam.dist);
    camera.lookAt(cam.target);
    const w = innerWidth, h = innerHeight;
    if (Math.abs(cam.shift) + Math.abs(cam.vshift) > 0.001) camera.setViewOffset(w, h, -cam.shift * w, -cam.vshift * h, w, h);
    else camera.clearViewOffset();

    fieldPick.t = Math.max(0, fieldPick.t - dt);
    /* blocks: lift + slab glow/slide */
    for (const b of blocks) {
      const isAct = act === b.key;
      const isHot = hovered === b.key;
      b.lift += ((isAct ? 0.4 : isHot ? 0.28 : 0) - b.lift) * damp(5, dt);
      b.root.position.y = b.lift;
      // a field card that was just clicked wins over the group scrolled past on the way
      const selIdx = b.key === 'projects' && fieldPick.t > 0 ? fieldPick.idx : page.sub;
      b.slabs.forEach((s, i) => {
        const sel = isAct && selIdx === i;
        const g = sel ? 1 : isAct ? 0.35 : isHot ? 0.55 : 0;
        s.glow += (g - s.glow) * damp(6, dt);
        if (s.decal) {
          s.pick += ((sel ? 1 : 0) - s.pick) * damp(6, dt);
          const ghostGoal = b.key === 'projects' && fieldPreview === i && !sel ? 1 : 0;
          s.ghost += (ghostGoal - s.ghost) * damp(8, dt);
        }
        const slideGoal = (sel ? (b.key === 'experience' ? 0.5 : b.key === 'projects' ? 0.7 : 0) : 0) + (s.ghost || 0) * 0.35;
        s.slide += (slideGoal - s.slide) * damp(5, dt);
        s.group.position.set(b.out.x * s.slide, s.restY + s.slide * 0.12, b.out.z * s.slide);
      });
    }
    /* x-ray: any block standing between the camera and the robot turns
       see-through (edges stay), so the robot never vanishes behind one */
    const rp = robot.position;
    for (const b of allBlocks) {
      const top = b.root.position.y + b.h * b.scaler.scale.y + 0.1;
      // the box grows only on the side its slabs are sliding out of, so a robot
      // parked in the next aisle doesn't count as hidden
      let slid = 0;
      for (const s of b.slabs) slid = Math.max(slid, s.slide || 0);
      const m = HALF + 0.12, ox = b.out ? b.out.x * slid : 0, oz = b.out ? b.out.z * slid : 0;
      const cx = b.root.position.x, cz = b.root.position.z;
      const x0 = cx - m + Math.min(0, ox), x1 = cx + m + Math.max(0, ox);
      const z0 = cz - m + Math.min(0, oz), z1 = cz + m + Math.max(0, oz);
      // a robot standing inside the grown box is beside the slid-out slab, not behind the block
      const inside = rp.x > x0 && rp.x < x1 && rp.z > z0 && rp.z < z1;
      const hit = introDone && !inside && segHitsBox(camera.position, rp, 0.45, x0, x1, z0, z1, top);
      b.fade = (b.fade || 0) + ((hit ? 1 : 0) - (b.fade || 0)) * damp(7, dt);
      const blockOp = 1 - b.fade * 0.88;
      for (const s of b.slabs) {
        const op = blockOp * (1 - (s.ghost || 0) * 0.5); // previewed slab turns glassy
        for (const mm of Object.values(s.mats)) { mm.opacity = op; mm.depthWrite = op > 0.98; }
        s.mesh.renderOrder = op < 0.98 ? 2 : 0;
        s.edges.material.opacity = (b.dim ? 0.35 : 0.9) * (1 - b.fade * 0.35);
      }
    }
    for (const b of allBlocks) {
      for (const s of b.slabs) {
        if (s.decal) {
          // dim label faces until read; the slab in view lights up in its own colour
          const lit = 0.82 + 0.06 * s.glow + 0.12 * s.pick + 0.12 * s.ghost;
          s.mats.mX.color.setScalar(Math.min(1, lit));
          s.mats.mZ.color.setScalar(Math.min(1, lit * 0.88));
          s.mats.mT.color.copy(s.base.t).lerp(s.brand, Math.min(1, s.pick * 0.85 + s.ghost * 0.55));
          s.edges.material.color.copy(COL.edge).lerp(s.brand, Math.min(1, Math.max(s.pick, s.ghost)));
          continue;
        }
        s.edges.material.color.copy(COL.edge).lerp(COL.signal, s.glow);
        s.mats.mX.color.copy(s.base.x).lerp(COL.hot, s.glow * 0.45);
        s.mats.mZ.color.copy(s.base.z).lerp(COL.hot, s.glow * 0.35);
        s.mats.mT.color.copy(s.base.t).lerp(COL.hot, s.glow * 0.5);
      }
    }

    /* robot drives the route */
    const goalU = introDone ? routeU(page.scrollY) : 0;
    const prevU = robotU;
    // drive at a real robot's pace: a big scroll jump no longer whips it
    // through every corner in a few frames
    let step = (goalU - robotU) * damp(3.5, dt);
    if (!reduce) { const cap = (6.5 * dt) / totalLen; step = Math.max(-cap, Math.min(cap, step)); }
    robotU += step;
    const u = Math.min(Math.max(robotU, 0), 1);
    const routeP = path.getPointAt(u);
    // the field planner takes over as soon as the robot is in the east aisle,
    // so arriving from Toolkit it stops at its field instead of overshooting to the top
    const inAisle = Math.abs(routeP.x - (PX + AISLE)) < 0.05 && Math.abs(routeP.z - PZ) <= AISLE + 0.01;
    const inProj = introDone && act === 'projects' && Math.abs(goalU - stopU.projects) < 1e-4 && inAisle;
    stepMission(dt, inProj, inProj ? Math.max(page.sub, 0) : -1, routeP);
    const p = routeP.clone().lerp(mission.pos, mission.w);
    const tan = path.getTangentAt(Math.min(Math.max(u, 0.001), 0.999));
    const lastPos = robot.userData.last || p.clone();
    const freeMove = Math.hypot(p.x - lastPos.x, p.z - lastPos.z);
    robot.userData.last = p.clone();
    const moved = mission.w > 0.5 ? freeMove : (robotU - prevU) * totalLen;
    odom += moved;
    // face the travel direction; flip only on clear motion, so tiny back-and-forth
    // jitter at the start of a reverse scroll can't spin it in place
    const speed = moved / Math.max(dt, 1e-3);
    if (Math.abs(speed) > 0.8) driveDir = Math.sign(speed);
    let hGoal = Math.atan2(tan.x, tan.z) + (driveDir < 0 ? Math.PI : 0);
    if (mission.w > 0.5) {
      if (freeMove > 1e-4) hGoal = Math.atan2(p.x - lastPos.x, p.z - lastPos.z);
      else hGoal = Math.atan2(PX - p.x, PZ - p.z); // parked: face the block it's inspecting
      driveDir = 1;
    }
    let dh = hGoal - heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    const turn = dh * damp(9, dt);
    heading += reduce ? turn : Math.max(-7 * dt, Math.min(7 * dt, turn));
    robot.position.set(p.x, 0, p.z);
    robot.rotation.y = heading;
    wheels.forEach((wh) => { wh.rotation.x += Math.abs(moved) / 0.075 * Math.sign(moved || 1); });
    lidarHead.rotation.y += reduce ? 0 : dt * 9;
    const visible = introDone;
    robot.visible = ellipseRoot.visible = trail.visible = scanPts.visible = fan.visible = visible;
    trailGeo.setDrawRange(0, Math.max(1, Math.floor(u * N) + 1));

    if (visible && (frame % 2 === 0 || reduce)) castScan(p.x, p.z, reduce ? 0 : t * 0.6);

    // dead-reckoning uncertainty grows with distance since the last fix
    let sinceFix = Infinity;
    for (const f of fixes) if (u >= f - 0.002) sinceFix = Math.min(sinceFix, (u - f) * totalLen);
    if (!isFinite(sinceFix)) sinceFix = u * totalLen;
    const sigma = 0.06 + Math.min(sinceFix, 4) * 0.11;
    ellipseRoot.position.set(p.x, 0, p.z);
    ellipseRoot.rotation.y = heading;
    const breath = reduce ? 1 : 1 + Math.sin(t * 3) * 0.04;
    const ex = Math.max(sigma * 2.2, 0.42) * breath, ez = Math.max(sigma * 3.6, 0.5) * breath;
    ellipseRing.scale.set(ex, ez, 1);
    ellipseFill.scale.set(ex, ez, 1);

    // goal marker: a slow ripple, a little stronger while heading to contact
    const gu = goal.userData, near = act === 'contact' ? 1 : 0.55;
    const ph = reduce ? 0.35 : (t * 0.45) % 1;
    gu.ripple.scale.setScalar(1 + ph * 1.6);
    gu.ripple.material.opacity = (1 - ph) * 0.45 * near;
    gu.ring.material.opacity = 0.75 * near;

    if (frame % 4 === 0 && roX) {
      roX.textContent = `x ${p.x.toFixed(2)}`;
      roZ.textContent = `y ${(-p.z).toFixed(2)}`;
      roS.textContent = `σ ${sigma.toFixed(2)} m`;
    }

    /* hero labels float above their blocks */
    const heroFade = Math.max(0, 1 - page.scrollY / (page.vh * 0.4)) * (introDone ? 1 : 0) * (1 - cam.map);
    if (!narrow) {
      const minTop = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--top-h')) + 10 || 78;
      for (const tg of tags) {
        tg.w = tg.el.offsetWidth; tg.h = tg.el.offsetHeight;
        const b = blockByKey[tg.key];
        const top = b.root.position.y + b.h * b.scaler.scale.y;
        const v = tmp.set(b.root.position.x, top, b.root.position.z).project(camera);
        const ax = (v.x + 1) / 2 * w, ay = (1 - v.y) / 2 * h;
        const left = ax - tg.w / 2;
        const topPx = Math.max(ay - 29 - tg.h, minTop);
        tg.el.style.transform = `translate(${left.toFixed(1)}px, ${topPx.toFixed(1)}px)`;
        tg.el.style.opacity = heroFade;
        tg.el.classList.add('is-ready');
        tg.el.classList.toggle('is-hot', hovered === tg.key);
        const live = heroFade > 0.2;
        tg.el.tabIndex = live ? 0 : -1;
        tg.el.style.pointerEvents = live ? 'auto' : 'none';
      }
    }

    renderer.render(scene, camera);
  });
}
