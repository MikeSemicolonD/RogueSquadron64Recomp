// node tools/web/rs64-explorer/tests/test_modexport.mjs <rom.z64>   (US v1.0 ROM)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
createRequire(import.meta.url)('../rs64assets.js');
const { RS64 } = globalThis;
const romPath = process.argv[2];
assert.ok(romPath, 'usage: test_modexport.mjs <rom.z64>');
const buf = readFileSync(romPath);
const rom = RS64.openRom(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
let failed = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(() => console.log('ok  ', name), (e) => { failed++; console.log('FAIL', name, e.message); });

// Same rules as librecomp's recomp::patcher::patch_rom (src/patcher.cpp), plus the checksums it skips.
function applyBPS(src, patch)
{
  let p = 4;

  const num = () => {
    let data = 0;
    let shift = 1;

    for (;;) {
      const x = patch[p++];

      data += (x & 0x7f) * shift;

      if (x & 0x80)
        return data;

      shift *= 128;
      data += shift;
    }
  };

  assert.equal(String.fromCharCode(...patch.subarray(0, 4)), 'BPS1');

  const srcSize = num();
  const dstSize = num();
  const meta = num();

  p += meta;
  assert.equal(srcSize, src.length);

  const out = [];
  let srcOff = 0;

  while (p < patch.length - 12) {
    const a = num();
    const len = Math.floor(a / 4) + 1;
    const type = a % 4;

    if (type === 0)
      for (let k = 0; k < len; k++)
        out.push(src[out.length]);
    else if (type === 1)
      for (let k = 0; k < len; k++)
        out.push(patch[p++]);
    else if (type === 2)
    {
      const raw = num();

      srcOff += (raw & 1 ? -1 : 1) * Math.floor(raw / 2);
      assert.ok(srcOff >= 0 && srcOff + len <= src.length, 'SourceCopy out of range');

      for (let k = 0; k < len; k++)
        out.push(src[srcOff++]);
    }
    else
      throw new Error('TargetCopy is not written by encodeBPS');
  }

  const u32 = (o) => (patch[o] | (patch[o + 1] << 8) | (patch[o + 2] << 16) | (patch[o + 3] << 24)) >>> 0;
  const dst = Uint8Array.from(out);

  assert.equal(dst.length, dstSize);
  assert.equal(u32(patch.length - 12), RS64.crc32(src));
  assert.equal(u32(patch.length - 8), RS64.crc32(dst));
  assert.equal(u32(patch.length - 4), RS64.crc32(patch.subarray(0, patch.length - 4)));

  return dst;
}

await check('crc32 matches the zip/BPS polynomial', () => assert.equal(RS64.crc32(new TextEncoder().encode('123456789')), 0xCBF43926));

await check('BPS round-trips edits, growth and shrink', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;

  for (let n = 0; n < 50; n++)
  {
    const src = Uint8Array.from({ length: 1 + Math.floor(rnd() * 3000) }, () => rnd() * 256);
    const dst = Uint8Array.from({ length: Math.max(1, src.length + Math.floor((rnd() - 0.5) * 200)) }, (_, i) => (i < src.length && rnd() < 0.9 ? src[i] : rnd() * 256));

    assert.deepEqual(applyBPS(src, RS64.encodeBPS(src, dst)), dst);
  }
});

await check('BPS of an unchanged asset is tiny', () => {
  const src = new Uint8Array(100000).fill(3);

  assert.ok(RS64.encodeBPS(src, src).length < 32);
});

await check('zipStore writes a well-formed archive', () => {
  const z = RS64.zipStore([{ name: 'a/mod.json', data: new TextEncoder().encode('{}') }, { name: 'a/assets/x.bps', data: new Uint8Array([1, 2, 3]) }]);
  const dv = new DataView(z.buffer);

  assert.equal(dv.getUint32(0, true), 0x04034b50);

  const end = z.length - 22;

  assert.equal(dv.getUint32(end, true), 0x06054b50);
  assert.equal(dv.getUint16(end + 10, true), 2);
  assert.equal(dv.getUint32(dv.getUint32(end + 16, true), true), 0x02014b50);
});

// Every writable texture re-encoded from its own decoded pixels must decode back the same (CI only when the image fits its palette).
const bytesOf = (dv) => new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));

for (const path of ['data/pl_crafts/xwing_HMT', 'data/pl_crafts/falcon_HMT', 'data/frontend/factor/factor_HMT', 'data/frontend/hangar/hangar_HMT'])
{
  await check(`${path} textures survive encode/decode`, async () => {
    const bytes = bytesOf(await rom.read(path));
    const before = RS64.parseHMT(new DataView(bytes.buffer));
    let written = 0;

    for (const t of before.textures)
    {
      if (!t.rgba || t.type > 5)
        continue;

      try { RS64.encodeTexture(bytes, t, t.rgba, before.textures); } catch { continue; }
      written++;
    }

    const after = RS64.parseHMT(new DataView(bytes.buffer));

    before.textures.forEach((t, i) => {
      if (!t.rgba)
        return;

      const a = t.rgba;
      const b = after.textures[i].rgba;
      let worst = 0;

      for (let k = 0; k < t.w * t.rows * 4; k += 4)
        if (a[k + 3] >= 128)
          for (let c = 0; c < 3; c++)
            worst = Math.max(worst, Math.abs(a[k + c] - b[k + c]));

      assert.ok(worst <= 8, `${t.name}: channel error ${worst}`);
    });

    assert.ok(written > 0);
  });
}

await check('moving a level item rewrites only its floats and round-trips through BPS', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_1/dat'));
  const bytes = orig.slice();
  const dv = new DataView(bytes.buffer);
  const before = RS64.parseDAT(new DataView(orig.buffer));
  const it = before.items.find((x) => x.type === 0 && x.model);

  dv.setFloat32(it.offset + 0x10, it.pos[0] + 12.5);
  dv.setFloat32(it.offset + 0x20, 45);

  const after = RS64.parseDAT(new DataView(bytes.buffer));
  const moved = after.items.find((x) => x.offset === it.offset);

  assert.equal(moved.pos[0], Math.fround(it.pos[0] + 12.5));
  assert.equal(moved.rot[1], 45);
  assert.equal(after.items.length, before.items.length);
  assert.deepEqual(applyBPS(orig, RS64.encodeBPS(orig, bytes)), bytes);
});

const musicPairs = async (dir) => {
  const dat = RS64.parseDAT(await rom.read(dir + '/dat'));
  const zones = dat.items.filter((x) => x.type === 6);

  return zones.filter((z) => z.sub === 0x10 && zones[z.zoneLinks?.[0]]?.sub === 0x39).map((region) => [region, zones[region.zoneLinks[0]]]);
};

await check('every stock music region rebuilds exactly from its exit margin and side offsets', async () => {
  let pairs = 0;

  for (const p of [...rom.assets.keys()].filter((k) => /^data\/level\/lv_.\/dat$/.test(k)))
  {
    const dir = p.replace(/\/dat$/, '');
    const hmp = RS64.parseHMP(await rom.read(dir + '/hmp'));

    for (const [region, trigger] of await musicPairs(dir))
    {
      const margin = RS64.musicMargin(region, trigger, hmp.w * 2, hmp.h * 2);
      const offsets = RS64.musicGaps(region, trigger).map((g) => g - margin);
      const box = RS64.musicRegionBox(region, trigger, offsets.map((o) => margin + o));

      [0, 2].forEach((a) => {
        assert.ok(Math.abs(box.pos[a] - region.pos[a]) < 1e-3, `${region.name} position`);
        assert.ok(Math.abs(box.size[a] - region.size[a]) < 1e-3, `${region.name} size`);
      });

      assert.ok(RS64.musicGaps(region, trigger).every((g) => g >= 0), `${region.name}: trigger outside its region`);
      pairs++;
    }
  }

  assert.equal(pairs, 35);
});

await check('music region settings read from every stock level and edit only the named fields', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_3/dat'));
  const city = RS64.parseDAT(new DataView(orig.buffer)).items.find((x) => x.name === 'MUSICRNG_City1');

  assert.equal(city.music.enter, 1);
  assert.equal(city.music.whenFlag, 110);
  assert.equal(city.music.whenValue, 1);
  assert.equal(city.music.linger, 8);

  const out = RS64.musicZoneEdit(orig, city, { linger: 2.5, whenThreshold: -3, action: 7 });
  const back = RS64.parseDAT(new DataView(out.buffer)).items.find((x) => x.name === 'MUSICRNG_City1');

  assert.deepEqual(back.music, { ...city.music, linger: 2.5, whenThreshold: -3, action: 7 });
  assert.equal(out.length, orig.length);
  assert.equal(orig.filter((v, i) => v !== out[i]).length <= 8, true, 'only the edited fields change');

  for (const p of [...rom.assets.keys()].filter((k) => /^data\/level\/lv_.\/dat$/.test(k)))
    for (const z of RS64.parseDAT(await rom.read(p)).items.filter((x) => x.type === 6 && x.sub === 0x10))
      assert.ok(z.music, `${p} ${z.name}`);

  const { flags, counters } = RS64.musicConditionSources(await rom.read('data/level/lv_0/dat'));

  assert.ok(flags.size + counters.size > 0);
});

await check('a new music region gets its own linked trigger, stretched past a near map edge', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/dat'));
  const [[source, trigger]] = await musicPairs('data/level/lv_0');
  const rec = (it) => orig.slice(it.offset, it.offset + new DataView(orig.buffer).getUint32(it.offset + 8));
  const before = RS64.parseDAT(new DataView(orig.buffer)).items.length;
  const added = RS64.datAddItem(orig, 6, rec(source));
  const region = RS64.parseDAT(new DataView(added.buffer)).items.filter((x) => x.type === 6).at(-1);

  region.pos = [110, region.pos[1], 20];
  region.size = [35, region.size[1], 30];

  const out = RS64.musicAddTrigger(added, region, rec(trigger), 5, 144, 144);
  const dat = RS64.parseDAT(new DataView(out.buffer));
  const zones = dat.items.filter((x) => x.type === 6);
  const newRegion = zones[zones.length - 2];
  const newTrigger = zones[zones.length - 1];

  assert.equal(dat.items.length, before + 2);
  assert.deepEqual(newRegion.zoneLinks, [zones.length - 1]);
  assert.equal(newTrigger.sub, 0x39);
  assert.deepEqual(newTrigger.pos.filter((_, a) => a !== 1), [115, 25]);
  assert.deepEqual(RS64.musicGaps(newRegion, newTrigger).slice(0, 1), [5]);
  assert.equal(newRegion.pos[0] + newRegion.size[0], 149, 'the +X side reaches past the map');
});

const levels = [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/hmp$/.test(p));

await check(`terrain grid round-trips through writeHMP on all ${levels.length} levels`, async () => {
  for (const p of levels)
  {
    const orig = bytesOf(await rom.read(p));
    const hmp = RS64.parseHMP(new DataView(orig.buffer));
    const out = RS64.writeHMP(orig, RS64.hmpGrid(hmp));
    const again = RS64.parseHMP(new DataView(out.buffer));
    const a = RS64.hmpGrid(hmp);
    const b = RS64.hmpGrid(again);

    assert.deepEqual(b.hts, a.hts, p);
    assert.deepEqual(b.tex, a.tex, p);
    assert.deepEqual(again.light, hmp.light, p);

    // Unedited terrain writes back byte for byte. Exceptions: lv_j and lv_k (unused extra levels) store tiles whose shared edges
    // disagree, which the grid snaps together; lv_4 stores one tile twice and its cells are pointed at the first copy.
    if (!/lv_[4jk]\//.test(p))
      assert.deepEqual(out, orig, p);
  }
});

await check('a small terrain edit makes a small patch (no original tile data)', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/hmp'));
  const grid = RS64.hmpGrid(RS64.parseHMP(new DataView(orig.buffer)));

  for (let y = 40; y < 52; y++)
    for (let x = 40; x < 52; x++)
      grid.hts[y * grid.W + x] -= 20;

  const bps = RS64.encodeBPS(orig, RS64.writeHMP(orig, grid));

  assert.ok(bps.length < 2000, `patch is ${bps.length} bytes`);
});

await check('a terrain edit that would run out of tiles drops the tiles nothing uses', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/hmp'));
  const count = (b) => new DataView(b.buffer).getUint16(0x18);

  const noise = (bytes, seed) => {
    const grid = RS64.hmpGrid(RS64.parseHMP(new DataView(bytes.buffer)));
    let s = seed;

    for (let i = 0; i < grid.hts.length; i++)
      grid.hts[i] = ((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) % 200) - 100;

    return grid;
  };

  // Noise makes every cell a new tile: appended to the stock ones it would pass the limit, so the stock tiles (now unused) go.
  const grid = noise(orig, 1);
  const cells = grid.w * grid.h;
  const cur = RS64.writeHMP(orig, grid);

  assert.ok(count(orig) + cells > 0x1FFF, 'the test edit would not fit by appending');
  assert.equal(count(cur), cells);

  const back = RS64.hmpGrid(RS64.parseHMP(new DataView(cur.buffer)));

  for (let i = 0; i < grid.hts.length; i++)
    assert.equal(back.hts[i], grid.hts[i]);

  assert.deepEqual(back.tex, grid.tex);
});

await check('a raised hill keeps tile edges shared and re-tiles under the index limit', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/hmp'));
  const grid = RS64.hmpGrid(RS64.parseHMP(new DataView(orig.buffer)));

  for (let y = 0; y < grid.H; y++)
    for (let x = 0; x < grid.W; x++) {
      const d = Math.hypot(x - 100, y - 100);

      if (d < 30)
        grid.hts[y * grid.W + x] -= 60 * (1 - d / 30);
    }

  const out = RS64.writeHMP(orig, grid);
  const hmp = RS64.parseHMP(new DataView(out.buffer));
  const dv = new DataView(out.buffer);
  const back = RS64.hmpGrid(hmp);

  for (let i = 0; i < grid.hts.length; i++)
    assert.equal(back.hts[i], Math.max(-128, Math.min(127, Math.round(grid.hts[i]))) || 0);

  for (let i = 0; i < hmp.tiles.length; i++) {
    const p = dv.getUint32(0x1C) + i * 0x1E;

    assert.equal(dv.getInt8(p + 3), Math.min(...hmp.tiles[i].hts));
    assert.equal(dv.getInt8(p + 4), Math.max(...hmp.tiles[i].hts));
  }

  assert.ok(hmp.tiles.length < 0x1FFF);
});

// The game finds items by name only through the DAT's name map (getLevelDatItemByName 0x80047B48).
const lookupAll = (bytes) => {
  const items = RS64.parseDAT(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).items;

  for (const it of items.filter((x) => x.name))
  {
    const hit = RS64.datLookup(bytes, it.name);
    const first = items.find((x) => x.name === it.name);

    assert.deepEqual(hit, { type: first.type, index: first.index }, it.name);
  }
};

await check('the name map rebuilds every stock level byte for byte', async () => {
  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)))
  {
    const orig = bytesOf(await rom.read(p));

    assert.deepEqual(RS64.datRebuildNameMap(orig), orig, p);
    lookupAll(orig);
  }
});

await check('added, removed and replaced items stay findable by name', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_3/dat'));
  const dv = new DataView(orig.buffer);
  const it = RS64.parseDAT(dv).items.find((x) => x.name === 'TIE_Attack_Madine_1');
  const rec = orig.slice(it.offset, it.offset + dv.getUint32(it.offset + 8));
  const rv = new DataView(rec.buffer);
  const no = rv.getUint32(0x0C);
  const name = 'Brand_New_TIE_X';
  const renamed = new Uint8Array(no + name.length + 1 + 3 & ~3);

  renamed.set(rec.subarray(0, no));
  renamed.set(new TextEncoder().encode(name), no);
  new DataView(renamed.buffer).setUint32(8, renamed.length);
  new DataView(renamed.buffer).setUint32(0x8C, 0);

  const added = RS64.datAddItem(orig, 0, renamed);
  const count0 = RS64.parseDAT(new DataView(added.buffer)).items.filter((x) => x.type === 0).length;

  assert.deepEqual(RS64.datLookup(added, name), { type: 0, index: count0 - 1 });
  assert.equal(RS64.datLookup(orig, name), null);
  lookupAll(added);

  const removed = RS64.datRemoveItem(added, 0, 0);

  assert.deepEqual(RS64.datLookup(removed, name), { type: 0, index: count0 - 2 });
  lookupAll(removed);

  // The game indexes a type's table with the record's own +0x04 (a trigger's activators), so it must follow every add and remove.
  for (const bytes of [added, removed])
  {
    const v = new DataView(bytes.buffer);

    for (const x of RS64.parseDAT(v).items)
      assert.equal(v.getUint16(x.offset + 4), x.index, `${x.name ?? 'item'} (type ${x.type}) keeps its index at +0x04`);
  }

  const grown = RS64.waveSet(removed, RS64.parseDAT(new DataView(removed.buffer)).items.find((x) => x.name === 'TIE_Attack_Madine_2'), { path: 'A_Longer_Path_Name_Than_Before_X' });

  lookupAll(grown);
});

// Every item of every type must parse the same after an add or remove, apart from the one added or removed.
const strip = (it) => { const { offset, index, ...rest } = it; return JSON.stringify(rest); };
const datLevels = [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p));

await check(`duplicating and deleting objects keeps every other item intact (${datLevels.length} levels)`, async () => {
  for (const p of datLevels)
  {
    const orig = bytesOf(await rom.read(p));
    const before = RS64.parseDAT(new DataView(orig.buffer)).items;
    const objs = before.filter((x) => x.type === 0);

    if (!objs.length)
      continue;

    const src = objs[Math.floor(objs.length / 2)];
    const size = new DataView(orig.buffer).getUint32(src.offset + 8);
    const added = RS64.datAddItem(orig, 0, orig.slice(src.offset, src.offset + size));
    const a = RS64.parseDAT(new DataView(added.buffer)).items;

    assert.equal(a.length, before.length + 1, p);

    const newOne = a.filter((x) => x.type === 0).at(-1);

    assert.equal(strip(newOne), strip(src), p);
    assert.deepEqual(a.filter((x) => x !== newOne).map(strip), before.map(strip), p);

    const removed = RS64.datRemoveItem(orig, 0, src.index);
    const r = RS64.parseDAT(new DataView(removed.buffer)).items;

    assert.deepEqual(r.map(strip), before.filter((x) => x !== src).map(strip), p);

    // The shifted sections and the copied record come from the original (SourceCopy); only the rewritten offset list is new data.
    assert.deepEqual(applyBPS(orig, RS64.encodeBPS(orig, added)), added, p);
    assert.deepEqual(applyBPS(orig, RS64.encodeBPS(orig, removed)), removed, p);

    // The name map changes too: a delete shifts later indices, an add shifts the later bucket offsets (0x400 list).
    assert.ok(RS64.encodeBPS(orig, removed).length < 300 + objs.length * 5 + before.length * 8, `${p} delete patch ${RS64.encodeBPS(orig, removed).length} bytes`);
    assert.ok(RS64.encodeBPS(orig, added).length < 300 + objs.length * 5 + 0x400, `${p} duplicate patch ${RS64.encodeBPS(orig, added).length} bytes`);

    // The name map (block at 0x40) moves with the sections and lists the copy too.
    lookupAll(added);
    lookupAll(removed);
  }
});

await check('new part geometry reads back through the explorer parser', async () => {
  const orig = bytesOf(await rom.read('data/pl_crafts/xwing_HOB'));
  const hob = RS64.parseHOB(new DataView(orig.buffer));
  const part = hob.objects[0].lods[0].flat().find((p) => p.verts.length === 144 * 3);

  const geo = {
    verts: [[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, -50], [50, 50, 200]],
    faces: [
      { idx: [0, 1, 2, 3], mat: 3, colors: [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffffffff], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]] },
      { idx: [0, 1, 4], mat: 5, colors: [0x112233ff, 0x445566ff, 0x778899ff], uvs: null },
    ],
  };

  const out = RS64.hobSetPartGeometry(orig, part.offset, geo);

  assert.deepEqual(out.subarray(0, orig.length).filter((_, i) => i < part.offset - 4 || i >= part.offset + 0x28), orig.filter((_, i) => i < part.offset - 4 || i >= part.offset + 0x28));

  const back = RS64.parseHOB(new DataView(out.buffer)).objects[0].lods[0].flat().find((p) => p.offset === part.offset);

  assert.deepEqual([...back.verts], geo.verts.flat());
  assert.equal(back.faces.length, 2);
  assert.deepEqual(back.faces[0].idx, [0, 1, 2, 3]);
  assert.deepEqual(back.faces[0].colors, [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffffffff]);
  assert.deepEqual(back.faces[0].uvs, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.equal(back.faces[0].mat, 3);
  assert.deepEqual(back.faces[1].idx, [0, 1, 4]);
  assert.equal(back.faces[1].uvs, null);

  const dv = new DataView(out.buffer);

  assert.equal(dv.getUint32(part.offset - 4), out.length);
});

// The A-wing's own triangles in display space (HOB (x, y, z) shows as (x, -y, -z)), as a glTF export of it would hold them.
async function craftTris(path) {
  const h = RS64.parseHOB(await rom.read(path));
  const tris = [];

  for (const list of h.objects[0].lods[0])
    for (const p of list)
      for (const f of p.faces)
      {
        const v = (i) => [p.verts[f.idx[i] * 3], -p.verts[f.idx[i] * 3 + 1], -p.verts[f.idx[i] * 3 + 2]];
        const c = (i) => (f.colors ? f.colors[i] ?? f.colors[0] : 0xffffffff);

        for (const [a, b, d] of f.idx.length === 4 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 2]])
          tris.push({ p: [v(a), v(b), v(d)], uv: [[0.5, 0.5], [0.5, 0.5], [0.5, 0.5]], rgba: [c(a), c(b), c(d)], node: '' });
      }

  return tris;
}

