// The stock mission scripts read from the ROM as level rules.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).stock_rules = function (L)
{
  const {
    parseDAT, isUnit, unitDeath, cstr, rulesScriptWrite
  } = L;

  // The units whose deaths lead a stock level's rules (stockRules' result) to set this flag or reach this counter, or null when something else is involved.
  function scriptUnits(doc, dv, flag, counter)
  {
    const script = stockWays(doc);
    const units = parseDAT(dv).items.filter((it) => isUnit(it) && it.name).map((it) => [it.name, unitDeath(dv, it)]);
    const byFlag = (f) => units.filter(([, d]) => d.flag === f).map(([n]) => n);
    const byCounter = (c) => units.filter(([, d]) => d.counter === c || d.counter2 === c).map(([n]) => n);

    const resolve = (need, seen) => {

      if (need.other || need.not)
        return null;

      const here = need.flag ? byFlag(need.flag) : byCounter(need.counter);

      if (here.length)
        return here;

      const id = need.flag ?? need.counter;
      const mark = (need.flag ? 'f' : 'c') + id;
      const ways = (need.flag ? script.flags : script.counters).get(id);

      if (!ways || seen.has(mark))
        return null;

      const unique = [...new Set(ways.map((w) => JSON.stringify(w)))].map((w) => JSON.parse(w)).filter((w) => w.length);

      if (unique.length !== 1)
        return null;

      const out = new Set();

      for (const n of unique[0].filter((x) => !(x.not && x.flag))) {
        const got = resolve(n, new Set([...seen, mark]));

        if (!got)
          return null;

        got.forEach((x) => out.add(x));
      }

      return out.size ? [...out] : null;
    };

    return resolve(flag ? { flag } : { counter }, new Set());
  }

  // ---- Stock mission scripts as level rules, read from the modder's US v1.0 ROM (nothing derived from it is stored) ----
  // The table at 0x8010A450 holds four functions a level: init, slot 1 (unused), the friendlies-saved score and the per-frame check.
  const STOCK_TABLE = 0x8010A450;

  // The mission overlay's ROM image ends here: script variables past it are zeroed, those before it start at their ROM value.
  const STOCK_IMAGE_END = 0x8010B6D0;
  const STOCK_VARS_END = 0x8010E000;

  // Levels whose stock rules replayed the same as the stock script (stock-rules-ab.ps1), which a mod may edit: the same list as kProven in
  // src/game/mod_content/stock_rules.h (test_stock_rules.mjs checks they agree).
  const STOCK_RULES_PROVEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20];

  const STOCK_CALLS = {
    0x800C7540: 'setObjectiveBoolean', 0x800C759C: 'getObjectiveBoolean', 0x800C75EC: 'increaseObjectiveCount', 0x800C761C: 'getObjectiveCount',
    0x800C75C0: 'setObjectiveCount', 0x800C7568: 'setObjectiveBooleans', 0x800C7830: 'addBooleanCountHandleWrapper', 0x800C7864: 'addTimerHandleWrapper',
    0x800C7884: 'setHudFlagBit40AndStoreArg', 0x800C7CF8: 'playObjectiveVoiceLine1', 0x800C7D1C: 'playObjectiveVoiceLine2', 0x800C76B0: 'activateObjectiveCompleteFlag',
    0x800C7738: 'setHudEnableBit4', 0x800C776C: 'setHudEnableBit8', 0x800C7660: 'setObjectiveHiddenFlag', 0x800C7D98: 'triggerSoundCueByType',
    0x800C7390: 'dealDamagetoDatItem', 0x800C76FC: 'setObjectiveTimer', 0x800C76E0: 'getObjectiveTimer', 0x800C7648: 'getAndSetByteAtLevelStateTable',
    0x800C7D60: 'delegateToLevelStageTick', 0x800C7D7C: 'triggerNamedAssetCue', 0x800C7CEC: 'setLevelObjectTrackingScalar', 0x800C7978: 'spawnEffectOnNamedDatItem',
    0x800C7AB0: 'initAnchoredActorTowardNamedDatItem', 0x800C7D44: 'dispatchHudEffectUpdate', 0x800C77B0: 'setFriendliesSaved',
    0x800C78A0: 'calculateDatItemDistanceToPlayer', 0x800C7B60: 'getDatItemHealth', 0x800C7C28: 'getDatItemHealthPercentage', 0x800C794C: 'getScaledPlayerCraftSpeed',
    0x800C7514: 'getSceneStatePtr', 0x800C77A0: 'isLevelStateByteZero', 0x800C77D0: 'randMod'
  };

  // Reads that become checks: [check, takes a name, returns a float]. isLevelStateByteZero returns 1 while mainGameLoop's byte at 0x80137CE0 is 0, which it is after a lost life restarts the mission (1 on a fresh start).
  const STOCK_GETTERS = {
    getObjectiveBoolean: ['flag'],
    getObjectiveCount: ['counter'],
    getObjectiveTimer: ['timer', false, true],
    randMod: ['random'],
    calculateDatItemDistanceToPlayer: ['distance', true, true],
    getDatItemHealth: ['hitpoints', true],
    getDatItemHealthPercentage: ['health', true, true],
    getScaledPlayerCraftSpeed: ['speed', false, true],
    getSceneStatePtr: ['difficulty'],
    isLevelStateByteZero: ['restarted']
  };

  const NEG_OP = { '==': '!=', '!=': '==', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
  const FLIP_OP = { '==': '==', '!=': '!=', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };

  function stockRules(romBytes, level)
  {
    const toRom = (a) => a - 0x7FFFF400;
    const inRom = (a) => toRom(a) >= 0 && toRom(a) + 4 <= romBytes.length;
    const word = (a) => (inRom(a) ? ((romBytes[toRom(a)] << 24) | (romBytes[toRom(a) + 1] << 16) | (romBytes[toRom(a) + 2] << 8) | romBytes[toRom(a) + 3]) >>> 0 : 0);
    const byte = (a) => (inRom(a) ? romBytes[toRom(a)] : 0);
    const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
    const id = (fn) => 'stock_' + hex(fn);
    const empty = { rules: [], score: null, refs: { writes: [], cameras: [], voices: [], reads: [] } };

    if (romBytes.length < 0x200000 || word(STOCK_TABLE) !== 0x80101090 || level < 0 || level > 20)
      return empty;

    const f32 = (bits) => {
      const v = new DataView(new Uint32Array([bits >>> 0]).buffer).getFloat32(0, true);

      // A denormal is a small integer register reused as a float: the game reads it as 0.
      return Math.abs(v) < 1e-30 ? 0 : (Number.isInteger(v) ? v : +v.toPrecision(6));
    };

    const f64 = (a) => {
      const dv = new DataView(new ArrayBuffer(8));

      dv.setUint32(0, word(a));
      dv.setUint32(4, word(a + 4));

      return +dv.getFloat64(0).toPrecision(6);
    };

    const cstr = (a) => {
      let t = '';

      for (let k = 0; k < 64 && inRom(a + k); k++)
      {
        const c = romBytes[toRom(a + k)];

        if (!c)
          return t.length >= 2 ? t : null;

        if (c < 0x20 || c > 0x7E)
          return null;

        t += String.fromCharCode(c);
      }

      return null;
    };

    // Values: a number, an atom { atom, i | name } (flag, counter, var, timer, distance, hitpoints, health, speed, difficulty, restarted, random), a test { cmp },
    // { xor: [a, b] }, { sum: [atom, n] } or { text } for arithmetic only a raw line can hold.
    const isAtom = (v) => v && typeof v === 'object' && v.atom;
    const num = (v) => typeof v === 'number';
    const eval_ = (a, o, b) => ({ '+': a + b, '-': a - b, '*': a * b, '/': a / b, '<': a < b, '<=': a <= b, '==': a === b })[o];
    const varWidth = new Map();

    const atomText = (v) => {
      if (num(v))
        return String(v);

      if (!v || typeof v !== 'object')
        return null;

      if (v.text)
        return v.text;

      if (v.sum)
        return `${atomText(v.sum[0])} + ${v.sum[1]}`;

      if (v.expr)
        return exprText(v.expr);

      const t = {
        flag: `flag(${v.i})`,
        counter: `counter(${v.i})`,
        timer: `timer(${v.i})`,
        random: `random(${v.i})`,
        distance: `distance(${v.name})`,
        hitpoints: `hitpoints(${v.name})`,
        health: `health(${v.name})`,
        speed: 'speed()',
        difficulty: 'difficulty()',
        var: v.name
      }[v.atom];

      return t ?? null;
    };

    // Sums a condition can hold, { expr: [{ s: 1 | -1, v }] }: each term a number, a flag, a counter or a script variable.
    const termsOf = (v) => {
      if (num(v) || (isAtom(v) && ['flag', 'counter', 'var'].includes(v.atom)))
        return [{ s: 1, v }];

      if (v?.sum?.[0].atom === 'var')
        return [{ s: 1, v: v.sum[0] }, { s: 1, v: v.sum[1] }];

      return v?.expr ?? null;
    };

    const sumOf = (a, c, sign) => {
      const x = termsOf(a);
      const y = termsOf(c);

      return x && y ? { expr: [...x, ...y.map((t) => ({ s: t.s * sign, v: t.v }))] } : undefined;
    };

    // "counter(10) + counter(11) - 3"; null when it starts with a term taken away.
    const exprText = (terms) => {
      const parts = terms.map((t, k) => {
        const neg = (t.s < 0) !== (num(t.v) && t.v < 0);
        const body = num(t.v) ? String(Math.abs(t.v)) : atomText(t.v);

        return k ? `${neg ? '-' : '+'} ${body}` : (neg ? null : body);
      });

      return parts.includes(null) ? null : parts.join(' ');
    };

    const leadsWithNumber = (v) => num(v) || num(v?.expr?.[0].v);

    // A test on two values: { l, op, r }; text in rules syntax, or null when it cannot be written.
    const leafText = (c) => {
      let { l, op, r } = c;

      if (leadsWithNumber(l) && !leadsWithNumber(r))
        [l, op, r] = [r, FLIP_OP[op], l];

      if (l?.expr || r?.expr)
      {
        const lt = leadsWithNumber(l) ? null : atomText(l);
        const rt = num(r) || isAtom(r) || r?.expr ? atomText(r) : null;

        return lt === null || rt === null ? null : `${lt} ${op} ${rt}`;
      }

      if (l?.atom === 'restarted' && r === 0 && (op === '==' || op === '!='))
        return op === '==' ? 'not restarted()' : 'restarted()';

      if (l?.atom === 'flag' && r === 0 && (op === '!=' || op === '=='))
        return op === '!=' ? `flag(${l.i})` : `not flag(${l.i})`;

      if (!isAtom(l) || l.atom === 'restarted' || !(num(r) || (isAtom(r) && r.atom !== 'restarted')))
        return null;

      return `${atomText(l)} ${op} ${atomText(r)}`;
    };

    // What a test needs, for scriptUnits: { flag } / { flag, not } / { counter, atLeast }, else { other }.
    const leafNeed = (c) => {
      let { l, op, r } = c;

      if (num(l) && !num(r))
        [l, op, r] = [r, FLIP_OP[op], l];

      if (l?.atom === 'flag' && num(r))
      {
        if ((op === '!=' && r === 0) || (op === '>' && r === 0) || (op === '>=' && r === 1) || (op === '==' && r === 1))
          return { flag: l.i };

        if ((op === '==' && r === 0) || (op === '<=' && r === 0) || (op === '<' && r === 1) || (op === '!=' && r === 1))
          return { flag: l.i, not: true };
      }

      if (l?.atom === 'counter' && num(r) && (op === '>=' || op === '>' || (op === '==' && r > 0)))
        return { counter: l.i, atLeast: op === '>' ? r + 1 : r };

      // A test on the script's own variables is its once-only and stage bookkeeping, not something a unit's death decides.
      if (l?.atom === 'var' && (num(r) || r?.atom === 'var' || r?.atom === 'flag'))
        return null;

      return { other: true };
    };

    // Condition trees: { leaf }, { and: [..] }, { or: [..] }.
    const negate = (c) => (c.leaf ? { leaf: { ...c.leaf, op: NEG_OP[c.leaf.op] } } : (c.and ? { or: c.and.map(negate) } : { and: c.or.map(negate) }));
    const and = (a, b) => (a === true ? b : (b === true ? a : { and: [...(a.and ?? [a]), ...(b.and ?? [b])] }));
    const or = (a, b) => ({ or: [...(a.or ?? [a]), ...(b.or ?? [b])] });

    const condText = (c) => {
      if (c.leaf)
        return leafText(c.leaf);

      const parts = (c.and ?? c.or).map((p) => {
        const t = condText(p);

        return t === null ? null : (c.and && p.or ? `(${t})` : t);
      });

      return parts.includes(null) ? null : parts.join(c.and ? ' and ' : ' or ');
    };

    const condNeeds = (c) => (c.leaf ? [leafNeed(c.leaf)].filter(Boolean) : (c.and ? c.and.flatMap(condNeeds) : [{ other: true }]));

    // Reads of flags and counters in a condition, for the explorer's "what reads this flag".
    const condReads = (c) => {
      if (!c.leaf)
        return (c.and ?? c.or).flatMap(condReads);

      return [c.leaf.l, c.leaf.r].flatMap((v) => (v?.expr ? v.expr.map((t) => t.v) : [v])).filter((v) => v?.atom === 'flag' || v?.atom === 'counter').map((v) => ({ [v.atom]: v.i }));
    };

    // ---- One function: blocks, each with its ops and how it ends, from a symbolic walk of its MIPS ----
    const decoded = new Map();

    // Functions entered with the frame's seconds in $f12, the step the objective timers advance by: the every frame function and what it calls with $f12 untouched.
    const frameFns = new Set([word(STOCK_TABLE + level * 16 + 12)]);

    // An edge's block: its own copy when the join it leads to was copied per path, else the block at its address.
    const node = (fn, e) => e.node ?? fn.byAt.get(e.to) ?? null;

    const decode = (start) => {
      if (decoded.has(start))
        return decoded.get(start);

      const leaders = new Set([start]);
      let end = start;

      const isBranch = (i) => {
        const op = i >>> 26;

        return [4, 5, 6, 7, 0x14, 0x15, 0x16, 0x17].includes(op) || (op === 1 && [0, 1, 2, 3].includes((i >>> 16) & 31)) || (op === 0x11 && ((i >>> 21) & 31) === 8);
      };

      for (let pc = start, far = start; pc < start + 0x8000; pc += 4)
      {
        const i = word(pc);

        if (isBranch(i) || i >>> 26 === 2)
        {
          const to = i >>> 26 === 2 ? (0x80000000 | ((i & 0x03FFFFFF) << 2)) >>> 0 : pc + 4 + (((i << 16) >> 16) << 2);

          leaders.add(to);
          leaders.add(pc + 8);
          far = Math.max(far, to);
        }

        if (i === 0x03E00008 && pc >= far)
        {
          end = pc + 8;
          break;
        }
      }

      const starts = [...leaders].filter((a) => a >= start && a < end).sort((a, b) => a - b);
      const blocks = starts.map((a, k) => ({ at: a, to: starts[k + 1] ?? end, idx: k, succ: [], preds: [], ops: [], wrote: new Set() }));
      const byAt = new Map(blocks.map((b) => [b.at, b]));
      const fn = { start, blocks, byAt, loop: false, clones: [] };

      // Where a block can go, from its last branch, jump or return.
      const exitsOf = (b) => {
        for (let pc = b.at; pc < b.to; pc += 4)
        {
          const i = word(pc);

          if (i >>> 26 === 2)
            return [(0x80000000 | ((i & 0x03FFFFFF) << 2)) >>> 0];

          if (i === 0x03E00008)
            return [];

          if (isBranch(i))
            return [pc + 4 + (((i << 16) >> 16) << 2), pc + 8];
        }

        return b.to < end ? [b.to] : [];
      };

      // Blocks in reverse postorder from the entry: a tail the compiler shared by jumping back to it is a join like any other, and only an edge
      // back to a block still being walked is a loop.
      const order = [];
      const seen = new Set();

      const visit = (b) => {
        seen.add(b);

        for (const t of exitsOf(b).map((a) => byAt.get(a)))
        {
          if (t && !seen.has(t))
            visit(t);
        }

        order.push(b);
      };

      visit(blocks[0]);
      [...order.reverse(), ...blocks.filter((b) => !seen.has(b))].forEach((b, k) => (b.idx = k));
      blocks.sort((p, q) => p.idx - q.idx);

      decoded.set(start, fn);

      const exec = (b, st) => {
        let cur = st;

        const get = (k) => (k === 'r0' ? 0 : cur.get(k));

        const set = (k, v) => {
          if (k === 'r0')
            return;

          if (v === undefined)
            cur.delete(k);
          else
            cur.set(k, v);

          b.wrote.add(k);
        };

        const varAt = (a, width) => {
          if (a < STOCK_TABLE || a >= STOCK_VARS_END)
            return undefined;

          varWidth.set(a, width);

          return { atom: 'var', name: 'var_' + hex(a), at: a };
        };

        const addr = (rs, imm) => (num(get('r' + rs)) ? (get('r' + rs) + imm) >>> 0 : undefined);
        const text = (t) => ({ text: t });
        const bin = (a, o, c) => (a === undefined || c === undefined ? undefined : text(`(${atomText(a) ?? '?'} ${o} ${atomText(c) ?? '?'})`));

        const clobber = () => {
          for (const r of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 31])
            set('r' + r, undefined);

          for (let f = 0; f < 20; f++)
            set('f' + f, undefined);

          set('fcc', undefined);
        };

        const raw = (t) => b.ops.push({ raw: t });

        const call = (to, pc) => {
          const name = STOCK_CALLS[to];
          const A = [get('r4'), get('r5'), get('r6'), get('r7')];
          const fl = (v) => (num(v) ? f32(v) : v);
          const str = (v) => (num(v) ? cstr(v >>> 0) : null);
          const allKnown = (...vs) => vs.every((v) => v !== undefined && v !== null);
          const act = (a, ...vs) => (allKnown(...vs) ? b.ops.push({ action: a }) : raw(`${name}(…) at ${hex(pc)}`));
          let res;

          if (name && STOCK_GETTERS[name])
          {
            const [check, named, float] = STOCK_GETTERS[name];
            const n = named ? str(A[0]) : A[0];

            res = named ? (n ? { atom: check, name: n } : undefined) : (check === 'speed' || check === 'difficulty' || check === 'restarted' ? { atom: check } : (num(n) ? { atom: check, i: n } : undefined));
            clobber();
            set(float ? 'f0' : 'r2', res);

            return;
          }

          if (name === 'addBooleanCountHandleWrapper')
            b.ops.push({ watch: { fn: A[0] >>> 0, flag: A[1], value: A[2], counter: A[3], atLeast: get('s16'), site: pc } });
          else if (name === 'addTimerHandleWrapper')
            b.ops.push({ timer: { fn: A[0] >>> 0, after: fl(A[1]), site: pc } });
          else if (name === 'setObjectiveBoolean' && A[0]?.sum?.[0].atom === 'random' && num(A[1]))
          {
            // A flag picked at random: one draw into a variable, then the flag for each value it can take.
            const pick = 'random_' + hex(pc);
            const [{ i: n }, first] = A[0].sum;

            b.ops.push({ action: { do: 'set', variable: pick, value: `random(${n})` } });

            for (let k = 0; k < n; k++)
              b.ops.push({ action: { do: 'if', if: `${pick} == ${k}`, actions: [{ do: 'flag', flag: first + k, value: A[1] }] } });
          }
          else if (name === 'setObjectiveBoolean')
            act({ do: 'flag', flag: A[0], value: A[1] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'setObjectiveBooleans' && num(A[0]) && num(A[1]))
          {
            for (let a = A[0] >>> 0, k = 0; byte(a) && k < 128; a++, k++)
              b.ops.push({ action: { do: 'flag', flag: byte(a), value: A[1] } });
          }
          else if (name === 'increaseObjectiveCount')
            act({ do: 'counter', counter: A[0], add: A[1] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'setObjectiveCount')
            act({ do: 'counterSet', counter: A[0], value: A[1] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'playObjectiveVoiceLine1')
            act({ do: 'voice', id: A[0] }, num(A[0]) || undefined);
          else if (name === 'playObjectiveVoiceLine2')
            act(fl(A[1]) ? { do: 'voice', id: A[0], after: fl(A[1]) } : { do: 'voice', id: A[0] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'setHudFlagBit40AndStoreArg')
            act({ do: 'camera', camera: str(A[0]) }, str(A[0]));
          else if (name === 'activateObjectiveCompleteFlag')
            act({ do: 'objectiveDone', objective: A[0] }, num(A[0]) || undefined);
          else if (name === 'setHudEnableBit4' || name === 'setHudEnableBit8')
            b.ops.push({ action: { do: name === 'setHudEnableBit4' ? 'fail' : 'win' } });
          else if (name === 'setObjectiveHiddenFlag')
            act({ do: A[0] ? 'objectiveHide' : 'objectiveShow', objective: A[1] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'triggerSoundCueByType')
            act({ do: 'sound', cue: A[0] }, num(A[0]) || undefined);
          else if (name === 'dealDamagetoDatItem')
            act({ do: 'damage', unit: str(A[0]), amount: A[1] }, str(A[0]), num(A[1]) || undefined);
          else if (name === 'setObjectiveTimer')
            act({ do: 'timer', timer: A[0], seconds: fl(A[1]) }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'getAndSetByteAtLevelStateTable')
            act({ do: 'songVariable', index: A[0], value: A[1] }, num(A[0]) || undefined, num(A[1]) || undefined);
          else if (name === 'delegateToLevelStageTick' || name === 'triggerNamedAssetCue')
          {
            const byVar = name === 'delegateToLevelStageTick' && A[1]?.atom === 'var';

            act({
              do: name === 'delegateToLevelStageTick' ? 'songState' : 'songAmbient',
              name: str(A[0]),
              value: byVar ? A[1].name : A[1]
            }, str(A[0]), byVar || num(A[1]) || undefined);
          }
          else if (name === 'setLevelObjectTrackingScalar')
            act({ do: 'tracking', scale: get('f12') }, num(get('f12')) || undefined);
          else if (name === 'spawnEffectOnNamedDatItem')
            act({
              do: 'effect',
              unit: str(A[0]),
              a: fl(A[1]),
              b: A[2],
              c: fl(A[3])
            }, str(A[0]), num(A[1]) || undefined, num(A[2]) || undefined, num(A[3]) || undefined);
          else if (name === 'initAnchoredActorTowardNamedDatItem')
            act({ do: 'send', unit: str(A[0]), path: str(A[1]) }, str(A[0]), str(A[1]));
          else if (name === 'dispatchHudEffectUpdate')
            b.ops.push({ action: { do: 'stopVoices' } });
          else if (name === 'setFriendliesSaved')
            b.ops.push({ score: A[0] });
          else if (to >= 0x80100000 && to < STOCK_TABLE)
          {
            if (get('f12')?.atom === 'frametime')
              frameFns.add(to);

            b.ops.push({ call: to });
          }
          else
            raw(`${name ?? 'call ' + hex(to)}(…)`);

          clobber();
        };

        const one = (i, pc) => {
          const op = i >>> 26;
          const rs = (i >>> 21) & 31;
          const rt = (i >>> 16) & 31;
          const rd = (i >>> 11) & 31;
          const sa = (i >>> 6) & 31;
          const fn6 = i & 63;
          const imm = (i << 16) >> 16;
          const uimm = i & 0xFFFF;
          const a = get('r' + rs);
          const c = get('r' + rt);
          const cmp = (l, o, r) => (l === undefined || r === undefined ? undefined : (num(l) && num(r) ? +eval_(l, o, r) : { cmp: { l, op: o, r } }));

          if (i === 0)
            return;

          if (op === 9 || op === 8)
            return set('r' + rt, num(a) ? (a + imm) | 0 : (imm === 0 ? a : (a?.atom === 'var' || a?.atom === 'random' ? { sum: [a, imm] } : bin(a, '+', imm))));

          if (op === 0x0F)
            return set('r' + rt, (uimm << 16) | 0);

          if (op === 0x0D)
            return set('r' + rt, num(a) ? a | uimm : (uimm === 0 ? a : bin(a, '|', uimm)));

          if (op === 0x0C)
            return set('r' + rt, num(a) ? a & uimm : (uimm === 0xFF || uimm === 0xFFFF ? a : bin(a, '&', uimm)));

          if (op === 0x0E)
            return set('r' + rt, num(a) ? a ^ uimm : (a === undefined ? undefined : { xor: [a, uimm] }));

          if (op === 0x0A || op === 0x0B)
          {
            if (op === 0x0B && imm === 1 && a !== undefined)
              return set('r' + rt, a.cmp ? { cmp: { ...a.cmp, op: NEG_OP[a.cmp.op] } } : (a.xor ? cmp(a.xor[0], '==', a.xor[1]) : cmp(a, '==', 0)));

            return set('r' + rt, cmp(a, '<', imm));
          }

          if (op === 0)
          {
            if (fn6 === 0x21 || fn6 === 0x25 || fn6 === 0x20)
            {
              if (rt === 0 || rs === 0)
                return set('r' + rd, rt === 0 ? a : c);

              return set('r' + rd, num(a) && num(c) ? (fn6 === 0x25 ? a | c : (a + c) | 0) : (fn6 === 0x25 ? bin(a, '|', c) : sumOf(a, c, 1) ?? bin(a, '+', c)));
            }

            if (fn6 === 0x23 || fn6 === 0x22)
              return set('r' + rd, num(a) && num(c) ? (a - c) | 0 : sumOf(a, c, -1) ?? bin(a, '-', c));

            if (fn6 === 0x26)
              return set('r' + rd, a === undefined || c === undefined ? undefined : { xor: [a, c] });

            if (fn6 === 0x24)
              return set('r' + rd, bin(a, '&', c));

            if (fn6 === 0x2A || fn6 === 0x2B)
            {
              if (fn6 === 0x2B && rs === 0 && c !== undefined)
                return set('r' + rd, c.cmp ? c : (c.xor ? cmp(c.xor[0], '!=', c.xor[1]) : cmp(c, '!=', 0)));

              return set('r' + rd, cmp(a, '<', c));
            }

            // A shift left then an arithmetic shift right by the same amount is a cast to a narrower signed type, which leaves a game value as it is.
            if (fn6 === 0 && isAtom(c))
              return set('r' + rd, { shl: [c, sa] });

            if (fn6 === 3 && c?.shl?.[1] === sa)
              return set('r' + rd, c.shl[0]);

            if (fn6 === 0 || fn6 === 2 || fn6 === 3)
              return set('r' + rd, num(c) ? (fn6 === 0 ? c << sa : (fn6 === 2 ? c >>> sa : c >> sa)) : bin(c, fn6 === 0 ? '<<' : '>>', sa));

            if (fn6 === 9)
            {
              raw('indirect call');
              clobber();

              return;
            }

            if (fn6 === 8)
              return;
          }

          // Loads: stack slots by offset, script variables by address, floats and doubles from rodata.
          if ([0x20, 0x21, 0x23, 0x24, 0x25, 0x31, 0x35].includes(op))
          {
            const dst = op === 0x31 || op === 0x35 ? 'f' + rt : 'r' + rt;

            if (rs === 29)
              return set(dst, get('s' + imm));

            const at = addr(rs, imm);

            if (at === undefined)
              return set(dst, undefined);

            // Below the script table is ROM: float and double constants, and the overlay's rodata words (a float passed in a GPR).
            if ((op === 0x31 || op === 0x35) && at < STOCK_TABLE)
              return set(dst, op === 0x35 ? f64(at) : f32(word(at)));

            if (op === 0x23 && at >= 0x800A5130 && at < STOCK_TABLE)
              return set(dst, word(at) | 0);

            return set(dst, varAt(at, { 0x20: 1, 0x24: 1, 0x21: 2, 0x25: 2 }[op] ?? 4));
          }

          if ([0x28, 0x29, 0x2B, 0x39].includes(op))
          {
            const v = op === 0x39 ? get('f' + rt) : c;

            if (rs === 29)
              return set('s' + imm, v);

            const at = addr(rs, imm);
            const target = at === undefined ? undefined : varAt(at, { 0x28: 1, 0x29: 2 }[op] ?? 4);

            if (!target)
              return raw('store to an unknown address');

            if (v?.sum && v.sum[0].name === target.name)
              return b.ops.push({ action: { do: 'add', variable: target.name, value: v.sum[1] } });

            if (v?.countdown?.name === target.name)
              return b.ops.push({ action: { do: 'countDown', variable: target.name } });

            if (num(v) || v?.atom === 'flag' || v?.atom === 'counter' || v?.atom === 'var')
              return b.ops.push({ action: { do: 'set', variable: target.name, value: num(v) ? v : atomText(v) } });

            return raw(`set ${target.name} to ${atomText(v) ?? (v?.cmp ? 'a test' : (v?.xor ? 'an xor' : 'an unknown value'))} at ${hex(b.at)}`);
          }

          if (op === 0x11)
          {
            const fs = 'f' + rd;
            const ft = 'f' + rt;
            const fd = 'f' + sa;

            if (rs === 4)
              return set(fs, num(c) ? f32(c) : c);

            // mfc1: a GPR holds the float's bit pattern, which a call taking a float in a GPR reads back.
            if (rs === 0)
              return set('r' + rt, num(get(fs)) ? new Int32Array(new Float32Array([get(fs)]).buffer)[0] : get(fs));

            if (rs === 0x10 || rs === 0x11 || rs === 0x14)
            {
              const x = get(fs);
              const y = get(ft);
              const ops = { 0: '+', 1: '-', 2: '*', 3: '/' };

              if (fn6 === 1 && x?.atom === 'var' && y?.atom === 'frametime')
                return set(fd, { countdown: x });

              if (fn6 in ops)
                return set(fd, num(x) && num(y) ? eval_(x, ops[fn6], y) : bin(x, ops[fn6], y));

              if ([6, 0x20, 0x21, 0x24, 0x0D, 5].includes(fn6))
                return set(fd, x);

              if (fn6 === 7)
                return set(fd, num(x) ? -x : undefined);

              if (fn6 >= 0x30)
              {
                const k = fn6 & 7;
                const o = k === 2 || k === 3 ? '==' : (k === 4 || k === 5 ? '<' : (k === 6 || k === 7 ? '<=' : null));

                // A countdown is stored back to its variable before the branch reads the test (in its delay slot), so the test reads the variable.
                return set('fcc', o ? cmp(x?.countdown ?? x, o, y?.countdown ?? y) : undefined);
              }
            }
          }

          if (rt)
            set('r' + rt, undefined);
        };

        for (let pc = b.at; pc < b.to; pc += 4)
        {
          const i = word(pc);
          const op = i >>> 26;
          const rs = (i >>> 21) & 31;
          const rt = (i >>> 16) & 31;
          const likely = (op >= 0x14 && op <= 0x17) || (op === 1 && rt & 2) || (op === 0x11 && rs === 8 && rt & 2);

          if (op === 3)
          {
            one(word(pc + 4), pc + 4);
            call((0x80000000 | ((i & 0x03FFFFFF) << 2)) >>> 0, pc);
            pc += 4;
            continue;
          }

          if (op === 2)
          {
            one(word(pc + 4), pc + 4);
            b.succ.push({ to: (0x80000000 | ((i & 0x03FFFFFF) << 2)) >>> 0 });
            b.end = 'jump';

            return;
          }

          if (i === 0x03E00008)
          {
            one(word(pc + 4), pc + 4);
            b.end = 'ret';

            return;
          }

          if (isBranch(i))
          {
            const to = pc + 4 + (((i << 16) >> 16) << 2);
            const a = rs ? st.get('r' + rs) : 0;
            const c = rt ? st.get('r' + rt) : 0;
            const base = op & 3;
            let t;

            if (op === 0x11)
              t = st.get('fcc')?.cmp ? (rt & 1 ? st.get('fcc').cmp : { ...st.get('fcc').cmp, op: NEG_OP[st.get('fcc').cmp.op] }) : undefined;
            else if (op === 1)
              t = a === undefined ? undefined : { l: a, op: rt & 1 ? '>=' : '<', r: 0 };
            else if (base === 0 || base === 1)
            {
              const eq = base === 0;

              if (num(a) && num(c))
                t = (a === c) === eq;
              else if (a !== undefined && c !== undefined)
              {
                const [x, y] = c === 0 ? [a, c] : (a === 0 ? [c, a] : [a, c]);

                if (y === 0 && x.cmp)
                  t = eq ? { ...x.cmp, op: NEG_OP[x.cmp.op] } : x.cmp;
                else if (y === 0 && x.xor)
                  t = { l: x.xor[0], op: eq ? '==' : '!=', r: x.xor[1] };
                else
                  t = { l: x, op: eq ? '==' : '!=', r: y };
              }
            }
            else
              t = a === undefined ? undefined : { l: a, op: base === 2 ? '<=' : '>', r: 0 };

            // A likely branch runs its delay slot only when taken: the taken edge leaves with its own state (b.taken).
            if (!likely)
              one(word(pc + 4), pc + 4);
            else
            {
              const before = b.ops.length;

              b.taken = new Map(st);
              cur = b.taken;
              one(word(pc + 4), pc + 4);
              cur = st;
              b.takenOps = b.ops.splice(before);
            }

            // Past an equality test with a constant, a register holding the tested value holds that constant on the edge where it held.
            const [held, value] = isAtom(a) && num(c) ? [a, c] : (isAtom(c) && num(a) ? [c, a] : [null, null]);

            if (held && typeof t === 'object' && t && (base === 0 || base === 1) && op !== 1)
            {
              const pin = (state) => {
                for (const [k, v] of state)
                  if (JSON.stringify(v) === JSON.stringify(held))
                    state.set(k, value);
              };

              if (base === 0)
                pin((b.taken ??= new Map(st)));
              else
              {
                b.taken ??= new Map(st);
                pin(st);
              }
            }

            if (t === true)
              b.succ.push({ to });
            else if (t === false)
              b.succ.push({ to: pc + 8 });
            else
              b.succ.push({ to, test: t ?? null }, { to: pc + 8, test: t ? { ...t, op: NEG_OP[t.op] } : null });

            b.end = b.succ.length === 2 ? 'branch' : 'jump';

            return;
          }

          one(i, pc);
        }

        if (b.to < end)
          b.succ.push({ to: b.to });
      };

      const idom = new Map();
      const endState = new Map();

      // A likely branch whose delay slot does something (a store, a call) gets a block of its own on the taken edge, holding that and the taken state.
      const virtualize = (x) => {
        if (!x.takenOps?.length)
          return;

        const e = x.succ[0];
        const v = { at: x.at, to: x.to, idx: x.idx + 0.5, ops: x.takenOps, succ: [{ to: e.to }], preds: [], wrote: new Set(), end: 'jump' };

        e.node = v;
        idom.set(v, x);
        endState.set(v, x.taken);
        x.taken = undefined;
        fn.clones.push(v);

        return v;
      };

      for (const b of blocks)
      {
        let d = null;

        if (b.preds.length)
        {
          d = b.preds[0];

          for (const p of b.preds.slice(1))
          {
            let x = p;
            let y = d;

            while (x !== y)
            {
              if (x.idx > y.idx)
                x = idom.get(x);
              else
                y = idom.get(y);
            }

            d = x;
          }
        }
        else if (b.idx)
        {
          b.dead = true;
          continue;
        }

        idom.set(b, d);

        // At a join only values every predecessor agrees on are known.
        const edgeState = (p) => (p.taken && p.succ[0]?.to === b.at ? p.taken : endState.get(p));
        const ends = b.preds.map(edgeState);
        const entry = frameFns.has(start) ? [['r0', 0], ['f12', { atom: 'frametime' }]] : [['r0', 0]];
        const st = d ? new Map([...ends[0]].filter(([k, v]) => ends.every((e) => JSON.stringify(e.get(k)) === JSON.stringify(v)))) : new Map(entry);

        exec(b, st);

        // A block that loops to itself on a test it can work out (a count over constants) runs again, its ops repeated, until the test ends it.
        for (let n = 0; n < 256 && b.succ.length === 1 && b.succ[0].to === b.at; n++)
        {
          b.succ = [];
          exec(b, st);
        }

        // Any other edge back to a block already walked is a loop: it is cut, so its writes are still found (its rules text is one raw line).
        const back = (e) => (byAt.get(e.to)?.idx ?? Infinity) <= b.idx;

        if (b.succ.some(back))
        {
          fn.loop = true;
          b.succ = b.succ.filter((e) => !back(e)).map((e) => ({ to: e.to }));
          b.end = b.succ.length ? 'jump' : 'ret';
        }

        endState.set(b, st);

        // A join that leaves a call or a test unreadable (paths sharing one call with their own arguments) is copied per incoming path.
        const unreadable = b.preds.length > 1 && (b.ops.some((o) => o.raw || (o.timer && !num(o.timer.after))) || b.succ.some((e) => e.test === null));

        const parts = !unreadable ? [b] : b.preds.map((p) => {
          const c = { ...b, ops: [], succ: [], wrote: new Set(), preds: [p], taken: undefined, end: undefined };
          const own = new Map(edgeState(p));

          exec(c, own);
          idom.set(c, p);
          endState.set(c, own);

          for (const e of p.succ.filter((x) => node(fn, x) === b))
            e.node = c;

          return c;
        });

        if (unreadable)
        {
          b.dead = true;
          fn.clones.push(...parts);
        }

        for (const x of parts.flatMap((y) => [y, virtualize(y)]).filter(Boolean))
        {
          for (const e of x.succ)
          {
            const t = node(fn, e);

            if (t && t.idx > x.idx && !t.preds.includes(x))
              t.preds.push(x);
          }
        }
      }

      // The epilogue: blocks with no ops from which only a return is reachable. Reaching it is returning.
      const exitish = new Set();

      for (const b of [...blocks, ...fn.clones].sort((p, q) => q.idx - p.idx))
      {
        if (b.dead || b.ops.length)
          continue;

        if (b.end === 'ret' || (b.succ.length && b.succ.every((e) => exitish.has(node(fn, e)))))
          exitish.add(b);
      }

      fn.exit = exitish;
      fn.idom = idom;

      return fn;
    };

    // Immediate post-dominator of a block (the blocks every path from it passes through, nearest first), with the epilogue as the exit (null).
    const ipdom = (fn, b) => {
      fn.pd ??= new Map();

      const pdoms = (x) => {
        if (!x || fn.exit.has(x))
          return new Set();

        if (fn.pd.has(x))
          return fn.pd.get(x);

        const outs = x.succ.map((e) => node(fn, e)).map((y) => (y && !fn.exit.has(y) ? new Set([y, ...pdoms(y)]) : new Set()));
        const all = outs.length ? outs.reduce((acc, s) => new Set([...acc].filter((v) => s.has(v)))) : new Set();

        fn.pd.set(x, all);

        return all;
      };

      return [...pdoms(b)].sort((p, q) => p.idx - q.idx)[0] ?? null;
    };

    // ---- Rules out of the functions ----
    const rules = [];
    const writes = [];
    const cameras = [];
    const voices = [];
    const reads = [];
    const runRules = new Map();
    const watchRules = new Map();
    const varsRead = new Set();
    let score = null;
    let armedVar = 0;

    // ctx: { needs, rule, init (registrations here are armed from the mission's start), depth, record: false to only collect refs }
    const body = (fnAt, ctx) => {
      const fn = decode(fnAt);

      if (fn.loop)
      {
        seq(fn, fn.blocks[0], null, ctx, true);

        return [{ raw: `loop in function ${hex(fnAt)}` }];
      }

      return seq(fn, fn.blocks[0], null, ctx, true);
    };

    const record = (a, ctx) => {
      const needs = ctx.needs;

      if (a.do === 'flag' && a.value)
        writes.push({ flag: a.flag, value: a.value, needs, rule: ctx.rule });

      if (a.do === 'flag' && !a.value)
        writes.push({ flag: a.flag, value: 0, needs, rule: ctx.rule });

      if (a.do === 'counter' || a.do === 'counterSet')
        writes.push({ counter: a.counter, needs, rule: ctx.rule });

      if (a.do === 'camera')
        cameras.push({ name: a.camera, needs, rule: ctx.rule });

      if (a.do === 'voice')
        voices.push({ id: a.id, needs, rule: ctx.rule });

      if (a.do === 'set' && typeof a.value === 'string' && a.value.startsWith('var_'))
        varsRead.add(a.value);
    };

    const runRule = (fnAt, ctx) => {
      const key = id(fnAt);

      if (!runRules.has(key))
      {
        const r = { when: 'run', name: key, id: key, stock: true, actions: [] };

        runRules.set(key, r);
        r.actions = body(fnAt, { needs: ctx.needs, rule: r, init: false, depth: (ctx.depth ?? 0) + 1 });
        rules.push(r);
      }
      else if ((ctx.depth ?? 0) < 8 && ctx.record !== false)
        body(fnAt, { needs: ctx.needs, rule: runRules.get(key), init: false, depth: (ctx.depth ?? 0) + 1, record: false });

      return key;
    };

    const watchRule = (w, ctx, armedFromStart) => {
      const key = id(w.site);
      const trigger = [w.flag && w.value ? { flag: w.flag } : null, w.counter ? { counter: w.counter, atLeast: w.atLeast } : null].filter(Boolean);
      const header = {};

      if (w.flag && !w.counter && w.value === 1)
        Object.assign(header, { when: 'flagIs', value: w.flag });
      else if (w.counter && !w.flag && num(w.atLeast))
        Object.assign(header, { when: 'counterAtLeast', value: w.counter, count: w.atLeast });
      else
        Object.assign(header, {
          when: 'true',
          if: [w.flag ? `flag(${w.flag}) == ${w.value}` : null, w.counter ? `counter(${w.counter}) >= ${w.atLeast}` : null].filter(Boolean).join(' and ')
        });

      const armed = armedFromStart ? null : `armed_${hex(w.site)}`;

      if (!watchRules.has(key))
      {
        const r = { ...header, id: key, stock: true, actions: [] };

        if (armed)
          r.if = header.when === 'true' ? `${r.if} and ${armed}` : armed;

        watchRules.set(key, r);
        r.actions = body(w.fn, { needs: [...ctx.needs, ...trigger], rule: r, init: false, depth: (ctx.depth ?? 0) + 1 });
        rules.push(r);
      }
      else if ((ctx.depth ?? 0) < 8 && ctx.record !== false)
        body(w.fn, { needs: [...ctx.needs, ...trigger], rule: watchRules.get(key), init: false, depth: (ctx.depth ?? 0) + 1, record: false });

      return armed;
    };

    // The ops of one block, in order.
    const ops = (fn, b, ctx, top) => {
      const out = [];

      for (const o of b.ops)
      {
        if (o.action)
        {
          out.push(o.action);

          if (ctx.record !== false)
            record(o.action, ctx);
        }
        else if (o.raw)
          out.push({ raw: o.raw });
        else if (o.score !== undefined)
          score = atomText(o.score) ?? (num(o.score) ? String(o.score) : null);
        else if (o.watch)
        {
          if (!num(o.watch.fn) || !(num(o.watch.flag) || o.watch.flag === undefined) || !(num(o.watch.counter) || o.watch.counter === undefined))
            out.push({ raw: 'a watch with unknown arguments' });
          else
          {
            const armed = watchRule(o.watch, ctx, ctx.init && top);

            if (armed)
              out.push({ do: 'set', variable: armed, value: 1 });
          }
        }
        else if (o.timer)
          out.push(num(o.timer.after) ? { do: 'run', name: runRule(o.timer.fn, ctx), after: o.timer.after } : { raw: 'a timer with an unknown delay' });
        else if (o.call)
        {
          // A call with no early return is inlined; one that returns early becomes a named rule it runs.
          const inner = (ctx.depth ?? 0) < 8 ? body(o.call, { ...ctx, depth: (ctx.depth ?? 0) + 1, record: false }) : null;
          const stops = (list) => list.some((a) => a.do === 'stop' || (a.do === 'if' && stops(a.actions)));

          if (inner && !stops(inner))
            out.push(...body(o.call, { ...ctx, depth: (ctx.depth ?? 0) + 1 }));
          else
            out.push({ do: 'run', name: runRule(o.call, ctx) });
        }
      }

      return out;
    };

    // Blocks from b until stop (a join, or null for the function's end) as actions: a branch becomes "if" blocks, a return before the end becomes "stop".
    const seq = (fn, b, stop, ctx, tail, depth = 0) => {
      const out = [];
      const top = depth === 0 && !ctx.guarded;

      while (b && b !== stop && !fn.exit.has(b))
      {
        out.push(...ops(fn, b, ctx, top));

        if (b.end !== 'branch')
        {
          const next = b.end === 'ret' || !b.succ.length ? null : node(fn, b.succ[0]);

          b = next;
          continue;
        }

        // Arms with their conditions; a test-only block that leads to the other arm folds into an and / or.
        let arms = b.succ.map((e) => ({ to: node(fn, e), cond: e.test ? { leaf: e.test } : null }));

        if (arms.some((a) => !a.cond))
        {
          out.push({ raw: `a test this cannot read at ${hex(b.at)}` });
          b = arms[1].to;
          continue;
        }

        for (let merged = true; merged;)
        {
          merged = false;

          for (const k of [0, 1])
          {
            const x = arms[k].to;
            const o = arms[1 - k];

            if (!x || x.ops.length || x.end !== 'branch' || fn.exit.has(x) || !x.succ.every((e) => e.test))
              continue;

            const xs = x.succ.map((e) => ({ to: node(fn, e), cond: { leaf: e.test } }));
            const toO = xs.find((e) => e.to === o.to);
            const other = xs.find((e) => e.to !== o.to);

            if (!toO || !other)
              continue;

            arms = [{ to: other.to, cond: and(arms[k].cond, other.cond) }, { to: o.to, cond: or(o.cond, and(arms[k].cond, toO.cond)) }];
            merged = true;
            break;
          }
        }

        const join = ipdom(fn, b);
        const live = arms.filter((a) => a.to !== join && !(a.to === null && join === null) && !(fn.exit.has(a.to) && join === null));
        const exits = (a) => a.to === null || fn.exit.has(a.to);

        if (depth >= 15)
        {
          out.push({ raw: `tests nested deeper than 16 at ${hex(b.at)}` });
          b = join;
          continue;
        }

        const arm = (a, last) => {
          const inner = exits(a) ? [] : seq(fn, a.to, join, { ...ctx, needs: [...ctx.needs, ...condNeeds(a.cond)] }, last, depth + 1);

          if (join === null && !last)
            inner.push({ do: 'stop' });

          const cond = condText(a.cond);

          reads.push(...condReads(a.cond).map((r) => ({ ...r, rule: ctx.rule })));

          return cond === null ? [
            { raw: `a test this cannot write at ${hex(b.at)}` },
            ...inner
          ] : (inner.length ? [{ do: 'if', if: cond, actions: inner }] : []);
        };

        if (live.length === 1)
        {
          // One arm skips to the join (or returns): a plain "if".
          out.push(...arm(live[0], join === null ? tail : false));
        }
        else if (live.length === 2 && join === null)
        {
          // Both arms run to the end (an early return): the first in the code is guarded and ends in stop, the other runs after it unguarded.
          const [first, second] = [...live].sort((p, q) => p.to.idx - q.to.idx);

          out.push(...arm(first, false));
          out.push(...seq(fn, second.to, null, { ...ctx, guarded: true }, tail, depth));
          b = null;
          continue;
        }
        else if (live.length === 2)
        {
          // An if / else: the arm that writes nothing the test reads goes first, so the second test sees the same values.
          const written = (a) => new Set(seq(fn, a.to, join, { ...ctx, record: false }, false, depth + 1).flatMap(function flat(x) {
            return x.do === 'if' ? x.actions.flatMap(flat) : [x.do === 'flag' ? `flag(${x.flag})` : (x.do === 'counter' || x.do === 'counterSet' ? `counter(${x.counter})` : (x.do === 'set' || x.do === 'add' || x.do === 'countDown' ? x.variable : ''))];
          }));

          const testReads = (c) => (c.leaf ? [c.leaf.l, c.leaf.r].map(atomText) : (c.and ?? c.or).flatMap(testReads));
          const clash = (a, c) => testReads(c).some((t) => written(a).has(t));
          const order = clash(live[0], live[1].cond) ? [live[1], live[0]] : live;

          if (clash(order[0], order[1].cond))
            out.push({ raw: `an if / else whose first arm changes its own test at ${hex(b.at)}` });

          out.push(...arm(order[0], false), ...arm(order[1], false));
        }

        b = join;
      }

      if ((!b || fn.exit.has(b)) && stop !== null && !tail)
        out.push({ do: 'stop' });

      return out;
    };

    const slot = (k) => word(STOCK_TABLE + level * 16 + k * 4);
    const start = { when: 'start', id: id(slot(0)), stock: true, actions: [] };

    rules.push(start);
    start.actions = body(slot(0), { needs: [], rule: start, init: true });

    const frame = { when: 'frame', id: id(slot(3)), stock: true, actions: [] };

    rules.push(frame);
    frame.actions = body(slot(3), { needs: [], rule: frame, init: false });
    body(slot(2), { needs: [], rule: null, init: false, record: false });

    // Script variables in the overlay's ROM image start at their ROM value.
    const inits = [...varWidth].filter(([a]) => a < STOCK_IMAGE_END).map(([a, w]) => [
      a,
      w === 1 ? byte(a) : (w === 2 ? (word(a) >>> 16) << 16 >> 16 : word(a) | 0)
    ]).filter(([, v]) => v);

    start.actions.unshift(...inits.map(([a, v]) => ({ do: 'set', variable: 'var_' + hex(a), value: v })));

    const ordered = [start, frame, ...rules.filter((r) => r !== start && r !== frame)];
    const doc = { rules: ordered, score: score === null ? null : `friendlies saved = ${score}`, refs: { writes, cameras, voices, reads } };
    const names = stockVariableNames(rulesScriptWrite({ rules: ordered }));

    // Every string in the rules (actions, tests, variable names) and the score, with the script's variables under their names.
    const rename = (o) => {
      for (const [k, v] of Object.entries(o))
      {
        if (typeof v === 'string')
          o[k] = v.replace(STOCK_VARIABLE, (m) => names.get(m) ?? m);
        else if (Array.isArray(v) && k === 'actions')
          v.forEach(rename);
      }
    };

    ordered.forEach(rename);
    doc.score &&= doc.score.replace(STOCK_VARIABLE, (m) => names.get(m) ?? m);

    return doc;
  }

  const STOCK_VARIABLE = /\b(?:var|random)_[0-9a-f]{8}\b/g;

  // Names for a stock script's variables, from the rules text: by what they count or hold, a once-only guard by the first thing it guards, else
  // value_1, value_2. The game's reader (stock_rules.h) names them the same way.
  function stockVariableNames(text)
  {
    const lines = text.split('\n');
    const indent = (l) => l.length - l.trimStart().length;
    const used = new Map();
    const names = new Map();

    const guarded = (v) => {
      const at = lines.findIndex((l) => l.trimStart().startsWith('if ') && l.includes(`${v} == 0`));

      if (at < 0)
        return null;

      const block = [];

      for (let i = at + 1; i < lines.length && indent(lines[i]) > indent(lines[at]); i++)
        block.push(lines[i]);

      if (!block.some((l) => l.trim() === `set ${v} 1`))
        return null;

      // The most telling action it guards: an ending, then a voice line, a camera cut, an objective, the music, a flag, a counter, a sound, a timer.
      const said = block.map((l) => l.trim().split(' '));

      const kinds = [
        ['win', () => 'mission_over'],
        ['fail', () => 'mission_over'],
        ['voice', (w) => `voice_${w[1]}_played`],
        ['camera', (w) => `${w[1].toLowerCase()}_shown`],
        ['complete', (w) => `objective_${w[2]}_done`],
        ['song', () => 'music_set'],
        ['flag', (w) => `flag_${w[1]}_set`],
        ['counter', (w) => `counter_${w[1]}_added`],
        ['sound', (w) => `sound_${w[1]}_played`],
        ['timer', (w) => `timer_${w[1]}_set`]
      ];

      for (const [word, name] of kinds)
      {
        const w = said.find((x) => x[0] === word);

        if (w)
          return name(w);
      }

      return 'done';
    };

    for (const v of new Set(text.match(STOCK_VARIABLE) ?? []))
    {
      let base = 'value';

      if (lines.some((l) => l.trim() === `count_down ${v}`))
        base = 'countdown';
      else if (lines.some((l) => l.trim().startsWith('song state ') && l.trim().endsWith(` ${v}`)))
        base = 'music_state';
      else if (v.startsWith('random_'))
        base = 'random_pick';
      else
        base = guarded(v) ?? 'value';

      const n = (used.get(base) ?? 0) + 1;

      used.set(base, n);
      names.set(v, base === 'value' ? `value_${n}` : (n > 1 ? `${base}_${n}` : base));
    }

    return names;
  }

  // The stock rules' reads and writes by flag and counter, from stockRules' refs: what sets each, what reads it, the cutscene cameras and the voice lines.
  function stockRefs(doc)
  {
    const add = (map, k, r) => map.has(k) ? map.get(k).includes(r) || map.get(k).push(r) : map.set(k, [r]);
    const out = { flagSets: new Map(), flagReads: new Map(), counterAdds: new Map(), counterReads: new Map(), cameras: [], voices: new Map() };
    const refs = doc?.refs ?? { writes: [], cameras: [], voices: [], reads: [] };

    for (const w of refs.writes)
    {
      if (w.flag && w.rule)
        add(out.flagSets, w.flag, w.rule);

      if (w.counter && w.rule)
        add(out.counterAdds, w.counter, w.rule);
    }

    for (const r of refs.reads)
    {
      if (r.flag && r.rule)
        add(out.flagReads, r.flag, r.rule);

      if (r.counter && r.rule)
        add(out.counterReads, r.counter, r.rule);
    }

    for (const r of doc?.rules ?? [])
    {
      if (r.when === 'flagIs')
        add(out.flagReads, r.value, r);

      if (r.when === 'counterAtLeast')
        add(out.counterReads, r.value, r);
    }

    out.cameras = refs.cameras.filter((c) => c.rule).map((c) => ({ name: c.name, rule: c.rule, needs: c.needs }));

    for (const v of refs.voices)
    {
      for (const n of v.needs)
      {
        const k = n.flag && !n.not ? 'b' + n.flag : (n.counter ? 'c' + n.counter : null);

        if (k)
          out.voices.has(k) ? out.voices.get(k).includes(v.id) || out.voices.get(k).push(v.id) : out.voices.set(k, [v.id]);
      }
    }

    return out;
  }

  // What has to be true when the stock rules set each flag or add to each counter, as lists of ways, each a list of needs (scriptUnits' input).
  function stockWays(doc)
  {
    const flags = new Map();
    const counters = new Map();
    const put = (map, k, needs) => (map.get(k) ?? map.set(k, []).get(k)).push(needs);

    for (const w of doc?.refs?.writes ?? [])
    {
      if (w.flag && w.value)
        put(flags, w.flag, w.needs.filter((n) => n.flag !== w.flag));

      if (w.counter)
        put(counters, w.counter, w.needs);
    }

    return { flags, counters };
  }

  Object.assign(L, {
    scriptUnits, STOCK_RULES_PROVEN, stockRules, stockRefs, stockWays
  });
};
