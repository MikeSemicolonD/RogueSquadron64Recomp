'use strict';

// Cutscene playback: actors, shadows, the effect kit, fireworks and logos, sound and music, and posing each frame.
// ---- Cutscenes ----
// A cutscene opens over its level (cutscene N on lv_N) like the level view, with its actors and camera driven by parseCutscene /
// cutsceneValue. Actor matrix as cinematicSlotDispatcher: T(pos + pivot) S R(axis, angle) T(-pivot), positions x 0.25, children under
// their parent actor; models scale by HOB_TO_WORLD on top. The game camera looks down +Z with Y down, hence the X half-turn for three.js.
let cut = null;

// The free view's far plane while the cutscene camera imposes the game's.
let cutFreeFar = null;

// The letterbox band's share of the 4:3 screen height (170 or 224 of 240 lines; 170 of 224 for a sequence).
const cutBandK = () => 4 / 3 / cut.picAspect;

function restoreCutFar() {
  if (cutFreeFar == null)
    return;

  camera.far = cutFreeFar;
  cutFreeFar = null;
  camera.updateProjectionMatrix();
}

const CUT_ASSETS = 0x137580 + (0x800AF92C - 0x800A5130);

// Cutscene asset table (gCutsceneAssetPaths, 32 x 0x5C): model path at +0x00, name at +0x20, walk animation path at +0x3C, scale f32 at +0x54.
const cutStr = (o, n) => new TextDecoder().decode(romBytes.subarray(o, o + n)).replace(/\0.*$/s, '');

function cutAsset(name) {
  for (let i = 0; i < 32; i++) {
    const o = CUT_ASSETS + i * 0x5c;

    if (cutStr(o + 0x20, 16) === name)
      return {
        scale: new DataView(romBytes.buffer, o + 0x54, 4).getFloat32(0),
        anim: cutStr(o + 0x3c, 24),
        path: cutStr(o, 32),
        index: i,
        flags: romBytes[o + 0x5b]
      };
  }

  return { scale: 0, anim: '', path: '', index: -1, flags: 0 };
}

const cutBase = (name) => name.replace(/_\d+$/, '').replace(/^pl_crafts\//, '').replace(/^l_/, '');

const CUT_ACTOR_LABELS = {
  xwing: 'X-wing',
  ywing: 'Y-wing',
  awing: 'A-wing',
  vwing: 'V-wing',
  snowspeeder: 'Snowspeeder',
  snowspeeder3: 'Snowspeeder',
  falcon: 'Millennium Falcon',
  t16: 'T-16 Skyhopper',
  koelsch: 'Naboo starfighter',
  tie_fighter: 'TIE fighter',
  tie_bomber: 'TIE bomber',
  tie_inter: 'TIE interceptor',
  tie_d: 'TIE (D)',
  atat: 'AT-AT',
  atst: 'AT-ST',
  atpt_imp: 'AT-PT',
  wrld_dvstr: 'World Devastator',
  imp_shuttle: 'Imperial shuttle',
  v_hls_hi: 'Heavy shuttle',
  raptor: 'Heavy raptor shuttle',
  v_spd_hi: 'Speeder',
  v_tcc_hi: 'Cloud car',
  tr_engine: 'Imperial train engine',
  tr_defense: 'Imperial train defense car',
  tr_container: 'Imperial train container',
  r_tr_engine: 'Rebel train engine',
  r_tr_cargo: 'Rebel train cargo car',
  r_tr_dst: 'Rebel train (wrecked)',
  reb_transport: 'Rebel transport',
  end_medal: 'Medal',
  factor: 'Factor 5 logo',
  i_gtu_hi: 'Gun turret',
  i_mtu_hi: 'Missile turret',
  r_tur_hi: 'Rebel turret',
  b_ttu_hi: 'Taloraan turret',
  megaturret: 'Mega turret',
  probe_droid: 'Probe droid',
  tankdroid: 'Tank droid',
  assault_boat: 'Assault boat',
  waveskimmer: 'Wave skimmer',
  r_combat: 'Rebel combat vehicle',
  cargo_v01: 'Cargo',
  gt_civrun: 'Civilian',
  gt_iburun: 'Imperial soldier',
  gt_strun: 'Stormtrooper',
  gt_rprun: 'Rebel pilot',
  bld_a_dst: 'Destroyed building',
  b_pwrtran_hi: 'Power generator',
  moon: 'Moon',
  jade_moon: 'Jade moon',
  tat_sun: 'Tatooine sun',
  r_logo_ref: 'Rogue Squadron logo',
  shock_sml: 'Shockwave',
  shield: 'Shield',
  cable: 'Tow cable',
  wtrspray: 'Water spray',
  vortex: 'Vortex',
  r_tr_pillar: 'Rebel train pillar',
  i_tr_pillar: 'Imperial train pillar'
};

// What a modder reads for an actor; its file name stays underneath.
function cutActorLabel(name)
{
  const base = cutBase(name).split('/').pop();
  const plain = base.replace(/_hi$/, '').replace(/_/g, ' ');

  return CUT_ACTOR_LABELS[base] ?? plain[0].toUpperCase() + plain.slice(1);
}

// Actors of one kind are told apart by number: X-wing, X-wing 2.
function cutActorTitle(actors, i)
{
  const label = cutActorLabel(actors[i].name);
  const nth = actors.slice(0, i + 1).filter((a) => cutActorLabel(a.name) === label).length;

  return nth > 1 ? `${label} ${nth}` : label;
}

// Cutscene shadows (allocateAndInitCraftNpcContext 0x8006BD18 at spawn, 0x8006BEC8 each frame): each model actor whose asset flags (+0x5B)
// have bit 2 gets a black shadow textured from data/pl_crafts/shadows_TM, per asset type from the table at 0x800B04AC (0x14 bytes:
// u16 texture at +2, half width +4, half length +8, world x / z offsets +0xC / +0x10). It is a 3x3 grid draped on the terrain (one height
// sample per vertex) around the actor's x/z, along its forward axis, and fades out by 7 units above the ground (cutscene ctx+0x14).
// shortcut: the sun-direction drift (ctx+0x10) and the camera occlusion fade are left out.
const CUT_SHADOWS = 0x137580 + (0x800B04AC - 0x800A5130);
const SHADOW_FACES = [0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 3, 6, 7, 3, 7, 4, 4, 7, 8, 4, 8, 5];
let shadowTextures = null;

async function shadowTexture(idx)
{
  shadowTextures ??= rom.assets.has('data/pl_crafts/shadows_TM') ? parseShadowTextures(await rom.read('data/pl_crafts/shadows_TM')) : [];

  const s = shadowTextures[idx];

  if (!s)
    return null;

  if (!s.tex) {
    const rgba = new Uint8Array(s.w * s.h * 4);

    s.alpha.forEach((a, i) => (rgba[i * 4 + 3] = a));
    s.tex = new THREE.DataTexture(rgba, s.w, s.h, THREE.RGBAFormat);
    s.tex.magFilter = s.tex.minFilter = THREE.LinearFilter;
    s.tex.needsUpdate = true;
  }

  return s.tex;
}

async function makeShadow(assetIndex)
{
  const dv = new DataView(romBytes.buffer, CUT_SHADOWS + assetIndex * 0x14, 0x14);
  const tex = dv.getUint16(2);
  const map = await shadowTexture(tex);

  if (!map)
    return null;

  // s runs 0 at the outer edges to 1 on the centreline (mirrored half-shadows), except the falcon (5) and destroyer (12) textures.
  const sCol = tex === 5 || tex === 12 ? [0, 0.5, 1] : [0, 1, 0];
  const uv = [];

  for (const t of [0, 0.5, 1])
    for (const s of sCol)
      uv.push(s, t);

  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(27), 3)).setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    .setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(27).fill(0).map((_, k) => (k % 3 === 1 ? -1 : 0)), 3));

  g.setIndex(SHADOW_FACES);

  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    map,
    color: 0x000000,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2
  }));

  mesh.frustumCulled = false;

  return { mesh, halfW: dv.getFloat32(4), halfL: dv.getFloat32(8), dx: dv.getFloat32(12), dz: dv.getFloat32(16) };
}

const _sm = new THREE.Matrix4();
const _sp = new THREE.Vector3();
const _sf = new THREE.Vector3();
const _su = new THREE.Vector3();
const _ss = new THREE.Vector3();

function poseShadow(sh, node, world)
{
  let shown = true;

  for (let o = node; o && shown; o = o.parent)
    shown = o.visible;

  if (!shown)
    return (sh.mesh.visible = false);

  _sm.copy(world.matrixWorld).invert().multiply(node.matrixWorld);
  _sp.setFromMatrixPosition(_sm);
  _sf.setFromMatrixColumn(_sm, 2).normalize();
  _su.setFromMatrixColumn(_sm, 1).normalize();

  const cx = _sp.x + sh.dx;
  const cz = _sp.z + sh.dz;
  const k = 1 - (levelHeight(cx, cz) - _sp.y) / 7;

  sh.mesh.visible = k > 0;

  if (!sh.mesh.visible)
    return;

  sh.mesh.material.opacity = Math.min(1, k);
  _ss.crossVectors(_su, _sf).multiplyScalar(_su.y < 0 ? -sh.halfW : sh.halfW);

  const p = sh.mesh.geometry.attributes.position;
  let i = 0;

  for (const r of [1, 0, -1])
    for (const c of [-1, 0, 1]) {
      const x = cx + _sf.x * sh.halfL * r + _ss.x * c;
      const z = cz + _sf.z * sh.halfL * r + _ss.z * c;

      p.setXYZ(i++, x, levelHeight(x, z) - 0.02, z);
    }

  p.needsUpdate = true;
}

const _cm = new THREE.Matrix4();
const _cax = new THREE.Vector3();
const CAM_FLIP = new THREE.Matrix4().makeRotationX(Math.PI);

function axisAngle(m, axis, deg) {
  _cax.set(...axis);

  if (!deg || _cax.lengthSq() < 1e-12)
    return m.identity();

  return m.makeRotationAxis(_cax.normalize(), (deg * Math.PI) / 180);
}

// Event type 4 (spawnCutsceneEffectsAndCues) cuts to camera entry p0 from its frame on; before any, the first entry in use is live.
const CUT_FADE = 0.8;

// weapons_HOB laser model per dispatchCueByCategory category (loadWeaponsHobObjects 0x8005E7EC; the guided / spray categories are not drawn).
const LASER_MODELS = { 0: 'red_laser', 1: 'red_laser', 2: 'green_laser', 3: 'red_laser', 4: 'green_laser', 5: 'red_laser', 6: 'red_laser', 12: 'ion_laser' };

// Laser light (byteAnimatedDebrisNpcHandler 0x8004C6C8, spawned with each bolt off Taloraan): it tints the terrain under the bolt with a
// 16-colour run of data/lights_PAL (0x20 red, 0x10 green, 0x30 ion; size 1.3). Drawn as a soft additive glow on the ground.
// shortcut: the cycle rate (30 colours/s), the radial falloff and the fade with height above the ground are by eye.
const LASER_GLOW = { red_laser: 0x20, green_laser: 0x10, ion_laser: 0x30 };
let glowTex = null;

function glowTexture() {
  if (glowTex)
    return glowTex;

  const c = elem('canvas', { width: 64, height: 64 });
  const g = c.getContext('2d');
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);

  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);

  return (glowTex = new THREE.CanvasTexture(c));
}

const _bs = new THREE.Vector3();
const _bp = new THREE.Vector3();
const _bq = new THREE.Quaternion();

// The mission's moving units stay hidden during a cutscene unless "Level units" is ticked; buildings and fixed objects are left alone.
function syncCutNpcs()
{
  // A sequence's moving targets are its actors, so their level copies hide.
  for (const o of root?.children ?? [])
    if (o.userData.npc)
      o.visible = (!cut || cut.seq || $('cutNpcs').checked) && !cut?.data.hidden?.includes(o.userData.placedItem?.name);
}

$('cutNpcs').onchange = syncCutNpcs;

function cutCameraAt(data, t)
{
  let c = data.camera;
  let at = -1;

  for (const e of data.events)
    if (e.type === 4 && e.frame <= t * data.frames && e.frame >= at && data.cameras[e.p[0]])
      [c, at] = [data.cameras[e.p[0]], e.frame];

  return c;
}

