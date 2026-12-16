// node tools/web/rs64-explorer/tests/test_smoke_ui.mjs <rom.z64>   (US v1.0 ROM; needs `npm install` here and Edge or Playwright's Chromium)
// Opens one of everything in a real browser: no page or console error, each 3D view draws, and a level still draws after the other views.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { acceptDialog, arg, launchExplorer, settle } from './page.mjs';

const romPath = process.argv[2];

assert.ok(romPath && !romPath.startsWith('--'), 'usage: test_smoke_ui.mjs <rom.z64> [--browser <channel>] [--only <check,...>]');

// --only runs just the named checks, plus the ones that open a level, model or cutscene, which later checks build on.
const only = arg('--only', '')?.split(',').filter(Boolean);
const OPENS = new Set(['level', 'model', 'cutscene', 'second_level']);

const explorer = await launchExplorer({ browser: arg('--browser', 'msedge') });
const { browser } = explorer;
const errors = [];
const dialogs = [];
let failed = 0;

const page = await explorer.open({
  rom: romPath,
  colorScheme: 'light',
  pickers: true,
  setup: (p) => {
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    p.on('dialog', (d) => (dialogs.push(d.message()), d.accept()));

    // Counts the small buffers the graphics device really makes, each of which costs 64 KB on Direct3D.
    return p.addInitScript(() => {
      const make = window.GPUDevice?.prototype.createBuffer;

      window.smallBuffers = 0;

      if (make)
        GPUDevice.prototype.createBuffer = function (d) {
          window.smallBuffers += d.size <= 256 ? 1 : 0;

          return make.call(this, d);
        };
    });
  }
});

// Anything thrown while the scripts load (a name used before the file defining it has run).
failed += errors.length ? 1 : 0;
console.log(errors.length ? 'FAIL' : 'ok  ', 'page_load', errors.length ? String(errors[0]).slice(0, 300) : '');

// Distinct colours in the middle of the 3D view: a view showing only its background has a handful.
const colours = async () => {
  const clip = await page.evaluate(() => {
    const r = renderer.domElement.getBoundingClientRect();

    return { x: r.x + r.width * 0.2, y: r.y + r.height * 0.2, width: r.width * 0.6, height: r.height * 0.6 };
  });

  const shot = await page.screenshot({ clip });

  return page.evaluate(async (b64) => {
    const img = new Image();

    img.src = 'data:image/png;base64,' + b64;
    await img.decode();

    const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
    const g = c.getContext('2d');

    g.drawImage(img, 0, 0);

    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();

    for (let i = 0; i < d.length; i += 28)
      seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);

    return seen.size;
  }, shot.toString('base64'));
};

const open = (kind, id) => page.evaluate(([kind, id]) => WEBMCP_TOOLS.find((t) => t.name === 'rs64_open').run({ kind, id }), [kind, id]);

// Runs a step, waits for the view to settle, then fails on any error it raised or, with a floor, on a view drawn with fewer colours.
const check = async (name, step, floor = 0) => {

  if (only?.length && !only.includes(name) && !OPENS.has(name))
    return;

  errors.length = 0;

  let why = null;

  try {
    await step();
    await settle(page);

    const n = floor ? await colours() : 0;

    if (errors.length)
      why = errors[0];
    else if (n < floor)
      why = `the view is blank (${n} colours, expected ${floor} or more)`;
  } catch (e) {
    why = e.message;
  }

  failed += why ? 1 : 0;
  console.log(why ? 'FAIL' : 'ok  ', name, why ? String(why).slice(0, 300) : '');
};

await check('level', () => open('level', 'data/level/lv_0'), 2000);
await check('level_edit_modes', async () => {
  await page.click('#editTab');

  for (const m of ['objects', 'events', 'paths', 'terrain']) {
    await page.evaluate((x) => setEditMode(x), m);
    await settle(page);
  }

  await page.evaluate(() => setEditMode(null));
}, 2000);

// Every edit rebuilds the level, so the old one has to go: kept levels would add about 35 MB of page memory each.
await check('level_rebuilds_free_memory', async () => {
  const devtools = await page.context().newCDPSession(page);

  const rebuild = async (times) => {
    for (let i = 0; i < times; i++)
    {
      await page.evaluate(() => reloadLevel(selected));
      await page.waitForTimeout(400);
    }

    await devtools.send('HeapProfiler.collectGarbage');

    return (await devtools.send('Runtime.getHeapUsage')).backingStorageSize / 1e6;
  };

  const before = await rebuild(2);
  const after = await rebuild(5);

  await devtools.detach();
  assert.ok(after - before < 40, `5 rebuilds kept ${Math.round(after - before)} MB`);
}, 2000);

await check('small_buffers_are_shared', async () => {
  const n = await page.evaluate(() => window.smallBuffers);

  assert.ok(n < 1500, `${n} buffers of 256 bytes or less`);
});

// The axis window moves by its grip (double-click puts it back); the controls list starts behind a help button, opens and hides again.
await check('movable_axes_and_hidable_help', async () => {
  const navAt = () => page.evaluate(() => $('viewNav').getBoundingClientRect().top);
  const before = await navAt();
  const grip = await page.locator('#viewGrip').boundingBox();

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 200, grip.y - 150, { steps: 5 });
  await page.mouse.up();

  const moved = await navAt();

  await page.dblclick('#viewGrip');

  const back = await navAt();

  const helpState = () => page.evaluate(() => [$('help').hidden, $('helpShow').hidden]);
  const atStart = await helpState();

  await page.click('#helpShow');

  const shown = await helpState();

  await page.click('#helpHide');

  const hidden = await helpState();

  assert.ok(Math.abs(moved - before) > 100 && Math.abs(back - before) < 2, `axis window ${before} -> ${moved} -> ${back}`);
  assert.deepEqual([atStart, shown, hidden], [[true, false], [false, true], [true, false]], 'the help starts behind its button, opens and hides again');
});

// The Add to level bar narrows by dragging a side edge, and a double-click on that edge widens it again.
await check('add_bar_width', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
  });

  await settle(page);

  const width = () => page.evaluate(() => $('addBar').offsetWidth);
  const full = await width();

  // Its heading and search sit in a row above the list (a class clash once pulled them into the side edge).
  const layout = await page.evaluate(() => {
    const head = document.querySelector('#addBar .addHead').getBoundingClientRect();
    const search = $('addSearch').getBoundingClientRect();

    return {
      headAbove: head.bottom <= $('addList').getBoundingClientRect().top + 1,
      sameRow: Math.abs(head.top + head.height / 2 - (search.top + search.height / 2)) < 6,
      searchWide: search.width > 120
    };
  });

  assert.deepEqual(layout, { headAbove: true, sameRow: true, searchWide: true }, 'heading and search in a row above the list');

  const edge = await page.locator('#addResizeR').boundingBox();

  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - 80, edge.y + edge.height / 2, { steps: 5 });
  await page.mouse.up();

  const narrowed = await width();

  await page.dblclick('#addResizeR');

  const back = await width();

  await page.evaluate(() => setEditMode(null));
  assert.ok(Math.abs(full - narrowed - 80) < 4 && back === full, `widths ${full} -> ${narrowed} -> ${back}`);
});

// Placing a stormtrooper with a drag: an arrow shows its facing while dragging, and its level events window opens only once it is picked by hand.
await check('placing', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
    placing = 'enemy:59';
    renderAddList();
  });

  const box = await page.locator('#view').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.65;
  const shut = () => page.evaluate(() => $('linksPanel').hidden);

  await page.mouse.move(x, y);
  await page.waitForTimeout(600);

  // A right-click while placing opens no card over the spot.
  await page.mouse.click(x, y, { button: 'right' });
  assert.ok(await page.evaluate(() => $('info').hidden), 'a right-click card opened while placing');
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 10, { steps: 5 });

  const arrow = await page.evaluate(() => !!placeArrow?.parent && placeDrag?.rot?.[1]);

  await page.mouse.up();
  await settle(page);

  const placedShut = await shut();

  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  const stoppedShut = await shut();
  const name = await page.evaluate(() => (placeArrow ? 'arrow left behind' : sel?.it?.name));

  await page.evaluate((n) => selectNamed(n), name);
  await page.waitForTimeout(600);

  const pickedShut = await shut();

  await page.click('#btnLinks');
  await page.waitForTimeout(400);

  const buttonShut = await shut();

  await page.click('#btnLinks');
  await page.waitForTimeout(400);

  const offShut = await shut();

  await page.evaluate(() => setEditMode(null));
  assert.ok(typeof arrow === 'number', 'an arrow shows the facing while dragging');
  assert.deepEqual([placedShut, stoppedShut, pickedShut, buttonShut, offShut], [true, true, true, false, true], 'shut after placing, stopping and picking; its button opens and shuts it');
});

// Placing TIE fighters with a path chosen first: two on an existing path (found by typing), then one on a new path of its own; a
// stormtrooper has no path to choose. The placed TIE's own Path box searches too.
await check('place_flyer_path', async () => {
  await open('level', 'data/level/lv_2');
  await settle(page);

  const state = () => page.evaluate(async () => {
    const dv = await rom.read(selected + '/dat');
    const items = parseDAT(dv).items;

    return {
      paths: items.filter((x) => isFlightPath(x) && x.name).map((x) => x.name),
      ties: items.filter((x) => x.type === 0 && x.sub === 0x0C).map((x) => npcPathGet(dv, x))
    };
  });

  const before = await state();

  assert.ok(before.paths.length >= 2, `lv_2 has ${before.paths.length} named flight paths`);

  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');

    // Paths drawn under the cursor would take the click (a path clicked in the view wins over the box), so the legend hides them.
    const markers = root.getObjectByName('markers');

    for (const m of markers.children)
      if (m.userData.item?.type === 3)
        hiddenTypes.add(legendKindOf(String(markerKind(m.userData.item))));

    applyMarkerVisibility(markers);
    placing = 'enemy:12';
    renderAddList();
  });

  const box = page.locator('#addPathPick input');
  const pathName = before.paths[0];

  await box.click();
  await box.fill(pathName);
  await box.press('Enter');

  const view = await page.locator('#view').boundingBox();

  const place = async (dx) => {
    await page.mouse.click(view.x + view.width / 2 + dx, view.y + view.height * 0.6);
    await page.waitForTimeout(300);
    await page.waitForFunction(() => !placeBusy, null, { timeout: 30000 });
    await page.waitForTimeout(300);
  };

  await place(0);
  await place(40);

  const onPath = await state();

  // The placed unit's panel names the path it starts on.
  assert.match(await page.evaluate(() => document.body.innerText), new RegExp(`It starts where its path ${pathName} starts`));

  await box.click();
  await box.fill('New path');
  await box.press('Enter');
  await place(-40);

  const onNew = await state();

  await page.evaluate(() => {
    placing = 'enemy:59';
    renderAddList();
  });

  const trooperBox = await page.locator('#addPathPick input').count();

  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    placing = null;
    renderAddList();
  });

  const added = onPath.ties.slice(before.ties.length);
  const last = onNew.ties.at(-1);

  assert.deepEqual(added, [pathName, pathName], 'both TIEs fly the chosen path');
  assert.ok(onNew.paths.length === before.paths.length + 1 && last && !before.paths.includes(last) && onNew.paths.includes(last), `a new path ${last} for the third`);
  assert.equal(trooperBox, 0, 'no path box for a stormtrooper');

  // The placed TIE's Path box: typing the other path's name and Enter puts it on that path.
  const other = before.paths[1];

  await page.evaluate(async (n) => {
    const dv = await rom.read(selected + '/dat');
    const tie = parseDAT(dv).items.filter((x) => x.type === 0 && x.sub === 0x0C).at(-1);

    await reselect(0, tie.index);
  }, other);
  await settle(page);

  const own = page.locator('#editPanel .shotRow .searchPick input').first();

  await own.click();
  await own.fill(other);
  await own.press('Enter');
  await settle(page);

  const after = await state();

  await page.evaluate(() => {
    hiddenTypes.clear();
    applyMarkerVisibility(root.getObjectByName('markers'));
    setEditMode(null);
  });

  assert.equal(after.ties.at(-1), other, 'the placed TIE moved onto the path typed into its own box');
});

