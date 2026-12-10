#pragma once

#include <cstdint>
#include <string>

// RecompLauncher's achievements channel (its docs/SPEC.md): JSON lines to the launcher that started the game, written from that spec.
// Everything is a no-op unless RL_SESSION is set, so a game not started by the launcher pays nothing.
namespace rs64::launcher {
    // Starts the worker when RL_SESSION (or, on Android, the launch intent's RL_SESSION extra) names a session. Once, at startup.
    void start();

    // One presented frame, for the `frame` field.
    void frame_tick();

    void event(const std::string& name, bool earlier);
    void board(int id, int32_t value);
    void save_loaded();

    // Unlocks from now on are Casual; only the first reason of a session is sent.
    void casual(const std::string& reason);

    // The launcher asked for quiet and sent this game's list: it toasts the same achievements itself.
    bool quiet();
}
