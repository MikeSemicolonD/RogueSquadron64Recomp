// node tools/web/rs64-explorer/tests/run_all.mjs [--rom <rom.z64>] [--no-rom] [--no-browser] [--browser <channel>] [--serial]
// Runs every RS64 Explorer test. Without a ROM (none given and none in build/Debug or build/Release) the tests that need one are skipped.
// The tests run all at once (each browser test starts its own browser and server); --serial runs them in turn, to read a failure on its own.
// Each test's output is printed whole when it ends, with its time.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);

// romFlag: the test takes the ROM as --rom <path> instead of as its first argument. romFirst: it takes args after the ROM.
const TESTS = [
  { file: 'test_lights.mjs', rom: 'none' },
  { file: 'test_rules_script.mjs', rom: 'none' },
  { file: 'test_names.mjs', rom: 'none' },
  { file: 'test_doc_links.mjs', rom: 'none' },
  { file: 'test_doc_labels.mjs', rom: 'none' },
  { file: 'test_e2e_docs.mjs', rom: 'none', args: ['--check'] },
  { file: 'test_terrain_paint.mjs', rom: 'optional' },
  { file: 'test_arrows.mjs', rom: 'need' },
  { file: 'test_audio.mjs', rom: 'need' },
  { file: 'test_modexport.mjs', rom: 'need' },
  { file: 'test_stock_rules.mjs', rom: 'need' },
  { file: 'test_smoke_ui.mjs', rom: 'need', browser: true },
  { file: 'test_page_edits.mjs', rom: 'need', browser: true, args: ['--shard', '1/2'], romFirst: true },
  { file: 'test_page_edits.mjs', rom: 'need', browser: true, args: ['--shard', '2/2'], romFirst: true },
  { file: 'test_page_project.mjs', rom: 'need', browser: true },
  { file: 'wiki_shots.mjs', rom: 'need', browser: true, romFlag: true, args: ['--out', join(tmpdir(), 'rs64-wiki-shots')] },
  { file: 'jsfmt.mjs', rom: 'none', args: ['--check'] }
];

const found = ['build/Debug', 'build/Release'].map((d) => join(repo, d, 'rogue_squadron.z64')).find(existsSync);
const rom = argv.includes('--no-rom') ? null : arg('--rom', found);
const browser = arg('--browser');
const counts = { passed: 0, failed: 0, skipped: 0 };
const started = Date.now();

if (rom && !existsSync(rom))
{
  console.log(`no ROM at ${rom}`);
  process.exit(1);
}

const run = (t) => new Promise((done) => {
  const romArgs = t.rom !== 'none' && rom ? (t.romFlag ? ['--rom', rom] : [rom]) : [];
  const args = [...(t.romFirst ? [...romArgs, ...t.args] : [...(t.args ?? []), ...romArgs]), ...(t.browser && browser ? ['--browser', browser] : [])];
  const child = spawn(process.execPath, [join(here, t.file), ...args], { cwd: repo });
  const out = [];
  const t0 = Date.now();

  child.stdout.on('data', (d) => out.push(d));
  child.stderr.on('data', (d) => out.push(d));

  child.on('close', (code) => {
    const ok = code === 0;

    counts[ok ? 'passed' : 'failed']++;
    process.stdout.write(Buffer.concat(out));
    console.log(`${ok ? 'ok' : 'FAIL'} ${t.file} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    done();
  });
});

const lane = async (list) => {
  for (const t of list)
    await run(t);
};

const todo = TESTS.filter((t) => {
  const why = t.rom === 'need' && !rom ? 'no ROM' : (t.browser && argv.includes('--no-browser') ? 'no browser' : null);

  if (why)
  {
    counts.skipped++;
    console.log(`skip ${t.file} (${why})`);
  }

  return !why;
});

if (argv.includes('--serial'))
  await lane(todo);
else
  await Promise.all(todo.map(run));

console.log(`${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped (${((Date.now() - started) / 1000).toFixed(0)} s)`);
process.exit(counts.failed ? 1 : 0);
