#include <algorithm>
#include <memory>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string_view>
#include <thread>
#include <mutex>
#include <vector>
#include <map>
#include <filesystem>
#include <fstream>
#include "main/renderdoc_capture.h"
#include "main/discord_presence.h"
#include "SDL.h"
#ifdef __ANDROID__
#include "SDL_syswm.h"
extern SDL_Window* g_sdl_window;
#endif
#include "common/rt64_user_configuration.h"
#include "video/video_config.h"
#include "video/hdr_display.h"

#ifndef HLSL_CPU
#define HLSL_CPU
#endif
#include "hle/rt64_application.h"
#include "hle/rt64_present_queue.h"
#include "hle/rt64_rs64_host.h"
#include "hle/rt64_rs64_lights.h"
#include "hle/rt64_rs64_transition.h"
#include "hle/rt64_rs64_vr.h"
#include "rhi/rt64_render_hooks.h"
#include "librecomp/mods.hpp"

#include "ultramodern/ultramodern.hpp"
#include "ultramodern/renderer_context.hpp"
#include "util/debug_logs.h"
#include "util/rdram_words.h"
#include "util/settings_file.h"
#include "rs64_toml_hooks.h"
#include "game/upstream_compat.h"      // rs64_fb_guards_mask, g_active_overlay, g_last_swap_fb
#include "game/hook_helpers.h"         // g_boot_pulse_start, g_current_scene, rs64_cine_iter_get, rs64_neutralize_matpool_cimg
#include "game/game_state.h"           // rs64_state_poll, rs64_state_current_id
#include "game/sound_test.h"
#include "game/nav_sequencer.h"        // rs64_nav_set_target, rs64_nav_tick
#include "main/main.h"                // rs64_reloc_guard_tick, rs64_ls_present
#include "lockstep/lockstep_core.h"    // load_replay: the recording's display settings
#include "video/rt64_render_context.h"
#include "video/render_diag.h"
#include "video/texture_packs.h"
#include "game/banner.h"
#include "video/vr_openxr.h"
#include "input/input_host.h"
#include "default_lights.h"

#if defined(__EMSCRIPTEN__)
#include "plume_webgpu.h"
#include "video/web_shader_convert.h"
#endif

#ifdef __ANDROID__
#include "main/android_host.h"
#endif

using recomp::dbg::env_str;
using recomp::dbg::env_on;
using recomp::dbg::env_int;
using recomp::dbg::env_u32;

#ifdef RS64_MCP
extern "C" void rs64_mcp_note_dl();
#endif

#ifdef _WIN32

extern "C" void rs64_data_bp_arm(void* host_addr);
extern "C" void rs64_data_bp_set2(void* host_addr);
extern "C" void rs64_data_bp_drain(int vi);

#endif

// src/main/main.cpp
extern void print_stack_with_symbols(void** frames, unsigned short count);

// ultramodern events.cpp
extern "C" uint8_t* g_rs64_parse_rdram;             // RDRAM snapshot for the current parse

extern "C" volatile uint32_t g_rs64_clear_seq;          // mode-change clear count and size (hook_helpers.cpp)
extern "C" volatile uint32_t g_rs64_clear_bytes;

// Defined below
extern "C" void rs64_sanitize_fb_registry(void);

// Last task's processDisplayLists time, reported by the ROGUESQ_LOG_GFX_TASK line.
extern "C" volatile long long g_rs64_pdl_us;
volatile long long g_rs64_pdl_us = 0;

// Running total of processDisplayLists CPU time (us) across all tasks; ROGUESQ_LOG_FRAME_PROFILE
// samples it per present to attribute frame time to DL-walk/submit vs present vs sim.
extern "C" volatile long long g_rs64_pdl_us_total;
volatile long long g_rs64_pdl_us_total = 0;
extern "C" volatile long long g_rs64_pdl_task_total;
volatile long long g_rs64_pdl_task_total = 0;

// Snapshot memcpy time (us), set on the game thread in events.cpp take_rdram_snapshot.
extern "C" volatile long long g_rs64_snap_us;

// Set on construction, cleared on shutdown; the LLE DPC bridge submits through it.
static std::atomic<RT64::Application*> g_rt64_app{nullptr};

static constexpr const char* kLightsFile = "roguesq_lights.json";
static constexpr uint32_t kTaloraanLevel = 10;

// SDL hands the command line over as UTF-8. A variable set outside the game is in the system's encoding, which UTF-8 decoding rejects by throwing.
static std::filesystem::path path_from_env(const char* value)
{

    try {
        return std::filesystem::path(reinterpret_cast<const char8_t*>(value));
    } catch (const std::system_error&) {
        return std::filesystem::path(value);
    }
}

// The pack the menu picked, loaded on the graphics thread at the next update_screen (empty path = none).
static std::mutex s_texture_pack_mutex;
static std::optional<std::filesystem::path> s_texture_pack_pending;
static std::filesystem::path s_texture_pack_loaded;

// Dropped packs are copied here first (not a pack, so never listed); a copy cut short by quitting is cleared at the next start.
static constexpr const char* kPackStaging = ".copying";

std::filesystem::path rs64_texture_packs_dir()
{
    return recomp::mods::get_mods_directory().parent_path() / "texture_packs";
}

// The folder's pack names, rescanned at most every kPackScanMs (menus ask every frame) or at once after a drop added one.
static std::mutex s_pack_names_mutex;
static std::vector<std::string> s_pack_names;
static uint32_t s_pack_scan_ms = 0;
static std::atomic<bool> s_pack_names_stale{true};
static constexpr uint32_t kPackScanMs = 1000;

std::vector<std::string> rs64_texture_pack_names()
{

    const uint32_t now = SDL_GetTicks();
    std::lock_guard lock(s_pack_names_mutex);

    if (!s_pack_names_stale.exchange(false) && now - s_pack_scan_ms < kPackScanMs) return s_pack_names;

    s_pack_scan_ms = now;
    s_pack_names.clear();

    for (const auto& p : rs64::texture_packs::list(rs64_texture_packs_dir())) {
        s_pack_names.push_back(rs64::texture_packs::name(p));
    }

    return s_pack_names;
}

std::string rs64_texture_pack_active()
{

    std::lock_guard lock(s_texture_pack_mutex);
    const std::filesystem::path& p = s_texture_pack_pending ? *s_texture_pack_pending : s_texture_pack_loaded;

    return p.empty() ? std::string() : rs64::texture_packs::name(p);
}

void rs64_texture_pack_pick(const std::string& name)
{

    rs64::video::set_texture_pack(name);

    std::lock_guard lock(s_texture_pack_mutex);

    s_texture_pack_pending = name.empty() ? std::filesystem::path() : rs64_texture_packs_dir() / std::filesystem::u8path(name);
}

// --texture-pack (a pack, or a folder of packs and --texture-pack-index) for this run, else the saved pick from the texture packs folder.
static std::filesystem::path startup_texture_pack()
{

    std::error_code ec;

    std::filesystem::create_directories(rs64_texture_packs_dir(), ec);
    std::filesystem::remove_all(rs64_texture_packs_dir() / kPackStaging, ec);

    const char* tp = env_str("ROGUESQ_TEXTURE_PACK");

    if (!tp)
    {
        const auto packs = rs64::texture_packs::list(rs64_texture_packs_dir());
        const int i = rs64::texture_packs::choose(packs, rs64::video::texture_pack());

        return i < 0 ? std::filesystem::path() : packs[i];
    }

    const auto packs = rs64::texture_packs::list(path_from_env(tp));
    int index = env_int("ROGUESQ_TEXTURE_PACK_INDEX", 0);

    if (packs.empty())
    {
        fprintf(stderr, "[RT64] texture pack '%s' load FAILED: no pack there\n", tp);

        return {};
    }

    if (index < 0 || index >= (int)packs.size())
    {
        fprintf(stderr, "[RT64] texture pack index %d is not in '%s' (%d packs), loading the first\n", index, tp, (int)packs.size());

        index = 0;
    }

    return packs[index];
}

static void load_texture_pack(RT64::Application* app, const std::filesystem::path& pack)
{

    if (!app->textureCache)
    {
        return;
    }

    app->textureCache->waitForGPUUploads();

    bool ok = true;

    if (pack.empty()) app->textureCache->clearReplacementDirectories();
    else ok = app->textureCache->loadReplacementDirectories({ RT64::ReplacementDirectory(pack) });

    app->textureCache->textureMap.replacementMapEnabled = ok && !pack.empty();

    std::lock_guard lock(s_texture_pack_mutex);

    s_texture_pack_loaded = ok ? pack : std::filesystem::path();

    if (pack.empty())
    {
        fprintf(stderr, "[RT64] texture pack off\n");

        return;
    }

    const auto u8 = pack.u8string();

    fprintf(stderr, "[RT64] texture pack '%s' load %s\n", (const char*)u8.c_str(), ok ? "OK" : "FAILED");
}

static void load_pending_texture_pack(RT64::Application* app)
{

    std::unique_lock lock(s_texture_pack_mutex);

    if (!s_texture_pack_pending)
    {
        return;
    }

    const std::filesystem::path pack = *s_texture_pack_pending;

    s_texture_pack_pending.reset();
    lock.unlock();

    load_texture_pack(app, pack);
}

// Packs dropped on the window, copied into the texture packs folder one at a time by a worker thread, then loaded.
static std::mutex s_pack_drop_mutex;
static std::vector<std::filesystem::path> s_pack_drops;
static bool s_pack_drop_worker = false;

static constexpr float kPackBannerSeconds = 4.0f;
static constexpr uint32_t kPackProgressMs = 1000;

enum class PackText { Copying, Loaded, Failed, LoadFailed };

// A drop's banner in the game's text language (German, French, else English), then the pack's name.
static void pack_banner(PackText kind, const std::string& name, float seconds = kPackBannerSeconds)
{

    static const char* const kText[][3] = {
        { "Copying texture pack", "Texturpaket wird kopiert:", "Copie du pack de textures" },
        { "Texture pack:", "Texturpaket:", "Pack de textures :" },
        { "Could not copy texture pack", "Texturpaket nicht kopiert:", "Echec de la copie du pack de textures" },
        { "Could not load texture pack", "Texturpaket nicht geladen:", "Echec du chargement du pack de textures" },
    };

    const std::string lang = rs64::video::language();
    const int l = lang == "de" ? 1 : lang == "fr" ? 2 : 0;
    const std::string text = std::string(kText[(int)kind][l]) + " " + name;

    rs64::banner::show(text.c_str(), nullptr, seconds);
}