// The flying height by the cursor goes when the cursor leaves the view for the path box, instead of staying on top of its list.
await check('fly_height_leaves_with_cursor', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
    placing = 'enemy:12';
    renderAddList();
  });

  await page.waitForTimeout(500);

  const view = await page.locator('#view').boundingBox();
  const shown = () => page.evaluate(() => !$('flyHeight').hidden);

  await page.mouse.move(view.x + view.width / 2, view.y + view.height * 0.4);
  await page.waitForTimeout(100);

  const over = await shown();

  await page.locator('#addPathPick input').hover();
  await page.waitForTimeout(100);

  const off = await shown();

  await page.evaluate(() => {
    placing = null;
    renderAddList();
    setEditMode(null);
  });

  assert.ok(over, 'the height shows over the view');
  assert.ok(!off, 'and goes once the cursor is on the path box');
});

// A flyer placed with a plain click (no drag to turn it) gets a new path leaving the way the unit faced while placing.
await check('new_path_follows_unit_facing', async () => {
  const got = await page.evaluate(async () => {
    await addEnemy(0x0C, controls.target.toArray(), null, null, true);

    const dv = await rom.read(selected + '/dat');
    const items = parseDAT(dv).items;
    const tie = items.filter((x) => x.type === 0 && x.sub === 0x0C).at(-1);
    const p = items.find((x) => x.type === 3 && x.name === npcPathGet(dv, tie)).points;
    const yaw = THREE.MathUtils.degToRad(tie.rot[1]);
    const d = [p[2][0] - p[1][0], p[2][2] - p[1][2]];

    return (d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw)) / Math.hypot(...d);
  });

  assert.ok(got > 0.99, `the path leaves along the unit's facing (cos ${got})`);
});

// A placed TIE bomber's new path counts as its own (the bomber keeps the path name at its path pointer, not right after its own name).
await check('placed_unit_path_assigned', async () => {
  const got = await page.evaluate(async () => {
    await addEnemy(0x13, controls.target.toArray(), null, null, true);

    const dv = await rom.read(selected + '/dat');
    const bomber = parseDAT(dv).items.filter((x) => x.type === 0 && x.sub === 0x13).at(-1);
    const path = root.getObjectByName('markers').children.map((m) => m.userData.item).find((x) => x?.type === 3 && x.name === npcPathGet(dv, bomber));

    return { name: bomber.name, users: path?.users ?? [] };
  });

  assert.ok(got.users.includes(got.name), `the path lists ${got.name} as its user (${got.users})`);
});

// A path point handle changes colour under the cursor, so it reads as something to drag.
await check('path_point_hover', async () => {
  const at = await page.evaluate(() => {
    $('editTab').click();
    setEditMode('paths');
    select(editObjects().find(([, x]) => isFlightPath(x) && x.name === 'Spline_TIE_Bomber_01')[0]);

    const p = corners[1].getWorldPosition(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();

    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height, color: corners[1].material.color.getHex() };
  });

  const color = () => page.evaluate(() => corners[1].material.color.getHex());
  const tipShown = () => page.evaluate(() => !$('tip').hidden);

  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(100);

  const over = await color();
  const tip = await tipShown();

  await page.mouse.move(at.x + 200, at.y + 200);
  await page.waitForTimeout(100);

  const away = await color();

  await page.evaluate(() => setEditMode(null));

  assert.notEqual(over, at.color, 'the hovered handle changes colour');
  assert.equal(away, at.color, 'it goes back once the cursor leaves');
  assert.ok(!tip, 'no path tooltip covers the handle');
});

// Shift + drag boxes a selection: every unit whose middle is in the box is selected, the box goes away and the view does not turn.
await check('box_select', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
    select(null);
  });

  const view = await page.locator('#view').boundingBox();
  const rect = [view.x + view.width * 0.47, view.y + view.height * 0.1, view.x + view.width * 0.99, view.y + view.height * 0.99];
  const want = await page.evaluate((r) => marqueeHits(...r).length, rect);
  const eye = () => page.evaluate(() => camera.position.toArray().map((v) => +v.toFixed(3)));
  const before = await eye();

  assert.ok(want >= 2, `only ${want} units in the box`);
  await page.keyboard.down('Shift');
  await page.mouse.move(rect[0], rect[1]);
  await page.mouse.down();
  await page.mouse.move(rect[2], rect[3], { steps: 6 });

  const drawn = await page.evaluate(() => !!document.getElementById('marquee'));

  await page.mouse.up();
  await page.keyboard.up('Shift');

  const got = await page.evaluate(() => ({ picked: group?.members.length ?? 0, box: !!document.getElementById('marquee') }));

  assert.deepEqual([drawn, got, await eye()], [true, { picked: want, box: false }, before]);
  await page.evaluate(() => select(null));
});

// Multi-select: a double-click on a unit on a path takes its whole route; Global rotation turns a group about its centre (a path's points
// with it), Local turns each member in place. Every edit is undone.
await check('group_select_rotate', async () => {
  const got = await page.evaluate(async () => {
    $('editTab').click();
    setEditMode('objects');

    const unit = editObjects().find(([o]) => o.userData.placedItem && o.userData.path)[0];
    const dv = await rom.read(selected + '/dat');
    const items = parseDAT(dv).items;
    const route = [...splineRoute(dv, items, items.find((x) => x.type === 3 && x.index === unit.userData.path.index)).pieces].map((p) => p.index).sort((a, b) => a - b);
    const shown = route.filter((i) => visibleMarkers().some((m) => m.userData.item?.type === 3 && m.userData.item.index === i));

    select(unit);
    lastEditClick = [10, 10, performance.now()];
    editClick({ clientX: 10, clientY: 10, shiftKey: false });
    await new Promise((r) => setTimeout(r, 300));

    const picked = group?.members.filter((m) => m.it.type === 3).map((m) => m.it.index).sort((a, b) => a - b) ?? [];
    const hasUnit = !!group?.members.some((m) => m.o === unit);
    const markers = root.getObjectByName('markers');

    // With the markers filtered out, the route's paths are left out and only the unit stays selected.
    markers.visible = false;
    select(unit);
    lastEditClick = [10, 10, performance.now()];
    editClick({ clientX: 10, clientY: 10, shiftKey: false });
    await new Promise((r) => setTimeout(r, 300));

    const filtered = !group && sel?.o === unit;

    markers.visible = true;

    // Two placed objects and the unit's first path, turned 90 degrees about Y.
    const pair = editObjects().filter(([o, x]) => o.userData.placedItem && !o.userData.path && x.rot).slice(0, 2).map(([o]) => o);
    const path = editObjects().find(([, x]) => x.type === 3 && x.index === shown[0] && !x.pathEvent)[0];

    const turn = async (space) => {
      setEditSpace(space);
      setTool('rotate');
      gizmo.mode = 'rotate';
      editProxy.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      groupChange();
      await commitGroup();
    };

    selectGroup([...pair, path]);

    const pivot = group.pivot.clone();
    const before = group.members.map((m) => ({ pos: m.it.pos.slice(), rot: m.it.rot?.slice(), points: m.it.points?.map((p) => p.slice()) }));
    const steps = history.at;

    await turn('world');

    const now = parseDAT(await rom.read(selected + '/dat')).items;
    const find = (m) => now.find((x) => x.type === m.it.type && x.index === m.it.index && !x.pathEvent);

    const globalOk = group.members.map((m, i) => {
      const was = new THREE.Vector3(...before[i].pos).sub(pivot);
      const is = new THREE.Vector3(...find(m).pos).sub(pivot);
      const want = was.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);

      return is.distanceTo(want) < 0.01;
    });

    const p0 = find(group.members[2]).points;
    const legKept = Math.abs(new THREE.Vector3(...p0[1]).distanceTo(new THREE.Vector3(...p0[2])) - new THREE.Vector3(...before[2].points[1]).distanceTo(new THREE.Vector3(...before[2].points[2]))) < 0.01;

    // Local: the two objects keep their positions and turn.
    selectGroup(group.members.slice(0, 2).map((m) => m.o));

    const mid = group.members.map((m) => ({ pos: m.it.pos.slice(), rot: m.it.rot.slice() }));

    await turn('local');

    const after = parseDAT(await rom.read(selected + '/dat')).items;

    const localOk = group.members.map((m, i) => {
      const x = after.find((y) => y.type === m.it.type && y.index === m.it.index);

      return x.pos.every((v, a) => Math.abs(v - mid[i].pos[a]) < 0.01) && x.rot.some((v, a) => Math.abs(v - mid[i].rot[a]) > 1);
    });

    while (history.at > steps)
      await undoEdit();

    setEditSpace('world');
    setEditMode(null);

    return { route: shown, picked, hasUnit, filtered, globalOk, legKept, localOk };
  });

  assert.deepEqual(got.picked, got.route, 'the double-click selects every shown path of the route');
  assert.ok(got.hasUnit, 'and the unit itself');
  assert.ok(got.filtered, 'paths the marker filter hides are left out');
  assert.deepEqual(got.globalOk, [true, true, true], 'Global turns each member about the group centre');
  assert.ok(got.legKept, 'a path keeps its shape as it turns');
  assert.deepEqual(got.localOk, [true, true], 'Local turns each object in place');
});

// A group frames as a whole, and duplicates and deletes as one undo step each.
await check('group_duplicate_delete', async () => {
  const got = await page.evaluate(async () => {
    $('editTab').click();
    setEditMode('objects');

    const count = async () => parseDAT(await rom.read(selected + '/dat')).items.length;
    const start = await count();
    const dv = await rom.read(selected + '/dat');

    // Two objects the mission's script doesn't name and with no path of their own, so deleting them asks nothing and takes nothing with them.
    // Records are read from the DAT by type and index, as an earlier field edit may leave the scene's offsets behind.
    const items = parseDAT(dv).items;
    const rec = (x) => items.find((y) => y.type === x.type && y.index === x.index && !y.pathEvent);
    const free = (o, x) => o.userData.placedItem && !o.userData.path && !(x.name && nameUses(romBytes.subarray(0, BLOB_START), x.name, 0, 0)) && !(x.type === 0 && npcPathGet(dv, rec(x)));
    const two = editObjects().filter(([o, x]) => free(o, x)).slice(0, 2).map(([, x]) => [x.type, x.index]);
    const pick = () => two.map(([t, i]) => editObjects().find(([o, x]) => o.userData.placedItem && x.type === t && x.index === i)[0]);

    selectGroup(pick());

    const box = group.members.reduce((b, m) => b.expandByObject(m.o), new THREE.Box3());
    const framed = focusSelected() && controls.target.distanceTo(box.getCenter(new THREE.Vector3())) < 0.01;
    const steps = history.at;

    await duplicateGroup();

    const duplicated = (await count()) - start;
    const dupSteps = history.at - steps;
    const copiesSelected = group?.members.length === 2 && group.members.every((m) => !pick().includes(m.o));

    await undoEdit();

    const dupUndone = (await count()) === start;

    // A unit and its path copy as a pair: the copied unit flies the copied path, which has a name of its own.
    const unit = editObjects().find(([o]) => o.userData.placedItem && o.userData.path);
    const path = editObjects().find(([, x]) => x.type === 3 && x.index === unit[0].userData.path.index && !x.pathEvent);

    selectGroup([unit[0], path[0]]);
    await duplicateGroup();

    const after = parseDAT(await rom.read(selected + '/dat')).items;
    const copyUnit = group.members.find((m) => m.it.type === 0)?.it;
    const copyPath = group.members.find((m) => m.it.type === 3)?.it;
    const flown = copyUnit && npcPathGet(await rom.read(selected + '/dat'), after.find((x) => x.type === 0 && x.index === copyUnit.index));
    const pairOk = !!copyPath && copyPath.name !== path[1].name && flown === copyPath.name;

    await undoEdit();

    const pairUndone = (await count()) === start;

    selectGroup(pick());
    await deleteGroup();

    const deleted = start - (await count());
    const delSteps = history.at - steps;

    await undoEdit();

    const delUndone = (await count()) === start;

    setEditMode(null);

    return { framed, duplicated, dupSteps, dupUndone, copiesSelected, pairOk, pairUndone, deleted, delSteps, delUndone };
  });

  assert.ok(got.framed, 'F frames the group');
  assert.deepEqual([got.duplicated, got.dupSteps, got.dupUndone], [2, 1, true], 'Ctrl+D copies each member in one undo step');
  assert.ok(got.copiesSelected, 'and selects the copies');
  assert.ok(got.pairOk && got.pairUndone, 'a copied unit flies the copy of its path');
  assert.deepEqual([got.deleted, got.delSteps, got.delUndone], [2, 1, true], 'Delete removes each member in one undo step');
});

