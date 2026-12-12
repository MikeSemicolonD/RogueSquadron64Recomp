// The RS64 Explorer in a browser for the tests: a static server from the repo root, a browser, and pages with the ROM loaded.
import { chromium } from 'playwright';
import { serveRepo } from './serve.mjs';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = resolve(fileURLToPath(import.meta.url), '../../../../..');

export const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);

  return i > 0 ? process.argv[i + 1] : fallback;
};

// GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes.
export const headingSlug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');

// The first build folder holding the ROM, or build/Debug's path when none does.
export const defaultRom = () => ['build/Debug', 'build/Release'].map((d) => join(repo, d, 'rogue_squadron.z64')).find(existsSync) ?? join(repo, 'build/Debug/rogue_squadron.z64');

export async function launchExplorer({ browser: channel = 'msedge' } = {})
{

  // Served from the repo root so the explorer's ../../../src/video/default_lights.json resolves as on the site.
  const server = await serveRepo(0);

  // The installed Edge runs headless on the GPU; Playwright's bundled headless shell renders WebGPU/WebGL on the CPU, minutes per view.
  const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
  const browser = await chromium.launch({ channel, args }).catch(() => chromium.launch({ args }));
  const url = `http://127.0.0.1:${server.address().port}/tools/web/rs64-explorer/index.html`;

  // setup(page) runs before the page loads, so its listeners see errors thrown while the scripts load.
  // Without pickers the page saves through downloads and opens through a file input, which a test can answer.
  const open = async ({ rom = defaultRom(), viewport = [1400, 860], colorScheme = 'dark', pickers = false, setup } = {}) => {
    const page = await browser.newPage({ viewport: { width: viewport[0], height: viewport[1] }, colorScheme });

    if (!pickers)
    {
      await page.addInitScript(() => {
        for (const k of ['showSaveFilePicker', 'showOpenFilePicker', 'showDirectoryPicker'])
        {
          delete window[k];
          delete Window.prototype[k];
        }
      });
    }

    await setup?.(page);
    await page.goto(url);
    await page.setInputFiles('#romfile', resolve(rom));
    await page.waitForFunction(() => !document.body.classList.contains('no-rom'), null, { timeout: 120000 });

    return page;
  };

  const close = async () => {
    await browser.close();
    server.close();
  };

  return { browser, url, fileUrl: new URL('../index.html', import.meta.url).href, open, close };
}

// Waits until the page has stopped changing: what is in the scene and on the GPU, the open view, the edits and the panels' size all the same
// for a quarter of a second, or ms at most.
export const settle = (page, ms = 4000) => page.evaluate(async (ms) => {
  const state = () => {
    let n = 0;

    scene.traverse(() => n++);

    const { geometries, textures } = renderer.info.memory;

    return [
      n,
      root?.uuid,
      geometries,
      textures,
      selected,
      edits.size,
      history.at,
      document.querySelectorAll('*').length,
      document.body.innerText.length
    ].join();
  };

  const end = performance.now() + ms;
  let was = state();
  let since = performance.now();

  while (performance.now() - since < 250 && performance.now() < end)
  {
    await new Promise((done) => setTimeout(done, 50));

    const now = state();

    if (now !== was)
    {
      was = now;
      since = performance.now();
    }
  }
}, ms);

// Runs one of the page's WebMCP tools (WEBMCP_TOOLS in webmcp.js), as an agent would.
export async function tool(page, name, args = {})
{

  const out = await page.evaluate(([n, a]) => {
    const t = WEBMCP_TOOLS.find((x) => x.name === n);

    return t ? t.run(a) : { unknownTool: n };
  }, [name, args]);

  if (out?.unknownTool)
    throw new Error(`unknown tool ${name}`);

  if (out?.error)
    throw new Error(`${name}: ${JSON.stringify(out).slice(0, 300)}`);

  return out;
}

// Confirms, and answers a prompt with its suggestion (accept() alone answers it with nothing).
export const acceptDialog = (d) => d.accept(d.type() === 'prompt' ? d.defaultValue() : undefined);

// Clicks Export mod and returns the zip's bytes, pressing Export in the dialog when the edits split into several mods.
export async function exportMod(page)
{

  if (await page.locator('#btnMod').isDisabled())
    throw new Error('nothing to export: the page has no edits');

  const download = page.waitForEvent('download', { timeout: 120000 });
  const go = page.locator('#exportDialog[open] button', { hasText: /^Export$/ });

  await page.click('#btnMod');
  await Promise.race([download, go.waitFor({ timeout: 60000 }).then(() => go.click(), () => {})]);

  return readFile(await (await download).path());
}

// Saves the project, opens it in a fresh page and exports both; the differences between the two zips (entries in one only, entries whose bytes differ) and the undo history's, empty when they match.
// The reopened page is returned for further checks; the caller closes it. setup prepares the reopened page as open() does; it must answer the mod name prompt as the first page did.
export async function roundTrip(explorer, page, { rom = defaultRom(), setup = (p) => p.on('dialog', acceptDialog) } = {})
{

  if (!globalThis.RS64)
    createRequire(import.meta.url)('../rs64assets.js');

  const before = await exportMod(page);
  const saved = page.waitForEvent('download');

  await page.click('#btnSave');

  const project = await readFile(await (await saved).path());
  const historyOf = (p) => p.evaluate(() => [history.at, history.steps.length]);
  const was = await historyOf(page);
  const reopened = await explorer.open({ rom, setup });
  const chooser = reopened.waitForEvent('filechooser');

  await reopened.click('#btnOpen');
  await (await chooser).setFiles({ name: 'project.rs64proj', mimeType: 'application/octet-stream', buffer: project });
  await reopened.waitForFunction((at) => history.at === at, was[0], { timeout: 120000 });

  const after = await exportMod(reopened);
  const a = RS64.zipRead(new Uint8Array(before));
  const b = RS64.zipRead(new Uint8Array(after));
  const now = await historyOf(reopened);
  const differences = [];

  for (const name of new Set([...a.keys(), ...b.keys()]))
  {
    if (!a.has(name) || !b.has(name))
      differences.push(`${name} only in the ${a.has(name) ? 'first' : 'reopened'} export`);
    else if (Buffer.compare(Buffer.from(a.get(name)), Buffer.from(b.get(name))))
      differences.push(`${name} differs`);
  }

  if (now[0] !== was[0] || now[1] !== was[1])
    differences.push(`history at ${was[0]} of ${was[1]} steps, reopened at ${now[0]} of ${now[1]}`);

  return { differences, page: reopened };
}
