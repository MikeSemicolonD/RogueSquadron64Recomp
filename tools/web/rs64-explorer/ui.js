'use strict';

// ---------- UI wiring ----------
$('themeBtn').onclick = () => {
  const now = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

  document.documentElement.dataset.theme = now === 'light' ? 'dark' : 'light';
  store('rs64.theme', document.documentElement.dataset.theme);
  syncThemeBg();
};

$('romfile').onchange =(e) => e.target.files[0] && openFile(e.target.files[0]);
const drop = $('drop');

// The drop box doubles as a button for the file dialog.
const dropBox = drop.querySelector('.box');
dropBox.onclick = () => $('romfile').click();
dropBox.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), $('romfile').click());

idbKv('readonly', (s) => s.get('lastRom')).then((file) => {
  if (!file)
    return;

  $('lastRom').hidden = false;
  $('lastRom').title = file.name;

  $('lastRom').onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openFile(file);
  };
}).catch(() => {});

addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));

addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');

  if (e.dataTransfer.files[0])
    openFile(e.dataTransfer.files[0]);
});

$('filter').oninput = () => {
  $('filterClear').hidden = !$('filter').value;
  renderList();
};

$('filterClear').onclick = () => {
  $('filter').value = '';
  $('filter').oninput();

  // Keep the current model/level in view in the full list.
  $('list').querySelector('.row.sel')?.scrollIntoView({ block: 'center' });
  $('filter').focus();
};

const setMode = (m) => {
  if (mode === 'levels' && m !== 'levels')
    rememberLevel();

  mode = m;
  store('rs64.tab', m);

  for (const [id, k] of [
    ['tabModels', 'models'],
    ['tabLevels', 'levels'],
    ['tabEffects', 'effects'],
    ['tabAudio', 'audio'],
    ['tabFonts', 'fonts'],
    ['tabMenus', 'menus']
  ])
    $(id).classList.toggle('on', k === m);

  // Over a cutscene being edited the Audio list leaves it on screen, so a row can be dragged onto its Audio lane; picking a row opens the player.
  const overCut = m === 'audio' && cutEditing && !!cut?.file;

  document.body.classList.toggle('audio', m === 'audio' && !overCut);
  document.body.classList.toggle('fonts', m === 'fonts' || m === 'menus');
  $('audioPanel').hidden = m !== 'audio' || overCut || !audioSel || !!musicSel;
  $('musicPanel').hidden = m !== 'audio' || overCut || !musicSel;
  $('fontPanel').hidden = m !== 'fonts' || !fontSel;
  $('menuPanel').hidden = m !== 'menus' || !menuSel;

  if (m !== 'audio')
    stopAudio();

  // lights.js loads after this script.
  if (typeof lightsPanel === 'function')
    lightsPanel();

  syncBackButton();
  renderList();

  // After a ROM load, the tab opens on the item last opened there (its place in the list), quietly on the Audio tab.
  const back = restoreRow?.mode === m ? $('list').querySelectorAll('.row')[restoreRow.index] : null;

  if (restoreRow?.mode === m)
    restoreRow = null;

  if (back)
  {
    audioQuiet = true;
    back.click();

    return;
  }

  // These tabs open on their first item instead of an empty page, or (Levels) the model or effect left on screen.
  const audioFirst = m === 'audio' && !overCut && !audioSel && !musicSel;

  if (audioFirst || (m === 'fonts' && !fontSel) || (m === 'menus' && !menuSel) || (m === 'levels' && !selectedLevel && !cut))
  {
    audioQuiet = audioFirst;
    $('list').querySelector('.row')?.click();
  }
};

// The item to reopen on a tab after the next ROM load ({ mode, index }), and each tab's last opened item by its place in the
// unfiltered list (a filtered list numbers its rows differently).
let restoreRow = null;

// Read before the row's own click, which rebuilds the list.
$('list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  const index = [...$('list').querySelectorAll('.row')].indexOf(row);

  if (index >= 0 && !$('filter').value)
    store('rs64.item.' + mode, index);
}, true);

$('tabFonts').onclick = () => setMode('fonts');

$('tabMenus').onclick = () => {
  menuRefreshPages().then(() => setMode('menus'));

  if (window.showDirectoryPicker)
    loadRuleExt(false);
};

$('tabAudio').onclick = () => setMode('audio');
$('audCat').onchange = $('audLevel').onchange = renderList;
$('viewOrtho').onclick = () => root && !cut && setOrtho(!orthoView);
$('tabModels').onclick = () => setMode('models');
$('tabLevels').onclick = () => (backTo ? returnToLevel() : setMode('levels'));
$('tabEffects').onclick = () => setMode('effects');

// Opening the game's link counts as leaving the page, though it does not.
let startingGame = false;

addEventListener('beforeunload', (e) => unsavedEdits() && !startingGame && e.preventDefault());
$('optFxFps').oninput = () => ($('fxFpsVal').textContent = $('optFxFps').value);
$('optFxAdd').onchange = refresh;

$('optFxBg').oninput = () => {
  fxBg.set($('optFxBg').value);

  if (selectedEffect)
    scene.background = fxBg;
};

$('optFxSize').oninput = () => ($('fxSizeVal').textContent = $('optFxSize').value);
$('optFxSize').onchange = refresh;
$('optFxCraft').onchange = refresh;
$('optFxSpeed').oninput = () => ($('fxSpeedVal').textContent = $('optFxSpeed').value + 'x');
$('optFxMode').onchange = refresh;

// New odds apply from the next take.
// The rolls happen at spawn, so a new chance restarts the take.
$('optChunkPct').oninput = () => ($('chunkPctVal').textContent = $('optChunkPct').value);
$('optPlumePct').oninput = () => ($('plumePctVal').textContent = $('optPlumePct').value);
$('optChunkPct').onchange = $('optPlumePct').onchange = () => effect && timelineStart(effect);

$('fxPlay').onclick = () => {
  if (!effect?.step)
    return;

  // Play at the end of a finished take starts it over.
  if (!TL.playing && TL.time >= TL.dur)
    seekTimeline(0);

  TL.playing = !TL.playing;
  syncTimeline();
};

$('fxStop').onclick = () => {
  if (!effect?.step)
    return;

  TL.playing = false;
  seekTimeline(0);
};

$('fxTime').oninput = () => {
  if (!effect?.step)
    return;

  TL.playing = false;
  seekTimeline(+$('fxTime').value);
};

$('optFxBurst').oninput = () => ($('fxBurstVal').textContent = $('optFxBurst').value);

$('optLod').oninput = () => {
  $('lodVal').textContent = lodLevel();
  refresh();
};

$('optTerrainLod').oninput = () => {
  $('terrainLodVal').textContent = $('optTerrainLod').value;

  if (selectedLevel)
    refresh();
};

// A level is worth coming back to while its editor is open or it has unexported edits.
function levelBeingEdited(dir)
{
  const folder = dir.split('/').pop();

  return !!editMode || cutEditing || modDirty().some((p) => p.startsWith(dir + '/') || p.includes(`/${folder}/`) || p.includes(`/${folder}_`));
}

// Leaving a level keeps a way back to it as it was left. always: the right-click card's Open in model view, on any level.
function rememberLevel(always = false)
{
  const dir = cut ? cutLevel : selected;

  if (backTo || !selectedLevel || !dir || (!always && !levelBeingEdited(dir)))
    return;

  backTo = {
    level: dir,
    cut: selected.startsWith('cut:') ? selected.slice(4) : null,
    view: getView(),
    ...editorState()
  };

  const folder = dir.split('/').pop();

  $('btnBack').textContent = '← Back to ' + (modLevelOf(dir)?.title ?? lvName(folder));
  syncBackButton();
}

// The way back shows only once something else has replaced the level on screen.
function syncBackButton()
{
  const covered = document.body.classList.contains('audio') || document.body.classList.contains('fonts');

  $('btnBack').hidden = !backTo || (!covered && selected === (backTo.cut ? 'cut:' + backTo.cut : backTo.level));
}

async function returnToLevel()
{
  const b = backTo;

  backTo = null;
  $('btnBack').hidden = true;
  setMode('levels');

  if (selected !== (b.cut ? 'cut:' + b.cut : b.level))
    await (b.cut ? showCutscene(b.cut) : showLevel(b.level, true));

  if (b.cut)
    return;

  setView(b.view);
  restoreEditor(b);
}

// The level editor as it is: edit mode, selected object, which list shows and the open level event window.
function editorState()
{
  return {
    editMode,
    item: sel && { type: sel.it.type, index: sel.it.index },
    levelEvents: levelEventsOn,
    events: !$('rulesPanel').hidden && rulesPanelFocus ? {
      ...rulesPanelFocus,
      it: rulesPanelFocus.it && { type: rulesPanelFocus.it.type, index: rulesPanelFocus.it.index }
    } : null
  };
}

// Puts editorState back on the level as loaded now; an object that is gone is skipped, and so is its window.
function restoreEditor(b)
{
  const find = (r) => r && editObjects().find(([, x]) => x.type === r.type && x.index === r.index && !x.pathEvent);

  if (b.editMode && editMode !== b.editMode)
    setEditMode(b.editMode);

  const again = find(b.item);

  if (again)
    select(again[0]);

  levelEventsOn = !!b.levelEvents;
  syncSelPanel();

  const owner = find(b.events?.it);

  if (b.events && (owner || !b.events.it))
    openRulesPanel({ ...b.events, it: owner?.[1] ?? null });
}

$('btnBack').onclick = returnToLevel;

$('optTex').onchange = () => {
  $('optFilter').disabled = !$('optTex').checked;
  applyMaterialOptions();
};

// Sampler settings don't reliably update on live WebGPU textures, so rebuild them.
$('optFilter').onchange = () => {
  clearCaches();
  refresh();
};

$('optWire').onchange = applyMaterialOptions;

$('optAnim').onchange = () => {
  animClock = 0;

  // Rebuilding restores the rest pose when going back to "None", and rebinds the chosen animation otherwise.
  refresh();
};

$('optAnimSpeed').oninput = () => ($('animSpeedVal').textContent = $('optAnimSpeed').value + 'x');
$('optSpeed').oninput = () => ($('speedVal').textContent = $('optSpeed').value);

// The ceremony's events and length depend on the tier, so a change rebuilds it.
$('optMedal').onchange = () => cut?.ceremony && reopenCutscene();
$('optCutCraft').onchange = () => cut && reopenCutscene();
$('optFoils').oninput = () => { $('foilsVal').textContent = Math.round(+$('optFoils').value * 100) + '%'; applyFoils(); };

$('optSpin').oninput = () => {
  const v = +$('optSpin').value;

  $('spinVal').textContent = v;
  spin = v;
};

// Item markers is the master switch for the legend's per-kind toggles: ticking shows every kind, unticking hides them all.
$('optMarkers').onchange = (e) => {
  const m = root && root.getObjectByName('markers');

  if (!m)
    return;

  for (const c of m.children) {
    const k = String(markerKind(c.userData.item));

    if (e.target.checked)
      hiddenTypes.delete(k);
    else
      hiddenTypes.add(k);
  }

  renderLegend(m);
};

$('optSky').onchange = (e) => {
  if (sky)
    sky.visible = e.target.checked;

  scene.background = e.target.checked && skyColor ? skyColor : bgColor;
};

// Lighting mode swaps material types, so rebuild; shadows only darken anything in dynamic mode.
$('optLight').onchange = () => {
  sun.shadow.intensity = gameLighting() ? 0 : 1;
  refresh();
};

$('optFog').onchange = () => {
  syncFogControls();
  applyFog();
};

$('optSpread').oninput = () => {
  $('spreadVal').textContent = $('optSpread').value;

  const m = root?.getObjectByName('markers');

  if (m)
    applySpread(m);
};

$('optFogDist').oninput = () => {
  $('fogVal').textContent = $('optFogDist').value + 'x';
  updateFog();
};

// The shown model's skeletal animations as clips: each track key is posed with poseNode (the viewer's own rule, pivots included) and
// split into position/quaternion/scale. Sprite-sheet animations have no node motion and are skipped.
function animClips()
{
  let rig = null;

  root.traverse((o) => (rig ??= o.userData.rig));

  if (!rig || $('animRow').hidden)
    return [];

  const tmp = new THREE.Object3D();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();

  // Wing sweeps: 17 keys over 1 s, posed by applyFoils on the real hinge nodes, then the slider pose is put back.
  const foilClips = !foils ? [] : ($('optAnim').found ?? []).filter((f) => f.foil).map((f) => {
    const times = [];
    const keys = { [foils.a]: [[], [], []], [foils.b]: [[], [], []] };

    for (let k = 0; k <= 16; k++) {
      applyFoils(f.foil[0] + (f.foil[1] - f.foil[0]) * (k / 16));
      times.push(k / 16);

      for (const i of [foils.a, foils.b]) {
        foils.rig.nodes[i].matrix.decompose(p, q, s);
        keys[i][0].push(...p.toArray());
        keys[i][1].push(...q.toArray());
        keys[i][2].push(...s.toArray());
      }
    }

    applyFoils();

    return new THREE.AnimationClip(f.name, 1, [foils.a, foils.b].flatMap((i) => {
      const id = foils.rig.nodes[i].uuid;

      return [
        new THREE.VectorKeyframeTrack(id + '.position', times, keys[i][0]),
        new THREE.QuaternionKeyframeTrack(id + '.quaternion', times, keys[i][1]),
        new THREE.VectorKeyframeTrack(id + '.scale', times, keys[i][2])
      ];
    }));
  });

  // Code-driven clips: 33 keys over the clip, posed on the real nodes, then those nodes go back to rest.
  const procClips = ($('optAnim').found ?? []).filter((f) => f.proc).map((f) => {
    const a = { proc: f.proc, rig, nodes: f.nodes };
    const idx = [...new Set(f.nodes.map(([i]) => i))];
    const times = [];
    const keys = new Map(idx.map((i) => [i, [[], [], []]]));

    for (let k = 0; k <= 32; k++) {
      poseProcAt(a, k / 32);
      times.push((k / 32) * f.proc[1]);

      for (const i of idx) {
        rig.nodes[i].matrix.decompose(p, q, s);
        keys.get(i)[0].push(...p.toArray());
        keys.get(i)[1].push(...q.toArray());
        keys.get(i)[2].push(...s.toArray());
      }
    }

    for (const i of idx)
      poseNode(rig.nodes[i], rig.src[i]);

    return new THREE.AnimationClip(f.name, f.proc[1], idx.flatMap((i) => {
      const id = rig.nodes[i].uuid;
      const [P, Q, S] = keys.get(i);

      return [
        new THREE.VectorKeyframeTrack(id + '.position', times, P),
        new THREE.QuaternionKeyframeTrack(id + '.quaternion', times, Q),
        new THREE.VectorKeyframeTrack(id + '.scale', times, S)
      ];
    }));
  });

  return foilClips.concat(procClips,($('optAnim').found ?? []).filter((f) => f.data && f.data.tracks.length === rig.nodes.length - 1).map((f) => {
    const seconds = (f.data.lengthMs || 2000) / 1000;
    const tracks = [];

    f.data.tracks.forEach((tr, i) => {
      const g = rig.nodes[i + 1];
      const n = rig.src[i + 1];

      if (!tr || !g || !tr.times.length)
        return;

      const times = [];
      const P = [];
      const Q = [];
      const S = [];

      tr.times.forEach((ph, k) => {
        // Keys must strictly increase; a repeated phase keeps the first key.
        if (times.length && ph * seconds <= times[times.length - 1])
          return;

        poseNode(tmp, n, tr.rot ? new THREE.Quaternion(...tr.rot[k]).normalize() : null, tr.pos ? new THREE.Vector3(...tr.pos[k]) : null);
        tmp.matrix.decompose(p, q, s);
        times.push(ph * seconds);
        P.push(...p.toArray());
        Q.push(...q.toArray());
        S.push(...s.toArray());
      });

      tracks.push(new THREE.VectorKeyframeTrack(g.uuid + '.position', times, P), new THREE.QuaternionKeyframeTrack(g.uuid + '.quaternion', times, Q), new THREE.VectorKeyframeTrack(g.uuid + '.scale', times, S));
    });

    return new THREE.AnimationClip(f.name, seconds, tracks);
  }));
}

$('btnExport').onclick = async () => {
  if (!root)
    return;

  const btn = $('btnExport');

  btn.disabled = true;

  try {
    const animations = animClips();

    // Clips are poses relative to the model, so it is written at its rest pose (hinged wings at 0 degrees: X-wing S-foils closed,
    // shuttle wings up), the pose an import bakes and the game's hardpoints and own wing turn assume.
    if (animations.length && foils)
      applyFoils(foils.kind === 'shuttle' ? 0 : 1);

    // glTF cannot animate a node stored as a matrix, so animated exports write each node's transform as TRS (rig nodes keep theirs in .matrix).
    if (animations.length)
      root.traverse((o) => !o.matrixAutoUpdate && o.matrix.decompose(o.position, o.quaternion, o.scale));

    const glb = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true, animations, trs: animations.length > 0 });

    if (animations.length && foils)
      applyFoils();

    saveBlob(new Blob([glb], { type: 'model/gltf-binary' }), selected.split('/').pop() + (selectedLevel ? '' : '_lod' + lodLevel()) + '.glb');
  } finally {
    btn.disabled = false;
  }
};

// ---- Mod edits ----
// Edited assets are changed in place in rom.read's cache; the originals are kept to diff against. Export writes one BPS patch per asset,
// which the game applies to the player's own copy at startup (<mod>/assets/<path>.bps, the path without "data/").
// edits keeps each touched asset's original; dirty is the ones that differ from it now (undo can bring one back to the original).
const edits = new Map();
const dirty = new Set();

const virtualAsset = (p) => p.startsWith('explorer/') || p.startsWith('mod/') || p.endsWith('_PAINT');

// A deleted mod level's files (its copies and its mod/assets/level/<folder>/ files): kept as edits so undo brings them back.
const deletedLevelFile = (p) => {
  const folder = /^mod\/assets\/level\/([^/]+)\//.exec(p)?.[1];

  return folder ? !rom.assets.has(`data/level/${folder}/dat`) : !virtualAsset(p) && !rom.assets.has(p);
};

// The edited game assets a mod exports (the explorer/ authoring sidecars stay in the project).
const modDirty = () => [...dirty].filter((p) => !p.startsWith('explorer/') && !deletedLevelFile(p));
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
let history = withContext(createHistory());

// Where an edit is made (the tab, what is open there and, on a level, the editor's state), kept on its undo step.
function withContext(h)
{
  h.context = () => ({ mode, selected, fontSel, menuSel, editor: selectedLevel && !String(selected).startsWith('cut:') ? editorState() : null });

  return h;
}

