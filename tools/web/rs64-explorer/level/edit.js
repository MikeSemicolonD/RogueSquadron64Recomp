'use strict';

// ---- Level editing ----
// The Edit button switches the level view from viewing to editing: Terrain (sculpt and paint), Objects (placed type-0 items) and Events
// (paths, zones, triggers and the rest). A left click selects; the gizmo moves a proxy in game space (the world group's frame) and each
// finished drag or field change rewrites the item's floats in place in the level DAT. Q/W/E/R pick the tool as in Unity; with the right
// mouse button held those keys fly the camera instead.
let rulesPanelDir = null;
let lookPanelDir = null;
let editMode = null;
let lastEditMode = 'objects';
let editTool = 'translate';
let sel = null;

// Several items selected at once (Shift+click, or a double-click on a unit or path for its whole route); sel is null meanwhile.
let group = null;
let placing = null;
let placeBusy = false;
let keepPlacing = false;
let objDir = null;
let objRows = [];
let objItems = [];
let objPick = null;
let levelPanelDir = null;
let levelPanelKey = '';
let levelSaving = Promise.resolve();
let rulePathPick = null;
let lastSpawn = { kind: 0x0C, count: 4 };
let objSaving = Promise.resolve();
const objBoxes = [];
let rmbHeld = false;
let addTemplates = new Map();
const gizmo = new TransformControls(camera, canvas);
const editProxy = new THREE.Object3D();
const _eq = new THREE.Quaternion();
scene.add(gizmo.getHelper());
gizmo.addEventListener('mouseDown', onTrackGizmoDown);
gizmo.addEventListener('mouseUp', onTrackGizmoUp);
gizmo.addEventListener('mouseUp', onCrawlGizmoUp);
gizmo.addEventListener('objectChange', onCrawlGizmoMove);

// The gizmo also draws an unconnected arrowhead / box on each axis's negative side; keep only the ones on a line. Their invisible pickers
// go too, or a click on whatever sits on that side of the axis grabs the gizmo instead.
const gizmoRoot = gizmo.getHelper().children.find((c) => c.gizmo);
const gizmoParts = gizmoRoot?.gizmo;

for (const g of [gizmoParts?.translate, gizmoParts?.scale, gizmoRoot?.picker?.translate, gizmoRoot?.picker?.scale])
  for (const h of [...(g?.children ?? [])])
  {
    const a = { X: 'x', Y: 'y', Z: 'z' }[h.name];

    if (!a)
      continue;

    // Handle offsets are baked into each geometry (setupGizmo), so test where the geometry sits.
    h.geometry.computeBoundingBox();

    if (h.geometry.boundingBox.getCenter(new THREE.Vector3())[a] < -0.05)
      h.removeFromParent();
  }

// Edit panel buttons are icons (icons/<name>.svg); each keeps its label as the title (and accessible name).
function setEditIcon(b, name) {
  b.innerHTML = iconImg(name);
  b.setAttribute('aria-label', b.title);
}

// A panel button drawn as an icon, its label as the tooltip and accessible name.
function iconButton(icon, title, onclick) {
  const b = elem('button', { title, onclick });

  setEditIcon(b, icon);

  return b;
}

for (const b of $('editPanel').querySelectorAll('[data-icon]'))
  setEditIcon(b, b.dataset.icon);

for (const b of document.querySelectorAll('.histRow [data-icon], #cutEdit, #cutPickRow [data-icon], #cutInspector [data-icon], #viewNav [data-icon]'))
  setEditIcon(b, b.dataset.icon);

// The selected object's level events window opens with its button (off by default), remembered for the next visit.
let linksOn = !!stored('rs64.linksOn', false);

$('btnLinks').setAttribute('aria-pressed', linksOn);

$('btnLinks').onclick = () => {
  linksOn = !linksOn;
  store('rs64.linksOn', linksOn || null);
  $('btnLinks').setAttribute('aria-pressed', linksOn);
  syncSelPanel();
};

// The controls list waits behind a help button in its corner until asked for, remembered for the next visit.
function showHelp(on)
{
  $('help').hidden = !on;
  $('helpShow').hidden = on;
  store('rs64.helpShown', on || null);
}

for (const b of [$('helpHide'), $('helpShow')])
  setEditIcon(b, b.dataset.icon);

$('helpHide').onclick = () => showHelp(false);
$('helpShow').onclick = () => showHelp(true);
showHelp(!!stored('rs64.helpShown', false));

// The side panel's and the brush's sliders get step arrows that move them one notch, the same as dragging. The label names its slider, or a click on its text would press the first arrow.
for (const input of document.querySelectorAll('#opts input[type=range], #sculptRadius, #sculptStrength, #optFogDist, #optSpread'))
{
  const [down, up] = input.dataset.steps?.split('|') ?? ['Decrease', 'Increase'];

  const arrow = (icon, title, step) => {

    const b = iconButton(icon, title, () => {

      const before = input.value;

      step();

      if (input.value !== before)
        input.dispatchEvent(new Event('input'));
    });

    b.type = 'button';
    b.className = 'step';

    return b;
  };

  input.closest('label').htmlFor ||= input.id;
  input.before(arrow('chevronLeft', down, () => input.stepDown(+input.dataset.notch || 1)));
  input.after(arrow('chevronRight', up, () => input.stepUp(+input.dataset.notch || 1)));
}

// Fog distance back to 1x (the level's or cutscene's own), shown only when it is elsewhere.
const fogReset = iconButton('undo', 'Back to the level\'s or cutscene\'s own fog distance (1x)', () => {
  $('optFogDist').value = 1;
  $('optFogDist').dispatchEvent(new Event('input'));
});

const syncFogReset = () => (fogReset.hidden = +$('optFogDist').value === 1);

fogReset.id = 'fogReset';
fogReset.type = 'button';
fogReset.className = 'step';
$('fogVal').after(fogReset);
$('optFogDist').addEventListener('input', syncFogReset);
syncFogReset();

// The published site serves the save editor at save-editor/; in the repo it sits beside this folder.
if (/\/rs64-explorer\/(index\.html)?$/.test(location.pathname))
  $('saveEditorLink').href = '../save-editor/rs64_save_editor.html';

$('btnMod').append(elem('span', { id: 'btnModLabel', textContent: 'Export mod' }));
$('btnMod').removeAttribute('aria-label');
$('btnOpen').onclick = openProject;
$('btnSave').onclick = saveProject;
$('btnUndo').onclick = undoEdit;
$('btnRedo').onclick = redoEdit;

// Global (world) axes by default: X red, Y green pointing up, Z blue. Local follows the object's own (game, Y-down) frame.
let editSpace = 'world';

function setEditSpace(space)
{
  editSpace = space;
  gizmo.setSpace(space);

  const b = $('editSpace');

  b.title = space === 'world' ? 'Global axes: X red, Y green (up), Z blue. Click or press X for the object\'s local axes' : 'Local axes: the object\'s own frame. Click or press X for global axes';
  b.textContent = space === 'world' ? 'Global' : 'Local';
  b.setAttribute('aria-label', b.title);

  if (sel || group)
    attachGizmo();
}

setEditSpace('world');
$('editSpace').onclick = () => setEditSpace(editSpace === 'world' ? 'local' : 'world');
gizmo.addEventListener('dragging-changed', (e) => (controls.enabled = !e.value));
gizmo.addEventListener('objectChange', () => (group ? groupChange() : sel && proxyToItem()));

// A press on the gizmo that moves nothing is not an edit.
const editState = () => (group ? JSON.stringify([
  editProxy.position,
  editProxy.quaternion,
  editProxy.scale
].map((v) => v.toArray())) : sel && JSON.stringify([
  sel.it.pos,
  sel.it.rot,
  sel.it.scale,
  sel.it.size,
  sel.pathAt
]));

let dragStart = null;
gizmo.addEventListener('mouseDown', () => (dragStart = editState()));
gizmo.addEventListener('mouseUp', () => editState() !== dragStart && (group ? commitGroup() : sel && commitSel()));
canvas.addEventListener('pointerdown', (e) => e.button === 2 && (rmbHeld = true));
addEventListener('pointerup', (e) => e.button === 2 && (rmbHeld = false));

// Which transforms mean something in the DAT: placed models and zones have a rotation and a scale/size; the other type-0 markers (starts,
// restarts, cameras, spawns) a facing but no scale that matters; splines, triggers and path events a position only (spline points are
// relative to it, so moving a spline moves the whole path; a path event slides along its spline).
const editTools = (s) => (isMusicZone(s.it) ? ['translate', 'scale'] : (s.o.userData.placedItem || s.it.type === 6 ? ['translate', 'rotate', 'scale'] : (s.it.type === 0 ? ['translate', 'rotate'] : ['translate'])));
const TOOL_KEYS = { KeyQ: 'view', KeyW: 'translate', KeyE: 'rotate', KeyR: 'scale' };
const editItemOf = (o) => o.userData.placedItem ?? (o.parent?.name === 'markers' ? o.userData.item : null);

// Each mode clicks and hovers only what it edits: Objects = placed models, Paths = paths and their path events, Events = every other legend
// marker (spawns, restarts and cameras included). A box marks the hovered item and the selection.
const PICK_MODES = ['objects', 'events', 'paths'];
const pickMode = (m = editMode) => PICK_MODES.includes(m);
const markerMode = (m = editMode) => m === 'events' || m === 'paths';
const isPathItem = (it) => it?.type === 3 || !!it?.pathEvent;
const editTargetsFor = (mode) => (mode === 'objects' ? root.children.filter((o) => o.userData.placedItem && o.visible) : visibleMarkers().filter((o) => isPathItem(o.userData.item) === (mode === 'paths')));
const editTargets = () => editTargetsFor(editMode);

