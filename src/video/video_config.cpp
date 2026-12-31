#include "video/video_config.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <fstream>
#include <mutex>
#include <optional>
#include <cstdio>
#include <cstdlib>
#include <string_view>
#include <type_traits>
#include <utility>
#include "util/debug_logs.h"
#include "util/settings_file.h"

namespace rs64::video {

using nlohmann::json;
using UC = RT64::UserConfiguration;
using recomp::dbg::env_int;
using recomp::dbg::env_on;
using recomp::dbg::env_str;

namespace {
template <class T>
void adv_get(const json& a, const char* key, T& out)
{
    if (auto v = rs64::settings::get<T>(a, key)) out = *v;
}

constexpr std::pair<int, int> kAspects[] = { {4, 3}, {5, 4}, {3, 2}, {16, 10}, {16, 9}, {21, 9}, {32, 9} };

json aspect_to_json(double a)
{

    for (const auto& [w, h] : kAspects) {
        if (std::fabs(a - double(w) / h) < 1e-4) {
            return std::to_string(w) + ":" + std::to_string(h);
        }
    }

    return std::round(a * 10000.0) / 10000.0;
}

// Accepts "16:9" or a plain width/height number.
void aspect_get(const json& a, const char* key, double& out)
{

    if (!a.contains(key)) return;

    const json& v = a.at(key);

    if (v.is_number()) {
        out = v.get<double>();
        return;
    }

    int w = 0;
    int h = 0;

    if (v.is_string() && std::sscanf(v.get<std::string>().c_str(), "%d:%d", &w, &h) == 2 && w > 0 && h > 0) {
        out = double(w) / h;
    }
}

std::atomic<float> g_draw_distance{1.0f};
std::atomic<bool> g_keep_cutscene{true};
std::atomic<bool> g_skip_intro{false};
std::atomic<bool> g_skip_any_cutscene{false};
std::atomic<int> g_start_view{kStandardView};
std::atomic<bool> g_auto_bank{true};
std::atomic<bool> g_discord_status{true};
std::atomic<float> g_master_volume{100.0f};
std::atomic<float> g_game_volume[3] = { 100.0f, 100.0f, 100.0f };
std::atomic<bool> g_subtitles{false};
std::atomic<bool> g_stereo{true};
std::atomic<bool> g_surround{false};
std::atomic<bool> g_sound_saved{false};
std::atomic<bool> g_hdr_output{false};
std::atomic<int> g_hdr_output_pin{-1};
std::atomic<float> g_hdr_paper_white{0.0f};
std::atomic<float> g_hdr_peak{0.0f};
std::atomic<float> g_hdr_boost{0.0f};
std::atomic<bool> g_vr_mode{false};
constexpr float kVrScaleMin = 0.25f;
constexpr float kVrScaleMax = 16.0f;
// The size that felt right in an X-wing cockpit on a Quest 2.
std::atomic<float> g_vr_scale[3]{ 8.0f, 4.0f, 2.0f };
constexpr const char* kVrScaleKeys[3] = { "vrScale", "vrScaleMenus", "vrScaleCutscenes" };
constexpr const char* kGameVolumeKeys[3] = { "musicVolume", "soundFxVolume", "speechVolume" };

// Three values a HUD group: x, y, size.
std::atomic<float> g_hud_place[rs64::hud::kGroupCount][3] = { { 0.0f, 0.0f, 1.0f }, { 0.0f, 0.0f, 1.0f }, { 0.0f, 0.0f, 1.0f }, { 0.0f, 0.0f, 1.0f } };
constexpr const char* kHudPlaceKeys[rs64::hud::kGroupCount][3] = {
    { "hudRadarX", "hudRadarY", "hudRadarSize" },
    { "hudHealthX", "hudHealthY", "hudHealthSize" },
    { "hudLivesX", "hudLivesY", "hudLivesSize" },
    { "hudSecondaryX", "hudSecondaryY", "hudSecondarySize" },
};

std::atomic<bool> g_legacy_terrain{false};

#if defined(__ANDROID__)
std::atomic<int> g_terrain_tessellation{2};
#else
std::atomic<int> g_terrain_tessellation{4};
#endif

std::atomic<bool> g_fb_writeback{true};
std::atomic<bool> g_d3d10{false};
std::atomic<float> g_ssaa_base{1.0f};
std::atomic<bool> g_fullscreen{false};
std::atomic<bool> g_ray_query{false};

// TARGET FPS = DISPLAY (refreshRate Display while interpolating); remembered while interpolation is off.
std::atomic<bool> g_target_display{false};

UC::RefreshRate interp_rate()
{
    return g_target_display.load(std::memory_order_relaxed) ? UC::RefreshRate::Display : UC::RefreshRate::Manual;
}

// Above 60 the game runs real frames: interpolating there stalls the present queue and stutters.
bool interp_allowed(const UC& uc)
{
    return !g_target_display.load(std::memory_order_relaxed) && uc.refreshRateTarget <= 60;
}

// The menu's copy of the RT64 fields it owns: stepped on the game thread, applied to the live config by the renderer.
std::mutex g_display_mutex;
UC g_desired;
bool g_pending = false;
std::vector<int> g_refresh_rates;
bool g_demo_interp = false;

// Attract demos replay recorded 30 fps steps, so their logic can't run faster: interpolation fills the frames between instead. Called under g_display_mutex.
void apply_demo_interp(UC& uc, bool demo, ApplyResult& r)
{

    const bool want = demo && g_desired.refreshRate == UC::RefreshRate::Original;
    const UC::RefreshRate rate = want ? interp_rate() : g_desired.refreshRate;

    if (want != g_demo_interp || uc.refreshRate != rate)
    {
        uc.refreshRate = rate;
        r.changed = true;
    }

    g_demo_interp = want;
}

constexpr int kStandardRates[] = { 30, 60, 72, 90, 120, 144, 165, 240 };

// The lowest standard rate at or above hz (the top one past it), so a saved odd rate (100) loads as a standard one.
int standard_rate(int hz)
{

    for (int r : kStandardRates) {
        if (r >= hz) {
            return r;
        }
    }

    return kStandardRates[std::size(kStandardRates) - 1];
}

// The settings read only at launch, as they were when the renderer started (first apply_pending). A new one adds a field here, in restart_snapshot and in restart_required.
struct RestartSettings
{
    UC::GraphicsAPI api{};
    bool d3d10 = false;
    bool vr = false;
};

std::optional<RestartSettings> g_started;

struct AaPreset { UC::Antialiasing msaa; int ssaa; bool fxaa; const char* name; };

const AaPreset kAaPresets[] = {
    { UC::Antialiasing::None,   1, false, "OFF" },
    { UC::Antialiasing::None,   1, true,  "FXAA" },
    { UC::Antialiasing::MSAA2X, 1, false, "MSAA 2X" },
    { UC::Antialiasing::MSAA4X, 1, false, "MSAA 4X" },
    { UC::Antialiasing::MSAA8X, 1, false, "MSAA 8X" },
    { UC::Antialiasing::None,   2, false, "SSAA 2X" },
    { UC::Antialiasing::None,   4, false, "SSAA 4X" },
};

constexpr int kAaPresetCount = (int)(sizeof(kAaPresets) / sizeof(kAaPresets[0]));

// The ANTI-ALIASING choice that renders: a saved SSAA above what the cap allows at this resolution shows as the step RT64 lowers it to.
int shown_aa_preset(const UC& uc)
{

    UC shown = uc;

    shown.downsampleMultiplier = RT64::rs64CappedSsaa(uc.downsampleMultiplier, g_ssaa_base.load(std::memory_order_relaxed));

    return aa_preset(shown);
}

const char* const kResolutionNames[] = { "AUTO", "1X", "2X", "3X", "4X" };
const char* const kUpscaleNames[] = { "NEAREST", "LINEAR", "AA PIXEL" };
const char* const kTextureNames[] = { "BILINEAR", "3-POINT" };
const char* const kOnOff[] = { "OFF", "ON" };

// RENDERER choices (Windows only); takes effect at the next start. A saved "d3d10" shows as D3D11.
const UC::GraphicsAPI kApiChoices[] = { UC::GraphicsAPI::Automatic, UC::GraphicsAPI::Vulkan, UC::GraphicsAPI::D3D12, UC::GraphicsAPI::D3D11 };
const char* const kApiNames[] = { "AUTO", "VULKAN", "D3D12", "D3D11" };
constexpr int kApiCount = 4;

// "graphicsAPI" in roguesq_video.json and ROGUESQ_GFX_API. "d3d10" is D3D11 with the device capped at feature level 10.
struct ApiKey { const char* name; UC::GraphicsAPI api; bool d3d10; };

const ApiKey kApiKeys[] = {
    { "auto", UC::GraphicsAPI::Automatic, false },
    { "vulkan", UC::GraphicsAPI::Vulkan, false },
    { "d3d12", UC::GraphicsAPI::D3D12, false },
    { "metal", UC::GraphicsAPI::Metal, false },
    { "d3d11", UC::GraphicsAPI::D3D11, false },
    { "d3d10", UC::GraphicsAPI::D3D11, true },
};

const ApiKey* api_key(std::string_view name)
{

    for (const ApiKey& k : kApiKeys)
    {

#ifndef _WIN32

        // RecompLauncher offers the D3D choices on every system, so off Windows they start as auto instead of failing.
        if (k.api == UC::GraphicsAPI::D3D12 || k.api == UC::GraphicsAPI::D3D11) {
            continue;
        }

#endif

        if (name == k.name) return &k;
    }

    return nullptr;
}

const char* api_key_name(UC::GraphicsAPI api, bool d3d10)
{

    for (const ApiKey& k : kApiKeys)
    {
        if (k.api == api && k.d3d10 == (api == UC::GraphicsAPI::D3D11 && d3d10)) return k.name;
    }

    return kApiKeys[0].name;
}

UC::Antialiasing msaa_from_samples(int n)
{
    return (n >= 8) ? UC::Antialiasing::MSAA8X : (n >= 4) ? UC::Antialiasing::MSAA4X : (n >= 2) ? UC::Antialiasing::MSAA2X : UC::Antialiasing::None;
}

int api_choice(const UC& uc)
{

    for (int i = 0; i < kApiCount; i++)
    {
        if (kApiChoices[i] == uc.graphicsAPI) return i;
    }

    return -1;
}

// TARGET FPS choices: 0 = DISPLAY, then the monitor's rates, with a saved rate it doesn't list kept in order.
std::vector<int> target_choices(const UC& uc)
{

    std::vector<int> v = g_refresh_rates;

    if (std::find(v.begin(), v.end(), 30) == v.end())
    {
        v.insert(std::upper_bound(v.begin(), v.end(), 30), 30);
    }

    if (!g_target_display.load(std::memory_order_relaxed) && std::find(v.begin(), v.end(), uc.refreshRateTarget) == v.end())
    {
        v.insert(std::upper_bound(v.begin(), v.end(), uc.refreshRateTarget), uc.refreshRateTarget);
    }

    v.insert(v.begin(), 0);

    return v;
}

int choice_of(const UC& uc, Display d)
{

    switch (d) {
        case Display::Resolution:         return resolution_choice(uc);
        case Display::Widescreen:         return uc.aspectRatio == UC::AspectRatio::Expand ? 1 : 0;
        case Display::AntiAliasing:       return shown_aa_preset(uc);
        case Display::FrameInterpolation: return uc.refreshRate != UC::RefreshRate::Original ? 1 : 0;
        case Display::TextureFilter:      return uc.threePointFiltering ? 1 : 0;
        case Display::UpscaleFilter:      return upscale_choice(uc);
        case Display::GraphicsApi:        return api_choice(uc);
        case Display::VSync:              return uc.vsync ? 1 : 0;
        case Display::TripleBuffering:    return uc.displayBuffering == UC::DisplayBuffering::Triple ? 1 : 0;
        case Display::TargetFps:          break;
    }

    if (g_target_display.load(std::memory_order_relaxed)) return 0;

    const std::vector<int> v = target_choices(uc);

    return (int)(std::find(v.begin(), v.end(), uc.refreshRateTarget) - v.begin());
}

int count_of(const UC& uc, Display d)
{

    switch (d) {
        case Display::Resolution:    return 5;
        case Display::AntiAliasing:  return kAaPresetCount;
        case Display::UpscaleFilter: return 3;
        case Display::GraphicsApi:   return kApiCount;
        case Display::TargetFps:     return (int)target_choices(uc).size();
        default:                     return 2;
    }
}

void step_in(UC& uc, Display d)
{

    // A combination matching no choice (CUSTOM) steps to the first real one: FXAA for anti-aliasing, the first choice otherwise.
    const int cur = choice_of(uc, d);
    const int next = cur < 0 ? (d == Display::AntiAliasing ? 1 : 0) : (cur + 1) % count_of(uc, d);

    switch (d) {
        case Display::Resolution:
            apply_resolution_choice(uc, next);
            break;
        case Display::Widescreen:
            uc.aspectRatio = next ? UC::AspectRatio::Expand : UC::AspectRatio::Original;
            break;
        case Display::AntiAliasing:
        {

            // SSAA steps the cap would lower at this resolution are skipped, so the row never names one that doesn't render.
            const float base = g_ssaa_base.load(std::memory_order_relaxed);
            int pick = next;

            for (int i = 0; i < kAaPresetCount && RT64::rs64CappedSsaa(kAaPresets[pick].ssaa, base) != kAaPresets[pick].ssaa; ++i)
            {
                pick = (pick + 1) % kAaPresetCount;
            }

            apply_aa_preset(uc, pick);
            break;
        }
        case Display::TextureFilter:
            uc.threePointFiltering = next != 0;
            break;
        case Display::UpscaleFilter:
            apply_upscale_choice(uc, next);
            break;
        case Display::GraphicsApi:
            uc.graphicsAPI = kApiChoices[next];
            g_d3d10.store(false, std::memory_order_relaxed);
            break;
        case Display::FrameInterpolation:
            uc.refreshRate = (next && interp_allowed(uc)) ? interp_rate() : UC::RefreshRate::Original;
            break;
        case Display::VSync:
            uc.vsync = next != 0;
            break;
        case Display::TripleBuffering:
            uc.displayBuffering = next ? UC::DisplayBuffering::Triple : UC::DisplayBuffering::Double;
            break;
        case Display::TargetFps:
        {
            const std::vector<int> v = target_choices(uc);

            g_target_display.store(next == 0, std::memory_order_relaxed);

            if (next != 0) uc.refreshRateTarget = v[next];
            if (uc.refreshRate != UC::RefreshRate::Original) uc.refreshRate = interp_allowed(uc) ? interp_rate() : UC::RefreshRate::Original;

            break;
        }
    }
}

// -1 = follow the setting; 0/1 = ROGUESQ_FULLSCREEN pins the live state until the player toggles, and the file keeps the setting.
std::atomic<int> g_fullscreen_pin{-1};

std::mutex g_language_mutex;
std::string g_language;
std::string g_language_pin;
std::optional<std::string> g_texture_pack;

// "rayTracing" in roguesq_video.json. The file keeps the player's setting; a set ROGUESQ_RT_* env var only pins the live switch, so test runs never rewrite it.
const std::pair<const char*, rs64lights::Feature> kRtKeys[] = {
    { "lights", rs64lights::Feature::Lights },
    { "shadows", rs64lights::Feature::Shadows },
    { "softShadows", rs64lights::Feature::SoftShadows },
    { "fogShafts", rs64lights::Feature::FogShafts },
    { "ambientOcclusion", rs64lights::Feature::AmbientOcclusion },
    { "globalIllumination", rs64lights::Feature::GlobalIllumination },
    { "reflections", rs64lights::Feature::Reflections },
};

std::atomic<bool> g_rt_setting[7] = { false, false, true, false, false, false, false };

// "rayTracing.lightLimits": light slots per category (its default priority's share); "lasersMax" (priority -1) caps laser bolts in all.
const std::pair<const char*, int> kLightLimitKeys[] = {
    { "engines", 7 },
    { "pickups", 6 },
    { "effects", 5 },
    { "models", 3 },
    { "level", 2 },
    { "torpedoes", 1 },
    { "lasers", 0 },
    { "lasersMax", -1 },
};

std::atomic<int> g_light_limit[8] = { 12, 4, 10, 6, 4, 2, 4, 8 };

void set_light_limit(size_t i, int n)
{

    n = std::clamp(n, 0, static_cast<int>(rs64lights::MaxLights));
    g_light_limit[i].store(n, std::memory_order_relaxed);

    const int priority = kLightLimitKeys[i].second;

    if (priority >= 0) {
        rs64lights::g_priorityShare[priority] = static_cast<size_t>(n);
    } else {
        rs64lights::setMaxProjectileLights(n);
    }
}
} // namespace

bool rt_setting(rs64lights::Feature f)
{
    return g_rt_setting[static_cast<int>(f)].load(std::memory_order_relaxed);
}

void set_rt_setting(rs64lights::Feature f, bool on)
{

    g_rt_setting[static_cast<int>(f)].store(on, std::memory_order_relaxed);
    rs64lights::setFeature(f, on);
}

float draw_distance() {
    return g_draw_distance.load(std::memory_order_relaxed);
}

void set_draw_distance(float mult)
{
    g_draw_distance.store(std::clamp(mult, kDrawDistanceMin, draw_distance_max()), std::memory_order_relaxed);
}

float draw_distance_max() {
    return legacy_terrain() ? kLegacyTerrainDrawDistanceMax : kDrawDistanceMax;
}

bool keep_cutscene_draw_distance() {
    return g_keep_cutscene.load(std::memory_order_relaxed);
}

float hud_placement() {
    return g_rs64_hud_placement.load(std::memory_order_relaxed);
}

void set_hud_placement(float placement) {
    g_rs64_hud_placement.store(std::clamp(placement, 0.0f, 1.0f), std::memory_order_relaxed);
}

rs64::hud::Place hud_place(int group)
{

    const auto& v = g_hud_place[std::clamp(group, 0, rs64::hud::kGroupCount - 1)];

    return { v[0].load(std::memory_order_relaxed), v[1].load(std::memory_order_relaxed), v[2].load(std::memory_order_relaxed) };
}

// The limits reach across the whole 512x448 view, and sizes stay readable.
void set_hud_place(int group, rs64::hud::Place place)
{

    auto& v = g_hud_place[std::clamp(group, 0, rs64::hud::kGroupCount - 1)];

    v[0].store(std::clamp(place.x, -512.0f, 512.0f), std::memory_order_relaxed);
    v[1].store(std::clamp(place.y, -448.0f, 448.0f), std::memory_order_relaxed);
    v[2].store(std::clamp(place.scale, 0.5f, 2.0f), std::memory_order_relaxed);
}

void reset_hud_places()
{

    for (int g = 0; g < rs64::hud::kGroupCount; g++) {
        set_hud_place(g, {});
    }
}

bool legacy_terrain() {
    return g_legacy_terrain.load(std::memory_order_relaxed);
}

void set_legacy_terrain(bool on)
{

    g_legacy_terrain.store(on, std::memory_order_relaxed);
    set_draw_distance(draw_distance());
}



int terrain_tessellation() {
    return g_terrain_tessellation.load(std::memory_order_relaxed);
}

void set_terrain_tessellation(int quads)
{

    g_terrain_tessellation.store(std::clamp(quads, kTerrainTessellationMin, kTerrainTessellationMax), std::memory_order_relaxed);
}

void set_keep_cutscene_draw_distance(bool on) {
    g_keep_cutscene.store(on, std::memory_order_relaxed);
}

bool skip_intro() {
    return g_skip_intro.load(std::memory_order_relaxed);
}

void set_skip_intro(bool on) {
    g_skip_intro.store(on, std::memory_order_relaxed);
}

bool skip_any_cutscene() {
    return g_skip_any_cutscene.load(std::memory_order_relaxed);
}

void set_skip_any_cutscene(bool on) {
    g_skip_any_cutscene.store(on, std::memory_order_relaxed);
}

int start_view() {
    return g_start_view.load(std::memory_order_relaxed);
}

void set_start_view(int view) {
    g_start_view.store((view >= 0 && view < kViewCount) ? view : kStandardView, std::memory_order_relaxed);
}

bool auto_bank() {
    return g_auto_bank.load(std::memory_order_relaxed);
}

void set_auto_bank(bool on) {
    g_auto_bank.store(on, std::memory_order_relaxed);
}

bool discord_status() {
    return g_discord_status.load(std::memory_order_relaxed);
}

void set_discord_status(bool on) {
    g_discord_status.store(on, std::memory_order_relaxed);
}

float master_volume() {
    return g_master_volume.load(std::memory_order_relaxed);
}

void set_master_volume(float percent) {
    g_master_volume.store(std::clamp(percent, 0.0f, 100.0f), std::memory_order_relaxed);
}

float game_volume(int channel) {
    return g_game_volume[std::clamp(channel, 0, 2)].load(std::memory_order_relaxed);
}

void set_game_volume(int channel, float percent) {
    g_game_volume[std::clamp(channel, 0, 2)].store(std::clamp(percent, 0.0f, 100.0f), std::memory_order_relaxed);
}

bool subtitles() {
    return g_subtitles.load(std::memory_order_relaxed);
}

void set_subtitles(bool on) {
    g_subtitles.store(on, std::memory_order_relaxed);
}

bool stereo() {
    return g_stereo.load(std::memory_order_relaxed);
}

void set_stereo(bool on) {
    g_stereo.store(on, std::memory_order_relaxed);
}

bool surround() {
    return g_surround.load(std::memory_order_relaxed);
}

void set_surround(bool on) {
    g_surround.store(on, std::memory_order_relaxed);
}

bool sound_settings_saved() {
    return g_sound_saved.load(std::memory_order_relaxed);
}

void set_sound_settings_saved(bool on) {
    g_sound_saved.store(on, std::memory_order_relaxed);
}

bool hdr_output()
{

    const int pin = g_hdr_output_pin.load(std::memory_order_relaxed);

    return pin >= 0 ? pin != 0 : g_hdr_output.load(std::memory_order_relaxed);
}

void set_hdr_output(bool on) {

    g_hdr_output_pin.store(-1, std::memory_order_relaxed);
    g_hdr_output.store(on, std::memory_order_relaxed);
}

// 0 stays 0 (automatic); anything else is held to the range.
static float auto_or_clamp(float v, float lo, float hi) {
    return v == 0.0f ? 0.0f : std::clamp(v, lo, hi);
}

float hdr_paper_white() {
    return g_hdr_paper_white.load(std::memory_order_relaxed);
}

void set_hdr_paper_white(float nits) {
    g_hdr_paper_white.store(auto_or_clamp(nits, 80.0f, 400.0f), std::memory_order_relaxed);
}

float hdr_peak() {
    return g_hdr_peak.load(std::memory_order_relaxed);
}

void set_hdr_peak(float nits) {
    g_hdr_peak.store(auto_or_clamp(nits, 400.0f, 4000.0f), std::memory_order_relaxed);
}

float hdr_boost() {
    return g_hdr_boost.load(std::memory_order_relaxed);
}

void set_hdr_boost(float percent) {
    g_hdr_boost.store(std::clamp(percent, 0.0f, 100.0f), std::memory_order_relaxed);
}

bool vr_mode() {
    return g_vr_mode.load(std::memory_order_relaxed);
}

void set_vr_mode(bool on) {
    g_vr_mode.store(on, std::memory_order_relaxed);
}

VrScene vr_scene_of_overlay(int overlay) {
    return (overlay == 1) ? VrScene::Menus : ((overlay == 2) ? VrScene::Cutscenes : VrScene::Missions);
}

float vr_scale(VrScene scene) {
    return g_vr_scale[int(scene)].load(std::memory_order_relaxed);
}

void set_vr_scale(VrScene scene, float scale) {
    g_vr_scale[int(scene)].store(std::clamp(scale, kVrScaleMin, kVrScaleMax), std::memory_order_relaxed);
}

bool framebuffer_writeback() {
    return g_fb_writeback.load(std::memory_order_relaxed);
}

void set_framebuffer_writeback(bool on) {
    g_fb_writeback.store(on, std::memory_order_relaxed);
}

bool ray_query_supported() {
    return g_ray_query.load(std::memory_order_relaxed);
}

void set_ray_query_supported(bool on) {
    g_ray_query.store(on, std::memory_order_relaxed);
}

int aa_preset(const UC& uc)
{

    for (int i = 0; i < kAaPresetCount; ++i)
    {
        const AaPreset& p = kAaPresets[i];

        if (uc.antialiasing == p.msaa && uc.downsampleMultiplier == p.ssaa && uc.fxaa == p.fxaa) return i;
    }

    return -1;
}

void apply_aa_preset(UC& uc, int preset)
{

    const AaPreset& p = kAaPresets[std::clamp(preset, 0, kAaPresetCount - 1)];

    uc.antialiasing = p.msaa;
    uc.downsampleMultiplier = p.ssaa;
    uc.fxaa = p.fxaa;
}

// One anti-aliasing method at a time, as the menu offers them: SSAA under MSAA multiplies the multisampled target (SSAA 2X + MSAA 4X ran at 2 fps where
// either alone ran at 57 and 221), so MSAA wins over SSAA and either over FXAA.
static void single_aa(UC& uc)
{

    const bool msaa = uc.antialiasing != UC::Antialiasing::None;
    const bool ssaa = uc.downsampleMultiplier > 1;

    if (msaa && ssaa) uc.downsampleMultiplier = 1;
    if ((msaa || ssaa) && uc.fxaa) uc.fxaa = false;
}

int resolution_choice(const UC& uc)
{

    if (uc.resolution == UC::Resolution::WindowIntegerScale) return 0;
    if (uc.resolution == UC::Resolution::Original) return 1;

    const double m = uc.resolutionMultiplier;

    return (m == 2.0 || m == 3.0 || m == 4.0) ? (int)m : -1;
}

void apply_resolution_choice(UC& uc, int choice)
{

    if (choice <= 0) {
        uc.resolution = UC::Resolution::WindowIntegerScale;
    } else if (choice == 1) {
        uc.resolution = UC::Resolution::Original;
    } else {
        uc.resolution = UC::Resolution::Manual;
        uc.resolutionMultiplier = (double)std::min(choice, 4);
    }
}

int upscale_choice(const UC& uc)
{

    switch (uc.filtering) {
        case UC::Filtering::Nearest: return 0;
        case UC::Filtering::Linear:  return 1;
        default:                     return 2;
    }
}

void apply_upscale_choice(UC& uc, int choice)
{
    uc.filtering = choice <= 0 ? UC::Filtering::Nearest : choice == 1 ? UC::Filtering::Linear : UC::Filtering::AntiAliasedPixelScaling;
}

int display_value(Display d)
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    return choice_of(g_desired, d);
}

