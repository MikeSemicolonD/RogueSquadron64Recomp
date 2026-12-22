// The Discord socket is found in every folder a normal, Flatpak or Snap Discord puts it in, against a stand-in socket.
#include "main/discord_socket.h"
#include "check.h"
#include <cstdio>
#include <filesystem>
#include <string>

namespace fs = std::filesystem;

static int listen_at(const std::string& path)
{

    const int fd = socket(AF_UNIX, SOCK_STREAM, 0);

    CHECK(fd >= 0);

    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", path.c_str());

    CHECK(bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
    CHECK(listen(fd, 1) == 0);

    return fd;
}

int main()
{

    char dir[] = "/tmp/rs64-discord-XXXXXX";

    CHECK(mkdtemp(dir) != nullptr);

    const std::string root = dir;

    CHECK(rs64::discord::open_socket(root, 0) == -1);

    for (const char* folder : { "", "app/com.discordapp.Discord/", ".flatpak/com.discordapp.Discord/xdg-run/", "snap.discord/" }) {
        const std::string path = root + "/" + folder + "discord-ipc-3";

        fs::create_directories(fs::path(path).parent_path());

        const int server = listen_at(path);
        const int client = rs64::discord::open_socket(root, 3);

        CHECK(client >= 0);
        CHECK(rs64::discord::open_socket(root, 4) == -1);

        close(client);
        close(server);
        fs::remove(path);
    }

    fs::remove_all(root);

    std::printf("discord_socket_test: ok\n");

    return 0;
}