// Copies src (a file, or a folder and everything in it) to dst in 4 MiB pieces, with a banner each second saying how much is done.
static void copy_with_progress(const std::filesystem::path& src, const std::filesystem::path& dst, const std::string& name, std::error_code& ec)
{

    namespace fs = std::filesystem;

    std::vector<std::pair<fs::path, fs::path>> files;
    uintmax_t total = 0;

    if (fs::is_directory(src, ec))
    {
        fs::create_directories(dst, ec);

        for (auto it = fs::recursive_directory_iterator(src, ec); !ec && it != fs::recursive_directory_iterator(); it.increment(ec))
        {
            const fs::path to = dst / fs::relative(it->path(), src, ec);

            if (it->is_directory(ec)) {
                fs::create_directories(to, ec);
            } else {
                files.emplace_back(it->path(), to);
                total += it->file_size(ec);
            }
        }
    } else {
        files.emplace_back(src, dst);
        total = fs::file_size(src, ec);
    }

    if (ec)
    {
        return;
    }

    std::vector<char> buf(4u << 20);
    uintmax_t done = 0;
    uint32_t shown = SDL_GetTicks();

    for (const auto& [from, to] : files)
    {
        std::ifstream in(from, std::ios::binary);
        std::ofstream out(to, std::ios::binary | std::ios::trunc);

        while (in && out)
        {
            in.read(buf.data(), (std::streamsize)buf.size());
            out.write(buf.data(), in.gcount());
            done += (uintmax_t)in.gcount();

            if (SDL_GetTicks() - shown < kPackProgressMs || total == 0) continue;

            shown = SDL_GetTicks();
            pack_banner(PackText::Copying, name + " " + std::to_string(done * 100 / total) + "%", kPackProgressMs / 1000.0f);
        }

        if (!out || in.bad())
        {
            ec = std::make_error_code(std::errc::io_error);

            return;
        }
    }
}

// A .zip is a pack when rt64.json sits at its top; only its directory is read, as packs run to gigabytes.
static bool zip_is_pack(const std::filesystem::path& p)
{

#if defined(_WIN32)
    FILE* f = _wfopen(p.c_str(), L"rb");
#else
    FILE* f = fopen(p.c_str(), "rb");
#endif

    if (!f)
    {
        return false;
    }

    mz_zip_archive zip{};
    bool pack = false;

    if (mz_zip_reader_init_cfile(&zip, f, 0, 0))
    {
        pack = mz_zip_reader_locate_file(&zip, "rt64.json", nullptr, 0) >= 0;
        mz_zip_reader_end(&zip);
    }

    fclose(f);

    return pack;
}

// Waits up to 10 s for the graphics thread to load the pending pack; false when it has not.
static bool wait_for_pack_load()
{

    for (int i = 0; i < 500; ++i)
    {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));

        std::lock_guard lock(s_texture_pack_mutex);

        if (!s_texture_pack_pending) return true;
    }

    return false;
}

// Unloads the pack at path (its files are held open) and waits for the graphics thread to let it go.
static bool unload_texture_pack(const std::filesystem::path& path)
{

    std::unique_lock lock(s_texture_pack_mutex);

    if (s_texture_pack_loaded != path && s_texture_pack_pending != path)
    {
        return true;
    }

    s_texture_pack_pending = std::filesystem::path();
    lock.unlock();

    return wait_for_pack_load();
}

static void install_dropped_pack(const std::filesystem::path& src)
{

    namespace fs = std::filesystem;

    const std::string name = rs64::texture_packs::name(src);
    const fs::path dir = rs64_texture_packs_dir();
    const fs::path dst = dir / src.filename();
    const fs::path staging = dir / kPackStaging;
    std::error_code ec;

    // A copy goes to a folder that is not a pack, so the menus never list it half-copied.
    if (!fs::equivalent(src, dst, ec))
    {
        pack_banner(PackText::Copying, name, kPackProgressMs / 1000.0f);
        fs::remove_all(staging, ec);
        fs::create_directories(staging, ec);
        copy_with_progress(src, staging / src.filename(), name, ec);

        if (!ec && !unload_texture_pack(dst)) ec = std::make_error_code(std::errc::device_or_resource_busy);

        if (!ec)
        {
            fs::remove_all(dst, ec);
            fs::rename(staging / src.filename(), dst, ec);
        }

        std::error_code ignored;

        fs::remove_all(staging, ignored);

        if (ec)
        {
            fprintf(stderr, "[RT64] texture pack drop '%s' failed: %s\n", name.c_str(), ec.message().c_str());
            pack_banner(PackText::Failed, name);

            // The pack it was to replace goes back on if it was the one loaded.
            if (rs64::video::texture_pack() == name && fs::exists(dst, ignored)) rs64_texture_pack_pick(name);

            return;
        }
    }

    s_pack_names_stale = true;
    rs64_texture_pack_pick(name);

    fprintf(stderr, "[RT64] texture pack dropped: %s\n", name.c_str());

    const bool loaded = wait_for_pack_load() && rs64_texture_pack_active() == name;

    pack_banner(loaded ? PackText::Loaded : PackText::LoadFailed, name);
}

static void install_dropped_packs()
{

    for (;;)
    {
        std::unique_lock lock(s_pack_drop_mutex);

        if (s_pack_drops.empty())
        {
            s_pack_drop_worker = false;

            return;
        }

        const std::filesystem::path src = s_pack_drops.front();

        s_pack_drops.erase(s_pack_drops.begin());
        lock.unlock();
        install_dropped_pack(src);
    }
}

bool rs64_texture_pack_dropped(const char* utf8_path)
{

    const std::filesystem::path p = path_from_env(utf8_path);
    const std::string ext = rs64::texture_packs::lower(p.extension().string());
    std::error_code ec;

    const bool pack = std::filesystem::is_directory(p, ec) ? std::filesystem::is_regular_file(p / "rt64.json", ec)
                    : ext == ".rtz" || (ext == ".zip" && zip_is_pack(p));

    if (!pack)
    {
        return false;
    }

    std::lock_guard lock(s_pack_drop_mutex);

    s_pack_drops.push_back(p);

    if (!s_pack_drop_worker)
    {
        s_pack_drop_worker = true;
        std::thread(install_dropped_packs).detach();
    }

    return true;
}

// The HDR swap chain asked for (a RenderSwapChainColorSpace): scRGB on Windows, HDR10 elsewhere.
static int preferred_hdr_space()
{

    static const int s_space = [] {

        const char* v = recomp::dbg::env_str("ROGUESQ_HDR_FORMAT");

        if (v && std::strcmp(v, "hdr10") == 0) return 2;
        if (v && std::strcmp(v, "scrgb") == 0) return 1;

#if defined(_WIN32)
        return 1;
#else
        return 2;
#endif
    }();

    return s_space;
}

// Modification times and sizes of every roguesq_lights.json the reader below can see (next to the exe and in mod folders), as one string.
static std::string light_files_stamp()
{

    std::error_code ec;
    std::string stamp;

    const auto add = [&](const std::filesystem::path& p) {

        const auto t = std::filesystem::last_write_time(p, ec);

        if (!ec) stamp += p.string() + '|' + std::to_string((long long)t.time_since_epoch().count()) + '|' + std::to_string(std::filesystem::file_size(p, ec)) + '\n';
    };

    char* base = SDL_GetBasePath();

    add(std::filesystem::path(base ? base : "") / kLightsFile);
    SDL_free(base);

    for (const auto& dir : std::filesystem::directory_iterator(recomp::mods::get_mods_directory(), ec))
    {
        if (dir.is_directory(ec)) add(dir.path() / kLightsFile);
    }

    return stamp;
}

void rs64_queue_light_presets()
{

    // The defaults used to ship as this mod; an older install's leftover copy would override the built-in presets with stale ones.
    static constexpr const char* kRetiredDefaultsMod = "model-lights";

    // The F1 Lights tab's Reload light files runs this again.
    rs64lights::presetReloader() = rs64_queue_light_presets;

    // The built-in presets (src/video/default_lights.json) go first, so any mod's same-named preset replaces them; mods follow the MODS
    // list, lower wins, and the copy next to the exe comes last.
    std::vector<std::string> texts{ std::string(rs64_default_lights, rs64_default_lights_size) };

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (!recomp::mods::is_mod_enabled(d.mod_id) || (d.mod_id == kRetiredDefaultsMod)) continue;

        bool exists = false;
        const std::vector<char> text = recomp::mods::read_mod_file(d.mod_id, kLightsFile, exists);

        if (exists)
        {
            texts.emplace_back(text.begin(), text.end());

            fprintf(stderr, "[RT64] light presets queued from mod '%s'\n", d.mod_id.c_str());
        }
    }

    char* base = SDL_GetBasePath();
    std::ifstream f(std::string(base ? base : "") + kLightsFile, std::ios::binary);

    SDL_free(base);

    if (f.is_open())
    {
        texts.emplace_back(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());

        fprintf(stderr, "[RT64] light presets queued from %s next to the exe\n", kLightsFile);
    }

    rs64lights::queuePresetReload(std::move(texts));

    // Light files are re-read once a second after one changes, so an edit (an explorer export, F1's Save library) shows without a restart.
    static std::once_flag s_watch;

    std::call_once(s_watch, [] {
        std::thread([] {

            std::string last = light_files_stamp();

            for (;;)
            {
                std::this_thread::sleep_for(std::chrono::seconds(1));

                std::string now = light_files_stamp();

                if (now == last) continue;

                last = std::move(now);

                fprintf(stderr, "[RT64] a light file changed: reloading light presets\n");
                rs64_queue_light_presets();
            }
        }).detach();
    });
}

// True while RT64's F1 developer inspector (ImGui) is up. The inspector is
// created/destroyed on the window thread inside RT64's SDL event filter, which
// runs during the same SDL_PumpEvents as update_gfx's caller -- so this read is
// same-thread with the writer and needs no lock. Used to release mouse-steering
// capture so the cursor is free for the inspector.
extern "C" int rs64_rt64_inspector_open(void)
{

    RT64::Application* app = g_rt64_app.load(std::memory_order_relaxed);

    if (!app) return 0;

    // The inspector object always exists to host the Controls window, so only the F1 visibility counts.
    return (app->userConfig.developerMode && app->inspectorVisible) ? 1 : 0;
}

static const auto g_process_start = std::chrono::steady_clock::now();

// Present time and frame count per level for the exit summary.
struct RunStats
{
    std::mutex mtx;
    std::map<uint32_t, std::pair<double, size_t>> levels;
};

static RunStats& run_stats()
{

    static RunStats* s = new RunStats();

    return *s;
}

extern "C" void rs64_log_run_summary(void)
{

    RunStats& s = run_stats();
    std::lock_guard<std::mutex> lk(s.mtx);
    const double run_s = std::chrono::duration<double>(std::chrono::steady_clock::now() - g_process_start).count();
    std::string line;

    for (const auto& [level, t] : s.levels) {
        char buf[64];

        snprintf(buf, sizeof(buf), ", level %u %.1f fps", level, t.first > 0.0 ? t.second * 1000.0 / t.first : 0.0);
        line += buf;
    }

    fprintf(stderr, "[perf] exit after %.0f s%s\n", run_s, line.c_str());
    fflush(stderr);
}

