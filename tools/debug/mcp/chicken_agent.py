"""Plays CHICKEN (the AT-ST level) through the MCP bridge and records the run.

Every tick it reads the target and objective state, a policy picks one move, and code turns the move into stick, head aim and fire.
The policy is plain rules (decide()) or TypeSafe's Jev (key in TYPESAFE_API_KEY or a file it names). Jev picks a movement routine and a focus from
the situation in words; motor() runs them with the same routines the rules use, and the rules play while Jev cannot be reached.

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
# Bolts reach about 19 units, flying about 0.33 units a frame.
FIRE_RANGE = 18.0
BOLT_SPEED = 0.33
# Bolts fly ~0.33 units a frame, so a probe further than this dodges them.
CLOSE_RANGE = 10.0
# Within this many degrees of straight ahead, the guns are already on a target, so it is shot out to full range.
DEAD_AHEAD = 5.0
# The head turns 80 deg each side; past this the body turns instead.
HEAD_LIMIT = 60.0
# Past this the body turns to face the target too, so the head is not left swinging between targets.
BODY_ALIGN = 20.0
GUN_HEIGHT = 0.36
AIR_KINDS = ("Probe", "Driod", "Droid")
TROOP_KIND = "Troop"
# Measured with bolts in flight: guns sit 0.36 above the walker, bolts climb ~2.4 deg at head pitch 0, and 1.0 of pitch input is ~30 deg.
TROOP_AIM_HEIGHT = 0.1
HEAD_PITCH_BIAS = 2.4
SHUTTLE_KIND = "npcShuttleUpdate"
AMBUSH_FROM_SHUTTLE = 3.0
# Lower runs first: the pilots escape if left alone, then whatever shoots the walker (probes most, then turrets, troopers, the combat convoy).
PRIORITY = (("RPil", 0), ("Probe", 1), ("Turret", 2), ("Trooper", 2), ("ConvoyCmbt", 2), ("BunkerDefense", 2), ("BunkerSGen", 3), ("Bunker01", 5), ("Radar", 6))
LAST_PRIORITY = 9
# Priorities below this one are threats (pilots, probes, turrets): chased first and never given up on.
THREATS = 3
LOCAL_RADIUS = 15.0
# Objects within this of each other form one area for the route.
AREA_LINK = 10.0
# Walking pace with A held, and rough frames under fire per kind, from the logs: past the threats, the quickest kill goes first.
WALK_SPEED = 0.007
KILL_FRAMES = (("rpil", 20), ("trooper", 20), ("civilian", 20), ("turret", 50), ("convcgo", 60), ("convoy", 60), ("radar", 90))
KILL_FRAMES_DEFAULT = 120
# The generator stands right behind the bunker its shield covers, so it is shot from the far side.
SHIELD_GEN = "BunkerSGen"
SHIELDED = "Bunker01"
UNDER_SHIELD = (SHIELDED, "BunkerDefense")
SHIELD_KIND = "npcShieldUpdate"
# The convoy parked 7.4 from the dome's center is under it.
SHIELD_RADIUS = 8.5
# Closer than this the bunker's shielded turret, which cannot be hit back, kills the walker (9 and 7 did).
FLANK_SIDE = 12.0
FLANK_BEHIND = 10.0
# A target still standing after this much fire is shielded or out of reach.
STUCK_FRAMES = 300
# Close enough to a walk goal to stop: the walker cannot turn tight enough to reach a point.
ARRIVED = 3.0
# Objective count the mission raises for each pilot that reaches the shuttle.
ESCAPED_COUNT = 3
# Objective count the mission raises for each pilot killed.
KILLED_COUNT = 2
MOVED = 1.0
# Less than this between ticks counts as standing still.
STILL = 0.02


def local_only(targets):
    """While anything is close, the area is cleared before moving on: only threats are chased further."""
    near = [t for t in targets if t["dist"] <= LOCAL_RADIUS]

    if not near:
        return targets

    return near + [t for t in targets if t["dist"] > LOCAL_RADIUS and tier(t["name"]) < THREATS]


def area_route(state):
    """Live objects grouped into areas (chained within AREA_LINK of each other), in the visiting order that walks the least from here."""
    import itertools

    items = [it for it in state["goals"]["items"] if it["state"] == "alive" and priority(it["name"]) != 0]
    groups = []

    for it in items:
        joined = [g for g in groups if any(math.hypot(it["pos"][0] - o["pos"][0], it["pos"][2] - o["pos"][2]) <= AREA_LINK for o in g)]
        merged = [it] + [o for g in joined for o in g]
        groups = [g for g in groups if g not in joined] + [merged]

    centers = [[sum(o["pos"][0] for o in g) / len(g), 0.0, sum(o["pos"][2] for o in g) / len(g)] for g in groups]
    me = state["player"]["pos"]

    def length(order):
        path = [me] + [centers[i] for i in order]
        return sum(math.hypot(b[0] - a[0], b[2] - a[2]) for a, b in zip(path, path[1:]))

    # shortcut: tries every order, fine for CHICKEN's handful of areas; past 7 areas this needs a heuristic.
    best = min(itertools.permutations(range(len(groups))), key=length) if len(groups) <= 7 else sorted(range(len(groups)), key=lambda i: math.hypot(centers[i][0] - me[0], centers[i][2] - me[2]))

    return [{"slots": {o["slot"] for o in groups[i]}, "center": centers[i]} for i in best]


def kill_frames(target):
    """Rough frames to destroy a target from here: the walk into reach plus its usual time under fire."""
    walk = max(0.0, target["dist"] - CLOSE_RANGE) / WALK_SPEED
    kind = target["name"].lower()

    return walk + next((frames for key, frames in KILL_FRAMES if key in kind), KILL_FRAMES_DEFAULT)


def tier(name):
    """Pilots, probes and turrets go strictly first; everything else by the quickest kill."""
    return min(priority(name), THREATS)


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

    # A live objective the slot walk skips (the shield generator, the bunker, pilots waiting at the door) is aimed at where objectives reads it now.
    for it in goals["items"]:
        if it["state"] == "alive" and it["slot"] not in listed:
            me = seen["player"]["pos"]
            flat = math.hypot(it["pos"][0] - me[0], it["pos"][2] - me[2])
            elev = math.degrees(math.atan2(-(it["pos"][1] - me[1]), flat))
            goal_targets.append({"slot": it["slot"], "kind": "placed", "name": it["name"], "dist": it["dist"], "bearing": it["bearing"], "elev": round(elev, 1), "pos": it["pos"]})

    # Fire on anything under the dome (the bunker, its turret, the parked convoy) only hits the shield while its generator stands.
    dome = next((t["pos"] for t in seen["targets"] if t["kind"] == SHIELD_KIND), None)

    if any(t["name"] == SHIELD_GEN for t in goal_targets):
        goal_targets = [t for t in goal_targets if t["name"] == SHIELD_GEN or (t["name"] not in UNDER_SHIELD and not (dome and math.hypot(t["pos"][0] - dome[0], t["pos"][2] - dome[2]) <= SHIELD_RADIUS))]

    shuttle = next((t["pos"] for t in seen["targets"] if t["kind"] == SHUTTLE_KIND), None)

    return {"player": seen["player"], "targets": goal_targets, "goals": goals, "shuttle": shuttle}


def ambush_point(state, bunker_pos):
    """Beside the shuttle on the bunker's side, where the pilots run straight at the guns."""
    sx, sz = state["shuttle"][0], state["shuttle"][2]
    ax, az = bunker_pos[0] - sx, bunker_pos[2] - sz
    n = math.hypot(ax, az) or 1.0

    return [sx + ax / n * AMBUSH_FROM_SHUTTLE, 0.0, sz + az / n * AMBUSH_FROM_SHUTTLE]


