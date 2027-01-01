#include "game/achievements_block.h"
#include "game/launcher_events.h"
#include "host_api/host_api.h"
#include "main/recomp_launcher.h"
#include "recomp.h"
#include "util/debug_logs.h"
#include "main/cli.h"

#include <cstdio>
#include <cstring>
#include <librecomp/mods.hpp>
#include <string>

extern "C" {
int rs64_mod_levels_playing();
int rs64_mod_levels_debriefing();
int rs64_game_paused(void);
void rs64_menu_pass(uint8_t*, recomp_context*);
void rs64_menu_pilot_chosen(uint8_t*, recomp_context*);
void rs64_menu_frame(uint8_t*, recomp_context*);
void rs64_ls_on_mission_init(uint8_t*, recomp_context*);
float rs64_ls_frame_dt(uint8_t*, float);
void rs64_ls_frame_pads(uint8_t*, recomp_context*);
void rs64_ls_frame_hash(uint8_t*, recomp_context*);
void rs64_ls_mission_end(uint8_t*, recomp_context*);
void rs64_ls_register_recorder(void);
void rs64_ls_save_now(int crashed);
uint32_t rs64_ls_song_active(uint8_t*, uint32_t);
uint32_t rs64_ls_speech_idle(uint8_t*, uint32_t);
void rs64_pause_state_point();
void rs64_nav_hangar_frame();
}

namespace {
using CtxFn = void (*)(uint8_t*, recomp_context*);

// Handlers that just forward (rdram, ctx) take the target as the hook's user pointer.
int forward(uint32_t, uint8_t* rdram, void* ctx, void* user) {

    ((CtxFn)user)(rdram, (recomp_context*)ctx);

    return RS64_HOOK_CONTINUE;
}

int frame_dt(uint32_t, uint8_t* rdram, void* c, void*) {

    recomp_context* ctx = (recomp_context*)c;
    ctx->f20.fl = rs64_ls_frame_dt(rdram, ctx->f20.fl);

    return RS64_HOOK_CONTINUE;
}

// atst_active: 1 from the player AT-ST's first tick until the mission ends or the next one loads.
int atst_flag(uint32_t hook, uint8_t*, void*, void*) {

    rs64::host::set_flag("atst_active", hook == RS64_HOOK_ATST_TICK);

    return RS64_HOOK_CONTINUE;
}

float s_mission_clock = 0.0f;

// The mission clock (0x80130BA4) as the mission ends: the outro cutscene restarts it in real time before the debrief.
int mission_clock(uint32_t, uint8_t* rdram, void*, void*) {

    std::memcpy(&s_mission_clock, rdram + 0x130BA4, sizeof(s_mission_clock));

    return RS64_HOOK_CONTINUE;
}

// ROGUESQ_PAUSE_AT's game-state clock, ticked once per menu or mission frame on the game thread.
int pause_state(uint32_t, uint8_t*, void*, void*) {

    rs64_pause_state_point();

    return RS64_HOOK_CONTINUE;
}

int hangar_frame(uint32_t, uint8_t*, void*, void*) {

    rs64_nav_hangar_frame();

    return RS64_HOOK_CONTINUE;
}

int song_active(uint32_t, uint8_t* rdram, void* c, void*)
{

    recomp_context* ctx = (recomp_context*)c;
    ctx->r2 = (gpr)(int32_t)rs64_ls_song_active(rdram, (uint32_t)ctx->r2);

    return RS64_HOOK_CONTINUE;
}

int speech_idle(uint32_t, uint8_t* rdram, void* c, void*)
{

    recomp_context* ctx = (recomp_context*)c;
    ctx->r2 = (gpr)(int32_t)rs64_ls_speech_idle(rdram, (uint32_t)ctx->r2);

    return RS64_HOOK_CONTINUE;
}

// achievements_blocked: set from the mission start's state, god mode each frame, and the session marks.
rs64::ach::BlockInput s_ach_input;
std::string s_ach_reason;

void ach_publish()
{

    std::string reason = rs64::ach::session_reason();

    if (reason.empty()) reason = rs64::ach::block_reason(s_ach_input);

    if (reason == s_ach_reason) return;

    s_ach_reason = reason;
    rs64::host::set_flag("achievements_blocked", !reason.empty());

    if (!reason.empty()) rs64::launcher::casual(reason);

    fprintf(stderr, "[ach] %s%s\n", reason.empty() ? "counting" : "blocked: ", reason.c_str());
}

uint8_t* s_ach_rdram = nullptr;
bool s_chicken_sent = false;

// The state a mission start is judged on: passcodes, settings, mod level and the enabled mods that stop achievements counting.
rs64::ach::BlockInput ach_gather(uint8_t* rdram)
{

    rs64::ach::BlockInput in;

    in.passcodes0 = *(uint32_t*)(rdram + 0x130B58);
    in.settings_flags = *(uint32_t*)(rdram + 0x130B4C);
    in.mod_level = rs64_mod_levels_playing() != 0;

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (recomp::mods::is_mod_enabled(d.mod_id) && !rs64::ach::mod_counts(d.mod_id, recomp::mods::get_mod_filename(d.mod_id))) in.enabled_mods.push_back(d.mod_id);
    }