// Everything editable under the cursor in every edit mode, nearest first, each with the mode it is edited in (ground in front hides it).
function editHitsAll(e)
{
  const ground = groundDistance(e);
  const found = [];

  pick(e, []);

  for (const mode of PICK_MODES)
    for (const h of raycaster.intersectObjects(editTargetsFor(mode), true))
    {
      let o = h.object;
      let shown = h.distance <= ground + GROUND_SLACK;

      for (let p = o; p; p = p.parent)
        if (!p.visible)
          shown = false;

      while (o && !editItemOf(o))
        o = o.parent;

      const one = o && musicOuter(o);

      if (shown && one && !found.some((x) => x.o === one))
        found.push({ o: one, mode, at: h.distance });
    }

  return found.sort((a, b) => a.at - b.at);
}

// How far along the cursor's ray the ground is (Infinity with no terrain); a marker past it is hidden by the ground and is not picked.
// Markers sit on or just under the ground (draped rings), hence the small allowance.
const GROUND_SLACK = 0.5;

function groundDistance(e)
{
  const terrain = root?.getObjectByName('terrain');
  const p = terrain?.visible && terrain.userData.tiles ? terrainRay(e, terrain) : null;

  return p ? terrain.localToWorld(p.clone()).distanceTo(raycaster.ray.origin) : Infinity;
}

function editHit(e) {
  const ground = root ? groundDistance(e) : Infinity;
  const h = root && pick(e, editTargets());
  let o = h && h.distance <= ground + GROUND_SLACK ? h.object : null;

  while (o && !editItemOf(o))
    o = o.parent;

  return o ? musicOuter(o) : null;
}

// Right-click in an edit mode lists every editable item under the cursor (nearest first) instead of the inspect card, so nested or
// overlapping ones can be picked; hovering a row boxes it in the view.
function editPickList(e)
{
  if (!pickMode())
    return null;

  // Every mode's things (only paths in Paths mode), so one list reaches all of them; picking one in another mode switches to it.
  const hits = editHitsAll(e).filter((h) => editMode !== 'paths' || h.mode === 'paths');
  const found = hits.map((h) => h.o);
  const modeOf = new Map(hits.map((h) => [h.o, h.mode]));

  const choose = (o) => {
    if (modeOf.get(o) !== editMode)
      setEditMode(modeOf.get(o));

    lastPlaced = null;
    select(o);
  };

  // A path event lists before its path, and a low detail region after the high one the game would use there.
  const rank = (o) => isLowLod(editItemOf(o)) - !!editItemOf(o).pathEvent;

  found.sort((a, b) => rank(a) - rank(b));

  $('tip').hidden = true;

  // A right-click only shows a popup, never selects: the list (one row or more), or on bare ground its card.
  if (!found.length)
    return null;

  const el = $('info');
  const list = elem('div');

  el.textContent = '';
  list.className = 'pickList';

  el.append(elem('b', {
    className: 'pickHead',
    textContent: `${found.length} under the cursor`
  }));

  for (const o of found)
  {
    const it = editItemOf(o);
    const placed = !!o.userData.placedItem;
    const row = elem('div');
    const color = placed ? TYPES[0].color : TYPES[markerKind(it)]?.color ?? 0xffffff;

    row.className = 'pickRow';
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.innerHTML = `<i style="background:#${color.toString(16).padStart(6, '0')}"></i><div>${esc(it.name || it.label || '(unnamed)')}</div><div class="kd">${esc(placed ? o.userData.source?.name ?? 'Object' : TYPES[markerKind(it)]?.label ?? 'Type ' + it.type)}</div>`;
    row.onmouseenter = row.onfocus = () => boxAround(hoverBox, o !== sel?.o && o);
    row.onmouseleave = row.onblur = () => boxAround(hoverBox, null);
    row.onclick = () => choose(o);

    row.onkeydown = (k) => {
      if (k.key === 'Enter')
        choose(o);
    };

    list.append(row);
  }

  el.append(list);

  const r = canvas.getBoundingClientRect();

  el.style.left = Math.min(e.clientX - r.left + 12, r.width - 390) + 'px';
  el.style.top = Math.min(e.clientY - r.top + 12, r.height - 220) + 'px';
  el.hidden = false;

  return 'pick:' + found.map((o) => o.uuid).join();
}

const hoverBox = new THREE.BoxHelper(new THREE.Object3D(), 0x8ab4ff);
const selBox = new THREE.BoxHelper(new THREE.Object3D(), 0xe8b84a);
hoverBox.visible = selBox.visible = false;
scene.add(hoverBox, selBox);

// A hover or selection outline: a box, or for a trigger ball its gradient fill (kept while the other outline still marks it).
function boxAround(box, o) {
  const fill = (o && o.userData.areaFill) || null;
  const prev = box.userData.fill;
  const other = box === hoverBox ? selBox : hoverBox;

  box.userData.fill = fill;

  if (prev && prev !== fill && prev !== other.userData.fill)
    prev.visible = false;

  if (fill)
    fill.visible = true;

  box.visible = !!o && !fill;

  if (o && !fill) {
    o.updateMatrixWorld(true);
    box.setFromObject(o);
  }
}

// Hover in Objects / Events mode; returns false when the normal marker tooltip should run.
let editHovered = null;

function editHudRows(o)
{
  const it = editItemOf(o);
  const f = (v) => v.map((n) => String(+n.toFixed(2)));
  const placed = !!o.userData.placedItem;

  const rows = [
    [o === editHovered ? 'hover' : 'selected', it.name || it.label || '(unnamed)'],
    ['kind', placed ? 'Object' : TYPES[markerKind(it)]?.label ?? 'Type ' + it.type]
  ];

  if (placed && o.userData.source)
    rows.push(['model', o.userData.source.name]);

  rows.push(['subtype', SUBTYPES[it.sub] ?? hex(it.sub)]);

  const pn = it.pathNodes?.[0];

  if (pn)
    rows.push(['along', `${pn.s.name || 'spline'} ${(((o === sel?.o && sel.pathAt) ?? pn.s.events[pn.k].at) * 100).toFixed(1)}%`]);
  else
    rows.push(['position', f(it.pos)]);

  if (it.rot && !pn)
    rows.push(['rotation', f(it.rot)]);

  if (it.scale && placed)
    rows.push(['scale', f(it.scale)]);

  if (it.size)
    rows.push(['size', f(it.size)]);

  if (it.radius > 0)
    rows.push(['radius', +it.radius.toFixed(2)]);

  // The X, Y and Z of position, rotation, scale and size line up in columns (the HUD is monospace).
  const vecs = rows.filter((r) => Array.isArray(r[1]));
  const width = [0, 1, 2].map((k) => Math.max(...vecs.map((r) => r[1][k]?.length ?? 0)));

  for (const r of vecs)
    r[1] = r[1].map((s, k) => s.padStart(width[k])).join(', ');

  return rows;
}

canvas.addEventListener('pointerleave', () => {
  if (!editHovered)
    return;

  editHovered = null;
  hud();
});

const pathHoverMat = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
let hoverLine = null;

function editHover(e)
{
  if (!editMode)
    return false;

  const handle = hoverCorner(e);

  // A route's link arrow sits over its path's line and wins the hover: it names the two paths it joins.
  let arrow = !handle && editMode === 'paths' && !e.buttons && routeArrows.length ? pick(e, routeArrows)?.object : null;

  while (arrow && !arrow.userData.link)
    arrow = arrow.parent;

  const o = pickMode() && !e.buttons && !gizmo.axis && !placing && !handle && !arrow ? editHit(e) : null;

  if (o !== editHovered) {
    editHovered = o;
    hud();
  }

  // In Paths mode a hovered path lights its line instead of getting a box.
  const line = editMode === 'paths' && o && o !== sel?.o && o.userData.item?.type === 3 ? (o.children.find((c) => c.isLine) ?? null) : null;

  if (line !== hoverLine) {
    if (hoverLine)
      hoverLine.material = hoverLine.userData.hoverMat;

    hoverLine = line;

    if (line) {
      line.userData.hoverMat = line.material;
      line.material = pathHoverMat;
    }
  }

  boxAround(hoverBox, !line && o !== sel?.o && o);
  canvas.style.cursor = handle ? 'move' : (o || placing ? 'pointer' : '');

  if (arrow)
  {
    const tip = $('tip');
    const r = canvas.getBoundingClientRect();

    tip.textContent = arrow.userData.link;
    tip.style.left = e.clientX - r.left + 14 + 'px';
    tip.style.top = e.clientY - r.top + 14 + 'px';
    tip.hidden = false;

    return true;
  }

  if (!markerMode() || !o)
    $('tip').hidden = true;

  return !markerMode() || !o;
}

