#include "game/sound_test.h"
#include "game/nav_sequencer.h"

#include <atomic>
#include <cstdio>
#include <string>

namespace rs64::sound_test {

    namespace {
        std::atomic<bool> s_active{ false };
        std::atomic<bool> s_paused{ false };
        bool s_armed = false;
        const char* s_end_reason = "time";
        Clock s_clock;
        uint32_t s_buttons = 0;
        bool s_ending = false;
        float s_hold_t = 0.0f;
        float s_last_t = 0.0f;

        // The menu pages the button was pressed from, after the main menu, so the end returns there in any language.
        std::string s_return_path;
    }

    bool active()
    {
        return s_active.load(std::memory_order_relaxed);
    }

    // Read by the audio thread to silence output while the test is paused.
    bool paused()
    {
        return s_paused.load(std::memory_order_relaxed);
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
        s_paused = false;
        s_end_reason = "time";
        s_clock = {};
        s_buttons = 0;
        s_ending = false;
        s_last_t = 0.0f;
        s_active = true;

        fprintf(stderr, "[soundtest] started\n");
        fflush(stderr);
    }

    void end(const char* why)
    {

        if (!s_active.exchange(false)) return;

        s_paused = false;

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
// in and out. It holds while paused and steps back a loop at the loop end; the buttons are the ones seen on the pass before.
extern "C" float rs64_sound_test_time(float t)
{

    using namespace rs64::sound_test;

    const bool was_paused = s_clock.paused;
    const float advanced = t > s_last_t ? t - s_last_t : 0.0f;
    const Step step = tick(s_clock, (s_buttons & kPadStart) != 0, (s_buttons & kPadB) != 0, (uint32_t)(t * kFrames), kLoopEnd, advanced * kFrames * kFrameSeconds);

    if (s_clock.paused != was_paused)
    {
        s_paused = s_clock.paused;
        s_hold_t = t;

        fprintf(stderr, "[soundtest] %s\n", s_clock.paused ? "paused" : "resumed");
        fflush(stderr);
    }

    if (step == Step::Hold) t = s_hold_t;
    if (step == Step::Wrap) t -= (float)kLoopEnd / kFrames;

    if (step == Step::End && !s_ending) {
        s_ending = true;
        s_end_reason = (s_buttons & kPadB) ? "leave" : "time";
    }

    s_buttons = 0;
    s_last_t = t;

    return t;
}

// cinematicLoopBody 0x800A6208: the pressed buttons the game's own skip test reads. The sound test keeps START and B for itself and
// passes B on only to end the test.
extern "C" uint32_t rs64_sound_test_buttons(uint32_t pressed)
{

    using namespace rs64::sound_test;

    s_buttons |= pressed & (kPadStart | kPadB);

    return s_ending ? kPadB : 0;
}

extern "C" int rs64_sound_test_active(void)
{
    return rs64::sound_test::active();
}
