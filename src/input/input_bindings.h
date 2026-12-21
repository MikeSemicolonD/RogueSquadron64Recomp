#ifndef RS64_INPUT_BINDINGS_H
#define RS64_INPUT_BINDINGS_H

#include <cstdint>
#include <string>
#include <vector>

// N64 button bitmasks (libultra PR/controller.h).
#define N64_A_BUTTON     0x8000
#define N64_B_BUTTON     0x4000
#define N64_Z_TRIG       0x2000
#define N64_START_BUTTON 0x1000
#define N64_U_JPAD       0x0800
#define N64_D_JPAD       0x0400
#define N64_L_JPAD       0x0200
#define N64_R_JPAD       0x0100
#define N64_L_TRIG       0x0020
#define N64_R_TRIG       0x0010
#define N64_U_CBUTTONS   0x0008
#define N64_D_CBUTTONS   0x0004
#define N64_L_CBUTTONS   0x0002
#define N64_R_CBUTTONS   0x0001

struct _SDL_GameController;
struct _SDL_Joystick;

namespace rs64::input {

// N64 controller outputs, as rebindable targets. The analog stick is modeled as
// four directional targets so keys, gamepad axes, and mouse motion all bind the
// same way; x/y are reconstructed from opposing deflections in resolve().
// Look* hold C-Up and point the stick while pressed (the game's look-around), for hats.
// Throttle is a positional axis (full travel, dir picks which end is forward) that sets flight speed directly.
// Roll* (a twist or rudder axis) drive stick X while the Roll button (R) is held, the game's pure roll; pitch stays on the stick.
// ViewIn / ViewOut step the flight camera one view closer or farther (COCKPIT, CLOSE, STANDARD, FAR) per press.
// MenuSelect / MenuBack confirm and go back in menus only, where they win over the flight binding on the same input (a stick's trigger fires and selects).
enum class Target : int {
    A, B, Z, Start,
    DpadUp, DpadDown, DpadLeft, DpadRight,
    LTrig, RTrig,
    CUp, CDown, CLeft, CRight,
    StickUp, StickDown, StickLeft, StickRight,
    LookUp, LookDown, LookLeft, LookRight,
    Throttle,
    RollLeft, RollRight,
    ViewIn, ViewOut,
    MenuSelect, MenuBack,
    Count
};

enum class SourceKind : uint8_t { None, Key, PadButton, PadAxis, MouseButton, MouseAxis, JoyButton, JoyAxis, JoyHat, VrButton, VrAxis, MouseWheel };

// VR controller buttons (VrButton codes; bit n of RawState::vr_buttons).
enum VrButton : int { VrA, VrB, VrX, VrY, VrMenu, VrStickClickL, VrStickClickR, VrTriggerL, VrTriggerR, VrGripL, VrGripR, VrButtonCount };

// The input a combo also needs held (kind None = none).
struct Held {
    SourceKind kind = SourceKind::None;
    int32_t    code = 0;
    int8_t     dir  = 0;
    int8_t     dev  = -1;
};

// One physical input bound to a target.
//   Key:         code = SDL_Scancode
//   PadButton:   code = SDL_GameControllerButton
//   PadAxis:     code = SDL_GameControllerAxis, dir = +1/-1 selects the half-axis
//   MouseButton: code = SDL mouse button index (SDL_BUTTON_LEFT ...)
//   MouseAxis:   code = 0 (x) or 1 (y),         dir = +1/-1 selects the half-axis
//   JoyButton:   code = button index,           dev = Bindings::joy_devices index
//   JoyAxis:     code = axis index, dir = +1/-1, dev
//   JoyHat:      code = hat index, dir = SDL_HAT_UP/RIGHT/DOWN/LEFT bit, dev
//   VrButton:    code = VrButton
//   VrAxis:      code = 0 (x) or 1 (y) of the left thumbstick, dir = +1/-1 (y is up)
//   MouseWheel:  code = 0, dir = +1 (up) / -1 (down); down for the poll its notches arrive in
struct Source {
    SourceKind kind = SourceKind::None;
    int32_t    code = 0;
    int8_t     dir  = 0;
    int8_t     dev  = -1;

