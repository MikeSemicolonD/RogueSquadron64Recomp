#pragma once
// Finds and opens the Discord client's local IPC socket on Linux and macOS.
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <cstdio>
#include <string>

namespace rs64::discord {

// Where Discord puts its socket under the runtime folder: directly in it, or in a subfolder when installed from Flatpak or Snap.
static constexpr const char* kSocketFolders[] = {
    "", "app/com.discordapp.Discord/", ".flatpak/com.discordapp.Discord/xdg-run/", "snap.discord/"
};

// A socket connected to discord-ipc-<slot>, or -1.
inline int open_socket(const std::string& runtime_dir, int slot)
{

    for (const char* folder : kSocketFolders) {
        const std::string path = runtime_dir + "/" + folder + "discord-ipc-" + std::to_string(slot);
        const int fd = socket(AF_UNIX, SOCK_STREAM, 0);

        if (fd < 0)
        {
            return -1;
        }

#if defined(SO_NOSIGPIPE)
        int one = 1;
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif

        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", path.c_str());

        if (connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
            return fd;
        }

        ::close(fd);
    }

    return -1;
}

}