// Fireworks, event type 15 (spawnCutsceneDebrisField 0x800AAC88): cases 8 and 9 add an emitter slot (insertCutsceneSlot) that, every
// 0.3 s of its life, launches an i_missile rocket from centre + ((rand & 0x7F) - 64) / 64 * extent per axis. The rocket (slot type 4,
// npcIncomingMissileUpdate 0x800ABD0C) rises 1.5 units as 1.5 sin((1 - t) pi / 2), t += 1.1 dt, then bursts (spawnNpcBurstAlongSegment
// case 6): 30 starex sparks at 80/s, up 0.25 units/s tilted +-14 deg about X and Z, gravity 0.25 down, 3 s life, size 30/256 shrinking
// 9/256 per s, coloured by one of three 32-step ramps (buildCutsceneGradientBuffers 0x800AC574: odd steps lit, even dark).
// shortcut: the game's RNG seed is not known, so the pattern differs; blending is drawn additive (the particle renderer is not traced).
const FIREWORK_EMITTERS = { 8: { c: [82.5, -1.6, 77.5], e: [1.6, 0.3, 1.6], life: 6 }, 9: { c: [144.3, -12.5, 73.0], e: [1.6, 0.8, 1.6], life: 20 } };

// emitters: [{ at: start s, c: centre, e: half-extents, life: s }] (game space, Y down).
async function buildFireworks(emitters, world, weapons, counts)
{
  if (!emitters.length)
    return null;

  let seed = 0x12345678;
  const rand = () => (((seed = Math.imul(seed, 0xA8351D63) >>> 0) >>> 6) & 0x7FFF);

  const ramps = [0, 1, 2].map((r) => [...Array(32)].map((_, j) => {
    const v = (255 - 7 * j) / 255;

    if (!(j & 1))
      return r === 2 ? [0x50 / 255, 0x50 / 255, 0xC8 / 255, 0xC8 / 255] : [0, 0, 0, 0];

    return r === 0 ? [v, v, v, v] : (r === 1 ? [0, v, 0, 1] : [v, Math.floor((255 - 7 * j) / 3) / 255, 0, 1]);
  }));

  const rockets = [];
  const sparks = [];

  for (const em of emitters) {
    const t0 = em.at;

    for (let k = 1; 0.3 * k < em.life; k++)
    {
      const at = t0 + 0.3 * k;
      const p = em.c.map((c, a) => c + ((rand() & 0x7F) - 64) / 64 * em.e[a]);

      // Each launch and burst plays its sound on a rand & 1 roll (play3DSoundEvent: launch 0x30 or 0x35 at 0x55, burst 0x0C at 0x78).
      rockets.push({ at, p, launchSfx: rand() & 1 ? (rand() & 1 ? 0x30 : 0x35) : 0, burstSfx: rand() & 1 ? 0x0C : 0 });

      const burst = at + 1 / 1.1;
      const ramp = (rand() << 16 >> 16) % 3;

      for (let i = 0; i < 30; i++)
      {
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad((rand() % 28) - 14))
          .multiply(new THREE.Quaternion().setFromAxisAngle(_zAxis, THREE.MathUtils.degToRad((rand() % 28) - 14)));
        const ring = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(rand() % 360)).multiplyScalar(0.02 * (rand() % 100) / 100);

        sparks.push({
          at: burst + i / 80,
          p: new THREE.Vector3(...p).add(ring),
          v: new THREE.Vector3(0, -0.25, 0).applyQuaternion(q),
          ramp: ramps[Math.abs(ramp)]
        });
      }
    }
  }

  const lobj = weapons && weapons.hob.objects.find((o) => o.name === 'i_missile');

  for (const r of rockets)
  {
    r.mesh = lobj && buildObject(lobj, weapons, 'data/weapons', counts);

    if (!r.mesh)
      continue;

    r.mesh.scale.setScalar(0.1 * HOB_TO_WORLD);

    // shortcut: the game's 90 degree turn (composeRotationMatrixSlot0) is taken as nose up.
    r.mesh.rotation.x = Math.PI / 2;
    r.mesh.visible = false;
    world.add(r.mesh);
  }

  const star = parseSpriteAnim(await rom.read('data/part_spr')).find((f) => f.rgba && f.name.startsWith('starex'));
  const map = star && uprightTex(star);

  // Pool sized for the busiest moment (about 10 bursts alive at once).
  const pool = [...Array(400)].map(() => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));

    s.visible = false;
    world.add(s);

    return s;
  });

  return { rockets, sparks, pool };
}