// Ctrl+D while the scene still rebuilds after an edit that grew a unit's record (which moves the paths after it) copies the path itself, not bytes at its old offset.
await check('duplicate_after_record_moves', async () => {
  const got = await page.evaluate(async () => {
    const dat = selected + '/dat';
    const dv = await rom.read(dat);
    const a = parseDAT(dv).items.find((x) => x.type === 0 && npcPathGet(dv, x));
    const body = (d, x) => u8(d).slice(x.offset + 0x28, x.offset + d.getUint32(x.offset + 8)).join();

    await editAsset(dat, (bytes) => npcSetPath(bytes, a, npcPathGet(dv, a) + '_a_longer_path_name_x'), 'grow');

    const grown = parseDAT(await rom.read(dat)).items;
    const [, b] = editObjects().find(([, x]) => x.type === 3 && !x.pathEvent && grown.find((y) => y.type === 3 && y.index === x.index)?.offset !== x.offset) ?? [];

    if (!b)
      return { moved: false };

    const want = body(dv, b);

    await addItem(b, [b.pos[0] + 4, b.pos[1], b.pos[2]]);

    const now = await rom.read(dat);
    const copy = parseDAT(now).items.filter((x) => x.type === 3).at(-1);
    const same = body(now, copy) === want;

    await undoEdit();
    await undoEdit();

    return { moved: true, same, restored: u8(await rom.read(dat)).join() === u8(dv).join() };
  });

  assert.ok(got.moved, 'the edit moved a path\'s record');
  assert.ok(got.same, 'the copy has the path\'s own record');
  assert.ok(got.restored, 'undone');
});

// Ctrl+D on a path event puts a copy with the same values a little further along the same path, and selects it.
await check('duplicate_path_event', async () => {
  const got = await page.evaluate(async () => {
    const dat = selected + '/dat';
    const dv = await rom.read(dat);
    const [o, ev] = editObjects().find(([, x]) => x.pathEvent);
    const body = (d, x) => u8(d).slice(x.offset + 0x10, x.offset + d.getUint32(x.offset + 8)).join();
    const on = (items, i) => items.find((x) => x.type === 3 && x.events?.some((e) => e.trigger === i));

    setEditMode('paths');
    select(o);

    const enabled = !$('btnDup').disabled;

    editKey(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', ctrlKey: true }));

    for (let n = 0; n < 100 && !(sel?.it.pathEvent && sel.it.index !== ev.index); n++)
      await new Promise((r) => setTimeout(r, 50));

    const now = await rom.read(dat);
    const items = parseDAT(now).items;
    const copy = items.filter((x) => x.type === 7).at(-1);
    const path = on(items, copy.index);
    const at = (i) => path.events.find((e) => e.trigger === i).at;

    const res = {
      enabled,
      same: body(now, copy) === body(dv, parseDAT(dv).items.find((x) => x.type === 7 && x.index === ev.index)),
      samePath: path?.index === on(parseDAT(dv).items, ev.index).index,
      moved: Math.abs(at(copy.index) - at(ev.index)) > 0.01,
      selected: sel?.it.type === 7 && sel.it.index === copy.index
    };

    await undoEdit();
    res.restored = u8(await rom.read(dat)).join() === u8(dv).join();

    return res;
  });

  assert.ok(got.enabled, 'duplicate is on offer for a path event');
  assert.ok(got.same, 'the copy keeps the event\'s values');
  assert.ok(got.samePath, 'the copy is on the same path');
  assert.ok(got.moved, 'the copy sits further along');
  assert.ok(got.selected, 'the copy is selected');
  assert.ok(got.restored, 'undone');
});

// Ctrl+C on a path event, then Ctrl+V on another path, adds a copy half way along that path.
await check('paste_path_event', async () => {
  const got = await page.evaluate(async () => {
    const dat = selected + '/dat';
    const dv = await rom.read(dat);
    const [o, ev] = editObjects().find(([, x]) => x.pathEvent);
    const own = parseDAT(dv).items.find((x) => x.type === 3 && x.events?.some((e) => e.trigger === ev.index));
    const [p, other] = editObjects().find(([, x]) => isFlightPath(x) && !x.pathEvent && x.index !== own.index);
    const body = (d, x) => u8(d).slice(x.offset + 0x10, x.offset + d.getUint32(x.offset + 8)).join();
    const key = (code) => editKey(new KeyboardEvent('keydown', { code, ctrlKey: true }));

    setEditMode('paths');
    select(o);
    key('KeyC');

    for (let n = 0; n < 100 && !pathEventClip; n++)
      await new Promise((r) => setTimeout(r, 50));

    select(p);
    key('KeyV');

    for (let n = 0; n < 100 && !sel?.it.pathEvent; n++)
      await new Promise((r) => setTimeout(r, 50));

    const now = await rom.read(dat);
    const items = parseDAT(now).items;
    const copy = items.filter((x) => x.type === 7).at(-1);
    const path = items.find((x) => x.type === 3 && x.index === other.index);

    const res = {
      same: body(now, copy) === body(dv, parseDAT(dv).items.find((x) => x.type === 7 && x.index === ev.index)),
      half: path.events?.find((e) => e.trigger === copy.index)?.at === 0.5,
      selected: sel?.it.index === copy.index
    };

    await undoEdit();
    res.restored = u8(await rom.read(dat)).join() === u8(dv).join();

    return res;
  });

  assert.ok(got.same, 'the paste keeps the event\'s values');
  assert.ok(got.half, 'the paste sits half way along the other path');
  assert.ok(got.selected, 'the paste is selected');
  assert.ok(got.restored, 'undone');
});

// Route editor helpers: select a flight path in Events mode and wait for its route, a handle's screen point, a path's points.
const chooseRoute = async (name) => {
  await page.evaluate((name) => {
    $('editTab').click();
    setEditMode('paths');
    select(editObjects().find(([, x]) => isFlightPath(x) && x.name === name)[0]);
  }, name);
  await page.waitForFunction(() => root.getObjectByName('route'), null, { timeout: 5000 });

  return page.evaluate(() => root.getObjectByName('route').userData);
};

const handleAt = (k) => page.evaluate((k) => {
  const o = k === '+' ? corners.find((c) => c.userData.extend !== undefined) : corners.find((c) => c.userData.pathPoint === k);
  const p = o.getWorldPosition(new THREE.Vector3()).project(camera);
  const r = canvas.getBoundingClientRect();

  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
}, k);

const pathPoints = (name) => page.evaluate(async (name) => parseDAT(await rom.read(selected + '/dat')).items.find((x) => x.type === 3 && x.name === name)?.points, name);

// Linked pieces read as one route: the A-wings' start and its arms on The Search for the Nonnah, all 9 WEDGE pieces (9 joins, the loop back
// included, no unsafe end) on Ambush at Mos Eisley.
await check('route_view', async () => {
  const awing = await chooseRoute('Spline_AWing01_Start');

  assert.ok(['Spline_AWing01_01', 'Spline_AWing01_02', 'Spline_AWing01_03'].every((n) => awing.pieces.includes(n)), awing.pieces.join());

  await open('level', 'data/level/lv_0');
  await settle(page);

  const wedge = await chooseRoute('WEDGE_Spline_04');

  assert.deepEqual([wedge.pieces.filter((n) => n.startsWith('WEDGE_Spline_0')).length, wedge.pieces.length, wedge.arrows, wedge.ends], [9, 9, 9, []]);
});

// Dragging the Position X field up 20 pixels moves the path 2 units along X, saved as one undo step on release.
await check('position_drag', async () => {
  await chooseRoute('WEDGE_Spline_03');

  const before = await pathPoints('WEDGE_Spline_03');
  const box = await page.locator('#selFields input.dragNumber').first().boundingBox();

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 20, { steps: 5 });
  await page.mouse.up();
  await settle(page);

  const after = await pathPoints('WEDGE_Spline_03');

  assert.ok(Math.abs(after[0][0] - before[0][0] - 2) < 0.01 && after[0][1] === before[0][1], `${before[0]} -> ${after[0]}`);
  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.deepEqual(await pathPoints('WEDGE_Spline_03'), before, 'one undo puts it back');
});

// The Markers panel's find field lists objects by name; a click selects one in its edit mode.
await check('legend_find', async () => {
  const view = await page.evaluate(() => [camera.position.toArray(), controls.target.toArray()]);

  await page.fill('#legendFind', 'wedge_spline_0');

  const rows = await page.$$eval('#legendFound button', (b) => b.map((x) => x.children[1].textContent));

  assert.ok(rows.length >= 9 && rows.every((n) => n.toLowerCase().includes('wedge_spline_0')), rows.join());
  await page.click('#legendFound button');
  assert.deepEqual(await page.evaluate(() => [editMode, sel?.it.name]), ['paths', rows[0]]);

  // Toggling the found path's kind off in the legend drops it from the list; back on brings it back.
  const listed = () => page.$$eval('#legendFound button', (b) => b.map((x) => x.children[1].textContent));
  const toggle = (on) => page.evaluate((on) => {
    const k = legendKindOf(String(markerKind(sel.it)));

    if (on)
      hiddenTypes.delete(k);
    else
      hiddenTypes.add(k);

    applyMarkerVisibility(root.getObjectByName('markers'));
  }, on);

  await toggle(false);
  assert.ok(!(await listed()).includes(rows[0]), 'a hidden kind is not listed');
  await toggle(true);
  assert.ok((await listed()).includes(rows[0]), 'shown again, it is listed again');
  await page.fill('#legendFind', '');
  assert.equal(await page.$eval('#legendFound', (e) => e.hidden), true, 'an empty field hides the list');
  await page.evaluate(([p, t]) => {
    setEditMode(null);
    camera.position.fromArray(p);
    controls.target.fromArray(t);
    controls.update();
  }, view);
});