// In a mission, every 30 s: average fps, 99th percentile and worst frame time from RT64's present intervals.
static void log_mission_frame_times(RT64::Application* app)
{

    using clock = std::chrono::steady_clock;
    static clock::time_point s_window0 = clock::now();
    static std::vector<float> s_ms;
    static std::vector<float> s_taken;

    if (!app->presentQueue) return;

    const char* st = rs64_state_current_id();
    const bool in_mission = std::strncmp(st, "mission", 7) == 0 && !rs64_state_in_cinematic();

    app->presentQueue->takeFrameTimes(s_taken);
    RunStats& stats = run_stats();

    if (in_mission) {
        s_ms.insert(s_ms.end(), s_taken.begin(), s_taken.end());
    }

    const bool due = clock::now() - s_window0 >= std::chrono::seconds(30);

    if (s_ms.empty() || (in_mission && !due))
    {
        s_window0 = in_mission ? s_window0 : clock::now();

        return;
    }

    double total = 0.0;

    for (float ms : s_ms) {
        total += ms;
    }

    const uint32_t level = rs64_state_level();
    const size_t frames = s_ms.size();
    const size_t p99_at = std::min(frames - 1, frames * 99 / 100);

    std::nth_element(s_ms.begin(), s_ms.begin() + p99_at, s_ms.end());
    const float p99 = s_ms[p99_at];
    const float worst = *std::max_element(s_ms.begin(), s_ms.end());

    if (in_mission) {
        fprintf(stderr, "[perf] level %u: %.1f fps, p99 %.1f ms, worst %.1f ms over %zu frames\n", level, frames * 1000.0 / total, p99, worst, frames);
    }

    std::lock_guard<std::mutex> lk(stats.mtx);
    auto& t = stats.levels[level];

    t.first += total;
    t.second += frames;
    s_ms.clear();
    s_window0 = clock::now();
}

extern "C" double rs64_rt64_present_ms(void)
{

    RT64::Application* app = g_rt64_app.load(std::memory_order_relaxed);

    return (app && app->presentQueue) ? app->presentQueue->presentProfiler.average() : 0.0;
}

extern "C" void rs64_render_suspend_surface(void) {

    RT64::Application* app = g_rt64_app.load();

    if (app && app->presentQueue) {
        app->presentQueue->suspendSurface();

        fprintf(stderr, "[RT64] surface suspended (app backgrounded)\n");
    }
}

extern "C" bool rs64_render_surface_suspended(void)
{

    RT64::Application* app = g_rt64_app.load();

    return app && app->presentQueue && app->presentQueue->surfaceSuspended;
}

extern "C" bool rs64_render_resume_surface(void)
{

    RT64::Application* app = g_rt64_app.load();

    if (!app || !app->presentQueue || !app->presentQueue->surfaceSuspended)
    {
        return false;
    }

#ifdef __ANDROID__

    SDL_SysWMinfo wm{};
    SDL_VERSION(&wm.version);

    if (!::g_sdl_window || !SDL_GetWindowWMInfo(::g_sdl_window, &wm) || !wm.info.android.window ||
        ANativeWindow_getWidth(wm.info.android.window) <= 0)
    {
        static uint32_t s_last_log = 0;

        if (SDL_GetTicks() - s_last_log > 1000)
        {
            s_last_log = SDL_GetTicks();

            fprintf(stderr, "[RT64] resume waiting: window=%p\n", (void*)wm.info.android.window);
        }

        return false;
    }

    app->presentQueue->resumeSurface(wm.info.android.window);
    rs64::android::set_window_frame_rate(wm.info.android.window);

    fprintf(stderr, "[RT64] surface resumed on new window %p\n", (void*)wm.info.android.window);

    return true;

#else
    return false;
#endif
}

// RT64's widescreen widening of the 4:3 view (resolution scale x over y): 1 in 4:3.
extern "C" float rs64_aspect_scale(void)
{

    RT64::Application* app = g_rt64_app.load(std::memory_order_relaxed);

    if (!app || !app->presentQueue) return 1.0f;

    const hlslpp::float2 rs = app->presentQueue->ext.sharedResources->resolutionScale;
    const float y = float(rs.y);
    const float w = (y > 0.0f) ? float(rs.x) / y : 1.0f;

    return (w > 1.0f && w < 4.0f) ? w : 1.0f;
}

// The game's frustum culls (scaled via rogue_squadron.toml hooks) assume 4:3, so in widescreen they widen to the window over 4:3. Every aspect gets slack
// for parts past a model's bounding sphere (the Calamari intro's far-left V-wing vanished while its wingtip showed). ROGUESQ_CULL_WIDEN=0 disables.
constexpr float kCullEdgeSlack = 1.05f;

static float cull_widen_live()
{

    static const bool s_on = env_on("ROGUESQ_CULL_WIDEN", true);
    RT64::Application* app = g_rt64_app.load(std::memory_order_relaxed);
    const float scale = rs64_aspect_scale();

    if (!s_on || !app || !app->presentQueue) return s_on ? scale : 1.0f;

    // Cutscene frames report no resolution-scale widening while the picture still widens, so widescreen is read from the setting.
    const auto& shared = *app->presentQueue->ext.sharedResources;
    const bool expand = (shared.userConfig.aspectRatio == RT64::UserConfiguration::AspectRatio::Expand);
    const float window = (shared.swapChainHeight > 0) ? float(shared.swapChainWidth) / float(shared.swapChainHeight) : 0.0f;
    const float widened = std::max(scale, expand ? window * 0.75f : 1.0f);

    return std::max(widened, 1.0f) * kCullEdgeSlack;
}

const rs64::ls::ViewTests* rs64_ls_view_tests();

extern "C" float rs64_cull_widen(void)
{

    const rs64::ls::ViewTests* held = rs64_ls_view_tests();

    return held ? held->widen : cull_widen_live();
}

// The same slack on the vertical edges, where a banked or rolled craft's wings or a walker's head reach past its bounding sphere too.
extern "C" float rs64_cull_widen_y(void)
{

    return (rs64_cull_widen() > 1.0f) ? kCullEdgeSlack : 1.0f;
}

// A mod's camera view (host API camera_view): yaw, pitch (degrees) and an offset in game camera axes and units (x right, y down, z forward), relative to the game camera.
namespace {
std::mutex s_mod_view_mu;
float s_mod_view[5] = {};
bool s_mod_view_on = false;
}

extern "C" void rs64_set_mod_camera_view(float yaw, float pitch, float x, float y, float z)
{

    std::lock_guard<std::mutex> lk(s_mod_view_mu);

    s_mod_view[0] = yaw;
    s_mod_view[1] = std::clamp(pitch, -89.0f, 89.0f);
    s_mod_view[2] = x;
    s_mod_view[3] = y;
    s_mod_view[4] = z;
    s_mod_view_on = yaw != 0.0f || pitch != 0.0f || x != 0.0f || y != 0.0f || z != 0.0f;
}

extern "C" int rs64_mod_camera_view_on(void)
{

    std::lock_guard<std::mutex> lk(s_mod_view_mu);

    return s_mod_view_on ? 1 : 0;
}

extern "C" float rs64_vr_units_per_meter(void);

// The mod's view as a head pose (OpenXR axes, meters: y up, z back), which RT64 applies to the drawn view only; 0 = none set.
static int mod_camera_pose(rs64vr::Pose* pose)
{

    std::lock_guard<std::mutex> lk(s_mod_view_mu);

    if (!s_mod_view_on || rs64_vr_session()) return 0;

    const float upm = rs64_vr_units_per_meter();

    *pose = rs64vr::headPose(s_mod_view[0], s_mod_view[1], s_mod_view[2] / upm, -s_mod_view[3] / upm, -s_mod_view[4] / upm);

    return 1;
}

#ifdef RS64_MCP
extern "C" void rs64_mcp_vr_head(float* yaw, float* pitch, float* pos);
#endif

// ROGUESQ_VR_FAKE_YAW=<degrees>: a fake head with no headset, starting turned that far left, to test VR. Numpad 4/6 turn, 8/2 look up/down,
// 7/9 move left/right, 1/3 down/up, +/- forward/back (in the starting frame), 5 recenters. Called only from RT64's workload thread.
extern "C" int rs64_vr_fake_head(rs64vr::Pose* pose)
{

    static const char* s_env = env_str("ROGUESQ_VR_FAKE_YAW");

    if (!s_env)
    {
        return mod_camera_pose(pose);
    }

    constexpr float kDegreesPerSecond = 90.0f;
    constexpr float kMetersPerSecond = 0.5f;
    static const float s_start = float(std::atof(s_env));
    static float s_yaw = s_start;
    static float s_pitch = 0.0f;
    static float s_pos[3] = {};
    static auto s_last = std::chrono::steady_clock::now();
    const auto now = std::chrono::steady_clock::now();
    const float dt = std::min(std::chrono::duration<float>(now - s_last).count(), 0.1f);
    const Uint8* keys = SDL_GetKeyboardState(nullptr);

    s_last = now;

    if (keys) {
        auto axis = [&](SDL_Scancode plus, SDL_Scancode minus) { return (keys[plus] ? 1.0f : 0.0f) - (keys[minus] ? 1.0f : 0.0f); };

        s_yaw += axis(SDL_SCANCODE_KP_4, SDL_SCANCODE_KP_6) * kDegreesPerSecond * dt;
        s_pitch += axis(SDL_SCANCODE_KP_8, SDL_SCANCODE_KP_2) * kDegreesPerSecond * dt;
        // Sideways and forward moves follow the facing, as a walking player's would.
        const float right = axis(SDL_SCANCODE_KP_9, SDL_SCANCODE_KP_7) * kMetersPerSecond * dt;
        const float back = axis(SDL_SCANCODE_KP_MINUS, SDL_SCANCODE_KP_PLUS) * kMetersPerSecond * dt;
        const float yaw = s_yaw * 3.14159265f / 180.0f;

        s_pos[0] += right * std::cos(yaw) + back * std::sin(yaw);
        s_pos[1] += axis(SDL_SCANCODE_KP_3, SDL_SCANCODE_KP_1) * kMetersPerSecond * dt;
        s_pos[2] += back * std::cos(yaw) - right * std::sin(yaw);

        constexpr float kDegreesPerPixel = 0.15f;
        float mx = 0.0f;
        float my = 0.0f;

        rs64::app::take_vr_mouse_look(&mx, &my);
        s_yaw -= mx * kDegreesPerPixel;
        s_pitch -= my * kDegreesPerPixel;

        if (keys[SDL_SCANCODE_KP_5]) {
            s_yaw = s_start;
            s_pitch = 0.0f;
            s_pos[0] = s_pos[1] = s_pos[2] = 0.0f;
        }
    }

#ifdef RS64_MCP
    rs64_mcp_vr_head(&s_yaw, &s_pitch, s_pos);
#endif

    s_pitch = std::clamp(s_pitch, -89.0f, 89.0f);
    *pose = rs64vr::headPose(s_yaw, s_pitch, s_pos[0], s_pos[1], s_pos[2]);

    return 1;
}

extern "C" float rs64_vr_units_per_meter(void)
{

    // Missions: a snowspeeder (5.3 m) spans about 62 camera units. The menu overlay's 3D scenes (the craft-select hangar) draw the same craft 16 times larger.
    constexpr float kMissionUnitsPerMeter = 12.0f;
    constexpr float kMenuSceneScale = 16.0f;
    static const char* s_env = env_str("ROGUESQ_VR_UNITS_PER_METER");
    static const float s_env_units = s_env ? float(std::atof(s_env)) : kMissionUnitsPerMeter;
    const float units = ((s_env_units > 0.0f) ? s_env_units : kMissionUnitsPerMeter) * rs64::video::vr_scale(rs64::video::vr_scene_of_overlay(g_active_overlay));

    return (g_active_overlay == 1) ? units * kMenuSceneScale : units;
}

extern "C" int rs64_vr_hud_quads(void)
{

    return (g_active_overlay == 0) ? 1 : 0;
}

