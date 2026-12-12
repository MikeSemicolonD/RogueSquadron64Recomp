'use strict';

// Adding to a level: the Add to level bar, placing units and props, flyer heights, model packages and cameras.
// Enemies from any level: the level's own record of that kind, else the first in another level (its gate and path reset, as they
// name that level's flags and splines).
async function enemyTemplate(sub)
{
  const from = UNIT_RECORD_FROM[sub] ?? sub;
  const own = (await levelItems(selected)).find((x) => x.type === 0 && x.sub === from);

  if (own)
    return { dir: selected, item: own };

  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    const item = parseDAT(await rom.read(p)).items.find((x) => x.type === 0 && x.sub === from);

    if (item)
      return { dir: p.slice(0, -4), item };
  }

  return null;
}

// The Add palette: what the current edit mode can place, by category, filtered by the search box. Picking one arms placement.
const ENEMY_GROUPS = [
  ['Imperial fighters', [0x0C, 0x12, 0x13, 0x29]],
  ['Imperial ground units', [0x1F, 0x0F, 0x47, 0x25, 0x3B, 0x50, 0x0E, 0x37]],
  ['Imperial transports', [0x24, 0x2C, 0x3E, 0x4D, 0x2F]],
  ['Turrets', [0x0D, 0x1E, 0x28, 0x41, 0x42]],
  ['Rebels and civilians', [0x2E, 0x2B, 0x3C, 0x3D, 0x34, 0x2D]],
  ['Structures', [0x2A, 0x32, 0x44, 0x33, 0x36]],
  ['Other', [0x21, 0x40, 0x43, 0x46, 0x48, 0x4C]],
];

// Stock levels use subtype 0x46 for the Sand Crawler, the record the list copies.
const UNIT_LABELS = { 0x46: 'Sand crawler' };

let addEntries = [];

// Add list pictures: each enemy kind is drawn once off screen, one at a time, and kept for the session. null = no model to show, so it keeps its icon.
const enemyThumbs = new Map();
const THUMB_SIZE = 128;
const ADD_THUMB_ROW = 41;

// Three picture rows and the sideways scrollbar, so the bar does not change size as pictures load.
const ADD_BAR_HEIGHT = 209;

// Kinds the level view doesn't draw as models; the files are the ones load_dat_file_assets loads for them.
const THUMB_MODELS = { 0x31: 'imp_stuff/train#tr_container', 0x33: 'imp_stuff/train_pil', 0x36: 'reb_stuff/r_tr_pil', 0x44: 'imp_stuff/lplatform' };
let thumbQueue = Promise.resolve();

const thumbImg = (url) => `<img class="addThumb" src="${url}" alt="">`;

function queueEnemyThumb(key)
{
  enemyThumbs.set(key, null);

  // Reading a picture back is only a wait on the GPU, so the next kind starts during it. One draw a frame keeps the page smooth.
  thumbQueue = thumbQueue.then(async () => {
    const prop = key.startsWith('prop:') ? key.slice(5) : null;
    const drawn = await drawEnemyThumb(prop ? null : +key.slice(6), prop).catch(() => null);

    drawn?.url.then((url) => {
      enemyThumbs.set(key, url);
      $('addList').querySelector(`[data-key="${key}"] .icon`)?.replaceWith(Object.assign(new Image(), { className: 'addThumb', src: url, alt: '' }));
    }).catch(() => {});

    await new Promise(requestAnimationFrame);
  });
}

async function thumbFromTarget(target)
{
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, THUMB_SIZE, THUMB_SIZE);
  const drawing = new OffscreenCanvas(THUMB_SIZE, THUMB_SIZE);

  drawing.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, THUMB_SIZE * THUMB_SIZE * 4), THUMB_SIZE, THUMB_SIZE), 0, 0);
  target.dispose();

  return URL.createObjectURL(await drawing.convertToBlob());
}

// The model an add-list kind shows: a unit subtype's own file, or model0 (a prop) from the packages. scaleDiv says whether the game divides
// the item scale by the model's +0x34, as it does for units spawned from their own file.
async function kindModel(sub, model0)
{
  const [path, tableObject] = (model0 ? null : (SUBTYPE_MODEL[sub] ?? THUMB_MODELS[sub]))?.split('#') ?? [];
  const base = 'data/' + path;

  // Kinds without a fixed file (the Sand Crawler) name a model from their level's package on the record.
  const named = model0 || (!path && (await enemyTemplate(sub))?.item.model);
  const id = named ? (await buildObjectIndex()).get(named) : (rom.assets.has(base + '_hi_HOB') ? base + '_hi' : base);
  const objName = named || tableObject;

  if (!id || !rom.assets.has(id + '_HOB'))
    return null;

  const model = await loadModel(id);
  const object = (objName && model.hob.objects.find((o) => o.name === objName)) || model.hob.objects[0];

  return { id, model, object, scaleDiv: named ? 1 : object.scaleDiv || 1 };
}

async function drawEnemyThumb(sub, model0)
{
  const k = await kindModel(sub, model0);

  if (!k)
    return null;

  const mesh = buildObject(k.object, k.model, k.id, { tris: 0, verts: 0, parts: 0 });
  const stage = new THREE.Scene();

  stage.add(mesh);
  mesh.updateWorldMatrix(true, true);

  const sphere = new THREE.Box3().setFromObject(mesh).getBoundingSphere(new THREE.Sphere());

  if (!(sphere.radius > 0))
    return null;

  const lens = new THREE.PerspectiveCamera(26, 1, sphere.radius * 0.1, sphere.radius * 20);

  lens.position.copy(sphere.center).add(new THREE.Vector3(1, -0.55, 1).normalize().multiplyScalar(sphere.radius * 4.6));
  lens.up.set(0, -1, 0);
  lens.lookAt(sphere.center);

  const target = new THREE.RenderTarget(THUMB_SIZE, THUMB_SIZE, { samples: 4 });

  renderOffscreen(stage, lens, target);

  return { url: thumbFromTarget(target) };
}

