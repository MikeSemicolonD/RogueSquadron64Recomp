// Host entry points for the [[patches.hook]] entries in rogue_squadron.toml. Hook code is
// generated MIPS C with no host headers, so anything it needs from the host is extern "C" here.

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <unordered_map>
#include <cstring>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <thread>
#include <string>
#include <vector>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <timeapi.h>
#pragma comment(lib, "winmm.lib")
#endif

#include "librecomp/game.hpp"
#include "ultramodern/ultramodern.hpp"
#include "recomp.h"
#include "rs64_toml_hooks.h"
#include "video/video_config.h"
#include "util/debug_logs.h"
#include "game/hook_helpers.h"      // declares the exports defined below (g_vi_tick, rs64_cine_iter_get, …)
#include "main/renderdoc_capture.h"
#include "game/upstream_compat.h"   // rs64_fb_guards_mask
#include "game/game_state.h"
#include "game/game_rate.h"
#include "game/hud_draw.h"
#include "game/hud_layout.h"
#include "game/nav_sequencer.h"
#include "host_api/host_api.h"
#include "input/touch_menu.h"
#include "lockstep/lockstep_core.h"
#include "game/mod_content/asset_overrides.h"
#include "game/mod_content/level_environment.h"
#include "game/lang/lang.h"
#include "util/mips_call.h"
#include "util/rdram_words.h"
#include "util/host_ram_map.h"
#include "hle/rt64_rs64_host.h"
#include "hle/rt64_rs64_hud.h"
#include "hle/rt64_rs64_transition.h"

using recomp::dbg::env_str;
using recomp::dbg::env_on;
using recomp::dbg::env_int;
using namespace rs64::mips;

// Diagnostic-only helper bodies (DL dumps, medal-probe, hook log sink) compile
// to no-op stubs in Release so the symbols still link for the recomp's calls.
#ifdef NDEBUG
#define RS64_DIAG 0
#else
#define RS64_DIAG 1
#endif

// ---- Draw distance ----

static float env_mult(const char* name, float def) {

    const char* v = env_str(name);
    const float m = v ? float(std::atof(v)) : def;

    return (m >= 0.25f && m <= 8.0f) ? m : def;
}

// Draw distance multiplier for the camera far plane and object culls: the in-game DRAW DISTANCE setting (roguesq_video.json), live; ROGUESQ_DRAW_DIST overrides.
// Capped while the game draws its own terrain, whose grid breaks up further out.
static float draw_dist_setting() {

    static const float s_env = env_mult("ROGUESQ_DRAW_DIST", 0.0f);
    const float d = (s_env > 0.0f) ? s_env : rs64::video::draw_distance();

    return (rs64_static_terrain_mode() == 1) ? d : std::min(d, rs64::video::kLegacyTerrainDrawDistanceMax);
}

extern "C" float rs64_draw_dist_setting(void) {
    return draw_dist_setting();
}

static float terrain_dist_setting() {

    static const float s_env = env_mult("ROGUESQ_TERRAIN_DIST", 0.0f);

    return std::min((s_env > 0.0f) ? s_env : draw_dist_setting(), 2.5f);
}

extern "C" int rs64_crawl_playing(void);

// Cutscenes, mission camera sequences and the opening crawl keep the game's own view distance and fog per shot unless the player opts out (keepCutsceneDrawDistance;
// ROGUESQ_CINE_DRAW_DIST=0/1 overrides).
static bool game_owns_view_setting()
{

    static const int s_env = env_int("ROGUESQ_CINE_DRAW_DIST", -1);

    return (s_env >= 0) ? (s_env != 0) : rs64::video::keep_cutscene_draw_distance();
}

// Skip Intro: on for a boot target past the intro, or with the player's setting; ROGUESQ_SKIP_INTRO=0/1 overrides. Never under a cutscene: target, which plays through the boot intro call.
extern "C" int rs64_skip_intro(void)
{

    static const std::string s_target = [] {

        const char* target = env_str("ROGUESQ_BOOT_TARGET");

        return std::string(target ? target : "");
    }();

    static const int s_env = env_int("ROGUESQ_SKIP_INTRO", -1);

    if (s_target.rfind("cutscene:", 0) == 0) return 0;
    if (s_env >= 0) return s_env != 0;

    return (!s_target.empty() && s_target.rfind("demo:", 0) != 0) || rs64::video::skip_intro();
}

// The co-op client sets the flag "skip_any_cutscene" so it can follow the host's skip of a scene it has not seen.
extern "C" int rs64_skip_any_cutscene(void) {
    return rs64::video::skip_any_cutscene() || rs64::host::flag("skip_any_cutscene") != 0;
}

// Skip Any Cutscene in a mission camera sequence: an A, B or START press ends the sequence. Flag "mission_camera" is set while one runs and its skip is counted with the cutscene skips, so the co-op host's skip reaches the client as the cutscene ones do.
static bool s_mission_camera_skipping = false;
static bool s_mission_camera_ticked = false;
static bool s_mission_camera_skip_held = true;
static bool s_mission_camera_running = false;
static float s_mission_camera_seconds = 0.0f;

// Once a mission frame, where the pads are read: a frame with no camera tick since the last ends the sequence.
extern "C" void rs64_mission_camera_skip_frame(uint16_t held_buttons)
{

    // A, B (fire) or START, as the cutscene skip takes.
    const bool held = (held_buttons & 0xD000) != 0;
    const bool pressed = held && !s_mission_camera_skip_held;

    s_mission_camera_skip_held = held;

    if (!s_mission_camera_ticked)
    {
        if (s_mission_camera_running)
        {
            rs64::host::set_flag("mission_camera", 0);
        }

        s_mission_camera_skipping = false;
        s_mission_camera_running = false;
        return;
    }

    s_mission_camera_ticked = false;

    if (!s_mission_camera_running)
    {
        s_mission_camera_running = true;
        s_mission_camera_seconds = 0.0f;
        rs64::host::set_flag("mission_camera", 1);

        fprintf(stderr, "[cutscene] mission camera sequence started (recording frame %u)\n", rs64_ls_mission_frame());
    }

    s_mission_camera_seconds += rs64_rate_scale() / 30.0f;

    // Presses in the first second are a player still flying (A boosts) as the sequence cut in, not a skip.
    constexpr float kSkipDelaySeconds = 1.0f;

    if (pressed && s_mission_camera_seconds >= kSkipDelaySeconds && !s_mission_camera_skipping && rs64_skip_any_cutscene())
    {
        s_mission_camera_skipping = true;
        rs64_state_count_cutscene_skip();

        fprintf(stderr, "[cutscene] mission camera sequence skipped (recording frame %u)\n", rs64_ls_mission_frame());
    }
}

// A camera item counts its hold down only while it drives the view, so a tick marks a running sequence.
extern "C" int rs64_mission_camera_tick(void)
{

    s_mission_camera_ticked = true;

    return s_mission_camera_skipping ? 1 : 0;
}

static float s_level_fog_frac = 0.9f;

extern "C" void rs64_level_fog_frac(float frac) {
    s_level_fog_frac = frac;
}

static std::atomic<int> s_level_fog_reach{(int)rs64env::FogReach::Auto};

extern "C" void rs64_level_fog_reach(int reach) {
    s_level_fog_reach = reach;
}

static bool game_owns_view() {
    return game_owns_view_setting() && (rs64_state_in_cinematic() || rs64_crawl_playing() || s_mission_camera_running);
}

extern "C" float rs64_draw_dist(void)
{
    return rs64::video::effective_draw_distance(draw_dist_setting(), game_owns_view());
}

// Terrain renderer for RT64: 1 = the whole-map pass draws the HMP map and drops the game's terrain records (default), 0 = the game's own terrain ("legacyTerrain"),
// 2 = each record draws its cell from the map (validation). ROGUESQ_F5_STATIC_TERRAIN overrides.
extern "C" int rs64_static_terrain_mode(void)
{

    static const int s_env = env_int("ROGUESQ_F5_STATIC_TERRAIN", -1);

    if (s_env >= 0) return s_env;

    return rs64::video::legacy_terrain() ? 0 : 1;
}

extern "C" int rs64_terrain_tessellation(void)
{

    static const int s_env = env_int("ROGUESQ_F5_STATIC_TERRAIN_SUB", 0);

    if (s_env > 0) return std::min(s_env, rs64::video::kTerrainTessellationMax);

    return rs64::video::terrain_tessellation();
}

extern "C" int rs64_demo_interpolating(void)
{
    return rs64::video::demo_interpolating() ? 1 : 0;
}

// The map pass drops land past the fog end, where the game draws no terrain and its sky sits below the map's horizon.
extern "C" int rs64_terrain_fog_clip(void) {
    return 1;
}

static bool terrain_pass_on() {
    return rs64_static_terrain_mode() == 1;
}

// Terrain grid reach, following the draw distance unless ROGUESQ_TERRAIN_DIST overrides. Capped at 2.5 (128-cell grid); stock reach while the
// terrain pass draws the map, since the grid's records are dropped.
extern "C" float rs64_terrain_dist(void)
{

    if (terrain_pass_on()) return 1.0f;

    return rs64::video::effective_draw_distance(terrain_dist_setting(), game_owns_view());
}

static std::atomic<uint32_t> s_level_fog_rgb{0};

// The fog colour the game set this frame (setFog bytes 0x8011A873..75), for the draws RT64 fogs itself.
extern "C" void rs64_fog_color_note(uint8_t* rdram) {
    s_level_fog_rgb = (rb(rdram, 0x8011A873u) << 16) | (rb(rdram, 0x8011A874u) << 8) | rb(rdram, 0x8011A875u);
}

extern "C" uint32_t rs64_level_fog_rgb(void) {
    return s_level_fog_rgb;
}

static float fog_reach() {
    return terrain_pass_on() ? rs64_draw_dist() : rs64_terrain_dist();
}