// Cutscene effects on the shared effect kit, in a Y-up group under the cutscene world (game (x, y, z) -> (x, -y, -z)), landing on the terrain.
// Type 5 (spawnNpcType0xAFromTemplate) at actor p0's position, S = p1 / 500 (1 if 0), kind p2: 0 fire explosion, 1 ion burst (A S, B 2S),
// 2 three shock_sml rings, 3 eight debris1 chunks 75-90 deg from up at 0.3-0.8 units/s. Type 16 (spawnNpcBurstAlongSegment) cases 2 / 3:
// an emitter riding actor p0, 8/s up to 100, 1 s, drag 0.8, 0.25 -> 0.33, rising at 1.75 / 1.5 (fire: 11 explo frames, part_pal ramp 1;
// smoke: 20 frames), replaced by the actor's next type 16. shortcut: kind 0's lights_PAL flash, kind 4 (water spray), the meshless
// quarter of kind 3's chunks with their fire trails, type 16's tilt with the actor, and type 15 cases 0-7 are not drawn.
// impacts: bolt hits [{ at: s, pos: game space, cat }] -> 0x80076250 by weapon type: 10/11/13/14 one fire particle at 0.6, 12 an ion particle
// (A 0.4, B 0.8), others an ember burst (0.05, 0.2) and a fire particle at 0.2 (the Effects tab's Laser / Ion / Small impact).
async function buildCutFx(data, world, nodes, impacts = [])
{
  const events = data.events.filter((e) => (e.type === 5 && e.p[2] <= 4) || (e.type === 16 && [2, 3].includes(e.p[1] & 0xff)) || (e.type === 15 && e.p[0] <= 7));

  if (!events.length && !impacts.length)
    return null;

  const group = new THREE.Group();

  group.rotation.x = Math.PI;
  world.add(group);

  const kit = await fxKit(group, (x, z) => -levelHeight(x, -z));

  await lightsCutFx([kit.spr, kit.fire, kit.ion2, kit.smoke, kit.wtrAnm, kit.ionx, kit.fireHi].flat().map((f) => f.key), group);

  const actorAt = (i, t) => {
    poseCutscene(data.frameAt(t) / data.frames);
    world.updateMatrixWorld(true);

    const p = world.worldToLocal(nodes[i].getWorldPosition(new THREE.Vector3()));

    return new THREE.Vector3(p.x, -p.y, -p.z);
  };

  const spawns = [];
  const destroyed = [];

  // Kind 4, spawnWaterSprayDebrisAndBurst 0x80077858 (enabled in every cutscene: load_cutscene calls initWaterSprayEffectAndSfx): the wtrspray
  // splash (x/z S/10 -> S, height S sin(phase) from asin(0.1) to pi, alpha 1 - t over 1 s) with a shock_sml ring from 0.4 s, plus a ring
  // 0.03S -> 0.6S over 2.2 s and the wsm_f01 spray (0x800403EC: 60/s up to 20, up 0.4S, +-15 deg, 0.5 s, size 0.5k -> 1.5k, k = 0.75S d / 4.5,
  // part_pal ramp 2, 3 on level 4). shortcut: the rings sit at the splash point; the game drops them by D_80136FA8 + 0.05 (the start item's height).
  const sprayRamp = /lv_4$/.test(cutLevel ?? '') ? 3 : 2;

  const water = (pos, S) => {
    kit.splash(pos, { sx: S / 10, sy: S / 10, grow: 0.9 * S, rate: 1, amp: S });
    kit.shockwave(pos, [0, 0, 0.03 * S, 0.6 * S, 1, 2.2, 0xffffff, [0, 1, 0]]);
    ticker(0.4, 0.4, () => kit.shockwave(pos, [0, 0, 0.01, 0.6 * S, 1, 2.2, 0xffffff, [0, 1, 0]]));

    const k = (0.75 * S * kit.d) / 4.5;

    kit.emitter(pos, {
      rate: 60,
      max: 20,
      vel: 0.4 * S,
      spread: 30,
      scatter: 0.025,
      drag: 0.05,
      life: 0.5,
      size0: 0.5 * k,
      size1: 1.5 * k,
      frames: [14],
      ramp: sprayRamp
    });
  };

  // Type 15 case 7's spawnEffectNpcWithRampedScaleExt 0x800776EC (heavyRandomBurstNpcHandler): one starex billboard, t += 5 dt, e = 1 - cos(t pi/2),
  // width 10 + 90e by height 10 + 5e, opaque until t 0.5 then fading out. shortcut: sprite units drawn as tenths of a world unit and additive;
  // the sprite bucket's scale and blend are not traced, nor the drift toward the camera (0.45/s).
  const flare = (pos) => {
    const s = kit.sprite(kit.spr[16].map);

    s.position.copy(pos);

    let t = 0;

    kit.items.push({
      obj: s,
      step: (dt) => {
        t += 5 * dt;

        if (t >= 1)
          return false;

        const e = 1 - Math.cos((t * Math.PI) / 2);

        s.scale.set((10 + 90 * e) / 10, (10 + 5 * e) / 10, 1);
        s.material.opacity = t > 0.5 ? (1 - t) / 0.5 : 1;

        return true;
      }
    });
  };

  // Kind 0's light (spawnByteAnimDebrisDefault 0x8005EBD8): a point light 1 unit above the blast, radius 6, stepping lights_PAL entries
  // 0-15 at 20/s and gone after the run. Drawn like the laser light, as a glow on the terrain below, fading with height above it.
  const lights = rom.assets.has('data/lights_PAL') && (await rom.read('data/lights_PAL'));

  const flash = (pos) => {
    const floor = -levelHeight(pos.x, -pos.z);
    const above = pos.y + 1 - floor;

    if (!lights || above > 6)
      return;

    const mat = new THREE.MeshBasicMaterial({ map: glowTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2), mat);

    glow.position.set(pos.x, floor + 0.03, pos.z);
    group.add(glow);

    let t = 0;

    kit.items.push({
      obj: glow,
      step: (dt) => {
        t += dt;

        const k = Math.floor(t * 20);
        if (k > 15) { glow.geometry.dispose(); return false; }
        mat.color.setRGB(lights.getUint8(k * 4) / 255, lights.getUint8(k * 4 + 1) / 255, lights.getUint8(k * 4 + 2) / 255, THREE.SRGBColorSpace);
        mat.opacity = 0.45 * (1 - Math.max(0, above) / 6);

        return true;
      }
    });
  };

  for (const e of events) {
    if (e.type === 15)
      continue;

    const i = e.p[0] & 0xff;
    const at = data.realAt(e.frame);

    if (!nodes[i])
      continue;

    if (e.type === 5) {
      const pos = actorAt(i, at);
      const S = e.p[1] ? e.p[1] / 500 : 1;

      spawns.push({
        at,
        run: () => {
          if (e.p[2] === 0) {
            kit.particle({ kind: 'fire', s: S }, pos, kit.fire);
            flash(pos);
          }
          else if (e.p[2] === 1)
            kit.particle({ kind: 'ion1', A: S, B: 2 * S }, pos, kit.ion2);
          else if (e.p[2] === 2)
            for (const ring of SHOCKS['shock:cutscene'].rings(S))
              kit.shockwave(pos, ring);
          else if (e.p[2] === 4)
            water(pos, S);
          else
            for (let k = 0; k < 8; k++)
            {
              const tilt = THREE.MathUtils.degToRad(75 + rnd() * 15);
              const az = rnd() * Math.PI * 2;
              const speed = 0.3 + rnd() * 0.5;
              const vel = new THREE.Vector3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)).multiplyScalar(speed);

              if (k % 4)
                kit.chunk(pos.clone(), vel, true, 0.2 * ((Math.floor(rnd() * 128) - 64) / 256 + 0.7));
            }
        }
      });
    } else
    {
      const fire = (e.p[1] & 0xff) === 2;
      const next = data.events.find((n) => n.type === 16 && (n.p[0] & 0xff) === i && n.frame > e.frame);
      const end = Math.min(data.realAt(next ? next.frame : data.frames), at + 100 / 8);
      const path = [];

      for (let t = at; t <= end + 1; t += 0.1)
        path.push(actorAt(i, t));

      spawns.push({
        at,
        run: () => kit.emitter(null, {
          at: (t) => path[Math.min(path.length - 1, Math.round(t * 10))],
          rate: 8,
          max: Math.floor((end - at) * 8),
          dir: [0, fire ? 1.75 : 1.5, 0],
          spread: 0,
          scatter: 0,
          drag: 0.8,
          life: 1,
          size0: 0.25,
          size1: 0.33,
          art: kit.fire,
          frames: [...Array(fire ? 11 : 20).keys()],
          ramp: fire ? 1 : null,
        })
      });
    }
  }

  // Type 15 cases 0-7 (spawnCutsceneDebrisField 0x800AAC88): blasts on a level building found by mesh name, or at fixed points for the logo.
  // Slot records (insertCutsceneSlot, ticked at 30 Hz by npcIncomingMissileUpdate): type 1 = each tick with chance 1/sub, a fire explosion at
  // centre +- extent, scale base +- var; type 2 = each tick 3 tries at 50% of a debris1 chunk within 35 deg of up; type 3 = every 0.075 s a
  // shock_sph ring (0.5 -> 3, 0.35 s) and 8 fire explosions within +-1.5 x / +-2.5 z, scale 1.75-6.2. Cases 1 -> 3 -> 4 fall through, and
  // each destroys its building. shortcut: debris speeds for slot type 2 and case 3 are a viewer choice where the trace left them open, and
  // case 7's spawnEffectNpcWithRampedScaleExt is not drawn.
  const fxv = (g) => new THREE.Vector3(g[0], -g[1], -g[2]);
  const sml = (end, Y, life, up = [0, 1, 0]) => [0, 0, 0.5, end, Y, life, 0xffffff, up];
  const sph = (end, Y, life) => [2, 0, 0.5, end, Y, life];

  const building = (name) => {
    let found = null;

    world.traverse((o) => {
      if (!found && o.userData.hobObject && o.name === name)
        found = o;
    });

    if (!found)
      return null;

    const p = world.worldToLocal(found.getWorldPosition(new THREE.Vector3()));

    return { obj: found, pos: [p.x, p.y, p.z], r: new THREE.Box3().setFromObject(found).getSize(new THREE.Vector3()).length() / 2 };
  };

  const ticker = (life, every, tick) => {
    let t = 0;
    let acc = 0;

    kit.items.push({
      obj: new THREE.Object3D(),
      step: (dt) => {
        t += dt;

        for (acc += dt; acc >= every; acc -= every)
          tick();

        return t < life;
      }
    });
  };

  const fireAt = (c, ext, base, vary) => kit.particle({
    kind: 'fire',
    s: Math.max(0.2, base + (rnd() * 2 - 1) * vary)
  }, c.clone().add(new THREE.Vector3(...ext.map((x) => (rnd() * 2 - 1) * x))), kit.fire);
  const slot1 = (c, sub, ext, base, vary, life) => ticker(life, 1 / 30, () => rnd() * sub < 1 && fireAt(c, ext, base, vary));

  const cone = (deg, lo, hi) => {
    const tilt = THREE.MathUtils.degToRad(rnd() * deg);
    const az = rnd() * Math.PI * 2;

    return new THREE.Vector3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az)).multiplyScalar(lo + rnd() * (hi - lo));
  };

  const slot2 = (c, life) => ticker(life, 1 / 30, () => {
    for (let k = 0; k < 3; k++)
      if (rnd() < 0.5)
        kit.chunk(c.clone(), cone(35, 1.5, 3));
  });

  const slot3 = (c, life) => ticker(life, 0.075, () => {
    const at = c.clone().add(new THREE.Vector3(0, 0, (rnd() * 2 - 1) * 15));

    kit.shockwave(at, sph(3, 1, 0.35));

    for (let k = 0; k < 8; k++)
      fireAt(at, [1.5, 0, 2.5], 3.975, 2.225);
  });

  for (const e of data.events.filter((ev) => ev.type === 15 && ev.p[0] <= 7))
  {
    const at = data.realAt(e.frame);
    const c = e.p[0];

    if (c === 0)
    {
      const b = building('b_fac_hi');

      if (b)
        spawns.push({ at, run: () => slot1(fxv([b.pos[0], b.pos[1] - 0.5 * b.r, b.pos[2]]), 3, [4, 5, 4], b.r * 0.25, 6, 6) });

      continue;
    }

    const chain = c === 1 ? [1, 3, 4] : (c === 3 ? [3, 4] : (c === 4 ? [4] : [c]));

    for (const k of chain) {
      if (k <= 4)
      {
        const b = building({ 1: 'b_fac_hi', 3: 'b_pwrtran_hi', 4: 'b_20sb_hi' }[k]);

        if (!b)
          continue;

        destroyed.push({ obj: b.obj, at });

        const P = (dy) => fxv([b.pos[0], b.pos[1] - dy, b.pos[2]]);

        spawns.push({
          at,
          run: () => {
            if (k === 1)
            {
              [sml(15, 1.5, 0.7), sml(14, 1.5, 1.4), sml(13, 1.5, 2.1), sph(12, 0.75, 0.25)].forEach((r) => kit.shockwave(P(3), r));
            }
            else if (k === 3)
            {
              [sml(15, 1.5, 0.7), sml(14, 1.5, 1.4), sml(13, 1.5, 2.1)].forEach((r) => kit.shockwave(P(6), r));

              for (let j = 0; j < 12; j++)
                kit.chunk(P(6), cone(120, 2, 4), true, 0.45 + rnd() * 0.07);
            }
            else
            {
              [sml(15, 1.5, 0.7), sml(14, 1.5, 1.4), sml(13, 1.5, 2.1), sph(8, 1, 0.35)].forEach((r) => kit.shockwave(P(7), r));

              for (const o of [[-3.2, 4, -1.2], [2.5, 4, -0.8], [-1, 4, 1.2], [2.8, 4, 1.7]])
              {
                const src = fxv([b.pos[0] + o[0], b.pos[1] - o[1], b.pos[2] + o[2]]);

                kit.emitter(src, {
                  rate: 8,
                  max: 100,
                  dir: [0, 1.75, 0],
                  spread: 0,
                  scatter: 0,
                  drag: 0.8,
                  life: 1,
                  size0: 2.75,
                  size1: 11,
                  art: kit.fire,
                  frames: [...Array(11).keys()]
                });
              }
            }
          }
        });
      }
      else if (k === 5) {
        const P = fxv([47.98, 1.01, 38.24]);

        spawns.push({
          at,
          run: () => {
            for (let j = 0; j < 12; j++)
              kit.chunk(P.clone(), cone(60, 1, 2));

            [sph(0.84, 1, 0.55), [2, 0, 0.5, 1.26, 1, 0.5], [2, 0, 0.3, 1.68, 1, 0.45]].forEach((r) => kit.shockwave(P, r));
            slot2(P, 3);
            slot1(P, 1, [0.4, 0.4, 0.4], 1.7, 0.8, 1.5);
          }
        });
      } else if (nodes[36])
      {
        const a = actorAt(36, at);
        const P = (dy) => new THREE.Vector3(a.x - 1.25, a.y + dy, a.z - 0.5);

        spawns.push({
          at,
          run: () => {
            if (k === 6)
            {
              slot3(P(0), 3.5);
              slot1(P(0), 2, [9, 0.01, 4.5], 5, 2, 2.5);
              slot1(P(0), 1, [9 * 0.7077, 0.01, 4.5 * 0.7077], 5, 2, 2);
              [22, 21, 20, 19].forEach((end, j) => kit.shockwave(P(0), sml(end, 1.5, 1.2 * (j + 1), [1, -0.1, -0.1])));
            }
            else
            {
              kit.shockwave(P(-2.9), [1, 0, 0.5, 6, 6.5, 1.5, 0x8c1e1e]);
              kit.shockwave(P(-2.9), [1, 0, 0.5, 5, 5, 1, 0x8c1e1e]);
              flare(P(-2.9));
            }
          }
        });
      }
    }
  }

  for (const h of impacts) {
    const pos = new THREE.Vector3(h.pos.x, -h.pos.y, -h.pos.z);

    spawns.push({
      at: h.at,
      run: () => {
        if ([10, 11, 13, 14].includes(h.cat))
          kit.particle({ kind: 'fire', s: 0.6 }, pos, kit.fire);
        else if (h.cat === 12)
          kit.particle({ kind: 'ion1', A: 0.4, B: 0.8 }, pos, kit.ion2);
        else { kit.embers(pos, 0.05, 0.2); kit.particle({ kind: 'fire', s: 0.2 }, pos, kit.fire); }
      }
    });
  }

  spawns.sort((a, b) => a.at - b.at);

  return { kit, spawns, destroyed, t: Infinity, next: 0 };
}

// Effects step forward in 1/30 s ticks; scrubbing back (or a jump of over half a second) replays them from the start, as the Effects tab seeks.
function poseCutFx(fx, T) {
  for (const d of fx.destroyed)
    d.obj.visible = T < d.at;

  const items = fx.kit.items;

  if (T < fx.t || T - fx.t > 0.5)
  {
    for (const it of items) { it.obj.parent?.remove(it.obj); it.obj.material?.dispose(); }
    items.length = 0;
    seedRnd(7);
    fx.t = 0;
    fx.next = 0;
  }

  while (fx.t < T)
  {
    const dt = Math.min(1 / 30, T - fx.t);

    fx.t += dt;

    while (fx.next < fx.spawns.length && fx.spawns[fx.next].at <= fx.t)
      fx.spawns[fx.next++].run();

    for (let i = items.length - 1; i >= 0; i--)
      if (!items[i].step(dt)) { items[i].obj.parent?.remove(items[i].obj); items[i].obj.material?.dispose(); items.splice(i, 1); }
  }
}

// npcVortexUpdate 0x80081ABC each tick: the hardpoint's world frame on the devastator, dir spun about the down axis (-up) 2 deg a tick,
// length sy = (H - footY + 0.7) / 5 * (2.5 + 0.3 sin 3T) (H = terrain height below, T = cutscene seconds); matrix X = (up x dir) * 5,
// Y = down * sy, Z = dir * 5 on the 1/256 mesh. The crown sits at (x, H, z) scaled (4.5, 3 + (sin 2pi a + 1) / 2 * (sin 2pi b + 1), 4.5),
// a += dt, b += 1.6 dt. shortcut: ticks taken as 30/s.
const _vp = new THREE.Vector3();
const _vd = new THREE.Vector3();
const _vu = new THREE.Vector3();
const _vx = new THREE.Vector3();
const _vm = new THREE.Matrix4();

function poseVortices(T)
{
  const world = root;

  world.updateMatrixWorld(true);

  const local = (node, v, out) => world.worldToLocal(node.localToWorld(out.set(v[0] * 256, v[1] * 256, v[2] * 256)));

  for (const v of cut.vortices)
  {
    let shown = true;

    for (let o = v.actor; o && o !== world; o = o.parent)
      shown &&= o.visible;

    v.vortex.visible = v.spray.visible = shown;

    if (!shown)
      continue;

    local(v.node, v.rec.pos, _vp);
    local(v.node, v.rec.pos.map((x, a) => x + v.rec.dir[a]), _vd).sub(_vp).normalize();
    local(v.node, v.rec.pos.map((x, a) => x + v.rec.up[a]), _vu).sub(_vp).normalize();

    const down = _vu.clone().negate();

    _vd.applyAxisAngle(down, THREE.MathUtils.degToRad((T * 60) % 360));

    const H = levelHeight(_vp.x, _vp.z);
    const sy = Math.max(0.001, ((H - _vp.y + 0.7) / 5) * (2.5 + 0.3 * Math.sin(3 * T)));

    _vx.crossVectors(_vu, _vd).normalize();
    v.vortex.matrix.makeBasis(_vx.multiplyScalar(5), down.multiplyScalar(sy), _vd.clone().multiplyScalar(5)).multiply(_vm.makeScale(HOB_TO_WORLD, HOB_TO_WORLD, HOB_TO_WORLD)).setPosition(_vp);

    const a = (v.a + T) % 1;
    const b = (v.b + 1.6 * T) % 1;
    const h = 3 + ((Math.sin(2 * Math.PI * a) + 1) / 2) * (Math.sin(2 * Math.PI * b) + 1);

    v.spray.matrix.makeScale(4.5 * HOB_TO_WORLD, h * HOB_TO_WORLD, 4.5 * HOB_TO_WORLD).setPosition(_vp.x, H, _vp.z);
    v.vortex.matrixWorldNeedsUpdate = v.spray.matrixWorldNeedsUpdate = true;
  }
}

