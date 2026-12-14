// Finding RT64 texture packs on disk and choosing the one to load.
#pragma once

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <optional>
#include <string>
#include <system_error>
#include <vector>

namespace rs64::texture_packs {

inline std::string lower(std::string s)
{

    for (char& c : s) c = (char)std::tolower((unsigned char)c);

    return s;
}

// A path's file name in UTF-8 (u8string is std::u8string from C++20).
inline std::string name(const std::filesystem::path& p)
{

    const auto s = p.filename().u8string();

    return std::string(s.begin(), s.end());
}

// A pack is a .rtz or .zip file, or a folder with rt64.json at its top.
inline bool is_pack(const std::filesystem::path& p)
{

    std::error_code ec;

    if (std::filesystem::is_directory(p, ec)) return std::filesystem::is_regular_file(p / "rt64.json", ec);

    const std::string ext = lower(p.extension().string());

    return (ext == ".rtz" || ext == ".zip") && std::filesystem::is_regular_file(p, ec);
}

// path itself when it is a pack, else the packs directly inside it, sorted by name ignoring case.
inline std::vector<std::filesystem::path> list(const std::filesystem::path& path)
{

    if (is_pack(path)) return { path };

    std::vector<std::filesystem::path> packs;
    std::error_code ec;

    for (const auto& e : std::filesystem::directory_iterator(path, ec)) {
        if (is_pack(e.path())) packs.push_back(e.path());
    }

    std::sort(packs.begin(), packs.end(), [](const auto& a, const auto& b) {
        return lower(name(a)) < lower(name(b));
    });

    return packs;
}

// The pack to load from a list: saved names one by file name ("" = none); with nothing saved, or a saved pack that is gone, the first. -1 = none.
inline int choose(const std::vector<std::filesystem::path>& packs, const std::optional<std::string>& saved)
{

    if (saved && saved->empty()) return -1;

    for (size_t i = 0; saved && i < packs.size(); ++i) {
        if (name(packs[i]) == *saved) return (int)i;
    }

    return packs.empty() ? -1 : 0;
}

} // namespace rs64::texture_packs
