import contextlib
import io
import pathlib
import struct
import tempfile
from compare_coop import main

FRAMES = 300
LATENCY = 2
# The client's clock reads this much more than the host's, as on another PC.
CLOCK_APART = 5000.0
DAMAGE = bytes([1, 9, 1, 1]) + struct.pack("<Hi", 0, 50)
TRIGGER = bytes([1, 21, 1, 7, 0, 1])


def _state(seq, clock):
    return bytes([1, 4]) + struct.pack("<I", seq) + bytes([1]) + struct.pack("<I", int(clock * 1000) % 2**32)


def _side(folder, role, extra, result, hashes):
    """One side's file at 30 Hz: its clock, its positions out, the other side's in two frames later, and the extra lines as {frame: [(kind, bytes)]}."""

    clock = lambda r, f: 100.0 + f / 30 + (CLOCK_APART if r else 0.0)
    lines = ["rs64-ls v2", "level=0", "coop=1", "hz=30", "---", f"C 0 01{role:02X}"]

    for f in range(FRAMES):
        lines.append(f"T {f} {int(clock(role, f) * 1e6):016X}")

        if f >= LATENCY:
            lines.append(f"N {f} {_state(f - LATENCY + 1, clock(1 - role, f - LATENCY)).hex().upper()}")

        lines.append(f"O {f} {(bytes([4]) + struct.pack('>I', f + 1)).hex().upper()}")
        lines += [f"{kind} {f} {m.hex().upper()}" for kind, m in extra.get(f, [])]
        lines.append(f"{f} 000000000100 255")

    lines.append(f"E {FRAMES} {result:02X}")
    path = folder / f"{role}.rec"
    path.write_text("\n".join(lines) + "\n")
    (folder / f"{role}.rec.hash").write_text("# frame combined obj_bools obj_counts\n" + "".join(f"{f} 0 {hashes(f)} 0\n" for f in range(FRAMES)))

    return str(path)


def _run(host=None, client=None, results=(1, 1), client_hash=lambda f: "AA"):

    folder = pathlib.Path(tempfile.mkdtemp())
    unit = [("H", struct.pack("<Hi", 0, 100) + b"Probe_Droid")]
    a = _side(folder, 0, {0: unit, **(host or {})}, results[0], lambda f: "AA")
    b = _side(folder, 1, {0: unit, **(client or {})}, results[1], client_hash)
    out = io.StringIO()

    with contextlib.redirect_stdout(out):
        code = main(["compare_coop.py", b, a])

    return code, out.getvalue(), a


def test_matching_pair():
    code, out, _ = _run(host={60: [("O", DAMAGE)]}, client={62: [("N", DAMAGE)]})
    assert code == 0 and "messages: no differences" in out
    assert "best round trip 133 ms" in out


def test_lost_message_and_the_health_it_leaves():
    code, out, _ = _run(host={60: [("O", DAMAGE), ("H", struct.pack("<Hi", 0, 50))]})
    assert code == 1
    assert "0:02.0  host's damage (Probe_Droid at 50 health) never arrived" in out
    assert "Probe_Droid differed until the end: 50 health at the host, 100 at the client" in out


def test_late_message():
    code, out, _ = _run(client={60: [("O", TRIGGER)]}, host={90: [("N", TRIGGER)]})
    assert code == 1 and "client's trigger arrived 1.0 s late" in out


def test_short_differences_are_normal():
    dead = ("H", struct.pack("<Hi", 0, -10))
    code, _, _ = _run(host={60: [dead]}, client={90: [("H", struct.pack("<Hi", 0, 0))]}, client_hash=lambda f: "BB" if 60 <= f < 90 else "AA")
    assert code == 0


def test_objectives_and_results():
    code, out, _ = _run(results=(1, 2), client_hash=lambda f: "BB" if 60 <= f < 150 else "AA")
    assert code == 1 and "DIFFERENT mission results" in out
    assert "objective flags differed for 3.0 s" in out


def test_lost_connection_ends_the_comparison():
    code, out, _ = _run(client={100: [("L", b"\0")]}, host={200: [("O", DAMAGE), ("H", struct.pack("<Hi", 0, 50))]})
    assert code == 0 and "the connection was lost at 0:03.3" in out


def test_unusable_files():
    _, _, one = _run()
    _, _, same = _run()
    with contextlib.redirect_stdout(io.StringIO()):
        assert main(["compare_coop.py", one, same]) == 2
        assert main(["compare_coop.py", one, "missing.rec"]) == 2


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
