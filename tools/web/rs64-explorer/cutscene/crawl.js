'use strict';

// Opening crawls as cutscenes: the text plane, its backdrop and the crawl's camera keys.
// Fly-by craft per crawl (0x800CD474 counts, 0x800CD4B8 models); craft i follows route_(i % 3), offset (0.625, 1.375, 0), scale 0.0125.
const CRAWL_CRAFT = [['xwing', 3], ['xwing', 4], ['awing', 4], ['vwing', 4]];
const CRAWL_FLY_OFFSET = [0.625, 1.375, 0];

// Text page Y C0, logo distance C4 and fog [start, density] at second s (the camera is crawlCameraAt's).
function crawlState(s, H)
{
  const T = CRAWL_T;

  const fog = s >= T.fly ? [20, 1.5] : (s >= T.pan ? [15, 2.5] : (s >= T.fogIn ? [
    15,
    Math.min(2.5, 1.5 + 0.5 * (s - T.fogIn))
  ] : [15, s >= T.logoGone ? 1.5 : 1.1]));

  return { C0: -5 - Math.max(0, s - T.text) * (H / 45.257), C4: 10.6 + 10 * s, fog };
}

// The page as one texture at 64 px per unit (a glyph cell is one unit), x -5..5 and y from 1.5 above the first line to 1.5 below the last.
async function crawlTexture(c)
{
  const font = await crawlFontOf();
  const strip = (s) => [...s].filter((ch) => !crawlFontGaps(ch).length).join('');
  const text = (c.chapter ? `*}${strip(c.chapter)}\n\n` : '') + `*{${strip(c.title)}\n\n${strip(c.body)}`;
  const { glyphs, height } = crawlLayout(font, text);
  const cv = document.createElement('canvas');

  cv.width = 640;
  cv.height = Math.round((height + 3) * 64);

  const cx = cv.getContext('2d');

  for (const g of glyphs)
    cx.drawImage(font.sheet, 0, g.glyph * 64, 64, 64, (g.x - g.xs / 2 + 5) * 64, (g.y - g.ys / 2 + 1.5) * 64, g.xs * 64, g.ys * 64);

  const tex = new THREE.CanvasTexture(cv);

  tex.colorSpace = THREE.SRGBColorSpace;

  return { tex, height };
}

// A quad from the given corners in its parent's space, texture top at the first two.
function crawlQuad(tl, tr, bl, br, map)
{
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([...tl, ...tr, ...bl, ...br], 3));

  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2)).setIndex([0, 2, 1, 1, 2, 3]);
  g.computeVertexNormals();

  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
}

