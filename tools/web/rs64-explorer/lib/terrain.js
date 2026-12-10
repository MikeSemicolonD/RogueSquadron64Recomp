// Terrain: the HMP height map, the terrain texture bank and painted textures.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).terrain = function (L)
{
  const {
    viewOf, parseHMP, c5, crc32, encodeBPS
  } = L;

  // Continuous terrain grid for editing: (4w+1) x (4h+1) heights in stored s8 units (neighbouring tiles share their edge row),
  // plus each cell's texmap id. Grid point (x, y) is world (x * 0.5, height * heightScale, y * 0.5), game Y-down.
  function hmpGrid(hmp) {
    const W = hmp.w * 4 + 1;
    const H = hmp.h * 4 + 1;
    const hts = new Float32Array(W * H);
    const tex = new Uint16Array(hmp.w * hmp.h);

    for (let ty = 0; ty < hmp.h; ty++)
      for (let tx = 0; tx < hmp.w; tx++)
      {
        const tile = hmp.tiles[hmp.map[ty * hmp.w + tx]];

        if (!tile)
          continue;

        tex[ty * hmp.w + tx] = tile.tex;

        for (let py = 0; py < 5; py++)
          for (let px = 0; px < 5; px++)
            hts[(ty * 4 + py) * W + tx * 4 + px] = tile.hts[py * 5 + px];
      }

    return { w: hmp.w, h: hmp.h, W, H, hts, tex };
  }

  // Rewrites an HMP from a grid of the same map size. The file is header, tile map (+0x28), lighting, then the tile table last,
  // so only the map, the tile count (+0x18) and the table's tail change. The original tiles stay where they are (a cell reuses one
  // when its heights and texture match) and new tiles are appended, so a BPS patch carries only the changed cells and new tiles.
  // Tile record (0x1E): texmap u16, flags u8 (0 in every level), s8 min and max of its heights, 25 s8 heights.
  function writeHMP(orig, grid)
  {
    const dv = viewOf(orig);
    const tileOff = dv.getUint32(0x1C);
    const count = dv.getUint16(0x18);

    if (dv.getUint16(0x24) !== grid.w || dv.getUint16(0x26) !== grid.h)
      throw new Error('Terrain map size changed');

    const keys = new Map();
    const added = [];
    const map = new Uint16Array(grid.w * grid.h);

    for (let i = count - 1; i >= 0; i--) {
      const p = tileOff + i * 0x1E;
      const hts = [];

      for (let k = 0; k < 25; k++)
        hts.push(dv.getInt8(p + 5 + k));

      keys.set(dv.getUint16(p) + ':' + hts.join(','), i);
    }

    for (let ty = 0; ty < grid.h; ty++)
      for (let tx = 0; tx < grid.w; tx++)
      {
        const hts = new Int8Array(25);

        for (let py = 0; py < 5; py++)
          for (let px = 0; px < 5; px++)
          {
            hts[py * 5 + px] = Math.max(-128, Math.min(127, Math.round(grid.hts[(ty * 4 + py) * grid.W + tx * 4 + px])));
          }

        const tex = grid.tex[ty * grid.w + tx];
        const key = tex + ':' + hts.join(',');
        if (!keys.has(key)) { keys.set(key, count + added.length); added.push({ tex, hts }); }
        map[ty * grid.w + tx] = keys.get(key);
      }

    // Existing tiles keep their numbers (a small patch) unless that runs past the limit; then tiles no cell uses any more, such as the
    // leftovers of earlier edits, are dropped and the rest renumbered.
    let keep = null;

    if (count + added.length > 0x1FFF) {
      const used = new Set(map);

      keep = [...Array(count).keys()].filter((i) => used.has(i));
    }

    const kept = keep ? keep.length : count;
    const total = kept + added.length;

    if (total > 0x1FFF)
      throw new Error(`This ground needs ${total} different tiles and a level holds ${0x1FFF}. Smoother shapes use fewer`);

    const out = new Uint8Array((tileOff + total * 0x1E + 3) & ~3);

    out.set(orig.subarray(0, tileOff));

    if (keep)
    {
      const renum = new Map(keep.map((i, k) => [i, k]));

      keep.forEach((i, k) => out.set(orig.subarray(tileOff + i * 0x1E, tileOff + (i + 1) * 0x1E), tileOff + k * 0x1E));
      map.forEach((v, i) => (map[i] = v < count ? renum.get(v) : v - count + kept));
    }
    else
    {
      out.set(orig.subarray(tileOff, tileOff + count * 0x1E), tileOff);
    }

    const o = new DataView(out.buffer);

    o.setUint16(0x18, total);
    map.forEach((v, i) => o.setUint16(0x28 + i * 2, v));

    added.forEach((t, i) => {
      const p = tileOff + (kept + i) * 0x1E;

      o.setUint16(p, t.tex);
      o.setInt8(p + 3, Math.min(...t.hts));
      o.setInt8(p + 4, Math.max(...t.hts));
      t.hts.forEach((v, k) => o.setInt8(p + 5 + k, v));
    });

    return out;
  }

  // The HMP at a larger map size (w x h cells). The old map keeps cell (0, 0), so every world position stays put, and the ground continues
  // past the old edges with the edge heights and textures. The light list (world positions) moves along unchanged.
  // ox / oz of the new cells go on the -X / -Z sides, so the old ground moves 2 units a cell toward +X / +Z and everything placed must
  // move with it. The game ignores the header's own origin (+0x00, +0x08) in places, so that stays 0.
  function hmpResize(orig, w, h, ox = 0, oz = 0)
  {
    const dv = viewOf(orig);
    const ow = dv.getUint16(0x24);
    const oh = dv.getUint16(0x26);

    if (w < ow + ox || h < oh + oz || ox < 0 || oz < 0)
      throw new Error('A map can only grow');

    const light = dv.getUint32(0x20);
    const tileOff = dv.getUint32(0x1C);
    const count = dv.getUint16(0x18);
    const newLight = (0x28 + w * h * 2 + 3) & ~3;
    const newTiles = newLight + tileOff - light;
    const out = new Uint8Array((newTiles + count * 0x1E + 3) & ~3);
    const o = new DataView(out.buffer);

    out.set(orig.subarray(0, 0x28));
    out.set(orig.subarray(light, tileOff), newLight);
    out.set(orig.subarray(tileOff, tileOff + count * 0x1E), newTiles);
    o.setUint32(0x1C, newTiles);
    o.setUint32(0x20, newLight);
    o.setUint16(0x24, w);
    o.setUint16(0x26, h);

    const clampTo = (v, lo, n) => Math.min(Math.max(v - lo, 0), n - 1);

    for (let ty = 0; ty < h; ty++)
      for (let tx = 0; tx < w; tx++)
        o.setUint16(0x28 + (ty * w + tx) * 2, dv.getUint16(0x28 + (clampTo(ty, oz, oh) * ow + clampTo(tx, ox, ow)) * 2));

    // Repeated edge cells don't meet their copies, so the new area takes the old edge's vertex heights instead.
    const grid = hmpGrid(parseHMP(o));
    const [X0, Z0, X1, Z1] = [ox * 4, oz * 4, (ox + ow) * 4, (oz + oh) * 4];

    for (let Y = 0; Y < grid.H; Y++)
      for (let X = 0; X < grid.W; X++)
        if (X < X0 || X > X1 || Y < Z0 || Y > Z1)
          grid.hts[Y * grid.W + X] = grid.hts[Math.min(Math.max(Y, Z0), Z1) * grid.W + Math.min(Math.max(X, X0), X1)];

    return writeHMP(out, grid);
  }

  // Moves the HMP's point lights by (dx, dz) world units. Lighting block (+0x20): count, shadow and world colours, then 0x20-byte lights
  // from +0x0C: RGB floats, a word (0 on the sun), XYZ (the sun's direction, else its world position), radius.
  function hmpShiftLights(bytes, dx, dz)
  {
    const out = bytes.slice();
    const o = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const L = o.getUint32(0x20);
    const n = o.getUint32(L);

    for (let k = 0; k < n; k++)
    {
      const p = L + 0x0C + k * 0x20;

      if (!o.getUint32(p + 0x0C) || p + 0x20 > o.getUint32(0x1C))
        continue;

      o.setFloat32(p + 0x10, o.getFloat32(p + 0x10) + dx);
      o.setFloat32(p + 0x18, o.getFloat32(p + 0x18) + dz);
    }

    return out;
  }

  // The level's sun (the first light of the HMP lighting block): dir the way its light travels, game Y-down (y > 0 shines down), and its
  // colour as 0-255 floats. world is the lit-ground colour (bytes) the terrain shading scales by N.L.
  function hmpSetSun(bytes, { dir, color, world })
  {
    const o = viewOf(bytes);
    const L = o.getUint32(0x20);

    color.forEach((v, k) => o.setFloat32(L + 0x0C + k * 4, v));
    dir.forEach((v, k) => o.setFloat32(L + 0x1C + k * 4, v));
    world.forEach((v, k) => o.setUint8(L + 8 + k, Math.max(0, Math.min(255, Math.round(v)))));
  }

  // ---- Terrain textures: lv_X_TEX maps a tile's texmap id to an entry in the shared data/level/tex bank ----

  function parseTexTable(dv)
  {
    const ids = [];

    for (let o = 0; o + 4 <= dv.byteLength && dv.getUint16(o) !== 0xFFFF; o += 4)
      ids.push(dv.getUint16(o));

    return ids;
  }

  // Bank entries are 2080 bytes: 64x64 CI4 then a 16-entry RGBA5551 palette. Rows are stored TMEM-style (odd rows have 4-byte words swapped).
  function decodeTerrainTex(dv, index) {
    const base = index * 2080;
    const out = new Uint8Array(64 * 64 * 4);

    for (let i = 0; i < 4096; i++)
    {
      const src = (i >> 6) & 1 ? i ^ 8 : i;
      const byte = dv.getUint8(base + (src >> 1));
      const v = dv.getUint16(base + 2048 + (src & 1 ? byte & 15 : byte >> 4) * 2);

      out.set([c5((v >> 11) & 31), c5((v >> 6) & 31), c5((v >> 1) & 31), v & 1 ? 255 : 0], i * 4);
    }

    return out;
  }

  const TERRAIN_TEX_BYTES = 2080;

  // The inverse of decodeTerrainTex: up to 16 colours by median cut over RGB555 (alpha is ignored), nearest-colour indices, TMEM-swizzled rows.
  function encodeTerrainTex(rgba)
  {
    const counts = new Map();

    for (let i = 0; i < 4096; i++)
    {
      const k = ((rgba[i * 4] >> 3) << 10) | ((rgba[i * 4 + 1] >> 3) << 5) | (rgba[i * 4 + 2] >> 3);

      counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    const chan = (k, ch) => (k >> (10 - ch * 5)) & 31;
    const boxes = [[...counts.keys()]];

    const spread = (box) => {
      let best = { ch: 0, range: -1 };

      for (let ch = 0; ch < 3; ch++)
      {
        const vals = box.map((k) => chan(k, ch));
        const range = Math.max(...vals) - Math.min(...vals);

        if (range > best.range)
          best = { ch, range };
      }

      return best;
    };

    while (boxes.length < 16)
    {
      let pick = -1;
      let score = 0;

      boxes.forEach((box, i) => {
        const s = spread(box).range * box.reduce((n, k) => n + counts.get(k), 0);

        if (box.length > 1 && s > score) {
          pick = i;
          score = s;
        }
      });

      if (pick < 0)
        break;

      const box = boxes[pick];
      const { ch } = spread(box);

      box.sort((a, b) => chan(a, ch) - chan(b, ch));

      const total = box.reduce((n, k) => n + counts.get(k), 0);
      let acc = 0;
      let cut = 1;

      for (; cut < box.length - 1; cut++)
      {
        acc += counts.get(box[cut - 1]);

        if (acc * 2 >= total)
          break;
      }

      boxes.splice(pick, 1, box.slice(0, cut), box.slice(cut));
    }

    const palette = boxes.map((box) => {
      const total = box.reduce((n, k) => n + counts.get(k), 0);

      return [0, 1, 2].map((ch) => Math.round(box.reduce((s, k) => s + chan(k, ch) * counts.get(k), 0) / total));
    });

    const out = new Uint8Array(TERRAIN_TEX_BYTES);
    const dv = new DataView(out.buffer);

    palette.forEach(([r, g, b], i) => dv.setUint16(2048 + i * 2, (r << 11) | (g << 6) | (b << 1) | 1));

    const rgb = palette.map((p) => p.map(c5));

    for (let i = 0; i < 4096; i++)
    {
      let best = 0;
      let bestD = Infinity;

      for (let p = 0; p < rgb.length; p++)
      {
        const d = (rgb[p][0] - rgba[i * 4]) ** 2 + (rgb[p][1] - rgba[i * 4 + 1]) ** 2 + (rgb[p][2] - rgba[i * 4 + 2]) ** 2;

        if (d < bestD) {
          best = p;
          bestD = d;
        }
      }

      const src = (i >> 6) & 1 ? i ^ 8 : i;

      out[src >> 1] |= src & 1 ? best : best << 4;
    }

    return out;
  }

  // Painted cells live in a per-level file of bank-layout entries; a _TEX bank field 0x2000 + i is its entry i. The game itself uses the top
  // two bits (0x8000 + id borrows another id's texture, 0x4000 is set while loaded), so painted fields keep them clear.
  const PAINT_MARK = 0x2000;
  const paintPath = (dir) => dir + '_PAINT';
  const isPainted = (bankField) => (bankField & 0xE000) === PAINT_MARK;

  const terrainTexRGBA = (bank, paint, bankField) => (isPainted(bankField) ? decodeTerrainTex(paint, bankField & 0x1FFF) : decodeTerrainTex(bank, bankField));

  // Bakes cells (Map cell -> 64x64 RGBA) into the level: a result that decodes like one of the level's textures reuses it, else a new paint
  // entry and a new plain _TEX id inserted at the HMP's plain count (+0x1A), ahead of the animated blocks. Inputs are left as they were on error.
  function paintApply({ hmp, tex, paint, grid, bank, cells })
  {
    const hv = viewOf(hmp);
    const tv = viewOf(tex);
    const plain = hv.getUint16(0x1A);
    const pv = new DataView(paint.buffer, paint.byteOffset, paint.byteLength);
    const paintCount = paint.length / TERRAIN_TEX_BYTES;
    const keyOf = (rgba) => crc32(rgba) + ':' + rgba.length;
    const idOf = new Map();

    for (let id = 0; id < plain; id++)
    {
      const f = tv.getUint16(id * 4);

      if (isPainted(f) ? (f & 0x1FFF) < paintCount : f < PAINT_MARK && (f + 1) * TERRAIN_TEX_BYTES <= bank.byteLength)
      {
        const key = keyOf(terrainTexRGBA(bank, pv, f));

        if (!idOf.has(key))
          idOf.set(key, id);
      }
    }

    // Cells whose texture the level already has take it; the rest wait (NEW) until the painted ids nothing uses any more are known.
    const NEW = 0xFFFF;
    const added = [];
    const recycled = [];
    const ids = grid.tex.slice();
    const pending = [];

    for (const [cell, rgba] of cells)
    {
      const enc = encodeTerrainTex(rgba);
      const key = keyOf(decodeTerrainTex(new DataView(enc.buffer), 0));

      ids[cell] = idOf.get(key) ?? NEW;
      pending.push([cell, key, enc]);
    }

    const used = new Set(ids);
    const free = [];

    for (let id = 0; id < plain; id++)
    {
      const f = tv.getUint16(id * 4);

      if (isPainted(f) && (f & 0x1FFF) < paintCount && !used.has(id))
        free.push(id);
    }

    for (const [cell, key, enc] of pending)
    {
      if (ids[cell] !== NEW)
        continue;

      if (!idOf.has(key) && free.length) {
        const id = free.shift();

        recycled.push([tv.getUint16(id * 4) & 0x1FFF, enc]);
        idOf.set(key, id);
      } else if (!idOf.has(key))
      {
        if (paintCount + added.length >= PAINT_MARK)
          throw new Error(`This level holds ${PAINT_MARK} painted textures`);

        idOf.set(key, plain + added.length);
        added.push(enc);
      }

      ids[cell] = idOf.get(key);
    }

    const outTex = new Uint8Array(tex.length + added.length * 4);
    const ov = new DataView(outTex.buffer);

    outTex.set(tex.subarray(0, plain * 4));
    added.forEach((_, i) => ov.setUint16((plain + i) * 4, PAINT_MARK | (paintCount + i)));
    outTex.set(tex.subarray(plain * 4), (plain + added.length) * 4);

    const outPaint = new Uint8Array(paint.length + added.length * TERRAIN_TEX_BYTES);

    outPaint.set(paint);
    recycled.forEach(([i, e]) => outPaint.set(e, i * TERRAIN_TEX_BYTES));
    added.forEach((e, i) => outPaint.set(e, paint.length + i * TERRAIN_TEX_BYTES));

    const outHmp = writeHMP(hmp, { ...grid, tex: ids });

    new DataView(outHmp.buffer).setUint16(0x1A, plain + added.length);
    grid.tex.set(ids);

    return { hmp: outHmp, tex: outTex, paint: outPaint };
  }

  // The ground's height at (wx, wz) in game units, bilinear between grid points (half a unit apart). Up is -y, as in the DAT.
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

  // Unit kinds that fly: TIE fighter, interceptor, bomber and (D), the shuttles, the heavy raptor shuttle, the Boss hut (Moff Seerdon's
  // shuttle), the rebel transport, the probe droid, the World Devastator and the scripted ships (0x21: yachts, cruise ships, the Blockade
  // Runner, transports).
  const FLYING_UNITS = new Set([0x0C, 0x12, 0x13, 0x29, 0x24, 0x2C, 0x4D, 0x48, 0x2B, 0x0E, 0x37, 0x21]);

  // Scenery models that hang in the air, placed at the flying height too: Taloraan's buoy, platform and cloud city.
  const FLYING_PROPS = new Set(['b_twp_hi', 'b_trp_hi', 'b_tsp_hi']);

  // The one scripted ship that is not a ship: the homestead's treadwell droid drives on the ground.
  const GROUND_PROPS = new Set(['b_dr1_lo']);

  // Whether a scenery record is placed in the air: its model hangs there, or it is a flying kind that is not a ground model.
  const propFlies = (model, kind) => FLYING_PROPS.has(model) || (FLYING_UNITS.has(kind) && !GROUND_PROPS.has(model));

  // A level's typical flying height, from its stock flight paths: the median over the paths that fly (a median above 1 unit, so ground
  // units' paths are left out) of their points' height above the ground under them; 4 when it has none. sky: the ground is far below
  // the player start (Battle Above Taloraan), so heights count from the start's height instead.
  function flyerHeight(items, g, scale)
  {
    const start = items.find((x) => x.type === 0 && x.sub === 1);
    const mean = (g.hts.reduce((a, b) => a + b, 0) / g.hts.length) * scale;
    const sky = !!start && mean - start.pos[1] > 50;
    const ground = (x, z) => (sky ? start.pos[1] : groundAt(g.hts, g, scale, x, z));
    const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];

    const flying = items.filter((x) => x.type === 3 && x.sub === 3 && x.points?.length >= 4)
      .map((p) => median(p.points.slice(1, -1).map((pt) => ground(pt[0], pt[2]) - pt[1])))
      .filter((h) => h > 1);

    return { height: flying.length ? +median(flying).toFixed(1) : 4, sky, ground };
  }

  // A level/tex entry (another level's ground texture) as one of this level's plain _TEX ids, inserted at the HMP's plain count (+0x1A) ahead of
  // the animated blocks no ground cell names; { hmp, tex, id }, the inputs unchanged. An entry the level already has keeps its id.
  function texAdd({ hmp, tex }, bankIndex)
  {
    const plain = viewOf(hmp).getUint16(0x1A);
    const tv = viewOf(tex);

    for (let id = 0; id < plain; id++)
    {
      if (tv.getUint16(id * 4) === bankIndex)
        return { hmp, tex, id };
    }

    const outTex = new Uint8Array(tex.length + 4);
    const outHmp = hmp.slice();

    outTex.set(tex.subarray(0, plain * 4));
    new DataView(outTex.buffer).setUint16(plain * 4, bankIndex);
    outTex.set(tex.subarray(plain * 4), (plain + 1) * 4);
    new DataView(outHmp.buffer).setUint16(0x1A, plain + 1);

    return { hmp: outHmp, tex: outTex, id: plain };
  }

  // One edited asset in an exported mod: a BPS patch of the original, or the whole file when the asset is new (original null).
  const modAssetFile = (path, original, now) => {
    const name = 'assets/' + path.replace(/^data\//, '');

    return original ? { name: name + '.bps', data: encodeBPS(original, now) } : { name, data: now.slice() };
  };

  // The most distinct textures within r cells (a square) of any cell: what the game's texture cache must hold around the camera.
  function paintBudget(keys, w, h, r = 10)
  {
    let best = 0;

    for (let cy = 0; cy < h; cy++)
      for (let cx = 0; cx < w; cx++)
      {
        const seen = new Set();

        for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++)
          for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++)
            seen.add(keys[y * w + x]);

        best = Math.max(best, seen.size);
      }

    return best;
  }

  Object.assign(L, {
    hmpGrid, writeHMP, hmpResize, hmpShiftLights, hmpSetSun, parseTexTable, decodeTerrainTex, TERRAIN_TEX_BYTES, encodeTerrainTex, PAINT_MARK,
    paintPath, terrainTexRGBA, paintApply, groundAt, FLYING_UNITS, propFlies, flyerHeight, texAdd, modAssetFile, paintBudget
  });
};
