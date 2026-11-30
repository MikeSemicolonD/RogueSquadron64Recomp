// stock_rules_test <rom.z64>: each level's stock mission rules as the game reads them, for test_stock_rules.mjs --cpp to compare with the explorer's.
#include "game/mod_content/stock_rules.h"
#include <cstdio>
#include <fstream>
#include <iterator>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#endif

int main(int argc, char** argv)
{

    if (argc < 2)
    {
        std::fprintf(stderr, "usage: stock_rules_test <rom.z64>\n");
        return 2;
    }

#if defined(_WIN32)
    _setmode(_fileno(stdout), _O_BINARY);
#endif

    std::ifstream in(argv[1], std::ios::binary);
    const std::vector<uint8_t> rom((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());

    if (rs64stock::text(rom, 0).empty())
    {
        std::fprintf(stderr, "stock_rules_test: not a US v1.0 ROM\n");
        return 1;
    }

    for (int level = 0; level <= 20; level++)
    {
        const auto got = rs64stock::read(rom, level);

        std::printf("== lv_%c %s\n%s", level < 10 ? '0' + level : 'a' + level - 10, got.ok ? "ok" : "raw", rs64stock::text(rom, level, false).c_str());
    }

    return 0;
}
