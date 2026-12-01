// The RS64 Explorer in a browser for the tests: a static server from the repo root, a browser, and pages with the ROM loaded.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = resolve(fileURLToPath(import.meta.url), '../../../../..');

export const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);

  return i > 0 ? process.argv[i + 1] : fallback;
};

// The first build folder holding the ROM, or build/Debug's path when none does.
export const defaultRom = () => ['build/Debug', 'build/Release'].map((d) => join(repo, d, 'rogue_squadron.z64')).find(existsSync) ?? join(repo, 'build/Debug/rogue_squadron.z64');

// Served from the repo root so the explorer's ../../../src/video/default_lights.json resolves as on the site.
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

export async function launchExplorer({ browser: channel = 'msedge' } = {})
{

  const server = createServer(async (req, res) => {
    const path = join(repo, decodeURIComponent(new URL(req.url, 'http://x').pathname));

    if (!path.startsWith(repo)) {
      res.writeHead(403).end();

      return;
    }

    try {
      const body = await readFile(path);

      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });

  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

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
