#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>

#include "video/video_config.h"

using nlohmann::json;
using UC = RT64::UserConfiguration;

// Defined by RT64's workload queue in the game.
std::atomic<float> g_rs64_hud_placement{ 0.0f };

static int g_fail = 0;
#define CHECK(cond) do { if (!(cond)) { ++g_fail; \
    std::fprintf(stderr, "FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } } while (0)

// Sets an environment variable, or removes it when value is null.
static void set_env(const char* name, const char* value)
{

#ifdef _WIN32
    _putenv((std::string(name) + "=" + (value ? value : "")).c_str());
#else

    if (value) {
        setenv(name, value, 1);
    } else {
        unsetenv(name);
    }

#endif
}

static std::string uc_dump(const UC& uc) {
    json j = uc;                 // RT64 to_json
    return j.dump();
}

static void test_to_friendly_basic() {
    UC uc; uc.validate();
    json j = rs64::video::to_friendly(uc);
    CHECK(j.contains("schema"));
    CHECK(j.value("schema", 0) == 2);
    CHECK(j.contains("advanced"));
}

static void test_to_friendly_mapping() {
    UC uc; uc.validate();
    uc.aspectRatio = UC::AspectRatio::Expand;
    uc.resolution = UC::Resolution::Manual; uc.resolutionMultiplier = 2.0;
    uc.antialiasing = UC::Antialiasing::MSAA4X;
    uc.filtering = UC::Filtering::Nearest;
    uc.threePointFiltering = true;
    uc.refreshRate = UC::RefreshRate::Manual; uc.refreshRateTarget = 60;
    uc.internalColorFormat = UC::InternalColorFormat::High;
    uc.displayBuffering = UC::DisplayBuffering::Double;
    uc.graphicsAPI = UC::GraphicsAPI::Vulkan;

    json j = rs64::video::to_friendly(uc);
    CHECK(j.value("widescreen", false) == true);
    CHECK(j["resolutionScale"].is_number() && j["resolutionScale"].get<double>() == 2.0);
    CHECK(j.value("antialiasing", -1) == 4);
    CHECK(j.value("smoothUpscale", true) == false);
    CHECK(j.value("smoothTextures", true) == false);   // threePoint true -> smoothTextures false
    CHECK(j.value("frameInterpolation", false) == true);
    CHECK(j.value("targetFramerate", 0) == 60);
    CHECK(j.value("hdr", false) == true);
    CHECK(j.value("tripleBuffering", true) == false);
    CHECK(j.value("graphicsAPI", std::string()) == "vulkan");
}

static void test_to_friendly_thirdstate_to_advanced() {
    UC uc; uc.validate();
    uc.filtering = UC::Filtering::Linear;                 // no friendly bool for Linear
    uc.aspectRatio = UC::AspectRatio::Manual; uc.aspectTarget = 2.35;
    json j = rs64::video::to_friendly(uc);
    CHECK(!j.contains("smoothUpscale"));
    CHECK(j["advanced"].value("filtering", std::string()) == "Linear");
    CHECK(!j.contains("widescreen"));
    CHECK(j["advanced"].value("aspectRatio", std::string()) == "Manual");
    CHECK(j["advanced"]["aspectTarget"] == 2.35);
    CHECK(j["advanced"].value("extAspectTarget", std::string()) == "16:9");

    rs64::video::apply_friendly(uc, json{{"advanced", {{"aspectTarget", "21:9"}}}});
    CHECK(uc.aspectTarget == 21.0 / 9.0);
}

static void test_d3d10_roundtrip() {
    if (!UC::isGraphicsAPISupported(UC::GraphicsAPI::D3D11))
    {
        return;
    }

    UC uc; uc.validate();
    rs64::video::apply_friendly(uc, json{{"graphicsAPI", "d3d10"}});
    CHECK(uc.graphicsAPI == UC::GraphicsAPI::D3D11);
    CHECK(rs64::video::d3d10());
    CHECK(rs64::video::to_friendly(uc).value("graphicsAPI", std::string()) == "d3d10");
    rs64::video::apply_friendly(uc, json{{"graphicsAPI", "d3d11"}});
    CHECK(!rs64::video::d3d10());
    CHECK(rs64::video::to_friendly(uc).value("graphicsAPI", std::string()) == "d3d11");
}

static void test_apply_basic() {
    UC uc; uc.validate();
    json j = {
        {"schema", 2},
        {"widescreen", true},
        {"resolutionScale", "auto"},
        {"antialiasing", 4},
        {"smoothTextures", false},
        {"frameInterpolation", false},
        {"graphicsAPI", "d3d12"},
    };
    rs64::video::apply_friendly(uc, j);
    CHECK(uc.aspectRatio == UC::AspectRatio::Expand);
    CHECK(uc.resolution == UC::Resolution::WindowIntegerScale);
    CHECK(uc.antialiasing == UC::Antialiasing::MSAA4X);
    CHECK(uc.threePointFiltering == true);               // smoothTextures false -> threePoint true
    CHECK(uc.refreshRate == UC::RefreshRate::Original);
    CHECK(uc.graphicsAPI == (UC::isGraphicsAPISupported(UC::GraphicsAPI::D3D12) ? UC::GraphicsAPI::D3D12 : UC::GraphicsAPI::Automatic));
}

static void test_single_aa() {
    UC uc; uc.validate();
    rs64::video::apply_friendly(uc, json{{"antialiasing", 4}, {"ssaa", 2}, {"fxaa", true}});
    CHECK(uc.antialiasing == UC::Antialiasing::MSAA4X);
    CHECK(uc.downsampleMultiplier == 1);
    CHECK(uc.fxaa == false);
    rs64::video::apply_friendly(uc, json{{"antialiasing", 0}, {"ssaa", 2}, {"fxaa", true}});
    CHECK(uc.downsampleMultiplier == 2);
    CHECK(uc.fxaa == false);
    rs64::video::apply_friendly(uc, json{{"advanced", {{"downsampleMultiplier", 2}}}, {"antialiasing", 2}});
    CHECK(uc.downsampleMultiplier == 1);
}

static std::string aa_shown() {
    using rs64::video::Display;
    return rs64::video::display_label(Display::AntiAliasing, rs64::video::display_value(Display::AntiAliasing));
}

static void test_ssaa_cap_menu() {
    using rs64::video::Display;
    UC uc; uc.validate();
    rs64::video::apply_aa_preset(uc, 6);                   // SSAA 4X saved
    rs64::video::apply_pending(uc);                        // menu copy mirrors it

    rs64::video::set_ssaa_base(3.0f);                      // 3 x 4 > 10: renders 2X
    CHECK(aa_shown() == "SSAA 2X");

    std::vector<std::string> seen;
    for (int i = 0; i < 7; ++i) {
        rs64::video::step_display(Display::AntiAliasing);
        seen.push_back(aa_shown());
    }
    CHECK(std::find(seen.begin(), seen.end(), "SSAA 4X") == seen.end());
    CHECK(std::find(seen.begin(), seen.end(), "MSAA 8X") != seen.end());

    rs64::video::set_ssaa_base(6.0f);                      // 6 x 2 > 10: no SSAA step at all
    seen.clear();
    for (int i = 0; i < 7; ++i) {
        rs64::video::step_display(Display::AntiAliasing);
        seen.push_back(aa_shown());
    }
    CHECK(std::find(seen.begin(), seen.end(), "SSAA 2X") == seen.end());
    rs64::video::set_ssaa_base(1.0f);
}

static void test_apply_resolution_number() {
    UC uc; uc.validate();
    rs64::video::apply_friendly(uc, json{{"resolutionScale", 2.0}});
    CHECK(uc.resolution == UC::Resolution::Manual);
    CHECK(uc.resolutionMultiplier == 2.0);
    rs64::video::apply_friendly(uc, json{{"resolutionScale", 1}});
    CHECK(uc.resolution == UC::Resolution::Original);
}

static void test_advanced_wins() {
    UC uc; uc.validate();
    json j = {
        {"widescreen", true},                            // -> Expand
        {"advanced", {{"aspectRatio", "Manual"}, {"aspectTarget", 2.35}}},
    };
    rs64::video::apply_friendly(uc, j);
    CHECK(uc.aspectRatio == UC::AspectRatio::Manual);    // advanced overrode friendly
    CHECK(uc.aspectTarget == 2.35);
}

static void test_roundtrip() {
    // Each crafted UC must survive to_friendly -> apply_friendly unchanged,
    // starting from a fresh validated baseline (as the loader does).
    auto rt = [](UC src) {
        src.validate();
        json j = rs64::video::to_friendly(src);
        UC dst; dst.validate();
        rs64::video::apply_friendly(dst, j);
        CHECK(uc_dump(src) == uc_dump(dst));
    };
    { UC u; rt(u); }                                                   // defaults
    { UC u; u.aspectRatio = UC::AspectRatio::Expand; rt(u); }
    { UC u; u.resolution = UC::Resolution::Manual; u.resolutionMultiplier = 3.0; rt(u); }
    { UC u; u.resolution = UC::Resolution::WindowIntegerScale; rt(u); }
    { UC u; u.antialiasing = UC::Antialiasing::MSAA8X; rt(u); }
    { UC u; u.filtering = UC::Filtering::Linear; rt(u); }              // third state via advanced
    { UC u; u.aspectRatio = UC::AspectRatio::Manual; u.aspectTarget = 2.35; rt(u); }
    { UC u; u.internalColorFormat = UC::InternalColorFormat::Standard; rt(u); }
    { UC u; u.refreshRate = UC::RefreshRate::Manual; u.refreshRateTarget = 30; rt(u); }
    { UC u; u.vsync = false; rt(u); }
    { UC u; u.upscale2D = UC::Upscale2D::All; u.hardwareResolve = UC::HardwareResolve::Enabled; rt(u); }
}

static std::string write_tmp(const char* name, const std::string& content) {
    std::string path = std::string(name);
    std::ofstream out(path, std::ios::trunc);
    out << content;
    out.close();
    return path;
}

static void test_load_missing() {
    UC uc; uc.validate();
    auto r = rs64::video::load(uc, "does_not_exist_video.json");
    CHECK(r.loaded == false);
    CHECK(r.migrated == false);
}

static void test_load_friendly() {
    UC uc; uc.validate();
    std::string p = write_tmp("tmp_friendly_video.json",
        R"({"schema":2,"drawDistance":1.0,"hudPlacement":0.0,"terrainTessellation":4,"widescreen":true,"resolutionScale":"auto"})");
    auto r = rs64::video::load(uc, p);
    CHECK(r.loaded == true);
    CHECK(r.migrated == false);
    CHECK(uc.aspectRatio == UC::AspectRatio::Expand);
    CHECK(uc.resolution == UC::Resolution::WindowIntegerScale);
    std::remove(p.c_str());
}

static void test_load_legacy_migrates() {
    UC uc; uc.validate();
    std::string p = write_tmp("tmp_legacy_video.json",
        R"({"aspectRatio":"Expand","resolution":"Original"})");
    auto r = rs64::video::load(uc, p);
    CHECK(r.loaded == true);
    CHECK(r.migrated == true);
    CHECK(uc.aspectRatio == UC::AspectRatio::Expand);
    std::remove(p.c_str());
}

static void test_keep_cutscene_default_and_roundtrip() {
    rs64::video::set_keep_cutscene_draw_distance(true);
    UC uc; uc.validate();
    json j = rs64::video::to_friendly(uc);
    CHECK(j.value("keepCutsceneDrawDistance", false) == true);
    json in = { {"schema", 2}, {"drawDistance", 1.5}, {"keepCutsceneDrawDistance", false} };
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::keep_cutscene_draw_distance() == false);
    json out = rs64::video::to_friendly(uc);
    CHECK(out.value("keepCutsceneDrawDistance", true) == false);
    rs64::video::set_keep_cutscene_draw_distance(true);
    rs64::video::set_draw_distance(1.0f);
}

