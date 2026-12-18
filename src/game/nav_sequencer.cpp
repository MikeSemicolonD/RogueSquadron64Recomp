#include "game/nav_sequencer.h"
#include "game/game_state.h"        // rs64_state_current_id
#include "input/touch_menu.h"
#include "input/input_bindings.h"
#include "util/debug_logs.h"
#include "lockstep/lockstep_core.h"
#include "host_api/host_api.h"
#include "rs64_toml_hooks.h"
#include "game/menus/menu_config.h"
#include "game/menus/menu_layout.h"
#include <cstdlib>
#include "main/main.h"               // rs64_menu_request_quit
#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstring>
#include <cstdio>
#include <mutex>
#include <string>
#include <vector>

// Multiplayer's lobby state, published as a flag (0 idle, 1 hosting, 2 joining, 3 connected, 4 failed); 0 without multiplayer.
static int lobby_state() { return rs64::host::flag("mp_lobby_state"); }

// ---- Level-held input injection (read every poll by get_n64_input) ----
// While driving, the sequencer owns controller 0: the held button (or neutral) is returned on every poll.

static std::atomic<bool> g_driving{false};
static std::atomic<uint32_t> g_hold_btn{0};
static std::atomic<int> g_hold_x{0};
static std::atomic<int> g_hold_y{0};

extern "C" void rs64_nav_inject(uint16_t buttons, float x, float y) {

    g_hold_btn.store(buttons, std::memory_order_relaxed);
    g_hold_x.store((int)(x * 127.0f), std::memory_order_relaxed);
    g_hold_y.store((int)(y * 127.0f), std::memory_order_relaxed);
}

extern "C" void rs64_pause_point(const char* clock, uint32_t frame);

// The "nav" pause clock: game frames since the menu acted on the A press that ends a menu path (its confirm, rs64_nav_menu_page).
// A press read while the menu still ignores input waits for the next one.
static std::atomic<bool> s_final_press{false};
static std::atomic<bool> s_final_read{false};
static bool s_nav_clock_on = false;
static uint32_t s_nav_clock = 0;

static bool nav_running();

extern "C" bool rs64_nav_active(void)
{
    return nav_running();
}

extern "C" bool rs64_nav_consume(uint16_t* buttons, float* x, float* y) {

    if (!g_driving.load(std::memory_order_acquire)) return false;

    *buttons = (uint16_t)g_hold_btn.load(std::memory_order_relaxed);
    *x = g_hold_x.load(std::memory_order_relaxed) / 127.0f;
    *y = g_hold_y.load(std::memory_order_relaxed) / 127.0f;

    if ((*buttons & N64_A_BUTTON) && s_final_press.exchange(false)) s_final_read = true;

    return true;
}

extern "C" void rs64_nav_clock_point()
{

    if (s_nav_clock_on) rs64_pause_point("nav", s_nav_clock++);
}

// ---- Target ----

// The SELECT LEVEL entry of a mod level the boot target names, -1 for none (mod_level_hooks.cpp).
extern "C" int rs64_mod_levels_boot_entry();

// Whether the boot target names a mod level (mod_level_hooks.cpp).
extern "C" int rs64_mod_levels_boot_named();

// menu:<label>/<label>/...: the entries to select in turn from the main menu (the last may be an action on a page).
static std::vector<std::string>& menu_path() {

    static std::vector<std::string> p;

    return p;
}

RsNavTarget rs64_nav_parse(const char* v)
{

    RsNavTarget t{ NAV_NONE, -1, -1 };

    if (!v) return t;

    if (!std::strncmp(v, "menu:", 5) && v[5]) {
        t.kind = NAV_MENU;
        menu_path().clear();
        std::string cur;

        for (const char* c = v + 5;; ++c) {
            if (*c == '/' || !*c) {
                if (!cur.empty()) menu_path().push_back(cur);

                cur.clear();

                if (!*c) break;
            } else {
                cur.push_back(*c);
            }
        }

        t.a = (int)menu_path().size();

        return t;
    }

    auto arg = [](const char* s) { const char* c = std::strchr(s, ':'); return (c && c[1]) ? std::atoi(c + 1) : -1; };
    auto arg2 = [](const char* s) { const char* c = std::strchr(s, ','); return (c && c[1]) ? std::atoi(c + 1) : -1; };

    if (!std::strncmp(v, "level", 5))         { t.kind = NAV_LEVEL;    t.a = arg(v); t.b = arg2(v); }
    else if (!std::strncmp(v, "hangar", 6))   { t.kind = NAV_LEVEL;    t.a = arg(v); t.b = arg2(v); t.c = 1; }
    else if (!std::strncmp(v, "abort", 5))    { t.kind = NAV_ABORT;    t.a = arg(v); t.b = arg2(v); }
    else if (!std::strncmp(v, "pause", 5))    { t.kind = NAV_ABORT;    t.a = arg(v); t.c = 10 + (arg2(v) < 0 ? 0 : arg2(v)); }
    else if (!std::strncmp(v, "cutscene", 8)) {
        t.kind = NAV_CUTSCENE;
        t.a = arg(v);
        t.b = arg2(v) < 0 ? 0 : arg2(v);
        const char* c1 = std::strchr(v, ',');
        const char* c2 = c1 ? std::strchr(c1 + 1, ',') : nullptr;

        if (c2 && c2[1]) t.c = std::atoi(c2 + 1);
    }
    else if (!std::strncmp(v, "demo", 4))     { t.kind = NAV_DEMO;     t.a = arg(v) < 0 ? 0 : arg(v); }
    else if (!std::strncmp(v, "lobby:page", 10))
    {
        // Test: stop on the multiplayer page with nothing pressed, handing the pad back.
        t.kind = NAV_LOBBY;
        t.b = 2;
        t.a = 0;
    }
    else if (!std::strncmp(v, "lobby:host", 10) || !std::strncmp(v, "lobby:join", 10))
    {
        t.kind = NAV_LOBBY;
        t.b = v[6] == 'h' ? 0 : 1;
        t.a = arg2(v) < 0 ? 0 : arg2(v);
        const char* c1 = std::strchr(v, ',');
        const char* c2 = c1 ? std::strchr(c1 + 1, ',') : nullptr;
        t.c = (c2 && c2[1]) ? std::atoi(c2 + 1) : -1;
    }

    return t;
}

static RsNavTarget g_target{ NAV_NONE, -1, -1 };

extern "C" void rs64_nav_set_target(const char* boot_target) {
    g_target = rs64_nav_parse(boot_target);
}

// ---- Step machine ----

// A step waits for `wait_state`, then runs an action and advances; on frame-budget overflow the sequence aborts (logged) instead of hanging.
// The menu target uses s_step as its path index instead.
enum NavStep : int
{
    kStepEnterName = 0,
    kStepNameEntry = 1,
    kStepAfterName = 2,
    kStepLevelSelect = 3,
    kStepCraftSelect = 4,
    kStepHangar = 5,
    kStepMissionReached = 6,
    kStepAbortHold = 10,
    kStepAbortPause = 11,
    kStepAbortRoot = 12,
    kStepAbortConfirm = 13,
    kStepAbortFrontEnd = 14,
    kStepAbortResults = 15,
    kStepAbortHangar = 16,
    kStepLobbyMain = 30,
    kStepLobbyPilot = 31,
    kStepLobbyPage = 32,
    kStepLobbyConnect = 33,
    kStepLobbyMission = 34,
};

// State one run of a target builds up; a restart (the abort loop or chain, a queued menu path) starts it over.
struct NavRun
{
    int bay_seen = -1;
    int bay_wait = 0;
    int bay_presses = 0;

    // The way to turn to a stock craft, chosen once so the turn never reverses: 1 right, -1 left, 2 no turn reaches it, 0 not chosen yet.
    int bay_dir = 0;
    bool skipping_cutscene = false;

    // The intro's seen bit was set only to let START skip it, and goes back to unset once the cutscene ends.
    bool unset_seen_bit = false;
    int name_toggle = 0;
    int settle = 0;
    int abort_wait = 0;
    int hangar_frames = 0;
    int pressed_at = -1;
    bool cine_at_press = false;
    std::string state_at_press;
    uint32_t title_word = 0;
    uint32_t confirms = 0;
    uint8_t menu_id = 0;
    int stable = 0;
    int cursor_held = 0;

    // The frame (s_watchdog) the menu counters last moved on: the input poll runs this step more than once a frame.
    int counted_at = -1;
    uint32_t seen_title = 0;
    uint8_t seen_menu = 0;
    int pause_menu_seen = -1;
    int pause_ticks = 0;
    int pause_pressed_at = -1;
};

static NavRun s_run;

static void nav_run_reset()
{
    s_run = NavRun{};
}