await check('importing a model into a craft fills its body, empties the other unnamed parts and keeps named ones', async () => {
  const orig = bytesOf(await rom.read('data/pl_crafts/xwing_HOB'));
  const hob = RS64.parseHOB(new DataView(orig.buffer));
  const hmt = RS64.parseHMT(await rom.read('data/pl_crafts/xwing_HMT'));
  const slots = RS64.craftImportSlots(hob, hmt);
  const pick = slots[0];

  assert.ok(slots.length >= 4 && pick.tex.w * pick.tex.h >= 64 * 32, 'several slots, the first a big one');
  assert.equal(new Set(slots.map((s) => s.tex)).size, slots.length, 'one slot per texture');

  for (let i = 1; i < slots.length; i++)
    assert.ok(slots[i - 1].tex.w * slots[i - 1].tex.h >= slots[i].tex.w * slots[i].tex.h);

  const namedTex = new Set(hob.objects[0].lods[0].flat().filter((p) => p.name).flatMap((p) => p.faces.map((f) => hmt.materials[f.mat].tex)));

  assert.ok(slots.every((s) => !namedTex.has(hmt.materials[s.mat].tex)), 'no slot drawn by an engine, glow or canopy part');

  const tris = await craftTris('data/pl_crafts/awing_HOB');

  tris.forEach((t, i) => {
    if (i % 2)
      t.mat = slots[1].mat;
  });

  const out = RS64.hobImportCraft(orig, hob, tris, { mat: pick.mat, plusZ: false });
  const back = RS64.parseHOB(new DataView(out.buffer)).objects[0].lods[0];
  const parts = back.flat();
  const body = back[0].find((p) => !p.name);

  const triCount = (faces) => faces.reduce((s, f) => s + f.idx.length - 2, 0);

  assert.equal(triCount(body.faces), tris.length);

  for (const m of [pick.mat, slots[1].mat])
    assert.equal(triCount(body.faces.filter((f) => f.mat === m)), tris.filter((t) => (t.mat ?? pick.mat) === m).length);

  // Two triangles sharing an edge become one quad with the same diagonal, unless the UVs split along that edge.
  const square = (uv2) => [
    { p: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], uv: [[0, 0], [1, 0], [1, 1]], rgba: [1, 2, 3], node: '' },
    { p: [[0, 0, 0], [1, 1, 0], [0, 1, 0]], uv: [[0, 0], uv2, [0, 1]], rgba: [1, 3, 4], node: '' }
  ];

  const bodyOf = (bytes) => RS64.parseHOB(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).objects[0].lods[0][0].find((p) => !p.name);
  const merged = bodyOf(RS64.hobImportCraft(orig, hob, square([1, 1]), { mat: pick.mat, plusZ: false }));

  assert.equal(merged.faces.length, 1);
  assert.equal(merged.faces[0].idx.length, 4);
  assert.deepEqual(merged.faces[0].colors, [1, 2, 3, 4]);
  assert.deepEqual([...new Set(merged.faces[0].idx)].length, 4);
  assert.equal(bodyOf(RS64.hobImportCraft(orig, hob, square([0.5, 1]), { mat: pick.mat, plusZ: false })).faces.length, 2);

  // Canopy and exhaust options. A model with the original's exact extent (its plain parts: glow cards, flames and glass aren't
  // imported) is placed 1:1, so markers land where they say.
  const stockParts = hob.objects[0].lods[0].flat();
  const flat = stockParts.filter((p) => !p.name).flatMap((p) => [...p.verts]);
  const low = [0, 1, 2].map((a) => Math.min(...flat.filter((_, i) => i % 3 === a)));
  const high = [0, 1, 2].map((a) => Math.max(...flat.filter((_, i) => i % 3 === a)));
  const toDisplay = ([x, y, z]) => [x, -y, -z];
  const box = [{ p: [toDisplay(low), toDisplay(high), toDisplay([low[0], high[1], low[2]])], uv: [[0, 0], [1, 0], [0, 1]], rgba: [1, 2, 3], node: '' }];
  const edited = (opts) => RS64.parseHOB(new DataView(RS64.hobImportCraft(orig, hob, box, {
    mat: pick.mat,
    plusZ: false,
    ...opts
  }).buffer)).objects[0].lods[0].flat();
  const partsNamed = (list, prefix) => list.filter((p) => p.name?.startsWith(prefix));
  const faceCount = (list, prefix) => partsNamed(list, prefix).reduce((s, p) => s + p.faces.length, 0);

  assert.ok(faceCount(stockParts, 'wnd_') && faceCount(stockParts, 'eng_') && faceCount(stockParts, 'glw_'));
  assert.equal(faceCount(edited({ noGlass: true }), 'wnd_'), 0);
  assert.equal(faceCount(edited({ noGlass: true }), 'eng_'), faceCount(stockParts, 'eng_'));

  const noExhaust = edited({ exhaust: 'none' });

  assert.equal(faceCount(noExhaust, 'eng_') + faceCount(noExhaust, 'glw_'), 0);
  assert.equal(faceCount(noExhaust, 'wnd_'), faceCount(stockParts, 'wnd_'));

  const allColours = (list, prefix) => partsNamed(list, prefix).flatMap((p) => p.faces.flatMap((f) => f.colors ?? []));
  const green = allColours(edited({ exhaust: 0x00FF00 }), 'eng_');
  const stockFlame = allColours(stockParts, 'eng_');

  assert.ok(green.length && green.every((c, i) => (c & 0xFF) === (stockFlame[i] & 0xFF)), 'alpha kept');
  assert.ok(green.every((c) => ((c >>> 24) === ((c >>> 8) & 0xFF)) && (((c >>> 16) & 0xFF) >= (c >>> 24))), 'red and blue at the floor, green above');
  assert.deepEqual(allColours(edited({ exhaust: 0x00FF00 }), 'glw_'), allColours(stockParts, 'glw_'));

  // X-wing: four flames in two parts, a glow behind each. One marker moves one flame and its glow together.
  const centre = (p, vs) => [0, 1, 2].map((a) => vs.reduce((t, v) => t + p.verts[v * 3 + a], 0) / vs.length);
  const glowStock = partsNamed(stockParts, 'glw_')[0];
  const glowVerts = [...new Set(glowStock.faces[0].idx)];
  const glowAt = centre(glowStock, glowVerts);
  const target = [glowAt[0] + 40, glowAt[1] - 100, glowAt[2] + 60];
  const moved = edited({ engines: [toDisplay(target)] });
  const glowMoved = partsNamed(moved, 'glw_')[0];
  const delta = centre(glowMoved, glowVerts).map((c, a) => Math.round(c - glowAt[a]));

  assert.deepEqual(delta, [40, -100, 60]);

  const changedVerts = (a, b) => {
    let n = 0;

    for (let i = 0; i < a.verts.length; i += 3)
      if (a.verts[i] !== b.verts[i] || a.verts[i + 1] !== b.verts[i + 1] || a.verts[i + 2] !== b.verts[i + 2])
        n++;

    return n;
  };

  const flameChanges = partsNamed(stockParts, 'eng_').map((p, i) => changedVerts(p, partsNamed(moved, 'eng_')[i]));
  const glowChanges = partsNamed(stockParts, 'glw_').map((p, i) => changedVerts(p, partsNamed(moved, 'glw_')[i]));

  assert.deepEqual(flameChanges.reduce((a, b) => a + b), 8, 'one flame of 8 vertices moved');
  assert.deepEqual(glowChanges.reduce((a, b) => a + b), 4, 'one glow of 4 vertices moved');

  // Hardpoints (1/256 of vertex units): a trl_ marker takes every contrail point, an eng_ marker every engine glow point.
  const points = (opts, prefix) => RS64.parseHOB(new DataView(RS64.hobImportCraft(orig, hob, box, { mat: pick.mat, plusZ: false, ...opts }).buffer))
    .objects[0].hardpoints.filter((h) => h.name.startsWith(prefix)).flatMap((h) => h.points.map((q) => q.pos.map((c) => Math.round(c * 256))));
  const trailAt = [1000, -200, -3000];

  assert.equal(points({}, 'trl').length, 4);
  assert.ok(points({ trails: [toDisplay(trailAt)] }, 'trl').every((p) => p.join() === trailAt.join()));
  assert.ok(points({ engines: [toDisplay(target)] }, 'glw').every((p) => p.every((c, a) => Math.abs(c - target[a]) <= 1)));
  assert.deepEqual(points({ engines: [toDisplay(target)] }, 'trl'), points({}, 'trl'), 'engines leave contrails alone');

  for (const p of parts)
    if (!p.name && p !== body)
      assert.equal(p.faces.length, 0);

  const before = hob.objects[0].lods[0].flat();

  for (const p of parts)
    if (p.name)
      assert.deepEqual([...p.verts], [...before.find((q) => q.offset === p.offset).verts]);

  // Fitted onto the X-wing: the largest dimension matches the original's plain parts (glow cards and flames reach past them).
  const ext = (list) => {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];

    for (const p of list)
      for (let i = 0; i < p.verts.length; i++) { mn[i % 3] = Math.min(mn[i % 3], p.verts[i]); mx[i % 3] = Math.max(mx[i % 3], p.verts[i]); }

    return Math.max(...mx.map((v, a) => v - mn[a]));
  };

  const plain = before.filter((p) => !p.name);

  assert.ok(Math.abs(ext([body]) - ext(plain)) <= 2, `${ext([body])} vs ${ext(plain)}`);
});

const cuts = [...rom.assets.keys()].filter((p) => /^data\/cuts\/id\d+_/.test(p));

await check(`all ${cuts.length} cutscenes parse into actor trees with well-formed, continuous channels`, async () => {
  assert.equal(cuts.length, 34);

  for (const p of cuts)
  {
    const c = RS64.parseCutscene(await rom.read(p));

    assert.ok(c.frames > 0 && c.length > 0 && Math.abs(c.frames / c.length - c.fps) < 0.5, `${p} timing`);
    c.actors.forEach((a, i) => assert.ok(a.parent === -1 || (a.parent < c.actors.length && a.parent !== i), `${p} actor ${i} parent`));

    const chans = [...(c.camera || []), ...c.actors.flatMap((a) => a.ch || [])];

    for (const k of chans)
    {
      assert.ok(k.length >= 6, `${p} channel has keys`);

      for (let i = 1; i < k.length / 3; i++)
        assert.ok(k[i * 3 + 2] >= k[(i - 1) * 3 + 2], `${p} key times rise`);

      assert.equal(k[2], 0, `${p} first key at 0`);
    }

    // Camera position moves by less than 2 world units per frame (x 0.25), i.e. no jumps from a misread channel.
    if (c.camera)
      for (let f = 1; f < c.frames; f++)
      {
        const at = (fr) => [0, 1, 2].map((ch) => RS64.cutsceneValue(c.camera[ch], fr / c.frames, c.frames, 8) * 0.25);
        const a = at(f - 1);
        const b = at(f);

        assert.ok(Math.hypot(...a.map((v, i) => v - b[i])) < 2, `${p} camera jump at frame ${f}`);
      }
  }

  const id0 = RS64.parseCutscene(await rom.read('data/cuts/id0_intro'));

  assert.deepEqual(id0.actors.map((a) => a.parent), [-1, 0, -1, 2, -1, 4]);
  assert.ok(id0.events.some((e) => e.type === 0), 'a voice line');

  const x0 = RS64.cutsceneValue(id0.actors[0].ch[0], 3 / 18, id0.frames, 6);
  const x1 = RS64.cutsceneValue(id0.actors[0].ch[0], 8 / 18, id0.frames, 6);

  assert.ok(x0 > 400 && x1 < 300, 'the X-wing flies toward -x');
});

await check('every stock cutscene writes back byte-for-byte', async () => {
  for (const p of cuts)
  {
    const dv = await rom.read(p);
    const src = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);

    assert.deepEqual(RS64.writeCutscene(RS64.parseCutscene(dv)), src, p);
  }
});

await check('an edited cutscene re-parses to the edit', async () => {
  const c = RS64.parseCutscene(await rom.read('data/cuts/id0_intro'));

  c.events[0].frame += 5;
  c.actors[0].ch[0][3] = 123.5;

  const back = RS64.parseCutscene(new DataView(RS64.writeCutscene(c).buffer));

  assert.equal(back.events[0].frame, c.events[0].frame);
  assert.equal(back.actors[0].ch[0][3], 123.5);
});

const cutOf = async (p) => RS64.parseCutscene(await rom.read(p));
const reparse = (c) => RS64.parseCutscene(new DataView(RS64.writeCutscene(c).buffer));
const actorRefs = (c) => c.events.filter((e) => RS64.CUT_ACTOR_EVENTS.has(e.type)).map((e) => (e.type === 11 ? e.p[0] & 0xffff : e.p[0]));

await check('cutMoveEvent changes only that event', async () => {
  const c = await cutOf('data/cuts/id0_intro');
  const before = c.events.map((e) => ({ ...e, p: [...e.p] }));
  const i = c.events.findIndex((e) => e.type === 0);
  const to = before[i].frame + 7;

  RS64.cutMoveEvent(c, i, to);

  const back = reparse(c);
  const moved = back.events.find((e) => e.type === 0 && e.frame === to && e.p[0] === before[i].p[0]);

  assert.ok(moved, 'moved event present');
  assert.deepEqual(back.events.filter((e) => e !== moved).map((e) => [e.type, e.frame, ...e.p]).sort(),
    before.filter((_, k) => k !== i).map((e) => [e.type, e.frame, ...e.p]).sort());
});

await check('cutSetKey inserts and slopes match the next key', async () => {
  const c = await cutOf('data/cuts/id0_intro');

  RS64.cutSetKey(c, { actor: 0, ch: 1 }, 0.4321, -7.5);

  const keys = reparse(c).actors[0].ch[1];
  const n = keys.length / 3;
  const k = [...Array(n).keys()].find((j) => Math.abs(keys[j * 3 + 2] - 0.4321) < 1e-6);

  assert.ok(k != null, 'key inserted');
  assert.equal(keys[k * 3], -7.5);

  // The edited key and the one before it get the delta slope; untouched keys keep their stored slopes.
  for (const j of [k - 1, k])
  {
    const want = (keys[(j + 1) * 3] - keys[j * 3]) / (keys[(j + 1) * 3 + 2] - keys[j * 3 + 2]);

    assert.ok(Math.abs(keys[j * 3 + 1] - want) < 1e-4 * Math.max(1, Math.abs(want)), `slope ${j}`);
  }

  const orig = (await cutOf('data/cuts/id0_intro')).actors[0].ch[1];

  assert.equal(keys[(n - 1) * 3 + 1], orig[orig.length - 2], 'last key untouched');
});

await check('cutSetKey on a shared run splits it', async () => {
  // No stock file shares a run, so make one: point id0_intro actor 0's channel 1 at channel 0's keys.
  const src = await rom.read('data/cuts/id0_intro');
  const bytes = new Uint8Array(src.buffer, src.byteOffset, src.byteLength).slice();
  const bdv = new DataView(bytes.buffer);

  bdv.setUint32(0x13d8 + 0x24, bdv.getUint32(0x13d8 + 0x20));

  const c = RS64.parseCutscene(bdv);
  const arr = (r) => c.actors[r.actor].ch[r.ch];
  const found = { c, a: { actor: 0, ch: 0 }, b: { actor: 0, ch: 1 }, arr };

  assert.equal(c.keyStarts.get(arr(found.a)).start, c.keyStarts.get(arr(found.b)).start, 'shared run');

  const other = found.arr(found.b).slice();

  RS64.cutSetKey(found.c, found.a, 0.5, 42);

  const back = reparse(found.c);
  const get = (r) => (r.cam != null ? back.cameras[r.cam][r.ch] : back.actors[r.actor].ch[r.ch]);

  assert.deepEqual([...get(found.b)], [...other]);
  assert.ok([...get(found.a)].includes(42));
});

await check('cutRemoveActor drops its events and renumbers the rest', async () => {
  const c = await cutOf('data/cuts/id0_intro');

  RS64.cutRemoveActor(c, 2);

  const back = reparse(c);

  assert.deepEqual(back.actors.map((a) => a.parent), [-1, 0, -1, 2]);
  assert.ok(actorRefs(back).every((r) => r < 4), 'no dangling actor index');
});

await check('cutRemoveCamera deletes its cuts', async () => {
  const p = [];

  for (const q of cuts)
    if ((await cutOf(q)).cameras.filter(Boolean).length > 1)
      p.push(q);

  const c = await cutOf(p[0]);
  const k = c.cameras.findLastIndex(Boolean);

  RS64.cutRemoveCamera(c, k);

  const back = reparse(c);

  assert.ok(!back.cameras[k]);
  assert.ok(!back.events.some((e) => e.type === 4 && e.p[0] === k));
  assert.throws(() => {
    const one = { ...back };

    while (one.cameras.filter(Boolean).length > 1)
      RS64.cutRemoveCamera(one, one.cameras.findLastIndex(Boolean));

    RS64.cutRemoveCamera(one, one.cameras.findIndex(Boolean));
  }, /last camera/);
});

await check('cutSetLength keeps absolute times', async () => {
  const c = await cutOf('data/cuts/id0_intro');
  const L = c.length;
  const frames = c.frames;
  const ev = c.events.map((e) => e.frame);
  const keyT = c.actors[0].ch[0][5];
  const camAt = (d, fr) => RS64.cutsceneValue(d.camera[0], fr / d.frames, d.frames, 8);
  const v = camAt(c, frames / 2);

  RS64.cutSetLength(c, L + 2);

  const back = reparse(c);

  assert.ok(Math.abs(back.length - (L + 2)) < 1e-4);
  assert.equal(back.frames, Math.round((L + 2) * c.fps));
  assert.ok(Math.abs(back.actors[0].ch[0][5] - keyT * L / (L + 2)) < 1e-6);
  assert.deepEqual(back.events.map((e) => e.frame), c.events.map((e, i) => (e.type === 10 ? ev[i] + back.frames - frames : ev[i])));
  assert.ok(Math.abs(camAt(back, frames / 2) - v) < 0.05 * Math.max(1, Math.abs(v)), 'camera value kept');
});

await check('limits throw and leave data unchanged', async () => {
  const c = await cutOf('data/cuts/id0_intro');

  while (c.events.length < 200)
    RS64.cutAddEvent(c, { type: 10, frame: 1, p: [0, 0, 0, 0] });

  let snap = RS64.writeCutscene(c);

  assert.throws(() => RS64.cutAddEvent(c, { type: 10, frame: 1, p: [0, 0, 0, 0] }), /200 events/);
  assert.deepEqual(RS64.writeCutscene(c), snap);

  while (c.cameras.filter(Boolean).length < 6)
    RS64.cutAddCamera(c);

  snap = RS64.writeCutscene(c);
  assert.throws(() => RS64.cutAddCamera(c), /6 cameras/);
  assert.deepEqual(RS64.writeCutscene(c), snap);

  while (c.actors.length < 60)
    RS64.cutAddActor(c, 'xwing');

  snap = RS64.writeCutscene(c);
  assert.throws(() => RS64.cutAddActor(c, 'xwing'), /60 actors/);
  assert.deepEqual(RS64.writeCutscene(c), snap);
  assert.equal(reparse(c).actors.length, 60);
});

await check('history groups, undoes, redoes and drops redo on a new commit', () => {
  const h = RS64.createHistory();
  const b = (...v) => new Uint8Array(v);

  h.commit('a', b(0), b(1), 'A');
  h.begin('BC');
  h.commit('b', b(0), b(2));
  h.commit('c', b(0), b(3));
  h.end();
  assert.equal(h.steps.length, 2);
  assert.deepEqual(h.undo(), [{ path: 'c', bytes: b(0) }, { path: 'b', bytes: b(0) }]);
  assert.deepEqual(h.redo(), [{ path: 'b', bytes: b(2) }, { path: 'c', bytes: b(3) }]);
  h.undo();
  h.commit('d', b(0), b(4), 'D');
  assert.equal(h.steps.length, 2);
  assert.deepEqual(h.redo(), []);
  assert.deepEqual(h.undo(), [{ path: 'd', bytes: b(0) }]);
  assert.deepEqual(h.undo(), [{ path: 'a', bytes: b(0) }]);
  assert.deepEqual(h.undo(), []);
});

const romCrc = RS64.crc32(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));

async function sampleProject()
{
  const cutP = 'data/cuts/id0_intro';
  const datP = 'data/level/lv_0/dat';
  const originals = new Map([[cutP, bytesOf(await rom.read(cutP))], [datP, bytesOf(await rom.read(datP))]]);
  const h = RS64.createHistory();
  const c = RS64.parseCutscene(new DataView(originals.get(cutP).slice().buffer));

  RS64.cutMoveEvent(c, 0, c.events[0].frame + 9);

  const cut1 = RS64.writeCutscene(c);

  h.commit(cutP, originals.get(cutP), cut1, 'move event');

  const dat1 = originals.get(datP).slice();

  new DataView(dat1.buffer).setFloat32(dat1.length - 8, 12.5);
  h.begin('two');
  h.commit(datP, originals.get(datP), dat1);
  RS64.cutSetKey(c, { actor: 0, ch: 0 }, 0.5, 99);

  const cut2 = RS64.writeCutscene(c);

  h.commit(cutP, cut1, cut2);
  h.end();
  h.undo();

  return { originals, h, current: new Map([[cutP, cut1], [datP, originals.get(datP)]]) };
}

await check('project round-trips edits and history', async () => {
  const { originals, h, current } = await sampleProject();
  const zip = RS64.projectWrite({ romCrc, originals, current, history: h });
  const back = await RS64.projectRead(zip, romCrc, async (p) => originals.get(p).slice());

  for (const [p, b] of current)
    assert.deepEqual(back.current.get(p) ?? originals.get(p), b, p);

  assert.equal(back.history.at, h.at);
  assert.equal(back.history.steps.length, h.steps.length);
  assert.deepEqual(back.history.redo(), h.redo());
  back.history.undo();
  assert.deepEqual(back.history.undo(), [{ path: 'data/cuts/id0_intro', bytes: originals.get('data/cuts/id0_intro') }]);

  // No patch carries a 64-byte run of an original that the edited bytes no longer have.
  const files = RS64.zipRead(zip);

  for (const [name, data] of files) {
    if (!name.endsWith('.bps'))
      continue;

    const pb = Buffer.from(data);

    for (const [p, orig] of originals) {
      const now = Buffer.from(current.get(p));

      for (let o = 0; o + 64 <= orig.length; o += 64)
      {
        const run = Buffer.from(orig.subarray(o, o + 64));

        if (now.indexOf(run) < 0)
          assert.ok(pb.indexOf(run) < 0, `${name} carries original bytes of ${p} at ${o}`);
      }
    }
  }
});

await check('project from another ROM is refused', async () => {
  const { originals, h, current } = await sampleProject();
  const zip = RS64.projectWrite({ romCrc, originals, current, history: h });

  await assert.rejects(RS64.projectRead(zip, romCrc ^ 1, async (p) => originals.get(p).slice()), /different ROM/);
});

await check('damaged project is refused', async () => {
  const { originals, h, current } = await sampleProject();
  const zip = RS64.projectWrite({ romCrc, originals, current, history: h });

  await assert.rejects(RS64.projectRead(zip.subarray(0, zip.length >> 1), romCrc, async (p) => originals.get(p).slice()), /Not an RS64 Explorer project/);
  await assert.rejects(RS64.projectRead(RS64.zipStore([{
    name: 'x.txt',
    data: new Uint8Array(3)
  }]), romCrc, async () => new Uint8Array()), /Not an RS64 Explorer project/);
});

