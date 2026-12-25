// Cockpit Builder core: picks the game's cockpit models (pl_crafts/c_*) apart into pieces and HUD anchors, and compiles an edited scene back
// into a cockpit HOB/HMT. No page code, so the tests run it in Node. Uses the Explorer library (base, models).
const { THREE } = globalThis.RS64_THREE;

// Mission overlay table (cockpit object handler): per craft a vec3 offset at 0x8010A090 + i*12 and a scale at 0x8010A120 + i*4.
const CRAFTS = ['xwing', 'ywing', 'awing', 'vwing', 'speeder', 'falcon', 'tie', 't16', 'kolsch'];
const COCKPIT_CRAFT = { c_xwg: 0, c_ywg: 1, c_awg: 2, c_vwg: 3, c_spdr: 4, c_fal: 5, c_tie: 6, c_t16: 7, c_kolsch: 8 };
const COCKPIT_LABEL = { c_xwg: 'X-wing', c_ywg: 'Y-wing', c_awg: 'A-wing', c_vwg: 'V-wing', c_spdr: 'Snowspeeder', c_fal: 'Millennium Falcon', c_tie: 'TIE', c_t16: 'T-16', c_kolsch: 'Naboo starfighter' };

// Confirmed in game: the X-wing pilot's eye in c_xwg model units (y down, +z forward), drawn at scale 0.05.
const KNOWN_EYE = { c_xwg: [0, -1597, -2022] };
const KNOWN_SCALE = 0.05;

function readCockpitTable(romBytes)
{
  const dv = new DataView(romBytes.buffer, romBytes.byteOffset, romBytes.byteLength);
  const f = (a) => dv.getFloat32(a - 0x7FFFF400);

  try {
    return CRAFTS.map((craft, i) => ({ craft, off: [0, 1, 2].map((k) => f(0x8010A090 + i * 12 + k * 4)), scale: f(0x8010A120 + i * 4) }));
  } catch {
    return null;
  }
}

// The eye point of each cockpit in its own model units. The table's offset / scale gives it up to axis signs and units, which are
// taken from the one confirmed eye (the X-wing's); anything that doesn't check out falls back to an estimate from the model's extent.
function cockpitEyes(table, cockpits)
{
  const out = {};
  const ok = (s) => Number.isFinite(s) && s > 1e-4 && s < 10;
  let rule = null;

  const x = table?.[0];

  if (x && ok(x.scale) && x.off.every(Number.isFinite))
  {
    const known = KNOWN_EYE.c_xwg;
    const muls = [(s) => 1 / s, (s) => 256 / s, () => 1, () => 256, (s) => 1 / (256 * s)];

    for (const [mi, mul] of muls.entries())
      for (let sg = 0; sg < 8 && !rule; sg++)
      {
        const signs = [sg & 1 ? -1 : 1, sg & 2 ? -1 : 1, sg & 4 ? -1 : 1];
        const v = x.off.map((c, a) => c * mul(x.scale) * signs[a]);
        const err = Math.hypot(...v.map((c, a) => c - known[a]));

        if (err < 0.04 * Math.hypot(...known))
          rule = { mi, mul, signs };
      }
  }

  for (const c of cockpits)
  {
    const row = table?.[COCKPIT_CRAFT[c.id]];
    const scale = row && ok(row.scale) ? row.scale : KNOWN_SCALE;

    if (rule && row && ok(row.scale) && row.off.every(Number.isFinite))
      out[c.id] = { eye: row.off.map((v, a) => v * rule.mul(row.scale) * rule.signs[a]), scale, source: 'table' };
    else if (KNOWN_EYE[c.id])
      out[c.id] = { eye: KNOWN_EYE[c.id].slice(), scale: KNOWN_SCALE, source: 'known' };
    else
      out[c.id] = { eye: estimateEye(c), scale, source: 'estimate' };
  }

  return out;
}