static int s_step = 0;
static int s_overlay = -1;
static int s_watchdog = 0;
static int s_since_press = 9999;
static bool s_disabled = false;

static bool nav_running()
{
    return g_target.kind != NAV_NONE && !s_disabled;
}
static const char* s_last_state = "";

// A step is stuck only past both budgets: game frames drawn (graphics tasks) and 20 s of wall time. Video ticks ran out at ROGUESQ_SPEED > 1 during loads and on
// slow devices (the Android emulator) during a menu's sweep, since they come at a fixed real rate while the game runs slower. ROGUESQ_NAV_STEP_BUDGET raises the frame budget.
static std::chrono::steady_clock::time_point s_step_since;
constexpr std::chrono::seconds kStepWallBudget{ 20 };
static std::atomic<uint32_t> s_frames{ 0 };
static uint32_t s_frames_seen = 0;

extern "C" void rs64_nav_frame()
{
    s_frames.fetch_add(1, std::memory_order_relaxed);
}

static int step_budget()
{

    static const int s = recomp::dbg::env_int("ROGUESQ_NAV_STEP_BUDGET", 1200);

    return s;
}

// Press a button for several presents (a press the menu will register), then release by simply
// not injecting on later ticks. Called across successive ticks via a pulse counter.
static int s_pulse = 0;
static uint16_t s_pulse_btn = 0;
static bool s_pulse_cine = false;

static void begin_pulse(uint16_t btn) {

    s_pulse = 8;
    s_pulse_btn = btn;
    s_pulse_cine = rs64_state_in_cinematic();
    g_driving.store(true, std::memory_order_release);
}
static bool run_pulse() {

    // A press that started a cutscene (AT THE MOVIES) lets go at once, or the held button skips it.
    if (s_pulse > 0 && !s_pulse_cine && rs64_state_in_cinematic()) s_pulse = 0;

    // A press that skipped a cutscene lets go when it ends, or the held START pauses the mission behind it (most frames at a high TARGET FPS).
    if (s_pulse > 0 && s_pulse_cine && !rs64_state_in_cinematic()) s_pulse = 0;

    if (s_pulse <= 0) { rs64_nav_inject(0, 0, 0); return false; }

    rs64_nav_inject(s_pulse_btn, 0, 0);
    --s_pulse;

    // Still holding: skip step logic this tick.
    return true;
}

static void nav_advance() { s_step++; s_watchdog = 0; s_since_press = 9999; }

// Frames of the craft-select hangar (runHangarSelectionFrame) seen; the menu classifier can't tell it from SELECT GAME.
static std::atomic<uint32_t> s_hangar_total{0};

extern "C" void rs64_nav_hangar_frame()
{
    ++s_run.hangar_frames;
    s_hangar_total.fetch_add(1, std::memory_order_relaxed);
}

extern "C" uint32_t rs64_nav_hangar_frame_count(void) {
    return s_hangar_total.load(std::memory_order_relaxed);
}

static void nav_write_u8(uint8_t* rdram, uint32_t phys, uint8_t val) { rdram[phys ^ 3] = val; }

static void nav_write_u32(uint8_t* rdram, uint32_t phys, uint32_t val) {

    rdram[(phys + 0) ^ 3] = (uint8_t)(val >> 24);
    rdram[(phys + 1) ^ 3] = (uint8_t)(val >> 16);
    rdram[(phys + 2) ^ 3] = (uint8_t)(val >> 8);
    rdram[(phys + 3) ^ 3] = (uint8_t)(val);
}

// Craft byte gGameSettings+1 plus the secondary weapon gGameSettings+3 that menuOverlayInit derives from it; the craft byte alone keeps the old craft's secondary.
// Mirrors getSecondaryWeaponForLevelAndCraft (0x800C6728, menu overlay) for pilot slot 0, as menuOverlayInit calls it.
static void nav_write_craft(uint8_t* rdram, int level, int craft)
{

    static const uint8_t kBase[9] = { 5, 4, 2, 7, 6, 8, 0xFF, 0xFF, 8 };
    uint8_t w = (craft >= 0 && craft < 9) ? kBase[craft] : 0xFF;

    if (level == 8 && craft == 0) w = 1;

    const uint32_t upgrades = ((uint32_t)rdram[0x130B4C ^ 3] << 24) | ((uint32_t)rdram[0x130B4D ^ 3] << 16) | ((uint32_t)rdram[0x130B4E ^ 3] << 8) | rdram[0x130B4F ^ 3];

    if (w == 2 && (upgrades & 0x800)) w = 3;
    else if (w == 5 && (upgrades & 0x2000)) w = 8;
    else if (w == 7 && (upgrades & 0x4000)) w = 9;

    rdram[0x130B41 ^ 3] = (uint8_t)craft;
    rdram[0x130B43 ^ 3] = w;

    // The Naboo Starfighter's textures decrypt with the key its passcode stores at 0x80130B68 (CRC32 of "!YNGWIE!"); without it load_hmt_and_hob reads garbage offsets and faults.
    if (craft == 8) nav_write_u32(rdram, 0x130B68, 0x050FE09Cu);
}

// Menus can ignore a press that lands before they accept input, so steps re-press on this interval.
static const int REPRESS_INTERVAL = 60;

static bool is(const char* st, const char* v) { return std::strcmp(st, v) == 0; }

// SELECT LEVEL's AVAILABLE CRAFT panel for the picked level: bridgeMenuState (u8 0x800CDAC4) 3.
static bool available_craft(const uint8_t* rdram) { return rdram[0xCDAC4u ^ 3] == 3; }

// Press `btn` on the retry interval (used while parked waiting for a checkpoint).
static void nav_repress(uint16_t btn)
{

    if (s_since_press >= REPRESS_INTERVAL) { begin_pulse(btn); s_since_press = 0; }
    else s_since_press++;
}

// Mission reached: the level target stops here; the abort target goes on to its pause-menu steps.
static void nav_mission_reached() {

    // A hangar target that lands in a mission (a new pilot auto-launches one) gets back to the hangar by aborting it.
    if (g_target.kind == NAV_LEVEL && g_target.c == 1) {
        g_target.kind = NAV_ABORT;
    }

    if (g_target.kind == NAV_ABORT) {
        s_step = kStepAbortHold - 1;
        nav_advance();
    } else {
        s_disabled = true;
    }
}

// Craft select: step the bays (u8 0x800CD6E4 -> craft table 0x800CC3F8) until the requested craft shows; true once it does or after a full lap.
// The game takes the secondary weapon from the selected bay, so the craft byte alone is not enough.
static bool nav_step_craft(uint8_t* rdram, int want, const char* who)
{
    // A bay turn animates before the bay byte changes: after a press, wait for the change (or 240 presents) before judging again.
    const int bay = rdram[0xCD6E4u ^ 3];
    const int here = rs64_ships_bay_craft(rdram, bay);

    // A turn is progress: a lap through up to 15 bays outlasts one step's budget.
    if (bay != s_run.bay_seen)
    {
        fprintf(stderr, "[nav] %s: craft bay %d = craft %d (want %d)\n", who, bay, here, want);
        s_run.bay_seen = bay;
        s_run.bay_wait = 0;
        s_watchdog = 0;
    }

    // 9 and up name a new hangar ship's bay (9 the first), whose craft byte is its template's; a stock craft is only at one of the nine stock bays.
    const bool at_target = want >= 9 ? bay == want : (bay < 9 && here == want);

    // A stock craft turns the shorter way round, and one no turn reaches (a locked Falcon, the T-16) launches without a lap of the hangar.
    // Chosen once the hangar reads input (state 3): its unlock bytes are set by then.
    if (want >= 0 && want < 9 && !at_target && s_run.bay_dir == 0)
    {
        if (rdram[0xCC3E4u ^ 3] != 3)
        {
            return false;
        }

        const int turns = rs64_ships_turns_to(rdram, want);

        s_run.bay_dir = turns > 0 ? -1 : turns < 0 ? 1 : 2;

        fprintf(stderr, "[nav] %s: craft %d is %d turns away (0 = no bay reaches it)\n", who, want, turns);
    }

    if (want < 0 || at_target || s_run.bay_dir == 2 || s_run.bay_presses >= 16)
    {
        return true;
    }

    if (s_run.bay_wait > 0) {
        --s_run.bay_wait;

        return false;
    }

    // Ships stand to the left of the starting X-wing in the stock spots, so a ship target turns that way.
    begin_pulse((want >= 9 || s_run.bay_dir < 0) ? N64_L_JPAD : N64_R_JPAD);
    s_run.bay_wait = 240;
    ++s_run.bay_presses;

    return false;
}

