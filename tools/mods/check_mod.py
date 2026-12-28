"""Checks a downloaded mod or texture pack (.zip, .nrm, .rtz or a single file) before it is installed.

  python -I tools/mods/check_mod.py <file> [<file> ...]

Nothing in the file is run or unpacked next to it. An archive inside it is copied to a temporary file to be listed.
Exit code: 0 nothing found, 1 needs a look, 2 don't install.
"""
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
import zipfile
import zlib

LOOK, BLOCK = 1, 2
VERDICTS = {0: "NOTHING FOUND (this doesn't prove it is safe)", LOOK: "NEEDS A LOOK", BLOCK: "DON'T INSTALL"}

MAX_DEPTH = 4
MAX_NESTED = 8 << 30
BOMB_SIZE = 100 << 20
BOMB_RATIO = 200

ARCHIVES = {"zip", "nrm", "rtz"}
OTHER_ARCHIVES = {"7z", "rar", "gz", "tgz", "xz", "bz2", "tar", "cab", "iso", "img", "vhd"}
LIBRARIES = {"dll", "so", "dylib"}
PROGRAMS = LIBRARIES | {"exe", "com", "scr", "cpl", "pif", "sys", "msi", "msix", "appx", "jar", "apk", "elf"}
SCRIPTS = {"bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "mjs", "wsf", "hta", "lnk", "url", "reg", "sh", "command", "desktop", "py", "pyw", "lua"}
ROMS = {"z64", "n64", "v64"}
DUMPS = {"rdram", "tmem", "dmp"}
KNOWN = {"", "json", "toml", "txt", "md", "png", "jpg", "jpeg", "dds", "bps", "from", "bin", "wav", "ogg", "mp3", "ttf", "otf",
         "c", "h", "cpp", "hpp", "cmake", "ld", "s", "pdf", "gitignore"}

ROM_MAGIC = {b"\x80\x37\x12\x40", b"\x37\x80\x40\x12", b"\x40\x12\x37\x80"}
MACH_O_MAGIC = {b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe"}
OTHER_ARCHIVE_MAGIC = (b"Rar!", b"7z\xbc\xaf", b"\xfd7zXZ")
UNREADABLE = (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError, OSError, ValueError)


class Report:
    def __init__(self):
        self.found = {}

    def add(self, level, reason, name):
        count, names = self.found.get((level, reason), (0, []))
        self.found[level, reason] = (count + 1, names if len(names) >= 5 else names + [name])

    @property
    def level(self):
        return max((level for level, _ in self.found), default=0)

    def reasons(self, level):
        return [reason for lv, reason in self.found if lv == level]


def extension(name):
    base = re.split(r"[/\\]", name)[-1].rstrip(" .").lower()
    return base.rpartition(".")[2] if "." in base else ""


def is_plain_library_name(name):
    """The game's own rule (librecomp/static_native_libs.hpp)."""
    return bool(name) and not re.search(r"[/\\:\0]", name)


def check_name(name, report, label):
    parts = re.split(r"[/\\]", name)

    if ".." in parts or name.startswith(("/", "\\")) or ":" in name or "\0" in name:
        report.add(BLOCK, "would be unpacked outside the mod's folder", label)

    if parts[-1].lower() in ("shipped_libraries.txt", "approved_libraries.txt"):
        report.add(BLOCK, "replaces the game's list of trusted libraries", label)

    if any(unicodedata.category(c) in ("Cf", "Cc") for c in name):
        report.add(BLOCK, "has hidden characters in its name", label)

    if re.search(r"\.(?:txt|md|pdf|png|jpe?g|dds|json|zip|nrm|rtz|wav|mp3)\s*\.(?:" + "|".join(PROGRAMS | SCRIPTS) + r")$", name.rstrip(" .").lower()):
        report.add(BLOCK, "is a program or script named like another kind of file", label)


def is_program(f, head, size):
    if head.startswith(b"\x7fELF") or head[:4] in MACH_O_MAGIC:
        return True

    if not head.startswith(b"MZ") or len(head) < 0x40:
        return False

    at = int.from_bytes(head[0x3C:0x40], "little")

    if at + 4 > size:
        return False

    f.seek(at)

    return f.read(4) == b"PE\0\0"


def check_manifest(data, report, label):
    try:
        manifest = json.loads(data.decode("utf-8-sig"))
        libraries = manifest.get("native_libraries", {})
        names = list(libraries)
    except (ValueError, AttributeError, TypeError, RecursionError):
        report.add(LOOK, "is a mod.json that can't be read", label)
        return

    for name in names:
        if is_plain_library_name(str(name)):
            report.add(LOOK, "loads a native library, which can do anything on the PC", f"{label} -> {name}")
        else:
            report.add(BLOCK, "loads a library from outside the mod's folder", f"{label} -> {name}")


def check_file(f, name, size, report, label, depth):
    """One file, open for reading. An archive is checked file by file."""
    head = f.read(4096)
    ext = extension(name)
    base = re.split(r"[/\\]", name)[-1].lower()
    program = is_program(f, head, size)

    if program and ext not in PROGRAMS and ".so." not in base:
        report.add(BLOCK, "is a program disguised as another kind of file", label)
    elif program or ext in PROGRAMS:
        report.add(LOOK, "is a program or library", label)
    elif ext in SCRIPTS or head.startswith(b"#!"):
        report.add(LOOK, "is a script or shortcut (only runs if someone opens it)", label)
    elif ext in ROMS or (size >= 1 << 20 and head[:4] in ROM_MAGIC):
        report.add(LOOK, "is a game ROM, which shouldn't be shared", label)
    elif ext in DUMPS:
        report.add(LOOK, "is a memory dump, which can hold the game's own data", label)
    elif ext in OTHER_ARCHIVES or head.startswith(OTHER_ARCHIVE_MAGIC):
        report.add(LOOK, "is an archive this check can't open", label)
    elif ext not in KNOWN | ARCHIVES:
        report.add(LOOK, "is not a kind of file mods usually have", label)

    if base in ("mod_binary.bin", "instruction_patches.json"):
        report.add(LOOK, "is code that runs in the game", label)

    if base.endswith(".offline.nrm"):
        report.add(LOOK, "loads a native library, which can do anything on the PC", label)

    if base == "mod.json":
        f.seek(0)
        check_manifest(f.read(1 << 20), report, label)

    if ext not in ARCHIVES and not head.startswith(b"PK\x03\x04"):
        return

    if depth >= MAX_DEPTH:
        report.add(BLOCK, "has too many archives inside each other", label)
    elif depth == 0:
        check_archive(f, report, label, depth)
    elif size > min(MAX_NESTED, shutil.disk_usage(tempfile.gettempdir()).free // 2):
        report.add(LOOK, "is an archive too big to open here", label)
    else:
        with tempfile.TemporaryFile() as copy:
            f.seek(0)
            shutil.copyfileobj(f, copy, 1 << 20)
            check_archive(copy, report, label, depth)


def check_archive(f, report, label, depth):
    try:
        archive = zipfile.ZipFile(f)
    except UNREADABLE:
        report.add(BLOCK, "is damaged or not really an archive", label)
        return

    seen = set()

    for info in archive.infolist():
        name = info.orig_filename
        inner = f"{label} > {name}" if depth else name
        key = name.replace("\\", "/").lower()

        check_name(name, report, inner)

        if key in seen:
            report.add(LOOK, "is in the archive twice, so programs may disagree on which one is used", inner)

        seen.add(key)

        if info.is_dir():
            continue

        if info.flag_bits & 1:
            report.add(BLOCK, "is password-protected, so it can't be checked", inner)
            continue

        if info.file_size > BOMB_SIZE and info.file_size > BOMB_RATIO * max(info.compress_size, 1):
            report.add(BLOCK, "unpacks to a huge file (a zip bomb)", inner)
            continue

        try:
            with archive.open(info) as entry:
                check_file(entry, name, info.file_size, report, inner, depth + 1)
        except UNREADABLE:
            report.add(LOOK, "can't be read", inner)


def check_path(path):
    report = Report()
    name = os.path.basename(path)

    with open(path, "rb") as f:
        check_file(f, name, os.path.getsize(path), report, name, 0)

    return report


def printable(text):
    return "".join(c if c.isprintable() else "?" for c in text)


def main(paths):
    if not paths:
        print(__doc__)
        return LOOK

    worst = 0

    for path in paths:
        try:
            report = check_path(path)
        except OSError as e:
            print(f"{printable(path)}: could not be opened ({e.strerror})\n")
            worst = max(worst, LOOK)
            continue

        worst = max(worst, report.level)
        print(f"{printable(os.path.basename(path))}: {VERDICTS[report.level]}")

        for (level, reason), (count, names) in sorted(report.found.items(), key=lambda item: -item[0][0]):
            print(f"  [{'!!' if level == BLOCK else 'look'}] {reason}: {count} file{'s' if count > 1 else ''}")

            for name in names:
                print(f"       {printable(name)}")

            if count > len(names):
                print(f"       and {count - len(names)} more")

        print()

    return worst


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main(sys.argv[1:]))