// The menu overlay's screen (u16 0x800CFF50: 0 hangar, 1 SELECT LEVEL, 2 menu tree, 3 results) for the VR view: 1 = virtual screen (menu tree, results, even with models on them),
// 0 = 3D view (SELECT LEVEL's briefing room), -1 = no say (other overlays, and the hangar's 0, which the boot screens also read).
extern "C" int rs64_vr_menu_tree(void)
{

    if ((g_active_overlay != 1) || (g_rs64_parse_rdram == nullptr))
    {
        return -1;
    }

    const uint16_t screen = rs64::mips::rh(g_rs64_parse_rdram, 0x800CFF50u);

    if ((screen == 2) || (screen == 3))
    {
        return 1;
    }

    return (screen == 1) ? 0 : -1;
}

// 1 when culls must cover every direction: a fake head turn is set or a VR session is running.
extern "C" int rs64_vr_active(void)
{

    static const bool s_fake = env_str("ROGUESQ_VR_FAKE_YAW") != nullptr;

    return (s_fake || rs64_vr_session()) ? 1 : 0;
}

#if !defined(RS64_OPENXR)

// Flat builds: no OpenXR, so there is never a session.
extern "C" int rs64_vr_session(void) { return 0; }
extern "C" uint32_t rs64_vr_target_rate(void) { return 0; }
extern "C" int rs64_vr_game_hz(void) { return 0; }

extern "C" void rs64_vr_eye_size(uint32_t* width, uint32_t* height)
{

    *width = 0;
    *height = 0;
}

extern "C" int rs64_vr_locate(uint32_t, rs64vr::EyeViews* out)
{

    out->valid = false;

    return 0;
}

extern "C" int rs64_vr_begin_frame(void) { return -1; }
extern "C" plume::RenderTexture* rs64_vr_acquire_eye(int, uint32_t*, uint32_t*) { return nullptr; }
extern "C" void rs64_vr_end_frame(const rs64vr::EyeViews*) {}
extern "C" plume::RenderTexture* rs64_vr_acquire_screen(uint32_t*, uint32_t*) { return nullptr; }
extern "C" int rs64_vr_has_screen(void) { return 0; }
extern "C" void rs64_vr_end_frame_screen(void) {}
extern "C" void rs64_vr_set_brightness(float) {}
extern "C" int rs64_vr_hands_frame(rs64vr::EyeViews*, rs64vr::Pose*, int*) { return 0; }
extern "C" plume::RenderTexture* rs64_vr_acquire_hands(int, uint32_t*, uint32_t*) { return nullptr; }
extern "C" int rs64_vr_hand_model(int, const float**, uint32_t*) { return 0; }

#endif


// Field-of-view widening for the game's render-side object view tests while RT sun shadows are on, so craft just off screen are drawn and cast
// this frame's shadow (moving craft never enter the shadow history). Gameplay view tests are untouched. ROGUESQ_RT_SHADOWS_CULL_MARGIN overrides.
static float shadow_cull_margin_live()
{

    static const float s_margin = std::clamp(rs64lights::envFloat("ROGUESQ_RT_SHADOWS_CULL_MARGIN", 1.6f), 1.0f, 4.0f);

    return rs64lights::config().shadows.load(std::memory_order_relaxed) ? s_margin : 1.0f;
}

// Objects this close to the camera (game units, past their radius) pass the render-side view tests in any direction while RT sun shadows are on,
// so things behind or beside the player keep casting. 0 while shadows are off. ROGUESQ_RT_SHADOWS_KEEP_DIST overrides (0 = off).
static float shadow_keep_dist_live()
{

    static const float s_dist = std::max(rs64lights::envFloat("ROGUESQ_RT_SHADOWS_KEEP_DIST", 4096.0f), 0.0f);

    return rs64lights::config().shadows.load(std::memory_order_relaxed) ? s_dist : 0.0f;
}

extern "C" float rs64_shadow_cull_margin(void)
{

    const rs64::ls::ViewTests* held = rs64_ls_view_tests();

    return held ? held->shadow_margin : shadow_cull_margin_live();
}

extern "C" float rs64_shadow_keep_dist(void)
{

    const rs64::ls::ViewTests* held = rs64_ls_view_tests();

    return held ? held->shadow_keep : shadow_keep_dist_live();
}

// What this PC's window and renderer give the view tests now, for a recording to save.
extern "C" void rs64_view_tests_live(rs64::ls::ViewTests* out)
{

    const rs64lights::Sun sun = rs64lights::publishedSun();

    out->widen = cull_widen_live();
    out->shadow_margin = shadow_cull_margin_live();
    out->shadow_keep = shadow_keep_dist_live();
    out->sun_min_tan = std::tan(rs64lights::config().sunMinElevationDeg * 3.14159265f / 180.0f);

    for (int i = 0; i < 3; ++i) {
        out->sun[i] = sun.levelWorld ? sun.world[i] : 0.0f;
    }
}

// Whether an off-screen object within the keep distance can shadow anything on screen. view is the rotation of the matrix that made p, so the sun lands in p's space.
extern "C" int rs64_shadow_caster_reaches_view(const float p[3], float r, const float view[9], float slopeX, float slopeY)
{

    if (!(slopeX > 0.0f) || !(slopeY > 0.0f))
    {
        return 1;
    }

    rs64::ls::ViewTests live;
    const rs64::ls::ViewTests* tests = rs64_ls_view_tests();

    if (!tests)
    {
        rs64_view_tests_live(&live);
        tests = &live;
    }

    const bool known = tests->sun[0] != 0.0f || tests->sun[1] != 0.0f || tests->sun[2] != 0.0f;
    float toSun[3];

    if (!known || !rs64lights::sunCameraDir(tests->sun, view, toSun, tests->sun_min_tan))
    {
        return 1;
    }

    const float away[3] = { -toSun[0], -toSun[1], -toSun[2] };

    return rs64lights::casterReachesView(p, r, away, slopeX, slopeY) ? 1 : 0;
}

// Output pixels per native pixel (RT64 vertical resolution scale), 1 before RT64 is up.
extern "C" float rs64_res_scale(void)
{

    RT64::Application* app = g_rt64_app.load(std::memory_order_relaxed);

    if (!app || !app->presentQueue) return 1.0f;

    const float y = float(app->presentQueue->ext.sharedResources->resolutionScale.y);

    return (y >= 1.0f) ? y : 1.0f;
}

#ifdef _WIN32

// Symbolizes on the faulting thread inside the filter; capped to bound loader-lock exposure.
static int hle_seh_filter(EXCEPTION_POINTERS* ep) {

    static int s_logged = 0;

    if (ep && ep->ExceptionRecord && s_logged++ < 5)
    {
        const EXCEPTION_RECORD* er = ep->ExceptionRecord;
        unsigned long long acc = (er->NumberParameters >= 2) ? (unsigned long long)er->ExceptionInformation[1] : 0;
        int rw = (er->NumberParameters >= 1) ? (int)er->ExceptionInformation[0] : -1;

        fprintf(stderr, "[hle-seh] code=0x%08X pc=%p access=0x%llX rw=%d (0=read,1=write,8=exec)\n",
                (unsigned)er->ExceptionCode, er->ExceptionAddress, acc, rw);

        void* frames[24];
        unsigned short n = RtlCaptureStackBackTrace(0, 24, frames, nullptr);

        print_stack_with_symbols(frames, n);
        fflush(stderr);
    }

    return EXCEPTION_EXECUTE_HANDLER;
}

#endif

// /proc/cpuinfo rather than the device tree: Flatpak hides /sys.
static bool is_raspberry_pi() {

#ifdef __linux__

    std::ifstream cpuinfo("/proc/cpuinfo");
    std::string line;

    while (std::getline(cpuinfo, line)) {
        if (line.rfind("Model", 0) == 0) {
            return line.find("Raspberry Pi") != std::string::npos;
        }
    }

#endif

    return false;
}

static uint8_t DMEM[0x1000];
static uint8_t IMEM[0x1000];

static unsigned int MI_INTR_REG      = 0;
static unsigned int DPC_START_REG    = 0;
static unsigned int DPC_END_REG      = 0;
static unsigned int DPC_CURRENT_REG  = 0;
static unsigned int DPC_STATUS_REG   = 0;
static unsigned int DPC_CLOCK_REG    = 0;
static unsigned int DPC_BUFBUSY_REG  = 0;
static unsigned int DPC_PIPEBUSY_REG = 0;
static unsigned int DPC_TMEM_REG     = 0;

static void dummy_check_interrupts() {}

static ultramodern::renderer::SetupResult map_result(RT64::Application::SetupResult r) {

    switch (r)
    {
    case RT64::Application::SetupResult::Success:                  return ultramodern::renderer::SetupResult::Success;
    case RT64::Application::SetupResult::DynamicLibrariesNotFound: return ultramodern::renderer::SetupResult::DynamicLibrariesNotFound;
    case RT64::Application::SetupResult::InvalidGraphicsAPI:       return ultramodern::renderer::SetupResult::InvalidGraphicsAPI;
    case RT64::Application::SetupResult::GraphicsAPINotFound:      return ultramodern::renderer::SetupResult::GraphicsAPINotFound;
    case RT64::Application::SetupResult::GraphicsDeviceNotFound:   return ultramodern::renderer::SetupResult::GraphicsDeviceNotFound;
    }

    return ultramodern::renderer::SetupResult::GraphicsDeviceNotFound;
}

namespace recomp {

class RT64Context : public ultramodern::renderer::RendererContext {
public:
    std::unique_ptr<RT64::Application> app;
    static inline std::atomic<bool> s_hle_disabled{false};  // tripped by the SEH streak, retried periodically

    RT64Context(uint8_t* rdram, ultramodern::renderer::WindowHandle window_handle, bool debug)
        : rdram_(rdram), window_handle_(window_handle), debug_(debug)
    {
        create_app();
    }

