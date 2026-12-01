'use strict';

// Effects: sprite sheets, particles, shockwaves and the game's effect simulations, with their timeline.
// ---------- effects ----------
// Destruction bursts from the spawnDebris1Npc callers: n is the count for the tip, count() rolls it; R = (rand & 0x7F) - 64 per use.
// shortcut: radii read from object fields (obj+0x50 * 0.5 etc.) are 0 here, so those chunks start at the centre; only fixed radii are kept.
const R = () => Math.floor(rnd() * 128) - 64;
const stdScale = () => Math.abs(R() / 320) + 0.2;
const smallScale = () => Math.abs(R() / 213.3) + 0.3;
const roll = (base, n) => base + Math.floor(rnd() * n);

const BURSTS = {
  'sim:destroy': {
    label: 'Object destroyed',
    src: 'updateDestructionDebrisNpc 0x8006D54C at size 1',
    n: '4 + rand % 3 (times the object size, up to 6x)',
    count: () => roll(4, 3),
    cone: 60,
    speed: [2, 3.5],
    scale: stdScale
  },
  'sim:atst': {
    shock: 'shock:atst',
    label: 'AT-ST destroyed',
    src: 'npcAtStHandleDestruction 0x800CFC18',
    n: '5 + rand % 3',
    count: () => roll(5, 3),
    cone: 60,
    speed: [3, 4],
    scale: stdScale
  },
  'sim:atat': {
    shock: 'shock:atat',
    label: 'AT-AT destroyed',
    src: 'npcAtAtHandleDestruction 0x800CD020',
    n: '40 (15 on levels 3/6/9/13)',
    count: () => 40,
    cone: 160,
    speed: [1.5, 3],
    scale: smallScale,
    note: 'A second stage (0x800CD300) throws 12 more; its timing is not traced, so it is left out.'
  },
  'sim:atpt': {
    shock: 'shock:atpt',
    label: 'AT-PT destroyed',
    src: 'npcAtPtUpdate 0x800EB220',
    n: '4 + rand % 3',
    count: () => roll(4, 3),
    cone: 60,
    speed: [3, 4],
    scale: stdScale
  },
  'sim:shuttle': {
    label: 'Shuttle / train car destroyed',
    src: 'npcShuttleHandleDestruction 0x800D367C (npcTrainCarUpdate 0x800E3688 and npcDebrisFieldUpdate 0x800D5858 use 90 degrees)',
    n: '5 + rand % 5',
    count: () => roll(5, 5),
    cone: 135,
    speed: [3, 4],
    scale: smallScale
  },
  'sim:tie': {
    shock: 'shock:tie',
    label: 'TIE destroyed',
    src: 'npcTieVariantHandleDestruction 0x800DAE8C',
    n: 'a 50% roll, then 3 + rand % 2',
    count: () => (chance(50) ? roll(3, 2) : 0),
    cone: 135,
    speed: [3, 4],
    scale: smallScale
  },
  'sim:turret': {
    label: 'Turret destroyed',
    src: 'npcTurretUpdate 0x800C99A8 (type != 2)',
    n: '3 + rand % 4',
    count: () => roll(3, 4),
    cone: 60,
    speed: [3, 4],
    scale: smallScale
  },
  'sim:tank': {
    label: 'Tank droid / ground transport destroyed',
    src: 'npcTankDroidUpdate 0x800D711C (npcGroundTransportUpdate 0x800DF474 throws 3 + rand % 3)',
    n: '3 + rand % 2',
    count: () => roll(3, 2),
    cone: 90,
    speed: [3, 4],
    scale: stdScale
  },
  'sim:probe': {
    shock: 'shock:probe',
    label: 'Probe droid destroyed',
    src: 'npcProbeDriod 0x800CB254',
    n: '2 + rand % 3',
    count: () => roll(2, 3),
    cone: 90,
    speed: [3, 4],
    scale: () => 0.3
  },
  'sim:shieldgen': {
    shock: 'shock:shieldgen',
    label: 'Shield generator / radar dish destroyed',
    src: 'npcShieldGeneratorUpdate 0x800817D4, npcRadarDishUpdate 0x800DCCFC',
    n: '7 + rand % 3',
    count: () => roll(7, 3),
    cone: 60,
    speed: [1.5, 3],
    scale: stdScale
  },
  'sim:powergen': {
    shock: 'shock:powergen',
    label: 'Power generator destroyed',
    src: 'spawnDebrisBurstFromTemplate 0x80079000 (npcPowerGeneratorUpdate)',
    n: '12',
    count: () => 12,
    cone: 120,
    radius: 1.5,
    speed: [2, 4],
    scale: () => (Math.abs(R() / 320) + 0.6) * 1.5,
    note: 'The game fires it twice, at two template points.'
  },
  'sim:wd': {
    shock: 'shock:wd',
    label: 'World Devastator destroyed',
    src: 'npcWordDevastatorUpdate 0x8007FEC8',
    n: '40',
    count: () => 40,
    cone: 60,
    radius: 2,
    speed: [1.5, 2.8],
    scale: stdScale
  },
  'sim:watercraft': {
    shock: 'shock:watercraft',
    label: 'Water craft destroyed',
    src: 'npcWaterCraftHandleDestruction 0x800E5DB0 + 0x800E60B8',
    n: '4 + rand % 3 then 10 + rand % 5',
    count: () => roll(4, 3) + roll(10, 5),
    cone: 60,
    speed: [2, 3],
    scale: stdScale,
    note: 'The two calls play at once here.'
  },
  'sim:crash': {
    shock: 'shock:crash',
    label: 'Player craft ground crash',
    src: 'onPlayerCraftGroundCrash 0x800B0814',
    n: '10 + rand % 5',
    count: () => roll(10, 5),
    cone: 60,
    speed: [3, 4],
    scale: stdScale
  },
};

// Shockwave groups from the func_80072684 callers, all spawned on the same frame; ring = [mesh, pulse, f1, f2, f3, life, rgb, up].
// S is the owning object's size field, which the viewer cannot read: the Size slider sets it (sized entries only).
const SH_BROWN = 0x9c5210;

