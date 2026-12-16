'use strict';

// Level look panels: water, fog and clouds, opening crawls, music zones, trigger radius, the sky picker and the flight area.
// ---- Water, fog and clouds of the open level: water is on the level's own data, fog and clouds in its environment.json ----

const FOG_REACH = [
  ['scale', 'Move out with the draw distance'],
  ['thin', 'Stay, then thin out toward the view\'s edge'],
  ['stock', 'Stay as a solid wall']
];

const rgbHex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const hexRgb = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

const DEG = Math.PI / 180;

// A level's sun as the Sun sliders show it: from (degrees round the map), up (degrees above the horizon) and strength against the level's
// own sun. The sun lights the terrain (baked when the level loads), the models and the ray-traced shadows.
async function levelSun(dir)
{
  const hmpPath = dir + '/hmp';
  const now = u8(await rom.read(hmpPath));
  const own = parseHMP(dvOf(edits.get(hmpPath) ?? now)).light;
  const light = parseHMP(dvOf(now)).light;
  const [tx, ty, tz] = light.sunDir;
  const peak = (c) => Math.max(...c, 1e-6);
  const strength = +(peak(light.sunColor) / peak(own.sunColor)).toFixed(2);

  return {
    own,
    from: Math.round((Math.atan2(-tx, -tz) / DEG + 360) % 360),
    up: Math.round(Math.asin(Math.min(1, Math.abs(ty) / (Math.hypot(tx, ty, tz) || 1))) / DEG),
    strength,
    changed: light.sunDir.some((v, k) => Math.abs(v - own.sunDir[k]) > 1e-4) || strength !== 1
  };
}

// Sets the sun (from, up and strength as levelSun gives them, or null for the level's own); the caller rebuilds the view. Strength
// scales the level's own sun and lit-ground colours.
async function setLevelSun(dir, sun, label)
{
  const { own } = await levelSun(dir);

  const to = sun
    ? {
      dir: [-Math.cos(sun.up * DEG) * Math.sin(sun.from * DEG), Math.sin(sun.up * DEG), -Math.cos(sun.up * DEG) * Math.cos(sun.from * DEG)],
      color: own.sunColor.map((c) => c * sun.strength),
      world: own.world.map((c) => c * sun.strength)
    }
    : { dir: own.sunDir, color: own.sunColor, world: own.world };

  await editAsset(dir + '/hmp', (b) => hmpSetSun(b, to), label);

  for (const k of [...terrainCache.keys()])
    if (k.startsWith(dir + '|'))
      terrainCache.delete(k);
}

// A heading with its on/off box to the right.
function lookSection(title, on, change)
{
  const box = elem('input', { type: 'checkbox', checked: on, title: `${title} on or off` });

  box.onchange = () => change(box.checked);

  return elem('div', { className: 'lookHead' }, elem('b', { textContent: title }), box);
}

function lookCheck(label, tip, on, change)
{
  const box = elem('input', { type: 'checkbox', checked: on });

  box.onchange = () => change(box.checked);

  return elem('label', { title: tip }, label, box);
}

function lookSlider(label, tip, value, min, max, step, change)
{
  const input = elem('input', { type: 'range', min, max, step, value });
  const out = elem('output', { textContent: value });

  input.oninput = () => (out.textContent = input.value);
  input.onchange = () => change(+input.value);

  return elem('label', { title: tip }, label, input, out);
}

// A colour swatch, with a button back to the default once it has been changed.
function lookColor(label, resetTip, rgb, fallback, change)
{
  const pick = elem('input', { type: 'color', value: rgbHex(rgb ?? fallback) });

  pick.onchange = () => change(hexRgb(pick.value));

  return elem('label', {}, label, pick, ...(rgb ? [iconButton('undo', resetTip, () => change(undefined))] : []));
}

