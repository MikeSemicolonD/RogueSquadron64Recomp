// Cockpit Builder page: ROM loading, the 3D editor, the texture cutter and the mod export. core.js loads first and does the reading and compiling.
const { OrbitControls, TransformControls } = globalThis.RS64_THREE;

const $ = (id) => document.getElementById(id);
const RS = (() => { globalThis.RS64 = {}; RS64_PARTS.base(RS64); RS64_PARTS.models(RS64); return RS64; })();
const uid = () => Math.random().toString(36).slice(2, 9);
const u8 = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
const fmt = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toString();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const GAME_VFOV = 66;

THREE.ColorManagement.enabled = false;

let toastT = 0;

function toast(msg, ms = 3500)
{
  const t = $('toast');

  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), ms);
}

const D = { rom: null, romBytes: null, romId: '', cockpits: new Map(), models: new Map(), hmtList: [], uploads: new Map() };
let S = { v: 1, target: '', items: [], groups: [], sections: [], pinned: [] };
const labelOf = (cid) => COCKPIT_LABEL[cid] ?? cid;

const imgCache = new Map();

function getImage(key)
{
  if (!key)
    return null;

  if (imgCache.has(key))
    return imgCache.get(key);

  let img = null;

  if (key.startsWith('c:'))
  {
    const at = key.lastIndexOf('@');
    const base = getImage(key.slice(2, at));

    img = base && cropImage(base, key.slice(at + 1).split(',').map(Number));
  }
  else if (key.startsWith('m:'))
  {
    const h = key.lastIndexOf('#');
    const t = D.models.get(key.slice(2, h))?.hmt.textures[+key.slice(h + 1)];

    img = t?.rgba && { w: t.w, h: t.h, rgba: t.rgba };
  }
  else if (key.startsWith('u:'))
  {
    const u = D.uploads.get(key.slice(2));

    img = u && { w: u.w, h: u.h, rgba: u.rgba };
  }

  if (img)
    imgCache.set(key, img);

  return img;
}

function texName(key)
{
  if (!key)
    return 'untextured';

  if (key.startsWith('c:'))
  {
    const at = key.lastIndexOf('@');

    return texName(key.slice(2, at)) + ' [' + key.slice(at + 1).split(',').slice(2).join('×') + ']';
  }

  if (key.startsWith('m:'))
  {
    const h = key.lastIndexOf('#');
    const t = D.models.get(key.slice(2, h))?.hmt.textures[+key.slice(h + 1)];

    return t?.name || ('texture ' + key.slice(h + 1));
  }

  return D.uploads.get(key.slice(2))?.name ?? 'image';
}

function imageCanvas(img, max = 0)
{
  const c = document.createElement('canvas');

  c.width = img.w;
  c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);

  if (!max)
    return c;

  const k = Math.max(1, Math.floor(max / Math.max(img.w, img.h)));
  const o = document.createElement('canvas');

  o.width = img.w * k;
  o.height = img.h * k;

  const x = o.getContext('2d');

  x.imageSmoothingEnabled = false;
  x.drawImage(c, 0, 0, o.width, o.height);

  return o;
}

async function openRomFile(file)
{
  $('romErr').textContent = '';

  try {
    const buf = await file.arrayBuffer();
    const rom = RS.openRom(buf);
    const bytes = new Uint8Array(buf);
    const dv = new DataView(buf);
    const ids = [...rom.assets.keys()].map((k) => /^data\/pl_crafts\/(c_[a-z0-9_]+)_HOB$/.exec(k)?.[1]).filter((id) => id && rom.assets.has(`data/pl_crafts/${id}_HMT`));

    if (!ids.length)
      throw new Error('No cockpit models (pl_crafts/c_*) in this ROM.');

    D.rom = rom;
    D.romBytes = bytes;
    D.romId = dv.getUint32(0x10).toString(16) + dv.getUint32(0x14).toString(16);
    D.cockpits.clear();
    D.models.clear();
    imgCache.clear();

    const order = Object.keys(COCKPIT_LABEL);

    ids.sort((a, b) => ((order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)) || a.localeCompare(b));

    for (const id of ids)
    {
      const path = 'data/pl_crafts/' + id;

      try {
        const hobBytes = u8(await rom.read(path + '_HOB')).slice();
        const hmtBytes = u8(await rom.read(path + '_HMT')).slice();
        const hob = RS.parseHOB(new DataView(hobBytes.buffer));
        const hmt = RS.parseHMT(new DataView(hmtBytes.buffer));

        D.models.set(path, { hmt });
        D.cockpits.set(id, { id, path, hobBytes, hmtBytes, hob, hmt, ...pickApart(id, path, hob, hmt) });
      } catch (e) {
        console.warn('cockpit', id, e);
      }
    }

    const eyes = cockpitEyes(readCockpitTable(bytes), [...D.cockpits.values()]);

    for (const c of D.cockpits.values())
    {
      Object.assign(c, eyes[c.id]);
      c.eyeSource = eyes[c.id].source;
      c.stockEye = c.eye.slice();
      prepCockpit(c);
    }

    D.hmtList = [...rom.assets.keys()].filter((k) => k.endsWith('_HMT')).sort();
    afterRom();
  } catch (e) {
    console.error(e);
    $('romErr').textContent = e.message || String(e);
  }
}

function prepCockpit(c)
{
  const conv = (p) => toEditor(p, c.eye, c.scale);

  const centre = (pts) => {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];

    for (const p of pts)
      p.forEach((v, a) => { mn[a] = Math.min(mn[a], v); mx[a] = Math.max(mx[a], v); });

    return mn.map((v, a) => (v + mx[a]) / 2);
  };

  const local = (tris, ctr) => tris.map((t) => ({ ...t, p: t.p.map((p) => conv(p).map((v, a) => v - ctr[a])) }));

  c.ed = { pieces: new Map(), named: new Map() };

  for (const p of c.pieces)
  {
    const ctr = centre(p.tris.flatMap((t) => t.p.map(conv)));

    c.ed.pieces.set(p.key, { name: p.name, center: ctr, tris: local(p.tris, ctr), n: p.tris.length });
  }

  for (const n of c.named)
  {
    const verts = n.verts.map(conv);
    const ctr = centre(verts.length ? verts : [[0, 0, 0]]);

    c.ed.named.set(n.name, { center: ctr, group: n.group, tris: local(n.tris, ctr), verts: verts.map((v) => v.map((x, a) => x - ctr[a])) });
  }
}

function afterRom()
{
  $('drop').hidden = true;
  $('toolbar').hidden = false;
  $('status').hidden = false;
  ['selTarget', 'bOpen', 'bSave', 'bCompile', 'bPlan'].forEach((id) => { $(id).disabled = false; });

  const opts = [...D.cockpits.values()].map((c) => `<option value="${c.id}">${esc(labelOf(c.id))} (${c.id})</option>`).join('');

  $('selTarget').innerHTML = opts;
  $('selSrc').innerHTML = opts;

  const groups = new Map();

  for (const p of D.hmtList)
  {
    const dir = p.slice(5, p.lastIndexOf('/')) || '/';

    if (!groups.has(dir))
      groups.set(dir, []);

    groups.get(dir).push(p);
  }

  $('selTexSrc').innerHTML = '<option value="__cockpits">Cockpit textures</option><option value="__uploads">Your images</option>' +
    [...groups].map(([dir, ps]) => `<optgroup label="${esc(dir)}">${ps.map((p) => `<option value="${esc(p)}">${esc(p.slice(p.lastIndexOf('/') + 1).replace(/_HMT$/, ''))}</option>`).join('')}</optgroup>`).join('');

  initThree();

  const fresh = D.cockpits.has('c_xwg') ? 'c_xwg' : [...D.cockpits.keys()][0];
  let saved = null;

  try {
    saved = JSON.parse(localStorage.getItem('rs64ckb:' + D.romId) || 'null');
  } catch { /* storage unavailable */ }

  newProject(fresh);
  $('selSrc').value = S.target;
  renderLibrary();
  renderTexSources();

  if (saved?.state?.items?.length)
    ask('Pick up where you left off last time?', 'Restore my cockpit', 'Start fresh').then((yes) => {
      if (yes)
        loadProject(saved).then(() => { $('selSrc').value = S.target; renderLibrary(); }).catch((e) => toast(e.message || String(e)));
    });
}

function stockHud(target)
{
  const c = D.cockpits.get(target);
  const groups = [];
  const items = [];

  for (const g of HUD_GROUP_LIST)
  {
    const members = [...c.ed.named].filter(([, n]) => n.group === g.id);

    if (!members.length)
      continue;

    const ctr = [0, 1, 2].map((a) => members.reduce((s, [, n]) => s + n.center[a], 0) / members.length);
    const gid = 'g_' + g.id;

    groups.push({ id: gid, hud: g.id, name: g.label, pos: ctr, quat: [0, 0, 0, 1], scale: [1, 1, 1] });

    for (const [name, n] of members)
      items.push({
        id: 'h_' + name,
        kind: 'hud',
        name,
        ref: { name },
        group: gid,
        pos: n.center.map((v, a) => v - ctr[a]),
        quat: [0, 0, 0, 1],
        scale: [1, 1, 1],
        visible: true
      });
  }

  return { groups, items };
}

function pieceItem(cid, key)
{
  const e = D.cockpits.get(cid)?.ed.pieces.get(key);

  return e && {
    id: uid(),
    kind: 'piece',
    name: `${labelOf(cid)} · ${e.name}`,
    ref: { cockpit: cid, key },
    pos: e.center.slice(),
    quat: [0, 0, 0, 1],
    scale: [1, 1, 1],
    visible: true
  };
}

function newProject(target)
{
  const hud = stockHud(target);

  S = {
    v: 1,
    target,
    items: [...hud.items, ...[...D.cockpits.get(target).ed.pieces.keys()].map((k) => pieceItem(target, k))],
    groups: hud.groups,
    sections: S.sections ?? [],
    pinned: []
  };

  $('selTarget').value = target;
  hist.stack = [];
  hist.i = -1;
  select(null);
  rebuildScene();
  commit();
}