// RecompLauncher's Discord status setting: on by default, and "discordStatus": false turns it off.
static void test_discord_status_default_and_roundtrip() {

    UC uc;

    uc.validate();

    CHECK(rs64::video::to_friendly(uc).value("discordStatus", false) == true);

    rs64::video::apply_friendly(uc, json{ {"discordStatus", false} });

    CHECK(!rs64::video::discord_status());
    CHECK(rs64::video::to_friendly(uc).value("discordStatus", true) == false);

    rs64::video::set_discord_status(true);
}

// RecompLauncher's master volume: a percent, 100 by default, clamped to 0-100.
static void test_master_volume_default_clamp_and_roundtrip() {

    UC uc;

    uc.validate();

    CHECK(rs64::video::to_friendly(uc).value("masterVolume", 0.0f) == 100.0f);

    rs64::video::apply_friendly(uc, json{ {"masterVolume", 40} });

    CHECK(rs64::video::master_volume() == 40.0f);
    CHECK(rs64::video::to_friendly(uc).value("masterVolume", 0.0f) == 40.0f);

    rs64::video::set_master_volume(250.0f);

    CHECK(rs64::video::master_volume() == 100.0f);
}


static void test_sound_settings_written_only_once_given() {

    UC uc;

    uc.validate();
    rs64::video::apply_friendly(uc, json::object());

    CHECK(!rs64::video::sound_settings_saved());
    CHECK(!rs64::video::to_friendly(uc).contains("musicVolume"));
    CHECK(!rs64::video::to_friendly(uc).contains("stereo"));
    CHECK(!rs64::video::to_friendly(uc).contains("surround"));
    CHECK(!rs64::video::surround());

    rs64::video::apply_friendly(uc, json{ {"surround", true} });

    CHECK(rs64::video::sound_settings_saved());
    CHECK(rs64::video::surround());
    CHECK(rs64::video::to_friendly(uc).value("surround", false));

    rs64::video::set_surround(false);
    rs64::video::set_sound_settings_saved(false);

    rs64::video::apply_friendly(uc, json{ {"speechVolume", 30}, {"stereo", false} });

    const json j = rs64::video::to_friendly(uc);

    CHECK(rs64::video::sound_settings_saved());
    CHECK(rs64::video::game_volume(2) == 30.0f);
    CHECK(j.value("speechVolume", 0.0f) == 30.0f);
    CHECK(j.value("musicVolume", 0.0f) == 100.0f);
    CHECK(j.value("stereo", true) == false);
    CHECK(j.value("subtitles", true) == false);

    rs64::video::set_game_volume(0, -5.0f);

    CHECK(rs64::video::game_volume(0) == 0.0f);

    rs64::video::set_game_volume(0, 100.0f);
    rs64::video::set_game_volume(2, 100.0f);
    rs64::video::set_stereo(true);
    rs64::video::apply_friendly(uc, json::object());
}

