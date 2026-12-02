// node tools/web/rs64-explorer/tests/test_doc_links.mjs   (no ROM needed)
// Every link between the modding docs (docs/wiki and docs/guides) names a page that exists and, after #, one of its headings.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { repo } from './page.mjs';

const DIRS = ['docs/wiki', 'docs/guides'].map((d) => join(repo, d));

if (!DIRS.every(existsSync))
{
  console.log('skip: the docs are not checked out');
  process.exit(0);
}

// GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes.
const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const headings = new Map();

const anchorsOf = (file) => {
  if (!headings.has(file))
    headings.set(file, new Set(readFileSync(file, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, '')))));

  return headings.get(file);
};

const dead = [];

for (const dir of DIRS)
{
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.md')))
  {
    const file = join(dir, name);
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');

    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g))
    {
      if (/^[a-z]+:/.test(target))
        continue;

      const [path, anchor] = target.split('#');

      // A wiki page links to another by its name, with no .md.
      const to = !path ? file : resolve(dirname(file), dir.endsWith('wiki') && !/\.\w+$/.test(path) ? `${path}.md` : path);

      if (!existsSync(to))
        dead.push(`${name}: ${target} (no such file)`);
      else if (anchor && to.endsWith('.md') && !anchorsOf(to).has(anchor))
        dead.push(`${name}: ${target} (no such heading)`);
    }
  }
}

for (const d of dead)
  console.log('FAIL', d);

console.log(dead.length ? `${dead.length} dead links` : 'all ok');
process.exit(dead.length ? 1 : 0);
