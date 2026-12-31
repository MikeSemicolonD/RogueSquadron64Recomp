#ifndef RS64_VIDEO_CONFIG_H
#define RS64_VIDEO_CONFIG_H

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "common/rt64_user_configuration.h"
#include "game/hud_layout.h"
#include "hle/rt64_rs64_hud.h"
#include "hle/rt64_rs64_lights.h"
#include "json/json.hpp"

namespace rs64::video {

struct LoadResult {
    bool loaded = false;    // a file was present and parsed
    bool migrated = false;  // the file was legacy raw and should be rewritten friendly
};

// Friendly JSON -> uc. Applies present friendly keys, then "advanced" raw
// overrides (which win), then uc.validate(). Absent keys leave uc untouched.
void apply_friendly(RT64::UserConfiguration& uc, const nlohmann::json& j);

// uc -> friendly JSON. Fields no friendly key can represent go into "advanced",
// so the round-trip is lossless against a matching baseline.
nlohmann::json to_friendly(const RT64::UserConfiguration& uc);

// The ROGUESQ_* display overrides (MSAA, resolution, filtering, interpolation, graphics API, ...) applied over the loaded config.
void apply_env_overrides(RT64::UserConfiguration& uc);

// Draw distance multiplier ("drawDistance" in roguesq_video.json), host-side and not part of RT64's config. Read live by the draw-distance hooks.
constexpr float kDrawDistanceMin = 1.0f;
constexpr float kDrawDistanceMax = 8.0f;
float draw_distance();
void set_draw_distance(float mult);

// The game's own terrain instead of RT64's whole-map pass ("legacyTerrain", default off; ROGUESQ_F5_STATIC_TERRAIN overrides). Its grid breaks up
// past kLegacyTerrainDrawDistanceMax, so turning it on clamps the saved draw distance and set_draw_distance clamps to draw_distance_max().
constexpr float kLegacyTerrainDrawDistanceMax = 1.3f;
bool legacy_terrain();
void set_legacy_terrain(bool on);
float draw_distance_max();

// Terrain pass quads per height sample at full detail ("terrainTessellation", default 4, 2 on Android; ROGUESQ_F5_STATIC_TERRAIN_SUB overrides). Applies live.
constexpr int kTerrainTessellationMin = 1;
constexpr int kTerrainTessellationMax = 8;
int terrain_tessellation();
void set_terrain_tessellation(int quads);

// Where widescreen puts the edge HUD ("hudPlacement" in roguesq_video.json): 0 = the original 4:3 spots, 1 = the screen edges. Applies live.
float hud_placement();
void set_hud_placement(float placement);

// Where the player moved a HUD group (rs64::hud::Group) on the HUD LAYOUT page ("hudRadarX", "hudRadarY", "hudRadarSize", ...; default 0, 0, 1). Applies live.
rs64::hud::Place hud_place(int group);
void set_hud_place(int group, rs64::hud::Place place);
void reset_hud_places();

// The TARGET FPS setting in frames a second; display_hz when it is set to DISPLAY.
int target_fps(int display_hz);

// Cutscenes keep the view distance the game sets per shot ("keepCutsceneDrawDistance", default on); ROGUESQ_CINE_DRAW_DIST overrides.
bool keep_cutscene_draw_distance();
void set_keep_cutscene_draw_distance(bool on);

// Boot straight to the main menu past the logos, intro and title ("skipIntro", default off).
bool skip_intro();
void set_skip_intro(bool on);

// START skips any cutscene and opening crawl, seen or not ("skipAnyCutscene", default off).
bool skip_any_cutscene();
void set_skip_any_cutscene(bool on);

// The flight view a craft starts a mission in ("startView", the game's view index: 0 cockpit, 1 close, 2 standard, 3 far, 4 farthest; default 2).
constexpr int kStandardView = 2;
constexpr int kViewCount = 5;
int start_view();
void set_start_view(int view);

// The craft banks into a stick turn as the game does ("autoBank", default on); off turns flat, and R still rolls.
bool auto_bank();
void set_auto_bank(bool on);

// Shows the mission and craft on the player's Discord profile while the discord-status mod is on ("discordStatus", default on).
bool discord_status();
void set_discord_status(bool on);

// Master volume in percent over the game's own sliders ("masterVolume", 0-100, default 100); ROGUESQ_AUDIO_GAIN overrides.
float master_volume();
void set_master_volume(float percent);

// The game's SOUND SETTINGS: "musicVolume", "soundFxVolume", "speechVolume" (channels 0-2, percent), "subtitles", "stereo". The game takes them when its save loads and
// changes on its own page are saved back. sound_settings_saved() is false until the file or the game's save has given them, and only then are they written.
float game_volume(int channel);
void set_game_volume(int channel, float percent);
bool subtitles();
void set_subtitles(bool on);
bool stereo();
void set_stereo(bool on);

// "surround": SURROUND on the game's STEREO row, 4.0 output with the rear on its own speakers. The game's mono bit still wins.
bool surround();
void set_surround(bool on);
bool sound_settings_saved();
void set_sound_settings_saved(bool on);

// HDR output ("hdrOutput", read at launch; ROGUESQ_HDR_OUTPUT pins it for the run without saving). Paper white 80-400 nits and peak 400-4000 nits, 0 = automatic
// (Windows' SDR brightness, the monitor's peak); boost 0-100 percent.
bool hdr_output();
void set_hdr_output(bool on);
float hdr_paper_white();
void set_hdr_paper_white(float nits);
float hdr_peak();
void set_hdr_peak(float nits);
float hdr_boost();
void set_hdr_boost(float percent);

// Start in a VR headset ("vrMode", default off; ROGUESQ_VR / --vr force it on). Read once at launch: VR picks the GPU before RT64 starts.
bool vr_mode();
void set_vr_mode(bool on);

// The player's size in VR, one per kind of scene: missions ("vrScale", default 8), the menus' 3D scenes such as the hangar ("vrScaleMenus") and
// cutscenes and the opening crawl ("vrScaleCutscenes"), default 4 and 2. Bigger makes the world look smaller. Set in the headset with the right thumbstick when ROGUESQ_VR_RESIZE is on.
enum class VrScene { Missions, Menus, Cutscenes };

// The scene kind of a loaded overlay (0 mission, 1 menu, 2 cinematic).
VrScene vr_scene_of_overlay(int overlay);
float vr_scale(VrScene scene);
void set_vr_scale(VrScene scene, float scale);

// RT64 copies each rendered frame back to RDRAM ("framebufferWriteback", default on; off by default on a Raspberry Pi). This game never reads them
// back, and the copy plus the GPU wait it needs cost slow GPUs about half their frame time. Applies live.
bool framebuffer_writeback();
void set_framebuffer_writeback(bool on);

// "graphicsAPI": "d3d10" is D3D11 with the device capped at feature level 10 (the path D3D10-class GPUs get).
bool d3d10();
void set_d3d10(bool on);

// Fullscreen ("fullscreen" in roguesq_video.json, default off). Alt+Enter and the menu toggle change it and the change is saved.
bool fullscreen();
void set_fullscreen(bool on);
// ROGUESQ_FULLSCREEN: overrides the live state without touching the saved setting; the next set_fullscreen clears it.
void pin_fullscreen(bool on);
// Reads only the "fullscreen" key, so the window can be created fullscreen before the full config loads.
bool peek_fullscreen(const std::string& path);

// The display settings file: roguesq_video.json in the working directory, or ROGUESQ_VIDEO_CONFIG (test runs keep their changes out of the player's file).
std::string config_path();

// Game text language code ("language" in roguesq_video.json: a built-in "en" / "de" / "fr" or a language mod's code; "" = unset, the game's own choice). OPTIONS > LANGUAGE saves it.
std::string language();
void set_language(const std::string& code);
// ROGUESQ_LANGUAGE: overrides the live language without touching the saved setting; the next set_language clears it.
void pin_language(const std::string& code);

// Texture pack ("texturePack" in roguesq_video.json: a pack's file name in the texture packs folder, "" = none; unset = the folder's first pack).
std::optional<std::string> texture_pack();
void set_texture_pack(const std::string& name);

// Ray-tracing switches ("rayTracing" in roguesq_video.json: lights, shadows, softShadows, fogShafts; default off, soft on). The stored setting is the
// player's; setting it also flips the live RT64 switch unless a ROGUESQ_RT_* env var pins that switch.
bool rt_setting(rs64lights::Feature f);
void set_rt_setting(rs64lights::Feature f, bool on);

// The GPU supports ray queries (set once RT64 has a device); menus hide the ray-tracing page without it.
bool ray_query_supported();
void set_ray_query_supported(bool on);

// Menu-driven display settings. The menu reads and steps a desired copy of the RT64 fields it owns; the renderer applies it at present (apply_pending).
enum class Display { Resolution, Widescreen, AntiAliasing, FrameInterpolation, TargetFps, TextureFilter, UpscaleFilter, GraphicsApi, VSync, TripleBuffering };

// Current choice index; -1 = CUSTOM (an anti-aliasing combination matching no preset).
int display_value(Display d);
void step_display(Display d);
int display_choice_count(Display d);
// English choice text ("AUTO", "MSAA 4X", "3-POINT", "DISPLAY", "144", ...); "CUSTOM" for -1.
std::string display_label(Display d, int choice);
bool frame_interpolation_on();

// A setting read only at launch (renderer backend, VR mode) differs from the one running now.
bool restart_required();

// Choice <-> RT64 field mapping. Resolution: AUTO, 1X..4X. Anti-aliasing: OFF, FXAA, MSAA 2X/4X/8X, SSAA 2X/4X (-1 = CUSTOM). Upscale: NEAREST, LINEAR, AA PIXEL.
int aa_preset(const RT64::UserConfiguration& uc);
void apply_aa_preset(RT64::UserConfiguration& uc, int preset);
int resolution_choice(const RT64::UserConfiguration& uc);
void apply_resolution_choice(RT64::UserConfiguration& uc, int choice);
int upscale_choice(const RT64::UserConfiguration& uc);
void apply_upscale_choice(RT64::UserConfiguration& uc, int choice);

// Renderer side, once per present: copies pending menu changes into uc (and otherwise mirrors uc for the menu). msaa = call updateMultisampling; discard_fbs = updateUserConfig(true).
struct ApplyResult { bool changed = false; bool discard_fbs = false; bool msaa = false; };
// demo: an attract demo is playing. Its logic is held at 30 fps, so with interpolation off uc interpolates it up to TARGET FPS while the menu and save keep "off".
ApplyResult apply_pending(RT64::UserConfiguration& uc, bool demo = false);

// apply_pending turned interpolation on for a demo, so uc's refresh rate is not the saved one.
bool demo_interpolating();

// Refresh rates the window's display supports (ascending, distinct), for TARGET FPS.
void set_refresh_rates(std::vector<int> hz);

// RT64's resolution multiplier before SSAA; the ANTI-ALIASING choice shows and offers only the SSAA steps its cap renders (RT64::rs64CappedSsaa).
void set_ssaa_base(float scale);

// The draw distance multiplier; 1.0 while the game owns the view. Taloraan's cloud floor keeps the stock fog in the renderer (f5_cloud_floor_fog).
float effective_draw_distance(float setting, bool game_view);

// Seed uc with the baseline before calling. Reads `path`; schema>=2 -> friendly,
// otherwise legacy raw merge (migrated=true). Missing/unparseable -> loaded=false.
LoadResult load(RT64::UserConfiguration& uc, const std::string& path);

} // namespace rs64::video

#endif