// which: the level directory whose opening crawl plays (levelCrawl).
async function showCrawl(which, keep = null)
{
  if (!keep)
    [crawlSel, crawlKeySel] = [null, null];

  const ctx = await levelCrawl(which);
  const c = ctx?.c;

  if (!c)
    return;

  setContext(true);

  const world = new THREE.Group();

  world.rotation.x = Math.PI;
  setRoot(world);
  $('help').hidden = true;

  if (editMode)
    setEditMode(null);

  $('editPanel').hidden = $('legend').hidden = true;
  selected = 'crawl:' + which;
  syncBackButton();
  fillLevelButton();
  selectedLevel = true;
  renderList();

  const counts = { tris: 0, verts: 0, parts: 0 };
  const { tex, height } = await crawlTexture(c);
  const order = (o, n) => o.traverse((m) => (m.renderOrder = n));
  const text = crawlQuad([-5, -1.5, 0], [5, -1.5, 0], [-5, height + 1.5, 0], [5, height + 1.5, 0], tex);

  text.matrixAutoUpdate = false;
  order(text, 3);
  world.add(text);

  // Stars and logo: the scene DAT's "starwars" and "starwars_logo" (rotation 180/0/180) from frontend/starwars; the logo is tinted (235, 205, 105) and scaled 0.2, its distance 0.2 x C4.
  // A crawl with moved routes ships its own copy of the scene DAT (the host serves it in the stock one's place).
  const scenePath = 'data/frontend/starwars';
  const ownDat = ctx.exists && (await rom.read(crawlDat(ctx.name)).then((d) => (d.byteLength ? d : null), () => null));
  const sceneDat = ownDat || (await rom.read(scenePath + '/dat'));
  const items = parseDAT(sceneDat).items;
  const sm = await loadModel(scenePath + '/starwars');

  const place = (name, scale, pos) => {
    const it = items.find((x) => x.name === name);
    const obj = sm.hob.objects.find((o) => o.name === name);
    const mesh = it && obj && buildObject(obj, sm, scenePath + '/starwars', counts);

    if (!mesh)
      return null;

    const holder = new THREE.Group();

    holder.matrixAutoUpdate = false;
    holder.add(mesh);
    holder.userData.rot = placementRotation(it.rot).scale(new THREE.Vector3().setScalar(scale * HOB_TO_WORLD));
    holder.matrix.copy(holder.userData.rot).setPosition(...(pos ?? it.pos));
    world.add(holder);

    return holder;
  };

  // The stars plane is drawn first (pass 1) under everything, so it writes no depth.
  const stars = place('starwars', 1);

  if (stars)
  {
    order(stars, 0);
    stars.traverse((m) => m.material && [m.material].flat().forEach((mt) => (mt.depthWrite = false)));
  }

  const logo = place('starwars_logo', 0.2, [0, 0, 0]);

  if (logo)
  {
    order(logo, 2);
    logo.traverse((m) => m.material && [m.material].flat().forEach((mt) => mt.color?.setRGB(235 / 255, 205 / 255, 105 / 255, THREE.SRGBColorSpace)));
  }

  // The camera: the crawl's keys, or the game's own move as keys. In free orbit its marker and path show, as a cutscene camera's.
  const camKeys = c.camera?.length ? c.camera : CRAWL_STOCK_CAMERA;
  const s4 = 0.25;
  const mp = [0, 0, 0, -s4, -s4, 2 * s4, s4, -s4, 2 * s4, s4, s4, 2 * s4, -s4, s4, 2 * s4];

  const camNode = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0, 2, 0, 3, 0, 4, 1, 2, 2, 3, 3, 4, 4, 1].flatMap((i) => mp.slice(i * 3, i * 3 + 3)), 3)), new THREE.LineBasicMaterial({
    color: 0xffcc33,
    fog: false,
    depthTest: false
  }));

  camNode.matrixAutoUpdate = false;
  camNode.renderOrder = 10;
  world.add(camNode);

  const camPts = [];

  for (let i = 0; i < 400; i++)
    camPts.push(...crawlCameraAt(camKeys, (i / 400) * CRAWL_T.end).pos, ...crawlCameraAt(camKeys, ((i + 1) / 400) * CRAWL_T.end).pos);

  const camPath = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(camPts, 3)), new THREE.LineBasicMaterial({
    color: 0xffcc33,
    transparent: true,
    opacity: 0.5,
    fog: false,
    depthTest: false
  }));

  camPath.renderOrder = 10;
  world.add(camPath);

  // applyCutscene hides the camera node (its marker) while looking through it, so what rides with the camera hangs off its own copy.
  const view = new THREE.Group();

  view.matrixAutoUpdate = false;
  world.add(view);

  // The backdrop is a 2D element over the 640 x 300 picture: 640 x 128 with its top 150 lines below the centre, rising to 22 once the
  // camera has dropped past 2.1 (128 lines over the last 2.9). Drawn behind the 3D, unfogged, here on a quad 60 units ahead of the camera.
  let backdrop = null;
  const own = ctx.exists && (await hasBytes(crawlBackdrop(ctx.name)));
  const bdPath = own ? crawlBackdrop(ctx.name) : `data/backdrop/planet_${ctx.base}`;
  const bd = await createImageBitmap(new Blob([u8(await rom.read(bdPath))], { type: 'image/jpeg' })).catch(() => null);

  if (bd)
  {
    const bc = document.createElement('canvas');

    bc.width = bd.width;
    bc.height = bd.height;
    bc.getContext('2d').drawImage(bd, 0, 0);

    const bt = new THREE.CanvasTexture(bc);
    const px = (2 * 60 * Math.tan(THREE.MathUtils.degToRad(29.03 / 2))) / 300;

    bt.colorSpace = THREE.SRGBColorSpace;
    backdrop = crawlQuad([-320 * px, 0, 60], [320 * px, 0, 60], [-320 * px, 128 * px, 60], [320 * px, 128 * px, 60], bt);
    backdrop.material.fog = false;
    backdrop.material.depthTest = false;
    backdrop.material.transparent = false;
    backdrop.matrixAutoUpdate = true;
    backdrop.userData.px = px;
    backdrop.userData.crawlBackdrop = true;
    order(backdrop, 1);
    view.add(backdrop);
  }

  const crafts = [];
  const [craftName, nCraft] = CRAWL_CRAFT[ctx.base];
  const cm = await loadModel('data/pl_crafts/' + craftName);
  const cobj = cm.hob.objects.find((o) => o.name === craftName) ?? cm.hob.objects[0];

  for (let i = 0; i < nCraft; i++)
  {
    const route = items.find((x) => x.name === 'route_' + (i % 3));
    const holder = new THREE.Group();

    if (!route)
      continue;

    holder.matrixAutoUpdate = false;
    holder.add(buildObject(cobj, cm, 'data/pl_crafts/' + craftName, counts));
    order(holder, 2);
    world.add(holder);
    crafts.push({ holder, at: splineAt(sceneDat, route), delay: 0.05 * i });
  }

  // Editing (the cutscene panel's pencil): each route as the line its craft flies, with a handle per point.
  const routes = [];

  for (const it of cutEditing ? items.filter((x) => /^route_\d$/.test(x.name)) : [])
  {
    const at = splineAt(sceneDat, it);
    const line = [];

    for (let i = 0; i < 64; i++)
      line.push(...at(i / 64), ...at((i + 1) / 64));

    const off = new THREE.Matrix4().makeTranslation(...CRAWL_FLY_OFFSET);

    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(line, 3)), new THREE.LineBasicMaterial({
      color: 0x66ccff,
      fog: false,
      depthTest: false
    }));

    lines.applyMatrix4(off);
    lines.renderOrder = 10;
    world.add(lines);

    const handles = splinePoints(sceneDat, it).map((p, k) => {
      const h = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), new THREE.MeshBasicMaterial({ color: 0x66ccff, fog: false, depthTest: false }));

      h.renderOrder = 10;
      h.position.set(p[0] + CRAWL_FLY_OFFSET[0], p[1] + CRAWL_FLY_OFFSET[1], p[2] + CRAWL_FLY_OFFSET[2]);
      h.userData.routePoint = { it, k };
      world.add(h);

      return h;
    });

    routes.push({ it, handles });
  }

  const fps = 30;
  const length = CRAWL_T.end;

  const data = {
    frames: Math.round(length * fps),
    fps,
    length,
    actors: [],
    cameras: [{}],
    // Song 2 from the start (runModelViewerSoundDemo); the fade (type 10 stands in for the exit) once the first craft is 98% along.
    events: [{ type: 1, frame: 0, p: [0, 0x7f, 0, 0], song: 2 }, { type: 10, frame: Math.round(CRAWL_T.done * fps), p: [0, 0, 0, 0] }]
  };

  cutTiming(data, '');

  cut = {
    data,
    nodes: [],
    scale: [],
    anims: [],
    camNode,
    camPath,
    t: 0,
    playing: true,
    fov: 45,
    sources: [],
    cues: [],
    shadows: [],
    rootOffset: [],
    shows: [],
    shots: [],
    foils: [],
    flipY: [],
    endFrame: data.frames,
    end: 1,
    picAspect: 640 / 300,
    file: null,
    seq: false,
    crawl: {
      which,
      ctx,
      ownBackdrop: own,
      text,
      height,
      logo,
      backdrop,
      crafts,
      view,
      camKeys,
      routes,
      sceneBytes: u8(sceneDat).slice()
    }
  };

  $('cutEdit').hidden = false;
  $('cutEditBadge').style.visibility = $('cutLengthRow').style.visibility = 'hidden';
  $('craftRow').hidden = true;
  $('cutFog').closest('label').hidden = true;
  syncSeqUi();
  buildCutTimeline(data);

  // The camera lane shows the crawl's phases instead of one shot.
  const T = CRAWL_T;
  const lane = $('cutTimeline').querySelector('.tlTrack');
  const pct = (s) => `${(s / length) * 100}%`;

  lane.replaceChildren(...[
    [0, T.text, 'Logo'],
    [T.text, T.pan, 'Text'],
    [T.pan, T.fly, 'Pan down'],
    [T.fly, T.done, 'Fly-by'],
    [T.done, length, 'Fade']
  ].map(([a, b, name], i) =>
    elem('div', {
      className: 'tlBand',
      textContent: name,
      title: `${name}: ${a.toFixed(1)} s to ${b.toFixed(1)} s`,
      style: `left:${pct(a)};width:calc(${pct(b - a)} - 1px);background:${i % 2 ? '#c99a36' : '#e8b84a'}`
    })));

  crawlKeyRow(length);

  stats = {
    crawl: ctx.exists ? `${ctx.label} (${ctx.name})` : `${ctx.label} (the game's)`,
    length: `${length.toFixed(1)} s`,
    lines: Math.round(height / 1.2),
    triangles: counts.tris
  };

  hud();
  $('cutPanel').hidden = false;

  if (keep) {
    cut.t = Math.min(keep.t, 1);
    cut.playing = keep.playing;
    $('cutTime').value = cut.t;
  } else {
    controls.target.set(0, -4, -10);
    camera.position.set(14, -6, 6);
    controls.update();
  }

  syncCutPlay();
  poseCutscene(cut.t);
  loadCutAudio('data/cuts/crawl');

  // A rebuild after an edit keeps a paused crawl silent (as reopenCutscene does for a cutscene).
  if (!cut.playing)
    audioCtx?.suspend();

  crawlAttach();
  openCrawlPanel(ctx);
  crawlInspectorSync();
}

