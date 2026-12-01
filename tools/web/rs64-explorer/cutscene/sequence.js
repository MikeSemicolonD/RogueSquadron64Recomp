'use strict';

// In-mission sequences and the cutscene editor's panels: camera records, the authoring sidecar, and the inspector.
// Every cutscene edit: change a fresh parse of the stored file, write it as one history step, rebuild. A limit error shows in the bar.
// ---- In-mission sequences: edits go to the level's camera records (DAT 0/0x26): hold +0x60, target name +0x64 (item-relative, 32-bit),
// position +0x10, rotation +0x1C (deg, as the level editor writes it). Voice, music and the targets' motion come from scripts and paths.
async function editSeqDat(label, change)
{
  const dir = cut.data.seq.dir;

  await editAsset(dir + '/dat', (bytes) => change(dvOf(bytes)), label);
  await reopenCutscene();
}

const seqShot = (k) => cut.data.seq.shots[k];

async function setSeqHold(k, seconds)
{
  await editSeqDat(`Shot ${k + 1} hold`, (dv) => dv.setFloat32(seqShot(k).off + 0x60, Math.max(0.1, seconds)));
}

// Target: written over the old name when it fits, else pointed at the target item's own name string.
async function setSeqTarget(k, name)
{
  const dv0 = await rom.read(cut.data.seq.dir + '/dat');
  const items = parseDAT(dv0).items;
  const off = seqShot(k).off;
  const target = name !== '-' && items.find((i) => i.type === 0 && i.name === name);

  if (name !== '-' && !target)
    return;

  await editSeqDat(`Shot ${k + 1} target`, (dv) => {
    if (!target)
      return dv.setUint32(off + 0x64, 0);

    const rel = dv.getUint32(off + 0x64);
    const at = rel && (off + rel) % 0x100000000;
    const old = at ? datStr(dv, at) : null;

    if (old != null && name.length <= old.length && at >= off && at < off + dv.getUint32(off + 8))
    {
      for (let c = 0; c <= old.length; c++)
        dv.setUint8(at + c, c < name.length ? name.charCodeAt(c) : 0);
    }
    else
      dv.setUint32(off + 0x64, (target.offset + dv.getUint32(target.offset + 0x0C) - off) >>> 0);
  });
}

async function setSeqCameraPose(k, pos, q, mode)
{
  const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');
  const rot = [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r));
  const off = seqShot(k).off;

  await editSeqDat(`Shot ${k + 1} camera`, (dv) => {
    if (mode !== 'rotate')
      pos.toArray().forEach((v, a) => dv.setFloat32(off + 0x10 + a * 4, v));

    if (mode !== 'translate')
      rot.forEach((v, a) => dv.setFloat32(off + 0x1C + a * 4, v));
  });
}

