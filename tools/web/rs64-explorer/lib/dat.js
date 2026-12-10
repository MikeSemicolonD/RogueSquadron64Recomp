// Level DAT files: reading the records and editing them (units, paths and path events, waves, sides, objectives, music zones).
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).dat = function (L)
{
  const {
    viewOf, parseHMP, hmpGrid, writeHMP, cstr, parseSongTable
  } = L;

  // ---- DAT editing: add / remove items ----
  // Header: (count u32, list offset u32) per type 0..7 at 0x00..0x3C, then (size, offset) of a trailing block at 0x40/0x44.
  // Each type's section is its list of u32 offsets (relative to the list) followed by its records, sections back to back in type
  // order; record fields are relative to the record. So one section can grow or shrink if the later sections' offsets shift with it.
  function datSections(dv) {
    const ends = [dv.byteLength, dv.getUint32(0x44)];

    for (let k = 0; k < 8; k++)
      if (dv.getUint32(k * 8 + 4))
        ends.push(dv.getUint32(k * 8 + 4));

    return (type) => {
      const list = dv.getUint32(type * 8 + 4);

      return { count: dv.getUint32(type * 8), list, end: Math.min(...ends.filter((e) => e > list)) };
    };
  }

  function datRebuild(orig, type, entries, region, extra)
  {
    const dv = viewOf(orig);
    const s = datSections(dv)(type);
    const listBytes = entries.length * 4;
    const section = new Uint8Array(listBytes + region.length + extra.length);
    const sdv = new DataView(section.buffer);

    entries.forEach((e, i) => sdv.setUint32(i * 4, e));
    section.set(region, listBytes);
    section.set(extra, listBytes + region.length);

    const delta = section.length - (s.end - s.list);
    const out = new Uint8Array(orig.length + delta);

    out.set(orig.subarray(0, s.list));
    out.set(section, s.list);
    out.set(orig.subarray(s.end), s.list + section.length);

    const o = new DataView(out.buffer);

    o.setUint32(type * 8, entries.length);

    for (let k = 0; k < 8; k++)
      if (k !== type && o.getUint32(k * 8 + 4) >= s.end)
        o.setUint32(k * 8 + 4, o.getUint32(k * 8 + 4) + delta);

    if (o.getUint32(0x44) >= s.end)
      o.setUint32(0x44, o.getUint32(0x44) + delta);

    // Every record holds its own index in its type at +0x04, and the game indexes the type's table with it (a trigger's activators,
    // parseDatEventTriggers), so a copied record or one after a removed item would point at the wrong entry or past the table.
    for (const it of parseDAT(o).items)
      if (it.type === type)
        o.setUint16(it.offset + 4, it.index);

    return datRebuildNameMap(out);
  }

  // The name map (last in the file; size +0x40, offset +0x44) is how the game finds items by name (getLevelDatItemByName): 256 bucket
  // offsets relative to the map, each to { type, index } pairs ending in { -1, -1 }, sorted by type then index. Bucket = this hash.
  const datNameHash = (name) => {
    let h = 0xffff;

    for (let i = 0; i < name.length; i++)
      h = (name.charCodeAt(i) + (h & 0xffff) * 0x21) >>> 0;

    return h & 0xff;
  };

  function datLookup(bytes, name) {
    const dv = viewOf(bytes);
    const map = dv.getUint32(0x44);
    const rel = dv.getUint32(map + datNameHash(name) * 4);

    if (!rel)
      return null;

    const items = parseDAT(dv).items;

    for (let e = map + rel; dv.getInt32(e) !== -1; e += 8)
    {
      const it = items.find((x) => x.type === dv.getUint32(e) && x.index === dv.getUint32(e + 4));

      if (it?.name === name)
        return { type: it.type, index: it.index };
    }

    return null;
  }

  // Rewrites the name map from the items, so added, removed or moved items are found by name.
  function datRebuildNameMap(bytes)
  {
    const dv = viewOf(bytes);
    const map = dv.getUint32(0x44);
    const buckets = Array.from({ length: 256 }, () => []);

    for (const it of parseDAT(dv).items.filter((x) => x.name).sort((a, b) => a.type - b.type || a.index - b.index))
      buckets[datNameHash(it.name)].push(it);

    const size = 0x400 + buckets.reduce((n, b) => n + (b.length ? (b.length + 1) * 8 : 0), 0);
    const out = new Uint8Array(map + size);
    const o = new DataView(out.buffer);

    out.set(bytes.subarray(0, map));
    o.setUint32(0x40, size);

    let at = 0x400;

    buckets.forEach((b, k) => {
      if (!b.length)
        return;

      o.setUint32(map + k * 4, at);

      for (const it of b) {
        o.setUint32(map + at, it.type);
        o.setUint32(map + at + 4, it.index);
        at += 8;
      }

      o.setInt32(map + at, -1);
      o.setInt32(map + at + 4, -1);
      at += 8;
    });

    return out;
  }

  // Appends a record (a copy of an existing item, whose offsets are all record-relative) to a type's list; it becomes the last index.
  function datAddItem(orig, type, record) {
    const dv = viewOf(orig);
    const s = datSections(dv)(type);
    const region = orig.subarray(s.list + s.count * 4, s.end);
    const pad = (4 - (region.length % 4)) % 4;
    const entries = [];

    for (let i = 0; i < s.count; i++)
      entries.push(dv.getUint32(s.list + i * 4) + 4);

    const padded = new Uint8Array(region.length + pad);

    padded.set(region);
    entries.push((s.count + 1) * 4 + padded.length);

    return datRebuild(orig, type, entries, padded, record);
  }

  // Points a type's list entry at a new record appended to the section, so the item keeps its index; the old bytes stay, unreferenced.
  function datReplaceItem(orig, type, index, record) {
    const dv = viewOf(orig);
    const s = datSections(dv)(type);
    const region = orig.subarray(s.list + s.count * 4, s.end);
    const pad = (4 - (region.length % 4)) % 4;
    const entries = [];

    for (let i = 0; i < s.count; i++)
      entries.push(dv.getUint32(s.list + i * 4));

    const padded = new Uint8Array(region.length + pad);

    padded.set(region);
    entries[index] = s.count * 4 + padded.length;

    return datRebuild(orig, type, entries, padded, record);
  }

  // Enemies and NPCs that can wait for a wave: the type-0 subtypes the game defers (+0x88 == 0, parseDatSpawnPositions) and spawns once
  // flag +0x60 is set and counter +0x64 >= +0x68 (isDatItemConditionMet; 0 = no condition), flying the path named at +0x8C (record-relative
  // offset to the record's last string; "-" none, "+name" a roam box). Only subtypes stock levels defer this way; World Devastators (0x37)
  // are left out because data follows their path string.
  const WAVE_LAYOUT = { flag: 0x60, counter: 0x64, atLeast: 0x68, gridSpawn: 0x88, path: 0x8C };
  const WAVE_FIELDS = Object.fromEntries([0x50, 0x3B, 0x3D, 0x12, 0x0C, 0x13, 0x1F, 0x3C, 0x25, 0x47, 0x21, 0x24, 0x0F, 0x2E, 0x2B, 0x2C, 0x3E, 0x29, 0x35, 0x2D, 0x30, 0x31, 0x2F, 0x34, 0x48].map((s) => [s, WAVE_LAYOUT]));

  function waveGet(dv, item) {
    const L = item.type === 0 && WAVE_FIELDS[item.sub];
    const o = item.offset;

    if (!L)
      return null;

    const size = dv.getUint32(o + 8);
    const po = dv.getUint32(o + L.path);
    let path = '';

    for (let i = po; i < size && dv.getUint8(o + i); i++)
      path += String.fromCharCode(dv.getUint8(o + i));

    return {
      flag: dv.getUint32(o + L.flag),
      counter: dv.getUint32(o + L.counter),
      atLeast: dv.getUint32(o + L.atLeast),
      gridSpawn: dv.getUint32(o + L.gridSpawn),
      path
    };
  }

  // Path (type 3 sub 3) geometry: point count +0x1C, offset +0x20 (XYZ relative to the item position +0x10), arc length +0x24, then a
  // table of n-2 cumulative fractions after the points. Length and table are the Catmull-Rom arc length over the interior segments.
  function splinePoints(dv, item)
  {
    const o = item.offset;
    const n = dv.getUint32(o + 0x1C);
    const po = o + dv.getUint32(o + 0x20);
    const base = [0x10, 0x14, 0x18].map((c) => dv.getFloat32(o + c));

    return Array.from({ length: n }, (_, k) => [0, 1, 2].map((a) => dv.getFloat32(po + k * 12 + a * 4) + base[a]));
  }

  const catmullRom = (p0, p1, p2, p3, t) => [0, 1, 2].map((a) => 0.5 * (2 * p1[a] + (p2[a] - p0[a]) * t + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t * t + (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * t * t * t));

  // The point at fraction u along a path or route, as evalCubicSplineAtTime 0x80018F98 reads it: Catmull-Rom over the points, u spread by
  // the arc fractions.
  function splineAt(dv, item)
  {
    const pts = splinePoints(dv, item);
    const o = item.offset;
    const at = o + dv.getUint32(o + 0x20) + pts.length * 12;
    const frac = Array.from({ length: pts.length - 2 }, (_, k) => dv.getFloat32(at + k * 4));

    return (u) => {
      let j = 0;

      while (j < frac.length - 2 && u > frac[j + 1])
        j++;

      const t = Math.min(1, Math.max(0, (u - frac[j]) / (frac[j + 1] - frac[j] || 1)));

      return catmullRom(...pts.slice(j, j + 4), t);
    };
  }

  // Event fractions that keep each event (in order along the path) nearest where it was on the old curve; end attacks keep theirs.
  function splineRefitEvents(oldAt, newAt, nodes, keep) {
    let from = 0;

    return nodes.map((n) => {
      if (keep(n))
        return n.at;

      const want = oldAt(n.at);
      let best = from;
      let bestD = Infinity;

      for (let i = 0; i <= 2000; i++) {
        const u = from + ((1 - from) * i) / 2000;
        const d = Math.hypot(...newAt(u).map((v, a) => v - want[a]));

        if (d < bestD)
          [best, bestD] = [u, d];
      }

      from = best;

      return best;
    });
  }

  // A new point count moves the points and table to the record's end (the item keeps its index) and moves its events to stay where they
  // were on the ground.
  function splineSetPoints(bytes, item, points)
  {
    const n = points.length;
    const oldN = viewOf(bytes).getUint32(item.offset + 0x1C);

    if (n < 4)
      throw new Error('A path needs at least 4 points');

    if (n === oldN)
      return splineWritePoints(bytes, item, points);

    const oldAt = splineAt(viewOf(bytes), item);
    const index = item.index;
    const size = viewOf(bytes).getUint32(item.offset + 8);
    const at = (size + 3) & ~3;
    const rec = new Uint8Array(at + n * 12 + (n - 2) * 4);
    const r = new DataView(rec.buffer);

    rec.set(bytes.subarray(item.offset, item.offset + size));
    r.setUint32(8, rec.length);
    r.setUint32(0x1C, n);
    r.setUint32(0x20, at);

    const moved = datReplaceItem(bytes, 3, index, rec);
    const find = (b) => parseDAT(viewOf(b)).items.find((x) => x.type === 3 && x.index === index);
    const out = splineWritePoints(moved, find(moved), points);
    const now = find(out);
    const dv = viewOf(out);
    const { nodes, refs } = splineEvents(dv, now);
    const t7 = parseDAT(dv).items.filter((x) => x.type === 7);
    const no = now.offset + dv.getUint32(now.offset + 0x2C);
    const order = nodes.map((nd, k) => ({ ...nd, slot: k })).sort((a, b) => a.at - b.at);

    splineRefitEvents(oldAt, splineAt(dv, now), order, (nd) => isEndAttack(nd, refs, t7)).forEach((u, i) => dv.setFloat32(no + order[i].slot * 8, u));

    return out;
  }

  // Writes points over a record that has room for exactly that many, with the arc length and fraction table.
  function splineWritePoints(bytes, item, points)
  {
    const n = points.length;
    const out = bytes.slice();
    const dv = new DataView(out.buffer);
    const o = item.offset;
    const po = o + dv.getUint32(o + 0x20);
    const base = [0x10, 0x14, 0x18].map((c) => dv.getFloat32(o + c));
    const rel = points.map((p) => p.map((v, a) => Math.fround(v - base[a])));

    rel.forEach((p, k) => p.forEach((v, a) => dv.setFloat32(po + k * 12 + a * 4, v)));

    const cum = [0];

    for (let k = 1; k < n - 2; k++) {
      let l = 0;
      let prev = rel[k];

      for (let i = 1; i <= 16; i++)
      {
        const q = catmullRom(rel[k - 1], rel[k], rel[k + 1], rel[k + 2], i / 16);

        l += Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]);
        prev = q;
      }

      cum.push(cum.at(-1) + l);
    }

    const total = cum.at(-1);

    dv.setFloat32(o + 0x24, total);
    cum.forEach((c, k) => dv.setFloat32(po + n * 12 + k * 4, total > 0 ? c / total : k / (cum.length - 1)));

    return out;
  }

  // Path events: nodes (count +0x28, offset +0x2C; f32 fraction, u16 0, u16 k) index a reference table (count +0xD4, offset +0xD8 relative
  // to +0xD4; u16 type, u16 index). Eight 16-byte blocks at +0x60 start with an offset to a lead-count list of continuation path names.
  function splineEvents(dv, item) {
    const o = item.offset;
    const nn = dv.getUint32(o + 0x28);
    const no = o + dv.getUint32(o + 0x2C);
    const nr = dv.getUint32(o + 0xD4);
    const ro = o + 0xD4 + dv.getUint32(o + 0xD8);

    return {
      nodes: Array.from({ length: nn }, (_, k) => ({ at: dv.getFloat32(no + k * 8), k: dv.getUint16(no + k * 8 + 6) })),
      refs: Array.from({ length: nr }, (_, k) => ({ type: dv.getUint16(ro + k * 4), index: dv.getUint16(ro + k * 4 + 2) })),
    };
  }

  // The record with new events (and optionally a new name and its continuation links cleared), all appended at its end.
  function splineRecord(dv, item, { name, nodes, refs, clearLinks })
  {
    const o = item.offset;
    const size = dv.getUint32(o + 8);
    const text = name ? new TextEncoder().encode(name) : new Uint8Array(0);
    const nameAt = size;
    const nodesAt = (nameAt + (name ? text.length + 1 : 0) + 3) & ~3;
    const refsAt = nodesAt + nodes.length * 8;
    const rec = new Uint8Array(refsAt + refs.length * 4);
    const r = new DataView(rec.buffer);

    rec.set(new Uint8Array(dv.buffer, dv.byteOffset + o, size));

    if (name) {
      rec.set(text, nameAt);
      r.setUint32(0x0C, nameAt);
    }

    // With no links its craft are done at the end; a stock kind left on a cleared slot would send them to no path (a crash).
    if (clearLinks)
    {
      PATH_LINK_FIELDS.forEach((f, k) => {
        r.setUint32(f, nameAt + text.length);
        r.setUint32(f - 12, k ? PATH_THEN.repeat : PATH_THEN.end);
        r.setFloat32(f - 8, 0);
        r.setFloat32(f - 4, 0);
      });
    }

    nodes.forEach((n, k) => {
      r.setFloat32(nodesAt + k * 8, n.at);
      r.setUint16(nodesAt + k * 8 + 6, n.k);
    });

    refs.forEach((x, k) => {
      r.setUint16(refsAt + k * 4, x.type);
      r.setUint16(refsAt + k * 4 + 2, x.index);
    });

    r.setUint32(8, rec.length);
    r.setUint32(0x28, nodes.length);
    r.setUint32(0x2C, nodes.length ? nodesAt : 0);
    r.setUint32(0xD4, refs.length);
    r.setUint32(0xD8, refsAt - 0xD4);

    return rec;
  }

  const uniqueName = (bytes, base, taken) => {
    let name = base;

    for (let k = 2; datLookup(bytes, name) || taken?.has(name); k++)
      name = `${base}_${k}`;

    return name;
  };

  // Events a copied path keeps: craft action, speed, weave, landing pitch, and fly-to the player. Others name their old level's items or
  // flags (attack targets, holds, named fly-to) and are dropped.
  const PATH_EVENT_KEEP = new Set([0x1A, 0x1B, 0x1C, 0x23, 0x4E]);
  const keepsEvent = (t) => t && PATH_EVENT_KEEP.has(t.sub) && (t.sub !== 0x4E || !t.pathEvent?.target);

  // A craft that reaches the end of a path with no continuation reads a NULL next path (crash), and an event at exactly 1.0 never fires
  // first; the end attack sits just before the end.
  const PATH_ATTACK_AT = 0.95;
  const isEndAttack = (n, refs, t7) => n.at >= 0.9 && refs[n.k]?.type === 7 && t7.some((x) => x.index === refs[n.k].index && x.sub === 0x4E && !x.pathEvent?.target);

  // Copies a path into another DAT under name, moved so its first interior point (where an NPC starts) is at `at`. Its continuation
  // links are cleared, so unless it keeps a fly-to-the-player event it gets one from `attack` (a stock 0x4E "+" record).
  function splineCopy(fromBytes, spline, toBytes, { name, at, attack })
  {
    const fdv = viewOf(fromBytes);
    const t7 = parseDAT(fdv).items.filter((x) => x.type === 7);
    const { nodes, refs } = splineEvents(fdv, spline);
    const keepNodes = [];
    const keepRefs = [];
    let out = toBytes;
    let dropped = 0;

    for (const n of nodes)
    {
      const ref = refs[n.k];
      const t = ref?.type === 7 && t7.find((x) => x.index === ref.index);

      if (!keepsEvent(t)) {
        dropped++;
        continue;
      }

      keepRefs.push({ type: 7, index: viewOf(out).getUint32(7 * 8) });
      out = datAddItem(out, 7, fromBytes.slice(t.offset, t.offset + fdv.getUint32(t.offset + 8)));
      keepNodes.push({ at: n.at, k: keepRefs.length - 1 });
    }

    if (attack && !nodes.some((n) => isEndAttack(n, refs, t7)))
    {
      keepRefs.push({ type: 7, index: viewOf(out).getUint32(7 * 8) });
      out = datAddItem(out, 7, attack);
      keepNodes.push({ at: PATH_ATTACK_AT, k: keepRefs.length - 1 });
    }

    const rec = splineRecord(fdv, spline, { name, nodes: keepNodes, refs: keepRefs, clearLinks: true });
    const r = new DataView(rec.buffer);
    const start = splinePoints(fdv, spline)[1];

    for (let a = 0; a < 3; a++)
      r.setFloat32(0x10 + a * 4, r.getFloat32(0x10 + a * 4) + at[a] - start[a]);

    return { bytes: datAddItem(out, 3, rec), dropped };
  }

  // A new path under name: a stock path's record with no events or continuation, a straight line of 4 points from `at` (where its NPC
  // starts) in the stock path's first direction and spacing, ending in an attack on the player. Returns splineCopy's shape.
  // heading: the yaw (radians, models look down +Z) the path leaves along; without it, the stock path's first leg.
  function splineNew(fromBytes, spline, toBytes, { name, at, attack, heading = null })
  {
    const fdv = viewOf(fromBytes);
    const src = splinePoints(fdv, spline);
    const d = heading == null ? [src[2][0] - src[1][0], 0, src[2][2] - src[1][2]] : [Math.sin(heading), 0, Math.cos(heading)];
    const len = Math.hypot(...d) || 1;
    const step = Math.max(10, Math.hypot(...src[src.length - 1].map((v, a) => v - src[0][a])) / (src.length - 1));
    const dir = d.map((v) => (v / len) * step);
    const points = [-1, 0, 1, 2].map((k) => at.map((v, a) => v + dir[a] * k));
    const rec = splineRecord(fdv, spline, { name, nodes: [], refs: [], clearLinks: true });
    const r = new DataView(rec.buffer);

    at.forEach((v, a) => r.setFloat32(0x10 + a * 4, v));

    let out = datAddItem(toBytes, 3, rec);
    let item = parseDAT(viewOf(out)).items.filter((x) => x.type === 3).at(-1);

    out = splineSetPoints(out, item, points);
    item = parseDAT(viewOf(out)).items.find((x) => x.type === 3 && x.index === item.index);

    return { bytes: attack ? splineSetAttackEnd(out, item, true, attack) : out, dropped: 0 };
  }

  // True when the path ends by sending its NPC at the player (a fly-to event with no target at the end).
  function splineAttackEnd(bytes, item) {
    const dv = viewOf(bytes);
    const t7 = parseDAT(dv).items.filter((x) => x.type === 7);
    const { nodes, refs } = splineEvents(dv, item);

    return nodes.some((n) => isEndAttack(n, refs, t7));
  }

  // Adds (copying template, a stock fly-to-player record) or removes the end attack; the path keeps its index.
  function splineSetAttackEnd(bytes, item, on, template)
  {
    let out = bytes;
    const dv0 = viewOf(bytes);
    const t7 = parseDAT(dv0).items.filter((x) => x.type === 7);
    let { nodes, refs } = splineEvents(dv0, item);

    if (on) {
      refs = [...refs, { type: 7, index: dv0.getUint32(7 * 8) }];
      nodes = [...nodes, { at: PATH_ATTACK_AT, k: refs.length - 1 }];
      out = datAddItem(out, 7, template);
    } else {
      nodes = nodes.filter((n) => !isEndAttack(n, refs, t7));
    }

    const dv = viewOf(out);
    const now = parseDAT(dv).items.find((x) => x.type === 3 && x.index === item.index);

    return datReplaceItem(out, 3, item.index, splineRecord(dv, now, { nodes, refs }));
  }

  // Mission flags (1-based bytes at 0x801388A0; stock levels use up to 128) the level's DAT reads or writes: wave gates, trigger
  // conditions and effects, HUD arrow conditions. Level scripts set more that the DAT never names (mostly low numbers).
  function levelUsedFlags(dv) {
    const used = new Set();

    for (const it of parseDAT(dv).items)
    {
      const w = waveGet(dv, it);

      for (const f of [w?.flag, it.requires?.flag, it.onEnter?.flag, it.onExit?.flag, it.waypoint?.flag, it.waypoint?.hideFlag])
        if (f)
          used.add(f);

      const d = isUnit(it) && unitDeath(dv, it).flag;

      if (d > 0 && d <= 128)
        used.add(d);
    }

    return used;
  }

  // A type-0 unit's death effect (datItemSetObjectiveBooleanCount, record-relative): counter +0x70 += +0x74, flag +0x78 = +0x7C,
  // counter2 +0x80 += +0x84. All 1-based; 0 = none. Only units the game can destroy run it.
  const UNIT_DEATH = { counter: 0x70, add: 0x74, flag: 0x78, value: 0x7C, counter2: 0x80, add2: 0x84 };
  const isUnit = (it) => it.type === 0 && ![0x01, 0x02, 0x26, 0x27].includes(it.sub);
  const isTriggerArea = (it) => it.type === 7 && (it.sub === 0x18 || it.sub === 0x19);
  const isFlightPath = (it) => it.type === 3 && it.sub === 3 && it.points?.length >= 4;

  // A unit field the record really has: inside the record and before the model name an unnamed prop keeps inline (offset at +0x5C; the
  // 0x6C-byte scenery records put it at +0x60, where units keep their spawn gate). Anything else reads as 0.
  const hasUnitField = (dv, it, o) => {
    const name = dv.getUint32(it.offset + 0x5C);

    return o + 4 <= dv.getUint32(it.offset + 8) && !(name && name <= o + 3);
  };

  const unitDeath = (dv, it) => Object.fromEntries(Object.entries(UNIT_DEATH).map(([k, o]) => [k, hasUnitField(dv, it, o) ? dv.getInt32(it.offset + o) : 0]));

  // Whether a unit's record holds a spawn gate and a death effect at all (unnamed scenery does not).
  const unitHasEvents = (dv, it) => hasUnitField(dv, it, 0x68) && hasUnitField(dv, it, 0x84);

  function unitDeathSet(bytes, it, patch)
  {
    const dv = viewOf(bytes);

    if (!unitHasEvents(dv, it))
      throw new Error(`${it.name || 'This object'} cannot spawn or set anything when destroyed`);

    for (const [k, v] of Object.entries(patch))
      dv.setInt32(it.offset + UNIT_DEATH[k], v);
  }

  // Every unit record's spawn gate (isDatItemConditionMet): it stays out of the level until flag +0x60 is set and counter +0x64 reaches +0x68
  // (0 skips that test). The waves, power-ups and troopers a destroyed building releases all use it.
  const UNIT_GATE = { flag: 0x60, counter: 0x64, atLeast: 0x68 };
  const unitGate = (dv, it) => Object.fromEntries(Object.entries(UNIT_GATE).map(([k, o]) => [k, hasUnitField(dv, it, o) ? dv.getInt32(it.offset + o) : 0]));

  function unitGateSet(bytes, it, gate)
  {
    const dv = viewOf(bytes);

    if (!unitHasEvents(dv, it))
      throw new Error(`${it.name || 'This object'} cannot be held back from the start`);

    for (const [k, o] of Object.entries(UNIT_GATE))
      dv.setInt32(it.offset + o, gate[k] ?? 0);
  }

  // Objective counters and flags the level's DAT already uses (so objectives take others).
  function levelUsedObjectiveSlots(dv) {
    const counters = new Set();
    const flags = levelUsedFlags(dv);

    for (const it of parseDAT(dv).items)
    {
      for (const b of [it.onEnter, it.onExit])
        if (b?.counter)
          counters.add(b.counter);

      for (const c of [it.waypoint?.counter, it.waypoint?.hideCounter])
        if (c)
          counters.add(c);

      if (it.requires?.counter)
        counters.add(it.requires.counter);

      if (it.pathEvent?.addCounter)
        counters.add(it.pathEvent.addCounter);

      if (isUnit(it)) {
        const d = unitDeath(dv, it);

        for (const c of [d.counter, d.counter2])
          if (c > 0 && c <= 128)
            counters.add(c);

        if (d.flag > 0 && d.flag <= 128)
          flags.add(d.flag);
      }
    }

    return { counters, flags };
  }

  // The DAT items an objective uses: destroy = units adding to its counter (counter2), protect = the unit setting its flag on death,
  // reach = the area triggers setting its flag on enter.
  function objectiveTargets(dv, obj)
  {
    const items = parseDAT(dv).items;

    if (obj.goal === 'destroy')
      return items.filter((it) => isUnit(it) && unitDeath(dv, it).counter2 === obj.counter);

    if (obj.goal === 'protect')
      return items.filter((it) => isUnit(it) && unitDeath(dv, it).flag === obj.flag);

    if (obj.goal === 'reach')
      return items.filter((it) => it.type === 7 && it.onEnter && it.onEnter.flag === obj.flag);

    return [];
  }

  // Writes objectives into a level DAT. objs: [{ text, goal, seconds, targets: [DAT indices] }] (destroy/protect: type-0 units, reach:
  // type-7 area triggers). Old objective wiring (prev, as returned before) is cleared first. Returns { bytes, objectives } with the
  // counters/flags picked (top down from 128, away from what the level uses) and the levels.json objectives.
  function objectivesApply(orig, prev, objs)
  {
    const bytes = orig.slice();
    const dv = new DataView(bytes.buffer);
    const items = parseDAT(dv).items;
    const put = (it, o, v) => dv.setInt32(it.offset + o, v);

    for (const p of prev ?? []) {
      for (const it of objectiveTargets(dv, p))
      {
        if (p.goal === 'destroy')
          put(it, UNIT_DEATH.counter2, 0), put(it, UNIT_DEATH.add2, 0);
        else if (p.goal === 'protect')
          put(it, UNIT_DEATH.flag, 0), put(it, UNIT_DEATH.value, 0);
        else if (p.goal === 'reach')
          dv.setUint32(it.offset + (it.sub === 0x18 ? 0x38 : 0x48) + 8, 0);
      }
    }

    const used = levelUsedObjectiveSlots(dv);

    const pick = (set) => {
      for (let i = 128; i >= 1; i--)
        if (!set.has(i))
          return set.add(i), i;

      throw new Error('No free objective counter or flag');
    };

    // Callouts (src/game/mod_content/mod_levels.h): a stock voice line, a DAT camera to cut to, a recording file in the level folder; and the voice
    // (stock id or recording) the pause screen reads the line with.
    const callout = (o) => Object.fromEntries(['voice', 'camera', 'recording', 'pauseVoice', 'pauseRecording'].filter((k) => o[k] != null && o[k] !== '' && o[k] !== -1).map((k) => [k, o[k]]));

    const out = objs.map((o) => {
      const targets = o.targets.map((i) => items[i]);

      if (o.goal === 'destroy')
      {
        const counter = pick(used.counters);

        for (const it of targets)
          put(it, UNIT_DEATH.counter2, counter), put(it, UNIT_DEATH.add2, 1);

        return { text: o.text, goal: o.goal, counter, count: o.count ?? targets.length, ...callout(o) };
      }

      if (o.goal === 'protect' || o.goal === 'reach') {
        const flag = pick(used.flags);

        for (const it of targets)
        {
          if (o.goal === 'protect')
            put(it, UNIT_DEATH.flag, flag), put(it, UNIT_DEATH.value, 1);
          else {
            const b = it.offset + (it.sub === 0x18 ? 0x38 : 0x48);

            dv.setUint32(b + 8, flag);
            dv.setUint8(b + 0xF, 1);
          }
        }

        return { text: o.text, goal: o.goal, flag, ...callout(o) };
      }

      return { text: o.text, goal: o.goal, seconds: o.seconds, ...callout(o) };
    });

    return { bytes, objectives: out };
  }

  // A blank level's DAT: every item removed but the player start (the only one a level needs; the game ran one like this to its debrief).
  function datBlank(orig) {
    let bytes = orig;

    for (const type of Object.keys(DAT_TYPES).map(Number)) {
      for (;;)
      {
        const left = parseDAT(viewOf(bytes)).items.filter((it) => it.type === type && !(type === 0 && it.sub === 0x01));

        if (!left.length)
          break;

        bytes = datRemoveItem(bytes, type, left[left.length - 1].index);
      }
    }

    return bytes;
  }

  // Flat ground at the terrain's median height (cells keep their textures, so the ground still looks like the level's), kept above any water.
  // at: a world x/z whose ground height the level takes (a walker level's start: an AT-ST cannot climb above its valley floor) instead of the median.
  function hmpFlat(orig, waterLevel = null, at = null)
  {
    const hmp = parseHMP(viewOf(orig));
    const g = hmpGrid(hmp);
    const cell = (v, n) => Math.min(n - 1, Math.max(0, Math.round(v * 2)));
    const level = at ? g.hts[cell(at.z, g.H) * g.W + cell(at.x, g.W)] : [...g.hts].sort((a, b) => a - b)[g.hts.length >> 1];

    g.hts.fill(waterLevel === null ? level : Math.min(level, waterLevel - 1));

    return writeHMP(orig, g);
  }

  // The level's water lives on its player start: +0x60 is 127 minus the water level in stored heights (larger is lower; 0 = no water), +0x64 the wave height, +0x68 the wave speed.
  const datWaterOffset = (dv) => parseDAT(dv).items.find((x) => x.name === 'player_StartPosition')?.offset ?? -1;

  function datWaterGet(bytes)
  {
    const dv = viewOf(bytes);
    const o = datWaterOffset(dv);

    if (o < 0)
      return null;

    const raw = dv.getInt32(o + 0x60);

    return { on: raw !== 0, level: raw ? 127 - raw : 0, waves: dv.getInt32(o + 0x64), speed: dv.getFloat32(o + 0x68) };
  }

  function datWaterSet(bytes, water) {
    const dv = viewOf(bytes);
    const o = datWaterOffset(dv);

    if (o < 0)
      return;

    dv.setInt32(o + 0x60, water.on ? 127 - water.level : 0);
    dv.setInt32(o + 0x64, water.waves);
    dv.setFloat32(o + 0x68, water.speed);
  }

  // How far in from every map edge the game turns the craft back (loadPlayerStartPosition); 15 without a start record.
  function datFlightInset(bytes)
  {
    const dv = viewOf(bytes);
    const o = datWaterOffset(dv);

    return o < 0 ? 15 : dv.getFloat32(o + 0x8C);
  }

  // A level's fog and clouds (src/game/mod_content/level_environment.h).
  const ENV_PATH = (folder) => 'mod/assets/level/' + folder + '/environment.json';

  function envParse(text) {
    try {
      const doc = JSON.parse(text || '{}');

      return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
    } catch {
      return {};
    }
  }

  const envWrite = (doc) => (Object.keys(doc).length ? JSON.stringify(doc, null, 1) + '\n' : '');

  // A record copied from another level starts inert: an area trigger's condition and enter/exit effects are cleared, a wingman's path dropped.
  function recordInert(rec, it)
  {
    const dv = viewOf(rec);

    // A wingman spawn names its path right after its own name; without one it stays put (like lv_3's Han_Solo_Stationary).
    if (it.type === 0 && it.sub === 0x27 && it.name)
      rec.fill(0, dv.getUint32(0x0C) + it.name.length + 1, dv.getUint32(0x0C) + it.name.length + 2);

    // A music region's song can wait for a flag and a counter, which belong to the level it came from.
    if (it.type === 6 && it.sub === 0x10 && dv.getUint32(8) >= 0x94)
    {
      dv.setUint32(0x84, 0);
      dv.setUint32(0x8C, 0);
    }

    // An objective arrow's conditions and target belong to the level it came from.
    if (it.type === 7 && it.waypoint)
    {
      rec.fill(0, 0x30, 0x48);
      rec[dv.getUint32(0x2C)] = 0x2D;
      rec[dv.getUint32(0x2C) + 1] = 0;
    }

    if (it.type === 7 && it.onEnter) {
      const base = it.sub === 0x18 ? 0x38 : 0x48;

      for (let o = base; o < base + 0x20; o += 4)
        dv.setUint32(o, 0);

      if (it.sub === 0x18)
        for (const o of [0x28, 0x2C, 0x30])
          dv.setUint32(o, 0);
    }

    return rec;
  }

  // A wave's flag: its own if named before, else the highest flag up to 128 that neither the level nor another wave uses (top down, away
  // from the low numbers level scripts use).
  function waveFlagFor(waves, name, used) {
    if (waves[name])
      return waves[name];

    const taken = new Set(Object.values(waves));

    for (let f = 128; f >= 1; f--)
      if (!used.has(f) && !taken.has(f))
        return f;

    return 0;
  }

  // A trigger's enter block for waves: 'free' (no flag), 'wave' (raises a wave's flag), 'stock' (sets or clears a flag the mission uses).
  const triggerWave = (onEnter, waves) => (!onEnter.flag ? 'free' : (onEnter.value && Object.values(waves).includes(onEnter.flag) ? 'wave' : 'stock'));

  // Subtypes run in-game after being copied into a level that has none: they spawn with their model and run without faulting. Left out for
  // now: 0x21, 0x4F fault without their model, 0x4A whites out the view. Train cars come with their engine (datAddTrain).
  const UNITS_ANY_LEVEL = new Set([0x0C, 0x0D, 0x0E, 0x0F, 0x12, 0x13, 0x1E, 0x1F, 0x24, 0x25, 0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x2D, 0x2E, 0x2F, 0x32, 0x33, 0x34, 0x36, 0x37, 0x3B, 0x3C, 0x3D, 0x3E, 0x40, 0x41, 0x42, 0x43, 0x44, 0x46, 0x47, 0x48, 0x4C, 0x4D, 0x50]);

  // These fault the game when the path they name is missing, so every placed one gets a path.
  const UNITS_NEED_PATH = new Set([0x2F, 0x34, 0x37, 0x40, 0x43]);

  // Placed objects whose record names a model from a level package (+0x5C): from another level they need that package loaded (packages.json).
  const MODEL_UNITS = new Set([0x14, 0x21, 0x4A, 0x4B, 0x4F, 0x52]);
  const PACKAGES_PATH = (folder) => 'mod/assets/level/' + folder + '/packages.json';

  function unitModelName(dv, it)
  {
    const size = dv.getUint32(it.offset + 8);
    const at = dv.getUint32(it.offset + 0x5C);
    let name = '';

    if (at < 0x40 || at >= size)
      return '';

    for (let k = at; k < size && dv.getUint8(it.offset + k); k++)
      name += String.fromCharCode(dv.getUint8(it.offset + k));

    return name;
  }

  // Copies the gun records a World Devastator names (+0xE4..+0xF4) that this level does not have yet.
  function datAddDevastatorGuns(bytes, fromBytes, record)
  {
    const r = viewOf(record);
    const from = viewOf(fromBytes);
    const units = parseDAT(from).items.filter((x) => x.type === 0 && x.sub === 0x49);
    let out = bytes;

    for (const field of [0xE4, 0xE8, 0xEC, 0xF0, 0xF4])
    {
      let name = '';

      for (let k = r.getUint32(field); k < record.length && r.getUint8(k); k++)
        name += String.fromCharCode(r.getUint8(k));

      const gun = units.find((x) => x.name === name);

      if (gun && !datLookup(out, name))
        out = datAddItem(out, 0, fromBytes.slice(gun.offset, gun.offset + from.getUint32(gun.offset + 8)));
    }

    return out;
  }

  const hmtNameAt = (dv, i) => dv.getUint32(dv.getUint32(4) + 4 + i * 0x34 + 0x24);

  // Gives the named textures of an HMT their own names, tagged with the level: the game shares a loaded texture with any later one of the same
  // name, so a borrowed package's would show another model's pixels. Names keep their 16-byte slots (15 characters and a NUL).
  // Every texture of a new ship's HMT under a name of its own: in a mission the level's wingman model of the same craft loads first and
  // would lend its textures to the ship's.
  function hmtOwnTextures(bytes, tag)
  {
    const dv = viewOf(bytes);
    const count = dv.getUint16(dv.getUint32(4));

    return hmtRenameTextures(bytes, tag, new Set(Array.from({ length: count }, (_, i) => cstr(dv, hmtNameAt(dv, i), 16))));
  }

  function hmtRenameTextures(bytes, lv, names)
  {
    const out = bytes.slice();
    const dv = viewOf(out);
    const tag = '~' + lv.slice(-1);
    const count = dv.getUint16(dv.getUint32(4));
    const taken = new Set(Array.from({ length: count }, (_, i) => cstr(dv, hmtNameAt(dv, i), 16)));
    const renamed = new Map();

    for (let i = 0; i < count; i++)
    {
      const at = hmtNameAt(dv, i);
      const name = cstr(dv, at, 16);

      if (!names.has(name))
        continue;

      if (!renamed.has(name))
      {
        let next = name.slice(0, 13) + tag;

        for (let k = 0; taken.has(next); k++)
          next = name.slice(0, 12) + k.toString(36) + tag;

        taken.add(next);
        renamed.set(name, next);
      }

      out.fill(0, at, at + 16);
      out.set(new TextEncoder().encode(renamed.get(name)), at);
    }

    return out;
  }

  // Puts every texture's name back as it is in original, leaving any other edits to the file alone.
  function hmtRestoreNames(bytes, original)
  {
    const out = bytes.slice();
    const dv = viewOf(out);

    for (let i = 0; i < dv.getUint16(dv.getUint32(4)); i++)
      out.set(original.subarray(hmtNameAt(dv, i), hmtNameAt(dv, i) + 16), hmtNameAt(dv, i));

    return out;
  }

  // World Devastators and wave skimmers fault running off the end of a path and ignore the end attack, so each gets its own, ending in a stop order.
  const UNITS_OWN_PATH = new Set([0x37, 0x40]);

  // No stock level places a B soldier; the game runs it with the stormtrooper's code, so it starts from that record.
  const UNIT_RECORD_FROM = { 0x50: 0x3B };

  // Appends a copied enemy record at pos with no wave gate. Its path is the given name, else none: a template's gate and spline name belong to
  // its own level.
  function datAddEnemy(bytes, record, pos, path, foreign)
  {
    const rec = record.slice();
    const r = new DataView(rec.buffer);

    pos.forEach((v, a) => r.setFloat32(0x10 + a * 4, v));

    // Mission flag and counter gate (isDatItemConditionMet): with the template's values the unit would wait for that level's events.
    if (UNITS_ANY_LEVEL.has(r.getUint16(0)) || MODEL_UNITS.has(r.getUint16(0)))
      [0x60, 0x64, 0x68].forEach((o) => r.setUint32(o, 0));

    // A unit from another level would tick that level's objective counters and flags when destroyed.
    if (foreign)
      Object.values(UNIT_DEATH).forEach((o) => r.setUint32(o, 0));

    const out = datAddItem(bytes, 0, rec);
    const it = parseDAT(new DataView(out.buffer)).items.filter((x) => x.type === 0).at(-1);

    if (WAVE_FIELDS[it.sub])
      return waveSet(out, it, { flag: 0, counter: 0, atLeast: 0, gridSpawn: 0, path: path ?? '-' });

    return path ? npcSetPath(out, it, path) : out;
  }

  // Copy of the DAT with the given wave fields of one item changed. A path that does not fit where the old one was grows the record
  // (datReplaceItem, same index), so re-parse the result for the item's offset.
  function waveSet(bytes, item, fields)
  {
    const L = WAVE_FIELDS[item.sub];
    const o = item.offset;
    const out = bytes.slice();
    const dv = new DataView(out.buffer);

    for (const k of ['flag', 'counter', 'atLeast', 'gridSpawn'])
      if (fields[k] !== undefined)
        dv.setUint32(o + L[k], fields[k]);

    return fields.path === undefined ? out : npcSetPath(out, item, fields.path);
  }

  // The field holding the record offset of an NPC's path (or roam area) name, the record's last string: enemies +0x8C, wingman spawns +0x94
  // (all 139 stock ones), sand crawlers and landspeeders (0x46) +0x90. 0 for items that fly no path.
  const npcPathField = (it) => (it.type !== 0 ? 0 : (WAVE_FIELDS[it.sub] || UNITS_NEED_PATH.has(it.sub) ? WAVE_LAYOUT.path : ({ 0x27: 0x94, 0x46: 0x90 }[it.sub] ?? 0)));

  function npcPathGet(dv, it) {
    const o = it.offset;
    const size = dv.getUint32(o + 8);
    const po = dv.getUint32(o + npcPathField(it));
    let path = '';

    for (let i = po; i < size && dv.getUint8(o + i); i++)
      path += String.fromCharCode(dv.getUint8(o + i));

    return path;
  }

  // The craft a wingman spawn (type 0 subtype 0x27) flies: a u32 at +0x8C that load_dat_file_assets loads the model for and npcWingmanUpdate
  // draws (wmxwng, wmywng, wmawng, wmvwng, wmspdr, wmfalc, tie, t16). A number past the list flies an X-wing.
  const WINGMAN_CRAFT = ['X-wing', 'Y-wing', 'A-wing', 'V-wing', 'Snowspeeder', 'Millennium Falcon', 'TIE fighter', 'T-16 Skyhopper'];
  const wingmanCraftGet = (dv, item) => dv.getUint32(item.offset + 0x8C);

  function wingmanCraftSet(bytes, item, craft)
  {
    if (item.type !== 0 || item.sub !== 0x27 || !(craft >= 0 && craft < WINGMAN_CRAFT.length))
      throw new Error('Not a wingman, or no such craft');

    const out = bytes.slice();

    new DataView(out.buffer).setUint32(item.offset + 0x8C, craft);

    return out;
  }

  function npcSetPath(bytes, item, path)
  {
    const o = item.offset;
    const out = bytes.slice();
    const dv = new DataView(out.buffer);
    const size = dv.getUint32(o + 8);
    const po = dv.getUint32(o + npcPathField(item));
    const text = new TextEncoder().encode(path);

    // Other strings can follow the path (a renamed unit's name, a World Devastator's gun names): the room ends where the next one starts.
    let end = po;

    while (end < size && dv.getUint8(o + end))
      end++;

    while (end < size && !dv.getUint8(o + end))
      end++;

    if (text.length < end - po) {
      out.fill(0, o + po, o + end);
      out.set(text, o + po);

      return out;
    }

    if (end < size)
      return recordAppendField(bytes, item, npcPathField(item), text);

    const grown = new Uint8Array((po + text.length + 1 + 3) & ~3);

    grown.set(out.subarray(o, o + po));
    grown.set(text, po);
    new DataView(grown.buffer).setUint32(8, grown.length);

    return datReplaceItem(out, item.type, item.index, grown);
  }

  // Removes a zone (type 6) or trigger (type 7) and renumbers what refers to them by index: paths' reference tables (4-byte entries,
  // u16 type + u16 index, at item + [+0xD8] + 0xD4; count +0xD4) and zones' link lists (count +0xA4, u16s at item + [+0xA8] + 0xA6).
  // A trigger a path fires cannot go (throws with the path's name); links to a removed zone are dropped.
  function datRemoveIndexed(orig, type, index)
  {
    const before = parseDAT(viewOf(orig)).items;
    const user = before.find((it) => it.type === 3 && it.events?.some((e) => e.trigger === index) && type === 7);

    if (user)
      throw new Error(`The path "${user.name}" fires it`);

    const out = datRemoveItem(orig, type, index);
    const dv = viewOf(out);

    for (const it of parseDAT(dv).items) {
      const o = it.offset;
      const size = dv.getUint32(o + 8);

      if (type === 7 && it.type === 3 && size > 0xDC) {
        const n = dv.getUint32(o + 0xD4);
        const ref = o + 0xD4 + dv.getUint32(o + 0xD8);

        for (let k = 0; k < n && n < 256; k++) {
          const i = dv.getUint16(ref + k * 4 + 2);

          if (dv.getUint16(ref + k * 4) === 7 && i > index)
            dv.setUint16(ref + k * 4 + 2, i - 1);
        }
      }

      if (type === 6 && it.type === 6 && size >= 0xAC)
      {
        const n = dv.getUint32(o + 0xA4);
        const lo = o + dv.getUint32(o + 0xA8) + 0xA6;

        if (!n || n >= 64)
          continue;

        const links = Array.from({ length: n }, (_, k) => dv.getUint16(lo + k * 2)).filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));

        links.forEach((i, k) => dv.setUint16(lo + k * 2, i));

        for (let k = links.length; k < n; k++)
          dv.setUint16(lo + k * 2, 0);

        dv.setUint32(o + 0xA4, links.length);
      }
    }

    return out;
  }

  // A path event's own values by subtype, [key, record offset, type]: speed and weave (value, mode 0 sets / 1 multiplies, ease seconds), hold
  // (seconds, 9000 and up for good), landing pitch (1 landing / 0 take-off, seconds), craft action (mode, then two values that depend on it).
  const PATH_EVENT_VALUES = {
    0x1B: [['value', 0x44, 'f32'], ['mode', 0x48, 'u32'], ['ease', 0x4C, 'f32']],
    0x1C: [['value', 0x44, 'f32'], ['mode', 0x48, 'u32'], ['ease', 0x4C, 'f32']],
    0x22: [['seconds', 0x44, 'f32']],
    0x23: [['landing', 0x44, 'u32'], ['seconds', 0x48, 'f32']],
    0x1A: [['mode', 0x44, 'u32'], ['a', 0x48, 'f32'], ['b', 0x4C, 'f32']]
  };

  const pathEventGet = (dv, item) => Object.fromEntries((PATH_EVENT_VALUES[item.sub] ?? []).map(([key, off, kind]) => [
    key,
    kind === 'f32' ? dv.getFloat32(item.offset + off) : dv.getUint32(item.offset + off)
  ]));

  function pathEventSet(bytes, item, key, value)
  {
    const [, off, kind] = PATH_EVENT_VALUES[item.sub].find(([k]) => k === key);
    const out = bytes.slice();
    const dv = viewOf(out);

    if (kind === 'f32')
      dv.setFloat32(item.offset + off, value);
    else
      dv.setUint32(item.offset + off, value);

    return out;
  }

  // A stock path event record as a new one: its conditions and its flag and counter changes (+0x28 to +0x43) cleared, since they are its old level's.
  function pathEventBlank(record)
  {
    const out = record.slice();

    out.fill(0, 0x28, 0x44);

    return out;
  }

  // Adds an event record (a type 7 trigger) to the DAT and hooks it on the path at fraction `at`, keeping the events in path order.
  function splineAddEvent(bytes, item, at, record)
  {
    const dv0 = viewOf(bytes);
    const { nodes, refs } = splineEvents(dv0, item);
    const node = { at, k: refs.length };
    const before = nodes.findIndex((n) => n.at > at);
    const out = datAddItem(bytes, 7, record);
    const dv = viewOf(out);
    const now = parseDAT(dv).items.find((x) => x.type === 3 && x.index === item.index);

    return datReplaceItem(out, 3, item.index, splineRecord(dv, now, {
      nodes: before < 0 ? [...nodes, node] : [...nodes.slice(0, before), node, ...nodes.slice(before)],
      refs: [...refs, { type: 7, index: dv0.getUint32(7 * 8) }]
    }));
  }

  // Removes a path event: unhooked from every path that fires it (its node and its reference), then its trigger record deleted.
  function datRemovePathEvent(bytes, trigger)
  {
    let out = bytes;

    for (;;)
    {
      const dv = viewOf(out);
      const s = parseDAT(dv).items.find((x) => x.type === 3 && x.events?.some((e) => e.trigger === trigger));

      if (!s)
        break;

      const { nodes, refs } = splineEvents(dv, s);
      const gone = refs.findIndex((r) => r.type === 7 && r.index === trigger);

      out = datReplaceItem(out, 3, s.index, splineRecord(dv, s, {
        nodes: nodes.filter((n) => n.k !== gone).map((n) => ({ at: n.at, k: n.k > gone ? n.k - 1 : n.k })),
        refs: refs.filter((_, k) => k !== gone)
      }));
    }

    return datRemoveIndexed(out, 7, trigger);
  }

  // Removes a path, and the events no other path fires.
  function datRemovePath(bytes, index)
  {
    const items = parseDAT(viewOf(bytes)).items;
    const path = items.find((x) => x.type === 3 && x.index === index);
    const others = new Set(items.filter((x) => x.type === 3 && x !== path).flatMap((s) => (s.events ?? []).map((e) => e.trigger)));
    const own = [...new Set((path.events ?? []).map((e) => e.trigger))].filter((t) => !others.has(t)).sort((a, b) => b - a);

    return own.reduce((out, t) => datRemoveIndexed(out, 7, t), datRemoveItem(bytes, 3, index));
  }

  const TRAIN_UNITS = new Set([0x2F, 0x30, 0x31, 0x34, 0x35]);

  // Record offsets of a train unit's links to the next unit: a 1, an 8, then that unit's type-0 index (units are the level's type-0 items).
  function trainLinks(dv, it, units)
  {
    const out = [];
    const size = dv.getUint32(it.offset + 8);

    if (!TRAIN_UNITS.has(it.sub))
      return out;

    for (let o = 0x90; o + 4 <= size; o += 4)
      if (dv.getUint32(it.offset + o - 8) === 1 && dv.getUint32(it.offset + o - 4) === 8 && dv.getUint32(it.offset + o) < units.length)
        out.push(o);

    return out;
  }

  // The type-0 indices (ascending) of the train a unit is part of; just the unit if it is not in one.
  function trainOf(dv, index)
  {
    const units = parseDAT(dv).items.filter((x) => x.type === 0);
    const links = units.flatMap((u) => trainLinks(dv, u, units).map((o) => [u.index, dv.getUint32(u.offset + o)]));
    const found = new Set([index]);

    for (let grew = true; grew; )
    {
      const size = found.size;

      links.forEach(([a, b]) => (found.has(a) || found.has(b)) && found.add(a).add(b));
      grew = found.size > size;
    }

    return [...found].sort((a, b) => a - b);
  }

  // Removes a placed unit, its whole train if it is in one, and renumbers the links of the trains left.
  function datRemoveUnit(orig, index)
  {
    const gone = trainOf(viewOf(orig), index);
    let out = orig;

    for (const i of [...gone].reverse())
      out = datRemoveItem(out, 0, i);

    const dv = viewOf(out);
    const units = parseDAT(dv).items.filter((x) => x.type === 0);
    const before = { length: units.length + gone.length };

    for (const u of units)
      for (const o of trainLinks(dv, u, before))
        dv.setUint32(u.offset + o, dv.getUint32(u.offset + o) - gone.filter((i) => i < dv.getUint32(u.offset + o)).length);

    return out;
  }

  // Copies the train with the given engine from another DAT to pos, links renumbered, gates and death effects cleared (they name that level's
  // flags and counters). Its path is left for the caller to set.
  function datAddTrain(bytes, fromBytes, engine, pos)
  {
    const from = viewOf(fromBytes);
    const units = parseDAT(from).items.filter((x) => x.type === 0);
    const members = trainOf(from, units.find((x) => x.sub === engine).index);
    const start = parseDAT(viewOf(bytes)).items.filter((x) => x.type === 0).length;
    let out = bytes;

    members.forEach((index) => {
      const size = from.getUint32(units[index].offset + 8);
      const rec = fromBytes.slice(units[index].offset, units[index].offset + size);
      const d = viewOf(rec);

      pos.forEach((v, a) => d.setFloat32(0x10 + a * 4, v));
      [0x60, 0x64, 0x68, ...Object.values(UNIT_DEATH)].forEach((o) => d.setUint32(o, 0));
      trainLinks(from, units[index], units).forEach((o) => d.setUint32(o, start + members.indexOf(d.getUint32(o))));
      out = datAddItem(out, 0, rec);
    });

    return out;
  }

  // Drops one entry from a type's list; later items of that type move down one index. The record's bytes stay, unreferenced.
  function datRemoveItem(orig, type, index)
  {
    const dv = viewOf(orig);
    const s = datSections(dv)(type);
    const entries = [];

    for (let i = 0; i < s.count; i++)
      if (i !== index)
        entries.push(dv.getUint32(s.list + i * 4) - 4);

    return datRebuild(orig, type, entries, orig.subarray(s.list + s.count * 4, s.end), new Uint8Array(0));
  }

  // Moves every DAT item by (dx, dz) world units: each record's position is at +0x10, and splines, zones and areas are relative to it.
  function datShift(bytes, dx, dz)
  {
    const out = bytes.slice();
    const o = new DataView(out.buffer, out.byteOffset, out.byteLength);

    for (const it of parseDAT(o).items)
    {
      o.setFloat32(it.offset + 0x10, it.pos[0] + dx);
      o.setFloat32(it.offset + 0x18, it.pos[2] + dz);
    }

    return out;
  }

  // ---- DAT: level items (only the common header is understood) ----

  const DAT_TYPES = { 0: 0x04, 2: 0x14, 3: 0x1C, 6: 0x34, 7: 0x3C };

  function parseDAT(dv) {
    const items = [];

    for (const [type, offField] of Object.entries(DAT_TYPES)) {
      const count = dv.getUint32(offField - 4);
      const list = dv.getUint32(offField);

      for (let i = 0; i < count; i++)
      {
        const it = list + dv.getUint32(list + i * 4);
        const nameOff = dv.getUint32(it + 0x0C);
        const name = nameOff ? cstr(dv, it + nameOff, 255) : '';
        const f = (o) => dv.getFloat32(it + o);
        const item = { type: +type, index: i, offset: it, sub: dv.getUint16(it), name, pos: [f(0x10), f(0x14), f(0x18)] };

        if (+type === 0)
        {
          item.rot = [f(0x1C), f(0x20), f(0x24)];
          item.scale = [f(0x28), f(0x2C), f(0x30)];

          // Placed props store their model's name right after the item name; NPCs store their spline or roam-area name there (full length).
          const after = it + nameOff + name.length + 1;

          if (nameOff && after < it + dv.getUint32(it + 8))
            item.model = cstr(dv, after, Math.min(48, it + dv.getUint32(it + 8) - after));

          // Unnamed props keep their model name only via +0x5C, an item-relative offset (matches the after-name string on 1605 named props; 0 on NPCs).
          const mo = dv.getUint32(it + 0x5C);
          const size = dv.getUint32(it + 8);

          if (!item.model && mo >= 0x34 && mo < size)
            item.model = cstr(dv, it + mo, size - mo) || undefined;
        }

        if (+type === 3)
        {
          // Spline control points: count +0x1C, item-relative offset +0x20, XYZ floats relative to the item position.
          const n = dv.getUint32(it + 0x1C);
          const po = it + dv.getUint32(it + 0x20);

          item.points = [];

          for (let k = 0; k < n && po + k * 12 + 12 <= dv.byteLength; k++)
            item.points.push([0, 4, 8].map((c, a) => dv.getFloat32(po + k * 12 + c) + item.pos[a]));

          item.length = f(0x24);

          if (item.sub === 3 && item.name)
            item.loops = splineLoops(dv, item);

          // Event nodes (func_800F410C): count +0x28, 8-byte nodes at item + [+0x2C] = { f32 fraction along the path, u16, u16 k };
          // k indexes the spline's reference table at item + [+0xD8] + 0xD4 (4-byte entries), whose u16 at +2 is the type-7 item fired.
          const ne = dv.getUint32(it + 0x28);
          const no = dv.getUint32(it + 0x2C);
          const size = dv.getUint32(it + 8);

          if (ne && ne < 256 && no + ne * 8 <= size && size > 0xDC) {
            const ref = it + dv.getUint32(it + 0xD8) + 0xD4;

            item.events = Array.from({ length: ne }, (_, k) => ({
              at: dv.getFloat32(it + no + k * 8),
              trigger: dv.getUint16(ref + dv.getUint16(it + no + k * 8 + 6) * 4 + 2)
            }));
          }
        }

        if (+type === 6)
        {
          // Zone boxes: Euler rotation (degrees) +0x1C, full box size +0x28 (MUSICRNG_Eisley's 100x75 box covers the town).
          item.rot = [f(0x1C), f(0x20), f(0x24)];
          item.size = [f(0x28), f(0x2C), f(0x30)];

          // +0x34 flags: 0x80 = music zone with four song ids at +0x3C (func_800EEA54).
          item.flags = dv.getUint32(it + 0x34);

          const recSize = dv.getUint32(it + 8);

          if (item.flags & 0x80)
            item.songs = [0x3C, 0x40, 0x44, 0x48].map((o) => dv.getUint32(it + o));

          if (item.sub === 0x10 && recSize >= MUSIC_RECORD_MIN)
            item.music = Object.fromEntries(Object.entries(MUSIC_FIELDS).map(([k, [kind, o]]) => [
              k,
              kind === 'f' ? dv.getFloat32(it + o) : dv.getInt32(it + o)
            ]));

          // Linked zones: count +0xA4, list at item + [+0xA8] + 0xA6 of u16 zone indices. Music zones link their 0x39
          // trigger area this way; func_800ECC28 copies the linked area into its live check.
          if (recSize >= 0xAC)
          {
            const n = dv.getUint32(it + 0xA4);
            const lo = it + dv.getUint32(it + 0xA8) + 0xA6;

            if (n && n < 64 && lo + n * 2 <= dv.byteLength)
              item.zoneLinks = Array.from({ length: n }, (_, k) => dv.getUint16(lo + k * 2));
          }
        }

        // NPC roam areas (0x11 For_*, 0x17 *_SPHERE): centre = pos, radius +0x1C (npcProbeDriod 0x800CAE24, roam update func_800F4E74).
        if (+type === 7 && (item.sub === 0x11 || item.sub === 0x17))
          item.radius = f(0x1C);

        // Path events (0x1A-0x23, 0x4E): fired by spline event nodes when an NPC passes them (func_800F3CB0, jtbl_800A8AC8).
        // Common gate/actions: flag +0x28 set and counter +0x2C >= +0x30, then counter +0x34 += +0x38 and flag +0x3C = byte +0x43. Body from +0x44.
        if (+type === 7 && [0x1A, 0x1B, 0x1C, 0x20, 0x22, 0x23, 0x4E].includes(item.sub))
        {
          const u = (o) => dv.getUint32(it + o);
          const str = (o) => (u(o) && u(o) < dv.getUint32(it + 8) ? cstr(dv, it + u(o), 32) : '');

          item.pathEvent = {
            flag: u(0x28),
            counter: u(0x2C),
            atLeast: dv.getInt32(it + 0x30),
            addCounter: u(0x34),
            amount: dv.getInt32(it + 0x38),
            setFlag: u(0x3C),
            value: dv.getUint8(it + 0x43),
            a: f(0x44),
            b: f(0x48),
            c: f(0x4C),
            ia: u(0x44),
            ib: u(0x48),
            // Body from +0x44 as words and as floats (meaning depends on the subtype).
            w: [0x44, 0x48, 0x4C, 0x50, 0x54, 0x58].map((o) => (o + 4 <= dv.getUint32(it + 8) ? dv.getInt32(it + o) : 0)),
            fl: [0x44, 0x48, 0x4C, 0x50, 0x54, 0x58].map((o) => (o + 4 <= dv.getUint32(it + 8) ? f(o) : 0)),
            // 0x20 attack target; 0x4E fly-to target, '+' then a DAT item name (empty = the player; func_800F5A30).
            target: item.sub === 0x20 ? str(0x4C) : (item.sub === 0x4E ? str(0x44).replace(/^\+/, '') : ''),
          };
        }

        // HUD objective-arrow targets (0x3A; func_800C6340 collects them, func_800C5580 points the arrow at the nearest active one).
        // Active while flag +0x30 is set and counter +0x34 >= +0x38, and while flag +0x3C is clear and counter +0x40 < +0x44 (1-based, 0 = no test).
        // +0x2C is an offset to the name of an item whose position the target follows ("-" = fixed).
        if (+type === 7 && item.sub === 0x3A)
        {
          const u = (o) => dv.getUint32(it + o);
          const lo = u(0x2C);
          const follow = lo && dv.getUint8(it + lo) !== 0x2D ? cstr(dv, it + lo, 32) : '';

          item.waypoint = {
            follow,
            flag: u(0x30),
            counter: u(0x34),
            atLeast: dv.getInt32(it + 0x38),
            hideFlag: u(0x3C),
            hideCounter: u(0x40),
            below: dv.getInt32(it + 0x44)
          };
        }

        if (+type === 7 && (item.sub === 0x18 || item.sub === 0x19))
        {
          // Activators (func_800AA870): offset at +0x58 (0x18) / +0x68 (0x19) -> lead byte, then "a|b|c"; "ply" = player.
          const rel = dv.getUint32(it + (item.sub === 0x18 ? 0x58 : 0x68));
          const end = it + dv.getUint32(it + 8);

          if (rel && it + rel < end && dv.getUint8(it + rel))
            item.activators = cstr(dv, it + rel + 1, end - it - rel - 1).split('|').filter(Boolean);

          // Area (func_800AA6D0): radius +0x1C; a non-zero +0x34 makes it a vertical cylinder (height ignored), else a sphere.
          item.radius = f(0x1C);
          item.cylinder = dv.getUint32(it + 0x34) !== 0;

          // Actions (func_80065980): 0x18 needs objective flag +0x28 set and counter +0x2C >= +0x30 first.
          // Blocks of 16 bytes: counter index (+0, 1-based) += amount (+4); flag index (+8, 1-based) = byte (+0xF).
          if (item.sub === 0x18)
            item.requires = { flag: dv.getUint32(it + 0x28), counter: dv.getUint32(it + 0x2C), atLeast: dv.getInt32(it + 0x30) };

          const block = (o) => ({
            counter: dv.getUint32(it + o),
            add: dv.getInt32(it + o + 4),
            flag: dv.getUint32(it + o + 8),
            value: dv.getUint8(it + o + 0xF)
          });

          const base = item.sub === 0x18 ? 0x38 : 0x48;

          item.onEnter = block(base);
          item.onExit = block(base + 0x10);
        }

        if (+type === 7)
        {
          // Every printable run in the record; names of other items among them are what the trigger refers to.
          const end = it + dv.getUint32(it + 8);

          item.strings = [];

          for (let o = it + 0x10, s = ''; o <= end; o++) {
            const c = o < end ? dv.getUint8(o) : 0;

            if (c >= 32 && c < 127)
              s += String.fromCharCode(c);
            else {
              if (s.length >= 3)
                item.strings.push(s);

              s = '';
            }
          }
        }

        items.push(item);
      }
    }

    return { items };
  }

  // The in-mission music cue table (mission overlay 0x8010B1C0): 6-byte {u16 group, u16 songId, u8 volume, u8 loadOrder} until group
  // 0xFFFF. A cue number c >= 2 plays entry c - 2 (0 stops, 1 restores the song before); DAT music zones store cue numbers. Names are
  // the song table's. Also the per-level starting song ids (0x8010B2EC, one byte per level).
  function parseMusicCues(rom)
  {
    const mission = (v) => v - 0x800A5130 + 0xA5D30;
    const be16 = (o) => (rom[o] << 8) | rom[o + 1];
    const names = new Map(parseSongTable(rom).map((s) => [s.id, s.name]));
    const cues = [];

    for (let o = mission(0x8010B1C0); be16(o) !== 0xFFFF; o += 6)
    {
      const song = be16(o + 2);

      cues.push({ cue: cues.length + 2, group: be16(o), song, name: names.get(song) ?? `song ${song}` });
    }

    return { cues, levelSongs: [...rom.subarray(mission(0x8010B2EC), mission(0x8010B2EC) + 21)] };
  }

  // Gives an item a name (path events have none) so the game can find it by name: the name goes after the record (+0x0C = its offset,
  // +8 = the new size); the record keeps its place and index, and the name map is rebuilt.
  // Rewrites an objective arrow's conditions and follow target. w: the shape parseDAT gives (0 = test unused, '' = no target).
  function arrowWrite(orig, item, w)
  {
    const enc = (s) => new TextEncoder().encode(s);
    const follow = enc(w.follow || '-');
    const name = item.name ? enc(item.name) : null;
    const tail = 0x48 + follow.length + 1;
    const nameAt = name ? Math.max(tail, 0x60) : 0;
    const rec = new Uint8Array(((name ? nameAt + name.length + 1 : tail) + 3) & ~3);

    rec.set(orig.subarray(item.offset, item.offset + 0x48));
    rec.set(follow, 0x48);

    if (name)
      rec.set(name, nameAt);

    const r = new DataView(rec.buffer);

    r.setUint32(8, rec.length);
    r.setUint32(0x0C, nameAt);
    r.setUint32(0x2C, 0x48);
    [w.flag, w.counter, w.atLeast, w.hideFlag, w.hideCounter, w.below].forEach((v, k) => r.setInt32(0x30 + k * 4, v));

    return datReplaceItem(orig, 7, item.index, rec);
  }

  // What drives an arrow's flag or counter: the units and areas in the level data and in rules. managed = rules alone, so the explorer may rewrite them.
  function arrowSources(dv, doc, flag, counter)
  {
    const units = new Set();
    const areas = new Set();

    for (const it of parseDAT(dv).items)
    {
      const d = isUnit(it) && it.name && unitDeath(dv, it);

      if (d && ((counter && (d.counter === counter || d.counter2 === counter)) || (flag && d.flag === flag)))
        units.add(it.name);

      if (flag && it.name && it.onEnter?.flag === flag)
        areas.add(it.name);
    }

    const inData = units.size + areas.size;

    for (const r of doc.rules)
      if (r.object && (r.actions ?? []).some((a) => (counter && a.do === 'counter' && a.counter === counter) || (flag && a.do === 'flag' && a.flag === flag)))
        (r.when === 'destroyed' ? units : areas).add(r.object);

    return { units: [...units], areas: [...areas], managed: !inData };
  }

  function datNameItem(orig, item, name)
  {
    // Past every path-event body field (they run to +0x5C), so a short record's tail stays zero where the game reads it.
    return recordAppendField(orig, item, 0x0C, new TextEncoder().encode(name), 0x60);
  }

  // An attack order's target (+0x4C, "-" = none) or a fly order's ('+' then a name at +0x44, "+" alone = the player). The old name is wiped, or the parser's string scan would still link to it.
  const orderSetTarget = (orig, item, name) => (item.sub === 0x20 ? recordSetName(orig, item, 0x4C, name, 0x60) : recordSetName(orig, item, 0x44, '+' + name, 0x60));

  // A unit's side (0 rebel, 1 imperial, 2 civilian): the record field its kind's spawn code passes to the game's set-side (0x800F2830, which
  // also sets the unit's side bits the kill count reads), matched against live units in six missions. Buildings and props read a u16.
  const UNIT_SIDE_FIELDS = Object.fromEntries([
    ...[0x0C, 0x12, 0x13, 0x29, 0x37, 0x43].map((s) => [s, 0xB4]),
    ...[0x0F, 0x1F, 0x47, 0x25, 0x3B, 0x3C, 0x3D, 0x50].map((s) => [s, 0xA0]),
    ...[0x0D, 0x1E, 0x28, 0x41, 0x42, 0x2A, 0x4A].map((s) => [s, 0x8C]),
    [0x0E, 0x90],
    [0x27, 0xAC],
    [0x46, 0xAC],
    ...[0x24, 0x2C, 0x48, 0x4D].map((s) => [s, 0xBC]),
    ...[0x21, 0x2F, 0x30, 0x31, 0x34, 0x35].map((s) => [s, 0xA4]),
    ...[0x2B, 0x2D, 0x2E, 0x3E, 0x40].map((s) => [s, 0xA8]),
    [0x14, 0x8A]
  ]);

  // Kinds whose handler takes the side-switch message (9, command 8). Probe droids, radar dishes, generators, buildings and the World Devastator keep their side.
  const SIDE_SWITCH_UNITS = new Set([0x0D, 0x1E, 0x28, 0x41, 0x42, 0x0F, 0x1F, 0x47, 0x24, 0x2C, 0x48, 0x4D, 0x21, 0x46, 0x25, 0x27, 0x0C, 0x12, 0x13, 0x29, 0x43, 0x2B, 0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x34, 0x35, 0x3E, 0x40, 0x3B, 0x3C, 0x3D, 0x50]);
  const unitSwitchesSide = (item) => item.type === 0 && SIDE_SWITCH_UNITS.has(item.sub);

  const unitSideField = (dv, item) => {
    const o = item.type === 0 ? UNIT_SIDE_FIELDS[item.sub] : undefined;

    return o !== undefined && o + 4 <= dv.getUint32(item.offset + 8) ? o : null;
  };

  function unitSideGet(dv, item)
  {
    const o = unitSideField(dv, item);

    return o === null ? null : (o === 0x8A ? dv.getUint16(item.offset + o) : dv.getInt32(item.offset + o));
  }

  function unitSideSet(orig, item, side)
  {
    const out = orig.slice();
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const o = unitSideField(dv, item);

    if (o === 0x8A)
      dv.setUint16(item.offset + o, side);
    else if (o !== null)
      dv.setInt32(item.offset + o, side);

    return out;
  }

  // An attack order's target category (+0x47) and the one it falls back to (+0x4B), searched on the attacker's other side: 0 the player, 1
  // ground units, 2 craft, 3 buildings and turrets, 4 all of those, 5 special targets, 6 only the named target (updateNpcEventTimer).
  const orderCategoryGet = (dv, item) => dv.getInt8(item.offset + 0x47);

  function orderCategorySet(orig, item, category)
  {
    const out = orig.slice();

    out[item.offset + 0x47] = category;
    out[item.offset + 0x4B] = category;

    return out;
  }

  // Points a name field at new text. Old text inside the record is wiped; a field can also point at another item's name, which stays.
  function recordSetName(orig, item, field, text, minAt = 0)
  {
    const out = orig.slice();
    const dv = viewOf(out);
    const rel = dv.getUint32(item.offset + field);

    if (rel && rel < dv.getUint32(item.offset + 8))
      out.fill(0, item.offset + rel, out.indexOf(0, item.offset + rel));

    return recordAppendField(out, item, field, new TextEncoder().encode(text), minAt);
  }

  // The record with data (then a 0 byte) appended at its end (or at minAt), the record-relative offset at `field` pointing at it.
  function recordAppendField(orig, item, field, data, minAt = 0) {
    const size = viewOf(orig).getUint32(item.offset + 8);
    const at = Math.max(size, minAt);
    const rec = new Uint8Array((at + data.length + 1 + 3) & ~3);

    rec.set(orig.subarray(item.offset, item.offset + size));
    rec.set(data, at);

    const r = new DataView(rec.buffer);

    r.setUint32(field, at);
    r.setUint32(8, rec.length);

    return datReplaceItem(orig, item.type, item.index, rec);
  }

  // Name lists (trigger activators, path continuations): a count byte, then "a|b|c". Only the first `count` names are live.
  function nameListGet(dv, item, field)
  {
    const o = item.offset;
    const size = dv.getUint32(o + 8);
    const rel = dv.getUint32(o + field);

    if (!rel || rel >= size)
      return [];

    let text = '';

    for (let i = rel + 1; i < size && dv.getUint8(o + i); i++)
      text += String.fromCharCode(dv.getUint8(o + i));

    return text.split('|').filter(Boolean).slice(0, dv.getUint8(o + rel));
  }

  function nameListSet(orig, item, field, names) {
    const text = new TextEncoder().encode(names.join('|'));
    const data = new Uint8Array(text.length + 1);

    data[0] = names.length;
    data.set(text, 1);

    return recordAppendField(orig, item, field, data);
  }

  // Who sets off a trigger area (type 7 sub 0x18/0x19): object names, "ply" for the player.
  const activatorField = (item) => (item.sub === 0x18 ? 0x58 : 0x68);
  const triggerSetActivators = (orig, item, names) => nameListSet(orig, item, activatorField(item), names);

  // A path's 8 next-path slots, tried in order when its craft reaches the end (resolveScriptedNameTokenList 0x800F3290). Each is 16 bytes:
  // a kind, f32 a and b, then (at +0x60 + 16k) the offset of its name list. PATH_THEN names the kinds.
  const PATH_LINK_FIELDS = Array.from({ length: 8 }, (_, k) => 0x60 + k * 16);
  const PATH_LINK_SLOTS = PATH_LINK_FIELDS;

  // repeat: fly this path again and stop looking. repeatN: fly it again until flown a + 1 times, then look on. flag: go on if flag a is b.
  // counter: go on if counter a >= b. random: go on to one of the names. go: go on. end: the unit is done. pause: hold a seconds, then go on.
  const PATH_THEN = { repeat: 0, repeatN: 1, flag: 2, counter: 3, random: 4, go: 5, end: 6, pause: 7 };
  const PATH_THEN_NAMED = new Set([PATH_THEN.flag, PATH_THEN.counter, PATH_THEN.random, PATH_THEN.go, PATH_THEN.pause]);
  const PATH_THEN_ALWAYS = new Set([PATH_THEN.random, PATH_THEN.go, PATH_THEN.pause]);

  function pathSlotsGet(dv, item)
  {
    const o = item.offset;

    return PATH_LINK_FIELDS.map((f) => ({
      kind: dv.getUint32(o + f - 12),
      a: dv.getFloat32(o + f - 8),
      b: dv.getFloat32(o + f - 4),
      names: nameListGet(dv, item, f)
    }));
  }

  // What a path's craft do at its end: rows tried in order, then otherwise ('repeat' or 'end'; null when the last row always goes on).
  // A kind the game does not know repeats the path, as does running out of slots.
  function pathThenGet(dv, item)
  {
    const rows = [];

    for (const s of pathSlotsGet(dv, item))
    {
      if (s.kind === PATH_THEN.end)
        return { rows, otherwise: 'end' };

      if (s.kind === PATH_THEN.repeat || s.kind > PATH_THEN.pause)
        return { rows, otherwise: 'repeat' };

      rows.push(s);

      if (PATH_THEN_ALWAYS.has(s.kind))
        return { rows, otherwise: null };
    }

    return { rows, otherwise: 'repeat' };
  }

  // Writes the rows (kinds repeatN to pause, at most 7 before an otherwise) and the otherwise after them; later slots repeat, never reached.
  function pathThenSet(bytes, item, { rows, otherwise })
  {
    const last = rows.at(-1);
    const closed = last && PATH_THEN_ALWAYS.has(last.kind);

    if (rows.length > (closed ? 8 : 7))
      throw new Error('A path has room for 7 choices at its end');

    const find = (b) => parseDAT(viewOf(b)).items.find((x) => x.type === item.type && x.index === item.index);
    const tail = closed ? [] : [{ kind: otherwise === 'end' ? PATH_THEN.end : PATH_THEN.repeat }];
    const slots = [...rows, ...tail];
    let out = bytes;

    for (let k = 0; k < 8; k++)
    {
      const s = slots[k] ?? { kind: PATH_THEN.repeat };
      const f = PATH_LINK_FIELDS[k];
      const now = find(out);
      const dv = viewOf(out);

      dv.setUint32(now.offset + f - 12, s.kind);
      dv.setFloat32(now.offset + f - 8, s.a ?? 0);
      dv.setFloat32(now.offset + f - 4, s.b ?? 0);

      if (PATH_THEN_NAMED.has(s.kind) && s.names?.length)
        out = nameListSet(out, now, f, s.names);
      else
        dv.setUint32(now.offset + f, 0);
    }

    return out;
  }

  // The first row that would crash the game: one that goes on to a path the level does not have (or names none), or -1. A pause naming
  // none is left out: 14 stock heavy lifters (lv_2) end that way, their events taking them out before the end.
  function pathThenBroken(dv, items, item)
  {
    const named = new Set(items.filter((x) => x.type === 3 && x.name).map((x) => x.name));
    const bad = (r) => PATH_THEN_NAMED.has(r.kind) && (r.names.some((n) => !named.has(n)) || (!r.names.length && r.kind !== PATH_THEN.pause));

    return pathThenGet(dv, item).rows.findIndex(bad);
  }

  // A path loops when its craft can fly it again: its otherwise repeats it, or a row goes on to itself (the stock loops also end their travel
  // points where they start, the two outer points copying the travel points beside the join, so the curve closes smoothly).
  function splineLoops(dv, item)
  {
    const t = pathThenGet(dv, item);

    return t.otherwise === 'repeat' || t.rows.some((r) => r.names.includes(item.name));
  }

  // Why a loop would never be taken: a row that always sends the craft elsewhere first, or null.
  function splineLoopBlocked(dv, item)
  {
    const last = pathThenGet(dv, item).rows.at(-1);

    return last && PATH_THEN_ALWAYS.has(last.kind) && !last.names.includes(item.name) ? last.names[0] : null;
  }

  // Turns a path's loop on (closes its shape, its craft fly it again when no row sends them on) or off (rows back to itself go, and the
  // craft are done at the end instead). The attack at the end is the caller's.
  function splineSetLoop(bytes, item, on)
  {
    const find = (b) => parseDAT(viewOf(b)).items.find((x) => x.type === 3 && x.index === item.index);
    const t = pathThenGet(viewOf(bytes), item);

    if (!on)
      return pathThenSet(bytes, item, { rows: t.rows.filter((r) => !r.names.includes(item.name)), otherwise: 'end' });

    if (t.otherwise === 'repeat')
      return bytes;

    if (splineLoopBlocked(viewOf(bytes), item))
      throw new Error(`${item.name} always goes on to ${splineLoopBlocked(viewOf(bytes), item)} first, so it would never loop`);

    const travel = item.points.slice(1, -1).map((p) => p.slice());
    const [a, b] = [travel[0], travel.at(-1)];

    if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-3)
      travel.push(a.slice());

    const out = splineSetPoints(bytes, item, [travel.at(-2).slice(), ...travel, travel[1].slice()]);

    return pathThenSet(out, find(out), { rows: t.rows, otherwise: 'repeat' });
  }

  // The route a path is part of: the named paths linked to it through the rows its craft can take, followed both ways.
  // Each link carries its row (cond: false when the craft always take it), and each end (a piece with no onward link) its otherwise and whether it has any path event to send its craft off.
  function splineRoute(dv, items, item)
  {
    const byName = new Map(items.filter((x) => x.type === 3 && x.name).map((x) => [x.name, x]));

    const onward = (p) => pathThenGet(dv, p).rows.flatMap((r) => r.names.map((n) => ({
      from: p,
      to: byName.get(n),
      row: r,
      cond: !PATH_THEN_ALWAYS.has(r.kind)
    })));

    const links = [...byName.values()].flatMap(onward).filter((l) => l.to);
    const pieces = new Set([item]);
    const todo = [item];

    while (todo.length)
    {
      const p = todo.pop();

      for (const l of links)
      {
        const q = l.from === p ? l.to : (l.to === p ? l.from : null);

        if (q && !pieces.has(q))
        {
          pieces.add(q);
          todo.push(q);
        }
      }
    }

    const mine = links.filter((l) => pieces.has(l.from));

    const ends = [...pieces].filter((p) => !mine.some((l) => l.from === p)).map((p) => ({
      item: p,
      events: splineEvents(dv, p).nodes.length > 0,
      otherwise: pathThenGet(dv, p).otherwise,
      broken: pathThenBroken(dv, items, p) >= 0
    }));

    return { pieces, links: mine, ends };
  }

  // Appends a piece at a path's end: named after it with its number raised (Foo_03 -> Foo_04, Foo -> Foo_02), 4 points straight on from
  // the end along the last leg, linked from the path's first free slot. The end attack moves to the new piece, which gets one in any case.
  function splineExtend(bytes, index, attack)
  {
    const find = (b) => parseDAT(viewOf(b)).items.find((x) => x.type === 3 && x.index === index);
    const it = find(bytes);
    const [a, b] = [it.points.at(-3), it.points.at(-2)];
    const m = /^(.*?)(\d+)$/.exec(it.name);
    const name = uniqueName(bytes, m ? m[1] + String(+m[2] + 1).padStart(m[2].length, '0') : it.name + '_02');
    let out = splineAttackEnd(bytes, it) ? splineSetAttackEnd(bytes, it, false) : bytes;

    out = splineNew(out, find(out), out, { name, at: b, attack, heading: Math.atan2(b[0] - a[0], b[2] - a[2]) }).bytes;

    const added = parseDAT(viewOf(out)).items.filter((x) => x.type === 3).at(-1);

    return { bytes: splineSetNext(out, find(out), name), index: added.index };
  }

  // Makes a path's craft always go on to the path `name` once no earlier row sends them elsewhere (it replaces the row that always went on),
  // or with null drops that row. Conditional rows stay.
  function splineSetNext(bytes, item, name)
  {
    const t = pathThenGet(viewOf(bytes), item);
    const last = t.rows.at(-1);
    const rows = last && PATH_THEN_ALWAYS.has(last.kind) ? t.rows.slice(0, -1) : t.rows;

    if (last?.kind === PATH_THEN.go && last.names[0] === name)
      return bytes;

    return pathThenSet(bytes, item, { rows: name === null ? rows : [...rows, { kind: PATH_THEN.go, names: [name] }], otherwise: t.otherwise ?? 'end' });
  }

  // Names an item, and moves the NPCs flying it (a path, or "+name" for a roam area), the trigger areas it sets off and the paths
  // continuing into it to the new name.
  function datRenameItem(orig, item, name)
  {
    const old = item.name;
    const now = (it) => parseDAT(viewOf(out)).items.find((x) => x.type === it.type && x.index === it.index);
    const moved = { npcs: 0, triggers: 0, links: 0 };
    let out = datNameItem(orig, item, name);

    const swapList = (it, field, key) => {
      const names = nameListGet(viewOf(out), now(it), field);

      if (!names.includes(old))
        return;

      out = nameListSet(out, now(it), field, names.map((a) => (a === old ? name : a)));
      moved[key]++;
    };

    if (!old)
      return { bytes: out, ...moved };

    for (const it of parseDAT(viewOf(out)).items) {
      const path = npcPathField(it) && npcPathGet(viewOf(out), it);

      if (path === old || path === '+' + old) {
        out = npcSetPath(out, now(it), path.replace(old, name));
        moved.npcs++;
      }

      if (isTriggerArea(it))
        swapList(it, activatorField(it), 'triggers');

      if (it.type === 3 && it.sub === 3)
        for (const f of PATH_LINK_FIELDS)
          swapList(it, f, 'links');
    }

    return { bytes: out, ...moved };
  }

  // A music region (DAT type 6 sub 0x10) playing cue on entry: flag 0x80 at +0x34 (also what preloads its songs), cue in slot 0
  // (+0x3C, played on entry) and slots 1-2 (+0x40/+0x44, what it switches to later), so a copy never falls back to another level's song.
  // A music region's song starts when the player enters its linked trigger area and ends when they leave the region, so the gap between the
  // two boxes keeps the song from flickering at the border. The game reads only position and size. Sides are -X, +X, -Z, +Z.
  const MUSIC_OUT = [-1, 1, -1, 1];
  const musicBox = (z) => [z.pos[0], z.pos[0] + z.size[0], z.pos[2], z.pos[2] + z.size[2]];
  const musicLimits = (mapW, mapH) => [0, mapW, 0, mapH];

  function musicGaps(region, trigger) {
    const t = musicBox(trigger);

    return musicBox(region).map((v, s) => (v - t[s]) * MUSIC_OUT[s]);
  }

  function musicRegionBox(region, trigger, gaps)
  {
    const [x0, x1, z0, z1] = musicBox(trigger).map((v, s) => v + gaps[s] * MUSIC_OUT[s]);

    return { pos: [x0, region.pos[1], z0], size: [x1 - x0, region.size[1], z1 - z0] };
  }

  // The usual gap of a pair: the median of the sides not stretched past the map, whose gaps mean nothing.
  function musicMargin(region, trigger, mapW, mapH)
  {
    const lim = musicLimits(mapW, mapH);
    const r = musicBox(region);
    const gaps = musicGaps(region, trigger);
    const free = gaps.filter((g, s) => (lim[s] - r[s]) * MUSIC_OUT[s] >= -0.01);
    const list = (free.length ? free : gaps).sort((a, b) => a - b);

    return list[list.length >> 1];
  }

  // Gives a new region its own trigger area, inset by margin; a side whose gap would reach the map edge goes past it, so flying along the edge can't end the song.
  function musicAddTrigger(orig, region, triggerRecord, margin, mapW, mapH)
  {
    const m = Math.min(margin, Math.min(region.size[0], region.size[2]) / 4);
    const trigger = { pos: [region.pos[0] + m, region.pos[1], region.pos[2] + m], size: [region.size[0] - 2 * m, region.size[1], region.size[2] - 2 * m] };
    const lim = musicLimits(mapW, mapH);
    const gaps = musicBox(trigger).map((v, s) => ((v + m * MUSIC_OUT[s] - lim[s]) * MUSIC_OUT[s] >= 0 ? (lim[s] - v) * MUSIC_OUT[s] + m : m));
    const box = musicRegionBox(region, trigger, gaps);
    const rec = triggerRecord.slice();
    const rv = new DataView(rec.buffer);

    trigger.pos.concat(trigger.size).forEach((v, a) => rv.setFloat32((a < 3 ? 0x10 : 0x28 - 12) + a * 4, v));

    const out = datAddItem(orig, 6, rec);
    const dv = viewOf(out);
    const zones = parseDAT(dv).items.filter((x) => x.type === 6);
    const o = zones.find((x) => x.index === region.index).offset;

    box.pos.concat(box.size).forEach((v, a) => dv.setFloat32(o + (a < 3 ? 0x10 : 0x28 - 12) + a * 4, v));
    dv.setUint32(o + 0xA4, 1);
    dv.setUint16(o + dv.getUint32(o + 0xA8) + 0xA6, zones.length - 1);

    return out;
  }

  // A music region's settings (tickCraftMountedAnimationEffect, processPendingSoundCueRequest). Cues: 0 stop, 1 keep, n >= 2 cue table entry n - 2.
  // enter plays on entering; action replaces it while the when condition holds (flag == value and/or counter >= threshold, or < -threshold when
  // negative); hold is seconds until the entry song gives way, loops its repeats (1 = no limit, 0 = random up to loopsMax), then after; leave plays on
  // leaving. Fades are seconds, old song out then new song in. uses counts leaves until the region removes itself (0 = never), reenter is the delay
  // before it responds again, restart cancels a running hold, linger keeps the action song after leaving. gate decides whether the region runs at all.
  const MUSIC_RECORD_MIN = 0xA4;

  const MUSIC_FIELDS = {
    enter: ['i', 0x3C],
    action: ['i', 0x40],
    after: ['i', 0x44],
    leave: ['i', 0x48],
    enterFadeOut: ['f', 0x50],
    enterFadeIn: ['f', 0x54],
    leaveFadeOut: ['f', 0x58],
    leaveFadeIn: ['f', 0x5C],
    hold: ['f', 0x60],
    loops: ['i', 0x64],
    loopsMax: ['i', 0x68],
    uses: ['i', 0x6C],
    reenter: ['f', 0x70],
    restart: ['i', 0x74],
    linger: ['f', 0x78],
    gateFlag: ['i', 0x84],
    gateValue: ['i', 0x88],
    gateCounter: ['i', 0x8C],
    gateAtLeast: ['i', 0x90],
    whenFlag: ['i', 0x94],
    whenValue: ['i', 0x98],
    whenCounter: ['i', 0x9C],
    whenThreshold: ['i', 0xA0]
  };

  function musicZoneEdit(orig, item, patch)
  {
    const out = orig.slice();
    const dv = viewOf(out);

    if (dv.getUint32(item.offset + 8) < MUSIC_RECORD_MIN)
      throw new Error('This region has no music settings');

    for (const [k, v] of Object.entries(patch))
    {
      const [kind, o] = MUSIC_FIELDS[k];

      if (kind === 'f')
        dv.setFloat32(item.offset + o, v);
      else
        dv.setInt32(item.offset + o, v);
    }

    // The game loads only the songs of regions with this flag set.
    dv.setUint32(item.offset + 0x34, dv.getUint32(item.offset + 0x34) | 0x80);

    return out;
  }

  // What in the level sets each mission flag and counter, as { flags, counters } maps of number -> names, for picking a condition by name.
  function musicConditionSources(dv)
  {
    const flags = new Map();
    const counters = new Map();

    const add = (map, key, name) => {
      if (key > 0 && key <= 128)
        (map.get(key) ?? map.set(key, new Set()).get(key)).add(name);
    };

    for (const it of parseDAT(dv).items)
    {
      const name = it.name || it.label;

      if (!name)
        continue;

      for (const b of [it.onEnter, it.onExit])
      {
        add(flags, b?.flag, name);
        add(counters, b?.counter, name);
      }

      add(counters, it.pathEvent?.addCounter, name);

      if (isUnit(it))
      {
        const d = unitDeath(dv, it);

        add(flags, d.flag, name);
        add(counters, d.counter, name);
        add(counters, d.counter2, name);
      }
    }

    return { flags, counters };
  }

  function musicZoneSet(orig, item, cue) {
    const out = orig.slice();
    const dv = new DataView(out.buffer);
    const o = item.offset;

    if (dv.getUint32(o + 8) < 0x4C)
      throw new Error('This zone record has no song slots');

    dv.setUint32(o + 0x34, dv.getUint32(o + 0x34) | 0x80);

    for (const s of [0x3C, 0x40, 0x44])
      dv.setUint32(o + s, cue);

    return out;
  }

  Object.assign(L, {
    datLookup, datRebuildNameMap, datAddItem, datReplaceItem, WAVE_FIELDS, waveGet, splinePoints, splineAt, splineSetPoints, splineEvents, uniqueName,
    PATH_EVENT_KEEP, PATH_ATTACK_AT, splineCopy, splineNew, splineAttackEnd, splineSetAttackEnd, levelUsedFlags, isUnit, isTriggerArea, isFlightPath,
    unitDeath, unitHasEvents, unitDeathSet, unitGate, unitGateSet, levelUsedObjectiveSlots, objectiveTargets, objectivesApply, datBlank, hmpFlat,
    datWaterGet, datWaterSet, datFlightInset, ENV_PATH, envParse, envWrite, recordInert, waveFlagFor, triggerWave, UNITS_ANY_LEVEL, UNITS_NEED_PATH,
    WINGMAN_CRAFT, wingmanCraftGet, wingmanCraftSet, MODEL_UNITS, PACKAGES_PATH, unitModelName, datAddDevastatorGuns, hmtOwnTextures, hmtRenameTextures, hmtRestoreNames, UNITS_OWN_PATH,
    UNIT_RECORD_FROM, datAddEnemy, waveSet, npcPathField, npcPathGet, npcSetPath, datRemoveIndexed, PATH_EVENT_VALUES, pathEventGet, pathEventSet,
    pathEventBlank, splineAddEvent, datRemovePathEvent, datRemovePath, TRAIN_UNITS, trainLinks, trainOf, datRemoveUnit, datAddTrain, datRemoveItem,
    datShift, DAT_TYPES, parseDAT, parseMusicCues, arrowWrite, arrowSources, datNameItem, orderSetTarget, unitSwitchesSide, unitSideGet, unitSideSet,
    orderCategoryGet, orderCategorySet, recordSetName, nameListGet, nameListSet, triggerSetActivators, PATH_LINK_FIELDS, PATH_THEN, pathSlotsGet, pathThenGet, pathThenSet, pathThenBroken, splineLoops, splineLoopBlocked,
    splineSetLoop, splineSetNext, splineRoute, splineExtend, datRenameItem, musicGaps, musicRegionBox, musicMargin, musicAddTrigger, musicZoneEdit, musicConditionSources, musicZoneSet
  });
};
