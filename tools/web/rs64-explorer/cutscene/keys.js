'use strict';

// Motion keys: picking a camera or actor track, its gizmo, and the key list.
// Backspace too: Mac keyboards have no Delete key.
const DELETE_KEYS = new Set(['Delete', 'Backspace']);
const cutTrackChannels = (f, tr) => (tr.cam != null ? f.cameras[tr.cam] : f.actors[tr.actor].ch);
const CUT_DIVS = { cam: [8, 8, 8, 2.5, 2.5, 2.5, 2.5, 8], actor: [6, 6, 6, 6, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5] };

const CUT_CH_NAMES = {
  cam: ['x', 'y', 'z', 'axis x', 'axis y', 'axis z', 'angle', 'FOV'],
  actor: ['x', 'y', 'z', 'scale', 'axis x', 'axis y', 'axis z', 'angle', 'pivot x', 'pivot y', 'pivot z']
};

function cutTrackValues(f, tr, t)
{
  if (tr.actor != null && !f.actors[tr.actor].animated)
    return [...f.actors[tr.actor].value];

  const divs = CUT_DIVS[tr.cam != null ? 'cam' : 'actor'];

  return cutTrackChannels(f, tr).map((keys, c) => cutsceneValue(keys, t, f.frames, divs[c]));
}

// An undo or a structure edit can remove the picked track's camera or actor.
const cutTrackValid = (f, tr) => !!f && !!tr && (tr.holder ? tr.holder.parent === root : (tr.cam != null ? !!f.cameras[tr.cam] : !!f.actors[tr.actor]?.model));

function fillCutTrackList()
{
  const sel = $('cutTrack');
  const f = cut?.file;

  sel.length = 1;

  if (!f)
    return;

  // A rebuilt level has new holders: keep a picked level object by its record.
  if (cutTrack?.holder && cutTrack.holder.parent !== root)
  {
    const off = cutTrack.holder.userData.placedItem.offset;
    const h = cutLevelHolders().find((o) => o.userData.placedItem.offset === off);

    if (h)
      cutTrack.holder = h;
  }

  if (cutTrack && !cutTrackValid(f, cutTrack)) {
    [cutTrack, cutSelKey] = [null, null];
    gizmo.detach();
    editProxy.removeFromParent();
  }

  f.cameras.forEach((c, k) => c && sel.append(new Option(`Camera ${k}`, `cam:${k}`)));
  f.actors.forEach((a, i) => a.model && sel.append(new Option(cutActorTitle(f.actors, i), `act:${i}`)));
  sel.value = cutTrack && !cutTrack.holder ? (cutTrack.cam != null ? `cam:${cutTrack.cam}` : `act:${cutTrack.actor}`) : '';
  fillCutStruct();
}

function setCutTrack(tr) {
  cutTrack = tr;
  cutSelKey = null;

  if (tr?.actor != null)
    cutLastActor = tr.actor;

  if (cutRouteDraw && tr?.actor !== cutRouteDraw.actor)
    cutRouteDraw = null;

  if (!tr) {
    gizmo.detach();
    editProxy.removeFromParent();
  } else
  {
    // Posing a camera needs the free view: its gizmo cannot be seen through the camera it moves.
    if (tr.cam != null)
      $('cutCam').checked = false;

    gizmo.setMode(gizmo.mode || 'translate');
    gizmo.setSpace(cutSpaceMode);

    if (tr.cam != null && gizmo.mode === 'scale')
      gizmo.setMode('translate');

    gizmo.showX = gizmo.showY = gizmo.showZ = true;
    syncTrackProxy();
    gizmo.attach(editProxy);
  }

  if (cut)
    buildCutTimeline(cut.data);

  fillCutTrackList();
}

// While editing, a click on a cutscene model (through the cutscene camera or the free view) picks its actor: its clips light up.
// Hover and selection reach the level's placed objects too: { actor: i } for a cutscene model, { holder } for a level object.
const cutLevelHolders = () => (root?.children ?? []).filter((o) => o.userData.placedItem && o.userData.source && o.visible);

