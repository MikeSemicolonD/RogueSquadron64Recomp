'use strict';

// Cutscene structure: actors, camera entries and length, and the events panel with its audio events.
// ---- Structure: actors (models from the cutscene asset table, or player crafts), camera entries and length ----
// Only names the game can load: table entries with an asset path, and player crafts by their pl_crafts/ name. The table's own craft
// entries (awing, xwing, ...) have no path; an actor named after one crashes the game at load (tested in-game).
const cutModelNames = () => [...new Set([
  ...[...Array(32).keys()].filter((i) => cutStr(CUT_ASSETS + i * 0x5c, 32)).map((i) => cutStr(CUT_ASSETS + i * 0x5c + 0x20, 16)).filter(Boolean),
  ...CUT_CRAFTS,
  ...(cutPathModels ?? []).map((m) => m.name)
])];

// Any other shipped model by asset path: a name missing from the table makes spawnCutsceneObjectsFromList load that path and find the
// mesh by the text after the last '/'. A model whose object name differs from its file becomes 'dir/<object>', a mod-added copy (.from).
let cutPathModels = null;

async function cutScanPathModels() {
  if (cutPathModels)
    return;

  const table = new Set(cutModelNames());
  const out = [];

  for (const k of [...rom.assets.keys()].sort())
  {
    const m = k.match(/^data\/(imp_stuff|reb_stuff|gnrc_stuff)\/([^/]+)_HOB$/);

    if (!m)
      continue;

    let obj = '';

    try {
      obj = parseHOB(await rom.read(k)).objects[0]?.name ?? '';
    } catch {
      continue;
    }

    if (!obj || obj !== obj.toLowerCase() || table.has(obj) || obj.length > 15)
      continue;

    if (obj === m[2])
      out.push({ name: `${m[1]}/${obj}` });
    else if (!rom.assets.has(`data/${m[1]}/${obj}_HOB`))
      out.push({ name: `${m[1]}/${obj}`, from: `${m[1]}/${m[2]}` });
  }

  cutPathModels = out;
}

// The model an asset-path actor shows: its own file, or the file a derived name is copied from.
function cutPathModelId(name)
{
  const n = name.replace(/_\d+$/, '');

  if (!n.includes('/') || n.startsWith('pl_crafts/'))
    return null;

  const id = 'data/' + ((cutPathModels ?? []).find((m) => m.name === n)?.from ?? n);

  return rom.assets.has(id + '_HOB') ? id : null;
}

// The .from files a mod needs for the derived path models its cutscenes name.
async function cutDerivedModelFiles(paths = dirty)
{
  const from = new Map((cutPathModels ?? []).filter((m) => m.from).map((m) => [m.name, m.from]));
  const files = new Map();

  for (const p of paths) {
    if (!p.startsWith('data/cuts/'))
      continue;

    for (const a of parseCutscene(await rom.read(p)).actors)
    {
      const src = from.get(a.name.replace(/_\d+$/, ''));

      if (!src)
        continue;

      for (const ext of ['_HOB', '_HMT'])
        if (rom.assets.has(`data/${src}${ext}`))
          files.set(`assets/${a.name.replace(/_\d+$/, '')}${ext}.from`, `${src}${ext}\n`);
    }
  }

  return [...files].map(([name, text]) => ({ name, data: new TextEncoder().encode(text) }));
}

function fillCutStruct()
{
  const f = cut?.file;

  if (!f)
    return;

  if ($('cutAddActor').options.length < 2)
    for (const n of cutModelNames().sort((a, b) => cutActorLabel(a).localeCompare(cutActorLabel(b))))
    {
      $('cutAddActor').append(new Option(cutActorLabel(n), n));
      $('cutModel').append(new Option(cutActorLabel(n), n));
    }

  const a = cutTrack?.actor != null ? f.actors[cutTrack.actor] : null;

  $('insTrack').hidden = !cutTrack;
  syncCutTools();
  $('insTrackName').textContent = a ? cutActorTitle(f.actors, cutTrack.actor) : (cutTrack?.holder ? `Level object: ${cutTrack.holder.userData.placedItem.name || cutTrack.holder.userData.source.name}` : (cutTrack ? `Camera ${cutTrack.cam}` : ''));
  $('insModel').hidden = $('cutDelActor').hidden = !a;
  $('cutDelCam').hidden = cutTrack?.cam == null;
  fillCutMode();
  $('cutModel').value = a ? (cutModelNames().find((n) => cutBase(n) === cutBase(a.name)) ?? '') : '';
  $('cutDelCam').disabled = f.cameras.filter(Boolean).length < 2;
  $('cutLength').value = +f.length.toFixed(2);
}

