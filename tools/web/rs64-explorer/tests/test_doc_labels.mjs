// node tools/web/rs64-explorer/tests/test_doc_labels.mjs   (no ROM needed)
// Every control the wiki and the modding guide's Explorer steps name (bold, or italic for a choice in a list) is written the same way in the Explorer, so a modder finds what the page says.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './page.mjs';

const WIKI = join(repo, 'docs/wiki');
const MODDING = join(repo, 'docs/guides/modding.md');
const EXPLORER = join(repo, 'tools/web/rs64-explorer');

if (!existsSync(WIKI) || !existsSync(MODDING))
{
  console.log('skip: the docs are not checked out');
  process.exit(0);
}

// Icon buttons the wiki names by their picture.
const ICONS = ['pencil', 'plus', 'trash', 'three dots'];

// Bold or italic words that are not a control of the Explorer, by page. When a control is missing, fix the page or the Explorer instead.
const NOT_CONTROLS = {
  'Explorer-WebMCP.md': ['Enabled', 'Model Context Tool Inspector'],
  'Level-Regions.md': ['Flying units', 'Probe droids'],
  'Make-a-Custom-Level.md': ['Desert Hunt', 'SELECT LEVEL'],
  'Make-a-Level-Mod.md': ['When flag 2 is set, spawn …', 'trigger area'],
  'Make-a-Menu-Mod.md': ['Do more than the built-in choices', 'Change unlisted settings.', 'Show live text'],
  'Make-a-Model-Mod.md': [
    'File > Export > glTF 2.0',
    'glTF Binary (.glb)',
    'Selected Objects',
    'Ships',
    'Triangles',
    'Image textures',
    'Image size',
    'HUD health icon, AVAILABLE CRAFT blueprint and shadow',
    'Beam X / Y / Z'
  ],
  'RS64-Explorer.md': [
    'Your own ROM',
    'Star Wars: Rogue Squadron',
    'Chrome or Edge',
    '[The game](https://github.com/MikeSemicolonD/RogueSquadron64Recomp/releases)',
    'The ROM is rejected.',
    'The view stays blank.',
    'Settings > System > Use graphics acceleration when available',
    'My edits are gone.'
  ],
  'Saving-Testing-and-Sharing.md': ['Open in Terminal'],
  'modding.md': ['Textures:', 'Object placement:', 'Terrain:', 'Models:']
};

const KEYS = /^((Ctrl|Shift|Alt)\+)*([A-Z0-9[\]?]|F\d+|Esc|Enter|Delete|Tab|(right-|double-)?click|drag)$/i;

const sources = readdirSync(EXPLORER, { recursive: true })
  .filter((f) => /\.(js|html)$/.test(f) && !/^tests\b/.test(f))
  .map((f) => readFileSync(join(EXPLORER, f), 'utf8'))
  .join('\n')
  .replaceAll('&amp;', '&')
  .replaceAll('\\\'', '\'')
  .toLowerCase();

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The label starts a string or an element's text and ends at its end or at punctuation, or starts a button's tooltip.
const inExplorer = (label) => new RegExp(`['"\`>]\\s*${esc(label.toLowerCase())}\\s*(['"\`<(:,.;$…]|\\.\\.\\.)|title="${esc(label.toLowerCase())}\\b`).test(sources);

const missing = [];

const pages = readdirSync(WIKI).filter((n) => n.endsWith('.md') && !n.startsWith('_')).map((n) => [n, readFileSync(join(WIKI, n), 'utf8')]);

// The modding guide's one part that walks through the Explorer.
pages.push(['modding.md', readFileSync(MODDING, 'utf8').split('The easiest way to make one is the RS64 Explorer')[1].split('\nRules:')[0]]);

for (const [page, text] of pages)
{
  const lines = text.replace(/```[\s\S]*?```/g, (code) => code.replace(/[^\n]/g, '')).split('\n');

  for (const [i, line] of lines.entries())
  {
    for (const [, bold, italic] of line.matchAll(/\*\*([^*]+)\*\*|\*([^*]+)\*/g))
    {
      const label = bold ?? italic;

      // A quoted italic is something to say to an agent.
      if (!KEYS.test(label) && !label.startsWith('"') && !ICONS.includes(label) && !NOT_CONTROLS[page]?.includes(label) && !inExplorer(label))
        missing.push(`${page}${page === 'modding.md' ? '' : `:${i + 1}`}: ${label}`);
    }
  }
}

for (const m of missing)
  console.log('FAIL', m);

console.log(missing.length ? `${missing.length} names the Explorer does not show` : 'all ok');
process.exit(missing.length ? 1 : 0);
