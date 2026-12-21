#include "input/input_host.h"
#include "lockstep/lockstep_core.h"
#include "game/menus/menu_config.h"

#include <algorithm>
#include <chrono>
#include <deque>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <optional>
#include <string>
#include <thread>
#include <tuple>
#include "os_compat.h"
#include "ultramodern/ultra64.h"
#include "ultramodern/ultramodern.hpp"
#include "librecomp/game.hpp"
#include "input/rumble.h"
#include "input/touch_config.h"
#include "game/game_state.h"
#include "util/debug_logs.h"
#include "util/rdram_words.h"
#include "host_api/host_api.h"
#include "rs64_toml_hooks.h"
#include "main/main.h"
#include "game/upstream_compat.h"
#include "game/hook_helpers.h"
#include "game/nav_sequencer.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#include "video/rt64_render_context.h"
#include "video/video_config.h"
#include "video/hdr_display.h"
#include "main/crash.h"
#include "main/ui_panels.h"
#ifdef __ANDROID__
#include "main/android_host.h"
#endif

#if defined(RS64_OPENXR)
#include "video/vr_openxr.h"
#endif

using recomp::dbg::env_on;
using recomp::dbg::env_int;

extern "C" volatile uint8_t* volatile g_recomp_rdram_for_wp_raw;
namespace RT64 {
    extern std::atomic<float> presentShiftY;
}

// Fullscreen: the roguesq_video.json setting, set/toggled from any thread (menu, UI); applied on the main thread
// in poll_input via SDL_SetWindowFullscreen (RT64 resizes its swapchain off the resulting resize event).
SDL_Window* g_sdl_window = nullptr;

// The refresh rates of the display the window is on, for the menu's TARGET FPS choices.
static void publish_refresh_rates()
{

    const int disp = SDL_GetWindowDisplayIndex(g_sdl_window);
    const int n = disp >= 0 ? SDL_GetNumDisplayModes(disp) : 0;
    std::vector<int> hz;

    for (int i = 0; i < n; ++i)
    {
        SDL_DisplayMode m{};

        if (SDL_GetDisplayMode(disp, i, &m) == 0 && m.refresh_rate > 0) hz.push_back(m.refresh_rate);
    }

    SDL_DisplayMode cur{};

    if (disp >= 0 && SDL_GetCurrentDisplayMode(disp, &cur) == 0) {
        fprintf(stderr, "[display] display %d: %dx%d at %d Hz\n", disp, cur.w, cur.h, cur.refresh_rate);
    }

    rs64::video::set_refresh_rates(std::move(hz));
}