static void test_hdr_defaults_and_roundtrip() {

    UC uc;

    uc.validate();

    const json d = rs64::video::to_friendly(uc);

    CHECK(d.value("hdrOutput", true) == false);
    CHECK(d.value("hdrPaperWhite", -1.0f) == 0.0f);
    CHECK(d.value("hdrPeak", -1.0f) == 0.0f);
    CHECK(d.value("hdrBoost", -1.0f) == 0.0f);

    rs64::video::apply_friendly(uc, json{ {"hdrOutput", true}, {"hdrPaperWhite", 250}, {"hdrPeak", 800}, {"hdrBoost", 40} });

    const json j = rs64::video::to_friendly(uc);

    CHECK(rs64::video::hdr_output());
    CHECK(j.value("hdrOutput", false) == true);
    CHECK(j.value("hdrPaperWhite", 0.0f) == 250.0f);
    CHECK(j.value("hdrPeak", 0.0f) == 800.0f);
    CHECK(j.value("hdrBoost", 0.0f) == 40.0f);

    rs64::video::apply_friendly(uc, json{ {"hdrOutput", false}, {"hdrPaperWhite", 0}, {"hdrPeak", 0}, {"hdrBoost", 0} });
}

static void test_hdr_clamps() {

    rs64::video::set_hdr_paper_white(50.0f);
    CHECK(rs64::video::hdr_paper_white() == 80.0f);
    rs64::video::set_hdr_paper_white(999.0f);
    CHECK(rs64::video::hdr_paper_white() == 400.0f);
    rs64::video::set_hdr_paper_white(0.0f);
    CHECK(rs64::video::hdr_paper_white() == 0.0f);

    rs64::video::set_hdr_peak(100.0f);
    CHECK(rs64::video::hdr_peak() == 400.0f);
    rs64::video::set_hdr_peak(9000.0f);
    CHECK(rs64::video::hdr_peak() == 4000.0f);
    rs64::video::set_hdr_peak(0.0f);
    CHECK(rs64::video::hdr_peak() == 0.0f);

    rs64::video::set_hdr_boost(-5.0f);
    CHECK(rs64::video::hdr_boost() == 0.0f);
    rs64::video::set_hdr_boost(150.0f);
    CHECK(rs64::video::hdr_boost() == 100.0f);
    rs64::video::set_hdr_boost(0.0f);
}