// section: null for the whole panel, 'fog' or 'sky' for the Scene panel's settings buttons. With a cutscene open, the fog rows are the
// cutscene's own entry in its level's environment.json.
function lookPanel(section = null)
{
  const cutKind = section === 'fog' && cut?.fogKind && cut.fogDir ? cut.fogKind : null;
  const dir = cutKind ? cut.fogDir : selected;
  const box = elem('div', { className: 'levelRules look' });
  const path = ENV_PATH(rulesFolderOf(dir));
  const shows = (s) => !section || section === s;

  // reload: false for what only this panel and the flight area box show, so the view isn't rebuilt.
  const changeEnv = async (label, change, reload = true) => {
    const doc = envParse(await virtualText(path));

    change(doc);
    await editText(path, envWrite(doc), label);

    if (reload)
      await (cutKind ? refreshView() : reloadLevel(dir));

    await render();
  };

  // Drops a section that holds no settings, so an untouched level stays exactly the game's.
  const setFog = (key, value) => changeEnv('Fog', (doc) => {
    if (cutKind)
    {
      doc.cutscenes = { ...doc.cutscenes, [cutKind]: { ...doc.cutscenes?.[cutKind], [key]: value } };

      if (Object.values(doc.cutscenes[cutKind]).every((v) => v === undefined))
        delete doc.cutscenes[cutKind];

      if (!Object.keys(doc.cutscenes).length)
        delete doc.cutscenes;

      return;
    }

    doc.fog = { ...doc.fog, [key]: value };

    if (Object.values(doc.fog).every((v) => v === undefined))
      delete doc.fog;
  });

  const setClouds = (key, value) => changeEnv('Clouds', (doc) => (doc.clouds = { ...doc.clouds, [key]: value }));

  const render = async () => {
    const [dv, doc] = await Promise.all([rom.read(dir + '/dat'), virtualText(path).then(envParse)]);
    const water = datWaterGet(dv);

    const setWater = (patch, label) => editAsset(dir + '/dat', (b) => datWaterSet(b, { ...datWaterGet(b), ...patch }), label).then(() => reloadLevel(dir)).then(render);

    const own = cutKind ? doc.cutscenes?.[cutKind] : doc.fog;
    const fogStart = own?.start ?? doc.fog?.start ?? (levelFog?.frac ?? 0.9);
    const clouds = doc.clouds;
    const windX = clouds?.wind?.[0] ?? 0;
    const windZ = clouds?.wind?.[1] ?? 0;
    const speed = Math.round(Math.hypot(windX, windZ) * 10) / 10;
    const heading = Math.round((Math.atan2(windZ, windX) * 180 / Math.PI + 360) % 360);
    const setWind = (spd, deg) => setClouds('wind', [+(spd * Math.cos(deg * Math.PI / 180)).toFixed(3), +(spd * Math.sin(deg * Math.PI / 180)).toFixed(3)]);

    // Unset, the game thins fog that starts close and moves the rest out (FogReach::Auto).
    const ownReach = own?.reach ?? doc.fog?.reach;
    const reach = selectOf(FOG_REACH, ownReach && ownReach !== 'auto' ? ownReach : (fogStart < 0.85 ? 'thin' : 'scale'));

    reach.onchange = () => setFog('reach', reach.value);

    const parts = [];

    if (water && !section)
    {
      parts.push(lookSection('Water', water.on, (on) => setWater({ on }, 'Water')));

      if (water.on)
        parts.push(
          lookSlider('Water level', 'How high the water comes up the terrain; anything lower becomes water', -water.level, -126, 128, 1, (v) => setWater({ level: -v }, 'Water level')),
          lookSlider('Wave height', 'Stock levels use 2 to 4', water.waves, 0, 12, 1, (v) => setWater({ waves: v }, 'Wave height')),
          lookSlider('Wave speed', 'Stock levels use 0.5 or 0.75', +water.speed.toFixed(2), 0.1, 2, 0.05, (v) => setWater({ speed: v }, 'Wave speed')),
          lookCheck('Solid water', 'The player crashes into the water instead of flying under it', doc.solidWater ?? !!modLevelOf(dir), (on) =>
            changeEnv('Solid water', (d) => (d.solidWater = on === !!modLevelOf(dir) ? undefined : on), false)
          )
        );
    }

    const { from: sunFrom, up: sunUp, strength, changed } = await levelSun(dir);
    const setSun = (from, up, s, label) => setLevelSun(dir, { from, up, strength: s }, label).then(() => reloadLevel(dir)).then(render);
    const resetSun = () => setLevelSun(dir, null, 'Sun').then(() => reloadLevel(dir)).then(render);

    if (!section)
      parts.push(
        elem('div', { className: 'lookHead' }, elem('b', { textContent: 'Sun' }), ...(changed ? [iconButton('undo', 'Back to the level\'s own sun', resetSun)] : [])),
        lookSlider('Direction', 'Where the sun is, in degrees round the map', sunFrom, 0, 359, 1, (v) => setSun(v, sunUp, strength, 'Sun direction')),
        lookSlider('Height', 'Degrees above the horizon: low suns give long shadows', sunUp, 5, 90, 1, (v) => setSun(sunFrom, v, strength, 'Sun height')),
        lookSlider('Strength', 'Against the level\'s own sun: 1 is as the game has it', strength, 0, 2, 0.05, (v) => setSun(sunFrom, sunUp, v, 'Sun strength'))
      );

    const levelColor = doc.fog?.color ?? (levelFog ? hexRgb('#' + levelFog.color.getHexString()) : [128, 128, 128]);

    // In a cutscene, a fog change at the playhead: a Fog clip, edited in the event inspector.
    const addChange = cutKind && cut.file
      ? [iconButton('add', 'Add a fog change at the playhead', () => cutAddEventAt(24, Math.round(cut.t * cut.file.frames)))]
      : [];

    if (shows('fog'))
      parts.push(
        ...(section && !cutKind ? [] : [elem('div', { className: 'lookHead' }, elem('b', { textContent: cutKind ? 'Cutscene fog' : 'Fog' }), ...addChange)]),
        lookSlider('Fog starts at', 'How far out the fog begins, as a share of the view distance', +fogStart.toFixed(2), 0.1, 0.95, 0.05, (v) => setFog('start', v)),
        elem('label', { title: 'What the fog does when the player raises the draw distance' }, 'Far view', reach),
        lookColor('Fog colour', cutKind ? 'Back to the level\'s fog colour' : 'Back to the level\'s own colour', own?.color, levelColor, (c) => setFog('color', c))
      );

    // Light shafts: the haze of the level's light preset (roguesq_lights.json). Changing a game preset saves this mod's copy of it by name.
    const lvNum = /\/lv_[0-9a-z]$/.test(stockDir(dir)) ? parseInt(stockDir(dir).slice(-1), 36) : -1;

    if (section === 'fog' && lvNum >= 0)
    {
      await readLights();

      const hazed = lightsAll().find((q) => !q.mesh && !q.sprite && q.level === lvNum && q.haze);
      const haze = hazed?.haze ?? { amount: 0, range: 8000 };

      const setHaze = async (key, value) => {
        await readLights();

        let p = lightsAll().find((q) => !q.mesh && !q.sprite && q.level === lvNum && q.haze);

        if (!p)
          lightsDoc.presets.push(p = { name: `haze_${rulesFolderOf(dir)}`, enabled: true, level: lvNum, haze: { amount: 0, range: 8000 }, lights: [] });

        p.haze = { ...p.haze, [key]: value };

        if (value === undefined)
          delete p.haze[key];

        await writeLights('Light shafts');
        await render();
      };

      const amount = lookSlider('Amount', 'How much sunlit haze shows the light shafts; 0 is none', haze.amount, 0, 0.9, 0.05, (v) => setHaze('amount', v));
      const sun = haze.color?.map((c) => Math.round(Math.min(1, c) * 255));

      amount.querySelector('input').name = 'hazeAmount';
      parts.push(
        elem('div', { className: 'lookHead' }, elem('b', { textContent: 'Light shafts' })),
        amount,
        lookSlider('Reach', 'How far from the camera the haze builds up, in game units', haze.range, 2000, 16000, 500, (v) => setHaze('range', v)),
        lookColor('Haze colour', 'Back to the level\'s sun colour', sun, [255, 236, 200], (c) => setHaze('color', c && c.map((v) => +(v / 255).toFixed(3))))
      );
    }

    // Battle above Taloraan (level 10) draws its clouds whatever environment.json says, so there the box is on and cannot be cleared.
    const ownClouds = lvNum === 10;

    if (shows('sky'))
    {
      const head = lookSection('Clouds', !!clouds || ownClouds, (on) => changeEnv('Clouds', (d) => (on ? (d.clouds = {}) : delete d.clouds)));

      if (ownClouds)
        Object.assign(head.querySelector('input'), { disabled: true, title: 'This level always has its clouds' });

      parts.push(head);
    }

    if ((clouds || ownClouds) && shows('sky'))
    {
      const pinned = clouds?.altitude !== undefined;
      const pin = elem('input', { type: 'checkbox', checked: pinned, title: 'Keep the clouds at one height, for levels with ground. Off, they stay around the player, as on Taloraan' });

      pin.onchange = () => setClouds('altitude', pin.checked ? -20 : undefined);

      parts.push(
        lookSlider('Wind speed', 'How fast the clouds drift; 0 is still', speed, 0, 20, 0.5, (v) => setWind(v, heading)),
        lookSlider('Wind direction', 'Degrees around the map', heading, 0, 359, 1, (v) => setWind(speed, v)),
        elem('label', { title: pin.title }, 'Fixed height', pin)
      );

      if (pinned)
        parts.push(lookSlider('Cloud height', 'Higher is further up', -clouds.altitude, -100, 200, 1, (v) => setClouds('altitude', -v)));

      parts.push(lookColor('Cloud colour', 'Back to the tan Taloraan colour', clouds?.tint, [182, 140, 87], (c) => setClouds('tint', c)));
    }

    if (section)
      return box.replaceChildren(...parts);

    // Until a side is changed every side uses the level's own inset; then all four are kept in environment.json.
    const inset = datFlightInset(dv);
    const insets = doc.bounds ?? [inset, inset, inset, inset];
    const [W, H] = mapSize();
    const setBounds = (b) => changeEnv('Flight area', (d) => (b ? (d.bounds = b) : delete d.bounds), false);
    const side = (label, k) => lookSlider(label, 'How far in from this edge of the map the craft is turned back', insets[k], 0, (k < 2 ? W : H) - insets[k ^ 1] - 2, 0.5, (v) => setBounds(insets.map((x, i) => (i === k ? v : x))));

    parts.push(
      elem('div', { className: 'lookHead' }, elem('b', { textContent: 'Flight area' }), ...(doc.bounds ? [iconButton('undo', 'Back to the level\'s own', () => setBounds(undefined))] : [])),
      side('X min side', 0),
      side('X max side', 1),
      side('Z min side', 2),
      side('Z max side', 3)
    );

    box.replaceChildren(...parts);

    if (!$('lookPanel').hidden && lookPanelDir === dir)
      showFlightArea(insets, setBounds);
  };

  liveRuleViews.add({ box, render });
  render();

  return box;
}

