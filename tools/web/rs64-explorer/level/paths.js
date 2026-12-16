'use strict';

// Unit and path panels: flight paths and path events, waves, spawn conditions, sides and attack orders.
function shotLinkRow(it)
{
  const dir = selected;
  const lv = dir.split('/').pop();
  const row = elem('div', { className: 'shotRow' });
  const cams = (root?.getObjectByName('markers')?.children ?? []).map((m) => m.userData.item).filter((c) => c?.type === 0 && c.sub === 0x26 && c.name);

  const pick = selectOf([
    ['', 'None'],
    ...cams.map((c) => [c.name, c.name])
  ], null, { title: 'When this trigger first fires in a mission, the game cuts to this camera (and its next cameras) while the fight keeps running, then hands control back' });

  const preview = elem('button', { title: 'Preview the camera shot (opens it in the Scene panel)' });

  setEditIcon(preview, 'eye');

  const personal = elem('input', {
    type: 'checkbox',
    title: 'In online co-op, only the player who set the trigger off sees the shot'
  });

  const personalLabel = elem('label', { className: 'shotPersonal' }, personal, ' Personal');
  const text = () => virtualText(SHOT_LINKS);

  // A target flying a path exists only once the level spawns it; before that the game holds the camera's own direction (verified lv_3).
  const note = elem('small', { className: 'shotNote' });

  const warn = async () => {
    note.textContent = '';

    const cam = cams.find((c) => c.name === pick.value);

    if (!cam)
    {
      if (pick.value)
        note.textContent = `${pick.value} is not a camera in this level (deleted, or another level's): the game drops this shot. Pick a camera or None.`;

      return;
    }

    const dv = await rom.read(dir + '/dat');
    const { items } = parseDAT(dv);
    const tgt = camRecord(cam, dv).target;
    const t = items.find((i) => i.type === 0 && i.name === tgt);

    if (t?.model && items.some((s) => s.type === 3 && s.name === t.model))
      note.textContent = `Aims at ${tgt}, which flies a path: if the level has not spawned it when the shot plays, the camera keeps its own direction instead.`;
  };

  text().then((t) => {
    const link = shotLinkGet(t, lv, it.name);

    if (link && !cams.some((c) => c.name === link.camera))
    {
      pick.append(new Option(`${link.camera} (missing)`, link.camera));
      pick.disabled = false;
    }

    pick.value = link?.camera ?? '';
    personal.checked = !!link?.personal;
    preview.disabled = personal.disabled = !pick.value;
    warn();
  });

  const save = (label) => (row.saving = text().then((t) => editText(SHOT_LINKS, shotLinkSet(t, lv, it.name, pick.value || null, personal.checked), label)).then(syncSelPanel));

  pick.onchange = () => save(pick.value ? `Camera shot: ${it.name} -> ${pick.value}` : `No camera shot: ${it.name}`);
  personal.onchange = () => save(`Camera shot ${personal.checked ? 'personal' : 'shared'}: ${it.name}`);

  preview.onclick = (e) => {
    e.preventDefault();

    const cam = cams.find((c) => c.name === pick.value);

    if (cam)
      previewCutscene(`seq:${dir}:${cam.index}`);
  };

  row.append('Play cutscene ', pick, preview, personalLabel, note);

  if (!cams.length)
    Object.assign(pick, { disabled: true, title: 'Add a camera to this level first' });

  return row;
}

// Objects a trigger can destroy (camera_shots.txt destroy lines): named units and props; a far one may not be loaded when it fires.
const DESTROY_SKIP = new Set([0x01, 0x02, 0x26, 0x27]);
const DESTROY_FAR = 40;

function destroyRow(it)
{
  const dir = selected;
  const lv = dir.split('/').pop();
  const row = elem('div', { className: 'shotRow' });
  const dist = (x) => Math.hypot(x.pos[0] - it.pos[0], x.pos[2] - it.pos[2]);

  Promise.all([rom.read(dir + '/dat'), virtualText(SHOT_LINKS)]).then(([dv, text]) => {
    const objs = parseDAT(dv).items.filter((x) => x.type === 0 && x.name && !DESTROY_SKIP.has(x.sub)).sort((a, b) => dist(a) - dist(b));
    const names = shotDestroyGet(text, lv, it.name);
    const save = (next, label) => (row.saving = virtualText(SHOT_LINKS).then((t) => editText(SHOT_LINKS, shotDestroySet(t, lv, it.name, next), label)).then(syncSelPanel));

    row.append('Destroy ');

    for (const n of names)
    {
      const o = objs.find((x) => x.name === n);
      const chip = elem('span', { className: 'destroyChip' });
      const del = elem('button', { textContent: '×', title: `Stop destroying ${n}` });

      del.onclick = () => save(names.filter((x) => x !== n), `Keep ${n}: ${it.name}`);
      chip.append(n, del);
      chip.title = !o ? `${n} is not in this level: the game skips it` : (dist(o) > DESTROY_FAR ? `${n} is ${dist(o).toFixed(0)} units from the trigger: if it is not loaded when the trigger fires it only loses its health (rubble, no explosion)` : `Destroyed with its own explosion when the trigger fires; the camera shot starts half a second later`);

      if (!o || dist(o) > DESTROY_FAR)
        chip.classList.add('warn');

      row.append(chip);
    }

    const choices = objs.filter((x) => !names.includes(x.name)).map((x) => [x.name, `${x.name} (${SUBTYPES[x.sub] ?? 'object'}, ${dist(x).toFixed(0)} away)`]);

    const add = selectOf([
      ['', names.length ? 'Add…' : 'Nothing'],
      ...choices
    ], null, { title: 'When this trigger first fires, destroy an object: it dies with its own explosion and counts for objectives like any kill' });

    add.onchange = () => add.value && save([...names, add.value], `Destroy ${add.value}: ${it.name}`);
    row.append(add);
  });

  return row;
}

// Waves: enemies wait for a mission flag that a trigger raises. Modders see wave names; the flags live in the sidecar
// explorer/<level dir>/waves.json ({ name: flag }), chosen by waveFlagFor.
const wavesPath = (dir) => `explorer/${dir}/waves.json`;
const readWaves = (dir) => readJson(wavesPath(dir), () => ({}));
const addWave = (dir, waves, name, flag, label) => writeJson(wavesPath(dir), { ...waves, [name]: flag }, label, 1);

// Every wave the level has: the named ones, then each flag units wait for, with a hint of what it spawns ("Flag 54 (Tankdroid_04 + 8 more)").
function waveChoices(dv, waves)
{
  const named = Object.entries(waves).map(([n, f]) => [f, n]);
  const have = new Set(named.map(([f]) => f));

  const flags = [...levelFlags(dv)].filter(([f, l]) => !have.has(f) && l.spawns.length).sort(([a], [b]) => a - b).map(([f, l]) => {
    const n = l.spawns.length;

    return [f, `Flag ${f} (${l.spawns[0].name}${n > 1 ? ` + ${n - 1} more` : ''})`];
  });

  return [...named, ...flags];
}

function wavePicker(dv, waves, flag, title)
{
  const choices = waveChoices(dv, waves);
  const stock = flag && !choices.some(([f]) => f === flag) ? [[flag, `Flag ${flag}`]] : [];

  return selectOf([[0, 'None'], ...choices, ...stock, ['new', 'New flag…']], flag, { title });
}

// The picked wave's flag (0 = none); a new wave asks for its name and is stored. null when cancelled.
async function chooseWave(pick, dir, waves)
{
  if (pick.value !== 'new')
    return +pick.value;

  const name = prompt('Name the new flag, for example Rebel pilots found', '')?.trim();

  if (!name)
    return null;

  const flag = waveFlagFor(waves, name, levelUsedFlags(await rom.read(dir + '/dat')));

  if (!flag) {
    alert('No free mission flag left in this level');

    return null;
  }

  if (!waves[name])
    await addWave(dir, waves, name, flag);

  return flag;
}

