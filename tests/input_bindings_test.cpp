// cmake --build build --config Debug --target input_bindings_test
#define SDL_MAIN_HANDLED
#ifdef _WIN32
#include "SDL.h"
#else
#include "SDL2/SDL.h"
#endif
#include "../src/input/input_bindings.h"
#include <algorithm>
#include <cassert>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>

using namespace rs64::input;

static bool near(float a, float b) { return std::fabs(a - b) < 1e-3f; }

static Source key(int sc) { return Source{ SourceKind::Key, sc, 0 }; }

static bool same(const Source& p, const Source& q) {
    return p.kind == q.kind && p.code == q.code && p.dir == q.dir && p.dev == q.dev;
}

static bool holds(const Bindings& b, Target t, const Source& s)
{

    for (const Source& x : b.targets[(int)t]) {
        if (same(x, s)) return true;
    }

    return false;
}

static bool font_safe(const std::string& s)
{

    for (char c : s) {
        if (!(std::isupper((unsigned char)c) || std::isdigit((unsigned char)c) || std::strchr(" ;:_'/&\",!?-<>{}.", c))) return false;
    }

    return !s.empty();
}

// Rebind-menu logic: device classes, rows, swap.
static void controls_menu_checks()
{

    // device_of_classifies_sources
    assert(device_of(key(SDL_SCANCODE_W)) == Device::Keyboard);
    assert(device_of(Source{ SourceKind::MouseButton, 1, 0 }) == Device::Keyboard);
    assert(device_of(Source{ SourceKind::MouseAxis, 0, 1 }) == Device::Keyboard);
    assert(device_of(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERLEFT, 1 }) == Device::Gamepad);
    assert(device_of(Source{ SourceKind::JoyHat, 0, SDL_HAT_UP, 0 }) == Device::Joystick);

    // rows_for_keyboard_skip_start_throttle_roll
    const std::vector<ControlRow> kr = control_rows(Device::Keyboard);
    assert(!kr.empty() && kr[0].target == Target::A && std::strcmp(kr[0].action, "THRUST") == 0);

    for (const ControlRow& r : kr) {
        assert(r.target != Target::Start && r.target != Target::Throttle && r.target != Target::RollLeft && r.target != Target::RollRight);
        assert(font_safe(r.action));
    }

    // rows_for_joystick_include_throttle_and_roll
    bool thr = false, roll = false;

    for (const ControlRow& r : control_rows(Device::Joystick)) {
        thr = thr || r.target == Target::Throttle;
        roll = roll || r.target == Target::RollLeft;
        assert(r.target != Target::Start);
    }

    assert(thr && roll);

    // rebind_keeps_other_sources
    Bindings b = default_bindings();
    assert(b.targets[(int)Target::A][0].code == SDL_SCANCODE_W);
    assert(rebind(b, Target::A, Device::Keyboard, key(SDL_SCANCODE_G)) == Target::Count);
    assert(b.targets[(int)Target::A][0].code == SDL_SCANCODE_G);
    assert(holds(b, Target::A, key(SDL_SCANCODE_RETURN)) && !holds(b, Target::A, key(SDL_SCANCODE_W)));
    assert(b.targets[(int)Target::A][shown_source(b, Target::A, Device::Keyboard)].code == SDL_SCANCODE_G);
    assert(holds(b, Target::A, Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, 1 }));

    // rebind_swaps_matched_source_in_place
    b = default_bindings();
    const size_t b_space = 0;
    assert(same(b.targets[(int)Target::B][b_space], key(SDL_SCANCODE_SPACE)));
    assert(rebind(b, Target::A, Device::Keyboard, key(SDL_SCANCODE_SPACE)) == Target::B);
    assert(same(b.targets[(int)Target::A][0], key(SDL_SCANCODE_SPACE)));
    assert(same(b.targets[(int)Target::B][b_space], key(SDL_SCANCODE_W)));
    assert(holds(b, Target::B, key(SDL_SCANCODE_BACKSPACE)) && holds(b, Target::B, Source{ SourceKind::MouseButton, SDL_BUTTON_LEFT, 0 }));
    assert(holds(b, Target::A, key(SDL_SCANCODE_RETURN)));

    // rebind_swap_with_second_column: Return is THRUST's second (shown) column, so THRUST gets Space there.
    b = default_bindings();
    assert(rebind(b, Target::B, Device::Keyboard, key(SDL_SCANCODE_RETURN)) == Target::A);
    assert(same(b.targets[(int)Target::B][0], key(SDL_SCANCODE_RETURN)));
    assert(!holds(b, Target::A, key(SDL_SCANCODE_RETURN)));
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 1)], key(SDL_SCANCODE_SPACE)));
    assert(same(b.targets[(int)Target::A][0], key(SDL_SCANCODE_W)));

    // Columns: THRUST shows W | Return; binding column 1 replaces Return, a third keyboard source is never shown.
    b = default_bindings();
    assert(nth_source(b, Target::A, Device::Keyboard, 0) == shown_source(b, Target::A, Device::Keyboard));
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 1)], key(SDL_SCANCODE_RETURN)));
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 2)], Source{ SourceKind::MouseButton, SDL_BUTTON_MIDDLE, 0 }));
    assert(nth_source(b, Target::A, Device::Keyboard, 3) == -1);
    assert(rebind(b, Target::A, Device::Keyboard, key(SDL_SCANCODE_G), 1) == Target::Count);
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 0)], key(SDL_SCANCODE_W)));
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 1)], key(SDL_SCANCODE_G)));

    // An empty second column is filled; binding the row's own other input swaps the two columns.
    b = default_bindings();
    assert(nth_source(b, Target::Z, Device::Keyboard, 1) == -1);
    rebind(b, Target::Z, Device::Keyboard, key(SDL_SCANCODE_K), 1);
    assert(same(b.targets[(int)Target::Z][nth_source(b, Target::Z, Device::Keyboard, 1)], key(SDL_SCANCODE_K)));
    assert(rebind(b, Target::Z, Device::Keyboard, key(SDL_SCANCODE_S), 1) == Target::Count);
    assert(same(b.targets[(int)Target::Z][nth_source(b, Target::Z, Device::Keyboard, 0)], key(SDL_SCANCODE_K)));
    assert(same(b.targets[(int)Target::Z][nth_source(b, Target::Z, Device::Keyboard, 1)], key(SDL_SCANCODE_S)));

    // clear_binding removes one column; the other moves up to column 0 and other devices keep theirs.
    b = default_bindings();
    clear_binding(b, Target::A, Device::Keyboard, 0);
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 0)], key(SDL_SCANCODE_RETURN)));
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 1)], Source{ SourceKind::MouseButton, SDL_BUTTON_MIDDLE, 0 }));
    assert(nth_source(b, Target::A, Device::Gamepad, 0) >= 0);
    clear_binding(b, Target::A, Device::Keyboard, 1);
    assert(same(b.targets[(int)Target::A][nth_source(b, Target::A, Device::Keyboard, 0)], key(SDL_SCANCODE_RETURN)));
    assert(nth_source(b, Target::A, Device::Keyboard, 1) == -1);

    // rebind_same_source_is_noop
    b = default_bindings();
    const size_t n_a = b.targets[(int)Target::A].size();
    assert(rebind(b, Target::A, Device::Keyboard, key(SDL_SCANCODE_W)) == Target::Count);
    assert(b.targets[(int)Target::A].size() == n_a && same(b.targets[(int)Target::A][0], key(SDL_SCANCODE_W)));

    // rebind_hidden_source_is_taken_not_swapped: B's mouse-left is not its shown keyboard binding (Space is), so B just loses it.
    b = default_bindings();
    const Source lmb{ SourceKind::MouseButton, SDL_BUTTON_LEFT, 0 };
    assert(rebind(b, Target::A, Device::Keyboard, lmb) == Target::Count);
    assert(same(b.targets[(int)Target::A][0], lmb));
    assert(!holds(b, Target::B, lmb) && !holds(b, Target::B, key(SDL_SCANCODE_W)));
    assert(same(b.targets[(int)Target::B][shown_source(b, Target::B, Device::Keyboard)], key(SDL_SCANCODE_SPACE)));

    // A target with no source of the device gets the captured one appended; the giver loses it.
    b = default_bindings();
    assert(shown_source(b, Target::LookUp, Device::Keyboard) == -1);
    assert(rebind(b, Target::LookUp, Device::Keyboard, key(SDL_SCANCODE_Q)) == Target::Count);
    assert(holds(b, Target::LookUp, key(SDL_SCANCODE_Q)) && !holds(b, Target::CUp, key(SDL_SCANCODE_Q)));

    // default_device_bindings restores one device only.
    b = default_bindings();
    rebind(b, Target::A, Device::Keyboard, key(SDL_SCANCODE_G));
    rebind(b, Target::A, Device::Gamepad, Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_Y, 0 });
    b = default_device_bindings(b, Device::Keyboard);
    assert(same(b.targets[(int)Target::A][shown_source(b, Target::A, Device::Keyboard)], key(SDL_SCANCODE_W)));
    assert(b.targets[(int)Target::A][shown_source(b, Target::A, Device::Gamepad)].code == SDL_CONTROLLER_BUTTON_Y);

    // menu_source_name_is_font_safe
    assert(menu_source_name(key(SDL_SCANCODE_LSHIFT)) == "L SHIFT");
    assert(menu_source_name(Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_A, 0 }) == "PAD A");
    assert(font_safe(menu_source_name(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERLEFT, 1 })));
    assert(menu_source_name(Source{ SourceKind::MouseButton, 1, 0 }) == "MOUSE 1");
    assert(menu_source_name(Source{ SourceKind::MouseAxis, 1, -1 }) == "MOUSE UP");
    assert(menu_source_name(Source{ SourceKind::MouseAxis, 0, 1 }) == "MOUSE RIGHT");
    assert(menu_source_name(Source{ SourceKind::MouseAxis, 1, 0 }) == "MOUSE Y");
    assert(menu_source_name(Source{ SourceKind::JoyAxis, 2, -1, 0 }) == "J1 AX 2 <");
    assert(menu_source_name(Source{ SourceKind::JoyButton, 3, 0, 0 }) == "J1 BTN 3");
    assert(menu_source_name(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERLEFT, 1 }) == "LT");
    assert(menu_source_name(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_RIGHTX, -1 }) == "RS LEFT");
    assert(menu_source_name(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_LEFTY, -1 }) == "LS UP");
    assert(menu_source_name(Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_LEFTY, 0 }) == "LS Y");
    assert(menu_source_name(Source{ SourceKind::JoyAxis, 1, 1, 0 }) == "J1 DOWN");
    assert(menu_source_name(Source{ SourceKind::JoyAxis, 2, 0, 0 }) == "J1 AX 2");
    assert(menu_source_name(Source{ SourceKind::VrAxis, 1, 1 }) == "STICK UP");
    assert(menu_source_name(Source{}) == "--");
    assert(font_safe(menu_source_name(key(SDL_SCANCODE_KP_PLUS))));

    // Punctuation keys get names: ';' '/' '"' '&' '_' are scroll arrows, the period and blank in the menu font.
    assert(menu_source_name(key(SDL_SCANCODE_SEMICOLON)) == "SEMICOLON");
    assert(menu_source_name(key(SDL_SCANCODE_SLASH)) == "SLASH");
    assert(menu_source_name(key(SDL_SCANCODE_LEFTBRACKET)) == "L BRACKET");
    assert(menu_source_name(key(SDL_SCANCODE_GRAVE)) == "GRAVE");

    // menu_buttons_fixed_wins: a held menu key's own button replaces what its binding adds, and a flight action's A or B never reaches a menu.
    assert(menu_buttons(0x4000, 0x8000) == 0x8000);
    assert(menu_buttons(0x4000 | 0x0020, 0x8000) == (0x8000 | 0x0020));
    assert(menu_buttons(0x4000, 0) == 0);
    assert(menu_buttons(0x8000 | 0x0020, 0) == 0x0020);

    // capture_filter_keyboard_takes_mouse_buttons_not_motion
    const CaptureFilter kf{ false, Device::Keyboard };
    assert(capture_accepts(kf, key(SDL_SCANCODE_G)));
    assert(capture_accepts(kf, Source{ SourceKind::MouseButton, 2, 0 }));
    assert(!capture_accepts(kf, Source{ SourceKind::MouseAxis, 0, 1 }));
    assert(!capture_accepts(kf, Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_A, 0 }));

    // capture_filter_gamepad_takes_pad_axis
    const CaptureFilter gf{ false, Device::Gamepad };
    assert(capture_accepts(gf, Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, 1 }));
    assert(capture_accepts(gf, Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_B, 0 }));
    assert(!capture_accepts(gf, key(SDL_SCANCODE_G)));

    // capture_filter_joystick_rejects_keys
    const CaptureFilter jf{ false, Device::Joystick };
    assert(!capture_accepts(jf, key(SDL_SCANCODE_G)));
    assert(capture_accepts(jf, Source{ SourceKind::JoyAxis, 2, -1, 1 }));

    // The F6 window takes anything but mouse motion.
    const CaptureFilter af{};
    assert(capture_accepts(af, key(SDL_SCANCODE_G)) && capture_accepts(af, Source{ SourceKind::JoyHat, 0, 1, 0 }));
    assert(!capture_accepts(af, Source{ SourceKind::MouseAxis, 1, -1 }));

    // A throttle capture takes axes only.
    const CaptureFilter tf{ true, Device::Keyboard, false, true };
    assert(capture_accepts(tf, Source{ SourceKind::JoyAxis, 2, -1, 0 }) && capture_accepts(tf, Source{ SourceKind::PadAxis, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, 1 }));
    assert(!capture_accepts(tf, key(SDL_SCANCODE_G)) && !capture_accepts(tf, Source{ SourceKind::JoyButton, 0, 0, 0 }));

    // menu_fixed_mask_keyboard: Esc and the arrows act in menus whatever the bindings say; confirm and back are MENU SELECT / MENU BACK.
    uint8_t keys[SDL_NUM_SCANCODES] = {0};
    RawState st;
    st.keys = keys;
    st.keys_len = SDL_NUM_SCANCODES;
    assert(menu_fixed_mask(st) == 0);
    keys[SDL_SCANCODE_RETURN] = 1;
    keys[SDL_SCANCODE_BACKSPACE] = 1;
    assert(menu_fixed_mask(st) == 0);
    keys[SDL_SCANCODE_RETURN] = 0;
    keys[SDL_SCANCODE_BACKSPACE] = 0;

    // menu_select_is_fire: by default fire blasters (Space) and Enter select, fire secondary (Alt) and Backspace go back, and thrust (W) is no menu button.
    const Bindings kd = default_bindings();
    const uint16_t ab = N64_A_BUTTON | N64_B_BUTTON;
    uint16_t kbtn = 0;
    float kx = 0, ky = 0;
    const auto in_menu = [&] {

        resolve(kd, st, &kbtn, &kx, &ky);

        return (uint16_t)(menu_buttons(kbtn, menu_fixed_mask(st) | menu_bound_mask(kd, st)) & ab);
    };

    for (const int sc : { SDL_SCANCODE_SPACE, SDL_SCANCODE_RETURN }) {
        keys[sc] = 1;
        assert(in_menu() == N64_A_BUTTON);
        keys[sc] = 0;
    }

    for (const int sc : { SDL_SCANCODE_LALT, SDL_SCANCODE_BACKSPACE }) {
        keys[sc] = 1;
        assert(in_menu() == N64_B_BUTTON);
        keys[sc] = 0;
    }

    // The mouse's fire buttons are its menu buttons too: left click selects, right click goes back.
    assert(holds(kd, Target::MenuSelect, Source{ SourceKind::MouseButton, SDL_BUTTON_LEFT, 0 }) && holds(kd, Target::MenuBack, Source{ SourceKind::MouseButton, SDL_BUTTON_RIGHT, 0 }));

    keys[SDL_SCANCODE_W] = 1;
    assert(in_menu() == 0);
    resolve(kd, st, &kbtn, &kx, &ky);
    assert(kbtn & N64_A_BUTTON);
    keys[SDL_SCANCODE_W] = 0;

    // Every device's Controls page lists the two menu rows.
    for (const Device d : { Device::Keyboard, Device::Gamepad, Device::Joystick, Device::Vr }) {
        const std::vector<ControlRow> rows = control_rows(d);
        assert(std::count_if(rows.begin(), rows.end(), [](const ControlRow& r) { return is_menu_target(r.target); }) == 2);
    }

    keys[SDL_SCANCODE_ESCAPE] = 1;
    keys[SDL_SCANCODE_UP] = 1;
    assert(menu_fixed_mask(st) == (0x4000 | 0x0800));
    assert(menu_fixed_mask(st, true) == (0x1000 | 0x0800));
}

