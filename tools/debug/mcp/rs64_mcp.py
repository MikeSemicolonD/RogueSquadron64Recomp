"""MCP server that launches Rogue Squadron 64 Recompiled and drives its RT64 debug bridge (docs/engine/rt64-mcp.md).

Run as a stdio MCP server (Claude Code .mcp.json), or `python rs64_mcp.py --self-test` against a Debug build.
"""

import functools
import http.client
import json
import math
import os
import re
import shlex
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import types

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tmem_decode  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
WINDOWS = os.name == "nt"
EXE_SUFFIX = ".exe" if WINDOWS else ""
# ROGUESQ_RENDERDOC, else a renderdoc checkout next to the repo (the build the renderdoc MCP replays with), else the installed RenderDoc.
RENDERDOC_DLL = os.environ.get("ROGUESQ_RENDERDOC") or next((p for p in (os.path.join(REPO, "..", "renderdoc", "x64", "Release", "renderdoc.dll"), os.path.join(os.environ.get("ProgramFiles", ""), "RenderDoc", "renderdoc.dll")) if os.path.isfile(p)), "")
WAIT_LOG_FAIL = r"SEH caught|null-call|Assertion failed|Failed to find function|\[nav\] stuck"
# wait_log gives up on a game that is neither held nor sending display lists for this long (a hang logs nothing).
WAIT_LOG_FROZEN_S = 10
# Debug builds serve the bridge here unless ROGUESQ_MCP_PORT says otherwise (src/main/main.cpp).
DEFAULT_BRIDGE_PORT = 47064
WAIT_LOG_MAX_S = 120
# A long bridge call gives up after this long with no display list and the game not held (a load can pause drawing for a few seconds).
CALL_STALL_S = 20
# A menu screen that nothing drives (no boot target, no held input) never changes; a wait there gives up after this long. The main menu and
# the hangar are left out (idling there starts the attract demo; the hangar also speaks and launches on its own).
MENU_IDLE_S = 20
MENU_SELF_RUNNING = ("menu.main", "menu.hangar")
# Clocks that run while the state still reads the menu that started them (a mission's crawl and opening cutscene).
MENU_PLAYBACK_CLOCKS = ("crawl", "cutscene", "cinematic")


class MenuIdle:
    """Raises once the game has sat on one undriven menu screen for MENU_IDLE_S."""

    def __init__(self):
        self.state, self.playback, self.since = None, None, time.time()

    def check(self, info, what):
        st = info.get("state") or ""
        clocks = info.get("clocks") or {}
        playback = tuple(clocks.get(c) for c in MENU_PLAYBACK_CLOCKS)
        driven = info.get("held") or info.get("input") or info.get("nav") or playback != self.playback
        self.playback = playback
        if driven or st != self.state or not st.startswith("menu") or st in MENU_SELF_RUNNING:
            self.state, self.since = st, time.time()
        elif time.time() - self.since >= MENU_IDLE_S:
            raise GameError(f"{what}: stopped, the game has sat on {st} for {MENU_IDLE_S}s with nothing driving it (no boot target running, no press); it will not change on its own")


class GameError(Exception):
    pass


class MissionEnded(GameError):
    """The mission ended (won or lost) while a call waited on its lockstep clock, which then never reaches the frame."""
    pass


def merge_settings(base, over):
    """over merged into base: nested objects key by key, anything else replaced."""
    out = dict(base)
    for k, v in over.items():
        out[k] = merge_settings(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def session_video_config(exe_dir, session_dir, settings):
    """The player's roguesq_video.json with settings merged over it, copied into the session so nothing the run changes reaches the player's file."""
    base = {}
    try:
        with open(os.path.join(exe_dir, "roguesq_video.json"), encoding="utf-8") as f:
            base = json.load(f)
    except (OSError, ValueError):
        pass
    path = os.path.join(session_dir, "roguesq_video.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(merge_settings(base, settings or {}), f, indent=2)
    return path


_symbols = None


def symbol_table():
    """name -> vram from syms/ (data and function symbols)."""
    global _symbols
    if _symbols is None:
        import tomllib
        _symbols = {}
        for name in ("rogue_squadron.datasyms.toml", "rogue_squadron.syms.toml"):
            with open(os.path.join(REPO, "syms", name), "rb") as f:
                for section in tomllib.load(f).get("section", []):
                    for sym in section.get("symbols", []) + section.get("functions", []):
                        _symbols.setdefault(sym["name"], sym["vram"])
    return _symbols


class RamReader:
    """Game memory through rdram_read, fetched in 64 KB pages so a walk over scattered records costs a few calls."""

    def __init__(self, game):
        self.game = game
        self.pages = {}

    def rd(self, addr, n):
        out = b""
        while n > 0:
            page = addr & ~0xFFFF
            if page not in self.pages:
                self.pages[page] = bytes.fromhex(self.game.call("rdram_read", {"addr": page, "size": 0x10000})["hex"])
            take = min(n, page + 0x10000 - addr)
            out += self.pages[page][addr - page:addr - page + take]
            addr += take
            n -= take
        return out

    def u32(self, a):
        return int.from_bytes(self.rd(a, 4), "big")

    def u16(self, a):
        return int.from_bytes(self.rd(a, 2), "big")

    def vec(self, a, k=3):
        return struct.unpack(f">{k}f", self.rd(a, 4 * k))

    def cstr(self, a, n=32):
        return self.rd(a, n).split(b"\0")[0].decode("ascii", "replace") if self.ok(a, n) else ""

    @staticmethod
    def ok(p, size=0):
        return 0x80000000 <= p < 0x80800000 - size

    def live_slots(self):
        """(slot, context) of every allocated NPC slot. A freed slot keeps its old context pointer, so the free list (head 0x80130BB4, next at +4) is skipped."""
        table = self.u32(0x80130BB0)
        if not self.ok(table, 0x4000):
            return []
        free = set()
        slot = self.u16(0x80130BB4)
        while slot != 0xFFFF and slot < 0x800 and slot not in free:
            free.add(slot)
            slot = self.u16(table + slot * 8 + 4)
        return [(s, self.u32(table + s * 8)) for s in range(0x800) if s not in free]


@functools.cache
def function_names():
    """vram -> name for the function symbols in syms/."""
    import tomllib
    with open(os.path.join(REPO, "syms", "rogue_squadron.syms.toml"), "rb") as f:
        return {fn["vram"]: fn["name"] for section in tomllib.load(f).get("section", []) for fn in section.get("functions", [])}


def write_minidump(pid, path):
    """MiniDumpWithFullMemory of pid, as tools/debug/dump-game.ps1 writes (game threads and RDRAM included)."""
    if not WINDOWS:
        raise GameError("hang_dump runs only on Windows (its freeze and stack reports read a minidump)")

    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.windll.kernel32
    dbghelp = ctypes.windll.dbghelp
    kernel32.OpenProcess.restype = wintypes.HANDLE
    dbghelp.MiniDumpWriteDump.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
    process = kernel32.OpenProcess(0x0400 | 0x0010, False, pid)
    if not process:
        raise GameError(f"could not open pid {pid}")
    try:
        with open(path, "wb") as f:
            import msvcrt
            if not dbghelp.MiniDumpWriteDump(process, pid, msvcrt.get_osfhandle(f.fileno()), 0x2, None, None, None):
                raise GameError(f"MiniDumpWriteDump failed ({ctypes.GetLastError()})")
    finally:
        kernel32.CloseHandle(process)


def game_window(pid):
    """hwnd, client width, height of the largest visible top-level window of pid."""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def enum(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            rect = wintypes.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(rect))
            found.append((rect.right * rect.bottom, hwnd, rect.right, rect.bottom))
        return True

    user32.EnumWindows(enum, 0)
    if not found or max(found)[0] == 0:
        raise GameError(f"no visible window for pid {pid}")
    return max(found)[1:]


def post_text(pid, text, backspaces=0, delay_ms=350):
    """Type into the game window without focus: Backspace and Enter ("\\n") as WM_KEYDOWN/UP, each other character as WM_CHAR (SDL_TEXTINPUT)."""
    if not WINDOWS:
        raise GameError("type_text runs only on Windows")

    import ctypes

    user32 = ctypes.windll.user32
    user32.PostMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
    hwnd = game_window(pid)[0]
    for _ in range(backspaces):
        user32.PostMessageW(hwnd, 0x100, 0x08, 1 | (0x0E << 16))
        user32.PostMessageW(hwnd, 0x101, 0x08, 1 | (0x0E << 16) | (3 << 30))
        time.sleep(delay_ms / 1000)
    for ch in text:
        if ch == "\n":
            user32.PostMessageW(hwnd, 0x100, 0x0D, 1 | (0x1C << 16))
            user32.PostMessageW(hwnd, 0x101, 0x0D, 1 | (0x1C << 16) | (3 << 30))
        else:
            user32.PostMessageW(hwnd, 0x102, ord(ch), 1)
        time.sleep(delay_ms / 1000)


def capture_window(pid):
    """RGBA bytes, width, height of the largest visible top-level window of pid (PrintWindow full content, BitBlt if that is black)."""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    hwnd, w, h = game_window(pid)

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [("biSize", wintypes.DWORD), ("biWidth", wintypes.LONG), ("biHeight", wintypes.LONG), ("biPlanes", wintypes.WORD),
                    ("biBitCount", wintypes.WORD), ("biCompression", wintypes.DWORD), ("biSizeImage", wintypes.DWORD), ("biXPelsPerMeter", wintypes.LONG),
                    ("biYPelsPerMeter", wintypes.LONG), ("biClrUsed", wintypes.DWORD), ("biClrImportant", wintypes.DWORD)]

    HDC, HGDI = wintypes.HDC, wintypes.HGDIOBJ
    user32.GetDC.restype = HDC
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.ReleaseDC.argtypes = [wintypes.HWND, HDC]
    user32.PrintWindow.argtypes = [wintypes.HWND, HDC, wintypes.UINT]
    gdi32.CreateCompatibleDC.restype = HDC
    gdi32.CreateCompatibleDC.argtypes = [HDC]
    gdi32.CreateDIBSection.restype = wintypes.HBITMAP
    gdi32.CreateDIBSection.argtypes = [HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD]
    gdi32.SelectObject.restype = HGDI
    gdi32.SelectObject.argtypes = [HDC, HGDI]
    gdi32.DeleteObject.argtypes = [HGDI]
    gdi32.DeleteDC.argtypes = [HDC]
    gdi32.BitBlt.argtypes = [HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD]
    user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]

    def grab(mode):
        """Client area as BGRA: 'print' = PrintWindow, 'window' = BitBlt from the window DC, 'screen' = BitBlt from the screen at the client's position."""
        src_hwnd = None if mode == "screen" else hwnd
        src_dc = user32.GetDC(src_hwnd)
        mem_dc = gdi32.CreateCompatibleDC(src_dc)
        info = BITMAPINFOHEADER(ctypes.sizeof(BITMAPINFOHEADER), w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
        bits = ctypes.c_void_p()
        bitmap = gdi32.CreateDIBSection(mem_dc, ctypes.byref(info), 0, ctypes.byref(bits), None, 0)
        old = gdi32.SelectObject(mem_dc, bitmap)
        try:
            if mode == "print":
                user32.PrintWindow(hwnd, mem_dc, 3)
            else:
                origin = wintypes.POINT(0, 0)
                if mode == "screen":
                    user32.ClientToScreen(hwnd, ctypes.byref(origin))
                gdi32.BitBlt(mem_dc, 0, 0, w, h, src_dc, origin.x, origin.y, 0x00CC0020)
            return ctypes.string_at(bits, w * h * 4)
        finally:
            gdi32.SelectObject(mem_dc, old)
            gdi32.DeleteObject(bitmap)
            gdi32.DeleteDC(mem_dc)
            user32.ReleaseDC(src_hwnd, src_dc)

    def black(raw):
        return not any(raw[i] or raw[i + 1] or raw[i + 2] for i in range(0, len(raw), 4 * 97))

    # PrintWindow waits for the window's thread to answer WM_PRINT, with no timeout; while that thread is busy, copy the screen instead.
    result = {}
    worker = threading.Thread(target=lambda: result.setdefault("raw", grab("print")), daemon=True)
    worker.start()
    worker.join(3.0)
    raw = result.get("raw")
    if raw is None:
        raw = grab("screen")
    elif black(raw):
        raw = grab("window")

    rgba = bytearray(raw)
    rgba[0::4], rgba[2::4] = raw[2::4], raw[0::4]
    rgba[3::4] = b"\xff" * (w * h)
    return bytes(rgba), w, h


ANDROID_SDK = os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME") or (os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk") if WINDOWS else os.path.expanduser("~/Android/Sdk"))
ADB = os.path.join(ANDROID_SDK, "platform-tools", "adb" + EXE_SUFFIX)
ANDROID_PACKAGE = "com.rs64recomp.app"
# Windows' OpenSSH, or the newer one an update installs under Program Files (System32 then keeps scp.exe but no ssh.exe).
SSH_EXE = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "OpenSSH", "ssh.exe") if WINDOWS else "ssh"
SSH_EXE = SSH_EXE if (not WINDOWS) or os.path.isfile(SSH_EXE) else (shutil.which("ssh") or SSH_EXE)
SCP_EXE = os.path.join(os.path.dirname(SSH_EXE), "scp.exe") if WINDOWS else "scp"
ANDROID_FILES = f"/sdcard/Android/data/{ANDROID_PACKAGE}/files"
# The session video settings on the device: read-only to the game, as the shell pushed it.
ANDROID_VIDEO = ANDROID_FILES + "/roguesq_mcp_video.json"


