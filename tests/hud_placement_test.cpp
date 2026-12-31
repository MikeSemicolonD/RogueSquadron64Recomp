#include "../lib/rt64/src/hle/rt64_rs64_hud.h"
#include "../src/game/hud_draw.h"
#include "../src/game/hud_layout.h"
#include "check.h"
#include <cmath>
#include <cstdio>
#include <vector>

std::atomic<float> g_rs64_hud_placement{ 0.0f };

using namespace rs64hud;

static void test_shared_text_lines()
{

    rs64::hud::Lines lines;

    CHECK(lines.take("a") == -1);

    lines.reset(2);
    CHECK(lines.take("a") == 0 && lines.take("b") == 1);
    // One draw a frame per id: linking an element twice would loop the overlay list. A third id waits for a free line.
    CHECK(lines.take("a") == -1 && lines.take("c") == -1);

    ++lines.frame;
    CHECK(lines.take("b") == 1);
    // "a" was drawn last frame, so it may still come this frame.
    CHECK(lines.take("c") == -1 && lines.take("a") == 0);

    lines.frame += 2;
    CHECK(lines.take("b") == 1 && lines.take("c") == 0);

    lines.lines[0].text = "old";
    lines.reset(2);
    CHECK(lines.lines[0].text.empty() && lines.take("c") == 0);
}

static void test_world_to_screen()
{

    // At the origin, looking along +z, 90 degrees tall.
    const rs64::hud::Camera camera = { { 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 }, 90.0f, 0.1f, 512.0f, 448.0f };
    const float ahead[3] = { 0, 0, 10 }, right_down[3] = { 5, 5, 10 }, behind[3] = { 0, 0, -10 };
    float at[2] = { 9, 9 };

    CHECK(rs64::hud::project(camera, ahead, at) && at[0] == 0.0f && at[1] == 0.0f);
    CHECK(rs64::hud::project(camera, right_down, at));
    CHECK(std::fabs(at[0] - 96.0f) < 0.01f && std::fabs(at[1] - 112.0f) < 0.01f);
    CHECK(!rs64::hud::project(camera, behind, at));
}

static void test_radar_dot()
{

    using namespace rs64::mips;

    constexpr uint32_t kRadar = 0x80200000u;
    constexpr uint32_t kCentre = 0x80210000u;
    std::vector<uint8_t> ram(0x800000);
    uint8_t* rdram = ram.data();

    // One pixel per half unit, a 32 pixel window each way.
    wf(rdram, 0x800A67CCu, 1.0f);
    wf(rdram, 0x800A67D0u, 32.0f);
    wf(rdram, 0x800A67D4u, 0.0f);

    const float even[3] = { 4, 0, 1 }, odd[3] = { 4.5f, 0, 1 }, far_away[3] = { 40, 0, 0 }, bad[3] = { NAN, 0, 0 };

    CHECK(!rs64::hud::plot_radar_dot(rdram, kRadar, kCentre, far_away));
    CHECK(!rs64::hud::plot_radar_dot(rdram, kRadar, kCentre, bad));
    CHECK(rh(rdram, kRadar + 0xDB8u) == 0);

    // Pixel (8, 2): two rows of one byte, both nibbles.
    wb(rdram, kRadar + 68u, 0x12);
    CHECK(rs64::hud::plot_radar_dot(rdram, kRadar, kCentre, even));
    CHECK(rb(rdram, kRadar + 68u) == 0xFF && rb(rdram, kRadar + 100u) == 0xFF && rb(rdram, kRadar + 69u) == 0);
    CHECK(rh(rdram, kRadar + 0xC38u) == 68 && rb(rdram, kRadar + 0xC3Au) == 0x12 && rh(rdram, kRadar + 0xDB8u) == 1);

    // Pixel (9, 2) straddles two bytes.
    CHECK(rs64::hud::plot_radar_dot(rdram, kRadar, kCentre, odd));
    CHECK(rb(rdram, kRadar + 69u) == 0xF0 && rb(rdram, kRadar + 101u) == 0xF0);

    wh(rdram, kRadar + 0xDB8u, 64);
    CHECK(!rs64::hud::plot_radar_dot(rdram, kRadar, kCentre, even));
}