// The open level's flight area with its side handles, outside the Water, fog and clouds panel too (on = false hides it).
async function flightAreaShow(on)
{
  if (!on)
    return showFlightArea(null);

  const dir = selected;
  const path = ENV_PATH(rulesFolderOf(dir));
  const own = datFlightInset(await rom.read(dir + '/dat'));
  const doc = envParse(await virtualText(path));

  if (selected !== dir)
    return;

  // Nothing else in the view shows the flight area, so the box as dragged is the whole update.
  showFlightArea(doc.bounds ?? [own, own, own, own], async (b) => {
    const d = envParse(await virtualText(path));

    d.bounds = b;
    await editText(path, envWrite(d), 'Flight area');
    rulesChanged();
  });
}

const LOOK_TITLES = { fog: 'Fog', sky: 'Sky' };
let lookShown = null;

function openLookPanel(section = null)
{
  lookPanelDir = selected;
  lookShown = section;
  $('lookPanel').querySelector('.rulesPanelHead b').textContent = LOOK_TITLES[section] ?? 'Water, fog and clouds';
  $('lookBody').replaceChildren(lookPanel(section));
  $('lookPanel').hidden = false;

  // From a Scene panel button it opens just above that panel, clear of the cutscene timeline; the panel's own button keeps its place.
  const p = $('lookPanel');
  const home = p.offsetParent.getBoundingClientRect();
  const s = $('scene').getBoundingClientRect();

  Object.assign(p.style, section
    ? { top: 'auto', bottom: `${home.bottom - s.top + 8}px`, right: `${home.right - s.right}px` }
    : { top: '', bottom: '', right: '' });
}

// The Scene panel's settings buttons beside the Fog and Skybox eyes: a second click closes them.
const lookToggle = (section) => () => ($('lookPanel').hidden || lookPanelDir !== selected || lookShown !== section ? openLookPanel(section) : closeLookPanel());

$('fogVal').parentElement.append(Object.assign(iconButton('more', 'Fog settings', lookToggle('fog')), { id: 'fogMore', type: 'button' }));
$('skyPick').after(Object.assign(iconButton('more', 'Sky settings', lookToggle('sky')), { id: 'skyMore', type: 'button' }));

setEditIcon($('btnLook'), 'globe');
$('btnLook').append('Water, fog and clouds…');
$('btnLook').removeAttribute('aria-label');

const closeLookPanel = () => {
  $('lookPanel').hidden = true;
  showFlightArea(null);
};

$('btnLook').onclick = lookToggle(null);
setEditIcon($('lookClose'), 'close');
$('lookClose').onclick = closeLookPanel;

// ---- Opening crawls (mod/assets/crawl/<name>/crawl.json): the crawl of the level being edited. A stock chapter level's (0, 5, 10,
// 15) is the mod's replacement for that chapter; a mod level's is the crawl its levels.json names. Until the first edit the game's (or
// the template's) crawl shows, and that edit makes the file. Its backdrop and fly-by craft are the chapter's unless it has its own image.
const CRAWL_FILE = /^mod\/assets\/crawl\/([^/]+)\/crawl\.json$/;
const crawlBackdrop = (name) => `mod/assets/crawl/${name}/backdrop`;
const crawlDat = (name) => `mod/assets/crawl/${name}/dat`;
const CHAPTER_OF = { 0: 0, 5: 1, 10: 2, 15: 3 };
const ROMAN = ['I', 'II', 'III', 'IV'];
let crawlFontData = null;
let crawlKeySel = null;

async function modCrawls() {
  const out = [];

  for (const p of edits.keys()) {
    const m = CRAWL_FILE.exec(p);
    const text = m && (await virtualText(p));

    if (text)
      out.push({ name: m[1], ...crawlParse(text) });
  }

  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const hasBytes = (path) => rom.read(path).then((d) => d.byteLength > 0, () => false);

// The crawl a level opens, or null (a stock level without a chapter, a mod level set to none): { dir, name (its file, or the one the
// first edit makes; manifest names are 15 characters), exists, c, base (the stock planet: backdrop and craft), replaces, level, label }.
async function levelCrawl(dir, adding = false)
{
  const ml = modLevelOf(dir);
  const n = ml ? ml.template : parseInt(dir.split('/lv_')[1], 36);
  const chapter = CHAPTER_OF[n];
  const crawls = await modCrawls();
  const stock = chapter != null ? stockCrawls(frontText)[chapter] : null;
  const blank = { chapter: '', title: '', body: '', planet: chapter ?? 0, base: chapter ?? 0, replaces: -1, camera: [] };
  const baseOf = (c) => (c.planet === 'own' ? c.base : c.planet);

  if (!ml) {
    if (chapter == null)
      return null;

    const mine = crawls.filter((c) => c.replaces === chapter).at(-1);

    return {
      dir,
      name: mine?.name ?? `chapter_${chapter + 1}`,
      exists: !!mine,
      c: mine ?? { ...blank, ...stock },
      base: mine ? baseOf(mine) : chapter,
      replaces: chapter,
      level: null,
      label: `Chapter ${ROMAN[chapter]}`
    };
  }

  if (ml.crawl === false && !adding)
    return null;

  const named = typeof ml.crawl === 'string' ? crawls.find((c) => c.name === ml.crawl) : null;
  const inline = ml.crawl && typeof ml.crawl === 'object' ? ml.crawl : null;

  if (!named && !inline && !stock && !adding)
    return null;

  const c = named ?? (inline ? { ...blank, ...inline, planet: inline.planet ?? 0 } : (stock ? { ...blank, ...stock } : blank));
  const taken = new Set(crawls.map((x) => x.name));
  const stem = ml.folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 15);
  let name = named?.name ?? stem;

  for (let i = 2; !named && taken.has(name); i++)
    name = stem.slice(0, 15 - String(i).length - 1) + '_' + i;

  return { dir, name, exists: !!named, c, base: baseOf(c), replaces: -1, level: ml, label: ml.title };
}

