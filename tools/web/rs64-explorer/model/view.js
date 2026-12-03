'use strict';

// The model view: skeletal and part animations, blinking lamps, showModel, and opening any item from the list.
// Animations sit beside their model and share its name prefix (atat -> atat_walk/start/stop; atst_hi -> atst_*).
async function setupAnimations(id, objGroup)
{
  const sel = $('optAnim');

  if (sel.dataset.id !== id)
  {
    sel.dataset.id = id;

    const dir = id.slice(0, id.lastIndexOf('/') + 1);
    const prefix = id.split('/').pop().split('_')[0] + '_';
    const found = [];

    for (const a of rom.assets.values())
    {
      if (!a.path.startsWith(dir) || a.dir + '/' !== dir || !a.name.startsWith(prefix) || /_(HOB|HMT)$/.test(a.name))
        continue;

      const data = parseAnim(await rom.read(a.path));

      if (data && data.tracks.length)
        found.push({ name: a.name, data });
    }

    // A new ship's own special-button clip, baked by Import model from the glb's animation.
    const ship = modShips.find((s) => id === `data/pl_crafts/${s.id}`);
    const shipClip = ship && (await rom.read(`mod/assets/pl_crafts/a_${ship.id}`).catch(() => null));
    const shipData = shipClip?.byteLength ? parseAnim(shipClip) : null;

    if (shipData && shipData.tracks.length)
    {
      found.push({ name: 'special', data: shipData });
    }

    for (const name of SPRITE_ANIMS[id.replace(/^data\//, '')] ?? [])
    {
      const a = rom.assets.get(dir + name);

      if (a)
        found.push({ name, spriteData: await rom.read(a.path) });
    }

    // Hinged wings (the S-foils / shuttle wings slider) as animations too: a 1 s sweep each way (the game's sweep time is not traced).
    const kind = foilKind(id);
    const names = objGroup && modelCache.get(id)?.hob.objects.find((o) => o.name === objGroup.name)?.nodeNames;

    if (kind && names?.has('wngrot_a') && names.has('wngrot_b'))
    {
      const [close, open] = kind === 'shuttle' ? ['wings_lower', 'wings_raise'] : ['sfoils_close', 'sfoils_open'];

      found.push({ name: close, foil: [0, 1] }, { name: open, foil: [1, 0] });
    }

    // Only clips whose nodes this model actually has.
    for (const [re, clips] of PROC_ANIMS)
      if (re.test(id))
        for (const clip of clips)
          if (clip[3].every(([node]) => names?.has(node)))
            found.push({ name: clip[0], proc: clip, nodes: clip[3].map(([node, ...rest]) => [names.get(node), ...rest]) });

    sel.innerHTML = '<option value="">None (rest pose)</option>' + found.map((f, i) => `<option value="${i}">${esc(f.name)}</option>`).join('');
    sel.found = found;
    sel.value = '';
  }

  $('animRow').hidden = $('animSpeedRow').hidden = !sel.found.length;

  const pick = sel.found[sel.value];
  const rig = objGroup?.userData.rig;

  if (spriteRestore) {
    spriteRestore.map.image.data = spriteRestore.data;
    spriteRestore.map.needsUpdate = true;
    spriteRestore = null;
  }

  if (pick?.spriteData)
  {
    // The frames are written over the shown object's textured slot (civ_run, st_run/st_sht) and keyed with its colour key.
    let info = null;

    objGroup?.traverse((o) => { info ??= o.userData.infos?.find((i) => i.map && i.tex); });

    const sprite = info && parseSpriteAnim(pick.spriteData, info.tex.trans);

    anim = sprite && sprite[0].w === info.tex.w && sprite[0].h === info.tex.h ? { sprite, map: info.map } : null;

    if (anim)
      spriteRestore = { map: info.map, data: info.map.image.data };

    return;
  }

  if (pick?.foil) {
    anim = { foil: pick.foil, seconds: 1 };

    return;
  }

  if (pick?.proc && rig) {
    anim = { proc: pick.proc, rig, nodes: pick.nodes };

    return;
  }

  // Only play when the track count fits this model's nodes (one per node after the root).
  anim = pick && rig && pick.data.tracks.length === rig.nodes.length - 1
    ? { data: pick.data, rig, seconds: (pick.data.lengthMs || 2000) / 1000 }
    : null;
}

// The game's lamps (func_80071308): a model named in its table D_800A0C1C (LAMP_MODELS, name -> flag word) gets a halo on each point of
// its glwa / glwb / glwc hardpoints, one LAMP_BITS row [bit, hardpoint, kind] per set flag, at most 12 per object.
const LAMP_MODELS = {
  i_ltsrc_hi: 0x1, i_lnd_hi: 0x401, imp_shuttle: 0x4, b_lrsp: 0x10, b_cr2_hi: 0x2000, b_cr4_hi: 0x800, b_cr5_hi: 0x2000, b_cr6_hi: 0x800,
  b_cr7_hi: 0x2000, b_cr8_hi: 0x800, b_20sb_hi: 0x8, b_tec_hi: 0x2, b_km1_hi: 0x20, b_km2_hi: 0x20, b_km3_hi: 0x8, b_km4_hi: 0x20,
  b_km5new_hi: 0x20, b_km6_hi: 0x20, b_km7_hi: 0x20, i_trd2_hi: 0x8, b_gs1_hi: 0x20, b_gs2_hi: 0x8, i_rfc_hi: 0x8, b_me5_hi: 0x8,
  b_med_hi: 0x8, b_pwrtran_hi: 0x202, waveskimmer: 0x8, v_hls_hi: 0x4, wrld_dvstr: 0x100, reb_transport: 0x800, raptor: 0x80800,
  b_trp_hi: 0x100, b_tsp_hi: 0x100, r_blk_hi: 0x1000, b_thcap_hi: 0x800, r_tr_pillar: 0x8000, v_crs_hi: 0x10000, probe_droid: 0x20000,
  v_ya2_hi: 0x40000, v_ya4_hi: 0x40000
};

const LAMP_BITS = [
  [0x1, 'glwa', 0],
  [0x200, 'glwa', 0xB],
  [0x20, 'glwa', 5],
  [0x4000, 'glwa', 0xF],
  [0x2, 'glwb', 3],
  [0x400, 'glwb', 0xC],
  [0x4, 'glwa', 1],
  [0x4, 'glwb', 1],
  [0x4, 'glwc', 1],
  [0x8, 'glwa', 4],
  [0x10, 'glwa', 6],
  [0x40, 'glwa', 7],
  [0x80, 'glwb', 0],
  [0x100, 'glwa', 0xA],
  [0x100, 'glwb', 9],
  [0x800, 'glwa', 0xC],
  [0x1000, 'glwa', 0xD],
  [0x2000, 'glwa', 0xE],
  [0x8000, 'glwa', 0x10],
  [0x10000, 'glwb', 2],
  [0x10000, 'glwa', 0xC],
  [0x20000, 'glwa', 0x11],
  [0x40000, 'glwa', 0x12],
  [0x80000, 'glwb', 0x12]
];

// Counter steps per second while on, fading out, off and fading in (D_800A0AA0); a phase ends when the counter passes 256.
const LAMP_BLINK = [4096, 3072, 256, 3072];

// Per kind: colour (D_800A0B38), size (D_800A0B84), distance pulled toward the camera (D_800A0BD0), blink rates (none = steady) and the
// facing bias (0.95 for the kinds built with flag 0x40, else 0.6).
const LAMP_KINDS = {
  0x0: [0xffffff, 0.8, 0.3],
  0x1: [0xffffff, 0.1875, 0.1, LAMP_BLINK],
  0x2: [0xffffff, 0.1875, 0],
  0x3: [0xff3c3c, 0.25, 0.1, LAMP_BLINK],
  0x4: [0xff3c3c, 0.25, 0.3, LAMP_BLINK],
  0x5: [0xffffff, 0.1875, 0.3],
  0x6: [0xff3c3c, 0.5, 0.1, LAMP_BLINK],
  0x7: [0xbeffbe, 0.25, 0.3, LAMP_BLINK],
  0x9: [0xff3c3c, 0.5, 0.3, [2048, 3072, 384, 3072], 0.95],
  0xA: [0xffffff, 0.6, 0.3],
  0xB: [0xf5f5ff, 9, 1],
  0xC: [0xffff3c, 0.25, 0.1, LAMP_BLINK],
  0xD: [0xf5f5ff, 2.1, 1],
  0xE: [0xffffff, 0.25, 0.3, LAMP_BLINK],
  0xF: [0xff3c3c, 0.1875, 0.3],
  0x10: [0xffffff, 0.9, 0.4, null, 0.95],
  0x11: [0xffffff, 0.03, 0.1],
  0x12: [0xffffff, 0.3, 0.3]
};

let lamps = [];
const _lampView = new THREE.Vector3();

async function setupLamps(group, model)
{
  if (!artCache.has('lamp:halo'))
    artCache.set('lamp:halo', rom.read('data/part_spr').then((dv) => keyedAnim('data/part_spr', dv).filter((f) => f.rgba && f.name.startsWith('halo')).slice(0, 1).map((f) => ({ ...f, map: uprightTex(f) }))));

  const [halo] = await artCache.get('lamp:halo');
  const made = [];

  for (const objGroup of halo ? group.children : [])
  {
    const flags = LAMP_MODELS[objGroup.name];
    const obj = model.hob.objects.find((o) => o.name === objGroup.name);
    const rig = objGroup.userData.rig;
    let left = 12;

    if (!flags || !obj || !rig)
      continue;

    const find = (name) => obj.hardpoints.find((h) => h.name === name);

    for (const [bit, name, kind] of LAMP_BITS.filter((b) => flags & b[0]))
    {
      const [color, size, pull, rates = null, bias = 0.6] = LAMP_KINDS[kind];

      // Not the game: six buildings (b_cr5-8_hi, b_km1_hi, b_km5new_hi) are flagged for glwa but only have glwb points, and get their lamps there.
      const hp = find(name) ?? (name === 'glwa' ? find('glwb') : null);

      for (const p of hp?.points.slice(0, left) ?? [])
      {
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
          map: halo.map,
          color,
          transparent: true,
          depthWrite: false,
          fog: false,
          blending: THREE.AdditiveBlending
        }));

        // shortcut: the game's size is taken as the halo's half-width in vertex units (its sprite draw is not traced), check against a game frame.
        sprite.scale.setScalar((size <= 0.5 ? size * 1.3 : size) * 2 * 256);
        rig.nodes[hp.node].add(sprite);
        left--;

        made.push({
          sprite,
          at: new THREE.Vector3(...p.pos).multiplyScalar(256),
          dir: new THREE.Vector3(...p.dir).normalize(),
          pull: pull * 256,
          rates,
          bias,
          mode: 0,
          count: 0
        });
      }
    }
  }

  lamps = made;
}

