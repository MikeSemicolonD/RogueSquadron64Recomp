#include "game/sound_test.h"
#include "check.h"

#include <cstdio>

namespace {

    using rs64::sound_test::Clock;
    using rs64::sound_test::Step;
    using rs64::sound_test::tick;

    void press_edge_only()
    {

        Clock c;

        tick(c, true, false, 0, 100, 0.05);
        CHECK(!c.paused);

        tick(c, false, false, 1, 100, 0.05);
        CHECK(tick(c, true, false, 2, 100, 0.05) == Step::Hold);
        CHECK(c.paused);
    }

    void pause_at_wrap()
    {

        Clock c;

        c.paused = true;
        c.start_was_down = false;
        c.seconds = 5.0;

        CHECK(tick(c, false, false, 100, 100, 0.05) == Step::Hold);
        CHECK(c.seconds == 5.0);

        tick(c, true, false, 100, 100, 0.05);
        CHECK(!c.paused);

        tick(c, false, false, 100, 100, 0.05);
        CHECK(tick(c, false, false, 100, 100, 0.05) == Step::Wrap);
    }

    void ends_at_300s_of_frames()
    {

        Clock c;
        Step last = Step::Run;
        int ticks = 0;

        while (last != Step::End && ticks < 10000) {
            last = tick(c, false, false, 0, 1000, 1.0 / 20.0);
            ++ticks;
        }

        CHECK(last == Step::End);
        CHECK(ticks == 6000);
    }

    void b_leaves_even_paused()
    {

        Clock c;

        c.paused = true;
        CHECK(tick(c, false, true, 10, 100, 0.05) == Step::End);
    }

}

int main()
{

    press_edge_only();
    pause_at_wrap();
    ends_at_300s_of_frames();
    b_leaves_even_paused();
    std::printf("sound_test_test OK\n");
    return 0;
}
