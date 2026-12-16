'use strict';

// Level settings: mod levels and ships, the level image, objectives, and the What do you want to make? guide.
// ---- Mod levels (mod/levels.json): new levels that play as a stock template level, with copies of its files as their own ----
const MOD_LEVELS = 'mod/levels.json';
let modLevels = [];

// ---- Custom ships (mod/ships.json): new hangar ships that fly as a stock craft, with copies of its exterior model as their own ----
const MOD_SHIPS = 'mod/ships.json';
let modShips = [];

// Aliases every mod level's folder and intro/extro, and every ship's model, onto its template's files (and drops those of removed ones).
function applyModLevelsText(text, shipsText = null)
{
  modLevels = modLevelsParse(text);

  if (shipsText !== null)
    modShips = shipsParse(shipsText);

  const stock = [...rom.assets.keys()].filter((k) => !rom.aliases.has(k));
  const want = new Map([...stockSkyAliases(stock), ...modLevels.flatMap((l) => modLevelAliases(l, stock)), ...modShips.flatMap(shipAliases)]);

  for (const p of [...rom.aliases.keys()])
    if (want.get(p) !== rom.aliases.get(p))
      rom.unalias(p);

  for (const [p, from] of want)
    rom.alias(p, from);
}

const applyModLevels = async () => applyModLevelsText(await virtualText(MOD_LEVELS), await virtualText(MOD_SHIPS));
const modLevelOf = (dir) => modLevels.find((l) => dir === 'data/level/' + l.folder);

// The stock level a level directory plays as (its own for a stock level): per-level game data (textures, sky, fog) comes from it.
const stockDir = (dir) => {
  const l = dir && modLevelOf(dir);

  return l ? 'data/level/lv_' + l.template.toString(36) : dir;
};

// The sky model a level draws (its _HOB / _HMT): every level's own sky slot (stockSkyAliases, modLevelAliases), which reads as the stock sky
// until a pick fills it.
const levelSkyId = (dir) => dir + '/sky';

async function editModLevels(change, label) {
  const levels = modLevelsParse(await virtualText(MOD_LEVELS));

  change(levels);
  await editText(MOD_LEVELS, modLevelsWrite(levels), label);
  await applyModLevels();
}

const CRAFT = [
  ['xwing', 'X-wing'],
  ['ywing', 'Y-wing'],
  ['awing', 'A-wing'],
  ['vwing', 'V-wing'],
  ['speeder', 'Snowspeeder'],
  ['falcon', 'Millennium Falcon'],
  ['tie', 'TIE interceptor'],
  ['t16', 'T-16 Skyhopper'],
  ['naboo', 'Naboo starfighter']
];

// The level the CHICKEN passcode plays, where the player is an AT-ST; a mod level made from it plays the same way.
const AT_ST_LEVEL = 20;

// What a template brings that the new level cannot change (yet).
const TEMPLATE_NOTES = {
  [AT_ST_LEVEL]: 'you play as an AT-ST',
  0: 'opening crawl (chapter 1)',
  5: 'opening crawl (chapter 2)',
  10: 'opening crawl (chapter 3); no Y-wing or speeder',
  15: 'opening crawl (chapter 4)',
  16: 'no craft select (T-16), friendlies-saved medal',
  3: 'speeder only',
  6: 'speeder only',
  11: 'speeder only',
  18: 'speeder only',
  8: 'X-wing and Y-wing only',
  17: 'X-wing only'
};

// blank: only a player start on flat ground, with this level's look (sky, textures, music); give it objectives in the Objectives window.
async function newModLevel(fromDir, blank = false, named = null)
{
  const tmpl = parseInt(fromDir.split('/lv_')[1], 36);
  let title = named?.trim() ?? 'New level';

  for (let n = 2; !named && modLevels.some((l) => l.title === title); n++)
    title = `New level ${n}`;

  if (!title)
    return;

  let made;

  // A copy starts from the template's medal thresholds, a blank level from simple ones.
  const medals = blank ? undefined : medalInfo(await rom.read('data/medal_info'), tmpl);

  // A folder a deleted level of another template used would switch its files' contents outside the history, and its saved project wouldn't open.
  const tmplDir = `data/level/lv_${tmpl.toString(36)}/`;
  const taken = new Set([...rom.aliasSources].filter(([p, from]) => p.startsWith('data/level/') && !from.startsWith(tmplDir)).map(([p]) => p.split('/')[2]));

  await historyGroup(`New level: ${title}`, async () => {
    await editModLevels((levels) => levels.push((made = modLevelNew(levels, title, tmpl, medals, taken))), `New level: ${title}`);

    if (!blank)
      return;

    const dir = 'data/level/' + made.folder;

    await editAsset(dir + '/dat', (b) => datBlank(b), `Blank level: ${title}`);

    const dat = await rom.read(dir + '/dat');
    const water = datWaterGet(dat);

    // A walker level's ground is the AT-ST level's valley floor under its start: the walker cannot step onto ground higher than that.
    const start = tmpl === AT_ST_LEVEL ? parseDAT(dat).items.find((x) => x.name === 'player_StartPosition') : null;
    const at = start ? { x: start.pos[0], z: start.pos[2] } : null;

    await editAsset(dir + '/hmp', (b) => hmpFlat(b, water?.on ? water.level : null, at), `Flat ground: ${title}`);

    // Its intro and outro start blank (3 s on the template's opening camera), not the template's scenes; templates past 15 have none.
    for (const kind of ['intro', 'extro']) {
      const p = `data/cuts/${made.folder}_${kind}`;

      if (!rom.aliases.has(p))
        continue;

      await editAsset(p, (b) => {
        const f = parseCutscene(dvOf(b));

        cutBlank(f, 3);

        return writeCutscene(f);
      }, `Blank ${kind}: ${title}`);
    }
  });

  renderList();
  await showLevel('data/level/' + made.folder);

  // WebMCP names its levels and manages the view itself.
  if (!named)
    setEditMode('objects');

  return made;
}

