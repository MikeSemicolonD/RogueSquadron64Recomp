#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <vector>

namespace rs64::audio {

    // Samples in one MusyX mixer block (one 768-byte stereo output buffer).
    constexpr uint32_t kSurroundBlock = 192;

    // One rear block as interleaved rear-left, rear-right pairs.
    constexpr uint32_t kRearSamples = kSurroundBlock * 2;

    // Android's and the browser's outputs are stereo only.
#if defined(__EMSCRIPTEN__) || defined(__ANDROID__)
    constexpr bool kSurroundOutput = false;
#else
    constexpr bool kSurroundOutput = true;
#endif

    // The Sound Settings STEREO row: MONO is the game's mono bit, which wins over the host's SURROUND setting.
    enum class SoundMode { Mono, Stereo, Surround };

    inline SoundMode sound_mode(bool mono_bit, bool surround)
    {
        return mono_bit ? SoundMode::Mono : (surround ? SoundMode::Surround : SoundMode::Stereo);
    }

    inline SoundMode next_sound_mode(SoundMode mode, bool surround_ok)
    {

        switch (mode) {
        case SoundMode::Mono: return SoundMode::Stereo;
        case SoundMode::Stereo: return surround_ok ? SoundMode::Surround : SoundMode::Mono;
        default: return SoundMode::Mono;
        }
    }

    // Splits one voice's rear sample between rear left and rear right by that voice's front gains. The sqrt(2) keeps a centered voice at the level the mono rear gave each speaker.
    inline void split_rear(int16_t sample, int16_t gain_l, int16_t gain_r, int32_t& rear_l, int32_t& rear_r)
    {

        const float l = std::fabs((float)gain_l);
        const float r = std::fabs((float)gain_r);
        const float norm = std::sqrt(l * l + r * r);

        if (norm == 0.0f) {
            rear_l += sample;
            rear_r += sample;
            return;
        }

        const float scale = (float)sample * 1.41421356f / norm;

        rear_l += (int32_t)std::lround(scale * l);
        rear_r += (int32_t)std::lround(scale * r);
    }

    inline int16_t clamp_s16(int32_t v)
    {
        return (int16_t)std::clamp(v, -32768, 32767);
    }

    // Rear blocks captured at the mixer's fold, keyed by the RDRAM offset of the stereo buffer they belong to. The mixer runs on the SP thread and the buffer is queued later on the AI thread.
    class RearBlocks
    {
    public:
        // The game cycles 16 output buffers, so a block can wait that many mixer tasks before it is played.
        static constexpr uint32_t kCapacity = 32;

        void put(uint32_t key, const int16_t* rear)
        {

            std::lock_guard<std::mutex> lock(mutex_);
            Entry* slot = nullptr;

            for (Entry& e : entries_) {
                if (e.used && e.key == key) slot = &e;
            }

            if (slot == nullptr)
            {
                slot = &entries_[next_];
                next_ = (next_ + 1) % kCapacity;
            }

            slot->key = key;
            slot->used = true;
            std::memcpy(slot->samples.data(), rear, sizeof(slot->samples));
        }

        // Copies and frees the block for key; on a miss writes silence and returns false.
        bool take(uint32_t key, int16_t* out)
        {

            std::lock_guard<std::mutex> lock(mutex_);

            for (Entry& e : entries_) {
                if (e.used && e.key == key) {
                    std::memcpy(out, e.samples.data(), sizeof(e.samples));
                    e.used = false;

                    return true;
                }
            }

            std::memset(out, 0, sizeof(int16_t) * kRearSamples);
            return false;
        }

    private:
        struct Entry
        {
            uint32_t key = 0;
            bool used = false;
            std::array<int16_t, kRearSamples> samples{};
        };

        std::mutex mutex_;
        std::array<Entry, kCapacity> entries_{};
        uint32_t next_ = 0;
    };

    // The N64 plays the first sample of each stereo pair (the high half of the big-endian word) as left. RDRAM holds the word host-endian, so the int16
    // view has right first: swapping each pair back puts left first, as the game panned it.
    inline void swap_stereo(int16_t* samples, size_t frames)
    {

        for (size_t f = 0; f < frames; f++) {
            std::swap(samples[f * 2], samples[f * 2 + 1]);
        }
    }

    // Interleaves stereo frames and rear pairs into 4.0 (L, R, rear left, rear right) or, for channels 6, 5.1 frames (L, R, center, LFE, rear left,
    // rear right) with center and LFE silent: written ourselves, so SDL never upmixes 4.0 and feeds the center speaker the front pair's average.
    inline void build_quad(const int16_t* stereo, const int16_t* rear, uint32_t frames, int16_t* out, uint32_t channels = 4)
    {

        const uint32_t back = channels == 6 ? 4 : 2;

        for (uint32_t f = 0; f < frames; f++) {
            int16_t* o = out + f * channels;

            std::fill(o, o + channels, int16_t(0));
            o[0] = stereo[f * 2];
            o[1] = stereo[f * 2 + 1];
            o[back] = rear[f * 2];
            o[back + 1] = rear[f * 2 + 1];
        }
    }

    // Keeps one frame of every `rate` (the game clock's speed), carrying the fraction in owed between calls.
    inline void speed_frames(const int16_t* in, size_t frames, uint32_t channels, double rate, double& owed, std::vector<int16_t>& out)
    {

        out.clear();

        for (size_t f = 0; f < frames; f++) {
            owed += 1.0 / rate;

            while (owed >= 1.0) {
                out.insert(out.end(), in + f * channels, in + (f + 1) * channels);
                owed -= 1.0;
            }
        }
    }

}
