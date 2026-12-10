#include "video/hdr_display.h"
#include "util/debug_logs.h"

#include <atomic>
#include <cstdio>
#include <cwchar>
#include <mutex>
#include <vector>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dxgi1_6.h>
#pragma comment(lib, "dxgi.lib")
#endif

#if defined(__ANDROID__)
#include "main/android_host.h"
#endif

namespace rs64::video {

namespace {

std::mutex g_mutex;
HdrDisplay g_display;
std::atomic<bool> g_dirty{true};

#ifdef _WIN32

// Windows' SDR content brightness for the display whose GDI name is `device` (DXGI_OUTPUT_DESC::DeviceName), or 80 when it can't be read.
float sdr_white_nits(const wchar_t* device)
{

    UINT32 paths = 0;
    UINT32 modes = 0;

    if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &paths, &modes) != ERROR_SUCCESS)
    {
        return 80.0f;
    }

    std::vector<DISPLAYCONFIG_PATH_INFO> path_info(paths);
    std::vector<DISPLAYCONFIG_MODE_INFO> mode_info(modes);

    if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &paths, path_info.data(), &modes, mode_info.data(), nullptr) != ERROR_SUCCESS)
    {
        return 80.0f;
    }

    for (UINT32 i = 0; i < paths; i++) {
        DISPLAYCONFIG_SOURCE_DEVICE_NAME source{};

        source.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
        source.header.size = sizeof(source);
        source.header.adapterId = path_info[i].sourceInfo.adapterId;
        source.header.id = path_info[i].sourceInfo.id;

        if (DisplayConfigGetDeviceInfo(&source.header) != ERROR_SUCCESS || wcscmp(source.viewGdiDeviceName, device) != 0) continue;

        DISPLAYCONFIG_SDR_WHITE_LEVEL white{};

        white.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL;
        white.header.size = sizeof(white);
        white.header.adapterId = path_info[i].targetInfo.adapterId;
        white.header.id = path_info[i].targetInfo.id;

        if (DisplayConfigGetDeviceInfo(&white.header) == ERROR_SUCCESS) return white.SDRWhiteLevel / 1000.0f * 80.0f;
    }

    return 80.0f;
}

IDXGIFactory1* g_factory = nullptr;

#endif

}

HdrDisplay query_hdr_display(void* native_window)
{

    HdrDisplay d;

#ifdef _WIN32

    HMONITOR monitor = MonitorFromWindow(static_cast<HWND>(native_window), MONITOR_DEFAULTTONEAREST);

    if (g_factory && !g_factory->IsCurrent())
    {
        g_factory->Release();
        g_factory = nullptr;
    }

    if (!g_factory && FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&g_factory))))
    {
        return d;
    }

    IDXGIAdapter1* adapter = nullptr;

    for (UINT a = 0; !d.known && g_factory->EnumAdapters1(a, &adapter) != DXGI_ERROR_NOT_FOUND; a++) {
        IDXGIOutput* output = nullptr;

        for (UINT o = 0; !d.known && adapter->EnumOutputs(o, &output) != DXGI_ERROR_NOT_FOUND; o++) {
            DXGI_OUTPUT_DESC desc{};
            IDXGIOutput6* output6 = nullptr;

            if (SUCCEEDED(output->GetDesc(&desc)) && desc.Monitor == monitor && SUCCEEDED(output->QueryInterface(IID_PPV_ARGS(&output6)))) {
                DXGI_OUTPUT_DESC1 desc1{};

                if (SUCCEEDED(output6->GetDesc1(&desc1))) {
                    d.known = true;
                    d.hdr_on = desc1.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;
                    d.max_nits = desc1.MaxLuminance;
                    d.sdr_white_nits = sdr_white_nits(desc.DeviceName);
                }

                output6->Release();
            }

            output->Release();
        }

        adapter->Release();
    }

#elif defined(__ANDROID__)

    (void)native_window;

    const float peak = rs64::android::display_hdr();

    d.known = true;
    d.hdr_on = peak > 0.0f;
    d.max_nits = peak;
    d.sdr_white_nits = 203.0f;

#else
    (void)native_window;
#endif

    return d;
}

HdrDisplay hdr_display()
{

    std::lock_guard lock(g_mutex);

    return g_display;
}

void mark_hdr_display_dirty()
{
    g_dirty.store(true, std::memory_order_relaxed);
}

void refresh_hdr_display(void* native_window, int period)
{

    static int s_calls = 0;

    if (!g_dirty.exchange(false, std::memory_order_relaxed) && (++s_calls % period) != 0) return;

    const HdrDisplay d = query_hdr_display(native_window);

    std::lock_guard lock(g_mutex);

    const bool changed = d.known != g_display.known || d.hdr_on != g_display.hdr_on || d.max_nits != g_display.max_nits || d.sdr_white_nits != g_display.sdr_white_nits;

    g_display = d;

    static const bool s_log = recomp::dbg::env_on("ROGUESQ_LOG_SWAPCHAIN");

    if (changed && s_log)
    {
        fprintf(stderr, "[hdr] display: hdr=%d max=%.0f sdr_white=%.0f\n", d.hdr_on ? 1 : 0, d.max_nits, d.sdr_white_nits);
    }
}

}
