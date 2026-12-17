'use strict';

// Level rules: the rules panel and its pickers, objective arrows, flags and the level events list.
// What setting a flag does besides spawning units, from the level's own data: music regions it switches or lets play (their when and gate
// conditions), path points and trigger areas that wait for it, objective arrows it shows, and the mission script's cutscenes that need it.
function flagReaders(dir, dv, flag)
{
  const items = parseDAT(dv).items;
  const out = [];
  const music = items.filter((x) => x.type === 6 && x.sub === 0x10 && dv.getUint32(x.offset + 8) >= 0xA4);
  const named = (x) => `'${x.name || 'unnamed'}'`;

  for (const m of music)
  {
    if (dv.getInt32(m.offset + 0x94) === flag)
      out.push(`switches music region ${named(m)} to its action song`);

    if (dv.getInt32(m.offset + 0x84) === flag)
      out.push(`lets music region ${named(m)} play`);
  }

  const points = items.filter((x) => x.pathEvent?.flag === flag).length;
  const areas = items.filter((x) => isTriggerArea(x) && x.requires?.flag === flag).map((x) => x.name || 'unnamed');
  const arrows = items.filter((x) => x.waypoint?.flag === flag).length;
  const cams = [...new Set(stockRefs(levelScript(dir)).cameras.filter((c) => c.needs.some((n) => !n.not && n.flag === flag)).map((c) => c.name))];

  if (points)
    out.push(`lets ${points} path point${points > 1 ? 's' : ''} act`);

  if (areas.length)
    out.push(areas.length === 1 ? `lets '${areas[0]}' trigger` : listed('lets these trigger', areas));

  if (arrows)
    out.push(`shows ${arrows} objective arrow${arrows > 1 ? 's' : ''}`);

  if (cams.length)
    out.push(listed('lets the mission play', cams));

  // The stock mission rules that read the flag (a mod level plays its template's), by their first line.
  const stock = (stockRefs(levelScript(dir)).flagReads.get(flag) ?? []).map((r) => `'${stockRuleLabel(levelScript(dir), r)}'`);

  if (stock.length)
    out.push(`is read by the stock mission's ${andList(stock.slice(0, 3))}${stock.length > 3 ? ` (+${stock.length - 3} more)` : ''}`);

  return out;
}

// A rule's first line in rules.txt, which names it to a modder ("when flag 26", "every frame").
const ruleHead = (r) => rulesScriptWrite({ rules: [r] }).split('\n')[0];

// A rule's actions in rules.txt, without its first line and "end".
const ruleBody = (r) => rulesScriptWrite({ rules: [r] }).trimEnd().split('\n').slice(1, -1).join('\n');

// A stock rule as a modder reads it: its first line, and for a named rule ("when run stock_…") what runs it and how long after.
function stockRuleLabel(doc, r)
{
  if (r.when !== 'run')
    return ruleHead(r);

  const all = (list) => list.flatMap((a) => [a, ...all(a.actions ?? [])]);
  const by = (doc?.rules ?? []).map((c) => [c, all(c.actions ?? []).find((a) => a.do === 'run' && a.name === r.name)]).find(([, a]) => a);

  return by ? `${ruleHead(r)} (from '${stockRuleLabel(doc, by[0])}'${by[1].after ? `, ${by[1].after} s later` : ''})` : ruleHead(r);
}

// What entering a trigger area does on its own (its cutscene, what it destroys, the wave or flag it starts), in words; parts are empty when it does none. A stock flag names the units waiting for it.
function enteredParts(dir, dv, it, waves, shots)
{
  const lv = dir.split('/').pop();
  const cam = it.name ? shotLinkGet(shots, lv, it.name)?.camera : null;
  const gone = it.name ? shotDestroyGet(shots, lv, it.name) : [];
  const flag = it.onEnter?.value ? it.onEnter.flag : 0;
  const wave = Object.entries(waves).find(([, f]) => f === flag)?.[0];
  const waiting = flag ? gateSources(dv).units.filter((u) => unitGate(dv, u.it).flag === flag).map((u) => u.it.name) : [];
  let starts = null;

  if (wave)
    starts = `set '${wave}'`;
  else if (waiting.length)
    starts = listed('spawn', waiting);
  else if (flag)
  {
    const readers = flagReaders(dir, dv, flag);

    starts = readers.length ? `set flag ${flag}, which ${readers.join(' and ')}` : `set flag ${flag}`;
  }

  return { cam, gone, flag, parts: [cam && `play '${cam}'`, gone.length && listed('destroy', gone), starts].filter(Boolean) };
}

// The Level events window on what entering a trigger area does: its cutscene, what it destroys and the wave it starts, all at once.
// An open one saves each change; a new one (isNew) holds them until Add.
function enteredEditor(it, isNew)
{
  const dir = selected;
  const box = elem('div', { className: 'levelRules destroyed' }, elem('b', { textContent: `'${it.name || 'this'}' is entered` }));

  Promise.resolve().then(() => {
    const rows = { shot: shotLinkRow, destroy: destroyRow, wave: waveTriggerRow };

    const add = elem('button', { textContent: 'Add', title: 'Add this level event', disabled: true });
    const picked = new Map();
    let go = false;

    // The rows save on change; here a change is held (caught before the row sees it) until Add, then replayed in order, each save awaited.
    const stage = (row) => {
      row.addEventListener('change', (e) => {
        if (go)
          return;

        e.stopPropagation();
        picked.set(e.target, row);
        add.disabled = ![...picked.keys()].some((t) => t.type === 'checkbox' || (t.value && t.value !== '0'));
      }, true);

      return row;
    };

    add.onclick = async () => {
      go = true;
      rulesPanelFocus = { ...rulesPanelFocus, isNew: false };

      for (const [t, row] of picked)
      {
        t.dispatchEvent(new Event('change'));
        await row.saving;
      }
    };

    // Every part shows at once: an open event saves each change, a new one holds them for its Add.
    if (isNew)
      return box.append(...Object.values(rows).map((r) => stage(r(it))), add);

    box.append(...Object.values(rows).map((r) => r(it)));
  });

  return box;
}

// ---- Level rules (layout A): "When…" boxes on the selected area, path point or unit, and level-wide ones in Level settings ----
const rulesFolderOf = (dir) => modLevelOf(dir)?.folder ?? dir.split('/').pop();

// rules.txt, or an older mod's rules.json until the first save converts it.
async function readRules(dir)
{
  const folder = rulesFolderOf(dir);
  const text = await virtualText(RULES_PATH(folder));

  return text ? rulesScriptParse(text) : rulesParse(await virtualText(RULES_JSON_PATH(folder)));
}

// Key order and the reader's line numbers aside, the same rules.
const rulesKey = (doc) => JSON.stringify(doc.rules.map(({ line, ...r }) => r), (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v));

const rulesStayJson = new Set();

// Every level object name the level's rules refer to, present or not.
const ruleNames = async (dir) => new Set((await readRules(dir)).rules.flatMap((r) => ruleRefs(r, ruleExt).map((x) => x.name)));

// Saves as rules.txt and empties an older rules.json. Rules with something the script cannot say (a "who") stay in rules.json.
async function writeRules(dir, doc, label)
{
  const folder = rulesFolderOf(dir);
  const text = rulesScriptWrite(doc);
  const json = await virtualText(RULES_JSON_PATH(folder));

  if (rulesKey(rulesScriptParse(text)) !== rulesKey(doc))
  {
    if (!rulesStayJson.has(folder))
      alert(`Some of ${folder}'s rules came from an older rules.json and use fields the rules script cannot hold, so they stay in rules.json.`);

    rulesStayJson.add(folder);

    return editText(RULES_JSON_PATH(folder), rulesWrite(doc), label);
  }

  await historyGroup(label, async () => {
    await editText(RULES_PATH(folder), text, label);

    if (json)
      await editText(RULES_JSON_PATH(folder), '', label);
  });
}

// The stock mission scripts (and the names they look up) are in the mission overlay; a mod level with its own objectives runs none of them,
// so there only the main code's lookups (the player start and the like, used by every level) count.
const MISSION_OVERLAY_ROM = 0xA5D30;

const scriptFinds = (name, dir = selected) => {
  const end = modLevelOf(dir)?.objectives?.length ? MISSION_OVERLAY_ROM : BLOB_START;

  return !!name && nameUses(romBytes.subarray(0, end), name, 0, 0) > 0;
};