void step_display(Display d)
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    step_in(g_desired, d);
    g_pending = true;
}

int display_choice_count(Display d)
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    return count_of(g_desired, d);
}

std::string display_label(Display d, int choice)
{

    if (choice < 0) return "CUSTOM";

    switch (d) {
        case Display::Resolution:    return kResolutionNames[std::min(choice, 4)];
        case Display::AntiAliasing:  return kAaPresets[std::min(choice, kAaPresetCount - 1)].name;
        case Display::UpscaleFilter: return kUpscaleNames[std::min(choice, 2)];
        case Display::TextureFilter: return kTextureNames[choice ? 1 : 0];
        case Display::GraphicsApi:   return kApiNames[std::min(choice, kApiCount - 1)];
        case Display::TargetFps:     break;
        default:                     return kOnOff[choice ? 1 : 0];
    }

    if (choice == 0) return "DISPLAY";

    std::lock_guard<std::mutex> lock(g_display_mutex);
    const std::vector<int> v = target_choices(g_desired);

    return choice < (int)v.size() ? std::to_string(v[choice]) : "DISPLAY";
}

int target_fps(int display_hz)
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    return g_target_display.load(std::memory_order_relaxed) ? display_hz : g_desired.refreshRateTarget;
}

bool frame_interpolation_on()
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    return g_desired.refreshRate != UC::RefreshRate::Original;
}

