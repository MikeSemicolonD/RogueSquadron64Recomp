"""Compare the two recordings of one co-op mission and report where the two worlds differed.

Usage: python compare_coop.py <one side.rec> <other side.rec> [--late-ms 500] [--differ-s 2] [--all]
Differences are listed at the host's mission time, each side's ending at its own. Exits 0 when nothing differs, 1 when something does, 2 when the files can't be compared.
"""
import argparse
import bisect
import os
import struct
import sys

STATE = 4
DAMAGE = 9
NAMES = {3: "goodbye", 5: "mission result", 6: "in or out of the mission", 9: "damage", 10: "life lost", 12: "out of lives", 17: "cutscene skip", 19: "upgrades", 20: "power-up pickup",
         21: "trigger", 22: "walker tripped", 23: "mission camera", 27: "tow cable", 32: "friendly fire hit", 33: "rules", 34: "voice clip"}
RESULTS = {0: "abandoned", 1: "won", 2: "failed", 3: "out of lives"}


class Side:
    """One recording: its header, the clock and mission time of every frame, and the co-op lines."""

    def __init__(self, path):

        self.path = path
        self.head = {}
        self.clock = []
        self.mission = []
        self.events = {k: [] for k in "CNOLHE"}
        elapsed = 0.0

        with open(path, encoding="utf-8") as f:
            lines = f.read().splitlines()

        if not lines or not lines[0].startswith("rs64-ls"):
            raise ValueError(f"{path}: not a recording")

        body = lines.index("---") if "---" in lines else len(lines)
        self.head = dict(ln.split("=", 1) for ln in lines[1:body] if "=" in ln)
        step = 1.0 / int(self.head.get("hz", 30))

        for ln in lines[body + 1:]:
            parts = ln.split()

            if len(parts) < 3:
                continue

            if parts[0] == "T":
                self.clock.append(int(parts[2], 16) / 1e6)
                self.mission.append(elapsed)
            elif parts[0] in self.events:
                self.events[parts[0]].append((int(parts[1]), bytes.fromhex(parts[2])))
            elif parts[0].isdigit():
                dt = [p for p in parts[3:] if p.startswith("t")]
                elapsed += struct.unpack(">f", bytes.fromhex(dt[0][1:]))[0] if dt else step

        if self.head.get("coop") != "1" or not self.clock or not self.events["C"]:
            raise ValueError(f"{path}: not a co-op recording")

        self.role = self.events["C"][0][1][1]
        self.name = "client" if self.role else "host"

    def at(self, frame):
        """The clock on a frame; a line written after the last frame has that frame's."""

        return self.clock[min(frame, len(self.clock) - 1)]

    def mission_at(self, frame):
        """This side's own mission time on a frame."""

        return self.mission[min(frame, len(self.mission) - 1)]

    def linked_until(self):
        """When this side stopped listening: its last frame, or the end of its connection."""

        return self.at(self.events["L"][0][0]) if self.events["L"] else self.clock[-1]


def position_delays(sender, receiver):
    """Each received position's trip, both clocks unadjusted, as (sequence, seconds); ValueError when the files are not one session."""

    sent = {struct.unpack(">I", m[1:5])[0]: sender.at(f) for f, m in sender.events["O"] if m[0] == STATE and len(m) == 5}
    out = []
    known = 0

    for frame, m in receiver.events["N"]:
        if len(m) < 8 or m[1] != STATE:
            continue

        seq = struct.unpack("<I", m[2:6])[0]
        sent_ms = struct.unpack("<I", m[-4:])[0]
        at = sent.get(seq)

        # The message carries the sender's clock, so it fits only the file that sent it.
        if at is None or abs((int(at * 1000) - sent_ms + 2**31) % 2**32 - 2**31) > 2:
            continue

        known += 1
        out.append((seq, receiver.at(frame) - at))

    received = sum(1 for _, m in receiver.events["N"] if len(m) >= 8 and m[1] == STATE)

    if not out or known < received * 0.9:
        raise ValueError(f"these are not the two sides of one mission ({known} of the {received} positions the {receiver.name} received are in the {sender.name}'s file)")

    return out


