#include "main/cli.h"
#include "util/debug_logs.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <string>
#include <string_view>

#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <shlobj.h>
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "uuid.lib")

#elif defined(__ANDROID__)
#include "main/android_host.h"
#else

#include <sys/stat.h>
#include <unistd.h>

#endif

namespace rs64::cli {
static constexpr const char* kPlayLinkFlag = "--play-link";

#ifdef _WIN32

static std::filesystem::path exe_path()
{

    std::wstring path(32768, L'\0');

    path.resize(GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size())));

    return path;
}

static bool set_user_registry_text(const wchar_t* key, const wchar_t* name, const std::wstring& value)
{

    HKEY handle = nullptr;

    if (RegCreateKeyExW(HKEY_CURRENT_USER, key, 0, nullptr, 0, KEY_SET_VALUE, nullptr, &handle, nullptr) != ERROR_SUCCESS)
    {
        return false;
    }

    const DWORD bytes = static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t));
    const LONG rc = RegSetValueExW(handle, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(value.c_str()), bytes);

    RegCloseKey(handle);

    return rc == ERROR_SUCCESS;
}

// The Explorer leaves this file in the game folder, so a player who never uses it gets no registry entry. "ready" tells the Explorer the link works.
void register_play_link()
{

    static constexpr const wchar_t* kLinkKey = L"Software\\Classes\\rs64recomp";

    const std::filesystem::path exe = exe_path();
    const std::filesystem::path marker = exe.parent_path() / "explorer-link.txt";
    std::error_code ec;

    if (!std::filesystem::exists(marker, ec))
    {
        return;
    }

    const std::wstring open = L"\"" + exe.wstring() + L"\" --play-link \"%1\"";
    const std::wstring command = std::wstring(kLinkKey) + L"\\shell\\open\\command";

    const bool ok = set_user_registry_text(kLinkKey, nullptr, L"URL:Rogue Squadron 64 Recompiled")
        && set_user_registry_text(kLinkKey, L"URL Protocol", L"")
        && set_user_registry_text(command.c_str(), nullptr, open);

    if (ok)
    {
        std::ofstream(marker) << "ready";
    }

    fprintf(stderr, "[main] Explorer play link %s\n", ok ? "registered" : "could not be registered");
}

#else

void register_play_link() {}

#endif

// Set an env var so the getenv-based knobs below pick it up. The whole program
// is configured through the environment, not argv, so CLI args are translated here.
void set_env(const char* name, const char* value) {

#ifdef _WIN32
    _putenv_s(name, value);
#else
    setenv(name, value, 1);
#endif
}

// User-facing runtime flags. Each maps a --flag to a ROGUESQ_* env var that the
// getenv-based knobs elsewhere read. The full debug/trace catalog stays env-only
// (docs/engine/debug-trace-env-vars.md); reach any of those with --set NAME=VALUE.
struct CliFlag {
    const char* flag;   // long name without leading "--"
    const char* env;    // target ROGUESQ_* variable
    enum Kind { Bool, Value } kind;
    const char* on;     // Bool: value for --flag; Value: unused
    const char* off;    // Bool: value for --no-flag; Value: unused
    const char* help;
};