def decide(state):
    """One move: ("attack", target), ("walk", bearing) or ("wait", None)."""
    hostile = [t for t in state["targets"] if t["dist"] < 30]
    pilots = [t for t in hostile if priority(t["name"]) == 0]
    items = state["goals"]["items"]
    bunker = next((it for it in items if it["name"] == SHIELDED), None)
    counts = state["goals"]["counts"]
    pilots_left = counts.get(KILLED_COUNT, 0) + counts.get(ESCAPED_COUNT, 0) < sum(priority(it["name"]) == 0 for it in items)

    # From the bunker's fall until the last pilot dies, the walker holds the ambush spot: pilots come out a few at a time.
    if bunker and bunker["state"] != "alive" and pilots_left and not pilots and state.get("shuttle"):
        state["holding"] = True
        bearing, dist = bearing_to(state["player"], ambush_point(state, bunker["pos"]))
        return ("walk", bearing) if dist > ARRIVED else ("wait", None)

    route = [a for a in area_route(state) if a["slots"] - set(state.get("given_up", ()))]

    if not hostile:
        if not route:
            return ("wait", None)

        bearing, dist = bearing_to(state["player"], route[0]["center"])
        return ("walk", bearing) if dist > ARRIVED else ("wait", None)

    # Running pilots before ones standing at the bunker door, which are out of reach, nearest first. Then the first area on the route before the rest, quickest kill first.
    here = route[0]["slots"] if route else set()
    best = min(hostile, key=lambda t: (tier(t["name"]), priority(t["name"]) == 0 and t["slot"] not in state.get("moving", ()), t["slot"] not in here, kill_frames(t) if tier(t["name"]) == THREATS else t["dist"]))

    return ("attack", best)