class Pair:
    """Both sides on the host's clock."""

    def __init__(self, a, b):

        if a.role == b.role:
            raise ValueError(f"both files are the {a.name}'s side")

        self.host, self.client = (a, b) if a.role == 0 else (b, a)
        self.down = position_delays(self.host, self.client)
        self.up = position_delays(self.client, self.host)

        # The quickest trip each way: half their difference is how far apart the clocks are, their sum the best round trip.
        down = min(d for _, d in self.down)
        up = min(d for _, d in self.up)
        self.offset = (down - up) / 2
        self.round_trip = down + up

    def time(self, side, frame):
        """A frame of either side on the host's clock."""

        return side.at(frame) - (self.offset if side is self.client else 0.0)

    def until(self, side):
        return side.linked_until() - (self.offset if side is self.client else 0.0)

    def mission(self, t):
        """The host's mission time in seconds at a time on its clock."""

        i = bisect.bisect_right(self.host.clock, t) - 1

        return self.host.mission[max(i, 0)]


def clock_text(seconds):
    return f"{int(seconds // 60)}:{seconds % 60:04.1f}"


def item_names(pair):

    names = {}

    for side in (pair.host, pair.client):
        for _, m in side.events["H"]:
            if len(m) > 6:
                names.setdefault(struct.unpack("<H", m[:2])[0], m[6:].decode("ascii", "replace"))

    return names


def describe(m, names):

    text = NAMES.get(m[1], f"message type {m[1]}")

    if m[1] == DAMAGE:
        items = [struct.unpack("<Hi", m[4 + 6 * i:10 + 6 * i]) for i in range(m[3])]
        shown = ", ".join(f"{names.get(i, f'unit {i}')} at {hp} health" for i, hp in items[:3])
        text += f" ({shown}{f' and {len(items) - 3} more' if len(items) > 3 else ''})"

    return text


def message_report(pair, late_s):
    """Reliable messages that never arrived or arrived late, as (host clock, text)."""

    out = []
    names = item_names(pair)

    for sender, receiver in ((pair.host, pair.client), (pair.client, pair.host)):
        arrived = {}

        for frame, m in receiver.events["N"]:
            arrived.setdefault(m, []).append(pair.time(receiver, frame))

        start = pair.time(receiver, 0)
        end = pair.until(receiver)

        # shortcut: of two identical messages with one lost, the first is called late and the second lost; number the reliable messages if that ever misleads.
        for frame, m in sender.events["O"]:
            if m[0] == STATE and len(m) == 5:
                continue

            sent = pair.time(sender, frame)
            got = arrived.get(m)

            if got:
                late = got.pop(0) - sent

                if late > late_s and sent >= start:
                    out.append((sent, f"{sender.name}'s {describe(m, names)} arrived {late:.1f} s late"))
            elif start <= sent < end - late_s:
                # Outside that window the other side was still loading, or already done.
                out.append((sent, f"{sender.name}'s {describe(m, names)} never arrived"))

    return out


def differences(a, b, same):
    """The spans (start, end, value a, value b) where two step functions, as sorted (time, value) lists, are not the same; they end with the shorter one's last time."""

    out = []
    times = sorted({t for t, _ in a} | {t for t, _ in b})
    ia = ib = 0
    va = vb = None
    since = None

    for t in times:
        while ia < len(a) and a[ia][0] <= t:
            va = a[ia][1]
            ia += 1

        while ib < len(b) and b[ib][0] <= t:
            vb = b[ib][1]
            ib += 1

        if va is None or vb is None:
            continue

        if same(va, vb):
            if since:
                out.append((since[0], t, since[1], since[2]))

            since = None
        elif since is None:
            since = (t, va, vb)
        else:
            since = (since[0], va, vb)

    if since:
        out.append((since[0], None, since[1], since[2]))

    return out


def health_report(pair, differ_s):
    """Units whose health differed for longer than differ_s of mission time, as (host clock, text). A dead unit's health below 0 counts as 0."""

    sides = []
    names = item_names(pair)
    end = min(pair.until(pair.host), pair.until(pair.client))

    for side in (pair.host, pair.client):
        items = {}

        for frame, m in side.events["H"]:
            i, hp = struct.unpack("<Hi", m[:6])
            items.setdefault(i, []).append((pair.time(side, frame), max(hp, 0)))

        sides.append(items)

    out = []

    for i in sorted(sides[0].keys() & sides[1].keys()):
        for since, until, host_hp, client_hp in differences(sides[0][i], sides[1][i], lambda x, y: x == y):
            stop = end if until is None else min(until, end)
            lasted = pair.mission(stop) - pair.mission(since)

            if lasted > differ_s:
                how_long = "until the end" if until is None or until >= end else f"for {lasted:.1f} s"
                out.append((since, f"{names.get(i, f'unit {i}')} differed {how_long}: {host_hp} health at the host, {client_hp} at the client"))

    return out


