// Mod level content: mid-mission camera shots, mod levels and their crawls, medals, objectives, music and level rules.

#include "game/mod_content/asset_overrides.h"
#include "game/sound_test.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <atomic>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <array>
#include <vector>


#include "librecomp/game.hpp"
#include "librecomp/mods.hpp"
#include "recomp.h"
#include "librecomp/addresses.hpp"
#include "rs64_toml_hooks.h"
#include "util/debug_logs.h"
#include "main/cli.h"
#include "game/game_state.h"
#include "game/hook_helpers.h"
#include "game/upstream_compat.h"
#include "game/nav_sequencer.h"
#include "game/mod_content/camera_shots.h"
#include "game/mod_content/mod_levels.h"
#include "game/mod_content/level_rules.h"
#include "game/mod_content/stock_rules.h"
#include "game/mod_content/level_environment.h"
#include "lockstep/lockstep_core.h"
#include "rs64/camera_shots.h"
#include "host_api/host_api.h"
#include <deque>
#include "util/mips_call.h"
#include "util/rdram_words.h"
#include "util/host_ram_map.h"
#include "util/settings_file.h"
#include "hle/rt64_rs64_host.h"

using recomp::dbg::env_str;
using recomp::dbg::env_on;
using recomp::dbg::env_int;
using namespace rs64::mips;

// ---- Mid-mission camera shots: mods link a level trigger to an in-level camera item in camera_shots.txt ----
namespace {
std::vector<rs64shots::Link> s_shot_links;
std::vector<rs64shots::Swap> s_shot_swaps;
rs64shots::Queue s_shot_queue;
uint32_t s_shot_frame = 0;

// Shots queued through the camera.shots service (another player's, in co-op); they never call the listener back.
std::deque<rs64shots::Shot> s_remote_shots;

// A level links a handful of shots; the other player cannot queue without limit.
constexpr size_t kMaxRemoteShots = 64;
rs64_shot_fn s_shot_listener = nullptr;
void* s_shot_listener_user = nullptr;

// Host RAM for the camera name the game's shot starter reads (above the manifest copies).
constexpr uint32_t kShotName = RS64_HR_SHOT_NAME;
constexpr uint32_t kShotSwap = RS64_HR_SHOT_SWAP;
}

extern "C" const char* rs64_mod_levels_current_folder();

extern "C" void rs64_camera_shots_init() {

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (!recomp::mods::is_mod_enabled(d.mod_id)) continue;

        std::ifstream in(recomp::mods::get_mod_filename(d.mod_id) / "camera_shots.txt", std::ios::binary);

        if (!in) continue;

        const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
        const size_t before = s_shot_links.size();

        const size_t swaps_before = s_shot_swaps.size();

        rs64shots::addSwaps(s_shot_swaps, text);

        for (const auto& old : rs64shots::addLinks(s_shot_links, text))
        {
            fprintf(stderr, "[shots] %s: overrides the earlier link %s %s -> %s\n", d.mod_id.c_str(), old.level.c_str(), old.trigger.c_str(), old.camera.c_str());
        }

        fprintf(stderr, "[shots] %s: camera_shots.txt read (%zu links in all, %zu new, %zu cutscene replacements)\n", d.mod_id.c_str(), s_shot_links.size(), s_shot_links.size() - before, s_shot_swaps.size() - swaps_before);
    }
}

extern "C" void rs64_camera_shots_mission_start(uint8_t* rdram)
{

    s_remote_shots.clear();

    if (s_shot_links.empty() && s_shot_swaps.empty()) return;

    static const char* digits = "0123456789abcdefghijklmnopqrstuvwxyz";
    const uint32_t level = rw(rdram, 0x80130B70u);
    std::string id;

    for (uint32_t v = level; ; v /= 36) {
        id.insert(id.begin(), digits[v % 36]);

        if (v < 36) break;
    }

    // A mod level (playing as its template) has its own links, under its folder name.
    const char* mod_folder = rs64_mod_levels_current_folder();
    s_shot_queue.reset(mod_folder ? std::string(mod_folder) : "lv_" + id);
    s_shot_frame = 0;
}

extern "C" void rs64_camera_shots_trigger(uint8_t* rdram, uint32_t item, uint32_t phase)
{

    if (s_shot_links.empty() || phase != 1 || (item & 0xFF800000u) != 0x80000000u) return;

    // Like the function itself, only subtypes 0x18 / 0x19 are trigger items. Loading turns the file's name offset (+0x0C) into a pointer.
    const uint32_t sub = rw(rdram, item) >> 16, name = rw(rdram, item + 0x0C);

    if ((sub != 0x18 && sub != 0x19) || (name & 0xFF800000u) != 0x80000000u) return;

    const std::string trigger = rstr(rdram, name, 255);

    // Co-op: the multiplayer mod raises mp_trigger_for_peer while the host applies the other player's trigger.
    const bool for_peer = rs64::host::flag("mp_trigger_for_peer") != 0;

    if (s_shot_queue.fired(s_shot_links, trigger, for_peer)) fprintf(stderr, "[shots] %s: %s fired%s (mission frame %u)\n", s_shot_queue.level().c_str(), trigger.c_str(), for_peer ? " by the other player" : "", s_shot_frame);
}

// The DAT item named name (getLevelDatItemByName 0x80047B48, the name written to kShotName), or 0.
static uint32_t level_object(uint8_t* rdram, recomp_context* ctx, const std::string& name)
{

    const std::string n = name.substr(0, 255);

    wstr(rdram, kShotName, n);

    const uint32_t item = rs64::mips::mips_call(rdram, ctx, 0x80047B48u, { kShotName }).v0;

    return (item & 0xFF800000u) == 0x80000000u ? item : 0;
}

// Destroys the level object named name as a lethal hit would; tag starts each log line. False when there is none or it is already gone.
static bool destroy_level_object(uint8_t* rdram, recomp_context* ctx, const std::string& name, const std::string& tag)
{

    const uint32_t item = level_object(rdram, ctx, name);

    if (!item)
    {
        fprintf(stderr, "%s: no object %s; skipped\n", tag.c_str(), name.c_str());
        return false;
    }

    const uint32_t slot = rw(rdram, item + 4) & 0xFFFFu, table = rw(rdram, 0x80130BB0u);
    const int32_t health = (int32_t)rw(rdram, item + 0x6C + (rw(rdram, 0x80137CE4u) & 3u) * 4);

    // The slot's NPC context (table + slot * 8) must name the same slot back (+0x16), as the co-op damage sync checks.
    const uint32_t npc = slot < 0x800u && table >= 0x80000000u && table < 0x80800000u ? rw(rdram, table + slot * 8) : 0;
    const bool consistent = npc >= 0x80000000u && npc < 0x807FFFC0u && (rw(rdram, npc + 0x14) & 0xFFFFu) == slot;
    const auto kind = rs64shots::destroyKind(health, slot, consistent, (rw(rdram, item + 0x4C) & 0x80000000u) != 0);

    if (kind == rs64shots::Destroy::Skip)
    {
        fprintf(stderr, "%s: %s is already destroyed or mid-teardown; skipped\n", tag.c_str(), name.c_str());
        return false;
    }

    if (kind == rs64shots::Destroy::CutHealth)
    {
        // Not loaded (far from the player): dealDamagetoDatItem only cuts its stored health, so it streams in as rubble.
        rs64::mips::mips_call(rdram, ctx, 0x800C7390u, { kShotName, (uint32_t)health });

        fprintf(stderr, "%s: %s is not loaded; health cut, no explosion\n", tag.c_str(), name.c_str());
        return true;
    }

    // dealDamagetoDatItem's lethal HIT (action 5, weapon 7, damage -1) through the unit's own handler, without its follow-up
    // lookup, which reads the freed slot after the kill. The name scratch holds the message.
    const uint32_t msg[3] = { 0xFFFFFFFFu, (7u << 16) | 0xFFFFu, 0u };

    for (int i = 0; i < 3; i++) *(uint32_t*)(rdram + kShotName + i * 4 - 0x80000000u) = msg[i];

    rs64::mips::mips_call(rdram, ctx, 0x8003E8DCu, { slot, 5u, kShotName });

    fprintf(stderr, "%s: destroyed %s\n", tag.c_str(), name.c_str());

    return true;
}

extern "C" void rs64_camera_shots_frame(uint8_t* rdram, recomp_context* ctx)
{

    if (s_shot_links.empty() && s_remote_shots.empty()) return;

    s_shot_frame++;
    const bool busy = rs64shots::busy(rw(rdram, 0x8010C9E0u), rw(rdram, 0x8010CA1Cu));
    auto shot = s_shot_queue.take(busy);

    const auto put_name = [&](const std::string& name) {

        wstr(rdram, kShotName, name.substr(0, 255));

        return rs64::mips::mips_call(rdram, ctx, 0x80047B48u, { kShotName }).v0;
    };

    if (shot && !shot->destroy.empty()) {
        for (const auto& obj : shot->destroy) destroy_level_object(rdram, ctx, obj, "[shots] " + s_shot_queue.level());

        return;
    }

    const bool local = shot.has_value();

    if (local && !rs64shots::playsHere(*shot))
    {
        // Personal, set off by the other player: theirs only.
        fprintf(stderr, "[shots] %s: %s handed to the other player\n", s_shot_queue.level().c_str(), shot->camera.c_str());

        if (s_shot_listener) s_shot_listener(shot->camera.c_str(), shot->trigger.c_str(), s_shot_listener_user);

        return;
    }

    if (!shot && !busy && !s_remote_shots.empty()) {
        shot = std::move(s_remote_shots.front());
        s_remote_shots.pop_front();
    }

    if (!shot) return;

    const std::string name = shot->camera.substr(0, 255);
    const uint32_t item = put_name(name);

    if ((item & 0xFF800000u) != 0x80000000u || !rs64shots::isCameraItem(rw(rdram, item)))
    {
        fprintf(stderr, "[shots] %s: no camera %s; dropped\n", s_shot_queue.level().c_str(), name.c_str());

        return;
    }

    rs64::mips::mips_call(rdram, ctx, 0x800C7884u, { kShotName });

    fprintf(stderr, "[shots] %s: playing %s (mission frame %u)%s\n", s_shot_queue.level().c_str(), name.c_str(), s_shot_frame, local ? "" : " for the other player");

    if (local && rs64shots::tellsPeer(*shot) && s_shot_listener) s_shot_listener(name.c_str(), shot->trigger.c_str(), s_shot_listener_user);
}

// The mission script's own cut (setHudFlagBit40AndStoreArg 0x800C7884, camera name at a0): a mod's replace line plays another camera,
// or none (1: skip the call). The host's own cuts pass names in host RAM and stay as they are.
extern "C" int rs64_camera_shots_script_cut(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t name = (uint32_t)ctx->r4;

    if (s_shot_swaps.empty() || name < 0x80000000u || name >= RS64_HR_START) return 0;

    const std::string from = rstr(rdram, name, 255);
    const auto to = rs64shots::swapFor(s_shot_swaps, s_shot_queue.level(), from);

    if (!to) return 0;

    if (to->empty())
    {
        fprintf(stderr, "[shots] %s: the mission's %s replaced by nothing\n", s_shot_queue.level().c_str(), from.c_str());
        return 1;
    }

    const uint32_t item = level_object(rdram, ctx, *to);

    if (!item || !rs64shots::isCameraItem(rw(rdram, item)))
    {
        fprintf(stderr, "[shots] %s: no camera %s to replace %s; the mission's plays\n", s_shot_queue.level().c_str(), to->c_str(), from.c_str());
        return 0;
    }

    wstr(rdram, kShotSwap, to->substr(0, 255));
    ctx->r4 = (int32_t)kShotSwap;

    fprintf(stderr, "[shots] %s: playing %s in place of the mission's %s\n", s_shot_queue.level().c_str(), to->c_str(), from.c_str());

    return 0;
}

// ---- Mod levels: levels.json entries shown in SELECT LEVEL after the stock ones, played as their template level ----
namespace {
std::vector<rs64levels::ModLevel> s_mod_levels;
rs64levels::Entries s_level_entries;
bool s_level_select_open = false;

// The mod level being played (index into s_mod_levels), -1 for a stock level.
int s_current_mod_level = -1;

// Manifest paths the enabled mods ship under assets/ (files, .from and .bps), so a lookup is redirected only to a file that exists.
std::set<std::string> s_mod_level_files;

}

// Every enabled mod's asset names (the files under assets/, .from / .bps stripped).
const std::set<std::string>& rs64_mod_files() {
    return s_mod_level_files;
}

// The mod level being played's own copy of a template file (its _TEX, _PAINT or a file in its folder), else the path itself.
std::string rs64_mod_level_file(const std::string& path)
{

    if (s_current_mod_level < 0) return path;

    const std::string mod = rs64levels::remapPath(path, s_mod_levels[s_current_mod_level], s_mod_level_files);

    return mod.empty() ? path : mod;
}

namespace {

// Host RAM for a redirected asset name (after the mid-mission shot name).
constexpr uint32_t kLookupName = RS64_HR_LOOKUP_NAME;

// The SELECT LEVEL cursor (menu overlay, u8 at 0x800CDAC1).
const rs64levels::ModLevel* entry_at_cursor(uint8_t* rdram)
{

    if (!s_level_select_open) return nullptr;

    const int i = rb(rdram, 0x800CDAC1u) - s_level_entries.base;

    return i >= 0 && i < s_level_entries.count ? &s_mod_levels[i] : nullptr;
}

// ROGUESQ_MOD_LEVEL=<id>: that mod level plays whenever its template does (replays and BOOT_TARGET runs); -1 without it.
int forced_mod_level()
{

    static const char* forced = recomp::dbg::env_str("ROGUESQ_MOD_LEVEL");

    for (size_t k = 0; forced && k < s_mod_levels.size(); k++) {
        if (s_mod_levels[k].id == forced) return (int)k;
    }

    return -1;
}
uint32_t level_str(uint8_t* rdram, const std::string& s)
{

    static std::unordered_map<std::string, uint32_t> cache;

    if (auto it = cache.find(s); it != cache.end()) return it->second;

    auto* p = (uint8_t*)recomp::alloc(rdram, s.size() + 1);

    if (!p) return 0;

    const uint32_t off = (uint32_t)(p - rdram);

    wstr(rdram, off + 0x80000000u, s);

    return cache[s] = off + 0x80000000u;
}
}