// Trigger side: entering the area raises the wave's flag (its enter block, +0x38 for 0x18 / +0x48 for 0x19, sets flag = 1).
function waveTriggerRow(it)
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });
  const base = it.sub === 0x18 ? 0x38 : 0x48;

  Promise.all([readWaves(dir), rom.read(dir + '/dat')]).then(([waves, dv]) => {
    const stock = triggerWave(it.onEnter, waves) === 'stock';
    const pick = wavePicker(dv, waves, it.onEnter.flag, 'Set a flag: entering this area sets it, and every unit waiting for it spawns');

    pick.onchange = () => (row.saving = historyGroup(`Set flag: ${it.name}`, async () => {
      if (stock && !confirm(`${it.name} already ${it.onEnter.value ? 'sets' : 'clears'} mission flag ${it.onEnter.flag}, which the level's script may need. Replace it with this flag?`))
        return syncSelPanel();

      const flag = await chooseWave(pick, dir, waves);

      if (flag === null)
        return syncSelPanel();

      const old = it.onEnter.flag;

      await editAsset(dir + '/dat', (bytes) => {
        const dv = dvOf(bytes);
        const o = it.offset + base;

        dv.setUint32(o + 8, flag);
        dv.setUint8(o + 0xF, flag ? 1 : 0);

        // An exit effect clearing the old flag would clear the wave's.
        if (old && dv.getUint32(o + 0x18) === old) {
          dv.setUint32(o + 0x18, 0);
          dv.setUint8(o + 0x1F, 0);
        }
      });

      await reselect(it.type, it.index);
    }));

    row.append('Set flag ', pick);
  });

  return row;
}

// "a, b and c".
const andList = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);

// A stock hold order with no flags that lasts 9999 seconds, the stop at the end of a path for UNITS_OWN_PATH.
let holdTemplate = null;

async function getHoldTemplate()
{
  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    if (holdTemplate)
      break;

    const dv = await rom.read(p);
    const t = parseDAT(dv).items.find((x) => x.type === 7 && x.sub === 0x22 && x.pathEvent?.a === 9999 && !x.pathEvent.flag && !x.pathEvent.setFlag);

    if (t)
      holdTemplate = new Uint8Array(dv.buffer, dv.byteOffset + t.offset, dv.getUint32(t.offset + 8)).slice();
  }

  return holdTemplate;
}

// A stock fly-to-the-player event record (path event 0x4E, target "+"), the template the attack switch copies.
let attackTemplate = null;

async function getAttackTemplate()
{
  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    if (attackTemplate)
      break;

    const dv = await rom.read(p);
    const t = parseDAT(dv).items.find((x) => x.type === 7 && x.sub === 0x4E && !x.pathEvent?.target);

    if (t)
      attackTemplate = new Uint8Array(dv.buffer, dv.byteOffset + t.offset, dv.getUint32(t.offset + 8)).slice();
  }

  return attackTemplate;
}

// A new path event's record: a stock one of its kind with its old level's conditions cleared (pathEventBlank).
const pathEventTemplates = new Map();

async function getPathEventTemplate(sub)
{
  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    if (pathEventTemplates.has(sub))
      break;

    const dv = await rom.read(p);
    const t = parseDAT(dv).items.find((x) => x.type === 7 && x.sub === sub && x.pathEvent);

    if (t)
      pathEventTemplates.set(sub, pathEventBlank(new Uint8Array(dv.buffer, dv.byteOffset + t.offset, dv.getUint32(t.offset + 8)).slice()));
  }

  return pathEventTemplates.get(sub);
}

// What a path can be given, in the order of the legend's path events.
const PATH_EVENT_ADD = [
  [0x1B, 'Speed change'],
  [0x22, 'Hold'],
  [0x20, 'Attack order'],
  [0x1A, 'Craft action'],
  [0x4E, 'Fly-to order'],
  [0x1C, 'Weave change'],
  [0x23, 'Landing or take-off']
];

// The events each kind of unit obeys, by its update code (setupNpcUpdateFunctions): speed, weave and landing pitch go to the path follower, the
// rest are orders its own code has to take. action is its craft action's mode. From the game code and what stock levels give each kind.
const PATH_EVENT_UNITS = [
  { subs: [0x0C, 0x12, 0x13, 0x29, 0x43], events: [0x1B, 0x1C, 0x1A, 0x4E], action: 0 },
  { subs: [0x24, 0x2C, 0x48, 0x4D], events: [0x1B, 0x1C, 0x23, 0x1A, 0x22, 0x4E], action: 1 },
  { subs: [0x27], events: [0x1B, 0x1C, 0x1A, 0x22, 0x20], action: 2 },
  { subs: [0x0F, 0x1F, 0x47, 0x25], events: [0x1B, 0x22, 0x20] },
  { subs: [0x2B, 0x2D, 0x2E, 0x3B, 0x3C, 0x3D, 0x50, 0x3E, 0x40, 0x2F, 0x30, 0x31, 0x34, 0x35, 0x37, 0x21], events: [0x1B, 0x22] }
];

// The units that name this path (a path they only continue into names none: every event stays on offer then).
const pathFlyers = (it) => editObjects().map(([, x]) => x).filter((x) => x.type === 0 && x.model === it.name);

// Adds an event half way along the path and selects it, to be slid into place and set.
function pathAddEventRow(it)
{
  const kinds = pathFlyers(it).map((u) => PATH_EVENT_UNITS.find((k) => k.subs.includes(u.sub))).filter(Boolean);
  const obeys = (sub) => !kinds.length || kinds.some((k) => k.events.includes(sub));

  const box = selectOf([
    ['', 'Add event…'],
    ...PATH_EVENT_ADD.map(([sub, label]) => Object.assign(new Option(label, String(sub)), {
      title: obeys(sub) ? TYPES[PATH_KINDS[sub]].tip : 'No unit flying this path does this',
      disabled: !obeys(sub)
    }))
  ], '', {
    title: 'Adds an event half way along this path. Slide it along the path, then set what it does'
  });

  box.onchange = async () => {
    const sub = +box.value;
    const tpl = await getPathEventTemplate(sub);
    const dir = selected;
    let index = -1;

    if (!tpl)
      return;

    await editAsset(dir + '/dat', (bytes) => {
      let out = splineAddEvent(bytes, it, 0.5, tpl);
      const added = parseDAT(dvOf(out)).items.filter((x) => x.type === 7).at(-1);

      index = added.index;

      // A stock order names something in its old level: a new one starts with no target.
      if (ORDER_TARGETS[sub])
        out = orderSetTarget(out, added, ORDER_TARGETS[sub].none[0]);

      // A craft action does what the path's craft can: a bombing run, the wings, or the wingman effect.
      const mode = kinds.find((k) => k.action != null)?.action;

      if (sub === 0x1A && mode != null)
        out = pathEventSet(out, added, 'mode', mode);

      return out;
    }, `Add ${PATH_EVENT_ADD.find(([s]) => s === sub)[1].toLowerCase()}: ${it.name || 'path'}`);

    await reloadLevel(dir);
    select(editObjects().find(([, x]) => x.type === 7 && x.index === index)?.[0] ?? null);
  };

  const row = elem('div', { className: 'shotRow' });

  row.append(box);

  return row;
}

// A path event's values as fields, per kind: [key, label, a list of [value, label] choices or null for a number, tooltip, shown = stored x this].
const PATH_EVENT_MODES = [[0, 'Set to'], [1, 'Multiply by']];

const PATH_EVENT_FIELDS = {
  0x1B: () => [
    ['mode', 'Speed', PATH_EVENT_MODES],
    ['value', '', null, 'The new speed, or what the speed is multiplied by'],
    ['ease', 'Eased over (s)', null, 'How long the change takes']
  ],
  0x1C: () => [
    ['mode', 'Weave', PATH_EVENT_MODES],
    ['value', '', null, 'How far the craft sways side to side, or what its sway is multiplied by', 0.25],
    ['ease', 'Eased over (s)', null, 'How long the change takes']
  ],
  0x22: () => [['seconds', 'Hold for (s)', null, '9000 or more holds the unit here for good']],
  0x23: () => [['landing', 'Craft', [[1, 'Pitches up to land'], [0, 'Levels out to take off']]], ['seconds', 'Over (s)', null, 'How long the turn takes']],
  0x1A: (v) => [
    ['mode', 'Action', [[0, 'Bombing run (TIE bombers)'], [1, 'Wings or landing (shuttles)'], [2, 'Effect (wingmen)']]],
    ...[
      [['a', 'Bombs', null, 'How many bombs it drops'], ['b', 'Every (s)', null, 'Time between bombs']],
      [['a', 'Direction', [[1, 'Forward'], [0, 'Backward']]], ['b', 'Over (s)', null, 'How long the animation takes']],
      [['a', 'Effect', [[1, 'First'], [0, 'Second']]]]
    ][v.mode] ?? []
  ]
};