function cutPickTarget(e)
{
  const hit = pick(e, [...cut.nodes.filter(Boolean), ...cutLevelHolders()]);

  for (let o = hit?.object; o; o = o.parent) {
    const i = cut.nodes.indexOf(o);

    if (i >= 0 && cut.file.actors[i]?.model)
      return { actor: i, o };

    if (o.userData.placedItem && o.userData.source)
      return { holder: o, o };
  }

  return null;
}

function cutPickActor(e) {
  if (cut?.crawl)
    return crawlPick(e);

  if (!cutEditing || !cut?.file || gizmo.dragging)
    return false;

  if (cutRouteDraw)
    return cutRouteClick(e), true;

  const t = cutPickTarget(e);

  if (t?.actor != null) {
    if (cutTrack?.actor !== t.actor)
      setCutTrack({ actor: t.actor });
  } else if (t?.holder)
    setCutTrack({ holder: t.holder });
  else if (cutTrack)
    setCutTrack(null);

  return true;
}

canvas.addEventListener('pointermove', (e) => {
  if (!cutEditing || !cut?.file || gizmo.dragging || e.buttons)
    return;

  boxAround(hoverBox, cutPickTarget(e)?.o ?? null);
});

// The selection box follows the picked actor or level object each frame.
function syncCutSelBox()
{
  const o = cutTrack?.actor != null ? cut.nodes[cutTrack.actor] : cutTrack?.holder ?? null;

  if (o || selBox.visible)
    boxAround(selBox, o);
}

// The proxy sits where the track is at the playhead, in its parent's (game) space: actors at position + pivot with their axis-angle
// rotation and scale, cameras at their position and rotation.
function syncTrackProxy()
{
  if (!cutTrackValid(cut?.file, cutTrack) || gizmo.dragging || cutRouteDraw)
    return;

  if (gizmo.object !== editProxy)
    gizmo.attach(editProxy);

  if (cutTrack.holder)
  {
    const h = cutTrack.holder;

    if (editProxy.parent !== h.parent)
      h.parent.add(editProxy);

    h.matrix.decompose(editProxy.position, editProxy.quaternion, editProxy.scale);
    editProxy.updateMatrixWorld(true);

    return;
  }

  const v = cutTrackValues(cut.file, cutTrack, cut.t);
  const parent = cutTrack.cam != null ? cut.camNode.parent : cut.nodes[cutTrack.actor].parent;

  if (editProxy.parent !== parent)
    parent.add(editProxy);

  const m = new THREE.Matrix4();

  if (cutTrack.cam != null) {
    axisAngle(m, v.slice(3, 6), v[6]);
    editProxy.position.set(v[0] * 0.25, v[1] * 0.25, v[2] * 0.25);
    editProxy.scale.setScalar(1);
  } else
  {
    axisAngle(m, v.slice(4, 7), v[7]);
    editProxy.position.set((v[0] + v[8]) * 0.25, (v[1] + v[9]) * 0.25, (v[2] + v[10]) * 0.25);
    editProxy.scale.setScalar(v[3]);
  }

  editProxy.quaternion.setFromRotationMatrix(m);
  editProxy.updateMatrixWorld(true);
}

// While the gizmo drags, the track follows it live (the keys are written on release): an actor as poseCutscene builds it, T(pos + pivot)
// S R T(-pivot) with the proxy's position, rotation and channel-3 scale; a camera from the proxy's position and rotation.
const _gm = new THREE.Matrix4();
const _gs = new THREE.Vector3();

