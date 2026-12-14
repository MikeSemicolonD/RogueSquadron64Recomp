#include "video/texture_packs.h"
#include "check.h"
#include <cstdio>
#include <fstream>

namespace fs = std::filesystem;
using namespace rs64::texture_packs;

static void touch(const fs::path& p)
{

    fs::create_directories(p.parent_path());
    std::ofstream(p) << "x";
}

int main() {

    const fs::path root = "tmp_texture_packs_test";

    fs::remove_all(root);

    const fs::path dir = root / "texture_packs";

    touch(dir / "zeta.rtz");
    touch(dir / "Alpha.zip");
    touch(dir / "beta" / "rt64.json");
    touch(dir / "not_a_pack" / "readme.txt");
    touch(dir / "notes.txt");

    // folder_of_packs_sorted_ignoring_case
    {
        const auto packs = list(dir);

        CHECK(packs.size() == 3);
        CHECK(name(packs[0]) == "Alpha.zip");
        CHECK(name(packs[1]) == "beta");
        CHECK(name(packs[2]) == "zeta.rtz");
    }

    // a_pack_lists_itself
    {
        CHECK(list(dir / "zeta.rtz").size() == 1);
        CHECK(list(dir / "beta").size() == 1);
        CHECK(list(dir / "notes.txt").empty());
        CHECK(list(root / "missing").empty());
    }

    // choose_by_saved_name
    {
        const auto packs = list(dir);

        CHECK(choose(packs, std::nullopt) == 0);
        CHECK(choose(packs, std::string("")) == -1);
        CHECK(choose(packs, std::string("zeta.rtz")) == 2);
        CHECK(choose(packs, std::string("gone.rtz")) == 0);
        CHECK(choose({}, std::nullopt) == -1);
    }

    fs::remove_all(root);

    std::printf("texture_packs_test: ok\n");

    return 0;
}