static void test_texture_dump_turns_on_inspector() {

    UC uc;

    uc.validate();
    set_env("ROGUESQ_HLE_DEV_MODE", nullptr);
    set_env("ROGUESQ_TEXTURE_DUMP_DIR", nullptr);
    uc.developerMode = false;
    rs64::video::apply_env_overrides(uc);
    CHECK(!uc.developerMode);

    set_env("ROGUESQ_TEXTURE_DUMP_DIR", "my-dump");
    rs64::video::apply_env_overrides(uc);
    CHECK(uc.developerMode);

    set_env("ROGUESQ_HLE_DEV_MODE", "0");
    rs64::video::apply_env_overrides(uc);
    CHECK(!uc.developerMode);

    set_env("ROGUESQ_HLE_DEV_MODE", nullptr);
    set_env("ROGUESQ_TEXTURE_DUMP_DIR", nullptr);
}

static void test_hdr_env_override_not_saved() {

    UC uc;

    uc.validate();
    rs64::video::set_hdr_output(false);
    set_env("ROGUESQ_HDR_OUTPUT", "1");
    rs64::video::apply_env_overrides(uc);

    CHECK(rs64::video::hdr_output());
    CHECK(rs64::video::to_friendly(uc).value("hdrOutput", true) == false);

    set_env("ROGUESQ_HDR_OUTPUT", nullptr);
    rs64::video::set_hdr_output(false);

    CHECK(!rs64::video::hdr_output());
}

static void test_legacy_terrain_default_and_roundtrip() {
    rs64::video::set_legacy_terrain(false);
    UC uc; uc.validate();
    json j = rs64::video::to_friendly(uc);
    CHECK(j.value("legacyTerrain", true) == false);
    json in = { {"schema", 2}, {"drawDistance", 1.0}, {"legacyTerrain", true} };
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::legacy_terrain() == true);
    CHECK(rs64::video::to_friendly(uc).value("legacyTerrain", false) == true);
    rs64::video::set_legacy_terrain(false);
}

static void test_terrain_tessellation_default_clamp_and_roundtrip() {
    UC uc; uc.validate();
    CHECK(rs64::video::to_friendly(uc).value("terrainTessellation", 0) == 4);

    json in = { {"schema", 2}, {"drawDistance", 1.0}, {"terrainTessellation", 2} };
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::terrain_tessellation() == 2);
    CHECK(rs64::video::to_friendly(uc).value("terrainTessellation", 0) == 2);

    in["terrainTessellation"] = 99;
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::terrain_tessellation() == 8);

    in["terrainTessellation"] = 0;
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::terrain_tessellation() == 1);

    in["terrainTessellation"] = "many";
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::terrain_tessellation() == 1);
    rs64::video::set_terrain_tessellation(4);
}

// Legacy terrain caps the draw distance at 1.3: switching it on clamps the saved value, values set while it is on are clamped, and a file with
// both keys loads capped. Off, the range is 1 to 8.
static void test_legacy_terrain_caps_draw_distance() {
    rs64::video::set_legacy_terrain(false);
    rs64::video::set_draw_distance(8.0f);
    CHECK(rs64::video::draw_distance() == 8.0f);
    rs64::video::set_draw_distance(20.0f);
    CHECK(rs64::video::draw_distance() == rs64::video::kDrawDistanceMax);
    rs64::video::set_draw_distance(4.0f);
    rs64::video::set_legacy_terrain(true);
    CHECK(rs64::video::draw_distance() == rs64::video::kLegacyTerrainDrawDistanceMax);
    CHECK(rs64::video::draw_distance_max() == rs64::video::kLegacyTerrainDrawDistanceMax);
    rs64::video::set_draw_distance(6.0f);
    CHECK(rs64::video::draw_distance() == rs64::video::kLegacyTerrainDrawDistanceMax);
    rs64::video::set_draw_distance(1.25f);
    CHECK(rs64::video::draw_distance() == 1.25f);
    rs64::video::set_legacy_terrain(false);
    UC uc; uc.validate();
    json in = { {"schema", 2}, {"drawDistance", 6.0}, {"legacyTerrain", true} };
    rs64::video::apply_friendly(uc, in);
    CHECK(rs64::video::draw_distance() == rs64::video::kLegacyTerrainDrawDistanceMax);
    rs64::video::set_legacy_terrain(false);
    rs64::video::set_draw_distance(1.0f);
}