function setTarget(target)
{
  if (target === S.target)
    return;

  const hud = stockHud(target);

  S.items = [...S.items.filter((i) => i.kind !== 'hud'), ...hud.items];
  S.groups = hud.groups;
  S.target = target;
  S.pinned = [];
  select(null);
  rebuildScene();
  commit();
  toast(`Building into the ${labelOf(target)} cockpit: its HUD anchors and texture slots are used.`);
}

const projectState = () => ({ v: 1, target: S.target, items: S.items, groups: S.groups, sections: S.sections, pinned: S.pinned });

function projectFile()
{
  const uploads = [...D.uploads].map(([id, u]) => ({ id, name: u.name, url: u.url }));
  const eyes = Object.fromEntries([...D.cockpits.values()].filter((c) => c.eye.some((v, a) => v !== c.stockEye[a])).map((c) => [c.id, c.eye]));

  return { tool: 'rs64-cockpit-builder', state: projectState(), uploads, eyes };
}

async function loadProject(file)
{
  if (file.tool !== 'rs64-cockpit-builder' || !file.state)
    throw new Error('Not a cockpit project file.');

  for (const u of file.uploads ?? [])
    if (!D.uploads.has(u.id))
      D.uploads.set(u.id, { name: u.name, url: u.url, ...(await decodeImageUrl(u.url)) });

  for (const [cid, eye] of Object.entries(file.eyes ?? {}))
  {
    const c = D.cockpits.get(cid);

    if (c) { c.eye = eye; prepCockpit(c); }
  }

  const st = file.state;

  if (!D.cockpits.has(st.target))
    throw new Error('This project builds into ' + st.target + ', which this ROM lacks.');

  const keys = [...st.items.map((i) => i.ref?.key ?? ''), ...st.items.map((i) => i.override ?? ''), ...st.sections.map((s) => s.key)];

  for (const k of keys)
  {
    const m = /m:([^#@]+)#/.exec(k);

    if (m)
      await loadHmt(m[1]);
  }

  const missing = st.items.filter((i) => i.kind === 'piece' && !D.cockpits.get(i.ref.cockpit)?.ed.pieces.has(i.ref.key));

  S = { ...st, items: st.items.filter((i) => !missing.includes(i)), pinned: st.pinned ?? [] };

  if (missing.length)
    toast(`${missing.length} piece(s) in the project weren't found in this ROM and were left out.`);

  $('selTarget').value = S.target;
  hist.stack = [];
  hist.i = -1;
  select(null);
  imgCache.clear();
  rebuildScene();
  commit();
}

async function loadHmt(path)
{
  if (D.models.has(path))
    return D.models.get(path);

  try {
    const hmt = RS.parseHMT(await D.rom.read(path.endsWith('_HMT') ? path : path + '_HMT'));

    D.models.set(path, { hmt });

    return D.models.get(path);
  } catch (e) {
    console.warn('hmt', path, e);
    D.models.set(path, { hmt: { textures: [], materials: [] } });

    return null;
  }
}

function decodeImageUrl(url, max = 256)
{
  return new Promise((res, rej) => {
    const im = new Image();

    im.onload = () => {
      const k = Math.min(1, max / Math.max(im.width, im.height));
      const w = Math.max(1, Math.round(im.width * k));
      const h = Math.max(1, Math.round(im.height * k));
      const c = document.createElement('canvas');

      c.width = w;
      c.height = h;

      const x = c.getContext('2d');

      x.drawImage(im, 0, 0, w, h);
      res({ w, h, rgba: new Uint8Array(x.getImageData(0, 0, w, h).data.buffer), url: c.toDataURL('image/png') });
    };

    im.onerror = () => rej(new Error('Could not read that image.'));
    im.src = url;
  });
}

const hist = { stack: [], i: -1 };

function commit()
{
  const snap = JSON.stringify(projectState());

  if (hist.stack[hist.i] !== snap)
  {
    hist.stack = hist.stack.slice(0, hist.i + 1);
    hist.stack.push(snap);

    if (hist.stack.length > 200)
      hist.stack.shift();

    hist.i = hist.stack.length - 1;
  }

  try {
    localStorage.setItem('rs64ckb:' + D.romId, JSON.stringify(projectFile()));
  } catch { /* too big or unavailable: the project file still saves */ }

  refreshUi();
}

function travel(d)
{
  const i = hist.i + d;

  if (i < 0 || i >= hist.stack.length)
    return;

  hist.i = i;
  S = JSON.parse(hist.stack[i]);
  $('selTarget').value = S.target;

  if (sel && !findState(sel))
    sel = null;

  rebuildScene();
  refreshUi();
}

const findState = (id) => S.items.find((i) => i.id === id) ?? S.groups.find((g) => g.id === id);

let renderer;
let scene;
let camera;
let orbit;
let gizmo;
let editRoot;
let labelRoot;
let previewRoot;
let ray;
let boxHelper;
let mode = 'pilot';
let look = { yaw: 0, pitch: 0 };
let sel = null;
let surfaceMode = false;
let showLabels = true;
const objs = new Map();
const matCache = new Map();
const geoCache = new Map();

function initThree()
{
  if (renderer)
    return;

  const view = $('view');

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  view.prepend(renderer.domElement);
  renderer.domElement.tabIndex = 0;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x6d93b8);
  camera = new THREE.PerspectiveCamera(GAME_VFOV, 1, 0.2, 5000);
  editRoot = new THREE.Group();
  labelRoot = new THREE.Group();
  previewRoot = new THREE.Group();
  scene.add(editRoot, labelRoot, previewRoot);

  // A ground grid helps judge what is above or below the eye.
  const grid = new THREE.GridHelper(4000, 80, 0x8aa6c2, 0x7c9bba);

  grid.position.y = -600;
  scene.add(grid);

  orbit = new OrbitControls(camera, renderer.domElement);
  orbit.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  orbit.enabled = false;
  orbit.target.set(0, -10, -80);

  gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.setSize(0.8);

  gizmo.addEventListener('dragging-changed', (e) => {
    orbit.enabled = mode === 'orbit' && !e.value;

    if (!e.value && sel)
    {
      writeBack(sel);
      commit();
    }
  });

  gizmo.addEventListener('objectChange', () => { renderProps(true); });
  scene.add(gizmo.getHelper());

  boxHelper = new THREE.BoxHelper(undefined, 0x5fb3ff);
  boxHelper.visible = false;
  scene.add(boxHelper);

  ray = new THREE.Raycaster();

  new ResizeObserver(resize).observe(view);
  resize();
  setMode('pilot');
  bindView();

  let last = performance.now();

  const loop = () => {
    requestAnimationFrame(loop);

    const now = performance.now();

    fly(Math.min(0.1, (now - last) / 1000));
    last = now;

    if (boxHelper.visible && sel && objs.get(sel))
      boxHelper.setFromObject(objs.get(sel));

    updateLabels();
    renderer.render(scene, camera);
  };

  loop();
}

function resize()
{
  const v = $('view');
  const w = v.clientWidth;
  const h = v.clientHeight;

  if (!renderer || !w || !h)
    return;

  renderer.setSize(w, h, false);
  camera.aspect = w / h;

  const f = $('frame');

  if (mode === 'pilot')
  {
    const A = +$('selAspect').value;
    let fw = h * A;
    let fh = h;

    if (fw > w) { fw = w; fh = w / A; }

    // The game keeps its vertical view at ~66°: the frame is the game's screen, and the camera opens wider when the panel is narrow.
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(GAME_VFOV / 2)) * (h / fh)));
    Object.assign(f.style, { left: (w - fw) / 2 + 'px', top: (h - fh) / 2 + 'px', width: fw + 'px', height: fh + 'px' });
    f.hidden = false;
  }
  else
  {
    camera.fov = 50;
    f.hidden = true;
  }

  camera.updateProjectionMatrix();
}

function setMode(m)
{
  mode = m;
  $('tPilot').classList.toggle('on', m === 'pilot');
  $('tOrbit').classList.toggle('on', m === 'orbit');

  if (m === 'pilot')
  {
    orbit.enabled = false;
    camera.position.set(0, 0, 0);
    applyLook();
    offEye();
  }
  else
  {
    orbit.enabled = true;

    if (camera.position.lengthSq() < 1)
      camera.position.set(150, 90, 90);

    orbit.update();
  }

  resize();
}

const held = new Set();

function fly(dt)
{
  if (!held.size || !camera)
    return;

  const dir = new THREE.Vector3();
  const fwd = camera.getWorldDirection(new THREE.Vector3());
  const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();

  if (held.has('w'))
    dir.add(fwd);

  if (held.has('s'))
    dir.sub(fwd);

  if (held.has('d'))
    dir.add(right);

  if (held.has('a'))
    dir.sub(right);

  if (held.has('e'))
    dir.y += 1;

  if (held.has('q'))
    dir.y -= 1;

  if (!dir.lengthSq())
    return;

  dir.normalize().multiplyScalar((held.has('shift') ? 160 : 45) * dt);
  camera.position.add(dir);

  if (mode === 'orbit')
    orbit.target.add(dir);

  offEye();
}

// In pilot view, a camera moved off the seat no longer shows the game's view, so the frame says so.
function offEye()
{
  const off = mode === 'pilot' && camera.position.lengthSq() > 0.01;
  const b = $('frame').querySelector('b');
  const t = off ? 'Off the pilot\'s eye: Reset view (Home) to return' : 'Game view';

  if (b.textContent !== t)
    b.textContent = t;
}

function resetView()
{
  look = { yaw: 0, pitch: 0 };

  if (mode === 'pilot')
  {
    camera.position.set(0, 0, 0);
    applyLook();
  }
  else
  {
    orbit.target.set(0, -10, -80);
    camera.position.set(150, 90, 90);
    orbit.update();
  }

  offEye();
}

function applyLook()
{
  camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ');
}

function meshFromTris(tris, cacheKey)
{
  let g = cacheKey && geoCache.get(cacheKey);

  if (!g)
  {
    const byKey = new Map();

    for (const t of tris)
    {
      const k = t.tex ?? '';

      if (!byKey.has(k))
        byKey.set(k, []);

      byKey.get(k).push(t);
    }

    const pos = [];
    const uv = [];
    const col = [];
    const geometry = new THREE.BufferGeometry();
    const keys = [];

    for (const [k, ts] of byKey)
    {
      const start = pos.length / 3;

      for (const t of ts)
        for (let i = 0; i < 3; i++)
        {
          pos.push(...t.p[i]);
          uv.push(...(t.uv ? t.uv[i] : [0, 0]));

          const c = t.col[i] >>> 0;

          col.push((c >>> 24) / 255, ((c >>> 16) & 255) / 255, ((c >>> 8) & 255) / 255);
        }

      geometry.addGroup(start, pos.length / 3 - start, keys.length);
      keys.push(k);
    }

    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geometry.computeBoundingSphere();
    g = { geometry, keys };

    if (cacheKey)
      geoCache.set(cacheKey, g);
  }

  return new THREE.Mesh(g.geometry, g.keys.map(materialFor));
}