const _crawlM = new THREE.Matrix4();

function poseCrawl(t)
{
  const k = cut.crawl;
  const s = t * cut.data.length;
  const T = CRAWL_T;
  const st = crawlState(s, k.height);

  k.text.visible = s >= T.text && s < T.pan;
  k.text.matrix.makeBasis(...CRAWL_PLANE).setPosition(0.2, 0.30902 * st.C0 + 3.8745, -0.95106 * st.C0 + 1.2979);
  k.text.matrixWorldNeedsUpdate = true;

  if (k.logo)
  {
    k.logo.visible = s < T.logoGone;
    k.logo.matrix.copy(k.logo.userData.rot).setPosition(0, 0, st.C4 * 0.2);
    k.logo.matrixWorldNeedsUpdate = true;
  }

  // The backdrop moves only during the pan, by the camera's height then (the game's f26, which a keyed camera sets).
  if (k.backdrop)
  {
    const drop = s < T.pan ? 0 : crawlCameraAt(k.camKeys, Math.min(s, T.fly)).pos[1];
    const y = drop <= 2.1 ? 150 : Math.trunc(150 - ((drop - 2.1) * 128) / 2.9);

    k.backdrop.visible = s >= T.logoGone;
    k.backdrop.position.y = y * k.backdrop.userData.px;
  }

  const cam = crawlCameraAt(k.camKeys, s);
  const posing = gizmo.dragging && crawlSel?.camera;

  if (!posing)
    cut.camNode.matrix.copy(placementRotation(cam.rot)).setPosition(...cam.pos);

  k.view.matrix.copy(cut.camNode.matrix);
  k.view.matrixWorldNeedsUpdate = true;
  cut.camNode.matrixWorldNeedsUpdate = true;

  // One Fog object for the crawl: a new one each frame makes the renderer rebuild every fogged material's program.
  k.fog ??= new THREE.Fog(0x000000);
  k.fog.near = st.fog[0];
  k.fog.far = st.fog[0] + 32 / st.fog[1];
  scene.fog = k.fog;

  // Craft i: t_i += dt / 7 from -0.05 i, sampled at 0.999 t + 0.001; nose along the tangent; bank = (bank + 4 x yaw turn) x 0.9375 a frame.
  // shortcut: the yaw, pitch and bank signs are read from the code but not checked against the game's picture.
  const frames = Math.max(0, Math.floor((s - T.fly) * 30));

  for (const cr of k.crafts)
  {
    cr.holder.visible = s >= T.fly;

    if (!cr.holder.visible)
      continue;

    let bank = 0;
    let prev = null;
    let pos = null;
    let yaw = 0;
    let pitch = 0;

    for (let f = 0; f <= frames; f++)
    {
      const u = 0.999 * THREE.MathUtils.clamp(f / 30 / 7 - cr.delay, 0, 1) + 0.001;
      const p = cr.at(u);
      const q = cr.at(u - 0.0009);
      const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];

      yaw = Math.atan2(d[0], d[2]);
      pitch = -Math.asin(d[1] / (Math.hypot(...d) || 1));

      if (prev != null)
        bank = (bank + THREE.MathUtils.radToDeg(Math.atan2(Math.sin(yaw - prev), Math.cos(yaw - prev))) * 4) * 0.9375;

      prev = yaw;
      pos = p;
    }

    cr.holder.matrix.makeRotationY(yaw).multiply(_crawlM.makeRotationX(pitch)).multiply(_crawlM.makeRotationZ(THREE.MathUtils.degToRad(bank)));
    cr.holder.matrix.scale(_cax.setScalar(0.0125 * HOB_TO_WORLD)).setPosition(pos[0] + CRAWL_FLY_OFFSET[0], pos[1] + CRAWL_FLY_OFFSET[1], pos[2] + CRAWL_FLY_OFFSET[2]);
    cr.holder.matrixWorldNeedsUpdate = true;
  }
}

