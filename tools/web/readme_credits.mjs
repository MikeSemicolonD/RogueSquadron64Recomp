// node tools/web/readme_credits.mjs
// Copies the README's Contributors / Testers list into index.html, between its <!-- contributors --> markers. The Pages deploy runs it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(import.meta.url), '../../..');
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const readme = readFileSync(join(repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
const section = /^## Contributors \/ Testers\n([\s\S]*?)(?=^## )/m.exec(readme);

if (!section)
  throw new Error('README.md has no "## Contributors / Testers" section');

const people = [...section[1].matchAll(/^- \*\*\[([^\]]+)\]\(([^)]+)\)\*\*:\s*(.+)$/gm)].map(([, name, url, text]) => ({ name, url, text: text.trim() }));
const items = people.map((p) => `    <li><a href="${html(p.url)}">${html(p.name)}</a>: ${html(p.text)}</li>`);

if (!items.length)
  throw new Error('no "- **[name](url)**: text" lines under Contributors / Testers in README.md');

const page = join(repo, 'index.html');
const before = readFileSync(page, 'utf8');
const eol = before.includes('\r\n') ? '\r\n' : '\n';
const marked = /(<!-- contributors -->)[\s\S]*?(\s*<!-- \/contributors -->)/;

if (!marked.test(before))
  throw new Error('index.html has no <!-- contributors --> ... <!-- /contributors --> markers');

const after = before.replace(marked, (_, open, close) => open + eol + items.join(eol) + close);

writeFileSync(page, after);

for (const p of people)
  console.log(`  ${p.name}: ${p.text.length > 60 ? p.text.slice(0, 57) + '...' : p.text}`);

console.log(`${items.length} contributors ${after === before ? 'already in' : 'copied to'} index.html`);