function renderAddList()
{
  const q = $('addSearch').value.trim().toLowerCase();
  const el = $('addList');
  const scrolled = el.scrollLeft;

  el.innerHTML = '';

  let group = null;
  let rows = null;

  for (const e of addEntries)
  {
    if (q && !`${e.label} ${e.group} ${e.find ?? ''}`.toLowerCase().includes(q))
      continue;

    if (e.group !== group)
    {
      group = e.group;
      rows = elem('div', { className: 'addGroupRows' });
      el.append(elem('div', { className: 'addGroup' }, elem('b', { textContent: group }), rows));
    }

    const row = elem('button', {
      className: 'addRow' + (placing === e.key ? ' active' : ''),
      title: [e.tip, e.foreign && 'From another level'].filter(Boolean).join('. ')
    });

    const thumb = enemyThumbs.get(e.key);

    row.dataset.key = e.key;
    row.innerHTML = `${thumb ? thumbImg(thumb) : e.icon ?? ''}<span>${esc(e.label)}</span>`;

    if (thumb === undefined && (e.key.startsWith('enemy:') || e.key.startsWith('prop:')))
      queueEnemyThumb(e.key);

    // A camera is placed at the view, looking where the view looks, so the shot shows what the modder sees.
    row.onclick = () => {
      if (e.key === 'cam')
        return addCameraAtView(addTemplates.get('cam'));

      objSetPick(null);
      placing = placing === e.key ? null : e.key;
      select(null);
      renderAddList();
    };

    rows.append(row);
  }

  if (!el.childElementCount)
    el.append(elem('small', { className: 'shotNote', textContent: q ? 'Nothing matches.' : 'Nothing to add here.' }));

  el.scrollLeft = scrolled;
  fitAddRows();

  // While placing, the list is covered so the next step is clear: click the ground, or cancel.
  $('addOverlay').hidden = !placing;

  if (!placing)
    dropGhost();

  if (placePathFor !== placing)
  {
    placePathFor = placing;
    placePath = placingNeedsPath() ? '__new' : '';
    fillPlacePathPick();
  }

  addOverlayHint();
}

function addOverlayHint()
{

  const height = placingInAir() ? ', Shift + move for height' : '';
  const chosen = placePathItem();

  const hint = chosen
    ? `Click to place on ${chosen.name}`
    : (placingNeedsPath() ? 'Click a path to fly, or the ground for a new path' : (placeTurns() ? 'Click the ground to place, drag to turn it' : 'Click the ground to place')) + height;

  $('addOverlayText').textContent = `${hint}: ${addEntries.find((e) => e.key === placing)?.label ?? 'it'}`;
}

const placingNeedsPath = () => !!placing?.startsWith('enemy:') && UNITS_NEED_PATH.has(+placing.slice(6)) && !UNITS_OWN_PATH.has(+placing.slice(6));

// Units placed with a path field: flyers that fly a wave path, and the kinds that must fly one.
const placingPathKind = () => placingNeedsPath() || (!!placing?.startsWith('enemy:') && FLYING_UNITS.has(+placing.slice(6)) && !!WAVE_FIELDS[+placing.slice(6)]);

// The path the next placed unit flies: '__new' (a new one each), '' (none) or a flight path's name; set per kind while placing.
let placePath = '';
let placePathFor = null;
let placePathItems = [];

const placePathItem = () => (placingPathKind() ? placePathItems.find((x) => x.name === placePath) ?? null : null);

// The Path box on the placing overlay, for kinds with a path field.
async function fillPlacePathPick()
{

  const host = $('addPathPick');
  const kind = placing;

  host.replaceChildren();

  if (!placingPathKind())
    return;

  const paths = (await levelItems(selected)).filter((x) => isFlightPath(x) && x.name);

  if (placing !== kind)
    return;

  placePathItems = paths;

  const pick = selectOf([
    ['__new', 'New path for each'],
    ...(placingNeedsPath() ? [] : [['', 'None (goes for the player)']]),
    ...paths.map((x) => [x.name, x.name])
  ], placePath, { title: 'The path each unit placed flies' });

  pick.onchange = () => {
    placePath = pick.value;
    addOverlayHint();
  };

  host.replaceChildren(searchable(pick, 'Path'));
  addOverlayHint();
}

// The flight path a click would put the unit on: one under the cursor, else the one chosen in the Path box.
function placingPath(e)
{
  if (!placingPathKind())
    return null;

  // While Shift sets the height the unit stays where it is, so a path the cursor crosses does not take it.
  if (flyShift)
    return placePathItem();

  let o = pick(e, visibleMarkers().filter((m) => m.userData.item && isFlightPath(m.userData.item)))?.object;

  while (o && !o.userData.item)
    o = o.parent;

  return o?.userData.item ?? placePathItem();
}

// While placing, a see-through marker of the kind follows the cursor over the ground, where a click would put it.
let ghost = null;

function dropGhost() {
  ghost?.removeFromParent();
  ghost = null;
  showFlyGuide(null, null);
}

const placingTemplate = () => (placing && !placing.startsWith('enemy:') ? addTemplates.get(placing)?.it ?? addTemplates.get(placing) : null);

function placeGhost(e, zone)
{
  const markers = root?.getObjectByName('markers');

  if (!placing || !markers || editMode === 'terrain')
    return dropGhost();

  if (zone || ghost?.userData.kind !== placing || ghost.parent !== markers)
  {
    dropGhost();

    const t = placingTemplate();

    const it = !t ? {
      type: 0,
      sub: placing.startsWith('prop:') ? 0x14 : +placing.slice(6),
      name: '',
      pos: [0, 0, 0],
      rot: [0, 0, 0],
      scale: [1, 1, 1]
    } : {
      ...t,
      pos: zone?.pos ?? [0, 0, 0],
      ...(zone && { size: zone.size, rot: zone.rot })
    };

    const unit = placing.startsWith('enemy:') || placing.startsWith('prop:');

    ghost = unit ? new THREE.Group().add(makeMarker(it)) : makeMarker(it);
    seeThrough(ghost);
    ghost.userData = { kind: placing };
    markers.add(ghost);

    if (unit)
      ghostModel(ghost, placing);

    if (zone)
      return;
  }

  if (placeDrag)
    return;

  const path = placingPath(e);
  const hit = path ? new THREE.Vector3(...path.points[1]) : placePoint(e);

  ghost.visible = !!hit;

  if (hit)
    ghost.position.copy(hit);

  showFlyGuide(e, path ? null : hit);
}

function seeThrough(obj)
{
  obj.traverse((o) => {
    o.raycast = () => {};

    if (!o.material)
      return;

    // A node material's clone drops its map, so it is set again.
    const fade = (m) => Object.assign(m.clone(), { map: m.map, transparent: true, opacity: 0.55, depthWrite: false });

    o.material = Array.isArray(o.material) ? o.material.map(fade) : fade(o.material);
  });
}

// A unit or prop's own model at the scale the level draws it, in place of the ghost's cone once it loads.
async function ghostModel(g, kind)
{
  const prop = kind.startsWith('prop:');
  const sub = prop ? null : +kind.slice(6);

  const [k, item] = await Promise.all([
    kindModel(sub, prop ? kind.slice(5) : null),
    prop ? getPropCatalog().then((c) => c.get(kind)?.item) : enemyTemplate(sub).then((t) => t?.item)
  ]).catch(() => []);

  if (!k || ghost !== g)
    return;

  const mesh = buildObject(k.object, k.model, k.id, { tris: 0, verts: 0, parts: 0 });

  mesh.scale.set(...(item?.scale?.[0] ? item.scale : [0.25, 0.25, 0.25]).map((s) => (s / k.scaleDiv) * HOB_TO_WORLD));
  seeThrough(mesh);
  g.clear();
  g.add(mesh);
}