// Bounding radius (root units) of an actor model at its table scale, found the way showCutscene loads it; null when it has no model.
async function cutModelRadius(name)
{
  const base = cutBase(name);
  const asset = cutAsset(base);
  const tabled = asset.path && 'data/' + asset.path;
  const id = cutPathModelId(name) ?? (tabled && rom.assets.has(tabled + '_HOB') ? tabled : (await buildObjectIndex()).get(base));

  if (!id)
    return null;

  const m = await loadModel(id);
  const mesh = buildObject(m.hob.objects.find((o) => o.name === base) ?? m.hob.objects[0], m, id, { tris: 0, verts: 0, parts: 0 });

  mesh.scale.setScalar(HOB_TO_WORLD * (asset.scale || 1));

  // Only what is drawn: the group also holds hidden LODs and parts.
  const box = new THREE.Box3();

  mesh.updateMatrixWorld(true);
  mesh.traverseVisible((o) => o.isMesh && box.expandByObject(o));

  return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere()).radius;
}

// The scale channel the stock cutscenes give a model most often (player crafts 0.056, atpt_imp 0.24, ...); the default 1 / 0.2222
// (model scale 1) is ~70x a stock X-wing. Models no stock cutscene uses get the craft or level-object value.
let cutStockScales = null;

async function cutStockScale(name)
{
  if (!cutStockScales)
  {
    const counts = new Map();

    for (const p of [...rom.assets.keys()].filter((k) => k.startsWith('data/cuts/id')))
    {
      for (const a of parseCutscene(await rom.read(p)).actors) {
        if (!a.model)
          continue;

        const v = +(a.animated ? a.ch[3][0] : a.value[3]).toFixed(4);
        const m = counts.get(cutBase(a.name)) ?? new Map();

        counts.set(cutBase(a.name), m.set(v, (m.get(v) ?? 0) + 1));
      }
    }

    cutStockScales = new Map([...counts].map(([k, m]) => [k, [...m].sort((x, y) => y[1] - x[1])[0][0]]));
  }

  return cutStockScales.get(cutBase(name)) ?? (name.startsWith('pl_crafts/') ? 0.0562 : 0.24);
}

$('cutAddActor').onchange = () => {
  const name = $('cutAddActor').value;

  $('cutAddActor').value = '';
  cutAddActorNamed(name);
};