def objective_report(pair, differ_s):
    """Spans where the objective flags or counts differed, from the state hashes saved next to the recordings, as (host clock, text). None when a side has no hashes."""

    columns = {"obj_bools": "objective flags", "obj_counts": "objective counts"}
    tables = []
    end = min(pair.until(pair.host), pair.until(pair.client))

    for side in (pair.host, pair.client):
        if not os.path.exists(side.path + ".hash"):
            return None

        with open(side.path + ".hash", encoding="utf-8") as f:
            lines = f.read().splitlines()

        legend = lines[0].split()[1:]
        rows = [ln.split() for ln in lines[1:]]
        rows = [r for r in rows if len(r) == len(legend)]
        tables.append({c: [(pair.time(side, int(r[0])), r[legend.index(c)]) for r in rows] for c in columns if c in legend})

    out = []

    for column, text in columns.items():
        if column not in tables[0] or column not in tables[1]:
            continue

        for since, until, _, _ in differences(tables[0][column], tables[1][column], lambda x, y: x == y):
            stop = end if until is None else min(until, end)
            lasted = pair.mission(stop) - pair.mission(since)

            if lasted > differ_s:
                out.append((since, f"{text} differed {'until the end' if until is None or until >= end else f'for {lasted:.1f} s'}"))

    return out


def connection_lines(pair):

    lines = [f"connection: best round trip {pair.round_trip * 1000:.0f} ms"]

    for delays, sender, receiver in ((pair.down, pair.host, pair.client), (pair.up, pair.client, pair.host)):
        seqs = sorted(s for s, _ in delays)
        expected = seqs[-1] - seqs[0] + 1
        gap = max((b - a - 1 for a, b in zip(seqs, seqs[1:])), default=0)
        lines.append(f"  {sender.name}'s positions: {expected - len(seqs)} of {expected} lost ({100 * (expected - len(seqs)) / expected:.1f}%), at most {gap} in a row")

    return lines


def end_lines(pair):

    lines = []
    results = {}

    for side in (pair.host, pair.client):
        end = side.events["E"][-1] if side.events["E"] else None
        results[side.name] = end[1][0] if end else None
        when = clock_text(side.mission_at(end[0] if end else len(side.clock)))
        lines.append(f"{side.name}: " + (f"mission {RESULTS.get(end[1][0], end[1][0])} at {when}" if end else f"no mission end in the file, it stops at {when}"))

        for frame, m in side.events["L"]:
            lines.append(f"  {'the connection was lost' if m[0] == 0 else 'it went on alone'} at {clock_text(side.mission_at(frame))}")

    return lines, results["host"] is not None and results["client"] is not None and results["host"] != results["client"]


def main(argv):

    ap = argparse.ArgumentParser(description="Compare the two recordings of one co-op mission.")
    ap.add_argument("files", nargs=2, help="the host's and the client's .rec, in either order")
    ap.add_argument("--late-ms", type=float, default=500, help="report a message this late (default 500)")
    ap.add_argument("--differ-s", type=float, default=2, help="report health and objectives that differ for longer (default 2)")
    ap.add_argument("--all", action="store_true", help="list every line instead of the first 20 of each kind")
    args = ap.parse_args(argv[1:])

    try:
        pair = Pair(Side(args.files[0]), Side(args.files[1]))
    except (OSError, ValueError, IndexError, struct.error) as e:
        print(f"UNUSABLE {e}")
        return 2

    for key in ("level", "build"):
        if pair.host.head.get(key) != pair.client.head.get(key):
            print(f"note: the {key} differs: {pair.host.head.get(key)} at the host, {pair.client.head.get(key)} at the client")

    ends, different = end_lines(pair)
    print("\n".join(ends + connection_lines(pair)))

    found = 0
    objectives = objective_report(pair, args.differ_s)
    sections = [("messages", message_report(pair, args.late_ms / 1000)), ("unit health", health_report(pair, args.differ_s)), ("objectives", objectives or [])]

    if different:
        found += 1
        print("DIFFERENT mission results")

    for title, rows in sections:
        if title == "objectives" and objectives is None:
            print("objectives: not compared, a .rec.hash file is missing")
            continue

        rows.sort(key=lambda r: r[0])
        found += len(rows)
        print(f"{title}: {len(rows) or 'no'} difference{'' if len(rows) == 1 else 's'}")

        for t, text in rows if args.all else rows[:20]:
            print(f"  {clock_text(pair.mission(t))}  {text}")

        if len(rows) > 20 and not args.all:
            print(f"  ... {len(rows) - 20} more (--all)")

    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