// One undo step: more() writes the crawl's own files first, then crawl.json (made on the first edit; planet "own" while it has its own
// backdrop) and, for a mod level, its levels.json entry naming it.
async function saveCrawl(ctx, label, change = {}, more = null) {
  await historyGroup(`Crawl ${ctx.label}: ${label}`, async () => {
    if (more)
      await more();

    const own = await hasBytes(crawlBackdrop(ctx.name));

    await editText(CRAWL_PATH(ctx.name), crawlWrite({
      ...ctx.c,
      ...change,
      planet: own ? 'own' : ctx.base,
      base: ctx.base,
      replaces: ctx.replaces
    }), `Crawl ${ctx.label}: ${label}`);

    if (ctx.level && ctx.level.crawl !== ctx.name) {
      const levels = modLevelsParse(await virtualText(MOD_LEVELS));
      const x = levels.find((l) => l.folder === ctx.level.folder);

      if (x)
      {
        x.crawl = ctx.name;
        await editText(MOD_LEVELS, modLevelsWrite(levels), `Crawl ${ctx.label}: ${label}`);
        await applyModLevels();
      }
    }
  });

  crawlsChanged();
}

// A backdrop from any image the browser opens, scaled to cover 640 x 128; encodeJpeg writes it the way the game's JFIF decoder reads.
async function importCrawlBackdrop(ctx)
{
  const pick = elem('input', { type: 'file', accept: 'image/*' });

  const f = await new Promise((res) => {
    pick.onchange = () => res(pick.files[0]);
    pick.click();
  });

  if (!f)
    return;

  const img = await createImageBitmap(f);
  const cv = new OffscreenCanvas(640, 128);
  const cx = cv.getContext('2d');
  const k = Math.max(640 / img.width, 128 / img.height);

  cx.drawImage(img, (640 - img.width * k) / 2, (128 - img.height * k) / 2, img.width * k, img.height * k);

  const jpeg = encodeJpeg(cx.getImageData(0, 0, 640, 128).data, 640, 128);

  await saveCrawl(ctx, 'backdrop', {}, () => editAsset(crawlBackdrop(ctx.name), () => jpeg, `Crawl ${ctx.label}: backdrop`));
}

// The right-click card for the backdrop: it is a texture like any other.
function crawlBackdropCard()
{
  const ctx = cut?.crawl?.ctx;

  if (!ctx)
    return null;

  const own = cut.crawl.ownBackdrop;
  const path = own ? crawlBackdrop(ctx.name) : `data/backdrop/planet_${ctx.base}`;
  const download = async () => saveBlob(new Blob([u8(await rom.read(path))], { type: 'image/jpeg' }), `${ctx.name}_backdrop.jpg`);

  return {
    title: 'Backdrop',
    rows: [
      ['Image', `640x128 JPEG, ${own ? 'this crawl\'s own' : `${CRAWL_PLANETS[ctx.base]} (backdrop/planet_${ctx.base})`}`],
      ['Shown', 'behind the 3D from the pan down, rising with the camera']
    ],
    actions: [
      ['Download image', 'The backdrop as a JPEG', download],
      [
        'Replace texture from image…',
        'Scaled to cover 640 x 128; Export mod saves it',
        () => importCrawlBackdrop(ctx)
      ],
      ...(own ? [[
        'Use the game\'s backdrop',
        `Back to ${CRAWL_PLANETS[ctx.base]}`,
        () => saveCrawl(ctx, 'game backdrop', {}, () => editAsset(crawlBackdrop(ctx.name), () => new Uint8Array(0), `Crawl ${ctx.label}: game backdrop`))
      ]] : [])
    ]
  };
}

async function crawlFontOf() {
  if (!crawlFontData)
  {
    const f = crawlFont(romBytes, await rom.read('data/fonts/starwars50'));
    const cv = new OffscreenCanvas(f.cell, f.cell * f.glyphs.size);
    const img = new ImageData(f.cell, f.cell * f.glyphs.size);

    // I4, two pixels a byte (high nibble first), as alpha on the crawl's colour (235, 205, 105; 0x800CD4F8).
    for (let i = 0; i < img.width * img.height; i++) {
      const v = ((f.pixels[i >> 1] ?? 0) >> (i & 1 ? 0 : 4)) & 15;

      img.data.set([235, 205, 105, v * 17], i * 4);
    }

    cv.getContext('2d').putImageData(img, 0, 0);
    crawlFontData = { ...f, sheet: cv };
  }

  return crawlFontData;
}

// After any crawl write (and undo): the open crawl is rebuilt where the playhead was.
function crawlsChanged() {
  if (cut?.crawl)
    showCrawl(cut.crawl.which, { t: cut.t, playing: cut.playing });
}

// The crawl window: its text (its camera and routes are edited with the cutscene pencil, in the cutscene inspector and the view).
function openCrawlPanel(ctx)
{
  const c = ctx.c;
  const box = elem('div', { className: 'crawlEdit' });
  const save = (label, change) => saveCrawl(ctx, label, change);
  const chapter = elem('input', { value: c.chapter, placeholder: 'Chapter V' });
  const title = elem('input', { value: c.title, placeholder: 'THE ICE MOON' });
  const body = elem('textarea', { value: c.body, rows: 6 });
  const note = elem('small', { className: 'shotNote' });

  const gaps = () => {
    const bad = crawlFontGaps(chapter.value + title.value + body.value);

    note.textContent = bad.length ? `The crawl font cannot draw ${bad.join(' ')}; they are left out.` : '';
  };

  chapter.oninput = title.oninput = body.oninput = gaps;
  chapter.onchange = () => save('chapter', { chapter: chapter.value.trim() });
  title.onchange = () => save('title', { title: title.value.trim() });
  body.onchange = () => save('text', { body: body.value.trim() });
  gaps();

  const planet = selectOf(CRAWL_PLANETS.map((n, i) => [i, n]), ctx.base, { title: 'The backdrop (unless it has its own image) and the fly-by ships' });

  planet.onchange = () => {
    ctx.base = +planet.value;
    save('planet', {});
  };

  const status = ctx.exists ? `${ctx.label}: this mod's crawl (${ctx.name})` : `${ctx.label}: the game's crawl. Editing it makes a copy in this mod`;
  const textRow = stacked(fld('Text', body, 'Wrapped to the crawl width. An empty line starts a paragraph'));

  textRow.classList.add('crawlText');
  box.append(elem('small', {
    className: 'shotNote',
    textContent: status
  }), fld('Planet', planet), stacked(fld('Chapter', chapter, 'Small line above the title, can be empty')), stacked(fld('Title', title)), textRow, note);
  $('crawlBody').replaceChildren(box);
  $('crawlPanel').hidden = false;
  placeCrawlPanel();
}