// A level whose fog starts early (Nonnah, 0.3 of the far plane), or one set to it, keeps its stock fog past the stock view and thins it out to the draw distance instead.
static bool fog_tail_on()
{

    const auto reach = (rs64env::FogReach)s_level_fog_reach.load();
    const bool thin = (reach == rs64env::FogReach::Thin) || ((reach == rs64env::FogReach::Auto) && (s_level_fog_frac < 0.85f));

    return thin && (fog_reach() > 1.0f);
}

// Fog start/end multiplier: the terrain reach, or the whole draw distance while the terrain pass draws the map. A level set to Stock holds its fog wall.
extern "C" float rs64_fog_dist(void)
{

    if (((rs64env::FogReach)s_level_fog_reach.load() == rs64env::FogReach::Stock) || fog_tail_on())
    {
        return 1.0f;
    }

    return fog_reach();
}

// The linear fog value at the scaled far plane, where the fog tail reaches full (0 = stock fog). Fog is linear in 1/depth from start f*e to end e.
extern "C" float rs64_fog_tail_end(void)
{

    if (!fog_tail_on()) return 0.0f;

    const float f = s_level_fog_frac;

    return (1.0f / f - 1.0f / fog_reach()) / (1.0f / f - 1.0f);
}

// The game's text slot for the language setting: a built-in's own slot, 0 (English fallback) for a mod language, -1 when unset.
extern "C" int rs64_language(void)
{

    const std::string code = rs64::video::language();

    if (code.empty()) return -1;

    return rs64::lang::active() ? 0 : rs64::lang::builtin_slot(code);
}

extern "C" void rs64_set_language(int lang)
{

    const std::vector<std::string> codes = rs64::lang::codes();

    if (lang < 0 || lang >= (int)codes.size()) return;

    rs64::video::set_language(codes[lang]);

    fprintf(stderr, "[lang] language %d chosen in the menu\n", lang);
}

// ROGUESQ_LOG_FOG=1: recording frame, level, far-range base D and its bounds, fog start/end/color the game set, cutscene flag and our multipliers, on change.
extern "C" void rs64_fog_probe(uint8_t* rdram)
{

    static const bool s_on = env_on("ROGUESQ_LOG_FOG");

    if (!s_on) return;

    const uint32_t level = rw(rdram, 0x80130B70u);
    const uint32_t rgb = (rb(rdram, 0x8011A873u) << 16) | (rb(rdram, 0x8011A874u) << 8) | rb(rdram, 0x8011A875u);
    const int cine = rs64_state_in_cinematic() || s_mission_camera_running;
    const float cur[6] = { rf(rdram, 0x8009DEACu), rf(rdram, 0x80130C54u), rf(rdram, 0x80130C58u), rf(rdram, 0x8011A878u), rf(rdram, 0x8011A87Cu), rs64_draw_dist() * 1000.0f + rs64_terrain_dist() };
    static float s_last[6] = {};
    static uint32_t s_level = ~0u, s_rgb = ~0u;
    static int s_cine = -1;

    if (level == s_level && rgb == s_rgb && cine == s_cine && std::memcmp(cur, s_last, sizeof(cur)) == 0) return;

    std::memcpy(s_last, cur, sizeof(cur));
    s_level = level;
    s_rgb = rgb;
    s_cine = cine;

    fprintf(stderr, "[fog] frame=%u level=%u D=%.3f range=%.2f..%.2f fog=%.1f..%.1f rgb=%06X cine=%d dd=%.2f td=%.2f\n",
            rs64_ls_mission_frame(), level, cur[0], cur[1], cur[2], cur[3], cur[4], rgb, cine, rs64_draw_dist(), rs64_terrain_dist());
    fflush(stderr);
}

// Level terrain cell budget scale, evaluated at each level load: ROGUESQ_TGRID_BUDGET_MULT (1-2), default 2 when terrain distance is 2x or more.
// Stock under the terrain pass, whose grid keeps the stock reach: a bigger budget moves the game's heap allocations and so the game state.
// 3x exhausts the game heap and the level load stalls; N is also capped at 6553 (u16 vertex-block indices up to 10N-4).
// Set around setupCutsceneLevel's loadLevelAssets call (the classifier may not report "cinematic" yet at load); cutscene levels keep the stock budget while cutscenes keep their own view, doubled on legacy terrain, whose full frame (no TV overscan, wider in widescreen) runs the stock mesh pool dry.
static bool s_cutscene_level_load = false;
extern "C" void rs64_cutscene_level_load(int on) {
    s_cutscene_level_load = on != 0;
}

extern "C" uint32_t rs64_tgrid_budget(uint32_t original)
{

    static const int s_env = env_int("ROGUESQ_TGRID_BUDGET_MULT", 0);
    const bool cutscene_level = s_cutscene_level_load && game_owns_view_setting();
    const uint32_t s_mult = cutscene_level ? (terrain_pass_on() ? 1u : 2u) : (uint32_t)std::clamp(s_env > 0 ? s_env : ((!terrain_pass_on() && terrain_dist_setting() >= 2.0f) ? 2 : 1), 1, 2);
    const uint32_t n = original * s_mult;
    static const bool s_log = env_on("ROGUESQ_LOG_TERRAIN_GRID");

    if (s_log) { fprintf(stderr, "[tgrid] level-load budget %u x%u%s\n", original, s_mult, cutscene_level ? " (cutscene level)" : ""); fflush(stderr); }

    return n > 0x1999u ? 0x1999u : n;
}

// Peak terrain cells streamed in one grid build and how often the level budget stopped the stream.
static uint32_t s_tgrid_cells_peak = 0, s_tgrid_budget_hits = 0;
extern "C" void rs64_tgrid_budget_probe(uint32_t cells, uint32_t budget) {

    s_tgrid_cells_peak = std::max(s_tgrid_cells_peak, cells);

    if (cells >= budget) s_tgrid_budget_hits++;
}

// ROGUESQ_LOG_TERRAIN_GRID=1: terrain view bounding box and cell budget, every 60 grid builds.
extern "C" void rs64_terrain_grid_log(int32_t minX, int32_t width, int32_t minZ, int32_t height, uint32_t budget, uint32_t mapW, uint32_t mapH)
{

    static const bool s_on = env_on("ROGUESQ_LOG_TERRAIN_GRID");

    if (!s_on) return;

    static int s_n = 0;
    static int32_t s_max = 0;
    s_max = std::max(s_max, std::max(width, height));

    if ((++s_n % 60) != 0) return;

    fprintf(stderr, "[tgrid] box=%dx%d at (%d,%d) map=%ux%u budget=%u maxDim=%d cellsPeak=%u budgetHits=%u\n", width, height, minX, minZ, mapW, mapH, budget, s_max, s_tgrid_cells_peak, s_tgrid_budget_hits);
    fflush(stderr);
}

// Terrain grid tables relocated into host-only RDRAM above the game's 8 MB, sized for the 128-stride patches (not optional).
static constexpr uint32_t RS64_TGRID_BASE = RS64_HR_TGRID;
extern "C" uint32_t rs64_tgrid_base(uint32_t original) {

    switch (original) {
    case 0x80130C70u: return RS64_TGRID_BASE;
    case 0x80130D10u: return RS64_TGRID_BASE + 0x100u;
    case 0x80130DB0u: return RS64_TGRID_BASE + 0x1000u;
    case 0x80131DB0u: return RS64_TGRID_BASE + 0x5000u;
    case 0x80132DC0u: return RS64_TGRID_BASE + 0x10000u;
    default:          return original;
    }
}

// Zeroes the relocated terrain grid tables at level load, as a fresh level would find the originals.
extern "C" void rs64_tgrid_clear(uint8_t* rdram) {
    std::memset(rdram + (RS64_TGRID_BASE - 0x80000000u), 0, RS64_HR_TGRID_END - RS64_HR_TGRID);
}

// VR: a spin-out sets up the crash camera (spawnRandomizedEffectBurst: holds the current camera pose, looks at the craft) instead of a random orbit
// or the cockpit spinning with the craft. a0 of the hooked function ($s4) is the player.
extern "C" void rs64_vr_death_camera(uint8_t* rdram, recomp_context* ctx)
{

    constexpr uint32_t kCrashCamera = 0x800514A0u;

    if (!rs64_vr_active())
    {
        return;
    }

    mips_call(rdram, ctx, kCrashCamera, { (uint32_t)ctx->r20 });
}

// STARTING VIEW: $s0 is the player + 4, its view index at +0x1C8. Demos, recordings and replays keep the game's view, VR its own cockpit handling,
// and the AT-ST level (0x14) has its own view set.
extern "C" void rs64_start_view(uint8_t* rdram, recomp_context* ctx)
{

    constexpr uint32_t kCurrentLevel = 0x80130B70u;
    constexpr uint32_t kAtStLevel = 0x14u;

    const int view = rs64::video::start_view();

    if (view == rs64::video::kStandardView || rs64_vr_active() || rs64_ls_any_session() || rs64::ls::demo_active(rdram) || rw(rdram, kCurrentLevel) == kAtStLevel)
    {
        return;
    }

    ww(rdram, (uint32_t)ctx->r16 + 0x1C8u, (uint32_t)view);
}

// AUTO BANK off: the stick turn adds no roll. Demos, recordings and replays keep the game's turn so their input plays back the same.
extern "C" int rs64_auto_bank_off(uint8_t* rdram)
{

    return !rs64::video::auto_bank() && !rs64_ls_any_session() && !rs64::ls::demo_active(rdram);
}

