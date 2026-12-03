// node tools/web/rs64-explorer/tests/test_page_project.mjs <rom.z64> [--browser <channel>] [--only <case,...>]   (US v1.0 ROM)
// A saved project reopens to the same export: each case makes one kind of edit, saves the project, opens it in a fresh page and exports
// again, then undoes every step there, which must leave nothing to export.
import assert from 'node:assert/strict';
import { acceptDialog, arg, launchExplorer, roundTrip, tool } from './page.mjs';

const romPath = process.argv[2];

assert.ok(romPath && !romPath.startsWith('--'), 'usage: test_page_project.mjs <rom.z64> [--browser <channel>] [--only <case,...>]');

const only = arg('--only', '').split(',').filter(Boolean);
const explorer = await launchExplorer({ browser: arg('--browser', 'msedge') });
const LV0 = 'data/level/lv_0';

const preset = {
  name: 'project_test',
  enabled: true,
  level: -2,
  lights: [{
    name: 'a',
    enabled: true,
    description: { position: [0, 0, 0], diffuseColor: [1, 1, 1], attenuationRadius: 100, attenuationExponent: 1, shadowOffset: 0 }
  }]
};

// Each makes its edits through the page's tools; t runs one, open opens a level or cutscene and lets it draw.
const CASES = [
  { name: 'blank mod level', edit: async (t) => t('rs64_mod_level_new', { from: LV0, title: 'Project Test', blank: true }) },
  {
    name: 'stock level object moved',
    edit: async (t, open) => (await open('level', LV0), t('rs64_level_set_object', { type: 0, index: 1, pos: [37.66, -2, 36.11] }))
  },

  // Issue #66: copies of two flying levels made in one session.
  {
    name: 'two flying level copies',
    edit: async (t) => {
      await t('rs64_mod_level_new', { from: 'data/level/lv_2', title: 'Nonnah Copy' });
      await t('rs64_mod_level_new', { from: 'data/level/lv_d', title: 'Second Copy' });
    }
  },
  {
    name: 'terrain brush',
    edit: async (t, open) => (await open('level', LV0), t('rs64_terrain_brush', { tool: 'raise', x: 30, z: 20, radius: 4, amount: 0.53 }))
  },
  {
    name: 'rules',
    edit: async (t, open) => (await open('level', LV0), t('rs64_rules_set', { rules: [{
      when: 'start',
      actions: [{ do: 'message', text: 'Project test', seconds: 3 }]
    }] }))
  },
  {
    name: 'cutscene key',
    edit: async (t, open) => (await open('cutscene', 'data/cuts/id0_intro'), t('rs64_cutscene_set_key', { actor: 1, seconds: 2, values: { x: 5 } }))
  },
  { name: 'crawl', edit: async (t) => t('rs64_crawl', { level: LV0, title: 'PROJECT TEST' }) },
  {
    name: 'new ship placed',
    edit: async (t) => {
      const { ship } = await t('rs64_new_ship', { craft: 'xwing', name: 'Project Ship' });

      await t('rs64_place_ship', { ship: ship.id, x: 0, z: 0 });
    }
  },
  { name: 'menu text', edit: async (t) => t('rs64_menu_text', { code: 'en', key: 'project_test', text: 'Hello' }) },
  { name: 'light preset', edit: async (t) => t('rs64_lights_set_preset', { name: 'project_test', preset }) }
];

let failed = 0;

const report = (name, why) => {
  failed += why ? 1 : 0;
  console.log(why ? 'FAIL' : 'ok  ', name, why ? String(why).slice(0, 600) : '');
};

// Undoes every step; then nothing may be left to export and every edited file must read as the ROM has it.
const undoAll = (page) => page.evaluate(async () => {
  const undo = WEBMCP_TOOLS.find((x) => x.name === 'rs64_history');

  while (history.at)
    await undo.run({ action: 'undo' });

  const changed = [];

  for (const p of edits.keys())
  {
    const now = await rom.read(p).then((dv) => RS64.crc32(u8(dv)), () => RS64.crc32(new Uint8Array(0)));

    if (now !== RS64.crc32(edits.get(p)))
      changed.push(p);
  }

  return { dirty: modDirty(), changed };
});

async function runCase(c)
{

  const page = await explorer.open({ rom: romPath, setup: (p) => p.on('dialog', acceptDialog) });
  let reopened = null;

  const open = async (kind, id) => {
    await tool(page, 'rs64_open', { kind, id });
    await page.waitForTimeout(1500);
  };

  try {
    await c.edit((name, args) => tool(page, name, args), open);

    const trip = await roundTrip(explorer, page, { rom: romPath });

    reopened = trip.page;

    if (trip.differences.length)
      return `reopened export differs: ${trip.differences.join('; ')}`;

    const left = await undoAll(reopened);

    if (left.dirty.length || left.changed.length)
      return `after undoing everything in the reopened project: unsaved ${left.dirty.join(', ') || 'none'}; changed ${left.changed.join(', ') || 'none'}`;

    return null;
  } catch (e) {
    return e.message.split('\n')[0];
  } finally {
    await page.close();
    await reopened?.close();
  }
}

for (const c of CASES.filter((x) => !only.length || only.includes(x.name)))
  report(c.name, await runCase(c));

await explorer.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
