# Adding menus and buttons

A mod can add, hide, reorder and replace entries in the front-end menus (title screen and options) and the in-mission pause menu by shipping a `roguesq_menu.json`. No code and no rebuild are needed: edit the JSON and relaunch.

The first half of this page is the guide for mod authors. The second half, [Internals](#internals), documents the game's menu structures and how the button system drives them, for when you need to extend the system itself. For mod packaging in general (folders, `mod.json`, code mods), see [modding.md](modding.md).

## Quick start

1. Make a folder in `mods/` with a `mod.json` (see [modding.md](modding.md#where-mods-live-and-how-they-are-enabled)). Without it the folder is not loaded.
2. Add a `roguesq_menu.json` next to it:

   ```json
   {
     "buttons": [
       { "id": "fs_menu", "menu": "game_settings", "type": "toggle",
         "toggle": "fullscreen", "label_on": "FULLSCREEN: ON", "label_off": "FULLSCREEN: OFF",
         "after": "high_resolution" }
     ]
   }
   ```

3. Launch the game and enable the mod in the Mods window (**F6**).

That is a complete menu mod. The RS64 Explorer's *Menus* tab edits these files on a preview of the game's menus: pick a menu, click an entry to hide or replace it or add buttons beside it, drag buttons and titles to move them, and set every field below; *Import* opens an existing menu mod, and the upload icon offers the settings, actions and conditions of the mods in your game folder, folders and `.nrm` files alike (from their `roguesq_menu.json` and `mod.json` config options). Working examples:

- [mods/quit-prompt/](../../mods/quit-prompt/): adds a YES/NO confirm to the built-in QUIT by reusing its id.
- [mods/menu-example/](../../mods/menu-example/): a custom page whose entries call the mod's own native library.
- [mods/native-demo/](../../mods/native-demo/): buttons, toggles and a Sound Settings slider backed by a native library.
- [mods/display-settings/](../../mods/display-settings/): DISPLAY SETTINGS in place of HIGH RESOLUTION, with nested RAY TRACING and ADVANCED pages shared by the front end and the pause menu, a HUD LAYOUT page in the pause menu, cycles, sliders, and `requires` per platform and GPU.
- [mods/multiplayer-native/roguesq_menu.json](../../mods/multiplayer-native/roguesq_menu.json): the co-op lobby, with live status lines.

## Where menu files are read from

Menu files are layered in this order. A button with the same `id` as an earlier one replaces it in place, so a mod overrides a default (or an earlier mod) by reusing its id.

1. Built-in defaults: the main-menu `QUIT` and the pause `QUIT TO DESKTOP` (desktop only), and the main-menu `MODS` (id `mods`), which opens the game's own mod list: every installed mod in load order with its ON/OFF state, and OPEN MODS FOLDER on desktop. A mod's row opens its page: its name, version, authors and description, ENABLED, PRIORITY to move it in the load order (left / right, or a tap on either side of the value), SETTINGS for its config options when it has any (choices and numbers step the same way; text is shown only), and CREDITS / LICENSE when it ships those files. Changes save to `mods.json`; ones that apply at the next start show RESTART REQUIRED. Like `quit`, a mod can hide or move it by its id. TEXTURE PACKS (ids `texture_packs` on `game_settings` after HIGH RESOLUTION's slot, `texture_packs_pause` on `pause_game_settings` above BACK) shows while the texture packs folder holds a pack, and lists OFF and each pack.
2. A `roguesq_menu.json` next to the exe, if present.
3. Each enabled mod's `roguesq_menu.json`, in mod order. A folder mod keeps it in its folder; a `.nrm` code mod packs it with `additional_files = [ "roguesq_menu.json" ]` under `[inputs]` in its `mod.toml`.

## Button reference

### Example

```json
{
  "buttons": [
    { "id": "quit", "menu": "main_menu", "type": "action",
      "action": "quit", "label": "QUIT", "confirm": "QUIT THE GAME?", "x": -165, "y": 0 },

    { "id": "fs_menu", "menu": "game_settings", "type": "toggle",
      "toggle": "fullscreen", "label_on": "FULLSCREEN: ON", "label_off": "FULLSCREEN: OFF",
      "after": "high_resolution" },

    { "id": "vol", "menu": "sound_settings", "type": "slider", "slider": "@myVolume",
      "label": "MOD VOL", "label_off": "MIN", "label_on": "FULL",
      "min": 0, "max": 100, "step": 10, "replace": "restore_defaults" }
  ],
  "hide": { "game_settings": ["crosshairs"] }
}
```

### Common fields

| Field | Meaning |
| --- | --- |
| `id` | Stable identifier. A later button with the same id overrides this one; other buttons can anchor to it. |
| `menu` | Where the button goes. Front end: `main_menu`, `options`, `game_settings`, `sound_settings`, `controller_settings` (not while the `controls-menu` mod is enabled: its rebind list owns that screen). Pause: `pause`, `pause_game_settings`. Any other name is a custom page (see [Custom pages](#custom-pages)). |
| `type` | `action`, `toggle`, `cycle`, `slider`, `submenu`, `label` (a line the cursor skips, such as a status line), or `notice` (opens a page of text). |
| `requires` | A condition the button needs to show, or a list of them that must all hold, checked each time the menu is built: `desktop` (not Android), `windows`, `web` (the browser build), `front_end` (not in the pause menu, for settings the game only reads at a level load), `vr` (the game is running in a headset), `ray_query` (the GPU supports ray queries), `expansion_pak`, `frame_interpolation` (it is on), `legacy_terrain` (LEGACY TERRAIN is on), `restart_required` (a setting read only at launch, such as the renderer backend or VR mode, was changed), `hdr_display` (HDR is on for the game's monitor, or the display offers an HDR swap chain where the system does not say), `hdr_custom_white` (HDR brightness is set by hand, not by Windows), `openxr` (the build has VR support), `mod:<mod id>` (that mod is enabled), `config:<mod id>:<option id>` (that mod config option is set: not its first choice, or non-zero; `config:<option id>` names the button's own mod's), or any condition a native mod registers. A leading `!` asks for the opposite (`"!config:my_mod:hard_mode"`). |
| `x` / `y` | Position offsets for front-end entries. |
| `sound` | Front end only: the sound played when the button is pressed, in place of the game's: `confirm` (the usual select), `back`, `reject`, `move`, `toggle`, `type`, `delete`, `none`, or an SFX id from 0 to 127. Without it, submenu buttons play `confirm`, in-place toggles `toggle` and actions nothing. A page's BACK and a `confirm` prompt's NO play `back`. |
| `flags` | Pause menu entries only, rarely needed: the game's entry flags (default `16385`, drawn and selectable; the bits are under [Pause menu](#pause-menu)). |

Page entries also take:

| Field | Meaning |
| --- | --- |
| `gap_after` | Extra pixels below the line. On the page's last line it does nothing in the front end, where BACK keeps its place. On a pause-menu page the last line's gap moves BACK down. |
| `scale` | Text scale (default 1). |
| `row` | Entries with the same row name share one line, left to right in JSON order. Place them with `x` and put `gap_after` on the last one. Up/down moves by line; left/right moves within the row. |
| `label_src` | Name of a live text source; the label follows it every frame (see [Live labels](#live-labels)). |
| `input` | On an `action` with `label_src`: draw the entry as a text field, a box this many units wide centered on `x` (1 unit is 1.25 px of the 640 x 480 screen). The text starts at the left edge, and its start is cut when it gets too long. The mod takes the typing itself (`add_key_handler`, `text_input`) and returns the text so far, with `\|` at its end for the caret. Put a `label` in the same `row` to name the field. Example: the ACCOUNT page in [mods/retroachievements](../../mods/retroachievements/roguesq_menu.json). |
| `left_action`, `right_action` | On an `action`: actions fired by left / right while the entry is selected (A still fires `action`), for a pager line such as the multiplayer list's `< REFRESH >`. While the line starts with `<`, a tap or click on its left half fires `left_action`. |
| `note` | On a `label`: draw it as small white text instead of a line, so it does not use one of the page's 12 entries. One a page, its `requires` checked every frame; `y` places it (default -146, under the title, where the lines move down to make room for it; at -160 or above it sits between the title and the first line and they don't). Front end only: the pause menu leaves it out. Caps, digits and `:;.,?!-'&()/%` only. |

In the front end every page has its title near the top and BACK near the bottom, with its lines centered between them. A page with more lines than fit draws them closer and smaller. The button that opens a page can set `title_y` to move the title: the offset counts from a place 18 pixels lower for each entry fewer than 8.

### Fields per type

- **`action`**: `action` (a [behavior key](#behavior-keys)), `label`, and optional `confirm`. A non-empty `confirm` shows a YES/NO prompt with that text; YES runs the action. Optional `text` shows in small white letters under the question, up to 3 lines.
- **`notice`**: `label` (the entry's text), optional `title` (the page heading, default `label`) and `text`. Selecting it opens a page with the title at the top, `text` in small white letters under it (wrapped, up to 12 lines, a `\n` starts a new line) and BACK at the bottom. Front end only: the pause menu leaves it out. Example: the ABOUT entry in [tests/mods/menu-probe](../../tests/mods/menu-probe/roguesq_menu.json).
- **`toggle`**: `toggle` (a behavior key), `label_on`, `label_off`. The label shows the current state; selecting it flips the state. On `game_settings`, a toggle that `replace`s a native entry relabels in place, like the native STEREO/MONO switch (`replace: crosshairs` is the supported slot). On a custom page, toggles, cycles and sliders relabel in place with no menu transition, except a toggle whose key another button names in `requires` (its change adds or removes lines, so the page rebuilds). Toggles in native menus rebuild the menu.
- **`cycle`**: `cycle` (a behavior key), `label`. The label shows `LABEL: CHOICE`; selecting it steps to the next choice and wraps. Optional `labels` (one per choice, each a string or a language map) replace the built-in choice text, and `label_other` replaces `CUSTOM`, shown when the setting matches no choice.
- **`slider`**: `slider` (a behavior key), `label` (title), `label_off` / `label_on` (endpoint text, default OFF/MAX), `min` / `max` / `step`. A slider is the game's own volume widget, with its own value that does not affect audio, on a custom page (front end and pause menu) and in `sound_settings`, where it must `replace` a native entry. Up to three per menu get the widget (its value lives in one of the free settings bytes `0x80130B65`-`67`); past that, or with a `confirm`, a slider is a text bar in the label, stepped on select; `bar_width` (cells, default 10), `bar_filled` (default `|`) and `bar_empty` (default a space) shape it.
- **`submenu`**: opens a custom page, or a front-end menu when `page` names one (`controller_settings` opens the rebind list). `page` (the page name), `label` (the opener's text), optional `title` (the page heading, default `label`), optional `action` (run when the page opens) and `leave_action` (run when the player leaves it).

### Languages

The game's text comes in English, German and French (OPTIONS > LANGUAGE, or `--language en|de|fr`). Any text field (`label`, `label_on`, `label_off`, `title`, `confirm`, `text`, `label_other` and each `labels` entry) can be a map from language code to text instead of a string; a missing language falls back to `en`:

```json
{ "id": "fs_menu", "menu": "game_settings", "type": "toggle", "toggle": "fullscreen",
  "label_on":  { "en": "FULLSCREEN: ON",  "de": "VOLLBILD: AN",  "fr": "PLEIN ECRAN: OUI" },
  "label_off": { "en": "FULLSCREEN: OFF", "de": "VOLLBILD: AUS", "fr": "PLEIN ECRAN: NON" } }
```

Labels follow the language of the text the game has loaded and switch when the player picks another. The front-end menu font has A-Z, 0-9, some punctuation and Ä Ö Ü only, so French text drops its accents as the game's does (`FRANCAIS`). Text is UTF-8 in the file; a character the font can't index shows as `?`.

A map can also name a text key, so other mods can translate the label without editing your file:

```json
{ "id": "ds_open", "label": { "key": "display_settings", "en": "DISPLAY SETTINGS", "de": "ANZEIGE" } }
```

For the active language the key's text comes first: a language mod's `lang/menu.json` (`{ "display_settings": "表示設定" }`), then any enabled mod's `menu_text.json` (`{ "de": { "display_settings": "BILDSCHIRM" } }`, any code, later mods win), and only then the map's own entries. So a translation pack can cover several menu mods, including German or French text they lack.

A live row (`label_src`) is translated the same way, with its English text as the key: the whole line, else its longest start that ends in a space (`"PASSWORD "`) followed by the rest looked up again, with trailing dots kept. Text with no entry, such as a name or an address, shows as it is. The multiplayer, Steam and RetroAchievements mods keep their translations in their own `menu_text.json`. A native mod that builds a line from parts reads the host flag `text_language` (0 English, 1 German, 2 French) and picks its words itself.

A language mod adds its own code, an ISO 639-1 language code such as `"ja"` (not the country code `jp`; see [modding-languages.md](modding-languages.md#folder-layout)): a label map entry for it is used while that language is active, drawn with the mod's glyphs. With a language mod installed, OPTIONS > LANGUAGE lists every language (built-ins, then mods, up to 7) and a pick reloads the game's text through its own LANGUAGE path; a mod language's `name` shows there, or its code when the name needs glyphs the current language lacks.

### Placement

By default a button is appended after the existing entries. To place it:

| Field | Effect |
| --- | --- |
| `order` | Integer sort key. Native entries have implicit orders (index × 10), so `order: 45` lands between natives 4 and 5. |
| `before` / `after` | Anchor to a [native alias](#native-aliases) or another button's id. A native another mod hid or replaced still anchors where it stood (DISPLAY SETTINGS stands in HIGH RESOLUTION's place). An anchor that names nothing on the menu puts the button last and logs `[menu] <id>: after <name> is not on <menu>; placed last`. |
| `replace` | Take a native entry's position and remove it. |
| `index` | Final position among the visible entries, 0-based; negative counts from the end (`-1` = last). Applied after the fields above, and wins over `order` / `before` / `after`. Out of range lands at the nearest end. |
| top-level `hide` | `{ "<menu>": ["alias", ...] }` removes native entries. |
| top-level `titles` | `{ "<menu>": { "label": ..., "x": 0, "y": 0 } }` replaces a front-end menu's title (a page's too). `label` is a string or a language map like any label; `x` moves it 1.25 px per unit from the centre and `y` is its top offset (the game's own titles use 10); an offset left out keeps the game's. Pause menu titles can't be changed. |

### Native aliases

Anchors and `hide` name native entries by alias:

- `main_menu`: `start`, `options`.
- `options`: `biographies`, `elite_rogues`, `passcodes`, `game_settings`, `sound_settings`, `controller_settings`, `back`.
- `game_settings`: `auto_roll`, `auto_level`, `free_camera`, `crosshairs`, `high_resolution`, `restore_defaults`, `back`.
- `sound_settings` (slider `replace` targets): `music`, `sound_fx`, `speech`, `subtitles`, `stereo`, `restore_defaults`, `back`. A slider takes the place of the entry it replaces (the demo replaces `stereo`, the row that steps MONO, STEREO and SURROUND).
- `pause_game_settings`: `auto_roll`, `auto_level`, `free_camera`, `crosshairs`, `displays`, `cockpit`, `back`. A button without placement goes above BACK, where the game leaves a gap.
- `controller_settings`: `back`. The game draws a controller diagram over this screen, so give new buttons a `y` that keeps them clear of its labels (BACK itself carries `y` 283). The controls-menu mod replaces the screen while it is enabled, and buttons for it don't show then.
- `pause`: `continue`, `abort_level`, `game_settings`, `sound_settings`. The title and objectives above CONTINUE stay where they are; a button without placement goes at the end.

The tables are `kNativeAliases` and `pause_native_alias()` in [src/game/menus/menu_layout.h](../../src/game/menus/menu_layout.h) and `snd_alias_slot()` in [src/game/menus/menu_config.cpp](../../src/game/menus/menu_config.cpp); extend them to expose more entries.

### Behavior keys

The value of `action`, `toggle`, `cycle` or `slider` names what the button does.

Built in:

- **Actions:** `quit`, `touch_layout` (opens the touch-control layout editor, Android and web), `reset_controls` (mouse sensitivity, smoothing, dead zone and rumble back to their defaults, invert and gyro off), `reset_flight` (the four game flight options to the game's defaults), `reset_hud` (every HUD LAYOUT move and size back to the game's own), `open_mods_folder` (opens the mods folder in the file browser; desktop only, so give the button `"requires": "desktop"`), `save_log` (saves this run's and the previous run's log as one file in Downloads/RS64; not in the browser, so give the button `"requires": "!web"`, and `"label_src": "save_log_status"` shows whether it worked), `sound_test` (on a `submenu` button with `"page": "theater"`, plays the sound test, see [mods/sound-test](../../mods/sound-test/roguesq_menu.json)) and `none` (no-op, for info rows). The multiplayer mod adds `mp_host`, `mp_edit`, `mp_leave`, for its JOIN GAME page `mp_join_open`, `mp_join_leave`, `mp_list_more`, `mp_list_prev`, `mp_list_next`, `mp_pick_0`-`mp_pick_5`, and for HOST SETTINGS `mp_name_edit` and `mp_pin_edit`.
- **Toggles:** `fullscreen`, `gyro` (Android gyro aiming), `widescreen`, `frame_interpolation`, `vsync`, `triple_buffering` (applies on the next frame), `cutscene_draw_distance` (cutscenes keep the game's own view distance and fog), `skip_intro` (boot straight to the main menu), `skip_any_cutscene` (START or B skips the startup credits screen, and cutscenes and crawls not seen yet, and A, B or START ends an in-mission camera sequence after its first second, with play going on), `legacy_terrain` (the game's own terrain instead of the whole-map pass; caps the draw distance at 1.3X), `framebuffer_writeback` (copy rendered frames back to the emulated RAM; off is faster on slow GPUs), `vr_mode` (start in a VR headset; takes effect at the next start), `hdr_output` (HDR picture; applies at the next frame, and follows Windows HDR being turned on or off), `hdr_white_auto` (HDR brightness follows Windows; off sets it to 200 nits), and the ray-tracing switches `rt_lights`, `rt_shadows`, `rt_soft_shadows`, `rt_fog_shafts`, `rumble` and `invert_x` / `invert_y` (flip the steering stick while flying; saved to `roguesq_input.json`), `auto_bank` (off: the craft turns flat instead of banking into a stick turn, and R still rolls), and the game's own `auto_roll`, `auto_level`, `free_camera` and `crosshairs` (saved in the pilot's save like the native rows). Settings toggles are saved to `roguesq_video.json` and apply live. A set `ROGUESQ_RT_*` env var pins a ray-tracing switch without changing the file.
- **Cycles:** `draw_distance` (1X, 1.25X, 1.5X, 2X, 2.5X, 3X, 4X, 6X, 8X, the same setting as the slider; legacy terrain caps it at 1.3X), `terrain_tessellation` (LOW, MEDIUM, HIGH, ULTRA: the default terrain's detail, 1, 2, 4 or 8 quads per step, CUSTOM for another saved value), `resolution` (AUTO, 1X-4X), `antialiasing` (OFF, FXAA, MSAA 2X/4X/8X, SSAA 2X/4X), `target_fps` (DISPLAY, then each refresh rate the window's monitor supports; used while frame interpolation is on), `texture_filter` (BILINEAR, 3-POINT), `upscale_filter` (NEAREST, LINEAR, AA PIXEL), `graphics_api` (AUTO, VULKAN, D3D12, D3D11; applies at the next start, falling back to another one that starts), `start_view` (STANDARD, COCKPIT, CLOSE, FAR, FARTHEST: the view a craft starts a mission in, from the next mission), `hud_element` (RADAR, HEALTH, LIVES, SECONDARY: the part of the mission HUD the `hud_x`, `hud_y` and `hud_size` sliders change). They apply at the next frame and are saved to `roguesq_video.json`; an MSAA change rebuilds the render targets, a pause of a second or so. `input_device` (AUTO, KEYBOARD AND MOUSE, each connected gamepad, FLIGHT STICKS) picks the one device that flies, saved to `roguesq_input.json`: menus and cutscenes still take every device, and unplugging it in flight pauses the game until it is back.
- **Sliders:** `draw_distance`, the draw-distance multiplier as a percent (use `"min": 100, "max": 800`; legacy terrain caps it at 130). The base game has no draw-distance UI; `mods/display-settings` adds one with the cycle. `mouse_sensitivity` (thousandths, 5-300), `mouse_smoothing` and `deadzone` (percent; the gamepad's and every joystick's) are saved to `roguesq_input.json`, as the F6 window does. `hdr_paper_white` (HDR brightness in nits, 80-400) and `hdr_boost` (how far highlights go past white, percent) apply at the next frame and are saved to `roguesq_video.json`. `hud_x`, `hud_y` (how far the `hud_element` part of the HUD moves from its own spot, right and down in steps of the 512x448 picture) and `hud_size` (percent, 50-200) also apply at the next frame and are saved to `roguesq_video.json`. On a pause page named `hud_layout` the HUD stays visible behind the sliders.

From your own mod:

- **`config:<option id>`** shows one of your mod's config options. An `Enum` option is a toggle that steps to the next value when selected: with two values and `label_on` / `label_off` it shows those, otherwise `LABEL: VALUE`. A `Number` option is a slider over the button's `min` / `max` / `step` (match them to the option). The value is saved with the mod's config; code reads it with `recomp_get_config_u32` / `recomp_get_config_double`.
- **`@name`** calls a function your mod exports. See [modding.md](modding.md#menu-behavior-from-your-own-code-export) for the naming and signatures.
- Native mods can register named actions and conditions with the host API (`add_action`, `add_condition`; see [modding-host-api.md](../engine/modding-host-api.md)).

### Custom pages

A `submenu` button opens a page: its own titled screen in the native style. Buttons whose `menu` is the page name are its entries, and a BACK entry is added automatically.

```json
{ "type": "submenu", "menu": "main_menu", "page": "mymod", "label": "MY MOD",
  "title": "MY MOD SETTINGS" },
{ "type": "toggle",  "menu": "mymod", "toggle": "@myFlag",
  "label_on": "FLAG: ON", "label_off": "FLAG: OFF" },
{ "type": "action",  "menu": "mymod", "action": "quit", "label": "QUIT",
  "confirm": "QUIT THE GAME?" }
```

Limits: 7 entries per page (the 8th is BACK). A page opens from any front-end menu, Game Settings included, and from another page: a `submenu` entry on a page opens a nested page. B and BACK return to the menu or page that opened it.

### Pilot-first pages

A `main_menu` action with `"transition": "account"` goes to the pilot select, like START. Add `page` (and optionally `title`, `leave_action`) and choosing a pilot opens that page instead of mission select. When the page's `exit_when` condition holds (a host condition such as `mp_ready`), the game continues to mission select with the pilot loaded. The multiplayer lobby works this way.

`"transition": "language"` on an action opens the game's LANGUAGE page, which on the original cartridge is a GAME SETTINGS entry shown only on PAL consoles. The built-in `language` button (OPTIONS, above BACK) uses it; a mod can move it by overriding that id.

### Live labels

A page entry with `label_src` shows text from a named host text source, updated every frame without rebuilding the menu. Sources are registered by native mods with `add_text_source` ([modding-host-api.md](../engine/modding-host-api.md#text-sources)). The only ones today are the multiplayer lobby's: `mp_status`, `mp_address`, `mp_host_label`, `mp_online`, the game list's `mp_list_status`, `mp_game_0`-`mp_game_5`, `mp_list_more`, and HOST SETTINGS' `mp_name_label`, `mp_pin_label`.

### Mouse and touch

Mouse and touch need no extra fields. Hit areas come from each entry's drawn text, position and scale, so they follow your `x`, `y`, `scale`, rows and live labels. Hovering or tapping highlights an entry and clicking confirms it; a `label` gets no hit area; right click is back, except on a `cycle` (or a mod choice option), where it steps to the previous choice. A `confirm` prompt's YES and NO are clickable too.

Sliders:

- A `sound_settings` slider uses the native volume bar: click or drag it to set the value.
- Any other slider is a text bar. Clicking on the bar part of the label sets the value at that point, rounded to `step`; clicking the label text steps it once, like confirming with a pad. The position is exact only when `bar_filled` and `bar_empty` are strings of the same length. With the default blank `bar_empty`, the empty cells are not drawn so the line stays centred, and a click steps the value.

### Text the menu font can draw

Labels use the front-end font: upper-case `A`-`Z`, `0`-`9`, spaces and `;:_'/&",!?-`. `<` and `>` draw as filled arrows, `{` and `}` as hollow ones, and `.` is built at runtime. Lower case and other characters such as `(` `)` `+` `#` draw as blanks.

### Gotchas for mod authors

- A folder mod needs a `mod.json`, or its menu file is never read.
- The front-end menus hold at most 12 entries. Past 9 lines BACK leaves the screen, so the host drops spacer lines first, then entries past 12. The main menu keeps its last entry just above the bottom edge, so the list moves up as entries are added, from four with every mod off.
- The pause menus show at most 28 lines and about 500 characters per menu, but past about 18 lines a page runs off the emblem. A slider takes 4 lines. The root `pause` menu, `pause_game_settings` and pages take as many buttons as fit, and the log names each button left out.
- A page opens from the pause menu too: a `submenu` button on `pause_game_settings` (or on a page) opens the same page in a mission, with the same entries. B goes back one level.
- Mods that ship with the game are listed in [mods/platforms.json](../../mods/platforms.json); see [modding.md](modding.md#shipping-a-mod-with-the-game).

---

## Internals

The rest of this page is for people changing the button system or the game's menus directly. It describes the game structures (from the decomp) and how [src/game/menus/menu_config.cpp](../../src/game/menus/menu_config.cpp) drives them through `[[patches.hook]]` entries in `rogue_squadron.toml`. Nothing here requires editing `RecompiledFuncs/funcs_*.c`.

### Two separate menu systems

| | Front-end menu | Pause menu |
| --- | --- | --- |
| Where | Title/options screens | In-mission (START during gameplay) |
| Overlay | `.ovl.menu` | `.ovl.mission` |
| State struct | `gCurrentMenuData` @ `0x800CE730` | HUD-ext struct `func_800C0084_type` |
| Entry model | `menu_entries[8]` + per-entry sub-type | `PauseMenuStuff[]` arrays, `0xFFFF`-terminated |
| Builder | `setupMenuData` `0x800BA0F0` | `func_800C298C` `0x800C298C` |
| Input/dispatch | `menuControllerInput` `0x800B47D0` | `func_800C1D3C` `0x800C1D3C` |

They share no state.

### Front-end data model: `gCurrentMenuData` @ `0x800CE730` (0x194 bytes)

The game's struct is 0xF8 bytes with 8-entry arrays. `menu_rows.toml` (generated by `tools/re/gen_menu_rows.py`) widens it to 12 entries: `menu_entries`, `entry_size_scaler` and the +0xB0 floats grow in place, the other arrays move past +0xF8, the snapshot copy that used to follow it (`D_800CE830`) moves to host RAM, and text group 5's fixed elements 8-12 move to 12-16 so entry i keeps element i. Host code takes the offsets from `rs64::menu::kRow*` in `menu_layout.h`.

| off | field | notes |
| ---- | ---- | ---- |
| +0x00 | `char* screen_title` | title string |
| +0x04 | `u8 current_menu` | `enum Menu` (0 = MAIN_MENU) |
| +0x05 | `u8 back_menu` | menu the "Back" entry returns to |
| +0x08 | `char* menu_entries[12]` | one pointer per visible line |
| +0x50 | `s16 title_xy[2]` | the title's x,y |
| +0x54 | `f32 entry_size_scaler[12]` | per-entry text scale (default set by builder) |
| +0xF8 | `s16 entry_xy_offsets[12][2]` | per-entry x,y (game: +0x30) |
| +0x128 | `u32 unk74[12]` | per-entry param; for sub-type 1 = target `enum Menu` (game: +0x74) |
| +0x188 | `u8 unk28[12]` | per-entry **sub-type** (drives selection; game: +0x28) |
| +0x94 | `u8 current_menu_entry` | highlighted index |
| +0x95 | `u8 num_menu_entries` | visible count |
| +0x96 | `s16 list_base` | list y origin, set per menu (default 40; main 165, options 20/30, 4 and 5 are -90); entry i's y = `list_base + 36*i - 18*n + entry_xy_offsets[i].y`, x = `entry_xy_offsets[i].x` centered (setupMenuData tail 0x800C4CF0) |
| +0x98 | `u16 active_entries` | bitmask, bit i set if entry i is selectable |
| +0xA0 | `f32 highlight_timer` | pulse animation |

`enum Menu`: `MAIN_MENU=0, ACCOUNT_SELECTION=1, OPTIONS=2, GAME_SETTINGS=3, ELITE_ROGUES=4, CONTROLLER_SETTINGS=5, SOUND_SETTINGS=6, CHEAT_MENU=7, BIOGRAPHIES=8, LANGUAGE_SELECT=9, SHOWROOM=10, CONCERT_HALL=11, AT_THE_MOVIES=12`.

Ids 13 and up are custom pages and `0xFF` means none. The game calls `setupMenuData` with constants 0, 2, 4 and 9 (`menuControllerInput`) and 10 (`menuSubtype02Handler`); every other id comes from an entry's `unk74` target. `gCurrentMenuData` is menu-overlay BSS, so before the front end loads (the boot intro) `0x800CE730` is heap: values read there, such as `current_menu = 0x80`, are model data, not menu ids.

### How a menu is built: `setupMenuData(menuId, controller, flags)` @ `0x800BA0F0`

A 13-arm jump table, one arm per `enum Menu`. Each arm fills `screen_title`, `menu_entries[]`, `unk28[]`, `unk74[]` and offsets, incrementing a running entry counter, and writes `current_menu` / `back_menu` from `menuId`.

The MAIN_MENU arm (`0x800BA1B4`) fills two of the eight slots:

- Entry 0 "START": `menu_entries[0] = getGameOrFrontText(0xA2)`, `unk28[0]=1` (sub-menu), `unk74[0]=1` (ACCOUNT_SELECTION).
- Entry 1 "OPTIONS": `menu_entries[1] = getGameOrFrontText(0xA3)`, `unk28[1]=1`, `unk74[1]=2` (OPTIONS).

START opens the pilot submenu; gameplay begins several menus deeper.

All arms fall through to a common tail at `0x800BAF64`, which sets `num_menu_entries` (+0x95) to the counter and, for each entry with a non-zero `strlen`, sets its bit in `active_entries` (+0x98). That is the whole activation rule: an entry is visible and selectable if it has a non-empty `char*` and is within `num_menu_entries`.

### How buttons are placed: full-list rebuild

`menu_entries[12]` is a hard cap (see the data model above for how the game's 8 became 12).

`rebuild_frontend_menu()` in `menu_config.cpp` owns the whole list. After the game builds a menu it reads the native entries, merges the menu's mod buttons by `order` / anchor, drops `hide` / `replace`d natives and empty spacer entries (`label_is_empty()`) past 9 lines, then entries past 12, sorts by order, and writes the list back with a new `num_menu_entries`. It runs from the hook on the common tail (`setupMenuData` at `0x800BAF70`, which calls `rs64_menu_install_main`).

A mod button is a synthesized slot. Toggles get a self-targeting sub-type 1 (`unk74` = current menu id), so selecting one re-runs `setupMenuData`. Confirm actions and notices target the `confirm` page instead, from every menu and page (see [The YES/NO confirm](#the-yesno-confirm)). That is the only way a label re-commits, because the menu measures text once per build, not per frame. Plain actions use sub-type 4, a no-op the confirm intercept owns. Each written slot records a binding in `s_slot[]` for the intercept.

### Input and selection: `menuControllerInput` @ `0x800B47D0`

New presses come from `getControllerNewButtonsPressed` (`0x80079F50`): A = `0x8000`, Start = `0x1000` (`0x9000` = confirm), B = `0x4000` (back).

On confirm:

- `0x800B51B0` loads `current_menu_entry` (+0x94).
- `0x800B51B8` loads the entry's sub-type `unk28[current_menu_entry]`. The confirm intercept hooks here (`rs64_menu_confirm_main`).
- `0x800B51BC` range-checks the sub-type to [1, 26]; 0 or 27+ do nothing.
- `0x800B51DC` jumps through the table at `0x800A66F8`, indexed by `sub-type - 1`.

| sub-type | action on confirm |
| --- | --- |
| 1 | go to sub-menu (target = `unk74[entry]`) |
| 3 | account name/rank select |
| 5 | on/off setting toggle |
| 6/7/8 | biography back / left / right |
| 4, 20 | no-op on A |
| 13 | non-selectable separator (nav skips it) |
| 21/22/23 | music / sfx / speech volume |
| 25 | "Back" |
| 26 | quit-to-attract style transition |

Sub-type 1 (handler `0x800B521C`) stores `unk74[entry]`'s low byte as the target menu and starts the fade-out (`var_s6 = 1`). When the fade completes (`var_s6 == 2`) the per-frame state machine calls `setupMenuData(target, ...)` at `0x800B5B40`.

### The YES/NO confirm

Because labels are measured once per build, the confirm prompt rides the game's own menu transition:

- A `confirm` entry is a sub-type-1 submenu targeting the `confirm` page. Selecting it sets `ConfirmState::Pending`; the fade builds that page, and the install hook sees Pending and builds a two-entry YES/NO menu there, with `back_menu` (+0x05) set to the menu or page the entry is on. B leaves the prompt like NO. The prompt can't be built in place of the menu it was asked from: the game ignores B whose `back_menu` is the menu shown (`menuControllerInput` 0x800B515C), and on the main menu a rebuild replays the logo intro.
- YES and NO are also self-targeting submenus: YES runs the action and clears the state, NO just clears it. Each transition back redraws the normal labels.
- A prompt with no action is a notice: BACK alone, at the bottom, with the title at the top as on a page. A `notice` button opens one, and so does the host itself with `host_press` (a dropped mod's result on the main menu, which draws no description text; it takes the MODS page's `titles` override). The host's REPLACE? for a dropped mod is a `host_press` prompt with an action.
- A prompt's `text` is wrapped once when its screen is built (3 lines above YES/NO, 12 on a notice) and drawn by `note_frame` in the description slot (`mods_draw_desc`, the same slot as a page's note and the MODS description), once the MODS screens have cleared theirs.

This is why a confirm shows the menu-swipe animation between steps. Live labels (`label_src`) avoid a rebuild by relaying out one entry with `0x800C4C8C(&gCurrentMenuData, 1 << entry, 0)` from the `updateMenuPerFrame` hook (`rs64_menu_frame`).

### Pilot-first page hooks

The pilot's confirm opens the page through a hook at `menuControllerInput` `0x800B5428`, which replays the sub-type-1 steps including the menu wipe (`0x800B3F24`). Leaving it once `exit_when` holds goes through a hook at `0x800B4CA8`, which sets `$s6 = 0xA`, `sp+0x80 = sp+0x9F = 1` and starts the fade from `0x800A6760`, the same path a chosen pilot takes.

### How custom pages are hosted

Each page gets its own menu id from 13, in the order pages first appear in the loaded menu files. `setupMenuData` checks `id < 0xD` (`0x800BA18C`) and sends any other id straight to the common tail (`0x800BAF64`) with `$s3`, the entry count, still 0. The tail's active-mask loop (`0x800BAF78`) counts `$s3`, not `num_menu_entries`, so a page left as is gets no selectable entries and the cursor search (`0x800BAFE8`) never ends. The build hook at `0x800BAF70` writes the page's title and entries and sets `$s3` to their count. The prologue already sets everything else a page needs for these ids, and no table indexed by menu id overflows (the transition dispatch at `0x800B5A2C` sends ids 9 and up to its default arm, the one Game Settings takes). The opener is a sub-type-1 entry whose `unk74` is the page id; its confirm records the menu it was opened from, and the page writes that to `gCurrentMenuData+0x05`, so B and BACK go back one level and the `back_menu` chain is the page stack. `gCurrentMenuData+0x50/+0x52` are the title's x/y offsets (title text slot 13); the game zeroes them on every build.

### How the Sound Settings slider is wired

The native volume slider is tied to the three audio channels, so a mod slider reuses that widget. `sound_settings_install` (in the `setupMenuData` tail) rewrites the `replace` target to sub-type 21 with the mod's title, gives it an unused channel byte (`0x80130B60 + ch`, ch ≥ 3, past music/sfx/speech), and seeds that byte from the behavior's get. Three hooks do the rest: the common slider handler redirects the channel index at `sp+0xEF` to the mod channel; `getGameOrFrontText` for textId `0xB7` / `0xB8` returns the endpoint labels; `updateMenuPerFrame` pushes the channel byte to the behavior's set. All are inert unless a mod declares a Sound Settings slider.

### Entry text and the font

`menu_entries[i]` is a null-terminated `char*` in RDRAM. The vanilla arms fill it from `getGameOrFrontText(textId)` (`0x8005589C`), which returns a pointer into a loaded `.txt` bank (`0xA2` = "START/NEW GAME", `0xA3` = "OPTIONS"). The glyph builder (`buildScaledFormatTextElement`, `0x800B3AFC`) emits one TEXRECT per character.

The front-end font is `italic35` (charset at `0x8003B450`: `A`-`Y`, `0`-`9`, then `;:_'/&"Z,!?-<>{}ÄÖÜ`). It has no period, so `ensure_menu_period` (`menu_font.cpp`) turns the `&` glyph (no language's menu text uses it; German needs the umlauts) into one at runtime from the colon's lower dot, and maps `.` to that slot in the font's char-to-glyph table (pointer at the loaded font's charset pointer + 0x14). It makes `` ` `` (a period-wide blank), `|` (caret), `^` and `#` (scroll arrows) and `$` (a padlock, drawn in the `}` slot) the same way.

### Fonts

The game has nine fonts. `D_8009FC10` is a 12-entry table of font objects by font id (0x104 bytes each, in `.rodata` after their width tables):

| Id | Font | Glyphs | Cell (px) | Drawn height | Records per glyph | Accented letters |
| --- | --- | --- | --- | --- | --- | --- |
| 0, 5 | `italic35` (front-end menus) | 54 | 22 x 35 | 33 | `S`+`A` / `A` | Ä Ö Ü |
| 1, 6 | `normal10` | 56 | 10 x 14 | 14 | `S`+`A` | Ä Ö Ü |
| 2, 7 | `normal11` | 55 | 8 x 15 | 15 | `S`+`A` | Ä Ö Ü |
| 3 | `starwars50` | 101 | 64 x 64 | 64 | `A` | 26, incl. ä ö ü ß é è à ç ¡ ¿ |
| 4 | `subtitle8` | 51 | 6 x 12 | 10 | `S` | Ä Ö Ü Ñ ¿ ¡ |
| 8 | `hatten13` | 52 | 10 x 20 | 15 | `A` | Ä Ö Ü |
| 9 | `credits` | 85 | 30 x 38 | 27 | `A` | Ä Ö Ü ä ö ü é |
| 10 | `subtitle12` | 51 | 12 x 12 | 10 | `S` | as `subtitle8` (shared charset) |
| 11 | `subtitle20` | 52 | 10 x 20 | 15 | `S` | Ä Ö Ü Ñ ¿ ¡ |

Font object: `+0x00` u16 glyph count, `+0x02` cell width, `+0x04` cell height, `+0x06` drawn height, `+0x08` two s16 spacing values, `+0x0C` charset pointer, `+0x10` name pointer, `+0x18` width table pointer (one byte per glyph), `+0x1E` / `+0x1F` make `A` / `S` glyph records, `+0x20` the char-to-glyph map (allocated at load), `+0x24` / `+0x28` the `A` / `S` glyph textures as HMT material slot ids (u16 per glyph; the slot's entry in the table at `0x8011A444`, `{u16 flags, u16 record}`, names the texture record), `+0x30` a mask of used text elements, `+0x34` one text element pointer per slot, `+0x84` and `+0x98` per-slot bytes and positions, `+0xE8` the characters per element with its buffers at `+0xEC` (positions) and `+0xF0` (material ids), `+0x102` picks the `S` ids over the `A` ids, `+0xF8` the record name letter (assigned at load).

Each font's pixels are an asset with its name (`data/italic35`, ...): an 8-byte header (u16 `0x0004`, u16 0, u16 cell width, u16 strip height = glyph count x cell height) followed by one I4 strip that wide and tall, glyphs in charset order. Replacing a font's pixels is an ordinary asset override.

`loadCharTextureSet` (`0x800613C0`) loads a font. It builds the 256-entry char-to-glyph map by searching the charset (first `glyph count` bytes), with 0xFF for a missing character and bytes 1-6 reserved, so a font holds at most 255 glyphs and text is one byte per character. Then it registers one texture record per glyph per enabled kind (`0x80022B90`), named `<letter><char>S` / `<letter><char>A`.

Text drawing paths: in-mission text (pause menu, HUD, cutscene subtitles) is laid out by `measurePlayerSlotTextLayout` (`0x80062108`), which reads each character's glyph from the map (`+0x20`), its material id from `+0x24` / `+0x28` and its advance from the width table (`+0x18`). Front-end menu labels are text elements of the same system (`createMenuTextElement` `0x800C5300` -> `0x80063CFC`), drawn one quad per character from the glyph's texture record; a record's pixels are I4 rows in TMEM order (odd rows swap the two words of each 8-byte group). A glyph record's pixel buffer is sized from the glyph's width when the font loads, so a glyph widened later needs a buffer sized for its final width at load.

Texture records live in the table at `D_80128F08` (0x24 bytes each), allocated by `initTextureLUTAndAllocBuffers` (`0x8001E230`) with the count at `0x80128EF0`: 512 in the front end, 2048 in missions and attract demos, 2000 in the boot cinematic. The front end uses 313 at the main menu and 425 from OPTIONS on (fonts `italic35`, `hatten13`, `subtitle20` and `credits` loaded), leaving 87 records free; missions and demos use at most 647.

### Pause menu

The pause menu lives in the mission overlay's HUD struct. Three functions run every frame from `handleHUD` (`0x800C0084`):

- `func_800C1D3C`: state machine, input and selection dispatch (the interactive work is its `case 3`).
- `func_800C298C`: layout and text builder (`sprintf` plus the glyph rasterizer per line, highlight coloring).
- `func_800C1B64(controllerIdx, mode)`: button-edge query (mode 0/1 up/down, 2/3 left/right, 4 back, 5/6 confirm).

Pause is gated on `D_8010CA20` (`0x8010CA20`): `5` = paused. The pause phase is `unk258` in the HUD struct (0 closed, 1 enter animation, 2 exit animation, 3 interactive).

#### Data model: `PauseMenuStuff` arrays

`struct PauseMenuStuff { u16 flags; u16 textId; u16 nextMenu; }` (6 bytes). Four contiguous rodata arrays, `0xFFFF`-terminated (no count field):

| array | address | role |
| --- | --- | --- |
| `pauseMenuMissionObjectives` | `0x80109DD4` | root (objectives + links) |
| `pauseMenuGameSettings` | `0x80109E24` | game settings |
| `pauseMenuAudioSettings` | `0x80109E68` | audio settings |
| `pauseMenuAbortLevel` | `0x80109EEC` | abort confirm |

`current_menu` (u8 @ HUD +0xD6A) selects the array; `current_entry` (u16 @ HUD +0xD68) is the highlighted selectable index.

Flag bits (selection cascade in `func_800C1D3C` case 3):

| bit | meaning |
| --- | --- |
| 0x0001 | selectable (participates in up/down nav) |
| 0x0010 | mission-objective line (`textId` indexes objective table) |
| 0x0020 | submenu link (target array from `nextMenu`) |
| 0x0040 | Continue/Resume: sets `unk258 = 2` (begin exit) |
| 0x0080 | Abort Level (below) |
| 0x0200 | volume slider (left/right edits) |
| 0x1000 | non-drawn spacer |
| 0xFFFF | terminator |

0x0002/0x0004/0x0008 are setting toggle bits; 0x0100 inverts the displayed state.

Abort Level does not tear down the mission directly. It sets `D_80130B14` (`0x80130B14`) = 0 and `D_8010C9E0` (`0x8010C9E0`) |= 1, a request flag the outer game-state handler polls before returning to the front end. Making those two writes triggers quit-to-menu.

#### Rendering limits

`runPauseMenuStateMachine` (`func_800C298C`) lays each drawn entry out as a 0x30-byte element at HUD +0x264 + 0x30 i, linked into the HUD's draw list, with no count check of its own. Each element's glyphs follow the previous one's in two pools, which the game keeps in the HUD right after `menu_elements[16]` (+0x564 ids, +0x7C6 x/y pairs, 0x12C glyphs). Hooks at `0x800C2B0C` and `0x800C2B30` start the pools in host RAM instead (`RS64_HR_PAUSE_GLYPHS`, 0x280 glyphs), so the elements grow into the pools' old room up to the menu state at HUD +0x7BC: 28 lines (`kPauseMaxLines` in `menu_layout.h`). The four rodata arrays are contiguous, so one can't grow in place: point `current_menu` at an extended copy, or append before the terminator of an array with slack.

#### How pause buttons are wired

`rs64_pause_install` (`pause_menu.cpp`), hooked at `initOrUpdatePauseScreenDim`, builds pause buttons only while the menu is open (`D_8010CA20 == 5`), so it never touches the arrays during level load or briefing (which starves the audio scheduler). It runs every paused frame:

- The root (id 0, `pauseMenuMissionObjectives` `0x80109DD4`) is copied to host RAM at `0x80B2FF00` with the `pause` buttons merged in by the same placement rules as the front end (natives by text id); the entries above CONTINUE stay on top and unplaced buttons go at the end.
- GAME SETTINGS (id 1) is copied to `0x80B2C000` the same way with the `pause_game_settings` buttons; unplaced buttons take the spacer's place (`0x80109E54`).
- Each mod page gets an array at `0x80B2C100 + 0x100 * (id - 4)`, ids 4 and up (page order as in the front end): a title line (flags `0x2000`), the entries, and a BACK link (`0x4021`, textId `0x39`) whose `nextMenu` is the parent. A `submenu` button is a link entry (`0x4021`) whose `nextMenu` is the page id.

The game picks an array by an inline if-chain (0 root, 1 GAME SETTINGS, 2 audio, anything else ABORT) at four places; a `before_vram` hook at each join replaces the result for the root, id 1 and pages: `initOrUpdatePauseScreenDim` `0x800C214C` (`$s2`, by HUD+0xD6A) and `0x800C24A8` (`$s0`, by the confirmed link's `nextMenu`), `runPauseMenuStateMachine` `0x800C2A74` and `0x800C3794` (`$s7`). After a link the game places the cursor on the target's first selectable link whose `nextMenu` is the menu it came from (so a page opens on BACK, as native GAME SETTINGS does). B (`0x800C23D4`) always resets HUD+0xD6A to the root at `0x800C2400`; hooks at `0x800C23EC` and `0x800C240C` record the page and then set the parent and its cursor instead.

Each installed button keeps a valid `textId` (an out-of-range one makes `getGameOrFrontText` return NULL and the layout `sprintf("%s", NULL)` fault) and is tagged with a sentinel in the unused `nextMenu` field, assigned from `0xF010` up. Two hooks dispatch through the sentinel map:

- **Render** at `runPauseMenuStateMachine` `0x800C3550` (`ctx->r20` = `&entry.textId`, `nextMenu` at +0x2): `rs64_pause_label_for` overrides `ctx->r2` with the button's label (live ON/OFF for toggles), or for a link or title entry the text recorded for that entry's address. The pause menu rebuilds text every frame, so no re-setup is needed.
- **Confirm** at `initOrUpdatePauseScreenDim` `0x800C2458` (`ctx->r18` = `&entry`, `ctx->r3` = its flags, `ctx->r17` = the HUD struct): `rs64_pause_confirm` runs the button's action or flips its toggle.

### Changing the system itself

- **Hooks.** Each hook in `rogue_squadron.toml` is one call into [src/game/toml_hooks.c](../../src/game/toml_hooks.c), which calls the host code in `menu_config.cpp` (front end) or `pause_menu.cpp` (pause menu):

  ```toml
  [[patches.hook]]
  func = "setupMenuData"
  before_vram = 0x800BAF70
  text = '{ rs64_th_setupMenuData_800BAF70(rdram, ctx); }'
  ```

  Hook text is baked in at recompile time, so after changing a hook run `cmake --build build --config Debug --target regen_funcs` before building the game. Changes to the host code alone need only a normal build.
- **New built-in behaviors.** Add a toggle to `toggles()` or an action to `actions()` in `menu_config.cpp`, then reference it by name from a menu file. Native mods can add actions without touching the base game (`add_action`).
- **Label storage.** `menu_entries[i]` must be an RDRAM address; the game reads it with no masking, so a host pointer won't work. Reuse a game string with `getGameOrFrontText(textId)`, or allocate with `recomp::alloc(rdram, size)` (the recomp heap at `0x81000000`+, above the game's 8 MB) and convert with `(uint8_t*)p - rdram + 0x80000000`. Don't write to "unused" addresses inside the game's 8 MB; the game believes it owns all of it.
- **Quit.** A QUIT button pushes `SDL_QUIT` (`rs64_menu_request_quit`); the event loop in [src/input/input_host.cpp](../../src/input/input_host.cpp) runs the quit handlers and then `_Exit`. Don't call `exit`: the game threads and RT64 are still running, so static destructors hang or crash.
- **Writes** use the recomp `MEM_*` address convention (word: no xor, half `^2`, byte `^3`).

### Engine gotchas

- Front-end text is laid out at setup, not per frame. Changing a `menu_entries[i]` pointer updates navigation but not the drawn label; relay the entry out with `0x800C4C8C` or re-run `setupMenuData`.
- Front-end sub-types outside [1, 26] are ignored on confirm. Use an in-range no-op (4 or 20) plus an intercept hook rather than a new sub-type.
- A non-selectable entry in slot 0 hangs the navigation loop. Keep active entries contiguous from slot 0 (page labels are stored after BACK and moved into place with a y offset for this reason).
- An entry with an empty or NULL label is skipped; make sure the pointer is valid before the common tail runs.
