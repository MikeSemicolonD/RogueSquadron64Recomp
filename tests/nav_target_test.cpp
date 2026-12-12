// Built into this file so the checks below can reach its per-run state.
#include "../src/game/nav_sequencer.cpp"
#include "check.h"
#include <cstdio>
#include <cstdint>

// menu_config.cpp is not linked here; the menu: target only reads its press count at run time.
extern "C" uint32_t rs64_menu_confirms() { return 0; }
extern "C" void rs64_menu_request_quit() {}
extern "C" int rs64_menu_input_box(int, int*) { return 0; }
extern "C" unsigned rs64_pause_array_for(uint8_t*, unsigned, unsigned native) { return native; }
extern "C" void rs64_lang_original(const char* shown, char* out, size_t cap) { snprintf(out, cap, "%s", shown); }
std::string rs64::menucfg::translate_live(const std::string& s) { return s; }
extern "C" int rs64_mod_levels_boot_entry() { return -1; }
extern "C" int rs64_mod_levels_boot_named() { return 0; }
extern "C" uint32_t rs64_vi_rate() { return 60; }
extern "C" { volatile int g_current_scene = -1; }
extern "C" void rs64_pause_point(const char*, uint32_t) {}
extern "C" int rs64_ships_bay_craft(uint8_t* rdram, int bay) { return rdram[(0xCC3F8u + (uint32_t)bay) ^ 3]; }

static int s_turns_to = -1;
extern "C" int rs64_ships_turns_to(uint8_t*, int) { return s_turns_to; }

int main() {
    RsNavTarget t;
    t = rs64_nav_parse("level:3");    CHECK(t.kind == NAV_LEVEL && t.a == 3 && t.b == -1);
    t = rs64_nav_parse("level:14,0"); CHECK(t.kind == NAV_LEVEL && t.a == 14 && t.b == 0);
    t = rs64_nav_parse("level:3");    CHECK(t.c == -1);
    t = rs64_nav_parse("hangar:3,2"); CHECK(t.kind == NAV_LEVEL && t.a == 3 && t.b == 2 && t.c == 1);
    t = rs64_nav_parse("hangar:1");   CHECK(t.kind == NAV_LEVEL && t.a == 1 && t.b == -1 && t.c == 1);
    t = rs64_nav_parse("menu:OPTIONS/MENU PROBE/RUN ACTION"); CHECK(t.kind == NAV_MENU && t.a == 3);
    t = rs64_nav_parse("menu");       CHECK(t.kind == NAV_NONE);
    t = rs64_nav_parse("menu:");      CHECK(t.kind == NAV_NONE);
    t = rs64_nav_parse("cutscene:5"); CHECK(t.kind == NAV_CUTSCENE && t.a == 5);
    t = rs64_nav_parse("cutscene:15,1"); CHECK(t.kind == NAV_CUTSCENE && t.a == 15 && t.b == 1 && t.c == -1);
    t = rs64_nav_parse("cutscene:3,2,3"); CHECK(t.kind == NAV_CUTSCENE && t.a == 3 && t.b == 2 && t.c == 3);
    t = rs64_nav_parse("cutscene:3"); CHECK(t.b == 0);
    t = rs64_nav_parse("demo:2");     CHECK(t.kind == NAV_DEMO && t.a == 2);
    t = rs64_nav_parse("demo");       CHECK(t.kind == NAV_DEMO && t.a == 0);
    t = rs64_nav_parse("abort:0");    CHECK(t.kind == NAV_ABORT && t.a == 0 && t.b == -1);
    t = rs64_nav_parse("abort:2,1");  CHECK(t.kind == NAV_ABORT && t.a == 2 && t.b == 1);
    t = rs64_nav_parse("pause:0");    CHECK(t.kind == NAV_ABORT && t.a == 0 && t.c == 10);
    t = rs64_nav_parse("pause:3,1");  CHECK(t.kind == NAV_ABORT && t.a == 3 && t.b == -1 && t.c == 11);
    t = rs64_nav_parse("lobby:host,0");  CHECK(t.kind == NAV_LOBBY && t.b == 0 && t.a == 0);
    t = rs64_nav_parse("lobby:join,3");  CHECK(t.kind == NAV_LOBBY && t.b == 1 && t.a == 3);
    t = rs64_nav_parse("lobby:page");    CHECK(t.kind == NAV_LOBBY && t.b == 2);
    t = rs64_nav_parse("lobby:join");    CHECK(t.kind == NAV_LOBBY && t.b == 1 && t.a == 0);
    t = rs64_nav_parse("lobby:spy,1");   CHECK(t.kind == NAV_NONE);
    t = rs64_nav_parse("lobby:join,2,1"); CHECK(t.kind == NAV_LOBBY && t.a == 2 && t.b == 1 && t.c == 1);
    t = rs64_nav_parse("lobby:host,2");  CHECK(t.c == -1);
    t = rs64_nav_parse("menu");      CHECK(t.kind == NAV_NONE);
    t = rs64_nav_parse(nullptr);      CHECK(t.kind == NAV_NONE);

    // A craft never shown gives up after 16 bay turns; a restart (the abort loop or chain) turns the bays again.
    std::vector<uint8_t> rdram(0x200000, 0);
    int calls = 0;

    // The hangar reads input (state 3), so the way to turn is chosen.
    rdram[0xCC3E4u ^ 3] = 3;

    while (!nav_step_craft(rdram.data(), 5, "test") && calls < 20000) {
        ++calls;
    }

    CHECK(s_run.bay_presses == 16);
    CHECK(nav_step_craft(rdram.data(), 5, "test"));
    nav_run_reset();
    CHECK(!nav_step_craft(rdram.data(), 5, "test"));
    CHECK(s_run.bay_presses == 1);

    // A craft no turn reaches (a locked Falcon) is done at once, without a press.
    nav_run_reset();
    s_turns_to = 0;
    CHECK(nav_step_craft(rdram.data(), 5, "test"));
    CHECK(s_run.bay_presses == 0);
    s_turns_to = -1;
    nav_run_reset();

    // A queued menu path starts with no press pending and the settle wait from zero.
    s_run.pressed_at = 40;
    s_run.stable = 100;
    s_run.seen_title = 0x800C0000u;
    rs64_nav_menu_next("OPTIONS");
    take_menu_next();
    CHECK(s_run.pressed_at == -1 && s_run.stable == 0 && s_run.seen_title == 0);
    CHECK(g_target.kind == NAV_MENU && s_step == 0);

    printf("nav_target_test OK\n");
    return 0;
}