// Renames an object; its rules, camera shot lines and every DAT reference (datRenameItem) follow. Throws a modder-facing reason when it
// can't. Returns how many of each moved.
async function renameObject(it, name, dir = selected)
{
  const old = it.name;
  const moved = { rules: 0, shots: 0, npcs: 0, triggers: 0, links: 0 };
  const lv = dir.split('/').pop();

  if (!/^[!-~]{1,47}$/.test(name))
    throw new Error('A name is 1 to 47 letters, digits or symbols, with no spaces');

  if (old === name)
    return moved;

  if (scriptFinds(old, dir))
    throw new Error(`The game looks "${old}" up by name, so it can't be renamed`);

  if ((await levelItems(dir)).some((x) => x.name === name))
    throw new Error(`"${name}" is already used in this level`);

  await historyGroup(`Name ${name}`, async () => {
    await editAsset(dir + '/dat', (b) => {
      const { bytes, ...r } = datRenameItem(b, it, name);

      Object.assign(moved, r);

      return bytes;
    }, `Name ${name}`);

    if (!old)
      return;

    const doc = await readRules(dir);

    moved.rules = rulesRename(doc, old, name, ruleExt);

    if (moved.rules)
      await writeRules(dir, doc, `Rules: ${old} -> ${name}`);

    const shots = shotRename(await virtualText(SHOT_LINKS), lv, old, name);

    moved.shots = shots.n;

    if (shots.n)
      await editText(SHOT_LINKS, shots.text, `Camera shots: ${old} -> ${name}`);
  });

  if (selected === dir)
    await reselect(it.type, it.index);

  return moved;
}

const levelScripts = new Map();

// What a stock level's own script does, read from the ROM once per level. Levels of the player's own have none.
// A level's stock mission rules (stockRules), read once: a mod level plays its template's, unless it has objectives of its own, which run none.
function levelScript(dir)
{
  const mod = dir && modLevelOf(dir);

  if (mod?.objectives?.length)
    return null;

  const id = stockDir(dir)?.match(/\/lv_([0-9a-k])$/)?.[1];

  if (id && !levelScripts.has(id))
    levelScripts.set(id, stockRules(romBytes, parseInt(id, 36)));

  return levelScripts.get(id) ?? null;
}

const ARROW_FIELDS = { show: ['flag', 'counter', 'atLeast'], hide: ['hideFlag', 'hideCounter', 'below'] };

const ARROW_MODES = {
  show: { always: 'Always', units: 'After units are destroyed', area: 'After an area is entered', mission: 'When the mission says' },
  hide: { always: 'Never', units: 'When units are destroyed', area: 'When an area is entered', mission: 'When the mission says' }
};

// One side of an arrow as the modder sees it. managed: only rules drive it, so an edit can reuse its counter or flag.
function arrowCond(w, part, dv, doc, dir)
{
  const [flagKey, counterKey] = ARROW_FIELDS[part];
  const flag = w[flagKey];
  const counter = w[counterKey];

  if (!flag && !counter)
    return { mode: 'always', units: [], areas: [], flag, counter };

  const src = arrowSources(dv, doc, flag, counter);
  const script = levelScript(dir);
  const scripted = script && !(flag && counter) ? scriptUnits(script, dv, flag, counter) : null;
  const units = scripted ?? src.units;
  const named = flag && counter ? 'mission' : (src.areas.length ? 'area' : (units.length ? 'units' : 'mission'));

  return { mode: named, units, areas: src.areas, flag, counter, managed: src.managed && !scripted && named !== 'mission' };
}

const arrowOwnsRule = (r, flag, counter) => (r.when === 'destroyed' || r.when === 'enter') && r.actions?.length === 1 && ((counter && r.actions[0].do === 'counter' && r.actions[0].counter === counter) || (flag && r.actions[0].do === 'flag' && r.actions[0].flag === flag));

// Sets one side of an arrow: names are the units or the area. The rules that count them and the arrow's numbers change as one undo step.
async function arrowSet(it, part, mode, names, reload = true)
{
  const dir = selected;

  await historyGroup('Objective arrow', async () => {
    const named = [];

    for (const n of mode === 'units' ? names : [])
    {
      const unit = (await levelItems(dir)).find((x) => x.name === n && isUnit(x));
      const name = unit && (await ensureRuleName(dir, unit));

      if (name)
        named.push(name);
    }

    const dv = await rom.read(dir + '/dat');
    const doc = await readRules(dir);
    const items = parseDAT(dv).items;
    const now = items.find((x) => x.type === 7 && x.index === it.index);
    const w = { ...now.waypoint };
    const [flagKey, counterKey, countKey] = ARROW_FIELDS[part];
    const old = arrowCond(w, part, dv, doc, dir);
    const shared = items.some((x) => x !== now && x.waypoint && ((old.flag && [x.waypoint.flag, x.waypoint.hideFlag].includes(old.flag)) || (old.counter && [
      x.waypoint.counter,
      x.waypoint.hideCounter
    ].includes(old.counter))));
    const owned = old.managed && !shared;

    if (owned)
      doc.rules = doc.rules.filter((r) => !arrowOwnsRule(r, old.flag, old.counter));

    const ruleNumbers = (kind) => doc.rules.flatMap((r) => (r.actions ?? []).filter((a) => a.do === kind).map((a) => a[kind]));

    const free = (used) => {

      for (let n = 128; n >= 1; n--)
        if (!used.has(n))
          return n;

      throw new Error('This level has no free counters left');
    };

    let flag = 0;
    let counter = 0;
    let count = 0;

    if (mode === 'units' && named.length)
    {
      counter = owned && old.counter ? old.counter : free(new Set([...levelUsedObjectiveSlots(dv).counters, ...ruleNumbers('counter')]));
      count = named.length;
      named.forEach((object) => doc.rules.push({ when: 'destroyed', object, actions: [{ do: 'counter', counter, add: 1 }] }));
    }

    if (mode === 'area' && names.length)
    {
      const waves = await readWaves(dir);

      flag = owned && old.flag ? old.flag : free(new Set([...levelUsedFlags(dv), ...ruleNumbers('flag'), ...Object.values(waves)]));
      doc.rules.push({ when: 'enter', object: names[0], actions: [{ do: 'flag', flag, value: 1 }] });
    }

    Object.assign(w, { [flagKey]: flag, [counterKey]: counter, [countKey]: count });
    await writeRules(dir, doc, 'Objective arrow');

    const write = (bytes) => arrowWrite(bytes, now, w);

    await (reload ? editItem(now, write, 'Objective arrow', dir) : editAsset(dir + '/dat', write, 'Objective arrow'));
  });

  rulesChanged();
}

// Before an item is deleted: arrows waiting on a unit stop counting it, a side waiting on an area goes back to its default, and arrows following it stay put. A deleted arrow takes its rules with it. Call inside the delete's undo step.
async function arrowsForget(dir, gone)
{
  const state = async () => {

    const dv = await rom.read(dir + '/dat');

    return { dv, doc: await readRules(dir), items: parseDAT(dv).items };
  };

  const start = await state();

  if (gone.waypoint)
  {
    for (const part of ['show', 'hide'])
      if (arrowCond(gone.waypoint, part, start.dv, start.doc, dir).managed)
        await arrowSet(gone, part, 'always', [], false);

    return;
  }

  // A shared name stays in use by the objects left behind.
  if (!gone.name || start.items.filter((x) => x.name === gone.name).length > 1)
    return;

  for (const { index } of start.items.filter((x) => x.waypoint))
    for (const part of ['show', 'hide'])
    {
      const { dv, doc, items } = await state();
      const arrow = items.find((x) => x.type === 7 && x.index === index);
      const cond = arrowCond(arrow.waypoint, part, dv, doc, dir);

      // A stock kill count only needs its target lowered.
      if (cond.mode === 'units' && cond.units.includes(gone.name) && cond.counter && !cond.managed && cond.units.length > 1)
      {
        const d = unitDeath(dv, gone);
        const key = ARROW_FIELDS[part][2];
        const count = arrow.waypoint[key] - Math.max(1, d.counter === cond.counter ? d.add : d.add2);

        await editAsset(dir + '/dat', (bytes) => arrowWrite(bytes, arrow, { ...arrow.waypoint, [key]: count }), 'Objective arrow');
      }
      else if (cond.mode === 'units' && cond.units.includes(gone.name))
        await arrowSet(arrow, part, 'units', cond.units.filter((n) => n !== gone.name), false);

      if (cond.mode === 'area' && cond.areas.includes(gone.name))
        await arrowSet(arrow, part, 'always', [], false);
    }

  for (const arrow of (await state()).items.filter((x) => x.waypoint?.follow === gone.name))
    await editAsset(dir + '/dat', (bytes) => arrowWrite(bytes, arrow, { ...arrow.waypoint, follow: '' }), 'Objective arrow target');
}

