// The retroachievements mod: runs the RetroAchievements set for this game on the game's RAM through rcheevos' rc_client, softcore only.
#include "ra_http.h"
#include "ra_settings.h"
#include "ra_tick.h"
#include "rs64/host_api.h"
#include "recomp.h"

#include "rc_client.h"
#include "json/json.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <mutex>
#include <set>
#include <string>
#include <vector>

#if defined(_WIN32)
#define MOD_VISIBLE __declspec(dllexport)
#else
#define MOD_VISIBLE __attribute__((visibility("default")))
#endif

#define MOD_EXPORT extern "C" MOD_VISIBLE

extern "C" {
MOD_VISIBLE uint32_t recomp_api_version = 1;
}

namespace {

using rs64::ra::LoginResult;
using rs64::ra::Settings;

// The USA v1.0 dump, the only one the recomp accepts (the host API has no ROM access).
constexpr const char* kGameHash = "47cac4e2a6309458342f21a9018ffbf0";
// In the mod's own folder, not with the roguesq_*.json settings: launchers back those up as save data, and this holds a credential.
constexpr const char* kSettingsFile = "login.json";
constexpr const char* kModId = "retroachievements";
constexpr uint32_t kRdramSize = 0x800000u;

#if defined(_WIN32)
constexpr const char* kPlatform = "Windows";
#elif defined(__ANDROID__)
constexpr const char* kPlatform = "Android";
#elif defined(__APPLE__)
constexpr const char* kPlatform = "macOS";
#else
constexpr const char* kPlatform = "Linux";
#endif

constexpr float kUnlockSeconds = 4.0f;
// rc_client.c RC_CLIENT_ACHIEVEMENT_WARNING_ID: ids from here up are the server's local warnings (e.g. Unknown Emulator), never sent or counted.
constexpr uint32_t kWarningId = 101000001u;

const rs64_host_api* g_api = nullptr;
rc_client_t* g_client = nullptr;
uint8_t* g_rdram = nullptr;
int g_stack_delta = 0;

// ROGUESQ_RA_SHOW_BLOCKED: a trigger that does not count still shows its banner (it still submits nothing).
bool g_show_blocked = false;

// Spectator mode still marks a trigger unlocked for the session; these were never sent, so the list keeps them locked.
std::set<uint32_t> g_uncounted;

// rc_client callbacks run on the game thread: the HTTP worker posts them here and the frame hook drains them.
std::mutex g_post_mtx;
std::vector<std::function<void()>> g_posted;

void post(std::function<void()> fn)
{

    std::lock_guard<std::mutex> lk(g_post_mtx);

    g_posted.push_back(std::move(fn));
}

void drain()
{

    std::vector<std::function<void()>> run;

    std::unique_lock<std::mutex> lk(g_post_mtx);

    run.swap(g_posted);
    lk.unlock();

    for (auto& fn : run) fn();
}

void logf(const char* fmt, const std::string& a, const std::string& b = "")
{

    char line[512];

    std::snprintf(line, sizeof(line), fmt, a.c_str(), b.c_str());
    g_api->log(line);
}

std::string settings_path()
{
    return std::string(g_api->mod_data_dir(kModId)) + kSettingsFile;
}

uint32_t RC_CCONV read_memory(uint32_t address, uint8_t* buffer, uint32_t num_bytes, rc_client_t*)
{

    if (!g_rdram) return 0;

    // The boot worker's stack block in a HIGH RESOLUTION boot: sets read a return address from it, and a low resolution boot puts it g_stack_delta away.
    constexpr uint32_t kWorkerStackLo = 0x163E00;
    constexpr uint32_t kWorkerStackHi = 0x166030;

    uint32_t i = 0;

    // Raw host order (each word byte-swapped), as N64 emulators expose RDRAM and as N64 sets are written.
    for (; i < num_bytes && address + i < kRdramSize; ++i)
    {
        uint32_t a = address + i;

        if (a >= kWorkerStackLo && a < kWorkerStackHi) a += (uint32_t)g_stack_delta;

        buffer[i] = a < kRdramSize ? g_rdram[a] : 0;
    }

    return i;
}

void RC_CCONV server_call(const rc_api_request_t* request, rc_client_server_callback_t callback, void* callback_data, rc_client_t*)
{

    const std::string body = request->post_data ? request->post_data : "";
    const std::string type = request->content_type ? request->content_type : "";

    rs64::ra::http_request(request->url, body, type, [callback, callback_data](int status, std::string reply) {
        static const bool s_trace = [] {

            const char* t = std::getenv("ROGUESQ_LOG_RA");

            return t && *t && *t != '0';
        }();

        if (s_trace && reply.find("\"MemAddr\"") != std::string::npos) fprintf(stderr, "[ra] set: %s\n", reply.c_str());

        post([callback, callback_data, status, reply = std::move(reply)] {
            rc_api_server_response_t r{};

            r.body = reply.c_str();
            r.body_length = reply.size();
            r.http_status_code = status ? status : RC_API_SERVER_RESPONSE_RETRYABLE_CLIENT_ERROR;
            callback(&r, callback_data);
        });
    });
}

void RC_CCONV log_message(const char* message, const rc_client_t*)
{
    logf("[ra] %s", message);
}

void RC_CCONV game_loaded(int result, const char* error, rc_client_t* client, void*)
{

    if (result != RC_OK)
    {
        logf("[ra] the set did not load: %s", error ? error : "unknown error");

        return;
    }

    const rc_client_game_t* game = rc_client_get_game_info(client);
    rc_client_user_game_summary_t sum{};

    rc_client_get_user_game_summary(client, &sum);

    char line[256];

    std::snprintf(line, sizeof(line), "[ra] loaded %s: %u achievements, %u unlocked", game ? game->title : "?", sum.num_core_achievements, sum.num_unlocked_achievements);
    g_api->log(line);
}

void load_game()
{

    // On at load locks spectator mode (no session) for the whole game, so it starts on only when already blocked; the frame hook switches it after.
    rc_client_set_spectator_mode_enabled(g_client, g_api->get_flag("achievements_blocked") ? 1 : 0);
    rc_client_begin_load_game(g_client, kGameHash, game_loaded, nullptr);
}

LoginResult login_result(int result)
{

    if (result == RC_OK) return LoginResult::Ok;
    if (result == RC_INVALID_CREDENTIALS || result == RC_EXPIRED_TOKEN || result == RC_ACCESS_DENIED) return LoginResult::Rejected;

    return LoginResult::NetworkError;
}

// The ACCOUNT page's status line.
std::string g_account_status = "NOT SIGNED IN";

void RC_CCONV logged_in(int result, const char* error, rc_client_t* client, void*)
{

    const rc_client_user_t* user = rc_client_get_user_info(client);
    Settings s = rs64::ra::load_settings(settings_path());

    s = rs64::ra::after_login(s, login_result(result), user && user->token ? user->token : "");

    if (user && user->username) s.user = user->username;

    rs64::ra::save_settings(settings_path(), s);

    if (result != RC_OK)
    {
        logf("[ra] sign-in failed: %s", error ? error : "unknown error");
        g_account_status = login_result(result) == LoginResult::Rejected ? "WRONG USERNAME OR PASSWORD" : "CAN'T REACH RETROACHIEVEMENTS";

        return;
    }

    logf("[ra] signed in as %s", user ? user->display_name : "?");
    g_account_status = std::string("SIGNED IN AS ") + (user ? user->display_name : "?");
    load_game();
}

void start()
{

    const Settings s = rs64::ra::load_settings(settings_path());

    if (s.user.empty()) {
        g_api->log("[ra] not signed in");

        return;
    }

    g_account_status = "SIGNING IN";

    if (!s.password.empty()) {
        rc_client_begin_login_with_password(g_client, s.user.c_str(), s.password.c_str(), logged_in, nullptr);

        return;
    }

    if (s.token.empty()) {
        g_api->log("[ra] not signed in");
        g_account_status = "NOT SIGNED IN";

        return;
    }

    rc_client_begin_login_with_token(g_client, s.user.c_str(), s.token.c_str(), logged_in, nullptr);
}

// A word of a composed row in the menu's language (host flag text_language: 0 English, 1 German, 2 French); fixed lines translate through menu_text.json.
const char* word(const char* en, const char* de, const char* fr)
{

    const int lang = g_api ? g_api->get_flag("text_language") : 0;

    return lang == 1 ? de : lang == 2 ? fr : en;
}

std::string points_text(uint32_t points)
{
    return std::to_string(points) + (points == 1 ? word(" POINT", " PUNKT", " POINT") : word(" POINTS", " PUNKTE", " POINTS"));
}

// The unlock banner, with the achievement's badge downloaded once into the mod's folder.
void show_unlock(const rc_client_achievement_t* a)
{

    // Started from RecompLauncher, which shows its own toasts for the same achievements.
    if (g_api->get_flag("launcher_quiet"))
    {
        return;
    }

    const std::string text = std::string(a->title) + "  (" + points_text(a->points) + ")";
    const std::string path = std::string(g_api->mod_data_dir(kModId)) + "badge_" + a->badge_name + ".png";
    char url[256] = {};

    if (std::FILE* f = std::fopen(path.c_str(), "rb"))
    {
        std::fclose(f);
        g_api->banner(text.c_str(), path.c_str(), kUnlockSeconds);

        return;
    }

    if (rc_client_achievement_get_image_url(a, RC_CLIENT_ACHIEVEMENT_STATE_UNLOCKED, url, sizeof(url)) != RC_OK)
    {
        g_api->banner(text.c_str(), nullptr, kUnlockSeconds);

        return;
    }

    rs64::ra::http_request(url, "", "", [text, path](int status, std::string body) {
        bool saved = false;

        if (status == 200 && !body.empty())
        {
            if (std::FILE* f = std::fopen(path.c_str(), "wb")) {
                saved = std::fwrite(body.data(), 1, body.size(), f) == body.size();
                std::fclose(f);
            }
        }

        g_api->banner(text.c_str(), saved ? path.c_str() : nullptr, kUnlockSeconds);
    });
}

void RC_CCONV on_event(const rc_client_event_t* e, rc_client_t* client)
{

    const bool spectating = rc_client_get_spectator_mode_enabled(client) != 0;

    if (e->type == RC_CLIENT_EVENT_ACHIEVEMENT_TRIGGERED && e->achievement)
    {
        if (e->achievement->id >= kWarningId)
        {
            logf("[ra] server warning: %s", e->achievement->title);

            return;
        }

        if (spectating) {
            logf("[ra] trigger \"%s\" not counted (see the [ach] blocked line)", e->achievement->title);
            g_uncounted.insert(e->achievement->id);

            if (g_show_blocked) show_unlock(e->achievement);

            return;
        }

        logf("[ra] unlocked \"%s\"", e->achievement->title);
        show_unlock(e->achievement);

        return;
    }

    if (e->type == RC_CLIENT_EVENT_LEADERBOARD_SUBMITTED && e->leaderboard)
    {
        logf(spectating ? "[ra] leaderboard \"%s\" %s not counted" : "[ra] leaderboard \"%s\" %s", e->leaderboard->title, e->leaderboard->tracker_value ? e->leaderboard->tracker_value : "");

        return;
    }

    if (e->type == RC_CLIENT_EVENT_LEADERBOARD_STARTED && e->leaderboard) logf("[ra] leaderboard \"%s\" started", e->leaderboard->title);
    if (e->type == RC_CLIENT_EVENT_LEADERBOARD_FAILED && e->leaderboard) logf("[ra] leaderboard \"%s\" failed", e->leaderboard->title);
    if (e->type == RC_CLIENT_EVENT_SERVER_ERROR && e->server_error) logf("[ra] server error: %s", e->server_error->error_message ? e->server_error->error_message : "?");
    if (e->type == RC_CLIENT_EVENT_DISCONNECTED) g_api->log("[ra] offline: unlocks will be sent when the connection is back");
    if (e->type == RC_CLIENT_EVENT_RECONNECTED) g_api->log("[ra] back online: pending unlocks sent");
}

// rc_client_idle about once a second while no achievement is checked.
constexpr int kIdleFrames = 30;

// rc_client runs on the logic thread's frames and, while none run, on the retrace thread.
std::mutex g_rc_mtx;
std::atomic<uint32_t> g_logic_frames{ 0 };

// Once per game frame, after its logic: the set reads memory the frame finished writing, as an emulator reads it between frames.
// The retrace thread runs alongside the logic and would see a frame half written.
void logic_frame(uint8_t* rdram)
{

    static rs64::ra::Tick s_tick;
    static int s_idle = 0;
    static int s_blocked = -1;

    std::lock_guard<std::mutex> lk(g_rc_mtx);

    g_logic_frames.fetch_add(1);
    g_rdram = rdram;
    g_stack_delta = g_api->get_flag("worker_stack_delta");
    drain();

    if (rc_client_get_load_game_state(g_client) != RC_CLIENT_LOAD_GAME_STATE_DONE) return;

    const int blocked = g_api->get_flag("achievements_blocked") ? 1 : 0;

    if (blocked != s_blocked)
    {
        s_blocked = blocked;
        rc_client_set_spectator_mode_enabled(g_client, blocked);
    }

    if (g_api->get_flag("game_paused"))
    {
        if (++s_idle >= kIdleFrames) {
            s_idle = 0;
            rc_client_idle(g_client);
        }

        return;
    }

    if (s_tick.step(g_api->frame_seconds())) rc_client_do_frame(g_client);
}

int on_logic_frame(uint32_t, uint8_t* rdram, void*, void*)
{

    logic_frame(rdram);

    return RS64_HOOK_CONTINUE;
}

// Each retrace: the sign-in at boot, then server replies and the session kept alive through stretches with no logic frame (cutscenes, loading).
int on_frame(uint32_t, uint8_t* rdram, void*, void*)
{

    static bool s_started = false;
    static int s_idle = 0;
    static uint32_t s_seen = 0;

    if (!s_started) {
        std::lock_guard<std::mutex> lk(g_rc_mtx);

        g_rdram = rdram;
        s_started = true;
        start();
    }

    if (++s_idle < kIdleFrames)
    {
        return RS64_HOOK_CONTINUE;
    }

    s_idle = 0;

    const uint32_t frames = g_logic_frames.load();

    if (frames == s_seen) {
        std::lock_guard<std::mutex> lk(g_rc_mtx);

        drain();
        rc_client_idle(g_client);
    }

    s_seen = frames;

    return RS64_HOOK_CONTINUE;
}

// ---- ACHIEVEMENTS and ACCOUNT pages ----

constexpr int kRowsPerPage = 5;
constexpr size_t kRowChars = 30;

// The menu pressed-buttons word and its bits: A 0x8000, START 0x1000.
constexpr uint32_t kPressedWord = 0x8013A960u;
constexpr uint32_t kConfirmBits = 0x9000u;
constexpr int kSwallowFrames = 15;

// The ACCOUNT page's rows (roguesq_menu.json) and the menu cursor's byte.
constexpr int kUserRow = 0, kPassRow = 1, kSignRow = 2;
constexpr uint32_t kCursor = 0x800CE7C4u;

struct Row {
    std::string title;
    std::string description;
    uint32_t points = 0;
    bool unlocked = false;
};

std::vector<Row> g_rows;
int g_page = 0;
int g_picked = -1;

// 1 = typing the username, 2 = the password.
int g_typing = 0;

// The field Enter was pressed in, for the game thread.
std::atomic<int> g_entered{0};
std::string g_user_in;
std::string g_pass_in;
bool g_text_on = false;
int g_swallow = 0;

// Pad frames ignored after typing starts: the A press that opened the row is still in the pressed word.
int g_type_guard = 0;

std::string upper(std::string s)
{

    for (char& c : s)
    {
        if (c >= 'a' && c <= 'z') c = (char)(c - 'a' + 'A');
    }

    return s;
}

std::string fit(const std::string& s, size_t n)
{
    return s.size() <= n ? s : s.substr(0, n - 2) + "..";
}

void refresh_rows()
{

    g_rows.clear();

    if (rc_client_get_load_game_state(g_client) != RC_CLIENT_LOAD_GAME_STATE_DONE) return;

    rc_client_achievement_list_t* list = rc_client_create_achievement_list(g_client, RC_CLIENT_ACHIEVEMENT_CATEGORY_CORE, RC_CLIENT_ACHIEVEMENT_LIST_GROUPING_LOCK_STATE);

    if (!list) return;

    std::vector<const rc_client_achievement_t*> all;

    for (uint32_t b = 0; b < list->num_buckets; ++b)
    {
        const rc_client_achievement_bucket_t& bucket = list->buckets[b];

        for (uint32_t i = 0; i < bucket.num_achievements; ++i)
        {
            if (bucket.achievements[i]->id < kWarningId) all.push_back(bucket.achievements[i]);
        }
    }

    // The buckets split the set by unlock state; rc_client keeps the core set in one array in set order, so address order is the set's order.
    std::sort(all.begin(), all.end());

    for (const rc_client_achievement_t* a : all)
    {
        g_rows.push_back(Row{ a->title, a->description, a->points, a->unlocked != 0 && !g_uncounted.count(a->id) });
    }

    rc_client_destroy_achievement_list(list);
}

int page_count()
{
    return std::max(1, ((int)g_rows.size() + kRowsPerPage - 1) / kRowsPerPage);
}

const char* text(std::string& buf, std::string v)
{

    buf = std::move(v);

    return buf.c_str();
}

const char* list_status(void*)
{

    static std::string b;

    if (rc_client_get_user_info(g_client) == nullptr) return text(b, "NOT SIGNED IN: OPEN ACCOUNT");
    if (g_rows.empty()) return text(b, "LOADING THE SET");

    if (g_picked >= 0 && g_picked < (int)g_rows.size())
    {
        const Row& r = g_rows[(size_t)g_picked];

        return text(b, upper(r.description) + "  (" + points_text(r.points) + ")" + (r.unlocked ? word("  UNLOCKED", "  FREIGESCHALTET", "  DEBLOQUE") : ""));
    }

    int unlocked = 0;

    for (const Row& r : g_rows)
    {
        if (r.unlocked) ++unlocked;
    }

    return text(b, std::to_string(unlocked) + word(" OF ", " VON ", " SUR ") + std::to_string(g_rows.size()) + word(" UNLOCKED", " FREIGESCHALTET", " DEBLOQUES"));
}

const char* row_text(int i)
{

    static std::string b[kRowsPerPage];
    const int k = g_page * kRowsPerPage + i;

    if (k >= (int)g_rows.size()) return text(b[i], " ");

    const Row& r = g_rows[(size_t)k];

    // '$' draws the host's padlock, as on co-op's locked games.
    return text(b[i], upper(fit(r.title, kRowChars)) + (r.unlocked ? "" : " $"));
}

const char* page_text(void*)
{

    static std::string b;

    return text(b, "< " + std::to_string(g_page + 1) + word(" OF ", " VON ", " SUR ") + std::to_string(page_count()) + " >");
}

// A field's text with a blinking caret (the host makes the '|' and '.' glyphs); the menu font has no asterisk, so a password shows as dots. A space keeps an empty one blank.
std::string typed(const std::string& v, bool hide, bool typing)
{

    const bool caret = typing && (std::chrono::steady_clock::now().time_since_epoch() / std::chrono::milliseconds(500)) % 2 == 0;
    const std::string t = (hide ? std::string(v.size(), '.') : upper(v)) + (caret ? "|" : "");

    return t.empty() ? " " : t;
}

void type_key(const char* utf8, int key)
{

    std::string& field = g_typing == 1 ? g_user_in : g_pass_in;

    if (utf8)
    {
        if (field.size() < 64) field += utf8;

        return;
    }

    if (key == '\b' && !field.empty()) field.pop_back();
    if (key == '\r') g_entered = g_typing;
}

void sign_in_or_out();

void type_in(int field)
{

    // Signed in, the page only signs out.
    if (rc_client_get_user_info(g_client)) return;

    g_typing = field;
    g_type_guard = kSwallowFrames;
}

// The typed rows take the pad while typing; the keyboard is on exactly then, and Return (bound to A) is swallowed after.
int menu_pad(uint32_t, uint8_t* rdram, void*, void*)
{

    uint32_t& pressed = *(uint32_t*)(rdram + (kPressedWord - 0x80000000u));
    uint8_t& cursor = rdram[(kCursor - 0x80000000u) ^ 3];
    const int entered = g_entered.exchange(0);

    if (g_typing && !g_api->get_flag("menu_page_shown")) g_typing = 0;

    // Enter goes on from the username to the password, and from there signs in.
    if (g_typing && entered == 1)
    {
        cursor = kPassRow;
        type_in(2);
    } else if (g_typing && entered == 2) {
        cursor = kSignRow;
        g_typing = 0;
        sign_in_or_out();
    }

    if (g_typing && !g_text_on)
    {
        g_api->text_input(1);
        g_text_on = true;
    } else if (!g_typing && g_text_on) {
        g_api->text_input(0);
        g_text_on = false;
        g_swallow = kSwallowFrames;
    }

    if (g_swallow > 0)
    {
        --g_swallow;
        pressed &= ~kConfirmBits;
    }

    if (!g_typing) return RS64_HOOK_CONTINUE;

    // Keys bound to pad buttons (Backspace, Space) are typing, not the pad; A from a controller finishes.
    if (g_type_guard > 0 || g_api->any_key_held())
    {
        if (g_type_guard > 0) --g_type_guard;

        pressed = 0;

        return RS64_HOOK_CONTINUE;
    }

    if (pressed & kConfirmBits)
    {
        const bool same = cursor == (g_typing == 1 ? kUserRow : kPassRow);

        g_typing = 0;

        // A click on another row ends the typing and works that row.
        if (!same) return RS64_HOOK_CONTINUE;
    }

    pressed = 0;

    return RS64_HOOK_CONTINUE;
}

void sign_in_or_out()
{

    if (rc_client_get_user_info(g_client))
    {
        Settings s = rs64::ra::load_settings(settings_path());

        rc_client_logout(g_client);
        s.token.clear();
        rs64::ra::save_settings(settings_path(), s);
        g_rows.clear();
        g_account_status = "NOT SIGNED IN";
        g_api->log("[ra] signed out");

        return;
    }

    if (g_user_in.empty() || g_pass_in.empty())
    {
        g_account_status = "TYPE YOUR USERNAME AND PASSWORD";

        return;
    }

    g_account_status = "SIGNING IN";
    rc_client_begin_login_with_password(g_client, g_user_in.c_str(), g_pass_in.c_str(), logged_in, nullptr);
    g_pass_in.clear();
}

void register_pages()
{

    g_api->add_action("ra_list_open", [](void*) {
        g_page = 0;
        g_picked = -1;
        refresh_rows();
    }, nullptr);
    g_api->add_action("ra_prev", [](void*) {
        g_page = (g_page + page_count() - 1) % page_count();
        g_picked = -1;
    }, nullptr);
    g_api->add_action("ra_next", [](void*) {
        g_page = (g_page + 1) % page_count();
        g_picked = -1;
    }, nullptr);
    g_api->add_action("ra_account_leave", [](void*) {
        g_typing = 0;
        refresh_rows();
    }, nullptr);
    g_api->add_action("ra_user_edit", [](void*) {
        type_in(1);
    }, nullptr);
    g_api->add_action("ra_pass_edit", [](void*) {
        type_in(2);
    }, nullptr);
    g_api->add_action("ra_sign", [](void*) { sign_in_or_out(); }, nullptr);

    static const char* const kPick[kRowsPerPage] = { "ra_pick_0", "ra_pick_1", "ra_pick_2", "ra_pick_3", "ra_pick_4" };
    static const char* const kRow[kRowsPerPage] = { "ra_row_0", "ra_row_1", "ra_row_2", "ra_row_3", "ra_row_4" };

    for (int i = 0; i < kRowsPerPage; ++i)
    {
        g_api->add_action(kPick[i], [](void* u) { g_picked = g_page * kRowsPerPage + (int)(intptr_t)u; }, (void*)(intptr_t)i);
        g_api->add_text_source(kRow[i], [](void* u) { return row_text((int)(intptr_t)u); }, (void*)(intptr_t)i);
    }

    g_api->add_text_source("ra_status", list_status, nullptr);
    g_api->add_text_source("ra_page", page_text, nullptr);
    g_api->add_text_source("ra_acct_status", [](void*) -> const char* {
        static std::string b;
        return text(b, upper(g_account_status));
    }, nullptr);
    g_api->add_text_source("ra_user_label", [](void*) -> const char* {
        static std::string b;
        const rc_client_user_t* user = rc_client_get_user_info(g_client);
        return text(b, typed(user ? user->display_name : g_user_in, false, g_typing == 1));
    }, nullptr);
    g_api->add_text_source("ra_pass_label", [](void*) -> const char* {
        static std::string b;
        return text(b, typed(g_pass_in, true, g_typing == 2));
    }, nullptr);
    g_api->add_text_source("ra_sign_label", [](void*) -> const char* {
        return rc_client_get_user_info(g_client) ? "SIGN OUT" : "SIGN IN";
    }, nullptr);
    g_api->add_key_handler([](const char* utf8, int key, void*) -> int {
        if (!g_typing)
        {
            return 0;
        }

        type_key(utf8, key);

        return 1;
    }, nullptr);
    g_api->add_hook(RS64_HOOK_MENU_PAD, menu_pad, nullptr);

    // The MCP achievements tool: who is signed in, whether a mission counts, and every achievement of the set.
    g_api->add_text_source("ra_mcp", [](void*) -> const char* {
        static std::string b;
        nlohmann::json j;
        const rc_client_user_t* user = rc_client_get_user_info(g_client);

        j["user"] = user ? user->display_name : "";
        j["loaded"] = rc_client_get_load_game_state(g_client) == RC_CLIENT_LOAD_GAME_STATE_DONE;
        j["spectating"] = rc_client_get_spectator_mode_enabled(g_client) != 0;
        j["achievements"] = nlohmann::json::array();

        rc_client_achievement_list_t* list = j["loaded"] ? rc_client_create_achievement_list(g_client, RC_CLIENT_ACHIEVEMENT_CATEGORY_CORE, RC_CLIENT_ACHIEVEMENT_LIST_GROUPING_LOCK_STATE) : nullptr;

        for (uint32_t k = 0; list && k < list->num_buckets; ++k)
        {
            for (uint32_t i = 0; i < list->buckets[k].num_achievements; ++i)
            {
                const rc_client_achievement_t* a = list->buckets[k].achievements[i];

                if (a->id >= kWarningId) continue;

                j["achievements"].push_back({ { "id", a->id }, { "title", a->title }, { "description", a->description }, { "points", a->points }, { "unlocked", a->unlocked != 0 && !g_uncounted.count(a->id) } });
            }
        }

        if (list) rc_client_destroy_achievement_list(list);

        b = j.dump();

        return b.c_str();
    }, nullptr);
}

}