function poseFireworks(fw, T) {
  for (const r of fw.rockets)
  {
    if (!r.mesh)
      continue;

    const t = (T - r.at) * 1.1;

    r.mesh.visible = t >= 0 && t <= 1;

    if (r.mesh.visible)
      r.mesh.position.set(r.p[0], r.p[1] + 1.5 * Math.sin((1 - t) * Math.PI / 2), r.p[2]);
  }

  let n = 0;

  for (const s of fw.sparks) {
    const age = T - s.at;

    if (age < 0 || age >= 3 || n >= fw.pool.length)
      continue;

    const c = s.ramp[Math.min(31, Math.floor((age / 3) * 32))];

    if (!c[3])
      continue;

    const sp = fw.pool[n++];

    sp.visible = true;
    sp.position.copy(s.p).addScaledVector(s.v, age);
    sp.position.y += 0.5 * 0.25 * age * age;
    sp.scale.setScalar(Math.max(1e-4, 30 / 256 - (9 / 256) * age));
    sp.material.color.setRGB(c[0], c[1], c[2]);
    sp.material.opacity = c[3];
  }

  for (; n < fw.pool.length; n++)
    fw.pool[n].visible = false;
}

// data/backdrop images: u16 format, u16 0, u16 w, u16 h, u32 0, then rows top first. 0x8001: 256 RGBA palette entries and w * h indices (big_cor,
// f5). 0: 16 RGB palette entries and two 4-bit indices a byte, high first (nin). 5: one intensity byte a texel, alpha the same (factor).
function backdropRGBA(dv)
{
  const fmt = dv.getUint16(0);
  const w = dv.getUint16(4);
  const h = dv.getUint16(6);
  const rgba = new Uint8Array(w * h * 4);
  const at = (o) => dv.getUint8(o);

  if (fmt === 0x8001 && 12 + 1024 + w * h <= dv.byteLength)
    for (let i = 0; i < w * h; i++)
      rgba.set(new Uint8Array(dv.buffer, dv.byteOffset + 12 + at(12 + 1024 + i) * 4, 4), i * 4);
  else if (fmt === 0 && 60 + (w * h) / 2 <= dv.byteLength)
    for (let i = 0; i < w * h; i++)
    {
      const k = (at(60 + (i >> 1)) >> (i & 1 ? 0 : 4)) & 15;

      rgba.set([at(12 + k * 3), at(13 + k * 3), at(14 + k * 3), 255], i * 4);
    }
  else if (fmt === 5 && 12 + w * h <= dv.byteLength)
    for (let i = 0; i < w * h; i++)
    {
      const b = at(12 + i);

      rgba.set([b, b, b, b], i * 4);
    }
  else
    return null;

  return { w, h, rgba };
}

function ceremonyPlanet(dv)
{
  const img = backdropRGBA(dv);

  if (!img)
    return null;

  const tex = new THREE.DataTexture(img.rgba, img.w, img.h);

  tex.flipY = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  // Transparent (it fades) so it draws after the opaque scene; parked near the far plane, the depth test keeps it behind every model.
  return new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
}

const CUT_NO_HIT = new Set(['factor', 'end_medal']);

// The Factor 5 logo's screen images (setupCutsceneLevel loads them, computeCutsceneScreenScale places them each frame): the Nintendo 64 logo
// before frame 95, then FACTOR over the 5 from frame 996. Each is its texel size x k / 240 of the 4:3 screen, centred (FACTOR dy lower).
const LOGO_IMAGES = [
  { name: 'nin', kx: 0.28, ky: 0.37, dy: 0, show: (f) => f < 95 },
  { name: 'f5', kx: 0.38, ky: 0.47, dy: 0, show: (f) => f >= 996 },
  { name: 'factor', kx: 0.34, ky: 0.48, dy: 5 / 372, show: (f) => f >= 996 }
];

async function buildLogoImages()
{
  const out = [];

  for (const [k, im] of LOGO_IMAGES.entries())
  {
    const img = rom.assets.has('data/backdrop/' + im.name) && backdropRGBA(await rom.read('data/backdrop/' + im.name));

    if (!img)
      continue;

    const tex = new THREE.DataTexture(img.rgba, img.w, img.h);

    tex.flipY = true;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));

    mesh.renderOrder = -10 + k;
    mesh.frustumCulled = false;
    mesh.userData.logo = { ...im, w: img.w, h: img.h };
    camera.add(mesh);
    out.push(mesh);
  }

  return out;
}

// The images size against the letterbox band (frame-matched: the game's window shows the band). The scene's clear and fog colour (0x80136E18) starts
// white and computeCutsceneScreenScale fades it to black over frames 745-775.
function poseLogoImages(f)
{
  const shade = 1 - THREE.MathUtils.clamp((f - 745) / 30, 0, 1);

  scene.background?.setScalar?.(shade);
  scene.fog?.color.setScalar(shade);

  const d = camera.far * 0.9;
  const r = canvas.getBoundingClientRect();
  const band = Math.min(r.height, r.width / cut.picAspect);
  const hs = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (band / r.height);
  const ws = (hs * 4) / 3;

  for (const m of cut.logoImages)
  {
    const L = m.userData.logo;

    m.visible = L.show(f);
    m.scale.set((ws * L.w * L.kx) / 240, (hs * L.h * L.ky) / 240, 1);
    m.position.set(0, -L.dy * hs, -d);
  }
}

// tickCutsceneCameraFromTimeline 0x800AD690: big_cor at scale 640 * 0.8 / 240 by 1 in 640 x 240 screen units, centred; shown while frame < 420
// at tier 0 or < 200 at tier >= 1, fading over 170-200. Sized against a 4:3 frame: 128/240 of the height, 1.0667 times as wide.
function poseCeremony(f)
{
  if (cut.terrain)
    cut.terrain.visible = f >= 420;

  const p = cut.planet;

  if (!p)
    return;

  p.visible = cut.tier ? f < 200 : f < 420;
  p.material.opacity = cut.tier ? THREE.MathUtils.clamp((200 - f) / 30, 0, 1) : 1;

  const d = camera.far * 0.9;
  const hgt = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (128 / 240);

  p.position.z = -d;
  p.scale.set(hgt * 1.0667, hgt, 1);
}

function endCutscene()
{
  if (!cut)
    return;

  if (cut.planet)
    camera.remove(cut.planet);

  for (const m of cut.logoImages ?? [])
  {
    camera.remove(m);
    m.material.map.dispose();
    m.material.dispose();
  }

  if (cut.background !== undefined)
    scene.background = cut.background;

  if (cut.crawl) {
    scene.fog = null;

    if (gizmo.object === editProxy)
      gizmo.detach();

    editProxy.removeFromParent();
    $('cutInspector').classList.remove('crawlMode');
    $('insCut').querySelector('h4').textContent = 'Cutscene';
  }

  boxAround(hoverBox, null);
  boxAround(selBox, null);

  if (gizmo.object === editProxy && cutTrack) {
    gizmo.detach();
    editProxy.removeFromParent();
  }

  $('help').hidden = false;
  $('cutFade').hidden = $('cutBars').hidden = $('craftRow').hidden = true;
  stopCutAudio();

  // Pause suspends the shared audio context; leave it running for the other views.
  if (audioCtx?.state === 'suspended')
    audioCtx.resume();

  // The level view keeps its own fog toggle; the cutscene's (and its type-17 range changes) end with it.
  const fogOn = cut.levelFogOn;

  for (const [map, s] of cut.sprites ?? [])
  {
    map.image.data = s.rest;
    map.needsUpdate = true;
  }

  cut = null;
  restoreCutFar();

  if (fogOn != null) {
    $('optFog').checked = fogOn;
    syncFogControls();
    applyFog();
  }

  $('cutPanel').hidden = $('cutInspector').hidden = $('crawlPanel').hidden = true;
  controls.enabled = true;
  camera.fov = 50;
  camera.updateProjectionMatrix();
}

// Cutscene sound effects. Event type 3: sfx = u16 table at 0x800AF6E8 [p0], volume p1 & 0xFF (0x7F if 0), pan p2 & 0xFF (0x40 if 0).
// Engine loops (emit3DSoundsForActiveNpcs 0x800A9D70): each actor whose asset flags (+0x5B) have bit 1 plays a positional sfx picked by
// asset type: [sfx, range, volume]. Walkers have none; their footsteps are type-3 events.
const CUT_SFX = 0x137580 + (0x800AF6E8 - 0x800A5130);

// shortcut: engine loops mixed at 40% under the event sounds by ear; MusyX's 3D volume and voice priorities are not traced.
const ENGINE_GAIN = 0.4;

const CUT_ENGINES = {
  awing: [0x0f, 10, 0x78],
  vwing: [0x12, 10, 0x78],
  xwing: [0x0e, 10, 0x78],
  ywing: [0x11, 10, 0x78],
  snowspeeder: [0x13, 10, 0x78],
  falcon: [0x2e, 12, 0x78],
  koelsch: [0x6f, 10, 0x5a],
  tie_fighter: [7, 21, 0x7f],
  tie_bomber: [7, 21, 0x7f],
  tie_inter: [7, 21, 0x7f],
  tie_d: [7, 21, 0x7f],
  wrld_dvstr: [0x38, 34, 0x7f],
  imp_shuttle: [0x39, 10, 0x5a],
  v_hls_hi: [0x39, 10, 0x5a],
  raptor: [0x39, 10, 0x5a],
};

function sfxBuffer(id)
{
  const row = audioBank?.sfx.find((r) => r.index === id);

  if (!row)
    return null;

  const pcm = rowPcm(row);
  const buf = audioCtx.createBuffer(1, Math.max(1, pcm.length), row.rate);
  const ch = buf.getChannelData(0);

  for (let i = 0; i < pcm.length; i++)
    ch[i] = pcm[i] / 32768;

  return buf;
}

// Firework sounds are 3D (range 24, curve 0.2): gain = max * (1 - f), f = 0.8x + 0.2x^2, x = distance / range, silent past range.
// shortcut: the distance is taken once, from the cutscene camera at the cue's time, and the sound is not panned.
function fireworkCues(c, buf) {
  const out = [];
  const d = c.data;

  for (const r of c.fireworks?.rockets ?? [])
  {
    for (const [id, at, max, dy] of [[r.launchSfx, r.at, 0x55, 1.5], [r.burstSfx, r.at + 1 / 1.1, 0x78, 0]])
    {
      const b = id && buf(id);
      const t = at / d.length;

      if (!b)
        continue;

      const cam = cutCameraAt(d, t);
      const x = Math.hypot(...[0, 1, 2].map((k) => cutsceneValue(cam[k], t, d.frames, 8) * 0.25 - (r.p[k] + (k === 1 ? dy : 0)))) / 24;

      if (x <= 1)
        out.push({ at, buf: b, vol: (max / 127) * (1 - (0.8 * x + 0.2 * x * x)), pan: 0 });
    }
  }

  return out;
}

function loadCutSfx(c)
{
  const bufs = new Map();
  const buf = (id) => (bufs.has(id) ? bufs.get(id) : bufs.set(id, sfxBuffer(id)).get(id));

  c.sfxCues = c.data.events.filter((e) => e.type === 3).map((e) => ({
    at: c.data.realAt(e.frame),
    buf: buf((romBytes[CUT_SFX + e.p[0] * 2] << 8) | romBytes[CUT_SFX + e.p[0] * 2 + 1]),
    vol: ((e.p[1] & 0xff) || 0x7f) / 127,
    pan: (((e.p[2] & 0xff) || 0x40) - 64) / 64,
  })).concat(c.data.events.filter((e) => e.type === 8 && (e.p[3] & 0xffff)).map((e) => ({
    at: c.data.realAt(e.frame),
    buf: buf(e.p[3] & 0xffff),
    vol: 1,
    pan: 0
  })))
    .filter((s) => s.buf).concat(fireworkCues(c, buf));

  c.engines = c.data.actors.flatMap((a, i) => {
    const e = a.model && CUT_ENGINES[cutBase(a.name)];
    const b = e && buf(e[0]);

    return b ? [{ node: c.nodes[i], buf: b, range: e[1], vol: e[2] / 127 }] : [];
  });
}

