'use strict';

// The level view: showLevel builds a level's terrain, objects, markers, sky and fog.
// Tiles drawn past each map edge, enough to reach the fog. Outside the map the game draws the clamped edge cell's mesh
// (clampGridCellLookup 0x80048948), so border tiles repeat outward and corner tiles fill the corners.
const TERRAIN_PAD = 20;

// One 64x64 texture per tile, packed into an atlas; tiles get their own vertices so UVs don't share across tile edges.
// update(hmp2, box) rewrites the tiles in box ({ x0, y0, x1, y1 }, inclusive map tiles) from an edited HMP of the same size in place, or returns false when it uses a texture the atlas lacks.
// Where a craft on this path starts: the game's route runs from the second point, the first only shapes the curve.
const pathStart = (path) => path.points[1] ?? path.points[0];

// The path a unit flies: its path pointer where its kind has one (a placed or renamed unit can keep another string after its name), else the name after its own.
const unitPath = (dv, n) => (npcPathField(n) && npcPathGet(dv, n)) || n.model;

// 64x64 slots in an 8192x8192 atlas, WebGPU's default largest texture.
const TERRAIN_ATLAS_SLOTS = (8192 / 64) ** 2;

// paint: the level's painted textures (paintPath), for _TEX fields with PAINT_MARK. spare: extra atlas slots that paintCell(cell, rgba) fills to show a cell image
// during a Soft paint stroke; it returns false once they run out.
function buildTerrain(hmp, texIds, bank, paint = null, spare = 0)
{
  const P = TERRAIN_PAD;
  const TW = hmp.w + 2 * P;
  const W = TW * 4 + 1;
  const H = (hmp.h + 2 * P) * 4 + 1;
  const ht = new Float32Array(W * H);
  const tileOf = (hm, tx, ty) => hm.tiles[hm.map[Math.min(hm.h - 1, Math.max(0, ty)) * hm.w + Math.min(hm.w - 1, Math.max(0, tx))]];

  const writeHeights = (hm, x0, y0, x1, y1) => {
    for (let ty = y0; ty <= y1; ty++)
      for (let tx = x0; tx <= x1; tx++)
      {
        const tile = tileOf(hm, tx, ty);

        for (let py = 0; py < 5; py++)
          for (let px = 0; px < 5; px++)
            ht[((ty + P) * 4 + py) * W + (tx + P) * 4 + px] = tile ? tile.hts[py * 5 + px] * hm.heightScale : 0;
      }
  };

  writeHeights(hmp, -P, -P, hmp.w + P - 1, hmp.h + P - 1);

  const hAt = (x, y) => ht[Math.min(H - 1, Math.max(0, y + P * 4)) * W + Math.min(W - 1, Math.max(0, x + P * 4))];

  const slots = new Map();

  for (const t of hmp.tiles)
    if (texIds[t.tex] !== undefined && !slots.has(texIds[t.tex]))
      slots.set(texIds[t.tex], slots.size);

  // Square-ish, so many Soft painted cells stay within WebGPU's default 8192 texture side (16 columns reached it at 2048 slots).
  const total = slots.size + Math.min(spare, Math.max(0, TERRAIN_ATLAS_SLOTS - slots.size));
  const cols = Math.max(16, Math.ceil(Math.sqrt(total)));
  const AW = cols * 64;
  const AH = Math.max(1, Math.ceil(total / cols)) * 64;
  const atlas = new Uint8Array(AW * AH * 4).fill(255);

  const putSlot = (slot, px) => {
    const ox = (slot % cols) * 64;
    const oy = ((slot / cols) | 0) * 64;

    for (let y = 0; y < 64; y++)
      atlas.set(px.subarray(y * 256, y * 256 + 256), ((oy + y) * AW + ox) * 4);
  };

  for (const [bankId, slot] of slots)
    putSlot(slot, terrainTexRGBA(bank, paint, bankId));

  for (let i = 3; i < atlas.length; i += 4)
    atlas[i] = 255;

  const map = new THREE.DataTexture(atlas, AW, AH, THREE.RGBAFormat);

  setFilter(map);

  // LOD drops the 4x4 quads per tile to 2x2 then 1x1, like the game's distant tiles.
  const st = 1 << +$('optTerrainLod').value;
  const n = 4 / st + 1;
  const tiles = (hmp.w + 2 * P) * (hmp.h + 2 * P);

  // Typed arrays filled in place: pushing per vertex made this the whole cost of a sculpt step on the large maps.
  const pos = new Float32Array(tiles * n * n * 3);
  const nrm = new Float32Array(pos.length);
  const col = new Float32Array(pos.length);
  const uv = new Float32Array(tiles * n * n * 2);
  const idx = new Uint32Array(tiles * (n - 1) * (n - 1) * 6);

  // Baked like the game: shadow colour as ambient plus world light scaled by N.L, clamped (matches the warm, full-bright Tatooine sand in the PJ64 reference; a plain lerp greyed it out).
  // The stored horizontal direction points away from the sun used for the baked shading (verified on Tatooine and level 6 in the recomp).
  const { shadow, world, sunDir } = hmp.light;

  const lit = world.map((w) => w / 255);
  const dark = shadow.map((s) => s / 255);
  const L = [-sunDir[0], -Math.abs(sunDir[1]), -sunDir[2]];
  const Ll = Math.hypot(...L) || 1;

  const writeTiles = (hm, x0, y0, x1, y1) => {
    for (let ty = y0; ty <= y1; ty++)
      for (let tx = x0; tx <= x1; tx++)
        writeTile(hm, tx, ty);
  };

  // Soft paint previews: map cell -> atlas slot past the level's own textures.
  const cellSlot = new Map();

  const writeTile = (hm, tx, ty) => {
    const cell = Math.min(hm.h - 1, Math.max(0, ty)) * hm.w + Math.min(hm.w - 1, Math.max(0, tx));
    const slot = cellSlot.get(cell) ?? slots.get(texIds[tileOf(hm, tx, ty)?.tex]) ?? 0;
    const u0 = (slot % cols) * 64 + 0.5;
    const v0 = ((slot / cols) | 0) * 64 + 0.5;
    const base = ((ty + P) * TW + tx + P) * n * n;
    let v = base;
    let f = ((ty + P) * TW + tx + P) * (n - 1) * (n - 1) * 6;

    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++)
      {
        const x = tx * 4 + i * st;
        const y = ty * 4 + j * st;
        const p3 = v * 3;

        pos[p3] = x * 0.5;
        pos[p3 + 1] = hAt(x, y);
        pos[p3 + 2] = y * 0.5;

        // Height slope per world unit (grid step 0.5); sign matches the triangle winding below.
        const gx = hAt(x - 1, y) - hAt(x + 1, y);
        const gz = hAt(x, y - 1) - hAt(x, y + 1);
        const l = Math.sqrt(gx * gx + 1 + gz * gz);

        nrm[p3] = gx / l;
        nrm[p3 + 1] = 1 / l;
        nrm[p3 + 2] = gz / l;

        // Up normal in game (Y-down) space is (-gx, -1, -gz)/l.
        const ndl = Math.max(0, (gx * L[0] + L[1] + gz * L[2]) / (l * Ll) * -1);

        for (let k = 0; k < 3; k++)
          col[p3 + k] = Math.min(1, dark[k] + lit[k] * ndl);

        // Texture rows run opposite to tile z: edge-seam scoring across levels picks this flip over the other 7 orientations.
        uv[v * 2] = (u0 + (i * st) / 4 * 63) / AW;
        uv[v * 2 + 1] = (v0 + (1 - (j * st) / 4) * 63) / AH;
        v++;
      }

    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = base + j * n + i;

        idx[f++] = a;
        idx[f++] = a + n;
        idx[f++] = a + 1;
        idx[f++] = a + 1;
        idx[f++] = a + n;
        idx[f++] = a + n + 1;
      }
  };

  writeTiles(hmp, -P, -P, hmp.w + P - 1, hmp.h + P - 1);

  const g = new THREE.BufferGeometry();

  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));

  // ids: the level's texture list now, which grows when a texture is added; one with no atlas slot needs a full rebuild.
  const update = (hm, box, ids = texIds) => {
    if (hm.w !== hmp.w || hm.h !== hmp.h || hm.tiles.some((t) => ids[t.tex] !== undefined && !slots.has(ids[t.tex])))
      return false;

    texIds = ids;

    // One tile more each way for the normals across the box edge; a box on the map edge reaches across the drawn border too.
    const x0 = box.x0 <= 0 ? -P : box.x0 - 1;
    const y0 = box.y0 <= 0 ? -P : box.y0 - 1;
    const x1 = box.x1 >= hm.w - 1 ? hm.w + P - 1 : box.x1 + 1;
    const y1 = box.y1 >= hm.h - 1 ? hm.h + P - 1 : box.y1 + 1;

    writeHeights(hm, x0, y0, x1, y1);
    writeTiles(hm, x0, y0, x1, y1);

    for (const a of ['position', 'normal', 'uv', 'color'])
      g.attributes[a].needsUpdate = true;

    return true;
  };

  const paintCell = (cell, rgba) => {
    let slot = cellSlot.get(cell);

    if (slot === undefined) {
      if (slots.size + cellSlot.size >= total)
        return false;

      slot = slots.size + cellSlot.size;
      cellSlot.set(cell, slot);
    }

    const px = rgba.slice();

    for (let i = 3; i < px.length; i += 4)
      px[i] = 255;

    putSlot(slot, px);
    map.needsUpdate = true;

    const tx = cell % hmp.w;
    const ty = Math.floor(cell / hmp.w);

    // Border tiles past the map edge repeat the edge cells, so an edge cell redraws its share of the border too.
    writeTiles(hmp, tx === 0 ? -P : tx, ty === 0 ? -P : ty, tx === hmp.w - 1 ? hmp.w + P - 1 : tx, ty === hmp.h - 1 ? hmp.h + P - 1 : ty);
    g.attributes.uv.needsUpdate = true;

    return true;
  };

  return { g, map, tris: idx.length / 3, update, paintCell };
}

