// hook_helpers.h — public C-linkage surface of hook_helpers.cpp (host entry
// points for the rogue_squadron.toml hooks + shared pacing/scene state),
// declared once so the other host TUs stop re-`extern`-ing these by hand.
#ifndef RS64_HOOK_HELPERS_H
#define RS64_HOOK_HELPERS_H

#include <cstdint>

extern "C" {
    // Per-VI tick counter (bumped by the VI hook).
    extern volatile unsigned g_vi_tick;
    // Boot START-pulse gate for the attract-title handoff.
    extern volatile int g_boot_pulse_start;
    // menuOverlayInit action id; 9 = attribution.
    extern volatile int g_current_scene;

    // Current cinematic loop iteration (for RDRAM-dump arming).
    unsigned long long rs64_cine_iter_get(void);
    // Rewrite a matpool-region SET_COLOR_IMAGE to a safe target (FB guard).
    void rs64_neutralize_matpool_cimg(uint8_t* rdram, uint32_t dl_phys);
    // DRAW DISTANCE multiplier the culls use (setting or ROGUESQ_DRAW_DIST, capped for the legacy terrain).
    float rs64_draw_dist_setting(void);
    // The mod ship flying as the craft ("" for a stock craft), and making one fly (0 when no enabled mod has it).
    const char* rs64_ships_flying_id(void);
    int rs64_ships_fly(const char* id);
    int rs64_ships_count(void);
    // A change on the game's SOUND SETTINGS page goes to roguesq_video.json (called each present).
    void rs64_sound_settings_sync(const uint8_t* rdram);
}

#endif // RS64_HOOK_HELPERS_H