// The bonus levels (Beggar's Canyon, the Trench Run, Hoth) are picked with the SELECT LEVEL cursor after their passcodes, as a player does: forcing currentLevel
// there sends Beggar's Canyon, which has no hangar, into one built for the cursor's level.
static bool bonus_level(int level)
{
    return level >= 16 && level <= 18;
}

// Level target: saves do not persist headless, so the flow always passes ENTER NAME (letter A + START),
// then writes the real level/craft on their screens and lets the game confirm.
static void nav_level(uint8_t* rdram, const char* st)
{
    // A new pilot auto-launches a forced level, so there is no select screen; pin level+craft only after name entry (step >= 2), since writing currentLevel earlier freezes the flow.
    // A mod level is picked by its SELECT LEVEL entry; its target is its template, which for a walker level is not the level its menus run.
    if (s_step >= kStepAfterName && !rs64_mod_levels_boot_named() && !(s_step >= kStepLevelSelect && bonus_level(g_target.a))) {
        // gGameSettings currentLevel (u8), gCurrentLevel (u32)
        nav_write_u8(rdram, 0x130B40, (uint8_t)g_target.a);
        nav_write_u32(rdram, 0x130B70, (uint32_t)g_target.a);

        if (g_target.b >= 0 && g_target.b < 9) nav_write_craft(rdram, g_target.a, g_target.b);
    }

    // Success as soon as the mission launches (once past name entry). After an abort the state still reads "mission" at SELECT LEVEL (the menu overlay is up), so the mission overlay must be loaded too.
    if (s_step >= kStepAfterName && is(st, "mission") && s_overlay == 0)
    {
        fprintf(stderr, "[nav] level target=%d reached; currentLevel=0x%02X craft=0x%02X secondary=0x%02X\n",
                g_target.a, rdram[0x130B40 ^ 3], rdram[0x130B41 ^ 3], rdram[0x130B43 ^ 3]);
        fflush(stderr);
        nav_mission_reached();

        return;
    }

    // The opening crawl runs inside the menu (a new pilot's from ENTER NAME); ROGUESQ_NAV_WATCH_CUTSCENES=1 sits through it.
    static const bool s_watch_crawl = recomp::dbg::env_on("ROGUESQ_NAV_WATCH_CUTSCENES");

    if (s_watch_crawl && rs64::host::flag("crawl"))
    {
        s_watchdog = 0;
        return;
    }

    switch (s_step)
    {
        case kStepEnterName:  // reach ENTER NAME: press A through main-menu -> select-game -> (new profile)
            if (is(st, "menu.select_game")) { nav_advance(); return; }
            if (is(st, "menu.main") || is(st, "menu")) nav_repress(N64_A_BUTTON);
            break;
        case kStepNameEntry:  // SELECT GAME / ENTER NAME: A picks a saved pilot (-> SELECT LEVEL) or a letter, START finishes a name; alternate so misses retry
            if (!is(st, "menu.select_game")) { nav_advance(); return; }

            if (s_since_press >= REPRESS_INTERVAL) {
                begin_pulse((s_run.name_toggle++ & 1) ? N64_START_BUTTON : N64_A_BUTTON);
                s_since_press = 0;
            } else s_since_press++;
            break;
        case kStepAfterName:  // after name entry the new pilot auto-launches: confirm any menu prompt
                 // (ARE-YOU-SURE) but do NOT press during the intro cinematic -- mashing skip
                 // there triggers the cutscene freeze. Just wait for the mission.
            if (is(st, "menu.level_select")) { nav_advance(); return; }
            if (!is(st, "cinematic")) nav_repress(N64_A_BUTTON);
            break;
        case kStepLevelSelect:  // SELECT LEVEL: write target level, confirm, until AVAILABLE CRAFT
            if (is(st, "menu.level_select") && available_craft(rdram)) {
                nav_advance();
            } else if (is(st, "menu.level_select")) {

                // A mod or bonus level is walked to with the D-pad (cursor u8 0x800CDAC1 = level id, screen state 0x800CDAC4) and picked as a player would, so
                // its confirm (briefing, medals, craft) runs; a stock level is written: gGameSettings currentLevel (u8), gCurrentLevel (u32).
                const int entry = bonus_level(g_target.a) ? g_target.a : rs64_mod_levels_boot_entry();

                if (entry >= 0)
                {
                    const int step = rs64::ls::follow_step(rdram[0xCDAC1u ^ 3], rdram[0xCDAC4u ^ 3], entry, 3, true);
                    const uint16_t btn = step == rs64::ls::kFollowLeft ? N64_L_JPAD : step == rs64::ls::kFollowRight ? N64_R_JPAD : step == rs64::ls::kFollowConfirm ? N64_A_BUTTON : 0;

                    if (btn) nav_repress(btn);

                    break;
                }

                nav_write_u8(rdram, 0x130B40, (uint8_t)g_target.a);
                nav_write_u32(rdram, 0x130B70, (uint32_t)g_target.a);
                nav_repress(N64_A_BUTTON);
            }
            break;
        case kStepCraftSelect:  // AVAILABLE CRAFT (the bridge hologram): A opens the craft-select hangar
            if (s_run.hangar_frames > 0) { nav_advance(); return; }
            if (is(st, "menu.level_select") && available_craft(rdram)) nav_repress(N64_A_BUTTON);
            break;
        case kStepHangar:  // the hangar: turn the bays to the target craft, confirm, until mission
            // The mission's opening cutscene is skipped with START at once: waiting out the re-press interval let most of it play at a high game speed.
            // cinematicLoopBody takes START only once the pilot has seen the intro (isUnlockBitSet(level + 6), a bit at 0x8013A663), so a fresh pilot gets the bit for the cutscene.
            if (g_target.c != 1 && !s_watch_crawl && is(st, "cinematic"))
            {
                const uint32_t id = (uint32_t)g_target.a + 6u;
                const uint32_t seen = 0x13A663u + (id >> 3);
                const uint8_t bit = (uint8_t)(1u << (id & 7u));

                if (!s_run.skipping_cutscene)
                {
                    s_run.skipping_cutscene = true;
                    s_run.unset_seen_bit = (rdram[seen ^ 3] & bit) == 0;
                    rdram[seen ^ 3] |= bit;
                    s_since_press = REPRESS_INTERVAL;
                }

                nav_repress(N64_START_BUTTON);
                break;
            }

            if (s_run.skipping_cutscene && s_run.unset_seen_bit)
            {
                const uint32_t id = (uint32_t)g_target.a + 6u;

                rdram[(0x13A663u + (id >> 3)) ^ 3] &= (uint8_t)~(1u << (id & 7u));
            }

            s_run.skipping_cutscene = false;
            s_run.unset_seen_bit = false;

            if (nav_step_craft(rdram, g_target.b, "level"))
            {
                // hangar target: stop here with the craft showing, once the opening camera pan is over and the hangar reads input (state 3).
                if (g_target.c == 1 && rdram[0xCC3E4u ^ 3] != 3) break;

                if (g_target.c == 1)
                {
                    fprintf(stderr, "[nav] hangar reached (level %d)\n", g_target.a);
                    fflush(stderr);
                    s_disabled = true;

                    return;
                }

                if (g_target.b >= 0 && g_target.b < 9) nav_write_craft(rdram, g_target.a, g_target.b);

                nav_repress(N64_A_BUTTON);
            } else if (is(st, "mission")) {
                nav_advance();
            }
            break;
        case kStepMissionReached:  // reached the mission
            fprintf(stderr, "[nav] level %d reached (state=%s)\n", g_target.a, st);
            fflush(stderr);
            nav_mission_reached();
            break;
        default: break;
    }
}

static std::atomic<int> s_chain_next{ -1 };
static std::atomic<int> s_chain_craft{ -1 };
static std::atomic<bool> s_chain_ending{ false };

static bool nav_chain()
{

    static const bool on = recomp::dbg::env_on("ROGUESQ_NAV_CHAIN");

    return on;
}

extern "C" void rs64_nav_chain_next(int level, int craft, bool mission_ending)
{

    // The level is the go signal, so the craft and the ending flag are stored first.
    s_chain_craft.store(craft);
    s_chain_ending.store(mission_ending);
    s_chain_next.store(level);
}

// Abort target: pause, pick ABORT MISSION (cursor written like touch taps, HUD+0xD68, then A), then YES and wait for the front end.
// YES is the first confirm row unless ROGUESQ_NAV_ABORT_YES says otherwise; landing back on the root means that row was NO, so the next is tried.
static int s_yes = -1;

static void nav_log_pause(uint8_t* rdram, const char* what)
{

    const int menu = rs64::touch::pause_submenu(rdram);

    fprintf(stderr, "[nav] abort %s: %s records%s\n", what, rs64::touch::describe_pause(rdram).c_str(),
            rs64::touch::describe_pause_records(rdram, menu < 0 ? 0 : menu).c_str());
    fflush(stderr);
}

