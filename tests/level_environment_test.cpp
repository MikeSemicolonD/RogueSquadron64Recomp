#include "game/mod_content/level_environment.h"
#include "check.h"

using namespace rs64env;

int main()
{

    std::vector<std::string> errors;

    const Environment empty = parseEnvironment("{}", errors);

    CHECK(errors.empty());
    CHECK(empty.fogStart < 0.0f);
    CHECK(empty.fogReach == FogReach::Auto);
    CHECK(!empty.fogColor.set);
    CHECK(!empty.clouds);

    const Environment full = parseEnvironment(R"({ "fog": { "start": 0.3, "reach": "stock", "color": [10, 20, 30] },
        "clouds": { "wind": [1.5, -2], "altitude": -40, "tint": [200, 210, 220] } })", errors);

    CHECK(errors.empty());
    CHECK(full.fogStart == 0.3f);
    CHECK(full.fogReach == FogReach::Stock);
    CHECK(full.fogColor.set && full.fogColor.rgb[2] == 30);
    CHECK(full.clouds);
    CHECK(full.windX == 1.5f && full.windZ == -2.0f);
    CHECK(full.hasAltitude && full.altitude == -40.0f);
    CHECK(full.cloudTint.set && full.cloudTint.rgb[0] == 200);

    const Environment plainClouds = parseEnvironment(R"({ "clouds": {} })", errors);

    CHECK(errors.empty());
    CHECK(plainClouds.clouds && !plainClouds.hasAltitude && plainClouds.windX == 0.0f);

    parseEnvironment(R"({ "fog": { "start": 1.5, "reach": "sideways", "color": [300, 0, 0] } })", errors);
    CHECK(errors.size() == 3);

    errors.clear();
    parseEnvironment("not json", errors);
    CHECK(errors.size() == 1);

    errors.clear();

    const Environment bounded = parseEnvironment(R"({ "bounds": [0, 30, 12.5, 4] })", errors);

    CHECK(errors.empty());
    CHECK(bounded.hasBounds && bounded.bounds[1] == 30.0f && bounded.bounds[2] == 12.5f);
    CHECK(!empty.hasBounds);

    parseEnvironment(R"({ "bounds": [1, 2, 3] })", errors);
    parseEnvironment(R"({ "bounds": [1, -2, 3, 4] })", errors);
    CHECK(errors.size() == 2);

    errors.clear();

    CHECK(empty.solidWater == -1);
    CHECK(parseEnvironment(R"({ "solidWater": false })", errors).solidWater == 0);
    CHECK(parseEnvironment(R"({ "solidWater": true })", errors).solidWater == 1);
    CHECK(errors.empty());
    parseEnvironment(R"({ "solidWater": 1 })", errors);
    CHECK(errors.size() == 1);

    errors.clear();

    // From 10 above the water at 119, moving 20 down, it meets the water halfway; a nearer ground hit, falling short or a climb keeps the
    // hit it had, and going deeper from under the surface hits at once.
    CHECK(waterHitFraction(109.0f, 20.0f, 119.0f, 1.0f) == 0.5f);
    CHECK(waterHitFraction(109.0f, 20.0f, 119.0f, 0.25f) == 0.25f);
    CHECK(waterHitFraction(109.0f, 5.0f, 119.0f, 1.0f) == 1.0f);
    CHECK(waterHitFraction(125.0f, 5.0f, 119.0f, 1.0f) == 0.0f);
    CHECK(waterHitFraction(125.0f, -5.0f, 119.0f, 1.0f) == 1.0f);
    CHECK(waterHitFraction(109.0f, -5.0f, 119.0f, 1.0f) == 1.0f);

    Environment cut = parseEnvironment(R"({ "cutscenes": { "intro": { "color": [10, 20, 30], "reach": "thin", "start": 0.4 } } })", errors);

    CHECK(errors.empty());
    CHECK(cut.cutscenes.count("intro") == 1);
    CHECK(cut.cutscenes["intro"].color.set && cut.cutscenes["intro"].color.rgb[1] == 20);
    CHECK(cut.cutscenes["intro"].hasReach && cut.cutscenes["intro"].reach == FogReach::Thin);
    CHECK(cut.cutscenes["intro"].start == 0.4f);

    parseEnvironment(R"({ "cutscenes": { "extro": { "start": 1.5 } } })", errors);
    parseEnvironment(R"({ "cutscenes": { "extro": { "reach": "sideways" } } })", errors);
    parseEnvironment(R"({ "cutscenes": { "middle": {} } })", errors);
    CHECK(errors.size() == 3);

    errors.clear();

    const FogState grey = { { 128, 128, 128 }, FogReach::Scale, 0.9f };
    const auto same = [](const FogState& a, const FogState& b) {
        return a.rgb[0] == b.rgb[0] && a.rgb[1] == b.rgb[1] && a.rgb[2] == b.rgb[2] && a.reach == b.reach && std::fabs(a.start - b.start) < 1e-4f;
    };

    CHECK(same(applyCutsceneFog(grey, CutsceneFog{}), grey));

    const FogState introFog = applyCutsceneFog(grey, cut.cutscenes["intro"]);

    CHECK(introFog.rgb[0] == 10 && introFog.reach == FogReach::Thin && introFog.start == 0.4f);

    const std::vector<FogEvent> red = { { 10, 0x00FF0000u, 0xFFu, 20, 0 } };
    const FogState half = sampleFogEvents(grey, red, 20.0f);

    CHECK(same(sampleFogEvents(grey, red, 5.0f), grey));
    CHECK(half.rgb[0] == 192 && half.rgb[1] == 64 && half.rgb[2] == 64 && half.reach == FogReach::Scale && half.start == 0.9f);
    CHECK(sampleFogEvents(grey, red, 35.0f).rgb[0] == 255 && sampleFogEvents(grey, red, 35.0f).rgb[1] == 0);

    const std::vector<FogEvent> thin = { { 10, 0xFF000000u, 2, 20, 0 } };

    CHECK(sampleFogEvents(grey, thin, 9.9f).reach == FogReach::Scale);
    CHECK(sampleFogEvents(grey, thin, 10.0f).reach == FogReach::Thin);
    CHECK(sampleFogEvents(grey, thin, 10.0f).rgb[0] == 128);

    const std::vector<FogEvent> start = { { 0, 0xFF000000u, 0xFFu, 10, 300 } };

    CHECK(std::fabs(sampleFogEvents(grey, start, 5.0f).start - 0.6f) < 1e-4f);

    // A second blend starts from the first's half-way colour.
    const std::vector<FogEvent> overlap = { { 0, 0x00FF0000u, 0xFFu, 10, 0 }, { 5, 0x000000FFu, 0xFFu, 10, 0 } };
    const FogState mid = sampleFogEvents(grey, overlap, 5.0f);

    CHECK(mid.rgb[0] == 192 && mid.rgb[2] == 64);
    CHECK(sampleFogEvents(grey, overlap, 15.0f).rgb[2] == 255 && sampleFogEvents(grey, overlap, 15.0f).rgb[0] == 0);

    const std::vector<FogEvent> keep = { { 0, 0xFF000000u, 0xFFu, 0, 0 } };

    CHECK(same(sampleFogEvents(grey, keep, 50.0f), grey));

    // hmp lighting block at 0x30: a point light, a flagged sun, then the sun (Construction Yards' colour, its mission sun normalized).
    std::vector<uint8_t> hmp(0x30 + 0xC + 3 * 0x20, 0);

    const auto put32 = [&hmp](size_t o, uint32_t v) {

        for (int k = 0; k < 4; k++)
        {
            hmp[o + k] = (uint8_t)(v >> (24 - 8 * k));
        }
    };

    const auto putf = [&put32](size_t o, float f) {
        uint32_t bits;

        std::memcpy(&bits, &f, 4);
        put32(o, bits);
    };

    put32(0x20, 0x30);
    put32(0x30, 3);
    hmp[0x30 + 0x18] = 1;
    hmp[0x50 + 0x1B] = 1;
    putf(0x50 + 0xC, 255.0f);
    putf(0x70 + 0xC, 210.0f);
    putf(0x70 + 0x10, 125.0f);
    putf(0x70 + 0x14, 73.0f);

    float sun[3];

    CHECK(hmpSunColor(hmp.data(), hmp.size(), sun));
    CHECK(std::fabs(sun[0] - 0.8236f) < 0.002f && std::fabs(sun[1] - 0.4898f) < 0.002f && std::fabs(sun[2] - 0.2861f) < 0.002f);
    CHECK(!hmpSunColor(hmp.data(), 0x80, sun));
    CHECK(!hmpSunColor(nullptr, 0, sun));

    return 0;
}