JEV_URL = "https://api.typesafe.ai/v1/systemone"
# Jev picks one routine on each axis; the motor code runs them together, as in lukaske/jev-doom-agent.
JEV_MOVEMENT = {
    "HOLD": "Stand still; the body turns only if the focus is beyond the head's reach.",
    "APPROACH_FOCUS": "Walk toward the focus until it is within close range.",
    "FLANK_SHIELD": "Walk around the shielded bunker to stand behind its shield generator.",
    "AMBUSH": "Walk to the spot beside the escape shuttle on the bunker's side and wait there for pilots.",
    "NEXT_AREA": "Walk to the first area on the shortest route through the areas that still have objects.",
}
JEV_FOCUS = {
    "THREAT": "The nearest thing that shoots the walker: probe droids, turrets, troopers, the combat convoy vehicle.",
    "PILOT": "The nearest rebel pilot, running ones first.",
    "SHIELD_GENERATOR": "The bunker's shield generator.",
    "BUNKER": "The bunker or its defense turret.",
    "NEAREST": "The nearest remaining object of any kind.",
    "QUICKEST": "The object that can be destroyed soonest, counting the walk to it: troops and civilians fall fast, buildings slowly.",
}
JEV_FACTS = [
    "You command an AT-ST walker. The mission is won by destroying every remaining object.",
    "Probe droids fly and do most of the damage to the walker. Turrets, troopers and the combat convoy vehicle shoot back too. Huts, vaporators, civilians, the radar and the cargo vehicles do not.",
    "While the shield generator stands, the bunker and its defense turret are under a shield: fire at them is wasted. The generator stands right behind the bunker, so it is hit only from behind (FLANK_SHIELD).",
    "Destroying the bunker releases 15 rebel pilots who come out a few at a time and run to the escape shuttle. One that reaches it escapes and the mission is lost.",
    "Ground targets are hit from near range; probes can be hit from medium range.",
]
JEV_DEFAULT_STRATEGY = "Win the mission as fast as possible without losing the walker: never let a pilot escape, waste no time walking back and forth, and clear each area before moving on."
JEV_EVERY = TICK * 5
STALL_FRAMES = 20 * 60


def focus_target(focus, state):
    """The target a focus routine means right now, or None."""
    targets = state["targets"]
    pick = {
        "THREAT": [t for t in targets if priority(t["name"]) in (1, 2)],
        "PILOT": [t for t in targets if priority(t["name"]) == 0],
        "SHIELD_GENERATOR": [t for t in targets if t["name"] == SHIELD_GEN],
        "BUNKER": [t for t in targets if t["name"] in UNDER_SHIELD],
        "NEAREST": targets,
        "QUICKEST": targets,
    }.get(focus, [])

    rank = kill_frames if focus == "QUICKEST" else (lambda t: (priority(t["name"]) == 0 and t["slot"] not in state.get("moving", ()), t["dist"]))

    return min(pick, key=rank) if pick else None


def distance_word(dist):
    return "near" if dist <= CLOSE_RANGE else ("medium" if dist <= FIRE_RANGE else "far")