function pathEventValueRows(it)
{
  const dir = selected;

  // The scene's item carries its record's bytes as parsed; modes are stored as any non-zero value.
  const e = it.pathEvent;
  const now = Object.fromEntries(PATH_EVENT_VALUES[it.sub].map(([key, off, kind]) => [key, kind === 'f32' ? e.fl[(off - 0x44) / 4] : e.w[(off - 0x44) / 4]]));

  const set = async (key, value) => {
    await editAsset(dir + '/dat', (bytes) => pathEventSet(bytes, it, key, value), 'Path event');
    await reloadLevel(dir);
    select(editObjects().find(([, x]) => x.type === it.type && x.index === it.index)?.[0] ?? null);
  };

  return PATH_EVENT_FIELDS[it.sub](now).map(([key, label, choices, tip = '', shown = 1]) => {
    const row = elem('label', { className: 'shotRow', title: tip });

    if (choices)
    {
      const box = selectOf(choices, now[key] ? (choices.some(([v]) => v === now[key]) ? now[key] : 1) : 0, {});

      box.onchange = () => set(key, +box.value);
      row.append(label, box);

      return row;
    }

    const inp = elem('input', { type: 'number', step: 'any', value: +(now[key] * shown).toFixed(3) });

    inp.onchange = () => !Number.isNaN(+inp.value) && inp.value !== '' && set(key, +inp.value / shown);
    row.append(label, inp);

    return row;
  });
}

function pathAttackRow(it) {
  const label = elem('label', {
    className: 'shotPersonal',
    title: 'At the end of this path, NPCs flying it turn on the player (a fly-to event with no target at the very end)'
  });

  const box = elem('input', { type: 'checkbox', disabled: true });

  label.append(box, ' At the end: attack the player');

  rom.read(selected + '/dat').then((dv) => {
    box.checked = splineAttackEnd(u8(dv), it);
    box.disabled = false;
  });

  box.onchange = async () => {
    const tpl = await getAttackTemplate();

    await editItem(it, (bytes) => splineSetAttackEnd(bytes, it, box.checked, tpl), `${box.checked ? 'Attack' : 'No attack'} at the end: ${it.name || 'path'}`);
  };

  return label;
}

// Loop: when no choice sends them on, craft fly the path again (its shape closes so the join is smooth); off, their route ends here.
// A loop never reaches the end, so turning it on drops the attack there.
function pathLoopRow(it, t, blocked)
{
  const title = blocked ? `Craft always go on to ${blocked} first, so they would never loop` : 'Craft fly this path again when no choice above sends them on';
  const label = elem('label', { className: 'shotPersonal', title });
  const box = elem('input', { type: 'checkbox', checked: t.otherwise === 'repeat', disabled: !!blocked });

  label.append(box, ' Loop', elem('span', { className: 'thenOtherwise' }, t.otherwise === 'repeat' ? '' : ' (otherwise its route ends here)'));

  box.onchange = async () => {
    const tpl = await getAttackTemplate();
    const find = (b) => parseDAT(dvOf(b)).items.find((x) => x.type === 3 && x.index === it.index);

    await editItem(it, (bytes) => {
      const out = splineSetLoop(bytes, it, box.checked);

      return box.checked && splineAttackEnd(out, find(out)) ? splineSetAttackEnd(out, find(out), false, tpl) : out;
    }, `${box.checked ? 'Loop' : 'No loop'}: ${it.name || 'path'}`);
  };

  return label;
}

// The kinds a choice can be, in words; an always one goes last, since nothing after it is tried.
const PATH_THEN_KINDS = [
  [PATH_THEN.go, 'Always', 'Craft go on to this path'],
  [PATH_THEN.flag, 'If', 'Craft go on to this path when the mission flag is on (or off)'],
  [PATH_THEN.counter, 'Once', 'Craft go on to this path once the count reaches the number'],
  [PATH_THEN.random, 'Random', 'Craft go on to one of these paths, picked at random'],
  [PATH_THEN.pause, 'Wait', 'Craft wait the seconds, then go on to this path'],
  [PATH_THEN.repeatN, 'Repeat', 'Craft fly this path again this many times before the choices below are tried']
];

const PATH_THEN_WORD = Object.fromEntries(Object.entries(PATH_THEN).map(([k, v]) => [v, k]));

const pathThenAlways = (r) => r.kind === PATH_THEN.go || r.kind === PATH_THEN.random || r.kind === PATH_THEN.pause;

// A choice in words, for the route's link arrows.
function pathThenText(r, sources)
{
  const by = (map, n, what) => (map.get(n) ? `the ${what} ${musicNames(map.get(n))} sets` : `a mission script ${what}`);

  return {
    [PATH_THEN.go]: 'always',
    [PATH_THEN.random]: 'picked at random',
    [PATH_THEN.pause]: `after waiting ${+r.a.toFixed(2)} s`,
    [PATH_THEN.flag]: `when ${by(sources.flags, r.a, 'flag')} is ${r.b ? 'on' : 'off'}`,
    [PATH_THEN.counter]: `once ${by(sources.counters, r.a, 'count')} reaches ${r.b}`
  }[r.kind] ?? 'under a condition';
}

// The paths this one leads back to itself through, shortest first ([] when it does not, or only loops on its own).
function pathCycle(dv, items, it)
{
  const byName = new Map(items.filter((x) => x.type === 3 && x.name).map((x) => [x.name, x]));
  const next = (p) => pathThenGet(dv, p).rows.flatMap((r) => r.names).map((n) => byName.get(n)).filter((q) => q && q !== p);
  const back = new Map([[it, null]]);
  const todo = [it];

  while (todo.length)
  {
    const p = todo.shift();

    for (const q of next(p))
    {
      if (q === it)
      {
        const chain = [];

        for (let x = p; x; x = back.get(x))
          chain.unshift(x.name);

        return [...chain, it.name];
      }

      if (!back.has(q))
      {
        back.set(q, p);
        todo.push(q);
      }
    }
  }

  return [];
}

