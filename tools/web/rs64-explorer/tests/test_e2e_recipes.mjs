// node tools/web/rs64-explorer/tests/test_e2e_recipes.mjs <rom.z64> [--browser <channel>] [--only <recipe,...>] [--platform windows|linux]
// Every recipe in recipes.mjs, made in the RS64 Explorer, exported, installed into a copy of the game and played (US v1.0 ROM, a Release
// build). Each file the export holds must show in the game's log as used, the mission must start, and nothing may fault or be skipped.
// A recipe's expect adds to that: log (patterns the run must show), kills (units that must be destroyed) and check (given where each of
// those was, by name, it says what is wrong, or null). Its play gives the boot target and what marks it started.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { arg, exportMod, launchExplorer, tool } from './page.mjs';
import { installMod, judge, play, stageGame } from './game.mjs';
import { RECIPES, makeRecipe } from './recipes.mjs';

const romPath = process.argv[2];

assert.ok(romPath && !romPath.startsWith('--'), 'usage: test_e2e_recipes.mjs <rom.z64> [--browser <channel>] [--only <recipe,...>] [--platform windows|linux]');

const only = arg('--only', '').split(',').filter(Boolean);

createRequire(import.meta.url)('../rs64assets.js');

const explorer = await launchExplorer({ browser: arg('--browser', 'msedge') });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The boot navigation's line once the mission is running.
const MISSION = /\[nav\] step=\d+ state=mission\b/;

// What the game logs when it takes each file of an export: { folder/path: bytes } and each folder's mod id.
function usedLines(files)
{

  const ids = new Map();
  const out = [];
  const text = (b) => new TextDecoder().decode(b);

  for (const [name, data] of files)
  {
    if (/^[^/]+\/mod\.json$/.test(name))
      ids.set(name.split('/')[0], JSON.parse(text(data)).id);
  }

  for (const [name, data] of files)
  {
    const [folder, ...rest] = name.split('/');
    const path = rest.join('/');
    const mod = esc(ids.get(folder) ?? folder);
    const asset = path.replace(/^assets\//, '').replace(/\.(bps|from)$/, '');

    if (name.endsWith('/') || path === 'mod.json')
      continue;

    if (path === 'levels.json')
      out.push(...JSON.parse(text(data)).levels.map((l) => new RegExp(`\\[levels\\] ${mod}: ${esc(l.id)} \\(`)));
    else if (path === 'ships.json')
      out.push(...JSON.parse(text(data)).ships.map((s) => new RegExp(`\\[ships\\] ${mod}: ${esc(s.id)} \\(`)));
    else if (path === 'camera_shots.txt')
      out.push(new RegExp(`\\[shots\\] ${mod}: camera_shots\\.txt read`));
    else if (/^assets\/level\/[^/]+\/rules\.txt$/.test(path))
      out.push(new RegExp(`\\[rules\\] ${mod}: \\d+ rules for ${esc(path.split('/')[2])}\\b`));
    else if (/^assets\/crawl\/[^/]+\/crawl\.json$/.test(path))
      out.push(new RegExp(`\\[crawl\\] ${mod}: ${esc(path.split('/')[2])}\\b`));
    else if (/\.(bps|from)$/.test(path) && !(path.endsWith('.from') && files.has(name.replace(/\.from$/, '.bps'))))
      out.push(new RegExp(`\\[assets\\] ${mod} (patches|adds|overrides) ${esc(asset)}\\b`));
  }

  return out;
}

// Where to boot and what shows it started: a new level by its id, a stock edit by its level, a ship flown on Mos Eisley.
function target(r, files)
{

  const read = (suffix) => [...files].find(([n]) => n.endsWith(suffix))?.[1];
  const levels = read('/levels.json') && JSON.parse(new TextDecoder().decode(read('/levels.json'))).levels;
  const ships = read('/ships.json') && JSON.parse(new TextDecoder().decode(read('/ships.json'))).ships;
  const level = r.title && levels?.find((l) => l.title === r.title);

  if (level)
    return { args: ['--boot-target', `level:${level.id}`], started: [new RegExp(`\\[levels\\] playing ${esc(level.id)}\\b`), MISSION] };

  if (ships?.length && !r.stock)
    return { args: ['--boot-target', 'level:0,9'], started: [new RegExp(`\\[ships\\] ${esc(ships[0].id)} mission`)] };

  const n = parseInt((r.stock ?? r.from ?? 'data/level/lv_0').split('/lv_')[1], 36);

  return { args: ['--boot-target', `level:${n}`], started: [new RegExp(`\\[nav\\] level target=${n} reached`), MISSION] };
}

// The recipe made and exported: { zip, files }, or { why } it failed.
async function makeZip(name, r)
{

  const errors = [];

  const page = await explorer.open({
    rom: romPath,
    setup: (p) => {
      p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? name : undefined));
      p.on('pageerror', (e) => errors.push(e.message));
    }
  });

  try {
    await makeRecipe(r, (n, a = {}) => tool(page, n, a), page);

    const zip = await exportMod(page);

    if (errors.length)
      return { why: `page error: ${errors[0]}` };

    return { zip, files: await RS64.zipUnpack(new Uint8Array(zip)) };
  } catch (e) {
    return { why: e.message.split('\n')[0] };
  } finally {
    await page.close();
  }
}

async function playRecipe(name, r, { why, zip, files })
{

  if (why)
    return why;

  const { args, started } = r.play ?? target(r, files);
  const kills = (r.expect?.kills ?? []).map((n) => new RegExp(`^\\[kill\\] \\S+ (${esc(n)}) .* at (\\S+)$`));
  const want = [...usedLines(files), ...started, ...kills, ...(r.expect?.log ?? [])];

  stageGame();
  await installMod(zip);

  const run = await play(`recipe ${name}`, { args, until: [...started, ...kills], linger: 4 });
  const at = () => Object.fromEntries(kills.map((re) => re.exec(run.lines.find((l) => re.test(l)))).map(([, n, pos]) => [n, pos.split(',').map(Number)]));

  return judge(run, want) ?? r.expect?.check?.(at()) ?? null;
}

let failed = 0;

const todo = Object.entries(RECIPES).filter(([n]) => !only.length || only.includes(n));

// The next recipe is made in the Explorer while this one plays.
const make = (entry) => entry && makeZip(...entry).catch((e) => ({ why: e.message }));
let next = make(todo[0]);

for (const [i, [name, r]] of todo.entries())
{
  const made = await next;
  let why;

  next = make(todo[i + 1]);

  try {
    why = await playRecipe(name, r, made);
  } catch (e) {
    why = e.message.split('\n')[0];
  }

  failed += why ? 1 : 0;
  console.log(why ? 'FAIL' : 'ok  ', name, why ? String(why).slice(0, 600) : '');
}

await explorer.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