// Beside the cutscene timeline when there is room, else below it (as the cutscene inspector) and left of the inspector while that is
// open, unless dragged by its title.
let crawlPos = stored('rs64.crawlPos', null);

function placeCrawlPanel()
{
  const p = $('crawlPanel');

  if (p.hidden)
    return;

  const main = p.parentElement.getBoundingClientRect();
  const tl = $('cutPanel').getBoundingClientRect();
  const beside = $('cutPanel').hidden || tl.right + 10 + p.offsetWidth <= main.right - 10;
  const ins = $('cutInspector').hidden ? null : $('cutInspector').getBoundingClientRect();
  const left = crawlPos ? THREE.MathUtils.clamp(crawlPos.x, 0, Math.max(0, main.width - p.offsetWidth)) : (ins ? Math.max(0, ins.left - main.left - p.offsetWidth - 10) : null);
  const top = crawlPos ? THREE.MathUtils.clamp(crawlPos.y, 0, Math.max(0, main.height - 80)) : (beside ? 10 : tl.bottom - main.top + 8);

  Object.assign(p.style, {
    top: `${top}px`,
    left: left == null ? '' : `${left}px`,
    right: left == null ? '' : 'auto',
    maxHeight: `${main.height - top - 10}px`
  });
}

new ResizeObserver(placeCrawlPanel).observe($('cutPanel'));

// The window keeps the size it was dragged to (resizing it writes its inline size).
// The event list window keeps the size it was dragged to (its corner sets the inline size).
const linksSize = stored('rs64.linksSize', null);

if (linksSize)
  Object.assign($('linksPanel').style, { width: `${linksSize.w}px`, height: `${linksSize.h}px` });

new ResizeObserver(() => {
  const p = $('linksPanel');

  if (!p.hidden && p.style.height)
    store('rs64.linksSize', { w: p.offsetWidth, h: p.offsetHeight });
}).observe($('linksPanel'));

const crawlSize = stored('rs64.crawlSize', null);

if (crawlSize)
  Object.assign($('crawlPanel').style, { width: `${crawlSize.w}px`, height: `${crawlSize.h}px` });

new ResizeObserver(() => {
  const p = $('crawlPanel');

  if (!p.hidden && p.style.height)
    store('rs64.crawlSize', { w: p.offsetWidth, h: p.offsetHeight });
}).observe($('crawlPanel'));

const crawlHead = $('crawlPanel').querySelector('.rulesPanelHead');
crawlHead.title = 'Drag to move, double-click to put it back';
dragByHead(crawlHead, $('crawlPanel'), 'rs64.crawlPos', (p) => (crawlPos = p), placeCrawlPanel);

setEditIcon($('crawlClose'), 'close');
$('crawlClose').onclick = () => ($('crawlPanel').hidden = true);

// The game measures roaming in 3D, so a ground unit gets only the slice of the ball at ground level; flyers and probe droids use the whole ball.
function roamGroundNote(it)
{
  if (!it.roamUsers?.some((u) => GROUND_NPCS.has(u.sub)) || !(it.radius > 0))
    return '';

  const dy = Math.abs(levelHeight(it.pos[0], it.pos[2]) - it.pos[1]);
  const reach = Math.sqrt(Math.max(it.radius ** 2 - dy ** 2, 0));

  if (reach >= it.radius * 0.9)
    return '';

  const textContent = reach
    ? `The ground is ${dy.toFixed(1)} units from this area's centre, so ground units here can only roam ${reach.toFixed(1)} of its ${it.radius.toFixed(1)} units. Move the centre to ground level to use all of it.`
    : `The ground is ${dy.toFixed(1)} units from this area's centre, past its ${it.radius.toFixed(1)} unit radius, so ground units here will keep turning back. Move the centre to ground level.`;

  return elem('small', { className: 'shotNote', textContent });
}

// A trigger area's reach (record +0x1C, in level units): how close what sets it off has to come.
const TRIGGER_RADIUS = 0x1C;

function setTriggerRadius(bytes, it, r)
{
  const out = bytes.slice();

  new DataView(out.buffer).setFloat32(it.offset + TRIGGER_RADIUS, r);

  return out;
}

function triggerRadiusRow(it)
{
  const inp = elem('input', { type: 'number', min: 0.5, step: 0.5, value: +(it.radius ?? 0).toFixed(2), title: 'How close it has to come, in level units' });

  inp.onchange = () => {
    const r = parseFloat(inp.value);

    if (Number.isFinite(r) && r > 0)
      editItem(it, (b) => setTriggerRadius(b, it, r), `Radius: ${it.name || 'trigger'} -> ${r}`);
  };

  return elem('label', {}, 'Radius ', inp);
}

// Which of the music panel's collapsible parts are open, so an edit (which rebuilds the panel) doesn't close them.
const musicOpen = {};

function musicDetails(key, summary, ...children)
{
  return elem('details', { open: !!musicOpen[key], ontoggle: (e) => (musicOpen[key] = e.target.open) }, elem('summary', { textContent: summary }), ...children);
}

const musicNames = (names) => {
  const list = [...names];

  return list.slice(0, 2).join(', ') + (list.length > 2 ? ` +${list.length - 2}` : '');
};

// What sets each mission flag and counter, by name, waves included, for picking a condition.
function levelConditionSources(dv, waves)
{
  const s = musicConditionSources(dv);

  for (const [wave, flag] of Object.entries(waves))
    (s.flags.get(flag) ?? s.flags.set(flag, new Set()).get(flag)).add(`'${wave}'`);

  return s;
}

// Picks a mission flag or counter by what sets it; one only the mission script sets has no name, so it shows its number.
function musicSourcePick(map, value, what, title, apply)
{
  const s = selectOf([
    [0, 'None'],
    ...[...map].sort((a, b) => a[0] - b[0]).map(([k, names]) => [k, musicNames(names)]),
    ['other', 'Other number…']
  ], value, { title }, (v) => `Mission script ${what} ${v}`);

  s.onchange = () => {
    if (s.value !== 'other')
      return apply(+s.value);

    const n = parseInt(prompt(`${what[0].toUpperCase() + what.slice(1)} number (1-128)`, value || 1), 10);

    if (n >= 1 && n <= 128)
      apply(n);
    else
      s.value = String(value);
  };

  return s;
}