// The selected arrow's target and when it shows and hides, in names only: the flags and counters are picked here.
function arrowPanel(it)
{
  const dir = selected;
  const box = elem('div', { className: 'arrowPanel' });
  const pending = {};

  const condRow = (part, cond, items) => {

    const mode = pending[part] ?? cond.mode;
    const modes = Object.entries(ARROW_MODES[part]).filter(([k]) => k !== 'mission' || cond.mode === 'mission');
    const pick = selectOf(modes, mode, { title: part === 'show' ? 'When the arrow starts pointing here' : 'When the arrow stops pointing here' });
    const out = [elem('div', { className: 'shotRow' }, part === 'show' ? 'Shows ' : 'Hides ', pick)];

    pick.onchange = () => {
      if (pick.value === 'always')
        return arrowSet(it, part, 'always', []);

      pending[part] = pick.value;
      render();
    };

    if (mode === 'units')
    {
      const units = pending[part] ? [] : cond.units;

      const chips = units.map((n) => elem('button', {
        className: 'objChip',
        textContent: n,
        title: 'Remove',
        onclick: () => arrowSet(it, part, 'units', units.filter((x) => x !== n))
      }));

      const add = selectOf([
        ['', 'Add a unit…'],
        ...namedByKind(items, (x) => isUnit(x) && !units.includes(x.name))
      ], '', { title: 'A unit that has to be destroyed' });

      add.onchange = () => add.value && arrowSet(it, part, 'units', [...units, add.value]);
      out.push(elem('div', { className: 'arrowChips' }, ...chips, add));
    }

    if (mode === 'area')
    {
      const areas = items.filter((x) => x.name && x.onEnter).map((x) => [x.name, x.name]);
      const area = selectOf([['', 'Pick an area…'], ...areas], pending[part] ? '' : (cond.areas[0] ?? ''), { title: 'The area that has to be entered' });

      area.onchange = () => area.value && arrowSet(it, part, 'area', [area.value]);
      out.push(area);
    }

    return out;
  };

  const render = async () => {

    const [dv, doc] = await Promise.all([rom.read(dir + '/dat'), readRules(dir)]);
    const items = parseDAT(dv).items;
    const now = items.find((x) => x.type === 7 && x.index === it.index);

    if (!now?.waypoint)
      return;

    const w = now.waypoint;

    const follow = selectOf([
      ['', 'Nothing, stays here'],
      ...namedByKind(items, isUnit)
    ], w.follow, { title: 'A unit the arrow keeps pointing at as it moves' });

    follow.onchange = () => editItem(now, (bytes) => arrowWrite(bytes, now, { ...w, follow: follow.value }), 'Objective arrow target', dir);

    box.replaceChildren(
      elem('div', { className: 'shotRow' }, 'Follows ', follow),
      ...condRow('show', arrowCond(w, 'show', dv, doc, dir), items),
      ...condRow('hide', arrowCond(w, 'hide', dv, doc, dir), items)
    );
  };

  render();
  liveRuleViews.add({ box, render });

  return box;
}

// The object a rule attaches to needs a unique name; unnamed or shared ones get one, unless the stock script finds it by name.
// Rules already on a shared name stay on it: in game they fire for every object of that name, not just this one.
async function ensureRuleName(dir, it)
{
  const dv = await rom.read(dir + '/dat');
  const items = parseDAT(dv).items;

  if (it.name && items.filter((x) => x.name === it.name).length === 1)
    return it.name;

  if (scriptFinds(it.name, dir))
  {
    alert(`"${it.name}" is shared with another object and the game looks it up by name, so it cannot be renamed for a rule.`);

    return null;
  }

  const bytes = u8(dv);
  const ruled = await ruleNames(dir);
  const name = uniqueName(bytes, it.name || (it.pathEvent ? 'rule_point' : (it.type === 7 ? 'rule_area' : 'rule_unit')), ruled);

  await editAsset(dir + '/dat', (b) => datNameItem(b, it, name), `Name ${name}`);

  return name;
}

// A picker for one rule parameter, filled from the level; returns the element. set(value) stores it.
async function rulePicker(p, value, set, ctx)
{
  const sel = (opts, cls) => {
    const s = selectOf([['', 'Pick…'], ...opts], value ?? '', { className: cls ?? '' }, '(missing)');

    s.onchange = () => set(s.value === '' ? undefined : (/^(voice|song|jingle|enemyKind|objective|number|flag)$/.test(p.picker) ? +s.value : s.value));

    return s;
  };

  const items = ctx.items;
  const named = (f) => items.filter((it) => it.name && f(it)).map((it) => [it.name, it.name]);

  if (p.picker === 'area')
    return sel(named((it) => it.type === 7 && it.onEnter && !it.pathEvent), 'obj');

  if (p.picker === 'path')
    return sel(named((it) => it.type === 3), 'obj');

  if (p.picker === 'pathPoint')
    return sel(named((it) => it.pathEvent), 'obj');

  if (p.picker === 'unit')
    return sel(namedByKind(items, p.sideSwitch ? (it) => isUnit(it) && unitSwitchesSide(it) : isUnit), 'obj');

  if (p.picker === 'camera')
    return sel(named((it) => it.type === 0 && it.sub === 0x26), 'obj');

  if (p.picker === 'song')
    return soundPick(sel(songChoices()), 'Song', playSong);

  if (p.picker === 'jingle')
    return soundPick(sel(jingleChoices()), 'Jingle', (n) => playSong(jingleSong(+n)));

  if (p.picker === 'enemyKind')
    return sel(ENEMY_GROUPS.flatMap(([, subs]) => subs.filter((s) => WAVE_FIELDS[s]).map((s) => [s, SUBTYPES[s]])));

  if (p.picker === 'unitSide')
    return sel([['rebel', 'Rebel'], ['imperial', 'Imperial'], ['civilian', 'Civilian']]);

  if (p.picker === 'objective')
    return sel((modLevelOf(ctx.dir)?.objectives ?? []).map((o, i) => [i + 1, `${i + 1}: ${o.text}`]));

  if (p.picker === 'voice') {
    const s = elem('select');

    await fillVoiceSelect(s);
    s.value = value != null ? String(value) : '';
    s.onchange = () => set(s.value === '' ? undefined : +s.value);

    return soundPick(s, 'Voice line', playVoice);
  }

  if (p.picker === 'recording')
  {
    const name = value || `rule_${Math.random().toString(36).slice(2, 8)}`;
    const rec = recordingControls(`mod/assets/level/${rulesFolderOf(ctx.dir)}/${name}`, 'rule', (has) => has && value !== name && set(name));

    return elem('div', null, rec.row, rec.note);
  }

  // A variable name, suggesting the ones the level's rules already set.
  if (p.picker === 'variable')
  {
    const list = elem('datalist', { id: 'ruleVars' + Math.random().toString(36).slice(2, 8) });
    const inp = elem('input', { value: value ?? '', placeholder: 'variable', title: 'A name the rules can check, like bridge_held' });

    list.append(...(ctx.variables ?? []).map((v) => new Option(v)));
    inp.setAttribute('list', list.id);
    inp.onchange = () => set(inp.value.trim() || undefined);

    return elem('span', null, inp, list);
  }

  const kind = p.picker === 'text' ? 'text' : 'number';
  const inp = elem('input', { type: kind, value: value ?? '', placeholder: p.label ?? p.key, min: 0, step: p.picker === 'seconds' ? 0.5 : 1 });

  inp.onchange = () => set(inp.value === '' ? undefined : (kind === 'text' ? inp.value : +inp.value));

  return inp;
}

const optGroup = (label, opts) => elem('optgroup', { label }, ...opts.map(([v, t]) => new Option(t, v)));

// Named objects passing f, one option group per kind (a level can name hundreds), each name once.
function namedByKind(items, f)
{
  const groups = new Map();
  const seen = new Set();

  for (const it of items.filter((x) => x.name && f(x) && !seen.has(x.name)))
  {
    seen.add(it.name);

    const kind = SUBTYPES[it.sub] ?? 'Other';

    groups.set(kind, [...(groups.get(kind) ?? []), [it.name, it.name]]);
  }

  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([kind, opts]) => optGroup(kind, opts.sort((a, b) => a[1].localeCompare(b[1]))));
}

// The in-mission cue table's songs as [song id, name], one each.
const songChoices = () => [...new Map(parseMusicCues(romBytes).cues.map((c) => [c.song, c.name])).entries()];

// A sound cue (triggerSoundCueByType) plays one of 8 short songs: initSoundCueRequest reads cue n's song id at 0x8010B304 + 2n and ignores n >= 8.
const jingleSong = (n) => {

  const at = 0x8010B304 - 0x800A5130 + 0xA5D30;

  return (romBytes[at + n * 2] << 8) | romBytes[at + n * 2 + 1];
};

const jingleChoices = () => {

  const names = new Map(parseSongTable(romBytes).map((s) => [s.id, s.name]));

  return [...Array(8).keys()].map((n) => [n, `${n}: ${names.get(jingleSong(n)) ?? `song ${jingleSong(n)}`}`]);
};