const SHOCKS = {
  'shock:ground': { label: 'Explosion shock sphere', src: 'triggerDistanceScaledExplosion 0x80074600', rings: () => [[2, 1, 0.05, 0.18, 0.4, 0.5, 0x803030]] },
  'shock:spray': {
    label: 'Spray emitter rings',
    src: 'func_8007559C (sprayEffectEmitterNpcHandler, S = 1)',
    sized: true,
    rings: (S) => [[3, 0, 0.1 * S, 0.7 * S, 0.7 * S, 0.37 * S, 0xe7faff], [1, 0, 0.15 * S, 1.5 * S, 0.5 * S, 0.7 * S, 0xe7faff]]
  },
  'shock:blast': {
    label: 'Large blast rings',
    src: 'func_80077AF0 (R = obj+0x12C)',
    sized: true,
    rings: (R) => [[2, 0, 1.3 * R, 1.9 * R, 0.8, 0.6], [2, 0, 1.1 * R, 2 * R, 0.8, 0.5], [3, 0, 0.9 * R, 2.2 * R, 0.8, 0.45]]
  },
  'shock:powergen': {
    label: 'Power generator rings',
    src: 'spawnDebrisBurstFromTemplate 0x80078E3C',
    rings: () => [[0, 0, 0.5, 15, 1.5, 0.5, 0xffffff, [0, 1, 0]], [0, 0, 0.5, 14, 1.5, 1], [0, 0, 0.5, 13, 1.5, 1.5], [2, 0, 0.5, 12, 0.75, 0.25]]
  },
  'shock:wd': {
    label: 'World Devastator part',
    src: 'npcWordDevastatorUpdate (each destroyed part)',
    rings: () => [[2, 0, 2.25, 3.6, 1, 0.6], [1, 0, 2.25, 5.7, 2, 1]]
  },
  // R = 1 / shldgen mesh size (+0x34) x item size; the 9259-unit shldgen mesh puts it near 0.055, so the spheres are 1.2x / 1.6x the generator.
  'shock:shieldgen': {
    label: 'Shield generator',
    src: 'npcShieldGeneratorUpdate (R = obj+0x3C)',
    sized: true,
    defSize: 0.055,
    rings: (R) => [[2, 0, 25 * R, 30 * R, 1, 1], [3, 0, 22 * R, 34 * R, 1, 0.8]]
  },
  'shock:crash': {
    label: 'Player craft ground crash',
    src: 'onPlayerCraftGroundCrash',
    rings: () => [[2, 1, 0.1875, 1.875, 1, 0.6, SH_BROWN], [1, 1, 0.1875, 1.875, 1, 0.4, SH_BROWN]]
  },
  'shock:probe': { label: 'Probe droid', src: 'npcProbeDriod', rings: () => [[1, 0, 0.1, 0.5, 0.1, 1]] },
  'shock:atat': {
    label: 'AT-AT destroyed',
    src: 'npcAtAtHandleDestruction stage 0 (S = obj+0x54 * 23.71)',
    sized: true,
    rings: (S) => [[2, 1, 2.2 * S, 3.5 * S, 1, 1, SH_BROWN], [3, 1, 2 * S, 3.3 * S, 1, 0.9, SH_BROWN], [1, 0, S, 4.9 * S, 1.5, 2, SH_BROWN]]
  },
  'shock:atst': {
    label: 'AT-ST destroyed',
    src: 'npcAtStHandleDestruction (S = 2 * obj+0x54)',
    sized: true,
    rings: (S) => [[2, 1, 0.75 * S, 1.2 * S, 1, 0.6, SH_BROWN], [1, 1, 0.75 * S, 0.9 * S, 1, 0.4, SH_BROWN]]
  },
  'shock:atpt': {
    label: 'AT-PT destroyed',
    src: 'npcAtPtUpdate (S = obj+0x54 * 13.333)',
    sized: true,
    rings: (S) => [[2, 1, 0.75 * S, 1.2 * S, 1, 0.6, SH_BROWN], [3, 1, 0.6 * S, S, 1, 0.6, SH_BROWN]]
  },
  // shortcut: the game aims this ring's axis at the player; here it lies flat (axis up).
  'shock:tie': { label: 'TIE destroyed (near the player)', src: 'npcTieVariantHandleDestruction', rings: () => [[1, 0, 0.1, 0.7, 0.15, 1]] },
  'shock:radar': {
    label: 'Radar dish destroyed',
    src: 'npcRadarDishUpdate (S = obj+0x50 * 20)',
    sized: true,
    rings: (S) => [[2, 1, 0.75 * S, 1.2 * S, 1, 0.4]]
  },
  'shock:watercraft': {
    label: 'Water craft destroyed',
    src: 'npcWaterCraftHandleDestruction (S = obj+0x70 * 40)',
    sized: true,
    rings: (S) => [[2, 1, 0.75 * S, 1.2 * S, 1, 0.6, 0xcefefb], [1, 1, 0.5 * S, 0.7 * S, 1, 0.4, 0xcefefb]]
  },
  'shock:missile': { label: 'Incoming missile (cutscene)', src: 'npcIncomingMissileUpdate', rings: () => [[2, 0, 0.5, 3, 1, 0.35]] },
  'shock:cutscene': {
    label: 'Cutscene blast rings',
    src: 'spawnCutsceneEffectsAndCues type 5/2 (S = cmd[0xC] / 500)',
    sized: true,
    rings: (S) => [[0, 0, 0.5, S, 1.5, 0.7, 0xffffff, [0, 1, 0]], [0, 0, 0.5, 0.9 * S, 1.5, 1.4], [0, 0, 0.5, 0.81 * S, 1.5, 2.1]]
  },
};

// Effect flipbooks share the sprite-anim frame format (parseSpriteAnim). Explosion sheets are the ones loadExplosionTextures
// (0x8006108C) loads; the rest are particle, environment and craft effect textures.
const EFFECTS = {
  simulations: [
    'sim:ground',
    ...Object.keys(BURSTS),
    'sim:land',
    'sim:shotdown',
    'sim:water',
    'sim:water_player',
    'sim:impact_fire',
    'sim:impact_ion',
    'sim:impact_small',
    'sim:fireworks'
  ],
  shockwaves: Object.keys(SHOCKS),
  explosions: ['data/explo2_IMGS', 'data/explo2hi_IMGS', 'data/ionexp_IMGS', 'data/ionex2_IMGS', 'data/smkexp_IMGS'],
  // part_spr packs several effects; one entry per frame-name group (srp_s_01 -> srp_s), in the game's D_80130C08 order.
  particles: ['data/part_spr#srp_s', 'data/part_spr#srp_f', 'data/part_spr#sm_f', 'data/part_spr#wsm_f', 'data/part_spr#spark', 'data/part_spr#starex', 'data/part_spr#trail', 'data/part_spr#halo'],
  environment: ['data/gnrc_stuff/wtrspray_ANM'],
  craft: ['data/pl_crafts/engine_TM', 'data/pl_crafts/engine2_TM', 'data/pl_crafts/xwng_glw', 'data/weapon_spr/tie_bomb', 'data/imp_stuff/wrld_vsanim'],
  // Texture sets, not animations: shown laid out, with no playback.
  textures: ['data/gnrc_stuff/tl_clouds', 'data/pl_crafts/shadows_TM'],
};

let selectedEffect = false;
let effect = null;
let effectClock = 0;
const TEX_NAMES = ['CI4', 'CI8', 'RGBA16', 'RGB24/RGBA32', 'Gray', 'Gray8'];

// Sprites sample v = 0 at the bottom, while decoded rows run top-down, so their textures get the rows reversed.
function modelTex(f)
{
  const t = new THREE.DataTexture(f.rgba, f.w, f.h, THREE.RGBAFormat);

  setFilter(t);
  t.needsUpdate = true;

  return t;
}

// A sheet's frames, each with its light key (f.key) taken before any filtering, since the game numbers frames by file position.
function keyedAnim(path, dv) {
  const frames = parseSpriteAnim(dv);

  spriteKeys(path, frames).forEach((k, i) => (frames[i].key = k));

  return frames;
}

function uprightTex(f)
{
  const row = f.w * 4;
  const data = new Uint8Array(f.rgba.length);

  for (let y = 0; y < f.h; y++)
    data.set(f.rgba.subarray(y * row, (y + 1) * row), (f.h - 1 - y) * row);

  const t = new THREE.DataTexture(data, f.w, f.h, THREE.RGBAFormat);

  t.userData.sprKey = f.key;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  setFilter(t);
  t.needsUpdate = true;

  return t;
}

