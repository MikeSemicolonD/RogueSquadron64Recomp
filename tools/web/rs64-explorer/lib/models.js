// Models and images: HMT textures, HOB meshes, model animations, sprite sheets, craft import, and the texture and JPEG encoders.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).models = function (L)
{
  const {
    cstr, name16, viewOf
  } = L;

  // ---- HMT: materials + textures decoded to RGBA8 ----

  const c5 = (v) => (v << 3) | (v >> 2);

  function decodeTexture(dv, t)
  {
    const { w, h, type, depth, pix, pal, flags, trans } = t;
    const out = new Uint8Array(w * h * 4);
    const put = (i, r, g, b, a) => { out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a; };

    const palRGB = (n, k) => {
      const o = pal + k * 3;

      return [dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2)];
    };

    // Compared at RGBA5551 precision: sprite anims store the key already cut to 5 bits (0x403018 for HMT key 0x47361A).
    const keyed = (r, g, b) => (flags & 0x400) && (((r << 24) | (g << 16) | (b << 8)) & 0xF8F8F800) >>> 0 === ((trans & 0xF8F8F800) >>> 0) ? 0 : 255;
    const n = w * h;

    try {
      // t.bpp (effect frames) is measured from the pixel block's size; HMT textures go by type and depth.
      // Gray effect frames at 8 (with the alpha flag) or 16 bits per pixel are intensity+alpha: IA8 (4+4) and IA16 (8+8).
      if ((type === 4 || type === 5) && (t.bpp === 16 || (t.bpp === 8 && flags & 0x800)))
      {
        for (let i = 0; i < n; i++) {
          if (t.bpp === 16) {
            const v = dv.getUint8(pix + i * 2);

            put(i, v, v, v, dv.getUint8(pix + i * 2 + 1));
          } else {
            const byte = dv.getUint8(pix + i);
            const v = (byte >> 4) * 17;

            put(i, v, v, v, (byte & 15) * 17);
          }
        }
      }
      else if (type === 0 || type === 1 || type === 4 || (type === 5 && t.bpp === 4))
      {
        const four = t.bpp ? t.bpp === 4 : type === 0 || (type === 4 && depth === 1);

        for (let i = 0; i < n; i++) {
          const byte = dv.getUint8(pix + (four ? i >> 1 : i));
          const k = four ? (i & 1 ? byte & 15 : byte >> 4) : byte;

          if (type === 4 || type === 5) {
            const v = four ? k * 17 : k;

            put(i, v, v, v, flags & 0x800 ? v : keyed(v, v, v));
          } else {
            const [r, g, b] = palRGB(four ? 16 : 256, k);

            put(i, r, g, b, keyed(r, g, b));
          }
        }
      }
      else if (type === 2) {
        for (let i = 0; i < n; i++)
        {
          const v = dv.getUint16(pix + i * 2);

          put(i, c5((v >> 10) & 31), c5((v >> 5) & 31), c5(v & 31), v & 0x8000 ? 255 : 0);
        }
      } else if (type === 3) {
        const bpp = flags & 0x800 ? 4 : 3;

        for (let i = 0; i < n; i++)
        {
          const o = pix + i * bpp;

          put(i, dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), bpp === 4 ? dv.getUint8(o + 3) : 255);
        }
      } else if (type === 5) {
        for (let i = 0; i < n; i++) {
          const v = dv.getUint8(pix + i);

          put(i, v, v, v, flags & 0x800 ? v : keyed(v, v, v));
        }
      } else {
        return null;
      }
    } catch {
      // Rows are padded to even sizes, so the last texture in a file can run a few bytes short.
    }

    // Effect frames (explosions, glows) keep their alpha in a separate block (entry +4) ending at the name, read as a second texture:
    // 8-bit or 4-bit at full size, or 8-bit at half size (explo2's 20x21 mask on a 40x42 frame). The colour block's alpha bit is unused.
    const maskBytes = t.mask && t.maskEnd > t.mask ? t.maskEnd - t.mask : 0;

    if (maskBytes) {
      const half = maskBytes < n / 2;
      const bits = maskBytes >= n ? 8 : (half ? 8 : 4);
      const mw = half ? Math.ceil(w / 2) : w;
      const max = (1 << bits) - 1;
      const per = 8 / bits;

      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
        {
          const mi = half ? (y >> 1) * mw + (x >> 1) : y * w + x;
          const byte = dv.getUint8(t.mask + Math.floor(mi / per));

          out[(y * w + x) * 4 + 3] = Math.round((((byte >> (8 - bits * (1 + (mi % per)))) & max) * 255) / max);
        }
    }

    return out;
  }

  // data/pl_crafts/shadows_TM (loadCraftShadowTextures 0x8006B710): records of u32 size + a 0x34-byte HMT texture header (pixel offset +0,
  // name offset +0x24, w +0x28, h +0x2A); the next record starts at (rec + size + 7) & ~3. Pixels are I4, high nibble first; the intensity
  // is the shadow's alpha. Index order: awng vwng xwng ywng spdr falcon t16 tiein koelsch tie circ sqr destr2 bomber.
  function parseShadowTextures(dv)
  {
    const out = [];

    for (let o = 0; o + 0x38 <= dv.byteLength; o = (o + dv.getUint32(o) + 7) & ~3)
    {
      const t = o + 4;
      const w = dv.getUint16(t + 0x28);
      const h = dv.getUint16(t + 0x2A);
      const px = t + dv.getUint32(t);

      if (!w || !h || px + ((w * h) >> 1) > dv.byteLength)
        break;

      const alpha = new Uint8Array(w * h);

      for (let i = 0; i < w * h; i++) {
        const b = dv.getUint8(px + (i >> 1));

        alpha[i] = ((i & 1 ? b & 15 : b >> 4) * 255) / 15;
      }

      out.push({ name: cstr(dv, t + dv.getUint32(t + 0x24), 16), w, h, alpha });

      if (!dv.getUint32(o))
        break;
    }

    return out;
  }

  function parseHMT(dv) {
    const matCount = dv.getUint16(0);
    const texOff = dv.getUint32(4);
    const materials = [];

    for (let i = 0; i < matCount; i++)
    {
      const o = 8 + i * 0x24;

      // +4 is 0 on glow/glass/exhaust materials (emissive) and 0.8-1.0 on ordinary ones.
      materials.push({
        type: dv.getUint16(o),
        tex: dv.getUint16(o + 2),
        name: name16(dv, o + 0x14),
        emissive: dv.getFloat32(o + 4) === 0,
        diffuse: dv.getFloat32(o + 4),
        // An ambient weight this large draws the material at full brightness (the explorer's Glow toggle sets 255).
        glow: dv.getFloat32(o + 4) >= 127.5
      });
    }

    const texCount = dv.getUint16(texOff);
    const textures = [];

    for (let i = 0; i < texCount; i++)
    {
      const o = texOff + 4 + i * 0x34;
      const ft = dv.getUint16(o + 0x2E);

      const t = {
        pix: dv.getUint32(o),
        pal: dv.getUint32(o + 0x20),
        name: cstr(dv, dv.getUint32(o + 0x24), 16),
        w: (dv.getUint16(o + 0x28) + 1) & ~1,
        h: (dv.getUint16(o + 0x2A) + 1) & ~1,
        rows: dv.getUint16(o + 0x2A),
        depth: dv.getUint8(o + 0x2D),
        type: ft & 0xF,
        flags: ft >> 4,
        trans: dv.getUint32(o + 0x30),
      };

      t.rgba = decodeTexture(dv, t);

      // An odd stored height is rounded up, and the row past the pixels holds the next texture's name. The game has only the stored rows.
      if (t.rows === t.h - 1)
        t.rgba.copyWithin(t.rows * t.w * 4, (t.rows - 1) * t.w * 4, t.rows * t.w * 4);

      textures.push(t);
    }

    return { materials, textures };
  }

  // ---- HOB: objects -> meshdef0 node tree -> meshdef1 parts -> faces ----

  function parseFaces(dv, fg) {
    const faceOff = dv.getUint32(fg + 8);
    const faceCount = dv.getUint32(fg + 12);
    const faces = [];
    let o = faceOff;

    for (let i = 0; i < faceCount; i++)
    {
      const flags = dv.getUint32(o);
      const size = (dv.getUint8(o + 4) & 0x3F) * 4;
      const quad = !!(flags & 8);
      const nv = quad ? 4 : 3;
      const f = { flags, mat: dv.getUint16(o + 8), idx: [], colors: null, uvs: null };

      for (let k = 0; k < nv; k++)
        f.idx.push(dv.getUint16(o + 12 + k * 2));

      let p = o + 20;

      // Normal indices are present when bit 13 of the second header word is set (matches all 21539 ROM faces); flags 0x02/0x40 do not decide it.
      if (dv.getUint32(o + 4) & 0x2000) {
        f.nidx = f.idx.map((_, k) => dv.getUint16(p + k * 2));
        p += 8;
      }

      if (flags & 0x20) {
        const nc = flags & 0x10 ? nv : 1;

        f.colors = [];

        for (let k = 0; k < nc; k++)
          f.colors.push(dv.getUint32(p + k * 4));

        p += nc * 4;
      }

      if (flags & 4)
      {
        f.uvs = [];

        for (let k = 0; k < nv; k++)
          f.uvs.push([dv.getInt16(p + k * 4) / 4096, dv.getInt16(p + k * 4 + 2) / 4096]);

        p += nv * 4;
      }

      faces.push(f);
      o += size || p - o;
    }

    return faces;
  }

  function parseMeshdef1(dv, off)
  {
    const count = dv.getUint32(off + 0x14);
    const vOff = dv.getUint32(off + 0x24);
    const verts = new Float32Array(count * 3);

    for (let i = 0; i < count * 3; i++)
      verts[i] = dv.getInt16(vOff + (i / 3 | 0) * 8 + (i % 3) * 2);

    const faces = parseFaces(dv, dv.getUint32(off + 0x20));

    // Normals (int16 x, y, z, pad) at +0x28, indexed per face corner; the game reads them only to env-map the medals.
    const nCount = Math.max(0, ...faces.flatMap((f) => f.nidx ?? [])) + 1;
    const nOff = dv.getUint32(off + 0x28);
    const normals = nOff && nOff + nCount * 8 <= dv.byteLength ? Float32Array.from({ length: nCount * 3 }, (_, i) => dv.getInt16(nOff + (i / 3 | 0) * 8 + (i % 3) * 2)) : null;

    return { offset: off, verts, normals, faces };
  }

  function parseHOB(dv) {
    const objCount = dv.getUint16(0);
    const objects = [];

    for (let oi = 0; oi < objCount; oi++)
    {
      const ob = 8 + oi * 0x74;

      // +0x34: NPC spawn code scales the placement by item.scale / this (npcAtStUpdate 0x800D001C; AT-ST 0.1, TIE 1.125).
      const obj = { name: name16(dv, ob), nodes: [], partNames: new Map(), scaleDiv: dv.getFloat32(ob + 0x34) || 1 };

      // Named nodes (+0x28): 8-char name + u16 node index, e.g. the X-wing S-foil hinges wngrot_a/wngrot_b.
      obj.nodeNames = new Map();

      const n0 = dv.getUint32(ob + 0x28);

      if (n0)
        for (let p = n0; p + 10 <= dv.byteLength && dv.getUint32(p); p += 10)
          obj.nodeNames.set(cstr(dv, p, 8), dv.getUint16(p + 8));

      const n1 = dv.getUint32(ob + 0x2C);

      // Named parts (+0x2C): 12-byte entries of part pointer, 6-byte name (eng_a, wnd_a, glw_b), u16 node index; zero-terminated.
      if (n1)
        for (let p = n1; p + 12 <= dv.byteLength && dv.getUint32(p); p += 12)
          obj.partNames.set(dv.getUint32(p), cstr(dv, p + 4, 6));

      // Hardpoints (+0x30): name[6], u8 node, u8 count, then count x 36 bytes (position, direction, up; node-local vertex units). Weapons
      // fire from a / b / a_b / c_d (lookupHmtTextureByName 0x80058360); zf/zl/... and eng/glw/trl mark other attachment points.
      obj.hardpoints = [];

      for (let p = dv.getUint32(ob + 0x30); p && p + 8 <= dv.byteLength && dv.getUint8(p); )
      {
        const n = dv.getUint8(p + 7);
        const rec = (k, o) => [0, 1, 2].map((j) => dv.getFloat32(p + 8 + k * 36 + o + j * 4));

        obj.hardpoints.push({
          name: cstr(dv, p, 6),
          node: dv.getUint8(p + 6),
          points: Array.from({ length: n }, (_, k) => ({ pos: rec(k, 0), dir: rec(k, 12), up: rec(k, 24) }))
        });

        p += 8 + n * 36;
      }

      // Nodes come from the meshdef0 prelude; +0x08 of each node is its parent node.
      const pre0 = dv.getUint32(ob + 0x14);
      const offs = [];

      for (let i = 0; i < dv.getUint16(pre0); i++)
        offs.push(dv.getUint32(pre0 + 8 + i * 8));

      for (const off of offs)
      {
        const m = [];

        for (let i = 0; i < 12; i++)
          m.push(dv.getFloat32(off + 0x1C + i * 4));

        const f = (o, n) => Array.from({ length: n }, (_, i) => dv.getFloat32(off + o + i * 4));

        // flags 1 = rotate about pivot at +0x50, 4 = rotation quaternion (w,x,y,z) at +0x68, 8 = translation at +0x78 (world units, 256 per vertex unit).
        obj.nodes.push({
          offset: off,
          parent: offs.indexOf(dv.getUint32(off + 8)),
          matrix: m,
          flags: dv.getUint32(off + 0x4C),
          pivot: f(0x50, 3),
          scale: f(0x5C, 3),
          quat: f(0x68, 4),
          pos: f(0x78, 3),
        });
      }

      // Each meshdef1 prelude is one LOD level (0 = most detailed): a zero-terminated part list per node, in node order.
      const parts = new Map();

      const part = (p) => {
        if (!parts.has(p))
          parts.set(p, Object.assign(parseMeshdef1(dv, p), { name: obj.partNames.get(p) || '' }));

        return parts.get(p);
      };

      // lodSlots[i] = the meshdef1 slot (0-3) of lods[i]: the game's mesh-registry key counts empty slots ("<name>#s<slot>.p<node>.<j>").
      obj.lods = [];
      obj.lodSlots = [];

      for (let k = 0; k < 4; k++) {
        const pre = dv.getUint32(ob + 0x18 + k * 4);

        if (!pre)
          continue;

        obj.lodSlots.push(k);

        const total = dv.getUint16(pre + 2);
        const lists = offs.map(() => []);
        let p = pre + 4;
        let node = 0;
        let found = 0;

        while (found < total && node < offs.length) {
          const v = dv.getUint32(p);

          p += 4;

          if (v) { lists[node].push(part(v)); found++; } else
            node++;
        }

        obj.lods.push(lists);
      }

      objects.push(obj);
    }

    return { objects };
  }

  // ---- HMP: terrain heightmap tiles ----

  function parseHMP(dv)
  {
    const heightScale = dv.getFloat32(0x10);
    const tileCount = dv.getUint16(0x18);
    const tileOff = dv.getUint32(0x1C);
    const w = dv.getUint16(0x24);
    const h = dv.getUint16(0x26);
    const map = new Uint16Array(w * h);

    for (let i = 0; i < w * h; i++)
      map[i] = dv.getUint16(0x28 + i * 2) & 0x1FFF;

    const tiles = [];

    for (let i = 0; i < tileCount; i++)
    {
      const o = tileOff + i * 0x1E;
      const hts = new Int8Array(25);

      for (let k = 0; k < 25; k++)
        hts[k] = dv.getInt8(o + 5 + k);

      tiles.push({ tex: dv.getUint16(o), flags: dv.getUint8(o + 2), hts });
    }

    // Lighting block: shadow (ambient) and world colours, then light objects; the first is the sun (direction, game Y-down).
    const L = dv.getUint32(0x20);
    const rgb = (o) => [dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2)];
    const sun = L + 12;

    const light = {
      shadow: rgb(L + 4),
      world: rgb(L + 8),
      sunColor: [0, 4, 8].map((k) => dv.getFloat32(sun + k)),
      sunDir: [16, 20, 24].map((k) => dv.getFloat32(sun + k)),
    };

    return { heightScale, w, h, map, tiles, light };
  }

  // ---- HOB geometry writing ----
  // A part (meshdef1) reaches its geometry only through file offsets: +0x14 vertex count, +0x20 facegroup, +0x24 vertex list, and the
  // word at -4 (end of its face data). New geometry is appended to the file and the part repointed, so nothing else moves.
  // geo = { verts: [[x, y, z], ...] in HOB vertex units, faces: [{ idx: [a, b, c] or [a, b, c, d], mat, colors: [rgba u32 per vertex],
  // uvs: [[u, v] per vertex] or null }] }. Faces are written like the game's own textured, vertex-coloured faces without normals.
  function hobGeometryBlock(base, geo)
  {
    const faceSize = (f) => 20 + f.idx.length * 4 + (f.uvs ? f.idx.length * 4 : 0);
    const vbytes = geo.verts.length * 8;
    const fgAt = base + vbytes;
    const facesAt = fgAt + 16;
    const total = vbytes + 16 + geo.faces.reduce((s, f) => s + faceSize(f), 0);
    const out = new Uint8Array(total);
    const o = new DataView(out.buffer);

    geo.verts.forEach((v, i) => v.forEach((c, a) => o.setInt16(i * 8 + a * 2, Math.max(-32768, Math.min(32767, Math.round(c))))));
    o.setUint32(vbytes + 8, facesAt);
    o.setUint32(vbytes + 12, geo.faces.length);

    let p = vbytes + 16;

    for (const f of geo.faces)
    {
      const n = f.idx.length;
      const size = faceSize(f) / 4;
      const col = 5;
      const uv = col + n;

      o.setUint32(p, 0x200 | 0x20 | 0x10 | (f.uvs ? 0x4 : 0) | (n === 4 ? 0x8 : 0));
      o.setUint32(p + 4, (size << 24) | (3 << 18) | (col << 12) | (col << 6) | uv);
      o.setUint16(p + 8, f.mat);
      f.idx.forEach((v, k) => o.setUint16(p + 12 + k * 2, v));
      f.colors.forEach((c, k) => o.setUint32(p + 20 + k * 4, c >>> 0));

      if (f.uvs)
        f.uvs.forEach(([u, v], k) => { o.setInt16(p + 20 + n * 4 + k * 4, Math.round(u * 4096)); o.setInt16(p + 22 + n * 4 + k * 4, Math.round(v * 4096)); });

      p += size * 4;
    }

    return { bytes: out, vertsAt: base, fgAt, end: base + total };
  }

  function hobAppend(orig, chunks) {
    const len = chunks.reduce((s, c) => s + c.length, orig.length);
    const out = new Uint8Array(len);

    out.set(orig);

    let p = orig.length;
    for (const c of chunks) { out.set(c, p); p += c.length; }

    return out;
  }

  // Replaces one part's geometry. Only unnamed parts: named ones (eng_*, glw_*, wnd_*) keep their geometry inside the header region the game copies per craft, so appended geometry would be addressed wrongly.
  function hobSetPartGeometry(orig, part, geo)
  {
    const base = (orig.length + 3) & ~3;
    const g = hobGeometryBlock(base, geo);
    const out = hobAppend(orig, [new Uint8Array(base - orig.length), g.bytes]);
    const o = new DataView(out.buffer);

    o.setUint32(part - 4, g.end);
    o.setUint32(part + 0x14, geo.verts.length);
    o.setUint32(part + 0x20, g.fgAt);
    o.setUint32(part + 0x24, g.vertsAt);

    return out;
  }

  // Model import: the texture slots an imported model may take, largest first. One textured material per distinct texture, and never
  // a texture that a named part (exhaust, glow, canopy) draws, since those parts keep their original faces, or that another object of
  // a level package draws.
  function craftImportSlots(hob, hmt, object = 0)
  {
    const named = new Set();

    hob.objects.forEach((o, k) => {
      for (const lod of o.lods)
        for (const list of lod)
          for (const p of list)
            if (p.name || k !== object)
              p.faces.forEach((f) => named.add(hmt.materials[f.mat]?.tex));
    });

    const slots = [];
    const seen = new Set();

    hmt.materials.forEach((m, i) => {
      const t = m.type & 1 ? hmt.textures[m.tex] : null;
      if (t && !named.has(m.tex) && !seen.has(m.tex)) { seen.add(m.tex); slots.push({ mat: i, tex: t }); }
    });

    return slots.sort((a, b) => b.tex.w * b.tex.h - a.tex.w * a.tex.h);
  }

  // Pairs triangles sharing an edge into quads [a, b, c, d] drawn as (a, b, c) (a, c, d), the same triangles for about half the display list space.
  function hobPairQuads(faces)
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

  // A part's vertices split into the groups its faces join (one flame or glow each), with their centres.
  function hobPartGroups(p)
  {
    const up = Array.from({ length: p.verts.length / 3 }, (_, i) => i);
    const find = (v) => (up[v] === v ? v : (up[v] = find(up[v])));

    for (const f of p.faces)
      for (const v of f.idx)
        up[find(v)] = find(f.idx[0]);

    const groups = new Map();

    for (const f of p.faces)
      for (const v of f.idx)
      {
        if (!groups.has(find(v)))
          groups.set(find(v), new Set());

        groups.get(find(v)).add(v);
      }

    return [...groups.values()].map((s) => {
      const verts = [...s];

      return { p, verts, c: [0, 1, 2].map((a) => verts.reduce((t, v) => t + p.verts[v * 3 + a], 0) / verts.length) };
    });
  }

  // Canopy and exhaust options, edited where those parts already are. Colours as the host's exhaust-colour option: the tint scales each colour's spread.
  function hobEditNamedParts(bytes, lod, { noGlass, exhaust, engines })
  {
    const o = viewOf(bytes);
    const named = lod.flat().filter((p) => p.name);
    const flames = named.filter((p) => p.name.startsWith('eng_'));
    const glows = named.filter((p) => p.name.startsWith('glw_'));
    const hide = (p) => o.setUint32(o.getUint32(p.offset + 0x20) + 12, 0);

    if (noGlass)
      named.filter((p) => p.name.startsWith('wnd_')).forEach(hide);

    if (exhaust === 'none')
    {
      flames.concat(glows).forEach(hide);

      return;
    }

    if (exhaust !== undefined)
      for (const p of flames)
      {
        const fg = o.getUint32(p.offset + 0x20);
        let at = o.getUint32(fg + 8);

        for (let f = o.getUint32(fg + 12); f > 0; f--)
        {
          const flags = o.getUint32(at);
          const nv = flags & 8 ? 4 : 3;
          const nc = flags & 0x20 ? (flags & 0x10 ? nv : 1) : 0;
          const first = at + 20 + (o.getUint32(at + 4) & 0x2000 ? 8 : 0);

          for (let k = 0; k < nc; k++)
          {
            const rgb = [0, 1, 2].map((ch) => o.getUint8(first + k * 4 + ch));
            const lo = Math.min(...rgb);
            const hi = Math.max(...rgb);

            for (let ch = 0; ch < 3; ch++)
              o.setUint8(first + k * 4 + ch, lo + Math.trunc((hi - lo) * ((exhaust >> (16 - ch * 8)) & 0xFF) / 255));
          }

          at += (o.getUint8(at + 4) & 0x3F) * 4;
        }
      }

    if (!engines.length)
      return;

    const free = glows.flatMap(hobPartGroups);

    // A flame's marker is where its engine ends: the flame's glow, or the flame itself on craft with no glow.
    const items = flames.flatMap(hobPartGroups).map((flame) => {
      const dist = (g) => Math.hypot(g.c[0] - flame.c[0], g.c[1] - flame.c[1]);
      const glow = free.reduce((best, g) => (!best || dist(g) < dist(best) ? g : best), null);

      if (glow)
        free.splice(free.indexOf(glow), 1);

      return { groups: glow ? [flame, glow] : [flame], at: (glow || flame).c };
    });

    const pairs = items.flatMap((it) => engines.map((m) => [Math.hypot(...m.map((c, a) => c - it.at[a])), it, m]));
    const taken = new Set();

    for (const [, it, m] of pairs.sort((a, b) => a[0] - b[0]))
    {
      if (taken.has(it) || taken.has(m))
        continue;

      taken.add(it);
      taken.add(m);

      for (const g of it.groups)
      {
        const vs = o.getUint32(g.p.offset + 0x24);

        for (const v of g.verts)
          for (let a = 0; a < 3; a++)
            o.setInt16(vs + v * 8 + a * 2, Math.max(-32768, Math.min(32767, Math.round(g.p.verts[v * 3 + a] + m[a] - it.at[a]))));
      }
    }
  }

  // tris: [{ p: [[x, y, z] x3] in three.js display space (Y up), uv: [[u, v] x3] or null, rgba: [u32 x3], node: name, mat (optional, else opts.mat) }].
  // Moves an object's hardpoints in place: every point of a hardpoint whose name starts with a moves entry's prefix goes to the nearest
  // of its positions (HOB vertex units; hardpoints are stored at 1/256 of those, in their node's space, model space for nodes with flags 0/1).
  function hobMoveHardpoints(bytes, object, moves, nodes = [])
  {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const near = (to, p) => to.reduce((b, v) => (Math.hypot(...v.map((c, a) => c - p[a])) < Math.hypot(...b.map((c, a) => c - p[a])) ? v : b));

    for (let p = dv.getUint32(8 + object * 0x74 + 0x30); p && p + 8 <= dv.byteLength && dv.getUint8(p); )
    {
      const name = cstr(dv, p, 6);
      const n = dv.getUint8(p + 7);
      const own = nodes[dv.getUint8(p + 6)]?.flags & 12;
      const to = own ? null : moves.find(([prefix, at]) => name.startsWith(prefix) && at.length)?.[1];

      for (let k = 0; to && k < n; k++)
      {
        const at = p + 8 + k * 36;
        const cur = [0, 1, 2].map((j) => dv.getFloat32(at + j * 4) * 256);

        near(to, cur).forEach((c, j) => dv.setFloat32(at + j * 4, c / 256));
      }

      p += 8 + n * 36;
    }
  }

  // Options: noGlass hides the canopy; exhaust is 'none' (hides flames and glows) or a 0xRRGGBB flame colour; engines lists flame positions in display space, each flame going to the nearest.
  // trails lists contrail positions (the craft's trl hardpoints) the same way; the engine glow hardpoints (glw) follow the engines.
  // Display maps to HOB as (x, -y, -z); with plusZ the model's nose is +Z (glTF habit) and is turned to face the craft's way.
  // The model is scaled and centred onto the original craft's extent. A triangle goes to the unnamed part of the node it names
  // (model-space nodes only, flags 0/1), otherwise to the body; unnamed parts left without triangles are emptied.
  // Every LOD of the object (object, default the first: a player craft has one) gets the model, sized by LOD 0.
  // shortcut: nodes with their own translation (flags 4/8) are not targeted.
  // How an import lands on a craft object: toHob turns its axes (a half turn), s scales and place(v) maps a glTF world point to model
  // vertex units, centred and sized onto the object's LOD 0.
  function craftImportPlacement(hob, tris, plusZ = true, object = 0)
  {
    const obj = hob.objects[object];
    const box = () => ({ mn: [Infinity, Infinity, Infinity], mx: [-Infinity, -Infinity, -Infinity] });
    const grow = (b, v) => v.forEach((c, a) => { b.mn[a] = Math.min(b.mn[a], c); b.mx[a] = Math.max(b.mx[a], c); });
    const ob = box();
    const ib = box();

    // The craft's extent from its plain parts: named ones (engine glow cards, flames, glass) are effects an import doesn't bring.
    for (const list of obj.lods[0])
      for (const p of list.filter((q) => !q.name))
        for (let i = 0; i < p.verts.length; i += 3)
          grow(ob, [p.verts[i], p.verts[i + 1], p.verts[i + 2]]);

    const toHob = ([x, y, z]) => (plusZ ? [-x, -y, z] : [x, -y, -z]);

    for (const t of tris)
      t.p.forEach((v) => grow(ib, toHob(v)));

    const size = (b) => Math.max(...b.mx.map((v, a) => v - b.mn[a])) || 1;
    const s = size(ob) / size(ib);
    const oc = ob.mn.map((v, a) => (v + ob.mx[a]) / 2);
    const ic = ib.mn.map((v, a) => (v + ib.mx[a]) / 2);

    return { toHob, s, place: (v) => toHob(v).map((c, a) => (c - ic[a]) * s + oc[a]) };
  }

  // A ship's special-button clip (pl_crafts/a_<id>, the game's model-animation format) from part motion sampled in the glTF's world
  // space. parts: HOB node index -> { origin (the part's pivot, world), samples: [{ t 0..1, q (turn from rest, x,y,z,w), d (move from
  // rest) }] }. Every other part holds its rest pose; the turn is taken through the import's half turn and applied after the rest rotation.
  function craftClipBake(obj, placement, parts, lengthMs = 1000)
  {
    const g = placement.toHob([1, 1, 1]);
    const turn = (q) => [g[0] * q[0], g[1] * q[1], g[2] * q[2], q[3]];

    const mul = (a, b) => [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];

    const tracks = [];
    const rest = [];

    for (let node = 1; node < obj.nodes.length; node++)
    {
      const n = obj.nodes[node];
      const q0 = n.flags & 4 ? [n.quat[1], n.quat[2], n.quat[3], n.quat[0]] : [0, 0, 0, 1];
      const p0 = n.flags & 8 ? n.pos.map((v) => v * 256) : [0, 0, 0];
      const pivot = n.flags & 1 ? n.pivot.map((v) => v * 256) : [0, 0, 0];
      const scale = n.scale.map((v) => v * 4096);
      const part = parts.get(node);

      if (!part?.samples.length)
      {
        rest.push({ flags: 0, pivot, scale, rot: q0.map((v) => v * 4096), pos: p0 });
        tracks.push(null);
        continue;
      }

      const rots = part.samples.map((k) => mul(turn(k.q), q0));
      const moves = part.samples.map((k) => placement.toHob(k.d).map((c, a) => p0[a] + c * placement.s));
      const turned = rots.some((q) => Math.abs(q[3]) < 0.99999);
      const moved = moves.some((p) => p.some((c, a) => Math.abs(c - p0[a]) >= 0.5));
      const flags = (turned ? 4 : 0) | (moved ? 8 : 0);

      rest.push({ flags, pivot: placement.place(part.origin), scale, rot: turned ? null : q0.map((v) => v * 4096), pos: moved ? null : p0 });
      tracks.push({ times: part.samples.map((k) => k.t), rot: turned ? rots : null, pos: moved ? moves : null });
    }

    return writeAnim({ lengthMs, unk04: 5, unk08: 0, tracks, rest });
  }

  function hobImportCraft(orig, hob, tris, { mat, plusZ = true, noGlass = false, exhaust, engines = [], trails = [], object = 0 })
  {
    const obj = hob.objects[object];
    const { place } = craftImportPlacement(hob, tris, plusZ, object);

    let out = orig;

    for (const lod of obj.lods)
    {
      const body = lod[0].find((p) => !p.name);

      const target = (name) => {
        const n = obj.nodeNames.get(name);
        const p = n !== undefined && !(obj.nodes[n].flags & 12) && lod[n]?.find((q) => !q.name);

        return p || body;
      };

      const geos = new Map();

      for (const t of tris)
      {
        const part = target(t.node);

        if (!geos.has(part))
          geos.set(part, { verts: [], faces: [], at: new Map() });

        const g = geos.get(part);

        const idx = t.p.map((v) => {
          const h = place(v).map(Math.round);
          const k = h.join(',');
          if (!g.at.has(k)) { g.at.set(k, g.verts.length); g.verts.push(h); }

          return g.at.get(k);
        });

        g.faces.push({ idx, mat: t.mat ?? mat, colors: t.rgba, uvs: t.uv });
      }

      for (const list of lod)
        for (const p of list)
        {
          if (p.name)
            continue;

          const g = geos.get(p) || { verts: [], faces: [] };

          out = hobSetPartGeometry(out, p.offset, { verts: g.verts, faces: hobPairQuads(g.faces) });
        }

      hobEditNamedParts(out, lod, { noGlass, exhaust, engines: engines.map(place) });
    }

    hobMoveHardpoints(out, object, [['trl', trails.map(place)], ['glw', engines.map(place)]], obj.nodes);

    return out;
  }

  // ---- Skeletal animations (atat_walk, atst_start, ...): rogue_squadron64/docs/model_animations ----
  // One track per model node after the root (track i drives node i + 1). Key times run 0..4096 over one cycle.
  // Track flags use the node bits: 4 = rotation keys (quaternion x,y,z,w x4096), 8 = translation keys (vertex units).
  // Header +0x0C looks like the cycle length in ms (AT-AT walk 6477); it is 0 for the AT-ST.
  // Each track's lists follow the track table in order: key times, pivot (3), scale (3, x4096), rotation, translation; a list without its
  // key flag holds one value, the part's rest pose (rest[i]: pivot, scale, rot and pos when not keyed, as stored).
  function parseAnim(dv)
  {
    if (dv.getUint32(4) !== 0xC)
      return null;

    const t1 = 0xC;
    const t2 = dv.getUint32(t1);
    const count = dv.getUint16(t1 + 0xE);
    const s16 = (o) => dv.getInt16(o);
    const s16s = (o, n) => Array.from({ length: n }, (_, k) => s16(o + k * 2));
    const tracks = [];
    const rest = [];

    for (let i = 0; i < count; i++)
    {
      const e = t2 + i * 0x1C;
      const n = dv.getUint32(e);
      const flags = dv.getUint32(e + 4);
      const quads = dv.getUint32(e + 20);
      const trans = dv.getUint32(e + 24);

      rest.push({
        flags,
        pivot: s16s(dv.getUint32(e + 12), 3),
        scale: s16s(dv.getUint32(e + 16), 3),
        rot: flags & 4 ? null : s16s(quads, 4),
        pos: flags & 8 ? null : s16s(trans, 3),
      });

      if (!n) {
        tracks.push(null);
        continue;
      }

      const times = [];
      const times0 = dv.getUint32(e + 8);

      for (let k = 0; k < n; k++)
        times.push(s16(times0 + k * 2) / 4096);

      const rot = flags & 4 ? times.map((_, k) => [0, 2, 4, 6].map((c) => s16(quads + k * 8 + c) / 4096)) : null;
      const pos = flags & 8 ? times.map((_, k) => [0, 2, 4].map((c) => s16(trans + k * 6 + c))) : null;

      tracks.push({ times, rot, pos });
    }

    return { lengthMs: dv.getUint16(t1 + 0xC), unk04: dv.getUint32(t1 + 4), unk08: dv.getUint32(t1 + 8), tracks, rest };
  }

  // parseAnim's inverse: { lengthMs, unk04, unk08, tracks, rest } back to the game's file (a keyed list per flag 4 / 8, single rest values
  // otherwise).
  function writeAnim(anim)
  {
    const count = anim.rest.length;
    const lists = [];
    let size = 0x1C + count * 0x1C;

    const s16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));

    for (let i = 0; i < count; i++)
    {
      const r = anim.rest[i];
      const t = anim.tracks[i];
      const n = t ? t.times.length : 0;
      const times = t ? t.times.map((v) => s16(v * 4096)) : [];
      const rot = r.flags & 4 ? t.rot.flatMap((q) => q.map((v) => s16(v * 4096))) : r.rot;
      const pos = r.flags & 8 ? t.pos.flatMap((p) => p.map(s16)) : r.pos;
      const parts = [times, r.pivot, r.scale, rot, pos];
      const at = [];

      for (const p of parts)
      {
        at.push(p.length ? size : 0);
        size += p.length * 2;
      }

      lists.push({ n, flags: r.flags, parts, at });
    }

    const out = new DataView(new ArrayBuffer(size));

    out.setUint32(0, 1);
    out.setUint32(4, 0xC);
    out.setUint32(0xC, 0x1C);
    out.setUint32(0x10, anim.unk04 ?? 0);
    out.setUint32(0x14, anim.unk08 ?? 0);
    out.setUint16(0x18, anim.lengthMs ?? 0);
    out.setUint16(0x1A, count);

    lists.forEach((l, i) => {
      const e = 0x1C + i * 0x1C;

      out.setUint32(e, l.n);
      out.setUint32(e + 4, l.flags);
      l.at.forEach((a, k) => out.setUint32(e + 8 + k * 4, a));
      l.parts.forEach((p, k) => p.forEach((v, j) => out.setInt16(l.at[k] + j * 2, s16(v))));
    });

    return new Uint8Array(out.buffer);
  }

  // A baseline JPEG laid out like the game's backdrops (the game's JFIF decoder fails on what browsers write): JFIF APP0, one DQT, SOF0
  // with Y sampled 2x1 (4:2:2), one DHT with the four standard tables, one scan. rgba is w x h; w a multiple of 16 and h of 8.
  function encodeJpeg(rgba, w, h, quality = 90)
  {
    const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
    const QL = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];

    const QC = [
      17,
      18,
      24,
      47,
      99,
      99,
      99,
      99,
      18,
      21,
      26,
      66,
      99,
      99,
      99,
      99,
      24,
      26,
      56,
      99,
      99,
      99,
      99,
      99,
      47,
      66,
      99,
      99,
      99,
      99,
      99,
      99,
      ...Array(32).fill(99)
    ];

    const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
    const q = (t) => t.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
    const ql = q(QL);
    const qc = q(QC);

    // Annex K tables: code counts per length 1-16, then the symbols.
    const HT = [
      [0x00, [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
      [
        0x10,
        [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
        [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]
      ],
      [0x01, [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
      [
        0x11,
        [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
        [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]
      ],
    ];

    // Canonical codes: symbol -> [code, length].
    const codes = HT.map(([, counts, syms]) => {
      const m = new Map();
      let code = 0;
      let k = 0;

      counts.forEach((n, len) => {
        for (let i = 0; i < n; i++)
          m.set(syms[k++], [code++, len + 1]);

        code <<= 1;
      });

      return m;
    });

    const out = [];
    const seg = (marker, body) => out.push(0xFF, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);

    out.push(0xFF, 0xD8);
    seg(0xE0, [0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    seg(0xDB, [0, ...ZZ.map((i) => ql[i]), 1, ...ZZ.map((i) => qc[i])]);
    seg(0xC0, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x21, 0, 2, 0x11, 1, 3, 0x11, 1]);
    seg(0xC4, HT.flatMap(([id, counts, syms]) => [id, ...counts, ...syms]));
    seg(0xDA, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

    let acc = 0;
    let nbits = 0;

    const put = (code, len) => {
      for (let b = len - 1; b >= 0; b--) {
        acc = (acc << 1) | ((code >> b) & 1);

        if (++nbits === 8) {
          out.push(acc);

          if (acc === 0xFF)
            out.push(0);

          acc = nbits = 0;
        }
      }
    };

    const cosT = Array.from({ length: 64 }, (_, i) => Math.cos(((2 * (i & 7) + 1) * (i >> 3) * Math.PI) / 16));
    const pred = [0, 0, 0];

    const block = (px, qt, c) => {
      const coef = new Array(64);

      for (let v = 0; v < 8; v++) {
        for (let u = 0; u < 8; u++)
        {
          let s = 0;

          for (let y = 0; y < 8; y++)
            for (let x = 0; x < 8; x++)
              s += px[y * 8 + x] * cosT[u * 8 + x] * cosT[v * 8 + y];

          coef[v * 8 + u] = (s * (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2)) / 4;
        }
      }

      const z = ZZ.map((i) => Math.round(coef[i] / qt[i]));
      const mag = (n) => (n ? 32 - Math.clz32(Math.abs(n)) : 0);
      const bits = (n, s) => (n < 0 ? n + (1 << s) - 1 : n);
      const dc = codes[c ? 2 : 0];
      const ac = codes[c ? 3 : 1];
      const d = z[0] - pred[c ? c : 0];
      const s = mag(d);

      pred[c] = z[0];
      put(...dc.get(s));

      if (s)
        put(bits(d, s), s);

      let run = 0;

      for (let k = 1; k < 64; k++) {
        if (!z[k]) {
          run++;
          continue;
        }

        for (; run > 15; run -= 16)
          put(...ac.get(0xF0));

        const m = mag(z[k]);

        put(...ac.get((run << 4) | m));
        put(bits(z[k], m), m);
        run = 0;
      }

      if (run)
        put(...ac.get(0));
    };

    const at = (x, y) => (Math.min(y, h - 1) * w + Math.min(x, w - 1)) * 4;

    for (let my = 0; my < h; my += 8) {
      for (let mx = 0; mx < w; mx += 16) {
        const Y = [[], []];
        const cb = [];
        const cr = [];

        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 16; x++)
          {
            const i = at(mx + x, my + y);
            const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];

            Y[x >> 3][y * 8 + (x & 7)] = 0.299 * r + 0.587 * g + 0.114 * b - 128;

            if (x & 1)
              continue;

            const j = at(mx + x + 1, my + y);
            const [r2, g2, b2] = [(r + rgba[j]) / 2, (g + rgba[j + 1]) / 2, (b + rgba[j + 2]) / 2];

            cb[y * 8 + (x >> 1)] = -0.168736 * r2 - 0.331264 * g2 + 0.5 * b2;
            cr[y * 8 + (x >> 1)] = 0.5 * r2 - 0.418688 * g2 - 0.081312 * b2;
          }
        }

        block(Y[0], ql, 0);
        block(Y[1], ql, 0);
        block(cb, qc, 1);
        block(cr, qc, 2);
      }
    }

    if (nbits)
      put(0x7F, 8 - nbits);

    out.push(0xFF, 0xD9);

    return new Uint8Array(out);
  }

  // Sprite animations (civ_anm_run, trp_anm_run, ...): frames of u32 length + HMT texture entry (offsets frame-relative) + palette + pixels + name, padded to 4.
  // The game keys frames with the colour key of the model texture they replace (trp_anm_sht stores 0 but st_sht is keyed 0x969696); pass it as trans.
  function parseSpriteAnim(dv, trans)
  {
    const frames = [];

    for (let o = 0, base = 4; base + 0x34 <= dv.byteLength; o = base + ((dv.getUint32(o) + 3) & ~3), base = o + 4)
    {
      const ft = dv.getUint16(base + 0x2E);

      const t = {
        pix: base + dv.getUint32(base),
        pal: base + dv.getUint32(base + 0x20),
        w: dv.getUint16(base + 0x28),
        h: dv.getUint16(base + 0x2A),
        depth: dv.getUint8(base + 0x2D),
        type: ft & 0xF,
        flags: ft >> 4,
        trans: dv.getUint32(base + 0x30),
        mask: dv.getUint32(base + 4) ? base + dv.getUint32(base + 4) : 0,
        maskEnd: base + dv.getUint32(base + 0x24),
        name: cstr(dv, base + dv.getUint32(base + 0x24), 16),
      };

      if (!t.w || t.w > 256 || !t.h || t.h > 256)
        return null;

      if (trans != null)
        t.trans = trans;

      // Bit depth from the pixel block's size (it ends at the palette, mask or name, whichever follows it): part_spr's gray
      // frames are 4bpp despite depth 0, so the HMT type/depth rule does not hold for effect frames.
      const end = Math.min(...[t.pal, t.mask, t.maskEnd].filter((x) => x > t.pix));
      const bpp = Math.round(((end - t.pix) * 8) / (t.w * t.h));

      if ([0, 1, 4, 5].includes(t.type) && (bpp === 4 || bpp === 8 || (bpp === 16 && t.type >= 4)))
        t.bpp = bpp;

      t.rgba = decodeTexture(dv, t);
      frames.push(t);
    }

    return frames.length ? frames : null;
  }

  // Effect sprite light keys (a light preset's "sprite"): the name the game registers each frame's texture under. loadExplosionTextures
  // (0x8006108C) registers the explosion sheets' frames as prefix + file index; every other sheet keeps its frames' own names.
  const SPRITE_TEX_PREFIX = {
    'data/explo2_IMGS': 'explo_tex',
    'data/explo2hi_IMGS': 'explh_tex',
    'data/ionexp_IMGS': 'iexplo_tx',
    'data/ionex2_IMGS': 'iexpl2_tx',
    'data/smkexp_IMGS': 'sexplo_tx'
  };

  const spriteKeys = (path, frames) => frames.map((f, i) => 'spr:' + (SPRITE_TEX_PREFIX[path] ? SPRITE_TEX_PREFIX[path] + i : f.name));

  // Median cut over the opaque pixels of an RGBA8 image; returns up to n [r, g, b] colours.
  function medianCut(rgba, n)
  {
    const px = [];
    const distinct = new Map();

    for (let i = 0; i < rgba.length; i += 4)
    {
      if (rgba[i + 3] < 128)
        continue;

      px.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
      distinct.set((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2], px[px.length - 1]);
    }

    if (!px.length)
      return [[0, 0, 0]];

    if (distinct.size <= n)
      return [...distinct.values()];

    const boxes = [px];

    while (boxes.length < n)
    {
      let best = -1;
      let bestRange = 0;
      let bestCh = 0;

      boxes.forEach((b, i) => {
        if (b.length < 2)
          return;

        for (let ch = 0; ch < 3; ch++)
        {
          let lo = 255;
          let hi = 0;
          for (const p of b) { lo = Math.min(lo, p[ch]); hi = Math.max(hi, p[ch]); }
          if (hi - lo > bestRange) { best = i; bestRange = hi - lo; bestCh = ch; }
        }
      });

      if (best < 0)
        break;

      const b = boxes[best].sort((p, q) => p[bestCh] - q[bestCh]);

      boxes.splice(best, 1, b.slice(0, b.length >> 1), b.slice(b.length >> 1));
    }

    return boxes.map((b) => [0, 1, 2].map((ch) => Math.round(b.reduce((s, p) => s + p[ch], 0) / b.length)));
  }

  const nearest = (pal, r, g, b, from = 0) => {
    let best = from;
    let bd = Infinity;

    for (let k = from; k < pal.length; k++)
    {
      const d = (pal[k][0] - r) ** 2 + (pal[k][1] - g) ** 2 + (pal[k][2] - b) ** 2;
      if (d < bd) { bd = d; best = k; }
    }

    return best;
  };

  // Writes an RGBA8 image (t.w x t.h) into texture t of an HMT file, in t's own format: the inverse of decodeTexture for HMT textures.
  // A palette another texture shares is kept and the image is mapped onto it. Colour-keyed (flag 0x400) textures write transparent pixels as the key colour.
  function encodeTexture(bytes, t, rgba, textures = [])
  {
    const { w, h, type, depth, pix, pal, flags, trans } = t;

    // The decoder rounds the height up to even; only the stored rows are written, or the last row would overwrite the next texture.
    const n = w * Math.min(h, t.rows ?? h);
    const dv = viewOf(bytes);
    const key = [(trans >>> 24) & 255, (trans >>> 16) & 255, (trans >>> 8) & 255];
    const at = (i) => [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]];
    let keyed = false;

    if (flags & 0x400)
      for (let i = 0; i < n && !keyed; i++)
        keyed = rgba[i * 4 + 3] < 128;

    if (type === 0 || type === 1)
    {
      const four = type === 0;
      const size = four ? 16 : 256;
      const shared = textures.some((o) => o !== t && o.pal === pal);
      let colors;

      if (shared)
      {
        colors = Array.from({ length: size }, (_, k) => [0, 1, 2].map((c) => dv.getUint8(pal + k * 3 + c)));
      }
      else
      {
        colors = medianCut(rgba, keyed ? size - 1 : size);

        if (keyed)
          colors.unshift(key);

        while (colors.length < size)
          colors.push([0, 0, 0]);

        colors.forEach((c, k) => c.forEach((v, ch) => dv.setUint8(pal + k * 3 + ch, v)));
      }

      const keyIndex = keyed ? colors.findIndex((c) => c.every((v, ch) => (v & 0xF8) === (key[ch] & 0xF8))) : -1;

      for (let i = 0; i < n; i++)
      {
        const [r, g, b, a] = at(i);
        const k = keyed && a < 128 && keyIndex >= 0 ? keyIndex : nearest(colors, r, g, b, keyed && !shared ? 1 : 0);

        if (four)
        {
          const o = pix + (i >> 1);
          const v = dv.getUint8(o);

          dv.setUint8(o, i & 1 ? (v & 0xF0) | k : (v & 0x0F) | (k << 4));
        }
        else {
          dv.setUint8(pix + i, k);
        }
      }
    }
    else if (type === 2) {
      for (let i = 0; i < n; i++)
      {
        const [r, g, b, a] = at(i);

        dv.setUint16(pix + i * 2, (a >= 128 ? 0x8000 : 0) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
      }
    } else if (type === 3) {
      const bpp = flags & 0x800 ? 4 : 3;

      for (let i = 0; i < n; i++)
        for (let c = 0; c < bpp; c++)
          dv.setUint8(pix + i * bpp + c, at(i)[c]);
    } else if ((type === 4 || type === 5) && !t.bpp) {
      const four = type === 4 && depth === 1;

      for (let i = 0; i < n; i++) {
        const [r, g, b, a] = at(i);
        let v = Math.round(0.299 * r + 0.587 * g + 0.114 * b);

        if (keyed && a < 128)
          v = key[0];

        if (four)
        {
          const o = pix + (i >> 1);
          const k = v >> 4;
          const old = dv.getUint8(o);

          dv.setUint8(o, i & 1 ? (old & 0xF0) | k : (old & 0x0F) | (k << 4));
        }
        else {
          dv.setUint8(pix + i, v);
        }
      }
    } else
    {
      throw new Error(`Texture format type ${type} cannot be written yet`);
    }
  }

  Object.assign(L, {
    c5, parseShadowTextures, parseHMT, parseHOB, parseHMP, hobSetPartGeometry, craftImportSlots, hobMoveHardpoints, craftImportPlacement,
    craftClipBake, hobImportCraft, parseAnim, writeAnim, encodeJpeg, parseSpriteAnim, spriteKeys, nearest, encodeTexture
  });
};
