#include "game/sound_test.h"
#include "game/nav_sequencer.h"

#include <atomic>
#include <cstdio>
#include <string>

namespace rs64::sound_test {

    namespace {
        std::atomic<bool> s_active{ false };
        bool s_armed = false;
        const char* s_end_reason = "time";
        Clock s_clock;
        bool s_ending = false;
        float s_last_t = 0.0f;

        // The menu pages the button was pressed from, after the main menu, so the end returns there in any language.
        std::string s_return_path;
    }

    bool active()
    {
        return s_active.load(std::memory_order_relaxed);
    }

    void arm()
    {

        const RsMenuView view = rs64_nav_menu_view();

        s_return_path.clear();

        for (size_t i = 1; i < view.path.size(); i++) {
            s_return_path += (s_return_path.empty() ? "" : "/") + view.path[i];
        }

        s_armed = true;
    }

    void begin()
    {

        s_armed = false;
        s_end_reason = "time";
        s_clock = {};
        s_ending = false;
        s_last_t = 0.0f;
        s_active = true;

        fprintf(stderr, "[soundtest] started\n");
        fflush(stderr);
    }

    void end(const char* why)
    {

        if (!s_active.exchange(false)) return;

        fprintf(stderr, "[soundtest] ended (%s)\n", why);
        fflush(stderr);

        if (!s_return_path.empty()) rs64_nav_menu_next(s_return_path.c_str());
    }

}

// menuSubtype02Handler entry: the theater screen the SOUND TEST button opens leaves at once for the theater's cutscene loop.
extern "C" int rs64_sound_test_armed(void)
{
    return rs64::sound_test::s_armed;
}

// mainGameLoop 0x8003E1A0: the theater's first cutscene call plays the sound test instead; returns the level to play, or -1.
extern "C" int rs64_sound_test_start(void)
{

    if (!rs64::sound_test::s_armed) return -1;

    rs64::sound_test::begin();

    return (int)rs64::sound_test::kLevel;
}

// mainGameLoop 0x8003E1A8: after the sound test cutscene returns, the theater stops (flag 0x800) and the front end comes back.
extern "C" int rs64_sound_test_finish(void)
{

    if (!rs64::sound_test::active()) return 0;

    rs64::sound_test::end(rs64::sound_test::s_end_reason);

    return 1;
}

// cinematicLoopBody 0x800A60DC, each pass while the sound test plays: the cutscene's playhead (0..1, the f22 that gateCtr is made from)
// in and out. It steps back a loop at the loop end, and at 5:00 the next skip test ends the test.
extern "C" float rs64_sound_test_time(float t)
{

    using namespace rs64::sound_test;

    const float advanced = t > s_last_t ? t - s_last_t : 0.0f;
    const Step step = tick(s_clock, (uint32_t)(t * kFrames), kLoopEnd, advanced * kFrames * kFrameSeconds);

    if (step == Step::Wrap) t -= (float)kLoopEnd / kFrames;
    if (step == Step::End) s_ending = true;

    s_last_t = t;

    return t;
}

// cinematicLoopBody 0x800A6208: the pressed buttons the game's own skip test reads. START and B skip the test as they skip any cutscene,
// and at 5:00 it is skipped for them.
extern "C" uint32_t rs64_sound_test_buttons(uint32_t pressed)
{

    using namespace rs64::sound_test;

    if (pressed & kPadSkip) s_end_reason = "leave";

    return (pressed & kPadSkip) | (s_ending ? kPadSkip : 0);
}

extern "C" int rs64_sound_test_active(void)
{
    return rs64::sound_test::active();
}
