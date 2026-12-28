#include "game/mod_content/mod_trust.h"

#include <algorithm>
#include <fstream>
#include <iterator>
#include <mutex>
#include <string>
#include <unordered_set>

#include "util/sha256.h"

namespace fs = std::filesystem;

namespace rs64::mod_trust {

namespace {

std::mutex s_mutex;
std::unordered_set<std::string> s_hashes;
fs::path s_approved_list;
bool s_allow_all = false;

// Empty when the file can't be read, which no list holds.
std::string hash_of(const fs::path& library)
{

    std::ifstream f(library, std::ios::binary);

    if (!f)
    {
        return {};
    }

    const std::vector<char> data{ std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>() };

    return f.bad() ? std::string{} : sha256_hex(data);
}

void read_list(const fs::path& list)
{

    std::ifstream f(list);

    for (std::string line; std::getline(f, line);)
    {
        const std::string hash = line.substr(0, line.find_first_of(" \r"));

        if (hash.size() == 64) s_hashes.insert(hash);
    }
}

} // namespace

void init(const fs::path& shipped_list, const fs::path& approved_list)
{

    std::lock_guard lock(s_mutex);

    s_hashes.clear();
    s_approved_list = approved_list;
    read_list(shipped_list);
    read_list(approved_list);
}

void allow_all()
{

    std::lock_guard lock(s_mutex);

    s_allow_all = true;
}

bool allowed(const fs::path& library)
{

    const std::string hash = hash_of(library);
    std::lock_guard lock(s_mutex);

    return s_allow_all || s_hashes.count(hash) != 0;
}

bool all_allowed(const std::vector<fs::path>& libraries) {
    return std::all_of(libraries.begin(), libraries.end(), allowed);
}

bool approve(const std::vector<fs::path>& libraries)
{

    std::lock_guard lock(s_mutex);
    std::ofstream f(s_approved_list, std::ios::app);

    for (const fs::path& library : libraries)
    {
        const std::string hash = hash_of(library);

        if (hash.empty() || !s_hashes.insert(hash).second) continue;

        const auto name = library.filename().u8string();

        f << hash << ' ' << std::string(name.begin(), name.end()) << '\n';
    }

    f.flush();

    return f.good();
}

} // namespace rs64::mod_trust