extern "C" void rs64_rules_init();
extern "C" void rs64_crawls_init();
extern "C" void rs64_pause_point(const char* clock, uint32_t frame);

extern "C" void rs64_mod_levels_init() {

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (!recomp::mods::is_mod_enabled(d.mod_id)) continue;

        // Every enabled mod's files count, so a crawl-only mod's own files are found too.
        std::ifstream in(recomp::mods::get_mod_filename(d.mod_id) / "levels.json", std::ios::binary);
        std::vector<std::string> errors;

        if (in)
        {
            for (auto& l : rs64levels::parseModLevels(d.mod_id, std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>()), errors))
            {
                fprintf(stderr, "[levels] %s: %s (\"%s\", plays as level %d, folder %s)\n", d.mod_id.c_str(), l.id.c_str(), l.title.c_str(), l.tmpl, l.folder.c_str());
                s_mod_levels.push_back(std::move(l));
            }
        }

        for (const auto& e : errors) fprintf(stderr, "[levels] %s\n", e.c_str());

        std::error_code ec;
        const auto assets = recomp::mods::get_mod_filename(d.mod_id) / "assets";

        for (auto it = std::filesystem::recursive_directory_iterator(assets, ec); !ec && it != std::filesystem::recursive_directory_iterator(); it.increment(ec))
        {
            if (!it->is_regular_file()) continue;

            std::string p = std::filesystem::relative(it->path(), assets, ec).generic_string();

            if (p == rs64::assets::kFromMap) continue;

            bool built = false;

            for (const char* ext : { ".from", ".bps" })
            {
                if (p.size() > strlen(ext) && p.compare(p.size() - strlen(ext), strlen(ext), ext) == 0)
                {
                    p.resize(p.size() - strlen(ext));
                    built = true;
                }
            }

            // A patch that did not apply leaves no file, and a level sent to it reads nothing and crashes: it keeps its template's file instead.
            if (built && !rs64::assets::find(p)) continue;

            s_mod_level_files.insert(p);
        }

        for (const auto& [key, src] : rs64::assets::read_from_map(assets))
        {
            if (rs64::assets::find(key)) s_mod_level_files.insert(key);
        }
    }

    rs64_rules_init();
    rs64_crawls_init();

    int named = -1;
    const char* env_boot = recomp::dbg::env_str("ROGUESQ_BOOT_TARGET");
    const std::string boot = env_boot ? env_boot : "";
    const std::string tmpl_target = rs64levels::bootTargetFor(boot, s_mod_levels, named);

    // --boot-target=level:<mod level id>: the nav drives to its template, and the mod level plays in its place.
    if (!tmpl_target.empty())
    {
        rs64::cli::set_env("ROGUESQ_BOOT_TARGET", tmpl_target.c_str());
        rs64::cli::set_env("ROGUESQ_MOD_LEVEL", s_mod_levels[named].id.c_str());

        // The render context may have read the mod level's name as the target already.
        rs64_nav_set_target(tmpl_target.c_str());

        fprintf(stderr, "[levels] boot target %s -> %s\n", boot.c_str(), tmpl_target.c_str());
    }

    s_current_mod_level = forced_mod_level();
}

// The AT-ST level has no SELECT LEVEL picture, craft table row (dDefaultCraftForLevel has 19, so its hangar crashes) or crawl, so the
// menus run a walker level as Mos Eisley, and the CHICKEN bit starts the AT-ST mission once the front end returns (mainGameLoop 0x8003E250).
static int menu_level(const rs64levels::ModLevel& l) {
    return l.tmpl == rs64levels::kAtStLevel ? 0 : l.tmpl;
}

constexpr uint32_t kCheatFlags = 0x80130B58u;
constexpr uint32_t kChickenBit = 0x02000000u;

// Whether a walker pick set the CHICKEN bit, so backing out of it clears only that bit and never a typed passcode's.
static bool s_walker_bit = false;

static void set_walker_start(uint8_t* rdram, bool on)
{

    if (on) ww(rdram, kCheatFlags, rw(rdram, kCheatFlags) | kChickenBit);
    else if (s_walker_bit) ww(rdram, kCheatFlags, rw(rdram, kCheatFlags) & ~kChickenBit);

    s_walker_bit = on;
}

// SELECT LEVEL opens (a2 = highest stock entry shown): mod levels take the next entries.
extern "C" void rs64_mod_levels_select_open(uint8_t* rdram, recomp_context* ctx)
{

    set_walker_start(rdram, false);

    if (s_mod_levels.empty()) return;

    s_level_entries = rs64levels::layout((int)ctx->r6, s_mod_levels.size());

    if (s_level_entries.count < (int)s_mod_levels.size()) fprintf(stderr, "[levels] %zu mod levels do not fit SELECT LEVEL; %d shown\n", s_mod_levels.size(), s_level_entries.count);

    ctx->r6 = s_level_entries.base + s_level_entries.count - 1;
    s_level_select_open = true;

    fprintf(stderr, "[levels] SELECT LEVEL: mod levels at entries %d-%d, cursor %d\n", s_level_entries.base, (int)(uint32_t)ctx->r6, (int)(uint32_t)ctx->r7);
}

// Confirmed (s0 = entry): a mod entry plays as its template; a stock one clears the mod level.
extern "C" void rs64_mod_levels_select_confirm(uint8_t* rdram, recomp_context* ctx)
{

    s_current_mod_level = forced_mod_level();
    set_walker_start(rdram, false);

    if (!s_level_select_open) return;

    const int i = (int)ctx->r16 - s_level_entries.base;

    if (i < 0 || i >= s_level_entries.count) return;

    s_current_mod_level = i;
    ctx->r16 = menu_level(s_mod_levels[i]);
    set_walker_start(rdram, s_mod_levels[i].tmpl == rs64levels::kAtStLevel);

    fprintf(stderr, "[levels] playing %s (as level %d)\n", s_mod_levels[i].id.c_str(), s_mod_levels[i].tmpl);
}

extern "C" void rs64_mod_levels_select_close() {
    s_level_select_open = false;
}

// SELECT LEVEL text for the entry under the cursor: v0 = its title (desc 0) or description (desc 1).
extern "C" void rs64_mod_levels_text(uint8_t* rdram, recomp_context* ctx, int desc)
{

    const auto* l = entry_at_cursor(rdram);

    if (!l) return;

    const std::string& s = desc ? l->description : l->title;

    if (const uint32_t p = level_str(rdram, s.empty() ? " " : rs64levels::menuText(s))) ctx->r2 = (gpr)(int32_t)p;
}

// The preview's sprintf of "level%d" (a1) with a2 = the level: a mod entry shows its own picture if it ships one, else its template's.
// a1_delay: what the call's delay slot still adds to a1 after this hook.
extern "C" void rs64_mod_levels_preview(uint8_t* rdram, recomp_context* ctx, int a1_delay)
{

    if (!s_level_select_open) return;

    const int i = (int)(uint32_t)ctx->r6 - s_level_entries.base;

    if (i < 0 || i >= s_level_entries.count) return;

    const auto& l = s_mod_levels[i];

    if (rs64::assets::find("level/" + l.folder + "/preview"))
    {
        if (const uint32_t p = level_str(rdram, rs64levels::previewName(l.folder)))
        {
            ctx->r5 = (gpr)(int32_t)(p - a1_delay);

            return;
        }
    }

    ctx->r6 = (gpr)menu_level(l);
}

// The mod level a craft query's level means (a SELECT LEVEL mod entry, or the template id while one plays), with a mod entry's index
// turned into its template's; null for a stock level.
static const rs64levels::ModLevel* craft_level(uint32_t* level)
{

    const int i = (int)*level - s_level_entries.base;

    if (s_level_select_open && i >= 0 && i < s_level_entries.count)
    {
        *level = (uint32_t)menu_level(s_mod_levels[i]);

        return &s_mod_levels[i];
    }

    if (s_current_mod_level >= 0 && (int)*level == menu_level(s_mod_levels[s_current_mod_level])) return &s_mod_levels[s_current_mod_level];

    return nullptr;
}

// Available craft for level: a mod level's approved craft mask, else -1.
extern "C" int rs64_mod_levels_craft(uint32_t* level) {

    const rs64levels::ModLevel* l = craft_level(level);

    // A walker level offers no craft: the player is the AT-ST.
    if (l && l->tmpl == rs64levels::kAtStLevel) return 0;

    return l ? l->craftMask : -1;
}

// The craft the hangar starts on for level: the first craft a mod level lists, else -1 (the template's default).
extern "C" int rs64_mod_levels_first_craft(uint32_t level) {

    const rs64levels::ModLevel* l = craft_level(&level);

    return l && l->tmpl != rs64levels::kAtStLevel ? l->firstCraft : -1;
}

// A mod level's own briefing recording (a MORT stream at assets/level/<folder>/brief) plays through its template's briefing voice id:
// s_brief_index is that voice's speech index while the recording waits to start, s_brief_rom the stream's cart offset.
static int32_t s_brief_index = -1;
static uint32_t s_brief_rom = 0;
static bool s_brief_now = false;

// The next start of sound id `carrier` plays the MORT stream at cart offset `rom` instead (also a new ship's craft line).
extern "C" void rs64_mod_levels_stream_for(uint8_t* rdram, uint32_t carrier, uint32_t rom)
{

    s_brief_index = (int16_t)MEM_H(0, (gpr)(int32_t)(0x8009FFE0u + carrier * 2u));
    s_brief_rom = rom;
}

// SELECT LEVEL briefing voice (v0): a mod entry's recording or chosen stock line, or 0xFFFF (an empty line list) for none.
extern "C" void rs64_mod_levels_voice(uint8_t* rdram, recomp_context* ctx)
{

    s_brief_index = -1;
    const auto* l = entry_at_cursor(rdram);

    if (!l) return;

    ctx->r2 = l->voice >= 0 ? (uint32_t)l->voice : 0xFFFFu;
    const auto* brief = rs64::assets::find("level/" + l->folder + "/brief");

    if (!brief) return;

    const uint32_t carrier = 0x279u + (uint32_t)menu_level(*l);
    ctx->r2 = carrier;
    rs64_mod_levels_stream_for(rdram, carrier, brief->rom_off);
}

// allocAndConfigureNewVoice 0x8009B114 (s3 = speech index, s2 = rate or 0 for the table's): the recording is 8 kHz.
extern "C" void rs64_mod_levels_brief_rate(recomp_context* ctx)
{

    s_brief_now = s_brief_index >= 0 && (int32_t)ctx->r19 == s_brief_index;

    if (s_brief_now) ctx->r18 = 8000;
}

// allocAndConfigureNewVoice 0x8009B1F4: a1 = the stream's table offset; the call's delay slot adds the speech base, so the recording's
// cart offset goes in relative to that base.
extern "C" void rs64_mod_levels_brief_stream(uint8_t* rdram, recomp_context* ctx) {

    if (!s_brief_now) return;

    s_brief_now = false;
    s_brief_index = -1;
    const uint32_t base = (uint32_t)MEM_W(0, (gpr)(int32_t)0x80154684u);
    ctx->r5 = (gpr)(int32_t)(s_brief_rom - (base & 0x0FFFFFFFu));

    fprintf(stderr, "[voice] own recording plays from cart 0x%X\n", s_brief_rom);
}

// The SELECT LEVEL entry of the mod level a boot target names (ROGUESQ_MOD_LEVEL), while SELECT LEVEL is open; -1 otherwise. The nav
// picks it there so the run goes through the same confirm as a player's pick (briefing, medals).
extern "C" int rs64_mod_levels_boot_entry()
{

    const int i = forced_mod_level();

    return s_level_select_open && i >= 0 && i < s_level_entries.count ? s_level_entries.base + i : -1;
}

extern "C" int rs64_mod_levels_boot_named() {
    return forced_mod_level() >= 0;
}

// Back in the menus (menuOverlayInit state; 3 = a mission's debrief, after which a death replays the level): no mod level is being
// played until SELECT LEVEL confirms one.
extern "C" void rs64_mod_levels_menu(int state) {

    // Back in the front end, mainGameLoop has used the CHICKEN bit a walker pick set.
    s_walker_bit = false;

    if (state != 3) s_current_mod_level = forced_mod_level();
}

extern "C" int rs64_mod_levels_playing() {
    return s_current_mod_level >= 0;
}

// The playing mod level as "mod/id" and its own medal_info records (none when it keeps the template's); empty when no mod level plays.
std::string rs64_mod_levels_medals(std::vector<uint8_t>* records)
{

    if (s_current_mod_level < 0) return {};

    const auto& l = s_mod_levels[s_current_mod_level];

    if (l.hasMedals) *records = rs64levels::medalRecords(l);

    return l.mod + "/" + l.id;
}