// What the mods in the game folder offer: rule actions and custom whens (mods/<id>/rules_ext.json), and menu keys and conditions (menuExtParse over
// mods/<id>/roguesq_menu.json and mod.json); ask = pick the folder if none is granted.
let ruleExt = [];
let menuExt = [];

async function loadRuleExt(ask)
{
  let dir = ask ? await gameFolder().catch(() => null) : await idbKv('readonly', (s) => s.get('gameDir')).catch(() => null);

  if (!ask && dir && (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted')
    dir = null;

  const mods = dir && (await dir.getDirectoryHandle('mods').catch(() => null));

  if (!mods)
    return false;

  const out = [];
  const menus = [];

  // A folder mod keeps its files in its folder, a .nrm code mod in its zip; one that does not read is skipped.
  for await (const [name, h] of mods.entries())
  {
    const nrm = h.kind === 'file' && name.toLowerCase().endsWith('.nrm');

    if (h.kind !== 'directory' && !nrm)
      continue;

    const id = nrm ? name.slice(0, -4) : name;
    const zip = nrm && (await h.getFile().then((f) => f.arrayBuffer()).then((b) => zipUnpack(new Uint8Array(b)), () => null));

    if (nrm && !zip)
      continue;

    const dec = new TextDecoder();
    const text = (file) => (zip ? Promise.resolve(zip.has(file) ? dec.decode(zip.get(file)) : null) : h.getFileHandle(file).then((x) => x.getFile()).then((f) => f.text(), () => null));
    const [rules, menu, manifest] = await Promise.all([text('rules_ext.json'), text('roguesq_menu.json'), text('mod.json')]);

    if (rules)
      out.push(...rulesExtParse(rules, id));

    menus.push(...menuExtParse(menu, manifest, id));
  }

  ruleExt = out;
  menuExt = menus;
  rulesChanged();

  if (mode === 'menus' && menuSel)
    showMenu(menuSel);

  return true;
}

// Every shown rules view re-renders after any rules write, so none edits a stale copy of the file.
const liveRuleViews = new Set();

function rulesChanged() {
  stopRulePathPick();

  for (const v of liveRuleViews)
    (v.box.isConnected ? v.render() : liveRuleViews.delete(v));
}

function stopRulePathPick()
{
  if (!rulePathPick)
    return;

  $('selInfo').textContent = rulePathPick.info;
  rulePathPick.button.classList.remove('on');
  rulePathPick = null;
  attachGizmo();
}

const PICK_PATH = {
  tip: 'Pick the path by clicking it in the view',
  prompt: 'Click a flight path in the view. Esc cancels',
  targets: () => visibleMarkers(),
  accepts: (it) => it.type === 3
};

// Picks a named object by clicking it in the view. The move handles go away meanwhile, or a click near them would grab them.
function rulePathButton(set, kind = PICK_PATH)
{
  const button = iconButton('place', kind.tip, () => {
    if (rulePathPick?.button === button)
      return stopRulePathPick();

    objSetPick(null);
    stopPlacing();
    stopRulePathPick();
    rulePathPick = { set, button, kind, info: $('selInfo').textContent };
    button.classList.add('on');
    gizmo.detach();
    $('selInfo').textContent = kind.prompt;
  });

  return button;
}

function rulePathClick(e)
{
  let o = pick(e, rulePathPick.kind.targets())?.object;

  while (o && !o.userData.item && !o.userData.placedItem)
    o = o.parent;

  // The selected path's route draws over the paths it runs through, so a click on one of its pieces picks that path.
  const piece = routeViz && pick(e, routeViz.children.filter((c) => c.userData.piece !== undefined))?.object.userData.piece;
  const onRoute = piece !== undefined && editObjects().findLast(([, x]) => x.type === 3 && x.index === piece && !x.pathEvent)?.[1];
  const it = onRoute && rulePathPick.kind.accepts(onRoute) ? onRoute : (o?.userData.placedItem ?? o?.userData.item);

  if (!it?.name || !rulePathPick.kind.accepts(it))
    return;

  const { set } = rulePathPick;

  stopRulePathPick();
  set(it.name, [e.clientX, e.clientY]);
}

const PICK_COND = {
  tip: 'Add a check on an object by clicking it in the view',
  prompt: 'Click a unit or trigger area in the view. Esc cancels',
  targets: () => [...PICK_UNIT.targets(), ...visibleMarkers().filter((m) => m.userData.item && isTriggerArea(m.userData.item))],
  accepts: (it) => isUnit(it) || (it.type === 7 && it.onEnter && !it.pathEvent)
};

// What each named object of the level is, for the rules script's checks and completion.
function ruleObjectKinds(items)
{
  const out = new Map();

  for (const it of items.filter((x) => x.name))
  {
    if (it.pathEvent)
      out.set(it.name, 'path');
    else if (it.type === 7 && it.onEnter)
      out.set(it.name, 'area');
    else if (it.type === 0 && it.sub === 0x26)
      out.set(it.name, 'camera');
    else if (isUnit(it))
      out.set(it.name, 'unit');
  }

  return out;
}

// The "only if" box of a rule (or the condition of a "Conditions become true" rule), with a pick-in-view button that adds a check.
function ruleCondRow(r, kinds, ctx, save)
{
  const prefix = ctx.variables.size ? [...ctx.variables].map((v) => `set ${v} 1`).join('\n') + '\n' : '';
  const head = prefix + 'when true: ';
  const own = r.when === 'true';

  const box = codeBox({
    value: r.if ?? '',
    placeholder: own ? 'destroyed(gate) and kills >= 3' : 'Only if… (optional)',
    title: own ? 'The rule fires as soon as this is true' : 'The rule only fires while this is true',
    check: (t) => (t.trim() || own ? condCheck(t, ctx) : []),

    complete: (t, c) => {
      const out = rulesComplete(head + t, head.length + c, { objects: kinds, ext: ctx.ext });

      return { ...out, from: out.from - head.length, to: out.to - head.length };
    },

    onChange: (t) => {
      if (t.trim())
        r.if = t.trim();
      else
        delete r.if;

      save('Rule: only if');
    }
  });

  // A picked object offers the checks its kind has; the chosen one is added to the box ("and" before it unless the text ends in one).
  const pick = rulePathButton((name, at) => {
    const t = box.text().trimEnd();

    if (t.endsWith('('))
      return box.insert(name);

    const add = (check) => box.insert((t && !/\b(and|or|not)$/.test(t) ? ' and ' : (t ? ' ' : '')) + check);

    const checks = kinds.get(name) === 'area'
      ? [['has been entered', `entered(${name})`], ['has not been entered', `not entered(${name})`]]
      : [
        ['is destroyed', `destroyed(${name})`],
        ['is not destroyed', `not destroyed(${name})`],
        ['health is below 50%', `health(${name}) < 50`],
        ['health is at least 50%', `health(${name}) >= 50`]
      ];

    toggleAddMenu(pick, checks.map(([label, check]) => [`'${name}' ${label}`, check, () => add(check)]), at);
  }, PICK_COND);

  return elem('div', { className: 'cond' }, box, pick);
}

// A new action of that kind; Spawn starts from the last one made, on a flight path of this level.
function newRuleAction(type, items)
{
  if (type !== 'spawn')
    return { do: type };

  const paths = items.filter((x) => isFlightPath(x) && x.name);

  return { do: 'spawn', ...lastSpawn, path: paths.some((x) => x.name === lastSpawn.path) ? lastSpawn.path : paths.at(-1)?.name };
}

// The level events that name it: its own rules and the ones whose conditions or actions point at it.
const rulesNaming = (doc, it) => (it.name ? doc.rules.map((r, i) => [r, i]).filter(([r]) => r.object === it.name || ruleRefs(r, ruleExt).some((x) => x.name === it.name)) : []);

// owner: { kind: 'area' | 'path' | 'unit', it } on a selected object, or { kind: 'level' } in the Level events window. all: every rule
// naming it.it, focus: the index of the rule to show first.
function rulesSection(owner) {
  const dir = selected;
  const box = elem('div', { className: 'rulesBox' });

  const render = async () => {
    // A rebuild would take the caret out of a condition being typed; it runs once the box loses focus.
    if (document.activeElement?.classList.contains('codeText') && box.contains(document.activeElement))
      return box.addEventListener('focusout', () => setTimeout(render), { once: true });

    const [doc, dv] = await Promise.all([readRules(dir), rom.read(dir + '/dat')]);
    const items = parseDAT(dv).items;
    const variables = [...new Set(doc.rules.flatMap((r) => (r.actions ?? []).filter((a) => (a.do === 'set' || a.do === 'add' || a.do === 'countDown') && a.variable).map((a) => a.variable)))];
    const ctx = { dir, items, variables };
    const own = !!modLevelOf(dir)?.objectives?.length;
    const kinds = ruleObjectKinds(items);
    const condCtx = { objects: kinds, objectives: own, variables: new Set(variables), modChecks: ruleExt.length ? modChecksOf(ruleExt) : null, ext: ruleExt };
    const whens = RULE_WHENS.filter((w) => w.on === owner.kind && (own || !w.objectives));
    const broken = new Set(rulesBroken(doc, items, ruleExt).map((b) => `${b.rule}:${b.field}`));

    // Level events also list rules whose object was deleted, so they can be pointed at another one or removed.
    const orphan = (i) => owner.kind === 'level' && broken.has(`${i}:object`);
    const custom = owner.kind === 'level' ? ruleExt.filter((e) => e.kind === 'event') : [];
    const theirs = (r) => owner.all && r.object !== owner.it.name;

    const mine = owner.all
      ? rulesNaming(doc, owner.it)
      : doc.rules.map((r, i) => [r, i]).filter(([r, i]) => orphan(i) || (owner.kind === 'level' && r.when === 'custom') || (whens.some((w) => w.when === r.when) && (owner.kind === 'level' || r.object === owner.it.name)));
    const save = (label) => writeRules(dir, doc, label).then(rulesChanged);
    const fromMods = custom.length ? [optGroup('From mods', custom.map((e) => [`custom:${e.name}`, `${e.label} (${e.mod})`]))] : [];

    const setWhen = (r, value) => {
      const c = value.startsWith('custom:');

      r.when = c ? 'custom' : value;

      if (c)
        r.custom = value.slice(7);
      else
        delete r.custom;
    };

    box.replaceChildren(elem('b', { className: 'rulesHead', textContent: 'When…' }));

    for (const [r, i] of owner.only != null ? mine.filter(([, k]) => k === owner.only) : mine)
    {
      const rule = elem('div', { className: 'rule' + (i === owner.focus ? ' focus' : '') });
      const head = elem('div', { className: 'when' });
      const on = RULE_WHENS.find((x) => x.when === r.when)?.on;
      const whenPairs = (orphan(i) || theirs(r) ? RULE_WHENS.filter((x) => x.on === on) : whens).map((x) => [x.when, x.label]);
      const w = selectOf([...whenPairs, ...fromMods], r.when === 'custom' ? `custom:${r.custom}` : r.when, null, () => `${r.custom} (needs a mod)`);

      w.onchange = () => {
        setWhen(r, w.value);
        save('Rule: when');
      };

      const every = elem('input', { type: 'checkbox', checked: !!r.every, title: 'Every time (otherwise only the first time)' });

      every.onchange = () => ((r.every = every.checked), save('Rule: every time'));

      const del = iconButton('delete', 'Remove rule', () => (doc.rules.splice(i, 1), save('Remove rule')));

      head.append(w);

      // Another object's rule that points at this one says whose it is.
      if (theirs(r) && r.object)
        head.append(elem('small', { textContent: `on ${r.object}` }));

      if (orphan(i))
        head.append(await rulePicker({ picker: on === 'path' ? 'pathPoint' : on }, r.object, (v) => ((r.object = v), save('Rule: object')), ctx));

      for (const p of RULE_WHENS.find((x) => x.when === r.when)?.params ?? [])
        head.append(await rulePicker(p, r[p.key], (v) => ((r[p.key] = v), save('Rule: ' + p.key)), ctx));

      const ev = elem('label');

      ev.append(every, ' every time');
      head.append(ev, del);
      rule.append(head, ruleCondRow(r, kinds, condCtx, save));

      if (broken.has(`${i}:object`))
        rule.append(elem('small', { className: 'warn', textContent: `"${r.object}" is gone: pick another or remove the rule.` }));

      const extActs = ruleExt.filter((e) => e.kind === 'action');

      const actChoices = [
        ...RULE_ACTIONS.filter((x) => own || !x.objectives).map((x) => [x.do, x.label]),
        ...(extActs.length ? [optGroup('From mods', extActs.map((e) => [e.name, `${e.label} (${e.mod})`]))] : [])
      ];

      for (const [k, a] of (r.actions ?? []).entries())
      {
        const row = elem('div', { className: 'act' });
        const kind = selectOf(actChoices, a.do, null, '(needs a mod)');

        kind.onchange = () => ((r.actions[k] = newRuleAction(kind.value, items)), save('Rule: action'));

        const rm = iconButton('delete', 'Remove action', () => (r.actions.splice(k, 1), save('Remove action')));

        // The action and its remove button on one line, its settings indented under it.
        const params = elem('div', { className: 'actParams' });

        row.append(elem('div', { className: 'actHead' }, kind, rm), params);

        for (const p of RULE_ACTIONS.find((x) => x.do === a.do)?.params ?? extActs.find((e) => e.name === a.do)?.params ?? [])
        {
          const set = (v) => {
            a[p.key] = v;

            if (a.do === 'spawn')
              lastSpawn[p.key] = v;

            save('Rule: ' + p.key);
          };

          const el = await rulePicker(p, a[p.key], set, ctx);

          if (broken.has(`${i}:actions.${k}.${p.key}`))
            el.classList.add('bad');

          // A created wave is already in the level, so changing these would do nothing.
          el.disabled = a.do === 'spawn' && !!a.flag;
          params.append(el);

          if (p.picker === 'path' && !el.disabled)
            params.append(rulePathButton(set));
        }

        if (a.do === 'spawn')
          params.append(spawnWaveButton(a, dir, () => save('Spawn wave')));

        params.hidden = !params.children.length;
        rule.append(row);
      }

      if (r.actions?.length)
        rule.append(elem('div', { className: 'actSep' }));

      const addAct = selectOf([['', '+ Add action'], ...actChoices], '', { className: 'addAct' });

      addAct.onchange = () => ((r.actions ??= []).push(newRuleAction(addAct.value, items)), save('Add action'));
      rule.append(addAct);
      box.append(rule);
    }

    const add = selectOf([['', '+ Add rule'], ...whens.map((x) => [x.when, x.label]), ...fromMods], '', { className: 'addRule' });

    add.onchange = async () => {
      const r = { actions: [] };

      setWhen(r, add.value);

      if (owner.kind !== 'level')
      {
        const name = await ensureRuleName(dir, owner.it);

        if (!name)
          return;

        r.object = name;
        owner.it = { ...owner.it, name };

        const d = await readRules(dir);

        d.rules.push(r);
        await writeRules(dir, d, 'Add rule');
        Object.assign(owner, { focus: d.rules.length - 1, shown: false });
        await reselect(owner.it.type, owner.it.index);

        return rulesChanged();
      }

      doc.rules.push(r);
      Object.assign(owner, { focus: doc.rules.length - 1, shown: false });

      // A new level event is the window's only rule: once added it opens as that one.
      if (owner.only != null)
        return save('Add rule').then(() => openRulesPanel({ kind: 'level', focus: doc.rules.length - 1 }));

      save('Add rule');
    };

    if (whens.length && !(owner.only >= 0))
      box.append(add);

    if (owner.focus != null && !owner.shown)
    {
      owner.shown = true;
      box.querySelector('.rule.focus')?.scrollIntoView({ block: 'nearest' });
    }
  };

  liveRuleViews.add({ box, render });
  render();

  return box;
}

// Events mode with nothing selected: the level-wide rules, then every object rule of the level, one row per object.
function levelRulesPanel()
{
  const dir = selected;
  const box = elem('div', { className: 'levelRules' });
  const fromMods = elem('button', { title: 'Offer the actions and events of the native mods in the game folder (each mod\'s rules_ext.json)' });

  setEditIcon(fromMods, 'upload');
  fromMods.append('Mod actions…');
  fromMods.hidden = !window.showDirectoryPicker;
  fromMods.onclick = () => loadRuleExt(true).then((ok) => ok || alert('No mods folder found in the game folder'));

  const script = elem('div', { className: 'ruleScript' });
  let code = null;

  // The whole rules.txt in one box; an older rules.json shows as script and becomes rules.txt on the first save.
  const renderScript = async () => {
    const folder = rulesFolderOf(dir);
    const [text, doc, dv] = await Promise.all([virtualText(RULES_PATH(folder)), readRules(dir), rom.read(dir + '/dat')]);
    const value = text || rulesScriptWrite(doc);

    const items = parseDAT(dv).items;

    Object.assign(scriptCtx, {
      objects: ruleObjectKinds(items),
      fixedSide: new Set(items.filter((it) => it.name && isUnit(it) && !unitSwitchesSide(it)).map((it) => it.name)),
      objectives: !!modLevelOf(dir)?.objectives?.length,
      ext: ruleExt.length ? [...ruleExt, ...CRAFT_RULE_EXT] : null
    });

    if (code)
      return code.setValue(value);

    code = codeBox({
      value,
      rows: 18,
      title: 'The level\'s rules as text: when … [if …], one action a line, end',
      check: (t) => rulesScriptCheck(t, scriptCtx),
      complete: (t, c) => rulesComplete(t, c, scriptCtx),

      onChange: async (t) => {
        await historyGroup('Rules script', async () => {
          await editText(RULES_PATH(folder), t, 'Rules script');

          if (await virtualText(RULES_JSON_PATH(folder)))
            await editText(RULES_JSON_PATH(folder), '', 'Rules script');
        });

        rulesChanged();
      }
    });

    script.replaceChildren(code);
  };

  const scriptCtx = {};

  box.append(fromMods, script);
  liveRuleViews.add({ box: script, render: renderScript });
  renderScript();

  return box;
}

// focus: { kind, it, focus } opens the window on one object's level events (its own and those that point at it), that rule first.
let rulesPanelFocus = null;

// Outlines the event in the object's list that the Level events window has open.
function markOpenRule()
{
  const f = $('rulesPanel').hidden || rulesPanelFocus?.isNew || rulesPanelFocus?.it?.offset !== sel?.it?.offset ? null : rulesPanelFocus;

  for (const b of $('linksPanel').querySelectorAll('button.item'))
    b.classList.toggle('on', (f?.flag ? b.ruleIndex?.includes(`flag:${f.flag}`) : f?.focus != null && b.ruleIndex?.includes(f.focus)) ?? false);
}

function openRulesPanel(focus = null)
{
  rulesPanelDir = selected;
  rulesPanelFocus = focus;

  // The window opens beside the list it came from; with no list it sits in the usual corner.
  if (focus || levelEventsOn)
    $('linksPanel').after($('rulesPanel'));
  else
    $('levelPanel').before($('rulesPanel'));

  $('rulesPanel').querySelector('.rulesPanelHead b').textContent = focus?.isNew ? 'New level event' : (focus ? 'Level event' : 'All your rules as text');

  if (focus?.flag)
    $('rulesBody').replaceChildren(flagEditor(focus.flag));
  else if (focus?.kind === 'level' && !focus.it)
    $('rulesBody').replaceChildren(elem('div', { className: 'levelRules' }, rulesSection({
      kind: 'level',
      only: focus.isNew ? -1 : focus.focus,
      focus: focus.focus
    })));
  else if (focus?.focus === 'destroyed')
    $('rulesBody').replaceChildren(destroyedEditor(focus.it, focus.isNew));
  else if (focus?.focus === 'entered')
    $('rulesBody').replaceChildren(enteredEditor(focus.it, focus.isNew));
  else if (focus?.focus === 'pickup')
    $('rulesBody').replaceChildren(pickupEditor(focus.it));
  else if (focus?.focus === 'appears')
    $('rulesBody').replaceChildren(appearsEditor(focus.it, focus.isNew));
  else if (focus)
  {
    $('rulesBody').replaceChildren(elem('div', { className: 'levelRules' }, elem('b', { textContent: focus.it.name || '(unnamed)' }), rulesSection({ ...focus, all: true })));
  }
  else
    $('rulesBody').replaceChildren(levelRulesPanel());

  $('rulesPanel').hidden = false;
  markOpenRule();

  if (window.showDirectoryPicker)
    loadRuleExt(false);
}

setEditIcon($('btnRules'), 'globe');
$('btnRules').append('Level-wide events');
$('btnRules').removeAttribute('aria-label');

$('btnRules').onclick = () => {
  levelEventsOn = !levelEventsOn;
  syncSelPanel();
};

setEditIcon($('rulesClose'), 'close');

$('rulesClose').onclick = () => {
  $('rulesPanel').hidden = true;
  markOpenRule();
};

// A spawn action's wave: count copies of the kind on the path, waiting for a free flag the action raises.
function spawnWaveButton(a, dir, done) {
  const b = elem('button', {
    textContent: a.flag ? 'Wave ready' : 'Create wave',
    title: a.path || a.flag ? 'Adds the enemies to the level, waiting off-stage until this action brings them in' : 'Pick a flight path first'
  });

  b.disabled = !!a.flag || !a.kind || !a.count || !a.path;

  b.onclick = async () => {
    const t = await enemyTemplate(a.kind);
    const items = await levelItems(dir);
    const path = items.find((x) => x.type === 3 && x.name === a.path);

    if (!t || !path)
      return;

    const waves = await readWaves(dir);
    const name = `rule_${a.path}_${Object.keys(waves).length + 1}`;
    const flag = waveFlagFor(waves, name, levelUsedFlags(await rom.read(dir + '/dat')));

    if (!flag)
      return alert('No free mission flag left in this level');

    const tdv = await rom.read(t.dir + '/dat');
    const rec = new Uint8Array(tdv.buffer, tdv.byteOffset + t.item.offset, tdv.getUint32(t.item.offset + 8)).slice();

    await historyGroup(`Spawn wave ${name}`, async () => {
      await addWave(dir, waves, name, flag);

      for (let n = 0; n < Math.min(a.count, 8); n++) {
        await editAsset(dir + '/dat', (bytes) => {
          const out = datAddEnemy(bytes, rec, [path.pos[0] + n * 3, path.pos[1], path.pos[2]]);
          const enemy = parseDAT(new DataView(out.buffer)).items.filter((x) => x.type === 0).at(-1);
          const waved = waveSet(out, enemy, { flag, path: a.path });
          const side = UNIT_SIDES.find(([, label]) => label.toLowerCase() === a.side)?.[0];

          // waveSet writes the path name into the record, which can move it.
          return side === undefined ? waved : unitSideSet(waved, parseDAT(new DataView(waved.buffer, waved.byteOffset, waved.byteLength)).items.filter((x) => x.type === 0).at(-1), side);
        }, `Spawn wave ${name}`);
      }

      a.flag = flag;
      await done();
    });

    if (sel)
      await reselect(sel.it.type, sel.it.index);
    else
      await reloadLevel(dir);
  };

  return b;
}

// Who sets off a trigger area: the player or a named unit of the level (a stock list of several stays as it is until changed).
const whoLabel = (names) => names.map((a) => (a === 'ply' ? 'The player' : a)).join(', ') || 'Nothing';

// The trigger area's own section above its level events: what enters it to set it off, the player and any of the level's units, ticked
// as they are now; Save writes the list.
function triggerSection(it)
{
  const box = elem('div', { className: 'eventList' }, elem('div', { className: 'rulesPanelHead' }, elem('b', { textContent: 'Event trigger' })));

  rom.read(selected + '/dat').then((dv) => {
    const pick = selectOf([['ply', 'The player'], ...namedByKind(parseDAT(dv).items, (x) => isUnit(x) || (x.type === 0 && x.sub === 0x27))], '');

    const who = multiPick(pick, 'Save', (names) => editItem(it, (b) => triggerSetActivators(b, it, names), `Entered by: ${it.name || 'trigger'} -> ${whoLabel(names)}`), {
      ticked: new Set(it.activators ?? []),
      go: (n) => n !== 'ply' && selectNamed(n)
    });

    box.append(elem('small', { className: 'dim', textContent: 'Entered by' }), who);
  });

  return box;
}

// The flags the level's objects link: for each, what sets it (an area entered, a unit destroyed) and the units that wait for it.
function levelFlags(dv)
{
  const src = gateSources(dv);
  const flags = new Map();
  const at = (k) => flags.get(k) ?? flags.set(k, { setBy: [], spawns: [] }).get(k);

  for (const a of src.areas)
    at(a.onEnter.flag).setBy.push({ it: a, how: 'entered' });

  for (const u of src.units)
  {
    if (u.death.flag && u.death.value)
      at(u.death.flag).setBy.push({ it: u.it, how: 'destroyed' });

    const g = unitGate(dv, u.it);

    if (g.flag && !g.counter)
      at(g.flag).spawns.push(u.it);
  }

  return flags;
}

// The Level event window on one flag: its name (a wave name, kept in waves.json), what sets it and what it spawns, with + Spawn for more.
function flagEditor(flag)
{
  const dir = selected;
  const box = elem('div', { className: 'levelRules destroyed' });

  Promise.all([readWaves(dir), rom.read(dir + '/dat')]).then(([waves, dv]) => {
    const name = Object.entries(waves).find(([, x]) => x === flag)?.[0] ?? '';
    const { setBy, spawns } = levelFlags(dv).get(flag) ?? { setBy: [], spawns: [] };
    const label = name ? `'${name}'` : `Flag ${flag}`;

    const input = elem('input', {
      type: 'text',
      value: name,
      placeholder: `Name flag ${flag}, e.g. Rebel pilots found`,
      title: 'A name for this flag, shown wherever the level uses it'
    });

    const chip = (t) => elem('button', { className: 'chip', textContent: t.name, title: `Select ${t.name}`, onclick: () => reselect(t.type, t.index) });

    const edit = async (change, what) => {
      await editAsset(dir + '/dat', change, what);
      await reloadLevel(dir);
      rulesChanged();
      openRulesPanel({ kind: 'level', flag });
    };

    input.onchange = async () => {
      const next = Object.fromEntries(Object.entries(waves).filter(([, x]) => x !== flag));
      const n = input.value.trim();

      if (n && next[n])
        return alert(`"${n}" already names flag ${next[n]}`);

      await writeJson(wavesPath(dir), n ? { ...next, [n]: flag } : next, n ? `Name flag ${flag}: ${n}` : `Unname flag ${flag}`, 1);
      rulesChanged();
      openRulesPanel({ kind: 'level', flag });
    };

    box.append(elem('b', { textContent: `${label} is set` }), elem('label', { className: 'shotRow' }, 'Name', input));

    for (const s of setBy)
      box.append(elem('div', { className: 'shotRow' }, s.how === 'entered' ? 'Set when entered:' : 'Set when destroyed:', chip(s.it)));

    // What the stock mission does with the flag (a mod level plays its template's): the rules that set it, and what a rule it starts does.
    const refs = stockRefs(levelScript(dir));
    const body = (r) => rulesScriptWrite({ rules: [r] }).trim().split('\n').slice(1, -1).map((l) => l.trim());

    for (const r of refs.flagSets.get(flag) ?? [])
      box.append(elem('div', { className: 'shotRow dim', textContent: `Stock mission sets it: ${stockRuleLabel(levelScript(dir), r)}` }));

    for (const r of refs.flagReads.get(flag) ?? [])
    {
      const lines = body(r);
      const starts = r.when === 'flagIs' && r.value === flag;
      const said = starts ? `: ${lines.slice(0, 3).join(', ')}${lines.length > 3 ? ` (+${lines.length - 3} more)` : ''}` : '';

      box.append(elem('div', {
        className: 'shotRow dim',
        textContent: starts ? `When set, the stock mission${said}` : `The stock mission tests it in ${stockRuleLabel(levelScript(dir), r)}`
      }));
    }

    const items = parseDAT(dv).items;
    const had = new Set(spawns.map((t) => t.name));
    const pick = selectOf([['', ''], ...namedByKind(items, isUnit)], '');

    // Ticked: spawns when the flag is set; unticking one puts it in the level from the start.
    const spawnPick = multiPick(pick, 'Save', (names) => {
      const want = new Set(names);
      const changes = items.filter((x) => isUnit(x) && want.has(x.name) !== had.has(x.name));

      return edit((bytes) => changes.forEach((t) => unitGateSet(bytes, t, want.has(t.name) ? { flag } : {})), `Spawns when ${label} is set`);
    }, { ticked: had, go: (n) => selectNamed(n) });

    box.append(elem('b', { textContent: 'Spawn' }), spawnPick);
  });

  return box;
}

// The level's own events (mission start, timers, objectives, mod events, and rules whose object was deleted, in red) as a list like an
// object's: grouped by trigger and searchable. One opens in the window beside it; + starts a new one; the script button shows them as text.
function levelEventsList()
{
  const dir = selected;
  const row = elem('div', { className: 'eventList' });
  const search = elem('input', { type: 'search', placeholder: 'Search level events' });
  const list = elem('div', { className: 'eventList' });
  const whenText = (r) => RULE_WHENS.find((w) => w.when === r.when)?.label ?? r.custom ?? r.when;
  const thenText = (r) => (r.actions ?? []).map((a) => `then ${(RULE_ACTIONS.find((x) => x.do === a.do)?.label ?? a.do).toLowerCase()}`).join(' ');

  search.oninput = () => {
    const q = search.value.trim().toLowerCase();

    for (const b of list.querySelectorAll('button.item, details.stock'))
      b.hidden = !!q && !b.textContent.toLowerCase().includes(q);

    // The folded flags open while a search matches one of them.
    for (const g of list.querySelectorAll('details.stockFlags'))
    {
      g.open = !!q && [...g.querySelectorAll('button.item')].some((b) => !b.hidden);
      g.hidden = !!q && !g.open;
    }
  };

  let asText = !!stored('rs64.rulesScript', false);
  let text = null;

  const textBtn = iconButton('script', 'Show these as text (rules.txt): every rule your mod adds to this level', () => {
    asText = !asText;
    store('rs64.rulesScript', asText);
    render();
  });

  const render = () => Promise.all([rom.read(dir + '/dat'), readRules(dir), readWaves(dir)]).then(([dv, doc, waves]) => {
    const broken = new Set(rulesBroken(doc, parseDAT(dv).items, ruleExt).filter((b) => b.field === 'object').map((b) => b.rule));
    const named = new Map(Object.entries(waves).map(([n, x]) => [x, n]));
    const flagLabel = (x) => (named.has(x) ? `'${named.get(x)}'` : `flag ${x}`);
    const readers = new Map([...levelFlags(dv)].map(([x]) => [x, flagReaders(dir, dv, x)]));
    const flagged = [...levelFlags(dv)].filter(([x, l]) => l.spawns.length || named.has(x) || readers.get(x).length).sort(([a], [b]) => a - b);
    const level = doc.rules.map((r, i) => [r, i]).filter(([r, i]) => broken.has(i) || r.when === 'custom' || RULE_WHENS.find((w) => w.when === r.when)?.on === 'level');
    const groups = Map.groupBy(level, ([r, i]) => (broken.has(i) ? `${r.object} (deleted): ${whenText(r)}` : whenText(r)));

    const head = elem('div', { className: 'rulesPanelHead' }, elem('b', { textContent: 'Level-wide events' }), elem('span', {},
      iconButton('add', 'Add a level-wide event', () => openRulesPanel({ kind: 'level', isNew: true })),
      textBtn,
      iconButton('close', 'Back to the selected object', () => {
        levelEventsOn = false;
        syncSelPanel();
      })));

    // A flag that spawns nothing, has no name and that only the stock mission reads tells a modder nothing they set up: those fold away.
    const stockReads = stockRefs(levelScript(dir)).flagReads;
    const stockOnly = ([x, l]) => !l.spawns.length && !named.has(x) && readers.get(x).length === 1 && !!stockReads.get(x)?.length;

    const flagRow = ([x, l]) => elem('button', {
      className: 'item',
      textContent: [
        l.spawns.length && listed(`When ${flagLabel(x)} is set, spawn`, l.spawns.map((t) => t.name)),
        ...readers.get(x)
      ].filter(Boolean).join('\nand ').replace(/^(?!When)/, `When ${flagLabel(x)} is set, it `),
      ruleIndex: [`flag:${x}`],
      onclick: () => openRulesPanel({ kind: 'level', flag: x })
    });

    const flagItems = flagged.filter((f) => !stockOnly(f)).map(flagRow);
    const stockFlagItems = flagged.filter(stockOnly).map(flagRow);

    list.replaceChildren(...flagItems, ...[...groups].map(([when, g]) => elem('button', {
      className: 'item' + (g.some(([, i]) => broken.has(i)) ? ' bad' : ''),
      title: g.some(([, i]) => broken.has(i)) ? 'Its object was deleted: point it at another or remove it' : '',
      textContent: `${when} ${g.map(([r]) => thenText(r)).join('; ')}`.trim(),
      ruleIndex: g.map(([, i]) => i),
      onclick: () => openRulesPanel({ kind: 'level', focus: g[0][1] })
    })));

    if (!groups.size && !flagItems.length && !stockFlagItems.length)
      list.append(elem('span', { className: 'dim', textContent: 'None yet' }));

    // The stock mission's own rules, read from the ROM: one row each, opened to show its text. Raw lines are what the rules cannot say yet.
    const script = levelScript(dir);
    const hasRaw = (l) => l.some((a) => a.raw !== undefined || hasRaw(a.actions ?? []));

    // On a proven level a stock rule can be edited (a copy in the mod's rules.txt, "as" its id) or taken out ("remove" its id).
    const stockLevel = parseInt(stockDir(dir)?.match(/\/lv_([0-9a-k])$/)?.[1] ?? '', 36);
    const editable = STOCK_RULES_PROVEN.includes(stockLevel);
    const removed = new Set(doc.rules.filter((r) => r.remove).map((r) => r.remove));
    const replaced = new Set(doc.rules.filter((r) => r.as).map((r) => r.as));

    const change = async (label, add) => {
      doc.rules.push(add);
      await writeRules(dir, doc, label);
      rulesChanged();
    };

    const stockTools = (r) => elem('div', { className: 'shotRow' },
      iconButton('edit', 'Edit a copy of this rule in your mod', async () => {
        const { id, stock, line, ...rest } = r;

        await change(`Edit stock rule: ${ruleHead(r)}`, { ...rest, as: id });
        asText = true;
        store('rs64.rulesScript', true);
        render();
      }),
      iconButton('delete', 'Take this rule out of the mission in your mod', () => change(`Remove stock rule: ${ruleHead(r)}`, { remove: r.id })));

    const stockRows = (script?.rules ?? []).filter((r) => r.when !== 'start' || r.actions.length).map((r) => {
      const changed = removed.has(r.id) ? ' (taken out by your mod)' : (replaced.has(r.id) ? ' (your mod edits it)' : '');

      return elem('details', {
        className: 'stock' + (hasRaw(r.actions ?? []) ? ' bad' : ''),
        title: hasRaw(r.actions ?? []) ? 'Part of this the rules cannot say yet' : 'The stock mission, read from your ROM'
      }, elem('summary', {
        className: 'item',
        textContent: stockRuleLabel(script, r) + changed
      }), elem('pre', { textContent: ruleBody(r) }), ...(editable && !changed ? [stockTools(r)] : []));
    });

    const stockFlags = stockFlagItems.length ? [elem('details', { className: 'stockFlags' }, elem('summary', {
      className: 'item',
      textContent: `Flags the stock mission reads (${stockFlagItems.length})`
    }), ...stockFlagItems)] : [];

    if (stockRows.length || stockFlags.length)
      list.append(elem('b', { textContent: 'Stock mission' }), ...stockFlags, ...stockRows);

    search.hidden = groups.size + flagItems.length + stockFlagItems.length + stockRows.length < 4;

    // The same events as rules.txt text, in this window; the button switches back.
    textBtn.classList.toggle('on', asText);

    if (asText)
    {
      text ??= levelRulesPanel();

      // The stock mission's rules come first, dimmed and read-only; the mod's own text box follows.
      const stockText = elem('pre', {
        className: 'stockText',
        textContent: script ? (script.score ? `# ${script.score}\n` : '') + rulesScriptWrite(script) : ''
      });

      // While it is showing, only the head and the stock text are swapped, so the text box keeps its caret.
      if (row.lastChild === text)
      {
        while (row.firstChild !== text)
          row.firstChild.remove();

        text.before(head, ...(script ? [stockText] : []));
      }
      else
        row.replaceChildren(head, ...(script ? [stockText] : []), text);

      return;
    }

    row.replaceChildren(head, search, list);
    markOpenRule();
    search.oninput();
  });

  liveRuleViews.add({ box: row, render });
  render();

  return row;
}

// What uses the selected object: the mod level's objectives that target it and the level events (rules) that name it. Shown only when something does, with a way to the window that edits them.
// kind: the rules it can own ('unit', 'area', 'path'), or null; each of its level events gets a button that opens it in the Level events window.
function usedByRow(it, kind)
{
  const dir = selected;
  const row = elem('div', { className: 'eventList' });
  const search = elem('input', { type: 'search', placeholder: 'Search level events' });
  const list = elem('div', { className: 'eventList' });

  search.oninput = () => {
    const q = search.value.trim().toLowerCase();

    for (const b of list.querySelectorAll('button.item'))
      b.hidden = !!q && !b.textContent.toLowerCase().includes(q);
  };

  const whenOf = (r) => [
    RULE_WHENS.find((w) => w.when === r.when)?.label ?? r.custom ?? r.when,
    r.object && r.object !== it.name ? `(on ${r.object})` : ''
  ].filter(Boolean).join(' ');
  const thenOf = (r) => (r.actions ?? []).map((a) => `then ${(RULE_ACTIONS.find((x) => x.do === a.do)?.label ?? a.do).toLowerCase()}`).join(' ');

  const render = () => Promise.all([rom.read(dir + '/dat'), readRules(dir), readWaves(dir), virtualText(SHOT_LINKS)]).then(([dv, doc, waves, shots]) => {
    const l = modLevelOf(dir);
    const goals = (l?.objectives ?? []).map((o, k) => [o, k]).filter(([o]) => objectiveTargets(dv, o).some((t) => t.offset === it.offset));
    const rules = rulesNaming(doc, it);

    // Unnamed scenery keeps its model name where units keep these, so it has no spawn or destroy events.
    const unit = kind === 'unit' && unitHasEvents(dv, it);
    const death = unit ? destroyedInfo(dir, dv, it) : null;
    const spawns = unit ? appearsInfo(dv, waves, it).text : null;
    const gives = it.type === 0 && it.sub === 0x4C ? dv.getUint32(it.offset + POWER_UP_KIND) : null;
    const area = kind === 'area' ? enteredParts(dir, dv, it, waves, shots).parts : [];

    const open = (i) => openRulesPanel({ kind: kind ?? 'level', it, focus: i });
    const openDeath = () => open('destroyed');
    const openSpawn = () => open('appears');
    const openPickup = () => open('pickup');
    const openEntered = () => open('entered');

    // The level's own spawn gates and "when destroyed" (spawns, cutscenes) list with the mod's rules: to a modder all are level events.
    // A unit's "when destroyed" (its spawns, the mission's cutscenes, cutscene rules) is one entry, and rules with the same trigger one each.
    const missionCams = (death?.cams ?? []).map((n) => shotSwapGet(shots ?? '', dir.split('/').pop(), n) ?? n).filter(Boolean);
    const deathCams = rules.filter(([r]) => deathCamRule(r, it.name)).map(([r]) => r.actions[0].camera);
    const ruleGroups = Map.groupBy(rules.filter(([r]) => !deathCamRule(r, it.name)), ([r]) => whenOf(r));

    const deathParts = [
      death?.spawned.length && listed('spawn', death.spawned.map((t) => t.name)),
      (missionCams.length || deathCams.length) && listed('play', [...new Set([...missionCams, ...deathCams])]),
      death?.cams.length && !missionCams.length && !deathCams.length && 'play no cutscene'
    ].filter(Boolean);

    const entries = [
      ...goals.map(([o, k]) => [`Objective ${k + 1}: ${o.text || 'no text'}`, () => openObjectives(dir), null]),
      ...(spawns ? [[spawns, openSpawn, ['appears']]] : []),
      ...(gives !== null ? [[`When picked up, give '${POWER_UPS[gives] ?? `kind ${gives}`}'`, openPickup, ['pickup']]] : []),
      ...(area.length ? [[`When entered, ${area.join('\nand ')}`, openEntered, ['entered']]] : []),
      ...(deathParts.length ? [[`When destroyed, ${deathParts.join('\nand ')}`, openDeath, ['destroyed']]] : []),
      ...[...ruleGroups].map(([when, g]) => [`${when} ${g.map(([r]) => thenOf(r)).join('; ')}`.trim(), () => open(g[0][1]), g.map(([, i]) => i)])
    ];

    const head = elem('div', { className: 'rulesPanelHead' }, elem('b', { textContent: 'Level events' }));

    // The object's own actions first, then "Another level event" (a rule). Each opens a new level event that saves on its Add.
    const own = {
      unit: unit ? [
        [`destroyed:${deathParts.length ? '' : 'new'}`, 'When destroyed'],
        [`appears:${spawns ? '' : 'new'}`, 'Spawns later, not at the start']
      ] : [],
      area: it.name ? [[`entered:${area.length ? '' : 'new'}`, 'When entered']] : []
    }[kind] ?? [];

    if (own.length)
    {
      const add = selectOf([['', '+ Add…'], ...own, ['rule', 'Another level event']], '', { title: 'Add a level event' });

      add.onchange = () => {
        const [focus, isNew] = add.value.split(':');

        add.value = '';

        if (focus === 'rule')
          openRulesPanel({ kind, it });
        else
          openRulesPanel({ kind, it, focus, isNew: isNew === 'new' });
      };

      head.append(add);
    }
    else if (kind)
      head.append(iconButton('add', 'Add a level event', () => openRulesPanel({ kind, it })));

    list.replaceChildren(...entries.map(([text, onclick, ruleIndex]) => elem('button', { className: 'item', textContent: text, onclick, ruleIndex })));

    if (!entries.length)
      list.append(elem('span', { className: 'dim', textContent: 'None yet' }));

    search.hidden = entries.length < 4;
    row.replaceChildren(head, search, list);
    markOpenRule();
    search.oninput();

    if (!kind)
      $('linksPanel').hidden = !entries.length;
  });

  liveRuleViews.add({ box: row, render });
  render();

  return row;
}