// Terrain geometry and atlas are cached per level and terrain LOD (cleared with the other caches); the mesh and material are rebuilt.
const terrainCache = new Map();

function terrainMesh(hmp, texIds, bank, key, paint = null)
{
  if (!terrainCache.has(key))
    terrainCache.set(key, buildTerrain(hmp, texIds, bank, paint));

  const { g, map, tris, update, paintCell } = terrainCache.get(key);

  texCache.set('terrain', { map });

  const params = { map: $('optTex').checked ? map : null, side: THREE.DoubleSide, wireframe: $('optWire').checked };
  const m = new THREE.Mesh(g, rtLit(gameLighting() ? new THREE.MeshBasicNodeMaterial({ ...params, vertexColors: true }) : new THREE.MeshLambertNodeMaterial(params)));

  m.name = 'terrain';
  m.userData.shared = true;
  m.userData.terrain = map;
  m.userData.tiles = { hmp, texIds };
  m.userData.update = update;
  m.userData.paintCell = paintCell;

  return { mesh: m, tris };
}

// Fog colour is byte RGB at +0x28 of the level config table (0x800A05D0, 0x30 per level); the game fogs from 0.9 (level 2: 0.3) of the camera far plane to the far plane, ~32 world units.
let levelFog = null;

// Fog controls only show on levels that have a fog setting (frontend scenes have none).
function syncFogControls()
{
  $('optFog').closest('label').hidden = $('optFogDist').closest('label').hidden = !levelFog;
  $('optFogDist').disabled = !$('optFog').checked;

  for (const b of $('optFogDist').closest('label').querySelectorAll('.step'))
    b.disabled = !$('optFog').checked;
}

