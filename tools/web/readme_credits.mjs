// node tools/web/readme_credits.mjs
// Copies the README's Contributors and Testers lists into index.html, between its <!-- contributors --> and <!-- testers --> markers. The Pages deploy runs it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(import.meta.url), '../../..');
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const readme = readFileSync(join(repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
const page = join(repo, 'index.html');
const before = readFileSync(page, 'utf8');
const eol = before.includes('\r\n') ? '\r\n' : '\n';
let after = before;

for (const [heading, marker] of [['Contributors', 'contributors'], ['Testers', 'testers']])
{
  const section = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## )`, 'm').exec(readme);

  if (!section)
    throw new Error(`README.md has no "## ${heading}" section`);

  const people = [...section[1].matchAll(/^- \*\*\[([^\]]+)\]\(([^)]+)\)\*\*:\s*(.+)$/gm)].map(([, name, url, text]) => ({ name, url, text: text.trim() }));
  const items = people.map((p) => `    <li><a href="${html(p.url)}">${html(p.name)}</a>: ${html(p.text)}</li>`);

  if (!items.length)
    throw new Error(`no "- **[name](url)**: text" lines under ${heading} in README.md`);

  const marked = new RegExp(`(<!-- ${marker} -->)[\\s\\S]*?(\\s*<!-- \\/${marker} -->)`);

  if (!marked.test(after))
    throw new Error(`index.html has no <!-- ${marker} --> ... <!-- /${marker} --> markers`);

  after = after.replace(marked, (_, open, close) => open + eol + items.join(eol) + close);

  for (const p of people)
    console.log(`  ${heading}: ${p.name}: ${p.text.length > 60 ? p.text.slice(0, 57) + '...' : p.text}`);
}

writeFileSync(page, after);

console.log(`credits ${after === before ? 'already in' : 'copied to'} index.html`);