function materialFor(key)
{
  if (matCache.has(key))
    return matCache.get(key);

  const img = key ? getImage(key) : null;
  let map = null;
  let cut = false;

  if (img)
  {
    map = new THREE.DataTexture(new Uint8Array(img.rgba), img.w, img.h, THREE.RGBAFormat);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.needsUpdate = true;

    for (let i = 3; i < img.rgba.length && !cut; i += 4)
      cut = img.rgba[i] < 128;
  }

  const m = new THREE.MeshBasicMaterial({
    map,
    vertexColors: true,
    side: THREE.DoubleSide,
    alphaTest: cut ? 0.5 : 0,
    color: key && !img ? 0xff00ff : 0xffffff
  });

  matCache.set(key, m);

  return m;
}

function itemTris(it)
{
  if (it.kind === 'piece')
  {
    const tris = D.cockpits.get(it.ref.cockpit)?.ed.pieces.get(it.ref.key)?.tris ?? [];

    return it.override ? tris.map((t) => (t.tex ? { ...t, tex: it.override } : t)) : tris;
  }

  if (it.kind === 'hud')
    return D.cockpits.get(S.target)?.ed.named.get(it.ref.name)?.tris ?? [];

  if (it.kind === 'decal')
  {
    const a = it.ref.aspect ?? 1;
    const w = 0.5;
    const h = a / 2;
    const p = [[-w, h, 0], [w, h, 0], [w, -h, 0], [-w, -h, 0]];
    const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const white = 0xFFFFFFFF;

    return [[0, 2, 1], [0, 3, 2]].map((o) => ({ p: o.map((k) => p[k]), uv: o.map((k) => uv[k]), col: [white, white, white], tex: it.ref.key }));
  }

  return [];
}

function buildItem(it)
{
  const ck = it.kind === 'piece' ? `p|${it.ref.cockpit}|${it.ref.key}|${it.override ?? ''}` : (it.kind === 'hud' ? `h|${S.target}|${it.ref.name}` : `d|${it.ref.key}|${it.ref.aspect}`);
  const mesh = meshFromTris(itemTris(it), ck);

  mesh.userData.id = it.id;

  return mesh;
}

function applyTransform(o, st)
{
  o.position.fromArray(st.pos);
  o.quaternion.fromArray(st.quat);
  o.scale.fromArray(st.scale);
}

function writeBack(id)
{
  const o = objs.get(id);
  const st = findState(id);

  if (!o || !st)
    return;

  st.pos = o.position.toArray().map((v) => Math.round(v * 1000) / 1000);
  st.quat = o.quaternion.toArray().map((v) => Math.round(v * 1e6) / 1e6);
  st.scale = o.scale.toArray().map((v) => Math.round(v * 1e5) / 1e5);
}

function rebuildScene()
{
  if (!editRoot)
    return;

  gizmo.detach();
  editRoot.clear();
  labelRoot.clear();
  objs.clear();

  for (const g of S.groups)
  {
    const o = new THREE.Group();

    o.userData.id = g.id;
    applyTransform(o, g);
    o.visible = !g.removed;
    editRoot.add(o);
    objs.set(g.id, o);

    const label = makeLabel(g.name);

    label.userData.group = g.id;
    labelRoot.add(label);
  }

  for (const it of S.items)
  {
    const m = buildItem(it);

    applyTransform(m, it);
    m.visible = it.visible !== false && !it.removed;
    (it.group && objs.get(it.group) || editRoot).add(m);
    objs.set(it.id, m);
  }

  select(sel && objs.has(sel) ? sel : null, true);
}

function makeLabel(text)
{
  const c = document.createElement('canvas');
  const x = c.getContext('2d');

  x.font = '600 26px system-ui, sans-serif';

  const w = Math.ceil(x.measureText(text).width) + 20;

  c.width = w;
  c.height = 40;
  x.font = '600 26px system-ui, sans-serif';
  x.fillStyle = 'rgba(15,17,21,0.78)';
  x.beginPath();
  x.roundRect(0, 0, w, 40, 8);
  x.fill();
  x.fillStyle = '#f0a63a';
  x.fillText(text, 10, 29);

  const tex = new THREE.CanvasTexture(c);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false }));

  s.scale.set(0.032 * w / 40, 0.032, 1);
  s.center.set(0.5, -0.4);
  s.renderOrder = 10;

  return s;
}

function updateLabels()
{
  labelRoot.visible = showLabels && !previewRoot.children.length;

  for (const l of labelRoot.children)
  {
    const g = objs.get(l.userData.group);

    l.visible = !!g?.visible && g.children.some((c) => c.visible);

    if (!l.visible)
      continue;

    const box = new THREE.Box3().setFromObject(g);

    if (box.isEmpty())
      g.getWorldPosition(l.position);
    else
      l.position.set((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
  }
}

function select(id, quiet = false)
{
  sel = id && objs.has(id) ? id : null;

  if (gizmo)
  {
    if (sel)
      gizmo.attach(objs.get(sel));
    else
      gizmo.detach();

    boxHelper.visible = !!sel;
  }

  if (!quiet)
    surfaceMode = false;

  $('tSurface')?.classList.toggle('on', surfaceMode);
  refreshUi();
}

const ndc = (e) => {
  const r = renderer.domElement.getBoundingClientRect();

  return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
};

function pick(e, exclude = null)
{
  ray.setFromCamera(ndc(e), camera);

  const hits = ray.intersectObjects(editRoot.children, true).filter((h) => h.object.visible && h.object.userData.id && (!exclude || !isInside(h.object, exclude)));

  return hits[0] ?? null;
}

const isInside = (o, root) => {
  for (let p = o; p; p = p.parent)
    if (p === root)
      return true;

  return false;
};

function bindView()
{
  const el = renderer.domElement;
  let down = null;

  el.addEventListener('contextmenu', (e) => e.preventDefault());

  el.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, b: e.button, yaw: look.yaw, pitch: look.pitch };

    if (e.button === 2 && mode === 'pilot')
      el.setPointerCapture(e.pointerId);
  });

  el.addEventListener('pointermove', (e) => {
    if (down?.b === 2 && mode === 'pilot')
    {
      look.yaw = down.yaw - (e.clientX - down.x) * 0.004;
      look.pitch = Math.max(-1.5, Math.min(1.5, down.pitch - (e.clientY - down.y) * 0.004));
      applyLook();
    }
  });

  el.addEventListener('pointerup', (e) => {
    const d = down;

    down = null;

    if (!d || d.b !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || gizmo.dragging || gizmo.axis)
      return;

    if (previewRoot.children.length)
      return endPreview();

    if (surfaceMode && sel)
      return putOnSurface(e);

    const h = pick(e);
    const id = h?.object.userData.id;
    const it = id && findState(id);

    // A HUD part selects its group first; clicking again (or Alt) picks the part itself.
    if (it?.group && sel !== it.group && sel !== id && !e.altKey)
      select(it.group);
    else
      select(id ?? null);
  });

  el.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('application/x-section') || e.dataTransfer.types.includes('application/x-hud')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  });

  el.addEventListener('drop', (e) => {
    const hid = e.dataTransfer.getData('application/x-hud');

    if (hid)
    {
      e.preventDefault();

      const o = objs.get(hid);
      const h = pick(e, o);
      let f = h && surfaceFrame(h);

      if (!f)
      {
        ray.setFromCamera(ndc(e), camera);
        f = { point: camera.getWorldPosition(new THREE.Vector3()).addScaledVector(ray.ray.direction, 60), n: ray.ray.direction.clone().negate() };
      }

      if (hudRemoved(findState(hid)))
        return setHudRemoved(hid, false, f);

      placeOn(hid, f);
      writeBack(hid);
      select(hid);
      commit();

      return;
    }

    const id = e.dataTransfer.getData('application/x-section');
    const sec = S.sections.find((s) => s.id === id);

    if (!sec)
      return;

    e.preventDefault();

    const h = pick(e);
    const hitItem = h && findState(h.object.userData.id);

    if (e.shiftKey && hitItem?.kind === 'piece')
    {
      hitItem.override = sec.key;
      rebuildScene();
      select(hitItem.id);
      commit();
      toast('Repainted the piece with the section. Its untextured faces stay plain.');

      return;
    }

    placeDecal(sec, h, e);
  });
}

function surfaceFrame(h)
{
  const n = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
  const toCam = camera.getWorldPosition(new THREE.Vector3()).sub(h.point);

  if (n.dot(toCam) < 0)
    n.negate();

  return { point: h.point.clone(), n };
}

function placeDecal(sec, h, e, frame = null)
{
  const img = getImage(sec.key);
  const aspect = img ? img.h / img.w : 1;
  const it = { id: uid(), kind: 'decal', name: sec.name, ref: { key: sec.key, aspect }, pos: [0, 0, 0], quat: [0, 0, 0, 1], scale: [1, 1, 1], visible: true };
  const camPos = camera.getWorldPosition(new THREE.Vector3());
  let pos;
  let q;

  if (h || frame)
  {
    const f = frame ?? surfaceFrame(h);

    pos = f.point.addScaledVector(f.n, 0.15);
    q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.n);
  }
  else
  {
    ray.setFromCamera(ndc(e), camera);
    pos = camPos.clone().addScaledVector(ray.ray.direction, 60);
    q = camera.quaternion.clone();
  }

  const size = Math.max(2, pos.distanceTo(camPos) * 0.18);

  it.pos = pos.toArray();
  it.quat = q.toArray();
  it.scale = [size, size, size];
  S.items.push(it);
  rebuildScene();
  select(it.id);
  commit();
}