// The lamp update (func_80072BE0) and its alpha (func_80071928): how far the hardpoint faces the camera, times the blink phase; under 4/255 it is not drawn.
function applyLamps(dt)
{
  for (const l of lamps)
  {
    if (l.rates)
    {
      l.count += l.rates[l.mode] * dt;

      if (l.count > 256) {
        l.count = 0;
        l.mode = (l.mode + 1) & 3;
      }
    }

    const phase = [1, 1 - l.count / 256, 0, l.count / 256][l.mode];

    _lampView.copy(l.sprite.parent.worldToLocal(_lampView.copy(camera.position))).sub(l.at).normalize();

    const alpha = THREE.MathUtils.clamp(l.bias + l.dir.dot(_lampView), 0, 1) * phase;

    l.sprite.position.copy(l.at).addScaledVector(_lampView, l.pull);
    l.sprite.material.opacity = alpha;
    l.sprite.visible = alpha >= 4 / 255;
  }
}

async function showModel(id, objIndex = -1, keepView = false)
{
  setContext(false);
  selected = id;
  syncBackButton();
  selectedObj = objIndex;
  selectedLevel = false;
  selectedEffect = false;
  renderList();

  const model = await loadModel(id);

  // Something else was opened while this model loaded (a level opened right after the ROM, say): leave the view to it.
  if (selected !== id)
    return;

  const { hob, hmt } = model;
  const sel = $('objSel');

  $('objRow').hidden = hob.objects.length < 2;
  $('btnNewShip').hidden = !shipTemplateOf(id);
  $('btnPlaceShip').hidden = $('btnShipLine').hidden = $('btnShipAbilities').hidden = !modShips.some((s) => id === `data/pl_crafts/${s.id}`);

  if (sel.dataset.id !== id)
  {
    sel.dataset.id = id;
    sel.innerHTML = '<option value="-1">All objects</option>' + hob.objects.map((o, i) => `<option value="${i}">${esc(o.name)}</option>`).join('');
    sel.onchange = () => showModel(id, +sel.value);

    if (objIndex < 0 && hob.objects.length > 1)
      objIndex = 0;
  }

  sel.value = String(objIndex);

  const counts = { tris: 0, verts: 0, parts: 0 };
  const group = new THREE.Group();
  const objs = objIndex < 0 ? hob.objects : [hob.objects[objIndex]];

  objs.forEach((o, i) => {
    const g = buildObject(o, model, id, counts);

    if (objIndex < 0 && objs.length > 1)
      g.position.x = i * 12000;

    group.add(g);
  });

  // The game is Y-down; rotating about X keeps handedness, unlike a Y mirror.
  group.rotation.x = Math.PI;
  group.scale.setScalar(MODEL_VIEW_SCALE);

  // Auto-rotate turns the model about its own centre (not the camera), so panning doesn't throw it off.
  const pivot = new THREE.Group();

  pivot.name = 'spin';
  group.position.sub(new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3()));
  pivot.add(group);
  setRoot(pivot);
  await setupAnimations(id, group.children[0]);

  if (selected !== id)
    return;

  setupFoils(id, group.children[0]);
  setupExhaust(group.children[0]);
  await setupLamps(group, model);

  // Something else may have opened while the lamps set up (their halo sprite decodes the first time).
  if (selected !== id)
    return;

  await lightsShow(group);

  // The slider only appears when this model has more than one LOD, and stops at its last one.
  $('lodRow').hidden = counts.lods < 2;
  $('optLod').max = Math.max(0, counts.lods - 1);
  $('lodVal').textContent = lodLevel();

  stats = {
    model: modelName(id) ?? id.split('/').pop(),
    objects: hob.objects.length,
    'LOD levels': counts.lods,
    parts: counts.parts,
    triangles: counts.tris,
    vertices: counts.verts,
    textures: hmt.textures.length
  };

  hud();

  // Models face +Z in game space; after the Y-down flip their nose points at -Z, so frame them from that side.
  if (!keepView)
    frame(root, new THREE.Vector3(-0.6, 0.5, -0.8));
}

