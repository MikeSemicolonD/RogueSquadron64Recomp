// Synthetic cockpit models and a fake ROM in the game's layout, written to match the RS64 Explorer's readers (parseHOB/parseHMT/openRom).
// No game data: boxes and generated textures only.

class W {
  constructor(n = 1 << 16) { this.b = new Uint8Array(n); this.dv = new DataView(this.b.buffer); this.n = 0; }
  alloc(size)
  {
    const at = (this.n + 3) & ~3;

    while (at + size > this.b.length) { const nb = new Uint8Array(this.b.length * 2); nb.set(this.b); this.b = nb; this.dv = new DataView(nb.buffer); }

    this.n = at + size;

    return at;
  }
  u8(o, v) { this.dv.setUint8(o, v); }
  u16(o, v) { this.dv.setUint16(o, v); }
  u32(o, v) { this.dv.setUint32(o, v >>> 0); }
  i16(o, v) { this.dv.setInt16(o, v); }
  f32(o, v) { this.dv.setFloat32(o, v); }
  str(o, s, n) {
    for (let i = 0; i < n; i++)
      this.u8(o + i, i < s.length ? s.charCodeAt(i) : 0);
  }
  out() { return this.b.slice(0, this.n); }
}

// parts: [{ name, node, verts: [[x,y,z]], faces: [{ idx, mat, colors, uvs }] }]; nodes: [{ parent, flags, matrix? }]
export function makeHOB({ name, nodes, parts })
{
  const w = new W();

  w.alloc(8);
  w.u16(0, 1);

  const ob = w.alloc(0x74);

  w.str(ob, name, 16);
  w.f32(ob + 0x34, 1);

  // Nodes.
  const pre0 = w.alloc(8 + nodes.length * 8);

  w.u16(pre0, nodes.length);

  const nodeOffs = nodes.map(() => w.alloc(0x84));

  nodes.forEach((n, i) => {
    const off = nodeOffs[i];
    const m = n.matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

    w.u32(pre0 + 8 + i * 8, off);
    w.u32(off + 8, n.parent >= 0 ? nodeOffs[n.parent] : 0);
    m.forEach((v, k) => w.f32(off + 0x1C + k * 4, v));
    w.u32(off + 0x4C, n.flags ?? 0);
    w.f32(off + 0x68, 1);
  });

  // Parts.
  const partOffs = parts.map((p) => {
    const off = w.alloc(4 + 0x30) + 4;
    const vo = w.alloc(p.verts.length * 8);

    p.verts.forEach((v, i) => v.forEach((c, a) => w.i16(vo + i * 8 + a * 2, Math.round(c))));

    const fg = w.alloc(16);
    const fo = w.alloc(0);
    let o = fo;

    for (const f of p.faces)
    {
      const nv = f.idx.length;
      const size = 20 + nv * 4 + (f.uvs ? nv * 4 : 0);

      w.alloc(size);
      w.u32(o, 0x20 | 0x10 | (f.uvs ? 4 : 0) | (nv === 4 ? 8 : 0));
      w.u32(o + 4, (size / 4) << 24);
      w.u16(o + 8, f.mat);
      f.idx.forEach((v, k) => w.u16(o + 12 + k * 2, v));
      f.colors.forEach((c, k) => w.u32(o + 20 + k * 4, c));

      if (f.uvs)
        f.uvs.forEach(([u, v], k) => { w.i16(o + 20 + nv * 4 + k * 4, Math.round(u * 4096)); w.i16(o + 22 + nv * 4 + k * 4, Math.round(v * 4096)); });

      o += size;
    }

    w.u32(fg + 8, fo);
    w.u32(fg + 12, p.faces.length);
    w.u32(off + 0x14, p.verts.length);
    w.u32(off + 0x20, fg);
    w.u32(off + 0x24, vo);
    w.u32(off - 4, o);

    return off;
  });

  // Named parts.
  const namedParts = parts.map((p, i) => [p, i]).filter(([p]) => p.name);
  const n1 = w.alloc(namedParts.length * 12 + 4);

  namedParts.forEach(([p, i], k) => { w.u32(n1 + k * 12, partOffs[i]); w.str(n1 + k * 12 + 4, p.name, 6); w.u16(n1 + k * 12 + 10, p.node); });
  w.u32(ob + 0x2C, n1);

  // One LOD: parts per node, zero between nodes.
  const entries = [];

  nodes.forEach((_, ni) => {
    parts.forEach((p, i) => {
      if (p.node === ni)
        entries.push(partOffs[i]);
    });

    entries.push(0);
  });

  const pre = w.alloc(4 + entries.length * 4);

  w.u16(pre + 2, parts.length);
  entries.forEach((e, k) => w.u32(pre + 4 + k * 4, e));
  w.u32(ob + 0x14, pre0);
  w.u32(ob + 0x18, pre);

  return w.out();
}