def direction_word(bearing):
    if abs(bearing) <= 20:
        return "ahead"

    if abs(bearing) >= 100:
        return "behind"

    return "right" if bearing > 0 else "left"


def kind_word(name):
    return name.rstrip("0123456789").rstrip("_abc") or name


def jev_state(state, history, strategy):
    """What Jev sees: the mission's situation in words and buckets, not raw numbers."""
    items = state["goals"]["items"]
    counts = state["goals"]["counts"]
    alive = {it["name"] for it in items if it["state"] == "alive"}
    pilots = [t for t in state["targets"] if priority(t["name"]) == 0]
    bunker = next((it for it in items if it["name"] == SHIELDED), None)
    gen = next((t for t in state["targets"] if t["name"] == SHIELD_GEN), None)
    ambush = state.get("shuttle") and bunker and bearing_to(state["player"], ambush_point(state, bunker["pos"]))[1] <= ARRIVED
    nearby = sorted(state["targets"], key=lambda t: t["dist"])[:8]

    return {
        "strategy": strategy,
        "mission_seconds": round(state["frame"] / 60),
        "facts": JEV_FACTS,
        "walker": {"hp_of_40": state["player"].get("walker_hp"), "under_fire": history["hp_lost"] > 0},
        "mission": {
            "shield_up": SHIELD_GEN in alive,
            "bunker_standing": SHIELDED in alive,
            "pilots_out": len(pilots),
            "pilots_running": sum(t["slot"] in state.get("moving", ()) for t in pilots),
            "pilots_killed": counts.get(KILLED_COUNT, 0),
            "objects_left": len(alive),
        },
        "position": {
            "at_ambush_spot": bool(ambush),
            "behind_shield_generator": bool(gen) and flank_waypoint(state, gen) is None,
            "area_clear": not any(t["dist"] <= LOCAL_RADIUS for t in state["targets"]),
            "areas_left": len(area_route(state)),
        },
        "nearby": [{"object": kind_word(t["name"]), "distance": distance_word(t["dist"]), "direction": direction_word(t["bearing"]), "moving": t["slot"] in state.get("moving", ())} for t in nearby],
        "previous": history["previous"],
        "seconds_since_last_kill": history["since_kill"],
    }


def current_options(state, history):
    """Each option with what it would do right now, so Jev weighs them on the present situation."""
    items = state["goals"]["items"]
    alive = {it["name"] for it in items if it["state"] == "alive"}
    counts = state["goals"]["counts"]
    pilots_total = sum(priority(it["name"]) == 0 for it in items)
    pilots_done = counts.get(KILLED_COUNT, 0) + counts.get(ESCAPED_COUNT, 0)
    pilots = [t for t in state["targets"] if priority(t["name"]) == 0]
    gen = next((t for t in state["targets"] if t["name"] == SHIELD_GEN), None)
    route = area_route(state)
    movement = dict(JEV_MOVEMENT)
    focus = dict(JEV_FOCUS)

    if SHIELD_GEN not in alive:
        movement["FLANK_SHIELD"] += " (The generator is already destroyed, so this does nothing.)"
    elif gen and flank_waypoint(state, gen) is None:
        movement["FLANK_SHIELD"] += " (The walker is already behind it.)"

    if SHIELDED in alive:
        movement["AMBUSH"] += " (The bunker still stands, so no pilots are out yet.)"
    elif pilots_done >= pilots_total:
        movement["AMBUSH"] += " (Every pilot is accounted for, so there is nothing to wait for.)"
    else:
        movement["AMBUSH"] += f" ({len(pilots)} pilots out, {sum(t['slot'] in state.get('moving', ()) for t in pilots)} running.)"

    if route:
        bearing, dist = bearing_to(state["player"], route[0]["center"])
        movement["NEXT_AREA"] += f" ({len(route[0]['slots'])} object{'s' if len(route[0]['slots']) != 1 else ''} there, {distance_word(dist)}, {direction_word(bearing)}.)"
    else:
        movement["NEXT_AREA"] += " (No areas left.)"

    for name in focus:
        t = focus_target(name, state)

        if t is None:
            focus[name] += " (Nothing to focus on.)"
            continue

        seconds = history["fired"].get(t["slot"], 0) // 60
        note = f" (Now: {kind_word(t['name'])}, {distance_word(t['dist'])}, {direction_word(t['bearing'])}"
        note += f", fired at for {seconds} s without a kill" if seconds else ""
        note += ", under the shield, so fire is wasted" if t["name"] in UNDER_SHIELD and SHIELD_GEN in alive else ""
        focus[name] += note + ".)"

    return movement, focus


