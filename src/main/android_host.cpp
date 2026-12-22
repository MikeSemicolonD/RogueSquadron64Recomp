#include "main/android_host.h"

#include <algorithm>
#include <android/choreographer.h>
#include <android/log.h>
#include <android/looper.h>
#include <android/native_window.h>
#include <csignal>
#include <cstdio>
#include <dlfcn.h>
#include <fcntl.h>
#include <jni.h>
#include <vector>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <ucontext.h>
#include <unistd.h>
#include <unwind.h>
#include "SDL.h"
#include "SDL_system.h"
#include "host_api/host_api.h"
#include "main/cli.h"
#include "game/game_state.h"
#include "util/debug_logs.h"
#include "ultramodern/ultramodern.hpp"

namespace rs64::android {
    using rs64::cli::kLogName;
    using rs64::cli::kPrevLogName;

    namespace {
        // SDL resolves relative paths against the APK's assets.
        bool read_asset(const std::string& path, std::string* out)
        {

            SDL_RWops* rw = SDL_RWFromFile(path.c_str(), "rb");

            if (!rw)
            {
                return false;
            }

            const Sint64 n = SDL_RWsize(rw);
            out->resize(n > 0 ? (size_t)n : 0);
            const size_t got = n > 0 ? SDL_RWread(rw, out->data(), 1, (size_t)n) : 0;
            SDL_RWclose(rw);

            return got == out->size();
        }

        // Deletes mods an earlier APK bundled and this one doesn't (recorded in mods/.bundled), so a dropped mod doesn't linger; the player's own mods were never bundled and stay.
        // Installs from before the record existed bundled the multiplayer menu mod, which multiplayer-native replaced.
        void remove_unbundled_mods(const std::filesystem::path& root, const std::vector<std::string>& bundled)
        {

            const std::filesystem::path record = root / ".bundled";
            std::vector<std::string> previous;
            std::ifstream in(record);

            if (in) {
                for (std::string line; std::getline(in, line);) {
                    if (!line.empty()) previous.push_back(line);
                }
            } else {
                previous.push_back("multiplayer");
            }

            in.close();

            for (const std::string& name : previous)
            {
                if (std::find(bundled.begin(), bundled.end(), name) == bundled.end()) {
                    std::error_code ec;

                    if (std::filesystem::remove_all(root / name, ec) > 0)
                    {
                        fprintf(stderr, "[mods] removed %s: no longer bundled\n", name.c_str());
                    }
                }
            }

            std::ofstream out(record, std::ios::binary);

            for (const std::string& name : bundled) {
                out << name << '\n';
            }
        }

        struct HintApi {
            using GetManager = void* (*)();
            using CreateSession = void* (*)(void*, const int32_t*, size_t, int64_t);
            using ReportActual = int (*)(void*, int64_t);
            using SetThreads = int (*)(void*, const pid_t*, size_t);
            using CloseSession = void (*)(void*);
            GetManager get_manager = nullptr;
            CreateSession create_session = nullptr;
            ReportActual report_actual = nullptr;
            SetThreads set_threads = nullptr;
            CloseSession close_session = nullptr;
        };

        constexpr int64_t kTargetWorkNs = 16'666'667;
        constexpr int kRescanReports = 600;

        // The calling thread (runs the display-list walk) plus the RT64 threads that record and present.
        std::vector<int32_t> find_render_threads(std::string& names)
        {

            std::vector<int32_t> tids;
            std::error_code ec;

            for (const auto& entry : std::filesystem::directory_iterator("/proc/self/task", ec))
            {
                std::ifstream comm(entry.path() / "comm");
                std::string name;
                std::getline(comm, name);

                if (name == "Gfx Thread" || name == "RT64 Workload" || name == "RT64 Present")
                {
                    tids.push_back(static_cast<int32_t>(std::stol(entry.path().filename().string())));
                    names += " " + name;
                }
            }

            const int32_t self = static_cast<int32_t>(gettid());

            if (std::find(tids.begin(), tids.end(), self) == tids.end()) {
                tids.push_back(self);
                names += " (caller)";
            }

            std::sort(tids.begin(), tids.end());

            return tids;
        }
    }

    namespace {
        int g_crash_fd = -1;
        constexpr int kFatalSignals[] = { SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT };
        struct sigaction g_prev_fatal[sizeof(kFatalSignals) / sizeof(kFatalSignals[0])];

