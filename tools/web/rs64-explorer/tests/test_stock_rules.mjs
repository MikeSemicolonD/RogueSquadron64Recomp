// node tools/web/rs64-explorer/tests/test_stock_rules.mjs <rom.z64> [--cpp <stock_rules_test exe>]   (US v1.0 ROM)
// Every stock level's mission script read from the ROM as level rules; nothing derived from it is stored.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

createRequire(import.meta.url)('../rs64assets.js');

const { RS64 } = globalThis;
const romPath = process.argv[2];

assert.ok(romPath, 'usage: test_stock_rules.mjs <rom.z64>');

const buf = readFileSync(romPath);
const romBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
let failed = 0;

const check = (name, fn) => {
  try {
    fn();
    console.log('ok  ', name);
  } catch (e) {
    failed++;
    console.log('FAIL', name, e.message);
  }
};

const docs = Array.from({ length: 21 }, (_, lv) => RS64.stockRules(romBytes, lv));
const walk = (list) => list.flatMap((a) => [a, ...walk(a.actions ?? [])]);
const actionsOf = (r) => walk(r.actions ?? []);
const text = (r) => RS64.rulesScriptWrite({ rules: [r] });
const strip = ({ id, stock, line, ...r }) => r;

// No level has a raw line (something the rules cannot say).
const RAW_ALLOWED = {};

check('every_level_reads', () => {
  docs.forEach((d, lv) => {
    assert.ok(d.rules.length >= 2, `lv ${lv}: ${d.rules.length} rules`);
    assert.ok(lv === 19 || d.rules.some((r) => (r.actions ?? []).length), `lv ${lv} has actions`);
  });

  assert.equal(docs[19].rules.flatMap(actionsOf).length, 0);
});

check('other_rom_reads_nothing', () => {
  assert.deepEqual(RS64.stockRules(new Uint8Array(romBytes.length), 3).rules, []);
});

check('defection_at_corellia', () => {
  const rules = docs[3].rules;
  const fromStart = rules.filter((r) => (r.when === 'flagIs' || r.when === 'counterAtLeast') && !/armed_/.test(r.if ?? ''));

  assert.equal(fromStart.length, 17);
  assert.ok(rules.some((r) => r.when === 'flagIs' && r.value === 26));

  const shuttle = rules.find((r) => r.when === 'counterAtLeast' && r.value === 25 && r.count === 2);

  assert.ok(shuttle, 'when counter 25 reaches 2');
  assert.deepEqual(shuttle.actions, [{ do: 'run', name: 'stock_80103384', after: 3 }]);

  const cut = rules.find((r) => r.id === 'stock_80103384');

  assert.equal(cut.when, 'run');
  assert.ok(cut.actions.some((a) => a.do === 'camera' && a.camera === 'Camera_HL_Shuttle'));
  assert.ok(cut.actions.some((a) => a.do === 'flag' && a.flag === 19 && a.value === 1));
  assert.ok(cut.actions.some((a) => a.do === 'flag' && a.flag === 20 && a.value === 1));
  assert.equal(docs[3].score, 'friendlies saved = 100 - counter(27) - counter(28)');

  // A float moved from an FPU register to a GPR (mfc1) keeps its bit pattern: func_80103160's lines wait half a second.
  const later = rules.find((r) => r.id === 'stock_80103160');

  assert.ok(later.actions.some((a) => a.do === 'voice' && a.id === 4 && a.after === 0.5), text(later));
});

check('escape_from_fest_early_return', () => {
  const frame = docs[11].rules.find((r) => r.when === 'frame');

  assert.deepEqual(frame.actions[0], { do: 'if', if: 'counter(86) >= 3', actions: [{ do: 'fail' }, { do: 'voice', id: 363, after: 1 }, { do: 'stop' }] });

  // A likely branch's delay-slot store runs only when its test holds.
  assert.ok(text(frame).includes('    if voice_586_played_2 == 1\n        if timer(7) >= 12\n            set voice_586_played_2 0\n'));
});