function fillSeqShotPanel(p, k)
{
  const s = seqShot(k);
  const names = [...new Set(cutLevelHolders().map((h) => h.userData.placedItem.name).filter(Boolean))].sort();

  p.innerHTML = `<b>Shot ${k + 1}: ${esc(s.name)}</b><label>Hold (s) <input type="number" step="0.1" min="0.1" id="seqHold" value="${+s.hold.toFixed(2)}"></label>`
    + `<label>Target <select id="seqTarget">${['-', ...new Set([s.target, ...names])].filter(Boolean).map((n) => `<option${n === s.target ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`
    + `<label>Next <input disabled value="${esc(s.next)}"></label>`;
  $('seqHold').onchange = () => +$('seqHold').value > 0 && setSeqHold(k, +$('seqHold').value);
  $('seqTarget').onchange = () => setSeqTarget(k, $('seqTarget').value);
}

// A sequence has no file-level length or actor list to edit: its timing is the shots' holds.
function syncSeqUi() {
  const s = !!cut?.seq;

  for (const c of $('insCut').querySelector('.insRow').children)
    c.hidden = s && c.id !== 'cutAddCam';

  if (s)
    $('cutLengthRow').style.visibility = 'hidden';
}

// Authoring metadata (snapshots and camera modes per track, which the dense keys are baked from) lives in a JSON sidecar stored as the
// virtual asset explorer/<cutscene path>.json, so the edit history, undo and project files carry it; mod exports skip explorer/ paths.
const authoringPath = (cutPath) => 'explorer/' + cutPath + '.json';
const AUTHORING_EMPTY = () => ({ version: 1, tracks: {} });
const readAuthoring = (cutPath) => readJson(authoringPath(cutPath), AUTHORING_EMPTY);

// Removed actors (a Set of indices) lose their tracks and the camera modes aimed at them; later indices shift down as the file's do.
function authoringDropActors(doc, gone) {
  const to = (k) => k - [...gone].filter((g) => g < k).length;
  const tracks = {};

  for (const [key, tr] of Object.entries(doc.tracks))
  {
    const [kind, n] = key.split(':');

    if (kind === 'act' && gone.has(+n))
      continue;

    tr.modes = (tr.modes ?? []).filter((m) => !gone.has(m.actor)).map((m) => ({ ...m, actor: to(m.actor) }));
    tr.shots = (tr.shots ?? []).filter((x) => !gone.has(x.target)).map((x) => ({ ...x, target: to(x.target) }));
    tracks[kind === 'act' ? `act:${to(+n)}` : key] = tr;
  }

  doc.tracks = tracks;
}

async function editAuthoring(cutPath, label, fn) {
  const doc = await readAuthoring(cutPath);

  fn(doc);
  await writeJson(authoringPath(cutPath), doc, label);
}

// Edits queue: each parses the bytes the previous one wrote, so two quick edits never overwrite each other.
let cutEditQueue = Promise.resolve();

function editCutFile(label, change, authoring = null) {
  if (cut?.seq)
  {
    $('cutStatus').textContent = 'In a sequence only the shots (hold, target, camera) and level objects can be edited';

    return Promise.resolve(false);
  }

  const run = async () => {
    const path = selected.slice(4);
    const fresh = parseCutscene(await rom.read(path));

    try {
      change(fresh);
    } catch (e) {
      $('cutStatus').textContent = e.message;

      return false;
    }

    $('cutStatus').textContent = '';

    // The cutscene and its authoring sidecar (snapshots, modes) change in one undo step.
    const commit = async () => {
      await editAsset(path, () => writeCutscene(fresh), label);

      if (authoring)
        await editAuthoring(path, label, authoring);
    };

    await (authoring ? historyGroup(label, commit) : commit());
    await reopenCutscene();

    return true;
  };

  const p = cutEditQueue.then(run, run);

  cutEditQueue = p.catch(() => {});

  return p;
}

// The inspector sits under the timeline panel on the right, so turning editing on moves nothing; it stops above the scene panel.
// While editing, the timeline panel resizes from its bottom edge (row height) and its corner (row height and width); remembered.
let { rowH: cutRowH = 14, w: cutPanelW = null } = stored('rs64.cutSize', {});

function applyCutPanelSize()
{
  const p = $('cutPanel');

  // A width saved in a wider window still stops short of the inspector's column (#cutPanel's left 190 / right 290).
  if (cutEditing && cutPanelW)
    Object.assign(p.style, { width: `${Math.max(500, Math.min(cutPanelW, p.parentElement.clientWidth - 190 - 290))}px`, maxWidth: 'none' });
  else
    Object.assign(p.style, { width: '', maxWidth: '' });
}

for (const id of ['cutResizeB', 'cutResizeC']) {
  const h = $(id);
  let drag = null;
  let queued = false;

  h.addEventListener('pointerdown', (e) => {
    const rows = [...$('cutTimeline').querySelectorAll('.tlTrack:not(.tlKeys)')].reduce((s, t) => s + t.offsetHeight, 0) / cutRowH;

    drag = { y: e.clientY, x: e.clientX, rowH: cutRowH, rows: Math.max(1, rows), w: $('cutPanel').offsetWidth };
    h.setPointerCapture(e.pointerId);
    e.stopPropagation();
  });

  h.addEventListener('pointermove', (e) => {
    if (!drag)
      return;

    cutRowH = Math.round(THREE.MathUtils.clamp(drag.rowH + (e.clientY - drag.y) / drag.rows, 14, 48));

    if (id === 'cutResizeC')
    {
      const avail = $('cutPanel').parentElement.clientWidth - 200 - 290;

      cutPanelW = Math.round(THREE.MathUtils.clamp(drag.w + 2 * (e.clientX - drag.x), 500, Math.max(500, avail)));
      applyCutPanelSize();
    }

    if (queued)
      return;

    queued = true;

    requestAnimationFrame(() => {
      queued = false;

      if (cut)
        buildCutTimeline(cut.data);
    });
  });

  h.addEventListener('pointerup', () => {
    drag = null;
    store('rs64.cutSize', { rowH: cutRowH, w: cutPanelW });
  });

  // Double-click puts the timeline back to its normal size.
  h.addEventListener('dblclick', () => {
    [cutRowH, cutPanelW] = [14, null];
    applyCutPanelSize();
    store('rs64.cutSize', null);

    if (cut)
      buildCutTimeline(cut.data);
  });
}

// Default: top right beside the timeline panel when there is room, else under it. Dragged by its header to anywhere (remembered;
// double-click the header to reset), kept inside the view.
let insPos = stored('rs64.insPos', null);

function placeCutInspector()
{
  const ins = $('cutInspector');

  if (ins.hidden)
    return;

  const main = ins.parentElement.getBoundingClientRect();
  const panel = $('cutPanel').getBoundingClientRect();
  const w = ins.offsetWidth || 270;
  let left;
  let top;

  if (insPos)
    [left, top] = [insPos.x, insPos.y];
  else if (panel.right + 10 + w <= main.right - 10)
    [left, top] = [main.width - w - 10, 10];
  else
    [left, top] = [main.width - w - 10, panel.bottom - main.top + 8];

  left = THREE.MathUtils.clamp(left, 0, Math.max(0, main.width - w));
  top = THREE.MathUtils.clamp(top, 0, Math.max(0, main.height - 80));
  Object.assign(ins.style, { left: `${left}px`, top: `${top}px`, right: 'auto', maxHeight: `${Math.max(160, main.height - top - 240)}px` });
}

new ResizeObserver(placeCutInspector).observe($('cutPanel'));

addEventListener('resize', () => {
  applyCutPanelSize();
  placeCutInspector();
});

// Drags a floating panel by its heading (not its buttons) and double-click puts it back: setPos keeps the position (null = default),
// place redraws, and key remembers it for the next visit.
function dragByHead(head, panel, key, setPos, place) {
  let drag = null;
  let pos = null;

  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button'))
      return;

    const r = panel.getBoundingClientRect();

    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    pos = null;
    head.setPointerCapture(e.pointerId);
  });

  head.addEventListener('pointermove', (e) => {
    if (!drag)
      return;

    const main = panel.parentElement.getBoundingClientRect();

    pos = { x: e.clientX - main.left - drag.dx, y: e.clientY - main.top - drag.dy };
    setPos(pos);
    place();
  });

  head.addEventListener('pointerup', () => {
    if (drag && pos)
      store(key, pos);

    drag = null;
  });

  head.addEventListener('dblclick', () => {
    setPos(null);
    store(key, null);
    place();
  });
}

const insHead = $('insCut').querySelector('h4');
insHead.title = 'Drag to move, double-click to put it back';
dragByHead(insHead, $('cutInspector'), 'rs64.insPos', (p) => (insPos = p), placeCutInspector);

function syncCutEditUi()
{
  $('cutEdit').setAttribute('aria-pressed', cutEditing);
  $('cutInspector').hidden = !cutEditing || !cut?.file;
  $('cutPanel').classList.toggle('editing', !$('cutInspector').hidden);
  applyCutPanelSize();
  $('cutEditBadge').style.visibility = $('cutLengthRow').style.visibility = $('cutInspector').hidden ? 'hidden' : 'visible';
  syncSeqUi();
  placeCutInspector();

  if (!cutEditing) {
    $('cutEvPanel').hidden = true;
    boxAround(hoverBox, null);
    boxAround(selBox, null);
    setCutTrack(null);
  }
}

// ---- Motion keys: a picked track (camera entry or actor) gets a gizmo proxy at its pose at the playhead; a gizmo drag keys the changed
// channels there (position x 4; rotation as axis + angle; actor scale input). Camera: 0-2 position, 3-5 axis, 6 angle, 7 FOV. Actor: 0-2
// position, 3 scale input, 4-6 axis, 7 angle, 8-10 pivot. Its keys show on the Keys row: click one to select it (and its values), drag
// to retime it, Delete removes it (never the first, at time 0).
let cutTrack = null;
let cutSelKey = null;
let cutLastClickTimeline = false;
let cutLastActor = null;
let cutRouteDraw = null;
