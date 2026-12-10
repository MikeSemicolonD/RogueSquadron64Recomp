'use strict';

// ---------- UI wiring ----------
$('themeBtn').onclick = () => {
  const now = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

  document.documentElement.dataset.theme = now === 'light' ? 'dark' : 'light';
  store('rs64.theme', document.documentElement.dataset.theme);
  syncThemeBg();
};

$('romfile').onchange =(e) => e.target.files[0] && openFile(e.target.files[0]);

// App wiring: tabs and modes, going back to a level, mod edits and the edit history, project files.
const drop = $('drop');

// The drop box doubles as a button for the file dialog.
const dropBox = drop.querySelector('.box');
dropBox.onclick = () => $('romfile').click();

dropBox.onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    $('romfile').click();
  }
};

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

  // A mod level's files are aliases of its template's: the alias must exist before its original is read. Older projects carry no aliases, so theirs come from the project's own levels.json.
  // A project open before this one can hold the same mod level folder copied from another level: its alias and original don't apply.
  const readOriginal = async (p, info) => {
    if (info?.from && rom.aliases.has(p) && rom.aliases.get(p) !== info.from)
    {
      rom.unalias(p);
      rom.alias(p, info.from);
    }
    else if (edits.has(p))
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