// The selected piece draws in the point color, and a click on another piece of the route selects it.
await check('route_pick_piece', async () => {
  await chooseRoute('WEDGE_Spline_03');

  const at = await page.evaluate(() => {
    const lines = routeViz.children.filter((c) => c.userData.piece !== undefined);

    // The other piece whose middle lies farthest from the selected one, so nothing else is under the cursor there.
    const mid = (c) => new THREE.Vector3().fromBufferAttribute(c.geometry.attributes.position, c.geometry.attributes.position.count >> 1);
    const mine = lines.find((c) => c.userData.piece === sel.it.index).geometry.attributes.position;
    const gap = (c) => Math.min(...Array.from({ length: mine.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(mine, i).distanceTo(mid(c))));
    const other = lines.filter((c) => c.userData.piece !== sel.it.index).sort((x, y) => gap(y) - gap(x))[0];
    const a = other.geometry.attributes.position;
    const p = new THREE.Vector3().fromBufferAttribute(a, a.count >> 1).applyMatrix4(other.matrixWorld).project(camera);
    const r = canvas.getBoundingClientRect();

    return {
      colors: lines.map((c) => [c.userData.piece === sel.it.index, c.material.color.getHex()]),
      want: other.userData.piece,
      x: r.left + ((p.x + 1) / 2) * r.width,
      y: r.top + ((1 - p.y) / 2) * r.height
    };
  });

  assert.ok(at.colors.every(([mine, hex]) => (mine ? hex === 0x4ac0e8 : hex !== 0x4ac0e8)), JSON.stringify(at.colors));

  // A link arrow keeps its size on screen, and hovering one away from the selected piece's handles names the link.
  const arrow = await page.evaluate(() => {
    const r = canvas.getBoundingClientRect();

    const screen = (x) => {
      const p = x.cone.localToWorld(new THREE.Vector3(0, -0.5, 0)).project(camera);

      return { clientX: r.left + ((p.x + 1) / 2) * r.width, clientY: r.top + ((1 - p.y) / 2) * r.height };
    };

    // A point handle over an arrowhead takes the hover, so the check hovers one in view with no handle on it.
    const a = routeArrows.find((x) => pick(screen(x), routeArrows) && !pick(screen(x), corners));
    const { clientX, clientY } = screen(a);

    return {
      scale: a.scale.x / camera.position.distanceTo(a.getWorldPosition(new THREE.Vector3())),
      link: a.userData.link,
      x: clientX,
      y: clientY
    };
  });

  assert.ok(Math.abs(arrow.scale - 0.012) < 1e-4, `arrow scale per unit of distance ${arrow.scale}`);
  await page.mouse.move(arrow.x, arrow.y);
  await page.waitForTimeout(100);
  assert.equal(await page.$eval('#tip', (t) => !t.hidden && t.textContent), arrow.link, 'hovering the arrow names its link');

  // Hovering another path in Paths mode lights its line, with no box.
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(100);

  assert.deepEqual(await page.evaluate(() => [hoverLine?.material === pathHoverMat, hoverBox.visible]), [true, false], 'the hovered path lights its line');
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => sel?.it.index), at.want, 'the clicked piece is selected');

  // Paths mode picks only paths and path events, Events mode none of them, and a click on a unit in Paths mode stays in Paths mode.
  const kinds = await page.evaluate(() => {
    const path = (o) => o.userData.item?.type === 3 || !!o.userData.item?.pathEvent;

    return [editTargetsFor('paths').length > 0 && editTargetsFor('paths').every(path), editTargetsFor('events').some(path)];
  });

  assert.deepEqual(kinds, [true, false], 'Paths mode picks only paths and path events');

  const unit = await page.evaluate(() => {
    const r = canvas.getBoundingClientRect();

    const o = root.children.find((c) => {
      const p = c.userData.placedItem && c.visible && c.getWorldPosition(new THREE.Vector3()).project(camera);

      return p && Math.abs(p.x) < 0.8 && Math.abs(p.y) < 0.8 && p.z < 1;
    });

    const p = o.getWorldPosition(new THREE.Vector3()).project(camera);

    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  });

  await page.mouse.click(unit.x, unit.y);
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => [
    editMode,
    !sel || sel.it.type === 3 || !!sel.it.pathEvent
  ]), ['paths', true], 'a click on a unit in Paths mode selects no unit');
});

// Dragging WEDGE_Spline_03's last travel point drags WEDGE_Spline_04's start (and its outer point) along; one undo puts both back.
await check('route_glue', async () => {
  await chooseRoute('WEDGE_Spline_03');

  const [a0, b0] = [await pathPoints('WEDGE_Spline_03'), await pathPoints('WEDGE_Spline_04')];
  const k = a0.length - 2;
  const at = await handleAt(k);

  await page.mouse.move(at.x, at.y);
  await page.mouse.down();

  const lines = () => page.evaluate(() => [
    sel.o.children.find((c) => c.isLine),
    routeViz.children.find((c) => c.userData.piece === sel.it.index)
  ].map((l) => [...l.geometry.attributes.position.array]));

  const lines0 = await lines();

  await page.mouse.move(at.x + 30, at.y + 10, { steps: 6 });

  const lines1 = await lines();

  assert.ok(lines0.every((l, i) => l.some((v, j) => Math.abs(v - lines1[i][j]) > 0.1)), 'the path and route lines follow during the drag');
  await page.mouse.up();
  await settle(page);

  const [a1, b1] = [await pathPoints('WEDGE_Spline_03'), await pathPoints('WEDGE_Spline_04')];
  const d = a1[k].map((v, i) => v - a0[k][i]);
  const off = (p, q) => Math.hypot(...p.map((v, i) => v - q[i] - d[i]));

  assert.ok(Math.hypot(...d) > 0.5 && off(b1[1], b0[1]) < 0.05 && off(b1[0], b0[0]) < 0.05, 'the next piece start followed');

  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.deepEqual([await pathPoints('WEDGE_Spline_03'), await pathPoints('WEDGE_Spline_04')], [a0, b0], 'one undo puts both back');
});

// A placed TIE's new path ends in an attack (grey end); its + appends <name>_02, linked, starting at the old end, with the attack moved on to
// it. Undo removes it. With its attack turned off the path's end shows amber.
await check('route_extend', async () => {
  await page.evaluate(() => setEditMode('objects'));

  const name = await page.evaluate(async () => {
    await addEnemy(12, [0, -6, 0], null, null, true);

    const dv = await rom.read(selected + '/dat');

    return npcPathGet(dv, parseDAT(dv).items.filter((x) => x.type === 0 && x.sub === 12).at(-1));
  });

  assert.deepEqual((await chooseRoute(name)).ends, [{ name, events: true }]);

  await page.evaluate(() => focusSelected());
  await settle(page);

  const plus = await handleAt('+');

  await page.mouse.click(plus.x, plus.y);
  await settle(page);

  const r = await page.evaluate(async (name) => {
    const dv = await rom.read(selected + '/dat');
    const items = parseDAT(dv).items;
    const first = items.find((x) => x.type === 3 && x.name === name);
    const next = items.find((x) => x.type === 3 && x.name === name + '_02');

    return {
      link: PATH_LINK_FIELDS.slice(0, 7).flatMap((f) => nameListGet(dv, first, f)),
      attacks: [splineAttackEnd(u8(dv), first), next && splineAttackEnd(u8(dv), next)],
      joined: next && Math.hypot(...first.points.at(-2).map((v, i) => v - next.points[1][i])),
      selected: sel?.it.name
    };
  }, name);

  assert.deepEqual([r.link, r.attacks, r.selected], [[name + '_02'], [false, true], name + '_02']);
  assert.ok(r.joined < 0.01, 'the new piece starts at the old end');

  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.equal(await pathPoints(name + '_02'), undefined, 'undo removes it');

  await page.evaluate(async (name) => {
    const it = parseDAT(await rom.read(selected + '/dat')).items.find((x) => x.type === 3 && x.name === name);

    await editItem(it, (b) => splineSetAttackEnd(b, it, false), 'No attack');
  }, name);

  assert.deepEqual((await chooseRoute(name)).ends, [{ name, events: false }], 'amber: nothing sends the craft off');
  await page.evaluate(() => setEditMode(null));
});

// WEDGE_Spline_02 (Ambush at Mos Eisley) waits for a flag, then flies on: its Then box shows that choice and the loop it waits in, its arrow
// says when, and a choice added with the add button comes in last as an always one, which ends the list (no Loop line). Undo puts it back.
await check('path_then_box', async () => {
  await chooseRoute('WEDGE_Spline_02');
  await page.waitForFunction(() => document.querySelector('.thenRow'), null, { timeout: 5000 });

  const before = await page.evaluate(() => {
    const row = document.querySelector('.thenRow');
    const link = routeArrows.map((a) => a.userData.link).find((t) => t.startsWith('WEDGE_Spline_02 →'));

    return {
      rows: document.querySelectorAll('.thenRow').length,
      kind: row.querySelector('select').selectedOptions[0].text,
      path: [...row.querySelectorAll('select')].at(-1).value,
      link,
      loop: document.querySelector('.thenBox input[type=checkbox]')?.checked,
      note: document.querySelector('.thenNote')?.textContent ?? '',
      chain: document.querySelector('.thenNote')?.title ?? ''
    };
  });

  assert.deepEqual([before.rows, before.kind, before.path, before.loop], [1, 'If', 'WEDGE_Spline_03', true], JSON.stringify(before));
  assert.match(before.link, /WEDGE_Spline_03: when .* is on/);
  assert.equal(before.note, 'Part of a loop through 9 paths');
  assert.match(before.chain, /: WEDGE_Spline_02 → WEDGE_Spline_03 .*→ WEDGE_Spline_02$/);

  // The row's pick button, then a click on another piece of the route: that path goes in the row and the selection stays.
  // The point clicked is the one on the canvas farthest from the selected piece, on a piece the row does not name yet.
  const far = await page.evaluate(() => {
    const lines = routeViz.children.filter((c) => c.userData.piece !== undefined);
    const nameOf = (c) => editObjects().find(([, x]) => x.type === 3 && x.index === c.userData.piece && !x.pathEvent)[1].name;
    const at = (c, i) => new THREE.Vector3().fromBufferAttribute(c.geometry.attributes.position, i).applyMatrix4(c.matrixWorld);
    const own = lines.find((c) => c.userData.piece === sel.it.index);
    const mine = Array.from({ length: own.geometry.attributes.position.count }, (_, i) => at(own, i));
    const r = canvas.getBoundingClientRect();
    const spots = [];

    for (const c of lines.filter((c) => c !== own && nameOf(c) !== 'WEDGE_Spline_03'))
    {
      for (let i = 0; i < c.geometry.attributes.position.count; i++)
      {
        const w = at(c, i);
        const p = w.clone().project(camera);
        const x = r.left + ((p.x + 1) / 2) * r.width;
        const y = r.top + ((1 - p.y) / 2) * r.height;

        if (p.z < 1 && document.elementFromPoint(x, y) === canvas)
          spots.push({ name: nameOf(c), x, y, gap: Math.min(...mine.map((m) => m.distanceTo(w))) });
      }
    }

    return spots.sort((a, b) => b.gap - a.gap)[0];
  });

  assert.ok(far, 'no other piece of the route is on screen');
  await page.locator('.thenRow button[title^="Pick the path"]').click();
  await page.mouse.click(far.x, far.y);
  await page.waitForFunction((n) => [...document.querySelectorAll('.thenRow select')].at(-1)?.value === n, far.name, { timeout: 5000 });
  assert.equal(await page.evaluate(() => sel.it.name), 'WEDGE_Spline_02', 'the pick keeps the selection');
  await page.evaluate(() => undoEdit());
  await page.waitForFunction(() => [...document.querySelectorAll('.thenRow select')].at(-1)?.value === 'WEDGE_Spline_03', null, { timeout: 5000 });

  // The add button puts the new choice in at once, its path still to pick (flagged until it is), and no control of a row is cut off.
  await page.click('.thenHead button');
  await page.waitForFunction(() => document.querySelectorAll('.thenRow').length === 2, null, { timeout: 5000 });

  const fresh = await page.evaluate(() => ({
    bad: document.querySelectorAll('.thenRow')[1].classList.contains('bad'),
    cut: [...document.querySelectorAll('.thenRow select')].filter((s) => s.offsetWidth < 60).length
  }));

  assert.deepEqual(fresh, { bad: true, cut: 0 });
  await page.locator('.thenRow').nth(1).locator('select').last().selectOption('WEDGE_Spline_05');
  await page.waitForFunction(() => !document.querySelector('.thenRow.bad'), null, { timeout: 5000 });

  const after = await page.evaluate(async () => {
    const dv = await rom.read(selected + '/dat');
    const t = pathThenGet(dv, parseDAT(dv).items.find((x) => x.name === 'WEDGE_Spline_02'));

    return {
      rows: t.rows.map((r) => [PATH_THEN_WORD[r.kind], r.names[0]]),
      otherwise: t.otherwise,
      loopLine: !!document.querySelector('.thenBox input[type=checkbox]')
    };
  });

  assert.deepEqual(after, { rows: [['flag', 'WEDGE_Spline_03'], ['go', 'WEDGE_Spline_05']], otherwise: null, loopLine: false });

  await page.evaluate(() => undoEdit());
  await page.evaluate(() => undoEdit());
  await page.waitForFunction(() => document.querySelectorAll('.thenRow').length === 1, null, { timeout: 5000 });
});