// VR: the head can look anywhere, so the forward view trapezoid becomes a square around the camera cell (cx, cz) reaching as far as the trapezoid did.
// One corner order always: a thin trapezoid's winding flips (Mos Eisley's intro), and a square copying it reversed binned no cells, so no terrain.
static void vr_terrain_square(uint8_t* rdram, float cx, float cz)
{

    float reach = 0.0f;

    for (uint32_t i = 0; i < 4; i++) {
        const uint32_t p = 0x80130C10u + (i + 1) * 0xCu;

        reach = std::max(reach, std::max(std::fabs(rf(rdram, p) - cx), std::fabs(rf(rdram, p + 8) - cz)));
    }

    const float sx[4] = { -1.0f, 1.0f, 1.0f, -1.0f };
    const float sz[4] = { -1.0f, -1.0f, 1.0f, 1.0f };

    for (uint32_t i = 0; i < 4; i++) {
        const uint32_t p = 0x80130C10u + (i + 1) * 0xCu;

        wf(rdram, p, cx + sx[i] * reach);
        wf(rdram, p + 8, cz + sz[i] * reach);
    }
}

static std::atomic<int64_t> s_cockpit_ms{ -1000 };

static int64_t steady_ms()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// VR: the cockpit view drew this frame (refreshEffectObjectCamerasAndState hook).
extern "C" void rs64_cockpit_mark(void)
{
    s_cockpit_ms.store(steady_ms(), std::memory_order_relaxed);
}

// 1 while the cockpit view is drawing: marked within the last quarter second, so RT64 reading a frame later still sees it.
extern "C" int rs64_vr_cockpit_view(void)
{
    return (steady_ms() - s_cockpit_ms.load(std::memory_order_relaxed)) < 250 ? 1 : 0;
}

// Between binPolygonIntoTerrainGrid and streamTerrainGridCellsByDistance: every binned cell gets the full altitude band (highest 127, lowest -128).
// The bin writes the band the game camera can see; looking up (VR head down, or a climb past the Sullust capacitor), it sits above the ground and streaming dropped the ground below.
extern "C" void rs64_terrain_full_band(uint8_t* rdram)
{

    constexpr uint32_t kCells = 128u * 128u;
    constexpr int8_t kUncovered = -128;

    int8_t* top =reinterpret_cast<int8_t*>(rdram + (rs64_tgrid_base(0x80130DB0u) - 0x80000000u));
    int8_t* bottom = reinterpret_cast<int8_t*>(rdram + (rs64_tgrid_base(0x80131DB0u) - 0x80000000u));

    for (uint32_t i = 0; i < kCells; i++) {
        if ((top[i] == kUncovered) && (bottom[i] == kUncovered)) {
            continue;
        }

        top[i] = 127;
        bottom[i] = kUncovered;
    }
}

// Keeps the terrain view box inside the 128-cell grid (far corners within 62 cells of the camera). ROGUESQ_TGRID_MAP_CLAMP=1 also clamps to the map bounds; off by default, since vanilla draws past the map edge by repeating edge tiles.
extern "C" void rs64_tgrid_clamp_polygon(uint8_t* rdram)
{

    constexpr float R = 62.0f;
    static const bool s_map_clamp = env_on("ROGUESQ_TGRID_MAP_CLAMP", false);
    const float mapW = s_map_clamp ? (float)rh(rdram, 0x80136DF8u) : 0.0f, mapH = s_map_clamp ? (float)rh(rdram, 0x80136DFAu) : 0.0f;
    const float cx = rf(rdram, 0x80130C10u), cz = rf(rdram, 0x80130C18u);

    if (rs64_vr_active())
    {
        vr_terrain_square(rdram, cx, cz);
    }

    for (uint32_t i = 1; i <= 4; i++) {
        const uint32_t p = 0x80130C10u + i * 0xCu;
        float x = std::clamp(rf(rdram, p), cx - R, cx + R);
        float z = std::clamp(rf(rdram, p + 8), cz - R, cz + R);

        if (mapW > 1.0f && mapH > 1.0f) {
            x = std::clamp(x, 0.0f, mapW - 1.0f);
            z = std::clamp(z, 0.0f, mapH - 1.0f);
        }

        wf(rdram, p, x);
        wf(rdram, p + 8, z);
    }
}

// ---- Widescreen HUD placement ----

extern "C" float rs64_aspect_scale(void);

// The results screen and menus (menu overlay) keep numMissionObjectives 0x80130B17 set after the last mission, so the overlay decides too.
// VR places the HUD itself; a shift moves the radar disc by a different amount than its ring there.
static bool flat_mission_hud(const uint8_t* rdram) {
    return g_active_overlay == 0 && rb(rdram, 0x80130B17u) != 0 && !rs64_vr_active();
}

// Native pixels the edge HUD moves outward this frame in a view `width` wide: 0 outside missions, in 4:3 or at placement 0.
static float hud_shift(const uint8_t* rdram, float width)
{

    if (!flat_mission_hud(rdram)) return 0.0f;

    return rs64hud::shiftNative(width, rs64::video::hud_placement(), rs64_aspect_scale());
}

// The element HUD LAYOUT moved for its own draw, and the position and scale to put back.
static constexpr uint32_t kPlacedFields[4] = { 0x18u, 0x1Cu, 0x24u, 0x28u };
static uint32_t s_placed_item = 0;
static uint32_t s_placed_bits[4];

static void hud_place_element(uint8_t* rdram, uint32_t item)
{

    if (!flat_mission_hud(rdram)) return;

    const int group = rs64::hud::group_of(rs64::touch::find_pause_hud(rdram), item);

    if (group < 0) return;

    const rs64::hud::Place place = rs64::video::hud_place(group);

    if (rs64::hud::is_default(place)) return;

    for (int i = 0; i < 4; ++i) {
        s_placed_bits[i] = rw(rdram, item + kPlacedFields[i]);
    }

    s_placed_item = item;
    wf(rdram, item + 0x18u, rs64::hud::placed(rf(rdram, item + 0x18u), rs64::hud::kMiddle[group][0], place.x, place.scale));
    wf(rdram, item + 0x1Cu, rs64::hud::placed(rf(rdram, item + 0x1Cu), rs64::hud::kMiddle[group][1], place.y, place.scale));
    wf(rdram, item + 0x24u, rf(rdram, item + 0x24u) * place.scale);
    wf(rdram, item + 0x28u, rf(rdram, item + 0x28u) * place.scale);
}

// drawSubtitleText 0x80016C08, the exit every path takes: the drawn element gets the game's own position and scale back.
extern "C" void rs64_hud_element_restore(uint8_t* rdram)
{

    if (s_placed_item == 0) return;

    for (int i = 0; i < 4; ++i) {
        ww(rdram, s_placed_item + kPlacedFields[i], s_placed_bits[i]);
    }

    s_placed_item = 0;
}

// drawSubtitleText 0x80015EF8, before the element's first command goes to the display-list pointer it is already called at (0x8011DC58; s3 = element, s1 = view):
// the RT64 HUD marker naming its side goes first. Every element gets one, so a centred element clears the last side.
extern "C" void rs64_hud_mark_element(uint8_t* rdram, recomp_context* ctx)
{


    const float width = (float)(int32_t)rw(rdram, (uint32_t)ctx->r17 + 0x10u);
    const bool shifted = hud_shift(rdram, width) > 0.0f;
    const uint32_t item = (uint32_t)ctx->r19;

    // The side comes from the game's own spot, so an element moved across the screen keeps following the edge it started at.
    rs64hud::Side side = shifted ? rs64hud::classify(item, rf(rdram, item + 0x18u), rw(rdram, item + 0x14u), width) : rs64hud::None;

    // Text stays put, except a mod's line set against a screen side.
    if (const int edge = shifted ? rs64::hud::text_edge(item, width) : 0) side = edge < 0 ? rs64hud::Left : rs64hud::Right;

    hud_place_element(rdram, item);

    // VR needs the marker in every display mode: it is how RT64 knows a texrect is HUD.
    if (!shifted && !rs64_vr_active()) return;

    const uint32_t p = rw(rdram, 0x8011DC58u);

    ww(rdram, p, rs64hud::markerW0(side));
    ww(rdram, p + 4u, 0);
    ww(rdram, 0x8011DC58u, p + 8u);
}

// refreshEffectObjectCamerasAndState 0x80053148: the HUD pass (s1 + 8 = its view, scene root = the radar node) with its camera just reset to identity.
// Moving the radar node by the distance RT64 gives the 2D pieces keeps the disc inside its ring.
static uint32_t s_radar_node = 0;
static uint32_t s_radar_restore = 0;
static uint32_t s_radar_restore_bits[12];

extern "C" void rs64_hud_shift_radar(uint8_t* rdram, recomp_context* ctx)
{


    const uint32_t view = (uint32_t)ctx->r17 + 8u;
    const float width = (float)(int32_t)rw(rdram, view + 0x10u);
    const float height = (float)(int32_t)rw(rdram, view + 0x14u);
    const float shift = hud_shift(rdram, width);
    const uint32_t root = rw(rdram, view);
    const uint32_t div = rw(rdram, 0x8011A838u);

    const rs64::hud::Place place = flat_mission_hud(rdram) ? rs64::video::hud_place(rs64::hud::kRadar) : rs64::hud::Place{};

    if ((shift <= 0.0f && rs64::hud::is_default(place)) || height <= 0.0f || div == 0 || root < 0x80000000u || root >= 0x80800000u) return;

    // setupCameraMatrices' perspective: fovy at view + 0x20, aspect = W/H * [0x8011A844] / [0x8011A838] * [0x8011A840].
    const float aspect = width / height * (float)rw(rdram, 0x8011A844u) / (float)div * rf(rdram, 0x8011A840u);
    const float p00 = 1.0f / (std::tan(rf(rdram, view + 0x20u) * 3.14159265f / 360.0f) * aspect);

    if (!(p00 > 0.0f)) return;

    // The radar node is the pass's root, except while the pause emblem comes in or goes out: the root is then the emblem's scene, which still
    // draws the radar, so the last radar node is moved instead. The node, not the camera, moves, so the emblem stays centred.
    const float halfWidth = width * 0.5f;
    auto side_of = [&](uint32_t node) {

        const float z = rf(rdram, node + 0x48u);

        return z > 0.0f ? rs64hud::classify(node, p00 * rf(rdram, node + 0x40u) / z * halfWidth, 0, width) : rs64hud::None;
    };

    if (side_of(root) != rs64hud::None) s_radar_node = root;

    const rs64hud::Side side = s_radar_node != 0 ? side_of(s_radar_node) : rs64hud::None;

    if (side == rs64hud::None) return;

    // The node's 3x4 transform (3x3 then translation, y down) at +0x1C; put back by rs64_hud_radar_restore once the pass is drawn.
    const uint32_t matrix = s_radar_node + 0x1Cu;
    const uint32_t tx = s_radar_node + 0x40u;
    const float z = rf(rdram, tx + 8u);
    // One native pixel at the node's depth. The disc's middle is not the node's origin, so the origin is placed like any element's corner.
    const float unitX = z / (p00 * halfWidth);
    const float unitY = z / (p00 * aspect * height * 0.5f);
    const float atX = rf(rdram, tx) / unitX;
    const float atY = rf(rdram, tx + 4u) / unitY;
    const float* middle = rs64::hud::kMiddle[rs64::hud::kRadar];
    const float edge = (side == rs64hud::Right) ? shift : -shift;

    s_radar_restore = matrix;

    for (int i = 0; i < 12; ++i) {
        s_radar_restore_bits[i] = rw(rdram, matrix + 4u * i);
    }

    for (int i = 0; i < 9; ++i) {
        wf(rdram, matrix + 4u * i, rf(rdram, matrix + 4u * i) * place.scale);
    }

    wf(rdram, tx, (rs64::hud::placed(atX, middle[0], place.x, place.scale) + edge) * unitX);
    wf(rdram, tx + 4u, rs64::hud::placed(atY, middle[1], place.y, place.scale) * unitY);
}

