# Debug Trace Environment Variables

Every runtime switch is a `ROGUESQ_*` environment variable. User-facing options and on-by-default kill switches get a full row (name, default, effect); diagnostic probes are listed per section as `NAME` (file) with a few words. Probes are silent on a healthy run and often high-volume when enabled. CMake build options (`RS64_*`, `ROGUESQ_NO_ITER_DEBUG`, ...) are in the [README](../../README.md), not here.

## How to set

PowerShell:

```powershell
$env:ROGUESQ_LOG_VI=1
build\Debug\RogueSquadron64Recomp.exe
```

bash / git-bash:

```bash
ROGUESQ_LOG_VI=1 ./build/Debug/RogueSquadron64Recomp.exe
```

Command line, no environment needed: `--set NAME=VALUE` or a bare `NAME=VALUE` argument:

```bash
RogueSquadron64Recomp.exe --set ROGUESQ_LOG_VI=1
RogueSquadron64Recomp.exe ROGUESQ_LOG_VI=1
```

The user-facing options also have `--flags` (run with `--help`); see the first table below.

### How values are read

- Most gates are on when the variable is non-empty and does not start with `0` (`recomp::dbg::env_on` in `src/util/debug_logs.h`, and the local `env_on` in `lib/rt64`). `false` and `no` count as on for these.
- `recomp::dbg::env_flag` (`LOG_VI`, `LOG_THREADS`, `LOG_RUMBLE`, `LOG_THROTTLE`) also treats `false` and `no` as off.
- Some gates are on only when the value starts with `1` (e.g. `F5_SLOT_ID`, `F5_UNIQUE_ONLY`, `F5_NO_NEAR_CLIP`, `F5_NO_TILE_SPLIT`, `SKY_NOCULL`, `INTERP_HASH_TRIS`). Default-on kill switches mostly turn off only for a leading `0`.
- A few test only that the variable exists, so even `0` turns them on: `D3D12_DEBUG`, `D3D12_GPUVAL`.

Use `1` to enable and `0` to disable a default-on switch; unset a variable to return to its default.

## User options (CLI-backed)