// r4 = the host API table, r5 = the version the host implements; r2 = 0 accepts, r3 = the version this mod was built against.
MOD_EXPORT void rs64_mod_init(uint8_t*, recomp_context* ctx)
{

    const rs64_host_api* api = (const rs64_host_api*)(uintptr_t)ctx->r4;

    ctx->r3 = RS64_HOST_API_VERSION;

    if ((uint32_t)ctx->r5 < RS64_HOST_API_VERSION || !api || api->size < sizeof(rs64_host_api))
    {
        ctx->r2 = 1;

        return;
    }

    g_api = api;
    g_client = rc_client_create(read_memory, server_call);
    rc_client_set_hardcore_enabled(g_client, 0);
    rc_client_set_event_handler(g_client, on_event);

    const char* trace = std::getenv("ROGUESQ_LOG_RA");

    if (trace && *trace && *trace != '0') rc_client_enable_logging(g_client, RC_CLIENT_LOG_LEVEL_INFO, log_message);

    const char* show_blocked = std::getenv("ROGUESQ_RA_SHOW_BLOCKED");

    g_show_blocked = show_blocked && *show_blocked && *show_blocked != '0';

    char clause[64] = {};

    rc_client_get_user_agent_clause(g_client, clause, sizeof(clause));
    rs64::ra::http_set_user_agent(std::string("RogueSquadron64Recomp/") + RS64_VERSION_STRING + " (" + kPlatform + ") " + clause);
    rs64::ra::http_set_java_vm(api->get_service("android.jvm"));

    api->add_hook(RS64_HOOK_FRAME, on_frame, nullptr);
    api->add_hook(RS64_HOOK_LOGIC_FRAME, on_logic_frame, nullptr);
    register_pages();
    ctx->r2 = 0;
}