static const CliFlag kCliFlags[] = {
    {"rom",              "ROGUESQ_ROM",              CliFlag::Value, "",  "",  "import the ROM at <path> (.z64, .n64 or .v64) when no valid ROM is stored yet"},
    {"gfx-api",          "ROGUESQ_GFX_API",          CliFlag::Value, "",  "",  "graphics API: vulkan | d3d12 | d3d11 | d3d10 (default auto)"},
    {"backend",          "ROGUESQ_GFX_API",          CliFlag::Value, "",  "",  "same as --gfx-api"},
    {"precompile-d3d11-shaders", "ROGUESQ_PRECOMPILE_D3D11", CliFlag::Value, "", "", "compile the D3D11 shaders for every combination in <list> into d3d11_shader_cache/ and exit (no ROM needed)"},
    {"precompile-shaders", "ROGUESQ_PRECOMPILE_SHADERS", CliFlag::Bool, "1", "0", "compile every known shader for this GPU with the saved settings, keep them for later launches, then exit"},
    {"hle-dev-mode",     "ROGUESQ_HLE_DEV_MODE",     CliFlag::Bool,  "1", "0", "RT64 ImGui inspector on F1 (default on in Debug)"},
    {"f5-native",        "ROGUESQ_F5_NATIVE",        CliFlag::Bool,  "1", "0", "emit F5 geometry (default on); --no- parses without emitting"},
    {"audio-ucode",      "ROGUESQ_NO_AUDIO_UCODE",   CliFlag::Bool,  "0", "1", "MusyX synth (default); --no-audio-ucode uses the silent stub"},
    {"audio-gain",       "ROGUESQ_AUDIO_GAIN",       CliFlag::Value, "",  "",  "master gain multiplier (e.g. 0.35; 0 = silent)"},
    {"dump-pcm",         "ROGUESQ_DUMP_PCM",         CliFlag::Value, "",  "",  "write synth output to a 22050 Hz WAV at <path> (stereo, or 4 channels with SURROUND)"},
    {"fake-controller",  "ROGUESQ_FAKE_CONTROLLER",  CliFlag::Bool,  "1", "0", "fake a connected controller (headless runs)"},
    {"auto-start",       "ROGUESQ_AUTO_START",       CliFlag::Value, "",  "",  "pulse START after <ms> (headless runs)"},
    {"hide-window",      "ROGUESQ_HIDE_WINDOW",      CliFlag::Bool,  "1", "0", "create the window hidden (background process; no display/screenshots)"},
    {"maximized",        "ROGUESQ_MAXIMIZED",        CliFlag::Bool,  "1", "0", "start with the window maximized"},
    {"unfocused",        "ROGUESQ_UNFOCUSED",        CliFlag::Bool,  "1", "0", "open the window behind other windows without taking focus (test runs)"},
    {"fullscreen",       "ROGUESQ_FULLSCREEN",       CliFlag::Bool,  "1", "0", "start in borderless fullscreen (Alt+Enter toggles)"},
    {"language",         "ROGUESQ_LANGUAGE",         CliFlag::Value, "",  "",  "game text language for this run: en | de | fr or a language mod's code (the saved setting is unchanged)"},
    {"window-size",     "ROGUESQ_WINDOW_SIZE",      CliFlag::Value, "",  "",  "initial window client size WxH (e.g. 1280x720)"},
    {"input-device",     "ROGUESQ_INPUT_DEVICE",     CliFlag::Value, "",  "",  "the only device that flies, for this run: auto | keyboard | sticks | pad:<guid>:<n> (the log lists each gamepad's guid, n counts from 0 among the same model)"},
    {"hotkeys",          "ROGUESQ_HOTKEYS",          CliFlag::Bool,  "1", "0", "function-key shortcuts (default from roguesq_input.json); --no-hotkeys leaves those keys to the game bindings"},
    {"widescreen",       "ROGUESQ_WIDESCREEN",      CliFlag::Bool,  "1", "0", "expand the aspect ratio to fill the window"},
    {"vsync",            "ROGUESQ_VSYNC",            CliFlag::Bool,  "1", "0", "wait for the monitor's refresh before showing a frame"},
    {"triple-buffering", "ROGUESQ_TRIPLE_BUFFERING", CliFlag::Bool,  "1", "0", "queue a third frame for the monitor (default on)"},
    {"hdr-output",       "ROGUESQ_HDR_OUTPUT",       CliFlag::Bool,  "1", "0", "show the game in HDR on a monitor with HDR on, for this run"},
    {"vr",               "ROGUESQ_VR",               CliFlag::Bool,  "1", "0", "play in a VR headset (OpenXR builds)"},
    {"preset",           "ROGUESQ_VIDEO_CONFIG",     CliFlag::Value, "",  "",  "display settings from a video preset (low | medium | high | ultra | original | vr) or a settings file; changes save there"},
    {"draw-distance",    "ROGUESQ_DRAW_DIST",        CliFlag::Value, "",  "",  "draw distance multiplier, 0.25-8 (e.g. 1.5; capped at 1.3 with legacy terrain)"},
    {"texture-pack",     "ROGUESQ_TEXTURE_PACK",     CliFlag::Value, "",  "",  "texture pack for this run: a .rtz, .zip or folder with rt64.json in it, or a folder of packs (the first unless --texture-pack-index)"},
    {"texture-pack-index", "ROGUESQ_TEXTURE_PACK_INDEX", CliFlag::Value, "", "", "which pack in the --texture-pack folder to load, from 0 in name order"},
    {"texture-dump",     "ROGUESQ_TEXTURE_DUMP_DIR", CliFlag::Value, "",  "",  "save every texture the game loads to <folder>, for making a texture pack (also turns on the F1 inspector)"},
    {"texture-dump-dir", "ROGUESQ_TEXTURE_DUMP_DIR", CliFlag::Value, "",  "",  "same as --texture-dump"},
    {"force-level",      "ROGUESQ_FORCE_LEVEL",      CliFlag::Value, "",  "",  "missions you launch from the menus are level N (0-18)"},
    {"force-craft",      "ROGUESQ_FORCE_CRAFT",      CliFlag::Value, "",  "",  "missions you launch from the menus use craft N (0-8)"},
    {"mods",             "ROGUESQ_NO_MODS",          CliFlag::Bool,  "0", "1", "load your enabled mods (default); --no-mods starts with every mod off, without changing your saved mod list"},
    {"trust-mods",       "ROGUESQ_TRUST_MODS",       CliFlag::Bool,  "1", "0", "load mods that run their own program code without asking first (for mod authors)"},

#ifdef RS64_MCP
    {"mcp-port",         "ROGUESQ_MCP_PORT",         CliFlag::Value, "",  "",  "dev: serve the RT64 MCP bridge on 127.0.0.1:<port> (tools/debug/mcp)"},
#endif

    {"boot-target",      "ROGUESQ_BOOT_TARGET",      CliFlag::Value, "",  "",  "skip the intro to a target: menu | menu:LABEL/LABEL... | demo:N | level:N[,craft] | abort:N | cutscene:N | lobby:host|join[,level]; N can be a mod level's id"},
    {"record",           "ROGUESQ_LS_RECORD",        CliFlag::Value, "",  "",  "record the next mission's input to <path.rec>, to replay it later"},
    {"replay",           "ROGUESQ_LS_REPLAY",        CliFlag::Value, "",  "",  "play a recording made with --record (start its level with --boot-target)"},
    {"keep-running",     "ROGUESQ_LS_KEEP_RUNNING",  CliFlag::Bool,  "1", "0", "stay on the last screen when a replay ends instead of quitting"},
    {"log",              "ROGUESQ_LOG_FILE",         CliFlag::Value, "",  "",  "write the game's log to <path>, for attaching to a bug report"},
};

