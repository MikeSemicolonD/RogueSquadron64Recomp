// node tools/web/rs64-explorer/tests/test_e2e_docs.mjs <rom.z64> [--browser <channel>] [--only <scenario,...>] [--platform windows|linux]   (US v1.0 ROM, a Release build)
// The modding docs (docs/wiki and docs/guides), followed as a modder would: each scenario does a page's steps (in the RS64 Explorer by clicking, starting
// from the page as it opens), installs the export as the page says, plays it in a copy of the Release game and checks what the page
// promises from the game's log. Logs go to dumps/e2e/. To add one, append to SCENARIOS with the page it follows.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { acceptDialog, arg, exportMod, launchExplorer, repo } from './page.mjs';
import { STAGE, installFolder, installMod, judge, play, stageGame } from './game.mjs';

const romPath = process.argv[2];

assert.ok(romPath && !romPath.startsWith('--'), 'usage: test_e2e_docs.mjs <rom.z64> [--browser <channel>] [--only <scenario,...>]');

const only = arg('--only', '').split(',').filter(Boolean);

createRequire(import.meta.url)('../rs64assets.js');

const explorer = await launchExplorer({ browser: arg('--browser', 'msedge') });

// ---- Explorer steps, named as the wiki names them. Each clicks what a modder clicks; reading the page is only to find where to click. ----

// The Explorer as it opens with the ROM loaded; page errors land in errors. answer is typed into a name prompt.
async function fresh({ answer } = {})
{

  const errors = [];

  const page = await explorer.open({
    rom: romPath,
    setup: (p) => {
      p.on('dialog', (d) => (answer && d.type() === 'prompt' ? d.accept(answer) : acceptDialog(d)));
      p.on('pageerror', (e) => errors.push(e.message));
    }
  });

  return { page, errors };
}

// "In Levels, pick a level."
async function openLevel(page, title)
{

  await page.click('#tabLevels');
  await page.locator('.row', { hasText: title }).first().click();
  await page.waitForTimeout(2500);
}

// "New blank level", then "Flying level" or "Walker level".
async function newBlankLevel(page, kind = 'Flying level')
{

  await page.getByRole('button', { name: 'New blank level' }).click();
  await page.getByRole('button', { name: new RegExp(kind) }).click();
  await page.waitForTimeout(4000);
}

// "Level settings…": title, description and approved craft.
async function levelSettings(page, { title, description, craft = [] })
{

  await page.getByRole('button', { name: 'Level settings…' }).click();

  const win = page.locator('#levelPanel');

  await win.getByLabel('Title', { exact: true }).fill(title);
  await win.getByLabel('Description', { exact: true }).fill(description);

  for (const c of craft)
    await win.getByLabel(c, { exact: true }).check();

  // The Id line under the title: what --boot-target takes.
  const id = (await win.locator('#levelId').textContent()).replace(/^Id: /, '');

  await page.click('#levelClose');

  return id;
}

// The edit mode buttons: Objects, Events or Terrain.
const editMode = (page, mode) => page.locator(`button[title^="${mode}:"]`).click();

// Where the level's units of a subtype are drawn (as models or as markers), in page pixels.
const unitsOnScreen = (page, sub) => page.evaluate((sub) => {
  const out = [];
  const r = renderer.domElement.getBoundingClientRect();

  scene.traverse((o) => {
    const it = o.userData.placedItem ?? o.userData.item;

    if (it && it.type === 0 && it.sub === sub && o.visible)
    {
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).project(camera);

      out.push({ name: it.name, x: r.x + (c.x + 1) / 2 * r.width, y: r.y + (1 - c.y) / 2 * r.height });
    }
  });

  return out;
}, sub);

// "Add to level": pick an item and click where it goes; enemies keep placing until Esc.
async function addToLevel(page, label, spots)
{

  await page.getByRole('button', { name: label, exact: true }).click();

  for (const s of spots)
  {
    await page.mouse.move(s.x, s.y);
    await page.waitForTimeout(400);
    await page.mouse.click(s.x, s.y);
    await page.waitForTimeout(800);
  }

  await page.keyboard.press('Escape');
}

// "Objectives…", "Add objective", click units in the view, Esc.
async function destroyObjective(page, spots)
{

  await page.click('#btnObjectives');
  await page.getByRole('button', { name: 'Add objective' }).click();

  for (const s of spots)
  {
    await page.mouse.click(s.x, s.y);
    await page.waitForTimeout(600);
  }

  await page.keyboard.press('Escape');
  await page.click('#objClose');
}

// The exported zip's levels.json entry for the level with this title (its id and folder keep the name it was made with).
const levelEntry = async (zip, title) => {
  const files = await RS64.zipUnpack(new Uint8Array(zip));
  const json = [...files].find(([n]) => n.endsWith('/levels.json'));

  return json && JSON.parse(new TextDecoder().decode(json[1])).levels?.find((l) => l.title === title);
};