// textures: [{ name, w, h, type, flags, depth, px: (x, y) => [r, g, b, a] }]; CI textures quantise to their palette.
export function makeHMT({ materials, textures })
{
  const w = new W();

  w.alloc(8);
  w.u16(0, materials.length);

  materials.forEach((m) => {
    const o = w.alloc(0x24);

    w.u16(o, m.type);
    w.u16(o + 2, m.tex ?? 0);
    w.f32(o + 4, m.diffuse ?? 1);
    w.str(o + 0x14, m.name ?? 'mat', 16);
  });

  const texOff = w.alloc(4 + textures.length * 0x34);

  w.u32(4, texOff);
  w.u16(texOff, textures.length);

  const sharedPal = new Map();

  textures.forEach((t, i) => {
    const e = texOff + 4 + i * 0x34;
    const n = t.w * t.h;
    const pixels = Array.from({ length: n }, (_, k) => t.px(k % t.w, (k / t.w) | 0));
    let pix;
    let pal = 0;

    if (t.type === 0 || t.type === 1)
    {
      const size = t.type === 0 ? 16 : 256;

      if (t.sharePal !== undefined && sharedPal.has(t.sharePal))
        pal = sharedPal.get(t.sharePal);
      else
      {
        pal = w.alloc(size * 3);

        for (let k = 0; k < size; k++)
          [k * 16 % 256, (k * 37) % 256, 255 - (k * 16 % 256)].forEach((v, c) => w.u8(pal + k * 3 + c, v));

        if (t.sharePal !== undefined)
          sharedPal.set(t.sharePal, pal);
      }

      const colors = Array.from({ length: size }, (_, k) => [0, 1, 2].map((c) => w.b[pal + k * 3 + c]));

      const near = (p) => colors.reduce((b, c, k) => ((c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2 < b[0] ? [
        (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2,
        k
      ] : b), [Infinity, 0])[1];

      pix = w.alloc(t.type === 0 ? Math.ceil(n / 2) : n);

      pixels.forEach((p, k) => {
        const idx = near(p);

        if (t.type === 0)
          w.u8(pix + (k >> 1), k & 1 ? (w.b[pix + (k >> 1)] & 0xF0) | idx : (idx << 4));
        else
          w.u8(pix + k, idx);
      });
    }
    else if (t.type === 2)
    {
      pix = w.alloc(n * 2);
      pixels.forEach(([r, g, b, a], k) => w.u16(pix + k * 2, (a >= 128 ? 0x8000 : 0) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)));
    }
    else if (t.type === 3)
    {
      pix = w.alloc(n * 3);
      pixels.forEach((p, k) => [0, 1, 2].forEach((c) => w.u8(pix + k * 3 + c, p[c])));
    }
    else if (t.type === 5) {
      pix = w.alloc(n);
      pixels.forEach(([r], k) => w.u8(pix + k, r));
    }

    const nm = w.alloc(16);

    w.str(nm, t.name, 16);
    w.u32(e, pix);
    w.u32(e + 0x20, pal);
    w.u32(e + 0x24, nm);
    w.u16(e + 0x28, t.w);
    w.u16(e + 0x2A, t.h);
    w.u8(e + 0x2D, t.depth ?? 0);
    w.u16(e + 0x2E, (t.type & 0xF) | ((t.flags ?? 0) << 4));
    w.u32(e + 0x30, t.trans ?? 0);
  });

  return w.out();
}

// A box as 6 quads: verts appended to v, faces to f.
function box(v, f, [x0, y0, z0], [x1, y1, z1], mat, col, uvScale = 1, textured = true)
{
  const b = v.length;

  for (const z of [z0, z1])
    for (const y of [y0, y1])
      for (const x of [x0, x1])
        v.push([x, y, z]);

  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const uv = [[0, 0], [uvScale, 0], [uvScale, uvScale], [0, uvScale]];

  for (const q of quads)
    f.push({ idx: q.map((k) => b + k), mat, colors: q.map(() => col), uvs: textured ? uv : null });
}

const quad = (v, f, c, sx, sy, mat, col) => {
  const b = v.length;

  v.push([c[0] - sx, c[1] - sy, c[2]], [c[0] + sx, c[1] - sy, c[2]], [c[0] + sx, c[1] + sy, c[2]], [c[0] - sx, c[1] + sy, c[2]]);
  f.push({ idx: [b, b + 1, b + 2, b + 3], mat, colors: [col, col, col, col], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]] });
};

