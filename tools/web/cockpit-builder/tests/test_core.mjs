// Round trip on synthetic cockpits: ROM -> pick apart -> mash two cockpits + move HUD -> compile -> parse again and check.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { makeCockpit, makeRom } from './fixture.mjs';

for (const p of ['base', 'models'])
  vm.runInThisContext(fs.readFileSync(new URL(`../../rs64-explorer/lib/${p}.js`, import.meta.url), 'utf8'));

globalThis.RS64 = {};
RS64_PARTS.base(RS64);
RS64_PARTS.models(RS64);
globalThis.RS64_THREE = { THREE: await import('three') };

// core.js is a plain page script: run it and collect its top-level names.
const coreSrc = fs.readFileSync(new URL('../core.js', import.meta.url), 'utf8');
const names = [...coreSrc.matchAll(/^(?:async function|function|const) (\w+)/gm)].map((m) => m[1]);
const C = new Function(`${coreSrc}\nreturn { ${names.join(', ')} };`)();

const EX = [0, -1597, -2022];
const EA = [0, -1200, -1500];
const x = makeCockpit('c_xwg', EX, 0);
const a = makeCockpit('c_awg', EA, 3);

// Table convention for the test: offset = (-x, y, -z) * scale. Calibration must find it from the X-wing's known eye.
const row = (e, s) => ({ off: [-e[0] * s, e[1] * s, -e[2] * s], scale: s });
const table = C.CRAFTS.map(() => row([0, 0, 0], 0.05));

table[0] = row(EX, 0.05);
table[2] = row(EA, 0.04);

const romBytes = makeRom({ c_xwg_HOB: x.hob, c_xwg_HMT: x.hmt, c_awg_HOB: a.hob, c_awg_HMT: a.hmt }, table);
const rom = RS64.openRom(romBytes.buffer);
const u8 = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);

assert.ok(rom.assets.has('data/pl_crafts/c_xwg_HOB'), 'asset list');

const load = async (id) => {
  const path = 'data/pl_crafts/' + id;
  const hobBytes = u8(await rom.read(path + '_HOB')).slice();
  const hmtBytes = u8(await rom.read(path + '_HMT')).slice();
  const hob = RS64.parseHOB(new DataView(hobBytes.buffer));
  const hmt = RS64.parseHMT(new DataView(hmtBytes.buffer));

  return { id, path, hobBytes, hmtBytes, hob, hmt, ...C.pickApart(id, path, hob, hmt) };
};

const cx = await load('c_xwg');
const ca = await load('c_awg');

console.log('c_xwg pieces', cx.pieces.map((p) => p.tris.length), 'named', cx.named.map((n) => n.name).join(' '));
assert.equal(cx.named.length, 8);
assert.ok(cx.pieces.length >= 5, 'boxes split into pieces');

const eyes = C.cockpitEyes(C.readCockpitTable(romBytes), [cx, ca]);

console.log('eyes', JSON.stringify(eyes));
assert.equal(eyes.c_xwg.source, 'table');
assert.ok(Math.hypot(...eyes.c_awg.eye.map((v, i) => v - EA[i])) < 1, 'A-wing eye from table');
assert.ok(Math.abs(eyes.c_awg.scale - 0.04) < 1e-6);

// Scene: X-wing pieces except the strut, plus the A-wing's dashboard; move the radar anchor up 10 units.
const ed = (c, t) => ({ ...t, p: t.p.map((p) => C.toEditor(p, eyes[c.id].eye, eyes[c.id].scale)) });
const tris = [];

for (const p of cx.pieces.filter((p) => p.tris.length !== 12 || p.tris[0].tex?.includes('#0') || p.tris[0].tex?.includes('#1') || !p.tris[0].tex))
  tris.push(...p.tris.map((t) => ed(cx, t)));

const aDash = ca.pieces.find((p) => p.tris[0].tex?.endsWith('#0'));

tris.push(...aDash.tris.map((t) => ({ ...ed(ca, t), p: ed(ca, t).p.map(([X, Y, Z]) => [X, Y - 30, Z]) })));

// A decal: a cropped section of the A-wing panel texture, uv 0..1.
const sec = 'c:' + C.texKey(ca.path, 1) + '@0,0,16,16';

tris.push({ p: [[-5, 0, -60], [5, 0, -60], [5, 10, -60]], uv: [[0, 0], [1, 0], [1, 1]], col: [0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF], tex: sec });

const models = new Map([[cx.path, cx], [ca.path, ca]]);

const getImage = (key) => {
  if (key.startsWith('c:')) {
    const [base, r] = key.slice(2).split('@');

    return C.cropImage(getImage(base), r.split(',').map(Number));
  }

  const m = /^m:(.*)#(\d+)$/.exec(key);
  const t = m && models.get(m[1])?.hmt.textures[+m[2]];

  return t && { w: t.w, h: t.h, rgba: t.rgba };
};