// doc: the page and section followed; run returns why it failed, or null.
const SCENARIOS = [
  {
    name: 'custom level: try the example',
    doc: 'docs/wiki/Make-a-Custom-Level.md#try-the-example',
    run: async () => {
      // 1. Unzip it into the game's mods folder and check it's on in the Mods window.
      const [folder] = await installMod(readFileSync(join(repo, 'docs/wiki/files/desert-hunt.zip')));
      const { id } = JSON.parse(readFileSync(join(STAGE, 'mods', folder, 'mod.json'), 'utf8'));

      if (id !== folder)
        return `the zip's mod.json id is ${id}, its folder ${folder}: export it with Export mod`;

      // 3. The page's own command: it flies the recorded run, which downs the three TIEs and ends on the medal screen.
      const done = [/\[levels\] playing desert_hunt/, /\[mission\].* win\b/];

      const run = await play('custom level try the example', {
        args: ['--boot-target', 'level:desert_hunt', '--replay', `mods/${folder}/desert_hunt.rec`, '--keep-running'],
        until: done
      });

      const kills = run.lines.filter((l) => l.startsWith('[kill]')).length;

      return judge(run, done) ?? (kills === 3 ? null : `${kills} kills, the page says 3 (${run.log})`);
    }
  },
  {
    name: 'custom level: a short hunt on Tatooine',
    doc: 'docs/wiki/Make-a-Custom-Level.md#example-a-short-hunt-on-tatooine',
    run: async () => {
      const { page, errors } = await fresh();

      try {
        // 1. Open Ambush at Mos Eisley and pick New blank level, then Flying level.
        await openLevel(page, 'Ambush at Mos Eisley');
        await newBlankLevel(page, 'Flying level');

        // 2. Level settings…: title Desert Hunt, a description, the X-wing approved.
        const id = await levelSettings(page, { title: 'Desert Hunt', description: 'Down the three TIE fighters over the desert.', craft: ['X-wing'] });

        // 3. In Objects mode, Add to level, TIE fighter, click three spots ahead of the start.
        await editMode(page, 'Objects');

        const [start] = await unitsOnScreen(page, 1);

        assert.ok(start, 'the player start is not drawn');
        await addToLevel(page, 'TIE fighter', [[-70, -50], [0, -70], [70, -50]].map(([dx, dy]) => ({ x: start.x + dx, y: start.y + dy })));

        const ties = await unitsOnScreen(page, 12);

        if (ties.length !== 3)
          return `${ties.length} TIE fighters placed, the page places 3`;

        // 4. Objectives…, Add objective, click all three in the view.
        await destroyObjective(page, ties);

        // 5. Set the medals and Play in game: the export stands in for Play in game.
        const zip = await exportMod(page);
        const level = await levelEntry(zip, 'Desert Hunt');
        const goal = level?.objectives?.[0];

        if (errors.length)
          return `page error: ${errors[0]}`;

        if (level?.title !== 'Desert Hunt' || !level.craft?.includes('xwing') || level.id !== id)
          return `levels.json entry (Level settings shows id ${id}): ${JSON.stringify(level).slice(0, 300)}`;

        if (goal?.goal !== 'destroy' || goal.count !== 3)
          return `the objective is not destroy 3: ${JSON.stringify(level.objectives).slice(0, 300)}`;

        await installMod(zip);

        const playing = [new RegExp(`\\[levels\\] playing ${level.id}\\b`)];
        const run = await play('custom level a short hunt on tatooine', { args: ['--boot-target', `level:${level.id}`], until: playing, linger: 20 });

        return judge(run, playing);
      } finally {
        await page.close();
      }
    }
  },
  {
    name: 'cutscene: an X-wing flies past the camera',
    doc: 'docs/wiki/Make-a-Cutscene-Mod.md#example-an-x-wing-flies-past-the-camera',
    run: async () => {
      const { page, errors } = await fresh();

      try {
        // 1. Open the Ambush at Mos Eisley intro and click the pencil.
        await openLevel(page, 'Ambush at Mos Eisley');
        await page.selectOption('#cutPick', { label: 'Intro' });
        await page.waitForTimeout(3000);
        await page.click('#cutEdit');

        // 2. Actor… the X-wing player craft.
        await page.selectOption('#cutAddActor', { label: 'X-wing' });
        await page.waitForTimeout(1500);

        // 3. Draw route, click three points across the view, Esc.
        await page.click('#cutRoute');

        const v = await page.locator('#view').boundingBox();

        for (const fx of [0.3, 0.5, 0.7])
        {
          await page.mouse.click(v.x + v.width * fx, v.y + v.height * 0.45);
          await page.waitForTimeout(700);
        }

        await page.keyboard.press('Escape');

        if (errors.length)
          return `page error: ${errors[0]}`;

        // 4. Tick Camera and play: here, the intro played in the game.
        await installMod(await exportMod(page));

        const shown = [/\[assets\] \S+ patches cuts\/id0_intro\b/];
        const run = await play('cutscene an x-wing flies past the camera', { args: ['--boot-target', 'cutscene:0,0'], until: shown, linger: 15 });

        return judge(run, shown);
      } finally {
        await page.close();
      }
    }
  },
  {
    name: 'model: add a new ship to the hangar',
    doc: 'docs/wiki/Make-a-Model-Mod.md#add-a-new-ship-to-the-hangar',
    run: async () => {
      const { page, errors } = await fresh({ answer: 'Red Wing' });

      try {
        // 1. Open a hangar craft's model, such as data/pl_crafts/xwing.
        await page.click('#tabModels');
        await page.fill('#filter', 'pl_crafts/xwing');
        await page.locator('.row', { hasText: /xwing$/ }).first().click();
        await page.waitForTimeout(2500);

        // 2. New ship from this craft… and name it.
        await page.getByRole('button', { name: 'New ship from this craft…' }).click();
        await page.waitForTimeout(3000);

        if (errors.length)
          return `page error: ${errors[0]}`;

        // "A ship flies with its craft's handling, weapons and sounds, and missions show your model": fly Mos Eisley in it (craft 9, the first new ship).
        await installMod(await exportMod(page));

        const flying = [/\[ships\] \S+: red_wing \("RED WING", flies as craft 0\)/, /\[ships\] red_wing mission/];
        const run = await play('model add a new ship to the hangar', { args: ['--boot-target', 'level:0,9'], until: flying, linger: 10 });

        return judge(run, flying);
      } finally {
        await page.close();
      }
    }
  },
  {
    name: 'menu: quick start',
    doc: 'docs/guides/adding-menus-and-buttons.md#quick-start',
    run: async () => {
      // 1. A folder in mods/ with a mod.json; 2. the page's roguesq_menu.json next to it, as the page writes it; 3. enabled.
      const page = readFileSync(join(repo, 'docs/guides/adding-menus-and-buttons.md'), 'utf8').split('## Quick start')[1];
      const quickStart = /```json\n([\s\S]*?)```/.exec(page)[1].replace(/^ {3}/gm, '');

      installFolder('fullscreen-toggle', {
        'mod.json': JSON.stringify({
          game_id: 'rs64',
          id: 'fullscreen-toggle',
          display_name: 'Fullscreen toggle',
          version: '1.0.0',
          authors: ['e2e'],
          minimum_recomp_version: '0.0.0'
        }),
        'roguesq_menu.json': quickStart
      });

      // GAME SETTINGS as the game lists it: the toggle right after DISPLAY SETTINGS, which stands where HIGH RESOLUTION was.
      const listed = /\[nav\] menu \d+ title \[[^\]]*\] count \d+ cursor \d+:.*\[DISPLAY SETTINGS\] \[FULLSCREEN: (ON|OFF)\]/;
      const run = await play('menu quick start', { env: { ROGUESQ_BOOT_TARGET: 'menu:OPTIONS/GAME SETTINGS' }, until: [/\[nav\] menu \d+ title/], linger: 2 });

      return judge(run, [listed]);
    }
  },
  {
    name: 'level rules: the example',
    doc: 'docs/guides/modding.md#level-rules',
    run: async () => {
      // The page's rules.txt as it stands, for the level it names: every rule must load, none skipped.
      const page = readFileSync(join(repo, 'docs/guides/modding.md'), 'utf8').split('### Level rules')[1];
      const example = /```text\n([\s\S]*?)```/.exec(page)[1];
      const level = /`assets\/level\/(lv_\w)\/rules\.txt`/.exec(page)[1];
      const count = example.split('\n').filter((l) => /^(when|every) /.test(l)).length;

      installFolder('rules-example', {
        'mod.json': JSON.stringify({
          game_id: 'rs64',
          id: 'rules-example',
          display_name: 'Rules example',
          version: '1.0.0',
          authors: ['e2e'],
          minimum_recomp_version: '0.0.0'
        }),
        [`assets/level/${level}/rules.txt`]: example
      });

      const loaded = [new RegExp(`\\[rules\\] rules-example: ${count} rules for ${level}\\b`)];
      const run = await play('level rules the example', { args: ['--boot-target', `level:${parseInt(level.slice(3), 36)}`], until: loaded, linger: 10 });

      return judge(run, loaded);
    }
  },
  {
    name: 'level rules: a rule that wins',
    doc: 'docs/guides/modding.md#level-rules',
    run: async () => {
      // The page's syntax (start, message, wait, a variable, when true:, win) in a rule the game acts on without a player.
      installFolder('rules-by-hand', {
        'mod.json': JSON.stringify({
          game_id: 'rs64',
          id: 'rules-by-hand',
          display_name: 'Rules by hand',
          version: '1.0.0',
          authors: ['e2e'],
          minimum_recomp_version: '0.0.0'
        }),
        'assets/level/lv_0/rules.txt': [
          '# Hold the line for three seconds',
          'when start',
          '    message 6 Hold the line',
          '    wait 1',
          '    add held 1',
          'end',
          '',
          'when true: held >= 1 and time > 3',
          '    win',
          'end',
          ''
        ].join('\n')
      });

      const won = [/\[mission\].* win\b/];
      const run = await play('level rules a rule that wins', { args: ['--boot-target', 'level:0'], until: won, seconds: 240 });

      return judge(run, won);
    }
  },
  {
    name: 'mod level: a patch that does not apply',
    doc: 'docs/guides/modding.md#new-levels',
    run: async () => {
      // An older export's hmp patch made from another file: the level plays on its template's ground instead of a file that was never built.
      installFolder('stale-patch', {
        'mod.json': JSON.stringify({
          game_id: 'rs64',
          id: 'stale-patch',
          display_name: 'Stale patch',
          version: '1.0.0',
          authors: ['e2e'],
          minimum_recomp_version: '0.0.0'
        }),
        'levels.json': JSON.stringify({ levels: [{ id: 'stale_patch', title: 'Stale patch', template: 0, folder: 'stale_patch' }] }),
        'assets/level/stale_patch/hmp.from': 'level/lv_0/hmp',
        'assets/level/stale_patch/hmp.bps': Buffer.from(RS64.encodeBPS(new Uint8Array(64), new Uint8Array(64).fill(1)))
      });

      const playing = [/\[levels\] playing stale_patch\b/, /\[nav\] step=\d+ state=mission\b/];
      const run = await play('mod level stale patch', { args: ['--boot-target', 'level:stale_patch'], until: playing, linger: 15 });
      const refused = /\[assets\] stale-patch: patch for level\/stale_patch\/hmp does not apply/;

      if (run.stop.startsWith('fault'))
        return `${run.stop} (${run.log})`;

      if (run.lines.some((l) => l.includes('-> level/stale_patch/hmp')))
        return `the level was sent to the patch that never applied (${run.log})`;

      const missing = [refused, ...playing].filter((re) => !run.lines.some((l) => re.test(l)));

      return missing.length ? `${missing.join(', ')} not in ${run.log}` : null;
    }
  },
  {
    name: 'mod level: an older fan mod',
    doc: 'docs/guides/modding.md#new-levels',
    run: async () => {
      // RogueOne1, a player's mod from an older Explorer whose patches partly do not apply, kept locally in tests/projects (not committed).
      const zip = join(repo, 'tools/web/rs64-explorer/tests/projects/rogueone1.zip');

      if (!existsSync(zip))
        return { skip: 'no tests/projects/rogueone1.zip' };

      await installMod(readFileSync(zip));

      for (const id of ['new_level', 'new_level_2', 'new_level_2_2'])
      {
        const playing = [new RegExp(`\\[levels\\] playing ${id}\\b`), /\[nav\] step=\d+ state=mission\b/];
        const run = await play(`older fan mod ${id}`, { args: ['--boot-target', `level:${id}`], until: playing, linger: 15 });
        const failed = run.lines.map((l) => /\[assets\] rogueone1: patch for (\S+) does not apply/.exec(l)?.[1]).filter(Boolean);
        const sent = run.lines.find((l) => failed.some((p) => l.endsWith(`-> ${p}`)));

        if (run.stop.startsWith('fault'))
          return `${id}: ${run.stop} (${run.log})`;

        if (sent)
          return `${id}: ${sent}, a patch that never applied (${run.log})`;

        const missing = playing.filter((re) => !run.lines.some((l) => re.test(l)));

        if (missing.length)
          return `${id}: ${missing.join(', ')} not in ${run.log}`;
      }

      return null;
    }
  }
];

let failed = 0;

for (const s of SCENARIOS.filter((x) => !only.length || only.includes(x.name)))
{
  let why;

  try {
    stageGame();
    why = await s.run();
  } catch (e) {
    why = e.message.split('\n')[0];
  }

  if (why?.skip)
  {
    console.log('skip', s.name, `(${why.skip})`);
    continue;
  }

  failed += why ? 1 : 0;
  console.log(why ? 'FAIL' : 'ok  ', s.name, why ? `${String(why).slice(0, 600)} [${s.doc}]` : '');
}

await explorer.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