// A wingman's Craft box: Wedge flies an X-wing on Ambush at Mos Eisley, and picking the A-wing writes craft 2 to his record. Undo puts it back.
await check('wingman_craft', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('events');
    select(editObjects().find(([, x]) => x.type === 0 && x.sub === 0x27 && x.name === 'WEDGE')[0]);
  });

  const box = page.locator('#selFields select[title="The craft this wingman flies"]');

  const craft = () => page.evaluate(async () => {
    const dv = await rom.read(selected + '/dat');

    return wingmanCraftGet(dv, parseDAT(dv).items.find((x) => x.type === 0 && x.sub === 0x27 && x.name === 'WEDGE'));
  });

  await box.waitFor({ timeout: 5000 });
  assert.deepEqual([await box.inputValue(), await craft()], ['0', 0]);
  await box.selectOption({ label: 'A-wing' });
  await page.waitForFunction(() => sel?.it.name === 'WEDGE' && document.querySelector('#selFields select[title="The craft this wingman flies"]')?.value === '2', null, { timeout: 8000 });
  assert.equal(await craft(), 2);
  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.equal(await craft(), 0, 'undo');
  await page.evaluate(() => setEditMode(null));
});

// A new Fog object each frame made the renderer rebuild the logo's and craft's programs every frame (about 190 ms a frame).
await check('crawl_keeps_one_fog', async () => {
  const same = await page.evaluate(async () => {
    await showCrawl('data/level/lv_0');
    await new Promise(requestAnimationFrame);

    const fog = scene.fog;

    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);

    return !!fog && scene.fog === fog;
  });

  assert.ok(same, 'the crawl replaced scene.fog between frames');
});

// The lists' rows once squashed to a few pixels with no text once a list was taller than the menu.
await check('cutscene_audio_menu_rows', async () => {
  await open('cutscene', 'data/cuts/id0_intro');

  const heights = await page.evaluate(() => ['music', 'voice', 'sound'].map((tab) => {
    cutAudioTab = tab;
    cutAudioMenu(100, 100, 30);

    return Math.min(...[...document.querySelectorAll('#cutAudioMenu .cutAudioList button')].map((b) => b.offsetHeight));
  }));

  await page.keyboard.press('Escape');
  assert.ok(heights.every((h) => h >= 20), `shortest row per tab: ${heights}`);
});

// Battle above Taloraan has no ground to place on: a ground unit goes on the plane at the player start's height, a flyer the level's
// flying height above it, and Shift + move can take either under the plane.
await check('sky_level_placing', async () => {
  await open('level', 'data/level/lv_a');
  await settle(page);

  const got = await page.evaluate(async () => {
    $('editTab').click();
    setEditMode('objects');

    const start = editObjects().find(([, x]) => x.type === 0 && x.sub === 1)[1];
    const r = canvas.getBoundingClientRect();
    const at = { clientX: r.left + r.width * 0.7, clientY: r.top + r.height * 0.6, shiftKey: false };

    placing = 'enemy:59';
    cursorGround(at);
    await new Promise((ok) => setTimeout(ok, 1500));

    const ground = placePoint(at);

    placing = 'enemy:12';

    const air = placePoint(at);

    placePoint({ ...at, shiftKey: true });

    const under = placePoint({ ...at, clientY: at.clientY + 400, shiftKey: true });

    flyHeights.delete(selected);
    flyShift = null;
    placing = null;

    return { sky: flyLand.sky, start: start.pos[1], height: flyLand.height, ground: ground?.y, air: air?.y, under: under?.y };
  });

  assert.ok(got.sky && got.height > 0, JSON.stringify(got));
  assert.ok(Math.abs(got.ground - got.start) < 0.01, `a ground unit at ${got.ground}, the start at ${got.start}`);
  assert.ok(Math.abs(got.air - (got.start - got.height)) < 0.01, `a flyer at ${got.air}, expected ${got.start - got.height}`);
  assert.ok(got.under > got.start, `Shift + move down reaches under the plane: ${got.under}`);
  await page.evaluate(() => setEditMode(null));

  // The level always has its clouds, so the Sky settings show them on (and locked) with their wind and colour to change.
  await page.evaluate(() => openLookPanel('sky'));
  await page.waitForFunction(() => [...document.querySelectorAll('#lookPanel .lookHead')].some((h) => h.textContent.includes('Clouds')), null, { timeout: 5000 });

  const clouds = await page.evaluate(() => {
    const box = [...document.querySelectorAll('#lookPanel .lookHead')].find((h) => h.textContent.includes('Clouds')).querySelector('input');

    return { on: box.checked, locked: box.disabled, wind: $('lookPanel').textContent.includes('Wind speed') };
  });

  assert.deepEqual(clouds, { on: true, locked: true, wind: true });
  await page.evaluate(() => closeLookPanel());
});

// The Delete button on Barkhesh (it has paths nothing names): a unit the mission's script doesn't name, then such a path.
await open('level', 'data/level/lv_1');
await settle(page);
await check('level_delete', async () => {
  const gone = await page.evaluate(async () => {
    const free = (x) => x.name && !nameUses(romBytes.subarray(0, BLOB_START), x.name, 0, 0);
    const dv = await rom.read(selected + '/dat');
    const items = parseDAT(dv).items;
    const unit = items.find((x) => isUnit(x) && free(x));

    // A path no unit flies and nothing else in the level names (another path continuing into it would block the delete).
    const flown = new Set(items.filter((x) => x.type === 0).map((x) => {
      try {
        return npcPathGet(dv, x);
      } catch {
        return '';
      }
    }));

    const unnamed = (x) => !nameUses(u8(dv), x.name, x.offset, x.offset + dv.getUint32(x.offset + 8));
    const path = items.find((x) => x.type === 3 && free(x) && !flown.has(x.name) && unnamed(x));
    const out = [];

    $('editTab').click();

    for (const [x, mode] of [[unit, 'objects'], [path, 'paths']])
    {
      setEditMode(mode);
      await new Promise((ok) => setTimeout(ok, 500));
      selectNamed(x.name);
      await new Promise((ok) => setTimeout(ok, 500));
      $('btnDel').click();
      await new Promise((ok) => setTimeout(ok, 2000));
      out.push((await levelItems(selected)).some((y) => y.name === x.name) ? `${x.name} still there` : null);
    }

    setEditMode(null);

    return out.filter(Boolean);
  });

  assert.deepEqual(gone, [], [...gone, ...dialogs].join('; '));
}, 2000);

await check('model', () => open('model', 'data/imp_stuff/atst'), 100);
await check('cutscene', () => open('cutscene', 'data/cuts/id0_intro'), 100);

// The cutscene's songs are rendered by workers that each copy the sound bank.
await check('music_workers_are_let_go', async () => {
  for (let i = 0; i < 40 && page.workers().length; i++)
    await page.waitForTimeout(500);

  assert.equal(page.workers().length, 0, 'workers still running 20 s later');
});

// A level's cutscene fills below the sky's horizon with the level view's colour, not black; the fog distance's reset shows off 1x and puts it back.
// The view timeline draws the shot before a cutscene's first cut, as the edit timeline and playback have it.
await check('cutscene_lead_shot', async () => {
  await open('cutscene', 'data/cuts/id1_intro');
  await settle(page);

  // The view timeline (the edit one draws clips), with the first cut moved off frame 0 and then put back.
  const bands = await page.evaluate(() => {
    const first = cut.data.events.find((e) => e.type === 4 && e.frame === 0);
    const editing = cutEditing;

    cutEditing = false;
    first.frame = 100;
    buildCutTimeline(cut.data);

    const out = [...document.querySelectorAll('#cutTimeline .tlBand')].map((b) => [b.textContent, b.style.left]);

    first.frame = 0;
    cutEditing = editing;
    buildCutTimeline(cut.data);

    return out;
  });

  assert.deepEqual(bands.map(([t]) => t), ['Cam 0', 'Cam 0', 'Cam 1'], JSON.stringify(bands));
  assert.equal(parseFloat(bands[0][1]), 0, 'the lead shot starts at 0 s');
});

await check('cutscene_fill_and_fog_reset', async () => {
  const fill = await page.evaluate(() => [scene.background?.getHexString(), skyColor?.getHexString()]);

  assert.ok(fill[1] && fill[0] === fill[1], `background ${fill[0]}, fill ${fill[1]}`);

  const reset = await page.evaluate(async () => {
    const shown = () => !$('fogReset').hidden;
    const before = shown();

    $('optFogDist').value = 1.5;
    $('optFogDist').dispatchEvent(new Event('input'));

    const off = shown();

    $('fogReset').click();

    return [before, off, shown(), $('optFogDist').value];
  });

  assert.deepEqual(reset, [false, true, false, '1'], 'hidden at 1x, shown at 1.5x, back to 1 and hidden after a click');
});

// A right-click on an actor's Action row at 2 s, Effect, Fire explosion: one effect there naming that actor. Its clip's menu deletes it.
await check('cutscene_lane_menu', async () => {
  await open('cutscene', 'data/cuts/id0_intro');
  await settle(page);

  if (!(await page.evaluate(() => cutEditing)))
    await page.click('#cutEdit');

  const box = await page.locator('#cutTimeline .tlTrack').nth(2).boundingBox();
  const [F, actor, before] = await page.evaluate(() => [cut.file.frames, cut.actionRows[0], cut.file.events.filter((e) => e.type === 5).length]);

  const pick = async (label) => {
    await page.locator('#cutAddMenu button', { hasText: label }).first().click();
    await page.waitForTimeout(500);
  };

  // Every row of the menu says what it does on hover.
  const untitled = () => page.evaluate(() => [...document.querySelectorAll('#cutAddMenu button')].filter((b) => !b.title).map((b) => b.textContent));

  await page.mouse.click(box.x + (60 / F) * box.width, box.y + 4, { button: 'right' });
  assert.deepEqual(await untitled(), [], 'actor action rows without a tooltip');
  await pick('Effect');
  assert.deepEqual(await untitled(), [], 'effect rows without a tooltip');
  await pick('Fire explosion');

  const added = await page.evaluate(() => cut.file.events.filter((e) => e.type === 5 && e.frame === 60).map((e) => e.p));

  assert.deepEqual(added.map((p) => [p[0], p[2]]), [[actor, 0]], 'one fire explosion at frame 60 on the row\'s actor');

  const k = await page.evaluate(() => cut.clips.findIndex((c) => c.event?.type === 5 && c.event.frame === 60));
  const clip = await page.locator(`#cutTimeline .tlClip[data-clip="${k}"]`).boundingBox();

  await page.mouse.click(clip.x + clip.width / 2, clip.y + clip.height / 2, { button: 'right' });
  assert.deepEqual(await untitled(), [], 'clip rows without a tooltip');
  await pick('Delete');
  assert.equal(await page.evaluate(() => cut.file.events.filter((e) => e.type === 5).length), before, 'deleted from its menu');

  // A draw range event is one marker at its frame, not a bar whose end is the next one's start.
  const ranges = await page.evaluate(() => cut.clips.filter((c) => c.event?.type === 17).map((c) => c.end - c.start));

  assert.ok(ranges.length && ranges.every((n) => n === 0), `draw range clip lengths: ${ranges}`);

  // Its flying high typed under its flying low stops at low, and low dragged up 50 px (10 steps) takes high along.
  const range = () => page.evaluate(() => cut.file.events.find((e) => e.type === 17).p.slice(0, 2));

  await page.evaluate(() => selectCutEvent(cut.file.events.findIndex((e) => e.type === 17)));

  const [low] = await range();

  await page.fill('#cutEvPanel [data-k="1"]', String(low - 3));
  await page.keyboard.press('Tab');
  await settle(page);
  assert.deepEqual(await range(), [low, low], 'high typed under low');

  const field = await page.locator('#cutEvPanel [data-k="0"]').boundingBox();

  await page.mouse.move(field.x + field.width / 2, field.y + field.height / 2);
  await page.mouse.down();
  await page.mouse.move(field.x + field.width / 2, field.y + field.height / 2 - 50, { steps: 5 });
  await page.mouse.up();
  await settle(page);
  assert.deepEqual(await range(), [low + 10, low + 10], 'low dragged above high');

  // The S-foils angle shows as the angle itself, not the stored angle plus 180.
  const foils = () => page.evaluate(() => cut.file.events.find((e) => e.type === 11)?.p[1]);
  const stored = await foils();

  if (stored != null)
  {
    await page.evaluate(() => selectCutEvent(cut.file.events.findIndex((e) => e.type === 11)));
    assert.equal(+(await page.inputValue('#cutEvPanel [data-k="1"]')), stored - 180, 'the angle field');
    await page.fill('#cutEvPanel [data-k="1"]', '-20');
    await page.keyboard.press('Tab');
    await settle(page);
    assert.equal(await foils(), 160, 'an angle of -20 is stored as 160');
  }
});

