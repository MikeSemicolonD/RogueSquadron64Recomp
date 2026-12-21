#pragma once

#include <cstdint>
#include <filesystem>
#include <string>

namespace rs64::android {
    // App-specific external files dir (adb-pushable: /sdcard/Android/data/<pkg>/files); internal storage as fallback.
    std::filesystem::path data_dir();
    // Redirects stdout/stderr into logcat (tag "RS64") through a pipe and a reader thread.
    void start_logcat_pump();
    // SAVE LOG's Android side: the previous and current run's logs as one file in Downloads/RS64 (MainActivity.saveLog). False on failure.
    bool save_log();
    // setenv() for every NAME=VALUE line of data_dir()/roguesq_env.txt; '#' starts a comment line.
    void load_env_file();
    // Copies the APK's bundled mods (assets/mods, listed in index.txt) into data_dir()/mods, overwriting older copies.
    void install_bundled_mods();
    // Opens the system file picker (MainActivity.pickRom) and blocks until it closes. Returns a private copy's path, or "" if cancelled.
    std::string pick_rom();
    // The on-screen keyboard's height as a fraction of the window (MainActivity.imeFraction), 0 when hidden.
    float ime_fraction();
    // The display's desired peak in nits when it shows HDR (MainActivity.displayHdr), 0 otherwise.
    float display_hdr();
    // Blocks until MainActivity's prompt to share a failed launch's log is answered; returns at once when there is none.
    void wait_log_prompt();
    // ROGUESQ_STARTUP_LADDER (a diagnostic APK): each launch that died before its first menu sets one more of its steps for the next, kept in data_dir()/startup_rung. Before anything reads the environment.
    void apply_startup_ladder();
    // Deletes the startup_pending marker MainActivity creates at launch once the game first shows a menu, so only a launch that died before one offers its log. Call once a frame.
    void startup_reached();
    // Passes the co-op lobby's wifi_direct flag (0 off, 1 host, 2 join, 3 joined) to MainActivity.wifiDirect and its link back as wifi_direct_link (0 none, 1 connecting, 2 linked). Call once a frame.
    void update_wifi_direct();
    // ANativeWindow_setFrameRate(FIXED_SOURCE) at ROGUESQ_ANDROID_FRAME_RATE (default 60, 0 = leave the display alone). API 30+.
    void set_window_frame_rate(void* native_window);
    // Feeds the display's vsyncs (AChoreographer) to the VI thread, which then fires a VI on each one at 60 Hz. ROGUESQ_ANDROID_VSYNC_VI=0 keeps the timer.
    void start_vsync_source();
    // ADPF: reports one display list's CPU time to a hint session on the render threads (Gfx, RT64 Workload/Present). API 33+; ROGUESQ_ANDROID_PERF_HINT=0 disables.
    void perf_report_work(int64_t work_ns);
    // Publishes the game's JavaVM as the host service "android.jvm", for native mods that call Java (the retroachievements mod's HTTP). Before the mods load.
    void register_jvm_service();
    // A string extra of the intent that started the game (RecompLauncher passes RL_SESSION this way), "" if none.
    std::string launch_extra(const char* name);
}
