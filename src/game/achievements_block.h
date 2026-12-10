// When achievements must not count: the host's achievements_blocked flag, read by the retroachievements mod.
#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include <vector>

namespace rs64::ach {

// One mission's state at its start (god mode is rechecked each frame).
struct BlockInput {
    uint32_t passcodes0 = 0;
    uint32_t settings_flags = 0;
    std::vector<std::string> enabled_mods;
    bool mod_level = false;
    bool coop = false;
};

// "" when achievements count, else a short reason for the log.
std::string block_reason(const BlockInput& in);
bool mod_allowed(const std::string& id);

// files: a mod folder's entries (a subfolder ends in /). True when it only brings light presets.
bool light_only(const std::vector<std::string>& files);

// Whether the mod at folder (librecomp's get_mod_filename) leaves achievements counting while it is on.
bool mod_counts(const std::string& id, const std::filesystem::path& folder);

// Blocks for the rest of the process (replays, boot targets, debug cheats, MCP memory writes); the first reason is kept.
void mark_session(const char* reason);
std::string session_reason();

}