function estimateEye(c)
{
  const b = c.box;

  if (!b)
    return [0, 0, 0];

  return [(b.mn[0] + b.mx[0]) / 2, b.mn[1] + 0.32 * (b.mx[1] - b.mn[1]), b.mn[2] + 0.11 * (b.mx[2] - b.mn[2])];
}

// Node matrices as the Explorer poses them (core.js poseNode): 4x3 row-vector matrix, then rest quaternion / translation, flag-1 pivot.
function nodeLocal(n)
{
  const m = n.matrix;
  const g = new THREE.Matrix4().set(m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11], 0, 0, 0, 1);
  const [qw, qx, qy, qz] = n.quat;
  const q = n.flags & 4 ? new THREE.Quaternion(qx, qy, qz, qw).normalize() : new THREE.Quaternion();
  const t = n.flags & 8 ? new THREE.Vector3(...n.pos).multiplyScalar(256) : new THREE.Vector3();

  g.premultiply(new THREE.Matrix4().compose(t, q, n.flags & 2 ? new THREE.Vector3(...n.scale) : new THREE.Vector3(1, 1, 1)));

  if (n.flags & 1)
  {
    const p = new THREE.Vector3(...n.pivot).multiplyScalar(256);

    g.multiply(new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z)).premultiply(new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
  }

  return g;
}

function nodeWorlds(obj)
{
  const out = [];

  const get = (i, depth = 0) => {
    if (out[i])
      return out[i];

    const n = obj.nodes[i];
    const local = nodeLocal(n);

    out[i] = n.parent >= 0 && n.parent !== i && depth < 64 ? get(n.parent, depth + 1).clone().multiply(local) : local;

    return out[i];
  };

  obj.nodes.forEach((_, i) => get(i));

  return out;
}

const texKey = (path, index) => `m:${path}#${index}`;

const HUD_GROUPS = [
  { id: 'radar', label: 'Radar', test: (n) => n === 'ckp_ra' },
  { id: 'health', label: 'Health', test: (n) => n === 'ckp_sh' || n === 'ckp_li' },
  { id: 'weapon', label: 'Secondary weapon', test: (n) => n === 'ckp_sy' || n === 'ckp_kr' || /^ckp_n/.test(n) },
  { id: 'lights', label: 'Blinking lights', test: (n) => /^ckpg/.test(n) },
];

const hudGroupOf = (name) => (HUD_GROUPS.find((g) => g.test(name)) ?? { id: 'other', label: 'Other named parts' });
const HUD_GROUP_LIST = [...HUD_GROUPS, { id: 'other', label: 'Other named parts' }];

function partTris(path, part, M, hmt, out = {})
{
  const v = new THREE.Vector3();
  const pos = [];

  for (let i = 0; i < part.verts.length; i += 3)
  {
    v.set(part.verts[i], part.verts[i + 1], part.verts[i + 2]).applyMatrix4(M);
    pos.push([v.x, v.y, v.z]);
  }

  out.pos = pos;

  const tris = [];

  for (const f of part.faces)
  {
    const m = hmt.materials[f.mat];
    const t = m && m.type & 1 ? hmt.textures[m.tex] : null;
    const d = m?.diffuse > 0 ? Math.round(Math.min(m.diffuse, 1) * 255) : 255;
    const unlit = ((d << 24) | (d << 16) | (d << 8) | 255) >>> 0;
    const order = f.idx.length === 4 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 2]];

    for (const o of order)
    {
      if (o.some((k) => !pos[f.idx[k]]))
        continue;

      tris.push({
        p: o.map((k) => pos[f.idx[k]].slice()),
        uv: t && f.uvs ? o.map((k) => f.uvs[k].slice()) : null,
        col: o.map((k) => (f.colors ? (f.colors[k] ?? f.colors[0]) : unlit) >>> 0),
        tex: t && f.uvs ? texKey(path, m.tex) : null,
        vi: o.map((k) => f.idx[k]),
      });
    }
  }

  return tris;
}

