// node tools/web/rs64-explorer/tests/test_e2e_docs.mjs <rom.z64> [--browser <channel>] [--only <scenario,...>] [--platform windows|linux]   (US v1.0 ROM, a Release build)
// node tools/web/rs64-explorer/tests/test_e2e_docs.mjs --check   (no ROM: only that the pages' steps are the ones followed here)
// The modding docs (docs/wiki and docs/guides), followed as a modder would: each scenario does a page's steps (in the RS64 Explorer by clicking, starting
// from the page as it opens), installs the export as the page says, plays it in a copy of the Release game and checks what the page
// promises from the game's log. Logs go to dumps/e2e/. To add one, append to SCENARIOS with the page it follows.
// A scenario's steps are the page's own numbered list, word for word, each with the code that does it. When a page and the Explorer differ,
// change whichever leaves the modder better off, then the step here.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { acceptDialog, arg, exportMod, headingSlug, launchExplorer, repo } from './page.mjs';
import { STAGE, installFolder, installMod, judge, play, stageGame } from './game.mjs';

const check = process.argv.includes('--check');
const romPath = process.argv[2];

assert.ok(check || (romPath && !romPath.startsWith('--')), 'usage: test_e2e_docs.mjs <rom.z64> [--browser <channel>] [--only <scenario,...>], or --check');

if (check && !existsSync(join(repo, 'docs/wiki')))
{
  console.log('skip: the docs are not checked out');
  process.exit(0);
}

const only = arg('--only', '').split(',').filter(Boolean);

createRequire(import.meta.url)('../rs64assets.js');

const explorer = check ? null : await launchExplorer({ browser: arg('--browser', 'msedge') });

// ---- The pages' numbered lists ----

// Every numbered list in the docs by "file#heading": its steps as { text, bullets, code }, the text without markup or pictures.
function docLists()
{

  const lists = new Map();
  const plain = (s) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|\*|`/g, '').replace(/\s+/g, ' ').trim();

  for (const dir of ['docs/wiki', 'docs/guides'])
  {
    for (const name of readdirSync(join(repo, dir)).filter((n) => n.endsWith('.md')))
    {
      let key = '';
      let step = null;
      let fenced = false;

      for (const line of readFileSync(join(repo, dir, name), 'utf8').split(/\r?\n/))
      {
        const numbered = /^\d+\. (.*)/.exec(line);

        if (/^\s*```/.test(line))
          fenced = !fenced;
        else if (fenced && step)
          step.code += `${line.trim()}\n`;
        else if (fenced)
          continue;
        else if (numbered)
        {
          step = { text: plain(numbered[1]), bullets: [], code: '' };
          lists.set(key, [...(lists.get(key) ?? []), step]);
        }
        else if (step && /^\s+- /.test(line))
          step.bullets.push(plain(line.replace(/^\s+- /, '')));
        else if (step && /^\s+\S/.test(line))
          step.text = `${step.text} ${plain(line)}`.trim();
        else if (/^\S/.test(line))
          step = null;

        if (!fenced && /^#+ /.test(line))
          key = `${dir}/${name}#${headingSlug(line.replace(/^#+ /, ''))}`;
      }
    }
  }

  return lists;
}

const LISTS = docLists();

// Numbered lists no scenario follows, and why.
const NOT_FOLLOWED = {
  'docs/wiki/Explorer-WebMCP.md#turning-it-on': 'browser settings',
  'docs/wiki/Make-a-Model-Mod.md#example-a-simple-craft-from-blender': 'made in Blender',
  'docs/wiki/Make-a-Model-Mod.md#animate-the-special-button': 'made in Blender',
  'docs/wiki/Saving-Testing-and-Sharing.md#play-in-game': 'needs the folder picker and the browser\'s prompt',
  'docs/guides/co-op-setup.md#steam': 'two computers',
  'docs/guides/co-op-setup.md#vpn': 'two computers',
  'docs/guides/co-op-setup.md#forward-the-port-by-hand': 'a router',
  'docs/guides/adding-menus-and-buttons.md#where-menu-files-are-read-from': 'an order, not steps',
  'docs/guides/modding.md#getting-started': 'builds a code mod with MIPS GCC',
  'docs/guides/modding.md#asset-mods': 'each change in it has its own page',
  'docs/guides/modding.md#making-a-pack': 'done by hand in RT64\'s inspector',
  'docs/guides/modding.md#retexturing-the-whole-game': 'uses DDS conversion tools'
};