function poseFromGizmo()
{
  if (!cutTrackValid(cut?.file, cutTrack))
    return;

  if (cutTrack.holder && trackDragStart)
  {
    // The level object moves by the proxy's change since the drag began.
    cutTrack.holder.matrix.copy(editProxy.matrix).multiply(_gm.copy(trackDragStart.pm).invert()).multiply(trackDragStart.hm);
    cutTrack.holder.matrixWorldNeedsUpdate = true;

    return;
  }

  if (cutTrack.cam != null)
  {
    if (!cut.camNode)
      return;

    cut.camNode.matrix.compose(editProxy.position, editProxy.quaternion, _gs.set(1, 1, 1));
    cut.camNode.matrixWorldNeedsUpdate = true;

    return;
  }

  const i = cutTrack.actor;
  const a = cut.file.actors[i];
  const v = cutTrackValues(cut.file, cutTrack, cut.t);
  const node = cut.nodes[i];
  const s = a.name.startsWith('l_') ? cut.scale[i] : editProxy.scale.x * 0.2222 * (cut.scale[i] || 1);

  node.matrix.compose(editProxy.position, editProxy.quaternion, _gs.set(s, s, s));

  if (cut.flipY[i])
    node.matrix.multiply(_gm.makeRotationY(Math.PI));

  node.matrix.multiply(_gm.makeTranslation(-v[8] * 0.25, -v[9] * 0.25, -v[10] * 0.25));
  node.matrixWorldNeedsUpdate = true;
}

let trackDragStart = null;

// A moved level object: a model in the cutscene asset table becomes a new cutscene actor posed where it was dropped (from the playhead
// on); anything else has its level placement (DAT position, rotation, scale) rewritten. Either way the level object itself is reset.
const cutTableNameFor = (id) => [...Array(32).keys()].map((i) => CUT_ASSETS + i * 0x5c).find((o) => cutStr(o, 32) && 'data/' + cutStr(o, 32) === id);

async function dropLevelObject(holder, startMatrix)
{
  const m = holder.matrix.clone();
  const it = holder.userData.placedItem;
  const src = holder.userData.source;

  holder.matrix.copy(startMatrix);
  holder.matrixWorldNeedsUpdate = true;

  const pos = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();

  m.decompose(pos, q, sc);

  const tableAt = cutTableNameFor(src.id);

  if (tableAt != null && !cut.seq)
  {
    const name = cutStr(tableAt + 0x20, 16);
    const tableScale = new DataView(romBytes.buffer, tableAt + 0x54, 4).getFloat32(0) || 1;
    const w = THREE.MathUtils.clamp(q.w, -1, 1);
    const sin = Math.sqrt(1 - w * w);
    const deg = THREE.MathUtils.radToDeg(2 * Math.acos(w));
    const axis = sin < 1e-6 ? [0, 1, 0] : [q.x / sin, q.y / sin, q.z / sin];
    const vals = [pos.x * 4, pos.y * 4, pos.z * 4, sc.x / HOB_TO_WORLD / 0.2222 / tableScale, ...axis, deg, 0, 0, 0];
    let i = -1;

    const ok = await editCutFile('Add actor ' + name + ' from the level', (f) => {
      i = cutAddActor(f, name);
      vals.forEach((v, ch) => cutSetKey(f, { actor: i, ch }, 0, v));
    });

    if (ok)
      setCutTrack({ actor: i });

    return;
  }

  if (holder.userData.path)
  {
    $('cutStatus').textContent = `${it.name || src.name} follows a path: move its spline in the level editor`;

    return;
  }

  // Placement as the level editor writes it: position +0x10, rotation (deg, ZYX) +0x1C, scale +0x28 over the model's divisor.
  const e = new THREE.Euler().setFromQuaternion(q, 'ZYX');
  const div = holder.userData.npc ? (await loadModel(src.id)).hob.objects[src.objIndex]?.scaleDiv || 1 : 1;
  const rot = [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r));
  const scale = sc.toArray().map((v) => (v / HOB_TO_WORLD) * div);
  const scaled = Math.abs(sc.x / new THREE.Vector3().setFromMatrixScale(startMatrix).x - 1) > 1e-6;

  await editAsset(cutLevel + '/dat', (bytes) => {
    const dv = dvOf(bytes);
    const put = (off, v) => v.forEach((x, a) => dv.setFloat32(it.offset + off + a * 4, x));

    put(0x10, pos.toArray());

    if (it.rot)
      put(0x1C, rot);

    if (it.type === 0 && scaled)
      put(0x28, scale);
  }, 'Move ' + (it.name || src.name) + ' in the level');
  clearCaches();
  await reopenCutscene();
}

