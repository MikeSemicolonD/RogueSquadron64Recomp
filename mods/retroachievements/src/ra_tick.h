// rc_client_do_frame runs once per 1/30 s of game time: sets count frames at the game's own 30 Hz, so a 60 fps logic rate must not halve a "hold for N frames" rule.
#pragma once

namespace rs64::ra {

struct Tick {
    double acc = 0;

    bool step(double frame_seconds)
    {

        constexpr double kGameFrame = 1.0 / 30;

        acc += frame_seconds;

        if (acc + 1e-4 < kGameFrame) return false;

        acc -= kGameFrame;

        return true;
    }
};

}