// A voice-line picker: None, the level briefings, then every other line with audio (lines without a subtitle get the Audio tab's description, by speech index).
// A voice line's words in a picker: its subtitle, else what it is (the Audio tab's category and levels, by speech index).
function voiceOptionText(v, voiceMap)
{
  const words = (voiceWords(v) ?? '').trim();

  if (words)
    return words;

  const [cat, levels] = (globalThis.RS64_VOICE_CATS ?? {})[voiceMap[v]] ?? ['', []];

  return levels.length ? `(${cat.split(': ').pop()}, ${levels.map(lvName).join(', ')})` : (cat ? `(${cat})` : '(no subtitle)');
}

async function fillVoiceSelect(sel)
{
  sel.append(new Option('None', ''));

  const briefing = elem('optgroup');

  briefing.label = 'Level briefings';

  for (let v = 0x279; v <= 0x28B; v++)
    briefing.append(new Option(`${lvName('lv_' + (v - 0x279).toString(36))}: ${voiceWords(v) ?? ''}`.slice(0, 90), String(v)));

  const others = elem('optgroup');

  others.label = 'Other voice lines';

  const voiceMap = parseVoiceTable(romBytes, await rom.read('data/voice_TXT')).voiceMap;

  // Ids mapped to speech 0 (a one-frame silence) have no audio. Each shows the Audio tab's number (its speech entry), not the voice id it stores.
  for (let v = 0; v < 0x2F4; v++)
    if ((v < 0x279 || v > 0x28B) && voiceMap[v] && voiceLine(v))
      others.append(new Option(`${voiceMap[v]} ${voiceOptionText(v, voiceMap)}`.slice(0, 90), String(v)));

  sel.append(briefing, others);
}

// A sound picker: select made searchable, beside a button that plays its pick with play(value), or stops what is playing.
function soundPick(select, placeholder, play)
{
  const btn = iconButton('play', `Play the ${placeholder.toLowerCase()}`, () => (player ? stopAudio() : select.value !== '' && play(select.value)));

  return elem('div', { className: 'soundPick' }, searchable(select, placeholder), btn);
}

const playVoice = (v) => playVoiceIds([+v]);

async function playSong(id)
{
  const r = audioBank?.music.find((m) => m.index === +id);

  if (!r)
    return;

  await songStems(r);
  playRow(r);
}

// Import / Play / Remove for a recording the mod ships at path: any audio the browser decodes (.wav, .mp3, .ogg), stored as an 8 kHz
// MORT stream the game streams. onChange(has) runs after each change and once at the start.
function recordingControls(path, what, onChange)
{
  const note = elem('small', { className: 'shotNote' });

  const imp = elem('button', {
    textContent: 'Import recording…',
    title: `A .wav or .mp3 played instead of the ${what}'s voice line`
  });

  const play = elem('button', { textContent: 'Play', title: 'How it will sound in the game' });
  const remove = elem('button', { textContent: 'Remove' });

  const recording = async () => {
    const dv = await rom.read(path).catch(() => null);

    return dv?.byteLength ? u8(dv) : null;
  };

  const show = async () => {
    const m = await recording();

    play.hidden = remove.hidden = note.hidden = !m;
    note.textContent = m ? `Recording: ${((new DataView(m.buffer, m.byteOffset).getUint16(4) * 160) / 8000).toFixed(1)} s, played instead of the voice line.` : '';
    onChange(!!m);
  };

  imp.onclick = (e) => {
    e.preventDefault();

    const pick = elem('input', { type: 'file', accept: 'audio/*' });

    pick.onchange = async () => {
      const f = pick.files[0];

      if (!f)
        return;

      try {
        audioCtx ??= new AudioContext();

        const buf = await audioCtx.decodeAudioData(await f.arrayBuffer());
        const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * 8000)), 8000);
        const src = off.createBufferSource();

        src.buffer = buf;
        src.connect(off.destination);
        src.start();

        const pcm = Int16Array.from((await off.startRendering()).getChannelData(0), (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767));

        await editAsset(path, () => encodeMort(pcm), `Recording: ${what}`);
      } catch (err) {
        note.hidden = false;
        note.textContent = `Could not read ${f.name}: ${err.message}`;

        return;
      }

      await show();
    };

    pick.click();
  };

  play.onclick = async (e) => {
    e.preventDefault();

    const m = await recording();

    if (!m)
      return;

    const pcm = decodeMort(m, 0, m.length);

    audioCtx ??= new AudioContext();
    await audioCtx.resume();

    const b = audioCtx.createBuffer(1, pcm.length, 8000);

    b.getChannelData(0).set(Float32Array.from(pcm, (v) => v / 32768));

    const s = audioCtx.createBufferSource();

    s.buffer = b;
    s.connect(audioOut());
    s.start();
  };

  remove.onclick = async (e) => {
    e.preventDefault();
    await editAsset(path, () => new Uint8Array(0), `Remove recording: ${what}`);
    await show();
  };

  show();

  const row = elem('div', { className: 'recRow' });

  row.append(imp, play, remove);

  return { row, note };
}

const fld = (label, el, tip) => {
  const row = elem('label', { title: tip ?? '' });

  row.append(label, el);

  return row;
};

// Label centred above its field.
const stacked = (row) => (row.classList.add('stacked'), row);

