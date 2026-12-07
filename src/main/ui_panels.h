#pragma once

#include <functional>
#include <string>

// ImGui panels drawn over the game: the controls/rebind window (F6), the mods page, the touch overlay and RT64's dev inspector.
namespace rs64::app {
    void draw_dev_ui();

    struct RomPrompt {
        const char* title = nullptr;
        std::string text;
        std::string folder;
        bool can_choose = true;

        // True once a valid ROM is in place.
        std::function<bool()> rescan;

        // Runs the file picker and returns what was wrong with the chosen file, or "" if it was fine or cancelled.
        std::function<std::string()> choose;
    };

    // The no-ROM prompt in a window of its own, usable by mouse, keyboard or controller; it rescans every second. 1 = ROM in place, 0 = quit, -1 = no window.
    int rom_prompt(const RomPrompt& p);

    // True while an ImGui window takes the keyboard (set each ImGui frame), so typing there doesn't also drive the game.
    bool imgui_wants_keyboard();
    // A bottom-right message for `seconds`, from any thread; one with the same key replaces the last. Says why the game freezes during a capture or dump.
    void notify(const char* key, const std::string& text, float seconds);
}
