#pragma once

#include <cstdint>

// SOUND TEST: a cutscene of one TIE circling a still camera, played from Sound Settings.
namespace rs64::sound_test {

    // Cutscene time before the test ends by itself.
    constexpr double kLengthSeconds = 300.0;

    // The test plays in The Jade Moon's intro slot (its terrain and sky), with the sound-test mod's cutscene in place of the stock one.
    constexpr uint32_t kLevel = 5;
    constexpr const char* kTemplateCut = "cuts/id5_intro";
    constexpr const char* kCut = "cuts/soundtest";

    // The cutscene's length in frames, its loop end (its last whole lap, frames - 10, see tools/mods/make_sound_test_cutscene.mjs) and frame rate.
    constexpr uint32_t kFrames = 810;
    constexpr uint32_t kLoopEnd = 800;
    constexpr double kFrameSeconds = 1.0 / 20.0;

    // The cinematic loop's pressed-buttons bits that skip the test, as they skip any cutscene. A does not, so the press that opened it can't.
    constexpr uint32_t kPadSkip = 0x1000 | 0x4000;

    bool active();
    void begin();
    void end(const char* why);

    // The SOUND TEST button: the next theater confirm and theater cutscene are the sound test's.
    void arm();

    struct Clock
    {
        double seconds = 0.0;
    };

    enum class Step { Run, Wrap, End };

    // One call per cutscene frame: Wrap restarts the loop, End finishes the test.
    inline Step tick(Clock& c, uint32_t frame, uint32_t loop_end, double frame_seconds)
    {

        c.seconds += frame_seconds;

        if (c.seconds + 1e-9 >= kLengthSeconds) {
            return Step::End;
        }

        return frame >= loop_end ? Step::Wrap : Step::Run;
    }

}