        void crash_line(const char* text)
        {

            if (g_crash_fd >= 0) write(g_crash_fd, text, strlen(text));

            __android_log_write(ANDROID_LOG_FATAL, "RS64", text);
        }

        // One frame as library+offset, which addr2line resolves against the unstripped libmain.so.
        void crash_frame(const char* tag, uintptr_t pc)
        {

            Dl_info di{};
            const bool named = dladdr(reinterpret_cast<void*>(pc), &di) && di.dli_fname;
            const char* slash = named ? strrchr(di.dli_fname, '/') : nullptr;
            const char* lib = named ? (slash ? slash + 1 : di.dli_fname) : "?";
            char line[256];

            snprintf(line, sizeof(line), "[crash]   %s %s+0x%zx\n", tag, lib, (size_t)(named ? pc - (uintptr_t)di.dli_fbase : pc));
            crash_line(line);
        }

        _Unwind_Reason_Code crash_unwind(_Unwind_Context* ctx, void* count)
        {

            const uintptr_t pc = _Unwind_GetIP(ctx);

            if (pc == 0 || ++*static_cast<int*>(count) > 40) return _URC_END_OF_STACK;

            crash_frame("at", pc);

            return _URC_NO_REASON;
        }

        // The bytes at pc and the /proc/self/maps line holding it: tells generated code the system refused to run from a jump into empty memory.
        void crash_code(uintptr_t pc)
        {

            unsigned char code[16] = {};
            char line[512];
            int fds[2];

            // A pipe write from an unreadable address fails instead of faulting again.
            if (pipe(fds) == 0)
            {
                const bool readable = write(fds[1], reinterpret_cast<const void*>(pc), sizeof(code)) == (ssize_t)sizeof(code) && read(fds[0], code, sizeof(code)) == (ssize_t)sizeof(code);
                int n = snprintf(line, sizeof(line), "[crash]   code%s", readable ? "" : " unreadable");

                for (size_t i = 0; readable && i < sizeof(code); ++i) {
                    n += snprintf(line + n, sizeof(line) - n, " %02x", code[i]);
                }

                snprintf(line + n, sizeof(line) - n, "\n");
                crash_line(line);
                close(fds[0]);
                close(fds[1]);
            }

            const int maps = open("/proc/self/maps", O_RDONLY | O_CLOEXEC);

            if (maps < 0) return;

            char entry[400];
            size_t len = 0;
            char c;

            while (read(maps, &c, 1) == 1)
            {
                if (c != '\n')
                {
                    if (len < sizeof(entry) - 1) entry[len++] = c;

                    continue;
                }

                entry[len] = 0;
                len = 0;

                char* end = nullptr;
                const uintptr_t lo = strtoull(entry, &end, 16);
                const uintptr_t hi = (*end == '-') ? strtoull(end + 1, nullptr, 16) : 0;

                if (pc < lo || pc >= hi) continue;

                snprintf(line, sizeof(line), "[crash]   map %s\n", entry);
                crash_line(line);

                break;
            }

            close(maps);
        }

        // Writes the signal and the stack into rs64.log, then hands the signal to the handler before it (debuggerd's tombstone).
        void crash_handler(int sig, siginfo_t* si, void* uc)
        {

            char line[160];

            snprintf(line, sizeof(line), "[crash] signal %d code %d addr %p\n", sig, si ? si->si_code : 0, si ? si->si_addr : nullptr);
            crash_line(line);

#if defined(__aarch64__)
            // lr names the caller when the stack can't be unwound through generated code.
            crash_frame("pc", (uintptr_t)static_cast<ucontext_t*>(uc)->uc_mcontext.pc);
            crash_frame("lr", (uintptr_t)static_cast<ucontext_t*>(uc)->uc_mcontext.regs[30]);
            crash_code((uintptr_t)static_cast<ucontext_t*>(uc)->uc_mcontext.pc);
#elif defined(__x86_64__)
            crash_frame("pc", (uintptr_t)static_cast<ucontext_t*>(uc)->uc_mcontext.gregs[REG_RIP]);
            crash_code((uintptr_t)static_cast<ucontext_t*>(uc)->uc_mcontext.gregs[REG_RIP]);
#endif

            int count = 0;

            _Unwind_Backtrace(crash_unwind, &count);

            for (size_t i = 0; i < sizeof(kFatalSignals) / sizeof(kFatalSignals[0]); ++i)
            {
                if (kFatalSignals[i] != sig) continue;

                const struct sigaction& prev = g_prev_fatal[i];

                if (prev.sa_flags & SA_SIGINFO)
                {
                    prev.sa_sigaction(sig, si, uc);

                    return;
                }

                if (prev.sa_handler != SIG_DFL && prev.sa_handler != SIG_IGN)
                {
                    prev.sa_handler(sig);

                    return;
                }
            }

            signal(sig, SIG_DFL);
            raise(sig);
        }

