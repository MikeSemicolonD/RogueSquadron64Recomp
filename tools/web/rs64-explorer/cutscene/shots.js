'use strict';

// Snapshots, camera modes and shots, routes, and re-baking a cutscene's tracks.
let cutRouteViz = null;

// A click on the timeline outside a clip (scrubbing, or deselecting a key) disarms Delete for the picked actor or camera.
addEventListener('pointerdown', (e) => (cutLastClickTimeline = !!e.target.closest?.('#cutTimeline') && !e.target.closest('.tlClip')), true);

// The free view as a camera node pose: the inverse of applyCutscene's camera (node = view x CAM_FLIP, in root's space, file units x 4)
// and of its letterbox FOV, so ticking Camera afterwards shows the same picture inside the bars. Null (with a status) through the camera.
function cutViewPose()
{
  if ($('cutCam').checked)
  {
    $('cutStatus').textContent = 'Drag the view to the shot first';

    return null;
  }

  root.updateMatrixWorld();

  const m = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(new THREE.Matrix4().multiplyMatrices(camera.matrixWorld, CAM_FLIP));
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();

  m.decompose(p, q, new THREE.Vector3());

  const r = canvas.getBoundingClientRect();
  const band = Math.min(r.height, r.width / cut.picAspect);
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan((Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * band) / (r.height * cutBandK())));

  return { p, q, fov };
}

// ---- Snapshots, camera modes and shots: kept in the authoring sidecar, and every change to it re-bakes all its tracks into keys ----
let cutAuth = AUTHORING_EMPTY();
const cutTrackKey = (tr) => (tr.cam != null ? `cam:${tr.cam}` : `act:${tr.actor}`);
const cutSnaps = (tr) => (tr && !tr.holder ? cutAuth.tracks[cutTrackKey(tr)]?.snaps ?? [] : []);
const cutAuthTrack = (doc, tr) => (doc.tracks[cutTrackKey(tr)] ??= {});

// One undo step: edit(doc, file) changes a copy of the sidecar (fileEdit first changes the file), then every track re-bakes. fileFirst
// runs fileEdit before the old bake is undone (an edit that finds its target by index, such as a clip drag).
function cutAuthEdit(label, edit, fileEdit = null, fileFirst = false)
{
  let next = null;

  return editCutFile(label, (f) => {
    next = structuredClone(cutAuth);

    if (fileFirst)
      fileEdit?.(f);

    cutUnbake(f, cutAuth);

    if (!fileFirst)
      fileEdit?.(f);

    edit(next, f);
    cutBake(f, next);
  }, (doc) => (doc.tracks = next.tracks));
}

// A Shoot at or camera mode clip's entry ({ key, list, j } in the sidecar), removed as one undo step.
const cutDeleteAuth = (a) => cutAuthEdit(a.list === 'shots' ? 'Delete shot' : 'Delete camera mode', (doc) => doc.tracks[a.key][a.list].splice(a.j, 1));

const cutPutSnap =(snaps, s, half) => [...snaps.filter((x) => Math.abs(x.t - s.t) >= half), s].sort((a, b) => a.t - b.t);

// Snapshot from view (V): a camera takes the free view's pose and FOV; a root actor goes 8 x its radius ahead of the view.
async function snapFromView()
{
  if (cut?.crawl)
    return crawlSnapFromView();

  const tr = cutTrack;
  const f = cut?.file;

  if (!tr || tr.holder || !f)
    return;

  const v = cutViewPose();

  if (!v)
    return;

  if (cut.seq)
    return tr.cam != null && setSeqCameraPose(tr.cam, v.p, v.q, 'pose');

  const t = cut.t;
  const half = 0.5 / f.frames;
  let snap;

  if (tr.cam != null)
    snap = cutCamSnap(v, t);
  else
  {
    const a = f.actors[tr.actor];

    if (a.parent >= 0)
      return void ($('cutStatus').textContent = 'Snapshots move root actors: this one rides on its parent');

    const r = ((await cutModelRadius(a.name)) ?? 4) * cutTrackValues(f, tr, t)[3] * 0.2222;

    snap = { t, p: v.p.clone().add(new THREE.Vector3(0, 0, 8 * r).applyQuaternion(v.q)).multiplyScalar(4).toArray() };
  }

  cutSelKey = t;

  await cutAuthEdit('Snapshot', (doc) => {
    const at = cutAuthTrack(doc, tr);

    at.snaps = cutPutSnap(at.snaps ?? [], snap, half);
  });
}