async function showEffect(id, keepView = false)
{
  setContext(false, true);
  selected = id;
  syncBackButton();
  selectedLevel = false;
  selectedEffect = true;
  renderList();
  $('objRow').hidden = $('lodRow').hidden = true;
  $('fxChanceRow').hidden = $('fxChanceRow2').hidden = !(BURSTS[id] || id === 'sim:land');

  // Simulations run on the game's own timing, so the flipbook frame rate and blend toggle do not apply to them.
  $('fxFpsRow').hidden = $('fxAddRow').hidden = !!SIMS[id];

  const sizedShock = SHOCKS[id]?.sized ? SHOCKS[id] : (SHOCKS[BURSTS[id]?.shock]?.sized ? SHOCKS[BURSTS[id].shock] : null);

  $('fxSizeRow').hidden = !sizedShock;
  $('fxCraftRow').hidden = id !== 'sim:shotdown';

  if (id === 'sim:shotdown' && !$('optFxCraft').options.length)
  {
    // Wingman models first (the craft npcWingmanUpdate flies), then the other player and Imperial craft; c_* models are cockpits.
    const crafts = [...rom.assets.values()].filter((a) => a.name.endsWith('_HOB') && a.size > 8 && /^data\/(pl_crafts|imp_stuff\/tie)/.test(a.path) && !a.name.startsWith('c_')).map((a) => a.path.replace(/^data\/|_HOB$/g, ''));
    const wm = crafts.filter((c) => /\/wm/.test(c));
    const other = crafts.filter((c) => !/\/wm/.test(c));

    $('optFxCraft').innerHTML = [
      ['Wingmen', wm],
      ['Other craft', other]
    ].map(([g, list]) => `<optgroup label="${g}">${list.map((c) => `<option value="${esc(c)}">${esc(c.split('/').pop())}</option>`).join('')}</optgroup>`).join('');
    $('optFxCraft').value = crafts.includes('pl_crafts/wmxwng') ? 'pl_crafts/wmxwng' : crafts[0];
  }

  // A newly picked effect starts at its own size estimate; a refresh keeps the slider where the user put it.
  if (sizedShock && !keepView) {
    $('optFxSize').value = sizedShock.defSize ?? 1;
    $('fxSizeVal').textContent = $('optFxSize').value;
  }

  if (SIMS[id]) {
    $('fxModeRow').hidden = $('fxBurstRow').hidden = true;

    return showSim(id, keepView);
  }

  // Smoke is the only explosion sheet that defaults to particle playback; the rest play as flipbooks until the user switches.
  if (!keepView)
    $('optFxMode').value = EFFECTS.explosions.includes(id) && id !== 'data/smkexp_IMGS' ? 'flipbook' : 'particle';

  const [path, part] = id.split('#');
  const frames = keyedAnim(path, await rom.read(path)).filter((f) => f.rgba && (!part || f.name.replace(/[_\d]+$/, '') === part));

  // Craft shadows narrower than tall are left halves cut at the right edge (the square Falcon/destr2 are whole), so mirror them out.
  if (path.endsWith('shadows_TM'))
    frames.forEach((f, i) => {
      if (f.w >= f.h)
        return;

      const w = f.w * 2;
      const rgba = new Uint8Array(w * f.h * 4);

      for (let y = 0; y < f.h; y++)
        for (let x = 0; x < w; x++) {
          const s = (y * f.w + (x < f.w ? x : w - 1 - x)) * 4;

          rgba.set(f.rgba.subarray(s, s + 4), (y * w + x) * 4);
        }

      frames[i] = { ...f, w, rgba };
    });

  const add = $('optFxAdd').checked;

  const texOf = (f) => {
    const t = new THREE.DataTexture(f.rgba, f.w, f.h, THREE.RGBAFormat);

    t.userData.sprKey = f.key;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    setFilter(t);
    t.needsUpdate = true;

    return t;
  };

  const matOf = (map) => new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    blending: add ? THREE.AdditiveBlending : THREE.NormalBlending
  });

  // Texture rows run top-down (v = 0 at the top, as on the models), so the plane's v is flipped.
  const plane = (w, h) => {
    const g = new THREE.PlaneGeometry(w, h);
    const uv = g.attributes.uv;

    for (let i = 0; i < uv.count; i++)
      uv.setY(i, 1 - uv.getY(i));

    return g;
  };

  const group = new THREE.Group();
  const maps = frames.map(texOf);

  // The playing frame, 1 unit per texel, with every frame laid out in a strip below it.
  const maxW = Math.max(...frames.map((f) => f.w));
  const maxH = Math.max(...frames.map((f) => f.h));
  const main = new THREE.Mesh(plane(frames[0].w, frames[0].h), matOf(maps[0]));

  main.userData.fxMain = true;
  group.add(main);

  // Texture sets and single frames have nothing to play: shown as stills with no playback controls.
  const still = EFFECTS.textures.includes(id) || frames.length === 1;

  // Removed rather than hidden: framing measures invisible meshes too, which pushed the view up.
  if (still)
    group.remove(main);

  const cell = Math.max(maxW, maxH) * (still ? 1 : 0.5);
  const perRow = Math.max(1, Math.min(frames.length, still ? 5 : 10));

  frames.forEach((f, i) => {
    const s = cell / Math.max(f.w, f.h);
    const m = new THREE.Mesh(plane(f.w * s, f.h * s), matOf(maps[i]));

    m.position.set(((i % perRow) - (perRow - 1) / 2) * cell * 1.15, -maxH / 2 - cell * (0.9 + Math.floor(i / perRow) * 1.15), 0);
    group.add(m);
  });

  setRoot(group);
  scene.background = fxBg;

  const n = frames.length;

  // Flipbook: one pass through the frames at the chosen frame rate; the main quad resizes when frame sizes differ (part_spr).
  const showFrame = (i) => {
    const f = frames[i];

    main.material.map = maps[i];
    main.material.needsUpdate = true;

    if (main.geometry.parameters.width !== f.w || main.geometry.parameters.height !== f.h)
    {
      main.geometry.dispose();
      main.geometry = plane(f.w, f.h);
    }
  };

  const fx = {
    reset() { effectClock = 0; showFrame(0); },
    step(dt) { effectClock += dt * +$('optFxFps').value; showFrame(Math.floor(effectClock) % n); },
    done: () => effectClock >= n,
  };

  frames.forEach((f, i) => (f.map = maps[i]));

  const def = !still && PARTICLES[id];
  const particle = def && $('optFxMode').value === 'particle';

  $('fxModeRow').hidden = !def;
  $('fxBurstRow').hidden = !particle;

  if (particle)
  {
    // The hi-detail fire plays the 20 lo frames with hi frames swapped in for the second half of each step, so it needs both sets.
    const lo = def.hi ? keyedAnim('data/explo2_IMGS', await rom.read('data/explo2_IMGS')).filter((f) => f.rgba) : frames;

    // Sprite copies with upright textures (the strip planes keep theirs).
    const up = (list) => list.map((f) => ({ ...f, map: uprightTex(f) }));
    const P = { def, frames: up(lo), hiFrames: def.hi ? up(frames) : null, group: new THREE.Group(), live: [] };

    // Smoke takes its RGB from smkexp_PAL by level (the game indexes it with gCurrentLevel); level 0's entry here.
    if (def.kind === 'smoke' && rom.assets.has('data/smkexp_PAL'))
    {
      const pal = await rom.read('data/smkexp_PAL');

      P.tint = new THREE.Color(pal.getUint8(0) / 255, pal.getUint8(1) / 255, pal.getUint8(2) / 255);
    }

    main.visible = false;
    group.add(P.group);
    fx.particles = P;

    fx.reset = () => {
      for (const p of P.live) { P.group.remove(p.sprite); p.sprite.material.dispose(); }
      P.live = [];
      seedRnd(fxSeed);
      spawnParticles();
    };

    fx.step = tickParticles;
    fx.done = () => !P.live.length;
  }

  stats = {
    effect: PART_LABELS[id] ?? id.split('/').pop(),
    frames: frames.length,
    size: [...new Set(frames.map((f) => f.w + 'x' + f.h))].join(', '),
    format: [...new Set(frames.map((f) => TEX_NAMES[f.type] ?? 'type ' + f.type))].join(', ')
  };

  hud();

  if (!keepView)
    frame(group, new THREE.Vector3(0, 0, 1));

  $('fxPanel').hidden = still;

  if (!still)
    timelineStart(fx);

  // Texture sets are not drawn as effect sprites, so they take no sprite lights.
  if (still) {
    lightsFx = null;
    lightsPanel();
  } else
    await lightsShowFx(frames.map((f) => f.key), id);
}