// A level with no ground to place on (Battle above Taloraan, whose land lies 600 units under the play area): things are placed on a level
// plane at the player start's height instead.
const skyLevel = () => flyLand?.dir === selected && flyLand.sky;
const placingInAir = () => placingFlyer() || (!!placing && skyLevel());
const _skyRay = new THREE.Ray();

// The ground point under the cursor in game space (the markers' frame), or null. On a sky level, the point of the start's plane there.
function cursorGround(e) {
  const markers = root?.getObjectByName('markers');
  const terrain = root?.getObjectByName('terrain');

  if (markers && flyLand?.dir !== selected)
    loadFlyLand(selected);

  if (markers && skyLevel())
  {
    pick(e, []);

    const ray = _skyRay.copy(raycaster.ray).applyMatrix4(markers.matrixWorld.clone().invert());
    const t = (flyLand.ground(0, 0) - ray.origin.y) / ray.direction.y;

    return Number.isFinite(t) && t > 0 ? ray.at(t, new THREE.Vector3()) : null;
  }

  if (markers && terrain?.visible && terrain.userData.tiles)
  {
    const p = terrainRay(e, terrain);

    return p ? markers.worldToLocal(terrain.localToWorld(p)) : null;
  }

  const hit = markers && pick(e, terrain ? [terrain] : [root]);

  return hit ? markers.worldToLocal(hit.point.clone()) : null;
}

// ---- Flying units are placed at a height above the ground: the level's stock flying height to start, Shift + move to change it ----
let flyLand = null;
let flyShift = null;
const flyHeights = new Map();

function placingFlyer()
{
  return (!!placing?.startsWith('enemy:') && FLYING_UNITS.has(+placing.slice(6))) || (!!placing?.startsWith('prop:') && propFlies(placing.slice(5), propCatalog?.get(placing)?.item.sub));
}

// The open level's ground and stock flying height, read once per level the first time the cursor's ground point is asked for.
let flyLandFor = null;

async function loadFlyLand(dir)
{
  if (flyLandFor === dir)
    return;

  flyLandFor = dir;

  const hdv = await rom.read(dir + '/hmp');
  const land = flyerHeight(await levelItems(dir), hmpGrid(parseHMP(hdv)), hdv.getFloat32(0x10));

  if (selected === dir)
    flyLand = { dir, ...land };

  flyLandFor = null;

  if (placing)
    addOverlayHint();
}

// How far above the ground (or a sky level's plane) the thing being placed starts: the level's flying height for a flyer, on the plane
// for anything else there, until Shift + move sets another.
const placeHeight = () => flyHeights.get(selected) ?? (placingFlyer() ? flyLand.height : 0);

// Where a click would place: the ground under the cursor, or in the air that far above it (up is -y), held still while Shift
// is down so moving the mouse changes the height instead. A sky level's plane can also be gone under.
function placePoint(e)
{
  if (flyLand?.dir !== selected || !placingInAir())
    return cursorGround(e);

  const height = placeHeight();

  if (e.shiftKey && (flyShift || cursorGround(e)))
  {
    flyShift ??= { at: cursorGround(e), y: e.clientY, height };
    flyHeights.set(selected, Math.max(flyLand.sky ? -200 : 0, Math.min(200, flyShift.height + (flyShift.y - e.clientY) * 0.05)));
  }
  else
    flyShift = null;

  const at = flyShift?.at ?? cursorGround(e);

  return at && new THREE.Vector3(at.x, flyLand.ground(at.x, at.z) - placeHeight(), at.z);
}

// The flying height shown while placing: a see-through disc at the unit, a line down to the ground and the height by the cursor.
let flyGuide = null;

function showFlyGuide(e, p)
{
  const markers = root?.getObjectByName('markers');

  if (!p || !placingInAir() || flyLand?.dir !== selected || !markers)
  {
    flyGuide?.removeFromParent();
    flyGuide = null;
    $('flyHeight').hidden = true;

    return;
  }

  if (!flyGuide || flyGuide.parent !== markers)
  {
    const disc = new THREE.Mesh(new THREE.CircleGeometry(3, 40).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({
      color: 0x66ccff,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false
    }));

    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3()
    ]), new THREE.LineBasicMaterial({ color: 0x66ccff }));

    flyGuide = new THREE.Group().add(disc, line);
    flyGuide.traverse((o) => (o.raycast = () => {}));
    markers.add(flyGuide);
  }

  const ground = flyLand.ground(p.x, p.z);

  flyGuide.children[0].position.copy(p);
  flyGuide.children[1].geometry.setFromPoints([new THREE.Vector3(p.x, ground, p.z), p.clone()]);
  Object.assign($('flyHeight'), { hidden: false, textContent: `${(ground - p.y).toFixed(1)} above ${flyLand.sky ? 'the start' : 'ground'}` });
  Object.assign($('flyHeight').style, { left: e.clientX + 16 + 'px', top: e.clientY + 12 + 'px' });
}

addEventListener('keyup', (e) => e.key === 'Shift' && (flyShift = null));

canvas.addEventListener('pointermove', (e) => zoneDrag || placeGhost(e));
canvas.addEventListener('pointerleave', () => ($('flyHeight').hidden = true));

// The median stock size of each zone kind (type 6 subtype), for a zone placed with a click; a copied zone can be the size of a map.
let zoneSizes = null;

async function zoneDefaultSize(sub) {
  if (!zoneSizes)
  {
    const all = new Map();

    for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)))
    {
      for (const z of parseDAT(await rom.read(p)).items.filter((x) => x.type === 6 && x.size))
        all.set(z.sub, [...(all.get(z.sub) ?? []), z.size]);
    }

    zoneSizes = new Map([...all].map(([s, l]) => [s, [0, 1, 2].map((a) => l.map((v) => v[a]).sort((x, y) => x - y)[l.length >> 1])]));
  }

  return zoneSizes.get(sub);
}

// Zones are dragged out: press on one corner, release on the opposite one (a click places one of the kind's usual size around it).
let zoneDrag = null;

const zoneFrom = (a, b, t) => ({
  pos: [Math.min(a.x, b.x), a.y, Math.min(a.z, b.z)],
  size: [Math.abs(b.x - a.x), t.size[1], Math.abs(b.z - a.z)],
  rot: [0, 0, 0]
});