function updateModButton()
{
  const n = modDirty().length;

  $('btnMod').disabled = !n;
  $('btnPlay').disabled = !rom;
  $('btnModLabel').textContent = n ? `Export mod\n(${n} edited asset${n > 1 ? 's' : ''})` : 'Export mod';
  $('btnUndo').disabled = !history.at;
  $('btnRedo').disabled = history.at >= history.steps.length;
  $('btnUndo').title = history.at ? `Undo ${history.steps[history.at - 1].label} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
  $('btnRedo').title = history.at < history.steps.length ? `Redo ${history.steps[history.at].label} (Ctrl+Y or Ctrl+Shift+Z)` : 'Redo (Ctrl+Y or Ctrl+Shift+Z)';
}

function markDirty(path, now) {
  if (sameBytes(edits.get(path), now))
    dirty.delete(path);
  else
    dirty.add(path);
}

// change() edits the bytes in place, or returns a new array when the asset changes size. Every edit is one history commit; wrap a
// gesture that makes several in historyGroup so it undoes as one step.
async function editAsset(path, change, label)
{
  // A virtual asset (explorer/ authoring sidecars, mod/ files written raw at the mod root) starts out empty.
  const dv = virtualAsset(path) ? await rom.read(path).catch(() => new DataView(new ArrayBuffer(0))) : await rom.read(path);
  const bytes = u8(dv);

  if (!edits.has(path))
    edits.set(path, bytes.slice());

  const before = bytes.slice();
  const replaced = change(bytes);
  const now = replaced ?? bytes;

  if (replaced)
    rom.write(path, replaced);

  if (sameBytes(before, now))
    return;

  history.commit(path, before, now.slice(), label);
  markDirty(path, now);
  updateModButton();
}

// Text assets (camera_shots.txt, levels.json, rules.txt, the explorer's JSON sidecars) read as "" when missing.
const virtualText = async (path) => new TextDecoder().decode(await rom.read(path).then(u8, () => new Uint8Array(0)));
const editText = (path, text, label) => editAsset(path, () => new TextEncoder().encode(text), label);

// fallback() is the value for a missing or unreadable file.
async function readJson(path, fallback) {
  try {
    const text = await virtualText(path);

    return text ? JSON.parse(text) : fallback();
  } catch {
    return fallback();
  }
}

const writeJson = (path, value, label, indent) => editText(path, JSON.stringify(value, null, indent), label);

// Line height of a code box, in px (style.css .codeField).
const CODE_LINE = 18;

// A text box for the rules script. check(text) gives red marks ([{ from, to, reason }]), shown under the text with the reason at the caret
// below the box; complete(text, cursor) gives a list ({ from, to, items: [{ label, kind }] }) that opens under the caret. onChange(text)
// runs when the box loses focus (or on Enter in a one-line box), so saving never rebuilds the box under the typing.
function codeBox({ value = '', rows = 1, placeholder = '', title = '', check = () => [], complete = null, onChange })
{
  const one = rows === 1;
  const area = elem('textarea', { value, rows, placeholder, title, spellcheck: false, className: 'codeText' });
  const layer = elem('pre', { className: 'codeMarks' });
  const menu = elem('div', { className: 'codeMenu', hidden: true, role: 'listbox' });
  const note = elem('small', { className: 'codeNote' });
  const field = elem('div', { className: 'codeField' }, layer, area, menu);
  const wrap = elem('div', { className: 'codeBox' + (one ? ' one' : '') }, field, note);
  let marks = [];
  let open = null;
  let active = 0;
  let saved = value;

  area.setAttribute('wrap', 'off');
  area.setAttribute('aria-label', title || placeholder);

  const paint = () => {
    const text = area.value;
    const parts = [];
    let at = 0;

    marks = check(text).sort((a, b) => a.from - b.from);

    for (const m of marks)
    {
      const from = Math.max(m.from, at);
      const to = Math.min(Math.max(m.to, from), text.length);

      if (from > text.length)
        continue;

      parts.push(text.slice(at, from), elem('mark', { textContent: text.slice(from, to) || ' ' }));
      at = Math.max(at, to);
    }

    parts.push(text.slice(at), '\n');
    layer.replaceChildren(...parts);
    layer.scrollTop = area.scrollTop;
    layer.scrollLeft = area.scrollLeft;

    const caret = area.selectionStart;
    const here = marks.find((m) => caret >= m.from && caret <= m.to) ?? marks[0];

    note.textContent = here?.reason ?? '';
    wrap.classList.toggle('bad', marks.length > 0);
  };

  const close = () => {
    open = null;
    menu.hidden = true;
  };

  const highlight = () => [...menu.children].forEach((c, i) => c.classList.toggle('on', i === active));

  const accept = (i) => {
    const label = open.items[i].label;
    const inCheck = area.value[open.from - 1] === '(' && area.value[open.to] !== ')';

    // A name picked inside a check closes it, so "destroyed(ga" becomes "destroyed(gate)".
    area.setRangeText(inCheck ? label + ')' : label, open.from, open.to, 'end');
    close();
    paint();

    if (label.endsWith('('))
      show();
  };

  // Opens after "(", while a name is being typed, or in a slot that takes an object.
  const show = () => {
    const cursor = area.selectionStart;
    const c = complete?.(area.value, cursor);
    const objects = c?.items.length && c.items.every((i) => i.kind !== 'word' && i.kind !== 'variable');
    const typing = c && (c.from < cursor || area.value[cursor - 1] === '(');
    const done = c?.items.length === 1 && c.items[0].label === area.value.slice(c.from, c.to);

    if (!c?.items.length || (!typing && !objects) || done)
      return close();

    open = c;
    active = 0;

    menu.replaceChildren(...c.items.slice(0, 50).map((it, i) => elem('div', {
      className: 'codeItem',
      role: 'option',
      textContent: it.label,
      title: it.kind === 'word' ? 'Check' : it.kind[0].toUpperCase() + it.kind.slice(1),
      onmousedown: (e) => {
        e.preventDefault();
        accept(i);
      }
    })));

    const before = area.value.slice(0, c.from).split('\n');

    menu.style.left = `calc(${before.at(-1).length}ch + 7px - ${area.scrollLeft}px)`;
    menu.style.top = `${before.length * CODE_LINE + 6 - area.scrollTop}px`;
    menu.hidden = false;

    // Kept inside the box, so a long line never pushes the list past the window's edge.
    if (menu.offsetLeft + menu.offsetWidth > field.clientWidth)
      menu.style.left = `${Math.max(0, field.clientWidth - menu.offsetWidth)}px`;

    highlight();
  };

  const commit = () => {
    close();

    if (area.value !== saved)
    {
      saved = area.value;
      onChange(area.value);
    }
  };

  area.oninput = () => {
    paint();
    show();
  };

  area.onscroll = paint;
  area.onclick = paint;
  area.onkeyup = (e) => e.key.startsWith('Arrow') && !open && paint();
  area.onblur = commit;

  area.onkeydown = (e) => {
    e.stopPropagation();

    const n = open?.items.length ?? 0;

    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))
    {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.min(n, 50);
      highlight();
    }
    else if (open && (e.key === 'Enter' || e.key === 'Tab'))
    {
      e.preventDefault();
      accept(active);
    }
    else if (open && e.key === 'Escape')
    {
      e.preventDefault();
      close();
    }
    else if (one && e.key === 'Enter')
    {
      e.preventDefault();
      area.blur();
    }
  };

  // Outside changes land only while nobody is typing in the box.
  wrap.setValue = (text) => {
    if (document.activeElement === area)
      return;

    area.value = saved = text;
    paint();
  };

  // Puts text at the caret (or the end) and saves, for the pick-in-view button.
  wrap.insert = (text) => {
    const at = area.selectionStart ?? area.value.length;

    area.setRangeText(text, at, area.selectionEnd ?? at, 'end');
    paint();
    commit();
  };

  wrap.text = () => area.value;
  paint();

  return wrap;
}

let historyDepth = 0;

// A group inside a group joins it, so the whole action stays one undo step.
async function historyGroup(label, fn) {
  if (!historyDepth++)
    history.begin(label);

  try {
    return await fn();
  } finally {
    if (!--historyDepth)
      history.end();

    updateModButton();
  }
}

// Undo / redo: write the stored bytes back, then rebuild whatever shows them (cutscene, level with its terrain, or model).
async function applyHistory(changes, ctx)
{
  if (!changes.length)
    return;

  for (const { path, bytes } of changes) {
    rom.write(path, bytes.slice());
    markDirty(path, bytes);
  }

  updateModButton();

  if (changes.some((c) => c.path === MOD_LEVELS || c.path === MOD_SHIPS))
    await applyModLevels();

  rulesChanged();
  crawlsChanged();

  if (ctx)
    return showContext(ctx);

  if (mode === 'fonts' && fontSel)
    showFont(fontSel);

  if (mode === 'menus' && menuSel)
    showMenu(menuSel);

  await refreshView();
}

// The tab and item an edit was made on, rebuilt with the restored bytes, and on a level the editor as it was.
async function showContext(ctx)
{
  if (ctx.mode !== mode)
    setMode(ctx.mode);

  if (ctx.mode === 'fonts' && ctx.fontSel)
    return showFont(ctx.fontSel);

  if (ctx.mode === 'menus' && ctx.menuSel)
    return showMenu(ctx.menuSel);

  if (!ctx.selected || selected === ctx.selected)
    await refreshView();
  else
  {
    modelCache.clear();
    clearCaches();

    if (ctx.selected.startsWith('cut:'))
      await showCutscene(ctx.selected.slice(4));
    else if (ctx.mode === 'levels')
      await showLevel(ctx.selected, true);
    else if (ctx.mode === 'effects')
      await showEffect(ctx.selected);
    else
      await showModel(ctx.selected);
  }

  if (ctx.editor)
    restoreEditor(ctx.editor);
}

async function refreshView()
{
  modelCache.clear();
  clearCaches();

  if (cut?.crawl)
    await showCrawl(cut.crawl.which, { t: cut.t, playing: cut.playing });
  else if (cut && selected?.startsWith('cut:'))
    await reopenCutscene();
  else if (selectedLevel)
    await reloadLevel(rom.assets.has(selected + '/dat') ? selected : 'data/level/lv_0');
  else if (selected)
    await showModel(selected, selectedObj, true);
}

// ---- Project files: every edit plus the undo history, as patches against the ROM's assets (projectWrite / projectRead) ----
let romCrc = 0;
let projectHandle = null;

// The history step the last save or open left us at; any other step means unsaved edits.
let savedStep = null;
const unsavedEdits = () => (history.steps[history.at - 1] ?? null) !== savedStep;

async function saveProject()
{
  if (!rom)
    return;

  const current = new Map();

  // A deleted mod level's files still read from the cache, so undo after reopening brings them back.
  for (const p of edits.keys())
    current.set(p, virtualAsset(p) ? await rom.read(p).then((dv) => u8(dv).slice(), () => new Uint8Array(0)) : u8(await rom.read(p)).slice());

  const aliases = new Map([...edits.keys()].filter((p) => rom.aliasSources.has(p)).map((p) => [p, rom.aliasSources.get(p)]));
  const blob = new Blob([projectWrite({ romCrc, originals: edits, current, history, aliases })], { type: 'application/octet-stream' });

  if (window.showSaveFilePicker) {
    try {
      projectHandle ??= await showSaveFilePicker({
        suggestedName: 'my-rs64-project.rs64proj',
        types: [{ description: 'RS64 Explorer project', accept: { 'application/octet-stream': ['.rs64proj'] } }]
      });

      const w = await projectHandle.createWritable();

      await w.write(blob);
      await w.close();
      savedStep = history.steps[history.at - 1] ?? null;

      return;
    } catch (e) {
      if (e.name === 'AbortError')
        return;

      projectHandle = null;
    }
  }

  saveBlob(blob, 'my-rs64-project.rs64proj');
  savedStep = history.steps[history.at - 1] ?? null;
}

async function openProject()
{
  if (!rom)
    return;

  // The file-system picker (Chrome, Edge) gives a handle, so Save writes back to the opened file.
  let file = null;
  let handle = null;

  if (window.showOpenFilePicker) {
    try {
      [handle] = await showOpenFilePicker({ types: [{ description: 'RS64 Explorer project', accept: { 'application/octet-stream': ['.rs64proj'] } }] });
      file = await handle.getFile();
    } catch (e) {
      if (e.name === 'AbortError')
        return;
    }
  }

  file ??= await pickImage('.rs64proj');

  if (!file)
    return;

  const text = (b) => new TextDecoder().decode(b ?? new Uint8Array(0));
  const read = new Map();

  // A mod level's files are aliases of its template's: the alias must exist before its original is read. Older projects carry no
  // aliases, so theirs come from the project's own levels.json.
  const readOriginal = async (p, info) => {
    if (edits.has(p))
      return edits.get(p).slice();

    if (virtualAsset(p))
      return new Uint8Array(0);

    if (!rom.assets.has(p) && info?.from)
      rom.alias(p, info.from);
    else if (!rom.assets.has(p) && info)
      applyModLevelsText(text(info.peek(MOD_LEVELS)), text(info.peek(MOD_SHIPS)));

    return u8(await rom.read(p)).slice();
  };

  const original = async (p, info) => {
    if (!read.has(p))
      read.set(p, await readOriginal(p, info));

    return read.get(p).slice();
  };

  let loaded;

  try {
    loaded = await projectRead(new Uint8Array(await file.arrayBuffer()), romCrc, original);
  } catch (e) {
    alert(e.message);

    return;
  }

  applyModLevelsText(text(loaded.current.get(MOD_LEVELS)), text(loaded.current.get(MOD_SHIPS)));

  const originals = new Map();

  for (const p of new Set([...edits.keys(), ...loaded.current.keys(), ...loaded.history.steps.flatMap((s) => s.changes.map((c) => c.path))]))
    originals.set(p, await original(p));

  edits.clear();
  dirty.clear();

  for (const [p, orig] of originals) {
    edits.set(p, orig);

    const now = loaded.current.get(p) ?? orig;

    rom.write(p, now.slice());
    markDirty(p, now);
  }

  history = withContext(loaded.history);
  savedStep = history.steps[history.at - 1] ?? null;
  projectHandle = handle;
  updateModButton();
  await refreshView();
}

addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveProject();
  }
});

// Each step goes back to where it was made: undo reads the step before it moves, redo the step it moves onto.
const undoEdit = () => {
  const ctx = history.steps[history.at - 1]?.ctx;

  return applyHistory(history.undo(), ctx);
};

const redoEdit = () => {
  const ctx = history.steps[history.at]?.ctx;

  return applyHistory(history.redo(), ctx);
};

// A field being typed in keeps Ctrl+Z for its own text until its value is applied (change); after that, and on a select or a checkbox,
// Ctrl+Z undoes the edit like anywhere else.
let typingIn = null;

addEventListener('input', (e) => {
  if (e.target.matches?.('input:not([type=checkbox]):not([type=range]),textarea,[contenteditable]'))
    typingIn = e.target;
}, true);

addEventListener('change', () => (typingIn = null), true);

addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || (typingIn && e.target === typingIn))
    return;

  const k = e.key.toLowerCase();

  if (k === 'z' && !e.shiftKey)
    undoEdit();
  else if (k === 'y' || (k === 'z' && e.shiftKey))
    redoEdit();
  else
    return;

  e.preventDefault();
});

async function findTexture(id, name)
{
  const t = (await loadModel(id)).hmt.textures.find((x) => x.name === name);

  if (!t)
    throw new Error(`No texture ${name} in ${id}`);

  return t;
}

async function downloadTexture(id, name)
{
  const t = await findTexture(id, name);
  const c = elem('canvas');

  c.width = t.w;
  c.height = t.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(t.rgba), t.w, t.h), 0, 0);
  c.toBlob((b) => saveBlob(b, `${name}.png`), 'image/png');
}

function pickImage(accept = 'image/*') {
  return new Promise((resolve) => {
    const input = elem('input');

    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// A question with one button per answer; resolves to the picked value, or null when closed with Cancel or Escape.
function askChoice(question, answers) {
  const d = elem('dialog', { className: 'panel levelDialog' });
  const row = elem('div', { className: 'actions' });

  return new Promise((res) => {
    for (const [value, label, tip] of answers)
    {
      const b = elem('button', { textContent: label, title: tip ?? '' });

      b.onclick = () => {
        res(value);
        d.close();
      };

      row.append(b);
    }

    const cancel = elem('button', { textContent: 'Cancel' });

    cancel.onclick = () => d.close();
    row.append(cancel);

    d.onclose = () => {
      d.remove();
      res(null);
    };

    d.append(elem('b', { textContent: question }), ...answers.map(([, label, tip]) => elem('small', { textContent: `${label}: ${tip}` })), row);
    document.body.append(d);
    d.showModal();
  });
}

// Import options for a craft: the nose direction, and the canopy and exhaust options the craft has parts for.
function askCraftImport(file, hob, engines, object, trails = [])
{
  const d = elem('dialog', { className: 'panel levelDialog' });
  const names = hob.objects[object].lods[0].flat().map((p) => p.name ?? '');
  const hasPart = (prefix) => names.some((n) => n.startsWith(prefix));

  const row = (text, ...inputs) => {
    const l = elem('label', { textContent: text });

    l.append(...inputs);

    return l;
  };

  const nose = elem('select', { title: 'The way the front of the model points in your file' });

  nose.append(new Option('+Z (Blender\'s default)', '+z'), new Option('-Z', '-z'));

  const glass = elem('input', { type: 'checkbox' });
  const exhaust = elem('select');
  const colour = elem('input', { type: 'color', value: '#20ff20', hidden: true });

  exhaust.append(new Option('Stock', 'stock'), new Option('Colour', 'colour'), new Option('None', 'none'));

  exhaust.onchange = () => {
    colour.hidden = exhaust.value !== 'colour';
  };

  const rows = [elem('b', { textContent: `Import ${file}` }), row('Nose ', nose)];

  if (hasPart('wnd_'))
    rows.push(row('Hide cockpit glass ', glass));

  if (hasPart('eng_'))
    rows.push(row('Exhaust ', exhaust, colour));

  if (engines.length)
    rows.push(elem('small', { textContent: `Flames and engine glows move to the model's ${engines.length} eng_ markers` }));

  if (trails.length && hob.objects[object].hardpoints.some((h) => h.name.startsWith('trl')))
    rows.push(elem('small', { textContent: `Contrails move to the model's ${trails.length} trl_ markers` }));

  const go = elem('button', { textContent: 'Import' });
  const cancel = elem('button', { textContent: 'Cancel' });

  cancel.onclick = () => d.close();

  return new Promise((res) => {
    go.onclick = () => {
      const tint = exhaust.value === 'colour' ? parseInt(colour.value.slice(1), 16) : undefined;

      res({ plusZ: nose.value === '+z', noGlass: glass.checked, exhaust: exhaust.value === 'none' ? 'none' : tint });
      d.close();
    };

    d.onclose = () => {
      d.remove();
      res(null);
    };

    const actions = elem('div', { className: 'actions' });

    actions.append(go, cancel);
    d.append(...rows, actions);
    document.body.append(d);
    d.showModal();
  });
}

// Highest face count tested in the game; it crashes when the faces fill its display list pool.
const CRAFT_MAX_FACES = 1500;