// What `tier` (1 bronze, 2 silver, 3 gold) asks for on the level being played, as compareStatstoMedalInfo reads it: seconds, kills, accuracy, friendlies, bonus. False for a level without medals.
// medal_info holds three records per level: f32 minutes, then u16 kills, accuracy, friendlies, bonus. A mod level's own records keep the template's bonus (its secret pickups).
bool rs64_medal_goal(uint32_t level, int tier, uint32_t out[5])
{

    constexpr uint32_t kRecord = 0xC;
    static const std::vector<uint8_t> table = rs64::assets::rom_asset("medal_info");
    const uint32_t at = (uint32_t)(tier - 1) * kRecord;
    const uint32_t stock_at = level * 3u * kRecord + at;
    const bool stock = level <= (uint32_t)rs64levels::kLastStockLevel && stock_at + kRecord <= table.size();
    std::vector<uint8_t> mod;

    rs64_mod_levels_medals(&mod);

    if (!stock && mod.empty()) return false;

    const uint8_t* r = mod.empty() ? &table[stock_at] : &mod[at];
    const uint32_t bits = (uint32_t)r[0] << 24 | (uint32_t)r[1] << 16 | (uint32_t)r[2] << 8 | r[3];
    float minutes = 0.0f;

    memcpy(&minutes, &bits, 4);

    out[0] = (uint32_t)(minutes * 60.0f);
    out[1] = (uint32_t)(r[4] << 8 | r[5]);
    out[2] = r[7];
    out[3] = r[9];
    out[4] = stock ? table[stock_at + 0xB] : r[0xB];

    return true;
}

// SELECT LEVEL confirmed a walker level, whose CHICKEN start needs no craft.
extern "C" int rs64_mod_levels_walker_pick() {
    return s_walker_bit;
}

// Crawl files from enabled mods (assets/crawl/<name>/crawl.json), in load order, and the one picked for the crawl now playing.
static std::vector<rs64levels::Crawl> s_crawls;
static const rs64levels::Crawl* s_playing_crawl = nullptr;

// The "crawl" host flag, readable lock-free on the per-object draw distance path.
static std::atomic<int> s_crawl_playing{ 0 };

static void set_crawl_playing(int on)
{

    s_crawl_playing.store(on, std::memory_order_relaxed);
    rs64::host::set_flag("crawl", on);
}

// 1 from the opening crawl's start through its planet pan-down, until the mission's first frame.
extern "C" int rs64_crawl_playing(void)
{
    return s_crawl_playing.load(std::memory_order_relaxed);
}

extern "C" void rs64_crawls_init()
{

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (!recomp::mods::is_mod_enabled(d.mod_id)) continue;

        std::error_code ec;
        const auto dir = recomp::mods::get_mod_filename(d.mod_id) / "assets" / "crawl";

        for (auto it = std::filesystem::directory_iterator(dir, ec); !ec && it != std::filesystem::directory_iterator(); it.increment(ec))
        {
            std::ifstream in(it->path() / "crawl.json", std::ios::binary);

            if (!in) continue;

            std::vector<std::string> errors;
            const std::string name = it->path().filename().string();
            auto c = rs64levels::parseCrawl(name, std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>()), errors);

            for (const auto& e : errors) fprintf(stderr, "[crawl] %s: %s\n", d.mod_id.c_str(), e.c_str());

            if (!c) continue;

            c->folder = "crawl/" + name;
            fprintf(stderr, "[crawl] %s: %s\n", d.mod_id.c_str(), name.c_str());
            s_crawls.push_back(std::move(*c));
        }
    }
}

// The opening crawl for level (getLevelIntroCrawlId's a0): -2 the game's own, -1 none, 0-3 the crawl to play (it picks the backdrop
// and fly-bys). A crawl file wins over the game's crawl; a mod level's inline crawl is its own.
extern "C" int rs64_mod_levels_crawl_id(int level)
{

    const auto* mod = s_current_mod_level >= 0 ? &s_mod_levels[s_current_mod_level] : nullptr;

    s_playing_crawl = rs64levels::pickCrawl(level, mod, s_crawls);

    int crawl = mod ? mod->crawl : rs64levels::kCrawlTemplate;

    // A walker level's menus run as Mos Eisley, whose chapter crawl is not its template's: the AT-ST level has none.
    if (mod && mod->tmpl == rs64levels::kAtStLevel && crawl == rs64levels::kCrawlTemplate) crawl = rs64levels::kCrawlNone;

    if (s_playing_crawl)
    {
        fprintf(stderr, "[crawl] level %d plays %s\n", level, s_playing_crawl->name.c_str());
        crawl = s_playing_crawl->planet;
    } else if (mod && !mod->crawlName.empty())
    {
        static std::string s_warned;

        if (s_warned != mod->crawlName) fprintf(stderr, "[crawl] %s: no crawl \"%s\"; the template's plays\n", mod->id.c_str(), mod->crawlName.c_str());

        s_warned = mod->crawlName;
    }

    // A crawl plays now (the game's own for levels 0, 5, 10 and 15); the nav sequencer watches this flag.
    const bool stock = level == 0 || level == 5 || level == 10 || level == 15;
    set_crawl_playing(crawl >= 0 || (crawl == rs64levels::kCrawlTemplate && stock));

    return crawl;
}

// The crawl's text, written to host RAM; 0 when the game's own plays.
extern "C" uint32_t rs64_mod_levels_crawl_text(uint8_t* rdram)
{

    constexpr uint32_t kCrawlText = RS64_HR_CRAWL_TEXT;

    if (s_playing_crawl)
    {
        wstr(rdram, kCrawlText, rs64levels::crawlString(*s_playing_crawl).substr(0, 0xFFF));
        return kCrawlText;
    }

    if (s_current_mod_level < 0 || s_mod_levels[s_current_mod_level].crawl < 0) return 0;

    wstr(rdram, kCrawlText, rs64levels::crawlString(s_mod_levels[s_current_mod_level]).substr(0, 0xFFF));

    return kCrawlText;
}

namespace {
// The playing crawl's keyed camera at runModelViewerLoop's clock (seconds at its sp + 0xD4); false for the game's own camera.
float crawl_clock(uint8_t* rdram, uint32_t loop_sp) {
    return rf(rdram, loop_sp + 0xD4);
}

bool crawl_camera(uint8_t* rdram, uint32_t loop_sp, float pos[3], float rot[3])
{
    return s_playing_crawl && rs64levels::crawlCameraAt(s_playing_crawl->camera, crawl_clock(rdram, loop_sp), pos, rot);
}
}

// setModelViewerObjectTransform entry (the crawl camera from its drop f12): a crawl file's camera keys build it instead, with the game's
// own calls (scale 0x800A7BC4 x it x 1, rotations x/y/z, translation) into the matrix at 0x800CFFB0 and its inverse at 0x800D039C.
extern "C" int rs64_crawl_camera(uint8_t* rdram, recomp_context* ctx)
{

    float pos[3], rot[3];

    rs64_pause_point("crawl", (uint32_t)(crawl_clock(rdram, (uint32_t)ctx->r29) * 30.0f));

    if (!crawl_camera(rdram, (uint32_t)ctx->r29, pos, rot)) return 0;

    static const rs64levels::Crawl* s_logged = nullptr;

    if (s_logged != s_playing_crawl) fprintf(stderr, "[crawl] %s: camera from its %zu keys\n", s_playing_crawl->name.c_str(), s_playing_crawl->camera.size());

    s_logged = s_playing_crawl;

    constexpr uint32_t kCam = 0x800CFFB0u, kView = 0x800D039Cu;
    const uint32_t scale = rw(rdram, 0x800A7BC4u);

    rs64::mips::mips_call(rdram, ctx, 0x8001CB64u, { kCam, scale, scale, float_bits(1.0f) });
    rs64::mips::mips_call(rdram, ctx, 0x8001CB9Cu, { kCam, float_bits(rot[0]) });
    rs64::mips::mips_call(rdram, ctx, 0x8001CCCCu, { kCam, float_bits(rot[1]) });
    rs64::mips::mips_call(rdram, ctx, 0x8001CDFCu, { kCam, float_bits(rot[2]) });
    rs64::mips::mips_call(rdram, ctx, 0x8001CA90u, { kCam, float_bits(pos[0]), float_bits(pos[1]), float_bits(pos[2]) });
    rs64::mips::mips_call(rdram, ctx, 0x8001C774u, { kView, kCam });
    ctx->r2 = (gpr)(int32_t)kCam;

    return 1;
}

// runModelViewerLoop 0x800CA080, after the pan sets the camera drop f26: the backdrop's rise follows the keyed camera's height.
extern "C" void rs64_crawl_drop(uint8_t* rdram, recomp_context* ctx)
{

    float pos[3], rot[3];

    if (crawl_camera(rdram, (uint32_t)ctx->r29, pos, rot)) ctx->f26.fl = pos[1];
}

extern "C" const char* rs64_mod_levels_current_folder()
{
    return s_current_mod_level >= 0 ? s_mod_levels[s_current_mod_level].folder.c_str() : nullptr;
}

extern "C" const char* rs64_mod_levels_current_title()
{
    return s_current_mod_level >= 0 ? s_mod_levels[s_current_mod_level].title.c_str() : nullptr;
}

// ---- Mod level medals: their own thresholds and their own record (roguesq_mod_medals.json), never the game's medals ----
namespace {
rs64levels::MedalStore s_mod_medals;
bool s_mod_medals_loaded = false;
bool s_debrief = false;
int s_earned_medal = -1;
uint32_t s_debrief_level = 0, s_saved_medal_info = 0;
uint8_t s_saved_medal = 0, s_saved_rank = 0;

// Host RAM for a mod level's three medal_info records (after the redirected asset name).
constexpr uint32_t kModMedals = RS64_HR_MOD_MEDALS;
constexpr const char* kModMedalsFile = "roguesq_mod_medals.json";

// Per profile: the account (0-2) the game plays with is the byte at 0x80130B44, the same number as its SELECT GAME slot.
std::string medal_key(int profile, const rs64levels::ModLevel& l) {
    return "p" + std::to_string(profile) + "/" + l.mod + "/" + l.id;
}
int current_profile(uint8_t* rdram) {
    return rb(rdram, 0x80130B44u);
}
rs64levels::MedalStore& mod_medals() {

    if (!s_mod_medals_loaded)
    {
        std::ifstream in(kModMedalsFile, std::ios::binary);
        s_mod_medals.load(std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>()));
        s_mod_medals_loaded = true;
    }

    return s_mod_medals;
}
}

// postLevelStatScreen entry (level): for a mod level, its thresholds (medal_info pointer at 0x800D03DC, indexed level * 3 + medal - 1)
// and its best medal (0x80130B1C[level], what "new medal" compares against) stand in for the template's until the debrief returns.
extern "C" void rs64_mod_levels_debrief_begin(uint8_t* rdram, uint32_t level)
{

    if (s_current_mod_level < 0) return;

    const auto& l = s_mod_levels[s_current_mod_level];
    s_debrief = true;
    s_earned_medal = -1;
    s_debrief_level = level & 0xFF;
    s_saved_medal_info = rw(rdram, 0x800D03DCu);
    s_saved_medal = rb(rdram, 0x80130B1Cu + s_debrief_level);
    s_saved_rank = rb(rdram, 0x80130B11u);

    if (l.hasMedals)
    {
        const auto rec = rs64levels::medalRecords(l);

        for (size_t i = 0; i < rec.size(); i++) wb(rdram, kModMedals + (uint32_t)i, rec[i]);

        // Bonuses are the level's secret pickups, which the template's mission script awards: keep its thresholds (u16 at +0xA). The
        // AT-ST level has no row in the table, so it asks for none.
        for (uint32_t t = 0; t < 3 && l.tmpl <= rs64levels::kLastStockLevel; t++)
        {
            for (uint32_t k = 0; k < 2; k++) wb(rdram, kModMedals + t * 0xCu + 0xAu + k, rb(rdram, s_saved_medal_info + s_debrief_level * 0x24u + t * 0xCu + 0xAu + k));
        }

        ww(rdram, 0x800D03DCu, kModMedals - s_debrief_level * 0x24u);
    }

    wb(rdram, 0x80130B1Cu + s_debrief_level, (uint8_t)mod_medals().best(medal_key(current_profile(rdram), l)));
}

extern "C" int rs64_mod_levels_debriefing() {
    return s_debrief;
}

extern "C" void rs64_mod_levels_medal_earned(int medal) {
    if (s_debrief) s_earned_medal = medal;
}

// The debrief header: the mod level's title.
extern "C" void rs64_mod_levels_title(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_debrief) return;
    if (const uint32_t p = level_str(rdram, rs64levels::menuText(s_mod_levels[s_current_mod_level].title))) ctx->r2 = (gpr)(int32_t)p;
}

// The debrief returned: the template's medal_info, medal and rank come back; a better medal goes to the mod medal record.
extern "C" void rs64_mod_levels_debrief_end(uint8_t* rdram)
{

    if (!s_debrief) return;

    s_debrief = false;
    ww(rdram, 0x800D03DCu, s_saved_medal_info);
    wb(rdram, 0x80130B1Cu + s_debrief_level, s_saved_medal);
    wb(rdram, 0x80130B11u, s_saved_rank);
    const auto& l = s_mod_levels[s_current_mod_level];

    fprintf(stderr, "[levels] %s debrief: medal %d (best %d)\n", l.id.c_str(), s_earned_medal, mod_medals().best(medal_key(current_profile(rdram), l)));

    if (s_earned_medal > 0 && mod_medals().record(medal_key(current_profile(rdram), l), s_earned_medal))
    {
        rs64::settings::write_file(kModMedalsFile, mod_medals().save(), false);
    }
}

// Whether SELECT GAME's font 8 entries 4-6 have held the mod level medals (they stay drawn after a row without them).
static bool s_select_game_medals = false;