const freshRom = () => RS64.openRom(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
const LEVELS = 'mod/levels.json';
const NEW_DAT = 'data/level/new_level/dat';
const TEMPLATE_DAT = 'data/level/lv_0/dat';

// As the explorer: edit a new mod level's dat (an alias of its template's), then save as saveProject does.
async function modLevelProject({ undoCreate })
{
  const r = freshRom();

  r.alias(NEW_DAT, TEMPLATE_DAT);

  const orig = bytesOf(await r.read(NEW_DAT));
  const edited = orig.slice();
  const levelsJson = new TextEncoder().encode('{"levels":[{"folder":"new_level","template":0}]}');

  edited[edited.length - 1] ^= 0xff;

  const h = RS64.createHistory();

  h.begin('New level');
  h.commit(LEVELS, new Uint8Array(0), levelsJson);
  h.commit(NEW_DAT, orig, edited);
  h.end();
  r.write(NEW_DAT, edited);
  r.write(LEVELS, levelsJson);

  if (undoCreate) {
    for (const { path, bytes } of h.undo())
      r.write(path, bytes);

    r.unalias(NEW_DAT);
  }

  const originals = new Map([[LEVELS, new Uint8Array(0)], [NEW_DAT, orig]]);
  const current = new Map();

  for (const p of originals.keys())
    current.set(p, bytesOf(await r.read(p)));

  const aliases = new Map([...originals.keys()].filter((p) => r.aliasSources.has(p)).map((p) => [p, r.aliasSources.get(p)]));

  return { orig, edited, levelsJson, h, zip: RS64.projectWrite({ romCrc, originals, current, history: h, aliases }) };
}

// As openProject on a freshly opened ROM: a mod level's file is aliased from the project before its original is read.
const openInFreshRom = (zip) => {
  const r = freshRom();

  return RS64.projectRead(zip, romCrc, async (p, { from }) => {
    if (p.startsWith('mod/'))
      return new Uint8Array(0);

    if (!r.assets.has(p))
      r.alias(p, from);

    return bytesOf(await r.read(p));
  });
};

await check('a mod level\'s edits load in a fresh session, with undo and redo', async () => {
  const { orig, edited, levelsJson, h, zip } = await modLevelProject({ undoCreate: false });
  const back = await openInFreshRom(zip);

  assert.deepEqual(back.current.get(NEW_DAT), edited);
  assert.deepEqual(back.current.get(LEVELS), levelsJson);
  assert.equal(back.history.at, h.at);
  assert.deepEqual(back.history.undo(), [{ path: NEW_DAT, bytes: orig }, { path: LEVELS, bytes: new Uint8Array(0) }]);
  assert.deepEqual(back.history.redo(), [{ path: LEVELS, bytes: levelsJson }, { path: NEW_DAT, bytes: edited }]);
});

await check('an undone mod level saves and its creation redoes after loading', async () => {
  const { orig, edited, levelsJson, zip } = await modLevelProject({ undoCreate: true });
  const back = await openInFreshRom(zip);

  assert.equal(back.history.at, 0);
  assert.deepEqual(back.current.get(NEW_DAT), orig);
  assert.deepEqual(back.history.redo(), [{ path: LEVELS, bytes: levelsJson }, { path: NEW_DAT, bytes: edited }]);
});

await check('unalias keeps a deleted level\'s edits for undo, a new template drops them', async () => {
  const r = freshRom();

  r.alias(NEW_DAT, TEMPLATE_DAT);

  const orig = bytesOf(await r.read(NEW_DAT));
  const edited = orig.slice();

  edited[0] ^= 0xff;
  r.write(NEW_DAT, edited);
  r.unalias(NEW_DAT);
  assert.ok(!r.assets.has(NEW_DAT));
  assert.equal(r.aliasSources.get(NEW_DAT), TEMPLATE_DAT);
  r.alias(NEW_DAT, TEMPLATE_DAT);
  assert.deepEqual(bytesOf(await r.read(NEW_DAT)), edited);
  r.unalias(NEW_DAT);
  r.alias(NEW_DAT, 'data/level/lv_1/dat');
  assert.deepEqual(bytesOf(await r.read(NEW_DAT)), bytesOf(await rom.read('data/level/lv_1/dat')));
});

await check('a project without aliases offers its levels.json to find them', async () => {
  const { levelsJson, zip } = await modLevelProject({ undoCreate: false });
  const files = RS64.zipRead(zip);
  const json = JSON.parse(new TextDecoder().decode(files.get('project.json')));

  delete json.aliases;
  files.set('project.json', new TextEncoder().encode(JSON.stringify(json)));

  const old = RS64.zipStore([...files].map(([name, data]) => ({ name, data })));
  const r = freshRom();
  let peeked = null;

  const back = await RS64.projectRead(old, romCrc, async (p, { from, peek }) => {
    if (p.startsWith('mod/'))
      return new Uint8Array(0);

    assert.equal(from, undefined);
    peeked = peek(LEVELS);
    assert.equal(peek('data/level/lv_1/dat'), null);
    r.alias(p, TEMPLATE_DAT);

    return bytesOf(await r.read(p));
  });

  assert.deepEqual(peeked, levelsJson);
  assert.equal(back.history.steps.length, 1);
});

const evKey = (e) => [e.type, e.frame, ...e.p].join(',');

await check('cutClips maps id0_intro', async () => {
  const c = await cutOf('data/cuts/id0_intro');
  const clips = RS64.cutClips(c, () => 1.5);
  const shots = clips.filter((k) => k.kind === 'shot');
  const cuts4 = c.events.filter((e) => e.type === 4);

  assert.equal(shots.length, Math.max(1, cuts4.length + (cuts4[0]?.frame > 0 ? 1 : 0)));

  for (const k of clips.filter((x) => x.kind === 'voice' || x.kind === 'sound'))
    assert.ok(k.lockStart && k.lockEnd, 'audio ends locked');

  for (const k of clips.filter((x) => x.kind === 'actor')) {
    if (k.startEvent)
      assert.equal(k.startEvent.type, 6);

    if (k.endEvent)
      assert.equal(k.endEvent.type, 7);

    assert.ok(k.end > k.start);
  }

  assert.ok(clips.every((k) => k.start >= 0 && k.end <= c.frames && k.end >= k.start));
});

// Moving the first cut off frame 0 opened a gap played on the default camera, then cut (with the game's 3 black frames) to the same camera.
await check('the first shot keeps its start at 0', async () => {
  const c = await cutOf('data/cuts/id1_intro');
  const first = () => c.events.filter((e) => e.type === 4).sort((a, b) => a.frame - b.frame)[0].frame;
  const shot = () => RS64.cutClips(c, () => 1).find((k) => k.kind === 'shot');

  assert.equal(first(), 0);
  assert.equal(shot().lockStart, true);
  RS64.cutDragClip(c, shot(), 'start', 120);
  RS64.cutDragClip(c, shot(), 'move', 120);
  assert.equal(first(), 0);
  assert.ok(RS64.cutClips(c, () => 1).filter((k) => k.kind === 'shot')[1].lockStart === false, 'later shots still trim at their start');
});

await check('ripple trim moves only the cut', async () => {
  let c;

  for (const p of cuts)
    if ((c = await cutOf(p)).events.filter((e) => e.type === 4).length >= 2)
      break;

  const shot = RS64.cutClips(c, () => 1).filter((k) => k.kind === 'shot' && k.endEvent && k.endEvent.frame + 10 < c.frames)[0];
  const before = c.events.map(evKey);
  const cutAt = shot.endEvent.frame;

  RS64.cutDragClip(c, shot, 'end', 10);

  const after = reparse(c).events.map(evKey);
  const gone = before.filter((k) => !after.includes(k));
  const added = after.filter((k) => !before.includes(k));

  assert.equal(gone.length, 1);
  assert.equal(added.length, 1);
  assert.equal(+added[0].split(',')[1], cutAt + 10);
});

await check('trimming a music end creates a stop', async () => {
  let c;

  for (const p of cuts)
  {
    c = await cutOf(p);

    if (c.events.some((e) => e.type === 1) && !c.events.some((e) => e.type === 2) && c.events.filter((e) => e.type === 1).length === 1)
      break;
  }

  const music = RS64.cutClips(c, () => 1).find((k) => k.kind === 'music');

  assert.ok(!music.endEvent && !music.lockEnd);

  const to = Math.max(music.start + 1, music.end - 20);

  RS64.cutDragClip(c, music, 'end', to - music.end);
  assert.ok(reparse(c).events.some((e) => e.type === 2 && e.frame === to));
});

await check('cutAnimateActor turns a static actor into constant keys', async () => {
  let c;
  let i = -1;

  for (const p of cuts)
    if ((i = (c = await cutOf(p)).actors.findIndex((a) => !a.animated)) >= 0)
      break;

  assert.ok(i >= 0, 'a static actor exists');

  const vals = [...c.actors[i].value];

  RS64.cutAnimateActor(c, i);

  const a = reparse(c).actors[i];

  assert.ok(a.animated);
  vals.forEach((v, k) => [0, 0.37, 1].forEach((t) => assert.ok(Math.fround(RS64.cutsceneValue(a.ch[k], t, c.frames, 6)) === Math.fround(v), `ch ${k} t ${t}`)));
});

await check('editing a channel twice leaves its neighbours intact', async () => {
  let c = await cutOf('data/cuts/id0_intro');
  const i = RS64.cutAddActor(c, 'tie_inter');

  c = reparse(c);
  RS64.cutSetKey(c, { actor: i, ch: 0 }, 1, 200);
  c = reparse(c);
  RS64.cutSetKey(c, { actor: i, ch: 0 }, 1, 200);
  c = reparse(c);

  for (let k = 1; k < 11; k++)
    assert.equal(c.actors[i].ch[k].length, 6, `channel ${k} keeps its 2 keys`);

  assert.deepEqual([...c.actors[i].ch[10]], [0, 0, 0, 0, 0, Math.fround(c.length)]);

  const stock = await cutOf('data/cuts/id0_intro');

  for (let a = 0; a < stock.actors.length; a++)
    if (stock.actors[a].ch)
      stock.actors[a].ch.forEach((k, ch) => assert.deepEqual([...c.actors[a].ch[ch]], [...k], `stock actor ${a} ch ${ch}`));
});

// Every channel ends in a key past t = 1 (stock: time = length in seconds); the game's sampler needs it to stop.
const endsWithSentinel = (keys) => keys[keys.length - 1] > 1;

await check('stock channels end in a sentinel key past t = 1', async () => {
  for (const p of cuts)
  {
    const c = await cutOf(p);

    for (const k of [...c.cameras.filter(Boolean).flat(), ...c.actors.flatMap((a) => a.ch ?? [])])
      assert.ok(endsWithSentinel(k), p);
  }
});

await check('new and animated channels end in a sentinel at the cutscene length', async () => {
  let c = await cutOf('data/cuts/id0_intro');
  const i = RS64.cutAddActor(c, 'tie_inter');
  const k = RS64.cutAddCamera(c);

  c = reparse(c);

  for (const keys of [...c.actors[i].ch, ...c.cameras[k]])
    assert.equal(keys[keys.length - 1], Math.fround(c.length));

  let s;

  for (const p of cuts)
    if ((s = (await cutOf(p))).actors.some((a) => !a.animated))
      break;

  const j = s.actors.findIndex((a) => !a.animated);

  RS64.cutAnimateActor(s, j);

  for (const keys of reparse(s).actors[j].ch)
    assert.ok(endsWithSentinel(keys));
});

await check('cutSetLength moves the sentinel to the new length and keeps late events', async () => {
  const c = await cutOf('data/cuts/id11_intro');
  const L = c.length;
  const late = c.events.filter((e) => e.frame > c.frames).map((e) => e.frame - c.frames);

  assert.ok(late.length, 'id11_intro has an event past its end');

  for (const to of [L, L + 2, L - 2])
  {
    const d = await cutOf('data/cuts/id11_intro');

    RS64.cutSetLength(d, to);

    const back = reparse(d);

    for (const keys of [...back.cameras.filter(Boolean).flat(), ...back.actors.flatMap((a) => a.ch ?? [])])
      assert.equal(keys[keys.length - 1], Math.fround(to), `sentinel at ${to}`);

    assert.deepEqual(back.events.filter((e) => e.frame > back.frames).map((e) => e.frame - back.frames), late, `late events kept at ${to}`);
  }

  const same = await cutOf('data/cuts/id11_intro');
  const before = RS64.writeCutscene(same);

  RS64.cutSetLength(same, L);
  assert.deepEqual(RS64.writeCutscene(same), before, 'unchanged length is a no-op');
});

await check('moving an event that plays after the cutscene keeps it after', async () => {
  const c = await cutOf('data/cuts/id11_intro');
  const i = c.events.findIndex((e) => e.frame > c.frames);
  const f = c.events[i].frame;
  const j = RS64.cutMoveEvent(c, i, f + 5);

  assert.equal(c.events[j].frame, f + 5);
});

await check('the sentinel key cannot be removed', async () => {
  const c = await cutOf('data/cuts/id0_intro');
  const n = c.actors[0].ch[0].length / 3;

  assert.throws(() => RS64.cutRemoveKey(c, { actor: 0, ch: 0 }, n - 1), /last key/);
});

await check('a key after the last real key holds and the sentinel follows it', async () => {
  const c = await cutOf('data/cuts/id0_intro');
  const keys0 = c.actors[0].ch[0];
  const n0 = keys0.length / 3;
  const t = (keys0[(n0 - 2) * 3 + 2] + 1) / 2;
  const j = RS64.cutSetKey(c, { actor: 0, ch: 0 }, t, 1234);
  const keys = reparse(c).actors[0].ch[0];
  const n = keys.length / 3;

  assert.equal(j, n - 2);
  assert.equal(keys[j * 3 + 1], 0, 'held');
  assert.equal(keys[(n - 1) * 3], 1234, 'sentinel value follows');
  assert.ok(Math.abs(RS64.cutsceneValue(keys, 0.999, c.frames, 6) - 1234) < 1e-3);
});

await check('applyBPS rejects a truncated patch instead of hanging', () => {
  const p = RS64.encodeBPS(new Uint8Array([1, 2, 3]), new Uint8Array([1, 9, 3, 4]));

  assert.throws(() => RS64.applyBPS(new Uint8Array([1, 2, 3]), p.subarray(0, 6)));
});

await check('cutBlank leaves one still camera, the scene events and the new length', async () => {
  for (const p of [...rom.assets.keys()].filter((p) => p.startsWith('data/cuts/id')).sort())
  {
    const c = await cutOf(p);
    const k = c.cameras.findIndex(Boolean);
    const start = c.cameras[k].map((keys) => keys[0]);
    const scene = c.events.filter((e) => [10, 17, 19, 21, 22].includes(e.type) || e.frame > c.frames).length;

    RS64.cutBlank(c, 10);

    const b = reparse(c);

    assert.equal(b.actors.length, 0, p);
    assert.deepEqual(b.cameras.map((x, i) => (x ? i : -1)).filter((i) => i >= 0), [k], p);
    b.cameras[k].forEach((keys, ch) => assert.deepEqual([...keys], [...new Float32Array([start[ch], 0, 0, start[ch], 0, 10])], `${p} ch ${ch}`));
    assert.equal(b.length, 10, p);
    assert.equal(b.frames, Math.round(10 * b.fps), p);
    assert.equal(b.events.length, scene, p);
    assert.ok(b.events.every((e) => ([10, 17, 19, 21, 22].includes(e.type) && e.frame <= b.frames) || e.frame > b.frames), p);
  }
});

await check('the header counts cameras in use (0x48) and non-model actors (0x4C)', async () => {
  const c = await cutOf('data/cuts/id5_intro');

  RS64.cutBlank(c, 10);
  RS64.cutAddActor(c, 'tie_fighter');

  let dv = new DataView(RS64.writeCutscene(c).buffer);

  assert.equal(dv.getUint16(0x48), 1);
  assert.equal(dv.getUint16(0x4c), 0);

  // The game takes a camera entry whose channel 0 starts at key 0 for an unused one.
  for (let i = 0; i < 6; i++)
    if (c.cameras[i])
      assert.notEqual(dv.getUint32(0x1318 + i * 0x20), 0, `camera ${i}`);

  assert.equal(reparse(c).cameras[0][0].length, 6);

  const d = await cutOf('data/cuts/id0_intro');

  RS64.cutAddCamera(d);
  RS64.cutRemoveActor(d, d.actors.findIndex((a) => !a.model && a.parent < 0));
  dv = new DataView(RS64.writeCutscene(d).buffer);
  assert.equal(dv.getUint16(0x48), 2);
  assert.equal(dv.getUint16(0x4c), d.actors.filter((a) => !a.model).length);
});

await check('cutAddActor takes the scale channel value (default 1 / 0.2222)', async () => {
  const c = await cutOf('data/cuts/id5_intro');
  const i = RS64.cutAddActor(c, 'pl_crafts/xwing', -1, 0.056);
  const j = RS64.cutAddActor(c, 'tie_inter');
  const r = reparse(c);

  assert.equal(r.actors[i].ch[3][0], Math.fround(0.056));
  assert.equal(r.actors[j].ch[3][0], Math.fround(1 / 0.2222));
});

// Axis-angle [ax, ay, az, deg] helpers for the motion tests.
const rotate = ([ax, ay, az, deg], v) => {
  const n = Math.hypot(ax, ay, az) || 1;
  const [x, y, z] = [ax / n, ay / n, az / n];
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const d = x * v[0] + y * v[1] + z * v[2];

  return [0, 1, 2].map((i) => v[i] * c + [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]][i] * s + [x, y, z][i] * d * (1 - c));
};

const angleBetween = (a, b) => {
  const q = (r) => {
    const n = Math.hypot(r[0], r[1], r[2]) || 1;
    const h = (r[3] * Math.PI) / 360;

    return [r[0] / n * Math.sin(h), r[1] / n * Math.sin(h), r[2] / n * Math.sin(h), Math.cos(h)];
  };

  const qa = q(a);
  const qb = q(b);
  const dot = Math.abs(qa.reduce((s, v, i) => s + v * qb[i], 0));

  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
};

await check('cutCurve passes through snapshots and holds outside', () => {
  const s = [{ t: 0.1, p: [0, 0, 0] }, { t: 0.5, p: [10, 0, 0] }, { t: 0.9, p: [10, 0, 10] }];

  assert.deepEqual(RS64.cutCurve(s, 0.5).map((v) => +v.toFixed(4)), [10, 0, 0]);
  assert.deepEqual(RS64.cutCurve(s, 0), [0, 0, 0]);
  assert.deepEqual(RS64.cutCurve(s, 1), [10, 0, 10]);
  assert.deepEqual(RS64.cutCurve([{ t: 0.3, p: [1, 2, 3] }], 0.7), [1, 2, 3]);
  assert.ok(RS64.cutCurve([{ t: 0.3, p: [1, 2, 3] }, { t: 0.3, p: [4, 5, 6] }], 0.3).every(Number.isFinite));
});

await check('cutSetChannelSpan replaces only its span and re-baking does not grow the channel', async () => {
  const c = await cutOf('data/cuts/id5_intro');

  RS64.cutBlank(c, 10);

  const i = RS64.cutAddActor(c, 'pl_crafts/xwing', -1, 0.0562);
  const s = [...Array(11).keys()].map((k) => [0.2 + k * 0.05, k]);

  RS64.cutSetChannelSpan(c, { actor: i, ch: 0 }, 0.2, 0.7, s);

  const n = c.actors[i].ch[0].length;

  RS64.cutSetChannelSpan(c, { actor: i, ch: 0 }, 0.2, 0.7, s);
  assert.equal(c.actors[i].ch[0].length, n);
  assert.ok(Math.abs(RS64.cutsceneValue(reparse(c).actors[i].ch[0], 0.45, c.frames, 1) - 5) < 1e-3);
});

await check('cutBakeActorPath points the nose along travel, banks into turns, never flips', async () => {
  const c = await cutOf('data/cuts/id5_intro');

  RS64.cutBlank(c, 10);

  const i = RS64.cutAddActor(c, 'pl_crafts/xwing', -1, 0.0562);

  RS64.cutBakeActorPath(c, i, [{ t: 0, p: [0, 0, 0] }, { t: 0.5, p: [400, 0, 0] }, { t: 1, p: [400, 0, 400] }], { rate: 10, bank: 1 });

  const rot = (t) => [4, 5, 6, 7].map((ch) => RS64.cutsceneValue(c.actors[i].ch[ch], t, c.frames, 1));

  assert.ok(rotate(rot(0.1), [0, 0, 1])[0] > 0.95, 'nose (model +Z, as every stock craft) along +X');
  assert.ok(rotate(rot(0.5), [0, -1, 0])[2] > 0.05, 'banks toward the turn centre');

  for (let k = 0; k < 99; k++)
    assert.ok(angleBetween(rot(k / 100), rot((k + 1) / 100)) < 30, `step ${k}`);
});

const camAt = (c, k, t) => c.cameras[k].map((keys) => RS64.cutsceneValue(keys, t, c.frames, 1));

const flyingXwing = async () => {
  const c = await cutOf('data/cuts/id5_intro');

  RS64.cutBlank(c, 10);

  const i = RS64.cutAddActor(c, 'pl_crafts/xwing', -1, 0.0562);

  RS64.cutBakeActorPath(c, i, [{ t: 0, p: [0, 0, 0] }, { t: 0.5, p: [400, -40, 0] }, { t: 1, p: [400, -40, 400] }]);

  return { c, i, k: c.cameras.findIndex(Boolean) };
};

await check('cutBakeCameraPath hits each snapshot position and FOV', async () => {
  const { c, k } = await flyingXwing();
  const q = RS64.cutAxisAngleToQuat([0, 1, 0], 30);
  const snaps = [{ t: 0.2, p: [10, -5, 0], q, fov: 50 }, { t: 0.6, p: [30, -5, 20], q, fov: 40 }, { t: 0.9, p: [60, -10, 20], q, fov: 40 }];

  RS64.cutBakeCameraPath(c, k, snaps);

  for (const s of snaps)
  {
    const v = camAt(c, k, s.t);

    assert.ok(Math.hypot(v[0] - s.p[0], v[1] - s.p[1], v[2] - s.p[2]) < 1e-3, `pos at ${s.t}`);
    assert.ok(Math.abs(v[7] - s.fov) < 1e-4, `fov at ${s.t}`);
  }
});

await check('aim keeps the camera looking at the actor', async () => {
  const { c, i, k } = await flyingXwing();

  RS64.cutBakeCameraMode(c, k, { mode: 'aim', actor: i, t0: 0.1, t1: 0.9 });

  for (const t of [0.2, 0.5, 0.8])
  {
    const v = camAt(c, k, t);
    const a = RS64.cutActorPose(c, i, t).p;
    const dir = [0, 1, 2].map((j) => a[j] - v[j]);
    const n = Math.hypot(...dir);
    const z = rotate([v[3], v[4], v[5], v[6]], [0, 0, 1]);

    assert.ok((z[0] * dir[0] + z[1] * dir[1] + z[2] * dir[2]) / n > Math.cos(Math.PI / 180), `aim at ${t}`);
  }
});

await check('follow keeps the offset in the actor frame', async () => {
  const { c, i, k } = await flyingXwing();
  const offset = [0, -8, 30];

  RS64.cutBakeCameraMode(c, k, { mode: 'follow', actor: i, t0: 0.1, t1: 0.9, offset });

  for (const t of [0.2, 0.5, 0.8])
  {
    const v = camAt(c, k, t);
    const pose = RS64.cutActorPose(c, i, t);
    const [x, y, z, w] = pose.q;

    const qr = (p) => {
      const u = [x, y, z];
      const uv = [u[1] * p[2] - u[2] * p[1], u[2] * p[0] - u[0] * p[2], u[0] * p[1] - u[1] * p[0]];

      const uuv = [
        u[1] * uv[2] - u[2] * uv[1],
        u[2] * uv[0] - u[0] * uv[2],
        u[0] * uv[1] - u[1] * uv[0]
      ];

      return [0, 1, 2].map((j) => p[j] + 2 * (w * uv[j] + uuv[j]));
    };

    const want = qr(offset).map((o, j) => pose.p[j] + o);

    assert.ok(Math.hypot(v[0] - want[0], v[1] - want[1], v[2] - want[2]) < 0.5, `follow at ${t}`);
  }
});

await check('ride hides the actor for the span and shows it after', async () => {
  const { c, i, k } = await flyingXwing();

  RS64.cutBakeCameraMode(c, k, { mode: 'ride', actor: i, t0: 0.3, t1: 0.6 });

  const ev = (type) => c.events.filter((e) => e.type === type && e.p[0] === i).map((e) => e.frame);

  assert.deepEqual(ev(7), [Math.round(0.3 * c.frames)]);
  assert.deepEqual(ev(6), [Math.round(0.6 * c.frames)]);

  const t = 0.45;
  const cam = camAt(c, k, t);
  const a = [4, 5, 6, 7].map((ch) => RS64.cutsceneValue(c.actors[i].ch[ch], t, c.frames, 1));
  const look = rotate([cam[3], cam[4], cam[5], cam[6]], [0, 0, 1]);
  const nose = rotate(a, [0, 0, 1]);

  assert.ok(look[0] * nose[0] + look[1] * nose[1] + look[2] * nose[2] > 0.99, 'ride looks where the nose points');

  const d = await flyingXwing();

  RS64.cutBakeCameraMode(d.c, d.k, { mode: 'ride', actor: d.i, t0: 0.3, t1: 1 });
  assert.equal(d.c.events.filter((e) => e.type === 6).length, 0);
});

await check('camera modes refuse a parented actor', async () => {
  const c = await cutOf('data/cuts/id5_intro');
  const i = c.actors.findIndex((a) => a.parent >= 0 && a.model);

  assert.throws(() => RS64.cutBakeCameraMode(c, c.cameras.findIndex(Boolean), { mode: 'aim', actor: i, t0: 0, t1: 1 }), /root actor/);
});

const shootScene = async (far = 200) => {
  const { c, i } = await flyingXwing();
  const j = RS64.cutAddActor(c, 'imp_stuff/probe_droid', -1, 0.24);

  [0, 1].forEach((t) => [far, -20, 300].forEach((v, ch) => RS64.cutSetKey(c, { actor: j, ch }, t, v)));

  return { c, i, j };
};

await check('cutShootAt aims, fires, and blows up the target on impact', async () => {
  const { c, i, j } = await shootScene();
  const n8 = c.events.length;
  const { fireFrame, impactFrame } = RS64.cutShootAt(c, i, j, 0.3);

  assert.equal(c.events.length, n8 + 3);

  const at = (type) => c.events.filter((e) => e.type === type);

  assert.deepEqual(at(8).map((e) => [e.frame, e.p[0]]), [[fireFrame, i]]);
  assert.deepEqual(at(5).map((e) => [e.frame, e.p[0]]), [[impactFrame, j]]);
  assert.deepEqual(at(7).map((e) => [e.frame, e.p[0]]), [[impactFrame, j]]);
  assert.equal(impactFrame, fireFrame + Math.round(0.5 * c.fps));

  const s = RS64.cutActorPose(c, i, fireFrame / c.frames);
  const tp = RS64.cutActorPose(c, j, fireFrame / c.frames).p;
  const nose = rotate([...RS64.cutQuatToAxisAngle(s.q)], [0, 0, 1]);
  const dir = [0, 1, 2].map((k) => tp[k] - s.p[k]);
  const dist = Math.hypot(...dir);

  assert.ok((nose[0] * dir[0] + nose[1] * dir[1] + nose[2] * dir[2]) / dist > Math.cos((2 * Math.PI) / 180), 'nose on target');
  assert.ok(Math.abs((at(8)[0].p[2] / 10) * 0.5 - dist / 4) / (dist / 4) < 0.01, 'bolt reaches the target in 0.5 s');
});

await check('cutShootAt refuses a target out of bolt range', async () => {
  const { c, i, j } = await shootScene(60000);

  assert.throws(() => RS64.cutShootAt(c, i, j, 0.3), /range/);
});

