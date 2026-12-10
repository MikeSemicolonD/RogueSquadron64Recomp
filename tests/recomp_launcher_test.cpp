// The RecompLauncher channel against a stand-in launcher on a real pipe (Windows, unbuffered) or Unix socket: hello first, queued events after it, quiet read while a write waits, and hello again after a reconnect.
#include "main/recomp_launcher.h"
#include "check.h"
#include "json/json.hpp"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#else

#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#endif

using json = nlohmann::json;

namespace {

// One accepted connection of the stand-in launcher.
class Server {
public:
    explicit Server(const std::string& name) : name_(name)
    {

#if defined(_WIN32)

        listen_ = CreateNamedPipeA(name.c_str(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, 2, 0, 0, 0, nullptr);

#else

        sockaddr_un addr{};

        unlink(name.c_str());
        listen_ = socket(AF_UNIX, SOCK_STREAM, 0);
        addr.sun_family = AF_UNIX;
        snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", name.c_str());
        bind(listen_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
        listen(listen_, 2);

#endif

    }

    void accept_one()
    {

#if defined(_WIN32)
        ConnectNamedPipe(listen_, nullptr);
#else
        conn_ = ::accept(listen_, nullptr, nullptr);
#endif

    }

    void drop()
    {

#if defined(_WIN32)

        FlushFileBuffers(listen_);
        DisconnectNamedPipe(listen_);

#else

        close(conn_);
        conn_ = -1;

#endif

        buf_.clear();
    }

    // The next line the game sent, waiting for it.
    std::string line()
    {

        for (;;)
        {
            const size_t nl = buf_.find('\n');

            if (nl != std::string::npos)
            {
                std::string out = buf_.substr(0, nl);

                buf_.erase(0, nl + 1);

                return out;
            }

            char c[256];

#if defined(_WIN32)

            DWORD n = 0;

            if (!ReadFile(listen_, c, sizeof(c), &n, nullptr) || n == 0) return {};

#else

            const ssize_t n = recv(conn_, c, sizeof(c), 0);

            if (n <= 0) return {};

#endif

            buf_.append(c, (size_t)n);
        }
    }

    void send_line(const std::string& s)
    {

        const std::string text = s + "\n";

#if defined(_WIN32)

        DWORD n = 0;

        WriteFile(listen_, text.data(), (DWORD)text.size(), &n, nullptr);

#else
        ::send(conn_, text.data(), text.size(), 0);
#endif

    }

private:
    std::string name_;
    std::string buf_;

#if defined(_WIN32)
    HANDLE listen_ = INVALID_HANDLE_VALUE;
#else
    int listen_ = -1;
    int conn_ = -1;
#endif

};

void set_env(const char* name, const std::string& value)
{

#if defined(_WIN32)
    _putenv_s(name, value.c_str());
#else
    setenv(name, value.c_str(), 1);
#endif

}

}

int main()
{

#if defined(_WIN32)
    const std::string name = "\\\\.\\pipe\\RecompLauncher-rs64-unit-" + std::to_string(GetCurrentProcessId());
#else
    const std::string name = "/tmp/rs64-launcher-unit-" + std::to_string(getpid());
#endif

    Server server(name);

    set_env("RL_SESSION", name);

    // queued before any connection, sent after hello
    rs64::launcher::start();
    rs64::launcher::event("complete_mos_eisley", false);
    rs64::launcher::casual("replay");
    rs64::launcher::casual("mod invincibility");

    server.accept_one();

    // The launcher may write first, on a pipe with no buffer: the game must read while its hello waits, or both block.
    server.send_line("{\"t\":\"quiet\"}");

    const json hello = json::parse(server.line(), nullptr, false);

    CHECK(hello.value("t", "") == "hello");
    CHECK(hello.value("console", "") == "n64");
    CHECK(hello.value("memory", -1) == 0);
    CHECK(hello.value("game", "") == "roguesquadron64recomp");

    const json ev = json::parse(server.line(), nullptr, false);

    CHECK(ev.value("t", "") == "event");
    CHECK(ev.value("name", "") == "complete_mos_eisley");
    CHECK(!ev.contains("earlier"));
    CHECK(ev.contains("frame"));

    // only the first casual reason goes out
    const json cas = json::parse(server.line(), nullptr, false);

    CHECK(cas.value("t", "") == "casual");
    CHECK(cas.value("reason", "") == "replay");

    // quiet alone (the launcher sends it to every game) keeps the game's own banners: the launcher may have no list for it
    CHECK(!rs64::launcher::quiet());

    // with this game's list as well, the launcher toasts the same achievements
    server.send_line("{\"t\":\"list\",\"achievements\":[],\"unlocked\":[]}");

    const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(5);

    while (!rs64::launcher::quiet() && std::chrono::steady_clock::now() < until)
    {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }

    CHECK(rs64::launcher::quiet());

    // a dropped connection reconnects with hello, then the lines queued meanwhile
    server.drop();
    rs64::launcher::board(17, 7977);
    server.accept_one();

    CHECK(json::parse(server.line(), nullptr, false).value("t", "") == "hello");

    const json lb = json::parse(server.line(), nullptr, false);

    CHECK(lb.value("t", "") == "lboard");
    CHECK(lb.value("id", 0) == 17);
    CHECK(lb.value("value", 0) == 7977);

    std::printf("recomp_launcher_test: ok\n");
    std::fflush(stdout);

    // The worker thread is detached and never ends; leave without unwinding it.
    std::_Exit(0);
}
