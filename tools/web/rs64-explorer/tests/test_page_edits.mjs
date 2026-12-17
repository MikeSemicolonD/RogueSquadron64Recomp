// node tools/web/rs64-explorer/tests/test_page_edits.mjs <rom.z64> [--browser <channel>] [--only <case,...>]   (US v1.0 ROM)
// Every edit tool keeps DESIGN.md's safe-editing rules: one undo step, a view that matches the bytes, and undo / redo that restore them exactly.
// Gizmo and timeline drags are not covered here; gesture tests go in test_smoke_ui.mjs.
import assert from 'node:assert/strict';
import { arg, launchExplorer, tool, settle } from './page.mjs';

const romPath = process.argv[2];

assert.ok(romPath && !romPath.startsWith('--'), 'usage: test_page_edits.mjs <rom.z64> [--browser <channel>] [--only <case,...>]');

const only = arg('--only', '').split(',').filter(Boolean);
const explorer = await launchExplorer({ browser: arg('--browser', 'msedge') });
const errors = [];

const page = await explorer.open({
  rom: romPath,
  setup: (p) => {
    p.on('pageerror', (e) => errors.push(e.stack.split('\n').slice(0, 5).join(' / ')));
    p.on('dialog', (d) => d.accept());
  }
});

const t = (name, args) => tool(page, name, args);
let failed = 0;

const report = (name, why) => {
  failed += why ? 1 : 0;
  console.log(why ? 'FAIL' : 'ok  ', name, why ? String(why).slice(0, 600) : '');
};

// A read never throws: a refusal is part of what the view shows (a level an undo removed, say).
const read = ([name, args]) => page.evaluate(async ([n, a]) => {
  try {
    return await WEBMCP_TOOLS.find((x) => x.name === n).run(a);
  } catch (e) {
    return { thrown: e.message.split('\n')[0] };
  }
}, [name, args]);

const reads = async (list) => {
  const out = [];

  for (const r of list)
    out.push(await (typeof r === 'function' ? r() : read(r)));

  return out;
};

// History position, unsaved paths, and a CRC of every edited path now and as the ROM has it.
const snap = () => page.evaluate(async () => {
  const crc = {};
  const orig = {};

  for (const p of edits.keys())
  {
    crc[p] = await rom.read(p).then((dv) => RS64.crc32(u8(dv)), () => null);
    orig[p] = RS64.crc32(edits.get(p));
  }

  return { at: history.at, steps: history.steps.length, dirty: modDirty().sort(), crc, orig };
});

// Form fields by id, less those that follow playback or name the ROM file.
const inputs = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('input,select,textarea')]
  .filter((e) => (e.id || e.name) && !['romfile', 'cutTime', 'fxTime'].includes(e.id))
  .map((e) => [e.id || e.name, e.type === 'checkbox' ? e.checked : e.value])));

const open = async (kind, id) => {
  await t('rs64_open', { kind, id });
  await settle(page);

  if (kind === 'cutscene')
    await t('rs64_cutscene_play', { action: 'pause' });
};

const differ = (a, b) => {
  try {
    assert.deepEqual(a, b);

    return null;
  } catch (e) {
    return e.message.split('\n').slice(0, 12).join(' | ');
  }
};

// How the reads differ from what they should be, or null. Panels catch up a moment after an undo, so they get 4 s to.
const readsDiffer = async (list, want) => {
  const end = Date.now() + 4000;

  for (;;)
  {
    const why = differ(await reads(list), want);

    if (!why || Date.now() > end)
      return why;

    await page.waitForTimeout(100);
  }
};

const LV0 = 'data/level/lv_0';
const levelRead = [['rs64_level_objects', { limit: 2000 }]];

// Mos Eisley's environment.json, as the project has it.
const envRead = [() => page.evaluate(async () => envParse(await virtualText(ENV_PATH('lv_0'))))];

// A Scene panel settings button by id (fogMore, skyMore), then one control of the panel it opens set to a value.
const setLook = (button, selector, value) => page.evaluate(([b, s, v]) => {
  if ($('lookPanel').hidden)
    $(b).click();

  return new Promise((done) => setTimeout(done, 500)).then(() => {
    const el = $('lookBody').querySelector(s);

    if (!el)
      throw new Error(`no ${s} in the ${$('lookPanel').querySelector('b').textContent} window`);

    if (el.type === 'checkbox')
      el.checked = v;
    else
      el.value = v;

    el.dispatchEvent(new Event('change'));
  });
}, [button, selector, value]);