static void test_keep_cutscene_absent_key_not_migrated() {
    rs64::video::set_keep_cutscene_draw_distance(true);
    UC uc; uc.validate();
    std::string p = write_tmp("tmp_nokey_video.json", R"({"schema":2,"drawDistance":1.3,"hudPlacement":0.0,"terrainTessellation":4})");
    auto r = rs64::video::load(uc, p);
    CHECK(r.loaded == true);
    CHECK(r.migrated == false);
    CHECK(rs64::video::keep_cutscene_draw_distance() == true);
    std::remove(p.c_str());
    rs64::video::set_draw_distance(1.0f);
}

// hudPlacement is clamped to 0..1, round-trips, and a file without it is rewritten so the key shows up.
static void test_hud_placement() {
    UC uc; uc.validate();
    CHECK(rs64::video::to_friendly(uc).value("hudPlacement", -1.0f) == 0.0f);
    rs64::video::apply_friendly(uc, json{ {"schema", 2}, {"hudPlacement", 0.5} });
    CHECK(rs64::video::hud_placement() == 0.5f);
    CHECK(rs64::video::to_friendly(uc).value("hudPlacement", -1.0f) == 0.5f);
    rs64::video::set_hud_placement(3.0f);
    CHECK(rs64::video::hud_placement() == 1.0f);
    rs64::video::set_hud_placement(-1.0f);
    CHECK(rs64::video::hud_placement() == 0.0f);
    std::string p = write_tmp("tmp_nohud_video.json", R"({"schema":2,"drawDistance":1.0})");
    CHECK(rs64::video::load(uc, p).migrated == true);
    std::remove(p.c_str());
}

// HUD LAYOUT: each group's move and size round-trips, is clamped, and resets.
static void test_hud_layout() {

    UC uc; uc.validate();

    CHECK(rs64::video::to_friendly(uc).value("hudRadarSize", -1.0f) == 1.0f);
    rs64::video::apply_friendly(uc, json{ {"schema", 2}, {"hudRadarX", -40}, {"hudSecondaryY", 900}, {"hudLivesSize", 9} });
    CHECK(rs64::video::hud_place(rs64::hud::kRadar).x == -40.0f);
    CHECK(rs64::video::hud_place(rs64::hud::kSecondary).y == 448.0f);
    CHECK(rs64::video::hud_place(rs64::hud::kLives).scale == 2.0f);
    CHECK(rs64::hud::is_default(rs64::video::hud_place(rs64::hud::kHealth)));
    CHECK(rs64::video::to_friendly(uc).value("hudRadarX", 0.0f) == -40.0f);
    rs64::video::reset_hud_places();
    CHECK(rs64::hud::is_default(rs64::video::hud_place(rs64::hud::kRadar)));
}

static void test_fullscreen_roundtrip_and_peek() {
    rs64::video::set_fullscreen(false);
    UC uc; uc.validate();
    CHECK(rs64::video::to_friendly(uc).value("fullscreen", true) == false);
    std::string p = write_tmp("tmp_fullscreen_video.json", R"({"schema":2,"drawDistance":1.0,"fullscreen":true})");
    CHECK(rs64::video::peek_fullscreen(p) == true);
    CHECK(rs64::video::fullscreen() == false);
    auto r = rs64::video::load(uc, p);
    CHECK(r.loaded == true);
    CHECK(rs64::video::fullscreen() == true);
    CHECK(rs64::video::to_friendly(uc).value("fullscreen", false) == true);
    std::remove(p.c_str());
    CHECK(rs64::video::peek_fullscreen(p) == false);
    rs64::video::set_fullscreen(false);

    // The env pin survives a config load and is never saved; a player toggle clears it.
    rs64::video::pin_fullscreen(true);
    p = write_tmp("tmp_fullscreen_video.json", R"({"schema":2,"drawDistance":1.0,"fullscreen":false})");
    rs64::video::load(uc, p);
    std::remove(p.c_str());
    CHECK(rs64::video::fullscreen() == true);
    CHECK(rs64::video::to_friendly(uc).value("fullscreen", true) == false);
    rs64::video::set_fullscreen(false);
    CHECK(rs64::video::fullscreen() == false);
}

static void test_language_code_roundtrip() {
    UC uc; uc.validate();
    rs64::video::set_language("");
    CHECK(!rs64::video::to_friendly(uc).contains("language"));
    std::string p = write_tmp("tmp_language_video.json", R"({"schema":2,"drawDistance":1.0,"language":"ja"})");
    rs64::video::load(uc, p);
    std::remove(p.c_str());
    CHECK(rs64::video::language() == "ja");
    CHECK(rs64::video::to_friendly(uc).value("language", std::string{}) == "ja");

    // The env pin wins live and is never saved; a menu pick clears it.
    rs64::video::pin_language("de");
    CHECK(rs64::video::language() == "de");
    CHECK(rs64::video::to_friendly(uc).value("language", std::string{}) == "ja");
    rs64::video::set_language("fr");
    CHECK(rs64::video::language() == "fr");
    rs64::video::set_language("");
}