// Registered once the gizmo exists (hookTrackGizmo after its creation).
const onTrackGizmoDown = () => {
  if (!cutTrack)
    return;

  editProxy.updateMatrix();

  trackDragStart = {
    p: editProxy.position.clone(),
    q: editProxy.quaternion.clone(),
    s: editProxy.scale.x,
    pm: editProxy.matrix.clone(),
    hm: cutTrack.holder?.matrix.clone()
  };
};

async function onTrackGizmoUp()
{
  if (!cutTrack || !trackDragStart)
    return;

  const st = trackDragStart;
  const tr = cutTrack;
  const t = cut.t;
  const mode = gizmo.mode;
  const q = editProxy.quaternion.clone();
  const p = editProxy.position.clone();
  const s = editProxy.scale.x;

  trackDragStart = null;

  // A click that moved nothing keys nothing.
  if (p.distanceToSquared(st.p) < 1e-12 && Math.abs(q.dot(st.q)) > 1 - 1e-9 && Math.abs(s - st.s) < 1e-9)
    return;

  if (tr.holder)
    return dropLevelObject(tr.holder, st.hm);

  // A sequence's shot camera is a level camera record; its actors are built from the level's paths.
  if (cut.seq)
  {
    if (tr.cam != null)
      return mode === 'scale' ? reopenCutscene() : setSeqCameraPose(tr.cam, p, q, mode);

    $('cutStatus').textContent = 'A sequence actor flies its level path: move the path in the level editor';

    return reopenCutscene();
  }

  const cam = tr.cam != null;
  const ref = (ch) => (cam ? { cam: tr.cam, ch } : { actor: tr.actor, ch });

  await editCutFile(cam ? 'Pose camera' : 'Pose actor', (f) => {
    if (!cam)
      cutAnimateActor(f, tr.actor);

    const v = cutTrackValues(f, tr, t);

    if (mode === 'translate')
    {
      const d = p.clone().sub(st.p);

      [0, 1, 2].forEach((k) => cutSetKey(f, ref(k), t, v[k] + d.getComponent(k) * 4));
    }
    else if (mode === 'rotate')
    {
      const w = THREE.MathUtils.clamp(q.w, -1, 1);
      const sin = Math.sqrt(1 - w * w);
      const deg = THREE.MathUtils.radToDeg(2 * Math.acos(w));
      const axis = sin < 1e-6 ? [0, 1, 0] : [q.x / sin, q.y / sin, q.z / sin];
      const base = cam ? 3 : 4;

      axis.forEach((a, k) => cutSetKey(f, ref(base + k), t, a));
      cutSetKey(f, ref(base + 3), t, deg);
    }
    else if (!cam && st.s)
      cutSetKey(f, ref(3), t, v[3] * (s / st.s));
  });
}

// The Keys row: one diamond per key time across the track's channels.
function cutKeyTimes(f, tr) {
  const times = [];

  for (const keys of cutTrackChannels(f, tr) ?? [])
    for (let j = 0; j < keys.length / 3; j++)
    {
      const t = keys[j * 3 + 2];

      if (t <= 1 && !times.some((x) => Math.abs(x - t) < 0.5 / f.frames))
        times.push(t);
    }

  return times.sort((a, b) => a - b);
}

// Moves (to = new time) or removes (to = null) the keys at time `from` in every channel of the track; the time-0 keys stay.
function cutRetimeKeys(f, tr, from, to) {
  const chs = cutTrackChannels(f, tr);
  const half = 0.5 / f.frames;

  chs.forEach((keys, ch) => {
    const j = [...Array(keys.length / 3).keys()].find((k) => Math.abs(keys[k * 3 + 2] - from) < half);

    if (j == null || j === 0)
      return;

    const value = keys[j * 3];

    cutRemoveKey(f, tr.cam != null ? { cam: tr.cam, ch } : { actor: tr.actor, ch }, j);

    if (to != null)
      cutSetKey(f, tr.cam != null ? { cam: tr.cam, ch } : { actor: tr.actor, ch }, Math.max(1 / f.frames, Math.min(1, to)), value);
  });
}