const cutRead = [['rs64_cutscene', {}], ['rs64_cutscene_keys', { actor: 1 }]];
const menuRead = [['rs64_menu', { menu: 'options' }]];

// A stock unit copied beside Mos Eisley's start; returns its type and index.
const addCopy = async () => {
  await open('level', LV0);

  const o = await t('rs64_level_add_object', { copyType: 0, copyIndex: 5, pos: [24, -6, 18] });

  return { type: o.added.type, index: o.added.index };
};

// A TIE fighter added beside Mos Eisley's start with a new path of its own; returns both. Its path's links are what linkRead reads.
let tiePath = null;

const addTie = async () => {
  await open('level', LV0);

  const unit = (await t('rs64_level_add_enemy', { sub: 12, pos: [26, -8, 16] })).added;
  let name = (await t('rs64_level_links', { type: 0, index: unit.index })).links.path;

  if (!name || name === '-')
    name = (await t('rs64_level_set_link', { type: 0, index: unit.index, link: 'path', value: '__new' })).links.path;

  tiePath = (await t('rs64_level_objects', { type: 3, limit: 2000 })).items.find((x) => x.name === name);

  return { unit, path: tiePath };
};

const linkRead = [() => read(['rs64_level_links', { type: 3, index: tiePath.index }]), ...levelRead];

// Every TIE fighter of the open level with the path it flies.
const tieRead = [
  () => page.evaluate(async () => {
    const dv = await rom.read(selected + '/dat');

    return parseDAT(dv).items.filter((x) => x.type === 0 && x.sub === 12).map((x) => [x.index, npcPathGet(dv, x)]);
  }),
  ...levelRead
];

const addButton = async () => (await t('rs64_menu_add_button', { menu: 'options', fields: { type: 'label', label: 'Edit test' } })).id;
const newShip = async () => (await t('rs64_new_ship', { craft: 'xwing', name: 'Edit Ship' })).ship.id;

// The cutscene's Level units option: a level's buildings come from its own package, which cutscenes can't load, so only its units adopt.
const levelUnits = (on) => page.evaluate((v) => {
  $('cutNpcs').checked = v;
  $('cutNpcs').dispatchEvent(new Event('change'));
}, on);

const preset = {
  name: 'edit_test',
  enabled: true,
  level: -2,
  lights: [{
    name: 'a',
    enabled: true,
    description: { position: [0, 0, 0], diffuseColor: [1, 1, 1], attenuationRadius: 100, attenuationExponent: 1, shadowOffset: 0 }
  }]
};