// A cockpit around eye e: a dashboard, two side panels, a canopy strut, and HUD named parts.
export function makeCockpit(name, e, palette)
{
  const v = [];
  const f = [];
  const grey = 0xB0B0B0FF;

  // dashboard (tiles x2)
  box(v, f, [e[0] - 1500, e[1] + 300, e[2] + 1300], [e[0] + 1500, e[1] + 1100, e[2] + 1700], 0, grey, 2);

  // left panel
  box(v, f, [e[0] - 1800, e[1] - 200, e[2] + 200], [e[0] - 1500, e[1] + 1100, e[2] + 1700], 1, 0xFFFFFFFF);

  // right panel
  box(v, f, [e[0] + 1500, e[1] - 200, e[2] + 200], [e[0] + 1800, e[1] + 1100, e[2] + 1700], 1, 0xFFFFFFFF);

  // strut
  box(v, f, [e[0] - 60, e[1] - 1200, e[2] + 1800], [e[0] + 60, e[1] + 300, e[2] + 1900], 2, 0x808080FF);

  // untextured console
  box(v, f, [e[0] - 300, e[1] + 1100, e[2] + 900], [e[0] + 300, e[1] + 1300, e[2] + 1300], 3, 0x606060FF, 1, false);

  const parts = [{ node: 0, verts: v, faces: f }];

  const named = [
    ['ckp_ra', [0, 500], 180, 4],
    ['ckp_sh', [-900, 500], 120, 5],
    ['ckp_li', [-900, 700], 160, 5],
    ['ckp_sy', [900, 500], 100, 6],
    ['ckp_kr', [900, 650], 80, 6],
    ['ckp_n0', [1050, 650], 40, 6],
    ['ckp_n1', [1130, 650], 40, 6],
    ['ckpg1', [-400, 900], 30, 7]
  ];

  for (const [nm, [dx, dy], s, mat] of named)
  {
    const nv = [];
    const nf = [];

    quad(nv, nf, [e[0] + dx, e[1] + dy, e[2] + 1290], s, s, mat, 0xFFFFFFFF);
    parts.push({ name: nm, node: 0, verts: nv, faces: nf });
  }

  const hob = makeHOB({ name, nodes: [{ parent: -1 }], parts });
  const grad = (k) => (x, y) => [(x * 8 + k * 60) % 256, (y * 8) % 256, (128 + k * 40) % 256, 255];

  const hmt = makeHMT({
    materials: [
      { type: 1, tex: 0, name: 'dash' },
      { type: 1, tex: 1, name: 'panel' },
      { type: 1, tex: 2, name: 'strut' },
      { type: 0, tex: 0, name: 'plain', diffuse: 0.8 },
      { type: 1, tex: 3, name: 'radar' },
      { type: 1, tex: 4, name: 'health' },
      { type: 1, tex: 5, name: 'weapon' },
      { type: 1, tex: 6, name: 'light' },
      { type: 1, tex: 7, name: 'spare1' },
      { type: 1, tex: 8, name: 'spare2' },
    ],
    textures: [
      { name: name + '_dash', w: 64, h: 32, type: 1, px: grad(palette) },
      { name: name + '_panel', w: 32, h: 64, type: 0, px: grad(palette + 1) },
      { name: name + '_strut', w: 16, h: 16, type: 2, px: (x, y) => [200, 200, 210, x === 0 ? 0 : 255] },
      { name: 'hud_radar', w: 32, h: 32, type: 3, px: (x, y) => [0, 200, 0, 255] },
      { name: 'hud_health', w: 32, h: 16, type: 3, px: (x, y) => [200, 0, 0, 255] },
      { name: 'hud_weapon', w: 16, h: 16, type: 3, px: (x, y) => [200, 200, 0, 255] },
      { name: 'light', w: 8, h: 8, type: 3, px: () => [255, 255, 255, 255] },
      { name: name + '_spare_grey', w: 32, h: 32, type: 5, px: (x, y) => [x * 8, x * 8, x * 8, 255] },
      { name: name + '_spare_rgb', w: 32, h: 32, type: 2, px: (x, y) => [x * 8, 0, y * 8, 255] },
    ],
  });

  return { hob, hmt };
}

