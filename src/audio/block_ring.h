#pragma once

#include <array>
#include <atomic>
#include <cstdint>

namespace rs64::audio {

    // The game's ring of finished 768-byte output blocks (8.7 ms each).
    constexpr uint32_t kRingBlocks = 16;
    constexpr uint32_t kRingBlockBytes = 0x300;

    // The game reserves every block up to the one before the play index.
    constexpr uint32_t kFullRingLead = kRingBlocks - 2;

    // Blocks kept reserved ahead of the one playing. A block is mixed one VI after it is reserved, so two VIs (4 blocks) of it are never slack.
    // 5 played blocks late in missions: a hitch on the game thread is followed by a catch-up that plays several at once.
    constexpr uint32_t kShortRingLead = 7;

    struct RingSpan
    {
        uint32_t write;
        uint32_t stop;
    };

    // The blocks to reserve this VI: from write up to stop, none when they are equal.
    inline RingSpan ring_span(uint32_t write, uint32_t play, uint32_t lead)
    {

        const uint32_t ready = (write - play - 1) % kRingBlocks;

        // With a short lead, more than that ahead means the play index passed the write index in a stall: restart past the blocks that play before the next mix.
        if (lead < kFullRingLead && ready > lead) {
            write = (play + 3) % kRingBlocks;
        }

        const uint32_t stop = (play + 1 + lead) % kRingBlocks;

        return { write, (write % kRingBlocks) == stop ? write : stop };
    }

    // Which ring blocks the mixer has written since they last played, by RDRAM offset. The mixer writes on the SP thread and the AI thread plays.
    class RenderedBlocks
    {
    public:
        void put(uint32_t addr)
        {
            slot(addr).store(true, std::memory_order_release);
        }

        // False for a block that comes up to play before it was mixed.
        bool take(uint32_t addr)
        {
            return slot(addr).exchange(false, std::memory_order_acq_rel);
        }

        uint32_t count() const
        {

            uint32_t n = 0;

            for (const std::atomic<bool>& s : slots_) {
                n += s.load(std::memory_order_relaxed) ? 1 : 0;
            }

            return n;
        }

    private:
        std::atomic<bool>& slot(uint32_t addr)
        {
            return slots_[(addr / kRingBlockBytes) % slots_.size()];
        }

        std::array<std::atomic<bool>, kRingBlocks * 2> slots_{};
    };

}