| Env var | Flag | Default | Effect |
| --- | --- | --- | --- |
| `ROGUESQ_GFX_API` | `--gfx-api`, `--backend` | auto | `auto`, `vulkan`, `d3d12`, `metal`, `d3d11` or `d3d10` forces the backend (`d3d10` = D3D11 capped at feature level 10). |
| `ROGUESQ_PRECOMPILE_SHADERS` | `--precompile-shaders` | off | `1` compiles every known shader combination for this GPU with the saved video settings (as `ROGUESQ_UBERSHADER=0` does at startup), and the ray tracing shaders if ray tracing is on, keeps them in the pipeline cache (`vulkan_pipeline_cache.bin`), then quits. Needs the ROM. Run once after installing or updating, so a later launch, such as on a Raspberry Pi, has nothing to compile. |
| `ROGUESQ_HOTKEYS` | `--[no-]hotkeys` | `hotkeys.enabled` in `roguesq_input.json` (on) | Function-key shortcuts; off leaves those keys to the game bindings. F10 / F11 pause and step frames in Debug, with or without an MCP client. |
| `ROGUESQ_HLE_DEV_MODE` | `--[no-]hle-dev-mode` | on in Debug or with `ROGUESQ_TEXTURE_DUMP_DIR`, else off | RT64 ImGui inspector on F1 (F6 = Controls window); wins over `developerMode` in `roguesq_video.json`. |
| `ROGUESQ_MCP_PORT` | `--mcp-port` | 47064 in Debug, unset otherwise | Dev: serve the RT64 MCP bridge on `127.0.0.1:<port>` for [tools/debug/mcp](../../tools/debug/mcp/README.md) ([rt64-mcp.md](rt64-mcp.md)). A Debug build serves 47064 so the server's `attach` can reach a game started by hand; `0` turns it off. Other builds open no port without it. Debug builds only, unless configured with `-DRS64_MCP=ON`. |
| `ROGUESQ_F5_NATIVE` | `--[no-]f5-native` | on | Emit Factor 5 geometry. `0` parses display lists without drawing. |
| `ROGUESQ_NO_AUDIO_UCODE` | `--no-audio-ucode` | off | `1` runs no MusyX synth, so the game is silent. |
| `ROGUESQ_AUDIO_GAIN` | `--audio-gain`, `-m`/`--mute` | `masterVolume` in `roguesq_video.json` (100% = 0.35) | Master gain, 0.0-1.0 (out of range = 0.35), replacing the saved master volume. `--mute` sets 0. |
| `ROGUESQ_DUMP_PCM` | `--dump-pcm` | off | Write the synth output to a 22050 Hz WAV, 4 channels (front left, front right, rear left, rear right) when SURROUND is open as it starts; `1` writes `dumps/wav/capture.wav`, any other value is the path. The header is patched every buffer, so a killed run still leaves a valid file. |
| `ROGUESQ_ROM=<path>` | `--rom` | unset | ROM to import when none is stored yet, tried before the usual file names. RecompLauncher passes the player's copy this way. |
| `ROGUESQ_FAKE_CONTROLLER` | `--[no-]fake-controller` | off | Report a connected controller (headless runs). |
| `ROGUESQ_AUTO_START` | `--auto-start` | 0 | Once past the no-controller gate, pulse START every `<ms>`. |
| `ROGUESQ_HIDE_WINDOW` | `--[no-]hide-window` | off | Create the window hidden. RT64 still renders and presents; window screenshots are lost. |
| `ROGUESQ_MAXIMIZED` / `ROGUESQ_WINDOW_SIZE=WxH` | `--maximized`, `--window-size` | off | Start maximized / initial client size. |
| `ROGUESQ_VIDEO_CONFIG=<path>` | `--preset` | `roguesq_video.json` | Display settings file to load and save instead of the one in the working directory. The MCP's `launch` points it at a session copy. |
| `ROGUESQ_FULLSCREEN` | `--fullscreen` | `fullscreen` in `roguesq_video.json` | Start in borderless fullscreen without changing the saved setting; Alt+Enter toggles and saves. When it's unset, RecompLauncher's Big Picture mode (`RECOMPLAUNCHER_MODE=bigpicture`) starts full screen the same way. |
| `ROGUESQ_LANGUAGE=<code>` | `--language` | `language` in `roguesq_video.json` (unset) | Game text language (menus, mission text, subtitles) for this run without changing the saved setting: `en`, `de`, `fr` or an installed language mod's code. Unset and no saved setting leaves the game's own choice (English); OPTIONS > LANGUAGE picks one and saves it. |
| `ROGUESQ_INPUT_DEVICE=<id>` | `--input-device` | `input_device` in `roguesq_input.json` (auto) | The only device that flies, for this run without changing the saved setting: `auto`, `keyboard`, `sticks` or `pad:<guid>:<n>` (the log's `[input] gamepad` line gives the guid, and `n` counts from 0 among pads of the same model). Kept even when the device is missing at startup, where a saved device goes back to auto. Picking a device in CONTROLS ends it. |
| `ROGUESQ_UNFOCUSED` | `--unfocused` | off | Open the window behind other windows without taking focus (test runs; input still works through `tools/debug/drive-input.ps1`). |
| `ROGUESQ_WIDESCREEN` | `--[no-]widescreen` | `widescreen` in `roguesq_video.json` | `1` fills the window aspect, `0` keeps 4:3, over the saved setting. |
| `ROGUESQ_VSYNC` | `--[no-]vsync` | `vsync` in `roguesq_video.json` | `1` or `0` over the saved setting. |
| `ROGUESQ_TRIPLE_BUFFERING` | `--[no-]triple-buffering` | `tripleBuffering` in `roguesq_video.json` (on) | `1` or `0` over the saved setting. Switching it in game rebuilds the swapchain on the next frame. |
| `ROGUESQ_HDR_OUTPUT` | `--[no-]hdr-output` | `hdrOutput` in `roguesq_video.json` (off) | `1` or `0` over the saved setting for this run only, never saved. HDR needs HDR on for the monitor where the system reports it (Windows, Android). |
| `ROGUESQ_HDR_FORMAT=<scrgb\|hdr10>` | — | `scrgb` on Windows, `hdr10` elsewhere | The HDR swap chain to ask for first. When the display refuses it the game tries the other, then SDR. |
| `ROGUESQ_VR` | `--[no-]vr` | `vrMode` in `roguesq_video.json` (off) | `1` or `0` over the saved setting. `1` starts in a VR headset through OpenXR (`RS64_OPENXR` builds, Vulkan). No headset or runtime: starts flat. |
| `ROGUESQ_DRAW_DIST=<mult>` | `--draw-distance` | `drawDistance` in `roguesq_video.json` (1.0) | Accepts 0.25-8 (outside that = unset). Camera far plane, object far cull and fog. With legacy terrain it is capped at 1.3 and terrain reach follows it through `ROGUESQ_TERRAIN_DIST`. |
| `ROGUESQ_TEXTURE_PACK_INDEX=<n>` | `--texture-pack-index` | 0 | Which pack in a `ROGUESQ_TEXTURE_PACK` folder of packs to load, from 0 in name order ([modding.md](../guides/modding.md#texture-packs)). Out of range loads the first. |
| `ROGUESQ_TEXTURE_PACK=<path>` | `--texture-pack` | unset | Load an RT64 texture-replacement pack (a directory, `.zip` or `.rtz` containing `rt64.json` + DDS/PNG), or the first pack in a folder of packs, for this run instead of the GAME SETTINGS pick. F5 loads textures through the normal RDP TMEM path, so packs resolve as for a stock-ucode game. CPU-regenerated textures (e.g. the HUD radar buffer at `0x4D1BF0`) get a new hash nearly every frame and cannot be replaced. The whole-map terrain pass hashes its ROM tiles as the game loads them (64x64 CI4, palette 15), so terrain tiles in a pack replace too (not in texture-slot mode: D3D11, small GPUs). |
| `ROGUESQ_TEXTURE_DUMP_DIR=<dir>` | `--texture-dump`, `--texture-dump-dir` | unset | Start RT64's texture dumper at boot into `<dir>` (same as the inspector's "Start dumping textures") and turn the inspector on unless `ROGUESQ_HLE_DEV_MODE=0`: one `<hash>.v5.tmem` plus `.tile.json` / `.rice.*` per distinct texture. The hash in the filename is the one a pack's `rt64.json` keys on. |
| `ROGUESQ_F5_STATIC_TERRAIN=<0\|1\|2>` | | `legacyTerrain` in `roguesq_video.json` (false = 1) | Terrain renderer. 1: RT64 draws the whole HMP map in one GPU pass at the first terrain record (ported game lighting, ROM tile textures) and drops the game's tiles. 0: the game's own terrain (legacy). 2: each record draws its own cell from the map (validation). |
| `ROGUESQ_NO_MODS=1` | `--no-mods` | off | Every mod off for the run (`recomp::mods::set_mods_off_for_run`): none is enabled at the scan and `mods.json` is never written, so the saved mod list is back on the next launch. |
| `ROGUESQ_TRUST_MODS=1` | `--trust-mods` | off | Native mods load without the player's approval for the run, and the main menu doesn't ask (`src/game/mod_content/mod_trust.h`). |
| `ROGUESQ_SKIP_MODS=<id,...>` | off | These mods off for the run, by mod id, the rest as saved. `mods.json` is not written. |
| `ROGUESQ_FORCE_LEVEL` / `ROGUESQ_FORCE_CRAFT` | `--force-level`, `--force-craft` | unset | Level id (0-18) / craft id (0-8) pinned while you navigate the menus yourself (no injected input, unlike `BOOT_TARGET`): from SELECT LEVEL, AVAILABLE CRAFT or the end of ENTER NAME (a new pilot auto-launches level 0) until the mission starts. Writes the same fields as `level:<id>,<craft>` (0x130B40, 0x130B70 u32, 0x130B41, plus the matching secondary weapon at 0x130B43). |
| `ROGUESQ_FORCE_LOWRES=1` | — | off | From the main menu on, keeps the game's HIGH RESOLUTION option off (clears bit 0 of `gGameSettings+0x10`, byte 0x130B53, every present) without touching the save, like switching it in Options after a hi-res boot; for low-res A/B runs. |
| `ROGUESQ_BOOT_TARGET` | `--boot-target` | unset | Drive the game to a target; see [Boot / attract-demo navigation](#boot--attract-demo-navigation). |
| `ROGUESQ_LS_RECORD=<path.rec>` | `--record` | unset | Record the next mission's input; see [Record / replay and co-op](#record--replay-and-co-op). |
| `ROGUESQ_LS_REPLAY=<path.rec>` | `--replay` | unset | Play a recording; start its level with `--boot-target`. |
| `ROGUESQ_LS_KEEP_RUNNING=1` | `--keep-running` | off | Stay on the last screen when a replay ends instead of quitting. |
| `ROGUESQ_LOG_FILE=<path>` | `--log` | unset | Write stdout and stderr to `<path>` (truncated at start, unbuffered). Without it, a game no terminal or tool reads writes `rs64.log` in its data folder and keeps the run before as `rs64-previous.log`, for SAVE LOG. |

With the inspector on, F1 toggles RT64's ImGui overlay, F3 toggles ViewRDRAM mode, F4 toggles texture replacement, and F12 writes a crash dump. F9 / Shift+F9 step through the ray-tracing debug views live (named in a bottom-right notice).

Other user options without flags:

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_INPUT_SEQ` / `ROGUESQ_INPUT_DELAY` | unset / 12000 | Scripted virtual controller injected at `get_n64_input` (no window focus needed): `name:holdMs:afterMs,...` with names `start a b z l r dup ddown dleft dright cup cdown cleft cright up down left right wait` (`up`..`right` = analog stick). `@<state id>` waits until the game-state classifier reports that state (prefix match, e.g. `@menu.level_select`) and times the steps after it from there. `INPUT_DELAY` waits that many ms before the first step. |
| `ROGUESQ_NO_MENU_BUTTONS` | off | Disables the custom front-end menu (also off for a `demo:` boot target). |
| `ROGUESQ_NO_PAUSE_BUTTONS` | off | Disables the custom pause-menu buttons. |
| `ROGUESQ_INPUT_RESET` | off | `1` overwrites `roguesq_input.json` with the default bindings at startup. |
| `ROGUESQ_INPUT_CLAIM` | unset | `<slot>,<file>` (split-screen test pair, `run-mp.ps1 -Split`): no input until a device is pressed, then only that device (controllers are read while unfocused), and its id is written to `<file>.<slot>`. Slot 2 waits for `<file>.1` and never takes that device. |
| `ROGUESQ_UNPACK_BC_TEXTURES` | off | `1` unpacks a texture pack's BC compressed DDS files to RGBA8 on the CPU, as GPUs without BC support (Raspberry Pi, many phones, D3D10) always do. Textures over 512 pixels drop their largest mipmaps on this path. |
| `ROGUESQ_TEX_HASH_ALL_TMEM` | off | `1` restores upstream RT64 texture hashing. By default TMEM words written before the tile's own load, or by a palette load, hash as zero, so a partially loaded texture (e.g. probe droid lenses) hashes the same every run. Packs must be dumped with the same setting. |
| `ROGUESQ_FULL_DUMP` | off | Crash dumps (SEH, SIGABRT, F12) are full-memory (~5 GB) instead of lite. |
| `ROGUESQ_ANDROID_FRAME_RATE` | 60 | Android: display rate requested via `ANativeWindow_setFrameRate(FIXED_SOURCE)` (API 30+). `0` leaves it to the system. |
| `ROGUESQ_ANDROID_VSYNC_VI` | on | Android: the display's vsync (`AChoreographer`) fires the VI while the display runs at 60 Hz, the VI at 60 and the game at 1x, and each present goes out one vsync after its VI, so a 30 fps frame always shows for 2 refreshes. `0` keeps the free-running VI timer. |
| `ROGUESQ_STARTUP_LADDER=<steps>` | off | Android, for a diagnostic APK (`-Prs64Env`): `/` separates steps and `+` the variables in one, e.g. `ROGUESQ_SKIP_MODS=multiplayer_native/ROGUESQ_NO_MODS=1`. The first launch sets none of them, and each launch that dies before its first menu adds the next step to those before it. The step that reaches the menu stays. `[ladder]` lines name it. A different ladder starts over. |
| `ROGUESQ_ANDROID_PERF_HINT` | on | Android: ADPF `APerformanceHint` session on the render threads (Gfx, RT64 Workload/Present), fed each display list's CPU time against 16.67 ms (API 33+). `0` disables. |
| `ROGUESQ_TOUCH_DEBUG` | off | Draw the touch menu tap boxes (`roguesq_touch.json`). |

### RT64 display overrides

Applied by `apply_env_overrides` (`src/video/video_config.cpp`) after `roguesq_video.json` is loaded; each acts only when set and wins over the file. Raster-only (`RT_ENABLED` is off: no RT/DLSS/FSR/XeSS).

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_MSAA` | file | `2`/`4`/`8` -> MSAA 2x/4x/8x (rounds down; `<2` = none). |
| `ROGUESQ_RES_SCALE` | file | Internal resolution multiplier (`resolution=Manual`), e.g. `3.0`; clamped by RT64. |
| `ROGUESQ_SSAA` | file | SSAA factor (`ssaa` in `roguesq_video.json`); `>=2` renders at that multiple of the window and downsamples. |
| `ROGUESQ_FXAA` | file | `1` runs FXAA on the presented image (`fxaa` in `roguesq_video.json`); works on every backend. |
| `ROGUESQ_ASPECT` | unset | Force aspect `w/h` as a decimal (e.g. `1.7777`); `aspectRatio=Manual`. Wins over `ROGUESQ_WIDESCREEN`. |
| `ROGUESQ_HDR` | `hdr` in `roguesq_video.json` | `1` or `0` over the saved setting (`internalColorFormat=High` or `Automatic`). |
| `ROGUESQ_TEX_FILTER` | file | `nearest` / `linear` / `aa` (AntiAliasedPixelScaling) for the VI upscale. `nearest` also turns three-point texture filtering on and `linear` turns it off (GPU bilinear on every tile, including G_TF_POINT sprites); `aa` leaves it. |
| `ROGUESQ_THREE_POINT` | file | `1` = N64 three-point filtering per texture (point on G_TF_POINT tiles); `0` = GPU bilinear on all. Applied after `TEX_FILTER`. |
| `ROGUESQ_RT_INTERP` | file | Frame interpolation: `0` off (`refreshRate=Original`), `<hz>` on at that target (`<20` = 60). |
| `ROGUESQ_VI_PIXEL_ASPECT` | on | Present hi-res (512-wide) framebuffers at the VI's displayed aspect instead of square pixels; also sets the widescreen expansion factor. `0` restores square pixels. |
| `ROGUESQ_CULL_WIDEN` | on | Scale the game's object and terrain frustum culls by RT64's horizontal expansion in widescreen, plus a 5% edge slack at every aspect. `0` disables both. |
| `ROGUESQ_NPC_BOX_CULL` | on | An object the game's sphere test rejects still draws when its model box (min at model+0x5C, max at +0x68) reaches the view, tested by the game's `projectModelBoundsToScreen`. Render-side only. `0` disables. |
| `ROGUESQ_VR_HALF_RATE` | off | VR: run mission logic at half the headset rate instead of the full rate, each logic frame rendered twice at fresh head poses. For PCs that miss headset frames at the full rate. |
| `ROGUESQ_VR_UNITS_PER_METER=<n>` | 12 | VR: game camera-space units per meter in missions, which sets the eye spacing and head movement, before the player's size (`vrScale`, `vrScaleMenus` or `vrScaleCutscenes` in `roguesq_video.json`) multiplies it. The craft-select hangar uses 16 times this. |
| `ROGUESQ_VR_RESIZE` | off | VR: the right thumbstick (right trackpad on Vive) grows or shrinks the player for the current kind of scene and saves the size to `vrScale`, `vrScaleMenus` or `vrScaleCutscenes`. |
| `ROGUESQ_VR_FAKE_YAW=<degrees>` | off | Fake head turn with no headset, starting turned left by that angle (`0` = straight ahead), with the culls and mission HUD in VR mode. Numpad 4/6 turn, 8/2 look up/down, 7/9 move left/right, 1/3 down/up, +/- forward/back (relative to facing), 5 recenters. F8 toggles mouse look. Tests VR without a headset. |
| `ROGUESQ_LOG_VR` | off | VR: every 2 s, how headset frames were filled (fresh eyes, repeats and why, kept alive during loads) and why workloads rendered no eyes; the eye target size when it changes. |
| `ROGUESQ_VI_FILTER` | 0 | VI-style soften radius in color-target texels in the present pass; 0 = off. |
| `ROGUESQ_VI_GAMMA` | 0 (VI gamma) | Override the present gamma (`pow(color, g)`); `< 1` brightens. |
| `ROGUESQ_VI_OVERSCAN` | 1 | Pull the sampled right and bottom edges in by N native pixels so the composite never samples a pooled target's stale last column or row. `0` disables. |

## Boot / attract-demo navigation

Driven from `update_screen` (`src/video/rt64_render_context.cpp`) and the nav sequencer (`src/game/nav_sequencer.cpp`); both poke game RDRAM or inject input each present.

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_BOOT_TARGET` | unset | `menu`: skip the intro to the front end (`ROGUESQ_SKIP_INTRO`). `menu:<label>/<label>/...`: the same, then select each listed entry in turn (exact label, a prefix ending in `*` for a slider or live label, or `#n` for row n on a page whose labels are not readable, such as the SHOWROOM hub), from the main menu through custom pages; each step waits for the menu to settle, moves the cursor, presses A and repeats a press that was dropped until the menu changes or a mod entry takes it; logs `[nav] menu: selected ...` and `path done` (e.g. `menu:OPTIONS/GAME SETTINGS`, or `menu:MENU PROBE/RUN ACTION` with `tests/mods/menu-probe` staged). `level:<id>[,craft]`: drive the game's own menus (state-gated) into a mission for level `<id>` (0-0x14), optional craft (0-8, or 9 and up for a mod's new hangar ship by bay, 9 the first). `level:20` (CHICKEN) skips the front end and starts the AT-ST mission as its passcode does, ignoring the craft; logs `[nav] level 20: front end skipped`. `abort:<id>[,craft]`: the same, then pause, ABORT MISSION, YES (cursor written at HUD+0xD68 like touch taps), and A through MISSION FAILED to SELECT LEVEL; logs `[nav] abort ...` per step (`ROGUESQ_NAV_ABORT_YES=<row>` overrides the YES row). `pause:<id>[,<menu>]`: the same mission entry, then pause and stop on pause menu `<menu>` (0 root, 1 GAME SETTINGS, 2 SOUND SETTINGS; logs `[nav] abort pause reached`), for captures. `hangar:<id>[,craft]`: the abort path, then A at SELECT LEVEL into the craft-select hangar, where it stops (`[nav] hangar reached`); a new pilot never passes the hangar otherwise. `demo:<n>`: disables the custom front-end menu and pins demo `<n>`, which then plays on the front-end idle. `lobby:host[,level[,craft]]` / `lobby:join[,level[,craft]]`: MAIN MENU -> MULTIPLAYER -> pilot -> HOST/JOIN (address from `roguesq_net.json`) -> mission select (the client mirrors the host) -> craft select -> the mission, pressing START through its opening cutscene; logs `[nav] lobby ...`. `lobby:page` stops on the multiplayer page and hands the pad back. `cutscene:<level>[,<kind>]`: plays that cutscene (kind 0 intro, 1 outro for levels 0-15; `3,2` epilogue, `19,2` boot intro; table below) in place of the boot intro after the attribution screens, then continues to the front end; logs `[nav] boot cutscene ...`. The Calamari outro is `cutscene:15,1`. Headless needs `ROGUESQ_FAKE_CONTROLLER=1`; the level paths need no existing save (a pilot is auto-created). |
| `ROGUESQ_BOOT_EXIT` | unset | `1`: quit once a `cutscene:` boot target has played (the boot intro call returns), so scripted cutscene runs end on their own; logs `[nav] boot cutscene finished`. |
| `ROGUESQ_NAV_ABORT_LOOP` | unset | `<n>`: an `abort:` target plays `<n>` missions in a row, the next stock level (0-15) after each abort, then quits; logs `[nav] abort loop ...`. For memory runs with `tools/debug/measure-leak.ps1`, whose `missions` column counts the aborts. |
| `ROGUESQ_MENU_FIXED` | unset | `<seed>` (nonzero): menus repeat frame for frame run to run. Sets the game's RNG state (0x80003470) to the seed when the front end starts and at each backdrop pick, restarts the highlight pulse and the front end's animation phase on each confirm, and gives every menu frame a dt of 1/30 s. For the smoke test's menu shots. |
| `ROGUESQ_CHEATS` | unset | `<passcode>[,<passcode>...]`: once the main menu is up, unlocks each passcode as typing it there would (e.g. `DIRECTOR,MAESTRO` for the SHOWROOM and its CONCERT HALL). A name that is not a passcode logs `[nav] cheats: "X" is not a passcode`. Needs a `ROGUESQ_BOOT_TARGET`. |
| `ROGUESQ_SUBTITLES` | unset | `1`: keeps subtitles on (clears the DISABLE_SUBTITLES bit, bit 4 of `gGameSettings+0x10`, every frame); a new pilot starts with them off. For the smoke test's text checks. Needs a `ROGUESQ_BOOT_TARGET`. |
| `ROGUESQ_NAV_CHAIN` | unset | `1`: an `abort:` target holds each mission until the MCP `nav` method names the next level (`next_level`, optional `craft`), or a `ROGUESQ_LS_REPLAY` playlist's replay finishes, then aborts (or walks the results of a finished mission) and starts it. Used by the smoke test (`tools/debug/smoke`). |
| `ROGUESQ_NAV_ABORT_HOLD` | 0 | `<s>`: an `abort:` target flies each mission this many wall-clock seconds before pausing to abort. |
| `ROGUESQ_NAV_ABORT_SAME` | unset | `1`: `ROGUESQ_NAV_ABORT_LOOP` repeats the same level instead of moving to the next, so anything a repeat adds is left over, not first-load caching. |
| `ROGUESQ_SKIP_INTRO` | 1 with a `BOOT_TARGET` other than `cutscene:` and `demo:`, else `skipIntro` in `roguesq_video.json` (off) | Starts at the main menu, past the logos, the boot intro and the title. `0` plays them. Ignored under a `cutscene:` target, which plays in place of the boot intro. |
| `ROGUESQ_CINE_FASTFWD` | 400 with any `BOOT_TARGET`, else 0 | Adds N to the submitted-frame counter (`0x8011A890`, +1 per `submitGfxFrame`) each present while the intro cutscene runs and its `gateCtr` (`0x800B0B28`) is below the end threshold (`cutscene[0x44]-0xA`). The intro completes through the game's own logic in seconds. |
| `ROGUESQ_FORCE_DEMO` | unset | Pins `gGameSettings.demoId` (`0x80130B54`) = N (0-5) and its wrap counter (`0x80130B55`) = 0 every present, so attract mode plays and loops that demo. 0 = Mos Eisley, 1 = Jade Moon, 2 = Kile II, 3 = Taloraan, 4 = Fest, 5 = Trench Run (`dLevelByDemoId` `0x800CD404`). Example: `ROGUESQ_FORCE_DEMO=1 ROGUESQ_CINE_FASTFWD=200` reaches Jade Moon in about 2 min. |
| `ROGUESQ_NAV_STEP_BUDGET` | 1200 | Presents per nav step; the sequencer gives up only once a step is past this and 20 s of wall time, so `ROGUESQ_SPEED` needs no raise. Raise for slow builds (e.g. `12000` for Linux Debug under WSL). |
| `ROGUESQ_NAV_WATCH_CUTSCENES` | off | `1`: the nav sequencer presses nothing while a cutscene or opening crawl plays. `-HostWatch` with `-ClientWatch` checks that the co-op hangar launches both by itself. |
| `ROGUESQ_NAV_BROWSE` | 0 | `<n>`: a co-op host's mission select first walks n levels past its target, a press as soon as the last one ends, then back to pick it (`run-mp.ps1 -HostBrowse`). |
| `ROGUESQ_MOD_LEVEL` | unset | Set for you by `--boot-target=level:<id>` (also `hangar:` and `cutscene:`) when `<id>` is a mod level; the nav then picks the level's own SELECT LEVEL entry, so its briefing recording plays as for a player's pick (`[levels] playing <id>`). `<id>` of an installed mod level (a mod's levels.json): whenever its template plays (a `BOOT_TARGET` run, a replay of the template's recording), it plays as that mod level: its files, cutscenes, craft, medals and debrief. Logs the `[levels]` redirects. |

### Cutscene targets

`ROGUESQ_BOOT_TARGET=cutscene:<level>,<kind>` values. `cinematicLoopBody(level, kind)` loads the asset `cuts/id<level>_<name>`, where kind 0 = `intro`, 1 = `extro`, 2 = `special` (`load_cutscene`, name table 0x800AF6B0), and `shouldShowCutsceneForLevelStage` accepts only kinds 0-1 for levels 0-15 plus `3,2` and `19,2`. The ROM holds exactly those 34 files: every mission has one intro and one outro, and there are two specials. The bonus levels (16-18) have none.

Mid-mission cutscenes are not cutscene files: they play in-engine inside the running mission (camera takeover, scripted actors), so this system can't reach them; use `level:<id>` and play to that mid-mission cutscene trigger.

<table>
  <thead>
    <tr><th>Level</th><th>Mission</th><th>Intro (kind 0, <code>intro</code>)</th><th>Outro (kind 1, <code>extro</code>)</th><th>Special (kind 2, <code>special</code>)</th></tr>
  </thead>
  <tbody>
    <tr><td>0</td><td>Ambush at Mos Eisley</td><td><code>cutscene:0,0</code></td><td><code>cutscene:0,1</code></td><td>-</td></tr>
    <tr><td>1</td><td>Rendezvous on Barkhesh</td><td><code>cutscene:1,0</code></td><td><code>cutscene:1,1</code></td><td>-</td></tr>
    <tr><td>2</td><td>The Search for the Nonnah</td><td><code>cutscene:2,0</code></td><td><code>cutscene:2,1</code></td><td>-</td></tr>
    <tr><td>3</td><td>Defection at Corellia</td><td><code>cutscene:3,0</code></td><td><code>cutscene:3,1</code></td><td><code>cutscene:3,2[,tier]</code>: end-of-game medal ceremony (played after the final mission); tier = the lowest medal, 0 none (default: no medal, ends at 27 s), 1 bronze (27 s), 2 silver (57 s), 3 gold (full)</td></tr>
    <tr><td>4</td><td>Liberation of Gerrard V</td><td><code>cutscene:4,0</code></td><td><code>cutscene:4,1</code></td><td>-</td></tr>
    <tr><td>5</td><td>The Jade Moon</td><td><code>cutscene:5,0</code></td><td><code>cutscene:5,1</code></td><td>-</td></tr>
    <tr><td>6</td><td>Imperial Construction Yards</td><td><code>cutscene:6,0</code></td><td><code>cutscene:6,1</code></td><td>-</td></tr>
    <tr><td>7</td><td>Assault on Kile II</td><td><code>cutscene:7,0</code></td><td><code>cutscene:7,1</code></td><td>-</td></tr>
    <tr><td>8</td><td>Rescue on Kessel</td><td><code>cutscene:8,0</code></td><td><code>cutscene:8,1</code></td><td>-</td></tr>
    <tr><td>9</td><td>Prisons of Kessel</td><td><code>cutscene:9,0</code></td><td><code>cutscene:9,1</code></td><td>-</td></tr>
    <tr><td>10</td><td>Battle Above Taloraan</td><td><code>cutscene:10,0</code></td><td><code>cutscene:10,1</code></td><td>-</td></tr>
    <tr><td>11</td><td>Escape from Fest</td><td><code>cutscene:11,0</code></td><td><code>cutscene:11,1</code></td><td>-</td></tr>
    <tr><td>12</td><td>Blockade on Chandrila</td><td><code>cutscene:12,0</code></td><td><code>cutscene:12,1</code></td><td>-</td></tr>
    <tr><td>13</td><td>Raid on Sullust</td><td><code>cutscene:13,0</code></td><td><code>cutscene:13,1</code></td><td>-</td></tr>
    <tr><td>14</td><td>Moff Seerdon's Revenge</td><td><code>cutscene:14,0</code></td><td><code>cutscene:14,1</code></td><td>-</td></tr>
    <tr><td>15</td><td>The Battle of Calamari</td><td><code>cutscene:15,0</code></td><td><code>cutscene:15,1</code></td><td>-</td></tr>
    <tr><td>19</td><td>Boot/Logo Sequence</td><td>-</td><td>-</td><td><code>cutscene:19,2</code></td></tr>
  </tbody>
</table>

## Frame loop and pacing

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_PARSE_SNAPSHOT` | on | Parse each graphics task from a copy of RDRAM taken at task start, so the game recycling DL chunks cannot change what RT64 walks. `0` parses live RDRAM. |
| `ROGUESQ_VI_WAIT_PARSE` | on only without the snapshot | VI waits for an in-flight parse. `1`/`0` overrides. |
| `ROGUESQ_SP_COMPLETE_AFTER_PARSE` | off with `ROGUESQ_PARSE_SNAPSHOT`, else on | `1` delivers SP-done only after the list is parsed, as the RSP would. `0` sends it before the parse, so audio tasks run during it. |
| `ROGUESQ_DP_COMPLETE_EARLY` | on with `ROGUESQ_PARSE_SNAPSHOT` | With framebuffer write-back off or both readbacks skipped (missions and cutscenes), deliver DP-done once the task's last GPU work is submitted, so the game builds its next frame during RT64's GPU wait. `0` waits for the GPU. |
| `ROGUESQ_HLE_PRESENT_EARLY` | on | RT64 PresentEarly mode (the cinematic stays on one VI address, so a VI-change present would never fire). `0` opts out. |
| `ROGUESQ_HLE_AUTO_FULLSYNC` | on | Flush uncommitted RT64 work after each task (F5's mid-DL full sync leaves the trailing workload growing). `0` disables. |
| `ROGUESQ_AI_CONSUMPTION_PACED` | on | Fire the AI event at the consumption cadence of the last queued buffer. `0` restores one per VI. |
| `ROGUESQ_AI_FIXED_CLOCK` | on | Free-running AI consumption clock (no per-buffer drift). `0` resyncs to now every buffer. |
| `ROGUESQ_SPEED` | 1 | Starting game clock multiplier (1/16-16, fractions allowed): VI clock, CPU counter and audio playback run N times faster (sound plays pitched up), and any speed but 1 turns on `ROGUESQ_FIXED_STEP`, so missions, cutscenes and menus all keep pace. The MCP `speed` tool changes it while the game runs. For replays under the fixed-timestep harness; 4 replays about 3.5x faster with identical hashes, 8 is too fast for `BOOT_TARGET` navigation. |
| `ROGUESQ_FIXED_STEP` | unset (`1` in MCP launches) | `1`: game time advances exactly one paced frame per frame (the `timeSnapshotFiller` hook) instead of following real time, so cutscene, menu and mission frame numbers show the same picture on every run; a slow frame runs slow instead of skipping. Menus that a `ROGUESQ_BOOT_TARGET` is still driving through follow real time. Always on at a `ROGUESQ_SPEED` other than 1. |
| `ROGUESQ_GAME_HZ` | from TARGET FPS | `<30-240>` forces the mission logic rate. Otherwise: frame interpolation off runs real frames at the target (`30` or below = the original game); on runs 30 logic up to a target of 60 and 60 logic above it. Missions and cutscenes alike. A replay runs at its recording's rate. Attract demos and the co-op menus are always 30. In co-op each player runs at their own rate. |
| `ROGUESQ_VI_SUBTICKS` | 4 | `<1-8>` video clock ticks per frame above 30: the clock runs at the rate times this, so a late frame waits a fraction of a frame for its swap, and frames take a smoothed measured time as dt. `1` = one tick per frame and the game's own dt. |
| `ROGUESQ_LOG_RATE` | unset | `1`: one `[rate]` line per game second: mission frames in it, how many took one VI, wall milliseconds, step scale. |
| `ROGUESQ_FB_GUARDS` | 4 | Bitmask: 1 = CIMG neutralizer (rewrites DL payload words, opt-in), 4 = RT64 framebuffer-registry sanitizer. `0` disables both for A/B against goldens. |

Probes:
- `ROGUESQ_TRIS_SCALE` / `ROGUESQ_DRAW_SCALE` / `ROGUESQ_TEX_SCALE` (upstream_compat.cpp) — scale of the RT64 workload proxies shown on the F5 profiler HUD (64 / 256 / 256).
- `ROGUESQ_PROFILER_DUMP` (input_host.cpp) — sample the F5 profiler HUD's timing slots.

## Rendering and the F5 GBI

Kill switches and A/B switches (`lib/rt64/src/gbi/rt64_gbi_f3dfactor5.cpp`, `rt64_gbi_f5_rdpstate.cpp`, `lib/rt64/src/hle/rt64_rsp.cpp`):

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_F5_CHUNK_BOUND` | on | Chunk-bounded DL fetch rule. `0` disables when diagnosing a desync. |
| `ROGUESQ_F5_CHAIN_CAP` | 256 | Max chunks in one next-link chain before the walker ends the list (backstop against a stale call walking the free list). 256 is the window `f5_chunk_revisit` can still detect a cycle in; dense frames chain about 84. |
| `ROGUESQ_F5_ENTRY_CAP` / `ROGUESQ_F5_FACE_CAP` | 16384 / 65536 | Per-task chunk-entry and face budgets; a trip ends the task, dropping the rest of the frame (hardware goldens stay under 400 / 700; distant stand-ins at long draw distance pass 4096 faces). |
| `ROGUESQ_F5_SPRITES` | on | Emit 0xBD billboard sprites (fire, smoke, explosions). |
| `ROGUESQ_F5_MESH_PRIMDEPTH` | on | zSource=PRIM mesh faces take primDepth from their own transformed verts. |
| `ROGUESQ_F5_TERRAIN` / `ROGUESQ_F5_TILES` | on / on | Draw the heightfield grid / the 0x05 terrain tile quads. |
| `ROGUESQ_F5_TERRAIN_SUB` / `ROGUESQ_F5_TERRAIN_SUB_FAR` | 2 / same as near | Subdivision for near (`shift==0`) and far (`shift>=1`) tiles. A lower far value leaves T-junction cracks at the LOD boundary. |
| `ROGUESQ_F5_STATIC_TERRAIN_SUB` / `_SMOOTH` / `_DEBUG` | `terrainTessellation` in `roguesq_video.json` (4, 2 on Android) / 1 / 0 | Whole-map terrain pass: quads per lattice step at full detail (1-8); `_SMOOTH=0` keeps bilinear heights instead of Catmull-Rom; `_DEBUG=1` draws vertex colours only; `2` shows the water: red = fog, green = water opacity (shoreline fade), blue = past the map edge. |
| `ROGUESQ_F5_STATIC_TERRAIN_LOD_NEAR=<cells>` | 8 | Whole-map terrain pass: 8x8-cell chunks are frustum culled; past this view depth each doubling of distance halves a chunk's detail (edges snap to coarser neighbours, no cracks). `0` keeps full detail everywhere. |
| `ROGUESQ_F5_STATIC_TERRAIN_CHECK=1` | off | Counts terrain records the pass (or the per-record mode) replaced and why the rest fell back, and compares the ported colours with the game's own (`[static-terrain]`, every 300 tasks). Also logs origin changes, an anchor that merged into another call, a pass that drew no land, and camera cuts (`[cut]`, a terrain root re-center of 3+ cells, where nothing interpolates that frame). |
| `ROGUESQ_F5_TERRAIN_SEAMS` | on | Grid-tile LOD seams and geomorph as the ucode does them (overlays 0x14 rows, 0x18 columns, 0x10 interior; fixed point). Per edge (neighbour byte +4 x-min, +5 x-max, +6 z-min, +7 z-max; weights +0x16/+0x18/+0x1A/+0x1C): if the byte differs from the tile's LOD, odd samples become the mean of their neighbours and then blend toward the 4-sample line by the weight; if equal and the weight is nonzero, odd samples blend toward their neighbours' midpoint. The interior weight (+0x14) then blends odd-row/column points toward horizontal/vertical/main-diagonal midpoints. Colors follow the same steps. `0` disables. |
| `ROGUESQ_F5_TERRAIN_FULL_UV` | on | Terrain tiles span the full texture (dim texels) instead of the ucode's dim-1, removing the one-texel jump at tile edges. |
| `ROGUESQ_F5_FAR_CLIP` | on | `0` disables the F5 CPU far-plane clip (z <= w, as the ucode's trivial reject + clipper do). RT64's own depth clip sits at ndc 513/511 with the 1/1024 depth mapping, so without it geometry past the far plane renders. |
| `ROGUESQ_F5_NO_NEAR_CLIP` | off | `1` disables the CPU near/guard-band clip (near plane z = -w, as the RSP clips). |
| `ROGUESQ_F5_WRAP_DROP` | on | `0` draws triangles whose 16-bit vertex coordinates span over three quarters of the range on an axis. Those wrapped past +-32767: glows the game writes in camera space, drawn beyond the stock draw distance, otherwise become a line across the screen. |
| `ROGUESQ_F5_DOME_NEAR_DROP` | on | Sky-dome triangles touching the near plane are dropped. `0` near-clips them. |
| `ROGUESQ_F5_SKY_NO_ZWRITE` | on | Sky depth pin. The game pins every sky draw (zSource=PRIM, Z_UPD, no Z_CMP, primDepth 0x7FBE/0x7FBF, about 0.998); this raises primDepth to 0.99999 so distant geometry and transparent materials past 0.998 are not hidden behind the sky. `0` disables. |
| `ROGUESQ_F5_CLIPRATIO` | 2 | Clip ratio (guard band) for the F5 path, 1-15. |
| `ROGUESQ_F5_NO_FOG` | off | Zero the applied F5 fog (mul and offset 0). F5 fog is two signed 16.16 words, M (moveword 8 / DMEM 0x160) and O (moveword 0x0A / DMEM 0x164); the ucode computes alpha = 255*clamp(depth*M+O, 0, 1), applied as RT64 fog mul = 255*M, offset = 255*O at float precision. |
| `ROGUESQ_F5_CULL_DIST=<units>` | off | Camera-space per-object distance cull: drops a model's draws when its `0x01` modelview origin is past the threshold. Terrain and effects unaffected. ~3000 = about 30% fewer hitches with visible pop-in; ~10000 = clean but marginal. |
| `ROGUESQ_F5_NOFILLERGUARD` | off | Disable the 0xB4 chunk-tail filler guard. |
| `ROGUESQ_F5_NO_TILE_SPLIT` | off | `1` stops splitting the draw call on a TMEM reload (the skybox one-texture bug). |
| `ROGUESQ_F5_CIMG_STRICT` | on | Reject SETCIMG with width < 16 or a non-64-byte-aligned address. |
| `ROGUESQ_F5_OVERLAY_WIDEN` | on | Grow untextured 4-vertex quads that exactly cover the frame (the pause-menu dim) 4x in plane so they cover widescreen. |
| `ROGUESQ_ATTRIB_DEFLICKER` | on | Skip the attribution partial-frame clear so glyphs accumulate. |
| `ROGUESQ_TGRID_MAP_CLAMP` | off | Also clamp the terrain view box to the map bounds (vanilla repeats edge tiles past the map). |

Draw distance and terrain grid (`src/game/hook_helpers.cpp`):

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_CINE_DRAW_DIST` | `keepCutsceneDrawDistance` | `1`/`0` overrides `keepCutsceneDrawDistance` in `roguesq_video.json` (default on). On: while a cutscene, a mid-mission camera sequence or an opening crawl (through its planet pan-down) plays, the draw distance, terrain reach, fog and the cutscene level's terrain cell budget use the game's own values (multiplier 1.0) and the game draws its own terrain in place of the whole-map pass, so per-shot view distances and the sky's horizon stay as authored. Off: cutscenes use the player's setting. Battle Above Taloraan (level 10) always runs at 1.0: it pins its own far plane and fog and has no terrain. |
| `ROGUESQ_TERRAIN_DIST=<mult>` | draw dist | Legacy terrain: scales the game's terrain grid reach and fog start/end. Accepts 0.25-8, capped at 2.5 (the terrain grid is 128x128 cells). Under the whole-map pass the grid stays at stock reach and fog follows the draw distance. |
| `ROGUESQ_LOG_FOG=1` | off | One `[fog]` line per change: recording frame, level, far-range base D (0x8009DEAC) and its bounds, the fog start/end/color the game set, the cutscene flag (cutscenes and mid-mission camera sequences), our draw/terrain multipliers. |
| `ROGUESQ_LOG_TERRAIN_GRID` | off | `[tgrid]` terrain view bounding box (cells), level cell budget, running max dimension, peak cells streamed and budget hits, every 60 grid builds. |
| `ROGUESQ_LOG_POP` | off | `[pop] gone` / `[pop] back`: an object the game still processes that stops being drawn while inside the picture, with its model, game frame, screen position (1.0 = 4:3 edge), which test dropped it (`frustum`, or `box/far/behind` for the checks before it), and how long until it returns. Destroyed objects are not reported. Replays give the same frames every run, so two runs' logs can be diffed. |
| `ROGUESQ_TGRID_BUDGET_MULT=<1-2>` | 2 when terrain dist >= 2, else 1 (cutscene levels: 2 on legacy terrain in widescreen, else 1, ignoring this variable) | Scales the level's terrain cell budget (and its heap pools) at level load. 3x exhausts the game heap and stalls the level load. |

Presentation (`lib/rt64/src/hle/rt64_present_queue.cpp`, `src/video/rt64_render_context.cpp`):

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_VI_FOLLOW_DRAW` | 1 | When VI's buffer is not in the recently-written set (stale), present the most recent other color buffer instead. `0` = VI lookup only. |
| `ROGUESQ_NO_MENU_PRESENT_FIX` / `ROGUESQ_MENU_FIX_STALE_MS` | off / 250 | The menu present fix scans out the GBI's most-drawn buffer at its own width when it differs from VI's (512-wide menu vs 640/1024 VI), only while that buffer got a texrect within the last N ms. |
| `ROGUESQ_NO_MENU_VSCALE_FIX` | off | Disable halving the VI Y scale for the 512x448 interlaced menu frame. |
| `ROGUESQ_NO_TRANSITION_BLANK` | off | A/B: disable presenting black while VI shows the buffer `initVideoSubsystem` just zeroed on the CPU. |
| `ROGUESQ_PRESENT_DEPTH_AS_COLOR` | off | A/B: RT64's depth-to-color conversion when the presented buffer was last written as depth (cleared Z shows white). Default presents black. |
| `ROGUESQ_NO_VI_BLANK_MODE` | off | A/B: stop treating the zero-height mode-change VI mode (vStart == vEnd) as blank. |
| `ROGUESQ_VI_ZERO_SIZE_DRAW` | off | Draw a zero-size VI anyway (it paints the whole swapchain). |
| `ROGUESQ_FOLLOW_DRAW_KEEP_ZCLEAR` | off | A/B: let `VI_FOLLOW_DRAW` pick depth-clear passes (color image == depth image). |

Probes:
- `ROGUESQ_FORCE_SWAP_FB` / `ROGUESQ_FORCE_VI_ADDR` / `ROGUESQ_FORCE_VI_WIDTH` (rt64_render_context.cpp) — scan out the last swap target / pin origin / width.
- `ROGUESQ_NO_FULLSCREEN_FILLRECT` (rt64_framebuffer_renderer.cpp) — skip every FillRect covering the whole target (`1`/`all`; any non-0 value). Partial FillRects always run.
- `ROGUESQ_RT64_WB_STRICT` / `ROGUESQ_RT64_WB_LOG` (rt64_state.cpp) — restrict / log framebuffer write-backs.
- `ROGUESQ_SKIP_COLOR_READBACK` / `ROGUESQ_SKIP_DEPTH_READBACK` (rt64_state.cpp) — RT64's copy of rendered color / depth back to RDRAM (and the GPU wait it needs) is skipped in missions and cutscenes; `1` skips it everywhere, `0` never, whatever `framebufferWriteback` in `roguesq_video.json` says (default on, off on a Raspberry Pi). RDRAM-to-GPU change detection (the game's own depth clears) still runs; turning that off too (RT64's Render to RAM) makes triangles flicker.
- `ROGUESQ_SKIP_NATIVE_RENDER` (rt64_state.cpp) — when both readbacks are skipped, skip RT64's native-resolution draws too (their RSP pass, draw recording and terrain compute). On by default on Windows, off elsewhere: without them the game's CPU depth clears go missing when the renderer is slower than the game, and triangles drop out. `1` / `0` forces it. A Windows GPU slow enough to fall behind the game can drop triangles the same way: try `0` there first.
- `ROGUESQ_NO_COALESCE` (rt64_framebuffer_renderer.cpp) — disable merging same-pipeline draws.
- `ROGUESQ_RECORD_SHADER_COMBOS=<file>` (rt64_raster_shader_cache.cpp) — append every new pixel shader combination (otherMode L/H, combiner L/H, flags; one hex line each) to `<file>`. On D3D11 this list is kept by default in `d3d11_shader_cache/rt64_combos.txt` and queued at startup.
- `PLUME_D3D11_SHADER_CACHE=<dir>` (plume_d3d11.cpp) — D3D11 translated-shader cache directory (default `d3d11_shader_cache` in the working directory).
- `PLUME_D3D11_DEBUG=1` (plume_d3d11.cpp) — enable the D3D11 debug layer and copy its warnings and errors to stderr after each submission (needs the Windows Graphics Tools feature).
- `PLUME_D3D11_FEATURE_LEVEL=10_0|10_1` (plume_d3d11.cpp) — cap the D3D11 device at a D3D10-class feature level (shaders compile for SM 4.0) to develop and test that path on a modern GPU. Set during `--precompile-d3d11-shaders`, it builds only that level's set.
- `ROGUESQ_UBERSHADER=0` (rt64_application.cpp) — skip the ubershader on D3D12/Vulkan: draws wait for their specialized pipeline (compile indicator shows) and startup warms the combos from `tools/d3d11/shader_combos.txt` (compiled into the exe) plus those seen before (`vulkan_shader_cache/rt64_combos.txt`). Automatic in texture-slot mode. The pipeline cache is saved every 10 s while shaders compile and again once the queue is empty.
- `ROGUESQ_GPU_TEXTURE_DECODE=0` (rt64_raster_shader.h) — skip TextureDecodeCS and sample raw TMEM in the raster shaders (the D3D10 path), to isolate texture-decode problems on a new GPU.
- `ROGUESQ_DUAL_SRC_BLEND=0` (rt64_raster_shader.h) — on Vulkan, use the single-source blending shaders that GPUs without dual source blending (Mali) get, to test that path on any GPU. The log's `[gfx] raster shaders:` line names the path in use.
- `ROGUESQ_CPU_RSP=1` (rt64_rsp_processor.cpp) — transform vertices on the CPU even when the GPU has compute (the D3D10 path), for GPUs slower than their CPU. Always on for Raspberry Pi V3D, whose v3dv driver shatters RSPProcessCS geometry.
- `ROGUESQ_LOG_GPU_WAIT=1` (rt64_state.cpp, rt64_workload_queue.cpp) — once a second, `[gpu-wait]`: how long the DL walk blocked on the native-resolution framebuffer render it submitted, and `[gpu-screen]`: the GPU time of the output-resolution render. With `ROGUESQ_LOG_FRAME_PROFILE`'s walk time it splits a slow frame into GPU wait vs CPU work, and native vs output render.
- `ROGUESQ_LOG_TEX_UPLOADS=1` (rt64_texture_cache.cpp) — one `[tex-upload]` line per new texture-cache entry (frame, hash, size, format). A load whose bytes match an existing entry uploads nothing, so missing uploads mean the game fed RT64 old data.
- `ROGUESQ_SCREENSHOT_EVERY=<s>` (rt64_present_queue.cpp) — save the game's color buffer to `screenshots/shot_NNN.png` every N seconds, at most `ROGUESQ_SCREENSHOT_MAX` (default 20) per run. Works where window grabs can't see Vulkan output (remote Linux machines).
- `ROGUESQ_TEXTURE_SLOTS=1` (rt64_raster_shader.h) — bind each draw's textures to 8 fixed slots instead of the bindless array (no ubershader). Automatic on D3D11 and on Vulkan GPUs with fewer than 8192 sampled images per stage (Raspberry Pi V3D). Ignored on D3D12, whose raster shaders exist only in the bindless form.
- `PLUME_D3D11_DUMP_HLSL=<dir>` (plume_d3d11.cpp) — write each SPIRV-Cross translation to `<dir>/<hash>.hlsl` before it is compiled.

## Interpolation

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_INTERP_RATE` | auto | `<hz>` (10-60) pins the game's logical rate; `strict` restores RT64's all-equal factor rule instead of the majority vote. |
| `ROGUESQ_INTERP_VARIABLE` | on | Time each real frame by its own VI count, so a frame stretched to 3-4 VIs tweens over that long. `0` = fixed-rate scheduler. |
| `ROGUESQ_F5_NODE_ID` | on | Pair objects by scene-node pointer (hooked in `traverseSceneGraphRecursive`). `0` falls back to RT64's auto matcher. |
| `ROGUESQ_F5_NODE_STABLE_ONLY` | off | `1`: a node gets an id only once it existed the previous frame. |
| `ROGUESQ_F5_REGRID_SNAP` / `ROGUESQ_F5_REGRID_COMP` | on / on | Terrain re-center handling. With `REGRID_COMP` the id is kept and the accumulated shift is folded into the vertices (scale learned from the first re-center, rebase every ~32 cells); with it off a re-center bumps the id generation. `REGRID_SNAP=0` disables both. |
| `ROGUESQ_F5_SPRITE_XFORM` | on | Each 0xBD sprite draws under its own transform (node transform moved to the sprite centre) so particles pair individually. |
| `ROGUESQ_F5_FLIPBOOK_BLEND` | on | `0` disables. Effect sprites and camera-facing effect quads crossfade from their previous animation image in `RasterPS`, one animation frame behind. Not on D3D10/D3D11. `ROGUESQ_LOG_FLIPBOOK=1` logs `[flipbook]` tile, blend and swap counts every 300 frames. |
| `ROGUESQ_F5_SPRITE_SCALE_XFORM` | on | With `SPRITE_XFORM`, build the quad at a reference size and put the size in the transform so growth interpolates. |
| `ROGUESQ_F5_SPRITE_FACE_ID` | on | Identify each sprite by the mesh face that emitted it plus its node, with a new generation on gap, flipbook restart or jump. |
| `ROGUESQ_F5_SPRITE_WORLD_MATCH` | on | Track particle sprites across frames in node-local then terrain-root space with velocity prediction. |
| `ROGUESQ_F5_SPRITE_PIXEL_Z` | on | Sprites draw with per-vertex depth so depth follows interpolation. |
| `ROGUESQ_F5_SPRITE_FOGCOLOR` | on | Each 0xBD sprite sets the fog register to its record's colour (w2, white in practice) with alpha = the centre's fog, as the ucode does; the light glints drawn after it blend by fog alpha and otherwise turn the level's fog colour. `0` disables for A/B. |
| `ROGUESQ_LOG_TEXRECT_TALL=<px>` | off | Every F5 texrect at least this tall and 16 px wide: screen rect, S/T start and step, cycle type, colour image, scissor, texture source and width, load-tile and render-tile coordinates, prim alpha, blender, filter and combiner. Menu backgrounds are 64x32 tiles (`30` isolates them). |
| `ROGUESQ_LOG_VI_CHANGES` | off | The VI registers as presented (after the menu present fix) whenever any of them changes. |
| `ROGUESQ_FB_COPY_GPU` | on | `0` makes textures read from a known framebuffer come from RDRAM instead of RT64's GPU render-target copy, to A/B framebuffer-as-texture alignment. |
| `ROGUESQ_LOG_FOG_DRAWS` | off | Each distinct draw state whose blender reads the fog colour, once (and at 1000 hits): otherMode, combiner, geometry mode, prim and fog colours, fog mul/offset. |
| `ROGUESQ_F5_PRIM_FLATTEN` / `ROGUESQ_F5_PRIM_FLATTEN_VTX` | on / on | zSource=PRIM faces are moved onto the primDepth plane and drawn with per-vertex depth (sky pins >= 0x7F00 stay PRIM); under an id'd node they get their own id with vertex interpolation. |
| `ROGUESQ_F5_BAKED_VTX_INTERP` | on | Faces under a fixed non-node matrix with no id (searchlights, glows baked in camera space) get an id and vertex interpolation. |
| `ROGUESQ_F5_ORIENTED_FACE_ID` | on | Camera-facing quads built by the game's `buildOrientedFaceGeometry` (explosion and lava fire, glints) take an interpolation id from the face record they were built from (hook at 0x80012F14), so they pair through camera turns. `=0` leaves them to the position tracker of `ROGUESQ_F5_BAKED_VTX_INTERP`. |
| `ROGUESQ_F5_REBASE_INTERP` | on | When the terrain root's folded regrid shift drops back to 0 (every 16 cells), its interpolation id is kept and RT64 moves the previous frame's transform by the dropped shift before blending. `0` bumps the id instead (the terrain snapped ahead and back for a frame). A/B only. |
| `ROGUESQ_F5_CABLE_IDS` | on | Tow cable segments get interpolation ids by position from the ship end (prefix `0x1`, new generation on a gap, a re-fire or a falling segment count), so the segment at the ship tweens with it and no segment loses its pair when the cable pays out; fed by a hook at `addNpcToVisibilityBucket` entry, so it also covers the long-tow-cable mod. `=0` disables. |
| `ROGUESQ_F5_XHAIR_QUAD` | on | The crosshair rings (texrects matched to the HUD struct's ring elements) draw as camera-space quads with interpolation ids `0x80000000`/`0x80000001` (and `0x80000002` for the Y-wing bomb sight), so they move at the display rate instead of the game's 30 fps. `=0` draws the texrects. |
| `ROGUESQ_F5_CREDITS_QUAD` | on | While the end credits run, their intensity-texture glyph texrects draw as camera-space quads with ids `0x81xxxxxx`, each paired with the previous frame's glyph of the same texture and x, so the scroll interpolates; each glyph is smoothed off the game's half-pixel grid by up to a pixel. `=0` draws the texrects. |
| `ROGUESQ_INTERP_AUTO_MAX_SCREEN` | 0.2 | Auto-matched transforms further apart than this (NDC) are not paired. `0` disables. |
| `ROGUESQ_INTERP_ID_MAXJUMP` | 0 (off) | Skip id-matched pairs that moved more than frac x camera distance in one frame. |
| `ROGUESQ_INTERP_TELEPORT` | 1 | An id-matched pair that lands farther from its predicted position (last frame's motion) than both that motion and a quarter of its camera distance is drawn without blending: a recycled scene node (Taloraan's cloud wisps wrapping around the camera) otherwise swept across the screen for an in-between frame. Counted in `[pair]`'s `jumpRej`. `0` turns it off. |

Probes: `ROGUESQ_LOG_INTERP_PAIR` — per-frame `[pair]`, `[jumprej]`, `[facesprite]`, `[flatten]` stats.

## RDP state and textures

Probes (`lib/rt64/src/gbi/rt64_gbi_f5_rdpstate.cpp` unless noted):
- `ROGUESQ_LOG_CI4_TMEM` + `ROGUESQ_CI4_TMEM_SRC` (default 0x555490) — TMEM-state trace for one CI4 source.
- `ROGUESQ_LOG_OTHERMODE` — raw otherMode writes and the decoded texture filter.
- `ROGUESQ_LOG_FILL` — clear color, rect and target.
- `ROGUESQ_LOG_CIMG` — texrect counts per color image.
- `ROGUESQ_LOG_FACE_UV` (f3dfactor5) — per-face texture, UVs and matrix loads.
- `ROGUESQ_REINT_DIAG` (rt64_state.cpp) — CI reinterpretation cache hits and misses.

## Display lists, walks and desyncs

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_DUMP_FRAME_DL=N` | off | Debug builds only (a no-op in Release). Counts graphics tasks from launch and prints the opcode streams of tasks N..N+15 to stderr: per-command detail for N and N+1, texrect count and bounding box for all. `src/game/hook_helpers.cpp`. |
| `ROGUESQ_DUMP_TEXTURES` | off | With `DUMP_FRAME_DL`: writes 0x2000 bytes of each SETTIMG source in the detailed tasks to `dumps/tex/<addr>_fmt<f>_siz<s>.bin`. Debug only. |
| `ROGUESQ_LOG_DL_HEALTH` | off | Every 10 s: `[dl-health] consume=… texrect=N followupOp=N cimgReject hi= low= past= width= window= ops: OP:count…`. Counts texrect follow-up words whose top byte is a nonzero opcode, and garbage color-image rejects (the walk-desync signal). |
| `ROGUESQ_DESYNC_TRACE` | off | Keep a ring of the last 96 walked opcodes (`rt64_interpreter.cpp`) to dump at a desync. |
| (settings) `rayTracing` in `roguesq_video.json` | off | `{ "lights", "shadows", "softShadows", "fogShafts" }` (soft on by default): the player's saved switches for the four features below, also on the RAY TRACING page (DISPLAY SETTINGS, `mods/display-settings`). Each env var in this table that names one of them (`ROGUESQ_RT_LIGHTS`, `ROGUESQ_RT_SHADOWS`, `ROGUESQ_RT_SHADOWS_SOFT`, `ROGUESQ_RT_FOG_SHAFTS`) pins that switch for the run and is never written back to the file. `rayTracing.lightLimits` sets the light slots each category takes first (`engines` 12, `pickups` 4, `effects` 10, `models` 6, `level` 4, `torpedoes` 2, `lasers` 4; 0-64, the table under Light priorities in [modding.md](../guides/modding.md)) and `lasersMax` (8), the most laser bolt lights at once, which `ROGUESQ_RT_LIGHTS_PROJECTILE_MAX` pins. |
| `ROGUESQ_RT_LIGHTS` | off | `1`: dynamic point lights from laser bolts and bright `0xBD` sprites, drawn as a full-screen pass right after the main perspective view (the perspective projection with the most draws), before HUD and rects. Tints the prelit colour (`dst * (1 + light)`). Skipped on `State::fullSync` readback renders; on MSAA targets the RT passes read sample 0 of depth (`RS64DepthResolvePS`) and the resolved colour. rt64 `RS64LightsPS`, `hle/rt64_rs64_lights.h`. |
| (file) `roguesq_lights.json` in enabled mods, then next to the exe | built-in presets | Placed point lights, read when the game starts (a later file overrides a same-named preset: the built-in presets first, other mods in MODS-list order, the exe's copy last): RT64's light preset library. The built-in presets (`src/video/default_lights.json`, compiled into the exe; a leftover `mods/model-lights` from an older install is ignored) hold the engine exhaust, laser bolt, proton torpedo and upgrade pickup lights; the copy next to the exe is the editing copy, edited in the F1 inspector's Lights tab (spheres and a translate gizmo drawn over the game; New and Move to view put a light in front of the camera; Save library writes the file). Each enabled preset's enabled lights join the `ROGUESQ_RT_LIGHTS` pass when its `level` matches `gCurrentLevel` (`-1` outside missions, `-2` or absent everywhere, `-3` the mission-select briefing room, `-4` the craft-select hangar, both also covered by `-1`; New preset takes the current one; the built-in presets hold the briefing room's hologram and table-ring lights); in a level the position is map space (512 per terrain cell, y down), elsewhere camera space. A preset with a `mesh` (`\|`-separated mesh-registry keys or their prefixes at a `#`/`.` boundary, e.g. `red_laser` or `xwing#s0.p1\|wmxwng#s0.p1`; the tab's picker lists the keys drawn this frame; `pl_crafts/rmobil`'s object, also named `vwing`, keys as `rmobil`) is instead in that part's model space and lights every instance as it is drawn, radius and shadow offset in model units (camera units with `cameraUnits`, for models drawn at varying scales). A preset with a `sprite` (`\|`-separated `spr:<texture name>` keys: the game's texture record (0x80128F08) whose texels the sprite's last load block read, e.g. `spr:explo_tex0`) replaces that sprite's automatic light with its lights at the sprite (radius x the sprite's camera size, brightness x its PRIM alpha); `ROGUESQ_LOG_RT_LIGHTS` prints each new key (`[rt-lights] sprite`). Uses diffuse colour, attenuation radius and exponent, shadow offset, the spot cone (`direction`, `spotMaxCosine` / `spotFalloffCosine` as RT64 defines them: negative cosines, lit where dot(surface to light, direction) is at most the max cosine; 1 = none) and `flickerIntensity` (0-1, a smooth random dimming at 12 steps a second, one sequence per light); specular colour, point radius and group bits are ignored. |
| `ROGUESQ_RT_LIGHTS_DEBUG` | 0 | `1`: reconstructed view distance as a grey ramp (range `ROGUESQ_RT_LIGHTS_DEBUG_RANGE`, default 4000); `2`: magenta where any light reaches; `3`: green where the nearest light reaching a pixel is visible, red where geometry blocks it (needs ray query). |
| `ROGUESQ_RT_LIGHTS_SHADOWS` / `_SHADOW_END` | 1 / 0.1 | Ray-traced shadows for the point lights on devices with ray query (the 4 nearest in-range lights per pixel; others unshadowed), independent of `ROGUESQ_RT_SHADOWS`; the ray stops `_SHADOW_END` x radius short of the light so a light inside the ground still lights it. `0` = Phase 1 unshadowed lights. |
| `ROGUESQ_RT_FOG_SHAFTS` / `_STEPS` / `_STRENGTH` / `_DEBUG` | off / 12 / 0.35 / 0 | `1`: sun light shafts in the game's fog (needs ray query; independent of `ROGUESQ_RT_SHADOWS`). Marches `_STEPS` (4-32) samples camera to receiver, one sun ray each against the shadow scene, and subtracts `_STRENGTH` x fog colour x the fog the sun doesn't reach (the game's fog already assumes lit air, so lit fog stays as drawn), using the main view's own fog range. Strongest on level 2. `_DEBUG=1`: fog-weighted sun visibility as grey (white = lit fog, black = shadowed, no fog, or sky: the game never fogs the sky, so it gets no in-scatter). rt64 `RS64FogShaftsPS`. |
| `ROGUESQ_RT_HAZE_STRENGTH` | 1 | Scale on the `haze` of level light presets (levels 2, 6 and 10 built in), drawn with `ROGUESQ_RT_FOG_SHAFTS`: half the `_STEPS` over the first `range` game units (the sky takes the full range) add sun-coloured light where the sun reaches, brightest toward the sun. Traced at half resolution, then added by a depth-aware upsample. `0` turns it off. rt64 `RS64HazeShaftsPS` / `RS64HazeUpsamplePS` (`RS64_HAZE` / `RS64_HAZE_UPSAMPLE`). |
| `ROGUESQ_RT_LIGHTS_GAIN` / `_WRAP` / `_SPRITE_RADIUS` / `_SPRITE_RADIUS_MAX` | 1.0 / 0.3 / 3 / 1200 | Light strength, wrap lighting for faceted normals, sprite light radius as a multiple of sprite size and its cap. |
| `ROGUESQ_RT_LIGHTS_SPEC` / `_SPEC_POWER` | 0.5 / 32 | Specular highlight strength of the RT lights (0 = off) and its exponent (higher = tighter). |
| `ROGUESQ_RT_LIGHTS_PROJECTILE_MAX` | 8 | Laser bolt lights (meshes `red_laser`, `green_laser`, `ion_laser`) only take the slots every other light leaves, at most this many, nearest first. `ROGUESQ_LOG_RT_LIGHTS` shows `lasers <chosen> of <candidates>` on the `chosen` line. |
| `ROGUESQ_RT_LIGHTS_CUT_FADE` | 1 | With more lights than the pass's 32 slots, the chosen ones fade out as they near the first one left out, so lights swapping across the cut don't pop (flicker). `0` = hard cut. |
| `ROGUESQ_RT_LIGHTS_SPRITE_EMIT_REF` | 0.12 | Sprite lights (preset and automatic) scale with the drawn frame's brightness (colour luminance x mask coverage, read from TMEM): full at this value and above. Explosions draw every frame at white PRIM, so without it their light holds full strength through the burnt-out half of the flipbook. `0` = full strength on every frame. |
| `ROGUESQ_RT_SHADOWS` | off | `1`: ray-traced hard sun shadows (inline RayQuery, `RS64ShadowsPS`, ps_6_5) multiplied over the main perspective view before the lights pass. Sun = the level's directional light record (0x80136E20) mirrored above the horizon. Casters = that view's opaque depth-writing draws (one BLAS per frame, laser bolts excluded) plus the level's static HMP heightfield (one BLAS per map, instanced through the terrain transform); the drawn terrain is excluded while the heightfield is active. Needs `rayQuery` (D3D12 Tier 1.1 + SM 6.5, or Vulkan `VK_KHR_ray_query`); not built on Apple. |
| `ROGUESQ_RT_SUN_MIN_ELEVATION` | 25 | Lowest elevation (degrees, 0-89) of the level sun the traced passes use; a lower sun is lifted to it. A near-horizon sun (Calamari, about 8 degrees) threw long shadows from small bumps and the terrain terminator blackened gentle slopes. Menu and hangar suns are unaffected. |
| `ROGUESQ_RT_MENU_IMAGE_GAIN` | 2.0 | The level-select preview image (RGBA16 texrects fading in over the hologram) lights the briefing room: a light at the hologram (camera space 0,22,11068, reach 20000, falloff 1) in the image's average colour, scaled by how much of it is showing, from the previous frame's texels. `0` = off. The room's light strips (mesh `lights`) are emissive surfaces for GI and reflections (`ROGUESQ_RT_GI_EMISSIVE`). |
| `ROGUESQ_RT_TEMPORAL` | 0.2 | Temporal accumulation of the traced AO and indirect light (GI + reflection colour) with soft shadows on: each pixel blends this weight of the new frame into its history, reprojected through the camera motion since the previous frame. Factor 5 has no camera matrix, so the motion is voted over the main view's objects by matrix id (a moving ship is outvoted); a frame with no clear vote or a pixel whose surface changed (distance off by 3%) starts fresh. Shadows stay per frame. `0` or `1` = off. `ROGUESQ_LOG_RT_LIGHTS` adds `[rt-temporal]` (objects, matches, history). rt64 `RS64ShadowTemporalPS`. |
| `ROGUESQ_RT_HALF_RES` | 1 | Traces the soft shadow, AO, GI and water reflection pass at half width and height and upsamples by depth, about a quarter of the rays. Not in the hangar, where it bands. `0` traces at full resolution. Needs `ROGUESQ_RT_TEMPORAL` on. rt64 `RS64ShadowsPS`, `RS64ShadowTemporalPS`. |
| `ROGUESQ_RT_INTERP_REUSE` | 1 | Interpolated in-between frames skip the soft shadow trace and reproject the last real frame's shadow, AO, GI and reflection mask through the camera motion (a pixel with no matching surface takes the nearest history texel). Moving objects' shadows hold for those frames. `0` traces every displayed frame, as an interpolated attract demo always does. Needs `ROGUESQ_RT_TEMPORAL` on. rt64 `RS64ShadowTemporalPS`. |
| `ROGUESQ_RT_LIGHTS_HALF` | 1 | Shades the point lights at half width and height (one pixel of each 2x2, distance code in alpha) and adds them to the frame through a depth-aware upsample. The debug views stay full resolution. `0` shades every pixel. rt64 `RS64LightsPS`, `RS64LightsUpsamplePS`. |
| `ROGUESQ_RT_HANGAR_SUN` / `ROGUESQ_RT_HANGAR_FLOOR_COS` | 0.3,0.85,0.45 / 0.995 | Craft-select hangar (no game light there): camera-space key light `x,y,z` in the level-light convention (stable while the camera orbits), and the floor mask: receivers whose normal is within acos(value) of the world up (taken from the main view's largest draw, the ship) keep the game's painted floor shadow, so the ray-traced shadow only self-shadows the ship. `0` disables the mask. Also applies to the "Available craft" step (same overlay screen value). |
| `ROGUESQ_RT_MENU_SUN` | 0.3,0.85,0.45 | Authored key light for the mission-select briefing room (no game light there), as a level-light direction `x,y,z`; used by the sun shadows when no mission scene is active and the menu overlay shows mission select. |
| `ROGUESQ_RT_SHADOWS_DEBUG` | 0 | In game, F9 / Shift+F9 step through these and the `ROGUESQ_RT_LIGHTS_DEBUG` views live, with the view named in a bottom-right notice. `1`: the shadow mask itself (white lit, black shadowed, grey back-facing, blue sky); `2`: same, plus red where the hit is closer than 2% of the view distance (surface self-hits); `3`: same, plus yellow where the shadow is cast by an alpha-tested cutout; `4`: every shadowed pixel coloured by its caster (red drawn geometry, yellow cutout, green static terrain, darker green the nearer the hit as a fraction of view distance); `5`: the soft (blurred) shadow as grey; `6`: blurred AO (white open, dark occluded); `7`: blurred indirect light (GI + reflection rgb); `8`: reflection luminance; `9`: the reflection ray's raw hit colour; `10`: the reflection ray's hit instance (red drawn, green terrain, blue cutout, white emissive, grey history). Modes 1-4 show the hard single-ray result. |
| `ROGUESQ_RT_AO` / `_AO_RAYS` / `_AO_RANGE` / `_AO_BLUR` / `_AO_STRENGTH` | off / 2 / 0.04 / 4 / 0.5 | Ray-traced ambient occlusion in the soft shadow pass (runs without sun shadows too): `_RAYS` cosine-hemisphere rays (1-8) up to `_RANGE` x view distance, weighted by nearness, blurred at least `_BLUR` px, darkening by up to `_STRENGTH`. Settings key `rayTracing.ambientOcclusion`. |
| `ROGUESQ_RT_GI` / `_GI_RAYS` / `_GI_RANGE` / `_GI_BLUR` / `_GI_STRENGTH` / `_GI_EMISSIVE` | off / 1 / 0.25 / 8 / 0.3 / 1.0 | One-bounce sun GI: `_RAYS` (1-4) closest-hit rays up to `_RANGE` x view distance; a sunlit hit adds its per-draw average colour (vertex x texture x prim) x sun colour, an emissive hit (glow cards, lit panels) adds its colour x `_EMISSIVE`; scaled by `_STRENGTH`, blurred at least `_BLUR` px. The bounce multiplies the already lit frame, so at the old 1.5 snow beside snow walls (the boot intro) blew out to white and trailed as the camera moved. Settings key `rayTracing.globalIllumination`. |
| `ROGUESQ_RT_REFLECTIONS` / `_REFL_ROUGHNESS` / `_REFL_RANGE` / `_REFL_STRENGTH` | off / 20 / 0.1 / 3 | Craft-select hangar deck only (water on whole-map terrain levels always gets a near-mirror reflection ray whenever the soft trace pass runs, constants in `RS64ShadowsPS`): one rough reflection ray per pixel (cone `_ROUGHNESS` degrees), Schlick-weighted (F0 0.04) x `_STRENGTH`; ordinary hits fade out by their height above the deck (`_RANGE` x view distance), emissive hits keep full weight, the deck's own floor draws (normal along the deck's up) are skipped, and anything within 1% of the view distance above the deck is ignored (decals). Rides the shadow blur, so it reads as a faint matte sheen, not a mirror. Settings key `rayTracing.reflections`. |
| `ROGUESQ_RT_REFL_SKY` | 1 | Strength of the sky in water reflections: a water ray that hits nothing reflects the sky as this frame draws it in that direction (the nearest screen edge when it points off screen), haze included, instead of leaving the water as drawn (the dome is not traced). No drawn sky there (space, or geometry in the way) = no sky term. `0` = off. Reflected hits on screen likewise take their drawn pixel, so they carry the game's lighting and fog; hits off screen or hidden fall back to their hit colour, fogged. |
| `ROGUESQ_RT_REFL_WATER_BLUR` | 3 | Blur radius (pixels at native resolution) of water reflections, which trace one jittered ray per pixel and speckle at reflection edges without it. The blur never mixes water with the ground next to it. `0` = off. |
| `ROGUESQ_RT_REFL_MIRROR` | 0 | Strength (0-1) of the horizon mirror on water, off by default: after the view's last 3D draw, each water pixel looks up its view direction mirrored about the water on screen (as a far observer would see it) and shows what was drawn there after the traced pass (effect sprites, craft in a later projection) by the water's Fresnel weight. The traced reflection cannot show those when their true mirror image lies below the screen (an explosion near the camera's height). `0` = off. |
| `ROGUESQ_RT_WATER_SHADOW` | 0.5 | Strength of cast shadows on water, 0-1 (1 = as on ground): what the water reflects stays lit in a shadow, so a full-strength shadow looked pasted onto the sea next to the lit hill casting it. |
| `ROGUESQ_RT_WATER_RIPPLE` | 1 | Slope strength of the water's wind ripples, 0-4: six travelling waves in map space (`RS64WaterRipple.hlsli`) tilt the water normal for the terrain pass's view tint and sun glint and for the RT water reflections, fading out where a wave gets too fine for the pixel. `0` = flat water. |
| `ROGUESQ_DUMP_MESH_VERTS` | unset | `=<mesh name prefix>`: writes that mesh's unique (part, model-space position, colour) vertices once to `dumps/mesh-verts-<prefix>.txt` (relative to the exe). For locating parts such as engine nozzles (glow cards are flat parts at the rear). |
| `ROGUESQ_LOG_RT_TIMING` | off | `[rt-timing]` every 120 workloads: average GPU ms per workload of the RS64 scene build (BLAS/TLAS), sun shadows (with the soft path split into trace, temporal and blur), fog shafts and point lights, from timestamp queries around each pass. |
| `ROGUESQ_RENDERDOC` / `_OUT` / `_LEAD` / `_FRAMES` | unset / RenderDoc default / 2 / 3 | Windows: `=<path to renderdoc.dll>` loads RenderDoc's in-app API at startup (before the GPU device), with captures written to the `_OUT` path prefix; Print Screen captures a frame (F12 stays the minidump key). During a replay with `ROGUESQ_LS_PAUSE_AT`, each pause frame is captured from `_LEAD` frames before it over `_FRAMES` presents: a held game sends no new display lists, so a capture taken during the pause would hold only a re-present. `tools/debug/recordings/capture-frames.ps1 -RenderDoc` sets all of this (prefers the local 1.47 build the renderdoc MCP uses) and lists the `.rdc` files under `dumps/capture/<tag>/rdc/`. |
| `ROGUESQ_RT_SHADOWS_HISTORY` / `_HISTORY_INTERVAL` / `_HISTORY_SKIP` | 2 / 8 / 0 | Off-screen sun casters: every `_INTERVAL` frames on a terrain level the frame's caster BLAS is kept (up to `_HISTORY` slots, 0-4, 0 = off) and re-placed each frame through the terrain transform. Flying craft (player, wingmen incl. their `wm*wng` models, enemy fighters; `rs64lights::movingCraft`) have their own BLAS (instance 8) and never enter a slot (a stale copy would trail), so a platform passed under keeps its shadow. Sun rays test history only after leaving the current view frustum (inside, everything is drawn now) and skip a `_SKIP`-radius sphere around each slot's camera (0 = none). Debug 4: magenta. `ROGUESQ_LOG_RT_LIGHTS=1` logs the slot mask and camera offsets. |
| `ROGUESQ_RT_SHADOWS_CULL_MARGIN` | 1.6 | While sun shadows are on, the game's render-side object view tests (`addNpcToVisibilityBucket`, `selectMeshLodAndSubmitForRender`) test a field of view this many times wider (1-4), so craft just off screen are drawn (clipped) and cast this frame's shadow instead of vanishing. Objects drawn this way also count as visible to the game's own logic, so gameplay changes: the Mos Eisley replay with shadows on diverges from one with them off at frame 184 (an objective count and a mission stat change). With this at 1 and the two below off, shadows on replays identically. |
| `ROGUESQ_RT_SHADOWS_KEEP_DIST` | 4096 | While sun shadows are on, the same render-side view tests also pass any object within this many game units of the camera (past its radius) in any direction, so things behind or beside the player keep casting, when the line from the object away from the sun enters the view. Kept objects behind the camera pick their LOD by distance. Like the margin above, it changes gameplay (more objects count as visible). `0` = off. |
| `ROGUESQ_RT_SHADOWS_OFFSCREEN` | 1 | While sun shadows are on, triangles the RSP clipper drops as wholly outside the view (behind the camera, more than 2x off to a side) are kept in a cast-only list (never drawn; opaque ones in the main view join the shadow casters). Not in the boot logo sequence (level 19), which stages its next logo out of view. `0` drops them as before (and the keep distance then has nothing to cast). |
| `ROGUESQ_RT_SHADOWS_TERRAIN_NORMAL_WINDOW` | 0.05 | Depth window (fraction of view distance, 0-0.5) in which the camera ray must find static terrain for a pixel to take the smooth terrain normal. Wider catches far geomorphed tiles but lets objects in front of terrain (ships, edges) pick up the terrain normal; 0.03 missed slopes beside the camera on Hoth, which kept their baked shading inside the terrain shadow as a pale patch. |
| `ROGUESQ_RT_LIGHTS_SPRITE_SHADOW_START` | 1.0 | Explosion (0xBD sprite) lights ignore occluders within this many sprite sizes of the light, so wreckage inside the fireball does not block its glow; the larger of this and `_SHADOW_END` x radius wins. `0` = radius fraction only. |
| `ROGUESQ_RT_SHADOWS_TERRAIN_NORMALS` / `ROGUESQ_RT_SHADOWS_TERMINATOR` | 1 / 1 | Static-terrain receivers take welded smooth heightfield normals (found by a camera ray against the terrain BLAS within 5% of the pixel's depth) instead of the per-facet depth-derivative normal, which made canyon walls a lit/shadowed patchwork. `_TERMINATOR` also shadows terrain turned away from the sun (debug 1: dark blue) with a smooth edge, so an away-facing slope is never brighter than the shadow at its foot. It fades in between `_TERMINATOR_FLAT_LO` and `_TERMINATOR_FLAT_HI` (0.3 / 0.9, the slope's \|normal . up\|): on cliffs the heightfield's normals swing column by column and drew saw-tooth spikes, so cliffs keep the baked shading. A narrow band (0.80 / 0.92) darkened only the strip where a hill's away side flattens out, a dark arc across the slope (Battle of Calamari's sand hills). |
| `ROGUESQ_RT_SHADOWS_MODEL_TERMINATOR` | 1 | With the terrain normals on, model faces (ships, buildings) turned away from the sun darken like a cast shadow, reaching full strength 0.15 past side-on. Their baked shading follows a fixed light rather than the level sun, so before this a shadow cast on a ship was darker than the ship's own dark side. |
| `ROGUESQ_RT_SHADOWS_SOFT` / `_SOFT_RAYS` / `_SUN_ANGLE` / `_SOFT_BLUR` | 1 / 4 / 4.0 / 24 | Soft sun shadows: `_SOFT_RAYS` (1-16) rays per pixel over a sun disk of `_SUN_ANGLE` degrees angular radius, rotated per pixel by fixed noise, into an RGBA16F mask (shadow, penumbra radius from the mean blocker distance, view distance for the blur); a two-pass depth-aware blur (max `_SOFT_BLUR` native pixels) then darkens the colour target. Sharp at contact, softer the farther the occluder. `0` = the single hard ray. |
| `ROGUESQ_RT_SHADOWS_TERRAIN` / `_TERRAIN_SUB` / `_TERRAIN_TMIN` | 1 / 2 / 0 | Terrain casters from the static HMP heightfield (`0`: the drawn terrain, which pops and jitters as tiles geomorph); subdivision per HMP cell, matching `ROGUESQ_F5_TERRAIN_SUB` so near terrain coincides with its caster; terrain-ray start as a fraction of view distance (default 0: back-face culling already stops a receiver below the static surface from seeing its underside, and a distance-scaled start made terrain shadows shift with the camera). `ROGUESQ_LOG_RT_LIGHTS` adds `[rt-terrain]` map, origin, BLAS and tile-check lines. |
| `ROGUESQ_RT_SHADOWS_CUTOUT` | 1 | Alpha-tested ("cutout") draws (alpha compare / coverage x alpha: troopers, civilians, dewback, vaporator detail, debris, a few ship faces) cast ray-traced shadows with their texture silhouette in the sun, point-light and fog-shaft passes: a non-opaque BLAS (TLAS mask 0x04) hit-tested against texel-0 alpha at mip 0 (with the draw's own filter, as the raster samples it) vs the draw's blend-alpha threshold (0.5 for dither and coverage x alpha). Light-source glow cards (`i_ltsrc_hi`, `i_lnd_hi`) never cast. `0` = no cutout casters. rt64 `RS64Trace.hlsli`; `ROGUESQ_LOG_RT_LIGHTS` adds `cutouts=`/`cutoutTris=` to `[rt-shadows] casters:`. |
| `ROGUESQ_RT_SHADOWS_STRENGTH` / `_TMIN` / `_TMAX` / `_BIAS` | 0.45 / 2 / 30000 / 0.002 | Shadow darkening, ray start and end distance (camera units), normal offset as a fraction of view distance. |
| `ROGUESQ_RT_LIGHTS_MIN_REACH` | 0.01 | A light whose radius is under this fraction of its distance from the camera is dropped before the 32 slots are chosen (a distant ship's exhaust lights only a few pixels). `0` = keep all. |
| `ROGUESQ_RT_SHADOWS_HANGAR_RANGE` | 500 | In the craft-select hangar, sun shadow rays end this far out (game units), so the ship is shaded by its own parts and not by the hangar's back walls. Reflections keep `_TMAX`. |
| `ROGUESQ_LOG_RT_LIGHTS` | off | `[rt-lights]` every 300 tasks: sprite/laser candidate counts; per main-view framebuffer: projection types, split/fill state, transform vector sizes; every 90 fills: the chosen lights (position, radius, intensity). |
| `ROGUESQ_LOG_MESH_ID` | off | Every 300 tasks, `[mesh-id]` face counts by source: inside a model's precompiled per-mesh DL (HOB meshdef1 `+0x3C`/`+0x40`, from the name table at 0x801394B0), terrain `0x05` tiles, sprites, or inline; inline faces by scene-node mesh, unresolved node:drawable pairs, terrain height-pointer stability per tile position, and render class per face source (opaque / cutout / XLU / no Z update, from othermode L) with cutout faces by mesh. Logs each mesh's first draw. Level geometry outside the name table shows as unresolved. f3dfactor5. |
| `ROGUESQ_LOG_HEURISTICS` | off | Every 256 VIs, `[heur]` firing counts for render heuristics under retirement review: op `0x0A` seen, B4 filler-guard pops, attribution de-flicker skips. |

Probes:
- `ROGUESQ_DUMP_ON_BUDGET=<path>` (f3dfactor5) — RDRAM snapshot at the first per-task budget trip.
- `ROGUESQ_F5_LINK_PROBE` (f3dfactor5) — forward-valid links with a back-link mismatch.
- `ROGUESQ_DROP_PROBE` (f3dfactor5) — dropped or no-op'd commands, deduped by opcode.
- `ROGUESQ_F5_CULL_LOG` (f3dfactor5) — sampled `[f5-cull]` distances for `F5_CULL_DIST`.
- `ROGUESQ_CHECK_CHUNKLIST` (upstream_compat.cpp) — walk the DL chunk free list at each SP task; dumps RDRAM on the first bad node.
- `ROGUESQ_DUMP_UCODE=<path>` (render_diag.cpp) — one-shot IMEM + DMEM dump.
- `ROGUESQ_DUMP_PARSE_SNAPSHOT_ON_ITER=<n>` + `ROGUESQ_DUMP_PARSE_SNAPSHOT_COUNT` (1) + `ROGUESQ_DUMP_PARSE_SNAPSHOT_PATH` (ultramodern events.cpp) — dump the exact RDRAM snapshot a parse walked.

## Plume / GPU device

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_VK_QUEUE_PRIORITY` | `high` on Android, none elsewhere | Vulkan global queue priority: `low` / `medium` / `high` / `realtime`. |
| `ROGUESQ_NO_DEVICE_LOST_RECOVERY` | off | `1` disables rebuilding RT64 after a lost device (the first rebuild waits 1 s, later ones back off 1 s doubling to 16 s). |
| `ROGUESQ_NO_ACQUIRE_BARRIER_FIX` | off | A/B: drop the swapchain acquire-barrier stage fix in plume Vulkan. |
| `ROGUESQ_UMA_UPLOADS` | on | `0` A/B: on shared-memory GPUs (Raspberry Pi, integrated, Apple Silicon), stage RT64's per-frame buffer uploads and copy them again instead of writing the GPU buffers directly. |
| `ROGUESQ_D3D12_DEBUG` / `ROGUESQ_D3D12_GPUVAL` | off | Enable the D3D12 debug layer / plus GPU-based validation (presence only). Heavy CPU cost. |

Probes: `ROGUESQ_GPU_BALLAST_MB=<n>` (rt64_application.cpp) — hold n MB of VRAM for the device's lifetime, to test what a smaller or busier card leaves the game (pair with `ROGUESQ_LOG_GPU_MEM`); `ROGUESQ_TEST_LOST_SIGNAL_AT_SUBMIT=<n>` (plume_d3d12.cpp) — the n-th fenced submit never sets its event, to test that the wait still ends (`[plume] a finished submit's event never arrived`); `ROGUESQ_TEST_DEVICE_LOST_AT_SUBMIT=<n>` (plume_vulkan.cpp, plume_d3d12.cpp) — report device lost on the n-th submit once (D3D12 removes the device for real); `ROGUESQ_LOG_SWAPCHAIN` (plume_vulkan.cpp, rt64_present_queue.cpp) — acquire/present results, swapchain recreation, suspend/resume; `ROGUESQ_DESC_DIAG` (plume_d3d12.cpp, rt64_framebuffer_renderer.cpp) — descriptor-set counts; `ROGUESQ_DIAG_CAP` (rt64_diag_bounds.h) — capacity of bounded diagnostic sets and maps (5000).

A lost Vulkan device prints the driver's `VK_EXT_device_fault` report under the `VK_ERROR_DEVICE_LOST` line: `[plume] device fault:` and one `address <type> 0x…` line per fault address (`read-invalid` / `write-invalid` is a shader reading or writing memory it doesn't own, `ip-fault` the faulting shader instruction). Windows logs the matching driver reset as System events `nvlddmkm` 153 and `Display` 4101. To find which shader and buffer, install the [Vulkan SDK](https://vulkan.lunarg.com/sdk/home) (only its core component is needed) and run with the Khronos validation layer's GPU-assisted validation on (Vulkan Configurator), which reports out-of-bounds reads whether or not they crash.

## Audio

Probes (`src/audio/audio.cpp` unless noted):
- `ROGUESQ_AUDIO_ASYNC` (ultramodern events.cpp) — run the MusyX synth without blocking the frame.
- `ROGUESQ_LOG_AUDIO_OUT` (also librecomp ai.cpp) — PCM flow into the output device, silence vs content, production rate, AI buffer addresses.

## Input and menus

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_THROTTLE` | unset | Headless tests: force the throttle lever position (`0` back / slowest, `1` forward / fastest) as if a throttle were bound. |
Keyboard, mouse and gamepad bindings load from `roguesq_input.json` next to the exe (written with defaults on first run); rebind in-game under OPTIONS > CONTROLLER SETTINGS (the `controls-menu` mod) or with F1 then F6. Mouse-steering capture is automatic while the window is focused.

## RDRAM dump triggers

One-shot dumps in MIPS byte order (same layout as a PJ64 dump) for `tools/debug/validate/rdram_golden_diff.py`, from `src/video/render_diag.cpp`. First match wins.

| Env var | Effect |
| --- | --- |
| `ROGUESQ_DUMP_RDRAM_ON_STATE=<id>[,<id>...]` | Dump `dumps/rdram_state_<id>.bin` the first present each listed game state becomes current, all in one run. Feeds `tools/debug/validate/state_diff.ps1`. |
| `ROGUESQ_DUMP_RDRAM_STATE_SETTLE` | Presents a state must stay current before its dump fires (default 0). |
| `ROGUESQ_DUMP_RDRAM_AT_VI=<n>` | At present n. |
| `ROGUESQ_DUMP_RDRAM_ON_CINE_ITER=<n>[,<n>...]` | At cinematic loop iterations; one file per entry. |
| `ROGUESQ_DUMP_RDRAM_ON_CINE_STALL=<ms>` | When the cinematic frame counter (0x8013889C) has not moved for that long. |
| `ROGUESQ_DUMP_RDRAM_ON_SCENE=<id>[,settle]` | When `g_current_scene` has held `id` for `settle` presents (60). |
| `ROGUESQ_DUMP_RDRAM_ON_SCREEN=<n\|menu>[,settle]` | When screenState == n, or the menu overlay after the cinematic. |
| `ROGUESQ_DUMP_RDRAM_PATH` | Output path (default `dumps/rdram_<tag>.bin`); also used by `CHECK_CHUNKLIST`. |

## Logs

| Env var | Default | Tags | When to enable |
| --- | --- | --- | --- |
| `ROGUESQ_LOG_HEARTBEAT` | on in Debug, off in Release | `[vi] update_screen #N ...`, `[hle send_dl #N] ...`, `[musyx-run #N] ...` | Periodic health lines (first few, then every 64th). In `[musyx-run]`, `late-blocks` counts ring blocks that played before they were mixed, and `ring-min` is the fewest mixed blocks waiting since the last line. `tools/debug/run-stability.ps1` sets it, since its outcome classifier reads them. |
| `ROGUESQ_LOG_VI` | off | `[osViSetMode #N ...]`, `[osViSwapBuffer #N fb=...]`, `[osViSetXScale/YScale]`, `[osViBlack]` | The game's VI mode and swap calls as they reach the libultra shims. |
| `ROGUESQ_LOG_TRANSITION` | off | `[transition] cpu-clear fb=...`, `[transition] present vi=... chosen=... lastWrite=... branch=... black=... armWid=... drawnWid=...`, `[transition] vi-lum`, `rdp-wrote-white` | White/black flashes on transitions. `vi-lum` is the whiteness of the scanned-out buffer per VI (240 VIs before each mode-change clear and 180 after; more than ~300/768 `white` = a white flash); `rdp-wrote-white` is a mostly-white write-back, throttled per address. Every present for 120 presents after each video-mode change. `lastWrite=2` means a depth buffer was presented. |
| `ROGUESQ_LOG_THREADS` | off | `[osDestroyThread] t=... queue=... qok=... chain_ok=...`, `[thr] vi=... start/stop/destroy t=... caller=...` | Thread teardown with the queue-chain check (a failed check always prints), plus one line per start/stop/destroy with the symbolized recompiled caller. |
| `ROGUESQ_LOG_THREAD_LIFECYCLE` | off | `[Thread] _thread_func ...` | Host thread entry lines at startup (ultramodern threads.cpp). |
| `ROGUESQ_LOG_INIT` / `ROGUESQ_LOG_SP_TASKS` | off | boot-init breadcrumbs / SP task dispatch | librecomp `recomp.cpp` / `sp.cpp`. |
| `ROGUESQ_LOG_HUD_PROBE` | off | `[hud]` | Screen centre and size (N64 pixels) of one HUD draw on a few sampled frames, for placing HUD elements in widescreen. |
| `ROGUESQ_LOG_PIPELINE` | off | `[skip-null-rt]`, `[pipe-noshader]`, `[pipe-scissor]` | Draws the RT64 framebuffer renderer skips: no color target, no compiled pipeline yet (no ubershader), or an empty scissor. |
| `ROGUESQ_LOG_GBI` | off | per-handler GBI logs | Every F5 GBI handler as it fires. Very high volume. |
| `ROGUESQ_LOG_GFX_TASK` | off | one line per graphics task | Low-volume task-submission trace. |
| `ROGUESQ_LOG_FRAME_PROFILE` | off | `[frameprof]`, `[frameprof HITCH]` | Real fps and per-hitch phase attribution (walk / snapshot memcpy / present). `present=` counts the game's frames handed to the host, `display=` the frames RT64 shows (the F7 Display line). `tools/debug/android-perf.ps1` reads `display=` to compare frame rates across Android emulator profiles or a connected phone, replaying a mission recording. |
| `ROGUESQ_LOG_WALK_PROFILE` | off | `[walkprof]` | Per-opcode timing for walks over 20 ms. |
| `ROGUESQ_LOG_SLOW_PIPELINES=<ms>` | off | `[pipeline]` | Vulkan: each pipeline that takes at least that long to create (`1` = 20 ms), with the creating thread, its shaders' entry points and sizes, and the sample count. |
| `ROGUESQ_LOG_BATCH` | off | batching counters | Pipeline/scissor binds a per-scene sort could save. |
| `ROGUESQ_LOG_MESG_TRACE` | off | message-order trace | For `tools/debug/validate/compare_mesg_trace.py`. Scope with `ROGUESQ_MESG_TRACE_FRAMES=lo-hi`. |
| `ROGUESQ_LOG_FRAMEQ` | off | `[frameq]` | Every send/recv on the frame-protocol queues; the last line shows which thread stopped calling the OS. |
| `ROGUESQ_LOG_MENU_FIX` | off | menu present fix | Decisions of the menu present fix. |
| `ROGUESQ_LOG_ZPRIM` | off | zSource=PRIM states | Each distinct PRIM-depth draw state once (and at 1000 / 100000 hits): otherMode, Z bits, cull bits, the game's primDepth and the value sent. |
| `ROGUESQ_LOG_TERRAIN_CRACKS` | off | `[tcrack]` | Terrain tile-edge height mismatches every 5 s; expect 0 (thousands with `F5_TERRAIN_SEAMS=0`). |
| `ROGUESQ_LOG_KILLS` | off (on for MCP launches) | `[kill] <clocks> <name> sub … side … kills … handler … at x,y,z` | Every destroyed unit (`tallyMidDetailObject`), named by its level object (`-` for one with none). Side 1 is neutral, 2 enemy (it counts toward the medal kills, and `kills` is that count with it), 3 Rebel. The MCP `kills` tool reads these lines. |
| `ROGUESQ_LOG_RA` | off | `[ra] …` | rcheevos' own log from the retroachievements mod: sign-in, the set loading, each achievement starting to be checked, unlocks and server calls. `[ra] set: {…}` is the downloaded set's JSON, with every achievement's and leaderboard's memory conditions. |
| `ROGUESQ_RA_SHOW_BLOCKED` | off | unlock banners | A trigger that does not count (a replay, a blocking mod, co-op) still shows its unlock banner and downloads its badge. Nothing is sent. Used to check banners on a recording. |
| `ROGUESQ_LOG_LAUNCHER` | off (on whenever RecompLauncher started the game) | `[launcher] event=… / lboard=… / casual=…` | The RecompLauncher achievement events, leaderboard results and the Casual reason the game sends, logged even with no launcher, to check a replay's events. Connection lines (`connected`, `can't reach`, `disconnected`) show only with a launcher. |
| `ROGUESQ_LOG_DAT_SPAWN` | off | `[dat-spawn] rec … type … slot … flags … at x,y,z` | Every DAT record's unit spawn (`setupNpcUpdateFunctions`): at level load and from grid streaming, including a destroyed or streamed-out unit's record spawning again. `flags` is the record's +0x4C (bit 31 once tripped or dead), the position its spawn point. |
| `ROGUESQ_LOG_GAMESTATE` | off | engine globals | Level, craft, cinematic stage, screen, menu id on change and every 512 presents; `gateCtr` vs `cuts44` shows whether a cinematic is advancing. |
| `ROGUESQ_LOG_MISSION` | off | `[mission] f=<frame> flag 19 1`, `voice 5 0`, `camera Camera_HL_Shuttle`, `song MUSICRNG_LevelSettings 1`, `win`, … | Every mission-script call (flags, counters, voice lines, camera cuts, objectives, timers, music states, win and fail) with the recording's frame, logged at the called function's entry so the stock script and the stock mission rules log alike. Compare two runs of one recording with it. |
| `ROGUESQ_STOCK_RULES` | off | `[rules] lv_3: N stock mission rules run in place of the script` | `1`: every level runs its stock mission rules (read from the ROM, `stock_rules.h`) in place of its script, proven or not, for comparing a level's rules run with its stock run. Rules with lines the reader cannot say yet are left out. |
| `ROGUESQ_LOG_DISCORD` | off | `[discord]` | Each Discord status change with the overlay and game state it came from: the two lines, the timer start and the co-op player count. |
| `ROGUESQ_LOG_GPU_MEM` | off | GPU allocator | `[gpu-mem]` on every game-state change and 30 presents after an MSAA change: per heap (local = VRAM, system = shared), the allocator's blocks and the allocations in them (count/MB), and the driver's usage and budget for the process. Growth in `blocks` with flat `allocs` is the allocator keeping freed blocks; growth in both across repeats of one level is leftover resources. |
| `ROGUESQ_LOG_MOD_CODE` | off | `[mod-code]` | The address of each function the live recompiler made for a mod, with its N64 address (`game` = a game function rebuilt for a hook or instruction patch), to name an address in a crash log. |
| `ROGUESQ_LOG_HOOKS` | off | `[hook t=...]` | Debug only: stderr from hook code (`rs64_dbg_log4`). |
| `ROGUESQ_LOG_THROTTLE` | off | throttle | Positional HOTAS throttle about once a second: lever position, the craft's speed range, game vs. applied target. |
| `ROGUESQ_LOG_RUMBLE` | off | rumble | Rumble Pak motor calls, effect id (0-12), health drops with hit scale, death-spiral sustain, host output; a state line every 2 s in missions. |
| `ROGUESQ_WATCH_ADDRS` | off | `[watch] vi=#N addr old -> new` | Up to 16 comma-separated hex RDRAM addresses, sampled once per VI on the renderer thread. Addresses up to 16 MB, so relocated fields can be watched. |
| `ROGUESQ_DATA_BP` | off | `[data-bp] hit#N vi=#N tid=… value=… at <fn>+off (funcs_N.c:line)` | Windows only. Hardware read/write watch (DR0, RW=11, so readers are logged too) on one RDRAM word, armed at `ROGUESQ_DATA_BP_ARM_VI` (1) on every thread and re-armed every 30 VIs. `ROGUESQ_DATA_BP2` watches a second word; `ROGUESQ_DATA_BP_WHITE=1` records only near-white values. Arming near a race can perturb it. |
| `ROGUESQ_WRITE_TRAP` | off | `[write-trap] hit#N vi=#N tid=… host+off at <fn>+off` | Windows only. `<lo>-<hi>` hex RDRAM range inside one 4 KB page: logs every write into it with the writing function, armed at `ROGUESQ_WRITE_TRAP_VI` (1). The page is made read-only and each write to it single-steps, so no thread is suspended; use it where `ROGUESQ_DATA_BP` stalls the game. |

## Record / replay and co-op

Inert unless set. Record and replay are active only in real missions (never attract demos); one recording covers one mission attempt. Precedence: replay, then record. See [tools/debug/recordings/README.md](../../tools/debug/recordings/README.md).

| Env var | Default | Effect |
| --- | --- | --- |
| `ROGUESQ_LS_RECORD` | unset | `<path.rec>`: record the next mission from frame 0 as normal play runs it (the game's own RNG state is saved as `seed=` and restored by the replay; the gameplay widenings stay on, marked `live=1`, and the replay takes the recorded widescreen and draw distance, and Skip Any Cutscene, saved as `skip_any=1`; logic at the rate the TARGET FPS setting or `ROGUESQ_GAME_HZ` gives, saved as `hz=` in the header. Above 30 the recording runs on real time and each frame line ends with its dt (` t<float bits>`), which the replay steps again; files without `hz=` replay at a fixed 1/30 s): session header plus per-frame pad bytes and throttle. Writes the hash baseline to `<path.rec>.hash`. In a co-op session it records this side whole (input, messages, clock, hashes), in memory until the mission ends or the game quits or crashes; its input still replays as `run-mp.ps1 -ClientPad`. |
| `ROGUESQ_LS_REPLAY` | unset | `<path.rec>`: replay a recording (enter the same level and craft, e.g. with `ROGUESQ_BOOT_TARGET`); writes `<path.rec>.replay.hash` and quits at the end. `<a.rec>;<b.rec>;...` plays one recording per mission in one launch: boot with `abort:<level>,<craft>` of the first and `ROGUESQ_NAV_CHAIN=1`; each finished replay (won, lost or game over) starts the next one's level and craft with its unlock and passcode words, so bonus levels are listed, and the last one quits. Each later mission starts with the first mission's life count, `gPlayers[0]` and rumble handle counter, so its hashes match a solo replay. Each entry plays with its own recorded widescreen and draw distance; the settings file keeps the player's. A co-op recording (`coop=1`) replays that side alone, its partner played from the file (needs the Multiplayer mod). |
| `ROGUESQ_LS_RESUME` | unset | `<frame>` (with both `LS_REPLAY` and `LS_RECORD`): replay the first file's frames before `<frame>`, then record live input into the second file and keep running. Rewinds a run to a checkpoint. |
| (both `LS_REPLAY` and `LS_RECORD`) | | Re-record: replays the first file's inputs and writes an upgraded copy to the second path (header, frames, live audio answers such as `S <frame> <0\|1>` song events), plus its hash baseline. Run at 1x. |
| `ROGUESQ_LS_EACH_MISSION` | unset | `1`: every mission starts a new lockstep session (fixed step, the recording's seed, the `ingame` pause clock from 0) instead of the first mission only; a recording is rewritten each time. For chaining levels in one launch. |
| `ROGUESQ_LS_KEEP_RUNNING` | unset | `1`: a replay keeps running after its last frame, to reach mission-end teardown and the ending cutscene. |
| `ROGUESQ_LS_CLEAR_MEDAL` | unset | `1`: a replay starts with its level's medal cleared, so the debrief awards it again and achievement checks see it. |
| `ROGUESQ_LS_HASH_OUT` | unset | Replay hash log path. With a `ROGUESQ_LS_REPLAY` playlist, a folder holding `<name>.replay.hash` per recording. |
| `ROGUESQ_LS_DUMP_FRAMES` | unset | `lo-hi` (or one frame): also write the raw bytes of every hashed region for those frames to `<hash log>.dump`, plus one `npc` line per live NPC with its hashed fields. |
| `ROGUESQ_LS_HEAP_DUMP` | unset | `<folder>`: at each replayed mission's start, write the game heap's block list (address, state, allocation flags, size) to `<folder>/missionNN_levelL.heap` and log a `[heap]` summary with the texture pool cursors. Diff two runs' files to find a block that differs. |
| `ROGUESQ_LS_HEAP_DUMP_AT` | unset | `<frame>` (with `ROGUESQ_LS_HEAP_DUMP`): also dump the heap at that mission frame (`..._f<frame>.heap`). |
| `ROGUESQ_LS_PAUSE_AT` | unset | `<f>[,<f>...]`: a replay holds before each listed frame, writing `<hash log>.paused` (the frame number), until `<hash log>.resume` appears (30 s cap), so a window capture lands on an exact frame at any `ROGUESQ_SPEED`. Used by `tools/debug/recordings/capture-frames.ps1`. Blocks the game thread while held. |
| `ROGUESQ_PAUSE_AT` / `ROGUESQ_PAUSE_FILE` | unset | `<clock>[:<f>][,...]` and a path base: the game thread holds once each clock reaches frame `f` (0 if left out), with the same `<base>.paused` / `<base>.resume` handshake as `ROGUESQ_LS_PAUSE_AT`; each target holds once, in the order listed (a target waits until the ones before it have held, so `attract.demo:30,cutscene:580` is the boot intro after a demo). A clock is a game-state id from `tools/state/state_model.toml` (frames since that state was entered, ticked by the menu and mission frame hooks; `menu` also matches `menu.options` and the other `menu.*` states), `cutscene` (gateCtr 0x800B0B28, the cutscene file's own frames as the RS64 Explorer timeline counts them) or `crawl` (an opening crawl's clock at 30 frames a second, as the explorer's crawl timeline counts them). Example: `menu.options,cutscene:120`. Used by `tools/debug/recordings/capture-frames.ps1 -Cutscene`. Blocks the game thread while held. |
| `ROGUESQ_LOG_MCP` | unset | `1`: log each pause point (`[mcp] point <clock> <frame> dl <n>`), display list (`[mcp] dl <n>`) and MCP hold, to diagnose an MCP `pause_at` landing on the wrong frame ([rt64-mcp.md](rt64-mcp.md)). |
| `ROGUESQ_LS_SEED` | unset | Forces this RNG seed in record mode instead of keeping the game's own. |
| `ROGUESQ_LS_GOD` | off | Record mode keeps the invincibility mod's god-mode bit; without it a recording clears the bit and plays mortal (`record.ps1 -Invincible`). |
| `ROGUESQ_COOP_LOCAL` | unset | `1`: player 2 is an imposter, an allied X-wing wingman NPC spawned 1.5 units right of player 1 on the first mission frame from a fake DAT record at 0x80B40000. It flies a port of the player X-wing's handling from port 1 through control-map slot 1 (layout 0: B fire, A boost, Z brake, C-up hold rotation, C-right S-foils), is invulnerable and is targeted like any ally. Activation range and grid streaming also follow it outside cutscenes. Off = the original single player, bit-identical. Needs the `multiplayer-native` mod enabled. |
| `ROGUESQ_LS_PAD2_REPLAY` | unset | `<path.rec>` (needs `COOP_LOCAL=1`): port 1 plays a recorded port-0 run from mission frame 0, START masked. Must match the running level and craft. The hash log gains an `imposter` column (a hash part the multiplayer code registers). Single-player recordings' song answers stop matching once the imposter changes the mission; re-record with co-op on. |
| `ROGUESQ_MP` | unset | `host` or `join`: online co-op, ghost model. Each instance flies its own player 1 in its own world; the other player is the imposter, posed from the state that player streams at 30 Hz (dead reckoning up to 0.5 s, corrections blended over 0.1 s, snaps past 20 units). Both must enter the same level and craft; the host sends LAUNCH at `initMission` and the client checks it. The host owns the mission result, objectives and the lives pool; DAT health is mirrored both ways (drops sent as DAMAGE batches through the game's own hit). The same session starts from the front end (MAIN MENU -> MULTIPLAYER). A HELLO handshake checks protocol + `kBuildId` (`VERSION MISMATCH` otherwise). Implies `COOP_LOCAL`. Logs `[ghost]`. Pairs: `tools/debug/lockstep/run-mp.ps1`. Details in [multiplayer.md](../guides/multiplayer.md). |
| `ROGUESQ_GHOST_OBJ_TRACE` | unset | `1`: every 150 frames, hashes of objective booleans, counts and DAT health plus the alive count, to compare the two worlds. |
| `ROGUESQ_GHOST_INTERP_MS` | 100 | Show the remote player N ms in the past between buffered states (0 = dead reckoning from the latest state). |
| `ROGUESQ_GHOST_TRACE` | unset | `<path.csv>`: per frame `ms,local_x,local_y,local_z,puppet_x,puppet_y,puppet_z`; `tools/debug/lockstep/ghost_error.py` compares two traces. |
| `ROGUESQ_WINDOW_POS` | centered | `x,y`, `left` or `right` (either side of the primary display's centre, 8 px apart), or `top` / `bottom` (a borderless half of the primary display, for a split-screen test pair). |
| `ROGUESQ_NET_CONFIG` | `roguesq_net.json` next to the exe | Lobby config `{ "last_address": "a.b.c.d", "port": 27064 }` (JOIN address saved on each JOIN; the port both roles use unless `MP_PORT` is set). |
| `ROGUESQ_MP_ADDR` / `ROGUESQ_MP_PORT` | 127.0.0.1 / 27064 | Host address for `join`, and the UDP port. |
| `ROGUESQ_MP_UPNP` | 1 | `0`: hosting does not request a UPnP port mapping. |
| `ROGUESQ_MP_TRANSPORT` | unset | `enet`: ignore the relay transports (the steam-relay mod and a relay server) and host / join over ENet. |
| `ROGUESQ_MP_WIFI_DIRECT_TEST` | unset | `1`: a joining search ignores the hosts it finds until its Wi-Fi Direct link is up (`wifi_direct_link` 2), so the Wi-Fi Direct join can be tested on a device still on the host's Wi-Fi network. |
| `ROGUESQ_MP_RELAY` | unset | `host[:port]` of an `rs64_relay` to use instead of `roguesq_net.json`'s `relay_server` (scripted runs; never saved). |
| `ROGUESQ_MP_PAD` | unset | `<path.rec>`: this instance's port-0 input comes from a recording. |
| `ROGUESQ_MP_SIM_LATENCY_MS` / `ROGUESQ_MP_SIM_LOSS_PCT` / `ROGUESQ_MP_SIM_JITTER_MS` | 0 / 0 / 0 | Simulated one-way latency, unreliable-send loss, and 0..N ms jitter (order kept). |
| `ROGUESQ_RELOC_GUARD` | unset | `1`: at the first present, fill the old addresses of the relocated per-player ranges (R1-R4, see AGENTS.md "Per-player data relocation") with 0xA5, then log `[reloc] write to old address X` on any write there. Pair with `ROGUESQ_DATA_BP=X` to catch the writer. |

Test knobs used by `tools/debug/lockstep/run-mp.ps1` (flag in brackets):
- `ROGUESQ_MP_TEST=<op>@<frame>[:<arg>],...` — scripted steps on this instance's mission frames, e.g. `die@150,die@450,quit@900:1`:
  - `die` [-HostDie / -ClientDie, comma-separated frames] — this side's craft takes a lethal hit (with `-TestLives`, reaches spectating and the last life on cue).
  - `diecam` [-ClientSteps diecam@n] — the same, n frames into each mission camera sequence.
  - `end:<result>` [-TestEnd f:r] — end the mission the way the game's abort does (0 abort, 1 success, 2 failed, 3 out of lives).
  - `quit[:1]` [-TestQuit, -TestQuitClean] — exit abruptly, or with `:1` through QUIT (sends BYE).
  - `pause` [-TestPause] — press START; the world and camera keep running.
  - `upgrade:<bits>` [-TestUpgrade f:hex] — OR power-up bits (mask 0x1FE00) into the settings word, as a pickup does (`0x` prefix for hex).
  - `pickup` [-TestPickup] — collect the first power-up that ticks from that frame on (needs one spawned near the flown path).
  - `hurt:<damage>` [-ClientSteps] — friendly-fire damage on this side's craft, as if the other player's shot had landed. `-FriendlyFire` turns the real setting on for the host.
  - `die` and `end` also run after the other player left mid-mission [-ClientEnd f:r].
  - `drop` [-ClientSteps drop@n] — this side's next damage message from that frame on is recorded as sent but never goes out, for testing `compare_coop.py`.
  - `-ClientSteps` passes any steps to the client, e.g. `hurt@600:40`.
- `ROGUESQ_MP_TEST_VERSION=<n>` [-TestVersion] — send and compare build id n.
- `ROGUESQ_MP_TEST_JOIN_PIN=<6 digits>` [-ClientPassword] — the password a joining client sends.
- `ROGUESQ_MP_TEST_UNLOCK=<n>` [-TestUnlock] — host mission select shows levels up to n.
- `ROGUESQ_MP_TEST_ALLCRAFT=1` [-TestAllCraft] — set the all-crafts unlock bit (gGameSettings+0xC 0x80000).
- `ROGUESQ_MP_TEST_LIVES=<n>` [-TestLives] — start the shared lives pool at n.
- `ROGUESQ_MP_TEST_TRIGGER_SOLO=1` [-TestTriggerSolo] — the host drops its own player trigger-volume edges, so only the client's forwarded ones can advance the mission.
- `ROGUESQ_MP_TEST_NO_SKIP_SHARE=1` [-ClientLate] — the client ignores the host's cutscene skips (a late joiner).
- `ROGUESQ_MP_TEST_SKIP_CRAWL=1` [-HostSkipCrawl] — press START 60 polls into the opening crawl (only the host's skip is shared).
- `ROGUESQ_MP_TEST_HOST_REPLAY=1` [-HostReplay] — `ROGUESQ_LS_REPLAY` runs in a ghost co-op session too (seed, audio answers and hash log, normally skipped), so the host's hashes can be compared with the solo recording's baseline.
- `ROGUESQ_MP_TEST_ANY_MODS=1` (always set by run-mp.ps1) — the lobby's mod check takes any gameplay mods from the other player, for test pairs that differ on purpose (one side invincible).
- `ROGUESQ_MP_TEST_HOST_SOLO=1` [-HostSolo] — the host ignores the client's world messages (damage, upgrades, pickups, triggers, shots, tow cable, hits, lives, out), spawns no puppet and runs no unit activation or streaming around the client, so its world plays as solo. With `-HostReplay` its hashes match the solo baseline.
- `ROGUESQ_MP_TEST_CONTINUE=<polls>` [-HostContinue / -ClientContinue] — press continue that many polls into each debrief, to test the both-players hold.
- `ROGUESQ_MP_TEST_LEAVE_WAIT=1` [-HostLeaveMenus] — the client holds in its first mission select's font setup until the host's leave arrives (up to 5 s), so the host leaving lands while the screen loads.
- `ROGUESQ_MP_TEST_BACK_OUT=1` [-ClientBackOut] — the client backs out of its first craft select once the host picked, so both must launch together from the second.

## How to add a new debug trace

1. Reuse an existing category if one fits; otherwise pick a `ROGUESQ_LOG_<AREA>` name and add it to this file.
2. Read the variable once and cache it. In `src/`, use the helpers in `src/util/debug_logs.h`:

   ```cpp
   static const bool s_log = recomp::dbg::env_on("ROGUESQ_LOG_X");
   if (s_log) {
       fprintf(stderr, "[your-tag] ...\n");
       fflush(stderr);
   }
   ```

   In `lib/rt64/src/gbi/rt64_gbi_f3dfactor5.cpp`, use its local `env_on(name, default)` the same way. In other `lib/` files, cache a one-time `std::getenv` read in a `static const` initializer.
3. Never cache "off" as a negative value that a `< 0` check re-reads (that re-runs `getenv` on every call). Bound any diagnostic set or map keyed by a changing value (`rt64diag::BoundedSet` / `BoundedMap`).
4. Add one comment above the gate saying what the trace shows.

## What is not gated (intentional)

These always print; don't gate them:

- `[CRASH]`, `[ABORT]` — crash handler / SIGABRT path.
- `[CRT_REPORT]`, `[INVALID_PARAM]` — CRT debug-report hooks; rare and serious.
- `[Audio] SDL_OpenAudioDevice failed`, `[ROM] Imported`, `[F12] manual minidump requested` — one-shot user-facing events.
- `[vi-follow-draw mode=N]` — confirmation that a follow-draw override fired, throttled.
- `[RT64] setCurrentThreadName threw` — an exception the gated success path should have avoided.
