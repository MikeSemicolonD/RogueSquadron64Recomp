// main.h — the public C-linkage surface of main.cpp and input_host.cpp consumed by other host
// TUs (window/fullscreen, quit, touch layout, throttle and the reloc guard).
#ifndef RS64_MAIN_H
#define RS64_MAIN_H

#include <cstdint>

extern "C" {
    void rs64_set_fullscreen(int on);
    int  rs64_get_fullscreen(void);
    void rs64_toggle_fullscreen(void);
    void rs64_menu_request_quit(void);
    void rs64_touch_layout_request(void);
    float rs64_throttle_live(void);
    float rs64_throttle_cruise_live(void);
    float rs64_ls_throttle(float live);
    float rs64_ls_cruise(float live);
    int rs64_atst_head_live(float* x, float* y);
    int rs64_ls_head(int live, float* x, float* y);
    void rs64_reloc_guard_tick(uint8_t* rdram);
    void rs64_ls_present(uint8_t* rdram, int overlay);
}

#endif // RS64_MAIN_H