// Particle handlers from the game code (asm/main/5FA70.s, constants 3BF00.rodata.s); r = (rand & 0xFF) / 255, dt in seconds:
// fire 0x80060690: scale (r + 2.5) * s * 0.25, timer += dt * 20, frame = trunc(timer), gone at 20 (hi set: hi frame when frac > 0.5).
// ion 0x80060900 kind 0: scale0 (|rand7 - 64| / 256 + 0.625) * A, vel B * 0.875 - scale0 per second, frame timer * 20 % 6,
//   full alpha for 0.5 s then -512/s. kind 1: frame (age * 16) % 8, alpha 255 - 510 * age, scale += vel * dt * 2, gone at 0.5 s.
// smoke 0x80060D8C: scale (r + 2.5) * s * 0.25, * 1.1 per 30 Hz tick, alpha -512/s, rises 1 unit/s, RGB from smkexp_PAL[level].
const PARTICLES = {
  'data/explo2_IMGS': { kind: 'fire', s: 1 },
  'data/explo2hi_IMGS': { kind: 'fire', s: 1, hi: true },
  'data/ionexp_IMGS': { kind: 'ion0', A: 0.4, B: 0.85 },
  'data/ionex2_IMGS': { kind: 'ion1', A: 0.4, B: 0.8 },
  'data/smkexp_IMGS': { kind: 'smoke', s: 0.5 },
};

function spawnParticles() {
  const P = effect.particles;
  const frames = P.frames;
  const spread = Math.max(frames[0].w, frames[0].h) * 0.6;

  for (let k = 0; k < +$('optFxBurst').value; k++)
  {
    const r = rnd();
    const def = P.def;
    const p = { age: 0, timer: 0, alpha: 255, tick: 0 };

    if (def.kind === 'fire' || def.kind === 'smoke')
      p.scale = (r + 2.5) * def.s * 0.25;
    else
    {
      p.scale = (Math.abs(Math.floor(rnd() * 128) - 64) / 256 + 0.625) * def.A;
      p.vel = def.B * 0.875 - p.scale;
    }

    const mat = new THREE.SpriteMaterial({
      map: frames[0].map,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: $('optFxAdd').checked ? THREE.AdditiveBlending : THREE.NormalBlending,
      color: P.tint ?? 0xffffff
    });

    p.sprite = new THREE.Sprite(mat);
    p.sprite.scale.setScalar(0);

    // Spread is a viewer choice (one particle at the centre, the rest around it).
    if (k)
      p.sprite.position.set((rnd() - 0.5) * spread, (rnd() - 0.5) * spread, (rnd() - 0.5) * spread);

    P.group.add(p.sprite);
    P.live.push(p);
  }
}

// One particle step per its game handler; returns the frame texture to show, or null once the particle is gone.
function stepParticle(p, def, dt, frames, hiFrames)
{
  p.age += dt;

  if (def.kind === 'fire')
  {
    p.timer += dt * 20;

    const idx = Math.floor(p.timer);

    if (idx >= 20)
      return null;

    return def.hi && hiFrames && idx < 19 && p.timer - idx > 0.5 ? hiFrames[idx].map : frames[Math.min(idx, frames.length - 1)].map;
  }

  if (def.kind === 'ion0')
  {
    p.timer += dt * 20;
    p.scale += p.vel * dt;

    if (p.age >= 0.5)
      p.alpha -= dt * 512;

    return p.alpha > 0 ? frames[Math.floor(p.timer) % frames.length].map : null;
  }

  if (def.kind === 'ion1') {
    if (p.age > 0.5)
      return null;

    p.alpha = 255 - 510 * p.age;
    p.scale += p.vel * dt * 2;

    return frames[Math.floor(p.age * 16) % frames.length].map;
  }

  // Smoke grows per 30 Hz game tick, not per second, and rises 1 unit/s.
  for (p.tick += dt; p.tick >= 1 / 30; p.tick -= 1 / 30)
    p.scale *= 1.1;

  p.alpha -= dt * 512;
  p.sprite.position.y += dt;

  return p.alpha > 0 ? frames[0].map : null;
}

function tickParticles(dt)
{
  const P = effect.particles;

  for (const p of P.live)
  {
    const map = stepParticle(p, P.def, dt, P.frames, P.hiFrames);
    if (!map) { p.dead = true; continue; }
    p.sprite.material.map = map;
    p.sprite.material.opacity = p.alpha / 255;

    // shortcut: quad size = scale x frame width in texels; how the game maps scale to world size is not traced.
    p.sprite.scale.setScalar(p.scale * P.frames[0].w);
  }

  for (const p of P.live)
    if (p.dead) { P.group.remove(p.sprite); p.sprite.material.dispose(); }

  P.live = P.live.filter((p) => !p.dead);
}

// ---------- effect simulations ----------
// Whole effects rebuilt from the game's spawners (asm/main/738F0.s), in world units on a ground plane (three.js Y up; the game's
// "up" is -Y). Effect textures come from part_spr in the order of the game's table D_80130C08: 6..11 = srp_f comet fireballs.
const PART_LABELS = {
  'data/part_spr#srp_s': 'Smoke trail puffs',
  'data/part_spr#srp_f': 'Comet fireballs (debris)',
  'data/part_spr#sm_f': 'Smoke (plume)',
  'data/part_spr#wsm_f': 'Water mist (splash)',
  'data/part_spr#spark': 'Spark (embers)',
  'data/part_spr#starex': 'Star flare',
  'data/part_spr#trail': 'Trail streak',
  'data/part_spr#halo': 'Halo glow'
};

const SIMS = {
  ...Object.fromEntries(Object.entries(SHOCKS).map(([k, s]) => [
    k,
    {
      label: s.label,
      tip: `Shockwave rings that grow, spin and fade${s.sized ? ', scaled by the Size slider' : ''}`
    }
  ])),
  'sim:ground': {
    label: 'Ground explosion',
    tip: 'Debris fireballs, a shock sphere and embers, with dust where the fireballs land'
  },
  ...Object.fromEntries(Object.entries(BURSTS).map(([k, b]) => [
    k,
    {
      label: b.label,
      tip: `${b.n} debris chunks thrown upward${b.shock ? `, with the ${SHOCKS[b.shock].label} shockwaves` : ''}`
    }
  ])),
  'sim:shotdown': {
    label: 'Craft shot down',
    tip: 'Smoke and small fires trail the craft as it crashes'
  },
  'sim:land': {
    label: 'Debris landing',
    tip: 'A smoke puff, sometimes with another chunk or a smoke plume'
  },
  'sim:impact_fire': { label: 'Laser impact', tip: 'One fire particle' },
  'sim:impact_ion': { label: 'Ion impact', tip: 'One ion particle' },
  'sim:impact_small': {
    label: 'Small impact',
    tip: 'Embers and one small fire particle'
  },
  'sim:water': {
    label: 'Water hit',
    tip: 'Spray and a splash, from a hit by anyone but the player'
  },
  'sim:fireworks': {
    label: 'Fireworks',
    tip: 'Rockets that rise and burst into sparks'
  },
  'sim:water_player': {
    label: 'Water hit (player)',
    tip: 'The water hit plus a full explosion, from a hit by the player'
  },
};