// setupCameraMatrices after the scene traversal: the radar node's own transform back.
extern "C" void rs64_hud_radar_restore(uint8_t* rdram)
{

    if (s_radar_restore == 0) return;

    for (int i = 0; i < 12; ++i) {
        ww(rdram, s_radar_restore + 4u * i, s_radar_restore_bits[i]);
    }

    s_radar_restore = 0;
}

// ---- Boot target ----

// Set by the present hook while the attract title is up; get_n64_input injects START while set.
extern "C" { volatile int g_boot_pulse_start = 0; }

// ROGUESQ_BOOT_TARGET=level:<id>[,craft]: level id (0..0x14) or -1; craft (0..8) or -1 via craft_out.
// Consumed by the runIdleFramesAndLoadSaveData epilogue hook.
extern "C" int rs64_boot_target_level(int* craft_out) {

    static int s_lvl = -2, s_craft = -1;

    if (s_lvl == -2) {
        s_lvl = -1;
        const char* v = env_str("ROGUESQ_BOOT_TARGET");

        if (v && strncmp(v, "level", 5) == 0)
        {
            const char* c = strchr(v, ':');
            int n = (c && c[1]) ? std::atoi(c + 1) : 0;

            if (n >= 0 && n <= 0x14) s_lvl = n;

            const char* comma = strchr(v, ',');

            if (comma && comma[1]) { int cc = std::atoi(comma + 1); if (cc >= 0 && cc <= 8) s_craft = cc; }
        }
    }

    if (craft_out) *craft_out = s_craft;

    return s_lvl;
}

// ---- State published for the GBI ----

// g_current_scene: menuOverlayInit action id, 9 = attribution. g_op_bf_count: bumped by the F5 GBI per explosion-bloom tri.
extern "C" { volatile int g_current_scene = -1; }
extern "C" { volatile unsigned g_op_bf_count = 0; }

// ROGUESQ_LOG_HOOKS=1 in a Debug build: hook code that gathers extra state for rs64_dbg_log4 checks this first.
extern "C" int rs64_dbg_hooks_on(void)
{

    static const bool on = RS64_DIAG && env_on("ROGUESQ_LOG_HOOKS");
    return on ? 1 : 0;
}

// ROGUESQ_LOG_HOOKS=1: stderr for hook code.
extern "C" void rs64_dbg_log4(const char* tag, unsigned a, unsigned b, unsigned c, unsigned d)
{

#if RS64_DIAG

    static const bool on = env_on("ROGUESQ_LOG_HOOKS");

    if (!on) return;

#ifdef _WIN32

    static uint64_t s_t0 = GetTickCount64();
    unsigned ms = (unsigned)(GetTickCount64() - s_t0);

#else
    unsigned ms = 0;
#endif

    fprintf(stderr, "[hook t=%ums] %s a=0x%08X b=0x%08X c=0x%08X d=0x%08X\n", ms, tag ? tag : "?", a, b, c, d);
    fflush(stderr);

#else

    (void)tag;
    (void)a;
    (void)b;
    (void)c;
    (void)d;

#endif
}

// ---- Cinematic loop landmark counter ----

// Ticked by the cinematicLoopBody hook; read by the f5-dl-validate landmark, the
// render-context RDRAM-on-iter snapshot.
static std::atomic<uint64_t> g_cine_iter{0};

extern "C" unsigned long long rs64_cine_iter_get(void) { return g_cine_iter.load(std::memory_order_relaxed); }
extern "C" void rs64_cine_iter_tick(unsigned iter) { g_cine_iter.store(iter, std::memory_order_relaxed); }

// A mod cutscene's fade in borrows the ending's full-screen overlay. It starts at zero speed so the game's own ramp, which would end the cutscene, leaves it alone.
static constexpr int kCutFadeFrames = 30;
static bool s_cut_fade_wanted = false;
static int s_cut_fade_left = 0;

extern "C" void rs64_cut_fade_request(void) { s_cut_fade_wanted = true; }
extern "C" int rs64_cut_fade_active(void) { return s_cut_fade_left > 0; }

extern "C" void rs64_cut_fade_tick(uint8_t* rdram, recomp_context* ctx)
{

    using namespace rs64::mips;

    static constexpr uint32_t kOverlay = 0x800B0934u;
    static constexpr uint32_t kOverlayTable = 0x800B0AFCu;

    if (s_cut_fade_wanted)
    {
        s_cut_fade_wanted = false;

        // Only the loop's frame holds the screen size at sp+0x18 that cinematicInitializer reads.
        if (!rw(rdram, kOverlay))
        {
            mips_call(rdram, ctx, 0x800AF408u, { rw(rdram, kOverlayTable), (uint32_t)ctx->r29 + 0x18u, 0u });
            s_cut_fade_left = kCutFadeFrames;
        }
    }

    const uint32_t overlay = rw(rdram, kOverlay);

    if (!s_cut_fade_left || !overlay)
    {
        s_cut_fade_left = 0;

        return;
    }

    --s_cut_fade_left;

    if (s_cut_fade_left)
    {
        wb(rdram, rw(rdram, overlay + 0xCu) + 0x2Fu, (uint8_t)(255 * s_cut_fade_left / kCutFadeFrames));

        return;
    }

    mips_call(rdram, ctx, 0x800AF60Cu, { rw(rdram, kOverlayTable), (uint32_t)ctx->r29 + 0x18u });
}

// ---- Pacing ----

// Every 16 cinematic iterations: yield and flush. A kernel call is what unsticks the loop.
extern "C" void rs64_cine_yield(void) {

    static int s_count = 0;

    if ((++s_count & 0xF) == 0) {
#ifdef _WIN32
        ::SwitchToThread();
#else
        std::this_thread::yield();
#endif

        std::fflush(stderr);
    }
}

// Bumped once per host VI retrace (main.cpp).
extern "C" { volatile unsigned g_vi_tick = 0; }

// ---- Service replies ----

// tickFormatMessageWorker sends every reply as a pointer to one stack buffer. Copy each reply
// into its own slot of a persistent ring so replies still queued keep their request ids.
// The ring lives in host RDRAM above the game's 8 MB (after the terrain grid tables): a game-heap block would be reallocated when the front end reloads between screens.
// Returns the address to send.
extern "C" uint32_t rs64_format_reply_slot(uint8_t* rdram, recomp_context* ctx, uint32_t src)
{

    (void)ctx;
    constexpr uint32_t kSlots = 32, kSlotSize = 0x30, kRing = RS64_HR_REPLY_RING;
    static_assert(kRing + kSlots * kSlotSize <= RS64_HR_REPLY_RING_END, "reply ring outgrew its host RAM range");
    static uint32_t s_next = 0;

    if ((src & 3u) != 0 || (src & 0xFF800000u) != 0x80000000u) return src;

    const uint32_t dst = kRing + (s_next++ % kSlots) * kSlotSize;
    std::memcpy(rdram + (dst - 0x80000000u), rdram + (src - 0x80000000u), kSlotSize);

    return dst;
}

// ---- NPC health guard ----

// ---- Mode-change blanking ----

// RT64's present queue presents black while the VI shows this CPU-zeroed buffer. The game has drained every frame before the clear, so the last workload id is stable here.
extern "C" { volatile uint32_t g_rs64_clear_seq = 0; }
extern "C" { volatile uint32_t g_rs64_clear_bytes = 0; }

extern "C" void rs64_fb_cpu_cleared(uint8_t* /*rdram*/, uint32_t fb, uint32_t bytes)
{

    static const bool s_log = env_on("ROGUESQ_LOG_TRANSITION");
    g_rs64_cpu_cleared_wid.store(g_rs64_last_workload_id.load(std::memory_order_acquire), std::memory_order_release);
    g_rs64_cpu_cleared_fb.store(fb & 0x00FFFFFFu, std::memory_order_release);
    g_rs64_clear_bytes = bytes;
    g_rs64_clear_seq = g_rs64_clear_seq + 1;

    if (s_log)
    {
        fprintf(stderr, "[transition] cpu-clear fb=0x%08X bytes=0x%X\n", fb, bytes);
        fflush(stderr);
    }
}

// ---- Display-list walkers ----

