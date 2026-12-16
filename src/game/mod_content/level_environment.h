#pragma once
// A level's fog and clouds, from a mod's assets/level/<folder>/environment.json, and its sun colour from the level's hmp. No game access here.
#include "json/json.hpp"
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <map>
#include <string>
#include <vector>

namespace rs64env {

// Fog past the stock view at a longer draw distance. Auto: Thin when the fog starts under 0.85 of the far plane, else Scale.
enum class FogReach { Auto, Scale, Thin, Stock };

struct Color {
    bool set = false;
    uint8_t rgb[3] = { 0, 0, 0 };
};

// A cutscene's fog over its level's, from environment.json "cutscenes" (keys intro, extro, special).
struct CutsceneFog {
    Color color;
    bool hasReach = false;
    FogReach reach = FogReach::Auto;
    float start = -1.0f;
};

// The fog in effect: colour, reach and start as a fraction of the far plane.
struct FogState {
    uint8_t rgb[3];
    FogReach reach;
    float start;
};

// Cutscene event 0x18 params: colour 0x00RRGGBB (0xFF000000 keeps), reach (0xFF keeps), blend frames, start x 1000 (0 keeps).
struct FogEvent {
    uint32_t frame, color, reach, blend, start;
};

struct Environment {
    // Fraction of the far plane where fog starts; <= 0 keeps the game's.
    float fogStart = -1.0f;
    FogReach fogReach = FogReach::Auto;
    Color fogColor;
    bool clouds = false;

    // World units per second.
    float windX = 0.0f, windZ = 0.0f;

    // World height the cloud layers stay around (game Y, down is positive); without it they keep their offset from the camera.
    bool hasAltitude = false;
    float altitude = 0.0f;
    Color cloudTint;

    // Flight area: how far in from the map's min X, max X, min Z and max Z edges the craft is turned back.
    bool hasBounds = false;
    float bounds[4] = { 0.0f, 0.0f, 0.0f, 0.0f };

    // The player's craft crashes into the water and hovers over it: 1 on, 0 off, -1 the default (on for a mod level, off for a stock one).
    int solidWater = -1;