// Shoot at and camera modes are clips: a shot dragged 1 s later takes its fire event along, Delete removes both, undo restores them. A
// Follow mode is its own bar on the camera lane, deleted from its menu. The intro's models ride on nodes, so two root actors are added.
await check('cutscene_action_clips', async () => {
  const [F, fps, model] = await page.evaluate(() => [cut.file.frames, cut.file.fps, cut.file.actors[1].name]);
  const add = () => page.evaluate((m) => WEBMCP_TOOLS.find((t) => t.name === 'rs64_cutscene_add_actor').run({ model: m }), model);
  const a = (await add()).actor.index;

  await add();
  await settle(page);

  const lane = (n) => page.locator('#cutTimeline .tlTrack').nth(n).boundingBox();
  const clipBox = (k) => page.locator(`#cutTimeline .tlClip[data-clip="${k}"]`).boundingBox();

  const pick = async (label) => {
    await page.locator('#cutAddMenu button', { hasText: label }).first().click();
    await page.waitForTimeout(500);
  };

  const state = () => page.evaluate((a) => ({
    shots: (cutAuth.tracks[`act:${a}`]?.shots ?? []).map((s) => Math.round(s.t * cut.file.frames)),
    fires: cut.file.events.filter((e) => e.type === 8 && e.p[0] === a).map((e) => e.frame),
    clip: cut.clips.findIndex((c) => c.kind === 'shoot')
  }), a);

  // The free row below the actors lists them all: the new actor has no clips, so no row of its own.
  let box = await lane(2);

  await page.mouse.click(box.x + (60 / F) * box.width, box.y + box.height - 4, { button: 'right' });
  await page.locator('#cutAddMenu button').nth(await page.evaluate((a) => cut.file.actors.filter((x, i) => x.model && i < a).length, a)).click();
  await page.waitForTimeout(500);
  await pick('Shoot at');
  await page.locator('#cutAddMenu button').first().click();
  await settle(page);

  let s = await state();

  assert.ok(s.clip >= 0, 'the shot shows as a clip');

  const c = await clipBox(s.clip);
  const [x, y] = [c.x + c.width / 2, c.y + c.height / 2];

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (fps / F) * box.width, y, { steps: 8 });
  await page.mouse.up();
  await settle(page);
  s = await state();
  assert.ok(Math.abs(s.shots[0] - 60 - fps) <= 1 && s.fires.includes(s.shots[0]), `moved 1 s with its fire event: ${JSON.stringify(s)}`);

  const moved = await clipBox(s.clip);

  await page.mouse.click(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.keyboard.press('Delete');
  await settle(page);
  s = await state();
  assert.deepEqual([s.shots, s.fires], [[], []], 'Delete removes the shot and its events');

  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.equal((await state()).shots.length, 1, 'undo restores it');

  box = await lane(0);
  await page.mouse.click(box.x + (30 / F) * box.width, box.y + 4, { button: 'right' });
  await pick('Follow');
  await page.locator('#cutAddMenu button').first().click();
  await settle(page);

  const mode = await page.evaluate(() => cut.clips.findIndex((c) => c.kind === 'mode'));

  assert.ok(mode >= 0, 'the mode shows as a clip');

  const mb = await clipBox(mode);

  await page.mouse.click(mb.x + 4, mb.y + mb.height / 2, { button: 'right' });
  await pick('Delete');
  assert.equal(await page.evaluate(() => Object.values(cutAuth.tracks).flatMap((t) => t.modes ?? []).length), 0, 'mode deleted');
});

// The editor's voice mix comes from the file's own voice events: a blank intro with one line at 12 s is silent before it, not the stock lines.
await check('cutscene_voice_from_file', async () => {
  const energy = () => page.evaluate(() => {
    const d = cut.voiceBuf?.getChannelData(0) ?? new Float32Array(0);
    const sum = (a, b) => d.subarray(a * 16000, b * 16000).reduce((s, x) => s + Math.abs(x), 0);

    return [sum(0, 12), sum(12, 17)];
  });

  await page.evaluate(() => editCutFile('Start from blank', (g) => cutBlank(g, g.length), (doc) => (doc.tracks = {})));
  await page.evaluate(() => cutAddAudioEvent(0, cutVoiceIds()[0], 12 * cut.file.fps));
  await settle(page);

  const [before, after] = await energy();

  assert.ok(before === 0 && after > 1, `silent before the line, heard after: ${before}, ${after}`);
});

// Draw route from a view at the craft's own height (the wiki's fly-by): clicks across the view land out in the scene, not on the lens.
await check('cutscene_route_at_eye_height', async () => {
  await page.evaluate(() => cut.playing && $('cutPlay').click());
  await page.selectOption('#cutAddActor', 'pl_crafts/xwing');
  await settle(page);
  await page.click('#cutRoute');

  const c = await page.locator('canvas').first().boundingBox();

  for (const [fx, fy] of [[0.25, 0.45], [0.5, 0.45], [0.75, 0.7]])
  {
    await page.mouse.click(c.x + c.width * fx, c.y + c.height * fy);
    await page.waitForTimeout(500);
  }

  await page.keyboard.press('Escape');
  await settle(page);

  const r = await page.evaluate(() => {
    root.updateMatrixWorld();

    const cam = root.worldToLocal(camera.position.clone());
    const pts = cutAuth.tracks[`act:${cutTrack.actor}`].snaps.map((s) => new THREE.Vector3(...s.p).multiplyScalar(0.25));

    return { near: Math.min(...pts.map((p) => p.distanceTo(cam))), gap: Math.min(...pts.slice(1).map((p, i) => p.distanceTo(pts[i]))) };
  });

  assert.ok(r.near > 5 && r.gap > 3, `points out in the scene and spread: ${JSON.stringify(r)}`);
});

// Two rebuilds at once (an edit's, and a redraw a click starts) reopen the same cutscene and keep the picked actor.
await check('cutscene_reopens_overlap', async () => {
  const got = await page.evaluate(async () => {
    const before = [selected, cutTrack?.actor];
    const load = showLevel;
    let second = null;

    // The second starts just as the first begins loading the cutscene's level.
    window.showLevel = (...a) => {
      const p = load(...a);

      second ??= reopenCutscene();

      return p;
    };

    try {
      await reopenCutscene();
      await second;
    } finally {
      window.showLevel = load;
    }

    return { before, after: [selected, cutTrack?.actor] };
  });

  assert.ok(got.before[1] != null, 'an actor is picked');
  assert.deepEqual(got.after, got.before, 'same cutscene, same actor');
});

// A camera mode bar's end handle trims the mode 1 s, and undo puts it back.
await check('cutscene_mode_trim', async () => {
  const box = await page.locator('#cutTimeline .tlTrack').nth(0).boundingBox();
  const [F, fps] = await page.evaluate(() => [cut.file.frames, cut.file.fps]);
  const t1 = () => page.evaluate(() => Object.values(cutAuth.tracks).flatMap((t) => t.modes ?? []).map((m) => Math.round(m.t1 * cut.file.frames)));

  await page.mouse.click(box.x + (30 / F) * box.width, box.y + 4, { button: 'right' });
  await page.locator('#cutAddMenu button', { hasText: 'Follow' }).click();
  await page.waitForTimeout(300);
  await page.locator('#cutAddMenu button').first().click();
  await settle(page);

  const before = await t1();
  const k = await page.evaluate(() => cut.clips.findIndex((c) => c.kind === 'mode'));
  const h = await page.locator(`#cutTimeline .tlClip[data-clip="${k}"] .h.e`).boundingBox();

  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 - (fps / F) * box.width, h.y + h.height / 2, { steps: 8 });
  await page.mouse.up();
  await settle(page);

  const after = await t1();

  assert.ok(Math.abs(before[0] - after[0] - fps) <= 1, `trimmed 1 s: ${before} -> ${after}`);
  await page.evaluate(() => undoEdit());
  await settle(page);
  assert.deepEqual(await t1(), before, 'undo restores');
});

// A right-click on a clip that covers the lane (the intro's music) still reaches the lane's add menu, through Add here.
await check('cutscene_add_here_on_clip', async () => {
  // The cutscene was started from blank above, so it gets its own music cue (undone at the end).
  await page.evaluate(() => cutAddEventAt(1, 30));
  await settle(page);

  const k = await page.evaluate(() => cut.clips.findIndex((c) => c.lane === 'audio' && c.event?.type === 1));
  const b = await page.locator(`#cutTimeline .tlClip[data-clip="${k}"]`).boundingBox();

  await page.mouse.click(b.x + b.width * 0.3, b.y + b.height / 2, { button: 'right' });
  await page.locator('#cutAddMenu button', { hasText: 'Add here' }).click({ timeout: 3000 });
  assert.ok(await page.evaluate(() => !!$('cutAudioMenu')), 'the Audio add menu opens');
  await page.evaluate(() => $('cutAudioMenu').remove());
  await page.evaluate(() => undoEdit());
  await settle(page);
});

// The Audio lane's sound search finds a sound outside the 102-entry cutscene table, greyed with the reason.
await check('cutscene_sound_not_in_table', async () => {
  const got = await page.evaluate(() => {
    const table = new Set([...Array(CUT_SFX_COUNT).keys()].map((n) => (romBytes[CUT_SFX + n * 2] << 8) | romBytes[CUT_SFX + n * 2 + 1]));
    const other = audioBank.sfx.find((r) => !table.has(r.index) && r.label);

    cutAudioTab = 'sound';
    cutAudioMenu(100, 100, 30);

    const m = $('cutAudioMenu');
    const s = m.querySelector('input[type=search]');

    s.value = other.label;
    s.dispatchEvent(new Event('input'));

    const b = [...m.querySelectorAll('.cutAudioList button')].find((x) => x.textContent.includes(other.label));

    m.remove();

    return [b?.disabled, b?.title];
  });

  assert.deepEqual(got, [true, 'Cutscenes can only play the 102 cutscene sounds']);
});

await check('effects_tab', () => page.click('#tabEffects'));
await check('effect_sheet', () => page.evaluate(() => showEffect('data/explo2_IMGS')), 100);
await check('effect_simulation', () => page.evaluate(() => showEffect('sim:destroy')), 40);
await check('effect_textures', () => page.evaluate(() => showEffect('data/gnrc_stuff/tl_clouds')), 100);
await check('audio_tab', () => page.click('#tabAudio'));

// A line spoken in several parts shows a lane per part beside its card; a click on a lane plays from that time.
// Multi-part voice lines and cutscene clips both get a part timeline.
for (const kind of ['group', 'cut'])
  await check(`audio_part_timeline_${kind}`, async () => {
    const got = await page.evaluate(async (kind) => {
      const r = audioBank.voice.find((x) => x.kind === kind && x.parts.length > 1);

      audioQuiet = true;
      showAudio(r);

      const lanes = [...document.querySelectorAll('#audTimeline .partLane')];
      const seg = lanes.at(-1).querySelector('.partSeg').getBoundingClientRect();

      lanes.at(-1).dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: seg.left + 2, clientY: seg.top + 2 }));
      await new Promise((ok) => setTimeout(ok, 300));

      const card = $('audioPanel').querySelector('b').getBoundingClientRect();
      const tl = $('audTimeline').getBoundingClientRect();
      const t = player?.key === r.key ? player.offset : -1;
      const head = !document.querySelector('#audTimeline .tlHead').hidden;

      stopAudio();

      return {
        parts: r.parts.length,
        lanes: lanes.length,
        t,
        head,
        total: rowPcm(r).length / r.rate,
        right: tl.left >= card.left + 100,
        start: ((seg.left - tl.left) / tl.width) * (rowPcm(r).length / r.rate)
      };
    }, kind);

    assert.equal(got.lanes, got.parts, 'a lane per part');
    assert.ok(got.t >= got.start && got.t < got.total, `playing from the last part, at ${got.t} of ${got.total} s`);
    assert.ok(got.right, 'the timeline sits to the right of the card');
    assert.ok(got.head, 'the playhead shows while it plays');
  });

