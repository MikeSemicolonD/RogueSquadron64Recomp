#include "ra_settings.h"
#include "ra_tick.h"
#include "check.h"
#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>

using namespace rs64::ra;

static std::string read_file(const std::string& path)
{

    std::ifstream f(path, std::ios::binary);
    std::stringstream ss;

    ss << f.rdbuf();

    return ss.str();
}

int main()
{

    const Settings with_password{ "pilot", "", "hunter2" };
    const Settings with_token{ "pilot", "tok123", "" };

    // password_removed_after_ok
    Settings s = after_login(with_password, LoginResult::Ok, "newtok");
    CHECK(s.password.empty());
    CHECK(s.token == "newtok");
    CHECK(s.user == "pilot");

    // password_removed_after_reject
    s = after_login(with_password, LoginResult::Rejected, "");
    CHECK(s.password.empty());
    CHECK(s.token.empty());

    // token_dropped_on_reject
    s = after_login(with_token, LoginResult::Rejected, "");
    CHECK(s.token.empty());
    CHECK(s.user == "pilot");

    // token_kept_on_network_error
    s = after_login(with_token, LoginResult::NetworkError, "");
    CHECK(s.token == "tok123");

    // a password tried while the network is down is still dropped
    s = after_login(with_password, LoginResult::NetworkError, "");
    CHECK(s.password.empty());

    const std::string path = "ra_core_test_settings.json";

    // save_keeps_unknown_keys
    std::ofstream(path, std::ios::binary) << "{ \"popup_note\": 7, \"user\": \"old\", \"password\": \"pw\" }";
    save_settings(path, with_token);

    const std::string text = read_file(path);

    CHECK(text.find("popup_note") != std::string::npos);

    // save_never_writes_password
    CHECK(text.find("password") == std::string::npos);
    CHECK(text.find("hunter2") == std::string::npos);

    Settings back = load_settings(path);
    CHECK(back.user == "pilot");
    CHECK(back.token == "tok123");
    CHECK(back.password.empty());

    save_settings(path, with_password);
    CHECK(read_file(path).find("hunter2") == std::string::npos);

    // a hand-written password is read
    std::ofstream(path, std::ios::binary) << "{ \"user\": \"pilot\", \"password\": \"pw\" }";
    CHECK(load_settings(path).password == "pw");

    // a missing or broken file is empty settings
    std::remove(path.c_str());
    CHECK(load_settings(path).user.empty());
    std::ofstream(path, std::ios::binary) << "not json";
    CHECK(load_settings(path).token.empty());
    std::remove(path.c_str());

    // tick_at_30: every presented frame is a game frame
    Tick t30;

    for (int i = 0; i < 6; ++i)
    {
        CHECK(t30.step(1.0 / 30));
    }

    // tick_at_60_logic: every other one
    Tick t60;

    CHECK(!t60.step(1.0 / 60));
    CHECK(t60.step(1.0 / 60));
    CHECK(!t60.step(1.0 / 60));
    CHECK(t60.step(1.0 / 60));

    // float frame times never drop or double a tick over a long run
    Tick tf;
    int ticks = 0;

    for (int i = 0; i < 6000; ++i)
    {
        if (tf.step((float)(1.0 / 60))) ++ticks;
    }

    CHECK(ticks == 3000);

    std::printf("ra_core_test: ok\n");

    return 0;
}