// edit: the tool; args: makes what the edit needs (its own steps are undone with the case) and returns the tool's arguments; read: the read
// tools whose answers must follow the bytes; steps: undo steps the edit adds; after: puts back a view option args changed.
const CASES = [
  {
    name: 'level_set_object',
    edit: 'rs64_level_set_object',
    read: levelRead,
    args: async () => (await open('level', LV0), { type: 0, index: 1, pos: [37.66, -2, 36.11] })
  },
  {
    name: 'level_set_object same value',
    edit: 'rs64_level_set_object',
    read: levelRead,
    steps: 0,
    args: async () => (await open('level', LV0), { type: 0, index: 1 })
  },
  {
    name: 'level_add_object',
    edit: 'rs64_level_add_object',
    read: levelRead,
    args: async () => (await open('level', LV0), { copyType: 0, copyIndex: 5, pos: [24, -6, 18] })
  },
  { name: 'level_delete_object', edit: 'rs64_level_delete_object', read: levelRead, args: async () => ({ ...(await addCopy()), force: true }) },
  { name: 'level_rename_object', edit: 'rs64_level_rename_object', read: levelRead, args: async () => ({ ...(await addCopy()), name: 'edit_test_name' }) },
  {
    name: 'level_add_enemy',
    edit: 'rs64_level_add_enemy',
    read: levelRead,
    args: async () => (await open('level', LV0), { sub: 59, pos: [25, -6, 15] })
  },
  {
    name: 'level_set_link',
    edit: 'rs64_level_set_link',
    read: levelRead,
    args: async () => {
      await open('level', LV0);

      const o = await t('rs64_level_add_enemy', { sub: 59, pos: [25, -6, 15] });

      return { type: 0, index: o.added.index, link: 'path', value: '__new' };
    }
  },
  {
    name: 'level_set_link new path faces the unit',
    edit: 'rs64_level_set_link',
    read: levelRead,
    args: async () => {
      await open('level', LV0);

      const o = await t('rs64_level_add_enemy', { sub: 12, pos: [25, -6, 15] });

      await t('rs64_level_set_object', { type: 0, index: o.added.index, rot: [0, 90, 0] });

      return { type: 0, index: o.added.index, link: 'path', value: '__new' };
    },
    expect: ([l]) => {
      const p = l.items.filter((i) => i.type === 3).at(-1).points;
      const d = [p[2][0] - p[1][0], p[2][2] - p[1][2]];

      return d[0] > 0 && Math.abs(d[1]) < 0.01 * Math.abs(d[0]) ? null : `the new path runs ${JSON.stringify(d)}, not along +X`;
    }
  },
  {
    name: 'level_set_link loop',
    edit: 'rs64_level_set_link',
    read: linkRead,
    args: async () => (await addTie(), { type: 3, index: tiePath.index, link: 'loop', value: true }),
    expect: ([l]) => (l.links.loop && !l.links.attackAtEnd ? null : `links: ${JSON.stringify(l.links)}`)
  },
  {
    name: 'level_set_link next',
    edit: 'rs64_level_set_link',
    read: linkRead,
    args: async () => (await addTie(), { type: 3, index: tiePath.index, link: 'next', value: 'WEDGE_Spline_01' }),
    expect: ([l]) => (l.links.next.some((n) => n.path === 'WEDGE_Spline_01' && n.always) && l.links.route.pieces.includes('WEDGE_Spline_01') ? null : `links: ${JSON.stringify(l.links)}`)
  },
  {
    name: 'level_set_link then',
    edit: 'rs64_level_set_link',
    read: linkRead,
    args: async () => (await addTie(), {
      type: 3,
      index: tiePath.index,
      link: 'then',
      value: { rows: [{ kind: 'flag', a: 26, b: 1, paths: ['WEDGE_Spline_02'] }, { kind: 'go', paths: ['WEDGE_Spline_01'] }] }
    }),
    expect: ([l]) => {
      const r = l.links.then.rows;

      return r.length === 2 && r[0].kind === 'flag' && r[0].a === 26 && r[1].kind === 'go' && r[1].paths[0] === 'WEDGE_Spline_01' && l.links.next.find((n) => n.path === 'WEDGE_Spline_01')?.always ? null : `links: ${JSON.stringify(l.links)}`;
    }
  },
  {
    name: 'level_set_link extend',
    edit: 'rs64_level_set_link',
    read: linkRead,
    args: async () => (await addTie(), { type: 3, index: tiePath.index, link: 'extend' }),
    expect: ([l]) => (l.links.next.length === 1 && !l.links.attackAtEnd && l.links.route.pieces.length === 2 ? null : `links: ${JSON.stringify(l.links)}`)
  },
  {
    name: 'level_duplicate a unit with its path',
    edit: 'rs64_level_duplicate',
    read: tieRead,
    args: async () => {
      const { unit, path } = await addTie();

      return { objects: [{ type: 0, index: unit.index }, { type: 3, index: path.index }], offset: [0, 0, 10] };
    },
    expect: ([ties]) => {
      const [a, b] = ties.slice(-2);

      return a[1] && b[1] && a[1] !== b[1] ? null : `the copy flies its own path: ${JSON.stringify(ties.slice(-2))}`;
    }
  },
  {
    name: 'level_look_set',
    edit: 'rs64_level_look_set',
    read: [['rs64_level_look_get', {}], ...envRead],
    args: async () => (await open('level', LV0), { environment: { fog: { start: 0.5, color: [16, 32, 48] } }, sun: { from: 90 } }),
    expect: ([look, env]) => (env.fog.start === 0.5 && look.sun.from === 90 && look.sun.strength === 1 ? null : `look: ${JSON.stringify(look)}`)
  },
  {
    name: 'level_look_set water',
    edit: 'rs64_level_look_set',
    read: [['rs64_level_look_get', {}]],
    args: async () => {
      for (const n of '0123456789abcdefgh')
      {
        const look = await read(['rs64_level_look_get', { level: 'data/level/lv_' + n }]);

        if (look.water?.on)
        {
          await open('level', look.level);

          return { water: { waves: look.water.waves + 1 } };
        }
      }

      throw new Error('no level with water');
    },
    expect: ([look]) => (look.water.waves >= 1 ? null : `look: ${JSON.stringify(look)}`)
  },
  {
    name: 'level_set_path_points',
    edit: 'rs64_level_set_path_points',
    read: levelRead,
    args: async () => {
      await open('level', LV0);

      const path = (await t('rs64_level_objects', { type: 3 })).items.find((x) => x.name === 'WEDGE_Spline_01');

      return { type: 3, index: path.index, points: path.points.map(([x, y, z]) => [x + 1, y, z]) };
    }
  },
  // 0.53 level units is 10.6 of Mos Eisley's height steps: the ground shown must be the whole steps the file keeps.
  {
    name: 'terrain_brush',
    edit: 'rs64_terrain_brush',
    read: [['rs64_terrain_get', { points: [[30, 20], [31, 20], [32, 20]] }], ...levelRead],
    args: async () => (await open('level', LV0), { tool: 'lower', x: 30, z: 20, radius: 4, amount: 0.53 })
  },

  // Raising past Mos Eisley's height range (-6.4 to 6.35) grows it, which makes every height step coarser.
  {
    name: 'terrain_brush growing the height range',
    edit: 'rs64_terrain_brush',
    read: [['rs64_terrain_get', { points: [[30, 20], [32, 20]] }], ...levelRead],
    args: async () => (await open('level', LV0), { tool: 'raise', x: 30, z: 20, radius: 4, amount: 1 })
  },
  {
    name: 'rules_set',
    edit: 'rs64_rules_set',
    read: [['rs64_rules_get', {}]],
    args: async () => (await open('level', LV0), { rules: [{ when: 'start', actions: [{ do: 'message', text: 'Edit test', seconds: 3 }] }] })
  },
  {
    name: 'crawl',
    edit: 'rs64_crawl',
    read: [['rs64_crawl', { level: LV0 }]],
    args: async () => (await open('level', LV0), { level: LV0, title: 'EDIT TEST' })
  },
  {
    name: 'cutscene_add_actor',
    edit: 'rs64_cutscene_add_actor',
    read: cutRead,
    args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { model: 'pl_crafts/xwing' })
  },
  {
    name: 'cutscene_add_event',
    edit: 'rs64_cutscene_add_event',
    read: cutRead,
    args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { type: 3, frame: 30, params: [8, 75, 65, 0] })
  },
  {
    name: 'level_fog_colour_from_scene_panel',
    edit: () => setLook('fogMore', 'input[type=color]', '#102030'),
    read: envRead,
    args: async () => open('level', LV0),
    expect: ([env]) => (env.fog?.color?.join() === '16,32,48' ? null : `environment.json: ${JSON.stringify(env)}`),
    after: () => page.evaluate(() => $('lookPanel').hidden || $('lookClose').click())
  },
  {
    name: 'level_light_shafts_from_scene_panel',
    edit: () => setLook('fogMore', 'input[name=hazeAmount]', '0.2'),
    read: [() => page.evaluate(async () => lightsParse(await virtualText('mod/roguesq_lights.json')).presets)],
    args: async () => open('level', 'data/level/lv_a'),
    expect: ([presets]) => {
      const p = presets.find((q) => q.name === 'haze_taloraan');

      return p && p.level === 10 && p.haze.amount === 0.2 && p.haze.range === 8000 ? null : `presets: ${JSON.stringify(presets)}`;
    },
    after: () => page.evaluate(() => $('lookPanel').hidden || $('lookClose').click())
  },
  {
    name: 'level_clouds_from_scene_panel',
    edit: () => setLook('skyMore', 'input[type=checkbox]', true),
    read: envRead,
    args: async () => open('level', LV0),
    expect: ([env]) => (env.clouds && !Object.keys(env.clouds).length ? null : `environment.json: ${JSON.stringify(env)}`),
    after: () => page.evaluate(() => $('lookPanel').hidden || $('lookClose').click())
  },
  {
    name: 'level_solid_water_from_look_panel',
    edit: () => setLook('btnLook', 'label[title^="The player crashes"] input', true),
    read: [() => page.evaluate(async () => envParse(await virtualText(ENV_PATH('lv_2'))))],
    args: async () => open('level', 'data/level/lv_2'),
    expect: ([env]) => (env.solidWater === true ? null : `environment.json: ${JSON.stringify(env)}`),
    after: () => page.evaluate(() => $('lookPanel').hidden || $('lookClose').click())
  },
  {
    name: 'cutscene_fog_reach_from_scene_panel',
    edit: () => setLook('fogMore', 'select', 'stock'),
    read: envRead,
    args: async () => open('cutscene', 'data/cuts/id0_intro'),
    expect: ([env]) => (env.cutscenes?.intro?.reach === 'stock' && !env.fog ? null : `environment.json: ${JSON.stringify(env)}`),
    after: () => page.evaluate(() => $('lookPanel').hidden || $('lookClose').click())
  },
  {
    name: 'cutscene_add_fog_event',
    edit: 'rs64_cutscene_add_event',
    read: cutRead,
    args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { type: 24, frame: 100, params: [0x0000ff, 0xff, 60, 0] }),
    expect: ([file]) => {
      const fog = file.events.filter((e) => e.type === 24);

      return fog.length === 1 && fog[0].kind === 'Fog' && fog[0].frame === 100 && fog[0].params.join() === [0x0000ff, 0xff, 60, 0].join()
        ? null
        : `fog event: ${JSON.stringify(fog)}`;
    }
  },
  {
    name: 'cutscene_add_fog_event with no parameters',
    edit: 'rs64_cutscene_add_event',
    read: cutRead,
    args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { type: 24, frame: 100 }),
    expect: ([file]) => {
      const fog = file.events.filter((e) => e.type === 24);

      return fog.length === 1 && fog[0].params.join() === [0xff000000, 0xff, 30, 0].join() ? null : `keeps the fog as it is: ${JSON.stringify(fog)}`;
    }
  },
  {
    name: 'cutscene_delete_event',
    edit: 'rs64_cutscene_delete_event',
    read: cutRead,
    args: async () => {
      await open('cutscene', 'data/cuts/id0_intro');

      return { index: (await t('rs64_cutscene', {})).events.find((e) => e.kind === 'Sound' && e.frame === 281).index };
    }
  },
  {
    name: 'cutscene_set_key',
    edit: 'rs64_cutscene_set_key',
    read: cutRead,
    args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { actor: 1, seconds: 2, values: { x: 5 } })
  },
  {
    name: 'cutscene_delete_key',
    edit: 'rs64_cutscene_delete_key',
    read: cutRead,
    args: async () => {
      await open('cutscene', 'data/cuts/id0_intro');
      await t('rs64_cutscene_set_key', { actor: 1, seconds: 2, values: { x: 5 } });

      return { actor: 1, seconds: 2 };
    }
  },
  { name: 'cutscene_edit', edit: 'rs64_cutscene_edit', read: cutRead, args: async () => (await open('cutscene', 'data/cuts/id0_intro'), { op: 'addCamera' }) },
  {
    name: 'cutscene_adopt_object',
    edit: 'rs64_cutscene_adopt_object',
    read: cutRead,
    after: () => levelUnits(false),
    args: async () => {
      await open('cutscene', 'data/cuts/id0_intro');
      await levelUnits(true);
      await settle(page);

      const tie = await page.evaluate(() => cutLevelHolders().map((o) => o.userData).find((u) => cutTableNameFor(u.source.id) != null)?.placedItem);

      return { type: tie.type, index: tie.index };
    }
  },
  {
    name: 'menu_add_button',
    edit: 'rs64_menu_add_button',
    read: menuRead,
    args: async () => ({ menu: 'options', fields: { type: 'label', label: 'Edit test' } })
  },
  { name: 'menu_set_button', edit: 'rs64_menu_set_button', read: menuRead, args: async () => ({ id: await addButton(), set: { label: 'Edit test 2' } }) },
  { name: 'menu_delete_button', edit: 'rs64_menu_delete_button', read: menuRead, args: async () => ({ id: await addButton() }) },
  { name: 'menu_title', edit: 'rs64_menu_title', read: menuRead, args: async () => ({ menu: 'options', label: 'Edit Title' }) },
  { name: 'menu_text', edit: 'rs64_menu_text', read: [['rs64_menu_text', {}]], args: async () => ({ code: 'en', key: 'edit_test', text: 'Hello' }) },
  {
    name: 'lights_set_preset',
    edit: 'rs64_lights_set_preset',
    read: [['rs64_lights', {}]],
    args: async () => (await open('level', LV0), { name: 'edit_test', preset })
  },
  {
    name: 'lights_set_preset with a cutscene open',
    edit: 'rs64_lights_set_preset',
    read: [['rs64_lights', {}]],

    // From the Menus tab: an undo has to refresh the cutscene, not the menu left behind it.
    args: async () => {
      await open('menu', 'options');
      await open('cutscene', 'data/cuts/id0_intro');

      return { name: 'edit_test', preset };
    }
  },
  {
    name: 'mod_level_new',
    edit: 'rs64_mod_level_new',
    read: [['rs64_list', { kind: 'levels', limit: 1000 }], ['rs64_export_plan', {}]],
    args: async () => ({ from: LV0, title: 'Edit Test', blank: true })
  },
  {
    name: 'mod_level_set',
    edit: 'rs64_mod_level_set',
    read: [['rs64_mod_level_get', {}], ['rs64_export_plan', {}]],
    args: async () => (await t('rs64_mod_level_new', { from: LV0, title: 'Edit Test', blank: true }), await settle(page), { set: { description: 'Edit test.' } })
  },
  { name: 'new_ship', edit: 'rs64_new_ship', read: [['rs64_export_plan', {}]], args: async () => ({ craft: 'xwing', name: 'Edit Ship' }) },
  { name: 'place_ship', edit: 'rs64_place_ship', read: [['rs64_export_plan', {}]], args: async () => ({ ship: await newShip(), x: 0, z: 0 }) }
];