// Replaces a player craft's geometry with a .glb (hobImportCraft). Each of the model's textures takes one of the craft's free texture
// slots, the most used texture the largest slot; untextured faces share a white slot.
// shortcut: textures beyond the craft's free slots reuse the last slot; pack them into fewer images (an atlas) if that shows.
async function importCraftModel()
{
  const id = selected;

  if (selectedLevel || !id)
  {
    alert('Open a model in the Models tab first.');

    return;
  }

  const object = (await loadModel(id)).hob.objects.length === 1 ? 0 : selectedObj;

  if (object < 0)
  {
    alert('This file holds several models: pick one in the list first.');

    return;
  }

  const file = await pickImage('.glb,model/gltf-binary');

  if (!file)
    return;

  busy('Importing model...');

  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const gltf = await new GLTFLoader().parseAsync(await file.arrayBuffer(), '');

    gltf.scene.updateMatrixWorld(true);

    const model = await loadModel(id);
    const slots = craftImportSlots(model.hob, model.hmt, object);

    // A package object whose every texture other models also draw takes the import in its colours only, on a material of its own body.
    const flatMat = model.hob.objects[object].lods[0].flat().find((p) => !p.name && p.faces.length)?.faces[0].mat;
    const shared = 'Every texture this model draws is shared with other models in the level, so the import can\'t bring its own textures. Import it in its colours only?';

    if (!slots.length && (flatMat == null || !confirm(shared)))
      return;

    const tris = [];
    const v = new THREE.Vector3();
    const engines = [];
    const trails = [];

    // The craft's named parts (engine glows glw_, flames eng_, glass wnd_) stay its own, so a mesh under one of those names, as an
    // exported model brings them back, is left out rather than added as solid faces.
    const ownParts = new Set([...model.hob.objects[object].partNames.values()].filter(Boolean));

    gltf.scene.traverse((o) => {
      if (!o.isMesh && !o.children.length && /^eng_/i.test(o.name))
        engines.push(o.getWorldPosition(new THREE.Vector3()).toArray());

      if (!o.isMesh && !o.children.length && /^trl_/i.test(o.name))
        trails.push(o.getWorldPosition(new THREE.Vector3()).toArray());

      if (!o.isMesh || ownParts.has(o.name))
        return;

      // A mesh (or a parent) named after a craft node, e.g. wngrot_a, goes into that node's part so it keeps animating.
      let node = '';

      for (let p = o; p && !node; p = p.parent)
        if (model.hob.objects[object].nodeNames.has(p.name))
          node = p.name;

      const g = o.geometry;
      const pos = g.attributes.position;
      const uv = g.attributes.uv;
      const col = g.attributes.color;
      const idx = g.index;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];

      for (const gr of groups) {
        const m = mats[gr.materialIndex] || mats[0];
        const mc = m.color ?? { r: 1, g: 1, b: 1 };

        for (let i = gr.start; i + 2 < gr.start + gr.count; i += 3)
        {
          const t = { p: [], uv: [], rgba: [], node, map: m.map ?? null };

          for (let k = 0; k < 3; k++)
          {
            const vi = idx ? idx.getX(i + k) : i + k;

            v.fromBufferAttribute(pos, vi).applyMatrix4(o.matrixWorld);
            t.p.push([v.x, v.y, v.z]);
            t.uv.push(uv ? [uv.getX(vi), uv.getY(vi)] : [0.5, 0.5]);

            const c = [mc.r, mc.g, mc.b].map((x, a) => Math.round(255 * Math.min(1, x * (col ? col.getComponent(vi, a) : 1))));

            t.rgba.push(((c[0] << 24) | (c[1] << 16) | (c[2] << 8) | 0xff) >>> 0);
          }

          tris.push(t);
        }
      }
    });

    if (!tris.length)
      throw new Error('That file has no meshes');

    busy(null);

    const options = await askCraftImport(file.name, model.hob, engines, object, trails);

    if (!options)
      return;

    busy('Importing model...');

    const uses = new Map();

    for (const t of tris)
      uses.set(t.map, (uses.get(t.map) || 0) + 1);

    const ranked = [...uses.keys()].sort((a, b) => uses.get(b) - uses.get(a));
    const slotOf = new Map(ranked.map((m, i) => [m, slots[Math.min(i, slots.length - 1)]]));

    for (const t of tris)
      if (slots.length)
        t.mat = slotOf.get(t.map).mat;
      else
        [t.mat, t.uv] = [flatMat, null];

    const dv = await rom.read(id + '_HOB');
    const out = hobImportCraft(u8(dv), model.hob, tris, { mat: slots[0]?.mat ?? flatMat, engines, trails, object, ...options });
    const faces = parseHOB(new DataView(out.buffer, out.byteOffset, out.byteLength)).objects[object].lods[0].flat().reduce((s, p) => s + p.faces.length, 0);

    if (faces > CRAFT_MAX_FACES)
      throw new Error(`${file.name} has ${faces} faces after import and the game runs out of memory above ${CRAFT_MAX_FACES}. Reduce it (Blender: Decimate modifier) and import again.`);

    const images = ranked.slice(0, slots.length).map((map) => {
      const { tex } = slotOf.get(map);
      const c = elem('canvas');

      c.width = tex.w;
      c.height = tex.h;

      const ctx = c.getContext('2d');

      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, tex.w, tex.h);

      if (map?.image)
        ctx.drawImage(map.image, 0, 0, tex.w, tex.h);

      return [tex, ctx.getImageData(0, 0, tex.w, tex.h).data];
    });

    await editAsset(id + '_HOB', () => out);

    if (images.length)
    {
      await editAsset(id + '_HMT', (bytes) => {
        for (const [tex, rgba] of images)
          encodeTexture(bytes, tex, rgba, model.hmt.textures);
      });
    }

    modelCache.delete(id);
    clearCaches();

    // A new ship's HUD icons, blueprint and shadow follow its model.
    const ship = modShips.find((s) => id === `data/pl_crafts/${s.id}`);

    if (ship)
      await shipPictures(ship);

    // A ship's .glb with an animation: its first clip becomes the special button's (engaged at its end), on the parts it names.
    if (ship && gltf.animations.length)
    {
      const placement = craftImportPlacement(model.hob, tris, options.plusZ ?? true, object);
      const bytes = shipClipFromGltf(gltf, model.hob.objects[object], placement);

      if (bytes)
        await editAsset(`mod/assets/pl_crafts/a_${ship.id}`, () => bytes, `${ship.name}: special animation`);

      // The model's animation list is built once per model: rebuild it so the new clip shows.
      $('optAnim').dataset.id = '';
    }

    await showModel(id, selectedObj, true);
  } catch (e) {
    alert(e.message);
  } finally {
    busy(null);
  }
}

// The glb's special-button animation (one named "special", else the explorer's own X-wing / shuttle closing sweep, else the first),
// sampled at 30 per second (at most 64 keys): each object it moves that is named after a part of obj, as a turn and move from the pose the model was imported in. Null when it moves none.
function shipClipFromGltf(gltf, obj, placement)
{
  const byName = (n) => gltf.animations.find((a) => a.name.toLowerCase() === n);
  const clip = byName('special') ?? byName('sfoils_close') ?? byName('wings_lower') ?? gltf.animations[0];
  const moved = new Set(clip.tracks.map((t) => t.name.split('.')[0]));
  const parts = [];

  gltf.scene.traverse((o) => {
    if (obj.nodeNames.has(o.name) && moved.has(o.name))
      parts.push({
        o,
        node: obj.nodeNames.get(o.name),
        q0: o.getWorldQuaternion(new THREE.Quaternion()),
        p0: o.getWorldPosition(new THREE.Vector3()),
        samples: []
      });
  });

  if (!parts.length)
    return null;

  const mixer = new THREE.AnimationMixer(gltf.scene);
  const keys = Math.min(64, Math.max(2, Math.round(clip.duration * 30) + 1));

  // Once, held at the end: a repeating action wraps to the first frame at exactly its duration.
  const action = mixer.clipAction(clip);

  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();

  for (let k = 0; k < keys; k++)
  {
    const t = k / (keys - 1);

    mixer.setTime(t * clip.duration);
    gltf.scene.updateMatrixWorld(true);

    for (const p of parts)
    {
      const q = p.o.getWorldQuaternion(new THREE.Quaternion()).multiply(p.q0.clone().invert());
      const d = p.o.getWorldPosition(new THREE.Vector3()).sub(p.p0);

      p.samples.push({ t, q: [q.x, q.y, q.z, q.w], d: d.toArray() });
    }
  }

  mixer.stopAllAction();

  return craftClipBake(obj, placement, new Map(parts.map((p) => [p.node, { origin: p.p0.toArray(), samples: p.samples }])), Math.round(clip.duration * 1000));
}

$('btnImport').onclick = importCraftModel;

// A model drawn from above with its nose up, filling a w x h picture with a small margin, as the HUD icons show the craft: RGBA, top row
// first, its brightness stretched so the lightest part is white. lines draws its edges in white, as the AVAILABLE CRAFT blueprints do.
async function topViewPixels(id, w, h, lines = false)
{
  const model = await loadModel(id);
  const mesh = buildObject(model.hob.objects[0], model, id, { tris: 0, verts: 0, parts: 0 });
  const stage = new THREE.Scene();

  if (lines)
  {
    const edge = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true });

    mesh.traverse((o) => {
      if (o.isMesh)
        o.material = edge;
    });
  }

  stage.add(mesh);
  mesh.updateWorldMatrix(true, true);

  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3());
  const mid = box.getCenter(new THREE.Vector3());
  const unit = Math.max(size.x / w, size.z / h) * 0.55;
  const lens = new THREE.OrthographicCamera(-unit * w, unit * w, unit * h, -unit * h, 0.01, size.y + 20);

  // The game's Y points down, so above is -Y.
  lens.position.set(mid.x, box.min.y - 10, mid.z);
  lens.up.set(0, 0, 1);
  lens.lookAt(mid);

  // Drawn 4x larger and averaged down. A GPU read-back row must be a multiple of 256 bytes, so the big picture is 64-pixel aligned.
  const big = 4;
  const bw = Math.ceil((w * big) / 64) * 64;
  const bh = h * big;
  const target = new THREE.RenderTarget(bw, bh, { samples: 4 });
  const held = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();

  lens.left = -unit * w * (bw / (w * big));
  lens.right = unit * w * (bw / (w * big));
  lens.updateProjectionMatrix();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.render(stage, lens);
  renderer.setRenderTarget(held);
  renderer.setClearColor(clear, alpha);

  const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, bw, bh);

  target.dispose();

  // The w * big middle columns of the big picture, averaged into w x h; lines take each block's brightest so thin edges stay lit.
  const out = new Uint8Array(w * h * 4);
  const x0 = (bw - w * big) >> 1;

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++)
      {
        let sum = 0;
        let most = 0;

        for (let dy = 0; dy < big; dy++)
          for (let dx = 0; dx < big; dx++)
          {
            const v = read[((y * big + dy) * bw + x0 + x * big + dx) * 4 + c];

            sum += v;
            most = Math.max(most, v);
          }

        out[(y * w + x) * 4 + c] = lines ? most : sum / (big * big);
      }

  let top = 1;

  for (let i = 0; i < w * h; i++)
    if (out[i * 4 + 3])
      top = Math.max(top, out[i * 4], out[i * 4 + 1], out[i * 4 + 2]);

  for (let i = 0; i < w * h * 4; i++)
    if (i % 4 !== 3)
      out[i] = Math.min(255, (out[i] * 255) / top);

  return out;
}

// A ship's HUD icons (both sizes), AVAILABLE CRAFT blueprint and shadow drawn from its model, their textures named after the ship's place in
// ships.json.
async function shipPictures(ship)
{
  const model = `data/pl_crafts/${ship.id}`;
  const tag = '~' + Math.max(0, modShips.findIndex((s) => s.id === ship.id));

  for (const size of ['ov', '1v'])
  {
    const path = `data/ov/${size}_${ship.id}`;
    const { w, h } = hudIconSize(await rom.read(path));
    const rgba = await topViewPixels(model, w, h);

    await editAsset(path, (b) => texFileRename(hudIconWrite(b, rgba), tag), `${ship.name}: HUD icon`);
  }

  const blueprint = `data/blueprints/${ship.id}`;
  const { w, h } = hudIconSize(await rom.read(blueprint));
  const rgba = await topViewPixels(model, w, h, true);

  await editAsset(blueprint, (b) => texFileRename(blueprintWrite(b, rgba), tag), `${ship.name}: blueprint`);

  // The shadow: its first image holds the craft's left half from above, nose up, as 4-bit coverage (the game mirrors it).
  const shadow = `data/pl_crafts/s_${ship.id}`;
  const half = hudIconSize(await rom.read(shadow));
  const top = await topViewPixels(model, half.w * 2, half.h);
  const cover = new Uint8Array(half.w * half.h * 4).fill(255);

  for (let y = 0; y < half.h; y++)
    for (let x = 0; x < half.w; x++)
      cover[(y * half.w + x) * 4 + 3] = top[(y * half.w * 2 + x) * 4 + 3];

  await editAsset(shadow, (b) => texFileRename(blueprintWrite(b, cover), tag), `${ship.name}: shadow`);
}

// The hangar craft (SHIP_TEMPLATES key) whose exterior model id is, null for any other model.
const shipTemplateOf = (id) => Object.entries(SHIP_TEMPLATES).find(([, t]) => t.model === id)?.[0] ?? null;

// A new hangar ship that flies as the open craft: its ships.json entry, a copy of the craft's model named after it and its hangar records.
// Opens the copy, ready for Import model.
async function newShip(named = null)
{
  const template = shipTemplateOf(selected);

  if (!template)
  {
    alert('Open a hangar craft\'s model (the X-wing, say) in the Models tab first.');

    return null;
  }

  const ships = shipsParse(await virtualText(MOD_SHIPS));
  const name = (named ?? prompt('Name of the new ship, as the hangar shows it', 'New ship'))?.trim();

  if (!name)
    return null;

  const taken = [...rom.assets.keys()].map((k) => k.split('/').pop().replace(/_(HOB|HMT)$/, ''));
  const ship = shipNew(ships, name, template, taken, await rom.read(HANGAR_DAT));

  if (!ship)
  {
    alert(`The hangar has room for ${SHIP_MAX} new ships, and they are all taken.`);

    return null;
  }

  await historyGroup(`New ship: ${ship.name}`, async () => {
    await editText(MOD_SHIPS, shipsWrite([...ships, ship]), `New ship: ${ship.name}`);
    await applyModLevels();
    await editAsset(`data/pl_crafts/${ship.id}_HOB`, (b) => hobSetObjectName(b, ship.id), `New ship: ${ship.name}`);
    await editAsset(`data/pl_crafts/${ship.id}_HMT`, (b) => hmtOwnTextures(b, ship.id), `New ship: ${ship.name}`);
    await editAsset('data/frontend/hangar/dat', (b) => shipHangarAdd(b, ship), `New ship: ${ship.name} in the hangar`);
    await shipPictures(ship);
  });

  await showModel(`data/pl_crafts/${ship.id}`);

  return ship;
}

$('btnNewShip').onclick = () => newShip();

const HANGAR_DAT = 'data/frontend/hangar/dat';

// The hangar floor from above: the scene's ships and props, the line the camera looks along (camroute_1) and the open ship; a click puts
// the ship on the camera's line through it (as far from the camera as its craft stands from its own) and Place moves it there.
async function placeShip(at = null)
{
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const dat = shipHangarRemove(await rom.read(HANGAR_DAT), ship.id);
  const items = parseDAT(dvOf(dat)).items;
  const skip = /^(floor_|int_|ceiling|hangar|roof|stars|planet|transport|camstart|camwatch)/;
  const things = items.filter((i) => i.type === 0 && i.pos && !skip.test(i.name));
  const crafts = new Set(Object.values(SHIP_TEMPLATES).map((t) => t.record));
  const look = splineAt(dvOf(dat), items.find((i) => i.name === 'camroute_1'));
  let spot = at ? shipSpotAt(dat, at) : null;
  let stand = spot ? shipStandAt(dat, ship.template, spot) : null;

  if (at)
    return applyShipSpot(ship, spot);

  const size = 360;
  const xs = things.map((i) => i.pos[0]);
  const zs = things.map((i) => i.pos[2]);
  const [x0, x1, z0, z1] = [Math.min(...xs) - 4, Math.max(...xs) + 4, Math.min(...zs) - 4, Math.max(...zs) + 4];
  const scale = size / Math.max(x1 - x0, z1 - z0);
  const toMap = (x, z) => [(x - x0) * scale, (z - z0) * scale];
  const d = elem('dialog', { className: 'panel levelDialog' });
  const c = elem('canvas', { className: 'hangarMap', width: size, height: size, title: 'Click where the ship should stand' });
  const go = elem('button', { textContent: 'Place', disabled: true });
  const cancel = elem('button', { textContent: 'Cancel' });
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  const draw = () => {
    const g = c.getContext('2d');

    g.fillStyle = css('--bg');
    g.fillRect(0, 0, size, size);
    g.strokeStyle = css('--line');
    g.beginPath();

    for (let k = 0; k <= 100; k++) {
      const p = look(k / 100);

      g[k ? 'lineTo' : 'moveTo'](...toMap(p[0], p[2]));
    }

    g.stroke();
    g.font = '10px sans-serif';

    for (const i of things)
    {
      const [x, y] = toMap(i.pos[0], i.pos[2]);
      const craft = crafts.has(i.name) || modShips.some((s) => s.id === i.name);

      g.fillStyle = craft ? css('--obj') : css('--dim');
      g.fillRect(x - (craft ? 4 : 2), y - (craft ? 4 : 2), craft ? 8 : 4, craft ? 8 : 4);

      if (craft)
        g.fillText(i.name, x + 6, y + 3);
    }

    if (stand) {
      const [x, y] = toMap(stand[0], stand[2]);

      g.fillStyle = css('--accent');
      g.beginPath();
      g.arc(x, y, 6, 0, Math.PI * 2);
      g.fill();
      g.fillText(ship.name, x + 8, y + 3);
    }
  };

  c.onclick = (e) => {
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * size;
    const y = ((e.clientY - r.top) / r.height) * size;

    spot = shipSpotAt(dat, [x / scale + x0, y / scale + z0]);
    stand = shipStandAt(dat, ship.template, spot);
    go.disabled = false;
    draw();
  };

  cancel.onclick = () => d.close();

  go.onclick = async () => {
    d.close();
    await applyShipSpot(ship, spot);
  };

  d.onclose = () => d.remove();

  const actions = elem('div', { className: 'actions' });

  actions.append(go, cancel);
  d.append(elem('b', { textContent: `Place ${ship.name} in the hangar` }), c, elem('small', { textContent: 'Squares are the hangar\'s craft and props; the line is where the camera looks.' }), actions);
  document.body.append(d);
  draw();
  d.showModal();
}

// A ship moved to a spot: its stop in ships.json and its hangar records rebuilt there.
async function applyShipSpot(ship, spot)
{
  const ships = shipsParse(await virtualText(MOD_SHIPS));
  const own = ships.find((s) => s.id === ship.id);

  own.stop = spot.stop;
  own.pos = spot.pos;

  await historyGroup(`${ship.name}: place in hangar`, async () => {
    await editText(MOD_SHIPS, shipsWrite(ships), `${ship.name}: place in hangar`);
    await applyModLevels();
    await editAsset(HANGAR_DAT, (b) => shipHangarAdd(shipHangarRemove(b, ship.id), own, spot), `${ship.name}: place in hangar`);
  });

  return own;
}

$('btnPlaceShip').onclick = () => placeShip();