// Merges the smallest pieces into their nearest neighbours down to maxChunks, so a part made of many loose quads doesn't flood the parts list.
function splitChunks(tris, maxChunks = 24)
{
  const parent = tris.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map();

  // Joined by shared vertex indices, not positions, so panels that only touch stay separate.
  tris.forEach((t, i) => t.vi.forEach((vi) => {
    const k = vi;

    if (owner.has(k))
      parent[find(i)] = find(owner.get(k));
    else
      owner.set(k, i);
  }));

  const groups = new Map();

  tris.forEach((t, i) => {
    const r = find(i);

    if (!groups.has(r))
      groups.set(r, []);

    groups.get(r).push(t);
  });

  let chunks = [...groups.values()].map((ts) => ({ tris: ts, c: centroid(ts) }));

  while (chunks.length > maxChunks)
  {
    chunks.sort((a, b) => a.tris.length - b.tris.length);

    const a = chunks.shift();
    let best = 0;
    let bd = Infinity;

    chunks.forEach((b, i) => {
      const d = Math.hypot(...a.c.map((c, k) => c - b.c[k]));

      if (d < bd) { bd = d; best = i; }
    });

    const b = chunks[best];

    b.tris = b.tris.concat(a.tris);
    b.c = centroid(b.tris);
  }

  return chunks.sort((a, b) => b.tris.length - a.tris.length).map((c) => c.tris);
}

function centroid(tris)
{
  const s = [0, 0, 0];
  let n = 0;

  for (const t of tris)
    for (const p of t.p) { s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; n++; }

  return s.map((v) => v / (n || 1));
}

function pickApart(id, path, hob, hmt)
{
  const obj = hob.objects[0];
  const worlds = nodeWorlds(obj);
  const lod = obj.lods[0] ?? [];
  const pieces = [];
  const named = [];
  const box = { mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity] };
  let partNo = 0;

  lod.forEach((list, ni) => list.forEach((part, pj) => {
    const raw = {};
    const tris = partTris(path, part, worlds[ni], hmt, raw);

    if (part.name)
    {
      named.push({ name: part.name, node: ni, j: pj, offset: part.offset, tris, verts: raw.pos, group: hudGroupOf(part.name).id });

      return;
    }

    partNo++;

    for (const t of tris)
      for (const p of t.p)
        p.forEach((c, a) => { box.mn[a] = Math.min(box.mn[a], c); box.mx[a] = Math.max(box.mx[a], c); });

    splitChunks(tris).forEach((ts, k) => pieces.push({ key: `${id}/${ni}.${pj}/${k}`, name: `Part ${partNo} · piece ${k + 1}`, tris: ts }));
  }));

  return { id, path, pieces, named, box: Number.isFinite(box.mn[0]) ? box : null, triCount: pieces.reduce((s, p) => s + p.tris.length, 0) };
}

// Editor space: the pilot's eye at the origin, y up, -z forward, in model units times the cockpit's draw scale, so pieces from cockpits
// drawn at different scales keep their real size.
const toEditor = (p, eye, s) => [(p[0] - eye[0]) * s, -(p[1] - eye[1]) * s, -(p[2] - eye[2]) * s];
const fromEditor = (d, eye, s) => [d[0] / s + eye[0], -d[1] / s + eye[1], -d[2] / s + eye[2]];

function cropImage(img, [x, y, w, h])
{
  x = Math.max(0, Math.min(img.w - 1, Math.round(x)));
  y = Math.max(0, Math.min(img.h - 1, Math.round(y)));
  w = Math.max(1, Math.min(img.w - x, Math.round(w)));
  h = Math.max(1, Math.min(img.h - y, Math.round(h)));

  const out = new Uint8Array(w * h * 4);

  for (let r = 0; r < h; r++)
    out.set(img.rgba.subarray(((y + r) * img.w + x) * 4, ((y + r) * img.w + x + w) * 4), r * w * 4);

  return { w, h, rgba: out };
}