RestartSettings restart_snapshot(const UC& uc)
{
    return { uc.graphicsAPI, d3d10(), vr_mode() };
}

bool restart_required()
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    const RestartSettings now = restart_snapshot(g_desired);

    return g_started && (now.api != g_started->api || now.d3d10 != g_started->d3d10 || now.vr != g_started->vr);
}

ApplyResult apply_pending(UC& uc, bool demo)
{

    std::lock_guard<std::mutex> lock(g_display_mutex);
    ApplyResult r;

    if (!g_started) g_started = restart_snapshot(uc);

    // No menu change waiting: mirror the live config (the F1 inspector and env overrides edit it directly).
    if (!g_pending)
    {
        g_desired = uc;

        if (g_demo_interp) g_desired.refreshRate = UC::RefreshRate::Original;

        apply_demo_interp(uc, demo, r);

        return r;
    }

    const UC& d = g_desired;

    r.msaa = d.antialiasing != uc.antialiasing;
    r.discard_fbs = d.resolution != uc.resolution || d.resolutionMultiplier != uc.resolutionMultiplier || d.downsampleMultiplier != uc.downsampleMultiplier;
    r.changed = true;
    uc.aspectRatio = d.aspectRatio;
    uc.resolution = d.resolution;
    uc.resolutionMultiplier = d.resolutionMultiplier;
    uc.antialiasing = d.antialiasing;
    uc.downsampleMultiplier = d.downsampleMultiplier;
    uc.fxaa = d.fxaa;
    uc.refreshRate = d.refreshRate;
    uc.refreshRateTarget = d.refreshRateTarget;
    uc.threePointFiltering = d.threePointFiltering;
    uc.filtering = d.filtering;
    uc.graphicsAPI = d.graphicsAPI;
    uc.vsync = d.vsync;
    uc.displayBuffering = d.displayBuffering;
    g_pending = false;

    apply_demo_interp(uc, demo, r);

    return r;
}

