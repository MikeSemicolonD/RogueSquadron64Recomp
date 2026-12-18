// What a mod ships beside its assets: light presets, menus, mod levels, ships and the export plan.
// One part of the Explorer's library: rs64assets.js runs the parts in order, each taking what it needs from L and adding its own to it.
(globalThis.RS64_PARTS ??= {}).mods = function (L)
{
  const {
    viewOf, parseDAT, splineAt, bytesOf, cstr, nearest, datRemoveItem, datAddItem, datNameItem, splineSetPoints, splinePoints
  } = L;

  // What an installed mod offers other menu mods: the setting keys and conditions its roguesq_menu.json uses, and its mod.json config options
  // as config:<mod id>:<option id> conditions. Its own @exports and config:<option id> keys only work inside that mod, so they are left out.
  function menuExtParse(menuText, manifestText, folder)
  {
    let manifest = {};

    try {
      manifest = JSON.parse(manifestText || '{}') ?? {};
    } catch {}

    const mod = String(manifest.id || folder);
    const out = [];
    const seen = new Set();
    const text = (v) => (typeof v === 'string' ? v : v?.en);

    const add = (kind, name, label) => {
      if (seen.has(kind + ' ' + name))
        return;

      seen.add(kind + ' ' + name);
      out.push({ kind, name, label: label || name, mod });
    };

    for (const b of menuParse(menuText || '').doc?.buttons ?? [])
    {
      const kind = b?.type ?? 'action';
      const key = kind !== 'submenu' && kind !== 'label' && b?.[kind];

      if (typeof key === 'string' && key && !key.startsWith('@') && !key.startsWith('config:'))
        add(kind, key, text(b.label) || text(b.label_on));

      for (const c of [b?.requires ?? []].flat())
      {
        const name = typeof c === 'string' ? c.replace(/^!/, '') : '';

        if (name && (!name.startsWith('config:') || name.indexOf(':', 7) > 0))
          add('condition', name);
      }
    }

    for (const o of Array.isArray(manifest.config_schema?.options) ? manifest.config_schema.options : [])
      if (o?.id)
        add('condition', `config:${mod}:${o.id}`, o.name);

    return out;
  }

  // ---- Split export: what kind of change a project path is (the export dialog's starting groups); null for explorer/ sidecars ----
  const MOD_KINDS = ['levels', 'models', 'audio', 'ui', 'fonts', 'other'];

  const MOD_KIND_RULES = [
    [/^explorer\//, null],
    [/^mod\/(roguesq_lights|ships)\.json$|^mod\/assets\/pl_crafts\//, 'models'],
    [/^mod\/lang\//, 'fonts'],
    [/^mod\/(roguesq_menu|menu_text)\.json$/, 'ui'],
    [/^mod\/(levels\.json|camera_shots\.txt|assets\/(level|crawl)\/)/, 'levels'],
    [/^data\/fonts\//, 'fonts'],
    [/^data\/(level|cuts|backdrop|frontend\/starwars)\/|^data\/medal_info$/, 'levels'],
    [/^data\/frontend\/hangar\//, 'models'],
    // A craft's HUD health icon (not the weapon, lock-on, radar or font images).
    [/^data\/ov\/(ov|1v)_(?!2_|font$|lock|mtarget$|mtrack$|player_id$|rdir$|target$|track$|wb$|wp$|bomb$)/, 'models'],
    [/^data\/(ov|frontend)\//, 'ui'],
    [/^data\/(reb_stuff|blueprints)\//, 'models'],
    [/^data\/(sound\/|speech|voice_TXT)/, 'audio'],
    [/^data\/(pl_crafts\/|weapons|weapon_spr\/|part_|gnrc_stuff\/|imp_stuff\/|lights_PAL)|_(IMGS|PAL|HOB|HMT|TM|ANM)$/, 'models'],
  ];

  // ---- Light presets (roguesq_lights.json): RT64's light preset library as the game reads it (docs/engine/debug-trace-env-vars.md) ----
  // A preset with a mesh lights every drawn part whose mesh-registry key matches, in that part's model space; one without is level lights in
  // HMP map space for its level (-1 outside missions, -2 or absent everywhere). Unknown fields round-trip.
  const LIGHTS_ANY_LEVEL = -2;

  const lightsParse = (text) => {
    const doc = text?.trim() ? JSON.parse(text) : {};

    doc.presets ??= [];

    for (const p of doc.presets)
      p.lights ??= [];

    return doc;
  };

  const lightsWrite = (doc) => JSON.stringify(doc, null, 4) + '\n';
  const hobMeshKey = (name, slot, node, j) => `${name}#s${slot}.p${node}.${j}`;

  // The object name in those keys, as rs64lights::meshKeyName: pl_crafts/rmobil's 7-node "vwing" is "rmobil" (the V-wing has 3 nodes).
  const meshKeyName = (name, nodes) => (name === 'vwing' && nodes === 7 ? 'rmobil' : name);

  // Same rule as PresetLights::meshMatches (rt64_preset_light.h): mesh is '|'-separated keys; one matches exactly, or the key extends it at a '#' or '.'.
  const lightsMeshMatches = (mesh, key) => !!mesh && mesh.split('|').some((m) => !!m && key.startsWith(m) && (key.length === m.length || key[m.length] === '#' || key[m.length] === '.'));

  // A new light's description; RT64 fills the rest (direction, spot cosines, specular) with its own defaults.
  const lightNew = (position, radius) => ({ position, diffuseColor: [1, 0.8, 0.5], attenuationRadius: radius, attenuationExponent: 2, shadowOffset: 0 });

  function modChangeKind(path) {
    if (/^(menu|page):/.test(path))
      return 'ui';

    const rule = MOD_KIND_RULES.find(([re]) => re.test(path));

    return rule ? rule[1] : 'other';
  }

  // Menu entries split by button: a front-end or pause button is menu:<id>; every entry of a custom page together is page:<name>.
  const menuPages = (doc) => new Set((doc.buttons ?? []).filter((b) => b.type === 'submenu' && b.page).map((b) => b.page));

  // A button without an id (allowed by the game) is keyed by its place in the file.
  function menuItemKey(doc, b, pages = menuPages(doc))
  {
    return pages.has(b.menu) ? 'page:' + b.menu : 'menu:' + (b.id ?? '#' + doc.buttons.indexOf(b));
  }

  function menuItemKeys(doc)
  {
    const pages = menuPages(doc);

    return [...new Set((doc.buttons ?? []).map((b) => menuItemKey(doc, b, pages)))];
  }

  // (user, used) pairs: a button anchored to or replacing another mod button, and a page to the button that opens it.
  function menuLinks(doc)
  {
    const pages = menuPages(doc);
    const byId = new Map((doc.buttons ?? []).map((b) => [b.id, b]));
    const out = [];
    const add = (a, b) => a !== b && !out.some(([x, y]) => x === a && y === b) && out.push([a, b]);

    for (const b of doc.buttons ?? [])
    {
      for (const t of [b.before, b.after, b.replace])
        if (byId.has(t))
          add(menuItemKey(doc, b, pages), menuItemKey(doc, byId.get(t), pages));

      if (b.type === 'submenu' && pages.has(b.page) && doc.buttons.some((x) => x.menu === b.page))
        add('page:' + b.page, menuItemKey(doc, b, pages));
    }

    return out;
  }

  // ---- Menu mods: roguesq_menu.json (docs/guides/adding-menus-and-buttons.md); layout mirrors rebuild_frontend_menu in src/game/menus/menu_config.cpp ----
  function menuParse(text) {
    if (!text.trim())
      return { doc: { buttons: [] }, error: null };

    try {
      const doc = JSON.parse(text);

      if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc.buttons !== undefined && !Array.isArray(doc.buttons)))
        return { doc: null, error: 'not a menu file: "buttons" must be a list' };

      return { doc: { ...doc, buttons: doc.buttons ?? [] }, error: null };
    } catch (e) {
      return { doc: null, error: e.message };
    }
  }

  // Top-level comment first, one button per line, as the hand-written files are.
  function menuWrite(doc)
  {
    const fmt = (v) => (Array.isArray(v) ? (v.length ? '[ ' + v.map(fmt).join(', ') + ' ]' : '[]') : (v && typeof v === 'object' ? line(v) : JSON.stringify(v)));
    const line = (o) => (Object.keys(o).length ? '{ ' + Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${fmt(v)}`).join(', ') + ' }' : '{}');
    const top = Object.entries(doc).filter(([k]) => k !== 'buttons').sort(([a], [b]) => (b === '//') - (a === '//'));
    const parts = top.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);

    parts.push('  "buttons": [' + (doc.buttons.length ? '\n' + doc.buttons.map((b) => '    ' + line(b)).join(',\n') + '\n  ]' : ']'));

    return '{\n' + parts.join(',\n') + '\n}\n';
  }

  // ids: a Set of button ids, or a function picking buttons.
  // Several menu files as one, as the game layers them (build_config): a later button with the same id replaces the earlier one in place,
  // id-less buttons are all kept, hides add up and a later title replaces an earlier one; other top-level fields come from the first that has them.
  function menuMerge(docs) {
    const out = {};
    const buttons = [];
    const at = new Map();
    const hide = {};
    const titles = {};

    for (const d of docs)
    {
      for (const [k, v] of Object.entries(d))
        if (!['buttons', 'hide', 'titles'].includes(k) && !(k in out))
          out[k] = v;

      for (const b of d.buttons ?? []) {
        if (b.id != null && at.has(b.id))
          buttons[at.get(b.id)] = b;
        else {
          if (b.id != null)
            at.set(b.id, buttons.length);

          buttons.push(b);
        }
      }

      for (const [m, list] of Object.entries(d.hide ?? {}))
        hide[m] = [...new Set([...(hide[m] ?? []), ...list])];

      Object.assign(titles, d.titles ?? {});
    }

    if (Object.keys(hide).length)
      out.hide = hide;

    if (Object.keys(titles).length)
      out.titles = titles;

    out.buttons = buttons;

    return out;
  }

  function menuWriteSubset(doc, ids)
  {
    const buttons = doc.buttons.filter(typeof ids === 'function' ? ids : (b) => ids.has(b.id));
    const menus = new Set(buttons.map((b) => b.menu));
    const out = {};

    if (doc['//'] !== undefined)
      out['//'] = doc['//'];

    const hide = Object.fromEntries(Object.entries(doc.hide ?? {}).filter(([m]) => menus.has(m)));

    if (Object.keys(hide).length)
      out.hide = hide;

    for (const [k, v] of Object.entries(doc))
      if (!['//', 'hide', 'buttons'].includes(k))
        out[k] = v;

    out.buttons = buttons;

    return out;
  }

  // The rows a menu shows: natives (index x 10) minus hides, the buttons placed by replace / after / before / order / append, sorted, then
  // index moves; over max, spacers drop first and the tail is cut (dropped). natives: [{ alias, label, spacer? }]; has(cond) for requires.
  function menuLayout(doc, menu, natives, has, max)
  {
    const items = natives.map((n, i) => ({
      row: { native: true, alias: n.alias ?? undefined, entry: n, ...(n.y ? { y: n.y } : {}) },
      order: i * 10,
      spacer: !!n.spacer && !n.fixed
    }));

    const hidden = new Set(doc.hide?.[menu] ?? []);

    // An insert marker (pause GAME SETTINGS' spacer) is where buttons without placement go; it is not a line.
    const insert = items.find((it) => it.row.entry.insert);
    let list = items.filter((it) => !it.row.entry.insert && !(it.row.alias && hidden.has(it.row.alias)));
    let tail = insert?.order;

    // Where a hidden or replaced native stood, so a button anchored to it still lands there (as the game places it).
    const gone = new Map(items.filter((it) => it.row.alias && hidden.has(it.row.alias)).map((it) => [it.row.alias, it.order]));
    const anchor = (name) => list.find((it) => (it.row.native ? it.row.alias === name : it.row.id === name))?.order ?? gone.get(name);
    const indexed = [];

    for (const b of doc.buttons ?? [])
    {
      if (b.menu !== menu || ![b.requires ?? []].flat().every(has))
        continue;

      let ord;
      const rep = b.replace ? list.findIndex((it) => it.row.native && it.row.alias === b.replace) : -1;

      if (rep >= 0) {
        ord = list[rep].order;
        gone.set(b.replace, ord);
        list.splice(rep, 1);
      }

      if (ord === undefined && b.after && anchor(b.after) !== undefined)
        ord = anchor(b.after) + 5;

      if (ord === undefined && b.before && anchor(b.before) !== undefined)
        ord = anchor(b.before) - 5;

      if (ord === undefined && Number.isFinite(b.order))
        ord = b.order;

      if (ord === undefined)
        ord = tail !== undefined ? (tail += 0.01) : Math.max(0, ...list.map((it) => it.order)) + 10;

      const it = { row: { native: false, id: b.id, button: b }, order: ord, spacer: false };

      list.push(it);

      if (Number.isInteger(b.index))
        indexed.push(it);
    }

    list = list.map((it, i) => [it, i]).sort((a, b) => a[0].order - b[0].order || a[1] - b[1]).map(([it]) => it);

    // A dropped spacer: the natives below it get back the gap the game pulled them up by (y below - y above).
    while (list.length > max && list.some((it) => it.spacer))
    {
      const at = list.findIndex((it) => it.spacer);
      const y = (it) => it?.row.y ?? 0;
      const above = list.slice(0, at).reverse().find((it) => it.row.native);
      const below = list.slice(at + 1).find((it) => it.row.native);
      const lift = above && below ? y(below) - y(above) : 0;

      list.splice(at, 1);

      for (const it of list.slice(at))
        if (it.row.native && lift)
          it.row = { ...it.row, y: y(it) - lift || undefined };
    }

    for (const it of indexed)
    {
      const from = list.indexOf(it);
      const n = list.length;
      const at = Math.min(Math.max(it.row.button.index < 0 ? n + it.row.button.index : it.row.button.index, 0), n - 1);

      list.splice(from, 1);
      list.splice(at, 0, it);
    }

    return { rows: list.slice(0, max).map((it) => it.row), dropped: list.slice(max).map((it) => it.row) };
  }

  // Characters the front-end menu font can't draw (they show blank in the game); see "Text the menu font can draw".
  const MENU_FONT_CHARS = new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ;:_\'/&",!?-.<>{}ÄÖÜ']);
  const menuFontGaps = (label) => [...String(label)].filter((c) => !MENU_FONT_CHARS.has(c));

  // The game's own entries per menu, in order, as the built menus hold them (captured in the game; aliases = kNativeAliases /
  // pause_native_alias in src/game/menus/menu_layout.h). An entry without an alias can't be hidden, replaced or anchored to. locked: why
  // mods can't change that menu here. Text is English (the front end builds these labels in code, not from the text banks).
  const nativeRows = (rows) => rows.map(([alias, en, y, x]) => ({
    ...(alias === '' ? { alias: null, label: { en: '' }, spacer: true } : { alias, label: { en } }),
    ...(y ? { y } : {}),
    ...(x ? { x } : {})
  }));

  const NATIVE_MENUS = {
    main_menu: { title: { en: '' }, max: 12, align: 'left', entries: nativeRows([['start', 'START', 0, -165], ['options', 'OPTIONS', 0, -165]]) },
    options: {
      title: { en: 'OPTIONS' },
      max: 12,
      entries: nativeRows([
        ['biographies', 'BIOGRAPHIES'],
        ['elite_rogues', 'ELITE ROGUES'],
        ['passcodes', 'PASSCODES'],
        ['', ''],
        ['game_settings', 'GAME SETTINGS', -10],
        ['sound_settings', 'SOUND SETTINGS', -10],
        ['controller_settings', 'CONTROLLER SETTINGS', -10],
        ['back', 'BACK', -10]
      ])
    },
    game_settings: {
      title: { en: 'GAME SETTINGS' },
      max: 12,
      entries: nativeRows([
        ['auto_roll', 'AUTO ROLL: ON'],
        ['auto_level', 'AUTO LEVEL: ON'],
        ['free_camera', 'FREE CAMERA: ON'],
        ['crosshairs', 'CROSSHAIRS: ON'],
        ['high_resolution', 'HIGH RESOLUTION'],
        ['', ''],
        ['restore_defaults', 'RESTORE DEFAULT SETTINGS'],
        ['back', 'BACK']
      ])
    },
    sound_settings: {
      title: { en: 'SOUND SETTINGS' },
      max: 12,
      limit: 'slider',
      note: 'Only sliders can go here, each in place of one of the game\'s entries: click an entry and use Replace with a slider.',
      entries: nativeRows([
        ['music', 'MUSIC'],
        ['sound_fx', 'SOUND FX'],
        ['speech', 'SPEECH'],
        ['subtitles', 'SUBTITLES'],
        ['stereo', 'STEREO'],
        ['restore_defaults', 'RESTORE DEFAULT SETTINGS'],
        ['back', 'BACK']
      ])
    },
    // The game's screen is a controller diagram (title = the preset) with only BACK, which carries y 283 to sit under it (no extra BACK gap); list base -90.
    controller_settings: {
      title: { en: 'LUKE\'S SETTINGS' },
      max: 12,
      backGap: 0,
      note: 'The game draws a controller diagram over this screen, so new buttons need a Y offset to sit clear of its labels. The controls-menu mod replaces this screen while it is enabled.',
      entries: nativeRows([['back', 'BACK', 283]])
    },
    // The gaps and objectives above CONTINUE stay where they are (the game keeps the entries above the first selectable one on top).
    pause: {
      title: { en: 'MISSION GOALS' },
      max: 16,
      entries: nativeRows([
        ['', ''],
        ...[1, 2, 3, 4].map((n) => [
          `objective_${n}`,
          `MISSION OBJECTIVE ${n}`
        ]),
        ['', ''],
        ['continue', 'CONTINUE'],
        ['abort_level', 'ABORT LEVEL'],
        ['game_settings', 'GAME SETTINGS'],
        ['sound_settings', 'SOUND SETTINGS']
      ]).map((e, i) => (i < 6 ? {
        ...e,
        alias: null,
        fixed: true,
        ...(e.label.en ? { placeholder: true } : {})
      } : e))
    },
    pause_game_settings: {
      title: { en: 'GAME SETTINGS' },
      max: 16,
      entries: [
        { alias: null, label: { en: '' }, spacer: true, fixed: true },
        ...nativeRows([
          ['auto_roll', 'AUTO ROLL'],
          ['auto_level', 'AUTO LEVEL'],
          ['free_camera', 'FREE CAMERA'],
          ['crosshairs', 'CROSSHAIRS'],
          ['displays', 'DISPLAYS'],
          ['cockpit', 'COCKPIT']
        ]).map((e) => ({ ...e, value: 'ON' })),
        { alias: null, label: { en: '' }, insert: true },
        ...nativeRows([['back', 'BACK']])
      ]
    },
  };

  // The buttons the game adds before any mod (default_config in menu_config.cpp); a mod's button with the same id replaces one in place.
  const MENU_DEFAULT_BUTTONS = [
    { id: 'language', menu: 'options', type: 'action', transition: 'language', label: { en: 'LANGUAGE', de: 'SPRACHE', fr: 'LANGUE' }, index: -2 },
    // MODS opens the game's own mod list (mods_install), not a page built from buttons.
    { id: 'mods', menu: 'main_menu', type: 'submenu', page: 'mods', label: 'MODS', x: -163 },
    { id: 'quit', menu: 'main_menu', type: 'action', action: 'quit', label: 'QUIT', x: -170, requires: 'desktop' },
    { id: 'pause_quit', menu: 'pause', type: 'action', action: 'quit', label: 'QUIT TO DESKTOP', requires: 'desktop' },
  ];

  function menuWithDefaults(doc)
  {
    const own = new Map(doc.buttons.filter((b) => b.id).map((b) => [b.id, b]));
    const buttons = MENU_DEFAULT_BUTTONS.map((b) => own.get(b.id) ?? b);

    return { ...doc, buttons: [...buttons, ...doc.buttons.filter((b) => !MENU_DEFAULT_BUTTONS.some((d) => d.id === b.id))] };
  }

  // The mods one export makes. Each item goes to its assigned group while that group exists, else to its kind's group (kindNames[kind]);
  // linked items join the group of the item that uses the other, and merged names the groups folded in. Sidecars (kind null) never export.
  function exportPlan(items, doc, links, kindNames) {
    const groups = new Set((doc.groups ?? []).map((g) => g.name));
    const groupOf = new Map();

    for (const it of items)
    {
      const kind = modChangeKind(it);
      const assigned = doc.assign?.[it];

      if (kind)
        groupOf.set(it, groups.has(assigned) ? assigned : kindNames[kind] ?? kind);
    }

    const into = new Map();
    const merged = new Map();
    const root = (g) => (into.has(g) ? root(into.get(g)) : g);

    for (const [user, used] of links)
    {
      if (!groupOf.has(user) || !groupOf.has(used))
        continue;

      const a = root(groupOf.get(user));
      const b = root(groupOf.get(used));

      if (a === b)
        continue;

      into.set(b, a);
      merged.set(a, [...(merged.get(a) ?? []), b, ...(merged.get(b) ?? [])]);
    }

    const out = new Map();

    for (const [it, g] of groupOf)
    {
      const r = root(g);

      if (!out.has(r))
        out.set(r, { name: r, keys: [], merged: merged.get(r) ?? [] });

      out.get(r).keys.push(it);
    }

    return [...out.values()];
  }

  // ---- Mod levels: a mod's levels.json (new levels that play as a stock template level, see src/game/mod_content/mod_levels.h) ----
  function modLevelsParse(text) {
    try {
      const doc = JSON.parse(text || '{}');

      return Array.isArray(doc.levels) ? doc.levels : [];
    } catch {
      return [];
    }
  }

  const modLevelsWrite = (levels) => JSON.stringify({ levels }, null, 1) + '\n';

  // A new level from a template: id and folder from the title, made unique and kept to the game's 48-character folder limit.
  // data/medal_info: per level, bronze/silver/gold records of f32 minutes, then u16 kills, accuracy %, friendlies saved, bonus (bonus is not a mod level's).
  // Undefined for a level the table has no row for (the AT-ST level).
  function medalInfo(dv, level)
  {
    if ((level * 3 + 3) * 0xC > dv.byteLength)
      return undefined;

    return Object.fromEntries(['bronze', 'silver', 'gold'].map((t, i) => {
      const o = (level * 3 + i) * 0xC;

      return [
        t,
        { time: Math.round(dv.getFloat32(o) * 100) / 100, kills: dv.getUint16(o + 4), accuracy: dv.getUint16(o + 6), friendlies: dv.getUint16(o + 8) }
      ];
    }));
  }

  // Thresholds for a level not made from a stock one.
  const MEDALS_SIMPLE = {
    bronze: { time: 10, kills: 10, accuracy: 20, friendlies: 0 },
    silver: { time: 8, kills: 20, accuracy: 35, friendlies: 0 },
    gold: { time: 6, kills: 30, accuracy: 50, friendlies: 0 },
  };

  const MOD_FOLDER_MAX = 48;

  // taken: folders that can't be reused, such as one a level from another template had this session (its files' edits stay in the history).
  function modLevelNew(levels, title, template, medals = MEDALS_SIMPLE, taken = new Set())
  {
    const cut = (s, n) => s.slice(0, n).replace(/_+$/, '');
    const base = cut(title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''), MOD_FOLDER_MAX) || 'level';
    let folder = base;

    for (let k = 2; taken.has(folder) || levels.some((l) => l.folder === folder || l.id === folder); k++)
      folder = `${cut(base, MOD_FOLDER_MAX - String(k).length - 1)}_${k}`;

    return { id: folder, title, description: '', template, folder, medals: structuredClone(medals) };
  }

  // The sky the game's loader gives a level (its sky_<c>), as skyChar in src/game/mod_content/mod_levels.h: Prisons of Kessel borrows Rescue
  // on Kessel's, Beggar's Canyon Mos Eisley's, the Trench Run The Jade Moon's and the AT-ST level Barkhesh's.
  const SKY_BORROWED = { 9: 8, 16: 0, 17: 5, 20: 1 };
  const skyOf = (level) => 'data/level/sky_' + (SKY_BORROWED[level] ?? level).toString(36);

  // [<folder>/sky_HOB|HMT, the sky it reads as]: a level's own sky slot, which a mod fills to change only that level's sky.
  const skyAliases = (folder, level, keys) => ['_HOB', '_HMT'].filter((ext) => keys.has(skyOf(level) + ext)).map((ext) => [
    `data/level/${folder}/sky${ext}`,
    skyOf(level) + ext
  ]);

  // Every stock level's sky slot.
  function stockSkyAliases(assetKeys)
  {
    const keys = new Set(assetKeys);

    return [...keys].map((k) => /^data\/level\/lv_([0-9a-z]+)\/dat$/.exec(k)?.[1]).filter(Boolean).flatMap((c) => skyAliases('lv_' + c, parseInt(c, 36), keys));
  }

  // [new path, template path] for a mod level: every file of its template's folder, its sky, and the template's intro/extro (levels 0-15 have them).
  function modLevelAliases(level, assetKeys)
  {
    const dir = 'data/level/lv_' + level.template.toString(36) + '/';
    const stock = new Set(assetKeys);
    const out = [];

    for (const k of stock)
      if (k.startsWith(dir))
        out.push(['data/level/' + level.folder + '/' + k.slice(dir.length), k]);

    const keys = new Set(out.map(([, k]) => k));

    // Its texture list beside the folder, as the game's lookup sends the template's to it.
    if (stock.has(dir.slice(0, -1) + '_TEX'))
      out.push([`data/level/${level.folder}_TEX`, dir.slice(0, -1) + '_TEX']);

    out.push(...skyAliases(level.folder, level.template, stock));

    for (const kind of ['intro', 'extro']) {
      const src = `data/cuts/id${level.template}_${kind}`;

      if (level.template <= 15)
        out.push([`data/cuts/${level.folder}_${kind}`, src]);
    }

    return keys.size ? out : [];
  }

  // ---- Custom ships: a mod's ships.json (new hangar ships that fly as a stock template craft, see src/game/mod_content/mod_ships.h) ----
  // Per template craft: its hangar scene record, its bay's camera points (camstart_<n> / camwatch_<n>), its exterior model, where its
  // stop sits on the camera's route (u, the menu overlay's 0x800CC414 entry), its cockpit model (pl_crafts/) and its HUD icon (ov/ov_
  // and ov/1v_, or only the icons it lists). A template whose craft stands far from any stop (the TIE) or has none of its own (the T-16) gives its ships' distance from the camera (far).
  // The T-16 has no hangar record: its ships stand and take off as an X-wing.
  const SHIP_TEMPLATES = {
    xwing: { record: 'xwing', cam: 1, model: 'data/pl_crafts/xwing', u: 0.828, cockpit: 'c_xwg', hud: 'xwing', blueprint: 'xwing' },
    ywing: { record: 'ywing', cam: 3, model: 'data/pl_crafts/ywing', u: 0.1377, cockpit: 'c_ywg', hud: 'ywing', blueprint: 'ywing' },
    awing: { record: 'awing', cam: 2, model: 'data/pl_crafts/awing', u: 0.696, cockpit: 'c_awg', hud: 'awing', blueprint: 'awing' },
    vwing: { record: 'vwing', cam: 4, model: 'data/pl_crafts/vwing', u: 0.9953, cockpit: 'c_vwg', hud: 'vwing', blueprint: 'vwing' },
    speeder: { record: 'snowspeeder', cam: 0, model: 'data/pl_crafts/snowspeeder', u: 0.5486, cockpit: 'c_spdr', hud: 'spdr', blueprint: 'speeder' },
    falcon: { record: 'falcon', cam: 5, model: 'data/pl_crafts/falcon', u: 0.3001, cockpit: 'c_fal', hud: 'falcon', blueprint: 'falcon' },
    naboo: { record: 'koelsch', cam: 7, model: 'data/pl_crafts/koelsch', u: 0.8968, cockpit: 'c_kolsch', hud: 'koelsch', blueprint: 'xwing' },
    tie: {
      record: 'tie_inter',
      cam: 6,
      model: 'data/imp_stuff/tieinter',
      u: 0.379,
      far: 9,
      cockpit: 'c_tie',
      hud: 'intercept',
      icons: ['ov'],
      blueprint: 'interceptor'
    },
    t16: { record: 'xwing', cam: 1, model: 'data/pl_crafts/t16', u: 0.828, far: 12, cockpit: 'c_t16', hud: 't16', blueprint: 't16' },
  };

  const shipIcons = (ship) => SHIP_TEMPLATES[ship.template].icons ?? ['ov', '1v'];

  // Free hangar floor (x, z) between the stock bays, by the route the camera looks along (camroute_1), with the stop that frames it:
  // [u on camroute_0 where the camera stands, v on camroute_1 where it looks]. Ships past these three get a free spot of their own.
  const SHIP_SPOTS = [
    { pos: [-15.2, 12.2], stop: [0.8625, 0.847] },
    { pos: [-22.93, -14.81], stop: [0.0856, 0.0856] },
    { pos: [18.58, 8.98], stop: [0.5969, 0.5969] },
  ];

  const SHIP_ID_MAX = 9;

  function shipsParse(text) {
    try {
      const doc = JSON.parse(text || '{}');

      return Array.isArray(doc.ships) ? doc.ships : [];
    } catch {
      return [];
    }
  }

  const shipsWrite = (ships) => JSON.stringify({ ships }, null, 1) + '\n';

  // A ship's craft behaviours (the craft each comes from): its own "behaviours" list, else its template's.
  const SHIP_BEHAVIOURS = { sfoils: 'xwing', boost: 'vwing', aim: 'awing' };
  const shipBehaviours = (ship) => (Array.isArray(ship.behaviours) ? ship.behaviours : Object.keys(SHIP_BEHAVIOURS).filter((b) => SHIP_BEHAVIOURS[b] === ship.template));

  // The game's limit (kMaxShips in src/game/mod_content/mod_ships.h).
  const SHIP_MAX = 20;

  // Where a ship stands: its own pos, else the fixed spot its stop is.
  const shipPos = (ship) => ship.pos ?? SHIP_SPOTS.find((s) => s.stop[0] === ship.stop[0] && s.stop[1] === ship.stop[1])?.pos ?? null;

  // A free spot once the fixed ones are taken: the point on the route the camera looks along (camroute_1) farthest from every hangar
  // record (craft, props) and every ship. The Falcon's hull reaches about 12 units past its record.
  function shipFreeSpot(dat, ships)
  {
    const dv = dat instanceof DataView ? dat : viewOf(dat);
    const items = parseDAT(dv).items;
    const look = splineAt(dv, items.find((i) => i.name === 'camroute_1'));
    const camera = (n) => /^camroute_|_route$|_camstart$|_camwatch$/.test(n);
    const reach = { falcon: 12 };
    const records = items.filter((i) => i.pos && !camera(i.name)).map((i) => [i.pos[0], i.pos[2], reach[i.name] ?? 0]);
    const taken = [...records, ...ships.map(shipPos).filter(Boolean).map((p) => [...p, 0])];
    let best = null;
    let room = -1;

    for (let k = 0; k < 400; k++)
    {
      const p = look(k / 400);
      const here = Math.min(...taken.map((t) => Math.hypot(t[0] - p[0], t[1] - p[2]) - t[2]));

      if (here > room)
        [best, room] = [[p[0], p[2]], here];
    }

    return shipSpotAt(dv, best);
  }

  // A new ship from a template craft: an id from the name (unique, at most 9 of a-z 0-9 _, not a stock model's, never ending in a digit,
  // which the game splits off a model path) and the next free fixed spot, or with the hangar scene (dat) a free spot of its own.
  // Null when the hangar is full.
  function shipNew(ships, name, template, taken = [], dat = null)
  {
    const fixed = SHIP_SPOTS.find((s) => !ships.some((x) => x.stop[0] === s.stop[0] && x.stop[1] === s.stop[1]));
    const spot = ships.length >= SHIP_MAX ? null : (fixed ?? (dat ? shipFreeSpot(dat, ships) : null));

    if (!spot)
      return null;

    const cut = (s, n) => s.slice(0, n).replace(/_+$/, '');
    const base = cut(cut(name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''), SHIP_ID_MAX).replace(/[0-9_]+$/, ''), SHIP_ID_MAX) || 'ship';
    let id = base;

    for (let k = 1; (ships.some((s) => s.id === id) || taken.includes(id)) && k < 26; k++)
      id = `${cut(base, SHIP_ID_MAX - 2)}_${'abcdefghijklmnopqrstuvwxyz'[k]}`;

    return { id, name: name.toUpperCase(), template, stop: [...spot.stop], ...(fixed ? {} : { pos: [...spot.pos] }) };
  }

  // [new path, template path]: the ship's own exterior and cockpit models and HUD icons, copies of its template's (the game uses a
  // ship's file under these names in place of its template's).
  function shipAliases(ship)
  {
    const t = SHIP_TEMPLATES[ship.template];

    return [
      ...['_HOB', '_HMT'].map((ext) => [`data/pl_crafts/${ship.id}${ext}`, t.model + ext]),
      ...['_HOB', '_HMT'].map((ext) => [`data/pl_crafts/c_${ship.id}${ext}`, `data/pl_crafts/${t.cockpit}${ext}`]),
      ...shipIcons(ship).map((size) => [`data/ov/${size}_${ship.id}`, `data/ov/${size}_${t.hud}`]),
      [`data/blueprints/${ship.id}`, `data/blueprints/${t.blueprint}`],
      // The ship's shadow: the game reads the first image of this copy of the shadow set.
      [`data/pl_crafts/s_${ship.id}`, 'data/pl_crafts/shadows_TM'],
    ];
  }

  // A single-texture file (HUD icon, blueprint) whose texture is named tag + its old name, cut to the old length: the game shares a loaded
  // texture by name, so a ship's copy would show its template's pixels.
  function texFileRename(bytes, tag)
  {
    const out = (bytes instanceof DataView ? bytesOf(bytes) : bytes).slice();
    const dv = viewOf(out);
    const at = 4 + dv.getUint32(4 + 0x24);
    const name = cstr(dv, at, 32);
    const next = (tag + name).slice(0, name.length);

    out.set(new TextEncoder().encode(next), at);

    return out;
  }

  // A blueprint file (blueprints/*, the AVAILABLE CRAFT hologram, 64x80) with its pixels from RGBA: 4-bit intensity, two pixels a byte,
  // high nibble first, which the game draws tinted green. Same file layout as a HUD icon.
  function blueprintWrite(bytes, rgba)
  {
    const out = (bytes instanceof DataView ? bytesOf(bytes) : bytes).slice();
    const dv = viewOf(out);
    const { w, h } = hudIconSize(out);
    const px = 4 + dv.getUint32(4);
    const lum = (i) => (rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11) * (rgba[i * 4 + 3] / 255);

    for (let i = 0; i < w * h; i += 2)
      out[px + (i >> 1)] = ((lum(i) >> 4) << 4) | (lum(i + 1) >> 4);

    return out;
  }

  // A HUD icon file (ov/ov_* 32x32, ov/1v_* 52x64): a size word, then one texture header (+0 pixel offset, +0x28 width, +0x2A height)
  // and IA8 pixels, 4-bit intensity over 4-bit alpha, rows in order.
  function hudIconSize(bytes)
  {
    const dv = viewOf(bytes instanceof DataView ? bytesOf(bytes) : bytes);

    return { w: dv.getUint16(4 + 0x28), h: dv.getUint16(4 + 0x2A) };
  }

  // The icon with its pixels from RGBA (w * h * 4, the icon's size): intensity from the colour's brightness, alpha from its alpha.
  function hudIconWrite(bytes, rgba)
  {
    const out = (bytes instanceof DataView ? bytesOf(bytes) : bytes).slice();
    const dv = viewOf(out);
    const { w, h } = hudIconSize(out);
    const px = 4 + dv.getUint32(4);

    for (let i = 0; i < w * h; i++)
    {
      const lum = (rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11) | 0;

      out[px + i] = ((lum >> 4) << 4) | (rgba[i * 4 + 3] >> 4);
    }

    return out;
  }

  // A HOB whose (first) object is named name: the hangar finds a ship's model by its id.
  function hobSetObjectName(hob, name)
  {
    const out = (hob instanceof DataView ? bytesOf(hob) : hob).slice();

    out.fill(0, 8, 24);
    [...name].forEach((c, i) => (out[8 + i] = c.charCodeAt(0)));

    return out;
  }

  // Where a ship of a template stands for a spot: on the camera's line from its stop to the spot, as far from the camera as the template
  // stands from its own stop, at the template's height.
  function shipStandAt(dat, template, spot)
  {
    const dv = dat instanceof DataView ? dat : viewOf(dat);
    const items = parseDAT(dv).items;
    const t = SHIP_TEMPLATES[template];
    const at = items.find((i) => i.name === t.record).pos;
    const cam = splineAt(dv, items.find((i) => i.name === 'camroute_0'));
    const eye = cam(spot.stop[0]);
    const far = t.far ?? Math.hypot(at[0] - cam(t.u)[0], at[2] - cam(t.u)[2]);
    const line = [spot.pos[0] - eye[0], spot.pos[1] - eye[2]];
    const len = Math.hypot(...line) || 1;

    return [eye[0] + (line[0] / len) * far, at[1], eye[2] + (line[1] / len) * far];
  }

  // A spot at pos ([x, z] on the hangar floor): the camera stops where its routes come nearest, camroute_0 where it stands and camroute_1
  // where it looks.
  function shipSpotAt(dat, pos)
  {
    const dv = dat instanceof DataView ? dat : viewOf(dat);
    const items = parseDAT(dv).items;

    const nearest = (name) => {
      const at = splineAt(dv, items.find((i) => i.name === name));
      let best = 0;
      let dist = Infinity;

      for (let k = 0; k < 1000; k++) {
        const p = at(k / 1000);
        const d = Math.hypot(p[0] - pos[0], p[2] - pos[1]);

        if (d < dist)
          [best, dist] = [k / 1000, d];
      }

      return best;
    };

    return { pos: [...pos], stop: [nearest('camroute_0'), nearest('camroute_1')] };
  }

  // The hangar scene without a ship's records (its own, its route and its camera points).
  function shipHangarRemove(dat, id)
  {
    let out = (dat instanceof DataView ? bytesOf(dat) : dat).slice();

    for (const name of [id, `${id}_route`, `${id}_camstart`, `${id}_camwatch`])
    {
      const item = parseDAT(viewOf(out)).items.find((i) => i.name === name);

      if (item)
        out = datRemoveItem(out, item.type, item.index);
    }

    return out;
  }

  // The hangar scene (frontend/hangar/dat) with the ship's records: a copy of its template's ship record at the ship's spot, and copies of
  // the template's take-off route and bay camera points carried with it. All of them turn about the ship by the change in the camera's
  // view of it, so the ship shows the camera the side its template does (the yaw is rot +0x20; a (180, y, 180) rotation turns as 180 - y).
  function shipHangarAdd(dat, ship, spot = (shipPos(ship) && { pos: shipPos(ship), stop: ship.stop }) ?? SHIP_SPOTS[0])
  {
    const t = SHIP_TEMPLATES[ship.template];
    let out = (dat instanceof DataView ? bytesOf(dat) : dat).slice();
    const items0 = parseDAT(viewOf(out)).items;
    const at = items0.find((i) => i.name === t.record).pos;
    const cam = splineAt(viewOf(out), items0.find((i) => i.name === 'camroute_0'));
    const to = shipStandAt(out, ship.template, spot);

    const view = (p, u) => {
      const c = cam(u);

      return Math.atan2(p[0] - c[0], p[2] - c[2]);
    };

    const turn = view(to, ship.stop[0]) - view(at, t.u);
    const [s, c] = [Math.sin(turn), Math.cos(turn)];

    const carry = (p) => {
      const dx = p[0] - at[0];
      const dz = p[2] - at[2];

      return [to[0] + dx * c + dz * s, p[1], to[2] + dz * c - dx * s];
    };

    const add = (name, newName, pos, change = null) => {
      const items = parseDAT(viewOf(out)).items;
      const src = items.find((i) => i.name === name);
      const rec = out.slice(src.offset, src.offset + viewOf(out).getUint32(src.offset + 8));
      const rv = viewOf(rec);

      pos.forEach((v, a) => rv.setFloat32(0x10 + a * 4, v));
      change?.(rv);
      out = datAddItem(out, src.type, rec);

      const added = parseDAT(viewOf(out)).items.filter((i) => i.type === src.type).reduce((a, b) => (a.index > b.index ? a : b));

      out = datNameItem(out, added, newName);

      return added.index;
    };

    const deg = (turn * 180) / Math.PI;

    add(t.record, ship.id, to, (rv) => {
      const flipped = rv.getFloat32(0x1C) === 180;

      rv.setFloat32(0x20, (((rv.getFloat32(0x20) + (flipped ? -deg : deg)) % 360) + 360) % 360);
    });

    const route = items0.find((i) => i.name === t.record + '_route');
    const index = add(route.name, ship.id + '_route', carry(route.pos));
    const added = parseDAT(viewOf(out)).items.find((i) => i.type === 3 && i.index === index);

    out = splineSetPoints(out, added, splinePoints(dat instanceof DataView ? dat : viewOf(dat), route).map(carry));

    for (const kind of ['camstart', 'camwatch'])
      add(`${kind}_${t.cam}`, `${ship.id}_${kind}`, carry(items0.find((i) => i.name === `${kind}_${t.cam}`).pos));

    return out;
  }

  Object.assign(L, {
    menuExtParse, MOD_KINDS, LIGHTS_ANY_LEVEL, lightsParse, lightsWrite, hobMeshKey, meshKeyName, lightsMeshMatches, lightNew, modChangeKind,
    menuItemKey, menuItemKeys, menuLinks, menuParse, menuWrite, menuMerge, menuWriteSubset, menuLayout, menuFontGaps, NATIVE_MENUS,
    MENU_DEFAULT_BUTTONS, menuWithDefaults, exportPlan, modLevelsParse, modLevelsWrite, medalInfo, MEDALS_SIMPLE, modLevelNew, stockSkyAliases,
    modLevelAliases, SHIP_TEMPLATES, shipIcons, SHIP_SPOTS, shipsParse, shipsWrite, shipBehaviours, SHIP_MAX, shipPos, shipFreeSpot, shipNew, shipAliases,
    texFileRename, blueprintWrite, hudIconSize, hudIconWrite, hobSetObjectName, shipStandAt, shipSpotAt, shipHangarRemove, shipHangarAdd
  });
};