// The file this run's log goes to, "" when it goes only to a terminal or a tool. The previous run's sits beside the default one.
static std::string s_log_path;
static const char* s_save_log_status = "";

// Whether stderr reaches something that keeps it: a terminal, a file or a pipe. A double-clicked game has none.
static bool stderr_kept()
{

#if defined(_WIN32)

    const HANDLE h = GetStdHandle(STD_ERROR_HANDLE);

    return h && h != INVALID_HANDLE_VALUE && GetFileType(h) != FILE_TYPE_UNKNOWN;

#elif defined(__ANDROID__) || defined(__EMSCRIPTEN__)
    return true;
#else

    struct stat st{};

    if (fstat(STDERR_FILENO, &st) != 0)
    {
        return false;
    }

    return isatty(STDERR_FILENO) || S_ISREG(st.st_mode) || S_ISFIFO(st.st_mode);

#endif
}

void open_log_file()
{

    const char* path = recomp::dbg::env_str("ROGUESQ_LOG_FILE");

    // A game started without a terminal logs to rs64.log in its data folder, for SAVE LOG.
    if (!path)
    {
        if (stderr_kept())
        {
            return;
        }

        std::error_code ec;

        std::filesystem::rename(kLogName, kPrevLogName, ec);
        path = kLogName;
    }

    // Both streams append to one truncated file, so their lines interleave in order; unbuffered, so a crash loses nothing.
    std::ofstream truncate(path, std::ios::trunc);

    // A failed freopen closes the stream, so a path that can't be written leaves the log where it was.
    if (!truncate.is_open())
    {
        fprintf(stderr, "[main] can't write the log to %s\n", path);

        return;
    }

    truncate.close();

    if (!freopen(path, "a", stderr) || !freopen(path, "a", stdout))
    {
        return;
    }

    setvbuf(stderr, nullptr, _IONBF, 0);
    setvbuf(stdout, nullptr, _IONBF, 0);

    std::error_code ec;

    s_log_path = std::filesystem::absolute(path, ec).string();
}