        void install_crash_log(FILE* log)
        {

            g_crash_fd = log ? fileno(log) : -1;

            for (size_t i = 0; i < sizeof(kFatalSignals) / sizeof(kFatalSignals[0]); ++i)
            {
                struct sigaction sa{};

                sa.sa_sigaction = crash_handler;
                sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
                sigemptyset(&sa.sa_mask);
                sigaction(kFatalSignals[i], &sa, &g_prev_fatal[i]);
            }
        }
    }

    std::filesystem::path data_dir() {

        if (const char* ext = SDL_AndroidGetExternalStoragePath())
        {
            return std::filesystem::path(ext);
        }

        return std::filesystem::path(SDL_AndroidGetInternalStoragePath());
    }

    void start_logcat_pump() {

        static int fds[2];
        setvbuf(stdout, nullptr, _IOLBF, 0);
        setvbuf(stderr, nullptr, _IOLBF, 0);

        if (pipe(fds) != 0)
        {
            return;
        }

        // The log also goes to a file, with the previous run's kept beside it, for SAVE LOG.
        std::error_code ec;
        const std::filesystem::path dir = data_dir();
        std::filesystem::rename(dir / kLogName, dir / kPrevLogName, ec);
        static FILE* s_file = fopen((dir / kLogName).c_str(), "w");

        install_crash_log(s_file);

        dup2(fds[1], STDOUT_FILENO);
        dup2(fds[1], STDERR_FILENO);
        std::thread([] {
            char buf[1024];
            ssize_t n;
            size_t written = 0;

            while ((n = read(fds[0], buf, sizeof(buf) - 1)) > 0) {
                buf[n] = 0;
                __android_log_write(ANDROID_LOG_INFO, "RS64", buf);

                // Trace runs can log gigabytes, so the file stops at 64 MB.
                if (s_file && written < (64u << 20)) {
                    written += fwrite(buf, 1, (size_t)n, s_file);
                    fflush(s_file);
                }
            }
        }).detach();
    }

    bool save_log()
    {

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

        if (!env || !activity)
        {
            return false;
        }

        jboolean ok = JNI_FALSE;
        jclass cls = env->GetObjectClass(activity);
        jmethodID mid = env->GetStaticMethodID(cls, "saveLog", "(Ljava/lang/String;Ljava/lang/String;)Z");

        if (mid) {
            jstring prev = env->NewStringUTF((data_dir() / kPrevLogName).c_str());
            jstring cur = env->NewStringUTF((data_dir() / kLogName).c_str());
            ok = env->CallStaticBooleanMethod(cls, mid, prev, cur);
            env->DeleteLocalRef(prev);
            env->DeleteLocalRef(cur);
        }

        if (env->ExceptionCheck()) {
            env->ExceptionClear();
            ok = JNI_FALSE;
        }

        env->DeleteLocalRef(cls);
        env->DeleteLocalRef(activity);

        return ok == JNI_TRUE;
    }

    void load_env_file() {

        std::string baked;
        std::stringstream text;

        // A diagnostic APK's baked variables (-Prs64Env) come first, so the player's file can override them.
        if (read_asset("roguesq_env.txt", &baked)) text << baked << '\n';

        std::ifstream own(data_dir() / "roguesq_env.txt");

        // Streaming an empty buffer sets text's failbit, which would drop the baked lines too.
        if (own && own.peek() != std::ifstream::traits_type::eof()) text << own.rdbuf();

        std::string line;

        while (std::getline(text, line)) {
            if (!line.empty() && line.back() == '\r') {
                line.pop_back();
            }

            if (line.empty() || line[0] == '#') {
                continue;
            }

            size_t eq = line.find('=');

            if (eq == std::string::npos) {
                continue;
            }

            setenv(line.substr(0, eq).c_str(), line.substr(eq + 1).c_str(), 1);
        }
    }