// SELECT GAME (setupCraftAnimationFlagSet, after it drew the profile's medal totals as text group 8 entries 1-3; s1 = the slot record at
// 0x800CF180 + slot * 0x48, +0xC = account data or 0): the profile's mod level medals as a second set, entries 4-6, beside the game's.
extern "C" void rs64_mod_levels_select_game(uint8_t* rdram, recomp_context* ctx)
{

    if (s_mod_levels.empty()) return;

    const uint32_t rec = (uint32_t)ctx->r17;

    if (rec < 0x800CF180u || (rec - 0x800CF180u) % 0x48u || (rec - 0x800CF180u) / 0x48u >= 3 || !rw(rdram, rec + 0xC)) return;

    const int profile = (int)((rec - 0x800CF180u) / 0x48u);
    int count[4] = {};

    for (const auto& l : s_mod_levels) count[mod_medals().best(medal_key(profile, l)) & 3]++;

    constexpr uint32_t kIcons = RS64_HR_MEDAL_TEXT, kCounts = kIcons + 0x20u, kColour = kIcons + 0x60u;
    wstr(rdram, kIcons, rstr(rdram, 0x800A6964u, 31));
    char counts[64];
    snprintf(counts, sizeof(counts), "~%d\n\n~~~~~~~~~%d\n\n~~~~~~~~%d", count[3], count[2], count[1]);
    wstr(rdram, kCounts, counts);

    // Counts in light blue, so the mod set reads apart from the game's medals; icons untinted.
    ww(rdram, kColour, 0x90C8FFFFu);
    ww(rdram, kColour + 4, 0xFFFFFFFFu);
    constexpr int kDx = 64;
    const uint32_t scale = rw(rdram, 0x800A6970u);

    const struct { uint32_t entry, str; int x, y; uint32_t key, colour, scale; } e[3] = {
        { 4, kIcons, -0x74 + kDx, -0x7F, 0xF, kColour + 4, 0x3F800000u },
        { 5, kCounts, -0x7C + kDx, -0x7F, 0xA, kColour, scale },
        { 6, kCounts, -0x7B + kDx, -0x7D, 0xC, 0x800CC870u, scale },
    };

    for (const auto& x : e)
    {
        rs64::mips::mips_call(rdram, ctx, 0x80063CFCu, { 8, x.str, x.entry, (uint32_t)x.x }, { (uint32_t)x.y });
        const uint32_t elem = rs64::mips::mips_call(rdram, ctx, 0x80063C3Cu, { 8, x.entry }).v0;
        rs64::mips::mips_call(rdram, ctx, 0x800646F8u, { rw(rdram, 0x800CF078u), elem, x.key });
        rs64::mips::mips_call(rdram, ctx, 0x80063E54u, { 8, x.entry, x.colour });
        rs64::mips::mips_call(rdram, ctx, 0x80061F34u, { 8, x.entry, x.scale });
    }

    s_select_game_medals = true;
}

// applyCraftSlotAnimations 0x800C5694 (s0 = the alpha it just gave the game's medal entries 1-3): the mod level medals fade with them, back in after a pilot-first page hid them.
extern "C" void rs64_mod_levels_select_game_alpha(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_select_game_medals) return;

    for (uint32_t entry = 4; entry <= 6; ++entry)
    {
        rs64::mips::mips_call(rdram, ctx, 0x80061C74u, { 8, entry, (uint32_t)ctx->r16 });
    }
}

// ---- Mod level objectives: a level with its own objectives runs none of its template's mission script ----
namespace {
float s_obj_elapsed = 0;
unsigned s_obj_done = 0, s_obj_failed = 0, s_obj_forced_done = 0, s_obj_forced_failed = 0;
const std::vector<rs64levels::Objective>* own_objectives() {

    if (s_current_mod_level < 0) return nullptr;

    const auto& o = s_mod_levels[s_current_mod_level].objectives;

    return o.empty() ? nullptr : &o;
}
}

// initializeObjectiveTracking entry: the pause list shows the level's objectives (missionObjectiveTextIds row non-zero, count, none
// hidden or complete). Returns 1 to skip the template's handlers.
namespace {
int stock_rules_init(uint8_t* rdram, recomp_context* ctx);
extern bool s_stock_on;
}

extern "C" int rs64_mod_levels_objectives_init(uint8_t* rdram, recomp_context* ctx)
{

    const auto* objs = own_objectives();

    if (!objs) return stock_rules_init(rdram, ctx);

    s_stock_on = false;
    s_obj_elapsed = 0;
    s_obj_done = 0;
    s_obj_failed = 0;
    s_obj_forced_done = 0;
    s_obj_forced_failed = 0;
    const uint32_t row = 0x80109D2Cu + rw(rdram, 0x80130B70u) * 4u;

    for (uint32_t i = 0; i < rs64levels::kMaxObjectives; i++) wb(rdram, row + i, i < objs->size() ? 1 : 0);

    // The pause screen reads a line aloud unless its byte in this table is 0xFF; the voice itself comes from rs64_mod_levels_pause_voice.
    const uint32_t voices = 0x80109D80u + rw(rdram, 0x80130B70u) * 4u;

    for (uint32_t i = 0; i < rs64levels::kMaxObjectives; i++)
    {
        const auto* o = i < objs->size() ? &(*objs)[i] : nullptr;
        const bool rec = o && !o->pauseRecording.empty() && rs64::assets::find("level/" + s_mod_levels[s_current_mod_level].folder + "/" + o->pauseRecording) != nullptr;

        wb(rdram, voices + i, o && (o->pauseVoice >= 0 || rec) ? 0 : 0xFF);
    }

    wb(rdram, 0x80130B17u, (uint8_t)objs->size());
    wb(rdram, 0x80130B16u, 0);
    wb(rdram, 0x80130B15u, 0);

    return 1;
}

// A voice id whose speech and text are entry 0 (silence, a blank subtitle): what recordings and messages play as.
static int mod_level_voice_carrier(uint8_t* rdram)
{

    for (uint32_t v = 1; v < 0x2F4; v++)
    {
        if (MEM_H(0, (gpr)(int32_t)(0x8009FFE0u + v * 2u)) == 0) return (int)v;
    }

    return rs64levels::kVoiceNone;
}

// The voice id to play: the level's recording (level/<folder>/<recording>) when a mod ships one, else the stock voice; a
// recording streams through the carrier line, redirected like the briefing's.
static int level_voice(uint8_t* rdram, const std::string& folder, int voice, const std::string& recording)
{

    const auto* rec = recording.empty() ? nullptr : rs64::assets::find("level/" + folder + "/" + recording);

    if (!rec) return voice;

    s_brief_index = 0;
    s_brief_rom = rec->rom_off;

    return mod_level_voice_carrier(rdram);
}

// A cut to the level's camera named camera (setHudFlagBit40AndStoreArg 0x800C7884), with the name kept at scratch: only when the
// level has it, since the cut reads the item without a check.
static void cut_to_camera(uint8_t* rdram, recomp_context* ctx, const std::string& camera, uint32_t scratch)
{

    wstr(rdram, scratch, camera.substr(0, 0x1F));

    if (rs64::mips::mips_call(rdram, ctx, 0x80047B48u, { scratch }).v0) rs64::mips::mips_call(rdram, ctx, 0x800C7884u, { scratch });
}

// An objective's callout, as the stock scripts make one: its voice line through playObjectiveVoiceLine2 0x800C7D1C (half a second
// late) and a cut to its DAT camera, which needs a name the level has.
static void objective_callout(uint8_t* rdram, recomp_context* ctx, uint32_t i)
{

    const auto& o = s_mod_levels[s_current_mod_level].objectives[i];
    const int voice = level_voice(rdram, s_mod_levels[s_current_mod_level].folder, o.voice, o.recording);
    constexpr uint32_t kHalfSecond = 0x3F000000u;

    if (voice >= 0) rs64::mips::mips_call(rdram, ctx, 0x800C7D1Cu, { (uint32_t)voice, kHalfSecond });

    if (!o.camera.empty()) cut_to_camera(rdram, ctx, o.camera, RS64_HR_OBJECTIVE_CAMS + i * 0x20u);
}

// The per-level song table (0x8010B2EC, the song id per level startLevelBackgroundMusic plays); the original byte comes back at
// the next mission start.
namespace {
constexpr uint32_t kLevelSongs = 0x8010B2ECu;
int s_song_saved_level = -1;
uint8_t s_song_saved = 0;

void set_level_song(uint8_t* rdram, int song)
{

    const uint32_t level = rw(rdram, 0x80130B70u);

    if (s_song_saved_level < 0)
    {
        s_song_saved_level = (int)level;
        s_song_saved = rb(rdram, kLevelSongs + level);
    }

    wb(rdram, kLevelSongs + level, (uint8_t)song);
}
}

// initMission entry, before the level's songs are preloaded: a mod level's starting song.
extern "C" void rs64_mod_levels_music(uint8_t* rdram)
{

    if (s_song_saved_level >= 0) wb(rdram, kLevelSongs + (uint32_t)s_song_saved_level, s_song_saved);

    s_song_saved_level = -1;

    if (s_current_mod_level >= 0 && s_mod_levels[s_current_mod_level].music >= 0) set_level_song(rdram, s_mod_levels[s_current_mod_level].music);
}

// Pause screen 0x800C227C (initOrUpdatePauseScreenDim; s1 + 0x7C4 = the line it is reading aloud): the line's own voice. The call's
// delay slot adds 0x2C0 to a0 after this, so the id goes in less 0x2C0.
extern "C" void rs64_mod_levels_pause_voice(uint8_t* rdram, recomp_context* ctx)
{

    const auto* objs = own_objectives();

    if (!objs) return;

    const uint32_t i = rb(rdram, (uint32_t)ctx->r17 + 0x7C4u);

    if (i >= objs->size()) return;

    const auto& o = (*objs)[i];
    const int voice = level_voice(rdram, s_mod_levels[s_current_mod_level].folder, o.pauseVoice, o.pauseRecording);

    if (voice >= 0) ctx->r4 = (gpr)(int32_t)(voice - 0x2C0);
}