    std::map<std::string, CutsceneFog> cutscenes;
};

inline Color parseColor(const nlohmann::json& v, const char* name, std::vector<std::string>& errors)
{

    Color c;

    if (!v.is_array() || v.size() != 3)
    {
        errors.push_back(std::string(name) + " is not [r, g, b]");

        return c;
    }

    for (size_t i = 0; i < 3; i++)
    {
        if (!v[i].is_number_integer() || v[i].get<int>() < 0 || v[i].get<int>() > 255)
        {
            errors.push_back(std::string(name) + " values must be 0-255");

            return c;
        }

        c.rgb[i] = (uint8_t)v[i].get<int>();
    }

    c.set = true;

    return c;
}

// The start, reach and color fields shared by "fog" and each "cutscenes" entry.
inline CutsceneFog parseFog(const nlohmann::json& fog, std::vector<std::string>& errors)
{

    CutsceneFog out;

    if (fog.contains("start") && fog["start"].is_number())
    {
        const float start = fog["start"].get<float>();

        if (start > 0.0f && start < 1.0f) out.start = start;
        else errors.push_back("fog start must be between 0 and 1");
    }

    out.hasReach = fog.contains("reach") && fog["reach"].is_string();

    const std::string reach = out.hasReach ? fog["reach"].get<std::string>() : "auto";

    if (reach == "scale") out.reach = FogReach::Scale;
    else if (reach == "thin") out.reach = FogReach::Thin;
    else if (reach == "stock") out.reach = FogReach::Stock;
    else if (reach != "auto") errors.push_back("unknown fog reach " + reach);

    if (fog.contains("color")) out.color = parseColor(fog["color"], "fog color", errors);

    return out;
}

inline Environment parseEnvironment(const std::string& text, std::vector<std::string>& errors)
{

    Environment env;
    const auto doc = nlohmann::json::parse(text, nullptr, false);

    if (doc.is_discarded() || !doc.is_object())
    {
        errors.push_back("not a JSON object");

        return env;
    }

    if (doc.contains("fog") && doc["fog"].is_object())
    {
        const CutsceneFog fog = parseFog(doc["fog"], errors);

        env.fogStart = fog.start;
        env.fogReach = fog.reach;
        env.fogColor = fog.color;
    }

    if (doc.contains("cutscenes") && doc["cutscenes"].is_object())
    {
        for (const auto& [key, value] : doc["cutscenes"].items())
        {
            if ((key != "intro" && key != "extro" && key != "special") || !value.is_object())
            {
                errors.push_back("unknown cutscene " + key);

                continue;
            }

            env.cutscenes[key] = parseFog(value, errors);
        }
    }

    if (doc.contains("clouds") && doc["clouds"].is_object())
    {
        const auto& clouds = doc["clouds"];

        env.clouds = true;

        if (clouds.contains("wind") && clouds["wind"].is_array() && clouds["wind"].size() == 2 && clouds["wind"][0].is_number() && clouds["wind"][1].is_number())
        {
            env.windX = clouds["wind"][0].get<float>();
            env.windZ = clouds["wind"][1].get<float>();
        }

        if (clouds.contains("altitude") && clouds["altitude"].is_number())
        {
            env.hasAltitude = true;
            env.altitude = clouds["altitude"].get<float>();
        }

        if (clouds.contains("tint")) env.cloudTint = parseColor(clouds["tint"], "cloud tint", errors);
    }

    if (doc.contains("bounds"))
    {
        const auto& b = doc["bounds"];
        const bool ok = b.is_array() && (b.size() == 4) && std::all_of(b.begin(), b.end(), [](const nlohmann::json& v) { return v.is_number() && (v.get<float>() >= 0.0f); });

        if (ok)
        {
            env.hasBounds = true;

            for (size_t i = 0; i < 4; i++) env.bounds[i] = b[i].get<float>();
        }
        else
        {
            errors.push_back("bounds is not [min X, max X, min Z, max Z] insets of 0 or more");
        }
    }

    if (doc.contains("solidWater"))
    {
        if (doc["solidWater"].is_boolean()) env.solidWater = doc["solidWater"].get<bool>() ? 1 : 0;
        else errors.push_back("solidWater is not true or false");
    }

    return env;
}

// A segment from height y0 moving dy (down is positive) against the water at height water: the fraction along it where it reaches the
// water, or 0 when it starts under the surface and goes deeper, if that comes before best (the nearest ground hit so far), else best.
inline float waterHitFraction(float y0, float dy, float water, float best)
{

    const float gap = water - y0;

    if (dy <= 0.0f || gap >= dy)
    {
        return best;
    }

    return std::min(best, std::max(gap, 0.0f) / dy);
}

inline FogState applyCutsceneFog(FogState level, const CutsceneFog& c)
{

    if (c.color.set) std::memcpy(level.rgb, c.color.rgb, 3);
    if (c.hasReach) level.reach = c.reach;
    if (c.start > 0.0f) level.start = c.start;

    return level;
}

// The fog at a cutscene frame: each event (sorted by frame) blends colour and start from the fog in effect at its frame over its blend frames; reach switches at once.
inline FogState sampleFogEvents(FogState base, const std::vector<FogEvent>& events, float frame)
{

    FogState now = base;

    for (size_t i = 0; i < events.size() && (float)events[i].frame <= frame; i++)
    {
        const FogEvent& e = events[i];
        const float until = (i + 1 < events.size()) ? std::min(frame, (float)events[i + 1].frame) : frame;
        const float t = e.blend ? std::clamp((until - (float)e.frame) / (float)e.blend, 0.0f, 1.0f) : 1.0f;

        if (e.color != 0xFF000000u)
        {
            for (int k = 0; k < 3; k++)
            {
                const float to = (float)((e.color >> (16 - 8 * k)) & 0xFFu);

                now.rgb[k] = (uint8_t)std::lround(now.rgb[k] + (to - now.rgb[k]) * t);
            }
        }

        if (e.reach <= (uint32_t)FogReach::Stock) now.reach = (FogReach)e.reach;
        if (e.start) now.start += ((float)e.start / 1000.0f - now.start) * t;
    }

    return now;
}

// The mission sun's colour as load_level_hmp builds it: the lighting block (offset at +0x20) holds a count, then 0x20-byte light objects;
// the first type-0 (+0x18) one without the optional flag (+0x1B) is the sun, its float colour (+0xC) normalized.
inline bool hmpSunColor(const uint8_t* hmp, size_t size, float out[3])
{

    const auto be32 = [hmp](size_t o) { return ((uint32_t)hmp[o] << 24) | ((uint32_t)hmp[o + 1] << 16) | ((uint32_t)hmp[o + 2] << 8) | hmp[o + 3]; };

    if (size < 0x24)
    {
        return false;
    }

    const size_t light = be32(0x20);

    if (light + 0xC > size)
    {
        return false;
    }

    const uint32_t count = be32(light);

    for (uint32_t i = 0; i < count; i++)
    {
        const size_t o = light + i * 0x20u;

        if (o + 0x20 > size)
        {
            return false;
        }

        if (hmp[o + 0x18] != 0 || hmp[o + 0x1B] != 0)
        {
            continue;
        }

        float c[3];

        for (int k = 0; k < 3; k++)
        {
            const uint32_t bits = be32(o + 0xC + k * 4);

            std::memcpy(&c[k], &bits, 4);
        }

        const float len = std::sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);

        if (!(len > 0.0f))
        {
            return false;
        }

        for (int k = 0; k < 3; k++)
        {
            out[k] = c[k] / len;
        }

        return true;
    }

    return false;
}

}