// Editing with the pencil, as a cutscene's: the camera (picked in the crawl window) or a route point (clicked) gets the gizmo. Letting go
// keys the camera at the playhead, or writes the point into the crawl's own scene DAT (a copy of the stock one on the first move;
// splineSetPoints redoes the arc table the craft's speed comes from). Keys are { at, pos, rot } (crawlCameraAt), shown on the Keys row.
let crawlSel = null;
const crawlHandles = () => cut?.crawl?.routes.flatMap((r) => r.handles) ?? [];
const crawlKeysNow = () => cut.crawl.ctx.c.camera.length ? cut.crawl.ctx.c.camera : CRAWL_STOCK_CAMERA;
const crawlRound = (v) => Math.round(v * 1000) / 1000;

function crawlPick(e) {
  if (!cutEditing || gizmo.dragging)
    return false;

  const rp = pick(e, crawlHandles())?.object?.userData.routePoint;

  if (rp)
    crawlSel = { name: rp.it.name, k: rp.k };
  else if (!crawlSel?.camera)
    crawlSel = null;

  crawlAttach();

  return true;
}

function crawlAttach()
{
  if (!cutEditing) {
    if (gizmo.object === editProxy)
      gizmo.detach();

    return;
  }

  if (crawlSel?.camera && cut?.crawl)
  {
    const cam = crawlCameraAt(crawlKeysNow(), cut.t * cut.data.length);

    cut.camNode.parent.add(editProxy);
    editProxy.position.set(...cam.pos);
    editProxy.quaternion.setFromRotationMatrix(placementRotation(cam.rot));
    editProxy.scale.setScalar(1);
    editProxy.updateMatrixWorld(true);
    gizmo.attach(editProxy);

    return;
  }

  const h = crawlSel && crawlHandles().find((x) => x.userData.routePoint.it.name === crawlSel.name && x.userData.routePoint.k === crawlSel.k);

  if (!h) {
    if (gizmo.object === editProxy)
      gizmo.detach();

    return;
  }

  h.parent.add(editProxy);
  editProxy.position.copy(h.position);
  editProxy.quaternion.identity();
  editProxy.scale.setScalar(1);
  editProxy.updateMatrixWorld(true);

  if (gizmo.mode !== 'translate')
    setCutTool('translate');

  gizmo.attach(editProxy);
}