// What differs between the pages' steps and the ones followed here.
function stepDifferences(scenarios)
{

  const out = [];
  const followed = scenarios.filter((s) => s.steps);

  for (const s of followed)
  {
    const page = (LISTS.get(s.doc) ?? []).map((x) => x.text);
    const here = s.steps.map(([text]) => text);

    for (let i = 0; i < Math.max(page.length, here.length); i++)
    {
      if (page[i] !== here[i])
        out.push(`${s.doc} step ${i + 1}\n  page: ${page[i] ?? '(none)'}\n  here: ${here[i] ?? '(none)'}`);
    }
  }

  for (const key of LISTS.keys())
  {
    if (!followed.some((s) => s.doc === key) && !NOT_FOLLOWED[key])
      out.push(`${key}: no scenario follows these steps`);
  }

  for (const key of Object.keys(NOT_FOLLOWED).filter((k) => !LISTS.has(k)))
    out.push(`${key}: no such steps, remove it from NOT_FOLLOWED`);

  return out;
}

// Does a scenario's steps in order, each with what the page gives under it, then its check. Returns why it failed, or null.
async function follow(scenario)
{

  const s = { errors: [] };
  const page = LISTS.get(scenario.doc) ?? [];

  try {
    for (const [i, [text, act]] of scenario.steps.entries())
    {
      let why;

      try {
        why = await act(s, page[i] ?? { bullets: [], code: '' });
      } catch (e) {
        why = e.message.split('\n')[0];
      }

      if (!why && s.errors.length)
        why = `page error: ${s.errors[0]}`;

      if (why)
        return `step ${i + 1} (${text}): ${why}`;
    }

    return await scenario.check?.(s) ?? null;
  } finally {
    await s.page?.close();
  }
}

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

// Selects an object by its name, with the Markers list's find field.
async function findObject(page, name)
{

  await page.fill('#legendFind', name);
  await page.locator('#legendFound button', { hasText: name }).first().click();
  await page.waitForTimeout(1000);
  await page.fill('#legendFind', '');
}

// The selected object's Name field.
async function renameTo(page, name)
{

  const field = page.locator('#selFields').getByLabel('Name', { exact: true });

  await field.fill(name);
  await field.press('Enter');
  await page.waitForTimeout(1500);
}

// "Right-click a textured part": the card for the part under the middle of the view.
async function rightClickPart(page)
{

  const v = await page.locator('#view').boundingBox();

  await page.mouse.click(v.x + v.width / 2, v.y + v.height / 2, { button: 'right' });
  await page.locator('#info').waitFor({ timeout: 5000 });
}

// "In Models, type in the Filter box", then the model's row.
async function openModel(page, name)
{

  await page.click('#tabModels');
  await page.fill('#filter', name);
  await page.locator('.row', { hasText: new RegExp(`${name.split('/').pop()}$`) }).first().click();
  await page.waitForTimeout(2500);
}

// A red cone as a .glb, standing in for a model made in Blender.
const coneGlb = async (page) => Buffer.from(await page.evaluate(async () => {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 3, 6).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xff2020 }));

  return [...new Uint8Array(await new GLTFExporter().parseAsync(cone, { binary: true }))];
}));

// "Import model (.glb)…", a file, and the window's Import.
async function importModel(page, buffer)
{

  const chooser = page.waitForEvent('filechooser');

  await page.getByRole('button', { name: 'Import model (.glb)…' }).click();
  await (await chooser).setFiles({ name: 'model.glb', mimeType: 'model/gltf-binary', buffer });
  await page.click('dialog[open] button:text-is("Import")');
  await page.waitForTimeout(3000);
}

// Exports, installs and plays Ambush at Mos Eisley until the game has taken the mod's file and the mission runs.
async function playPatched(s, name, asset)
{

  await installMod(await exportMod(s.page));

  const shown = [new RegExp(`\\[assets\\] \\S+ patches ${asset}\\b`), /\[nav\] step=\d+ state=mission\b/];

  return judge(await play(name, { args: ['--boot-target', 'level:0'], until: shown, linger: 4 }), shown);
}