// Level settings: title, briefing (text and voice), approved craft and medal thresholds, shown in SELECT LEVEL and the debrief.
// A level's own SELECT LEVEL picture: 320 x 200 in the game's JPEG layout, and a 160 x 100 mask.
let levelImageShow = null;

// The picture is read whole into the menu's memory, so it stays near the stock files' size (4.5 to 9 KB).
function levelImageJpeg(cv)
{
  const rgba = cv.getContext('2d').getImageData(0, 0, 320, 200).data;
  let jpeg = null;

  for (const q of [90, 75, 60, 45, 30])
  {
    jpeg = encodeJpeg(rgba, 320, 200, q);

    if (jpeg.length <= 10240)
      break;
  }

  return jpeg;
}

// The hologram's outline. A stock mask is cut to the shape of its own picture, so a custom one gets plain soft edges.
const levelMaskAt = (x, y) => THREE.MathUtils.smoothstep(Math.min(x, 159 - x, y, 99 - y), 3, 20);

function levelImageMask()
{
  const rgba = new Uint8ClampedArray(160 * 100 * 4);

  for (let y = 0; y < 100; y++)
    for (let x = 0; x < 160; x++)
    {
      rgba.fill(255 * levelMaskAt(x, y), (y * 160 + x) * 4, (y * 160 + x) * 4 + 3);
      rgba[(y * 160 + x) * 4 + 3] = 255;
    }

  return encodeJpeg(rgba, 160, 100, 75);
}

// Framing a level picture: the panels step aside and a frame shows the crop and the hologram's soft edge. Editing is off meanwhile, so a click only takes the shot.
let levelCompose = null;

function composeFit()
{
  const r = canvas.getBoundingClientRect();
  const p = $('composeFrame').parentElement.getBoundingClientRect();
  const s = Math.min(r.width / 320, r.height / 200);

  Object.assign($('composeFrame').style, {
    left: `${r.left - p.left + (r.width - 320 * s) / 2}px`,
    top: `${r.top - p.top + (r.height - 200 * s) / 2}px`,
    width: `${320 * s}px`,
    height: `${200 * s}px`
  });
}

function composeLevelImage(take)
{
  const mode = editMode;
  const back = sel?.o;
  const markers = root?.getObjectByName('markers');
  const shown = markers?.visible;
  const fade = new ImageData(160, 100);
  const fit = new ResizeObserver(composeFit);

  for (let y = 0; y < 100; y++)
    for (let x = 0; x < 160; x++)
      fade.data[(y * 160 + x) * 4 + 3] = 255 * (1 - levelMaskAt(x, y));

  $('composeFade').getContext('2d').putImageData(fade, 0, 0);
  select(null);
  setEditMode(null);

  if (markers)
    markers.visible = false;

  const end = () => {
    levelCompose = null;
    fit.disconnect();
    document.removeEventListener('keydown', key, true);
    document.body.classList.remove('composing');
    $('composeFrame').hidden = $('composeHint').hidden = true;

    if (markers)
      markers.visible = shown;

    setEditMode(mode);

    if (back)
      select(back);
  };

  const shoot = () => {
    const cv = viewAsLevelImage();

    end();
    take(cv);
  };

  // The flying keys still reach the view; undo and mode changes wait.
  const key = (e) => {
    if (e.code === 'Enter' || e.code === 'NumpadEnter')
      shoot();
    else if (e.code === 'Escape')
      end();
    else if (!e.ctrlKey && !e.metaKey && e.code !== 'Tab')
      return;

    e.preventDefault();
    e.stopPropagation();
  };

  levelCompose = { shoot };
  document.addEventListener('keydown', key, true);
  document.body.classList.add('composing');
  document.activeElement?.blur();
  $('composeFrame').hidden = $('composeHint').hidden = false;
  fit.observe(canvas);
  composeFit();
}

function levelImageCover(src, w, h)
{
  const cv = new OffscreenCanvas(320, 200);
  const k = Math.max(320 / w, 200 / h);

  cv.getContext('2d').drawImage(src, (320 - w * k) / 2, (200 - h * k) / 2, w * k, h * k);

  return cv;
}

// The view without markers, handles or selection boxes. WebGPU keeps the canvas image only until the frame is handed off, so it is drawn and copied in one go.
function viewAsLevelImage()
{
  const hide = [root?.getObjectByName('markers'), gizmo.getHelper(), selBox, hoverBox].filter((o) => o?.visible);

  hide.forEach((o) => (o.visible = false));
  renderer.render(scene, camera);

  const cv = levelImageCover(canvas, canvas.width, canvas.height);

  hide.forEach((o) => (o.visible = true));

  return cv;
}

function levelImageRow(l)
{
  const path = `mod/assets/level/${l.folder}/preview`;

  // The AT-ST level has no picture; the game shows Mos Eisley's in its place.
  const stock = `data/backdrop/level${l.template === AT_ST_LEVEL ? 0 : l.template}`;
  const img = elem('img', { className: 'levelImage', alt: 'The picture SELECT LEVEL shows' });

  const reset = iconButton('close', 'Back to the picture of the level it was copied from', async () => {
    await historyGroup(`${l.title}: copied picture`, async () => {
      await editAsset(path, () => new Uint8Array(0), 'Picture');
      await editAsset(path + 'alpha', () => new Uint8Array(0), 'Picture');
    });

    levelImageShow();
  });

  levelImageShow = async () => {
    const own = await hasBytes(path);
    const old = img.src;

    img.src = URL.createObjectURL(new Blob([u8(await rom.read(own ? path : stock))], { type: 'image/jpeg' }));
    URL.revokeObjectURL(old);
    reset.hidden = !own;
  };

  const save = async (cv, label) => {
    const jpeg = levelImageJpeg(cv);

    await historyGroup(`${l.title}: ${label}`, async () => {
      await editAsset(path, () => jpeg, 'Picture');
      await editAsset(path + 'alpha', levelImageMask, 'Picture');
    });

    levelImageShow();
  };

  const view = iconButton('camAdd', 'Frame the picture in the 3D view', () => composeLevelImage((cv) => save(cv, 'picture from the view')));

  const file = iconButton('open', 'Choose an image: it is cropped to fill the picture', async () => {
    const f = await pickImage();

    if (!f)
      return;

    const bmp = await createImageBitmap(f);

    await save(levelImageCover(bmp, bmp.width, bmp.height), 'picture from a file');
  });

  levelImageShow();

  return elem('div', { className: 'levelImageRow' }, img, view, file, reset);
}