function putOnSurface(e)
{
  const o = objs.get(sel);
  const st = findState(sel);
  const h = pick(e, o);

  surfaceMode = false;
  $('tSurface').classList.remove('on');

  if (!h)
    return toast('Nothing there to put it on.');

  placeOn(sel, surfaceFrame(h));
  writeBack(sel);
  commit();
}

function placeOn(id, f)
{
  const o = objs.get(id);
  const st = findState(id);
  const parent = o.parent;
  const target = f.point.addScaledVector(f.n, 0.15);

  // Panels and HUD anchors are flat and face the pilot, so they turn to lie on the surface; pieces keep their turn.
  if (st.kind === 'decal' || st.hud || st.kind === 'hud')
  {
    const qw = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.n);
    const pq = parent.getWorldQuaternion(new THREE.Quaternion()).invert();

    o.quaternion.copy(pq.multiply(qw));
  }

  o.updateWorldMatrix(true, true);

  const box = new THREE.Box3().setFromObject(o);
  const mid = box.isEmpty() ? o.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
  const wp = o.getWorldPosition(new THREE.Vector3()).add(target.sub(mid));

  o.position.copy(parent.worldToLocal(wp));
}

function stockTransform(st)
{
  if (st.kind === 'piece')
    return { pos: D.cockpits.get(st.ref.cockpit).ed.pieces.get(st.ref.key).center.slice(), quat: [0, 0, 0, 1], scale: [1, 1, 1] };

  const hud = stockHud(S.target);
  const s = [...hud.items, ...hud.groups].find((x) => x.id === st.id);

  return s ? { pos: s.pos, quat: s.quat, scale: s.scale } : null;
}

function duplicate(mirror = false)
{
  const st = sel && findState(sel);

  if (!st || st.kind === 'hud' || st.hud)
    return toast('HUD anchors are part of the cockpit and can\'t be copied.');

  const c = JSON.parse(JSON.stringify(st));

  c.id = uid();

  if (mirror)
  {
    const m = new THREE.Matrix4().compose(new THREE.Vector3().fromArray(st.pos), new THREE.Quaternion().fromArray(st.quat), new THREE.Vector3().fromArray(st.scale));

    m.premultiply(new THREE.Matrix4().makeScale(-1, 1, 1));

    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();

    m.decompose(p, q, s);
    c.pos = p.toArray();
    c.quat = q.toArray();
    c.scale = s.toArray();
    c.name = st.name.replace(/( \(mirror\))?$/, ' (mirror)');
  }
  else
  {
    c.pos = st.pos.map((v, a) => (a === 0 ? v + 3 : v));
    c.name = st.name + ' copy';
  }

  S.items.push(c);
  rebuildScene();
  select(c.id);
  commit();
}

function removeSel()
{
  const st = sel && findState(sel);

  if (!st)
    return;

  if (st.kind === 'hud' || st.hud)
    return setHudRemoved(st.id, true);

  S.items = S.items.filter((i) => i !== st);
  select(null);
  rebuildScene();
  commit();
}

function addPieces(cid, keys)
{
  const added = keys.map((k) => pieceItem(cid, k)).filter(Boolean);

  S.items.push(...added);
  rebuildScene();

  if (added.length === 1)
    select(added[0].id);

  commit();
  toast(added.length === 1 ? `Added ${added[0].name}.` : `Added ${added.length} pieces from the ${labelOf(cid)} cockpit.`, 2200);
}

function refreshUi()
{
  $('bUndo').disabled = hist.i <= 0;
  $('bRedo').disabled = hist.i >= hist.stack.length - 1;
  renderOutliner();
  renderProps();
  renderSections();
  renderHud();
  scheduleBudget();

  const st = sel && findState(sel);

  $('status').textContent = surfaceMode ? 'Click a surface to put the selection on it (Esc cancels).'
    : (st ? `${st.name}${st.kind === 'hud' ? ' (HUD part)' : (st.hud ? ' (HUD group)' : '')}` : 'Click a piece to select it. Right-drag to look around.');
}

function renderOutliner()
{
  const li = (st, cls = '') => `<li data-id="${st.id}" class="${cls} ${st.id === sel ? 'sel' : ''}">` +
    (st.kind ? `<button class="eye" data-vis="${st.id}" title="${st.visible === false ? 'Left out of the build: click to include' : 'Included: click to leave out'}">${st.visible === false ? '◌' : '●'}</button>` : '<span class="eye">▾</span>') +
    `<span class="n">${esc(st.name)}</span>${st.removed ? '<span class="tag">removed</span>' : ''}</li>`;

  $('outHud').innerHTML = S.groups.map((g) => li(g) + S.items.filter((i) => i.group === g.id).map((i) => li(i, 'sub')).join('')).join('');
  $('outPieces').innerHTML = S.items.filter((i) => i.kind === 'piece').map((i) => li(i)).join('') || '<li class="hint">No pieces yet: add some from Parts.</li>';
  $('outDecals').innerHTML = S.items.filter((i) => i.kind === 'decal').map((i) => li(i)).join('') || '<li class="hint">Drag a texture section onto the cockpit.</li>';
}

function onOutliner(e)
{
  const vis = e.target.closest('[data-vis]')?.dataset.vis;

  if (vis)
  {
    const st = findState(vis);

    st.visible = st.visible === false;

    if (st.kind === 'hud' && !st.visible)
      toast('A hidden HUD part is only hidden here: the game still draws it where it sits.');

    rebuildScene();
    commit();

    return;
  }

  const id = e.target.closest('li[data-id]')?.dataset.id;
  const st = id && findState(id);

  if (st && hudRemoved(st))
    return setHudRemoved(st.removed ? id : st.group, false);

  if (id)
    select(id);
}

function renderProps(live = false)
{
  const el = $('props');
  const st = sel && findState(sel);
  const o = sel && objs.get(sel);

  if (live && o && el.dataset.id === sel)
  {
    const e = new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ');

    const vals = {
      px: o.position.x,
      py: o.position.y,
      pz: -o.position.z,
      rx: THREE.MathUtils.radToDeg(e.x),
      ry: THREE.MathUtils.radToDeg(e.y),
      rz: THREE.MathUtils.radToDeg(e.z),
      sx: o.scale.x,
      sy: o.scale.y,
      sz: o.scale.z
    };

    for (const [k, v] of Object.entries(vals))
      if (el.querySelector(`[data-f=${k}]`))
        el.querySelector(`[data-f=${k}]`).value = fmt(v, k[0] === 's' ? 3 : 1);

    return;
  }

  el.dataset.id = sel ?? '';

  if (!st || !o)
  {
    const c = D.cockpits.get(S.target);

    el.innerHTML = c ? `<h3>Cockpit</h3>
      <div class="hint">Building into <b>${esc(labelOf(c.id))}</b> (<code>${c.id}</code>): ${c.pieces.length} stock pieces, ${c.named.length} named parts, ${cockpitSlots(c.hob, c.hmt, c.path).length} texture slots.</div>
      <div class="hint">Nothing selected. Click a piece in the view, or add pieces from <b>Parts</b>.</div>
      <div class="row"><button id="pReset" title="Start again from this cockpit's stock pieces">Start over</button><button id="pClear" title="Remove every piece, keep the HUD anchors">Remove all pieces</button></div>` : '';

    $('pReset')?.addEventListener('click', async () => {
      if (await ask('Start over from the stock cockpit? Undo can bring your work back.', 'Start over')) { const h = hist.stack.slice(0, hist.i + 1); newProject(S.target); hist.stack = [...h, ...hist.stack]; hist.i = hist.stack.length - 1; refreshUi(); }
    });

    $('pClear')?.addEventListener('click', () => { S.items = S.items.filter((i) => i.kind === 'hud'); rebuildScene(); commit(); });

    return;
  }

  const e = new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ');
  const isHud = st.kind === 'hud' || !!st.hud;
  const size = Math.log2(Math.abs(o.scale.x * o.scale.y * o.scale.z) ** (1 / 3) || 1);
  const kind = st.hud ? 'HUD group' : (st.kind === 'hud' ? 'HUD part' : (st.kind === 'decal' ? 'Texture panel' : 'Piece'));
  let extra = '';

  if (st.hud)
    extra = `<div class="hint">${esc(hudHint(st.hud))}</div><div class="hint">Parts: ${S.items.filter((i) => i.group === st.id).map((i) => `<code>${esc(i.name)}</code>`).join(' ')}</div>`;
  else if (st.kind === 'hud')
    extra = `<div class="hint">${esc(hudHint(hudGroupOf(st.name).id))}</div>`;
  else if (st.kind === 'piece')
    extra = `<div class="hint">From the ${esc(labelOf(st.ref.cockpit))} cockpit · ${itemTris(st).length} triangles</div>` +
      (st.override ? `<div class="row"><span>Repainted: ${esc(texName(st.override))}</span><button class="fixed" id="pUnpaint">Undo repaint</button></div>` : '');
  else if (st.kind === 'decal')
    extra = `<div class="hint">Image: ${esc(texName(st.ref.key))}. Click a section in Textures to swap it.</div>
      <div class="row"><button id="pFlipH">Flip ↔</button><button id="pFlipV">Flip ↕</button><button id="pFit" title="Make the panel the shape of its image">Fit shape</button></div>`;

  el.innerHTML = `<h3>${kind}</h3>
    <div class="row props"><input type="text" id="pName" value="${esc(st.name)}" ${st.kind === 'hud' ? 'disabled' : ''}></div>
    ${extra}
    <div class="xyz"><span></span><span>right</span><span>up</span><span>forward</span></div>
    <div class="xyz"><label>Position</label><input type="number" step="0.5" data-f="px" value="${fmt(o.position.x)}"><input type="number" step="0.5" data-f="py" value="${fmt(o.position.y)}"><input type="number" step="0.5" data-f="pz" value="${fmt(-o.position.z)}"></div>
    <div class="xyz"><span></span><span>pitch</span><span>yaw</span><span>roll</span></div>
    <div class="xyz"><label>Turn °</label><input type="number" step="5" data-f="rx" value="${fmt(THREE.MathUtils.radToDeg(e.x))}"><input type="number" step="5" data-f="ry" value="${fmt(THREE.MathUtils.radToDeg(e.y))}"><input type="number" step="5" data-f="rz" value="${fmt(THREE.MathUtils.radToDeg(e.z))}"></div>
    <div class="xyz"><label>Scale</label><input type="number" step="0.05" data-f="sx" value="${fmt(o.scale.x, 3)}"><input type="number" step="0.05" data-f="sy" value="${fmt(o.scale.y, 3)}"><input type="number" step="0.05" data-f="sz" value="${fmt(o.scale.z, 3)}"></div>
    <div class="row props"><label>Size</label><input type="range" id="pSize" min="-4" max="5" step="0.01" value="${size}"><button class="fixed icon" id="pHalf" title="Half size">½</button><button class="fixed icon" id="pDouble" title="Double size">2×</button></div>
    <div class="row"><button id="pDup" ${isHud ? 'disabled' : ''} title="Duplicate (Ctrl+D)">Duplicate</button><button id="pMir" ${isHud ? 'disabled' : ''} title="Mirrored copy on the other side (M)">Mirror copy</button></div>
    <div class="row"><button id="pResetT" ${st.kind === 'decal' ? 'disabled' : ''} title="Back to where the game had it">Reset</button><button id="pDel" title="${isHud ? 'Remove: shrinks it to a point so nothing shows (Del)' : 'Delete (Del)'}">${isHud ? 'Remove' : 'Delete'}</button></div>`;

  el.querySelectorAll('[data-f]').forEach((inp) => inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);

    if (!Number.isFinite(v))
      return;

    const f = inp.dataset.f;

    if (f[0] === 'p')
      o.position[{ px: 'x', py: 'y', pz: 'z' }[f]] = f === 'pz' ? -v : v;
    else if (f[0] === 's')
      o.scale[{ sx: 'x', sy: 'y', sz: 'z' }[f]] = Math.abs(v) < 1e-3 ? 1e-3 * Math.sign(v || 1) : v;
    else
    {
      const eu = new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ');

      eu[{ rx: 'x', ry: 'y', rz: 'z' }[f]] = THREE.MathUtils.degToRad(v);
      o.quaternion.setFromEuler(eu);
    }

    writeBack(sel);
    commit();
  }));

  const sizeTo = (k) => { o.scale.multiplyScalar(k); writeBack(sel); };
  let size0 = size;

  $('pSize').addEventListener('input', (ev) => { const v = +ev.target.value; sizeTo(2 ** (v - size0)); size0 = v; renderProps(true); });
  $('pSize').addEventListener('change', () => commit());
  $('pHalf').addEventListener('click', () => { sizeTo(0.5); commit(); });
  $('pDouble').addEventListener('click', () => { sizeTo(2); commit(); });
  $('pDup').addEventListener('click', () => duplicate(false));
  $('pMir').addEventListener('click', () => duplicate(true));
  $('pDel').addEventListener('click', removeSel);

  $('pResetT').addEventListener('click', () => {
    const t = stockTransform(st);
    if (t) { Object.assign(st, t); rebuildScene(); commit(); }
  });

  $('pName').addEventListener('change', (ev) => { st.name = ev.target.value || st.name; commit(); });
  $('pUnpaint')?.addEventListener('click', () => { delete st.override; rebuildScene(); commit(); });
  $('pFlipH')?.addEventListener('click', () => { st.scale[0] *= -1; rebuildScene(); commit(); });
  $('pFlipV')?.addEventListener('click', () => { st.scale[1] *= -1; rebuildScene(); commit(); });
  $('pFit')?.addEventListener('click', () => { const m = Math.max(Math.abs(st.scale[0]), Math.abs(st.scale[1])); st.scale[0] = Math.sign(st.scale[0]) * m; st.scale[1] = Math.sign(st.scale[1]) * m; rebuildScene(); commit(); });
}

