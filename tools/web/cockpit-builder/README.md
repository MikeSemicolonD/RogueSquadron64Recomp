# Cockpit Builder

Builds a custom cockpit from the game's own cockpit models (`pl_crafts/c_*`) and textures, and exports it as a mod. Open [index.html](index.html) (or the [Pages site](https://mikesemicolond.github.io/RogueSquadron64Recomp/tools/web/cockpit-builder/)) and drop in the USA v1.0 ROM. Nothing from the game is bundled, and exported mods hold BPS patches against the player's own files.

- **Parts:** every cockpit is split into pieces. A piece is added where it sat in its own cockpit, lined up on that cockpit's pilot eye and drawn at its own scale. The eye point and scale come from the per-craft cockpit table in the mission overlay, read relative to the X-wing's (checked in game).
- **Textures:** sections cut from any texture in the ROM, or from an image, are placed as flat panels or repaint a piece.
- **HUD and lights:** the target cockpit's named parts (`ckp_ra` radar, `ckp_sh` / `ckp_li` health, `ckp_sy` / `ckp_kr` / `ckp_n*` secondary weapon, `ckpg*` lights) are moved and scaled in place. Removing one shrinks it to a point, because named parts keep a fixed slot in the model.
- **Export:**
  - Everything else goes into the target model's first unnamed part.
  - It refuses more than 1500 faces, the limit the Explorer's craft import uses.
  - Textures are fitted into the target cockpit's free texture slots. Identical images share a slot, a stock texture keeps its own slot, and textures past the slot count share an atlas.
  - The mod replaces the craft's cockpit, or adds `c_<ship id>` as a patched copy for a ship made with the Explorer's "New ship from this craft".
- **Projects:** the editor state saves as a `.rs64cockpit.json` file, which holds only references to the ROM's files and the editor's own images. A copy goes in each exported mod.

`core.js` reads and compiles cockpits with no page code. `ui.js` is the editor. The page uses the Explorer's `lib/base.js` and `lib/models.js`, and runs from `file://` like the Explorer.

## Tests

The tests build synthetic cockpit models and a fake ROM in the game's file layout (`tests/fixture.mjs`), so they need no ROM:

```
cd tools/web/cockpit-builder/tests
npm install
node test_core.mjs
node test_ui.mjs
```

`test_core.mjs` checks the round trip: picking apart, the eye-table calibration, compiling, the texture atlas, the face limit and the BPS patch. `test_ui.mjs` drives the page in Chromium (set `CHROME` to use an installed browser) and checks the exported zips with the Explorer's readers.