// As a player would: let a newly opened pause menu settle, move the cursor, hold it, press A once, then wait for the menu to answer before pressing again.
static void nav_select_and_confirm(uint8_t* rdram, int k) {

    NavRun& r = s_run;
    const int menu = rs64::touch::pause_submenu(rdram);

    if (menu != r.pause_menu_seen)
    {
        r.pause_menu_seen = menu;
        r.pause_ticks = 0;
        r.pause_pressed_at = -1;
    }

    if (++r.pause_ticks < 30) return;

    if (rs64::touch::pause_entry(rdram) != k) {
        rs64::touch::pause_set_entry(rdram, k);
        r.pause_ticks = 20;

        return;
    }

    if (r.pause_pressed_at >= 0 && r.pause_ticks - r.pause_pressed_at < 120) return;

    begin_pulse(N64_A_BUTTON);
    r.pause_pressed_at = r.pause_ticks;
}

static void nav_abort(uint8_t* rdram, const char* st) {

    if (s_step < kStepAbortHold) {
        nav_level(rdram, st);

        return;
    }

    const bool paused = rs64::touch::read_paused(rdram);
    const int menu = rs64::touch::pause_submenu(rdram);

    switch (s_step)
    {
        // let the mission start before pausing; ROGUESQ_NAV_ABORT_HOLD=<s> plays that many wall-clock seconds first
        case kStepAbortHold: {
            static const int hold = recomp::dbg::env_int("ROGUESQ_NAV_ABORT_HOLD", 0);
            static auto s_t0 = std::chrono::steady_clock::now();

            // A mission that ended on its own (won or lost) has the front end back up: no pause to open, so walk its results to SELECT LEVEL.
            if (s_overlay == 1)
            {
                s_watchdog = 0;

                if (!nav_chain() || s_chain_next.load() >= 0)
                {
                    fprintf(stderr, "[nav] abort: mission ended on its own (state=%s), walking its results\n", st);
                    fflush(stderr);
                    s_run.abort_wait = 0;
                    s_step = kStepAbortFrontEnd;
                }

                break;
            }

            // A chain waits here, paused or not, while the harness shoots the level and cycles its pause pages, until it names the next level.
            if (nav_chain() && s_chain_next.load() < 0)
            {
                s_watchdog = 0;
                break;
            }

            // A mission that is ending (a playlist replay ran to its last frame) plays its ending to the results; aborting it would press START through
            // the ending cutscene and the menus after it. It is aborted only if the results have not come up after two minutes.
            if (nav_chain() && s_chain_ending.load())
            {
                static auto s_end_t0 = std::chrono::steady_clock::now();

                if (s_run.abort_wait++ == 0) s_end_t0 = std::chrono::steady_clock::now();

                s_watchdog = 0;

                if (std::chrono::steady_clock::now() - s_end_t0 < std::chrono::seconds(120)) break;

                fprintf(stderr, "[nav] abort: no results two minutes after the replay ended; aborting the mission\n");
                fflush(stderr);
                s_chain_ending.store(false);
                s_run.abort_wait = 0;
            }

            if (!is(st, "mission") || paused) break;

            if (s_run.settle++ == 0) s_t0 = std::chrono::steady_clock::now();

            s_watchdog = 0;

            if (s_run.settle >= 180 && std::chrono::steady_clock::now() - s_t0 >= std::chrono::seconds(hold)) nav_advance();

            break;
        }
        case kStepAbortPause:  // START until the pause root is open; no re-press while the HUD animates
            if (menu == 0) {
                nav_log_pause(rdram, "pause open");
                nav_advance();
            } else if (!paused) {
                nav_repress(N64_START_BUTTON);
            }
            break;

        // root: ABORT MISSION -> confirm submenu
        case kStepAbortRoot: {
            // pause:<level>[,<submenu>] stops on that pause menu (0 root, 1 GAME SETTINGS, 2 SOUND SETTINGS) for a capture.
            if (g_target.c >= 10)
            {
                const int want = g_target.c - 10;

                if (menu == want)
                {
                    nav_log_pause(rdram, "pause reached");
                    s_disabled = true;
                } else if (menu == 0) {
                    const int k = rs64::touch::pause_find_entry(rdram, 0, want);

                    if (k < 0) s_disabled = true;
                    else nav_select_and_confirm(rdram, k);
                }

                break;
            }

            if (menu == 3)
            {
                nav_log_pause(rdram, "confirm open");

                if (s_yes < 0) s_yes = recomp::dbg::env_int("ROGUESQ_NAV_ABORT_YES", 0);

                nav_advance();
                break;
            }

            if (menu != 0) {
                if (!paused) s_step = kStepAbortPause;
                break;
            }

            const int k = rs64::touch::pause_find_entry(rdram, 0, 3);

            if (k < 0) {
                nav_log_pause(rdram, "no ABORT entry");
                s_disabled = true;
                break;
            }

            nav_select_and_confirm(rdram, k);
            break;
        }
        case kStepAbortConfirm:  // confirm: YES
            if (menu == 3)
            {
                nav_select_and_confirm(rdram, s_yes);
            } else if (menu == 0) {
                fprintf(stderr, "[nav] abort: confirm row %d was NO; trying %d\n", s_yes, s_yes + 1);
                fflush(stderr);
                s_yes++;
                s_step = kStepAbortRoot;
            } else if (!paused) {
                fprintf(stderr, "[nav] abort confirmed (YES=%d, state=%s)\n", s_yes, st);
                fflush(stderr);
                nav_advance();
            }
            break;
        case kStepAbortFrontEnd:  // back to the front end (menu overlay; the classifier still says mission on the pilot screens, whose menu ptr is 0)
            if (s_overlay == 1 || !std::strncmp(st, "menu", 4))
            {
                fprintf(stderr, "[nav] abort: results screen (overlay=%d state=%s)\n", s_overlay, st);
                fflush(stderr);
                s_run.settle = 0;
                nav_advance();
            } else if (++s_run.abort_wait > 600 && !paused) {
                nav_repress(N64_A_BUTTON);
            }
            break;

        // MISSION FAILED results -> one A -> SELECT LEVEL; a second A would launch the level again
        case kStepAbortResults: {
            static uint32_t s_prev_key = 0xFFFFFFFFu;
            const uint16_t screen = (uint16_t)((rdram[0x0CFF50 ^ 3] << 8) | rdram[0x0CFF51 ^ 3]);
            const uint32_t key = ((uint32_t)s_overlay << 24) ^ ((uint32_t)rdram[0x0CE734 ^ 3] << 16) ^ screen;

            if (key != s_prev_key)
            {
                fprintf(stderr, "[nav] abort results: overlay=%d state=%s screen=%u menuPtr=0x%02X%02X%02X%02X menuId=%u\n", s_overlay, st, screen,
                        rdram[0x0CE730 ^ 3], rdram[0x0CE731 ^ 3], rdram[0x0CE732 ^ 3], rdram[0x0CE733 ^ 3], rdram[0x0CE734 ^ 3]);
                fflush(stderr);
                s_prev_key = key;
            }

            // Front-end screen u16: 3 results, 1 SELECT LEVEL (menu ptr is 0 here, so account_screen() can't be used).
            if (s_overlay == 1 && screen == 1)
            {
                fprintf(stderr, "[nav] abort complete: level %d -> SELECT LEVEL\n", g_target.a);
                fflush(stderr);

                // ROGUESQ_NAV_ABORT_LOOP=<n>: n missions in a row, the next stock level (0-15) each time, then quit.
                static const int loops = recomp::dbg::env_int("ROGUESQ_NAV_ABORT_LOOP", 0);
                static int s_loops_done = 0;

                if (g_target.c == 1) {
                    s_since_press = 0;
                    begin_pulse(N64_A_BUTTON);
                    nav_advance();
                } else if (nav_chain() || ++s_loops_done < loops) {
                    static const bool same = recomp::dbg::env_on("ROGUESQ_NAV_ABORT_SAME");

                    if (nav_chain())
                    {
                        const int craft = s_chain_craft.exchange(-1);

                        if (craft >= 0) g_target.b = craft;

                        s_chain_ending.store(false);
                        g_target.a = s_chain_next.exchange(-1);
                    }
                    else if (!same) g_target.a = (g_target.a + 1) % 16;

                    fprintf(stderr, "[nav] abort loop %d/%d: next level %d\n", s_loops_done, loops, g_target.a);
                    fflush(stderr);
                    nav_run_reset();
                    s_step = kStepAfterName;
                    nav_advance();
                } else if (loops > 0) {
                    fprintf(stderr, "[nav] abort loop done (%d missions), exiting\n", loops);
                    fflush(stderr);
                    rs64_menu_request_quit();
                    s_disabled = true;
                } else {
                    s_disabled = true;
                }
            } else if (s_overlay == 1 && screen == 3) {
                nav_repress(N64_A_BUTTON);
            } else if (!std::strncmp(st, "menu.", 5)) {
                // Some results return to the front end (ELITE ROGUES, then MAIN MENU); A on the first entry of each walks back through SELECT GAME to SELECT LEVEL.
                nav_repress(N64_A_BUTTON);
            }
            break;
        }

        // hangar target: SELECT LEVEL's A opens the craft-select hangar; stop on the first other screen.
        case kStepAbortHangar: {
            const uint16_t screen = (uint16_t)((rdram[0x0CFF50 ^ 3] << 8) | rdram[0x0CFF51 ^ 3]);

            if (screen != 1)
            {
                if (g_target.b >= 0 && g_target.b < 9) nav_write_u8(rdram, 0x130B41, (uint8_t)g_target.b);

                fprintf(stderr, "[nav] hangar reached (level %d, screen %u, state %s)\n", g_target.a, screen, st);
                fflush(stderr);
                s_disabled = true;
            } else {
                nav_repress(N64_A_BUTTON);
            }
            break;
        }
        default: break;
    }
}

