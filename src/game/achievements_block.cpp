#include "game/achievements_block.h"

#include <algorithm>
#include <iterator>
#include <mutex>

namespace rs64::ach {

namespace {

// Passcode bits in the cheat word 0x80130B58 and the god-mode bit of 0x80130B4C.
constexpr uint32_t kIGiveUp = 0x400000u;
constexpr uint32_t kToughGuy = 0x1000000u;
constexpr uint32_t kGodMode = 0x00800000u;

// Display, input, language and platform mods, and gameplay-neutral ones. Co-op counts: its mods are here and a session blocks nothing.
constexpr const char* kAllowedMods[] = {
    "display-settings", "controls-menu", "gyro-toggle", "quit-prompt", "touch-layout", "discord-status", "lang-ja", "exhaust-color",
    "larger_object_pool", "atst_crosshair", "long_tow_cable", "multiplayer_native", "steam-relay", "retroachievements", "extra-menu", "sound-test",
    "free_abort", "naboo_unlock", "medal_goals",
    // Retired menu mods that older Linux packages installed and updates leave in place.
    "skip-options", "fullscreen-toggle", "ray-tracing",
};

std::mutex s_mtx;
std::string s_session;

}

bool mod_allowed(const std::string& id)
{

    for (const char* a : kAllowedMods)
    {
        if (id == a) return true;
    }

    return false;
}

std::string block_reason(const BlockInput& in)
{

    if (in.passcodes0 & kIGiveUp) return "cheat IGIVEUP";
    if (in.passcodes0 & kToughGuy) return "cheat TOUGHGUY";
    if (in.settings_flags & kGodMode) return "god mode";
    if (in.mod_level) return "mod level";

    for (const std::string& id : in.enabled_mods)
    {
        if (!mod_allowed(id)) return "mod " + id;
    }

    return "";
}

void mark_session(const char* reason)
{

    std::lock_guard<std::mutex> lk(s_mtx);

    if (s_session.empty() && reason && *reason) s_session = reason;
}

std::string session_reason()
{

    std::lock_guard<std::mutex> lk(s_mtx);

    return s_session;
}

}

namespace rs64::ach {

bool looks_only(const std::vector<std::string>& files)
{

    constexpr const char* kExtras[] = { "mod.json", "thumb.png", "CREDITS.txt", "LICENSE.txt" };
    bool content = false;

    for (const std::string& f : files)
    {
        if (f == "roguesq_lights.json" || f == "lang/") {
            content = true;

            continue;
        }

        if (std::find(std::begin(kExtras), std::end(kExtras), f) == std::end(kExtras)) return false;
    }

    return content;
}

bool mod_counts(const std::string& id, const std::filesystem::path& folder)
{

    if (mod_allowed(id)) return true;

    std::error_code ec;

    if (!std::filesystem::is_directory(folder, ec)) return false;

    std::vector<std::string> files;

    for (const auto& e : std::filesystem::directory_iterator(folder, ec))
    {
        files.push_back(e.path().filename().string() + (e.is_directory() ? "/" : ""));
    }

    return looks_only(files);
}

bool coop_neutral(const std::string& id, const std::filesystem::path& folder)
{
    return id != "larger_object_pool" && id != "long_tow_cable" && mod_counts(id, folder);
}

}