    // A combo: this input counts only while `with` is held too.
    Held       with;
};

// A raw (non-gamepad) joystick such as a flight stick or HOTAS throttle, identified by GUID
// plus its ordinal among connected devices with the same GUID.
struct JoyDevice {
    std::string guid;
    int         ordinal     = 0;
    std::string name;
    uint32_t    invert_axes = 0;      // bit n flips axis n
    float       deadzone    = 0.05f;  // fraction of each half-axis
};

// Rumble. The game drives its own 13 Rumble Pak effects; these gate and shape the output.
struct RumbleConfig {
    bool  enabled              = true;
    float strength             = 1.0f;
    bool  scale_hits_by_damage = true;
    bool  sustain_death_spiral = true;
    bool  hit                  = true;   // effect 0
    bool  collision            = true;   // 1-3
    bool  object_collision     = true;   // 4-6
    bool  terrain_scrape       = true;   // 7
    bool  weapons              = true;   // 8-10
    bool  death_spiral         = true;   // 11
    bool  crash                = true;   // 12
};

// DualShock 4 / DualSense lightbar colors (0xRRGGBB) by game state. In a mission the color follows
// health: full -> damaged (half) -> critical (empty), flashing on hits and strobing during the death spiral.
struct LightbarConfig {
    bool     enabled   = true;
    bool     health    = true;
    bool     hit_flash = true;
    uint32_t menu      = 0x193792;  // #193792
    uint32_t cinematic = 0xC05A08;  // #C05A08
    uint32_t mission   = 0x00E050;  // #00E050
    uint32_t damaged   = 0xFFB000;  // #FFB000
    uint32_t critical  = 0xFF1A00;  // #FF1A00
    uint32_t hit       = 0xFFFFFF;  // #FFFFFF
    uint32_t death     = 0xFF0000;  // #FF0000
    uint32_t dead      = 0x200000;  // #200000
};

// The host's function-key shortcuts, in hotkey_name() order.
enum class Hotkey { Inspector, RayTracing, ViewRdram, TexturePacks, Profiler, Controls, Fps, VrLook, RtDebugView, Pause, Step, Dump, Count };

// Each key is an SDL key name ("F1"); "" leaves that shortcut unbound. Off frees every key for game bindings.
struct HotkeyConfig {
    bool enabled = true;
    std::string keys[(int)Hotkey::Count] = { "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12" };
};

const char* hotkey_name(Hotkey h);

// The shortcut on SDL scancode `sc`, or Hotkey::Count when none is (or hotkeys are off).
Hotkey hotkey_at(const HotkeyConfig& c, int sc);

struct Bindings {
    std::vector<Source> targets[(int)Target::Count];
    std::vector<JoyDevice> joy_devices;
    float mouse_sensitivity = 0.05f;  // relative-pixel -> stick deflection
    float mouse_smoothing   = 0.3f;   // 0 = raw per-frame delta, higher = softer onset/recenter (time constant, ~ms/100)
    float mouse_curve       = 1.0f;   // response exponent on [0,1] deflection; >1 eases small movements
    bool  mouse_invert_x    = false;
    bool  mouse_invert_y    = false;
    bool  keyboard_enabled  = true;   // report a controller and read the keyboard
    bool  joystick_enabled  = true;   // read connected raw joysticks
    float stick_range       = 80.0f;  // raw N64 stick value at full gamepad/joystick deflection (hardware ~80; the game saturates at 75/80)

    // Fraction of each gamepad half-axis ignored (joysticks have their own per device).
    float pad_deadzone      = 0.15f;

    // FLIGHT SETTINGS' INVERT X / Y: flip the steering stick from every device while flying.
    bool  flight_invert_x   = false;
    bool  flight_invert_y   = false;

    float throttle_cruise   = 0.5f;   // throttle position [0,1] that gives the craft's cruise speed

    // CONTROLS' INPUT DEVICE: empty lets every device fly, else only this one does (kDeviceKeyboard, kDeviceSticks or a pad_device_id). The name is shown while it is unplugged.
    std::string input_device;
    std::string input_device_name;