// Effect kit: the particle, shockwave, debris and emitter helpers, spawning into `group` (Y up) with items stepped by the caller.
// ground(x, z) is the floor height debris lands on (the Effects tab's grid is 0; cutscenes pass the terrain).
async function fxKit(group, ground = () => 0)
{
  // Parsed once per sheet (cleared with the other caches): re-decoding every sheet made each sim slow to open.
  // Effect sprites are always bilinear, as the RDP draws them: these sheets are small (fire 40x42) and drawn large, so the Filtering option's Nearest default would turn them into blocks.
  const smooth = (t) => Object.assign(t, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, generateMipmaps: false, needsUpdate: true });

  const art = (path) => {
    if (!artCache.has(path))
      artCache.set(path, rom.read(path).then((dv) => keyedAnim(path, dv).filter((f) => f.rgba).map((f) => ({ ...f, map: smooth(uprightTex(f)) }))));

    return artCache.get(path);
  };

  // fireHi: the Expansion Pak's in-between fire frames (explo2hi, explo004, explo012, ...), shown for the second half of each lo frame
  // (0x80130B63 set); the recomp runs with the pak.
  const [spr, fire, ion2, smoke, sfx, wtr, wtrAnm, ionx, fireHi] = await Promise.all([
    art('data/part_spr'),
    art('data/explo2_IMGS'),
    art('data/ionex2_IMGS'),
    art('data/smkexp_IMGS'),
    loadModel('data/gnrc_stuff/sfx'),
    loadModel('data/gnrc_stuff/wtrspray'),
    art('data/gnrc_stuff/wtrspray_ANM'),
    art('data/ionexp_IMGS'),
    art('data/explo2hi_IMGS')
  ]);

  const pal = await rom.read('data/smkexp_PAL');
  const smokeTint = new THREE.Color(pal.getUint8(0) / 255, pal.getUint8(1) / 255, pal.getUint8(2) / 255);

  // Water smoke (D_801398C0) takes its RGB from the palette's second plane at +0x80.
  const waterTint = new THREE.Color(pal.getUint8(0x80) / 255, pal.getUint8(0x81) / 255, pal.getUint8(0x82) / 255);
  const items = [];
  const blend = () => ($('optFxAdd').checked ? THREE.AdditiveBlending : THREE.NormalBlending);

  // A sprite is drawn at one depth (its centre; the F5 0xBD sprite's primDepth), so one whose centre is under the terrain is hidden whole;
  // a camera-facing quad would otherwise poke its upper half out of the ground.
  const buried = (o) => o.position.y < ground(o.position.x, o.position.z);

  const sprite = (map, tint) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false, blending: blend(), color: tint ?? 0xffffff }));

    // Zero until its first step sizes it; three's default 1x1 unit quad would flash for a frame when spawned mid-tick.
    s.scale.setScalar(0);
    group.add(s);

    return s;
  };

  // Billboard particles reuse the handlers; shortcut: a particle's scale is drawn as its quad size in world units (not traced).
  const particle = (def, pos, frames, tint) => {
    const p = { age: 0, timer: 0, alpha: 255, tick: 0 };
    const hi = frames === fire && fireHi.length ? fireHi : null;
    const sdef = hi ? { ...def, hi: true } : def;

    if (def.kind === 'ion1')
    {
      p.scale = (Math.abs(Math.floor(rnd() * 128) - 64) / 256 + 0.625) * def.A;
      p.vel = def.B * 0.875 - p.scale;
    }
    else
      p.scale = (rnd() + 2.5) * def.s * 0.25;

    p.sprite = sprite(frames[0].map, tint);
    p.sprite.position.copy(pos);

    items.push({
      obj: p.sprite,
      step: (dt) => {
        const map = stepParticle(p, sdef, dt, frames, hi);

        if (!map)
          return false;

        p.sprite.material.map = map;
        p.sprite.material.opacity = p.alpha / 255;
        p.sprite.scale.setScalar(p.scale);
        p.sprite.visible = !buried(p.sprite);

        return true;
      }
    });
  };

  // Debris fireball 0x8007413C: launched within 50 degrees of up at 0.8..3.5 units/s, gravity 5, frame += 10/s while falling
  // (max 5), rolled to its travel direction + 45 degrees, removed on hitting the ground.
  const debris = (pos, size) => {
    const tilt = THREE.MathUtils.degToRad(rnd() * 50);
    const az = rnd() * Math.PI * 2;
    const speed = 0.8 + rnd() * 2.7;
    const vel = new THREE.Vector3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)).multiplyScalar(speed);
    const s = sprite(spr[6].map);

    s.position.copy(pos);
    s.scale.setScalar(size);

    let frame = 0;

    items.push({
      obj: s,
      step: (dt) => {
        s.position.addScaledVector(vel, dt);
        vel.y -= 5 * dt;

        if (vel.y < 0)
          frame = Math.min(5, frame + 10 * dt);

        s.material.map = spr[6 + Math.floor(frame)].map;
        s.material.rotation = Math.atan2(-vel.x, vel.y) + Math.PI / 4;

        const floor = ground(s.position.x, s.position.z);

        if (s.position.y > floor)
          return true;

        // Landing: a type-3 splash 0.2 above the ground, tinted by the fireball's +0x60 colour: D_8003D0CC 0x7C2206FF, a brown dust kick-up.
        splash(new THREE.Vector3(s.position.x, floor + 0.2, s.position.z), { sx: 0.05, sy: 0.2, grow: 0.15, rate: 2, amp: 0.4, color: 0x7c2206 });

        return false;
      }
    });
  };

  // Shock sphere 0x8006FC90 (sfx shock_sph): 0.5 s, scale 0.05 -> 0.18, alpha 1 -> 0.
  // Splash func_80072EC4: the wtrspray mesh scaled (sx, sy, sx) with no yaw, primitive colour (white unless given) with alpha 1 - age, age += rate/s
  // (gone at 1); x/z grow by grow * rate per second. With amp, y follows amp * sin(phase), phase sweeping asin(sy / amp) -> pi over
  // the life (min 0.01). Its waterwhite_1 texture cycles the wtrspray_ANM frames at 12 fps (func_80072CF0).
  const splash = (pos, { sx, sy, grow, rate, amp, color = 0xffffff }) => {
    const obj = wtr.hob.objects.find((o) => o.name === 'wtrspray') ?? wtr.hob.objects[0];
    const g = buildObject(obj, wtr, 'data/gnrc_stuff/wtrspray', { tris: 0, verts: 0, parts: 0 });

    g.rotation.x = Math.PI;

    const tex = new THREE.DataTexture(wtrAnm[0].rgba, wtrAnm[0].w, wtrAnm[0].h, THREE.RGBAFormat);

    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    setFilter(tex);
    tex.needsUpdate = true;

    // shortcut: plain alpha blend; the handler sets only the primitive colour, and its render mode (func_8005955C 0x09010000) is not decoded.
    const mat = new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });

    g.traverse((o) => o.isMesh && (o.material = mat));

    const holder = new THREE.Group();

    holder.add(g);
    holder.position.copy(pos);
    holder.scale.set(sx, sy, sx).multiplyScalar(HOB_TO_WORLD);
    group.add(holder);

    const phase0 = amp ? Math.asin(Math.min(1, sy / amp)) : 0;
    let age = 0;
    let t = 0;
    let frame = 0;

    items.push({
      obj: holder,
      step: (dt) => {
        age += rate * dt;
        t += dt;
        if (age >= 1) { tex.dispose(); return false; }
        sx += grow * rate * dt;

        if (amp)
          sy = Math.max(0.01, amp * Math.sin(phase0 + (Math.PI - phase0) * age));

        holder.scale.set(sx, sy, sx).multiplyScalar(HOB_TO_WORLD);
        mat.opacity = 1 - age;

        const f = Math.floor(t * 12) % wtrAnm.length;
        if (f !== frame) { frame = f; tex.image.data = wtrAnm[f].rgba; tex.needsUpdate = true; }

        return true;
      }
    });
  };

  // Shockwave func_80072684 -> handler func_8006FC90; ring = [mesh, pulse, f1, f2, f3, life, rgb, up] (see SHOCKS). Mesh 0 shock_sml,
  // 1 shock_big, 2/3 shock_sph. t runs 1 -> 0 over life; p = 1 - t. Scale (s, f3 * s, s): plain s = f1 + (f2 - f1) sin(p pi/2); pulse
  // (flag 0x8000) s = f1 + (f2 - f1) sin(p pi) to p = 0.5, then f2 sin(p pi). Alpha t, spin 640 deg/s about the up axis. shock_sph's
  // explo_tex material steps explo2 frames trunc(p * 20) (mesh 2) or ionexp frames trunc(p * 6) (mesh 3); sml/big keep their textures.
  const SHOCK_MESH = ['shock_sml', 'shock_big', 'shock_sph', 'shock_sph'];

  const shockwave = (pos, [mi, pulse, f1, f2, f3, life, rgb = 0xffffff, up]) => {
    const obj = sfx.hob.objects.find((o) => o.name === SHOCK_MESH[mi]);
    const g = buildObject(obj, sfx, 'data/gnrc_stuff/sfx', { tris: 0, verts: 0, parts: 0 });

    g.rotation.x = Math.PI;

    // Model UVs read rows top-down, so the sphere gets unflipped copies of the frames (the sprite maps are flipped for billboards).
    const anim = (mi === 2 ? fire : (mi === 3 ? ionx : null))?.map((f) => (f.modelMap ??= smooth(modelTex(f))));
    const mats = [];

    g.traverse((o) => {
      if (!o.isMesh)
        return;

      const own = (Array.isArray(o.material) ? o.material : [o.material]).map((m) => m.map ?? null);

      // The game's translucent pass (render mode G_RM_ZB_XLU_SURF, combine TEXEL0 * SHADE, alpha TEXEL0_A * PRIM_A): a normal alpha blend with no
      // depth write, the white shckwv texture times the face colour, and the face alpha (shock_sml 0x80) times life (applyRgbaTintToMeshVertices).
      const faceA = o.geometry.attributes.color?.itemSize === 4 ? o.geometry.attributes.color.getW(0) : 1;

      o.material = own.map((map) => {
        // shortcut: the shock_sph fireball (explosion frames swapped in) stays additive; drawn with that blend its frames' dark fringe turns it into a
        // dark dome. The frames' alpha path through the same combine is not traced.
        const m = anim
          ? new THREE.MeshBasicMaterial({
            map: anim[0],
            color: rgb,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            fog: false
          })
          : new THREE.MeshBasicMaterial({ map, color: rgb, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });

        m.userData.faceA = anim ? 1 : faceA;
        mats.push(m);

        return m;
      });
    });

    const spin = new THREE.Group();
    const holder = new THREE.Group();

    spin.add(g);
    holder.add(spin);
    holder.position.copy(pos);

    if (up)
      holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...up).normalize());

    holder.scale.set(f1, f3 * f1, f1).multiplyScalar(HOB_TO_WORLD);
    group.add(holder);

    let t = 1;

    items.push({
      obj: holder,
      step: (dt) => {
        t -= dt / life;
        if (t <= 0) { mats.forEach((m) => m.dispose()); return false; }
        const p = 1 - t;
        const s = !pulse ? f1 + (f2 - f1) * Math.sin(p * Math.PI / 2) : (p < 0.5 ? f1 + (f2 - f1) * Math.sin(p * Math.PI) : f2 * Math.sin(p * Math.PI));

        holder.scale.set(s, f3 * s, s).multiplyScalar(HOB_TO_WORLD);
        spin.rotation.y += THREE.MathUtils.degToRad(640) * dt;

        const map = anim && anim[Math.min(anim.length - 1, Math.trunc(p * (mi === 2 ? 20 : 6)))];

        for (const m of mats)
        {
          m.opacity = t * m.userData.faceA;
          if (map && m.map !== map) { m.map = map; m.needsUpdate = true; }
        }

        return true;
      }
    });
  };

  // debris1 model chunk 0x8006F6A0: velocity {vec.x, up 1, vec.z}, spin |v| * 360 deg/s, gravity 4, bounces, 2 s life.
  const chunk = (pos, vel = new THREE.Vector3((rnd() - 0.5) * 0.6, 1, (rnd() - 0.5) * 0.6), lands = true, scale = 0.1) => {
    const obj = sfx.hob.objects.find((o) => o.name === 'debris1');
    const g = buildObject(obj, sfx, 'data/gnrc_stuff/sfx', { tris: 0, verts: 0, parts: 0 });
    const holder = new THREE.Group();

    holder.add(g);

    // shortcut: the record's scale is drawn relative to the landing chunk's 0.1 at a viewer-chosen 0.025; the real mesh scale is not traced.
    holder.scale.setScalar(0.25 * scale * HOB_TO_WORLD);
    holder.position.copy(pos);
    group.add(holder);

    // The default velocity is the landing chunk's {vec.x, 1, vec.z} with a small random drift standing in for the object's vec.
    const spin = vel.length() * 2 * Math.PI;
    let t = 0;
    let landed = !lands;

    items.push({
      obj: holder,
      step: (dt) => {
        t += dt;
        holder.position.addScaledVector(vel, dt);
        vel.y -= 4 * dt;

        const floor = ground(holder.position.x, holder.position.z);

        if (holder.position.y < floor)
        {
          holder.position.y = floor;
          vel.y = -vel.y * 0.5;

          // shortcut: the landing effect fires on the first ground contact; npcDebris1Update's exact trigger condition is not traced.
          if (!landed) { landed = true; landing(holder.position.clone().setY(floor + 0.3)); }
        }

        holder.rotation.x += spin * dt;
        holder.rotation.z += spin * 0.7 * dt;

        return t < 2;
      }
    });
  };

  // Emitter 0x800403EC (spawn func_800409A4, tick func_8004118C in asm/main/40F10.s): `rate` particles/s up to `max`, each launched
  // at `vel` up, turned by +-spread/2 degrees about Z and X, scattered by +-scatter, moving at v * (1 - drag) with no gravity, size
  // start -> end over `life`, frames stepped evenly over life, colour/alpha from a 16-step part_pal ramp (alpha in the 0x200 plane).
  const pp = await rom.read('data/part_pal');

  const rampColor = (ramp, step) => {
    const e = ramp * 16 + step;

    return [pp.getUint8(e * 4) / 255, pp.getUint8(e * 4 + 1) / 255, pp.getUint8(e * 4 + 2) / 255, pp.getUint8(0x200 + e * 4) / 255];
  };

  const emitter = (pos, e) => {
    // e.at(t) moves the source over the emitter's time (attached emitters); e.dir is a launch vector instead of e.vel straight up;
    // e.art is the frame sheet (part_spr by default); without e.ramp the sprites stay untinted.
    let acc = 0;
    let left = e.max;
    let time = 0;

    const spawnOne = () => {
      const rot = new THREE.Euler(THREE.MathUtils.degToRad(Math.floor(rnd() * e.spread) - e.spread / 2), 0, THREE.MathUtils.degToRad(Math.floor(rnd() * e.spread) - e.spread / 2));
      const vel = (e.dir ? new THREE.Vector3(...e.dir) : new THREE.Vector3(0, e.vel, 0)).applyEuler(rot).multiplyScalar(1 - e.drag);
      const s = sprite((e.art ?? spr)[e.frames[0]].map);

      s.position.copy(e.at ? e.at(time) : pos).add(new THREE.Vector3((rnd() * 2 - 1) * e.scatter, 0, (rnd() * 2 - 1) * e.scatter));

      let age = 0;

      items.push({
        obj: s,
        step: (dt) => {
          age += dt;

          if (age >= e.life)
            return false;

          const f = age / e.life;

          s.position.addScaledVector(vel, dt);
          s.material.map = (e.art ?? spr)[e.frames[Math.min(e.frames.length - 1, Math.floor(f * e.frames.length))]].map;

          const [r, g, b, a] = e.ramp == null ? [1, 1, 1, 1] : rampColor(e.ramp, Math.floor(f * 16));

          s.material.color.setRGB(r, g, b);
          s.material.opacity = a;

          // shortcut: size is drawn as the quad's full width in world units; half-extent vs width is not traced.
          s.scale.setScalar(Math.max(1e-4, e.size0 + (e.size1 - e.size0) * f));
          s.visible = !buried(s);

          return true;
        }
      });
    };

    // The emitter itself is an item until its count is spent, spawning floor(accumulated rate) particles per tick.
    items.push({
      obj: new THREE.Object3D(),
      step: (dt) => {
        time += dt;

        for (acc += dt * e.rate; acc >= 1 && left > 0; acc--, left--)
          spawnOne();

        return left > 0;
      }
    });
  };

  // 0x8007483C on land: smoke, then r = rand % 100 picks another chunk (r < 2) or the plume (r < 10). Rolled separately here so each
  // slider works at any value; the extra chunk does not land-trigger again, or 100% would chain forever.
  const landing = (pos) => {
    particle({ kind: 'smoke', s: 0.5 }, pos, smoke, smokeTint);

    if (chance(+$('optChunkPct').value))
      chunk(pos, undefined, false);

    if (chance(+$('optPlumePct').value))
      plume(pos);
  };

  // 0x80073750 (pos, id, 1.2, 0.25, [0.8, 0.5]): 2 smoke puffs at 4.8/s rising 0.8 * 0.2 units/s, 1.5 s, sm_f01 -> sm_f02, ramp 0.
  const plume = (pos) => emitter(pos, {
    rate: 4.8,
    max: 2,
    vel: 0.8,
    spread: 0,
    scatter: 0.03,
    drag: 0.8,
    life: 1.5,
    size0: 33 / 256,
    size1: 97 / 256,
    frames: [12, 13],
    ramp: 0
  });

  // Camera distance the size/count formulas use (dist 2.5 = the ground explosion's full 7-chunk range).
  const d = 2.5;

  // 0x80073E4C ember burst (pos, s, vy): n = 20 within 6 units, all directions at vy, 1 s, size 1.5*sz -> ~0, spark, ramp 4.
  const embers = (pos, s, vy) => {
    const sz = (s * d) / 4.5;

    emitter(pos, {
      rate: 120,
      max: d <= 6 ? 20 : Math.max(1, Math.trunc(120 / d)),
      vel: vy,
      spread: 360,
      scatter: 0.025,
      drag: 0,
      life: 1,
      size0: 1.5 * sz + 1 / 256,
      size1: 0.0005 * sz,
      frames: [15],
      ramp: 4
    });
  };

  // triggerDistanceScaledExplosion 0x80074600(pos, 0.1, 0.4, 1.0): dist 2.5 -> ratio 1 -> 7 chunks of size 0.1 +- 0.05, shock sphere, embers.
  const explosion = (pos) => {
    for (let i = 0; i < 7; i++)
      debris(pos, Math.max(0.001, 0.1 + (Math.floor(rnd() * 128) - 64) / 1280));

    shockwave(pos, SHOCKS['shock:ground'].rings(1)[0]);
    embers(pos, 0.1, 0.4);
  };

  return { items, blend, sprite, particle, debris, splash, SHOCK_MESH, shockwave, chunk, pp, rampColor, emitter, landing, plume, d, embers, explosion, fireHi,
    spr, fire, ion2, smoke, sfx, wtr, wtrAnm, ionx, smokeTint, waterTint };
}