bool demo_interpolating()
{

    std::lock_guard<std::mutex> lock(g_display_mutex);

    return g_demo_interp;
}

void set_refresh_rates(std::vector<int> hz)
{

    // TARGET FPS offers standard rates up to the monitor's highest, not every mode it lists (a 240 Hz monitor also has 100 and 119); SDL rounds 59.94 Hz down to 59.
    const int top = hz.empty() ? 60 : *std::max_element(hz.begin(), hz.end());
    std::vector<int> rates;

    for (int r : kStandardRates) {
        if (r <= top + 1) {
            rates.push_back(r);
        }
    }

    std::lock_guard<std::mutex> lock(g_display_mutex);

    g_refresh_rates = std::move(rates);
}

void set_ssaa_base(float scale)
{
    g_ssaa_base.store(scale, std::memory_order_relaxed);
}

bool d3d10() {
    return g_d3d10.load(std::memory_order_relaxed);
}

void set_d3d10(bool on) {
    g_d3d10.store(on, std::memory_order_relaxed);
}

bool fullscreen()
{

    const int pin = g_fullscreen_pin.load(std::memory_order_relaxed);

    return pin >= 0 ? pin != 0 : g_fullscreen.load(std::memory_order_relaxed);
}

void set_fullscreen(bool on) {

    g_fullscreen_pin.store(-1, std::memory_order_relaxed);
    g_fullscreen.store(on, std::memory_order_relaxed);
}