const busy = (text) => {
  $('busy').hidden = !text;
  $('busyText').textContent = text || '';
};

async function openFile(file)
{
  busy('Loading ROM...');
  $('drop').classList.add('loading');

  // Let the spinner paint before the ROM is parsed on the main thread.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await ready;
  $('dropErr').textContent = '';

  try {
    const buf = await file.arrayBuffer();

    rom = openRom(buf);
    romBytes = new Uint8Array(buf);
    romCrc = crc32(romBytes);
    projectHandle = null;
    clearCaches();
    modelCache.clear();
    cutStockScales = null;
    cutPathModels = null;
    edits.clear();
    dirty.clear();
    history = withContext(createHistory());
    savedStep = null;
    updateModButton();
    applyModLevelsText('', '');
    objectHome = objectHomeReady = null;

    if (rom.assets.has('data/voice_TXT'))
      voiceLine = parseVoiceLines(romBytes, await rom.read('data/voice_TXT'));

    frontText = rom.assets.has('data/front_TXT') ? parseFrontText(await rom.read('data/front_TXT')) : [];

    // The game has no titles for level 19, the stage of the Factor 5 logo sequence, or level 20, where the CHICKEN passcode plays as an AT-ST.
    missionNames = [...frontText.slice(0, 19).map(titleCase), 'Factor 5 logo stage', 'AT-ST (CHICKEN passcode)'];
    stopAudio();
    audioSel = null;
    musicSel = null;
    $('musicPanel').hidden = true;
    $('audioPanel').hidden = true;
    pcmCache.clear();
    audioBank = await loadAudioBank().catch((e) => (console.warn('audio', e), null));
    $('drop').hidden = true;
    idbKv('readwrite', (s) => s.put(file, 'lastRom')).catch(() => {});
    document.querySelector('header input').hidden = true;
    document.body.classList.remove('no-rom');
    renderList();

    const first = 'data/pl_crafts/xwing';

    if (rom.assets.has(first + '_HOB'))
      showModel(first);

    // Back on the tab and item last used, before the slow indexing below so a pick made meanwhile is not replaced; the tab's button does
    // what a click would (Menus loads its pages first).
    const tab = stored('rs64.tab', 'models');
    const index = stored('rs64.item.' + tab, null);

    restoreRow = Number.isInteger(index) ? { mode: tab, index } : null;

    if (tab !== 'models')
      $('tab' + tab[0].toUpperCase() + tab.slice(1))?.click();
    else if (restoreRow)
      setMode('models');

    busy('Indexing object packages...');

    const pkgs = [...rom.assets.values()].filter((a) => /\/opkg\d*_HOB$/.test(a.path) && a.size > 8);

    await Promise.all(pkgs.map((a) => loadModel(a.path.replace(/_HOB$/, ''))));
    buildObjectIndex().then(() => lightsPanel());
    renderList();
  } catch (e) {
    $('dropErr').textContent = e.message;
  } finally {
    busy(null);
    $('drop').classList.remove('loading');
  }
}

// Rebuild the current view in place (same camera).
const refresh = () => selected && (selected.startsWith('cut:') ? reopenCutscene() : (selectedEffect ? showEffect(selected, true) : (selectedLevel ? showLevel(selected, true) : showModel(selected, +$('objSel').value, true))));