#if !defined(__ANDROID__)

// The player's Downloads folder: the shell's on Windows, XDG's on Linux, else ~/Downloads.
static std::filesystem::path downloads_dir()
{

#if defined(_WIN32)

    PWSTR w = nullptr;
    std::filesystem::path dir;

    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_Downloads, 0, nullptr, &w)))
    {
        dir = w;
    }

    CoTaskMemFree(w);

    return dir;

#else

    const char* home = recomp::dbg::env_str("HOME");

    if (!home)
    {
        return {};
    }

#if defined(__linux__)

    // user-dirs.dirs holds a line like XDG_DOWNLOAD_DIR="$HOME/Downloads".
    const char* config = recomp::dbg::env_str("XDG_CONFIG_HOME");
    std::ifstream in(std::filesystem::path(config ? config : std::string(home) + "/.config") / "user-dirs.dirs");
    static constexpr std::string_view kKey = "XDG_DOWNLOAD_DIR=\"";

    for (std::string line; std::getline(in, line);) {
        if (line.rfind(kKey, 0) != 0 || line.back() != '"') continue;

        std::string dir = line.substr(kKey.size(), line.size() - kKey.size() - 1);

        if (dir.rfind("$HOME", 0) == 0) dir = home + dir.substr(5);

        return dir;
    }

#endif

    return std::filesystem::path(home) / "Downloads";

#endif
}

static void append_log(std::ofstream& out, const char* heading, const std::filesystem::path& path)
{

    std::ifstream in(path, std::ios::binary);

    if (!in)
    {
        return;
    }

    out << "===== " << heading << " =====\n" << in.rdbuf() << '\n';
}

#endif

void save_log()
{

#if defined(__ANDROID__)

    const bool ok = rs64::android::save_log();

#else

    bool ok = false;
    const std::filesystem::path downloads = downloads_dir();
    const std::filesystem::path dir = downloads / "RS64";
    std::error_code ec;

    if (!s_log_path.empty() && !downloads.empty())
    {
        std::filesystem::create_directories(dir, ec);
    }

    if (!s_log_path.empty() && !downloads.empty() && !ec)
    {
        char name[64];
        const time_t now = time(nullptr);

        strftime(name, sizeof(name), "rs64-log-%Y%m%d-%H%M%S.txt", localtime(&now));

        std::ofstream out(dir / name, std::ios::binary);
        const std::filesystem::path current = s_log_path;

        if (current.filename() == kLogName)
        {
            append_log(out, "previous run", current.parent_path() / kPrevLogName);
        }

        append_log(out, "this run", current);
        ok = out.good();
    }

#endif

    fprintf(stderr, "[main] save log: %s\n", ok ? "saved to Downloads/RS64" : "failed");

    s_save_log_status = ok ? "SAVED TO DOWNLOADS" : "SAVE FAILED";
}

const char* save_log_status() {
    return s_save_log_status;
}

static void print_cli_usage()
{

    fprintf(stderr, "Rogue Squadron 64 Recompiled %s\n\nOptions:\n", RS64_VERSION_STRING);
    fprintf(stderr, "  -m, --mute                 silence output (master gain 0)\n");

    for (const CliFlag& f : kCliFlags) {
        char name[64];

        if (f.kind == CliFlag::Bool)
            snprintf(name, sizeof(name), "--[no-]%s", f.flag);
        else
            snprintf(name, sizeof(name), "--%s <value>", f.flag);

        fprintf(stderr, "  %-26s %s\n", name, f.help);
    }

    fprintf(stderr, "  --set NAME=VALUE           set any ROGUESQ_* variable directly\n");
    fprintf(stderr, "  -h, --help                 show this help and exit\n");
    fprintf(stderr, "  -v, --version              print the version and exit\n");
    fprintf(stderr,
        "\nEvery option maps to a ROGUESQ_* environment variable; NAME=VALUE (bare) works too.\n"
        "Full debug/trace variable list: docs/engine/debug-trace-env-vars.md\n");
}