def adb(serial, *args, **kw):
    return subprocess.run([ADB, "-s", serial, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL, **kw)


class AndroidProcess:
    """The game on an Android device: enough of Popen for Game, by the app's pid (checked at most once a second, since each check is an adb round trip)."""

    def __init__(self, serial):
        self.serial = serial
        self.returncode = None
        self.pid = 0
        self.checked = 0.0

    def poll(self):
        if self.returncode is not None or time.time() - self.checked < 1.0:
            return self.returncode
        self.checked = time.time()
        out = adb(self.serial, "shell", "pidof", ANDROID_PACKAGE).stdout.strip()
        if out:
            self.pid = int(out.split()[0])
            return None
        self.returncode = 0
        return 0

    def wait(self, timeout=None):
        deadline = time.time() + (timeout or 0)
        while self.poll() is None and (timeout is None or time.time() < deadline):
            time.sleep(0.5)
        return self.returncode


def wsl_path(path):
    """A Windows path as WSL sees it (E:\\x -> /mnt/e/x)."""
    drive, rest = os.path.splitdrive(os.path.abspath(path))
    return "/mnt/" + drive[0].lower() + rest.replace("\\", "/")


def android_serial():
    """ANDROID_SERIAL, else the one device adb sees."""
    if os.environ.get("ANDROID_SERIAL"):
        return os.environ["ANDROID_SERIAL"]
    devices = [line.split()[0] for line in subprocess.run([ADB, "devices"], capture_output=True, text=True).stdout.splitlines()[1:] if line.endswith("\tdevice")]
    if len(devices) != 1:
        raise GameError(f"set ANDROID_SERIAL: adb sees {len(devices)} devices ({', '.join(devices) or 'none'})")
    return devices[0]


class ExternalProcess:
    """A game started by someone else, found by its bridge port: just enough of Popen (pid, poll, returncode, wait) for Game."""

    def __init__(self, pid):
        self.pid = pid
        self.returncode = None

    def poll(self):
        if not WINDOWS:
            try:
                os.kill(self.pid, 0)
                return None
            except OSError:
                self.returncode = self.returncode if self.returncode is not None else 0
                return self.returncode

        import ctypes
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, self.pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            self.returncode = self.returncode if self.returncode is not None else 0
            return self.returncode
        code = ctypes.c_ulong(0)
        kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        if code.value == 259:  # STILL_ACTIVE
            return None
        self.returncode = code.value
        return self.returncode

    def wait(self, timeout=None):
        return self.poll()


def stage_work_dir(exe_dir, dest):
    """A game folder of its own (ROM, configs, mods, saves copied from exe_dir), as tools/debug/lockstep/run-mp.ps1 gives each co-op instance."""
    os.makedirs(dest, exist_ok=True)

    for name in os.listdir(exe_dir):
        path = os.path.join(exe_dir, name)
        if name in ("mods", "mod_config", "saves") and os.path.isdir(path):
            shutil.copytree(path, os.path.join(dest, name), dirs_exist_ok=True)
        elif name in ("rogue_squadron.z64", "rs64.n64.us.1.0.z64", "mods.json") or (name.startswith("roguesq_") and name.endswith(".json")):
            shutil.copy2(path, dest)

    return dest


def coop_env(role, games):
    """Scripted co-op (ROGUESQ_MP) over ENet on this machine: the host takes a free UDP port, so a player's own game on the default port is never joined,
    and a join connects to the running host instance's port. Host window on the left, join on the right."""
    if role not in ("host", "join"):
        raise GameError(f"coop must be host or join, got {role!r}")

    env = {"ROGUESQ_MP": role, "ROGUESQ_MP_UPNP": "0", "ROGUESQ_MP_TRANSPORT": "enet"}

    if role == "host":
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.bind(("127.0.0.1", 0))
            env["ROGUESQ_MP_PORT"] = str(s.getsockname()[1])
        env["ROGUESQ_WINDOW_POS"] = "left"
        return env

    host = next((g for g in games.values() if g.coop == "host" and g.alive()), None)
    if host is None:
        raise GameError("no running host instance: launch one with coop=\"host\" first")

    env.update({"ROGUESQ_MP_ADDR": "127.0.0.1", "ROGUESQ_MP_PORT": str(host.mp_port), "ROGUESQ_WINDOW_POS": "right"})
    return env


def kill_pid(pid, tree=False):
    """Kill pid (and on Windows, with tree, its children: wsl.exe and ssh.exe sessions)."""
    if WINDOWS:
        subprocess.run(["taskkill", *(["/T"] if tree else []), "/F", "/PID", str(pid)], capture_output=True)
        return

    try:
        os.kill(pid, 9)
    except OSError:
        pass


def listening_pid(port):
    """PID of the process listening on 127.0.0.1:port, or 0."""
    if not WINDOWS:
        out = subprocess.run(["ss", "-ltnpH", f"sport = :{port}"], capture_output=True, text=True).stdout
        m = re.search(r"127\.0\.0\.1:\d+\s.*pid=(\d+)", out)
        return int(m.group(1)) if m else 0

    out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1] == f"127.0.0.1:{port}" and parts[3] == "LISTENING":
            return int(parts[4])
    return 0


