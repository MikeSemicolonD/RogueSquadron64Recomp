// mod_data/retroachievements/login.json: the RetroAchievements sign-in (user and token; a hand-written password is used once and removed).
#pragma once
#include <string>

namespace rs64::ra {

struct Settings {
    std::string user;
    std::string token;
    std::string password;
};

enum class LoginResult { Ok, Rejected, NetworkError };

Settings load_settings(const std::string& path);

// Writes user and token only, keeping any other keys already in the file.
void save_settings(const std::string& path, const Settings& s);

// The settings after a sign-in attempt: the password is always dropped, the token is dropped when the server rejects it and kept when it can't be reached.
Settings after_login(Settings s, LoginResult r, const std::string& new_token);

}