// ROGUESQ_DUMP_FRAME_DL=N: dump the opcode stream of gfx tasks N..N+15 (per-command detail on N;
// TEXRECT count and bbox for all). ROGUESQ_DUMP_TEXTURES=1 also writes each SETTIMG source to
// dumps/tex/. Read-only.
extern "C" void rs64_dump_frame_dl(uint8_t* rdram, uint32_t dl_phys)
{

#if RS64_DIAG

    static const int s_target = env_int("ROGUESQ_DUMP_FRAME_DL", -1);
    static const bool s_dump_tex = env_on("ROGUESQ_DUMP_TEXTURES");
    static int s_call = 0;
    const int call = ++s_call;

    if (s_target < 0 || call < s_target || call >= s_target + 16 || dl_phys == 0) return;

    const bool full_detail = (call <= s_target + 1);

    uint32_t a = (dl_phys & 0x3FFFFFFu) | 0x80000000u;
    uint32_t dstack[16];
    int dsp = 0;
    int djmp = 256;
    int tr_n = 0;
    int tr_minx = 99999, tr_miny = 99999, tr_maxx = -99999, tr_maxy = -99999;
    uint32_t last_cimg = 0;

    // The menu DL re-enters the same tile sub-DLs; skip any command address seen before.
    static uint8_t s_vis[0x800000 >> 3];
    memset(s_vis, 0, sizeof(s_vis));

    fprintf(stderr, "[frame-dl-dump call=%d] start=0x%08X\n", call, a);

    for (int i = 0; i < 16384; ++i)
    {
        if ((a & 0x3FFFFFFu) + 8u > 0x800000u) break;

        uint32_t vidx = (a & 0x3FFFFFFu) >> 3;

        if (s_vis[vidx]) break;

        s_vis[vidx] = 1;
        uint32_t w0 = (uint32_t)MEM_W(0, (gpr)(int32_t)a);
        uint32_t w1 = (uint32_t)MEM_W(4, (gpr)(int32_t)a);
        uint8_t op = (uint8_t)(w0 >> 24);

        // 16-byte F5 commands (0xB4 as the GBI consumes it; 0xBE payload is not a command).
        if (op == 0xB4 || op == 0xBE) { a += 16u; continue; }

        // 0xB5 chunk link: follow w1 (0 = plain no-op).
        if (op == 0xB5 && (w1 & 0x00FFFFFFu) != 0u) { a = (w1 & 0x00FFFFF8u) | 0x80000000u; continue; }

        if (op == 0xE4 || op == 0xE5) {   // TEXRECT, 24 bytes
            int lrx = ((w0 >> 12) & 0xFFF), lry = (w0 & 0xFFF);
            int ulx = ((w1 >> 12) & 0xFFF), uly = (w1 & 0xFFF);
            int tile = (w1 >> 24) & 0x7;
            uint32_t t1w1 = (uint32_t)MEM_W(4, (gpr)(int32_t)(a + 8u));
            uint32_t t2w1 = (uint32_t)MEM_W(4, (gpr)(int32_t)(a + 16u));

            if (full_detail)
                fprintf(stderr, "  %08X: TEXRECT tile=%d ul=(%d,%d) lr=(%d,%d) px=(%.1f,%.1f)-(%.1f,%.1f) uls/t=0x%08X dsdx/y=0x%08X\n",
                        a, tile, ulx, uly, lrx, lry, ulx/4.0, uly/4.0, lrx/4.0, lry/4.0, t1w1, t2w1);

            ++tr_n;

            if (ulx/4 < tr_minx) tr_minx = ulx/4; if (uly/4 < tr_miny) tr_miny = uly/4;
            if (lrx/4 > tr_maxx) tr_maxx = lrx/4; if (lry/4 > tr_maxy) tr_maxy = lry/4;

            a += 24u;
            continue;
        }

        if (op == 0x03) { a += 24u; continue; }   // 8B cmd + 16B inline vertex

        if (op == 0xFD && s_dump_tex && full_detail)
        {
            uint32_t fmt = (w0 >> 21) & 0x7, siz = (w0 >> 19) & 0x3;
            uint32_t timg = w1 & 0x00FFFFFFu;
            char path[256];
            snprintf(path, sizeof(path), "dumps/tex/%06X_fmt%u_siz%u.bin", timg, fmt, siz);
            static int s_made = 0;

            if (!s_made) { s_made = 1; system("if not exist dumps\\tex mkdir dumps\\tex"); }

            FILE* tf = recomp::os::fopen(path, "wb");

            if (tf)
            {
                for (uint32_t k = 0; k < 0x2000u; ++k) { uint32_t off = timg + k; fputc(off < 0x800000u ? rdram[off ^ 3] : 0, tf); }

                fclose(tf);
            }

            fprintf(stderr, "  %08X: SETTIMG addr=0x%06X fmt=%u siz=%u -> %s\n", a, timg, fmt, siz, path);
        }

        if (op == 0xFF) last_cimg = w1;

        const char* tag = "";

        if (op == 0xFD) tag = " <-SETTIMG";
        else if (op == 0xF5) tag = " <-SETTILE";
        else if (op == 0xF3) tag = " <-LOADBLOCK";
        else if (op == 0xFF) tag = " <-SETCIMG";
        else if (op == 0xFC) tag = " <-SETCOMBINE";

        if (full_detail && (*tag || i < 64)) fprintf(stderr, "  %08X: %08X %08X op=%02X%s\n", a, w0, w1, op, tag);
        if (op == 0xB8u || op == 0xDFu) { if (dsp > 0) { a = dstack[--dsp]; continue; } break; }

        bool is_dl = ((op == 0x06u) && ((w0 & 0x00FEFFFFu) == 0u)) || (op == 0xDEu);

        if (is_dl && djmp > 0) {
            uint8_t br = (uint8_t)(w0 >> 16);
            uint32_t tgt = (w1 & 0x00FFFFF8u) | 0x80000000u;

            if (br == 0 && dsp < 16) dstack[dsp++] = a + 8u;

            a = tgt;
            djmp--;
            continue;
        }

        a += 8u;
    }

    if (tr_n == 0) tr_minx = tr_miny = tr_maxx = tr_maxy = 0;

    fprintf(stderr, "[frame-dl-dump call=%d] TEXRECT count=%d bbox px=(%d,%d)-(%d,%d) cimg=0x%08X\n",
            call, tr_n, tr_minx, tr_miny, tr_maxx, tr_maxy, last_cimg);
    fflush(stderr);

#else

    (void)rdram;
    (void)dl_phys;

#endif
}

// FB-guards bit 1 (default off): rewrite any G_SETCIMG whose 24-bit address falls outside the real
// framebuffer range to G_SPNOOP before RT64 parses the task. Real framebuffers all live at or above
// 0x804B7800; RDRAM ends at 0x80800000. Mutates the DL in RDRAM.
static constexpr uint32_t RS64_FB_MIN_ADDR = 0x80400000u;
static constexpr uint32_t RS64_FB_MAX_ADDR = 0x80800000u;

extern "C" void rs64_neutralize_matpool_cimg(uint8_t* rdram, uint32_t dl_phys) {

    rs64_dump_frame_dl(rdram, dl_phys);

    if (!(rs64_fb_guards_mask() & 1) || dl_phys == 0) return;

    uint32_t addr = (dl_phys & 0x3FFFFFFu) | 0x80000000u;
    uint32_t stack[16];
    int sp = 0;
    int jumps_left = 64;
    int cimg_seen = 0, cimg_killed = 0, cimg_passed = 0;
    static int s_logs = 0;
    static int s_summary_logs = 0;

    for (int i = 0; i < 4096; ++i)
    {
        if ((addr & 0x3FFFFFFu) + 8u > 0x800000u) break;

        uint32_t w0 = (uint32_t)MEM_W(0, (gpr)(int32_t)addr);
        uint32_t w1 = (uint32_t)MEM_W(4, (gpr)(int32_t)addr);
        uint8_t  op = (uint8_t)(w0 >> 24);

        if (op == 0xBEu) { addr += 16u; continue; }   // 16B state cmd; payload is not a command

        if (op == 0xFFu)
        {
            cimg_seen++;
            uint32_t fmt = (w0 >> 21) & 0x7u;
            uint32_t img = (w1 & 0xFFFFFFu) | 0x80000000u;   // RDP addresses are 24-bit; F5 leaves garbage above

            if (fmt <= 4u && w1 != 0u && (img < RS64_FB_MIN_ADDR || img >= RS64_FB_MAX_ADDR))
            {
                MEM_W(0, (gpr)(int32_t)addr) = w0 & 0x00FFFFFFu;
                cimg_killed++;

                if (s_logs++ < 16)
                {
                    fprintf(stderr, "[cimg-neutralize] killed G_SETCIMG @0x%08X img=0x%08X w=%u fmt=%u (%s fb_range=[0x%08X,0x%08X))\n",
                            addr, img, (w0 & 0xFFFu) + 1u, fmt, img < RS64_FB_MIN_ADDR ? "below" : "above",
                            RS64_FB_MIN_ADDR, RS64_FB_MAX_ADDR);
                    fflush(stderr);
                }
            } else if (fmt <= 4u && w1 != 0u) {
                cimg_passed++;
            }
        }

        if (op == 0xB8u || op == 0xDFu) {
            if (sp > 0) { addr = stack[--sp]; continue; }
            break;
        }

        // F5 reuses 0x06; it is G_DL only when w0 & 0x00FEFFFF == 0 (matches op_06_strict_dl).
        bool is_dl = ((op == 0x06u) && ((w0 & 0x00FEFFFFu) == 0u)) || (op == 0xDEu);

        if (is_dl && jumps_left > 0) {
            uint8_t branch = (uint8_t)(w0 >> 16);
            uint32_t target = (w1 & 0x00FFFFF8u) | 0x80000000u;

            if (branch == 0 && sp < 16) stack[sp++] = addr + 8u;

            addr = target;
            jumps_left--;
            continue;
        }

        addr += 8u;
    }

    if (s_summary_logs++ < 32 || cimg_killed > 0)
    {
        fprintf(stderr, "[cimg-walker] dl=0x%08X visited cimg=%d killed=%d passed=%d jumps_used=%d stack_max=%d\n",
                (dl_phys & 0x3FFFFFFu) | 0x80000000u, cimg_seen, cimg_killed, cimg_passed, 64 - jumps_left, sp);
        fflush(stderr);
    }
}

