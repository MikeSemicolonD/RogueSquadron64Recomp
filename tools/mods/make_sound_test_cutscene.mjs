// Builds mods/sound-test/assets/cuts/soundtest: one TIE fighter circling a still camera, on The Jade Moon intro's scene.
// node tools/mods/make_sound_test_cutscene.mjs <rom.z64>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
createRequire(import.meta.url)(resolve(here, '../web/rs64-explorer/rs64assets.js'));
const { RS64 } = globalThis;

const LAPS = 4;
const LAP_SECONDS = 10;
// Inside the listener's front/back range (about 2 world units, measured), so front/back crossfades all the way round instead of sitting pinned front or back.
const RADIUS = 1.9;
const TIE_SCALE = 0.063;
const KEYS_PER_LAP = 64;
// World units above the stock camera spot, clear of the base's walls (cutscene Y points down).
const RISE = 2.5;
// sound_test.cpp wraps at frames - 10 (the ending transition's start), so the length runs half a second past the last whole lap.
const LENGTH = LAPS * LAP_SECONDS + 0.5;

const romPath = process.argv[2];

if (!romPath) {
  console.error('usage: make_sound_test_cutscene.mjs <rom.z64>');
  process.exit(1);
}

const buf = readFileSync(romPath);
const rom = RS64.openRom(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
const cut = RS64.parseCutscene(await rom.read('data/cuts/id5_intro'));

RS64.cutBlank(cut, LENGTH);

// Camera: The Jade Moon intro's opening spot, level with the horizon (rotation about +Y only), its own field of view.
const cam = cut.cameras.findIndex(Boolean);
const camAt = (ch) => cut.cameras[cam][ch][0];
const center = [camAt(0), camAt(1) - 4 * RISE, camAt(2)];
const heading = camAt(6);

[[1, center[1]], [3, 0], [4, 1], [5, 0], [6, heading]].forEach(([ch, v]) => RS64.cutSetKey(cut, { cam, ch }, 0, v));

const tie = RS64.cutAddActor(cut, 'tie_fighter', -1, TIE_SCALE);
const lapEnd = (LAPS * LAP_SECONDS) / LENGTH;
const xs = [];
const zs = [];

// Positions are stored at 4x world. Heading 0 flies +Z, 90 flies +X, so on this circle the heading is 90 + phase.
for (let k = 0; k <= LAPS * KEYS_PER_LAP; k++) {
  const t = (k / (LAPS * KEYS_PER_LAP)) * lapEnd;
  const phase = (2 * Math.PI * k) / KEYS_PER_LAP;

  xs.push([t, center[0] + 4 * RADIUS * Math.sin(phase)]);
  zs.push([t, center[2] + 4 * RADIUS * Math.cos(phase)]);
}

RS64.cutSetChannelSpan(cut, { actor: tie, ch: 0 }, 0, lapEnd, xs);
RS64.cutSetChannelSpan(cut, { actor: tie, ch: 2 }, 0, lapEnd, zs);
RS64.cutSetKey(cut, { actor: tie, ch: 1 }, 0, center[1]);
RS64.cutSetKey(cut, { actor: tie, ch: 5 }, 0, 1);
RS64.cutSetChannelSpan(cut, { actor: tie, ch: 7 }, 0, lapEnd, [[0, 90], [lapEnd, 90 + 360 * LAPS]]);

const out = resolve(here, '../../mods/sound-test/assets/cuts/soundtest');

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, RS64.writeCutscene(cut));
console.log(`wrote ${out}: ${cut.frames} frames at ${cut.fps} fps, ${cut.actors.length} actor, ${cut.events.length} events`);