// The actor name a model list row (asset id without _HOB, and object index for a package) adds as: the asset table's or a stock craft's
// name, else the asset path; null when cutscenes can't load it.
async function cutActorNameFor(id)
{
  await cutScanPathModels();

  const names = cutModelNames();
  const rel = id.replace(/^data\//, '');

  return names.find((n) => n === rel) ?? names.find((n) => n === rel.split('/').pop()) ?? null;
}

async function cutAddActorNamed(name)
{
  if (!name || !cut?.file)
    return;

  const scale = await cutStockScale(name);

  // Starts where the first actor is at the playhead (its keys are in its parent's space; a root actor's are the scene's).
  const t = cut.t;
  const root = cut.file.actors.findIndex((x) => x.parent < 0 && x.model);

  // With no actor to start from, it goes in front of the camera (which shares the root actors' parent and looks down its +Z, CAM_FLIP),
  // far enough that its bounding sphere fills about a third of the picture height.
  const inFront = async () => {
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const r = ((await cutModelRadius(name)) ?? 4) * scale * 0.2222;

    cut.camNode.matrix.decompose(p, q, new THREE.Vector3());

    const d = Math.max(1, (r * 3) / (Math.tan(THREE.MathUtils.degToRad(cut.fov || 50) / 2) * cutBandK()));

    return p.add(new THREE.Vector3(0, 0, d).applyQuaternion(q)).multiplyScalar(4).toArray();
  };

  const at = root >= 0 ? cutTrackValues(cut.file, { actor: root }, t).slice(0, 3) : (cut.camNode ? await inFront() : [0, 0, 0]);
  let i = -1;

  const ok = await editCutFile('Add actor ' + name, (f) => {
    i = cutAddActor(f, name, -1, scale);
    at.forEach((v, k) => [0, 1].forEach((tt) => cutSetKey(f, { actor: i, ch: k }, tt, v)));
  });

  if (ok)
    setCutTrack({ actor: i });
}

$('cutModel').onchange = async () => {
  const i = cutTrack?.actor;
  const name = $('cutModel').value;

  if (i == null || !name)
    return;

  const suffix = cut.file.actors[i].name.match(/_\d+$/)?.[0] ?? '';

  await editCutFile('Change model', (f) => cutSetActorName(f, i, name + suffix));
  fillCutStruct();
};

$('cutDelActor').onclick = async () => {
  const i = cutTrack?.actor;
  const f = cut?.file;

  if (i == null || !f)
    return;

  // The ending ceremony's code names the medal by its index (0x1B, processCutsceneActions), so nothing before it may shift.
  if (lastCutPath?.endsWith('id3_special') && i <= 0x1b)
  {
    $('cutStatus').textContent = 'The medal ceremony finds the medal by its actor number (27): actors up to it cannot be removed';

    return;
  }

  // The actor, its children and the events naming any of them all go.
  const gone = new Set([i]);

  for (let grew = true; grew;)
  {
    grew = false;
    f.actors.forEach((a, k) => !gone.has(k) && gone.has(a.parent) && (grew = gone.add(k)));
  }

  const uses = f.events.filter((e) => CUT_ACTOR_EVENTS.has(e.type) && gone.has(e.type === 11 ? e.p[0] & 0xffff : e.p[0])).length;
  const kids = gone.size - 1;
  const also = [kids && `${kids} child actor${kids > 1 ? 's' : ''}`, uses && `${uses} event${uses > 1 ? 's' : ''}`].filter(Boolean).join(' and ');

  if (also && !confirm(`Removing ${cutActorTitle(f.actors, i)} also removes ${also}.`))
    return;

  setCutTrack(null);
  await cutAuthEdit('Remove actor', (doc) => authoringDropActors(doc, gone), (f) => cutRemoveActor(f, i));
};

$('cutBlank').onclick = async () => {
  if (!cut?.file)
    return;

  // The ending ceremony's code finds the medal by its actor number, so it cannot lose its actors.
  if (lastCutPath?.endsWith('id3_special'))
  {
    $('cutStatus').textContent = 'The medal ceremony needs its medal actor (27): it cannot start from blank';

    return;
  }

  setCutTrack(null);
  await editCutFile('Start from blank', (f) => cutBlank(f, f.length), (doc) => (doc.tracks = {}));
};

$('cutDelCam').onclick = async () => {
  const k = cutTrack?.cam;

  if (k == null)
    return;

  setCutTrack(null);
  await cutAuthEdit('Remove camera', (doc) => delete doc.tracks['cam:' + k], (f) => cutRemoveCamera(f, k));
};

$('cutLength').onchange = async () => {
  const s = +$('cutLength').value;

  if (!(s > 0) || !cut?.file || Math.abs(s - cut.file.length) < 1e-3)
    return;

  // Snapshots, modes and shots keep their seconds; ones past the new end go.
  const old = cut.file.length;

  await cutAuthEdit('Length', (doc, f) => {
    for (const tr of Object.values(doc.tracks))
    {
      if (tr.snaps)
        tr.snaps = cutRetimeSnaps(tr.snaps, old, s);

      if (tr.modes)
        tr.modes = tr.modes.map((m) => ({ ...m, t0: (m.t0 * old) / s, t1: Math.min(1, (m.t1 * old) / s) })).filter((m) => m.t0 < 1);

      if (tr.shots)
        tr.shots = cutRetimeSnaps(tr.shots, old, s);
    }

    // Rounded to frames, a mode span can miss its cut by one; snap each to its shot.
    cutSyncModeSpans(doc, f);
  }, (f) => cutSetLength(f, s));
};

$('cutTrack').onchange = () => {
  const v = $('cutTrack').value;

  if (cut?.crawl)
  {
    crawlSel = v ? { camera: true } : null;

    // As a cutscene camera: its gizmo cannot be seen through the camera it moves.
    if (v)
      $('cutCam').checked = false;

    crawlAttach();

    return crawlInspectorSync();
  }

  setCutTrack(!v ? null : (v.startsWith('cam:') ? { cam: +v.slice(4) } : { actor: +v.slice(4) }));
};

$('cutEdit').onclick = () => {
  cutEditing = !cutEditing;
  syncCutEditUi();

  if (cut?.crawl)
    showCrawl(cut.crawl.which, { t: cut.t, playing: cut.playing });
  else if (cut)
    buildCutTimeline(cut.data);
};

// Add: a new event of the picked kind at the playhead, its parameters copied from the nearest one of that kind in the file (or zeros).
$('cutAddKind').onchange = async () => {
  const type = +$('cutAddKind').value;

  $('cutAddKind').value = '';

  if (cut?.file && !Number.isNaN(type))
    await cutAddEventAt(type, Math.round(cut.t * cut.file.frames));
};

addEventListener('keydown', async (e) => {
  if (!DELETE_KEYS.has(e.key) || !cutEditing || !cut?.file || e.target.closest?.('input,select,textarea'))
    return;

  if (cutSelAuth)
    return cutDeleteAuth(cutSelAuth);

  const i = cutSelEvent;

  if (i == null)
    return;

  if (cutBakedEvents(cut.file, cutAuth).includes(cut.file.events[i]))
    return void ($('cutStatus').textContent = 'Set by a Shoot at or camera mode clip: change that clip');

  selectCutEvent(null);
  await editCutFile('Delete ' + (TL_KIND[cut.file.events[i]?.type] ?? 'event'), (f) => cutRemoveEvent(f, i));
});

let cutSelSig = null;

// The selected event's panel: its time and parameters, with pickers where a parameter names something (voice line, song, actor, camera).
let cutSelEvent = null;

// The picked Shoot at or camera mode clip ({ key, list, j } in the sidecar): Delete removes it.
let cutSelAuth = null;

function selectCutEvent(i)
{
  cutSelEvent = i;
  cutSelAuth = null;

  const ev = i != null && cut?.file?.events[i];

  cutSelSig = ev ? { type: ev.type, p: ev.p.join(), frame: ev.frame } : null;

  if (i != null)
    cutSelKey = null;

  const tl = $('cutTimeline');

  tl.querySelectorAll('.tlClip.sel').forEach((x) => x.classList.remove('sel'));

  const k = i == null || !cut?.clips ? -1 : cut.clips.findIndex((c) => c.event && cut.file.events.indexOf(c.event) === i);

  if (k >= 0)
    tl.querySelector(`.tlClip[data-clip="${k}"]`)?.classList.add('sel');

  fillCutEvPanel();
}

function cutParamPicker(e, k)
{
  const f = cut.file;
  const opts = (list) => list.map(([v, l]) => `<option value="${v}"${v === e.p[k] ? ' selected' : ''}>${esc(l)}</option>`).join('');

  // Only what plays: voice ids with a recording (cutVoiceIds) and cues whose song exists, plus whatever the event holds now.
  if (k === 0 && e.type === 0)
    return opts([...new Set([e.p[0], ...cutVoiceIds()])].sort((a, b) => a - b).map((v) => [
      v,
      `${v} ${voiceOptionText(v, audioBank?.voiceMap ?? [])}`.slice(0, 70)
    ]));

  if (k === 0 && e.type === 1)
    return opts([...Array(64).keys()]
      .map((n) => [n, audioBank?.music.find((m) => m.index === cutSong({ p: [n] }))?.name ?? (n === e.p[0] ? `cue ${n} (no song)` : null)])
      .filter(([, name]) => name));

  if (k === 0 && e.type === 3)
    return opts([...Array(CUT_SFX_COUNT).keys()].map((n) => [n, cutSfxLabel(n)]));

  if (k === 0 && CUT_ACTOR_EVENTS.has(e.type) && e.type !== 11)
    return opts(f.actors.map((a, n) => [n, cutActorTitle(f.actors, n)]));

  if (k === 0 && e.type === 4)
    return opts(f.cameras.map((c, n) => c && [n, `Camera ${n}`]).filter(Boolean));

  if (k === 1 && e.type === 24)
    return opts([[0xff, 'Keep'], [0, 'Auto'], ...FOG_REACH.map(([id, text]) => [FOG_REACHES.indexOf(id), text])]);

  return null;
}

function fillCutEvPanel()
{
  const p = $('cutEvPanel');
  const e = cutSelEvent != null && cut?.file?.events[cutSelEvent];

  p.hidden = !cutEditing || !e;

  if (p.hidden)
    return void (cutEditing && cutSelKey != null && fillCutKeyPanel());

  const info = cutEventInfo(e, cut.file);

  if (!cut.seq && cutBakedEvents(cut.file, cutAuth).includes(e))
  {
    p.innerHTML = `<b>${esc(info?.[2] ?? 'Event type ' + e.type)}</b><label>From <input disabled value="a Shoot at or camera mode clip"></label>`;

    return;
  }

  if (cut.seq)
  {
    if (e.type === 4)
      return fillSeqShotPanel(p, e.p[0]);

    p.innerHTML = `<b>${esc(info?.[2] ?? 'Event type ' + e.type)}</b><label>From <input disabled value="the level script / paths"></label>`;

    return;
  }

  p.innerHTML = `<b>${esc(info?.[2] ?? 'Event type ' + e.type)}</b> <label>Time (s) <input type="number" step="0.05" data-k="t" value="${(e.frame / cut.file.fps).toFixed(2)}"></label>`
    + e.p.map((v, k) => {
      // A parameter the event does not read is left out unless it holds something (then it shows by its slot number).
      const name = CUT_PARAM_NAMES[e.type]?.[k];

      if (!name && !v)
        return '';

      const [label, tip] = name ?? [`p${k}`, 'Not read by this event (as far as is traced)'];
      const pick = cutParamPicker(e, k);
      const byteDefault = CUT_BYTE_PARAMS[`${e.type}:${k}`];

      if (byteDefault)
        return `<label title="${esc(tip)}">${esc(label)} <input type="number" min="1" max="127" data-k="${k}" data-byte="1" value="${(v & 0xff) || byteDefault}"></label>`;

      // A fog event's colour: until one is picked it keeps the fog's (0xFF000000), shown as the level's.
      if (e.type === 24 && k === 0)
      {
        const rgb = v === 0xff000000 && levelFog ? levelFog.color.getHex() : v & 0xffffff;

        return `<label title="${esc(tip)}">${esc(label)} <input type="color" data-k="0" data-rgb="1" value="#${rgb.toString(16).padStart(6, '0')}"></label>`;
      }

      const offset = CUT_PARAM_OFFSETS[`${e.type}:${k}`];

      if (offset)
        return `<label title="${esc(tip)}">${esc(label)} <input type="number" min="${-offset}" data-k="${k}" data-offset="${offset}" value="${v - offset}"></label>`;

      return `<label title="${esc(tip)}">${esc(label)} ${pick ? `<select data-k="${k}">${pick}</select>` : `<input type="number" data-k="${k}" value="${v}">`}</label>`;
    }).join('') + `<button data-icon="delete" title="Delete this event (Delete key)" id="cutEvDel"></button>`;
  setEditIcon($('cutEvDel'), 'delete');
  $('cutEvDel').onclick = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));

  if (e.type === 0 || e.type === 1 || e.type === 3)
    p.querySelector('select[data-k="0"]')?.after(iconButton('play', 'Play', () => cutListen(e.type, e.p[0])));

  for (const inp of p.querySelectorAll('[data-k]'))
    inp.onchange = async () => {
      const i = cutSelEvent;
      const k = inp.dataset.k;
      const v = inp.dataset.rgb ? parseInt(inp.value.slice(1), 16) : +inp.value;

      if (Number.isNaN(v))
        return;

      await editCutFile('Edit event', (f) => {
        if (k === 't')
          cutSelEvent = cutMoveEvent(f, i, v * f.fps);
        else if (inp.dataset.byte)
          f.events[i].p[+k] = ((f.events[i].p[+k] & ~0xff) | Math.max(1, Math.min(127, Math.round(v)))) >>> 0;
        else
          f.events[i].p[+k] = Math.max(0, v + (+inp.dataset.offset || 0)) >>> 0;

        // A draw range's flying high never sits under its flying low: set lower it stops there, and a raised low takes it along.
        if (f.events[i].type === 17)
          f.events[i].p[1] = Math.max(f.events[i].p[0], f.events[i].p[1]);
      });

      selectCutEvent(cutSelEvent);
    };

  if (e.type === 17)
    p.querySelector('[data-k="1"]').min = e.p[0];

  // Number fields also change by dragging up and down, saved as one undo step on release.
  for (const inp of p.querySelectorAll('input[type=number][data-k]'))
  {
    const time = inp.dataset.k === 't';
    const fit = (v) => (time ? Math.max(0, v).toFixed(2) : THREE.MathUtils.clamp(Math.round(v), +inp.min || 0, +inp.max || Infinity));

    dragNumber(inp, time ? 0.02 : 0.2, (v) => (inp.value = fit(v)), () => inp.onchange());
  }
}