// The mission frame each unit last failed isNpcWithinActiveReferenceRange, keyed by the unit pointer it was tested with.
static std::unordered_map<uint32_t, uint32_t> s_unit_out_of_range;

extern "C" void rs64_unit_range_note(uint8_t* rdram, uint32_t unit, int in_range)
{

    if (in_range) {
        s_unit_out_of_range.erase(unit);
    } else {
        s_unit_out_of_range[unit] = rw(rdram, 0x8013889Cu);
    }
}

// The mission frame each unit was last drawn, keyed by the unit pointer isNpcWithinActiveReferenceRange tests.
static std::unordered_map<uint32_t, uint32_t> s_unit_drawn;

extern "C" void rs64_unit_drawn_note(uint8_t* rdram, uint32_t unit)
{

    s_unit_drawn[unit] = rw(rdram, 0x8013889Cu);
}

// The draw distance keeps a unit active past the stock range only while it was drawn lately and the object pool (free count 0x80130BC8) has room.
// Without both, the trench walls left behind on The Death Star Trench Run filled the pool and new laser bolts were evicted as they spawned.
extern "C" int rs64_unit_keeps_far_range(uint8_t* rdram, uint32_t unit)
{

    constexpr int32_t kPoolMargin = 24;
    constexpr uint32_t kDrawnWindow = 30u;
    const auto it = s_unit_drawn.find(unit);

    if ((int32_t)rw(rdram, 0x80130BC8u) <= kPoolMargin || it == s_unit_drawn.end())
    {
        return 0;
    }

    return (rw(rdram, 0x8013889Cu) - it->second) <= kDrawnWindow;
}

// Runs addNpcToVisibilityBucket again with the display widening on, for an object the stock test rejected: it joins the draw list and its LOD updates, but the fields game logic reads go back to their stock values.
static int npc_draw_only_call(uint8_t* rdram, recomp_context* ctx, const uint32_t* args)
{

    // In a recording or replay the active range stays stock, so a unit out of it is destroyed and respawned at its start every 21 frames: draw it as the stock far plane did, not at all.
    const auto out = s_unit_out_of_range.find(args[2]);

    if (rs64_ls_session() && out != s_unit_out_of_range.end() && rw(rdram, 0x8013889Cu) - out->second <= 2u)
    {
        return 0;
    }

    const uint32_t obj = args[1];
    const uint32_t model = rw(rdram, obj);
    const uint16_t flags = rh(rdram, obj + 8u);
    const uint16_t even = rh(rdram, 0x801394E2u);
    const uint16_t odd = rh(rdram, 0x801394E4u);
    const uint16_t modelFlags = rh(rdram, model + 0x38u);
    const uint32_t modelFrame = rw(rdram, model + 0x3Cu);

    // Without the every-other-frame bits the object is tested this frame instead of reusing its last answer.
    wh(rdram, obj + 8u, flags & 0xFE7Fu);
    rs64_npc_draw_only_mark(1);
    const uint32_t drawn = rs64::mips::mips_call(rdram, ctx, 0x80057C8Cu, { args[0], args[1], args[2], args[3] }).v0;
    rs64_npc_draw_only_mark(0);

    wh(rdram, obj + 8u, flags);
    wh(rdram, 0x801394E2u, even);
    wh(rdram, 0x801394E4u, odd);
    wh(rdram, model + 0x38u, modelFlags);
    ww(rdram, model + 0x3Cu, modelFrame);

    return drawn != 0;
}

extern "C" int rs64_npc_draw_only_pass(uint8_t* rdram, recomp_context* ctx, const uint32_t* args)
{

    if (!(rs64_cull_widen() > 1.0f) && !(rs64_draw_dist() > 1.0f) && !(rs64_shadow_cull_margin() > 1.0f) && !(rs64_shadow_keep_dist() > 0.0f))
    {
        return 0;
    }

    return npc_draw_only_call(rdram, ctx, args);
}

// Whether the model's box (min corner at +0x5C, max at +0x68) reaches the view, by the game's own box test with the object's pose made into a matrix the way the draw path does.
// args are addNpcToVisibilityBucket's: view, object, pose (position, forward, up) and scale.
static bool npc_box_visible(uint8_t* rdram, recomp_context* ctx, const uint32_t* args)
{

    constexpr uint32_t kMat34FromPose = 0x80059B50u;
    constexpr uint32_t kProjectBoxToView = 0x80065E98u;
    const uint32_t model = rw(rdram, args[1]);

    for (uint32_t i = 0; i < 3; ++i)
    {
        if (!(rf(rdram, model + 0x68u + 4u * i) > rf(rdram, model + 0x5Cu + 4u * i)))
        {
            return false;
        }
    }

    const uint32_t matrix = RS64_HR_BOX_MATRIX;

    rs64::mips::mips_call(rdram, ctx, kMat34FromPose, { matrix, args[2], args[3] });

    return rs64::mips::mips_call(rdram, ctx, kProjectBoxToView, { args[0], matrix, model + 0x5Cu, model + 0x68u }, { 0u, 0u }).v0 != 0;
}

// An object the sphere test rejected while part of its model box is on screen (a walker's head, a wingtip) still draws. ROGUESQ_NPC_BOX_CULL=0 disables.
extern "C" int rs64_npc_box_pass(uint8_t* rdram, recomp_context* ctx, const uint32_t* args)
{

    static const bool s_on = env_on("ROGUESQ_NPC_BOX_CULL", true);

    if (!s_on || !npc_box_visible(rdram, ctx, args))
    {
        return 0;
    }

    rs64_npc_box_visible_mark(1);
    const int drawn = npc_draw_only_call(rdram, ctx, args);
    rs64_npc_box_visible_mark(0);

    return drawn;
}

// Whether a hill stands between the camera and the world position at pos: the game's terrain height at points along the line. Debug only (ROGUESQ_LOG_POP).
static bool terrain_hides(uint8_t* rdram, recomp_context* ctx, uint32_t pos)
{

    const uint32_t cam = rw(rdram, 0x80138D1Cu);
    const float cx = rf(rdram, cam + 0x10u), cy = rf(rdram, cam + 0x14u), cz = rf(rdram, cam + 0x18u);
    const float ox = rf(rdram, pos), oy = rf(rdram, pos + 4u), oz = rf(rdram, pos + 8u);
    const uint32_t scratch = (uint32_t)ctx->r29 - 0x200u;

    const auto height = [&](float x, float z) {
        return rs64::mips::mips_call(rdram, ctx, 0x80068180u, { 0u, 0u, scratch, scratch + 0x40u }, {}, x, z).f0;
    };

    const float side = (cy >= height(cx, cz)) ? 1.0f : -1.0f;

    for (int i = 1; i < 15; ++i) {
        const float t = (float)i / 16.0f;

        if (side * ((cy + (oy - cy) * t) - height(cx + (ox - cx) * t, cz + (oz - cz) * t)) < 0.0f) return true;
    }

    return false;
}

namespace {
struct PopTrack {
    uint32_t lastDrawn = 0;
    uint32_t goneAt = 0;
    float nx = 0.0f;
    float ny = 0.0f;
};
}

// ROGUESQ_LOG_POP=1: an object still being processed that stops drawing away from the screen edges. Keyed by object, so naturally small.
extern "C" void rs64_pop_note(uint8_t* rdram, recomp_context* ctx, uint32_t obj, uint32_t pos, int drawn, int seen, float nx, float ny)
{

    static const bool s_on = env_on("ROGUESQ_LOG_POP");

    if (!s_on)
    {
        return;
    }

    static std::unordered_map<uint32_t, PopTrack> s_objects;

    constexpr float kInsideScreen = 0.85f;
    constexpr uint32_t kBackWindow = 900u;
    const uint32_t frame = rw(rdram, 0x8013889Cu);
    const uint32_t model = rw(rdram, obj);
    PopTrack& t = s_objects[obj];
    char name[17] = {};

    for (int i = 0; i < 16; ++i) name[i] = (char)rb(rdram, model + (uint32_t)i);

    if (drawn) {
        if (t.goneAt && ((frame - t.goneAt) <= kBackWindow)) {
            fprintf(stderr, "[pop] back %s obj=%08X frame=%u after %u\n", name, obj, frame, frame - t.goneAt);
        }

        t.goneAt = 0;
        t.lastDrawn = frame;

        if (seen) {
            t.nx = nx;
            t.ny = ny;
        }

        return;
    }

    const float edge = std::max(std::fabs(t.nx) / std::max(rs64_cull_widen(), 1.0f), std::fabs(t.ny));

    if (t.lastDrawn && !t.goneAt && ((frame - t.lastDrawn) <= 2u) && (edge < kInsideScreen) && !terrain_hides(rdram, ctx, pos)) {
        t.goneAt = frame;
        fprintf(stderr, "[pop] gone %s obj=%08X frame=%u at %.2f,%.2f by %s\n", name, obj, frame, t.nx, t.ny, seen ? "frustum" : "box/far/behind");
    }
}