await check('a project carries an explorer/ authoring sidecar next to its cutscene edit', async () => {
  const crc = RS64.crc32(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
  const cutPath = 'data/cuts/id5_intro';
  const side = 'explorer/' + cutPath + '.json';
  const dv = await rom.read(cutPath);
  const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const c = RS64.parseCutscene(new DataView(orig.slice().buffer));

  RS64.cutBlank(c, 10);

  const now = RS64.writeCutscene(c);
  const json = new TextEncoder().encode(JSON.stringify({ version: 1, tracks: { 'act:0': { snaps: [{ t: 0, p: [1, 2, 3] }] } } }));
  const history = RS64.createHistory();

  history.begin('Bake');
  history.commit(cutPath, orig, now, 'Bake');
  history.commit(side, new Uint8Array(0), json, 'Bake');
  history.end();

  const bytes = RS64.projectWrite({
    romCrc: crc,
    originals: new Map([[cutPath, orig], [side, new Uint8Array(0)]]),
    current: new Map([[cutPath, now], [side, json]]),
    history
  });

  const original = async (p) => (p.startsWith('explorer/') ? new Uint8Array(0) : orig.slice());
  const back = await RS64.projectRead(bytes, crc, original);

  assert.deepEqual([...back.current.get(side)], [...json]);
  assert.deepEqual([...back.current.get(cutPath)], [...now]);
  assert.equal(back.history.steps.length, 1);
  assert.equal(back.history.steps[0].changes.length, 2);
});

await check('cutRetimeSnaps keeps absolute times and drops snapshots past the new end', async () => {
  const snaps = [{ t: 0, p: [0, 0, 0] }, { t: 0.25, p: [1, 0, 0] }, { t: 0.5, p: [2, 0, 0] }, { t: 1, p: [3, 0, 0] }];
  const short = RS64.cutRetimeSnaps(snaps, 10, 5);

  assert.deepEqual(short.map((s) => s.t), [0, 0.5, 1]);
  assert.deepEqual(short[1].p, [1, 0, 0]);
  assert.deepEqual(RS64.cutRetimeSnaps(snaps, 10, 20).map((s) => s.t), [0, 0.125, 0.25, 0.5]);
});

await check('cutSetLength keeps the ending transition its distance from the end', async () => {
  const dv = await rom.read('data/cuts/id0_intro');
  const c = RS64.parseCutscene(new DataView(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice().buffer));
  const end = (d) => d.frames - d.events.find((e) => e.type === 10).frame;
  const before = end(c);

  RS64.cutSetLength(c, 30);
  assert.equal(end(c), before);
  RS64.cutSetLength(c, 10);
  assert.equal(end(c), before);
});

// Unbake the old sidecar, bake the new one, and write / parse as an edit does.
const rebake = (c, old, next) => {
  RS64.cutUnbake(c, old);
  RS64.cutBake(c, next);

  return reparse(c);
};

const bakeScene = async () => {
  const c = await cutOf('data/cuts/id5_intro');

  RS64.cutBlank(c, 10);

  return { c, i: RS64.cutAddActor(c, 'pl_crafts/xwing', -1, 0.056) };
};

const keyCount = (c, i) => c.actors[i].ch.reduce((n, k) => n + k.length / 3, 0);
const allFinite = (c, i) => c.actors[i].ch.every((k) => k.every(Number.isFinite));
const xAt = (c, i, t) => RS64.cutsceneValue(c.actors[i].ch[0], t, c.frames, 1);

await check('re-baking the same snapshots keeps the key count and finite slopes (float32 key times)', async () => {
  let { c, i } = await bakeScene();
  const doc = { tracks: { [`act:${i}`]: { snaps: [{ t: 0.1, p: [0, 0, 0] }, { t: 0.2, p: [100, 0, 0] }, { t: 0.3, p: [200, 0, 50] }] } } };
  const counts = [];

  for (let k = 0; k < 4; k++) {
    c = rebake(c, k ? doc : { tracks: {} }, doc);
    counts.push(keyCount(c, i));
  }

  assert.ok(allFinite(c, i), 'finite');
  assert.deepEqual(counts.slice(1), [counts[0], counts[0], counts[0]]);
});

await check('moving the last snapshot earlier leaves no key of the old path', async () => {
  let { c, i } = await bakeScene();
  const a = { tracks: { [`act:${i}`]: { snaps: [{ t: 0.1, p: [0, 0, 0] }, { t: 0.3, p: [400, 0, 0] }] } } };
  const b = { tracks: { [`act:${i}`]: { snaps: [{ t: 0.1, p: [0, 0, 0] }, { t: 0.2, p: [100, 0, 0] }] } } };

  c = rebake(c, { tracks: {} }, a);
  c = rebake(c, a, b);
  assert.ok(Math.abs(xAt(c, i, 0.5) - 100) < 1, `x at 0.5 = ${xAt(c, i, 0.5)}`);
});

await check('a single snapshot holds its value everywhere and moves cleanly', async () => {
  let { c, i } = await bakeScene();
  const a = { tracks: { [`act:${i}`]: { snaps: [{ t: 0.3, p: [400, 0, 0] }] } } };
  const b = { tracks: { [`act:${i}`]: { snaps: [{ t: 0.6, p: [800, 0, 0] }] } } };

  c = rebake(c, { tracks: {} }, a);

  for (const t of [0, 0.15, 0.3, 0.9])
    assert.ok(Math.abs(xAt(c, i, t) - 400) < 1e-3, `t ${t}: ${xAt(c, i, t)}`);

  const n = keyCount(c, i);

  c = rebake(c, a, b);
  c = rebake(c, b, b);

  for (const t of [0, 0.3, 0.6, 0.9])
    assert.ok(Math.abs(xAt(c, i, t) - 800) < 1e-3, `t ${t}: ${xAt(c, i, t)}`);

  assert.equal(keyCount(c, i), n);
  assert.ok(allFinite(c, i));
});

await check('a path holds its first and last snapshot outside them', async () => {
  let { c, i } = await bakeScene();

  c = rebake(c, { tracks: {} }, { tracks: { [`act:${i}`]: { snaps: [{ t: 0.3, p: [400, 0, 0] }, { t: 0.6, p: [800, 0, 0] }] } } });
  assert.ok(Math.abs(xAt(c, i, 0) - 400) < 1e-3 && Math.abs(xAt(c, i, 0.15) - 400) < 1e-3, 'held before');
  assert.ok(Math.abs(xAt(c, i, 0.9) - 800) < 1e-3, 'held after');
});

await check('cutBlank keeps the ending transition its distance from the end at any length', async () => {
  const c0 = await cutOf('data/cuts/id0_intro');
  const end = (d) => d.frames - d.events.find((e) => e.type === 10).frame;
  const d0 = end(c0);

  for (const s of [6, 10, 30]) {
    const c = await cutOf('data/cuts/id0_intro');

    RS64.cutBlank(c, s);
    assert.equal(end(c), d0, `${s} s`);
  }
});

await check('re-baking a shot keeps its eased aim and its three events', async () => {
  let { c, i } = await bakeScene();
  const j = RS64.cutAddActor(c, 'imp_stuff/probe_droid', -1, 0.24);

  [0, 1].forEach((t) => RS64.cutSetKey(c, { actor: j, ch: 0 }, t, 200));
  c = reparse(c);

  const doc = { tracks: { [`act:${i}`]: { shots: [{ target: j, t: 0.4 }] } } };
  const rot = (d) => [0.3, 0.37, 0.4, 0.43, 0.5].map((t) => d.actors[i].ch.slice(4, 8).map((k) => +RS64.cutsceneValue(k, t, d.frames, 1).toFixed(4)));

  c = rebake(c, { tracks: {} }, doc);

  const first = rot(c);
  const evs = c.events.length;

  c = rebake(c, doc, doc);
  c = rebake(c, doc, doc);
  assert.deepEqual(rot(c), first);
  assert.equal(c.events.length, evs);
  assert.ok(allFinite(c, i));
});

await check('cutSyncModeSpans moves a camera mode with its shot when a cut moves', async () => {
  const { c } = await bakeScene();
  const k = RS64.cutAddCamera(c);
  const F = c.frames;
  const cut = { type: 4, frame: 100, p: [k, 0, 0, 0] };

  RS64.cutAddEvent(c, cut);

  const doc = { tracks: { [`cam:${k}`]: { modes: [{ mode: 'aim', actor: 0, t0: 100 / F, t1: 1 }] } } };

  cut.frame = 140;
  RS64.cutSyncModeSpans(doc, c);
  assert.deepEqual([doc.tracks[`cam:${k}`].modes[0].t0, doc.tracks[`cam:${k}`].modes[0].t1], [140 / F, 1]);
});

await check('shotLinkSet adds, replaces and removes one link and keeps the rest', async () => {
  let t = RS64.shotLinkSet('# mine\nlv_1 a cam_x\n', 'lv_0', 't', 'cam_a');

  assert.equal(t, '# mine\nlv_1 a cam_x\nlv_0 t cam_a\n');
  t = RS64.shotLinkSet(t, 'lv_0', 't', 'cam_b');
  assert.equal(t, '# mine\nlv_1 a cam_x\nlv_0 t cam_b\n');
  assert.equal(RS64.shotLinkSet(t, 'lv_0', 't', null), '# mine\nlv_1 a cam_x\n');
  assert.equal(RS64.shotLinkSet(t, 'lv_0', 't', 'cam_b', true), '# mine\nlv_1 a cam_x\nlv_0 t cam_b personal\n');
});

await check('shotDestroySet keeps camera lines and shotLinkSet keeps destroy lines', async () => {
  let t = RS64.shotDestroySet('# mine\nlv_0 t cam_a\nlv_0 t destroy old\nlv_1 t destroy x\n', 'lv_0', 't', ['tower_1', 'tower_2']);

  assert.equal(t, '# mine\nlv_0 t cam_a\nlv_1 t destroy x\nlv_0 t destroy tower_1\nlv_0 t destroy tower_2\n');
  assert.deepEqual(RS64.shotDestroyGet(t, 'lv_0', 't'), ['tower_1', 'tower_2']);
  assert.deepEqual(RS64.shotDestroyGet('lv_0 t destroy a\r\nlv_0 t destroy a\nlv_0 t destroy\n', 'lv_0', 't'), ['a']);
  assert.deepEqual(RS64.shotLinkGet(t, 'lv_0', 't'), { camera: 'cam_a', personal: false });
  assert.equal(RS64.shotLinkGet('lv_0 u destroy gate\n', 'lv_0', 'u'), null);
  t = RS64.shotLinkSet(t, 'lv_0', 't', 'cam_b');
  assert.equal(t, '# mine\nlv_0 t cam_b\nlv_1 t destroy x\nlv_0 t destroy tower_1\nlv_0 t destroy tower_2\n');
  t = RS64.shotLinkSet(t, 'lv_0', 't', null);
  assert.deepEqual(RS64.shotDestroyGet(t, 'lv_0', 't'), ['tower_1', 'tower_2']);
  assert.equal(RS64.shotDestroySet(t, 'lv_0', 't', []), '# mine\nlv_1 t destroy x\n');
});

const lv3 = async () => bytesOf(await rom.read('data/level/lv_3/dat'));
const itemNamed = (bytes, name) => RS64.parseDAT(new DataView(bytes.buffer)).items.find((x) => x.name === name);

await check('waveGet reads stock TIE gating', async () => {
  const b = await lv3();
  const dv = new DataView(b.buffer);

  assert.deepEqual(RS64.waveGet(dv, itemNamed(b, 'TIE_Attack_Madine_1')), { flag: 0x1D, counter: 0, atLeast: 0, gridSpawn: 0, path: 'Madine_Attack' });
  assert.ok(RS64.WAVE_FIELDS[0x0C] && RS64.WAVE_FIELDS[0x13] && RS64.WAVE_FIELDS[0x1F]);
  assert.ok(!RS64.WAVE_FIELDS[0x0D] && !RS64.WAVE_FIELDS[0x37] && !RS64.WAVE_FIELDS[0x26]);
  assert.equal(RS64.waveGet(dv, itemNamed(b, 'Wedge')), null);
});

await check('waveSet then waveGet round-trips and changes only those bytes', async () => {
  const b = await lv3();
  const it = itemNamed(b, 'TIE_Attack_Madine_1');
  const same = RS64.waveSet(b, it, { flag: 7, counter: 3, atLeast: 2 });

  assert.equal(same.length, b.length);

  for (let i = 0; i < b.length; i++)
    if (same[i] !== b[i])
      assert.ok(i >= it.offset + 0x60 && i < it.offset + 0x6C, `byte ${i - it.offset} changed`);

  assert.deepEqual(RS64.waveGet(new DataView(same.buffer), itemNamed(same, 'TIE_Attack_Madine_1')), {
    flag: 7,
    counter: 3,
    atLeast: 2,
    gridSpawn: 0,
    path: 'Madine_Attack'
  });

  const short = RS64.waveSet(b, it, { path: 'Ab' });

  assert.equal(short.length, b.length);
  assert.equal(RS64.waveGet(new DataView(short.buffer), itemNamed(short, 'TIE_Attack_Madine_1')).path, 'Ab');

  // A longer path grows the record; it keeps its index and every other item parses the same.
  const long = RS64.waveSet(b, it, { path: 'A_Much_Longer_Spline_Name_Than_Before', gridSpawn: 0 });
  const before = RS64.parseDAT(new DataView(b.buffer)).items;
  const after = RS64.parseDAT(new DataView(long.buffer)).items;

  assert.equal(after.length, before.length);

  const moved = after.find((x) => x.name === 'TIE_Attack_Madine_1');

  assert.equal(moved.index, it.index);
  assert.equal(RS64.waveGet(new DataView(long.buffer), moved).path, 'A_Much_Longer_Spline_Name_Than_Before');
  assert.deepEqual(after.filter((x) => x !== moved).map(strip), before.filter((x) => x.name !== 'TIE_Attack_Madine_1').map(strip));

  const ldv = new DataView(long.buffer);
  const odv = new DataView(b.buffer);

  for (let k = 0; k < 0x8C; k += 4)
    if (k !== 8)
      assert.equal(ldv.getUint32(moved.offset + k), odv.getUint32(it.offset + k), `word +${k.toString(16)}`);
});

await check('wave flags avoid the level\'s flags and reuse a wave\'s own', async () => {
  const b = bytesOf(await rom.read('data/level/lv_2/dat'));
  const used = RS64.levelUsedFlags(new DataView(b.buffer));

  assert.ok(used.has(128) && used.has(99) && used.has(1) && !used.has(127) && !used.has(0));
  assert.equal(RS64.waveFlagFor({}, 'Ambush', used), 127);
  assert.equal(RS64.waveFlagFor({ Ambush: 127 }, 'Ambush', used), 127);
  assert.equal(RS64.waveFlagFor({ Ambush: 127 }, 'Second', used), 126);
  assert.equal(RS64.waveFlagFor({ Old: 126 }, 'Old', new Set([126])), 126);

  const lv3b = await lv3();
  const lv3used = RS64.levelUsedFlags(new DataView(lv3b.buffer));

  assert.ok(lv3used.has(0x1D) && lv3used.has(40));
});

await check('an enemy copied from another level parses intact', async () => {
  const from = await lv3();
  const it = itemNamed(from, 'TIE_Attack_Madine_1');
  const fdv = new DataView(from.buffer);
  const to = bytesOf(await rom.read('data/level/lv_0/dat'));
  const out = RS64.datAddItem(to, 0, from.slice(it.offset, it.offset + fdv.getUint32(it.offset + 8)));
  const odv = new DataView(out.buffer);
  const copy = RS64.parseDAT(odv).items.filter((x) => x.type === 0).at(-1);

  assert.equal(strip(copy), strip(it));
  assert.deepEqual(RS64.waveGet(odv, copy), RS64.waveGet(fdv, it));
});

await check('a trigger whose enter block sets or clears a stock flag is not free for a wave', async () => {
  assert.equal(RS64.triggerWave({ flag: 0, value: 0 }, {}), 'free');
  assert.equal(RS64.triggerWave({ flag: 128, value: 1 }, { Ambush: 128 }), 'wave');
  assert.equal(RS64.triggerWave({ flag: 5, value: 1 }, { Ambush: 128 }), 'stock');
  assert.equal(RS64.triggerWave({ flag: 5, value: 0 }, {}), 'stock');
});

await check('datAddEnemy places a copied enemy with no wave and no path, whatever its source', async () => {
  const from = await lv3();
  const it = itemNamed(from, 'TIE_Attack_Madine_1');
  const fdv = new DataView(from.buffer);
  const to = bytesOf(await rom.read('data/level/lv_0/dat'));
  const out = RS64.datAddEnemy(to, from.slice(it.offset, it.offset + fdv.getUint32(it.offset + 8)), [1, 2, 3]);
  const odv = new DataView(out.buffer);
  const copy = RS64.parseDAT(odv).items.filter((x) => x.type === 0).at(-1);

  assert.deepEqual(copy.pos, [1, 2, 3]);
  assert.deepEqual(RS64.waveGet(odv, copy), { flag: 0, counter: 0, atLeast: 0, gridSpawn: 0, path: '-' });
  assert.ok(RS64.UNITS_ANY_LEVEL.has(0x0C) && RS64.UNITS_ANY_LEVEL.has(0x0F) && !RS64.UNITS_ANY_LEVEL.has(0x30));

  const placedTrooperDat = () => out;

  // A train copied into another level links to its own cars; removing a unit keeps what is left linked.
  const lc = bytesOf(await rom.read('data/level/lv_c/dat'));
  const withTrain = RS64.datAddTrain(to, lc, 0x34, [1, 2, 3]);
  const tv = new DataView(withTrain.buffer);
  const tUnits = RS64.parseDAT(tv).items.filter((x) => x.type === 0);
  const tFirst = RS64.parseDAT(new DataView(to.buffer)).items.filter((x) => x.type === 0).length;

  assert.equal(tUnits.length, tFirst + 5);
  assert.deepEqual(RS64.trainOf(tv, tFirst + 2), [0, 1, 2, 3, 4].map((k) => tFirst + k));
  assert.deepEqual(RS64.waveGet(tv, tUnits[tFirst]).flag, 0);

  const shifted = RS64.datRemoveUnit(withTrain, 0);
  const sv = new DataView(shifted.buffer);

  assert.deepEqual(RS64.trainOf(sv, tFirst + 1), [0, 1, 2, 3, 4].map((k) => tFirst - 1 + k));

  const noTrain = RS64.datRemoveUnit(withTrain, tFirst + 2);

  assert.equal(RS64.parseDAT(new DataView(noTrain.buffer)).items.filter((x) => x.type === 0).length, tFirst);

  // A new path must not wipe a name stored after the old one.
  const named = RS64.datNameItem(placedTrooperDat(), RS64.parseDAT(new DataView(placedTrooperDat().buffer)).items.filter((x) => x.type === 0).at(-1), 'A_Name');
  const namedUnit = () => RS64.parseDAT(new DataView(repathed.buffer)).items.filter((x) => x.type === 0).at(-1);
  const repathed = RS64.npcSetPath(named, RS64.parseDAT(new DataView(named.buffer)).items.filter((x) => x.type === 0).at(-1), 'a_path_longer_than_the_dash');

  assert.equal(namedUnit().name, 'A_Name');
  assert.equal(RS64.npcPathGet(new DataView(repathed.buffer), namedUnit()), 'a_path_longer_than_the_dash');

  // A World Devastator brings the gun records it names, and from another level its death effects stay behind.
  const lf = bytesOf(await rom.read('data/level/lv_f/dat'));
  const lfv = new DataView(lf.buffer);
  const dev = RS64.parseDAT(lfv).items.find((x) => x.type === 0 && x.sub === 0x37);
  const devRec = lf.slice(dev.offset, dev.offset + lfv.getUint32(dev.offset + 8));

  assert.ok(lfv.getUint32(dev.offset + 0x78) > 0);

  const devOut = RS64.datAddEnemy(to, devRec, [1, 1, 1], undefined, true);
  const devView = new DataView(devOut.buffer);

  assert.equal(devView.getUint32(RS64.parseDAT(devView).items.filter((x) => x.type === 0).at(-1).offset + 0x78), 0);

  const withGuns = RS64.datAddDevastatorGuns(devOut, lf, devRec);

  assert.ok(RS64.datLookup(withGuns, 'world_devastator_gun_instance') && RS64.datLookup(withGuns, 'world_devastator_gun_instance1'));
  assert.equal(RS64.parseDAT(new DataView(RS64.datAddDevastatorGuns(withGuns, lf, devRec).buffer)).items.length, RS64.parseDAT(new DataView(withGuns.buffer)).items.length);

  // Clashing textures get names of their own in their 16-byte slots, and can be put back.
  const hmtBytes = bytesOf(await rom.read('data/level/lv_1/opkg_HMT'));
  const hmtBefore = RS64.parseHMT(new DataView(hmtBytes.buffer)).textures;
  const renamed = RS64.hmtRenameTextures(hmtBytes, 'lv_1', new Set(['b_co2_hi_front', 'b_co2_hi_top']));
  const hmtAfter = RS64.parseHMT(new DataView(renamed.buffer)).textures;

  assert.equal(renamed.length, hmtBytes.length);
  assert.deepEqual(hmtAfter.map((t) => t.name).filter((n) => n.includes('~')).sort(), ['b_co2_hi_fron~1'.slice(0, 13) + '~1', 'b_co2_hi_top~1'].sort());
  assert.deepEqual(hmtAfter.map((t) => t.rgba.length), hmtBefore.map((t) => t.rgba.length));
  assert.ok(hmtAfter.every((t) => t.name.length <= 15));
  assert.deepEqual(RS64.hmtRestoreNames(renamed, hmtBytes), hmtBytes);

  // A model-named record reads its model; a stormtrooper has none.
  const ship = bytesOf(await rom.read('data/level/lv_2/dat'));
  const sv2 = new DataView(ship.buffer);

  assert.equal(RS64.unitModelName(sv2, RS64.parseDAT(sv2).items.find((x) => x.type === 0 && x.sub === 0x21)), 'v_crs_hi');

  const trooperDv = new DataView(to.buffer);

  assert.equal(RS64.unitModelName(trooperDv, RS64.parseDAT(trooperDv).items.find((x) => x.type === 0 && x.sub === 0x3B)), '');

  // A B soldier starts from a stormtrooper record, and a template's gate never comes along.
  const gated = bytesOf(await rom.read('data/level/lv_3/dat'));
  const gv = new DataView(gated.buffer);
  const power = RS64.parseDAT(gv).items.find((x) => x.type === 0 && x.sub === 0x4C);

  assert.ok(gv.getUint32(power.offset + 0x60) > 0);

  const placedPower = RS64.datAddEnemy(to, gated.slice(power.offset, power.offset + gv.getUint32(power.offset + 8)), [1, 1, 1]);
  const ppv = new DataView(placedPower.buffer);

  assert.equal(ppv.getUint32(RS64.parseDAT(ppv).items.filter((x) => x.type === 0).at(-1).offset + 0x60), 0);
  assert.equal(RS64.UNIT_RECORD_FROM[0x50], 0x3B);

  // A path-only unit takes the name it is given, past the end of the stock name if longer.
  const fDat = bytesOf(await rom.read('data/level/lv_f/dat'));
  const fDv = new DataView(fDat.buffer);
  const skimmer = RS64.parseDAT(fDv).items.find((x) => x.type === 0 && x.sub === 0x40);
  const stockPath = RS64.npcPathGet(fDv, skimmer);

  assert.ok(RS64.parseDAT(fDv).items.some((x) => x.type === 3 && x.name === stockPath));

  const longName = 'a_path_name_longer_than_any_stock_one_0123456';
  const onPath = RS64.datAddEnemy(to, fDat.slice(skimmer.offset, skimmer.offset + fDv.getUint32(skimmer.offset + 8)), [7, 8, 9], longName);
  const pathDv = new DataView(onPath.buffer);
  const pathUnit = RS64.parseDAT(pathDv).items.filter((x) => x.type === 0).at(-1);

  assert.equal(RS64.npcPathGet(pathDv, pathUnit), longName);
  assert.deepEqual(pathUnit.pos, [7, 8, 9]);

  // Turrets have no wave fields, so they are copied as they are.
  const d = bytesOf(await rom.read('data/level/lv_1/dat'));
  const turret = RS64.parseDAT(new DataView(d.buffer)).items.find((x) => x.type === 0 && x.sub === 0x0D);
  const placed = RS64.parseDAT(new DataView(RS64.datAddEnemy(to, d.slice(turret.offset, turret.offset + new DataView(d.buffer).getUint32(turret.offset + 8)), [4, 5, 6]).buffer)).items.filter((x) => x.type === 0).at(-1);

  assert.equal(placed.sub, 0x0D);
  assert.deepEqual(placed.pos, [4, 5, 6]);
});

await check('an odd-height texture repeats its last row instead of reading the next name', async () => {
  const t = RS64.parseHMT(await rom.read('data/imp_stuff/assboat_HMT')).textures.find((x) => x.name === 'scout_gunner');

  assert.equal(t.rows, 51);
  assert.deepEqual(t.rgba.slice(51 * 64 * 4, 52 * 64 * 4), t.rgba.slice(50 * 64 * 4, 51 * 64 * 4));
});

// A stock fly-at-the-player path event record (0x4E, no target), as the explorer's attack switch copies.
const stockAttack = async () => {
  const e = bytesOf(await rom.read('data/level/lv_e/dat'));
  const t = RS64.parseDAT(new DataView(e.buffer)).items.find((x) => x.type === 7 && x.sub === 0x4E && !x.pathEvent.target);

  return e.slice(t.offset, t.offset + new DataView(e.buffer).getUint32(t.offset + 8));
};

const splineTable = (dv, s) => {
  const n = dv.getUint32(s.offset + 0x1C);
  const fo = s.offset + dv.getUint32(s.offset + 0x20) + n * 12;

  return Array.from({ length: n - 2 }, (_, k) => dv.getFloat32(fo + k * 4));
};

await check('spline recompute matches stock on every path', async () => {
  let n = 0;

  for (const p of datLevels)
  {
    const b = bytesOf(await rom.read(p));
    const dv = new DataView(b.buffer);

    for (const s of RS64.parseDAT(dv).items.filter((x) => x.type === 3 && x.sub === 3 && x.points?.length >= 4))
    {
      const out = RS64.splineSetPoints(b, s, RS64.splinePoints(dv, s));
      const odv = new DataView(out.buffer);
      const o = RS64.parseDAT(odv).items.find((x) => x.type === 3 && x.index === s.index);

      assert.ok(Math.abs(odv.getFloat32(o.offset + 0x24) - dv.getFloat32(s.offset + 0x24)) <= 0.01 * dv.getFloat32(s.offset + 0x24) + 1e-3, `${p} ${s.name} length`);
      splineTable(odv, o).forEach((v, k) => assert.ok(Math.abs(v - splineTable(dv, s)[k]) < 0.01, `${p} ${s.name} k${k}`));
      n++;
    }
  }

  assert.ok(n > 600, `${n} paths`);
});

await check('dragging a path point recomputes length and table', async () => {
  const b = await lv3();
  const s = itemNamed(b, 'Madine_Attack');
  const dv = new DataView(b.buffer);
  const pts = RS64.splinePoints(dv, s);

  assert.deepEqual(pts[0].map((v) => +v.toFixed(2)), [7.93, -7.5, 134.52]);
  pts[4] = [pts[4][0] + 20, pts[4][1], pts[4][2]];

  const out = RS64.splineSetPoints(b, s, pts);
  const odv = new DataView(out.buffer);
  const o = itemNamed(out, 'Madine_Attack');

  assert.ok(odv.getFloat32(o.offset + 0x24) > dv.getFloat32(s.offset + 0x24) + 5);
  assert.deepEqual(RS64.splinePoints(odv, o).map((p) => p.map((v) => +v.toFixed(3))), pts.map((p) => p.map((v) => +v.toFixed(3))));

  const t = splineTable(odv, o);

  assert.equal(t[0], 0);
  assert.equal(t.at(-1), 1);

  for (let k = 1; k < t.length; k++)
    assert.ok(t[k] >= t[k - 1]);

  pts[3] = pts[2].slice();

  const flat = RS64.splineSetPoints(b, s, pts);
  const fdv = new DataView(flat.buffer);

  assert.ok(splineTable(fdv, itemNamed(flat, 'Madine_Attack')).every(Number.isFinite));
});

await check('adding and deleting path points keeps the path whole', async () => {
  const b = await lv3();
  const s = itemNamed(b, 'Madine_Attack');
  const dv = new DataView(b.buffer);
  const pts = RS64.splinePoints(dv, s);
  const ev = RS64.splineEvents(dv, s);
  const more = pts.slice();

  more.splice(2, 0, pts[2].map((v, a) => (v + pts[3][a]) / 2));

  const up = RS64.splineSetPoints(b, s, more);
  const udv = new DataView(up.buffer);
  const u = itemNamed(up, 'Madine_Attack');

  assert.equal(u.index, s.index);
  assert.deepEqual(RS64.splinePoints(udv, u).map((p) => p.map((v) => +v.toFixed(3))), more.map((p) => p.map((v) => +v.toFixed(3))));
  assert.equal(RS64.splineEvents(udv, u).nodes.length, ev.nodes.length);

  const t = splineTable(udv, u);

  assert.equal(t.length, more.length - 2);
  assert.equal(t[0], 0);
  assert.equal(t.at(-1), 1);
  lookupAll(up);

  const back = RS64.splineSetPoints(up, u, pts);
  const bdv = new DataView(back.buffer);

  assert.equal(RS64.splinePoints(bdv, itemNamed(back, 'Madine_Attack')).length, pts.length);
  assert.throws(() => RS64.splineSetPoints(b, s, pts.slice(0, 3)));
});

await check('path events stay where they were on the ground when points are added or deleted', async () => {
  let n = 0;

  for (const p of datLevels)
  {
    const b = bytesOf(await rom.read(p));
    const dv = new DataView(b.buffer);

    for (const s of RS64.parseDAT(dv).items.filter((x) => RS64.isFlightPath(x) && x.points.length >= 7 && RS64.splineEvents(dv, x).nodes.length >= 2))
    {
      const pts = RS64.splinePoints(dv, s);
      const ev = RS64.splineEvents(dv, s).nodes;
      const oldAt = RS64.splineAt(dv, s);
      const len = dv.getFloat32(s.offset + 0x24);
      const fewer = pts.filter((_, k) => k !== 3);
      const more = pts.slice();

      more.splice(3, 0, pts[3].map((v, a) => (v + pts[4][a]) / 2));

      for (const next of [fewer, more])
      {
        const out = RS64.splineSetPoints(b, s, next);
        const odv = new DataView(out.buffer);
        const o = RS64.parseDAT(odv).items.find((x) => x.type === 3 && x.index === s.index);
        const now = RS64.splineEvents(odv, o).nodes;
        const newAt = RS64.splineAt(odv, o);
        const sorted = [...now].map((x, k) => [ev[k].at, x.at]).sort((a, c) => a[0] - c[0]);

        for (let k = 1; k < sorted.length; k++)
          assert.ok(sorted[k][1] >= sorted[k - 1][1], `${p} ${s.name} order`);

        // Deleting a point reshapes the curve near it, so events there may move up to about a segment; elsewhere they stay put.
        ev.forEach((e, k) => assert.ok(Math.hypot(...newAt(now[k].at).map((v, a) => v - oldAt(e.at)[a])) <= Math.max(1, 0.15 * len), `${p} ${s.name} event ${k}`));
      }

      if (++n >= 20)
        break;
    }

    if (n >= 20)
      break;
  }

  assert.ok(n >= 5, `${n} paths with events`);
});

await check('a new path starts at the enemy, goes nowhere else and ends in an attack', async () => {
  const from = await lv3();
  const to = bytesOf(await rom.read('data/level/lv_0/dat'));
  const src = itemNamed(from, 'Madine_Attack');
  const attack = await stockAttack();
  const out = RS64.splineNew(from, src, to, { name: 'New_Path', at: [10, -5, 20], attack }).bytes;
  const dv = new DataView(out.buffer);
  const p = itemNamed(out, 'New_Path');
  const pts = RS64.splinePoints(dv, p);

  assert.equal(pts.length, 4);
  assert.deepEqual(pts[1].map((v) => +v.toFixed(3)), [10, -5, 20]);
  assert.ok(Math.hypot(...pts[2].map((v, a) => v - pts[1][a])) >= 10);
  assert.equal(RS64.splineAttackEnd(out, p), true);
  assert.equal(RS64.splineEvents(dv, p).nodes.length, 1);

  for (let k = 0; k < 8; k++)
    assert.equal(dv.getUint8(p.offset + dv.getUint32(p.offset + 0x60 + k * 16)), 0);

  assert.deepEqual(RS64.datLookup(out, 'New_Path'), { type: 3, index: p.index });
  lookupAll(out);
});

const eventSubs = (bytes, s) => {
  const items = RS64.parseDAT(new DataView(bytes.buffer)).items;

  return (s.events ?? []).map((e) => items.find((x) => x.type === 7 && x.index === e.trigger)).map((t) => (t.sub === 0x4E ? '78:' + t.pathEvent.target : t.sub));
};

// What each path fires, as the events' subtypes in order: unchanged for every path an edit doesn't touch.
const pathEventSubs = (bytes) => {
  const items = RS64.parseDAT(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).items;
  const t7 = new Map(items.filter((x) => x.type === 7).map((x) => [x.index, x.sub]));

  return new Map(items.filter((x) => x.type === 3).map((s) => [s.name, (s.events ?? []).map((e) => t7.get(e.trigger))]));
};

await check('a path event deletes from its path, and a path deletes with the events only it fires', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/dat'));
  const items = RS64.parseDAT(new DataView(orig.buffer)).items;
  const count = (bytes, type) => RS64.parseDAT(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).items.filter((x) => x.type === type).length;
  const path = items.find((x) => x.type === 3 && x.events?.length >= 2);
  const before = pathEventSubs(orig);

  assert.throws(() => RS64.datRemoveIndexed(orig, 7, path.events[0].trigger), /fires it/);

  const noEvent = RS64.datRemovePathEvent(orig, path.events[0].trigger);
  const after = pathEventSubs(noEvent);

  assert.equal(count(noEvent, 7), count(orig, 7) - 1);
  assert.deepEqual(after.get(path.name), before.get(path.name).slice(1));

  for (const [name, subs] of before)
    if (name !== path.name)
      assert.deepEqual(after.get(name), subs, name);

  const noPath = RS64.datRemovePath(orig, path.index);
  const left = pathEventSubs(noPath);

  assert.equal(count(noPath, 3), count(orig, 3) - 1);

  // An event another path also fires stays.
  const shared = new Set(items.filter((x) => x.type === 3 && x !== path).flatMap((s) => (s.events ?? []).map((e) => e.trigger)));

  assert.equal(count(noPath, 7), count(orig, 7) - new Set(path.events.map((e) => e.trigger).filter((t) => !shared.has(t))).size);
  assert.ok(!left.has(path.name));

  for (const [name, subs] of before)
    if (name !== path.name)
      assert.deepEqual(left.get(name), subs, name);
});