await check('fonts_tab', () => page.click('#tabFonts'));
await check('menus_tab', () => page.click('#tabMenus'));
await check('models_tab', () => page.click('#tabModels'));
await check('levels_tab', () => page.click('#tabLevels'));
await check('level_after_other_views', () => open('level', 'data/level/lv_0'), 2000);

// A path counts as flown when a unit names it at its kind's path field, a generator points at it by number, or a flown path links into it.
await check('path_users_catalogue', async () => {
  const users = async (lv, path) => {
    await open('level', 'data/level/' + lv);
    await settle(page);

    return page.evaluate((n) => root.getObjectByName('markers').children.map((m) => m.userData.item).find((x) => x?.type === 3 && x.name === n)?.users ?? [], path);
  };

  assert.ok((await users('lv_0', 'Sand_Crawler_Spline')).includes('Sand_Crawler'), 'the sand crawler flies its path (+0x90)');
  assert.ok((await users('lv_0', 'WEDGE_Spline_05')).includes('WEDGE'), 'Wedge flies the pieces his first path links into');
  assert.ok((await users('lv_2', 'Spline_Gen_TIE_Interceptor_02')).includes('Gen_E3_TIE_Interceptor_04'), 'a generator flies the path it points at by number');
  await open('level', 'data/level/lv_0');
}, 2000);

// Tiles painted with a texture added from another level draw that texture, not the atlas's first one.
await check('paint_added_texture_shows', async () => {
  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('terrain');

    const w = controls.target.clone();

    camera.position.set(w.x, w.y + 60, w.z + 0.01);
    controls.update();
  });

  await settle(page);
  await page.click('[data-sculpt=paint]');

  // The texture list: the slider sets the swatch size, the list resizes vertically, and hovering a swatch shows it large.
  const swatch = () => page.locator('#sculptPalette canvas').first().evaluate((c) => c.getBoundingClientRect().width);

  await page.locator('#sculptSwatch').fill('48');
  assert.equal(await swatch(), 48, 'the slider sets the swatch size');
  await page.locator('#sculptSwatch').fill('32');
  assert.equal(await page.$eval('#sculptPalette', (p) => getComputedStyle(p).resize), 'vertical');
  await page.locator('#sculptPalette canvas').first().hover();
  assert.equal(await page.$eval('#texZoom', (z) => !z.hidden && z.getBoundingClientRect().width), 192, 'hover shows the large preview');
  await page.mouse.move(5, 5);
  assert.equal(await page.$eval('#texZoom', (z) => z.hidden), true, 'it goes when the cursor leaves');

  await page.selectOption('#sculptTexFrom', 'data/level/lv_i');
  await settle(page);
  await page.locator('#sculptPalette canvas').last().click();
  await settle(page);

  const v = await page.locator('#view').boundingBox();
  const before = await page.evaluate(() => [...sculpt.grid.tex]);

  await page.mouse.move(v.x + v.width * 0.5, v.y + v.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(v.x + v.width * 0.5 + 30, v.y + v.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await settle(page);

  const got = await page.evaluate((was) => {
    const g = sculpt.grid;
    const cell = g.tex.findIndex((t, i) => t !== was[i] && t === sculpt.tex);
    const terrain = root.getObjectByName('terrain');
    const img = terrain.material.map.image;
    const n = 4 / (1 << +$('optTerrainLod').value) + 1;
    const base = ((Math.floor(cell / g.w) + TERRAIN_PAD) * (g.w + 2 * TERRAIN_PAD) + (cell % g.w) + TERRAIN_PAD) * n * n;
    const uv = terrain.geometry.attributes.uv.array;
    const cols = img.width / 64;
    const slot = Math.floor((uv[base * 2] * img.width) / 64) + cols * Math.floor((uv[base * 2 + 1] * img.height) / 64);

    const mean = (px, at) => [0, 1, 2].map((c) => {
      let s = 0;

      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++)
          s += px[at(x, y) + c];

      return s / 4096;
    });

    const ox = (slot % cols) * 64;
    const oy = Math.floor(slot / cols) * 64;
    const drawn = mean(img.data, (x, y) => ((oy + y) * img.width + ox + x) * 4);
    const want = mean(decodeTerrainTex(sculpt.bank, sculpt.texIds[sculpt.tex]), (x, y) => (y * 64 + x) * 4);

    setEditMode(null);

    return { cell, drawn, want };
  }, before);

  assert.ok(got.cell >= 0, 'the stroke painted a tile with the added texture');
  assert.ok(got.drawn.every((c, k) => Math.abs(c - got.want[k]) < 2), `the tile draws the added texture (${got.drawn} vs ${got.want})`);
});

await check('second_level', () => open('level', 'data/level/lv_1'), 2000);

// The sky picker draws a thumbnail of every stock sky offscreen.
// It opens at once (drawing every picture first kept it shut for seconds), then each sky's picture replaces its name.
await check('sky_picker', async () => {
  await page.click('#skyPick');
  await page.waitForFunction(() => !$('skyMenu').hidden, null, { timeout: 5000 });
  await page.waitForFunction(() => $('skyMenu').querySelectorAll('img').length === $('skyMenu').querySelectorAll('button').length, null, { timeout: 60000 });

  // A sky drawn with lit materials and no lights comes out almost all black; only the starfield sky should.
  const dark = await page.evaluate(async () => {
    let n = 0;

    for (const img of $('skyMenu').querySelectorAll('img'))
    {
      await img.decode();

      const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
      const g = c.getContext('2d');

      g.drawImage(img, 0, 0);

      const d = g.getImageData(0, 0, c.width, c.height).data;
      let black = 0;

      for (let i = 0; i < d.length; i += 4)
        black += d[i] + d[i + 1] + d[i + 2] < 30 ? 1 : 0;

      n += black > (d.length / 4) * 0.8 ? 1 : 0;
    }

    return n;
  });

  assert.ok(dark <= 1, `${dark} sky thumbnails are almost all black`);
  await page.click('#skyPick');
});

// Rule pickers name sounds as the Audio tab does: a voice line by the Audio tab's number, a sound cue by the jingle it plays.
await check('rule_audio_names', async () => {
  const got = await page.evaluate(async () => {
    const s = document.createElement('select');

    await fillVoiceSelect(s);

    const voiceMap = parseVoiceTable(romBytes, await rom.read('data/voice_TXT')).voiceMap;
    const bad = [...s.querySelectorAll('optgroup:last-child option')].filter((o) => !o.text.startsWith(voiceMap[+o.value] + ' '));

    return { voices: bad.length, jingles: jingleChoices().map(([, label]) => label) };
  });

  assert.equal(got.voices, 0, `${got.voices} voice lines are numbered unlike the Audio tab`);
  assert.ok(got.jingles.length === 8 && got.jingles.every((l) => /jing/.test(l)), `sound cues name their jingles: ${got.jingles}`);
});

// A rule's voice line and a cutscene sound play from their pickers before they are chosen, and a second press stops them.
await check('sound_pick_plays', async () => {
  await open('cutscene', 'data/cuts/id0_intro');

  await page.evaluate(async () => {
    const pick = await rulePicker({ picker: 'voice' }, 0x279, () => {}, { items: [] });

    pick.id = 'soundPickTest';
    document.body.append(pick);
  });

  await page.click('#soundPickTest > button');
  await page.waitForFunction(() => player, null, { timeout: 10000 });
  await page.click('#soundPickTest > button');

  const stopped = await page.evaluate(() => {
    $('soundPickTest').remove();
    cutAudioTab = 'sound';
    cutAudioMenu(100, 100, 30);

    return !player;
  });

  await page.click('#cutAudioMenu .cutAudioRow > button:first-child');
  await page.waitForFunction(() => player, null, { timeout: 10000 });

  const sfx = await page.evaluate(() => {
    const key = player.key;

    stopAudio();

    return key;
  });

  await page.keyboard.press('Escape');
  assert.ok(stopped, 'a second press stops the voice line');
  assert.ok(sfx, 'a cutscene sound row plays');
});

// Soft paint's edge blend meets half and half where two painted textures touch, and leaves a texel half a cell or more from the border alone.
await check('soft_paint_edges', async () => {
  await open('level', 'data/level/lv_0');

  const got = await page.evaluate(async () => {
    const t = (name, args) => WEBMCP_TOOLS.find((x) => x.name === name).run(args);
    const s = await mcpSculptLoad();
    const own = s.texIds.map((id, k) => (id !== undefined && id < PAINT_MARK ? k : -1)).filter((k) => k >= 0);

    // The two textures whose average colours differ most, so the blend shows.
    const mean = (k) => decodeTerrainTex(s.bank, s.texIds[k]).reduce((m, v, i) => ((m[i % 4] += v / 4096), m), [0, 0, 0, 0]);
    const means = new Map(own.map((k) => [k, mean(k)]));
    const gap = (p, q) => Math.abs(means.get(p)[0] - means.get(q)[0]) + Math.abs(means.get(p)[1] - means.get(q)[1]) + Math.abs(means.get(p)[2] - means.get(q)[2]);
    const [a, b] = own.flatMap((p) => own.map((q) => [p, q])).reduce((best, pq) => (gap(...pq) > gap(...best) ? pq : best), [own[0], own[1]]);

    // Level x 30 is the border between cell columns 14 (texture a) and 15 (texture b), on cell row 9.
    await t('rs64_terrain_brush', { tool: 'paint', x: 27, z: 20, radius: 3, texture: a, square: true });
    await t('rs64_terrain_brush', { tool: 'paint', x: 33, z: 20, radius: 3, texture: b, square: true });
    await t('rs64_terrain_brush', { tool: 'blend', edges: true, x: 30, z: 20, radius: 2, strength: 1, hard: true });

    const g = sculpt.grid;
    const paint = new DataView(sculpt.paintBytes.buffer, sculpt.paintBytes.byteOffset, sculpt.paintBytes.byteLength);
    const img = (cell) => terrainTexRGBA(sculpt.bank, paint, sculpt.texIds[g.tex[cell]]);
    const texel = (rgba, x, y) => [...rgba.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)];
    const diff = (p, q) => Math.max(...p.map((v, k) => Math.abs(v - q[k])));
    const left = img(9 * g.w + 14);
    const right = img(9 * g.w + 15);
    const plainA = terrainTexRGBA(sculpt.bank, paint, sculpt.texIds[a]);
    const plainB = terrainTexRGBA(sculpt.bank, paint, sculpt.texIds[b]);

    // The level as it was, so later checks see stock Mos Eisley.
    for (let i = 0; i < 3; i++)
      await undoEdit();

    return {
      seam: diff(texel(left, 63, 32), texel(right, 0, 32)),
      apart: diff(texel(plainA, 63, 32), texel(plainB, 0, 32)),
      inside: diff(texel(left, 16, 32), texel(plainA, 16, 32))
    };
  });

  assert.ok(got.apart > 20 && got.seam < got.apart / 3, `the border texels differ by ${got.seam}, the plain textures by ${got.apart}`);
  assert.ok(got.inside <= 8, `a texel half a cell in changed by ${got.inside}`);
});

// Many Soft painted cells keep the terrain atlas within WebGPU's 8192 texture side (built on the CPU only, never drawn).
await check('soft_paint_atlas_size', async () => {
  const size = await page.evaluate(async () => {
    const t = root.getObjectByName('terrain').userData.tiles;
    const { map, paintCell } = buildTerrain(t.hmp, t.texIds, await rom.read('data/level/tex'), null, 3000);
    const filled = [...Array(3000).keys()].every((c) => paintCell(c, new Uint8Array(64 * 64 * 4)));

    return { w: map.image.width, h: map.image.height, filled };
  });

  assert.ok(size.w <= 8192 && size.h <= 8192 && size.filled, `atlas ${size.w}x${size.h}, every spare slot usable: ${size.filled}`);
});

