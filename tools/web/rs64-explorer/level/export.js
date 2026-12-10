'use strict';

// Export mod: what changed, the files a mod ships, and the export dialog.
// Rules naming objects their level no longer has, as "level: name" lines (for the export warning).
async function brokenRuleLines()
{
  const out = [];

  for (const p of modDirty().filter((p) => /^mod\/assets\/level\/[^/]+\/rules\.(txt|json)$/.test(p)))
  {
    const folder = p.split('/')[3];
    const dir = 'data/level/' + folder;
    const items = await levelItems(dir);
    const text = await virtualText(p);

    for (const b of rulesBroken(p.endsWith('.txt') ? rulesScriptParse(text) : rulesParse(text), items, ruleExt))
      out.push(`${folder}: ${b.name}`);
  }

  return out;
}

// The export items: every changed path, with the menu file split into its entries (menuItemKeys).
async function exportItems()
{
  const paths = modDirty();

  if (!paths.includes(MENU_FILE))
    return paths;

  const doc = menuParse(await virtualText(MENU_FILE)).doc;

  return doc ? [...paths.filter((p) => p !== MENU_FILE), ...menuItemKeys(doc)] : paths;
}

// The mod's files, named relative to its folder: mod.json and one assets/<path>.bps per edited asset.
// keys (exportItems) picks what goes in; a mod level's .from copies go with levels.json (else with the first Levels change). meta: the description, version and authors set in the export dialog.
async function modFiles(id, name, keys = null, meta = {})
{
  const all = await exportItems();

  keys ??= all;

  const paths = keys.filter((k) => !/^(menu|page):/.test(k));
  const menuKeys = new Set(keys.filter((k) => /^(menu|page):/.test(k)));
  const firstLevels = all.find((k) => k === 'mod/levels.json') ?? all.find((k) => modChangeKind(k) === 'levels');

  const manifest = {
    game_id: 'rs64',
    id,
    display_name: name,
    description: meta.description || 'Made with the RS64 Explorer: ' + keys.map((p) => p.replace(/^(data|mod)\//, '')).join(', '),
    version: meta.version || '1.0.0',
    authors: meta.authors?.length ? meta.authors : ['RS64 Explorer'],
    minimum_recomp_version: '0.0.0',
  };

  const files = [{ name: 'mod.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n') }];

  for (const path of paths)
  {
    const now = await rom.read(path);

    if (path.startsWith('mod/')) {
      // A deleted crawl's files are left empty.
      if (now.byteLength)
        files.push({ name: path.slice(4), data: u8(now).slice() });

      continue;
    }

    // A level's painted textures are a new file, not a patch of one in the game.
    files.push(modAssetFile(path, path.endsWith('_PAINT') ? null : edits.get(path), u8(now)));
  }

  if (menuKeys.size)
  {
    const doc = menuParse(await virtualText(MENU_FILE)).doc;

    files.push({ name: MENU_FILE.slice(4), data: new TextEncoder().encode(menuWrite(menuWriteSubset(doc, (b) => menuKeys.has(menuItemKey(doc, b))))) });
  }

  // A mod level's files: copies of its template's (.from), patched by the .bps above when edited. A stock level's sky slot goes only when picked.
  for (const [path, from] of rom.aliases)
  {
    const stockSky = /^data\/level\/lv_[0-9a-z]+\/sky_H(OB|MT)$/.test(path);

    if (stockSky ? keys.includes(path) : !firstLevels || keys.includes(firstLevels))
      files.push({ name: `assets/${path.replace(/^data\//, '')}.from`, data: new TextEncoder().encode(from.replace(/^data\//, '') + '\n') });
  }

  return [...files, ...(await cutDerivedModelFiles(paths))];
}

const MENU_FILE = 'mod/roguesq_menu.json';
const KIND_LABEL = { levels: 'Levels', models: 'Models', audio: 'Audio', ui: 'UI', fonts: 'Fonts', other: 'Other' };

// (user, used) pairs between export items: a cutscene or level that shows a model the project changes, and menu entries that need
// each other (menuLinks). Found the way the scenes load their models: a cutscene actor as showCutscene, a level item as the level view.
async function exportLinks(items)
{
  const set = new Set(items);
  const out = [];
  const modelFiles = (id) => ['_HOB', '_HMT'].map((ext) => id + ext).filter((p) => set.has(p));
  const changedModels = new Set(items.filter((p) => modChangeKind(p) === 'models').map((p) => p.replace(/_(HOB|HMT)$/, '')));

  if (changedModels.size)
  {
    await cutScanPathModels();

    const index = await buildObjectIndex();

    for (const p of items.filter((x) => x.startsWith('data/cuts/')))
    {
      for (const a of parseCutscene(await rom.read(p)).actors)
      {
        const base = cutBase(a.name);
        const tabled = cutAsset(base).path && 'data/' + cutAsset(base).path;
        const id = cutPathModelId(a.name) ?? (tabled && rom.assets.has(tabled + '_HOB') ? tabled : index.get(base));

        for (const m of id && changedModels.has(id) ? modelFiles(id) : [])
          out.push([p, m]);
      }
    }

    for (const dir of new Set(items.map((p) => p.match(/^data\/level\/[^/]+/)?.[0]).filter(Boolean)))
    {
      const dv = await rom.read(dir + '/dat').catch(() => null);
      const mine = items.filter((p) => p.startsWith(dir + '/'));

      for (const it of dv ? parseDAT(dv).items : [])
      {
        const slot = it.type === 0 && it.sub === 0x06 && it.name.replace(/[*#]\d+$/, '');
        const sub = it.type === 0 && SUBTYPE_MODEL[it.sub]?.split('#')[0];
        const ids = [it.model && index.get(it.model), sub && 'data/' + sub, sub && `data/${sub}_hi`, slot && 'data/pl_crafts/' + slot, slot && index.get(slot)];

        for (const id of ids.filter((x) => x && changedModels.has(x)))
          for (const m of modelFiles(id))
            for (const p of mine)
              out.push([p, m]);
      }
    }
  }

  if (items.some((p) => /^(menu|page):/.test(p)))
    out.push(...menuLinks(menuParse(await virtualText(MENU_FILE)).doc));

  // Soft paint: a level's painted textures, its _TEX and its map only work together.
  for (const p of items.filter((x) => x.endsWith('_PAINT')))
    for (const other of [p.replace(/_PAINT$/, '_TEX'), p.replace(/_PAINT$/, '/hmp')].filter((x) => set.has(x)))
      out.push([p, other]);

  return [...new Map(out.map((l) => [l.join('\n'), l])).values()];
}

$('btnMod').onclick = async () => {
  const broken = await brokenRuleLines();

  if (broken.length && !confirm(`Some level rules name objects that are gone and will be skipped in the game:\n${broken.join('\n')}\n\nExport anyway?`))
    return;

  const items = await exportItems();
  const doc = await readJson(EXPORT_GROUPS, () => ({ groups: [], assign: {}, kindNames: {} }));
  const base = (projectHandle?.name ?? 'my-rs64-mod').replace(/\.rs64proj$/, '');
  const kindNames = Object.fromEntries(MOD_KINDS.map((k) => [k, doc.kindNames?.[k] ?? `${base} - ${KIND_LABEL[k]}`]));
  const plan = exportPlan(items, doc, await exportLinks(items), kindNames);

  if (!plan.length)
  {
    const name = prompt('Mod folder name (letters, digits and dashes)', base);

    if (name)
      await saveMods([{ name, keys: items }]);

    return;
  }

  exportDialog(items, doc, base);
};

const EXPORT_GROUPS = 'explorer/export-groups.json';
const modFolderId = (name) => name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'my-rs64-mod';

// One zip holding a folder per mod.
async function saveMods(mods)
{
  const files = [];

  for (const m of mods) {
    const id = modFolderId(m.name);

    for (const f of await modFiles(id, m.name, m.keys, m.meta))
      files.push({ name: `${id}/${f.name}`, data: f.data });
  }

  saveBlob(new Blob([zipStore(files)], { type: 'application/zip' }), `${mods.length === 1 ? modFolderId(mods[0].name) : modFolderId(mods[0].name.replace(/ - [^-]*$/, ''))}.zip`);
}

// The split export: a row per mod (exportPlan) with its name, change count and what it merged; each change can move to another group,
// "+ Group" adds one. Groups, assignments and renamed kind groups are kept in the project (EXPORT_GROUPS).
async function exportDialog(items, doc, base)
{
  const dlg = $('exportDialog') ?? document.body.appendChild(elem('dialog', { id: 'exportDialog' }));
  const links = await exportLinks(items);
  const skip = new Set();

  doc.groups ??= [];
  doc.assign ??= {};

  let allInOne = false;
  const kindNames = () => Object.fromEntries(MOD_KINDS.map((k) => [k, doc.kindNames?.[k] ?? `${base} - ${KIND_LABEL[k]}`]));
  const keyLabel = (k) => k.replace(/^menu:/, 'Menu button ').replace(/^page:/, 'Menu page ').replace(/^(data|mod)\//, '');

  const render = () => {
    const plan = exportPlan(items, doc, links, kindNames());
    const names = kindNames();
    const groupNames = [...new Set([...MOD_KINDS.map((k) => names[k]), ...doc.groups.map((g) => g.name)])];

    const rows = plan.map((e) => {
      const tick = elem('input', { type: 'checkbox', checked: !skip.has(e.name), title: 'Export this mod' });

      tick.onchange = () => (tick.checked ? skip.delete(e.name) : skip.add(e.name));

      const name = elem('input', { value: e.name, title: 'The mod\'s name (its folder is made from it)' });

      name.onchange = () => {
        const kind = MOD_KINDS.find((k) => names[k] === e.name);
        const g = doc.groups.find((x) => x.name === e.name);

        if (!name.value.trim() || groupNames.includes(name.value))
          return render();

        if (kind)
          doc.kindNames = { ...doc.kindNames, [kind]: name.value };

        if (doc.meta?.[e.name])
        {
          doc.meta[name.value] = doc.meta[e.name];
          delete doc.meta[e.name];
        }

        if (g) {
          g.name = name.value;

          for (const k of Object.keys(doc.assign))
            if (doc.assign[k] === e.name)
              doc.assign[k] = name.value;
        }

        render();
      };

      const list = elem('div', { className: 'exportKeys' }, ...e.keys.map((k) => {
        const pick = elem('select', { title: 'Which mod this change goes in' }, ...groupNames.map((n) => new Option(n, n)));

        pick.value = groupNames.includes(doc.assign[k]) ? doc.assign[k] : names[modChangeKind(k)];

        pick.onchange = () => {
          doc.assign[k] = pick.value;
          render();
        };

        return elem('div', null, elem('span', { textContent: keyLabel(k) }), pick);
      }));

      const more = elem('details', null, elem('summary', { textContent: `${e.keys.length} change${e.keys.length > 1 ? 's' : ''}` }), list);
      const note = e.merged.length ? elem('small', {
        className: 'shotNote',
        textContent: `${e.name} uses changes from ${e.merged.join(', ')}: they export as one mod.`
      }) : '';

      const del = doc.groups.some((g) => g.name === e.name) && iconButton('delete', 'Remove this mod (its changes go back to the mod for their kind)', () => {
        doc.groups = doc.groups.filter((g) => g.name !== e.name);
        render();
      });

      // What the MODS page shows for it: kept in the project, empty keeps the defaults.
      const meta = doc.meta?.[e.name] ?? {};
      const desc = elem('input', { value: meta.description ?? '', placeholder: 'Description', title: 'Shown on the in-game MODS page' });
      const ver = elem('input', { value: meta.version ?? '1.0.0', size: 7, title: 'Version, like 1.2.0' });
      const by = elem('input', { value: (meta.authors ?? []).join(', '), placeholder: 'Authors', title: 'Who made it, separated by commas' });

      const saveMeta = () => {
        ver.setCustomValidity(/^\d+\.\d+\.\d+$/.test(ver.value.trim()) ? '' : 'A version is three numbers, like 1.2.0');
        ver.reportValidity();

        doc.meta = {
          ...doc.meta,
          [e.name]: {
            description: desc.value.trim(),
            version: ver.validity.valid ? ver.value.trim() : (meta.version ?? '1.0.0'),
            authors: by.value.split(',').map((a) => a.trim()).filter(Boolean)
          }
        };
      };

      desc.onchange = ver.onchange = by.onchange = saveMeta;

      const info = elem('div', { className: 'exportMeta' }, desc, ver, by);

      return elem('div', { className: 'exportRow' }, elem('div', { className: 'exportHead' }, tick, name, del || ''), info, note, more);
    });

    const addGroup = elem('button', { textContent: '+ Mod', title: 'Add another mod to export, then move changes into it' });

    addGroup.onclick = () => {
      const n = prompt('Name of the new mod');

      if (!n || groupNames.includes(n))
        return;

      doc.groups.push({ name: n });
      render();
    };

    const one = elem('input', { type: 'checkbox', checked: allInOne });

    one.onchange = () => {
      allInOne = one.checked;
      render();
    };

    const go = elem('button', { textContent: 'Export', title: 'Download the mods as one zip' });
    const cancel = elem('button', { textContent: 'Cancel' });

    cancel.onclick = () => dlg.close();

    go.onclick = async () => {
      const picked = plan.filter((e) => !skip.has(e.name));

      if (!picked.length)
        return;

      await editText(EXPORT_GROUPS, JSON.stringify(doc, null, 1), 'Export groups');
      dlg.close();

      // shortcut: one mod made of all the rows takes the first row's details; give it its own row if modders want them separate.
      const withMeta = picked.map((e) => ({ ...e, meta: doc.meta?.[e.name] }));

      await saveMods(allInOne ? [{ name: base, keys: picked.flatMap((e) => e.keys), meta: withMeta[0].meta }] : withMeta);
    };

    dlg.replaceChildren(elem('h3', { textContent: plan.length > 1 ? 'Export mods' : 'Export mod' }),
      plan.length > 1 ? elem('small', {
        className: 'shotNote',
        textContent: 'Each kind of change exports as its own mod, so players can turn them on separately. Changes that need each other stay in one mod.'
      }) : '',
      ...rows, elem('div', { className: 'exportFoot' }, addGroup, plan.length > 1 ? elem('label', null, one, ` All in one mod (${base})`) : '', elem('span', { className: 'spacer' }), cancel, go));
  };

  render();

  if (!dlg.open)
    dlg.showModal();
}

const GAME_EXE = 'RogueSquadron64Recomp.exe';
const PREVIEW_MOD = 'rs64-explorer-preview';
const PLAY_LINK_FILE = 'explorer-link.txt';

async function gameFolder()
{
  let dir = await idbKv('readonly', (s) => s.get('gameDir')).catch(() => null);

  if (dir && (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted')
    dir = null;

  if (dir)
    return dir;

  dir = await showDirectoryPicker({ id: 'rs64-game', mode: 'readwrite' });

  const hasExe = await dir.getFileHandle(GAME_EXE).then(() => true, () => false);
  const hasMods = await dir.getDirectoryHandle('mods').then(() => true, () => false);

  if (!hasExe && !hasMods)
    throw new Error(`Pick the folder that holds ${GAME_EXE} (for a build, build/Debug or build/Release)`);

  await idbKv('readwrite', (s) => s.put(dir, 'gameDir')).catch(() => {});

  return dir;
}

// The game's --boot-target for what is open: a cutscene file plays on its own, a level (or one of its sequences) starts its mission.
function bootTarget()
{
  const mc = modLevels.find((l) => selected === `cut:data/cuts/${l.folder}_intro` || selected === `cut:data/cuts/${l.folder}_extro`);

  if (mc)
    return `cutscene:${mc.id},${selected.endsWith('_intro') ? 0 : 1}`;

  const c = selected?.match(/^cut:data\/cuts\/id(\d+)_(intro|extro|special)$/);

  if (c)
    return `cutscene:${c[1]},${['intro', 'extro', 'special'].indexOf(c[2])}`;

  const ml = selectedLevel && modLevelOf(selected);

  if (ml)
    return `level:${ml.id}`;

  const lv = selectedLevel && selected.match(/\/lv_([0-9a-z])(:\d+)?$/);

  return lv ? `level:${parseInt(lv[1], 36)}` : '';
}

$('btnPlay').onclick = async () => {
  const st = $('playStatus');

  st.hidden = false;

  if (!window.showDirectoryPicker)
  {
    st.textContent = 'Writing into the game folder needs Chrome or Edge; use Export mod instead';

    return;
  }

  try {
    const dir = await gameFolder();
    const mods = await dir.getDirectoryHandle('mods', { create: true });

    // Rewritten from scratch so an edit that was undone leaves no patch behind.
    await mods.removeEntry(PREVIEW_MOD, { recursive: true }).catch(() => {});

    if (modDirty().length)
    {
      const root = await mods.getDirectoryHandle(PREVIEW_MOD, { create: true });

      for (const f of await modFiles(PREVIEW_MOD, 'RS64 Explorer preview'))
      {
        let d = root;
        const parts = f.name.split('/');

        for (const p of parts.slice(0, -1))
          d = await d.getDirectoryHandle(p, { create: true });

        const w = await (await d.getFileHandle(parts.at(-1), { create: true })).createWritable();

        await w.write(f.data);
        await w.close();
      }
    }

    const target = bootTarget();
    const cmd = `.\\${GAME_EXE}` + (target ? ` --boot-target=${target}` : '');
    const count = modDirty().length;
    const wrote = `${count ? `${count} edited asset${count > 1 ? 's' : ''} written to` : 'No edits; removed'} ${esc(dir.name)}\\mods\\${PREVIEW_MOD}.`;

    // The game writes "ready" in this file once it has registered its link. Until then the file asks it to.
    const link = await dir.getFileHandle(PLAY_LINK_FILE, { create: true });

    if ((await (await link.getFile()).text()).trim() === 'ready')
    {
      startingGame = true;
      location.href = `rs64recomp:${target}`;
      setTimeout(() => (startingGame = false), 1000);
      st.innerHTML = `${wrote}<br>Starting the game. If nothing opens, run this in ${esc(dir.name)}:<br><code>${esc(cmd)}</code>`;

      return;
    }

    await navigator.clipboard.writeText(cmd).catch(() => {});

    st.innerHTML = `${wrote}<br>Run this once in ${esc(dir.name)} (copied). After that, Play in game starts the game for you:<br><code>${esc(cmd)}</code>`;
  } catch (e) {
    st.textContent = e.name === 'AbortError' ? '' : e.message;
    st.hidden = e.name === 'AbortError';
  }
};