const hudHint = (g) => ({
  radar: 'ckp_ra: the game draws the radar here.',
  health: 'ckp_sh / ckp_li: the health display (shield and life).',
  weapon: 'ckp_sy, ckp_kr and ckp_n*: the secondary-weapon icon and its digits.',
  lights: 'ckpg*: the cockpit\'s blinking lights.',
}[g] ?? 'A named part of the cockpit the game addresses by name.');

// The game finds the HUD anchors and lights by name in the model it loads, so they can be moved or shrunk away but not copied from another cockpit.
const hudRemoved = (st) => !!st && (st.removed || (st.group && findState(st.group)?.removed));

function setHudRemoved(id, removed, frame = null)
{
  const st = findState(id);

  if (!st)
    return;

  if (!removed && st.group && findState(st.group)?.removed)
  {
    // Putting back one part of a removed group: the group comes back with only that part.
    const g = findState(st.group);

    g.removed = false;
    S.items.filter((i) => i.group === g.id && i !== st).forEach((i) => { i.removed = true; });
  }

  st.removed = removed || undefined;

  if (st.hud)
    S.items.filter((i) => i.group === st.id).forEach((i) => { delete i.removed; });

  rebuildScene();

  if (!removed)
  {
    if (frame)
    {
      placeOn(id, frame);
      writeBack(id);
    }

    select(id);
  }
  else if (sel === id || S.items.some((i) => i.id === sel && i.group === id))
    select(null);

  commit();

  if (removed)
    toast(`${st.name} removed: it shrinks to a point, so the game draws nothing there. Put it back from HUD & lights.`);
}

function viewCentreFrame()
{
  ray.setFromCamera(new THREE.Vector2(0, 0), camera);

  const hit = ray.intersectObjects(editRoot.children, true).find((h) => h.object.visible && h.object.userData.id);

  if (hit)
    return surfaceFrame(hit);

  const camPos = camera.getWorldPosition(new THREE.Vector3());

  return { point: camPos.clone().addScaledVector(ray.ray.direction, 60), n: ray.ray.direction.clone().negate() };
}

function hudCards()
{
  const c = D.cockpits.get(S.target);
  const cards = [];

  for (const g of S.groups)
  {
    const members = S.items.filter((i) => i.group === g.id);

    if (g.hud !== 'lights')
      cards.push({
        id: g.id,
        name: g.name,
        sub: members.map((m) => m.name).join(' '),
        removed: !!g.removed,
        tris: members.flatMap((m) => itemTris(m).map((t) => ({ ...t, p: t.p.map((p) => p.map((v, a) => v + m.pos[a])) })))
      });
    else
      for (const m of members)
        cards.push({ id: m.id, name: 'Light ' + m.name.replace(/^ckpg/, ''), sub: m.name, removed: hudRemoved(m), tris: itemTris(m) });
  }

  return { c, cards };
}

function renderHud()
{
  if (!D.rom || !S.target)
    return;

  const { c, cards } = hudCards();
  const sig = JSON.stringify([S.target, cards.map((k) => [k.id, k.removed])]);
  const grid = $('hudGrid');

  if (grid.dataset.sig === sig)
    return;

  grid.dataset.sig = sig;
  grid.innerHTML = '';

  for (const k of cards)
  {
    const card = document.createElement('div');

    card.className = 'card hudCard' + (k.removed ? ' off' : '');
    card.draggable = true;
    card.title = k.removed ? `${k.sub}: click to put it in the middle of the view, or drag it onto a surface` : `${k.sub}: click to select it, drag it onto a surface to move it there`;
    card.innerHTML = `<img alt=""><div>${esc(k.name)}</div><div class="st">${k.removed ? 'removed' : 'in cockpit'}</div>` +
      (k.removed ? '' : '<button class="x" title="Remove">×</button>');
    card.querySelector('img').src = thumbForTris(`hud|${S.target}|${k.id}`, k.tris, null);
    card.addEventListener('click', () => (k.removed ? setHudRemoved(k.id, false, viewCentreFrame()) : select(k.id)));
    card.querySelector('.x')?.addEventListener('click', (e) => { e.stopPropagation(); setHudRemoved(k.id, true); });
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-hud', k.id); e.dataTransfer.effectAllowed = 'move'; });
    grid.append(card);
  }

  const lights = [...D.cockpits.values()].map((x) => `${labelOf(x.id)} ${x.named.filter((n) => n.group === 'lights').length}`).join(' · ');

  $('hudInfo').innerHTML = `These are the <b>${esc(labelOf(c.id))}</b> cockpit's own: the game finds them by name in the model it builds into, so they can be moved, scaled or removed, but not copied or borrowed from another ship. Blinking lights per cockpit: ${esc(lights)}.`;
}

let thumbR = null;
const thumbs = new Map();

function thumbFor(cid, key)
{
  const e = D.cockpits.get(cid).ed.pieces.get(key);

  return thumbForTris(cid + '|' + key, e.tris, e.center, `p|${cid}|${key}|`);
}

// Seen from the pilot's side of the piece (center: where it sits relative to the eye, or null for head-on).
function thumbForTris(ck, tris, center, geoKey = null)
{
  if (thumbs.has(ck))
    return thumbs.get(ck);

  if (!thumbR)
  {
    thumbR = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    thumbR.outputColorSpace = THREE.LinearSRGBColorSpace;
    thumbR.setSize(120, 90, false);
  }

  const sc = new THREE.Scene();

  sc.background = new THREE.Color(0x1e232b);

  const mesh = meshFromTris(tris, geoKey);

  sc.add(mesh);
  mesh.geometry.computeBoundingSphere();

  const bs = mesh.geometry.boundingSphere;
  const r = Math.max(0.5, bs.radius);

  mesh.position.copy(bs.center).negate();

  const ctr = new THREE.Vector3(...(center ?? [0, 0, -1e6]));
  const dir = ctr.length() > r * 1.2 ? ctr.clone().normalize() : new THREE.Vector3(-0.4, -0.5, -1).normalize();
  const cam = new THREE.PerspectiveCamera(40, 4 / 3, r * 0.05, r * 20);

  cam.position.copy(dir.multiplyScalar(-r * 2.8));
  cam.lookAt(0, 0, 0);
  thumbR.render(sc, cam);

  const url = thumbR.domElement.toDataURL();

  thumbs.set(ck, url);

  return url;
}