// The Audio lane's add menu: every song cue (type 1, the cue table at CUT_SONGS), voice line (type 0) and cutscene sound (type 3, the
// 102-entry table at CUT_SFX), searchable; a pick adds it at the clicked frame with the parameters of the nearest event of its kind.
const CUT_SFX_COUNT = 102;

// Cutscene sound table entry n: its sound's name.
function cutSfxLabel(n)
{
  const id = (romBytes[CUT_SFX + n * 2] << 8) | romBytes[CUT_SFX + n * 2 + 1];

  return `${n} ${audioBank?.sfx.find((r) => r.index === id)?.label ?? 'sfx ' + hex(id)}`;
}

// One event at a frame, with the parameters of the nearest event of its kind (or zeros), then set(p).
async function cutAddEventAt(type, frame, set = () => {})
{
  const like = cut.file.events.filter((e) => e.type === type).sort((a, b) => Math.abs(a.frame - frame) - Math.abs(b.frame - frame))[0];
  const p = [...(like?.p ?? cutNewParams(type))];
  let at = -1;

  set(p);

  if (await editCutFile('Add ' + (TL_KIND[type] ?? 'event'), (f) => (at = cutAddEvent(f, { type, frame, p }))))
    selectCutEvent(at);
}

const cutAddAudioEvent = (type, p0, frame) => cutAddEventAt(type, frame, (p) => (p[0] = p0));