// A music region's settings. With no trigger area it is a level setting that the mission script plays by number, so it shows just its songs.
function musicPanel(region)
{
  const box = elem('div', { className: 'musicPanel' });
  const dir = selected;
  const name = region.name || 'music region';
  const m = region.music;
  const cues = [[0, 'Stop music'], [1, 'Keep current song'], ...parseMusicCues(romBytes).cues.map((c) => [c.cue, c.name])];

  if (!m)
    return box;

  const set = (patch, label) => editItem(sel.it, (b) => musicZoneEdit(b, region, patch), `${label}: ${name}`);
  const row = (label, title, ...controls) => elem('div', { className: 'shotRow', title }, `${label} `, ...controls);

  const cue = (key, label, title) => {
    const s = selectOf(cues, m[key], { title }, (v) => `Unknown song ${v}`);

    s.onchange = () => set({ [key]: +s.value }, label);

    return row(label, title, s);
  };

  const number = (value, title, apply, props) => {
    const inp = elem('input', { type: 'number', step: 'any', value: +value.toFixed(3), title, ...props });

    inp.onchange = () => {
      const n = parseFloat(inp.value);

      if (Number.isFinite(n))
        apply(n);
    };

    return inp;
  };

  const seconds = (key, label, title) => row(label, title, number(m[key], title, (n) => set({ [key]: Math.max(n, 0) }, label), { min: 0 }));

  Promise.all([rom.read(dir + '/dat'), readWaves(dir)]).then(([dv, waves]) => {
    if (dir !== selected)
      return;

    const { flags, counters } = levelConditionSources(dv, waves);

    if (!region.musicTrigger)
    {
      box.append(...['enter', 'action', 'after', 'leave'].map((k, i) => cue(k, `Script song ${i + 1}`, 'The mission script plays this by number')));

      return;
    }

    const onOff = (value, title, apply) => {
      const s = selectOf([[1, 'is on'], [0, 'is off']], value, { title }, (v) => `equals ${v}`);

      s.onchange = () => apply(+s.value);

      return s;
    };

    const whenBelow = m.whenThreshold < 0;
    const whenCount = Math.abs(m.whenThreshold);
    const whenTitle = 'When the action song plays. With both set, both must hold; with neither, it never plays';

    const compare = selectOf([['ge', 'at least'], ['lt', 'below']], whenBelow ? 'lt' : 'ge', { title: whenTitle });

    compare.onchange = () => set({ whenThreshold: compare.value === 'lt' ? -Math.max(whenCount, 1) : whenCount }, 'Action song counter');

    const playsKind = m.hold > 0 ? 'time' : (m.loops === 1 ? 'forever' : (m.loops === 0 ? 'random' : 'loops'));
    const playsTitle = 'How long the entry song plays before the earlier song or the Then song takes over';

    const plays = selectOf([
      ['forever', 'Until the player leaves'],
      ['time', 'For some seconds'],
      ['loops', 'For some repeats'],
      ['random', 'For a random number of repeats']
    ], playsKind, { title: playsTitle });

    plays.onchange = () => set({
      forever: { hold: 0, loops: 1 },
      time: { hold: m.hold || 10, loops: 1 },
      loops: { hold: 0, loops: Math.max(m.loops, 2) },
      random: { hold: 0, loops: 0, loopsMax: Math.max(m.loopsMax, 2) }
    }[plays.value], 'Entry song length');

    const playsRow = row('Entry song plays', playsTitle, plays);

    if (playsKind === 'time')
      playsRow.append(number(m.hold, 'Seconds', (n) => set({ hold: Math.max(n, 0.01) }, 'Entry song length'), { min: 0 }));
    else if (playsKind === 'loops')
      playsRow.append(number(m.loops, 'Repeats', (n) => set({ loops: Math.max(Math.round(n), 2) }, 'Entry song length'), { min: 2, step: 1 }));
    else if (playsKind === 'random')
      playsRow.append(number(m.loopsMax, 'At most this many repeats', (n) => set({ loopsMax: Math.max(Math.round(n), 1) }, 'Entry song length'), { min: 1, step: 1 }));

    const more = [
      playsRow,
      ...(playsKind === 'loops' || playsKind === 'random' ? [cue('after', 'Then', 'Plays once the entry song has finished its repeats')] : []),
      row(
        'Enter fades',
        'Seconds to fade the old song out and the new one in',
        number(m.enterFadeOut, 'Old song out, seconds', (n) => set({ enterFadeOut: Math.max(n, 0) }, 'Entering fade'), { min: 0 }),
        number(m.enterFadeIn, 'New song in, seconds', (n) => set({ enterFadeIn: Math.max(n, 0) }, 'Entering fade'), { min: 0 })
      ),
      row(
        'Leave fades',
        'Seconds to fade the old song out and the new one in',
        number(m.leaveFadeOut, 'Old song out, seconds', (n) => set({ leaveFadeOut: Math.max(n, 0) }, 'Leaving fade'), { min: 0 }),
        number(m.leaveFadeIn, 'New song in, seconds', (n) => set({ leaveFadeIn: Math.max(n, 0) }, 'Leaving fade'), { min: 0 })
      ),
      seconds('reenter', 'Re-entry delay', 'Seconds after leaving before the region responds again'),
      row('Works for', 'The region removes itself after the player has left it this many times. 0 means it never does', number(m.uses, 'Times the player can leave. 0 means no limit', (n) => set({ uses: Math.max(Math.round(n), 0) }, 'Uses'), { min: 0, step: 1 }), ' leaves'),
      elem('label', { title: 'Entering cancels a timer another region started' }, elem('input', {
        type: 'checkbox',
        checked: m.restart !== 0,
        onchange: (e) => set({ restart: e.target.checked ? 1 : 0 }, 'Cancel timers')
      }), ' Cancels running timers'),
      row(
        'Active when',
        'The whole region does nothing until this holds',
        musicSourcePick(flags, m.gateFlag, 'flag', 'The whole region does nothing until this holds', (v) => set({
          gateFlag: v,
          gateValue: m.gateValue || 1
        }, 'Active when')),
        ...(m.gateFlag ? [onOff(m.gateValue, 'The value it must have', (v) => set({ gateValue: v }, 'Active when'))] : [])
      ),
      row(
        'Active when count',
        'The whole region does nothing until this counter reaches the number',
        musicSourcePick(counters, m.gateCounter, 'counter', 'The whole region does nothing until this counter reaches the number', (v) => set({ gateCounter: v }, 'Active when')),
        ...(m.gateCounter ? [
          ' at least ',
          number(m.gateAtLeast, 'The number to reach', (n) => set({ gateAtLeast: Math.round(n) }, 'Active when'), { step: 1 })
        ] : [])
      )
    ];

    box.append(
      cue('enter', 'On enter', 'What happens to the music when the player enters the inner box'),
      cue('action', 'Action song', 'Replaces the song while the condition below holds'),
      row(
        'When',
        whenTitle,
        musicSourcePick(flags, m.whenFlag, 'flag', whenTitle, (v) => set({ whenFlag: v, whenValue: m.whenValue || 1 }, 'Action song condition')),
        ...(m.whenFlag ? [onOff(m.whenValue, whenTitle, (v) => set({ whenValue: v }, 'Action song condition'))] : [])
      ),
      row(
        'When count',
        whenTitle,
        musicSourcePick(counters, m.whenCounter, 'counter', whenTitle, (v) => set({ whenCounter: v }, 'Action song condition')),
        ...(m.whenCounter ? [
          compare,
          number(whenCount, whenTitle, (n) => set({ whenThreshold: (whenBelow ? -1 : 1) * Math.max(Math.round(n), whenBelow ? 1 : 0) }, 'Action song counter'), { min: 0, step: 1 })
        ] : [])
      ),
      seconds('linger', 'Linger', 'Seconds the action song keeps playing after the player leaves'),
      cue('leave', 'On leave', 'Keep current song brings back the song from before the player entered'),
      ...musicMarginRows(region),
      musicDetails('more', 'More', ...more)
    );
  });

  return box;
}