// Lobby target: MAIN MENU -> MULTIPLAYER -> pilot select -> the MULTIPLAYER page -> HOST GAME or JOIN GAME (the join address comes from roguesq_net.json) -> CONNECTED -> mission select, level, craft, mission.
// Entries are found by label in gCurrentMenuData (+0x00 title, +0x08 entries[8], +0x94 cursor, +0x95 count) and picked by writing the cursor, as touch taps do.

static std::string nav_str(uint8_t* rdram, uint32_t vaddr)
{

    std::string s;

    // Mod labels live in the recomp heap above 0x81000000, inside the 512 MB RDRAM.
    if (vaddr < 0x80000000u || vaddr >= 0xA0000000u - 64u) return s;

    for (uint32_t i = 0; i < 40; ++i) {
        const char c = (char)rdram[((vaddr - 0x80000000u) + i) ^ 3];

        if (!c) break;

        s.push_back(c);
    }

    return s;
}

static uint32_t nav_word(uint8_t* rdram, uint32_t phys)
{
    return ((uint32_t)rdram[(phys + 0) ^ 3] << 24) | ((uint32_t)rdram[(phys + 1) ^ 3] << 16) | ((uint32_t)rdram[(phys + 2) ^ 3] << 8) | rdram[(phys + 3) ^ 3];
}

// The untranslated text of an entry shown in a language mod's text (lang.cpp).
extern "C" void rs64_lang_original(const char* shown, char* out, size_t cap);

static std::string nav_original(const std::string& shown)
{

    char buf[256];

    rs64_lang_original(shown.c_str(), buf, sizeof buf);

    return buf;
}

// A label ending in '*' matches entries that start with the rest (a slider or live label whose text changes); "#n" is row n, for pages whose labels
// are cleared once drawn (the SHOWROOM hub).
static int nav_find_entry(uint8_t* rdram, const char* label) {

    const int n = rdram[(0xCE730u + 0x95) ^ 3];
    const size_t len = std::strlen(label);
    const bool prefix = len && label[len - 1] == '*';

    if (label[0] == '#')
    {
        const int row = std::atoi(label + 1);

        return row >= 0 && row < n ? row : -1;
    }

    for (int i = 0; i < n && i < rs64::menu::kMenuRows; ++i)
    {
        const std::string text = nav_original(nav_str(rdram, nav_word(rdram, 0xCE730u + 0x08 + i * 4)));

        if (prefix ? text.compare(0, len - 1, label, len - 1) == 0 : text == label) return i;
    }

    return -1;
}

static void nav_log_menu(uint8_t* rdram);

// A menu path's last page, listed once it has held 45 ticks (its labels fill in late): what tests read a mod's buttons from.
static bool s_list_page = false;

static void list_settled_page(uint8_t* rdram)
{

    static uint32_t s_title = 0;
    static int s_held = 0;
    const uint32_t title = nav_word(rdram, 0xCE730u);

    s_held = title == s_title ? s_held + 1 : 0;
    s_title = title;

    if (s_held < 45) return;

    nav_log_menu(rdram);
    s_list_page = false;
}

static void nav_log_menu(uint8_t* rdram)
{

    std::string entries;
    const int count = rdram[(0xCE730u + 0x95) ^ 3];

    for (int i = 0; i < std::min(count, rs64::menu::kMenuRows); ++i)
        entries += " [" + nav_str(rdram, nav_word(rdram, 0xCE730u + 0x08 + i * 4)) + "]";

    fprintf(stderr, "[nav] menu %u title [%s] count %d cursor %u:%s\n", rdram[(0xCE730u + 0x04) ^ 3], nav_str(rdram, nav_word(rdram, 0xCE730u)).c_str(), count, rdram[(0xCE730u + 0x94) ^ 3], entries.c_str());
    fflush(stderr);
}

static std::mutex s_menu_view_mtx;
static RsMenuView s_menu_view;

// Each present: the front-end page on screen and the path of pages to it. A mission clears the path.
static void track_menu(uint8_t* rdram, int overlay)
{

    if (overlay == 0)
    {
        std::lock_guard<std::mutex> lock(s_menu_view_mtx);

        s_menu_view = {};

        return;
    }

    if (overlay != 1 || !rdram) return;

    // The main menu has no title text. The CONCERT HALL player has no list, and its menu data still points at the main menu's.
    const char* st = rs64_state_current_id();
    const bool player = std::strcmp(st, "menu.concert_hall") == 0;
    std::string title = player ? "CONCERT HALL" : nav_str(rdram, nav_word(rdram, 0xCE730u));

    if (title.empty() && std::strcmp(st, "menu.main") == 0) title = "MAIN MENU";

    if (title.empty()) return;

    const int count = player ? 0 : std::min<int>(rdram[(0xCE730u + 0x95) ^ 3], rs64::menu::kMenuRows);
    std::lock_guard<std::mutex> lock(s_menu_view_mtx);
    std::vector<std::string>& path = s_menu_view.path;

    s_menu_view.title = title;
    s_menu_view.cursor = player ? 0 : rdram[(0xCE730u + 0x94) ^ 3];
    s_menu_view.entries.clear();

    for (int i = 0; i < count; ++i) {
        s_menu_view.entries.push_back(nav_str(rdram, nav_word(rdram, 0xCE730u + 0x08 + i * 4)));
    }

    if (!path.empty() && path.back() == title) return;

    const auto seen = std::find(path.begin(), path.end(), title);

    if (seen != path.end()) {
        path.erase(seen + 1, path.end());
    } else {
        path.push_back(title);
    }
}

RsMenuView rs64_nav_menu_view()
{

    std::lock_guard<std::mutex> lock(s_menu_view_mtx);

    return s_menu_view;
}

static bool nav_pick(uint8_t* rdram, const char* label) {

    const int i = nav_find_entry(rdram, label);

    if (i < 0) return false;

    nav_write_u8(rdram, 0xCE730u + 0x94, (uint8_t)i);

    return true;
}

static std::mutex s_menu_next_mtx;
static std::string s_menu_next;
static bool s_menu_next_set = false;
static bool s_menu_back = false;

extern "C" void rs64_nav_menu_next(const char* path)
{

    std::lock_guard<std::mutex> lk(s_menu_next_mtx);

    s_menu_next = path;
    s_menu_next_set = true;
}

static bool menu_next_pending()
{

    std::lock_guard<std::mutex> lk(s_menu_next_mtx);

    return s_menu_next_set;
}

// A path queued by rs64_nav_menu_next replaces the finished one, starting with a walk back to the main menu.
static void take_menu_next()
{

    std::lock_guard<std::mutex> lk(s_menu_next_mtx);

    if (!s_menu_next_set) return;

    s_menu_next_set = false;
    s_final_press.store(false);
    s_final_read.store(false);
    g_target = rs64_nav_parse(("menu:" + s_menu_next).c_str());
    nav_run_reset();
    s_step = 0;
    s_watchdog = 0;
    s_disabled = false;
    s_menu_back = true;
}