// ---- Level rules: assets/level/<folder>/rules.txt (or rules.json) from enabled mods, run against the level being played ----
namespace {
std::map<std::string, std::vector<rs64rules::Rule>> s_rules_by_folder;

// A mod's "remove stock_<id>" lines per level folder: the stock mission rules it takes out.
std::map<std::string, std::vector<std::string>> s_removes_by_folder;
// A ship's rules sit in s_rules_by_folder under this prefix and its id.
constexpr const char* kShipRulesPrefix = "ship:";
std::map<std::string, std::vector<std::string>> s_packages_by_folder;
rs64rules::Runner s_rules;
std::string s_rules_folder;
std::string s_message_text;
float s_message_left = 0;
uint32_t s_message_text_id = 0xFFFFFFFFu;
bool s_rules_pending = false;
float s_rules_elapsed = 0;
constexpr uint32_t kRuleName = RS64_HR_RULE_NAME;

// The second name of a two-name call (send <unit> to <path>).
constexpr uint32_t kRuleName2 = RS64_HR_RULE_NAME_2;

int rule_int(const rs64rules::Action& a, const char* key, int fallback = 0)
{
    return rs64rules::paramNumber(a, key, fallback);
}

std::string rule_str(const rs64rules::Action& a, const char* key)
{
    return rs64rules::paramText(a, key);
}

float rule_float(const rs64rules::Action& a, const char* key)
{
    return std::strtof(rs64rules::paramText(a, key).c_str(), nullptr);
}

// Voice ids the speech table has (mod_level_voice_carrier scans the same range).
constexpr uint32_t kVoiceIds = 0x2F4;

// A song id from the game's song table (D_main_8009FCD4: {u32 id, char* name} until id -1).
bool song_known(uint8_t* rdram, int song)
{

    for (uint32_t at = 0x8009FCD4u, n = 0; n < 512 && rw(rdram, at) != 0xFFFFFFFFu; at += 8, n++)
    {
        if ((int)rw(rdram, at) == song) return true;
    }

    return false;
}

// An action a native mod registered with add_rule_action, given the rule's parameters as strings.
bool run_mod_rule_action(uint8_t* rdram, recomp_context* ctx, const rs64rules::Action& a)
{

    std::vector<std::string> values;
    std::vector<const char*> keys, vals;

    for (const auto& p : a.params) values.push_back(rule_str(a, p.key.c_str()));

    for (size_t i = 0; i < a.params.size(); i++)
    {
        keys.push_back(a.params[i].key.c_str());
        vals.push_back(values[i].c_str());
    }

    return rs64::host::run_rule_action(a.kind.c_str(), rdram, ctx, keys.data(), vals.data(), (int)keys.size());
}

// Runs one action; false when no built-in or mod action has its name.
bool rule_do(uint8_t* rdram, recomp_context* ctx, const rs64rules::Action& a, const std::string& tag)
{

    const std::string& k = a.kind;

    fprintf(stderr, "%s: %s\n", tag.c_str(), k.c_str());

    if (k == "voice" && (rule_int(a, "id", -1) < 0 || rule_int(a, "id", -1) >= (int)kVoiceIds))
    {
        fprintf(stderr, "%s: voice %s out of range; skipped\n", tag.c_str(), rule_str(a, "id").c_str());
    }
    else if (k == "music" && !song_known(rdram, rule_int(a, "song", -1)))
    {
        fprintf(stderr, "%s: music %s is not a song id; skipped\n", tag.c_str(), rule_str(a, "song").c_str());
    }
    else if (k == "voice" || k == "recording")
    {
        const int voice = level_voice(rdram, s_rules_folder, rule_int(a, "id", -1), rule_str(a, "file"));

        if (voice >= 0) rs64::mips::mips_call(rdram, ctx, 0x800C7D1Cu, { (uint32_t)voice, float_bits(rule_float(a, "after")) });
    }
    else if (k == "music")
    {
        // A new song in the level's table, and startLevelBackgroundMusic's once flag cleared so it stages that song again.
        set_level_song(rdram, rule_int(a, "song"));
        wb(rdram, 0x8010C424u, 0);
    }
    else if (k == "win") rs64::mips::mips_call(rdram, ctx, 0x800C776Cu, {});
    else if (k == "fail") rs64::mips::mips_call(rdram, ctx, 0x800C7738u, {});
    else if (k == "objectiveDone" || k == "objectiveFail")
    {
        const int i = rule_int(a, "objective") - 1;

        if (own_objectives() && i >= 0 && i < (int)own_objectives()->size()) (k == "objectiveDone" ? s_obj_forced_done : s_obj_forced_failed) |= 1u << i;
    }
    else if (k == "flag" || k == "wave" || k == "spawn")
    {
        // A wave or spawn starts when its gate flag (written by the explorer) is raised.
        const int f = rule_int(a, "flag");

        if (f >= 1 && f <= 128) wb(rdram, rs64::ls::relocated(0x801388A0u) + (uint32_t)(f - 1), (uint8_t)rule_int(a, "value", 1));
    }
    else if (k == "counter")
    {
        const int c = rule_int(a, "counter");
        const uint32_t at = rs64::ls::relocated(0x80138060u) + (uint32_t)(c - 1) * 4u;

        if (c >= 1 && c <= 128) ww(rdram, at, rw(rdram, at) + (uint32_t)rule_int(a, "add", 1));
    }
    else if (k == "message")
    {
        // A subtitle: a silent line (speech 0, blank text) streamed for seconds, its text swapped in by getVoiceText's hooks.
        const int seconds = std::clamp(rule_int(a, "seconds", 4), 1, 10);
        const int carrier = mod_level_voice_carrier(rdram);

        if (carrier < 0) return true;

        s_message_text = rs64levels::menuText(rule_str(a, "text")).substr(0, 0x17F);
        s_message_left = (float)seconds + 0.5f;
        s_brief_index = 0;
        s_brief_rom = rs64::assets::silence_rom(seconds);
        rs64::mips::mips_call(rdram, ctx, 0x800C7D1Cu, { (uint32_t)carrier, 0u });
    }
    else if (k == "destroy") destroy_level_object(rdram, ctx, rule_str(a, "unit"), tag);
    else if (k == "camera") cut_to_camera(rdram, ctx, rule_str(a, "camera"), kRuleName);
    else if (k == "counterSet") rs64::mips::mips_call(rdram, ctx, 0x800C75C0u, { (uint32_t)rule_int(a, "counter"), (uint32_t)rule_int(a, "value") });

    // initSpeechPlaybackState through dispatchHudEffectUpdate: the queued and playing voice lines stop.
    else if (k == "stopVoices") rs64::mips::mips_call(rdram, ctx, 0x800C7D44u, {});

    // setObjectiveHiddenFlag(hidden, objective): the pause list's line for that objective.
    else if (k == "objectiveShow" || k == "objectiveHide") rs64::mips::mips_call(rdram, ctx, 0x800C7660u, { k == "objectiveHide" ? 1u : 0u, (uint32_t)rule_int(a, "objective") });
    else if (k == "sound") rs64::mips::mips_call(rdram, ctx, 0x800C7D98u, { (uint32_t)rule_int(a, "cue") });

    // The 8 mission timers (f32 at 0x8010C9F8) that timer(n) reads.
    else if (k == "timer") rs64::mips::mips_call(rdram, ctx, 0x800C76FCu, { (uint32_t)rule_int(a, "timer"), float_bits(rule_float(a, "seconds")) });

    // The song variable table at 0x801399F8 that stepActiveSongTracks reads.
    else if (k == "songVariable") rs64::mips::mips_call(rdram, ctx, 0x800C7648u, { (uint32_t)rule_int(a, "index"), (uint32_t)rule_int(a, "value") });
    else if (k == "tracking") rs64::mips::mips_call(rdram, ctx, 0x800C7CECu, {}, {}, rule_float(a, "scale"));
    else if (k == "damage" || k == "songState" || k == "songAmbient" || k == "effect" || k == "send" || k == "side")
    {
        // Named calls: the name in kRuleName (and send's path in kRuleName2); a song item is a DAT music item such as MUSICRNG_LevelSettings.
        wstr(rdram, kRuleName, rule_str(a, k == "songState" || k == "songAmbient" ? "name" : "unit").substr(0, 0x3F));

        if (k == "damage") rs64::mips::mips_call(rdram, ctx, 0x800C7390u, { kRuleName, (uint32_t)rule_int(a, "amount") });

        // The game's own side switch (0x800C7C88: message 9, command 8 to the named unit), side 0 rebel, 1 imperial, 2 civilian.
        else if (k == "side")
        {
            const std::string side = rule_str(a, "side");
            const uint32_t to = side == "rebel" ? 0u : (side == "imperial" ? 1u : 2u);

            // The record too, so a unit not loaded yet (or one that leaves range and respawns) spawns on the new side; co-op games load units at different moments.
            const uint32_t item = level_object(rdram, ctx, rule_str(a, "unit"));
            const int field = item ? rs64rules::unitSideField(rw(rdram, item) >> 16) : -1;

            if (field >= 0 && (uint32_t)field + 4u <= rw(rdram, item + 8u)) ww(rdram, item + (uint32_t)field, to);

            wstr(rdram, kRuleName, rule_str(a, "unit").substr(0, 0x3F));
            rs64::mips::mips_call(rdram, ctx, 0x800C7C88u, { kRuleName, to });
        }
        else if (k == "songState") rs64::mips::mips_call(rdram, ctx, 0x800C7D60u, { kRuleName, (uint32_t)rule_int(a, "value") });
        else if (k == "songAmbient") rs64::mips::mips_call(rdram, ctx, 0x800C7D7Cu, { kRuleName, (uint32_t)rule_int(a, "value") });
        else if (k == "effect") rs64::mips::mips_call(rdram, ctx, 0x800C7978u, { kRuleName, float_bits(rule_float(a, "a")), (uint32_t)rule_int(a, "b"), float_bits(rule_float(a, "c")) });
        else
        {
            wstr(rdram, kRuleName2, rule_str(a, "path").substr(0, 0x3F));
            rs64::mips::mips_call(rdram, ctx, 0x800C7AB0u, { kRuleName, kRuleName2 });
        }
    }
    else if (!run_mod_rule_action(rdram, ctx, a))
    {
        fprintf(stderr, "%s: no action %s; skipped\n", tag.c_str(), k.c_str());

        return false;
    }

    return true;
}

// What the rules read from the game: flags (the byte, as the stock scripts compare it), counters, a unit's health, a mod's checks, and the reads
// the stock mission scripts make (timer(), distance(), hitpoints(), speed(), difficulty(), restarted(), random()).
rs64rules::Facts rules_facts(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t flags = rs64::ls::relocated(0x801388A0u);
    const uint32_t counts = rs64::ls::relocated(0x80138060u);
    rs64rules::Facts facts;

    facts.flag = [rdram, flags](int i) { return i >= 1 && i <= 128 ? (int)rb(rdram, flags + (uint32_t)(i - 1)) : 0; };
    facts.counter = [rdram, counts](int i) { return i >= 1 && i <= 128 ? (int32_t)rw(rdram, counts + (uint32_t)(i - 1) * 4u) : 0; };

    // getDatItemHealthPercentage 0x800C7C28 returns a 0-100 float in f0 (100 when the name is missing or the unit has no NPC).
    facts.health = [rdram, ctx](const std::string& name) {

        wstr(rdram, kRuleName, name.substr(0, 0x3F));

        return (int)rs64::mips::mips_call(rdram, ctx, 0x800C7C28u, { kRuleName }).f0;
    };

    facts.mod = [rdram, ctx](const std::string& name, const std::string& arg) { return rs64::host::rule_condition(name.c_str(), rdram, ctx, arg.c_str()); };

    const auto named = [rdram, ctx](uint32_t fn, const std::string& name) {

        wstr(rdram, kRuleName, name.substr(0, 0x3F));

        return rs64::mips::mips_call(rdram, ctx, fn, { kRuleName });
    };

    facts.timer = [rdram](int i) { return (double)rs64::mips::rf(rdram, 0x8010C9F8u + (uint32_t)i * 4u); };
    facts.distance = [named](const std::string& n) { return (double)named(0x800C78A0u, n).f0; };
    facts.hitpoints = [named](const std::string& n) { return (int)named(0x800C7B60u, n).v0; };
    facts.speed = [rdram, ctx] { return (double)rs64::mips::mips_call(rdram, ctx, 0x800C794Cu, {}).f0; };
    // The difficulty word, and mainGameLoop's byte at 0x80137CE0: 1 on a fresh mission start, 0 once a lost life has restarted it.
    // The difficulty word, and mainGameLoop's byte that is 0 until the mission's first frame has run.
    facts.difficulty = [rdram] { return (int)rw(rdram, 0x80137CE4u); };
    facts.restarted = [rdram] { return rb(rdram, 0x80137CE0u) == 0; };
    facts.random = [rdram, ctx](int n) { return (int)rs64::mips::mips_call(rdram, ctx, 0x800C77D0u, { (uint32_t)n }).v0; };

    return facts;
}

void rules_run(uint8_t* rdram, recomp_context* ctx)
{

    const std::string tag = "[rules] " + s_rules_folder;

    for (const auto& a : s_rules.take()) rule_do(rdram, ctx, a, tag);
}

// ---- Stock mission rules: a proven level's script run as rules (stock_rules.h) when a mod edits them, or any level with ROGUESQ_STOCK_RULES=1 ----
rs64rules::Runner s_stock;
bool s_stock_on = false;
float s_stock_elapsed = 0;
std::string s_stock_tag;
constexpr uint32_t kStockCamera = RS64_HR_STOCK_CAMERA;

// One stock rules action as the stock script makes it: flags, counters, camera cuts and completed objectives through the game's own calls.
void stock_do(uint8_t* rdram, recomp_context* ctx, const rs64rules::Action& a)
{

    const std::string& k = a.kind;

    if (k == "flag") rs64::mips::mips_call(rdram, ctx, 0x800C7540u, { (uint32_t)rule_int(a, "flag"), (uint32_t)rule_int(a, "value", 1) });
    else if (k == "counter") rs64::mips::mips_call(rdram, ctx, 0x800C75ECu, { (uint32_t)rule_int(a, "counter"), (uint32_t)rule_int(a, "add", 1) });
    else if (k == "objectiveDone") rs64::mips::mips_call(rdram, ctx, 0x800C76B0u, { (uint32_t)rule_int(a, "objective") });
    else if (k == "camera")
    {
        // The cut keeps the name's address and reads it on a later frame, so the name has a scratch of its own.
        wstr(rdram, kStockCamera, rule_str(a, "camera").substr(0, 0x3F));
        rs64::mips::mips_call(rdram, ctx, 0x800C7884u, { kStockCamera });
    }
    else rule_do(rdram, ctx, a, s_stock_tag);
}

void stock_executor(uint8_t* rdram, recomp_context* ctx)
{
    s_stock.setExecutor([rdram, ctx](const rs64rules::Action& a) { stock_do(rdram, ctx, a); });
}

// initializeObjectiveTracking entry, on a level without objectives of its own: with a mod's stock edits on a proven level (or
// ROGUESQ_STOCK_RULES=1) the stock rules run in place of the script. Returns 1 to skip the script.
int stock_rules_init(uint8_t* rdram, recomp_context* ctx)
{

    static const bool forced = recomp::dbg::env_on("ROGUESQ_STOCK_RULES");
    const int level = (int)rw(rdram, 0x80130B70u);
    const char* mod = rs64_mod_levels_current_folder();
    const std::string folder = rs64rules::rulesFolder(mod ? mod : "", level);
    const auto& removes = s_removes_by_folder[folder];
    const auto& mine = s_rules_by_folder[folder];
    const auto isStock = [](const std::string& id) { return id.rfind("stock_", 0) == 0; };
    const bool edits = !removes.empty() || std::any_of(mine.begin(), mine.end(), [&](const rs64rules::Rule& r) { return isStock(r.id); });

    s_stock_on = false;

    if (!forced && !edits) return 0;

    auto stock = rs64stock::read(recomp::get_rom(), level);

    if (stock.rules.empty() || (!forced && (!rs64stock::proven(level) || !stock.ok)))
    {
        fprintf(stderr, "[rules] %s: stock edits need a proven level and a US v1.0 ROM; the stock script runs\n", folder.c_str());
        return 0;
    }

    if (!stock.ok) fprintf(stderr, "[rules] %s: part of the stock script cannot be read as rules; it runs without it\n", folder.c_str());

    // The mod's edits: "remove stock_<id>" drops a stock rule and a rule "as stock_<id>" replaces it; an id the level lacks is skipped.
    auto& rules = stock.rules;

    const auto find = [&](const std::string& id) { return std::find_if(rules.begin(), rules.end(), [&](const rs64rules::Rule& r) { return r.id == id; }); };

    for (const auto& id : removes)
    {
        if (find(id) == rules.end()) fprintf(stderr, "[rules] %s: no stock rule %s; skipped\n", folder.c_str(), id.c_str());
        else rules.erase(find(id));
    }

    for (const auto& r : mine)
    {
        if (!isStock(r.id)) continue;

        if (find(r.id) == rules.end()) fprintf(stderr, "[rules] %s: no stock rule %s; skipped\n", folder.c_str(), r.id.c_str());
        else *find(r.id) = r;
    }

    s_stock_tag = "[stock] " + folder;
    s_stock.setSlots(true);

    for (const auto& e : s_stock.reset(rules, [](const std::string&) { return true; }, true))
    {
        fprintf(stderr, "[rules] %s stock: %s; skipped\n", folder.c_str(), e.c_str());
    }

    fprintf(stderr, "[rules] %s: %zu stock mission rules run in place of the script\n", folder.c_str(), rules.size());

    s_stock_on = true;
    s_stock_elapsed = 0;
    stock_executor(rdram, ctx);
    s_stock.start(rules_facts(rdram, ctx));

    return 1;
}

bool s_mission_running = false;
bool s_mission_ready_pending = false;
}

extern "C" void rs64_rules_mission_end(void)
{

    s_mission_running = false;
    s_mission_ready_pending = false;
}

// Host API v9 services (host_api_game.cpp binds them): missions only, on the game thread.
extern "C" uint32_t rs64_rules_object(uint8_t* rdram, void* ctx, const char* name)
{
    return s_mission_running ? level_object(rdram, (recomp_context*)ctx, name) : 0u;
}