    return in;
}

int ach_mission_init(uint32_t, uint8_t* rdram, void*, void*)
{

    s_ach_input = ach_gather(rdram);
    ach_publish();
    s_chicken_sent = false;

    return RS64_HOOK_CONTINUE;
}

// Invincibility sets god mode inside initMission, after the mission-start hook.
int ach_mission_frame(uint32_t, uint8_t* rdram, void*, void*)
{

    s_ach_input.settings_flags = *(uint32_t*)(rdram + 0x130B4C);
    ach_publish();

    // CHICKEN (level 20): the mission kill count (missionStats 0x80130B78 +0xC, u16) reaching 10, once a mission.
    const uint32_t level = *(uint32_t*)(rdram + 0x130B70);
    const int kills = *(uint16_t*)(rdram + (0x130B84u ^ 2));

    if (!s_chicken_sent && level == (uint32_t)rs64::rl::kChickenLevel && kills >= rs64::rl::kChickenKills)
    {
        s_chicken_sent = true;
        rs64::launcher::event(rs64::rl::kChickenEvent, false);
    }

    return RS64_HOOK_CONTINUE;
}

// Menus too, so a session mark (an MCP write) shows before the next mission.
int ach_menu_frame(uint32_t, uint8_t*, void*, void*)
{

    ach_publish();

    return RS64_HOOK_CONTINUE;
}

// game_paused: the in-mission pause menu is up, and launcher_quiet: RecompLauncher shows its own toasts (mods dispatch after the built-ins, so both are current for their frame hooks).
int paused_flag(uint32_t, uint8_t* rdram, void*, void*)
{

    s_ach_rdram = rdram;
    rs64::host::set_flag("game_paused", rs64_game_paused());
    rs64::launcher::frame_tick();
    rs64::host::set_flag("launcher_quiet", rs64::launcher::quiet());

    return RS64_HOOK_CONTINUE;
}

// A pilot chosen is a save loaded, for RecompLauncher's burst check.
int pilot_save_loaded(uint32_t, uint8_t*, void*, void*)
{

    rs64::launcher::save_loaded();

    return RS64_HOOK_CONTINUE;
}

const char* ach_reason_text(void*)
{
    return s_ach_reason.c_str();
}
}

