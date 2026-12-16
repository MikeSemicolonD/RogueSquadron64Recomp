// RecompLauncher achievements: which named events (recompachievements.json) a debrief or a kill sends. Pure, so the table is unit tested.
#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace rs64::rl {

constexpr const char* kChickenEvent = "chicken_10_kills";
constexpr int kChickenLevel = 20;
constexpr int kChickenKills = 10;

struct Event {
    std::string name;

    // The save already had it (a rank reached before this debrief).
    bool earlier = false;
};

struct Board {
    int id = 0;
    int32_t value = 0;
};

// A finished story mission (levels 0-18): its completion, gold (medal 3), craft and time-attack events. seconds is the debrief's whole seconds.
std::vector<Event> mission_events(int level, int medal, uint32_t seconds, int craft);

// The speedrun board for the level (id = level + 1; none for Barkesh and Fest), the f32 mission clock in seconds as milliseconds (the board format is "millisecs").
std::optional<Board> mission_board(int level, float clock_seconds);

// Every rank event at or below rank_after; those at or below rank_before are earlier.
std::vector<Event> rank_events(int rank_before, int rank_after);

}
