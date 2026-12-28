# Modding

This page is the starting point for making a mod. It covers the kinds of mod the game supports, where mods live, and how to build each kind. Menu buttons and the native host API have their own pages:

- [adding-menus-and-buttons.md](adding-menus-and-buttons.md): adding buttons, toggles, sliders and pages to the menus with a JSON file.
- [modding-host-api.md](../engine/modding-host-api.md): the host API for native (DLL / `.so`) mods.

## Kinds of mod

| Kind | What it can do | What you write | Example |
| --- | --- | --- | --- |
| Menu mod | Add, hide, reorder or replace menu entries | `roguesq_menu.json` | [mods/quit-prompt/](../../mods/quit-prompt/) |
| Light mod | Ray-traced lights on models (engines, lasers) and in levels | `roguesq_lights.json` | The game's built-in lights, [src/video/default_lights.json](../../src/video/default_lights.json) |
| Asset mod | Replace models, textures, levels and other game files | Files under `assets/` | Exported from the RS64 Explorer |
| Code mod (`.nrm`) | Replace or hook game functions, patch single instructions | MIPS C (or assembly) built with RecompModTool | [mods/infinite-secondary/](../../mods/infinite-secondary/) |
| Native mod | Use the host API: hooks, menu text, pad filters, shared flags | A C/C++ shared library | [mods/native-demo/](../../mods/native-demo/) |

These can be combined. A code mod or native mod can also ship a `roguesq_menu.json`, and a folder mod can hold both assets and a menu file.

## Where mods live and how they are enabled

Mods go in the `mods/` folder next to the game executable. A mod is either:

- **a folder** with a `mod.json` manifest (menu, asset and native mods), or
- **a `.nrm` file** (code mods; the manifest is packed inside).

Players can also drop a `.nrm`, or a `.zip` holding `.nrm` files, on the game window at the main menu or the MODS page. The game installs it on the next start. A mod already installed with a different file asks before replacing it, and an identical copy is skipped. A mod installed as a folder is never replaced this way. The result shows under the MODS title: on the MODS page itself, or on a page of its own with BACK when dropped on the main menu.

A minimal `mod.json`:

```json
{
  "game_id": "rs64",
  "id": "fullscreen-toggle",
  "display_name": "Fullscreen Toggle",
  "description": "Adds a FULLSCREEN on/off toggle to Game Settings.",
  "version": "1.0.0",
  "authors": ["You"],
  "minimum_recomp_version": "0.0.0",
  "enabled_by_default": true
}
```

A folder without a `mod.json` is not loaded.

Players turn mods on and off in the **Mods** window, which opens with **F6** alongside the Controls window (in Debug builds press **F1** first, since the RT64 inspector owns the overlay). The choice is saved in `mods.json` in the game's config folder. The first time a player has a mod, it is on unless its manifest sets `enabled_by_default` to `false` (cheats such as `invincibility` do). After that, `mods.json` decides. Mods are loaded at startup, so changes take effect on the next launch.

