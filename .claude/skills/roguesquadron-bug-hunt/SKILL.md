---
name: roguesquadron-bug-hunt
description: Use when the user wants to show a RogueSquadron64Recomp bug in the running game themselves - "let's investigate this glitch", "launch me with a recording on", "I'll fly to it", "I'll take you to the spot", "I'm there" - for graphical, ray-tracing, HUD or gameplay bugs that are easier to fly to than to describe.
---

# Bug hunt: the user flies, the agent inspects

The user plays to the bug with the MCP and RenderDoc attached and a recording running, pauses on it, and says so. The recording then replays to that exact frame, which proves the cause and later the fix without the user flying again.

Tool details: `rs64-mcp-usage`. Captures: `renderdoc-mcp`. Lights and RT passes: `roguesquadron-raytracing`.

## 1. Launch

```
launch(config="dist", skip_intro=true,
       record="<repo>/dumps/recordings/<bug>.rec",
       env={"ROGUESQ_FIXED_STEP": "0"}, args=["--no-unfocused"])
```

- `config` is the exe folder whose settings the user wants (`dist` = their own settings, saves and mods). It needs a build with `-DRS64_MCP=ON`, which also provides the pause keys.
- `ROGUESQ_FIXED_STEP=0` is required: without it the menus and cutscenes play in slow motion.
- Use a new recording name. Launching over an old `.rec` overwrites it.
- Leave RenderDoc on (the default) and check that `log_path` has `[renderdoc] in-app API ... loaded`.
- Check `rt_features` when the bug involves ray tracing.

## 2. Hand over

Read the keys from `hotkeys.pause` and `hotkeys.step` in that folder's `roguesq_input.json`; they can be rebound. Then send the user this, and end the turn:

- **F10** pauses and resumes, **F11** steps one frame while paused.
- The recording covers only the first mission entered, so pick the level with the bug.
- The game is muted, and progress saves to their real save when running `dist`.
- Pause on the bug, leave it paused, and say so here.

While they fly, read the code for a suspect, and say what the frame should show if the suspect is right.

## 3. Inspect the paused frame

Make these calls one at a time, in this order:

1. `frame_info`: note the `ingame` frame in `picture.clocks`. That is the frame to replay to.
2. `screenshot`. Say what you see, so the user can correct you if it is not the bug.
3. Check that the last line of the `.rec` has reached that frame. From here the spot can't be lost.
4. `pick`, `list_draws`, `get_draw`, `rt_debug_view`, `rdram_read`, as the bug needs.
5. `renderdoc_capture` last, if the GPU state matters. If it times out and the render tools stop replying, `close` the game and capture on the replay instead.

Copy the screenshot out of the session folder as the "before" picture. Tell the user before closing their game.

## 4. Replay to the frame

```
launch(config="dist",
       env={"ROGUESQ_BOOT_TARGET": "level:<level>,<craft>",
            "ROGUESQ_LS_REPLAY": "<the .rec>", "ROGUESQ_LS_KEEP_RUNNING": "1",
            "ROGUESQ_FAKE_CONTROLLER": "1"})
pause_at("ingame", <frame>)
```

`level` and `craft` are in the `.rec` header. `ROGUESQ_LS_KEEP_RUNNING=1` stops the game from quitting at the recording's last frame, which is usually the frame you want. Some effects, such as water ripples, follow real time and differ between runs, so compare the bug and not the whole image.

## 5. Prove the fix

1. Confirm the cause on the frame before editing: a debug view, a toggle or a capture that shows it.
2. Fix, build Release (it refreshes `dist`), replay to the same frame and take the "after" screenshot.
3. Crop and enlarge the same area of both pictures and look at the edges, then show the user the pair.
4. Run the tests AGENTS.md asks for.
5. Keep the `.rec` in `dumps/recordings/`. Delete the session and capture folders.
6. Report what the frame did not cover: other levels, craft, graphics APIs.

## Common mistakes

| Mistake | Result |
| --- | --- |
| Leaving fixed step on while the user flies | Slow-motion menus |
| Asking the user to fly there again to check the fix | Wasted time; replay the `.rec` |
| Capturing before noting the frame and checking the `.rec` | A stuck renderer loses the spot |
| Reading code until the cause "must be" right | Check it on the frame first |