    void install_bundled_mods()
    {

        std::string index;

        if (!read_asset("mods/index.txt", &index)) {
            fprintf(stderr, "[mods] no bundled mods\n");

            return;
        }

        const std::filesystem::path root = data_dir() / "mods";
        size_t start = 0;
        int count = 0;
        std::vector<std::string> bundled;

        while (start < index.size())
        {
            size_t end = index.find('\n', start);

            if (end == std::string::npos) {
                end = index.size();
            }

            const std::string rel = index.substr(start, end - start);
            start = end + 1;
            std::string data;

            if (rel.empty() || !read_asset("mods/" + rel, &data)) {
                continue;
            }

            const std::string top = rel.substr(0, rel.find('/'));

            if (std::find(bundled.begin(), bundled.end(), top) == bundled.end()) {
                bundled.push_back(top);
            }

            const std::filesystem::path dst = root / rel;
            std::error_code ec;
            std::filesystem::create_directories(dst.parent_path(), ec);
            std::ofstream(dst, std::ios::binary) << data;
            ++count;
        }

        remove_unbundled_mods(root, bundled);

        fprintf(stderr, "[mods] installed %d bundled mod file(s) into %s\n", count, root.string().c_str());
    }

    std::string pick_rom()
    {

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

        if (!env || !activity)
        {
            return {};
        }

        std::string path;
        jclass cls = env->GetObjectClass(activity);
        jmethodID mid = env->GetStaticMethodID(cls, "pickRom", "()Ljava/lang/String;");

        if (mid)
        {
            jstring js = static_cast<jstring>(env->CallStaticObjectMethod(cls, mid));

            if (js) {
                const char* s = env->GetStringUTFChars(js, nullptr);
                path = s ? s : "";
                env->ReleaseStringUTFChars(js, s);
                env->DeleteLocalRef(js);
            }
        }

        if (env->ExceptionCheck()) {
            env->ExceptionClear();
        }

        env->DeleteLocalRef(cls);
        env->DeleteLocalRef(activity);

        return path;
    }

    static float call_activity_float(const char* method)
    {

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

        if (!env || !activity)
        {
            return 0.0f;
        }

        float f = 0.0f;
        jclass cls = env->GetObjectClass(activity);
        jmethodID mid = env->GetStaticMethodID(cls, method, "()F");

        if (mid) {
            f = env->CallStaticFloatMethod(cls, mid);
        }

        if (env->ExceptionCheck()) {
            env->ExceptionClear();
        }

        env->DeleteLocalRef(cls);
        env->DeleteLocalRef(activity);

        return f;
    }

    float ime_fraction() {
        return call_activity_float("imeFraction");
    }

    float display_hdr() {
        return call_activity_float("displayHdr");
    }

    void wait_log_prompt()
    {

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

        if (!env || !activity)
        {
            return;
        }

        jclass cls = env->GetObjectClass(activity);
        jmethodID mid = env->GetStaticMethodID(cls, "waitLogPrompt", "()V");

        if (mid) env->CallStaticVoidMethod(cls, mid);

        if (env->ExceptionCheck()) env->ExceptionClear();

        env->DeleteLocalRef(cls);
        env->DeleteLocalRef(activity);
    }

    void apply_startup_ladder()
    {

        const char* ladder = recomp::dbg::env_str("ROGUESQ_STARTUP_LADDER");

        if (!ladder) return;

        std::vector<std::string> rungs;
        std::stringstream steps(ladder);

        for (std::string step; std::getline(steps, step, '/');) {
            rungs.push_back(step);
        }

        const int count = (int)rungs.size();
        const std::filesystem::path file = data_dir() / "startup_rung";
        int rung = 0;
        std::string saved_ladder;
        std::ifstream(file) >> rung >> saved_ladder;

        // Another APK's ladder says nothing about this one, nor does the launch that died under it.
        const bool same_ladder = saved_ladder == ladder;

        if (!same_ladder) rung = 0;

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());
        bool failed = false;

        if (env && activity)
        {
            jclass cls = env->GetObjectClass(activity);
            jmethodID mid = env->GetStaticMethodID(cls, "lastLaunchFailed", "()Z");

            failed = mid && env->CallStaticBooleanMethod(cls, mid);

            if (env->ExceptionCheck()) env->ExceptionClear();

            env->DeleteLocalRef(cls);
            env->DeleteLocalRef(activity);
        }

