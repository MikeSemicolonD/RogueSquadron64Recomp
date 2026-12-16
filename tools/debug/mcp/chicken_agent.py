"""Plays CHICKEN (the AT-ST level) through the MCP bridge and records the run.

Every tick it reads the target and objective state, a policy picks one move, and code turns the move into stick, head aim and fire.
The policy is plain rules (decide()) or TypeSafe's Jev (jev_decide(), key in TYPESAFE_API_KEY or a file it names), with the rules taking over when Jev is unsure.

  python -I tools/debug/mcp/chicken_agent.py --out <new.rec> [--policy rules|jev] [--minutes 10] [--resume <old.rec> <frame>] [--frames N] [--config Release]
"""

import argparse
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rs64_mcp import Game, GameError, MissionEnded  # noqa: E402

TICK = 6
# Bolts reach about 19 units.
FIRE_RANGE = 18.0
# Bolts fly ~0.33 units a frame, so a probe further than this dodges them.
CLOSE_RANGE = 10.0
# The head turns 80 deg each side; past this the body turns instead.
HEAD_LIMIT = 60.0
GUN_HEIGHT = 0.4
AIR_KINDS = ("Probe", "Driod", "Droid")
TROOP_KIND = "Troop"
TROOP_AIM_HEIGHT = 0.3
SHUTTLE_KIND = "npcShuttleUpdate"
AMBUSH_FROM_SHUTTLE = 3.0
# Lower runs first: probes do the damage, the pilots escape if left alone.
PRIORITY = (("RPil", 0), ("Probe", 1), ("Turret", 2), ("BunkerSGen", 3), ("BunkerDefense", 4), ("Bunker01", 5), ("Radar", 6), ("Trooper", 7))
LAST_PRIORITY = 9
# The generator stands right behind the bunker its shield covers, so it is shot from the far side.
SHIELD_GEN = "BunkerSGen"
SHIELDED = "Bunker01"
UNDER_SHIELD = (SHIELDED, "BunkerDefense")
FLANK_SIDE = 12.0
FLANK_BEHIND = 10.0
# A target still standing after this much fire is shielded or out of reach.
STUCK_FRAMES = 300
# Close enough to a walk goal to stop: the walker cannot turn tight enough to reach a point.
ARRIVED = 3.0
# Objective count the mission raises for each pilot that reaches the shuttle.
ESCAPED_COUNT = 3


def priority(name):
    return next((p for key, p in PRIORITY if key.lower() in name.lower()), LAST_PRIORITY)


def gun_elevation(target, me, aim_height=0.0):
    dx = target["pos"][0] - me[0]
    dz = target["pos"][2] - me[2]
    up = -(target["pos"][1] - me[1]) - GUN_HEIGHT + aim_height

    return math.degrees(math.atan2(up, math.hypot(dx, dz)))


def observe(game):
    seen = game.targets(max_dist=60, limit=60)
    goals = game.objectives()
    names = {it["slot"]: it["name"] for it in goals["items"] if it["state"] == "alive"}

    # Only objective objects count toward the win; the shuttle and props are left alone.
    goal_targets = [dict(t, name=names[t["slot"]]) for t in seen["targets"] if t["slot"] in names]
    listed = {t["slot"] for t in goal_targets}

    # A live objective the slot walk skips (the shield generator) is aimed at from its placement.
    for it in goals["items"]:
        if it["state"] == "alive" and it["slot"] not in listed:
            me = seen["player"]["pos"]
            flat = math.hypot(it["pos"][0] - me[0], it["pos"][2] - me[2])
            elev = math.degrees(math.atan2(-(it["pos"][1] - me[1]), flat))
            goal_targets.append({"slot": it["slot"], "kind": "placed", "name": it["name"], "dist": it["dist"], "bearing": it["bearing"], "elev": round(elev, 1), "pos": it["pos"]})

    # Fire on anything under the dome only hits the shield while its generator stands.
    if any(t["name"] == SHIELD_GEN for t in goal_targets):
        goal_targets = [t for t in goal_targets if t["name"] not in UNDER_SHIELD]

    shuttle = next((t["pos"] for t in seen["targets"] if t["kind"] == SHUTTLE_KIND), None)

    return {"player": seen["player"], "targets": goal_targets, "goals": goals, "shuttle": shuttle}