function renderLibrary()
{
  const cid = $('selSrc').value;
  const c = D.cockpits.get(cid);

  if (!c)
    return;

  $('srcInfo').innerHTML = `${c.pieces.length} pieces, ${c.triCount} triangles. Click one to add it where it sits in its own cockpit (lined up on the pilot's eye).
    <div class="xyz" title="The pilot's eye in this model's units: ${c.eyeSource === 'table' ? 'read from the game\'s cockpit table' : (c.eyeSource === 'known' ? 'checked in game' : 'estimated from the model (adjust if pieces sit wrong)')}">
      <label>Eye (${c.eyeSource === 'estimate' ? 'guess' : 'game'})</label><input type="number" id="eyeX" value="${fmt(c.eye[0], 0)}"><input type="number" id="eyeY" value="${fmt(c.eye[1], 0)}"><input type="number" id="eyeZ" value="${fmt(c.eye[2], 0)}"></div>`;

  ['eyeX', 'eyeY', 'eyeZ'].forEach((id, a) => $(id).addEventListener('change', (ev) => setEye(cid, a, +ev.target.value)));

  const grid = $('pieceGrid');

  grid.innerHTML = '';

  for (const p of c.pieces)
  {
    const card = document.createElement('div');

    card.className = 'card';
    card.title = `${p.name}: ${p.tris.length} triangles`;
    card.innerHTML = `<img alt=""><div>${p.tris.length} tris</div>`;
    card.addEventListener('click', () => addPieces(cid, [p.key]));
    grid.append(card);
  }

  const cards = [...grid.children];
  let i = 0;

  const step = () => {
    const t0 = performance.now();

    while (i < cards.length && performance.now() - t0 < 12)
    {
      cards[i].querySelector('img').src = thumbFor(cid, c.pieces[i].key);
      i++;
    }

    if (i < cards.length && $('selSrc').value === cid)
      requestAnimationFrame(step);
  };

  requestAnimationFrame(step);
}

function setEye(cid, axis, v)
{
  const c = D.cockpits.get(cid);

  if (!Number.isFinite(v))
    return;

  const old = new Map([...c.ed.pieces].map(([k, e]) => [k, e.center]));
  const oldNamed = new Map([...c.ed.named].map(([k, e]) => [k, e.center]));

  c.eye[axis] = v;
  prepCockpit(c);
  thumbs.clear();
  geoCache.clear();

  // Everything from this cockpit moves with its eye, as if it had been placed after the change.
  for (const it of S.items)
    if (it.kind === 'piece' && it.ref.cockpit === cid && old.has(it.ref.key))
    {
      const n = c.ed.pieces.get(it.ref.key).center;

      it.pos = it.pos.map((p, a) => p + n[a] - old.get(it.ref.key)[a]);
    }

  if (cid === S.target)
    for (const g of S.groups)
    {
      const m = S.items.find((i) => i.group === g.id);

      if (m && oldNamed.has(m.ref.name))
        g.pos = g.pos.map((p, a) => p + c.ed.named.get(m.ref.name).center[a] - oldNamed.get(m.ref.name)[a]);
    }

  rebuildScene();
  commit();
  renderLibrary();
}

let cutKey = null;
let cutRect = null;

async function renderTexSources()
{
  const src = $('selTexSrc').value;
  let keys = [];

  if (src === '__cockpits')
    keys = [...D.cockpits.values()].flatMap((c) => c.hmt.textures.map((t, i) => texKey(c.path, i)));
  else if (src === '__uploads')
    keys = [...D.uploads.keys()].map((id) => 'u:' + id);
  else
  {
    const path = src.replace(/_HMT$/, '');
    const m = await loadHmt(path);

    keys = (m?.hmt.textures ?? []).map((t, i) => texKey(path, i));
  }

  const grid = $('texGrid');

  grid.innerHTML = keys.length ? '' : `<div class="hint">${src === '__uploads' ? 'Use “Image…” to add a picture of your own.' : 'No textures here.'}</div>`;

  for (const k of keys)
  {
    const img = getImage(k);

    if (!img)
      continue;

    const card = document.createElement('div');

    card.className = 'card' + (k === cutKey ? ' sel' : '');
    card.title = `${texName(k)} · ${img.w}×${img.h}`;
    card.append(imageCanvas(img, 64));
    card.insertAdjacentHTML('beforeend', `<div>${img.w}×${img.h}</div>`);
    card.title += ': click to cut sections from it, double-click to put the whole texture in the view';
    card.addEventListener('click', () => { cutKey = k; cutRect = null; grid.querySelectorAll('.card').forEach((x) => x.classList.toggle('sel', x === card)); drawCut(); });
    card.addEventListener('dblclick', () => { cutKey = k; cutRect = null; placeFromCutter(); });
    grid.append(card);
  }
}

function cutZoom(img)
{
  return Math.max(1, Math.min(Math.floor(256 / img.w), Math.floor(320 / img.h)) || 1);
}

function drawCut()
{
  const img = getImage(cutKey);
  const cv = $('cut');

  ['bSecPlace', 'bSecAdd', 'bSecWhole', 'bSecGrid'].forEach((id) => { $(id).disabled = !img; });

  if (!img)
    return;

  const z = cutZoom(img);

  cv.width = img.w * z;
  cv.height = img.h * z;

  const x = cv.getContext('2d');

  x.imageSmoothingEnabled = false;
  x.clearRect(0, 0, cv.width, cv.height);
  x.drawImage(imageCanvas(img), 0, 0, cv.width, cv.height);
  x.lineWidth = 1;

  for (const s of S.sections)
  {
    const at = s.key.lastIndexOf('@');

    if (s.key.startsWith('c:') && s.key.slice(2, at) === cutKey)
    {
      const [rx, ry, rw, rh] = s.key.slice(at + 1).split(',').map(Number);

      x.strokeStyle = 'rgba(95,179,255,.7)';
      x.strokeRect(rx * z + 0.5, ry * z + 0.5, rw * z - 1, rh * z - 1);
    }
  }

  if (cutRect)
  {
    const [rx, ry, rw, rh] = cutRect;

    x.strokeStyle = '#f0a63a';
    x.lineWidth = 2;
    x.strokeRect(rx * z + 1, ry * z + 1, rw * z - 2, rh * z - 2);
    $('cutInfo').textContent = `${texName(cutKey)}: box at ${rx},${ry}, ${rw}×${rh} pixels. “Place in view” puts this part in the cockpit.`;
  }
  else
    $('cutInfo').textContent = `${texName(cutKey)} (${img.w}×${img.h}): “Place in view” puts the whole texture in the cockpit, or drag a box over just the part you want first.`;
}

function bindCutter()
{
  const cv = $('cut');
  let start = null;

  const px = (e) => {
    const img = getImage(cutKey);
    const r = cv.getBoundingClientRect();
    const z = cutZoom(img);

    return [
      Math.max(0, Math.min(img.w, Math.round((e.clientX - r.left) * (cv.width / r.width) / z))),
      Math.max(0, Math.min(img.h, Math.round((e.clientY - r.top) * (cv.height / r.height) / z)))
    ];
  };

  cv.addEventListener('pointerdown', (e) => {
    if (!cutKey)
      return;

    start = px(e);
    cv.setPointerCapture(e.pointerId);
  });

  cv.addEventListener('pointermove', (e) => {
    if (!start)
      return;

    const p = px(e);
    const x0 = Math.min(start[0], p[0]);
    const y0 = Math.min(start[1], p[1]);

    cutRect = [x0, y0, Math.max(1, Math.abs(p[0] - start[0])), Math.max(1, Math.abs(p[1] - start[1]))];
    drawCut();
  });

  cv.addEventListener('pointerup', () => { start = null; });
}

function placeFromCutter()
{
  const img = getImage(cutKey);

  if (!img)
    return;

  const rect = cutRect ?? [0, 0, img.w, img.h];
  const whole = rect[0] === 0 && rect[1] === 0 && rect[2] === img.w && rect[3] === img.h;
  const key = whole ? cutKey : `c:${cutKey}@${rect.join(',')}`;
  const sec = S.sections.find((x) => x.key === key) ?? addSection(rect);

  placeDecal(sec, null, null, viewCentreFrame());
  drawCut();
  toast('Placed in the middle of the view. Move it with the arrows or “Put on surface” (F), resize it with Size.');
}

function addSection(rect, name)
{
  const img = getImage(cutKey);
  const whole = !rect || (rect[0] === 0 && rect[1] === 0 && rect[2] === img.w && rect[3] === img.h);
  const key = whole ? cutKey : `c:${cutKey}@${rect.join(',')}`;

  if (S.sections.some((s) => s.key === key))
    return null;

  const s = { id: uid(), key, name: name ?? (texName(cutKey) + (whole ? '' : ` ${rect[2]}×${rect[3]}`)) };

  S.sections.push(s);

  return s;
}

function renderSections()
{
  const grid = $('secGrid');

  if (grid.dataset.sig === JSON.stringify(S.sections))
    return;

  grid.dataset.sig = JSON.stringify(S.sections);
  grid.innerHTML = S.sections.length ? '' : '<div class="hint">None yet.</div>';

  for (const s of S.sections)
  {
    const img = getImage(s.key);

    if (!img)
      continue;

    const card = document.createElement('div');

    card.className = 'card secTile';
    card.draggable = true;
    card.title = `${s.name} (${img.w}×${img.h}): click to put it in the middle of the view, drag it onto a surface, or Shift-click to put it on the selected panel or piece`;
    card.append(imageCanvas(img, 64));
    card.insertAdjacentHTML('beforeend', `<div>${esc(s.name.length > 16 ? s.name.slice(0, 15) + '…' : s.name)}</div><button class="x" title="Remove section">×</button>`);
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-section', s.id); e.dataTransfer.effectAllowed = 'copy'; });
    card.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); S.sections = S.sections.filter((x) => x !== s); commit(); drawCut(); });

    card.addEventListener('click', (e) => {
      const st = sel && findState(sel);

      if (!e.shiftKey)
        return placeDecal(s, null, null, viewCentreFrame());

      if (st?.kind === 'decal')
      {
        st.ref = { key: s.key, aspect: img.h / img.w };
        st.name = s.name;
        rebuildScene();
        commit();
      }
      else if (st?.kind === 'piece')
      {
        st.override = s.key;
        rebuildScene();
        commit();
        toast('Repainted the selected piece with this section.');
      }
      else
        toast('Select a panel or piece first, then Shift-click a section to put its image on it.');
    });

    grid.append(card);
  }
}

let budgetT = 0;

function scheduleBudget()
{
  clearTimeout(budgetT);
  budgetT = setTimeout(updateBudget, 200);
}