// The Exit margin stays as typed for the session; a side's offset is always its real gap minus the margin, so shipped regions stay exact.
const musicMargins = new Map();
const MUSIC_SIDES = ['-X', '+X', '-Z', '+Z'];

function musicMarginRows(region)
{
  const trigger = region.musicTrigger;
  const key = `${selected}/${region.index}`;
  const margin = musicMargins.get(key) ?? musicMargin(region, trigger, ...mapSize());
  const gaps = musicGaps(region, trigger);
  const offsets = gaps.map((g) => g - margin);
  const name = region.name || 'music region';

  const write = (m, next, label) => {
    const box = musicRegionBox(region, trigger, next.map((g) => Math.max(g, 0)));

    musicMargins.set(key, m);

    return editItem(sel.it, (b) => {
      const dv = dvOf(b);

      box.pos.concat(box.size).forEach((v, a) => dv.setFloat32(region.offset + (a < 3 ? 0x10 : 0x1C) + a * 4, v));
    }, label);
  };

  const field = (value, title, apply) => {
    const inp = elem('input', { type: 'number', step: 0.25, value: +value.toFixed(3), title });

    inp.onchange = () => {
      const n = parseFloat(inp.value);

      if (Number.isFinite(n))
        apply(n);
    };

    return inp;
  };

  const setMargin = (n) => {
    const m = Math.max(n, 0);

    write(m, offsets.map((o) => m + o), `Exit margin: ${name} -> ${m}`);
  };

  const sides = MUSIC_SIDES.map((s, k) => elem('label', {}, `${s} `, field(offsets[k], `Added to the exit margin on the ${s} side`, (n) => write(margin, gaps.map((g, j) => (j === k ? margin + n : g)), `Side offset: ${name} ${s} -> ${n}`))));
  const custom = offsets.some((o) => Math.abs(o) > 0.005);

  return [
    elem('label', { title: 'How far past the inner trigger area the player must fly before the song stops' }, 'Exit margin ', field(margin, 'How far past the inner trigger area the player must fly before the song stops', setMargin)),
    musicDetails('sides', custom ? 'Side offsets (custom)' : 'Side offsets', elem('div', { className: 'musicSides' }, ...sides))
  ];
}

// ---- Sky picker: a level takes any stock sky (Skybox's button). A stock level's sky_<id> or a mod level's own sky file gets that sky's bytes. ----
const STOCK_SKIES = () => [...Array(19).keys()].map((n) => 'data/level/sky_' + n.toString(36)).filter((id) => rom.assets.has(id + '_HOB'));

// shortcut: drawn once a session from the files as they are then, so a sky replaced before the first open shows its new look; draw from the originals if that confuses.
const skyThumbs = new Map();

async function drawSkyThumb(id)
{
  const m = await loadModel(id);
  const mesh = buildObject(m.hob.objects[0], m, id, { tris: 0, verts: 0, parts: 0 });
  const stage = new THREE.Scene();

  skyMaterials(mesh);
  stage.add(mesh);
  mesh.updateWorldMatrix(true, true);

  const sphere = new THREE.Box3().setFromObject(mesh).getBoundingSphere(new THREE.Sphere());

  // From the dome's centre toward its horizon; game space is Y-down.
  const lens = new THREE.PerspectiveCamera(80, 1, sphere.radius * 0.01, sphere.radius * 4);

  lens.position.copy(sphere.center);
  lens.up.set(0, -1, 0);
  lens.lookAt(sphere.center.clone().add(new THREE.Vector3(1, -0.45, 0)));

  const target = new THREE.RenderTarget(THUMB_SIZE, THUMB_SIZE, { samples: 4 });

  renderOffscreen(stage, lens, target, false);

  return thumbFromTarget(target);
}

// The picker button shows the open level's sky as it is now; a later level's preview replaces an earlier one still drawing.
let skyPreviewFor = null;

async function showSkyPreview(id)
{
  skyPreviewFor = id;

  const url = await drawSkyThumb(id).catch(() => null);
  const button = $('skyPick');

  if (skyPreviewFor !== id)
    return url && URL.revokeObjectURL(url);

  URL.revokeObjectURL(button.dataset.preview ?? '');
  button.dataset.preview = url ?? '';
  button.style.backgroundImage = url ? `url(${url})` : '';
}

// A stock sky's bytes as the ROM has them, whatever the project changed.
const stockSkyBytes = async (path) => (edits.has(path) ? edits.get(path) : u8(await rom.read(path))).slice();

async function setLevelSky(dir, from)
{
  const to = levelSkyId(dir);

  await historyGroup(`Sky: ${missionNames[parseInt(from.split('sky_')[1], 36)] ?? from}`, async () => {
    for (const ext of ['_HOB', '_HMT'])
    {
      const bytes = await stockSkyBytes(from + ext);

      await editAsset(to + ext, () => bytes);
    }
  });

  await refreshView();
}