function setEditMode(m)
{
  // One object's event window belongs to the mode it was opened in.
  if (m !== editMode && rulesPanelFocus?.it)
    $('rulesPanel').hidden = true;

  if (m)
    lastEditMode = m;

  editMode = m;
  placing = null;
  objSetPick(null);
  stopRulePathPick();

  if (!pickMode(m))
    closeObjectives();

  $('editPanel').classList.toggle('open', !!m);
  $('editTab').classList.toggle('on', !!m);
  $('editTab').setAttribute('aria-pressed', !!m);

  for (const b of $('editBody').querySelectorAll('[data-mode]'))
    b.classList.toggle('on', b.dataset.mode === m);

  // Edit-panel controls and help rows name the modes they show in; "none" is viewing.
  for (const el of document.querySelectorAll('[data-modes]'))
    el.hidden = !el.dataset.modes.split(' ').includes(m ?? 'none');

  $('optSculpt').checked = m === 'terrain';
  loadSculpt();
  $('info').hidden = true;
  hud();

  if (!markerMode(m))
    $('rulesPanel').hidden = true;

  if (markerMode(m))
    fillAddKinds();

  if (m === 'objects')
    fillAddEnemies();

  select(null);

  // Called once while the page loads, before lights.js defines it.
  window.lightsPanel?.();
}

$('editTab').onclick = () => setEditMode(editMode ? null : lastEditMode);

for (const b of $('editBody').querySelectorAll('[data-mode]'))
  b.onclick = () => setEditMode(b.dataset.mode);

for (const b of $('editBody').querySelectorAll('[data-tool]'))
  b.onclick = () => setTool(b.dataset.tool);

function setTool(t) {
  editTool = t;

  for (const b of $('editBody').querySelectorAll('[data-tool]'))
    b.classList.toggle('on', b.dataset.tool === t);

  attachGizmo();
}

function attachGizmo()
{
  if (group)
  {
    for (const b of $('editBody').querySelectorAll('[data-tool]'))
      b.disabled = false;

    if (editTool === 'view' || placing || rulePathPick)
      return void gizmo.detach();

    gizmo.setMode(editTool);
    gizmo.setSpace(editSpace);
    gizmo.showX = gizmo.showY = gizmo.showZ = true;
    gizmo.attach(editProxy);

    return showCorners();
  }

  const tools = sel && !sel.fixed ? editTools(sel) : [];

  for (const b of $('editBody').querySelectorAll('[data-tool]'))
    b.disabled = !!sel && b.dataset.tool !== 'view' && !tools.includes(b.dataset.tool);

  // No handles while placing, or a click near the last placed thing would grab them.
  if (tools.includes(editTool) && !placing && !rulePathPick)
  {
    gizmo.setMode(editTool);

    // A path event gets one arrow along its spline (the proxy's X is the tangent there); zones are footprints (height unused), so no vertical move.
    gizmo.setSpace(sel.pathNode ? 'local' : editSpace);
    gizmo.showX = true;
    gizmo.showY = !sel.pathNode && (sel.it.type !== 6 || editTool !== 'translate');
    gizmo.showZ = !sel.pathNode;
    gizmo.attach(editProxy);
  }
  else
    gizmo.detach();

  showCorners();
}

// A cutscene opened from a level event: Back returns to the level with that object, list and event window as they were.
async function previewCutscene(path)
{
  backTo = null;
  rememberLevel(true);

  // The cutscene reloads its level, which drops the way back; it is put back once the cutscene is open.
  const back = backTo;

  await showCutscene(path);
  backTo = back;

  // The preview plays in the same level, so the way back only needs to say Back.
  if (back)
  {
    $('btnBack').innerHTML = `${iconImg('chevronLeft')} Back`;
    $('btnBack').title = 'Back to editing, as you left it';
  }

  syncBackButton();
}

// The list window shows the level's own events (the globe) instead of the selected object's.
let levelEventsOn = false;

function select(marker)
{
  const o = marker && musicOuter(marker);

  // Picking an object leaves the level's list, and the level window opened from it.
  if (o && levelEventsOn)
  {
    levelEventsOn = false;

    if (!rulesPanelFocus?.it)
      $('rulesPanel').hidden = true;
  }

  // A selection (or clicking empty space) closes the right-click card.
  $('info').hidden = true;
  editHovered = null;
  sel = null;
  group = null;
  groupOutlines(null);
  gizmo.detach();
  editProxy.removeFromParent();

  if (o)
  {
    const it = editItemOf(o);

    // NPCs on a spline start on it whatever their own position says, and path events fire at a fraction along their spline,
    // so both move with the spline instead.
    sel = {
      o,
      it,
      fixed: o.userData.path ? `It starts where its path ${o.userData.path.name} starts. Move the path in Events mode to move it.` : null,
      pathNode: it.pathNodes?.[0]
    };

    if (sel.pathNode)
      sel.pathAt = sel.pathNode.s.events[sel.pathNode.k].at;

    o.parent.add(editProxy);
    sel.base = { scale: it.scale?.slice(), size: it.size?.slice(), mq: o.quaternion.clone(), ms: o.scale.clone(), pos0: it.pos.slice() };

    if (musicPartner(it))
      sel.base.gaps = musicGaps(it.musicRegion ?? it, it.musicTrigger ?? it);

    itemToProxy();
    sel.base.q = editProxy.quaternion.clone();
  }

  syncSelPanel();
  attachGizmo();
  boxAround(selBox, sel?.o);
  boxAround(hoverBox, null);
}

// One outline per group member.
const groupBoxes = [];

function groupOutlines(objs)
{
  for (const b of groupBoxes.splice(0))
  {
    b.removeFromParent();
    b.geometry.dispose();
  }

  for (const o of objs ?? [])
  {
    const b = new THREE.BoxHelper(o, 0xe8b84a);

    scene.add(b);
    groupBoxes.push(b);
  }
}

// Where a member turns about in Local mode, and counts toward the group's centre: a path's mean point, a zone's footprint centre, a unit on a path its start.
function memberCentre(o, it)
{
  if (it.points)
    return it.points.reduce((s, p) => s.add(new THREE.Vector3(...p)), new THREE.Vector3()).divideScalar(it.points.length);

  if (it.type === 6)
    return new THREE.Vector3(...it.pos).add(zoneHalf(it));

  return new THREE.Vector3(...(o.userData.path ? pathStart(o.userData.path) : it.pos));
}

// Selects objs as a group (one or none is a plain selection). Units on a path and path events ride their path, and music zones move with their
// partner, so those stay put in a group.
function selectGroup(objs)
{
  const list = [...new Set(objs.filter(Boolean).map(musicOuter))];

  if (list.length < 2)
    return select(list[0] ?? null);

  select(null);

  const members = list.map((o) => {
    const it = editItemOf(o);

    return {
      o,
      it,
      skip: !!o.userData.path || !!it.pathNodes || !!musicPartner(it) || isMusicZone(it),
      base: {
        pos: it.pos.slice(),
        rot: it.rot?.slice(),
        scale: it.scale?.slice(),
        size: it.size?.slice(),
        points: it.points?.map((p) => p.slice()),
        q: new THREE.Quaternion().setFromRotationMatrix(it.rot ? placementRotation(it.rot) : new THREE.Matrix4()),
        mq: o.quaternion.clone(),
        ms: o.scale.clone(),
        c: memberCentre(o, it)
      }
    };
  });

  const pivot = members.reduce((s, m) => s.add(m.base.c), new THREE.Vector3()).divideScalar(members.length);

  group = { members, pivot };
  root.add(editProxy);
  editProxy.position.copy(pivot);
  editProxy.quaternion.identity();
  editProxy.scale.set(1, 1, 1);
  groupOutlines(list);
  syncSelPanel();
  attachGizmo();
}

// Shift + drag boxes a selection: every item of this edit mode whose middle is inside the box joins it. It is registered after the
// corner listeners, so a Shift drag of a path point still moves the point.
let marquee = null;
const _marqueeBox = new THREE.Box3();
const _marqueeAt = new THREE.Vector3();

function marqueeHits(x0, y0, x1, y1)
{
  const r = canvas.getBoundingClientRect();

  return editTargets().filter((o) => {
    const p = _marqueeBox.setFromObject(o).getCenter(_marqueeAt).project(camera);
    const x = r.left + ((p.x + 1) / 2) * r.width;
    const y = r.top + ((1 - p.y) / 2) * r.height;

    return editItemOf(o) && p.z < 1 && x >= x0 && x <= x1 && y >= y0 && y <= y1;
  });
}

function marqueeStart(e)
{
  if (e.button !== 0 || !e.shiftKey || !pickMode() || placing || rulePathPick || objPick || gizmo.axis)
    return;

  marquee = { x: e.clientX, y: e.clientY, box: null };
  controls.enabled = false;
}

function marqueeMove(e)
{
  if (!marquee || (!marquee.box && Math.hypot(e.clientX - marquee.x, e.clientY - marquee.y) <= 4))
    return;

  marquee.box ??= document.body.appendChild(elem('div', { id: 'marquee' }));

  Object.assign(marquee.box.style, {
    left: `${Math.min(marquee.x, e.clientX)}px`,
    top: `${Math.min(marquee.y, e.clientY)}px`,
    width: `${Math.abs(e.clientX - marquee.x)}px`,
    height: `${Math.abs(e.clientY - marquee.y)}px`
  });
}

function marqueeEnd(e)
{
  if (!marquee)
    return;

  const { x, y, box } = marquee;

  marquee = null;
  controls.enabled = true;

  if (!box)
    return;

  box.remove();

  const now = group ? group.members.map((m) => m.o) : (sel ? [sel.o] : []);

  selectGroup([...now, ...marqueeHits(Math.min(x, e.clientX), Math.min(y, e.clientY), Math.max(x, e.clientX), Math.max(y, e.clientY))]);
}

// Shift+click: adds the item to the selection, or takes it out.
function toggleInGroup(hit)
{
  const o = musicOuter(hit);
  const now = group ? group.members.map((m) => m.o) : (sel ? [sel.o] : []);

  selectGroup(now.includes(o) ? now.filter((x) => x !== o) : [...now, o]);
}