function collectTris()
{
  const out = [];
  const v = new THREE.Vector3();

  editRoot.updateMatrixWorld(true);

  for (const it of S.items)
  {
    if (it.kind === 'hud' || it.visible === false)
      continue;

    const o = objs.get(it.id);

    if (!o)
      continue;

    const M = o.matrixWorld;
    const flip = M.determinant() < 0;

    for (const t of itemTris(it))
    {
      const p = t.p.map((q) => v.fromArray(q).applyMatrix4(M).toArray());
      const ord = flip ? [0, 2, 1] : [0, 1, 2];

      out.push({ p: ord.map((k) => p[k]), uv: t.uv && ord.map((k) => t.uv[k]), col: ord.map((k) => t.col[k]), tex: t.tex });

      // Panels are drawn from both sides: which way the game culls isn't known, and the back keeps them visible from any angle.
      if (it.kind === 'decal')
        out.push({ p: [2, 1, 0].map((k) => p[ord[k]]), uv: [2, 1, 0].map((k) => t.uv[ord[k]]), col: [2, 1, 0].map((k) => t.col[ord[k]]), tex: t.tex });
    }
  }

  return out;
}

function collectNamed()
{
  const map = new Map();
  const v = new THREE.Vector3();
  const c = D.cockpits.get(S.target);

  editRoot.updateMatrixWorld(true);

  for (const it of S.items)
  {
    if (it.kind !== 'hud')
      continue;

    const o = objs.get(it.id);
    const n = c.ed.named.get(it.ref.name);

    if (!o || !n)
      continue;

    // A removed anchor or light keeps its place in the file but shrinks to one point, so nothing of it shows.
    if (hudRemoved(it))
    {
      const p = o.getWorldPosition(new THREE.Vector3()).toArray();

      map.set(it.ref.name, n.verts.map(() => p));
    }
    else
      map.set(it.ref.name, n.verts.map((p) => v.fromArray(p).applyMatrix4(o.matrixWorld).toArray()));
  }

  return map;
}

function targetInfo()
{
  const c = D.cockpits.get(S.target);

  return { ...c, eye: c.eye, scale: c.scale };
}

function updateBudget()
{
  if (!D.rom || !S.target)
    return;

  const c = D.cockpits.get(S.target);
  const tris = dedupeTextures(collectTris(), getImage, c.path);
  const slots = cockpitSlots(c.hob, c.hmt, c.path);
  const usage = textureUsage(tris);

  const at = new Map();
  const faces = [];
  const k = 1 / c.scale;

  for (const t of tris)
  {
    const idx = t.p.map((p) => {
      const key = p.map((x) => Math.round(x * k)).join(',');

      if (!at.has(key))
        at.set(key, at.size);

      return at.get(key);
    });

    if (new Set(idx).size === 3)
      faces.push({ idx, mat: t.tex ?? '', colors: t.col, uvs: t.uv });
  }

  const named = c.named.reduce((s, n) => s + c.hob.objects[0].lods[0][n.node][n.j].faces.length, 0);
  const nf = pairQuads(faces).length + named;
  const fr = nf / FACE_LIMIT;

  $('bFaces').textContent = `${nf} / ${FACE_LIMIT}`;
  $('mFaces').className = 'meter' + (fr > 1 ? ' bad' : (fr > 0.85 ? ' warn' : ''));
  $('mFaces').firstElementChild.style.width = Math.min(100, fr * 100) + '%';

  const nt = usage.size;

  const greyN = slots.filter((x) => x.grey).length;

  $('bTex').textContent = `${nt} / ${slots.length} slots` + (greyN ? ` (${greyN} greyscale)` : '');
  $('mTex').className = 'meter' + (nt > slots.length ? ' warn' : '');
  $('mTex').firstElementChild.style.width = Math.min(100, (nt / Math.max(1, slots.length)) * 100) + '%';

  const w = [];

  if (fr > 1)
    w.push(`<div class="warn bad">Over the game's ${FACE_LIMIT}-face limit: it would run out of memory. Remove or simplify pieces.</div>`);

  if (greyN && [...usage.keys()].filter((key) => {
    const im = getImage(key);

    if (!im)
      return false;

    for (let i = 0; i < im.rgba.length; i += 16)
      if (Math.abs(im.rgba[i] - im.rgba[i + 1]) > 12 || Math.abs(im.rgba[i + 1] - im.rgba[i + 2]) > 12)
        return true;

    return false;
  }).length > slots.length - greyN && nt <= slots.length)
    w.push(`<div class="warn">Colour textures outnumber the colour slots, so some will share an atlas.</div>`);

  if (nt > slots.length)
    w.push(`<div class="warn">More textures than slots: the extras will share an atlas at lower resolution.</div>`);

  $('budgetWarn').innerHTML = w.join('');
}

function showPlan()
{
  const c = D.cockpits.get(S.target);
  const tris = dedupeTextures(collectTris(), getImage, c.path);
  const slots = cockpitSlots(c.hob, c.hmt, c.path);
  const tp = planTextures(textureUsage(tris), slots, getImage, S.pinned);
  const list = $('planList');

  list.innerHTML = '';

  const assigned = new Map();

  for (const p of tp.plan)
    for (const it of p.items)
      assigned.set(it.key, p);

  for (const t of tp.order)
  {
    const p = assigned.get(t.key);
    const cv = imageCanvas(t.img, 52);
    const pinned = S.pinned.includes(t.key);
    const row = document.createElement('div');

    row.style.display = 'contents';
    row.append(cv);
    row.insertAdjacentHTML('beforeend', `<div><b>${esc(texName(t.key))}</b> ${t.img.w}×${t.img.h}<br><span class="hint">${p ? `→ ${p.atlas ? 'shared atlas in ' : ''}slot ${p.slot.w}×${p.slot.h} ${p.slot.fmt}${p.slot.own === t.key ? ' (its own)' : ''}${p.slot.grey && t.color ? ' <span class="bad">greyscale</span>' : ''}` : '<span class="bad">no slot</span>'}</span></div>`);

    const b = document.createElement('button');

    b.textContent = pinned ? 'Unpin' : 'Pin';
    b.className = pinned ? 'on' : '';
    b.addEventListener('click', () => { S.pinned = pinned ? S.pinned.filter((k) => k !== t.key) : [...S.pinned, t.key]; commit(); showPlan(); });
    row.append(b);
    list.append(row);
  }

  if (!tp.order.length)
    list.innerHTML = '<div class="hint">No textured faces yet.</div>';

  for (const wv of tp.warnings)
    list.insertAdjacentHTML('beforeend', `<div class="warn" style="grid-column:1/-1">${esc(wv)}</div>`);

  $('mPlan').classList.add('on');
}

let lastBuild = null;

function outName()
{
  return $('cOut').value === '__new' ? 'c_' + $('cNewId').value.trim().toLowerCase() : S.target;
}

function runCompile()
{
  const target = targetInfo();
  const res = compileCockpit({ target, tris: collectTris(), named: collectNamed(), getImage, pinned: S.pinned });
  const r = res.report;

  lastBuild = res;
  $('cReport').innerHTML = `<div class="stat"><span>Faces</span><span class="${r.ok ? '' : 'bad'}">${r.faces} / ${FACE_LIMIT}</span></div>` +
    `<div class="stat"><span>Texture slots written</span><span>${r.slots.filter((s) => !s.kept).length} (+${r.slots.filter((s) => s.kept).length} kept as stock)</span></div>` +
    r.warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('');

  const idOk = $('cOut').value !== '__new' || /^[a-z0-9_]{1,9}$/.test($('cNewId').value.trim()) && !/\d$/.test($('cNewId').value.trim());

  $('cBuild').disabled = !r.ok || !idOk;
  $('cPreview').disabled = false;

  return res;
}

function openCompile()
{
  $('cOut').innerHTML = `<option value="${S.target}">${esc(labelOf(S.target))} cockpit (${S.target})</option><option value="__new">A new ship's cockpit (c_&lt;ship id&gt;)</option>`;
  $('cNewRow').hidden = true;
  outHint();
  $('mCompile').classList.add('on');
  runCompile();
}

function outHint()
{
  const isNew = $('cOut').value === '__new';

  $('cNewRow').hidden = !isNew;
  $('cOutHint').textContent = isNew
    ? `For a ship made with the Explorer's “New ship from this craft” from the ${labelOf(S.target)}: the mod adds pl_crafts/c_<id> as a patched copy of ${S.target}. Ship ids are 1-9 of a-z 0-9 _ and don't end in a digit.`
    : `Replaces the ${labelOf(S.target)}'s cockpit for every mission.`;
}

async function buildZip()
{
  const res = runCompile();

  if (!res.report.ok)
    return;

  const c = D.cockpits.get(S.target);
  const out = outName();
  const id = ($('cModId').value.trim() || 'my-cockpit').replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
  const name = $('cName').value.trim() || 'My Cockpit';
  const author = $('cAuthor').value.trim();
  const enc = new TextEncoder();
  const files = [];
  const at = (p) => `${id}/assets/pl_crafts/${p}`;

  files.push({
    name: `${id}/mod.json`,
    data: enc.encode(JSON.stringify({
      game_id: 'rs64',
      id,
      display_name: name,
      description: `A custom cockpit for the ${labelOf(S.target)}${out !== S.target ? ` (as ${out})` : ''}, made with the RS64 Cockpit Builder.`,
      version: '1.0.0',
      authors: author ? [author] : [],
      minimum_recomp_version: '0.0.0',
      enabled_by_default: true
    }, null, 2))
  });

  if (out !== S.target)
  {
    files.push({ name: at(`${out}_HOB.from`), data: enc.encode(`pl_crafts/${S.target}_HOB`) });
    files.push({ name: at(`${out}_HMT.from`), data: enc.encode(`pl_crafts/${S.target}_HMT`) });
  }

  files.push({ name: at(`${out}_HOB.bps`), data: RS.encodeBPS(c.hobBytes, res.hob) });
  files.push({ name: at(`${out}_HMT.bps`), data: RS.encodeBPS(c.hmtBytes, res.hmt) });
  files.push({ name: `${id}/source/cockpit_project.json`, data: enc.encode(JSON.stringify(projectFile())) });

  files.push({
    name: `${id}/README.txt`,
    data: enc.encode(`${name}\n\nUnzip this folder into the game's mods folder and turn it on in the Mods window (F6).\nThe .bps files patch your own copy of the game's ${S.target} cockpit model; they hold no game data.\nsource/cockpit_project.json reopens in the RS64 Cockpit Builder (Open project).\n`)
  });

  if (download(RS.zipStore(files), `${id}.zip`, 'application/zip'))
    toast(`Saved ${id}.zip: unzip it into the game's mods folder.`, 5000);
}

