---
name: rs64-mcp-usage
description: Drive the running game through the rs64 MCP server (tools/debug/mcp/rs64_mcp.py) to see or prove something in a real frame - launch to a level, freeze on an exact frame, fly the craft with press/step, screenshot, inspect draws/textures/framebuffers/RDRAM, then close and clean up. Use whenever a change must be checked in-game (a renderer/terrain/lighting fix, a "looks wrong at a distance" report, a menu or mission screen), when the user asks to "try it", "look at", "fly to" or "capture" something, or before asking the user for an F1 screenshot. Covers the launch -> pause_at -> press/step -> screenshot loop, how the craft responds to stick input, frame-clock choice, the free_cam limitation with the terrain pass, orbiting a unit with focus/orbit, aiming a fake VR head with vr_head, medal progress with medals, and event triggers (pause_when_drawn, pause_when, wait_log), menu driving by RDRAM cursor, attaching to a user's game, and the gotchas (already paused, one launch, Debug vs Release config, env per launch, set_config saving, cleanup). Triggers on mcp__rs64__*, pause_at, press, step, attach, pause_when_drawn, free_cam, focus, orbit, vr_head, medals, targets, objectives, kills, objects, screenshot of the game, fly/steer the ship, check in game. Complements rs64-debug (crash/hang triage), rs64-menu-drive (keyboard menus) and renderdoc-mcp (GPU captures, via renderdoc_capture).
---

# Using the rs64 MCP

What each tool does: [tools/debug/mcp/README.md](../../../tools/debug/mcp/README.md). How the bridge and the pause model work: [docs/engine/rt64-mcp.md](../../../docs/engine/rt64-mcp.md). This file covers how to use the tools together.

## Before launching

- Build first (Debug has the bridge). A running exe blocks the link, and so does a game another session launched, so check with `Get-Process RogueSquadron64Recomp` and ask before killing one you did not start. Never stop the game by name (`taskkill /IM`, `Get-Process ... | Stop-Process`): it closes the user's own game too. Stop only your PID, or `close`.
- `launch` defaults to `config="Debug"`. After a Release build pass `config="Release"`, or every check runs the stale Debug exe. Release has the bridge only when configured with `-DRS64_MCP=ON`; without it the launch never connects. A Release launch uses the user's own settings with the RT features off; turn them on with `rt_features(set={...})` after the first `pause_at`.
- Launch once. `launch` refuses while its own game runs, so if a launch seems to fail, check `status` and the process list before retrying.
- The server also runs on Linux against a Linux build. There `hang_dump` and `type_text` are Windows-only, RenderDoc is not injected (no `renderdoc_capture`), and the process checks above are `pgrep` / `kill <pid>`.
- `launch(record=<path>)` records the next mission's input, `press` included, as a `.rec` that replays frame-identically. To rewind a bad run, relaunch with `ROGUESQ_LS_REPLAY=<old.rec>`, `ROGUESQ_LS_RESUME=<frame>` and `record=<new.rec>`: it replays up to that frame, then records live input.
- `launch` costs frame rate: it injects RenderDoc (a Vulkan layer) and opens the window unfocused. To watch at the player's real frame rate, pass `config` = the exe folder they play from (e.g. `dist`), env `ROGUESQ_RENDERDOC=""`, `VK_IMPLICIT_LAYER_PATH=""`, `ROGUESQ_HLE_DEV_MODE=0` and `args=["--no-unfocused"]`. A mission recording replays its own `hz=` frame-exact either way.
- For a game the user started (Debug serves the bridge on port 47064), use `attach` instead of `launch`. Everything but `wait_log` works and `close` only disconnects. `screenshot` can come back one colour on an attached game; use `capture_window_by_pid` from the windows-screenshot MCP instead.
- All settings go in `launch`'s `env`, every launch. Nothing carries over between launches, and trace categories (`ROGUESQ_LOG_*`) are read once at startup.
  - `ROGUESQ_BOOT_TARGET=level:<id>[,craft]` drives the real menus into a mission. `menu:...`, `hangar:<id>`, `pause:<id>`, `cutscene:<level>,<kind>`: [debug-trace-env-vars.md](../../../docs/engine/debug-trace-env-vars.md).
  - `hangar:<lvl>[,craft]` reaches the 3D craft-select hangar in ~35 s through the saved pilot; `pause_at` / `step` work there too.
  - `ROGUESQ_DRAW_DIST=<x>` overrides the draw distance setting (1-8 with the terrain pass).
  - `ROGUESQ_WIDESCREEN=1` for widescreen.
- Display settings for one run go in `launch`'s `settings` (`roguesq_video.json` keys over the user's file, e.g. `{"antialiasing": 4, "graphicsAPI": "vulkan"}`). The game uses a copy in the session folder, so `set_config` is safe on a launched game; on an attached one it still writes the user's file.
  - Level ids seen so far: 3 = Corellia (78x78 map, water). The boot loads a 32x32 map (level 19) for the front end; ignore it.

## The core loop