// Area-average when shrinking, bilinear when growing, per axis; alpha-weighted so key colours don't bleed into edges.
function resample(img, W, H)
{
  const out = new Uint8Array(W * H * 4);
  const sx = img.w / W;
  const sy = img.h / H;
  const px = (x, y) => (Math.min(img.h - 1, Math.max(0, y)) * img.w + Math.min(img.w - 1, Math.max(0, x))) * 4;

  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
    {
      const acc = [0, 0, 0, 0];
      let wsum = 0;

      if (sx >= 1 || sy >= 1)
      {
        const x0 = x * sx;
        const y0 = y * sy;
        const x1 = Math.max(x0 + 1e-6, (x + 1) * sx);
        const y1 = Math.max(y0 + 1e-6, (y + 1) * sy);

        for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++)
          for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++)
          {
            const w = (Math.min(xx + 1, x1) - Math.max(xx, x0)) * (Math.min(yy + 1, y1) - Math.max(yy, y0));
            const o = px(xx, yy);
            const a = img.rgba[o + 3] / 255;

            acc[0] += img.rgba[o] * w * a;
            acc[1] += img.rgba[o + 1] * w * a;
            acc[2] += img.rgba[o + 2] * w * a;
            acc[3] += a * w;
            wsum += w;
          }
      }
      else
      {
        const fx = (x + 0.5) * sx - 0.5;
        const fy = (y + 0.5) * sy - 0.5;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);

        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]])
        {
          const w = (dx ? fx - ix : 1 - (fx - ix)) * (dy ? fy - iy : 1 - (fy - iy));
          const o = px(ix + dx, iy + dy);
          const a = img.rgba[o + 3] / 255;

          acc[0] += img.rgba[o] * w * a;
          acc[1] += img.rgba[o + 1] * w * a;
          acc[2] += img.rgba[o + 2] * w * a;
          acc[3] += a * w;
          wsum += w;
        }
      }

      const o = (y * W + x) * 4;
      const a = acc[3];

      out[o] = a > 0 ? Math.round(acc[0] / a) : 0;
      out[o + 1] = a > 0 ? Math.round(acc[1] / a) : 0;
      out[o + 2] = a > 0 ? Math.round(acc[2] / a) : 0;
      out[o + 3] = Math.round((a / (wsum || 1)) * 255);
    }

  return { w: W, h: H, rgba: out };
}

function imageTraits(img)
{
  let chroma = 0;
  let alpha = false;
  const n = img.w * img.h;

  for (let i = 0; i < n; i++)
  {
    const o = i * 4;

    chroma += Math.max(Math.abs(img.rgba[o] - img.rgba[o + 1]), Math.abs(img.rgba[o + 1] - img.rgba[o + 2]), Math.abs(img.rgba[o] - img.rgba[o + 2]));

    if (img.rgba[o + 3] < 128)
      alpha = true;
  }

  return { color: chroma / (n || 1) > 6, alpha };
}

// Never a slot a named part draws: the game swaps HUD graphics into those.
function cockpitSlots(hob, hmt, path = '')
{
  const slots = globalThis.RS64.craftImportSlots(hob, hmt).filter((s) => s.tex.type <= 5 && !s.tex.bpp && s.tex.w >= 4 && s.tex.h >= 4);

  return slots.map((s, i) => {
    const t = s.tex;
    const grey = t.type === 4 || t.type === 5;
    const shared = hmt.textures.some((o) => o !== t && (t.type === 0 || t.type === 1) && o.pal === t.pal);

    return {
      index: i,
      mat: s.mat,
      tex: t,
      w: t.w,
      h: t.h,
      grey,
      shared,
      own: texKey(path, hmt.textures.indexOf(t)),
      alpha: !!(t.flags & 0x400) || t.type === 2 || (t.type === 3 && !!(t.flags & 0x800)),
      fmt: ['CI4', 'CI8', 'RGBA16', t.flags & 0x800 ? 'RGBA32' : 'RGB24', 'I4', 'I8'][t.type] ?? '?',
    };
  });
}