function download(data, name, type)
{
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');

  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);

  return true;
}

function ask(msg, yes = 'OK', no = 'Cancel')
{
  return new Promise((res) => {
    $('askText').textContent = msg;
    $('askYes').textContent = yes;
    $('askNo').textContent = no;
    $('mAsk').classList.add('on');

    const done = (v) => { $('mAsk').classList.remove('on'); $('askYes').onclick = $('askNo').onclick = null; res(v); };

    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
  });
}

function showPreview()
{
  const res = lastBuild ?? runCompile();
  const c = D.cockpits.get(S.target);
  const hob = RS.parseHOB(new DataView(res.hob.buffer, res.hob.byteOffset, res.hob.byteLength));
  const hmt = RS.parseHMT(new DataView(res.hmt.buffer, res.hmt.byteOffset, res.hmt.byteLength));
  const path = '__preview';

  D.models.set(path, { hmt });
  [...imgCache.keys()].filter((k) => k.includes(path)).forEach((k) => imgCache.delete(k));
  [...matCache.keys()].filter((k) => k.includes(path)).forEach((k) => matCache.delete(k));

  const parts = pickApart('preview', path, hob, hmt);
  const conv = (t) => ({ ...t, p: t.p.map((p) => toEditor(p, c.eye, c.scale)) });
  const tris = [...parts.pieces.flatMap((p) => p.tris), ...parts.named.flatMap((n) => n.tris)].map(conv);

  previewRoot.clear();
  previewRoot.add(meshFromTris(tris, null));
  editRoot.visible = false;
  gizmo.detach();
  boxHelper.visible = false;
  $('mCompile').classList.remove('on');
  $('status').textContent = 'Previewing the compiled cockpit as the game reads it. Click the view or press Esc to go back to editing.';
}

function endPreview()
{
  previewRoot.clear();
  editRoot.visible = true;
  select(sel, true);
}

function bindUi()
{
  $('bRom').addEventListener('click', () => $('fRom').click());
  $('bRom2').addEventListener('click', () => $('fRom').click());

  $('fRom').addEventListener('change', (e) => {
    if (e.target.files[0])
      openRomFile(e.target.files[0]);

    e.target.value = '';
  });

  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dragging'); }
  });

  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget)
      document.body.classList.remove('dragging');
  });

  document.addEventListener('drop', (e) => {
    document.body.classList.remove('dragging');

    const f = e.dataTransfer.files?.[0];

    if (!f)
      return;

    e.preventDefault();

    if (/\.(json|rs64cockpit)$/i.test(f.name))
      openProjectFile(f);
    else if (/^image\//.test(f.type))
      addUpload(f);
    else
      openRomFile(f);
  });

  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('#left .pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + b.dataset.tab));
  }));

  $('selTarget').addEventListener('change', async (e) => {
    const to = e.target.value;

    e.target.value = S.target;

    if (await ask(`Build into the ${labelOf(to)} cockpit? Your pieces stay; the HUD anchors and texture slots become that cockpit's.`, 'Switch'))
    {
      e.target.value = to;
      setTarget(to);
    }
  });

  $('selSrc').addEventListener('change', renderLibrary);
  $('bAddAll').addEventListener('click', () => { const cid = $('selSrc').value; addPieces(cid, [...D.cockpits.get(cid).ed.pieces.keys()]); });

  ['outHud', 'outPieces', 'outDecals'].forEach((id) => $(id).addEventListener('click', onOutliner));

  $('bUndo').addEventListener('click', () => travel(-1));
  $('bRedo').addEventListener('click', () => travel(1));
  $('bSave').addEventListener('click', () => download(JSON.stringify(projectFile()), 'cockpit.rs64cockpit.json', 'application/json'));
  $('bOpen').addEventListener('click', () => $('fProj').click());

  $('fProj').addEventListener('change', (e) => {
    if (e.target.files[0])
      openProjectFile(e.target.files[0]);

    e.target.value = '';
  });

  $('bCompile').addEventListener('click', openCompile);
  $('bPlan').addEventListener('click', showPlan);
  $('pClose').addEventListener('click', () => $('mPlan').classList.remove('on'));
  $('cClose').addEventListener('click', () => $('mCompile').classList.remove('on'));
  $('cOut').addEventListener('change', () => { outHint(); runCompile(); });
  $('cNewId').addEventListener('input', () => runCompile());
  $('cBuild').addEventListener('click', buildZip);
  $('cPreview').addEventListener('click', showPreview);

  $('tPilot').addEventListener('click', () => setMode('pilot'));
  $('tOrbit').addEventListener('click', () => setMode('orbit'));
  $('selAspect').addEventListener('change', resize);

  const gm = (m) => { gizmo.setMode(m); ['tMove', 'tRot', 'tScale'].forEach((id, i) => $(id).classList.toggle('on', ['translate', 'rotate', 'scale'][i] === m)); };

  $('tMove').addEventListener('click', () => gm('translate'));
  $('tRot').addEventListener('click', () => gm('rotate'));
  $('tScale').addEventListener('click', () => gm('scale'));

  const space = () => { gizmo.setSpace(gizmo.space === 'world' ? 'local' : 'world'); $('tSpace').textContent = gizmo.space === 'world' ? 'World' : 'Local'; };

  $('tSpace').addEventListener('click', space);

  $('tSnap').addEventListener('click', () => {
    const on = !$('tSnap').classList.contains('on');

    $('tSnap').classList.toggle('on', on);
    gizmo.setTranslationSnap(on ? 1 : null);
    gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(15) : null);
    gizmo.setScaleSnap(on ? 0.05 : null);
  });

  const surface = () => {
    if (!sel)
      return toast('Select something first, then click where it should go.');

    surfaceMode = !surfaceMode;
    $('tSurface').classList.toggle('on', surfaceMode);
    refreshUi();
  };

  $('tSurface').addEventListener('click', surface);
  $('tLabels').addEventListener('click', () => { showLabels = !showLabels; $('tLabels').classList.toggle('on', showLabels); });

  $('selTexSrc').addEventListener('change', renderTexSources);
  $('bUpload').addEventListener('click', () => $('fImg').click());

  $('fImg').addEventListener('change', (e) => {
    if (e.target.files[0])
      addUpload(e.target.files[0]);

    e.target.value = '';
  });

  $('bSecAdd').addEventListener('click', () => {
    if (!cutRect)
      return toast('Drag a box over the texture first.');

    addSection(cutRect) ? commit() : toast('That section is already saved.');
    drawCut();
  });

  $('bSecPlace').addEventListener('click', placeFromCutter);
  $('bSecWhole').addEventListener('click', () => { addSection(null) ? commit() : toast('Already saved.'); drawCut(); });

  $('bSecGrid').addEventListener('click', () => {
    const img = getImage(cutKey);
    const cols = Math.max(1, Math.min(16, +$('gridC').value | 0));
    const rows = Math.max(1, Math.min(16, +$('gridR').value | 0));
    let n = 0;

    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
      {
        const x0 = Math.round((c * img.w) / cols);
        const y0 = Math.round((r * img.h) / rows);
        const x1 = Math.round(((c + 1) * img.w) / cols);
        const y1 = Math.round(((r + 1) * img.h) / rows);

        if (x1 > x0 && y1 > y0 && addSection([x0, y0, x1 - x0, y1 - y0], `${texName(cutKey)} ${r + 1}.${c + 1}`))
          n++;
      }

    commit();
    drawCut();
    toast(`Cut into ${n} sections.`);
  });

  bindCutter();

  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') || !D.rom)
      return;

    const k = e.key.toLowerCase();

    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); travel(e.shiftKey ? 1 : -1); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); travel(1); return; }
    if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); $('bSave').click(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); duplicate(false); return; }

    if (e.ctrlKey || e.metaKey || e.altKey)
      return;

    if (k === 'escape')
    {
      if ($('mAsk').classList.contains('on'))
        return $('askNo').click();

      if (previewRoot.children.length)
        endPreview();
      else if (surfaceMode) { surfaceMode = false; refreshUi(); }
      else
        select(null);

      $('mCompile').classList.remove('on');
      $('mPlan').classList.remove('on');
    }
    else if ('wasdqe'.includes(k) && k.length === 1) { held.add(k); e.preventDefault(); }
    else if (k === '1')
      gm('translate');
    else if (k === '2')
      gm('rotate');
    else if (k === '3')
      gm('scale');
    else if (k === 'home')
      resetView();
    else if (k === 'x')
      space();
    else if (k === 'f')
      surface();
    else if (k === 'm')
      duplicate(true);
    else if (k === 'delete' || k === 'backspace')
      removeSel();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift')
      held.add('shift');
  });

  window.addEventListener('keyup', (e) => held.delete(e.key === 'Shift' ? 'shift' : e.key.toLowerCase()));
  window.addEventListener('blur', () => held.clear());
  $('tReset').addEventListener('click', resetView);

  try {
    window.addEventListener('beforeunload', (e) => {
      if (hist.stack.length > 1)
        e.preventDefault();
    });
  } catch { /* frame */ }
}

async function openProjectFile(f)
{
  if (!D.rom)
    return toast('Open your ROM first, then the project.');

  try {
    await loadProject(JSON.parse(await f.text()));
    toast('Project opened.');
  } catch (e) {
    toast(e.message || String(e));
  }
}

async function addUpload(f)
{
  if (!D.rom)
    return toast('Open your ROM first.');

  try {
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    const img = await decodeImageUrl(url);
    const id = uid();

    D.uploads.set(id, { name: f.name.replace(/\.[^.]+$/, ''), ...img });
    $('selTexSrc').value = '__uploads';
    cutKey = 'u:' + id;
    cutRect = null;
    await renderTexSources();
    drawCut();
    document.querySelector('[data-tab=tex]').click();
    commit();
    toast('Image added. Cut sections from it, or save it whole.');
  } catch (e) {
    toast(e.message || String(e));
  }
}

bindUi();
