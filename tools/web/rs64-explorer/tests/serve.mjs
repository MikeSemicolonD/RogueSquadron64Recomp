// node tools/web/rs64-explorer/tests/serve.mjs [port]
// Serves the repo as GitHub Pages does, so the RS64 Explorer opened from this machine reads what a page opened from disk cannot (the game's
// built-in light presets, icons drawn as masks, workers). A fixed port keeps the browser's saved layout from one run to the next.
// The tests' browser harness (page.mjs) serves through serveRepo too.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm'
};

// Resolves to the listening server; port 0 picks a free one (server.address().port).
export function serveRepo(port = 0)
{
  const server = createServer(async (req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const path = resolve(join(repo, url.endsWith('/') ? url + 'index.html' : url));

    // Only files inside the repo.
    if (path !== repo && !path.startsWith(repo + sep))
      return res.writeHead(403).end();

    let body;

    try {
      body = await readFile(path);
    } catch {
      return res.writeHead(404).end();
    }

    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  });

  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
{
  const server = await serveRepo(+(process.argv[2] ?? 8064));

  console.log(`RS64 Explorer: http://127.0.0.1:${server.address().port}/tools/web/rs64-explorer/ (Ctrl+C stops it)`);
}