static Source vr(int code) { return Source{ SourceKind::VrButton, code, 0 }; }

static Source combo(Source main, const Source& held)
{

    main.with = as_held(held);

    return main;
}

// Combos: a binding counts only while its `with` is held, and an active combo hides the plain binding of its own input.
static void combo_checks()
{

    uint8_t keys[SDL_NUM_SCANCODES] = {0};
    RawState st;
    uint16_t btn = 0;
    float x = 0, y = 0;

    st.keys = keys;
    st.keys_len = SDL_NUM_SCANCODES;

    Bindings b;
    b.targets[(int)Target::RTrig].push_back(combo(key(SDL_SCANCODE_E), key(SDL_SCANCODE_LSHIFT)));
    b.targets[(int)Target::CDown].push_back(key(SDL_SCANCODE_E));

    keys[SDL_SCANCODE_E] = 1;
    resolve(b, st, &btn, &x, &y);
    assert(!(btn & N64_R_TRIG) && (btn & N64_D_CBUTTONS));

    keys[SDL_SCANCODE_LSHIFT] = 1;
    resolve(b, st, &btn, &x, &y);
    assert((btn & N64_R_TRIG) && !(btn & N64_D_CBUTTONS));

    keys[SDL_SCANCODE_E] = 0;
    resolve(b, st, &btn, &x, &y);
    assert(!(btn & N64_R_TRIG) && !(btn & N64_D_CBUTTONS));
    keys[SDL_SCANCODE_LSHIFT] = 0;

    // input_down reads the source's own input only.
    keys[SDL_SCANCODE_E] = 1;
    assert(input_down(b, st, b.targets[(int)Target::RTrig][0]));
    keys[SDL_SCANCODE_E] = 0;

    // Names: the held input first.
    assert(menu_source_name(b.targets[(int)Target::RTrig][0]) == "L SHIFT - E");
    assert(font_safe(menu_source_name(b.targets[(int)Target::RTrig][0])));
    assert(source_label(b.targets[(int)Target::RTrig][0]) == "Left Shift+E");

    // Rebinding to a combo stores it; the same input without the held one is a different binding.
    Bindings rb = default_bindings();
    rebind(rb, Target::RTrig, Device::Keyboard, combo(key(SDL_SCANCODE_E), key(SDL_SCANCODE_LSHIFT)));
    const Source& shown = rb.targets[(int)Target::RTrig][shown_source(rb, Target::RTrig, Device::Keyboard)];
    assert(shown.code == SDL_SCANCODE_E && shown.with.kind == SourceKind::Key && shown.with.code == SDL_SCANCODE_LSHIFT);

    // JSON keeps the combo.
    assert(save_bindings(b, "combo_test.json"));
    Bindings r;
    assert(load_bindings(r, "combo_test.json"));
    remove("combo_test.json");
    assert(r.targets[(int)Target::RTrig].size() == 1);
    assert(r.targets[(int)Target::RTrig][0].with.kind == SourceKind::Key && r.targets[(int)Target::RTrig][0].with.code == SDL_SCANCODE_LSHIFT);
    assert(r.targets[(int)Target::CDown][0].with.kind == SourceKind::None);
}