        // A rung that reached the menu stays; a launch that died climbs one.
        failed = failed && same_ladder;

        if (failed && rung <= count) ++rung;

        std::ofstream(file) << rung << ' ' << ladder;

        fprintf(stderr, "[ladder] rung %d of %d%s\n", std::min(rung, count), count, failed ? " (last launch died before the menu)" : "");

        for (int r = 0; r < std::min(rung, count); ++r) {
            std::stringstream vars(rungs[r]);

            for (std::string kv; std::getline(vars, kv, '+');) {
                const size_t eq = kv.find('=');

                setenv(kv.substr(0, eq).c_str(), kv.substr(eq + 1).c_str(), 0);
                fprintf(stderr, "[ladder]   %s\n", kv.c_str());
            }
        }

        if (rung > count) fprintf(stderr, "[ladder] every rung failed\n");
    }

    void startup_reached()
    {

        static bool s_done = false;

        if (s_done || std::strncmp(rs64_state_current_id(), "menu", 4) != 0)
        {
            return;
        }

        s_done = true;

        std::error_code ec;

        std::filesystem::remove(data_dir() / "startup_pending", ec);
    }

    void update_wifi_direct()
    {

        static int s_mode = 0;
        const int mode = rs64::host::flag("wifi_direct");

        if (mode == 0 && s_mode == 0)
        {
            return;
        }

        JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
        jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

        if (!env || !activity)
        {
            return;
        }

        jclass cls = env->GetObjectClass(activity);

        if (mode != s_mode) {
            s_mode = mode;
            jmethodID set = env->GetStaticMethodID(cls, "wifiDirect", "(I)V");

            if (set) {
                env->CallStaticVoidMethod(cls, set, mode);
            }

            if (env->ExceptionCheck()) {
                env->ExceptionClear();
            }

            fprintf(stderr, "[net] Wi-Fi Direct mode %d\n", mode);
        }

        int state = 0;
        jmethodID get = env->GetStaticMethodID(cls, "wifiDirectState", "()I");

        if (get) {
            state = env->CallStaticIntMethod(cls, get);
        }

        if (env->ExceptionCheck()) {
            env->ExceptionClear();
        }

        env->DeleteLocalRef(cls);
        env->DeleteLocalRef(activity);

        rs64::host::set_flag("wifi_direct_link", mode ? state : 0);
    }

    void set_window_frame_rate(void* native_window)
    {

        using SetFrameRate = int32_t (*)(ANativeWindow*, float, int8_t);

        static const auto s_fn = [] {

            void* lib = dlopen("libnativewindow.so", RTLD_NOW);
            void* sym = lib ? dlsym(lib, "ANativeWindow_setFrameRate") : nullptr;

            if (!sym) {
                sym = dlsym(RTLD_DEFAULT, "ANativeWindow_setFrameRate");
            }

            fprintf(stderr, "[perf] ANativeWindow_setFrameRate %s\n", sym ? "found" : "unavailable");

            return reinterpret_cast<SetFrameRate>(sym);
        }();

        static const int s_rate = recomp::dbg::env_int("ROGUESQ_ANDROID_FRAME_RATE", 60);

        if (!s_fn || !native_window || s_rate <= 0)
        {
            return;
        }

        constexpr int8_t kCompatFixedSource = 1;

        int32_t rc = s_fn(static_cast<ANativeWindow*>(native_window), static_cast<float>(s_rate), kCompatFixedSource);

        fprintf(stderr, "[perf] ANativeWindow_setFrameRate(%d, FIXED_SOURCE) = %d\n", s_rate, rc);
    }

    void start_vsync_source()
    {

        if (!recomp::dbg::env_on("ROGUESQ_ANDROID_VSYNC_VI", true))
        {
            return;
        }

        std::thread([] {

            ALooper_prepare(0);

            static AChoreographer* s_choreo = AChoreographer_getInstance();

            if (!s_choreo)
            {
                fprintf(stderr, "[vsync] no choreographer, the VI keeps its timer\n");
                return;
            }

            static AChoreographer_frameCallback s_tick = [](long frame_time_ns, void*) {

                ultramodern::signal_display_vsync(frame_time_ns);
                AChoreographer_postFrameCallback(s_choreo, s_tick, nullptr);
            };

            AChoreographer_postFrameCallback(s_choreo, s_tick, nullptr);
            fprintf(stderr, "[vsync] VI follows the display's vsync\n");

            while (true)
            {
                ALooper_pollOnce(-1, nullptr, nullptr, nullptr);
            }
        }).detach();
    }

    void perf_report_work(int64_t work_ns)
    {

        static const bool s_on = recomp::dbg::env_on("ROGUESQ_ANDROID_PERF_HINT", true);
        static HintApi s_api;
        static void* s_manager = nullptr;
        static void* s_session = nullptr;
        static std::vector<int32_t> s_tids;
        static int s_reports = 0;
        static bool s_init = false;

        if (!s_on)
        {
            return;
        }

        if (!s_init)
        {
            s_init = true;
            s_api.get_manager = reinterpret_cast<HintApi::GetManager>(dlsym(RTLD_DEFAULT, "APerformanceHint_getManager"));
            s_api.create_session = reinterpret_cast<HintApi::CreateSession>(dlsym(RTLD_DEFAULT, "APerformanceHint_createSession"));
            s_api.report_actual = reinterpret_cast<HintApi::ReportActual>(dlsym(RTLD_DEFAULT, "APerformanceHint_reportActualWorkDuration"));
            s_api.set_threads = reinterpret_cast<HintApi::SetThreads>(dlsym(RTLD_DEFAULT, "APerformanceHint_setThreads"));
            s_api.close_session = reinterpret_cast<HintApi::CloseSession>(dlsym(RTLD_DEFAULT, "APerformanceHint_closeSession"));
            s_manager = s_api.get_manager ? s_api.get_manager() : nullptr;

            fprintf(stderr, "[perf] ADPF manager=%p setThreads=%s\n", s_manager, s_api.set_threads ? "yes" : "no");
        }

        if (!s_manager || !s_api.create_session || !s_api.report_actual)
        {
            return;
        }

        if (!s_session || (s_reports % kRescanReports) == 0) {
            std::string names;
            std::vector<int32_t> tids = find_render_threads(names);

            if (!tids.empty() && tids != s_tids)
            {
                if (s_session && s_api.set_threads)
                {
                    s_api.set_threads(s_session, tids.data(), tids.size());
                } else {
                    if (s_session && s_api.close_session) {
                        s_api.close_session(s_session);
                    }

                    s_session = s_api.create_session(s_manager, tids.data(), tids.size(), kTargetWorkNs);
                }

                s_tids = std::move(tids);

                fprintf(stderr, "[perf] ADPF session=%p on %zu threads:%s\n", s_session, s_tids.size(), names.c_str());
            }
        }

        ++s_reports;

        if (s_session && work_ns > 0) {
            s_api.report_actual(s_session, work_ns);
        }
    }
}

