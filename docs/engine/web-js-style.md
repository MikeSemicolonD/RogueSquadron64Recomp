# Web JS style

The JavaScript under `tools/web` keeps the comment, one-statement and no-bare-block rules from [AGENTS.md](../../AGENTS.md#style-conventions), with its own layout. `style_check` checks the comment and one-statement rules. `voice_cats.js` (generated), the vendored `tools/web/play/coi-serviceworker.js` and the built `tools/web/play/rs64tint.js` are skipped.

`node tools/web/rs64-explorer/tests/jsfmt.mjs --write` applies the layout to every file (or the ones named) and `--check` lists the files that differ. Both need `npm install` in that folder.

```js
function inspect(hit)
{
  const o = hit.object;
  const tile = tileOf(o);

  if (!tile)
    return null;

  let alpha = 'opaque';

  if (info.valpha)
    alpha = 'blended';
  else if (info.cutout)
    alpha = 'cutout';

  return {
    title: `Tile ${tile.x}, ${tile.y}`,
    rows: [
      ['Alpha', alpha],
      ['Flags', hex(tile.flags)]
    ]
  };
}
```

- The opening brace of an `if` / `else` / loop / `switch` / named function goes on its own line when the header spans lines or the header or a direct body line is 70+ characters; otherwise, and for every arrow function, object and array, it stays on the statement's line.
- A body without braces always goes on the next line, two spaces in (`if (x)` / `return;`, `else` / `y();`, `while (...)` / `i++;`).
- One declaration per `const` / `let` / `var`.
- A literal that spans lines is the opening brace, one element per line two spaces in, then the closing brace; a single-line literal on a line over 160 characters is split that way. Lists of plain numbers, strings or shorthand names, and `key: plain value` lookup tables, stay packed. Comment lines inside a literal stay above the element they describe.
- A ternary inside a ternary is in parentheses; a chain of three or more reads better as `if` / `else if` (as above).
- Blank lines separate steps: around multi-line blocks and statements (a guard with its body on the next line counts), where a run of declarations gives way to other statements or back, before a `return` or `throw` that follows other statements, and before a comment that follows code. Never before a closing brace.
- A file's header comment and reference notes on data formats may run past 2 lines.

## The Explorer's library

`tools/web/rs64-explorer/lib/` holds the file formats and the edits made to them, with no page or renderer in it, one file per topic (`base`, `models`, `audio`, `terrain`, `dat`, `rules`, `stock_rules`, `mods`, `cutscene`). `rs64assets.js` runs them in that order to build `RS64`, which Node tests `require` and the page turns into globals.

- A part starts with `const { ... } = L;` naming what it uses from earlier parts, and ends with `Object.assign(L, { ... });` listing what it gives the page, the tests and later parts. A new function goes in that closing list and nowhere else.
- A part uses only parts that load before it.
- `tests/run_all.mjs [--rom <rom.z64>] [--serial]` runs every Explorer test at once, or in turn with `--serial`, and retakes the wiki screenshots into a temporary folder so a shot the page no longer supports fails. Among them `test_names.mjs` fails on a name no file defines, a name two page files both declare at top level, or a page function with a library export's name, and `test_smoke_ui.mjs` opens every kind of view in a browser. Run it after moving code.

## The Explorer's page scripts

Plain scripts sharing one global scope, loaded in the order `index.html` lists them. The app-wide ones sit at the top of `tools/web/rs64-explorer/` (`core`, `ui`, `audio`, `effects`, `fonts`, `menus`, `lights`, `webmcp`); the rest are grouped by what they show or edit:

- `level/`: `view` (building the level), `edit` (modes, selection, gizmo, hotkeys), `settings`, `paths`, `rules`, `add`, `panels`, `export`, `terrain` (sculpt and paint), `delete`.
- `model/`: `view` (animations, lamps, opening items) and `edit` (textures, craft import, ships).
- `cutscene/`: `list`, `view` (playback), `crawl`, `timeline`, `sequence`, `keys`, `shots`, `structure`.

A function can call one from any file, since calls run after everything has loaded. Code that runs while its own file loads (handler wiring, a setup call, a `const` initialiser) can use only what earlier files define; the smoke test fails on anything thrown then.