void pin_fullscreen(bool on) {
    g_fullscreen_pin.store(on ? 1 : 0, std::memory_order_relaxed);
}

std::string language()
{

    std::lock_guard lock(g_language_mutex);

    return g_language_pin.empty() ? g_language : g_language_pin;
}

void set_language(const std::string& code)
{

    std::lock_guard lock(g_language_mutex);

    g_language_pin.clear();
    g_language = code;
}

void pin_language(const std::string& code)
{

    std::lock_guard lock(g_language_mutex);

    g_language_pin = code;
}

std::optional<std::string> texture_pack()
{

    std::lock_guard lock(g_language_mutex);

    return g_texture_pack;
}

void set_texture_pack(const std::string& name)
{

    std::lock_guard lock(g_language_mutex);

    g_texture_pack = name;
}

std::string config_path()
{

    const char* path = env_str("ROGUESQ_VIDEO_CONFIG");

    return path ? path : "roguesq_video.json";
}

bool peek_fullscreen(const std::string& path)
{

    std::ifstream in(path);

    if (!in.is_open()) return false;

    json j;
    try { in >> j; } catch (...) { return false; }

    return j.is_object() && j.contains("fullscreen") && j["fullscreen"].is_boolean() && j["fullscreen"].get<bool>();
}

float effective_draw_distance(float setting, bool game_view) {
    return game_view ? 1.0f : setting;
}