// usage: Map key -> { weight (share of the view), fits01 (all UVs in 0..1) }. Textures past the slot count share one atlas slot, which
// can't hold a texture that tiles.
function planTextures(usage, slots, getImage, pinned = [])
{
  const order = [...usage.entries()].map(([key, u]) => ({ key, ...u, img: getImage(key) })).filter((t) => t.img);

  order.forEach((t) => Object.assign(t, imageTraits(t.img)));

  order.sort((a, b) => {
    const pa = pinned.indexOf(a.key);
    const pb = pinned.indexOf(b.key);

    if (pa !== pb)
      return (pa < 0 ? 1e9 : pa) - (pb < 0 ? 1e9 : pb);

    return b.weight - a.weight;
  });

  const plan = [];
  const warnings = [];
  let free = [];

  const score = (t, s) => {
    let v = 0;

    if (t.color && s.grey)
      v += 8;

    if (t.alpha && !s.alpha)
      v += 2;

    if (s.shared)
      v += t.color ? 3 : 1;

    const want = t.img.w * t.img.h;
    const have = s.w * s.h;

    v += Math.abs(Math.log2(have / want)) * (have < want ? 0.6 : 0.25);
    v += Math.abs(Math.log2((s.w / s.h) / (t.img.w / t.img.h))) * 0.5;

    // A stock texture goes back to its own slot, untouched in quality.
    if (s.own === t.key)
      v -= 20;

    return v;
  };

  const take = (t) => {
    let bi = 0;

    free.forEach((s, i) => {
      if (score(t, s) < score(t, free[bi]))
        bi = i;
    });

    return free.splice(bi, 1)[0];
  };

  const pool = (texs, pslots) => {
    free = pslots.slice();

    let direct = texs;
    let packed = [];

    if (texs.length > pslots.length && pslots.length)
    {
      const keep = pslots.length - 1;
      const own = new Set();

      const add = (list) => {
        for (const t of list)
          if (own.size < keep)
            own.add(t);
      };

      // A stock texture in its own slot costs nothing (small lights fit 16x16 slots exactly); then pinned, then tiling, then the biggest.
      add(texs.filter((t) => pslots.some((sl) => sl.own === t.key)));
      add(texs.filter((t) => pinned.includes(t.key)));
      add(texs.filter((t) => !t.fits01));
      add(texs);

      direct = texs.filter((t) => own.has(t));
      packed = texs.filter((t) => !own.has(t));

      const clipped = packed.filter((t) => !t.fits01);

      if (clipped.length)
        warnings.push(`${clipped.length} tiling texture(s) had to share the atlas, so their tiling is clamped. Pin them in the texture list to give them a slot.`);
    }

    for (const t of direct)
    {
      const s = take(t);

      if (!s)
        break;

      plan.push({ slot: s, items: [{ key: t.key, rect: [0, 0, 1, 1], img: t.img, color: t.color }] });

      if (t.color && s.grey)
        warnings.push(`"${t.key.split('#').pop()}" is in colour but landed in a greyscale slot (${s.w}x${s.h} ${s.fmt}).`);
    }

    if (packed.length)
    {
      // The roomiest colour slot that's left holds the atlas.
      free.sort((a, b) => (a.grey - b.grey) || (b.w * b.h - a.w * a.h));

      const s = free.shift();

      if (!s)
        warnings.push('No texture slot left for the atlas.');
      else
        plan.push({ slot: s, atlas: true, items: packAtlas(packed, s.w, s.h) });
    }

    return free;
  };

  // Greyscale slots take greyscale textures; colour textures share colour slots (an atlas if need be) rather than lose their colour.
  const greySlots = slots.filter((s) => s.grey);
  const colSlots = slots.filter((s) => !s.grey);

  if (greySlots.length && colSlots.length)
  {
    const greyTex = order.filter((t) => !t.color);
    const fit = greyTex.slice(0, greySlots.length);

    const leftGrey = pool(fit, greySlots);
    const rest = order.filter((t) => !fit.includes(t));

    pool(rest, colSlots);

    if (!rest.length)
      free.push(...leftGrey);
  }
  else
    pool(order, slots);

  const map = new Map();

  for (const p of plan)
    for (const it of p.items)
      map.set(it.key, { slot: p.slot, rect: it.rect, atlas: !!p.atlas });

  return { plan, map, warnings, order };
}