canvas.addEventListener('pointerdown', (e) => {
  const t = placingTemplate();

  if (e.button !== 0 || t?.type !== 6 || !(editMode === 'events'))
    return;

  const a = cursorGround(e);

  if (!a)
    return;

  zoneDrag = { a, t };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}, true);
canvas.addEventListener('pointermove', (e) => {
  if (!zoneDrag)
    return;

  const b = cursorGround(e);

  if (b)
    placeGhost(e, zoneFrom(zoneDrag.a, b, zoneDrag.t));
}, true);
canvas.addEventListener('pointerup', (e) => {
  if (!zoneDrag)
    return;

  e.stopImmediatePropagation();

  const { a, t } = zoneDrag;
  const b = cursorGround(e) ?? a;
  const z = zoneFrom(a, b, t);
  const src = addTemplates.get(placing);

  zoneDrag = null;
  controls.enabled = true;
  placing = null;
  renderAddList();

  if (z.size[0] >= 0.5 || z.size[2] >= 0.5)
    return addItem(src, z.pos, z);

  zoneDefaultSize(t.sub).then((size = t.size) => addItem(src, [a.x - size[0] / 2, a.y, a.z - size[2] / 2], { size, rot: [0, 0, 0] }));
}, true);

// Objects are pressed into place: a click puts one down, and dragging before letting go turns it to face the cursor.
let placeDrag = null;
let placeArrow = null;

// The item just placed ([type, index]): its level events window stays shut until something is picked by hand (pickedByHand).
let lastPlaced = null;

const isLastPlaced = (it) => !!lastPlaced && (lastPlaced[0] === 'pending' || (it?.type === lastPlaced[0] && it.index === lastPlaced[1]));
const rememberPlaced = () => (lastPlaced = sel ? [sel.it.type, sel.it.index] : null);

// While dragging, a flat arrow from the placement point shows which way the object will face (yaw in radians, null removes it).
function showPlaceArrow(at, yaw)
{
  const markers = root?.getObjectByName('markers');

  if (yaw === null || !markers)
  {
    placeArrow?.removeFromParent();
    placeArrow = null;

    return;
  }

  if (!placeArrow || placeArrow.parent !== markers)
  {
    // Drawn pointing +Z (the way models face), in the ground plane: a stem and a head, 3 units long, in the page's accent colour.
    const points = [[-0.15, 0], [0.15, 0], [0.15, 2], [0.6, 2], [0, 3], [-0.6, 2], [-0.15, 2]].map(([x, y]) => new THREE.Vector2(x, y));
    const accent = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#e8b84a');
    const over = { color: accent, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true };
    const fill = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(points)).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ ...over, opacity: 0.55 }));
    const outline = [...points, points[0]].map((p) => new THREE.Vector3(p.x, 0, p.y));
    const edge = new THREE.Line(new THREE.BufferGeometry().setFromPoints(outline), new THREE.LineBasicMaterial({ ...over, opacity: 0.85 }));

    fill.renderOrder = 10;
    edge.renderOrder = 11;
    placeArrow = new THREE.Group().add(fill, edge);
    placeArrow.traverse((o) => (o.raycast = () => {}));
    markers.add(placeArrow);
  }

  placeArrow.position.copy(at);
  placeArrow.rotation.set(0, yaw, 0);

  // A constant size on screen, like the markers: about an eighth of the view's height at any zoom.
  const far = camera.position.distanceTo(placeArrow.getWorldPosition(new THREE.Vector3()));

  placeArrow.scale.setScalar((far * 0.04) / markers.getWorldScale(new THREE.Vector3()).x);
}

const placeTurns = () => {
  const unit = placing?.startsWith('enemy:') && !TRAIN_UNITS.has(+placing.slice(6));

  return (editMode === 'objects' || editMode === 'events') && !placingNeedsPath() && (unit || placing?.startsWith('prop:') || placingTemplate()?.type === 0);
};

function placeKind(kind, at, rot = null)
{
  if (kind.startsWith('enemy:') || kind.startsWith('prop:'))
    return placeEnemy(kind, at, null, rot);

  placing = null;
  lastPlaced = ['pending'];
  renderAddList();

  const src = sel && String(markerKind(sel.it)) === kind && (kind !== 'zmus' || sel.it.musicTrigger) ? sel.it : addTemplates.get(kind);

  return Promise.resolve(addItem(src, at, undefined, rot)).finally(() => {
    rememberPlaced();
    syncSelPanel();
  });
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || placeBusy || gizmo.axis || !placeTurns() || placingPath(e))
    return;

  const a = placePoint(e);

  if (!a)
    return;

  placeDrag = { a, x: e.clientX, y: e.clientY, rot: null, q: ghost?.quaternion.clone() };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}, true);
canvas.addEventListener('pointermove', (e) => {
  if (!placeDrag)
    return;

  e.stopImmediatePropagation();

  const b = cursorGround(e);
  const { a } = placeDrag;

  if (!b || Math.hypot(e.clientX - placeDrag.x, e.clientY - placeDrag.y) < 8 || Math.hypot(b.x - a.x, b.z - a.z) < 1e-3)
    return;

  // Models look down +Z, so the yaw toward the cursor is atan2(dx, dz) in game space.
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);

  placeDrag.rot = [0, THREE.MathUtils.radToDeg(yaw), 0];
  showPlaceArrow(a, yaw);

  if (ghost)
    ghost.quaternion.setFromRotationMatrix(placementRotation(placeDrag.rot));
}, true);
canvas.addEventListener('pointerup', (e) => {
  if (!placeDrag || e.button !== 0)
    return;

  e.stopImmediatePropagation();

  const { a, rot, q } = placeDrag;

  placeDrag = null;
  showPlaceArrow(null, null);
  controls.enabled = true;

  if (q)
    ghost?.quaternion.copy(q);

  if (placing)
    placeKind(placing, a.toArray(), rot);
}, true);
$('addSearch').oninput = renderAddList;

// The wheel scrolls the bar sideways, as it has nothing to scroll vertically.
$('addList').addEventListener('wheel', (e) => {
  const el = e.currentTarget;

  if (el.scrollWidth <= el.clientWidth || e.deltaX)
    return;

  el.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });

// The bar fills the gap between the controls help and the scene panel, whose sizes change with the mode.
// How far each side edge is pulled in from the gap (dragging a side handle), remembered; the bar keeps ADD_BAR_MIN_W of width.
const ADD_BAR_MIN_W = 280;
let addInsets = stored('rs64.addInsets', { l: 0, r: 0 });