int main() {
    // Elements measured on Corellia (x = upper-left from the screen centre, 512-wide view).
    CHECK(classify(0x8037602Cu, -224.0f, 0x02400003u, 512.0f) == Left);
    CHECK(classify(0x8037611Cu, 121.6f, 0x02400013u, 512.0f) == Right);
    CHECK(classify(0x8037614Cu, 177.0f, 0x02400003u, 512.0f) == Right);
    CHECK(classify(0x8037614Cu, 40.0f, 0x02400003u, 512.0f) == None);
    // Crosshair rings stay where the aim puts them, even far off centre (level 6 samples).
    CHECK(classify(0x8010CA58u, -233.9f, 0x3u, 512.0f) == None);
    CHECK(classify(0x8010CA88u, 360.0f, 0x3u, 512.0f) == None);
    CHECK(classify(0x8010CCD0u, -275.5f, 0x3u, 512.0f) == None);
    // Text never moves, wherever it starts: the left-aligned subtitle and pause menu lines.
    CHECK(classify(0x8019C760u, -218.0f, 0x32u, 512.0f) == None);
    CHECK(classify(0x80376224u, -127.0f, 0x32u, 512.0f) == None);

    // The wipe panel spans the 0..447 scissor; a tall HUD piece does not.
    CHECK(spansHeight(0, 448 * 4, 0, 447 * 4));
    CHECK(!spansHeight(16 * 4, 428 * 4, 0, 447 * 4));

    // 16:9 over the 512x448 view's 1.45 source aspect: the full shift is half the extra width.
    const float a = (16.0f / 9.0f) / 1.45f;
    CHECK(std::fabs(shiftNative(512.0f, 1.0f, a) - 256.0f * (a - 1.0f)) < 1e-4f);
    CHECK(std::fabs(shiftNative(512.0f, 0.5f, a) - 128.0f * (a - 1.0f)) < 1e-4f);
    CHECK(shiftNative(512.0f, 0.0f, a) == 0.0f);
    CHECK(shiftNative(512.0f, 1.0f, 1.0f) == 0.0f);
    CHECK(shiftNative(512.0f, 1.0f, 0.8f) == 0.0f);

    CHECK(markerW0(Right) == 0x60000002u);
    CHECK((markerW0(Left) >> 24) == kMarkerOpcode);

    // The nine elements of a handleHUD struct: the pause overlay stays, the ring and the player dot are the radar.
    using namespace rs64::hud;
    CHECK(group_of(0x8037AD10u, 0x8037AD4Cu) == -1);
    CHECK(group_of(0x8037AD10u, 0x8037AD7Cu) == kLives);
    CHECK(group_of(0x8037AD10u, 0x8037ADDCu) == kHealth);
    CHECK(group_of(0x8037AD10u, 0x8037AE0Cu) == kSecondary);
    CHECK(group_of(0x8037AD10u, 0x8037AE9Cu) == kRadar);
    CHECK(group_of(0x8037AD10u, 0x8037AECCu) == kRadar);
    CHECK(group_of(0x8037AD10u, 0x8037AEFCu) == -1);
    CHECK(group_of(0x8037AD10u, 0x8010CA58u) == -1);
    CHECK(group_of(0u, 0x3Cu) == -1);
    CHECK(placed(121.6f, 172.4f, 0.0f, 1.0f) == 121.6f);
    CHECK(placed(100.0f, 172.0f, 8.0f, 0.5f) == 144.0f);

    test_shared_text_lines();
    test_world_to_screen();
    test_radar_dot();

    std::printf("hud_placement_test: OK\n");
    return 0;
}
