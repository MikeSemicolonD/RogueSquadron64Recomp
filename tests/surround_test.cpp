#include "audio/surround.h"
#include "check.h"

#include <cstdint>
#include <cstdio>
#include <vector>

namespace {

    using rs64::audio::kSurroundBlock;
    using rs64::audio::RearBlocks;

    std::vector<int16_t> block(int16_t first)
    {

        std::vector<int16_t> out(kSurroundBlock);

        for (uint32_t i = 0; i < kSurroundBlock; i++) {
            out[i] = int16_t(first + int16_t(i));
        }

        return out;
    }

    void put_then_take_returns_the_block()
    {

        RearBlocks rears;
        const std::vector<int16_t> in = block(0);
        std::vector<int16_t> out(kSurroundBlock, 77);

        rears.put(0x1000, in.data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(out == in);
    }

    void take_miss_gives_silence()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kSurroundBlock, 77);

        CHECK(!rears.take(0x2000, out.data()));
        CHECK(out == std::vector<int16_t>(kSurroundBlock, 0));
    }

    void oldest_block_is_overwritten()
    {

        RearBlocks rears;

        for (uint32_t i = 0; i <= RearBlocks::kCapacity; i++) {
            rears.put(0x1000 + i * 0x300, block(int16_t(i)).data());
        }

        std::vector<int16_t> out(kSurroundBlock);

        CHECK(!rears.take(0x1000, out.data()));
        CHECK(rears.take(0x1000 + RearBlocks::kCapacity * 0x300, out.data()));
        CHECK(out == block(int16_t(RearBlocks::kCapacity)));
    }

    void take_frees_the_entry()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kSurroundBlock);

        rears.put(0x1000, block(5).data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(!rears.take(0x1000, out.data()));
    }

    void reused_key_takes_the_newest_block()
    {

        RearBlocks rears;
        std::vector<int16_t> out(kSurroundBlock);

        rears.put(0x1000, block(1).data());
        rears.put(0x1000, block(9).data());

        CHECK(rears.take(0x1000, out.data()));
        CHECK(out == block(9));
    }

    void build_quad_layout()
    {

        const int16_t stereo[] = { 1, 2, 3, 4 };
        const int16_t rear[] = { 9, 8 };
        int16_t out[8] = {};

        rs64::audio::build_quad(stereo, rear, 2, out);

        const int16_t want[] = { 1, 2, 9, 9, 3, 4, 8, 8 };

        for (int i = 0; i < 8; i++) {
            CHECK(out[i] == want[i]);
        }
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
    speed_keeps_whole_frames();
    sound_row_cycles_mono_stereo_surround();
    std::printf("surround_test OK\n");
    return 0;
}