$('cutCamView').onclick = snapFromView;

const cutCamSnap = (v, t) => ({ t, p: v.p.clone().multiplyScalar(4).toArray(), q: v.q.toArray(), fov: v.fov });

// New shot at the playhead, framed like the view: a new camera and its cut as one step. A cut already at the playhead (or the very start) just reframes that shot.
// A sequence's next shot is a new camera at the view that the last one cuts to.
async function seqNewShot()
{
  const { dir, shots } = cut.data.seq;

  if (shots.length >= 6)
  {
    $('cutStatus').textContent = 'A sequence has 6 shots at most';

    return;
  }

  if (cut.playing)
    $('cutPlay').click();

  if ($('cutCam').checked)
    cutFreeView();

  const last = shots.at(-1).name;

  await historyGroup('New shot', async () => {
    const { name } = await addSeqCamera(dir, shots[0].name + '_shot');

    await editAsset(dir + '/dat', (b) => recordSetName(b, parseDAT(dvOf(b)).items.find((x) => x.type === 0 && x.name === last), 0x68, name));
  });

  await reopenCutscene();
  await fillCutPick(dir);
}

async function cutNewShot()
{
  if (cut?.seq)
    return seqNewShot();

  const f = cut?.file;

  if (!f || cut.crawl)
    return;

  if (cut.playing)
    $('cutPlay').click();

  if ($('cutCam').checked)
    cutFreeView();

  const v = cutViewPose();

  if (!v)
    return;

  const t = cut.t;
  const frame = Math.round(t * f.frames);
  const here = cutClips(f, cutAudioLength).find((c) => c.lane === 'camera' && c.start === frame);
  let k = here ? here.startEvent?.p[0] ?? f.cameras.findIndex(Boolean) : -1;

  const ok = await cutAuthEdit('New shot', (doc) => {
    const at = cutAuthTrack(doc, { cam: k });

    at.snaps = cutPutSnap(at.snaps ?? [], cutCamSnap(v, t), 0.5 / f.frames);
  }, (g) => {
    if (here)
      return;

    const opening = g.cameras.findIndex(Boolean);

    k = cutAddCamera(g);
    cutAddEvent(g, { type: 4, frame, p: [k, 0, 0, 0] });

    // The game opens on the first camera in the list, so a new one in an earlier slot must not take over the opening shot.
    if (k < opening)
      cutAddEvent(g, { type: 4, frame: 0, p: [opening, 0, 0, 0] });
  });

  if (ok)
    setCutTrack({ cam: k });
}

$('cutAddCam').onclick = cutNewShot;

// Draw route: each click adds a point at the route's height (the sky sends it toward the click), and the points share the time left at one speed.
function cutStopRoute()
{
  cutRouteDraw = null;
  $('cutStatus').textContent = '';

  if (cutTrack)
    setCutTrack(cutTrack);
}