const editTools = await page.evaluate(() => WEBMCP_TOOLS.filter((x) => x.edit && x.name !== 'rs64_history').map((x) => x.name));
const missing = editTools.filter((n) => !CASES.some((c) => c.edit === n));

report('every_edit_tool_has_a_case', missing.length ? `edit tools without a case: ${missing.join(', ')}` : null);

// Runs one case and returns why it failed, or null. Every case ends with the history back where it started.
async function runCase(c)
{

  const start = (await snap()).at;
  const steps = c.steps ?? 1;

  try {
    errors.length = 0;

    const args = await c.args();
    const pre = await snap();
    const preRead = await reads(c.read);

    await (typeof c.edit === 'function' ? c.edit(args) : t(c.edit, args));
    await settle(page);

    const post = await snap();
    const postRead = await reads(c.read);
    const postDom = await inputs();

    if (post.at !== pre.at + steps)
      return `one step: history went from ${pre.at} to ${post.at}, expected +${steps}`;

    if (errors.length)
      return `page error: ${errors[0]}`;

    const expectWhy = c.expect?.(postRead);

    if (expectWhy)
      return expectWhy;

    await page.evaluate(() => refreshView());
    await settle(page);

    const viewWhy = await readsDiffer(c.read, postRead);

    if (viewWhy)
      return `view: a read after refreshView differs: ${viewWhy}`;

    const dom = await inputs();
    const stale = Object.keys(postDom).filter((k) => k in dom && dom[k] !== postDom[k]);

    if (stale.length)
      return `view: fields changed by refreshView: ${stale.map((k) => `${k} ${JSON.stringify(postDom[k])} -> ${JSON.stringify(dom[k])}`).join(', ')}`;

    if (!steps)
      return null;

    await t('rs64_history', { action: 'undo' });
    await settle(page);

    const undone = await snap();
    const wrong = Object.keys(post.crc).filter((p) => undone.crc[p] !== (pre.crc[p] ?? post.orig[p]));

    if (wrong.length)
      return `undo: bytes not restored: ${wrong.join(', ')}`;

    const dirtyWhy = differ(undone.dirty, pre.dirty);

    if (dirtyWhy)
      return `undo: unsaved paths differ: ${dirtyWhy}`;

    const undoWhy = await readsDiffer(c.read, preRead);

    if (undoWhy)
      return `undo: a read differs from before the edit: ${undoWhy}`;

    await t('rs64_history', { action: 'redo' });
    await settle(page);

    const redoCrcWhy = differ((await snap()).crc, post.crc);

    if (redoCrcWhy)
      return `redo: bytes differ from after the edit: ${redoCrcWhy}`;

    const redoWhy = await readsDiffer(c.read, postRead);

    return redoWhy ? `redo: a read differs from after the edit: ${redoWhy}` : null;
  } catch (e) {
    return e.message.split('\n')[0];
  } finally {
    for (let i = 0; i < 20 && (await snap()).at > start; i++)
      await t('rs64_history', { action: 'undo' });

    await c.after?.();
  }
}

// --shard 1/2 runs the first of two halves, for run_all.mjs to run side by side.
const [shard, shards] = arg('--shard', '1/1').split('/').map(Number);

for (const c of CASES.filter((x, i) => i % shards === shard - 1 && (!only.length || only.includes(x.name))))
  report(c.name, await runCase(c));

await explorer.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