```
launch(env={"ROGUESQ_BOOT_TARGET": "level:3"})
pause_at("mission", 200)          # frame 200 since the mission state was entered
press(stick=[-1, 0], frames=30)   # queue input
step(frames=30, clock="mission")  # play exactly those frames, freeze again
screenshot()                      # PNG path; open it with Read to see it
...
close()
```

- `pause_at` only works when running. Once frozen, move with `step`, or `resume` and then `pause_at` again; calling `pause_at` while paused errors with "already paused".
- `pause_at` waits for a frame that is still to come. To hold what is on screen now (the game is already at the screen you want), use `pause_now`. Don't pick a big frame on a clock that is already counting, and don't pause just to read memory: `rdram_read` works while the game runs.
- Before a `pause_at` on a state clock, check `frame_info().state`. The 3D craft-select hangar is `menu.hangar`; the 2D AVAILABLE CRAFT panel after a level is picked is still `menu.level_select`. A clock already counting needs `next=false` and a frame still ahead; `next=true` waits for the state to be entered again.
- Use `clock="mission"` (or the state you are in) for `step`, so frame numbers match `pause_at`. The default `dl` counts display lists since boot.
- `press` with `frames=N` then `step N` plays exactly N frames of that input. `frames=0` holds until `release`.
- To reach a late frame quickly, use `pause_at(..., speed=16)`. It lands on the same frame and goes back to the old speed once held. `speed(0.25)` gives slow motion while running. It speeds up from the call, so from a launch first `pause_at("ingame", 1)` at 1x (the boot target needs 4 or less for the menus), then `resume` and pause again with the speed.
- A mission's first ~200 frames are the opening fly-in. Steer after that.
- `screenshot` returns a path, so `Read` it to look. Judge one image per step; don't batch ten blind steps.
- Cutscene clocks run on wall time, so a hold skips ahead. To A/B a cutscene frame, launch once per variant.

## Freezing on an event

Never ask the user to say when something is on screen; their message arrives seconds late. Arm a trigger and let the game freeze itself:

- `pause_when_drawn(key)` for a model part or effect sprite, by light-preset key prefix (`r_pow`, `xwing#s0.p4`, `spr:explo_tex`).
- `pause_when(addr, op=...)` for an RDRAM change (e.g. the pickup counter 0x80130B87).
- `pause_at(<state>, 0)` for a state change.
- `wait_log(regex)` only when all three hold: the line is copied from the `fprintf` in `src/` (or a log of this same kind of run), nothing more from you is needed for the game to print it, and it can't have printed already. Pass the event's own failure line as `fail_pattern`. A state, a page or a "game is ready" moment is never a `wait_log`: use `pause_at`, `status` or a screenshot. Never chain a second `wait_log` for a state that may already have happened.
- A line printed only by a boot target's run (`[nav] step=N state=...`, `[nav] level N reached`) never prints in a launch without `ROGUESQ_BOOT_TARGET`.
- Send a `wait_log` or `pause_at` alone and read its result before sending `step`, `screenshot` or `pause_now`. Calls batched behind a wait that fails run on the wrong screen. Batching step + screenshot pairs on a confirmed held frame is fine.

## Driving menus