// A ROM image openRom accepts: the blob at 0x144340 with a 'data' segment holding pl_crafts/, and the cockpit table in the mission overlay.
export function makeRom(files, table)
{
  const BLOB_START = 0x144340;
  const BLOB_DATA = BLOB_START + 0x40;
  const names = Object.keys(files);
  const dataSize = names.reduce((s, n) => s + ((files[n].length + 15) & ~15), 0);
  const manBytes = (names.length + 1) * 0x20;
  const segBase = 0x100;
  const total = BLOB_DATA + segBase * 2 + 0x40 + manBytes + dataSize + 0x1000;
  const rom = new Uint8Array(total);
  const dv = new DataView(rom.buffer);

  dv.setUint32(0, 0x80371240);

  // Cockpit table.
  table.forEach((row, i) => {
    row.off.forEach((v, k) => dv.setFloat32(0x8010A090 + i * 12 + k * 4 - 0x7FFFF400, v));
    dv.setFloat32(0x8010A120 + i * 4 - 0x7FFFF400, row.scale);
  });

  const seg = (s, nm, rel) => { [...nm].forEach((c, i) => dv.setUint8(BLOB_START + s * 0x20 + i, c.charCodeAt(0))); dv.setUint32(BLOB_START + s * 0x20 + 0x1C, rel); };

  seg(0, 'data', 0);
  seg(1, 'misc', segBase);

  // misc: empty manifest.
  dv.setUint32(BLOB_DATA + segBase, 0x10);
  dv.setUint16(BLOB_DATA + segBase + 6, 0);

  const base = BLOB_DATA;

  dv.setUint32(base, 0x200);
  dv.setUint16(base + 6, (names.length + 1) * 0x20);

  const man = base + 0x200;

  const ent = (i, off, size, flags, sub, nm) => {
    const e = man + i * 0x20;

    dv.setUint32(e, off);
    dv.setUint32(e + 4, size);
    dv.setUint32(e + 8, 0xFFFFFFFF);
    dv.setUint8(e + 0x0C, flags);
    dv.setUint16(e + 0x0E, sub * 0x20);
    [...nm].forEach((c, k) => dv.setUint8(e + 0x10 + k, c.charCodeAt(0)));
  };

  ent(0, 0, 0, 0x80, names.length + 1, 'pl_crafts');

  let p = 0x200 + manBytes + 0x40;

  names.forEach((n, i) => {
    rom.set(files[n], base + p);
    ent(i + 1, p, files[n].length, 0, 0, n);
    p += (files[n].length + 15) & ~15;
  });

  return rom;
}