def jev_decide(state, key, history, strategy):
    """One request, two independent choices: movement and focus. The guns always fire at whatever is in reach."""
    import json
    import urllib.request

    task = "Choose the {} for the next second. Both choices run together, and the guns fire at anything in reach."
    movement, focus = current_options(state, history)
    questions = {
        "movement": {"type": "choice", "instructions": task.format("movement routine"), "criteria": movement},
        "focus": {"type": "choice", "instructions": task.format("target to focus on"), "criteria": focus},
    }
    body = {"model": "jev-latest", "state": jev_state(state, history, strategy), "questions": questions}
    req = urllib.request.Request(JEV_URL, json.dumps(body).encode(), {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})

    with urllib.request.urlopen(req, timeout=20) as r:
        answers = json.load(r)["answers"]

    return {axis: answers[axis]["choice"] for axis in questions}, min(answers[axis]["confidence"] for axis in questions)


def motor(game, state, picks):
    """Runs Jev's three picks with the same routines the rules use."""
    target = focus_target(picks["focus"], state)
    movement = picks["movement"]
    goal = None
    items = state["goals"]["items"]

    if movement == "APPROACH_FOCUS" and target and (target["dist"] > CLOSE_RANGE or abs(target["bearing"]) > BODY_ALIGN):
        goal = target["bearing"]
    elif movement == "HOLD" and target and abs(target["bearing"]) > BODY_ALIGN:
        goal = target["bearing"]
    elif movement == "FLANK_SHIELD":
        gen = next((t for t in state["targets"] if t["name"] == SHIELD_GEN), None)
        waypoint = flank_waypoint(state, gen) if gen else None
        goal = bearing_to(state["player"], waypoint)[0] if waypoint else None
    elif movement == "AMBUSH":
        bunker = next((it for it in items if it["name"] == SHIELDED), None)

        if bunker and state.get("shuttle"):
            bearing, dist = bearing_to(state["player"], ambush_point(state, bunker["pos"]))
            goal = bearing if dist > ARRIVED else None
    elif movement == "NEXT_AREA":
        route = area_route(state)
        bearing, dist = bearing_to(state["player"], route[0]["center"]) if route else (0.0, 0.0)
        goal = bearing if dist > ARRIVED else None

    stick = [max(-0.6, min(0.6, goal / 45.0)), 1.0] if goal is not None else [0.0, 0.0]
    head = aim(target, state)[0] if target else [0.0, 0.0]
    buttons = []

    if target and aim(target, state)[1]:
        buttons = ["b"]
    else:
        passing = passing_target(state)

        if passing:
            head = aim(passing, state)[0]
            buttons = ["b"]

    if stick[1] > 0:
        buttons.append("a")

    game.call("press", {"buttons": buttons, "stick": stick, "head": head, "frames": TICK})
    game.call("step", {"frames": TICK, "clock": "ingame", "timeout_s": 30}, 45)

    return target, bool(target) and "b" in buttons and head == aim(target, state)[0]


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


_passing_slot = [None]


def passing_target(state):
    """What to shoot on the way somewhere: the last one while it stays in reach, else the nearest threat, then the nearest anything, so the head does not swing between targets."""
    near = [t for t in state["targets"] if t["name"] not in (SHIELD_GEN, SHIELDED) and aim(t, state)[1] and abs(t["bearing"]) < HEAD_LIMIT]
    best = min(near, key=lambda t: (tier(t["name"]), t["dist"])) if near else None
    kept = next((t for t in near if t["slot"] == _passing_slot[0]), None)
    pick = kept if kept and tier(kept["name"]) <= tier(best["name"]) else best
    _passing_slot[0] = pick["slot"] if pick else None

    return pick