// Shelf-packs images into a W x H atlas, all at one scale (the largest that fits). Rects come back as fractions of the atlas.
function packAtlas(items, W, H)
{
  const sizes = items.map((t) => [t.img.w, t.img.h]);

  const tryScale = (k) => {
    const rects = [];
    let x = 0;
    let y = 0;
    let row = 0;
    const idx = sizes.map((_, i) => i).sort((a, b) => sizes[b][1] - sizes[a][1]);

    for (const i of idx)
    {
      const w = Math.max(1, Math.floor(sizes[i][0] * k));
      const h = Math.max(1, Math.floor(sizes[i][1] * k));

      if (w > W)
        return null;

      if (x + w > W) { x = 0; y += row; row = 0; }

      if (y + h > H)
        return null;

      rects[i] = [x, y, w, h];
      x += w;
      row = Math.max(row, h);
    }

    return rects;
  };

  let lo = 0.01;
  let hi = 4;
  let best = tryScale(lo);

  for (let k = 0; k < 24; k++)
  {
    const mid = (lo + hi) / 2;
    const r = tryScale(mid);

    if (r) { best = r; lo = mid; } else
      hi = mid;
  }

  return items.map((t, i) => {
    const [x, y, w, h] = best?.[i] ?? [0, 0, 1, 1];

    // Half a texel inset keeps neighbours from bleeding in with filtering.
    return { key: t.key, img: t.img, color: t.color, px: [x, y, w, h], rect: [(x + 0.5) / W, (y + 0.5) / H, (w - 1) / W, (h - 1) / H] };
  });
}

function slotImage(p)
{
  const { w: W, h: H } = p.slot;

  if (!p.atlas)
    return resample(p.items[0].img, W, H);

  const out = new Uint8Array(W * H * 4);

  for (const it of p.items)
  {
    const [x, y, w, h] = it.px;
    const r = resample(it.img, w, h);

    for (let row = 0; row < h; row++)
      out.set(r.rgba.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * W + x) * 4);
  }

  return { w: W, h: H, rgba: out };
}

// As the Explorer's craft import does: the face limit counts quads as one.
function pairQuads(faces)
{
  const sameUv = (p, q) => (!p && !q) || (p && q && p[0] === q[0] && p[1] === q[1]);
  const byEdge = new Map();

  faces.forEach((f, i) => f.idx.forEach((v, k) => {
    const e = v + ',' + f.idx[(k + 1) % 3];

    if (!byEdge.has(e))
      byEdge.set(e, []);

    byEdge.get(e).push([i, k]);
  }));

  const used = new Set();
  const out = [];

  faces.forEach((f, i) => {
    if (used.has(i))
      return;

    used.add(i);

    for (let k = 0; k < 3; k++)
    {
      const [ia, ib, ic] = [k, (k + 1) % 3, (k + 2) % 3];
      const [a, c] = [f.idx[ia], f.idx[ic]];

      for (const [j, m] of byEdge.get(a + ',' + c) || [])
      {
        const g = faces[j];
        const id = (m + 2) % 3;
        const nc = (m + 1) % 3;

        if (used.has(j) || g.mat !== f.mat || f.idx.includes(g.idx[id]) || !f.uvs !== !g.uvs)
          continue;

        if (g.colors[m] !== f.colors[ia] || g.colors[nc] !== f.colors[ic])
          continue;

        if (f.uvs && !(sameUv(g.uvs[m], f.uvs[ia]) && sameUv(g.uvs[nc], f.uvs[ic])))
          continue;

        used.add(j);

        out.push({
          idx: [a, f.idx[ib], c, g.idx[id]],
          mat: f.mat,
          colors: [f.colors[ia], f.colors[ib], f.colors[ic], g.colors[id]],
          uvs: f.uvs && [f.uvs[ia], f.uvs[ib], f.uvs[ic], g.uvs[id]]
        });

        return;
      }
    }

    out.push(f);
  });

  return out;
}