def decide(state):
    """One move: ("attack", target), ("walk", bearing) or ("wait", None)."""
    hostile = [t for t in state["targets"] if t["dist"] < 30]

    if not hostile:
        pending = [it for it in state["goals"]["items"] if it["state"] == "alive" and it["slot"] not in state.get("given_up", ())]
        goal = min(pending, key=lambda it: it["dist"]) if pending else None
        return ("walk", goal["bearing"]) if goal and goal["dist"] > ARRIVED else ("wait", None)

    best = min(hostile, key=lambda t: (priority(t["name"]), urgency(t, state)))

    return ("attack", best)


def urgency(target, state):
    """Lower is sooner: a pilot by its distance left to the shuttle, anything else by its distance from the walker."""
    if priority(target["name"]) == 0 and state.get("shuttle"):
        return math.hypot(target["pos"][0] - state["shuttle"][0], target["pos"][2] - state["shuttle"][2])

    return target["dist"]


JEV_URL = "https://api.typesafe.ai/v1/systemone"
JEV_CANDIDATES = 8
JEV_MIN_CONFIDENCE = 0.5
JEV_FACTS = [
    "You are an AT-ST walker. The mission is won by destroying every listed object.",
    "Probe droids fly and do most of the damage to the walker. Turrets shoot back. Radar dishes, huts, vaporators, civilians and the convoy do not.",
    "BunkerSGen is the bunker's shield generator: the bunker cannot be destroyed while it stands. It stands behind the shielded bunker; picking it walks the AT-ST around the bunker first.",
    "Destroying Bunker01 releases rebel pilots who run to a shuttle; any that reach it escape and the mission cannot be fully won.",
    "Bolts reach about 18 units; dist and bearing are from the walker, bearing in degrees with + to the right.",
]


def jev_decide(state, key):
    import json
    import urllib.request

    hostile = sorted([t for t in state["targets"] if t["dist"] < 30], key=lambda t: t["dist"])[:JEV_CANDIDATES]
    options = {f"t{t['slot']}": f"Attack {t['name']} ({t['kind']}), {t['dist']} units away at bearing {t['bearing']}" for t in hostile}
    options["advance"] = "Walk toward the nearest remaining objective without shooting"
    goals = state["goals"]
    left = [it["name"] for it in goals["items"] if it["state"] != "dead"]
    body = {
        "model": "jev-latest",
        "state": {"facts": JEV_FACTS, "walker_hp_of_40": state["player"].get("walker_hp"), "objects_remaining": left, "in_range": [{k: t[k] for k in ("name", "kind", "dist", "bearing", "elev")} for t in hostile]},
        "questions": {"move": {"type": "choice", "instructions": "Which move gives the AT-ST the best chance of destroying every object without losing the walker or letting pilots escape?", "criteria": options}},
    }
    req = urllib.request.Request(JEV_URL, json.dumps(body).encode(), {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})

    with urllib.request.urlopen(req, timeout=20) as r:
        answer = json.load(r)["answers"]["move"]

    pick = answer["choice"]
    by_key = {f"t{t['slot']}": t for t in hostile}

    if pick in by_key:
        return ("attack", by_key[pick]), answer["confidence"]

    return ("advance", None), answer["confidence"]


def bearing_to(player, point):
    dx = point[0] - player["pos"][0]
    dz = point[2] - player["pos"][2]

    return (math.degrees(math.atan2(dx, dz)) - player["heading"] + 180.0) % 360.0 - 180.0, math.hypot(dx, dz)