// The host-side settings stored as one plain value each, as f(key, getter, setter). legacyTerrain stays after drawDistance: turning it on clamps the draw distance.
template <class F>
static void scalar_fields(F&& f)
{

    f("drawDistance", draw_distance, set_draw_distance);
    f("hudPlacement", hud_placement, set_hud_placement);

    for (int g = 0; g < rs64::hud::kGroupCount; g++)
    {
        f(kHudPlaceKeys[g][0], [g] { return hud_place(g).x; }, [g](float v) { set_hud_place(g, { v, hud_place(g).y, hud_place(g).scale }); });
        f(kHudPlaceKeys[g][1], [g] { return hud_place(g).y; }, [g](float v) { set_hud_place(g, { hud_place(g).x, v, hud_place(g).scale }); });
        f(kHudPlaceKeys[g][2], [g] { return hud_place(g).scale; }, [g](float v) { set_hud_place(g, { hud_place(g).x, hud_place(g).y, v }); });
    }

    f("keepCutsceneDrawDistance", keep_cutscene_draw_distance, set_keep_cutscene_draw_distance);
    f("skipIntro", skip_intro, set_skip_intro);
    f("skipAnyCutscene", skip_any_cutscene, set_skip_any_cutscene);
    f("startView", start_view, set_start_view);
    f("autoBank", auto_bank, set_auto_bank);
    f("discordStatus", discord_status, set_discord_status);
    f("masterVolume", master_volume, set_master_volume);

    for (int c = 0; c < 3; c++)
    {
        f(kGameVolumeKeys[c], [c] { return game_volume(c); }, [c](float v) { set_game_volume(c, v); });
    }

    f("subtitles", subtitles, set_subtitles);
    f("stereo", stereo, set_stereo);
    f("surround", surround, set_surround);

    // The setting itself, not hdr_output(), which follows the ROGUESQ_HDR_OUTPUT pin.
    f("hdrOutput", [] { return g_hdr_output.load(std::memory_order_relaxed); }, [](bool on) { g_hdr_output.store(on, std::memory_order_relaxed); });
    f("hdrPaperWhite", hdr_paper_white, set_hdr_paper_white);
    f("hdrPeak", hdr_peak, set_hdr_peak);
    f("hdrBoost", hdr_boost, set_hdr_boost);
    f("vrMode", vr_mode, set_vr_mode);

    for (int s = 0; s < 3; s++)
    {
        f(kVrScaleKeys[s], [s] { return vr_scale(VrScene(s)); }, [s](float v) { set_vr_scale(VrScene(s), v); });
    }

    f("legacyTerrain", legacy_terrain, set_legacy_terrain);
    f("terrainTessellation", terrain_tessellation, set_terrain_tessellation);
    f("framebufferWriteback", framebuffer_writeback, set_framebuffer_writeback);

    // The setting itself, not fullscreen() / set_fullscreen(), which follow and clear the ROGUESQ_FULLSCREEN pin.
    f("fullscreen", [] { return g_fullscreen.load(std::memory_order_relaxed); }, [](bool on) { g_fullscreen.store(on, std::memory_order_relaxed); });
}

void apply_friendly(UC& uc, const json& j)
{

    auto has = [&](const char* k) { return j.contains(k) && !j.at(k).is_null(); };

    scalar_fields([&](const char* key, auto getter, auto setter) {
        if (auto v = rs64::settings::get<decltype(getter())>(j, key)) setter(*v);
    });

    set_sound_settings_saved(has(kGameVolumeKeys[0]) || has(kGameVolumeKeys[1]) || has(kGameVolumeKeys[2]) || has("subtitles") || has("stereo") || has("surround"));

    using rs64::settings::get;

    if (auto v = get<std::string>(j, "language"))
    {
        std::lock_guard lock(g_language_mutex);

        g_language = *v;
    }

    if (auto v = get<std::string>(j, "texturePack"))
    {
        std::lock_guard lock(g_language_mutex);

        g_texture_pack = *v;
    }

    if (has("rayTracing") && j["rayTracing"].is_object()) {
        const json& rt = j["rayTracing"];

        for (const auto& [key, feature] : kRtKeys) {
            if (auto v = get<bool>(rt, key)) set_rt_setting(feature, *v);
        }

        if (rt.contains("lightLimits") && rt.at("lightLimits").is_object()) {
            const json& limits = rt.at("lightLimits");

            for (size_t i = 0; i < std::size(kLightLimitKeys); ++i) {
                if (auto v = get<int>(limits, kLightLimitKeys[i].first)) set_light_limit(i, *v);
            }
        }
    }

    if (auto v = get<bool>(j, "widescreen")) {
        uc.aspectRatio = *v ? UC::AspectRatio::Expand : UC::AspectRatio::Original;
    }

    if (has("resolutionScale")) {
        const json& r = j["resolutionScale"];

        if (r.is_string() && r.get<std::string>() == "auto") {
            uc.resolution = UC::Resolution::WindowIntegerScale;
        } else if (r.is_number()) {
            double m = r.get<double>();

            if (m == 1.0) {
                uc.resolution = UC::Resolution::Original;
            } else {
                uc.resolution = UC::Resolution::Manual;
                uc.resolutionMultiplier = m;
            }
        }
    }

    if (auto a = get<int>(j, "antialiasing")) uc.antialiasing = msaa_from_samples(*a);

    if (auto v = get<int>(j, "supersampling")) uc.downsampleMultiplier = *v;
    if (auto v = get<int>(j, "ssaa")) uc.downsampleMultiplier = *v;
    if (auto v = get<bool>(j, "fxaa")) uc.fxaa = *v;
    if (auto v = get<bool>(j, "vsync")) uc.vsync = *v;

    if (auto v = get<bool>(j, "smoothUpscale")) {
        uc.filtering = *v ? UC::Filtering::AntiAliasedPixelScaling : UC::Filtering::Nearest;
    }

    if (auto v = get<bool>(j, "smoothTextures")) uc.threePointFiltering = !*v;
    // targetFramerate is a number or "display" (follow the monitor); it is kept while interpolation is off.
    if (has("targetFramerate"))
    {
        const json& t = j["targetFramerate"];

        if (t.is_string()) {
            g_target_display.store(t.get<std::string>() == "display", std::memory_order_relaxed);
        } else if (t.is_number()) {
            uc.refreshRateTarget = standard_rate(t.get<int>());
            g_target_display.store(false, std::memory_order_relaxed);
        }

        if (uc.refreshRate != UC::RefreshRate::Original) uc.refreshRate = interp_rate();
    }

    if (auto v = get<bool>(j, "frameInterpolation")) uc.refreshRate = *v ? interp_rate() : UC::RefreshRate::Original;

    if (auto v = get<bool>(j, "hdr")) {
        uc.internalColorFormat = *v ? UC::InternalColorFormat::High : UC::InternalColorFormat::Automatic;
    }

    if (auto v = get<bool>(j, "tripleBuffering")) {
        uc.displayBuffering = *v ? UC::DisplayBuffering::Triple : UC::DisplayBuffering::Double;
    }

    if (auto name = get<std::string>(j, "graphicsAPI")) {
        const ApiKey* k = api_key(*name);

        uc.graphicsAPI = k ? k->api : UC::GraphicsAPI::Automatic;
        set_d3d10(k && k->d3d10);
    }

    if (auto v = get<bool>(j, "developerMode")) uc.developerMode = *v;

    if (j.contains("advanced") && j["advanced"].is_object()) {
        const json& a = j["advanced"];
        adv_get(a, "graphicsAPI", uc.graphicsAPI);
        adv_get(a, "resolution", uc.resolution);
        adv_get(a, "displayBuffering", uc.displayBuffering);
        adv_get(a, "antialiasing", uc.antialiasing);
        adv_get(a, "filtering", uc.filtering);
        adv_get(a, "aspectRatio", uc.aspectRatio);
        adv_get(a, "extAspectRatio", uc.extAspectRatio);
        adv_get(a, "upscale2D", uc.upscale2D);
        adv_get(a, "refreshRate", uc.refreshRate);
        adv_get(a, "internalColorFormat", uc.internalColorFormat);
        adv_get(a, "hardwareResolve", uc.hardwareResolve);
        adv_get(a, "resolutionMultiplier", uc.resolutionMultiplier);
        adv_get(a, "downsampleMultiplier", uc.downsampleMultiplier);
        aspect_get(a, "aspectTarget", uc.aspectTarget);
        aspect_get(a, "extAspectTarget", uc.extAspectTarget);
        adv_get(a, "refreshRateTarget", uc.refreshRateTarget);
        adv_get(a, "idleWorkActive", uc.idleWorkActive);
        adv_get(a, "developerMode", uc.developerMode);
    }

    if (uc.refreshRate == UC::RefreshRate::Display) g_target_display.store(true, std::memory_order_relaxed);
    if (!interp_allowed(uc)) uc.refreshRate = UC::RefreshRate::Original;

    single_aa(uc);
    uc.validate();
}