// The ship's own hangar line, pl_crafts/v_<id>, played instead of its craft's.
$('btnShipLine').onclick = () => {
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const { row, note } = recordingControls(`mod/assets/pl_crafts/v_${ship.id}`, 'craft', () => {});
  const actions = elem('div', { className: 'actions' });

  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  actions.append(close);
  d.append(elem('b', { textContent: `${ship.name}: craft line` }), elem('small', { textContent: 'Plays in the hangar when the ship comes into view.' }), row, note, actions);
  document.body.append(d);
  d.showModal();
};

// The ship's abilities (ships.json "behaviours" and "special"): the special button is the X-wing's S-foils, the V-wing's boost, none or
// its own settings; the aim assist is the A-wing's.
const SHIP_SPECIALS = [
  ['none', 'None'],
  ['sfoils', 'S-foils (X-wing)'],
  ['boost', 'Boost (V-wing)'],
  ['custom', 'Your own'],
];

$('btnShipAbilities').onclick = async () => {
  const ship = modShips.find((s) => selected === `data/pl_crafts/${s.id}`);

  if (!ship)
    return;

  const have = new Set(shipBehaviours(ship));
  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const actions = elem('div', { className: 'actions' });
  const own = ship.special ?? {};
  const kind = ship.special ? 'custom' : (have.has('sfoils') ? 'sfoils' : (have.has('boost') ? 'boost' : 'none'));
  const special = selectOf(SHIP_SPECIALS, kind, { title: 'What the special button does' });

  const mode = selectOf([
    ['toggle', 'Toggle'],
    ['timed', 'Timed']
  ], own.mode ?? 'toggle', { title: 'Toggle: a press engages, a press or the brake releases. Timed: engaged for a while, then a cooldown' });

  const num = (value, min, max, step, title) => elem('input', { type: 'number', value, min, max, step, title, style: 'width:4.5em' });
  const speed = num(own.speed ?? 1.5, 0.25, 3, 0.05, 'Speed while engaged: times the craft\'s speed (toggle) or its top speed (timed)');
  const seconds = num(own.seconds ?? 1, 0.1, 60, 0.1, 'Seconds to engage (toggle) or seconds engaged (timed)');
  const cooldown = num(own.cooldown ?? 0, 0, 120, 0.5, 'Seconds before it can engage again (timed)');
  const guns = elem('input', { type: 'checkbox', checked: own.guns === false, title: 'The guns don\'t fire while it is engaged' });
  const aim = elem('input', { type: 'checkbox', checked: have.has('aim') });
  const custom = elem('div', { className: 'lookRow' }, mode, ' x', speed, ' ', seconds, 's ', cooldown, 's ', elem('label', { title: guns.title }, guns, ' guns off'));

  const sync = () => {
    custom.hidden = special.value !== 'custom';
    cooldown.hidden = mode.value !== 'timed';
  };

  const save = async () => {
    const ships = shipsParse(await virtualText(MOD_SHIPS));
    const entry = ships.find((s) => s.id === ship.id);

    entry.behaviours = [...(['sfoils', 'boost'].includes(special.value) ? [special.value] : []), ...(aim.checked ? ['aim'] : [])];

    if (special.value === 'custom')
      entry.special = {
        mode: mode.value,
        speed: +speed.value,
        seconds: +seconds.value,
        cooldown: mode.value === 'timed' ? +cooldown.value : 0,
        guns: !guns.checked
      };
    else
      delete entry.special;

    await editText(MOD_SHIPS, shipsWrite(ships), `${ship.name}: abilities`);
    await applyModLevels();
  };

  for (const input of [special, mode, speed, seconds, cooldown, guns, aim])
    input.onchange = () => {
      // A new mode starts from its preset's numbers: the S-foils' 1 s at 1.5x, the boost's 6 s at 4/3 of top speed and 6 s cooldown.
      if (input === mode)
        [speed.value, seconds.value, cooldown.value] = mode.value === 'timed' ? [1.33, 6, 6] : [1.5, 1, 0];

      sync();
      save();
    };

  sync();
  d.append(
    elem('label', { title: special.title }, 'Special button ', special),
    custom,
    elem('label', { title: 'Shots home in on targets in a wider cone' }, aim, ' Strong aim assist (A-wing)')
  );

  // The special button's animation: the ship's own (baked from its imported model) or its craft's.
  const clip = await rom.read(`mod/assets/pl_crafts/a_${ship.id}`).catch(() => null);
  const anim = clip?.byteLength ? parseAnim(clip) : null;
  const names = [...((await loadModel(selected)).hob.objects[0].nodeNames ?? new Map())];
  const moved = anim ? anim.tracks.map((t, i) => (t ? (names.find(([, n]) => n === i + 1)?.[0] ?? `part ${i + 1}`) : null)).filter(Boolean) : [];

  d.append(elem('small', { textContent: moved.length ? `Special animation: your model's, moving ${moved.join(', ')}.` : 'Special animation: the craft\'s own. An animation in an imported model replaces it.' }));

  // The ship's own rules (pl_crafts/<id>_rules.txt): run with the level's while it flies.
  const rulesBtn = elem('button', { textContent: 'Rules…', title: 'Rules that run while this ship flies: the special button\'s events and craft actions' });

  rulesBtn.onclick = () => shipRules(ship);
  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  actions.append(rulesBtn, close);
  d.prepend(elem('b', { textContent: `${ship.name}: abilities` }));
  d.append(actions);
  document.body.append(d);
  d.showModal();
};

// A ship's rules.txt as text, checked like a level's with the craft actions and special-button events (and loaded mods' actions).
async function shipRules(ship)
{
  const path = `mod/assets/pl_crafts/${ship.id}_rules.txt`;
  const d = elem('dialog', { className: 'panel levelDialog' });
  const close = elem('button', { textContent: 'Close' });
  const ctx = { objects: {}, objectives: false, ext: [...CRAFT_RULE_EXT, ...ruleExt] };
  const example = 'when custom special_engaged every time\n    message 3 Boost!\n    craft.speed times=1.2\nend\n\nwhen custom special_released every time\n    craft.speed times=1\nend\n';

  const code = codeBox({
    value: await virtualText(path),
    rows: 14,
    placeholder: example,
    title: 'This ship\'s rules: when … [if …], one action a line, end',
    check: (t) => rulesScriptCheck(t, ctx),
    complete: (t, c) => rulesComplete(t, c, ctx),
    onChange: (t) => editText(path, t, `${ship.name}: rules`)
  });

  close.onclick = () => d.close();
  d.onclose = () => d.remove();
  d.append(elem('b', { textContent: `${ship.name}: rules` }), elem('small', { textContent: 'They run with the level\'s rules while the ship flies. Events: custom special_engaged, special_released, special_ready, fire_locked. Actions: craft.speed times=, craft.guns on=, craft.animation at=, craft.ready.' }), code, elem('div', { className: 'actions' }, close));
  document.body.append(d);
  d.showModal();
}

async function replaceTexture(id, name) {
  const file = await pickImage();

  if (!file)
    return;

  try {
    const t = await findTexture(id, name);
    const textures = (await loadModel(id)).hmt.textures;
    const c = elem('canvas');

    c.width = t.w;
    c.height = t.h;

    const g = c.getContext('2d');

    g.drawImage(await createImageBitmap(file), 0, 0, t.w, t.h);

    const rgba = g.getImageData(0, 0, t.w, t.h).data;

    await editAsset(id + '_HMT', (bytes) => encodeTexture(bytes, t, rgba, textures));
    modelCache.delete(id);
    clearCaches();

    if (selectedLevel)
      await showLevel(selected, true);
    else
      await showModel(selected, selectedObj, true);
  } catch (e) {
    alert(e.message);
  }
}

// ---- Terrain sculpting ----
// The level's HMP is edited as one continuous height grid (hmpGrid) and re-tiled by writeHMP; the terrain mesh is rebuilt while
// dragging and the new HMP is committed as an edit when the stroke ends. Heights are stored game Y-down, so raising subtracts.
let sculpt = null;
const sculptActive = () => $('optSculpt').checked && selectedLevel && !!sculpt && !mapSizeOn;

async function loadSculpt()
{
  sculpt = null;
  sculptRing.removeFromParent();
  showTileGrid();
  $('sculptInfo').textContent = '';
  $('sculptPalette').textContent = '';

  if (!$('optSculpt').checked || !selectedLevel || !rom.assets.has(selected + '/hmp'))
  {
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    mapSizingShow();

    return;
  }

  const dir = selected;
  const dv = await rom.read(dir + '/hmp');
  const base = u8(dv).slice();
  const hmp = parseHMP(dv);

  const [texDv, bank, paintDv] = await Promise.all([
    rom.read(dir + '_TEX'),
    rom.read('data/level/tex'),
    rom.read(paintPath(dir)).catch(() => new DataView(new ArrayBuffer(0)))
  ]);

  const texIds = parseTexTable(texDv);

  // Soft paint: texBytes / paintBytes are the level's _TEX and painted textures, cells the stroke's working 64x64 images (cell -> RGBA).
  sculpt = {
    dir,
    base,
    grid: hmpGrid(hmp),
    texIds,
    bank,
    texBytes: u8(texDv).slice(),
    paintBytes: u8(paintDv).slice(),
    cells: new Map(),
    undo: [],
    tex: null,
    bytes: null,
    scale: dv.getFloat32(0x10),
    waterK: 1
  };

  sculpt.committed = sculpt.grid.hts.slice();
  controls.mouseButtons.LEFT = mapSizeOn ? THREE.MOUSE.ROTATE : null;
  fillSculptTexFrom();
  fillSculptPalette();
  sculptBudget(hmp.tiles.length);
  paintBudgetShow();
  sculptStatus('');
  showTileGrid();
  sculptRangeShow();
  mapSizingShow();
}

// Stored heights are -128..127 steps of the level's height scale, so each level has its own height range.
function sculptRangeShow()
{
  const flat = $('sculptFlat');
  const hi = +(128 * sculpt.scale).toFixed(2);
  const lo = +(-127 * sculpt.scale).toFixed(2);

  Object.assign(flat, { min: lo, max: hi, title: `${lo} to ${hi} on this level` });
}

// The status line: text (the hover readout or an error), then a notice that stays until the next stroke.
function sculptStatus(text)
{
  if (sculpt)
    $('sculptInfo').textContent = [text, sculpt.notice].filter(Boolean).join(' · ');
}

// How many different textures the busiest stretch of ground uses (the game keeps about 300 loaded around the player); shown once the level has Soft paint.
const PAINT_BUDGET = 300;

function paintBudgetShow()
{
  const row = $('paintBudgetRow');

  row.hidden = !sculpt?.paintBytes.length;

  if (row.hidden)
    return;

  const n = paintBudget(Array.from(sculpt.grid.tex, (id) => sculpt.texIds[id]), sculpt.grid.w, sculpt.grid.h);

  $('paintBudget').value = n;
  row.title = n > PAINT_BUDGET ? `${n} textures: over ${PAINT_BUDGET}, the game may not load every painted texture nearby` : `${n} of ${PAINT_BUDGET} textures near the busiest spot`;
}

function sculptBudget(tiles)
{
  const m = $('sculptBudget');

  m.value = tiles;
  m.title = `${tiles} of ${m.max} ground tiles`;

  // Most maps can never come near the limit, so it only shows once a level does.
  $('sculptBudgetRow').hidden = tiles < m.max * 0.8;
}

// Where the swatches come from: this level, or another stock level whose textures it can add.
function fillSculptTexFrom()
{
  const own = parseInt(stockDir(sculpt.dir).match(/lv_([0-9a-k])$/)?.[1] ?? '', 36);
  const others = missionNames.map((name, l) => [
    `data/level/lv_${l.toString(36)}`,
    `From ${name}`
  ]).filter(([dir], l) => l !== own && rom.assets.has(dir + '_TEX'));

  $('sculptTexFrom').replaceChildren(...selectOf([['', "This level's textures"], ...others], '').children);
  $('sculptTexFrom').onchange = () => ($('sculptTexFrom').value ? fillForeignPalette($('sculptTexFrom').value) : fillSculptPalette());
}

// Another level's flat ground textures this level lacks; a click adds one to the level and paints with it.
async function fillForeignPalette(from)
{
  const [tex, hmp] = await Promise.all([rom.read(from + '_TEX'), rom.read(from + '/hmp')]);
  const have = new Set(sculpt.texIds);
  const ids = parseTexTable(tex).slice(0, hmp.getUint16(0x1A)).filter((id) => id < PAINT_MARK && !have.has(id));
  const pal = $('sculptPalette');

  if ($('sculptTexFrom').value !== from)
    return;

  pal.replaceChildren(...[...new Set(ids)].map((id) => {
    const c = elem('canvas', { width: 64, height: 64, title: 'Add this texture to the level and paint with it', role: 'option' });

    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(decodeTerrainTex(sculpt.bank, id)), 64, 64), 0, 0);
    c.onclick = () => addSculptTex(id);

    return c;
  }));

  if (!ids.length)
    pal.append(elem('span', { className: 'dim', textContent: 'This level has all of them' }));
}

async function addSculptTex(bankIndex)
{
  const dir = sculpt.dir;
  const out = texAdd({ hmp: sculpt.base, tex: sculpt.texBytes }, bankIndex);

  if (out.tex !== sculpt.texBytes)
  {
    sculpt.base = out.hmp;
    sculpt.texBytes = out.tex;
    sculpt.texIds = parseTexTable(new DataView(out.tex.buffer));

    await historyGroup('Add texture', async () => {
      await editAsset(dir + '/hmp', () => writeHMP(out.hmp, sculpt.grid));
      await editAsset(dir + '_TEX', () => out.tex);

      for (const k of [...terrainCache.keys()])
        if (k.startsWith(dir + '|'))
          terrainCache.delete(k);
    });
  }

  $('sculptTexFrom').value = '';

  if ($('sculptTool').value !== 'blend')
    $('sculptTool').value = 'paint';

  sculpt.tex = out.id;
  sculpt.mix = [];
  fillSculptPalette();
}

// The level's terrain textures as swatches: a click picks one to paint with (and the Paint tool); the current one is outlined.
function fillSculptPalette() {
  const pal = $('sculptPalette');

  pal.textContent = '';
  $('sculptTexFrom').value = '';

  sculpt.texIds.forEach((id, k) => {
    if (id === undefined || id >= PAINT_MARK)
      return;

    const c = elem('canvas', { width: 64, height: 64, title: 'Paint with this texture (Ctrl+click: mix it in, each tile takes one at random)', role: 'option' });

    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(decodeTerrainTex(sculpt.bank, id)), 64, 64), 0, 0);
    c.dataset.tex = k;

    c.onclick = (e) => {
      if ($('sculptTool').value !== 'blend')
        $('sculptTool').value = 'paint';

      if ((e.ctrlKey || e.metaKey) && sculpt.tex != null && k !== sculpt.tex)
        sculpt.mix = sculpt.mix?.includes(k) ? sculpt.mix.filter((x) => x !== k) : [...(sculpt.mix ?? []), k];
      else {
        sculpt.mix = [];
        setSculptTex(k);
      }

      showSculptMix();
      sculptToolChanged();
    };

    pal.append(c);
  });

  setSculptTex(sculpt.tex);
  sculptToolChanged();
}

function setSculptTex(k)
{
  sculpt.tex = k;

  for (const c of $('sculptPalette').children)
    c.setAttribute('aria-selected', String(+c.dataset.tex === k));

  $('sculptPalette').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  showSculptMix();
}

// The textures mixed in with the picked one are outlined too.
function showSculptMix()
{
  for (const c of $('sculptPalette').children)
    c.classList.toggle('mix', !!sculpt.mix?.includes(+c.dataset.tex));
}

// Grid point under the cursor, with the stroke modifiers: Shift swaps raise and lower, Alt picks a texture.
function sculptHit(e)
{
  const terrain = root?.getObjectByName('terrain');
  const p = terrain?.visible && terrainRay(e, terrain);

  return p ? { gx: p.x * 2, gy: p.z * 2, swap: e.shiftKey, pick: e.altKey } : null;
}

// The live heights while sculpting, else the terrain's own, kept until its data changes.
function terrainHeights(terrain)
{
  if (sculpt)
    return sculpt;

  const { hmp } = terrain.userData.tiles;

  if (terrain.userData.heights?.hmp !== hmp)
    terrain.userData.heights = { hmp, grid: hmpGrid(hmp), scale: hmp.heightScale };

  return terrain.userData.heights;
}

// Where the cursor's ray meets the ground, in the terrain's space. It walks the height grid along the ray: testing the mesh's 400,000 triangles took over 30 ms a move.
function terrainRay(e, terrain)
{
  const { grid: g, scale } = terrainHeights(terrain);

  pick(e, []);
  terrain.updateWorldMatrix(true, false);

  const ray = raycaster.ray.clone().applyMatrix4(terrain.matrixWorld.clone().invert());

  if (!terrain.geometry.boundingBox)
    terrain.geometry.computeBoundingBox();

  const { min, max } = terrain.geometry.boundingBox;
  const span = [[ray.origin.x, ray.direction.x, min.x, max.x], [ray.origin.z, ray.direction.z, min.z, max.z]];
  let t0 = 0;
  let t1 = Infinity;

  for (const [from, dir, low, high] of span)
  {
    if (Math.abs(dir) < 1e-9) {
      if (from < low || from > high)
        return null;

      continue;
    }

    const a = (low - from) / dir;
    const b = (high - from) / dir;

    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }

  if (t0 > t1)
    return null;

  const point = new THREE.Vector3();
  const above = (t) => ray.at(t, point).y - groundAt(g.hts, g, scale, point.x, point.z);

  // Only a crossing from the camera's side counts: a ray can enter the map's edge already below the ground there.
  const side = Math.sign(above(0));
  const STEP = 0.04;

  for (let t = t0; t < t1; t += STEP)
  {
    const next = Math.min(t + STEP, t1);

    if (Math.sign(above(t)) !== side || Math.sign(above(next)) === side)
      continue;

    let lo = t;
    let hi = next;

    for (let k = 0; k < 12; k++)
    {
      const mid = (lo + hi) / 2;

      if (Math.sign(above(mid)) === side)
        lo = mid;
      else
        hi = mid;
    }

    return ray.at(hi, point).clone();
  }

  return null;
}

const inMap = (h) => h.gx >= 0 && h.gy >= 0 && h.gx <= sculpt.grid.W - 1 && h.gy <= sculpt.grid.H - 1;

// The brush outline draped on the ground under the cursor, coloured by tool.
const SCULPT_RING_COLORS = { raise: 0x6fdc6f, lower: 0xff7a5c, flatten: 0xe8d04a, smooth: 0x6fb8ff, paint: 0xd08cff, pick: 0xffffff, blend: 0xff9ad8 };
const sculptRing = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(65 * 3), 3)), new THREE.LineBasicMaterial({ depthTest: false, transparent: true }));

// A faint disc under the 1-pixel outline, so the brush reads on any ground: a fan from the centre (vertex 65) over the ring's points.
const sculptDisc = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(66 * 3), 3)).setIndex(Array.from({ length: 64 }, (_, k) => [65, k, k + 1]).flat()), new THREE.MeshBasicMaterial({
  depthTest: false,
  transparent: true,
  opacity: 0.18,
  side: THREE.DoubleSide
}));

sculptRing.add(sculptDisc);

for (const o of [sculptRing, sculptDisc]) {
  o.renderOrder = 20;
  o.frustumCulled = false;
}