// shortcut: engine falloff is an inverse curve with the game's range as its reference distance; play3DSoundEvent's own curve is not traced.
function startCutSfx(c, T, play, srcs) {
  if (!c.sfxCues)
    return;

  for (const s of c.sfxCues) {
    if (s.at + s.buf.duration <= T)
      continue;

    const g = audioCtx.createGain();
    const pn = audioCtx.createStereoPanner();

    g.gain.value = s.vol;
    pn.pan.value = s.pan;
    g.connect(pn).connect(c.sfxGain);
    play(s.buf, g, s.at, 0);
  }

  for (const e of c.engines)
  {
    e.panner ??= Object.assign(audioCtx.createPanner(), { panningModel: 'equalpower', distanceModel: 'inverse', refDistance: e.range, rolloffFactor: 1 });
    e.gain ??= audioCtx.createGain();
    e.gain.gain.value = e.vol;
    e.gain.connect(e.panner).connect(c.sfxGain);

    const s = audioCtx.createBufferSource();

    s.buffer = e.buf;
    s.loop = true;
    s.connect(e.gain);
    s.start();
    srcs.push(s);
  }
}

const _lp = new THREE.Vector3();
const _lf = new THREE.Vector3();
const _lu = new THREE.Vector3();

function updateCutSfxPositions()
{
  if (!cut?.engines?.length || !audioCtx)
    return;

  const L = audioCtx.listener;

  camera.getWorldPosition(_lp);
  camera.getWorldDirection(_lf);
  _lu.set(0, 1, 0).applyQuaternion(camera.quaternion);

  if (L.positionX)
  {
    [L.positionX.value, L.positionY.value, L.positionZ.value] = _lp.toArray();
    [L.forwardX.value, L.forwardY.value, L.forwardZ.value] = _lf.toArray();
    [L.upX.value, L.upY.value, L.upZ.value] = _lu.toArray();
  }
  else {
    L.setPosition(..._lp.toArray());
    L.setOrientation(..._lf.toArray(), ..._lu.toArray());
  }

  // One voice per engine sound, like the console's limited voices: only the nearest visible actor using it plays; copies stay silent.
  const cam = _lp.clone();
  const nearest = new Map();

  for (const e of cut.engines)
  {
    if (!e.panner)
      continue;

    let shown = true;

    for (let o = e.node; o && shown; o = o.parent)
      shown = o.visible;

    e.node.getWorldPosition(_lp);
    [e.panner.positionX.value, e.panner.positionY.value, e.panner.positionZ.value] = _lp.toArray();
    e.dist = shown ? _lp.distanceTo(cam) : Infinity;

    if (e.dist < (nearest.get(e.buf)?.dist ?? Infinity))
      nearest.set(e.buf, e);
  }

  for (const e of cut.engines)
    if (e.gain)
      e.gain.gain.value = nearest.get(e.buf) === e ? e.vol * ENGINE_GAIN : 0;
}

// Cutscene audio: music cues (event type 1: song = u16 table at 0x800AF7B4 [param 0], volume = low byte of param 1, 0x7F if 0) and the
// cutscene's voice mix (the Audio tab's full-cutscene rows, at the game's speech-queue timing), scheduled on the audio clock from a
// start time. The audio clock drives the picture while it plays, and pause suspends the whole context, so voice, music and any other
// sound stop and resume together.
const CUT_SONGS = 0x137580 + (0x800AF7B4 - 0x800A5130);

// A song plays until the next cue or a type-2 event (queueAudioVoiceCmd: stop music channel p0 & 3), whichever comes first.
// A sequence's sting carries its song id; a cutscene's cue indexes the table.
const cutSong = (e) => e.song ?? ((romBytes[CUT_SONGS + e.p[0] * 4] << 8) | romBytes[CUT_SONGS + e.p[0] * 4 + 1]);

function cutMusicCues(data)
{
  const stops = data.events.filter((e) => e.type === 2).map((e) => data.realAt(e.frame));
  const cues = data.events.filter((e) => e.type === 1).map((e) => {
    const id = cutSong(e);

    return { at: data.realAt(e.frame), vol: (e.p[1] & 0xff || 0x7f) / 127, row: audioBank?.music.find((m) => m.index === id) };
  }).filter((c) => c.row).sort((a, b) => a.at - b.at);

  cues.forEach((c, i) => (c.end = Math.min(cues[i + 1]?.at ?? Infinity, ...stops.filter((s) => s > c.at))));

  return cues;
}

function stopCutAudio() {
  for (const s of cut?.sources ?? []) {
    s.onended = null;
    try { s.stop(); } catch { /* never started */ }
  }

  if (cut)
    cut.sources = [];
}

// Keeps a cutscene rebuilt while paused silent. The rebuild resumed the audio, and a suspend before that resume is done leaves the context
// "running" with its clock stopped, so the next Play would not move.
async function holdCutAudio()
{
  await audioCtx?.resume();

  if (!cut || cut.playing)
    return;

  stopCutAudio();
  await audioCtx?.suspend();
}

// (Re)starts every cutscene sound from second T of the cutscene.
function startCutAudio(T) {
  if (!cut || !audioCtx)
    return;

  stopCutAudio();

  const now = audioCtx.currentTime;
  const srcs = [];
  const length = cut.data.length;

  const play = (buf, gain, at, offset, until) => {
    if (offset >= buf.duration || at + (buf.duration - offset) <= T)
      return;

    const s = audioCtx.createBufferSource();

    s.buffer = buf;
    s.connect(gain);
    s.start(now + Math.max(0, at - T), Math.max(0, offset + Math.max(0, T - at)));

    if (until != null)
      s.stop(now + Math.max(0, until - T));

    srcs.push(s);
  };

  if (cut.voiceBuf)
    play(cut.voiceBuf, cut.voiceGain, 0, 0);

  cut.cues.forEach((c, i) => {
    if (!c.row.stems)
      return;

    const until = Math.min(c.end, length);

    if (until <= T)
      return;

    if (!c.gain) {
      c.gain = audioCtx.createGain();
      c.gain.gain.value = c.vol;
      c.gain.connect(cut.musicGain);
    }

    for (const st of c.row.stems)
      play(st.buf, c.gain, c.at + st.start, 0, until);
  });

  startCutSfx(cut, T, play, srcs);
  cut.sources = srcs;
  cut.audioT0 = T;
  cut.audioAt = now;
}

let cutVoiceKey = null;

async function loadCutAudio(path)
{
  if (!audioBank)
    return;

  audioCtx ??= new AudioContext();
  stopAudio();

  const c = cut;
  const name = path.split('/').pop();

  c.musicGain = audioCtx.createGain();
  c.voiceGain = audioCtx.createGain();
  c.musicGain.connect(audioOut());
  c.voiceGain.connect(audioOut());
  c.sfxGain = audioCtx.createGain();
  c.sfxGain.connect(audioOut());
  loadCutSfx(c);
  syncCutGains();

  // The voice mix is built from the file's own voice events (the Audio tab's timing), so an edited or new cutscene sounds as it plays,
  // and a ceremony with no medal (its voice events rewritten to hides) gets none. One mix per file content is cached.
  const voices = c.data.events.filter((e) => e.type === 0);
  const voiceKey = `cutv:${name}:${c.data.length}:${voices.map((e) => `${e.frame}/${e.p[0]}`).join()}`;

  const voiceRow = c.data.voiceRow ?? (voices.length && {
    key: voiceKey,
    kind: 'cut',
    rate: 16000,
    length: c.data.length,
    parts: voices.map((e) => ({ row: audioBank.byIndex.get(audioBank.voiceMap[e.p[0]]), at: e.frame / c.data.fps, voiceId: e.p[0] })).filter((p) => p.row)
  });

  if (cutVoiceKey !== voiceKey)
    pcmCache.delete(cutVoiceKey);

  cutVoiceKey = voiceKey;

  if (voiceRow)
  {
    const pcm = rowPcm(voiceRow);
    const buf = audioCtx.createBuffer(1, Math.max(1, pcm.length), voiceRow.rate);
    const ch = buf.getChannelData(0);

    for (let i = 0; i < pcm.length; i++)
      ch[i] = pcm[i] / 32768;

    c.voiceBuf = buf;
  }

  c.cues = cutMusicCues(c.data);

  if (c.playing)
    await audioCtx.resume();

  startCutAudio(c.data.realAt(c.t * c.data.frames));

  // Songs render on first use (a few seconds each); sound restarts at the current time as each one becomes ready.
  for (const cue of c.cues) {
    if (cue.row.stems)
      continue;

    $('cutStatus').textContent = `rendering ${cue.row.name}…`;
    await songStems(cue.row);

    if (cut !== c)
      return;

    if (c.playing)
      startCutAudio(cutNow());
  }

  $('cutStatus').textContent = '';
}

// Seconds into the cutscene: the audio clock while sound plays, else the timeline.
function cutNow() {
  if (cut.audioAt != null && audioCtx && cut.sources?.length)
    return cut.audioT0 + (audioCtx.currentTime - cut.audioAt);

  return cut.data.realAt(cut.t * cut.data.frames);
}

// cinematicLoopBody advances a cutscene by dt x speed. The special cutscenes take the speed per frame from their scene function: the Factor 5
// logo's (computeCutsceneScreenScale) runs it at 2 before frame 80, 1 to 110, ramps to 2 by 120, holds 2 to frame 770, then 1.
const CUT_SPEED = { 'data/cuts/id19_special': (f) => (f < 80 ? 2 : (f < 110 ? 1 : (f <= 120 ? 1 + (f - 110) / 10 : (f < 770 ? 2 : 1)))) };

// data.realAt(frame) is the game time (seconds) when the cutscene reaches a file frame, data.frameAt(seconds) the frame at a game time and
// data.realLength the whole file's. Audio, effects and the clock run on game time, keys on file frames.
function cutTiming(data, path)
{
  const speed = CUT_SPEED[path];
  const n = data.frames;

  if (!speed)
  {
    data.realAt = (f) => f / data.fps;
    data.frameAt = (s) => s * data.fps;
    data.realLength = data.length;

    return;
  }

  const at = new Float64Array(n + 1);

  for (let f = 0; f < n; f++)
    at[f + 1] = at[f] + 1 / (data.fps * speed(f));

  data.realAt = (f) => {
    const c = Math.min(Math.max(f, 0), n);
    const i = Math.min(Math.floor(c), n - 1);

    return at[i] + (c - i) * (at[i + 1] - at[i]);
  };

  data.frameAt = (s) => {
    if (s >= at[n])
      return n;

    let lo = 0;
    let hi = n;

    while (hi - lo > 1)
    {
      const mid = (lo + hi) >> 1;

      if (at[mid] <= s)
        lo = mid;
      else
        hi = mid;
    }

    return Math.min(n, lo + Math.max(0, s - at[lo]) / (at[lo + 1] - at[lo] || 1));
  };

  data.realLength = at[n];
}

function syncCutGains() {
  if (!cut?.musicGain)
    return;

  cut.musicGain.gain.value = +$('cutMusic').checked;
  cut.voiceGain.gain.value = +$('cutVoice').checked;
  cut.sfxGain.gain.value = +$('cutSfx').checked;
}

function syncCutPlay() {
  const b = $('cutPlay');
  const playing = !!cut?.playing;

  b.innerHTML = playing ? ICON.pause : ICON.play;
  b.title = playing ? 'Pause' : 'Play';
  b.setAttribute('aria-label', b.title);
}

// path is a cutscene file, or seq:<level dir>:<camera item index> for an in-mission sequence (buildSequenceData).
let lastCutPath = null;