// The event an Audio list row adds as, [type, p0]: a song cue, a voice line or a cutscene sound; null when cutscenes have no slot for it
// (a sound outside the 102-entry table, a sample).
function cutAudioEventFor(r)
{
  const find = (n, ok) => [...Array(n).keys()].find(ok);
  const k = r.kind === 'music' ? find(64, (n) => cutSong({ p: [n] }) === r.index)
    : (r.kind === 'sfx' ? find(CUT_SFX_COUNT, (n) => ((romBytes[CUT_SFX + n * 2] << 8) | romBytes[CUT_SFX + n * 2 + 1]) === r.index)
    : (r.kind === 'voice' || r.kind === 'group' ? r.voiceIds?.[0] : undefined));

  return k == null ? null : [{ music: 1, sfx: 3, voice: 0, group: 0 }[r.kind], k];
}

let cutAudioTab = 'music';

// Plays what an audio event's first parameter names (type 0 a voice line, 1 a music cue, 3 a cutscene sound slot, null an sfx id), or stops
// what is playing.
function cutListen(type, p0)
{

  if (player)
    return stopAudio();

  if (type === 0)
    return playVoice(p0);

  if (type === 1)
    return playSong(cutSong({ p: [p0] }));

  const sfx = type === 3 ? (romBytes[CUT_SFX + p0 * 2] << 8) | romBytes[CUT_SFX + p0 * 2 + 1] : p0;
  const row = audioBank?.sfx.find((r) => r.index === sfx);

  if (row)
    playRow(row);
}