- To open a front-end page: `launch(skip_intro=true)`, then at once one `call("nav", {"menu": "OPTIONS/CONTROLLER SETTINGS/BINDINGS"})`: the whole path of exact labels from MAIN MENU in a single call, since every call first backs out to the main menu. Front end only (in a mission it is accepted and does nothing). Read labels with `menu()` instead of guessing. It returns before walking the menus. Then `wait_log("\\[nav\\] menu: path done", fail_pattern="\\[nav\\] stuck")` (the path's last A press) and `step(60, clock="nav")` until the page has swept in (about 200 nav frames), then one screenshot. Don't wait for the main menu first: the nav walks there itself, and an idle main menu falls into the attract demo. One page further on, press or scroll from where you are instead of a new `nav`.
- Lost in the front end: `menu()` gives the page title, its entries (BACK included), the cursor row and `path`, the pages from MAIN MENU to here (depth = its length). B backs out one page; the path shortens with it.
- Read the cursor from RDRAM instead of judging highlights in screenshots. Main menu: byte 0x800CE7C4 (START 0, OPTIONS 1, MULTIPLAYER 2, MODS 3, QUIT 4).
- Wait until `menu.main` frame ~150 before input; the slide-in eats presses. Move with 2-frame stick taps (`press(stick=[0, -1], frames=2)`, then step ~20); 6-frame holds auto-repeat.
- MULTIPLAYER goes through SELECT GAME: A on the profile, step ~200, and the lobby shows. `ROGUESQ_MP_TRANSPORT=enet` shows the IP line instead of the Steam join code.
- `type_text` fills the PASSCODES / ENTER NAME wheels.
- In-mission pause pages: `call("pause_menu", {})` reports the open page and cursor; `{"page": n}` or `{"page": "display"}` puts the cursor on the entry that opens that page, then `press` A + `step`.
- With no boot target driving and no held input, `wait_log`, `pause_at` and `step` give up after 20 s on one menu screen (not the main menu). That error means nothing was going to change the screen; send input.

## Flying the craft (X-wing class, measured on Corellia)

| Input | Result |
| --- | --- |
| stick x = -1 for 30 frames | Hard banked turn left: ~30 deg roll, large heading change |
| stick x = -0.4 for 20 frames | Gentle ~15 deg bank; response is roughly proportional |
| release after a turn | Wings level again within ~30 frames, new heading kept |
| stick y = +1 (up) | Nose DOWN (plane style); -1 pulls the nose up |
| pitch | Fast and it holds: 40 frames full back went from a dive to near vertical. Use 8-15 frame taps |

- Aim from `targets` instead of screenshots: it lists live objects nearest first with distance, bearing and elevation from the player (`bolts=true` adds laser bolts). `objectives` shows the objective flags, counts and timers and which level objects change them, so you know what to shoot.
- B fires the lasers (A and Z do not). `objects(kind="laser")` counts bolts in flight, and `kills` lists what died since launch with its level object name and side.
- `medals` gives the level's bronze/silver/gold thresholds, the stats so far and what each tier still misses. Friendlies saved stays 0 until the mission script sets it, usually at the end.
- In the AT-ST (CHICKEN), `press(head=[x, y])` (y up) aims the head; it is recorded like the mouse aim.
- The camera trails the craft, so step ~10 frames with no input before judging a view.
- High, level view across the map: ~25 frames back, then 15 + 8 frames forward.
- With no input the craft flies on; on Corellia it leaves the map by mission frame ~1600 (handy for checking the edge past the map).

## Inspecting a frozen frame

- `frame_summary` -> `list_draws(fb, proj)` -> `get_draw` / `dump_texture` / `view_draw(index)` + `screenshot`. `pick(x, y)` takes native framebuffer coordinates (`vi_info` fb size, e.g. 320x240).
- `rdram_read` / `read_symbol` / `pause_when(addr, op=...)` for game state; `walk_dl` for the F5 display list; `loaded_models` for the level's model names.
- `renderdoc_capture` for GPU-level questions, then the renderdoc MCP (`renderdoc-mcp` skill).
- `free_cam` does not work with the whole-map terrain pass (the default renderer): the pass keeps drawing with the game camera, so the picture comes out mixed. Use `focus` instead, or steer the craft. Disable it again with `free_cam(enabled=false)`.

## Looking at a unit from any side

- `focus(target, yaw, pitch, dist)` points the game's own mission camera at a level object (a name from `objectives` / `kills`, a slot from `targets` / `objects`, or a world point) while the game runs on; the craft keeps flying as before. `orbit(dyaw, dpitch, ddist, dpan)` moves around it, `focus(off=true)` gives the camera back.
- Units stream in around the player craft, not the camera, so only objects near the player can be focused. The camera holds the last place of a unit that dies.
- The picture trails the game by two frames: on a held frame each `focus` / `orbit` steps three frames before you screenshot.
- About 1.2-2.5 world units of `dist` frames an X-wing; the chase camera sits about 1 behind the craft. `pitch` + looks down from above.

## VR without a headset

- `launch(env={"ROGUESQ_VR_FAKE_YAW": "0", ...})` runs VR mode with a fake head (all-direction culls, the VR HUD). `vr_head(yaw, pitch, pos)` aims it (yaw + left, pitch + up, pos in meters, y up, z back); `dyaw` / `dpitch` / `dpos` change it, no arguments reads it. A held frame redraws with the new pose, no step needed.
- It is a mono view: stereo, OpenXR swapchains and the hand controllers still need the XR simulator or a headset.
- Light preset edits, `rt_features` and `rt_debug_view` show only after the next `step`. `lights_active` lists the lights that shone in the last frame and the traced sun.
- Hard-shadow debug views 1-4 are not the soft path the final image uses; check the soft shadow view too.

## Co-op pairs

- Every tool takes `instance` (default `p1`). Launch the host with `launch(env={"ROGUESQ_BOOT_TARGET": "level:0"}, coop="host")`, then the client with the same env, `coop="join"` and `instance="p2"`. Both must use the same `config`. Pass `instance="p2"` on every call meant for the client.
- Wait for `wait_log("\\[ghost\\] peer in mission", instance=...)` on both before any pause: a hold during the mission-start handshake drops the other game to solo after 10 s. After that, holding or stepping one leaves the other running; its puppet just stops moving.
- A pair started with `tools/debug/lockstep/run-mp.ps1` serves the host on 47065 and the client on 47066: `attach(47065)` and `attach(47066, instance="p2")`.
- Close both instances when done (`close(instance="p2")` too).

## Finishing

- `close()` kills the game; an `exit_code` of 1 after `close` is the kill, not a crash. Check the log for crashes instead: scan `log_path` for `Assertion|Access violation|SEH caught|null-call`.
- Delete the session folder (`dumps/mcp/<session>/`) and any RenderDoc captures once you've looked at them, and confirm no game process is left running.
- Report what the frames showed and what was not covered (other levels, other angles, other settings).