    // Builds and sets up the RT64 application; also rebuilds it after the GPU device is lost.
    void create_app()
    {

        uint8_t* rdram = rdram_;
        ultramodern::renderer::WindowHandle window_handle = window_handle_;
        const bool debug = debug_;
        static unsigned char dummy_rom_header[0x40] = {};

        RT64::Application::Core appCore{};

#if defined(_WIN32)
        appCore.window = window_handle.window;
#elif defined(__ANDROID__)

        SDL_SysWMinfo wm{};
        SDL_VERSION(&wm.version);
        SDL_GetWindowWMInfo(window_handle, &wm);
        appCore.window = wm.info.android.window;
        rs64::android::set_window_frame_rate(wm.info.android.window);

#elif defined(__linux__) || defined(__EMSCRIPTEN__)
        appCore.window = window_handle;
#elif defined(__APPLE__)

        appCore.window.window = window_handle.window;
        appCore.window.view   = window_handle.view;

#endif

        appCore.checkInterrupts = dummy_check_interrupts;
        appCore.HEADER  = dummy_rom_header;
        appCore.RDRAM   = rdram;
        appCore.DMEM    = DMEM;
        appCore.IMEM    = IMEM;

        appCore.MI_INTR_REG     = &MI_INTR_REG;
        appCore.DPC_START_REG   = &DPC_START_REG;
        appCore.DPC_END_REG     = &DPC_END_REG;
        appCore.DPC_CURRENT_REG = &DPC_CURRENT_REG;
        appCore.DPC_STATUS_REG  = &DPC_STATUS_REG;
        appCore.DPC_CLOCK_REG   = &DPC_CLOCK_REG;
        appCore.DPC_BUFBUSY_REG = &DPC_BUFBUSY_REG;
        appCore.DPC_PIPEBUSY_REG= &DPC_PIPEBUSY_REG;
        appCore.DPC_TMEM_REG    = &DPC_TMEM_REG;

        ultramodern::renderer::ViRegs* vi = ultramodern::renderer::get_vi_regs();

        appCore.VI_STATUS_REG        = &vi->VI_STATUS_REG;
        appCore.VI_ORIGIN_REG         = &vi->VI_ORIGIN_REG;
        appCore.VI_WIDTH_REG          = &vi->VI_WIDTH_REG;
        appCore.VI_INTR_REG           = &vi->VI_INTR_REG;
        appCore.VI_V_CURRENT_LINE_REG = &vi->VI_V_CURRENT_LINE_REG;
        appCore.VI_TIMING_REG         = &vi->VI_TIMING_REG;
        appCore.VI_V_SYNC_REG         = &vi->VI_V_SYNC_REG;
        appCore.VI_H_SYNC_REG         = &vi->VI_H_SYNC_REG;
        appCore.VI_LEAP_REG           = &vi->VI_LEAP_REG;
        appCore.VI_H_START_REG        = &vi->VI_H_START_REG;
        appCore.VI_V_START_REG        = &vi->VI_V_START_REG;
        appCore.VI_V_BURST_REG        = &vi->VI_V_BURST_REG;
        appCore.VI_X_SCALE_REG        = &vi->VI_X_SCALE_REG;
        appCore.VI_Y_SCALE_REG        = &vi->VI_Y_SCALE_REG;

        RT64::ApplicationConfiguration appConfig;
        appConfig.useConfigurationFile = false;
        appConfig.detectDataPath = false;
        appConfig.shaderComboList =
#include "rs64_shader_combos.inl"
            ;

        app = std::make_unique<RT64::Application>(appCore, appConfig);

        // F1 inspector: default on in Debug, off in Release. ROGUESQ_HLE_DEV_MODE=0/1 overrides.
#ifdef _DEBUG
        const bool dev_mode_default = true;
#else
        const bool dev_mode_default = false;
#endif

        using UC = RT64::UserConfiguration;

        // --- Display config: baseline defaults -> roguesq_video.json -> ROGUESQ_* env overrides ---
        app->userConfig.developerMode = debug || env_on("ROGUESQ_HLE_DEV_MODE", dev_mode_default);
        app->userConfig.displayBuffering = UC::DisplayBuffering::Triple;
        app->userConfig.threePointFiltering = false;             // GPU bilinear on all textures

        // Frame interpolation OFF by default: it smooths rigid objects but F5's pooled effect quads
        // flicker and vertex-morphed terrain stutters under it (no clean per-object classifier found).
        // ROGUESQ_RT_INTERP=<hz> re-enables it; the majority-vote pacing + node-id paths stay behind it.
        app->userConfig.refreshRate = UC::RefreshRate::Original;
        app->userConfig.refreshRateTarget = 60;

#if defined(__ANDROID__)
        app->userConfig.refreshRateTarget = 30;
#endif

#if defined(__APPLE__) && defined(__x86_64__)

        // Intel Mac GPU drivers crashed inside RT64's idle-work dispatch while another RT64 thread created a command buffer (seen in other RT64 ports on macOS 11).
        app->userConfig.idleWorkActive = false;

#endif

        // A Raspberry Pi's GPU can't keep up above the N64's own resolution, RT64's framebuffer write-back costs it about half its frame time,
        // and the whole-map terrain pass runs slower and draws blocky ground there than the game's own terrain.
        if (is_raspberry_pi()) {
            app->userConfig.refreshRateTarget = 30;
            app->userConfig.resolution = UC::Resolution::Original;
            rs64::video::set_framebuffer_writeback(false);
            rs64::video::set_legacy_terrain(true);
        }

#if defined(__ANDROID__)

        // Phones with 4 GB of RAM or less carry budget GPUs: a Mali-G52 MC2 ran a mission at 6 fps with the whole-map terrain pass and 23 fps with the game's own terrain.
        if (SDL_GetSystemRAM() < 5000) {
            rs64::video::set_legacy_terrain(true);
        }

#endif

        // roguesq_video.json in the working directory overrides the baseline above (a default is written on first run); the ROGUESQ_* env vars below override the file.
        std::string cfgPath = rs64::video::config_path();
        video_cfg_path_ = cfgPath;                           // enables F1-menu save-back
        rs64::video::LoadResult lr = rs64::video::load(app->userConfig, cfgPath);

        if (lr.loaded) {
            fprintf(stderr, "[RT64] loaded %s%s\n", cfgPath.c_str(),
                    lr.migrated ? " (migrated to friendly schema)" : "");
        }

        if (!lr.loaded || lr.migrated) {
            std::error_code ec;
            const bool first_run = !lr.loaded && !std::filesystem::exists(cfgPath, ec);

            if (!lr.loaded)
            {
                rs64::settings::keep_bad_file(cfgPath);
            }

            if (rs64::settings::write_file(cfgPath, rs64::video::to_friendly(app->userConfig).dump(2) + "\n")) {
                fprintf(stderr, "[RT64] wrote %s %s\n", cfgPath.c_str(),
                        lr.migrated ? "(migrated)" : first_run ? "(first run, defaults)" : "(default)");
            }
        }

        json saved;

        try { saved = rs64::video::to_friendly(app->userConfig); } catch (...) {}

        apply_replay_display();
        rs64::video::apply_env_overrides(app->userConfig);

        // Keys a replay or ROGUESQ_* var changed: a save writes the player's value back unless the player changes the key in game.
        try {
            const json live = rs64::video::to_friendly(app->userConfig);

            for (auto it = live.begin(); it != live.end(); ++it) {
                if (saved.contains(it.key()) && saved[it.key()] != it.value()) {
                    video_cfg_pins_[it.key()] = { it.value(), saved[it.key()] };
                }
            }

            // A replay playlist switches these per recording, so they keep the player's value for the whole run.
            const char* list = env_str("ROGUESQ_LS_REPLAY");
            replay_playlist_ = list && std::strchr(list, ';');

            for (const char* key : { "widescreen", "drawDistance" }) {
                if (replay_playlist_ && saved.contains(key)) video_cfg_pins_[key] = { live[key], saved[key] };
            }

            std::string line;
            const json flat = live.flatten();

            for (auto it = flat.begin(); it != flat.end(); ++it) {
                const std::string& key = it.key();

                if (key.find("/lightLimits") != std::string::npos || key.rfind("/vr", 0) == 0 || key.rfind("/advanced", 0) == 0 || key == "/schema") continue;
                char num[32];

                snprintf(num, sizeof(num), "%g", it.value().is_number_float() ? it.value().get<double>() : 0.0);
                line += " " + key.substr(1) + "=" + (it.value().is_number_float() ? std::string(num) : it.value().dump());
            }

            fprintf(stderr, "[RT64] video settings:%s\n", line.c_str());
        } catch (...) {}

        // PresentEarly (default on): the cinematic stays on one VI fb address, so RT64's
        // updateScreen never sees a VI change and would never present. ROGUESQ_HLE_PRESENT_EARLY=0 opts out.
        if (env_on("ROGUESQ_HLE_PRESENT_EARLY", true)) {
            app->enhancementConfig.presentation.mode =
                RT64::EnhancementConfiguration::Presentation::Mode::PresentEarly;
        }

        // Zelda64Recomp's enhancement settings; without them glyph texrects sample stale TMEM.
        app->enhancementConfig.f3dex.forceBranch = true;
        app->enhancementConfig.textureLOD.scale = true;

        // Snapshot the resolved config; update_screen rewrites roguesq_video.json when the F1 menu edits it.
        try { video_cfg_snapshot_ = rs64::video::to_friendly(app->userConfig).dump(); } catch (...) {}

        uint32_t thread_id = 0;

#ifdef _WIN32
        thread_id = window_handle.thread_id;
#endif

#if defined(RS64_OPENXR)

        // VR needs Vulkan, and 8-bit targets so a raw copy fills the headset's sRGB images.
        const bool vr = rs64::vr::requested() && rs64::vr::init_before_device();

        if (vr) {
            app->userConfig.graphicsAPI = UC::GraphicsAPI::Vulkan;
            app->userConfig.internalColorFormat = UC::InternalColorFormat::Standard;
        }

#endif

#if defined(RS64_OPENXR)
        hdr_blocked_ = vr;
#endif

#if defined(_WIN32)
        const rs64::video::HdrDisplay setup_display = rs64::video::query_hdr_display(window_handle.window);
#else
        const rs64::video::HdrDisplay setup_display = rs64::video::query_hdr_display(nullptr);
#endif

        rs64lights::hdrConfig().request.store(hdr_request(!setup_display.known || setup_display.hdr_on));
        setup_result = map_result(app->setup(thread_id));

#if defined(RS64_OPENXR)

        if (vr && (setup_result == ultramodern::renderer::SetupResult::Success)) {
            rs64::vr::start_session(*app);
        }

#endif

#ifdef __ANDROID__

        // RT64 only records the SDL window on Linux; the ImGui hook (touch overlay) needs it on Android too.
        if (app && app->appWindow) {
            app->appWindow->sdlWindow = ::g_sdl_window;
        }

#endif

        if (setup_result != ultramodern::renderer::SetupResult::Success) {
            fprintf(stderr, "[RT64] setup failed: %d\n", (int)setup_result);
            app = nullptr;
        }
        else {
            // setup() snapshots enhancementConfig before the edits above; push them through.
            app->updateEnhancementConfig();
            rs64::video::set_ray_query_supported(app->device && app->device->getCapabilities().rayQuery);

            fprintf(stderr, "[RT64] enhancementConfig: presentMode=%d forceBranch=%d textureLOD.scale=%d\n",
                    (int)app->enhancementConfig.presentation.mode,
                    (int)app->enhancementConfig.f3dex.forceBranch,
                    (int)app->enhancementConfig.textureLOD.scale);
            fflush(stderr);

            const std::filesystem::path pack = startup_texture_pack();

            if (!pack.empty()) {
                load_texture_pack(app.get(), pack);
            }

            // ROGUESQ_TEXTURE_DUMP_DIR=<dir>: start RT64's texture dumper at boot (the inspector's "Start dumping textures").
            if (const char* dd = env_str("ROGUESQ_TEXTURE_DUMP_DIR")) {
                if (app->state) {
                    app->state->dumpingTexturesDirectory = path_from_env(dd);
                    std::filesystem::create_directories(app->state->dumpingTexturesDirectory);

                    fprintf(stderr, "[RT64] dumping textures to '%s'\n", dd);
                    fflush(stderr);
                }
            }
        }

        if (app && app->appWindow)
        {
            fprintf(stderr,
                "[RT64] post-setup: sdlWindow=%p sdlEventFilterInstalled=%d windowHook=%p developerMode=%d usesWindowMessageFilter=%d\n",
                (void*)app->appWindow->sdlWindow,
                (int)app->appWindow->sdlEventFilterInstalled,

#ifdef _WIN32
                (void*)app->appWindow->windowHook,
#else
                (void*)nullptr,
#endif

                (int)app->userConfig.developerMode,
                (int)app->usesWindowMessageFilter());
            fflush(stderr);
        }

        g_rt64_app.store(app.get());
    }

