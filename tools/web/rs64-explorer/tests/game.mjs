// The game for the end-to-end tests: a copy of the Release build in build/E2E (the build's own mods folder is never touched), a mod zip
// unzipped into its mods folder as the wiki tells players, and a launch whose log decides the test.
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { repo } from './page.mjs';

export const BUILD = join(repo, 'build/Release');
export const STAGE = join(repo, 'build/E2E');
export const LOGS = join(repo, 'dumps/e2e');

// The mods every player has on, as the smoke suite stages them. invincibility is left out: recorded runs need the stock damage.
const BASE_MODS = ['display-settings', 'controls-menu', 'quit-prompt', 'larger_object_pool.nrm'];
const BASE_IDS = ['display-settings', 'controls-menu', 'quit-prompt', 'larger_object_pool'];
const FAULTS = /Assertion failed|Access violation|SEH caught|\[null-call\]|\[nav\] stuck|Failed to find function/;

const EXE = 'RogueSquadron64Recomp.exe';

// A fresh copy of the game with the base mods and the smoke suite's pinned settings, and no save.
export function stageGame()
{

  if (!existsSync(join(BUILD, EXE)))
    throw new Error(`no game at ${BUILD}: build the Release configuration first`);

  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(join(STAGE, 'mods'), { recursive: true });
  mkdirSync(join(STAGE, 'saves'));
  mkdirSync(LOGS, { recursive: true });

  for (const name of readdirSync(BUILD))
  {
    if (name === EXE || name.endsWith('.dll') || name.endsWith('.z64'))
      copyFileSync(join(BUILD, name), join(STAGE, name));
  }

  for (const mod of BASE_MODS)
    cpSync(join(BUILD, 'mods', mod), join(STAGE, 'mods', mod), { recursive: true });

  const profile = join(repo, 'tools/debug/smoke/profile');

  for (const name of readdirSync(profile))
    copyFileSync(join(profile, name), join(STAGE, name));

  enableMods([]);
}

const enableMods = (ids) => writeFileSync(join(STAGE, 'mods.json'), JSON.stringify({
  enabled_mods: [...BASE_IDS, ...ids],
  mod_order: [...BASE_IDS, ...ids]
}, null, 4));

// Unzips a mod into the staged mods folder and turns it on (the Mods window's switch); returns the folders it made.
export async function installMod(zipBytes)
{

  if (!globalThis.RS64)
    createRequire(import.meta.url)('../rs64assets.js');

  const files = await RS64.zipUnpack(new Uint8Array(zipBytes));
  const ids = [];

  for (const [name, data] of files)
  {
    if (name.endsWith('/'))
      continue;

    const path = join(STAGE, 'mods', name);

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);

    if (/^[^/]+\/mod\.json$/.test(name))
      ids.push(JSON.parse(new TextDecoder().decode(data)).id);
  }

  enableMods(ids);

  return [...new Set([...files.keys()].map((n) => n.split('/')[0]))];
}

// A mod written by hand: files maps paths inside the mod's folder to their text; the folder's mod.json names its id.
export function installFolder(folder, files)
{

  for (const [name, text] of Object.entries(files))
  {
    const path = join(STAGE, 'mods', folder, name);

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  enableMods([JSON.parse(files['mod.json']).id]);
}

// Starts the staged game and reads its log until every pattern in until has matched (and linger seconds more pass), a fault shows, it
// exits or seconds pass; then closes that one process. Returns the log lines and why it stopped.
export function play(name, { args = [], env = {}, until = [], linger = 0, seconds = 180 } = {})
{

  const log = join(LOGS, `${name.replace(/[^a-z0-9-]+/gi, '_')}.log`);
  const out = createWriteStream(log);
  const lines = [];
  const left = [...until];

  const game = spawn(join(STAGE, EXE), args, {
    cwd: STAGE,
    env: {
      ...process.env,
      ROGUESQ_SPEED: '16',
      ROGUESQ_FAKE_CONTROLLER: '1',
      ROGUESQ_AUDIO_GAIN: '0',
      ROGUESQ_UNFOCUSED: '1',
      ROGUESQ_LOG_MISSION: '1',
      ROGUESQ_LOG_KILLS: '1',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  return new Promise((done) => {
    let stop = null;
    let lingering = null;

    const finish = (why) => {
      if (stop)
        return;

      stop = why;
      clearTimeout(timer);
      clearTimeout(lingering);

      // Resolved once the process is gone: Windows keeps a running exe's folder from being restaged.
      const result = () => {
        out.end();
        done({ lines, log, stop, missing: left.map(String) });
      };

      if (game.exitCode === null && game.signalCode === null)
      {
        game.once('exit', result);
        game.kill();
      }
      else
        result();
    };

    const timer = setTimeout(() => finish('timeout'), seconds * 1000);
    let partial = '';

    const read = (chunk) => {
      out.write(chunk);

      const text = partial + chunk.toString('utf8');
      const all = text.split(/\r?\n/);

      partial = all.pop();

      for (const line of all)
      {
        lines.push(line);

        if (FAULTS.test(line))
          return finish(`fault: ${line.slice(0, 200)}`);

        for (let i = left.length - 1; i >= 0; i--)
        {
          if (left[i].test(line))
            left.splice(i, 1);
        }

        if (until.length && !left.length && !lingering)
        {
          lingering = setTimeout(() => finish('done'), linger * 1000);
        }
      }
    };

    game.stdout.on('data', read);
    game.stderr.on('data', read);
    game.on('exit', (code) => finish(`exited ${code}`));
  });
}