const crawlSelHandle = () => crawlSel && !crawlSel.camera && cut?.crawl?.routes.find((r) => r.it.name === crawlSel.name)?.handles[crawlSel.k];

function onCrawlGizmoMove() {
  if (crawlSel?.camera && cut?.crawl)
  {
    cut.camNode.matrix.compose(editProxy.position, editProxy.quaternion, _cax.set(1, 1, 1));
    cut.camNode.matrixWorldNeedsUpdate = true;

    return;
  }

  crawlSelHandle()?.position.copy(editProxy.position);
}

// A camera key at second at (replacing one within 0.05 s), starting from the game's own move when the crawl has none yet.
function crawlKeyCamera(at, pos, q, label)
{
  const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');
  const key = { at: crawlRound(at), pos: pos.toArray().map(crawlRound), rot: [e.x, e.y, e.z].map((a) => crawlRound(THREE.MathUtils.radToDeg(a))) };
  const next = [...crawlKeysNow().filter((k) => Math.abs(k.at - key.at) > 0.05).map((k) => ({ ...k })), key].sort((a, b) => a.at - b.at);

  crawlKeySel = next.indexOf(key);

  return saveCrawl(cut.crawl.ctx, label, { camera: next });
}

async function onCrawlGizmoUp()
{
  const k = cut?.crawl;

  if (!k || !crawlSel)
    return;

  if (crawlSel.camera)
    return crawlKeyCamera(cut.t * cut.data.length, editProxy.position, editProxy.quaternion, 'pose camera');

  const r = k.routes.find((x) => x.it.name === crawlSel.name);

  if (!r)
    return;

  const pts = r.handles.map((h) => h.position.toArray().map((v, a) => v - CRAWL_FLY_OFFSET[a]));

  await saveCrawl(k.ctx, `move ${r.it.name} point ${crawlSel.k + 1}`, {}, () => editAsset(crawlDat(k.ctx.name), (b) => splineSetPoints(b.length ? b : k.sceneBytes, r.it, pts), `Crawl ${k.ctx.label}: move ${r.it.name}`));
}

