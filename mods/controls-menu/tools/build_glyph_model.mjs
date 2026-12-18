// Builds the BINDINGS list's glyph model from the player's own ROM (the mod ships no game data):
//   node tools/build_glyph_model.mjs <rom.z64>
// glyphs_HOB.bps: the N64 controller's HOB (assets/frontend/controller/glyphs_HOB.from) with its body a column of ROWS x TILES textured squares,
// one strip per visible list row, left of the row's text. glyphs_HMT: a material per square on its own blank 32x32 RGBA16 texture (ctlgly_<n>),
// into which the game writes the row's glyphs. Drawn after the device model with no depth test, so it lies over it.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
createRequire(import.meta.url)(join(here, '../../../tools/web/rs64-explorer/rs64assets.js'));
const { RS64 } = globalThis;
const [romPath] = process.argv.slice(2);

if (!romPath) throw new Error('usage: build_glyph_model.mjs <rom.z64>');

// kCtlRows and kGlyphTiles in controls_menu.cpp.
const ROWS = 7, TILES = 4, TILE = 32;

// Where the strips lie in the model's units (x right, z toward the screen's top). Drawn still (draw_menu_model's rest pose) at the strips'
// height, the menu camera draws a model unit 0.06621 framebuffer pixels wide and 0.08276 tall, with x 0 at 256.0 and z 0 at 238.1: each tile
// is 21 x 26 pixels, square on a 4:3 screen. The strips start where a full-width list row starts (x 31; the rows then start past them) and
// are centred on the rows' capitals (83.3 + 36 per row).
const LEFT = -3398, TOP_ROW = 1870, PITCH = 435, TILE_W = 317, TILE_H = 314;

const SRC_HOB = 'frontend/controller/controller_HOB';
const BODY_NODE = 2;
const buf = readFileSync(romPath);
const rom = RS64.openRom(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
const raw = await rom.read('data/' + SRC_HOB);
const orig = new Uint8Array(raw.buffer ?? raw);
const hob = RS64.parseHOB(new DataView(orig.buffer, orig.byteOffset, orig.length));
const lod = hob.objects[0].lods[0];
const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];

for (const list of lod) for (const p of list) for (let i = 0; i < p.verts.length; i += 3) for (let a = 0; a < 3; a++) {
  mn[a] = Math.min(mn[a], p.verts[i + a]);
  mx[a] = Math.max(mx[a], p.verts[i + a]);
}

// Above the tallest device model (twice the N64 controller's height); the scales above were measured at this height (1414).
const y = Math.round(mx[1] + 2 * (mx[1] - mn[1]));
const geo = { verts: [], faces: [] };
const WHITE = 0xffffffff;

for (let r = 0; r < ROWS; r++) for (let t = 0; t < TILES; t++) {
  const x0 = Math.round(LEFT + t * TILE_W), x1 = Math.round(LEFT + (t + 1) * TILE_W);
  const z0 = Math.round(TOP_ROW - r * PITCH + TILE_H / 2), z1 = Math.round(TOP_ROW - r * PITCH - TILE_H / 2);
  const at = geo.verts.length;
  const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const mat = r * TILES + t;

  geo.verts.push([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);

  // Both windings, so the square shows whichever way the menu culls.
  geo.faces.push({ idx: [at, at + 1, at + 2, at + 3], mat, colors: [WHITE, WHITE, WHITE, WHITE], uvs });
  geo.faces.push({ idx: [at + 3, at + 2, at + 1, at], mat, colors: [WHITE, WHITE, WHITE, WHITE], uvs: [...uvs].reverse() });
}

let out = orig;

lod.forEach((list, n) => list.forEach((p) => {
  out = RS64.hobSetPartGeometry(out, p.offset, n === BODY_NODE ? geo : { verts: [], faces: [] });
}));

// The object's 16-byte name (+0x08) is what the game finds the mesh by.
out.fill(0, 0x08, 0x18);
out.set(new TextEncoder().encode('glyphs'), 0x08);

const outDir = join(here, '../assets/frontend/controller');

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'glyphs_HOB.bps'), RS64.encodeBPS(orig, out));
writeFileSync(join(outDir, 'glyphs_HOB.from'), SRC_HOB + '\n');

// HMT as src/game/menus/mod_image/build_model.mjs writes it, but the materials at full brightness (ambient weight 255).
const N = ROWS * TILES;
const texOff = 8 + N * 0x24;
const namesOff = texOff + 4 + N * 0x34;
const pixOff = (namesOff + N * 16 + 7) & ~7;
const hmt = new Uint8Array(pixOff + N * TILE * TILE * 2);
const dv = new DataView(hmt.buffer);
const enc = new TextEncoder();

dv.setUint16(0, N);
dv.setUint32(4, texOff);

for (let i = 0; i < N; i++) {
  const m = 8 + i * 0x24, t = texOff + 4 + i * 0x34, name = `ctlgly_${i}`;

  dv.setUint16(m, 1);
  dv.setUint16(m + 2, i);
  dv.setFloat32(m + 4, 255);
  dv.setFloat32(m + 8, 1);
  dv.setUint32(m + 0x10, 0x0A000000);
  hmt.set(enc.encode(name), m + 0x14);

  dv.setUint32(t, pixOff + i * TILE * TILE * 2);
  dv.setUint32(t + 0x24, namesOff + i * 16);
  dv.setUint16(t + 0x28, TILE);
  dv.setUint16(t + 0x2A, TILE);
  dv.setUint8(t + 0x2C, 1);
  dv.setUint8(t + 0x2D, 1);
  dv.setUint16(t + 0x2E, 0x4302);
  hmt.set(enc.encode(name), namesOff + i * 16);
}

dv.setUint16(texOff, N);
writeFileSync(join(outDir, 'glyphs_HMT'), hmt);

console.log(`glyphs: controller x ${mn[0]}..${mx[0]} y ${mn[1]}..${mx[1]} z ${mn[2]}..${mx[2]}; strips at y ${y}; HMT ${hmt.length} bytes`);