// Function-key shortcuts: F1-F12 by default, rebindable by SDL key name, one unbindable, all off at once; the JSON keeps them.
static void hotkey_checks()
{

    HotkeyConfig c;

    assert(hotkey_at(c, SDL_SCANCODE_F1) == Hotkey::Inspector);
    assert(hotkey_at(c, SDL_SCANCODE_F10) == Hotkey::Pause);
    assert(hotkey_at(c, SDL_SCANCODE_P) == Hotkey::Count);

    c.keys[(int)Hotkey::Pause] = "P";
    c.keys[(int)Hotkey::Fps] = "";

    assert(hotkey_at(c, SDL_SCANCODE_P) == Hotkey::Pause);
    assert(hotkey_at(c, SDL_SCANCODE_F10) == Hotkey::Count);
    assert(hotkey_at(c, SDL_SCANCODE_F7) == Hotkey::Count);

    Bindings b = default_bindings();

    b.hotkeys = c;
    b.hotkeys.enabled = false;
    assert(hotkey_at(b.hotkeys, SDL_SCANCODE_P) == Hotkey::Count);
    assert(save_bindings(b, "hotkey_test.json"));

    Bindings r;

    assert(load_bindings(r, "hotkey_test.json"));
    remove("hotkey_test.json");
    assert(!r.hotkeys.enabled && r.hotkeys.keys[(int)Hotkey::Pause] == "P" && r.hotkeys.keys[(int)Hotkey::Fps].empty() && r.hotkeys.keys[(int)Hotkey::Dump] == "F12");
}