static void test_effective_draw_distance() {
    using rs64::video::effective_draw_distance;
    CHECK(effective_draw_distance(2.0f, false) == 2.0f);
    CHECK(effective_draw_distance(2.0f, true) == 1.0f);
    CHECK(effective_draw_distance(1.0f, false) == 1.0f);
}

// rayTracing: the file round-trips the player's setting; an env var pins the live switch but never leaks into the file.
static void test_ray_tracing_settings() {
    using rs64lights::Feature;
    set_env("ROGUESQ_RT_FOG_SHAFTS", "1");
    UC uc; uc.validate();
    json j = rs64::video::to_friendly(uc);
    CHECK(j.contains("rayTracing"));
    CHECK(j["rayTracing"]["lights"] == false && j["rayTracing"]["shadows"] == false && j["rayTracing"]["softShadows"] == true);
    rs64::video::apply_friendly(uc, json{{"rayTracing", {{"lights", true}, {"shadows", true}, {"fogShafts", false}}}});
    CHECK(rs64lights::feature(Feature::Lights) && rs64lights::feature(Feature::Shadows));
    CHECK(rs64lights::feature(Feature::FogShafts));
    j = rs64::video::to_friendly(uc);
    CHECK(j["rayTracing"]["lights"] == true && j["rayTracing"]["fogShafts"] == false);
    rs64::video::set_rt_setting(Feature::Shadows, false);
    CHECK(!rs64lights::feature(Feature::Shadows) && (rs64::video::to_friendly(uc)["rayTracing"]["shadows"] == false));
    j = rs64::video::to_friendly(uc);
    CHECK(j["rayTracing"]["ambientOcclusion"] == false && j["rayTracing"]["globalIllumination"] == false && j["rayTracing"]["reflections"] == false);
    rs64::video::apply_friendly(uc, json{{"rayTracing", {{"ambientOcclusion", true}}}});
    CHECK(rs64lights::feature(Feature::AmbientOcclusion));
    set_env("ROGUESQ_RT_FOG_SHAFTS", nullptr);
    CHECK(j["rayTracing"]["lightLimits"]["engines"] == 12 && j["rayTracing"]["lightLimits"]["lasersMax"] == 8);
    rs64::video::apply_friendly(uc, json{{"rayTracing", {{"lightLimits", {{"effects", 20}, {"lasersMax", 2}, {"models", 999}}}}}});
    CHECK(rs64lights::priorityShare(5) == 20 && rs64lights::config().maxProjectileLights == 2);
    CHECK(rs64lights::priorityShare(3) == rs64lights::MaxLights);
    j = rs64::video::to_friendly(uc);
    CHECK(j["rayTracing"]["lightLimits"]["effects"] == 20 && j["rayTracing"]["lightLimits"]["lasersMax"] == 2);
    rs64::video::apply_friendly(uc, json{{"rayTracing", {{"lightLimits", {{"effects", 10}, {"lasersMax", 8}, {"models", 6}}}}}});
}

static void test_aa_presets() {
    UC uc; uc.validate();
    rs64::video::apply_aa_preset(uc, 3);
    CHECK(uc.antialiasing == UC::Antialiasing::MSAA4X && uc.downsampleMultiplier == 1 && !uc.fxaa);
    CHECK(rs64::video::aa_preset(uc) == 3);
    rs64::video::apply_aa_preset(uc, 1);
    CHECK(uc.antialiasing == UC::Antialiasing::None && uc.fxaa);
    rs64::video::apply_aa_preset(uc, 6);
    CHECK(uc.antialiasing == UC::Antialiasing::None && uc.downsampleMultiplier == 4 && !uc.fxaa);
    uc.antialiasing = UC::Antialiasing::MSAA4X;
    uc.downsampleMultiplier = 2;
    CHECK(rs64::video::aa_preset(uc) == -1);
}

static void test_resolution_and_upscale_choices() {
    UC uc; uc.validate();
    rs64::video::apply_resolution_choice(uc, 0);
    CHECK(uc.resolution == UC::Resolution::WindowIntegerScale);
    CHECK(rs64::video::resolution_choice(uc) == 0);
    rs64::video::apply_resolution_choice(uc, 1);
    CHECK(uc.resolution == UC::Resolution::Original);
    rs64::video::apply_resolution_choice(uc, 3);
    CHECK(uc.resolution == UC::Resolution::Manual && uc.resolutionMultiplier == 3.0);
    CHECK(rs64::video::resolution_choice(uc) == 3);
    rs64::video::apply_upscale_choice(uc, 1);
    CHECK(uc.filtering == UC::Filtering::Linear);
    CHECK(rs64::video::upscale_choice(uc) == 1);
    json j = rs64::video::to_friendly(uc);
    CHECK(j["advanced"].value("filtering", std::string()) == "Linear");
}

