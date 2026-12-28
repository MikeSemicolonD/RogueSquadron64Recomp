#pragma once
// Which native mod libraries may load: those the game shipped with and those the player approved, by the file's SHA-256.
#include <filesystem>
#include <vector>

namespace rs64::mod_trust {

// Both files hold a line per library, "<sha256> <name>". The shipped list is written by tools/mods/list_libraries.cmake; the other is the player's.
void init(const std::filesystem::path& shipped_list, const std::filesystem::path& approved_list);

// --trust-mods: every library counts as allowed for this run.
void allow_all();

bool allowed(const std::filesystem::path& library);
bool all_allowed(const std::vector<std::filesystem::path>& libraries);

// Remembers these libraries as approved. False when the list could not be saved (they still count for this run).
bool approve(const std::vector<std::filesystem::path>& libraries);

} // namespace rs64::mod_trust