// A unit on a path, or a path: it and every path of its route.
async function selectRoute(o)
{
  const it = editItemOf(o);
  const path = o.userData.path ?? it;
  const dv = await rom.read(selected + '/dat');
  const items = parseDAT(dv).items;
  const start = items.find((x) => x.type === 3 && x.index === path.index);

  if (!start)
    return;

  const pieces = new Set([...splineRoute(dv, items, start).pieces].map((p) => p.index));

  // Only the pieces the marker filter shows.
  selectGroup([o, ...visibleMarkers().filter((m) => m.userData.item?.type === 3 && pieces.has(m.userData.item.index) && !m.userData.item.pathEvent)]);
}

// The gizmo's change applied to every member from where it was: Global moves, turns and scales them about the group's centre, Local each
// about its own (a path about its mean point), turning in its own frame.
function groupChange()
{
  const p = editProxy;
  const local = editSpace === 'local';
  const mode = gizmo.mode;
  const dp = p.position.clone().sub(group.pivot);
  const k = p.scale.toArray();

  for (const m of group.members.filter((x) => !x.skip))
  {
    const { o, it, base } = m;
    const about = local ? base.c : group.pivot;
    const turns = mode === 'rotate' && editTools(m).includes('rotate');
    const scales = mode === 'scale' && editTools(m).includes('scale');

    const move = (v) => {
      const w = new THREE.Vector3(...v).sub(about);

      if (mode === 'rotate')
        w.applyQuaternion(local ? _eq.copy(base.q).multiply(p.quaternion).multiply(base.q.clone().invert()) : p.quaternion);

      if (mode === 'scale')
        w.multiply(p.scale);

      return w.add(about).add(dp).toArray();
    };

    const q = local ? base.q.clone().multiply(p.quaternion) : p.quaternion.clone().multiply(base.q);

    if (it.rot && turns)
    {
      const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');

      it.rot = [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r));
    }

    if (base.scale && scales && k.some((v) => v !== 1))
      it.scale = (base.scale[0] ? base.scale : [0.25, 0.25, 0.25]).map((v, a) => v * k[a]);

    if (base.size && scales)
      it.size = base.size.map((v, a) => v * k[a]);

    if (base.points)
      it.points = base.points.map(move);

    if (it.type === 6)
    {
      const c = new THREE.Vector3(...move(base.c.toArray())).sub(zoneHalf(it));

      it.pos = [c.x, base.pos[1], c.z];
    }
    else
      it.pos = move(base.pos);

    redrawRoam(o, it);

    if (o.userData.compose)
      o.userData.compose();
    else if (it.type === 6)
      drapeZone(o, it);
    else
    {
      o.position.set(...it.pos);

      // A path's drawn line turns and scales with it; a marker with a facing turns only when it may.
      if (base.points && mode === 'rotate')
        o.quaternion.copy(local ? _eq.copy(base.q).multiply(p.quaternion).multiply(base.q.clone().invert()) : p.quaternion).multiply(base.mq);
      else if (it.rot && turns)
        o.quaternion.copy(q).multiply(base.q.clone().invert()).multiply(base.mq);

      if (base.points && mode === 'scale')
        o.scale.copy(base.ms).multiply(p.scale);
    }

    if (it.type === 3)
      root.traverse((h) => h.userData.path === it && h.userData.compose());
  }

  for (const b of groupBoxes)
    b.update();

  hud();
}

// Writes every moved member to the DAT in one step (positions first: a path's points are stored relative to its position), then reselects the group.
async function commitGroup()
{
  const moved = group.members.filter((m) => !m.skip);
  const keys = group.members.map((m) => [m.it.type, m.it.index, !!m.o.userData.placedItem]);

  await editAsset(selected + '/dat', (bytes) => {
    const dv = dvOf(bytes);

    for (const { it } of moved)
    {
      const put = (off, v) => v.forEach((x, a) => dv.setFloat32(it.offset + off + a * 4, x));

      put(0x10, it.pos);

      if (it.rot)
        put(0x1C, it.rot);

      if (it.type === 0 && it.scale[0])
        put(0x28, it.scale);

      if (it.size)
        put(0x28, it.size);
    }

    return moved.filter((m) => m.it.points).reduce((b, { it }) => splineSetPoints(b, it, it.points), bytes);
  }, `Move ${moved.length} items`);

  select(null);
  await reloadLevel(selected);
  selectGroup(keys.map(([type, index, placed]) => editObjects().findLast(([o, x]) => x.type === type && x.index === index && !x.pathEvent && !!o.userData.placedItem === placed)?.[0]));
}

// A zone's gizmo sits at its footprint centre (pos + R * size / 2 over X/Z), so moving, rotating and scaling all pivot there.
const _xAxis = new THREE.Vector3(1, 0, 0);
const zoneHalf = (it) => new THREE.Vector3(it.size[0] / 2, 0, it.size[2] / 2).applyMatrix4(placementRotation(it.rot));

function itemToProxy()
{
  const { o, it, base } = sel;

  editProxy.position.set(...(o.userData.path ? pathStart(o.userData.path) : it.pos));

  if (it.type === 6)
  {
    editProxy.position.add(zoneHalf(it));
    editProxy.position.y = levelHeight(editProxy.position.x, editProxy.position.z);
  }

  editProxy.quaternion.setFromRotationMatrix(it.rot ? placementRotation(it.rot) : new THREE.Matrix4());

  if (sel.pathNode)
    editProxy.quaternion.setFromUnitVectors(_xAxis, sel.pathNode.curve.getTangentAt(sel.pathAt));

  const ratio = (now, was) => (now && was?.[0] ? now.map((v, a) => (was[a] ? v / was[a] : 1)) : [1, 1, 1]);

  editProxy.scale.set(...(it.size ? ratio(it.size, base.size) : ratio(it.scale, base.scale)));
}

// Path events fire at a fraction along their spline (arc length, as drawn): a drag slides the (first) node to the nearest point on it.
function slidePathEvent(at)
{
  const { o, pathNode: { curve } } = sel;
  const dragged = at == null;
  const before = sel.pathAt;

  if (dragged) {
    let bd = Infinity;

    for (let i = 0; i <= 500; i++)
    {
      const d = curve.getPointAt(i / 500).distanceToSquared(editProxy.position);

      if (d < bd)
        [bd, at] = [d, i / 500];
    }
  }

  sel.pathAt = at;

  const tangent = curve.getTangentAt(at);

  o.position.copy(curve.getPointAt(at));

  // Turned in place where the bead has its own copy (see drapeZone); the shared untilted bead is swapped instead.
  const turned = beadGeometry(tangent);

  if (o.geometry !== GEO.bead && turned !== GEO.bead)
  {
    for (const k of ['position', 'normal'])
    {
      o.geometry.attributes[k]?.array.set(turned.attributes[k].array);

      if (o.geometry.attributes[k])
        o.geometry.attributes[k].needsUpdate = true;
    }

    turned.dispose();
  }
  else
    o.geometry = turned;

  // The order's other beads stay put and its links keep their far ends.
  for (const c of o.children)
  {
    if (c.userData.to)
      aimLink(c, o.position);
    else if (c.userData.at)
      c.position.fromArray(c.userData.at).sub(o.position);
  }

  if (dragged && at !== before)
    moveHandlesTo(o.position, tangent);

  boxAround(selBox, o);
  syncSelPanel();
}

// Puts the move handles back on the bead mid-drag, facing along the path, and carries on the drag from there.
function moveHandlesTo(point, tangent)
{
  editProxy.position.copy(point);
  editProxy.quaternion.setFromUnitVectors(_xAxis, tangent);
  editProxy.updateWorldMatrix(true, false);

  const world = editProxy.getWorldPosition(new THREE.Vector3());

  gizmo.pointStart.copy(gizmo.pointEnd).add(gizmo.worldPositionStart).sub(world);
  gizmo.worldPositionStart.copy(world);
  editProxy.getWorldQuaternion(gizmo.worldQuaternionStart);
  gizmo._positionStart.copy(point);
  gizmo._quaternionStart.copy(editProxy.quaternion);
}

// A roam area's ball or ring depends on where it sits against the ground.
function redrawRoam(o, it)
{
  if (markerKind(it) !== 'troam')
    return;

  const isArea = (c) => c.userData.triggerArea;
  const old = o.children.find(isArea);
  const area = makeMarker(it).children.find(isArea);

  if (!old || !area)
    return;

  old.geometry.dispose();
  old.removeFromParent();
  o.add(area);
}

function proxyToItem()
{
  if (sel.pathNode)
    return slidePathEvent();

  const { it, base } = sel;
  const p = editProxy;
  const d = p.position.toArray().map((v, a) => v - it.pos[a]);

  it.pos = p.position.toArray();
  redrawRoam(sel.o, it);

  if (it.rot && gizmo.mode === 'rotate')
  {
    const e = new THREE.Euler().setFromQuaternion(p.quaternion, 'ZYX');

    it.rot = [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r));
  }

  const k = p.scale.toArray();

  // An unscaled object (scale 0 = the game default, drawn at 0.25) keeps its 0 until it is actually scaled.
  if (base.scale && k.some((v) => v !== 1))
    it.scale = (base.scale[0] ? base.scale : [0.25, 0.25, 0.25]).map((v, a) => v * k[a]);

  if (base.size)
    it.size = base.size.map((v, a) => v * k[a]);

  if (it.type === 6) {
    const c = p.position.clone().sub(zoneHalf(it));

    it.pos = [c.x, base.pos0[1], c.z];
  }

  if (it.points)
    for (const pt of it.points)
      for (let a = 0; a < 3; a++)
        pt[a] += d[a];

  showItemChange();
  syncSelPanel();
}