// doc: the page and section followed. steps: that section's numbered list, each step's text and what does it (returning why it failed, if it
// did), then check for what the page promises after them. run: for a section with no numbered list, returning why it failed, or null.
const SCENARIOS = [
  {
    name: 'custom level: try the example',
    doc: 'docs/wiki/Make-a-Custom-Level.md#try-the-example',
    steps: [
      [
        'Unzip it into the game\'s mods folder and check it\'s on in the Mods window (F6).',
        async (s) => {
          [s.folder] = await installMod(readFileSync(join(repo, 'docs/wiki/files/desert-hunt.zip')));

          const { id } = JSON.parse(readFileSync(join(STAGE, 'mods', s.folder, 'mod.json'), 'utf8'));

          return id !== s.folder && `the zip's mod.json id is ${id}, its folder ${s.folder}: export it with Export mod`;
        }
      ],
      // The next step's command stands in for the menu; the check sees the level listed.
      ['Play it from SELECT LEVEL.', () => {}],
      [
        'To watch the recorded run, start the game from its folder with: It flies the run and stays on the medal screen. Your own runs record the same way with --record <file.rec>, using your level\'s Id from Level settings.',
        async (s, { code }) => {
          const [exe, ...args] = code.trim().split(/\s+/);

          assert.equal(exe, 'RogueSquadron64Recomp.exe');

          const done = [/\[levels\] desert-hunt: desert_hunt \(/, /\[levels\] playing desert_hunt/, /\[mission\].* win\b/];
          const run = await play('custom level try the example', { args, until: done });
          const kills = run.lines.filter((l) => l.startsWith('[kill]')).length;

          return judge(run, done) ?? (kills === 3 ? null : `${kills} kills, the page says 3 (${run.log})`);
        }
      ]
    ]
  },
  {
    name: 'custom level: a short hunt on Tatooine',
    doc: 'docs/wiki/Make-a-Custom-Level.md#example-a-short-hunt-on-tatooine',
    steps: [
      [
        'Open Ambush at Mos Eisley and pick New blank level, then Flying level.',
        async (s) => {
          Object.assign(s, await fresh());
          await openLevel(s.page, 'Ambush at Mos Eisley');
          await newBlankLevel(s.page, 'Flying level');
        }
      ],
      [
        'Level settings…: title Desert Hunt, a description, the X-wing approved.',
        async (s) => {
          s.id = await levelSettings(s.page, { title: 'Desert Hunt', description: 'Down the three TIE fighters over the desert.', craft: ['X-wing'] });
        }
      ],
      [
        'In Objects mode, Add to level → TIE fighter (from another level), click three spots ahead of the start. They attack on their own; New path gives one a route.',
        async (s) => {
          await editMode(s.page, 'Objects');

          const tip = await s.page.getByRole('button', { name: 'TIE fighter', exact: true }).getAttribute('title');

          if (!tip.includes('From another level'))
            return `the TIE fighter's tooltip is "${tip}"`;

          const [start] = await unitsOnScreen(s.page, 1);

          assert.ok(start, 'the player start is not drawn');
          await addToLevel(s.page, 'TIE fighter', [[110, -60], [170, -60], [230, -60]].map(([dx, dy]) => ({ x: start.x + dx, y: start.y + dy })));
          s.ties = await unitsOnScreen(s.page, 12);

          return s.ties.length !== 3 && `${s.ties.length} TIE fighters placed, the page places 3`;
        }
      ],
      ['Objectives…, Add objective, click all three in the view.', (s) => destroyObjective(s.page, s.ties)],
      [
        'Set the medals and Play in game.',
        async (s) => {
          await s.page.getByRole('button', { name: 'Level settings…' }).click();
          await s.page.locator('.medalGrid tr', { hasText: 'Gold' }).locator('input').first().fill('2');
          await s.page.keyboard.press('Tab');
          await s.page.click('#levelClose');

          // The export stands in for Play in game, which needs the folder picker.
          s.zip = await exportMod(s.page);
        }
      ]
    ],
    check: async ({ zip, id }) => {
      const level = await levelEntry(zip, 'Desert Hunt');
      const goal = level?.objectives?.[0];

      if (level?.title !== 'Desert Hunt' || !level.craft?.includes('xwing') || level.id !== id || level.medals?.gold?.time !== 2)
        return `levels.json entry (Level settings shows id ${id}): ${JSON.stringify(level).slice(0, 300)}`;

      if (goal?.goal !== 'destroy' || goal.count !== 3)
        return `the objective is not destroy 3: ${JSON.stringify(level.objectives).slice(0, 300)}`;

      await installMod(zip);

      const playing = [new RegExp(`\\[levels\\] playing ${level.id}\\b`)];

      return judge(await play('custom level a short hunt on tatooine', { args: ['--boot-target', `level:${level.id}`], until: playing, linger: 4 }), playing);
    }
  },
  {
    name: 'level: open the editor',
    doc: 'docs/wiki/Make-a-Level-Mod.md#open-the-editor',
    steps: [
      [
        'In Levels, pick a level.',
        async (s) => {
          Object.assign(s, await fresh());
          await openLevel(s.page, 'Ambush at Mos Eisley');
        }
      ],
      ['Click the pencil at the top of the view. Nothing touches the game until you export.', (s) => s.page.click('#editTab')],
      [
        'Pick an edit mode (Tab cycles, Objects first):',
        async (s, { bullets }) => {
          const shown = [];
          const buttons = await s.page.locator('[data-mode]').count();

          for (let i = 0; i < buttons; i++)
          {
            shown.push((await s.page.locator('[data-mode].on').getAttribute('title')).split(':')[0]);
            await s.page.keyboard.press('Tab');
            await s.page.waitForTimeout(300);
          }

          const listed = bullets.map((b) => b.split(':')[0]);

          return shown.join() !== listed.join() && `Tab goes through ${shown.join(', ')}, the page lists ${listed.join(', ')}`;
        }
      ]
    ]
  },
  {
    name: 'level: hold the bridge',
    doc: 'docs/wiki/Make-a-Level-Mod.md#example-hold-the-bridge',
    steps: [
      [
        'In Events mode, select a trigger area on the way in and click the link button at the top of the panel. Name the area bridge_entry, set off by The player.',
        async (s) => {
          Object.assign(s, await fresh());
          await openLevel(s.page, 'Ambush at Mos Eisley');
          await s.page.getByRole('button', { name: 'New level from this one' }).click();
          await s.page.waitForTimeout(4000);
          await editMode(s.page, 'Events');

          // "On the way in": the named area nearest the player start.
          const area = await s.page.evaluate(() => {
            const items = editObjects().map(([, x]) => x);
            const start = items.find((x) => x.type === 0 && x.sub === 1);
            const far = (x) => Math.hypot(x.pos[0] - start.pos[0], x.pos[2] - start.pos[2]);

            return items.filter((x) => x.type === 7 && x.name && x.onEnter && !x.pathEvent).sort((a, b) => far(a) - far(b))[0].name;
          });

          await findObject(s.page, area);
          await s.page.click('#btnLinks');
          await renameTo(s.page, 'bridge_entry');

          const player = s.page.locator('label', { hasText: /^The player$/ }).locator('input');

          if (!await player.isChecked())
          {
            await player.check();
            await s.page.getByRole('button', { name: 'Save', exact: true }).click();
            await s.page.waitForTimeout(1500);
          }
        }
      ],
      [
        '+ Add…, Another level event on its Level events list, then + Add rule: Something enters this area.',
        async (s) => {
          await s.page.locator('select[title="Add a level event"]').selectOption({ label: 'Another level event' });
          await s.page.locator('.addRule').selectOption({ label: 'Something enters this area' });
          await s.page.waitForTimeout(1500);
        }
      ],
      [
        '+ Add action: Show message, Hold the bridge!, 4 seconds.',
        async (s) => {
          await s.page.locator('.addAct').selectOption({ label: 'Show message' });
          await s.page.waitForTimeout(1000);
          await s.page.locator('.actParams input[type="text"]').fill('Hold the bridge!');
          await s.page.keyboard.press('Tab');
          await s.page.waitForTimeout(1000);
          await s.page.locator('.actParams input[type="number"]').first().fill('4');
          await s.page.keyboard.press('Tab');
          await s.page.waitForTimeout(1000);
        }
      ],
      [
        '+ Add action: Spawn, pick a path, Create wave.',
        async (s) => {
          await s.page.locator('.addAct').selectOption({ label: 'Spawn' });
          await s.page.waitForTimeout(1000);
          await s.page.locator('.actParams').last().locator('select.obj').first().selectOption({ index: 1 });
          await s.page.waitForTimeout(1000);
          await s.page.getByRole('button', { name: 'Create wave' }).click();
          await s.page.getByRole('button', { name: 'Wave ready' }).waitFor({ timeout: 15000 });
        }
      ],
      [
        'In Objects mode, name a probe droid relay_droid.',
        async (s) => {
          await editMode(s.page, 'Objects');
          await findObject(s.page, 'A1_Probe_Droid');
          await renameTo(s.page, 'relay_droid');
        }
      ],
      [
        '+ Add…, Another level event on its Level events list, + Add rule: This unit is destroyed, + Add action: Win the mission.',
        async (s) => {
          await s.page.locator('select[title="Add a level event"]').selectOption({ label: 'Another level event' });
          await s.page.locator('.addRule').selectOption({ label: 'This unit is destroyed' });
          await s.page.waitForTimeout(1500);
          await s.page.locator('.addAct').last().selectOption({ label: 'Win the mission' });
          await s.page.waitForTimeout(1000);
        }
      ]
    ],
    check: async ({ page }) => {
      const zip = await exportMod(page);
      const files = await RS64.zipUnpack(new Uint8Array(zip));
      const text = (end) => new TextDecoder().decode([...files].find(([n]) => n.endsWith(end))?.[1]);
      const rules = text('/rules.txt');
      const [level] = JSON.parse(text('/levels.json')).levels;

      if (!/when enter bridge_entry\n\s+message 4 Hold the bridge!\n\s+spawn /.test(rules) || !/when destroyed relay_droid\n\s+win\b/.test(rules))
        return `rules.txt: ${rules.slice(0, 400)}`;

      await installMod(zip);

      const played = [new RegExp(`\\[levels\\] playing ${level.id}\\b`), /\[rules\] \S+: message/, /\[rules\] \S+: spawn/];

      return judge(await play('level hold the bridge', { args: ['--boot-target', `level:${level.id}`], until: played, linger: 4 }), played);
    }
  },
  {
    name: 'cutscene: open a cutscene',
    doc: 'docs/wiki/Make-a-Cutscene-Mod.md#open-a-cutscene',
    steps: [
      [
        'In Levels, pick a level.',
        async (s) => {
          Object.assign(s, await fresh());
          await openLevel(s.page, 'Ambush at Mos Eisley');
        }
      ],
      [
        'Pick one from Cutscene: the level\'s intro, ending, medal ceremony (Defection at Corellia), opening crawl or mid-mission sequences.',
        async (s) => {
          await openLevel(s.page, 'Defection at Corellia');

          if (!await s.page.locator('#cutPick option', { hasText: 'Medal ceremony' }).count())
            return 'Defection at Corellia has no Medal ceremony';

          await openLevel(s.page, 'Ambush at Mos Eisley');

          const listed = (await s.page.locator('#cutPick option').allTextContents()).join(', ');
          const missing = ['intro', 'ending', 'opening crawl'].filter((k) => !listed.toLowerCase().includes(k));

          if (missing.length)
            return `the list has no ${missing.join(' or ')}: ${listed}`;

          await s.page.selectOption('#cutPick', { label: 'Intro' });
          await s.page.waitForTimeout(3000);
        }
      ],
      [
        'It plays with voices, music, sound and fog; the checkboxes under the timeline turn each off. Camera off lets you fly freely.',
        async (s) => {
          if (!await s.page.evaluate(() => cut.playing))
            return 'it does not play';

          for (const label of ['Voice', 'Music', 'Sound', 'Fog', 'Camera'])
          {
            const box = s.page.locator('#cutPanel label', { hasText: new RegExp(`^\\s*${label}$`) }).locator('input');

            if (!await box.isChecked())
              return `${label} is off`;

            await box.uncheck();
          }
        }
      ]
    ]
  },
  {
    name: 'cutscene: an X-wing flies past the camera',
    doc: 'docs/wiki/Make-a-Cutscene-Mod.md#example-an-x-wing-flies-past-the-camera',
    steps: [
      [
        'Open the Ambush at Mos Eisley intro and click the pencil.',
        async (s) => {
          Object.assign(s, await fresh());
          await openLevel(s.page, 'Ambush at Mos Eisley');
          await s.page.selectOption('#cutPick', { label: 'Intro' });
          await s.page.waitForTimeout(3000);
          await s.page.click('#cutEdit');
        }
      ],
      [
        'Actor… → the X-wing player craft.',
        async (s) => {
          await s.page.selectOption('#cutAddActor', { label: 'X-wing' });
          await s.page.waitForTimeout(1500);
        }
      ],
      [
        'Draw route, click three points across the view, Esc.',
        async (s) => {
          await s.page.click('#cutRoute');

          const v = await s.page.locator('#view').boundingBox();

          for (const fx of [0.3, 0.5, 0.7])
          {
            await s.page.mouse.click(v.x + v.width * fx, v.y + v.height * 0.45);
            await s.page.waitForTimeout(700);
          }

          await s.page.keyboard.press('Escape');
        }
      ],
      [
        'Tick Camera and play.',
        async (s) => {
          await s.page.locator('#cutCam').check();
          await s.page.click('#cutPlay');

          const before = await s.page.locator('#cutTimeVal').textContent();

          await s.page.waitForTimeout(1500);

          return before === await s.page.locator('#cutTimeVal').textContent() && `the cutscene stays at ${before}`;
        }
      ],
      ['Optional: drop an engine sound on the timeline.', () => {}]
    ],
    check: async ({ page }) => {
      await installMod(await exportMod(page));

      const shown = [/\[assets\] \S+ patches cuts\/id0_intro\b/];

      return judge(await play('cutscene an x-wing flies past the camera', { args: ['--boot-target', 'cutscene:0,0'], until: shown, linger: 4 }), shown);
    }
  },
  {
    name: 'model: repaint a texture',
    doc: 'docs/wiki/Make-a-Model-Mod.md#repaint-a-texture',
    steps: [
      [
        'Right-click a textured part.',
        async (s) => {
          Object.assign(s, await fresh());
          await openModel(s.page, 'pl_crafts/xwing');
          await rightClickPart(s.page);
        }
      ],
      [
        'Download texture PNG.',
        async (s) => {
          const download = s.page.waitForEvent('download');

          await s.page.getByRole('button', { name: 'Download texture PNG' }).click();
          s.png = readFileSync(await (await download).path());
        }
      ],
      [
        'Paint over it, keeping its size.',
        async (s) => {
          s.painted = Buffer.from(await s.page.evaluate(async (b64) => {
            const img = new Image();

            img.src = `data:image/png;base64,${b64}`;
            await img.decode();

            const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
            const g = c.getContext('2d');

            g.fillStyle = '#20ff20';
            g.fillRect(0, 0, c.width, c.height);

            return c.toDataURL('image/png').split(',')[1];
          }, s.png.toString('base64')), 'base64');
        }
      ],
      [
        'On the same card, Replace texture from image…. If you closed it, right-click the part again.',
        async (s) => {
          const chooser = s.page.waitForEvent('filechooser');

          await s.page.getByRole('button', { name: 'Replace texture from image…' }).click();
          await (await chooser).setFiles({ name: 'painted.png', mimeType: 'image/png', buffer: s.painted });
          await s.page.waitForTimeout(2000);
        }
      ]
    ],
    check: (s) => playPatched(s, 'model repaint a texture', 'pl_crafts/xwing_HMT')
  },
  {
    name: 'model: replace a model with your own',
    doc: 'docs/wiki/Make-a-Model-Mod.md#replace-a-model-with-your-own',
    steps: [
      [
        'Open a model: a player craft such as the X-wing, an enemy such as the probe droid (imp_stuff/prbdroid), or a building. Buildings sit in a level\'s package (opkg): pick one in its list.',
        async (s) => {
          Object.assign(s, await fresh());
          await openModel(s.page, 'imp_stuff/prbdroid');
        }
      ],
      ['Import model (.glb)… (from Blender: File > Export > glTF 2.0).', async (s) => importModel(s.page, await coneGlb(s.page))]
    ],
    check: (s) => playPatched(s, 'model replace a model with your own', 'imp_stuff/prbdroid_HOB')
  },
  {
    name: 'model: add a new ship to the hangar',
    doc: 'docs/wiki/Make-a-Model-Mod.md#add-a-new-ship-to-the-hangar',
    steps: [
      [
        'In Models, open the hangar craft it flies like, such as data/pl_crafts/xwing.',
        async (s) => {
          Object.assign(s, await fresh({ answer: 'Red Wing' }));
          await openModel(s.page, 'pl_crafts/xwing');
        }
      ],
      [
        'New ship from this craft… and type its name: what the hangar shows.',
        async (s) => {
          await s.page.getByRole('button', { name: 'New ship from this craft…' }).click();
          await s.page.waitForTimeout(3000);
        }
      ],
      [
        'The ship\'s model opens. Import model (.glb)… onto it, made as in Replace a model with your own: the same parts, Empties and budgets.',
        async (s) => {
          const open = await s.page.evaluate(() => selected);

          if (open !== 'data/pl_crafts/red_wing')
            return `${open} is open`;

          await importModel(s.page, await coneGlb(s.page));
        }
      ],
      [
        'Play in game and pick the ship in the hangar, or Export mod and unzip it into the game\'s mods folder (Saving, testing and sharing).',
        async (s) => {
          await installMod(await exportMod(s.page));
        }
      ]
    ],
    check: async () => {
      // "A ship flies with its craft's handling, weapons and sounds, and missions show your model": Mos Eisley in it (craft 9, the first new ship).
      const flying = [/\[ships\] \S+: red_wing \("RED WING", flies as craft 0\)/, /\[ships\] red_wing mission/];

      return judge(await play('model add a new ship to the hangar', { args: ['--boot-target', 'level:0,9'], until: flying, linger: 4 }), flying);
    }
  },
  {
    name: 'menu: quick start',
    doc: 'docs/guides/adding-menus-and-buttons.md#quick-start',
    steps: [
      [
        'Make a folder in mods/ with a mod.json (see modding.md). Without it the folder is not loaded.',
        (s) => {
          // The minimal mod.json the link leads to.
          s.manifest = /A minimal `mod\.json`:\s+```json\n([\s\S]*?)```/.exec(readFileSync(join(repo, 'docs/guides/modding.md'), 'utf8').replaceAll('\r', ''))[1];
        }
      ],
      ['Add a roguesq_menu.json next to it:', (s, { code }) => installFolder('fullscreen-toggle', { 'mod.json': s.manifest, 'roguesq_menu.json': code })],
      [
        'Launch the game and enable the mod in the Mods window (F6).',
        async () => {
          // GAME SETTINGS as the game lists it: the toggle right after DISPLAY SETTINGS, which stands where HIGH RESOLUTION was.
          const listed = /\[nav\] menu \d+ title \[[^\]]*\] count \d+ cursor \d+:.*\[DISPLAY SETTINGS\] \[FULLSCREEN: (ON|OFF)\]/;

          return judge(await play('menu quick start', {
            env: { ROGUESQ_BOOT_TARGET: 'menu:OPTIONS/GAME SETTINGS' },
            until: [/\[nav\] menu \d+ title/],
            linger: 2
          }), [listed]);
        }
      ]
    ]
  },
  {
    name: 'custom level: a replay that runs past the win',
    doc: 'docs/wiki/Make-a-Custom-Level.md#try-the-example',
    run: async () => {
      // The example's run with 3 minutes of input after its win, as a replay that drifted into an early end has: it must quit at the results.
      const [folder] = await installMod(readFileSync(join(repo, 'docs/wiki/files/desert-hunt.zip')));
      const text = readFileSync(join(STAGE, 'mods', folder, 'desert_hunt.rec'), 'utf8').replaceAll('\r\n', '\n').trimEnd();
      const last = +text.split('\n').at(-1).split(' ')[0];
      const extra = Array.from({ length: 5400 }, (_, i) => `${last + 1 + i} 000000000100 255`);

      writeFileSync(join(STAGE, 'long.rec'), `${text}\n${extra.join('\n')}\n`);

      const ended = [/\[mission\].* win\b/, /^\[ls\] session ended .*: the mission ended 5400 frames before the recording did/];
      const run = await play('replay past the win', { args: ['--boot-target', 'level:desert_hunt', '--replay', 'long.rec'], until: ended, seconds: 120 });

      return judge(run, ended);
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
      const run = await play('level rules the example', { args: ['--boot-target', `level:${parseInt(level.slice(3), 36)}`], until: loaded, linger: 4 });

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
      const run = await play('mod level stale patch', { args: ['--boot-target', 'level:stale_patch'], until: playing, linger: 4 });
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
        const run = await play(`older fan mod ${id}`, { args: ['--boot-target', `level:${id}`], until: playing, linger: 4 });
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

const differences = stepDifferences(SCENARIOS);

for (const d of differences)
  console.log('FAIL', d);

if (check)
{
  console.log(differences.length ? `${differences.length} differences` : 'all ok');
  process.exit(differences.length ? 1 : 0);
}

let failed = differences.length;

for (const s of SCENARIOS.filter((x) => !only.length || only.includes(x.name)))
{
  let why;

  try {
    stageGame();
    why = await (s.steps ? follow(s) : s.run());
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