const setRingColor = (tool) => [sculptRing, sculptDisc].forEach((o) => o.material.color.setHex(SCULPT_RING_COLORS[tool]));

// A point t (0-1) around the unit circle, or around the square of half-size 1.
function outlineAt(t, square)
{
  if (!square)
    return [Math.cos(t * Math.PI * 2), Math.sin(t * Math.PI * 2)];

  const c = [[1, 1], [-1, 1], [-1, -1], [1, -1], [1, 1]];
  const s = Math.min(3.9999, t * 4);
  const k = Math.floor(s);
  const f = s - k;

  return [c[k][0] + (c[k + 1][0] - c[k][0]) * f, c[k][1] + (c[k + 1][1] - c[k][1]) * f];
}

function sculptHover(e)
{
  const terrain = root?.getObjectByName('terrain');
  const h = sculptActive() && terrain ? sculptHit(e) : null;

  sculptRing.visible = !!h;

  if (!h)
    return;

  if (sculptRing.parent !== terrain.parent)
    terrain.parent.add(sculptRing);

  sculptRing.position.copy(terrain.position);
  sculptRing.quaternion.copy(terrain.quaternion);
  sculptRing.scale.copy(terrain.scale);

  const g = sculpt.grid;
  const r = +$('sculptRadius').value / 2;
  const x = h.gx / 2;
  const z = h.gy / 2;
  const a = sculptRing.geometry.attributes.position;
  const d = sculptDisc.geometry.attributes.position;
  const square = brushShape().square;

  for (let k = 0; k <= 64; k++) {
    const [ox, oz] = outlineAt(k / 64, square);
    const px = x + ox * r;
    const pz = z + oz * r;
    const py = groundAt(g.hts, g, sculpt.scale, px, pz);

    a.setXYZ(k, px, py, pz);
    d.setXYZ(k, px, py, pz);
  }

  d.setXYZ(65, x, groundAt(g.hts, g, sculpt.scale, x, z), z);
  a.needsUpdate = d.needsUpdate = true;
  setRingColor(brushTool(h));

  if (!inMap(h))
    return sculptStatus('Outside the map: the brush only changes the map');

  const flat = stroke && brushTool(h) === 'flatten' ? ` · flattening to ${(-sculpt.flat * sculpt.scale).toFixed(1)}` : '';

  sculptStatus(`Ground height ${(-groundAt(g.hts, g, sculpt.scale, x, z)).toFixed(1)}${flat}`);
}

canvas.addEventListener('pointermove', sculptHover);
const brushTool = (h) => (h.pick ? 'pick' : (h.swap ? { raise: 'lower', lower: 'raise' }[$('sculptTool').value] ?? $('sculptTool').value : $('sculptTool').value));

// Terrain-mode keys: 1-7 pick the tool, [ and ] shrink and grow the brush.
function sculptKey(e)
{
  const tools = [...document.querySelectorAll('[data-sculpt]')].map((b) => b.dataset.sculpt);
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1];

  if (e.ctrlKey || e.metaKey || e.altKey)
    return false;

  if (digit && tools[digit - 1])
    $('sculptTool').value = tools[digit - 1];
  else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    const r = $('sculptRadius');

    r.value = +r.value + (e.code === 'BracketLeft' ? -2 : 2);
    $('sculptRadiusVal').textContent = r.value;
  } else
    return false;

  setRingColor($('sculptTool').value);
  sculptToolChanged();

  return true;
}

// The palette shows only for the texture tools, keeping the panel short.
function sculptToolChanged()
{
  const blend = $('sculptTool').value === 'blend';

  $('sculptPalette').hidden = !['paint', 'pick', 'blend'].includes($('sculptTool').value);
  $('sculptTexFrom').hidden = $('sculptPalette').hidden;
  $('sculptFlatRow').hidden = $('sculptTool').value !== 'flatten';
  $('btnTriplanar').hidden = !blend;
  $('btnTriplanar').classList.toggle('on', sculptTriplanar);
  $('sculptStrength').closest('label').title = blend ? 'How much each brush step covers the ground with the texture' : "Height change per brush step, in the level's stored height units";

  for (const b of document.querySelectorAll('[data-sculpt]'))
    b.classList.toggle('on', b.dataset.sculpt === $('sculptTool').value);

  for (const b of document.querySelectorAll('[data-shape]'))
    b.classList.toggle('on', b.dataset.shape === $('sculptShape').value);
}

// Soft paint follows the slope (triplanar) instead of laying the texture flat from above, so cliffs don't stretch it.
let sculptTriplanar = false;

$('btnTriplanar').onclick = () => {
  sculptTriplanar = !sculptTriplanar;
  sculptToolChanged();
};

for (const [attr, input] of [['sculpt', 'sculptTool'], ['shape', 'sculptShape']])
  for (const b of document.querySelectorAll(`[data-${attr}]`))
    b.onclick = () => {
      $(input).value = b.dataset[attr];
      sculptToolChanged();
    };

sculptToolChanged();

// The map tiles a brush of radius r (grid steps) at grid point (gx, gy) can touch.
const brushBox = (g, gx, gy, r) => ({
  x0: Math.max(0, Math.floor((gx - r) / 4)),
  y0: Math.max(0, Math.floor((gy - r) / 4)),
  x1: Math.min(g.w - 1, Math.floor((gx + r) / 4)),
  y1: Math.min(g.h - 1, Math.floor((gy + r) / 4))
});

// Height brush on the grid (stored heights, Y-down), falling off smoothly to radius r: raise / lower move by amount at the centre, flatten
// and smooth blend toward flat / the neighbours' mean by mix at the centre.
// square: the brush covers a square of half-size r instead of a circle; hard: full strength to the edge instead of fading.
const brushDist = (dx, dy, square) => (square ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy));

function brushHeights(g, gx, gy, r, tool, { amount = 0, flat = 0, mix = 0, square = false, hard = false })
{
  const src = tool === 'smooth' ? g.hts.slice() : null;
  const at = (x, y) => src[Math.min(g.H - 1, Math.max(0, y)) * g.W + Math.min(g.W - 1, Math.max(0, x))];

  for (let y = Math.max(0, Math.floor(gy - r)); y <= Math.min(g.H - 1, Math.ceil(gy + r)); y++)
  {
    for (let x = Math.max(0, Math.floor(gx - r)); x <= Math.min(g.W - 1, Math.ceil(gx + r)); x++)
    {
      const d = brushDist(x - gx, y - gy, square);

      if (d > r)
        continue;

      let w = hard ? 1 : 1 - d / r;

      w = w * w * (3 - 2 * w);

      const i = y * g.W + x;

      if (tool === 'raise' || tool === 'lower')
      {
        const v = g.hts[i] + (tool === 'raise' ? -amount : amount) * w;
        const k = Math.abs(v) > 127.5 ? growHeightRange(v) : 1;

        amount *= k;
        g.hts[i] = v * k;
      }
      else if (tool === 'flatten')
        g.hts[i] += (flat - g.hts[i]) * Math.min(1, mix * w);
      else
        g.hts[i] += ((at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1)) / 4 - g.hts[i]) * Math.min(1, mix * w);

      g.hts[i] = Math.max(-128, Math.min(127, g.hts[i]));
    }
  }

  return brushBox(g, gx, gy, r);
}

// The largest height scale the ground grows to, about 4x the largest stock one (lv_i's 0.107).
const MAX_HEIGHT_SCALE = 0.4;

// Doubles the level's height scale until stored height v fits, rescaling everything held in stored steps so the ground keeps its shape
// in coarser steps; the water's level and waves follow on the next commit. Returns the factor applied to stored heights.
function growHeightRange(v)
{
  let k = 1;

  while (Math.abs(v * k) > 127.5 && sculpt.scale / (k / 2) <= MAX_HEIGHT_SCALE)
    k /= 2;

  if (k === 1)
    return 1;

  for (const a of [sculpt.grid.hts, sculpt.committed, ...sculpt.undo.map((u) => u.hts)])
    a.forEach((h, i) => (a[i] = h * k));

  sculpt.flat *= k;
  sculpt.waterK *= k;
  sculpt.scale = Math.fround(sculpt.scale / k);
  sculpt.regrid = true;
  new DataView(sculpt.base.buffer, sculpt.base.byteOffset).setFloat32(0x10, sculpt.scale);
  sculpt.notice = `Height range raised to ${+(127 * sculpt.scale).toFixed(1)}`;
  sculptRangeShow();

  return k;
}

// Paints texture on every tile whose centre is within the brush. A list of textures gives each tile one of them by a hash of its place, so
// going over a tile again keeps its pick.
function brushPaint(g, gx, gy, r, texture, square = false)
{
  const pick = (tx, ty) => (Array.isArray(texture) ? texture[(Math.imul(tx * 73856093 ^ ty * 19349663, 0x9E3779B1) >>> 0) % texture.length] : texture);

  for (let ty = 0; ty < g.h; ty++)
    for (let tx = 0; tx < g.w; tx++) {
      if (brushDist(tx * 4 + 2 - gx, ty * 4 + 2 - gy, square) <= r)
        g.tex[ty * g.w + tx] = pick(tx, ty);
    }

  return brushBox(g, gx, gy, r);
}

// A cell's working image for Soft paint (floats, so faint strokes add up): its current texture until a stroke changes it.
function cellImage(cell)
{
  if (!sculpt.cells.has(cell))
  {
    const paint = new DataView(sculpt.paintBytes.buffer, sculpt.paintBytes.byteOffset, sculpt.paintBytes.byteLength);

    sculpt.cells.set(cell, Float32Array.from(terrainTexRGBA(sculpt.bank, paint, sculpt.texIds[sculpt.grid.tex[cell]] ?? 0)));
  }

  return sculpt.cells.get(cell);
}

const imageBytes = (img) => Uint8Array.from(img, (v) => Math.max(0, Math.min(255, Math.round(v))));

// Soft paint: blends texture src (64x64 RGBA) into every cell image the brush covers, per texel, with the height brush's falloff times opacity.
// Texel (x, y) of a cell sits at grid point (cx * 4 + x / 16, cy * 4 + 4 - y / 16) (texture rows run opposite to z, as buildTerrain maps them).
// triplanar samples src by world position along the surface normal (top, X and Z projections, sharpness 4) so it follows cliffs and lines up
// across cells; otherwise it lies flat, one copy per cell. Returns the cells touched, or false.
function brushBlend(g, gx, gy, r, src, { opacity, square = false, hard = false, triplanar = false })
{
  const box = brushBox(g, gx, gy, r);
  const touched = [];

  const sample = (u, v) => {
    const x = ((Math.floor(u * 64) % 64) + 64) % 64;
    const y = ((Math.floor(v * 64) % 64) + 64) % 64;

    return (y * 64 + x) * 4;
  };

  for (let cy = box.y0; cy <= box.y1; cy++)
    for (let cx = box.x0; cx <= box.x1; cx++)
    {
      const cell = cy * g.w + cx;
      let img = null;

      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++)
        {
          const px = cx * 4 + (x + 0.5) / 16;
          const py = cy * 4 + 4 - (y + 0.5) / 16;
          const d = brushDist(px - gx, py - gy, square);

          if (d > r)
            continue;

          let w = hard ? 1 : 1 - d / r;

          w = w * w * (3 - 2 * w) * opacity;
          img ??= cellImage(cell);

          const o = (y * 64 + x) * 4;

          if (!triplanar)
          {
            for (let k = 0; k < 3; k++)
              img[o + k] += (src[o + k] - img[o + k]) * w;

            continue;
          }

          // World units: a grid step is 0.5, a cell (one texture repeat) is 2.
          const wx = px / 2;
          const wz = py / 2;
          const h = groundAt(g.hts, g, sculpt.scale, wx, wz);
          const nx = groundAt(g.hts, g, sculpt.scale, wx - 0.25, wz) - groundAt(g.hts, g, sculpt.scale, wx + 0.25, wz);
          const nz = groundAt(g.hts, g, sculpt.scale, wx, wz - 0.25) - groundAt(g.hts, g, sculpt.scale, wx, wz + 0.25);
          const a = [Math.abs(nx) ** 4, 0.5 ** 4, Math.abs(nz) ** 4];
          const sum = a[0] + a[1] + a[2];
          const top = sample(wx / 2, 1 - wz / 2);
          const side = sample(wz / 2, h / 2);
          const front = sample(wx / 2, h / 2);

          for (let k = 0; k < 3; k++)
          {
            const c = (a[0] * src[side + k] + a[1] * src[top + k] + a[2] * src[front + k]) / sum;

            img[o + k] += (c - img[o + k]) * w;
          }
        }

      if (img)
        touched.push(cell);
    }

  return touched.length ? touched : false;
}

const brushShape = () => ({ square: $('sculptShape').value === 'square' });

// Applies the panel's brush at grid point (gx, gy); returns the map tiles it may have changed ({ x0, y0, x1, y1 }) or false.
function brush(h)
{
  const { gx, gy } = h;
  const g = sculpt.grid;
  const r = +$('sculptRadius').value;
  const s = +$('sculptStrength').value;
  const tool = brushTool(h);

  if (tool === 'pick')
  {
    setSculptTex(g.tex[Math.min(g.h - 1, Math.max(0, Math.floor(gy / 4))) * g.w + Math.min(g.w - 1, Math.max(0, Math.floor(gx / 4)))]);

    return false;
  }

  if (tool === 'paint')
    return sculpt.tex != null && brushPaint(g, gx, gy, r, sculpt.mix?.length ? [sculpt.tex, ...sculpt.mix] : sculpt.tex, brushShape().square);

  return brushHeights(g, gx, gy, r, tool, { amount: s, flat: sculpt.flat, mix: s * 0.1, ...brushShape() });
}

// Atlas slots a sculpt mesh keeps free for Soft paint previews; a stroke that fills them rebuilds with twice as many.
const SOFT_PAINT_SPARE = 1024;

// Re-tiles the grid and updates the terrain mesh, in place for the tiles in box when the sculpt mesh allows it, else as a new mesh;
// returns the new HMP bytes (null when it does not fit).
function rebuildTerrain(box = null)
{
  let bytes;

  try {
    bytes = writeHMP(sculpt.base, sculpt.grid);
  } catch (err) {
    sculptStatus(err.message);
    sculptBudget(+$('sculptBudget').max);

    return null;
  }

  const hmp = parseHMP(new DataView(bytes.buffer));
  const terrain = root?.getObjectByName('terrain');

  if (!terrain)
    return bytes;

  if (sculpt.regrid)
    box = { x0: 0, y0: 0, x1: hmp.w - 1, y1: hmp.h - 1 };

  sculpt.regrid = false;

  if (box && terrain.userData.update?.(hmp, box)) {
    terrain.userData.tiles = { hmp, texIds: sculpt.texIds };
    sculptBudget(hmp.tiles.length);

    return bytes;
  }

  // A new mesh rather than a geometry swap: the WebGPU renderer keeps drawing a mesh's first geometry.
  const paint = new DataView(sculpt.paintBytes.buffer, sculpt.paintBytes.byteOffset, sculpt.paintBytes.byteLength);
  const t = buildTerrain(hmp, sculpt.texIds, sculpt.bank, paint, sculpt.spare ?? SOFT_PAINT_SPARE);

  // A node material's clone drops its map, so the atlas is set again here.
  const material = terrain.material.clone();

  material.map = $('optTex').checked ? t.map : null;

  const mesh = new THREE.Mesh(t.g, material);

  mesh.name = 'terrain';
  mesh.userData = { ...terrain.userData, terrain: t.map, tiles: { hmp, texIds: sculpt.texIds }, update: t.update, paintCell: t.paintCell };
  mesh.position.copy(terrain.position);
  mesh.quaternion.copy(terrain.quaternion);
  mesh.scale.copy(terrain.scale);
  terrain.parent.add(mesh);
  terrain.removeFromParent();

  if (sculpt.built) {
    terrain.geometry.dispose();
    terrain.material.dispose();
    terrain.userData.terrain?.dispose();
  }

  sculpt.built = true;
  texCache.set('terrain', { map: t.map });
  sculptBudget(hmp.tiles.length);

  return bytes;
}

// Ground height (game units, Y-down) at world x/z, bilinear on a grid's 0.5-unit vertex spacing.
function groundAt(hts, g, scale, wx, wz)
{
  const fx = Math.min(g.W - 1, Math.max(0, wx * 2));
  const fz = Math.min(g.H - 1, Math.max(0, wz * 2));
  const x0 = Math.min(g.W - 2, Math.floor(fx));
  const z0 = Math.min(g.H - 2, Math.floor(fz));
  const tx = fx - x0;
  const tz = fz - z0;
  const at = (x, z) => hts[z * g.W + x];

  return ((at(x0, z0) * (1 - tx) + at(x0 + 1, z0) * tx) * (1 - tz) + (at(x0, z0 + 1) * (1 - tx) + at(x0 + 1, z0 + 1) * tx) * tz) * scale;
}

// Placed objects (DAT type 0) keep their height above the ground: each one moves by however much the ground under it moved since
// the last commit (undo moves them back). NPCs that the game drops onto the terrain itself are moved too, which is harmless.
async function followGround(before) {
  const g = sculpt.grid;
  const scale = new DataView(sculpt.base.buffer).getFloat32(0x10);
  const dat = parseDAT(await rom.read(sculpt.dir + '/dat'));
  const moves = [];

  for (const it of dat.items)
  {
    if (it.type !== 0)
      continue;

    const d = groundAt(g.hts, g, scale, it.pos[0], it.pos[2]) - groundAt(before, g, scale, it.pos[0], it.pos[2]);

    if (Math.abs(d) > 1e-4)
      moves.push([it, d]);
  }

  if (!moves.length)
    return;

  await editAsset(sculpt.dir + '/dat', (bytes) => {
    const dv = dvOf(bytes);

    for (const [it, d] of moves)
      dv.setFloat32(it.offset + 0x14, it.pos[1] + d);
  });

  const byOffset = new Map(moves.map(([it, d]) => [it.offset, d]));

  root?.traverse((o) => {
    const it = o.userData.placedItem ?? (o.parent?.name === 'markers' && o.userData.item);
    const d = it && byOffset.get(it.offset);

    if (!d)
      return;

    if (o.matrixAutoUpdate)
      o.position.y += d;
    else { o.matrix.elements[13] += d; o.matrixWorldNeedsUpdate = true; }

    it.pos[1] += d;
  });
}

async function commitTerrain(bytes) {
  if (!bytes)
    return;

  const waterK = sculpt.waterK;

  sculpt.waterK = 1;

  await historyGroup('Terrain', async () => {
    await editAsset(sculpt.dir + '/hmp', () => bytes);

    // Water level and wave height are in stored height steps, so they follow a grown height range.
    const w = waterK !== 1 && datWaterGet(await rom.read(sculpt.dir + '/dat'));

    if (w?.on)
      await editAsset(sculpt.dir + '/dat', (b) => datWaterSet(b, {
        ...w,
        level: Math.round(w.level * waterK),
        waves: Math.max(1, Math.round(w.waves * waterK))
      }));

    // Level lights keep their height in stored steps too.
    if (waterK !== 1 && lightsLevel)
      await lightsLevelAdjust(lightsLevel.level, { ky: waterK, withGame: stockDir(sculpt.dir) === sculpt.dir }, 'Terrain');

    for (const k of [...terrainCache.keys()])
      if (k.startsWith(sculpt.dir + '|'))
        terrainCache.delete(k);

    if ($('optFollow').checked)
      await followGround(sculpt.committed);
  });

  sculpt.committed = sculpt.grid.hts.slice();
  showTileGrid();
  paintBudgetShow();
}