// What craft do at the end of this path: choices tried top to bottom (the first that holds wins), then the loop or the route's end.
// Paths are picked in the view or from the list; flags and counts by what sets them.
function pathThenBox(it)
{
  const dir = selected;
  const box = elem('div', { className: 'thenBox' });

  Promise.all([rom.read(dir + '/dat'), readWaves(dir)]).then(([dv, waves]) => {
    if (dir !== selected)
      return;

    const items = parseDAT(dv).items;
    const now = items.find((x) => x.type === 3 && x.index === it.index);
    const t = pathThenGet(dv, now);
    const sources = levelConditionSources(dv, waves);
    const names = [...new Set(items.filter(isFlightPath).map((x) => x.name).filter(Boolean))].sort();
    const broken = pathThenBroken(dv, items, now);
    const cycle = pathCycle(dv, items, now);

    // Always choices go last, so none hides another; the otherwise stays unless an always choice now ends the list.
    const apply = (rows, label) => {
      const order = [...rows.filter((r) => !pathThenAlways(r)), ...rows.filter(pathThenAlways).slice(-1)];

      return editItem(it, (bytes) => pathThenSet(bytes, it, { rows: order, otherwise: t.otherwise ?? 'end' }), `${label}: ${it.name || 'path'}`);
    };

    const setRow = (k, change, label) => apply(t.rows.map((r, i) => (i === k ? { ...r, ...change } : r)), label);

    const pathPick = (k, value) => {
      const s = selectOf([['', 'Pick a path…'], ...names.map((n) => [n, n])], value ?? '', { title: 'The path craft go on to' }, 'is not in this level');

      s.onchange = () => s.value && setRow(k, { names: [s.value] }, 'Then path');

      return [s, rulePathButton((name) => setRow(k, { names: [name] }, 'Then path'), PICK_PATH)];
    };

    const number = (value, title, apply1, props = {}) => {
      const inp = elem('input', { type: 'number', step: 'any', value: +(+value).toFixed(3), title, className: 'thenNumber', ...props });

      inp.onchange = () => Number.isFinite(parseFloat(inp.value)) && apply1(parseFloat(inp.value));

      return inp;
    };

    const rowOf = (r, k) => {
      const row = elem('div', { className: 'thenRow' + (k === broken ? ' bad' : '') });
      const grip = elem('span', { className: 'thenGrip', title: 'Drag to change the order: the first choice that holds wins', draggable: true });

      const kind = selectOf(PATH_THEN_KINDS.map(([v, label]) => [v, label]), r.kind, {
        title: PATH_THEN_KINDS.find(([v]) => v === r.kind)?.[2] ?? '',
        className: 'thenFixed'
      });

      // Three lines, so nothing is squeezed: the kind and its remove button, the condition, then the path.
      const remove = iconButton('close', 'Remove this choice', () => apply(t.rows.filter((_, i) => i !== k), 'Remove choice'));
      const lineEnd = () => elem('span', { className: 'thenBreak' });

      setEditIcon(grip, 'grip');
      remove.classList.add('thenRemove');
      kind.onchange = () => setRow(k, {
        kind: +kind.value,
        a: +kind.value === PATH_THEN.flag ? 0 : r.a,
        b: +kind.value === PATH_THEN.flag ? 1 : r.b
      }, 'Then kind');
      row.append(grip, kind, remove, lineEnd());

      if (r.kind === PATH_THEN.flag)
      {
        const on = selectOf([[1, 'is on'], [0, 'is off']], r.b ? 1 : 0, { title: 'The value the flag must have', className: 'thenFixed' });

        on.onchange = () => setRow(k, { b: +on.value }, 'Then condition');
        row.append(musicSourcePick(sources.flags, r.a, 'flag', 'The mission flag that sends craft on', (v) => setRow(k, { a: v }, 'Then condition')), on, lineEnd());
      }

      if (r.kind === PATH_THEN.counter)
      {
        row.append(
          musicSourcePick(sources.counters, r.a, 'counter', 'The count that sends craft on', (v) => setRow(k, { a: v }, 'Then condition')),
          ' reaches ',
          number(r.b, 'The count it must reach', (v) => setRow(k, { b: Math.max(Math.round(v), 0) }, 'Then condition'), { min: 0, step: 1 }),
          lineEnd()
        );
      }

      if (r.kind === PATH_THEN.pause)
        row.append(number(r.a, 'Seconds to wait', (v) => setRow(k, { a: Math.max(v, 0) }, 'Then wait'), { min: 0 }), ' s', lineEnd());

      if (r.kind === PATH_THEN.repeatN)
        row.append(number(r.a, 'More times to fly this path', (v) => setRow(k, { a: Math.max(Math.round(v), 1) }, 'Then repeat'), { min: 1, step: 1 }), ' more times');

      if (r.kind === PATH_THEN.random)
      {
        for (const [i, n] of r.names.entries())
        {
          const drop = iconButton('close', `Take ${n} out`, () => setRow(k, { names: r.names.filter((_, j) => j !== i) }, 'Then path'));

          row.append(elem('span', {
            className: 'thenName' + (names.includes(n) ? '' : ' bad'),
            title: names.includes(n) ? n : `${n} is not in this level`
          }, n, drop));
        }

        row.append(rulePathButton((name) => setRow(k, { names: [...r.names.filter((n) => n !== name), name] }, 'Then path'), PICK_PATH));
      }
      else if (r.kind !== PATH_THEN.repeatN)
        row.append(...pathPick(k, r.names[0]));

      grip.ondragstart = (e) => e.dataTransfer.setData('text/x-then', String(k));
      row.ondragover = (e) => e.dataTransfer.types.includes('text/x-then') && e.preventDefault();

      row.ondrop = (e) => {
        const from = +e.dataTransfer.getData('text/x-then');
        const rows = t.rows.slice();

        rows.splice(k, 0, ...rows.splice(from, 1));
        apply(rows, 'Reorder choices');
      };

      return row;
    };

    const head = elem('div', { className: 'thenHead', title: 'Where craft go when they reach the end of this path: the first choice that holds wins' }, 'Then');

    // A new choice comes in with its path still to pick. It goes before an always one (which ends the list), as a condition to set then.
    const add = iconButton('add', 'Add a choice', () => {
      const keep = t.rows.filter((r) => !pathThenAlways(r));
      const always = t.rows.filter(pathThenAlways);

      apply([...keep, { kind: always.length ? PATH_THEN.flag : PATH_THEN.go, a: 0, b: 1, names: [] }, ...always], 'Add choice');
    });

    add.disabled = t.rows.length >= 7;

    if (add.disabled)
      add.title = 'A path has room for 7 choices';

    head.append(add);
    box.append(head);

    // A long loop is counted, its paths in the tooltip.
    if (cycle.length)
    {
      const text = cycle.length <= 4 ? `Part of a loop: ${cycle.join(' → ')}` : `Part of a loop through ${cycle.length - 1} paths`;

      box.append(elem('div', { className: 'thenNote', title: `Craft come back to this path: ${cycle.join(' → ')}` }, text));
    }

    box.append(...t.rows.map(rowOf));

    if (broken >= 0)
      box.append(elem('div', { className: 'thenNote bad' }, 'A choice names no path in this level: the game crashes if craft take it'));

    if (t.otherwise !== null)
      box.append(pathLoopRow(it, t, splineLoopBlocked(dv, now)));
  });

  return box;
}

// Stock paths that waves can fly (named by an enemy of a WAVE_FIELDS kind), from every level, for "Copy from another level".
let pathCatalog = null;

async function getPathCatalog()
{
  if (pathCatalog)
    return pathCatalog;

  pathCatalog = [];

  for (const p of [...rom.assets.keys()].filter((p) => /^data\/level\/lv_.\/dat$/.test(p)).sort())
  {
    const dv = await rom.read(p);
    const items = parseDAT(dv).items;
    const kinds = new Map();

    for (const e of items.filter((x) => x.type === 0 && WAVE_FIELDS[x.sub]))
    {
      const path = waveGet(dv, e).path;

      if (!kinds.has(path))
        kinds.set(path, new Set());

      kinds.get(path).add(SUBTYPES[e.sub]);
    }

    for (const s of items.filter((x) => isFlightPath(x) && x.name && kinds.has(x.name)))
      pathCatalog.push({ dir: p.slice(0, -4), name: s.name, index: s.index, kinds: [...kinds.get(s.name)].join(', ') });
  }

  return pathCatalog;
}

// Replaces a path's points (any count from 4; the craft starts at the second and stops at the second-last).
const setPathPoints = (it, points, label) => editItem(it, (bytes) => splineSetPoints(bytes, it, points), `${label}: ${it.name || 'path'}`);

// Adds a path built from stock path src (build = splineCopy or splineNew, starting it at the enemy) and puts the enemy on it.
async function addPathFor(it, src, build, name, label, heading = null)
{
  let dropped = 0;

  await historyGroup(label, async () => {
    const from = u8(await rom.read(src.dir + '/dat')).slice();
    const attack = UNITS_OWN_PATH.has(it.sub) ? await getHoldTemplate() : await getAttackTemplate();
    const s = parseDAT(new DataView(from.buffer)).items.find((x) => x.type === 3 && x.index === src.index);

    await editAsset(selected + '/dat', (bytes) => {
      const r = build(from, s, bytes, { name: uniqueName(bytes, name), at: it.pos, attack, heading });
      const items = parseDAT(new DataView(r.bytes.buffer)).items;

      dropped = r.dropped;

      return npcSetPath(r.bytes, items.find((x) => x.type === 0 && x.index === it.index), items.filter((x) => x.type === 3).at(-1).name);
    });
  });

  await reselect(it.type, it.index);

  return dropped;
}

// Copies a stock path next to the enemy (its first interior point, where the NPC starts, at the enemy).
async function copyPathFor(it, src, quiet = false)
{
  const dropped = await addPathFor(it, src, splineCopy, src.name, `Copy path ${src.name}: ${it.name}`);

  if (dropped && !quiet)
    alert(`${dropped} of ${src.name}'s path events named things in its own level (attack targets, holds) and were left out.`);

  return dropped;
}

// A new straight path from the enemy, on the record of a stock path its kind flies, pointing where the enemy faces unless heading (yaw, radians) says otherwise.
async function newPathFor(it, heading = it.rot ? THREE.MathUtils.degToRad(it.rot[1]) : null)
{
  const cat = await getPathCatalog();
  const src = cat.find((c) => c.kinds.split(', ').includes(SUBTYPES[it.sub])) ?? cat[0];

  return addPathFor(it, src, splineNew, `${it.name || 'Enemy'}_Path`, `New path: ${it.name}`, heading);
}

