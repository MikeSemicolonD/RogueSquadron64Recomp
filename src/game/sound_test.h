#pragma once

#include <cstdint>

// SOUND TEST: a cutscene of one TIE circling a still camera, played from Game Settings > EXTRA.
namespace rs64::sound_test {

    // Unpaused cutscene time before the test ends by itself.
    constexpr double kLengthSeconds = 300.0;

    // The test plays in The Jade Moon's intro slot (its terrain and sky), with the sound-test mod's cutscene in place of the stock one.
    constexpr uint32_t kLevel = 5;
    constexpr const char* kTemplateCut = "cuts/id5_intro";
    constexpr const char* kCut = "cuts/soundtest";

    // The cutscene's length in frames, its loop end (its last whole lap, frames - 10, see tools/mods/make_sound_test_cutscene.mjs) and frame rate.
    constexpr uint32_t kFrames = 810;
    constexpr uint32_t kLoopEnd = 800;
    constexpr double kFrameSeconds = 1.0 / 20.0;

    // The cinematic loop's pressed-buttons bits: START pauses, B leaves.
    constexpr uint32_t kPadStart = 0x1000;
    constexpr uint32_t kPadB = 0x4000;

    bool active();
    bool paused();
    void begin();
    void end(const char* why);

    // The SOUND TEST button: the next theater confirm and theater cutscene are the sound test's.
    void arm();

    // start_was_down starts true so a START still held from opening the test does not pause it on its first frame.
    struct Clock
    {
        bool paused = false;
        bool start_was_down = true;
        double seconds = 0.0;
    };

    enum class Step { Run, Hold, Wrap, End };

    // One call per cutscene frame: Hold keeps the frame, Wrap restarts the loop, End finishes the test.
    inline Step tick(Clock& c, bool start_down, bool b_down, uint32_t frame, uint32_t loop_end, double frame_seconds)
    {

        if (start_down && !c.start_was_down) {
            c.paused = !c.paused;
        }

        c.start_was_down = start_down;

        if (b_down) {
            return Step::End;
        }

        if (c.paused) {
            return Step::Hold;
        }

        c.seconds += frame_seconds;

        if (c.seconds + 1e-9 >= kLengthSeconds) {
            return Step::End;
        }

        return frame >= loop_end ? Step::Wrap : Step::Run;
    }

}
