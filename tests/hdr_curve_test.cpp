#include "shared/rt64_rs64_hdr.h"
#include "check.h"
#include <cmath>
#include <cstdio>

using namespace interop;

static bool near(float a, float b, float tol)
{
    return std::fabs(a - b) <= tol;
}

static void scene_below_knee_is_exact()
{
    CHECK(near(rs64HdrSceneNits(0.5f, 200.0f, 1000.0f, 1.0f), 100.0f, 1.0e-3f));
}

static void scene_stretch_starts_at_knee()
{
    CHECK(near(rs64HdrSceneNits(0.79f, 200.0f, 1000.0f, 1.0f), 158.0f, 1.0e-3f));
    CHECK(rs64HdrSceneNits(0.9f, 200.0f, 1000.0f, 1.0f) > 181.0f);
}

static void scene_white_without_boost_is_paper_white()
{
    CHECK(near(rs64HdrSceneNits(1.0f, 200.0f, 1000.0f, 0.0f), 200.0f, 1.0e-3f));
}

static void scene_never_exceeds_peak()
{

    const float white = rs64HdrSceneNits(1.0f, 200.0f, 600.0f, 1.0f);

    CHECK(white <= 600.0f);
    CHECK(white > 200.0f);
    CHECK(rs64HdrSceneNits(1.0f, 200.0f, 80.0f, 1.0f) <= 200.0f);
}

static void scene_knee_is_continuous()
{

    const float below = rs64HdrSceneNits(0.8f - 1.0e-4f, 200.0f, 1000.0f, 1.0f);
    const float above = rs64HdrSceneNits(0.8f + 1.0e-4f, 200.0f, 1000.0f, 1.0f);

    CHECK(std::fabs(above - below) < 0.5f);
}

static void pq_encode_known_values()
{
    CHECK(near(rs64HdrPq(10000.0f), 1.0f, 1.0e-4f));
    CHECK(near(rs64HdrPq(100.0f), 0.5081f, 1.0e-3f));
    CHECK(rs64HdrPq(0.0f) < 1.0e-6f);
}

static void srgb_round_trip()
{
    CHECK(near(rs64HdrLinearToSrgb(rs64HdrSrgbToLinear(0.5f)), 0.5f, 1.0e-4f));
    CHECK(near(rs64HdrSrgbToLinear(1.0f), 1.0f, 1.0e-5f));
}

static void bands_split_paper_white_to_peak()
{
    CHECK(rs64HdrBand(100.0f, 200.0f, 1000.0f) == 0);
    CHECK(rs64HdrBand(210.0f, 200.0f, 1000.0f) == 1);
    CHECK(rs64HdrBand(990.0f, 200.0f, 1000.0f) == 4);
    CHECK(rs64HdrBand(1100.0f, 200.0f, 1000.0f) == 5);
}

int main()
{

    scene_below_knee_is_exact();
    scene_stretch_starts_at_knee();
    scene_white_without_boost_is_paper_white();
    scene_never_exceeds_peak();
    scene_knee_is_continuous();
    pq_encode_known_values();
    srgb_round_trip();
    bands_split_paper_white_to_peak();

    std::printf("hdr_curve_test: all passed\n");

    return 0;
}