const FACE_LIMIT = 1500;

const fits01 = (uv) => !uv || uv.every(([u, v]) => u >= -0.01 && u <= 1.01 && v >= -0.01 && v <= 1.01);

const triArea = (p) => {
  const a = p[1].map((c, i) => c - p[0][i]);
  const b = p[2].map((c, i) => c - p[0][i]);

  return Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
};

// The same image is stored in several cockpits' files (c_ywg_main2 is in five), so copies share one key, preferring the target's own.
function dedupeTextures(tris, getImage, targetPath = '')
{
  const canon = new Map();
  const byHash = new Map();
  const keys = [...new Set(tris.map((t) => t.tex).filter(Boolean))];
  const own = (k) => k.startsWith(`m:${targetPath}#`);

  keys.sort((a, b) => own(b) - own(a));

  for (const k of keys)
  {
    const img = getImage(k);

    if (!img)
      continue;

    let h = 2166136261;

    for (let i = 0; i < img.rgba.length; i++)
      h = Math.imul(h ^ img.rgba[i], 16777619);

    const sig = `${img.w}x${img.h}:${h >>> 0}`;

    if (!byHash.has(sig))
      byHash.set(sig, k);

    canon.set(k, byHash.get(sig));
  }

  return tris.map((t) => (t.tex && canon.get(t.tex) !== t.tex ? { ...t, tex: canon.get(t.tex) } : t));
}