// Each step selects menu_path()[s_step] once it is listed: the cursor is written, and once it has held there, A. The step is done when the menu changes or the press reached a mod entry (rs64_menu_confirms); a press during a page's redraw and sweep transition is dropped, so an unanswered press is repeated.
static void nav_menu(uint8_t* rdram, const char* st)
{

    NavRun& r = s_run;
    const std::vector<std::string>& path = menu_path();

    if (s_step >= (int)path.size()) {
        fprintf(stderr, "[nav] menu: path done\n");
        s_list_page = true;
        s_disabled = true;

        return;
    }

    // B backs out of whatever the last path opened, a screen outside the menus (BIOGRAPHIES) included.
    if (s_menu_back && !is(st, "menu.main")) {
        nav_repress(N64_B_BUTTON);

        return;
    }

    if (s_menu_back) fprintf(stderr, "[nav] menu: back at the main menu (%d frames)\n", s_watchdog);

    s_menu_back = false;

    if (s_overlay != 1 && std::strncmp(st, "menu", 4) != 0) return;

    const uint32_t title_word = nav_word(rdram, 0xCE730u);
    const uint8_t menu_id = rdram[(0xCE730u + 0x04) ^ 3];

    // AT THE MOVIES starts a cutscene with the menu still up: a cutscene that began after the press is the menu answering it, and a repeat would skip it.
    if (r.pressed_at >= 0)
    {
        const bool cutscene = rs64_state_in_cinematic() && !r.cine_at_press;

        // A pilot opens SELECT LEVEL, a state of its own that leaves the menu's title and id as they were; a repeat there picked a level.
        // Only a named state counts: the SHOWROOM hub flickers to the plain "menu" state, which is no answer.
        const bool new_state = (r.state_at_press != st) && (std::strchr(st, '.') != nullptr);

        if (title_word != r.title_word || menu_id != r.menu_id || rs64_menu_confirms() != r.confirms || cutscene || new_state)
        {
            fprintf(stderr, "[nav] menu: selected %s (%d frames)\n", path[s_step].c_str(), s_watchdog);

            // Screens with their own input handler (the SHOWROOM hub) never reach rs64_nav_menu_page, so the clock starts when the change shows.
            if (s_final_read.exchange(false))
            {
                s_nav_clock_on = true;
                s_nav_clock = 0;
            }

            r.pressed_at = -1;
            nav_advance();

            return;
        }

        // A transition can start late: keep watching, and press again only after a while.
        if (s_watchdog - r.pressed_at <= 120) return;

        if (s_watchdog - r.pressed_at == 121) fprintf(stderr, "[nav] menu: no answer to A on %s, pressing again\n", path[s_step].c_str());
    }

    if (rdram[(0xCE730u + 0x95) ^ 3] == 0) {
        nav_repress(N64_START_BUTTON);

        return;
    }

    const bool new_frame = r.counted_at != s_watchdog;

    r.counted_at = s_watchdog;

    if (title_word != r.seen_title || menu_id != r.seen_menu) r.stable = 0;
    else if (new_frame) ++r.stable;

    r.seen_title = title_word;
    r.seen_menu = menu_id;

    if (r.stable < 45) return;

    const int want = nav_find_entry(rdram, path[s_step].c_str());

    // A page that has not listed the label after 20 s of game time fails, so a wait on "selected" or "stuck" does not run to its timeout. Labels fill in late, so it can't be sooner.
    if (want < 0)
    {
        if (r.stable < 45 + 600) return;

        fprintf(stderr, "[nav] stuck: no entry \"%s\" on this page\n", path[s_step].c_str());
        nav_log_menu(rdram);
        s_disabled = true;

        return;
    }

    if (rdram[(0xCE730u + 0x94) ^ 3] != want) {
        nav_write_u8(rdram, 0xCE730u + 0x94, (uint8_t)want);
        r.cursor_held = 0;

        return;
    }

    if (new_frame) ++r.cursor_held;

    if (r.cursor_held < 10) return;

    r.cursor_held = 0;
    // Marked before the press goes down, or the game can read it first and only mark it on a later poll, after the confirm.
    if (s_step + 1 == (int)path.size()) s_final_press.store(true);

    begin_pulse(N64_A_BUTTON);

    r.pressed_at = s_watchdog;
    r.cine_at_press = rs64_state_in_cinematic();
    r.state_at_press = st;
    r.title_word = title_word;
    r.menu_id = menu_id;
    r.confirms = rs64_menu_confirms();
}

// The lobby's English entry and page names as the current language shows them.
static std::string shown(const char* en)
{
    return rs64::menucfg::translate_live(en);
}

static void nav_lobby(uint8_t* rdram, const char* st) {

    const std::string title = nav_str(rdram, nav_word(rdram, 0xCE730u));

    switch (s_step)
    {
        case kStepLobbyMain:  // main menu: MULTIPLAYER (like START, it opens the pilot select); the title screen before it (no entries) takes START
            if (rdram[(0xCE730u + 0x04) ^ 3] == 1) { nav_advance(); return; }

            if (is(st, "menu.main") && nav_pick(rdram, shown("MULTIPLAYER").c_str())) nav_repress(N64_A_BUTTON);
            else if (is(st, "menu") && rdram[(0xCE730u + 0x95) ^ 3] == 0) nav_repress(N64_START_BUTTON);
            break;
        case kStepLobbyPilot:  // pilot select: confirm the pilot in front (the runner copies a save); the lobby page opens instead of mission select
            if (title == shown("MULTIPLAYER")) { nav_advance(); return; }
            if (rdram[(0xCE730u + 0x04) ^ 3] == 1) nav_repress(N64_A_BUTTON);
            break;

        // the page: HOST GAME or JOIN GAME, re-pressed until the lobby starts (a press during the page's swipe-in is dropped)
        case kStepLobbyPage: {
            if (g_target.b == 2) {
                if (title == shown("MULTIPLAYER")) {
                    fprintf(stderr, "[nav] lobby: page reached\n");
                    s_disabled = true;
                }
                break;
            }

            const std::string entry = shown(g_target.b == 0 ? "HOST GAME" : "JOIN GAME");

            if (lobby_state() != 0) {
                fprintf(stderr, "[nav] lobby: %s\n", entry.c_str());
                nav_advance();

                return;
            }

            if (title == shown("MULTIPLAYER") && nav_pick(rdram, entry.c_str())) nav_repress(N64_A_BUTTON);

            // JOIN GAME opened its page: pick the first list row, six above the pager (REFRESH, or < REFRESH > with more pages), until a game shows there or the typed address is joined directly.
            const int refresh = nav_find_entry(rdram, shown("REFRESH").c_str());
            const int more = refresh >= 0 ? refresh : nav_find_entry(rdram, shown("< REFRESH >").c_str());

            if (title == shown("JOIN GAME") && more >= 6) {
                nav_write_u8(rdram, 0xCE730u + 0x94, (uint8_t)(more - 6));
                nav_repress(N64_A_BUTTON);
            }

            break;
        }

        // wait for the handshake; the page then leaves for mission select by itself
        case kStepLobbyConnect: {
            const int state = lobby_state();

            if (state == 3) { fprintf(stderr, "[nav] lobby connected\n"); nav_advance(); return; }

            if (state == 4) {
                fprintf(stderr, "[nav] lobby failed\n");
                s_disabled = true;
            }

            s_watchdog = 0;
            break;
        }

        // menu-overlay screen (u16 0x800CFF50): 1 mission select -> write the level, A; 0 craft select -> A; until the mission starts
        case kStepLobbyMission: {
            if (is(st, "mission")) {
                fprintf(stderr, "[nav] lobby: level %d reached\n", g_target.a);
                s_disabled = true;

                return;
            }

            if (is(st, "cinematic") || is(st, "unknown") || is(st, "attribution")) s_watchdog = 0;

            // Test: ROGUESQ_NAV_WATCH_CUTSCENES=1 sits through every cutscene (a late joiner), pressing nothing while one plays.
            static const bool s_watch = recomp::dbg::env_on("ROGUESQ_NAV_WATCH_CUTSCENES");

            if (s_watch && rs64_state_in_cinematic()) break;

            // Any cutscene, and the co-op hangar launch, takes START.
            if (rs64_state_in_cinematic() || (!s_watch && rs64::host::flag("hangar_launch")))
            {
                nav_repress(N64_START_BUTTON);
                break;
            }

            // The menu overlay's screens (u16 0x800CFF50, stale once the overlay is gone): 1 mission select, 0 craft select.
            if (s_overlay == 1)
            {
                const uint16_t screen = (uint16_t)((rdram[0xCFF50u ^ 3] << 8) | rdram[0xCFF51u ^ 3]);

                if (screen == 1)
                {
                    s_watchdog = 0;

                    // The host walks the cursor (u8 0x800CDAC1; screen state 0x800CDAC4) to its level; the client's own follow code picks the host's.
                    if (g_target.b != 0) break;

                    // Test: ROGUESQ_NAV_BROWSE=<n> first walks the cursor n levels past the target, then back to pick it, a press as soon as the last one ends (a host browsing fast).
                    static const long s_browse = recomp::dbg::env_int("ROGUESQ_NAV_BROWSE", 0);
                    static bool s_browsed = s_browse <= 0;
                    const int cursor = rdram[0xCDAC1u ^ 3];
                    const int state = rdram[0xCDAC4u ^ 3];

                    if (!s_browsed && cursor == g_target.a + (int)s_browse && state == 2) s_browsed = true;

                    const int step = s_browsed ? rs64::ls::follow_step(cursor, state, g_target.a, 3, true) : rs64::ls::follow_step(cursor, state, g_target.a + (int)s_browse, 2, false);
                    const uint16_t btn = step == rs64::ls::kFollowLeft ? N64_L_JPAD : step == rs64::ls::kFollowRight ? N64_R_JPAD : step == rs64::ls::kFollowConfirm ? N64_A_BUTTON : step == rs64::ls::kFollowBack ? N64_B_BUTTON : 0;

                    if (btn && s_browse > 0 && step != rs64::ls::kFollowConfirm) begin_pulse(btn);
                    else if (btn) nav_repress(btn);
                } else if (screen == 0) {
                    // Picked in a co-op lobby (flag from the multiplayer mod): the pick waits for the partner and the hangar then launches, which presses here hold back.
                    if (rs64::host::flag("craft_picked"))
                    {
                        s_watchdog = 0;
                        break;
                    }

                    if (nav_step_craft(rdram, g_target.c, "lobby"))
                    {
                        // START confirms the craft and then skips the hangar launch; a watching client confirms with A and skips nothing itself.
                        static const bool s_watch_launch = recomp::dbg::env_on("ROGUESQ_NAV_WATCH_CUTSCENES");
                        nav_repress(s_watch_launch ? N64_A_BUTTON : N64_START_BUTTON);
                    }
                }
                break;
            }

            // The mission's opening cutscene takes START (skipping is safe since the link-branch codegen fix); loading screens are waited out.
            if (is(st, "cinematic")) {
                static bool logged = false;

                if (!logged) {
                    logged = true;

                    fprintf(stderr, "[nav] lobby: skipping the opening cutscene\n");
                }

                nav_repress(N64_START_BUTTON);
            }
            break;
        }
        default: break;
    }
}