function showItemChange()
{
  const { o, it, base } = sel;

  if (o.userData.compose)
    o.userData.compose();
  else if (it.type === 6)
    drapeZone(o, it);
  else
  {
    o.position.set(...it.pos);
    o.quaternion.copy(editProxy.quaternion).multiply(_eq.copy(base.q).invert()).multiply(base.mq);
    o.scale.copy(base.ms).multiply(editProxy.scale);
  }

  if (it.type === 3)
    root.traverse((h) => h.userData.path === it && h.userData.compose());

  const partner = musicPartner(it);
  const other = partner && markerOf(o, partner);

  // A resized region leaves its inner box where it is.
  if (other && it.size.every((v, a) => v === base.size[a]))
    drapeZone(other, { ...partner, pos: [partner.pos[0] + it.pos[0] - base.pos0[0], partner.pos[1], partner.pos[2] + it.pos[2] - base.pos0[2]] });

  boxAround(selBox, o);
}

// Redraws a zone's marker over the ground as item says it is now (it may be a preview of an item not yet changed).
// The new shape is written into the marker's own buffers (same step count as it was built with): a WebGPU mesh or line given a new geometry while shown fails the whole frame.
function drapeZone(o, item)
{
  const fresh = makeMarker(item, (o.geometry.attributes.position.count - 1) / 4);

  for (const [mine, theirs] of [[o, fresh], [o.children[0], fresh.children[0]]])
  {
    const p = mine.geometry.attributes.position;

    p.array.set(theirs.geometry.attributes.position.array);
    p.needsUpdate = true;
    mine.geometry.computeBoundingSphere();
    theirs.geometry.dispose();
  }

  o.position.copy(fresh.position);
}

// A music region and its trigger area act as one item: the game reads only their position and size, so neither rotates.
const isMusicZone = (it) => it.type === 6 && (it.sub === 0x10 || it.sub === 0x39);
const musicPartner = (it) => (it.type === 6 ? it.musicRegion ?? it.musicTrigger ?? null : null);
const markerOf = (o, item) => o.parent.children.find((m) => m.userData.item === item);

// The two boxes select as one object, the outer box standing for both.
function musicOuter(o)
{
  const region = editItemOf(o)?.musicRegion;

  return (region && markerOf(o, region)) || o;
}

function mapSize()
{
  const h = root?.getObjectByName('terrain')?.userData.tiles?.hmp;

  return h ? [h.w * 2, h.h * 2] : [Infinity, Infinity];
}

function musicFollow(it, partner, base)
{
  if (it.musicRegion)
    return void Object.assign(partner, musicRegionBox(partner, it, base.gaps));

  // A moved region carries its trigger area; a resized one leaves it there and can't shrink past it, as the part outside would do nothing.
  if (it.size.every((v, a) => v === base.size[a]))
    partner.pos = [partner.pos[0] + it.pos[0] - base.pos0[0], partner.pos[1], partner.pos[2] + it.pos[2] - base.pos0[2]];
  else
    Object.assign(it, musicRegionBox(it, partner, musicGaps(it, partner).map((g) => Math.max(g, 0))));
}

// target is what was edited: the selection, or a music region's inner box dragged by its own corners.
async function commitSel(target = sel)
{
  const { o, it } = target;
  const partner = musicPartner(it);

  if (partner)
    musicFollow(it, partner, target.base);

  redrawRoam(o, it);

  if (sel.pathNode)
  {
    // The node is { f32 fraction, u16, u16 } at spline + [+0x2C] + k * 8; the trigger's own position is not used by the path code.
    const { s, k, curve } = sel.pathNode;
    const at = sel.pathAt;

    await editAsset(selected + '/dat', (bytes) => {
      const dv = dvOf(bytes);

      dv.setFloat32(s.offset + dv.getUint32(s.offset + 0x2C) + k * 8, at);
    });

    s.events[k].at = at;
    it.pos = it.nodePoints[0] = curve.getPointAt(at).toArray();

    return select(o);
  }

  await editAsset(selected + '/dat', (bytes) => {
    const dv = dvOf(bytes);
    const put = (off, v) => v.forEach((x, a) => dv.setFloat32(it.offset + off + a * 4, x));

    put(0x10, it.pos);

    if (it.rot)
      put(0x1C, it.rot);

    if (it.type === 0 && it.scale[0])
      put(0x28, it.scale);

    if (it.size)
      put(0x28, it.size);

    if (partner)
      [[0x10, partner.pos], [0x28, partner.size]].forEach(([off, v]) => v.forEach((x, a) => dv.setFloat32(partner.offset + off + a * 4, x)));
  });

  // Zones are draped on the terrain when built, so a changed zone is rebuilt rather than left transformed.
  if (it.type === 6) {
    const other = partner && markerOf(o, partner);

    if (other)
    {
      const rebuilt = makeMarker(partner);

      rebuilt.visible = other.visible;
      other.parent.add(rebuilt);
      other.removeFromParent();
    }

    const nm = makeMarker(it);

    nm.visible = o.visible;
    o.parent.add(nm);
    o.removeFromParent();
    select(nm);
  } else
    select(o);
}

// Mid-mission camera shot: the trigger's first firing in a mission plays one of the level's camera items (DAT 0/0x26) and its next
// cameras. The links live in the mod's camera_shots.txt (virtual asset mod/camera_shots.txt, exported raw at the mod root).
const SHOT_LINKS = 'mod/camera_shots.txt';

// The selected item again after its level reloads (an edit can move or grow its record).
async function reselect(type, index, keepCaches = false)
{
  await reloadLevel(selected, keepCaches);
  select(editObjects().findLast(([, x]) => x.type === type && x.index === index && !x.pathEvent)?.[0] ?? null);
}

// Edits the level's DAT, then reloads and reselects the item (its record may move or grow).
async function editItem(it, change, label, dir = selected) {
  await editAsset(dir + '/dat', change, label);
  await reselect(it.type, it.index);
}

// Every editable object in the scene with its level item, in scene order.
function editObjects() {
  const out = [];

  root.traverse((o) => {
    const x = editItemOf(o);

    if (x)
      out.push([o, x]);
  });

  return out;
}

// Selects the level object of that name (a unit in Objects mode) and moves the view onto it.
function selectNamed(name)
{
  lastPlaced = null;

  const find = () => editObjects().find(([, x]) => x.name === name)?.[0];
  let o = find();

  const mode = o && (isUnit(editItemOf(o)) ? 'objects' : (isPathItem(editItemOf(o)) ? 'paths' : null));

  if (mode && editMode !== mode) {
    setEditMode(mode);
    o = find();
  }

  if (!o)
    return;

  const d = o.getWorldPosition(new THREE.Vector3()).sub(controls.target);

  controls.target.add(d);
  camera.position.add(d);
  select(o);
}

// Dragging a number field up or down changes it by perPx a pixel (a tenth of that with Shift), calling set as it goes and done on release.
// A click that does not move focuses the field for typing.
function dragNumber(inp, perPx, set, done)
{
  inp.classList.add('dragNumber');

  inp.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || document.activeElement === inp)
      return;

    e.preventDefault();
    inp.setPointerCapture(e.pointerId);

    const y0 = e.clientY;
    const v0 = parseFloat(inp.value) || 0;
    let moved = false;

    const move = (m) => {
      const dy = y0 - m.clientY;

      moved ||= Math.abs(dy) > 2;

      if (!moved)
        return;

      const v = +(v0 + dy * perPx * (m.shiftKey ? 0.1 : 1)).toFixed(3);

      inp.value = v;
      set(v);
    };

    const up = () => {
      inp.removeEventListener('pointermove', move);
      inp.removeEventListener('pointerup', up);

      if (moved)
        done();
      else
        inp.focus();
    };

    inp.addEventListener('pointermove', move);
    inp.addEventListener('pointerup', up);
  });
}

// The Markers panel's find field lists every shown level object whose name holds the text (kinds toggled off there are left out);
// picking one selects it in its edit mode and frames it.
function findByName()
{

  const q = $('legendFind').value.trim().toLowerCase();
  const seen = new Set();

  const shown = (o) => {
    for (; o; o = o.parent)
      if (!o.visible)
        return false;

    return true;
  };

  const found = q ? editObjects().filter(([o]) => shown(o)).filter(([, x]) => {
    const key = `${x.type}:${x.index}:${!!x.pathEvent}`;
    const hit = !seen.has(key) && (x.name || x.label || '').toLowerCase().includes(q);

    seen.add(key);

    return hit;
  }) : [];

  $('legendFound').replaceChildren(...found.slice(0, 30).map(([o, x]) => {
    const info = o.userData.placedItem ? null : TYPES[legendKindOf(markerKind(x))];
    const b = elem('button', { title: info?.tip ?? '' });

    b.innerHTML = `${info ? icon(info) : '<span></span>'}<span></span><em></em>`;
    b.children[1].textContent = x.name || x.label;
    b.children[2].textContent = info?.label ?? x.model ?? 'Object';

    b.onclick = () => {
      const mode = o.userData.placedItem ? 'objects' : (isPathItem(x) ? 'paths' : 'events');

      if (editMode !== mode)
        setEditMode(mode);

      lastPlaced = null;
      select(o);
      frameObject(o);
    };

    return b;
  }));

  $('legendFound').hidden = !found.length;
}

$('legendFind').oninput = findByName;