$('skyPick').onclick = async (e) => {
  e.preventDefault();

  const menu = $('skyMenu');
  const button = $('skyPick');
  const dir = selected;

  if (button.getAttribute('aria-expanded') === 'true')
  {
    menu.hidden = true;
    button.setAttribute('aria-expanded', false);

    return;
  }

  button.setAttribute('aria-expanded', true);

  const now = u8(await rom.read(levelSkyId(dir) + '_HOB'));
  const tiles = [];
  const pending = [];

  // Each sky shows its name until its picture is drawn, so the menu opens at once (drawing all of them the first time takes seconds).
  const picture = (tile, id) => tile.replaceChildren(elem('img', { src: skyThumbs.get(id), alt: '' }));

  for (const id of STOCK_SKIES())
  {
    const name = missionNames[parseInt(id.split('sky_')[1], 36)] ?? id;

    const tile = elem('button', {
      title: `${name}'s sky`,
      ariaLabel: `${name}'s sky`,
      className: sameBytes(now, await stockSkyBytes(id + '_HOB')) ? 'active' : ''
    });

    tile.append(elem('span', { textContent: name }));

    if (skyThumbs.get(id))
      picture(tile, id);
    else if (!skyThumbs.has(id))
      pending.push([tile, id]);

    tile.onclick = async () => {
      menu.hidden = true;
      button.setAttribute('aria-expanded', false);
      await setLevelSky(dir, id);
    };

    tiles.push(tile);
  }

  // Closed again (a second click, a click elsewhere) while the menu was being built.
  if (button.getAttribute('aria-expanded') !== 'true')
    return;

  menu.replaceChildren(...tiles);
  menu.hidden = false;

  const b = button.getBoundingClientRect();

  menu.style.left = `${Math.max(10, Math.min(b.left, innerWidth - menu.offsetWidth - 10))}px`;
  menu.style.top = `${Math.max(10, b.top - menu.offsetHeight - 6)}px`;

  for (const [tile, id] of pending)
  {
    if (!skyThumbs.has(id))
      skyThumbs.set(id, await drawSkyThumb(id).catch(() => null));

    if (skyThumbs.get(id))
      picture(tile, id);
  }
};

document.addEventListener('pointerdown', (e) => {
  if ($('skyPick').getAttribute('aria-expanded') === 'true' && !e.target.closest('#skyMenu, #skyPick'))
  {
    $('skyMenu').hidden = true;
    $('skyPick').setAttribute('aria-expanded', false);
  }
}, true);

// The flight area, drawn while the Water, fog and clouds panel is open: the craft is turned back at this box. insets are how far in from
// the map's min X, max X, min Z and max Z edges each side is; a handle in the middle of a side drags that side alone.
const flightMat = new THREE.LineBasicMaterial({ color: 0xff5a4a, depthTest: false, transparent: true });
const flightHandleMat = new THREE.MeshBasicMaterial({ color: 0xff5a4a, depthTest: false, transparent: true });
let flightArea = null;
let flightDrag = null;

// The map's edges (min X, max X, min Z, max Z): the yellow outline while Map size has sides dragged out, as the flight area is kept
// from the edges and follows them when the map grows.
function mapEdges()
{
  const [W, H] = mapSize();

  return mapSizing ? mapRect(mapSizing) : [0, W, 0, H];
}

// The ground height at x, z, from the nearest edge outside the map (where a grown map continues it).
function groundNear(x, z)
{
  const [W, H] = mapSize();

  return levelHeight(Math.min(Math.max(x, 0), W), Math.min(Math.max(z, 0), H));
}

function flightBox(insets)
{
  const [x0, x1, z0, z1] = mapEdges();

  return [x0 + insets[0], x1 - insets[1], z0 + insets[2], z1 - insets[3]];
}

function flightOutline(insets)
{
  const [x0, x1, z0, z1] = flightBox(insets);
  const at = (x, z) => new THREE.Vector3(x, groundNear(x, z) - 0.3, z);
  const ring = [];

  for (const [ax, az, bx, bz] of [[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]])
  {
    const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));

    for (let i = 0; i < n; i++)
      ring.push(at(ax + (bx - ax) * i / n, az + (bz - az) * i / n));
  }

  ring.push(ring[0].clone());

  return ring;
}

function placeFlightHandles()
{
  const [x0, x1, z0, z1] = flightBox(flightArea.insets);
  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;

  [[x0, mz], [x1, mz], [mx, z0], [mx, z1]].forEach(([x, z], k) => flightArea.handles[k].position.set(x, groundNear(x, z) - 0.3, z));
}

// insets null hides the box; save(insets) stores a finished drag.
function showFlightArea(insets, save)
{
  flightArea?.group.removeFromParent();
  flightArea = null;

  const world = root?.getObjectByName('markers')?.parent;

  if (!insets || !world || !Number.isFinite(mapSize()[0]))
    return;

  const group = new THREE.Group();
  const line = outlineLine(flightMat);

  setOutline(line, flightOutline(insets));
  line.renderOrder = 10;
  group.add(line);

  const handles = [0, 1, 2, 3].map((side) => {
    const h = new THREE.Mesh(cornerGeo, flightHandleMat);

    h.renderOrder = 10;
    h.userData.flightSide = side;
    group.add(h);

    return h;
  });

  world.add(group);
  flightArea = { group, line, handles, insets: insets.slice(), save };
  placeFlightHandles();
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !flightArea)
    return;

  const h = pick(e, flightArea.handles);

  if (!h)
    return;

  flightDrag = { side: h.object.userData.flightSide, y: h.object.position.y };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation();
}, true);
canvas.addEventListener('pointermove', (e) => {
  if (!flightDrag)
    return;

  e.stopImmediatePropagation();

  const r = canvas.getBoundingClientRect();

  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);

  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), root.localToWorld(new THREE.Vector3(0, flightDrag.y, 0)));
  const w = raycaster.ray.intersectPlane(plane, new THREE.Vector3());

  if (!w)
    return;

  const l = root.worldToLocal(w);
  const [x0, x1, z0, z1] = mapEdges();
  const ins = flightArea.insets;
  const side = flightDrag.side;
  const [lo, hi] = side < 2 ? [x0, x1] : [z0, z1];
  const span = hi - lo;
  const along = side < 2 ? l.x : l.z;
  const inset = side % 2 ? hi - along : along - lo;

  // A side stays on the map and at least 2 units (one cell) from the opposite side.
  ins[side] = Math.round(Math.min(Math.max(inset, 0), span - ins[side ^ 1] - 2) * 10) / 10;
  setOutline(flightArea.line, flightOutline(ins));
  placeFlightHandles();
}, true);
canvas.addEventListener('pointerup', (e) => {
  if (!flightDrag)
    return;

  e.stopImmediatePropagation();
  flightDrag = null;
  controls.enabled = true;
  flightArea.save(flightArea.insets.slice());
}, true);
setTool('translate');
setEditMode(null);