// With the pencil on, the cutscene inspector poses the crawl's camera (its scene has no actors or events to add): Pose… picks it, the
// tool row moves, rotates or takes the view, and the picked key's values show in the key panel as a cutscene camera key's do.
function crawlInspectorSync()
{
  const ins = $('cutInspector');
  const on = cutEditing && !!cut?.crawl;

  ins.classList.toggle('crawlMode', on);
  $('insCut').querySelector('h4').textContent = on ? 'Opening crawl' : 'Cutscene';
  ins.hidden = !on;
  $('cutPanel').classList.toggle('editing', on);
  applyCutPanelSize();

  if (!on)
    return placeCrawlPanel();

  const sel = $('cutTrack');

  sel.length = 1;
  sel.append(new Option('Camera', 'crawlcam'));
  sel.value = crawlSel?.camera ? 'crawlcam' : '';
  $('insTrack').hidden = !crawlSel?.camera;
  $('insTrackName').textContent = 'Camera';
  crawlKeyPanel();
  placeCutInspector();
  placeCrawlPanel();
}

function crawlKeyPanel()
{
  const p = $('cutEvPanel');
  const keys = cut.crawl.ctx.c.camera;
  const k = crawlSel?.camera && crawlKeySel != null ? keys[crawlKeySel] : null;

  p.hidden = !k;

  if (!k)
    return;

  const names = ['x', 'y', 'z', 'rot x', 'rot y', 'rot z'];
  const v = [...k.pos, ...k.rot];

  p.innerHTML = `<b>Key at ${k.at.toFixed(2)} s</b>` + names.map((n, c) => `<label>${n} <input type="number" step="any" data-ch="${c}" value="${+v[c].toFixed(4)}"></label>`).join('')
    + '<button id="cutKeyDel" data-icon="delete" title="Delete this key (Delete key)"></button>';
  setEditIcon($('cutKeyDel'), 'delete');
  $('cutKeyDel').onclick = crawlDeleteKey;

  for (const inp of p.querySelectorAll('[data-ch]'))
    inp.onchange = () => {
      const c = +inp.dataset.ch;
      const val = +inp.value;

      if (Number.isNaN(val))
        return;

      const next = keys.map((x) => ({ ...x, pos: [...x.pos], rot: [...x.rot] }));

      (c < 3 ? next[crawlKeySel].pos : next[crawlKeySel].rot)[c % 3] = val;
      saveCrawl(cut.crawl.ctx, 'key value', { camera: next });
    };
}