function layoutAddBar()
{
  const bar = $('addBar');
  const help = $('help').hidden ? $('helpShow') : $('help');
  const scene = $('scene');
  const left = help.offsetLeft + help.offsetWidth + 10;
  const right = scene.offsetWidth ? bar.parentElement.clientWidth - scene.offsetLeft + 10 : 10;

  // A narrow window gives the insets up before the bar goes under its minimum.
  const room = Math.max(0, bar.parentElement.clientWidth - left - right - ADD_BAR_MIN_W);
  const k = addInsets.l + addInsets.r > room ? room / (addInsets.l + addInsets.r) : 1;

  bar.style.left = `${left + addInsets.l * k}px`;
  bar.style.right = `${right + addInsets.r * k}px`;
}

for (const side of ['l', 'r'])
{
  const handle = $(side === 'l' ? 'addResizeL' : 'addResizeR');

  handle.onpointerdown = (e) => {
    const start = addInsets[side];

    handle.setPointerCapture(e.pointerId);

    handle.onpointermove = (m) => {
      const moved = side === 'l' ? m.clientX - e.clientX : e.clientX - m.clientX;

      addInsets = { ...addInsets, [side]: Math.max(0, start + moved) };
      layoutAddBar();
    };

    handle.onpointerup = () => {
      handle.onpointermove = handle.onpointerup = null;
      store('rs64.addInsets', addInsets);
    };
  };

  handle.ondblclick = () => {
    addInsets = { ...addInsets, [side]: 0 };
    store('rs64.addInsets', addInsets);
    layoutAddBar();
  };
}

// Dragging the bar's top edge makes it taller, and each category then runs down more rows, so it gets narrower and more fit across.
function setAddBarHeight(px)
{
  $('addBar').style.height = `${px || ADD_BAR_HEIGHT}px`;
  document.documentElement.style.setProperty('--add-h', `${px || ADD_BAR_HEIGHT}px`);
  fitAddRows();
}

function fitAddRows()
{
  const list = $('addList');
  const head = list.querySelector('.addGroup > b');

  if (!head)
    return list.style.removeProperty('--add-rows');

  // A picture row, whether its picture has loaded yet or not.
  const row = addEntries[0]?.key.startsWith('enemy:') ? ADD_THUMB_ROW : list.querySelector('.addRow').offsetHeight + 1;

  list.style.setProperty('--add-rows', Math.max(3, Math.floor((list.clientHeight - head.offsetHeight - 8) / row)));
}

setAddBarHeight(stored('rs64.addHeight', null));
new ResizeObserver(fitAddRows).observe($('addList'));

$('addResize').onpointerdown = (e) => {
  const handle = $('addResize');
  const bar = $('addBar');
  const start = bar.offsetHeight;
  let px = start === ADD_BAR_HEIGHT ? null : start;

  handle.setPointerCapture(e.pointerId);

  handle.onpointermove = (m) => {
    const wanted = start + e.clientY - m.clientY;

    px = wanted < ADD_BAR_HEIGHT + 24 ? null : Math.min(wanted, bar.parentElement.clientHeight - 20);
    setAddBarHeight(px);
  };

  handle.onpointerup = () => {
    handle.onpointermove = handle.onpointerup = null;
    store('rs64.addHeight', px);
  };
};

const addBarObserver = new ResizeObserver(layoutAddBar);

[$('addBar').parentElement, $('help'), $('helpShow'), $('scene')].forEach((el) => addBarObserver.observe(el));

function stopPlacing()
{
  placing = null;
  renderAddList();
  attachGizmo();
  syncSelPanel();
}

$('addCancel').onclick = stopPlacing;

// Enemies keep placing until stopped; clicks wait for each add to land so two never overlap.
async function placeEnemy(kind, at, path, rot = null)
{
  placeBusy = true;

  try {
    await (kind.startsWith('prop:') ? addProp(kind, at, rot) : addEnemy(+kind.slice(6), at, path, rot, placePathFor === kind && placePath === '__new'));
    rememberPlaced();
  } finally {
    placeBusy = false;
    renderAddList();
  }
}

function fillAddEnemies()
{
  const have = new Set();

  root?.traverse((o) => editItemOf(o)?.type === 0 && have.add(editItemOf(o).sub));
  addEntries = [];

  for (const [group, subs] of ENEMY_GROUPS)
  {
    for (const s of subs.filter((x) => have.has(x) || UNITS_ANY_LEVEL.has(x)).sort((a, b) => SUBTYPES[a].localeCompare(SUBTYPES[b])))
    {
      addEntries.push({ key: 'enemy:' + s, group, label: UNIT_LABELS[s] ?? SUBTYPES[s], find: SUBTYPE_MODEL[s], foreign: !have.has(s), icon: icon(TYPES[0]) });
    }
  }

  if (propCatalog)
  {
    for (const [key, c] of propCatalog)
      addEntries.push({
        key,
        group: lvName(c.dir.split('/').pop()),
        label: c.label,
        find: c.model,
        tip: c.model,
        foreign: c.dir !== selected,
        icon: icon(TYPES[0])
      });
  }
  else
  {
    getPropCatalog().then(() => editMode === 'objects' && fillAddEnemies());
  }

  renderAddList();
}

const unitsOf = (bytes) => parseDAT(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).items.filter((x) => x.type === 0);

// A placed unit gets a name of its own: a template's may be one a mission script looks up, which would also block deleting it.
function nameUnit(bytes, unit, base)
{
  const code = romBytes.subarray(0, BLOB_START);
  const name = uniqueName(bytes, base.replace(/[^A-Za-z0-9]+/g, '_'), { has: (n) => nameUses(code, n, 0, 0) > 0 });

  return datNameItem(bytes, unit, name);
}

// A whole train from the DAT `from`, every car on the given path, or on a new one at pos.
async function addTrain(sub, from, pos, path)
{
  const dat = selected + '/dat';
  const units = async () => parseDAT(await rom.read(dat)).items.filter((x) => x.type === 0);
  const first = (await units()).length;

  await historyGroup(`Add ${SUBTYPES[sub]}`, async () => {
    await editAsset(dat, (bytes) => {
      let out = datAddTrain(bytes, from, sub, pos);

      for (let i = first; i < unitsOf(out).length; i++)
        out = nameUnit(out, unitsOf(out)[i], SUBTYPES[sub]);

      return out;
    });

    if (!path)
      await newPathFor((await units())[first]);

    const name = path?.name ?? npcPathGet(await rom.read(dat), (await units())[first]);

    await editAsset(dat, (bytes) => {
      let out = bytes;
      const count = parseDAT(new DataView(out.buffer)).items.filter((x) => x.type === 0).length;

      for (let i = first; i < count; i++)
        out = npcSetPath(out, parseDAT(new DataView(out.buffer)).items.find((x) => x.type === 0 && x.index === i), name);

      return out;
    });
  });

  await reselect(0, first);
}