static void test_target_display_roundtrip() {
    UC u2; u2.validate();
    rs64::video::apply_friendly(u2, json{{"frameInterpolation", false}, {"targetFramerate", "display"}});
    CHECK(u2.refreshRate == UC::RefreshRate::Original);
    CHECK(rs64::video::to_friendly(u2)["targetFramerate"] == "display");
    CHECK(rs64::video::to_friendly(u2)["frameInterpolation"] == false);
    rs64::video::apply_friendly(u2, json{{"frameInterpolation", true}});
    CHECK(u2.refreshRate == UC::RefreshRate::Original);
    rs64::video::apply_friendly(u2, json{{"targetFramerate", 120}, {"frameInterpolation", true}});
    CHECK(u2.refreshRate == UC::RefreshRate::Original && u2.refreshRateTarget == 120);
    CHECK(rs64::video::to_friendly(u2)["targetFramerate"] == 120);
    rs64::video::apply_friendly(u2, json{{"targetFramerate", 60}, {"frameInterpolation", true}});
    CHECK(u2.refreshRate == UC::RefreshRate::Manual);
    rs64::video::apply_friendly(u2, json{{"targetFramerate", 72}, {"frameInterpolation", true}});
    CHECK(u2.refreshRate == UC::RefreshRate::Original);
    rs64::video::apply_friendly(u2, json{{"targetFramerate", 30}, {"frameInterpolation", true}});
    CHECK(u2.refreshRate == UC::RefreshRate::Manual);

    UC u3; u3.validate();
    rs64::video::apply_friendly(u3, json{{"advanced", {{"refreshRate", UC::RefreshRate::Display}}}});
    CHECK(rs64::video::to_friendly(u3)["frameInterpolation"] == false);
    CHECK(rs64::video::to_friendly(u3)["targetFramerate"] == "display");
    CHECK(!rs64::video::to_friendly(u3)["advanced"].contains("refreshRate"));
    rs64::video::apply_friendly(u3, json{{"targetFramerate", 60}});
}

static void test_custom_aa_steps_to_fxaa() {
    UC uc; uc.validate();
    uc.antialiasing = UC::Antialiasing::MSAA4X;
    uc.downsampleMultiplier = 2;
    rs64::video::apply_pending(uc);
    CHECK(rs64::video::display_value(rs64::video::Display::AntiAliasing) == -1);
    rs64::video::step_display(rs64::video::Display::AntiAliasing);
    rs64::video::apply_pending(uc);
    CHECK(rs64::video::aa_preset(uc) == 1);
}

// A demo interpolates with interpolation off, and the menu copy and the saved setting stay off.
static void test_demo_interpolation() {

    UC uc;

    uc.validate();
    uc.refreshRate = UC::RefreshRate::Original;
    rs64::video::apply_pending(uc);

    CHECK(rs64::video::apply_pending(uc, true).changed);
    CHECK(uc.refreshRate != UC::RefreshRate::Original);
    CHECK(rs64::video::demo_interpolating());
    CHECK(!rs64::video::apply_pending(uc, true).changed);
    CHECK(!rs64::video::frame_interpolation_on());

    CHECK(rs64::video::apply_pending(uc, false).changed);
    CHECK(uc.refreshRate == UC::RefreshRate::Original);
    CHECK(!rs64::video::demo_interpolating());

    uc.refreshRate = UC::RefreshRate::Manual;
    rs64::video::apply_pending(uc);
    CHECK(!rs64::video::apply_pending(uc, true).changed);
    CHECK(!rs64::video::demo_interpolating());
}

// Stepping TARGET FPS from 60 to a rate above 60 (or DISPLAY) drops interpolation.
static void test_target_step_drops_interpolation() {

    UC uc;

    uc.validate();
    uc.refreshRate = UC::RefreshRate::Manual;
    uc.refreshRateTarget = 60;
    rs64::video::apply_pending(uc);

    rs64::video::step_display(rs64::video::Display::TargetFps);
    rs64::video::apply_pending(uc);

    CHECK(uc.refreshRate == UC::RefreshRate::Original);
}

// The V-SYNC and TRIPLE BUFFERING rows flip the live config and save under their friendly keys.
static void test_vsync_and_triple_buffering_toggles() {

    using rs64::video::Display;

    UC uc;

    uc.validate();
    uc.vsync = false;
    uc.displayBuffering = UC::DisplayBuffering::Triple;
    rs64::video::apply_pending(uc);

    CHECK(rs64::video::display_value(Display::VSync) == 0);
    CHECK(rs64::video::display_value(Display::TripleBuffering) == 1);

    rs64::video::step_display(Display::VSync);
    rs64::video::step_display(Display::TripleBuffering);
    rs64::video::apply_pending(uc);

    CHECK(uc.vsync);
    CHECK(uc.displayBuffering == UC::DisplayBuffering::Double);
    CHECK(rs64::video::to_friendly(uc)["vsync"] == true);
    CHECK(rs64::video::to_friendly(uc)["tripleBuffering"] == false);
}

// The RENDERER choices include D3D11, which only Windows builds have.
static void test_graphics_api_cycle() {
    if (!UC::isGraphicsAPISupported(UC::GraphicsAPI::D3D11))
    {
        return;
    }

    using rs64::video::Display;
    UC uc; uc.validate();
    rs64::video::apply_friendly(uc, json{{"graphicsAPI", "d3d10"}});
    rs64::video::apply_pending(uc);
    CHECK(rs64::video::display_label(Display::GraphicsApi, rs64::video::display_value(Display::GraphicsApi)) == "D3D11");

    rs64::video::step_display(Display::GraphicsApi);
    rs64::video::apply_pending(uc);
    CHECK(uc.graphicsAPI == UC::GraphicsAPI::Automatic);
    CHECK(rs64::video::to_friendly(uc)["graphicsAPI"] == "auto");

    rs64::video::step_display(Display::GraphicsApi);
    rs64::video::apply_pending(uc);
    CHECK(rs64::video::to_friendly(uc)["graphicsAPI"] == "vulkan");

    rs64::video::step_display(Display::GraphicsApi);
    rs64::video::step_display(Display::GraphicsApi);
    rs64::video::apply_pending(uc);
    CHECK(rs64::video::to_friendly(uc)["graphicsAPI"] == "d3d11");
}

