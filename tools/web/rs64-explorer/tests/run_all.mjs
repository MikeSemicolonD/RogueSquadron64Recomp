// node tools/web/rs64-explorer/tests/run_all.mjs [--rom <rom.z64>] [--no-rom] [--no-browser] [--browser <channel>]
// Runs every RS64 Explorer test in turn. Without a ROM (none given and none in build/Debug or build/Release) the tests that need one are skipped.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);

const TESTS = [
  { file: 'test_lights.mjs', rom: 'none' },
  { file: 'test_rules_script.mjs', rom: 'none' },
  { file: 'test_names.mjs', rom: 'none' },
  { file: 'test_doc_links.mjs', rom: 'none' },
  { file: 'test_terrain_paint.mjs', rom: 'optional' },
  { file: 'test_arrows.mjs', rom: 'need' },
  { file: 'test_audio.mjs', rom: 'need' },
  { file: 'test_modexport.mjs', rom: 'need' },
  { file: 'test_stock_rules.mjs', rom: 'need' },
  { file: 'test_smoke_ui.mjs', rom: 'need', browser: true },
  { file: 'test_page_edits.mjs', rom: 'need', browser: true },
  { file: 'test_page_project.mjs', rom: 'need', browser: true },
  { file: 'jsfmt.mjs', rom: 'none', args: ['--check'] }
];

const found = ['build/Debug', 'build/Release'].map((d) => join(repo, d, 'rogue_squadron.z64')).find(existsSync);
const rom = argv.includes('--no-rom') ? null : arg('--rom', found);
const browser = arg('--browser');
const counts = { passed: 0, failed: 0, skipped: 0 };

if (rom && !existsSync(rom))
{
  console.log(`no ROM at ${rom}`);
  process.exit(1);
}

for (const t of TESTS)
{
  const why = t.rom === 'need' && !rom ? 'no ROM' : (t.browser && argv.includes('--no-browser') ? 'no browser' : null);

  if (why)
  {
    counts.skipped++;
    console.log(`skip ${t.file} (${why})`);
    continue;
  }

  const args = [...(t.args ?? []), ...(t.rom !== 'none' && rom ? [rom] : []), ...(t.browser && browser ? ['--browser', browser] : [])];
  const r = spawnSync(process.execPath, [join(here, t.file), ...args], { stdio: 'inherit', cwd: repo });
  const ok = r.status === 0;

  counts[ok ? 'passed' : 'failed']++;
  console.log(`${ok ? 'ok' : 'FAIL'} ${t.file}`);
}

console.log(`${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);
process.exit(counts.failed ? 1 : 0);