class Game:
    def __init__(self):
        self.name = "p1"
        self.attached = False
        self.proc = None
        self.sock = None
        self.port = 0
        self.session_dir = None
        self.capture_dir = None
        self.log_path = None
        self.next_id = 1
        self.pending = {}
        self.lock = threading.Lock()
        self.platform = "windows"
        self.config = None
        self.coop = None
        self.mp_port = 0
        self.linux_pid_file = None
        self.serial = None
        self.logcat = None
        self.ssh_target = ""
        self.remote_dir = ""

    def game_path(self, path):
        """A path on this machine as the game sees it: a Linux build under WSL reads drive E: at /mnt/e; on Android it is the same place under the app's files
        folder (pushed before launch, pulled after the game writes it)."""
        path = os.path.abspath(path)
        if self.platform == "android":
            return ANDROID_FILES + "/mcp/" + os.path.relpath(path, REPO).replace("\\", "/")
        if self.platform == "ssh":
            return self.remote_dir + "/mcp/" + os.path.relpath(path, REPO).replace("\\", "/")
        if self.platform != "linux" or not WINDOWS:
            return path
        return wsl_path(path)

    def ssh(self, command, stdin=subprocess.DEVNULL, **kw):
        """Run a command on the RS64_SSH_TARGET machine with Windows' OpenSSH (key in ~/.ssh)."""
        return subprocess.run([SSH_EXE, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", self.ssh_target, command], capture_output=True, stdin=stdin, **kw)

    def ssh_sync(self, stage_dir, video_cfg):
        """Stream the staged folder (game, mods, mods.json, ROM) into the remote folder, its saves and outputs cleared, and the session's video settings."""
        self.ssh(f"rm -rf {self.remote_dir}/saves {self.remote_dir}/mod_config {self.remote_dir}/mcp {self.remote_dir}/mods; mkdir -p {self.remote_dir}/saves")
        pack = subprocess.Popen(["tar", "-C", stage_dir, "-cf", "-", "."], stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
        self.ssh(f"tar -xf - -C {self.remote_dir}", stdin=pack.stdout, timeout=600)
        pack.wait()
        remote_cfg = self.game_path(video_cfg)
        with open(video_cfg, "rb") as f:
            self.ssh(f"mkdir -p {os.path.dirname(remote_cfg)} && cat > {remote_cfg}", stdin=f)

    def ssh_pull(self, path):
        """Copy a file the remote game wrote back to the same place here."""
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        subprocess.run([SCP_EXE, "-o", "BatchMode=yes", f"{self.ssh_target}:{self.game_path(path)}", os.path.abspath(path)], capture_output=True, stdin=subprocess.DEVNULL)

    def android_sync(self, stage_dir, video_cfg, env_file):
        """Mirror a staged folder's mods, mods.json and empty saves onto the device, with the session's video settings and env file; the ROM is pushed once."""
        files = ANDROID_FILES
        adb(self.serial, "shell", "am", "force-stop", ANDROID_PACKAGE)
        # Folders the shell makes here are not writable by the app (Android 11+ storage), so the game makes saves/ and mcp/ itself.
        adb(self.serial, "shell", f"rm -rf {files}/mods {files}/saves {files}/mod_config {files}/mods.json {files}/mcp {ANDROID_VIDEO}")
        for name in ("mods", "mods.json"):
            if os.path.exists(os.path.join(stage_dir, name)):
                adb(self.serial, "push", os.path.join(stage_dir, name), f"{files}/", timeout=300)
        if not adb(self.serial, "shell", f"ls {files}/rogue_squadron.z64").stdout.strip().endswith(".z64"):
            adb(self.serial, "push", os.path.join(stage_dir, "rogue_squadron.z64"), f"{files}/rogue_squadron.z64", timeout=300)
        adb(self.serial, "push", video_cfg, ANDROID_VIDEO)
        adb(self.serial, "push", env_file, f"{files}/roguesq_env.txt")

    def alive(self):
        """True while the game runs. Once its process is gone (closed by the user, crashed) the bridge connection is dropped, so it needs no close()."""
        running = self.proc is not None and self.proc.poll() is None
        if not running and self.sock is not None:
            self.disconnect()
        return running

    def status(self):
        state = None
        held = None

        if self.alive():
            try:
                info = self.call("frame_info", timeout_s=2)
                state = info.get("state")
                held = info.get("held")
            except GameError:
                pass

        return {
            "instance": self.name,
            "running": self.alive(),
            "state": state,
            "held": held,
            "pid": self.proc.pid if self.proc else 0,
            "port": self.port,
            "exit_code": None if (self.proc is None or self.alive()) else self.proc.returncode,
            "log_path": self.log_path,
            "session_dir": self.session_dir,
        }

    def new_session_dir(self):
        """dumps/mcp/<time>_<instance>[_n], made new: games launched in the same second (the smoke test's parallel isolated sessions share an instance name) never share one."""
        base = os.path.join(REPO, "dumps", "mcp", time.strftime("%Y%m%d_%H%M%S") + "_" + self.name)
        n = 1

        while True:
            self.session_dir = base if n == 1 else f"{base}_{n}"

            try:
                os.makedirs(self.session_dir)
                return self.session_dir
            except FileExistsError:
                n += 1

    def log_tail(self, lines=40):
        try:
            with open(self.log_path, "r", encoding="utf-8", errors="replace") as f:
                return "".join(f.readlines()[-lines:])
        except OSError:
            return ""

    def launch(self, config="Debug", env=None, args=None, timeout_s=60, record=None, settings=None, platform="windows", isolate=False):
        """platform="linux" runs build/<config>/RogueSquadron64Recomp (a Linux build): natively on a Linux host, or from Windows under WSL on the GPU through Mesa Dozen, as tools/release/run-wsl-gpu.sh does.
        isolate runs the game in a copy of its folder (session_dir/work), so a second game never shares the first one's saves and configs."""
        if self.alive():
            raise GameError(f"game already running (pid {self.proc.pid}); close it first")
        if isolate and platform != "windows":
            raise GameError("a second game at once runs only on Windows")

        self.platform = platform
        self.config = config
        exe_dir = os.path.join(REPO, "build", config)
        exe = os.path.join(exe_dir, "RogueSquadron64Recomp" + ("" if platform in ("linux", "ssh") else EXE_SUFFIX))
        if platform == "android":
            self.serial = android_serial()
        elif not os.path.isfile(exe):
            raise GameError(f"no build at {exe}")

        # platform="ssh": a Linux machine (RS64_SSH_TARGET, user@host) runs the game in RS64_SSH_DIR under its home, on its logged-in desktop.
        if platform == "ssh":
            self.ssh_target = os.environ.get("RS64_SSH_TARGET", "")
            if not self.ssh_target:
                raise GameError("set RS64_SSH_TARGET to user@host")
            home = self.ssh("echo $HOME").stdout.decode("utf-8", "replace").strip()
            if not home:
                raise GameError(f"no answer from {self.ssh_target} over ssh")
            self.remote_dir = home + "/" + os.environ.get("RS64_SSH_DIR", "rs64-smoke")

        self.new_session_dir()
        self.log_path = os.path.join(self.session_dir, "game.log")
        work_dir = stage_work_dir(exe_dir, os.path.join(self.session_dir, "work")) if isolate else exe_dir
        video_cfg = session_video_config(exe_dir, self.session_dir, settings)

        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]

        game_env = {"ROGUESQ_VIDEO_CONFIG": self.game_path(video_cfg)}
        # RT64 developer mode backs the draw inspection tools; a Raspberry Pi runs without it, as it can't afford the cost.
        pi = (platform == "ssh") and ("Raspberry Pi" in self.ssh("cat /proc/device-tree/model 2>/dev/null").stdout.decode("utf-8", "replace"))

        if not pi:
            game_env["ROGUESQ_HLE_DEV_MODE"] = "1"

        # Game time steps one frame per frame, so a cutscene, menu or mission frame number is the same picture on every launch; env ROGUESQ_FIXED_STEP=0 plays on real time.
        # A recording with no boot target is flown by hand from the menus, so it plays on real time.
        by_hand = bool(record) and "ROGUESQ_BOOT_TARGET" not in (env or {})
        game_env["ROGUESQ_FIXED_STEP"] = "0" if by_hand else "1"
        # One line per destroyed unit, for the kills tool.
        game_env.setdefault("ROGUESQ_LOG_KILLS", "1")
        if platform == "windows" and os.path.isfile(RENDERDOC_DLL):
            game_env["ROGUESQ_RENDERDOC"] = RENDERDOC_DLL
            self.capture_dir = os.path.join(REPO, "dumps", "RenderDoc", "mcp-" + os.path.basename(self.session_dir))
            game_env["ROGUESQ_RENDERDOC_OUT"] = os.path.join(self.capture_dir, "cap")
            # Vulkan loads RenderDoc as a layer from its manifest; the installed one is a second copy the capture trigger never reaches.
            if os.path.isfile(os.path.join(os.path.dirname(RENDERDOC_DLL), "renderdoc.json")):
                game_env["VK_IMPLICIT_LAYER_PATH"] = os.path.dirname(RENDERDOC_DLL)
        if record:
            # The game makes no folder for a recording, and on Android one the shell makes is not the app's to write, so it goes in the files folder there.
            if platform == "android":
                game_env["ROGUESQ_LS_RECORD"] = f"{ANDROID_FILES}/mcp_{os.path.basename(record)}"
            elif platform == "ssh":
                game_env["ROGUESQ_LS_RECORD"] = f"{self.remote_dir}/mcp_{os.path.basename(record)}"
            else:
                game_env["ROGUESQ_LS_RECORD"] = self.game_path(record)
        game_env.update({k: str(v) for k, v in (env or {}).items()})

        # A Windows path in a caller's variable (a replay, a PCM dump) is read by a WSL game at its /mnt path.
        if platform == "linux" and WINDOWS:
            game_env = {k: wsl_path(v) if re.match(r"^[A-Za-z]:[\\/]", v) else v for k, v in game_env.items()}

        game_args = ["--mcp-port", str(self.port), "--mute", "--unfocused"] + list(args or [])
        log = open(self.log_path, "wb")

        if platform == "linux" and WINDOWS:
            # wsl.exe passes no Windows environment, so the game's variables are exported in the script; its Linux pid goes to a file for close().
            self.linux_pid_file = os.path.join(self.session_dir, "linux.pid")
            exports = "".join(f"export {k}={shlex.quote(v)}; " for k, v in game_env.items())
            game = f"echo $$ > {shlex.quote(self.game_path(self.linux_pid_file))}; exec ./RogueSquadron64Recomp " + " ".join(shlex.quote(a) for a in game_args)

            # The game draws on a shared Xvfb display (:99, started once and reused), so WSLg never shows its window or takes focus; RS64_WSL_SHOW=1 shows it on the desktop.
            if os.environ.get("RS64_WSL_SHOW") != "1":
                game = ("unset WAYLAND_DISPLAY; export DISPLAY=:99; "
                        "pgrep -f '^Xvfb :99' >/dev/null || (setsid Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp >/dev/null 2>&1 &); "
                        "for i in $(seq 50); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done; " + game)

            script = (f"{exports}"
                      "export VK_ICD_FILENAMES=$HOME/mesa-dzn/share/vulkan/icd.d/dzn_icd.x86_64.json; "
                      "export LD_LIBRARY_PATH=/usr/lib/wsl/lib:$HOME/mesa-dzn/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH; "
                      f"cd {shlex.quote(self.game_path(exe_dir))} && {game}")
            self.proc = subprocess.Popen(["wsl.exe", "-e", "bash", "-lc", script], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        elif platform == "ssh":
            # The desktop session's display, as tools/release/linux/test-remote.sh finds it, and the bundle's libraries from the machine's install (RS64_SSH_LIBS).
            self.ssh_sync(exe_dir, video_cfg)
            libs = os.environ.get("RS64_SSH_LIBS", "$HOME/rs64/lib")
            exports = "".join(f"export {k}={shlex.quote(v)}; " for k, v in game_env.items())
            script = ("uid=$(id -u); w=$(ls /run/user/$uid 2>/dev/null | grep -m1 '^wayland-[0-9]*$'); x=$(ls /tmp/.X11-unix 2>/dev/null | head -1 | sed 's/^X/:/'); "
                      "export XDG_RUNTIME_DIR=/run/user/$uid DISPLAY=${x:-:0}; [ -n \"$w\" ] && export WAYLAND_DISPLAY=$w; "
                      f"export LD_LIBRARY_PATH={libs}:$LD_LIBRARY_PATH; echo $$ > {self.remote_dir}/mcp.pid; {exports}"
                      f"cd {self.remote_dir} && chmod +x RogueSquadron64Recomp && exec ./RogueSquadron64Recomp " + " ".join(shlex.quote(a) for a in game_args))
            self.proc = subprocess.Popen([SSH_EXE, "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-L", f"{self.port}:127.0.0.1:{self.port}",
                                          self.ssh_target, script], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        elif platform == "android":
            # No command line on Android: the variables (the bridge port included) go in roguesq_env.txt, and --mute becomes gain 0.
            game_env["ROGUESQ_MCP_PORT"] = str(self.port)
            game_env["ROGUESQ_VIDEO_CONFIG"] = ANDROID_VIDEO
            game_env["ROGUESQ_AUDIO_GAIN"] = "0"
            env_file = os.path.join(self.session_dir, "roguesq_env.txt")
            with open(env_file, "w", encoding="utf-8", newline="\n") as f:
                f.write("".join(f"{k}={v}\n" for k, v in game_env.items()))
            self.android_sync(exe_dir, video_cfg, env_file)
            adb(self.serial, "forward", f"tcp:{self.port}", f"tcp:{self.port}")
            adb(self.serial, "logcat", "-c")
            adb(self.serial, "shell", "am", "start", "-W", "-n", f"{ANDROID_PACKAGE}/.MainActivity", timeout=60)
            self.logcat = subprocess.Popen([ADB, "-s", self.serial, "logcat", "-v", "raw", "-s", "RS64:*"], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
            self.proc = AndroidProcess(self.serial)
        else:
            full_env = dict(os.environ)
            full_env.update(game_env)
            self.proc = subprocess.Popen([exe] + game_args, cwd=work_dir, env=full_env, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)

        log.close()

        deadline = time.time() + timeout_s
        while time.time() < deadline:
            if not self.alive():
                tail = self.log_tail()
                if "unknown option '--mcp-port'" in tail:
                    raise GameError(f"the {config} build has no MCP bridge; configure with -DRS64_MCP=ON (or use Debug) and rebuild")
                raise GameError(f"game exited (code {self.proc.returncode}) during launch:\n{tail}")
            # An ssh forward accepts the connection before the remote bridge listens, then drops it, so wait for the game to say it listens.
            if platform == "ssh" and "[mcp] listening" not in self.log_tail(200):
                time.sleep(0.25)
                continue
            try:
                self.sock = socket.create_connection(("127.0.0.1", self.port), timeout=1)
                break
            except OSError:
                time.sleep(0.25)
        else:
            self.close()
            raise GameError(f"bridge did not answer within {timeout_s}s:\n{self.log_tail()}")

        self.sock.settimeout(None)
        threading.Thread(target=self._reader, args=(self.sock,), daemon=True).start()
        self.call("ping", {}, timeout_s=10)
        return self.status()

    def attach(self, port=DEFAULT_BRIDGE_PORT):
        """Connect to a game the user started (Debug builds serve the bridge on DEFAULT_BRIDGE_PORT). close() only hangs up; the game keeps running."""
        if self.alive():
            raise GameError(f"already connected to a game (pid {self.proc.pid}); close it first")

        pid = listening_pid(port)
        if pid == 0:
            raise GameError(f"no game is serving the bridge on 127.0.0.1:{port} (a Debug build started without ROGUESQ_MCP_PORT=0, or one passed --mcp-port {port})")

        self.new_session_dir()
        # The game's console is not captured: wait_log and log_tail see nothing.
        self.log_path = os.path.join(self.session_dir, "game.log")
        open(self.log_path, "wb").close()
        self.port = port
        self.proc = ExternalProcess(pid)
        self.attached = True
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.sock.settimeout(None)
        threading.Thread(target=self._reader, args=(self.sock,), daemon=True).start()
        self.call("ping", {}, timeout_s=10)
        return self.status()

    def _reader(self, sock):
        f = sock.makefile("r", encoding="utf-8")
        try:
            for line in f:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                with self.lock:
                    slot = self.pending.get(msg.get("id"))
                if slot is not None:
                    slot["reply"] = msg
                    slot["event"].set()
        except OSError:
            pass

    def call(self, method, params=None, timeout_s=30):
        if not self.alive() and self.proc is not None and not self.attached:
            raise GameError(f"game exited (code {self.proc.returncode}); launch it again")
        if self.sock is None:
            raise GameError("game not launched")

        with self.lock:
            rid = self.next_id
            self.next_id += 1
            slot = {"event": threading.Event(), "reply": None}
            self.pending[rid] = slot

        try:
            line = json.dumps({"id": rid, "method": method, "params": params or {}}) + "\n"
            try:
                self.sock.sendall(line.encode("utf-8"))
            except OSError:
                pass

            deadline = time.time() + timeout_s
            # A long call (pause_at, step, a capture) ends early on a crash or stuck line in the log, or when the game stops drawing without being held:
            # the bridge answers frame_info on its own thread while this call waits.
            watch = timeout_s > 10 and method != "frame_info"
            # A wait for the next mission (next, after) outlives the current one on purpose.
            on_ls = (params or {}).get("clock") in ("ingame", "ls") and not (params or {}).get("next") and "after" not in (params or {})
            log_at = os.path.getsize(self.log_path) if watch and self.log_path and os.path.exists(self.log_path) else 0
            fail = re.compile(WAIT_LOG_FAIL)
            last_dl, moved_at, checked_at = None, time.time(), time.time()
            idle = MenuIdle()
            while not slot["event"].wait(0.05):
                if not self.alive():
                    code = self.proc.returncode if self.proc else None
                    raise GameError(f"game exited (code {code}):\n{self.log_tail()}")
                if time.time() > deadline:
                    raise GameError(f"{method}: no reply within {timeout_s}s")
                if watch and time.time() - checked_at >= 2:
                    checked_at = time.time()
                    with open(self.log_path, "rb") as f:
                        f.seek(log_at)
                        chunk = f.read()
                    done = chunk.rfind(b"\n") + 1
                    log_at += done
                    for text in chunk[:done].decode("utf-8", errors="replace").splitlines():
                        if fail.search(text):
                            raise GameError(f"{method}: stopped, the log says: {text}")
                        if on_ls and "[ls] session ended" in text:
                            raise MissionEnded(f"{method}: {text}")
                    try:
                        info = self.call("frame_info", timeout_s=5)
                    except GameError:
                        continue
                    if not self.attached:
                        idle.check(info, method)
                    # On the lockstep clock, progress is that clock: it stops at a game over while the game keeps drawing.
                    dl = info.get("clocks", {}).get("ingame" if on_ls else "dl")
                    if info.get("held") or dl != last_dl:
                        last_dl, moved_at = dl, checked_at
                    elif on_ls and dl is None:
                        moved_at = checked_at
                    elif checked_at - moved_at >= CALL_STALL_S:
                        if on_ls:
                            raise MissionEnded(f"{method}: the lockstep clock stopped at {dl} for {CALL_STALL_S}s (state {info.get('state')}): the mission ended")
                        raise GameError(f"{method}: no progress for {CALL_STALL_S}s (no display list at dl {dl}, state {info.get('state')}, not held)")
        finally:
            with self.lock:
                self.pending.pop(rid, None)

        reply = slot["reply"]
        if not reply.get("ok"):
            raise GameError(f"{method}: {reply.get('error')}")
        return reply.get("result")

    def dump_texture(self, fb, proj, call, tile=0):
        """Dump one draw tile's TMEM and decode it: returns the .tmem, .json and .png paths."""
        info = self.call("get_draw", {"fb": fb, "proj": proj, "call": call})
        tiles = info["tile_list"]
        if not 0 <= tile < len(tiles):
            raise GameError(f"tile must be in [0, {len(tiles)})")
        name = tiles[tile].get("tmem_hash") or tiles[tile].get("tile_copy_id", "tile")
        path = os.path.join(self.session_dir, "tex", f"{name}.tmem")
        r = self.call("dump_tmem", {"fb": fb, "proj": proj, "call": call, "tile": tile, "path": self.game_path(path)})
        png = tmem_decode.decode_file(path)
        return {"tmem_path": path, "json_path": path + ".json", "png_path": png, "meta": r["meta"]}

    def screenshot(self, path=None):
        """PNG of the game window's client area, found by this server's own PID; returns path, size and distinct colour count."""
        if not self.alive():
            raise GameError("game not running")
        if path is None:
            try:
                dl = self.call("frame_info", timeout_s=2)["clocks"].get("dl", 0)
            except GameError:
                dl = "nodl"
            path = os.path.join(self.session_dir, "shots", f"{dl}_{int(time.time() * 1000) % 100000}.png")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        # The game saves its own color buffer; window capture is the fallback (it reads black when the swapchain bypasses DWM).
        try:
            r = self.call("capture_frame", {"path": self.game_path(path)}, timeout_s=4)
            if self.platform == "android":
                adb(self.serial, "pull", self.game_path(path), path)
            elif self.platform == "ssh":
                self.ssh_pull(path)
            return {"path": path, "width": r["width"], "height": r["height"], "colours": r["colours"]}
        except GameError:
            if self.platform != "windows" or not WINDOWS:
                raise
        rgba, w, h = capture_window(self.proc.pid)
        tmem_decode.write_png(path, rgba, w, h)
        colours = len(set(rgba[i:i + 4] for i in range(0, min(len(rgba), 4 * 65536), 4)))
        return {"path": path, "width": w, "height": h, "colours": colours}

    def read_symbol(self, name, size=4):
        """Read a data or function symbol from syms/ by name."""
        addr = symbol_table().get(name)
        if addr is None:
            raise GameError(f"no symbol named {name}")
        return {"name": name, "addr": addr, **self.call("rdram_read", {"addr": addr, "size": size})}

    def loaded_models(self):
        """The level's loaded models (walkMeshdef0List's table: 25 u16 hash chains at 0x801394B0 into 12-byte entries at 0x80139020, +0 next, +4 the model, its name at +0)."""
        heads = bytes.fromhex(self.call("rdram_read", {"addr": 0x801394B0, "size": 50})["hex"])
        entries = bytes.fromhex(self.call("rdram_read", {"addr": 0x80139020, "size": 0x490})["hex"])
        models = []
        for chain in range(25):
            idx = int.from_bytes(heads[chain * 2:chain * 2 + 2], "big")
            hops = 0
            while idx != 0xFFFF and idx * 12 + 8 <= len(entries) and hops < 1024:
                e = entries[idx * 12:idx * 12 + 12]
                model = int.from_bytes(e[4:8], "big")
                name = bytes.fromhex(self.call("rdram_read", {"addr": model, "size": 16})["hex"]).split(b"\0")[0].decode("ascii", "replace")
                models.append({"name": name, "model": f"0x{model:08X}"})
                idx = int.from_bytes(e[0:2], "big")
                hops += 1
        return {"count": len(models), "models": sorted(models, key=lambda m: m["name"])}

    # Handlers that are never something to shoot: falling debris, explosions and the player's own parts. 0x8005C874 (misnamed audioCueDispatcherNpcHandler) is the laser bolt.
    NOT_TARGETS = {"npcDebris1Update", "updateDestructionDebrisNpc", "playerAtStUpdate", "orientedNpcHandler"}
    LASER = "audioCueDispatcherNpcHandler"

    def targets(self, max_dist=0.0, limit=40, bolts=False):
        """Every live object in the NPC slot table (0x80130BB0 -> 8-byte slots -> context: +0 handler, +8 position pointer; one object can fill several slots), named by its handler, with distance, bearing (+ right) and elevation (+ up; world Y points down) from player 1's craft (0x80137DC0 position, +0xC forward)."""
        ram = RamReader(self)
        rd, u32, u16, vec, ok = ram.rd, ram.u32, ram.u16, ram.vec, ram.ok
        names = function_names()
        me = vec(0x80137DC0)
        fwd = vec(0x80137DCC)
        heading = math.atan2(fwd[0], fwd[2])
        my_slot = u16(0x80137DBA)
        found = []
        walker = None
        seen = set()
        for slot, ctx in ram.live_slots():
            if not ok(ctx, 0x40) or ctx in seen:
                continue
            seen.add(ctx)
            if slot == my_slot:
                block = u32(ctx + 4)
                walker = block if ok(block, 0x100) else None
                continue
            handler = u32(ctx)
            kind = names.get(handler, f"0x{handler:08X}")
            # Context flag 0x10: destroyed (a turret's wreck keeps its slot).
            if kind == self.LASER:
                if not bolts:
                    continue
                kind = "laser"
            if kind in self.NOT_TARGETS or u16(ctx + 0x14) & 0x10:
                continue
            at = u32(ctx + 8)
            if not ok(at, 12):
                continue
            p = vec(at)
            d = [p[i] - me[i] for i in range(3)]
            flat = math.hypot(d[0], d[2])
            dist = math.hypot(flat, d[1])
            if not all(math.isfinite(v) for v in p) or (max_dist and dist > max_dist):
                continue
            bearing = math.degrees((math.atan2(d[0], d[2]) - heading + math.pi) % (2 * math.pi) - math.pi)
            found.append({"slot": slot, "kind": kind, "dist": round(dist, 1), "bearing": round(bearing, 1), "elev": round(math.degrees(math.atan2(-d[1], flat)), 1), "pos": [round(v, 2) for v in p], "flags": f"0x{u16(ctx + 0x14):04X}"})
        found.sort(key=lambda t: t["dist"])
        kinds = {}
        for t in found:
            kinds[t["kind"]] = kinds.get(t["kind"], 0) + 1
        out = {"player": {"pos": [round(v, 2) for v in me], "heading": round(math.degrees(heading), 1), "slot": my_slot}, "kinds": kinds, "targets": found[:limit]}
        if walker is not None:
            out["player"]["walker_hp"] = struct.unpack(">i", rd(walker + 0xB0, 4))[0]
        return out

    def objects(self, kind="", near=None, radius=0.0, limit=200):
        """Every live object in the NPC slot table grouped by kind, with nothing left out (shots, debris, effects and destroyed wrecks
        as well as units). kind filters by a substring of the kind or handler name; near [x, y, z] with radius keeps those within it."""
        ram = RamReader(self)
        u32, u16, vec, ok = ram.u32, ram.u16, ram.vec, ram.ok
        names = function_names()
        seen = set()
        counts = {}
        found = []
        for slot, ctx in ram.live_slots():
            if not ok(ctx, 0x40) or ctx in seen:
                continue
            seen.add(ctx)
            handler = names.get(u32(ctx), f"0x{u32(ctx):08X}")
            label = "laser" if handler == self.LASER else handler
            if u16(ctx + 0x14) & 0x10:
                label += " (destroyed)"
            counts[label] = counts.get(label, 0) + 1
            if kind and kind.lower() not in label.lower() and kind.lower() not in handler.lower():
                continue
            at = u32(ctx + 8)
            p = vec(at) if ok(at, 12) else None
            if near is not None and (p is None or math.dist(p, near) > radius):
                continue
            found.append({"slot": slot, "kind": label, "handler": handler, "pos": [round(v, 2) for v in p] if p else None})
        return {"counts": dict(sorted(counts.items(), key=lambda kv: -kv[1])), "total": sum(counts.values()), "objects": found[:limit], "matched": len(found)}

    def focus_ctx(self, target):
        """The NPC context of a level object name (a DAT item, case-insensitive) or an NPC slot number."""
        ram = RamReader(self)
        u32, u16, ok = ram.u32, ram.u16, ram.ok
        table = u32(0x80130BB0)
        slot = target if isinstance(target, int) else None
        if slot is None:
            dat = u32(0x801375D8)
            n = u32(dat) if ok(dat, 8) else 0
            lst = u32(dat + 4) if n else 0
            for i in range(min(n, 4096)):
                it = u32(lst + i * 4)
                if ok(it, 0x10) and ram.cstr(u32(it + 0xC)).lower() == str(target).lower():
                    slot = u16(it + 6)
                    break
            else:
                raise GameError(f"no level object named {target}")
            if slot == 0xFFFF:
                raise GameError(f"{target} is not spawned (units stream in near the player)")
        ctx = u32(table + slot * 8) if slot < 0x800 else 0
        if not ok(ctx, 0x40):
            raise GameError(f"slot {slot} holds no object")
        return ctx

    def focus(self, params):
        """Send a focus change; on a held frame, step three so it is drawn (the picture trails the game by two)."""
        r = self.call("focus", params)
        if self.call("frame_info").get("held"):
            self.call("step", {"frames": 3, "clock": "dl", "timeout_s": 30}, 45)
        return r

    KILL_LINE = re.compile(r"\[kill\] (\S+) (\S+) sub ([0-9A-F]+) side (\d+)(?: \(enemy\))? kills (\d+) handler ([0-9A-F]+) at (\S+)")

    def kills(self, since=0):
        """The units destroyed so far this launch, from the game's [kill] lines (ROGUESQ_LOG_KILLS, on for every MCP launch), oldest first after the first since."""
        names = function_names()
        out = []
        try:
            with open(self.log_path, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    m = self.KILL_LINE.search(line)
                    if m:
                        clock, name, sub, side, total, handler, at = m.groups()
                        out.append({"clock": clock, "name": name, "subtype": f"0x{sub}", "side": int(side), "enemy": side == "2", "kill_count": int(total), "kind": names.get(int(handler, 16), f"0x{handler}"), "at": [float(v) for v in at.split(",")]})
        except OSError:
            pass
        return {"total": len(out), "enemies": sum(1 for k in out if k["enemy"]), "kills": out[since:]}

    def objectives(self):
        """The mission's objective state and the level objects that change it. Booleans u8[128] at 0x801388A0, counts s32[128] at 0x80138060 (moved +0xA00000 while the co-op mod is loaded), timers f32[8] at 0x8010C9F8, all 1-based. DAT items: *(0x801375D8) = count, +4 the item list; an item has its name at +0xC, position +0x10, live slot +6 (0xFFFF = not spawned) and its death effect at +0x70: count[+0x70] += +0x74, flag[+0x78] = +0x7C, count[+0x80] += +0x84."""
        ram = RamReader(self)
        u32, u16, vec, ok = ram.u32, ram.u16, ram.vec, ram.ok
        moved = 0x80138060 + 0xA00000
        counts_at = moved if any(ram.rd(moved, 0x200)) else 0x80138060
        flags = ram.rd(0x801388A0, 0x80)
        counts = [struct.unpack(">i", ram.rd(counts_at + i * 4, 4))[0] for i in range(128)]
        me = vec(0x80137DC0)
        fwd = vec(0x80137DCC)
        heading = math.atan2(fwd[0], fwd[2])
        table = u32(0x80130BB0)
        dat = u32(0x801375D8)
        items = []
        n = u32(dat) if ok(dat, 8) else 0
        lst = u32(dat + 4) if n else 0
        for i in range(min(n, 4096)):
            it = u32(lst + i * 4)
            if not ok(it, 0x100):
                continue
            c1, a1, fl, fv, c2, a2 = (u32(it + o) for o in (0x70, 0x74, 0x78, 0x7C, 0x80, 0x84))
            effect = []
            if 1 <= c1 <= 128 and a1:
                effect.append(f"count{c1}+={a1}")
            if 1 <= fl <= 128:
                effect.append(f"flag{fl}={fv}")
            if 1 <= c2 <= 128 and a2 and a2 < 0x10000:
                effect.append(f"count{c2}+={a2}")
            if not effect:
                continue
            slot = u16(it + 6)
            ctx = u32(table + slot * 8) if slot < 0x800 else 0
            # Slot 0xFFFF: not spawned yet, or killed and removed.
            state = "inactive" if slot == 0xFFFF else ("dead" if not ok(ctx, 0x40) or u16(ctx + 0x14) & 0x10 else "alive")
            p = vec(it + 0x10)
            live_at = u32(ctx + 8) if state == "alive" else 0

            # A live unit is where it is now (context +8 points at its position), not where the level placed it.
            if ok(live_at, 12) and all(math.isfinite(v) for v in vec(live_at)):
                p = vec(live_at)

            d = [p[k] - me[k] for k in range(3)]
            bearing = math.degrees((math.atan2(d[0], d[2]) - heading + math.pi) % (2 * math.pi) - math.pi)
            items.append({"dat": i, "slot": slot, "pos": [round(v, 2) for v in p], "name": ram.cstr(u32(it + 0xC)), "state": state, "effect": " ".join(effect), "dist": round(math.hypot(d[0], d[2]), 1), "bearing": round(bearing, 1)})
        return {
            "level": u32(0x80130B70),
            "flags": {i + 1: v for i, v in enumerate(flags) if v},
            "counts": {i + 1: v for i, v in enumerate(counts) if v},
            "timers": [round(t, 2) for t in vec(0x8010C9F8, 8)],
            "items": items,
        }

    def walk_dl(self, addr="task"):
        """Dump RDRAM and walk a display list offline with tools/debug/validate/f5_dl_walk.py (default: the current gfx task)."""
        dl = self.call("frame_info")["clocks"]["dl"]
        dump = os.path.join(self.session_dir, f"rdram_dl{dl}.bin")
        self.call("rdram_dump", {"path": self.game_path(dump)}, 60)
        out = os.path.join(self.session_dir, f"dl_walk_{dl}_{addr}.txt")
        walker = os.path.join(REPO, "tools", "debug", "validate", "f5_dl_walk.py")
        # A child Python inheriting the MCP stdin pipe blocks at startup while FastMCP has a read pending on it.
        r = subprocess.run([sys.executable, walker, dump, addr], capture_output=True, text=True, timeout=300, stdin=subprocess.DEVNULL)
        with open(out, "w", encoding="utf-8") as f:
            f.write(r.stdout + r.stderr)
        return {"walk_path": out, "dump_path": dump, "exit_code": r.returncode, "tail": (r.stdout + r.stderr)[-3000:]}

    def wait_log(self, pattern, timeout_s=30, from_start=False, fail_pattern=WAIT_LOG_FAIL, repeat=False):
        """Wait for a regex to appear in the game's log (stdout+stderr): new lines only unless from_start. A fail_pattern line ends the wait
        with an error at once; timeout_s is capped at WAIT_LOG_MAX_S. Without repeat, a pattern already printed errors at once."""
        regex = re.compile(pattern)
        fail = re.compile(fail_pattern) if fail_pattern else None
        timeout_s = min(timeout_s, WAIT_LOG_MAX_S)
        offset = 0 if from_start else os.path.getsize(self.log_path)

        if offset and not repeat:
            with open(self.log_path, "rb") as f:
                seen = [line for line in f.read(offset).decode("utf-8", errors="replace").splitlines() if regex.search(line)]
            if seen:
                raise GameError(f"{pattern!r} already printed before this wait: {seen[-1]} (from_start=true takes it, repeat=true waits for another)")

        deadline = time.time() + timeout_s
        last_dl, moved_at, checked_at = None, time.time(), 0.0
        idle = MenuIdle()
        while True:
            if self.sock is not None and time.time() - checked_at >= 2:
                checked_at = time.time()
                try:
                    info = self.call("frame_info", timeout_s=5)
                except Exception:
                    info = None
                if info and not self.attached:
                    idle.check(info, f"wait_log {pattern!r}")
                dl = info and info.get("clocks", {}).get("dl")
                if info is None or info.get("held") or not dl or dl != last_dl:
                    last_dl, moved_at = dl, checked_at
                elif checked_at - moved_at >= WAIT_LOG_FROZEN_S:
                    raise GameError(f"game frozen before {pattern!r}: no display list for {WAIT_LOG_FROZEN_S}s at dl {dl}, state {info.get('state')} (hang_dump captures it)")
            with open(self.log_path, "rb") as f:
                f.seek(offset)
                chunk = f.read()
            # Only whole lines; a partial last line is read again next time.
            done = chunk.rfind(b"\n") + 1
            offset += done
            for line in chunk[:done].decode("utf-8", errors="replace").splitlines():
                if regex.search(line):
                    return {"line": line, "running": self.alive()}
                if fail and fail.search(line):
                    raise GameError(f"fail_pattern matched before {pattern!r}: {line}")
            if time.time() > deadline:
                raise GameError(f"no log line matched {pattern!r} within {timeout_s}s")
            if not self.alive():
                raise GameError(f"game exited (code {self.proc.returncode}) before {pattern!r}:\n{self.log_tail()}")
            time.sleep(0.25)

    def hang_dump(self):
        """Full-memory minidump of the running game, then tools/debug/reconstruct-freeze.py (game threads, queues) and host-stacks.py (symbolized host stacks; Debug only)."""
        if not self.alive():
            raise GameError("game not running")
        path = os.path.join(self.session_dir, f"hang_{time.strftime('%H%M%S')}.dmp")
        write_minidump(self.proc.pid, path)
        report = {"dump_path": path}
        for name, script in (("freeze", "reconstruct-freeze.py"), ("host_stacks", "host-stacks.py")):
            r = subprocess.run([sys.executable, os.path.join(REPO, "tools", "debug", script), path], capture_output=True, text=True, timeout=600, cwd=REPO, stdin=subprocess.DEVNULL)
            text_path = os.path.join(self.session_dir, f"{os.path.splitext(os.path.basename(path))[0]}_{name}.txt")
            with open(text_path, "w", encoding="utf-8") as f:
                f.write(r.stdout + r.stderr)
            report[name] = {"path": text_path, "tail": (r.stdout + r.stderr)[-4000:]}
        return report

    def kill_external(self):
        kill_pid(self.proc.pid)

    def disconnect(self):
        """Hang up on the bridge (shutdown first: the reader's makefile keeps a plain close() from ending the connection)."""
        if self.sock is not None:
            try:
                self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.sock.close()
            self.sock = None

    def close(self):
        # A quit the game runs itself clears the pad's trigger resistance and lightbar, which a kill leaves set.
        if not self.attached and self.sock is not None and self.alive():
            try:
                self.call("quit", timeout_s=2)
                self.proc.wait(timeout=5)
            except Exception:
                pass

        self.disconnect()
        if self.attached:
            status = self.status()
            self.proc = None
            self.attached = False
            return status

        if self.platform == "android" and self.proc is not None:
            adb(self.serial, "shell", "am", "force-stop", ANDROID_PACKAGE)
            adb(self.serial, "forward", "--remove", f"tcp:{self.port}")
            self.logcat.kill()
            self.proc.returncode = 0
            return self.status()

        if self.alive():
            # Killing wsl.exe leaves the Linux game running, so it is killed inside WSL by the pid its script wrote.
            if self.platform == "linux" and self.linux_pid_file and os.path.isfile(self.linux_pid_file):
                with open(self.linux_pid_file) as f:
                    pid = f.read().strip()
                if pid.isdigit():
                    subprocess.run(["wsl.exe", "-e", "kill", "-9", pid], capture_output=True)
            # Ending the ssh session can leave the remote game running, so it is killed there by the pid its script wrote.
            if self.platform == "ssh":
                self.ssh(f"kill -9 $(cat {self.remote_dir}/mcp.pid) 2>/dev/null")
            kill_pid(self.proc.pid, tree=True)
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                pass
        # RenderDoc makes the capture folder at startup, so a run that took no capture leaves it empty.
        if self.capture_dir:
            try:
                os.rmdir(self.capture_dir)
            except OSError:
                pass
            self.capture_dir = None
        return self.status()


INSTANCE_NAME = re.compile(r"[a-z0-9_-]{1,16}")


def select_instance(current, name):
    """Point the calling thread's tools at the game named name (p1, p2, ...); names become session folder suffixes."""
    if not INSTANCE_NAME.fullmatch(name or ""):
        raise GameError(f"instance must match {INSTANCE_NAME.pattern}, got {name!r}")
    current.name = name


class CurrentGame:
    """Stands in for one Game: every attribute is the game the calling thread selected, made on first use."""

    def __init__(self, games, current):
        self._games = games
        self._current = current

    def __getattr__(self, attr):
        name = self._current.name
        if name not in self._games:
            self._games[name] = Game()
            self._games[name].name = name
        return getattr(self._games[name], attr)


def launch_instance(games, name, config="Debug", env=None, args=None, timeout_s=60, record=None, settings=None, coop=None, skip_intro=None):
    """Launch games[name]. While another instance runs it gets its own game folder and must use the same build config; coop adds coop_env's variables under env."""
    game = games.setdefault(name, Game())
    game.name = name
    others = [g for n, g in games.items() if n != name and g.alive()]

    for other in others:
        if other.config and other.config != config:
            raise GameError(f"instance {other.name} runs {other.config}; launch {config} only after closing it")

    game_env = coop_env(coop, games) if coop else {}
    game_env.update(env or {})
    game.coop = coop
    game.mp_port = int(game_env.get("ROGUESQ_MP_PORT", 0)) if coop else 0
    if skip_intro is not None:
        game_env["ROGUESQ_SKIP_INTRO"] = str(int(skip_intro))
    return game.launch(config, game_env, args, timeout_s, record, settings, isolate=bool(others))


def self_test(config="Debug"):
    game = Game()
    try:
        r = game.launch(config)
        assert r["running"] and r["pid"] > 0, r
        assert game.call("rt64_status", {})["paused"] is False
        game.kill_external()
        t0 = time.time()
        try:
            game.call("rt64_status", {})
            raise AssertionError("call after kill succeeded")
        except GameError as e:
            assert "game exited" in str(e), e
        assert time.time() - t0 < 1.0, time.time() - t0
    finally:
        game.close()

    game = Game()
    try:
        game.launch(config, env={"ROGUESQ_BOOT_TARGET": "level:0"})
        dl0 = game.call("frame_info")["clocks"]["dl"]
        expect_error(lambda: game.call("list_draws"), "not paused")
        t0 = time.time()
        expect_error(lambda: game.call("pause_at", {"clock": "nonexistent", "frame": 1, "timeout_s": 5}, timeout_s=15), "timeout")
        assert 4.5 < time.time() - t0 < 8, time.time() - t0
        assert game.call("frame_info")["clocks"]["dl"] > dl0

        frozen = game.call("pause_at", {"clock": "mission", "frame": 300}, timeout_s=180)["picture"]
        assert frozen["clock"] == "mission" and frozen["frame"] == 300, frozen
        info = game.call("frame_info")
        assert info["held"] and info["rt64_paused"], info
        expect_error(lambda: game.call("pause_at", {"clock": "mission", "frame": 400}), "already paused")
        time.sleep(1)
        assert game.call("frame_info")["clocks"]["dl"] == frozen["dl_seq"]

        assert len(game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"]) == 8
        expect_error(lambda: game.call("rdram_read", {"addr": 0x7FFFFFFF, "size": 1}), "0x80000000")
        expect_error(lambda: game.call("rdram_read", {"addr": 0x81000000, "size": 1}), "outside valid RAM")
        game.call("rdram_read", {"addr": 0x80C00000, "size": 4})
        expect_error(lambda: game.call("rdram_read", {"addr": 0x80000000, "size": 65537}), "size")
        expect_error(lambda: game.call("rdram_write", {"addr": 0x80130B70, "hex": "abc"}), "even-length")
        original = game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"]
        game.call("rdram_write", {"addr": 0x80130B70, "hex": "12345678"})
        assert game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"] == "12345678"
        game.call("rdram_write", {"addr": 0x80130B70, "hex": original})
        assert game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"] == original

        summary = game.call("frame_summary")
        assert summary["draws"] > 0, summary
        fb, proj = next((f["index"], p["index"]) for f in summary["fb_pairs"] for p in f["projections"] if p["draws"] > 0)
        count = summary["fb_pairs"][fb]["projections"][proj]["draws"]
        listed = game.call("list_draws", {"fb": fb, "proj": proj})
        assert listed["total"] == count and len(listed["rows"]) == min(count, 500), listed["total"]
        for bad in (count, -1, 1.5):
            expect_error(lambda: game.call("get_draw", {"fb": fb, "proj": proj, "call": bad}), f"[0, {count})")
        draw = game.call("get_draw", {"fb": fb, "proj": proj, "call": 0, "vertices": True})
        assert "tile_list" in draw and "combiner" in draw and "vertices" in draw, draw.keys()
        assert len(draw["rdp"]["prim_color"]) == 4, draw["rdp"]
        shaders = game.call("get_draw", {"fb": fb, "proj": proj, "call": 0, "shader_dir": os.path.join(game.session_dir, "shaders")})["shader_files"]
        assert os.path.getsize(shaders["pixel"]) > 0 and os.path.getsize(shaders["vertex"]) > 0, shaders
        assert isinstance(game.call("frame_warnings")["warnings"], list)
        assert isinstance(game.call("sprite_commands")["commands"], list)
        assert {"fog", "lights", "look_at", "modify"} <= set(game.call("rsp_state"))
        vi = game.call("vi_info")
        assert vi["width"] > 0 and vi["fb_size"][0] > 0, vi

        user = game.call("get_config")["user"]
        flipped = game.call("set_config", {"user": {"fxaa": not user["fxaa"]}})["user"]
        assert flipped["fxaa"] != user["fxaa"]
        assert game.call("set_config", {"user": {"fxaa": user["fxaa"]}})["user"]["fxaa"] == user["fxaa"]
        expect_error(lambda: game.call("set_config", {"user": {"notASetting": 1}}), "unknown setting")
        features = game.call("rt_features")
        toggled = game.call("rt_features", {"set": {"lights": not features["lights"]}})
        assert toggled["lights"] != features["lights"], (features, toggled)
        game.call("rt_features", {"set": {"lights": features["lights"]}})
        expect_error(lambda: game.call("rt_features", {"set": {"bogus": True}}), "unknown feature")
        toggles = game.call("render_toggles")
        assert game.call("render_toggles", {"texture_replacement": not toggles["texture_replacement"]})["texture_replacement"] != toggles["texture_replacement"]
        game.call("render_toggles", {"texture_replacement": toggles["texture_replacement"]})

        dump_path = os.path.join(game.session_dir, "rdram.bin")
        assert game.call("rdram_dump", {"path": dump_path})["bytes"] == 0x800000
        with open(dump_path, "rb") as f:
            f.seek(0x130B70)
            assert f.read(4).hex() == game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"]

        center = [vi["fb_size"][0] / 2, vi["fb_size"][1] / 2]
        picked = game.call("pick", {"x": center[0], "y": center[1]})["draws"]
        assert picked and {"fb", "proj", "call"} <= set(picked[0]), picked
        expect_error(lambda: game.call("pick", {"x": "a"}), "x and y")
        assert game.read_symbol("gCurrentLevel")["hex"] == game.call("rdram_read", {"addr": 0x80130B70, "size": 4})["hex"]
        expect_error(lambda: game.read_symbol("noSuchSymbol"), "no symbol")
        walked = game.walk_dl()
        assert walked["exit_code"] == 0 and os.path.getsize(walked["walk_path"]) > 0, walked["tail"]
        assert "dl_addr" in game.call("frame_summary")["fb_pairs"][0]
        assert "client connected" in game.wait_log(r"\[mcp\] client connected", 5, from_start=True)["line"]
        expect_error(lambda: game.wait_log("never-printed-xyz", 1), "no log line")
        expect_error(lambda: game.wait_log("never-printed-xyz", 5, from_start=True, fail_pattern=r"\[mcp\] client connected"), "fail_pattern")
        expect_error(lambda: game.call("pause_when", {"addr": 0x80128EAE, "size": 3}), "size must be")
        expect_error(lambda: game.call("pause_when", {"addr": 0x80128EAE, "op": "bogus"}), "op must be")
        expect_error(lambda: game.call("pause_when", {"addr": 0x80128EAE}), "already paused")

        expect_error(lambda: game.call("press", {"buttons": ["bogus"]}), "unknown button")
        game.call("press", {"buttons": ["a"], "stick": [0, 1], "frames": 2})
        assert game.call("frame_info")["input"]["buttons"] == ["a"]
        held_from = game.call("step", {"frames": 3})["picture"]
        assert game.call("frame_info")["input"] is None, "press did not expire after its frames"
        game.call("press", {"buttons": ["start"]})
        game.call("release")
        assert game.call("frame_info")["input"] is None
        frozen = held_from

        rows = game.call("list_draws", {"limit": 5000})["rows"]
        textured = next(r for r in rows if r["tiles"] > 0 and r["tris"] > 4)
        dumped = game.dump_texture(textured["fb"], textured["proj"], textured["call"])
        meta = dumped["meta"]
        with open(dumped["tmem_path"], "rb") as f:
            rgba, w, h = tmem_decode.decode(f.read(), meta)
        assert (w, h) == (meta["width"], meta["height"]) and w * h > 0, meta
        assert len(set(rgba[i:i + 4] for i in range(0, len(rgba), 4))) > 1, "uniform texture"
        assert os.path.getsize(dumped["png_path"]) > 0
        expect_error(lambda: game.call("dump_tmem", {"fb": textured["fb"], "proj": textured["proj"], "call": textured["call"], "tile": 99, "path": "x"}), "tile must be")

        shot_a = game.screenshot()
        time.sleep(2)
        shot_b = game.screenshot()
        assert shot_a["width"] > 0 and shot_a["height"] > 0 and shot_a["colours"] > 1, shot_a
        assert open(shot_a["path"], "rb").read() == open(shot_b["path"], "rb").read(), "frozen screenshots differ"
        target_draw = game.call("pick", {"x": center[0], "y": center[1]})["draws"][0]
        game.call("highlight", {k: target_draw[k] for k in ("fb", "proj", "call")})
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() != open(shot_a["path"], "rb").read(), "highlight did not tint the picture"
        game.call("highlight", {"clear": True})
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() == open(shot_a["path"], "rb").read(), "clearing the highlight did not restore the picture"
        fb_view = game.call("view_framebuffer", {"index": 0})
        assert fb_view["index"] == 0, fb_view
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() != open(shot_a["path"], "rb").read(), "framebuffer view did not change the picture"
        game.call("view_framebuffer", {"index": -1})
        expect_error(lambda: game.call("view_framebuffer", {"index": 999}), "index must be")
        cam = game.call("free_cam", {"enabled": True})
        assert cam["enabled"] and all(abs(v) < 1e7 for v in cam["position"]), cam
        moved = game.call("free_cam", {"move": [0, 0, 1000]})
        delta = [b - a for a, b in zip(cam["position"], moved["position"])]
        assert 990 < sum(d * d for d in delta) ** 0.5 < 1010, delta
        assert sum(d * f for d, f in zip(delta, cam["forward"])) > 0, (delta, cam["forward"])
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() != open(shot_a["path"], "rb").read(), "free cam move did not change the picture"
        target = [p + f * 500 for p, f in zip(moved["position"], moved["forward"])]
        placed = game.call("free_cam", {"position": cam["position"], "target": target})
        assert all(abs(a - b) <= 1e-3 * max(1.0, abs(a)) for a, b in zip(placed["position"], cam["position"])), placed
        aim = [t - p for t, p in zip(target, cam["position"])]
        aim_len = sum(a * a for a in aim) ** 0.5
        assert sum(a / aim_len * f for a, f in zip(aim, placed["forward"])) > 0.999, (aim, placed["forward"])
        assert not game.call("free_cam", {"enabled": False})["enabled"]
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() == open(shot_a["path"], "rb").read(), "disabling free cam did not restore the picture"

        before = game.call("lights_list")["presets"]
        bright = {"enabled": True, "level": -2, "lights": [{"name": "l", "enabled": True, "description": {"position": [0, 0, 0], "attenuationRadius": 1e7, "diffuseColor": [8, 8, 8]}}]}
        game.call("lights_set", {"name": "mcp_selftest", "preset": bright})
        time.sleep(0.5)
        assert open(game.screenshot()["path"], "rb").read() == open(shot_a["path"], "rb").read(), "a light edit changed the frozen frame"
        assert game.call("lights_list")["presets"]["mcp_selftest"]["lights"][0]["name"] == "l"
        expect_error(lambda: game.call("lights_set", {"name": "bad", "preset": {"lights": 5}}), "malformed preset")
        expect_error(lambda: game.call("lights_set", {"name": "bad", "preset": {}}), "lights array")
        assert "bad" not in game.call("lights_list")["presets"]
        saved = game.call("lights_save", {"path": os.path.join(game.session_dir, "lights.json")})["path"]
        with open(saved, encoding="utf-8") as f:
            assert any(p["name"] == "mcp_selftest" for p in json.load(f)["presets"])
        assert game.call("lights_remove", {"name": "mcp_selftest"})["removed"]
        assert not game.call("lights_remove", {"name": "mcp_selftest"})["removed"]
        assert game.call("lights_list")["presets"] == before

        game.call("view_framebuffer", {"index": 0})
        game.call("view_draw", {"index": 3})
        game.call("free_cam", {"enabled": True})
        game.call("texture_dumping", {"dir": os.path.join(game.session_dir, "texdump")})
        game.call("resume")
        time.sleep(0.5)
        status = game.call("rt64_status")
        assert (status["framebuffer_index"], status["draw_index"], status["free_cam"], status["texture_dumping"]) == (-1, -1, False, False), status
        time.sleep(10)
        times = game.call("frame_times", {"samples": True})
        assert all(series["count"] > 0 for name, series in times.items() if name != "matching"), {k: v["count"] for k, v in times.items()}
        assert all(len(series.get("samples", [])) == series["count"] for series in times.values())
        assert 30.3 < times["present"]["avg"] < 36.3, times["present"]
        watched = game.call("pause_when", {"addr": 0x80128EAE, "size": 1, "op": "changes"}, timeout_s=30)["picture"]
        assert watched["watch"]["value"] != watched["watch"]["was"], watched
        game.call("resume")
        frozen = game.call("pause_at", {"clock": "dl", "frame": game.call("frame_info")["clocks"]["dl"] + 5})["picture"]

        if WINDOWS and RENDERDOC_DLL:
            rdc = game.call("renderdoc_capture", {"frames": 1}, timeout_s=40)["path"]
            assert rdc.endswith(".rdc") and os.path.isfile(rdc), rdc

        stepped = game.call("step", {"frames": 1})["picture"]
        assert stepped["dl_seq"] == frozen["dl_seq"] + 1, (frozen, stepped)
        stepped = game.call("step", {"frames": 2, "clock": "mission"})["picture"]
        assert stepped["clocks"]["mission"] == frozen["clocks"]["mission"] + 3, (frozen, stepped)

        game.call("resume")
        time.sleep(1)
        info = game.call("frame_info")
        assert not info["held"] and not info["rt64_paused"] and info["clocks"]["dl"] > stepped["dl_seq"], info

        threading.Timer(2.0, game.kill_external).start()
        t0 = time.time()
        expect_error(lambda: game.call("pause_at", {"clock": "nonexistent", "frame": 1, "timeout_s": 60}, timeout_s=90), "game exited")
        assert time.time() - t0 < 3.0, time.time() - t0
    finally:
        game.close()
    game = Game()
    try:
        game.launch(config, env={"ROGUESQ_BOOT_TARGET": "level:0"})
        game.disconnect()
        time.sleep(0.5)
        # What a browser fetch() puts on the wire: HTTP headers, then a JSON line in the body. The bridge must hang up before the body runs.
        browser = http.client.HTTPConnection("127.0.0.1", game.port, timeout=5)
        data, closed = b"", False
        try:
            browser.request("POST", "/", body='{"id":5,"method":"ping","params":{}}\n', headers={"Content-Type": "text/plain"})
            while True:
                chunk = browser.sock.recv(4096)
                if not chunk:
                    closed = True
                    break
                data += chunk
        except ConnectionError:
            closed = True
        except socket.timeout:
            pass
        browser.close()
        assert closed and b"pong" not in data and b"busy" not in data, ("an HTTP request reached the bridge", data)

        reconnect(game)
        target = game.call("frame_info")["clocks"]["dl"] + 60
        threading.Thread(target=lambda: swallow(lambda: game.call("pause_at", {"clock": "dl", "frame": target}, timeout_s=20)), daemon=True).start()
        time.sleep(0.3)
        game.disconnect()
        time.sleep(5)
        reconnect(game)
        info = game.call("frame_info")
        assert not info["held"] and not info["rt64_paused"], ("a pause pending at disconnect stuck", info)
        dl = info["clocks"]["dl"]
        time.sleep(1)
        assert game.call("frame_info")["clocks"]["dl"] > dl
    finally:
        game.close()

    # Enter on PASSCODES must apply the code on ENTER CODE (row 2), not land on the hidden row 1 that opens ELITE ROGUES.
    game = Game()
    try:
        game.launch(config, env={"ROGUESQ_BOOT_TARGET": "menu:OPTIONS/PASSCODES", "ROGUESQ_FIXED_STEP": "0"})
        game.call("pause_at", {"clock": "menu.passcodes", "frame": 60}, timeout_s=180)
        game.call("rdram_write", {"addr": 0x80130B58, "hex": "00000000"})
        game.call("resume")
        post_text(game.proc.pid, "WOISTHAN\n", 8)
        time.sleep(1.5)
        state = game.call("frame_info")["state"]
        cheats = int(game.call("rdram_read", {"addr": 0x80130B58, "size": 4})["hex"], 16)
        assert state == "menu.passcodes" and cheats & 0x08000000, (state, hex(cheats))
    finally:
        game.close()
    print("self-test OK")


def self_test_instances():
    games, current = {}, threading.local()
    proxy = CurrentGame(games, current)

    select_instance(current, "p1")
    assert proxy.name == "p1" and list(games) == ["p1"]
    select_instance(current, "p3")
    expect_error(lambda: proxy.call("frame_info"), "not launched")
    expect_error(lambda: select_instance(current, "Bad/Name"), "instance")
    expect_error(lambda: select_instance(current, "p1\n"), "instance")

    a, b = Game(), Game()
    a.name, b.name = "p1", "p2"
    dirs = (a.new_session_dir(), b.new_session_dir())
    assert dirs[0] != dirs[1], dirs

    for d in dirs:
        os.rmdir(d)

    src = os.path.join(REPO, "dumps", "mcp", "stage_test_src")
    dst = os.path.join(REPO, "dumps", "mcp", "stage_test_dst")
    staged = ("rogue_squadron.z64", "rs64.n64.us.1.0.z64", "roguesq_video.json", "mods.json", "saves/pilot.sav", "mod_config/a.json", "mods/multiplayer-native/mod.json")

    for rel in staged + ("RogueSquadron64Recomp.pdb",):
        os.makedirs(os.path.dirname(os.path.join(src, rel)), exist_ok=True)
        open(os.path.join(src, rel), "w").close()

    try:
        assert stage_work_dir(src, dst) == dst
        for rel in staged:
            assert os.path.isfile(os.path.join(dst, rel)), rel
        assert not os.path.exists(os.path.join(dst, "RogueSquadron64Recomp.pdb"))
    finally:
        shutil.rmtree(src)
        shutil.rmtree(dst, ignore_errors=True)

    expect_error(lambda: coop_env("join", {"p1": a}), "no running host")
    expect_error(lambda: coop_env("solo", {}), "coop")
    env = coop_env("host", {})
    assert env["ROGUESQ_MP"] == "host" and env["ROGUESQ_MP_UPNP"] == "0" and env["ROGUESQ_MP_TRANSPORT"] == "enet", env
    assert env["ROGUESQ_WINDOW_POS"] == "left" and 0 < int(env["ROGUESQ_MP_PORT"]) < 65536, env

    host = Game()
    host.coop, host.mp_port = "host", int(env["ROGUESQ_MP_PORT"])
    host.alive = lambda: True
    join = coop_env("join", {"p1": host})
    assert join["ROGUESQ_MP"] == "join" and join["ROGUESQ_MP_ADDR"] == "127.0.0.1" and join["ROGUESQ_MP_PORT"] == env["ROGUESQ_MP_PORT"], join
    assert join["ROGUESQ_WINDOW_POS"] == "right", join

    # Slots 3 and 5 are free (list 3 -> 5) but keep stale contexts; slot 4 is live.
    ram = bytearray(0x800000)
    struct.pack_into(">I", ram, 0x130BB0, 0x80200000)
    struct.pack_into(">H", ram, 0x130BB4, 3)
    for slot, ctx, nxt in ((3, 0x80300000, 5), (4, 0x80300040, 0xFFFF), (5, 0x80300080, 0xFFFF)):
        struct.pack_into(">IH", ram, 0x200000 + slot * 8, ctx, nxt)

    def fake_read(_method, args):
        at = args["addr"] - 0x80000000
        return {"hex": bytes(ram[at:at + args["size"]]).hex()}

    live = [(s, c) for s, c in RamReader(types.SimpleNamespace(call=fake_read)).live_slots() if c]
    assert live == [(4, 0x80300040)], live

    print("instance test OK")


def self_test_pair():
    """Two Debug instances in scripted co-op: both reach the mission together, hold and step on their own, and a long hold keeps the session."""
    games = {}
    boot = {"ROGUESQ_BOOT_TARGET": "level:0"}

    try:
        launch_instance(games, "p1", env=boot, coop="host")
        expect_error(lambda: launch_instance(games, "p2", config="Release", coop="join"), "runs Debug")
        launch_instance(games, "p2", env=boot, coop="join")
        host, client = games["p1"], games["p2"]
        assert os.path.dirname(client.log_path) != os.path.dirname(host.log_path)
        assert os.path.isfile(os.path.join(client.session_dir, "work", "rogue_squadron.z64"))

        for g in (host, client):
            g.wait_log(r"\[ghost\] peer in mission", timeout_s=120, from_start=True)

        for g in (host, client):
            g.call("pause_at", {"clock": "mission", "frame": 300}, timeout_s=180)

        held = client.call("frame_info")["clocks"]["mission"]
        host_frame = host.call("step", {"frames": 30, "clock": "mission"}, timeout_s=60)["picture"]["clocks"]["mission"]
        assert host_frame >= 330, host_frame
        assert client.call("frame_info")["held"] and client.call("frame_info")["clocks"]["mission"] == held

        # Past the 10 s mission-start wait and the 5-10 s ENet timeout: the link lives on its own thread.
        time.sleep(15)

        for g in (host, client):
            assert g.alive(), g.log_tail()
            g.call("resume")

        time.sleep(5)

        for g in (host, client):
            assert "[ghost] peer left" not in g.log_tail(400), g.log_tail()
    finally:
        for g in games.values():
            g.close()

    print("pair test OK")


def reconnect(game):
    game.disconnect()
    game.sock = socket.create_connection(("127.0.0.1", game.port), timeout=5)
    game.sock.settimeout(None)
    threading.Thread(target=game._reader, args=(game.sock,), daemon=True).start()


def swallow(fn):
    try:
        fn()
    except GameError:
        pass


def expect_error(fn, text):
    try:
        fn()
    except GameError as e:
        assert text in str(e), e
        return
    raise AssertionError(f"expected an error containing {text!r}")


def server_log_path() -> str:
    return os.path.join(REPO, "dumps", "mcp", "rs64_mcp_server.log")


def log_crash(where: str, exc_type, exc, tb) -> None:
    import traceback

    try:
        os.makedirs(os.path.dirname(server_log_path()), exist_ok=True)

        with open(server_log_path(), "a", encoding="utf-8") as f:
            f.write(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} {where}\n")
            f.write("".join(traceback.format_exception(exc_type, exc, tb)))
    except OSError:
        pass


def quiet_cancel() -> None:
    import mcp.shared.session as session

    # The SDK answers a cancelled request with an error, which the client no longer knows: Claude Code takes that as a protocol error and closes the
    # connection, and the launched game with it. The spec says a cancelled request gets no response.
    async def cancel(self) -> None:
        if self._cancel_scope:
            self._cancel_scope.cancel()

        self._completed = True

    session.RequestResponder.cancel = cancel


def serve():
    import anyio
    from mcp.server.fastmcp import FastMCP, Image

    import inspect

    sys.excepthook = lambda t, e, tb: log_crash("server", t, e, tb)
    threading.excepthook = lambda a: log_crash(f"thread {a.thread.name if a.thread else '?'}", a.exc_type, a.exc_value, a.exc_traceback)
    quiet_cancel()

    mcp = FastMCP("rs64")
    games = {}
    current = threading.local()
    game = CurrentGame(games, current)

    def in_instance(fn, instance, args, kwargs):
        select_instance(current, instance)
        return fn(*args, **kwargs)

    # FastMCP runs a plain function on its event loop, so one waiting call (pause_at) held every other tool, close included, until it returned.
    # Every tool also takes instance (default p1), the game it acts on, so one server drives a co-op pair.
    def tool(**opts):
        def register(fn):
            @functools.wraps(fn)
            async def run(*args, instance: str = "p1", **kwargs):
                # A cancelled call returns at once; its thread finishes on its own and the result is dropped.
                return await anyio.to_thread.run_sync(functools.partial(in_instance, fn, instance, args, kwargs), abandon_on_cancel=True)

            sig = inspect.signature(fn)
            extra = inspect.Parameter("instance", inspect.Parameter.KEYWORD_ONLY, default="p1", annotation=str)
            run.__signature__ = sig.replace(parameters=[*sig.parameters.values(), extra])
            return mcp.tool(**opts)(run)
        return register

    @tool()
    def launch(config: str = "Debug", env: dict | None = None, args: list[str] | None = None, timeout_s: float = 60, record: str | None = None, settings: dict | None = None, coop: str | None = None, skip_intro: bool | None = None) -> dict:
        """Launch the game (cwd = build/<config>, RenderDoc injected, muted, dev mode) and connect to its MCP bridge. env adds ROGUESQ_* variables, e.g. {"ROGUESQ_BOOT_TARGET": "level:0"}. record=<path.rec> records the next mission's input (including press) as a replayable recording (ROGUESQ_LS_RECORD; needs a level boot target). settings are roguesq_video.json keys merged over the player's file for this run only, e.g. {"antialiasing": 4, "graphicsAPI": "vulkan", "rayTracing": {"lights": false}}; the game reads and saves a copy in the session folder, so set_config and in-game changes never reach the player's file. skip_intro=true starts at the main menu, past the logos, intro and title, and false plays them; by default a ROGUESQ_BOOT_TARGET other than cutscene: and demo: skips them. A second instance (instance="p2") launched while another runs gets its own copy of the game folder (saves, configs, mods) and must use the same config. coop="host" / "join" pairs instances in scripted co-op on this machine (join needs a running host instance); wait_log("\\[ghost\\] peer in mission") on both before pausing either, since a hold during the mission-start handshake drops the other to solo after 10 s."""
        return launch_instance(games, current.name, config, env, args, timeout_s, record, settings, coop, skip_intro)

    @tool()
    def attach(port: int = DEFAULT_BRIDGE_PORT) -> dict:
        """Connect to a game the user started themselves: Debug builds serve the bridge on this port by default. Every tool then works on that game; wait_log does not (its console is not captured). close only disconnects."""
        return game.attach(port)

    @tool()
    def close() -> dict:
        """Kill the launched game and return its final status (an attached game is only disconnected)."""
        return game.close()

    @tool()
    def status() -> dict:
        """Game process status: running, state (menu.main, cutscene, attract.demo, mission, ...), held, pid, port, exit_code, log_path (stdout+stderr) and session_dir (outputs)."""
        return game.status()

    @tool()
    def call(method: str, params: dict | None = None, timeout_s: float = 30) -> dict:
        """Send any bridge method directly (for methods without a dedicated tool)."""
        return game.call(method, params, timeout_s)

    @tool()
    def pause_at(clock: str, frame: int, timeout_s: float = 120, next: bool = False, speed: float | None = None) -> dict:
        """Hold the game so the picture is `frame` of `clock`, then freeze RT64 on it. Clocks: cutscene (the cutscene's own frames; the boot logos, attract cutscenes and mission cutscenes), crawl, ingame (frames since the mission started, the recording's frame numbers in a recording or replay; ls is the old name), or a game state id (mission, menu.main, ...; frames since entered). Use the clock the moment belongs to: a RenderDoc capture is named after the clocks running when it was taken (cap_cutscene-412_...), and those are the numbers to pass here. Launches run with ROGUESQ_FIXED_STEP=1, so game time advances one frame per frame and each of these frame numbers is the same picture on every launch. dl (display lists since boot) still depends on load times and is refused here (pause_now and step use it within a run). A frame already passed needs a relaunch, or next=true to wait for the clock to start over (the next cutscene, or the next mission for ingame); a run already going but short of `frame` counts. To freeze what is on screen now use pause_now; reading RDRAM needs no pause. speed (e.g. 16) runs the game that fast while waiting and puts the old speed back once held, landing on the same frame."""
        if clock == "dl":
            raise RuntimeError("dl frames drift between launches: pause on the cutscene/crawl/ingame/state clock the moment belongs to (a capture's name lists them), or pause_now and step")

        info = game.call("frame_info")
        now = info.get("clocks", {}).get(clock)

        # A clock already past frame (the state being shown, or dl) would only time out: say so instead of waiting.
        if not next and now is not None and now >= frame and (clock == "dl" or clock == info.get("state")):
            raise RuntimeError(f"{clock} is already at frame {now} (past {frame}): use pause_now, or step from a pause")

        # next=true on the state being shown waits for it to be left and entered again, which only happens if something drives the game there.
        if next and now is not None and clock == info.get("state") and now >= frame:
            raise RuntimeError(f"{clock} is on screen at frame {now} (past {frame}); next=true would wait for it to be left and entered again: use pause_now, or drive the game out and back first")

        params = {"clock": clock, "frame": frame, "timeout_s": timeout_s, "next": next}
        if speed is not None:
            params["speed"] = speed
        return game.call("pause_at", params, timeout_s + 15)

    @tool()
    def speed(x: float | None = None) -> dict:
        """Set the game clock speed while it runs: 1 is real time, up to 16 to get somewhere faster, down to 1/16 for slow motion; no x reports it. Frame numbers stay the same pictures at any speed. Above about 4 Debug is limited by the host, and menu driving (BOOT_TARGET) can fail at 8+, so raise it once ingame. pause_at(speed=...) runs fast only while it waits."""
        return game.call("speed", {} if x is None else {"x": x})

    @tool()
    def pause_now(timeout_s: float = 30) -> dict:
        """Freeze the game on the next frame, whatever screen it is on (then step, screenshot, inspect)."""
        dl = game.call("frame_info").get("clocks", {}).get("dl", 0)

        return game.call("pause_at", {"clock": "dl", "frame": dl + 2, "timeout_s": timeout_s}, timeout_s + 15)

    @tool()
    def pause_when(addr: int, size: int = 4, op: str = "changes", value: int | None = None, timeout_s: float = 120) -> dict:
        """Freeze when an RDRAM value (KSEG0 addr, 1/2/4 bytes) changes, or is eq/ne/gt/lt `value`; checked once a frame. The picture includes the value seen. For a game state change use pause_at(state, 0)."""
        params = {"addr": addr, "size": size, "op": op, "timeout_s": timeout_s}
        if value is not None:
            params["value"] = value
        return game.call("pause_when", params, timeout_s + 15)

    @tool()
    def pause_when_drawn(key: str, timeout_s: float = 600) -> dict:
        """Freeze as soon as a model part or effect sprite is on screen: key is '|'-separated prefixes of the light-preset keys (a HOB object name such as "r_pow", a part "xwing#s0.p4", a sprite frame "spr:explo_tex"); a part counts when one of its vertices is inside the view. Lands one or two frames after it first shows. The picture's watch.drawn is the matched key. Plays on while waiting, so the user can fly there."""
        return game.call("pause_when_drawn", {"key": key, "timeout_s": timeout_s}, timeout_s + 15)

    @tool()
    def wait_log(pattern: str, timeout_s: float = 30, from_start: bool = False, fail_pattern: str = WAIT_LOG_FAIL, repeat: bool = False) -> dict:
        """Wait until a regex appears in the game's log; new lines only unless from_start. Ends early with an error when the game exits or
        a fail_pattern line appears (default: crash markers; pass a line that proves the awaited one will not come, or "" for none).
        A pattern already in the log errors at once with that line (most events print once); repeat=true waits for another one.
        timeout_s is capped at 120: drive the game toward the event (press, step) and wait again rather than waiting long."""
        return game.wait_log(pattern, timeout_s, from_start, fail_pattern, repeat)

    @tool()
    def step(frames: int = 1, clock: str = "dl", timeout_s: float = 30) -> dict:
        """From a frozen frame, run `frames` more frames of `clock` and freeze again; the frames in between are never seen, so search for a short camera shot in steps of 15 or less with a screenshot each. Light edits show after a step."""
        return game.call("step", {"frames": frames, "clock": clock, "timeout_s": timeout_s}, timeout_s + 15)

    @tool()
    def resume() -> dict:
        """Release a pause and let the game run."""
        return game.call("resume")

    @tool()
    def frame_info() -> dict:
        """Game state, every clock's latest frame (dl = display lists since boot), held/rt64_paused, the frozen picture's clocks, and the front-end page (menu, see the menu tool)."""
        return game.call("frame_info")

    @tool()
    def menu() -> dict:
        """Where you are in the front-end menus: the page title, its entries, the cursor row, and path (the pages that led here, main menu first; depth = its length). A page seen earlier in the path means you backed out to it. menu is null outside the front end (missions, cutscenes). For finding your way when stuck in the menus."""
        info = game.call("frame_info")
        return {"state": info.get("state"), "menu": info.get("menu")}

    @tool()
    def rdram_read(addr: int, size: int = 4) -> dict:
        """Read game memory as hex (big-endian, as the N64 sees it). addr is a KSEG0 address, e.g. 0x80130B70; size <= 65536."""
        return game.call("rdram_read", {"addr": addr, "size": size})

    @tool()
    def loaded_models() -> dict:
        """Every model the level has loaded, by name, with its address."""
        return game.loaded_models()

    @tool()
    def targets(max_dist: float = 0, limit: int = 40, bolts: bool = False) -> dict:
        """Live objects around player 1, nearest first: kind (handler name), distance, bearing (deg from the craft's heading, + right) and elevation (deg, + up), with counts per kind and the player's pose (walker_hp on the AT-ST level). Destroyed objects and debris are left out; bolts=true adds laser bolts (kind "laser"). For choosing and aiming at targets without a screenshot."""
        return game.targets(max_dist, limit, bolts)

    @tool()
    def objects(kind: str = "", near: list[float] | None = None, radius: float = 0, limit: int = 200) -> dict:
        """Counts of every live object by kind (its handler's name; laser bolts as "laser"), nothing hidden: units, shots, debris, effects and destroyed wrecks (targets leaves most of these out).
        kind filters the listed objects by a substring of the kind ("laser", "Tie"); near [x, y, z] with radius keeps those within it. Counts always cover everything, so two runs' counts show what an edit added."""
        return game.objects(kind, near, radius, limit)

    @tool()
    def kills(since: int = 0) -> dict:
        """Units destroyed since launch, oldest first: clock (e.g. mission-1234), level object name, subtype, side (2 = enemy, which counts toward the medal kills), the kill count after it, its kind (handler) and where. since skips that many, to read only new ones."""
        return game.kills(since)

    @tool()
    def focus(target: str | int | list[float] | None = None, yaw: float | None = None, pitch: float | None = None, dist: float | None = None, pan: list[float] | None = None, off: bool = False) -> dict:
        """Point the mission camera at a level object and orbit it, while the craft flies on as before. target is a level object name (objectives, kills), an NPC slot (targets, objects) or a world point [x, y, z];
        omit it to change the view of the current focus. yaw (deg, the targets heading), pitch (deg, + looks down from above), dist and pan [x, y, z] (world units, world Y down; the chase camera sits about 1 behind the craft).
        The camera follows the object until it dies, then holds its last place. Units stream in around the player, so far from the craft few are drawn. On a held frame it steps three frames, as the picture trails the game by two. off=true gives the camera back."""
        p = {}
        if off:
            p["off"] = True
        elif isinstance(target, list):
            p["at"] = target
        elif target is not None:
            p["ctx"] = game.focus_ctx(int(target) if isinstance(target, int) or str(target).isdigit() else target)
        for k, v in (("yaw", yaw), ("pitch", pitch), ("dist", dist), ("pan", pan)):
            if v is not None:
                p[k] = v
        return game.focus(p)

    @tool()
    def orbit(dyaw: float = 0, dpitch: float = 0, ddist: float = 0, dpan: list[float] | None = None) -> dict:
        """Move the focus camera relative to its view now: turn around the object (dyaw + turns right, dpitch + looks down more), zoom (ddist + backs away) and pan (dpan [x, y, z], world units). On a held frame it steps three frames."""
        p = {"dyaw": dyaw, "dpitch": dpitch, "ddist": ddist}
        if dpan is not None:
            p["dpan"] = dpan
        return game.focus(p)

    @tool()
    def vr_head(yaw: float | None = None, pitch: float | None = None, pos: list[float] | None = None, dyaw: float = 0, dpitch: float = 0, dpos: list[float] | None = None) -> dict:
        """Aim the fake VR head without a headset or the XR simulator: needs launch(env={"ROGUESQ_VR_FAKE_YAW": "0"}) with VR on. yaw (deg, + left), pitch (deg, + up), pos [x, y, z] (meters from the start, y up, z back);
        dyaw/dpitch/dpos change them. Mono view with VR culls and HUD; stereo, OpenXR and the hands still need the simulator. No arguments reads the head's pose. A held frame redraws with the new pose, no step needed."""
        p = {}
        for k, v in (("yaw", yaw), ("pitch", pitch), ("pos", pos), ("dpos", dpos)):
            if v is not None:
                p[k] = v
        if dyaw:
            p["dyaw"] = dyaw
        if dpitch:
            p["dpitch"] = dpitch
        return game.call("vr_head", p)

    @tool()
    def medals() -> dict:
        """The current level's medal thresholds (bronze, silver, gold: at most minutes, at least kills, accuracy %, friendlies saved and bonus pickups; a playing mod level's own from its levels.json)
        and the mission's stats so far: minutes, kills, shots, hits, accuracy (hits * 100 / shots, as the game judges it), friendlies, bonus. Each tier lists what is still missing,
        and medal_if_ended_now is the medal the debrief would give at this moment. Friendlies are set by the mission script, most levels only when the mission ends."""
        return game.call("medals")

    @tool()
    def mods(set: dict[str, bool] | None = None) -> dict:
        """Every installed mod: id, name, enabled, runtime_toggleable (false = a change applies at the next start) and achievements_ok (false = while it is on, missions do not count for achievements), then failed: each mod file the game could not open, with why.
        set {"<mod id>": true/false} switches mods as the in-game MODS page does and saves mods.json. changed lists what each mod now reads."""
        return game.call("mods", {"set": set} if set else {})

    @tool()
    def achievements(state: str = "unlocked", query: str = "", detail: bool = False) -> dict:
        """RetroAchievements through the retroachievements mod: the signed-in user, whether the set loaded, counting (false = unlocks are not sent now) and blocked_by (why a mission started now would not count, "" when it would; on menus too),
        unlocked / total achievements and points, then the achievements matching state ("unlocked", the default, "locked" or "all") and query (text in the title or description, any case).
        Each row is id, title, points, unlocked; detail=true adds its description. The set has 49, so ask for "all" or "locked" with a query when you can."""
        return game.call("achievements", {"state": state, "query": query, "detail": detail})

    @tool()
    def objectives() -> dict:
        """The mission's objective flags, counts and timers, and every level object whose destruction changes them (name, alive/dead/inactive = not spawned or killed and removed, its effect such as flag2=1 or count3+=1, distance and bearing from the player). Read it to learn what a level wants destroyed or protected; count1+=1 on everything is usually just the kill count."""
        return game.objectives()

    @tool()
    def rdram_write(addr: int, hex: str) -> dict:
        """Write hex bytes to game memory at a KSEG0 address. Prefer writing while paused."""
        return game.call("rdram_write", {"addr": addr, "hex": hex})

    @tool()
    def press(buttons: list[str] | None = None, stick: list[float] | None = None, frames: int = 0, head: list[float] | None = None) -> dict:
        """Hold controller-1 buttons (start a b z l r dup ddown dleft dright cup cdown cleft cright; up/down/left/right = full stick) and/or stick [x, y] for `frames` display lists (0 = until release). While paused, follow with step to play exactly those frames. head [x, y] (-1..1, x right, y up) aims the AT-ST head in CHICKEN as the mouse does; it recentres once the press ends."""
        params = {"buttons": buttons or [], "frames": frames}
        if stick is not None:
            params["stick"] = stick
        if head is not None:
            params["head"] = head
        return game.call("press", params)

    @tool()
    def type_text(text: str, backspaces: int = 0, delay_ms: int = 350) -> dict:
        """Type on the PASSCODES / ENTER NAME letter wheels as the keyboard does (posted to the window, no focus needed): `backspaces` Backspaces first, then each character. "\\n" is Enter, which on PASSCODES submits the code. Game must be running, not frozen."""
        if not game.alive():
            raise GameError("game not running")
        post_text(game.proc.pid, text, backspaces, delay_ms)
        return {"typed": text, "backspaces": backspaces}

    @tool()
    def mouse(actions: list[str], delay_ms: int = 150) -> dict:
        """Mouse on the game window, in client pixels (the screenshot's size): "move:x:y", "click:x:y", "down:x:y", "up:x:y" (x:y optional = last point), "rclick", "wheel:n" (horizontal notches, + right), "vwheel:n" (vertical, + up). Pushed into the game's SDL queue: the real cursor and focus are untouched. Game must be running, not frozen."""
        if not game.alive():
            raise GameError("game not running")
        _, w, h = game_window(game.proc.pid)
        at = [0.5, 0.5]
        for a in actions:
            p = a.split(":")
            if len(p) >= 3:
                at = [float(p[1]) / w, float(p[2]) / h]
                game.call("mouse", {"op": "move", "fx": at[0], "fy": at[1]})
                time.sleep(0.05)
            op = p[0]
            button = 3 if op == "rclick" else 1
            if op in ("down", "click", "rclick"):
                game.call("mouse", {"op": "down", "fx": at[0], "fy": at[1], "button": button})
            if op in ("click", "rclick"):
                time.sleep(0.08)
            if op in ("up", "click", "rclick"):
                game.call("mouse", {"op": "up", "fx": at[0], "fy": at[1], "button": button})
            if op in ("wheel", "vwheel"):
                game.call("mouse", {"op": "wheel", "x" if op == "wheel" else "y": int(float(p[1]))})
            time.sleep(delay_ms / 1000)
        return {"done": actions, "client": [w, h]}

    @tool()
    def release() -> dict:
        """Let go of the input held by press."""
        return game.call("release")

    @tool()
    def pick(x: float, y: float) -> dict:
        """Frozen frame only: the draw calls covering framebuffer pixel (x, y) in native coordinates (vi_info fb_size, e.g. 320x240), front-most first: the F1 right-click picker."""
        return game.call("pick", {"x": x, "y": y})

    @tool()
    def highlight(fb: int | None = None, proj: int | None = None, call: int | None = None, color: int | None = None, clear: bool = False) -> dict:
        """Frozen frame only: tint one draw call on screen (RGBA color, default magenta), or clear=true to remove every tint. Follow with screenshot."""
        if clear:
            return game.call("highlight", {"clear": True})
        params = {"fb": fb, "proj": proj, "call": call}
        if color is not None:
            params["color"] = color
        return game.call("highlight", params)

    @tool()
    def read_symbol(name: str, size: int = 4) -> dict:
        """Read game memory at a symbol from syms/ (e.g. gCurrentLevel) as hex."""
        return game.read_symbol(name, size)

    @tool()
    def walk_dl(addr: str = "task") -> dict:
        """Dump RDRAM and walk a Factor 5 display list offline (tools/debug/validate/f5_dl_walk.py): the current gfx task, or a hex address such as frame_summary's dl_addr. Returns the walk file and its tail."""
        return game.walk_dl(addr)

    @tool()
    def hang_dump() -> dict:
        """Full-memory minidump of the running game plus reconstruct-freeze.py (blocked game threads and queues) and host-stacks.py (symbolized host stacks, Debug builds). Several GB on disk; delete the dump when done."""
        return game.hang_dump()

    @tool()
    def frame_warnings() -> dict:
        """Frozen frame only: RT64's command warnings (message plus the load, tile or draw call it refers to)."""
        return game.call("frame_warnings")

    @tool()
    def sprite_commands() -> dict:
        """Frozen frame only: the frame's S2D sprite commands (draw call range and replacement hash)."""
        return game.call("sprite_commands")

    @tool()
    def rsp_state() -> dict:
        """Frozen frame only: RSP fog (mul/offset), lights, LookAt and vertex modifies, as the F1 Debugger lists them."""
        return game.call("rsp_state")

    @tool()
    def vi_info() -> dict:
        """The last screen VI registers plus framebuffer address/size, visibility and pixel aspect."""
        return game.call("vi_info")

    @tool()
    def get_config() -> dict:
        """RT64's Configuration tab: user settings (resolution, antialiasing, filtering, aspect, refresh rate, ...) and enhancement settings."""
        return game.call("get_config")

    @tool()
    def set_config(user: dict | None = None, enhancement: dict | None = None, save: bool = False) -> dict:
        """Change Configuration-tab settings live (keys as get_config returns them). A launched game saves them only to its session copy of roguesq_video.json; on an attached game they reach the player's file."""
        params = {"save": save}
        if user is not None:
            params["user"] = user
        if enhancement is not None:
            params["enhancement"] = enhancement
        return game.call("set_config", params)

    @tool()
    def rt_features(set: dict | None = None) -> dict:
        """Read or toggle the RS64 ray-tracing passes: lights, shadows, soft_shadows, fog_shafts, ao, gi, reflections. A feature pinned by its env var can't change (listed in pinned_by_env)."""
        return game.call("rt_features", {"set": set} if set else {})

    @tool()
    def rt_debug_view(step: int | None = None, name: str | None = None) -> dict:
        """The ray-tracing debug view (as F9 / Shift+F9 in game): step=+1/-1 (or +-n) cycles through them, name picks one (e.g.
        "shadow mask", "light reach", "off"); returns the view in use and every name. Shows after the next step when paused;
        lights and shadows render only with ROGUESQ_RT_LIGHTS=1 / ROGUESQ_RT_SHADOWS=1."""
        params = {}
        if step is not None:
            params["step"] = step
        if name is not None:
            params["name"] = name
        return game.call("rt_debug_view", params)

    @tool()
    def hdr_nits(x: int = 0, y: int = 0, w: int | None = None, h: int | None = None) -> dict:
        """Min, average and max nits the HDR curve gives a rectangle of the game picture at the next present (pixels of the
        capture_frame image, whose width and height are returned; the whole picture by default), with the paper white, peak and
        boost in use."""
        params = {"x": x, "y": y}
        if w is not None:
            params["w"] = w
        if h is not None:
            params["h"] = h
        return game.call("hdr_nits", params, timeout_s=4)

    @tool()
    def render_toggles(texture_replacement: bool | None = None, view_rdram: bool | None = None) -> dict:
        """Read or set texture-pack replacement (F4) and ViewRDRAM (F3)."""
        params = {}
        if texture_replacement is not None:
            params["texture_replacement"] = texture_replacement
        if view_rdram is not None:
            params["view_rdram"] = view_rdram
        return game.call("render_toggles", params)

    @tool()
    def rdram_dump(path: str | None = None, full: bool = True) -> dict:
        """Write a big-endian RAM snapshot to path (default under the session dir, named by dl frame): full=true is all 16 MB including the host tables above 8 MB (fonts, terrain grid, manifests), full=false the game's 8 MB (the ROGUESQ_DUMP_RDRAM_AT_VI / PJ64 golden format). rdram_golden_diff.py diffs either. Best while paused."""
        target = path or os.path.join(game.session_dir, f"rdram_dl{game.call('frame_info')['clocks']['dl']}{'' if full else '_8mb'}.bin")
        return game.call("rdram_dump", {"path": target, "full": full}, 60)

    @tool()
    def rdram_find(hex: str, align: int = 1, limit: int = 64) -> dict:
        """Search all 16 MB of RAM for a big-endian byte pattern (hex, e.g. "462e4100" for a glyph name or "80c54000" for a pointer); returns up to limit KSEG0 addresses at multiples of align, and more=true if there were others."""
        return game.call("rdram_find", {"hex": hex, "align": align, "limit": limit}, 60)

    @tool()
    def frame_summary() -> dict:
        """Frozen frame only: draw/triangle counts and every framebuffer pair (color/depth address, width, projections with draw counts)."""
        return game.call("frame_summary")

    @tool()
    def list_draws(fb: int | None = None, proj: int | None = None, offset: int = 0, limit: int = 500) -> dict:
        """Frozen frame only: one compact row per draw call (tris, TMEM hashes, combiner, other mode, geometry mode, world matrix), optionally for one fb pair / projection."""
        params = {"offset": offset, "limit": limit}
        if fb is not None:
            params["fb"] = fb
        if proj is not None:
            params["proj"] = proj
        return game.call("list_draws", params)

    @tool()
    def get_draw(fb: int, proj: int, call: int, vertices: bool = False, shaders: bool = False) -> dict:
        """Frozen frame only: everything the F1 Debugger shows for one draw call (loads, tiles, combiner, other modes, RDP colors, world matrices; vertices on request). shaders=true writes its pixel/vertex HLSL under the session dir."""
        params = {"fb": fb, "proj": proj, "call": call, "vertices": vertices}
        if shaders:
            params["shader_dir"] = os.path.join(game.session_dir, "shaders")
        return game.call("get_draw", params)

    @tool()
    def dump_texture(fb: int, proj: int, call: int, tile: int = 0) -> dict:
        """Frozen frame only: save a draw tile's TMEM (.tmem + .json) and its decoded .png under the session dir; returns the paths and tile parameters."""
        return game.dump_texture(fb, proj, call, tile)

    @tool()
    def texture_dumping(dir: str | None = None) -> dict:
        """Start RT64's texture dumper into dir (every texture load, .tmem + RDRAM + json), or stop it with no dir."""
        return game.call("texture_dumping", {"dir": dir} if dir else {})

    @tool(structured_output=False)
    def screenshot(path: str | None = None) -> list:
        """PNG of the game window (client area, captured by the game's PID; default path under the session dir). Returns the image, plus path, size and distinct colour count."""
        r = game.screenshot(path)
        return [Image(path=r["path"]), r]

    @tool()
    def view_framebuffer(index: int = -1, depth: bool = False) -> dict:
        """Frozen frame only: show framebuffer pair `index`'s color (or depth) image on screen in place of the frame; -1 restores the normal picture. Follow with screenshot."""
        return game.call("view_framebuffer", {"index": index, "depth": depth})

    @tool()
    def view_draw(index: int = -1) -> dict:
        """Frozen frame only: draw the frame only up to global draw call `index`; -1 draws everything."""
        return game.call("view_draw", {"index": index})

    @tool()
    def free_cam(enabled: bool = True, position: list[float] | None = None, target: list[float] | None = None,
                 move: list[float] | None = None, rotate: list[float] | None = None) -> dict:
        """Frozen frame only: RT64's free camera. First enable starts at the game camera; position+target place it, move is [right, up, forward] in world units, rotate is [yaw, pitch] radians. enabled=false restores the game camera."""
        params = {"enabled": enabled}
        for key, value in (("position", position), ("target", target), ("move", move), ("rotate", rotate)):
            if value is not None:
                params[key] = value
        return game.call("free_cam", params)

    @tool()
    def get_camera() -> dict:
        """The free camera: enabled, position, forward, near/far planes, fov, view matrix."""
        return game.call("get_camera")

    @tool()
    def lights_list() -> dict:
        """RT light presets (the F1 Lights tab) and the current level. Lights render only with ROGUESQ_RT_LIGHTS=1."""
        return game.call("lights_list")

    @tool()
    def lights_active() -> dict:
        """The lights shining in the last drawn frame (camera space, after the 32-slot selection: kind, priority, position, radius, colour) out of `candidates`, and the sun the shadow pass traced (camera-space dir, hangar floor_up, strength)."""
        return game.call("lights_active")

    @tool()
    def lights_set(name: str, preset: dict) -> dict:
        """Add or replace a light preset (roguesq_lights.json schema: {"enabled", "level" (-2 any, -1 outside missions), "lights": [{"name", "enabled", "description": {"position", "diffuseColor", "attenuationRadius", ...}}]}). Positions are map space in a level (512 per cell, y down). Shows after the next step."""
        return game.call("lights_set", {"name": name, "preset": preset})

    @tool()
    def lights_remove(name: str) -> dict:
        """Remove a light preset; shows after the next step."""
        return game.call("lights_remove", {"name": name})

    @tool()
    def lights_save(path: str) -> dict:
        """Write every light preset to a file in the roguesq_lights.json format."""
        return game.call("lights_save", {"path": path})

    @tool()
    def frame_times(samples: bool = False) -> dict:
        """RT64's Render-tab frame-time series (ms, last 120): min/avg/max/p99/count for present, renderer_cpu/gpu, matching, workload, dl_api/cpu, update_screen_api/cpu, vi_changed; raw samples on request. Meaningful while running, not paused."""
        return game.call("frame_times", {"samples": samples})

    @tool()
    def renderdoc_capture(frames: int = 1, timeout_s: float = 20) -> dict:
        """Capture the next presents with RenderDoc and return the .rdc path (open it with the renderdoc MCP)."""
        return game.call("renderdoc_capture", {"frames": frames, "timeout_s": timeout_s}, timeout_s + 15)

    try:
        mcp.run()
    except BaseException as e:
        log_crash("mcp.run", type(e), e, e.__traceback__)
        raise
    finally:
        for g in games.values():
            g.close()


if __name__ == "__main__":
    if "--self-test-pair" in sys.argv:
        self_test_pair()
    elif "--self-test-instances" in sys.argv:
        self_test_instances()
    elif "--self-test" in sys.argv:
        self_test_instances()
        self_test(sys.argv[sys.argv.index("--config") + 1] if "--config" in sys.argv else "Debug")
    else:
        serve()
