// The Explorer test projects: each recipe makes a mod through the page's WebMCP tools. projects/build.mjs exports them (with its own
// local diag- recipes) and test_e2e_recipes.mjs plays them in the game. A recipe is a stock-level edit (stock + edit) or a new level
// (from + title; copy, or a blank one shaped by shape, flying or walked).
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settle } from './page.mjs';

// Pictures a recipe takes for a look go beside the exports, in the gitignored projects folder.
const projects = join(dirname(fileURLToPath(import.meta.url)), 'projects');

// Makes a recipe's edits on a page with the ROM loaded; tool runs one WebMCP tool.
export async function makeRecipe(r, tool, page)
{

  if (r.stock)
  {
    await tool('rs64_open', { kind: 'level', id: r.stock });
    await settle(page);
    await r.edit(tool, page);

    return;
  }

  await tool('rs64_mod_level_new', { from: r.from, title: r.title, blank: !r.flying });
  await settle(page);

  if (r.copy)
    return;

  const start = (await tool('rs64_level_objects', {})).items.find((i) => i.kind.startsWith('Player start'));

  await r.shape(tool, start.pos[0], start.pos[2], page);

  await tool('rs64_mod_level_set', { set: {
    description: r.description,
    objectives: [{ text: r.description.replace(/\.$/, ''), goal: 'survive', seconds: 45 }]
  } });
}

// A valley: ridges either side of the start, a flat-topped hill ahead, a crater, then a smoothing pass.
async function valley(tool, sx, sz)
{
  const strokes = [];

  for (let d = -24; d <= 24; d += 4)
  {
    strokes.push({ tool: 'raise', x: sx - 14, z: sz + d, radius: 6, amount: 3 });
    strokes.push({ tool: 'raise', x: sx + 14, z: sz + d, radius: 6, amount: 3 });
  }

  strokes.push({ tool: 'raise', x: sx, z: sz + 30, radius: 9, amount: 5 });
  strokes.push({ tool: 'flatten', x: sx, z: sz + 30, radius: 4, strength: 1, hard: true });
  strokes.push({ tool: 'lower', x: sx + 6, z: sz + 12, radius: 4, amount: 2 });
  strokes.push({ tool: 'smooth', x: sx, z: sz, radius: 30, strength: 0.6, passes: 2 });

  for (const s of strokes)
    await tool('rs64_terrain_brush', s);
}

// The Skybox button, then a mission's sky.
async function pickSky(page, mission)
{
  await page.click('#skyPick');
  await page.getByRole('button', { name: `${mission}'s sky` }).click({ timeout: 60000 });
  await settle(page);
}

// Why a position is further than reach from where it should be, or null.
const near = (at, want, reach) => (Math.hypot(...at.map((v, i) => v - want[i])) <= reach ? null : `at ${at}, not ${want}`);