// The path a wave enemy flies once it appears (its Spawns level event says when). Troopers that spawn scattered (gridSpawn) name the ground-unit area
// they appear in and run around in that field instead.
function waveEnemyRow(it)
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });

  rom.read(dir + '/dat').then((dv) => {
    if (!waveGet(dv, it)?.gridSpawn)
      return row.append('Path ', npcPathSelect(it, dv, '-', 'None (goes for the player)'));

    const areas = parseDAT(dv).items.filter((x) => x.type === 6 && x.sub === 0x16 && x.name).map((x) => x.name);
    const cur = npcPathGet(dv, it);

    const pick = selectOf([
      ...(areas.includes(cur) ? [] : [[cur, `${cur || 'None'} (missing)`]]),
      ...areas.map((n) => [n, n])
    ], cur, { title: 'The ground-unit area it appears in' });

    pick.onchange = () => editItem(it, (b) => npcSetPath(b, it, pick.value), `Area: ${it.name} -> ${pick.value}`, dir);
    row.append('Area ', pick);
  });

  return row;
}

// Brings targets into the level when unit by ({ it, death }) is destroyed: they wait for its death's flag when it has one (what else waits on
// that flag keeps waiting on it), else for a free flag its death now sets.
async function releaseOnDestroyed(dir, dv, waves, by, targets)
{
  const flag = by.death.flag || waveFlagFor(waves, `${by.it.name}_destroyed`, levelUsedFlags(dv));

  await editAsset(dir + '/dat', (b) => {
    if (!by.death.flag)
      unitDeathSet(b, by.it, { flag, value: 1 });

    for (const t of targets)
      unitGateSet(b, t, { flag });
  });
}

// What the level's spawn gates hang on: for each named unit, what destroying it sets, and the trigger areas' enter flags.
function gateSources(dv)
{
  const items = parseDAT(dv).items;
  const units = items.filter((x) => isUnit(x) && x.name).map((x) => ({ it: x, death: unitDeath(dv, x) }));
  const areas = items.filter((x) => isTriggerArea(x) && x.name && x.onEnter?.flag && x.onEnter.value);

  return { items, units, areas };
}

// In words, what a gate waits for: the units whose death or the areas whose entry sets its flag or counter, else the mission's script.
function gateWords(gate, src, exclude)
{
  const or = (list) => {
    const names = list.map((n) => `'${n}'`);

    return names.length > 3 ? `${names.slice(0, 3).join(', ')} or ${names.length - 3} more` : names.join(' or ');
  };

  if (gate.flag)
  {
    const units = src.units.filter((u) => u.it.offset !== exclude && u.death.flag === gate.flag).map((u) => u.it.name);
    const areas = src.areas.filter((a) => a.onEnter.flag === gate.flag).map((a) => a.name);
    const parts = [units.length && `${or(units)} is destroyed`, areas.length && `${or(areas)} is entered`].filter(Boolean);

    return parts.length ? `When ${parts.join(', or ')}` : `When the mission says (flag ${gate.flag})`;
  }

  const counted = src.units.filter((u) => u.it.offset !== exclude && ((u.death.counter === gate.counter && u.death.add) || (u.death.counter2 === gate.counter && u.death.add2))).map((u) => u.it.name);

  if (counted.length === 1 && gate.atLeast <= 1)
    return `When '${counted[0]}' is destroyed`;

  return counted.length ? `After ${gate.atLeast} of ${or(counted)} are destroyed` : `When the mission's count ${gate.counter} reaches ${gate.atLeast}`;
}

// When a unit enters the level (its spawn gate): at the start, when another unit is destroyed (that unit's death then sets the flag it waits
// for), or with a wave; a gate set by several things, counters or the script shows as it is and stays until another choice replaces it.
function appearsInfo(dv, waves, it)
{
  const gate = unitGate(dv, it);
  const src = gateSources(dv);
  const others = src.units.filter((u) => u.it.offset !== it.offset);
  const setters = gate.flag && !gate.counter ? others.filter((u) => u.death.flag === gate.flag) : [];
  const entered = gate.flag ? src.areas.filter((a) => a.onEnter.flag === gate.flag) : [];
  const wave = Object.entries(waves).find(([, f]) => f === gate.flag)?.[0];
  let value = 'keep';

  if (!gate.flag && !gate.counter)
    value = 'start';
  else if (setters.length === 1 && !entered.length)
    value = 'destroyed';
  else if (wave && !setters.length && !entered.length && !gate.counter)
    value = `wave:${gate.flag}`;

  const words = gateWords(gate, src, it.offset);

  const text = {
    start: null,
    destroyed: `Spawns when '${setters[0]?.it.name}' is destroyed`,
    keep: `Spawns ${words[0].toLowerCase()}${words.slice(1)}`
  }[value];

  return { gate, src, others, setters, value, text: text === undefined ? `Spawns when '${wave}' is set` : text };
}

// What a power-up (subtype 0x4C) gives: npcPowerUpUpdate reads its record's +0x6C (0..7) when the player collects it and sets that
// upgrade's bit in the pilot unlocks (0x80130B4C), through the jump table at 0x800A88C8.
const POWER_UP_KIND = 0x6C;
const POWER_UPS = ['Advanced lasers', 'Seeker missiles', 'Seeker torpedoes', 'Seeker cluster missiles', 'Advanced shields', 'Advanced missiles', 'Advanced torpedoes', 'Advanced bombs'];

// The Level events window on a power-up being picked up: the upgrade it gives, saved as it is picked.
function pickupEditor(it)
{
  const dir = selected;
  const box = elem('div', { className: 'levelRules destroyed' }, elem('b', { textContent: `'${it.name || 'this'}' is picked up` }));

  rom.read(dir + '/dat').then((dv) => {
    const kind = dv.getUint32(it.offset + POWER_UP_KIND);
    const pick = selectOf(POWER_UPS.map((n, k) => [k, n]), kind, { title: 'The upgrade the player gets for every craft that can use it' }, `(kind ${kind})`);

    pick.onchange = () => editItem(it, (b) => dvOf(b).setUint32(it.offset + POWER_UP_KIND, +pick.value), `Pick-up: ${it.name} gives ${POWER_UPS[+pick.value]}`, dir);
    box.append(elem('div', { className: 'shotRow' }, 'Give', pick));
  });

  return box;
}

// The Level events window on when a unit spawns: the condition, then for "When an object is destroyed" which object. A new one (isNew)
// changes nothing until Add; an existing one saves each change.
function appearsEditor(it, isNew)
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });
  const box = elem('div', { className: 'levelRules' }, elem('b', { textContent: `'${it.name || 'this'}' spawns` }), row);

  Promise.all([readWaves(dir), rom.read(dir + '/dat')]).then(([waves, dv]) => {
    const info = appearsInfo(dv, waves, it);
    const { gate, src, others, setters } = info;
    const choices = waveChoices(dv, waves);
    const asWave = info.value === 'keep' && gate.flag && !gate.counter && !setters.length && choices.some(([f]) => f === gate.flag);
    const value = isNew ? 'destroyed' : (asWave ? `wave:${gate.flag}` : info.value);

    const pick = selectOf([
      ...(isNew ? [] : [['start', 'At the start']]),
      ...(value === 'keep' ? [['keep', gateWords(gate, src, it.offset)]] : []),
      ...choices.map(([f, n]) => [
        `wave:${f}`,
        Object.values(waves).includes(f) ? `When '${n}' is set` : n.replace(/^Flag (\d+)(.*)$/, 'When flag $1 is set$2')
      ]),
      ['new', 'When a new flag is set…'],
      ['destroyed', 'When an object is destroyed']
    ], value, { title: 'When it enters the level: a flag is set by a trigger area\'s Set flag or a level event' });

    // Which object's destruction spawns it, picked only once "When an object is destroyed" is chosen.
    const who = selectOf([
      ['', 'Pick the object…'],
      ...namedByKind(src.items, (x) => isUnit(x) && x.offset !== it.offset)
    ], value === 'destroyed' && !isNew ? setters[0].it.name : '', { title: 'The object whose destruction spawns this one' });

    const whoBox = searchable(who, 'Search objects');
    const add = elem('button', { textContent: 'Add', title: 'Add this level event' });
    const ready = () => (add.disabled = pick.value === 'destroyed' && !who.value);

    whoBox.hidden = value !== 'destroyed';

    const setter = async () => {
      const by = others.find((u) => u.it.name === who.value);

      if (!by)
        return;

      await releaseOnDestroyed(dir, dv, waves, by, [it]);
      await reselect(it.type, it.index);
    };

    const appearsSet = async (v) => {
      if (v === 'destroyed')
        return setter();

      if (v === 'new')
      {
        const flag = await chooseWave(pick, dir, waves);

        return flag === null ? syncSelPanel() : editItem(it, (b) => unitGateSet(b, it, { flag }), undefined, dir);
      }

      if (v === 'start' || v.startsWith('wave:'))
        return editItem(it, (b) => unitGateSet(b, it, { flag: v === 'start' ? 0 : +v.slice(5) }), undefined, dir);
    };

    const save = (v) => historyGroup(`Appears: ${it.name || 'unit'}`, () => appearsSet(v));

    who.onchange = () => (isNew ? ready() : save('destroyed'));

    pick.onchange = () => {
      const v = pick.value;

      whoBox.hidden = v !== 'destroyed';
      ready();

      if (v === 'destroyed')
        return whoBox.querySelector('input').focus();

      if (!isNew)
        return save(v);
    };

    add.onclick = () => {
      rulesPanelFocus = { ...rulesPanelFocus, isNew: false };
      save(pick.value);
    };

    ready();
    row.append(pick, whoBox);

    if (isNew)
      box.append(add);
  });

  return box;
}

