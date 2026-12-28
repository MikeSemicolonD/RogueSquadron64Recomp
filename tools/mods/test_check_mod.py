"""python tools/mods/test_check_mod.py"""
import io
import json
import pathlib
import sys
import tempfile
import warnings
import zipfile
from check_mod import BLOCK, LOOK, check_path

PE = b"MZ" + bytes(0x3A) + (0x40).to_bytes(4, "little") + b"PE\0\0" + bytes(64)
MOD = json.dumps({"id": "m", "version": "1.0.0"})


def _zip(files):
    out = io.BytesIO()

    with warnings.catch_warnings(), zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        warnings.simplefilter("ignore")

        for name, data in files:
            z.writestr(name, data)

    return out.getvalue()


def _check(data, name="mod.zip"):
    with tempfile.TemporaryDirectory() as d:
        path = pathlib.Path(d) / name
        path.write_bytes(data)
        return check_path(str(path))


def _expect(level, word, files, name="mod.zip"):
    report = _check(_zip(files), name)
    assert report.level == level, report.found
    assert any(word in reason for reason in report.reasons(level)), report.found


def _libs(name):
    return json.dumps({"id": "m", "native_libraries": {name: ["rs64_mod_init"]}})


def test_asset_mod_is_clean():
    files = [("m/mod.json", MOD), ("m/assets/pl_crafts/xwing_HOB.bps", b"BPS1"), ("m/assets/level/a/preview", b"MZ" + bytes(80)), ("m/thumb.png", b"\x89PNG")]
    assert _check(_zip(files)).found == {}


def test_paths_outside_the_folder():
    for name in ("../evil.txt", "m/../../evil.txt", "..\\evil.txt", "/etc/evil.txt", "C:/evil.txt"):
        _expect(BLOCK, "outside the mod's folder", [(name, b"x")])


def test_trust_list():
    _expect(BLOCK, "trusted libraries", [("shipped_libraries.txt", b"")])


def test_disguised_programs():
    _expect(BLOCK, "disguised", [("m/thumb.png", PE)])
    _expect(BLOCK, "disguised", [("m/assets/xwing_HOB", b"\x7fELF" + bytes(80))])
    _expect(BLOCK, "named like", [("m/readme.txt.exe", PE)])
    _expect(BLOCK, "hidden characters", [("m/photo\u202egnp.exe", PE)])
    assert _check(PE + _zip([("mod.json", MOD)])).level == BLOCK


def test_native_libraries():
    _expect(LOOK, "native library", [("m/mod.json", _libs("steam_relay")), ("m/steam_relay.dll", PE)])
    _expect(LOOK, "native library", [("mods/x.offline.nrm", _zip([("mod.json", MOD)]))])

    for name in ("../x", "\\\\host\\share\\x", "C:\\x", ""):
        _expect(BLOCK, "library from outside", [("mod.json", _libs(name))], "mod.nrm")


def test_code_and_scripts_need_a_look():
    _expect(LOOK, "runs in the game", [("mods/a.nrm", _zip([("mod.json", MOD), ("mod_binary.bin", b"\0" * 8)]))])
    _expect(LOOK, "script", [("source/build.py", b"import json")])
    _expect(LOOK, "script", [("m/run", b"#!/bin/sh\n")])


def test_nested_archives_are_checked():
    inner = _zip([("thumb.png", PE)])
    _expect(BLOCK, "disguised", [("pack.rtz", inner)])
    _expect(BLOCK, "disguised", [("m/assets/renamed", inner)])
    deep = inner

    for _ in range(5):
        deep = _zip([("a.zip", deep)])

    assert _check(deep).level == BLOCK


def test_roms_and_dumps():
    _expect(LOOK, "ROM", [("game.bin", b"\x80\x37\x12\x40" + bytes(range(256)) * 4096)])
    _expect(LOOK, "memory dump", [("t/0001.rdram", b"x")])


def test_bad_archives():
    assert _check(b"not a zip").level == BLOCK
    _expect(BLOCK, "zip bomb", [("m/assets/big", bytes(101 << 20))])
    _expect(LOOK, "twice", [("m/a.txt", b"1"), ("M/A.txt", b"2")])
    locked = bytearray(_zip([("a.txt", b"secret")]))

    for magic, flags in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        locked[locked.find(magic) + flags] |= 1

    report = _check(bytes(locked))
    assert any("password" in r for r in report.reasons(BLOCK)), report.found


if __name__ == "__main__":
    failed = 0
    fns = [v for k, v in list(globals().items()) if k.startswith("test_")]

    for fn in fns:
        try:
            fn()
            print("PASS", fn.__name__)
        except Exception as e:
            failed += 1
            print("FAIL", fn.__name__, "->", repr(e))

    print(f"{len(fns) - failed}/{len(fns)} passed")
    sys.exit(1 if failed else 0)