export const RECIPES = {
  'walker-valley': {
    from: 'data/level/lv_k',
    title: 'Walker Valley',
    description: 'Hold the valley.',
    shape: valley
  },

  // Peaks well past the AT-ST level's stock range (about 1.5), so the height range has to grow.
  'walker-peaks': {
    from: 'data/level/lv_k',
    title: 'Walker Peaks',
    description: 'Hold the pass.',
    shape: async (tool, sx, sz) => {
      const before = (await tool('rs64_terrain_get', { points: [[sx, sz]] })).heightRange[1];

      await tool('rs64_terrain_brush', { tool: 'raise', x: sx - 16, z: sz + 10, radius: 10, amount: 12 });
      await tool('rs64_terrain_brush', { tool: 'raise', x: sx + 16, z: sz + 10, radius: 10, amount: 8 });

      const after = await tool('rs64_terrain_get', { points: [[sx - 16, sz + 10], [sx + 16, sz + 10], [sx, sz]] });

      console.log('  range', before, '->', after.heightRange, 'peaks', after.points.map((p) => p.y));
      assert.ok(after.heightRange[1] > before * 4, 'range grew');
      assert.ok(Math.abs(after.points[0].y - after.points[2].y) > 10, 'the tall peak is about 12 above the start');
    }
  },

  'sullust-copy': { from: 'data/level/lv_d', title: 'Sullust Copy', flying: true, copy: true },

  'nonnah-copy': { from: 'data/level/lv_2', title: 'Nonnah Copy', flying: true, copy: true },

  // Raid on Sullust's sky picked for Mos Eisley, with the Skybox button.
  'sky-stock': {
    stock: 'data/level/lv_0',
    edit: (tool, page) => pickSky(page, 'Raid on Sullust'),
    expect: { log: [/\[levels\] level\/sky_0_HOB -> level\/lv_0\/sky_HOB/] }
  },

  // The same pick in a mod level, which gets sky files of its own.
  'sky-mod': {
    from: 'data/level/lv_0',
    title: 'Sky Copy',
    description: 'Fly under another sky.',
    flying: true,
    shape: (tool, sx, sz, page) => pickSky(page, 'Raid on Sullust'),
    expect: { log: [/\[levels\] level\/sky_0_HOB -> level\/sky_copy\/sky_HOB/] }
  },

  // A vaporator moved and its neighbour deleted. A rule destroys the moved one, so the game's kill line says where it stood.
  'objects': {
    stock: 'data/level/lv_0',
    edit: async (tool) => {
      const units = async () => (await tool('rs64_level_objects', { type: 0, limit: 2000 })).items;
      const { index } = (await units()).find((u) => u.name === 'Vaporator_08');

      await tool('rs64_level_delete_object', { type: 0, index });
      await tool('rs64_level_set_object', { type: 0, index: (await units()).find((u) => u.name === 'Vaporator_09').index, pos: [40, -1.3, 20] });
      await tool('rs64_rules_set', { rules: [{ when: 'after', seconds: 2, actions: [{ do: 'destroy', unit: 'Vaporator_09' }] }] });

      assert.ok(!(await units()).some((u) => u.name === 'Vaporator_08'), 'the deleted one is gone');
    },
    expect: {
      kills: ['Vaporator_09'],
      check: (at) => near(at.Vaporator_09, [40, -1.3, 20], 1)
    }
  },

  // A TIE fighter on a straight path along X, destroyed on the way: it left the path's start and stayed on its line.
  'paths': {
    stock: 'data/level/lv_0',
    edit: async (tool) => {
      const { added } = await tool('rs64_level_add_enemy', { sub: 12, pos: [30, -14, 60] });

      const paths = async () => (await tool('rs64_level_objects', { type: 3, limit: 2000 })).items;
      const stock = new Set((await paths()).map((p) => p.name));

      await tool('rs64_level_rename_object', { type: 0, index: added.index, name: 'path_tie' });
      await tool('rs64_level_set_link', { type: 0, index: added.index, link: 'path', value: '__new' });

      const path = (await paths()).find((p) => !stock.has(p.name));

      await tool('rs64_level_set_path_points', { type: 3, index: path.index, points: [20, 30, 100, 110].map((x) => [x, -14, 60]) });
      await tool('rs64_rules_set', { rules: [{ when: 'after', seconds: 5, actions: [{ do: 'destroy', unit: 'path_tie' }] }] });
    },
    expect: {
      kills: ['path_tie'],
      check: ({ path_tie: [x, y, z] }) => (x > 35 && x < 100 && Math.abs(y + 14) < 2 && Math.abs(z - 60) < 2 ? null : `path_tie was destroyed at ${[x, y, z]}, off its path`)
    }
  },

  // Mos Eisley ground painted with The Battle of Hoth's snow: a texture added from another level through the paint panel, tile paint and
  // Soft paint with it. The level keeps its own _TEX and _PAINT.
  'eisley-snow': {
    from: 'data/level/lv_0',
    title: 'Eisley Snow',
    description: 'Hold the snow.',
    flying: true,
    shape: async (tool, sx, sz, page) => {
      await page.evaluate(() => setEditMode('terrain'));
      await page.waitForTimeout(500);
      await page.click('[data-sculpt=paint]');
      await page.selectOption('#sculptTexFrom', 'data/level/lv_i');
      await page.locator('#sculptPalette canvas').first().click();
      await settle(page);

      const s = await page.evaluate(() => ({ dir: sculpt.dir, tex: sculpt.tex, ids: sculpt.texIds.length }));

      assert.equal(s.tex, s.ids - 1, 'the added texture is the newest id and picked');
      await tool('rs64_terrain_brush', { tool: 'paint', x: sx, z: sz + 30, radius: 24, texture: s.tex });
      await tool('rs64_terrain_brush', { tool: 'blend', x: sx + 40, z: sz + 50, radius: 20, strength: 1, texture: s.tex });

      const files = await page.evaluate(async (dir) => ({
        tex: (await rom.read(dir + '_TEX')).byteLength,
        paint: (await rom.read(paintPath(dir))).byteLength
      }), s.dir);

      console.log('  ', s.dir, 'ids', s.ids, 'files', JSON.stringify(files));
      assert.ok(files.paint > 0, 'Soft paint made painted textures');

      // A mix: each tile in the brush takes one of the three.
      const mix = [s.tex, 0, 1];

      const before = await page.evaluate(() => [...sculpt.grid.tex]);

      await tool('rs64_terrain_brush', { tool: 'paint', x: sx - 30, z: sz - 10, radius: 12, texture: mix });

      const used = await page.evaluate((was) => [...new Set([...sculpt.grid.tex].filter((t, i) => t !== was[i]))], before);

      console.log('  mixed tiles use', used.join(' '));
      assert.ok(used.every((t) => mix.includes(t)) && used.length > 1, 'the mixed brush paints only its textures, more than one of them');

      // "Copy from another level": the search narrows the stock paths to the level typed.
      await page.evaluate(() => setEditMode('objects'));

      const tie = await tool('rs64_level_add_enemy', { sub: 19, pos: [sx, -6, sz + 8] });
      const added = tie.added ?? tie.object ?? tie;

      await tool('rs64_level_rename_object', { type: added.type, index: added.index, name: 'path_test' });
      await page.evaluate(() => selectNamed('path_test'));
      await page.waitForTimeout(800);

      await page.locator('.searchPick input[placeholder="Path"]').first().click();
      await page.locator('.pickMenu button', { hasText: 'Copy from another level' }).first().click();
      await settle(page);

      // Typed key by key: fill sets the value without the key events a handler can cancel.
      await page.locator('.pathCopy input').pressSequentially('hoth');

      const shown = await page.$$eval('.pathCopy option', (os) => os.filter((o) => !o.hidden).map((o) => o.text));

      console.log('  paths for "hoth":', shown.length, shown[0]);
      assert.ok(shown.length && shown.every((t) => /hoth/i.test(t)), 'only Hoth paths are left');
      await page.selectOption('.pathCopy select', { label: shown[0] });
      await settle(page);

      const links = await tool('rs64_level_links', { type: added.type, index: added.index });

      console.log('  path now', links.links.path);
      assert.ok(links.links.path, 'the copied path is the bomber\'s');
    }
  },

  // A water level grown past its range: the water must stay at the same world height.
  'water-cliffs': {
    from: 'data/level/lv_2',
    title: 'Water Cliffs',
    description: 'Hold the cliffs.',
    flying: true,
    shape: async (tool, sx, sz, page) => {
      const water = () => page.evaluate(async () => {
        const w = datWaterGet(await rom.read(selected + '/dat'));

        return { stored: w.level, world: w.level * new DataView(sculpt.base.buffer, sculpt.base.byteOffset).getFloat32(0x10), waves: w.waves };
      });

      await tool('rs64_terrain_brush', { tool: 'lower', x: sx, z: sz, radius: 1, amount: 0.01 });

      const before = await water();

      await tool('rs64_terrain_brush', { tool: 'raise', x: sx + 20, z: sz + 20, radius: 12, amount: 25 });

      const after = await water();

      console.log('  water', before, '->', after);
      assert.ok(Math.abs(after.world - before.world) <= 0.5 * (after.world / after.stored), 'water stays at its world height');
    }
  },

  // A blank level whose whole floor is dug deep under a water plane, the player start left up in the air above the water, so a craft that
  // dives meets the water long before the ground.
  'water-deep': {
    from: 'data/level/lv_2',
    title: 'Water Deep',
    description: 'Dive into the sea.',
    shape: async (tool, sx, sz, page) => {
      const groundAt = async (at) => (await tool('rs64_terrain_get', { points: [at] })).points[0].y;
      const top = await groundAt([sx, sz]);

      await tool('rs64_terrain_brush', { tool: 'lower', x: sx, z: sz, radius: 400, amount: 40, square: true, hard: true, followObjects: false });

      const floor = await groundAt([sx, sz]);
      const step = await page.evaluate(() => new DataView(sculpt.base.buffer, sculpt.base.byteOffset).getFloat32(0x10));

      await tool('rs64_level_look_set', { level: 'data/level/water_deep', water: { on: true, level: Math.round((top + 10) / step), waves: 3, speed: 0.5 } });

      const water = (await tool('rs64_level_look_get', { level: 'data/level/water_deep' })).water;

      console.log('  water-deep ground', top, 'floor', floor, 'water', water, 'world', water.level * step);
      assert.ok(water.on && floor > water.level * step + 15, 'the pit floor lies well below the water');
    }
  },

  // A stock Mos Eisley mod: an added camera, an enemy on a new edited path that sets off a trigger area (camera shot + message rule),
  // and a start rule playing an imported recording. The game log shows [shots] and [rules] lines when each fires.
  // Defection at Corellia's stock mission changed through the Level-wide events buttons: Remove on the counter 5 rule, Edit on the shuttle cut
  // (then its voice 5 line deleted in the script box). The export holds only those two changes.
  'corellia-stock-edit': {
    stock: 'data/level/lv_3',
    edit: async (tool, page) => {
      const row = (text) => page.locator('#linksPanel details.stock').filter({ hasText: text }).first();

      await page.click('#editTab');
      await page.waitForTimeout(500);
      await page.click('#btnRules');
      await page.waitForTimeout(500);

      await row('voice 316').locator('summary').click();
      await row('voice 316').locator('button[title^="Take this rule out"]').click();
      await page.waitForTimeout(500);
      assert.match(await row('voice 316').locator('summary').textContent(), /taken out by your mod/);

      await row('camera Camera_HL_Shuttle').locator('summary').click();
      await row('camera Camera_HL_Shuttle').locator('button[title^="Edit a copy"]').click();
      await page.waitForTimeout(500);

      const box = page.locator('#linksPanel textarea').last();
      const before = await box.inputValue();

      assert.match(before, /remove stock_80102b58/);
      assert.match(before, /as stock_80103384/);
      await box.fill(before.replace(/\n *voice 5\n/, '\n'));
      await box.dispatchEvent('input');
      await box.blur();
      await settle(page);

      const rules = await tool('rs64_rules_get', {});

      console.log('  rules', JSON.stringify(rules).slice(0, 600));
    }
  },

  'eisley-flyer': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      await page.click('#editTab');
      await page.evaluate(() => setEditMode('objects'));
      await page.waitForTimeout(800);

      await page.evaluate(() => {
        placing = 'enemy:12';
        renderAddList();
      });

      const box = await page.locator('canvas').first().boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height * 0.65;
      const label = () => page.$eval('#flyHeight', (el) => (el.hidden ? null : el.textContent));

      await page.mouse.move(x, y);
      await page.waitForTimeout(800);
      await page.mouse.move(x + 2, y);

      const first = await label();

      await page.keyboard.down('Shift');
      await page.mouse.move(x + 2, y - 40, { steps: 4 });

      const raised = await label();

      await page.screenshot({ path: join(projects, 'eisley-flyer.png') });
      console.log('  height', first, '->', raised);
      assert.match(first ?? '', /^5\.6 above ground$/);
      assert.ok(parseFloat(raised) > 6.5, 'Shift + move up raised it');

      const before = (await tool('rs64_level_objects', { type: 0 })).items.length;

      await page.mouse.click(x + 2, y - 40);
      await page.keyboard.up('Shift');
      await settle(page);

      const units = (await tool('rs64_level_objects', { type: 0 })).items;
      const tie = units.at(-1);
      const above = await page.evaluate((p) => flyLand.ground(p[0], p[2]) - p[1], tie.pos);

      console.log('  placed', tie.kind, tie.pos, 'above ground', above.toFixed(2));
      assert.equal(units.length, before + 1);
      assert.ok(Math.abs(above - parseFloat(raised)) < 0.1, 'it sits at the height shown');
    }
  },

  // A TIE switched to the rebels and an attack order sent after everything on the other side, through the unit and path event panels.
  'eisley-sides': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      const n = await page.evaluate(async () => {
        const bombers = parseDAT(await rom.read(selected + '/dat')).items.filter((x) => x.type === 0 && x.sub === 0x13);

        for (const it of bombers)
          await editAsset(selected + '/dat', (b) => unitSideSet(b, it, 0), 'Side');

        return bombers.length;
      });

      console.log('   rebel bombers', n);
      assert.equal(n, 6);
    }
  },

  'eisley-rebel-wave': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      const before = await page.evaluate(async () => {
        const items = parseDAT(await rom.read(selected + '/dat')).items;
        const path = items.find((x) => isFlightPath(x) && x.name).name;
        const d = await readRules(selected);

        d.rules.push({ when: 'start', actions: [{ do: 'spawn', kind: 0x0C, count: 2, path, side: 'rebel' }] });
        await writeRules(selected, d, 'Add rule');
        await openRulesPanel({ kind: 'level', focus: d.rules.length - 1 });

        return items.filter((x) => x.type === 0).length;
      });

      await page.waitForTimeout(800);
      await page.locator('button', { hasText: 'Create wave' }).first().click();
      await settle(page);

      const sides = await page.evaluate(async (n) => {
        const dv = await rom.read(selected + '/dat');

        return parseDAT(dv).items.filter((x) => x.type === 0).slice(n).map((x) => unitSideGet(dv, x));
      }, before);

      console.log('   wave sides', sides.join(' '));
      assert.deepEqual(sides, [0, 0]);
    }
  },

  'eisley-orders-buildings': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      const n = await page.evaluate(async () => {
        const orders = parseDAT(await rom.read(selected + '/dat')).items.filter((x) => x.type === 7 && x.sub === 0x20);

        for (const it of orders)
          await editAsset(selected + '/dat', (b) => orderCategorySet(b, it, 3), 'Goes after');

        return orders.length;
      });

      assert.equal(n, 14);
    }
  },

  'nonnah-rebel-ties': {
    stock: 'data/level/lv_2',
    edit: async (tool, page) => {
      const n = await page.evaluate(async () => {
        const ties = parseDAT(await rom.read(selected + '/dat')).items.filter((x) => x.type === 0 && [0x0C, 0x12, 0x13].includes(x.sub));

        for (const it of ties)
          await editAsset(selected + '/dat', (b) => unitSideSet(b, it, 0), 'Side');

        return ties.length;
      });

      console.log('   rebel TIEs', n);
      assert.ok(n > 0);
    }
  },

  'seerdon-rebel-ties': {
    stock: 'data/level/lv_e',
    edit: async (tool, page) => {
      const n = await page.evaluate(async () => {
        const ties = parseDAT(await rom.read(selected + '/dat')).items.filter((x) => x.type === 0 && /^FF_TIE_1(08|10)/.test(x.name ?? ''));

        for (const it of ties)
          await editAsset(selected + '/dat', (b) => unitSideSet(b, it, 0), 'Side');

        return ties.length;
      });

      assert.equal(n, 4);
    }
  },

  'nonnah-sides': {
    stock: 'data/level/lv_2',
    edit: async (tool, page) => {
      await page.click('#editTab');
      await page.evaluate(() => setEditMode('objects'));
      await page.waitForTimeout(800);

      const tie = await page.evaluate(async () => parseDAT(await rom.read(selected + '/dat')).items.find((x) => x.type === 0 && [0x0C, 0x12, 0x13].includes(x.sub) && x.name));

      await page.evaluate((n) => selectNamed(n), tie.name);
      await page.waitForTimeout(800);

      const side = page.locator('#selFields .shotRow', { hasText: 'Side' }).locator('select');

      assert.equal(await side.inputValue(), '1', 'a stock TIE is imperial');
      await side.selectOption('0');
      await settle(page);

      const after = await page.evaluate(async (n) => {
        const dv = await rom.read(selected + '/dat');

        return unitSideGet(dv, parseDAT(dv).items.find((x) => x.type === 0 && x.name === n));
      }, tie.name);

      console.log('  ', tie.name, 'side now', after);
      assert.equal(after, 0);

      await page.evaluate(() => setEditMode('paths'));
      await page.waitForTimeout(800);

      const picked = await page.evaluate(() => {
        const o = editObjects().find(([, x]) => x.type === 7 && x.sub === 0x20)?.[0];

        select(o);

        return sel?.it?.index;
      });

      assert.ok(picked != null, 'an attack order to select');
      await page.waitForTimeout(800);

      const goes = page.locator('#selFields .shotRow', { hasText: 'Goes after' }).locator('select');

      console.log('   attack order goes after', await goes.inputValue());
      await goes.selectOption('4');
      await settle(page);

      const cat = await page.evaluate(async (i) => {
        const dv = await rom.read(selected + '/dat');

        return orderCategoryGet(dv, parseDAT(dv).items.find((x) => x.type === 7 && x.sub === 0x20 && x.index === i));
      }, picked);

      assert.equal(cat, 4);
      await page.screenshot({ path: join(projects, 'nonnah-sides.png') });
    }
  },

  'eisley-events': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      const added = (x) => x.added ?? x.object ?? x;
      const cam = added(await tool('rs64_level_add_object', { copyType: 0, copyIndex: 84, pos: [24, -9, 24] }));

      await tool('rs64_level_rename_object', { type: cam.type, index: cam.index, name: 'test_cam' });

      const tie = added(await tool('rs64_level_add_enemy', { sub: 19, pos: [20, -6, 22] }));

      await tool('rs64_level_rename_object', { type: tie.type, index: tie.index, name: 'test_bomber' });
      await tool('rs64_level_set_link', { type: tie.type, index: tie.index, link: 'path', value: '__new' });

      const pathName = (await tool('rs64_level_links', { type: tie.type, index: tie.index })).links.path;
      const path = (await tool('rs64_level_objects', { type: 3 })).items.find((i) => i.name === pathName);

      await tool('rs64_level_set_path_points', {
        type: 3,
        index: path.index,
        points: [[20, -6, 22], [24, -6, 30], [28, -6, 38], [32, -6, 46], [36, -6, 54], [40, -6, 62]]
      });

      const zone = added(await tool('rs64_level_add_object', { copyType: 7, copyIndex: 20, pos: [30, -6, 42] }));

      await tool('rs64_level_rename_object', { type: zone.type, index: zone.index, name: 'test_zone' });
      await tool('rs64_level_set_link', { type: zone.type, index: zone.index, link: 'setOffBy', value: ['test_bomber'] });
      await tool('rs64_level_set_link', { type: zone.type, index: zone.index, link: 'cameraShot', value: 'test_cam' });

      await page.evaluate(() => {
        const pcm = Int16Array.from({ length: 16000 }, (_, i) => Math.round(8000 * Math.sin((i * 2 * Math.PI * 440) / 8000)));

        return editAsset('mod/assets/level/lv_0/rule_tone', () => encodeMort(pcm), 'Recording: rule');
      });

      await tool('rs64_rules_set', { rules: [
        { when: 'after', seconds: 3, actions: [{ do: 'recording', file: 'rule_tone' }, { do: 'camera', camera: 'test_cam' }] },
        { when: 'enter', object: 'test_zone', actions: [{ do: 'message', text: 'UNIT TRIGGER', seconds: 3 }] }
      ] });

      console.log('  path', pathName, 'links', JSON.stringify((await tool('rs64_level_links', { type: zone.type, index: zone.index })).links));
    }
  },

  // Chapter I's crawl moved to Mon Calamari: its backdrop and four V-wings fly by in the game.
  'crawl-planet': {
    stock: 'data/level/lv_0',
    edit: async (tool) => {
      const c = await tool('rs64_crawl', { level: 'data/level/lv_0', title: 'PLANET TEST', planet: 3 });

      assert.equal(c.planet, 3);
    }
  },

  // The Naboo Starfighter's (encrypted) body textures painted black: the game must decrypt, patch and re-encrypt koelsch_HMT.
  'naboo-black': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      await page.evaluate(() => editAsset('data/pl_crafts/koelsch_HMT', (bytes) => {
        const out = bytes.slice();

        for (const t of parseHMT(dvOf(bytes)).textures.filter((x) => ['topmain_a_scndt', 'huibuh_ckpsd01', 'huibuh_jetsd01'].includes(x.name)))
          out.fill(0, t.pix, t.pix + t.w * t.rows);

        return out;
      }, 'Naboo black'));
    }
  },

  // Mos Eisley grown from 72 x 72 to 128 x 128 cells (past the largest stock map, 100 x 100), the player starting on the new ground.
  'eisley-wide': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      await page.click('#editTab');
      await page.click('[data-mode="terrain"]');
      await page.waitForFunction(() => !!sculpt?.grid, null, { timeout: 30000 });
      await page.evaluate(() => growMapSides({ dir: sculpt.dir, w: sculpt.grid.w, h: sculpt.grid.h, level: lightsLevel?.level, add: [0, 56, 0, 56] }));
      await settle(page);
      assert.equal(await page.evaluate(() => sculpt?.grid?.w), 128, 'the editor reloaded at the new size');
      await tool('rs64_level_set_object', { type: 0, index: 0, pos: [200, -20, 40] });
    }
  },

  // The Search for the Nonnah (water) grown from 96 x 96 to 128 x 128, the player starting over the new sea.
  'nonnah-wide': {
    stock: 'data/level/lv_2',
    edit: async (tool, page) => {
      await page.evaluate(() => editAsset('data/level/lv_2/hmp', (bytes) => RS64.hmpResize(bytes, 128, 128), 'Grow map'));

      const start = (await tool('rs64_level_objects', { type: 0 })).items.find((i) => i.kind.startsWith('Player start'));

      await tool('rs64_level_set_object', { type: 0, index: start.index, pos: [228, start.pos[1], 228] });
    }
  },

  // Rendezvous on Barkhesh grown 8 cells on every side (64 -> 80): the level moves 16 units toward +X and +Z with its old ground, so its
  // mission recording must play out the same.
  'barkhesh-grown': {
    stock: 'data/level/lv_1',
    edit: async (tool, page) => {
      const before = await page.evaluate(async () => {
        const dat = parseDAT(await rom.read('data/level/lv_1/dat')).items;
        const cut = parseCutscene(await rom.read('data/cuts/id1_intro'));

        return { pos: dat.map((i) => i.pos), path: dat.find((i) => i.points?.length)?.points[0], cam: cut.camera[0][0] };
      });

      await page.click('#editTab');
      await page.click('[data-mode="terrain"]');
      await page.waitForFunction(() => !!sculpt?.grid, null, { timeout: 30000 });
      await page.evaluate(() => growMapSides({ dir: sculpt.dir, w: sculpt.grid.w, h: sculpt.grid.h, level: lightsLevel?.level, add: [8, 8, 8, 8] }));
      await settle(page);

      const after = await page.evaluate(async () => {
        const dat = parseDAT(await rom.read('data/level/lv_1/dat')).items;
        const cut = parseCutscene(await rom.read('data/cuts/id1_intro'));
        const hmp = parseHMP(await rom.read('data/level/lv_1/hmp'));

        return { size: [hmp.w, hmp.h], pos: dat.map((i) => i.pos), path: dat.find((i) => i.points?.length)?.points[0], cam: cut.camera[0][0] };
      });

      assert.deepEqual(after.size, [80, 80], 'map size');
      before.pos.forEach((p, i) => assert.ok(Math.abs(after.pos[i][0] - p[0] - 16) < 1e-3 && Math.abs(after.pos[i][2] - p[2] - 16) < 1e-3 && after.pos[i][1] === p[1], `item ${i} moved 16`));
      assert.ok(Math.abs(after.path[0] - before.path[0] - 16) < 1e-3, 'path points moved');
      assert.ok(Math.abs(after.cam - before.cam - 64) < 1e-2, 'intro camera moved 16 units (64 in the file)');
    }
  },

  // An enemy model import: the probe droid (data/imp_stuff/prbdroid_HOB) replaced by a red pyramid. The droid 23 units ahead of the
  // Mos Eisley start at mission frame 90 shows it.
  'eisley-pyramid': {
    stock: 'data/level/lv_0',
    edit: (tool, page) => page.evaluate(async () => {
      const path = 'data/imp_stuff/prbdroid_HOB';
      const hob = parseHOB(await rom.read(path));
      const P = [[0, 10, 0], [-5, 0, -5], [5, 0, -5], [5, 0, 5], [-5, 0, 5]];
      const red = 0xFF2020FF;
      const tris = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1], [1, 3, 2], [1, 4, 3]].map((f) => ({ p: f.map((i) => P[i]), uv: null, rgba: [red, red, red] }));

      await editAsset(path, (b) => RS64.hobImportCraft(b, hob, tris, { mat: 0 }), 'Pyramid');
    })
  },

  // The Models tab's Import model on an enemy (the probe droid) and on one building of Mos Eisley's level package, from a .glb cone.
  'import-models': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      page.on('dialog', (d) => console.log('  dialog:', d.message()));

      await page.evaluate(async () => {
        const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
        const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 2, 6), new THREE.MeshStandardMaterial({ color: 0xff2020 }));
        const glb = await new GLTFExporter().parseAsync(cone, { binary: true });

        window.pickImage = async () => new File([glb], 'cone.glb');
      });

      const run = async (id, object) => {
        const before = await page.evaluate((p) => rom.read(p).then((d) => d.byteLength), id + '_HOB');

        await tool('rs64_open', { kind: 'model', id, ...(object == null ? {} : { object }) });
        await page.click('#btnImport');
        await page.click('dialog[open] button:text-is("Import")');
        await settle(page);

        const after = await page.evaluate((p) => rom.read(p).then((d) => d.byteLength), id + '_HOB');

        console.log(' ', id, object ?? '', before, '->', after);

        return after !== before;
      };

      assert.ok(await run('data/imp_stuff/prbdroid'), 'the probe droid took the cone');
      assert.ok(await run('data/level/lv_0/opkg', 5), 'the homestead took the cone');
    }
  },

  // Three new hangar ships, one per free spot, each a coloured cone (Import model) so they are told apart in the hangar and in a mission:
  // Red Wing from the X-wing, Green Fin from the A-wing, Blue Bolt from the Y-wing.
  'new-ship': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      for (const [craft, name, color] of [['xwing', 'Red Wing', 0xff2020], ['awing', 'Green Fin', 0x20ff20], ['ywing', 'Blue Bolt', 0x2040ff]])
      {
        await page.evaluate(async (color) => {
          const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
          const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 3, 6).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color }));
          const glb = await new GLTFExporter().parseAsync(cone, { binary: true });

          window.pickImage = async () => new File([glb], 'cone.glb');
        }, color);

        const { ship } = await tool('rs64_new_ship', { craft, name });

        console.log('  ship', JSON.stringify(ship));
        await page.click('#btnImport');
        await page.click('dialog[open] button:text-is("Import")');
        await settle(page);
      }

      const ships = await page.evaluate(() => rom.read('mod/ships.json').then((d) => JSON.parse(new TextDecoder().decode(d)).ships));

      assert.deepEqual(ships.map((s) => s.id), ['red_wing', 'green_fin', 'blue_bolt']);

      // The HUD icon drawing matches the game's own icons: a stock craft's top view against its icon, by overlap of the shapes (the
      // Falcon is lopsided, so a mirrored view would score lower than as drawn).
      const fit = await page.evaluate(async () => {
        const score = async (model, icon) => {
          const dv = await rom.read(icon);
          const { w, h } = hudIconSize(dv);
          const px = 4 + dv.getUint32(4);
          const mine = await topViewPixels(model, w, h);
          const theirs = (x, y) => (dv.getUint8(px + y * w + x) & 15) > 3;
          const views = { asDrawn: (x, y) => [x, y], mirrored: (x, y) => [w - 1 - x, y], upsideDown: (x, y) => [x, h - 1 - y] };
          const out = {};

          for (const [name, at] of Object.entries(views))
          {
            let both = 0;
            let either = 0;

            for (let y = 0; y < h; y++)
              for (let x = 0; x < w; x++) {
                const [sx, sy] = at(x, y);
                const a = mine[(sy * w + sx) * 4 + 3] > 48;
                const b = theirs(x, y);

                both += a && b;
                either += a || b;
              }

            out[name] = +(both / either).toFixed(2);
          }

          return out;
        };

        return { xwing: await score('data/pl_crafts/xwing', 'data/ov/1v_xwing'), falcon: await score('data/pl_crafts/falcon', 'data/ov/1v_falcon') };
      });

      console.log('  icon fit', JSON.stringify(fit));

      for (const f of Object.values(fit))
        assert.ok(f.asDrawn >= Math.max(f.mirrored, f.upsideDown) && f.asDrawn > 0.5, 'the top view matches the game\'s icon');

      // The blueprint line drawing the same way round: the X-wing's against its stock blueprint, lit pixels near lit pixels.
      const bpFit = await page.evaluate(async () => {
        const dv = await rom.read('data/blueprints/xwing');
        const { w, h } = hudIconSize(dv);
        const px = 4 + dv.getUint32(4);
        const theirs = (x, y) => (((y * w + x) & 1 ? dv.getUint8(px + ((y * w + x) >> 1)) & 15 : dv.getUint8(px + ((y * w + x) >> 1)) >> 4)) > 3;
        const mine = await topViewPixels('data/pl_crafts/xwing', w, h, true);
        const lit = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mine[(y * w + x) * 4] > 48;
        const out = {};

        for (const [name, flip] of [['asDrawn', false], ['upsideDown', true]])
        {
          let near = 0;
          let all = 0;

          for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++)
              if (theirs(x, y))
              {
                const sy = flip ? h - 1 - y : y;

                all++;
                near += [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => lit(x + dx, sy + dy)));
              }

          out[name] = +(near / all).toFixed(2);
        }

        return out;
      });

      console.log('  blueprint fit', JSON.stringify(bpFit));
      assert.ok(bpFit.asDrawn > bpFit.upsideDown, 'the blueprint is nose up');
    }
  },

  // A new ship (a red cone from the X-wing) placed by hand between the Falcon and the snowspeeder, a spot none of the presets use; the
  // placement map opens and draws first.
  'ship-placed': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      await page.evaluate(async () => {
        const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
        const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 3, 6).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xff2020 }));
        const glb = await new GLTFExporter().parseAsync(cone, { binary: true });

        window.pickImage = async () => new File([glb], 'cone.glb');
      });

      const { ship } = await tool('rs64_new_ship', { craft: 'xwing', name: 'Red Wing' });

      await page.click('#btnImport');
      await page.click('dialog[open] button:text-is("Import")');
      await settle(page);
      await page.click('#btnPlaceShip');
      await page.waitForSelector('dialog[open] canvas');
      await page.click('dialog[open] button:text-is("Cancel")');

      const placed = await tool('rs64_place_ship', { ship: ship.id, x: 22.5, z: -7.5 });

      console.log('  placed', JSON.stringify(placed));
      assert.ok(Math.abs(placed.ship.stop[1] - 0.48) < 0.05, 'the camera looks along its route near the spot');
    }
  },

  // Mos Eisley's intro rebuilt from blank: an X-wing flying past a moving camera, with a voice line, 6 seconds.
  'blank-intro': {
    stock: 'data/level/lv_0',
    edit: async (tool, page) => {
      await tool('rs64_open', { kind: 'cutscene', id: 'data/cuts/id0_intro' });
      await tool('rs64_cutscene_edit', { op: 'blank' });
      await tool('rs64_cutscene_edit', { op: 'setLength', seconds: 6 });

      const { actor } = await tool('rs64_cutscene_add_actor', { model: 'pl_crafts/xwing' });
      const cam = await page.evaluate(() => cut.file.cameras.findIndex(Boolean));

      await tool('rs64_cutscene_set_key', { actor: actor.index, seconds: 0, levelPos: [20, -8, 10], rotation: [0, 0, 0] });
      await tool('rs64_cutscene_set_key', { actor: actor.index, seconds: 6, levelPos: [20, -8, 40], rotation: [0, 0, 0] });
      await tool('rs64_cutscene_set_key', { camera: cam, seconds: 0, levelPos: [28, -10, 14] });
      await tool('rs64_cutscene_set_key', { camera: cam, seconds: 6, levelPos: [28, -10, 30] });
      await tool('rs64_cutscene_add_event', { type: 0, seconds: 1, params: [5] });

      const c = await tool('rs64_cutscene', {});

      console.log('  intro', c.length ?? c.seconds, 'actors', c.actors?.length, 'events', c.events?.length);
    }
  }
};
