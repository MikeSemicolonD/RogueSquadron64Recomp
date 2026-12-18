#pragma once
#include <cstdint>
#include <string>

namespace rs64::menucfg {

// English menu text as it shows in the current language, from mods' menu_text.json keyed by the English text (unchanged when there is none).
std::string translate_live(const std::string& s);

// Moves mods installed by drag and drop (waiting since the last run, as the running game holds its mod files open) into the mods folder; call before the mods are scanned.
void apply_pending_mods();

}

// Host entry points for the custom front-end menu entries, called from the
// [[patches.hook]] blocks in rogue_squadron.toml. Behavior is configured by
// roguesq_menu.json next to the executable (see menu_config.cpp for the schema).

extern "C" {
// Append the custom entries to gCurrentMenuData when the MAIN_MENU is (re)built.
int rs64_menu_install_main(uint8_t* rdram);
// Handle a confirm press on a custom MAIN_MENU entry.
void rs64_menu_confirm_main(uint8_t* rdram);
uint32_t rs64_menu_confirms();
// Whether a mod page (a list menu the state classifier does not name) is on screen; safe from any thread.
int rs64_menu_page_shown(void);
// Volume channel byte of a mod Sound Settings slider at entry `slot`; -1 for a native entry.
int rs64_menu_slider_channel(int slot);
// A pause slider (by its title row's nextMenu) moves to `value` (0-127), or by `delta`, at the game's next store of it: inject one frame of right to make one.
void rs64_pause_slider_set(int next, int value);
void rs64_pause_slider_step(int next, int delta);
// 1 while a Sound Settings volume bar is open for editing (the highlight must stay on it).
int rs64_menu_slider_editing(void);
// Hover moved a highlight: the game thread plays the menu's cursor sound (pause = 1 for the pause menu).
void rs64_menu_hover_sound(int pause);
// A tap/click at fraction f across a menu entry's text (front-end slot, or pause record nextMenu); a text slider's next confirm uses it.
void rs64_menu_slider_click(int key, float f);
// Right-click over a front-end slot or a pause line (its marker): 1 when the row is a cycle, which the click's confirm then steps back.
int rs64_menu_cycle_back(int slot);
int rs64_pause_cycle_back(unsigned marker);
// 1 while a letter wheel (ENTER NAME, PASSCODES) takes typed keys; safe from any thread.
int rs64_menu_typing(void);
// SDL thread: typed UTF-8 text, or key '\b' (Backspace), for the letter wheel; 1 when taken.
int rs64_menu_type(const char* utf8, int key);
// SDL thread: mouse wheel steps over the CONTROLS page.
void rs64_controls_wheel(int steps);
// The scrolling list page on screen (CONTROLLER SETTINGS, LANGUAGE, MODS, a mod's text), any thread: its menu id, length, rows shown, first row,
// and for text the scrolled area's top and bottom on the 320x240 screen (0 for rows); returns 0 when none.
int rs64_list_view(int* menu, int* total, int* visible, int* top, int* y0, int* y1);
// Any thread: the width of the text field at a front-end entry of the shown page, its center in x (menu units); 0 when the entry is not a field.
int rs64_menu_input_box(int slot, int* x);
// SDL thread: the first row the list's scrollbar was dragged to, applied by the next menu pass.
void rs64_list_scroll_to(int top);
// SDL thread: a file dropped on the window (UTF-8 path); the next menu pass installs it as a mod when the main menu or MODS is up.
void rs64_mods_dropped(const char* path);
}