// Several objects at once: a search box over a checklist of the select's options (by kind), "all shown" for a whole search, and one button
// that hands every ticked value to onApply. ticked: the values ticked to begin with (what already applies); the button wakes once the
// ticks differ from them, or when ready() (another part of the window changed). go(value): a row button that selects that object.
function multiPick(pick, verb, onApply, { ticked: start = new Set(), ready = () => false, go = null } = {})
{
  const q = elem('input', { type: 'text', placeholder: 'Search objects' });
  const menu = elem('div', { className: 'pickMenu multi' });
  const all = elem('input', { type: 'checkbox', title: 'Tick every object the search shows' });
  const add = elem('button', { textContent: verb });
  const ticked = new Set(start);
  const changed = () => ticked.size !== start.size || [...ticked].some((v) => !start.has(v));
  const sync = () => (add.disabled = !changed() && !ready());
  const shown = () => [...menu.querySelectorAll('input[data-v]')];

  const render = () => {
    const s = q.value.trim().toLowerCase();
    const objects = new Set(go ? editObjects().map(([, x]) => x.name) : []);

    menu.replaceChildren();

    for (const node of pick.children)
    {
      const group = node.tagName === 'OPTGROUP';
      const hits = (group ? [...node.children] : [node]).filter((o) => o.value && (!s || o.textContent.toLowerCase().includes(s)));

      if (hits.length && group)
        menu.append(elem('b', { textContent: node.label }));

      for (const o of hits)
      {
        const box = elem('input', { type: 'checkbox', checked: ticked.has(o.value) });

        box.dataset.v = o.value;

        box.onchange = () => {
          if (box.checked)
            ticked.add(o.value);
          else
            ticked.delete(o.value);

          sync();
        };

        const row = elem('label', {}, box, elem('span', { textContent: o.textContent }));

        if (go && objects.has(o.value))
          row.append(iconButton('eye', `View ${o.textContent}`, (e) => {
            e.preventDefault();
            viewNamed(o.value);
          }), iconButton('view', `Select ${o.textContent}`, (e) => {
            e.preventDefault();
            go(o.value);
          }));

        menu.append(row);
      }
    }

    all.checked = shown().length > 0 && shown().every((b) => b.checked);
  };

  all.onchange = () => {
    for (const b of shown())
    {
      b.checked = all.checked;
      b.onchange();
    }
  };

  q.oninput = render;
  add.onclick = () => onApply([...ticked]);
  render();
  sync();

  return Object.assign(elem('div', { className: 'searchPick' }, elem('div', { className: 'shotRow' }, q, elem('label', { className: 'allShown' }, all, 'All shown')), menu, add), { sync });
}

// A long select as one search box: it shows the current choice, focusing it lists the others, typing narrows them and Enter picks the
// first. The select stays the value holder, so its change handler runs as before.
function searchable(pick, placeholder)
{
  const q = elem('input', { type: 'text', title: pick.title });
  const menu = elem('div', { className: 'pickMenu', hidden: true });
  const current = () => (pick.value ? pick.selectedOptions[0]?.textContent ?? '' : '');
  let first = null;

  const reset = () => {
    q.value = current();
    q.placeholder = pick.value ? placeholder : (pick.selectedOptions[0]?.textContent ?? placeholder);
    menu.hidden = true;
  };

  const choose = (o) => {
    pick.value = o.value;
    reset();
    q.blur();
    pick.dispatchEvent(new Event('change'));
  };

  const render = () => {
    const s = q.value === current() ? '' : q.value.trim().toLowerCase();

    menu.replaceChildren();
    first = null;

    for (const node of pick.children)
    {
      const group = node.tagName === 'OPTGROUP';
      const hits = (group ? [...node.children] : [node]).filter((o) => o.value && o.value !== pick.value && (!s || o.textContent.toLowerCase().includes(s)));

      if (hits.length && group)
        menu.append(elem('b', { textContent: node.label }));

      for (const o of hits)
      {
        first ??= o;

        // mousedown, so the pick lands before the input's blur closes the list.
        menu.append(elem('button', {
          type: 'button',
          textContent: o.textContent,
          onmousedown: (e) => {
            e.preventDefault();
            choose(o);
          }
        }));
      }
    }

    menu.hidden = !first;
  };

  q.onfocus = () => {
    q.select();
    render();
  };

  q.oninput = render;
  q.onblur = reset;

  q.onkeydown = (e) => {
    if (e.key === 'Enter' && first)
      choose(first);
    else if (e.key === 'Escape')
      q.blur();
  };

  reset();

  return elem('div', { className: 'searchPick' }, q, menu);
}

// What destroying a unit leads to: the objects its death spawns (their spawn gates wait on what it sets) and the in-mission camera
// sequences the level's script plays for it.
function destroyedInfo(dir, dv, it)
{
  const d = unitDeath(dv, it);
  const counts = (c) => c > 0 && c < 0x100;
  const sets = (g) => (d.flag && g.flag === d.flag) || (counts(g.counter) && ((d.add && g.counter === d.counter) || (d.add2 && g.counter === d.counter2)));
  const src = gateSources(dv);
  const spawned = src.units.filter((u) => u.it.offset !== it.offset && sets(unitGate(dv, u.it))).map((u) => u.it);
  const cams = [...new Set(stockRefs(levelScript(dir)).cameras.filter((c) => c.needs.some((n) => !n.not && sets(n))).map((c) => c.name))];
  const by = src.units.find((u) => u.it.offset === it.offset) ?? { it, death: d };

  return { src, spawned, cams, by };
}

// A mod rule that only plays a cutscene when this unit is destroyed: listed and edited with the level's own "when destroyed".
const deathCamRule = (r, name) => r.when === 'destroyed' && r.object === name && r.actions?.length === 1 && r.actions[0].do === 'camera' && Object.keys(r).every((k) => ['when', 'object', 'actions', 'line'].includes(k));