await check('a path takes a new event of any kind, with its values set and no conditions', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/dat'));
  const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const before = pathEventSubs(orig);
  const path = RS64.parseDAT(view(orig)).items.find((x) => x.type === 3 && x.events?.length >= 2);

  // A stock record of each kind, from whichever level has one.
  const stock = new Map();

  for (const p of [...rom.assets.keys()].filter((k) => /^data\/level\/lv_.\/dat$/.test(k)))
  {
    const dv = await rom.read(p);

    for (const t of RS64.parseDAT(dv).items.filter((x) => x.pathEvent && !stock.has(x.sub)))
      stock.set(t.sub, new Uint8Array(dv.buffer, dv.byteOffset + t.offset, dv.getUint32(t.offset + 8)).slice());
  }

  for (const sub of Object.keys(RS64.PATH_EVENT_VALUES).map(Number))
  {
    assert.ok(stock.has(sub), 'stock event ' + sub.toString(16));

    const out = RS64.splineAddEvent(orig, path, 0.5, RS64.pathEventBlank(stock.get(sub)));
    const items = RS64.parseDAT(view(out)).items;
    const now = items.find((x) => x.type === 3 && x.name === path.name);
    const added = items.filter((x) => x.type === 7).at(-1);
    const after = pathEventSubs(out);

    assert.equal(now.events.length, path.events.length + 1);
    assert.deepEqual(now.events.map((e) => e.at), [...path.events.map((e) => e.at), 0.5].sort((a, b) => a - b));
    assert.equal(now.events.find((e) => e.at === 0.5).trigger, added.index);
    assert.equal(added.sub, sub);
    assert.deepEqual([added.pathEvent.flag, added.pathEvent.counter, added.pathEvent.addCounter, added.pathEvent.setFlag], [0, 0, 0, 0]);

    for (const [name, subs] of before)
      if (name !== path.name)
        assert.deepEqual(after.get(name), subs, name);

    const [key, , kind] = RS64.PATH_EVENT_VALUES[sub][0];
    const set = RS64.pathEventSet(out, added, key, kind === 'f32' ? 2.5 : 1);

    assert.equal(RS64.pathEventGet(view(set), added)[key], kind === 'f32' ? 2.5 : 1);
    assert.equal(set.length, out.length);
  }
});

await check('a path copied from another level keeps its shape and safe events, under a findable unique name', async () => {
  const from = await lv3();
  const to = bytesOf(await rom.read('data/level/lv_0/dat'));
  const src = itemNamed(from, 'Madine_Attack');
  const name = RS64.uniqueName(to, 'Madine_Attack');

  assert.equal(name, 'Madine_Attack');

  const attack = await stockAttack();
  const { bytes, dropped } = RS64.splineCopy(from, src, to, { name, at: [10, -5, 20], attack });

  assert.equal(dropped, 0);

  // A copy with no continuation would run its craft off the end (a crash), so it ends in an attack on the player.
  assert.equal(RS64.splineAttackEnd(bytes, itemNamed(bytes, name)), true);

  const dv = new DataView(bytes.buffer);
  const copy = itemNamed(bytes, name);

  assert.deepEqual(RS64.datLookup(bytes, name), { type: 3, index: copy.index });

  const a = RS64.splinePoints(new DataView(from.buffer), src);
  const b = RS64.splinePoints(dv, copy);

  assert.deepEqual(b[1].map((v) => +v.toFixed(3)), [10, -5, 20]);
  b.forEach((p, k) => p.forEach((v, ax) => assert.ok(Math.abs(v - a[k][ax] - (b[1][ax] - a[1][ax])) < 1e-3)));

  // Continuation blocks no longer name Madine_Attack_2.
  for (let k = 0; k < 8; k++)
    assert.equal(dv.getUint8(copy.offset + dv.getUint32(copy.offset + 0x60 + k * 16)), 0);

  assert.equal(RS64.uniqueName(bytes, 'Madine_Attack'), 'Madine_Attack_2');

  // Names other files use (rules naming a deleted object) are skipped too.
  assert.equal(RS64.uniqueName(bytes, 'Madine_Attack', new Set(['Madine_Attack_2', 'Madine_Attack_3'])), 'Madine_Attack_4');
  lookupAll(bytes);

  // A path with events: kept ones point at copied items of the same kind, the others are dropped and counted.
  let found = false;

  for (const p of datLevels)
  {
    const f = bytesOf(await rom.read(p));

    for (const s of RS64.parseDAT(new DataView(f.buffer)).items.filter((x) => x.type === 3 && x.events?.length > 1))
    {
      const subs = eventSubs(f, s);
      const keep = subs.filter((x) => [0x1A, 0x1B, 0x1C, 0x23].includes(x) || x === '78:');

      if (!keep.length || keep.length === subs.length)
        continue;

      const r = RS64.splineCopy(f, s, to, { name: 'Copied_Path_X', at: [0, 0, 0] });

      assert.equal(r.dropped, subs.length - keep.length);
      assert.deepEqual(eventSubs(r.bytes, itemNamed(r.bytes, 'Copied_Path_X')), keep);
      found = true;
      break;
    }

    if (found)
      break;
  }

  assert.ok(found, 'a stock path with mixed events');
});

await check('the attack-at-end switch adds and removes one fly-at-player event', async () => {
  const b = await lv3();
  const s = itemNamed(b, 'Madine_Attack');
  const template = await stockAttack();

  assert.equal(RS64.splineAttackEnd(b, s), false);

  const on = RS64.splineSetAttackEnd(b, s, true, template);
  const so = itemNamed(on, 'Madine_Attack');

  assert.equal(RS64.splineAttackEnd(on, so), true);
  assert.deepEqual(eventSubs(on, so), ['78:']);
  assert.ok(Math.abs(so.events[0].at - RS64.PATH_ATTACK_AT) < 1e-6 && RS64.PATH_ATTACK_AT < 1);
  lookupAll(on);

  const off = RS64.splineSetAttackEnd(on, so, false);
  const sf = itemNamed(off, 'Madine_Attack');

  assert.equal(RS64.splineAttackEnd(off, sf), false);
  assert.equal(sf.events?.length ?? 0, 0);
});

await check('levels.json round-trips and a new level gets a unique plain folder', async () => {
  let levels = RS64.modLevelsParse('');

  assert.deepEqual(levels, []);

  const a = RS64.modLevelNew(levels, 'Dune Sea Ambush!', 0);

  assert.deepEqual(a, {
    id: 'dune_sea_ambush',
    title: 'Dune Sea Ambush!',
    description: '',
    template: 0,
    folder: 'dune_sea_ambush',
    medals: RS64.MEDALS_SIMPLE
  });

  levels = [a];
  assert.equal(RS64.modLevelNew(levels, 'dune sea ambush', 3).folder, 'dune_sea_ambush_2');
  assert.equal(RS64.modLevelNew([], 'Dune Sea Ambush', 3, undefined, new Set(['dune_sea_ambush'])).folder, 'dune_sea_ambush_2');

  const text = RS64.modLevelsWrite(levels);

  assert.deepEqual(RS64.modLevelsParse(text), levels);
  assert.deepEqual(RS64.modLevelsParse('not json'), []);
  assert.ok(RS64.modLevelNew([], 'x'.repeat(80), 1).folder.length <= 48);
});

await check('objectives wire units and triggers in the DAT and read back; re-applying clears the old wiring', async () => {
  const dv = await rom.read('data/level/lv_1/dat');
  const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const items = RS64.parseDAT(dv).items;
  const units = items.map((it, i) => [it, i]).filter(([it]) => RS64.isUnit(it)).map(([, i]) => i);
  const zone = items.findIndex((it) => it.type === 7 && it.sub === 0x19);

  const objs = [
    { text: 'Kill', goal: 'destroy', targets: units.slice(0, 3), voice: 93, camera: '' },
    { text: 'Go', goal: 'reach', targets: [zone] },
    { text: 'Guard', goal: 'protect', targets: [units[5]] },
    { text: 'Wait', goal: 'survive', seconds: 30, targets: [] },
  ];

  const a = RS64.objectivesApply(orig, null, objs);
  const adv = new DataView(a.bytes.buffer);

  assert.equal(a.bytes.length, orig.length);

  const [kill, go, guard, wait] = a.objectives;

  assert.equal(kill.count, 3);
  assert.equal(kill.voice, 93);
  assert.ok(!('camera' in kill));
  assert.ok(kill.counter >= 1 && kill.counter <= 128 && go.flag !== guard.flag);
  assert.deepEqual(RS64.objectiveTargets(adv, kill).map((it) => items.indexOf(items.find((x) => x.offset === it.offset))), units.slice(0, 3));
  assert.equal(RS64.objectiveTargets(adv, go).length, 1);
  assert.equal(RS64.objectiveTargets(adv, guard)[0].offset, items[units[5]].offset);
  assert.deepEqual(wait, { text: 'Wait', goal: 'survive', seconds: 30 });

  const b = RS64.objectivesApply(a.bytes, a.objectives, [{ text: 'Kill', goal: 'destroy', targets: [units[0]] }]);

  assert.equal(RS64.objectiveTargets(new DataView(b.bytes.buffer), b.objectives[0]).length, 1);
  assert.equal(RS64.objectiveTargets(new DataView(b.bytes.buffer), go).length, 0);
});

await check('deleting a zone or trigger keeps every path event and zone link on the same item', async () => {
  for (const lv of ['lv_0', 'lv_1', 'lv_f'])
  {
    const dv = await rom.read(`data/level/${lv}/dat`);
    const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
    const items = RS64.parseDAT(dv).items;
    const key = (it) => it && `${it.sub}:${it.name}:${it.pos.join(',')}`;
    const t7 = (list, i) => list.find((x) => x.type === 7 && x.index === i);
    const t6 = (list, i) => list.find((x) => x.type === 6 && x.index === i);
    const fired = new Set(items.filter((x) => x.type === 3).flatMap((x) => (x.events ?? []).map((e) => e.trigger)));
    const victims = [items.find((x) => x.type === 7 && !x.pathEvent && !fired.has(x.index)), items.find((x) => x.type === 6)].filter(Boolean);

    for (const v of victims)
    {
      const out = RS64.datRemoveIndexed(orig, v.type, v.index);
      const after = RS64.parseDAT(new DataView(out.buffer, out.byteOffset, out.byteLength)).items;
      const paths = (list) => list.filter((x) => x.type === 3).map((p) => (p.events ?? []).map((e) => key(t7(list, e.trigger))).join('|'));

      assert.deepEqual(paths(after), paths(items), `${lv} path events after deleting ${v.name}`);

      const links = (list) => list.filter((x) => x.type === 6 && x !== v && key(x) !== key(v)).map((z) => (z.zoneLinks ?? []).filter((i) => !(v.type === 6 && list === items && i === v.index)).map((i) => key(t6(list, i))).join('|'));

      assert.deepEqual(links(after), links(items), `${lv} zone links after deleting ${v.name}`);
    }

    const used = items.find((x) => x.type === 7 && fired.has(x.index));

    if (used)
      assert.throws(() => RS64.datRemoveIndexed(orig, 7, used.index), /fires it/);
  }
});

await check('a music region plays the picked cue on entry (slots 0-2 set, slot 3 kept)', async () => {
  const dv = await rom.read('data/level/lv_1/dat');
  const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const zone = RS64.parseDAT(dv).items.find((it) => it.type === 6 && it.sub === 0x10 && it.songs);
  const out = RS64.musicZoneSet(orig, zone, 41);
  const back = RS64.parseDAT(new DataView(out.buffer)).items.find((it) => it.offset === zone.offset);

  assert.deepEqual(back.songs, [41, 41, 41, zone.songs[3]]);
  assert.equal(out.length, orig.length);
});

await check('music cues: 49 songs, cue 2 = c1l1_theme, the level starting songs name cue-table songs', () => {
  const m = RS64.parseMusicCues(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));

  assert.equal(m.cues.length, 49);
  assert.deepEqual([m.cues[0].cue, m.cues[0].name], [2, 'c1l1_theme']);
  assert.equal(m.cues.at(-1).name, 'addtl');

  const songs = new Set(m.cues.map((c) => c.song));

  assert.ok(m.levelSongs.every((s) => songs.has(s)));
});

await check('naming an unnamed path event: the game finds it by name and its fields stay', async () => {
  const dv = await rom.read('data/level/lv_1/dat');
  const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const ev = RS64.parseDAT(dv).items.find((it) => it.pathEvent && !it.name);
  const out = RS64.datNameItem(orig, ev, 'rule_point_1');
  const back = RS64.parseDAT(new DataView(out.buffer)).items.find((it) => it.type === 7 && it.index === ev.index);

  assert.equal(back.name, 'rule_point_1');
  assert.deepEqual(back.pathEvent, ev.pathEvent);
  assert.equal(RS64.datLookup(out, 'rule_point_1').index, ev.index);
});

await check('rules round-trip and list their references', () => {
  const doc = RS64.rulesParse(JSON.stringify({
    version: 1,
    rules: [
      {
        when: 'enter',
        object: 'bridge',
        who: 'player',
        actions: [{ do: 'spawn', kind: 'TIE fighter', count: 3, path: 'tie_path' }, { do: 'camera', camera: 'cam1' }]
      },
      { when: 'start', actions: [{ do: 'destroy', unit: 'shuttle' }] }
    ]
  }));

  assert.equal(doc.rules.length, 2);
  assert.deepEqual(RS64.rulesParse(RS64.rulesWrite(doc)), doc);
  assert.deepEqual(RS64.ruleRefs(doc.rules[0]).map((r) => r.name), ['bridge', 'player', 'tie_path', 'cam1'].filter((n) => n !== 'player'));
  assert.deepEqual(RS64.ruleRefs(doc.rules[1]).map((r) => r.name), ['shuttle']);
  assert.deepEqual(RS64.rulesParse('not json'), { version: 1, rules: [] });

  // The same rules as rules.txt; "who" has no script form, so a rule with one does not convert.
  const strip = (d) => d.rules.map(({ line, ...r }) => r);
  const plain = { version: 1, rules: [{ ...doc.rules[0], who: undefined }, doc.rules[1]].map(({ who, ...r }) => r) };
  const text = RS64.rulesScriptWrite(plain);

  assert.match(text, /^when enter bridge\n {4}spawn kind=TIE fighter count=3 path=tie_path\n {4}camera cam1\nend\n/);
  assert.deepEqual(strip(RS64.rulesScriptParse(text)), plain.rules);
  assert.notDeepEqual(strip(RS64.rulesScriptParse(RS64.rulesScriptWrite(doc))), doc.rules);
});

