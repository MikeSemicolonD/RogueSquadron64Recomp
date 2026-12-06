// node tools/web/rs64-explorer/tests/test_names.mjs   (no ROM needed)
// Every name the app's plain scripts use must be defined in one of them or by the browser, so code moved between files leaves nothing behind.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsc = fileURLToPath(new URL('./node_modules/typescript/bin/tsc', import.meta.url));

// Browser APIs TypeScript's DOM library lacks, and the library loader's globals (its Node require makes TypeScript read it as a module).
const KNOWN = new Set(['RS64', 'RS64_PARTS', 'rs64LibSource', 'require', 'showSaveFilePicker', 'showOpenFilePicker', 'showDirectoryPicker']);
const scripts = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'voice_cats.js').map((f) => join(dir, f)) : []);
const parts = scripts(join(root, 'lib'));
const folders = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !['lib', 'tests', 'icons'].includes(e.name));
const files = [...scripts(root), ...folders.flatMap((e) => scripts(join(root, e.name))), ...parts];

// The page makes every name a library part exports (its closing Object.assign(L, { ... })) a global.
for (const f of parts)
{
  const list = /Object\.assign\(L, \{([^}]*)\}\);\s*\};\s*$/.exec(readFileSync(f, 'utf8'));

  if (!list)
  {
    console.log('FAIL', f, 'does not end with Object.assign(L, { ... })');
    process.exit(1);
  }

  list[1].split(',').map((n) => n.trim()).filter(Boolean).forEach((n) => KNOWN.add(n));
}

// Two top-level declarations of one name load without error when either is a function or var: the later file's silently wins.
// A page const or let may reuse a library export's name, since it shadows on purpose (audio.js wraps triggerVoiceIds).
const libNames = new Set(KNOWN);
const declared = new Map();
const clashes = [];

for (const f of files.filter((x) => !parts.includes(x)))
{
  for (const m of readFileSync(f, 'utf8').matchAll(/^(?:async\s+)?(function\*?|const|let|var|class)\s+([\w$]+)/gm))
  {
    const [, kind, name] = m;
    const rel = f.slice(root.length);
    const first = declared.get(name);

    if (first)
      clashes.push(`${name} is declared in both ${first} and ${rel}`);
    else
      declared.set(name, rel);

    if (libNames.has(name) && (kind.startsWith('function') || kind === 'var'))
      clashes.push(`${name} in ${rel} replaces the library's ${name}`);
  }
}

for (const c of clashes)
  console.log('FAIL', c);

const run = spawnSync(process.execPath, [tsc, '--allowJs', '--checkJs', '--noEmit', '--target', 'es2022', '--lib', 'es2023,dom', '--skipLibCheck', ...files], {
  encoding: 'utf8',
  maxBuffer: 64 << 20
});

// TS2304 "Cannot find name" and TS2552 "Cannot find name, did you mean"; the other checkJs errors are type guesses about untyped code.
const missing = run.stdout.split('\n').filter((l) => /error TS(2304|2552):/.test(l) && !KNOWN.has(/name '([^']+)'/.exec(l)?.[1]));

for (const l of missing)
  console.log('FAIL', l.trim());

const bad = missing.length + clashes.length;

console.log(bad ? `${missing.length} unknown names, ${clashes.length} clashes` : `all ok (${files.length} files, ${declared.size} page names, ${libNames.size} library names)`);
process.exit(bad ? 1 : 0);
