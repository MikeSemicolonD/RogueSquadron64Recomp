// The HUD drawing calls of the mod host API: the parts that need only RDRAM and arithmetic.
#pragma once

#include "util/rdram_words.h"
#include <cmath>
#include <cstdint>
#include <string>

namespace rs64::hud {

inline bool in_ram(uint32_t address, uint32_t end = 0xA0000000u) {
    return address >= 0x80000000u && address < end;
}

// The mission camera (the way the game projects its crosshair): a row-major 3x3 with the translation after it, the vertical field of view, near plane and view size.
struct Camera {
    float m[12];
    float fov_degrees;
    float near_plane;
    float width;
    float height;
};

// `pos` on the 512x448 HUD, from the screen center with y down. False behind the near plane.
inline bool project(const Camera& c, const float pos[3], float out[2])
{

    const float* m = c.m;
    const float x = m[0] * pos[0] + m[1] * pos[1] + m[2] * pos[2] + m[9];
    const float y = m[3] * pos[0] + m[4] * pos[1] + m[5] * pos[2] + m[10];
    const float z = m[6] * pos[0] + m[7] * pos[1] + m[8] * pos[2] + m[11];

    if (!(z > c.near_plane) || !(z > 0.0f) || !(c.fov_degrees > 0.0f)) return false;

    const float half_fov = c.fov_degrees * 3.14159265f / 360.0f;
    const float cot = std::cos(half_fov) / std::sin(half_fov);

    out[0] = (c.width * 0.5f) * (x * cot / z) * 0.75f;
    out[1] = (c.height * 0.5f) * (y * cot / z);

    return true;
}

// Which of one font's shared text lines each id draws on.
struct Lines {
    static constexpr int kMax = 12;

    struct Line {
        std::string id;
        std::string text;
        int spacing = 0;
        uint32_t frame = 0;
        uint32_t element = 0;
        float x = 0.0f;
        int align = 0;
    };

    Line lines[kMax];
    int count = 0;
    uint32_t frame = 1;

    // A mission font with `n` empty lines: nothing laid out before counts any more.
    void reset(int n)
    {

        *this = Lines();
        count = n;
    }

    // The id's line for this frame, or -1: it was already drawn this frame, or every line belongs to an id drawn this frame or the last one.
    int take(const std::string& id)
    {

        int free_line = -1;

        for (int i = 0; i < count; ++i)
        {
            if (lines[i].id == id && lines[i].frame != 0)
            {
                if (lines[i].frame == frame) return -1;

                lines[i].frame = frame;

                return i;
            }

            if (free_line < 0 && (lines[i].frame == 0 || lines[i].frame + 1 < frame)) free_line = i;
        }

        if (free_line >= 0)
        {
            lines[free_line].id = id;
            lines[free_line].frame = frame;
        }

        return free_line;
    }
};

// A 2x2 purple dot on the radar around `center`, plotted like placeRadarDots so the game's next restore removes it. False outside the radar's window or with its 64 dots used.
// The 64x64 CI4 image is at radar+0; each dot backs up {u16 index, 4 bytes} at radar+0xC38 + 6n, with the count at radar+0xDB8.
inline bool plot_radar_dot(uint8_t* rdram, uint32_t radar, uint32_t center, const float pos[3])
{

    using namespace rs64::mips;

    const uint32_t n = rh(rdram, radar + 0xDB8u);

    if (n >= 64) return false;

    const float k = rf(rdram, 0x800A67CCu);
    const float half = rf(rdram, 0x800A67D0u);
    const float c = rf(rdram, 0x800A67D4u);
    const float cx = 2.0f * rf(rdram, center) * k;
    const float cz = 2.0f * rf(rdram, center + 8u) * k;
    const float fx = 2.0f * pos[0] * k - c;
    const float fz = 2.0f * pos[2] * k - c;

    // A position from a mod may be anything; far outside the map would overflow the casts.
    if (!(std::fabs(fx) < 1e6f) || !(std::fabs(fz) < 1e6f)) return false;

    const int px = (int)fx;
    const int pz = (int)fz;

    if (!((int)(cx - half) < px && px < (int)(cx + half) && (int)(cz - half) < pz && pz < (int)(cz + half))) return false;

    const uint32_t idx = (uint32_t)(((px & 0x3F) >> 1) + ((pz & 0x3F) << 5));
    const uint32_t cells[4] = {idx, (idx + 1u) & 0x7FFu, (idx + 0x20u) & 0x7FFu, (idx + 0x21u) & 0x7FFu};
    const uint32_t backup = radar + 0xC38u + 6u * n;

    wh(rdram, backup, (uint16_t)idx);

    for (uint32_t i = 0; i < 4; ++i) {
        wb(rdram, backup + 2u + i, rb(rdram, radar + cells[i]));
    }

    // Palette index 15 is the only one the radar never uses (0-11 are the map's greys, 12-14 red, green and blue): purple in its three palettes of 16 RGB entries.
    constexpr uint8_t kPurple = 0xF;

    for (uint32_t palette : {0x80109FF8u, 0x8010A028u, 0x8010A058u}) {
        wb(rdram, palette + 3u * kPurple, 0xD0);
        wb(rdram, palette + 3u * kPurple + 1u, 0x00);
        wb(rdram, palette + 3u * kPurple + 2u, 0xFF);
    }

    auto put = [&](uint32_t cell, bool high) {
        const uint8_t v = rb(rdram, radar + cell);
        wb(rdram, radar + cell, high ? (uint8_t)((v & 0x0F) | (kPurple << 4)) : (uint8_t)((v & 0xF0) | kPurple));
    };

    const bool odd = (px & 1) != 0;

    put(cells[0], !odd);
    put(cells[odd ? 1 : 0], odd);
    put(cells[2], !odd);
    put(cells[odd ? 3 : 2], odd);
    wh(rdram, radar + 0xDB8u, (uint16_t)(n + 1));

    return true;
}

// The host API's hud_text, hud_box, hud_world_to_screen and hud_radar_dot (hud_draw.cpp).
int draw_text(uint8_t* rdram, void* ctx, const char* id, const char* text, float x, float y, int align, float size, uint32_t rgb, int spacing, int font);
int draw_box(uint8_t* rdram, const char* id, float x, float y, float width, float height, uint32_t rgb, int alpha);
int world_to_screen(uint8_t* rdram, const float pos[3], float out[2]);
int radar_dot(uint8_t* rdram, const float pos[3]);

// The screen side a hud_text line follows with HUD TO EDGES (-1 left, 1 right, 0 none): left- or right-aligned text whose x is in that third of a view `width` wide. 0 for any other element.
int text_edge(uint32_t element, float width);

} // namespace rs64::hud