async function showSim(id, keepView)
{
  const craftId = id === 'sim:shotdown' && $('optFxCraft').value;
  const craft = craftId && (await loadModel('data/' + craftId));
  const group = new THREE.Group();

  group.add(new THREE.GridHelper(10, 20, 0x444a55, 0x2a2f3a));

  // Depth-only ground just under the grid: hides what sinks below the surface (the lower half of shock spheres), as terrain and water do in game.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ colorWrite: false }));

  ground.position.y = -0.002;
  ground.renderOrder = -1;
  ground.name = 'fxGround';
  group.add(ground);
  setRoot(group);
  scene.background = fxBg;

  if (id === 'sim:fireworks')
  {
    // The cutscene launcher, centred so the rockets start on the grid (game space is Y down, so the bursts sit 1.5 above it).
    const space = new THREE.Group();
    const em = FIREWORK_EMITTERS[8];

    space.rotation.x = Math.PI;
    group.add(space);

    const fw = await buildFireworks([{ ...em, at: 0, c: [0, -1.5, 0] }], space, await loadModel('data/weapons'), { tris: 0, verts: 0, parts: 0 });
    let t = 0;

    stats = { simulation: SIMS[id].label };
    hud();

    if (!keepView)
      frameBox(new THREE.Box3(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(2, 2.5, 2)), new THREE.Vector3(0.6, 0.3, 0.8));

    timelineStart({ sim: true, reset() { t = 0; poseFireworks(fw, 0); }, step(dt) { t += dt; poseFireworks(fw, t); }, done: () => t > em.life + 4.4 });
    await lightsShowFx([], null);

    return;
  }

  const kit = await fxKit(group);

  await lightsShowFx([kit.spr, kit.fire, kit.ion2, kit.smoke, kit.wtrAnm, kit.ionx, kit.fireHi].flat().map((f) => f.key), null);

  const { items, sprite, particle, debris, splash, SHOCK_MESH, shockwave, chunk, emitter, landing, plume, d, embers, explosion, spr, fire, ion2, smoke, sfx, wtr, wtrAnm, ionx, smokeTint, waterTint } = kit;
  const at = new THREE.Vector3(0, 0, 0);
  const above = new THREE.Vector3(0, 0.3, 0);

  // npcWingmanUpdate's shot-down state calls func_800D8988: three emitters on the craft node at (0, 0.05, -0.2) (game space), all 20/s,
  // +-2.5 deg, scatter 0.1, part_pal ramp 0: sm_f smoke (80, 1.2 s, 0.33 -> 1, vel (-1, -0.4, -1), drag 0.8), srp_f fireballs (same, size
  // 4/256) and srp_s puffs (20, 0.5 s, 8/256 -> 21/256, vel (0, 0.5, 0), no drag). Game vectors map to the viewer as (x, -y, -z).
  // shortcut: the fall path is a viewer choice (see shotDown). the state's real flight is not traced.
  const shotDown = () => {
    const obj = craft.hob.objects[0];
    const g = buildObject(obj, craft, 'data/' + craftId, { tris: 0, verts: 0, parts: 0 });

    g.rotation.x = Math.PI;

    const holder = new THREE.Group();

    holder.add(g);

    // Placed like a level NPC: flying craft records (TIE patrols, bombers, attack splines) all use item scale 0.014, over the model's +0x34 divisor.
    holder.scale.setScalar((0.014 / (obj.scaleDiv || 1)) * HOB_TO_WORLD);

    // Dive, hit the ground at tHit, then slide forward decelerating (s0 at decel a) with the nose easing level over 0.2 s, and rest.
    // shortcut: the whole crash path is a viewer choice; posed from t alone so seeking and the attached emitters stay in step.
    const v = new THREE.Vector3(0, -1.6, -0.9);
    const start = new THREE.Vector3(0, 4.2, 2.5);
    const s0 = 1.6;
    const a = 1.4;
    const dive = Math.atan2(v.y, -v.z);
    const slideDir = new THREE.Vector3(0, 0, -1);

    // Ground contact from the craft's own vertices: clearance(pitch) = how far its lowest point hangs below the origin at that pitch,
    // sampled from the dive angle to level, so the nose (or a wingtip) touches down and the wreck rests on its belly.
    const clear = [];

    for (let k = 0; k <= 16; k++)
    {
      holder.rotation.x = dive * (1 - k / 16);
      holder.updateMatrixWorld(true);
      clear.push(-new THREE.Box3().setFromObject(holder, true).min.y);
    }

    const clearance = (pitch) => {
      const f = Math.min(16, Math.max(0, (1 - pitch / dive) * 16));
      const k = Math.min(15, Math.floor(f));

      return clear[k] + (clear[k + 1] - clear[k]) * (f - k);
    };

    const tHit = (start.y - clear[0]) / -v.y;
    const pitchAt = (t) => (t <= tHit ? dive : dive * Math.max(0, 1 - (t - tHit) / 0.2));

    const posAt = (t) => {
      if (t <= tHit)
        return start.clone().addScaledVector(v, t);

      const u = Math.min(t - tHit, s0 / a);

      return start.clone().addScaledVector(v, tHit).setY(clearance(pitchAt(t))).addScaledVector(slideDir, s0 * u - (a * u * u) / 2);
    };

    const at = (t) => posAt(t).add(new THREE.Vector3(0, -0.05, 0.2).applyEuler(new THREE.Euler(pitchAt(t), 0, 0)));

    holder.position.copy(start);
    holder.rotation.x = dive;
    group.add(holder);

    let t = 0;

    items.push({
      obj: holder,
      step: (dt) => {
        t += dt;
        holder.position.copy(posAt(t));
        holder.rotation.x = pitchAt(t);

        // Lingers while the last smoke fades.
        return t < 5.3;
      }
    });

    const base = { at, spread: 5, scatter: 0.1, rate: 20, ramp: 0 };

    emitter(null, { ...base, dir: [-1, 0.4, 1], drag: 0.8, max: 80, life: 1.2, size0: 0x55 / 256, size1: 1, frames: [12, 13] });
    emitter(null, { ...base, dir: [-1, 0.4, 1], drag: 0.8, max: 80, life: 1.2, size0: 4 / 256, size1: 4 / 256, frames: [6, 7, 8, 9, 10, 11] });
    emitter(null, { ...base, dir: [0, -0.5, 0], drag: 0, max: 20, life: 0.5, size0: 8 / 256, size1: 0x15 / 256, frames: [0, 1, 2, 3, 4, 5] });
  };

  const waterHit = (pos) => {
    const S = (0.1 * d) / 4.5;

    emitter(pos, {
      rate: 60,
      max: 20,
      vel: 0.4,
      spread: 30,
      scatter: 0.025,
      drag: 0.05,
      life: 0.5,
      size0: 0.5 * S + 1 / 256,
      size1: 1.5 * S + 1 / 256,
      frames: [14],
      ramp: 2
    });

    particle({ kind: 'smoke', s: 0.5 }, pos.clone().add(above), smoke, waterTint);

    // Type-1 splash at the water surface: 0.3 tall, widening 0.05 -> 0.4 over 0.3 s.
    splash(pos, { sx: 0.05, sy: 0.3, grow: 0.35, rate: 10 / 3 });
  };

  const spawn = {
    'sim:ground': () => explosion(at),
    // Water hit: 0x800739A4 spray (20 at 60/s, +-15 deg, 0.4 up, drag 0.05, 0.5 s, wsm_f01, ramp 2) plus water-tinted smoke
    // (smkexp_PAL second plane). The splash model is func_80072EC4.
    'sim:water': () => waterHit(at),
    // A player's hit also gets the full explosion, func_80074600(pos, 0.1, 0.4, 1.0).
    'sim:water_player': () => { waterHit(at); explosion(at); },
    'sim:land': () => landing(above),
    'sim:shotdown': () => shotDown(),
    'sim:impact_fire': () => particle({ kind: 'fire', s: 0.6 }, above, fire),
    'sim:impact_ion': () => particle({ kind: 'ion1', A: 0.4, B: 0.8 }, above, ion2),
    'sim:impact_small': () => { embers(above, 0.05, 0.2); particle({ kind: 'fire', s: 0.2 }, above, fire); },
  }[id] ?? (SHOCKS[id] && (() => {
    for (const ring of SHOCKS[id].rings(+$('optFxSize').value))
      shockwave(at, ring);
  })) ?? (() => {
    // composeRandomRotationMatrix: a direction within `cone` degrees of up, the chunk placed `radius` along it, speed uniform in range.
    const b = BURSTS[id];

    // The same destruction function also spawns its shockwave group on that frame.
    if (b.shock)
      for (const ring of SHOCKS[b.shock].rings(+$('optFxSize').value))
        shockwave(at, ring);

    for (let i = b.count(); i > 0; i--)
    {
      const tilt = THREE.MathUtils.degToRad(rnd() * b.cone);
      const az = rnd() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
      const pos = above.clone().addScaledVector(dir, b.radius ?? 0);

      chunk(pos, dir.multiplyScalar(b.speed[0] + rnd() * (b.speed[1] - b.speed[0])), true, b.scale());
    }
  });

  // Items are removed in place: the spawners hold this same array.
  const fx = {
    sim: true,
    reset() {
      for (const it of items) { group.remove(it.obj); it.obj.material?.dispose(); }
      items.length = 0;
      seedRnd(fxSeed);
      spawn();
    },
    step(dt) {
      for (let i = items.length - 1; i >= 0; i--)
        if (!items[i].step(dt)) { group.remove(items[i].obj); items[i].obj.material?.dispose(); items.splice(i, 1); }
    },
    done: () => !items.length,
  };

  stats = { simulation: SIMS[id].label };
  hud();

  // Debris bursts fly ~3 units out; shockwaves frame their widest ring (mesh radius x peak scale); the rest stay within half a unit.
  const meshR = (mi) => new THREE.Box3().setFromObject(buildObject(sfx.hob.objects.find((o) => o.name === SHOCK_MESH[mi]), sfx, 'data/gnrc_stuff/sfx', { tris: 0, verts: 0, parts: 0 })).getSize(new THREE.Vector3()).x / 2;
  const h = BURSTS[id] ? 2 : (SHOCKS[id] ? Math.max(0.5, ...SHOCKS[id].rings(+$('optFxSize').value).map((r) => meshR(r[0]) * r[3] * HOB_TO_WORLD)) : 0.5);

  // Frame the whole dive and slide from the side.
  if (!keepView)
    frameBox(id === 'sim:shotdown' ? new THREE.Box3(new THREE.Vector3(-1.5, 0, -1.5), new THREE.Vector3(1.5, 4.5, 3)) : new THREE.Box3(new THREE.Vector3(-h, 0, -h), new THREE.Vector3(h, h, h)), new THREE.Vector3(id === 'sim:shotdown' ? 1 : 0.6, 0.45, 0.8));

  timelineStart(fx);
}