void rs64::android::register_jvm_service()
{

    static JavaVM* s_vm = nullptr;
    JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());

    if (!env || env->GetJavaVM(&s_vm) != JNI_OK || !s_vm)
    {
        return;
    }

    rs64::host::add_service("android.jvm", s_vm);
}

std::string rs64::android::launch_extra(const char* name)
{

    JNIEnv* env = static_cast<JNIEnv*>(SDL_AndroidGetJNIEnv());
    jobject activity = static_cast<jobject>(SDL_AndroidGetActivity());

    if (!env || !activity)
    {
        return {};
    }

    std::string out;
    jobject intent = env->CallObjectMethod(activity, env->GetMethodID(env->GetObjectClass(activity), "getIntent", "()Landroid/content/Intent;"));

    if (intent) {
        jstring key = env->NewStringUTF(name);
        jstring value = static_cast<jstring>(env->CallObjectMethod(intent, env->GetMethodID(env->GetObjectClass(intent), "getStringExtra", "(Ljava/lang/String;)Ljava/lang/String;"), key));

        if (value) {
            const char* s = env->GetStringUTFChars(value, nullptr);

            out = s ? s : "";
            env->ReleaseStringUTFChars(value, s);
            env->DeleteLocalRef(value);
        }

        env->DeleteLocalRef(key);
        env->DeleteLocalRef(intent);
    }

    if (env->ExceptionCheck()) env->ExceptionClear();

    env->DeleteLocalRef(activity);

    return out;
}
