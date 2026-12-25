#include "game/game_rate.h"
#include "check.h"
#include <cmath>
#include <cstdio>
#include <vector>

using namespace rs64::rate;

static int count_ticks(State& s, const std::vector<float>& dts) {

    int n = 0;

    for (float dt : dts) {
        update(s, dt, true);
        n += s.tick ? 1 : 0;
    }

    return n;
}

int main() {

    const float k60 = 1.0f / 60.0f;
    const float k30 = 1.0f / 30.0f;

    // off_is_identity
    State off;
    update(off, k60, false);
    CHECK(off.scale == 1.0f);
    CHECK(off.tick);

    // sixty_ticks_every_other_frame
    State s60;
    const bool want[6] = { false, true, false, true, false, true };

    for (bool w : want) {
        update(s60, k60, true);
        CHECK(s60.tick == w);
        CHECK(std::fabs(s60.scale - 0.5f) < 1e-6f);
    }

    // thirty_on_matches_off
    State s30;

    for (int i = 0; i < 5; ++i) {
        update(s30, k30, true);
        CHECK(s30.tick);
        CHECK(std::fabs(s30.scale - 1.0f) < 1e-6f);
    }

    // uneven_dt_ticks
    State un;
    const std::vector<float> dts = { k60, 1.0f / 40.0f, k60, k30 };
    float sum = 0.0f;

    for (float dt : dts) {
        sum += dt;
    }

    CHECK(count_ticks(un, dts) == (int)std::floor(sum * 30.0f + 1e-4f));

    // zero_dt
    State z;
    update(z, 0.0f, true);
    CHECK(z.scale == 0.125f);

    // logic_hz
    CHECK(logic_hz(false, 30) == 30);
    CHECK(logic_hz(false, 60) == 60);
    CHECK(logic_hz(false, 120) == 120);
    CHECK(logic_hz(false, 500) == 240);
    CHECK(logic_hz(true, 30) == 30);
    CHECK(logic_hz(true, 60) == 30);
    CHECK(logic_hz(true, 61) == 60);
    CHECK(logic_hz(true, 144) == 60);

    CHECK(!z.tick);

    // toggle_resets_accumulator
    State t;
    update(t, k60, true);
    update(t, k60, false);
    update(t, k60, true);
    CHECK(!t.tick);

    // keeps_up
    CHECK(keeps_up(k60, 60, true));
    CHECK(keeps_up(k60, 60, false));
    CHECK(keeps_up(1.0f / 45.0f, 60, true));
    CHECK(!keeps_up(k30, 60, true));
    CHECK(!keeps_up(0.05f, 60, true));
    CHECK(keeps_up(k30, 30, true));

    // keeps_up_hysteresis: a host averaging ~40 fps against 60 stays in whichever mode it was in
    CHECK(keeps_up(1.0f / 40.0f, 60, true));
    CHECK(!keeps_up(1.0f / 40.0f, 60, false));
    CHECK(keeps_up(1.0f / 36.0f, 60, true));
    CHECK(!keeps_up(1.0f / 33.0f, 60, true));
    CHECK(!keeps_up(1.0f / 46.0f, 60, false));
    CHECK(keeps_up(1.0f / 50.0f, 60, false));

    // drag_half_step
    CHECK(std::fabs(drag(0.9f, 0.5f) * drag(0.9f, 0.5f) - 0.9f) < 1e-6f);
    CHECK(drag(0.9f, 1.0f) == 0.9f);
    CHECK(drag(0.0f, 0.5f) == 0.0f);
    CHECK(drag(-0.5f, 0.5f) == -0.5f);

    // camera_step_even: a steady rate gets the whole rest of a 30 fps step from the first frame
    CameraStep even;

    for (int i = 0; i < 5; ++i) {
        CHECK(std::fabs(camera_step(even, 1, 60.0f, k60) - 1.0f) < 1e-5f);
    }

    // camera_step_long_frame: frames of 1/30 s and longer among short ones never make the step jump
    CameraStep slow;
    float last = camera_step(slow, 1, 60.0f, 1.0f / 40.0f);
    const float whole = last;

    for (float dt : { k30, 1.0f / 40.0f, 9.0f / 240.0f, 1.0f / 48.0f, k30, 1.0f / 40.0f }) {
        const float len = camera_step(slow, 1, 60.0f, dt);

        CHECK(std::fabs(len - last) < whole * 0.15f);
        last = len;
    }

    // camera_step_new_camera: another camera starts from its own step
    CHECK(std::fabs(camera_step(slow, 2, 30.0f, k60) - 0.5f) < 1e-5f);

    std::printf("game_rate_test: ok\n");

    return 0;
}
