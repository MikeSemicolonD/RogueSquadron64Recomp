#include "audio/block_ring.h"
#include "check.h"

#include <cstdint>
#include <cstdio>

namespace {

    using namespace rs64::audio;

    // Runs VIs of 1.91 blocks each, reserving at most 3 blocks a VI as the game does, and returns the most blocks ever reserved ahead.
    uint32_t most_ahead(uint32_t lead, int stall_at)
    {

        uint32_t write = 0;
        uint32_t play = 0;
        uint32_t most = 0;
        double clock = 0.0;

        for (int vi = 0; vi < 600; vi++) {
            clock += vi == stall_at ? 11.0 : 1.91;
            play = uint32_t(clock) % kRingBlocks;

            const RingSpan span = ring_span(write, play, lead);

            write = span.write;

            for (int n = 0; n < 3 && (write % kRingBlocks) != span.stop % kRingBlocks; n++) {
                write = (write + 1) % kRingBlocks;
            }

            const uint32_t ahead = (write - play - 1) % kRingBlocks;

            if (vi > 20 && (vi < stall_at || vi > stall_at + 20)) {
                CHECK(ahead + 1 >= lead);
                most = ahead > most ? ahead : most;
            }
        }

        return most;
    }

    void full_lead_is_the_games_own_stop()
    {

        for (uint32_t play = 0; play < kRingBlocks; play++) {
            CHECK(ring_span(play, play, kFullRingLead).stop == (play + 15) % kRingBlocks);
        }
    }

    void a_filled_ring_reserves_nothing()
    {

        const RingSpan span = ring_span(12, 4, 7);

        CHECK(span.write == 12);
        CHECK(span.stop == 12);

        // The game leaves its index at 16 when it stops at the end of the ring.
        CHECK(ring_span(16, 8, 7).stop == 16);
    }

    void short_lead_holds_and_recovers_from_a_stall()
    {
        CHECK(most_ahead(kShortRingLead, 300) == kShortRingLead);
    }

    void a_block_counts_as_mixed_once()
    {

        RenderedBlocks blocks;
        const uint32_t base = 0x162280;

        for (uint32_t i = 0; i < kRingBlocks; i++) {
            blocks.put(base + i * kRingBlockBytes);
        }

        CHECK(blocks.count() == kRingBlocks);
        CHECK(blocks.take(base));
        CHECK(!blocks.take(base));
        CHECK(blocks.take(base + kRingBlockBytes));
    }

}

int main()
{

    full_lead_is_the_games_own_stop();
    a_filled_ring_reserves_nothing();
    short_lead_holds_and_recovers_from_a_stall();
    a_block_counts_as_mixed_once();

    std::printf("block_ring_test OK\n");

    return 0;
}