// ---------- effect timeline ----------
// Every playback kind exposes reset() / step(dt) / done(); the timeline plays, loops, stops and seeks through them. Effect randomness
// comes from a seeded rnd(), so seeking replays the same take (reset + fixed 1/60 s steps up to the target time).
let rnd = Math.random;
let fxSeed = 1;
let fxDry = false;
const chance = (pct) => pct > 0 && (fxDry || rnd() * 100 < pct);

function seedRnd(seed) {
  let a = seed >>> 0;

  rnd = () => {
    a = (a + 0x6d2b79f5) | 0;

    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TL = { time: 0, dur: 0, playing: true };

function timelineStart(fx)
{
  effect = fx;

  // The timeline spans the longest the effect can run: dry runs over several seeds with every non-zero chance roll passing, capped at 10 s.
  let dur = 1 / 60;

  fxDry = true;

  for (let i = 0; i < 8; i++) {
    fxSeed = (Math.random() * 2 ** 31) | 0;
    fx.reset();

    let t = 0;

    for (; !fx.done() && t < 10; t += 1 / 60)
      fx.step(1 / 60);

    dur = Math.max(dur, t);
  }

  fxDry = false;
  Object.assign(TL, { time: 0, dur, playing: true });
  fx.reset();
  syncTimeline();
}

function seekTimeline(t) {
  effect.reset();

  for (let s = 0; s < t; s += 1 / 60)
    effect.step(Math.min(1 / 60, t - s));

  TL.time = t;
  syncTimeline();
}

function syncTimeline()
{
  $('fxTime').max = TL.dur;
  $('fxTime').value = TL.time;
  $('fxTimeVal').textContent = `${TL.time.toFixed(2)} / ${TL.dur.toFixed(2)} s`;
  $('fxPlay').textContent = TL.playing ? 'Pause' : 'Play';
}

// A frame over EFFECT_STALL seconds is a stall (a shader compiling for a newly spawned piece), not elapsed time: the effect steps 1/60 s so
// a hitch pauses it instead of skipping its frames. Normal frame rates down to 20 fps play at their real pace.
const EFFECT_STALL = 0.05;

function applyEffect(dt)
{
  dt = (dt > EFFECT_STALL ? 1 / 60 : dt) * +$('optFxSpeed').value;

  if (!effect?.step || !TL.playing)
    return;

  effect.step(dt);
  TL.time += dt;

  // A short take still plays out the full timeline, so every loop has the same length.
  if (TL.time >= TL.dur) {
    if ($('optFxLoop').checked) {
      // Each loop is a fresh take.
      fxSeed = (Math.random() * 2 ** 31) | 0;
      effect.reset();
      TL.time = 0;
    } else {
      TL.playing = false;
      TL.time = Math.min(TL.time, TL.dur);
    }
  }

  syncTimeline();
}