function buildKeyRow(tl)
{
  if (!cutTrackValid(cut?.file, cutTrack) || cutTrack.holder || cut.seq)
    return;

  const f = cut.file;
  const name = elem('span', { className: 'tlName', textContent: 'Keys' });
  const track = elem('div', { className: 'tlTrack tlKeys' });

  if (f.actors[cutTrack.actor]?.animated === false)
    track.title = 'This actor is static: posing it adds its first keys';

  // A track with snapshots shows them (the keys are baked from them).
  const snaps = cutSnaps(cutTrack);
  const what = snaps.length ? 'Snapshot' : 'Key';

  if (snaps.length)
    name.textContent = 'Snapshots';

  for (const t of snaps.length ? snaps.map((x) => x.t) : cutKeyTimes(f, cutTrack))
  {
    const k = elem('i', {
      className: 'tlKey' + (cutSelKey != null && Math.abs(cutSelKey - t) < 0.5 / f.frames ? ' sel' : ''),
      title: `${what} at ${(t * f.length).toFixed(2)} s`
    });

    k.style.left = `${t * 100}%`;
    k.dataset.t = t;
    track.append(k);
  }

  tl.append(name, track);
}

let keyDrag = null;
$('cutTimeline').addEventListener('pointerdown', (e) => {
  const k = e.target.closest?.('.tlKey');

  if (!k || e.button !== 0)
    return;

  e.stopPropagation();
  cutSelKey = +k.dataset.t;

  // A key and an event are never selected together, so Delete removes exactly one thing.
  cutSelEvent = null;
  $('cutTimeline').querySelectorAll('.tlClip.sel').forEach((x) => x.classList.remove('sel'));
  $('cutTimeline').querySelectorAll('.tlKey.sel').forEach((x) => x.classList.remove('sel'));
  k.classList.add('sel');
  $('cutTime').value = cutSelKey;
  $('cutTime').dispatchEvent(new Event('input'));
  fillCutKeyPanel();
  keyDrag = { el: k, x0: e.clientX, w: k.parentElement.getBoundingClientRect().width, t: cutSelKey, to: cutSelKey };
  k.setPointerCapture(e.pointerId);
}, true);
$('cutTimeline').addEventListener('pointermove', (e) => {
  if (!keyDrag)
    return;

  if (!keyDrag.el.isConnected)
    return void (keyDrag = null);

  keyDrag.to = THREE.MathUtils.clamp(keyDrag.t + (e.clientX - keyDrag.x0) / keyDrag.w, 0, 1);
  keyDrag.el.style.left = `${keyDrag.to * 100}%`;
}, true);
$('cutTimeline').addEventListener('pointerup', async (e) => {
  if (!keyDrag)
    return;

  const g = keyDrag;

  keyDrag = null;
  e.stopPropagation();

  const half = 0.5 / cut.file.frames;
  const snaps = cutSnaps(cutTrack);

  if ((!g.t && !snaps.length) || Math.abs(g.to - g.t) < half)
    return;

  cutSelKey = g.to;

  if (snaps.length)
    await cutAuthEdit('Retime snapshot', (doc) => {
      const at = cutAuthTrack(doc, cutTrack);
      const s = at.snaps.find((x) => Math.abs(x.t - g.t) < half);

      if (!s)
        return;

      // It stops a frame short of its neighbours rather than replacing one.
      const i = at.snaps.indexOf(s);
      const lo = at.snaps[i - 1]?.t ?? -Infinity;
      const hi = at.snaps[i + 1]?.t ?? Infinity;

      at.snaps = cutPutSnap(at.snaps.filter((x) => x !== s), { ...s, t: Math.min(1, Math.max(0, lo + 4 * half, Math.min(hi - 4 * half, g.to))) }, half);
    });
  else
    await editCutFile('Retime key', (f) => cutRetimeKeys(f, cutTrack, g.t, g.to));
}, true);