// Fog follows the draw distance (computeGridLayerScrollOffset 0x800455C8): the game blends a range D from low to high over camera altitude
// (game y 2 .. -8, level 12: -2 .. -20; Taloraan pins 22), draws to 2 * (0.75 * D + 1) world units and fogs from levelFog.frac of that to
// the end. Levels use 16 / 24; in a cutscene, event type 17 (setGridLayerScrollBounds) sets low / high from its frame on.
const _cfp = new THREE.Vector3();

function fogFar()
{
  let lo = 16;
  let hi = 24;
  let at = -1;

  if (cut)
    for (const e of cut.data.events)
      if (e.type === 17 && e.frame <= cut.t * cut.data.frames && e.frame >= at)
        [lo, hi, at] = [e.p[0], e.p[1], e.frame];

  const lv = parseInt(stockDir(cut ? cutLevel : selected)?.split('/lv_')[1] ?? '', 36);
  const [a0, a1] = lv === 12 ? [-2, -20] : [2, -8];
  const gy = -camera.getWorldPosition(_cfp).y;
  const D = lv === 10 ? 22 : lo + (hi - lo) * THREE.MathUtils.clamp((a0 - gy) / (a0 - a1), 0, 1);

  return 2 * (0.75 * D + 1);
}

// Every frame, since the range moves with the camera.
function updateFog()
{
  if (!scene.fog || !levelFog)
    return;

  // A cutscene's own fog (cut.fogNow): a reach that holds the fog keeps it at 1x, as rs64_fog_dist does in game (the thinning tail is not drawn).
  const now = cut?.fogNow;
  const holds = now && (now.reach === 'stock' || now.reach === 'thin' || (now.reach === 'auto' && now.start < 0.85));
  const far = fogFar() * (holds ? 1 : +$('optFogDist').value);

  scene.fog.near = far * (now?.start ?? levelFog.frac);
  scene.fog.far = far;

  if (now)
    scene.fog.color.setHex((now.rgb[0] << 16) | (now.rgb[1] << 8) | now.rgb[2]);
}

function applyFog()
{
  if (!levelFog || !$('optFog').checked) { scene.fog = null; return; }
  const far = fogFar() * +$('optFogDist').value;

  scene.fog = new THREE.Fog(levelFog.color, far * levelFog.frac, far);
}

// The game draws the sky unlit, from inside, behind everything and never fogged.
function skyMaterials(sky)
{
  sky.traverse((o) => {
    if (!o.isMesh)
      return;

    o.material = o.userData.infos.map((i) => new THREE.MeshBasicMaterial({
      map: i.map,
      vertexColors: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      fog: false
    }));

    delete o.userData.infos;
    o.userData.shared = true;
    o.renderOrder = -1;
  });
}