function syncSelPanel()
{
  syncHelp();

  if (group)
  {
    const still = group.members.filter((m) => m.skip).length;

    $('selInfo').textContent = `${group.members.length} selected`;

    $('selFields').replaceChildren(...(still ? [elem('small', {
      className: 'dim',
      textContent: `${still} of them move with their path or partner, not on their own.`
    })] : []));

    $('linksPanel').hidden = true;
    $('btnDup').disabled = !group.members.some(canDuplicate);
    $('btnDel').disabled = !group.members.some(canDeleteMember);
    hud();

    return;
  }

  const it = sel?.it;

  $('selInfo').textContent = !sel
    ? `Click ${{ objects: 'an object', paths: 'a path' }[editMode] ?? 'an event marker'} to select it`
    : `${it.name || '(unnamed)'}: ${sel.fixed ? SUBTYPES[it.sub] : (it.type === 0 && it.model ? it.model : TYPES[markerKind(it)]?.label ?? 'item')}`;

  const f = $('selFields');

  f.textContent = '';

  if (sel?.fixed)
    f.append(elem('small', { className: 'dim', textContent: sel.fixed }));

  if (sel && !sel.fixed && !sel.pathNode)
    f.append(nameRow(it));

  if (sel?.pathNode)
  {
    const row = elem('label');

    row.textContent = `Along ${sel.pathNode.s.name || 'spline'} %`;

    const loops = !!sel.pathNode.s.loops;
    const inp = elem('input', { type: 'number', step: 'any', value: +(sel.pathAt * 100).toFixed(2), ...(loops ? {} : { min: 0, max: 100 }) });

    inp.onchange = () => {
      const n = parseFloat(inp.value);

      if (!Number.isFinite(n))
        return;

      slidePathEvent(loops ? (((n / 100) % 1) + 1) % 1 : THREE.MathUtils.clamp(n / 100, 0, 1));
      inp.value = +(sel.pathAt * 100).toFixed(2);
      commitSel();
    };

    row.append(inp);
    f.append(row);

    if (it.sub === 0x20)
      f.append(orderCategoryRow(it));

    if (ORDER_TARGETS[it.sub])
      f.append(orderTargetRow(it));

    if (PATH_EVENT_FIELDS[it.sub])
      f.append(...pathEventValueRows(it));
  }
  else if (sel && !sel.fixed)
    for (const [label, , key] of PLACE_FIELDS)
    {
      // Only placed models use their scale; the other type-0 markers ignore it.
      if (!Array.isArray(it[key]) || (key === 'scale' && !sel.o.userData.placedItem) || (key === 'rot' && isMusicZone(it)))
        continue;

      // A fixed label width, so the X, Y and Z fields of every row line up.
      const row = elem('label', { className: 'field' }, elem('span', { textContent: label }));

      it[key].forEach((v, a) => {
        const inp = elem('input', {
          type: 'number',
          step: 'any',
          value: +v.toFixed(3),
          title: `${'XYZ'[a]}: type a value, or drag up and down (Shift for fine steps)`
        });

        const set = (n) => {

          const d = key === 'pos' ? n - it.pos[a] : 0;

          it[key] = it[key].slice();
          it[key][a] = n;

          if (it.points && d)
            for (const pt of it.points)
              pt[a] += d;

          itemToProxy();
          showItemChange();
        };

        inp.onchange = () => {
          const n = parseFloat(inp.value);

          if (!Number.isFinite(n))
            return;

          set(n);
          commitSel();
        };

        dragNumber(inp, { pos: 0.1, rot: 1, scale: 0.01, size: 0.1 }[key], set, () => commitSel());
        row.append(inp);
      });

      f.append(row);
    }

  if (sel && editMode === 'events' && isTriggerArea(it))
    f.append(triggerRadiusRow(it));

  if (sel && editMode === 'events' && markerKind(it) === 'troam')
    f.append(roamGroundNote(it));

  const ruleKind = !sel ? null : (editMode === 'paths' && it.type === 7 && it.pathEvent ? 'path' : (editMode === 'events' && it.type === 7 && it.onEnter ? 'area' : (editMode === 'objects' && isUnit(it) ? 'unit' : null)));

  // The object's level events, when it appears and what destroying it brings in sit in their own window beside this panel, while its
  // button is on; not while placing or for what was just placed (placing selects it), only for an object picked by hand.
  const links = $('linksPanel');
  const eventsMode = pickMode();
  const linked = linksOn && !levelEventsOn && sel && !sel.pathNode && eventsMode && !placing && !isLastPlaced(it);

  links.replaceChildren();
  links.hidden = levelEventsOn ? !eventsMode : !linked || !ruleKind;
  $('btnRules').classList.toggle('on', levelEventsOn);

  if (levelEventsOn && eventsMode)
    links.append(levelEventsList());
  else if (linked)
  {
    if (editMode === 'events' && isTriggerArea(it))
      links.append(triggerSection(it));

    links.append(usedByRow(it, ruleKind));
  }

  // One object's event window follows the selection: a spawn edit reselects the unit and shows the new state, another object closes it.
  const same = it && rulesPanelFocus?.it?.type === it.type && rulesPanelFocus.it.index === it.index;

  if (it && !$('rulesPanel').hidden && rulesPanelFocus && !same)
    $('rulesPanel').hidden = true;
  else if (same && !$('rulesPanel').hidden && ['destroyed', 'appears', 'entered', 'pickup'].includes(rulesPanelFocus.focus))
    openRulesPanel({ ...rulesPanelFocus, it });

  if (sel && editMode === 'objects' && it.type === 0 && WAVE_FIELDS[it.sub])
    f.append(waveEnemyRow(it));

  if (sel && editMode === 'objects' && it.type === 0)
    f.append(sideRow(it));

  if (sel && editMode === 'events' && it.type === 0 && it.sub === 0x27)
    f.append(wingmanCraftRow(it), npcPathRow(it, 'None (stays put)'));

  if (sel && editMode === 'objects' && it.type === 0 && UNITS_NEED_PATH.has(it.sub) && !UNITS_OWN_PATH.has(it.sub))
    f.append(npcPathRow(it));

  if (sel && editMode === 'events' && it.waypoint)
    f.append(arrowPanel(it));

  const musicRegion = it?.type === 6 ? it.musicRegion ?? (it.sub === 0x10 ? it : null) : null;

  if (sel && editMode === 'events' && musicRegion)
    f.append(musicPanel(musicRegion));

  if (sel && markerMode() && eventHelpUrl(it))
    $('selInfo').append(' ', eventHelpLink(it));

  if (sel && editMode === 'paths' && isFlightPath(it) && !sel.pathNode)
    f.append(pathAttackRow(it), pathAddEventRow(it), pathThenBox(it));

  $('btnDup').disabled = !sel || !!sel.fixed;
  $('btnDel').disabled = !sel || !canDelete(it);

  $('btnObjectives').hidden = !modLevelOf(selected);

  if (objDir && objDir !== selected)
    closeObjectives();

  if (levelPanelDir !== selected)
    $('levelPanel').hidden = true;

  if (rulesPanelDir !== selected)
    $('rulesPanel').hidden = true;

  if (lookPanelDir !== selected)
    closeLookPanel();

  hud();
}

const MUSIC_NEW_MARGIN = 5;

// A music trigger area is duplicated through its region, which makes the copy's own trigger.
function duplicateSel()
{
  const it = sel.it.musicRegion ?? sel.it;

  if (it.pathEvent)
    return placePathEvent(it, null, 'Duplicate path event');

  addItem(it, [it.pos[0] + 4, it.pos[1], it.pos[2]]);
}

// The path event Ctrl+C copied, as its record, to paste onto any path (in any level).
let pathEventClip = null;

const pathEventRecord = (bytes, index) => {

  const dv = dvOf(bytes);
  const t = parseDAT(dv).items.find((x) => x.type === 7 && x.index === index);

  return u8(bytes).slice(t.offset, t.offset + dv.getUint32(t.offset + 8));
};

async function copyPathEvent(it)
{
  pathEventClip = pathEventRecord(u8(await rom.read(selected + '/dat')), it.index);
}

const canPasteEvent = () => !!pathEventClip && !!sel && !sel.fixed && (isFlightPath(sel.it) || !!sel.it.pathEvent);

// Where a new event goes on it: half way along a path, or a little past an event on its path (before it, at the path's end).
function pathEventSpot(items, it)
{
  if (!it.pathEvent)
    return [items.find((x) => x.type === 3 && x.index === it.index), 0.5];

  const path = items.find((x) => x.type === 3 && x.events?.some((e) => e.trigger === it.index));
  const at = path.events.find((e) => e.trigger === it.index).at;

  return [path, at > 0.95 ? at - 0.05 : at + 0.05];
}

// Adds record (or a copy of the event it, with every value and condition kept) at it's spot and selects the new event.
async function placePathEvent(it, record, label)
{
  const dir = selected;
  let index = -1;

  await editAsset(dir + '/dat', (bytes) => {
    const [path, at] = pathEventSpot(parseDAT(dvOf(bytes)).items, it);
    const out = splineAddEvent(bytes, path, at, record ?? pathEventRecord(bytes, it.index));

    index = parseDAT(dvOf(out)).items.filter((x) => x.type === 7).at(-1).index;

    return out;
  }, `${label}: ${it.name || 'event'}`);

  await reloadLevel(dir);
  select(editObjects().find(([, x]) => x.type === 7 && x.index === index)?.[0] ?? null);
}

const canDuplicate = (m) => !m.it.pathEvent;
const canDeleteMember = (m) => canDelete(m.it) && !m.it.pathEvent;