    bool valid() override {
        return app != nullptr;
    }

    bool update_config(const ultramodern::renderer::GraphicsConfig&,
                       const ultramodern::renderer::GraphicsConfig&) override
    {
        return true;
    }

    void enable_instant_present() override {
        // Re-applies the constructor's PresentEarly choice; same opt-out.
        if (app && env_on("ROGUESQ_HLE_PRESENT_EARLY", true)) {
            app->enhancementConfig.presentation.mode =
                RT64::EnhancementConfiguration::Presentation::Mode::PresentEarly;
            app->updateEnhancementConfig();
        }
    }

    void send_dl(const OSTask* task) override
    {

#ifdef RS64_MCP
        rs64_mcp_note_dl();
#endif

        rs64_nav_frame();

        if (!app) return;
        if (rebuild_renderer_if_lost() || !app) return;

        diag().dump_ucode_once(task);
        diag().log_task(task);

#ifdef __ANDROID__

        const auto t0 = std::chrono::steady_clock::now();
        run_hle_task(task);
        rs64::android::perf_report_work(std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - t0).count());

#else
        run_hle_task(task);
#endif
    }

    void update_screen() override
    {

        if (!app) return;
        if (rebuild_renderer_if_lost() || !app) return;

        ++vi_count_;

        rs64_renderdoc_poll();

        if (ultramodern::renderer::ViRegs* vi0 = ultramodern::renderer::get_vi_regs())
        {
            game_vi_origin_ = vi0->VI_ORIGIN_REG & 0x00FFFFFFu;
            game_vi_width_ = vi0->VI_WIDTH_REG;
        }

        apply_vi_overrides();

        if (app->presentQueue)
        {
            rs64::video::set_ssaa_base(app->presentQueue->ext.sharedResources->ssaaBaseScale.load(std::memory_order_relaxed));
        }

        diag().log_transition_lum();
        drive_boot_target();
        poll_gamestate();

        static bool s_nav_init = false;

        if (!s_nav_init) {
            s_nav_init = true;
            rs64_nav_set_target(env_str("ROGUESQ_BOOT_TARGET"));
        }

        rs64_nav_tick((uint8_t*)app->core.RDRAM, g_active_overlay);
        diag().dump_rdram_if_armed();
        diag().watch_rdram();
        rs64_reloc_guard_tick((uint8_t*)app->core.RDRAM);
        rs64_ls_present((uint8_t*)app->core.RDRAM, g_active_overlay);
        diag().data_bp_tick();

        // ROGUESQ_LOG_HEURISTICS=1: firing counts of F5 render heuristics under retirement review.
        static const bool s_heur = env_on("ROGUESQ_LOG_HEURISTICS");

        if (s_heur && (vi_count_ & 255) == 0)
            fprintf(stderr, "[heur] vi=#%d op0A=%u b4_filler=%u attrib_deflicker=%u\n",
                    vi_count_, g_f5_heur[0], g_f5_heur[2], g_f5_heur[3]);

        diag().log_vi_state();

        // Menu display settings: MSAA recreates the render targets first, as the F1 inspector does.
        // A demo's cutscene stays at the game's own rate (it runs real frames at the mission rate), and so does the Taloraan demo, whose cloud floor and sheets step under tweening.
        const uint8_t* demo_ram = (const uint8_t*)app->core.RDRAM;
        const bool demo_play = rs64::ls::demo_active(demo_ram) && !rs64_state_in_cinematic() && rs64::mips::rw(demo_ram, 0x80130B70u) != kTaloraanLevel;
        const rs64::video::ApplyResult menu_cfg = rs64::video::apply_pending(app->userConfig, demo_play);

        if (menu_cfg.msaa) app->updateMultisampling();
        if (menu_cfg.changed) app->updateUserConfig(menu_cfg.discard_fbs);

        load_pending_texture_pack(app.get());

        // Missions and the front end each start with only their own render targets: earlier screens' would stay allocated (3.5 GB at MSAA 8X, issue #88).
        static bool s_in_mission = false;
        static bool s_in_menu = false;
        const char* rt_state = rs64_state_current_id();

        // The unknown state between two screens keeps the last one's flags, or menu -> unknown -> menu would release twice.
        if (std::strcmp(rt_state, "unknown") != 0)
        {
            const bool in_mission = std::strcmp(rt_state, "mission") == 0;
            const bool in_menu = std::strncmp(rt_state, "menu", 4) == 0;

            if ((in_mission && !s_in_mission) || (in_menu && !s_in_menu))
            {
                app->releaseRenderTargets();
                fprintf(stderr, "[RT64] %s: released the earlier screens' render targets\n", rt_state);
            }

            s_in_mission = in_mission;
            s_in_menu = in_menu;
        }

        rs64_sound_settings_sync(demo_ram);
        maybe_persist_video_cfg();

#if defined(_WIN32)
        rs64::video::refresh_hdr_display(window_handle_.window, 120);
#elif defined(__ANDROID__)
        rs64::video::refresh_hdr_display(nullptr, 120);
#endif

        push_hdr_config();

        const auto pres0 = std::chrono::high_resolution_clock::now();
        app->updateScreen();
        diag().frame_profile(pres0);
        finish_precompile();
    }

    // --precompile-shaders: once every queued shader is compiled, keep the pipeline cache and quit.
    void finish_precompile()
    {

        static const bool s_precompile = env_on("ROGUESQ_PRECOMPILE_SHADERS");
        static bool s_done = false;

        if (!s_precompile || s_done)
        {
            return;
        }

        uint32_t pending = 0;
        uint32_t compiled = 0;
        bool draws_wait = false;

        RT64::GetShaderCompileStatus(pending, compiled, draws_wait);

        // With ray tracing saved as on, its shaders build from startup too.
        if ((pending != 0) || (compiled == 0) || app->shaderLibrary->rs64Traced->busy())
        {
            return;
        }

        s_done = true;
        app->device->savePipelineCache();

        fprintf(stderr, "[precompile] %u shaders compiled and kept for later launches\n", compiled);
        rs64_menu_request_quit();
    }

    void shutdown() override {

        if (app) {
            g_rt64_app.store(nullptr);
            app->end();
            app.reset();
        }
    }

    uint32_t get_display_framerate() const override {

        if (app && app->presentQueue)
        {
            return app->presentQueue->ext.sharedResources->swapChainRate;
        }

        return 60;
    }

    float get_resolution_scale() const override {
        return app ? float(app->userConfig.resolutionMultiplier) : 1.0f;
    }

private:
    uint8_t* rdram_ = nullptr;
    ultramodern::renderer::WindowHandle window_handle_{};
    bool debug_ = false;
    int vi_count_ = 0;
    uint32_t game_vi_origin_ = 0;     // VI origin/width as the game set them, before apply_vi_overrides
    uint32_t game_vi_width_ = 0;
    std::string video_cfg_path_;      // roguesq_video.json next to the exe ("" = disabled)
    bool hdr_blocked_ = false;
    std::string video_cfg_snapshot_;  // last-persisted userConfig json; F1-menu edits rewrite the file

    struct VideoCfgPin {
        json live;
        json saved;
    };

    std::map<std::string, VideoCfgPin> video_cfg_pins_;
    bool replay_playlist_ = false;

    // A lost GPU device never recovers; rebuild RT64 on the same window. Rebuilds back off (1 s, doubling to 16 s) while losses keep recurring so a persistent fault can't spin.
    // ROGUESQ_NO_DEVICE_LOST_RECOVERY=1 disables. Runs on the gfx thread, which is the only caller of send_dl/update_screen.
    bool rebuild_renderer_if_lost()
    {

        static const bool s_off = env_on("ROGUESQ_NO_DEVICE_LOST_RECOVERY");

        if (s_off || !app || !app->device || !app->device->isLost())
        {
            return false;
        }

        using clock = std::chrono::steady_clock;

        static clock::time_point s_last_rebuild{};
        static clock::time_point s_lost_since{};
        static bool s_lost_seen = false;
        static std::chrono::milliseconds s_backoff{ 0 };
        static int s_rebuilds = 0;
        const auto now = clock::now();

        // A device made while the driver is still resetting the GPU is lost too, so a hang gets a second to recover first.
        if (!s_lost_seen)
        {
            s_lost_seen = true;
            s_lost_since = now;
        }

        if ((now - s_lost_since < std::chrono::milliseconds(1000)) || ((s_rebuilds > 0) && (now - s_last_rebuild < s_backoff)))
        {
            return true;
        }

        // A quiet minute since the last rebuild resets the backoff.
        if ((s_rebuilds == 0) || (now - s_last_rebuild > std::chrono::seconds(60)))
        {
            s_backoff = std::chrono::milliseconds(1000);
        }
        else {
            s_backoff = std::min(s_backoff * 2, std::chrono::milliseconds(16000));
        }

        s_last_rebuild = now;
        ++s_rebuilds;

        fprintf(stderr, "[RT64] GPU device lost, rebuilding renderer (#%d, next retry backoff %lld ms)\n", s_rebuilds, (long long)s_backoff.count());
        fflush(stderr);

        g_rt64_app.store(nullptr);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        app->end();
        app.reset();
        create_app();
        s_lost_seen = false;

        fprintf(stderr, "[RT64] renderer rebuild %s\n", app ? "succeeded" : "FAILED");
        fflush(stderr);

        return true;
    }

    rs64::video::RenderDiag diag() const {
        return { app.get(), vi_count_, game_vi_origin_, game_vi_width_ };
    }

    // A replay plays with the widescreen and DRAW DISTANCE it was recorded with (they change the object culls), set before the save snapshot so the file keeps the player's own.
    void apply_replay_display()
    {

        const char* list = env_str("ROGUESQ_LS_REPLAY");

        // A playlist (a;b;...) starts with the first entry's display; lockstep.cpp switches it for each later one.
        const std::string path = list ? std::string(list).substr(0, std::string(list).find(';')) : std::string();
        rs64::ls::SessionHeader h;
        std::vector<rs64::ls::FrameInput> frames;
        std::map<uint32_t, std::vector<uint8_t>> song;

        if (path.empty() || !rs64::ls::load_replay(path.c_str(), &h, &frames, &song) || h.draw_pct == 0)
        {
            return;
        }

        using UC = RT64::UserConfiguration;

        app->userConfig.aspectRatio = h.widescreen ? UC::AspectRatio::Expand : UC::AspectRatio::Original;
        rs64::video::set_draw_distance((float)h.draw_pct / 100.0f);

        fprintf(stderr, "[ls] replay display: widescreen=%u draw=%.2f (from the recording)\n", h.widescreen, h.draw_pct / 100.0);
    }

    int hdr_request(bool display_hdr) const
    {
        return (rs64::video::hdr_output() && display_hdr && !hdr_blocked_) ? preferred_hdr_space() : 0;
    }

