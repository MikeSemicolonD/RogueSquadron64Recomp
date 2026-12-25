// Drives the built page in headless Chrome with the synthetic ROM: load, add pieces, cut a section, drop a panel, move the HUD,
// compile, download the zip and check its patches apply and parse.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { chromium } from 'playwright';
import { makeCockpit, makeRom } from './fixture.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-builder-'));

fs.mkdirSync(out, { recursive: true });

// ROM
const EX = [0, -1597, -2022];
const EA = [0, -1200, -1500];
const row = (e, s) => ({ off: [-e[0] * s, e[1] * s, -e[2] * s], scale: s });
const table = Array.from({ length: 9 }, () => row([0, 0, 0], 0.05));

table[0] = row(EX, 0.05);
table[2] = row(EA, 0.04);

const x = makeCockpit('c_xwg', EX, 0);
const a = makeCockpit('c_awg', EA, 3);
const romBytes = makeRom({ c_xwg_HOB: x.hob, c_xwg_HMT: x.hmt, c_awg_HOB: a.hob, c_awg_HMT: a.hmt, xwing_HMT: a.hmt }, table);
const romPath = path.join(out, 'fake.z64');

fs.writeFileSync(romPath, romBytes);

const web = path.join(here, '..', '..');
const three = path.join(here, 'node_modules', 'three');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(web, rel.endsWith('/') ? rel + 'index.html' : rel);

  fs.readFile(f, (e, d) => {
    if (e)
    {
      res.writeHead(404);
      res.end();

      return;
    }

    res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' });
    res.end(d);
  });
}).listen(8765);

const browser = await chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
});

const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];

page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

page.on('console', (m) => {
  if (m.type() === 'error')
    errors.push('console: ' + m.text());
});

await page.route('https://cdn.jsdelivr.net/npm/three@0.170.0/**', (route) => {
  const rel = route.request().url().split('three@0.170.0/')[1];

  route.fulfill({ path: path.join(three, rel), contentType: 'text/javascript' });
});

page.on('dialog', (d) => d.accept());

await page.goto('http://localhost:8765/cockpit-builder/');
await page.screenshot({ path: path.join(out, '0_start.png') });
await page.setInputFiles('#fRom', romPath);
await page.waitForSelector('#toolbar:not([hidden])', { timeout: 15000 });
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(out, '1_loaded.png') });

const st = () => page.evaluate(() => ({
  items: document.querySelectorAll('#outPieces li[data-id]').length,
  faces: document.getElementById('bFaces').textContent,
  tex: document.getElementById('bTex').textContent
}));

console.log('after load', await st());

// Add a piece from the A-wing.
await page.selectOption('#selSrc', 'c_awg');
await page.waitForTimeout(400);
await page.click('#pieceGrid .card >> nth=0');
await page.waitForTimeout(300);
console.log('after add', await st(), await page.textContent('#props h3'));

// Move it with the properties panel.
await page.fill('[data-f=py]', '-25');
await page.press('[data-f=py]', 'Enter');
await page.click('#pDouble');
await page.waitForTimeout(200);

// Mirror copy.
await page.click('#pMir');
await page.waitForTimeout(200);
console.log('after mirror', await st());
await page.screenshot({ path: path.join(out, '2_added.png') });

// Textures: cut a section from the first cockpit texture, drop it onto the view.
await page.click('[data-tab=tex]');
await page.waitForTimeout(300);
await page.click('#texGrid .card >> nth=0');

const cut = await page.$('#cut');
const cb = await cut.boundingBox();

await page.mouse.move(cb.x + 4, cb.y + 4);
await page.mouse.down();
await page.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height * 0.6, { steps: 5 });
await page.mouse.up();
await page.click('#bSecAdd');
await page.click('#bSecGrid');
await page.waitForTimeout(200);
console.log('sections', await page.$$eval('#secGrid .card', (e) => e.length), await page.textContent('#cutInfo'));

// Drop via a synthetic DataTransfer.
const view = await (await page.$('#view canvas')).boundingBox();

await page.evaluate(({ x, y }) => {
  const tile = document.querySelector('#secGrid .card');
  const dt = new DataTransfer();

  tile.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }));

  const cv = document.querySelector('#view canvas');

  cv.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  cv.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
}, { x: view.x + view.width * 0.5, y: view.y + view.height * 0.72 });

await page.waitForTimeout(300);
console.log('decal props', await page.textContent('#props h3'), await st());
await page.screenshot({ path: path.join(out, '3_decal.png') });

// Select the radar group via the outliner and scale it.
await page.click('[data-tab=scene]');
await page.click('#outHud li:has-text("Radar")');
await page.waitForTimeout(200);
console.log('hud', await page.textContent('#props h3'));
await page.fill('[data-f=sx]', '1.5');
await page.press('[data-f=sx]', 'Enter');
await page.fill('[data-f=sy]', '1.5');
await page.press('[data-f=sy]', 'Enter');
await page.fill('[data-f=py]', '-15');
await page.press('[data-f=py]', 'Enter');

// Undo / redo.
await page.click('#bUndo');
await page.click('#bRedo');