addEventListener('keydown', async (e) => {
  if (!cutEditing || !cutTrack || e.target.closest?.('input,select,textarea') || e.ctrlKey || e.metaKey || e.altKey)
    return;

  if (e.code === 'Escape' && cutRouteDraw)
    return cutStopRoute();

  const mode = { KeyW: 'translate', KeyE: 'rotate', KeyR: 'scale' }[e.code];

  if (mode && (mode !== 'scale' || cutTrack.cam == null))
    setCutTool(mode);
  else if (e.code === 'KeyX')
    setCutSpace(cutSpaceMode === 'local' ? 'world' : 'local');
  else if (e.code === 'KeyV' && !cutTrack.holder)
    await snapFromView();
  else if (!DELETE_KEYS.has(e.key) || cutSelEvent != null)
    return;
  // Delete removes the selected key or snapshot, or else the picked actor or camera (undo brings it back).
  else if (cutSelKey != null)
    (cutSelKey || cutSnaps(cutTrack).length) && (await deleteSelKey());
  // Not right after a scrub or deselect on the timeline, where Delete more likely meant a key.
  else if (!cutTrack.holder && !cutLastClickTimeline)
    $(cutTrack.cam != null ? 'cutDelCam' : 'cutDelActor').click();
});

// Ctrl+C copies the selected event, or else the picked camera's or actor's pose at the playhead; Ctrl+V pastes the event at the playhead
// (onto the picked actor when it names one) or keys the pose onto the picked track of the same kind.
let cutClipboard = null;

addEventListener('keydown', async (e) => {
  if (!cutEditing || !cut?.file || cut.seq || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.target.closest?.('input,select,textarea'))
    return;

  const f = cut.file;
  const t = cut.t;
  const tr = cutTrackValid(f, cutTrack) && !cutTrack.holder ? cutTrack : null;

  if (e.code === 'KeyC')
  {
    if (cutSelEvent != null)
      cutClipboard = { event: { ...f.events[cutSelEvent], p: [...f.events[cutSelEvent].p] } };
    else if (tr)
      cutClipboard = { cam: tr.cam != null, pose: cutTrackValues(f, tr, t) };
    else
      return;

    e.preventDefault();
    $('cutStatus').textContent = cutClipboard.event ? `Copied: ${cutEventInfo(cutClipboard.event, f)?.[2] ?? 'event'}` : `Copied the ${cutClipboard.cam ? 'camera' : 'actor'} pose`;
  }
  else if (e.code === 'KeyV' && cutClipboard) {
    e.preventDefault();

    if (cutClipboard.event)
    {
      const ev = { ...cutClipboard.event, p: [...cutClipboard.event.p], frame: Math.round(t * f.frames) };

      if (CUT_ACTOR_EVENTS.has(ev.type) && tr?.actor != null)
        ev.p[0] = ev.type === 11 ? ((ev.p[0] & ~0xffff) | tr.actor) >>> 0 : tr.actor;

      if (CUT_ACTOR_EVENTS.has(ev.type) && !f.actors[ev.type === 11 ? ev.p[0] & 0xffff : ev.p[0]])
        return void ($('cutStatus').textContent = 'Pick an actor to paste this onto');

      let at = -1;

      if (await editCutFile('Paste event', (g) => (at = cutAddEvent(g, ev))))
        selectCutEvent(at);
    }
    else if (!tr || (tr.cam != null) !== cutClipboard.cam)
    {
      $('cutStatus').textContent = `Pick a ${cutClipboard.cam ? 'camera' : 'actor'} to paste the pose onto`;
    }
    else
    {
      const pose = cutClipboard.pose;
      const ref = (ch) => (tr.cam != null ? { cam: tr.cam, ch } : { actor: tr.actor, ch });

      cutSelKey = t;

      await editCutFile('Paste pose', (g) => {
        if (tr.actor != null)
          cutAnimateActor(g, tr.actor);

        pose.forEach((v, ch) => cutSetKey(g, ref(ch), t, v));
      });
    }
  }
});

