'use strict';

// Terrain editing: sculpt and paint brushes, heightmap import and export, map size and the tile grid.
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

// The swatch size (slider) and the list's height (its resize grip) are remembered; hovering a swatch shows it large beside the cursor.
const texZoom = elem('canvas', { id: 'texZoom', width: 64, height: 64, hidden: true });

document.body.append(texZoom);

const setSwatch = (px) => {
  $('sculptPalette').style.setProperty('--swatch', px + 'px');
  store('rs64.texSwatch', px);
};

$('sculptSwatch').value = stored('rs64.texSwatch', 32);
$('sculptPalette').style.setProperty('--swatch', $('sculptSwatch').value + 'px');
$('sculptSwatch').oninput = () => setSwatch(+$('sculptSwatch').value);

if (stored('rs64.texListH', null))
  $('sculptPalette').style.height = stored('rs64.texListH', null) + 'px';

new ResizeObserver(() => {
  const h = $('sculptPalette').offsetHeight;

  if (h && $('sculptPalette').style.height)
    store('rs64.texListH', h);
}).observe($('sculptPalette'));

$('sculptPalette').addEventListener('pointermove', (e) => {
  const c = e.target.closest('canvas');

  texZoom.hidden = !c;

  if (!c)
    return;

  const ctx = texZoom.getContext('2d');

  ctx.clearRect(0, 0, 64, 64);
  ctx.drawImage(c, 0, 0);
  texZoom.style.left = (e.clientX + 216 > innerWidth ? e.clientX - 208 : e.clientX + 16) + 'px';
  texZoom.style.top = Math.min(e.clientY + 16, innerHeight - 200) + 'px';
});

$('sculptPalette').addEventListener('pointerleave', () => (texZoom.hidden = true));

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
  $('sculptTexRow').hidden = $('sculptPalette').hidden;
  $('sculptFlatRow').hidden = $('sculptTool').value !== 'flatten';
  $('btnTriplanar').hidden = !blend || sculptEdges;
  $('btnTriplanar').classList.toggle('on', sculptTriplanar);
  $('btnEdges').hidden = !blend;
  $('btnEdges').classList.toggle('on', sculptEdges);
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

// Soft paint blends where two textures meet instead of laying one down.
let sculptEdges = false;

$('btnEdges').onclick = () => {
  sculptEdges = !sculptEdges;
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

// Soft paint along tile edges: in every cell the brush covers, each neighbouring cell (sides and corners) with another texture fades in over
// the half cell next to it, half and half at the shared edge so both sides meet without a seam. Returns the cells touched, or false.
function brushBlendEdges(g, gx, gy, r, { opacity, square = false, hard = false })
{
  const box = brushBox(g, gx, gy, r);
  const paint = new DataView(sculpt.paintBytes.buffer, sculpt.paintBytes.byteOffset, sculpt.paintBytes.byteLength);
  const texCache = new Map();
  const texOf = (cell) => texCache.get(g.tex[cell]) ?? texCache.set(g.tex[cell], terrainTexRGBA(sculpt.bank, paint, sculpt.texIds[g.tex[cell]] ?? 0)).get(g.tex[cell]);
  const touched = [];

  for (let cy = box.y0; cy <= box.y1; cy++)
    for (let cx = box.x0; cx <= box.x1; cx++)
    {
      const cell = cy * g.w + cx;
      const near = [];

      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
        {
          const nx = cx + dx;
          const ny = cy + dy;

          if ((dx || dy) && nx >= 0 && ny >= 0 && nx < g.w && ny < g.h && g.tex[ny * g.w + nx] !== g.tex[cell])
            near.push({ dx, dy, src: texOf(ny * g.w + nx) });
        }

      if (!near.length)
        continue;

      const base = texOf(cell);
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

          // Distance in cells from this texel to each side the neighbour touches; texture rows run toward -y.
          const u = (x + 0.5) / 64;
          const v = (y + 0.5) / 64;
          const o = (y * 64 + x) * 4;
          const target = [base[o], base[o + 1], base[o + 2]];

          for (const n of near)
          {
            const ex = n.dx > 0 ? 1 - u : (n.dx < 0 ? u : 0);
            const ey = n.dy > 0 ? v : (n.dy < 0 ? 1 - v : 0);
            const e = Math.max(0, 1 - Math.max(ex, ey) / 0.5);
            const mix = 0.5 * e * e * (3 - 2 * e);

            for (let k = 0; k < 3; k++)
              target[k] += (n.src[o + k] - target[k]) * mix;
          }

          img ??= cellImage(cell);

          for (let k = 0; k < 3; k++)
            img[o + k] += (target[k] - img[o + k]) * w;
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

  if (box && terrain.userData.update?.(hmp, box, sculpt.texIds)) {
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

async function commitTerrain(bytes)
{
  if (!bytes)
    return;

  // The file keeps whole height steps (writeHMP rounds), so the grid that reads, follows and is brushed next does too.
  sculpt.grid.hts.forEach((h, i, a) => (a[i] = Math.max(-128, Math.min(127, Math.round(h)))));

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
  const kinds = [['intro', 'Intro'], ['extro', 'Ending'], ['special', 'Medal ceremony']];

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
  {
    // The atlas is at the largest texture the GPU takes: the stroke still paints, it shows once the level is reopened.
    if ((sculpt.spare ?? 0) >= TERRAIN_ATLAS_SLOTS)
      return;

    sculpt.spare = Math.min(TERRAIN_ATLAS_SLOTS, Math.max(SOFT_PAINT_SPARE, (sculpt.spare ?? 0) * 2, sculpt.cells.size * 2));
  }

  rebuildTerrain();
  show([...sculpt.cells.keys()]);
}

function softPaintStep(h)
{
  const g = sculpt.grid;
  const opacity = +$('sculptStrength').value / 20;
  let touched;

  if (sculptEdges)
  {
    touched = brushBlendEdges(g, h.gx, h.gy, +$('sculptRadius').value, { opacity, ...brushShape() });
  }
  else
  {
    if (sculpt.tex == null)
      return;

    const id = sculpt.texIds[sculpt.tex];

    if (sculpt.srcId !== id) {
      sculpt.src = decodeTerrainTex(sculpt.bank, id);
      sculpt.srcId = id;
    }

    touched = brushBlend(g, h.gx, h.gy, +$('sculptRadius').value, sculpt.src, { opacity, triplanar: sculptTriplanar, ...brushShape() });
  }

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