namespace rs64::app {
SDL_GameController* controller = nullptr;

// The class of the last physical input; a touch-only player counts as a gamepad.
static std::atomic<rs64::input::Device> s_last_device{rs64::input::Device::Keyboard};

rs64::input::Device last_device() {
    return s_last_device.load();
}

// The VR controllers as the game's input poll last read them, for the bindings and the rebind capture; g_vr_ok is false without a session or input focus.
static std::atomic<bool> g_vr_ok{false};
static std::atomic<uint32_t> g_vr_buttons{0};
static std::atomic<float> g_vr_x{0.0f};
static std::atomic<float> g_vr_y{0.0f};

static void poll_vr_state()
{

#if defined(RS64_OPENXR)

    static_assert((int)rs64::vr::kPadButtons == (int)rs64::input::VrButtonCount);

    rs64::vr::Pad pad;
    const bool ok = rs64::vr::poll_pad(&pad);

    // A new VR press makes VR the device the Controls screen edits.
    if (ok && (pad.held & ~g_vr_buttons.load())) {
        s_last_device.store(rs64::input::Device::Vr);
        g_cursor_hidden.store(true);
    }

    g_vr_ok.store(ok);
    g_vr_buttons.store(ok ? pad.held : 0u);
    g_vr_x.store(ok ? pad.stick_x : 0.0f);
    g_vr_y.store(ok ? pad.stick_y : 0.0f);

#endif
}

static void fill_vr_state(rs64::input::RawState& st)
{

    st.vr = g_vr_ok.load();
    st.vr_buttons = g_vr_buttons.load();
    st.vr_x = g_vr_x.load();
    st.vr_y = g_vr_y.load();
}

// Esc pressed in a pause submenu went to the game as B (pause_escape); the held key drives no binding until released.
static std::atomic<bool> s_esc_dropped{false};

// Every open gamepad; `controller` is whichever one last produced input (Steam Input / DS4Windows can expose an idle virtual pad alongside the real one).
std::vector<SDL_GameController*> g_pads;

std::atomic<bool> g_lightbar_resend{true};

// ROGUESQ_FAKE_CONTROLLER=1 — report a connected controller and feed neutral
// input even with no physical gamepad attached. Lets headless/automated runs
// pass the game's "NO CONTROLLER" gate and reach the cinematic/menu for
// screenshot + DL-dump iteration (no controller = oracle is the user otherwise).
// ROGUESQ_AUTO_START=<ms>: once past the gate, pulse START every <ms> to advance
// through prompts (0/unset = never). Self-test aid only; default OFF.
static bool fake_controller_enabled() {

    static bool s = env_on("ROGUESQ_FAKE_CONTROLLER");

    return s;
}

// ROGUESQ_INPUT_SEQ="name:holdMs:afterMs,..." — a scripted virtual-controller
// timeline injected at get_n64_input (no window focus needed, unlike SendInput).
// ROGUESQ_INPUT_DELAY=<ms> waits before the first step (default 12000, to clear boot).
// Names: start a b z l r  dup ddown dleft dright  cup cdown cleft cright; @<state id> waits for that game state.
//        up down left right (analog stick)  wait (neutral hold).
// Used for headless front-end navigation + state calibration. Default OFF.

#ifdef RS64_MCP
// The MCP press tool's held input (src/lockstep/lockstep.cpp); false when none is active.
extern "C" bool rs64_mcp_consume_input(uint16_t* buttons, float* x, float* y);
extern "C" bool rs64_mcp_head(float* x, float* y);
#endif

extern "C" uint32_t rs64_game_frames(void);

// A controller input name (ROGUESQ_INPUT_SEQ and the MCP press tool): ORs its button into mask or sets the stick; false when unknown.
extern "C" bool rs64_input_name(const char* name, uint16_t* mask, float* sx, float* sy)
{

    static const std::pair<const char*, uint16_t> kButtons[] = {
        { "start", N64_START_BUTTON }, { "a", N64_A_BUTTON }, { "b", N64_B_BUTTON }, { "z", N64_Z_TRIG }, { "l", N64_L_TRIG }, { "r", N64_R_TRIG },
        { "dup", N64_U_JPAD }, { "ddown", N64_D_JPAD }, { "dleft", N64_L_JPAD }, { "dright", N64_R_JPAD },
        { "cup", N64_U_CBUTTONS }, { "cdown", N64_D_CBUTTONS }, { "cleft", N64_L_CBUTTONS }, { "cright", N64_R_CBUTTONS },
    };
    static const std::tuple<const char*, float, float> kStick[] = { { "up", 0.f, 1.f }, { "down", 0.f, -1.f }, { "left", -1.f, 0.f }, { "right", 1.f, 0.f } };

    for (const auto& b : kButtons) {
        if (std::strcmp(name, b.first) == 0) {
            *mask |= b.second;

            return true;
        }
    }

    for (const auto& st : kStick) {
        if (std::strcmp(name, std::get<0>(st)) == 0) {
            *sx = std::get<1>(st);
            *sy = std::get<2>(st);

            return true;
        }
    }

    return false;
}

// gate: a game state id prefix the sequence waits for before the next step ("@menu.level_select"); its timing starts from there.
// True from a passed state gate until the sequence ends: the sequence then steers instead of the menu driver.
static bool s_seq_steering = false;

struct InputStep {
    uint16_t mask;
    float sx, sy;
    uint32_t hold, after;
    std::string gate;
};

static bool scripted_input(uint16_t* buttons, float* x, float* y)
{

    static int s_init = -1;
    static std::vector<InputStep> s_steps;
    static uint32_t s_delay = 12000;
    static uint32_t s_t0 = 0;            // wall-clock at first eligible call
    static bool s_done_logged = false;

    if (s_init < 0) {
        s_init = 0;
        const char* seq = recomp::dbg::env_str("ROGUESQ_INPUT_SEQ");

        if (seq && *seq) {
            s_init = 1;
            s_delay = (uint32_t)env_int("ROGUESQ_INPUT_DELAY", 12000);

            auto tok = [](const std::string& n) -> InputStep {

                InputStep s{0, 0.f, 0.f, 90, 400, {}};
                std::string name = n;

                if (!name.empty() && name[0] == '@')
                {
                    s.gate = name.substr(1);
                    return s;
                }
                size_t c1 = name.find(':');
                std::string hold, after;

                if (c1 != std::string::npos)
                {
                    size_t c2 = name.find(':', c1 + 1);
                    hold = name.substr(c1 + 1, (c2 == std::string::npos ? std::string::npos : c2 - c1 - 1));

                    if (c2 != std::string::npos) after = name.substr(c2 + 1);

                    name = name.substr(0, c1);
                }

                if (!hold.empty()) s.hold = (uint32_t)std::atoi(hold.c_str());
                if (!after.empty()) s.after = (uint32_t)std::atoi(after.c_str());

                rs64_input_name(name.c_str(), &s.mask, &s.sx, &s.sy);

                // "wait" / unknown -> neutral hold
                return s;
            };

            std::string all(seq), cur;

            for (size_t i = 0; i <= all.size(); ++i)
            {
                if (i == all.size() || all[i] == ',') { if (!cur.empty()) s_steps.push_back(tok(cur)); cur.clear(); }
                else cur.push_back(all[i]);
            }
        }
    }

    if (s_init != 1) return false;

    uint32_t now = SDL_GetTicks();

    if (s_t0 == 0) s_t0 = now;

    uint32_t elapsed = now - s_t0;

    if (elapsed < s_delay) { *buttons = 0; *x = 0.f; *y = 0.f; return true; }

    static size_t s_idx = 0;
    static uint32_t s_step_t0 = 0;

    if (s_step_t0 == 0) {
        s_step_t0 = now;
    }

    while (s_idx < s_steps.size()) {
        const InputStep& st = s_steps[s_idx];

        if (!st.gate.empty())
        {
            if (std::strncmp(rs64_state_current_id(), st.gate.c_str(), st.gate.size()) != 0) {
                *buttons = 0;
                *x = 0.f;
                *y = 0.f;
                return true;
            }

            fprintf(stderr, "[input-seq] reached %s at t=%ums\n", st.gate.c_str(), now - s_t0);
            s_seq_steering = true;
            ++s_idx;
            s_step_t0 = now;
            continue;
        }

        const uint32_t t = now - s_step_t0;

        if (t < st.hold + st.after)
        {
            const bool holding = t < st.hold;

            *buttons = holding ? st.mask : 0;
            *x = holding ? st.sx : 0.f;
            *y = holding ? st.sy : 0.f;
            return true;
        }

        ++s_idx;
        s_step_t0 += st.hold + st.after;
    }

    s_seq_steering = false;

    if (!s_done_logged) { s_done_logged = true; fprintf(stderr, "[input-seq] sequence complete at t=%ums\n", elapsed); fflush(stderr); }

    *buttons = 0;
    *x = 0.f;
    *y = 0.f;

    return true;
}

// Requested by the custom main-menu QUIT entry (menuControllerInput hook).
// Pushes SDL_QUIT so the event loop runs the graceful shutdown path.
extern "C" void rs64_menu_request_quit(void) {

    SDL_Event q;
    q.type = SDL_QUIT;
    SDL_PushEvent(&q);
}

// Active bindings + mouse-steering runtime state. poll_input and get_n64_input
// run on the same game thread and in a paired sequence per controller read, so
// the mouse accumulators are plain game-thread statics. g_mouse_capture is read
// from update_gfx (main thread) to toggle relative-mouse mode, so it is atomic.
rs64::input::Bindings g_bindings = rs64::input::default_bindings();
std::mutex            g_bindings_mtx;

// Set once at startup, before the window exists; read by the event pump on the gfx thread.
static rs64::input::HotkeyConfig s_hotkeys;

void set_hotkeys(const rs64::input::HotkeyConfig& c)
{

    s_hotkeys = c;
    s_hotkeys.enabled = recomp::dbg::env_on("ROGUESQ_HOTKEYS", c.enabled);
}

rs64::input::Hotkey hotkey_at(int scancode)
{
    return rs64::input::hotkey_at(s_hotkeys, scancode);
}

std::string hotkey_key(rs64::input::Hotkey h)
{
    return s_hotkeys.keys[(int)h];
}

extern "C" int rs64_game_paused(void)
{

    const uint8_t* rd = (const uint8_t*)g_recomp_rdram_for_wp_raw;

    return (rd != nullptr) && rs64::touch::read_paused(rd);
}

// RT64's DeveloperShortcut order matches the first four hotkeys.
extern "C" int rs64_dev_shortcut(int scancode)
{

    const rs64::input::Hotkey h = hotkey_at(scancode);

    return (h <= rs64::input::Hotkey::TexturePacks) ? (int)h : -1;
}
std::atomic<bool>     g_show_controls{false};
std::atomic<bool>     g_show_fps{false};
std::atomic<bool>     g_mouse_capture{false};
std::atomic<bool>     g_window_focused{false};
std::atomic<bool>     g_cursor_hidden{false};
std::atomic<uint32_t> g_capture_end_ms{0};
std::atomic<bool>     g_vr_mouse_look{false};
static std::atomic<float> g_vr_look_x{0.0f};
static std::atomic<float> g_vr_look_y{0.0f};

void take_vr_mouse_look(float* dx, float* dy)
{

    *dx = g_vr_look_x.exchange(0.0f);
    *dy = g_vr_look_y.exchange(0.0f);
}
static float                 g_mouse_ax = 0.0f;   // accumulated relative motion this frame
static float                 g_mouse_ay = 0.0f;
static uint32_t              g_mouse_btn = 0;

// Mouse wheel notches from the SDL thread (up positive), for the bindings and for a rebind capture.
static std::atomic<int> g_bind_wheel{0};
static std::atomic<int> g_cap_wheel{0};

// AT-ST head aim from the mouse, as a held stick position (-1..1); about 200 px across the full range at the default sensitivity.
constexpr float kAtStHeadPerPixel = 0.1f;
static float g_atst_head_x = 0.0f;
static float g_atst_head_y = 0.0f;
static bool g_atst_head_on = false;

std::vector<OpenJoy>       g_open_joys;
std::vector<SDL_Joystick*> g_joy_by_dev;

// Throttle lever position [0,1] from the last input poll, -1 when no throttle is bound or connected.
std::atomic<float> g_throttle{-1.0f};

// Lever position the throttle hook would use without the lockstep harness; ROGUESQ_THROTTLE=<0..1> forces one (headless tests).
extern "C" float rs64_throttle_live(void)
{

    static const float s_forced = []() { const char* e = recomp::dbg::env_str("ROGUESQ_THROTTLE"); return e ? (float)std::atof(e) : -1.0f; }();

    return s_forced >= 0.0f ? s_forced : g_throttle.load();
}

extern "C" float rs64_throttle_cruise_live(void) {

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    return g_bindings.throttle_cruise;
}

std::atomic<uint32_t> g_trigger_feel{0};
std::atomic<int64_t> g_trigger_feel_ms{0};

// Per-craft speed hooks in rogue_squadron.toml call this just before the craft's current speed (f32 at speed_addr) steps
// toward its target. Addresses are f32 game constants (base_addr 0 = unscaled); a nonzero f32 at skip_addr (a scripted
// boost) keeps the game's target. A craft without a cruise constant (cruise_addr 0) cruises cruise_ratio of the way from
// floor to cap, and the game's own brake lands brake_ratio of the way from floor to cruise.
extern "C" float rs64_throttle_hook(uint8_t* rdram, float target, uint32_t speed_addr, uint32_t base_addr, uint32_t floor_addr, uint32_t cruise_addr, uint32_t cap_addr, uint32_t skip_addr, float cruise_ratio, float brake_ratio)
{

    auto f32 = [rdram](uint32_t addr) { float f; memcpy(&f, rdram + (addr - 0x80000000u), 4); return f; };

    const float base = base_addr ? f32(base_addr) : 1.0f;
    const float floor_speed = base * f32(floor_addr);
    const float max_speed = base * f32(cap_addr);
    const float cruise_speed = cruise_addr ? base * f32(cruise_addr) : floor_speed + cruise_ratio * (max_speed - floor_speed);
    const float min_speed = floor_speed + brake_ratio * (cruise_speed - floor_speed);

    if (max_speed > min_speed)
    {
        const float speed = f32(speed_addr);
        const float eps = 0.01f * max_speed;

        g_trigger_feel.store((speed < max_speed - eps ? 1u : 0u) | (speed > cruise_speed + eps ? 2u : 0u));
        g_trigger_feel_ms.store(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count());
    }

    const float p = rs64_ls_throttle(rs64_throttle_live());

    if (p < 0.0f) return target;

    if (skip_addr && f32(skip_addr) != 0.0f) return target;

    if (!(max_speed > min_speed)) return target;

    const float cruise_at = rs64_ls_cruise(rs64_throttle_cruise_live());
    const float speed = rs64::input::throttle_speed(p, cruise_at, min_speed, cruise_speed, max_speed);

    if (recomp::dbg::log_throttle())
    {
        static int n = 0;

        if ((++n % 60) == 1) fprintf(stderr, "[throttle] pos=%.2f range=%.3f/%.3f/%.3f game=%.3f -> %.3f\n", p, min_speed, cruise_speed, max_speed, target, speed);
    }

    return speed;
}

// Rumble Pak reported to the game (all 13 built-in effects). Set from rumble.enabled at startup or when it is
// turned on; never cleared, since the game only probes for the pak at mission start. Turning rumble off mutes the host output.
std::atomic<bool> g_report_rumble_pak{false};

static void rebuild_joy_map_locked() {

    g_joy_by_dev.assign(g_bindings.joy_devices.size(), nullptr);

    for (const OpenJoy& oj : g_open_joys) {
        for (size_t d = 0; d < g_bindings.joy_devices.size(); ++d)
        {
            if (g_bindings.joy_devices[d].guid == oj.guid && g_bindings.joy_devices[d].ordinal == oj.ordinal)
            {
                g_joy_by_dev[d] = oj.joy;
            }
        }
    }
}

static void open_raw_joystick(int device_index)
{

    if (SDL_IsGameController(device_index)) return;

    SDL_Joystick* j = SDL_JoystickOpen(device_index);

    if (!j) return;

    std::lock_guard<std::mutex> lk(g_bindings_mtx);
    OpenJoy oj;
    oj.joy = j;
    oj.id = SDL_JoystickInstanceID(j);

    // Already open: give back the extra reference SDL_JoystickOpen took.
    for (const OpenJoy& o : g_open_joys)
    {
        if (o.id == oj.id)
        {
            SDL_JoystickClose(j);

            return;
        }
    }

    char guid[64] = {};
    SDL_JoystickGetGUIDString(SDL_JoystickGetGUID(j), guid, sizeof(guid));
    oj.guid = guid;

    for (const OpenJoy& o : g_open_joys) {
        if (o.guid == oj.guid) oj.ordinal++;
    }

    const char* name = SDL_JoystickName(j);
    const int axes = SDL_JoystickNumAxes(j), buttons = SDL_JoystickNumButtons(j), hats = SDL_JoystickNumHats(j);
    bool added = false;
    const int dev = rs64::input::find_or_add_joy_device(g_bindings, oj.guid, oj.ordinal, name ? name : "", &added);

    if (added && dev >= 0)
    {
        rs64::input::add_joystick_defaults(g_bindings, dev, axes, buttons, hats);
        rs64::input::save_bindings(g_bindings, rs64::input::default_config_path());
    }

    if (!SDL_JoystickHasRumble(j) && SDL_JoystickIsHaptic(j) == SDL_TRUE)
    {
        SDL_Haptic* h = SDL_HapticOpenFromJoystick(j);

        if (h && SDL_HapticRumbleSupported(h) == SDL_TRUE && SDL_HapticRumbleInit(h) == 0)
        {
            oj.haptic = h;
        } else if (h) {
            SDL_HapticClose(h);
        }
    }

    g_open_joys.push_back(oj);
    rebuild_joy_map_locked();

    fprintf(stderr, "[input] joystick J%d \"%s\" axes=%d buttons=%d hats=%d rumble=%s%s\n", dev + 1, name ? name : "?",
            axes, buttons, hats, SDL_JoystickHasRumble(j) ? "yes" : (oj.haptic ? "haptic" : "no"), added ? " (new: PC-style defaults bound)" : "");
    fflush(stderr);
}

static void close_raw_joystick(SDL_JoystickID id) {

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    for (size_t i = 0; i < g_open_joys.size(); ++i) {
        if (g_open_joys[i].id != id) continue;
        if (g_open_joys[i].haptic) SDL_HapticClose(g_open_joys[i].haptic);

        SDL_JoystickClose(g_open_joys[i].joy);
        g_open_joys.erase(g_open_joys.begin() + (ptrdiff_t)i);
        rebuild_joy_map_locked();

        fprintf(stderr, "[input] joystick removed\n");
        fflush(stderr);

        return;
    }
}

static const char* gamepad_type_name(SDL_GameControllerType t) {

    switch (t)
    {
        case SDL_CONTROLLER_TYPE_XBOX360:                      return "Xbox 360/XInput";
        case SDL_CONTROLLER_TYPE_XBOXONE:                      return "Xbox One";
        case SDL_CONTROLLER_TYPE_PS3:                          return "PS3";
        case SDL_CONTROLLER_TYPE_PS4:                          return "PS4";
        case SDL_CONTROLLER_TYPE_PS5:                          return "PS5";
        case SDL_CONTROLLER_TYPE_NINTENDO_SWITCH_PRO:          return "Switch Pro";
        case SDL_CONTROLLER_TYPE_VIRTUAL:                      return "virtual";
        case SDL_CONTROLLER_TYPE_GOOGLE_STADIA:                return "Stadia";
        case SDL_CONTROLLER_TYPE_AMAZON_LUNA:                  return "Luna";
        case SDL_CONTROLLER_TYPE_NVIDIA_SHIELD:                return "Shield";
        default:                                               return "unknown";
    }
}

static void open_gamepad(int device_index)
{

    SDL_GameController* pad = SDL_GameControllerOpen(device_index);

    if (!pad)
    {
        fprintf(stderr, "[input] gamepad %d open failed: %s\n", device_index, SDL_GetError());
        fflush(stderr);

        return;
    }

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    for (SDL_GameController* p : g_pads) {
        if (p == pad) {
            SDL_GameControllerClose(pad);

            return;
        }
    }

    g_pads.push_back(pad);

    if (!controller) controller = pad;

    g_lightbar_resend.store(true);
    char guid[64] = {};
    SDL_JoystickGetGUIDString(SDL_JoystickGetGUID(SDL_GameControllerGetJoystick(pad)), guid, sizeof(guid));
    const char* name = SDL_GameControllerName(pad);

    fprintf(stderr, "[input] gamepad \"%s\" type=%s vid=%04x pid=%04x guid=%s%s\n", name ? name : "?",
            gamepad_type_name(SDL_GameControllerGetType(pad)), SDL_GameControllerGetVendor(pad), SDL_GameControllerGetProduct(pad), guid,
            controller == pad ? " (active)" : "");
    fflush(stderr);
}

static void close_gamepad(SDL_JoystickID id) {

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    for (size_t i = 0; i < g_pads.size(); ++i)
    {
        if (SDL_JoystickInstanceID(SDL_GameControllerGetJoystick(g_pads[i])) != id) continue;
        if (controller == g_pads[i]) controller = nullptr;

        SDL_GameControllerClose(g_pads[i]);
        g_pads.erase(g_pads.begin() + (ptrdiff_t)i);

        if (!controller && !g_pads.empty()) controller = g_pads.front();

        fprintf(stderr, "[input] gamepad removed (%zu left)\n", g_pads.size());
        fflush(stderr);

        return;
    }
}

// Held by the joystick thread while SDL updates controllers. The game's input poll and read wait for it only briefly, so a device scan never stalls a frame.
static std::timed_mutex g_sdl_joy_mtx;
static constexpr std::chrono::milliseconds kJoyWait{2};

void start_joystick_thread()
{

    std::thread([] {

        for (;;) {
            g_sdl_joy_mtx.lock();
            SDL_JoystickUpdate();
            g_sdl_joy_mtx.unlock();
            SDL_Delay(1);
        }
    }).detach();
}

static std::string pad_guid(SDL_GameController* pad)
{

    char guid[64] = {};

    SDL_JoystickGetGUIDString(SDL_JoystickGetGUID(SDL_GameControllerGetJoystick(pad)), guid, sizeof(guid));

    return guid;
}

// A pad's INPUT DEVICE id: its GUID and its place among connected pads with that GUID. Caller holds g_bindings_mtx.
static std::string pad_device_id(SDL_GameController* pad)
{

    const std::string guid = pad_guid(pad);
    int ordinal = 0;

    for (SDL_GameController* p : g_pads)
    {
        if (p == pad) break;

        if (pad_guid(p) == guid) ++ordinal;
    }

    return "pad:" + guid + ":" + std::to_string(ordinal);
}

std::vector<DeviceChoice> device_choices(const std::string& saved_id, const std::string& saved_name)
{

    std::vector<DeviceChoice> out = { { "", "AUTO" }, { rs64::input::kDeviceKeyboard, "KEYBOARD AND MOUSE" } };
    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    for (SDL_GameController* p : g_pads)
    {
        const char* name = SDL_GameControllerName(p);

        out.push_back({ pad_device_id(p), rs64::input::menu_device_name(name ? name : "GAMEPAD") });
    }

    if (!g_open_joys.empty() || saved_id == rs64::input::kDeviceSticks) {
        out.push_back({ rs64::input::kDeviceSticks, "FLIGHT STICKS" });
    }

    const bool listed = std::any_of(out.begin(), out.end(), [&](const DeviceChoice& c) { return c.id == saved_id; });

    if (!listed) {
        out.push_back({ saved_id, rs64::input::menu_device_name(saved_name.empty() ? "GAMEPAD" : saved_name) });
    }

    return out;
}

// --input-device: this run's INPUT DEVICE ("auto" lets every device fly). It is never saved, and picking a device in Controls ends it. Guarded by g_bindings_mtx.
// Read on first use, as the command line sets the variable after static initialization.
static std::optional<std::string>& cli_device()
{

    static std::optional<std::string> s = [] {

        const char* v = recomp::dbg::env_str("ROGUESQ_INPUT_DEVICE");

        if (!v || !*v) return std::optional<std::string>();

        return std::optional<std::string>(std::strcmp(v, "auto") ? v : "");
    }();

    return s;
}

// Caller holds g_bindings_mtx.
static const std::string& input_device_locked()
{
    return cli_device() ? *cli_device() : g_bindings.input_device;
}

DeviceChoice active_input_device()
{

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    return { input_device_locked(), cli_device() ? std::string() : g_bindings.input_device_name };
}

void end_cli_input_device()
{

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    cli_device().reset();
}

// Whether the INPUT DEVICE `id` is connected. Caller holds g_bindings_mtx.
static bool input_device_connected_locked(const std::string& id)
{

    if (id.empty() || id == rs64::input::kDeviceKeyboard) return true;

    if (id == rs64::input::kDeviceSticks) return !g_open_joys.empty();

    return std::any_of(g_pads.begin(), g_pads.end(), [&](SDL_GameController* p) { return pad_device_id(p) == id; });
}

// Flying with a chosen INPUT DEVICE: only it reaches the bindings, and a chosen pad also gets the rumble and lightbar. False when it is unplugged.
// Caller holds g_bindings_mtx.
static bool apply_input_device(rs64::input::RawState& st)
{

    const std::string& id = input_device_locked();

    if (id.empty()) return true;

    SDL_GameController* pad = nullptr;

    for (SDL_GameController* p : g_pads) {
        if (pad_device_id(p) == id) pad = p;
    }

    if (pad) controller = pad;

    return rs64::input::lock_device(st, id, pad);
}

static bool gamepad_has_input(SDL_GameController* pad)
{

    for (int b = 0; b < SDL_CONTROLLER_BUTTON_MAX; ++b)
        if (SDL_GameControllerGetButton(pad, (SDL_GameControllerButton)b)) return true;

    for (int a = 0; a < SDL_CONTROLLER_AXIS_MAX; ++a)
        if (std::abs((int)SDL_GameControllerGetAxis(pad, (SDL_GameControllerAxis)a)) > 16000) return true;

    return false;
}

// ROGUESQ_INPUT_CLAIM=<slot>,<file> (split-screen test pair): no input until a device is pressed, then only that device, and its id goes to <file>.<slot>.
// Slot 2 claims nothing until <file>.1 exists and never claims that device. Pads are read in the background, so only the keyboard player needs focus.
struct InputClaim { bool on = false; int slot = 0; std::string base, owned, other; };

static InputClaim& input_claim()
{

    static InputClaim s = [] {

        InputClaim c;
        const char* v = recomp::dbg::env_str("ROGUESQ_INPUT_CLAIM");
        const char* comma = v ? strchr(v, ',') : nullptr;

        if (!comma) return c;

        c.on = true;
        c.slot = atoi(v);
        c.base = comma + 1;
        SDL_SetHint(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1");

        return c;
    }();

    return s;
}

static constexpr const char* kClaimKeyboard = "keyboard";

static std::string joy_claim_id(SDL_Joystick* j)
{

    const char* path = SDL_JoystickPath(j);
    char guid[64] = {};

    SDL_JoystickGetGUIDString(SDL_JoystickGetGUID(j), guid, sizeof(guid));

    return path && *path ? path : guid;
}

// Buttons and hats only: a HOTAS throttle rests off-centre and would claim on its own.
static bool joystick_has_press(SDL_Joystick* j)
{

    for (int b = 0; b < SDL_JoystickNumButtons(j); ++b)
        if (SDL_JoystickGetButton(j, b)) return true;

    for (int h = 0; h < SDL_JoystickNumHats(j); ++h)
        if (SDL_JoystickGetHat(j, h) != SDL_HAT_CENTERED) return true;

    return false;
}

static std::string pressed_claim_id(const rs64::input::RawState& st, const std::string& skip)
{

    // A key claims only on its down edge, so one already reading as held never does.
    static uint8_t s_prev[SDL_NUM_SCANCODES];
    static bool s_seeded = false;
    const int nk = st.keys ? std::min(st.keys_len, (int)SDL_NUM_SCANCODES) : 0;
    int pressed = -1;

    for (int k = 0; s_seeded && k < nk; ++k)
        if (st.keys[k] && !s_prev[k] && pressed < 0) pressed = k;

    if (nk > 0) std::memcpy(s_prev, st.keys, nk);

    s_seeded = true;

    if (pressed >= 0 && skip != kClaimKeyboard)
    {
        fprintf(stderr, "[input] claim key %s\n", SDL_GetScancodeName((SDL_Scancode)pressed));

        return kClaimKeyboard;
    }

    // Devices claim on a press edge too; a device's first poll only seeds its state, so one already held never claims.
    static std::map<std::string, bool> s_held;
    std::string found;

    const auto edge = [&](const std::string& id, bool now) {

        const auto it = s_held.find(id);
        const bool was = it == s_held.end() ? now : it->second;

        s_held[id] = now;

        if (now && !was && id != skip && found.empty()) found = id;
    };

    for (SDL_GameController* p : g_pads)
        edge(joy_claim_id(SDL_GameControllerGetJoystick(p)), gamepad_has_input(p));

    for (const OpenJoy& oj : g_open_joys)
        edge(joy_claim_id(oj.joy), joystick_has_press(oj.joy));

    return found;
}

// Leaves only the claimed device in st, claiming the first one pressed. Called with g_bindings_mtx held.
static void apply_input_claim(rs64::input::RawState& st)
{

    InputClaim& c = input_claim();

    if (c.owned.empty() && !(c.slot == 2 && c.other.empty()))
    {
        c.owned = pressed_claim_id(st, c.other);

        if (!c.owned.empty())
        {
            const std::string file = c.base + "." + std::to_string(c.slot);

            if (FILE* f = fopen(file.c_str(), "w"))
            {
                fputs(c.owned.c_str(), f);
                fclose(f);
            }

            fprintf(stderr, "[input] player %d claimed %s\n", c.slot, c.owned.c_str());
            fflush(stderr);
        }
    } else if (c.owned.empty()) {
        const std::string file = c.base + ".1";

        if (FILE* f = fopen(file.c_str(), "r"))
        {
            char buf[512] = {};

            if (fgets(buf, sizeof(buf), f)) c.other = buf;

            fclose(f);
        }
    }

    static const uint8_t s_none[SDL_NUM_SCANCODES] = {};
    static std::vector<SDL_Joystick*> s_joys;

    if (c.owned != kClaimKeyboard)
    {
        st.keys = s_none;
        st.keys_len = SDL_NUM_SCANCODES;
        st.mouse_active = false;
        st.mouse_buttons = 0;
        st.mouse_dx = st.mouse_dy = 0.0f;
    }

    controller = nullptr;

    for (SDL_GameController* p : g_pads)
        if (joy_claim_id(SDL_GameControllerGetJoystick(p)) == c.owned) controller = p;

    st.pad = controller;
    s_joys.assign(st.joys, st.joys + st.joys_len);

    for (SDL_Joystick*& j : s_joys)
        if (j && joy_claim_id(j) != c.owned) j = nullptr;

    st.joys = s_joys.data();
}

static void select_active_gamepad()
{

    if (input_claim().on || g_pads.size() < 2 || (controller && gamepad_has_input(controller))) return;

    for (SDL_GameController* p : g_pads)
    {
        if (p == controller || !gamepad_has_input(p)) continue;

        std::lock_guard<std::mutex> lk(g_bindings_mtx);
        controller = p;
        const char* name = SDL_GameControllerName(p);

        fprintf(stderr, "[input] active gamepad -> \"%s\"\n", name ? name : "?");
        fflush(stderr);

        return;
    }
}

bool                  g_fullscreen_applied = false;

extern "C" void rs64_set_fullscreen(int on)   { rs64::video::set_fullscreen(on != 0); }
extern "C" int  rs64_get_fullscreen(void)     { return rs64::video::fullscreen() ? 1 : 0; }
extern "C" void rs64_toggle_fullscreen(void)  { rs64::video::set_fullscreen(!rs64::video::fullscreen()); }

static SDL_Sensor* g_accel_sensor = nullptr;
static SDL_Sensor* g_gyro_sensor = nullptr;
static std::atomic<bool> g_pad_gyro{false};

// The browser's motion events arrived (rs64_web_motion): they stand in for the SDL sensors it lacks.
static std::atomic<bool> g_web_motion{false};

// Tilt steering: screen roll from gravity (m/s^2, device axes), low-passed so hand shake and linear acceleration don't jitter the turn.
static void accel_sample(float x, float y, float z, bool flipped)
{

    static float s_roll = 0.0f;
    float roll = 0.0f;
    const bool valid = rs64::touch::tilt_angles(x, y, z, flipped, &roll);
    s_roll += (roll - s_roll) * 0.25f;
    std::lock_guard<std::mutex> lk(g_touch_mtx);
    g_touch.tilt(s_roll, valid);
}

// Gyro rates (rad/s) for the steering assist and mouse-like up/down. Device axes are portrait-natural: the screen normal is device z (+ = counter-clockwise, so negate
// for clockwise), and tipping the top edge away turns about screen-right (device -y, flipped on the other landscape side).
static void gyro_sample(float y, float z, bool flipped)
{

    const float s = flipped ? -1.0f : 1.0f;
    std::lock_guard<std::mutex> lk(g_touch_mtx);
    g_touch.gyro_rate(-z, s * y);
}

static bool landscape_flipped() {
    return SDL_GetDisplayOrientation(0) == SDL_ORIENTATION_LANDSCAPE_FLIPPED;
}

static void accel_event(const SDL_Event& e) {
    accel_sample(e.sensor.data[0], e.sensor.data[1], e.sensor.data[2], landscape_flipped());
}

static void gyro_event(const SDL_Event& e) {
    gyro_sample(e.sensor.data[1], e.sensor.data[2], landscape_flipped());
}

static SDL_Sensor* open_sensor(SDL_SensorType type) {

    for (int i = 0; i < SDL_NumSensors(); ++i) {
        if (SDL_SensorGetDeviceType(i) == type)
        {
            return SDL_SensorOpen(i);
        }
    }

    return nullptr;
}

// Opens the accelerometer (tilt) and gyroscope (rate assist) while the GYRO STEERING toggle is on, closes them when off.
static void update_gyro_sensor() {

    const bool want = rs64::touch::gyro_enabled();

    if (want && !g_accel_sensor) {
        static bool s_warned = false;
        g_accel_sensor = open_sensor(SDL_SENSOR_ACCEL);
        g_gyro_sensor = open_sensor(SDL_SENSOR_GYRO);

        if ((!g_accel_sensor || !g_gyro_sensor) && !s_warned)
        {
            s_warned = true;

            fprintf(stderr, "[touch] accelerometer=%s gyroscope=%s\n", g_accel_sensor ? "yes" : "no", g_gyro_sensor ? "yes" : "no");
        }
    } else if (!want && g_accel_sensor) {
        SDL_SensorClose(g_accel_sensor);
        g_accel_sensor = nullptr;

        if (g_gyro_sensor) {
            SDL_SensorClose(g_gyro_sensor);
            g_gyro_sensor = nullptr;
        }
    }

    // Gamepad gyro (Steam Deck, DualSense, Switch Pro): only the active pad's is on. A pad left behind is either closed or harmlessly still reporting.
    static SDL_GameController* s_gyro_pad = nullptr;
    SDL_GameController* pad = (want && controller && SDL_GameControllerHasSensor(controller, SDL_SENSOR_GYRO)) ? controller : nullptr;

    if (pad != s_gyro_pad) {
        if (s_gyro_pad && s_gyro_pad == controller) {
            SDL_GameControllerSetSensorEnabled(s_gyro_pad, SDL_SENSOR_GYRO, SDL_FALSE);
        }

        if (pad) {
            SDL_GameControllerSetSensorEnabled(pad, SDL_SENSOR_GYRO, SDL_TRUE);
        }

        s_gyro_pad = pad;
    }

    g_pad_gyro.store(pad != nullptr);

    std::lock_guard<std::mutex> lk(g_touch_mtx);
    rs64::touch::Config tc = g_touch.config();
    tc.gyro = want && (g_accel_sensor || g_web_motion.load());
    g_touch.set_config(tc);

    if (!g_gyro_sensor) {
        g_touch.gyro_rate(0.0f, 0.0f);
    }
}

void apply_fullscreen_if_requested() {

#ifndef __ANDROID__

    const bool want = rs64::video::fullscreen();

    if (want != g_fullscreen_applied && g_sdl_window)
    {
        g_fullscreen_applied = want;
        SDL_SetWindowFullscreen(g_sdl_window, want ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0);
    }

#endif
}

static std::atomic<uint32_t> g_text_input_users{0};

void request_text_input(TextInputUser user, bool on) {

    const uint32_t bit = static_cast<uint32_t>(user);

    if (on) {
        g_text_input_users.fetch_or(bit);
    } else {
        g_text_input_users.fetch_and(~bit);
    }
}

void apply_text_input_if_requested() {

    // Off to match create_gfx, which stops the text input SDL starts by default.
    static bool s_applied = false;
    const bool want = g_text_input_users.load() != 0;

    if (want == s_applied)
    {
        return;
    }

    s_applied = want;

    if (want) {
        SDL_StartTextInput();
    } else {
        SDL_StopTextInput();
    }
}

// While the lobby address is typed on a phone, slide the picture up just enough that the highlighted entry clears the on-screen keyboard.
static void update_keyboard_shift() {

#ifdef __ANDROID__

    float shift = 0.0f;
    uint8_t* r = touch_rdram();

    // Any typing field raises the keyboard through SDL text input, so no mod has to report it.
    if (r && SDL_IsTextInputActive()) {
        const float ime = rs64::android::ime_fraction();
        float w, h;
        window_size(&w, &h);
        rs64::touch::MenuSnapshot snap{};
        std::vector<rs64::touch::Box> boxes;

        if (ime > 0.0f && rs64::touch::read_menu(r, &snap, &boxes, w, h)) {
            for (const rs64::touch::Box& b : boxes) {
                if (b.entry == snap.current) {
                    shift = std::max(0.0f, b.y1 - (1.0f - ime - 0.03f));
                }
            }
        }
    }

    RT64::presentShiftY.store(shift);

#endif
}

// Pasted text goes where typed text goes, one line of it; true when a typing field took it.
static bool paste_text(const char* text)
{

    std::string line;

    for (const char* p = text; p && *p && *p != '\r' && *p != '\n'; ++p) line += *p;

    if (line.empty())
    {
        return false;
    }

    return rs64::host::run_key_handlers(line.c_str(), 0) || rs64_menu_type(line.c_str(), 0);
}

#ifdef __EMSCRIPTEN__

static std::mutex g_paste_mtx;
static std::string g_pasted;

// The page's paste event (the browser's clipboard is only readable there); poll_input hands it to the typing field.
extern "C" EMSCRIPTEN_KEEPALIVE void rs64_web_paste(const char* text)
{

    std::lock_guard<std::mutex> lk(g_paste_mtx);

    g_pasted = text ? text : "";
}

// The page's devicemotion events: gravity (m/s^2) and rotation rate (rad/s) on device axes, and whether the screen is the other landscape way up.
extern "C" EMSCRIPTEN_KEEPALIVE void rs64_web_motion(float ax, float ay, float az, float gy, float gz, int flipped)
{

    g_web_motion.store(true);

    if (!rs64::touch::gyro_enabled())
    {
        return;
    }

    accel_sample(ax, ay, az, flipped != 0);
    gyro_sample(gy, gz, flipped != 0);
}

static std::string take_pasted()
{

    std::lock_guard<std::mutex> lk(g_paste_mtx);
    std::string out;

    out.swap(g_pasted);
    return out;
}

#endif

void poll_input()
{

#ifdef __EMSCRIPTEN__

    const std::string pasted = take_pasted();

    if (!pasted.empty()) paste_text(pasted.c_str());

#endif

#if !defined(__APPLE__)
    apply_fullscreen_if_requested();
#endif

    update_keyboard_shift();

#ifdef __ANDROID__
    rs64::android::update_wifi_direct();
    rs64::android::startup_reached();
#endif

    static bool s_scanned = false;

    if (!s_scanned) {
        s_scanned = true;
        const int n = SDL_NumJoysticks();

        fprintf(stderr, "[input] %d device(s) at first poll\n", n);
        fflush(stderr);

        for (int i = 0; i < n; ++i) {
            if (SDL_IsGameController(i)) open_gamepad(i);
            else open_raw_joystick(i);
        }

        // A saved INPUT DEVICE that is not connected at startup goes back to AUTO.
        std::lock_guard<std::mutex> lk(g_bindings_mtx);

        if (!cli_device() && !input_device_connected_locked(g_bindings.input_device))
        {
            fprintf(stderr, "[input] input device \"%s\" not connected, using AUTO\n", g_bindings.input_device_name.c_str());
            fflush(stderr);

            g_bindings.input_device.clear();
            g_bindings.input_device_name.clear();
            rs64::input::save_bindings(g_bindings, rs64::input::default_config_path());
        }
    }

    // Any physical input hides the touch overlay until the next touch.
    auto note_physical_input = [] {

        std::lock_guard<std::mutex> lk(g_touch_mtx);
        g_touch.physical_input();
    };

    static bool s_rates_known = false;

    if (!s_rates_known && g_sdl_window) {
        publish_refresh_rates();
        s_rates_known = true;
    }

    // While SDL scans for controllers, events wait for the next poll.
    std::unique_lock<std::timed_mutex> joy_lk(g_sdl_joy_mtx, kJoyWait);

    if (!joy_lk.owns_lock()) return;

    SDL_Event e;

    // A poll slower than a frame stalls the game, so it is logged with the share spent opening and closing devices.
    const auto ms_since = [](uint64_t t) { return (double)(SDL_GetPerformanceCounter() - t) * 1000.0 / (double)SDL_GetPerformanceFrequency(); };
    const uint64_t poll_start = SDL_GetPerformanceCounter();
    double device_ms = 0.0;

    const auto timed = [&](const auto& fn) {

        const uint64_t t = SDL_GetPerformanceCounter();

        fn();
        device_ms += ms_since(t);
    };

    // poll_input runs on the SI thread, and Cocoa throws when events are pumped off the main thread, so macOS takes what update_gfx pumped.
#if defined(__APPLE__)
    while (SDL_PeepEvents(&e, 1, SDL_GETEVENT, SDL_FIRSTEVENT, SDL_LASTEVENT) > 0) {
#else
    while (SDL_PollEvent(&e)) {
#endif

        switch (e.type)
        {
        case SDL_WINDOWEVENT:
            if (e.window.event == SDL_WINDOWEVENT_DISPLAY_CHANGED) publish_refresh_rates();
            if (e.window.event == SDL_WINDOWEVENT_DISPLAY_CHANGED || e.window.event == SDL_WINDOWEVENT_MOVED) rs64::video::mark_hdr_display_dirty();
            break;
        case SDL_FINGERDOWN:
        case SDL_FINGERMOTION:
        case SDL_FINGERUP:
            if (e.type == SDL_FINGERDOWN) s_last_device.store(rs64::input::Device::Gamepad);

            touch_event(e);
            break;
        case SDL_MOUSEMOTION:
        case SDL_MOUSEBUTTONDOWN:
        case SDL_MOUSEBUTTONUP:
            if (e.type == SDL_MOUSEBUTTONDOWN) s_last_device.store(rs64::input::Device::Keyboard);

            // Ending steering capture warps the cursor back, which is not the player moving the mouse.
            if (e.type != SDL_MOUSEMOTION || (!g_mouse_capture.load() && SDL_GetTicks() - g_capture_end_ms.load() > 250)) {
                g_cursor_hidden.store(false);
            }

            menu_mouse_event(e);
            break;
        case SDL_MOUSEWHEEL:
            rs64_controls_wheel(e.wheel.y);
            menu_wheel_x(e.wheel.x);

            if (e.wheel.which != SDL_TOUCH_MOUSEID && !g_touch.config().enabled)
            {
                g_bind_wheel.fetch_add(e.wheel.y);
                g_cap_wheel.fetch_add(e.wheel.y);
            }

            break;
        case SDL_DROPFILE:
            if (!rs64_texture_pack_dropped(e.drop.file)) rs64_mods_dropped(e.drop.file);

            SDL_free(e.drop.file);
            break;
        case SDL_SENSORUPDATE:
            if (g_gyro_sensor && e.sensor.which == SDL_SensorGetInstanceID(g_gyro_sensor))
            {
                gyro_event(e);
            } else if (g_accel_sensor && e.sensor.which == SDL_SensorGetInstanceID(g_accel_sensor))
            {
                accel_event(e);
            }
            break;

        // Text entry (the lobby address, the ENTER NAME / PASSCODES letter wheels): typed text and Backspace/Enter go to a handler that takes them, not the game.
        case SDL_TEXTINPUT:
            if (!rs64::host::run_key_handlers(e.text.text, 0)) rs64_menu_type(e.text.text, 0);
            break;
        case SDL_KEYDOWN: {
            const SDL_Keycode sym = e.key.keysym.sym;
            const bool command = (e.key.keysym.mod & (KMOD_CTRL | KMOD_GUI)) != 0;

            // Ctrl/Cmd+C copies the typing field's text; the key goes on to the game when no field takes it.
            if (e.key.repeat == 0 && command && sym == SDLK_c && rs64::host::run_key_handlers(nullptr, 3)) break;

#ifndef __EMSCRIPTEN__

            // Ctrl/Cmd+V or Shift+Insert pastes into the typing field (the browser pastes through the page, rs64_web_paste).
            const bool paste = (command && sym == SDLK_v) || ((e.key.keysym.mod & KMOD_SHIFT) && sym == SDLK_INSERT);

            if (e.key.repeat == 0 && paste && SDL_HasClipboardText()) {
                char* clip = SDL_GetClipboardText();
                const bool taken = paste_text(clip);

                SDL_free(clip);

                if (taken) break;
            }

#endif

            if (sym == SDLK_BACKSPACE || sym == SDLK_RETURN || sym == SDLK_KP_ENTER)
            {
                const int key = sym == SDLK_BACKSPACE ? '\b' : '\r';

                if (rs64::host::run_key_handlers(nullptr, key) || rs64_menu_type(nullptr, key)) break;
            }

            // Android's system back gesture/button arrives as AC_BACK and means B.
            if (e.key.repeat == 0 && e.key.keysym.scancode == SDL_SCANCODE_AC_BACK) {
                std::lock_guard<std::mutex> lk(g_touch_mtx);
                touch_slider_cancel();
                g_touch.back_pressed();
                break;
            }

            note_physical_input();
            s_last_device.store(rs64::input::Device::Keyboard);

            // Mouse-steering capture is automatic (focus-driven, in update_gfx). The function shortcuts come from roguesq_input.json's hotkeys.
            if (e.key.repeat == 0)
            {
                switch (e.key.keysym.scancode) {
                    case SDL_SCANCODE_RETURN:
                        if (e.key.keysym.mod & KMOD_ALT) rs64_toggle_fullscreen();

                        break;
                    case SDL_SCANCODE_ESCAPE:
                        // Esc closes the controls window; otherwise it falls through to the game (bound to Start/pause).
                        if (g_show_controls.load()) {
                            g_show_controls.store(false);
                        } else if (pause_escape()) {
                            s_esc_dropped.store(true);
                        }
                        break;
                    default:
                        break;
                }

                using rs64::input::Hotkey;

                switch (hotkey_at(e.key.keysym.scancode)) {
                    case Hotkey::Controls:
                        g_show_controls.store(!g_show_controls.load());
                        break;
                    case Hotkey::Fps:
                        g_show_fps.store(!g_show_fps.load());
                        break;
                    case Hotkey::VrLook:
                        if (rs64_vr_active()) {
                            const std::string key = " (" + hotkey_key(Hotkey::VrLook) + ")";

                            g_vr_mouse_look.store(!g_vr_mouse_look.load());
                            rs64::app::notify("vrlook", (g_vr_mouse_look.load() ? "Mouse turns the VR head" : "Mouse steers") + key, 2.0f);
                        }

                        break;
                    case Hotkey::Profiler: {
                        // Factor 5's frame-profiler/debug-text HUD: gate byte 0x80038CE0 (retail leaves it 0). ^3 = N64 byte order.
                        if (uint8_t* rd = (uint8_t*)g_recomp_rdram_for_wp_raw) {
                            uint8_t& gate = rd[0x38CE0 ^ 3];
                            gate = gate ? 0 : 1;

                            fprintf(stderr, "[F5] profiler HUD gate 0x80038CE0 -> %u\n", gate);
                            fflush(stderr);
                        }
                        break;
                    }
                    case Hotkey::RtDebugView: {
                        const rs64lights::DebugView& view = rs64lights::stepDebugView((e.key.keysym.mod & KMOD_SHIFT) ? -1 : 1);
                        const std::string key = hotkey_key(Hotkey::RtDebugView);

                        rs64::app::notify("rtdebug", std::string("RT debug view: ") + view.name + "  (" + key + " next, Shift+" + key + " previous)", 3.0f);
                        break;
                    }
                    case Hotkey::Dump:
                        fprintf(stderr, "[F12] manual minidump requested\n");
                        fflush(stderr);
                        rs64::app::notify("dump", "Saving a memory dump (" + hotkey_key(Hotkey::Dump) + "). The game may freeze until it is written.", 60.0f);

                        // A moment's delay lets the notice draw before the dump stalls the process.
                        std::thread([] {

                            std::this_thread::sleep_for(std::chrono::milliseconds(250));

                            if (rs64::crash::write_minidump_safe(nullptr)) {
                                rs64::app::notify("dump", std::string("Memory dump saved: ") + rs64::crash::last_minidump_path(), 6.0f);
                            } else {
                                rs64::app::notify("dump", "Memory dump failed (see the log).", 6.0f);
                            }
                        }).detach();
                        break;
                    default:
                        break;
                }
            }

            // Diagnostic: F1-F4 reaching PollEvent means SDL delivers them; RT64's filter (which runs first) may have consumed them already.
            if (sym == SDLK_F1 || sym == SDLK_F2 || sym == SDLK_F3 || sym == SDLK_F4)
            {
                fprintf(stderr, "[input] SDL_KEYDOWN sym=%d (F%d) reached PollEvent\n",
                        (int)sym, (int)(sym - SDLK_F1 + 1));
                fflush(stderr);
            }
            break;
        }
        case SDL_CONTROLLERBUTTONDOWN:
        case SDL_JOYBUTTONDOWN:
            note_physical_input();

            // SDL sends joystick events for gamepads too.
            if (e.type == SDL_CONTROLLERBUTTONDOWN) s_last_device.store(rs64::input::Device::Gamepad);
            else if (!SDL_GameControllerFromInstanceID(e.jbutton.which)) s_last_device.store(rs64::input::Device::Joystick);

            g_cursor_hidden.store(true);
            break;
        case SDL_JOYHATMOTION:
            if (e.jhat.value && !SDL_GameControllerFromInstanceID(e.jhat.which))
            {
                s_last_device.store(rs64::input::Device::Joystick);
                g_cursor_hidden.store(true);
            }

            break;
        case SDL_CONTROLLERAXISMOTION:
            if (std::abs(e.caxis.value) > 16000) {
                note_physical_input();
                s_last_device.store(rs64::input::Device::Gamepad);
                g_cursor_hidden.store(true);
            }
            break;
        case SDL_QUIT:
            fprintf(stderr, "[main] SDL_QUIT received, exiting\n");
            rs64_log_run_summary();
            release_pad_effects();
            rs64::host::run_quit_handlers();

#if defined(RS64_OPENXR)
            rs64::vr::quit();
#endif

            // _Exit, not exit: the recomp game threads and RT64 are still live, so
            // running the C++/atexit static-destructor table here throws (-> terminate,
            // the Release crash-on-close) or deadlocks (the hang). Terminate now; the OS
            // reclaims SDL/GPU/process resources. Matches the crash handlers' _Exit.
            _Exit(EXIT_SUCCESS);
        case SDL_CONTROLLERDEVICEADDED:
            timed([&] { open_gamepad(e.cdevice.which); });
            break;
        case SDL_CONTROLLERDEVICEREMOVED:
            timed([&] { close_gamepad(e.cdevice.which); });
            break;
        case SDL_JOYDEVICEADDED:
            timed([&] { open_raw_joystick(e.jdevice.which); });
            break;
        case SDL_JOYDEVICEREMOVED:
            timed([&] { close_raw_joystick(e.jdevice.which); });
            break;
        default:
            break;
        }
    }

    const double poll_ms = ms_since(poll_start);

    if (poll_ms > 50.0)
    {
        fprintf(stderr, "[input] event poll took %.1f ms (opening and closing devices %.1f ms)\n", poll_ms, device_ms);
        fflush(stderr);
    }

    select_active_gamepad();
    update_gyro_sensor();

    // Drain SDL's relative-motion accumulator once per poll. Read from the
    // internal state (updated before RT64's event filter), so capture is robust
    // in dev mode. Only feed the resolver while capture is engaged.
    int rdx = 0, rdy = 0;
    uint32_t rbtn = SDL_GetRelativeMouseState(&rdx, &rdy);

    // Mouse look ends with the VR session, or the mouse would steer nothing.
    if (!rs64_vr_active()) {
        g_vr_mouse_look.store(false);
    }

    if (g_vr_mouse_look.load()) {
        g_vr_look_x.store(g_vr_look_x.load() + (float)rdx);
        g_vr_look_y.store(g_vr_look_y.load() + (float)rdy);
        g_mouse_ax = g_mouse_ay = 0.0f;
    } else if (g_mouse_capture.load()) {
        g_mouse_ax += (float)rdx;
        g_mouse_ay += (float)rdy;
    } else {
        g_mouse_ax = g_mouse_ay = 0.0f;
    }

    g_mouse_btn = rs64::touch::shared_config().enabled ? 0 : rbtn;

    // ROGUESQ_PROFILER_DUMP=1: sample the 7 F5-HUD timing slots (microseconds)
    // so each bar can be labelled. Addresses are the absolute lw sources in
    // drawFrameProfilerBars; words are stored host-order in the raw RDRAM buf.
    static int s_prof_dump = -1;

    if (s_prof_dump < 0) s_prof_dump = env_on("ROGUESQ_PROFILER_DUMP");

    if (s_prof_dump) {
        if (const uint8_t* rd = (const uint8_t*)g_recomp_rdram_for_wp_raw)
        {
            auto W = [rd](uint32_t va) { return *reinterpret_cast<const uint32_t*>(rd + (va & 0x7FFFFF)); };
            static int n = 0;
            ++n;

            if (n % 15 == 0)
            {
                fprintf(stderr, "[prof] yel=%u blu=%u red=%u mag=%u wht=%u grn=%u cyn=%u\n",
                        W(0x8011A914), W(0x80128EE0), W(0x80128EDC),
                        W(0x8011A920), W(0x8011DC54), W(0x8011DC4C), W(0x8011A918));
                fflush(stderr);
            }
        }
    }
}

// BOOT_TARGET: while the FrontEnd attract-title is up, the present hook sets this
// so we inject the native START title-skip. Pulsed (~120ms on / off) because the
// game's skip reads NEW button presses -- a held START would register only once.
static inline uint16_t boot_start_pulse() {

    if (!g_boot_pulse_start) return 0;

    return ((SDL_GetTicks() % 240u) < 120u) ? N64_START_BUTTON : 0;
}

// The overlay's last polled N64 buttons, read by the rebind capture.
static std::atomic<uint16_t> g_touch_buttons{0};

static rs64::touch::Pad poll_touch()
{

    float w, h;
    window_size(&w, &h);
    const rs64::touch::Context ctx = touch_context();
    float px0 = 0.0f, px1 = 1.0f;
    rs64::touch::picture_extent(touch_rdram(), g_active_overlay, w, h, &px0, &px1);
    std::lock_guard<std::mutex> lk(g_touch_mtx);
    g_touch.set_screen(w, h);
    g_touch.set_picture(px0, px1);
    g_touch.set_frame(rs64_game_frames());

    if (take_touch_edit_request() && g_touch.config().enabled) {
        touch_slider_cancel();
        g_touch.begin_edit();
    }

    if (g_touch.take_layout_saved()) {
        rs64::touch::Config& shared = rs64::touch::shared_config();
        shared.layout = g_touch.config().layout;
        shared.stick_split = g_touch.config().stick_split;
        rs64::touch::save_config(shared, rs64::touch::config_path());
    }

    const rs64::touch::Pad pad = g_touch.poll(ctx, SDL_GetTicks());

    g_touch_buttons.store(pad.buttons);

    return pad;
}

// Gamepad gyro flies like the mouse: turning the pad left/right (yaw) and tipping its top away/toward (pitch) move the stick while in motion. Wins when it
// deflects further than the sticks. SDL controller axes: +x right, +y up, +z toward the player, rates counter-clockwise positive.
static void pad_gyro_steer(float* x, float* y)
{

    float g[3] = {};

    if (!g_pad_gyro.load() || !controller || touch_context() != rs64::touch::Context::Flight)
    {
        return;
    }

    if (SDL_GameControllerGetSensorData(controller, SDL_SENSOR_GYRO, g, 3) != 0)
    {
        return;
    }

    const rs64::touch::Config& c = rs64::touch::shared_config();
    const float gx = rs64::touch::gyro_stick(-g[1], c);
    const float gy = rs64::touch::gyro_stick(-g[0], c);

    if ((gx * gx + gy * gy) > (*x * *x + *y * *y)) {
        *x = gx;
        *y = gy;
    }
}

// FLIGHT SETTINGS' INVERT X / Y while flying; the AT-ST walks on the stick, so it is left alone.
static void flight_invert(float* x, float* y)
{

    if (touch_context() != rs64::touch::Context::Flight || rs64::host::flag("atst_active"))
    {
        return;
    }

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    if (g_bindings.flight_invert_x) *x = -*x;
    if (g_bindings.flight_invert_y) *y = -*y;
}

// When VIEW IN / VIEW OUT last pressed a view button (SDL ticks, 0 = never), for the snap in rs64_view_snap.
constexpr uint32_t kViewHoldMs = 100u;
static std::atomic<uint32_t> g_view_press_ms{0};

// VIEW IN / VIEW OUT in flight (view_step -1 / +1): one view in (FAR, STANDARD, CLOSE, COCKPIT) or out per press, by holding the game's own view button.
// A press during a switch's blend is dropped so a wheel flick moves one view. FARTHEST steps in to STANDARD, as no button reaches FAR directly.
static uint16_t view_step_buttons(rs64::touch::Context ctx, int step)
{

    constexpr uint32_t kLayout = 0x8010BE18u;
    constexpr uint32_t kPlayerView = 0x80137F84u;
    constexpr uint32_t kSwitchView = 0x2u;
    constexpr uint32_t kCockpit = 0x8u;
    constexpr uint32_t kFar = 3u;
    constexpr uint32_t kHoldMs = kViewHoldMs;
    constexpr uint32_t kRestMs = 350u;
    static uint16_t s_mask = 0;
    static uint32_t s_pressed_ms = 0;
    static int s_prev_step = 0;

    const bool pressed = step != 0 && step != s_prev_step;
    const uint32_t now = SDL_GetTicks();
    const uint8_t* rd = (const uint8_t*)g_recomp_rdram_for_wp_raw;

    s_prev_step = step;

    if (ctx != rs64::touch::Context::Flight || !rd || rs64_vr_active() || rs64::host::flag("atst_active"))
    {
        s_mask = 0;

        return 0;
    }

    if (s_mask && now - s_pressed_ms < kHoldMs) return s_mask;

    s_mask = 0;

    if (!pressed || now - s_pressed_ms < kRestMs) return 0;

    const uint32_t view = rs64::mips::rw(rd, rs64::ls::relocated(kPlayerView));
    uint32_t button = 0;

    if (step > 0 && view < kFar) {
        button = kSwitchView;
    } else if (step < 0 && view > 0 && view <= 4u) {
        button = kCockpit + (std::min(view, kFar) - 1u) * 2u;
    }

    if (!button) return 0;

    s_mask = rs64::mips::rh(rd, kLayout + button);
    s_pressed_ms = now;
    g_view_press_ms.store(now);

    return s_mask;
}

// End of the view-switch handler (0x80050A98): a blend the handler just started (mode 4, elapsed 0) from a VIEW IN / VIEW OUT press is finished at once, so the camera snaps.
// Elapsed (+0xC4) over blend time (+0xC8) is the blend's progress, clamped at the end by the camera update. Replays never set the press, so they blend as recorded.
extern "C" void rs64_view_snap(uint8_t* rdram)
{

    constexpr uint32_t kTransition = 0x80138930u;
    constexpr uint16_t kBlendMode = 4;

    const uint32_t pressed = g_view_press_ms.load();

    if (!pressed || SDL_GetTicks() - pressed > kViewHoldMs * 2)
    {
        return;
    }

    const uint32_t node = rs64::ls::relocated(kTransition);

    if (rs64::mips::rh(rdram, node + 2) != kBlendMode || rs64::mips::rw(rdram, node + 0xC4) != 0)
    {
        return;
    }

    rs64::mips::ww(rdram, node + 0xC4, rs64::mips::rw(rdram, node + 0xC8));
    g_view_press_ms.store(0);
}

static bool get_n64_input_live(int controller_num, uint16_t* buttons, float* x, float* y)
{

    if (controller_num != 0) {
        *buttons = 0;
        *x = 0.0f;
        *y = 0.0f;

        return false;
    }

    // Before the Controls window's early return, so its rebind capture sees the VR controllers.
    poll_vr_state();

    // While the controls window is open, suppress gameplay input so rebinding
    // or navigating the UI doesn't also drive the ship. Still report connected.
    if (g_show_controls.load()) {
        g_bind_wheel.store(0);
        *buttons = 0;
        *x = 0.0f;
        *y = 0.0f;

        return true;
    }

    // Headless automation overrides resolved input and must run BEFORE resolve(): keyboard is
    // enabled by default, so resolve() reports "active" even with no key pressed, which would
    // otherwise skip the fake-controller branch and swallow injected input.
    // The BOOT_TARGET menu driver also drives with a real controller connected (it only reports input while its sequence runs).
    uint16_t nav_buttons = 0;
    float nav_x = 0.f, nav_y = 0.f;

#ifdef RS64_MCP

    // An MCP press wins over the menu driver, which keeps reporting idle input while a chained run waits for its next level.
    if (rs64_mcp_consume_input(&nav_buttons, &nav_x, &nav_y)) {
        *buttons = nav_buttons;
        *x = nav_x;
        *y = nav_y;

        return true;
    }

#endif

    // A scripted sequence past a state gate steers instead of the menu driver until it ends.
    if (fake_controller_enabled() && scripted_input(&nav_buttons, &nav_x, &nav_y) && s_seq_steering) {
        *buttons = nav_buttons;
        *x = nav_x;
        *y = nav_y;

        return true;
    }

    if (rs64_nav_consume(&nav_buttons, &nav_x, &nav_y)) {
        *buttons = nav_buttons;
        *x = nav_x;
        *y = nav_y;

        return true;
    }

    if (fake_controller_enabled()) {
        uint16_t sb = 0;
        float sx = 0.f, sy = 0.f;

        if (scripted_input(&sb, &sx, &sy)) {
            *buttons = sb;
            *x = sx;
            *y = sy;

            return true;
        }
    }

    // Resolve keyboard + gamepad + mouse through the bindings profile.
    rs64::input::RawState st;
    st.keys = SDL_GetKeyboardState(&st.keys_len);

    // While a letter wheel takes typing, keys that type (letters, digits, Space, punctuation, Backspace) drive no binding; arrows and Esc still do, and Enter does except on PASSCODES, where it submits the code.
    static uint8_t s_typing_keys[SDL_NUM_SCANCODES];
    const int typing = st.keys ? rs64_menu_typing() : 0;

    if (typing) {
        const int n = std::min(st.keys_len, (int)SDL_NUM_SCANCODES);

        std::memcpy(s_typing_keys, st.keys, n);
        std::memset(s_typing_keys + SDL_SCANCODE_A, 0, SDL_SCANCODE_0 - SDL_SCANCODE_A + 1);
        std::memset(s_typing_keys + SDL_SCANCODE_SPACE, 0, SDL_SCANCODE_SLASH - SDL_SCANCODE_SPACE + 1);
        s_typing_keys[SDL_SCANCODE_BACKSPACE] = 0;

        if (typing == 2) {
            s_typing_keys[SDL_SCANCODE_RETURN] = 0;
            s_typing_keys[SDL_SCANCODE_KP_ENTER] = 0;
        }

        st.keys = s_typing_keys;
        st.keys_len = n;
    }

    // An Esc that pause_escape turned into B drives no binding until it is released.
    static uint8_t s_esc_keys[SDL_NUM_SCANCODES];

    if (st.keys && s_esc_dropped.load()) {
        const int n = std::min(st.keys_len, (int)SDL_NUM_SCANCODES);

        if (n > SDL_SCANCODE_ESCAPE && st.keys[SDL_SCANCODE_ESCAPE]) {
            std::memcpy(s_esc_keys, st.keys, n);
            s_esc_keys[SDL_SCANCODE_ESCAPE] = 0;
            st.keys = s_esc_keys;
            st.keys_len = n;
        } else {
            s_esc_dropped.store(false);
        }
    }

    // While the F1 inspector is open (as for the mouse in menu_mouse_event) or an ImGui window takes the keyboard, keys drive no binding.
    static const uint8_t s_no_keys[SDL_NUM_SCANCODES] = {};

    if (rs64_rt64_inspector_open() || rs64::app::imgui_wants_keyboard()) {
        st.keys = s_no_keys;
        st.keys_len = SDL_NUM_SCANCODES;
    }

    st.pad = controller;
    st.mouse_active = g_mouse_capture.load();

    static rs64::input::FocusClickFilter s_focus_click;
    const uint32_t mouse_btn = rs64::input::filter_focus_click(s_focus_click, g_window_focused.load(), g_mouse_btn, SDL_GetTicks());

    // Off the steering capture, left and right clicks belong to the menu click layer (select the item under the cursor, back); other buttons still drive their bindings.
    st.mouse_buttons = st.mouse_active ? mouse_btn : (mouse_btn & ~(SDL_BUTTON_LMASK | SDL_BUTTON_RMASK));
    float raw_dx = st.mouse_active ? g_mouse_ax : 0.0f;
    float raw_dy = st.mouse_active ? g_mouse_ay : 0.0f;
    g_mouse_ax = g_mouse_ay = 0.0f;  // consume this frame's accumulated motion

    uint16_t btn = 0;
    bool active;
    const rs64::touch::Context menu_ctx = touch_context();
    std::unique_lock<std::mutex> bind_lk(g_bindings_mtx);

    // AT-ST (CHICKEN): the walker reads stick position, which a rate-style mouse can't hold, so the mouse aims the head instead (rs64_atst_head).
    const bool atst = st.mouse_active && rs64::host::flag("atst_active");

    if (atst) {
        const float k = g_bindings.mouse_sensitivity * kAtStHeadPerPixel;
        const float dx = g_bindings.mouse_invert_x ? -raw_dx : raw_dx;
        const float dy = g_bindings.mouse_invert_y ? -raw_dy : raw_dy;

        g_atst_head_x = std::clamp(g_atst_head_x + dx * k, -1.0f, 1.0f);
        g_atst_head_y = std::clamp(g_atst_head_y - dy * k, -1.0f, 1.0f);
        raw_dx = raw_dy = 0.0f;
    } else {
        g_atst_head_x = 0.0f;
        g_atst_head_y = 0.0f;
    }

    g_atst_head_on = atst;

    // Frame-rate-aware exponential low-pass on the mouse velocity so fast
    // flicks ramp in and stop-motion eases back to center, instead of the raw
    // per-frame delta snapping the stick to full/zero each frame.
    static uint32_t s_last_ms = 0;
    static float s_sm_dx = 0.0f, s_sm_dy = 0.0f;
    uint32_t smooth_now = SDL_GetTicks();
    float smooth_dt = s_last_ms ? (float)(smooth_now - s_last_ms) : 16.0f;
    s_last_ms = smooth_now;

    // The controller is read every video tick, which above 60 fps is several times a frame, so take the motion over the last 1/60 s or more rather than since
    // the last read: a few pixels per read gave the stick a fraction of its deflection.
    struct MouseSample { std::chrono::steady_clock::time_point t; double x; double y; };
    static std::deque<MouseSample> s_trail;
    static double s_cum_x = 0.0, s_cum_y = 0.0;
    const auto mouse_now = std::chrono::steady_clock::now();
    const auto window = std::chrono::microseconds(16667);

    s_cum_x += raw_dx;
    s_cum_y += raw_dy;
    s_trail.push_back({ mouse_now, s_cum_x, s_cum_y });

    while (s_trail.size() > 2 && (mouse_now - s_trail[1].t) >= window) {
        s_trail.pop_front();
    }

    const MouseSample& from = (s_trail.size() > 1) ? s_trail.front() : s_trail.back();
    const float window_ms = std::max(std::chrono::duration<float, std::milli>(mouse_now - from.t).count(), 1000.0f / 60.0f);

    raw_dx = (float)(s_cum_x - from.x);
    raw_dy = (float)(s_cum_y - from.y);

    // Pixels over that window grow with the frame time and the game scales turning by it too, so convert to pixels per 30 fps frame.
    const float per_frame = (1000.0f / 30.0f) / window_ms;

    raw_dx *= per_frame;
    raw_dy *= per_frame;

    float tau = g_bindings.mouse_smoothing * 100.0f;  // smoothing amount -> ms time constant
    float alpha = tau > 0.0f ? smooth_dt / (smooth_dt + tau) : 1.0f;
    s_sm_dx += (raw_dx - s_sm_dx) * alpha;
    s_sm_dy += (raw_dy - s_sm_dy) * alpha;
    st.mouse_dx = s_sm_dx;
    st.mouse_dy = s_sm_dy;
    st.mouse_wheel = g_bind_wheel.exchange(0);
    st.joys = g_joy_by_dev.data();
    st.joys_len = (int)g_joy_by_dev.size();
    fill_vr_state(st);

    if (input_claim().on) apply_input_claim(st);

    // The chosen INPUT DEVICE flies alone; menus and cutscenes take every device.
    rs64::input::RawState locked = st;
    const bool device_present = apply_input_device(locked);

    // Only a device seen connected since it was chosen counts as unplugged.
    static std::string s_seen_id;
    static bool s_seen = false;

    if (s_seen_id != input_device_locked())
    {
        s_seen_id = input_device_locked();
        s_seen = false;
    }

    s_seen = s_seen || device_present;

    const bool device_lost = s_seen && !device_present;
    const std::string device_name = cli_device() ? *cli_device() : g_bindings.input_device_name;

    if (menu_ctx == rs64::touch::Context::Flight) {
        st = locked;
    }

    active = rs64::input::resolve(g_bindings, st, &btn, x, y);
    g_throttle.store(rs64::input::throttle_position(g_bindings, st));

    const int view_step = rs64::input::view_step(g_bindings, st);
    const uint16_t menu_bound = rs64::input::menu_bound_mask(g_bindings, st);

    bind_lk.unlock();

    // The chosen device unplugged: pause while flying, and say so until it is back.
    static uint32_t s_device_pause_ms = 0;

    if (device_lost)
    {
        rs64::app::notify("inputdevice", "Reconnect " + device_name + ", or pick another device in Controls", 1.0f);

        if (menu_ctx == rs64::touch::Context::Flight && SDL_GetTicks() - s_device_pause_ms > 1000)
        {
            s_device_pause_ms = SDL_GetTicks();

            fprintf(stderr, "[input] input device \"%s\" unplugged, pausing\n", device_name.c_str());
            fflush(stderr);

            std::lock_guard<std::mutex> lk(g_touch_mtx);
            g_touch.inject(rs64::touch::START, 0.0f, 0.0f, 3);
        }
    }

    // Rebinding flight actions never takes away menu confirm/back/navigation.
    if (mouse_menu_context(menu_ctx)) btn = rs64::input::menu_buttons(btn, rs64::input::menu_fixed_mask(st, menu_ctx == rs64::touch::Context::PauseMenu) | menu_bound);

    btn |= view_step_buttons(menu_ctx, view_step);

    // The layout's THRUST (+0x18) and BRAKES1 (+0x12) masks (D_8010BE18) walk forward / back; BRAKES1 is dropped since the walker would stop to aim the head with the stick.
    if (atst && g_recomp_rdram_for_wp_raw)
    {
        const uint8_t* rd = (const uint8_t*)g_recomp_rdram_for_wp_raw;
        const uint16_t thrust = rs64::mips::rh(rd, 0x8010BE30u);
        const uint16_t brake = rs64::mips::rh(rd, 0x8010BE2Au);

        if (btn & thrust) *y = 1.0f;

        if (btn & brake)
        {
            *y = -1.0f;
            btn &= (uint16_t)~brake;
        }
    }

    if (!active)
    {
        // Touch counts as a connected controller (no "NO CONTROLLER" gate on a phone).
        if (g_touch.config().enabled) {
            rs64::touch::Pad tp = poll_touch();
            *buttons = tp.buttons | boot_start_pulse();
            *x = tp.x;
            *y = tp.y;
            flight_invert(x, y);

            return true;
        }

        // No keyboard and no gamepad: keep the fake-controller path so headless
        // runs still clear the "NO CONTROLLER" gate.
        if (fake_controller_enabled())
        {
            // nav/scripted injection already handled above (before resolve).
            static int s_auto = -1;

            if (s_auto < 0) s_auto = env_int("ROGUESQ_AUTO_START", 0);

            uint16_t fb = 0;

            if (s_auto > 0 && (SDL_GetTicks() % (uint32_t)s_auto) < 120u) fb |= N64_START_BUTTON;

            fb |= boot_start_pulse();
            *buttons = fb;
            *x = 0.0f;
            *y = 0.0f;

            return true;
        }

        *buttons = 0;
        *x = 0.0f;
        *y = 0.0f;

        return false;
    }

    static int s_auto = -1;

    if (s_auto < 0) s_auto = env_int("ROGUESQ_AUTO_START", 0);
    if (s_auto > 0 && (SDL_GetTicks() % (uint32_t)s_auto) < 120u) btn |= N64_START_BUTTON;

    btn |= boot_start_pulse();
    rs64::touch::merge(poll_touch(), &btn, x, y);
    pad_gyro_steer(x, y);
    flight_invert(x, y);
    *buttons = btn;

    return true;
}

// The live AT-ST head aim in -1..1: an MCP press's head, else the mouse; 0 while nothing aims it.
extern "C" int rs64_atst_head_live(float* x, float* y)
{

#ifdef RS64_MCP

    if (rs64_mcp_head(x, y))
    {
        return 1;
    }

#endif

    if (!g_atst_head_on) return 0;

    *x = g_atst_head_x;
    *y = g_atst_head_y;

    return 1;
}

// Head angles for updatePlayerAtStBehavior 0x800D1AE0 in the game's own scale (yaw = x * 80, pitch = y * -30); 0 while nothing aims the head.
extern "C" int rs64_atst_head(float* yaw, float* pitch)
{

    float x = 0.0f;
    float y = 0.0f;

    if (!rs64_ls_head(rs64_atst_head_live(&x, &y), &x, &y)) return 0;

    *yaw = x * 80.0f;
    *pitch = y * -30.0f;

    return 1;
}

// Port 0's buttons as the game last read them (the Controls list's hold-A clear).
static std::atomic<uint16_t> s_n64_buttons{0};

uint16_t n64_buttons()
{
    return s_n64_buttons.load();
}

bool get_n64_input(int controller_num, uint16_t* buttons, float* x, float* y)
{

    // While SDL scans for controllers, the game gets the port's last read.
    struct Read { bool ok = false; uint16_t buttons = 0; float x = 0.0f; float y = 0.0f; };
    constexpr int kPorts = 4;
    static Read s_last[kPorts];
    Read& last = s_last[std::clamp(controller_num, 0, kPorts - 1)];
    std::unique_lock<std::timed_mutex> joy_lk(g_sdl_joy_mtx, kJoyWait);

    if (joy_lk.owns_lock())
    {
        last.ok = get_n64_input_live(controller_num, &last.buttons, &last.x, &last.y);
        joy_lk.unlock();
    }

    *buttons = last.buttons;
    *x = last.x;
    *y = last.y;

    const bool ok = last.ok;

    if (controller_num == 0) {
        rs64::host::run_input_filters(0, buttons, x, y);
        s_n64_buttons.store(*buttons);
    }

    return ok;
}

void set_rumble(int controller_num, bool on) {
    rs64::rumble::motor(controller_num, on);
}

ultramodern::input::connected_device_info_t get_connected_device_info(int controller_num)
{

    std::unique_lock<std::mutex> lk(g_bindings_mtx);
    const bool any_joy = g_bindings.joystick_enabled && !g_open_joys.empty();
    lk.unlock();

    if (controller_num == 0 && (controller || any_joy || g_bindings.keyboard_enabled || fake_controller_enabled()))
    {
        const auto pak = g_report_rumble_pak.load() ? ultramodern::input::Pak::RumblePak : ultramodern::input::Pak::None;

        return { ultramodern::input::Device::Controller, pak };
    }

    return { ultramodern::input::Device::None, ultramodern::input::Pak::None };
}

// Controls / rebind window. Runs on the RT64 graphics thread via the ImGui hook
// (SetRenderHookImgui), between NewFrame and Render. All g_bindings mutation is
// under g_bindings_mtx since get_n64_input reads it on the game thread. Only
// active in developer mode (the inspector frame); F6 toggles visibility.
// Index into g_bindings.joy_devices for an open joystick, or -1.
int joy_dev_locked(const OpenJoy& oj) {

    for (size_t d = 0; d < g_bindings.joy_devices.size(); ++d)
    {
        if (g_bindings.joy_devices[d].guid == oj.guid && g_bindings.joy_devices[d].ordinal == oj.ordinal) return (int)d;
    }

    return -1;
}

// After a profile reset, re-register connected joysticks so they get the PC-style defaults again.
void rebind_open_joysticks_locked() {

    for (const OpenJoy& oj : g_open_joys)
    {
        bool added = false;
        const char* name = SDL_JoystickName(oj.joy);
        const int dev = rs64::input::find_or_add_joy_device(g_bindings, oj.guid, oj.ordinal, name ? name : "", &added);

        if (added && dev >= 0)
        {
            rs64::input::add_joystick_defaults(g_bindings, dev, SDL_JoystickNumAxes(oj.joy), SDL_JoystickNumButtons(oj.joy), SDL_JoystickNumHats(oj.joy));
        }
    }

    rebuild_joy_map_locked();
}

namespace {

// One rebind capture at a time (the F6 window or the in-game Controls screen): inputs pressed or moved since capture_begin.
struct CaptureState {
    rs64::input::CaptureFilter filter;
    bool active = false;
    uint8_t keys[SDL_NUM_SCANCODES] = {0};
    uint32_t pad = 0, mouse = 0;
    uint16_t touch = 0;
    float pad_axes[SDL_CONTROLLER_AXIS_MAX] = {0};
    uint32_t vr = 0;
    float vr_axes[2] = {0};
    struct JoySnap { SDL_JoystickID id; std::vector<float> axes; std::vector<uint8_t> buttons, hats; };
    std::vector<JoySnap> joys;

    // The first input pressed, waiting: released alone it binds by itself; a second press while it is down binds the two as a combo.
    bool pending = false;
    rs64::input::Source first;
};

CaptureState s_cap;

// The F6 window (graphics thread) and the Controls screen (game thread) share the capture; taken before g_bindings_mtx.
std::mutex s_cap_mtx;

uint32_t pad_buttons_now()
{

    uint32_t m = 0;

    if (!controller) return 0;

    for (int b = 0; b < SDL_CONTROLLER_BUTTON_MAX; ++b) {
        if (SDL_GameControllerGetButton(controller, (SDL_GameControllerButton)b)) m |= 1u << b;
    }

    return m;
}

} // namespace

void capture_begin(const rs64::input::CaptureFilter& f)
{

    std::lock_guard<std::mutex> cap_lk(s_cap_mtx);
    int nk = 0;
    const uint8_t* ks = SDL_GetKeyboardState(&nk);

    s_cap = CaptureState{};
    s_cap.filter = f;
    s_cap.active = true;
    memcpy(s_cap.keys, ks, std::min(nk, (int)SDL_NUM_SCANCODES));
    s_cap.pad = pad_buttons_now();
    s_cap.mouse = SDL_GetMouseState(nullptr, nullptr);
    s_cap.touch = g_touch_buttons.load();
    g_cap_wheel.store(0);

    for (int a = 0; controller && a < SDL_CONTROLLER_AXIS_MAX; ++a) s_cap.pad_axes[a] = SDL_GameControllerGetAxis(controller, (SDL_GameControllerAxis)a) / 32767.0f;

    s_cap.vr = g_vr_buttons.load();
    s_cap.vr_axes[0] = g_vr_x.load();
    s_cap.vr_axes[1] = g_vr_y.load();

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    for (const OpenJoy& oj : g_open_joys)
    {
        CaptureState::JoySnap s{ oj.id, {}, {}, {} };

        for (int a = 0; a < SDL_JoystickNumAxes(oj.joy); ++a) s.axes.push_back(SDL_JoystickGetAxis(oj.joy, a) / 32767.0f);
        for (int b = 0; b < SDL_JoystickNumButtons(oj.joy); ++b) s.buttons.push_back(SDL_JoystickGetButton(oj.joy, b));
        for (int h = 0; h < SDL_JoystickNumHats(oj.joy); ++h) s.hats.push_back(SDL_JoystickGetHat(oj.joy, h));

        s_cap.joys.push_back(std::move(s));
    }
}

int capture_poll(rs64::input::Source* out)
{

    namespace ri = rs64::input;

    std::lock_guard<std::mutex> cap_lk(s_cap_mtx);

    if (!s_cap.active) return -1;

    int nk = 0;
    const uint8_t* ks = SDL_GetKeyboardState(&nk);
    const uint32_t pad = pad_buttons_now();
    const uint32_t vr = g_vr_buttons.load();
    const bool vr_capture = !s_cap.filter.any && (s_cap.filter.device == ri::Device::Vr);
    const bool start_cancels = !s_cap.filter.any && ((pad & ~s_cap.pad & (1u << SDL_CONTROLLER_BUTTON_START)) || (vr_capture && (vr & ~s_cap.vr & (1u << ri::VrMenu))));
    const uint16_t touch = g_touch_buttons.load();
    const bool touch_cancels = touch & ~s_cap.touch & (rs64::touch::B | rs64::touch::START);

    s_cap.touch = touch;

    if (ks[SDL_SCANCODE_ESCAPE] || start_cancels || touch_cancels)
    {
        s_cap.active = false;

        return -1;
    }

    const auto pressed_now = [&](int sc) { return sc < nk && ks[sc] && !s_cap.keys[sc]; };

    if (s_cap.filter.clear_keys && (pressed_now(SDL_SCANCODE_DELETE) || pressed_now(SDL_SCANCODE_BACKSPACE)))
    {
        s_cap.active = false;

        return 2;
    }

    ri::Source got;
    bool have = false;
    const ri::Source& first = s_cap.first;
    auto offer = [&](const ri::Source& s) {

        // A held axis is offered every poll; the waiting first input never pairs with itself.
        const bool is_first = s_cap.pending && s.kind == first.kind && s.code == first.code && s.dir == first.dir && s.dev == first.dev;

        if (!have && !is_first && ri::capture_accepts(s_cap.filter, s)) {
            got = s;
            have = true;
        }
    };

    for (int sc = 0; sc < nk && sc < SDL_NUM_SCANCODES; ++sc)
    {
        if (ks[sc] && !s_cap.keys[sc]) offer({ ri::SourceKind::Key, sc, 0 });

        s_cap.keys[sc] = ks[sc];
    }

    for (int b = 0; b < SDL_CONTROLLER_BUTTON_MAX; ++b)
    {
        if ((pad >> b & 1) && !(s_cap.pad >> b & 1)) offer({ ri::SourceKind::PadButton, b, 0 });
    }

    s_cap.pad = pad;

    // A trigger or stick half moved past half travel from where it rested when the capture began.
    for (int a = 0; controller && a < SDL_CONTROLLER_AXIS_MAX; ++a)
    {
        const float delta = SDL_GameControllerGetAxis(controller, (SDL_GameControllerAxis)a) / 32767.0f - s_cap.pad_axes[a];

        if (std::fabs(delta) >= 0.5f) offer({ ri::SourceKind::PadAxis, a, (int8_t)(delta > 0.0f ? 1 : -1) });
    }

    // With touch on the pointer is a finger (SDL_HINT_MOUSE_TOUCH_EVENTS, compositor mouse emulation), so its buttons never bind, as in poll_input.
    const uint32_t mb = rs64::touch::shared_config().enabled ? 0 : SDL_GetMouseState(nullptr, nullptr);

    for (int b = 1; b <= 5; ++b)
    {
        if ((mb & SDL_BUTTON(b)) && !(s_cap.mouse & SDL_BUTTON(b))) offer({ ri::SourceKind::MouseButton, b, 0 });
    }

    s_cap.mouse = mb;

    const int wheel = g_cap_wheel.exchange(0);

    if (wheel) offer({ ri::SourceKind::MouseWheel, 0, (int8_t)(wheel > 0 ? 1 : -1) });

    for (int b = 0; b < ri::VrButtonCount; ++b)
    {
        if ((vr >> b & 1u) && !(s_cap.vr >> b & 1u)) offer({ ri::SourceKind::VrButton, b, 0 });
    }

    s_cap.vr = vr;

    const float vr_axes[2] = { g_vr_x.load(), g_vr_y.load() };

    for (int a = 0; a < 2; ++a)
    {
        const float delta = vr_axes[a] - s_cap.vr_axes[a];

        if (std::fabs(delta) >= 0.5f) offer({ ri::SourceKind::VrAxis, a, (int8_t)(delta > 0.0f ? 1 : -1) });
    }

    std::unique_lock<std::mutex> lk(g_bindings_mtx);

    for (const OpenJoy& oj : g_open_joys)
    {
        const int dev = joy_dev_locked(oj);
        const CaptureState::JoySnap* s = nullptr;

        for (const auto& js : s_cap.joys) {
            if (js.id == oj.id) s = &js;
        }

        if (dev < 0 || !s) continue;

        for (int b = 0; b < (int)s->buttons.size(); ++b)
        {
            if (SDL_JoystickGetButton(oj.joy, b) && !s->buttons[b]) offer({ ri::SourceKind::JoyButton, b, 0, (int8_t)dev });
        }

        for (int h = 0; h < (int)s->hats.size(); ++h)
        {
            const uint8_t now_bits = SDL_JoystickGetHat(oj.joy, h) & (uint8_t)~s->hats[h];

            for (int bit = 0; bit < 4; ++bit)
            {
                if (now_bits & (1u << bit)) offer({ ri::SourceKind::JoyHat, h, (int8_t)(1 << bit), (int8_t)dev });
            }
        }

        for (int a = 0; a < (int)s->axes.size(); ++a)
        {
            const float delta = SDL_JoystickGetAxis(oj.joy, a) / 32767.0f - s->axes[a];

            if (std::fabs(delta) < 0.5f) continue;

            int dir = delta > 0.0f ? 1 : -1;

            if (a < 32 && ((g_bindings.joy_devices[dev].invert_axes >> a) & 1u)) dir = -dir;

            offer({ ri::SourceKind::JoyAxis, a, (int8_t)dir, (int8_t)dev });
        }
    }

    // The first input waits for a second one (a combo) or its own release (bound alone).
    ri::RawState now;

    now.keys = ks;
    now.keys_len = nk;
    now.pad = controller;
    now.mouse_buttons = mb;
    now.joys = g_joy_by_dev.data();
    now.joys_len = (int)g_joy_by_dev.size();
    fill_vr_state(now);

    const bool first_down = s_cap.pending && ri::input_down(g_bindings, now, s_cap.first);

    lk.unlock();

    if (s_cap.filter.lever && have)
    {
        *out = got;
        s_cap.active = false;

        return 1;
    }

    if (!s_cap.pending)
    {
        s_cap.pending = have;
        s_cap.first = got;

        return 0;
    }

    ri::Source combo = got;

    combo.with = ri::as_held(s_cap.first);

    if (have && first_down && ri::capture_accepts(s_cap.filter, combo)) {
        *out = combo;
    } else if (!first_down) {
        *out = s_cap.first;
    } else {
        return 0;
    }

    s_cap.active = false;

    return 1;
}

void capture_end()
{

    std::lock_guard<std::mutex> cap_lk(s_cap_mtx);

    s_cap.active = false;
}

bool capture_device_present(rs64::input::Device d)
{

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    switch (d)
    {
        case rs64::input::Device::Gamepad:  return controller != nullptr;
        case rs64::input::Device::Joystick: return !g_open_joys.empty();
        case rs64::input::Device::Vr:       return g_vr_ok.load();
        default:                            return true;
    }
}

void reset_device_bindings(rs64::input::Device d)
{

    std::lock_guard<std::mutex> lk(g_bindings_mtx);

    g_bindings = rs64::input::default_device_bindings(g_bindings, d);

    // Joystick defaults are per device (default_bindings has none), so each open stick gets its own again.
    if (d == rs64::input::Device::Joystick)
    {
        for (const OpenJoy& oj : g_open_joys)
        {
            const int dev = joy_dev_locked(oj);

            if (dev >= 0) rs64::input::add_joystick_defaults(g_bindings, dev, SDL_JoystickNumAxes(oj.joy), SDL_JoystickNumButtons(oj.joy), SDL_JoystickNumHats(oj.joy));
        }
    }

    rs64::input::save_bindings(g_bindings, rs64::input::default_config_path());
}
}