// Buildings, capital ships and the like by model, from every level's package: 'prop:<model>' -> the first record naming it.
let propCatalog = null;

async function getPropCatalog()
{
  if (propCatalog)
    return propCatalog;

  const found = new Map();

  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    const dv = await rom.read(p);
    const inPackage = await packageModels(p.slice(0, -4));

    for (const it of parseDAT(dv).items.filter((x) => x.type === 0 && MODEL_UNITS.has(x.sub)))
    {
      const model = unitModelName(dv, it);
      const key = 'prop:' + model;

      // A kind the game loads by subtype (the power transmitter) names a model outside the packages and needs none of them.
      if (!model || found.has(key) || !(inPackage.has(model) || SUBTYPE_MODEL[it.sub]))
        continue;

      found.set(key, { dir: p.slice(0, -4), item: it, model, label: propBaseLabel(it.name || model) });
    }
  }

  // Props of one level that would share a label (Corellia's six "City" blocks) add the part of their model names that differs.
  const groups = new Map();

  for (const c of found.values())
    groups.set(c.dir + '|' + c.label, [...(groups.get(c.dir + '|' + c.label) ?? []), c]);

  for (const list of [...groups.values()].filter((l) => l.length > 1))
  {
    const stems = list.map((c) => c.model.replace(/_(hi|lo)(?=_|$)/, '').replace(/new$/, ''));
    let n = 0;

    while (stems.every((s) => s[n] === stems[0][n]) && n < stems[0].length)
      n++;

    list.forEach((c, k) => (c.label = `${c.label} ${stems[k].slice(n).replace(/^_+/, '').toUpperCase() || k + 1}`));
  }

  return propCatalog = found;
}

