"""Visual + stat smoke test: every target in manifest.toml captured on exact frames, then compared with a baseline run.

  python tools/debug/smoke/smoke.py run [--tag current] [--sections boot,levels,changes,menus,pause,cutscenes,perf,memory,camera,sliders,old_mods,all_mods,drops,demos,audio,surround,achievements] [--filter level00] [--build Release] [--speed 16] [--platforms windows]
  python tools/debug/smoke/smoke.py compare [--baseline baseline] [--tag current] [--platforms windows]
  python tools/debug/smoke/smoke.py clean

Runs the Release exe from a staged copy in build/Smoke with the pinned profile in tools/debug/smoke/profile, never the user's own settings or save;
the profile and save are reset before every launch. Output goes to dumps/smoke/<tag>/<platform>/<target>/<clock>-<frame:06>[_<change>].png plus a .json with
the game state, draw counts, frame times and (in missions) player, camera, wingmen and NPC positions. A target that fails to run leaves error.txt.
Make a baseline with `run --tag baseline`. Frame times in the other sections run at --speed; the perf section measures each repo video preset at real speed.
"""
import argparse
import array
import concurrent.futures
import fnmatch
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import tomllib
import traceback
import urllib.request
import wave
import zipfile

from PIL import Image, ImageChops

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "mcp"))

from rs64_mcp import ANDROID_PACKAGE, REPO, WINDOWS, Game, GameError, MissionEnded, adb, symbol_table  # noqa: E402

BUILDS = os.path.join(REPO, "build")
STAGE = os.path.join(REPO, "build", "Smoke")
PROFILE = os.path.join(HERE, "profile")
OUT = os.path.join(REPO, "dumps", "smoke")
# invincibility: an unflown craft would otherwise crash (the Trench Run walls) and stop the chain on a game over.
MODS = ["display-settings", "controls-menu", "quit-prompt", "larger_object_pool.nrm", "invincibility.nrm"]
MOD_IDS = ["display-settings", "controls-menu", "quit-prompt", "larger_object_pool", "invincibility"]
SECTIONS = ["boot", "levels", "changes", "menus", "pause", "cutscenes", "perf", "memory", "camera", "sliders", "old_mods", "all_mods", "drops", "demos", "audio", "surround", "achievements"]
RECORDINGS = os.path.join(REPO, "tools", "debug", "recordings")
RA_MOD = "retroachievements"
GOLD_MOD = "always_gold"

# Each launch resets the shared staged profile and copies it, so two games launching at once take turns.
LAUNCH_LOCK = threading.Lock()
# The folder under build/ each platform is staged into and launched from (rs64_mcp Game.launch); None = no launcher yet. On a Linux host, linux runs the host's own build;
# from Windows it runs the WSL Release build (LINUX_BUILD in the default distro's home, configured with -DRS64_MCP=ON) under WSL. Android runs the installed APK (gradlew assembleRelease -Prs64Mcp=ON) on ANDROID_SERIAL
# or the one device adb sees.
PLATFORMS = {"windows": "Smoke", "linux": "SmokeLinux", "android": "SmokeAndroid", "pi": "SmokePi"}
LINUX_BUILD = "rs64-build-release"
# The Pi (or any arm64 Linux machine) runs this WSL cross build, configured with -DRS64_MCP=ON, over ssh at RS64_SSH_TARGET (rs64_mcp platform "ssh").
PI_BUILD = "rs64-build-arm64-mcp"
config = PLATFORMS["windows"]
platform = "windows"

PLAYER0 = 0x80137DB8
NPC_SLOTS = 0x80130BB0
# distanceFromCameraToPoint reads the camera's world position at *0x80138D1C + 0x4C.
CAMERA_PTR = 0x80138D1C
# The music, effects and speech volume bytes the SOUND SETTINGS sliders edit.
VOLUME_BYTES = 0x80130B60
# An NPC context's first word is its update function.
WINGMAN_UPDATE = symbol_table()["npcWingmanUpdate"]
PIXEL_DELTA = 64
CONTROL = "control"
FAULTS = ("Assertion", "Access violation", "SEH caught", "null-call", "[hle-seh]")
COMBOS_SEEN = "shader_combos_seen.txt"
COMBOS_MISSING = "shader_combos_missing.txt"
SHIPPED_COMBOS = os.path.join(REPO, "tools", "d3d11", "shader_combos.txt")
MENU_DONE = r"\[nav\] menu: path done"
NAV_STUCK = r"\[nav\] stuck"


def wsl_build():
    """The Windows path of the WSL build this platform runs from a Windows host, or None."""

    if platform == "pi" or (platform == "linux" and WINDOWS):
        return subprocess.run(["wsl.exe", "-e", "bash", "-lc", f"wslpath -w ~/{PI_BUILD if platform == 'pi' else LINUX_BUILD}"], capture_output=True).stdout.decode("utf-8", "replace").replace("\0", "").strip()

    return None


def stage(build):
    """Copies the platform's game and the host build's ROM and mods (data and .nrm mods are the same on every platform) into STAGE."""

    global STAGE

    STAGE = os.path.join(BUILDS, config)

    if os.path.isdir(STAGE):
        shutil.rmtree(STAGE)

    os.makedirs(STAGE)

    src_dir = os.path.join(BUILDS, build)

    for name in os.listdir(src_dir):
        if name.endswith(".z64") or (platform == "windows" and (name.endswith(".dll") or name in ("RogueSquadron64Recomp.exe", "RogueSquadron64Recomp.pdb"))) \
                or (platform == "linux" and not WINDOWS and name == "RogueSquadron64Recomp"):
            shutil.copy2(os.path.join(src_dir, name), STAGE)

    if wsl_build():
        shutil.copy2(os.path.join(wsl_build(), "RogueSquadron64Recomp"), STAGE)

    for mod in MODS:
        src = os.path.join(src_dir, "mods", mod)
        dst = os.path.join(STAGE, "mods", mod)

        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)

    with open(os.path.join(STAGE, "mods.json"), "w") as f:
        json.dump({"enabled_mods": MOD_IDS, "mod_order": MOD_IDS}, f, indent=4)


def reset_profile():
    """Every launch starts from the pinned settings and no save: a menu target that flips a setting, or a level that makes a pilot, can't leak into the next."""

    for name in os.listdir(STAGE):
        if name.startswith("roguesq_") and name.endswith(".json"):
            os.remove(os.path.join(STAGE, name))

    for name in ("saves", "mod_config", "mods_pending"):
        shutil.rmtree(os.path.join(STAGE, name), ignore_errors=True)

    os.makedirs(os.path.join(STAGE, "saves"))

    for name in os.listdir(PROFILE):
        shutil.copy2(os.path.join(PROFILE, name), STAGE)


def read(game, addr, size):

    return bytes.fromhex(game.call("rdram_read", {"addr": addr, "size": size})["hex"])


def ptr_ok(p):

    return 0x80000000 <= p < 0x80800000


def stats(game):

    p = read(game, PLAYER0, 0x2A0)
    inner = 4
    out = {
        "player": {
            "active": p[0],
            "pos": list(struct.unpack(">3f", p[inner + 4:inner + 16])),
            "health": list(struct.unpack(">2f", p[inner + 0xC0:inner + 0xC8])),
            "vehicle": p[0x290],
        },
        "camera": None,
        "wingmen": [],
        "npcs": [],
    }

    cam = struct.unpack(">I", read(game, CAMERA_PTR, 4))[0]

    if ptr_ok(cam):
        out["camera"] = list(struct.unpack(">3f", read(game, cam + 0x4C, 12)))

    table = struct.unpack(">I", read(game, NPC_SLOTS, 4))[0]

    if not ptr_ok(table):
        return out

    slots = read(game, table, 0x800 * 8)
    seen = set()

    # Several slots can share one NPC context; each context is listed once.
    for i in range(0x800):
        ctx = struct.unpack(">I", slots[i * 8:i * 8 + 4])[0]

        if not ptr_ok(ctx) or ctx in seen:
            continue

        seen.add(ctx)

        c = read(game, ctx, 0x3C)
        pos_ptr = struct.unpack(">I", c[8:12])[0]
        pos = list(struct.unpack(">3f", read(game, pos_ptr, 12))) if ptr_ok(pos_ptr) else None
        npc = {"slot": i, "ctx": f"{ctx:08X}", "update": c[0:4].hex(), "kind": c[0x14:0x1A].hex(), "pos": pos}
        out["npcs"].append(npc)

        if struct.unpack(">I", c[0:4])[0] == WINGMAN_UPDATE:
            out["wingmen"].append(npc)

    return out


def shot(game, out_dir, name, mission):

    base = os.path.join(out_dir, name)
    game.screenshot(base + ".png")
    summary = game.call("frame_summary")
    times = game.call("frame_times")
    record = {
        "state": game.call("frame_info").get("state"),
        "draws": summary["draws"],
        "triangles": summary["triangles"],
        "frame_times": {k: times[k] for k in ("present", "renderer_cpu", "renderer_gpu") if k in times},
    }

    if mission:
        record.update(stats(game))

    with open(base + ".json", "w") as f:
        json.dump(record, f, indent=1)


def session(out, env, body, speed, record=None, settings=None, isolate=False):
    """One launch: body(game) moves game.target_dir along as it shoots. A failure, or faults in the log, is written into the target it was on; returns False on failure.
    isolate runs the game in its own copy of the staged folder, so another game can run at the same time."""

    game = Game()
    game.target_dir = out

    # A 16:9 window, so WIDESCREEN has room to widen the picture.
    full_env = {"ROGUESQ_SPEED": str(speed), "ROGUESQ_FAKE_CONTROLLER": "1", "ROGUESQ_TRUST_MODS": "1", "ROGUESQ_WINDOW_SIZE": "1280x720", "ROGUESQ_MENU_FIXED": "1", "ROGUESQ_SUBTITLES": "1",
                "ROGUESQ_LS_GOD": "1"}
    full_env.update(env)
    error = None

    # Every session appends the shader combinations it draws; run() checks them against the shipped D3D11 list.
    if platform == "windows":
        full_env["ROGUESQ_RECORD_SHADER_COMBOS"] = os.path.join(out, COMBOS_SEEN)

    # A Pi 4 crawls through the boot at the pinned profile's 3X, so it runs the low video preset (native resolution, 30 fps, vsync off) under a run's own settings.
    if platform == "pi":
        with open(os.path.join(REPO, "video-presets", "low", "roguesq_video.json"), encoding="utf-8") as f:
            settings = {**json.load(f), **(settings or {})}

    # The game can't create the recording in a missing folder, and then runs without the fixed step.
    os.makedirs(out, exist_ok=True)

    try:
        with LAUNCH_LOCK:
            reset_profile()
            game.launch(config, full_env, record=record, settings=settings, platform="ssh" if platform == "pi" else platform, isolate=isolate)

        body(game)
    except Exception:
        error = traceback.format_exc()
    finally:
        game.close()

    os.makedirs(game.target_dir, exist_ok=True)

    lines = []

    # A launch that fails before the game starts leaves no log; its error goes to error.txt below.
    if game.log_path and os.path.isfile(game.log_path):
        with open(game.log_path, "rb") as f:
            lines = f.read().decode("utf-8", "replace").splitlines()

    # A fault line and the stack frames ("  [ n] ...") printed under it.
    bad = []
    in_stack = False

    for line in lines:
        if any(k in line for k in FAULTS):
            in_stack = True
        elif not (in_stack and line.startswith("  [")):
            in_stack = False
            continue

        bad.append(line)

    if bad:
        with open(os.path.join(game.target_dir, "faults.txt"), "a", encoding="utf-8") as f:
            f.write("\n".join(bad) + "\n")

    if error:
        with open(os.path.join(game.target_dir, "error.txt"), "a", encoding="utf-8") as f:
            f.write(error + "\n" + game.log_tail(60) + "\n")

        # The whole log of a failed launch, since the cause is often far above the tail.
        if lines:
            shutil.copy(game.log_path, os.path.join(game.target_dir, "game.log"))

    for leftover in (record, record and record + ".hash"):
        if leftover and os.path.exists(leftover):
            os.remove(leftover)

    shutil.rmtree(game.session_dir, ignore_errors=True)
    print(f"{progress(game.target_dir)}{'ERROR at' if error else 'done, last'} {os.path.relpath(game.target_dir, OUT)}", flush=True)

    return error is None


# The run's progress: when it started, the sections it runs in order, when each was first reached, and how long each took in the last finished run.
PROGRESS = {"started": 0.0, "sections": [], "reached": {}, "before": {}}

# The order run() plays the sections in.
RUN_ORDER = ["boot", "levels", "changes", "menus", "pause", "cutscenes", "perf", "memory", "camera", "old_mods", "all_mods", "drops", "demos", "surround",
             "audio", "sliders", "achievements"]

SECTION_OF_FOLDER = [("boot", "boot"), ("level", "levels"), ("changes_", "changes"), ("menu_", "menus"), ("pause_", "pause"), ("cutscene_", "cutscenes"),
                     ("perf_", "perf"), ("memory_", "memory"), ("vram_", "memory"), ("camera_", "camera"), ("slider_", "sliders"), ("old_mods_", "old_mods"),
                     ("all_mods_", "all_mods"), ("drops", "drops"), ("demos", "demos"), ("audio_", "audio"), ("surround", "surround"),
                     ("achievements_", "achievements")]


def progress(target_dir):
    """'[perf 7/17] 0:31:40, ~0:14:05 left ' for a target folder of the run: its section, the time so far and, from the last finished run's section times,
    an estimate of the rest (left out until a run has recorded them)."""

    if not PROGRESS["started"]:
        return ""

    folder = os.path.relpath(target_dir, OUT).replace("\\", "/").split("/")[2:3] or [""]
    section = next((s for prefix, s in SECTION_OF_FOLDER if folder[0].startswith(prefix)), None)
    now = time.time()
    order = PROGRESS["sections"]

    if section:
        PROGRESS["reached"].setdefault(section, now)

    if section not in order:
        return ""

    before = PROGRESS["before"]
    i = order.index(section)
    left = ""

    # A section the last run didn't reach on this platform counts as none.
    if before:
        rest = sum(before.get(s, 0) for s in order[i + 1:]) + max(0, before.get(section, 0) - (now - PROGRESS["reached"][section]))
        left = f", ~{format_duration(rest)} left"

    return f"[{section} {i + 1}/{len(order)}] {format_duration(now - PROGRESS['started'])}{left} "