async function showCutscene(path)
{
  await cutScanPathModels();

  // A different cutscene drops the selected event (rebuilds of the same one keep it).
  if (path !== lastCutPath)
    [cutSelEvent, cutSelKey, cutTrack, lastCutPath] = [null, null, null, path];

  cutAuth = path.startsWith('seq:') ? AUTHORING_EMPTY() : await readAuthoring(path);

  const sq = path.match(/^seq:(.+):(\d+)$/);
  const mc = modLevels.find((l) => path === `data/cuts/${l.folder}_intro` || path === `data/cuts/${l.folder}_extro`);
  const n = sq ? parseInt(sq[1].slice(-1), 36) : (mc ? mc.template : +path.match(/id(\d+)_/)[1]);

  // The Factor 5 logo (id19) plays over its own level, lv_j: the snow field, the LucasArts sign and the rest of its scenery.
  const lv = sq ? sq[1] : (mc ? 'data/level/' + mc.folder : (n <= 15 || n === 19 ? 'data/level/lv_' + n.toString(36) : null));

  // The medal ceremony (cinematicLoopBody(3, 2), medal byte 0x80130B38) loads lv_3 but forces sky index 0x11 -> sky_5 (0x8005BD70).
  const ceremony = path.endsWith('id3_special');

  if (lv && rom.assets.has(lv + '/dat')) {
    await showLevel(lv, false, ceremony ? 'data/level/sky_5' : null);
    $('cutPick').value = sq ? 'seq:' + sq[2] : 'cut:' + path;
    syncCutPickTools();
  } else {
    setContext(true);

    const world = new THREE.Group();

    world.rotation.x = Math.PI;
    setRoot(world);
    $('cutPickHead').hidden = $('cutPickRow').hidden = true;
  }

  // The orbit / fly help means little while the cutscene drives the camera.
  $('help').hidden = true;

  // Editing would change the level under a playing cutscene; the level view keeps it.
  if (editMode)
    setEditMode(null);

  $('editPanel').hidden = true;
  selected = 'cut:' + path;
  syncBackButton();
  fillLevelButton();
  selectedLevel = true;
  renderList();

  const data = sq ? await buildSequenceData(lv, +sq[2]) : parseCutscene(await rom.read(path));

  cutTiming(data, path);

  const index = await buildObjectIndex();
  const world = root;

  // Ceremony tier (D_800B0B1E, the lowest medal over levels 0-15): with none, processCutsceneActions turns the medal's (actor 0x1B) show and
  // every voice line into hides, so no medal and no speech.
  const tier = ceremony ? MEDAL_TIERS.indexOf($('optMedal').value) : 3;

  // Event type 18 (processCutsceneActions, at load): actor p0 becomes the mission's craft (gGameSettings+1). The picker starts on the
  // level's default craft (table 0x8009EC50 + 3, as the boot shortcut uses) whenever another cutscene opens.
  const swaps = data.events.filter((e) => e.type === 18);
  const craftSel = $('optCutCraft');

  $('craftRow').hidden = !swaps.length;

  if (swaps.length && craftSel.dataset.path !== path)
  {
    craftSel.dataset.path = path;

    if (n <= 15)
      craftSel.value = String(romBytes[0x9EC50 - 0x400 + 0x1000 + n * 4 + 3]);
  }

  for (const e of swaps)
    if (data.actors[e.p[0]])
      data.actors[e.p[0]].name = CUT_CRAFTS[+craftSel.value] ?? data.actors[e.p[0]].name;

  if (tier === 0)
    for (const e of data.events) {
      if (e.type === 6 && e.p[0] === 0x1B)
        e.type = 7;
      else if (e.type === 0)
        Object.assign(e, { type: 7, p: [0x1B, ...e.p.slice(1)] });
    }

  // The level's own markers (paths, zones, triggers) would clutter the shots; the level view still has them.
  const markers = world.getObjectByName('markers');

  if (markers)
    markers.visible = false;

  $('legend').hidden = true;

  const counts = { tris: 0, verts: 0, parts: 0 };
  const nodes = data.actors.map((a) => Object.assign(new THREE.Group(), { name: a.name, matrixAutoUpdate: false }));

  data.actors.forEach((a, i) => (a.parent >= 0 ? nodes[a.parent] : world).add(nodes[i]));

  const scale = [];
  const anims = [];

  for (const [i, a] of data.actors.entries())
  {
    if (!a.model)
      continue;

    // The table's own path picks the model (atpt_imp is in both atpt_i and atpt_i_hi; the walk clip fits the _hi rig); player crafts have no path there and are found by object name.
    // A sequence's level units bring the level's own model (src).
    const base = cutBase(a.name);
    const asset = cutAsset(base);
    const tabled = asset.path && 'data/' + asset.path;
    const id = a.src?.id ?? cutPathModelId(a.name) ?? (tabled && rom.assets.has(tabled + '_HOB') ? tabled : index.get(base));

    scale[i] = asset.scale;

    if (!id)
      continue;

    const m = await loadModel(id);
    const obj = a.src ? m.hob.objects[a.src.objIndex] : m.hob.objects.find((o) => o.name === base) ?? m.hob.objects[0];
    const mesh = buildObject(obj, m, id, counts);

    mesh.scale.setScalar(HOB_TO_WORLD);
    nodes[i].add(mesh);
    nodes[i].userData.model = { mesh, obj };

    // Walkers loop their walk animation (spawnCutsceneObjectsFromList): phase = frac(t * rate) on the normalised cutscene time, rate 5
    // (load_cutscene) until an event type 13 sets actor p0's rate to p1 / 10 (spawnCutsceneEffectsAndCues).
    const animPath = a.anim ?? (asset.anim && 'data/' + asset.anim);
    const walk = animPath && rom.assets.has(animPath) && parseAnim(await rom.read(animPath));
    const rig = mesh.userData.rig;

    if (walk && rig && walk.tracks.length === rig.nodes.length - 1)
      anims.push({
        i,
        rig,
        data: walk,
        phase0: a.phase0,
        rates: data.events.filter((e) => e.type === 13 && e.p[0] === i).map((e) => [e.frame / data.frames, e.p[1] / 10])
      });
  }

  let camNode = null;
  let camPath = null;

  if (data.camera)
  {
    // Marker: a small pyramid along the camera's +Z, plus its whole path.
    const s = 0.4;
    const p = [0, 0, 0, -s, -s, 2 * s, s, -s, 2 * s, s, s, 2 * s, -s, s, 2 * s];
    const idx = [0, 1, 0, 2, 0, 3, 0, 4, 1, 2, 2, 3, 3, 4, 4, 1];
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(idx.flatMap((k) => p.slice(k * 3, k * 3 + 3)), 3));

    camNode = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffcc33 }));
    camNode.matrixAutoUpdate = false;
    world.add(camNode);

    // The path of whichever camera is live, broken at each cut.
    const pts = [];
    let prev = null;

    for (let k = 0; k <= 600; k++)
    {
      const t = k / 600;
      const c = cutCameraAt(data, t);
      const p = [0, 1, 2].map((i) => cutsceneValue(c[i], t, data.frames, 8) * 0.25);

      if (prev?.c === c)
        pts.push(...prev.p, ...p);

      prev = { c, p };
    }

    camPath = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({
      color: 0xffcc33,
      transparent: true,
      opacity: 0.5
    }));

    world.add(camPath);
  }

  // The render loop can pose the cutscene while the rest of its setup is still loading, so every list starts empty.
  cut = {
    data,
    nodes,
    scale,
    anims,
    camNode,
    camPath,
    t: 0,
    playing: true,
    fov: 50,
    sources: [],
    cues: [],
    shadows: [],
    rootOffset: [],
    shows: [],
    shots: [],
    foils: [],
    flipY: data.actors.map((a) => a.model && [0x1A, 0x1B].includes(cutAsset(cutBase(a.name)).index))
  };

  // The level's environment.json fog for this cutscene (intro, extro or special), under its type 24 fog events.
  cut.fogKind = lv ? path.match(/_(intro|extro|special)$/)?.[1] ?? null : null;
  cut.fogDir = lv;
  cut.fogEntry = cut.fogKind ? envParse(await virtualText(ENV_PATH(rulesFolderOf(lv)))).cutscenes?.[cut.fogKind] ?? null : null;

  // cinematicLoopBody 0x800A6168: below silver the ceremony stops at frame 0x222, at silver at 0x47F; gold plays it all.
  cut.endFrame = !ceremony || tier === 3 ? data.frames : (tier === 2 ? 0x47F : 0x222);
  cut.end = cut.endFrame / data.frames;
  cut.picAspect = data.picAspect ?? (4 / 3) * (240 / (n === 19 ? 224 : 170));

  // The file as stored, for editing (data above may carry load-time rewrites: medal tier, craft swap). A sequence edits its level's
  // camera records; its built data stands in for the file on the timeline.
  cut.file = sq ? data : parseCutscene(await rom.read(path));
  cutTiming(cut.file, path);
  $('cutEdit').hidden = false;
  $('cutInspector').hidden = !cutEditing;
  $('cutPanel').classList.toggle('editing', !$('cutInspector').hidden);
  applyCutPanelSize();
  $('cutEditBadge').style.visibility = $('cutLengthRow').style.visibility = $('cutInspector').hidden ? 'hidden' : 'visible';
  placeCutInspector();
  cut.seq = !!sq;
  syncSeqUi();

  if (ceremony)
  {
    cut.ceremony = true;
    cut.tier = tier;

    // setupCutsceneLevel level-3 case: black clear and fog (0x80136E18), the 2D backdrop big_cor (Corellia) behind the 3D, and the terrain
    // node skipped while frame < 420 (0x800B0B1D, slotEffectHandlerDispatch), so the opening is a space shot.
    if (levelFog) {
      levelFog.color.setRGB(0, 0, 0);
      applyFog();
    }

    cut.terrain = world.getObjectByName('terrain');
    cut.planet = rom.assets.has('data/backdrop/big_cor') && ceremonyPlanet(await rom.read('data/backdrop/big_cor'));

    if (cut.planet)
      camera.add(cut.planet);
  }

  if (path === 'data/cuts/id19_special')
    cut.logoImages = await buildLogoImages();

  // A cutscene over a level keeps the level view's fill below the sky's horizon; with no sky shown the frame clears to black, as the game's.
  // A copy, since the logo cutscene fades the clear colour in place.
  cut.background = scene.background;
  scene.background = skyColor && sky?.visible ? skyColor.clone() : new THREE.Color(0);

  cut.foils = data.actors.flatMap((_, i) => {
    const model = nodes[i].userData.model;
    const rig = model?.mesh.userData.rig;
    const at = (name) => model?.obj.nodeNames?.get(name) ?? -1;
    const a = at('wngrot_a');
    const b = at('wngrot_b');
    const events = data.events.filter((e) => e.type === 11 && (e.p[0] & 0xffff) === i && e.p[2]).sort((x, y) => x.frame - y.frame);

    return a >= 0 && b >= 0 && events.length ? [{ rig, a, b, events }] : [];
  });

  // Foot soldiers' run frames, written over their textured slot; every actor sharing a texture flips together, as the game's per-kind pool does.
  cut.sprites = new Map();

  for (const [i, a] of data.actors.entries())
  {
    let info = null;

    nodes[i].traverse((o) => { info ??= o.userData.infos?.find((x) => x.map && x.tex); });

    if (!a.spriteClip || !info || cut.sprites.has(info.map) || !rom.assets.has(a.spriteClip))
      continue;

    const frames = parseSpriteAnim(await rom.read(a.spriteClip), info.tex.trans);

    if (frames[0]?.w === info.tex.w && frames[0]?.h === info.tex.h)
      cut.sprites.set(info.map, { frames, rest: info.map.image.data });
  }

  syncCutNpcs();
  buildCutTimeline(data);
  cut.shadows = [];

  for (const [i, a] of data.actors.entries())
  {
    const asset = a.model && nodes[i].userData.model && cutAsset(cutBase(a.name));
    const sh = asset && asset.flags & 4 && asset.index >= 0 && (await makeShadow(asset.index));

    if (!sh)
      continue;

    world.add(sh.mesh);
    cut.shadows.push(Object.assign(sh, { node: nodes[i] }));
  }

  cut.rootOffset = data.actors.map((a, i) => {
    const n1 = nodes[i].userData.model?.obj.nodes[1];

    return !!(a.model && !a.animated && n1 && n1.flags & 8 && Math.hypot(...a.value.slice(0, 3)) > 0.01 && a.value.slice(0, 3).every((x, k) => Math.abs(x - n1.pos[k]) < 1e-3));
  });

  cut.shows = data.actors.map((_, i) => data.events.filter((e) => (e.type === 6 || e.type === 7) && e.p[0] === i).sort((a, b) => a.frame - b.frame));

  // Weapon fire (event type 8: actor p0, category p1, speed p2 / 10 or 2.5, sfx p3): the actor fires one bolt from every muzzle hardpoint
  // record it has among a, b, a_b, c_d (two records each; spawnCutsceneEffectsAndCues -> lookupHmtTextureByName), through
  // dispatchCueByCategory -> the laser NPC 0x8005C874: a weapons_HOB model by category (colour is baked in), the muzzle frame's axes
  // (X = up x dir, Y = up, Z = dir), scale 0.25 (doubled in the logo sequence), starting dir * sqrt(0.2293) * scale + vel / 30 ahead of
  // the muzzle and flying straight at the speed for 1.5 s. shortcut: the lights_PAL glow sprite and the hit sparks are not drawn.
  cut.shots = [];

  const weapons = rom.assets.has('data/weapons_HOB') && (await loadModel('data/weapons'));

  for (const e of weapons ? data.events : [])
  {
    const model = nodes[e.p[0]]?.userData.model;
    const laser = e.type === 8 && LASER_MODELS[e.p[1]];
    const lobj = laser && weapons.hob.objects.find((o) => o.name === laser);

    if (!model || !lobj)
      continue;

    poseCutscene(e.frame / data.frames);
    world.updateMatrixWorld(true);

    const speed = e.p[2] ? e.p[2] / 10 : 2.5;
    const scale = 0.25 * (n === 19 ? 2 : 1);
    const rig = model.mesh.userData.rig;
    const local = (node, v) => world.worldToLocal(node.localToWorld(new THREE.Vector3(...v).multiplyScalar(256)));

    for (const name of ['a', 'b', 'a_b', 'c_d']) {
      const hp = model.obj.hardpoints?.find((h) => h.name === name);
      const node = hp && rig?.nodes[hp.node];

      for (const rec of node ? hp.points.slice(0, 2) : [])
      {
        const pos = local(node, rec.pos);
        const dir = local(node, rec.pos.map((v, a) => v + rec.dir[a])).sub(pos).normalize();
        const up = local(node, rec.pos.map((v, a) => v + rec.up[a])).sub(pos).normalize();

        pos.addScaledVector(dir, Math.sqrt(0.2293) * scale + speed / 30);

        const mesh = buildObject(lobj, weapons, 'data/weapons', counts);

        mesh.matrixAutoUpdate = false;
        mesh.userData.shared = true;
        mesh.visible = false;
        world.add(mesh);

        const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, dir).normalize(), up, dir);
        const pal = n !== 10 && rom.assets.has('data/lights_PAL') && (await rom.read('data/lights_PAL'));
        const run = pal && LASER_GLOW[laser];
        const colors = run != null && pal ? [...Array(16)].map((_, k) => new THREE.Color().setRGB(pal.getUint8((run + k) * 4) / 255, pal.getUint8((run + k) * 4 + 1) / 255, pal.getUint8((run + k) * 4 + 2) / 255, THREE.SRGBColorSpace)) : null;

        const glow = colors && new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({
          map: glowTexture(),
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false
        }));

        if (glow) {
          glow.visible = false;
          world.add(glow);
        }

        cut.shots.push({
          at: e.frame / data.frames,
          real: data.realAt(e.frame),
          pos,
          dir,
          speed,
          mesh,
          basis,
          size: scale * HOB_TO_WORLD,
          glow,
          colors,
          from: e.p[0],
          cat: e.p[1],
          life: 1.5
        });
      }
    }
  }

  // A bolt ends at the first other visible model it reaches (the laser NPC's hit test), stepped at 30 Hz against the actors posed at that
  // time; the hit spawns the projectile impact (0x80076250). shortcut: a model is a sphere of 0.6 x its bounding box's half-diagonal.
  const tmp = new THREE.Vector3();

  poseCutscene(0);
  world.updateMatrixWorld(true);

  // The logos are scenery the game's bolts fly past: as a sphere the wide Factor 5 sign swallowed its turrets' muzzles.
  const radius = nodes.map((nd, i) => !CUT_NO_HIT.has(data.actors[i]?.name) && nd.userData.model && new THREE.Box3().setFromObject(nd.userData.model.mesh).getSize(tmp).length() * 0.3);

  const shown = (nd) => {
    for (let o = nd; o && o !== world; o = o.parent)
      if (!o.visible)
        return false;

    return true;
  };

  const impacts = [];

  // Missiles and torpedoes (types 10/11/13/14, guidedEffectNpcHandler 0x8005F9A4) fly straight for 0.8 s in cutscenes, then gain 0.4 units/s
  // of downward speed every 1/30 s tick until they reach the terrain and explode. shortcut: the nose turn is drawn along the velocity.
  for (const s of cut.shots) {
    if (![10, 11, 13, 14].includes(s.cat))
      continue;

    const v = s.dir.clone().multiplyScalar(s.speed);
    const p = s.pos.clone();

    s.path = [];

    for (let k = 0; k < 300; k++) {
      if (k >= 24)
        v.y += 0.4;

      p.addScaledVector(v, 1 / 30);
      s.path.push({ p: p.clone(), d: v.clone().normalize() });

      if (p.y >= levelHeight(p.x, p.z))
        break;
    }

    s.life = s.path.length / 30;
  }

  for (const s of cut.shots)
  {
    let hit = false;

    for (let k = 1; k <= Math.round(s.life * 30) && !hit; k++)
    {
      poseCutscene(data.frameAt(s.real + k / 30) / data.frames);
      world.updateMatrixWorld(true);

      const p = s.path ? s.path[k - 1].p : s.pos.clone().addScaledVector(s.dir, (k / 30) * s.speed);

      for (const [i, nd] of nodes.entries())
      {
        if (i === s.from || !radius[i] || !shown(nd) || world.worldToLocal(nd.getWorldPosition(tmp)).distanceTo(p) > radius[i])
          continue;

        s.life = k / 30;
        impacts.push({ at: s.real + s.life, pos: p, cat: s.cat });
        hit = true;
        break;
      }
    }

    if (!hit && s.path)
      impacts.push({ at: s.real + s.life, pos: s.path[s.path.length - 1].p, cat: s.cat });
  }

  // World Devastator feet (spawnNamedTexturedEmitterNpc 0x8007D470 for asset type 0xE): at hardpoints "01"-"04" an npcVortexUpdate column
  // (wrld_dvfx "vortex", vertex-coloured, alpha fading to 0 at its end) from the foot down to the terrain, and an npcWaterSprayUpdate crown
  // (gnrc_stuff/wtrspray) on the terrain below it. shortcut: the crown's waterwhite_1 animation (wtrspray_ANM at 12 fps), its water-cell
  // visibility test and the 0x66 sound loop are left out.
  cut.vortices = [];

  const dvfx = rom.assets.has('data/imp_stuff/wrld_dvfx_HOB') && (await loadModel('data/imp_stuff/wrld_dvfx'));
  const wsp = dvfx && rom.assets.has('data/gnrc_stuff/wtrspray_HOB') && (await loadModel('data/gnrc_stuff/wtrspray'));

  for (const [i, a] of data.actors.entries()) {
    const model = nodes[i].userData.model;
    const rig = model?.mesh.userData.rig;

    if (!wsp || !rig || cutAsset(cutBase(a.name)).index !== 0xE)
      continue;

    for (const [k, name] of ['01', '02', '03', '04'].entries())
    {
      const hp = model.obj.hardpoints?.find((h) => h.name === name);
      const node = hp && rig.nodes[hp.node];

      if (!node)
        continue;

      const vortex = buildObject(dvfx.hob.objects.find((o) => o.name === 'vortex') ?? dvfx.hob.objects[0], dvfx, 'data/imp_stuff/wrld_dvfx', counts);
      const spray = buildObject(wsp.hob.objects.find((o) => o.name === 'wtrspray') ?? wsp.hob.objects[0], wsp, 'data/gnrc_stuff/wtrspray', counts);

      for (const m of [vortex, spray])
      {
        m.matrixAutoUpdate = false;
        m.userData.shared = true;

        // The game's translucent pass is a plain alpha blend (G_RM_ZB_XLU_SURF) of texture x vertex colour with the vertex alpha; the viewer's
        // material picker would make these additive glows or canopy glass.
        m.traverse((o) => {
          if (!o.isMesh)
            return;

          o.material = (o.userData.infos ?? [{}]).map((info) => {
            const mat = new THREE.MeshBasicNodeMaterial({
              map: info.map ?? null,
              vertexColors: true,
              transparent: true,
              depthWrite: false,
              side: THREE.DoubleSide,
              fog: false
            });

            mat.opacityNode = new THREE.AttributeNode('valpha', 'float');

            return mat;
          });

          o.userData.shared = false;
        });

        world.add(m);
      }

      // The crown's two phases start at |rand & 127 - 64| / 64; fixed per foot here.
      cut.vortices.push({ actor: nodes[i], node, rec: hp.points[0], vortex, spray, a: (k * 0.37) % 1, b: (k * 0.61 + 0.2) % 1 });
    }
  }

  cut.fireworks = await buildFireworks(data.events.filter((e) => e.type === 15 && FIREWORK_EMITTERS[e.p[0]]).map((e) => ({
    at: data.realAt(e.frame),
    ...FIREWORK_EMITTERS[e.p[0]]
  })), world, weapons, counts);
  cut.fx = await buildCutFx(data, world, nodes, impacts);
  syncCutPlay();

  // Fog on by default for cutscenes (the level view keeps its own setting off); levels without fog hide the toggle.
  $('cutFog').closest('label').hidden = !levelFog;

  if (levelFog) {
    cut.levelFogOn = $('optFog').checked;
    $('optFog').checked = $('cutFog').checked;
    syncFogControls();
    applyFog();
  }

  loadCutAudio(path);

  const pick = $('cutPick').selectedOptions[0];

  stats = {
    cutscene: pick?.value === `cut:${path}` ? pick.textContent : (path.endsWith('/id19_special') ? 'Factor 5 logo' : path.split('/').pop()),
    length: `${data.realLength.toFixed(1)} s`,
    actors: data.actors.length,
    models: data.actors.filter((a) => a.model).length,
    triangles: counts.tris
  };

  hud();
  $('cutPanel').hidden = false;
  poseCutscene(0);
}