// Adds display list chunks in free host RAM to the game's free list when a mod replaces a player craft or adds hangar ships, whose models can
// outgrow the game's pool. Never for stock craft: effects spawn only while enough chunks are free, so more of them would change stock replays.
extern "C" void rs64_grow_dl_pool(uint8_t* rdram)
{

    static const bool s_on = [] {

        if (rs64_ships_count() > 0)
        {
            return true;
        }

        static constexpr const char* kCrafts[] = {
            "pl_crafts/xwing_HOB", "pl_crafts/ywing_HOB", "pl_crafts/awing_HOB", "pl_crafts/vwing_HOB", "pl_crafts/rmobil_HOB",
            "pl_crafts/snowspeeder_HOB", "pl_crafts/falcon_HOB", "imp_stuff/tieinter_HOB", "pl_crafts/t16_HOB", "pl_crafts/koelsch_HOB"
        };

        return std::any_of(std::begin(kCrafts), std::end(kCrafts), [](const char* path) { return rs64::assets::find(path) != nullptr; });
    }();

    if (!s_on)
    {
        return;
    }

    constexpr uint32_t kFreeHead = 0x801163B0u;
    constexpr uint32_t kStart = RS64_HR_DL_CHUNKS;
    constexpr uint32_t kChunk = 0x108u;
    constexpr uint32_t kCount = (RS64_HR_DL_CHUNKS_END - kStart) / kChunk;

    const auto rd = [&](uint32_t a) { return (uint32_t)MEM_W(0, (gpr)(int32_t)a); };
    const auto wr = [&](uint32_t a, uint32_t v) { MEM_W(0, (gpr)(int32_t)a) = (int32_t)v; };

    uint32_t head = rd(kFreeHead);

    // The hook runs twice per pool build; linking the chunks again would close the list into a loop.
    if (head >= kStart && head < RS64_HR_DL_CHUNKS_END)
    {
        return;
    }

    for (uint32_t i = 0; i < kCount; ++i)
    {
        const uint32_t c = kStart + i * kChunk;

        wr(c, head);
        wr(c + 4, 0);

        if (head)
        {
            wr(head + 4, c);
        }

        head = c;
    }

    wr(kFreeHead, head);
    rs64_snapshot_add_range(kStart - 0x80000000u, RS64_HR_DL_CHUNKS_END - 0x80000000u);

    fprintf(stderr, "[dl-pool] added %u chunks at %08X\n", kCount, kStart);
}

// ---- Mission frame rate ----

namespace {
rs64::rate::State g_rate;
}

extern "C" int rs64_ls_session(void);

extern "C" float rs64_rate_scale(void) {
    return g_rate.scale;
}

// How far the worker's stack sits from its place in a HIGH RESOLUTION boot (entry sp 0x80166018), where RetroAchievements sets read it.
extern "C" void rs64_worker_stack_entry(uint32_t sp)
{

    constexpr uint32_t kHiresEntrySp = 0x80166018u;

    rs64::host::set_flag("worker_stack_delta", (int)(sp - kHiresEntrySp));
}

extern "C" int rs64_rate_tick(void) {
    return g_rate.tick ? 1 : 0;
}

extern "C" float rs64_rate_drag(float k) {
    return rs64::rate::drag(k, g_rate.scale);
}

// The chase camera's drawn step length above 30 fps; returns 0 when the game runs at its own 30.
extern "C" int rs64_rate_camera_step(uint32_t camera, float speed, float dt, float* len)
{

    static rs64::rate::CameraStep s_step;

    if (!g_rate.was_on)
    {
        s_step = {};
        return 0;
    }

    *len = rs64::rate::camera_step(s_step, camera, speed, dt);

    return 1;
}

// An overlay load starts or ends a mission: back to the game's own 2 VIs per frame.
extern "C" void rs64_rate_reset(uint8_t* rdram) {

    g_rate = rs64::rate::State{};
    rs64::mips::wb(rdram, 0x80128EAFu, 2);
    ultramodern::set_vi_rate(60);
}

extern "C" uint32_t rs64_vi_rate(void) {
    return ultramodern::get_vi_rate();
}

static bool g_rate_frame_seen = false;
static std::atomic<uint32_t> g_submitted_frames{ 0 };

// Game frames submitted since boot, read by input polling on the SI thread.
extern "C" uint32_t rs64_game_frames(void) {
    return g_submitted_frames.load(std::memory_order_relaxed);
}

// Each submitted frame: a screen whose loop doesn't run the rate (menus, the pause menu) gets the game's own 30 fps back.
extern "C" void rs64_rate_submit(uint8_t* rdram) {

    g_submitted_frames.fetch_add(1, std::memory_order_relaxed);

    if (!g_rate_frame_seen && (rs64::mips::rb(rdram, 0x80128EAFu) != 2 || ultramodern::get_vi_rate() != 60))
    {
        rs64_rate_reset(rdram);
    }

    g_rate_frame_seen = false;
}

// ROGUESQ_LOG_RATE: one line per game second with the mission frames in it and the wall time it took.
static void rate_log(float dt)
{

    static float s_total = 0.0f;
    static float s_sec = 0.0f;
    static int s_frames = 0;
    static int s_one_vi = 0;
    static auto s_wall = std::chrono::steady_clock::now();

    s_sec += dt;
    s_frames++;
    s_one_vi += dt < 0.02f ? 1 : 0;

    if (s_sec < 1.0f)
    {
        return;
    }

    const auto now = std::chrono::steady_clock::now();
    const int ms = (int)std::chrono::duration_cast<std::chrono::milliseconds>(now - s_wall).count();

    s_total += s_sec;

    fprintf(stderr, "[rate] t=%.1f frames=%d one_vi=%d wall_ms=%d scale=%.2f\n", s_total, s_frames, s_one_vi, ms, g_rate.scale);

    s_sec = 0.0f;
    s_frames = 0;
    s_one_vi = 0;
    s_wall = now;
}

// ROGUESQ_FIXED_STEP=1: game time advances one paced frame per frame instead of following real time (timeSnapshotFiller hook), so frame numbers repeat run to run.
// Also on at any speed but 1: the scaled VI jitter measures most frames just under one tick, which the menus and cutscenes count as no time passing.
extern "C" int rs64_fixed_step(void)
{

    static const bool s_on = env_on("ROGUESQ_FIXED_STEP");

    if (ultramodern::get_speed() != 1.0)
    {
        return 1;
    }

    // Menus a boot target is only passing through follow real time, or they crawl whenever they draw slower than the paced rate.
    const bool passing_menus = s_on && rs64_nav_active() && std::strncmp(rs64_state_current_id(), "menu.", 5) == 0;

    return (s_on && !passing_menus) ? 1 : 0;
}

// Mission logic rate from ROGUESQ_GAME_HZ, VR or the TARGET FPS setting.
extern "C" int rs64_logic_hz(void)
{

    static const int s_env = env_int("ROGUESQ_GAME_HZ", 0);

    const int display_hz = (int)ultramodern::get_display_refresh_rate();
    const int vr_hz = rs64_vr_game_hz();

    return s_env > 0 ? std::clamp(s_env, 30, 240) : (vr_hz > 0 ? std::clamp(vr_hz, 30, 240) : rs64::rate::logic_hz(rs64::video::frame_interpolation_on(), rs64::video::target_fps(display_hz)));
}

// Each mission frame, once its dt is final; returns the dt the frame uses. 0x80128EAF is the game's minimum VIs per frame: 2 = 30 fps.
// Above 30 the video clock ticks several times per frame, so a late frame waits a fraction of a frame for its swap instead of a whole one.
extern "C" float rs64_rate_frame(uint8_t* rdram, float dt)
{

    static const int s_sub = std::clamp(env_int("ROGUESQ_VI_SUBTICKS", 4), 1, 8);
    static const bool s_log = env_on("ROGUESQ_LOG_RATE");
    static auto s_last = std::chrono::steady_clock::now();

    g_rate_frame_seen = true;

    // A lockstep session runs at its recording's rate.
    const int ls_hz = rs64_ls_hz();
    const int hz = ls_hz > 0 ? ls_hz : rs64_logic_hz();
    // A demo's recorded input holds its gameplay at 30 fps; its opening cutscene reads none, so it runs at the mission rate.
    const bool demo_play = rs64::ls::demo_active(rdram) && !rs64_state_in_cinematic();
    // Co-op holds 30 until its mod says it counts time, not frames (ghost_any_rate). A test host replaying a high-rate solo recording needs the recording's rate.
    const bool co_op_30 = rs64::host::flag("ghost_mode") != 0 && rs64::host::flag("ghost_any_rate") == 0;
    const bool on = hz > 30 && !demo_play && (ls_hz > 30 || !co_op_30);
    const int sub = on ? s_sub : 1;
    const auto now = std::chrono::steady_clock::now();
    const float real = std::chrono::duration<float>(now - s_last).count();

    s_last = now;

    // With several ticks per frame the game's dt mispredicts the swap tick and makes it up a frame later, and the wall-clock interval jitters: both judder fast motion.
    // A smoothed interval plus the time it still owes keeps steps even and game time on real time.
    static float s_smooth = 0.0f;
    static float s_debt = 0.0f;
    static bool s_keeping_up = true;

    if (sub > 1 && real > 0.0f && real <= 0.1f && !rs64_fixed_step())
    {
        s_smooth = s_smooth > 0.0f ? s_smooth + (real - s_smooth) * 0.1f : real;
        s_keeping_up = rs64::rate::keeps_up(s_smooth, hz, s_keeping_up);

        if (!s_keeping_up)
        {
            s_debt = 0.0f;
        }
        else
        {
            s_debt = std::clamp(s_debt + real, -0.05f, 0.05f + s_smooth);
            dt = std::clamp(s_smooth + (s_debt - s_smooth) * 0.05f, 0.25f * s_smooth, 4.0f * s_smooth);
            s_debt -= dt;
        }
    }
    else
    {
        s_smooth = 0.0f;
        s_debt = 0.0f;
        s_keeping_up = true;
    }

    dt = rs64_ls_rate_dt(dt);
    rs64::rate::update(g_rate, dt, on);
    rs64::mips::wb(rdram, 0x80128EAFu, on ? (uint8_t)sub : 2);
    ultramodern::set_vi_rate(on ? (uint32_t)(hz * sub) : 60u);

    if (s_log) {
        rate_log(dt);
    }

    return dt;
}