json to_friendly(const UC& uc)
{

    json j;
    j["schema"] = 2;

    scalar_fields([&](const char* key, auto getter, auto) {
        const auto v = getter();

        if constexpr (std::is_same_v<std::remove_const_t<decltype(v)>, float>) {
            j[key] = std::round(v * 100.0f) / 100.0f;
        } else {
            j[key] = v;
        }
    });

    if (!sound_settings_saved())
    {
        for (const char* key : kGameVolumeKeys) {
            j.erase(key);
        }

        j.erase("subtitles");
        j.erase("stereo");
        j.erase("surround");
    }

    std::unique_lock lock(g_language_mutex);

    if (!g_language.empty()) {
        j["language"] = g_language;
    }

    if (g_texture_pack) {
        j["texturePack"] = *g_texture_pack;
    }

    lock.unlock();

    json rt = json::object();

    for (const auto& [key, feature] : kRtKeys) {
        rt[key] = rt_setting(feature);
    }

    json limits = json::object();

    for (size_t i = 0; i < std::size(kLightLimitKeys); ++i) {
        limits[kLightLimitKeys[i].first] = g_light_limit[i].load(std::memory_order_relaxed);
    }

    rt["lightLimits"] = limits;
    j["rayTracing"] = rt;
    json adv = json::object();

    // widescreen <-> aspectRatio
    if (uc.aspectRatio == UC::AspectRatio::Expand) {
        j["widescreen"] = true;
    } else if (uc.aspectRatio == UC::AspectRatio::Original) {
        j["widescreen"] = false;
    } else {
        adv["aspectRatio"] = uc.aspectRatio;
        adv["aspectTarget"] = aspect_to_json(uc.aspectTarget);
    }

    // resolutionScale <-> resolution + resolutionMultiplier
    switch (uc.resolution)
    {
        case UC::Resolution::WindowIntegerScale: j["resolutionScale"] = "auto"; break;
        case UC::Resolution::Original:           j["resolutionScale"] = 1; break;
        default:                                 j["resolutionScale"] = uc.resolutionMultiplier; break;
    }

    const int msaa = static_cast<int>(UC::msaaSampleCount(uc.antialiasing));

    j["antialiasing"] = (msaa > 1) ? msaa : 0;

    j["ssaa"] = uc.downsampleMultiplier;
    j["fxaa"] = uc.fxaa;
    j["vsync"] = uc.vsync;

    if (uc.filtering == UC::Filtering::AntiAliasedPixelScaling) {
        j["smoothUpscale"] = true;
    } else if (uc.filtering == UC::Filtering::Nearest) {
        j["smoothUpscale"] = false;
    } else {
        adv["filtering"] = uc.filtering;
    }

    j["smoothTextures"] = !uc.threePointFiltering;

    const bool target_display = g_target_display.load(std::memory_order_relaxed) || uc.refreshRate == UC::RefreshRate::Display;

    j["frameInterpolation"] = uc.refreshRate != UC::RefreshRate::Original;

    if (target_display) {
        j["targetFramerate"] = "display";
    } else {
        j["targetFramerate"] = uc.refreshRateTarget;
    }

    if (uc.internalColorFormat == UC::InternalColorFormat::High)
    {
        j["hdr"] = true;
    } else if (uc.internalColorFormat == UC::InternalColorFormat::Automatic) {
        j["hdr"] = false;
    } else {
        adv["internalColorFormat"] = uc.internalColorFormat;
    }

    j["tripleBuffering"] = (uc.displayBuffering == UC::DisplayBuffering::Triple);

    j["graphicsAPI"] = api_key_name(uc.graphicsAPI, d3d10());

    j["developerMode"] = uc.developerMode;

    // Fields with no friendly key: always mirrored into advanced so a round-trip
    // against any baseline is exact and the raw knobs stay discoverable.
    adv["upscale2D"] = uc.upscale2D;
    adv["hardwareResolve"] = uc.hardwareResolve;
    adv["idleWorkActive"] = uc.idleWorkActive;
    adv["extAspectRatio"] = uc.extAspectRatio;
    adv["extAspectTarget"] = aspect_to_json(uc.extAspectTarget);

    j["advanced"] = adv;

    return j;
}

LoadResult load(UC& uc, const std::string& path)
{

    LoadResult r;
    std::ifstream in(path);

    if (!in.is_open()) return r;

    json j;

    if (!rs64::settings::parse_file(in, path, j) || !j.is_object())
    {
        return r;
    }

    r.loaded = true;

    if (j.contains("schema") && j["schema"].is_number_integer() && j["schema"].get<int>() >= 2)
    {
        apply_friendly(uc, j);

        const json known = to_friendly(uc);

        for (const auto& [key, value] : j.items()) {
            if (!known.contains(key) && key != "supersampling" && key != "language" && key != "texturePack" && key != "widescreen")
            {
                fprintf(stderr, "[settings] %s: unknown key \"%s\" ignored\n", path.c_str(), key.c_str());
            }
        }

        // Rewrite files that predate a friendly key so it shows up for editing.
        r.migrated = !j.contains("drawDistance") || !j.contains("hudPlacement") || !j.contains("terrainTessellation");
    } else {
        // Legacy raw UserConfiguration: merge onto the current baseline, same as
        // the pre-migration loader, then flag for rewrite in friendly form.
        json base = uc;            // RT64 to_json
        base.update(j);
        try { uc = base.get<UC>(); } catch (...) { return r; }
        uc.validate();
        r.migrated = true;
    }

    return r;
}