def flank_waypoint(state, gen):
    """Where to stand to hit the shield generator: past the shielded bunker that hides it, reached by walking around the bunker's side."""
    bunker = next((it for it in state["goals"]["items"] if it["name"] == SHIELDED and it["state"] == "alive"), None)

    if bunker is None:
        return None

    me = state["player"]["pos"]
    bx, bz = bunker["pos"][0], bunker["pos"][2]
    ax, az = gen["pos"][0] - bx, gen["pos"][2] - bz
    n = math.hypot(ax, az) or 1.0
    ax, az = ax / n, az / n
    px, pz = -az, ax

    # Go round the side the walker is already on.
    if (me[0] - bx) * px + (me[2] - bz) * pz < 0:
        px, pz = -px, -pz

    side = [bx + px * FLANK_SIDE, 0.0, bz + pz * FLANK_SIDE]
    behind = [gen["pos"][0] + ax * FLANK_BEHIND, 0.0, gen["pos"][2] + az * FLANK_BEHIND]
    past = (me[0] - bx) * ax + (me[2] - bz) * az

    if past > n + 2.0:
        return None

    return behind if past > -1.0 or math.hypot(me[0] - side[0], me[2] - side[2]) < 3.0 else side


def act(game, state, move):
    kind, arg = move
    stick = [0.0, 0.0]
    head = [0.0, 0.0]
    buttons = []

    # No fire on the way round: it only hits the shield.
    if kind == "attack" and arg["name"] == SHIELD_GEN:
        waypoint = flank_waypoint(state, arg)

        if waypoint is not None:
            bearing, _ = bearing_to(state["player"], waypoint)
            kind, arg = "walk", bearing

    # The bunker is shot from beside the shuttle, so the pilots it releases run straight at the guns.
    if kind == "attack" and arg["name"] == SHIELDED and state["shuttle"]:
        sx, sz = state["shuttle"][0], state["shuttle"][2]
        ax, az = arg["pos"][0] - sx, arg["pos"][2] - sz
        n = math.hypot(ax, az) or 1.0
        bearing, dist = bearing_to(state["player"], [sx + ax / n * AMBUSH_FROM_SHUTTLE, 0.0, sz + az / n * AMBUSH_FROM_SHUTTLE])

        if dist > 1.5:
            kind, arg = "walk", bearing

    if kind == "walk":
        stick = [max(-0.6, min(0.6, arg / 45.0)), 1.0]

    if kind == "attack":
        bearing = arg["bearing"]

        if abs(bearing) > HEAD_LIMIT or arg["dist"] > CLOSE_RANGE:
            stick = [max(-0.6, min(0.6, bearing / 45.0)), 1.0]

        elev = gun_elevation(arg, state["player"]["pos"])

        # Troops are aimed at the body, downward when close; structures with the guns level, since aiming down lands short.
        if TROOP_KIND in arg["kind"]:
            elev = gun_elevation(arg, state["player"]["pos"], TROOP_AIM_HEIGHT)
        elif not any(k in arg["kind"] for k in AIR_KINDS):
            elev = max(elev, 0.0)

        head = [max(-1.0, min(1.0, bearing / 80.0)), max(-1.0, min(1.0, elev / 30.0))]

        if abs(bearing) < 75 and arg["dist"] <= FIRE_RANGE:
            buttons = ["b"]

    # A held walks faster.
    if stick[1] > 0:
        buttons.append("a")

    game.call("press", {"buttons": buttons, "stick": stick, "head": head, "frames": TICK})
    game.call("step", {"frames": TICK, "clock": "ingame", "timeout_s": 30}, 45)

    return "b" in buttons


