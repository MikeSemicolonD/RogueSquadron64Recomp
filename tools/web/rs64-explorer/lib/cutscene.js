// Cutscenes: the file format, editing and baking, camera shots, and title crawls with their fonts.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).cutscene = function (L)
{
  const {
    viewOf, cstr, bytesOf
  } = L;

  // Moves a cutscene by (dx, dz) world units: every camera's position channels and each root actor's (children ride on their parent).
  // Positions are stored at 4x world.
  function cutsceneShift(bytes, dx, dz)
  {
    const data = parseCutscene(viewOf(bytes));

    const add = (keys, d) => {
      for (let i = 0; i < keys.length; i += 3)
        keys[i] += d * 4;
    };

    for (const c of data.cameras.filter(Boolean))
    {
      add(c[0], dx);
      add(c[2], dz);
    }

    for (const a of data.actors.filter((x) => x.parent < 0))
    {
      if (a.animated) {
        add(a.ch[0], dx);
        add(a.ch[2], dz);
      } else {
        a.value[0] += dx * 4;
        a.value[2] += dz * 4;
      }
    }

    return writeCutscene(data);
  }

  // ---- Opening crawls: front_TXT 0x3E-0x41 are chapters I-IV ("*}chapter\n\n*{title\n\nbody"), each ending on backdrop/planet_<n> ----
  const CRAWL_PLANETS = ['Tatooine', 'the Jade Moon', 'Taloraan', 'Mon Calamari'];
  const CRAWL_PATH = (name) => 'mod/assets/crawl/' + name + '/crawl.json';

  // The characters the host keeps in crawl text (crawlText in src/game/mod_content/mod_levels.h).
  const CRAWL_SAFE = /[A-Za-z0-9 \n!?,.:;'/\\\-_()]/;
  const crawlFontGaps = (text) => [...new Set([...text].filter((c) => !CRAWL_SAFE.test(c)))];

  function splitCrawl(s)
  {
    const m = /^(?:\*\}([^\n]*)\n\n)?\*\{([^\n]*)\n\n?([\s\S]*)$/.exec(s) || [];

    return { chapter: m[1] ?? '', title: m[2] ?? '', body: m[3] ?? s };
  }

  const stockCrawls = (frontText) => [0, 1, 2, 3].map((i) => ({ ...splitCrawl(frontText[0x3E + i] ?? ''), planet: i }));

  // Camera keys (the host's CrawlKey): { at seconds, pos [x, y, z], rot [x, y, z] degrees as a DAT rotation }, sorted by time.
  const vec3Of = (v) => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number') ? [...v] : null);
  const crawlKeys = (v) => (Array.isArray(v) ? v : []).flatMap((k) => {
    const pos = vec3Of(k?.pos);
    const rot = k?.rot === undefined ? [0, 0, 0] : vec3Of(k.rot);

    return typeof k?.at === 'number' && pos && rot ? [{ at: k.at, pos, rot }] : [];
  }).sort((a, b) => a.at - b.at);

  // The game's own camera as keys: still until the pan at 84.5 s, then 5 units down by 88.5 s (setModelViewerObjectTransform's drop).
  const CRAWL_STOCK_CAMERA = [
    { at: 0, pos: [0, 0, 0], rot: [0, 0, 0] },
    { at: 84.5, pos: [0, 0, 0], rot: [0, 0, 0] },
    { at: 88.5, pos: [0, 5, 0], rot: [0, 0, 0] }
  ];

  // As the host's crawlCameraAt: quadratic ease in/out between keys, held outside them.
  function crawlCameraAt(keys, s)
  {
    let j = 0;

    while (j + 1 < keys.length && s >= keys[j + 1].at)
      j++;

    const a = keys[j];
    const b = keys[Math.min(j + 1, keys.length - 1)];
    const span = b.at - a.at;
    const k = span > 0 ? Math.min(1, Math.max(0, (s - a.at) / span)) : 0;
    const e = k <= 0.5 ? 2 * k * k : 1 - 2 * (1 - k) ** 2;
    const mix = (p, q) => p.map((v, i) => v + (q[i] - v) * e);

    return { pos: mix(a.pos, b.pos), rot: mix(a.rot, b.rot) };
  }

  function crawlParse(text)
  {
    let d = {};

    try {
      d = JSON.parse(text);
    } catch {}

    if (!d || typeof d !== 'object')
      d = {};

    const str = (v) => (typeof v === 'string' ? v : '');
    const chapterNo = (v, none) => (Number.isInteger(v) && v >= 0 && v <= 3 ? v : none);

    return {
      chapter: str(d.chapter),
      title: str(d.title),
      body: str(d.body),
      planet: d.planet === 'own' ? 'own' : chapterNo(d.planet, 0),
      base: chapterNo(d.base, 0),
      replaces: chapterNo(d.replaces, -1),
      camera: crawlKeys(d.camera)
    };
  }

  function crawlWrite(c)
  {
    const out = { chapter: c.chapter, title: c.title, body: c.body, planet: c.planet };

    if (c.planet === 'own')
      out.base = c.base;

    if (c.replaces >= 0)
      out.replaces = c.replaces;

    if (c.camera?.length)
      out.camera = c.camera;

    return JSON.stringify(out, null, 1) + '\n';
  }

  // starwars50 (font id 3 in the font table 0x8009FC10): charset (+0xC) and one advance byte per glyph (+0x18); the strip asset is an
  // 8-byte header (u16 4, u16 0, u16 cell width, u16 height) and I4 glyphs in charset order.
  // data/fonts/<name>: a 12-byte header (u16 width at +4, u16 height at +6), then the I4 strip.
  const FONT_STRIP_HEADER = 12;

  function crawlFont(romBytes, strip)
  {
    const w32 = (v) => { const o = v - 0x80000400 + 0x1000; return ((romBytes[o] << 24) | (romBytes[o + 1] << 16) | (romBytes[o + 2] << 8) | romBytes[o + 3]) >>> 0; };
    const at = (v) => v - 0x80000400 + 0x1000;
    const obj = w32(0x8009FC10 + 3 * 4);
    const count = (romBytes[at(obj)] << 8) | romBytes[at(obj) + 1];
    const charset = at(w32(obj + 0xC));
    const widths = at(w32(obj + 0x18));
    const glyphs = new Map();

    for (let i = 0; i < count; i++)
      glyphs.set(String.fromCharCode(romBytes[charset + i]), { index: i, width: romBytes[widths + i] });

    const cell = strip.getUint16(4);

    return { cell, glyphs, pixels: new Uint8Array(strip.buffer, strip.byteOffset + FONT_STRIP_HEADER, strip.byteLength - FONT_STRIP_HEADER) };
  }

  // ---- Fonts and language glyph packs (src/game/lang/lang_core.h, docs/guides/modding-languages.md) ----
  // The game's fonts by font id (table 0x8009FC10; docs/guides/adding-menus-and-buttons.md "Fonts"), each once: object +0 glyph count, +2 cell
  // width, +4 cell height, +6 drawn height, +0xC charset, +0x10 name, +0x18 one advance byte per glyph. A language mod extends every
  // font but credits and starwars50 (lang_core.h extends_font).
  function gameFonts(romBytes)
  {
    const at = (v) => v - 0x80000400 + 0x1000;
    const w32 = (v) => ((romBytes[at(v)] << 24) | (romBytes[at(v) + 1] << 16) | (romBytes[at(v) + 2] << 8) | romBytes[at(v) + 3]) >>> 0;
    const h16 = (v) => (romBytes[at(v)] << 8) | romBytes[at(v) + 1];
    const out = new Map();

    for (let id = 0; id < 12; id++)
    {
      const obj = w32(0x8009FC10 + id * 4);
      let name = '';

      for (let o = at(w32(obj + 0x10)); romBytes[o] && name.length < 16; o++)
        name += String.fromCharCode(romBytes[o]);

      if (out.has(name))
        continue;

      const count = h16(obj);
      const charset = at(w32(obj + 0xC));
      const widths = at(w32(obj + 0x18));

      out.set(name, {
        id,
        name,
        count,
        cellW: h16(obj + 2),
        cellH: h16(obj + 4),
        drawn: h16(obj + 6),
        extended: name !== 'credits' && name !== 'starwars50',
        charset: String.fromCharCode(...romBytes.subarray(charset, charset + count)),
        widths: [...romBytes.subarray(widths, widths + count)]
      });
    }

    return [...out.values()];
  }

  // A glyph pack (lang/glyphs/<font>.bin): "RSG1", u16 cell width (even), u16 cell height, u32 count, then per glyph u32 code point, u8
  // advance and cell_w x cell_h I4 pixels, high nibble first; all big-endian, exactly 12 + count x (5 + cell_w x cell_h / 2) bytes.
  // pixels holds one 0-15 level per pixel. null for what the host would skip.
  function glyphPackParse(bytes)
  {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RSG1')
      return null;

    const cellW = dv.getUint16(4);
    const cellH = dv.getUint16(6);
    const count = dv.getUint32(8);
    const size = (cellW * cellH) / 2;

    if (!cellW || !cellH || cellW & 1 || bytes.length !== 12 + count * (5 + size))
      return null;

    const glyphs = [];

    for (let i = 0, o = 12; i < count; i++, o += 5 + size)
    {
      const pixels = new Uint8Array(cellW * cellH);

      for (let k = 0; k < size; k++) {
        pixels[k * 2] = bytes[o + 5 + k] >> 4;
        pixels[k * 2 + 1] = bytes[o + 5 + k] & 15;
      }

      glyphs.push({ cp: dv.getUint32(o), advance: bytes[o + 4], pixels });
    }

    return { cellW, cellH, glyphs };
  }

  function glyphPackWrite({ cellW, cellH, glyphs }) {
    const size = (cellW * cellH) / 2;
    const out = new Uint8Array(12 + glyphs.length * (5 + size));
    const dv = new DataView(out.buffer);

    out.set([0x52, 0x53, 0x47, 0x31]);
    dv.setUint16(4, cellW);
    dv.setUint16(6, cellH);
    dv.setUint32(8, glyphs.length);

    glyphs.forEach((g, i) => {
      const o = 12 + i * (5 + size);

      dv.setUint32(o, g.cp);
      out[o + 4] = g.advance;

      for (let k = 0; k < size; k++)
        out[o + 5 + k] = ((g.pixels[k * 2] & 15) << 4) | (g.pixels[k * 2 + 1] & 15);
    });

    return out;
  }

  // Which characters a .ttf / .otf file has glyphs for, from its cmap table (subtables of format 4 and 12, all taken together): a test
  // (cp) => bool, or null for a file it cannot read (a TrueType collection, a compressed WOFF).
  function fontCovers(bytes)
  {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (o) => dv.getUint16(o);
    const u32 = (o) => dv.getUint32(o);

    if (bytes.length < 12 || ![0x10000, 0x4F54544F, 0x74727565].includes(u32(0)))
      return null;

    let cmap = -1;

    for (let i = 0, n = u16(4); i < n; i++)
      if (u32(12 + i * 16) === 0x636D6170)
        cmap = u32(12 + i * 16 + 8);

    if (cmap < 0)
      return null;

    const tests = [];

    for (let i = 0, n = u16(cmap + 2); i < n; i++) {
      const at = cmap + u32(cmap + 4 + i * 8 + 4);
      const format = u16(at);

      if (format === 4) {
        const seg = u16(at + 6) / 2;
        const end = at + 14;
        const start = end + seg * 2 + 2;
        const delta = start + seg * 2;
        const range = delta + seg * 2;

        tests.push((c) => {
          for (let k = 0; k < seg; k++)
          {
            if (c > u16(end + k * 2) || c < u16(start + k * 2))
              continue;

            const ro = u16(range + k * 2);
            const g = ro ? u16(range + k * 2 + ro + (c - u16(start + k * 2)) * 2) : c;

            return g !== 0 && ((g + u16(delta + k * 2)) & 0xFFFF) !== 0;
          }

          return false;
        });
      } else if (format === 12) {
        const groups = u32(at + 12);

        tests.push((c) => {
          for (let k = 0; k < groups; k++) {
            const o = at + 16 + k * 12;

            if (c >= u32(o) && c <= u32(o + 4))
              return u32(o + 8) + (c - u32(o)) !== 0;
          }

          return false;
        });
      }
    }

    return tests.length ? (c) => tests.some((t) => t(c)) : null;
  }

  // The characters a language's text files (lang/front.json, game.json, voice.json: { id: text }) need beyond ASCII, sorted.
  function langChars(texts) {
    const cps = new Set();

    for (const t of texts)
    {
      let doc = null;

      try {
        doc = JSON.parse(t);
      } catch {}

      for (const v of doc && typeof doc === 'object' ? Object.values(doc) : [])
        for (const ch of String(v))
          if (ch.codePointAt(0) > 0x7E)
            cps.add(ch.codePointAt(0));
    }

    return [...cps].sort((a, b) => a - b);
  }

  // The crawl page as buildModelViewerTextPage 0x800CA714 lays it out, in units of a 64 px glyph cell: { glyphs: [{ ch, glyph, x, y, xs,
  // ys }] (quad centred on x, y), height = lines x 1.2 }. Each "\n" line is 1.2 lower (blank ones too). "*}" lines are the chapter (scale
  // 0.869565 x 0.769231 from -0.0652174), "*{" the title (1.2 x 1.8 from 0.1), both centred; body lines wrap at the first space past 7.7, a
  // line whose spaces would close by more than 0.1 each is broken a word earlier, and wrapped lines are justified to 8.7. A glyph advances
  // its width byte / 64 x xs, a space 0.28. The line width is the last glyph's position; everything is then shifted left by 4.35.
  function crawlLayout(font, text) {
    const glyphs = [];
    let line = 0;

    for (const src of text.split('\n'))
    {
      const kind = src.startsWith('*}') ? 'chapter' : (src.startsWith('*{') ? 'title' : 'body');
      const [xs, ys, x0] = kind === 'chapter' ? [0.869565, 0.769231, -0.0652174] : (kind === 'title' ? [1.2, 1.8, 0.1] : [1, 1, 0]);
      let chars = [...(kind === 'body' ? src : src.slice(2))].filter((c) => c === ' ' || font.glyphs.has(c));

      do {
        const lay = (n) => {
          const out = [];
          let x = x0;
          let spaces = 0;

          for (let i = 0; i < n; i++)
          {
            if (chars[i] === ' ') {
              x += 0.28;

              if (out.length)
                spaces++;

              continue;
            }

            out.push({ ch: chars[i], glyph: font.glyphs.get(chars[i]).index, x, spaces, xs, ys });
            x += (font.glyphs.get(chars[i]).width / 64) * xs;
          }

          return out;
        };

        let end = chars.length;
        let wrapped = false;

        for (let i = 0, x = x0; kind === 'body' && i < chars.length; i++)
        {
          if (chars[i] === ' ' && x > 7.7) {
            [end, wrapped] = [i, true];
            break;
          }

          x += chars[i] === ' ' ? 0.28 : (font.glyphs.get(chars[i]).width / 64) * xs;
        }

        let placed = lay(end);
        const gapOf = (p) => (8.7 - (p.at(-1)?.x ?? 0)) / (p.at(-1)?.spaces || 1);

        if (kind === 'body' && placed.at(-1)?.spaces && gapOf(placed) < -0.1)
        {
          const prev = chars.lastIndexOf(' ', end - 1);

          if (prev > 0) {
            [end, wrapped] = [prev, true];
            placed = lay(end);
          }
        }

        const W = placed.at(-1)?.x ?? 0;
        const gap = kind === 'body' && wrapped && placed.at(-1)?.spaces ? gapOf(placed) : 0;

        for (const g of placed)
        {
          g.x += (kind === 'body' ? g.spaces * gap : (8.7 - W) / 2) - 4.35;
          g.y = line * 1.2;
          delete g.spaces;
          glyphs.push(g);
        }

        chars = chars.slice(end + (wrapped ? 1 : 0));
        line++;
      } while (chars.length);
    }

    return { glyphs, height: line * 1.2 };
  }

  // ---- Cutscenes: data/cuts/idN_{intro,extro,special} (VRML exports; read by the cinematic overlay) ----
  // Header: +0x44 frame count, +0x4A actor count, +0x4E event count, +0x50 length (s), +0x54 frames per second.
  // Events at +0x58 (0x18): type, frame, then params (type 0 = voice id). Camera: the first non-zero of 6 entries of 8 channel starts
  // at +0x1318. Actors at +0x13D8 (0x4C): name[28], flags byte at +0x1F (0x80 model, 0x40 animated, low 6 bits parent actor, 0x3F root),
  // 11 words at +0x20: channel starts when animated, else the static values as floats. Keys at +0x25AC: (value, slope, time 0..1).
  // Camera channels: position xyz, rotation axis xyz, angle (deg), field of view (deg). Actor channels: position xyz, scale input,
  // axis xyz, angle (deg), pivot xyz. Positions and pivots are 4x world units (x 0.25).
  function parseCutscene(dv)
  {
    const u16 = (o) => dv.getUint16(o);
    const u32 = (o) => dv.getUint32(o);
    const f = (o) => dv.getFloat32(o);
    const nKeys = u32(0x25a8);
    const starts = new Set();
    let camera = null;
    const cams = [];

    for (let i = 0; i < 6; i++)
    {
      const w = [...Array(8)].map((_, k) => u32(0x1318 + i * 0x20 + k * 4));

      if (!w.some((x) => x))
        continue;

      camera ??= w;
      cams[i] = w;
      w.forEach((s) => starts.add(s));
    }

    const actors = [];

    for (let i = 0; i < u16(0x4a); i++)
    {
      const o = 0x13d8 + i * 0x4c;
      const flags = dv.getUint8(o + 0x1f);
      const animated = !!(flags & 0x40);
      const w = [...Array(11)].map((_, k) => (animated ? u32(o + 0x20 + k * 4) : f(o + 0x20 + k * 4)));

      if (animated)
        w.forEach((s) => starts.add(s));

      actors.push({ name: cstr(dv, o, 28), flags, model: !!(flags & 0x80), animated, parent: (flags & 0x3f) === 0x3f ? -1 : flags & 0x3f, w });
    }

    const sorted = [...starts].sort((a, b) => a - b);

    // Each channel's original start and keys, so writeCutscene keeps unedited channels (and shared runs) where they were.
    const keyStarts = new Map();

    // A channel runs to the next start, and never past its end key (time > 1, the cutscene length).
    const channel = (s) => {
      let e = Math.min(sorted.find((x) => x > s) ?? nKeys, nKeys);

      for (let i = s + 1; i < e; i++)
        if (f(0x25ac + i * 12 + 8) > 1) { e = i + 1; break; }

      const keys = new Float32Array(Math.max(0, e - s) * 3);

      for (let i = 0; i < keys.length; i++)
        keys[i] = f(0x25ac + s * 12 + i * 4);

      keyStarts.set(keys, { start: s, keys: keys.slice() });

      return keys;
    };

    const events = [];

    for (let i = 0; i < u16(0x4e); i++)
    {
      const o = 0x58 + i * 0x18;

      events.push({ type: u32(o), frame: u32(o + 4), p: [u32(o + 8), u32(o + 12), u32(o + 16), u32(o + 20)] });
    }

    // All six camera entries (unused ones empty); event type 4 switches between them. camera is the first used entry (the same arrays).
    const cameras = [...Array(6)].map((_, i) => cams[i] && cams[i].map(channel));

    return {
      name: cstr(dv, 0, 64),
      frames: u32(0x44),
      length: f(0x50),
      fps: f(0x54),
      events,
      camera: cameras.find(Boolean) ?? null,
      cameras,
      actors: actors.map((a) => ({ ...a, ch: a.animated ? a.w.map(channel) : null, value: a.animated ? null : a.w })),
      raw: bytesOf(dv).slice(),
      keyStarts,
    };
  }

  // The inverse of parseCutscene, byte-exact when nothing changed. Any channel change rebuilds the key block gap-free (a channel runs to
  // the next start, so a stale run would join the channel before it): unchanged channels in original order, shared runs kept, then the rest.
  function writeCutscene(data)
  {
    const raw = data.raw;
    const oldKeys = viewOf(raw).getUint32(0x25a8);
    const chans = [...data.cameras.flatMap((c) => c ?? []), ...data.actors.flatMap((a) => (a.animated ? a.ch : []))];

    const kept = (keys) => {
      const was = data.keyStarts?.get(keys);

      return was && was.keys.length === keys.length && was.keys.every((v, i) => Object.is(v, keys[i])) ? was.start : null;
    };

    const same = chans.every((k) => kept(k) != null);
    const newStart = new Map();
    const runs = [];
    let nKeys = same ? oldKeys : 0;

    if (!same)
    {
      const byOld = new Map();

      for (const k of chans.filter((x) => kept(x) != null).sort((a, b) => kept(a) - kept(b)))
      {
        if (!byOld.has(kept(k))) {
          byOld.set(kept(k), nKeys);
          runs.push(k);
          nKeys += k.length / 3;
        }

        newStart.set(k, byOld.get(kept(k)));
      }

      for (const k of chans)
        if (!newStart.has(k)) {
          newStart.set(k, nKeys);
          runs.push(k);
          nKeys += k.length / 3;
        }

      // The game skips a camera entry whose first word (channel 0's start) is 0, so key 0 then holds an unused pad key.
      if (data.cameras.some((c) => c && newStart.get(c[0]) === 0)) {
        for (const [k, s] of newStart)
          newStart.set(k, s + 1);

        runs.unshift(new Float32Array(3));
        nKeys++;
      }
    }

    const startOf = (keys) => (same ? kept(keys) : newStart.get(keys));
    const camStarts = data.cameras.map((c) => c && c.map(startOf));
    const actorWords = data.actors.map((a) => (a.animated ? a.ch.map(startOf) : null));
    const out = new Uint8Array(0x25ac + nKeys * 12);
    const dv = new DataView(out.buffer);

    out.set(raw.subarray(0, Math.min(raw.length, out.length)));

    const oldEvents = dv.getUint16(0x4e);
    const oldActors = dv.getUint16(0x4a);

    dv.setUint32(0x44, data.frames);

    // The game sizes its node pools from these: cameras in use, actors, and non-model (group) actors.
    dv.setUint16(0x48, data.cameras.filter(Boolean).length);
    dv.setUint16(0x4a, data.actors.length);
    dv.setUint16(0x4c, data.actors.filter((a) => !a.model).length);
    dv.setUint16(0x4e, data.events.length);
    dv.setFloat32(0x50, data.length);
    dv.setFloat32(0x54, data.fps);
    out.fill(0, 0x58 + data.events.length * 0x18, 0x58 + Math.max(oldEvents, data.events.length) * 0x18);
    data.events.forEach((e, i) => [e.type, e.frame, ...e.p].forEach((v, k) => dv.setUint32(0x58 + i * 0x18 + k * 4, v >>> 0)));

    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 8; k++)
        dv.setUint32(0x1318 + i * 0x20 + k * 4, camStarts[i]?.[k] ?? 0);

    out.fill(0, 0x13d8 + data.actors.length * 0x4c, 0x13d8 + Math.max(oldActors, data.actors.length) * 0x4c);

    data.actors.forEach((a, i) => {
      const o = 0x13d8 + i * 0x4c;

      // The name block keeps its original tail bytes unless the name changed (or the actor is new).
      if (i >= oldActors || cstr(viewOf(raw), o, 28) !== a.name) {
        out.fill(0, o, o + 0x1f);

        for (let k = 0; k < Math.min(27, a.name.length); k++)
          out[o + k] = a.name.charCodeAt(k);
      }

      out[o + 0x1f] = (a.model ? 0x80 : 0) | (a.animated ? 0x40 : 0) | (a.parent < 0 ? 0x3f : a.parent);

      for (let k = 0; k < 11; k++) {
        if (a.animated)
          dv.setUint32(o + 0x20 + k * 4, actorWords[i][k]);
        else
          dv.setFloat32(o + 0x20 + k * 4, a.value[k]);
      }
    });

    dv.setUint32(0x25a8, nKeys);

    let at = 0x25ac;

    for (const keys of runs)
      for (const v of keys)
        dv.setFloat32((at += 4) - 4, v);

    return out;
  }

  // ---- Cutscene edits (in place on parseCutscene data; a limit throws before anything changes) ----
  // The fixed layout allows 200 events (0x58..0x1318), 6 camera entries and 60 actors (0x13D8..0x25A8).
  const CUT_LIMITS = { events: 200, cameras: 6, actors: 60 };

  // Event types whose p0 (type 11: its low 16 bits) is an actor index.
  const CUT_ACTOR_EVENTS = new Set([5, 6, 7, 8, 11, 13, 16, 18]);
  const cutActorRef = (e) => (e.type === 11 ? e.p[0] & 0xffff : e.p[0]);
  const cutChannel = (data, ref) => (ref.cam != null ? data.cameras[ref.cam] : data.actors[ref.actor].ch);

  // Slope of key j: the line to the next key (the game's evaluation is value + slope * (t - time) from the last key); 0 on the last key.
  function cutRecomputeSlopes(keys, from = 0, to = keys.length / 3 - 1)
  {
    const n = keys.length / 3;

    for (let j = Math.max(0, from); j <= Math.min(to, n - 1); j++)
    {
      // The last real key holds to the end, and the sentinel after it takes its value.
      if (j < n - 1 && keys[(j + 1) * 3 + 2] > 1 && keys[j * 3 + 2] <= 1)
      {
        keys[j * 3 + 1] = 0;
        keys[(j + 1) * 3] = keys[j * 3];
      }
      else
      {
        const dt = j < n - 1 ? keys[(j + 1) * 3 + 2] - keys[j * 3 + 2] : 0;

        keys[j * 3 + 1] = dt > 0 ? (keys[(j + 1) * 3] - keys[j * 3]) / dt : 0;
      }
    }

    return keys;
  }

  function cutAddEvent(data, ev) {
    if (data.events.length >= CUT_LIMITS.events)
      throw new Error(`Cutscene limit: ${CUT_LIMITS.events} events`);

    let i = data.events.length;

    while (i > 0 && data.events[i - 1].frame > ev.frame)
      i--;

    data.events.splice(i, 0, ev);

    return i;
  }

  function cutRemoveEvent(data, i) {
    data.events.splice(i, 1);
  }

  function cutMoveEvent(data, i, frame)
  {
    const [ev] = data.events.splice(i, 1);

    // An event already past the end (it fires once gameplay starts) may stay past it.
    ev.frame = Math.max(0, Math.min(ev.frame > data.frames ? Infinity : data.frames, Math.round(frame)));

    let j = data.events.length;

    while (j > 0 && data.events[j - 1].frame > ev.frame)
      j--;

    data.events.splice(j, 0, ev);

    return j;
  }

  // Sets (within half a frame) or inserts a key at normalised time t; the slopes into and out of it follow.
  function cutSetKey(data, ref, t, value)
  {
    const chs = cutChannel(data, ref);
    const keys = chs[ref.ch];
    const n = keys.length / 3;
    const half = 0.5 / data.frames;
    let j = [...Array(n).keys()].find((k) => Math.abs(keys[k * 3 + 2] - t) < half);
    let out = keys;

    if (j == null) {
      j = 0;

      while (j < n && keys[j * 3 + 2] < t)
        j++;

      out = new Float32Array((n + 1) * 3);
      out.set(keys.subarray(0, j * 3));
      out.set(keys.subarray(j * 3), (j + 1) * 3);
      out.set([value, 0, t], j * 3);
    } else {
      out = keys.slice();
      out[j * 3] = value;
    }

    chs[ref.ch] = cutRecomputeSlopes(out, j - 1, j);

    return j;
  }

  function cutRemoveKey(data, ref, j)
  {
    if (j === 0)
      throw new Error('The first key (time 0) cannot be removed');

    const chs = cutChannel(data, ref);
    const keys = chs[ref.ch];

    if (j >= keys.length / 3 - 1)
      throw new Error('The last key (the channel\'s end marker) cannot be removed');

    const out = new Float32Array(keys.length - 3);

    out.set(keys.subarray(0, j * 3));
    out.set(keys.subarray((j + 1) * 3), j * 3);
    chs[ref.ch] = cutRecomputeSlopes(out, j - 1, j - 1);
  }

  // Every channel ends in a sentinel key past t = 1 at the cutscene length (seconds) as stock files do: the game samples forward while
  // key time <= t, so without it a channel runs on into the next channel's keys.
  const cutEnd = (data) => (data.length > 1 ? data.length : 2);
  const cutConst = (v, end) => new Float32Array([v, 0, 0, v, 0, end]);

  // A new animated actor at the origin: scale input 1 / 0.2222 (model scale 1) unless given, turned 0 deg about +Y, no pivot.
  function cutAddActor(data, name, parent = -1, scale = 1 / 0.2222)
  {
    if (data.actors.length >= CUT_LIMITS.actors)
      throw new Error(`Cutscene limit: ${CUT_LIMITS.actors} actors`);

    if (name.length > 27)
      throw new Error('Actor names are at most 27 characters');

    const init = [0, 0, 0, scale, 0, 1, 0, 0, 0, 0, 0];

    data.actors.push({ name, flags: 0, model: true, animated: true, parent, w: null, ch: init.map((v) => cutConst(v, cutEnd(data))), value: null });

    return data.actors.length - 1;
  }

  // A static actor (fixed values, no keys) becomes animated with constant channels, so it can be keyed.
  function cutAnimateActor(data, i)
  {
    const a = data.actors[i];

    if (a.animated)
      return;

    Object.assign(a, { animated: true, ch: a.value.map((v) => cutConst(v, cutEnd(data))), value: null });
  }

  function cutSetActorName(data, i, name) {
    if (name.length > 27)
      throw new Error('Actor names are at most 27 characters');

    data.actors[i].name = name;
  }

  // Removes the actor, its children (recursively) and the events that name any of them; later indices shift down.
  function cutRemoveActor(data, i)
  {
    const gone = new Set([i]);

    for (let grew = true; grew;) {
      grew = false;

      data.actors.forEach((a, k) => {
        if (!gone.has(k) && gone.has(a.parent))
          grew = gone.add(k);
      });
    }

    const map = new Map();

    data.actors.forEach((_, k) => gone.has(k) || map.set(k, map.size));
    data.events = data.events.filter((e) => !(CUT_ACTOR_EVENTS.has(e.type) && gone.has(cutActorRef(e))));

    for (const e of data.events) {
      if (!CUT_ACTOR_EVENTS.has(e.type))
        continue;

      const to = map.get(cutActorRef(e));

      e.p[0] = e.type === 11 ? ((e.p[0] & ~0xffff) | to) >>> 0 : to;
    }

    data.actors = data.actors.filter((_, k) => !gone.has(k));

    for (const a of data.actors)
      if (a.parent >= 0)
        a.parent = map.get(a.parent);
  }

  // A new camera entry holding the first camera's opening pose (or the origin looking down +Z at 50 deg).
  function cutAddCamera(data)
  {
    const k = data.cameras.findIndex((c) => !c);

    if (k < 0 || k >= CUT_LIMITS.cameras)
      throw new Error(`Cutscene limit: ${CUT_LIMITS.cameras} cameras`);

    const from = data.cameras.find(Boolean);
    const init = from ? from.map((keys) => keys[0]) : [0, 0, 0, 0, 1, 0, 0, 50];

    data.cameras[k] = init.map((v) => cutConst(v, cutEnd(data)));
    data.camera = data.cameras.find(Boolean);

    return k;
  }

  function cutRemoveCamera(data, k)
  {
    if (data.cameras.filter(Boolean).length <= 1)
      throw new Error('The last camera cannot be removed');

    data.cameras[k] = undefined;
    data.events = data.events.filter((e) => !(e.type === 4 && e.p[0] === k));
    data.camera = data.cameras.find(Boolean);
  }

  // Keeps absolute times: keys rescale, the sentinel moves to the new length, shortening ends channels at t = 1 and drops events in the
  // cut-off time; events past the old end (they fire once gameplay starts) stay past the new end.
  function cutSetLength(data, seconds)
  {
    if (Math.abs(seconds - data.length) < 1e-6)
      return;

    const r = data.length / seconds;
    const frames = Math.max(1, Math.round(seconds * data.fps));
    const end = seconds > 1 ? seconds : 2;

    const fit = (keys) => {
      const n = keys.length / 3;
      const out = [];

      for (let j = 0; j < n && keys[j * 3 + 2] <= 1; j++) {
        const t = keys[j * 3 + 2] * r;

        if (t > 1 && j > 0) {
          const [v, s, t0] = out.slice(-3);

          out.push(v + s * (1 - t0), 0, 1);
          break;
        }

        out.push(keys[j * 3], keys[j * 3 + 1] / r, t);
      }

      const last = out.length - 3;

      out.push(out[last] + out[last + 1] * (1 - out[last + 2]), 0, end);

      return new Float32Array(out);
    };

    for (const c of data.cameras)
      if (c)
        c.forEach((keys, i) => (c[i] = fit(keys)));

    for (const a of data.actors)
      if (a.ch)
        a.ch.forEach((keys, i) => (a.ch[i] = fit(keys)));

    // The ending transition (10) keeps its distance from the end; other events keep their frame.
    const old = data.frames;
    const ending = new Set(data.events.filter((e) => e.type === 10 && e.frame <= old));

    data.events = data.events.filter((e) => ending.has(e) || e.frame <= frames || e.frame > old);

    for (const e of data.events)
      if (ending.has(e))
        e.frame = Math.max(0, e.frame + frames - old);
      else if (e.frame > old)
        e.frame += frames - old;

    data.events.sort((x, y) => x.frame - y.frame);
    data.frames = frames;
    data.length = seconds;
  }

  // A blank cutscene to build up: no actors, the first camera held at its opening pose, and only the scene events (draw range, ending
  // transition, render flags) kept, scaled to the new length so the ending transition still comes last.
  const CUT_SCENE_EVENTS = new Set([10, 17, 19, 21, 22]);

  function cutBlank(data, seconds)
  {
    const k = data.cameras.findIndex(Boolean);
    const start = data.cameras[k].map((keys) => keys[0]);

    data.actors = [];
    data.cameras = data.cameras.map((c, i) => (i === k ? c : undefined));

    const frames = Math.max(1, Math.round(seconds * data.fps));
    const old = data.frames;

    data.events = data.events.filter((e) => CUT_SCENE_EVENTS.has(e.type) || e.frame > old);

    // The ending transition (10) is cutSetLength's: it keeps its distance from the end.
    for (const e of data.events)
      if (e.frame <= old && e.type !== 10)
        e.frame = Math.round((e.frame * frames) / old);

    cutSetLength(data, seconds);
    data.cameras[k] = start.map((v) => cutConst(v, cutEnd(data)));
    data.camera = data.cameras[k];
  }

  // ---- Motion authoring: snapshots baked into dense keys (the game plays plain keys) ----
  const v3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const n = Math.hypot(a[0], a[1], a[2]); return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0]; },
  };

  // Replaces the channel's keys with t0 <= t <= t1 (a quarter frame either way: key times are float32) by samples ([t, v], times in
  // t0..t1); the end sentinel stays.
  function cutSetChannelSpan(data, ref, t0, t1, samples) {
    const chs = cutChannel(data, ref);
    const keys = chs[ref.ch];
    const out = [];
    const eps = 0.25 / data.frames;

    for (let j = 0; j < keys.length / 3; j++) {
      const t = keys[j * 3 + 2];

      if (t > 1 || t < t0 - eps || t > t1 + eps)
        out.push([keys[j * 3], t]);
    }

    for (const [t, v] of samples)
      out.push([v, t]);

    out.sort((a, b) => a[1] - b[1]);

    const k = new Float32Array(out.length * 3);

    out.forEach(([v, t], j) => k.set([v, 0, t], j * 3));
    chs[ref.ch] = cutRecomputeSlopes(k);
  }

  // Centripetal Catmull-Rom through snapshots [{ t, p }] (sorted by t), exact at each snapshot and held outside them.
  function cutCurve(snaps, t)
  {
    if (!snaps.length)
      return [0, 0, 0];

    if (t <= snaps[0].t)
      return [...snaps[0].p];

    const last = snaps[snaps.length - 1];

    if (t >= last.t)
      return [...last.p];

    let i = 0;

    while (i + 1 < snaps.length - 1 && snaps[i + 1].t <= t)
      i++;

    const a = snaps[i];
    const b = snaps[i + 1];

    if (b.t - a.t < 1e-9)
      return [...b.p];

    const p0 = (snaps[i - 1] ?? a).p;
    const p1 = a.p;
    const p2 = b.p;
    const p3 = (snaps[i + 2] ?? b).p;
    const knot = (x, y) => Math.max(Math.sqrt(v3.len(v3.sub(y, x))), 1e-4);
    const k0 = 0;
    const k1 = k0 + knot(p0, p1);
    const k2 = k1 + knot(p1, p2);
    const k3 = k2 + knot(p2, p3);
    const u = k1 + ((t - a.t) / (b.t - a.t)) * (k2 - k1);
    const lerp = (x, y, ka, kb) => v3.add(v3.mul(x, (kb - u) / (kb - ka)), v3.mul(y, (u - ka) / (kb - ka)));
    const a1 = lerp(p0, p1, k0, k1);
    const a2 = lerp(p1, p2, k1, k2);
    const a3 = lerp(p2, p3, k2, k3);

    return lerp(lerp(a1, a2, k0, k2), lerp(a2, a3, k1, k3), k1, k2);
  }

  function cutAxisAngleToQuat(axis, deg)
  {
    const n = v3.norm(axis);
    const h = (deg * Math.PI) / 360;
    const s = Math.sin(h);

    return v3.len(n) ? [n[0] * s, n[1] * s, n[2] * s, Math.cos(h)] : [0, 0, 0, 1];
  }

  function cutQuatToAxisAngle(q)
  {
    const s = Math.hypot(q[0], q[1], q[2]);

    if (s < 1e-9)
      return [0, 1, 0, 0];

    return [q[0] / s, q[1] / s, q[2] / s, (2 * Math.atan2(s, q[3]) * 180) / Math.PI];
  }

  // Rotation (3 columns: where model X, Y, Z go) -> quaternion [x, y, z, w].
  function quatFromBasis([x, y, z])
  {
    const [m00, m10, m20] = x;
    const [m01, m11, m21] = y;
    const [m02, m12, m22] = z;
    const tr = m00 + m11 + m22;
    if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
    if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
    if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;

    return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }

  // Game space is Y down: up is -Y. One file unit is ~4.5 m, so gravity for the bank angle is ~2.2 units/s^2.
  const CUT_UP = [0, -1, 0];
  const CUT_BANK_G = 2.2;

  // Mid-mission camera shots: a mod's camera_shots.txt, one "<level> <trigger> <camera> [personal]" (a later line wins) or
  // "<level> <trigger> destroy <object>" (they add up) or "<level> <camera> replace <camera>|none" per line, # comments, as the game reads it
  // (src/game/mod_content/camera_shots.h).
  // personal: in co-op only the player who set the trigger off sees it.
  const shotFields = (line) => (line.trim().startsWith('#') ? [] : line.trim().split(/\s+/).filter(Boolean));
  const shotIsCamera = (f, level, trigger) => f.length >= 3 && f[0] === level && f[1] === trigger && f[2] !== 'destroy' && f[2] !== 'replace';
  const shotIsSwap = (f, level, camera) => f.length >= 4 && f[0] === level && f[1] === camera && f[2] === 'replace';

  // "<level> <camera> replace <camera>|none": what plays when the mission script starts that camera. null keeps it, '' is nothing.
  function shotSwapGet(text, level, camera) {
    let to = null;

    for (const line of text.split('\n')) {
      const f = shotFields(line);

      if (shotIsSwap(f, level, camera))
        to = f[3] === 'none' ? '' : f[3];
    }

    return to;
  }

  // The text with that camera's replace line set to `to` ('' for nothing), or removed (null, or the camera itself); LF endings.
  function shotSwapSet(text, level, camera, to)
  {
    const out = shotLines(text).filter((l) => !shotIsSwap(shotFields(l), level, camera));

    if (to !== null && to !== camera)
      out.push(`${level} ${camera} replace ${to || 'none'}`);

    return out.length ? out.join('\n') + '\n' : '';
  }

  const shotIsDestroy = (f, level, trigger) => f.length >= 4 && f[0] === level && f[1] === trigger && f[2] === 'destroy';
  const shotLines = (text) => text.replace(/\r/g, '').split('\n').filter((l, i, a) => i < a.length - 1 || l);

  function shotLinkGet(text, level, trigger) {
    let link = null;

    for (const line of text.split('\n')) {
      const f = shotFields(line);

      if (shotIsCamera(f, level, trigger))
        link = { camera: f[2], personal: f[3] === 'personal' };
    }

    return link;
  }

  function shotDestroyGet(text, level, trigger) {
    const names = [];

    for (const line of text.split('\n')) {
      const f = shotFields(line);

      if (shotIsDestroy(f, level, trigger) && !names.includes(f[3]))
        names.push(f[3]);
    }

    return names;
  }

  // The text with that trigger's destroy lines replaced by one per name, appended at the end; other lines kept, LF endings.
  function shotDestroySet(text, level, trigger, names)
  {
    const out = shotLines(text).filter((l) => !shotIsDestroy(shotFields(l), level, trigger));

    for (const n of names)
      out.push(`${level} ${trigger} destroy ${n}`);

    return out.length ? out.join('\n') + '\n' : '';
  }

  // The text with that link replaced in place, appended, or removed (camera null); other lines kept, LF endings.
  function shotLinkSet(text, level, trigger, camera, personal = false)
  {
    const lines = shotLines(text);
    const out = [];
    const line = `${level} ${trigger} ${camera}${personal ? ' personal' : ''}`;
    let done = !camera;

    for (const l of lines) {
      const f = shotFields(l);

      if (shotIsCamera(f, level, trigger)) {
        if (!done)
          out.push(line);

        done = true;
      } else
        out.push(l);
    }

    if (!done)
      out.push(line);

    return out.length ? out.join('\n') + '\n' : '';
  }

  // The level's lines with object name `from` (trigger, camera or destroy target) renamed; n = lines changed.
  // Without the lines that start any of these cameras.
  function shotDropCameras(text, level, cameras)
  {
    const lines = shotLines(text).filter((l) => {
      const f = shotFields(l);

      return !(f.length >= 3 && f[0] === level && cameras.includes(f[2]));
    });

    return lines.length ? lines.join('\n') + '\n' : '';
  }

  function shotRename(text, level, from, to) {
    let n = 0;

    const lines = shotLines(text).map((l) => {
      const f = shotFields(l);

      if (f[0] !== level || !f.slice(1).includes(from))
        return l;

      n++;

      return f.map((x, k) => (k && x === from ? to : x)).join(' ');
    });

    return { text: lines.length ? lines.join('\n') + '\n' : '', n };
  }

  // Snapshots after a length change: same seconds, so t scales by oldLen / newLen; ones past the new end are dropped.
  const cutRetimeSnaps = (snaps, oldLen, newLen) => snaps.map((s) => ({ ...s, t: (s.t * oldLen) / newLen })).filter((s) => s.t <= 1 + 1e-9);

  // Samples (normalised times) between the first and last snapshot at rate per second of cutscene.
  const cutSampleTimes = (data, t0, t1, rate) => {
    const n = Math.max(2, Math.ceil((t1 - t0) * data.length * rate) + 1);

    return [...Array(n).keys()].map((k) => t0 + ((t1 - t0) * k) / (n - 1));
  };

  // Bakes a root actor's position from snapshots and its rotation so the nose (model +Z, as every stock craft) points along the path, up = -Y, rolled toward
  // the turn centre by bank x the lateral acceleration (60 deg at most). Axis channels use the stock form 10 x q.xyz (smooth through 0).
  function cutBakeActorPath(data, actor, snaps, { rate = 10, bank = 1 } = {})
  {
    if (!snaps.length)
      return;

    const t0 = snaps[0].t;
    const t1 = snaps[snaps.length - 1].t;
    const ref = (ch) => ({ actor, ch });

    if (t1 - t0 < 1e-9)
    {
      [0, 1, 2].forEach((ch) => cutSetChannelSpan(data, ref(ch), 0, 1, cutHeld([[t0, snaps[0].p[ch]]])));

      return;
    }

    const ts = cutSampleTimes(data, t0, t1, rate);
    const sec = data.length;
    const h = 0.25 / (sec * rate);
    const at = (t) => cutCurve(snaps, Math.min(t1, Math.max(t0, t)));
    const cols = [[], [], [], [], [], [], []];
    let prevQ = null;
    let prevUp = CUT_UP;

    for (const t of ts)
    {
      const p = at(t);
      const vel = v3.mul(v3.sub(at(t + h), at(t - h)), 1 / (2 * h * sec));
      const acc = v3.mul(v3.add(v3.sub(at(t + h), v3.mul(p, 2)), at(t - h)), 1 / (h * h * sec * sec));
      const f = v3.len(vel) > 1e-6 ? v3.norm(vel) : (prevQ ? null : [0, 0, -1]);
      let q = prevQ;

      if (f)
      {
        let up = v3.norm(v3.sub(CUT_UP, v3.mul(f, v3.dot(CUT_UP, f))));

        if (!v3.len(up))
          up = prevUp;

        prevUp = up;

        const side = v3.norm(v3.cross(f, up));
        const roll = Math.max(-60, Math.min(60, bank * (Math.atan2(v3.dot(acc, side), CUT_BANK_G) * 180) / Math.PI)) * (Math.PI / 180);
        const u = v3.add(v3.mul(up, Math.cos(roll)), v3.mul(side, Math.sin(roll)));
        const y = v3.mul(u, -1);
        const z = f;

        q = quatFromBasis([v3.cross(y, z), y, z]);

        if (prevQ && q.reduce((s, v, i) => s + v * prevQ[i], 0) < 0)
          q = q.map((v) => -v);

        prevQ = q;
      }

      q ??= [0, 0, 0, 1];

      const deg = (2 * Math.acos(Math.max(-1, Math.min(1, q[3]))) * 180) / Math.PI;

      [p[0], p[1], p[2], q[0] * 10, q[1] * 10, q[2] * 10, deg].forEach((v, k) => cols[k].push([t, v]));
    }

    [0, 1, 2, 4, 5, 6, 7].forEach((ch, k) => cutSetChannelSpan(data, ref(ch), 0, 1, cutHeld(cols[k])));
  }

  // Samples extended to hold their first value from 0 and their last to 1 (a snapshot track owns the whole channel).
  const cutHeld = (col) => [...(col[0][0] > 0 ? [[0, col[0][1]]] : []), ...col, ...(col[col.length - 1][0] < 1 ? [[1, col[col.length - 1][1]]] : [])];

  const quat = {
    mul: (a, b) => [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ],
    rot: (q, p) => {
      const u = [q[0], q[1], q[2]];
      const uv = v3.cross(u, p);
      const uuv = v3.cross(u, uv);

      return v3.add(p, v3.mul(v3.add(v3.mul(uv, q[3]), uuv), 2));
    },
    slerp: (a, b, s) => {
      let d = a.reduce((x, v, i) => x + v * b[i], 0);
      const bb = d < 0 ? b.map((v) => -v) : b;

      d = Math.abs(d);

      if (d > 0.9995)
        return v3.norm4(a.map((v, i) => v + (bb[i] - v) * s));

      const th = Math.acos(d);
      const sa = Math.sin((1 - s) * th) / Math.sin(th);
      const sb = Math.sin(s * th) / Math.sin(th);

      return a.map((v, i) => v * sa + bb[i] * sb);
    },
  };

  v3.norm4 = (q) => { const n = Math.hypot(...q) || 1; return q.map((v) => v / n); };

  // Camera node rotation looking from pos at target: the camera looks down its +Z, screen up is node -Y = game up (-Y).
  const cutLookQuat = (pos, target) => {
    const z = v3.norm(v3.sub(target, pos));

    if (!v3.len(z))
      return [0, 0, 0, 1];

    let y = v3.norm(v3.sub([0, 1, 0], v3.mul(z, z[1])));

    if (!v3.len(y))
      y = [1, 0, 0];

    return quatFromBasis([v3.cross(y, z), y, z]);
  };

  // A camera / actor rotation as its four channel values (stock form: axis 10 x q.xyz, angle in degrees).
  const cutRotValues = (q) => [q[0] * 10, q[1] * 10, q[2] * 10, (2 * Math.acos(Math.max(-1, Math.min(1, q[3]))) * 180) / Math.PI];
  const CUT_ACTOR_DIVS = [6, 6, 6, 6, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5, 3.5];

  // A root actor's position and rotation at normalised time t, sampled like the game.
  function cutActorPose(data, actor, t)
  {
    const a = data.actors[actor];

    if (!a || a.parent >= 0)
      throw new Error(`${a?.name ?? 'This actor'} rides on a parent: camera modes and shots need a root actor`);

    const v = a.animated ? a.ch.map((keys, ch) => cutsceneValue(keys, t, data.frames, CUT_ACTOR_DIVS[ch])) : a.value;

    return { p: [v[0], v[1], v[2]], q: cutAxisAngleToQuat([v[4], v[5], v[6]], v[7]) };
  }

  // Camera snapshots [{ t, p, q, fov }] -> camera channels: position on the curve, rotation slerped (hemisphere-continuous), FOV linear.
  function cutBakeCameraPath(data, cam, snaps, { rate = 10 } = {})
  {
    if (!snaps.length)
      return;

    const t0 = snaps[0].t;
    const t1 = snaps[snaps.length - 1].t;
    const ref = (ch) => ({ cam, ch });
    const cols = [...Array(8)].map(() => []);
    const ts = t1 - t0 < 1e-9 ? [t0] : cutSampleTimes(data, t0, t1, rate);
    let prev = null;

    for (const t of ts)
    {
      let i = 0;

      while (i + 1 < snaps.length - 1 && snaps[i + 1].t <= t)
        i++;

      const a = snaps[i];
      const b = snaps[Math.min(i + 1, snaps.length - 1)];
      const s = b.t - a.t > 1e-9 ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
      let q = v3.norm4(quat.slerp(a.q, b.q, s));

      if (prev && q.reduce((x, v, j) => x + v * prev[j], 0) < 0)
        q = q.map((v) => -v);

      prev = q;
      [...cutCurve(snaps, t), ...cutRotValues(q), a.fov + (b.fov - a.fov) * s].forEach((v, ch) => cols[ch].push([t, v]));
    }

    cols.forEach((col, ch) => cutSetChannelSpan(data, ref(ch), 0, 1, cutHeld(col)));
  }

  // Bakes a camera mode over t0..t1 from a root actor's pose: 'follow' (offset in the actor's frame, looking at it), 'aim' (keeps its
  // position, looks at it) or 'ride' (rigidly at the offset, looking down the nose, the actor hidden for the span as id4_extro's cockpit shot).
  function cutBakeCameraMode(data, cam, { mode, actor, t0, t1, offset = [0, 0, 0], rate = 10 })
  {
    cutActorPose(data, actor, t0);

    const ref = (ch) => ({ cam, ch });
    const cols = [...Array(7)].map(() => []);
    let prev = null;

    for (const t of cutSampleTimes(data, t0, t1, rate))
    {
      const pose = cutActorPose(data, actor, t);
      const pos = mode === 'aim' ? [0, 1, 2].map((ch) => cutsceneValue(data.cameras[cam][ch], t, data.frames, 1)) : v3.add(pose.p, quat.rot(pose.q, offset));
      let q = mode === 'ride' ? pose.q : cutLookQuat(pos, pose.p);

      if (prev && q.reduce((x, v, j) => x + v * prev[j], 0) < 0)
        q = q.map((v) => -v);

      prev = q;
      [...pos, ...cutRotValues(q)].forEach((v, ch) => cols[ch].push([t, v]));
    }

    cols.forEach((col, ch) => (mode !== 'aim' || ch >= 3) && cutSetChannelSpan(data, ref(ch), t0, t1, col));

    if (mode === 'ride')
    {
      cutAddEvent(data, { type: 7, frame: Math.round(t0 * data.frames), p: [actor, 0, 0, 0] });

      if (t1 < 1)
        cutAddEvent(data, { type: 6, frame: Math.round(t1 * data.frames), p: [actor, 0, 0, 0] });
    }
  }

  // How far either side of the shot time cutShootAt keys the shooter's rotation.
  const cutShotSpan = (data, aimLead = 0.3) => (2 * 3.5) / data.frames + aimLead / data.length;

  // One-action shot: at t the shooter's nose swings onto the target (eased in and out over aimLead seconds), fires a bolt (event 8) fast
  // enough to arrive in 0.5 s, inside the 1.5 s bolt life, and the target explodes (event 5 kind 0) and disappears (event 7) on impact.
  function cutShootAt(data, shooter, target, t, { category = 0, aimLead = 0.3 } = {})
  {
    const fireFrame = Math.round(t * data.frames);
    const tf = fireFrame / data.frames;
    const impactFrame = fireFrame + Math.round(0.5 * data.fps);
    const from = cutActorPose(data, shooter, tf).p;
    const to = cutActorPose(data, target, tf).p;
    const dist = v3.len(v3.sub(to, from)) / 4;
    const p2 = Math.round((dist / 0.5) * 10);

    if (p2 > 0xFFFF)
      throw new Error(`Target out of bolt range (${dist.toFixed(0)} units; 0.5 s needs speed ${p2 / 10})`);

    // The game smooths rotation channels over +-2 samples of frames / 3.5, so the aim is held that long either side of the shot.
    const span = cutShotSpan(data, aimLead);
    const hold = (2 * 3.5) / data.frames;
    const lead = span - hold;
    const ts = [...new Set([...cutSampleTimes(data, Math.max(0, tf - span), Math.min(1, tf + span), 30), tf])].sort((a, b) => a - b);
    const cols = [[], [], [], []];
    let prev = null;

    for (const s of ts)
    {
      const cur = [4, 5, 6, 7].map((ch) => cutsceneValue(data.actors[shooter].ch[ch], s, data.frames, 1));
      const pos = cutActorPose(data, shooter, s).p;
      const f = v3.norm(v3.sub(cutActorPose(data, target, s).p, pos));
      let up = v3.norm(v3.sub(CUT_UP, v3.mul(f, v3.dot(CUT_UP, f))));

      if (!v3.len(up))
        up = [0, 0, 1];

      const y = v3.mul(up, -1);
      const z = f;
      const aim = quatFromBasis([v3.cross(y, z), y, z]);
      const d = Math.abs(s - tf) - hold;
      const w = d <= 0 ? 1 : (d >= lead ? 0 : 0.5 * (1 + Math.cos((Math.PI * d) / lead)));
      let q = v3.norm4(quat.slerp(cutAxisAngleToQuat(cur.slice(0, 3), cur[3]), aim, w));

      if (prev && q.reduce((x, v, j) => x + v * prev[j], 0) < 0)
        q = q.map((v) => -v);

      prev = q;
      cutRotValues(q).forEach((v, k) => cols[k].push([s, v]));
    }

    cols.forEach((col, k) => cutSetChannelSpan(data, { actor: shooter, ch: 4 + k }, ts[0], ts[ts.length - 1], col));
    cutAddEvent(data, { type: 8, frame: fireFrame, p: [shooter, category, p2, 0] });
    cutAddEvent(data, { type: 5, frame: impactFrame, p: [target, 0, 0, 0] });
    cutAddEvent(data, { type: 7, frame: impactFrame, p: [target, 0, 0, 0] });

    return { fireFrame, impactFrame };
  }

  // The events a bake of doc added to f (ride hide / show; shot fire, explosion, disappear), found by type, frame and actor.
  function cutBakedEvents(f, doc) {
    const out = [];

    const find = (type, frame, a) => {
      const e = f.events.find((x) => !out.includes(x) && x.type === type && x.frame === frame && x.p[0] === a);

      if (e)
        out.push(e);
    };

    for (const [key, tr] of Object.entries(doc.tracks)) {
      const n = +key.split(':')[1];
      const cam = key.startsWith('cam:');

      if (cam ? !f.cameras[n] : !f.actors[n]?.animated)
        continue;

      for (const m of cam ? tr.modes ?? [] : [])
        if (m.mode === 'ride') {
          find(7, Math.round(m.t0 * f.frames), m.actor);

          if (m.t1 < 1)
            find(6, Math.round(m.t1 * f.frames), m.actor);
        }

      for (const s of cam ? [] : tr.shots ?? [])
      {
        const fire = Math.round(s.t * f.frames);
        const hit = fire + Math.round(0.5 * f.fps);

        [[8, fire, n], [5, hit, s.target], [7, hit, s.target]].forEach((d) => find(...d));
      }
    }

    return out;
  }

  // Undoes a bake before the next: removes the events it added and the keys inside its spans (t = 0 stays).
  function cutUnbake(f, doc)
  {
    const baked = cutBakedEvents(f, doc);

    f.events = f.events.filter((e) => !baked.includes(e));

    // The key at 0 starts each channel and stays.
    const clear = (ref, chs, t0, t1) => chs.forEach((ch) => cutSetChannelSpan(f, { ...ref, ch }, Math.max(t0, 0.5 / f.frames), t1, []));

    for (const [key, tr] of Object.entries(doc.tracks))
    {
      const n = +key.split(':')[1];
      const cam = key.startsWith('cam:');

      if (cam ? !f.cameras[n] : !f.actors[n]?.animated)
        continue;

      const snaps = tr.snaps ?? [];
      const ref = cam ? { cam: n } : { actor: n };

      if (snaps.length)
        clear(ref, cam ? [0, 1, 2, 3, 4, 5, 6, 7] : (snaps.length > 1 ? [0, 1, 2, 4, 5, 6, 7] : [0, 1, 2]), 0, 1);

      for (const m of tr.modes ?? [])
        clear(ref, m.mode === 'aim' ? [3, 4, 5, 6] : [0, 1, 2, 3, 4, 5, 6], m.t0, m.t1);

      for (const s of tr.shots ?? []) {
        const tf = Math.round(s.t * f.frames) / f.frames;
        const span = cutShotSpan(f);

        clear(ref, [4, 5, 6, 7], tf - span, tf + span);
      }
    }
  }

  // After the cuts move, each camera mode takes the span of its camera's shot that overlaps its old span most.
  function cutSyncModeSpans(doc, f)
  {
    const first = f.cameras.findIndex(Boolean);
    const shots = cutClips(f, () => null).filter((c) => c.lane === 'camera');

    for (const [key, tr] of Object.entries(doc.tracks))
    {
      if (!key.startsWith('cam:'))
        continue;

      const k = +key.split(':')[1];
      const mine = shots.filter((c) => (c.startEvent?.p[0] ?? first) === k).map((c) => [c.start / f.frames, Math.min(1, c.end / f.frames)]);

      for (const m of tr.modes ?? [])
      {
        const over = (sp) => Math.min(sp[1], m.t1) - Math.max(sp[0], m.t0);
        const best = mine.reduce((a, b) => (!a || over(b) > over(a) ? b : a), null);

        if (best)
          [m.t0, m.t1] = best;
      }
    }
  }

  // Actor paths first (camera modes and shots read them), then shots, then camera paths and modes in order.
  function cutBake(f, doc)
  {
    const tracks = Object.entries(doc.tracks).map(([k, tr]) => [k.startsWith('cam:'), +k.split(':')[1], tr]);

    for (const [cam, n, tr] of tracks)
      if (!cam && f.actors[n] && tr.snaps?.length) {
        cutAnimateActor(f, n);
        cutBakeActorPath(f, n, tr.snaps);
      }

    for (const [cam, n, tr] of tracks)
      if (!cam && f.actors[n] && tr.shots?.length) {
        cutAnimateActor(f, n);

        for (const s of tr.shots)
          cutShootAt(f, n, s.target, s.t);
      }

    for (const [cam, n, tr] of tracks)
      if (cam && f.cameras[n]) {
        if (tr.snaps?.length)
          cutBakeCameraPath(f, n, tr.snaps);

        for (const m of tr.modes ?? [])
          cutBakeCameraMode(f, n, m);
      }
  }

  // Timeline clips (frames) from the events: a camera shot runs to the next cut; an actor is on screen from a show (6) to its next hide
  // (7); music (1) plays to the next cue or a stop (2); S-foils (11) and fog blends (24) last p2 frames; walk rate (13) and draw range (17) hold to the next of their
  // kind; voice (0) and sounds (3) are as long as their audio (audioLength(e) seconds, or null) with locked ends; the rest are instants.
  // startEvent / endEvent are the events a drag of that end moves (null: the clip's edge is the cutscene's, or a stop to be created).
  const CUT_LANES = {
    0: 'audio',
    1: 'audio',
    2: 'audio',
    3: 'audio',
    12: 'audio',
    4: 'camera',
    10: 'scene',
    17: 'scene',
    19: 'scene',
    21: 'scene',
    22: 'scene',
    24: 'scene'
  };

  function cutClips(data, audioLength)
  {
    const ev = data.events;
    const F = data.frames;
    const clips = [];

    const clip = (lane, kind, start, end, extra) => clips.push({
      lane,
      kind,
      start,
      end: Math.max(start, Math.min(F, end)),
      startEvent: null,
      endEvent: null,
      lockStart: false,
      lockEnd: false,
      ...extra
    });

    const cuts = ev.filter((e) => e.type === 4);

    if (!cuts.length || cuts[0].frame > 0)
      clip('camera', 'shot', 0, cuts[0]?.frame ?? F, { endEvent: cuts[0] ?? null, lockStart: true, lockEnd: !cuts.length });

    // A cut at frame 0 starts the cutscene's first shot (every stock cutscene has one): moving it later would play the default camera
    // until it, then cut to it with the game's three black frames.
    cuts.forEach((e, i) => clip('camera', 'shot', e.frame, cuts[i + 1]?.frame ?? F, {
      startEvent: e,
      endEvent: cuts[i + 1] ?? null,
      lockStart: i === 0 && e.frame === 0,
      lockEnd: !cuts[i + 1],
      event: e
    }));

    const next = (from, test) => ev.find((x) => x !== from && x.frame >= from.frame && test(x));

    for (const [i, e] of ev.entries()) {
      const lane = CUT_LANES[e.type] ?? 'action';

      if (e.type === 6)
      {
        const hide = next(e, (x) => x.type === 7 && x.p[0] === e.p[0]);

        clip(lane, 'actor', e.frame, hide?.frame ?? F, { startEvent: e, endEvent: hide ?? null, event: e, actor: e.p[0] });
      }
      else if (e.type === 7)
      {
        if (!ev.slice(0, i).some((x) => x.type === 6 && x.p[0] === e.p[0]))
          clip(lane, 'actor', 0, e.frame, { endEvent: e, lockStart: true, event: e, actor: e.p[0] });
      }
      else if (e.type === 1)
      {
        const cue = next(e, (x) => x.type === 1);
        const stop = next(e, (x) => x.type === 2 && (!cue || x.frame <= cue.frame));

        clip(lane, 'music', e.frame, stop?.frame ?? cue?.frame ?? F, { startEvent: e, endEvent: stop ?? null, event: e });
      }
      else if (e.type === 11 || e.type === 24)
      {
        clip(lane, e.type === 11 ? 'foils' : 'fogBlend', e.frame, e.frame + e.p[2], { startEvent: e, event: e });
      }
      else if (e.type === 13 || e.type === 17)
      {
        const hold = next(e, (x) => x.type === e.type && (e.type === 17 || x.p[0] === e.p[0]));

        clip(lane, e.type === 13 ? 'walk' : 'fog', e.frame, hold?.frame ?? F, { startEvent: e, endEvent: hold ?? null, lockEnd: !hold, event: e });
      }
      else if (e.type === 0 || e.type === 3)
      {
        const len = audioLength(e);

        clip(lane, e.type === 0 ? 'voice' : 'sound', e.frame, e.frame + Math.max(1, Math.round((len ?? 0) * data.fps)), {
          startEvent: e,
          lockStart: true,
          lockEnd: true,
          event: e
        });
      }
      else if (e.type !== 2 && e.type !== 4)
      {
        clip(lane, 'instant', e.frame, e.frame, { startEvent: e, lockStart: true, lockEnd: true, event: e });
      }
    }

    return clips;
  }

  // Drags one end of a clip (or the whole clip with 'move') by dFrames, keeping at least 1 frame and staying inside the cutscene.
  function cutDragClip(data, clip, part, dFrames)
  {
    const F = data.frames;
    const at = (e, f) => (e.frame = Math.max(0, Math.min(F, Math.round(f))));

    if (part === 'move')
    {
      const len = clip.end - clip.start;
      const d = Math.max(-clip.start, Math.min(F - clip.end, dFrames));

      // A shot moves by its cut, which a locked start keeps.
      if (clip.startEvent && !(clip.kind === 'shot' && clip.lockStart))
        at(clip.startEvent, clip.start + d);

      if (clip.endEvent && clip.kind !== 'shot')
        at(clip.endEvent, clip.start + d + len);
    }
    else if (part === 'start' && !clip.lockStart && clip.startEvent)
    {
      const s = Math.min(clip.end - 1, clip.start + dFrames);

      at(clip.startEvent, s);

      if (clip.kind === 'foils' || clip.kind === 'fogBlend')
        clip.startEvent.p[2] = Math.max(1, clip.end - clip.startEvent.frame);
    }
    else if (part === 'end' && !clip.lockEnd)
    {
      const end = Math.max(clip.start + 1, Math.min(F, clip.end + dFrames));

      if (clip.kind === 'foils' || clip.kind === 'fogBlend')
        clip.startEvent.p[2] = end - clip.start;
      else if (clip.endEvent)
        at(clip.endEvent, end);
      else if (clip.kind === 'music')
        cutAddEvent(data, { type: 2, frame: end, p: [0, 0, 0, 0] });
      else if (clip.kind === 'actor')
        cutAddEvent(data, { type: 7, frame: end, p: [clip.actor, 0, 0, 0] });
    }

    data.events.sort((a, b) => a.frame - b.frame);
  }

  // Value of one channel at normalised time t, as cinematicSlotUpdate (0x800A6904) does: each key is a line (value + slope * (t - time)) from
  // the last key at or before t, blended by a uniform Catmull-Rom over 4 samples on a grid of frames / div steps (div: camera position 8,
  // camera angle 2.5; actor position and scale 6, the rest 3.5); near the ends it is the plain line.
  function cutsceneValue(keys, t, frames, div)
  {
    const n = keys.length / 3;

    if (!n)
      return 0;

    const lin = (tt) => {
      let k = 0;

      while (k + 1 < n && keys[(k + 1) * 3 + 2] <= tt)
        k++;

      return keys[k * 3] + keys[k * 3 + 1] * (tt - keys[k * 3 + 2]);
    };

    const N = frames / div;
    const i = Math.trunc(t * N);
    const ts = [i - 1, i, i + 1, i + 2].map((x) => x / N);

    if (ts[0] < 0 || ts[2] > 1 || ts[3] > 1)
      return lin(t);

    const [p0, p1, p2, p3] = ts.map(lin);
    const u = (t - ts[1]) / Math.max(ts[2] - ts[1], 5e-5);
    const u2 = u * u;
    const u3 = u2 * u;

    return 0.5 * (-u3 + 2 * u2 - u) * p0 + (1.5 * u3 - 2.5 * u2 + 1) * p1 + (-1.5 * u3 + 2 * u2 + 0.5 * u) * p2 + 0.5 * (u3 - u2) * p3;
  }

  const FOG_REACHES = ['auto', 'scale', 'thin', 'stock'];

  // The fog at a cutscene frame, as the game's sampleFogEvents (level_environment.h): the environment.json entry over the level's fog, then each
  // type 24 event blends colour and start from the fog at its frame over p2 frames (p0 0xFF000000, p1 0xFF and p3 0 keep), reach switching at once.
  function cutFogAt(base, entry, events, frame)
  {
    let now = { rgb: [...(entry?.color ?? base.rgb)], reach: entry?.reach ?? base.reach, start: entry?.start ?? base.start };
    const fog = events.filter((e) => e.type === 24).sort((a, b) => a.frame - b.frame);

    for (let i = 0; i < fog.length && fog[i].frame <= frame; i++)
    {
      const [color, reach, blend, start] = fog[i].p.map((v) => v >>> 0);
      const until = i + 1 < fog.length ? Math.min(frame, fog[i + 1].frame) : frame;
      const t = blend ? Math.min(Math.max((until - fog[i].frame) / blend, 0), 1) : 1;

      if (color !== 0xff000000)
        now.rgb = now.rgb.map((v, k) => Math.round(v + (((color >> (16 - 8 * k)) & 0xff) - v) * t));

      if (reach < FOG_REACHES.length)
        now.reach = FOG_REACHES[reach];

      if (start)
        now.start += (start / 1000 - now.start) * t;
    }

    return now;
  }

  Object.assign(L, {
    FOG_REACHES, cutFogAt, cutsceneShift, CRAWL_PLANETS, CRAWL_PATH, crawlFontGaps, stockCrawls, CRAWL_STOCK_CAMERA, crawlCameraAt, crawlParse, crawlWrite, FONT_STRIP_HEADER,
    crawlFont, gameFonts, glyphPackParse, glyphPackWrite, fontCovers, langChars, crawlLayout, parseCutscene, writeCutscene, CUT_LIMITS,
    CUT_ACTOR_EVENTS, cutRecomputeSlopes, cutAddEvent, cutRemoveEvent, cutMoveEvent, cutSetKey, cutRemoveKey, cutAddActor, cutAnimateActor,
    cutSetActorName, cutRemoveActor, cutAddCamera, cutRemoveCamera, cutSetLength, cutBlank, cutSetChannelSpan, cutCurve, cutAxisAngleToQuat,
    cutQuatToAxisAngle, shotSwapGet, shotSwapSet, shotLinkGet, shotDestroyGet, shotDestroySet, shotLinkSet, shotDropCameras, shotRename,
    cutRetimeSnaps, cutBakeActorPath, cutActorPose, cutBakeCameraPath, cutBakeCameraMode, cutShootAt, cutBakedEvents, cutUnbake, cutSyncModeSpans,
    cutBake, cutClips, cutDragClip, cutsceneValue
  });
};
