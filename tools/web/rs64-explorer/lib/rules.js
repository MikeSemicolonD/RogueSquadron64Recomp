// Level rules: the rules.txt script and the older rules.json, with their checker and completions.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).rules = function (L)
{
  // ---- Level rules: a mod's assets/level/<folder>/rules.txt, or an older rules.json (see src/game/mod_content/level_rules.h) ----
  // on: what the "when" attaches to (area = area trigger, path = path event, unit = destroyable unit, level = Level settings).
  const RULE_WHENS = [
    { when: 'enter', on: 'area', label: 'Something enters this area' },
    { when: 'leave', on: 'area', label: 'Something leaves this area' },
    { when: 'pathPoint', on: 'path', label: 'An NPC passes this point' },
    { when: 'destroyed', on: 'unit', label: 'This unit is destroyed' },
    { when: 'healthBelow', on: 'unit', label: 'Health drops below', params: [{ key: 'value', picker: 'number', label: '%' }] },
    { when: 'start', on: 'level', label: 'The mission starts' },
    { when: 'after', on: 'level', label: 'Seconds after the start', params: [{ key: 'seconds', picker: 'seconds' }] },
    { when: 'objectiveDone', on: 'level', label: 'An objective is completed', objectives: true, params: [{ key: 'value', picker: 'objective' }] },
    { when: 'objectiveFailed', on: 'level', label: 'An objective fails', objectives: true, params: [{ key: 'value', picker: 'objective' }] },
    { when: 'true', on: 'level', label: 'Conditions become true' },
    { when: 'frame', on: 'level', label: 'Every frame (advanced)' },
    { when: 'run', on: 'level', label: 'Another rule runs it', params: [{ key: 'name', picker: 'text' }] },
    { when: 'flagIs', on: 'level', label: 'Flag is set (advanced)', params: [{ key: 'value', picker: 'flag' }] },
    {
      when: 'counterAtLeast',
      on: 'level',
      label: 'Counter reaches (advanced)',
      params: [{ key: 'value', picker: 'flag' }, { key: 'count', picker: 'number' }]
    },
  ];

  // Object pickers name level objects; the rest are values. objectives: only on mod levels with their own objectives.
  const RULE_ACTIONS = [
    { do: 'voice', label: 'Play voice line', params: [{ key: 'id', picker: 'voice' }] },
    { do: 'recording', label: 'Play recording', params: [{ key: 'file', picker: 'recording' }] },
    { do: 'message', label: 'Show message', params: [{ key: 'text', picker: 'text' }, { key: 'seconds', picker: 'seconds' }] },
    {
      do: 'spawn',
      label: 'Spawn',
      params: [{ key: 'kind', picker: 'enemyKind' }, { key: 'count', picker: 'number' }, { key: 'path', picker: 'path' }, { key: 'side', picker: 'unitSide' }]
    },
    { do: 'music', label: 'Play music', params: [{ key: 'song', picker: 'song' }] },
    { do: 'camera', label: 'Cut to camera', params: [{ key: 'camera', picker: 'camera' }] },
    { do: 'destroy', label: 'Destroy unit', params: [{ key: 'unit', picker: 'unit' }] },
    { do: 'objectiveDone', label: 'Complete objective', objectives: true, params: [{ key: 'objective', picker: 'objective' }] },
    { do: 'objectiveFail', label: 'Fail objective', objectives: true, params: [{ key: 'objective', picker: 'objective' }] },
    { do: 'win', label: 'Win the mission' },
    { do: 'fail', label: 'Fail the mission' },
    { do: 'wait', label: 'Wait', params: [{ key: 'seconds', picker: 'seconds' }] },
    { do: 'set', label: 'Set variable', params: [{ key: 'variable', picker: 'variable' }, { key: 'value', picker: 'number' }] },
    { do: 'add', label: 'Add to variable', params: [{ key: 'variable', picker: 'variable' }, { key: 'value', picker: 'number' }] },
    { do: 'countDown', label: 'Count variable down by the frame time', params: [{ key: 'variable', picker: 'variable' }] },
    { do: 'flag', label: 'Set flag (advanced)', params: [{ key: 'flag', picker: 'flag' }, { key: 'value', picker: 'number' }] },
    { do: 'counter', label: 'Add to counter (advanced)', params: [{ key: 'counter', picker: 'flag' }, { key: 'add', picker: 'number' }] },
    { do: 'counterSet', label: 'Set counter (advanced)', params: [{ key: 'counter', picker: 'flag' }, { key: 'value', picker: 'number' }] },
    { do: 'stopVoices', label: 'Stop voice lines' },
    { do: 'objectiveShow', label: 'Show objective line', params: [{ key: 'objective', picker: 'number' }] },
    { do: 'objectiveHide', label: 'Hide objective line', params: [{ key: 'objective', picker: 'number' }] },
    { do: 'sound', label: 'Play sound cue', params: [{ key: 'cue', picker: 'number' }] },
    { do: 'damage', label: 'Damage unit', params: [{ key: 'unit', picker: 'unit' }, { key: 'amount', picker: 'number' }] },
    { do: 'send', label: 'Send unit along path', params: [{ key: 'unit', picker: 'unit' }, { key: 'path', picker: 'path' }] },
    { do: 'side', label: 'Switch unit side', params: [{ key: 'unit', picker: 'unit', sideSwitch: true }, { key: 'side', picker: 'unitSide' }] },
    { do: 'timer', label: 'Set mission timer (advanced)', params: [{ key: 'timer', picker: 'number' }, { key: 'seconds', picker: 'seconds' }] },
    { do: 'songVariable', label: 'Set song variable (advanced)', params: [{ key: 'index', picker: 'number' }, { key: 'value', picker: 'number' }] },
    { do: 'songState', label: 'Set music state (advanced)', params: [{ key: 'name', picker: 'text' }, { key: 'value', picker: 'number' }] },
    { do: 'songAmbient', label: 'Set music ambience (advanced)', params: [{ key: 'name', picker: 'text' }, { key: 'value', picker: 'number' }] },
    { do: 'tracking', label: 'Set tracking scale (advanced)', params: [{ key: 'scale', picker: 'number' }] },
    {
      do: 'effect',
      label: 'Effect on unit (advanced)',
      params: [{ key: 'unit', picker: 'unit' }, { key: 'a', picker: 'number' }, { key: 'b', picker: 'number' }, { key: 'c', picker: 'number' }]
    },
    { do: 'run', label: 'Run named rule', params: [{ key: 'name', picker: 'text' }, { key: 'after', picker: 'seconds' }] },
    { do: 'stop', label: 'Stop this rule' },
  ];

  const RULE_OBJECT_PICKERS = new Set(['area', 'path', 'unit', 'camera']);

  const RULE_PICKERS = new Set([
    ...RULE_OBJECT_PICKERS,
    'pathPoint',
    'song',
    'enemyKind',
    'unitSide',
    'objective',
    'voice',
    'recording',
    'text',
    'number',
    'seconds',
    'flag',
    'variable'
  ]);

  // A native mod's mods/<id>/rules_ext.json: the actions it registers with add_rule_action and the custom whens it fires; unknown pickers become text.
  function rulesExtParse(text, mod)
  {
    let doc;

    try {
      doc = JSON.parse(text || '{}');
    } catch {
      return [];
    }

    const params = (ps) => (Array.isArray(ps) ? ps : []).filter((p) => p?.key).map((p) => ({
      key: String(p.key),
      picker: RULE_PICKERS.has(p.picker) ? p.picker : 'text'
    }));

    const entry = (kind, name, e) => ({ kind, name: String(name), label: String(e.label || name), mod, params: params(e.params) });

    return [
      ...(Array.isArray(doc.actions) ? doc.actions : []).filter((e) => e?.do).map((e) => entry('action', e.do, e)),
      ...(Array.isArray(doc.events) ? doc.events : []).filter((e) => e?.custom).map((e) => entry('event', e.custom, e)),
      ...(Array.isArray(doc.conditions) ? doc.conditions : []).filter((e) => e?.check).map((e) => entry('condition', e.check, e))
    ];
  }

  // The game's own craft actions and special-button events (hangar_ships.cpp), in the rules_ext.json form: a ship's rules use them, and
  // a level's can too.
  const CRAFT_RULE_EXT = rulesExtParse(JSON.stringify({
    actions: [
      { do: 'craft.speed', label: 'Craft speed (times)', params: [{ key: 'times', picker: 'number' }] },
      { do: 'craft.guns', label: 'Craft guns on (1) or off (0)', params: [{ key: 'on', picker: 'number' }] },
      { do: 'craft.animation', label: 'Craft special animation at (0-1, -1 = the special\'s own)', params: [{ key: 'at', picker: 'number' }] },
      { do: 'craft.ready', label: 'End the special and its cooldown' },
    ],
    events: [
      { custom: 'special_engaged', label: 'The special button engages' },
      { custom: 'special_released', label: 'The special releases' },
      { custom: 'special_ready', label: 'The special is ready again' },
      { custom: 'fire_locked', label: 'Fire pressed with the guns locked' },
    ],
  }), 'game');

  const RULES_PATH = (folder) => 'mod/assets/level/' + folder + '/rules.txt';
  const RULES_JSON_PATH = (folder) => 'mod/assets/level/' + folder + '/rules.json';

  function rulesParse(text) {
    try {
      const doc = JSON.parse(text || '{}');

      return { version: 1, rules: Array.isArray(doc.rules) ? doc.rules : [] };
    } catch {
      return { version: 1, rules: [] };
    }
  }

  const rulesWrite = (doc) => JSON.stringify({ version: 1, rules: doc.rules }, null, 1) + '\n';

  // The level objects a rule names: its object (the when's), a named activator, and object-picker action params.
  // ext: rulesExtParse entries, so a mod action's object parameters count too.
  function ruleRefs(rule, ext = [])
  {
    const out = [];
    const w = RULE_WHENS.find((x) => x.when === rule.when);

    if (w && w.on !== 'level' && rule.object)
      out.push({ field: 'object', name: rule.object });

    if (rule.who && rule.who !== 'player')
      out.push({ field: 'who', name: rule.who });

    for (const a of condScan(rule.if ?? '').atoms)
      if (a.kind)
        out.push({ field: 'if', name: a.name });

    // An "if" action's condition and body are walked too; field paths run through the body (actions.2.actions.0.unit).
    const walk = (actions, path) => actions.forEach((a, k) => {
      const at = `${path}.${k}`;
      const params = RULE_ACTIONS.find((x) => x.do === a.do)?.params ?? ext.find((e) => e.kind === 'action' && e.name === a.do)?.params ?? [];

      for (const p of params)
        if (RULE_OBJECT_PICKERS.has(p.picker) && a[p.key])
          out.push({ field: `${at}.${p.key}`, name: a[p.key] });

      if (a.do === 'if')
      {
        for (const c of condScan(a.if ?? '').atoms)
          if (c.kind)
            out.push({ field: `${at}.if`, name: c.name });

        walk(a.actions ?? [], `${at}.actions`);
      }
    });

    walk(rule.actions ?? [], 'actions');

    return out;
  }

  function rulesRename(doc, from, to, ext) {
    let n = 0;

    for (const r of doc.rules) {
      for (const ref of ruleRefs(r, ext)) {
        if (ref.name !== from)
          continue;

        const path = ref.field.split('.');
        const head = path[0];

        if (head === 'actions')
        {
          const key = path.at(-1);
          const a = path.slice(0, -1).reduce((x, p) => x[p], r);

          a[key] = key === 'if' ? condRename(a.if, from, to) : to;
        }
        else if (head === 'if')
          r.if = condRename(r.if, from, to);
        else
          r[head] = to;

        n++;
      }
    }

    return n;
  }

  function rulesBroken(doc, items, ext)
  {
    const names = new Set(items.map((it) => it.name).filter(Boolean));
    const out = [];

    doc.rules.forEach((r, i) => ruleRefs(r, ext).forEach((ref) => names.has(ref.name) || out.push({ rule: i, field: ref.field, name: ref.name })));

    return out;
  }

  // ---- Level rules script: rules.txt, read by parseScript in src/game/mod_content/level_rules.h. tests/level_rules_script_cases.json keeps
  // the two parsers in step. The explorer's reader is lenient (half-made rules and unreadable text survive a save); rulesScriptCheck marks
  // what the game would drop. ----
  const COND_CHECKS = {
    destroyed: { kind: 'unit' },
    entered: { kind: 'area' },
    health: { kind: 'unit', needsOp: true },
    objective_done: { hi: 4, objectives: true },
    objective_failed: { hi: 4, objectives: true },
    flag: { hi: 128 },
    counter: { hi: 128, needsOp: true },

    // Added with stock mission scripts (fresh): without their "(" these words stay variable names. empty: nothing goes inside "()".
    timer: { lo: 0, hi: 7, needsOp: true, fresh: true },
    distance: { kind: 'unit', needsOp: true, fresh: true },
    hitpoints: { kind: 'unit', needsOp: true, fresh: true },
    random: { hi: 32767, needsOp: true, fresh: true },
    speed: { empty: true, needsOp: true, fresh: true },
    difficulty: { empty: true, needsOp: true, fresh: true },
    restarted: { empty: true, fresh: true }
  };

  const COND_RESERVED = ['and', 'or', 'not', 'true', 'false'];
  const COND_WORDS = [...Object.keys(COND_CHECKS).map((w) => w + '('), 'time', ...COND_RESERVED];
  const KIND_WORDS = { area: 'an area', path: 'a path point', unit: 'a unit', camera: 'a camera' };
  const RULE_OBJECT_KIND = { enter: 'area', leave: 'area', pathPoint: 'path', destroyed: 'unit', healthBelow: 'unit' };
  const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

  // A condition's checks with their offsets, and its first error ({ from, to, reason }) or null. Mirrors CondParser.
  function condScan(text)
  {
    let pos = 0;
    let checks = 0;
    let error = null;
    const atoms = [];

    const fail = (from, to, reason) => {
      error ??= { from, to: Math.max(to, from + 1), reason };
    };

    const skip = () => {
      while (text[pos] === ' ' || text[pos] === '\t')
        pos++;
    };

    const peekWord = () => {
      skip();

      return /^[A-Za-z0-9_]*/.exec(text.slice(pos))[0];
    };

    const takeWord = (w) => {
      if (peekWord() !== w)
        return false;

      pos += w.length;

      return true;
    };

    const takeChar = (c) => {
      skip();

      if (text[pos] !== c)
        return false;

      pos++;

      return true;
    };

    const taken = (re) => {
      skip();

      const m = re.exec(text.slice(pos));

      if (m)
        pos += m[0].length;

      return !!m;
    };

    const test = () => {
      const w = peekWord();
      const at = pos;

      if (!w || /^[0-9]/.test(w))
        return fail(at, at + w.length, pos < text.length ? `expected a check at "${text.slice(pos, pos + 24)}"` : 'the condition ends too soon');

      if (COND_RESERVED.includes(w))
        return fail(at, at + w.length, `"${w}" is not a check`);

      pos += w.length;

      if (++checks > 64)
        return fail(at, pos, 'more than 64 checks');

      const end = pos;

      skip();

      // Any other word followed by "(" is a check a native mod adds (add_rule_condition); its argument may be empty.
      const known = COND_CHECKS[w] && !(COND_CHECKS[w].fresh && text[pos] !== '(') ? COND_CHECKS[w] : null;
      const modCheck = w !== 'time' && !COND_CHECKS[w] && text[pos] === '(';
      const spec = modCheck ? { mod: true } : known;
      const atom = { check: modCheck ? 'mod' : (w === 'time' || spec ? w : 'variable'), word: { from: at, to: end }, from: at, to: end };

      if (atom.check === 'variable')
        atom.name = w;
      else if (spec)
      {
        if (!takeChar('('))
          return fail(at, pos, 'expected "(" after the check');

        let close = pos;

        for (let open = 1; close < text.length; close++)
        {
          if (text[close] === '(')
            open++;
          else if (text[close] === ')' && --open === 0)
            break;
        }

        if (close >= text.length)
          return fail(at, text.length, 'a "(" is never closed');

        const inner = text.slice(pos, close);
        const name = inner.trim();
        const from = pos + inner.length - inner.trimStart().length;

        pos = close + 1;

        if (spec.mod)
          Object.assign(atom, { name: w, arg: name });
        else if (spec.empty && name)
          return fail(from, from + name.length, `"${w}()" takes nothing inside "()"`);
        else if (spec.empty)
          atom.index = 0;
        else if (!name)
          return fail(at, pos, 'nothing inside "()"');
        else if (spec.hi && !(/^\d+$/.test(name) && +name >= (spec.lo ?? 1) && +name <= spec.hi))
          return fail(from, from + name.length, `"${name}" is not a number from ${spec.lo ?? 1} to ${spec.hi}`);
        else if (spec.hi)
          atom.index = +name;
        else
          Object.assign(atom, { name, kind: spec.kind, from, to: from + name.length });
      }

      terms();

      const op = taken(/^(<=|>=|==|!=|<|>)/);

      if (!op && (w === 'time' || spec?.needsOp))
        return fail(at, pos, `"${w}" needs a comparison, like ${w}${w === 'time' ? '' : '(...)'} > 10`);

      if (op && !taken(/^(true|false)\b|^-?[0-9.]+/) && !rhs())
        return fail(pos, pos + 1, 'expected a number after the comparison');

      terms();
      atoms.push(atom);
    };

    // "+ <term>" / "- <term>" after a side of a comparison: a number, a variable, flag(n) or counter(n).
    const terms = () => {
      while (!error && taken(/^[+-](?= )/))
      {
        if (!taken(/^[0-9]+(\.[0-9]+)?\b/) && !rhs())
          fail(pos, pos + 1, 'expected a number, a variable, flag(n) or counter(n) after "+" or "-"');
      }
    };

    // A comparison's right side that is not a number: a variable, flag(n) or counter(n).
    const rhs = () => {
      const w = peekWord();
      const at = pos;

      if (!w || /^[0-9]/.test(w) || COND_RESERVED.includes(w) || w === 'time' || (COND_CHECKS[w] && !COND_CHECKS[w].fresh && w !== 'flag' && w !== 'counter'))
        return false;

      if (w === 'flag' || w === 'counter')
      {
        const m = /^(flag|counter) *\( *(\d+) *\)/.exec(text.slice(pos));

        if (!m || +m[2] < 1 || +m[2] > 128)
          return false;

        pos += m[0].length;

        return ++checks <= 64;
      }

      if (/^ *\(/.test(text.slice(pos + w.length)))
        return false;

      pos += w.length;
      atoms.push({ check: 'variable', name: w, word: { from: at, to: pos }, from: at, to: pos });

      return ++checks <= 64;
    };

    const unary = (depth) => {
      if (depth > 16)
        return fail(pos, pos + 1, 'nested more than 16 deep');

      if (takeWord('not'))
        return unary(depth + 1);

      skip();

      const open = pos;

      if (!takeChar('('))
        return test();

      either(depth + 1);

      if (!error && !takeChar(')'))
        fail(open, open + 1, 'a "(" is never closed');
    };

    const both = (depth) => {
      unary(depth);

      while (!error && takeWord('and'))
        unary(depth);
    };

    const either = (depth) => {
      both(depth);

      while (!error && takeWord('or'))
        both(depth);
    };

    either(0);
    skip();

    if (!error && pos < text.length)
      fail(pos, text.length, `unexpected "${text.slice(pos, pos + 24)}"`);

    return { atoms, error };
  }

  // The check names the mods' rules_ext.json entries add.
  function modChecksOf(ext)
  {
    return new Set(ext.filter((e) => e.kind === 'condition').map((e) => e.name));
  }

  // Marks for one condition. ctx: { objects: Map<name, kind> | null, objectives: boolean, variables: Set | null, strictVariables, modChecks: Set | null }.
  function condCheck(text, ctx = {})
  {
    const { atoms, error } = condScan(text);
    const marks = error ? [error] : [];

    for (const a of atoms)
    {
      const has = ctx.objects?.get(a.name);

      if (a.kind && ctx.objects && has !== a.kind)
        marks.push({
          from: a.from,
          to: a.to,
          reason: has ? `"${a.name}" is ${KIND_WORDS[has]}, not ${KIND_WORDS[a.kind]}` : `no ${a.kind} "${a.name}" in this level`
        });

      if (COND_CHECKS[a.check]?.objectives && ctx.objectives === false)
        marks.push({ from: a.word.from, to: a.word.to, reason: 'this level has no objectives of its own' });

      if (a.check === 'variable' && ctx.variables && ctx.strictVariables !== false && !ctx.variables.has(a.name))
        marks.push({ from: a.from, to: a.to, reason: `no rule sets "${a.name}"` });

      if (a.check === 'mod' && ctx.modChecks && !ctx.modChecks.has(a.name))
        marks.push({ from: a.word.from, to: a.word.to, reason: `"${a.name}" needs a mod that adds it` });
    }

    return marks;
  }

  // Renames an object inside a condition's checks, leaving variables and other text alone.
  function condRename(text, from, to)
  {
    let out = text;

    for (const a of condScan(text).atoms.filter((x) => x.kind && x.name === from).reverse())
      out = out.slice(0, a.from) + to + out.slice(a.to);

    return out;
  }

  // Lines with their normalized text (tabs as spaces, trimmed) and its offset in the file; a leading BOM is skipped.
  function rulesLines(text)
  {
    const out = [];
    let at = text.startsWith('﻿') ? 1 : 0;

    for (const part of text.slice(at).split('\n'))
    {
      const raw = part.endsWith('\r') ? part.slice(0, -1) : part;
      const spaced = raw.replace(/\t/g, ' ');
      const lead = spaced.length - spaced.replace(/^ +/, '').length;

      out.push({ at: at + lead, raw, text: spaced.trim() === '' ? '' : spaced.slice(lead).replace(/ +$/, '') });
      at += part.length + 1;
    }

    return out;
  }

  // Rules (header, body, end line indices, comment lines just above), remove lines and stray lines, as the game walks them. A body holds
  // its nested "if" and "end" lines; a rule left open names its innermost open "if" (openIf).
  function rulesBlocks(lines)
  {
    const blocks = [];
    let cur = null;
    let junk = null;
    let comment = [];

    const unclosed = () => {
      cur.noEnd = true;

      if (cur.ifs.length)
        cur.openIf = cur.ifs.at(-1);
    };

    lines.forEach(({ text: t }, i) => {
      if (!t)
      {
        if (!cur)
          comment = [];

        return;
      }

      if (t[0] === '#')
      {
        if (!cur)
          comment.push(i);

        return;
      }

      if (/^(when|every)( |$)/.test(t))
      {
        if (cur)
          unclosed();

        cur = { header: i, body: [], end: null, comment, ifs: [] };
        junk = null;
        comment = [];
        blocks.push(cur);

        return;
      }

      comment = [];

      if (t === 'end' && cur && cur.ifs.length)
      {
        cur.ifs.pop();
        cur.body.push(i);
      }
      else if (t === 'end' && cur)
      {
        cur.end = i;
        cur = null;
      }
      else if (cur)
      {
        if (/^if( |$)/.test(t))
          cur.ifs.push(i);

        cur.body.push(i);
      }
      else if (/^remove( |$)/.test(t))
      {
        junk = null;
        blocks.push({ remove: i });
      }
      else if (junk)
      {
        junk.lines.push(i);

        if (t === 'end')
          junk = null;
      }
      else
      {
        junk = { lines: [i], strayEnd: t === 'end' };
        blocks.push(junk);

        if (t === 'end')
          junk = null;
      }
    });

    if (cur)
      unclosed();

    return blocks;
  }

  const STOCK_ID = /^stock_[0-9a-f]{8}$/;

  // A rule name for "as", "run" and "remove", as the game reads it: stock_ and 8 lowercase hex digits, or a variable-style name.
  const ruleId = (s, stockOnly = false) => (String(s).startsWith('stock_') ? STOCK_ID.test(s) : !stockOnly && VARIABLE_NAME.test(String(s)) && ![...COND_RESERVED, 'time'].includes(s));

  const ruleValue = (s) => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s);
  const collapse = (s) => s.replace(/ +/g, ' ').trim();

  // A header as the explorer's rule object, keeping what it can (null when it names no known event).
  function headerParse(line)
  {
    const r = {};
    let s = line;

    if (/ every time$/.test(s))
    {
      r.every = true;
      s = s.slice(0, -11).trim();
    }

    const asName = / as (\S+)$/.exec(s);

    if (asName && s.split(/ +/).length >= 3)
    {
      r.as = asName[1];
      s = s.slice(0, asName.index).trim();
    }

    if (s.startsWith('when true:'))
    {
      const c = s.slice(10).trim();

      r.when = 'true';

      if (c)
        r.if = c;

      return r;
    }

    const ifAt = s.indexOf(' if ');

    if (ifAt >= 0)
    {
      r.if = s.slice(ifAt + 4).trim();
      s = s.slice(0, ifAt).trim();
    }

    const w = s.split(/ +/);
    const rest = w.slice(2).join(' ');
    const set = (key, v) => v !== '' && v !== undefined && (r[key] = ruleValue(v));

    if (w[0] === 'every' && w[1] === 'frame')
    {
      if (r.every || w.length > 2)
        return null;

      r.when = 'frame';

      return r;
    }

    if (w[0] === 'every')
    {
      if (r.every || w.length > 3 || (w[2] ?? 'seconds') !== 'seconds')
        return null;

      r.when = 'after';
      r.every = true;
      set('seconds', w[1] === 'seconds' ? undefined : w[1]);

      return r;
    }

    if (w[0] !== 'when')
      return null;

    const kind = w[1];
    const named = { enter: 'enter', leave: 'leave', point: 'pathPoint', destroyed: 'destroyed' };

    if (named[kind])
    {
      r.when = named[kind];

      if (rest)
        r.object = rest;
    }
    else if (kind === 'health')
    {
      const m = /^(.*?) ?\bbelow\b ?(.*)$/.exec(rest);

      r.when = 'healthBelow';

      if (m?.[1] || (!m && rest))
        r.object = m ? m[1] : rest;

      set('value', m?.[2]);
    }
    else if (kind === 'start' && !rest)
      r.when = 'start';
    else if (kind === 'after')
    {
      r.when = 'after';
      set('seconds', rest);
    }
    else if (kind === 'objective')
    {
      const ws = rest.split(' ').filter(Boolean);
      const state = ws.find((x) => x === 'done' || x === 'failed');

      if (!state)
        return null;

      r.when = state === 'done' ? 'objectiveDone' : 'objectiveFailed';
      set('value', ws.filter((x) => x !== state).join(' '));
    }
    else if (kind === 'flag')
    {
      r.when = 'flagIs';
      set('value', rest);
    }
    else if (kind === 'counter')
    {
      const m = /^(.*?) ?\breaches\b ?(.*)$/.exec(rest);

      r.when = 'counterAtLeast';
      set('value', m ? m[1] : rest);
      set('count', m?.[2]);
    }
    else if (kind === 'run')
    {
      r.when = 'run';

      if (rest)
        r.name = rest;
    }
    else if (kind === 'custom')
    {
      const forAt = rest.indexOf(' for ');

      r.when = 'custom';
      set('custom', forAt < 0 ? rest : rest.slice(0, forAt));

      if (forAt >= 0)
        r.object = rest.slice(forAt + 5).trim();
    }
    else
      return null;

    return r;
  }

  function headerWrite(r)
  {
    const v = (x) => (x === undefined ? '' : String(x));
    const named = { enter: 'enter', leave: 'leave', pathPoint: 'point', destroyed: 'destroyed' };
    let s;

    if (r.when === 'true')
      s = `when true: ${v(r.if)}`;
    else if (r.when === 'after')
      s = r.every ? `every ${v(r.seconds)} seconds` : `when after ${v(r.seconds)}`;
    else if (named[r.when])
      s = `when ${named[r.when]} ${v(r.object)}`;
    else if (r.when === 'healthBelow')
      s = `when health ${v(r.object)} below ${v(r.value)}`;
    else if (r.when === 'objectiveDone' || r.when === 'objectiveFailed')
      s = `when objective ${v(r.value)} ${r.when === 'objectiveDone' ? 'done' : 'failed'}`;
    else if (r.when === 'flagIs')
      s = `when flag ${v(r.value)}`;
    else if (r.when === 'counterAtLeast')
      s = `when counter ${v(r.value)} reaches ${v(r.count)}`;
    else if (r.when === 'custom')
      s = `when custom ${v(r.custom)}${r.object ? ' for ' + r.object : ''}`;
    else if (r.when === 'frame')
      s = 'every frame';
    else if (r.when === 'run')
      s = `when run ${v(r.name)}`;
    else
      s = `when ${r.when ?? 'start'}`;

    s = collapse(s);

    if (r.if && r.when !== 'true')
      s += ` if ${r.if}`;

    if (r.as !== undefined)
      s += ` as ${r.as}`;

    if (r.every && r.when !== 'after')
      s += ' every time';

    return s;
  }

  // Actions with fixed positions: the last key marked * takes the rest of the line.
  const ACTION_FORMS = {
    voice: ['id'],
    music: ['song'],
    wait: ['seconds'],
    recording: ['file*'],
    camera: ['camera*'],
    destroy: ['unit*'],
    flag: ['flag', 'value'],
    counter: ['counter', 'add'],
    set: ['variable', 'value'],
    add: ['variable', 'value'],
    sound: ['cue'],
    tracking: ['scale'],
    timer: ['timer', 'seconds']
  };

  const UNIT_SIDE_NAMES = ['rebel', 'imperial', 'civilian'];

  // Actions whose names sit between fixed words: [do, first words, keys of the trailing words]; the name takes what is left (key unit or name).
  const ACTION_NAMED = [
    ['damage', ['damage'], 'unit', ['amount']],
    ['songState', ['song', 'state'], 'name', ['value']],
    ['songAmbient', ['song', 'ambient'], 'name', ['value']],
    ['effect', ['effect'], 'unit', ['a', 'b', 'c']],
    ['side', ['side'], 'unit', ['side']]
  ];

  // An action line as the explorer's action object, or null when it is not one.
  function actionParse(line)
  {
    const w = line.split(/ +/);
    const k = w[0];
    const rest = w.slice(1).join(' ');

    if ((k === 'win' || k === 'fail' || k === 'stop') && w.length === 1)
      return { do: k };

    if (k === 'voice' && w[2] === 'after' && w.length === 4)
      return { do: 'voice', id: ruleValue(w[1]), after: ruleValue(w[3]) };

    if (k === 'stop' && w[1] === 'voices' && w.length === 2)
      return { do: 'stopVoices' };

    if (k === 'count_down' && w.length <= 2)
      return w[1] === undefined ? { do: 'countDown' } : { do: 'countDown', variable: w[1] };

    if ((k === 'show' || k === 'hide') && w[1] === 'objective' && w.length <= 3)
    {
      const a = { do: k === 'show' ? 'objectiveShow' : 'objectiveHide' };

      if (w[2] !== undefined)
        a.objective = ruleValue(w[2]);

      return a;
    }

    if (k === 'counter' && w[2] === '=' && w.length === 4)
      return { do: 'counterSet', counter: ruleValue(w[1]), value: ruleValue(w[3]) };

    if (k === 'song' && w[1] === 'variable' && w.length <= 4)
    {
      const a = { do: 'songVariable' };

      if (w[2] !== undefined)
        a.index = ruleValue(w[2]);

      if (w[3] !== undefined)
        a.value = ruleValue(w[3]);

      return a;
    }

    if (k === 'send')
    {
      const m = /^send (.+?) to (.+)$/.exec(line);

      return m ? { do: 'send', unit: m[1], path: m[2] } : { do: 'send' };
    }

    const named = ACTION_NAMED.find(([, head]) => head.every((h, i) => w[i] === h));

    if (named)
    {
      const [kind, head, key, tail] = named;
      const a = { do: kind };
      const name = w.slice(head.length, Math.max(head.length, w.length - tail.length)).join(' ');

      if (name)
        a[key] = name;

      if (w.length - head.length > tail.length)
        tail.forEach((t, i) => (a[t] = ruleValue(w[w.length - tail.length + i])));

      return a;
    }

    if (k === 'run' && w.length <= 4)
    {
      const a = { do: 'run' };

      if (w[1] !== undefined)
        a.name = w[1];

      if (w[2] !== undefined && (w[2] !== 'after' || w[3] === undefined))
        return null;

      if (w[3] !== undefined)
        a.after = ruleValue(w[3]);

      return a;
    }

    if ((k === 'complete' || k === 'fail') && w[1] === 'objective' && w.length <= 3)
    {
      const a = { do: k === 'complete' ? 'objectiveDone' : 'objectiveFail' };

      if (w[2] !== undefined)
        a.objective = ruleValue(w[2]);

      return a;
    }

    if (k === 'message')
    {
      const a = { do: 'message' };
      const timed = w[1] !== undefined && /^-?\d+(\.\d+)?$/.test(w[1]);
      const text = timed ? w.slice(2).join(' ') : rest;

      if (timed)
        a.seconds = Number(w[1]);

      if (text)
        a.text = text;

      return a;
    }

    const form = ACTION_FORMS[k];

    if (form)
    {
      const a = { do: k };

      form.forEach((key, i) => {
        const tail = key.endsWith('*');
        const value = tail ? w.slice(i + 1).join(' ') : w[i + 1];

        if (value !== undefined && value !== '')
          a[tail ? key.slice(0, -1) : key] = k === 'set' && i === 1 && (value === 'true' || value === 'false') ? value === 'true' : ruleValue(value);
      });

      return a;
    }

    if (!/^[A-Za-z0-9_.]+$/.test(k) || (rest && !/^[A-Za-z0-9_]+=/.test(rest)))
      return null;

    const a = { do: k };
    const keys = [...rest.matchAll(/(?:^| )([A-Za-z0-9_]+)=/g)];

    keys.forEach((m, i) => {
      const from = m.index + m[0].length;
      const end = i + 1 < keys.length ? keys[i + 1].index : rest.length;

      a[m[1]] = ruleValue(rest.slice(from, end).trim());
    });

    return a;
  }

  function actionWrite(a)
  {
    if (a.raw !== undefined)
      return a.raw;

    const v = (x) => (x === undefined ? '' : String(x));

    if (a.do === 'objectiveDone' || a.do === 'objectiveFail')
      return collapse(`${a.do === 'objectiveDone' ? 'complete' : 'fail'} objective ${v(a.objective)}`);

    if (a.do === 'message')
      return collapse(`message ${v(a.seconds)} ${v(a.text)}`);

    if (a.do === 'run')
      return collapse(`run ${v(a.name)}${a.after !== undefined ? ' after ' + a.after : ''}`);

    if (a.do === 'voice' && a.after !== undefined)
      return collapse(`voice ${v(a.id)} after ${a.after}`);

    if (a.do === 'stopVoices')
      return 'stop voices';

    if (a.do === 'countDown')
      return collapse(`count_down ${v(a.variable)}`);

    if (a.do === 'objectiveShow' || a.do === 'objectiveHide')
      return collapse(`${a.do === 'objectiveShow' ? 'show' : 'hide'} objective ${v(a.objective)}`);

    if (a.do === 'counterSet')
      return collapse(`counter ${v(a.counter)} = ${v(a.value)}`);

    if (a.do === 'songVariable')
      return collapse(`song variable ${v(a.index)} ${v(a.value)}`);

    if (a.do === 'send')
      return collapse(`send ${v(a.unit)} to ${v(a.path)}`);

    const named = ACTION_NAMED.find(([kind]) => kind === a.do);

    if (named)
      return collapse([...named[1], v(a[named[2]]), ...named[3].map((t) => v(a[t]))].join(' '));

    const form = ACTION_FORMS[a.do];

    if (form)
    {
      const parts = [a.do];

      for (const key of form.map((x) => x.replace('*', '')))
      {
        if (a[key] === undefined || a[key] === '')
          break;

        parts.push(String(a[key]));
      }

      return parts.join(' ');
    }

    return [a.do, ...Object.entries(a).filter(([k]) => k !== 'do').map(([k, x]) => `${k}=${x}`)].join(' ');
  }

  // The level's rules from rules.txt text, in the shape the rule panels edit. Unreadable blocks and actions come back as { raw }.
  function rulesScriptParse(text)
  {
    const lines = rulesLines(text || '');
    const rawOf = (from, to) => lines.slice(from, to + 1).map((l) => l.raw).join('\n');
    const rules = [];

    for (const b of rulesBlocks(lines))
    {
      const comment = b.comment?.length ? { comment: b.comment.map((i) => lines[i].text).join('\n') } : {};

      if (b.lines)
      {
        rules.push({ raw: rawOf(b.lines[0], b.lines.at(-1)), line: b.lines[0] + 1 });
        continue;
      }

      if (b.remove !== undefined)
      {
        const m = /^remove (\S+)$/.exec(collapse(lines[b.remove].text));

        rules.push(m && ruleId(m[1], true) ? { remove: m[1], line: b.remove + 1 } : { raw: lines[b.remove].raw, line: b.remove + 1 });
        continue;
      }

      const last = b.end ?? b.body.at(-1) ?? b.header;
      const head = lines[b.header].text;
      const r = headerParse(head);

      if (!r || b.openIf !== undefined || collapse(headerWrite(r)) !== collapse(head))
      {
        rules.push({ ...comment, raw: rawOf(b.header, last), line: b.header + 1 });
        continue;
      }

      // Body lines into a tree: an "if" line opens a list its "end" closes.
      r.actions = [];

      const open = [r.actions];

      for (const i of b.body)
      {
        const t = lines[i].text;

        if (t === 'end')
          open.pop();
        else if (/^if( |$)/.test(t))
        {
          const a = { do: 'if', if: t.slice(2).trim(), actions: [] };

          open.at(-1).push(a);
          open.push(a.actions);
        }
        else
        {
          const a = actionParse(t);

          open.at(-1).push(a && collapse(actionWrite(a)) === collapse(t) ? a : { raw: t });
        }
      }

      rules.push({ ...comment, ...r, line: b.header + 1 });
    }

    return { version: 1, rules };
  }

  function rulesScriptWrite(doc)
  {
    // Four spaces a level; an "if" writes its condition, its actions one level in, then "end".
    const body = (actions, depth) => actions.flatMap((a) => {
      const pad = '    '.repeat(depth);

      return a.do === 'if' ? [`${pad}if ${a.if ?? ''}`.trimEnd(), ...body(a.actions ?? [], depth + 1), `${pad}end`] : [pad + actionWrite(a)];
    });

    const one = (r) => {
      const comment = r.comment ? r.comment + '\n' : '';

      if (r.raw !== undefined)
        return comment + r.raw;

      if (r.remove !== undefined)
        return comment + `remove ${r.remove}`;

      return comment + [headerWrite(r), ...body(r.actions ?? [], 1), 'end'].join('\n');
    };

    return doc.rules.length ? doc.rules.map(one).join('\n\n') + '\n' : '';
  }

  // Variables some rule sets or adds to.
  const rulesVariables = (text) => [...new Set([...(text || '').matchAll(/^[ \t]*(?:set|add|count_down)[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm)].map((m) => m[1]))];

  const isNumber = (x, lo, hi, whole = true) => typeof x === 'number' && (!whole || Number.isInteger(x)) && x >= lo && x <= hi;

  // Marks ({ from, to, reason }, file offsets) on everything the game would drop. ctx: { objects: Map<name, kind> | null, objectives,
  // strictVariables, ext } (ext: rulesExtParse entries; mod actions are only checked when given).
  function rulesScriptCheck(text, ctx = {})
  {
    const lines = rulesLines(text || '');
    const marks = [];
    const vctx = { ...ctx, variables: new Set(rulesVariables(text)), modChecks: ctx.ext ? modChecksOf(ctx.ext) : null };

    const mark = (l, from, to, reason) => {
      marks.push({ from: lines[l].at + from, to: lines[l].at + Math.max(to, from + 1), reason });
    };

    const whole = (l, reason) => mark(l, 0, lines[l].text.length, reason);

    const object = (l, name, kind, at) => {
      const has = ctx.objects?.get(name);

      if (ctx.objects && name && has !== kind)
        mark(l, at, at + name.length, has ? `"${name}" is ${KIND_WORDS[has]}, not ${KIND_WORDS[kind]}` : `no ${kind} "${name}" in this level`);
    };

    const cond = (l, c, at) => {
      for (const m of condCheck(c, vctx))
        mark(l, at + m.from, at + m.to, m.reason);
    };

    const header = (l) => {
      const t = lines[l].text;
      const r = headerParse(t);
      const w = t.split(' ');

      if (!r)
      {
        const repeats = /^every /.test(t) && / every time$/.test(t);

        return whole(l, repeats ? `"every ${w[1] === 'frame' ? 'frame' : 'N seconds'}" already repeats; drop "every time"` : `"${w[1] ?? w[0]}" is not something a rule can wait for`);
      }

      if (r.as !== undefined && !ruleId(r.as))
        whole(l, 'expected "as stock_<8 hex digits>" or a name');
      else if (r.as !== undefined && ctx.stockIds && STOCK_ID.test(r.as) && !ctx.stockIds.has(r.as))
        whole(l, `no stock rule ${r.as} on this level`);

      if (r.when === 'true')
      {
        const ifWord = / if( |$)/.exec(t);

        if (ifWord)
          return mark(l, ifWord.index + 1, ifWord.index + 3, '"when true:" is its own condition; it takes no "if"');

        const at = 10 + (t.slice(10).length - t.slice(10).trimStart().length);

        return cond(l, r.if ?? '', at);
      }

      const kind = RULE_OBJECT_KIND[r.when];
      const bad = {
        after: () => !isNumber(r.seconds, r.every ? 0.001 : 0, 86400, false) && (r.every ? 'expected "every <seconds> seconds"' : 'expected "when after <seconds>"'),
        healthBelow: () => (!r.object || !isNumber(r.value, 0, 100)) && 'expected "when health <unit> below <percent>"',
        objectiveDone: () => !isNumber(r.value, 1, 4) && 'expected "when objective <1-4> done"',
        objectiveFailed: () => !isNumber(r.value, 1, 4) && 'expected "when objective <1-4> failed"',
        flagIs: () => !isNumber(r.value, 1, 128) && 'expected "when flag <1-128>"',
        counterAtLeast: () => (!isNumber(r.value, 1, 128) || !isNumber(r.count, -2147483647, 2147483647)) && 'expected "when counter <1-128> reaches <count>"',
        run: () => (!r.name || / /.test(r.name) || !ruleId(r.name)) && 'expected "when run <name>"',
        custom: () => (!r.custom || / /.test(String(r.custom))) && 'expected "when custom <event> [for <object>]"'
      }[r.when]?.();

      if (bad)
        whole(l, bad);
      else if (kind && !r.object)
        whole(l, `"${w.slice(0, 2).join(' ')}" needs a name`);
      else if (kind)
        object(l, r.object, kind, t.indexOf(r.object, w[0].length + w[1].length + 1));

      if ((r.when === 'objectiveDone' || r.when === 'objectiveFailed') && ctx.objectives === false)
        whole(l, 'this level has no objectives of its own');

      if (r.if !== undefined)
      {
        const at = t.indexOf(' if ') + 4;

        cond(l, r.if, at + (t.slice(at).length - t.slice(at).trimStart().length));
      }
    };

    // What set may copy: a number, true or false, a variable, flag(n), counter(n) or random(n).
    const setSource = (v) => {
      const m = /^(flag|counter|random)\((\d+)\)$/.exec(String(v));

      return typeof v === 'boolean' || isNumber(v, -2147483647, 2147483647) || (m ? +m[2] >= 1 && +m[2] <= (m[1] === 'random' ? 32767 : 128) : typeof v === 'string' && ruleId(v) && !v.startsWith('stock_'));
    };

    const action = (l, inIf) => {
      const t = lines[l].text;
      const a = actionParse(t);
      const k = t.split(' ')[0];

      if (!a || collapse(actionWrite(a)) !== collapse(t))
        return mark(l, 0, k.length, `"${k}" is not an action`);

      if (inIf && a.do === 'wait')
        return whole(l, '"wait" cannot be inside "if"; use "run <name> after <seconds>"');

      const expected = {
        voice: () => (!isNumber(a.id, 0, 65535) || !(a.after === undefined || isNumber(a.after, 0, 86400, false))) && 'voice <id> [after <seconds>]',
        objectiveShow: () => !isNumber(a.objective, 1, 4) && 'show objective <1-4>',
        objectiveHide: () => !isNumber(a.objective, 1, 4) && 'hide objective <1-4>',
        sound: () => !isNumber(a.cue, 0, 255) && 'sound <0-255>',
        tracking: () => !(isNumber(a.scale, 0, 86400, false) && a.scale > 0) && 'tracking <scale>',
        timer: () => (!isNumber(a.timer, 0, 7) || !isNumber(a.seconds, 0, 86400, false)) && 'timer <0-7> <seconds>',
        damage: () => (!a.unit || !isNumber(a.amount, 0, 2147483647)) && 'damage <unit> <amount>',
        songVariable: () => (!isNumber(a.index, 0, 31) || !isNumber(a.value, 0, 255)) && 'song variable <0-31> <0-255>',
        songState: () => (!a.name || !(isNumber(a.value, 0, 255) || VARIABLE_NAME.test(String(a.value)))) && 'song state <music item> <0-255 or a variable>',
        countDown: () => (!VARIABLE_NAME.test(a.variable ?? '') || COND_RESERVED.includes(a.variable) || a.variable === 'time') && 'count_down <variable>',
        songAmbient: () => (!a.name || !isNumber(a.value, 0, 255)) && 'song ambient <music item> <0-255>',
        effect: () => (!a.unit || typeof a.a !== 'number' || !isNumber(a.b, -32768, 32767) || typeof a.c !== 'number') && 'effect <unit> <number> <whole number> <number>',
        send: () => (!a.unit || !a.path) && 'send <unit> to <path>',
        side: () => (!a.unit || !UNIT_SIDE_NAMES.includes(a.side)) && 'side <unit> rebel, imperial or civilian',
        counterSet: () => (!isNumber(a.counter, 1, 128) || !isNumber(a.value, -2147483647, 2147483647)) && 'counter <1-128> = <value>',
        music: () => !isNumber(a.song, 0, 255) && 'music <song>',
        wait: () => !isNumber(a.seconds, 0, 86400, false) && 'wait <seconds>',
        recording: () => !a.file && 'recording <file>',
        camera: () => !a.camera && 'camera <name>',
        destroy: () => !a.unit && 'destroy <unit>',
        message: () => (!isNumber(a.seconds, 1, 10) || !a.text) && 'message <1-10 seconds> <text>',
        flag: () => (!isNumber(a.flag, 1, 128) || !(a.value === undefined || isNumber(a.value, -2147483647, 2147483647))) && 'flag <1-128> [value]',
        counter: () => (!isNumber(a.counter, 1, 128) || !(a.add === undefined || isNumber(a.add, -2147483647, 2147483647))) && 'counter <1-128> [add]',
        set: () => (!VARIABLE_NAME.test(a.variable ?? '') || COND_RESERVED.includes(a.variable) || a.variable === 'time' || !setSource(a.value)) && 'set <variable> <number, true, false, a variable, flag(n), counter(n) or random(n)>',
        run: () => (!ruleId(a.name ?? '') || !(a.after === undefined || isNumber(a.after, 0, 86400, false))) && 'run <name> [after <seconds>]',
        add: () => (!VARIABLE_NAME.test(a.variable ?? '') || COND_RESERVED.includes(a.variable) || a.variable === 'time' || !isNumber(a.value, -2147483647, 2147483647)) && 'add <variable> <number>',
        objectiveDone: () => !isNumber(a.objective, 1, 4) && 'complete objective <1-4>',
        objectiveFail: () => !isNumber(a.objective, 1, 4) && 'fail objective <1-4>'
      }[a.do]?.();

      if (expected)
        return whole(l, `expected "${expected}"`);

      if (a.do === 'set' && typeof a.value === 'string' && VARIABLE_NAME.test(a.value) && ctx.strictVariables !== false && !vctx.variables.has(a.value))
        mark(l, t.lastIndexOf(a.value), t.length, `no rule sets "${a.value}"`);

      const known = [
        'win',
        'fail',
        'stop',
        'run',
        'spawn',
        'wave',
        ...Object.keys(ACTION_FORMS),
        ...ACTION_NAMED.map((n) => n[0]),
        'message',
        'objectiveDone',
        'objectiveFail',
        'stopVoices',
        'objectiveShow',
        'objectiveHide',
        'counterSet',
        'songVariable',
        'send',
        'countDown'
      ];

      if (ctx.ext && !known.includes(a.do) && !ctx.ext.some((e) => e.kind === 'action' && e.name === a.do))
        mark(l, 0, k.length, `"${k}" needs a mod that adds it`);

      if (a.do === 'side' && ctx.fixedSide?.has(a.unit))
        mark(l, t.indexOf(a.unit, k.length), t.indexOf(a.unit, k.length) + a.unit.length, `"${a.unit}" is a kind of unit that keeps its side`);

      if (a.do === 'destroy' || a.do === 'damage' || a.do === 'effect' || a.do === 'send' || a.do === 'side')
        object(l, a.unit, 'unit', t.indexOf(a.unit, k.length));

      if (a.do === 'camera')
        object(l, a.camera, 'camera', t.indexOf(a.camera, k.length));

      if ((a.do === 'objectiveDone' || a.do === 'objectiveFail') && ctx.objectives === false)
        whole(l, 'this level has no objectives of its own');
    };

    if ((text || '').length > 256 * 1024)
    {
      whole(0, 'the file is over 256 KB, so the game does not read it');

      return marks;
    }

    let count = 0;

    for (const b of rulesBlocks(lines))
    {
      if (b.lines)
      {
        whole(b.lines[0], b.strayEnd ? '"end" without a rule' : 'expected "when" or "every" to start a rule');
        continue;
      }

      if (b.remove !== undefined)
      {
        const m = /^remove (\S+)$/.exec(collapse(lines[b.remove].text));

        if (!m || !ruleId(m[1], true))
          whole(b.remove, 'expected "remove stock_<8 hex digits>"');
        else if (ctx.stockIds && !ctx.stockIds.has(m[1]))
          whole(b.remove, `no stock rule ${m[1]} on this level`);

        continue;
      }

      const before = marks.length;

      for (const l of [b.header, ...b.body].filter((i) => lines[i].text.length > 1024))
        whole(l, 'the line is over 1024 characters');

      header(b.header);

      // Body lines with their "if" depth: an "if" line's condition is checked, an "end" closes it.
      let depth = 0;

      for (const l of b.body)
      {
        const t = lines[l].text;

        if (t === 'end')
          depth--;
        else if (/^if( |$)/.test(t))
        {
          depth++;

          if (depth > 16)
            whole(l, '"if" nested more than 16 deep');
          else if (t === 'if')
            whole(l, 'expected "if <condition>"');
          else
            cond(l, t.slice(2).trim(), 2 + (t.slice(2).length - t.slice(2).trimStart().length));
        }
        else
          action(l, depth > 0);
      }

      if (b.noEnd)
        whole(b.openIf ?? b.header, b.openIf !== undefined ? 'no "end" for this "if"' : 'no "end" for this rule');

      if (marks.length === before && ++count > 512)
        whole(b.header, 'more than 512 rules; the game stops reading here');
    }

    return marks;
  }

  // What fits at the cursor: object names in an object slot, else variables and check words inside a condition.
  // ctx: { objects: Map<name, kind> }. Returns { from, to, items: [{ label, kind }] } (from/to: the word being typed).
  function rulesComplete(text, cursor, ctx = {})
  {
    const start = text.lastIndexOf('\n', cursor - 1) + 1;
    const t = text.slice(start, cursor).replace(/\t/g, ' ').replace(/^ +/, '');
    const tail = /^[^\s()]*/.exec(text.slice(cursor))[0];
    const names = (kind) => [...(ctx.objects ?? new Map())].filter(([, k]) => k === kind).map(([label]) => ({ label, kind }));
    const variables = rulesVariables(text).map((label) => ({ label, kind: 'variable' }));

    const result = (prefix, items) => ({
      from: cursor - prefix.length,
      to: cursor + tail.length,
      items: items.filter((i) => i.label.toLowerCase().startsWith(prefix.toLowerCase())).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    });

    let m = /(destroyed|entered|health)\( *([^()]*)$/.exec(t);

    if (m)
      return result(m[2], names(COND_CHECKS[m[1]].kind));

    if (!/^when true:/.test(t) && !/ if /.test(t))
    {
      const slots = [
        [/^when (?:enter|leave) (.*)$/, 'area'],
        [/^when point (.*)$/, 'path'],
        [/^when (?:destroyed|health) ((?:(?! below).)*)$/, 'unit'],
        [/^destroy (.*)$/, 'unit'],
        [/^camera (.*)$/, 'camera']
      ];

      for (const [re, kind] of slots)
        if ((m = re.exec(t)))
          return result(m[1], names(kind));

      m = /^(?:set|add) ([A-Za-z0-9_]*)$/.exec(t);

      return m ? result(m[1], variables) : result('', []);
    }

    const prefix = /[A-Za-z_][A-Za-z0-9_]*$/.exec(t)?.[0] ?? '';

    const modWords = (ctx.ext ?? []).filter((e) => e.kind === 'condition').map((e) => ({ label: e.name + '(', kind: 'word' }));

    return result(prefix, [...variables, ...COND_WORDS.map((label) => ({ label, kind: 'word' })), ...modWords]);
  }

  Object.assign(L, {
    RULE_WHENS, RULE_ACTIONS, rulesExtParse, CRAFT_RULE_EXT, RULES_PATH, RULES_JSON_PATH, rulesParse, rulesWrite, ruleRefs, rulesRename, rulesBroken,
    modChecksOf, condCheck, condRename, rulesScriptParse, rulesScriptWrite, rulesVariables, rulesScriptCheck, rulesComplete
  });
};