// New keys: 2 = rotate gizmo, WASD flies, Home resets.
await page.keyboard.press('Escape');
await page.keyboard.press('2');
console.log('rotate on', await page.evaluate(() => document.getElementById('tRot').classList.contains('on')));
await page.keyboard.press('1');
await page.mouse.move(view.x + 50, view.y + 50);
await page.keyboard.down('w');
await page.waitForTimeout(400);
await page.keyboard.up('w');
console.log('flown', await page.textContent('#frame b'));
await page.click('#tReset');
console.log('reset', await page.textContent('#frame b'));

// HUD & lights: remove the radar from its card, check it's gone, then put the health back by dragging... (click restore)
await page.click('[data-tab=lib]');
await page.waitForTimeout(200);
console.log('hud cards', await page.$$eval('#hudGrid .card', (c) => c.map((x) => x.innerText.replace(/\s+/g, ' '))));
await page.hover('#hudGrid .card >> nth=0');
await page.click('#hudGrid .card >> nth=0 >> .x');
await page.waitForTimeout(200);
console.log('after remove', await page.$$eval('#hudGrid .card', (c) => c.map((x) => x.innerText.replace(/\s+/g, ' '))));
await page.click('#hudGrid .card >> nth=1');
await page.keyboard.press('Delete');
await page.waitForTimeout(200);
await page.click('#hudGrid .card >> nth=1');
await page.waitForTimeout(200);
console.log('health restored', await page.textContent('#props h3'), await page.$$eval('#hudGrid .card', (c) => c.map((x) => x.innerText.replace(/\s+/g, ' '))));
await page.screenshot({ path: path.join(out, '8_hud.png') });

// Click-select in the view: the centre of the dashboard.
await page.keyboard.press('Escape');
await page.mouse.click(view.x + view.width * 0.3, view.y + view.height * 0.85);
await page.waitForTimeout(200);
console.log('clicked', await page.textContent('#status'));

// Orbit view screenshot.
await page.click('#tOrbit');
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(out, '4_orbit.png') });
await page.click('#tPilot');

// Texture plan.
await page.click('#bPlan');
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(out, '5_plan.png') });
await page.click('#pClose');

// Compile.
await page.click('#bCompile');
await page.waitForTimeout(400);
console.log('report', (await page.textContent('#cReport')).replace(/\s+/g, ' '));
await page.screenshot({ path: path.join(out, '6_compile.png') });

const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#cBuild')]);
const zipPath = path.join(out, 'mod.zip');

await dl.saveAs(zipPath);

// Preview compiled.
await page.click('#cClose');
await page.click('#bCompile');
await page.waitForTimeout(300);
await page.click('#cPreview');
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(out, '7_preview.png') });
await page.keyboard.press('Escape');

// New-ship output.
await page.click('#bCompile');
await page.selectOption('#cOut', '__new');
await page.fill('#cNewId', 'shuttle');
await page.waitForTimeout(200);

const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#cBuild')]);

await dl2.saveAs(path.join(out, 'mod_new.zip'));

// Project save / reopen.
await page.click('#cClose');

const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('#bSave')]);
const projPath = path.join(out, 'project.json');

await dl3.saveAs(projPath);
await page.setInputFiles('#fProj', projPath);
await page.waitForTimeout(500);
console.log('reopened', await st());

console.log('errors', errors);
await browser.close();
server.close();

// Check the zip with the Explorer's own readers.
for (const p of ['base', 'models'])
  vm.runInThisContext(fs.readFileSync(path.join(web, 'rs64-explorer', 'lib', p + '.js'), 'utf8'));

globalThis.RS64 = {};
RS64_PARTS.base(RS64);
RS64_PARTS.models(RS64);

for (const z of ['mod.zip', 'mod_new.zip'])
{
  const files = RS64.zipRead(new Uint8Array(fs.readFileSync(path.join(out, z))));
  const names = [...(files instanceof Map ? files.keys() : files.map((f) => f.name))];

  console.log(z, names.join(', '));

  const get = (suffix) => { const e = files instanceof Map ? [...files].find(([n]) => n.endsWith(suffix)) : files.find((f) => f.name.endsWith(suffix)); return e && (e[1] ?? e.data); };
  const hob = RS64.applyBPS(x.hob, get('_HOB.bps'));
  const hmt = RS64.applyBPS(x.hmt, get('_HMT.bps'));
  const H = RS64.parseHOB(new DataView(hob.buffer, hob.byteOffset, hob.byteLength));
  const M = RS64.parseHMT(new DataView(hmt.buffer, hmt.byteOffset, hmt.byteLength));
  const lod = H.objects[0].lods[0][0];

  const ra = lod.find((p) => p.name === 'ckp_ra');
  const pts = new Set(Array.from({ length: ra.verts.length / 3 }, (_, i) => [ra.verts[i * 3], ra.verts[i * 3 + 1], ra.verts[i * 3 + 2]].join(',')));

  console.log('  radar collapsed to', pts.size, 'point(s)');
  console.log('  body faces', lod.find((p) => !p.name).faces.length, 'named', lod.filter((p) => p.name).map((p) => p.name).join(' '), 'textures', M.textures.length);
  console.log('  mod.json', new TextDecoder().decode(get('mod.json')).replace(/\s+/g, ' '));

  if (z === 'mod_new.zip')
    console.log('  from', new TextDecoder().decode(get('_HOB.from')));
}