// The Level events window on a unit's "when destroyed": the one cutscene that plays and a checklist of what it spawns (ticked: spawns now).
// Changes wait for Save (Add on a new one). The cutscene is the mission script's own when it has one (a replace line in camera_shots.txt changes it), otherwise a rule's.
function destroyedEditor(it, isNew)
{
  const dir = selected;
  const lv = dir.split('/').pop();
  const box = elem('div', { className: 'levelRules destroyed' }, elem('b', { textContent: `'${it.name || 'this'}' is destroyed` }));

  Promise.all([readWaves(dir), rom.read(dir + '/dat'), readRules(dir), virtualText(SHOT_LINKS)]).then(([waves, dv, doc, shots]) => {
    const { src, spawned, cams, by } = destroyedInfo(dir, dv, it);
    const cameras = src.items.filter((x) => x.type === 0 && x.sub === 0x26 && x.name);
    const camRules = doc.rules.filter((r) => deathCamRule(r, it.name));
    const mission = cams[0];
    const swap = mission ? shotSwapGet(shots ?? '', lv, mission) : null;
    const playing = mission ? (swap ?? mission) : (camRules[0]?.actions[0].camera ?? '');
    const play = selectOf([['', 'None'], ...cameras.map((x) => [x.name, x.name])], playing, { title: 'The cutscene that plays' }, '(missing)');
    const preview = iconButton('play', 'Open the cutscene', () => play.value && previewCutscene(`seq:${dir}:${cameras.find((x) => x.name === play.value).index}`));

    const setPlay = async (cam) => {
      if (mission)
        await editText(SHOT_LINKS, shotSwapSet((await virtualText(SHOT_LINKS)) ?? '', lv, mission, cam), `Cutscene: ${mission} -> ${cam || 'nothing'}`);

      if (!camRules.length && (mission || !cam))
        return;

      const name = await ensureRuleName(dir, it);

      if (!name)
        return;

      const d = await readRules(dir);

      d.rules = d.rules.filter((r) => !deathCamRule(r, name));

      if (!mission && cam)
        d.rules.push({ when: 'destroyed', object: name, actions: [{ do: 'camera', camera: cam }] });

      await writeRules(dir, d, `Cutscene: ${cam || 'none'}`);
    };

    const applySpawns = async (names) => {
      const want = new Set(names);
      const had = new Set(spawned.map((t) => t.name));
      const add = src.items.filter((x) => isUnit(x) && want.has(x.name) && !had.has(x.name));
      const drop = spawned.filter((t) => !want.has(t.name));

      if (add.length)
        await releaseOnDestroyed(dir, dv, waves, by, add);

      if (drop.length)
        await editAsset(dir + '/dat', (b) => drop.forEach((t) => unitGateSet(b, t, {})), `Stop spawning ${drop.map((t) => t.name).join(', ')}`);
    };

    const pick = selectOf([['', ''], ...namedByKind(src.items, (x) => isUnit(x) && x.offset !== it.offset)], '');

    const spawnPick = multiPick(pick, isNew ? 'Add' : 'Save', async (names) => {
      rulesPanelFocus = { ...rulesPanelFocus, isNew: false };

      await historyGroup(`When ${it.name || 'unit'} is destroyed`, async () => {
        await applySpawns(names);

        if (play.value !== playing)
          await setPlay(play.value);
      });

      await reselect(it.type, it.index);
      rulesChanged();
    }, {
      ticked: new Set(spawned.map((t) => t.name)),
      ready: () => play.value !== playing,
      go: (name) => selectNamed(name)
    });

    preview.disabled = !play.value;

    play.onchange = () => {
      preview.disabled = !play.value;
      spawnPick.sync();
    };

    box.append(elem('div', { className: 'shotRow' }, 'Play', searchable(play, 'Search cutscenes'), preview), elem('b', { textContent: 'Spawn' }), spawnPick);
  });

  return box;
}

// The path an enemy or wingman flies: the level's paths, or one copied from another level. none = the "no path" value and its label.
function npcPathSelect(it, dv, none, noneLabel)
{
  const dir = selected;
  const items = parseDAT(dv).items;
  const splines = items.filter((x) => x.type === 3 && x.name);
  const cur = npcPathGet(dv, it) || none;

  // A path event 0x4E with no target sends the craft at the player.
  const triggers = items.filter((x) => x.type === 7);
  const attacks = (s) => (s.events ?? []).some((e) => triggers.find((t) => t.index === e.trigger && t.sub === 0x4E && !t.pathEvent?.target));
  const other = [none, ...splines.map((s) => s.name)].includes(cur) ? [] : [[cur, `${cur} (${cur.startsWith('+') ? 'roam area' : 'missing'})`]];

  const pairs = [
    ...(noneLabel ? [[none, noneLabel]] : []),
    ...splines.map((s) => [s.name, s.name + (attacks(s) ? ' (then attacks the player)' : '')]),
    ...other,
    ['__new', 'New path'],
    ['__copy', 'Copy from another level…']
  ];

  const path = selectOf(pairs, cur, { title: 'The path it flies from where it appears' });

  // searchable lists no empty value, so a "none" of '' keeps the plain dropdown.
  const box = noneLabel && !none ? path : searchable(path, 'Path');

  path.onchange = async () => {
    if (path.value === '__new')
      return newPathFor(it);

    if (path.value !== '__copy')
      return editItem(it, (bytes) => npcSetPath(bytes, it, path.value), `Path: ${it.name} -> ${path.value}`, dir);

    const cat = await getPathCatalog();
    const level = (c) => missionNames[parseInt(c.dir.split('_').pop(), 36)] ?? c.dir.split('/').pop();
    const search = elem('input', { type: 'search', placeholder: 'Search paths, levels or craft' });

    const from = selectOf(cat.map((c, k) => [
      k,
      `${level(c)}: ${c.name} (${c.kinds})`
    ]), null, { size: 12, title: 'A stock flight path to copy into this level' });

    // Typing narrows the list; Esc puts the path picker back.
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();

      for (const o of from.options)
        o.hidden = !!q && !o.text.toLowerCase().includes(q);
    };

    search.onkeydown = (e) => {
      if (e.key === 'Escape')
        syncSelPanel();
    };

    from.onchange = () => copyPathFor(it, cat[+from.value]);
    box.replaceWith(elem('div', { className: 'pathCopy' }, search, from));
    search.focus();
  };

  return box;
}

const PICK_UNIT = {
  tip: 'Pick the target by clicking it in the view',
  prompt: 'Click the unit to attack in the view. Esc cancels',
  targets: () => [
    ...root.children.filter((o) => o.userData.placedItem && o.visible),
    ...visibleMarkers().filter((m) => m.userData.item && isUnit(m.userData.item))
  ],
  accepts: isUnit
};

// A fly order can only head for a region or an area with a radius; the game sends it at the player for anything else (func_800F5A30).
const PICK_AREA = {
  tip: 'Pick the place by clicking it in the view',
  prompt: 'Click the region or area to fly to in the view. Esc cancels',
  targets: () => visibleMarkers().filter((m) => m.userData.item && PICK_AREA.accepts(m.userData.item)),
  accepts: (it) => it.type === 6 || (it.type === 7 && it.radius != null)
};

// none: the value for "no target" ("-" makes the craft drop the target it has) and its wording.
const ORDER_TARGETS = {
  0x20: { none: ['-', 'Nobody (drops its target)'], kind: PICK_UNIT, title: 'The unit this order sends the craft after' },
  0x4E: { none: ['', 'The player'], kind: PICK_AREA, title: 'Where this order sends the craft' }
};

// What an attack order sends the unit after, on the side it is not on (the unit's Side), once its named target is gone (updateNpcEventTimer
// targets a named unit first while it is alive); categories 7-10 are 0-3 with a flag not yet traced.
const ORDER_CATEGORIES = [
  [0, 'The player'],
  [1, 'Ground units'],
  [2, 'Craft'],
  [3, 'Buildings and turrets'],
  [4, 'Everything on the other side'],
  [5, 'Special targets'],
  [6, 'Only the target named below']
];

// A label and a dropdown for one numeric field of a level item. read(dv, it) gives the value (null hides the row); options is a
// [value, label] list or a function of the current value; write(bytes, it, value) returns the edited DAT; undo(label) names the step.
function itemFieldRow(it, { label, title, options, read, write, undo })
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });

  rom.read(dir + '/dat').then((dv) => {
    const cur = read(dv, it);

    if (cur === null)
      return;

    const pairs = typeof options === 'function' ? options(cur) : options;
    const box = selectOf(pairs, cur, { title });

    box.onchange = () => editItem(it, (b) => write(b, it, +box.value), undo(pairs.find(([v]) => String(v) === box.value)[1]), dir);
    row.append(label, box);
  });

  return row;
}

const orderCategoryRow = (it) => itemFieldRow(it, {
  label: 'Goes after',
  title: 'What the unit goes after once the target named below is gone, or with none named',
  options: (cur) => (ORDER_CATEGORIES.some(([v]) => v === cur) ? ORDER_CATEGORIES : [
    [cur, `${ORDER_CATEGORIES[cur - 7]?.[1] ?? 'Category ' + cur} (variant)`],
    ...ORDER_CATEGORIES
  ]),
  read: orderCategoryGet,
  write: orderCategorySet,
  undo: (v) => `Attack order: ${v}`
});

// A unit's side: which units its attack orders go after, which side shoots it, its radar colour and whether destroying it is a kill.
const UNIT_SIDES = [[0, 'Rebel'], [1, 'Imperial'], [2, 'Civilian']];

const sideRow = (it) => itemFieldRow(it, {
  label: 'Side',
  title: 'The side it fights on',
  options: UNIT_SIDES,
  read: unitSideGet,
  write: unitSideSet,
  undo: (v) => `Side: ${it.name || SUBTYPES[it.sub]} -> ${v}`
});