// Cutscene target: mainGameLoop's boot intro call (cinematicLoopBody(0x13, 2, 0) at 0x8003E10C, after the attribution screens) plays cutscene:<level>[,<kind>[,<medal tier 0-3>]] instead, once; it loads cuts/id<level>_<intro|extro|special> (kind 0/1/2), and only 3,2 and 19,2 exist for kind 2.
// The craft byte gGameSettings+1 is set from the per-level table 0x8009EC50 (+3), as the game's cutscene viewer loop does.
static bool s_boot_cutscene_played = false;

extern "C" void rs64_nav_boot_cutscene(uint8_t* rdram, uint32_t* level, uint32_t* kind)
{

    static bool& s_done = s_boot_cutscene_played;
    static const RsNavTarget t = rs64_nav_parse(recomp::dbg::env_str("ROGUESQ_BOOT_TARGET"));
    const bool mission = t.a >= 0 && t.a <= 15 && t.b >= 0 && t.b <= 1;
    const bool special = t.b == 2 && (t.a == 3 || t.a == 19);

    if (s_done || t.kind != NAV_CUTSCENE || !(mission || special)) return;

    s_done = true;

    if (t.a <= 15) nav_write_u8(rdram, 0x130B41, rdram[(0x9EC50u + (uint32_t)t.a * 4 + 3) ^ 3]);

    // The ceremony's medal tier D_800B0B1E (dispatchCinematicFromMainLoop normally sets it); the cinematic overlay is loaded by now.
    if (special && t.a == 3 && t.c >= 0) nav_write_u8(rdram, 0xB0B1E, (uint8_t)(t.c > 3 ? 3 : t.c));

    *level = (uint32_t)t.a;
    *kind = (uint32_t)t.b;

    fprintf(stderr, "[nav] boot cutscene level %d kind %d\n", t.a, t.b);
    fflush(stderr);
}

// Runs when the boot intro call returns; ROGUESQ_BOOT_EXIT=1 closes the game there, so scripted cutscene runs end on their own.
extern "C" void rs64_nav_boot_cutscene_done(void)
{

    static const bool s_exit = recomp::dbg::env_on("ROGUESQ_BOOT_EXIT");

    if (!s_exit || !s_boot_cutscene_played) return;

    fprintf(stderr, "[nav] boot cutscene finished, exiting (ROGUESQ_BOOT_EXIT)\n");
    fflush(stderr);
    rs64_menu_request_quit();
}

// level:20 (CHICKEN) starts as the passcode does: mainGameLoop 0x8003E250 launches the AT-ST mission when the bit is set and the front end has returned, so the first front end is skipped. The menus' level path crashes in the hangar for this level.
// A mod level made from it is picked in SELECT LEVEL instead.
static bool nav_is_chicken(const RsNavTarget& t)
{
    return t.kind == NAV_LEVEL && t.a == 0x14 && t.c != 1 && !rs64_mod_levels_boot_named();
}

static bool s_front_end_next = false;

// mainGameLoop 0x8003E138, the only menuOverlayInit call that opens the front end at boot.
extern "C" void rs64_nav_front_end_next(void)
{
    s_front_end_next = true;
}

extern "C" int rs64_nav_skip_front_end(uint8_t* rdram)
{

    static bool s_done = false;
    static const bool s_chicken = nav_is_chicken(rs64_nav_parse(recomp::dbg::env_str("ROGUESQ_BOOT_TARGET")));
    const bool front_end = s_front_end_next;

    s_front_end_next = false;

    if (s_done || !s_chicken || !front_end) return 0;

    s_done = true;
    nav_write_u32(rdram, 0x130B58, nav_word(rdram, 0x130B58) | 0x02000000u);

    fprintf(stderr, "[nav] level 20: front end skipped, CHICKEN bit set\n");
    fflush(stderr);

    return 1;
}

// Demo target: the custom menu is auto-disabled so the attract-idle path runs and the demo fires on the natural idle timeout.
static void nav_demo(uint8_t* rdram, const char* st)
{
    // Forcing it instant needs the unlocated "last input frame"; the idle clock is 0x8013889C/0x8013A524 at ~35/s, threshold ~2380.
    if (is(st, "menu.main") || is(st, "menu")) {
        // demoId, then the wrap counter
        nav_write_u8(rdram, 0x130B54, (uint8_t)g_target.a);
        nav_write_u8(rdram, 0x130B55, 0);
    }

    if (is(st, "attract.demo") || is(st, "mission"))
    {
        fprintf(stderr, "[nav] demo %d triggered (state=%s)\n", g_target.a, st);
        fflush(stderr);
        s_disabled = true;
    }
}

// ROGUESQ_FORCE_LEVEL / ROGUESQ_FORCE_CRAFT: no input, the player drives; the fields are pinned from SELECT LEVEL, AVAILABLE CRAFT or the end of ENTER NAME (a new pilot auto-launches) until the mission starts.
static void force_tick(uint8_t* rdram)
{
    // ROGUESQ_FORCE_LOWRES=1: from the main menu on, keep the game's HIGH RESOLUTION option off (gGameSettings+0x10 bit 0, byte 0x80130B53), like switching it in Options after a hi-res boot.
    static const bool lowres = recomp::dbg::env_on("ROGUESQ_FORCE_LOWRES");
    static bool s_lowres_on = false;

    if (lowres && rdram && !s_lowres_on && is(rs64_state_current_id(), "menu.main")) s_lowres_on = true;
    if (s_lowres_on) rdram[0x130B53 ^ 3] &= (uint8_t)~1u;

    static const int level = recomp::dbg::env_int("ROGUESQ_FORCE_LEVEL", -1);
    static const int craft = recomp::dbg::env_int("ROGUESQ_FORCE_CRAFT", -1);

    if ((level < 0 && craft < 0) || !rdram) return;

    static bool s_armed = false;
    static bool s_was_name = false;
    const char* st = rs64_state_current_id();
    const bool name = is(st, "menu.select_game");
    const bool was_armed = s_armed;

    if (is(st, "mission")) s_armed = false;
    else if ((s_was_name && !name) || is(st, "menu.level_select")) s_armed = true;

    s_was_name = name;

    if (s_armed != was_armed)
    {
        fprintf(stderr, "[force] %s (state=%s) level=0x%02X craft=0x%02X\n", s_armed ? "pinning" : "released", st, rdram[0x130B40 ^ 3], rdram[0x130B41 ^ 3]);
        fflush(stderr);
    }

    if (!s_armed) return;

    if (level >= 0) {
        // gGameSettings currentLevel (u8), gCurrentLevel (u32)
        nav_write_u8(rdram, 0x130B40, (uint8_t)level);
        nav_write_u32(rdram, 0x130B70, (uint32_t)level);
    }

    if (craft >= 0) nav_write_craft(rdram, rdram[0x130B40 ^ 3], craft);
}

