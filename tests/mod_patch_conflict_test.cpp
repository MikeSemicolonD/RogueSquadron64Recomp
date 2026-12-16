// A shipped .nrm mod's RECOMP_PATCH fails to load when rogue_squadron.toml hooks or patches the same function: such a mod needs RECOMP_FORCE_PATCH.
#include "check.h"
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <regex>
#include <set>
#include <string>

namespace fs = std::filesystem;

int main(int argc, char** argv)
{

    CHECK(argc == 2);

    const fs::path root = argv[1];
    std::set<std::string> base_patched;
    std::ifstream toml(root / "rogue_squadron.toml");
    const std::regex func_line(R"(^func\s*=\s*"(\w+)\")");
    std::smatch m;

    for (std::string line; std::getline(toml, line);) {
        if (std::regex_search(line, m, func_line)) base_patched.insert(m[1]);
    }

    CHECK(!base_patched.empty());

    const std::regex patch_line(R"(^RECOMP_PATCH\s[^(]*?(\w+)\s*\()");
    int patches = 0;
    int conflicts = 0;

    for (const auto& entry : fs::recursive_directory_iterator(root / "mods")) {
        if (entry.path().extension() != ".c" || entry.path().parent_path().filename() != "src") continue;

        std::ifstream src(entry.path());

        for (std::string line; std::getline(src, line);) {
            if (!std::regex_search(line, m, patch_line)) continue;

            ++patches;

            if (base_patched.count(m[1])) {
                std::fprintf(stderr, "%s: RECOMP_PATCH %s conflicts with a patch in rogue_squadron.toml\n", entry.path().string().c_str(), m[1].str().c_str());
                ++conflicts;
            }
        }
    }

    CHECK(patches > 0);
    CHECK(conflicts == 0);
    std::printf("mod_patch_conflict_test: all passed (%d patches)\n", patches);
    return 0;
}