async function cutRouteClick(e)
{
  const d = cutRouteDraw;
  const f = cut.file;

  if (d.busy)
    return;

  const half = 0.5 / f.frames;
  const tr = { actor: d.actor };
  const kept = d.fresh ? [] : cutSnaps(tr).filter((s) => s.t >= d.t0 - half);
  const last = kept.at(-1) && new THREE.Vector3(...kept.at(-1).p).multiplyScalar(0.25);

  // A view at the route's own height sees its height plane edge-on, so the ground under the cursor places the point, not that plane.
  const terrain = root.getObjectByName('terrain');
  const g = terrain?.visible && terrain.userData.tiles ? terrainRay(e, terrain) : null;

  pick(e, []);
  root.updateMatrixWorld();

  const ray = raycaster.ray.clone().applyMatrix4(new THREE.Matrix4().copy(root.matrixWorld).invert());
  const height = last ? last.y : cutTrackValues(f, tr, d.t0)[1] / 4;
  const ground = g && root.worldToLocal(terrain.localToWorld(g.clone()));
  const sky = ray.at(Math.min(last ? ray.origin.distanceTo(last) : 20, 150), new THREE.Vector3());
  const at = ground ? new THREE.Vector3(ground.x, Math.max(height, ground.y + 1), ground.z) : sky;
  const pts = [...kept.map((s) => s.p), at.multiplyScalar(4).toArray()];
  const along = pts.map((p, i) => (i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]) : 0));

  for (let i = 1; i < along.length; i++)
    along[i] += along[i - 1];

  const total = along.at(-1) || 1;

  d.busy = true;
  d.fresh = false;

  try {
    await cutAuthEdit('Route point', (doc) => {
      const at = cutAuthTrack(doc, tr);

      at.snaps = [...(at.snaps ?? []).filter((s) => s.t < d.t0 - half), ...pts.map((p, i) => ({ t: d.t0 + (1 - d.t0) * (along[i] / total), p }))];
    });
  } finally {
    d.busy = false;
  }
}

$('cutRoute').onclick = () => {
  if (cutRouteDraw)
    return cutStopRoute();

  if (cut.playing)
    $('cutPlay').click();

  if ($('cutCam').checked)
    cutFreeView();

  cutRouteDraw = { actor: cutTrack.actor, t0: cut.t, fresh: true, busy: false };
  gizmo.detach();
  fillCutMode();
  $('cutStatus').textContent = 'Click in the view to add route points. Esc when done';
};

// The picked actor's route, drawn over everything so it reads against the ground.
function cutRouteShow()
{
  cutRouteViz?.traverse((o) => o.geometry?.dispose());
  cutRouteViz?.removeFromParent();
  cutRouteViz = null;

  const snaps = cutEditing && cutTrack?.actor != null ? cutSnaps(cutTrack) : [];

  if (!root || snaps.length < (cutRouteDraw ? 1 : 2))
    return;

  const pts = snaps.map((s) => new THREE.Vector3(...s.p).multiplyScalar(0.25));
  const mat = new THREE.LineBasicMaterial({ color: 0xe8b84a, depthTest: false, transparent: true });
  const dot = new THREE.MeshBasicMaterial({ color: 0xe8b84a, depthTest: false, transparent: true });

  cutRouteViz = new THREE.Group();
  cutRouteViz.renderOrder = 10;
  cutRouteViz.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));

  for (const p of pts)
  {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), dot);

    m.position.copy(p);
    cutRouteViz.add(m);
  }

  root.add(cutRouteViz);
}

// Mode of the picked camera over the shot under the playhead: follow / aim / ride a root actor, offset = the camera's pose now.
function cutShotSpan(f, t)
{
  const fr = Math.round(t * f.frames);
  const c = cutClips(f, cutAudioLength).find((x) => x.lane === 'camera' && x.start <= fr && fr < Math.max(x.end, x.start + 1));

  return c ? [c.start / f.frames, Math.min(1, c.end / f.frames)] : [0, 1];
}

function fillCutMode()
{
  const f = cut?.file;
  const k = cutTrack?.cam;
  const a = cutTrack?.actor;

  $('insMode').hidden = k == null;
  $('insShoot').hidden = a == null;

  if (!f)
    return;

  const roots = f.actors.map((x, i) => [x, i]).filter(([x]) => x.model && x.parent < 0);

  const opts = (sel, list, first) => {
    sel.length = 0;
    sel.append(new Option(first, ''));

    for (const [x, i] of list)
      sel.append(new Option(cutActorTitle(f.actors, i), i));
  };

  if (k != null)
  {
    // The actor last worked with, else the one with a route, else the newest.
    const work = roots.find(([, i]) => i === cutLastActor) ?? roots.findLast(([, i]) => cutAuth.tracks[`act:${i}`]?.snaps?.length) ?? roots.at(-1);

    opts($('cutModeActor'), roots, 'Actor…');
    $('cutModeActor').hidden = roots.length < 2;
    $('cutModeActor').value = work?.[1] ?? '';

    for (const b of $('insMode').querySelectorAll('[data-cmode]'))
      b.disabled = !roots.length;

    syncCutModeButtons();
  }

  if (a != null)
  {
    opts($('cutShoot'), roots.filter(([, i]) => i !== a), 'Shoot at…');
    $('cutRoute').hidden = f.actors[a]?.parent >= 0;
    $('cutRoute').setAttribute('aria-pressed', !!cutRouteDraw);
  }
}