async function modLevelDialog(dir)
{
  const l = modLevelOf(dir);

  if (!l)
    return void ($('levelPanel').hidden = true);

  const d = elem('div', { className: 'levelDialog' });
  const title = elem('input', { value: l.title, maxLength: 40 });
  const desc = elem('textarea', { value: l.description ?? '', rows: 4 });
  const fontNote = elem('small', { className: 'shotNote' });

  const checkFont = () => {
    const bad = [...new Set([...(title.value + desc.value).toUpperCase()].filter((c) => !/[A-Z0-9 \n!()_\-/\\,.:']/.test(c)))];

    fontNote.textContent = bad.length ? `The game's menu font cannot draw ${bad.join(' ')}; they are left out. Letters show in capitals.` : 'Letters show in capitals.';
  };

  title.oninput = desc.oninput = checkFont;
  checkFont();

  const voice = elem('select');

  await fillVoiceSelect(voice);
  voice.value = l.voice != null ? String(l.voice) : '';

  const useSub = elem('button', {
    textContent: 'Copy voiceline subtitles to Description',
    title: 'Stock descriptions are the exact words of their briefing line'
  });

  // Only offered when the chosen line has words to copy.
  const syncUseSub = () => (useSub.hidden = voice.disabled || !voice.value || !(voiceWords(+voice.value) ?? '').trim());

  voice.onchange = syncUseSub;
  syncUseSub();

  useSub.onclick = (e) => {
    e.preventDefault();

    if (voice.value)
      desc.value = (voiceWords(+voice.value) ?? '').trim();

    checkFont();
    d.dispatchEvent(new Event('change'));
  };

  // Its own briefing recording, played instead of the voice line.
  const { row: recRow, note: recNote } = recordingControls(`mod/assets/level/${l.folder}/brief`, 'briefing', (has) => {
    voice.disabled = has;
    syncUseSub();
  });

  const crafts = CRAFT.map(([k, name]) => {
    const c = elem('input', { type: 'checkbox', checked: (l.craft ?? []).includes(k) });

    return [k, c, elem('label', null, c, ' ' + name)];
  });

  const craftBox = elem('div', {
    className: 'craftGrid',
    title: 'Craft allowed on this level'
  }, ...crafts.map(([, , lab]) => lab));
  const tiers = ['bronze', 'silver', 'gold'];
  const cols = [['time', 'Time (min)', 0.5], ['kills', 'Kills', 1], ['accuracy', 'Accuracy %', 1], ['friendlies', 'Friendlies saved', 1]];

  const medals = elem('table', {
    className: 'medalGrid',
    title: 'A medal needs all of: time at most, the rest at least. '
      + (l.template === AT_ST_LEVEL ? 'Fill in every box: the AT-ST level has no thresholds to fall back on' : 'Empty keeps the template\'s thresholds')
  });

  medals.innerHTML = `<tr><th></th>${cols.map(([, h]) => `<th>${h}</th>`).join('')}</tr>`;

  const cells = tiers.map((t) => {
    const ins = cols.map(([k, , step]) => [k, elem('input', { type: 'number', min: 0, step, value: l.medals?.[t]?.[k] ?? '' })]);

    medals.append(elem('tr', null, elem('th', { textContent: t[0].toUpperCase() + t.slice(1) }), ...ins.map(([, i]) => elem('td', null, i))));

    return [t, ins];
  });

  // Opening crawl: the template's (0, 5, 10 and 15 have one), none, or its own, which the Cutscene list's Opening crawl edits.
  // Starting song: any song of the in-mission cue table (the template's by default).
  const cueTable = parseMusicCues(romBytes);
  const tmplSong = cueTable.cues.find((c) => c.song === cueTable.levelSongs[l.template]);

  const music = selectOf([
    ['', `The template's (${tmplSong?.name ?? '?'})`],
    ...songChoices()
  ], l.music ?? '', { title: 'Plays from the start of the mission' });

  const tmplCrawl = [0, 5, 10, 15].includes(l.template);
  const ownCrawl = l.crawl && l.crawl !== false;

  const crawlMode = selectOf([...(tmplCrawl ? [['tmpl', "The template's"]] : []), ['none', 'None'], ...(ownCrawl ? [['own', 'Its own']] : [])],
    ownCrawl ? 'own' : (l.crawl === false || !tmplCrawl ? 'none' : 'tmpl'), { title: 'Edit the crawl from the Cutscene list (Opening crawl): the first edit gives the level its own' });

  const crawlRow = fld(elem('b', { textContent: 'Opening crawl ' }), crawlMode);

  const del = elem('button', { title: 'Removes the level from the mod (its edited files stay in the project history)' });

  setEditIcon(del, 'delete');
  del.append('Delete level');
  del.removeAttribute('aria-label');

  const close = () => ($('levelPanel').hidden = true);

  del.onclick = async () => {
    if (!confirm(`Delete ${l.title}?`))
      return;

    close();
    await editModLevels((levels) => levels.splice(levels.findIndex((x) => x.folder === l.folder), 1), `Delete level: ${l.title}`);
    renderList();
    await showLevel(stockDir('data/level/lv_' + l.template.toString(36)));
  };

  const saveSettings = async () => {
    const m =Object.fromEntries(cells.map(([t, ins]) => [t, Object.fromEntries(ins.filter(([, i]) => i.value !== '').map(([k, i]) => [k, +i.value]))]));
    const hasMedals = tiers.every((t) => Object.keys(m[t]).length);
    const renamed = (title.value.trim() || l.title) !== modLevelOf(dir)?.title;

    await editModLevels((levels) => {
      const x = levels.find((y) => y.folder === l.folder);

      x.title = title.value.trim() || x.title;
      x.description = desc.value.trim();

      if (voice.value)
        x.voice = +voice.value;
      else
        delete x.voice;

      const craft = crafts.filter(([, c]) => c.checked).map(([k]) => k);

      if (craft.length)
        x.craft = craft;
      else
        delete x.craft;

      if (hasMedals)
        x.medals = m;
      else
        delete x.medals;

      if (crawlMode.value === 'none' && tmplCrawl)
        x.crawl = false;
      else if (crawlMode.value !== 'own')
        delete x.crawl;

      if (music.value)
        x.music = +music.value;
      else
        delete x.music;
    }, `Level settings: ${title.value.trim()}`);

    levelPanelKey = levelSettingsKey(modLevelOf(dir));

    if (renamed)
      renderList();
  };

  // Every field saves when it changes, one save at a time.
  d.addEventListener('change', () => (levelSaving = levelSaving.then(saveSettings)));

  const tmplNote = TEMPLATE_NOTES[l.template];
  const hr = () => elem('hr');

  // Saved medals are kept under the id, so it stays as the level was made.
  const idNote = elem('small', {
    id: 'levelId',
    className: 'shotNote',
    textContent: `Id: ${l.id}`,
    title: `Start it from the game's folder with --boot-target level:${l.id}`
  });

  d.append(...(tmplNote ? [elem('small', { className: 'shotNote', textContent: 'From its template it keeps: ' + tmplNote })] : []),
    stacked(fld('Title', title)), idNote, fontNote, stacked(fld('Description', desc, 'The SELECT LEVEL briefing text')), fld('Briefing voice ', voice, 'Played when the level is highlighted in SELECT LEVEL'), useSub, recRow, recNote, hr(),
    elem('b', { textContent: 'Picture' }), levelImageRow(l), hr(),
    // A walker level has no craft to approve: the player is the AT-ST.
    ...(l.template === AT_ST_LEVEL ? [] : [elem('b', { textContent: 'Approved craft' }), craftBox, hr()]),
    elem('b', { textContent: 'Medals' }), medals, hr(),
    crawlRow,
    hr(), fld(elem('b', { textContent: 'Starting song ' }), soundPick(music, 'Song', playSong)),
    hr(), elem('div', { className: 'actions' }));

  d.lastChild.append(del);
  closeObjectives();
  levelPanelDir = dir;
  levelPanelKey = levelSettingsKey(l);
  $('goalPanel').hidden = true;
  $('levelBody').replaceChildren(d);
  $('levelPanel').hidden = false;
}

const levelSettingsKey = (l) => JSON.stringify([l?.title, l?.description, l?.voice, l?.craft, l?.medals, l?.crawl, l?.music]);

// An undo or another tool changed the settings: rebuild, so a field can't save a stale value back.
function syncLevelSettings()
{
  if (!$('levelPanel').hidden)
    levelImageShow?.();

  if (!$('levelPanel').hidden && levelPanelDir === selected && levelSettingsKey(modLevelOf(selected)) !== levelPanelKey)
    modLevelDialog(selected);
}

setEditIcon($('levelClose'), 'close');
$('levelClose').onclick = () => ($('levelPanel').hidden = true);

// ---- Objectives of a mod level: a window beside the level that saves as things change; units are picked by clicking them in the view ----

const OBJ_GOALS = [
  ['destroy', 'Destroy units', 'Destroy the enemies'],
  ['reach', 'Reach an area', 'Reach the area'],
  ['protect', 'Protect a unit', 'Protect the unit'],
  ['survive', 'Survive for', 'Survive'],
  ['timelimit', 'Finish within', 'Finish in time']
];

const objDefaultText = (goal) => OBJ_GOALS.find(([k]) => k === goal)[2];
const objPicksUnits = (o) => o.goal === 'destroy' || o.goal === 'protect';
const objTargeted = (o) => objPicksUnits(o) || o.goal === 'reach';
const objWins = (o) => ['destroy', 'reach', 'survive'].includes(o.goal);
const objDone = (o) => o.text && (!objTargeted(o) || o.targets.length);
const objItemName = (it) => it.name || `${it.label ?? 'item'} ${it.index}`;

const objKeys = (rows) => JSON.stringify(rows.map((o) => [
  o.text,
  o.goal,
  objTargeted(o) ? [...o.targets].sort((a, b) => a - b) : o.seconds,
  o.voice,
  o.camera,
  o.recording,
  o.pauseVoice,
  o.pauseRecording
]));

// The level's saved objectives with their targets as DAT item indices. The kill count is left out so it is recounted from the targets.
async function readObjectives(dir)
{
  const dv = await rom.read(dir + '/dat');

  objItems = parseDAT(dv).items;

  return (modLevelOf(dir)?.objectives ?? []).map((o) => ({
    ...o,
    count: undefined,
    targets: objectiveTargets(dv, o).map((it) => objItems.findIndex((x) => x.offset === it.offset))
  }));
}

function syncObjNote()
{
  const done = objRows.filter(objDone);
  const bad = objRows.find((o) => !objDone(o) && o !== objPick?.row);
  let note = '';

  if (objPick?.row.goal === 'reach')
    note = 'Click a trigger area in the view, or make one with the add button. Esc cancels.';
  else if (objPick)
    note = 'Click units in the view to add or remove them. Esc when done.';
  else if (bad)
    note = `"${bad.text || 'An objective'}" isn't saved until it has ${bad.text ? 'a target' : 'text'}.`;
  else if (done.length && !done.some(objWins))
    note = 'Add a destroy, reach or survive objective too, or the mission cannot be won.';
  else if (!done.length)
    note = "Without objectives the level keeps its template's mission script.";

  $('objNote').textContent = note;
}

async function writeObjectives(dir)
{
  const l = modLevelOf(dir);
  const ready = objRows.filter(objDone);

  if (!l || dir !== objDir || (ready.length && !ready.some(objWins)))
    return;

  if (objKeys(await readObjectives(dir)) === objKeys(ready))
    return;

  let objectives = [];

  await historyGroup(`Objectives: ${l.title}`, async () => {
    await editAsset(dir + '/dat', (b) => {
      const r = objectivesApply(b, l.objectives, ready);

      objectives = r.objectives;
      b.set(r.bytes);
    });

    await editModLevels((levels) => {
      const x = levels.find((y) => y.folder === l.folder);

      if (objectives.length)
        x.objectives = objectives;
      else
        delete x.objectives;
    }, `Objectives: ${l.title}`);
  });

  rulesChanged();
}

// Saves run one at a time, each from the rows as they are by then.
function saveObjectives()
{
  const dir = objDir;

  syncObjNote();
  objSaving = objSaving.then(() => writeObjectives(dir)).catch((e) => ($('objNote').textContent = e.message));
}

// Gold boxes around the units the row being picked already has.
function showObjPicks()
{
  const picks = objPick ? editObjects().filter(([, x]) => objPick.row.targets.includes(objItems.findIndex((y) => y.offset === x.offset))) : [];

  picks.forEach(([o], k) => {
    if (!objBoxes[k])
    {
      objBoxes[k] = new THREE.BoxHelper(new THREE.Object3D(), 0xe8b84a);
      scene.add(objBoxes[k]);
    }

    boxAround(objBoxes[k], o);
  });

  for (const b of objBoxes.slice(picks.length))
    b.visible = false;
}

function objSetPick(p)
{
  const old = objPick;

  objPick = p;
  old?.draw();

  if (p) {
    stopPlacing();
    select(null);
    p.draw();
  }

  showObjPicks();
  syncObjNote();
}

function objToggleUnit(hit)
{
  const it = hit && editItemOf(hit);

  if (!it || !isUnit(it))
    return;

  const { row, draw } = objPick;
  const i = objItems.findIndex((x) => x.offset === it.offset);

  if (row.goal === 'protect')
    row.targets = row.targets[0] === i ? [] : [i];
  else
    row.targets = row.targets.includes(i) ? row.targets.filter((x) => x !== i) : [...row.targets, i];

  draw();
  showObjPicks();
  saveObjectives();
}

function objPickArea(e)
{
  let hit = pick(e, visibleMarkers())?.object;

  while (hit && !hit.userData.item)
    hit = hit.parent;

  const it = hit?.userData.item;

  if (it?.type !== 7 || !it.onEnter || it.pathEvent)
    return;

  const p = objPick;

  p.row.targets = [objItems.findIndex((x) => x.offset === it.offset)];
  objSetPick(null);
  p.refresh();
  saveObjectives();
}

function objectiveRow(o, pickNow = false)
{
  const l = modLevelOf(objDir);
  const row = elem('div', { className: 'objRow' });
  const text = elem('input', { value: o.text, placeholder: 'Shown in the pause menu', maxLength: 40 });
  const goal = selectOf(OBJ_GOALS, o.goal);
  const chips = elem('div', { className: 'objChips' });
  const pickZone = elem('select', { title: 'The area the player has to reach' });
  const camera = elem('select', { title: 'The game cuts to this camera position when the objective completes, or fails for protect and time limit' });
  const minutes = elem('input', { type: 'number', min: 0.25, step: 0.25, value: o.seconds ? o.seconds / 60 : 5, title: 'Minutes' });
  const minutesRow = fld('Minutes ', minutes);

  const fillZones = () => {
    const zones = objItems.map((it, i) => [i, objItemName(it), it]).filter(([, , it]) => it.type === 7 && it.onEnter);

    pickZone.replaceChildren(...selectOf([['', 'Pick an area…'], ...zones]).options);
    pickZone.value = o.goal === 'reach' ? String(o.targets[0] ?? '') : '';
  };

  const fillCameras = () => {
    const cams = objItems.filter((it) => it.type === 0 && it.sub === 0x26 && it.name).map((it) => [it.name, it.name]);

    camera.replaceChildren(...selectOf([['', 'None'], ...cams]).options);
    camera.value = cams.some(([c]) => c === o.camera) ? o.camera : '';
  };

  const pickBtn = iconButton('place', 'Pick in the view: click units to add or remove them', () => (objPick?.row === o ? objSetPick(null) : startPick()));
  const areaBtn = iconButton('place', 'Pick in the view: click the trigger area', () => (objPick?.row === o ? objSetPick(null) : startPick()));

  const draw = () => {
    const picked = objPicksUnits(o) ? o.targets.filter((i) => objItems[i]) : [];

    chips.replaceChildren(...picked.map((i) => {
      const chip = elem('button', { className: 'objChip', textContent: objItemName(objItems[i]), title: 'Remove from this objective' });

      chip.onclick = () => {
        o.targets = o.targets.filter((x) => x !== i);
        draw();
        showObjPicks();
        saveObjectives();
      };

      return chip;
    }));

    pickBtn.classList.toggle('on', objPick?.row === o);
    areaBtn.classList.toggle('on', objPick?.row === o);
  };

  const startPick = () => {
    if (objPicksUnits(o) && editMode !== 'objects')
      setEditMode('objects');

    objSetPick({ row: o, draw, refresh: () => row.refresh() });
  };

  // A Reach an area goal can make its own area where the view looks, set off by the player. It is the DAT's last item, so other picks keep their indices.
  const newArea = iconButton('add', 'New goal area: added where you are looking, set off by the player', async () => {
    objSetPick(null);
    await fillAddKinds();

    const src = addTemplates.get('tevent');
    const r = canvas.getBoundingClientRect();
    const at = cursorGround({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });

    if (!src || !at)
      return;

    await addItem(src, at.toArray());
    objItems = await levelItems(objDir);
    o.targets = [objItems.length - 1];
    fillZones();
    saveObjectives();
  });

  const unitBox = elem('div', { className: 'objTargets' }, pickBtn, chips);
  const zoneBox = elem('div', { className: 'objTargets' }, areaBtn, pickZone, newArea);

  const syncGoal = () => {
    unitBox.hidden = !objPicksUnits(o);
    zoneBox.hidden = o.goal !== 'reach';
    minutesRow.hidden = o.goal !== 'survive' && o.goal !== 'timelimit';
  };

  // A voice line, or the mod's own recording under a name of its own so removing an objective leaves the others' files alone.
  const speech = (voiceKey, recKey, prefix, what, tip, label) => {
    const voice = elem('select', { title: tip });
    const name = o[recKey] ?? `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

    fillVoiceSelect(voice).then(() => (voice.value = o[voiceKey] != null ? String(o[voiceKey]) : ''));

    voice.onchange = () => {
      o[voiceKey] = voice.value ? +voice.value : undefined;
      saveObjectives();
    };

    const rec = recordingControls(`mod/assets/level/${l.folder}/${name}`, what, (has) => {
      voice.disabled = has;

      if (has === !!o[recKey])
        return;

      o[recKey] = has ? name : undefined;
      o[voiceKey] = has || !voice.value ? undefined : +voice.value;
      saveObjectives();
    });

    return [fld(label, voice), rec.row, rec.note];
  };

  const remove = iconButton('delete', 'Remove objective', () => {
    if (objPick?.row === o)
      objSetPick(null);

    objRows.splice(objRows.indexOf(o), 1);
    row.remove();
    $('objAdd').hidden = false;
    saveObjectives();
  });

  text.onchange = () => {
    o.text = text.value.trim();
    saveObjectives();
  };

  // The line follows the goal until the modder writes their own.
  goal.onchange = () => {
    if (text.value === objDefaultText(o.goal))
      text.value = o.text = objDefaultText(goal.value);

    o.goal = goal.value;
    o.targets = [];
    o.seconds = +minutes.value * 60;
    syncGoal();
    fillZones();
    draw();

    if (objTargeted(o))
      startPick();
    else
      objSetPick(null);

    saveObjectives();
  };

  pickZone.onchange = () => {
    o.targets = pickZone.value === '' ? [] : [+pickZone.value];
    saveObjectives();
  };

  minutes.onchange = () => {
    o.seconds = +minutes.value * 60;
    saveObjectives();
  };

  camera.onchange = () => {
    o.camera = camera.value || undefined;
    saveObjectives();
  };

  row.refresh = () => {
    fillZones();
    fillCameras();
    draw();
  };

  const callout = elem('details', { className: 'objCallout' }, elem('summary', { textContent: 'Voice and camera' }),
    ...speech('voice', 'recording', 'obj', 'objective', 'Played (with its subtitle) when the objective completes, or fails for protect and time limit', 'When done '),
    fld('Camera ', camera),
    ...speech('pauseVoice', 'pauseRecording', 'pause', 'pause screen line', 'Read aloud when the pause screen comes to this objective', 'Pause screen '));

  row.append(text, goal, remove, unitBox, zoneBox, minutesRow, callout);
  row.refresh();
  syncGoal();

  if (pickNow)
    startPick();

  return row;
}

// Follows the level after a reload or undo. Unfinished rows have no saved form, so they carry over without targets, whose indices may have moved.
async function syncObjectives(force = false)
{
  const dir = selected;

  if (!force && (objDir !== dir || $('objPanel').hidden))
    return;

  const saved = await readObjectives(dir);
  const done = objRows.filter(objDone);

  if (force || objKeys(saved) !== objKeys(done))
  {
    const unfinished = objRows.filter((o) => !objDone(o) || !done.some(objWins)).map((o) => ({ ...o, targets: [] }));

    objSetPick(null);
    objRows = [...saved, ...unfinished];
    $('objList').replaceChildren(...objRows.map((o) => objectiveRow(o)));
    $('objAdd').hidden = objRows.length >= 4;
    syncObjNote();

    return;
  }

  for (const row of $('objList').children)
    row.refresh();

  showObjPicks();
}

async function openObjectives(dir = selected)
{
  if (objDir !== dir)
    objRows = [];

  objDir = dir;
  $('levelPanel').hidden = true;
  $('goalPanel').hidden = true;
  $('objPanel').hidden = false;
  await syncObjectives(true);
}

function closeObjectives()
{
  $('objPanel').hidden = true;
  objSetPick(null);
}

$('objAdd').onclick = () => {
  const o = { goal: 'destroy', text: objDefaultText('destroy'), seconds: 300, targets: [] };

  objRows.push(o);
  $('objList').append(objectiveRow(o, true));
  $('objAdd').hidden = objRows.length >= 4;
};

setEditIcon($('btnObjectives'), 'goals');
$('btnObjectives').append('Objectives…');
$('btnObjectives').removeAttribute('aria-label');
$('btnObjectives').onclick = () => ($('objPanel').hidden || objDir !== selected ? openObjectives() : closeObjectives());
setEditIcon($('objClose'), 'close');
$('objClose').onclick = closeObjectives;

// The marker legend stops above the scene panel, whatever height its buttons give it.
new ResizeObserver(() => document.documentElement.style.setProperty('--scene-h', $('scene').offsetHeight + 'px')).observe($('scene'));

function fillLevelButton()
{
  const b = $('btnLevelSettings');
  const dir = selectedLevel && !String(selected).startsWith('cut:') ? selected : null;

  $('btnBlankLevel').hidden = true;
  b.hidden = !dir || !(modLevelOf(dir) || /\/lv_[0-9a-ik]$/.test(dir));

  if (b.hidden)
    return;

  const keeps = TEMPLATE_NOTES[parseInt(dir.split('/lv_')[1], 36)];

  if (modLevelOf(dir)) {
    b.textContent = 'Level settings…';
    b.title = '';
  } else
  {
    setEditIcon(b, 'duplicate');
    b.append('New level from this one');
    b.removeAttribute('aria-label');
    b.title = `A full copy that plays this level's mission script, so keep the objects it uses${keeps ? `. It keeps: ${keeps}` : ''}`;
  }

  const levelOpen = () => !$('levelPanel').hidden && levelPanelDir === dir;

  b.onclick = () => (modLevelOf(dir) ? (levelOpen() ? ($('levelPanel').hidden = true) : modLevelDialog(dir)) : newModLevel(dir));

  const blank = $('btnBlankLevel');

  blank.hidden = !!modLevelOf(dir);

  if (!blank.firstChild?.tagName) {
    setEditIcon(blank, 'blank');
    blank.append('New blank level');
    blank.removeAttribute('aria-label');
  }

  const atSt = 'data/level/lv_' + AT_ST_LEVEL.toString(36);
  const walker = () => newModLevel(atSt, true);

  // The AT-ST level's own blank level is already a walker level.
  blank.onclick = () => (dir === atSt ? walker() : toggleAddMenu(blank, [
    ['Flying level', 'Your craft, with this level\'s sky, ground textures and music', () => newModLevel(dir, true)],
    ['Walker level', 'You walk an AT-ST, on the AT-ST level\'s ground and sky', walker]
  ]));
}

// ---------- What do you want to make? ----------

// Each goal opens where it starts and points at the control to use next, with its wiki guide.
const GUIDE_URL = (page) => `https://github.com/MikeSemicolonD/RogueSquadron64Recomp/wiki/${page}`;

const openLevel0 = async () => {
  setMode('levels');
  await showLevel('data/level/lv_0');
};

const GOALS = [
  {
    label: 'Make a new level',
    page: 'Make-a-Custom-Level',
    next: 'Pick New blank level (or New level from this one) under the list, then open Level settings… for its title and craft, and Objectives… in the edit panel for how it is won.',
    go: async () => (await openLevel0(), 'btnBlankLevel')
  },
  {
    label: 'Change a stock level',
    page: 'Make-a-Level-Mod',
    next: 'Pick a level in the list, then click the pencil to edit its ground, objects and events.',
    go: async () => (await openLevel0(), 'editTab')
  },
  {
    label: 'Repaint or replace a ship',
    page: 'Make-a-Model-Mod',
    next: 'Right-click a part to repaint it, or bring in your own model with Import model.',
    go: async () => {
      setMode('models');
      await showModel('data/pl_crafts/xwing');

      return 'btnImport';
    }
  },
  {
    label: 'Edit a cutscene',
    page: 'Make-a-Cutscene-Mod',
    next: 'Pick the intro or ending from the Cutscene list, then click the pencil on the timeline.',
    go: async () => (await openLevel0(), 'cutPick')
  },
  {
    label: 'Change the menus',
    page: 'Make-a-Menu-Mod',
    next: 'Pick a menu in the list, then add buttons or change what they do.',
    go: async () => {
      await menuRefreshPages();
      setMode('menus');

      return 'list';
    }
  }
];

function pointAt(id)
{
  const el = $(id);

  if (!el)
    return;

  el.scrollIntoView({ block: 'nearest' });
  el.classList.remove('pointHere');
  void el.offsetWidth;
  el.classList.add('pointHere');
}

function showGoals(goal = null)
{
  const p = $('goalPanel');

  const close = iconButton('close', 'Close', () => (p.hidden = true));

  p.replaceChildren(elem('div', { className: 'goalHead' }, elem('b', { textContent: goal ? goal.label : 'What do you want to make?' }), close));

  if (goal)
  {
    const back = elem('button', { className: 'linkBtn', textContent: 'Something else', onclick: () => showGoals() });

    p.append(elem('p', { textContent: goal.next }), elem('div', { className: 'goalFoot' }, elem('a', {
      href: GUIDE_URL(goal.page),
      target: '_blank',
      rel: 'noopener',
      textContent: 'Step-by-step guide'
    }), back));
  }
  else
    for (const g of GOALS)
      p.append(elem('button', {
        className: 'goalBtn',
        textContent: g.label,
        onclick: async () => {
          showGoals(g);
          pointAt(await g.go());
        }
      }));

  p.hidden = false;
}

setEditIcon($('goalsBtn'), 'goals');
$('goalsBtn').onclick = () => ($('goalPanel').hidden ? showGoals() : ($('goalPanel').hidden = true));