// A prop's name as a label: its DAT name (or model) without copy numbers, a leading "20_" or underscores, CamelCase split, capitalised;
// too short a name (b, me1) reads as Building.
function propBaseLabel(name)
{
  const s = name.replace(/[_\s]*\d*$/, '').replace(/^\d+_/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').trim();

  // A lowercase one-letter kind prefix (b_building) adds nothing.
  const t = s.replace(/^[a-z]\s+/, '');

  return t.length < 4 ? 'Building' : t[0].toUpperCase() + t.slice(1);
}

const packageCache = new Map();

// Model names in a level folder's own packages.
async function packageModels(dir)
{
  if (packageCache.has(dir))
    return packageCache.get(dir);

  const names = new Set();

  for (const pk of ['opkg', 'opkg2'])
    if (rom.assets.has(`${dir}/${pk}_HOB`))
      parseHOB(await rom.read(`${dir}/${pk}_HOB`)).objects.forEach((o) => names.add(o.name));

  packageCache.set(dir, names);

  return names;
}

// Every level any level of this mod borrows from.
async function borrowedPackages()
{
  const found = new Set();

  for (const p of [...dirty].filter((x) => x.endsWith('/packages.json')))
  {
    try {
      JSON.parse(await virtualText(p) || '{}').levels?.forEach((lv) => found.add(lv));
    } catch { /* an unreadable file borrows nothing */ }
  }

  return found;
}

let textureClashes = null;

// Texture names that the level packages and shared unit models use with different pixels, size or format.
async function getTextureClashes()
{
  if (textureClashes)
    return textureClashes;

  const seen = new Map();
  const clashes = new Set();

  for (const p of [...rom.assets.keys()].filter((x) => /_HMT$/.test(x) && /^data\/(level\/lv_.\/opkg|imp_stuff|gnrc_stuff|reb_stuff|pl_crafts)/.test(x)))
  {
    let textures;

    try {
      textures = parseHMT(await rom.read(p)).textures;
    } catch {
      continue;
    }

    for (const t of textures)
    {
      const key = `${t.w}x${t.rows}.${t.type}.${t.depth}.${t.flags}.${t.rgba.reduce((h, v) => Math.imul(h ^ v, 16777619), 2166136261)}`;

      if (seen.has(t.name) && seen.get(t.name) !== key)
        clashes.add(t.name);

      seen.set(t.name, key);
    }
  }

  return textureClashes = clashes;
}

// The level's packages.json: the given level joins, and a level none of this level's objects still need leaves.
async function syncPackages(dir, add)
{
  const path = PACKAGES_PATH(rulesFolderOf(dir));
  const text = await virtualText(path);
  let current = [];

  try {
    current = JSON.parse(text || '{}').levels ?? [];
  } catch { /* an unreadable file starts over */ }

  const dv = await rom.read(dir + '/dat');
  const named = new Set(parseDAT(dv).items.filter((x) => x.type === 0).map((x) => unitModelName(dv, x)));
  const own = await packageModels(dir);
  const keep = [];

  for (const lv of new Set(add ? [...current, add] : current))
    if ([...await packageModels('data/level/' + lv)].some((m) => named.has(m) && !own.has(m)))
      keep.push(lv);

  // Level order, which is the order the Add list prefers a model that several levels have.
  keep.sort();

  const next = JSON.stringify({ version: 1, levels: keep }) + '\n';

  if (keep.join() === current.join())
    return;

  await editText(path, next, 'Level packages');

  const clashes = await getTextureClashes();
  const borrowed = await borrowedPackages();

  for (const lv of keep.filter((x) => !current.includes(x)))
    await editAsset(`data/level/${lv}/opkg_HMT`, (bytes) => hmtRenameTextures(bytes, lv, clashes));

  for (const lv of current.filter((x) => !borrowed.has(x)))
    await editAsset(`data/level/${lv}/opkg_HMT`, (bytes) => hmtRestoreNames(bytes, edits.get(`data/level/${lv}/opkg_HMT`)));
}

// Borrowed packages, by size on disk. Mos Eisley ran out of memory at about 850 KB while loading them, and the mission allocates more once it runs.
const PACKAGE_BUDGET = 500 * 1024;
const packageSize = (lv) => ['HOB', 'HMT'].reduce((n, x) => n + (rom.assets.get(`data/level/${lv}/opkg_${x}`)?.size ?? 0), 0);

async function packageFits(dir, lv, model)
{
  if ((await packageModels(dir)).has(model) || !(await packageModels('data/level/' + lv)).has(model))
    return true;

  let current = [];

  try {
    current = JSON.parse(await virtualText(PACKAGES_PATH(rulesFolderOf(dir))) || '{}').levels ?? [];
  } catch { /* an unreadable file counts as empty */ }

  return [...new Set([...current, lv])].reduce((n, l) => n + packageSize(l), 0) <= PACKAGE_BUDGET;
}

const setRecordRot = (rec, rot) => rot?.forEach((v, a) => new DataView(rec.buffer).setFloat32(0x1C + a * 4, v));

async function addProp(key, pos, rot = null)
{
  const c = (await getPropCatalog()).get(key);

  if (!await packageFits(selected, c.dir.split('/').pop(), c.model))
  {
    alert('This level already uses as many models from other levels as the game has memory for. Delete some of them first.');

    return;
  }

  const dv = await rom.read(c.dir + '/dat');
  const rec = new Uint8Array(dv.buffer, dv.byteOffset + c.item.offset, dv.getUint32(c.item.offset + 8)).slice();
  const dat = selected + '/dat';

  setRecordRot(rec, rot);

  await historyGroup(`Add ${c.label}`, async () => {
    await editAsset(dat, (bytes) => {
      const out = datAddEnemy(bytes, rec, pos, undefined, c.dir !== selected);

      return nameUnit(out, unitsOf(out).at(-1), c.label);
    });

    await syncPackages(selected, c.dir.split('/').pop());
  });

  await reselect(0, parseDAT(await rom.read(dat)).items.filter((x) => x.type === 0).length - 1);
}

// path: a flight path of this level for it to start on. With newPath (the default for a unit that must have a path) it gets a new one at pos when none is given.
async function addEnemy(sub, pos, path, rot = null, newPath = UNITS_NEED_PATH.has(sub))
{
  const t = await enemyTemplate(sub);

  if (!t)
    return;

  const dv = await rom.read(t.dir + '/dat');
  const rec = new Uint8Array(dv.buffer, dv.byteOffset + t.item.offset, dv.getUint32(t.item.offset + 8)).slice();
  const label = `Add ${SUBTYPES[sub]}`;

  new DataView(rec.buffer).setUint16(0, sub);
  setRecordRot(rec, rot);

  if (TRAIN_UNITS.has(sub))
    return addTrain(sub, u8(dv), path ? path.points[1] : pos, path);

  await historyGroup(label, async () => {
    await editAsset(selected + '/dat', (bytes) => {
      const out = datAddEnemy(bytes, rec, path ? path.points[1] : pos, path?.name, t.dir !== selected);

      return nameUnit(out, unitsOf(out).at(-1), SUBTYPES[sub]);
    }, label);

    const added = (await levelItems(selected)).filter((x) => x.type === 0).at(-1);

    // After the unit reads back, so the guns come after it in the list and it stays the one selected below.
    if (sub === 0x37)
      await editAsset(selected + '/dat', (bytes) => datAddDevastatorGuns(bytes, u8(dv), rec));

    if (newPath && !path)
      await newPathFor(added, THREE.MathUtils.degToRad(added.rot[1]));
    else
      await reselect(0, added.index, true);
  });
}

function nameRow(it)
{
  const row = elem('label', { className: 'field' }, elem('span', { textContent: 'Name' }));

  const inp = elem('input', {
    type: 'text',
    value: it.name ?? '',
    maxLength: 47,
    placeholder: '(unnamed)',
    title: 'Rules, camera shots and NPCs flying it follow a new name'
  });

  inp.onchange = () => renameObject(it, inp.value.trim()).catch((e) => {
    alert(e.message);
    inp.value = it.name ?? '';
  });

  row.append(inp);

  return row;
}

const HELP_TOOL_NAMES = { view: 'select', translate: 'move', rotate: 'rotate', scale: 'scale' };

// The shortcut rows that only apply to the current selection.
const HELP_WHEN = {
  selected: () => !!sel,
  tools: () => sel && !sel.fixed && editTools(sel).length,
  axes: () => !!group || (HELP_WHEN.tools() && !sel.it.pathEvent),
  duplicate: () => sel && !sel.fixed,
  eventCopy: () => !!sel?.it.pathEvent,
  eventPaste: () => canPasteEvent(),
  remove: () => sel && canDelete(sel.it),
  path: () => sel && sel.it.type === 3 && sel.it.sub === 3 && sel.it.points?.length >= 4 && !sel.pathNode
};

function syncHelp()
{
  for (const el of document.querySelectorAll('#help [data-when]'))
    el.hidden = !el.dataset.modes.split(' ').includes(editMode ?? 'none') || !HELP_WHEN[el.dataset.when]();

  if (!HELP_WHEN.tools())
    return;

  const on = ['view', ...editTools(sel)];
  const keys = Object.entries(TOOL_KEYS).filter(([, tool]) => on.includes(tool));

  $('helpToolKeys').textContent = keys.map(([code]) => code.slice(3)).join(' ');
  $('helpToolNames').textContent = keys.map(([, tool]) => HELP_TOOL_NAMES[tool]).join(', ');
}

// Copies an item's record with a new position and appends it as the last of its kind, so no existing index moves.
// src is an item of this level, or { it, dv } from another level's DAT (copied inert). zone: { size, rot } written over a zone's footprint (+0x28) and rotation (+0x1C) when it was dragged out.
async function addItem(src, pos, zone, rot = null)
{
  const dir = selected;
  const dv = src.dv ?? (await rom.read(dir + '/dat'));
  const it = src.dv ? src.it : recordNow(dv, src.it ?? src);
  let rec = new Uint8Array(dv.buffer, dv.byteOffset + it.offset, dv.getUint32(it.offset + 8)).slice();

  if (src.dv)
    rec = recordInert(rec, it);

  pos.forEach((v, a) => new DataView(rec.buffer).setFloat32(0x10 + a * 4, v));

  if (rot)
    rot.forEach((v, a) => new DataView(rec.buffer).setFloat32(0x1C + a * 4, v));

  if (zone)
    zone.size.concat(zone.rot).forEach((v, a) => new DataView(rec.buffer).setFloat32((a < 3 ? 0x28 : 0x1C - 12) + a * 4, v));

  // A copy keeps its source's name; one that rules or the stock script name gets its own, so it never takes over their lookups and can be renamed.
  const ruled = await ruleNames(dir);
  const ownName = it.name && (ruled.has(it.name) || scriptFinds(it.name, dir));

  const newest = (bytes) => parseDAT(dvOf(bytes)).items.filter((x) => x.type === it.type).reduce((a, b) => (a && a.index >= b.index ? a : b), null);

  await historyGroup(`Add ${it.name || TYPES[markerKind(it)]?.label || 'item'}`, async () => {
    await editAsset(dir + '/dat', (bytes) => datAddItem(bytes, it.type, rec));

    // A trigger area from another level would still wait for that level's units, and may be sized for them, so the copy is set off by the
    // player and reaches at least 10 units.
    if (src.dv && isTriggerArea(it))
    {
      await editAsset(dir + '/dat', (bytes) => {
        const set = triggerSetActivators(bytes, newest(bytes), ['ply']);

        return setTriggerRadius(set, newest(set), Math.max(it.radius ?? 0, 10));
      });
    }

    if (ownName)
      await editAsset(dir + '/dat', (bytes) => datNameItem(bytes, newest(bytes), uniqueName(bytes, it.name, ruled)));

    // A linked music region gets its own trigger area; sharing the source's would leave the new region with no way to start its song.
    if (it.type === 6 && it.sub === 0x10 && it.zoneLinks?.length)
    {
      const t = it.musicTrigger ? { it: it.musicTrigger, dv } : addTemplates.get('zmtrig') ?? (await foreignTemplates(dir)).get('zmtrig');
      const tDv = t.dv ?? dv;
      const tRec = new Uint8Array(tDv.buffer, tDv.byteOffset + (t.it ?? t).offset, tDv.getUint32((t.it ?? t).offset + 8)).slice();

      await editAsset(dir + '/dat', (bytes) => musicAddTrigger(bytes, newest(bytes), tRec, MUSIC_NEW_MARGIN, ...mapSize()));
    }
  });

  await reloadLevel(dir);

  const last = editObjects().filter(([, x]) => x.type === it.type && x.sub === it.sub).reduce((a, b) => (a && a[1].index >= b[1].index ? a : b), null);

  if (last)
    select(last[0]);
}

// The view as a camera position in level terms: the eye, and the ZYX rotation (degrees) that turns the camera marker's -Z onto the view's.
function viewAsCameraPose()
{
  const space = root.getObjectByName('markers');
  const worldQ = space.getWorldQuaternion(new THREE.Quaternion());
  const q = worldQ.invert().multiply(camera.getWorldQuaternion(new THREE.Quaternion()));
  const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');

  return {
    pos: space.worldToLocal(camera.getWorldPosition(new THREE.Vector3())).toArray(),
    rot: [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r))
  };
}