await check('renaming an object rewrites every rule that names it', () => {
  const doc = RS64.rulesParse(JSON.stringify({
    version: 1,
    rules: [
      { when: 'enter', object: 'bridge', actions: [] },
      { when: 'leave', object: 'bridge', actions: [] },
      { when: 'start', actions: [{ do: 'destroy', unit: 'bridge' }] },
      { when: 'start', actions: [{ do: 'destroy', unit: 'other' }] }
    ]
  }));

  assert.equal(RS64.rulesRename(doc, 'bridge', 'bridge_2'), 3);
  assert.ok(!JSON.stringify(doc).includes('"bridge"'));
  assert.equal(doc.rules[3].actions[0].unit, 'other');
});

await check('renaming moves camera shot lines and the NPCs flying a path', async () => {
  const text = '# lv_3 bridge cam\nlv_3 bridge cam_a personal\nlv_3 t1 destroy bridge\nlv_3 t1 destroy other\nlv_4 bridge cam_a\n';
  const r = RS64.shotRename(text, 'lv_3', 'bridge', 'span');

  assert.equal(r.n, 2);
  assert.equal(r.text, '# lv_3 bridge cam\nlv_3 span cam_a personal\nlv_3 t1 destroy span\nlv_3 t1 destroy other\nlv_4 bridge cam_a\n');

  const b = await lv3();
  const dv = new DataView(b.buffer);
  const items = RS64.parseDAT(dv).items;
  const flown = items.filter((x) => RS64.npcPathField(x) && RS64.npcPathGet(dv, x) === 'Madine_Attack');

  assert.ok(flown.length > 0);

  const { bytes, npcs } = RS64.datRenameItem(b, itemNamed(b, 'Madine_Attack'), 'Madine_Run');

  assert.equal(npcs, flown.length);

  const odv = new DataView(bytes.buffer);
  const now = RS64.parseDAT(odv).items;

  assert.ok(!now.some((x) => x.name === 'Madine_Attack'));
  assert.deepEqual(RS64.datLookup(bytes, 'Madine_Run'), { type: 3, index: itemNamed(b, 'Madine_Attack').index });

  for (const f of flown)
    assert.equal(RS64.npcPathGet(odv, now.find((x) => x.type === f.type && x.index === f.index)), 'Madine_Run');

  lookupAll(bytes);
});

await check('renaming a path moves the continuation links of the paths leading into it', async () => {
  const b = bytesOf(await rom.read('data/level/lv_0/dat'));
  const p = itemNamed(b, 'WEDGE_Spline_02');
  const links = (bytes, name) => RS64.PATH_LINK_FIELDS.map((f) => RS64.nameListGet(new DataView(bytes.buffer), itemNamed(bytes, name), f)).flat();

  assert.ok(links(b, 'WEDGE_Spline_01').includes('WEDGE_Spline_02'));

  const r = RS64.datRenameItem(b, p, 'Wedge_Leg_2');

  assert.ok(r.links >= 1);
  assert.ok(links(r.bytes, 'WEDGE_Spline_01').includes('Wedge_Leg_2'));
  assert.ok(!links(r.bytes, 'WEDGE_Spline_01').includes('WEDGE_Spline_02'));
  assert.deepEqual(links(r.bytes, 'Wedge_Leg_2'), links(b, 'WEDGE_Spline_02'));
  lookupAll(r.bytes);
});

// What a path's craft do at its end, as resolveScriptedNameTokenList (0x800F3290) reads each slot: the kind and two floats before its names.
await check('a path\'s end choices read and write as the game tries them', async () => {
  const T = RS64.PATH_THEN;
  const then = (bytes, name) => RS64.pathThenGet(new DataView(bytes.buffer), itemNamed(bytes, name));
  const lv = async (n) => bytesOf(await rom.read(`data/level/lv_${n}/dat`));
  const b0 = await lv(0);

  // Wedge waits on Mos Eisley until flag 26, then flies on; the bombers always go on; lv_5's base runs count up; lv_2's interceptors pick at random.
  assert.deepEqual(then(b0, 'WEDGE_Spline_02'), { rows: [{ kind: T.flag, a: 26, b: 1, names: ['WEDGE_Spline_03'] }], otherwise: 'repeat' });
  assert.deepEqual(then(b0, 'TIE_Bomber_Spline_MAIN_01').rows, [{ kind: T.go, a: 0, b: 0, names: ['TIE_Bomber_Spline_MAIN_02'] }]);

  assert.deepEqual(then(await lv(5), 'r_combat_spline2').rows.map((r) => [r.kind, r.a, r.b, r.names[0]]), [
    [T.counter, 3, 1, 'r_combat_base1'],
    [T.counter, 3, 2, 'r_combat_base2'],
    [T.counter, 3, 3, 'r_combat_base3'],
    [T.counter, 3, 4, 'r_combat_base4']
  ]);

  assert.equal(then(await lv(2), 'Spline_AWing01_Start').rows[0].kind, T.random);
  assert.equal(then(await lv(1), 'bomber_special_convoy').otherwise, 'end');

  // Every stock path reads back the same after a rewrite. A few name missing paths (lv_5's combat runs, lv_e's 04 bombers), only behind a
  // flag or counter that never gets there.
  const broken = [];

  for (const p of datLevels)
  {
    const b = bytesOf(await rom.read(p));
    const items = RS64.parseDAT(new DataView(b.buffer)).items;

    for (const it of items.filter((x) => x.type === 3 && x.name))
    {
      const t = RS64.pathThenGet(new DataView(b.buffer), it);
      const out = RS64.pathThenSet(b.slice(), it, t);
      const k = RS64.pathThenBroken(new DataView(b.buffer), items, it);

      assert.deepEqual(then(out, it.name), t, `${p} ${it.name}`);

      if (k >= 0)
        broken.push(`${p.split('/')[2]}:${it.name}:${t.rows[k].kind}`);
    }
  }

  assert.ok(broken.length && broken.every((x) => x.endsWith(':' + T.counter) || x.endsWith(':' + T.flag)), broken.join(' '));

  // Next: always goes on to a path once nothing earlier holds, keeping the conditional rows; null drops it. Loop: off ends the craft, on repeats.
  const w2 = itemNamed(b0, 'WEDGE_Spline_02');
  const next = RS64.splineSetNext(b0.slice(), w2, 'WEDGE_Spline_05');

  assert.deepEqual(then(next, 'WEDGE_Spline_02').rows.map((r) => [r.kind, r.names[0]]), [[T.flag, 'WEDGE_Spline_03'], [T.go, 'WEDGE_Spline_05']]);
  assert.deepEqual(then(RS64.splineSetNext(next, itemNamed(next, 'WEDGE_Spline_02'), null), 'WEDGE_Spline_02').rows.length, 1);

  const off = RS64.splineSetLoop(b0.slice(), w2, false);

  assert.equal(then(off, 'WEDGE_Spline_02').otherwise, 'end');
  assert.ok(!RS64.splineLoops(new DataView(off.buffer), itemNamed(off, 'WEDGE_Spline_02')));
  assert.ok(RS64.splineLoops(new DataView(b0.buffer), w2));
  assert.equal(RS64.splineLoopBlocked(new DataView(b0.buffer), itemNamed(b0, 'TIE_Bomber_Spline_MAIN_01')), 'TIE_Bomber_Spline_MAIN_02');

  // A row going on to a missing path is the crash the editor flags.
  const bad = RS64.pathThenSet(b0.slice(), w2, { rows: [{ kind: T.go, names: ['No_Such_Path'] }], otherwise: null });

  assert.equal(RS64.pathThenBroken(new DataView(bad.buffer), RS64.parseDAT(new DataView(bad.buffer)).items, itemNamed(bad, 'WEDGE_Spline_02')), 0);
  lookupAll(next);
});

await check('a trigger area\'s set-off-by list is written as the stock count + "a|b" and follows a rename', async () => {
  let found = null;

  for (const p of datLevels)
  {
    const b = bytesOf(await rom.read(p));
    const items = RS64.parseDAT(new DataView(b.buffer)).items;
    const t = items.find((x) => x.activators?.length === 1 && x.activators[0] !== 'ply' && items.filter((u) => u.name === x.activators[0]).length === 1);

    if (t)
    {
      found = { b, t, unit: items.find((u) => u.name === t.activators[0]) };
      break;
    }
  }

  assert.ok(found, 'a stock trigger set off by one unit');

  const { b, t, unit } = found;
  const at = (bytes) => RS64.parseDAT(new DataView(bytes.buffer)).items.find((x) => x.type === t.type && x.index === t.index);
  const two = RS64.triggerSetActivators(b, t, ['ply', unit.name]);
  const dv = new DataView(two.buffer);
  const t2 = at(two);

  assert.deepEqual(t2.activators, ['ply', unit.name]);
  assert.equal(dv.getUint8(t2.offset + dv.getUint32(t2.offset + (t.sub === 0x18 ? 0x58 : 0x68))), 2);
  assert.equal(t2.radius, t.radius);
  lookupAll(two);

  const r = RS64.datRenameItem(b, unit, 'Renamed_Unit');

  assert.equal(r.triggers, RS64.parseDAT(new DataView(b.buffer)).items.filter((x) => x.activators?.includes(unit.name)).length);
  assert.deepEqual(at(r.bytes).activators, ['Renamed_Unit']);
});

await check('a rule whose object is gone is reported broken', async () => {
  const items = RS64.parseDAT(await rom.read('data/level/lv_1/dat')).items;

  const doc = RS64.rulesParse(JSON.stringify({
    version: 1,
    rules: [
      { when: 'enter', object: 'event_win_the_level', actions: [] },
      { when: 'destroyed', object: 'no_such_unit', actions: [] }
    ]
  }));

  assert.deepEqual(RS64.rulesBroken(doc, items), [{ rule: 1, field: 'object', name: 'no_such_unit' }]);
});

await check('RULE_WHENS offer only kinds that fit', () => {
  const on = (kind) => RS64.RULE_WHENS.filter((w) => w.on === kind).map((w) => w.when);

  assert.deepEqual(on('area'), ['enter', 'leave']);
  assert.deepEqual(on('unit'), ['destroyed', 'healthBelow']);
  assert.deepEqual(on('path'), ['pathPoint']);
  assert.ok(on('level').includes('start') && on('level').includes('after'));
  assert.equal(RS64.RULES_PATH('ice'), 'mod/assets/level/ice/rules.txt');
  assert.equal(RS64.RULES_JSON_PATH('ice'), 'mod/assets/level/ice/rules.json');
  assert.ok(RS64.RULE_ACTIONS.find((a) => a.do === 'spawn').params.some((p) => p.key === 'path' && p.picker === 'path'));
});

await check('rulesExtParse reads a mod\'s actions and events, skipping nameless ones', () => {
  const ext = RS64.rulesExtParse(JSON.stringify({
    actions: [
      { do: 'shake', label: 'Shake the camera', params: [{ key: 'seconds', picker: 'seconds' }, { key: 'how', picker: 'teleporter' }] },
      { label: 'no name' }
    ],
    events: [{ custom: 'mod.tripped', label: 'The tripwire is crossed' }, { custom: '' }],
  }), 'shaker');

  assert.deepEqual(ext, [
    {
      kind: 'action',
      name: 'shake',
      label: 'Shake the camera',
      mod: 'shaker',
      params: [{ key: 'seconds', picker: 'seconds' }, { key: 'how', picker: 'text' }]
    },
    { kind: 'event', name: 'mod.tripped', label: 'The tripwire is crossed', mod: 'shaker', params: [] },
  ]);

  assert.deepEqual(RS64.rulesExtParse('not json', 'x'), []);
});

await check('menuExtParse offers a mod\'s menu keys, conditions and config options, not its own exports', () => {
  const menu = JSON.stringify({ buttons: [
    { id: 'host', type: 'action', action: 'mp_host', label: { en: 'HOST GAME' }, requires: ['!mp_connected', 'config:own_opt', 'config:other:opt'] },
    { id: 'again', type: 'action', action: 'mp_host' },
    { id: 'own', type: 'toggle', toggle: '@demo_toggle' },
    { id: 'cfg', type: 'toggle', toggle: 'config:hard' },
    { id: 'page', type: 'submenu', page: 'p' }
  ] });

  const manifest = JSON.stringify({ id: 'mp_mod', config_schema: { options: [{ id: 'hard', name: 'Hard mode', type: 'Enum' }, { name: 'no id' }] } });

  assert.deepEqual(RS64.menuExtParse(menu, manifest, 'folder'), [
    { kind: 'action', name: 'mp_host', label: 'HOST GAME', mod: 'mp_mod' },
    { kind: 'condition', name: 'mp_connected', label: 'mp_connected', mod: 'mp_mod' },
    { kind: 'condition', name: 'config:other:opt', label: 'config:other:opt', mod: 'mp_mod' },
    { kind: 'condition', name: 'config:mp_mod:hard', label: 'Hard mode', mod: 'mp_mod' }
  ]);

  assert.deepEqual(RS64.menuExtParse('not json', null, 'x'), []);
  assert.deepEqual(RS64.menuExtParse(null, null, 'x'), []);
});

await check('zipUnpack reads a deflated zip like a .nrm, and zipRead still refuses it', async () => {
  const { deflateRawSync } = await import('node:zlib');
  const name = Buffer.from('mod.json');
  const body = Buffer.from(JSON.stringify({ id: 'packed' }));
  const packed = deflateRawSync(body);
  const local = Buffer.alloc(30);
  const dir = Buffer.alloc(46);
  const end = Buffer.alloc(22);

  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  dir.writeUInt32LE(0x02014b50, 0);
  dir.writeUInt16LE(8, 10);
  dir.writeUInt32LE(packed.length, 20);
  dir.writeUInt32LE(body.length, 24);
  dir.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + packed.length, 16);

  const zip = new Uint8Array(Buffer.concat([local, name, packed, dir, name, end]));
  const files = await RS64.zipUnpack(zip);

  assert.equal(new TextDecoder().decode(files.get('mod.json')), body.toString());
  assert.throws(() => RS64.zipRead(zip), /Compressed/);
});

await check('a mod action\'s object parameters are references too', () => {
  const ext = RS64.rulesExtParse(JSON.stringify({ actions: [{
    do: 'tow',
    params: [{ key: 'target', picker: 'unit' }, { key: 'force', picker: 'number' }]
  }] }), 'tower');
  const doc = { version: 1, rules: [{ when: 'start', actions: [{ do: 'tow', target: 'walker', force: 3 }] }] };

  assert.deepEqual(RS64.ruleRefs(doc.rules[0], ext), [{ field: 'actions.0.target', name: 'walker' }]);
  assert.deepEqual(RS64.ruleRefs(doc.rules[0]), []);
  assert.deepEqual(RS64.rulesBroken(doc, [{ name: 'other' }], ext), [{ rule: 0, field: 'actions.0.target', name: 'walker' }]);
  assert.equal(RS64.rulesRename(doc, 'walker', 'walker_2', ext), 1);
  assert.equal(doc.rules[0].actions[0].target, 'walker_2');
});

await check('a blank level keeps only the player start, on flat ground', async () => {
  const dv = await rom.read('data/level/lv_1/dat');
  const blank = RS64.datBlank(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice());
  const items = RS64.parseDAT(new DataView(blank.buffer, blank.byteOffset, blank.byteLength)).items;

  assert.deepEqual(items.map((it) => it.name), ['player_StartPosition']);

  const hv = await rom.read('data/level/lv_1/hmp');
  const flat = RS64.hmpFlat(new Uint8Array(hv.buffer, hv.byteOffset, hv.byteLength).slice());
  const g = RS64.hmpGrid(RS64.parseHMP(new DataView(flat.buffer, flat.byteOffset, flat.byteLength)));

  assert.ok(g.hts.every((h) => h === g.hts[0]));
});

await check('a mod level aliases its template folder and cutscenes, and an alias reads the template bytes', async () => {
  const al = RS64.modLevelAliases({ folder: 'dune', template: 0 }, rom.assets.keys());
  const map = new Map(al);

  assert.equal(map.get('data/level/dune/dat'), 'data/level/lv_0/dat');
  assert.equal(map.get('data/level/dune/hmp'), 'data/level/lv_0/hmp');
  assert.equal(map.get('data/cuts/dune_intro'), 'data/cuts/id0_intro');
  assert.equal(map.get('data/cuts/dune_extro'), 'data/cuts/id0_extro');
  assert.equal(map.get('data/level/dune/sky_HOB'), 'data/level/sky_0_HOB');
  assert.equal(map.get('data/level/dune/sky_HMT'), 'data/level/sky_0_HMT');
  assert.equal(new Map(RS64.modLevelAliases({ folder: 'k', template: 9 }, rom.assets.keys())).get('data/level/k/sky_HOB'), 'data/level/sky_8_HOB');

  // Every stock level gets its own sky slot, reading as the sky the game's loader gives it.
  const skies = new Map(RS64.stockSkyAliases(rom.assets.keys()));

  assert.equal(skies.get('data/level/lv_0/sky_HMT'), 'data/level/sky_0_HMT');
  assert.equal(skies.get('data/level/lv_9/sky_HOB'), 'data/level/sky_8_HOB');
  assert.equal(skies.get('data/level/lv_g/sky_HOB'), 'data/level/sky_0_HOB');
  assert.equal(skies.get('data/level/lv_h/sky_HOB'), 'data/level/sky_5_HOB');
  assert.equal(skies.get('data/level/lv_k/sky_HOB'), 'data/level/sky_1_HOB');
  assert.ok(![...map.keys()].some((k) => k.includes('lv_0_TEX') || k.startsWith('data/level/lv_1')));

  const r = RS64.openRom(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));

  for (const [to, from] of al)
    r.alias(to, from);

  assert.deepEqual(bytesOf(await r.read('data/level/dune/dat')), bytesOf(await r.read('data/level/lv_0/dat')));
  assert.equal(r.aliases.get('data/cuts/dune_intro'), 'data/cuts/id0_intro');

  // Templates 16-18 have no intro/extro of their own: none are aliased.
  assert.ok(!RS64.modLevelAliases({ folder: 'b', template: 16 }, rom.assets.keys()).some(([k]) => k.startsWith('data/cuts/')));
});

await check('shotLinkGet reads hand-written files', async () => {
  const t = '# c\r\nlv_0\tt\tcam_a\r\n\n  lv_0 t   cam_b  \nlv_2 only_two\n';

  assert.deepEqual(RS64.shotLinkGet(t, 'lv_0', 't'), { camera: 'cam_b', personal: false });
  assert.deepEqual(RS64.shotLinkGet('lv_0 t cam_c personal\nlv_0 u cam_d other\n', 'lv_0', 't'), { camera: 'cam_c', personal: true });
  assert.deepEqual(RS64.shotLinkGet('lv_0 u cam_d other\n', 'lv_0', 'u'), { camera: 'cam_d', personal: false });
  assert.equal(RS64.shotLinkGet(t, 'lv_2', 'only_two'), null);
  assert.equal(RS64.shotLinkGet('', 'lv_0', 't'), null);
});

await check('a project carries mod/camera_shots.txt with an empty original', async () => {
  const crc = RS64.crc32(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
  const p = 'mod/camera_shots.txt';
  const now = new TextEncoder().encode('lv_0 t cam_a\n');
  const history = RS64.createHistory();

  history.begin('Link');
  history.commit(p, new Uint8Array(0), now, 'Link');
  history.end();

  const bytes = RS64.projectWrite({ romCrc: crc, originals: new Map([[p, new Uint8Array(0)]]), current: new Map([[p, now]]), history });
  const back = await RS64.projectRead(bytes, crc, async () => new Uint8Array(0));

  assert.deepEqual([...back.current.get(p)], [...now]);
});

await check('stock crawls read from the ROM', async () => {
  const crawls = RS64.stockCrawls(RS64.parseFrontText(await rom.read('data/front_TXT')));

  assert.equal(crawls.length, 4);
  assert.deepEqual(crawls.map((c) => c.planet), [0, 1, 2, 3]);
  assert.equal(crawls[0].chapter, 'Chapter I');
  assert.equal(crawls[0].title, 'THE REBEL OPPOSITION');
  assert.ok(crawls[0].body.startsWith('Six months have passed') && !crawls[0].body.includes('*'));
  assert.equal(crawls[3].title, 'DARK EMPIRE');
  assert.equal(RS64.CRAWL_PLANETS.length, 4);
  assert.equal(RS64.CRAWL_PATH('shadows'), 'mod/assets/crawl/shadows/crawl.json');
});

await check('crawl json round trip', () => {
  const camera = [{ at: 0, pos: [0, 0, 0], rot: [0, 0, 0] }, { at: 88.5, pos: [0, 5, 1], rot: [20, 0, 0] }];
  const c = { chapter: 'Chapter V', title: 'SHADOWS', body: 'Text\n\nMore', planet: 'own', base: 2, replaces: 1, camera };

  assert.deepEqual(RS64.crawlParse(RS64.crawlWrite(c)), c);

  const s = { chapter: '', title: 'T', body: '', planet: 3, replaces: -1, camera: [] };

  assert.deepEqual(RS64.crawlParse(RS64.crawlWrite(s)), { ...s, base: 0 });

  const plain = JSON.parse(RS64.crawlWrite(s));

  assert.ok(!('base' in plain) && !('replaces' in plain) && !('camera' in plain));

  const none = { chapter: '', title: '', body: '', planet: 0, base: 0, replaces: -1, camera: [] };

  assert.deepEqual(RS64.crawlParse('not json'), none);
  assert.deepEqual(RS64.crawlParse('{"planet":9,"replaces":"x","title":5}'), none);

  // Camera keys: sorted by time, rotation optional, malformed ones dropped (as the host's parseCrawl).
  const keyed = RS64.crawlParse('{"camera":[{"at":5,"pos":[1,2,3]},{"at":1,"pos":[0,0,0],"rot":[1,2,3]},{"at":"x","pos":[1]}]}');

  assert.deepEqual(keyed.camera, [{ at: 1, pos: [0, 0, 0], rot: [1, 2, 3] }, { at: 5, pos: [1, 2, 3], rot: [0, 0, 0] }]);
});

await check('crawl camera eases between keys like the stock pan', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
  const stock = RS64.CRAWL_STOCK_CAMERA;

  near(RS64.crawlCameraAt(stock, 50).pos[1], 0);
  near(RS64.crawlCameraAt(stock, 85.5).pos[1], 0.625);
  near(RS64.crawlCameraAt(stock, 86.5).pos[1], 2.5);
  near(RS64.crawlCameraAt(stock, 200).pos[1], 5);
  near(RS64.crawlCameraAt([{ at: 0, pos: [0, 0, 0], rot: [0, 0, 0] }, { at: 2, pos: [0, 0, 0], rot: [40, 0, 0] }], 1).rot[0], 20);
});

await check('crawl font gaps', () => {
  assert.deepEqual(RS64.crawlFontGaps('Rebels & "spies"#'), ['&', '"', '#']);
  assert.deepEqual(RS64.crawlFontGaps("It's (5/6): fine!\n"), []);
});

await check('levels.json crawl by name', () => {
  assert.equal(RS64.modLevelsParse(RS64.modLevelsWrite([{ id: 'a', crawl: 'shadows' }]))[0].crawl, 'shadows');
});

await check('crawl lines in the starwars50 font', async () => {
  const font = RS64.crawlFont(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), await rom.read('data/fonts/starwars50'));

  assert.equal(font.cell, 64);
  assert.equal(font.pixels.length, (64 * 64 * 101) / 2);
  assert.equal(font.glyphs.get('A').width, 26);
  assert.equal(font.glyphs.get('A').index, 0);
  assert.ok(!font.glyphs.has('&'));
});

await check('crawl layout as buildModelViewerTextPage', async () => {
  const font = RS64.crawlFont(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), await rom.read('data/fonts/starwars50'));

  // W advances 36/64 = 0.5625, a space 0.28. The fourth word passes 7.7 and leaves the line 0.19 a space too wide, so it is re-broken
  // before it and the three words are justified to 8.7; the paragraph's last line stays left. Centred lines: x += (8.7 - W) / 2.
  const { glyphs, height } = RS64.crawlLayout(font, '*}A\n\n*{T\n\nWWWW WWWW WWWW WWWW WWWW');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);

  near(height, 7.2);

  const [chapter, title] = glyphs;
  const body = glyphs.slice(2);

  assert.deepEqual([chapter.ch, chapter.xs, chapter.ys, chapter.y], ['A', 0.869565, 0.769231, 0]);
  near(chapter.x, -0.0652174 / 2);
  assert.deepEqual([title.ch, title.xs, title.ys, title.y], ['T', 1.2, 1.8, 2.4]);
  near(title.x, 0.05);
  assert.deepEqual(body.map((g) => g.y), [...Array(12).fill(4.8), ...Array(8).fill(6)]);

  const gap = (8.7 - (2 * 2.53 + 3 * 0.5625)) / 2;

  near(body[0].x, -4.35);
  near(body[4].x, 2.53 + gap - 4.35);
  near(body[8].x, 2 * (2.53 + gap) - 4.35);
  near(body[12].x, -4.35);
  near(body[16].x, 2.53 - 4.35);
  assert.equal(body[0].glyph, font.glyphs.get('W').index);
});