def describe(frame, state, move):
    hp = state["player"].get("walker_hp")
    kind, arg = move
    what = f"{arg['name']} d={arg['dist']} b={arg['bearing']} e={arg['elev']}" if kind == "attack" else f"{arg}"
    goals = state["goals"]

    return f"[agent] f={frame} hp={hp} {kind} {what} flags={goals['flags']} counts={goals['counts']}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="recording to write")
    ap.add_argument("--resume", nargs=2, metavar=("REC", "FRAME"), help="replay REC up to FRAME, then play from there")
    ap.add_argument("--frames", type=int, default=6000, help="stop after this ingame frame")
    ap.add_argument("--config", default="Release")
    ap.add_argument("--policy", choices=("rules", "jev"), default="rules")
    ap.add_argument("--minutes", type=float, default=10.0, help="close the game after this long")
    ap.add_argument("--survey", action="store_true", help="print what is in range at the start and stop")
    args = ap.parse_args()
    key = os.environ.get("TYPESAFE_API_KEY", "") if args.policy == "jev" else ""

    # The variable may name a file that holds the key.
    if key and os.path.isfile(key):
        with open(key, encoding="utf-8") as f:
            key = f.read().strip()

    if args.policy == "jev" and not key:
        raise SystemExit("set TYPESAFE_API_KEY for --policy jev")

    env = {"ROGUESQ_BOOT_TARGET": "level:20", "ROGUESQ_AUDIO_GAIN": "0", "ROGUESQ_FAKE_CONTROLLER": "1"}
    start = 1

    if args.resume:
        env["ROGUESQ_LS_REPLAY"] = os.path.abspath(args.resume[0])
        env["ROGUESQ_LS_RESUME"] = args.resume[1]
        start = int(args.resume[1])

    game = Game()
    game.launch(config=args.config, env=env, record=os.path.abspath(args.out), timeout_s=120)
    print(f"[agent] pid {game.proc.pid}, log {game.log_path}", flush=True)

    try:
        game.call("pause_at", {"clock": "ingame", "frame": start, "timeout_s": 240, "speed": 8}, 260)
        frame = start
        jev_move, jev_at = None, 0
        committed = None
        fired = {}

        if args.survey:
            state = observe(game)
            for t in state["targets"]:
                print(t)
            for it in state["goals"]["items"]:
                print(it)
            return

        deadline = time.monotonic() + args.minutes * 60

        while frame < args.frames and time.monotonic() < deadline:
            state = observe(game)

            if state["player"].get("walker_hp", 1) <= 0:
                print("[agent] walker destroyed", flush=True)
                break

            if state["goals"]["counts"].get(ESCAPED_COUNT, 0) > 0:
                print(f"[agent] f={frame} a pilot escaped, the full win is gone", flush=True)
                break

            state["given_up"] = {slot for slot, n in fired.items() if n >= STUCK_FRAMES}
            state["targets"] = [t for t in state["targets"] if t["slot"] not in state["given_up"]]
            move = decide(state)
            live = {t["slot"]: t for t in state["targets"]}
            top = min((priority(t["name"]) for t in live.values() if t["dist"] < 30), default=LAST_PRIORITY)

            # Stay on the chosen target until it dies, is given up on, or something more urgent shows up.
            # Pilots are re-picked every tick, the one nearest the shuttle first.
            if committed in live and priority(live[committed]["name"]) <= top and top > 0:
                move = ("attack", live[committed])
            elif key and jev_move and jev_move[0] == "advance" and frame - jev_at < TICK * 5:
                move = decide(dict(state, targets=[]))
            elif key:
                try:
                    jev_move, conf = jev_decide(state, key)
                    jev_at = frame
                    print(f"[jev] f={frame} {jev_move[0]} {jev_move[1]['name'] if jev_move[0] == 'attack' else ''} conf={conf:.2f} (rules: {move[1]['name'] if move[0] == 'attack' else move[0]})", flush=True)

                    # An unsure pick goes to the rules.
                    if conf >= JEV_MIN_CONFIDENCE and jev_move[0] == "attack":
                        move = jev_move
                    elif conf >= JEV_MIN_CONFIDENCE:
                        move = decide(dict(state, targets=[]))
                    else:
                        jev_move = None
                except (OSError, KeyError, ValueError) as e:
                    print(f"[jev] f={frame} call failed, using the rules: {e}", flush=True)
                    jev_move = None

            committed = move[1]["slot"] if move[0] == "attack" else None

            if frame % (TICK * 5) < TICK:
                print(describe(frame, state, move), flush=True)

            if act(game, state, move):
                fired[move[1]["slot"]] = fired.get(move[1]["slot"], 0) + TICK

                if fired[move[1]["slot"]] == STUCK_FRAMES:
                    print(f"[agent] f={frame} giving up on {move[1]['name']}", flush=True)

            frame += TICK

        print(f"[agent] end f={frame} {describe(frame, observe(game), ('wait', None))}", flush=True)
    except MissionEnded as e:
        print(f"[agent] mission ended: {e}", flush=True)
    except GameError as e:
        print(f"[agent] stopped: {e}", flush=True)
    finally:
        game.close()


if __name__ == "__main__":
    main()