function textureUsage(tris)
{
  const usage = new Map();

  for (const t of tris)
  {
    if (!t.tex)
      continue;

    const c = t.p.reduce((s, p) => s.map((v, i) => v + p[i] / 3), [0, 0, 0]);
    const d2 = Math.max(1, c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
    const u = usage.get(t.tex) ?? { weight: 0, fits01: true, tris: 0 };

    u.weight += triArea(t.p) / d2;
    u.fits01 &&= fits01(t.uv);
    u.tris++;
    usage.set(t.tex, u);
  }

  return usage;
}

// named: part name -> editor-space positions in the part's own vertex order. Over the face limit the game runs out of memory, so that's refused.
function compileCockpit({ target, tris, named, getImage, pinned = [] })
{
  const RS = globalThis.RS64;
  const { hob, hmt, eye, scale } = target;

  tris = dedupeTextures(tris, getImage, target.path);

  const obj = hob.objects[0];
  const worlds = nodeWorlds(obj);
  const inv = worlds.map((m) => m.clone().invert());
  const v3 = new THREE.Vector3();
  const report = { warnings: [], faces: 0, namedFaces: 0, tris: tris.length, slots: [] };

  const slots = cockpitSlots(hob, hmt, target.path);
  const usage = textureUsage(tris);
  const tp = planTextures(usage, slots, getImage, pinned);

  report.warnings.push(...tp.warnings);

  let plainMat = hmt.materials.findIndex((m) => !(m.type & 1));
  const plain = tris.some((t) => !t.tex || !tp.map.has(t.tex));

  if (plain && plainMat < 0)
  {
    // No untextured material: plain faces draw a white texel from the last slot left, or the first slot's corner.
    plainMat = tp.plan.length ? tp.plan[tp.plan.length - 1].slot.mat : (slots[0]?.mat ?? 0);
    report.warnings.push('This cockpit has no untextured material, so untextured faces use a texture slot.');
  }

  const hmtOut = target.hmtBytes.slice();

  for (const p of tp.plan)
  {
    if (!p.atlas && p.items[0].key === p.slot.own)
    {
      report.slots.push({ w: p.slot.w, h: p.slot.h, fmt: p.slot.fmt, grey: p.slot.grey, atlas: false, keys: [p.items[0].key], kept: true });
      continue;
    }

    const img = slotImage(p);

    try {
      RS.encodeTexture(hmtOut, p.slot.tex, img.rgba, hmt.textures);
    } catch (e) {
      report.warnings.push(`Slot ${p.slot.w}x${p.slot.h} could not be written: ${e.message}`);
    }

    report.slots.push({ w: p.slot.w, h: p.slot.h, fmt: p.slot.fmt, grey: p.slot.grey, atlas: !!p.atlas, keys: p.items.map((i) => i.key) });
  }

  // Every LOD's first unnamed part takes all the triangles and the other unnamed parts are emptied.
  let hobOut = target.hobBytes.slice();
  const clampUv = (u) => Math.max(-7.99, Math.min(7.99, u));
  let maxFaces = 0;

  for (const lod of obj.lods)
  {
    let bodyNode = -1;
    let body = null;

    lod.forEach((list, ni) => list.forEach((p) => {
      if (!body && !p.name) { body = p; bodyNode = ni; }
    }));

    if (!body)
    {
      report.warnings.push('A LOD has no unnamed part to hold the geometry; it was left as it was.');
      continue;
    }

    const M = inv[bodyNode];
    const verts = [];
    const at = new Map();
    const faces = [];

    for (const t of tris)
    {
      const idx = t.p.map((d) => {
        v3.set(...fromEditor(d, eye, scale)).applyMatrix4(M);

        const h = [Math.round(v3.x), Math.round(v3.y), Math.round(v3.z)];
        const k = h.join(',');

        if (!at.has(k)) { at.set(k, verts.length); verts.push(h); }

        return at.get(k);
      });

      if (idx[0] === idx[1] || idx[1] === idx[2] || idx[0] === idx[2])
        continue;

      const m = t.tex && tp.map.get(t.tex);
      let uvs = null;
      let mat = plainMat;

      if (m)
      {
        const [rx, ry, rw, rh] = m.rect;

        mat = m.slot.mat;
        uvs = t.uv.map(([u, v]) => (m.atlas
          ? [rx + Math.max(0, Math.min(1, u)) * rw, ry + Math.max(0, Math.min(1, v)) * rh]
          : [clampUv(u), clampUv(v)]).map((c) => Math.round(c * 4096) / 4096));
      }

      faces.push({ idx, mat, colors: t.col.map((c) => c >>> 0), uvs });
    }

    const paired = pairQuads(faces);

    for (const list of lod)
      for (const p of list)
      {
        if (p.name)
          continue;

        hobOut = RS.hobSetPartGeometry(hobOut, p.offset, p === body ? { verts, faces: paired } : { verts: [], faces: [] });
      }

    maxFaces = Math.max(maxFaces, paired.length);
  }

  // Named parts keep their geometry inside the header region the game copies per craft, so they are moved in place, never resized.
  const dv = new DataView(hobOut.buffer, hobOut.byteOffset, hobOut.byteLength);
  let namedFaces = 0;

  for (const lod of obj.lods)
    lod.forEach((list, ni) => list.forEach((p) => {
      if (!p.name)
        return;

      if (lod === obj.lods[0])
        namedFaces += p.faces.length;

      const to = named?.get(p.name);
      const n = dv.getUint32(p.offset + 0x14);
      const vo = dv.getUint32(p.offset + 0x24);

      if (!to || to.length !== n)
        return;

      to.forEach((d, i) => {
        v3.set(...fromEditor(d, eye, scale)).applyMatrix4(inv[ni]);
        [v3.x, v3.y, v3.z].forEach((c, a) => dv.setInt16(vo + i * 8 + a * 2, Math.max(-32768, Math.min(32767, Math.round(c)))));
      });
    }));

  report.faces = maxFaces + namedFaces;
  report.namedFaces = namedFaces;
  report.ok = report.faces <= FACE_LIMIT;

  if (!report.ok)
    report.warnings.unshift(`${report.faces} faces is over the game's limit of ${FACE_LIMIT}: it would run out of memory. Remove some pieces.`);

  return { hob: hobOut, hmt: hmtOut, report, plan: tp };
}
