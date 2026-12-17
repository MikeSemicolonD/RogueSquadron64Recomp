// node tools/web/rs64-explorer/tests/wiki_pdf.mjs [out.pdf]
// Prints docs/wiki to one PDF (default wiki-preview/wiki.pdf), pages in sidebar order, rendered by GitHub's Markdown API as the wiki shows them.
// Uses GITHUB_TOKEN when set; without it the API allows 60 calls an hour. Needs `npm install` in this folder.
import { chromium } from 'playwright';
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { headingSlug, repo } from './page.mjs';

const src = join(repo, 'docs/wiki');
const out = resolve(process.argv[2] ?? join(repo, 'wiki-preview/wiki.pdf'));
const pages = readdirSync(src).filter((f) => f.endsWith('.md') && !f.startsWith('_')).map((f) => f.slice(0, -3));
const md = (name) => readFileSync(join(src, name + '.md'), 'utf8');
const sidebar = [...md('_Sidebar').matchAll(/\]\(([^)\s#:/]+)\)/g)].map((m) => m[1]);
const order = [...new Set([...sidebar, ...pages])].filter((p) => pages.includes(p));

// Wiki page links jump within the PDF: [x](Page) to the page's start, [x](Page#a) to its heading, which idHeadings gives the id h-a.
const relink = (text) =>
  text.replace(/\]\(([^)\s#:/]+)(#[^)]*)?\)/g, (m, page, anchor) => {
    if (!pages.includes(page))
      return m;

    return anchor ? `](#h-${anchor.slice(1)})` : `](#page-${page})`;
  });

// The API's gfm mode, the only one that draws [!IMPORTANT] alerts, leaves headings without ids.
const idHeadings = (html) => html.replace(/<h([1-6])>(.*?)<\/h\1>/g, (m, n, inner) => `<h${n} id="h-${headingSlug(inner.replace(/<[^>]*>/g, ''))}">${inner}</h${n}>`);

assert.equal(relink('[a](Home) [b](Home#x-y) [c](images/a.png) [d](https://x/Home)'), '[a](#page-Home) [b](#h-x-y) [c](images/a.png) [d](https://x/Home)');
assert.equal(idHeadings('<h2>Rules: <code>when</code> this</h2>'), '<h2 id="h-rules-when-this">Rules: <code>when</code> this</h2>');

async function render(text)
{
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'rs64-wiki-pdf' };

  if (process.env.GITHUB_TOKEN)
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const res = await fetch('https://api.github.com/markdown', { method: 'POST', headers, body: JSON.stringify({ text, mode: 'gfm' }) });

  if (!res.ok)
    throw new Error(`GitHub Markdown API: ${res.status} ${await res.text()}`);

  return res.text();
}

const notice = await render(md('_Notice'));
const sections = [];

for (const page of order)
  sections.push(`<section id="page-${page}">${idHeadings(await render(relink(md(page))))}</section>`);

const css = `
body { font: 11pt/1.5 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #1f2328; }
section { break-before: page; }
section:first-of-type { break-before: auto; }
h1, h2, h3 { break-after: avoid; } h1 { border-bottom: 1px solid #d1d9e0; padding-bottom: .3em; }
img { max-width: 100%; break-inside: avoid; }
a { color: #0969da; text-decoration: none; } a.anchor { display: none; }
code { background: #eff1f3; padding: .1em .3em; border-radius: 4px; font-size: 90%; }
pre { background: #f6f8fa; padding: 12px; border-radius: 6px; white-space: pre-wrap; } pre code { background: none; padding: 0; }
table { border-collapse: collapse; break-inside: avoid; } th, td { border: 1px solid #d1d9e0; padding: 4px 10px; }
blockquote, .markdown-alert { margin: 0 0 1em; padding: 0 1em; border-left: 4px solid #d1d9e0; color: #59636e; }
.markdown-alert { border-color: #8250df; } .markdown-alert-title { font-weight: 600; color: #8250df; } svg.octicon { display: none; }`;

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><base href="${pathToFileURL(src + '/').href}"><title>Rogue Squadron 64 Recompiled wiki</title><style>${css}</style></head><body>${notice}${sections.join('\n')}</body></html>`;
const htmlPath = out.replace(/\.pdf$/i, '') + '.html';

mkdirSync(dirname(out), { recursive: true });
writeFileSync(htmlPath, html);

const browser = await chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch());
const page = await browser.newPage();

await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });

await page.pdf({
  path: out,
  format: 'A4',
  margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' },
  printBackground: true,
  outline: true,
  tagged: true
});

await browser.close();

console.log(`Wrote ${order.length} pages to ${out}`);
