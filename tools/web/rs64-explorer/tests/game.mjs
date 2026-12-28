// The game for the end-to-end tests: a copy of the Release build in build/E2E (the build's own mods folder is never touched), a mod zip
// unzipped into its mods folder as the wiki tells players, and a launch whose log decides the test.
// --platform linux plays the Linux build: on a Linux host its own build/Release, from Windows the WSL Release build under WSL, as the
// smoke suite runs it (~/rs64-build-release, Mesa Dozen and an Xvfb display; RS64_WSL_SHOW=1 shows the window).
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { arg, repo } from './page.mjs';

// --config Debug stages the Debug build instead, whose crash addresses symbolize against its PDB.
export const BUILD = join(repo, 'build', arg('--config', 'Release'));

// How long a run may take: Debug plays about ten times slower.
const SECONDS = arg('--config', 'Release') === 'Debug' ? 1500 : 180;
export const STAGE = join(repo, 'build/E2E');
export const LOGS = join(repo, 'dumps/e2e');

const WINDOWS = process.platform === 'win32';
export const PLATFORM = arg('--platform', WINDOWS ? 'windows' : 'linux');
const WSL = PLATFORM === 'linux' && WINDOWS;
const WSL_BUILD = 'rs64-build-release';

// The mods every player has on, as the smoke suite stages them. invincibility is left out: recorded runs need the stock damage.
const BASE_MODS = ['display-settings', 'controls-menu', 'quit-prompt', 'larger_object_pool.nrm'];
const BASE_IDS = ['display-settings', 'controls-menu', 'quit-prompt', 'larger_object_pool'];
const FAULTS = /Assertion failed|Access violation|SEH caught|\[null-call\]|\[nav\] stuck|Failed to find function/;

const EXE = PLATFORM === 'windows' ? 'RogueSquadron64Recomp.exe' : 'RogueSquadron64Recomp';

const wsl = (script) => {
  try {
    return execFileSync('wsl.exe', ['-e', 'bash', '-lc', script], { stdio: 'pipe' }).toString('utf8').replace(/\0/g, '').trim();
  } catch (e) {
    const why = `${e.stdout ?? ''}${e.stderr ?? ''}`.replace(/\0/g, '').split(/\r?\n/).find((l) => l.trim());

    throw new Error(`WSL can't run the Linux build: ${why ?? e.message}`);
  }
};