extern "C" float rs64_rules_object_health(uint8_t* rdram, void* ctx, const char* name)
{

    if (!rs64_rules_object(rdram, ctx, name)) return -1.0f;

    wstr(rdram, kRuleName, std::string(name).substr(0, 0x3F));

    return rs64::mips::mips_call(rdram, (recomp_context*)ctx, 0x800C7C28u, { kRuleName }).f0;
}

extern "C" int rs64_rules_destroy_object(uint8_t* rdram, void* ctx, const char* name)
{

    if (!rs64_rules_object(rdram, ctx, name)) return -1;

    return destroy_level_object(rdram, (recomp_context*)ctx, name, "[host] destroy_object") ? 0 : -2;
}

extern "C" int rs64_rules_run_line(uint8_t* rdram, void* ctx, const char* line)
{

    if (!s_mission_running) return -2;

    const std::string text = rs64rules::script::trim(line);
    rs64rules::Action a;
    std::string err;

    if (text.empty() || !rs64rules::script::parseAction(text, a, err) || a.kind == "wait")
    {
        fprintf(stderr, "[host] run_rule_line \"%s\": %s\n", text.c_str(), err.empty() ? "not an action" : err.c_str());

        return -1;
    }

    if (a.kind == "set" || a.kind == "add")
    {
        const int32_t base = a.kind == "add" ? s_rules.variable(rs64rules::paramOf(a, "variable")) : 0;

        s_rules.setVariable(rs64rules::paramOf(a, "variable"), base + rule_int(a, "value"));

        return 0;
    }

    return rule_do(rdram, (recomp_context*)ctx, a, "[host] run_rule_line") ? 0 : -3;
}

extern "C" int32_t rs64_rules_var_get(const char* name)
{
    return s_rules.variable(name);
}

extern "C" void rs64_rules_var_set(const char* name, int32_t value)
{
    s_rules.setVariable(name, value);
}

extern "C" float rs64_rules_mission_seconds(void)
{
    return s_mission_running ? s_rules_elapsed : 0.0f;
}

// ---- Spawned units: a copy of a level unit's DAT record in host RAM, spawned through setupNpcUpdateFunctions as the level's own units are ----
namespace {
constexpr uint32_t kSpawnSlot = 0x400u;
constexpr uint32_t kSpawnName = 0x3C0u;
constexpr uint32_t kSpawnSlots = (RS64_HR_SPAWNED_END - RS64_HR_SPAWNED) / kSpawnSlot;
uint32_t s_spawned = 0;
}

extern "C" int rs64_rules_spawn(uint8_t* rdram, void* c, const char* tmpl, const char* name, const float pos[3])
{

    auto* ctx = (recomp_context*)c;

    if (!tmpl || !pos) return -1;

    if (!s_mission_running) return -2;

    const uint32_t item = level_object(rdram, ctx, tmpl);

    if (!item) return -1;

    // The record's size (+0x08); only level units (sub-type 0x0C and up, what setupNpcUpdateFunctions spawns) can be copied.
    const uint32_t size = rw(rdram, item + 0x08u);

    if (rh(rdram, item) < 0x0Cu || size < 0x40u || size > kSpawnName || (size & 3u)) return -4;

    // spawnNpcOfType does not fail cleanly with no free NPC context or slot (it pops past its stack), so it is only called with room in both.
    if (s_spawned >= kSpawnSlots || (int32_t)rw(rdram, 0x80130BC8u) < 0 || rh(rdram, 0x80130BB4u) == 0xFFFFu) return -3;

    const uint32_t rec = RS64_HR_SPAWNED + s_spawned * kSpawnSlot;

    for (uint32_t i = 0; i < size; i += 4) ww(rdram, rec + i, rw(rdram, item + i));

    // The loader's runtime fields start fresh: no NPC slot yet (+0x06, +0x34) and no runtime state block (+0x54).
    wh(rdram, rec + 0x06u, 0xFFFFu);
    wh(rdram, rec + 0x34u, 0xFFFFu);
    ww(rdram, rec + 0x54u, 0x80000000u);

    wstr(rdram, rec + kSpawnName, std::string(name && *name ? name : tmpl).substr(0, 0x3F));
    ww(rdram, rec + 0x0Cu, rec + kSpawnName);

    for (int i = 0; i < 3; ++i)
    {
        uint32_t bits;

        std::memcpy(&bits, &pos[i], 4);
        ww(rdram, rec + 0x10u + 4u * (uint32_t)i, bits);
    }

    ++s_spawned;

    const uint32_t slot = rs64::mips::mips_call(rdram, ctx, 0x800653B4u, { rec }).v0 & 0xFFFFu;

    fprintf(stderr, "[spawn] %s as %s: slot %04X (record %08X, %u bytes)\n", tmpl, rstr(rdram, rec + kSpawnName, 63).c_str(), slot, rec, size);

    return slot == 0xFFFFu ? -5 : (int)slot;
}

static std::map<std::string, rs64env::Environment> s_env_by_folder;
static const rs64env::Environment* s_env = nullptr;
static std::atomic<bool> s_env_clouds{false};

// Solid water: the level's choice, whether its map has water, a player terrain test in progress, and whether its nearest hit is the water.
static bool s_solid_water = false;
static bool s_level_water = false;
static bool s_water_probe = false;
static bool s_water_hit = false;

extern "C" void rs64_level_fog_frac(float frac);
extern "C" void rs64_level_fog_reach(int reach);
extern "C" int rs64_state_in_cinematic(void);
extern "C" const char* rs64_state_cutscene_kind(void);
extern "C" int rs64_crawl_playing(void);

static float s_level_frac = 0.9f;
static rs64env::FogReach s_level_reach = rs64env::FogReach::Auto;

// The playing cutscene's fog events (type 0x18), read once per cutscene file.
static uint32_t s_cut_read = 0;
static std::vector<rs64env::FogEvent> s_cut_events;
static bool s_cut_fog_live = false;

// Level load (loadLevelAssets, the game's fog fraction just stored): picks the level's environment and applies its fog.
extern "C" void rs64_env_level_load(uint8_t* rdram, float game_frac)
{

    // A mod level's environment applies only while its template loads, not the intro or another level a boot-target run passes through.
    const int level = (int)rw(rdram, 0x80130B70u);
    const bool own = (s_current_mod_level >= 0) && (s_mod_levels[s_current_mod_level].tmpl == level);
    const char* mod = own ? rs64_mod_levels_current_folder() : nullptr;
    const auto it = s_env_by_folder.find(rs64rules::rulesFolder(mod ? mod : "", level));

    s_env = (it != s_env_by_folder.end()) ? &it->second : nullptr;
    s_env_clouds = s_env && s_env->clouds;
    s_solid_water = (s_env && (s_env->solidWater >= 0)) ? (s_env->solidWater == 1) : own;

    const float frac = (s_env && (s_env->fogStart > 0.0f)) ? s_env->fogStart : game_frac;

    rs64::mips::wf(rdram, 0x80136FBCu, frac);
    rs64_level_fog_frac(frac);

    // Escape from Fest (11) keeps its stock fog at a high draw distance, as Nonnah does by its early fog start.
    constexpr uint32_t kEscapeFromFest = 11;
    const bool keepFog = !mod && (rw(rdram, 0x80130B70u) == kEscapeFromFest);
    const auto reach = s_env ? s_env->fogReach : (keepFog ? rs64env::FogReach::Thin : rs64env::FogReach::Auto);

    rs64_level_fog_reach((int)reach);

    s_level_frac = frac;
    s_level_reach = reach;
    s_cut_read = 0;
    s_cut_events.clear();
    s_cut_fog_live = false;
}

// The cutscene file playing (0x800B1904) when a cutscene timeline runs, else 0. The pointer is cinematic overlay data, garbage under the mission overlay.
static uint32_t playing_cutscene(uint8_t* rdram)
{

    constexpr int kCinematicOverlay = 2;

    if ((g_active_overlay != kCinematicOverlay) || !rs64_state_in_cinematic() || rs64_crawl_playing())
    {
        return 0;
    }

    const uint32_t cut = rw(rdram, 0x800B1904u);

    return ((cut >= 0x80000000u) && (cut < 0x80800000u)) ? cut : 0;
}

static void read_cut_fog_events(uint8_t* rdram, uint32_t cut)
{

    s_cut_read = cut;
    s_cut_events.clear();

    const uint32_t count = rh(rdram, cut + 0x4Eu);

    for (uint32_t i = 0; i < count; i++)
    {
        const uint32_t e = cut + 0x58u + i * 0x18u;

        if (rw(rdram, e) == 0x18u)
        {
            s_cut_events.push_back({ rw(rdram, e + 4), rw(rdram, e + 8), rw(rdram, e + 12), rw(rdram, e + 16), rw(rdram, e + 20) });
        }
    }

    std::stable_sort(s_cut_events.begin(), s_cut_events.end(), [](const auto& a, const auto& b) { return a.frame < b.frame; });

    if (!s_cut_events.empty())
    {
        fprintf(stderr, "[fog] cutscene %s: %zu fog events\n", rs64_state_cutscene_kind(), s_cut_events.size());
    }
}

// The level's environment.json entry for the playing cutscene, if any.
static const rs64env::CutsceneFog* cutscene_entry()
{

    if (!s_env)
    {
        return nullptr;
    }

    const char* kind = rs64_state_cutscene_kind();
    const char* key = !std::strncmp(kind, "intro", 5) ? "intro" : (!std::strncmp(kind, "outro", 5) ? "extro" : (!std::strncmp(kind, "special", 7) ? "special" : ""));
    const auto it = s_env->cutscenes.find(key);

    return (it != s_env->cutscenes.end()) ? &it->second : nullptr;
}

// Each frame setFog runs: the cutscene's environment.json entry and fog events over the level's fog (colour in a0-a2).
static void apply_cutscene_fog(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t cut = playing_cutscene(rdram);

    // A cutscene's fog start and reach end with it, so the mission after it has the level's.
    if (!cut)
    {

        if (s_cut_fog_live)
        {
            rs64::mips::wf(rdram, 0x80136FBCu, s_level_frac);
            rs64_level_fog_frac(s_level_frac);
            rs64_level_fog_reach((int)s_level_reach);
            s_cut_fog_live = false;
        }

        return;
    }

    if (cut != s_cut_read)
    {
        read_cut_fog_events(rdram, cut);
    }

    const rs64env::CutsceneFog* entry = cutscene_entry();

    if (!entry && s_cut_events.empty())
    {
        return;
    }

    rs64env::FogState fog = { { (uint8_t)ctx->r4, (uint8_t)ctx->r5, (uint8_t)ctx->r6 }, s_level_reach, s_level_frac };

    if (entry)
    {
        fog = rs64env::applyCutsceneFog(fog, *entry);
    }

    // The cutscene frame (0x800B0B28) plus the part of the next one its clock (0x800B0B2C, seconds, at the file's fps) has run, so blends move every rendered frame.
    const float frame = (float)rw(rdram, 0x800B0B28u);
    const float clock = rs64::mips::rf(rdram, 0x800B0B2Cu) * rs64::mips::rf(rdram, cut + 0x54u);

    fog = rs64env::sampleFogEvents(fog, s_cut_events, frame + std::clamp(clock - frame, 0.0f, 1.0f));

    ctx->r4 = fog.rgb[0];
    ctx->r5 = fog.rgb[1];
    ctx->r6 = fog.rgb[2];

    rs64::mips::wf(rdram, 0x80136FBCu, fog.start);
    rs64_level_fog_frac(fog.start);
    rs64_level_fog_reach((int)fog.reach);
    s_cut_fog_live = true;
}

extern "C" int rs64_level_has_clouds(void)
{
    return s_env_clouds ? 1 : 0;
}

// loadPlayerStartPosition, after it set the flight area from the map edges and the start record's one inset: a level's own inset per side.
extern "C" void rs64_env_flight_bounds(uint8_t* rdram)
{

    if (!s_env || !s_env->hasBounds)
    {
        return;
    }

    constexpr uint32_t kGrid = 0x80136DC0u;
    constexpr uint32_t kBounds = 0x8010B790u;
    const float minX = rs64::mips::rf(rdram, kGrid + 0x20) + s_env->bounds[0];
    const float maxX = rs64::mips::rf(rdram, kGrid + 0x24) - s_env->bounds[1];
    const float minZ = rs64::mips::rf(rdram, kGrid + 0x2C) + s_env->bounds[2];
    const float maxZ = rs64::mips::rf(rdram, kGrid + 0x30) - s_env->bounds[3];

    rs64::mips::wf(rdram, kBounds, minX);
    rs64::mips::wf(rdram, kBounds + 0x4, maxX);
    rs64::mips::wf(rdram, kBounds + 0x8, minZ);
    rs64::mips::wf(rdram, kBounds + 0xC, maxZ);
}

// initGridLayerFromLevelData: on is 1 where it sets the water level (0x801375C0), which it leaves stale on a map without water.
extern "C" void rs64_water_level_set(int on)
{
    s_level_water = (on != 0);
}

// Around the player craft's ground and hover tests only, so walkers and other units keep the real ground under the water.
extern "C" void rs64_water_probe(int on)
{
    s_water_probe = (on != 0) && s_solid_water && s_level_water;
}

// The water surface's world height: the water level (0x801375C0, heightmap units) through the terrain grid's height scale and offset.
static float water_world_y(uint8_t* rdram)
{

    constexpr uint32_t kGrid = 0x80136DC0u;
    const float scale = rs64::mips::rf(rdram, kGrid + 0x10) / 256.0f;

    return (float)(int32_t)rw(rdram, 0x801375C0u) * scale + rs64::mips::rf(rdram, kGrid + 0x18);
}

// sampleTerrainAtNpcPosition before its hit check: s4 the start, s3 the motion, f8 the nearest ground hit as a fraction of the motion.
extern "C" void rs64_water_swept(uint8_t* rdram, recomp_context* ctx)
{

    s_water_hit = false;

    if (!s_water_probe)
    {
        return;
    }

    const float y0 = rs64::mips::rf(rdram, (uint32_t)ctx->r20 + 0x4u);
    const float dy = rs64::mips::rf(rdram, (uint32_t)ctx->r19 + 0x4u);
    const float t = rs64env::waterHitFraction(y0, dy, water_world_y(rdram), ctx->f8.fl);

    s_water_hit = t < ctx->f8.fl;
    ctx->f8.fl = t;
}