    // Asks for HDR while HDR output is on and the monitor has HDR on (the present thread rebuilds the swap chain on a change), and resolves the settings' 0 (follow the monitor) to nits for the encode pass.
    void push_hdr_config()
    {

        rs64lights::HdrConfig& hdr = rs64lights::hdrConfig();
        const rs64::video::HdrDisplay display = rs64::video::hdr_display();

#if defined(_WIN32) || defined(__ANDROID__)

        if (display.known)
        {
            hdr.request.store(hdr_request(display.hdr_on));
        }

#else
        hdr.request.store(hdr_request(true));
#endif

        const float set_white = rs64::video::hdr_paper_white();
        const float set_peak = rs64::video::hdr_peak();
        const float monitor_white = display.known ? display.sdr_white_nits : 200.0f;
        const float monitor_peak = (display.max_nits > 0.0f) ? display.max_nits : 1000.0f;
        const float white = (set_white > 0.0f) ? set_white : monitor_white;
        const float peak = std::max((set_peak > 0.0f) ? set_peak : monitor_peak, white);

        hdr.paperWhite.store(white);
        hdr.peak.store(peak);
        hdr.boost.store(rs64::video::hdr_boost() / 100.0f);
    }

    // Persist F1-menu display changes back to roguesq_video.json. The menu edits app->userConfig
    // in place (State::ext.userConfig points at it), so a throttled dirty-check catches changes.
    void maybe_persist_video_cfg()
    {

        if (video_cfg_path_.empty() || !app || rs64::video::demo_interpolating()) return;
        if ((vi_count_ % 15) != 0) return;                 // ~4x/sec; config changes are rare

        std::string cur;

        try { cur = rs64::video::to_friendly(app->userConfig).dump(); } catch (...) { return; }

        if (cur == video_cfg_snapshot_) return;

        video_cfg_snapshot_ = cur;

        std::string text;

        try {
            json j = json::parse(cur);

            for (auto it = video_cfg_pins_.begin(); it != video_cfg_pins_.end();) {
                if (replay_playlist_ || j[it->first] == it->second.live) {
                    j[it->first] = it->second.saved;
                    ++it;
                } else {
                    it = video_cfg_pins_.erase(it);
                }
            }

            text = j.dump(2) + "\n";
        } catch (...) {
            return;
        }

        if (rs64::settings::write_file(video_cfg_path_, text))
        {
            fprintf(stderr, "[RT64] saved %s (menu change)\n", video_cfg_path_.c_str());
        }
    }

    // ---- send_dl ----

    void run_hle_task(const OSTask* task)
    {

        if (s_hle_disabled.load(std::memory_order_relaxed))
        {
            // Retry every 120 tasks: a transient AV burst (scene transitions) recovers on its
            // own, while a genuinely stuck stream just re-trips the streak.
            static int s_retry = 0;

            if ((++s_retry % 120) != 0) return;

            s_hle_disabled.store(false, std::memory_order_relaxed);

            fprintf(stderr, "[hle send_dl] auto-recovery: re-enabling HLE submission\n");
            fflush(stderr);
        }

        app->state->rsp->reset();

        // ROGUESQ_INTERP_RATE=<hz> pins the game's logical rate, bypassing RT64's VI-factor detection
        // (setRefreshRate -> extended.refreshRate wins over logicalRateFromFactors). "auto"/"strict"
        // are handled in logicalRateFromFactors; only a numeric value forces a fixed rate here.
        static const int s_rate = [] {

            const char* e = env_str("ROGUESQ_INTERP_RATE");

            if (!e || !e[0])
            {
                return 0;
            }

            int v = atoi(e);

            return (v >= 10 && v <= 60) ? v : 0;
        }();

        if (s_rate) app->state->setRefreshRate((uint16_t)s_rate);

        app->interpreter->loadUCodeGBI(task->t.ucode & 0x3FFFFFF, task->t.ucode_data & 0x3FFFFFF, true);

#ifdef _WIN32

        static std::atomic<int> s_seh_streak{0};

        __try {
            process_hle_task(task);
            s_seh_streak.store(0, std::memory_order_relaxed);
        }
        __except (hle_seh_filter(GetExceptionInformation()))
        {
            // Threshold sits well above the normal cinematic->menu AV burst; the state
            // cleanup below makes consecutive AVs no worse than isolated ones.
            constexpr int kDisableStreak = 90;
            int streak = s_seh_streak.fetch_add(1, std::memory_order_relaxed) + 1;

            fprintf(stderr, "[hle send_dl] SEH streak=%d in processDisplayLists ucode=0x%08X data=0x%08X dl=0x%08X%s\n",
                    streak, (unsigned)task->t.ucode, (unsigned)task->t.ucode_data, (unsigned)task->t.data_ptr,
                    streak >= kDisableStreak ? " -- HLE submission DISABLED" : "");
            fflush(stderr);

            if (streak >= kDisableStreak) s_hle_disabled.store(true, std::memory_order_relaxed);

            if (app->state)
            {
                // The __try body may have faulted before restoring the snapshot pointer.
                app->state->RDRAM = app->core.RDRAM;
                app->state->writeBackRDRAM = nullptr;
                app->state->dlCpuProfiler.startedTimestamp = RT64::Timestamp{};

                // checkRDRAM on the next task asserts these are empty.
                app->state->drawFbOperations.clear();
                app->state->drawFbDiscards.clear();
                app->state->differentFbs.clear();
                app->state->rdramCheckPending = false;
            }
        }

#else
        process_hle_task(task);
#endif
    }

    void process_hle_task(const OSTask* task)
    {

        const int wq_pre = diag().workload_cursor(), pq_pre = diag().present_cursor();

        // Parse from the task-start RDRAM snapshot (events.cpp) when one exists; RT64 writes
        // back to live RDRAM.
        uint8_t* const parseMem = g_rs64_parse_rdram ? g_rs64_parse_rdram : app->core.RDRAM;

        rs64_neutralize_matpool_cimg(parseMem, (uint32_t)task->t.data_ptr & 0x3FFFFFF);

        const auto pdl0 = std::chrono::high_resolution_clock::now();

        app->state->RDRAM = parseMem;
        app->state->writeBackRDRAM = (parseMem != app->core.RDRAM) ? app->core.RDRAM : nullptr;
        app->emulatorConfig.framebuffer.writeBack = rs64::video::framebuffer_writeback();

        // ROGUESQ_FB_COPY_GPU=0: textures read from a known framebuffer come from RDRAM instead of RT64's GPU render-target copy (A/B for fb-as-texture alignment).
        static const bool s_fb_copy_gpu = env_on("ROGUESQ_FB_COPY_GPU", true);

        app->emulatorConfig.framebuffer.copyWithGPU = s_fb_copy_gpu;
        app->processDisplayLists(parseMem, task->t.data_ptr & 0x3FFFFFF, 0, /*isHLE*/ true);
        app->state->RDRAM = app->core.RDRAM;
        app->state->writeBackRDRAM = nullptr;

        g_rs64_pdl_us = (long long)std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::high_resolution_clock::now() - pdl0).count();
        g_rs64_pdl_us_total += g_rs64_pdl_us;
        g_rs64_pdl_task_total += 1;

        rs64_sanitize_fb_registry();

        static int s_n = 0;
        int n = ++s_n;

        if (recomp::dbg::log_heartbeat() && (n <= 8 || (n & 63) == 0) && app->workloadQueue)
        {
            auto& q = *app->workloadQueue;
            const size_t wc = q.writeCursor;
            const size_t prev = (wc + q.workloads.size() - 1) % q.workloads.size();

            fprintf(stderr, "[hle send_dl #%d post] wq=%d->%d pq=%d->%d nextFbPairs=%u prevFbPairs=%u\n",
                    n, wq_pre, diag().workload_cursor(), pq_pre, diag().present_cursor(),
                    (unsigned)q.workloads[wc].fbPairCount, (unsigned)q.workloads[prev].fbPairCount);
            fflush(stderr);
        }

        // Flush uncommitted work after each task: F5's mid-DL fullSync leaves the trailing
        // workload accumulating fbPairs unbounded. ROGUESQ_HLE_AUTO_FULLSYNC=0 disables.
        static const bool s_auto_fullsync = env_on("ROGUESQ_HLE_AUTO_FULLSYNC", true);