function cutAudioMenu(x, y, frame)
{
  document.getElementById('cutAudioMenu')?.remove();

  const m = elem('div', { id: 'cutAudioMenu', className: 'panel' });
  const list = elem('div', { className: 'cutAudioList' });
  const search = elem('input', { type: 'search', placeholder: 'Search' });

  // Sounds outside the cutscene table still show, greyed (type null), so a search for one says why it can't be added.
  const table = new Set([...Array(CUT_SFX_COUNT).keys()].map((n) => (romBytes[CUT_SFX + n * 2] << 8) | romBytes[CUT_SFX + n * 2 + 1]));

  const choices = {
    music: [...Array(64).keys()].map((n) => [1, n, audioBank?.music.find((r) => r.index === cutSong({ p: [n] }))?.name ?? `cue ${n}`]),
    voice: Array.from(audioBank?.voiceMap ?? [], (_, v) => [0, v, `${v} ${voiceLine(v) ?? ''}`]).filter(([, , l]) => l.trim().includes(' ')),
    sound: [
      ...[...Array(CUT_SFX_COUNT).keys()].map((n) => [3, n, cutSfxLabel(n)]),
      ...(audioBank?.sfx ?? []).filter((r) => !table.has(r.index)).map((r) => [null, r.index, r.label ?? 'sfx ' + hex(r.index)])
    ],
  };

  const tabs = elem('div', { className: 'cutAudioTabs' });
  const close = () => m.remove();

  const fill = () => {
    const q = search.value.trim().toLowerCase();

    for (const b of tabs.children)
      b.classList.toggle('on', b.dataset.tab === cutAudioTab);

    list.replaceChildren(...choices[cutAudioTab].filter(([, , l]) => !q || l.toLowerCase().includes(q)).map(([type, p0, label]) => {
      const b = elem('button', { textContent: label, title: `Add at ${(frame / cut.file.fps).toFixed(2)} s` });

      const listen = iconButton('play', 'Play', () => cutListen(type, p0));

      if (type == null)
        return elem('div', { className: 'cutAudioRow' }, listen, Object.assign(b, { disabled: true, title: 'Cutscenes can only play the 102 cutscene sounds' }));

      b.onclick = () => {
        close();
        cutAddAudioEvent(type, p0, frame);
      };

      return elem('div', { className: 'cutAudioRow' }, listen, b);
    }));
  };

  for (const [tab, label] of [['music', 'Music'], ['voice', 'Voice lines'], ['sound', 'Sound effects']])
  {
    const b = elem('button', { textContent: label });

    b.dataset.tab = tab;

    b.onclick = () => {
      cutAudioTab = tab;
      fill();
      search.focus();
    };

    tabs.append(b);
  }

  search.oninput = fill;
  m.append(elem('b', { textContent: `Add at ${(frame / cut.file.fps).toFixed(2)} s` }), tabs, search, list);
  document.body.append(m);
  fill();
  Object.assign(m.style, { left: `${Math.min(x, innerWidth - m.offsetWidth - 8)}px`, top: `${Math.min(y, innerHeight - m.offsetHeight - 8)}px` });
  search.focus();

  // Closes on Escape or a press anywhere outside it.
  const away = (e) => {
    if (e.type === 'keydown' ? e.key === 'Escape' : !m.contains(e.target))
    {
      close();
      removeEventListener('pointerdown', away, true);
      removeEventListener('keydown', away, true);
    }
  };

  addEventListener('pointerdown', away, true);
  addEventListener('keydown', away, true);
}