async function showLevel(dir, keepView = false, skyOverride = null)
{
  setContext(true);
  $('lodRow').hidden = false;
  $('optLod').max = 3;

  if (mode === 'levels') {
    $('btnBack').hidden = true;
    backTo = null;
  }

  selected = dir;
  selectedLevel = true;
  selectedEffect = false;
  renderList();
  fillLevelButton();
  $('objRow').hidden = true;

  const counts = { tris: 0, verts: 0, parts: 0 };
  const world = new THREE.Group();
  let hmp = null;
  let terrain = null;

  levelHeight = () => 0;

  if (rom.assets.has(dir + '/hmp'))
  {
    hmp = parseHMP(await rom.read(dir + '/hmp'));

    const [texIds, bank, paint] = await Promise.all([
      rom.read(dir + '_TEX').then(parseTexTable),
      rom.read('data/level/tex'),
      rom.read(paintPath(dir)).catch(() => null)
    ]);

    const t = terrainMesh(hmp, texIds, bank, dir + '|' + $('optTerrainLod').value, paint);

    // Bilinear ground height on the 0.5-unit vertex grid (4x4 quads per 2-unit tile).
    const gw = hmp.w * 4;
    const gh = hmp.h * 4;

    const vert = (gx, gz) => {
      gx = Math.min(gw, Math.max(0, gx));
      gz = Math.min(gh, Math.max(0, gz));

      const tile = hmp.tiles[hmp.map[Math.min(hmp.h - 1, gz >> 2) * hmp.w + Math.min(hmp.w - 1, gx >> 2)]];
      const px = gx === gw ? 4 : gx & 3;
      const pz = gz === gh ? 4 : gz & 3;

      return tile ? tile.hts[pz * 5 + px] * hmp.heightScale : 0;
    };

    levelHeight = (wx, wz) => {
      const fx = wx * 2;
      const fz = wz * 2;
      const x0 = Math.floor(fx);
      const z0 = Math.floor(fz);
      const tx = fx - x0;
      const tz = fz - z0;

      return (vert(x0, z0) * (1 - tx) + vert(x0 + 1, z0) * tx) * (1 - tz) + (vert(x0, z0 + 1) * (1 - tx) + vert(x0 + 1, z0 + 1) * tx) * tz;
    };

    terrain = t.mesh;
    world.add(terrain);
    counts.tris += t.tris;

    const water = datWaterGet(await rom.read(dir + '/dat'));

    if (water?.on)
    {
      // The seabed is stored at exactly the water level and WebGPU ignores polygonOffset, so the water is pulled toward the camera: a share of its distance for close views, a depth offset for far ones.
      const view = THREE.modelViewMatrix.mul(THREE.vec4(THREE.positionLocal, 1)).xyz.mul(1 - 1.5e-3);
      const clip = THREE.cameraProjectionMatrix.mul(THREE.vec4(view, 1));
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(hmp.w * 2, hmp.h * 2).rotateX(-Math.PI / 2),
        new THREE.MeshBasicNodeMaterial({
          color: 0x2a6fa8,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
          vertexNode: clip.sub(THREE.vec4(0, 0, clip.w.mul(1e-6), 0))
        })
      );

      plane.position.set(hmp.w, water.level * hmp.heightScale, hmp.h);
      plane.raycast = () => {};
      world.add(plane);
    }
  }

  // Level-local models (opkg) by object name, then shared models by subtype.
  const local = new Map();

  for (const a of rom.assets.values())
  {
    if (a.dir !== dir || !a.name.endsWith('_HOB'))
      continue;

    const id = a.path.replace(/_HOB$/, '');

    if (!rom.assets.has(id + '_HMT'))
      continue;

    const m = await loadModel(id);

    m.hob.objects.forEach((o) => local.set(o.name, { obj: o, model: m, key: id }));
  }

  const datDv = await rom.read(dir + '/dat');
  const dat = parseDAT(datDv);
  const homes = await buildObjectIndex();
  const byName = new Map(dat.items.filter((i) => i.name).map((i) => [i.name, i]));

  // Resolve zone links (indices into the zone list) so trigger areas know their music zone and vice versa.
  const zoneList = dat.items.filter((i) => i.type === 6);
  const links = zoneList.flatMap((z) => (z.zoneLinks || []).map((k) => [z, zoneList[k]])).filter(([z, t]) => t && t !== z);

  for (const [z, t] of links)
    (t.linkedFrom ??= []).push(z.name || 'zone #' + z.index);

  // The game reads only a music region's first link.
  for (const z of zoneList)
  {
    const t = zoneList[z.zoneLinks?.[0]];

    if (z.sub === 0x10 && t?.sub === 0x39)
    {
      z.musicTrigger = t;
      t.musicRegion ??= z;
    }
  }

  // Music trigger areas (0x39) are unnamed in the DAT; label them by the music zone that owns them.
  for (const t of zoneList)
    if (!t.name && t.sub === 0x39 && t.linkedFrom)
      t.label = 'Music trigger for ' + t.linkedFrom.join(', ');

  for (const [z, t] of links)
    (z.linkedTo ??= []).push(t.name || t.label || (TYPES[markerKind(t)]?.label ?? 'zone') + ' #' + t.index);

  // Spline event nodes name the type-7 item they fire; record the spline (and how far along) on that item.
  // The event fires at the node, so its marker goes there (the record's own position is not used by the path code).
  const triggers = dat.items.filter((i) => i.type === 7);

  for (const s of dat.items)
  {
    if (!s.events?.length || s.points?.length < 2)
      continue;

    const curve = new THREE.CatmullRomCurve3(s.points.map((p) => new THREE.Vector3(...p)), false, 'centripetal');

    for (const [k, e] of s.events.entries())
    {
      const t = triggers[e.trigger];

      if (!t)
        continue;

      (t.paths ??= []).push(`${s.name} at ${Math.round(e.at * 100)}%`);
      (t.nodePoints ??= []).push(curve.getPointAt(THREE.MathUtils.clamp(e.at, 0, 1)).toArray());
      (t.nodeTangents ??= []).push(curve.getTangentAt(THREE.MathUtils.clamp(e.at, 0, 1)));
      (t.pathNodes ??= []).push({ s, k, curve });
    }
  }

  for (const t of triggers)
    if (t.pathEvent && t.nodePoints)
      [t.recordPos, t.pos] = [t.pos, t.nodePoints[0]];

  // Path events are unnamed in the DAT; label them by what they do (0x1A by its craft mode word).
  for (const t of triggers) {
    const e = t.pathEvent;

    if (!e || t.name)
      continue;

    t.label = {
      0x1A: ['Bombing run', 'Shuttle landing animation', 'Wingman effect'][e.w[0]] ?? 'Craft action',
      0x1B: 'Speed change',
      0x1C: 'Weave change',
      0x22: 'Hold order',
      0x20: e.target && e.target[0] !== '-' ? 'Attack ' + e.target : 'Clear attack target',
      0x23: e.ia ? 'Landing pitch' : 'Take-off level-out',
      0x4E: 'Fly to ' + (e.target || 'player'),
    }[t.sub];
  }

  for (const it of dat.items)
  {
    if (it.type !== 7)
      continue;

    const named = it.strings.filter((s) => s !== it.name && byName.has(s));

    if (it.pathEvent?.target && byName.has(it.pathEvent.target))
      named.push(it.pathEvent.target);

    if (it.name.startsWith('For_') && byName.has(it.name.slice(4)))
      named.push(it.name.slice(4));

    if (it.waypoint?.follow && byName.has(it.waypoint.follow))
      named.push(it.waypoint.follow);

    // A roam area's users are the NPCs whose box name (the string after their own name) is this item.
    if (it.sub === 0x11 || it.sub === 0x17)
    {
      for (const n of dat.items)
        if (n.type === 0 && (n.model === it.name || n.model === '+' + it.name))
        {
          named.push(n.name);
          (it.roamUsers ??= []).push(n);
        }
    }

    it.targets = [...new Set(named)];

    // Not "Spline_01": LINE_ must not follow a letter.
    const line = /(?<![a-z])LINE_(\d+)/i.exec(it.name);

    if (line) {
      it.voiceId = +line[1];
      it.voice = voiceLine(it.voiceId);
    }
  }

  // A path point or trigger that waits on a flag or counter says what sets it ("Only once 'X' is entered"), from the level's own data.
  const sources = gateSources(datDv);

  for (const it of dat.items)
  {
    const c = it.pathEvent ?? it.requires;

    if (c?.flag || c?.counter)
      it.needWords = gateWords({ flag: c.flag || 0, counter: c.counter || 0, atLeast: c.atLeast || 0 }, sources, it.offset);
  }

  // Group splines by the NPCs that follow them: an NPC names its spline right after its own name (see npcAtAtUpdate).
  // A spline nobody names joins the group of a sibling with the same name stem (WEDGE_Spline_02 -> WEDGE_Spline_01's).
  const splines = dat.items.filter((s) => s.type === 3);
  const npcLabel = (n) => (n.sub === 0x27 ? 'Wingmen' : SUBTYPES[n.sub] ?? 'NPC');

  // TIE interceptor generators (0x12) name no path: +0xEC holds (3, path index) instead (Search for the Nonnah's Gen_E3 groups 1 and 2).
  const pathByIndex = (n) => n.sub === 0x12 && datDv.getUint32(n.offset + 8) > 0xF0 && datDv.getUint16(n.offset + 0xEC) === 3 && datDv.getUint16(n.offset + 0xEE);

  const flownBy = new Map(splines.map((s) => [s, dat.items.filter((n) => n.type === 0 && (unitPath(datDv, n) === s.name || pathByIndex(n) === s.index))]));

  // A craft goes on through a path's links, so the pieces it links into are flown by the same units.
  for (const [s, users] of [...flownBy].filter(([, u]) => u.length))
  {
    const seen = new Set([s]);
    const todo = [s];

    while (todo.length)
    {
      const p = todo.pop();

      for (const f of PATH_LINK_FIELDS.slice(0, 7))
      {
        for (const name of nameListGet(datDv, p, f))
        {
          const next = splines.find((x) => x.name === name);

          if (next && !seen.has(next))
          {
            seen.add(next);
            todo.push(next);
            flownBy.set(next, [...new Set([...flownBy.get(next), ...users])]);
          }
        }
      }
    }
  }

  for (const [s, users] of flownBy)
  {
    if (!users.length)
      continue;

    s.users = users.map((n) => n.name);
    s.pathKind = 'path:' + [...new Set(users.map(npcLabel))].sort().join(' / ');
  }

  const stem = (n) => n.replace(/[_\d.]+$/, '');

  for (const s of splines)
    s.pathKind ??= splines.find((o) => o.users && stem(o.name) === stem(s.name))?.pathKind;

  // Hues spread evenly over this level's path kinds so neighbouring groups stay distinguishable.
  const kinds = [...new Set(splines.map((s) => s.pathKind).filter(Boolean))].sort();

  kinds.forEach((k, i) => {
    const label = k.slice(5);

    TYPES[k] = {
      color: new THREE.Color().setHSL((0.08 + i / kinds.length) % 1, 0.8, 0.62).getHex(),
      label,
      icon: 'cross',
      tip: `Splines followed by ${label}`
    };
  });

  const markers = new THREE.Group();

  markers.name = 'markers';

  let placed = 0;

  for (const it of dat.items)
  {
    let src = it.model && local.get(it.model);
    let npc = false;

    if (!src && it.model && homes.has(it.model)) {
      const id = homes.get(it.model);
      const m = await loadModel(id);
      const obj = m.hob.objects.find((o) => o.name === it.model);

      src = { obj, model: m, key: id };
    }

    if (!src && it.type === 0 && SUBTYPE_MODEL[it.sub])
    {
      // Prefer the Expansion Pak "_hi" variant when the ROM has one (atst_hi, atpt_i_hi).
      const [path, objName] = SUBTYPE_MODEL[it.sub].split('#');
      const base = 'data/' + path;
      const id = rom.assets.has(base + '_hi_HOB') ? base + '_hi' : base;

      if (rom.assets.has(id + '_HOB'))
      {
        const m = await loadModel(id);

        src = { obj: (objName && m.hob.objects.find((o) => o.name === objName)) || m.hob.objects[0], model: m, key: id };
        npc = true;
      }
    }

    // Hangar slots (0x06) are named after what stands there: a craft asset (xwing, ywing) or an object name with a "*N" copy suffix
    // (gt_rprun*3 = a running pilot).
    const slot = it.type === 0 && it.sub === 0x06 && it.name.replace(/[*#]\d+$/, '');

    if (!src && slot && rom.assets.has('data/pl_crafts/' + slot + '_HOB'))
    {
      const id = 'data/pl_crafts/' + slot;
      const m = await loadModel(id);

      src = { obj: m.hob.objects[0], model: m, key: id };
    }
    else if (!src && slot && homes.has(slot))
    {
      const id = homes.get(slot);
      const m = await loadModel(id);

      src = { obj: m.hob.objects.find((o) => o.name === slot), model: m, key: id };
    }

    // The hangar's "planet" slot is a flat backdrop image (JPEG in data/backdrop/planet_N, chosen by the menu code), not a model.
    if (!src && it.type === 0 && it.sub === 0x06 && it.name === 'planet' && rom.assets.has('data/backdrop/planet_0'))
    {
      const dv = await rom.read('data/backdrop/planet_0');
      const bitmap = await createImageBitmap(new Blob([u8(dv)], { type: 'image/jpeg' }));

      // The JPEG has no alpha: derive it from brightness so the black above the planet's limb shows the stars, while the planet stays opaque.
      const cv = new OffscreenCanvas(bitmap.width, bitmap.height);
      const cx = cv.getContext('2d');

      // Rows flipped while drawing: data textures put row 0 at v = 0 (the bottom), and flipY is not applied to them under WebGPU.
      cx.scale(1, -1);
      cx.drawImage(bitmap, 0, -bitmap.height);

      const img = cx.getImageData(0, 0, bitmap.width, bitmap.height);
      const px = img.data;

      for (let i = 0; i < px.length; i += 4)
        px[i + 3] = Math.min(255, Math.max(px[i], px[i + 1], px[i + 2]) * 4);

      const tex = new THREE.DataTexture(px, bitmap.width, bitmap.height, THREE.RGBAFormat);

      tex.needsUpdate = true;

      // A fixed panel facing back into the hangar (the bay looks out along +Z), not a camera-facing sprite.
      // shortcut: 48 world units of width per unit of item scale is tuned by eye (wide enough to span the bay opening), not traced from
      // the game's sizing code; the image's 640x128 aspect is kept.
      const pw = it.scale[0] * 48;
      const ph = pw * bitmap.height / bitmap.width;

      // Top edge on the item point (the horizon), planet hanging below behind the floor; rotated about X so the Y-down world shows it
      // upright and unmirrored from inside.
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph).translate(0, -ph / 2, 0).rotateX(Math.PI),
        new THREE.MeshBasicMaterial({ map: tex, fog: false, transparent: true, depthWrite: false, side: THREE.DoubleSide }));

      panel.position.set(...it.pos);
      panel.userData.item = it;
      world.add(panel);
      placed++;
      continue;
    }

    if (src)
    {
      const holder = new THREE.Group();

      holder.userData.source = { id: src.key, name: src.obj.name, objIndex: src.model.hob.objects.indexOf(src.obj) };
      holder.userData.placedItem = it;

      // Moving NPCs (fighters, walkers, transports, troops); cutscenes bring their own actors, so they can hide them. Fixed ones stay.
      holder.userData.npc = npc && !STATIC_NPCS.has(it.sub);

      // NPC spawns divide the item scale by the model's +0x34 value (npcAtStUpdate); buildings use the item scale as is.
      const div = npc ? src.obj.scaleDiv : 1;

      // Spline-following NPCs spawn at their path's start (npcAtAtUpdate/npcAtStUpdate record type 3), not the shared item
      // position. The reference is the spline's full name.
      const pathName = npc && unitPath(datDv, it);
      const path = pathName && dat.items.find((s) => s.type === 3 && s.points?.length && s.name === pathName);

      if (path)
        holder.userData.path = path;

      // Rebuilt from the item whenever the editor changes it (or moves its spline).
      holder.userData.compose = () => {
        let pos = path ? pathStart(path) : it.pos;

        // Ground units stand on the terrain whatever their placed height (actor flag 4: Y = terrain - 0.25 * obj+0x40, which only the
        // ground transports set, from record +0xA0).
        if (npc && GROUND_NPCS.has(it.sub))
          pos = [pos[0], levelHeight(pos[0], pos[2]) - (GROUND_SINK.has(it.sub) ? 0.25 * datDv.getFloat32(it.offset + 0xA0) : 0), pos[2]];

        // Face along the path's first segment: models look down +Z, so yaw = atan2(dx, dz) in (Y-down) game space.
        const next = path ? path.points.slice(2).find((p) => Math.hypot(p[0] - pos[0], p[2] - pos[2]) > 1e-3) : null;
        const rotation = next ? new THREE.Matrix4().makeRotationY(Math.atan2(next[0] - pos[0], next[2] - pos[2])) : placementRotation(it.rot);
        const sc = (it.scale[0] ? it.scale : [0.25, 0.25, 0.25]).map((s) => (s / div) * HOB_TO_WORLD);

        holder.matrix.compose(new THREE.Vector3(...pos), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1))
          .multiply(new THREE.Matrix4().makeScale(...sc)).multiply(rotation);
        holder.matrixWorldNeedsUpdate = true;
      };

      holder.matrixAutoUpdate = false;
      holder.userData.compose();
      holder.add(buildObject(src.obj, src.model, src.key, counts));

      // The hangar's star wall is a backdrop: drawn first without depth (like the skybox) so the planet sprite in front isn't cut by it.
      if (src.obj.name === 'stars')
        holder.traverse((o) => {
          if (!o.isMesh || !o.userData.infos)
            return;

          o.material = o.userData.infos.map((i) => new THREE.MeshBasicNodeMaterial({
            map: i.map,
            vertexColors: true,
            side: THREE.DoubleSide,
            depthWrite: false,
            fog: false
          }));

          delete o.userData.infos;
          o.renderOrder = -1;
        });

      world.add(holder);
      placed++;
    }
    else
    {
      const mk = makeMarker(it);

      // A path event fired from several nodes gets a bead at each of the others.
      if (it.pathEvent)
        (it.nodePoints || []).slice(1).forEach((p, k) => {
          const d = new THREE.Mesh(beadGeometry(it.nodeTangents[k + 1]), meshMat(markerKind(it)));

          d.raycast = beadRaycast;
          d.position.set(p[0] - it.pos[0], p[1] - it.pos[1], p[2] - it.pos[2]);
          d.userData.item = it;
          d.userData.at = p;
          mk.add(d);
        });

      // Trigger -> target links, drawn under the trigger so they hide with it.
      for (const t of it.targets || [])
      {
        // Attack orders (0x20) point at their victim: red, dashed, with an arrowhead at the target.
        const attack = it.sub === 0x20 && t === it.pathEvent?.target;
        const link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(),
          new THREE.Vector3()
        ]), attack ? attackLineMat : lineMat(markerKind(it), 0.45));

        if (attack)
        {
          link.computeLineDistances();

          const head = new THREE.Mesh(GEO.arrow, attackHeadMat);

          head.userData.item = it;
          link.add(head);
        }

        link.userData.item = it;

        const far = byName.get(t);

        // A region's position is its corner; its link goes to the middle, where a fly order heads.
        link.userData.to = far.type === 6 ? far.pos.map((v, a) => v + far.size[a] / 2) : far.pos;
        aimLink(link, new THREE.Vector3(...it.pos));
        mk.add(link);
      }

      markers.add(mk);
    }
  }

  // Stacked splines: two splines overlap when 15% of either one's samples lie within 1.5 units of the other. Greedy colouring gives
  // overlapping splines different layers (fewest layers first); "Spread paths" lifts each spline by its layer.
  const pathMarkers = markers.children.filter((m) => m.userData.item.type === 3 && m.userData.item.points?.length > 1);
  const samples = pathMarkers.map((m) => new THREE.CatmullRomCurve3(m.userData.item.points.map((p) => new THREE.Vector3(...p)), false, 'centripetal').getPoints(m.userData.item.points.length * 4));
  const nearShare = (a, b) => a.filter((p) => b.some((q) => p.distanceToSquared(q) < 2.25)).length / a.length;

  pathMarkers.forEach((m, j) => {
    const taken = new Set();

    for (let i = 0; i < j; i++)
      if (Math.max(nearShare(samples[j], samples[i]), nearShare(samples[i], samples[j])) >= 0.15)
        taken.add(pathMarkers[i].userData.spreadRank);

    let layer = 0;

    while (taken.has(layer))
      layer++;

    m.userData.spreadRank = layer;
  });

  applySpread(markers);

  world.add(markers);
  world.rotation.x = Math.PI;
  setRoot(world);

  if (hmp)
    applySun(hmp.light, hmp.w * 2, hmp.h * 2);

  world.traverse((o) => {
    if (o.isMesh && o.parent !== markers)
      o.castShadow = o.receiveShadow = true;
  });

  const lvIndex = parseInt(stockDir(dir).split('_').pop(), 36);

  if (stockDir(dir).includes('/level/lv_') && lvIndex < 21)
  {
    const o = 0x800A05D0 - 0x80000400 + 0x1000 + lvIndex * 0x30 + 0x28;

    const fog = envParse(await virtualText(ENV_PATH(rulesFolderOf(dir)))).fog;
    const rgb = fog?.color ?? [romBytes[o], romBytes[o + 1], romBytes[o + 2]];

    levelFog = {
      color: new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace),
      frac: fog?.start ?? (lvIndex === 2 ? 0.3 : 0.9),
      reach: fog?.reach ?? 'auto'
    };

    applyFog();
  }

  syncFogControls();
  await lightsShowLevel(world, hmp, stockDir(dir).includes('/level/lv_') ? lvIndex : -1);

  stats = {
    level: modLevelOf(dir)?.title ?? lvName(dir.split('/').pop()),
    items: dat.items.length,
    placed,
    markers: markers.children.length,
    triangles: counts.tris,
    vertices: counts.verts
  };

  hud();
  renderLegend(markers);

  if (!keepView)
    frameLevel(world, markers);

  // Added after framing so the dome doesn't inflate the bounds; the render loop keeps it centred on the camera.
  const skyId = skyOverride ?? levelSkyId(dir);

  $('skyPick').hidden = !!skyOverride || !rom.assets.has(skyId + '_HOB');

  if (!$('skyPick').hidden)
    showSkyPreview(skyId);

  if (rom.assets.has(skyId + '_HOB'))
  {
    const m = await loadModel(skyId);

    sky = buildObject(m.hob.objects[0], m, skyId, { tris: 0, verts: 0, parts: 0 });
    sky.name = 'sky';

    const bound = new THREE.Box3().setFromObject(sky).getBoundingSphere(new THREE.Sphere());

    // How far its farthest point is from the camera at scale 1, with the rim dropped to the horizon (SKY_DROP per unit of scale).
    sky.userData.reach = bound.center.clone().setY(bound.center.y + SKY_DROP).length() + bound.radius;
    sky.scale.setScalar(2);
    sky.visible = $('optSky').checked;

    // Below the horizon is filled with the sky's bottom edge: the texel (times vertex colour) at each of its lowest vertices, averaged.
    // Game space is Y-down, so the lowest vertices have the largest y (the horizon ring's bottom row, v = 1, on most skies).
    const edge = [];

    for (const parts of m.hob.objects[0].lods[0])
      for (const p of parts)
        for (const f of p.faces)
        {
          const mat = m.hmt.materials[f.mat];
          const t = mat && mat.type & 1 ? m.hmt.textures[mat.tex] : null;

          f.idx.forEach((vi, k) => edge.push({ y: p.verts[vi * 3 + 1], t, uv: f.uvs?.[k], c: f.colors ? (f.colors[k] ?? f.colors[0]) : 0xFFFFFFFF }));
        }

    const low = Math.max(...edge.map((q) => q.y));
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;

    for (const q of edge) {
      if (q.y < low - 1)
        continue;

      let tr = 255;
      let tg = 255;
      let tb = 255;

      if (q.t?.rgba && q.uv)
      {
        const x = THREE.MathUtils.euclideanModulo(Math.floor(q.uv[0] * q.t.w), q.t.w);
        const y = THREE.MathUtils.clamp(Math.floor(q.uv[1] * q.t.h), 0, q.t.h - 1);
        const i = (y * q.t.w + x) * 4;

        [tr, tg, tb] = [q.t.rgba[i], q.t.rgba[i + 1], q.t.rgba[i + 2]];
      }

      r += tr * (q.c >>> 24) / 255;
      g += tg * ((q.c >>> 16) & 255) / 255;
      b += tb * ((q.c >>> 8) & 255) / 255;
      n++;
    }

    if (n)
    {
      skyColor = new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);

      if (sky.visible)
        scene.background = skyColor;
    }

    skyMaterials(sky);
    world.add(sky);
  }

  fillCutPick(dir);
}
