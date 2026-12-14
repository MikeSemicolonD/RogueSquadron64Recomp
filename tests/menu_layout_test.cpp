#include "game/menus/menu_layout.h"
#include "check.h"
#include <cstdio>
#include <vector>

int main() {

    // resolve_index_clamps_and_counts_from_end
    CHECK(rs64::menu::resolve_index(0, 5) == 0);
    CHECK(rs64::menu::resolve_index(-1, 5) == 4);
    CHECK(rs64::menu::resolve_index(9, 5) == 4);
    CHECK(rs64::menu::resolve_index(-20, 5) == 0);

    // move_to_index_reorders_in_place
    std::vector<int> v{10, 20, 30, 40};

    rs64::menu::move_to_index(v, 3, 1);
    CHECK((v == std::vector<int>{10, 40, 20, 30}));
    rs64::menu::move_to_index(v, 0, -1);
    CHECK((v == std::vector<int>{40, 20, 30, 10}));
    rs64::menu::move_to_index(v, 2, 99);
    CHECK((v == std::vector<int>{40, 20, 10, 30}));

    // to_latin1_maps_utf8_to_font_bytes
    CHECK(rs64::menu::to_latin1("BACK") == "BACK");
    CHECK(rs64::menu::to_latin1("ZUR\xC3\x9C" "CK") == "ZUR\xDC" "CK");
    CHECK(rs64::menu::to_latin1("A\xE2\x82\xAC" "B") == "A?B");
    CHECK(rs64::menu::to_latin1("\xC3") == "?");

    // Scroll window over 22 rows, 7 visible; sel == total is BACK.
    using rs64::menu::ScrollPos;
    using rs64::menu::scroll_step;
    auto eq = [](ScrollPos p, int sel, int top) { return p.sel == sel && p.top == top; };

    // scroll_down_at_window_edge_moves_top
    CHECK(eq(scroll_step({5, 0}, 1, 22, 7), 6, 0));
    CHECK(eq(scroll_step({6, 0}, 1, 22, 7), 7, 1));
    CHECK(eq(scroll_step({7, 1}, -1, 22, 7), 6, 1));
    CHECK(eq(scroll_step({1, 1}, -1, 22, 7), 0, 0));

    // scroll_down_from_last_row_reaches_back
    CHECK(eq(scroll_step({21, 15}, 1, 22, 7), 22, 15));

    // scroll_wraps_back_to_top
    CHECK(eq(scroll_step({22, 15}, 1, 22, 7), 0, 0));

    // scroll_up_from_first_reaches_back
    CHECK(eq(scroll_step({0, 0}, -1, 22, 7), 22, 0));

    // list_step_scrolls_at_the_edge_rows
    using rs64::menu::list_step;
    CHECK(eq(list_step(6, 0, 1, 22, 7), 6, 1));
    CHECK(eq(list_step(0, 3, -1, 22, 7), 0, 2));
    CHECK(eq(list_step(2, 3, 1, 22, 7), 3, 3));

    // list_step_reaches_back_from_the_last_row
    CHECK(eq(list_step(6, 15, 1, 22, 7), 7, 15));
    CHECK(eq(list_step(7, 15, -1, 22, 7), 6, 15));

    // list_step_stops_at_the_ends
    CHECK(eq(list_step(7, 15, 1, 22, 7), 7, 15));
    CHECK(eq(list_step(0, 0, -1, 22, 7), 0, 0));

    // scroll_up_from_back_shows_end
    CHECK(eq(scroll_step({22, 0}, -1, 22, 7), 21, 15));

    // scroll_short_list_never_scrolls
    CHECK(eq(scroll_step({4, 0}, 1, 5, 7), 5, 0));
    CHECK(eq(scroll_step({5, 0}, -1, 5, 7), 4, 0));
    CHECK(eq(scroll_step({5, 0}, 1, 5, 7), 0, 0));

    // native_aliases_match_the_captured_menus
    {
        using rs64::menu::native_alias;

        auto is = [](const rs64::menu::NativeAlias* a, uint8_t sub, int32_t param, bool match) { return a && a->sub == sub && a->param == param && a->match_param == match; };

        CHECK(is(native_alias("main_menu", "start"), 1, 1, true));
        CHECK(is(native_alias("options", "biographies"), 1, 8, true));
        CHECK(is(native_alias("options", "elite_rogues"), 1, 4, true));
        CHECK(is(native_alias("options", "passcodes"), 1, 7, true));
        CHECK(is(native_alias("options", "game_settings"), 1, 3, true));
        CHECK(is(native_alias("options", "sound_settings"), 1, 6, true));
        CHECK(is(native_alias("options", "controller_settings"), 1, 5, true));
        CHECK(is(native_alias("options", "back"), 25, 0, false));
        CHECK(is(native_alias("game_settings", "high_resolution"), 5, 4, true));
        CHECK(is(native_alias("controller_settings", "back"), 25, 0, false));
        CHECK(native_alias("options", "nope") == nullptr && native_alias("pause", "back") == nullptr);
    }

    // pause_aliases_name_text_ids
    {
        using rs64::menu::pause_native_alias;

        CHECK(pause_native_alias("auto_roll") == 0x25 && pause_native_alias("auto_level") == 0x26 && pause_native_alias("free_camera") == 0x28);
        CHECK(pause_native_alias("crosshairs") == 0x27 && pause_native_alias("displays") == 0x2B && pause_native_alias("cockpit") == 0x2A);
        CHECK(pause_native_alias("back") == 0x39 && pause_native_alias("nope") == -1);
        CHECK(pause_native_alias("continue") == 0x21 && pause_native_alias("abort_level") == 0x22);
        CHECK(pause_native_alias("game_settings") == 0x2E && pause_native_alias("sound_settings") == 0x2F);
    }

    // conditions_name_the_buttons_own_mod_and_negate
    {
        using rs64::menu::condition_key;

        CHECK(condition_key("config:fast", "mymod") == "config:mymod:fast");
        CHECK(condition_key("!config:fast", "mymod") == "!config:mymod:fast");
        CHECK(condition_key("config:other:opt", "mymod") == "config:other:opt");
        CHECK(condition_key("!desktop", "mymod") == "!desktop" && condition_key("desktop", "") == "desktop");
        CHECK(condition_key("config:fast", "") == "config:fast");
    }

    // slider_carry_moves_both_ways_at_60fps (a 60 fps step is 32 / 60 = 0.533)
    {
        using rs64::menu::slider_carry;

        const float step = 32.0f / 60.0f;
        float up = slider_carry(-1.0f, 30, 30.0f + step, 127.0f);

        up = slider_carry(up, (int)up, (float)(int)up + step, 127.0f);
        CHECK((int)up == 31);

        float down = slider_carry(-1.0f, 30, 30.0f - step, 127.0f);

        down = slider_carry(down, (int)down, (float)(int)down - step, 127.0f);
        CHECK((int)down == 28 || (int)down == 29);
        CHECK(slider_carry(126.9f, 126, 127.0f, 127.0f) <= 127.0f);
        CHECK(slider_carry(0.2f, 0, 0.0f, 127.0f) >= 0.0f);
        CHECK(slider_carry(40.5f, 30, 30.5f, 127.0f) == 30.5f);
    }

    // pages_keep_title_and_back_in_place_and_center_their_lines
    {
        using namespace rs64::menu;

        for (int count = 1; count <= kMenuRows; ++count)
        {
            CHECK(40 + title_offset(40, count) - 18 * (count - 8) == kPageTitleY);
            CHECK(40 + 36 * (count - 1) - 18 * count + row_offset(40, count, count - 1, kPageBackY) == kPageBackY);
        }

        const PageFit one = fit_page(0, false);
        const PageFit three = fit_page(72, false);

        CHECK(three.scale == 1.0f && three.first + 36 == one.first);

        // Eleven lines (DISPLAY SETTINGS with HDR and more) stay above BACK.
        for (const bool note : { false, true })
        {
            const PageFit full = fit_page(360, note);

            CHECK(full.scale < 1.0f && full.first >= (note ? -104 : -144) && full.first + (int)(360 * full.scale) <= 122);
        }
    }

    std::printf("menu_layout_test: ok\n");

    return 0;
}