// Heightmap as an 8-bit grey PNG, one pixel per grid point (the 256 stored height steps); white is high (game Y is down).
function exportHeightmap()
{
  const g = sculpt.grid;
  const c = elem('canvas');

  c.width = g.W;
  c.height = g.H;

  const img = new ImageData(g.W, g.H);

  g.hts.forEach((v, i) => {
    const p = 127 - Math.round(v);

    img.data.set([p, p, p, 255], i * 4);
  });

  c.getContext('2d').putImageData(img, 0, 0);
  c.toBlob((b) => saveBlob(b, `${sculpt.dir.split('/').pop()}_heightmap.png`), 'image/png');
}

async function importHeightmap() {
  const file = await pickImage();

  if (!file || !sculpt)
    return;

  const g = sculpt.grid;
  const c = elem('canvas');

  c.width = g.W;
  c.height = g.H;

  const ctx = c.getContext('2d');

  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(await createImageBitmap(file), 0, 0, g.W, g.H);

  const px = ctx.getImageData(0, 0, g.W, g.H).data;

  sculpt.undo.push({ hts: g.hts.slice(), tex: g.tex.slice() });

  for (let i = 0; i < g.hts.length; i++)
    g.hts[i] = 127 - (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;

  const bytes = rebuildTerrain();

  if (!bytes)
  {
    const u = sculpt.undo.pop();

    g.hts.set(u.hts);
    g.tex.set(u.tex);
    rebuildTerrain();
    alert('That heightmap needs more distinct terrain tiles than the level can hold. A smoother image uses fewer.');

    return;
  }

  await commitTerrain(bytes);
}

// Map size: while its button is on, the map's outline and the flight area show a handle in the middle of each side, and the brush rests.
// Dragging a map side out grows that side by whole cells (2 units). 128 cells a side is what has been flown in the game.
const MAP_MAX = 128;
const mapLineMat = new THREE.LineBasicMaterial({ color: 0xe8b84a, depthTest: false, transparent: true });
const mapHandleMat = new THREE.MeshBasicMaterial({ color: 0xe8b84a, depthTest: false, transparent: true });
let mapSizeOn = false;
let mapSizing = null;
let mapDrag = null;
let mapFlightShown = false;

// The map handles sit this far outside the edge, clear of a flight area side on the edge itself.
const MAP_HANDLE_OUT = 3;

// The map's outline in game space with add[side] more cells on its -X, +X, -Z and +Z sides.
const mapRect = (m) => [-m.add[0] * 2, (m.w + m.add[1]) * 2, -m.add[2] * 2, (m.h + m.add[3]) * 2];

function mapSizingDraw()
{
  const [x0, x1, z0, z1] = mapRect(mapSizing);
  const [W, H] = [mapSizing.w * 2, mapSizing.h * 2];
  const at = (x, z) => new THREE.Vector3(x, levelHeight(Math.min(Math.max(x, 0), W), Math.min(Math.max(z, 0), H)) - 0.3, z);
  const ring = [];

  for (const [ax, az, bx, bz] of [[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]])
  {
    const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));

    for (let i = 0; i < n; i++)
      ring.push(at(ax + (bx - ax) * i / n, az + (bz - az) * i / n));
  }

  ring.push(ring[0].clone());
  setOutline(mapSizing.line, ring);

  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;
  const o = MAP_HANDLE_OUT;

  [[x0 - o, mz], [x1 + o, mz], [mx, z0 - o], [mx, z1 + o]].forEach(([x, z], k) => mapSizing.handles[k].position.copy(at(x, z)));

  // The flight area keeps its distance from the edges, so it moves with them.
  if (flightArea)
  {
    setOutline(flightArea.line, flightOutline(flightArea.insets));
    placeFlightHandles();
  }
}

// Sides dragged out are kept and applied when the outline goes: Map size turned off, terrain editing left or the level reloaded.
function mapSizingShow()
{
  const pending = mapSizing?.add.some(Boolean) ? mapSizing : null;

  mapSizing?.group.removeFromParent();
  mapSizing = null;

  if (pending)
    return void growMapSides(pending);

  $('btnMapSize').classList.toggle('on', mapSizeOn);

  const world = root?.getObjectByName('markers')?.parent;
  const on = mapSizeOn && !!sculpt && !!world;

  // The Water, fog and clouds panel shows the flight area too; only the box shown here is taken down.
  if (on || mapFlightShown)
    flightAreaShow(on);

  mapFlightShown = on;

  if (!on)
    return;

  const group = new THREE.Group();
  const line = outlineLine(mapLineMat);

  line.renderOrder = 11;
  group.add(line);

  const handles = [0, 1, 2, 3].map(() => {
    const h = new THREE.Mesh(cornerGeo, mapHandleMat);

    h.renderOrder = 10;
    group.add(h);

    return h;
  });

  world.add(group);
  mapSizing = { group, line, handles, add: [0, 0, 0, 0], dir: sculpt.dir, w: sculpt.grid.w, h: sculpt.grid.h, level: lightsLevel?.level };
  mapSizingDraw();
  sculptStatus(`Map ${sculpt.grid.w} x ${sculpt.grid.h} cells: drag a yellow side out to grow it, a red one to move the flight area`);
}

// The point under the cursor on the level-space plane at height y.
function dragPlanePoint(e, y)
{
  const r = canvas.getBoundingClientRect();

  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);

  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), root.localToWorld(new THREE.Vector3(0, y, 0)));
  const w = raycaster.ray.intersectPlane(plane, new THREE.Vector3());

  return w && root.worldToLocal(w);
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !mapSizing)
    return;

  const h = pick(e, mapSizing.handles);

  if (!h)
    return;

  mapDrag = { side: mapSizing.handles.indexOf(h.object), y: h.object.position.y };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}, true);
canvas.addEventListener('pointermove', (e) => {
  if (!mapDrag)
    return;

  e.stopImmediatePropagation();

  const l = dragPlanePoint(e, mapDrag.y);

  if (!l)
    return;

  const { side } = mapDrag;
  const add = mapSizing.add;
  const along = side < 2 ? l.x : l.z;
  const span = side < 2 ? mapSizing.w : mapSizing.h;
  const out = (side % 2 ? along - span * 2 : -along) / 2 - MAP_HANDLE_OUT / 2;

  add[side] = Math.max(0, Math.min(Math.round(out), MAP_MAX - span - add[side ^ 1]));
  mapSizingDraw();
  sculptStatus(`Map ${mapSizing.w + add[0] + add[1]} x ${mapSizing.h + add[2] + add[3]} cells, made when you turn Map size off`);
}, true);
canvas.addEventListener('pointerup', (e) => {
  if (!mapDrag)
    return;

  e.stopImmediatePropagation();
  mapDrag = null;
  controls.enabled = true;
}, true);

// The cutscenes that play over a level: a mod level's own (named after its folder), a stock level's idN files.
function levelCutscenes(dir)
{
  const ml = modLevelOf(dir);
  const n = parseInt(dir.split('/lv_')[1], 36);
  const kinds = [['intro', 'Intro'], ['extro', 'Extro'], ['special', 'Ending ceremony']];

  return kinds.map(([kind, label]) => [ml ? `data/cuts/${ml.folder}_${kind}` : `data/cuts/id${n}_${kind}`, label])
    .filter(([path]) => (ml || n <= 15 || n === 19) && rom.assets.has(path));
}

// Grows the map by add cells on its -X, +X, -Z and +Z sides as one undo step. The game reads the ground from world (0, 0), so growing -X or
// -Z moves everything in the level over with the old ground: objects, paths and areas, the ground's lights, the level's cutscenes (and
// their snapshots) and its level light presets.
async function growMapSides({ dir, w, h, level, add: [l, r, t, b] })
{

  const dx = l * 2;
  const dz = t * 2;
  const label = `Map size ${w + l + r} x ${h + t + b}`;

  try {
    await historyGroup(label, async () => {
      await editAsset(dir + '/hmp', (bytes) => hmpShiftLights(hmpResize(bytes, w + l + r, h + t + b, l, t), dx, dz), label);

      if (!dx && !dz)
        return;

      await editAsset(dir + '/dat', (bytes) => datShift(bytes, dx, dz), label);

      for (const [path] of levelCutscenes(dir))
      {
        await editAsset(path, (bytes) => cutsceneShift(bytes, dx, dz), label);

        const doc = await readAuthoring(path);
        const snaps = Object.values(doc.tracks).flatMap((tr) => tr.snaps ?? []);

        for (const s of snaps)
          s.p = [s.p[0] + dx * 4, s.p[1], s.p[2] + dz * 4];

        if (snaps.length)
          await writeJson(authoringPath(path), doc, label);
      }

      if (level != null)
        await lightsLevelAdjust(level, { dx, dz, withGame: stockDir(dir) === dir }, label);
    });
  } catch (e) {
    alert(e.message);

    return;
  }

  for (const k of [...terrainCache.keys()])
    if (k.startsWith(dir + '|'))
      terrainCache.delete(k);

  if (selected === dir)
    await reloadLevel(dir);
}

let stroke = null;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !sculptActive())
    return;

  const h = sculptHit(e);

  if (!h)
    return;

  canvas.setPointerCapture(e.pointerId);

  const g = sculpt.grid;

  sculpt.undo.push({ hts: g.hts.slice(), tex: g.tex.slice() });

  if (sculpt.undo.length > 30)
    sculpt.undo.shift();

  // Flatten levels to the typed height (shown up-positive, stored Y-down), else to the ground where the stroke starts.
  const typed = $('sculptFlat').value;
  const cx = Math.min(g.W - 1, Math.max(0, Math.round(h.gx)));
  const cy = Math.min(g.H - 1, Math.max(0, Math.round(h.gy)));

  sculpt.notice = '';
  sculpt.flat = typed !== '' && Number.isFinite(+typed) ? -typed / sculpt.scale : g.hts[cy * g.W + cx];

  if (Math.abs(sculpt.flat) > 127.5)
    growHeightRange(sculpt.flat);

  sculpt.flat = Math.max(-128, Math.min(127, sculpt.flat));
  stroke = { last: h, dirty: false, queued: false, box: null };
  strokeStep(h);
});

// Shows the stroke's cell images on the terrain; a mesh without room for them (the level view's, or one whose spare slots ran out) is rebuilt with more.
function previewCells(cells)
{
  const show = (list) => {
    const terrain = root?.getObjectByName('terrain');

    return !terrain || list.every((c) => terrain.userData.paintCell?.(c, imageBytes(sculpt.cells.get(c))));
  };

  if (show(cells))
    return;

  if (root.getObjectByName('terrain').userData.paintCell)
    sculpt.spare = Math.max(SOFT_PAINT_SPARE, (sculpt.spare ?? 0) * 2, sculpt.cells.size * 2);

  rebuildTerrain();
  show([...sculpt.cells.keys()]);
}

function softPaintStep(h)
{
  if (sculpt.tex == null)
    return;

  const g = sculpt.grid;
  const id = sculpt.texIds[sculpt.tex];

  if (sculpt.srcId !== id) {
    sculpt.src = decodeTerrainTex(sculpt.bank, id);
    sculpt.srcId = id;
  }

  const touched = brushBlend(g, h.gx, h.gy, +$('sculptRadius').value, sculpt.src, {
    opacity: +$('sculptStrength').value / 20,
    triplanar: sculptTriplanar,
    ...brushShape()
  });

  if (!touched)
    return;

  stroke.cells ??= new Set();
  touched.forEach((c) => stroke.cells.add(c));
  stroke.dirty = true;
  previewCells(touched);
}

// Bakes a Soft paint stroke into the level (HMP, _TEX and the painted textures) as one undo step; a stroke the level can't hold is dropped
// (false, the reason in sculpt.notice).
async function commitSoftPaint(cells)
{
  const dir = sculpt.dir;
  const images = new Map([...cells].map((c) => [c, imageBytes(sculpt.cells.get(c))]));
  let out;

  try {
    out = paintApply({ hmp: sculpt.base, tex: sculpt.texBytes, paint: sculpt.paintBytes, grid: sculpt.grid, bank: sculpt.bank, cells: images });
  } catch (err) {
    sculpt.notice = err.message;
  }

  sculpt.cells.clear();

  if (!out)
  {
    rebuildTerrain();
    sculptStatus('');

    return false;
  }

  sculpt.base = out.hmp;
  sculpt.texBytes = out.tex;
  sculpt.paintBytes = out.paint;
  sculpt.texIds = parseTexTable(new DataView(out.tex.buffer));

  await historyGroup('Soft paint', async () => {
    await editAsset(dir + '/hmp', () => out.hmp);
    await editAsset(dir + '_TEX', () => out.tex);
    await editAsset(paintPath(dir), () => out.paint);

    for (const k of [...terrainCache.keys()])
      if (k.startsWith(dir + '|'))
        terrainCache.delete(k);
  });

  rebuildTerrain();
  paintBudgetShow();

  return true;
}

// The stroke's tiles so far: a step over the tile limit leaves the mesh behind, so the next one updates everything since the stroke began.
function strokeStep(h)
{
  if (brushTool(h) === 'blend')
    return softPaintStep(h);

  const b = brush(h);

  if (!b)
    return;

  const u = stroke.box;

  stroke.box = u ? { x0: Math.min(u.x0, b.x0), y0: Math.min(u.y0, b.y0), x1: Math.max(u.x1, b.x1), y1: Math.max(u.y1, b.y1) } : b;
  stroke.dirty = true;
  stroke.bytes = rebuildTerrain(stroke.box);
  updateTileGrid(b);
}

canvas.addEventListener('pointermove', (e) => {
  if (!stroke || !sculptActive())
    return;

  stroke.last = sculptHit(e) ?? stroke.last;

  if (stroke.queued)
    return;

  stroke.queued = true;

  requestAnimationFrame(() => {
    if (!stroke)
      return;

    stroke.queued = false;
    strokeStep(stroke.last);
  });
});

canvas.addEventListener('pointerup', async (e) => {
  if (!stroke || e.button !== 0)
    return;

  const s = stroke;

  stroke = null;

  if (!s.dirty)
    return;

  if (s.cells)
    return commitSoftPaint(s.cells);

  if (!s.bytes)
  {
    // Over the tile limit: drop the stroke.
    const u = sculpt.undo.pop();

    sculpt.grid.hts.set(u.hts);
    sculpt.grid.tex.set(u.tex);
    rebuildTerrain();
    sculpt.notice = 'That stroke needed more ground tiles than a level holds, so it was undone';
    sculptStatus('');

    return;
  }

  const before = sculpt.undo.at(-1).tex;
  const painted = [];

  sculpt.grid.tex.forEach((t, i) => t !== before[i] && painted.push(i));
  await commitTerrain(s.bytes);

  if (painted.length)
    flashTiles(painted);
});

// Tile outlines draped on the ground (terrain-local, like the mesh), for the given tile indices.
const tileGridMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthTest: false });
const tileFlashMat = new THREE.LineBasicMaterial({ color: 0xe8b84a, depthTest: false });

// Tile t's outline (16 segments along its edge grid points) into pos at float offset o.
function writeTileOutline(pos, o, t)
{
  const g = sculpt.grid;
  const pt = (x, y, at) => pos.set([x / 2, g.hts[Math.min(g.H - 1, y) * g.W + Math.min(g.W - 1, x)] * sculpt.scale, y / 2], at);
  const x0 = (t % g.w) * 4;
  const y0 = Math.floor(t / g.w) * 4;

  for (let k = 0; k < 4; k++) {
    for (const [ax, ay, bx, by] of [
      [x0 + k, y0, x0 + k + 1, y0],
      [x0 + k, y0 + 4, x0 + k + 1, y0 + 4],
      [x0, y0 + k, x0, y0 + k + 1],
      [x0 + 4, y0 + k, x0 + 4, y0 + k + 1]
    ])
    {
      pt(ax, ay, o);
      pt(bx, by, o + 3);
      o += 6;
    }
  }
}

const TILE_OUTLINE_FLOATS = 16 * 6;

function tileOutline(tiles, material)
{
  const terrain = root?.getObjectByName('terrain');
  const pos = new Float32Array(tiles.length * TILE_OUTLINE_FLOATS);

  tiles.forEach((t, i) => writeTileOutline(pos, i * TILE_OUTLINE_FLOATS, t));

  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)), material);

  lines.renderOrder = 19;
  lines.frustumCulled = false;
  lines.position.copy(terrain.position);
  lines.quaternion.copy(terrain.quaternion);
  lines.scale.copy(terrain.scale);
  terrain.parent.add(lines);

  return lines;
}

let tileGrid = null;

function showTileGrid()
{
  tileGrid?.removeFromParent();
  tileGrid?.geometry.dispose();
  tileGrid = $('optTileGrid').checked && sculptActive() && root?.getObjectByName('terrain') ? tileOutline([...sculpt.grid.tex.keys()], tileGridMat) : null;
}

// During a stroke the grid follows the ground: the tiles in box, and one around it (their edges share the changed points), rewritten in place.
function updateTileGrid(box)
{
  if (!tileGrid)
    return;

  const g = sculpt.grid;
  const pos = tileGrid.geometry.attributes.position;

  for (let ty = Math.max(0, box.y0 - 1); ty <= Math.min(g.h - 1, box.y1 + 1); ty++)
  {
    for (let tx = Math.max(0, box.x0 - 1); tx <= Math.min(g.w - 1, box.x1 + 1); tx++)
    {
      const t = ty * g.w + tx;

      writeTileOutline(pos.array, t * TILE_OUTLINE_FLOATS, t);
    }
  }

  pos.needsUpdate = true;
}

$('optTileGrid').onchange = showTileGrid;

// The tiles a paint stroke changed, outlined for a moment (a near-identical texture is otherwise hard to see).
function flashTiles(tiles) {
  const lines = tileOutline(tiles, tileFlashMat);

  setTimeout(() => {
    lines.removeFromParent();
    lines.geometry.dispose();
  }, 1500);
}

const needSculpt = (fn) => () => (sculpt ? fn() : ($('sculptInfo').textContent = 'This level has no terrain to edit.'));
$('btnHeightOut').onclick = needSculpt(exportHeightmap);
$('btnHeightIn').onclick = needSculpt(importHeightmap);

$('btnMapSize').onclick = needSculpt(() => {
  mapSizeOn = !mapSizeOn;
  sculptRing.visible = false;
  controls.mouseButtons.LEFT = mapSizeOn ? THREE.MOUSE.ROTATE : null;
  mapSizingShow();
});

for (const id of ['sculptRadius', 'sculptStrength'])
  $(id).oninput = () => ($(id + 'Val').textContent = $(id).value);

// A level's cutscenes are picked from its Scene panel: intro / extro (cutscene N plays over lv_N), the ending ceremony (id3_special, which
// the medal screen plays on level 3, stage 2), and the in-mission camera placements (subtype 0x26) the mission script cuts to by name.
let cutLevel = null;