// The buttons show the mode of the shot under the playhead.
function syncCutModeButtons()
{
  const k = cutTrack?.cam;

  if (k == null || !cut?.file)
    return;

  const half = 0.5 / cut.file.frames;
  const m = (cutAuth.tracks[`cam:${k}`]?.modes ?? []).find((x) => x.t0 - half <= cut.t && cut.t <= x.t1);

  for (const b of $('insMode').querySelectorAll('[data-cmode]'))
    b.setAttribute('aria-pressed', b.dataset.cmode === m?.mode);

  if (m && $('cutModeActor').value !== String(m.actor))
    $('cutModeActor').value = m.actor;
}

const cutPressedMode = () => $('insMode').querySelector('[aria-pressed="true"]')?.dataset.cmode ?? '';

async function setCutMode(mode, actor = $('cutModeActor').value)
{
  const k = cutTrack?.cam;
  const f = cut?.file;

  if (k == null || !f)
    return;

  if (mode && actor === '')
    return void ($('cutStatus').textContent = 'Pick the actor the camera works from');

  const [t0, t1] = cutShotSpan(f, cut.t);
  let offset = [0, 0, 0];

  if (mode)
  {
    const pose = cutActorPose(f, +actor, cut.t);
    const cam = cutTrackValues(f, cutTrack, cut.t).slice(0, 3);
    const inv = new THREE.Quaternion(...pose.q).invert();

    offset = new THREE.Vector3(...cam.map((v, i) => v - pose.p[i])).applyQuaternion(inv).toArray();

    // Ride sits in the cockpit (nose +Z, up -Y) unless the camera was already placed on the craft.
    if (mode === 'ride')
    {
      const a = f.actors[+actor];
      const r = ((await cutModelRadius(a.name)) ?? 4) * cutTrackValues(f, { actor: +actor }, cut.t)[3] * 0.2222 * 4;

      if (Math.hypot(...offset) > r * 1.2)
        offset = [0, -0.12 * r, 0.3 * r];
    }
  }

  await cutAuthEdit(mode ? `Camera ${mode}` : 'Camera mode off', (doc) => {
    const at = cutAuthTrack(doc, cutTrack);

    at.modes = (at.modes ?? []).filter((m) => m.t1 <= t0 || m.t0 >= t1);

    if (mode)
      at.modes.push({ mode, actor: +actor, t0, t1, offset });
  });
}

for (const b of $('insMode').querySelectorAll('[data-cmode]'))
  b.onclick = () => setCutMode(b.dataset.cmode === cutPressedMode() ? '' : b.dataset.cmode);

$('cutModeActor').onchange = () => cutPressedMode() && setCutMode(cutPressedMode());

$('cutShoot').onchange = async () => {
  const i = cutTrack?.actor;
  const target = $('cutShoot').value;
  const t = cut?.t;

  $('cutShoot').value = '';

  if (i == null || target === '')
    return;

  await cutAuthEdit('Shoot at', (doc) => {
    const at = cutAuthTrack(doc, cutTrack);

    at.shots = [...(at.shots ?? []), { target: +target, t }];
  });
};

for (const b of $('insTools').querySelectorAll('[data-ctool]'))
  b.onclick = () => setCutTool(b.dataset.ctool);

$('cutSpace').onclick = () => setCutSpace(cutSpaceMode === 'local' ? 'world' : 'local');