def aim(target, state):
    """Head aim for a target, and whether it is close enough to shoot."""
    velocity = state.get("velocity", {}).get(target["slot"])

    # A moving target is aimed where it will be when the bolt arrives.
    if velocity:
        flight = target["dist"] / BOLT_SPEED
        ahead = [target["pos"][k] + velocity[k] * flight for k in range(3)]
        bearing, dist = bearing_to(state["player"], ahead)
        target = dict(target, pos=ahead, bearing=bearing, dist=dist)

    elev = gun_elevation(target, state["player"]["pos"])
    air = any(k in target["kind"] for k in AIR_KINDS)

    # Troops are aimed at the body, downward when close; structures with the guns level, since aiming down lands short.
    if TROOP_KIND in target["kind"] or priority(target["name"]) == 0:
        elev = gun_elevation(target, state["player"]["pos"], TROOP_AIM_HEIGHT) - HEAD_PITCH_BIAS
    elif not air:
        elev = max(elev, 0.0)

    # Ground targets are shot only from close range: level fire from near the bolts' reach misses.
    reach = FIRE_RANGE if air or abs(target["bearing"]) < DEAD_AHEAD else CLOSE_RANGE
    head = [max(-1.0, min(1.0, target["bearing"] / 80.0)), max(-1.0, min(1.0, elev / 30.0))]

    return head, abs(target["bearing"]) < 75 and target["dist"] <= reach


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
        bearing, dist = bearing_to(state["player"], ambush_point(state, arg["pos"]))

        if dist > 1.5:
            kind, arg = "walk", bearing

    if kind == "walk":
        stick = [max(-0.6, min(0.6, arg / 45.0)), 1.0]

    if kind == "attack":
        if abs(arg["bearing"]) > BODY_ALIGN or arg["dist"] > CLOSE_RANGE:
            stick = [max(-0.6, min(0.6, arg["bearing"] / 45.0)), 1.0]

        head, in_reach = aim(arg, state)

        if in_reach:
            buttons = ["b"]

    # Long shots at a ground target are free extra damage; only close ones count toward giving up on it.
    on_move = bool(buttons) and (arg["dist"] <= CLOSE_RANGE or any(k in arg["kind"] for k in AIR_KINDS))

    # On the way somewhere, anything already in reach gets shot in passing.
    if not buttons:
        passing = passing_target(state)

        if passing:
            head, _ = aim(passing, state)
            buttons = ["b"]

    # A held walks faster.
    if stick[1] > 0:
        buttons.append("a")

    game.call("press", {"buttons": buttons, "stick": stick, "head": head, "frames": TICK})
    game.call("step", {"frames": TICK, "clock": "ingame", "timeout_s": 30}, 45)

    return on_move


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
    ap.add_argument("--strategy", default=JEV_DEFAULT_STRATEGY, help="how Jev should play, in plain words")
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
        picks, conf, jev_at, jev_target, last_hp = None, 0.0, 0, None, 0
        last_kills, last_kill_frame = -1, start
        committed = None
        fired = {}
        given_at = {}
        last_pos = {}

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
            state["frame"] = frame

            if state["player"].get("walker_hp", 1) <= 0:
                print("[agent] walker destroyed", flush=True)
                break

            if state["goals"]["counts"].get(ESCAPED_COUNT, 0) > 0:
                print(f"[agent] f={frame} a pilot escaped, the full win is gone", flush=True)
                break

            # A given-up target that moves is worth another try: a pilot waiting at the bunker door is out of reach, the same pilot running for the shuttle is not.
            for t in state["targets"]:
                was = given_at.get(t["slot"])

                if was and math.hypot(t["pos"][0] - was[0], t["pos"][2] - was[2]) > MOVED:
                    fired[t["slot"]] = 0
                    del given_at[t["slot"]]
                    print(f"[agent] f={frame} {t['name']} moved, trying again", flush=True)

            state["moving"] = {t["slot"] for t in state["targets"] if t["slot"] in last_pos and math.hypot(t["pos"][0] - last_pos[t["slot"]][0], t["pos"][2] - last_pos[t["slot"]][2]) > STILL}
            state["velocity"] = {t["slot"]: [(t["pos"][k] - last_pos[t["slot"]][k]) / TICK for k in range(3)] for t in state["targets"] if t["slot"] in last_pos}
            last_pos = {t["slot"]: t["pos"] for t in state["targets"]}
            counts = state["goals"]["counts"]
            kills = counts.get(1, 0) + counts.get(KILLED_COUNT, 0)

            if kills != last_kills:
                last_kills, last_kill_frame = kills, frame

            # Nothing died for a while under Jev: the rules play until the next kill.
            stalled = key and frame - last_kill_frame > STALL_FRAMES

            if stalled and frame - last_kill_frame <= STALL_FRAMES + TICK:
                print(f"[agent] f={frame} no kill for {STALL_FRAMES // 60} s, the rules play until the next one", flush=True)

            if key and not stalled:
                untried = [t for t in state["targets"] if fired.get(t["slot"], 0) < STUCK_FRAMES or tier(t["name"]) < THREATS]

                # Targets that took a long fire without dying are left out, until nothing else is left.
                if untried or not fired:
                    state["targets"] = untried
                else:
                    print(f"[agent] f={frame} nothing left, retrying {len(fired)} given-up targets", flush=True)
                    fired.clear()

                hp = state["player"].get("walker_hp", 0)
                focus_alive = jev_target and jev_target["slot"] in {t["slot"] for t in state["targets"]}

                # A fresh decision every 30 frames, or at once when the focus dies.
                if picks is None or frame - jev_at >= JEV_EVERY or (jev_target and not focus_alive):
                    history = {"previous": picks, "hp_lost": last_hp - hp, "since_kill": (frame - last_kill_frame) // 60, "fired": fired}

                    try:
                        picks, conf = jev_decide(state, key, history, args.strategy)
                        print(f"[jev] f={frame} {picks['movement']} / {picks['focus']} conf={conf:.2f}", flush=True)
                    except (OSError, KeyError, ValueError) as e:
                        print(f"[jev] f={frame} call failed: {e}", flush=True)
                        picks, conf = None, 0.0

                    jev_at = frame
                    last_hp = hp

                if picks:
                    if frame % (TICK * 5) < TICK:
                        print(f"[agent] f={frame} hp={hp} jev {picks} counts={state['goals']['counts']}", flush=True)

                    jev_target, on_target = motor(game, state, picks)

                    if on_target:
                        fired[jev_target["slot"]] = fired.get(jev_target["slot"], 0) + TICK

                        if fired[jev_target["slot"]] == STUCK_FRAMES and tier(jev_target["name"]) == THREATS:
                            print(f"[agent] f={frame} giving up on {jev_target['name']}", flush=True)
                    frame += TICK
                    continue

                print(f"[agent] f={frame} FALLBACK to the rules: no answer from Jev", flush=True)

            state["given_up"] = {t["slot"] for t in state["targets"] if fired.get(t["slot"], 0) >= STUCK_FRAMES and tier(t["name"]) == THREATS}
            everything = state["targets"]
            state["targets"] = local_only([t for t in everything if t["slot"] not in state["given_up"]])
            move = decide(state)

            # Nothing else left: everything given up on gets another try from where the walker now stands.
            if move[0] == "wait" and state["given_up"]:
                print(f"[agent] f={frame} nothing left, retrying {len(state['given_up'])} given-up targets", flush=True)
                fired.clear()
                given_at.clear()
                state["given_up"] = set()
                state["targets"] = everything
                move = decide(state)
            live = {t["slot"]: t for t in state["targets"]}
            top = min((tier(t["name"]) for t in live.values() if t["dist"] < 30), default=LAST_PRIORITY)

            # Stay on the chosen target until it dies, is given up on, or something more urgent shows up; holding the ambush spot overrides it.
            if not state.get("holding") and committed in live and tier(live[committed]["name"]) <= top and top > 0:
                move = ("attack", live[committed])

            committed = move[1]["slot"] if move[0] == "attack" else None

            if frame % (TICK * 5) < TICK:
                print(describe(frame, state, move), flush=True)

            if act(game, state, move):
                fired[move[1]["slot"]] = fired.get(move[1]["slot"], 0) + TICK

                if fired[move[1]["slot"]] == STUCK_FRAMES and tier(move[1]["name"]) == THREATS:
                    given_at[move[1]["slot"]] = move[1]["pos"]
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