// ROGUESQ_LOG_DAT_SPAWN: each DAT record's unit spawn (load and grid streaming, including a destroyed unit's record queued again), with its +0x4C flags (bit 31 set once tripped or dead).
extern "C" void rs64_log_dat_spawn(uint8_t* rdram, uint32_t record)
{

    static const bool s_on = recomp::dbg::env_on("ROGUESQ_LOG_DAT_SPAWN");

    if (!s_on)
    {
        return;
    }

    using rs64::mips::rh;
    using rs64::mips::rf;

    fprintf(stderr, "[dat-spawn] rec %08X type %04X slot %04X flags %08X at %.1f,%.1f,%.1f\n", record, rh(rdram, record), rh(rdram, record + 6u), rw(rdram, record + 0x4Cu),
        rf(rdram, record + 0x10u), rf(rdram, record + 0x14u), rf(rdram, record + 0x18u));
}

// An attack run (executeActorType4Effect) flies at player 0. A Rebel-side TIE-family unit (npcTieVariantUpdate, never Rebel in a stock level) instead gets the nearest Imperial craft, ground unit or building
// written to the run's fallback target (+0xA0) and takes the game's own "player is down" branch, which flies at it. Returns 1 when it did.
extern "C" int rs64_attack_run_target(uint8_t* rdram, uint32_t run)
{

    using rs64::mips::rb;
    using rs64::mips::rh;
    using rs64::mips::rf;
    using rs64::mips::wf;

    constexpr uint32_t kRebel = 3;
    constexpr uint32_t kTieVariantUpdate = 0x800DB11Cu;
    constexpr uint32_t kImperial = 2;
    constexpr uint32_t kGroupHeads = 0x80139560u;
    constexpr uint32_t kImperialGroups[] = {5, 7, 6};

    const auto ok = [](uint32_t a) { return a >= 0x80000000u && a < 0x807FFF00u; };
    const uint32_t table = rw(rdram, 0x80130BB0u);
    const uint32_t slot = rh(rdram, run + 0x198u);

    if (!ok(table) || slot >= 0x800)
    {
        return 0;
    }

    const uint32_t self = rw(rdram, table + slot * 8u);

    if (!ok(self) || rw(rdram, self) != kTieVariantUpdate || (rb(rdram, self + 0x15u) >> 6) != kRebel)
    {
        return 0;
    }

    const uint32_t from = rw(rdram, self + 8u);

    if (!ok(from))
    {
        return 0;
    }

    const float fx = rf(rdram, from);
    const float fy = rf(rdram, from + 4u);
    const float fz = rf(rdram, from + 8u);
    uint32_t best = 0;
    float best_d = 0.0f;

    for (uint32_t group : kImperialGroups)
    {
        const uint32_t head = rh(rdram, kGroupHeads + group * 2u);
        uint32_t s = head < 0x800 ? rh(rdram, table + head * 8u + 4u) : 0xFFFF;

        for (int guard = 0; s < 0x800 && guard < 4096; guard++)
        {
            const uint32_t npc = rw(rdram, table + s * 8u);
            const uint32_t at = ok(npc) ? rw(rdram, npc + 8u) : 0;

            if (ok(at) && (rb(rdram, npc + 0x15u) >> 6) == kImperial)
            {
                const float dx = rf(rdram, at) - fx;
                const float dy = rf(rdram, at + 4u) - fy;
                const float dz = rf(rdram, at + 8u) - fz;
                const float d = dx * dx + dy * dy + dz * dz;

                if (!best || d < best_d)
                {
                    best = at;
                    best_d = d;
                }
            }

            s = rh(rdram, table + s * 8u + 4u);
        }
    }

    if (!best)
    {
        return 0;
    }

    wf(rdram, run + 0xA0u, rf(rdram, best));
    wf(rdram, run + 0xA4u, rf(rdram, best + 4u));
    wf(rdram, run + 0xA8u, rf(rdram, best + 8u));

    return 1;
}

// ROGUESQ_LOG_KILLS: each destroyed unit (tallyMidDetailObject), named by the level item whose live slot holds its context. Side is the context's byte
// +0x15 >> 6, and 2 (enemy) is what the game adds to missionStats.enemies_destroyed (0x80130B84), so "kills" is that count with this one.
extern "C" void rs64_log_kill(uint8_t* rdram, uint32_t npc)
{

    static const bool s_on = recomp::dbg::env_on("ROGUESQ_LOG_KILLS");

    if (!s_on)
    {
        return;
    }

    using rs64::mips::rb;
    using rs64::mips::rh;
    using rs64::mips::rf;

    const auto ok = [](uint32_t a) { return a >= 0x80000000u && a < 0x807FFF00u; };

    if (!ok(npc))
    {
        return;
    }

    const uint32_t side = rb(rdram, npc + 0x15u) >> 6;
    const uint32_t table = rw(rdram, 0x80130BB0u);
    const uint32_t dat = rw(rdram, 0x801375D8u);
    const uint32_t count = ok(dat) ? rw(rdram, dat) : 0;
    const uint32_t list = count ? rw(rdram, dat + 4u) : 0;
    std::string name = "-";
    uint32_t sub = 0xFFFF;

    for (uint32_t i = 0; ok(table) && ok(list) && i < count && i < 4096; i++)
    {
        const uint32_t item = rw(rdram, list + i * 4u);
        const uint32_t slot = ok(item) ? rh(rdram, item + 6u) : 0xFFFF;

        if (slot < 0x800 && rw(rdram, table + slot * 8u) == npc)
        {
            name = ok(rw(rdram, item + 0xCu)) ? rs64::mips::rstr(rdram, rw(rdram, item + 0xCu), 32) : "-";
            sub = rh(rdram, item);
            break;
        }
    }

    const uint32_t at = rw(rdram, npc + 8u);
    const uint32_t kills = rh(rdram, 0x80130B84u) + (side == 2 ? 1 : 0);

    fprintf(stderr, "[kill] %s %s sub %04X side %u%s kills %u handler %08X at %.1f,%.1f,%.1f\n", rs64_clock_label().c_str(), name.c_str(), sub, side, side == 2 ? " (enemy)" : "",
        kills, rw(rdram, npc), ok(at) ? rf(rdram, at) : 0.0f, ok(at) ? rf(rdram, at + 4u) : 0.0f, ok(at) ? rf(rdram, at + 8u) : 0.0f);
}

#ifdef RS64_MCP
extern "C" void rs64_mcp_focus_camera(uint8_t* rdram);
#endif

// After the mods' RS64_HOOK_MISSION_FRAME_CAMERA: the MCP focus tool's orbit replaces the drawn view.
extern "C" void rs64_mission_camera(uint8_t* rdram)
{

#ifdef RS64_MCP
    rs64_mcp_focus_camera(rdram);
#else
    (void)rdram;
#endif
}

// A player's A/START ended the crawl (the toml hook at the game's skip branch): the host flag counts them, which co-op reads.
extern "C" void rs64_scene_skipped(const char* flag)
{
    rs64::host::set_flag(flag, rs64::host::flag(flag) + 1);
}

// ---- Sound settings ----

// The SOUND SETTINGS in gGameSettings: volumes 0-127 at 0x80130B60 (music, sound FX, speech), and in the settings word 0x80130B50 subtitles off (0x10) and mono (0x80).
constexpr uint32_t kGameVolumes = 0x80130B60u;
constexpr uint32_t kSettingsWord = 0x80130B50u;
constexpr uint32_t kSubtitlesOff = 0x10u;
constexpr uint32_t kMono = 0x80u;

static std::atomic<bool> s_sound_loaded{false};
static std::atomic<uint32_t> s_sound_seen{0};

static uint32_t sound_snapshot(const uint8_t* rdram)
{

    const uint32_t vol = (uint32_t)rb(rdram, kGameVolumes) << 24 | (uint32_t)rb(rdram, kGameVolumes + 1) << 16 | (uint32_t)rb(rdram, kGameVolumes + 2) << 8;

    return vol | (rw(rdram, kSettingsWord) & (kSubtitlesOff | kMono));
}

// applyAccountUnlocksToSettings's exit, once at boot: the save's sound settings are in place. roguesq_video.json's replace them, or take them when it has none yet.
extern "C" void rs64_sound_settings_loaded(uint8_t* rdram)
{

    using namespace rs64::video;

    if (sound_settings_saved())
    {
        for (int c = 0; c < 3; c++) {
            wb(rdram, kGameVolumes + c, (uint8_t)std::lround(game_volume(c) * 127.0f / 100.0f));
        }

        uint32_t word = rw(rdram, kSettingsWord) & ~(kSubtitlesOff | kMono);

        if (!subtitles()) word |= kSubtitlesOff;
        if (!stereo()) word |= kMono;

        ww(rdram, kSettingsWord, word);
    }

    s_sound_seen = sound_snapshot(rdram);
    s_sound_loaded = true;
}

// RESTORE DEFAULTS on the Sound Settings page: the game's own reset sets STEREO, and SURROUND goes with it.
extern "C" void rs64_sound_settings_restored(void)
{
    rs64::video::set_surround(false);
}

// Each present outside attract demos (which swap in their own settings): a change on the game's page goes to roguesq_video.json.
extern "C" void rs64_sound_settings_sync(const uint8_t* rdram)
{

    using namespace rs64::video;

    if (!rdram || !s_sound_loaded || rs64::ls::demo_active(rdram)) return;

    const uint32_t now = sound_snapshot(rdram);

    if (now == s_sound_seen.exchange(now) && sound_settings_saved()) return;

    for (int c = 0; c < 3; c++) {
        set_game_volume(c, std::min(100.0f, std::round(rb(rdram, kGameVolumes + c) * 100.0f / 127.0f)));
    }

    // ROGUESQ_SUBTITLES forces the game's bit on for the run only, so it never reaches the saved setting.
    static const bool s_forced_subtitles = env_on("ROGUESQ_SUBTITLES");

    if (!s_forced_subtitles) set_subtitles((now & kSubtitlesOff) == 0);

    set_stereo((now & kMono) == 0);
    set_sound_settings_saved(true);
}