await check('crawl backdrop JPEG has the stock layout', async () => {
  // The game's JFIF decoder takes what the stock backdrops use: baseline, Y 2x1 (4:2:2), one DQT and one DHT segment.
  const layout = (b) => {
    const out = [];

    for (let i = 2; i < b.length - 1;)
    {
      const m = b[i + 1];
      const len = (b[i + 2] << 8) | b[i + 3];

      out.push(m >= 0xC0 && m <= 0xC2 ? `sof${m - 0xC0}:${b[i + 9]}:${b[i + 11].toString(16)},${b[i + 14].toString(16)},${b[i + 17].toString(16)}:${(b[i + 5] << 8) | b[i + 6]}x${(b[i + 7] << 8) | b[i + 8]}` : m.toString(16));

      if (m === 0xDA)
        break;

      i += 2 + len;
    }

    return out.join(' ');
  };

  const stock = new Uint8Array((await rom.read('data/backdrop/planet_0')).buffer.slice(0));
  const rgba = new Uint8Array(640 * 128 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) & 255));
  const jpeg = RS64.encodeJpeg(rgba, 640, 128);

  assert.equal(layout(jpeg), layout(stock));
  assert.deepEqual([jpeg[0], jpeg[1], jpeg.at(-2), jpeg.at(-1)], [0xFF, 0xD8, 0xFF, 0xD9]);
});

await check('glyph pack round trip (RSG1, as lang_core.h parse_glyph_pack)', () => {
  // The fixture from docs/guides/modding-languages.md: U+30A2 width 3, space width 2, 4 x 2 cells.
  const bytes = new Uint8Array([0x52, 0x53, 0x47, 0x31, 0, 4, 0, 2, 0, 0, 0, 2, 0, 0, 0x30, 0xA2, 3, 0x12, 0x34, 0x56, 0x78, 0, 0, 0, 0x20, 2, 0, 0, 0, 0]);
  const pack = RS64.glyphPackParse(bytes);

  assert.equal(pack.cellW, 4);
  assert.equal(pack.cellH, 2);
  assert.deepEqual(pack.glyphs.map((g) => [g.cp, g.advance]), [[0x30A2, 3], [0x20, 2]]);
  assert.deepEqual([...pack.glyphs[0].pixels], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...RS64.glyphPackWrite(pack)], [...bytes]);

  // The host skips these: wrong magic, odd width, a length that does not match the count.
  assert.equal(RS64.glyphPackParse(new Uint8Array([0x52, 0x53, 0x47, 0x32, 0, 4, 0, 2, 0, 0, 0, 0])), null);
  assert.equal(RS64.glyphPackParse(new Uint8Array([0x52, 0x53, 0x47, 0x31, 0, 3, 0, 2, 0, 0, 0, 0])), null);
  assert.equal(RS64.glyphPackParse(bytes.subarray(0, bytes.length - 1)), null);
});