// A new sequence camera framed like the view, aiming at nothing and leading nowhere, under a name of its own.
async function addSeqCamera(dir, base)
{
  const { it, dv } = (await foreignTemplates(dir)).get('cam');
  const rec = recordInert(new Uint8Array(dv.buffer, dv.byteOffset + it.offset, dv.getUint32(it.offset + 8)).slice(), it);
  const r = dvOf(rec);
  const { pos, rot } = viewAsCameraPose();

  pos.forEach((v, a) => r.setFloat32(0x10 + a * 4, v));
  rot.forEach((v, a) => r.setFloat32(0x1C + a * 4, v));
  r.setFloat32(0x60, 3);

  let made = null;

  await editAsset(dir + '/dat', (bytes) => {
    const newest = (b) => parseDAT(dvOf(b)).items.filter((x) => x.type === 0).reduce((a, x) => (a.index >= x.index ? a : x));
    let out = datAddItem(bytes, 0, rec);
    const name = uniqueName(out, base);

    out = datNameItem(out, newest(out), name);
    out = recordSetName(out, newest(out), 0x64, '-');
    out = recordSetName(out, newest(out), 0x68, '-');
    made = { name, index: newest(out).index };

    return out;
  }, `New camera ${base}`);

  return made;
}

async function addCameraAtView(src)
{
  if (!src)
    return;

  const { pos, rot } = viewAsCameraPose();

  await addItem(src, pos, null, rot);
}

// Dragging an Audio row (a click still opens it) onto a cutscene's Audio lane. Esc or a drop elsewhere does nothing.
let listDrag = null;

function dragRow(g, r)
{
  g.draggable = true;

  g.ondragstart = (e) => {
    listDrag = { audio: r.row, label: r.label };
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', r.label);
  };

  g.ondragend = () => {
    listDrag = null;
    document.querySelectorAll('.dropOk').forEach((x) => x.classList.remove('dropOk'));
  };
}

// el takes a dragged row while ok() holds, highlighted under it.
function listDropTarget(el, ok, onDrop) {
  el.ondragover = (e) => {
    if (!ok())
      return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('dropOk');
  };

  el.ondragleave = () => el.classList.remove('dropOk');

  el.ondrop = (e) => {
    el.classList.remove('dropOk');

    if (!ok())
      return;

    e.preventDefault();
    e.stopPropagation();
    onDrop(e);
  };
}

// Event kinds any level can add, copied from another level when this one has none (a blank level starts with only its player start):
// the template's stock DAT first, then the stock levels in order.
const FOREIGN_KINDS = ['player', 'wing', 'cam', 'zhi', 'zlo', 'zmus', 'zunit', 'zmtrig', 'tvoice', 'tevent', 'tspawn', 'troam', 'twaypoint'];

async function foreignTemplates(dir)
{
  const tmpl = modLevelOf(dir)?.template;
  const first = tmpl != null ? `data/level/lv_${tmpl.toString(36)}/dat` : null;
  const out = new Map();
  const dats = [...rom.assets.keys()].filter((k) => /^data\/level\/lv_[0-9a-i]\/dat$/.test(k)).sort((a, b) => (b === first) - (a === first) || a.localeCompare(b));

  for (const p of dats) {
    const dv = await rom.read(p);

    for (const it of parseDAT(dv).items)
    {
      const k = String(markerKind(it));

      if (FOREIGN_KINDS.includes(k) && !it.pathEvent && !out.has(k) && (k !== 'zmus' || it.zoneLinks?.length))
        out.set(k, { it, dv });
    }
  }

  return out;
}

async function fillAddKinds()
{
  addTemplates = new Map();

  for (const m of root?.getObjectByName('markers')?.children ?? [])
  {
    const it = m.userData.item;

    if (!it || it.pathEvent)
      continue;

    const k = String(markerKind(it));

    if (!addTemplates.has(k) && (k !== 'zmus' || it.zoneLinks?.length))
      addTemplates.set(k, it);
  }

  const local = new Set(addTemplates.keys());
  const dir = selected;

  for (const [k, t] of await foreignTemplates(dir))
    if (!addTemplates.has(k))
      addTemplates.set(k, t);

  if (dir !== selected || !markerMode())
    return;

  addEntries = [];

  for (const [group, kinds] of LEGEND_GROUPS.filter(([g]) => g.startsWith('Path') === (editMode === 'paths')))
  {
    for (const k of kinds ?? [...addTemplates.keys()].filter((x) => x.startsWith('path:') || x === '3'))
      if (addTemplates.has(k))
        addEntries.push({ key: k, group, label: TYPES[k]?.label ?? k, tip: TYPES[k]?.tip, foreign: !local.has(k), icon: TYPES[k] ? icon(TYPES[k]) : '' });
  }

  renderAddList();
}