function crawlDeleteKey() {
  const keys = cut?.crawl?.ctx.c.camera;

  if (crawlKeySel == null || !keys?.[crawlKeySel])
    return;

  const next = keys.filter((_, j) => j !== crawlKeySel);

  crawlKeySel = null;
  saveCrawl(cut.crawl.ctx, 'delete camera key', { camera: next });
}

// Snapshot from view (V): the camera takes the free view at the playhead.
function crawlSnapFromView()
{
  const v = cut?.crawl && cutViewPose();

  if (v)
    crawlKeyCamera(cut.t * cut.data.length, v.p, v.q, 'camera from view');
}

// The Keys row under the timeline's lanes: the camera's keys (none while it is the game's own). Click one to pick it (and jump there),
// drag it to retime it, Delete removes it.
function crawlKeyRow(length)
{
  const keys = cut.crawl.ctx.c.camera;
  const tl = $('cutTimeline');
  const over = tl.lastElementChild;
  const track = elem('div', { className: 'tlTrack' });

  tl.insertBefore(elem('span', { className: 'tlName', textContent: 'Keys' }), over);
  tl.insertBefore(track, over);

  keys.forEach((k, i) => {
    const d = elem('i', {
      className: 'tlKey' + (i === crawlKeySel ? ' sel' : ''),
      title: `Camera key at ${k.at.toFixed(2)} s: drag to retime, Delete removes it`,
      style: `left:${(k.at / length) * 100}%`
    });

    d.onpointerdown = (e) => {
      e.stopPropagation();
      d.setPointerCapture(e.pointerId);

      const r = track.getBoundingClientRect();
      const at0 = k.at;
      let at = at0;

      crawlKeySel = i;
      cut.t = at / length;
      $('cutTime').value = cut.t;

      d.onpointermove = (m) => {
        at = THREE.MathUtils.clamp(((m.clientX - r.left) / r.width) * length, 0, length);
        d.style.left = `${(at / length) * 100}%`;
      };

      d.onpointerup = () => {
        d.onpointermove = d.onpointerup = null;

        if (Math.abs(at - at0) < 0.02)
        {
          // A picked key picks the camera too, as a cutscene key picks its track.
          for (const m of track.children)
            m.classList.toggle('sel', m === d);

          crawlSel = { camera: true };
          $('cutCam').checked = false;
          crawlAttach();

          return crawlInspectorSync();
        }

        const next = keys.map((x, j) => ({ ...x, at: j === i ? crawlRound(at) : x.at })).sort((a, b) => a.at - b.at);

        crawlKeySel = next.findIndex((x) => x.at === crawlRound(at));
        saveCrawl(cut.crawl.ctx, 'retime camera key', { camera: next });
      };
    };

    track.append(d);
  });
}

addEventListener('keydown', (e) => {
  if (!cut?.crawl || !cutEditing || e.target.closest?.('input,select,textarea'))
    return;

  if (DELETE_KEYS.has(e.key))
    crawlDeleteKey();
  else if (e.code === 'KeyV')
    crawlSnapFromView();
  else if (e.code === 'KeyW')
    setCutTool('translate');
  else if (e.code === 'KeyE' && crawlSel?.camera)
    setCutTool('rotate');
});

// Leaving the cutscene camera keeps its view: the free camera starts where it was (field of view included) and orbits a point ahead of it.
$('cutCam').onchange = () => {
  if (!cut || $('cutCam').checked)
    return;

  controls.target.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(5));
  controls.update();
};
