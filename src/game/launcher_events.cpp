#include "game/launcher_events.h"

#include <cmath>

namespace rs64::rl {

namespace {

constexpr int kStoryLevels = 19;
constexpr int kGoldMedal = 3;

// Event names by level id (0-based), as recompachievements.json spells them.
constexpr const char* kMission[kStoryLevels] = {
    "mos_eisley", "barkesh", "nonnah", "corellia", "gerrard_v", "jade_moon", "construction_yards", "kile_ii", "kessel_rescue", "kessel_prisons",
    "taloraan", "fest", "chandrila", "sullust", "seerdon", "calamari", "beggars_canyon", "death_star", "hoth",
};

struct Special {
    int level;
    int craft;
    uint32_t seconds;
    const char* name;
};

// A craft goal (seconds 0) or a time attack (craft -1, whole seconds at most).
constexpr Special kSpecials[] = {
    { 4, 1, 0, "craft_ywing_gerrard_v" },
    { 15, 0, 0, "craft_xwing_calamari" },
    { 13, 6, 0, "craft_tie_sullust" },
    { 0, -1, 60, "time_mos_eisley" },
    { 8, -1, 40, "time_kessel_rescue" },
    { 4, -1, 50, "time_gerrard_v" },
};

struct Rank {
    int rank;
    const char* name;
};

constexpr Rank kRanks[] = { { 3, "rank_officer" }, { 7, "rank_squad_leader" }, { 11, "rank_colonel" }, { 15, "rank_supreme_allied_commander" } };

}

std::vector<Event> mission_events(int level, int medal, uint32_t seconds, int craft)
{

    std::vector<Event> out;

    if (level < 0 || level >= kStoryLevels) return out;

    out.push_back({ std::string("complete_") + kMission[level] });

    if (medal == kGoldMedal) out.push_back({ std::string("gold_") + kMission[level] });

    for (const Special& s : kSpecials)
    {
        if (s.level != level) continue;

        const bool met = s.craft >= 0 ? craft == s.craft : seconds <= s.seconds;

        if (met) out.push_back({ s.name });
    }

    return out;
}

std::optional<Board> mission_board(int level, float clock_seconds)
{

    // Barkesh and Fest are escorts whose length the script fixes, so they have no board.
    if (level < 0 || level >= kStoryLevels || level == 1 || level == 11) return std::nullopt;

    return Board{ level + 1, (int32_t)std::lround(clock_seconds * 100.0f) };
}

std::vector<Event> rank_events(int rank_before, int rank_after)
{

    std::vector<Event> out;

    for (const Rank& r : kRanks)
    {
        if (r.rank <= rank_after) out.push_back({ r.name, r.rank <= rank_before });
    }

    return out;
}

}