// sampleTerrainAtNpcPosition on a hit, its out record (s5: +0 position, +0xC normal) filled from the ground there: the water surface instead.
extern "C" void rs64_water_swept_out(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t out = (uint32_t)ctx->r21;

    if (!s_water_hit || (out == 0))
    {
        return;
    }

    rs64::mips::wf(rdram, out + 0x4u, water_world_y(rdram));
    rs64::mips::wf(rdram, out + 0xCu, 0.0f);
    rs64::mips::wf(rdram, out + 0x10u, rs64::mips::rf(rdram, 0x8003C7E8u));
    rs64::mips::wf(rdram, out + 0x14u, 0.0f);
}

// sampleTerrainSurfaceAtWorldXz return: f0 is the ground's world height and a3 its out record (+4 the height); lift both to the water.
extern "C" void rs64_water_ground(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_water_probe)
    {
        return;
    }

    const float water = water_world_y(rdram);

    if (ctx->f0.fl <= water)
    {
        return;
    }

    ctx->f0.fl = water;

    if ((uint32_t)ctx->r7 != 0)
    {
        rs64::mips::wf(rdram, (uint32_t)ctx->r7 + 0x4u, water);
    }
}

// setFog entry: a0-a2 are the fog colour.
extern "C" void rs64_env_fog_color(uint8_t* rdram, recomp_context* ctx)
{

    if (s_env && s_env->fogColor.set)
    {
        ctx->r4 = s_env->fogColor.rgb[0];
        ctx->r5 = s_env->fogColor.rgb[1];
        ctx->r6 = s_env->fogColor.rgb[2];
    }

    apply_cutscene_fog(rdram, ctx);
}

// A sky horizon segment's four vertex colours (RGBA at +0x14..+0x20): the level's fog bytes and the level table's fog colour; the alpha stays.
extern "C" void rs64_env_horizon_color(uint8_t* rdram, uint32_t segment)
{

    if (!s_env || !s_env->fogColor.set)
    {
        return;
    }

    for (uint32_t at : { segment + 0x14u, segment + 0x18u, segment + 0x1Cu, segment + 0x20u })
    {
        for (uint32_t k = 0; k < 3; k++)
        {
            wb(rdram, at + k, s_env->fogColor.rgb[k]);
        }
    }
}

// setFrameLevelStateBytes calls that pass the level's fog bytes: a0-a2 are the clear colour.
extern "C" void rs64_env_clear_color(recomp_context* ctx)
{

    if (s_env && s_env->fogColor.set)
    {
        ctx->r4 = s_env->fogColor.rgb[0];
        ctx->r5 = s_env->fogColor.rgb[1];
        ctx->r6 = s_env->fogColor.rgb[2];
    }
}

// Where the sky object's per-level cases rejoin ($s2 = the object): loads the cloud sheets for a level that asks for them, then tints them.
extern "C" void rs64_env_clouds_load(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_env || !s_env->clouds)
    {
        return;
    }

    constexpr uint32_t kCloudBlock = 0xF00u;
    constexpr uint32_t kMaterials = 0x26DCu;
    constexpr uint32_t kMaterialStride = 0x28u;
    constexpr uint32_t kMaterialCount = 14u;
    const uint32_t obj = (uint32_t)ctx->r18;

    if (!rw(rdram, obj + kCloudBlock)) rs64::mips::mips_call(rdram, ctx, 0x8005A120u, { obj });

    const uint32_t block = rw(rdram, obj + kCloudBlock);

    if (!block || !s_env->cloudTint.set)
    {
        return;
    }

    for (uint32_t i = 0; i < kMaterialCount; i++)
    {
        for (uint32_t c = 0; c < 3; c++) wb(rdram, block + kMaterials + i * kMaterialStride + c, s_env->cloudTint.rgb[c]);
    }
}

// Cloud sheet update entry ($a2 = the sky object, stack word 4 = camera position): drifts the layers on the wind and holds them around the level's altitude.
extern "C" void rs64_env_clouds_tick(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_env || !s_env->clouds)
    {
        return;
    }

    const uint32_t block = rw(rdram, (uint32_t)ctx->r6 + 0xF00u);

    if (!block)
    {
        return;
    }

    constexpr uint32_t kLayers = 0x2BB0u;
    constexpr uint32_t kLayerStride = 0x38u;
    static constexpr float kLayerY[4] = { 5.0f, -5.0f, 15.0f, -15.0f };

    // shortcut: a fixed 1/30 s per update (the game's cap); read the frame dt if 60 fps logic ever lands.
    constexpr float kFrame = 1.0f / 30.0f;
    const uint32_t cam = rw(rdram, (uint32_t)ctx->r29 + 0x10u);

    for (uint32_t i = 0; i < 4; i++)
    {
        const uint32_t layer = block + kLayers + i * kLayerStride;
        const float scale = rs64::mips::rf(rdram, layer + 4);

        rs64::mips::wf(rdram, layer + 0x8, rs64::mips::rf(rdram, layer + 0x8) - s_env->windX * scale * kFrame);
        rs64::mips::wf(rdram, layer + 0xC, rs64::mips::rf(rdram, layer + 0xC) - s_env->windZ * scale * kFrame);

        if (s_env->hasAltitude) rs64::mips::wf(rdram, layer, s_env->altitude + kLayerY[i] - rs64::mips::rf(rdram, cam + 4));
    }
}

// Boot: every enabled mod's assets/level/<folder>/rules.txt or rules.json (later mods add to a level's list) and environment.json (the last-loaded mod's is used).
extern "C" void rs64_rules_init()
{

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        if (!recomp::mods::is_mod_enabled(d.mod_id)) continue;

        std::error_code ec;
        const auto levels = recomp::mods::get_mod_filename(d.mod_id) / "assets" / "level";

        for (auto it = std::filesystem::directory_iterator(levels, ec); !ec && it != std::filesystem::directory_iterator(); it.increment(ec))
        {
            std::ifstream env_file(it->path() / "environment.json", std::ios::binary);

            if (env_file)
            {
                std::vector<std::string> env_errors;
                const auto env = rs64env::parseEnvironment(std::string((std::istreambuf_iterator<char>(env_file)), std::istreambuf_iterator<char>()), env_errors);

                for (const auto& e : env_errors) fprintf(stderr, "[environment] %s %s: %s\n", d.mod_id.c_str(), it->path().filename().string().c_str(), e.c_str());

                s_env_by_folder[it->path().filename().string()] = env;
            }

            std::ifstream packages(it->path() / "packages.json", std::ios::binary);

            if (packages)
            {
                std::vector<std::string> package_errors;
                auto& known = s_packages_by_folder[it->path().filename().string()];

                for (const auto& level : rs64rules::parsePackages(std::string((std::istreambuf_iterator<char>(packages)), std::istreambuf_iterator<char>()), package_errors))
                {
                    if (std::find(known.begin(), known.end(), level) == known.end())
                    {
                        known.push_back(level);
                    }
                }

                for (const auto& e : package_errors) fprintf(stderr, "[packages] %s %s: %s\n", d.mod_id.c_str(), it->path().filename().string().c_str(), e.c_str());
            }

            // rules.txt is the script form; a mod folder that has both uses it.
            const std::string folder = it->path().filename().string();
            std::ifstream script(it->path() / "rules.txt", std::ios::binary);
            std::ifstream json(it->path() / "rules.json", std::ios::binary);

            if (!script && !json) continue;

            if (script && json) fprintf(stderr, "[rules] %s %s: rules.txt used, rules.json ignored\n", d.mod_id.c_str(), folder.c_str());

            std::ifstream& in = script ? script : json;
            const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
            std::vector<std::string> errors;
            std::vector<std::string> removes;
            auto rules = script ? rs64rules::parseScript(text, errors, &removes) : rs64rules::parseRules(text, errors);
            auto& removed = s_removes_by_folder[folder];

            removed.insert(removed.end(), removes.begin(), removes.end());

            for (const auto& e : errors) fprintf(stderr, "[rules] %s %s: %s\n", d.mod_id.c_str(), folder.c_str(), e.c_str());

            fprintf(stderr, "[rules] %s: %zu rules for %s\n", d.mod_id.c_str(), rules.size(), folder.c_str());

            auto& list = s_rules_by_folder[folder];
            list.insert(list.end(), rules.begin(), rules.end());
        }

        // A new ship's rules, assets/pl_crafts/<ship>_rules.txt: run with the level's while that ship flies.
        const auto crafts = recomp::mods::get_mod_filename(d.mod_id) / "assets" / "pl_crafts";

        ec.clear();

        for (auto it = std::filesystem::directory_iterator(crafts, ec); !ec && it != std::filesystem::directory_iterator(); it.increment(ec))
        {
            const std::string name = it->path().filename().string();
            constexpr const char* kShipRules = "_rules.txt";

            if (name.size() <= std::strlen(kShipRules) || name.compare(name.size() - std::strlen(kShipRules), std::string::npos, kShipRules) != 0) continue;

            std::ifstream in(it->path(), std::ios::binary);
            const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
            const std::string ship = name.substr(0, name.size() - std::strlen(kShipRules));
            std::vector<std::string> errors;
            auto rules = rs64rules::parseScript(text, errors);

            for (const auto& e : errors) fprintf(stderr, "[rules] %s ship %s: %s\n", d.mod_id.c_str(), ship.c_str(), e.c_str());

            fprintf(stderr, "[rules] %s: %zu rules for ship %s\n", d.mod_id.c_str(), rules.size(), ship.c_str());

            auto& list = s_rules_by_folder[kShipRulesPrefix + ship];
            list.insert(list.end(), rules.begin(), rules.end());
        }
    }
}

// loadDatFile, after the level's own packages: other levels' packages the mod asked for, so its placed objects find their models. fp = the level's asset folder.
extern "C" void rs64_load_level_packages(uint8_t* rdram, recomp_context* ctx)
{

    const char* mod = rs64_mod_levels_current_folder();
    const auto found = s_packages_by_folder.find(rs64rules::rulesFolder(mod ? mod : "", (int)rw(rdram, 0x80130B70u)));

    if (found == s_packages_by_folder.end())
    {
        return;
    }

    constexpr uint32_t kPackageName = RS64_HR_PACKAGE_NAME;
    constexpr uint32_t kModelTable = 0x80136FB0u;
    std::string folder;

    for (uint32_t a = (uint32_t)ctx->r30; rb(rdram, a) && folder.size() < 0x80; a++) folder.push_back((char)rb(rdram, a));

    folder.resize(folder.rfind('/') == std::string::npos ? 0 : folder.rfind('/') + 1);

    for (const auto& level : found->second)
    {
        const std::string path = (folder + level + "/opkg").substr(0, 0xFF);

        for (size_t i = 0; i <= path.size(); i++) wb(rdram, kPackageName + (uint32_t)i, i < path.size() ? (uint8_t)path[i] : 0);

        fprintf(stderr, "[packages] loading %s\n", path.c_str());
        rs64::mips::mips_call(rdram, ctx, 0x8005645Cu, { kPackageName, kModelTable, 1u, 0u });
    }
}

// Mission start (initMission): the level's rules start on the first mission frame, once its DAT is loaded to check names against.
extern "C" void rs64_rules_mission_start(uint8_t* rdram)
{

    const char* mod = rs64_mod_levels_current_folder();

    set_crawl_playing(0);
    s_playing_crawl = nullptr;
    s_rules_folder = rs64rules::rulesFolder(mod ? mod : "", (int)rw(rdram, 0x80130B70u));
    const std::string ship = rs64_ships_flying_id();

    s_rules_pending = s_rules_by_folder.count(s_rules_folder) != 0 || (!ship.empty() && s_rules_by_folder.count(kShipRulesPrefix + ship) != 0);
    s_rules_elapsed = 0;
    s_rules.reset({}, [](const std::string&) { return true; });
    s_mission_running = true;
    s_spawned = 0;
    s_mission_ready_pending = true;

    // A message or mod event from the last mission does not carry into this one.
    s_message_text.clear();
    s_message_left = 0;
    rs64::host::take_rule_events();
}

// Each mission frame (runInMissionFrame).
extern "C" void rs64_rules_frame(uint8_t* rdram, recomp_context* ctx)
{

    if (s_rules_pending)
    {
        s_rules_pending = false;

        const auto known = [&](const std::string& n) { return level_object(rdram, ctx, n) != 0; };
        const auto known_mod = [](const std::string& n) { return rs64::host::has_rule_condition(n.c_str()); };

        // The flying ship's own rules join the level's.
        auto rules = s_rules_by_folder[s_rules_folder];
        const std::string ship = rs64_ships_flying_id();
        const auto shipRules = ship.empty() ? s_rules_by_folder.end() : s_rules_by_folder.find(kShipRulesPrefix + ship);

        if (shipRules != s_rules_by_folder.end()) rules.insert(rules.end(), shipRules->second.begin(), shipRules->second.end());

        // A rule "as stock_<id>" replaces a stock mission rule and runs with them (stock_rules_init), not here.
        std::erase_if(rules, [](const rs64rules::Rule& r) { return r.id.rfind("stock_", 0) == 0; });

        for (const auto& e : s_rules.reset(rules, known, own_objectives() != nullptr, known_mod)) {
            fprintf(stderr, "[rules] %s: %s; skipped\n", s_rules_folder.c_str(), e.c_str());
        }
    }

    if (s_mission_ready_pending)
    {
        s_mission_ready_pending = false;
        rs64_hook_event(RS64_HOOK_MISSION_READY, rdram, ctx, 0, 0, 0);
    }

    // This frame's share of a 30 Hz step, so timers keep game time with 60 FPS Gameplay on.
    const float dt = rs64_rate_scale() / 30.0f;

    s_rules_elapsed += dt;

    if (s_message_left > 0 && (s_message_left -= dt) <= 0) s_message_text.clear();

    const auto facts = rules_facts(rdram, ctx);

    for (const auto& [name, object] : rs64::host::take_rule_events()) s_rules.event({ rs64rules::When::Custom, object, "", name });

    s_rules.tick(dt, s_rules_elapsed, facts);
    rules_run(rdram, ctx);
}

