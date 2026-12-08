#include "game/achievements_block.h"
#include "check.h"
#include <string>

using namespace rs64::ach;

int main()
{

    const BlockInput clean{ 0, 0, { "display-settings", "multiplayer_native", "retroachievements" }, false, false };

    // allowed_clean
    CHECK(block_reason(clean).empty());

    // igiveup
    BlockInput in = clean;
    in.passcodes0 = 0x400000;
    CHECK(block_reason(in) == "cheat IGIVEUP");

    // toughguy
    in = clean;
    in.passcodes0 = 0x1000000;
    CHECK(block_reason(in) == "cheat TOUGHGUY");

    // tiedup_allowed: other passcode bits (TIEDUP, CHICKEN, GAMEFLO!) don't block
    in = clean;
    in.passcodes0 = 0x1u | 0x10u | 0x200000u;
    CHECK(block_reason(in).empty());

    // god_mode
    in = clean;
    in.settings_flags = 0x00800000;
    CHECK(block_reason(in) == "god mode");

    // other settings bits don't block
    in.settings_flags = 0x00000004;
    CHECK(block_reason(in).empty());

    // unknown_mod
    in = clean;
    in.enabled_mods.push_back("invincibility");
    CHECK(block_reason(in) == "mod invincibility");

    // every whitelisted id passes
    for (const char* id : { "display-settings", "controls-menu", "gyro-toggle", "quit-prompt", "touch-layout", "discord-status", "lang-ja", "exhaust-color", "larger_object_pool", "atst_crosshair", "long_tow_cable", "multiplayer_native", "steam-relay", "retroachievements" })
    {
        CHECK(mod_allowed(id));
    }

    CHECK(!mod_allowed("extended_laser_range"));
    CHECK(!mod_allowed(""));

    // mod_level
    in = clean;
    in.mod_level = true;
    CHECK(block_reason(in) == "mod level");

    // coop
    in = clean;
    in.coop = true;
    CHECK(block_reason(in) == "co-op");

    // cleared_next_mission: the reason is per input, a clean mission after a blocked one is allowed
    in = clean;
    in.passcodes0 = 0x400000;
    CHECK(!block_reason(in).empty());
    CHECK(block_reason(clean).empty());

    // light_only: a mod of light presets only counts, anything that adds content does not
    CHECK(light_only({ "mod.json", "roguesq_lights.json" }));
    CHECK(light_only({ "mod.json", "roguesq_lights.json", "thumb.png", "CREDITS.txt", "LICENSE.txt" }));
    CHECK(!light_only({ "mod.json" }));
    CHECK(!light_only({ "mod.json", "roguesq_lights.json", "ships.json" }));
    CHECK(!light_only({ "mod.json", "roguesq_lights.json", "levels.json" }));
    CHECK(!light_only({ "mod.json", "roguesq_lights.json", "assets/" }));
    CHECK(!light_only({ "mod.json", "roguesq_lights.json", "lights.dll" }));
    CHECK(!light_only({}));

    // session marks stick and keep the first reason
    CHECK(session_reason().empty());
    mark_session("replay");
    mark_session("memory write");
    CHECK(session_reason() == "replay");

    std::printf("achievements_block_test: ok\n");

    return 0;
}
