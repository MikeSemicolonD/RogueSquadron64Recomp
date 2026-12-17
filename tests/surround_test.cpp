#include "audio/surround.h"
#include "check.h"

#include <cstdint>
#include <cstdio>
#include <vector>

namespace {

    using rs64::audio::kRearSamples;
    using rs64::audio::RearBlocks;

    std::vector<int16_t> block(int16_t first)
    {

        std::vector<int16_t> out(kRearSamples);

        for (uint32_t i = 0; i < kRearSamples; i++) {
            out[i] = int16_t(first + int16_t(i));
        }

        return out;
    }

    void put_then_take_returns_the_block()
    {

        RearBlocks rears;
        const std::vector<int16_t> in = block(0);
        std::vector<int16_t> out(kRearSamples, 77);

        rears.put(0x1000, in.data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(out == in);
    }

    void take_miss_gives_silence()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kRearSamples, 77);

        CHECK(!rears.take(0x2000, out.data()));
        CHECK(out == std::vector<int16_t>(kRearSamples, 0));
    }

    void oldest_block_is_overwritten()
    {

        RearBlocks rears;

        for (uint32_t i = 0; i <= RearBlocks::kCapacity; i++) {
            rears.put(0x1000 + i * 0x300, block(int16_t(i)).data());
        }

        std::vector<int16_t> out(kRearSamples);

        CHECK(!rears.take(0x1000, out.data()));
        CHECK(rears.take(0x1000 + RearBlocks::kCapacity * 0x300, out.data()));
        CHECK(out == block(int16_t(RearBlocks::kCapacity)));
    }

    void take_frees_the_entry()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kRearSamples);

        rears.put(0x1000, block(5).data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(!rears.take(0x1000, out.data()));
    }

    void reused_key_takes_the_newest_block()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kRearSamples);

        rears.put(0x1000, block(1).data());
        rears.put(0x1000, block(9).data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(out == block(9));
    }

    void build_quad_layout()
    {

        const int16_t stereo[] = { 1, 2, 3, 4 };
        const int16_t rear[] = { 9, 8, 7, 6 };
        int16_t out[8] = {};

        rs64::audio::build_quad(stereo, rear, 2, out);

        const int16_t want[] = { 1, 2, 9, 8, 3, 4, 7, 6 };

        for (int i = 0; i < 8; i++) {
            CHECK(out[i] == want[i]);
        }
    }

    void build_51_layout()
    {

        const int16_t stereo[] = { 1, 2 };
        const int16_t rear[] = { 9, 8 };
        int16_t out[6] = { 7, 7, 7, 7, 7, 7 };

        rs64::audio::build_quad(stereo, rear, 1, out, 6);

        const int16_t want[] = { 1, 2, 0, 0, 9, 8 };

        for (int i = 0; i < 6; i++) {
            CHECK(out[i] == want[i]);
        }
    }

    void split_rear_follows_the_voice_pan()
    {

        using rs64::audio::split_rear;

        int32_t l = 0;
        int32_t r = 0;

        split_rear(1000, 20000, 0, l, r);
        CHECK(l == 1414);
        CHECK(r == 0);

        l = 0;
        r = 0;
        split_rear(1000, 0, 20000, l, r);
        CHECK(l == 0);
        CHECK(r == 1414);

        l = 0;
        r = 0;
        split_rear(1000, 14000, 14000, l, r);
        CHECK(l == 1000);
        CHECK(r == 1000);

        l = 0;
        r = 0;
        split_rear(-1000, -14000, 14000, l, r);
        CHECK(l == -1000);
        CHECK(r == -1000);

        l = 0;
        r = 0;
        split_rear(500, 0, 0, l, r);
        CHECK(l == 500);
        CHECK(r == 500);
    }

    void swap_stereo_puts_left_first()
    {

        int16_t pairs[] = { 20, 10, 40, 30 };

        rs64::audio::swap_stereo(pairs, 2);

        CHECK(pairs[0] == 10 && pairs[1] == 20 && pairs[2] == 30 && pairs[3] == 40);
    }

    void clamp_s16_saturates()
    {

        CHECK(rs64::audio::clamp_s16(40000) == 32767);
        CHECK(rs64::audio::clamp_s16(-40000) == -32768);
        CHECK(rs64::audio::clamp_s16(123) == 123);
    }

    void sound_row_cycles_mono_stereo_surround()
    {

        using rs64::audio::SoundMode;
        using rs64::audio::next_sound_mode;
        using rs64::audio::sound_mode;

        CHECK(next_sound_mode(SoundMode::Mono, true) == SoundMode::Stereo);
        CHECK(next_sound_mode(SoundMode::Stereo, true) == SoundMode::Surround);
        CHECK(next_sound_mode(SoundMode::Surround, true) == SoundMode::Mono);
        CHECK(next_sound_mode(SoundMode::Stereo, false) == SoundMode::Mono);
        CHECK(sound_mode(true, true) == SoundMode::Mono);
        CHECK(sound_mode(false, true) == SoundMode::Surround);
        CHECK(sound_mode(false, false) == SoundMode::Stereo);
    }

    void speed_keeps_whole_frames()
    {

        const int16_t quad[] = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16 };
        std::vector<int16_t> out;
        double owed = 0.0;

        rs64::audio::speed_frames(quad, 4, 4, 2.0, owed, out);

        CHECK(out.size() == 8);
        CHECK(out[0] == 5);
        CHECK(out[3] == 8);
        CHECK(out[4] == 13);
        CHECK(out[7] == 16);
    }

}

int main()
{

    put_then_take_returns_the_block();
    take_miss_gives_silence();
    oldest_block_is_overwritten();
    take_frees_the_entry();
    reused_key_takes_the_newest_block();
    build_quad_layout();
    build_51_layout();
    split_rear_follows_the_voice_pan();
    clamp_s16_saturates();
    swap_stereo_puts_left_first();
    speed_keeps_whole_frames();
    sound_row_cycles_mono_stereo_surround();
    std::printf("surround_test OK\n");
    return 0;
}