// The file and ROGUESQ_GFX_API read the same names; an unknown env value leaves the setting alone. A name the platform lacks saves as auto.
static void test_graphics_api_names() {

    struct Name { const char* name; UC::GraphicsAPI api; };

    UC uc;

    uc.validate();

    for (const Name& n : { Name{ "auto", UC::GraphicsAPI::Automatic }, Name{ "vulkan", UC::GraphicsAPI::Vulkan }, Name{ "d3d12", UC::GraphicsAPI::D3D12 },
                           Name{ "d3d11", UC::GraphicsAPI::D3D11 }, Name{ "d3d10", UC::GraphicsAPI::D3D11 } })
    {
        rs64::video::apply_friendly(uc, json{{"graphicsAPI", n.name}});
        CHECK(rs64::video::to_friendly(uc)["graphicsAPI"] == (UC::isGraphicsAPISupported(n.api) ? n.name : "auto"));
    }

    set_env("ROGUESQ_GFX_API", "metal");
    rs64::video::apply_env_overrides(uc);
    CHECK(uc.graphicsAPI == UC::GraphicsAPI::Metal);
    CHECK(rs64::video::d3d10() == false);

    set_env("ROGUESQ_GFX_API", "d3d10");
    rs64::video::apply_env_overrides(uc);
    CHECK(uc.graphicsAPI == UC::GraphicsAPI::D3D11);
    CHECK(rs64::video::d3d10() == true);

    set_env("ROGUESQ_GFX_API", "bogus");
    rs64::video::apply_env_overrides(uc);
    CHECK(uc.graphicsAPI == UC::GraphicsAPI::D3D11);

    set_env("ROGUESQ_GFX_API", nullptr);
    rs64::video::set_d3d10(false);
}

// A value of the wrong type is skipped on its own: the keys around it still load.
static void test_wrong_types_skipped() {

    UC uc;

    uc.validate();
    uc.vsync = false;
    uc.fxaa = false;

    const bool fxaa_before = uc.fxaa;

    rs64::video::apply_friendly(uc, json{{"vsync", true}, {"fxaa", "yes"}, {"antialiasing", "4"},
                                         {"widescreen", 1}, {"graphicsAPI", 5}, {"ssaa", 2},
                                         {"advanced", {{"upscale2D", "x"}}}});
    CHECK(uc.vsync == true);
    CHECK(uc.fxaa == fxaa_before);
    CHECK(uc.downsampleMultiplier == 2);

    rs64::video::set_draw_distance(1.5f);
    rs64::video::set_terrain_tessellation(4);
    rs64::video::set_vr_mode(false);
    rs64::video::apply_friendly(uc, json{{"drawDistance", true}, {"terrainTessellation", 2}, {"vrMode", 1}});
    CHECK(rs64::video::draw_distance() == 1.5f);
    CHECK(rs64::video::terrain_tessellation() == 2);
    CHECK(rs64::video::vr_mode() == false);
    rs64::video::set_draw_distance(1.0f);
    rs64::video::set_terrain_tessellation(4);
}

int main() {
    test_wrong_types_skipped();
    test_demo_interpolation();
    test_target_step_drops_interpolation();
    test_vsync_and_triple_buffering_toggles();
    test_graphics_api_cycle();
    test_graphics_api_names();
    test_custom_aa_steps_to_fxaa();
    test_aa_presets();
    test_resolution_and_upscale_choices();
    test_target_display_roundtrip();
    test_ray_tracing_settings();
    test_keep_cutscene_default_and_roundtrip();
    test_discord_status_default_and_roundtrip();
    test_master_volume_default_clamp_and_roundtrip();
    test_sound_settings_written_only_once_given();
    test_hdr_defaults_and_roundtrip();
    test_hdr_clamps();
    test_hdr_env_override_not_saved();
    test_texture_dump_turns_on_inspector();
    test_keep_cutscene_absent_key_not_migrated();
    test_legacy_terrain_default_and_roundtrip();
    test_terrain_tessellation_default_clamp_and_roundtrip();
    test_legacy_terrain_caps_draw_distance();
    test_fullscreen_roundtrip_and_peek();
    test_hud_placement();
    test_hud_layout();
    test_language_code_roundtrip();
    test_effective_draw_distance();
    test_to_friendly_basic();
    test_to_friendly_mapping();
    test_to_friendly_thirdstate_to_advanced();
    test_apply_basic();
    test_single_aa();
    test_ssaa_cap_menu();
    test_d3d10_roundtrip();
    test_apply_resolution_number();
    test_advanced_wins();
    test_roundtrip();
    test_load_missing();
    test_load_friendly();
    test_load_legacy_migrates();
    if (g_fail == 0) std::fprintf(stderr, "ALL TESTS PASSED\n");
    return g_fail == 0 ? 0 : 1;
}