def section_seconds(finished):
    """How long each section took: from when it was first reached to when the next one was, the last to the run's end."""

    reached = sorted(PROGRESS["reached"].items(), key=lambda kv: kv[1])
    ends = [t for _, t in reached[1:]] + [finished]

    return {s: round(end - t) for (s, t), end in zip(reached, ends)}


def enter(game, target_dir, clear=True):

    game.target_dir = target_dir
    os.makedirs(target_dir, exist_ok=True)

    # A target shared by several launches clears its notes only on the first, so a later launch keeps an earlier one's failure.
    if not clear:
        return

    # A rerun target keeps none of an earlier run's failure notes.
    for name in ("error.txt", "faults.txt", "skipped.txt", "ended.txt", "game.log"):
        if os.path.exists(os.path.join(target_dir, name)):
            os.remove(os.path.join(target_dir, name))


def hold(game, clock, shots, mission, after_restart=False):
    """Hold on each (frame, suffix, action) of `clock` in turn; action(game), if any, runs on the held frame before stepping on. Shots are named mission-<frame> on the ingame clock."""

    prev = None
    name = "mission" if clock == "ingame" else clock

    for frame, suffix, action in shots:
        if action:
            action(game)

        if prev is None:
            game.call("pause_at", {"clock": clock, "frame": frame, "timeout_s": 240, "next": after_restart}, 255)
        else:
            game.call("step", {"frames": frame - prev, "clock": clock, "timeout_s": 120}, 135)

        shot(game, game.target_dir, f"{name}-{frame:06d}{suffix}", mission)
        prev = frame

    game.call("resume")


# Lockstep frames a pause page takes to settle after a press.
PAUSE_SETTLE = 40


def tap(game, buttons, wait, frames=2):
    """Press for `frames` frames from a held frame, then hold again `wait` lockstep frames later."""

    game.call("press", {"buttons": buttons, "frames": frames})
    game.call("step", {"frames": wait, "clock": "ingame", "timeout_s": 120}, 135)


def open_pause_page(game, page, scale=1):
    """From a held mission frame, pause and open the pause page path `page`; False when this platform's menu lacks it. scale stretches the presses and waits
    for a game running at scale x 30 fps. START can land on a fly-in or skip-intro prompt instead of pausing, so this goes by the page the game reports."""

    settle = PAUSE_SETTLE * scale

    for _ in range(8):
        if game.call("pause_menu", {})["page"] == 0:
            break

        tap(game, ["start"], settle, 2 * scale)
    else:
        raise RuntimeError("the pause menu did not open")

    for step in [int(s) if s.isdigit() else s for s in str(page).split("/")]:
        before = game.call("pause_menu", {})["page"]

        if not select_pause_page(game, step, page):
            return False

        for _ in range(4):
            tap(game, ["a"], settle, 2 * scale)

            if game.call("pause_menu", {})["page"] != before:
                break

            game.call("pause_menu", {"page": step})
        else:
            raise RuntimeError(f"A did not open {step} on the way to {page}")

    return True


