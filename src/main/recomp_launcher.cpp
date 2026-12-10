#include "main/recomp_launcher.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include "json/json.hpp"
#include "util/debug_logs.h"

#if defined(__ANDROID__)
#include "main/android_host.h"
#endif

#if defined(_WIN32)

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#else

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#endif

namespace rs64::launcher {
namespace {

using json = nlohmann::json;

constexpr auto kRetry = std::chrono::seconds(2);
constexpr auto kPoll = std::chrono::milliseconds(50);

std::mutex s_mtx;
std::deque<std::string> s_pending;
std::string s_session;
std::atomic<bool> s_on{false};
std::atomic<bool> s_quiet{false};

// The launcher sent this game's list, so it has achievements to toast: it sends quiet to every game, list or not.
std::atomic<bool> s_listed{false};
std::atomic<bool> s_casual_sent{false};
std::atomic<uint32_t> s_frame{0};

int last_error()
{

#if defined(_WIN32)
    return (int)GetLastError();
#else
    return errno;
#endif

}

// One non-blocking connection to the launcher: a Windows named pipe, a Unix socket, or Android's tcp:<port>:<key>.
class Channel {
public:
    bool open(const std::string& session)
    {

#if defined(_WIN32)

        h_ = CreateFileA(session.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);

        // The launcher keeps a spare pipe instance, so a busy pipe frees up soon.
        if (h_ == INVALID_HANDLE_VALUE && GetLastError() == ERROR_PIPE_BUSY && WaitNamedPipeA(session.c_str(), 500)) {
            h_ = CreateFileA(session.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
        }

        DWORD mode = PIPE_READMODE_BYTE | PIPE_NOWAIT;

        return h_ != INVALID_HANDLE_VALUE && SetNamedPipeHandleState(h_, &mode, nullptr, nullptr);

#else

        const bool tcp = session.rfind("tcp:", 0) == 0;
        const size_t colon = tcp ? session.find(':', 4) : std::string::npos;
        int rc = -1;

        if (tcp && colon != std::string::npos)
        {
            sockaddr_in addr{};

            fd_ = socket(AF_INET, SOCK_STREAM, 0);
            addr.sin_family = AF_INET;
            addr.sin_port = htons((uint16_t)std::atoi(session.c_str() + 4));
            addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            rc = fd_ < 0 ? -1 : connect(fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));

            // The key for this start goes first; the launcher closes a connection that doesn't send it.
            out_ = session.substr(colon + 1) + "\n";
        } else if (!tcp) {
            sockaddr_un addr{};

            fd_ = socket(AF_UNIX, SOCK_STREAM, 0);
            addr.sun_family = AF_UNIX;
            snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", session.c_str());
            rc = fd_ < 0 ? -1 : connect(fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
        }

        if (rc != 0)
        {
            return false;
        }

        fcntl(fd_, F_SETFL, fcntl(fd_, F_GETFL, 0) | O_NONBLOCK);

        return true;

#endif

    }

    void close()
    {

#if defined(_WIN32)

        if (h_ != INVALID_HANDLE_VALUE) {
            CloseHandle(h_);
        }

        h_ = INVALID_HANDLE_VALUE;

#else

        if (fd_ >= 0) {
            ::close(fd_);
        }

        fd_ = -1;

#endif

        in_.clear();
        out_.clear();
        out_queued_ = false;
    }

    bool is_open() const
    {

#if defined(_WIN32)
        return h_ != INVALID_HANDLE_VALUE;
#else
        return fd_ >= 0;
#endif

    }

    // A line written ahead of the queue (hello).
    void say(const std::string& line)
    {
        out_ += line + "\n";
    }

    // Reads what arrived and writes what fits, never waiting. Queued lines leave the queue only once fully written,
    // so one cut off by a drop is sent again whole on the next connection. False when the connection is gone.
    bool pump(std::deque<std::string>& lines, bool (*next)(std::string&), void (*done)())
    {

        if (!read_lines(lines))
        {
            return false;
        }

        for (;;)
        {
            if (out_.empty())
            {
                std::string line;

                if (!next(line)) return true;

                out_ = line + "\n";
                out_queued_ = true;
            }

            const long n = write_some(out_.data(), out_.size());

            if (n < 0)
            {
                return false;
            }

            out_.erase(0, (size_t)n);

            if (!out_.empty()) return true;

            if (out_queued_) done();

            out_queued_ = false;
        }
    }

private:
    // Bytes written (0 when the launcher hasn't read yet), -1 when the connection is gone.
    long write_some(const char* p, size_t size)
    {

#if defined(_WIN32)

        DWORD n = 0;

        return WriteFile(h_, p, (DWORD)size, &n, nullptr) ? (long)n : -1;

#else

#if defined(MSG_NOSIGNAL)
        const int flags = MSG_NOSIGNAL;
#else
        const int flags = 0;
#endif

        const ssize_t n = send(fd_, p, size, flags);

        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
        {
            return 0;
        }

        return n < 0 ? -1 : (long)n;

#endif

    }

    bool read_lines(std::deque<std::string>& out)
    {

        char buf[4096];

        for (;;)
        {

#if defined(_WIN32)

            DWORD avail = 0;
            DWORD n = 0;

            if (!PeekNamedPipe(h_, nullptr, 0, nullptr, &avail, nullptr))
            {
                return false;
            }

            if (avail == 0) break;

            if (!ReadFile(h_, buf, avail < sizeof(buf) ? avail : (DWORD)sizeof(buf), &n, nullptr) || n == 0)
            {
                return false;
            }

#else

            const ssize_t n = recv(fd_, buf, sizeof(buf), 0);

            if (n == 0)
            {
                return false;
            }

            if (n < 0) {
                if (errno == EAGAIN || errno == EWOULDBLOCK) break;

                return false;
            }

#endif

            in_.append(buf, (size_t)n);
        }

        for (size_t nl = in_.find('\n'); nl != std::string::npos; nl = in_.find('\n'))
        {
            out.push_back(in_.substr(0, nl));
            in_.erase(0, nl + 1);
        }

        return true;
    }

#if defined(_WIN32)
    HANDLE h_ = INVALID_HANDLE_VALUE;
#else
    int fd_ = -1;
#endif

    std::string in_;
    std::string out_;
    bool out_queued_ = false;
};

std::string hello()
{
    return json{ { "t", "hello" }, { "sdk", "rs64" }, { "console", "n64" }, { "memory", 0 }, { "game", "roguesquadron64recomp" }, { "version", RS64_VERSION_STRING } }.dump();
}

// Without a launcher the lines go nowhere; ROGUESQ_LOG_LAUNCHER logs them anyway, to check a replay's events.
bool logging()
{

    static const bool s_trace = recomp::dbg::env_on("ROGUESQ_LOG_LAUNCHER");

    return s_trace || s_on.load();
}

bool front(std::string& line)
{

    std::lock_guard<std::mutex> lock(s_mtx);

    if (s_pending.empty())
    {
        return false;
    }

    line = s_pending.front();

    return true;
}

void pop_front()
{

    std::lock_guard<std::mutex> lock(s_mtx);

    s_pending.pop_front();
}

void queue(json j)
{

    if (!s_on.load())
    {
        return;
    }

    std::lock_guard<std::mutex> lock(s_mtx);

    s_pending.push_back(j.dump());
}

void worker()
{

    Channel ch;
    auto next_try = std::chrono::steady_clock::now();
    bool told = false;

    for (;;)
    {
        std::this_thread::sleep_for(kPoll);

        if (!ch.is_open())
        {
            if (std::chrono::steady_clock::now() < next_try) continue;

            next_try = std::chrono::steady_clock::now() + kRetry;

            if (!ch.open(s_session))
            {
                if (!told) fprintf(stderr, "[launcher] can't reach %s (error %d), retrying every 2 s\n", s_session.c_str(), last_error());

                told = true;
                ch.close();

                continue;
            }

            ch.say(hello());
            fprintf(stderr, "[launcher] connected\n");
        }

        std::deque<std::string> lines;

        if (!ch.pump(lines, front, pop_front))
        {
            fprintf(stderr, "[launcher] disconnected\n");
            ch.close();

            continue;
        }

        for (const std::string& line : lines)
        {
            const json m = json::parse(line, nullptr, false);

            if (m.is_object() && m.value("t", "") == "quiet") s_quiet.store(true);
            if (m.is_object() && m.value("t", "") == "list") s_listed.store(true);
        }
    }
}

}

void start()
{

    const char* env = recomp::dbg::env_str("RL_SESSION");
    std::string session = env ? env : "";

#if defined(__ANDROID__)
    if (session.empty()) session = rs64::android::launch_extra("RL_SESSION");
#endif

    if (session.empty() || s_on.exchange(true))
    {
        return;
    }

    s_session = session;
    std::thread(worker).detach();

    fprintf(stderr, "[launcher] achievements channel on\n");
}

void frame_tick()
{
    s_frame.fetch_add(1, std::memory_order_relaxed);
}

void event(const std::string& name, bool earlier)
{

    json j = { { "t", "event" }, { "name", name }, { "frame", s_frame.load() } };

    if (earlier) j["earlier"] = true;

    if (logging()) fprintf(stderr, "[launcher] event=%s%s\n", name.c_str(), earlier ? " (earlier)" : "");

    queue(std::move(j));
}

void board(int id, int32_t value)
{

    if (logging()) fprintf(stderr, "[launcher] lboard=%d:%d\n", id, value);

    queue({ { "t", "lboard" }, { "id", id }, { "value", value }, { "frame", s_frame.load() } });
}

void save_loaded()
{
    queue({ { "t", "save_loaded" }, { "frame", s_frame.load() } });
}

void casual(const std::string& reason)
{

    if (!logging() || s_casual_sent.exchange(true))
    {
        return;
    }

    fprintf(stderr, "[launcher] casual=%s\n", reason.c_str());
    queue({ { "t", "casual" }, { "reason", reason } });
}

bool quiet()
{
    return s_quiet.load() && s_listed.load();
}

}