function orderTargetRow(it)
{
  const { none, kind, title } = ORDER_TARGETS[it.sub];
  const names = [...new Set(editObjects().filter(([, x]) => kind.accepts(x) && x.name).map(([, x]) => x.name))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const pairs = [none, ...names.map((n) => [n, n])];
  const box = selectOf(pairs, it.pathEvent.target || none[0], { title }, (v) => v);

  const set = async (name) => {
    await editAsset(selected + '/dat', (bytes) => orderSetTarget(bytes, it, name), `Order target: ${name || none[1]}`);
    await reloadLevel(selected);
    select(editObjects().find(([, x]) => x.type === it.type && x.index === it.index)?.[0] ?? null);
  };

  box.onchange = () => set(box.value);

  const row = elem('div', { className: 'shotRow' });

  row.append('Target', box, rulePathButton(set, kind));

  return row;
}

// The path a wingman spawn or path-only unit flies; noneLabel names the no-path choice, left out for units that must have a path.
function npcPathRow(it, noneLabel)
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });
  const set = (name) => editItem(it, (bytes) => npcSetPath(bytes, it, name), `Path: ${it.name} -> ${name}`, dir);

  rom.read(dir + '/dat').then((dv) => row.append('Path ', npcPathSelect(it, dv, '', noneLabel), rulePathButton(set)));

  return row;
}

// The craft a wingman flies, its own whatever the player picked.
function wingmanCraftRow(it)
{
  const dir = selected;
  const row = elem('div', { className: 'shotRow' });

  rom.read(dir + '/dat').then((dv) => {
    const now = parseDAT(dv).items.find((x) => x.type === 0 && x.index === it.index);
    const pick = selectOf(WINGMAN_CRAFT.map((name, n) => [n, name]), wingmanCraftGet(dv, now), { title: 'The craft this wingman flies' }, 'is not a wingman craft');

    pick.onchange = () => editItem(it, (bytes) => wingmanCraftSet(bytes, parseDAT(dvOf(bytes)).items.find((x) => x.type === 0 && x.index === it.index), +pick.value), `Craft: ${it.name} -> ${WINGMAN_CRAFT[+pick.value]}`, dir);
    row.append('Craft ', pick);
  });

  return row;
}

// ---- Routes: a selected flight path's linked pieces drawn as one, an arrow where each link joins (grey when it is taken under a condition),
// a ball at each end (amber: a choice there names no path and no event sends the craft off first, a crash; grey otherwise) and a + past each end ----
let routeViz = null;
let routeArrows = [];
let routeDrawn = 0;
const routeLineMat = new THREE.LineBasicMaterial({ color: 0xffe08a, depthTest: false, transparent: true });
const routeEndMats = [0xffb020, 0xc8ccd4].map((color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.6 }));
const routeAddMat = new THREE.MeshBasicMaterial({ color: 0x5ad07a, depthTest: false, transparent: true });
const routeEditMat = new THREE.LineBasicMaterial({ color: 0x4ac0e8, depthTest: false, transparent: true });

async function showRoute()
{
  routeViz?.removeFromParent();
  routeViz = null;
  routeArrows = [];

  const s = sel;
  const drawn = ++routeDrawn;

  if (!s || editMode !== 'paths' || !isFlightPath(s.it) || !s.it.name || s.pathNode)
    return;

  const [dv, waves] = await Promise.all([rom.read(selected + '/dat'), readWaves(selected)]);

  // A newer selection or redraw while the DAT was read draws instead.
  if (sel !== s || drawn !== routeDrawn)
    return;

  const items = parseDAT(dv).items;
  const r = splineRoute(dv, items, items.find((x) => x.type === 3 && x.index === s.it.index));
  const sources = levelConditionSources(dv, waves);
  const v = (p) => new THREE.Vector3(...p);
  const g = new THREE.Group();

  for (const p of r.pieces)
    g.add(Object.assign(new THREE.Line(new THREE.BufferGeometry().setFromPoints(new THREE.CatmullRomCurve3(p.points.map(v), false, 'centripetal').getPoints(p.points.length * 12)), p.index === s.it.index ? routeEditMat : routeLineMat), {
      renderOrder: 9,
      userData: { piece: p.index }
    }));

  for (const l of r.links)
  {
    const [a, b] = [v(l.to.points[1]), v(l.to.points[2])];

    // A steady size on screen (sizeCorners scales it with distance); hovering it names the link.
    const arrow = new THREE.ArrowHelper(b.sub(a).normalize(), a, 4, l.cond ? 0x8a8f9a : 0xffffff, 2, 1.4);

    arrow.userData.link = `${l.from.name} → ${l.to.name}: ${pathThenText(l.row, sources)}`;
    routeArrows.push(arrow);

    arrow.traverse((o) => {
      o.renderOrder = 10;

      if (o.material)
        o.material.depthTest = false;
    });

    g.add(arrow);
  }

  // The + sits a short step on from the end along the last leg; it goes in with the point handles so it picks and lights up like them.
  for (const e of r.ends)
  {
    const [a, b] = [v(e.item.points.at(-3)), v(e.item.points.at(-2))];
    const ball = new THREE.Mesh(cornerGeo, routeEndMats[+!(e.broken && !e.events)]);
    const add = new THREE.Mesh(cornerGeo, routeAddMat);

    ball.position.copy(b);
    ball.scale.setScalar(1.8);
    ball.renderOrder = 9;
    g.add(ball);
    add.position.copy(b).addScaledVector(b.clone().sub(a).normalize(), THREE.MathUtils.clamp(a.distanceTo(b) * 0.5, 2, 20));
    add.renderOrder = 10;
    add.userData.extend = e.item.index;
    s.o.parent.add(add);
    corners.push(add);
  }

  g.name = 'route';
  g.userData = { pieces: [...r.pieces].map((p) => p.name), arrows: r.links.length, ends: r.ends.map((e) => ({ name: e.item.name, events: e.events })) };
  s.o.parent.add(g);
  routeViz = g;
}

// Redraws a path's line on its marker `o`, and its piece of the route, from it.points while a point is dragged.
function redrawPathLine(o, it)
{

  const curve = (off) => new THREE.CatmullRomCurve3(it.points.map((p) => new THREE.Vector3(...p).sub(off)), false, 'centripetal').getPoints(it.points.length * 12);

  for (const [line, off] of [
    [o.children.find((c) => c.isLine), o.position],
    [routeViz?.children.find((c) => c.userData.piece === it.index), new THREE.Vector3()]
  ])
  {
    if (!line)
      continue;

    line.geometry.setFromPoints(curve(off));
    line.geometry.computeBoundingSphere();
  }
}

// Moves point k of a path (dragged from `from`). A joined end, the travel point beside a link within 1 unit of the other piece's, drags
// that piece's end (travel and outer point) along, for every piece it joins, in one step.
async function movePathPoint(it, k, from, label)
{
  const dv = await rom.read(selected + '/dat');
  const items = parseDAT(dv).items;
  const { links } = splineRoute(dv, items, items.find((x) => x.type === 3 && x.index === it.index));
  const d = it.points[k].map((x, a) => x - from[a]);
  const near = (p) => Math.hypot(...p.map((x, a) => x - from[a])) <= 1;
  const moved = new Map([[it.index, it.points]]);

  const shift = (p, ks) => {
    const pts = moved.get(p.index) ?? p.points.map((q) => q.slice());

    for (const j of ks)
      pts[(j + pts.length) % pts.length] = pts[(j + pts.length) % pts.length].map((x, a) => x + d[a]);

    moved.set(p.index, pts);
  };

  for (const l of links.filter((x) => x.from !== x.to))
  {
    if (k === it.points.length - 2 && l.from.index === it.index && near(l.to.points[1]))
      shift(l.to, [0, 1]);

    if (k === 1 && l.to.index === it.index && near(l.from.points.at(-2)))
      shift(l.from, [-2, -1]);
  }

  await editAsset(selected + '/dat', (bytes) => [...moved].reduce((b, [index, pts]) => splineSetPoints(b, parseDAT(dvOf(b)).items.find((x) => x.type === 3 && x.index === index), pts), bytes), `${label}: ${it.name || 'path'}`);
  await reselect(it.type, it.index);
}

// The + past a route's end: a new piece carries the route on from there, selected so its points can be dragged at once.
async function extendPath(index)
{
  const attack = await getAttackTemplate();
  let added = null;

  await editAsset(selected + '/dat', (bytes) => {
    const r = splineExtend(bytes, index, attack);

    added = r.index;

    return r.bytes;
  }, 'Extend route');
  await reselect(3, added);

  return added;
}