// applyDatObjectiveTriggerEffect past its gates (a0 = the trigger item, a1 = 1 entering / 0 leaving).
extern "C" void rs64_rules_area(uint8_t* rdram, recomp_context* ctx, uint32_t item, uint32_t enter)
{

    const uint32_t name = (item & 0xFF800000u) == 0x80000000u ? rw(rdram, item + 0x0C) : 0;

    if ((name & 0xFF800000u) != 0x80000000u) return;

    s_rules.event({ enter ? rs64rules::When::Enter : rs64rules::When::Leave, rstr(rdram, name, 255) });
    rs64_hook_event(RS64_HOOK_AREA_CROSSED, rdram, ctx, item, enter ? 1u : 0u, name);
}

// A path event as an NPC reaches it (updateNpcEffectIntensity entry, a1 = the event's DAT record), by the event's name.
extern "C" void rs64_rules_path(uint8_t* rdram, recomp_context* ctx, uint32_t item)
{

    const uint32_t name = (item & 0xFF800000u) == 0x80000000u ? rw(rdram, item + 0x0C) : 0;

    if ((name & 0xFF800000u) != 0x80000000u) return;

    s_rules.event({ rs64rules::When::PathPoint, rstr(rdram, name, 255) });
    rs64_hook_event(RS64_HOOK_PATH_POINT, rdram, ctx, item, name, 0);
}

// A unit's death effect (before datItemSetObjectiveBooleanCount at 0x8006D6F0 / 0x80078CC8, v1 = its DAT record).
extern "C" void rs64_rules_destroyed(uint8_t* rdram, recomp_context* ctx)
{

    const uint32_t item = (uint32_t)ctx->r3, name = (item & 0xFF800000u) == 0x80000000u ? rw(rdram, item + 0x0C) : 0;

    if ((name & 0xFF800000u) != 0x80000000u) return;

    s_rules.event({ rs64rules::When::Destroyed, rstr(rdram, name, 255) });
    rs64_hook_event(RS64_HOOK_UNIT_DESTROYED, rdram, ctx, item, name, 0);
}

// getVoiceText entry (a0 = the text id) and before its return (0x80055A10, the text decrypted into voiceTxtString 0x80138E90):
// while a message shows, the blank line's text is the message.
extern "C" void rs64_rules_voice_text_id(recomp_context* ctx)
{
    s_message_text_id = (uint32_t)ctx->r4;
}

extern "C" void rs64_rules_voice_text(uint8_t* rdram)
{

    if (s_message_text.empty() || s_message_text_id != 0) return;

    wstr(rdram, rs64::ls::relocated(0x80138E90u), s_message_text);
}

static void rules_objective(uint8_t* rdram, recomp_context* ctx, int done, int index)
{

    s_rules.event({ done ? rs64rules::When::ObjectiveDone : rs64rules::When::ObjectiveFailed, "", "", "", index });
    rs64_hook_event(RS64_HOOK_OBJECTIVE_STATE, rdram, ctx, (uint32_t)index, done ? 1u : 0u, 0);
}

// checkComplexObjectives entry ($f12 = frame time): green each objective as it completes, then end the mission through the game's
// own setters (fail 0x800C7738 wins over success 0x800C776C). Returns 1 to skip the template's checks.
extern "C" int rs64_mod_levels_objectives_tick(uint8_t* rdram, recomp_context* ctx)
{

    const auto* objs = own_objectives();

    // The stock rules' every frame block runs where the script's per-frame check did.
    if (!objs && s_stock_on)
    {
        stock_executor(rdram, ctx);
        s_stock.tickFrame(ctx->f12.fl, rules_facts(rdram, ctx));

        return 1;
    }

    if (!objs) return 0;

    s_obj_elapsed += ctx->f12.fl;
    int32_t counts[128];
    uint8_t flags[128];
    const uint32_t c = rs64::ls::relocated(0x80138060u), f = rs64::ls::relocated(0x801388A0u);

    for (uint32_t i = 0; i < 128; i++) {
        counts[i] = (int32_t)rw(rdram, c + i * 4u);
        flags[i] = rb(rdram, f + i);
    }

    auto st = rs64levels::evaluateObjectives(*objs, counts, flags, s_obj_elapsed);
    unsigned completing = 0;

    for (uint32_t i = 0; i < objs->size(); i++)
    {
        const auto g = (*objs)[i].goal;

        if (g != rs64levels::Goal::Protect && g != rs64levels::Goal::TimeLimit) completing |= 1u << i;
    }

    // Level rules can complete or fail an objective themselves.
    st.done |= s_obj_forced_done;
    st.failed |= s_obj_forced_failed;
    st.fail = st.failed != 0;
    st.success = !st.fail && completing && (st.done & completing) == completing;

    if (st.success) st.done = (1u << objs->size()) - 1;

    for (uint32_t i = 0; i < objs->size(); i++)
    {
        if ((st.done & ~s_obj_done) & (1u << i)) rules_objective(rdram, ctx, 1, (int)i + 1);

        if ((st.failed & ~s_obj_failed) & (1u << i)) rules_objective(rdram, ctx, 0, (int)i + 1);
    }

    // The outcome first: its setter resets speech playback, so a callout queued before it in the same frame would be dropped.
    if (st.fail) rs64::mips::mips_call(rdram, ctx, 0x800C7738u, {});
    else if (st.success) rs64::mips::mips_call(rdram, ctx, 0x800C776Cu, {});

    for (uint32_t i = 0; i < objs->size(); i++)
    {
        if (!((st.done & ~s_obj_done) & (1u << i))) continue;

        rs64::mips::mips_call(rdram, ctx, 0x800C76B0u, { i + 1 });

        const auto g = (*objs)[i].goal;

        if (g != rs64levels::Goal::Protect && g != rs64levels::Goal::TimeLimit) objective_callout(rdram, ctx, i);
    }

    s_obj_done |= st.done;

    for (uint32_t i = 0; i < objs->size(); i++)
    {
        if ((st.failed & ~s_obj_failed) & (1u << i)) objective_callout(rdram, ctx, i);
    }

    s_obj_failed |= st.failed;

    return 1;
}

// calculateFriendliesSaved entry: a level with its own objectives counts none. Returns 1 to skip the template's count.
// checkObjectiveHandles entry ($f12 = frame time): the stock rules' watchers and timed runs, where the script's handlers were polled.
extern "C" void rs64_stock_rules_watch(uint8_t* rdram, recomp_context* ctx)
{

    if (!s_stock_on) return;

    const float dt = ctx->f12.fl;

    s_stock_elapsed += dt;
    stock_executor(rdram, ctx);
    s_stock.tickWatchers(dt, s_stock_elapsed, rules_facts(rdram, ctx));
}

// ROGUESQ_LOG_MISSION=1: one line per mission-script call (a flag set, a voice line, a camera cut, ...) with the recording's frame, so a
// stock run and a stock-rules run of the same recording can be compared. args: how many of a0, a1 the call takes.
extern "C" void rs64_mission_log(uint8_t* rdram, recomp_context* ctx, const char* what, int args)
{

    static const bool on = recomp::dbg::env_on("ROGUESQ_LOG_MISSION");

    if (!on) return;

    const uint32_t f = rs64_ls_mission_frame();

    if (std::strcmp(what, "camera") == 0) fprintf(stderr, "[mission] f=%u camera %s\n", f, rstr(rdram, (uint32_t)ctx->r4, 63).c_str());
    else if (std::strcmp(what, "flags") == 0)
    {
        for (uint32_t a = (uint32_t)ctx->r4, k = 0; rb(rdram, a) && k < 128; a++, k++) fprintf(stderr, "[mission] f=%u flag %u %d\n", f, rb(rdram, a), (int32_t)ctx->r5);
    }
    else if (std::strcmp(what, "song") == 0) fprintf(stderr, "[mission] f=%u song %s %d\n", f, rstr(rdram, (uint32_t)ctx->r4, 63).c_str(), (int32_t)ctx->r5);

    // playObjectiveVoiceLine1 is playObjectiveVoiceLine2 with no delay, so both log as "voice <id> <delay>".
    else if (std::strcmp(what, "voice") == 0 && args == 1) fprintf(stderr, "[mission] f=%u voice %d 0\n", f, (int32_t)ctx->r4);
    else if (args == 2) fprintf(stderr, "[mission] f=%u %s %d %d\n", f, what, (int32_t)ctx->r4, (int32_t)ctx->r5);
    else if (args == 1) fprintf(stderr, "[mission] f=%u %s %d\n", f, what, (int32_t)ctx->r4);
    else fprintf(stderr, "[mission] f=%u %s\n", f, what);
}

extern "C" int rs64_mod_levels_objectives_friendlies(uint8_t* rdram, recomp_context* ctx) {

    if (!own_objectives()) return 0;

    rs64::mips::mips_call(rdram, ctx, 0x800C77B0u, { 0 });

    return 1;
}

// Pause list 0x800C2F1C (v0 = the line's text, s4 -> its 0-based index): the level's own objective text.
extern "C" void rs64_mod_levels_objective_text(uint8_t* rdram, recomp_context* ctx)
{

    const auto* objs = own_objectives();

    if (!objs) return;

    const uint32_t i = (uint32_t)(int16_t)MEM_H(0, ctx->r20);

    if (i >= objs->size()) return;

    constexpr uint32_t kObjectiveText = RS64_HR_OBJECTIVE_TEXT;
    wstr(rdram, kObjectiveText + i * 0x40u, rs64levels::menuText((*objs)[i].text).substr(0, 0x3F));
    ctx->r2 = (gpr)(int32_t)(kObjectiveText + i * 0x40u);
}

// SELECT LEVEL medal for the entry at index: a mod entry's own best medal, -1 for a stock entry.
extern "C" int rs64_mod_levels_entry_medal(uint8_t* rdram, uint32_t index)
{

    if (!s_level_select_open) return -1;

    const int i = (int)index - s_level_entries.base;

    return i >= 0 && i < s_level_entries.count ? mod_medals().best(medal_key(current_profile(rdram), s_mod_levels[i])) : -1;
}

// find_manifest_entry: while a mod level plays, a lookup of a template file it ships returns the mod's copy (the name is rewritten
// into kLookupName); returns the name address to use.
extern "C" uint32_t rs64_mod_levels_lookup(uint8_t* rdram, uint32_t name)
{

    if ((s_current_mod_level < 0 && !s_playing_crawl && s_mod_level_files.empty()) || (name & 0xFF800000u) != 0x80000000u) return name;

    const std::string cur = rstr(rdram, name, 255);

    // SOUND TEST: the template's intro is the sound-test mod's cutscene while the test plays, and only then.
    if (rs64::sound_test::active() && (cur == rs64::sound_test::kTemplateCut) && s_mod_level_files.count(rs64::sound_test::kCut))
    {
        wstr(rdram, kLookupName, rs64levels::manifestPath(rs64::sound_test::kCut));

        fprintf(stderr, "[soundtest] %s -> %s\n", cur.c_str(), rs64::sound_test::kCut);

        return kLookupName;
    }

    // A stock level's own sky from a mod, by the level byte the sky loader reads (gGameSettings currentLevel); the medal ceremony forces a sky of its own.
    if (s_current_mod_level < 0 && !s_playing_crawl)
    {
        const std::string sky = rb(rdram, 0x80130B38u) ? std::string() : rs64levels::stockSkyPath(cur, rb(rdram, 0x80130B40u), s_mod_level_files);

        if (sky.empty()) return name;

        wstr(rdram, kLookupName, rs64levels::manifestPath(sky).substr(0, 0xFF));

        fprintf(stderr, "[levels] %s -> %s\n", cur.c_str(), sky.c_str());

        return kLookupName;
    }

    if (s_playing_crawl)
    {
        if (const auto own = rs64levels::crawlAsset(*s_playing_crawl, cur, s_mod_level_files))
        {
            wstr(rdram, kLookupName, rs64levels::manifestPath(*own).substr(0, 0xFF));

            fprintf(stderr, "[crawl] %s -> %s\n", cur.c_str(), own->c_str());

            return kLookupName;
        }
    }

    if (s_current_mod_level < 0) return name;

    const std::string mod = rs64levels::remapPath(cur, s_mod_levels[s_current_mod_level], s_mod_level_files);

    if (mod.empty()) return name;

    wstr(rdram, kLookupName, rs64levels::manifestPath(mod).substr(0, 0xFF));

    fprintf(stderr, "[levels] %s -> %s\n", cur.c_str(), mod.c_str());

    return kLookupName;
}

// The camera.shots service (include/rs64/camera_shots.h), published before mods init.
extern "C" void rs64_camera_shots_register_service() {

    static const rs64_camera_shots svc = {
        RS64_CAMERA_SHOTS_VERSION, (uint32_t)sizeof(rs64_camera_shots),
        [](const char* camera, const char* trigger) {
            if (!camera || !*camera || !trigger || s_remote_shots.size() >= kMaxRemoteShots) return;

            if (!s_shot_queue.remote(s_shot_links, trigger))
            {
                fprintf(stderr, "[shots] %s: %s from the other player already played here\n", s_shot_queue.level().c_str(), trigger);

                return;
            }

            s_remote_shots.push_back(rs64shots::Shot{ camera, false, false, trigger });
        },
        [](rs64_shot_fn fn, void* user) {
            s_shot_listener = fn;
            s_shot_listener_user = user;
        },
    };

    rs64::host::add_service(RS64_CAMERA_SHOTS_SERVICE, &svc);
}