// Translate argv into the ROGUESQ_* env vars the rest of main reads. Returns an
// exit code to stop startup (0 for --help, 2 for a bad option), or -1 to continue.
int apply_args(int argc, char* argv[]) {

    // Nothing else may come with a link: a quote inside one would otherwise add options such as --set.
    if (argc >= 2 && !strcmp(argv[1], kPlayLinkFlag))
    {
        std::string target;

        if (argc != 3 || !play_link_target(argv[2], target))
        {
            fprintf(stderr, "error: bad play link\n");

            return 2;
        }

#ifdef _WIN32
        std::error_code ec;

        std::filesystem::current_path(exe_path().parent_path(), ec);
#endif

        if (!target.empty())
        {
            set_env("ROGUESQ_BOOT_TARGET", target.c_str());
        }

        return -1;
    }

    for (int i = 1; i < argc; ++i) {
        const char* a = argv[i];

        if (!strcmp(a, "-h") || !strcmp(a, "--help")) {
            print_cli_usage();

            return 0;
        }

        if (!strcmp(a, "-v") || !strcmp(a, "--version")) {
            printf("Rogue Squadron 64 Recompiled %s\n", RS64_VERSION_STRING);

            return 0;
        }

        if (!strcmp(a, "--mute") || !strcmp(a, "-m")) {
            set_env("ROGUESQ_AUDIO_GAIN", "0");
            continue;
        }

        if (!strcmp(a, "--set")) {
            const char* kv = (i + 1 < argc) ? argv[++i] : nullptr;
            const char* eq = kv ? strchr(kv, '=') : nullptr;

            if (!eq) {
                fprintf(stderr, "error: --set expects NAME=VALUE\n");

                return 2;
            }

            std::string name(kv, eq - kv);
            set_env(name.c_str(), eq + 1);
            continue;
        }

        // Long flag: --flag, --flag=value, or --no-flag.
        if (a[0] == '-' && a[1] == '-')
        {
            const char* body = a + 2;
            const char* eq = strchr(body, '=');
            std::string name = eq ? std::string(body, eq - body) : std::string(body);
            bool negated = false;

            if (name.rfind("no-", 0) == 0) { negated = true; name.erase(0, 3); }

            const CliFlag* found = nullptr;

            for (const CliFlag& f : kCliFlags) {
                if (name == f.flag) { found = &f; break; }
            }

            if (!found) {
                fprintf(stderr, "error: unknown option '%s' (try --help)\n", a);

                return 2;
            }

            if (found->kind == CliFlag::Bool)
            {
                set_env(found->env, negated ? found->off : found->on);
            } else {
                if (negated) {
                    fprintf(stderr, "error: '--no-%s' is not a toggle\n", found->flag);

                    return 2;
                }

                const char* val = eq ? eq + 1 : ((i + 1 < argc) ? argv[++i] : nullptr);

                if (!val) {
                    fprintf(stderr, "error: --%s expects a value\n", found->flag);

                    return 2;
                }

                std::string value = val;

                if (!strcmp(found->flag, "preset") && !std::filesystem::exists(value))
                {
                    value = "video-presets/" + value + "/roguesq_video.json";

                    if (!std::filesystem::exists(value))
                    {
                        fprintf(stderr, "error: no preset or file named '%s'\n", val);

                        return 2;
                    }
                }

                set_env(found->env, value.c_str());
            }

            continue;
        }

        // Bare NAME=VALUE passthrough (scripts / any env var).
        if (const char* eq = strchr(a, '=')) {
            std::string name(a, eq - a);
            set_env(name.c_str(), eq + 1);
            continue;
        }

        fprintf(stderr, "error: unexpected argument '%s' (try --help)\n", a);

        return 2;
    }

    return -1;
}
}
