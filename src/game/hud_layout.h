// Where the player moved the in-mission HUD: the game's nine 2D elements in the four groups the HUD LAYOUT page edits.
#pragma once

#include <cstdint>

namespace rs64::hud {

enum Group { kRadar, kHealth, kLives, kSecondary, kGroupCount };

// Native pixels (512x448 view, y down) from the element's own spot, and a multiplier on its size.
struct Place {
    float x = 0.0f;
    float y = 0.0f;
    float scale = 1.0f;
};

inline bool is_default(const Place& p) {
    return p.x == 0.0f && p.y == 0.0f && p.scale == 1.0f;
}

// Each group's middle from the screen centre, the point it is resized around.
inline constexpr float kMiddle[kGroupCount][2] = { { 172.4f, -144.0f }, { -191.7f, -167.2f }, { -191.7f, -167.2f }, { -190.8f, 176.5f } };

// The group of the 0x30-byte element at `item` in the handleHUD struct at `hud`, or -1 (the pause dim overlay and everything outside the struct).
inline int group_of(uint32_t hud, uint32_t item)
{

    constexpr uint32_t kFirst = 0x3C;
    constexpr uint32_t kStride = 0x30;
    constexpr int kGroups[] = { -1, kLives, kHealth, kHealth, kSecondary, kSecondary, kSecondary, kRadar, kRadar };
    constexpr uint32_t kCount = sizeof(kGroups) / sizeof(kGroups[0]);

    const uint32_t offset = item - hud - kFirst;

    if (hud == 0 || offset % kStride != 0 || offset / kStride >= kCount)
    {
        return -1;
    }

    return kGroups[offset / kStride];
}

// A coordinate of the group resized around `middle` and moved by `move`.
inline float placed(float at, float middle, float move, float scale) {
    return middle + (at - middle) * scale + move;
}

} // namespace rs64::hud