// VR controllers are a device of their own: today's layout as defaults, the grips unbound, the left stick steers.
static void vr_checks()
{

    RawState st;
    uint16_t btn = 0;
    float x = 0, y = 0;
    const Bindings b = default_bindings();

    assert(device_of(vr(VrA)) == Device::Vr && device_of(Source{ SourceKind::VrAxis, 0, 1 }) == Device::Vr);

    // No keyboard, pad or joystick, but VR input: active.
    Bindings only_vr = b;
    only_vr.keyboard_enabled = false;
    assert(!resolve(only_vr, st, &btn, &x, &y));
    st.vr = true;
    assert(resolve(only_vr, st, &btn, &x, &y));

    st.vr_buttons = 1u << VrA;
    resolve(b, st, &btn, &x, &y);
    assert(btn == N64_B_BUTTON);

    st.vr_buttons = 1u << VrGripL;
    resolve(b, st, &btn, &x, &y);
    assert(!(btn & N64_R_TRIG));

    // vr_drops_look_around: the head looks around in VR, so the look-around key gives no C-Up there.
    uint8_t look_keys[SDL_NUM_SCANCODES] = {0};
    look_keys[SDL_SCANCODE_Q] = 1;
    RawState look = st;
    look.vr_buttons = 0;
    look.keys = look_keys;
    look.keys_len = SDL_NUM_SCANCODES;
    resolve(b, look, &btn, &x, &y);
    assert(!(btn & N64_U_CBUTTONS));
    look.vr = false;
    resolve(b, look, &btn, &x, &y);
    assert(btn & N64_U_CBUTTONS);

    st.vr_buttons = (1u << VrGripL) | (1u << VrGripR);
    resolve(b, st, &btn, &x, &y);
    assert(btn == 0);

    st.vr_buttons = 0;
    st.vr_x = 1.0f;
    st.vr_y = 1.0f;
    resolve(b, st, &btn, &x, &y);
    assert(near(x, 80.0f / 127.0f) && near(y, 80.0f / 127.0f));
    st.vr_x = st.vr_y = 0.0f;

    // Roll has no VR default.
    assert(shown_source(b, Target::RTrig, Device::Vr) < 0);
    assert(font_safe(menu_source_name(Source{ SourceKind::VrAxis, 0, -1 })));

    // Menus: VR Menu pauses whatever the bindings say; A selects and B backs out through MENU SELECT / MENU BACK.
    st.vr_buttons = (1u << VrA) | (1u << VrMenu);
    assert(menu_fixed_mask(st) == N64_START_BUTTON);
    assert(menu_bound_mask(b, st) == N64_A_BUTTON);
    st.vr_buttons = 1u << VrB;
    assert(menu_bound_mask(b, st) == N64_B_BUTTON);
    st.vr_buttons = 0;

    // A VR capture takes VR inputs only; resetting VR leaves the keyboard alone.
    assert(capture_accepts(CaptureFilter{ false, Device::Vr }, vr(VrX)) && !capture_accepts(CaptureFilter{ false, Device::Vr }, key(SDL_SCANCODE_G)));
    Bindings rb = b;
    rebind(rb, Target::A, Device::Vr, vr(VrY));
    rebind(rb, Target::A, Device::Keyboard, key(SDL_SCANCODE_G));
    rb = default_device_bindings(rb, Device::Vr);
    assert(rb.targets[(int)Target::A][shown_source(rb, Target::A, Device::Vr)].code == VrTriggerR);
    assert(rb.targets[(int)Target::A][shown_source(rb, Target::A, Device::Keyboard)].code == SDL_SCANCODE_G);

    // JSON keeps VR sources and a VR combo.
    Bindings gb = b;
    rebind(gb, Target::RTrig, Device::Vr, combo(vr(VrGripR), vr(VrGripL)));
    assert(save_bindings(gb, "vr_test.json"));
    Bindings r;
    assert(load_bindings(r, "vr_test.json"));
    remove("vr_test.json");
    const Source& roll = r.targets[(int)Target::RTrig][shown_source(r, Target::RTrig, Device::Vr)];
    assert(roll.kind == SourceKind::VrButton && roll.with.kind == SourceKind::VrButton);
    assert(r.targets[(int)Target::A][shown_source(r, Target::A, Device::Vr)].code == VrTriggerR);
}