function poseCutscene(t)
{
  if (cut.crawl)
    return poseCrawl(t);

  const { data, nodes } = cut;
  const F = data.frames;

  data.actors.forEach((a, i) => {
    const v = (c, div) => (a.animated ? cutsceneValue(a.ch[c], t, F, div) : a.value[c]);
    const pos = [0, 1, 2].map((c) => v(c, 6) * 0.25);
    const piv = [8, 9, 10].map((c) => v(c, 3.5) * 0.25);

    // cinematicSlotDispatcher: a name starting "l_" takes the asset table scale as is; any other model scales by its channel 3 x 2/9, times the table scale when that is non-zero.
    const s = !a.model ? 1 : (a.name.startsWith('l_') ? cut.scale[i] : v(3, 6) * 0.2222 * (cut.scale[i] || 1));

    // shortcut: the AT-AT actor's own position is its model's node-1 offset copied in by the exporter; applied at world scale it sinks the
    // walker 0.26 units into the snow, unlike the footage, so a position equal to the model's root offset is applied at the model's scale.
    if (cut.rootOffset[i])
      for (let k = 0; k < 3; k++)
        pos[k] *= s;

    const m = nodes[i].matrix.makeTranslation(-piv[0], -piv[1], -piv[2]);

    // cinematicSlotDispatcher turns asset types 0x1A (cloud car) and 0x1B (end_medal) 180 deg about Y first (verified on the medal's RAM matrix).
    if (cut.flipY[i])
      m.premultiply(_cm.makeRotationY(Math.PI));

    m.premultiply(axisAngle(_cm, [4, 5, 6].map((c) => v(c, 3.5)), v(7, 3.5)));
    m.premultiply(_cm.makeScale(s, s, s));
    m.premultiply(_cm.makeTranslation(pos[0] + piv[0], pos[1] + piv[1], pos[2] + piv[2]));
    nodes[i].matrixWorldNeedsUpdate = true;
  });

  // Laser bolts fly straight from their muzzle at their speed for 1.5 s (laser NPC tick: pos += vel * dt).
  for (const s of cut.shots)
  {
    const dt = data.realAt(t * data.frames) - s.real;

    s.mesh.visible = dt >= 0 && dt < s.life;

    if (s.mesh.visible && s.path)
    {
      const at = s.path[Math.min(s.path.length - 1, Math.floor(dt * 30))];

      s.mesh.matrix.compose(_bp.copy(at.p), _bq.setFromUnitVectors(_zAxis, at.d), _bs.setScalar(s.size));
    }
    else if (s.mesh.visible)
      s.mesh.matrix.copy(s.basis).scale(_bs.setScalar(s.size)).setPosition(_bp.copy(s.pos).addScaledVector(s.dir, dt * s.speed));

    if (!s.glow)
      continue;

    // Game Y is down: the bolt's height above the ground is ground y - bolt y.
    const above = s.mesh.visible ? levelHeight(_bp.x, _bp.z) - _bp.y : Infinity;

    s.glow.visible = above < 2;

    if (!s.glow.visible)
      continue;

    s.glow.position.set(_bp.x, levelHeight(_bp.x, _bp.z) - 0.03, _bp.z);
    s.glow.material.color.copy(s.colors[Math.floor(dt * 30) % 16]);
    s.glow.material.opacity = 0.45 * (1 - Math.max(0, above) / 2);
  }

  // Type 7 despawns actor p0 (despawnCutsceneNpcSlot; slot byte 0 = 1) and type 6 brings it back (byte 0 = 0); children go with it.
  cut.shows.forEach((list, i) => {
    let v = true;

    for (const e of list)
      if (e.frame <= t * F)
        v = e.type === 6;

    nodes[i].visible = v;
  });

  if (cut.shadows.length) {
    root.updateMatrixWorld(true);

    for (const sh of cut.shadows)
      poseShadow(sh, sh.node, root);
  }

  for (const w of cut.anims)
  {
    const rate = w.rates.reduce((r, [at, v]) => (t >= at ? v : r), 5);

    poseTracks(w.rig, w.data, (t * rate + (w.phase0 ?? 0)) % 1);
  }

  if (cut.terrain || cut.planet)
    poseCeremony(t * F);

  if (cut.logoImages)
    poseLogoImages(t * F);

  if (cut.fireworks)
    poseFireworks(cut.fireworks, data.realAt(t * data.frames));

  if (cut.fx)
    poseCutFx(cut.fx, data.realAt(t * data.frames));

  if (cut.vortices?.length)
    poseVortices(data.realAt(t * data.frames));

  for (const [map, s] of cut.sprites ?? [])
  {
    const f = s.frames[Math.floor(t * data.length * SPRITE_FPS) % s.frames.length];

    if (map.image.data !== f.rgba)
    {
      map.image.data = f.rgba;
      map.needsUpdate = true;
    }
  }

  // Type 11 (scheduleCutsceneActionSlot, tickCutsceneActionSlots): the S-foils (wngrot_a +deg, wngrot_b -deg about Z, set as the node
  // rotation, composeInterpolatedNodeMatricesAlt) ease from closed (0) or the last target to p1 - 180 deg over p2 frames, quadratic in/out.
  for (const f of cut.foils)
  {
    let deg = 0;

    for (const e of f.events)
    {
      const k = Math.min(1, (t * F - e.frame) / e.p[2]);

      if (k < 0)
        break;

      deg += (e.p[1] - 180 - deg) * (k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) ** 2);
    }

    // Shuttle wing hinges are pivot nodes: the angle goes inside the pivot on top of their rest turn (as the model view's wings).
    for (const [i, sign] of [[f.a, 1], [f.b, -1]])
    {
      if (f.rig.src[i].flags & 1)
        poseProc(f.rig.nodes[i], f.rig.src[i], 'z', sign * deg);
      else
        poseNode(f.rig.nodes[i], f.rig.src[i], new THREE.Quaternion().setFromAxisAngle(_zAxis, THREE.MathUtils.degToRad(sign * deg)));
    }
  }

  if (cut.camNode)
  {
    const c = cutCameraAt(data, t);
    const cv = (k, div) => cutsceneValue(c[k], t, F, div);

    axisAngle(cut.camNode.matrix, [3, 4, 5].map((k) => cv(k, 8)), cv(6, 2.5)).setPosition(cv(0, 8) * 0.25, cv(1, 8) * 0.25, cv(2, 8) * 0.25);
    cut.camNode.matrixWorldNeedsUpdate = true;
    cut.fov = cv(7, 8);
  }
}