extern "C" void rs64_register_builtin_hooks()
{

    rs64::launcher::start();

    using rs64::host::add_hook;
    add_hook(RS64_HOOK_MENU_INPUT, forward, (void*)rs64_menu_pass);
    add_hook(RS64_HOOK_MENU_PILOT_CHOSEN, forward, (void*)rs64_menu_pilot_chosen);
    add_hook(RS64_HOOK_MENU_FRAME, forward, (void*)rs64_menu_frame);
    add_hook(RS64_HOOK_MISSION_INIT, forward, (void*)rs64_ls_on_mission_init);
    add_hook(RS64_HOOK_MISSION_FRAME_DT, frame_dt, nullptr);
    add_hook(RS64_HOOK_MISSION_FRAME_PADS, forward, (void*)rs64_ls_frame_pads);
    add_hook(RS64_HOOK_MENU_FRAME, pause_state, nullptr);
    add_hook(RS64_HOOK_MISSION_FRAME_PADS, pause_state, nullptr);
    add_hook(RS64_HOOK_SONG_ACTIVE, song_active, nullptr);
    add_hook(RS64_HOOK_SPEECH_RESPONSE_1, speech_idle, nullptr);
    add_hook(RS64_HOOK_SPEECH_RESPONSE_2, speech_idle, nullptr);
    add_hook(RS64_HOOK_CRAFT_SELECT_TICK, hangar_frame, nullptr);
    add_hook(RS64_HOOK_ATST_TICK, atst_flag, nullptr);
    add_hook(RS64_HOOK_MISSION_INIT, atst_flag, nullptr);
    add_hook(RS64_HOOK_MISSION_END, atst_flag, nullptr);
    add_hook(RS64_HOOK_MISSION_END, mission_clock, nullptr);

    if (recomp::dbg::env_str("ROGUESQ_LS_REPLAY")) rs64::ach::mark_session("replay");
    if (recomp::dbg::env_str("ROGUESQ_BOOT_TARGET")) rs64::ach::mark_session("boot target");
    if (recomp::dbg::env_str("ROGUESQ_CHEATS")) rs64::ach::mark_session("debug cheats");

    add_hook(RS64_HOOK_MISSION_INIT, ach_mission_init, nullptr);
    add_hook(RS64_HOOK_MISSION_FRAME_DT, ach_mission_frame, nullptr);
    add_hook(RS64_HOOK_MENU_FRAME, ach_menu_frame, nullptr);
    add_hook(RS64_HOOK_FRAME, paused_flag, nullptr);
    add_hook(RS64_HOOK_MENU_PILOT_CHOSEN, pilot_save_loaded, nullptr);
    rs64::host::add_text_source("achievements_block_reason", ach_reason_text, nullptr);

    rs64::host::add_text_source("save_log_status", [](void*) { return rs64::cli::save_log_status(); }, nullptr);

    rs64_ls_register_recorder();

    ach_publish();
}

// After the mods, so the frame hash sees what their frame-pads handlers wrote, and a co-op recording holds what the mod sent as the mission ended.
extern "C" void rs64_register_builtin_late_hooks()
{
    rs64::host::add_hook(RS64_HOOK_MISSION_FRAME_PADS, forward, (void*)rs64_ls_frame_hash);
    rs64::host::add_hook(RS64_HOOK_MISSION_END, forward, (void*)rs64_ls_mission_end);
    rs64::host::add_quit_handler([](void*) { rs64_ls_save_now(0); }, nullptr);
}

// Why a mission started now would not count ("" = it would), for the MCP achievements tool on any screen.
std::string rs64_ach_reason_now()
{

    std::string reason = rs64::ach::session_reason();

    if (reason.empty() && s_ach_rdram) reason = rs64::ach::block_reason(ach_gather(s_ach_rdram));

    return reason;
}

namespace {
uint32_t s_debrief_level = 0xFFFFFFFFu;
}

// postLevelStatScreen entry: the debrief's level (a1).
extern "C" void rs64_rl_debrief_level(uint32_t level)
{
    s_debrief_level = level;
}

// The medal block ran (a finished mission): completion, gold, craft and time events, and the speedrun board. Mod levels send nothing.
extern "C" void rs64_rl_medal(uint8_t* rdram, int medal)
{

    if (rs64_mod_levels_debriefing())
    {
        return;
    }

    const int level = (int)s_debrief_level;
    const uint32_t seconds = *(uint32_t*)(rdram + 0x130B78);
    const int craft = rdram[0x130B41 ^ 3];

    for (const rs64::rl::Event& e : rs64::rl::mission_events(level, medal, seconds, craft))
    {
        rs64::launcher::event(e.name, e.earlier);
    }

    if (const auto b = rs64::rl::mission_board(level, s_mission_clock)) rs64::launcher::board(b->id, b->value);
}

// The rank from the medals (v0), against the save's rank before this debrief (0x80130B11).
extern "C" void rs64_rl_rank(uint8_t* rdram, int rank_after)
{

    if (rs64_mod_levels_debriefing())
    {
        return;
    }

    for (const rs64::rl::Event& e : rs64::rl::rank_events(rdram[0x130B11 ^ 3], rank_after))
    {
        rs64::launcher::event(e.name, e.earlier);
    }
}