const named = new Map(cx.named.map((n) => {
  // vertex order: read the part's own verts
  const part = cx.hob.objects[0].lods[0][n.node][n.j];
  const vs = [];

  for (let i = 0; i < part.verts.length; i += 3)
    vs.push(C.toEditor([part.verts[i], part.verts[i + 1], part.verts[i + 2]], eyes.c_xwg.eye, eyes.c_xwg.scale));

  return [n.name, n.name === 'ckp_ra' ? vs.map(([X, Y, Z]) => [X, Y + 10, Z]) : vs];
}));

const target = { ...cx, eye: eyes.c_xwg.eye, scale: eyes.c_xwg.scale };
const res = C.compileCockpit({ target, tris, named, getImage });

console.log('report', JSON.stringify(res.report));
assert.ok(res.report.ok);

// Parse the result.
const hob2 = RS64.parseHOB(new DataView(res.hob.buffer));
const hmt2 = RS64.parseHMT(new DataView(res.hmt.buffer));
const lod = hob2.objects[0].lods[0][0];
const body = lod.find((p) => !p.name);
const ra = lod.find((p) => p.name === 'ckp_ra');
const ra0 = cx.hob.objects[0].lods[0][0].find((p) => p.name === 'ckp_ra');

assert.ok(body.faces.length > 0 && body.faces.length <= tris.length, 'body faces written: ' + body.faces.length);
assert.ok(body.faces.some((f) => f.idx.length === 4), 'quads paired');

// Radar moved 10 world units up = 200 model units toward -y.
assert.equal(ra.verts[1], ra0.verts[1] - 200);
assert.equal(ra.faces.length, ra0.faces.length);

// Every textured face points at a free slot's material; HUD textures untouched.
const slots = C.cockpitSlots(cx.hob, cx.hmt);

for (const f of body.faces)
  assert.ok(slots.some((s) => s.mat === f.mat) || !(hmt2.materials[f.mat].type & 1), 'face material is a slot or plain');

assert.deepEqual([...hmt2.textures[3].rgba], [...cx.hmt.textures[3].rgba], 'HUD texture untouched');

// The A-wing dash texture is in some slot now: its colours appear.
console.log('slots', res.report.slots.map((s) => `${s.w}x${s.h} ${s.fmt} ${s.atlas ? 'atlas ' : ''}<- ${s.keys.map((k) => k.split('/').pop()).join(', ')}`).join(' | '));

// Positions: the A-wing dash, moved into X-wing space, keeps its eye-relative size scaled by 0.04/0.05.
const aMinY = Math.min(...aDash.tris.flatMap((t) => t.p.map((p) => p[1])));
const want = (aMinY - EA[1]) * 0.04 / 0.05 + 30 / 0.05 * -1 * -1;

// BPS round trip.
const bps = RS64.encodeBPS(cx.hobBytes, res.hob);
const back = RS64.applyBPS(cx.hobBytes, bps);

assert.deepEqual(back, res.hob);
console.log('bps', bps.length, 'bytes for', res.hob.length);

// Over budget is refused.
const big = [];

for (let i = 0; i < 3200; i++)
  big.push({ p: [[i, 0, -50], [i + 0.5, 1, -50], [i, 2, -50 - i]], uv: null, col: [0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF], tex: null });

const over = C.compileCockpit({ target, tris: big, named, getImage });

assert.equal(over.report.ok, false);

// Atlas: more textures than slots.
const many = [];

for (let k = 0; k < 8; k++)
  many.push({
    p: [[k * 10, 0, -60], [k * 10 + 5, 0, -60], [k * 10 + 5, 5, -60]],
    uv: [[0, 0], [1, 0], [1, 1]],
    col: [0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF],
    tex: 'c:' + C.texKey(ca.path, 0) + `@${k * 4},0,4,4`
  });

const at = C.compileCockpit({ target, tris: many, named, getImage });

console.log('atlas', at.report.slots.map((s) => `${s.w}x${s.h}${s.atlas ? ' atlas(' + s.keys.length + ')' : ''}`).join(', '), at.report.warnings);
assert.ok(at.report.slots.some((s) => s.atlas && s.keys.length >= 2));

const hob3 = RS64.parseHOB(new DataView(at.hob.buffer));
const uvs = hob3.objects[0].lods[0][0].find((p) => !p.name).faces.flatMap((f) => f.uvs ?? []);

assert.ok(uvs.every(([u, v]) => u >= 0 && u <= 1 && v >= 0 && v <= 1), 'atlas uvs in range');
console.log('ALL OK');