// A record's body (past its header, which a rebuild rewrites) finds its item again after an edit renumbers or moves the rest.
const recordKey = (dv, it) => it.type + ':' + u8(dv).subarray(it.offset + 0x10, it.offset + dv.getUint32(it.offset + 8)).join();

// Runs fn on each kept member in turn, then done, as one undo step, finding each again since every edit reloads the level.
async function eachGroupItem(members, keep, label, fn, done = async () => {})
{
  const dir = selected;
  const kept = members.filter(keep).map((m) => [m.it.type, m.it.index]);

  // A field edit can resize a record without reloading the level, so the scene's offsets are made current first.
  select(null);
  await reloadLevel(dir);

  const dv = await rom.read(dir + '/dat');
  const scene = editObjects().map(([, x]) => x).filter((x) => !x.pathEvent && x.offset != null);
  const keys = kept.map(([t, i]) => scene.find((x) => x.type === t && x.index === i)).filter(Boolean).map((it) => recordKey(dv, it));

  await historyGroup(`${label} ${keys.length} items`, async () => {
    for (const key of keys)
    {
      const now = await rom.read(dir + '/dat');
      const it = editObjects().map(([, x]) => x).find((x) => !x.pathEvent && x.offset != null && recordKey(now, x) === key);

      if (it)
        await fn(it);
    }

    await done();
  });
}

// Units go before paths, so a path the group's own units fly is free to go.
function deleteGroup()
{
  group.members.sort((a, b) => (a.it.type === 3) - (b.it.type === 3));

  return eachGroupItem(group.members, canDeleteMember, 'Delete', deleteItem);
}

// Points a copy's path, and a copied path's continuations, at the copies of the group's paths.
function relinkCopy(bytes, type, index, renamed)
{
  const find = () => parseDAT(dvOf(bytes)).items.find((x) => x.type === type && x.index === index);
  const path = npcPathField(find()) ? npcPathGet(dvOf(bytes), find()) : '';

  if (renamed.has(path))
    bytes = npcSetPath(bytes, find(), renamed.get(path));

  if (type !== 3)
    return bytes;

  for (const f of PATH_LINK_FIELDS)
  {
    const names = nameListGet(dvOf(bytes), find(), f);

    if (names.some((n) => renamed.has(n)))
      bytes = nameListSet(bytes, find(), f, names.map((n) => renamed.get(n) ?? n));
  }

  return bytes;
}

// Copies each member offset away (4 units along X by default) and selects the copies. Copied paths get names of their own, and a copied
// unit flies, and a copied path continues into, the copies of the group's paths, so fighters and their routes copy as a set.
async function duplicateGroup(offset = [4, 0, 0], members = group.members)
{
  const dir = selected;
  const copies = [];
  const renamed = new Map();

  await eachGroupItem(members, canDuplicate, 'Duplicate', async (it) => {
    await addItem(it.musicRegion ?? it, it.pos.map((v, a) => v + offset[a]));

    const newest = (b) => parseDAT(dvOf(b)).items.filter((x) => x.type === it.type).reduce((a, x) => (a && a.index >= x.index ? a : x), null);
    const bytes = u8(await rom.read(dir + '/dat'));
    const copy = newest(bytes);

    copies.push([copy.type, copy.index]);

    if (it.type !== 3 || !it.name)
      return;

    const name = copy.name === it.name ? uniqueName(bytes, it.name) : copy.name;

    renamed.set(it.name, name);

    if (name !== copy.name)
      await editAsset(dir + '/dat', (b) => datNameItem(b, newest(b), name));
  }, async () => {
    if (renamed.size)
      await editAsset(dir + '/dat', (b) => copies.reduce((out, [type, index]) => relinkCopy(out, type, index, renamed), b));
  });

  await reloadLevel(dir);
  selectGroup(editObjects().filter(([, x]) => !x.pathEvent && copies.some(([t, i]) => t === x.type && i === x.index)).map(([o]) => o));

  return copies;
}

$('btnDup').onclick = () => (group ? duplicateGroup() : sel && !sel.fixed && duplicateSel());
$('btnDel').onclick = () => (group ? deleteGroup() : sel && canDelete(sel.it) && deleteItem(sel.it));

// Left clicks in Objects / Events mode select (or place) instead of opening the info card.
function editClick(e)
{
  if (!pickMode())
    return false;

  // A click on the same spot again steps through what is under it, even where the selection's move handle sits (a click is no drag).
  const again = !!sel && !!lastEditClick && Math.hypot(e.clientX - lastEditClick[0], e.clientY - lastEditClick[1]) <= 4;

  if ((gizmo.axis && !again) || placeBusy)
    return true;

  if (rulePathPick)
  {
    rulePathClick(e);

    return true;
  }

  if (objPick)
  {
    if (objPick.row.goal === 'reach')
      objPickArea(e);
    else
      objToggleUnit(editHit(e));

    return true;
  }

  if (placing)
  {
    const path = placingPath(e);

    if (path)
      return placeEnemy(placing, null, path), true;

    if (placingInAir())
    {
      const p = placePoint(e);

      if (p)
        placeKind(placing, p.toArray());

      return true;
    }

    const terrain = root.getObjectByName('terrain');
    const hit = pick(e, terrain ? [terrain] : [root]);

    if (!hit)
      return true;

    placeKind(placing, root.worldToLocal(hit.point.clone()).toArray());

    return true;
  }

  if (e.shiftKey)
  {
    const o = editHit(e);

    if (o)
      toggleInGroup(o);

    return true;
  }

  // A second click on a unit on a path, or on a path, soon after the first selects its whole route.
  const quick = again && performance.now() - lastEditClick[2] < DOUBLE_CLICK_MS;

  if (quick && (sel.o.userData.path || (sel.it.type === 3 && sel.it.points)))
  {
    lastEditClick = null;
    selectRoute(sel.o);

    return true;
  }

  // Clicking the same spot again steps to the next thing under it (only paths in Paths mode), switching to its mode.
  const own = editMode === 'paths';
  const all = again ? editHitsAll(e).filter((h) => !own || h.mode === 'paths') : [];
  const at = all.findIndex((h) => h.o === sel?.o);

  // Nothing of this mode under the cursor: the nearest thing of another one, in its mode.
  const next = (at >= 0 && all.length > 1 ? all[(at + 1) % all.length] : null) ?? (editHit(e) || own ? null : editHitsAll(e)[0]);
  const hit = next?.o ?? editHit(e);

  lastEditClick = [e.clientX, e.clientY, performance.now()];

  // Clicking off an object also closes its event window (another object's click closes it in syncSelPanel).
  if (!hit && rulesPanelFocus?.it)
    $('rulesPanel').hidden = true;

  if (next && next.mode !== editMode)
    setEditMode(next.mode);

  lastPlaced = null;
  select(hit);

  return true;
}

let lastEditClick = null;
const DOUBLE_CLICK_MS = 400;

const EDIT_MODES = ['objects', 'events', 'paths', 'terrain'];

// F: frames what is selected in the level or cutscene editor from the current viewing angle. Returns whether there was something to frame.
function focusSelected()
{
  const tr = cutEditing && cut?.file ? cutTrack : null;
  const o = tr ? (tr.actor != null ? cut.nodes[tr.actor] : tr.holder ?? editProxy) : pickMode() && (group?.members.map((m) => m.o) ?? sel?.o);

  if (!o)
    return false;

  if (tr && $('cutCam').checked)
    cutFreeView();

  frameObject(...[o].flat());

  return true;
}

// Moves the camera to fit objs from the current viewing angle.
function frameObject(...objs)
{
  const box = new THREE.Box3();

  for (const o of objs)
  {
    o.updateWorldMatrix(true, true);
    box.expandByObject(o);
  }

  const sphere = box.isEmpty() ? new THREE.Sphere(objs[0].getWorldPosition(new THREE.Vector3()), 0.5) : box.getBoundingSphere(new THREE.Sphere());
  const away = camera.position.clone().sub(controls.target).normalize();
  const reach = Math.max(sphere.radius, 0.3) / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2);

  controls.target.copy(sphere.center);
  camera.position.copy(sphere.center).addScaledVector(away, reach * 1.3);
  controls.update();
}

// Shows the object named name (framed and outlined) without selecting it, so what is selected and its windows stay as they are.
function viewNamed(name)
{
  const o = editObjects().find(([, x]) => x.name === name)?.[0];

  if (!o)
    return;

  frameObject(o);
  boxAround(hoverBox, o !== sel?.o && o);
}

function editKey(e)
{
  // Tab / Shift+Tab cycle the edit modes while editing.
  if (editMode && e.code === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey)
  {
    e.preventDefault();
    setEditMode(EDIT_MODES[(EDIT_MODES.indexOf(editMode) + (e.shiftKey ? EDIT_MODES.length - 1 : 1)) % EDIT_MODES.length]);

    return true;
  }

  if (editMode === 'terrain')
    return sculptActive() && sculptKey(e);

  if (!pickMode())
    return false;

  if (TOOL_KEYS[e.code] && !rmbHeld && !e.ctrlKey && !e.metaKey && !e.altKey)
    setTool(TOOL_KEYS[e.code]);
  else if (e.code === 'KeyX' && !e.ctrlKey && !e.metaKey)
    setEditSpace(editSpace === 'world' ? 'local' : 'world');
  else if (DELETE_KEYS.has(e.key) && group)
    deleteGroup();
  else if (DELETE_KEYS.has(e.key) && sel && canDelete(sel.it))
    deleteItem(sel.it);
  else if (e.code === 'KeyD' && (e.ctrlKey || e.metaKey) && (group || (sel && !sel.fixed)))
  {
    e.preventDefault();

    if (group)
      duplicateGroup();
    else
      duplicateSel();
  }
  else if (e.code === 'KeyC' && (e.ctrlKey || e.metaKey) && sel?.it.pathEvent)
    copyPathEvent(sel.it);
  else if (e.code === 'KeyV' && (e.ctrlKey || e.metaKey) && canPasteEvent())
    placePathEvent(sel.it, pathEventClip, 'Paste path event');
  else if (e.code === 'Escape') {
    if (rulePathPick)
      return stopRulePathPick(), true;

    if (objPick)
      return objSetPick(null), true;

    if (!placing)
      select(null);

    stopPlacing();
  } else
    return false;

  return true;
}

