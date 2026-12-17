#include "game/sound_test.h"
#include "check.h"

#include <cstdio>

namespace {

    using rs64::sound_test::Clock;
    using rs64::sound_test::Step;
    using rs64::sound_test::tick;

    void wraps_at_the_loop_end()
    {

        Clock c;

        CHECK(tick(c, 99, 100, 0.05) == Step::Run);
        CHECK(tick(c, 100, 100, 0.05) == Step::Wrap);
    }

    void ends_at_300s_of_frames()
    {

        Clock c;
        Step last = Step::Run;
        int ticks = 0;

        while (last != Step::End && ticks < 10000) {
            last = tick(c, 0, 1000, 1.0 / 20.0);
            ++ticks;
        }

        CHECK(last == Step::End);
        CHECK(ticks == 6000);
    }

}

int main()
{

    wraps_at_the_loop_end();
    ends_at_300s_of_frames();
    std::printf("sound_test_test OK\n");
    return 0;
}