// ROGUESQ_* overrides of the loaded config (they win over the file); each acts only when its var is explicitly set.
void apply_env_overrides(UC& uc)
{

    // ROGUESQ_MSAA=2|4|8: multisample anti-aliasing (default off).
    if (env_str("ROGUESQ_MSAA"))
    {
        uc.antialiasing = msaa_from_samples(env_int("ROGUESQ_MSAA"));

        fprintf(stderr, "[RT64] MSAA=%ux\n", UC::msaaSampleCount(uc.antialiasing));
    }

    if (env_str("ROGUESQ_VR")) {
        set_vr_mode(env_on("ROGUESQ_VR"));
    }

    // ROGUESQ_RES_SCALE=<mult>: internal render-resolution multiplier (Manual).
    if (const char* v = env_str("ROGUESQ_RES_SCALE")) {
        double m = std::atof(v);

        if (m > 0.0) {
            uc.resolution = UC::Resolution::Manual;
            uc.resolutionMultiplier = m;

            fprintf(stderr, "[RT64] resolutionMultiplier=%.2f\n", m);
        }
    }

    // ROGUESQ_SSAA=<n>: supersample/downsample factor (>=2 sharper, costlier).
    int ssaa = env_int("ROGUESQ_SSAA");

    if (ssaa >= 1) {
        uc.downsampleMultiplier = ssaa;

        fprintf(stderr, "[RT64] downsample=%d\n", ssaa);
    }

    // ROGUESQ_FXAA=0|1: FXAA on the presented image.
    if (const char* v = env_str("ROGUESQ_FXAA")) {
        uc.fxaa = (v[0] != '0');

        fprintf(stderr, "[RT64] fxaa=%d\n", uc.fxaa ? 1 : 0);
    }

    single_aa(uc);

    // ROGUESQ_ASPECT=<w/h> forces a ratio; ROGUESQ_WIDESCREEN=1|0 expands to the window or keeps 4:3, over the saved setting.
    if (const char* v = env_str("ROGUESQ_ASPECT")) {
        double a = std::atof(v);

        if (a > 0.0) {
            uc.aspectRatio = UC::AspectRatio::Manual;
            uc.aspectTarget = a;

            fprintf(stderr, "[RT64] aspect=Manual %.4f\n", a);
        }
    } else if (env_str("ROGUESQ_WIDESCREEN")) {
        const bool wide = env_on("ROGUESQ_WIDESCREEN");

        uc.aspectRatio = wide ? UC::AspectRatio::Expand : UC::AspectRatio::Original;

        fprintf(stderr, "[RT64] aspect=%s\n", wide ? "Expand" : "Original");
    }

    // ROGUESQ_HDR=1|0: high or standard internal color format.
    if (env_str("ROGUESQ_HDR")) {
        const bool hdr = env_on("ROGUESQ_HDR");

        uc.internalColorFormat = hdr ? UC::InternalColorFormat::High : UC::InternalColorFormat::Automatic;

        fprintf(stderr, "[RT64] HDR=%d\n", hdr ? 1 : 0);
    }

    if (env_str("ROGUESQ_VSYNC")) {
        uc.vsync = env_on("ROGUESQ_VSYNC");
    }

    if (env_str("ROGUESQ_HDR_OUTPUT")) {
        g_hdr_output_pin.store(env_on("ROGUESQ_HDR_OUTPUT") ? 1 : 0, std::memory_order_relaxed);
    }

    if (env_str("ROGUESQ_TRIPLE_BUFFERING")) {
        uc.displayBuffering = env_on("ROGUESQ_TRIPLE_BUFFERING") ? UC::DisplayBuffering::Triple : UC::DisplayBuffering::Double;
    }

    // ROGUESQ_HLE_DEV_MODE=1|0: the F1 inspector. A texture dump turns it on unless this says otherwise.
    if (env_str("ROGUESQ_HLE_DEV_MODE") || env_str("ROGUESQ_TEXTURE_DUMP_DIR")) {
        uc.developerMode = env_on("ROGUESQ_HLE_DEV_MODE", true);
    }

    // ROGUESQ_TEX_FILTER=nearest|linear|aa drives both the VI upscale filter (filtering) and the per-texture sampler (threePointFiltering).
    // threePointFiltering off forces GPU bilinear on every tile, G_TF_POINT sprites included; the upscale filter alone leaves game textures alone.
    if (const char* v = env_str("ROGUESQ_TEX_FILTER"))
    {
        std::string_view s(v);

        if (s == "nearest") { uc.filtering = UC::Filtering::Nearest; uc.threePointFiltering = true; }
        else if (s == "linear") { uc.filtering = UC::Filtering::Linear; uc.threePointFiltering = false; }
        else if (s == "aa") uc.filtering = UC::Filtering::AntiAliasedPixelScaling;

        fprintf(stderr, "[RT64] filtering=%s threePoint=%d\n", v, uc.threePointFiltering ? 1 : 0);
    }

    // ROGUESQ_THREE_POINT=0|1: per-texture sampler independent of the upscale filter.
    // 0 = GPU bilinear on all textures; 1 = N64 3-point (faithful; point on G_TF_POINT tiles).
    if (const char* v = env_str("ROGUESQ_THREE_POINT"))
    {
        uc.threePointFiltering = (v[0] != '0');

        fprintf(stderr, "[RT64] threePointFiltering=%d\n", uc.threePointFiltering ? 1 : 0);
    }

    // ROGUESQ_RT_INTERP=0 disables frame interpolation, =<hz> enables it at that target (raster-only, not the logic tick).
    // Unset keeps the baseline: off unless roguesq_video.json sets frameInterpolation.
    if (const char* v = env_str("ROGUESQ_RT_INTERP")) {
        if (v[0] == '0')
        {
            uc.refreshRate = UC::RefreshRate::Original;

            fprintf(stderr, "[RT64] frame interpolation OFF\n");
        } else {
            int hz = env_int("ROGUESQ_RT_INTERP");

            if (hz < 20) hz = 60;

            uc.refreshRate = UC::RefreshRate::Manual;
            uc.refreshRateTarget = hz;

            fprintf(stderr, "[RT64] frame interpolation ON (Manual %d Hz)\n", hz);
        }
    }

    // ROGUESQ_GFX_API forces the backend: the "graphicsAPI" names (default auto).
    if (const char* name = env_str("ROGUESQ_GFX_API")) {
        if (const ApiKey* k = api_key(name))
        {
            uc.graphicsAPI = k->api;
            set_d3d10(k->d3d10);

            fprintf(stderr, "[RT64] graphics API forced to %s via ROGUESQ_GFX_API\n", k->name);
        }
    }

#ifdef _WIN32

    // D3D10 is the D3D11 backend on a device capped at feature level 10; an explicit PLUME_D3D11_FEATURE_LEVEL wins.
    if ((uc.graphicsAPI == RT64::UserConfiguration::GraphicsAPI::D3D11) && rs64::video::d3d10() && (env_str("PLUME_D3D11_FEATURE_LEVEL") == nullptr))
    {
        _putenv_s("PLUME_D3D11_FEATURE_LEVEL", "10_0");
    }

#endif
}
} // namespace rs64::video