function fillCutPick(dir)
{
  // A refill under the open cutscene keeps it picked while its entry is rebuilt.
  const open = cut && cutLevel === dir ? $('cutPick').value : '';

  cutLevel = dir;

  const ml = modLevelOf(dir);
  const n = parseInt(dir.split('/lv_')[1], 36);
  const files = [];

  for (const [kind, label] of [['intro', 'Intro'], ['extro', 'Extro'], ['special', 'Ending ceremony']])
  {
    const path = ml ? `data/cuts/${ml.folder}_${kind}` : `data/cuts/id${n}_${kind}`;

    if ((ml || n <= 15 || n === 19) && rom.assets.has(path))
      files.push([`cut:${path}`, n === 19 ? 'Factor 5 logo' : label]);
  }

  const camItems = (root?.getObjectByName('markers')?.children ?? []).map((m) => m.userData.item).filter((it) => it.type === 0 && it.sub === 0x26);

  const opt = ([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`;

  cutSeqs.clear();
  cutCrawl = null;

  // The level's opening crawl plays before its intro (stock chapter levels and mod levels; see levelCrawl).
  let seqsNow = [];
  let crawlOpt = null;

  const fill = (seqs = seqsNow) => {
    seqsNow = seqs;

    const cuts = [...(crawlOpt ? [crawlOpt] : []), ...files];
    const keep = $('cutPick').value || open;

    $('cutPick').innerHTML = opt(['', 'None (Level Editor)']) + (cuts.length ? `<optgroup label="Cutscenes">${cuts.map(opt).join('')}</optgroup>` : '')
      + (seqs.length ? `<optgroup label="In-mission sequences">${seqs.map(opt).join('')}</optgroup>` : '');

    $('cutPick').value = keep;

    if ($('cutPick').selectedIndex < 0)
      $('cutPick').selectedIndex = 0;

    if (cut?.crawl)
      $('cutPick').value = 'crawl';

    $('cutPickHead').hidden = $('cutPickRow').hidden = false;
    syncCutPickTools();
  };

  fill([]);

  const crawlRead = levelCrawl(dir).then((lc) => {
    if (cutLevel !== dir || !lc)
      return;

    cutCrawl = lc;
    crawlOpt = ['crawl', 'Opening crawl'];
    fill();
  });

  // The sequences need the camera records' next-item links, read from the level file.
  if (!camItems.length)
    return crawlRead;

  return Promise.all([
    crawlRead,
    rom.read(dir + '/dat').then((dv) => {
      if (cutLevel !== dir)
        return;

      const recs = camItems.map((it) => camRecord(it, dv));
      const byName = new Map(recs.map((r) => [r.it.name, r]));
      const linked = new Set(recs.map((r) => r.next));

      fill(recs.filter((r) => !linked.has(r.it.name)).map((r) => {
        const chain = seqChain(r, byName);
        const unused = SEQ_UNUSED.has(`${dir.split('/').pop()}:${r.it.name}`) ? ', unused' : '';

        cutSeqs.set(`seq:${r.it.index}`, chain);

        return [
          `seq:${r.it.index}`,
          chain.length > 1 || unused ? `${r.it.name} (${chain.length > 1 ? chain.length + ' shots' : ''}${chain.length > 1 ? unused : unused.slice(2)})` : r.it.name
        ];
      }));
    })
  ]);
}

// The level's sequences by list value (each its chain of camera records), and its crawl if it has one.
const cutSeqs = new Map();
let cutCrawl = null;

function syncCutPickTools()
{
  const v = $('cutPick').value;
  const chain = cutSeqs.get(v);

  $('cutSeqNameRow').hidden = !chain;

  if (chain)
    $('cutSeqName').value = chain[0].it.name;

  $('cutDel').hidden = !chain && !(v === 'crawl' && (cutCrawl?.level || cutCrawl?.exists));
}

// Refills the list after the level changed, then opens that entry.
async function reopenCutPick(value)
{
  await showLevel(cutLevel, true);
  await fillCutPick(cutLevel);
  $('cutPick').value = value;
  await $('cutPick').onchange();
}

async function addCutSequence()
{
  const { index } = await addSeqCamera(cutLevel, 'Sequence');

  await reopenCutPick(`seq:${index}`);

  if (!cutEditing)
    $('cutEdit').click();
}

async function addCutCrawl()
{
  await saveCrawl(await levelCrawl(cutLevel, true), 'New');
  await reopenCutPick('crawl');

  if (!cutEditing)
    $('cutEdit').click();
}

// The small menu of things to add, opened above the button that asked; rows are [label, note, action]. A second click closes it.
let addMenuFor = null;

// at: [x, y] in the page to open the menu there (where something was clicked in the view) instead of above the button.
function toggleAddMenu(button, rows, at = null)
{
  const menu = $('cutAddMenu');
  const open = menu.hidden || addMenuFor !== button;

  addMenuFor?.setAttribute('aria-expanded', false);
  menu.hidden = !open;
  addMenuFor = open ? button : null;
  button.setAttribute('aria-expanded', open);

  if (!open)
    return;

  menu.replaceChildren(...rows.map(([label, note, add]) => elem('button', {
    onclick: () => {
      menu.hidden = true;
      add();
    }
  }, elem('span', { textContent: label }), elem('small', { textContent: note }))));

  const b = button.getBoundingClientRect();

  if (at)
  {
    menu.style.left = `${Math.max(10, Math.min(at[0] + 8, innerWidth - menu.offsetWidth - 10))}px`;
    menu.style.top = `${Math.max(10, Math.min(at[1] + 8, innerHeight - menu.offsetHeight - 10))}px`;

    return;
  }

  menu.style.left = `${Math.max(10, b.right - menu.offsetWidth)}px`;
  menu.style.top = `${Math.max(10, b.top - menu.offsetHeight - 6)}px`;
}

$('cutAdd').onclick = () => {
  const rows = [['Mid-mission sequence', 'Camera shots a trigger area or rule can start', addCutSequence]];

  if (!cutCrawl && modLevelOf(cutLevel))
    rows.push(['Opening crawl', 'Story text that scrolls before the intro', addCutCrawl]);

  toggleAddMenu($('cutAdd'), rows);
};

document.addEventListener('pointerdown', (e) => {
  if (!$('cutAddMenu').hidden && !e.target.closest('#cutAddMenu') && !addMenuFor?.contains(e.target))
    $('cutAddMenu').hidden = true;
}, true);

async function deleteCutSequence(chain)
{
  const dir = cutLevel;
  const names = chain.map((r) => r.it.name);
  const named = names.find((n) => scriptFinds(n, dir));

  if (named)
    return alert(`The game looks "${named}" up by name, so this sequence can't be deleted.`);

  if (!confirm(`Delete the sequence "${names[0]}"${names.length > 1 ? ` and its ${names.length} shots` : ''}? Trigger areas and rules that start it will stop working.`))
    return;

  try {
    await historyGroup(`Delete ${names[0]}`, async () => {
      await editAsset(dir + '/dat', (b) => chain.map((r) => r.it.index).sort((x, y) => y - x).reduce(datRemoveUnit, b));

      const text = await virtualText(SHOT_LINKS);
      const left = shotDropCameras(text, dir.split('/').pop(), names);

      if (left !== text)
        await editText(SHOT_LINKS, left, `No camera shot: ${names[0]}`);
    });
  } catch (e) {
    return alert(`${e.message}, so it cannot be deleted.`);
  }

  await showLevel(dir, true);
}

async function deleteCutCrawl()
{
  const dir = cutLevel;
  const ctx = await levelCrawl(dir);

  if (!confirm(`Delete this opening crawl? ${ctx.level ? 'The level will start without one.' : "The game's original crawl comes back."}`))
    return;

  await historyGroup('Delete opening crawl', async () => {
    for (const p of [CRAWL_PATH(ctx.name), crawlBackdrop(ctx.name), crawlDat(ctx.name)])
      if (edits.has(p))
        await editAsset(p, () => new Uint8Array(0), 'Delete opening crawl');

    if (ctx.level)
      await editModLevels((levels) => {
        levels.find((x) => x.folder === ctx.level.folder).crawl = false;
      }, 'No opening crawl');
  });

  await showLevel(dir, true);
}

$('cutDel').onclick = () => {
  const v = $('cutPick').value;

  return v === 'crawl' ? deleteCutCrawl() : deleteCutSequence(cutSeqs.get(v));
};

$('cutSeqName').onchange = async () => {
  const v = $('cutPick').value;
  const first = cutSeqs.get(v)[0].it;

  try {
    await renameObject(first, $('cutSeqName').value.trim(), cutLevel);
    await reopenCutPick(v);
  } catch (e) {
    alert(e.message);
    syncCutPickTools();
  }
};

// In-mission camera sequences (func_800C7884 from the level script -> func_800FB2F8; traced 2026-10-19). A camera item (DAT 0/0x26) holds
// for +0x60 seconds; +0x64 / +0x68 are item-relative offsets to its target's and the next item's names ("-" for none). With a spawned
// target the camera stays put and aims at it every frame (func_8004E140: yaw atan2(-dx, dz), pitch asin(dy / |d|), no roll); without one
// it keeps the item's rotation. The next item is another camera (an instant cut), a restart point or nothing, which ends the sequence.
// The view letterboxes to 170 of 224 lines with the FOV going 65 -> 49.33 (65 * 170 / 224).
const datStr = (dv, at) => {
  let s = '';

  for (let c; at < dv.byteLength && (c = dv.getUint8(at)); at++)
    s += String.fromCharCode(c);

  return s;
};

function camRecord(it, dv)
{
  const o = it.offset;

  const name = (k) => {
    const rel = dv.getUint32(o + k);

    // Item-relative and 32-bit: a name earlier in the file is reached by wrapping.
    return rel ? datStr(dv, (o + rel) % 0x100000000) : '-';
  };

  return { it, hold: dv.getFloat32(o + 0x60), target: name(0x64), next: name(0x68) };
}

function seqChain(first, byName)
{
  const chain = [first];

  for (let r = byName.get(first.next); r && !chain.includes(r) && chain.length < 16; r = byName.get(r.next))
    chain.push(r);

  return chain;
}

// Each sequence's speech and music, from the level scripts (playObjectiveVoiceLine2 ids in call order; func_800C7D98 cue n -> song
// D_8010B304[n]: 0 0x35, 3 0x59, 4 0x3C, 6 0x39, 7 0x3B), keyed by level and starting camera. lv_g's lines are its all-three-saved win and
// its usual loss (others: win 385 alone; loss 58 + 323, or 619 + 58). lv_2 Camera_01-03 and lv_9 Camera_Gen have none.
// No script starts these two; they are in the level files only.
const SEQ_UNUSED = new Set(['lv_4:cutscene_disable_yacht', 'lv_7:cam_3']);
const SEQ_SONGS = { 0: 0x35, 3: 0x59, 4: 0x3c, 6: 0x39, 7: 0x3b };

const SEQ_AUDIO = {
  'lv_0:CameraPosition_01': [[552], 4],
  'lv_2:Camera_04': [[285, 483], 3],
  'lv_2:Camera_05': [[285, 483], 3],
  'lv_2:Camera_06': [[285, 483], 3],
  'lv_3:Camera_Solo_New': [[488, 486, 342, 141, 1, 317, 142]],
  'lv_3:Camera_Gvt_Bldg': [[90, 565]],
  'lv_3:Camera_CM_1': [[4, 566], 3],
  'lv_3:Camera_HL_Shuttle': [[5]],
  'lv_4:Cut_Camera': [[568, 48, 322], 3],
  'lv_5:Camera1': [[14, 15, 327, 574, 328, 220, 329, 675], 0],
  'lv_7:cam_2': [[138, 282]],
  'lv_7:cam_1': [[678, 139]],
  'lv_7:cam_1c': [[678, 138]],
  'lv_7:Camera_Shuttle_01': [[], 3],
  'lv_7:Wedge_Cam_1': [[573, 341, 137, 259, 342, 329]],
  'lv_8:camera1': [[615], 6],
  'lv_b:HeavyLifterShuttleCamera': [[586, 364], 0],
  'lv_b:FacilityCamera': [[541], 3],
  'lv_c:City_Cam_01': [[465], 4],
  'lv_c:Camera_AT_ST': [[714], 3],
  'lv_c:City_Cam_02': [[677], 4],
  'lv_d:Camera_01': [[245, 370], 3],
  'lv_e:MOFF_SEERDON_CAMERA': [[471], 4],
  'lv_h:Cam_01': [[141, 317, 1, 2, 3, 319]],
  'lv_g:Camera_Win': [[386, 595, 328]],
  'lv_g:Camera_Lose': [[58]],
  'lv_i:camera_fail': [[17, 6]],
  'lv_i:camera_win_cut_1': [[702, 703], 7],
  'lv_i:Camera_on_ATAT': [[294, 295, 311], 4],
  'lv_i:Camera_on_Rogue': [[701, 282, 283], 3],
};

// Flags the stock mission raises in the rule that cuts to a shot (Camera_HL_Shuttle's 19 and 20): the units waiting on them appear in
// the shot, so they play in its preview too.
function shotFlags(dir, camera)
{
  const all = (list) => list.flatMap((a) => [a, ...all(a.actions ?? [])]);
  const rule = levelScript(dir)?.rules.find((r) => all(r.actions ?? []).some((a) => a.do === 'camera' && a.camera === camera));

  return rule ? all(rule.actions).filter((a) => a.do === 'flag' && a.value).map((a) => a.flag) : [];
}

// A sequence as cutscene data (the shape parseCutscene returns), sampled at 30 Hz, so it plays with the cutscene viewer's timeline, audio
// and effects: one camera entry per shot with type-4 cuts between them, wingman targets as model actors flying their splines, voice lines
// (type 0, at the speech queue's times) and the music sting (type 1 with its song id).
async function buildSequenceData(dir, startIndex)
{
  const dv = await rom.read(dir + '/dat');
  const items = parseDAT(dv).items;
  const fps = 30;
  const byName = new Map(items.filter((it) => it.type === 0 && it.sub === 0x26).map((it) => [it.name, camRecord(it, dv)]));
  const first = [...byName.values()].find((r) => r.it.index === startIndex);
  const chain = seqChain(first, byName).slice(0, 6);

  // The hold counts down by the 30 Hz frame dt and the cut (or teardown) is dispatched at the top of the next frame
  // (updateEffectObjectOrientationQuat, runInMissionFrame), so each shot lasts its hold rounded up to whole frames, plus one.
  const holds = chain.map((r) => (Math.ceil(Math.max(0, r.hold) * fps - 1e-4) + 1) / fps);
  const length = holds.reduce((a, b) => a + b, 0);
  const frames = Math.max(2, Math.round(length * fps));

  // Path-following NPCs (initActorAsType1, ticked by executeActorType1Effect): record offsets of speed, start (seconds of travel), lift
  // (A0, A4) and the roll gain per handler; ground = flag 4 (Y on the terrain, less 0.25 * sink), normal = flag 0x10 (up eased to the
  // terrain normal at 30 deg/s), level = record word that sets flag 8 (no pitch), walk = seconds per walk cycle = walk * scale / speed.
  // Shuttles' wings stand at 110 deg when +0xB0 is set. shortcut: the shuttle pitch-over (+0xB4), TIE speeds above difficulty 0, holds
  // (path event 0x22) and links to a next spline at the path end are not followed; a path ends where it ends. No sequence target reaches
  // its path end (the furthest gets 0.91 along) and no sequence shuttle sets +0xB4.
  const SHUTTLE = { speed: 0x90, start: 0x9C, lift: 0x94, liftRot: 0x98, gain: 0.5, level: 0xB8, wings: 0xB0 };
  const TIE = { speed: 0x90, start: 0xA0, lift: 0x98, liftRot: 0x9C, gain: 2 };
  const GROUND = { speed: 0x90, start: 0x9C, lift: 0x94, liftRot: 0x98, gain: 0 };

  const TRANSPORT = {
    ...GROUND,
    ground: true,
    normal: true,
    sink: 0xA0
  };

  const TROOP = { ...GROUND, ground: true, troop: true };
  const R = THREE.MathUtils.degToRad;
  const D = THREE.MathUtils.radToDeg;

  const PATH_NPCS = {
    0x27: { speed: 0x98, start: 0xA8, lift: 0xA0, liftRot: 0xA4, gain: 1.5 },
    0x24: SHUTTLE,
    0x2C: SHUTTLE,
    0x48: SHUTTLE,
    0x12: TIE,
    0x13: TIE,
    0x1F: { ...GROUND, ground: true, walk: 2 },
    0x0F: { ...GROUND, ground: true, walk: 26.4 },
    0x47: { ...GROUND, ground: true, normal: true, walk: 1 / 0.06 },
    0x25: { speed: 0x90, gain: 0, ground: true },
    0x2B: TRANSPORT,
    0x2D: TRANSPORT,
    0x2E: TRANSPORT,
    0x2F: GROUND,
    0x37: { ...GROUND, ground: true },
    0x3B: TROOP,
    0x3C: TROOP,
    0x3D: TROOP,
    0x50: TROOP
  };

  // Foot soldiers named to a roam area (npcGroundTroopUpdate; executeActorType2Effect circle, 3 box): every 4-7 s a new heading 22.5-202.5 deg
  // away, turned at 30 deg/s; straying out it turns back at 150 deg/s. shortcut: back toward the centre, not the game's wall-normal table.
  const roamPath = (it, zone, speed) => {

    const dt = 1 / fps;
    const box = zone.type === 6;
    const cx = box ? zone.pos[0] + zone.size[0] / 2 : zone.pos[0];
    const cz = box ? zone.pos[2] + zone.size[2] / 2 : zone.pos[2];
    const out = (x, z) => (box ? x < zone.pos[0] || z < zone.pos[2] || x > zone.pos[0] + zone.size[0] || z > zone.pos[2] + zone.size[2] : Math.hypot(x - cx, z - cz) > zone.radius);
    const pts = [];
    let x = it.pos[0];
    let z = it.pos[2];
    let yaw = Math.random() * 360;
    let want = yaw;
    let rate = 0;
    let timer = 0;

    for (let k = 0; k <= frames; k++)
    {
      pts.push(new THREE.Vector3(x, 0, z));
      timer -= dt;

      if (out(x + Math.sin(R(yaw)) * speed * dt, z + Math.cos(R(yaw)) * speed * dt))
      {
        want = D(Math.atan2(cx - x, cz - z));
        rate = 150;
      }
      else if (!rate && timer <= 0)
      {
        timer = 4 + Math.random() * 3;
        want = yaw + (Math.random() < 0.5 ? -1 : 1) * (22.5 + Math.random() * 180);
        rate = 30;
      }

      if (rate)
      {
        const diff = THREE.MathUtils.euclideanModulo(want - yaw + 180, 360) - 180;
        const step = rate * dt;

        yaw += Math.sign(diff) * Math.min(step, Math.abs(diff));

        if (Math.abs(diff) <= step)
          rate = 0;
      }

      x += Math.sin(R(yaw)) * speed * dt;
      z += Math.cos(R(yaw)) * speed * dt;
    }

    return (u) => {

      const f = THREE.MathUtils.clamp(u, 0, 1) * frames;
      const k = Math.min(frames - 1, Math.floor(f));

      return pts[k].clone().lerp(pts[k + 1], f - k);
    };
  };

  // Fraction along the path per frame, and its wing moves. 0x1B events retarget the speed (updateNpcEffectIntensity): the value or a multiple
  // of the current speed, 0.1 if not positive, eased by sin(p * 90 deg) over c seconds (executeActorType1Effect).
  const pathTrack = (path, u0, speed0, len) => {

    const events = (path.events ?? []).map((e) => ({ at: e.at, t: items.find((i) => i.type === 7 && i.index === e.trigger) })).sort((a, b) => a.at - b.at);
    const dt = 1 / fps;
    const us = [u0];
    const wings = [];
    let u = u0;
    let speed = speed0;
    let from = speed0;
    let to = speed0;
    let p = 1;
    let rate = 0;
    let next = 0;

    for (let k = 1; k <= frames; k++)
    {
      for (; next < events.length && events[next].at <= u; next++)
      {
        const { t } = events[next];
        const e = t?.pathEvent;

        if (t?.sub === 0x1B)
        {
          const v = e.ib ? speed * e.a : e.a;

          from = speed;
          to = v > 0 ? v : 0.1;
          p = 0;
          rate = e.c > 0 ? 1 / e.c : 0;

          if (!rate)
            speed = to;
        }
        else if (t?.sub === 0x1A && e.w[0] === 1)
          wings.push({ frame: k - 1, forward: e.fl[1] > 0, frames: Math.max(1, Math.round(e.fl[2] * fps)) });
      }

      if (speed !== to)
      {
        p += rate * dt;
        speed = p >= 1 ? to : from + (to - from) * Math.sin((p * Math.PI) / 2);
      }

      u = Math.min(1, u + (speed * dt) / (len || 1));
      us.push(u);
    }

    return { us, wings };
  };

  const targets = new Map();
  const waveFlags = shotFlags(dir, first.it.name);

  // Besides the camera targets: the units the shot's flags bring in, and ground units with no wave gate near its cameras, which are already walking.
  const SEQ_NEAR = 50;
  const nearShot = (i) => chain.some((r) => new THREE.Vector3(...r.it.pos).distanceTo(new THREE.Vector3(...i.pos)) < SEQ_NEAR);

  const joinsShot = (i) => {

    const w = waveGet(dv, i);

    return waveFlags.includes(w?.flag) || (PATH_NPCS[i.sub]?.ground && !w?.flag && !w?.counter && nearShot(i));
  };

  const extras = new Set(items.filter((i) => i.type === 0 && joinsShot(i)));
  const inShot = [...chain.map((r) => r.target !== '-' && items.find((i) => i.type === 0 && i.name === r.target)), ...extras];

  for (const it of inShot)
  {
    if (!it || targets.has(it.name))
      continue;

    const path = it.model && items.find((s) => s.type === 3 && s.name === it.model && s.points?.length > 1);
    const zone = !path && PATH_NPCS[it.sub]?.troop && it.model && items.find((s) => s.name === it.model && (s.type === 6 || s.radius));
    const kind = (path?.points.length >= 4 || zone) && PATH_NPCS[it.sub];

    // The game's curve and stored length; the parameter advances speed / length per second from start * speed / length (0 past 1).
    const curveAt = kind && !zone && splineAt(dv, path);
    const roamAt = zone && roamPath(it, zone, dv.getFloat32(it.offset + kind.speed));
    const curve = kind && { getPoint: zone ? roamAt : (u) => new THREE.Vector3(...curveAt(u)) };
    const f = (k) => dv.getFloat32(it.offset + k);
    const len = curve && !zone ? dv.getFloat32(path.offset + 0x24) : 0;
    const speed = kind ? f(kind.speed) : 0;
    const t0 = kind?.start && len ? (f(kind.start) * speed) / len : 0;
    const roamTrack = { us: Array.from({ length: frames + 1 }, (_, k) => k / frames), wings: [] };
    const track = kind && (zone ? roamTrack : pathTrack(path, t0 > 1 ? 0 : t0, speed, len));

    targets.set(it.name, { it, kind, curve, len, speed, track, rest: new THREE.Vector3(...(path ? pathStart(path) : it.pos)) });
  }

  const pathU = (tg, sec) => 0.999 * tg.track.us[Math.min(frames, Math.round(sec * fps))] + 0.001;
  const at = (tg, sec) => (tg.curve ? tg.curve.getPoint(pathU(tg, sec)) : tg.rest.clone());

  const keys = (vals) => {
    const out = new Float32Array(vals.length * 3);
    const n = vals.length - 1;

    vals.forEach((v, k) => out.set([v, k < n ? (vals[k + 1] - v) * n : 0, k / n], k * 3));

    return out;
  };

  const axisAngleOf = (m, prev) => {
    const q = new THREE.Quaternion().setFromRotationMatrix(m);

    if (prev && q.dot(prev) < 0)
      q.set(-q.x, -q.y, -q.z, -q.w);

    const ang = 2 * Math.acos(THREE.MathUtils.clamp(q.w, -1, 1));
    const s = Math.sqrt(Math.max(1e-12, 1 - q.w * q.w));

    return { q, axis: ang < 1e-6 ? [0, 1, 0] : [q.x / s, q.y / s, q.z / s], deg: THREE.MathUtils.radToDeg(ang) };
  };

  // Moving targets as model actors: wingmen by record +0x8C (npcWingmanUpdate: 0 wmxwng .. 7 t16, else wmxwng), the rest with the model the
  // level shows for them; position x 4 (the format's x 0.25), scale input so ch3 * 0.2222 gives the item scale over the model's divisor,
  // and the path actor's orientation (buildPositionAndCallTransformHelper): Ry(yaw) Rx(pitch) Rz(roll) from the tangent P(u) - P(u - 0.0009),
  // roll eased per frame as (roll + gain * yaw change) * 0.9375; the lift moves it 0.25 * A0 off the path, turned -A4 deg about forward.
  // Random parts are rolled once per load and baked, so scrubbing replays them: a walker's starting walk phase |(rand & 127) - 64| / 64
  // (npcAtStUpdate / npcAtAtUpdate) and the wingman weave below.
  const WINGMEN = ['wmxwng', 'wmywng', 'wmawng', 'wmvwng', 'wmspdr', 'wmfalc', 'tie', 't16'];
  const homes = await buildObjectIndex();
  const holders = [];

  root?.traverse((h) => h.userData.placedItem && h.userData.source && holders.push(h));

  const actors = [];
  const foilEvents = [];
  const hidden = [];
  const Y = new THREE.Vector3(0, 1, 0);

  for (const tg of [...targets.values()].filter((t) => t.curve))
  {
    const o = tg.it.offset;
    const K = tg.kind;
    const wingman = tg.it.sub === 0x27;
    const i = actors.length;
    const holder = !wingman && holders.find((h) => h.userData.placedItem === tg.it || h.userData.placedItem.name === tg.it.name);
    let name;
    let src = null;
    let obj;

    if (!holder && extras.has(tg.it))
      continue;

    if (holder) {
      src = holder.userData.source;
      name = src.name;
      obj = (await loadModel(src.id)).hob.objects[src.objIndex];
      hidden.push(tg.it.name);
    } else
    {
      const wk = dv.getUint32(o + 0x8c);

      name = wingman && homes.get(WINGMEN[wk]) ? WINGMEN[wk] : 'wmxwng';

      const m = await loadModel(homes.get(name));

      obj = m.hob.objects.find((h) => h.name === name) ?? m.hob.objects[0];
    }

    const f = (k) => dv.getFloat32(o + k);
    const scale = tg.it.scale[0] || 0.25;
    const lift = K.lift ? f(K.lift) : 0;
    const liftRot = K.liftRot ? f(K.liftRot) : 0;
    const sink = K.sink ? f(K.sink) : 0;
    const level = K.level && dv.getUint32(o + K.level);
    const ch = [...Array(11)].map(() => []);
    const up = Y.clone();
    let prevYaw = null;
    let roll = 0;
    let prevQ = null;

    // Wingman weave (computeRandomizedOrientationFrame 0x800F34DC, record +0x9C): an eased random lift e and side angle a, each retargeted
    // as the last ease ends, push the craft off the path about its forward axis and turn its nose toward the push. Its own seed per load.
    // shortcut: quaternions are taken as unit (the game's axis is not renormalised before orthonormalizeFrame).
    let seed = ((Math.random() * 2 ** 32) >>> 0) | 1;
    const rand = () => ((seed = Math.imul(seed, 0xA8351D63) >>> 0) >>> 6) & 0x7fff;
    const fmod = (a, m) => a - Math.trunc(a / m) * m;
    const wv = wingman && f(0x9c) ? {
      amp0: f(0x9c) * 0.25,
      amp: 0,
      rate: 0,
      e: 0.5,
      eT: 0.5,
      eTimer: 0,
      eK: 0,
      eD: 0,
      e0: 0.5,
      a: 0,
      aT: 0,
      aTimer: 0,
      aK: 0,
      aD: 0,
      a0: 0,
      prevP: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      last: null
    } : null;

    for (let k = 0; k <= frames; k++)
    {
      const sec = k / fps;
      const u = pathU(tg, sec);
      const p = tg.curve.getPoint(u);
      const d = p.clone().sub(tg.curve.getPoint(u - 0.0009));
      const yaw = D(Math.atan2(d.x, d.z));
      const pitch = level ? 0 : D(Math.atan2(-d.y, Math.hypot(d.x, d.z)));

      if (prevYaw != null)
        roll = (roll + K.gain * (THREE.MathUtils.euclideanModulo(yaw - prevYaw + 180, 360) - 180)) * 0.9375;

      prevYaw = yaw;

      const mat = new THREE.Matrix4().makeRotationY(R(yaw)).multiply(new THREE.Matrix4().makeRotationX(R(pitch))).multiply(new THREE.Matrix4().makeRotationZ(R(roll)));

      if (lift > 0)
        p.add(new THREE.Vector3(0, 0.25 * lift, 0).applyAxisAngle(new THREE.Vector3(0, 0, 1).transformDirection(mat), R(-liftRot)));

      if (wv)
      {
        const dt = 1 / fps;
        const sp = tg.speed;
        const kk = sp * 0.25;
        const w = wv;

        if (w.amp !== w.amp0) {
          w.rate ||= Math.abs(w.amp0 - w.amp) / 2;
          w.amp += Math.sign(w.amp0 - w.amp) * w.rate * dt;

          if (Math.abs(w.amp0 - w.amp) < 0.01)
            [w.amp, w.rate] = [w.amp0, 0];
        }

        if ((w.eTimer -= dt) <= 0)
        {
          const s = Math.abs(((rand() & 0x7f) - 64) / 160) + 0.1;

          w.eT = w.eD > 0 ? Math.max(w.eT - s, 0) : Math.min(w.eT + s, 1);
          [w.eTimer, w.eK, w.e0, w.eD] = [120, 0, w.e, w.eT - w.e];
        }

        if (w.e === w.eT)
          w.eTimer = 0;
        else if ((w.eK += 0.05 * kk) >= 1)
          [w.e, w.eTimer] = [w.eT, 0];
        else
          w.e = w.e0 + w.eD * 0.5 * (1 - Math.cos(Math.PI * w.eK));

        if ((w.aTimer -= dt) <= 0)
        {
          const mag = Math.abs(((rand() & 0x7f) - 64) / 0.376471) + 10;

          w.aT = fmod(w.a + (w.aD < 0 ? mag : -mag) * kk + 360, 360);

          let dd = Math.abs(w.aT - w.a);

          if (dd > 180)
            dd = 360 - dd;

          const x = fmod(w.a + dd, 360);

          [w.aTimer, w.aK, w.a0, w.aD] = [120, 0, w.a, x < w.aT - 1 || x > w.aT + 1 ? -dd : dd];
        }

        if (w.a === w.aT)
          w.aTimer = 0;
        else if ((w.aK += 0.022) >= 1)
          [w.a, w.aTimer] = [w.aT, 0];
        else
          w.a = w.a0 + w.aD * 0.5 * (1 - Math.cos(Math.PI * w.aK));

        w.a = fmod(w.a, 360);

        const xr = roll * 2 * kk;
        const fwd = new THREE.Vector3(0, 0, 1).transformDirection(mat);
        const rise = xr < 90 ? Math.cos(Math.PI * w.e) * w.amp * 0.25 * Math.cos(R(xr)) * kk : 0;
        const off = new THREE.Vector3(0, rise, 0).applyAxisAngle(fwd, R(-w.a));
        const vel = w.last ? p.clone().sub(w.last).multiplyScalar(fps) : fwd.clone().multiplyScalar(sp);

        w.last = p.clone();
        p.add(off);

        const P = vel.add(off);
        const Dv = P.clone().sub(w.prevP);

        w.prevP.copy(P);

        if (P.length() > 1e-5 && Dv.length() > 1e-5)
        {
          P.normalize();

          const axis = Dv.normalize().cross(fwd);
          const ang = D(Math.acos(THREE.MathUtils.clamp(P.dot(fwd), -1, 1))) * kk;

          if (axis.lengthSq() > 1e-12)
          {
            let q = new THREE.Quaternion().setFromAxisAngle(axis.normalize(), R(-ang));

            if (ang > 10)
              q = w.q.clone().slerp(q, 10 / ang);

            w.q.copy(q);
            mat.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(q));
          }
        }
      }

      if (K.ground)
        p.y = levelHeight(p.x, p.z) - 0.25 * sink;

      if (K.normal)
      {
        const e = 0.25;
        const n = new THREE.Vector3(levelHeight(p.x - e, p.z) - levelHeight(p.x + e, p.z), 2 * e, levelHeight(p.x, p.z - e) - levelHeight(p.x, p.z + e)).normalize();
        const step = Math.min(up.angleTo(n), R(30) / fps);

        if (step > 1e-6)
          up.applyAxisAngle(new THREE.Vector3().crossVectors(up, n).normalize(), step);

        mat.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(Y.clone().transformDirection(mat), up)));
      }

      (tg.pts ??= []).push(p.clone());

      const a = axisAngleOf(mat, prevQ);

      prevQ = a.q;
      [
        p.x * 4,
        p.y * 4,
        p.z * 4,
        scale / (obj.scaleDiv || 1) / (cutAsset(name).scale || 1) / 0.2222,
        ...a.axis,
        a.deg,
        0,
        0,
        0
      ].forEach((v, c) => ch[c].push(v));
    }

    // npcWingmanResetState: the X-wing's S-foils start open (10 deg) when record +0xB4 is set, else closed; only +0x8F == 0 updates them.
    if (wingman && dv.getUint32(o + 0x8c) === 0 && dv.getUint32(o + 0xb4) && !dv.getUint8(o + 0x8f))
      foilEvents.push({ type: 11, frame: 0, p: [i, 190, 1, 0] });

    if (K.wings && dv.getUint32(o + K.wings))
      foilEvents.push({ type: 11, frame: 0, p: [i, 290, 1, 0] });

    // Path event 0x1A on a shuttle (npcShuttleUpdate): the wings ease to 110 deg, or back to folded.
    if (K.wings)
      tg.track.wings.forEach((w) => foilEvents.push({ type: 11, frame: w.frame, p: [i, w.forward ? 290 : 180, w.frames, 0] }));

    // Walk cycle (npcAtStUpdate / npcAtAtUpdate): one cycle per walk * scale / speed seconds, as a type-13 rate over the whole sequence.
    if (K.walk && tg.speed > 0)
      foilEvents.push({ type: 13, frame: 0, p: [i, (length * tg.speed * 10) / (K.walk * scale), 0, 0] });

    actors.push({
      name,
      src,
      anim: K.walk && src && src.id.replace(/[^/]*$/, '') + src.id.split('/').pop().split('_')[0] + '_walk',
      spriteClip: K.troop && src ? src.id.replace(/[^/]*$/, '') + SPRITE_ANIMS[src.id.replace(/^data\//, '')]?.[0] : null,
      phase0: K.walk ? Math.abs(((Math.random() * 128) | 0) - 64) / 64 : 0,
      flags: 0xff,
      model: true,
      animated: true,
      parent: -1,
      ch: ch.map(keys),
      value: null
    });
  }

  // Shots: fixed at the item; aimed at the target (func_8004E140, no roll; +Z ahead and +Y down in game space) or the item's rotation.
  let t0 = 0;

  const cameras = chain.map((r, i) => {
    const tg = targets.get(r.target);
    const pos = new THREE.Vector3(...r.it.pos);
    const ch = [...Array(8)].map(() => []);
    let prev = null;

    for (let k = 0; k <= frames; k++)
    {
      const sec = THREE.MathUtils.clamp(k / fps, t0, t0 + holds[i]);
      let m;

      if (tg)
      {
        const z = (tg.pts ? tg.pts[Math.round(sec * fps)].clone() : at(tg, sec)).sub(pos).normalize();
        const y = new THREE.Vector3(0, 1, 0).addScaledVector(z, -z.y).normalize();

        m = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z);
      }
      else
        m = placementRotation(r.it.rot);

      const a = axisAngleOf(m, prev);

      prev = a.q;
      [pos.x * 4, pos.y * 4, pos.z * 4, ...a.axis, a.deg, 65 * 170 / 224].forEach((v, c) => ch[c].push(v));
    }

    t0 += holds[i];

    return ch.map(keys);
  });

  // Cuts, then speech and the sting.
  const events = [...foilEvents];

  t0 = 0;

  chain.forEach((r, i) => {
    events.push({ type: 4, frame: Math.round(t0 * fps), p: [i, 0, 0, 0] });
    t0 += holds[i];
  });

  const [voices = [], cue] = SEQ_AUDIO[`${dir.split('/').pop()}:${first.it.name}`] ?? [];
  let voiceRow = null;

  if (audioBank && voices.length)
  {
    voiceRow = {
      key: `seq:${dir}:${startIndex}`,
      kind: 'cut',
      rate: 16000,
      length,
      parts: voices.map((id) => ({ row: audioBank.byIndex.get(audioBank.voiceMap[id]), at: 0, voiceId: id })).filter((p) => p.row)
    };

    for (const p of cutSchedule(voiceRow))
      events.push({ type: 0, frame: Math.round(p.at * fps), p: [p.voiceId, 0, 0, 0] });
  }

  if (cue != null && SEQ_SONGS[cue])
    events.push({ type: 1, frame: 0, p: [0, 0x7f, 0, 0], song: SEQ_SONGS[cue] });

  events.sort((a, b) => a.frame - b.frame);

  // seq: the camera records behind the shots, for editing (hold +0x60, target +0x64, position +0x10, rotation +0x1C).
  const seq = { dir, shots: chain.map((r) => ({ off: r.it.offset, name: r.it.name, target: r.target, next: r.next, hold: r.hold })) };

  return { name: first.it.name, frames, length, fps, events, cameras, camera: cameras[0], actors, voiceRow, hidden, seq, picAspect: (4 / 3) * (224 / 170) };
}

$('cutPick').onchange = async () => {
  const v = $('cutPick').value;

  syncCutPickTools();

  if (v === 'crawl')
    return showCrawl(cutLevel);

  if (v.startsWith('cut:'))
    return showCutscene(v.slice(4));

  if (v.startsWith('seq:'))
    return showCutscene(`seq:${cutLevel}:${v.slice(4)}`);

  if (cut) {
    await showLevel(cutLevel, true);
    $('cutPick').value = v;
  }
};