// Zones in Scale mode also get corner handles: dragging one moves that corner over the ground while the opposite corner stays put. A zone
// spans pos .. pos + R * size (X/Z), as makeMarker draws it.
const cornerMat = new THREE.MeshBasicMaterial({ color: 0xe8b84a, depthTest: false, transparent: true });
const innerCornerMat = new THREE.MeshBasicMaterial({ color: TYPES.zmtrig.color, depthTest: false, transparent: true });
const cornerGeo = new THREE.SphereGeometry(1, 12, 8);
const _cw = new THREE.Vector3();

// Constant on-screen size: about 1.2% of the distance to the camera.
const sizeCorners = () => [
  ...corners,
  ...(flightArea?.handles ?? []),
  ...routeArrows
].forEach((h) => h.scale.setScalar(camera.position.distanceTo(h.getWorldPosition(_cw)) * 0.012));
let corners = [];
let cornerDrag = null;

function cornerPoint(it, cu, cv)
{
  const p = new THREE.Vector3(cu * it.size[0], 0, cv * it.size[2]).applyMatrix4(placementRotation(it.rot)).add(new THREE.Vector3(...it.pos));

  p.y = levelHeight(p.x, p.z) - 0.2;

  return p;
}

// A selected path gets a handle per control point: drag moves it over the ground, Shift+drag changes its height, Ctrl+click adds a
// point after it, Alt+click deletes it.
const pathPointMat = new THREE.MeshBasicMaterial({ color: 0x4ac0e8, depthTest: false, transparent: true });
const handleHoverMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
let hoverHandle = null;

// Lights the path point or zone corner handle under the cursor; true when there is one.
function hoverCorner(e)
{

  const h = (corners.length && !e.buttons && pick(e, corners)?.object) || null;

  if (h !== hoverHandle) {
    if (hoverHandle)
      hoverHandle.material = hoverHandle.userData.mat;

    hoverHandle = h;

    if (h) {
      h.userData.mat = h.material;
      h.material = handleHoverMat;
    }
  }

  return !!h;
}

function showCorners()
{
  for (const c of corners)
    c.removeFromParent();

  corners = [];
  hoverHandle = null;
  showRoute();

  if (sel && editMode === 'paths' && sel.it.type === 3 && sel.it.sub === 3 && sel.it.points?.length >= 4 && !sel.pathNode)
  {
    sel.it.points.forEach((p, k) => {
      const h = new THREE.Mesh(cornerGeo, pathPointMat);

      h.position.set(...p);
      h.renderOrder = 10;
      h.userData.pathPoint = k;
      sel.o.parent.add(h);
      corners.push(h);
    });

    return;
  }

  if (!sel || sel.it.type !== 6 || editTool !== 'scale')
    return;

  for (const [target, mat] of [[sel.it, cornerMat], ...(sel.it.musicTrigger ? [[sel.it.musicTrigger, innerCornerMat]] : [])])
  {
    for (const [cu, cv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const h = new THREE.Mesh(cornerGeo, mat);

      h.position.copy(cornerPoint(target, cu, cv));
      h.renderOrder = 10;
      h.userData.corner = [cu, cv];
      h.userData.cornerItem = target;
      sel.o.parent.add(h);
      corners.push(h);
    }
  }
}

// Capture-phase listeners run before the orbit controls and the gizmo, so a corner drag neither orbits nor reselects.
canvas.addEventListener('pointerdown', (e) => {
  // While a path or object is being picked for a field, the click belongs to that pick (rulePathClick).
  if (e.button !== 0 || !corners.length || rulePathPick)
    return;

  const h = pick(e, corners);

  // A click on another piece of the selected route selects that piece, as the route draws over everything stacked with it.
  if (!h)
  {
    const piece = routeViz && pick(e, routeViz.children.filter((c) => c.userData.piece !== undefined && c.userData.piece !== sel.it.index));

    if (!piece)
      return;

    e.stopImmediatePropagation();
    e.preventDefault();

    return select(editObjects().findLast(([, x]) => x.type === 3 && x.index === piece.object.userData.piece && !x.pathEvent)?.[0] ?? null);
  }

  if (h.object.userData.extend !== undefined)
  {
    e.stopImmediatePropagation();
    e.preventDefault();

    return extendPath(h.object.userData.extend);
  }

  if (h.object.userData.pathPoint !== undefined && (e.ctrlKey || e.altKey))
  {
    e.stopImmediatePropagation();
    e.preventDefault();

    const it = sel.it;
    const k = h.object.userData.pathPoint;
    const pts = it.points.map((p) => p.slice());

    if (e.altKey) {
      if (pts.length <= 4)
        return alert('A path needs at least 4 points.');

      pts.splice(k, 1);
    } else
    {
      const a = pts[k];
      const b = pts[k + 1] ?? a.map((v, ax) => 2 * v - pts[k - 1][ax]);

      pts.splice(k + 1, 0, a.map((v, ax) => (v + b[ax]) / 2));
    }

    return setPathPoints(it, pts, `${e.altKey ? 'Delete' : 'Add'} point ${k + (e.altKey ? 1 : 2)}`);
  }

  if (h.object.userData.pathPoint !== undefined)
  {
    cornerDrag ={ point: h.object.userData.pathPoint, handle: h.object, vertical: e.shiftKey, from: sel.it.points[h.object.userData.pathPoint].slice() };
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    e.stopImmediatePropagation();

    return;
  }

  const it = h.object.userData.cornerItem;
  const rot = placementRotation(it.rot);
  const [cu, cv] = h.object.userData.corner;
  const A = new THREE.Vector3((1 - cu) * it.size[0], 0, (1 - cv) * it.size[2]).applyMatrix4(rot).add(new THREE.Vector3(...it.pos));

  cornerDrag = {
    it,
    o: it === sel.it ? sel.o : markerOf(sel.o, it),
    cu,
    cv,
    A,
    rot,
    inv: rot.clone().invert(),
    y: h.object.position.y,
    pos0: new THREE.Vector3(...it.pos)
  };

  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}, true);
canvas.addEventListener('pointermove', (e) => {
  if (!cornerDrag)
    return;

  e.stopImmediatePropagation();

  const r = canvas.getBoundingClientRect();
  const c = cornerDrag;
  const it = c.it ?? sel.it;
  const o = c.o ?? sel.o;

  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);

  if (c.point !== undefined)
  {
    // Over the ground: a level plane through the point; height: an upright plane through it facing the camera.
    const at = root.localToWorld(c.handle.position.clone());
    const up = root.localToWorld(new THREE.Vector3(0, 1, 0)).sub(root.localToWorld(new THREE.Vector3()));
    const normal = c.vertical ? camera.getWorldDirection(new THREE.Vector3()).projectOnPlane(up).normalize() : up.normalize();
    const w = raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, at), new THREE.Vector3());

    if (!w)
      return;

    const l = root.worldToLocal(w);
    const p = c.handle.position;

    if (c.vertical)
      p.y = l.y;
    else
      p.set(l.x, p.y, l.z);

    it.points[c.point] = p.toArray();
    redrawPathLine(o, it);

    return;
  }

  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), root.localToWorld(new THREE.Vector3(0, c.y, 0)));
  const w = raycaster.ray.intersectPlane(plane, new THREE.Vector3());

  if (!w)
    return;

  const d = root.worldToLocal(w).sub(c.A).applyMatrix4(c.inv);

  it.size = [c.cu ? d.x : -d.x, it.size[1], c.cv ? d.z : -d.z];

  const p = new THREE.Vector3(c.cu ? 0 : d.x, 0, c.cv ? 0 : d.z).applyMatrix4(c.rot).add(c.A);

  it.pos = [p.x, c.pos0.y, p.z];

  drapeZone(o, it);

  if (it.musicRegion)
    drapeZone(sel.o, { ...it.musicRegion, ...musicRegionBox(it.musicRegion, it, sel.base.gaps) });

  corners.forEach((h) => h.position.copy(cornerPoint(h.userData.cornerItem, ...h.userData.corner)));
  boxAround(selBox, sel.o);
  syncSelPanel();
}, true);
canvas.addEventListener('pointerup', (e) => {
  if (!cornerDrag)
    return;

  e.stopImmediatePropagation();

  const c = cornerDrag;

  cornerDrag = null;
  controls.enabled = true;

  if (c.point === undefined)
    return commitSel(c.it === sel.it ? sel : { o: c.o, it: c.it, base: sel.base });

  movePathPoint(sel.it, c.point, c.from, `Move point ${c.point + 1}`);
}, true);

canvas.addEventListener('pointerdown', marqueeStart, true);
addEventListener('pointermove', marqueeMove);
addEventListener('pointerup', marqueeEnd, true);