check('round_trip', () => {
  docs.forEach((d, lv) => {
    for (const r of d.rules)
    {
      const back = RS64.rulesScriptParse(text(r)).rules;

      assert.equal(back.length, 1, `lv ${lv} ${r.id}`);
      assert.deepEqual(strip(back[0]), strip(r), `lv ${lv} ${r.id}`);
    }
  });
});

check('raw_lines', () => {
  docs.forEach((d, lv) => {
    const raws = d.rules.flatMap(actionsOf).filter((a) => a.raw !== undefined);

    assert.ok(!raws.some((a) => a.raw.includes('?')), `lv ${lv}: a raw line with "?"`);
    assert.ok(raws.length <= (RAW_ALLOWED[lv] ?? 0), `lv ${lv}: ${raws.length} raw lines, ${RAW_ALLOWED[lv] ?? 0} allowed: ${raws.map((a) => a.raw).join('; ')}`);

    if (raws.length)
      console.log(`     lv ${lv}: ${raws.length} raw`);
  });
});

// Beggar's Canyon plays its opening lines when isLevelStateByteZero() == 0, a fresh start rather than a restart after a lost life; its countdowns and song states read.
// Beggar's Canyon's opening lines test isLevelStateByteZero() == 0, which holds once the first frame is past; its countdowns and song states read.
check('restarted_and_countdowns', () => {
  const lv16 = docs[16].rules.map(text).join('\n');

  assert.match(lv16, /if not restarted\(\) and voice_382_played == 0/);
  assert.match(lv16, /song state MUSICRNG_LevelSettings music_state/);
  assert.match(docs[12].rules.map(text).join('\n'), /count_down countdown\n\s+if countdown <= 0/);
});

// Every stock watcher is registered by a level's init, so the game's handler slots (taken at reset in file order) match; a watcher armed later
// would need to take its slot when armed.
check('no_late_watchers', () => {
  docs.forEach((d, lv) => assert.ok(!d.rules.some((r) => /armed_/.test(text(r))), `lv ${lv} arms a watcher after the start`));
});

check('refs', () => {
  const refs = RS64.stockRefs(docs[3]);

  assert.ok(refs.flagSets.get(19).some((r) => r.id === 'stock_80103384'));
  assert.ok(refs.cameras.some((c) => c.name === 'Camera_HL_Shuttle'));
  assert.ok(refs.flagReads.get(26).some((r) => r.when === 'flagIs'));
});

// The levels a mod may edit are the same in the explorer and the game.
check('proven_lists_agree', () => {
  const header = readFileSync(new URL('../../../../src/game/mod_content/stock_rules.h', import.meta.url), 'utf8');
  const game = /kProven\[\] = \{([^}]*)\}/.exec(header)[1].split(',').map((x) => +x.trim()).filter((x) => x >= 0);

  assert.deepEqual([...RS64.STOCK_RULES_PROVEN].sort((a, b) => a - b), game.sort((a, b) => a - b));

  for (const lv of RS64.STOCK_RULES_PROVEN)
    assert.ok(!docs[lv].rules.flatMap(actionsOf).some((a) => a.raw !== undefined), `proven level ${lv} has raw lines`);
});

// --cpp <stock_rules_test exe>: the game's reader (src/game/mod_content/stock_rules.h) gives the same text for every level.
const cpp = process.argv.indexOf('--cpp');

if (cpp > 0)
{
  check('game_reader_matches', () => {
    const out = execFileSync(process.argv[cpp + 1], [romPath], { encoding: 'utf8', maxBuffer: 64 << 20 });
    const parts = out.split(/^== (lv_\w) (ok|raw)\n/m).slice(1);

    assert.equal(parts.length, 21 * 3);

    for (let lv = 0; lv < 21; lv++)
    {
      const [key, ok, text] = parts.slice(lv * 3, lv * 3 + 3);
      const raws = docs[lv].rules.flatMap(actionsOf).some((a) => a.raw !== undefined);

      assert.equal(key, 'lv_' + lv.toString(36));
      assert.equal(text, RS64.rulesScriptWrite(docs[lv]), key);
      assert.equal(ok === 'raw', raws, `${key}: game reads it ${ok}`);
    }
  });
}

console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
