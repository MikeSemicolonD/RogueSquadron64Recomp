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

static void gamma22_decode_matches_sdr_monitor()
{
    CHECK(near(rs64HdrSdrToLinear(0.5f), 0.2176f, 1.0e-4f));
    CHECK(near(rs64HdrSdrToLinear(0.05f), 0.00137f, 1.0e-5f));
    CHECK(near(rs64HdrSdrToLinear(1.0f), 1.0f, 1.0e-5f));
    CHECK(near(rs64HdrLinearToSdr(rs64HdrSdrToLinear(0.3f)), 0.3f, 1.0e-4f));
}

static void bands_split_paper_white_to_peak()
{
    CHECK(rs64HdrBand(100.0f, 200.0f, 1000.0f) == 0);
    CHECK(rs64HdrBand(210.0f, 200.0f, 1000.0f) == 1);
    CHECK(rs64HdrBand(990.0f, 200.0f, 1000.0f) == 4);
    CHECK(rs64HdrBand(1100.0f, 200.0f, 1000.0f) == 5);
}

static void bt2020_white_stays_white()
{
    for (int c = 0; c < 3; c++) {
        CHECK(near(rs64Hdr709To2020(c, 1.0f, 1.0f, 1.0f), 1.0f, 1.0e-3f));
    }
}

static void bt2020_red()
{
    CHECK(near(rs64Hdr709To2020(0, 1.0f, 0.0f, 0.0f), 0.6274f, 1.0e-4f));
    CHECK(near(rs64Hdr709To2020(1, 1.0f, 0.0f, 0.0f), 0.0691f, 1.0e-4f));
    CHECK(near(rs64Hdr709To2020(2, 1.0f, 0.0f, 0.0f), 0.0164f, 1.0e-4f));
}

int main()
{

    scene_below_knee_is_exact();
    scene_stretch_starts_at_knee();
    scene_white_without_boost_is_paper_white();
    scene_never_exceeds_peak();
    scene_knee_is_continuous();
    pq_encode_known_values();
    gamma22_decode_matches_sdr_monitor();
    bands_split_paper_white_to_peak();
    bt2020_white_stays_white();
    bt2020_red();

    std::printf("hdr_curve_test: all passed\n");

    return 0;
}