// The passcode screen's check (applyCheatCodeFromInput): CRC32 seeded 0xFAC5FAC5 over the 8 typed letters, '-' for blanks, looked up in the game's 29 hashes at 0x800A0ED0; hash i unlocks bit i.
static int passcode_bit(uint8_t* rdram, std::string code)
{

    if (code.empty() || code.size() > 8) return -1;

    code.resize(8, '-');

    uint32_t crc = 0xFAC5FAC5u;

    for (char c : code) {
        crc ^= (uint8_t)std::toupper((unsigned char)c);

        for (int k = 0; k < 8; ++k) {
            crc = (crc & 1) ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }
    }

    for (int i = 0; i < 29; ++i) {
        if (nav_word(rdram, 0x0A0ED0u + i * 4) == crc) return i;
    }

    return -1;
}

// ROGUESQ_CHEATS=<passcode>[,<passcode>...]: once the main menu is up, unlock each as typing it on the passcode screen would (bits in the cheat word gGameSettings+0x18, 0x80130B58).
static void apply_cheats(uint8_t* rdram)
{

    static const char* s_codes = recomp::dbg::env_str("ROGUESQ_CHEATS");
    static bool s_done = false;

    // A run that may reach a bonus level types their passcodes too: GAMEFLO! (all missions), WOISTHAN (Trench Run), DEADDACK (Hoth).
    constexpr uint32_t kBonusLevels = 0x18000001u;
    const bool levels = (g_target.kind == NAV_LEVEL || g_target.kind == NAV_ABORT) && (bonus_level(g_target.a) || nav_chain());

    if ((!s_codes && !levels) || s_done || !rdram || !is(rs64_state_current_id(), "menu.main")) return;

    // Codes 7-18 are one-at-a-time looks: the game clears the rest of that range when one is entered.
    constexpr uint32_t kExclusive = 0x0007FF80u;
    uint32_t word = nav_word(rdram, 0x130B58) | (levels ? kBonusLevels : 0u);
    const std::string list = s_codes ? s_codes : "";
    size_t start = 0;

    while (start < list.size()) {
        size_t end = list.find(',', start);

        if (end == std::string::npos) end = list.size();

        const std::string code = list.substr(start, end - start);
        const int bit = passcode_bit(rdram, code);

        start = end + 1;

        if (bit < 0)
        {
            fprintf(stderr, "[nav] cheats: \"%s\" is not a passcode\n", code.c_str());
            continue;
        }

        if ((kExclusive >> bit) & 1) word &= ~kExclusive;

        word |= 1u << bit;
    }

    nav_write_u32(rdram, 0x130B58, word);
    s_done = true;

    fprintf(stderr, "[nav] cheats 0x%08X set\n", word);
    fflush(stderr);
}

// ROGUESQ_SUBTITLES=1 keeps subtitles on: a new pilot starts with them off (bit 4 of the settings word at gGameSettings+0x10), and a save can turn them off.
static void apply_subtitles(uint8_t* rdram)
{

    static const bool s_on = recomp::dbg::env_on("ROGUESQ_SUBTITLES");

    if (!s_on || !rdram) return;

    const uint32_t w = nav_word(rdram, 0x130B50);

    if (w & 0x10) nav_write_u32(rdram, 0x130B50, w & ~0x10u);
}

// ROGUESQ_MENU_FIXED=<seed>: menus repeat frame for frame run to run. The seed is the RNG state (0x80003470) at the front end's start and at every backdrop pick.
static uint32_t menu_fixed()
{

    static const uint32_t s_seed = recomp::dbg::env_u32("ROGUESQ_MENU_FIXED");

    return s_seed;
}

extern "C" void rs64_nav_menu_seed(uint8_t* rdram)
{

    if (menu_fixed()) nav_write_u32(rdram, 0x3470, menu_fixed());
}

// The menu confirming an entry (menuControllerInput 0x800B51B8, A or START): starts the nav clock if it is the path's final press.
extern "C" void rs64_nav_menu_page(uint8_t* rdram)
{

    // The menu has taken the press, so let go: an A still held when AT THE MOVIES starts skips the cutscene.
    s_pulse = 0;

    if (s_final_read.exchange(false))
    {
        s_nav_clock_on = true;
        s_nav_clock = 0;
    }

    if (!menu_fixed()) return;

    // Timers that run on from boot carry over between pages: the highlight pulse (gCurrentMenuData +0x9C / +0xA0, restarted as a cursor move does) and the
    // front end's phase D_800CF074 (Elite Rogues name shimmer, PASSCODES helmet).
    nav_write_u32(rdram, 0xCE730u + 0x9C, 0);
    nav_write_u32(rdram, 0xCE730u + 0xA0, nav_word(rdram, 0x0A66F0));
    nav_write_u32(rdram, 0xCF074, 0);
}

// A menu frame's dt: 1/30 s under ROGUESQ_MENU_FIXED, so menu animation follows frames instead of wall time.
extern "C" float rs64_nav_menu_dt(float dt)
{

    return menu_fixed() ? 1.0f / 30.0f : dt;
}

extern "C" void rs64_nav_tick(uint8_t* rdram, int overlay)
{

    s_overlay = overlay;
    track_menu(rdram, overlay);
    force_tick(rdram);
    apply_cheats(rdram);
    apply_subtitles(rdram);

    if (!rdram || (g_target.kind == NAV_NONE && !menu_next_pending())) return;

    // Step timings and the watchdog count 60 Hz ticks; above 30 fps the VI clock runs at TARGET FPS times its subticks (960 Hz at 240).
    static uint32_t s_vi_phase = 0;
    const uint32_t vi_hz = rs64_vi_rate();

    s_vi_phase += 60;

    if (s_vi_phase < vi_hz) return;

    s_vi_phase -= vi_hz;

    take_menu_next();

    if (s_list_page) list_settled_page(rdram);

    if (nav_is_chicken(g_target)) s_disabled = true;
    if (s_disabled) { g_driving.store(false, std::memory_order_release); return; }

    // Do NOT drive before the first action: the boot START pulse must advance the title ->
    // menu.main first. begin_pulse() flips g_driving on once the sequence starts acting.

    const char* st = rs64_state_current_id();

    if (std::strcmp(st, s_last_state) != 0) {
        fprintf(stderr, "[nav] step=%d state=%s\n", s_step, st);
        fflush(stderr);
        s_last_state = st;
    }

    // Finish any in-flight button pulse before evaluating the next step.
    if (run_pulse()) return;

    static bool s_lobby_init = false;

    if (g_target.kind == NAV_LOBBY && !s_lobby_init) {
        s_lobby_init = true;
        s_step = kStepLobbyMain;
    }

    const auto now = std::chrono::steady_clock::now();

    // Time the game spends on its own is not a stuck step: the boot before the first menu (longer than either budget on the Android emulator), any cutscene,
    // which plays on wall time at any speed (the hangar's take-off runs 12 s after its load), a level's opening crawl, and a demo target's idle wait (about 68 s).
    if ((s_step == 0 && (is(st, "unknown") || is(st, "attribution") || is(st, "cinematic"))) || rs64_state_in_cinematic() || rs64::host::flag("crawl") || g_target.kind == NAV_DEMO) s_watchdog = 0;

    if (s_watchdog == 0) s_step_since = now;

    const uint32_t frames = s_frames.load(std::memory_order_relaxed);

    if (frames != s_frames_seen)
    {
        s_frames_seen = frames;
        ++s_watchdog;
    }

    if (s_watchdog > step_budget() && now - s_step_since > kStepWallBudget)
    {
        fprintf(stderr, "[nav] stuck step=%d state=%s -- aborting sequence\n", s_step, st);
        nav_log_menu(rdram);
        s_disabled = true;

        return;
    }

    // An id outside the game's levels, written to gCurrentLevel, crashes the level load.
    const bool to_level = g_target.kind == NAV_LEVEL || g_target.kind == NAV_ABORT;

    if (to_level && (g_target.a < 0 || g_target.a > 0x14))
    {
        fprintf(stderr, "[nav] level %d is not a level (0-20); target ignored\n", g_target.a);
        fflush(stderr);
        s_disabled = true;

        return;
    }

    switch (g_target.kind) {
        case NAV_LEVEL:    nav_level(rdram, st); break;
        case NAV_CUTSCENE: s_disabled = true; break;
        case NAV_DEMO:     nav_demo(rdram, st); break;
        case NAV_ABORT:    nav_abort(rdram, st); break;
        case NAV_LOBBY:    nav_lobby(rdram, st); break;
        case NAV_MENU:     nav_menu(rdram, st); break;
        default: s_disabled = true; break;
    }
}