// menu_fixed_mask_pad: pad Start and the D-pad; A and B through MENU SELECT / MENU BACK.
static void menu_fixed_pad_checks()
{

    const int vi = SDL_JoystickAttachVirtual(SDL_JOYSTICK_TYPE_GAMECONTROLLER, 6, SDL_CONTROLLER_BUTTON_MAX, 0);
    assert(vi >= 0 && SDL_IsGameController(vi));
    SDL_GameController* pad = SDL_GameControllerOpen(vi);
    SDL_Joystick* pj = SDL_GameControllerGetJoystick(pad);
    assert(pad);

    RawState st;
    st.pad = pad;
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_B, 1);
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_START, 1);
    SDL_GameControllerUpdate();
    assert(menu_fixed_mask(st) == 0x1000);
    assert(menu_bound_mask(default_bindings(), st) == 0x4000);
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_B, 0);
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_START, 0);
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_A, 1);
    SDL_JoystickSetVirtualButton(pj, SDL_CONTROLLER_BUTTON_DPAD_DOWN, 1);
    SDL_GameControllerUpdate();
    assert(menu_fixed_mask(st) == 0x0400);
    assert(menu_bound_mask(default_bindings(), st) == 0x8000);

    // pad_deadzone_is_tunable: a stick at 40% steers at the default dead zone and not at 0.5.
    Bindings b = default_bindings();
    uint8_t keys[SDL_NUM_SCANCODES] = {0};
    uint16_t btn = 0;
    float x = 0, y = 0;
    st.keys = keys;
    st.keys_len = SDL_NUM_SCANCODES;
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_LEFTX, (int16_t)(0.4f * 32767));
    SDL_GameControllerUpdate();
    resolve(b, st, &btn, &x, &y);
    assert(x > 0.0f);
    b.pad_deadzone = 0.5f;
    resolve(b, st, &btn, &x, &y);
    assert(near(x, 0.0f));

    Bindings r;
    b.trigger_resistance = 0.25f;
    assert(save_bindings(b, "pad_deadzone_test.json") && load_bindings(r, "pad_deadzone_test.json"));
    remove("pad_deadzone_test.json");
    assert(near(r.pad_deadzone, 0.5f) && near(r.trigger_resistance, 0.25f));

    // Pad triggers bound to A/Z drive the throttle from cruise: released = the game's own speed, RT = full, LT = stop, both = cruise.
    b = default_bindings();
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_TRIGGERLEFT, -32768);
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, -32768);
    SDL_GameControllerUpdate();
    assert(throttle_position(b, st) < 0.0f);
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, 32767);
    SDL_GameControllerUpdate();
    assert(near(throttle_position(b, st), 1.0f));
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_TRIGGERLEFT, 32767);
    SDL_GameControllerUpdate();
    assert(near(throttle_position(b, st), 0.5f));
    SDL_JoystickSetVirtualAxis(pj, SDL_CONTROLLER_AXIS_TRIGGERRIGHT, -32768);
    SDL_GameControllerUpdate();
    assert(near(throttle_position(b, st), 0.0f));

    SDL_GameControllerClose(pad);
    SDL_JoystickDetachVirtual(vi);
}

