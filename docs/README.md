# Documentation

Pick the section that matches what you want to do.

## I want to build it, run it, or make a simple mod

- [building-all-platforms.md](guides/building-all-platforms.md): building for Windows, Linux, Android and macOS, and what players need installed.
- [video-presets/](../video-presets/README.md): ready-made graphics settings from Raspberry Pi to ray-traced ultra.
- [modding.md](guides/modding.md): the kinds of mod, where mods go, asset mods, and an introduction to code mods.
- [adding-menus-and-buttons.md](guides/adding-menus-and-buttons.md): adding buttons, toggles, sliders and pages to the menus with a JSON file.
- [modding-languages.md](guides/modding-languages.md): adding a language (text, subtitles and glyphs for any script) as a mod.
- [co-op-setup.md](guides/co-op-setup.md): getting online co-op connected: same network, port forwarding, VPN, Steam or a relay server.
- [multiplayer.md](guides/multiplayer.md): online co-op, from what players see to the session protocol.
- [relay-server.md](guides/relay-server.md): running the co-op relay server (`rs64_relay`): download, settings, config file and console commands.
- [RS64 Explorer](../tools/web/rs64-explorer/index.html): a browser tool (open from disk or the project's site) that views models, levels, effects, audio and fonts and makes asset mods, new levels, level rules, opening crawls, menu mods and language glyph packs. In a browser with WebMCP it also gives AI agents tools to read and capture the view, play cutscenes, and edit levels, cutscenes and menu mods ([webmcp.js](../tools/web/rs64-explorer/webmcp.js)).
- [wiki/](wiki/Home.md): the source of the GitHub wiki (RS64 Explorer user guide). `.github/workflows/wiki.yml` mirrors it to the wiki on every push to main that touches it, so edit these files, not the wiki. The same workflow prints it to one PDF, `rs64-wiki-pdf` among the run's artifacts. `node tools/web/rs64-explorer/tests/wiki_pdf.mjs` makes it locally in `wiki-preview/`.
- [Save editor](../tools/web/save-editor/README.md): a browser tool that edits pilots, high scores, settings and unlocks in a save, also through WebMCP tools.

## I want to work on the engine

How-to:

- [debugging-with-visual-studio.md](engine/debugging-with-visual-studio.md): stepping through the recompiled code, crash and hang tools, and the F5 profiler HUD.
- [project-layout.md](engine/project-layout.md): what each folder holds, and where the recompiled code comes from.
- [debug-tools.md](engine/debug-tools.md): stability and leak harnesses, the Project64 validation tools, frame-exact screenshots, and the renaming and cross-reference tools.
- [debug-trace-env-vars.md](engine/debug-trace-env-vars.md): every `ROGUESQ_*` trace, dump and A/B switch.
- [modding-host-api.md](engine/modding-host-api.md): the host API for native mods.
- [rendering-and-ray-tracing.md](engine/rendering-and-ray-tracing.md): where to change ray-tracing settings, what ray tracing hits, and how objects and textures render.
- [rt64-mcp.md](engine/rt64-mcp.md): an MCP server that lets an agent launch the game, freeze an exact frame and read RT64's inspector data.
- [release-ci.md](engine/release-ci.md): the release pipeline and its runners.
- [web-js-style.md](engine/web-js-style.md): code layout for the JavaScript under `tools/web`.
- [../patches/README.md](../patches/README.md): base-game C patches.

Reference (reverse-engineering notes, dense by design). Read [reference/README.md](reference/README.md) first: it covers what to read in what order, the vocabulary, and which doc answers which question.

- [game-architecture.md](reference/game-architecture.md): start here. Port shape, memory map, threads, frame loop, audio and overlays.
- [data-structures.md](reference/data-structures.md): struct layouts for entities, HUD, cinematics, save data, models and audio.
- [factor5-gbi.md](reference/factor5-gbi.md): Factor 5's custom display-list opcodes and how RT64 handles them.
- [factor5-ucode-dispatch.md](reference/factor5-ucode-dispatch.md): the RSP microcode's dispatch loop and handler map.
- [f5-model-dl-spec.md](reference/f5-model-dl-spec.md): the model display-list grammar.
- [f5-terrain-tile.md](reference/f5-terrain-tile.md): the terrain tile opcode and its LOD seams.
- [musyx-voice-mixing.md](reference/musyx-voice-mixing.md): MusyX per-voice modulation and mixing.
- [adding-menus-and-buttons.md#internals](guides/adding-menus-and-buttons.md#internals): the front-end and pause menu structures.

[AGENTS.md](../AGENTS.md) holds the project rules written for AI agents, with links into these docs.

## Where a fact goes

Three readers use these docs: players (a download and how to run it), builders (build, run, simple mods) and engine developers (internals, debugging). Each fact lives in one place and the others link to it.

- The README is curated by the maintainer; new sections need asking first. Its build section holds only what a builder needs to act: commands, a gotcha that blocks the build, a link. A runtime caveat is one bullet under Status.
- Player details (supported GPUs, distro and board lists, save locations, config keys) go in [building-all-platforms.md](guides/building-all-platforms.md#what-players-need).
- A new doc goes in `guides/` (builders), `engine/` (engine how-to) or `reference/` (RE notes), listed in this index under its reader. Platforms that only build are marked untested.
