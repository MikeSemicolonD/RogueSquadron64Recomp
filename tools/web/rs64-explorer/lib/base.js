// The ROM's data blob and its assets, plus the file formats every other part uses: inflate, CRC-32, ZIP, BPS patches, the project file and undo history.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).base = function (L)
{
  const BLOB_START = 0x144340;
  const BLOB_DATA = BLOB_START + 0x40;

  const name16 = (dv, off) => {
    let s = '';

    for (let i = 0; i < 16; i++) {
      const c = dv.getUint8(off + i);

      if (!c)
        break;

      s += String.fromCharCode(c);
    }

    return s;
  };

  // A view over a byte array, and a DataView's bytes, both without a copy.
  const viewOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const bytesOf = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);

  const cstr = (dv, off, max = 64) => {
    let s = '';

    for (let i = 0; i < max && off + i < dv.byteLength; i++) {
      const c = dv.getUint8(off + i);

      if (!c)
        break;

      s += String.fromCharCode(c);
    }

    return s;
  };

  async function inflate(bytes)
  {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));

    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // The hidden Naboo Starfighter's textures are encrypted (decrypt_ns_hmt, key = CRC32 of !YNGWIE!): XOR with a key that rotates right
  // a byte and adds each cipher byte. Reads see the plain file, and a mod's patch is of the plain file (the game re-encrypts it).
  const NABOO_HMT = 'data/pl_crafts/koelsch_HMT';

  function nabooDecrypt(src)
  {
    const out = new Uint8Array(src.length);
    let key = 0x050FE09C;

    for (let i = 0; i < src.length; i++)
    {
      out[i] = src[i] ^ (key & 0xFF);
      key = ((((key >>> 8) | ((key & 0xFF) << 24)) >>> 0) + src[i]) >>> 0;
    }

    return out;
  }

  // Returns { assets: Map(path -> entry), read(path) -> Promise<DataView> }.
  function openRom(buf)
  {
    const rom = new Uint8Array(buf);
    const dv = new DataView(buf);

    // .v64 swaps byte pairs, .n64 reverses each word; both are put back in place, like librecomp's check_rom_start.
    const swap = { 0x37804012: 1, 0x40123780: 3 }[dv.getUint32(0)];

    if (swap)
      for (let i = 0; i + 3 < rom.length; i += 4) {
        const w = rom.slice(i, i + 4);

        for (let k = 0; k < 4; k++)
          rom[i + (k ^ swap)] = w[k];
      }

    if (dv.getUint32(0) !== 0x80371240)
      throw new Error('Not a Rogue Squadron N64 ROM (.z64, .v64 or .n64)');

    const assets = new Map();

    for (let s = 0; s < 2; s++) {
      const seg = BLOB_START + s * 0x20;
      const segName = name16(dv, seg);
      const base = BLOB_DATA + dv.getUint32(seg + 0x1C);
      const manifest = base + dv.getUint32(base);
      const count = dv.getUint16(base + 6) / 0x20;

      const walk = (i, n, dir) => {
        while (n > 0) {
          const e = manifest + i * 0x20;
          const flags = dv.getUint8(e + 0x0C);
          const nm = name16(dv, e + 0x10);

          if (flags & 0x80) {
            const sub = dv.getUint16(e + 0x0E) / 0x20;

            walk(i + 1, sub - 1, dir + nm + '/');
            i += sub;
            n -= sub;
          } else {
            const csize = dv.getUint32(e + 8);

            assets.set(dir + nm, {
              path: dir + nm,
              name: nm,
              dir: dir.slice(0, -1),
              offset: base + dv.getUint32(e),
              size: dv.getUint32(e + 4),
              csize: csize === 0xFFFFFFFF ? 0 : csize - 10,
            });

            i++;
            n--;
          }
        }
      };

      walk(0, count, segName + '/');
    }

    const cache = new Map();

    const read = async (path) => {
      if (cache.has(path))
        return cache.get(path);

      const a = assets.get(path);

      if (!a)
        throw new Error('No asset ' + path);

      let raw = a.csize ? await inflate(rom.subarray(a.offset, a.offset + a.csize)) : rom.slice(a.offset, a.offset + a.size);

      if (path === NABOO_HMT)
        raw = nabooDecrypt(raw);

      const view = viewOf(raw);

      cache.set(path, view);

      return view;
    };

    // Replaces an asset's contents for later reads (an edit that changes its size).
    const write = (path, bytes) => cache.set(path, viewOf(bytes));

    // A new path that reads as an existing asset (a mod level's copies of its template's files); edits to it stay its own.
    const aliases = new Map();

    // Every alias made this session, kept after unalias: undo history can still hold edits to a deleted mod level's files.
    const aliasSources = new Map();

    const alias = (path, from) => {
      const a = assets.get(from);

      if (!a || assets.has(path) && !aliases.has(path))
        return;

      const name = path.slice(path.lastIndexOf('/') + 1);

      if (aliasSources.has(path) && aliasSources.get(path) !== from)
        cache.delete(path);

      assets.set(path, { ...a, path, name, dir: path.slice(0, path.lastIndexOf('/')) });
      aliases.set(path, from);
      aliasSources.set(path, from);
    };

    // The edited bytes stay cached, so undoing a level's delete brings its edits back.
    const unalias = (path) => {
      if (aliases.delete(path))
        assets.delete(path);
    };

    return { assets, read, write, alias, unalias, aliases, aliasSources };
  }

  // ---- Edit history: every asset change as before / after bytes; begin/end group a drag into one step ----
  function createHistory() {
    let open = null;
    let depth = 0;

    const h = {
      steps: [],
      at: 0,
      begin(label) {
        depth++;
        open ??= { label, changes: [] };
      },
      end() {
        depth = Math.max(depth - 1, 0);

        if (depth)
          return;

        const s = open;

        open = null;

        if (s?.changes.length)
          h.push(s);
      },
      commit(path, before, after, label = path) {
        if (open)
          open.changes.push({ path, before, after });
        else
          h.push({ label, changes: [{ path, before, after }] });
      },
      // context(): where the edit was made (the page's own view state), kept on the step so undo can go back there.
      push(step) {
        step.ctx ??= h.context?.();
        h.steps.length = h.at;
        h.steps.push(step);
        h.at = h.steps.length;
      },
      undo() {
        if (!h.at)
          return [];

        return h.steps[--h.at].changes.map((c) => ({ path: c.path, bytes: c.before })).reverse();
      },
      redo() {
        if (h.at >= h.steps.length)
          return [];

        return h.steps[h.at++].changes.map((c) => ({ path: c.path, bytes: c.after }));
      },
    };

    return h;
  }

  // ---- Mod export: texture encoding, BPS patches, stored zip ----

  const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;

    for (let k = 0; k < 8; k++)
      c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;

    return c >>> 0;
  });

  function crc32(bytes) {
    let c = 0xFFFFFFFF;

    for (let i = 0; i < bytes.length; i++)
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);

    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // BPS patch turning src into dst (both Uint8Array); applied by librecomp's recomp::patcher::patch_rom. Bytes unchanged in place are
  // SourceRead, bytes found elsewhere in src are SourceCopy (data that moved, e.g. DAT sections after an added item), and only what
  // is really new is stored (TargetRead), so a patch made from an original asset carries none of its data.
  function encodeBPS(src, dst)
  {
    const out = [];

    const num = (v) => {
      for (;;) {
        const x = v % 128;

        v = Math.floor(v / 128);
        if (v === 0) { out.push(0x80 | x); return; }
        out.push(x);
        v--;
      }
    };

    const same = (i) => i < src.length && src[i] === dst[i];
    const key = (a, i) => ((a[i] << 24) | (a[i + 1] << 16) | (a[i + 2] << 8) | a[i + 3]) >>> 0;
    const where = new Map();

    for (let i = 0; i + 4 <= src.length; i++) {
      const k = key(src, i);
      let l = where.get(k);

      if (!l)
        where.set(k, (l = []));

      if (l.length < 16)
        l.push(i);
    }

    out.push(0x42, 0x50, 0x53, 0x31);
    num(src.length);
    num(dst.length);
    num(0);

    let pending = -1;
    let srcRel = 0;

    const flush = (end) => {
      if (pending < 0)
        return;

      num((end - pending - 1) * 4 + 1);

      for (let k = pending; k < end; k++)
        out.push(dst[k]);

      pending = -1;
    };

    for (let i = 0; i < dst.length;)
    {
      let run = 0;

      while (i + run < dst.length && same(i + run))
        run++;

      // In-place runs shorter than 4 inside a changed stretch are cheaper as part of it.
      if (run >= 4 || (run && pending < 0)) {
        flush(i);
        num((run - 1) * 4);
        i += run;
        continue;
      }

      let best = 0;
      let at = 0;

      if (i + 8 <= dst.length) {
        for (const p of where.get(key(dst, i)) || [])
        {
          let n = 0;

          while (p + n < src.length && i + n < dst.length && src[p + n] === dst[i + n])
            n++;

          if (n > best) { best = n; at = p; }
        }
      }

      if (best >= 8) {
        flush(i);
        num((best - 1) * 4 + 2);

        const rel = at - srcRel;

        num(Math.abs(rel) * 2 + (rel < 0 ? 1 : 0));
        srcRel = at + best;
        i += best;
        continue;
      }

      if (pending < 0)
        pending = i;

      i++;
    }

    flush(dst.length);

    const le = (v) => out.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24);

    le(crc32(src));
    le(crc32(dst));
    le(crc32(Uint8Array.from(out)));

    return Uint8Array.from(out);
  }

  // Uncompressed zip of [{ name, data: Uint8Array }].
  function zipStore(files)
  {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let off = 0;

    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const size = f.data.length;

      const head = (sig, extra) => {
        const b = new Uint8Array(extra + name.length);
        const dv = new DataView(b.buffer);

        dv.setUint32(0, sig, true);

        return { b, dv };
      };

      const { b: lh, dv: l } = head(0x04034b50, 30);

      l.setUint16(4, 20, true);
      l.setUint16(12, 0x21, true);
      l.setUint32(14, crc, true);
      l.setUint32(18, size, true);
      l.setUint32(22, size, true);
      l.setUint16(26, name.length, true);
      lh.set(name, 30);

      const { b: ch, dv: c } = head(0x02014b50, 46);

      c.setUint16(4, 20, true);
      c.setUint16(6, 20, true);
      c.setUint16(14, 0x21, true);
      c.setUint32(16, crc, true);
      c.setUint32(20, size, true);
      c.setUint32(24, size, true);
      c.setUint16(28, name.length, true);
      c.setUint32(42, off, true);
      ch.set(name, 46);
      parts.push(lh, f.data);
      central.push(ch);
      off += lh.length + size;
    }

    const cdSize = central.reduce((s, b) => s + b.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);

    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true);
    e.setUint32(16, off, true);

    const all = [...parts, ...central, end];
    const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
    let p = 0;
    for (const b of all) { out.set(b, p); p += b.length; }

    return out;
  }

  // Reads a stored (uncompressed) zip such as zipStore writes.
  function zipRead(bytes) {
    const out = new Map();

    for (const e of zipEntries(bytes))
    {
      if (e.method !== 0)
        throw new Error('Compressed zip entries are not supported');

      out.set(e.name, e.data);
    }

    return out;
  }

  // Reads a stored or deflated zip, such as a .nrm code mod.
  async function zipUnpack(bytes)
  {
    const out = new Map();

    for (const e of zipEntries(bytes))
    {
      if (e.method !== 0 && e.method !== 8)
        throw new Error('Unsupported zip compression');

      const raw = e.method === 8 && new Blob([e.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));

      out.set(e.name, raw ? new Uint8Array(await new Response(raw).arrayBuffer()) : e.data);
    }

    return out;
  }

  // A zip's entries by its central directory: name, compression method and the stored bytes.
  function zipEntries(bytes) {
    const dv = viewOf(bytes);
    const dec = new TextDecoder();
    const out = [];
    let end = bytes.length - 22;

    while (end >= 0 && dv.getUint32(end, true) !== 0x06054b50)
      end--;

    if (end < 0)
      throw new Error('Not a zip file');

    let at = dv.getUint32(end + 16, true);

    for (let i = 0; i < dv.getUint16(end + 10, true); i++)
    {
      if (dv.getUint32(at, true) !== 0x02014b50)
        throw new Error('Bad zip directory');

      const method = dv.getUint16(at + 10, true);
      const size = dv.getUint32(at + 20, true);
      const nameLen = dv.getUint16(at + 28, true);
      const local = dv.getUint32(at + 42, true);
      const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
      const data = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);

      if (data + size > bytes.length)
        throw new Error('Truncated zip');

      out.push({ name, method, data: bytes.subarray(data, data + size) });
      at += 46 + nameLen + dv.getUint16(at + 30, true) + dv.getUint16(at + 32, true);
    }

    return out;
  }

  // Applies a BPS patch as encodeBPS writes it (SourceRead, TargetRead, SourceCopy), checking all three CRCs.
  function applyBPS(src, patch)
  {
    let p = 4;

    const num = () => {
      let data = 0;
      let shift = 1;

      for (;;) {
        if (p >= patch.length - 12)
          throw new Error('Truncated BPS patch');

        const x = patch[p++];

        data += (x & 0x7f) * shift;

        if (x & 0x80)
          return data;

        shift *= 128;
        data += shift;
      }
    };

    if (String.fromCharCode(...patch.subarray(0, 4)) !== 'BPS1' || patch.length < 16)
      throw new Error('Not a BPS patch');

    const srcSize = num();
    const dst = new Uint8Array(num());
    const meta = num();

    p += meta;

    if (srcSize !== src.length)
      throw new Error('Patch is for a different file');

    let o = 0;
    let srcOff = 0;

    while (p < patch.length - 12) {
      const a = num();
      const len = Math.floor(a / 4) + 1;
      const type = a % 4;

      if (type === 0)
        dst.set(src.subarray(o, o + len), o);
      else if (type === 1)
        dst.set(patch.subarray(p, (p += len)), o);
      else if (type === 2) {
        const raw = num();

        srcOff += (raw & 1 ? -1 : 1) * Math.floor(raw / 2);
        dst.set(src.subarray(srcOff, (srcOff += len)), o);
      } else
        throw new Error('TargetCopy is not supported');

      o += len;
    }

    const u32 = (k) => (patch[k] | (patch[k + 1] << 8) | (patch[k + 2] << 16) | (patch[k + 3] << 24)) >>> 0;

    if (u32(patch.length - 12) !== crc32(src) || u32(patch.length - 8) !== crc32(dst))
      throw new Error('Patch checksum mismatch');

    return dst;
  }

  // Project file: a stored zip of project.json (ROM CRC, steps), assets/<path>.bps (original -> current) and history/<n>.bps (before ->
  // after; each before is the earlier afters replayed from the original). Patches only, no game data.
  const PROJECT_FORMAT = 'rs64-explorer-project';

  // aliases: path -> the stock asset it reads as, for each edited path that is a mod level's copy (rom.aliasSources).
  function projectWrite({ romCrc, originals, current, history, aliases = new Map() })
  {
    const enc = new TextEncoder();
    const files = [];
    const steps = [];
    let n = 0;

    for (const s of history.steps) {
      steps.push({
        label: s.label,
        changes: s.changes.map((c) => {
          files.push({ name: `history/${n}.bps`, data: encodeBPS(c.before, c.after) });

          return { path: c.path, patch: n++ };
        })
      });
    }

    const assets = [...current.keys()].filter((p) => originals.has(p));

    for (const p of assets)
      files.push({ name: `assets/${p}.bps`, data: encodeBPS(originals.get(p), current.get(p)) });

    const json = { format: PROJECT_FORMAT, version: 1, romCrc: romCrc >>> 0, assets, at: history.at, steps, aliases: Object.fromEntries(aliases) };

    return zipStore([{ name: 'project.json', data: enc.encode(JSON.stringify(json, null, 1)) }, ...files]);
  }

  // readOriginal(path, { from, peek }) -> Promise<Uint8Array> of the asset as in the ROM. from is the stock asset an aliased path reads as;
  // peek(path) is a file's saved contents when its original is empty (mod/levels.json), for older projects that have no aliases.
  async function projectRead(bytes, romCrc, readOriginal)
  {
    let files;
    let json;

    try {
      files = zipRead(bytes);
      json = JSON.parse(new TextDecoder().decode(files.get('project.json')));
    } catch {
      throw new Error('Not an RS64 Explorer project');
    }

    if (json?.format !== PROJECT_FORMAT)
      throw new Error('Not an RS64 Explorer project');

    if (json.romCrc !== romCrc >>> 0)
      throw new Error('This project was made with a different ROM');

    const patch = (name) => {
      const b = files.get(name);

      if (!b)
        throw new Error('Not an RS64 Explorer project');

      return b;
    };

    const peek = (p) => (json.assets.includes(p) ? applyBPS(new Uint8Array(0), patch(`assets/${p}.bps`)) : null);
    const original = (p) => readOriginal(p, { from: json.aliases?.[p], peek });
    const state = new Map();
    const history = createHistory();

    for (const s of json.steps) {
      const changes = [];

      for (const c of s.changes)
      {
        if (!state.has(c.path))
          state.set(c.path, await original(c.path));

        const before = state.get(c.path);
        const after = applyBPS(before, patch(`history/${c.patch}.bps`));

        state.set(c.path, after);
        changes.push({ path: c.path, before, after });
      }

      history.steps.push({ label: s.label, changes });
    }

    history.at = json.at;

    const current = new Map();

    for (const p of json.assets)
      current.set(p, applyBPS(await original(p), patch(`assets/${p}.bps`)));

    return { current, history };
  }

  Object.assign(L, {
    name16, viewOf, bytesOf, cstr, inflate, openRom, createHistory, crc32, encodeBPS, zipStore, zipRead, zipUnpack, applyBPS, projectWrite,
    projectRead
  });
};