await check('game fonts from the font table 0x8009FC10', () => {
  const fonts = RS64.gameFonts(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
  const by = Object.fromEntries(fonts.map((f) => [f.name, f]));

  assert.deepEqual(fonts.map((f) => f.name).sort(), ['credits', 'hatten13', 'italic35', 'normal10', 'normal11', 'starwars50', 'subtitle12', 'subtitle20', 'subtitle8']);
  assert.deepEqual([by.italic35.cellW, by.italic35.cellH, by.italic35.drawn, by.italic35.count], [22, 35, 33, 54]);
  assert.deepEqual([by.subtitle8.cellW, by.subtitle8.cellH, by.subtitle8.drawn], [6, 12, 10]);
  assert.ok(by.italic35.extended && !by.starwars50.extended && !by.credits.extended);
  assert.equal(by.starwars50.charset[0], 'A');
});

await check('font file coverage from its cmap (formats 4 and 12)', () => {
  // A minimal sfnt with one cmap table: a format 4 subtable for A-C, and a format 12 one for U+30A2-U+30A3.
  const be = (n, v) => (n === 2 ? [v >> 8, v & 255] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);

  const f4 = [
    ...be(2, 4),
    ...be(2, 32),
    ...be(2, 0),
    ...be(2, 4),
    0,
    0,
    0,
    0,
    0,
    0,
    ...be(2, 0x43),
    ...be(2, 0xFFFF),
    0,
    0,
    ...be(2, 0x41),
    ...be(2, 0xFFFF),
    ...be(2, 1 - 0x41 + 65536),
    ...be(2, 1),
    ...be(2, 0),
    ...be(2, 0)
  ];

  const f12 = [...be(2, 12), 0, 0, ...be(4, 28), ...be(4, 0), ...be(4, 1), ...be(4, 0x30A2), ...be(4, 0x30A3), ...be(4, 5)];
  const cmap = [...be(2, 0), ...be(2, 2), ...be(2, 3), ...be(2, 1), ...be(4, 20), ...be(2, 3), ...be(2, 10), ...be(4, 20 + f4.length), ...f4, ...f12];

  const sfnt = new Uint8Array([
    ...be(4, 0x10000),
    ...be(2, 1),
    0,
    0,
    0,
    0,
    0,
    0,
    ...[0x63, 0x6D, 0x61, 0x70],
    ...be(4, 0),
    ...be(4, 28),
    ...be(4, cmap.length),
    ...cmap
  ]);

  const has = RS64.fontCovers(sfnt);

  assert.deepEqual([0x40, 0x41, 0x43, 0x44, 0x30A2, 0x30A3, 0x30A4].map(has), [false, true, true, false, true, true, false]);
  assert.equal(RS64.fontCovers(new Uint8Array([0x77, 0x4F, 0x46, 0x32])), null);
});

await check('language text characters', () => {
  const front = JSON.stringify({ 162: '★ START ★', 163: 'Ok' });
  const game = JSON.stringify({ 0: 'モス・アイズリー', 1: 'é' });

  assert.deepEqual(RS64.langChars([front, game, 'not json']), [0xE9, 0x2605, 0x30A2, 0x30A4, 0x30B9, 0x30BA, 0x30EA, 0x30E2, 0x30FB, 0x30FC].sort((a, b) => a - b));
});

await check('change kinds by path', () => {
  const k = RS64.modChangeKind;

  for (const p of ['data/level/lv_3/dat', 'data/cuts/intro_Barkhesh_3', 'data/backdrop/planet_0', 'data/medal_info', 'mod/levels.json', 'mod/camera_shots.txt', 'mod/assets/level/x/rules.json', 'mod/assets/crawl/x/crawl.json'])
    assert.equal(k(p), 'levels', p);

  for (const p of ['data/pl_crafts/xwing_HOB', 'data/weapons_HOB', 'data/part_spr', 'data/explo2_IMGS', 'data/smkexp_PAL', 'data/gnrc_stuff/wtrspray_HOB', 'data/imp_stuff/wrld_dvfx'])
    assert.equal(k(p), 'models', p);

  for (const p of ['data/sound/sdir_SND', 'data/speech', 'data/voice_TXT'])
    assert.equal(k(p), 'audio', p);

  assert.equal(k('mod/roguesq_menu.json'), 'ui');
  assert.equal(k('mod/menu_text.json'), 'ui');

  for (const p of ['mod/lang/front.json', 'mod/lang/glyphs/italic35.bin', 'mod/lang/glyphs/FONTS.txt'])
    assert.equal(k(p), 'fonts', p);

  // The hangar scene holds the ships, and a craft's HUD icon shows the craft, so both go with the models.
  for (const p of ['data/reb_stuff/atpt_walk', 'data/blueprints/xwing', 'data/frontend/hangar/dat', 'data/ov/ov_xwing', 'data/ov/1v_red_wing'])
    assert.equal(k(p), 'models', p);

  for (const p of ['data/ov/radar', 'data/frontend/factor/factor_HMT', 'data/ov/ov_font', 'data/ov/1v_2_torp', 'data/ov/ov_lockb', 'data/ov/ov_target'])
    assert.equal(k(p), 'ui', p);

  assert.equal(k('data/frontend/starwars/dat'), 'levels');
  assert.equal(k('data/fonts/italic35'), 'fonts');
  assert.equal(k('data/front_TXT'), 'other');
});

await check('sidecars are no kind', () => {
  assert.equal(RS64.modChangeKind('explorer/glyph-fonts.json'), null);
  assert.equal(RS64.modChangeKind('explorer/menu-groups.json'), null);
});

await check('items go to their kind or their group', () => {
  const plan = RS64.exportPlan(['data/level/lv_3/dat', 'data/sound/sdir_SND', 'menu:ds_open', 'menu:gyro'],
    { groups: [{ name: 'Gyro toggle' }], assign: { 'menu:gyro': 'Gyro toggle' } }, [], { levels: 'P - Levels', audio: 'P - Audio', ui: 'P - UI' });

  assert.deepEqual(plan.map((e) => [e.name, e.keys]), [
    ['P - Levels', ['data/level/lv_3/dat']],
    ['P - Audio', ['data/sound/sdir_SND']],
    ['P - UI', ['menu:ds_open']],
    ['Gyro toggle', ['menu:gyro']]
  ]);
});

await check('linked items export together', () => {
  const plan = RS64.exportPlan(['data/cuts/intro_X', 'data/pl_crafts/xwing_HOB'], { groups: [], assign: {} }, [['data/cuts/intro_X', 'data/pl_crafts/xwing_HOB']], { levels: 'L', models: 'M' });

  assert.equal(plan.length, 1);
  assert.equal(plan[0].name, 'L');
  assert.deepEqual(plan[0].keys, ['data/cuts/intro_X', 'data/pl_crafts/xwing_HOB']);
  assert.deepEqual(plan[0].merged, ['M']);
});

await check('anchor across groups is a link', () => {
  const menu = { buttons: [
    { id: 'a', menu: 'options' },
    { id: 'b', menu: 'options', after: 'a' },
    { id: 'p', type: 'submenu', page: 'pg', menu: 'options' },
    { id: 'c', menu: 'pg' }
  ] };

  assert.deepEqual(RS64.menuLinks(menu).sort(), [['menu:b', 'menu:a'], ['page:pg', 'menu:p']].sort());
});

await check('deleted group returns changes to their kind', () => {
  const plan = RS64.exportPlan(['menu:gyro'], { groups: [], assign: { 'menu:gyro': 'Gone' } }, [], { ui: 'U' });

  assert.deepEqual(plan.map((e) => e.name), ['U']);
});

await check('menu file round trip keeps unknown fields', () => {
  for (const mod of ['display-settings', 'multiplayer-native', 'quit-prompt', 'native-demo'])
  {
    const text = readFileSync(new URL(`../../../../mods/${mod}/roguesq_menu.json`, import.meta.url), 'utf8');
    const { doc, error } = RS64.menuParse(text);

    assert.equal(error, null, mod);
    assert.deepEqual(RS64.menuParse(RS64.menuWrite(doc)).doc, JSON.parse(text), mod);
  }

  assert.deepEqual(RS64.menuParse('').doc, { buttons: [] });
  assert.ok(RS64.menuParse('{ "buttons": 3 }').error);
  assert.ok(RS64.menuParse('{ nope').error);
});

await check('layout replaces and anchors like the game', () => {
  const gs = ['auto_roll', 'auto_level', 'free_camera', 'crosshairs', 'high_resolution', 'restore_defaults', 'back'].map((alias) => ({ alias, label: { en: alias } }));
  const doc = { buttons: [{ id: 'ds', menu: 'game_settings', replace: 'high_resolution' }, { id: 'x', menu: 'game_settings', after: 'auto_roll' }] };
  const { rows } = RS64.menuLayout(doc, 'game_settings', gs, () => true, 8);

  assert.deepEqual(rows.map((r) => r.alias ?? r.id), ['auto_roll', 'x', 'auto_level', 'free_camera', 'crosshairs', 'ds', 'restore_defaults', 'back']);
});

// The menu guide's quick start anchors after high_resolution, which the shipped display-settings mod replaces.
await check('an anchor to a replaced or hidden entry lands where it stood', () => {
  const gs = ['auto_roll', 'auto_level', 'free_camera', 'crosshairs', 'high_resolution', 'restore_defaults', 'back'].map((alias) => ({ alias, label: { en: alias } }));

  const doc = {
    hide: { game_settings: ['auto_level'] },
    buttons: [
      { id: 'ds', menu: 'game_settings', replace: 'high_resolution' },
      { id: 'fs', menu: 'game_settings', after: 'high_resolution' },
      { id: 'al', menu: 'game_settings', before: 'auto_level' }
    ]
  };

  const { rows } = RS64.menuLayout(doc, 'game_settings', gs, () => true, 8);

  assert.deepEqual(rows.map((r) => r.alias ?? r.id), ['auto_roll', 'al', 'free_camera', 'crosshairs', 'ds', 'fs', 'restore_defaults', 'back']);
});

await check('layout drops spacers then cuts at 8', () => {
  const nat = [...Array(7)].map((_, i) => ({ alias: 'n' + i, label: { en: 'N' + i } }));

  nat.splice(3, 0, { alias: null, label: { en: '' }, spacer: true });

  const doc = { buttons: [{ id: 'a', menu: 'options' }, { id: 'b', menu: 'options' }] };
  const { rows, dropped } = RS64.menuLayout(doc, 'options', nat, () => true, 8);

  assert.equal(rows.length, 8);
  assert.ok(!rows.some((r) => r.native && !r.alias));
  assert.deepEqual(dropped.map((r) => r.id), ['b']);
});

await check('layout hides, requires, index and button anchors', () => {
  const nat = [{ alias: 'start', label: { en: 'START' } }, { alias: 'options', label: { en: 'OPTIONS' } }];
  const doc = { hide: { main_menu: ['options'] }, buttons: [{ id: 'q', menu: 'main_menu', requires: 'desktop' }] };

  assert.deepEqual(RS64.menuLayout(doc, 'main_menu', nat, (c) => c !== 'desktop', 8).rows.map((r) => r.alias ?? r.id), ['start']);

  const doc2 = { buttons: [
    { id: 'a', menu: 'main_menu' },
    { id: 'b', menu: 'main_menu', before: 'a' },
    { id: 'c', menu: 'main_menu', index: 0 },
    { id: 'd', menu: 'main_menu', requires: ['desktop', 'x'] }
  ] };

  assert.deepEqual(RS64.menuLayout(doc2, 'main_menu', nat, (c) => c === 'desktop', 8).rows.map((r) => r.alias ?? r.id), ['c', 'start', 'options', 'b', 'a']);
});

await check('subset keeps only its buttons and their hides', () => {
  const doc = { '//': 'c', hide: { options: ['x'], pause: ['y'] }, buttons: [{ id: 'a', menu: 'options' }, { id: 'b', menu: 'pg' }] };

  assert.deepEqual(RS64.menuWriteSubset(doc, new Set(['a'])), { '//': 'c', hide: { options: ['x'] }, buttons: [{ id: 'a', menu: 'options' }] });
});

await check('buttons without an id still export', () => {
  const doc = { buttons: [{ menu: 'options', label: 'A' }, { id: 'b', menu: 'options' }, { menu: 'options', label: 'C' }] };
  const keys = RS64.menuItemKeys(doc);

  assert.equal(new Set(keys).size, 3);
  assert.deepEqual(RS64.menuWriteSubset(doc, (b) => RS64.menuItemKey(doc, b) === keys[2]).buttons, [{ menu: 'options', label: 'C' }]);
  assert.deepEqual(RS64.menuWriteSubset(doc, new Set(['b'])).buttons, [{ id: 'b', menu: 'options' }]);
});

await check('menu files merge like the game layers mods', () => {
  const a = {
    '//': 'a',
    hide: { options: ['passcodes'] },
    titles: { options: { label: 'A' } },
    buttons: [
      { id: 'x', label: 'X1' },
      { id: 'y', label: 'Y' },
      { label: 'anon' }
    ]
  };

  const b = {
    hide: { options: ['biographies'], main_menu: ['options'] },
    titles: { options: { label: 'B' }, game_settings: { y: 0 } },
    buttons: [{ id: 'x', label: 'X2' }, { id: 'z' }]
  };

  const m = RS64.menuMerge([a, b]);

  assert.deepEqual(m.buttons, [{ id: 'x', label: 'X2' }, { id: 'y', label: 'Y' }, { label: 'anon' }, { id: 'z' }]);
  assert.deepEqual(m.hide, { options: ['passcodes', 'biographies'], main_menu: ['options'] });
  assert.deepEqual(m.titles, { options: { label: 'B' }, game_settings: { y: 0 } });
  assert.equal(m['//'], 'a');
  assert.deepEqual(RS64.menuMerge([a]), a);
});

await check('menu font gaps', () => {
  assert.deepEqual(RS64.menuFontGaps('DISPLAY: ON'), []);
  assert.deepEqual(RS64.menuFontGaps('Draw (x)'), ['r', 'a', 'w', '(', 'x', ')']);
  assert.deepEqual(RS64.menuFontGaps('AUFLÖSUNG <>'), []);
});

await check('native menus match the game', () => {
  // kNativeAliases / pause_native_alias in src/game/menus/menu_layout.h
  const cpp = {
    main_menu: ['start', 'options'],
    options: ['biographies', 'elite_rogues', 'passcodes', 'game_settings', 'sound_settings', 'controller_settings', 'back'],
    game_settings: ['auto_roll', 'auto_level', 'free_camera', 'crosshairs', 'high_resolution', 'restore_defaults', 'back'],
    pause_game_settings: ['auto_roll', 'auto_level', 'free_camera', 'crosshairs', 'displays', 'cockpit', 'back'],
    controller_settings: ['back'],
  };

  for (const [menu, names] of Object.entries(cpp))
    assert.deepEqual(RS64.NATIVE_MENUS[menu].entries.map((e) => e.alias).filter(Boolean), names, menu);

  assert.deepEqual(RS64.NATIVE_MENUS.game_settings.entries.map((e) => e.label.en), ['AUTO ROLL: ON', 'AUTO LEVEL: ON', 'FREE CAMERA: ON', 'CROSSHAIRS: ON', 'HIGH RESOLUTION', '', 'RESTORE DEFAULT SETTINGS', 'BACK']);
  assert.equal(RS64.NATIVE_MENUS.options.entries[3].spacer, true);
  assert.equal(RS64.NATIVE_MENUS.options.max, 12);
  assert.equal(RS64.NATIVE_MENUS.pause_game_settings.max, 16);
  assert.equal(RS64.NATIVE_MENUS.controller_settings.locked, undefined);
  assert.equal(RS64.NATIVE_MENUS.controller_settings.entries[0].y, 283);
  assert.equal(RS64.NATIVE_MENUS.pause.limit, undefined);
  assert.deepEqual(RS64.NATIVE_MENUS.pause.entries.map((e) => e.alias).filter(Boolean), ['continue', 'abort_level', 'game_settings', 'sound_settings']);
  assert.equal(RS64.NATIVE_MENUS.sound_settings.limit, 'slider');
});

await check('pause root takes buttons anywhere below the objectives', () => {
  const doc = { hide: { pause: ['abort_level'] }, buttons: [{ id: 'a', menu: 'pause' }, { id: 'b', menu: 'pause', before: 'continue' }] };
  const rows = RS64.menuLayout(doc, 'pause', RS64.NATIVE_MENUS.pause.entries, () => true, 16).rows;

  assert.deepEqual(rows.slice(6).map((r) => r.alias ?? r.id), ['b', 'continue', 'game_settings', 'sound_settings', 'a']);
});

await check('pause game settings puts unplaced buttons above BACK', () => {
  const doc = { buttons: [
    { id: 'a', menu: 'pause_game_settings' },
    { id: 'b', menu: 'pause_game_settings' },
    { id: 'c', menu: 'pause_game_settings', replace: 'cockpit' }
  ] };

  const rows = RS64.menuLayout(doc, 'pause_game_settings', RS64.NATIVE_MENUS.pause_game_settings.entries, () => true, 16).rows;

  assert.deepEqual(rows.map((r) => r.alias ?? r.id ?? '-'), ['-', 'auto_roll', 'auto_level', 'free_camera', 'crosshairs', 'displays', 'c', 'a', 'b', 'back']);
});

await check('defaults merge by id', () => {
  const doc = RS64.menuWithDefaults({ buttons: [{ id: 'quit', menu: 'main_menu', label: 'LEAVE' }, { id: 'x', menu: 'options' }] });

  assert.deepEqual(doc.buttons.map((b) => b.id), ['language', 'mods', 'quit', 'pause_quit', 'x']);
  assert.equal(doc.buttons[2].label, 'LEAVE');
  assert.equal(RS64.MENU_DEFAULT_BUTTONS.find((b) => b.id === 'mods')?.page, 'mods');

  const main = RS64.menuLayout(RS64.menuWithDefaults({ buttons: [] }), 'main_menu', RS64.NATIVE_MENUS.main_menu.entries, () => true, 8).rows.map((r) => r.alias ?? r.id);

  assert.deepEqual(main, ['start', 'options', 'mods', 'quit']);

  const plain = RS64.menuLayout(RS64.menuWithDefaults({ buttons: [] }), 'options', RS64.NATIVE_MENUS.options.entries, () => true, 8).rows.map((r) => r.alias ?? r.id);

  assert.deepEqual(plain, ['biographies', 'elite_rogues', 'passcodes', 'game_settings', 'sound_settings', 'controller_settings', 'language', 'back']);

  const full = RS64.menuLayout(doc, 'options', RS64.NATIVE_MENUS.options.entries, () => true, 8);

  assert.deepEqual(full.rows.map((r) => r.alias ?? r.id), ['biographies', 'elite_rogues', 'passcodes', 'game_settings', 'sound_settings', 'controller_settings', 'back', 'language']);
  assert.deepEqual(full.dropped.map((r) => r.id), ['x']);

  // A dropped spacer gives the natives below it back the 10 px the game pulled them up (rebuild_frontend_menu's lift).
  assert.deepEqual(full.rows.filter((r) => r.native).map((r) => r.y ?? 0), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(RS64.menuLayout({ buttons: [] }, 'options', RS64.NATIVE_MENUS.options.entries, () => true, 8).rows.map((r) => r.y ?? 0), [0, 0, 0, 0, -10, -10, -10, -10]);
});

await check('every icon the explorer names has its SVG file', async () => {
  const { readdirSync, existsSync } = await import('node:fs');
  const dir = new URL('../', import.meta.url);
  const sources = readdirSync(dir).filter((f) => /\.(js|html)$/.test(f)).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
  const names = new Set();

  // The icon argument of setEditIcon / iconButton / iconImg / the panels' tool helpers (a name, or cond ? 'a' : 'b'), data-icon attributes,
  // marker kinds, and the audio player's set.
  const arg = /(?:setEditIcon\((?:\$\('\w+'\)|\w+), |iconButton\(|iconImg\(|\btool\()((?:\w+ \? )?'\w+'(?: : '\w+')?)/g;

  for (const m of sources.matchAll(arg))
    for (const n of m[1].matchAll(/'(\w+)'/g))
      names.add(n[1]);

  for (const m of sources.matchAll(/data-icon="(\w+)"/g))
    names.add(m[1]);

  for (const m of sources.matchAll(/\bicon: '([a-z]+)'/g))
    names.add('markers/' + m[1]);

  for (const n of ['loop', 'play', 'pause', 'stop', 'speaker', 'muted', 'solo'])
    names.add(n);

  assert.ok(names.size > 40, `only ${names.size} names found`);
  assert.deepEqual([...names].filter((n) => !existsSync(new URL(`icons/${n}.svg`, dir))), []);
});

await check('water fields read the stock levels and round-trip', async () => {
  const u8 = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const corellia = u8(await rom.read('data/level/lv_3/dat'));
  const dry = u8(await rom.read('data/level/lv_0/dat'));

  assert.deepEqual(RS64.datWaterGet(corellia), { on: true, level: 122, waves: 4, speed: 0.75 });
  assert.equal(RS64.datWaterGet(dry).on, false);

  RS64.datWaterSet(dry, { on: true, level: -20, waves: 3, speed: 0.5 });
  assert.deepEqual(RS64.datWaterGet(dry), { on: true, level: -20, waves: 3, speed: 0.5 });

  RS64.datWaterSet(dry, { on: false, level: -20, waves: 3, speed: 0.5 });
  assert.equal(RS64.datWaterGet(dry).on, false);
});

await check('a blank walker level is flat at its start\'s ground, low enough for an AT-ST to walk', async () => {
  const hmp = new Uint8Array((await rom.read('data/level/lv_k/hmp')).buffer).slice();
  const start = RS64.parseDAT(await rom.read('data/level/lv_k/dat')).items.find((x) => x.name === 'player_StartPosition');
  const scale = new DataView(hmp.buffer).getFloat32(0x10);
  const before = RS64.hmpGrid(RS64.parseHMP(new DataView(hmp.buffer)));
  const at = { x: start.pos[0], z: start.pos[2] };
  const heights = RS64.hmpGrid(RS64.parseHMP(new DataView(RS64.hmpFlat(hmp, null, at).buffer))).hts;
  const under = before.hts[Math.round(at.z * 2) * before.W + Math.round(at.x * 2)];

  assert.ok(heights.every((h) => h === under), `flat at ${heights[0]}, start ground ${under}`);

  // advancePlayerAtStLocomotion refuses ground above y 0.8 (Y down).
  assert.ok(under * scale >= 0.8, `ground y ${under * scale}`);
});

await check('a blank Calamari stays above its water', async () => {
  const hmp = new Uint8Array((await rom.read('data/level/lv_f/hmp')).buffer).slice();
  const heights = RS64.hmpGrid(RS64.parseHMP(new DataView(RS64.hmpFlat(hmp, 122).buffer))).hts;

  assert.ok(heights.every((h) => h === 121), `flat at ${heights[0]}`);
});

await check('painted levels export their paint files raw and their HMP and _TEX as patches', async () => {
  const bytesOf2 = async (p) => new Uint8Array((await rom.read(p)).buffer.slice(0));
  const red = new Uint8Array(64 * 64 * 4);

  for (let i = 0; i < 4096; i++)
    red.set([248, 0, 0, 255], i * 4);

  const files = [];

  for (const id of ['1', '3'])
  {
    const dir = `data/level/lv_${id}`;
    const hmp = await bytesOf2(dir + '/hmp');
    const tex = await bytesOf2(dir + '_TEX');
    const bank = await rom.read('data/level/tex');

    const out = RS64.paintApply({
      hmp,
      tex,
      paint: new Uint8Array(0),
      grid: RS64.hmpGrid(RS64.parseHMP(new DataView(hmp.buffer))),
      bank,
      cells: new Map([[7, red]])
    });

    const paintFile = RS64.modAssetFile(RS64.paintPath(dir), null, out.paint);
    const hmpFile = RS64.modAssetFile(dir + '/hmp', hmp, out.hmp);
    const texFile = RS64.modAssetFile(dir + '_TEX', tex, out.tex);

    assert.equal(paintFile.name, `assets/level/lv_${id}_PAINT`);
    assert.deepEqual(paintFile.data, out.paint);
    assert.equal(hmpFile.name, `assets/level/lv_${id}/hmp.bps`);
    assert.deepEqual(applyBPS(hmp, hmpFile.data), out.hmp);
    assert.equal(texFile.name, `assets/level/lv_${id}_TEX.bps`);
    assert.deepEqual(applyBPS(tex, texFile.data), out.tex);
    files.push(paintFile.name, hmpFile.name, texFile.name);
  }

  assert.equal(new Set(files).size, 6);
});

await check('a grown map keeps the old ground and lights in place and continues the edge heights', async () => {
  const orig = bytesOf(await rom.read('data/level/lv_0/hmp'));
  const out = RS64.hmpResize(orig, 128, 120);
  const a = RS64.hmpGrid(RS64.parseHMP(new DataView(orig.buffer, orig.byteOffset, orig.length)));
  const ov = new DataView(out.buffer);
  const b = RS64.hmpGrid(RS64.parseHMP(ov));
  const at = (g, X, Y) => g.hts[Y * g.W + X];

  assert.deepEqual([b.w, b.h, b.W, b.H], [128, 120, 513, 481]);

  for (let Y = 0; Y < a.H; Y++)
    for (let X = 0; X < a.W; X++)
      assert.equal(at(b, X, Y), at(a, X, Y));

  assert.equal(at(b, 400, 30), at(a, a.W - 1, 30));
  assert.equal(at(b, 30, 400), at(a, 30, a.H - 1));
  assert.equal(at(b, 500, 470), at(a, a.W - 1, a.H - 1));

  const lights = (dv) => [...new Uint8Array(dv.buffer, dv.byteOffset + dv.getUint32(0x20), dv.getUint32(0x1C) - dv.getUint32(0x20))].join();
  const od = new DataView(orig.buffer, orig.byteOffset, orig.length);

  assert.equal(lights(ov), lights(od));
  assert.equal(ov.getUint32(0x20) % 4, 0);
  assert.throws(() => RS64.hmpResize(orig, 64, 72));
});

// A ship's special-button clip is written in the game's own model-animation format, so every stock clip must survive a parse/write.
await check('stock model animations write back byte for byte', async () => {
  const clips = ['reb_stuff/atpt_walk', 'reb_stuff/atpt_start', 'reb_stuff/atpt_stop', 'imp_stuff/atst_walk', 'imp_stuff/atst_stop', 'imp_stuff/atst_start', 'imp_stuff/atat_walk', 'imp_stuff/atat_die', 'imp_stuff/atat_start', 'imp_stuff/atat_stop'];

  for (const c of clips)
  {
    const dv = await rom.read('data/' + c);
    const orig = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);

    assert.deepEqual(RS64.writeAnim(RS64.parseAnim(dv)), orig, c);
  }
});

// A glTF clip baked for a ship: a part's turn and move come through the import's half turn and scale, other parts hold their rest pose.
await check('a ship clip bakes part turns and moves into the model\'s space', async () => {
  const hob = RS64.parseHOB(await rom.read('data/pl_crafts/xwing_HOB'));
  const obj = hob.objects[0];
  const tris = [{ p: [[-1, -1, -2], [1, 1, 2], [0, 0, 0]] }];
  const placement = RS64.craftImportPlacement(hob, tris, true, 0);
  const deg = (10 * Math.PI) / 360;

  const parts = new Map([[
    obj.nodeNames.get('wngrot_a'),
    {
      origin: [0, 0, 0],
      samples: [
        { t: 0, q: [0, 0, 0, 1], d: [0, 0, 0] },
        { t: 1, q: [0, 0, Math.sin(deg), Math.cos(deg)], d: [0, 0.5, 0] },
      ]
    }
  ]]);

  const clip = RS64.parseAnim(new DataView(RS64.craftClipBake(obj, placement, parts).buffer));

  assert.equal(clip.tracks.length, obj.nodes.length - 1);
  assert.deepEqual(clip.tracks[0].times, [0, 1]);
  assert.ok(Math.abs(clip.tracks[0].rot[1][2] - Math.sin(deg)) < 1e-3 && Math.abs(clip.tracks[0].rot[1][3] - Math.cos(deg)) < 1e-3, 'a turn about z keeps its sign through the +Z half turn');
  assert.ok(clip.tracks[0].pos[1][1] < -1, 'an upward move points down in the model (y is flipped)');
  assert.equal(clip.tracks[1], null);
  assert.deepEqual(clip.rest[1].rot, [0, 0, 0, 4096]);
  assert.deepEqual(clip.rest[0].pivot, placement.place([0, 0, 0]).map((v) => Math.round(v) + 0));
});

// The game's asset loader decrypts koelsch_HMT before applying the patch and encrypts the result (asset_overrides.cpp naboo_cipher).
await check('the Naboo Starfighter textures read decrypted, so a texture edit is a small patch of the plain file', async () => {
  const path = 'data/pl_crafts/koelsch_HMT';
  const plain = bytesOf(await rom.read(path)).slice();
  const edited = plain.slice();

  assert.equal(new DataView(plain.buffer).getUint32(4) % 4, 0, 'the HMT header decrypted');
  edited.fill(0x5A, 0x400, 0x440);

  const file = RS64.modAssetFile(path, plain, edited);

  assert.equal(file.name, 'assets/pl_crafts/koelsch_HMT.bps');
  assert.deepEqual(applyBPS(plain, file.data), edited);
  assert.ok(file.data.length < 200, 'only the edit is patched');
});

await check('new ship: ships.json entry, hangar records moved to its spot, model named after it', async () => {
  const ship = RS64.shipNew([], 'Red Wing!', 'xwing');

  assert.deepEqual(ship, { id: 'red_wing', name: 'RED WING!', template: 'xwing', stop: RS64.SHIP_SPOTS[0].stop });

  const ships = [ship];

  for (let k = 1; k < RS64.SHIP_SPOTS.length; k++)
  {
    ships.push(RS64.shipNew(ships, 'Other', 'awing'));
    assert.deepEqual(ships[k].stop, RS64.SHIP_SPOTS[k].stop, 'each ship takes the next free spot');
  }

  assert.equal(RS64.shipNew(ships, 'Other', 'awing'), null, 'no spot left');
  assert.equal(new Set(ships.map((s) => s.id)).size, ships.length);
  assert.equal(RS64.shipNew([], 'A very long name', 'awing').id, 'a_very_lo');
  assert.equal(RS64.shipNew([], 'xwing', 'awing', ['xwing']).id, 'xwing_b');
  assert.equal(RS64.shipNew([], 'Ship 1', 'awing').id, 'ship', 'no id ends in a digit, which the game splits off a model path');
  assert.equal(RS64.shipNew([{ id: 'ship', stop: [9, 9] }, { id: 'ship_b', stop: [8, 8] }], 'Ship 2', 'awing').id, 'ship_c');
  assert.equal(RS64.shipNew([], '2187', 'awing').id, 'ship');
  assert.deepEqual(RS64.shipsParse(RS64.shipsWrite([ship])), [ship]);
  assert.deepEqual(RS64.shipBehaviours(ship), ['sfoils'], 'a ship without a list has its template\'s');
  assert.deepEqual(RS64.shipBehaviours({ ...ship, behaviours: ['aim'] }), ['aim']);
  assert.deepEqual(RS64.shipBehaviours({ template: 'ywing' }), []);

  assert.deepEqual(RS64.shipAliases(ship), [
    ['data/pl_crafts/red_wing_HOB', 'data/pl_crafts/xwing_HOB'],
    ['data/pl_crafts/red_wing_HMT', 'data/pl_crafts/xwing_HMT'],
    ['data/pl_crafts/c_red_wing_HOB', 'data/pl_crafts/c_xwg_HOB'],
    ['data/pl_crafts/c_red_wing_HMT', 'data/pl_crafts/c_xwg_HMT'],
    ['data/ov/ov_red_wing', 'data/ov/ov_xwing'],
    ['data/ov/1v_red_wing', 'data/ov/1v_xwing'],
    ['data/blueprints/red_wing', 'data/blueprints/xwing'],
    ['data/pl_crafts/s_red_wing', 'data/pl_crafts/shadows_TM']
  ]);

  // A blueprint takes new pixels as 4-bit intensity (brightness times alpha), two a byte, its header kept.
  const bp = await rom.read('data/blueprints/xwing');
  const bpSize = RS64.hudIconSize(bp);
  const lit = new Uint8Array(bpSize.w * bpSize.h * 4).fill(255);

  lit.fill(0, 4, 8);

  const drawn = RS64.blueprintWrite(bp, lit);

  assert.deepEqual([bpSize.w, bpSize.h], [64, 80]);
  assert.equal(drawn[4 + bp.getUint32(4)], 0xF0, 'the first pixel lit, the second dark');
  assert.deepEqual(drawn.subarray(0, 0x38), new Uint8Array(bp.buffer, bp.byteOffset, 0x38));

  // A spot picked on the floor: at a stock craft's place the camera stops near its stock stop; moving a ship takes its old records out.
  const stockDat = await rom.read('data/frontend/hangar/dat');
  const xw = RS64.parseDAT(stockDat).items.find((i) => i.name === 'xwing').pos;
  const xwSpot = RS64.shipSpotAt(stockDat, [xw[0], xw[2]]);

  assert.ok(Math.abs(xwSpot.stop[0] - 0.828) < 0.06 && Math.abs(xwSpot.stop[1] - 0.7968) < 0.06, JSON.stringify(xwSpot.stop));

  const once = RS64.shipHangarAdd(stockDat, ship);
  const moved = RS64.shipHangarAdd(RS64.shipHangarRemove(once, ship.id), ship, RS64.shipSpotAt(once, [0, 25]));
  const names = (b) => RS64.parseDAT(new DataView(b.buffer, b.byteOffset, b.byteLength)).items.map((i) => i.name).filter((n) => n.startsWith('red_wing'));

  assert.deepEqual(names(moved).sort(), ['red_wing', 'red_wing_camstart', 'red_wing_camwatch', 'red_wing_route'], 'one set of records after a move');
  assert.equal(RS64.parseDAT(new DataView(moved.buffer)).items.length, RS64.parseDAT(new DataView(once.buffer)).items.length);

  // With the hangar scene, ships past the fixed spots get a free spot of their own up to SHIP_MAX: well apart for the first ten, then
  // closer as the floor fills (Place in hangar moves them).
  const many = [...ships];

  while (many.length < RS64.SHIP_MAX)
  {
    const s = RS64.shipNew(many, 'More', 'awing', [], stockDat);
    const apart = many.length < 10 ? 5 : 3;

    assert.ok(s?.pos, `ship ${many.length + 1} has its own spot`);
    assert.ok(many.every((o) => Math.hypot(RS64.shipPos(o)[0] - s.pos[0], RS64.shipPos(o)[1] - s.pos[1]) > apart), `ship ${many.length + 1} at ${JSON.stringify(s.pos)}`);
    many.push(s);
  }

  assert.equal(RS64.shipNew(many, 'More', 'awing', [], stockDat), null, 'the hangar is full');

  // A ship's copy names its texture apart from the template's, at the same length.
  const renamed = RS64.texFileRename(bp, '~1');
  const nameAt = 4 + bp.getUint32(4 + 0x24);

  assert.equal(new TextDecoder().decode(renamed.subarray(nameAt, nameAt + 6)), '~1xwi\0');
  assert.equal(renamed.length, bp.byteLength);

  // Every template's copies are real files, and the copies' names fit the game's 15-character file names.
  for (const [t] of Object.entries(RS64.SHIP_TEMPLATES))
    for (const [to, from] of RS64.shipAliases({ id: 'a_very_lo', template: t }))
      assert.ok(rom.assets.has(from) && to.split('/').pop().length <= 15, `${t}: ${from} -> ${to}`);

  // A TIE ship stands its own distance from its stop (the TIE itself is 22 units from its nearest one).
  const tieHangar = await rom.read('data/frontend/hangar/dat');
  const tieSpot = RS64.SHIP_SPOTS[0];
  const tieCam = RS64.splineAt(tieHangar, RS64.parseDAT(tieHangar).items.find((i) => i.name === 'camroute_0'))(tieSpot.stop[0]);
  const tieAt = RS64.shipStandAt(tieHangar, 'tie', tieSpot);

  assert.ok(Math.abs(Math.hypot(tieAt[0] - tieCam[0], tieAt[2] - tieCam[2]) - RS64.SHIP_TEMPLATES.tie.far) < 1e-3);
  assert.deepEqual(RS64.shipIcons({ template: 'tie' }), ['ov']);
  assert.ok(RS64.parseDAT(new DataView(RS64.shipHangarAdd(tieHangar, {
    id: 'hop',
    template: 't16',
    stop: tieSpot.stop
  }).buffer)).items.some((i) => i.name === 'hop_route'));

  // An icon takes new pixels as IA8 (intensity, then alpha, a nibble each), its header kept.
  const icon = await rom.read('data/ov/ov_xwing');
  const { w, h } = RS64.hudIconSize(icon);
  const painted = RS64.hudIconWrite(icon, new Uint8Array(w * h * 4).fill(255));

  assert.deepEqual([w, h], [32, 32]);
  assert.equal(painted.length, icon.byteLength);
  assert.equal(painted[4 + icon.getUint32(4)], 0xFF);
  assert.deepEqual(painted.subarray(0, 0x38), new Uint8Array(icon.buffer, icon.byteOffset, 0x38));

  assert.equal(RS64.modChangeKind('mod/ships.json'), 'models');
  assert.equal(RS64.modChangeKind('mod/assets/pl_crafts/v_red_wing'), 'models');

  // Every spot: the ship stands on the camera's line to it, as far from the camera as its template from its own, at the template's
  // height; its route and camera points keep their distances to it (carried and turned with it).
  const hangar = await rom.read('data/frontend/hangar/dat');
  const cam = RS64.splineAt(hangar, RS64.parseDAT(hangar).items.find((i) => i.name === 'camroute_0'));
  const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

  for (const s of ships)
  {
    const dat = RS64.shipHangarAdd(await rom.read('data/frontend/hangar/dat'), s);
    const dv = new DataView(dat.buffer, dat.byteOffset, dat.byteLength);
    const items = RS64.parseDAT(dv).items;
    const item = (n) => items.find((i) => i.name === n);
    const t = RS64.SHIP_TEMPLATES[s.template];
    const spot = RS64.SHIP_SPOTS.find((x) => x.stop === s.stop || x.stop.join() === s.stop.join());
    const from = item(t.record).pos;
    const to = item(s.id).pos;
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    const eye = cam(s.stop[0]);
    const side = (to[0] - eye[0]) * (spot.pos[1] - eye[2]) - (to[2] - eye[2]) * (spot.pos[0] - eye[0]);

    assert.ok(Math.abs(flat(to, eye) - flat(from, cam(t.u))) < 1e-2 && Math.abs(side) < 1e-2 && Math.abs(to[1] - from[1]) < 1e-3, s.id);

    for (const [a, b] of [[`${t.record}_route`, `${s.id}_route`], [`camstart_${t.cam}`, `${s.id}_camstart`], [`camwatch_${t.cam}`, `${s.id}_camwatch`]])
      assert.ok(Math.abs(dist(item(a).pos, from) - dist(item(b).pos, to)) < 1e-2, b);

    const pts = (n) => RS64.splinePoints(dv, item(n));

    pts(`${t.record}_route`).forEach((p, k) => assert.ok(Math.abs(dist(p, from) - dist(pts(`${s.id}_route`)[k], to)) < 1e-2, 'route point ' + k));
  }

  const hob = RS64.hobSetObjectName(await rom.read('data/pl_crafts/xwing_HOB'), 'red_wing');

  assert.equal(RS64.parseHOB(new DataView(hob.buffer)).objects?.[0]?.name ?? new TextDecoder().decode(hob.subarray(8, 16)), 'red_wing');
});

// A unit's side is a field of its record that its kind's spawn code reads (0 rebel, 1 imperial, 2 civilian), checked in game against live units.
await check('unit sides read and write by kind', async () => {
  const levels = await Promise.all(Array.from({ length: 19 }, async (_, l) => {
    const dv = await rom.read(`data/level/lv_${l.toString(36)}/dat`);

    return { bytes: new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice(), units: RS64.parseDAT(dv).items.filter((x) => x.type === 0) };
  }));

  const first = (sub) => {
    const lv = levels.find((l) => l.units.some((x) => x.sub === sub));

    return { bytes: lv.bytes, it: lv.units.find((x) => x.sub === sub) };
  };

  const side = (b, it) => RS64.unitSideGet(new DataView(b.buffer, b.byteOffset, b.byteLength), it);
  const tie = first(0x0C);
  const prop = first(0x14);

  assert.equal(side(tie.bytes, tie.it), 1);
  assert.equal(side(first(0x3B).bytes, first(0x3B).it), 1, 'stormtroopers are imperial');
  assert.equal(side(first(0x3C).bytes, first(0x3C).it), 0, 'rebel pilots are rebels');
  assert.equal(side(first(0x3D).bytes, first(0x3D).it), 2, 'civilians are civilians');
  assert.ok([0, 1, 2].includes(side(prop.bytes, prop.it)));
  assert.equal(side(first(0x01).bytes, first(0x01).it), null, 'the player start has no side');
  assert.equal(side(first(0x2B).bytes, first(0x2B).it), 0, 'rebel transports are rebels');
  assert.equal(side(first(0x2D).bytes, first(0x2D).it), 1, 'cargo transports are imperial');
  assert.equal(side(first(0x48).bytes, first(0x48).it), 1, "Moff Seerdon's shuttle is imperial");
  assert.equal(side(first(0x2A).bytes, first(0x2A).it), 1, 'radar dishes are imperial');
  assert.equal(side(first(0x4A).bytes, first(0x4A).it), 1, 'power generators are imperial');
  assert.ok([0, 1, 2].includes(side(first(0x21).bytes, first(0x21).it)));
  assert.ok([0, 1, 2].includes(side(first(0x24).bytes, first(0x24).it)));
  assert.ok([0, 1, 2].includes(side(first(0x43).bytes, first(0x43).it)));
  assert.equal(side(first(0x32).bytes, first(0x32).it), null, 'shields have no side');

  const out = RS64.unitSideSet(tie.bytes, tie.it, 0);

  assert.equal(side(out, tie.it), 0);
  assert.equal(out.length, tie.bytes.length);
  assert.ok([...out].filter((b, i) => b !== tie.bytes[i]).length <= 1, 'only the side changed');
  assert.equal(side(RS64.unitSideSet(prop.bytes, prop.it, 1), prop.it), 1);
});

// An attack order's target category (+0x47, its fallback +0x4B): what kind of unit on the other side it sends the unit after.
await check('attack order categories read and write', async () => {
  const dv = await rom.read('data/level/lv_8/dat');
  const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
  const order = RS64.parseDAT(dv).items.find((x) => x.type === 7 && x.sub === 0x20);

  assert.equal(RS64.orderCategoryGet(dv, order), 4);

  const out = RS64.orderCategorySet(bytes, order, 1);
  const odv = new DataView(out.buffer);

  assert.equal(RS64.orderCategoryGet(odv, order), 1);
  assert.equal(odv.getInt8(order.offset + 0x4B), 1, 'the fallback follows');
  assert.equal(RS64.parseDAT(odv).items.find((x) => x.index === order.index && x.type === 7).pathEvent.target, order.pathEvent.target, 'the named target stays');
});

await check('cutscene fog blends like the game: entry over the level, then type 24 events from their frame', () => {
  const grey = { rgb: [128, 128, 128], reach: 'scale', start: 0.9 };
  const ev = (frame, color, reach, blend, start) => ({ type: 24, frame, p: [color, reach, blend, start] });
  const red = [ev(10, 0xff0000, 0xff, 20, 0)];

  assert.deepEqual(RS64.cutFogAt(grey, null, [], 0), grey);
  assert.deepEqual(RS64.cutFogAt(grey, { color: [10, 20, 30], reach: 'thin', start: 0.4 }, [], 0), { rgb: [10, 20, 30], reach: 'thin', start: 0.4 });
  assert.deepEqual(RS64.cutFogAt(grey, null, red, 5), grey);
  assert.deepEqual(RS64.cutFogAt(grey, null, red, 20), { rgb: [192, 64, 64], reach: 'scale', start: 0.9 });
  assert.deepEqual(RS64.cutFogAt(grey, null, red, 35).rgb, [255, 0, 0]);
  assert.equal(RS64.cutFogAt(grey, null, [ev(10, 0xff000000, 2, 20, 0)], 9.9).reach, 'scale');
  assert.equal(RS64.cutFogAt(grey, null, [ev(10, 0xff000000, 2, 20, 0)], 10).reach, 'thin');
  assert.ok(Math.abs(RS64.cutFogAt(grey, null, [ev(0, 0xff000000, 0xff, 10, 300)], 5).start - 0.6) < 1e-6);

  const overlap = [ev(0, 0xff0000, 0xff, 10, 0), ev(5, 0x0000ff, 0xff, 10, 0)];

  assert.deepEqual(RS64.cutFogAt(grey, null, overlap, 5).rgb, [192, 64, 64]);
  assert.deepEqual(RS64.cutFogAt(grey, null, overlap, 15).rgb, [0, 0, 255]);
  assert.deepEqual(RS64.cutFogAt(grey, null, [ev(0, 0xff000000, 0xff, 0, 0)], 50), grey);
  assert.deepEqual(RS64.cutFogAt(grey, null, [{ type: 4, frame: 0, p: [0xff0000, 0, 0, 0] }], 50), grey, 'other events are ignored');
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
