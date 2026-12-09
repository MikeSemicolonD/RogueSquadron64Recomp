#pragma once

namespace rs64::video {

// The monitor the game window is on: whether Windows HDR is on for it, its reported peak and Windows' SDR content brightness, in nits. known is false off Windows.
struct HdrDisplay
{
    bool known = false;
    bool hdr_on = false;
    float max_nits = 0.0f;
    float sdr_white_nits = 80.0f;
};

// Reads it now for a native window (an HWND on Windows).
HdrDisplay query_hdr_display(void* native_window);

// The last result refresh_hdr_display stored.
HdrDisplay hdr_display();

// Re-reads when the window moved to another monitor (mark_hdr_display_dirty) or every `period` calls; logs a change under ROGUESQ_LOG_SWAPCHAIN.
void refresh_hdr_display(void* native_window, int period);
void mark_hdr_display_dirty();

}