        if (s_auto_fullsync && app->state)
        {
            auto& wl = app->state->ext.workloadQueue->workloads[app->state->ext.workloadQueue->writeCursor];

            if (wl.fbPairCount > wl.fbPairSubmitted || app->state->drawCall.triangleCount > 0)
            {
                app->state->dlCpuProfiler.start();
                app->state->fullSync();
                app->state->dlCpuProfiler.end();
            }
        }
    }

    // ---- update_screen ----

    // Present-side VI register overrides. The menu fix is the load-bearing one; the FORCE_*
    // switches are A/B levers for it.
    void apply_vi_overrides()
    {

        ultramodern::renderer::ViRegs* vi = ultramodern::renderer::get_vi_regs();

        if (!vi) return;

        auto set_origin = [&](uint32_t base) { vi->VI_ORIGIN_REG = (base & ~0xFFFu) | (vi->VI_ORIGIN_REG & 0xFFFu); };

        // swapBufferWithViMode blanks mode changes with vStart == vEnd; RT64's visible() ignores vRegion, so zero hStart instead.
        static const bool s_viblank = !env_on("ROGUESQ_NO_VI_BLANK_MODE");

        if (s_viblank && rs64transition::isBlankVStart(vi->VI_V_START_REG)) {
            vi->VI_H_START_REG = 0;

            return;
        }

        // ROGUESQ_FORCE_SWAP_FB=1: scan out the game's last osViSwapBuffer target (physical).
        static const bool s_force_swap = env_on("ROGUESQ_FORCE_SWAP_FB");

        if (s_force_swap && g_last_swap_fb) set_origin(g_last_swap_fb & 0x03FFFFFFu);

        // ROGUESQ_FORCE_VI_ADDR=<phys> / ROGUESQ_FORCE_VI_WIDTH=<n>: pin scanout origin / width.
        static const uint32_t s_force_vi = env_u32("ROGUESQ_FORCE_VI_ADDR");
        static const uint32_t s_force_viw = env_u32("ROGUESQ_FORCE_VI_WIDTH");

        if (s_force_vi) set_origin(s_force_vi);
        if (s_force_viw) vi->VI_WIDTH_REG = s_force_viw;
        if (s_force_vi || s_force_viw) return;

        // Menu present fix: the menu composes into a 512-wide color image while VI_WIDTH_REG
        // stays on the cinematic mode (640/1024), so RT64 cannot match origin+width and shows
        // black. Present the GBI's most-drawn buffer at its published width whenever that width
        // differs from VI's. The GBI publishes both from the gfx thread, so this never walks
        // RT64's live fb map. ROGUESQ_NO_MENU_PRESENT_FIX=1 disables.
        static const bool s_menufix = !env_on("ROGUESQ_NO_MENU_PRESENT_FIX");

        if (!s_menufix || !g_most_drawn_fb) return;

        // Hold the redirect while a mode-change clear is pending or gated, at most 30 VIs: the redirect may be what lets this screen present at all.
        static int s_heldVis = 0;
        const bool held = g_rs64_cpu_cleared_fb.load(std::memory_order_acquire) != 0 || g_rs64_transition_gate_fb.load(std::memory_order_acquire) != 0;

        s_heldVis = held ? (s_heldVis + 1) : 0;

        if (held && s_heldVis <= 30) return;

        const uint32_t w = g_most_drawn_fb_width;

        if (w < 16 || w > 1024 || w == vi->VI_WIDTH_REG) return;

        // Only redirect to a buffer that is still being drawn. The mission text crawl draws
        // only triangles into a 640-wide buffer, so the texrect-based most-drawn value stays
        // on the 512-wide hangar buffer and would black out the crawl. ROGUESQ_MENU_FIX_STALE_MS.
        static const uint64_t s_stale_ms = [](){

            const uint32_t v = env_u32("ROGUESQ_MENU_FIX_STALE_MS");

            return v ? v : 250u;
        }();

        const uint64_t now_ms = (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();

        if (now_ms - (uint64_t)g_most_drawn_fb_ms > s_stale_ms) return;

        static const bool s_log = env_on("ROGUESQ_LOG_MENU_FIX");
        static int s_logged = 0;

        if (s_log && s_logged++ < 200)
        {
            fprintf(stderr, "[menu-fix FIRED] drawn=0x%08X w=%u (was VIw=%u VIorg=0x%08X) "
                    "xscale=0x%X yscale=0x%X hstart=0x%X vstart=0x%X vsync=0x%X status=0x%X\n",
                    (unsigned)g_most_drawn_fb, w, vi->VI_WIDTH_REG, vi->VI_ORIGIN_REG,
                    vi->VI_X_SCALE_REG, vi->VI_Y_SCALE_REG, vi->VI_H_START_REG,
                    vi->VI_V_START_REG, vi->VI_V_SYNC_REG, vi->VI_STATUS_REG);
            fflush(stderr);
        }

        set_origin(g_most_drawn_fb & 0x03FFFFFFu);
        vi->VI_WIDTH_REG = w;

        // The menu buffer is a 512x448 full frame but VI is still in interlaced mode, so RT64's
        // fbSize() yields one field (224). Halving Y scale doubles it back to the full height.
        // ROGUESQ_NO_MENU_VSCALE_FIX=1 disables.
        static const bool s_vfix = !env_on("ROGUESQ_NO_MENU_VSCALE_FIX");

        if (s_vfix && vi->VI_Y_SCALE_REG == 0x400) vi->VI_Y_SCALE_REG = 0x800;
    }

    // ROGUESQ_BOOT_TARGET=menu | demo:N | level:<id>[,craft]. menu/demo fast-forward the intro
    // and press START (the game's own title skip) once the cinematic overlay is up, stopping when
    // the menu overlay is resident. level:<id> launches from the game thread (rs64_boot_target_level
    // in upstream_compat.cpp), so it gets the fast-forward only.
    // ROGUESQ_CINE_FASTFWD=N adds N per present to the submitted-frame counter the cinematic times from (0x8011A890) until
    // the cutscene's end frame, so the timeline completes through the game's own logic.
    // ROGUESQ_FORCE_DEMO=<n> pins the attract demoId
    // (0x80130B54) and its cycle byte so that demo loops. 0=Tatooine 1=JadeMoon 2=KileII
    // 3=Taloraan 4=Fest 5=TrenchRun.
    void drive_boot_target()
    {

        enum { BOOT_OFF = -1, BOOT_MENU, BOOT_DEMO, BOOT_LEVEL };

        static const int s_mode = [](){

            const char* v = env_str("ROGUESQ_BOOT_TARGET");

            if (!v) return (int)BOOT_OFF;
            if (!std::strncmp(v, "menu", 4))  return (int)BOOT_MENU;
            if (!std::strncmp(v, "demo", 4))  return (int)BOOT_DEMO;
            if (!std::strncmp(v, "level", 5) || !std::strncmp(v, "abort", 5)) return (int)BOOT_LEVEL;

            return (int)BOOT_OFF;
        }();

        static const int s_demo_arg = [](){

            const char* v = env_str("ROGUESQ_BOOT_TARGET");
            const char* c = v ? std::strchr(v, ':') : nullptr;
            int n = (c && c[1]) ? std::atoi(c + 1) : 0;

            return (n >= 0 && n <= 5) ? n : 0;
        }();

        static const int s_ffwd = env_int("ROGUESQ_CINE_FASTFWD", (s_mode != BOOT_OFF) ? 400 : 0);

        static const int s_force_demo = [](){

            if (env_str("ROGUESQ_FORCE_DEMO")) return env_int("ROGUESQ_FORCE_DEMO");

            return (s_mode == BOOT_DEMO) ? s_demo_arg : -1;
        }();

        if (!app->core.RDRAM) return;

        if (s_ffwd > 0) {
            const uint32_t cut = diag().rd32(0x0B1904);

            if (cut >= 0x80000000u && cut < 0x80800000u)
            {
                const uint32_t gate = diag().rd32(0x0B0B28);
                const uint32_t end_frame = diag().rd32((cut - 0x80000000u) + 0x44);

                if (end_frame > 0x10 && end_frame < 0x100000u && gate < (end_frame - 0xA))
                {
                    diag().wr32(0x11A890, diag().rd32(0x11A890) + (uint32_t)s_ffwd);

                    static int s_log = 0;

                    if ((s_log++ & 127) == 0)
                    {
                        fprintf(stderr, "[cine-ffwd] +%d/present gateCtr=%u/%u cutscene=0x%08X\n", s_ffwd, gate, end_frame, cut);
                        fflush(stderr);
                    }
                }
            }
        }

        if (s_mode != BOOT_OFF)
        {
            static bool s_seen_cine = false, s_skip_done = false;

            // Past frame 95 the boot intro takes START only once the pilot has seen it (isUnlockBitSet(0), bit 0 of 0x8013A663); a fresh pilot gets the bit while it plays.
            constexpr uint32_t kSeenBits = 0x13A663u;
            static bool s_unset_seen = false;

            if (g_active_overlay == 2 && !s_seen_cine && !s_skip_done)
            {
                s_unset_seen = (diag().rd8(kSeenBits) & 1u) == 0;
                diag().wr8(kSeenBits, diag().rd8(kSeenBits) | 1u);
            }

            if (g_active_overlay == 2) s_seen_cine = true;

            if (!s_skip_done && s_seen_cine && g_active_overlay == 1)
            {
                s_skip_done = true;
                g_boot_pulse_start = 0;

                if (s_unset_seen) diag().wr8(kSeenBits, diag().rd8(kSeenBits) & ~1u);

                fprintf(stderr, "[boot-skip] menu handoff reached; START pulse off\n");
                fflush(stderr);
            }

            // All nav targets reach the front-end menu; pulse START through the intro handoff.
            // (demo-immediate is blocked by the custom menu displacing the attract idle path.)
            g_boot_pulse_start = (s_skip_done || g_active_overlay != 2 || rs64::sound_test::active()) ? 0 : 1;
        }

        if (s_force_demo >= 0 && s_force_demo <= 5) {
            diag().wr8(0x130B54, (uint8_t)s_force_demo);
            diag().wr8(0x130B55, 0);
        }
    }

    // The game-state classifier every present, then the ROGUESQ_LOG_GAMESTATE trace.
    void poll_gamestate()
    {

        if (!app->core.RDRAM) return;

        // Every present: the nav sequencer needs fresh state to catch fast menu screens.
        rs64_state_poll((const uint8_t*)app->core.RDRAM);
        rs64::discord::poll((const uint8_t*)app->core.RDRAM);
        log_mission_frame_times(app.get());

        diag().log_gamestate();

        // ROGUESQ_LOG_GPU_MEM=1: the GPU allocator's per-heap use on every game-state change, to tell level loads from leftovers, and 30 presents after an MSAA change, once its targets are rebuilt.
        static const bool s_gpu_mem = env_on("ROGUESQ_LOG_GPU_MEM");
        static std::string s_gpu_mem_state;
        static uint32_t s_gpu_mem_msaa = 0;
        static int s_gpu_mem_msaa_wait = -1;
        const char* st = rs64_state_current_id();
        const uint32_t msaa = app->userConfig.msaaSampleCount();

        if (s_gpu_mem && s_gpu_mem_msaa != 0 && msaa != s_gpu_mem_msaa) s_gpu_mem_msaa_wait = 30;

        s_gpu_mem_msaa = msaa;

        if (s_gpu_mem && app->device && (s_gpu_mem_state != st || s_gpu_mem_msaa_wait == 0))
        {
            s_gpu_mem_state = st;
            fprintf(stderr, "[gpu-mem] state=%s msaa=%ux %s\n", st, msaa, app->device->memoryStats().c_str());
            fflush(stderr);
        }

        if (s_gpu_mem_msaa_wait >= 0) --s_gpu_mem_msaa_wait;
    }
};

std::unique_ptr<ultramodern::renderer::RendererContext>
create_render_context(uint8_t* rdram, ultramodern::renderer::WindowHandle window, bool developer_mode)
{

#if defined(__EMSCRIPTEN__)

    // RT64 specializes its raster shaders before handing them over, so constants left here are a bug.
    plume::webgpuSetShaderConverter([](const std::vector<uint32_t>& spirv, const plume::RenderSpecConstant*, uint32_t specConstantsCount, std::string& wgsl, std::string& error) {

        if (specConstantsCount > 0)
        {
            error = "the browser build can't convert unspecialized shaders";
            return false;
        }

        rs64::wgsl::ConvertResult result = rs64::wgsl::convert_here(spirv);

        wgsl = std::move(result.wgsl);
        error = std::move(result.error);
        return result.ok;
    });

#endif

    return std::make_unique<RT64Context>(rdram, window, developer_mode);
}
} // namespace recomp

// Erases framebuffers RT64 registered outside [0x400000, 0x800000): real ones all live in
// [0x4B7800, 0x800000), anything else is garbage CIMG the pre-parse walker missed and would
// let writeback scribble over the heap. Runs before any workload consumes the entry.
extern "C" void rs64_sanitize_fb_registry(void) {

    if (!(rs64_fb_guards_mask() & 4)) return;

    RT64::Application* app = g_rt64_app.load();

    if (!app || !app->state) return;

    static int s_logs = 0;

#ifdef _WIN32
    __try {
#endif

        auto& fbs = app->state->framebufferManager.framebuffers;

        for (auto it = fbs.begin(); it != fbs.end(); ) {
            uint32_t raw_start = it->second.addressStart;
            bool is_low  = raw_start < 0x400000u;
            bool is_high = raw_start >= 0x800000u;

            if (is_low || is_high) {
                uint32_t key       = it->first;
                uint32_t start_n64 = raw_start | 0x80000000u;
                uint32_t end_n64   = it->second.addressEnd | 0x80000000u;
                uint32_t w         = it->second.width;
                uint32_t h         = it->second.height;

                if (s_logs++ < 16) {
                    fprintf(stderr, "[fb-sanitize] erasing garbage fb key=0x%08X "
                            "start=0x%08X end=0x%08X w=%u h=%u (%s)\n",
                            key, start_n64, end_n64, w, h,
                            is_low ? "below 0x400000" : "above 0x800000");
                    fflush(stderr);
                }

                it = fbs.erase(it);
            } else {
                ++it;
            }
        }

#ifdef _WIN32
    } __except(EXCEPTION_EXECUTE_HANDLER) {
        fprintf(stderr, "[fb-sanitize] EXCEPTION during sweep\n");
        fflush(stderr);
    }

#endif
}