// Removes the selected key time from every channel of the track (the 0 s keys and end sentinels stay).
async function deleteSelKey()
{
  const t = cutSelKey;
  const snaps = cutSnaps(cutTrack);

  if (t == null || (!t && !snaps.length) || !cutTrack)
    return;

  cutSelKey = null;
  $('cutEvPanel').hidden = true;

  if (snaps.length)
    await cutAuthEdit('Delete snapshot', (doc) => {
      const at = cutAuthTrack(doc, cutTrack);

      at.snaps = at.snaps.filter((x) => Math.abs(x.t - t) >= 0.5 / cut.file.frames);
    });
  else
    await editCutFile('Delete key', (f) => cutRetimeKeys(f, cutTrack, t, null));
}

// The selected key's values, one field per channel, typed values keyed at that time.
function fillCutKeyPanel()
{
  const p = $('cutEvPanel');

  if (!cutTrack || cutSelKey == null || !cut?.file)
    return;

  const names = CUT_CH_NAMES[cutTrack.cam != null ? 'cam' : 'actor'];
  const v = cutTrackValues(cut.file, cutTrack, cutSelKey);
  const snap = cutSnaps(cutTrack).length > 0;

  // A snapshot track's values come from its snapshots (move the view and press V to change one), so they show read-only.
  const ro = snap ? ' disabled title="Baked from the snapshots: fly the view and press V to change it"' : '';

  p.hidden = false;
  p.innerHTML = `<b>${snap ? 'Snapshot' : 'Key'} at ${(cutSelKey * cut.file.length).toFixed(2)} s</b>` + names.map((n, c) => `<label>${n} <input type="number" step="any" data-ch="${c}" value="${+v[c].toFixed(4)}"${ro}></label>`).join('')
    + `<button id="cutKeyDel" data-icon="delete" title="${snap ? 'Delete this snapshot (Delete key)' : (cutSelKey ? 'Delete this key (Delete key)' : 'The key at 0 s starts the channel and stays')}"${cutSelKey || snap ? '' : ' disabled'}></button>`;
  setEditIcon($('cutKeyDel'), 'delete');
  $('cutKeyDel').onclick = deleteSelKey;

  for (const inp of p.querySelectorAll('[data-ch]'))
    inp.onchange = async () => {
      const ch = +inp.dataset.ch;
      const val = +inp.value;
      const t = cutSelKey;
      const tr = cutTrack;

      if (Number.isNaN(val))
        return;

      await editCutFile('Key value', (f) => {
        if (tr.actor != null)
          cutAnimateActor(f, tr.actor);

        cutSetKey(f, tr.cam != null ? { cam: tr.cam, ch } : { actor: tr.actor, ch }, t, val);
      });

      fillCutKeyPanel();
    };
}

// Pose tool buttons (W / E / R, cameras have no scale) and the axes toggle (X), as in the level editor.
let cutSpaceMode = 'local';

function setCutTool(mode) {
  gizmo.setMode(mode);
  syncCutTools();
}

function setCutSpace(space) {
  cutSpaceMode = space;
  gizmo.setSpace(space);
  syncCutTools();
}

function syncCutTools()
{
  for (const b of $('insTools').querySelectorAll('[data-ctool]')) {
    b.setAttribute('aria-pressed', b.dataset.ctool === gizmo.mode);
    b.hidden = b.dataset.ctool === 'scale' && cutTrack?.cam != null;
  }

  $('cutCamView').hidden = !cutTrack || !!cutTrack.holder;

  const b = $('cutSpace');

  b.textContent = cutSpaceMode === 'local' ? 'Local' : 'Global';
  b.title = cutSpaceMode === 'local' ? 'Local axes: the track\'s own frame. Click or press X for global axes' : 'Global axes: X red, Y green, Z blue. Click or press X for local axes';
}