// A Windows path as WSL sees it (E:\x -> /mnt/e/x).
const wslPath = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replace(/\\/g, '/')}`;

// Where the game binary comes from: the build folder, or for WSL the Linux build in the distro's home.
const gameDir = () => (WSL ? wsl(`wslpath -w ~/${WSL_BUILD}`) : BUILD);

// A fresh copy of the game with the base mods and the smoke suite's pinned settings, and no save.
export function stageGame()
{

  const from = gameDir();

  if (!existsSync(join(from, EXE)))
    throw new Error(`no game at ${join(from, EXE)}: build the Release configuration first`);

  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(join(STAGE, 'mods'), { recursive: true });
  mkdirSync(join(STAGE, 'saves'));
  mkdirSync(LOGS, { recursive: true });

  // The ROM and the mods are the same for every platform, so they come from this machine's build.
  for (const name of readdirSync(BUILD))
  {
    if (name.endsWith('.z64') || (PLATFORM === 'windows' && (name === EXE || name.endsWith('.dll'))))
      copyFileSync(join(BUILD, name), join(STAGE, name));
  }

  if (PLATFORM === 'linux')
  {
    copyFileSync(join(from, EXE), join(STAGE, EXE));

    if (!WINDOWS)
      chmodSync(join(STAGE, EXE), 0o755);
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

// A mod file the game could not use, or a link in it to something the level lacks.
const MOD_PROBLEM = new RegExp([
  /\[assets\] .*(can't be read|does not apply|which the game does not have|not a JSON object)/,
  /\[rules\] .*line \d+/,
  /\[menu\] .*(not read|read in part|dropped|not a name|not a JSON object|placed last)/,
  /\[(environment|packages)\] \S+ \S+: /,
  /\[shots\] .*no camera/,
  /\[crawl\] .*no crawl/,
  /\[ships\] .*overran/
].map((r) => r.source).join('|'));

// Why a run failed, or null: a fault, a mod problem, or a pattern of want that never showed.
export function judge(run, want = [])
{

  if (run.stop.startsWith('fault'))
    return `${run.stop} (${run.log})`;

  const problem = run.lines.find((l) => MOD_PROBLEM.test(l));

  if (problem)
    return `${problem} (${run.log})`;

  const missing = want.filter((re) => !run.lines.some((l) => re.test(l)));

  return missing.length ? `${missing.join(', ')} not in ${run.log} (stopped: ${run.stop})` : null;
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

// Starts the staged game with these arguments and game variables; under WSL its Linux pid goes to pidFile.
function launch(args, gameEnv, pidFile)
{

  const stdio = ['ignore', 'pipe', 'pipe'];

  if (!WSL)
    return spawn(join(STAGE, EXE), args, { cwd: STAGE, env: { ...process.env, ...gameEnv }, stdio });

  // wsl.exe passes no Windows environment, so the game's variables are exported in the script.
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const exports = Object.entries(gameEnv).map(([k, v]) => `export ${k}=${q(v)}; `).join('');
  let game = `echo $$ > ${q(wslPath(pidFile))}; exec ./${EXE} ${args.map(q).join(' ')}`;

  // The game draws on a shared Xvfb display (:99, started once and reused), so it never shows a window or takes focus.
  if (process.env.RS64_WSL_SHOW !== '1')
  {
    game = 'unset WAYLAND_DISPLAY; export DISPLAY=:99; '
      + 'pgrep -f \'^Xvfb :99\' >/dev/null || (setsid Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp >/dev/null 2>&1 &); '
      + 'for i in $(seq 50); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done; ' + game;
  }

  const script = exports
    + 'export VK_ICD_FILENAMES=$HOME/mesa-dzn/share/vulkan/icd.d/dzn_icd.x86_64.json; '
    + 'export LD_LIBRARY_PATH=/usr/lib/wsl/lib:$HOME/mesa-dzn/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH; '
    + `cd ${q(wslPath(STAGE))} && chmod +x ${EXE} && ${game}`;

  return spawn('wsl.exe', ['-e', 'bash', '-lc', script], { stdio });
}

// Starts the staged game and reads its log until every pattern in until has matched (and linger seconds more pass), a fault shows, it
// exits or seconds pass; then closes that one process. Returns the log lines and why it stopped.
export function play(name, { args = [], env = {}, until = [], linger = 0, seconds = SECONDS } = {})
{

  const log = join(LOGS, `${name.replace(/[^a-z0-9-]+/gi, '_')}.log`);
  const out = createWriteStream(log);
  const lines = [];
  const left = [...until];

  const gameEnv = {
    ROGUESQ_SPEED: '16',
    ROGUESQ_FAKE_CONTROLLER: '1',
    ROGUESQ_TRUST_MODS: '1',
    ROGUESQ_AUDIO_GAIN: '0',
    ROGUESQ_UNFOCUSED: '1',
    ROGUESQ_LOG_MISSION: '1',
    ROGUESQ_LOG_KILLS: '1',
    ...env
  };

  const pidFile = join(STAGE, 'linux.pid');
  const game = launch(args, gameEnv, pidFile);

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

        // Killing wsl.exe leaves the Linux game running, so it is killed inside WSL by the pid its script wrote.
        if (WSL && existsSync(pidFile))
          execFileSync('wsl.exe', ['-e', 'kill', '-9', readFileSync(pidFile, 'utf8').trim()], { stdio: 'ignore' });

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

        // A replay whose mission ended early: what the run waits for will not come.
        if (/^\[ls\] session ended .*: the mission ended \d+ frames before/.test(line))
          return finish(line.slice(0, 200));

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
