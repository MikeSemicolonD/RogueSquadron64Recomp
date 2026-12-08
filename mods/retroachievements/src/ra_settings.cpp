#include "ra_settings.h"

#include "json/json.hpp"

#include <fstream>

namespace rs64::ra {

namespace {

nlohmann::json read_json(const std::string& path)
{

    std::ifstream f(path, std::ios::binary);

    if (!f) return nlohmann::json::object();

    nlohmann::json j = nlohmann::json::parse(f, nullptr, false);

    return j.is_object() ? j : nlohmann::json::object();
}

std::string str(const nlohmann::json& j, const char* key)
{

    const auto it = j.find(key);

    return it != j.end() && it->is_string() ? it->get<std::string>() : std::string();
}

}

Settings load_settings(const std::string& path)
{

    const nlohmann::json j = read_json(path);

    return Settings{ str(j, "user"), str(j, "token"), str(j, "password") };
}

void save_settings(const std::string& path, const Settings& s)
{

    nlohmann::json j = read_json(path);

    j.erase("password");
    j["user"] = s.user;
    j["token"] = s.token;

    std::ofstream(path, std::ios::binary | std::ios::trunc) << j.dump(2) << "\n";
}

Settings after_login(Settings s, LoginResult r, const std::string& new_token)
{

    s.password.clear();

    if (r == LoginResult::Ok) s.token = new_token;
    if (r == LoginResult::Rejected) s.token.clear();

    return s;
}

}
