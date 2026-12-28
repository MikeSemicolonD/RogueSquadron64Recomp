# Test, validation and RE tools

Crash and hang dumps are in [debugging-with-visual-studio.md](debugging-with-visual-studio.md#crashes-and-hangs). Live frame inspection is in [rt64-mcp.md](rt64-mcp.md).

## Tests

| Suite | Command | Checks |
| --- | --- | --- |
| Unit tests | `cmake --build build --config Release --target rs64_unit_tests` | Host, co-op mod and relay server logic, plus `style_check` |
| Separate unit tests | `cmake --build build --config Release --target <name>` | `touch_input_test`, `video_config_test`, `transition_gate_test`, `input_bindings_test`, `fault_guard_test` |
| Mod check | `python tools/mods/test_check_mod.py` | The [download check](../guides/modding.md#checking-a-download) flags made-up bad mods and passes a normal one |
| Smoke test | `python -I tools/debug/smoke/smoke.py run`, then `compare` | Screenshots, game state, frame rate, memory, chase camera and pause sliders against a baseline run, and RetroAchievements triggers |
| Replay hashes | `tools/debug/recordings/run-replays.ps1` (`run-replays.sh` on Linux) | Each mission recording still plays out the same, frame hash by frame hash |
| Explorer | `node tools/web/rs64-explorer/tests/run_all.mjs` | The RS64 Explorer's library and pages, without the game |
| Modding docs | `node tools/web/rs64-explorer/tests/test_e2e_docs.mjs <rom.z64>` | Each wiki and guide example done as its page says (in the Explorer by clicking), installed into a copy of the Release game in `build/E2E` and played; logs in `dumps/e2e/`. A scenario's steps are the page's numbered list word for word, so changing a page's steps means changing its scenario, and a new list needs one. `--check` compares only the text, without the ROM (`run_all.mjs` runs it, with `test_doc_labels.mjs`, which looks for every control the wiki names in the Explorer) |
| Explorer recipes | `node tools/web/rs64-explorer/tests/test_e2e_recipes.mjs <rom.z64>` | Each recipe in `tests/recipes.mjs` made in the Explorer, exported and played the same way: every file it exports shows as used in the game's log, and the mission starts with nothing skipped |

Both game suites take `--only <name,...>`, `--config Debug` (plays the Debug build, so a crash's `av_rva` symbolizes against `build/Debug`) and `--platform linux`, which plays the Linux build: natively on Linux, or from Windows the WSL Release build in `~/rs64-build-release`, as the smoke suite runs it.

Run the unit tests and the smoke test's `perf,memory` sections before committing anything that could change frame rate, memory or game behaviour ([AGENTS.md](../../AGENTS.md#build--run) has the exact commands).

On Linux the same checks run from the native `build/` tree (the **Configure (Linux)** task, then **Build: RogueSquadron64Recomp (Release, MCP)**), with `python3` in place of `python` and Pillow installed (`python3-pil`). The VS Code **Test** tasks pick the Linux commands themselves. Capture a smoke baseline on the same machine first (`python3 -I tools/debug/smoke/smoke.py run --tag baseline`), since frame rate and memory differ by OS and GPU.

A fix lands with the check that would have caught it: a unit test for logic, a smoke target for a picture, menu or setting, or a mission recording for gameplay.

### Unit tests

`rs64_unit_tests` builds and runs every test in `tests/CMakeLists.txt`, the mod's in `mods/multiplayer-native/tests/` and the relay's in `relay-server/tests/`, then `style_check`. Each test prints its name and `OK`; `style` prints how many findings are new. CI runs the same target ([release-ci.md](release-ci.md#unit-tests)).

The separate tests are `EXCLUDE_FROM_ALL` targets, built and run one at a time from `build\Release\<name>.exe` (`build/Release/<name>` on Linux):

- `input_bindings_test` checks with `assert`, which Release compiles out: run it from the Debug build.
- `fault_guard_test` covers the Linux and macOS guest-fault guard (Windows uses SEH), so it only exists in a Linux or macOS build.

### Smoke test

> [!IMPORTANT]
> A full smoke run takes over an hour on Windows (1:05 on 2026-12-18, RTX 5080), and the Linux and Android runs take about as long again each. The machine is busy the whole time: `perf` and `demos` measure at real speed, so leave it alone while they run. While iterating, run only what changed with `--sections` and `--filter`, and before a commit use the short check in [AGENTS.md](../../AGENTS.md) (about a minute).

Where the time goes, from that run (`runs.json` in the run folder keeps each run's own):

| Section | Time | Section | Time |
| --- | --- | --- | --- |
| `achievements` | 21:00 | `cutscenes` | 1:32 |
| `perf` | 14:55 | `menus` | 1:12 |
| `camera` | about 13:00 | `all_mods` | 1:06 |
| `memory` (with `vram`) | 6:09 | `drops` | 0:46 |
| `demos` | 3:48 | `old_mods` | 0:41 |
| `changes` | 3:33 | `pause` | 0:29 |
| `levels` | 2:25 | `surround`, `audio`, `sliders` | 0:34 |

`smoke.py run` stages the Release exe in `build/Smoke`, runs every target in [manifest.toml](../../tools/debug/smoke/manifest.toml) with a pinned profile and save (never yours), and writes `dumps/smoke/<tag>/<platform>/`. `compare` checks that against `dumps/smoke/baseline` and writes `results.js` into the run folder. Open [tools/debug/smoke/report/report.html](../../tools/debug/smoke/report/report.html) for a breakdown by section, sortable by biggest change, with each image beside its baseline and its changed pixels; its picker lists every compared run. `smoke.py serve` serves the same page with every run in `dumps/smoke`, compared when you open it, so a run still going or stopped needs no `compare`. Make a new baseline with `run --tag baseline`. A difference that is understood but not fixed goes in `[[known]]` at the end of the manifest, with its reason: the report then shows it as known instead of failed, and the row still fails for any problem no entry explains.

On Windows, `run` also writes the shader combinations every launch drew to `shader_combos_seen.txt` and those missing from [tools/d3d11/shader_combos.txt](../../tools/d3d11/shader_combos.txt) to `shader_combos_missing.txt`, and prints both counts. Append the missing lines to that list so release builds precompile them.

| Section | What it captures | Fails when |
| --- | --- | --- |
| `levels` | Each level's mission frames, and in the run's first level every pause-page setting through each value | Over 2.5% of pixels change, or the player or camera moves over 1 unit (enemies and wingmen drift from run to run, so only the picture checks them) |
| `changes` | Each setting changed mid-mission, against an unchanged run | As `levels`; a `sim` setting is only compared with its own baseline |
| `menus` | Each menu path | Over 0.05% of pixels change, or the game state differs |
| `pause` | Each pause page, opened from the root | As `menus` |
| `cutscenes` | Cutscene frames | Over 20% of pixels change (water, ground and subtitles follow the voice stream) |
| `perf` | Each `video-presets/` preset at real speed on Defection at Corellia, Rescue on Kessel, Battle Above Taloraan, The Battle of Calamari, The Death Star Trench Run and The Battle of Hoth | Average frame time grows over 15% on the same GPU and driver |
| `memory` | The game's memory at the same mission frame of every mission, played in turn three times over in one launch, not counting the graphics driver's own memory, which rises and falls by itself. `vram_level03` measures the GPU memory of one mission at MSAA 8X | Median growth per mission played, after the first round, is over 16 MB. VRAM over 1500 MB |
| `camera` | Chase-camera distance per craft at 30 and 240 fps while it cruises, boosts and brakes, sampled every frame over each phase's last second | Mean distance in a phase differs from the 30 fps run by over 5% |
| `sliders` | A pause slider held left, then right, at each frame rate | Its value after either hold differs from the 30 fps run by more than 1 |
| `old_mods` | Every mod the last release shipped, all on, in place of the current ones (Windows) | A mod fails to open or load, or is not listed and on in the MODS page |
| `all_mods` | Every mod the desktop build ships, all on at once, replaying mission recordings | A mod fails to load or is off, the mission faults, or a recording marked `gold` ends without gold |
| `drops` | Mod files dropped on the window: a new mod, an installed one and a newer build on the main menu, one on MODS, one on OPTIONS (Windows) | The game does not install, report, prompt or ignore each one as it should |
| `demos` | START pressed in each attract demo's opening cutscene, with frame interpolation on, at real speed | The main menu stops drawing after a demo |
| `audio` | The game's sound while a mission recording replays | No sound at all, or against the baseline: sound in 10% more or less of the run, 25% louder or quieter, or a quiet stretch 1 s longer |
| `surround` | SOUND TEST with SURROUND on: the TIE circling the camera on four channels (`surround_lap.py`) | Not four channels, where it is heard jumping more than 60 degrees in a quarter second, never fully front and fully back, or the rear trailing the front |
| `achievements` | The RecompLauncher events and speedrun board, and the RetroAchievements set's triggers, in each mission recording, replayed with the level's medal cleared | A run sends or triggers other achievements than its `expect` list in the manifest, or a finished mission posts no board for its level |

- `--sections` and `--filter` (folder names, such as `level03`) narrow a run. Images of targets you didn't run show as "not in this run", and `compare` exits non-zero because of them. A target only the current run has shows as "new", not failed. `--filter memory_level03` loops that one level six times in place of the chain, a few minutes.
- Each finished target prints `[<section> n/N] <elapsed>, ~<time> left`. The estimate comes from the section times of the folder's last unfiltered run, so a folder's first run and every `--filter` run show the elapsed time only.
- The report shows slider, surround, camera, demos and drops as tables of what each run measured beside its limit, memory and VRAM beside the frame rates, and a chart per craft of the camera distance over time at each frame rate, where frame-to-frame jitter shows as a jagged line. The header lists each run into the folder with its start, finish and length.
- The smoke runs use their own mod set (`MODS` in `smoke.py`), which leaves the main menu with four entries. `--no-mods` starts the game itself with every mod off, without changing the saved mod list, to check a layout with mods off.
- A crash, assertion or SEH line in the game log fails its target and leaves `faults.txt`. A target that fails to run leaves `error.txt`.
- `achievements` signs the retroachievements mod in with the `login.json` that `RS64_RA_LOGIN` names (one the mod wrote after a sign-in). Without it only the RecompLauncher events are checked. Always Gold Medals is on for these runs, so each finished mission also checks its gold, and the run marked `gold_save` checks every rank. A replay keeps the mod spectating, so nothing reaches the account. It runs on Windows only.
- `perf`, `memory` and `vram` record the graphics API, GPU and driver version. When the baseline was taken on another, `compare` names it beside the numbers, and a slower `perf` run doesn't fail. `memory` also shows how much RT64's GPU memory grows per replay, for information.
- `memory` compares each mission with itself from one round to the next and divides by the missions in between, so the figure is per mission played. It takes the median because the GPU allocator steps up once by about 64 MB when it adds a block that it then keeps. A leak grows on every mission.
- The default platform is the host's own: `windows` on Windows, `linux` on Linux, where it runs `build/Release` natively. From Windows, `--platforms linux,android,pi` runs the WSL build, the installed APK or the Pi over ssh, each configured with the MCP bridge on. `memory` runs on the host's own game (on Linux it reads resident plus swapped memory from `/proc`) and on Android (the app's total PSS from `dumpsys meminfo`), and from Windows `perf` runs on WSL only when named in `--sections`, since its frame rates go through Dozen. On Windows two games, each in its own copy of the game folder, play half the levels at once. The WSL game draws on a hidden Xvfb display (install `xvfb` in WSL), so it never takes focus. Set `RS64_WSL_SHOW=1` to see its window.

## Bugs only in Release

A bug that shows up only in Release, or only when the host is fast, is usually a game assumption that some producer is slower than a frame, not the compiler. `tickFormatMessageWorker` sent every reply as a pointer to one stack buffer; at -O2 it answered several requests before the menu polled once, the queued replies aliased, and SELECT GAME lost its medals and preview (fixed by the reply-ring hook in `rogue_squadron.toml`). `ROGUESQ_WATCH_ADDRS` and `ROGUESQ_DATA_BP` find the diverging write, and the CMake settings `RS64_OD_TARGETS` / `RS64_OD_SOURCES` bisect by optimization level.

## Stability / leak harness

- `tools/debug/run-stability.ps1 -Runs N -Timeout S -Tag <label>` — N timed launches, per-run stderr in `logs/stability/<tag>/`, outcomes classified in its `summary.csv`. `-EnvVars "A=1;B=1"` forwards debug vars. `-Runs 1` for data capture, `-Runs 3` for stability-rate.
- `tools/debug/measure-leak.ps1 -Timeout S -Tag <label>` — single run, per-second WS/Private/VM to `memory.csv`.
- `tools/debug/recordings/` — per-mission input recordings (folder prefix = level id) plus `run-replays.ps1` (`run-replays.sh` on Linux), which replays every mission recording against its `.hash` baseline. See [tools/debug/recordings/README.md](../../tools/debug/recordings/README.md).

## Per-level performance

`tools/debug/recordings/run-level-perf.ps1` replays every level's mission recording, each in its own Release launch at 4x. Game fps is recorded frames over the mission's wall time, so 120 means the level kept up with 4x. Walk is RT64's display-list walk per frame (`ROGUESQ_LOG_FRAME_PROFILE`), hitches its `[frameprof HITCH]` lines, RAM the working set at mission start and end. The table also goes into the smoke report at `dumps/smoke/<ReportTag>/windows/report.html` (`-ReportTag`, default `current`), sortable by any column.

Windows, Release, 2026-11-25 (commit `7169b076`):

| Level                 | Frames | Secs | Game fps | Walk ms/f | Hitches | RAM MB    |
| --------------------- | ------ | ---- | -------- | --------- | ------- | --------- |
| 0 Mos Eisley          | 3766   | 31   | 119.9    | 2.02      | 1       | 498 → 499 |
| 1 Barkhesh            | 9840   | 82   | 119.9    | 2.14      | 0       | 487 → 501 |
| 2 Nonnah              | 8762   | 73   | 119.6    | 1.63      | 0       | 473 → 496 |
| 3 Corellia            | 15056  | 126  | 119.6    | 2.18      | 1       | 494 → 505 |
| 4 Gerrard V           | 7336   | 62   | 118.2    | 2.64      | 0       | 493 → 503 |
| 5 Jade Moon           | 7579   | 63   | 119.4    | 2.17      | 0       | 486 → 503 |
| 6 Construction Yards  | 14325  | 121  | 117.9    | 2.47      | 0       | 490 → 511 |
| 7 Kile II             | 9933   | 83   | 119.5    | 2.41      | 0       | 482 → 503 |
| 8 Rescue on Kessel    | 4195   | 35   | 118.5    | 2.37      | 1       | 488 → 502 |
| 9 Prisons of Kessel   | 18008  | 150  | 119.7    | 2.31      | 2       | 486 → 510 |
| 10 Taloraan           | 10272  | 86   | 119.9    | 1.94      | 0       | 493 → 499 |
| 11 Fest               | 10500  | 88   | 119.9    | 1.82      | 1       | 484 → 495 |
| 12 Chandrila          | 9040   | 75   | 120.1    | 1.95      | 0       | 495 → 501 |
| 13 Sullust            | 8989   | 75   | 119.6    | 2.00      | 0       | 487 → 501 |
| 14 Moff Seerdon       | 8832   | 74   | 119.9    | 1.77      | 1       | 494 → 497 |
| 15 Calamari           | 10323  | 88   | 117.2    | 2.57      | 0       | 493 → 509 |
| 16 Beggar's Canyon    | 2393   | 20   | 119.5    | 1.63      | 0       | 460 → 480 |
| 17 Trench Run         | 6426   | 58   | 111.7    | 3.00      | 0       | 470 → 498 |
| 18 Hoth               | 6585   | 55   | 119.8    | 2.26      | 0       | 487 → 502 |

Chaining the levels in one launch (a `ROGUESQ_LS_REPLAY` playlist) carries mission state over, so a later replay can fail its mission and then wait on the results screen. Chained, the first four levels grew 2-13 MB each, Barkhesh included.

## Validation harness (`tools/debug/validate/`)

The primary correctness workflow — diff a live run against a Project64 golden rather than eyeballing screenshots:

- `capture_pj64_golden.ps1` / `capture_menu_rdram.ps1` — scripted PJ64 goldens.
- `f5_dl_walk.py` — walks a Factor 5 display list offline; `--json` for machine diff, `--tex` for texture/UV inspection. `f5_dl_ndc.py` adds NDC projection.
- `dl_diff.py` — layer-by-layer DL diff vs golden.
- `rdram_golden_diff.py` — RDRAM diff vs PJ64 (`--focus ADDR:SIZE` for field-level compare).
- `state_diff.ps1` — **state-matched** decomp-vs-PJ64 memory diff: captures the recomp's RDRAM at several game states in one run (`ROGUESQ_DUMP_RDRAM_ON_STATE=a,b,c`, keyed to the game-state classifier) and diffs each vs a matching PJ64 golden (`dumps/pj64/rdram_state_<id>.bin`), focused via `focus_of.py` (state `focus` structs → `rdram_golden_diff --focus`). The two emulations compare by *logical state*, not wall-clock. PJ64 side needs state-tagged goldens (extend `pj64_rs64_dump.js`).
- `audio_cmd_walk.py` / `audio_diff.py` — MusyX voice-command walk and diff (perception-free audio validation).
- `surround_lap.py <capture.wav> <start> <end>` — channel levels and apparent bearing per quarter second from a 4-channel `--dump-pcm` capture taken with SURROUND on. Run it on two laps of the SOUND TEST: it exits 1 when the bearing jumps more than 60 degrees, as a mirrored rear pair does, or when the rear right trails the front right (it was a block, 8.7 ms, late).
- `compare_mesg_trace.py` / `symbolize_mesg_trace.py` — message-order trace comparison (pair with `ROGUESQ_LOG_MESG_TRACE`).
- `checkpoint.ps1` — orchestrates a capture + diff checkpoint.

## Frame-exact screenshots

The game runs on the user's machine and every tool call adds unknown latency, so never time a screenshot by wall clock (sleeping "about 90 s" lands seconds off). Hold the game on an exact frame instead, then capture it:

1. Launch with a pause list and a handshake base: `ROGUESQ_LS_PAUSE_AT=<frames>` for input replays (`tools/debug/recordings/capture-frames.ps1` does all of this), or `ROGUESQ_PAUSE_AT=<clock>[:<frame>],...` with `ROGUESQ_PAUSE_FILE=<base>` for anything else. A clock is a game state (`menu.options`, `mission`; frames since it was entered), `cutscene` (the cutscene's own frames) or `crawl` (the crawl clock at 30 a second, as the RS64 Explorer timelines count them).
2. Wait until `<base>.paused` exists (it holds the frame number); the game thread is held there, up to 30 s.
3. Capture the window by PID (`capture_window_by_pid`), never by title: other sessions may be running their own (often Debug) exe.
4. Write the frame number to `<base>.resume` to release it, then wait for the next `.paused`.

The [RT64 MCP server](rt64-mcp.md) does the same hold interactively, with no 30 s cap, and can inspect the held frame.

## Renaming (`tools/re/rename/`) and cross-refs (`tools/re/rz/`)

- `tools/re/rename/` — the symbol-renaming pipeline (`build_redefs.py`, `find_callers.py`, ...). After a rename batch, regen and build: a name that drifted between the ELF and `rogue_squadron.toml` hooks fails there.
- `tools/re/rz/rzq.py <cmd> <sym|0xADDR>` — rizin queries against the symbolized `rogue_squadron64` ELF: `xrefs`, `callees`, `disasm`, `strrefs`, `funcs`, `raw`. `--overlay mission|menu|cinematic` selects which overlay sits at 0x800A5130; `--project <file>` caches the ~25s analysis. See [tools/re/rz/README.md](../../tools/re/rz/README.md). Use it for tracing (who reads a global, a function's callers) before grepping `RecompiledFuncs/`; it needs rizin plus `pip install rzpipe`.
