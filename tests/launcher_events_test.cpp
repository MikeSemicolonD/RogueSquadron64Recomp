#include "game/launcher_events.h"
#include "check.h"
#include "json/json.hpp"
#include <cstdio>
#include <fstream>
#include <set>
#include <string>

using namespace rs64::rl;

static std::set<std::string> names(const std::vector<Event>& v)
{

    std::set<std::string> s;

    for (const Event& e : v)
    {
        s.insert(e.name);
    }

    return s;
}

int main()
{

    // completion and gold
    CHECK(names(mission_events(0, 2, 200, 0)) == std::set<std::string>{ "complete_mos_eisley" });
    CHECK(names(mission_events(0, 3, 200, 0)) == (std::set<std::string>{ "complete_mos_eisley", "gold_mos_eisley" }));
    CHECK(names(mission_events(18, 0, 900, 0)) == std::set<std::string>{ "complete_hoth" });

    // time attacks: whole seconds at the limit count, one over does not
    CHECK(names(mission_events(0, 1, 60, 0)).count("time_mos_eisley") == 1);
    CHECK(names(mission_events(0, 1, 61, 0)).count("time_mos_eisley") == 0);
    CHECK(names(mission_events(8, 1, 40, 0)).count("time_kessel_rescue") == 1);
    CHECK(names(mission_events(8, 1, 41, 0)).count("time_kessel_rescue") == 0);
    CHECK(names(mission_events(4, 1, 50, 0)).count("time_gerrard_v") == 1);
    CHECK(names(mission_events(4, 1, 51, 0)).count("time_gerrard_v") == 0);

    // craft: the right craft on the right level only
    CHECK(names(mission_events(4, 1, 300, 1)).count("craft_ywing_gerrard_v") == 1);
    CHECK(names(mission_events(4, 1, 300, 0)).count("craft_ywing_gerrard_v") == 0);
    CHECK(names(mission_events(15, 1, 300, 0)).count("craft_xwing_calamari") == 1);
    CHECK(names(mission_events(13, 1, 300, 6)).count("craft_tie_sullust") == 1);
    CHECK(names(mission_events(13, 1, 300, 1)).count("craft_tie_sullust") == 0);

    // mod levels and the levels past the story send nothing
    CHECK(mission_events(19, 3, 10, 0).empty());
    CHECK(mission_events(-1, 3, 10, 0).empty());

    // boards: milliseconds, none for Barkesh (1) and Fest (11)
    CHECK(mission_board(16, 79.766f)->id == 17);
    CHECK(mission_board(16, 79.766f)->value == 79766);
    CHECK(!mission_board(1, 50.0f));
    CHECK(!mission_board(11, 50.0f));
    CHECK(!mission_board(19, 50.0f));

    // ranks: each threshold crossed, ones already held are earlier
    CHECK(rank_events(0, 2).empty());
    CHECK(names(rank_events(2, 3)) == std::set<std::string>{ "rank_officer" });
    CHECK(rank_events(2, 3)[0].earlier == false);

    const std::vector<Event> r = rank_events(9, 11);

    CHECK(r.size() == 3);
    CHECK(r[0].name == "rank_officer" && r[0].earlier);
    CHECK(r[1].name == "rank_squad_leader" && r[1].earlier);
    CHECK(r[2].name == "rank_colonel" && !r[2].earlier);
    CHECK(rank_events(15, 15).size() == 4);

    // every event in the list has an emitter here, and nothing is emitted that the list lacks
    std::set<std::string> emitted{ kChickenEvent };

    for (int level = 0; level <= 18; ++level)
    {
        for (int craft = 0; craft <= 8; ++craft)
        {
            for (const Event& e : mission_events(level, 3, 0, craft))
            {
                emitted.insert(e.name);
            }
        }
    }

    for (const Event& e : rank_events(0, 15))
    {
        emitted.insert(e.name);
    }

    std::set<std::string> listed;
    std::set<int> boards;
    std::ifstream in(RS64_ROOT "/recompachievements.json");
    const nlohmann::json list = nlohmann::json::parse(in);

    for (const auto& a : list["achievements"])
    {
        listed.insert(a["event"].get<std::string>());
    }

    for (const auto& b : list["leaderboards"])
    {
        boards.insert(b["id"].get<int>());
    }

    CHECK(emitted == listed);

    for (int level = 0; level <= 18; ++level)
    {
        const std::optional<Board> b = mission_board(level, 1.0f);

        CHECK(b.has_value() == (boards.count(level + 1) == 1));
    }

    std::printf("launcher_events_test: ok\n");

    return 0;
}
