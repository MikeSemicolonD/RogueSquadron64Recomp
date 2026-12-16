#pragma once

#include <array>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <vector>

namespace rs64::audio {

    // Samples in one MusyX mixer block (one 768-byte stereo output buffer).
    constexpr uint32_t kSurroundBlock = 192;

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

    // Rear (S) blocks captured at the mixer's fold, keyed by the RDRAM offset of the stereo buffer they belong to. The mixer runs on the SP thread and the buffer is queued later on the AI thread.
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

            std::memset(out, 0, sizeof(int16_t) * kSurroundBlock);
            return false;
        }

    private:
        struct Entry
        {
            uint32_t key = 0;
            bool used = false;
            std::array<int16_t, kSurroundBlock> samples{};
        };

        std::mutex mutex_;
        std::array<Entry, kCapacity> entries_{};
        uint32_t next_ = 0;
    };

    // Interleaves stereo frames and a mono rear into 4.0 frames: L, R, rear, rear.
    inline void build_quad(const int16_t* stereo, const int16_t* rear, uint32_t frames, int16_t* out)
    {

        for (uint32_t f = 0; f < frames; f++) {
            out[f * 4] = stereo[f * 2];
            out[f * 4 + 1] = stereo[f * 2 + 1];
            out[f * 4 + 2] = rear[f];
            out[f * 4 + 3] = rear[f];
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