A mod can declare config options (`config_schema` in `mod.json`, or `[[manifest.config_options]]` in a code mod's `mod.toml`). They appear in the Mods window and on the mod's SETTINGS page in the in-game MODS list, and a menu button can show them too (see `config:` in [adding-menus-and-buttons.md](adding-menus-and-buttons.md#behavior-keys)).

The in-game MODS list opens a page per mod with its name, `version`, `authors` and `description` from the manifest. A `thumb.png` at the mod's root is shown on that page, over the menu's photo (drawn at 128x96, 4:3, cropped to fill). A `CREDITS.txt` or `LICENSE.txt` adds a CREDITS or LICENSE entry there that shows the file; a `.nrm` packs these files with `additional_files` under `[inputs]` in `mod.toml`.

### Checking a download

To see what a mod or texture pack from someone else holds before installing it, run this from the repo (needs Python):

```bash
python -I tools/mods/check_mod.py some-mod.zip
```

It takes `.zip`, `.nrm` and `.rtz` files and runs nothing in them.

| Result | Meaning |
| --- | --- |
| DON'T INSTALL | It holds something no mod needs, such as a disguised program or a file that unpacks outside its folder |
| NEEDS A LOOK | It holds something that can run, such as a native library, game code or a script, or something that shouldn't be shared, such as a ROM |
| NOTHING FOUND | It holds only the usual mod files, which doesn't prove it is safe |

Only install native mods from people you trust: a native library can do anything on your PC. The game asks before it first turns one on, and again when the mod's library changes. It loads after a restart. Mods that come with the game don't ask.

### Shipping a mod with the game

[mods/platforms.json](../../mods/platforms.json) lists which mods in this repo ship with each build. The `desktop` list is copied next to the exe (and into `dist/` for Release) by `tools/mods/stage_mods.cmake`. The `android` list is packed into the APK. The `web` list is packed into the browser build and holds data-only mods, since the browser can't load code mods yet. A mod not listed there ships nowhere. For a code mod, list the built `.nrm` (for example `long_tow_cable.nrm`), not its source folder. Your own mod folders in a build's `mods/` folder are never overwritten, but `dist/mods/` holds only the listed mods: anything else there is removed on each Release build.

### Mods and achievements

The `retroachievements` mod runs the game's [RetroAchievements](https://retroachievements.org) set in softcore. It works on Windows, Linux, macOS and Android, but not in the browser. On Linux and macOS it uses the system's libcurl, and without libcurl achievements stay offline. Players sign in under MAIN MENU > ACHIEVEMENTS > ACCOUNT. The password is sent once and never saved. The login token is kept in `mod_data/retroachievements/login.json` in the game's config folder, next to the badges the mod downloads. Treat that file like a password and don't share it.

Achievements count in a mission only when every enabled mod is on the allowed list in `src/game/achievements_block.cpp` or holds nothing but light presets (`roguesq_lights.json`) or a language (a `lang/` folder, see [modding-languages.md](modding-languages.md)), besides `mod.json`, `thumb.png`, `CREDITS.txt` and `LICENSE.txt`. Any other mod stops them counting while it is on, and so do mod levels, the IGIVEUP and TOUGHGUY passcodes, god mode, recording replays, boot targets and debug cheats. The log line `[ach] blocked: <reason>` names the cause.

## Asset mods

An asset mod replaces game files. Put the uncompressed file in the mod folder at `assets/<manifest path>`, where the manifest path is the path the RS64 Explorer shows without the leading `data/`:

```text
mods/my-xwing/
  mod.json
  assets/pl_crafts/xwing_HOB
  assets/frontend/factor/factor_HMT
```

A mod built from game assets should not include game data. It can ship `assets/<manifest path>.bps` instead: a BPS patch that the game applies to the player's own copy of that file at startup.

A mod can also add files the game does not have. A file at a new path (for example `assets/reb_stuff/my_ship_HOB` with its `_HMT`) is added to the game's asset list. To add a copy of an existing file under a new name, without shipping it, put a one-line `assets/<new path>.from` naming the existing file (`imp_stuff/prbdroid_HOB`), or list several in one `assets/from.json` (`{ "<new path>": "<existing file>", ... }`); a `<new path>.bps` patches the copy.

The RS64 Explorer's Soft paint brush writes a level's painted ground to a new file, `assets/level/lv_<n>_PAINT` (one 64x64 texture per painted cell; `assets/level/<folder>_PAINT` for a mod level), and patches its `hmp` and `_TEX` to use it. The three files belong together, and the Explorer exports them as one mod. A mod level gets its own `<folder>_TEX`, made from its template's, once its textures change.

Cutscene actors can name any model by its asset path, such as `imp_stuff/tankdroid`. The game loads that path and uses the model whose object name is the part after the last `/`, so a model whose object name differs from its file name is added under its object name with `.from` (the RS64 Explorer's Actor menu does this for you, for example `imp_stuff/probe_droid`).

A mod can also play an in-level camera shot during a mission. A `camera_shots.txt` at the mod root links a level's trigger to a camera item, one `<level> <trigger> <camera>` per line (`lv_0 canyon_entry cam_atat_reveal`; `#` starts a comment). The first time the trigger fires in a mission, the game cuts to that camera, follows its next cameras, then hands control back while the fight keeps running. A later line or mod wins for the same trigger. In online co-op both players see the shot whoever set the trigger off; a fourth word `personal` (`lv_0 canyon_entry cam_reveal personal`) shows it only to the player who did, for example when the camera chain ends at a restart point that moves the player. Both players need the mod. In the RS64 Explorer, pick the trigger in the level editor's Events mode and add *When entered* in its *Level events* list; the cutscenes are the level's in-mission camera items.

The same trigger can destroy level objects by name, one `<level> <trigger> destroy <object>` per object (`lv_0 canyon_entry destroy tower_1`); these lines add up rather than replace each other. The objects die with their own explosion and count for objectives like any kill, and the trigger's camera shot (if any) starts half a second later so the explosion is in frame. An object not loaded at that moment (far from the player) only loses its health and shows as rubble when it streams in.

A stock mission script also starts cutscenes of its own (Escape from Fest plays `FacilityCamera` when `GENERATOR` is destroyed). `<level> <camera> replace <camera>` plays another of the level's cameras in its place, and `replace none` plays nothing (`lv_b FacilityCamera replace HeavyLifterShuttleCamera`); a later line or mod wins. In the Explorer, change the cutscene in the unit's *When destroyed* level event.

The easiest way to make one is the RS64 Explorer (`tools/web/rs64-explorer`), which writes these patches for you:

1. Make your changes:
   - **Textures:** right-click a textured face and pick *Replace texture from image…*
   - **Object placement:** in a level, click the pencil, pick an object or marker and drag it or set its values in the panel. Objects can also be duplicated or deleted, except ones the mission script refers to.
   - **Terrain:** click the pencil and pick *Terrain* mode to sculpt and repaint the ground (placed objects follow it), or import a grey heightmap PNG. Raising or lowering past the level's height range grows it, and the whole level's ground then moves in coarser height steps.
   - **Models:** on a player craft, enemy or building in the Models tab, pick *Import model (.glb)…*. A craft's engines, glows and canopy stay; the model's textures take the model's own texture slots, largest first, and a building whose textures others in its level share keeps its colours only.
2. Click *Export mod* and extract the zip into `mods/`. With more than one kind of change (Levels, Models, Audio, UI, Fonts), it asks how to split them: one mod per kind, groups you name (*+ Group*, then move changes into them), or all in one. Changes that need each other, such as a level and the custom ship it places, always export together, and the dialog says so. The groups are saved with the project.

Rules:

- When two enabled mods replace the same file, the one loaded later wins.
- A replacement still loads into the game's 8 MB heap, so keep it close to the original's size.

### New levels

A mod can add levels. They show in SELECT LEVEL after the last level the player has unlocked, and each plays as a stock *template* level: its mission script (objectives), craft rules and per-level settings, with its own files, intro, extro, title, briefing, approved craft and medals. Its medals are kept apart from the game's in `roguesq_mod_medals.json` (never in the cartridge save, and they stay when the mod is disabled); finishing it changes no stock progress and returns to SELECT LEVEL.

A `levels.json` at the mod root lists them:

```json
{ "levels": [ {
  "id": "dune_sea", "title": "Dune Sea Ambush", "template": 0, "folder": "dune_sea",
  "description": "Walkers are crossing the Dune Sea.\n\nStop them.", "voice": 636,
  "craft": ["xwing", "awing"],
  "medals": { "bronze": { "time": 20, "kills": 10 }, "silver": { "time": 12, "kills": 25 }, "gold": { "time": 8, "kills": 40, "accuracy": 50 } },
  "crawl": "dune_sea"
} ] }
```

- `template`: a playable stock level, 0-18, or 20 for a walker level. Its mission script runs, so keep the objects it uses (start from a copy of its files). Templates 0, 5, 10 and 15 play their chapter crawl first; Beggar's Canyon (16) has no craft select.
- A walker level (`"template": 20`, the CHICKEN passcode's level) plays as an AT-ST: SELECT LEVEL lists no craft, it skips the hangar, and it returns to SELECT GAME when it ends. It needs its own `medals` (the level has none to fall back on), and without its own `preview` it shows Mos Eisley's picture.
- `folder`: up to 48 characters. The level's files are `assets/level/<folder>/` (the template's file names: `dat`, `hmp`, ...) and its [sky](#water-fog-clouds-and-flight-area), its cutscenes `assets/cuts/<folder>_intro` and `_extro`. A file the folder lacks is the template's, and so is one whose `.bps` was made from a different file and does not apply. `.from` and `.bps` work as anywhere in `assets/`.
- `title` and `description` show in capitals; characters the menu fonts lack are left out (letters, digits and `! ( ) _ - / \ , . : '` show).
- `voice`: a stock voice line played as the SELECT LEVEL briefing (none if left out). A recording of your own goes in `assets/level/<folder>/brief` and plays instead: a MORT stream (the game's 8 kHz GSM 06.10 voice codec). The explorer's *Import recording…* makes it from a .wav or .mp3.
- `assets/level/<folder>/preview` and `previewalpha`: the SELECT LEVEL hologram and its outline mask, 320 x 200 and 160 x 100 JPEGs laid out like the stock `backdrop/levelN` files. Make them with the explorer, since the game's decoder fails on other JPEGs. Left out, the level shows its template's picture.
- `craft`: approved craft, any of `xwing`, `ywing`, `awing`, `vwing`, `speeder`, `falcon`, `tie`, `t16`, `naboo` (the template's if left out). The hangar starts on the first one listed.
- `crawl`: the opening crawl played before the level, by name (one of the mod's [opening crawls](#opening-crawls)). Left out, the template's plays (if it has one); `false` plays none; a name no enabled mod has plays the template's and logs one line. An object with `chapter`, `title`, `body` and `planet` 0-3 (the older form) still plays as written.
- `music`: the starting song, a song id from the in-mission music cue table (the template's if left out). Music regions placed in the level change it as the player flies into them; the explorer picks both by song name.
- `medals`: a medal needs all of time (minutes) at most and kills, accuracy (%) and friendlies saved at least; all three tiers or none (the template's). The bonus threshold (secret pickups) is always the template's. Medals earned on mod levels show on SELECT GAME as a second set of counts (blue digits) beside the game's, per save slot.
- `objectives`: the level's own goals (1-4, shown on the pause screen). With them, none of the template's mission script runs and the level is won when every `destroy`, `reach` and `survive` goal is done. The explorer's *Level settings* writes all of this: pick the units or area for each objective and it does the bookkeeping. By hand, the goals are:
  - `{ "text": "Destroy the walkers", "goal": "destroy", "counter": 120, "count": 6 }`: 6 of the units that count toward counter 120 are destroyed.
  - `{ "goal": "reach", "flag": 121 }`: an area trigger that raises flag 121 is entered.
  - `{ "goal": "protect", "flag": 122 }`: the mission fails when a unit that raises flag 122 is destroyed.
  - `{ "goal": "survive", "seconds": 120 }` / `{ "goal": "timelimit", "seconds": 600 }`: time passes / the mission fails when it runs out.

  Counters and flags are numbers the level's units and triggers share; which unit or trigger feeds which one is set on the object in the level file ([DAT-file runtime records](../reference/data-structures.md#dat-file-runtime-records)). Both run from 1 to 128.

  Any objective can also carry `"voice"` (a stock voice id, played with its subtitle when it completes, or fails for `protect` and `timelimit`), `"recording"` (a file in `assets/level/<folder>/` played instead), `"camera"` (a camera position the game cuts to then), and `"pauseVoice"` / `"pauseRecording"` (what the pause screen reads aloud for the line; silent without one).

The RS64 Explorer makes all of this: open a stock level and click *New level from this one* (a copy to change) or *New blank level* (only a player start on flat ground, blank 3-second intro and outro, and that level's sky, textures and music; give it objectives), edit it like any level, set *Level settings…* (title, description, briefing voice or recording, craft, medals, opening crawl) and *Objectives…* in the edit panel, then *Export mod*. Camera-shot links (`camera_shots.txt`) for a new level use its folder name in place of `lv_<n>`.

### Opening crawls

An opening crawl is a mod folder `assets/crawl/<name>/` (`name` up to 15 lowercase letters, digits, `-` and `_`). A mod level plays it when its `crawl` names it, and a crawl can also play instead of a stock chapter's crawl. Every crawl runs the game's own 96-second sequence: the STAR WARS logo, the text scrolling up (its own height in 45 s), the camera's pan down to the planet, then the craft flying out and the fade.

`crawl.json`:

```json
{ "chapter": "Chapter V", "title": "SHADOWS OVER BARKHESH", "body": "The supply convoy reached Barkhesh...\n\nWith the convoy's cargo...",
  "planet": "own", "base": 1, "replaces": 2,
  "camera": [ { "at": 84.5, "pos": [0, 0, 0] }, { "at": 88.5, "pos": [0, 5, 0] }, { "at": 91, "pos": [3, 3, -2], "rot": [-10.8, -16.7, 0] } ] }
```

- `chapter` (the small line, may be empty), `title` and `body`: an empty line starts a paragraph. The crawl font has letters in both cases, digits and `! ? , . : ; ' / \ - _ ( )`; anything else is left out.
- `planet`: 0-3, the stock backdrop the camera pans down to (Tatooine, the Jade Moon, Taloraan, Mon Calamari; it also picks the fly-by craft: X-wings, X-wings, A-wings, V-wings), or `"own"` for the crawl's own `backdrop` file, with `base` the stock one used for the craft and when the file is missing.
- `replaces`: 0-3 plays this crawl instead of chapter I-IV (before levels 0, 5, 10, 15). With two enabled mods replacing the same chapter, the later-loaded one plays.
- `camera`: keys of `at` seconds, `pos` and optional `rot` (degrees, as a DAT rotation), eased between keys; left out, the game's own camera (still, then 5 units down over 84.5-88.5 s). The backdrop rises with the camera's height during the pan.
- `backdrop`: a 640 x 128 JPEG laid out like the stock ones (baseline, 4:2:2, one quantisation and one Huffman segment); the game's decoder fails on other JPEGs, so make it with the explorer.
- `dat`: a copy of `frontend/starwars/dat` with the fly-by routes (`route_0`-`route_2`) moved, used instead of the stock one.

In the RS64 Explorer, the *Cutscene* list of a chapter level (0, 5, 10, 15) or a mod level has *Opening crawl*. It opens like a cutscene, with its timeline and the game's scene, and the crawl window edits its text. The first edit makes the mod's own crawl: for a chapter level, one that replaces that chapter; for a mod level, one its `levels.json` names. Right-click the backdrop to replace it from an image. With the cutscene pencil on, the camera poses like a cutscene camera: pick *Camera* and drag the gizmo, or take the free view (V). Its keys show on the timeline's Keys row, where they can be dragged or deleted, and route points are dragged in the view.

### Water, fog, clouds and flight area

In the RS64 Explorer, the terrain tools' *Water, fog and clouds…* window sets these for any level. Its *Sun* section sets where the sun is, its height and its strength against the level's own; that edits the level's terrain file (`hmp`), whose sun lights the terrain, models and ray-traced shadows. While it is open, or while the map size button beside it is on, the view shows the flight area, the box where the craft is turned back; drag the handle on a side to move that side alone.

Water belongs to the level's `dat`. Everything below the water level becomes water, so shape it with the terrain tools. Paint it with one of the level's water textures; a level with none shows its ground texture on the water.

A level's sky is `assets/level/<folder>/sky_HOB` and `sky_HMT`, where `<folder>` is a mod level's folder or a stock level's `lv_<n>`. It changes that level only, even where stock levels share a sky, and without it the level keeps its own. In the RS64 Explorer, the sky preview beside *Skybox* picks any of the game's skies.

Fog and clouds are in `assets/level/<folder>/environment.json`, where `<folder>` is a mod level's folder or a stock level's `lv_<n>`. Every field is optional; with two enabled mods setting one level, the later-loaded one's file is used.

```json
{ "fog": { "start": 0.3, "reach": "thin", "color": [120, 128, 96] },
  "clouds": { "wind": [1.5, -0.5], "altitude": -20, "tint": [230, 230, 240] } }
```

- `fog.start`: where fog begins, as a share of the view distance (stock levels use 0.9; the Nonnah 0.3).
- `fog.reach`: at a longer draw distance, `scale` moves the fog out with it, `thin` keeps the stock fog and thins it out to the new edge, and `stock` holds a solid wall. Left out, `thin` when `start` is under 0.85, otherwise `scale`.
- `solidWater`: `true` makes the player's craft hit the water like ground instead of flying under it. Left out, it is on for a mod level and off for a stock one. Other units keep the real ground under the water. The *Solid water* box under the water settings sets it.
- `bounds`: the flight area, as `[min X, max X, min Z, max Z]`: how far in from each map edge, in units (a cell is 2), the craft is turned back. Left out, every side uses the level's own distance from its `player_StartPosition` (0 to 12 on stock levels, 30 on Gerrard V).
- `clouds`: its presence adds Battle Above Taloraan's cloud sheets. `wind` is `[x, z]` in units per second. `altitude` holds them around one height (Y points down, so above the ground is negative); left out, they stay around the player, which suits a level with no ground. `tint` replaces their tan colour.
- `cutscenes`: fog for the level's `intro`, `extro` or `special` cutscene, with the same `start`, `reach` and `color` fields as `fog`, for example `"cutscenes": { "intro": { "color": [40, 60, 90] } }`. A field left out keeps the level's.
- Inside a cutscene, event type 24 changes the fog from its frame. Its first parameter is the colour as `0xRRGGBB` (`0xFF000000` keeps it), the second the reach (0 auto, 1 scale, 2 thin, 3 stock, 255 keeps it), the third how many frames it blends over from the fog before it, and the fourth the start times 1000 (0 keeps it). Reach changes at once. The RS64 Explorer adds it as a *Fog* clip. A cutscene's fog ends with it: the mission after it has the level's.
- A player who keeps the game's cutscene draw distance (the default) sees stock-range cutscenes, so a cutscene's `reach` shows only with that setting off.

### Models from other levels

`assets/level/<folder>/packages.json` loads other levels' model packages into a level, so its objects can use their models: `{ "version": 1, "levels": ["lv_2", "lv_h"] }`. The RS64 Explorer writes this file when you place something from another level. The game shares a texture between packages that use the same name, so the Explorer also gives clashing textures their own names in that level's `opkg_HMT`, which ships with the mod.

### New hangar ships

A `ships.json` at the mod root adds ships to the craft-select hangar. Each flies as a stock `template` craft (its handling, weapons and sounds) with its own name and model:

```json
{ "ships": [ { "id": "red_wing", "name": "RED WING", "template": "xwing", "stop": [0.8625, 0.847] } ] }
```

- `id`: 1-9 of `a-z 0-9 _`, not ending in a digit (the game splits a trailing digit off a model path). The mod ships `assets/pl_crafts/<id>_HOB` / `_HMT`, whose object is named `<id>`, and may ship `pl_crafts/c_<id>` (cockpit), `ov/ov_<id>` / `ov/1v_<id>` (HUD icon) `blueprints/<id>` (its AVAILABLE CRAFT hologram, 64x80 4-bit intensity) and `pl_crafts/s_<id>` (its shadow in the hangar and in missions: the craft's left half from above, nose up, 32x64 4-bit, mirrored by the game); any left out is the template's. Its hangar line, `assets/pl_crafts/v_<id>`, is a MORT stream like a level's `brief` and plays instead of the template's. Its special-button animation, `assets/pl_crafts/a_<id>`, is a model animation in the game's own format (as `imp_stuff/atst_walk`: one track per part after the root, the end pose = engaged); it plays forward as the special engages and back as it releases, and parts without keys keep the craft's own motion. Its rules, `assets/pl_crafts/<id>_rules.txt` (the [level rules](#level-rules) script), run with the level's while it flies. AVAILABLE CRAFT lists a ship wherever its template is available, while eight craft or fewer show.
- `template`: `xwing ywing awing vwing speeder falcon tie t16 naboo`. A ship shows in the hangar even while its template is locked. The T-16 has no hangar bay, so its ships take off like an X-wing.
- `behaviours` (optional): the craft abilities it has, from any craft: `sfoils` (the X-wing's: the special button closes the wings for 1.5x speed and locks the guns, rotating the model's `wngrot_a` / `wngrot_b` parts), `boost` (the V-wing's: 6 s at a third over the craft's top speed, then 6 s capped at two thirds of it) and `aim` (the A-wing's wider aim assist). Left out, it has its template's own; an empty list turns them off. `sfoils` and `boost` share the special button, so a ship can't have both. The T-16 has no aim assist to widen.
- `special` (optional): the special button's own settings, in place of the `sfoils` / `boost` presets: `{ "mode": "toggle" | "timed" | "none", "speed", "seconds", "cooldown", "guns" }`. A toggle engages over `seconds` (press again or brake to release) and multiplies the craft's speed by `speed` (0.25-3); a timed one stays engaged `seconds`, at `speed` times the top speed, then cools down for `cooldown` capped at two thirds of it. `"guns": false` locks the guns while engaged. Missing numbers take the preset's (toggle 1.5x for 1 s, guns off; timed 4/3 for 6 s, 6 s cooldown, guns on). The template's own S-foils or boost then stay off.
- `stop`: where the hangar camera stops for it, as positions along its two camera routes (`camroute_0`, where the camera stands, and `camroute_1`, where it looks). Turning visits every stop in order of the first, ships among the stock bays.
- The mod's `frontend/hangar/dat` adds a ship record named `<id>` where it stands, plus `<id>_route` (its take-off), `<id>_camstart` and `<id>_camwatch` (the camera at its bay).

The RS64 Explorer's *New ship from this craft* writes all of this, for up to twenty ships: three in fixed spots between stock craft, the rest on the open floor, and *Place in hangar* moves one to any point on the floor. It also copies the template's cockpit as `c_<id>` and draws both HUD icons (IA8, the craft from above, nose up) from the ship's model, and its blueprint as a line drawing from above.

### Level rules

Rules add "when this happens, do that" to a level without code. They live in `assets/level/<folder>/rules.txt`, where `<folder>` is a mod level's folder or a stock level's `lv_<n>`. This one is `assets/level/lv_0/rules.txt`, for Ambush at Mos Eisley:

```text
# Hold the line once the first probe droid is down
when enter For_A3_Probe_Droid_01 if destroyed(A1_Probe_Droid)
    message 6 Hold the line
    wait 4
    music 92
end

when destroyed TIE_Bomber_01a
    add kills 1
end

when destroyed TIE_Bomber_01b
    add kills 1
end

when true: kills >= 2 and entered(For_A3_Probe_Droid_01)
    win
end

every 120 seconds
    voice 627
end
```

A rule is a `when` line, one action a line, then `end`; `#` starts a comment and indentation is free. Nothing is quoted: object names (which may have spaces, or parentheses as in `CIV_Hut_(NEW)_01`) are written as they are. A rule fires once unless its `when` line ends with `every time`, and its actions run in order with `wait` holding the ones after it.

| `when` line | Fires |
| --- | --- |
| `when enter <area>` / `when leave <area>` | something enters or leaves the trigger area |
| `when point <path event>` | an NPC passes the path event |
| `when destroyed <unit>` / `when health <unit> below <percent>` | the unit is destroyed / its health drops below that |
| `when start` / `when after <seconds>` / `every <seconds> seconds` | the mission starts / that long after it started / that often |
| `every frame` | every game frame, its actions from the top each time |
| `when run <name>` | another rule runs `run <name>` |
| `when objective <1-4> done` / `failed` | that objective of a level with its own `objectives` completes or fails |
| `when true: <condition>` | the condition becomes true |
| `when flag <1-128>` / `when counter <1-128> reaches <count>` | an objective flag is set / an objective counter reaches the count |
| `when custom <event> [for <object>]` | a native mod fires that event (for that object, when given); a new ship's special button fires `special_engaged`, `special_released`, `special_ready` and `fire_locked` (for the ship's id) |

| Action | Does |
| --- | --- |
| `voice <id> [after <seconds>]` / `recording <file>` | play a stock voice line (after a delay) / a MORT recording in the level's folder |
| `stop voices` | stop the voice lines playing and queued |
| `message <1-10> <text>` | show the text as a subtitle for that many seconds |
| `music <song>` | play a song id |
| `camera <name>` / `destroy <unit>` | cut to a camera position / destroy a unit |
| `win` / `fail` | end the mission |
| `complete objective <1-4>` / `fail objective <1-4>` | mark an objective (levels with their own objectives) |
| `wait <seconds>` | hold the next actions (not inside an `if`) |
| `if <condition>` ... `end` / `stop` | run the actions inside only while the condition holds / end this run of the rule |
| `run <name>` / `run <name> after <seconds>` | fire the `when run <name>` rules now / that long from now, while the rest goes on |
| `set <variable> <number, true, false, variable, flag(n), counter(n) or random(n)>` / `add <variable> <number>` | change a variable |
| `count_down <variable>` | take this frame's seconds off a variable, for a countdown tested with `if <variable> <= 0` |
| `flag <1-128> [value]` / `counter <1-128> [add]` | set an objective flag (default 1) / add to an objective counter (default 1) |
| `counter <1-128> = <value>` | set an objective counter |
| `show objective <1-4>` / `hide objective <1-4>` | show or hide that objective's line on the pause screen |
| `sound <cue>` / `damage <unit> <amount>` | play stock jingle 0-7 / take that much health off a unit |
| `send <unit> to <path>` | send a unit, such as a wingman, along a path |
| `side <unit> rebel`, `imperial` or `civilian` | switch the side a unit fights on (probe droids, radar dishes, power generators, buildings and the World Devastator keep theirs), also for one not loaded yet |
| `timer <0-7> <seconds>` | set a mission timer, which counts up from there |
| `song variable <0-31> <value>` / `song state <music item> <value or variable>` / `song ambient <music item> <value>` | set a song variable / a music item's state (such as `MUSICRNG_LevelSettings`) / its ambience |
| `tracking <scale>` / `effect <unit> <number> <whole number> <number>` | the stock scripts' tracking scale / their effect on a unit (the smoke on the Kessel train), numbers passed as the scripts give them |
| `<name> key=value ...` | a native mod's action; `spawn` (a wave the explorer adds) uses this form too |
| `craft.speed times=<n>` / `craft.guns on=<0 or 1>` | the player craft's speed times n (1 = normal) / its guns off or on, for the rest of the mission |
| `craft.animation at=<0-1>` / `craft.ready` | pose a new ship's special animation (-1 = the special's own) / end the special and its cooldown |

Any `when` line except `when true:` can end in `if <condition>`: the rule only fires while it holds, and one that fails stays ready for next time.

| Check | True when |
| --- | --- |
| `destroyed(<unit>)` / `entered(<area>)` | the unit was destroyed / the area was entered this mission |
| `health(<unit>) < 50` | the unit's health compares true (0 once destroyed) |
| `objective_done(<1-4>)` / `objective_failed(<1-4>)` | that objective is done / failed |
| `time > 120` | that many seconds have passed |
| `timer(<0-7>) >= 12` | a mission timer compares true |
| `distance(<unit>) <= 16` / `hitpoints(<unit>) < 200` | the unit's distance from the player / its hit points compare true |
| `speed() < -0.3` / `difficulty() == 2` / `random(<n>) == 0` | the craft's speed / the difficulty setting / a random 0 to n-1 compares true |
| `restarted()` | the mission restarted after the player lost a life |
| `<variable>` / `<variable> >= 3` | the variable is not 0 / compares true |
| `flag(<1-128>)` / `counter(<1-128>) >= 2` | an objective flag is set / a counter compares true |
| `<check>(<text>)`, such as `shields(player) < 30` | a check a native mod adds is true or compares true |

Combine checks with `and`, `or`, `not` and parentheses; comparisons are `<`, `<=`, `>`, `>=`, `==`, `!=`, against a number, a variable, `flag(n)` or `counter(n)`. Either side can add or take away more of those: `counter(10) + counter(11) == 20`, `counter(3) == 15 - counter(2)`. Variables are whole numbers (until `count_down` runs on one) that start at 0 each mission (`true` is 1, `false` 0), and every enabled mod's rules for a level share them.

The game skips a rule with a log line (`[rules] lv_1: line 7: ...`) when it does not read, names an object the level lacks, reads a variable no rule sets, or uses objectives on a level without its own; the others still run. In co-op, rules run on each player's game separately, and the second player's game does not see areas being entered.

An older `rules.json` still loads; when one mod folder has both files, `rules.txt` is used.

Each stock level's own mission script can be read as rules too: the explorer shows them under *Stock mission* in the Level-wide events list, read from your ROM, each named `stock_` and 8 hex digits. On a level marked proven (its stock rules replay the same as its script, solo and in co-op; ten levels so far, listed in [Make a Level Mod](../wiki/Make-a-Level-Mod.md)), a mod can change them in its `rules.txt`: a rule whose `when` line ends in `as stock_80103384` replaces that stock rule, and a line `remove stock_80103508` takes one out. The game then runs the level's stock rules with those changes in place of its script; on a level not yet proven it keeps the script and logs a line. Only the changed rules go in the mod, never the rest of the stock script.

In the explorer, rules are attached to the object they are about: select an area in Events mode, a path event in Paths mode, or a unit in Objects mode, and click *+* in the *Level events* list beside its panel, then *+ Add rule* (the object is given a unique name if it needs one). The list holds every rule that names the object, with a search box once it is long; clicking one opens it in a window beside the list. Each rule has an *Only if* box for its condition. *Level-wide events* (bottom right, under the level buttons) switches that list to the level-wide rules (a rule whose object was deleted shows there in red), and its script button shows the whole `rules.txt` to edit as text. Both boxes suggest names from the level as you type and underline in red whatever the game would skip, with the reason below; *Export mod* warns about rules whose object was deleted.

Anything the rules cannot say goes in a native mod, which can add its own actions, checks and `custom` events ([Level rules actions](../engine/modding-host-api.md#level-rules-actions)), and run any rules action or read and set rule variables from its own code. A code mod (`.nrm`) can do the same through the `rs64_run_rule_line`, `rs64_rule_var_*` and `rs64_fire_rule_event` exports.

The [exhaust-color](../../mods/exhaust-color/) mod is a different approach: it recolors every craft's exhaust from the player's ROM at startup, driven by a config option.

## Texture packs

A texture pack replaces the game's textures with higher-resolution or redrawn ones. It is separate from the mods above: it does not go in `mods/` or show in the MODS list.

### Using a pack

A pack is a `.rtz` file, a `.zip` or a folder, with `rt64.json` at its top level. Put it in the `texture_packs` folder next to `mods`. [RecompLauncher](https://recomplauncher.com) opens it with the *Texture packs* button.

Pick a pack in **GAME SETTINGS > TEXTURE PACKS**, in the main menu or the pause menu. It changes at once and is remembered. The first pack in name order loads until you pick another or OFF. The page shows only when the folder holds a pack. One pack loads at a time.

You can also drag a pack onto the game window at any time, even mid-mission. The game copies it into `texture_packs` and switches to it. A pack with the same name as one already there replaces it.

To load a pack for one run without changing your pick, start the game with it:

```bash
RogueSquadron64Recomp.exe --texture-pack my-pack.rtz
RogueSquadron64Recomp.exe --texture-pack my-packs --texture-pack-index 1
```

`--texture-pack` takes a pack or a folder of packs. With a folder it loads the first pack, or the one `--texture-pack-index` names, counting from 0. Packs count in A-Z order of their file or folder name, extension included and case ignored, so `pack10` comes before `pack2`. Only `.rtz` and `.zip` files and folders with `rt64.json` in them count. The log says `[RT64] texture pack 'my-pack.rtz' load OK` when the pack was found.

### Making a pack

To change a few textures on a model, an [asset mod](#asset-mods) is easier. For a pack:

1. Make a folder for the pack and put your PNG or DDS images in it. PNG is easiest to start with, and [a large pack should end up as DDS](#retexturing-the-whole-game).
2. Start the game with `--hle-dev-mode`, which turns on RT64's inspector. It is off by default in release builds.
3. Press **F1**, open the *Textures* tab, click *Load directory* and pick the folder.
4. Pause on a frame that shows the texture, right-click it, expand its tile and click *Replace*. Pick your image from the pack's folder.
5. Click *Save directory* in the *Textures* tab. This writes `rt64.json`.

**F4** turns the replacements on and off to compare them with the originals.

[RT64's texture pack guide](../../lib/rt64/TEXTURE-PACKS.md) covers the `rt64.json` format, DDS conversion and packing the folder into a `.rtz` to share.

#### Image sizes

- Scale both sides of a texture by the same whole number, such as 2x or 4x, and keep every detail in the same place.
- The game often stores a texture in a larger area, usually 16, 32, 64, 128 or 256 pixels a side, and shows only part of it. A pack image has to cover the stored size. For a 48x24 texture stored as 64x32, a 2x image is 128x64 with the picture in the top left 96x48. Fill the rest by repeating its last row and column.
- The stored size is the `width` and `height` in the `.tile.json` next to the texture in a [dump](#dumping-textures).
- Many textures are grayscale, with brightness also used as transparency (`"fmt": 4` in the `.tile.json`). Give those an alpha channel equal to the gray value.

#### Dumping textures

To map many textures at once, dump them as you play. This works in release builds and also turns on the inspector (**F1**):

```bash
RogueSquadron64Recomp.exe --texture-dump my-dump
```

Every texture the game loads is saved to that folder, so play through the levels you want to cover. If the inspector is already on, *Start dumping textures* in its *Textures* tab does the same. The files are raw texture data, not images: [RT64's `texture_hasher`](../../lib/rt64/TEXTURE-PACKS.md#generating-hashes) turns them into an `rt64.json`.

#### Retexturing the whole game

Work in PNG, then convert the finished images to DDS before you share the pack. PNG is fine for testing or a few small textures, but a full pack of them loads slowly and can fill the graphics card's memory.

| Format | Video memory for a 1024x1024 image | Use it for |
| --- | --- | --- |
| PNG | About 4 MB | Editing and testing |
| DDS (BC7) | About 1 MB, or 1.3 MB with mipmaps | The pack you share |

1. Convert each PNG to a DDS with the same name, in **BC7** format with **mipmaps**, using [Texconv](https://github.com/Microsoft/DirectXTex/wiki/Texconv) or [Compressonator](https://gpuopen.com/compressonator/). Mipmaps are smaller copies of the image that stop it shimmering in the distance. `rt64.json` needs no changes, because the game uses the DDS when both files are there.
2. Run these from the folder that holds your pack, using `texture_packer` from [RT64's texture pack tools](https://github.com/rt64/rt64/releases/tag/texture_pack_tools). The first makes a small preview of every texture to show while the full one loads. The second writes `my-pack.rtz` inside the pack folder, leaving out any PNG that has a DDS.

```bash
texture_packer my-pack --create-low-mip-cache
texture_packer my-pack --create-pack
```

Run both again whenever an image changes. Keep your PNGs, since BC7 loses a little quality each time an image is converted.

One BC7 pack works on every device. The Raspberry Pi, many phones and very old graphics cards can't read BC7, so the game unpacks it for them as it loads. That takes as much memory as PNG, so on those devices an image over 512 pixels is shown at a smaller size, taken from its mipmaps. Without mipmaps it loads at full size.

#### Limits in this game

- Textures the game redraws as it runs, such as the HUD radar, can't be replaced.
- Ground textures can't be replaced on D3D11 or on small GPUs.
- Dump textures with this game, not another RT64 build, because some textures get a different hash here.

## Light mods

A mod's `roguesq_lights.json` adds point lights to the ray-traced lighting (the RAY TRACING page's lights setting). A preset replaces an earlier one with the same name, read in this order: the game's built-in lights ([src/video/default_lights.json](../../src/video/default_lights.json), compiled into the game: the engine, laser, torpedo and pickup lights) always first, then every other enabled mod in MODS-list order (lower in the list wins; a newly installed mod starts at the top), then the copy next to the exe, which the F1 Lights tab saves and which wins over all of them.

- A preset with a `mesh` rides on a model part: `red_laser` lights every red bolt, `xwing#s0.p1` one X-wing part. Positions, radius and shadow offset are in the part's model units, or the radius in camera units with `"cameraUnits": true` (laser bolts are drawn at varying sizes).
- A mesh preset with `"emissive": true` makes those parts self-lit (the World Devastator's exhaust, the briefing room's light strips): they are never shadowed, cast no shadow, and glow in reflections and bounce light. It can have lights of its own or an empty `lights` array. With `"translucentOnly": true` only the part's see-through draws are self-lit and the rest still casts (the shuttles' exhausts are drawn inside their hull parts). The F1 Lights tab's mesh picker lists the keys drawn on screen.
- A preset without one lights a level: `level` is the level number (`-1` outside missions, `-2` or absent every level, `-3` the mission-select briefing room, `-4` the craft-select hangar) and positions are in the level's map space (512 per terrain cell, Y down; camera space in the front end).
- A preset with a `sprite` (`|`-separated `spr:<texture name>` keys, one per effect frame, such as `spr:explo_tex0`) replaces the automatic light of those fire, smoke and explosion sprites: its lights sit on each sprite showing one of those frames, the radius is a multiple of the sprite's size and the brightness follows its fade. In the RS64 Explorer's Effects tab, the bulb-plus button lights every frame of the open effect and previews the lights on the playing sprites; in game, the F1 Lights tab lists the keys drawn while the effect is on screen.
- A level preset can add haze, sunlit air near the camera that shows light shafts and the shadows of ridges and structures whatever the level's fog: `"haze": { "amount": 0.3, "range": 8000 }` (the share of sunlight a fully lit view `range` game units long scatters back; optional `"color": [r, g, b]`, default the level's mission sun colour, so the level's cutscenes match its mission). It draws with the RAY TRACING page's light shafts setting, and the preset may have an empty `lights` array.
- A level light with `"rectSize": [width, height]` is a glowing panel facing along `direction`: it draws as a solid face and lights what is in front of it.
- Any light can flicker (`flickerIntensity`, 0-1) or be a spotlight (`direction`, `spotMaxCosine` / `spotFalloffCosine`, RT64's negative cosines; the RS64 Explorer shows them as cone angles).
- Only 64 lights shine at once. A preset's `priority` decides which are kept when there are more (see the table below).
- A native or code mod can set a preset while the game runs, to move, recolour or switch a light from its own code ([`light_set`](../engine/modding-host-api.md#the-table)).

**Light priorities.** When more than 64 lights compete, each priority first takes up to its share of the slots (nearest lights first), then the slots still free go to the remaining lights, highest priority first. So every kind still shows in a busy fight, and nothing is wasted in a quiet one. A preset without `priority` gets its type's default; any other number only gets the slots left over. Players can change the shares in `roguesq_video.json` (`rayTracing.lightLimits`).

| Priority | Lights | Share |
| --- | --- | --- |
| 7 | Engine exhausts (built-in `exhaust_*`) | 12 |
| 6 | Pickups (built-in `upgrade_pickup`) | 4 |
| 5 | Effect sprites: explosions, fire (default for `sprite` presets) | 10 |
| 3 | Model parts: building glows, lamps (default for `mesh` presets) | 6 |
| 2 | Level lights (always; `priority` is not read for them) | 4 |
| 1 | Torpedoes (built-in `proton_torpedo`) | 2 |
| 0 | Laser bolts (any `red_laser`, `green_laser`, `ion_laser` light; never more than 8, `lasersMax`) | 4 |

The built-in lights include the briefing room's hologram and table ring and, generated from the models' own glow markers, the engines of every other craft and the lamps on level buildings and platforms.

Place and tune lights in the RS64 Explorer: right-click a model part or the ground and pick **Add light here** (or **Make it glow** on a part, which sets its material's ambient weight in `_HMT` to 255 so the game draws it at full brightness, and adds an emissive preset for parts drawn only with glowing materials), drag the bulb icon, and edit it in the Ray-traced lights panel, which also shades the view with the game's light formula (no shadows; a light sized in camera units shows its reach at a flying craft's scale, so it is only approximate on other models); Export mod ships the file. Once the explorer has the game folder (Play in game, or the panel's game-lights button), it also shows the game's own presets (`mods/*` and the copy next to the exe) under yours; models placed in a level show their mesh presets there at their real size; editing one saves an override of it in your mod, and deleting one switches it off there, since a mod can override another file's preset but not remove it. The running game re-reads every `roguesq_lights.json` within a second of one changing (next to the exe or in a mod folder), so an edit shows without a restart. In game, the F1 inspector's Lights tab edits the same presets live and Save library writes them. The field reference is in [debug-trace-env-vars.md](../engine/debug-trace-env-vars.md) (`roguesq_lights.json`).

## Code mods (`.nrm`)

A code mod changes game behavior by patching game functions. It is MIPS C compiled with GCC and packed into a `.nrm` by RecompModTool; the game recompiles it at startup with LiveRecomp. It needs no changes to the game itself.

### Getting started

The quickest start is the [mod template](https://github.com/MikeSemicolonD/RogueSquadron64RecompModTemplate), which builds a working example in one step and does not need this repo. The [syms README](../../syms/README.md) explains the template's layout and toolchain.

To build a mod inside this repo instead:

1. Install MIPS GCC (`mips64-elf-gcc`, `mips64-elf-ld`).
2. Download RecompModTool from a `modtool-v*` [release](https://github.com/MikeSemicolonD/RogueSquadron64Recomp/releases) (the upstream N64Recomp build can't write `instruction_patches.json`), or build it once:

   ```sh
   cmake --build build/N64ModernRuntime/librecomp/N64Recomp --config Debug --target RecompModTool
   ```

3. Create `mods/<name>/` with three files. [mods/infinite-secondary/](../../mods/infinite-secondary/) is the smallest complete example:
   - `mod.toml`, the RecompModTool manifest. Its `[inputs]` point at `../../syms/rogue_squadron.syms.toml` (function names) and `../../syms/rogue_squadron.datasyms.toml` (data names). The mod id must be a C identifier (`infinite_secondary`).
   - `CMakeLists.txt`, two lines that call `add_code_mod` from [tools/mods/code_mod.cmake](../../tools/mods/code_mod.cmake).
   - `src/*.c`, your code. Include `rs64_api.h` from [syms/include/](../../syms/include/).
4. Build it:

   ```sh
   cmake -S mods/<name> -B mods/<name>/build
   cmake --build mods/<name>/build
   ```

   The `.nrm` lands in `mods/`. Add it to `mods/platforms.json` to have the game build stage it next to the exe.

The whole of `infinite-secondary`:

```c
#include "rs64_api.h"

RECOMP_PATCH unsigned int getSecondaryWeaponCount(unsigned int craft, unsigned int weapon) {
    return 0xFF;
}
```

### What you can use

The SDK headers in [syms/include/](../../syms/include/):

- `rs64_api.h`: `RECOMP_PATCH` (replace a game function), `RECOMP_HOOK` / `RECOMP_HOOK_RETURN` (run code before a function or when it returns), `RECOMP_EXPORT`, and `RECOMP_CALLBACK` for the game events listed in [modding-host-api.md](../engine/modding-host-api.md#events-for-nrm-mods).
- The standard recomp modding API: `recomputils.h` (`recomp_alloc`, `recomp_printf`), `recompconfig.h` (`recomp_get_config_u32`, `recomp_get_config_double`, save and mod paths), `recompdata.h` (hashmaps, sets, slotmaps).

Call game functions by their name in `syms/rogue_squadron.syms.toml` (for example `rs_malloc`, `destroyTransientNpcSlots`). A `RECOMP_PATCH` name must match a function there. Reach game data by name from the datasyms file or by absolute address. While the multiplayer mod is on, a few per-player fields (such as `gObjectiveCounts`) are moved to host RAM; read them through `rs64_relocated(&field)`.

After symbols are renamed in the game, `cmake --build build --config Debug --target dump_syms` refreshes the syms files.

More examples:

- [mods/any-craft/](../../mods/any-craft/): lets you pick any craft on any level.
- [mods/larger-object-pool/](../../mods/larger-object-pool/): calls game functions.
- [mods/long-tow-cable/](../../mods/long-tow-cable/): a code-less mod of instruction patches, for functions too large to rewrite in C.
- [tests/mods/](../../tests/mods/): small probe mods used by the tests.

### Functions the game already patches

About 90 game functions carry fixes from the game's own recompiler config (`[[patches.hook]]` or `[[patches.instruction]]` entries in `rogue_squadron.toml`). After a regen they are listed in `RecompiledFuncs/patched_funcs.inl`, one `RECOMP_PATCHED_FUNC(name, kinds)` per function (kinds: 1 = hook, 2 = instruction patch, 4 = a hook that can't be replayed). For one of these functions:

- **`RECOMP_HOOK` / `RECOMP_HOOK_RETURN` work.** The game rebuilds the function from the ROM with your hook and re-applies its own fixes. Your `RECOMP_HOOK` runs first, before the game's entry hook, so it sees the arguments before any base guard acts on them. If a base hook makes the function return early, your `RECOMP_HOOK_RETURN` does not run for that call. Only a kind-4 function refuses hooks ("Hooks a function the base game patches in its recompiler config").
- **`RECOMP_PATCH` is refused** ("Attempted to replace a function that's been patched by the base recomp"), because your replacement would drop the fix (a crash guard, a pacing change or a relocated address).
- **`RECOMP_FORCE_PATCH`** replaces it anyway and logs `Mod <id> force-replaces 0x...`. Your copy must carry every base fix itself; find them by function name in `rogue_squadron.toml`.
- To change a few instructions, use an instruction patch (next section) instead of copying the function.

[tests/mods/replay-probe/](../../tests/mods/replay-probe/) hooks `mainGameLoop` and `runInMissionFrame` this way.

### Instruction patches

A mod that changes only a few instructions (a constant, a limit, a load address) can list them in its `mod.toml` instead of copying the function:

```toml
[[patches.instruction]]
func = "loadEffectModelInstancePool"
vram = 0x800AE1B0
expect_asm = "sltiu $v0, $s1, 60"
asm = "sltiu $v0, $s1, 240"
```

`func` is a name from `syms/rogue_squadron.syms.toml`, `vram` the instruction's address, `expect_asm` the original instruction (checked at build and load time) and `asm` its replacement. This one is from `long-tow-cable`.

Use `value` / `expect` (raw instruction words) instead of `asm` / `expect_asm` for branches and jumps. When `build/Debug/rogue_squadron.z64` exists, the build fills in a missing `expect` from the ROM and checks every one. A mod can be patches only: `add_code_mod(<name>)` with no sources and no `elf_path` in `mod.toml`.

RecompModTool writes the patches into the `.nrm` as `instruction_patches.json` (a folder mod can ship that file directly). At load the game:

- refuses a patch whose original word doesn't match the ROM (naming the address),
- refuses two mods writing different words to one instruction,
- rebuilds each patched function with the patches, the game's own fixes and any mod hooks applied, and logs `Mod instruction patches: N in M functions`.

[mods/long-tow-cable/mod.toml](../../mods/long-tow-cable/mod.toml) is 24 commented patches that raise the tow cable's 60-segment ring to 240, shorten each segment and move the walker pull further back from the ship. The multiplayer mod's per-player data relocation is 200 more, generated by `mods/multiplayer-native/tools/gen_relocation.py`.

### Gotchas

- **Linker script.** A code mod links with `syms/include/mod.ld` unless its folder has its own `mod.ld`. RecompModTool finds each hook's target from its output section name (`.recomp_hook.<func>`), so a custom script must not merge hook sections into one output section. If it does, every hook is dropped without an error.
- **`$ra` as data.** LiveRecomp does not set the link register for `bltzal` / `bgezal`, so a `RECOMP_HOOK` on a function that reads `$ra` as a data pointer (some MusyX and voice filters do) will misbehave.

## Native mods

A native mod is a shared library (`.dll` / `.so`) listed under `native_libraries` in its folder's `mod.json`. It can provide menu behavior (`@export` names, below) and take the host API, a table of functions for hooking game code, supplying live menu text, filtering the pad and sharing flags. The library sits next to `mod.json`, and its name there is a plain file name without a folder or extension. A mod that names one anywhere else is not loaded. Every rebuild is a new library to the game, so start it with `--trust-mods` while you work on one and it won't ask. See [modding-host-api.md](../engine/modding-host-api.md), and [mods/native-demo/](../../mods/native-demo/) for a complete example. A native library must export `uint32_t recomp_api_version = 1`.

## Menu behavior from your own code (`@export`)

A menu button in your mod's `roguesq_menu.json` can call your own code by writing its export name with a leading `@`:

| Button | Calls |
| --- | --- |
| `"action": "@doThing"` | `doThing` |
| `"toggle": "@myToggle"` | `myToggle` to flip, `myToggle_get` to read the state |
| `"slider": "@myVolume"` | `myVolume` to set (value in `min..max`), `myVolume_get` to read |

In a `.nrm` mod these are `RECOMP_EXPORT` functions: `void f(void)`, `unsigned int f_get(void)`, `void f(int value)`. In a native library they have the recomp signature `void f(uint8_t* rdram, recomp_context* ctx)`: a get returns its value in `ctx->r2` and a slider set reads its value from `ctx->r4`. They run on a 16 KB guest stack of their own, so MIPS code can call game and runtime functions.

Working examples: [mods/native-demo/](../../mods/native-demo/) (native) and [tests/mods/menu-probe/](../../tests/mods/menu-probe/) (`.nrm`).

A `.nrm` mod ships its menu file by packing it: add `additional_files = [ "roguesq_menu.json" ]` under `[inputs]` in `mod.toml`.