def slider_run(out, spec, rate, speed):
    """One launch with the game logic at `rate` fps: paused on mission second spec["at"], the pause page spec["page"] is opened and the slider on row spec["entry"]
    held left, then right, for spec["seconds"] game seconds each. Its byte after each is merged into slider_<name>/slider.json, one entry per rate."""

    path = os.path.join(out, f"slider_{spec['name']}", "slider.json")
    scale = max(1, rate // 30)

    def body(game):

        enter(game, os.path.dirname(path), rate == spec["rates"][0])
        game.call("pause_at", {"clock": "ingame", "frame": round(spec["at"] * rate), "timeout_s": 240}, 255)

        if not open_pause_page(game, spec["page"], scale):
            return

        value = lambda: read(game, VOLUME_BYTES + spec["entry"], 1)[0]
        result = {"start": value()}

        game.call("pause_menu", {"entry": spec["entry"]})

        for way in ("left", "right"):
            game.call("press", {"buttons": [way], "frames": 0})
            # Half as long back, so the way back ends mid-range, clear of the slider's end.
            game.call("step", {"frames": round(spec["seconds"] * rate / (1 if way == "left" else 2)), "clock": "ingame", "timeout_s": 120}, 135)
            game.call("release")
            game.call("step", {"frames": PAUSE_SETTLE * scale, "clock": "ingame", "timeout_s": 120}, 135)
            result[way] = value()

        data = load_json(path) if os.path.exists(path) else {}
        data[str(rate)] = result

        with open(path, "w") as f:
            json.dump(data, f, indent=1)

    # The recording is what puts the mission on the fixed step the ingame clock counts.
    session(out, {"ROGUESQ_BOOT_TARGET": f"level:{spec['level']}"}, body, speed, os.path.join(out, "slider.rec"), {"targetFramerate": rate, "frameInterpolation": False})


def pcm_summary(path, window_s=0.1, loud_rms=100):
    """A WAV's loudness in `window_s` windows: seconds, the fraction of windows with RMS over loud_rms, the longest quiet stretch in seconds, and the mean RMS."""

    with wave.open(path, "rb") as w:
        rate = w.getframerate()
        channels = w.getnchannels()
        samples = array.array("h", w.readframes(w.getnframes()))

    step = max(1, int(rate * window_s)) * channels
    levels = []

    for i in range(0, len(samples) - step + 1, step):
        chunk = samples[i:i + step]
        levels.append(math.sqrt(sum(v * v for v in chunk) / len(chunk)))

    quiet = longest = 0

    for level in levels:
        quiet = quiet + 1 if level <= loud_rms else 0
        longest = max(longest, quiet)

    return {"seconds": round(len(samples) / channels / rate, 2), "loud": round(sum(level > loud_rms for level in levels) / max(1, len(levels)), 3),
            "longest_quiet_s": round(longest * window_s, 2), "rms": round(sum(levels) / max(1, len(levels)), 1)}


def audio_run(out, spec, speed):
    """One launch replaying the recording spec["rec"] to mission frame spec["frame"] with the game's mixed sound written to a WAV, summarized (pcm_summary)
    into audio_<name>/audio.json. The WAV is the synth's own output, before the volume, so a muted run still records it."""

    path = os.path.join(RECORDINGS, spec["rec"])
    header = recording_header(path)
    target = os.path.join(out, f"audio_{spec['name']}")
    pcm = os.path.join(target, "mix.wav")

    def body(game):

        enter(game, target)
        game.call("pause_at", {"clock": "ingame", "frame": spec["frame"], "timeout_s": 240}, 255)

    os.makedirs(target, exist_ok=True)
    ok = session(out, {"ROGUESQ_BOOT_TARGET": f"level:{header['level']},{header['craft']}", "ROGUESQ_LS_REPLAY": path, "ROGUESQ_DUMP_PCM": pcm}, body, speed)

    if ok and os.path.exists(pcm):
        with open(os.path.join(target, "audio.json"), "w") as f:
            json.dump(pcm_summary(pcm), f, indent=1)

    if os.path.exists(pcm):
        os.remove(pcm)


def surround_run(out, build, spec, speed):
    """One launch with SURROUND on and the smoke mods plus sound-test: Sound Settings > SOUND TEST, held at cutscene frame spec["frame"]
    with the four speaker channels written to a WAV. The TIE, from the silence after the menus, goes through tools/debug/surround_lap.py into surround/surround.json:
    the largest jump in where it is heard, and the front share's range."""

    target = os.path.join(out, "surround")
    pcm = os.path.join(target, "quad.wav")
    oks = []

    def body(game):

        enter(game, target)
        game.call("pause_at", {"clock": "cutscene", "frame": spec["frame"], "timeout_s": 240}, 255)

    def run(ids):
        oks.append(session(out, {"ROGUESQ_BOOT_TARGET": "menu:OPTIONS/SOUND SETTINGS/SOUND TEST", "ROGUESQ_DUMP_PCM": pcm}, body, speed,
                           settings={"surround": True}))

    os.makedirs(target, exist_ok=True)
    with_mods(os.path.join(BUILDS, build, "mods"), MODS + ["sound-test"], run)

    if oks and oks[0] and os.path.exists(pcm):
        sys.path.insert(0, os.path.dirname(HERE))
        import surround_lap

        with wave.open(pcm, "rb") as w:
            seconds = w.getnframes() / w.getframerate()
            channels = w.getnchannels()

        result = {"channels": channels}

        if channels == 4:
            result["from_s"] = round(surround_lap.after_last_silence(pcm), 2)
            rows, jump, front = surround_lap.measure(pcm, result["from_s"], seconds)
            lag = surround_lap.rear_lag(pcm, surround_lap.right_side(rows), seconds)
            result.update({"largest_jump": round(jump, 1), "front_min": round(front[0], 1), "front_max": round(front[1], 1), "rear_lag": lag})

        with open(os.path.join(target, "surround.json"), "w") as f:
            json.dump(result, f, indent=1)

        # A capture that fails is kept for surround_lap.py.
        if channels == 4 and result["largest_jump"] <= SURROUND_MAX_JUMP and result["rear_lag"] == 0:
            os.remove(pcm)


def drops_run(out, build, release):
    """One launch that drops mod files on the window as the desktop does (MCP drop_file) and checks what the game does with each: on the main menu a new mod
    is installed and a page reports it, a copy of an installed one is reported as installed, a newer build of one asks to update it and YES installs it;
    on MODS a drop installs without leaving the page; elsewhere a drop is ignored. Problems go to drops/drops.json. Installs go to the staged game's
    mods_pending folder, emptied after."""

    target = os.path.join(out, "drops")
    built = os.path.join(BUILDS, build, "mods")
    new_mod = os.path.join(built, "always_gold.nrm")
    same_mod = os.path.join(STAGE, "mods", "invincibility.nrm")
    old_build = os.path.join(released_mods(release), "any_craft.nrm")
    new_build = os.path.join(built, "any_craft.nrm")

    steps = []

    def body(game):

        enter(game, target)
        problems = []

        # Each drop and what the game should do with it; a step passes when it adds no problem.
        def step(where, dropped, expect, check):

            before = len(problems)

            check()
            steps.append({"where": where, "dropped": dropped, "expect": expect, "problems": problems[before:]})

        def menu():

            return game.call("frame_info").get("menu") or {}

        def wait_menu(test, what):

            for _ in range(80):
                m = menu()

                if test(m):
                    return m

                time.sleep(0.25)

            problems.append(f"{what}: the menu read {m.get('title')} {m.get('entries')}")

            return None

        def drop(path, expect, what):

            game.call("drop_file", {"path": os.path.abspath(path)})

            try:
                game.wait_log(expect, timeout_s=30, from_start=True)
            except GameError:
                problems.append(f"{what}: no '{expect}' in the log")

                return False

            return True

        # A menu ignores a press in its first frames, so one is made again until the menu changes.
        def press_until(button, test, what):

            for _ in range(6):
                game.call("press", {"buttons": [button], "frames": 2})

                for _ in range(8):
                    time.sleep(0.25)

                    if test(menu()):
                        return True

            problems.append(f"{what}: the menu read {menu().get('title')} {menu().get('entries')}")

            return False

        def back_to_main():

            press_until("a", lambda m: m.get("depth") == 1, "BACK from a drop page")

        def on_options():

            # The boot target opens OPTIONS, where a drop is ignored; B goes back to the main menu.
            wait_menu(lambda m: m.get("title") == "OPTIONS", "OPTIONS")
            drop(new_mod, r"\[mods\] drop ignored outside the main menu and MODS: .*always_gold", "a drop on OPTIONS")
            press_until("b", lambda m: m.get("depth") == 1, "B on OPTIONS")

        def new_on_main():

            if drop(new_mod, r"\[mods\] drop: always_gold \S+ staged as always_gold\.nrm", "a new mod on the main menu"):
                if wait_menu(lambda m: m.get("entries") == ["BACK"] and m.get("title") == "MODS", "a new mod's result page"):
                    back_to_main()

        def installed_on_main():

            if drop(same_mod, r"\[mods\] drop: invincibility\.nrm \(invincibility\) kind 1", "an installed mod on the main menu"):
                if wait_menu(lambda m: m.get("entries") == ["BACK"], "an installed mod's result page"):
                    back_to_main()

        def released_on_main():

            if drop(old_build, r"\[mods\] drop: any_craft \S+ staged as any_craft\.nrm", "the released any_craft"):
                if wait_menu(lambda m: m.get("entries") == ["BACK"], "the released any_craft's result page"):
                    back_to_main()

        def newer_on_main():

            if drop(new_build, r"\[mods\] drop: any_craft\.nrm \(any_craft\) kind 2", "a newer build of an installed mod"):
                # YES installs it, then the main menu reports the install on a page of its own.
                if wait_menu(lambda m: m.get("entries") == ["YES", "NO"] and m.get("title", "").endswith("?"), "the update prompt"):
                    if press_until("a", lambda m: m.get("entries") == ["BACK"], "YES on the update prompt"):
                        back_to_main()

                    if "any_craft 2.1.1 staged" not in game.log_tail(60):
                        problems.append("YES on the update prompt installed nothing")

        def on_mods():

            game.call("nav", {"menu": "MODS"})
            wait_menu(lambda m: m.get("title") == "MODS" and len(m.get("entries", [])) > 2, "the MODS page")

            if drop(new_mod, r"\[mods\] drop: always_gold\.nrm \(always_gold\) kind 1", "a mod on the MODS page"):
                time.sleep(1)

                if menu().get("title") != "MODS":
                    problems.append(f"a drop on MODS left the page for {menu().get('title')}")

        step("OPTIONS", "a new mod", "ignored", on_options)
        step("main menu", "a new mod", "installed, with a page saying so", new_on_main)
        step("main menu", "a mod already installed", "a page saying it is installed", installed_on_main)

        # The released build first, then this one: a newer version of an installed mod asks before it replaces it.
        step("main menu", "the released Any Craft", "installed, with a page saying so", released_on_main)
        step("main menu", "a newer build of Any Craft", "asks to update; YES installs it", newer_on_main)
        step("MODS", "a mod", "installed without leaving the page", on_mods)

        with open(os.path.join(target, "drops.json"), "w") as f:
            json.dump({"problems": problems, "steps": steps, "log": [line for line in game.log_tail(400).splitlines() if "[mods]" in line] if problems else []}, f, indent=1)

    # Idling on the main menu starts the attract demo, which a faster clock reaches between drops. The boot target keeps the nav sequencer on for the nav call.
    session(out, {"ROGUESQ_BOOT_TARGET": "menu:OPTIONS"}, body, 2)
    shutil.rmtree(os.path.join(STAGE, "mods_pending"), ignore_errors=True)


def demos_run(out, frames):
    """One launch with frame interpolation on idles on the main menu into each attract demo in turn and presses START on frame frames[i] of the i-th one's
    opening cutscene; the main menu must then run on. Problems go to demos/demos.json."""

    target = os.path.join(out, "demos")
    problems = []
    demos = []

    def body(game):

        enter(game, target)

        for i, frame in enumerate(frames):
            game.call("pause_at", {"clock": "cutscene", "frame": frame, "next": i > 0, "timeout_s": 240}, 255)

            level = int(game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"], 16)

            demos.append({"demo": i + 1, "level": LEVEL_NAMES.get(level, f"level {level}"), "frame": frame, "ok": False})
            game.call("press", {"buttons": ["start"], "frames": 3})
            game.call("resume")

            # A stall here is the menu releasing the demo's render targets while RT64 waits for frames that are never shown: a black screen with the sound running on.
            try:
                game.call("pause_at", {"clock": "menu.main", "frame": 60, "next": True, "timeout_s": 60}, 75)
            except Exception:
                problems.append(f"demo {i + 1}: the main menu stopped after START on cutscene frame {frame}")
                raise

            demos[-1]["ok"] = True
            game.call("resume")

    # At --speed 16 the render target release never froze, so this runs at real speed.
    try:
        session(out, {"ROGUESQ_BOOT_TARGET": "menu"}, body, 1, settings={"frameInterpolation": True, "targetFramerate": 60})
    finally:
        with open(os.path.join(target, "demos.json"), "w") as f:
            json.dump({"problems": problems, "demos": demos}, f, indent=1)


def released_mods(release):
    """The mods folder of `release`'s Windows x64 package, downloaded once into dumps/smoke/releases/<release>/."""

    folder = os.path.join(OUT, "releases", release)
    mods = os.path.join(folder, "mods")

    if os.path.isdir(mods):
        return mods

    os.makedirs(folder, exist_ok=True)
    package = os.path.join(folder, "windows-x64.zip")

    if not os.path.exists(package):
        url = f"https://github.com/MikeSemicolonD/RogueSquadron64Recomp/releases/download/{release}/RogueSquadron64Recomp-windows-x64-{release}.zip"
        urllib.request.urlretrieve(url, package + ".part")
        os.replace(package + ".part", package)

    with zipfile.ZipFile(package) as z:
        for entry in z.namelist():
            if entry.replace("\\", "/").startswith("mods/"):
                z.extract(entry, folder)

    return mods


def mod_id(path):
    """A mod's id from its mod.json: in its folder, or inside the .nrm (a zip)."""

    if os.path.isdir(path):
        with open(os.path.join(path, "mod.json"), encoding="utf-8") as f:
            return json.load(f)["id"]

    with zipfile.ZipFile(path) as z:
        return json.loads(z.read("mod.json"))["id"]


def mods_loaded(game, ids):
    """Problems with the mods `ids` ({file: id}) as the game sees them: one it could not open, or one not listed and on."""

    listed = game.call("mods")
    mods = {m["id"]: m for m in listed["mods"]}
    problems = [f"{f['file']} could not be opened: {f['why']}" for f in listed["failed"]]
    problems += [f"{name} ({i}) is not listed" for name, i in ids.items() if i not in mods]
    problems += [f"{name} ({i}) is off" for name, i in ids.items() if i in mods and not mods[i]["enabled"]]

    return problems


def load_error(game):
    """Called from an except block: the mod loader's error, which stops the game at boot with an error box, or the exception being handled re-raised."""

    tail = game.log_tail(60)

    if "Error loading mods:" not in tail:
        raise

    return tail.rsplit("Error loading mods:", 1)[-1].strip().replace("\n", "; ")


def with_mods(src, names, run):
    """Runs run(ids) with the mods `names` from `src` staged in place of the smoke set, all enabled. The staged mods are put back after."""

    ids = {name: mod_id(os.path.join(src, name)) for name in names}
    staged = os.path.join(STAGE, "mods")
    kept = os.path.join(STAGE, "mods_current")

    os.rename(staged, kept)

    try:
        os.makedirs(staged)

        for name in names:
            if os.path.isdir(os.path.join(src, name)):
                shutil.copytree(os.path.join(src, name), os.path.join(staged, name))
            else:
                shutil.copy2(os.path.join(src, name), staged)

        with open(os.path.join(STAGE, "mods.json"), "w") as f:
            json.dump({"enabled_mods": list(ids.values()), "mod_order": list(ids.values())}, f, indent=4)

        run(ids)
    finally:
        shutil.rmtree(staged, ignore_errors=True)
        os.rename(kept, staged)

        with open(os.path.join(STAGE, "mods.json"), "w") as f:
            json.dump({"enabled_mods": MOD_IDS, "mod_order": MOD_IDS}, f, indent=4)


def old_mods_run(out, release, skip, speed):
    """One launch with every mod `release` shipped (but those in `skip`) in place of the staged ones, all enabled: the game must reach the MODS page with each
    one listed, enabled and opened. Problems go to old_mods_<release>/mod_set.json."""

    target = os.path.join(out, f"old_mods_{release}")
    old = released_mods(release)

    def run(ids):

        def body(game):

            enter(game, target)

            try:
                wait_nav(game, MENU_DONE, from_start=True)
                problems = mods_loaded(game, ids)
            except Exception:
                problems = [load_error(game)]

            with open(os.path.join(target, "mod_set.json"), "w") as f:
                json.dump({"label": f"mods from {release}", "mods": ids, "problems": problems}, f, indent=1)

        session(out, {"ROGUESQ_BOOT_TARGET": "menu:MODS"}, body, speed)

    with_mods(old, [name for name in sorted(os.listdir(old)) if name not in skip], run)


def all_mods_run(out, build, runs, speed):
    """Every mod the desktop build ships, all enabled at once, replaying each mission recording to its end: each mod must load, the mission must
    play to its end without a fault, and on a `gold` run Always Gold Medals must have awarded gold. Problems go to all_mods_<folder>/mod_set.json."""

    with open(os.path.join(REPO, "mods", "platforms.json"), encoding="utf-8") as f:
        names = [name for name in json.load(f)["desktop"] if name != "steam-relay"]

    def run(ids):

        for run_spec in runs:
            path = os.path.join(RECORDINGS, run_spec["rec"])
            header = recording_header(path)
            target = os.path.join(out, f"all_mods_{os.path.dirname(run_spec['rec'])}")

            def body(game, target=target, rec=run_spec["rec"], level=int(header["level"]), gold=run_spec.get("gold", False)):

                enter(game, target)

                try:
                    game.wait_log(r"\[ls\] replaying", 120, from_start=True)
                except Exception:
                    problems = [load_error(game)]
                else:
                    problems = mods_loaded(game, ids)

                    # Each wait is capped at 120 s, so it waits again while the mission is still playing.
                    for _ in range(10):
                        try:
                            game.wait_log(r"\[ls\] session ended", 120, from_start=True)
                            break
                        except Exception as e:
                            if "no log line matched" not in str(e):
                                raise

                    # A mission the mods steer off the recording plays on without input and never reaches its debrief.
                    if gold:
                        game.call("pause_at", {"clock": "menu.results", "frame": 60, "timeout_s": 120}, 255)
                        medal = read(game, 0x80130B1C + level, 1)[0]

                        if medal != 3:
                            problems.append(f"medal {medal} at the debrief, not gold")

                with open(os.path.join(target, "mod_set.json"), "w") as f:
                    json.dump({"label": f"shipped mods on, {rec}", "mods": ids, "problems": problems}, f, indent=1)

            env = {"ROGUESQ_BOOT_TARGET": f"level:{header['level']},{header['craft']}", "ROGUESQ_LS_REPLAY": path, "ROGUESQ_LS_KEEP_RUNNING": "1",
                   "ROGUESQ_LS_CLEAR_MEDAL": "1", "ROGUESQ_LS_GOD": "0"}
            session(out, env, body, speed)

    # Native mods hold a library built for the platform, so a WSL-built game takes its own build's mods.
    with_mods(os.path.join(wsl_build() or os.path.join(BUILDS, build), "mods"), names, run)


def select_pause_page(game, step, page):
    """Puts the pause menu's cursor on the entry that opens `step`; False, noted in skipped.txt, when this platform's menu has no such entry
    (RAY TRACING needs ray queries, which WSL's Dozen driver has none of)."""

    try:
        game.call("pause_menu", {"page": step})
    except GameError as e:
        if "no entry on the open pause page" not in str(e):
            raise

        with open(os.path.join(game.target_dir, "skipped.txt"), "a", encoding="utf-8") as f:
            f.write(f"pause page {page}: not on this platform's pause menu\n")

        return False

    return True


def pause_settings_cycle(game, at, pages, skip):
    """Held at lockstep frame `at`, pause and open each pause page path (as in pause_chain), then step every setting row through all its values with A,
    one shot per value (pause-<page>-<key>-NN), until it is back where it started; B and START return to the game. Rows in `skip` are left alone."""

    game.call("pause_at", {"clock": "ingame", "frame": at, "timeout_s": 240}, 255)

    for page in pages:
        path = str(page).split("/")
        rows = game.call("pause_menu", {})["rows"] if open_pause_page(game, page) else []

        for k, row in enumerate(rows):
            key = row["key"]

            if not key or key in skip:
                continue

            start = game.call("setting", {}).get(key, {}).get("value")
            game.call("pause_menu", {"entry": k})

            # Done once the value has moved and come back; a press the menu dropped (still the start value) is pressed again.
            moved = False

            for n in range(24):
                tap(game, ["a"], PAUSE_SETTLE)
                shot(game, game.target_dir, f"pause-{str(page).replace('/', '-')}-{key}-{n:02d}", False)
                value = game.call("setting", {}).get(key, {}).get("value")

                if value == start and moved:
                    break

                moved = moved or value != start

        for _ in range(len(path) + 4):
            if game.call("pause_menu", {})["page"] == 0:
                break

            tap(game, ["b"], PAUSE_SETTLE)
        else:
            raise RuntimeError(f"B did not return to the pause root from {page}")

    tap(game, ["start"], PAUSE_SETTLE)
    game.call("resume")


def pause_chain(out, level, at, pages, frames, speed):
    """Every pause page in one fixed-step mission: held on lockstep frame `at`, START opens the root, and each page path ("1/display": a page id or mod page
    name per level) is opened from the root on held frames (MCP pause_menu sets the cursor, then A) and shot `frames` lockstep frames later; B per level goes back
    to the root. The ingame clock runs on while paused, so every shot is frame-exact."""

    settle = PAUSE_SETTLE
    press = tap

    def body(game):

        game.call("pause_at", {"clock": "ingame", "frame": at, "timeout_s": 240}, 255)
        press(game, ["start"], settle)

        for page in pages:
            path = [int(s) if s.isdigit() else s for s in str(page).split("/") if s != "0"]

            enter(game, os.path.join(out, f"pause_{level}_{str(page).replace('/', '-')}"))

            opened = 0

            for i, step in enumerate(path):
                if not select_pause_page(game, step, page):
                    break

                press(game, ["a"], frames[0] if i == len(path) - 1 else settle)
                opened += 1

            if opened < len(path):
                for _ in range(opened):
                    press(game, ["b"], settle)

                continue

            if not path:
                game.call("step", {"frames": frames[0], "clock": "ingame", "timeout_s": 120}, 135)

            shot(game, game.target_dir, f"pause-{frames[0]:06d}", False)

            for prev, frame in zip(frames, frames[1:]):
                game.call("step", {"frames": frame - prev, "clock": "ingame", "timeout_s": 120}, 135)
                shot(game, game.target_dir, f"pause-{frame:06d}", False)

            for _ in path:
                press(game, ["b"], settle)

    session(out, {"ROGUESQ_BOOT_TARGET": f"level:{level}"}, body, speed, os.path.join(out, "pause.rec"))


def wait_nav(game, pattern, from_start=False):

    line = game.wait_log(f"{pattern}|{NAV_STUCK}", timeout_s=120, from_start=from_start)["line"]

    if "stuck" in line:
        raise RuntimeError(f"nav sequence stuck: {line}")


def step_setting(game, key, value):
    """Step a setting until it reads `value` (a slider is set directly)."""

    for _ in range(16):
        if game.call("setting", {})[key]["value"] == value:
            return

        try:
            game.call("setting", {"key": key})
        except Exception as e:
            if "slider" not in str(e):
                raise

            game.call("setting", {"key": key, "value": value})

    raise RuntimeError(f"{key} did not return to {value}")


def change_chain(specs, at, settle=30):
    """Shots for several setting changes in one mission: change i is applied at at + 60i, shot `settle` frames later, changed back and shot again.
    The control run (specs = [CONTROL] * n) shoots the same frames without changing anything, for the visual leak check."""

    shots = []
    original = {}

    for i, spec in enumerate(specs):
        keys = [] if spec == CONTROL else spec.split("+")
        t = at + i * 2 * settle

        def apply(game, keys=keys):

            values = game.call("setting", {})

            for key in keys:
                original[key] = values[key]["value"]
                game.call("setting", {"key": key})

        def restore(game, keys=keys):

            for key in reversed(keys):
                step_setting(game, key, original[key])

        shots.append((t + settle, f"_{spec}", apply))
        shots.append((t + 2 * settle, f"_{spec}_restored", restore))

    return shots


def boot_run(out, clocks, speed):
    """The power-on sequence in one launch with no boot target: each {clock: [frames]} entry of the manifest's [boot], in order, held with its own
    pause_at (a step after a hold lands late on the cutscene clock) and shot as <clock>-<frame>."""

    def body(game):

        enter(game, os.path.join(out, "boot"))

        for clock, frames in clocks.items():
            for frame in frames:
                game.call("pause_at", {"clock": clock, "frame": frame, "timeout_s": 240}, 255)
                shot(game, game.target_dir, f"{clock.replace('.', '_')}-{frame:06d}", False)
                game.call("resume")

    session(out, {"ROGUESQ_CINE_FASTFWD": "0"}, body, speed)


def level_chain(out, ids, frames, speed, pause_pages=(), pause_skip=(), pause_level=None, record_name="levels.rec", isolate=False):
    """Every level in one launch: each mission is held for its shots, then aborted to SELECT LEVEL and the next one started (ROGUESQ_NAV_CHAIN); level
    pause_level also has its pause settings pages cycled (pause_settings_cycle). A level that fails is skipped and the chain relaunched at the one after it."""

    remaining = list(ids)

    while remaining:
        done = []

        def body(game, levels=list(remaining)):

            for i, level in enumerate(levels):
                enter(game, os.path.join(out, f"level{level:02d}"))

                # A mission that ends on its own (won or lost) before its shots are done is not a failure: the nav walks its results to the next level.
                try:
                    hold(game, "ingame",[(f, "", None) for f in frames], True, after_restart=i > 0)

                    if pause_pages and level == pause_level:
                        pause_settings_cycle(game, frames[-1] + 30, pause_pages, pause_skip)
                except MissionEnded as e:
                    with open(os.path.join(game.target_dir, "ended.txt"), "w", encoding="utf-8") as f:
                        f.write(str(e) + "\n")

                done.append(level)

                if i + 1 < len(levels):
                    game.call("nav", {"next_level": levels[i + 1]})

        env = {"ROGUESQ_BOOT_TARGET": f"abort:{remaining[0]}", "ROGUESQ_NAV_CHAIN": "1", "ROGUESQ_LS_EACH_MISSION": "1"}
        session(out, env, body, speed, os.path.join(out, record_name), isolate=isolate)
        remaining = remaining[len(done) + 1:]


def hold_nav(game, frames, after):
    """Shoot frames of the "nav" clock (game frames since the path's final A press); after = the clock's restart count before that press, None for the first."""

    params = {"clock": "nav", "frame": frames[0], "timeout_s": 120}

    if after is not None:
        params["after"] = after

    game.call("pause_at", params, 135)
    shot(game, game.target_dir, f"nav-{frames[0]:06d}", False)

    for prev, frame in zip(frames, frames[1:]):
        game.call("step", {"frames": frame - prev, "clock": "nav", "timeout_s": 120}, 135)
        shot(game, game.target_dir, f"nav-{frame:06d}", False)

    game.call("resume")


def menu_folder(path):

    return "menu_" + path.lower().replace("/", "__").replace(" ", "_").replace("*", "")


def menu_chain(out, paths, frames, speed, cheats=""):
    """Every menu path in one launch: back to the main menu between paths, and any setting a path pressed put back first.
    Shots count from the final A press, and ROGUESQ_MENU_FIXED pins the backdrop and the animation timing, so menu shots repeat exactly. A failed path is skipped and the chain relaunched."""

    remaining = list(paths)

    while remaining:
        done = []

        def body(game, todo=list(remaining)):

            snapshot = game.call("setting", {})

            for i, path in enumerate(todo):
                enter(game, os.path.join(out, menu_folder(path)))

                try:
                    if i == 0:
                        hold_nav(game, frames, None)
                    else:
                        current = game.call("setting", {})

                        for key, v in snapshot.items():
                            if current[key]["value"] != v["value"]:
                                step_setting(game, key, v["value"])

                        after = game.call("frame_info")["restarts"].get("nav", 0)
                        game.call("nav", {"menu": path})
                        hold_nav(game, frames, after)
                except Exception:
                    missing = next((line for line in game.log_tail(60).splitlines() if "[nav] stuck: no entry" in line), None)

                    if missing is None:
                        raise

                    # A page this platform's menu lacks (RAY TRACING without ray queries) is skipped, not failed; the chain relaunches at the next path.
                    with open(os.path.join(game.target_dir, "skipped.txt"), "a", encoding="utf-8") as f:
                        f.write(f"menu {path}: not on this platform's menu ({missing.strip()})\n")

                    return

                done.append(path)

        session(out, {"ROGUESQ_BOOT_TARGET": f"menu:{remaining[0]}", "ROGUESQ_CHEATS": cheats}, body, speed)
        remaining = remaining[len(done) + 1:]


def cutscene_chain(out, cheats, viewer_path, frames, speed):
    """Every cutscene in one launch: the DIRECTOR unlock (ROGUESQ_CHEATS) makes AT THE MOVIES play them all in a row; each is shot and named by its place in that order.
    Ends when no further cutscene starts or the viewer gives way to the attract demos. Frames past a cutscene's end are not shot (the hold would land in the next one)."""

    def body(game):

        # The viewer takes over before the nav sees a menu change, so "path done" never comes: wait for its parent page, then hold from the next cutscene start.
        enter(game, os.path.join(out, "cutscene_viewer"))
        parent = viewer_path.split("/")[-2]
        wait_nav(game, rf"\[nav\] menu: selected {re.escape(parent)} \(\d+ frames\)$", from_start=True)
        info = game.call("frame_info")

        # restarts leaves out a clock's first start, so with no cutscene yet (the intro skipped) the first movie would count as 0.
        base = info["restarts"].get("cutscene", 0) if "cutscene" in info["clocks"] else -1

        while True:
            end = None

            for k, frame in enumerate(frames):
                if end is not None and frame >= end:
                    break

                info = game.call("frame_info")
                restart = k == 0 and "cutscene" in info["clocks"]

                if k == 0 and info["state"] == "menu.main":
                    print("viewer done: menu.main", flush=True)

                    return

                try:
                    held = game.call("pause_at", {"clock": "cutscene", "frame": frame, "timeout_s": 60, "next": restart}, 75)
                except Exception as e:
                    if "timeout" in str(e) and k == 0:
                        print("viewer done: no cutscene started within 60 s", flush=True)

                        return

                    raise

                # After the last movie the viewer returns to the main menu, which later idles into the attract demos (DEMO_ACTIVE, bit 5 of gGameSettings+0x10).
                state = game.call("frame_info")["state"]

                if state == "menu.main" or struct.unpack(">I", read(game, 0x80130B50, 4))[0] & 0x20:
                    print(f"viewer done: {state}", flush=True)
                    game.call("resume")

                    return

                # gCurrentCutsceneFile (0x800B1904) +0x44 is the end frame; the game stops 0xA short of it.
                if end is None:
                    end = struct.unpack(">I", read(game, struct.unpack(">I", read(game, 0x800B1904, 4))[0] + 0x44, 4))[0] - 0xA

                seq = held["picture"]["restarts"].get("cutscene", 0) - base
                enter(game, os.path.join(out, f"cutscene_seq_{seq:02d}"))
                shot(game, game.target_dir, f"cutscene-{frame:06d}", False)
                game.call("resume")

    # A menu boot target fast-forwards every cinematic (for the boot intro), which would skip through the viewer too.
    env = {"ROGUESQ_BOOT_TARGET": f"menu:{viewer_path}", "ROGUESQ_CHEATS": cheats, "ROGUESQ_CINE_FASTFWD": "0"}
    session(out, env, body, speed)

    # The viewer folder only holds what a failure before the first cutscene leaves.
    viewer = os.path.join(out, "cutscene_viewer")

    if os.path.isdir(viewer) and not os.listdir(viewer):
        os.rmdir(viewer)


def run(args):

    with open(os.path.join(HERE, "manifest.toml"), "rb") as f:
        m = tomllib.load(f)

    global config, platform

    config = PLATFORMS[args.platform]
    platform = args.platform

    # The emulator's 4 cores starve the MCP bridge at 16x (no ping reply in 10 s); 4x keeps it answering.
    speed = args.speed or (4 if platform == "android" else 16)
    out = os.path.join(OUT, args.tag, args.platform)
    started = time.time()
    run_sections = "all" if args.sections == ",".join(SECTIONS) else args.sections
    runs_path = os.path.join(out, "runs.json")
    before = {}

    # Each section's time from the latest run that played it whole; a --filter run plays only part of one, so it shows no estimate.
    for r in load_json(runs_path) if os.path.exists(runs_path) and not args.filter else []:
        if r.get("sectionSeconds") and not r.get("filter"):
            before.update(r["sectionSeconds"])

    PROGRESS.update(started=started, sections=[s for s in RUN_ORDER if s in args.sections.split(",")], reached={}, before=before)
    record_run(out, {"started": started, "sections": run_sections, "filter": args.filter})
    stage(args.build)
    sections = args.sections.split(",")

    for name in (COMBOS_SEEN, COMBOS_MISSING):
        if os.path.exists(os.path.join(out, name)):
            os.remove(os.path.join(out, name))

    wanted = (lambda name: any(f in name for f in args.filter.split(",")))

    def one_level(level, shots, pause_pages=(), folder="level"):

        def body(game):

            enter(game, os.path.join(out, f"{folder}{level:02d}"))
            hold(game, "ingame",shots, True)

            if pause_pages:
                pause_settings_cycle(game, shots[-1][0] + 30, pause_pages, m["levels"].get("pause_skip", ()))

        session(out, {"ROGUESQ_BOOT_TARGET": f"level:{level}"}, body, speed, os.path.join(out, "level.rec"))

    if "boot" in sections and wanted("boot"):
        boot_run(out, m["boot"], speed)

    # Level 20 (CHICKEN) skips the front end, so it can't be reached from SELECT LEVEL and gets a launch of its own.
    if "levels" in sections:
        ids = [i for i in m["levels"]["ids"] if wanted(f"level{i:02d}")]
        chain = [i for i in ids if i != 20]
        # The pause settings pages are cycled once, in the run's first level: the other levels' shots check the level itself.
        pause_pages = m["levels"].get("pause_pages", ())
        level_args = (m["levels"]["frames"], speed, pause_pages, m["levels"].get("pause_skip", ()), ids[0] if ids else None)

        # On Windows two games, each in its own copy of the game folder, play half the levels at once; the MCP runs a second game only there.
        if platform == "windows" and len(chain) > 1:
            halves = [chain[:len(chain) // 2], chain[len(chain) // 2:]]
            threads = [threading.Thread(target=level_chain, args=(out, half, *level_args, f"levels_{n}.rec", True)) for n, half in enumerate(halves)]

            for t in threads:
                t.start()

            for t in threads:
                t.join()
        elif chain:
            level_chain(out, chain, *level_args)

        if 20 in ids:
            one_level(20, [(f, "", None) for f in m["levels"]["frames"]], pause_pages if ids[0] == 20 else ())

    # Per level: the control run, then all visual changes, then all sim changes, each one launch.
    if "changes" in sections:
        c = m["changes"]
        n = max(len(c["visual"]), len(c["sim"]))

        for level in [i for i in c["levels"] if wanted(f"level{i:02d}")]:
            for specs in ([CONTROL] * n, c["visual"], c["sim"]):
                one_level(level, change_chain(specs, c["at"]), folder="changes_level")

    if "menus" in sections:
        paths = [p for p in m["menus"]["paths"] if wanted(menu_folder(p))]

        if paths:
            menu_chain(out, paths, m["menus"]["frames"], speed, m["menus"].get("cheats", ""))

    if "pause" in sections:
        p = m["pause"]
        pages = [page for page in p["pages"] if wanted(f"pause_{p['level']}_{page}")]

        if pages:
            pause_chain(out, p["level"], p["at"], pages, p["frames"], speed)

    # Without the passcode, one launch per cutscene frame: the cutscene clock runs on wall time, so a step after a hold lands late.
    if "cutscenes" in sections:
        cs = m["cutscenes"]

        if cs.get("cheats"):
            cutscene_chain(out, cs["cheats"], cs["viewer_path"], cs["frames"], speed)
        else:
            for scene in cs["ids"]:
                name = f"cutscene_{scene.replace(',', '_')}"

                for frame in cs["frames"] if wanted(name) else []:
                    def cutscene_body(game, name=name, frame=frame):

                        enter(game, os.path.join(out, name))
                        hold(game, "cutscene", [(frame, "", None)], False)

                    session(out, {"ROGUESQ_BOOT_TARGET": f"cutscene:{scene}"}, cutscene_body, speed)

    # WSL's frame rates go through Dozen onto Direct3D 12, so they say little about Linux, and its relaunch per preset was a third of the run; --sections perf still runs it.
    if "perf" in sections and not (platform == "linux" and WINDOWS and args.sections == ",".join(SECTIONS)):
        p = m["perf"]

        for level in p["levels"]:
            for preset in p["presets"]:
                if wanted(f"perf_level{level:02d}_{preset}"):
                    perf_run(out, level, preset, p["at"], p["seconds"])

    # shortcut: the host's own game or Android (dumpsys), add an ssh reader when the Pi or WSL needs it.
    if "memory" in sections and (platform in ("windows", "android") or (platform == "linux" and not WINDOWS)):
        mem = m["memory"]

        # --filter memory_level<id> loops that one level instead, a few minutes, for a check before a commit.
        if wanted("memory_chain"):
            memory_run(out, "memory_chain", mem["levels"], mem["rounds"], mem["at"], speed)
        else:
            for level in mem["levels"]:
                if wanted(f"memory_level{level:02d}"):
                    memory_run(out, f"memory_level{level:02d}", [level], mem["loops"], mem["at"], speed)

        if platform == "windows" and wanted(f"vram_level{mem['vram_level']:02d}"):
            vram_run(out, mem["vram_level"], speed)

    if "camera" in sections:
        cam = m["camera"]

        for run_spec in cam["runs"]:
            if not wanted(f"camera_level{run_spec['level']:02d}_craft{run_spec['craft']:02d}"):
                continue

            for rate in cam["rates"]:
                camera_run(out, run_spec["level"], run_spec["craft"], run_spec.get("cheats", ""), run_spec.get("at", cam["at"]), rate, cam, speed)

    # The released Windows package's mods, so Windows only.
    if "old_mods" in sections and platform == "windows":
        release = m["old_mods"]["release"]

        if wanted(f"old_mods_{release}"):
            old_mods_run(out, release, m["old_mods"].get("skip", []), speed)

    # Android's mods are packed into the APK, so desktop builds only.
    if "all_mods" in sections and platform != "android":
        runs = [r for r in m["all_mods"]["runs"] if wanted(f"all_mods_{os.path.dirname(r['rec'])}")]

        if runs:
            all_mods_run(out, args.build, runs, speed)

    # Drops use a build of a mod from the released Windows package, so Windows only.
    if "drops" in sections and platform == "windows" and wanted("drops"):
        drops_run(out, args.build, m["old_mods"]["release"])

    if "demos" in sections and wanted("demos"):
        demos_run(out, m["demos"]["frames"])

    if "surround" in sections and wanted("surround"):
        surround_run(out, args.build, m["surround"], speed)

    if "audio" in sections:
        for spec in m["audio"]["runs"]:
            if wanted(f"audio_{spec['name']}"):
                audio_run(out, spec, speed)

    if "sliders" in sections:
        s = m["sliders"]

        if wanted(f"slider_{s['name']}"):
            for rate in s["rates"]:
                slider_run(out, s, rate, speed)

    if "achievements" in sections and platform == "windows":
        runs = [r for r in m["achievements"]["runs"] if wanted(achievement_folder(r))]

        if runs:
            achievements_run(out, runs, args.build, speed)

    report_combos(out)

    finished = time.time()

    record_run(out, {"started": started, "finished": finished, "seconds": round(finished - started), "sections": run_sections, "filter": args.filter,
                     "sectionSeconds": section_seconds(finished)})
    print(f"run took {format_duration(finished - started)}")


def record_run(out, entry):
    """Adds this run to <out>/runs.json, or replaces its own entry (same start) once it finishes. A run that dies keeps its start and no finish."""

    path = os.path.join(out, "runs.json")
    runs = [r for r in (load_json(path) if os.path.exists(path) else []) if r["started"] != entry["started"]]

    os.makedirs(out, exist_ok=True)

    with open(path, "w") as f:
        json.dump(runs + [entry], f, indent=1)


def format_duration(seconds):
    return f"{int(seconds) // 3600}:{int(seconds) % 3600 // 60:02d}:{int(seconds) % 60:02d}"


def report_combos(out):
    """Writes the combinations the run drew that tools/d3d11/shader_combos.txt lacks to shader_combos_missing.txt, in the list's own format."""

    seen_path = os.path.join(out, COMBOS_SEEN)

    if not os.path.exists(seen_path):
        return

    def lines(path):

        with open(path, encoding="utf-8") as f:
            return {line.strip().upper() for line in f if line.strip()}

    seen = lines(seen_path)
    missing = sorted(seen - lines(SHIPPED_COMBOS))

    with open(os.path.join(out, COMBOS_MISSING), "w", encoding="utf-8") as f:
        f.writelines(line + "\n" for line in missing)

    print(f"shader combos: {len(seen)} drawn, {len(missing)} not in tools/d3d11/shader_combos.txt (listed in {COMBOS_MISSING})")


def private_bytes(pid):
    """The process's committed private memory (PrivateUsage) less the write-combined pages, which are the GPU driver's own pool: it grows and shrinks by
    tens of MB between missions on D3D12 and Vulkan alike and would hide a leak. RT64's GPU allocations still count.
    On Linux, resident plus swapped memory (Rss + Swap), which counts the GPU memory the process has mapped."""

    if not WINDOWS:
        with open(f"/proc/{pid}/smaps_rollup") as f:
            fields = dict(line.split()[:2] for line in f if line.split()[0] in ("Rss:", "Swap:"))

        return (int(fields["Rss:"]) + int(fields["Swap:"])) * 1024

    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [(n, ctypes.c_size_t) for n in (
            "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage", "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
            "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage", "PrivateUsage")]

    class Region(ctypes.Structure):
        _fields_ = [("BaseAddress", ctypes.c_void_p), ("AllocationBase", ctypes.c_void_p), ("AllocationProtect", wintypes.DWORD), ("PartitionId", wintypes.WORD),
                    ("RegionSize", ctypes.c_size_t), ("State", wintypes.DWORD), ("Protect", wintypes.DWORD), ("Type", wintypes.DWORD)]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.VirtualQueryEx.argtypes = [wintypes.HANDLE, ctypes.c_void_p, ctypes.POINTER(Region), ctypes.c_size_t]
    kernel32.VirtualQueryEx.restype = ctypes.c_size_t
    handle = kernel32.OpenProcess(0x400, False, pid)

    if not handle:
        raise RuntimeError(f"could not open pid {pid}")

    try:
        c = Counters()
        c.cb = ctypes.sizeof(c)

        if not kernel32.K32GetProcessMemoryInfo(wintypes.HANDLE(handle), ctypes.byref(c), c.cb):
            raise RuntimeError(f"GetProcessMemoryInfo failed for pid {pid}")

        write_combined = 0
        addr = 0
        r = Region()

        # MEM_COMMIT, MEM_PRIVATE and PAGE_WRITECOMBINE.
        while kernel32.VirtualQueryEx(wintypes.HANDLE(handle), ctypes.c_void_p(addr), ctypes.byref(r), ctypes.sizeof(r)):
            if (r.State == 0x1000) and (r.Type == 0x20000) and (r.Protect & 0x400):
                write_combined += r.RegionSize

            addr = (r.BaseAddress or 0) + r.RegionSize

        return c.PrivateUsage - write_combined
    finally:
        kernel32.CloseHandle(wintypes.HANDLE(handle))


def game_memory(game):
    """The game's memory in bytes: private_bytes for a game on this machine, the app's total PSS from dumpsys meminfo on Android."""

    if platform != "android":
        return private_bytes(game.proc.pid)

    m = re.search(r"TOTAL PSS:\s+(\d+)", adb(game.proc.serial, "shell", "dumpsys", "meminfo", ANDROID_PACKAGE).stdout)

    if not m:
        raise RuntimeError("no TOTAL PSS in dumpsys meminfo")

    return int(m.group(1)) * 1024


def gpu_of(log_path):
    """The graphics API, GPU and driver version the game's [gfx] line names, so a baseline taken on other hardware or another driver is told apart."""

    with open(log_path, "rb") as f:
        m = re.search(rb'\[gfx\] graphics API: \S+ -> (\S+) \(.*?\), GPU "(.*?)"(?:, driver (0x[0-9a-fA-F]+))?', f.read())

    return {"api": m.group(1).decode(), "gpu": m.group(2).decode("utf-8", "replace"), "driver": m.group(3) and m.group(3).decode()} if m else None


def gpu_mem_mb(log_path):
    """RT64's GPU allocations in MB on the log's last [gpu-mem] line, summed over its local heaps (D3D12 "local blocks=", Vulkan "heapN(local) blocks="), or None."""

    with open(log_path, "rb") as f:
        lines = re.findall(rb"\[gpu-mem\] state=.*", f.read())

    found = re.findall(rb"local\)? blocks=\S+ allocs=\d+/([\d.]+)MB", lines[-1]) if lines else []

    return sum(float(v) for v in found) if found else None


def other_gpu(cur_data, base_data):
    """The note for a baseline taken with another graphics API, GPU or driver ("" when they match or either run predates the record)."""

    a = base_data.get("gpu")
    b = cur_data.get("gpu")

    if not a or not b or a == b:
        return ""

    return f", baseline on {a['gpu']} {a['api']} driver {a['driver']}"


def memory_run(out, folder, levels, rounds, at, speed):
    """One launch that plays every level in `levels` in turn, `rounds` times over, through the nav chain, reading the game's private bytes on mission frame
    `at` of each into <folder>/memory.json (one list per round, a value per level). A leak shows as the same level using more each round. RT64's GPU
    memory and the GPU and driver are recorded beside them, for information."""

    path = os.path.join(out, folder, "memory.json")

    def body(game):

        enter(game, os.path.dirname(path))
        samples = []
        gpu_mb = []

        for r in range(rounds):
            samples.append([])
            gpu_mb.append([])

            for i, level in enumerate(levels):
                game.call("pause_at", {"clock": "ingame", "frame": at, "timeout_s": 240, "next": r > 0 or i > 0}, 255)
                samples[-1].append(game_memory(game))
                gpu_mb[-1].append(gpu_mem_mb(game.log_path))

                with open(path, "w") as f:
                    json.dump({"at": at, "levels": levels, "rounds": samples, "gpu_rounds": gpu_mb, "gpu": gpu_of(game.log_path)}, f, indent=1)

                print(f"memory round {r + 1}/{rounds} level {level}: {samples[-1][-1] / 2**20:.0f} MB, GPU {gpu_mb[-1][-1]} MB", flush=True)
                game.call("resume")

                following = levels[i + 1] if i + 1 < len(levels) else levels[0] if r + 1 < rounds else None

                if following is not None:
                    game.call("nav", {"next_level": following})

    env = {"ROGUESQ_BOOT_TARGET": f"abort:{levels[0]}", "ROGUESQ_NAV_CHAIN": "1", "ROGUESQ_LS_EACH_MISSION": "1", "ROGUESQ_LOG_GPU_MEM": "1"}
    session(out, env, body, speed, os.path.join(out, "memory.rec"))


def vram_run(out, level, speed):
    """One launch at MSAA 8X from the boot through `level` and back to SELECT LEVEL, recording the GPU memory allocated as the mission ends into vram_level<id>/vram.json.
    A growth check can't see targets kept for every screen the session drew (bounded, 3.5 GB at 8X by the first mission, issue #88), so this one measures size."""

    target = os.path.join(out, f"vram_level{level:02d}")

    def body(game):

        enter(game, target)

        # Each wait is capped at 120 s, so it waits again while the run is still on its way.
        for _ in range(10):
            try:
                game.wait_log(r"\[nav\] abort complete", 120, from_start=True)
                break
            except Exception as e:
                if "no log line matched" not in str(e):
                    raise

        with open(game.log_path, "rb") as f:
            lines = f.read().decode("utf-8", "replace").splitlines()

        mission_end = [re.search(r"local blocks=\S+ allocs=\d+/([\d.]+)MB", line) for line in lines if "[gpu-mem] state=menu.results" in line]

        if not mission_end or mission_end[0] is None:
            raise RuntimeError("no [gpu-mem] line at the results screen")

        with open(os.path.join(target, "vram.json"), "w") as f:
            json.dump({"msaa": 8, "missionEndMB": float(mission_end[0].group(1)), "gpu": gpu_of(game.log_path)}, f, indent=1)

    session(out, {"ROGUESQ_BOOT_TARGET": f"abort:{level}", "ROGUESQ_LOG_GPU_MEM": "1"}, body, speed, settings={"antialiasing": 8})


def achievement_folder(run_spec):
    return "achievements_" + run_spec["rec"].split("/")[0] + ("_gold_save" if run_spec.get("gold_save") else "")


def recording_header(path):
    """The key=value lines above a recording's --- line."""

    header = {}

    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("---"):
                break

            if "=" in line:
                key, value = line.strip().split("=", 1)
                header[key] = value

    return header


def achievements_run(out, runs, build, speed):
    """Replays each mission recording and writes to achievements_<folder>/achievements.json the RecompLauncher events and speedrun boards the game sends after
    the mission starts and, with RS64_RA_LOGIN naming a login.json, the RetroAchievements set's triggers. A replay keeps the mod spectating, so nothing reaches the account."""

    login = os.environ.get("RS64_RA_LOGIN", "")
    ra = os.path.isfile(login)
    mods_json = os.path.join(STAGE, "mods.json")
    login_copy = os.path.join(STAGE, "mod_data", RA_MOD, "login.json")
    mod_dir = os.path.join(STAGE, "mods", RA_MOD)
    gold_nrm = os.path.join(STAGE, "mods", GOLD_MOD + ".nrm")

    # Always Gold Medals, so every finished mission also checks its gold achievement.
    shutil.copy2(os.path.join(BUILDS, build, "mods", GOLD_MOD + ".nrm"), gold_nrm)
    extra = [GOLD_MOD]

    if ra:
        shutil.copytree(os.path.join(BUILDS, build, "mods", RA_MOD), mod_dir)
        os.makedirs(os.path.dirname(login_copy), exist_ok=True)
        shutil.copy2(login, login_copy)
        extra.append(RA_MOD)
    else:
        print("achievements: RecompLauncher events only, RS64_RA_LOGIN names no login.json", flush=True)

    with open(mods_json, "w") as f:
        json.dump({"enabled_mods": MOD_IDS + extra, "mod_order": MOD_IDS + extra}, f, indent=4)

    try:
        for run_spec in runs:
            path = os.path.join(RECORDINGS, run_spec["rec"])
            header = recording_header(path)
            target = os.path.join(out, achievement_folder(run_spec))

            def body(game, target=target, rec=run_spec["rec"], level=int(header["level"])):

                enter(game, target)
                game.wait_log(r"\[ls\] replaying", 120, from_start=True)

                # The active save slot (0x8013A611), as loading the recording's pilot from its slot sets it. This empty profile would otherwise get it at the
                # debrief, in the frame the medal changes, which the set's gold achievements read as a save load and skip.
                game.call("rdram_write", {"addr": 0x8013A611, "hex": f"{int(header.get('slot', 0)):02x}"})

                # gold_save: every other story level's medal (0x80130B1C + level) gold, so this debrief lifts the rank through every rank achievement.
                if run_spec.get("gold_save"):
                    game.call("rdram_write", {"addr": 0x80130B1C, "hex": "".join("00" if i == level else "03" for i in range(19))})

                # Each wait is capped at 120 s, so it waits again while the mission is still playing.
                for _ in range(10):
                    try:
                        game.wait_log(r"\[ls\] session ended", 120, from_start=True)
                        break
                    except Exception as e:
                        if "no log line matched" not in str(e):
                            raise

                # Only the 19 story levels end in a debrief; the bonus levels (CHICKEN) go straight back to the main menu.
                game.call("pause_at", {"clock": "menu.results" if level < 19 else "menu.main", "frame": 60, "timeout_s": 120}, 255)

                with open(game.log_path, "rb") as f:
                    lines = f.read().decode("utf-8", "replace").splitlines()

                # Writing the recording's pilot before the mission can trip a medal achievement, which no player's own load does.
                start = next((i for i, line in enumerate(lines) if "[ls] replaying" in line), len(lines))
                found = [re.search(r'\[ra\] (?:trigger|unlocked) "(.*?)"', line) for line in lines[start:]]
                before = [re.search(r'\[ra\] (?:trigger|unlocked) "(.*?)"', line) for line in lines[:start]]

                # A rank the save already held is sent marked (earlier), so a player who reached it before the achievements existed still gets it.
                events = [re.search(r"\[launcher\] event=(\S+)( \(earlier\))?$", line) for line in lines[start:]]
                boards = [re.search(r"\[launcher\] lboard=(\d+):", line) for line in lines[start:]]

                # The medal the debrief awarded (0x80130B1C + level, 3 = gold), so a missing gold achievement shows whether the run earned it.
                medal = read(game, 0x80130B1C + level, 1)[0]
                data = {"rec": rec, "level": level, "medal": medal, "launcher": [m.group(1) for m in events if m and not m.group(2)],
                        "earlier": [m.group(1) for m in events if m and m.group(2)], "boards": [int(m.group(1)) for m in boards if m]}

                if ra:
                    data.update({"triggered": [m.group(1) for m in found if m], "before": [m.group(1) for m in before if m]})

                with open(os.path.join(target, "achievements.json"), "w") as f:
                    json.dump(data, f, indent=1)

            env = {"ROGUESQ_BOOT_TARGET": f"level:{header['level']},{header['craft']}", "ROGUESQ_LS_REPLAY": path, "ROGUESQ_LS_KEEP_RUNNING": "1",
                   "ROGUESQ_LS_CLEAR_MEDAL": "1", "ROGUESQ_LS_GOD": "0", "ROGUESQ_LOG_LAUNCHER": "1"}
            session(out, env, body, speed)
    finally:
        os.remove(gold_nrm)

        if ra:
            os.remove(login_copy)
            shutil.rmtree(mod_dir, ignore_errors=True)

        with open(mods_json, "w") as f:
            json.dump({"enabled_mods": MOD_IDS, "mod_order": MOD_IDS}, f, indent=4)


def memory_growth(samples):
    """Median MB per loop that private bytes grow from the third loop on (the first two fill caches), or None below four loops.
    A leak grows every loop; the GPU allocator keeping a block it added (~64 MB, once, on the hangar visit that outgrows its blocks) is one step and leaves the median alone."""

    steps = sorted(b - a for a, b in zip(samples[2:], samples[3:]))

    if not steps:
        return None

    mid = len(steps) // 2
    median = steps[mid] if len(steps) % 2 else (steps[mid - 1] + steps[mid]) / 2

    return median / 2**20


def chain_growth(rounds):
    """Median MB that private bytes grow per mission played: a level's growth from one round of the chain to the next, over every level, divided by the
    missions a round plays, leaving out the first round (it fills caches); None below three rounds. The GPU allocator's one ~64 MB step lands on one level and
    leaves the median alone. Per mission, so MEMORY_GROWTH_MB means what it does for one level's loops."""

    if len(rounds) < 3:
        return None

    steps = sorted(b - a for prev, last in zip(rounds[1:], rounds[2:]) for a, b in zip(prev, last))
    mid = len(steps) // 2

    return (steps[mid] if len(steps) % 2 else (steps[mid - 1] + steps[mid]) / 2) / 2**20 / len(rounds[0])


def memory_summary(data):
    """A memory.json's (growth MB, end MB): a chain of rounds over the levels, or one level's loops; growth None when too few rounds or loops."""

    if "rounds" in data:
        last = [v for r in data["rounds"] for v in r][-1:] or [0]

        return chain_growth(data["rounds"]), last[0] / 2**20

    samples = data.get("private_bytes") or [0]

    return memory_growth(samples), samples[-1] / 2**20


def perf_run(out, level, preset, at, seconds):
    """One launch with a repo video preset merged over the pinned profile: run at 16x to mission frame `at` to line the runs up, then at real speed for `seconds` and RT64's last
    120 frame times read into perf_level<id>_<preset>/perf.json."""

    with open(os.path.join(REPO, "video-presets", preset, "roguesq_video.json"), encoding="utf-8") as f:
        settings = json.load(f)

    def body(game):

        enter(game, os.path.join(out, f"perf_level{level:02d}_{preset}"))
        game.call("pause_at", {"clock": "mission", "frame": at, "timeout_s": 240, "speed": 16}, 255)
        shot(game, game.target_dir, f"mission-{at:06d}", True)
        game.call("resume")

        # A wall-clock wait is right here: the frame times are of the real-speed run, not of any one frame.
        time.sleep(seconds)

        times = game.call("frame_times")

        with open(os.path.join(game.target_dir, "perf.json"), "w") as f:
            json.dump({**{k: times[k] for k in ("present", "renderer_cpu", "renderer_gpu") if k in times}, "gpu": gpu_of(game.log_path)}, f, indent=1)

    session(out, {"ROGUESQ_BOOT_TARGET": f"level:{level}", "ROGUESQ_FIXED_STEP": "0"}, body, 1, settings=settings)


PLAYER_POS = 0x80137DC0


def camera_distance(game):
    """Distance from the drawn camera's world position to player 1's craft, and the craft's position."""

    cam = struct.unpack(">I", read(game, CAMERA_PTR, 4))[0]

    if not ptr_ok(cam):
        return None, None

    c = struct.unpack(">3f", read(game, cam + 0x4C, 12))
    p = struct.unpack(">3f", read(game, PLAYER_POS, 12))

    return sum((a - b) ** 2 for a, b in zip(c, p)) ** 0.5, p


def camera_run(out, level, craft, cheats, at, rate, spec, speed):
    """One launch of `craft` on `level` with the game logic at `rate` fps: from mission second `at`, each phase {name, buttons, seconds} holds its buttons
    and samples the camera-to-craft distance ten times a game second, then every frame over its last spec["settle"] seconds, whose samples are kept. Results
    for each rate are merged into camera_level<id>_craft<id>/camera.json, so the 30 and 240 fps runs can be compared, and every sample into camera_trace.json."""

    path = os.path.join(out, f"camera_level{level:02d}_craft{craft:02d}", "camera.json")

    def body(game):

        enter(game, os.path.dirname(path), rate == spec["rates"][0])
        game.call("pause_at", {"clock": "mission", "frame": round(at * rate), "timeout_s": 240}, 255)
        chunk = max(1, rate // 10)
        result = {}
        trace = []
        frame = 0

        for phase in spec["phases"]:
            name, buttons, seconds = phase["name"], phase["buttons"], phase["seconds"]

            if buttons:
                game.call("press", {"buttons": buttons, "frames": 0})

            samples = []
            craft = []
            total = round(seconds * rate)
            settle_from = total - round(spec["settle"] * rate)
            done = 0

            # Ten samples a game second, then every frame over the kept last `settle` seconds, where jitter from one frame to the next shows.
            while done < total:
                n = 1 if done >= settle_from else min(chunk, settle_from - done)

                game.call("step", {"frames": n, "clock": "mission", "timeout_s": 120}, 135)
                done += n
                frame += n

                distance, pos = camera_distance(game)

                if distance is None:
                    continue

                trace.append([round(frame / rate, 4), round(distance, 5), name])

                if done > settle_from:
                    samples.append(distance)
                    craft.append(pos)

            if buttons:
                game.call("release")

            # A craft that stops moving has left flight (a level's end sequence frames it with its own camera), so the phase measures nothing.
            if len(set(craft)) <= 1:
                result[name] = None
                continue

            result[name] = {"mean": sum(samples) / len(samples), "min": min(samples), "max": max(samples)}

        data = load_json(path) if os.path.exists(path) else {}
        data[str(rate)] = result

        with open(path, "w") as f:
            json.dump(data, f, indent=1)

        # [game seconds from `at`, distance, phase] per sample, for the report's chart.
        trace_path = os.path.join(os.path.dirname(path), "camera_trace.json")
        traces = load_json(trace_path) if os.path.exists(trace_path) else {}
        traces[str(rate)] = trace

        with open(trace_path, "w") as f:
            json.dump(traces, f)

    # The fresh pilot's hangar does not show every craft the level approves, so the boot takes the level's own craft and the mission flies the forced one.
    env = {"ROGUESQ_BOOT_TARGET": f"level:{level}", "ROGUESQ_FORCE_CRAFT": str(craft)}

    if cheats:
        env["ROGUESQ_CHEATS"] = cheats

    session(out, env, body, speed, settings={"targetFramerate": rate, "frameInterpolation": False})


# image_diff results by file pair, reused while both files keep their times and sizes (smoke.py serve compares again on every page load).
DIFF_CACHE = {}


def image_diff(a, b, diff_path=None):

    stamp = tuple((s.st_mtime_ns, s.st_size) for s in (os.stat(a), os.stat(b)))
    hit = DIFF_CACHE.get((a, b))

    if hit and hit[0] == stamp and (hit[1] == 0 or not diff_path or os.path.exists(diff_path)):
        return hit[1]

    pct = image_diff_uncached(a, b, diff_path)
    DIFF_CACHE[(a, b)] = (stamp, pct)

    return pct


def image_diff_uncached(a, b, diff_path):

    # Most pairs are byte-identical, which needs no decoding.
    if os.path.getsize(a) == os.path.getsize(b):
        with open(a, "rb") as fa, open(b, "rb") as fb:
            if fa.read() == fb.read():
                return 0.0

    ia = Image.open(a).convert("RGB")
    ib = Image.open(b).convert("RGB")

    if ia.size != ib.size:
        return 100.0

    d = ImageChops.difference(ia, ib)
    bands = d.split()
    m = ImageChops.lighter(ImageChops.lighter(bands[0], bands[1]), bands[2]).point(lambda v: 255 if v > PIXEL_DELTA else 0)
    over = m.histogram()[255]

    if diff_path and over:
        os.makedirs(os.path.dirname(diff_path), exist_ok=True)
        Image.composite(Image.new("RGB", ia.size, (255, 0, 255)), ImageChops.multiply(ib, Image.new("RGB", ib.size, (90, 90, 90))), m).save(diff_path, compress_level=1)

    return 100.0 * over / (ia.size[0] * ia.size[1])


# Per target kind: the most pixels (percent) that may change by more than PIXEL_DELTA (None = not compared), and the sidecar fields that must match.
# Menus (ROGUESQ_MENU_FIXED, nav clock) match exactly. In missions and their pause pages enemies and wingmen drift from run to run (the AT-ST bonus level's probe
# droids wander at random) and RT shading shifts edges, measured up to 2.24%, so wingmen and npcs are not compared and the picture catches what is visible.
# Cutscenes match except animated water and ground textures and subtitles, which follow the voice stream (measured up to 15%), so their limit only catches a
# wrong camera, scene or model.
RULES = {
    "boot": (0.05, ["state"]),
    "level": (2.5, ["state", "player", "camera"]),
    "changes": (2.5, ["state", "player", "camera"]),
    "cutscene": (20, ["state"]),
    "menu": (0.05, ["state"]),
    "pause": (0.05, ["state"]),
    # Real-speed runs: the picture follows the wall clock, only perf.json is compared (PERF_SLOWER).
    "perf": (None, ["state"]),
}
STAT_FIELDS = ["player", "camera"]
# Game units the player or camera may sit from the other run's spot (measured up to 0.09).
POS_TOL = 1.0


def stat_same(k, a, b):
    """Whether sidecar field k matches, with player and camera positions within POS_TOL."""

    a, b = a.get(k), b.get(k)

    if k == "camera" and a and b:
        return math.dist(a, b) <= POS_TOL

    if k == "player" and a and b and a.get("pos") and b.get("pos"):
        return {**a, "pos": None} == {**b, "pos": None} and math.dist(a["pos"], b["pos"]) <= POS_TOL

    return a == b
# A preset whose average frame time grew by more than this fraction fails.
PERF_SLOWER = 0.15

# Level names by gCurrentLevel, for the report.
LEVEL_NAMES = {0: "Ambush at Mos Eisley", 1: "Rendezvous on Barkhesh", 2: "The Search for the Nonnah", 3: "Defection at Corellia", 4: "Liberation of Gerrard V",
               5: "The Jade Moon", 6: "Imperial Construction Yards", 7: "Assault on Kile II", 8: "Rescue on Kessel", 9: "Prisons of Kessel",
               10: "Battle Above Taloraan", 11: "Escape from Fest", 12: "Blockade on Chandrila", 13: "Raid on Sullust", 14: "Moff Seerdon's Revenge",
               15: "The Battle of Calamari", 16: "Beggar's Canyon", 17: "The Death Star Trench Run", 18: "The Battle of Hoth", 20: "Chicken"}

# Craft names by the craft id (PlayerCraft).
CRAFT_NAMES = ["X-wing", "Y-wing", "A-wing", "V-wing", "Snowspeeder", "Millennium Falcon", "TIE Interceptor", "T-16 Skyhopper", "Naboo Starfighter"]

# A shot in the run with none in the baseline: shown as new, not failed.
NEW_SHOT = "new, not in the baseline"
# A memory run whose private bytes grow by more than this per replay of its level (the median, memory_growth) fails.
MEMORY_GROWTH_MB = 16
# A VRAM run whose GPU memory at the end of its mission (MSAA 8X, 1280x720) is over this fails: about 1200 MB, and 3100 MB with earlier screens' targets kept.
VRAM_MISSION_MB = 1500
# A craft's chase camera fails when its mean distance in a phase at any frame rate differs from the 30 fps run's by more than this fraction.
CAMERA_SPREAD = 0.05
# A pause slider fails when its byte after a hold at any frame rate is more than this far from the 30 fps run's.
SLIDER_SPREAD = 1
# An audio run fails when the fraction of its windows with sound moves this much from the baseline's, its mean loudness this fraction, or its longest
# quiet stretch grows this many seconds.
AUDIO_LOUD_SPREAD = 0.1
AUDIO_RMS_SPREAD = 0.25
AUDIO_QUIET_S = 1.0

# SOUND TEST surround: the largest jump in bearing between quarter seconds (a mirrored rear pair jumps 90-180), and the front share it must pass (above it and below 100 minus it).
SURROUND_MAX_JUMP = 60.0
SURROUND_REACH = 90.0


def load_json(path):

    with open(path) as f:
        return json.load(f)


def visual_leaks(run_dir, visual):
    """A visual-only change must leave the game exactly where the unchanged control run is at the same frames."""

    problems = {}

    for root, _, files in os.walk(run_dir):
        for name in files:
            spec = next((v for v in visual if name.endswith((f"_{v}.json", f"_{v}_restored.json"))), None)

            if spec is None:
                continue

            frame = name.split("_", 1)[0]
            control = os.path.join(root, f"{frame}_{CONTROL}{'_restored' if name.endswith('_restored.json') else ''}.json")

            if not os.path.exists(control):
                continue

            a = load_json(control)
            b = load_json(os.path.join(root, name))
            moved = [k for k in STAT_FIELDS if not stat_same(k, a, b)]

            if moved:
                problems[os.path.relpath(os.path.join(root, name[:-5] + ".png"), run_dir)] = f"{spec} moved the game ({', '.join(moved)})"

    return problems


def compare_rows(baseline, tag, platform):
    """The comparison of one run against the baseline as (base folder, run folder, rows); each row is (path, pixels changed, failing problems, known problems)."""

    with open(os.path.join(HERE, "manifest.toml"), "rb") as f:
        manifest = tomllib.load(f)

    visual = manifest["changes"]["visual"]
    known = [k for k in manifest.get("known", []) if platform in ([k["platform"]] if isinstance(k["platform"], str) else k["platform"])]
    base = os.path.join(OUT, baseline, platform)
    cur = os.path.join(OUT, tag, platform)
    leaks = visual_leaks(cur, visual)
    rows = []

    # The image pairs are diffed in parallel first, so the walk below reads them from the cache.
    pairs = []

    for root, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if not d.startswith("_")]
        pairs += [os.path.relpath(os.path.join(root, n), base) for n in files if n.endswith(".png")]

    pairs = [rel for rel in pairs if os.path.exists(os.path.join(cur, rel))]

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda rel: image_diff(os.path.join(base, rel), os.path.join(cur, rel), os.path.join(cur, "_diff", rel)), pairs))

    for root, dirs, files in os.walk(base):
        dirs[:] = [d for d in dirs if not d.startswith("_")]

        for name in sorted(files):
            if not name.endswith(".png"):
                continue

            rel = os.path.relpath(os.path.join(root, name), base)
            other = os.path.join(cur, rel)
            kind = next(k for k in RULES if rel.startswith(k))
            limit, fields = RULES[kind]
            problems = []
            pct = None

            if not os.path.exists(other):
                problems.append("not in this run, only in the baseline")
            else:
                pct = image_diff(os.path.join(base, rel), other, os.path.join(cur, "_diff", rel))

                if limit is not None and pct > limit:
                    problems.append(f"pixels {pct:.3f}% > {limit}%")

                ja = load_json(os.path.join(base, rel[:-4] + ".json"))
                jb = load_json(other[:-4] + ".json")
                problems += [f"{k} differs" for k in fields if not stat_same(k, ja, jb)]

            if rel in leaks:
                problems.append(leaks[rel])

            rows.append((rel, pct, problems))

    for root, dirs, files in os.walk(cur):
        dirs[:] = [d for d in dirs if not d.startswith("_")]

        for name in sorted(files):
            rel = os.path.relpath(os.path.join(root, name), cur)

            if name.endswith(".png") and not os.path.exists(os.path.join(base, rel)):
                rows.append((rel, None, [NEW_SHOT]))

    for root, _, files in os.walk(cur):
        for name in ("error.txt", "faults.txt"):
            if name in files:
                rows.append((os.path.relpath(os.path.join(root, name), cur), None, [name[:-4]]))

    for root, _, files in os.walk(base):
        if "perf.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "perf.json"), base)
        base_data = load_json(os.path.join(base, rel))
        cur_data = load_json(os.path.join(cur, rel)) if os.path.exists(os.path.join(cur, rel)) else {}
        before = base_data.get("present", {}).get("avg")
        after = cur_data.get("present", {}).get("avg")

        if not before or not after:
            rows.append((rel, None, ["missing"]))
            continue

        # Frame rates from another GPU or driver are shown, not judged.
        note = other_gpu(cur_data, base_data)
        slower = (after > before * (1 + PERF_SLOWER)) and not note
        rows.append((f"{rel} ({1000 / before:.0f} -> {1000 / after:.0f} fps{note})", None, [f"frame time +{after / before - 1:.0%}"] if slower else []))

    # A frame rate the baseline has none of is shown as new, like a new shot.
    for root, _, files in os.walk(cur):
        rel = os.path.relpath(os.path.join(root, "perf.json"), cur)

        if "perf.json" in files and not os.path.exists(os.path.join(base, rel)):
            after = load_json(os.path.join(cur, rel)).get("present", {}).get("avg")
            rows.append((f"{rel} ({1000 / after:.0f} fps)" if after else rel, None, [NEW_SHOT] if after else ["no frame times"]))

    # The baseline's growth is shown alongside.
    for root, _, files in os.walk(cur):
        if "memory.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "memory.json"), cur)

        def growth(path):
            return memory_summary(load_json(path))[0] if os.path.exists(path) else None

        after = growth(os.path.join(cur, rel))
        before = growth(os.path.join(base, rel))

        if after is None:
            rows.append((rel, None, ["too few loops"]))
            continue

        # RT64's GPU memory growth and a baseline from other hardware are shown for information only.
        cur_data = load_json(os.path.join(cur, rel))
        base_data = load_json(os.path.join(base, rel)) if os.path.exists(os.path.join(base, rel)) else {}
        gpu_mb = [v for v in cur_data.get("gpu_mb", []) if v is not None]

        if "rounds" in cur_data:
            gpu_rounds = cur_data.get("gpu_rounds", [])
            gpu_growth = chain_growth([[v * 2**20 for v in r] for r in gpu_rounds]) if all(None not in r for r in gpu_rounds) else None
        else:
            gpu_growth = memory_growth([v * 2**20 for v in gpu_mb]) if len(gpu_mb) == len(cur_data["private_bytes"]) else None
        gpu = f", GPU {gpu_growth:+.1f} MB/loop" if gpu_growth is not None else ""
        was = f"{before:+.1f} -> " if before is not None else ""
        rows.append((f"{rel} ({was}{after:+.1f} MB/loop{gpu}{other_gpu(cur_data, base_data)})", None, [f"grows {after:.1f} MB per loop"] if after > MEMORY_GROWTH_MB else []))

    for root, _, files in os.walk(cur):
        if "vram.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "vram.json"), cur)
        cur_data = load_json(os.path.join(cur, rel))
        after = cur_data["missionEndMB"]
        base_path = os.path.join(base, rel)
        base_data = load_json(base_path) if os.path.exists(base_path) else {}
        was = f"{base_data['missionEndMB']:.0f} -> " if base_data else ""
        rows.append((f"{rel} ({was}{after:.0f} MB at MSAA 8X{other_gpu(cur_data, base_data)})", None, [f"{after:.0f} MB, over {VRAM_MISSION_MB} MB"] if after > VRAM_MISSION_MB else []))

    # Achievements are judged against the manifest's list, not the baseline: a run must trigger exactly those.
    expected = {achievement_folder(r): r["expect"] for r in manifest.get("achievements", {}).get("runs", [])}
    launcher_list = load_json(os.path.join(REPO, "recompachievements.json"))
    titles = {a["event"]: a["title"] for a in launcher_list["achievements"]}
    board_ids = {b["id"] for b in launcher_list["leaderboards"]}

    for root, _, files in os.walk(cur):
        if "achievements.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "achievements.json"), cur)
        data = load_json(os.path.join(cur, rel))
        want = expected.get(os.path.basename(root), [])
        got = data.get("triggered")
        problems = [] if got is None else [f"did not trigger {t}" for t in want if t not in got] + [f"triggered {t}" for t in got if t not in want]

        # RecompLauncher: the same titles from the game's own events, and a finished mission posts its level's speedrun board if the list has one.
        # A rank the save already held comes marked earlier: it may stand for an expected title but is no surprise when unlisted.
        sent = [titles.get(e, e) for e in data.get("launcher", [])]
        earlier = [titles.get(e, e) for e in data.get("earlier", [])]
        problems += [f"launcher did not get {t}" for t in want if t not in sent + earlier] + [f"launcher got {t}" for t in sent if t not in want]
        want_boards = [data["level"] + 1] if want and data["level"] + 1 in board_ids else []

        if data.get("boards", []) != want_boards:
            problems.append(f"launcher boards {data.get('boards', [])}, expected {want_boards}")

        rows.append((f"{rel} ({len(sent)} launcher events, {'-' if got is None else len(got)} triggered, medal {data.get('medal', '?')})", None, problems))

    # The chase camera is judged within the current run: each frame rate against the 30 fps run of the same craft.
    for root, _, files in os.walk(cur):
        if "camera.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "camera.json"), cur)
        data = load_json(os.path.join(cur, rel))
        ref = data.get("30")
        problems = []
        cells = []

        if not ref:
            rows.append((rel, None, ["no 30 fps run"]))
            continue

        for rate, phases in sorted(data.items(), key=lambda kv: int(kv[0])):
            for name, r in phases.items():
                if r is None or ref.get(name) is None:
                    problems.append(f"{rate} fps {name}: craft stopped, no flight to measure")
                    continue

                cells.append(f"{name}@{rate} {r['mean']:.2f}")

                if abs(r["mean"] / ref[name]["mean"] - 1) > CAMERA_SPREAD:
                    problems.append(f"{rate} fps {name} {r['mean']:.2f} vs {ref[name]['mean']:.2f} at 30")

        rows.append((f"{rel} ({', '.join(cells)})", None, problems))

    # Sound is judged against the baseline's summary of the same recording.
    for root, _, files in os.walk(cur):
        if "audio.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "audio.json"), cur)
        a = load_json(os.path.join(cur, rel))
        problems = ["silent: no window had sound"] if a["loud"] == 0 else []

        if os.path.exists(os.path.join(base, rel)):
            b = load_json(os.path.join(base, rel))

            if abs(a["loud"] - b["loud"]) > AUDIO_LOUD_SPREAD:
                problems.append(f"sound in {a['loud']:.0%} of the run vs {b['loud']:.0%}")

            if b["rms"] and abs(a["rms"] / b["rms"] - 1) > AUDIO_RMS_SPREAD:
                problems.append(f"loudness {a['rms']} vs {b['rms']}")

            if a["longest_quiet_s"] > b["longest_quiet_s"] + AUDIO_QUIET_S:
                problems.append(f"quiet for {a['longest_quiet_s']} s vs {b['longest_quiet_s']} s")

        rows.append((f"{rel} ({a['seconds']} s, sound {a['loud']:.0%}, rms {a['rms']}, longest quiet {a['longest_quiet_s']} s)", None, problems))

    # Surround is judged on its own: the TIE circling the SOUND TEST camera must move smoothly round the four speakers and reach both the front and the back.
    for root, _, files in os.walk(cur):
        if "surround.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "surround.json"), cur)
        s = load_json(os.path.join(cur, rel))

        if s["channels"] != 4:
            rows.append((rel, None, [f"captured {s['channels']} channels, not 4"]))
            continue

        problems = []

        if s["largest_jump"] > SURROUND_MAX_JUMP:
            problems.append(f"the sound jumped {s['largest_jump']} degrees between quarter seconds")

        if s["front_max"] < SURROUND_REACH or s["front_min"] > 100 - SURROUND_REACH:
            problems.append(f"front share only {s['front_min']}-{s['front_max']}%: it never moved fully front and back")

        if s["rear_lag"] != 0:
            problems.append(f"the rear trails the front by {s['rear_lag']} samples: a sound heard on both sticks to the front")

        rows.append((f"{rel} (largest jump {s['largest_jump']} degrees, front {s['front_min']}-{s['front_max']}%, rear lag {s['rear_lag']})", None, problems))

    # Released mods, drops and demos are judged by what the run found, not against the baseline.
    for root, _, files in os.walk(cur):
        if "mod_set.json" in files:
            data = load_json(os.path.join(root, "mod_set.json"))
            rows.append((f"{os.path.relpath(os.path.join(root, 'mod_set.json'), cur)} ({len(data['mods'])} {data['label']})", None, data["problems"]))

        for name in ("drops.json", "demos.json"):
            if name in files:
                rows.append((os.path.relpath(os.path.join(root, name), cur), None, load_json(os.path.join(root, name))["problems"]))

    # A pause slider is judged within the current run too: each frame rate against the 30 fps run.
    for root, _, files in os.walk(cur):
        if "slider.json" not in files:
            continue

        rel = os.path.relpath(os.path.join(root, "slider.json"), cur)
        data = load_json(os.path.join(cur, rel))
        ref = data.get("30")

        if not ref:
            rows.append((rel, None, ["no 30 fps run"]))
            continue

        problems = [f"{rate} fps {way} {r[way]} vs {ref[way]} at 30" for rate, r in data.items() for way in ("left", "right") if abs(r[way] - ref[way]) > SLIDER_SPREAD]

        if ref["left"] == ref["start"] or ref["right"] == ref["left"]:
            problems.append("the slider did not move at 30 fps")

        rows.append((f"{rel} ({', '.join(f'{rate}: {r['left']} {r['right']}' for rate, r in data.items())})", None, problems))

    return base, cur, [(rel, pct, *split_known(rel, problems, known)) for rel, pct, problems in rows]


def compare(args):

    base, cur, rows = compare_rows(args.baseline, args.tag, args.platform)
    failed = 0
    explained = 0

    for rel, pct, problems, excused in rows:
        failed += bool(problems)
        explained += bool(excused and not problems)
        status = "FAIL" if problems else "new" if any(p == NEW_SHOT for p, _ in excused) else "known" if excused else "ok"
        print(f"{status:5} {rel:60} {'; '.join(problems + [p for p, _ in excused])}")

    report(cur, base, rows)
    print(f"{args.platform}: {failed} of {len(rows)} failed, {explained} known; report: {os.path.join(HERE, 'report', 'report.html')}?run={args.tag}/{args.platform}")

    return failed


def split_known(rel, problems, known):
    """A row's problems as (still failing, [(problem, reason)] explained by a [[known]] entry of the manifest)."""

    path = rel.split(" ")[0].replace("\\", "/")
    failing = []
    excused = []

    for problem in problems:

        # A shot the baseline lacks has nothing to fail against.
        if problem == NEW_SHOT:
            excused.append((problem, "Only in this run; the next baseline will include it"))
            continue

        entry = next((k for k in known
                      if any(fnmatch.fnmatch(path, t) for t in k["targets"])
                      and re.search(k["problem"], problem)
                      and (not k.get("when") or any(re.search(k["when"], p) for p in problems))), None)

        if entry:
            excused.append((problem, entry["reason"]))
        else:
            failing.append(problem)

    return failing, excused


def report(cur, base, rows):
    """Writes the rows to results.js in the run folder, which the report page (tools/debug/smoke/report) loads when opened from disk."""

    data = report_data(cur, base, rows, "", os.path.relpath(base, cur).replace("\\", "/") + "/")

    with open(os.path.join(cur, "results.js"), "w", encoding="utf-8") as f:
        f.write("window.SMOKE_RESULTS = " + json.dumps(data) + ";\n")


def list_runs(with_results):
    """Every run folder (tag, platform) in dumps/smoke, baselines left out; with_results keeps only the compared ones and those with a level performance table."""

    runs = []

    for tag in sorted(os.listdir(OUT)) if os.path.isdir(OUT) else []:
        if tag.startswith("baseline") or not os.path.isdir(os.path.join(OUT, tag)):
            continue

        for platform in sorted(os.listdir(os.path.join(OUT, tag))):
            folder = os.path.join(OUT, tag, platform)

            if not os.path.isdir(folder):
                continue

            has = [n for n in ("results.js", "levelperf.js") if os.path.exists(os.path.join(folder, n))]

            if has or not with_results:
                runs.append({"tag": tag, "platform": platform})

    return runs


def write_index():
    """dumps/smoke/index.js: the runs the report page lists when opened from disk, where it can't read folders itself."""

    os.makedirs(OUT, exist_ok=True)

    with open(os.path.join(OUT, "index.js"), "w", encoding="utf-8") as f:
        f.write("window.SMOKE_RUNS = " + json.dumps(list_runs(True)) + ";\n")


def serve(args):
    """The report page, every run in dumps/smoke and each run compared against the baseline when the page asks (DIFF_CACHE keeps repeat loads quick)."""

    import http.server
    import urllib.parse

    report_dir = os.path.join(HERE, "report")

    class Handler(http.server.SimpleHTTPRequestHandler):

        def log_message(self, *a):

            pass

        # The report's page, script and style change with the tool, so a browser must not keep an old copy.
        def end_headers(self):

            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def send_json(self, value):

            body = json.dumps(value).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def translate_path(self, path):

            path = urllib.parse.unquote(urllib.parse.urlsplit(path).path)

            # /runs/... is dumps/smoke, anything else the report page's own folder.
            root, rest = (OUT, path[len("/runs/"):]) if path.startswith("/runs/") else (report_dir, path.lstrip("/"))
            full = os.path.normpath(os.path.join(root, rest))

            return full if full.startswith(root) else report_dir

        def do_GET(self):

            parts = urllib.parse.urlsplit(self.path)
            query = urllib.parse.parse_qs(parts.query)

            if parts.path == "/":
                self.send_response(302)
                self.send_header("Location", "/report.html" + ("?" + parts.query if parts.query else ""))
                self.end_headers()
            elif parts.path == "/api/runs":
                self.send_json(list_runs(False))
            elif parts.path == "/api/run":
                tag, platform = query["tag"][0], query["platform"][0]
                base, cur, rows = compare_rows(args.baseline, tag, platform)
                perf = os.path.join(cur, "levelperf.js")
                level_perf = None

                if os.path.exists(perf):
                    with open(perf, encoding="utf-8") as f:
                        level_perf = json.loads(f.read().split("=", 1)[1].strip().rstrip(";"))

                self.send_json({"results": report_data(cur, base, rows, "", os.path.relpath(base, cur).replace("\\", "/") + "/"), "levelPerf": level_perf})
            else:
                super().do_GET()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"smoke report at http://127.0.0.1:{args.port}/ (Ctrl+C stops it)", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


def report_data(cur, base, rows, cur_url, base_url):
    """The report page's data for the rows, with picture paths under cur_url (the run folder) and base_url (the baseline folder)."""

    def frame_time(path):

        t = load_json(path).get("frame_times", {}).get("present") if os.path.exists(path) else None

        return t if t and t.get("avg") else None

    results = []

    for rel, pct, problems, excused in rows:
        url = rel.replace("\\", "/")
        row = {"name": url, "pct": pct, "problems": problems, "known": [{"problem": p, "reason": r} for p, r in excused]}

        if url.endswith(".png"):
            t = frame_time(os.path.join(cur, rel[:-4] + ".json"))
            row["baseline"] = f"{base_url}{url}" if os.path.exists(os.path.join(base, rel)) else None
            row["current"] = f"{cur_url}{url}" if os.path.exists(os.path.join(cur, rel)) else None
            row["diff"] = f"{cur_url}_diff/{url}" if os.path.exists(os.path.join(cur, "_diff", rel)) else None
            row["frame_ms"] = t and {"avg": t["avg"], "p99": t["p99"]}

        results.append(row)

    runs_path = os.path.join(cur, "runs.json")

    return {"platform": os.path.basename(cur), "tag": os.path.basename(os.path.dirname(cur)), "made": time.strftime("%Y-%m-%d %H:%M"), "rows": results,
            "speed": speed_tables(cur, base), "runs": load_json(runs_path) if os.path.exists(runs_path) else []}


def speed_tables(cur, base):
    """The perf and memory sections as table rows for the report: each preset's frame rate and each memory run's growth, baseline beside current."""

    def perf_data(folder, name):

        path = os.path.join(folder, name, "perf.json")

        return load_json(path) if os.path.exists(path) else {}

    def present(folder, name):
        return perf_data(folder, name).get("present")

    def memory(folder, name):

        path = os.path.join(folder, name, "memory.json")

        return memory_summary(load_json(path)) if os.path.exists(path) else None

    names = lambda prefix: sorted({n for f in (cur, base) if os.path.isdir(f) for n in os.listdir(f) if n.startswith(prefix)})
    perf = []
    mem = []

    for name in names("perf_"):
        a = present(base, name)
        b = present(cur, name)
        note = other_gpu(perf_data(cur, name), perf_data(base, name))
        slower = bool(a and b and a.get("avg") and b.get("avg") and b["avg"] > a["avg"] * (1 + PERF_SLOWER)) and not note
        fps = lambda t: round(1000 / t["avg"], 1) if t and t.get("avg") else None
        ids = re.match(r"perf_level(\d+)_", name)
        perf.append({"name": name, "level": LEVEL_NAMES.get(int(ids.group(1)), name) if ids else name, "preset": name.rsplit("_", 1)[-1],
                     "baseFps": fps(a), "fps": fps(b), "baseP99": a and a.get("p99"), "p99": b and b.get("p99"), "failed": slower})

    for name in names("memory_"):
        a = memory(base, name)
        b = memory(cur, name)
        mem.append({"name": name, "baseGrowth": a and round(a[0], 1), "growth": b and round(b[0], 1), "endMB": b and round(b[1]),
                    "failed": bool(b and b[0] is not None and b[0] > MEMORY_GROWTH_MB)})

    def found(folder, name, file):

        path = os.path.join(folder, name, file)

        return load_json(path) if os.path.exists(path) else None

    vram = []

    for name in names("vram_"):
        a = found(base, name, "vram.json")
        b = found(cur, name, "vram.json")
        vram.append({"name": name, "baseMB": a and a["missionEndMB"], "mb": b and b["missionEndMB"], "msaa": b and b["msaa"], "failed": bool(b and b["missionEndMB"] > VRAM_MISSION_MB)})

    # Each frame rate's slider values beside the 30 fps run's, which the others must match.
    slider = []

    for name in names("slider_"):
        data = found(cur, name, "slider.json") or {}
        ref = data.get("30")

        for rate, r in data.items():
            off = [way for way in ("left", "right") if ref and abs(r[way] - ref[way]) > SLIDER_SPREAD]
            slider.append({"name": name, "rate": int(rate), "start": r["start"], "left": r["left"], "right": r["right"], "off": off, "failed": bool(off) or not ref})

    surround = []

    for name in names("surround"):
        s = found(cur, name, "surround.json")

        if s:
            surround.append({"name": name, **s})

    # Each craft's chase-camera distance per phase at each rate, beside its 30 fps run's.
    camera = []

    for name in names("camera_"):
        data = found(cur, name, "camera.json") or {}
        ids = re.match(r"camera_level(\d+)_craft(\d+)", name)
        ref = data.get("30", {})

        for phase in ref:
            rates = {rate: data[rate][phase]["mean"] for rate in data if phase in data[rate]}
            spread = max((abs(v / ref[phase]["mean"] - 1) for v in rates.values()), default=0) if ref[phase]["mean"] else 0
            camera.append({"craft": CRAFT_NAMES[int(ids.group(2))] if ids else name, "level": LEVEL_NAMES.get(int(ids.group(1)), name) if ids else "",
                           "phase": phase, "rates": rates, "spread": spread, "failed": spread > CAMERA_SPREAD})

    # Every sample of each craft's runs, for the report's distance charts.
    camera_traces = []

    for name in names("camera_"):
        traces = found(cur, name, "camera_trace.json")
        ids = re.match(r"camera_level(\d+)_craft(\d+)", name)

        if traces and ids:
            camera_traces.append({"craft": CRAFT_NAMES[int(ids.group(2))], "level": LEVEL_NAMES.get(int(ids.group(1)), name), "traces": traces})

    demos = (found(cur, "demos", "demos.json") or {}).get("demos", [])
    drops = (found(cur, "drops", "drops.json") or {}).get("steps", [])

    return {"perf": perf, "memory": mem, "vram": vram, "slider": slider, "surround": surround, "camera": camera, "cameraTraces": camera_traces, "demos": demos, "drops": drops,
            "cameraSpread": CAMERA_SPREAD, "slowerLimit": PERF_SLOWER, "growthLimit": MEMORY_GROWTH_MB,
            "vramLimit": VRAM_MISSION_MB, "sliderSpread": SLIDER_SPREAD, "surroundJump": SURROUND_MAX_JUMP, "surroundReach": SURROUND_REACH}


def main():

    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--tag", default="current")
    r.add_argument("--sections", default=",".join(SECTIONS), help="any of " + ",".join(SECTIONS))
    r.add_argument("--filter", default="", help="only targets whose folder name contains one of these (comma list), e.g. level00 or level16,level17")
    r.add_argument("--build", default="Release", help="build folder to stage the exe from (Debug gives symbolized fault stacks, ~10x slower)")
    r.add_argument("--speed", type=int, help="game speed (default 16, 4 on android)")
    c = sub.add_parser("compare")
    c.add_argument("--baseline", default="baseline")
    c.add_argument("--tag", default="current")

    for p in (r, c):
        p.add_argument("--platforms", default="windows" if WINDOWS else "linux", help="comma list of " + ",".join(PLATFORMS))

    s = sub.add_parser("serve", help="open the report with every run compared live against the baseline")
    s.add_argument("--baseline", default="baseline")
    s.add_argument("--port", type=int, default=8642)
    sub.add_parser("index", help="list the compared runs for the report page opened from disk")
    sub.add_parser("clean", help="delete dumps/smoke")
    args = ap.parse_args()

    if args.cmd == "clean":
        shutil.rmtree(OUT, ignore_errors=True)

        return

    if args.cmd == "serve":
        serve(args)

        return

    if args.cmd == "index":
        write_index()

        return

    platforms = args.platforms.split(",")

    for name in platforms:
        if name not in PLATFORMS:
            sys.exit(f"unknown platform {name}; known: {', '.join(PLATFORMS)}")

        if PLATFORMS[name] is None:
            sys.exit(f"{name} has no launcher yet")

    failed = 0

    for name in platforms:
        args.platform = name

        if args.cmd == "run":
            run(args)
        else:
            failed += compare(args)

    if args.cmd == "compare":
        write_index()

    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