int main() {

#ifdef _WIN32
    // A failed assert prints and exits instead of opening the Debug CRT abort dialog.
    _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
#endif

    controls_menu_checks();
    combo_checks();
    hotkey_checks();
    vr_checks();
    SDL_SetMainReady();
    if (SDL_Init(SDL_INIT_JOYSTICK | SDL_INIT_GAMECONTROLLER) != 0) {
        printf("SDL_Init failed: %s\n", SDL_GetError());
        return 1;
    }
    menu_fixed_pad_checks();
    // Virtual 4-axis, 10-button, 1-hat stick standing in for a flight stick.
    int vidx = SDL_JoystickAttachVirtual(SDL_JOYSTICK_TYPE_FLIGHT_STICK, 4, 10, 1);
    assert(vidx >= 0);
    SDL_Joystick* j = SDL_JoystickOpen(vidx);
    assert(j);

    uint8_t keys[SDL_NUM_SCANCODES] = {0};
    RawState st;
    st.keys = keys;
    st.keys_len = SDL_NUM_SCANCODES;

    Bindings b;   // no default keyboard binds: start from an empty profile
    b.keyboard_enabled = false;
    uint16_t btn = 0;
    float x = 0, y = 0;

    // No keyboard, pad, or joystick: inactive.
    assert(!resolve(b, st, &btn, &x, &y));

    bool added = false;
    int dev = find_or_add_joy_device(b, "guid-a", 0, "Test Stick", &added);
    assert(dev == 0 && added);
    assert(find_or_add_joy_device(b, "guid-a", 0, "Test Stick", &added) == 0 && !added);
    assert(find_or_add_joy_device(b, "guid-a", 1, "Test Stick", &added) == 1 && added);
    b.joy_devices.pop_back();

    add_joystick_defaults(b, dev, 4, 10, 1);
    SDL_Joystick* joys[1] = { j };
    st.joys = joys;
    st.joys_len = 1;

    // Four axes: X/Y steer, throttle left unbound.
    assert(b.targets[(int)Target::StickRight].size() == 1);
    assert(b.targets[(int)Target::A].size() == 1 && b.targets[(int)Target::A][0].kind == SourceKind::JoyButton);

    // Full right deflection maps to stick_range (80), not 127.
    SDL_JoystickSetVirtualAxis(j, 0, 32767);
    SDL_JoystickUpdate();
    assert(resolve(b, st, &btn, &x, &y));
    assert(near(x, 80.0f / 127.0f));
    b.stick_range = 127.0f;
    resolve(b, st, &btn, &x, &y);
    assert(near(x, 1.0f));
    b.stick_range = 80.0f;

    // Inversion flips the axis.
    b.joy_devices[0].invert_axes = 1u;
    resolve(b, st, &btn, &x, &y);
    assert(near(x, -80.0f / 127.0f));
    b.joy_devices[0].invert_axes = 0;

    // Rudder (axis 2) sums with stick X in the same direction and clamps.
    b.targets[(int)Target::StickRight].push_back(Source{ SourceKind::JoyAxis, 2, +1, 0 });
    SDL_JoystickSetVirtualAxis(j, 0, 16384);
    SDL_JoystickSetVirtualAxis(j, 2, 16384);
    SDL_JoystickUpdate();
    resolve(b, st, &btn, &x, &y);
    float one = (0.5f - 0.05f) / 0.95f * (80.0f / 127.0f);
    assert(near(x, 2.0f * one));
    SDL_JoystickSetVirtualAxis(j, 0, 0);
    SDL_JoystickSetVirtualAxis(j, 2, 0);

    // Buttons: button 0 = B (fire).
    SDL_JoystickSetVirtualButton(j, 0, 1);
    SDL_JoystickUpdate();
    resolve(b, st, &btn, &x, &y);
    assert(btn & 0x4000);

    // MENU SELECT / MENU BACK: the trigger fires in flight and selects in a menu, where button 1 goes back.
    const Source trigger{ SourceKind::JoyButton, 0, 0, 0 };
    const Source button1{ SourceKind::JoyButton, 1, 0, 0 };
    const Source button2{ SourceKind::JoyButton, 2, 0, 0 };
    assert(holds(b, Target::MenuSelect, trigger) && holds(b, Target::MenuBack, button1));
    assert(menu_bound_mask(b, st) == N64_A_BUTTON);
    const uint16_t ab = N64_A_BUTTON | N64_B_BUTTON;
    assert((menu_buttons(btn, menu_fixed_mask(st) | menu_bound_mask(b, st)) & ab) == N64_A_BUTTON);
    SDL_JoystickSetVirtualButton(j, 0, 0);
    SDL_JoystickSetVirtualButton(j, 1, 1);
    SDL_JoystickUpdate();
    resolve(b, st, &btn, &x, &y);
    assert((menu_buttons(btn, menu_fixed_mask(st) | menu_bound_mask(b, st)) & ab) == N64_B_BUTTON);
    SDL_JoystickSetVirtualButton(j, 1, 0);
    SDL_JoystickUpdate();
    assert(menu_bound_mask(b, st) == 0);

    // A menu action takes a flight action's input without taking it away (thrust keeps button 2), and swaps only with the other menu action.
    {
        Bindings mb = b;
        assert(rebind(mb, Target::MenuSelect, Device::Joystick, button2) == Target::Count);
        assert(holds(mb, Target::MenuSelect, button2) && holds(mb, Target::A, button2));
        assert(rebind(mb, Target::MenuSelect, Device::Joystick, button1) == Target::MenuBack);
        assert(holds(mb, Target::MenuBack, button2) && holds(mb, Target::CLeft, button1));
    }

    // Hat up = look: holds C-Up and points the stick up, overriding steering.
    SDL_JoystickSetVirtualAxis(j, 0, 32767);
    SDL_JoystickSetVirtualHat(j, 0, SDL_HAT_UP);
    SDL_JoystickUpdate();
    resolve(b, st, &btn, &x, &y);
    assert((btn & 0x0008) && near(x, 0.0f) && near(y, 1.0f));
    SDL_JoystickSetVirtualHat(j, 0, SDL_HAT_CENTERED);
    SDL_JoystickSetVirtualAxis(j, 0, 0);
    SDL_JoystickUpdate();

    // Roll on a twist axis (3): does nothing on its own; with the Roll button (button 6 -> R) held it takes over stick X. Pitch stays on the stick.
    {
        Bindings rb = b;
        rb.targets[(int)Target::RollRight].push_back(Source{ SourceKind::JoyAxis, 3, +1, 0 });
        rb.targets[(int)Target::RollLeft].push_back(Source{ SourceKind::JoyAxis, 3, -1, 0 });
        SDL_JoystickSetVirtualAxis(j, 3, -32768);
        SDL_JoystickSetVirtualAxis(j, 1, -32768);
        SDL_JoystickUpdate();
        resolve(rb, st, &btn, &x, &y);
        assert(!(btn & 0x0010) && near(x, 0.0f) && near(y, 80.0f / 127.0f));
        SDL_JoystickSetVirtualButton(j, 6, 1);
        SDL_JoystickUpdate();
        resolve(rb, st, &btn, &x, &y);
        assert((btn & 0x0010) && near(x, -80.0f / 127.0f) && near(y, 80.0f / 127.0f));
        SDL_JoystickSetVirtualAxis(j, 3, 3000);
        SDL_JoystickUpdate();
        resolve(rb, st, &btn, &x, &y);
        assert((btn & 0x0010) && near(x, 0.0f));
        SDL_JoystickSetVirtualAxis(j, 3, 32767);
        SDL_JoystickSetVirtualHat(j, 0, SDL_HAT_LEFT);
        SDL_JoystickUpdate();
        resolve(rb, st, &btn, &x, &y);
        assert((btn & 0x0008) && near(x, -1.0f));
        SDL_JoystickSetVirtualButton(j, 6, 0);
        SDL_JoystickSetVirtualHat(j, 0, SDL_HAT_CENTERED);
        SDL_JoystickSetVirtualAxis(j, 3, 0);
        SDL_JoystickSetVirtualAxis(j, 1, 0);
        SDL_JoystickUpdate();
    }

    // Joystick toggle off: joystick sources read nothing.
    b.joystick_enabled = false;
    SDL_JoystickSetVirtualButton(j, 0, 1);
    SDL_JoystickUpdate();
    assert(!resolve(b, st, &btn, &x, &y));
    b.joystick_enabled = true;
    SDL_JoystickSetVirtualButton(j, 0, 0);
    SDL_JoystickUpdate();

    // Three-axis stick: axis 2 is a positional throttle. Forward (negative) = 1, back = 0, and it presses no buttons.
    Bindings t;
    t.keyboard_enabled = false;
    int tdev = find_or_add_joy_device(t, "guid-b", 0, "Classic Stick", &added);
    add_joystick_defaults(t, tdev, 3, 4, 0);
    assert(throttle_position(t, st) >= 0.0f);
    SDL_JoystickSetVirtualAxis(j, 2, -32768);
    SDL_JoystickUpdate();
    assert(near(throttle_position(t, st), 1.0f));
    resolve(t, st, &btn, &x, &y);
    assert(!(btn & 0xA000));
    SDL_JoystickSetVirtualAxis(j, 2, 32767);
    SDL_JoystickUpdate();
    assert(near(throttle_position(t, st), 0.0f));
    SDL_JoystickSetVirtualAxis(j, 2, 0);
    SDL_JoystickUpdate();
    assert(near(throttle_position(t, st), 0.5f));
    t.joystick_enabled = false;
    assert(throttle_position(t, st) < 0.0f);
    assert(throttle_position(b, st) < 0.0f);

    // Speed mapping: back = min, cruise point = cruise, forward = max (X-wing 2.25 / 2.625 / 3.75).
    assert(near(throttle_speed(0.0f, 0.5f, 2.25f, 2.625f, 3.75f), 2.25f));
    assert(near(throttle_speed(0.5f, 0.5f, 2.25f, 2.625f, 3.75f), 2.625f));
    assert(near(throttle_speed(1.0f, 0.5f, 2.25f, 2.625f, 3.75f), 3.75f));
    assert(near(throttle_speed(0.75f, 0.5f, 2.25f, 2.625f, 3.75f), 3.1875f));
    assert(near(throttle_speed(0.5f, 0.5f, 2.0f, 9.0f, 4.0f), 3.0f));

    // Saitek X52 (7 axes): throttle on axis 2, twist on axis 5 as roll.
    {
        Bindings x;
        int xd = find_or_add_joy_device(x, "guid-x52", 0, "X52 H.O.T.A.S.", &added);
        add_joystick_defaults(x, xd, 7, 34, 1);
        assert(x.targets[(int)Target::Throttle].size() == 1 && x.targets[(int)Target::Throttle][0].code == 2);
        assert(x.targets[(int)Target::RollRight].size() == 1 && x.targets[(int)Target::RollRight][0].code == 5);

        // Roll left/right are combos with the Roll button (button 6).
        const Source& rl = x.targets[(int)Target::RollLeft][0];
        assert(rl.with.kind == SourceKind::JoyButton && rl.with.code == 6 && rl.with.dev == xd);
        assert(menu_source_name(rl) == "J1 BTN 6 - J1 AX 5 <");
        assert(x.targets[(int)Target::StickRight].size() == 1 && x.targets[(int)Target::StickRight][0].code == 0);
    }

    // A device named "throttle" binds only its first axis, to Throttle.
    Bindings th;
    int thd = find_or_add_joy_device(th, "guid-c", 0, "Thrustmaster TWCS Throttle", &added);
    add_joystick_defaults(th, thd, 5, 14, 1);
    assert(th.targets[(int)Target::Throttle].size() == 1 && th.targets[(int)Target::Throttle][0].code == 0);
    assert(th.targets[(int)Target::A].empty() && th.targets[(int)Target::StickLeft].empty() && th.targets[(int)Target::B].empty());

    // Gamepad/joystick range doesn't change keyboard or mouse steering.
    Bindings kb = default_bindings();
    keys[SDL_SCANCODE_RIGHT] = 1;
    st.joys = nullptr;
    st.joys_len = 0;
    resolve(kb, st, &btn, &x, &y);
    assert(near(x, 1.0f));
    keys[SDL_SCANCODE_RIGHT] = 0;

    // JSON round trip keeps devices, joystick binds, rumble, and ranges.
    b.rumble.strength = 0.5f;
    b.rumble.weapons = false;
    b.joy_devices[0].deadzone = 0.1f;
    b.joy_devices[0].invert_axes = 4u;
    const char* path = "input_bindings_test.json";
    assert(save_bindings(b, path));
    Bindings r;
    assert(load_bindings(r, path));
    remove(path);
    assert(r.joy_devices.size() == 1 && r.joy_devices[0].guid == "guid-a" && r.joy_devices[0].name == "Test Stick");
    assert(near(r.joy_devices[0].deadzone, 0.1f) && r.joy_devices[0].invert_axes == 4u);
    assert(near(r.rumble.strength, 0.5f) && !r.rumble.weapons && r.rumble.hit);
    assert(!r.keyboard_enabled && near(r.stick_range, 80.0f) && near(r.throttle_cruise, 0.5f));
    for (int ti = 0; ti < (int)Target::Count; ++ti) {
        assert(r.targets[ti].size() == b.targets[ti].size());
        for (size_t k = 0; k < r.targets[ti].size(); ++k) {
            const Source& p = r.targets[ti][k];
            const Source& q = b.targets[ti][k];
            assert(p.kind == q.kind && p.code == q.code && p.dir == q.dir && p.dev == q.dev);
        }
    }
    assert(source_label(r.targets[(int)Target::LookUp][0]) == "J1 hat0 up");

    // A file from before MENU SELECT / MENU BACK gets them on its stick; one that saved them empty keeps them empty.
    {
        const char* old_path = "input_bindings_menu_test.json";
        FILE* f = fopen(old_path, "w");
        assert(f);
        fputs("{\"joysticks\":[{\"guid\":\"guid-a\",\"name\":\"Test Stick\"}],\"binds\":{\"B\":[]}}", f);
        fclose(f);
        Bindings old;
        assert(load_bindings(old, old_path));
        assert(holds(old, Target::MenuSelect, trigger) && holds(old, Target::MenuBack, button1));
        assert(holds(old, Target::MenuSelect, key(SDL_SCANCODE_SPACE)) && holds(old, Target::MenuBack, key(SDL_SCANCODE_LALT)));
        assert(holds(old, Target::MenuSelect, Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_A, 0 }) && holds(old, Target::MenuBack, Source{ SourceKind::PadButton, SDL_CONTROLLER_BUTTON_B, 0 }));
        f = fopen(old_path, "w");
        assert(f);
        fputs("{\"joysticks\":[{\"guid\":\"guid-a\",\"name\":\"Test Stick\"}],\"binds\":{\"MenuSelect\":[],\"MenuBack\":[]}}", f);
        fclose(f);
        Bindings cleared;
        assert(load_bindings(cleared, old_path));
        remove(old_path);
        assert(cleared.targets[(int)Target::MenuSelect].empty() && cleared.targets[(int)Target::MenuBack].empty());
    }

    // A throttle unit gets no menu buttons.
    assert(th.targets[(int)Target::MenuSelect].empty() && th.targets[(int)Target::MenuBack].empty());

    // VIEW IN / VIEW OUT: the wheel by default, down only for the poll its notches arrive in, kept through a save.
    const Source wheel_down{ SourceKind::MouseWheel, 0, -1 };
    const Source wheel_up{ SourceKind::MouseWheel, 0, +1 };

    assert(holds(kb, Target::ViewIn, wheel_down) && holds(kb, Target::ViewOut, wheel_up));
    assert(device_of(wheel_up) == Device::Keyboard);
    assert(menu_source_name(wheel_down) == "WHEEL DOWN" && font_safe(menu_source_name(wheel_up)));
    assert(view_step(kb, st) == 0);
    st.mouse_wheel = -2;
    assert(view_step(kb, st) == -1);
    st.mouse_wheel = 1;
    assert(view_step(kb, st) == 1);
    st.mouse_wheel = 0;

    kb.targets[(int)Target::ViewIn].push_back(key(SDL_SCANCODE_PAGEDOWN));
    keys[SDL_SCANCODE_PAGEDOWN] = 1;
    assert(view_step(kb, st) == -1);
    keys[SDL_SCANCODE_PAGEDOWN] = 0;

    assert(save_bindings(kb, path));
    Bindings wr;
    assert(load_bindings(wr, path));
    remove(path);
    assert(holds(wr, Target::ViewIn, wheel_down) && holds(wr, Target::ViewIn, key(SDL_SCANCODE_PAGEDOWN)) && holds(wr, Target::ViewOut, wheel_up));

    // A click into the window is held back until released, even when its button-down lands polls after the focus change.
    FocusClickFilter fc;
    const uint32_t L = SDL_BUTTON(SDL_BUTTON_LEFT);
    assert(filter_focus_click(fc, false, L, 1000) == 0);
    assert(filter_focus_click(fc, true, 0, 1010) == 0);
    assert(filter_focus_click(fc, true, L, 1050) == 0);
    assert(filter_focus_click(fc, true, L, 1500) == 0);
    assert(filter_focus_click(fc, true, 0, 1520) == 0);
    assert(filter_focus_click(fc, true, L, 1540) == L);

    // A button held through a refocus is held back until released too.
    assert(filter_focus_click(fc, false, L, 2000) == 0);
    assert(filter_focus_click(fc, true, L, 2010) == 0);
    assert(filter_focus_click(fc, true, 0, 2400) == 0);
    assert(filter_focus_click(fc, true, L, 2410) == L);

    // INPUT DEVICE: only the chosen device stays in the state, and an unplugged one reports false.
    static const uint8_t held_keys[SDL_NUM_SCANCODES] = { 1 };
    _SDL_GameController* fake_pad = reinterpret_cast<_SDL_GameController*>(&fc);
    _SDL_Joystick* sticks[2] = { nullptr, j };
    const auto full = [&] {

        RawState s;
        s.keys = held_keys;
        s.keys_len = SDL_NUM_SCANCODES;
        s.pad = fake_pad;
        s.joys = sticks;
        s.joys_len = 2;
        s.mouse_active = true;
        s.mouse_buttons = L;
        s.mouse_dx = 3.0f;

        return s;
    };

    RawState ls = full();
    assert(lock_device(ls, "", nullptr) && ls.pad == fake_pad && ls.keys == held_keys && ls.joys_len == 2);

    ls = full();
    assert(lock_device(ls, kDeviceKeyboard, nullptr) && !ls.pad && ls.joys_len == 0 && ls.keys == held_keys && ls.mouse_buttons == L);

    ls = full();
    assert(lock_device(ls, kDeviceSticks, nullptr) && !ls.pad && ls.joys_len == 2 && !ls.keys[0] && !ls.mouse_active && ls.mouse_buttons == 0 && ls.mouse_dx == 0.0f);

    ls = full();
    assert(lock_device(ls, "pad:x:0", fake_pad) && ls.pad == fake_pad && ls.joys_len == 0 && !ls.keys[0] && ls.mouse_buttons == 0);

    ls = full();
    assert(!lock_device(ls, "pad:x:0", nullptr) && !ls.pad);

    sticks[1] = nullptr;
    ls = full();
    assert(!lock_device(ls, kDeviceSticks, nullptr));

    assert(menu_device_name("Xbox Controller") == "XBOX CONTROLLER");
    assert(menu_device_name("Thrustmaster T.Flight Hotas One") == "THRUSTMASTER T...");
    assert(menu_device_name("PS5 Controller (DualSense)") == "PS5 CONTROLLER...");

    SDL_JoystickClose(j);
    SDL_JoystickDetachVirtual(vidx);
    SDL_Quit();
    printf("input_bindings_test OK\n");
    return 0;
}