// The export dialog's description, version and authors go into each mod's mod.json.
await check('export_mod_details', async () => {
  await page.click('#btnMod');
  await page.waitForSelector('#exportDialog[open] .exportMeta');

  const rows = page.locator('#exportDialog .exportMeta');

  for (let i = 0; i < (await rows.count()); i++)
  {
    const [desc, ver, by] = await rows.nth(i).locator('input').all();

    await desc.fill('Test description');
    await desc.dispatchEvent('change');
    await ver.fill('2.3.4');
    await ver.dispatchEvent('change');
    await by.fill('Ann, Bob');
    await by.dispatchEvent('change');
  }

  const download = page.waitForEvent('download');

  await page.click('#exportDialog button:text-is("Export")');

  const zip = await readFile(await (await download).path());

  const manifests = await page.evaluate((b64) => {
    const files = zipRead(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

    return [...files].filter(([n]) => n.endsWith('/mod.json')).map(([, d]) => JSON.parse(new TextDecoder().decode(d)));
  }, zip.toString('base64'));

  assert.ok(manifests.length, 'the zip holds a mod.json');

  for (const m of manifests)
    assert.deepEqual([m.description, m.version, m.authors], ['Test description', '2.3.4', ['Ann', 'Bob']]);
});

// The Markers list's Ray-traced lights box hides the light icons while their light keeps shading the preview.
await check('hide_light_icons', async () => {
  await open('level', 'data/level/lv_3');
  await settle(page);

  const state = () => page.evaluate(() => {
    let drawn = 0;
    let hidden = 0;

    scene.traverse((o) => o.isSprite && o.userData.light && (o.layers.isEnabled(0) ? drawn++ : hidden++));

    return { drawn, hidden, lights: lpCount.value, stored: !!stored('rs64.lightIconsHidden', false) };
  });

  const before = await state();

  await page.click('#legendLights');
  await page.waitForTimeout(500);

  const off = await state();

  await page.click('#legendLights');
  await page.waitForTimeout(500);

  const on = await state();

  assert.ok(before.drawn > 10 && before.hidden === 0, `light icons shown at first: ${JSON.stringify(before)}`);
  assert.deepEqual(off, { drawn: 0, hidden: before.drawn, lights: before.lights, stored: true }, 'icons hidden, light kept');
  assert.deepEqual(on, before, 'icons back');
});

// Mos Eisley's Level-wide events: flags only the stock mission reads sit in one closed group under Stock mission, and a search opens it.
await check('stock_flags_folded', async () => {
  await open('level', 'data/level/lv_0');
  await settle(page);

  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('events');
  });

  await page.click('#btnRules');
  await page.waitForSelector('#linksPanel details.stockFlags', { timeout: 20000 });

  const only = /^When flag \d+ is set, it is read by the stock mission's [^\n]*$/;

  const rows = () => page.evaluate(() => ({
    top: [...document.querySelectorAll('#linksPanel .eventList > .eventList > button.item, #linksPanel .eventList > button.item')].map((b) => b.textContent),
    folded: [...document.querySelectorAll('#linksPanel details.stockFlags button.item')].map((b) => b.textContent),
    open: $('linksPanel').querySelector('details.stockFlags').open
  }));

  const before = await rows();
  const flag = /flag (\d+)/.exec(before.folded[0] ?? '')?.[1];

  await page.fill('#linksPanel input[type=search]', `flag ${flag} is`);
  await page.waitForTimeout(300);

  const searched = await rows();

  await page.fill('#linksPanel input[type=search]', '');
  await page.evaluate(() => setEditMode(null));

  assert.ok(before.folded.length > 3 && before.folded.every((t) => only.test(t)), `stock-only flags folded: ${before.folded.slice(0, 3)}`);
  assert.ok(!before.top.some((t) => only.test(t)), `none left on top: ${before.top.filter((t) => only.test(t)).slice(0, 2)}`);
  assert.ok(!before.open && searched.open, 'closed at first, opened by a search that matches one');
});

// In a level the lights list stays shut in Objects mode until the Markers list's button or a picked light opens it, and its close button shuts it.
await check('lights_list_on_request', async () => {
  const shut = () => page.evaluate(() => $('lightPanel').hidden);

  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
  });

  await page.waitForTimeout(600);

  const atStart = await shut();

  await page.click('#legend [aria-label="Show the lights list"]');
  await page.waitForTimeout(300);

  const opened = await shut();

  await page.click('#lightPanel [aria-label="Close the lights list"]');
  await page.waitForTimeout(300);

  const closed = await shut();

  await page.evaluate(() => {
    const p = lightsHere.find((x) => x.lights.length);

    lightSelect({ preset: p.name, light: p.lights[0].name });
  });

  await page.waitForFunction(() => !$('lightPanel').hidden, null, { timeout: 20000 }).catch(() => {});

  const picked = await shut();

  await page.click('#lightPanel [aria-label="Close the lights list"]');
  await page.waitForFunction(() => $('lightPanel').hidden, null, { timeout: 20000 }).catch(() => {});

  const unpicked = await shut();

  await page.evaluate(() => setEditMode(null));
  assert.deepEqual([atStart, opened, closed, picked, unpicked], [true, false, true, false, true], 'shut, opened by the button, shut, opened by a picked light, shut');
});

// The rules script view underlines a side switch on a unit whose kind keeps its side (a probe droid), and not one on a stormtrooper.
await check('rules_script_marks', async () => {
  await open('level', 'data/level/lv_0');
  await settle(page);

  const [probe, trooper] = await page.evaluate(async () => {
    const items = await levelItems(selected);

    store('rs64.rulesScript', true);
    openRulesPanel();

    return [0x0E, 0x3B].map((sub) => items.find((x) => x.type === 0 && x.sub === sub && x.name).name);
  });

  const box = page.locator('#rulesPanel textarea.codeText').first();

  await box.waitFor({ timeout: 30000 });

  const marked = async (name) => {
    await box.fill(`when start\n    side ${name} rebel\nend\n`);
    await page.waitForTimeout(600);

    return page.evaluate(() => ({
      marks: [...document.querySelectorAll('#rulesPanel .codeMarks mark')].map((m) => m.textContent),
      note: document.querySelector('#rulesPanel .codeNote')?.textContent ?? ''
    }));
  };

  const p = await marked(probe);
  const t = await marked(trooper);

  await page.evaluate(() => store('rs64.rulesScript', false));
  assert.ok(p.marks.includes(probe) && /keeps its side/.test(p.note), `probe droid not marked: ${JSON.stringify(p)}`);
  assert.deepEqual(t.marks, [], `stormtrooper marked: ${JSON.stringify(t)}`);
});

// A level opened while a model is still setting up its lamps, as the X-wing the page shows on loading the ROM does while it decodes the
// halo sprite (its lights once read the level's id as a model). The halo is held back so the level always opens inside that wait.
await check('level_while_a_model_loads', () => page.evaluate(async () => {
  const run = (kind, id) => WEBMCP_TOOLS.find((t) => t.name === 'rs64_open').run({ kind, id });
  const halo = artCache.get('lamp:halo');

  artCache.set('lamp:halo', new Promise((ok) => setTimeout(() => ok(halo ?? []), 1500)));

  const model = run('model', 'data/pl_crafts/xwing');

  await new Promise((ok) => setTimeout(ok, 500));
  await run('level', 'data/level/lv_0');
  await model;

  if (halo)
    artCache.set('lamp:halo', halo);
  else
    artCache.delete('lamp:halo');
}));

// Where the axis window was put, whether the controls are hidden and how far the Add bar was narrowed all come back after a reload.
await check('remembers_placement', async () => {
  await open('level', 'data/level/lv_0');
  await settle(page);

  await page.evaluate(() => {
    $('editTab').click();
    setEditMode('objects');
  });

  await settle(page);

  const drag = async (sel, dx, dy) => {
    const b = await page.locator(sel).boundingBox();

    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 5 });
    await page.mouse.up();
  };

  await drag('#viewGrip', 150, -100);
  await drag('#addResizeL', 40, 0);
  await page.click('#helpShow');

  const state = () => page.evaluate(() => ({ nav: [$('viewNav').style.left, $('viewNav').style.top], help: $('help').hidden, insets: addInsets.l }));
  const before = await state();

  await page.reload();
  await page.waitForFunction(() => typeof addInsets !== 'undefined', null, { timeout: 60000 });

  const after = await state();

  await page.evaluate(() => ['rs64.navPos', 'rs64.helpShown', 'rs64.addInsets'].forEach((k) => localStorage.removeItem(k)));
  assert.ok(before.nav[0] && !before.help && before.insets > 30, `not set before the reload: ${JSON.stringify(before)}`);
  assert.deepEqual(after, before);
});

// The music renderer builds the library inside Web Workers from its source text.
await check('library_in_a_worker', async () => {
  const n = await page.evaluate(() => new Promise((ok, fail) => {
    const src = `${rs64LibSource()}\npostMessage(typeof RS64.renderSong === 'function' ? Object.keys(RS64).length : 0);`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));

    w.onmessage = (e) => ok(e.data);
    w.onerror = (e) => fail(new Error(e.message));
  }));

  assert.equal(n, await page.evaluate(() => Object.keys(RS64).length), 'the worker builds the same library');
});

// Opening a project while another is open: both have a mod level in the same folder, copied from different stock levels, each with an edit.
await check('open_project_after_project', async () => {
  const tool = (p, name, args) => p.evaluate(([n, a]) => WEBMCP_TOOLS.find((t) => t.name === n).run(a), [name, args]);

  const make = async (from) => {
    const p = await explorer.open({ setup: (x) => x.on('dialog', acceptDialog) });

    await tool(p, 'rs64_mod_level_new', { from, title: 'My Copy' });
    await settle(p);

    await p.evaluate(() => {
      $('editTab').click();
      setEditMode('objects');
    });

    await tool(p, 'rs64_level_add_enemy', { sub: 19, pos: [0, -6, 0] });

    const saved = p.waitForEvent('download');

    await p.click('#btnSave');

    const bytes = await readFile(await (await saved).path());

    await p.close();

    return bytes;
  };

  const projects = [await make('data/level/lv_0'), await make('data/level/lv_2')];
  const c = await explorer.open();
  const alerts = [];

  c.on('dialog', (d) => {
    alerts.push(d.message());
    d.accept();
  });

  const levels = [];

  for (const buffer of projects)
  {
    const chooser = c.waitForEvent('filechooser');

    // The first project already left history at 2, so the wait is for the level list the new project reads in.
    await c.evaluate(() => (window.levelsBefore = modLevels));
    await c.click('#btnOpen');
    await (await chooser).setFiles({ name: 'p.rs64proj', mimeType: 'application/octet-stream', buffer });
    await c.waitForFunction(() => modLevels !== window.levelsBefore && history.at === 2, null, { timeout: 60000 }).catch(() => {});
    levels.push(await c.evaluate(() => modLevels.map((l) => l.template)));
  }

  await c.close();
  assert.deepEqual(alerts, [], 'no error opening the second project');
  assert.deepEqual(levels, [[0], [2]], 'each project brings its own copy');
});

// The page also opens straight from disk, with no server.
await check('opens_from_file', async () => {
  const local = await browser.newPage();

  local.on('pageerror', (e) => errors.push(e.message));
  await local.goto(explorer.fileUrl);
  await local.waitForFunction(() => typeof WEBMCP_TOOLS !== 'undefined' && typeof RS64?.parseDAT === 'function', null, { timeout: 60000 });

  // Icons load from disk too (the eye toggles once drew with a CSS mask, which Chromium refuses from file://).
  const icons = await local.evaluate(() => Promise.all([...document.querySelectorAll('.eyes img')].map((i) => i.decode().then(() => i.naturalWidth, () => 0))));

  // The game's built-in lights cannot be fetched from disk, which the lights panel says; served, they load.
  const missing = await local.evaluate(async () => (await BUILTIN_LIGHTS, builtinLightsMissing));
  const served = await page.evaluate(async () => (await BUILTIN_LIGHTS).length);

  await local.close();
  assert.ok(icons.length === 4 && icons.every((w) => w > 0), `eye icons from disk: ${icons}`);
  assert.ok(missing && served > 1000, `built-in lights: missing from disk ${missing}, ${served} bytes served`);
});

await explorer.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
