#pragma once
// Mission frame rate core: a frame's dt becomes a step scale (1 at 30 fps) and a 30 Hz tick for game logic that counts frames.
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace rs64::rate {

struct State {
    float acc = 0.0f;
    float scale = 1.0f;
    bool tick = true;
    bool was_on = false;
};

// Off: every frame is a full 30 Hz step. On: scale = dt in 30 Hz steps, tick fires once per accumulated step.
inline void update(State& s, float dt, bool on)
{

    if (!on) {
        s = State{};
        return;
    }

    if (!s.was_on) {
        s.acc = 0.0f;
    }

    const float steps = dt * 30.0f;

    s.was_on = true;
    s.scale = std::clamp(steps, 0.125f, 3.0f);
    s.acc = std::min(s.acc + steps, 2.0f);
    s.tick = s.acc >= 1.0f - 1e-4f;

    if (s.tick) {
        s.acc -= 1.0f;
    }
}

// Mission logic rate for the TARGET FPS setting. With interpolation the game stays at 30 unless the target is above 60, then 60 and RT64 fills up to the target. Without it every frame is real.
inline int logic_hz(bool interpolation, int target) {
    if (interpolation) {
        return target > 60 ? 60 : 30;
    }

    return std::clamp(target, 30, 240);
}

// Smoothed frame steps only while the host holds the rate: a host that can't shows each frame for as long as it took, and an even step then moves the same on a 33 ms and a 67 ms frame.
// The gap between the two thresholds keeps a host averaging near 1.5 frames from flipping modes, and each flip jolts the step.
inline bool keeps_up(float avg_interval, int hz, bool was_keeping_up) {
    return avg_interval <= (was_keeping_up ? 1.75f : 1.25f) / float(hz);
}

// A per-frame multiplier k applied over `scale` 30 Hz steps.
inline float drag(float k, float scale) {
    return k > 0.0f ? std::pow(k, scale) : k;
}

// The rest of a 1/30 s step the chase camera's drawn position gets above 30 fps, smoothed per camera.
struct CameraStep {
    uint32_t owner = 0;
    float len = 0.0f;
};

// A frame of 1/30 s or longer has no rest but still goes through the smoothing: dropping the step for that one frame shakes the craft on a host running at 30-45 fps.
inline float camera_step(CameraStep& s, uint32_t camera, float speed, float dt)
{

    const float rest = speed * std::max(1.0f / 30.0f - dt, 0.0f);

    if (s.owner != camera) {
        s.owner = camera;
        s.len = rest;
    }

    s.len += (rest - s.len) * (1.0f - drag(0.9f, dt * 30.0f));

    return s.len;
}
}