function applyCutscene(dt)
{
  if (!cut)
    return;

  const { data } = cut;

  if (cut.playing)
  {
    cut.t = data.frameAt(cut.sources.length && audioCtx?.state === 'running' ? cutNow() : data.realAt(cut.t * data.frames) + dt) / data.frames;

    if (cut.t >= cut.end && $('cutLoop').checked) {
      cut.t = 0;
      startCutAudio(0);
    } else if (cut.t >= cut.end)
    {
      cut.t = cut.end;
      cut.playing = false;

      // A sequence's queued speech and sting carry on into gameplay (the game keeps the speech queue running after the teardown).
      if (!cut.seq)
        stopCutAudio();

      syncCutPlay();
    }

    $('cutTime').value = cut.t;
  }

  poseCutscene(cut.t);

  if (cutTrack)
    syncTrackProxy();

  if (cutTrack && gizmo.dragging)
    poseFromGizmo();

  if (cutEditing) {
    syncCutSelBox();
    syncCutModeButtons();
  }

  $('cutTimeVal').textContent = `${data.realAt(cut.t * data.frames).toFixed(1)} s`;

  if (cut.tlHead)
  {
    cut.tlHead.style.left = `${cut.t * 100}%`;
    cut.tlHead.firstChild.textContent = `${data.realAt(cut.t * data.frames).toFixed(1)} s`;
    cut.tlHead.classList.toggle('atStart', cut.t < 0.03);
    cut.tlHead.classList.toggle('atEnd', cut.t > 0.97);
  }

  const own = $('cutCam').checked && cut.camNode;

  // Through the cutscene camera the game's far plane applies (the F5 clipper drops what is past it, fogged or not); free orbit keeps its own.
  if (own && levelFog) {
    cutFreeFar ??= camera.far;
    camera.far = fogFar() * +$('optFogDist').value;
  } else
    restoreCutFar();

  controls.enabled = (!own || !!cutViewDrag) && !gizmo.dragging;

  if (cut.camNode)
    cut.camNode.visible = cut.camPath.visible = !own;

  // Free orbit (Camera unticked) is the editing view, so its controls help shows; the cutscene camera needs none.
  $('help').hidden = !!own;

  // Screen transitions, through the cutscene camera only (free orbit is for editing). The start and each type-4 cut render 3 empty
  // (black) frames (cinematicLoopBody sets 0x800B09B0 = 3; slotEffectHandlerDispatch counts it down). The ending transition starts at the
  // type-10 frame or 10 frames before the end (cinematicInitializer). shortcut: the game ramps a textured overlay's alpha there
  // (initCinematicSceneAssets), drawn here as a fade to black over CUT_FADE seconds.
  const fr = cut.t * data.frames;
  const ownFog = levelFog && !cut.crawl && (cut.fogEntry || data.events.some((e) => e.type === 24));
  const lvRgb = levelFog?.color.getHex() ?? 0;

  // A cutscene with its own fog (an environment.json entry or type 24 events) hands updateFog the fog at this frame.
  cut.fogNow = ownFog ? cutFogAt({
    rgb: [lvRgb >> 16, (lvRgb >> 8) & 0xff, lvRgb & 0xff],
    reach: levelFog.reach,
    start: levelFog.frac
  }, cut.fogEntry, data.events, fr) : null;

  const endAt = Math.min(cut.endFrame - 10, ...data.events.filter((e) => e.type === 10).map((e) => e.frame));

  // In-mission sequences have neither: cuts are immediate and the teardown drops straight back to the gameplay view (no letterbox).
  const cutBlack = !cut.seq && (fr < 3 || data.events.some((e) => e.type === 4 && fr >= e.frame && fr < e.frame + 3));

  $('cutFade').hidden = !own || cut.seq;
  $('cutBars').hidden = !own || (cut.seq && cut.t >= cut.end);

  // A Fade in event comes up from black over one second.
  const fadeIn = Math.max(0, ...data.events.filter((e) => e.type === 23 && fr >= e.frame).map((e) => 1 - (fr - e.frame) / data.fps));

  $('cutFade').style.opacity = cutBlack ? 1 : Math.max(fadeIn, THREE.MathUtils.clamp((fr - endAt) / data.fps / CUT_FADE, 0, 1));

  if (own)
  {
    root.updateMatrixWorld();
    camera.matrixWorld.multiplyMatrices(cut.camNode.matrixWorld, CAM_FLIP).decompose(camera.position, camera.quaternion, camera.scale);
    camera.scale.set(1, 1, 1);

    // Letterbox (initSceneForMission 0x800A9ABC): the picture is 640 x 170 of 240 lines (x 2 in hi-res), 224 for id19, centred with the
    // VI leaving the rest black. The FOV is guPerspectiveF's over the whole 4:3 screen, so the band sees cutBandK of its height (the
    // canvas gets a wider FOV the bars then crop). Frame-matched against the game with capture-frames.ps1 -Cutscene.
    const r = canvas.getBoundingClientRect();
    const band = Math.min(r.height, r.width / cut.picAspect);

    $('cutBars').style.borderWidth = `${(r.height - band) / 2}px 0`;

    // A finished sequence is back in gameplay: full frame at the 65 deg mission FOV.
    camera.fov = cut.seq && cut.t >= cut.end ? 65 : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(cut.fov) / 2) * cutBandK() * r.height / band));
    camera.updateProjectionMatrix();
  }
}

// Rendering options rebuild the scene; a cutscene is rebuilt at the same time and play state.
// One rebuild at a time: showCutscene points selected at the cutscene's level while it loads, so a rebuild started then would open that.
let cutReopening = Promise.resolve();

function reopenCutscene()
{
  const p = cutReopening.then(reopenCutsceneNow, reopenCutsceneNow);

  cutReopening = p.catch(() => {});

  return p;
}

async function reopenCutsceneNow()
{
  // An edit rebuilds the cutscene; the free view stays where the user left it.
  const t = cut?.t ?? 0;
  const playing = cut?.playing ?? true;
  const view = getView();
  const fov = camera.fov;

  await showCutscene(selected.slice(4));

  if (!cut)
    return;

  if (!$('cutCam').checked) {
    setView(view);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    controls.update();
  }

  cut.t = t;
  $('cutTime').value = t;

  if (playing)
    return startCutAudio(cut.data.realAt(t * cut.data.frames));

  cut.playing = false;
  syncCutPlay();
  holdCutAudio();
}

// ---- Opening crawls as cutscenes (runModelViewerLoop 0x800C9BF0), in game space (y down, the camera looks +z) under the cutscene root's
// flip. which = 'stock:<0-3>' or a mod crawl's name; the crawl window beside the view edits it.
// Every crawl runs one clock (dt-based): the logo recedes from 10.6 at 10 units/s and goes past 140, the text starts past 90 and scrolls
// its own height in 45.26 s, fog density climbs 0.5/s from 82.5 s to 2.5 (text off), a 4 s pan, a 7 s fly-by, then a 0.77 s fade.
const CRAWL_T = { text: 7.94, logoGone: 12.94, fogIn: 82.5, pan: 84.5, fly: 88.5, done: 88.5 + 0.98 * 7, end: 88.5 + 0.98 * 7 + 0.77 };

// The text plane (0x800C9FE8): I + T(0.2, C0, 4.2), then Rx(-72 deg) turning the translation too, then y - 0.12.
const CRAWL_PLANE = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0.30902, -0.95106), new THREE.Vector3(0, 0.95106, 0.30902)];