    // DualSense trigger resistance [0,1] for thrust/brake feel; 0 turns it off.
    float trigger_resistance = 0.25f;
    RumbleConfig rumble;
    LightbarConfig lightbar;
    HotkeyConfig hotkeys;
};

// Snapshot of live device state handed to resolve() each poll.
struct RawState {
    const uint8_t*          keys         = nullptr;  // SDL_GetKeyboardState array (by scancode)
    int                     keys_len     = 0;
    _SDL_GameController*     pad          = nullptr;  // null if no gamepad
    _SDL_Joystick* const*   joys         = nullptr;  // indexed like Bindings::joy_devices; null entries are disconnected
    int                     joys_len     = 0;
    float                   mouse_dx     = 0.0f;      // relative motion this frame (already smoothed by caller)
    float                   mouse_dy     = 0.0f;
    float                   mouse_curve  = 1.0f;       // response exponent applied to mouse-axis deflection
    uint32_t                mouse_buttons= 0;          // SDL_GetMouseState button mask
    bool                    mouse_active = false;      // relative capture engaged

    // Wheel notches since the last poll, up positive.
    int                     mouse_wheel  = 0;

    // VR controllers: whether they report input, the held VrButton bits and the left thumbstick (y up).
    bool                    vr           = false;
    uint32_t                vr_buttons   = 0;
    float                   vr_x         = 0.0f;
    float                   vr_y         = 0.0f;
};

Bindings default_bindings();

// UI helpers.
int         target_count();                    // == (int)Target::Count
const char* target_label(Target t);            // "A", "StickLeft", ...
std::string source_label(const Source& s);     // "Space", "pad:a", "mouse:left", "mouseX+", "J1 axis2-"

// Resolve device state into an N64 button mask + analog x/y in [-1,1].
// Returns true if the profile is an active input source (keyboard_enabled, a
// gamepad, or a connected joystick), false to signal "no controller".
bool resolve(const Bindings& b, const RawState& s, uint16_t* buttons, float* x, float* y);

// -1 while a VIEW IN input is down, +1 for VIEW OUT, else 0.
int view_step(const Bindings& b, const RawState& s);

// N64 A while a MENU SELECT input is down and B for MENU BACK, for menu_buttons' fixed inputs.
uint16_t menu_bound_mask(const Bindings& b, const RawState& s);

// MenuSelect and MenuBack: a menu-only layer, so its inputs never swap with a flight action's.
bool is_menu_target(Target t);

// Throttle lever position in [0,1] (0 = back, 1 = forward) from the first connected Throttle bind, or -1 if none.
float throttle_position(const Bindings& b, const RawState& s);

// Target speed for throttle position p: back = min, p == cruise_at = cruise, forward = max (piecewise linear).
float throttle_speed(float p, float cruise_at, float min_speed, float cruise_speed, float max_speed);

// Joystick axis in [-1,1] with the device's invert applied (no deadzone). 0 if disconnected.
float joy_axis(const Bindings& b, const RawState& s, int dev, int axis);

// Whether a source's own input is past half travel, its `with` ignored (rebind capture).
bool input_down(const Bindings& b, const RawState& s, const Source& src);

// The source's `with` as a source of its own, and a held input as a combo's `with`.
Source held_source(const Held& h);
Held as_held(const Source& s);

// Index of the device with this GUID + ordinal, adding it if new (*added = true).
int find_or_add_joy_device(Bindings& b, const std::string& guid, int ordinal, const std::string& name, bool* added);

// Bind the PC version's (Rogue Squadron 3D) joystick layout for a newly seen device: X/Y steer,
// hat looks, buttons fire/secondary/thrust/brake/special/fire mode/roll/view. A device named
// "throttle", or a stick with exactly three axes (X, Y, throttle), gets its throttle axis bound
// to Throttle (positional speed). Other axes are left for the Controls window.
void add_joystick_defaults(Bindings& b, int dev, int num_axes, int num_buttons, int num_hats);

// MENU SELECT on button 0 and MENU BACK on button 1 of a stick (not a throttle unit). Part of add_joystick_defaults; load_bindings adds them to sticks a file saved before they existed.
void add_joystick_menu_defaults(Bindings& b, int dev, int num_buttons);

// The in-game Controls screen: bindings shown and edited per device (the mouse counts as keyboard).
enum class Device : uint8_t { Keyboard, Gamepad, Joystick, Vr };

Device device_of(const Source& s);

// One list row: a target named by its action under the game's Luke preset (menu font: upper case).
struct ControlRow { Target target; const char* action; };

std::vector<ControlRow> control_rows(Device d);

// Index into b.targets[t] of the first source of device d, or -1.
int shown_source(const Bindings& b, Target t, Device d);

// Index into b.targets[t] of device d's source in list column n (0 first, 1 second; later ones are never shown), or -1.
int nth_source(const Bindings& b, Target t, Device d, int n);

// Bind `got` in column `column` of t's row for device d, in place. If another target shows `got` in one of its two columns, it takes
// t's old binding there (or loses it if t had none) and is returned; if t's own other column holds it, the columns swap. Else Target::Count.
Target rebind(Bindings& b, Target t, Device d, const Source& got, int column = 0);

// Removes t's binding in column `column` for device d (a second one moves up to the first column).
void clear_binding(Bindings& b, Target t, Device d, int column);

// Upper-case, menu-font-safe name ("LEFT SHIFT", "PAD A", "J1 AXIS 2 <", a combo "L GRIP - R GRIP"); "--" for no source.
std::string menu_source_name(const Source& s);

// N64 buttons from inputs that always work in menus, whatever the bindings say: Return/Enter, Space, Backspace, Esc, arrows; pad A, B, Start, D-pad; VR A, B, Menu. Esc is B (back), or START on the pause menu so it resumes.
uint16_t menu_fixed_mask(const RawState& s, bool esc_is_start = false);

// A menu's buttons: while a fixed menu input is held, its button replaces the menu buttons the bindings add (Return bound to fire is only A).
uint16_t menu_buttons(uint16_t bound, uint16_t fixed);

// Mouse buttons with none while unfocused, and any pressed just after the window gains focus (the click into it) held back until released.
struct FocusClickFilter { bool was_focused = false; uint32_t swallow = 0; uint32_t focus_ms = 0; };

uint32_t filter_focus_click(FocusClickFilter& f, bool focused, uint32_t buttons, uint32_t now_ms);

// Bindings::input_device values besides a pad's "pad:<guid>:<ordinal>". Sticks is every flight stick together, so a split stick and throttle fly as one.
inline constexpr const char* kDeviceKeyboard = "keyboard";
inline constexpr const char* kDeviceSticks = "sticks";

// Leaves only `device` in s (pad: the connected pad it names, or null). False when that device is not connected.
bool lock_device(RawState& s, const std::string& device, _SDL_GameController* pad);

// A device name as the menu font draws it, cut with "..." past 18 characters.
std::string menu_device_name(const std::string& name);

// Which inputs a rebind capture takes: anything (the F6 window), or one device's. Mouse motion never binds. With clear_keys, Delete and Backspace clear the binding instead.
// lever: axes only, bound as soon as one moves, since a throttle lever stays where it is pushed and never releases.
struct CaptureFilter { bool any = true; Device device = Device::Keyboard; bool clear_keys = false; bool lever = false; };

bool capture_accepts(const CaptureFilter& f, const Source& s);

// `cur` with device d's sources on every target reset to default_bindings().
Bindings default_device_bindings(const Bindings& cur, Device d);

// roguesq_input.json next to the executable.
std::string default_config_path();

// Parse a bindings JSON file into `b`. Returns false if the file is missing or
// unparseable (b is left untouched); malformed individual sources are skipped.
bool load_bindings(Bindings& b, const std::string& path);

// Write `b` to `path` (human-readable source names). Returns false on I/O error.
bool save_bindings(const Bindings& b, const std::string& path);

} // namespace rs64::input

#endif
