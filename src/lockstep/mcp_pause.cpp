#include "lockstep/mcp_pause.h"
#include "lockstep/lockstep_core.h"
#include "game/achievements_block.h"
#include "game/game_state.h"
#include "game/mod_content/asset_overrides.h"
#include "game/menus/menu_config_internal.h"
#include "game/nav_sequencer.h"
#include "host_api/host_api.h"
#include "input/touch_menu.h"
#include "main/main.h"
#include "main/mcp_bridge.h"
#include "main/ui_panels.h"
#include "hle/rt64_rs64_mcp.h"
#include "util/debug_logs.h"
#include "util/rdram_words.h"
#include "librecomp/mods.hpp"
#include "ultramodern/ultramodern.hpp"
#include "input/input_host.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <atomic>
#include <cmath>
#include <map>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

using namespace rs64::ls;

// MCP pause state: the latest frame of each clock (pause points, game thread) and the gfx-task sequence (send_dl, gfx thread).
static std::mutex s_mcp_lock;
static std::map<std::string, uint32_t> s_mcp_clocks;
static uint64_t s_mcp_dl_seq = 0;

static bool mcp_log()
{

    static const bool on = recomp::dbg::env_on("ROGUESQ_LOG_MCP");

    return on;
}

// The clocks when the last display list was sent: the display list after a frame's pause point is that frame's.
static std::map<std::string, uint32_t> s_mcp_dl_clocks;

// One MCP pause target: hold at the first pause point after a display list from `clock` frame >= `frame` (clock "dl" = the gfx-task sequence).
static std::optional<PauseTarget> s_mcp_target;
static bool s_mcp_held = false;
static bool s_mcp_release = false;
static bool s_key_hold = false;
static uint64_t s_mcp_hold_gen = 0;
// Bumped when the MCP client disconnects, so a request left waiting by that client can't pause RT64 afterwards.
static uint64_t s_mcp_epoch = 0;
static nlohmann::json s_mcp_picture;

// The MCP press tool's input on controller 1, held until dl_seq reaches until_dl (0 = until release).
struct McpInput { uint16_t mask; float x; float y; uint64_t until_dl; nlohmann::json names; bool head = false; float head_x = 0.0f; float head_y = 0.0f; };
static std::optional<McpInput> s_mcp_input;

extern "C" bool rs64_input_name(const char* name, uint16_t* mask, float* sx, float* sy);

// Caller holds s_mcp_lock; drops an input whose frames have run out.
static bool mcp_input_live()
{

    if (s_mcp_input && s_mcp_input->until_dl != 0 && s_mcp_dl_seq >= s_mcp_input->until_dl) {
        s_mcp_input.reset();
    }

    return s_mcp_input.has_value();
}

extern "C" bool rs64_mcp_consume_input(uint16_t* buttons, float* x, float* y)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    if (!mcp_input_live())
    {
        return false;
    }

    *buttons = s_mcp_input->mask;
    *x = s_mcp_input->x;
    *y = s_mcp_input->y;

    return true;
}

// The press tool's AT-ST head aim (-1..1), while its input is held.
extern "C" bool rs64_mcp_head(float* x, float* y)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    if (!mcp_input_live() || !s_mcp_input->head)
    {
        return false;
    }

    *x = s_mcp_input->head_x;
    *y = s_mcp_input->head_y;

    return true;
}

extern "C" void rs64_mcp_note_dl()
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    ++s_mcp_dl_seq;
    s_mcp_dl_clocks = s_mcp_clocks;

    if (mcp_log()) fprintf(stderr, "[mcp] dl %llu\n", (unsigned long long)s_mcp_dl_seq);
}

// Times each clock started over; a pause_at with next=true waits for the count to pass the one it was armed at.
static std::map<std::string, uint64_t> s_mcp_restarts;
static std::optional<uint64_t> s_mcp_target_after;

void mcp_note_clock(const std::string& clock, uint32_t frame)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);
    const auto prev = s_mcp_clocks.find(clock);

    // A clock that starts over (the next cutscene, a chained mission's session, a state entered again) drops its old frame, which would satisfy a pause meant for the new run.
    if (prev != s_mcp_clocks.end() && frame < prev->second) {
        s_mcp_dl_clocks.erase(clock);
        s_mcp_restarts[clock]++;
    }

    s_mcp_clocks[clock] = frame;

    if (mcp_log()) fprintf(stderr, "[mcp] point %s %u dl %llu\n", clock.c_str(), frame, (unsigned long long)s_mcp_dl_seq);
}


// Unpauses RT64 and waits for it to apply, so display lists sent after a release are drawn, not dropped.
static void mcp_unpause_rt64()
{

    const uint64_t d0 = RT64::rs64mcp::drainCount();
    const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(2);

    RT64::rs64mcp::requestPause(false);
    hold_until([d0]() { return RT64::rs64mcp::drainCount() > d0 && !RT64::rs64mcp::paused(); }, until);
}

// An RDRAM condition checked once per pause point (once a frame): changes (from the value when set), eq, ne, gt, lt; or op "drawn":
// RT64 saw a mesh / sprite key from `key` on screen (rs64mcp draw watch; one or two frames after it first shows).
struct McpWatch { uint32_t addr; uint32_t size; std::string op; uint64_t value; std::string key; };
static std::optional<McpWatch> s_mcp_watch;

static void mcp_clear_watch()
{

    s_mcp_watch.reset();
    RT64::rs64mcp::disarmDrawWatch();
}

extern "C" volatile uint8_t* volatile g_recomp_rdram_for_wp_raw;

// Big-endian read of 1, 2 or 4 bytes at a KSEG0 address (after moved-range relocation); false outside valid RAM.
static bool mcp_read(uint32_t addr, uint32_t size, uint64_t& out)
{

    volatile uint8_t* rdram = g_recomp_rdram_for_wp_raw;
    const uint32_t at = relocated(addr);

    if (!rdram || !rs64::host::ram_ok(at) || !rs64::host::ram_ok(at + size - 1))
    {
        return false;
    }

    out = 0;

    for (uint32_t i = 0; i < size; i++) {
        out = (out << 8) | rdram[(at + i - 0x80000000u) ^ 3];
    }

    return true;
}

static bool mcp_watch_hit(const McpWatch& w, uint64_t& value)
{

    if (!mcp_read(w.addr, w.size, value))
    {
        return false;
    }

    if (w.op == "changes") return value != w.value;
    if (w.op == "eq") return value == w.value;
    if (w.op == "ne") return value != w.value;
    if (w.op == "gt") return value > w.value;

    return value < w.value;
}

void mcp_pause_point(const std::string& clock)
{

    std::unique_lock<std::mutex> g(s_mcp_lock);

    if (!s_mcp_target && !s_mcp_watch)
    {
        return;
    }

    const auto it = s_mcp_dl_clocks.find(clock);
    const uint32_t clock_frame = (it != s_mcp_dl_clocks.end()) ? it->second : 0;
    nlohmann::json picture = { { "clock", clock }, { "frame", clock_frame }, { "dl_seq", s_mcp_dl_seq }, { "clocks", s_mcp_dl_clocks }, { "restarts", s_mcp_restarts } };
    bool hit = false;

    if (s_mcp_target)
    {
        const PauseTarget& t = *s_mcp_target;

        hit = (t.clock == "dl") ? (s_mcp_dl_seq >= t.frame) : (pause_clock_matches(t.clock, clock) && it != s_mcp_dl_clocks.end() && it->second >= t.frame);
        hit = hit && (!s_mcp_target_after || s_mcp_restarts[clock] > *s_mcp_target_after);

        if (hit && t.clock == "dl") {
            picture["clock"] = "dl";
            picture["frame"] = (uint32_t)s_mcp_dl_seq;
        }
    }

    if (!hit && s_mcp_watch)
    {
        uint64_t value = 0;
        std::string drawn;

        if (s_mcp_watch->op == "drawn") {
            hit = RT64::rs64mcp::drawWatchHit(drawn);
        }
        else {
            hit = mcp_watch_hit(*s_mcp_watch, value);
        }

        if (hit && !drawn.empty()) {
            picture["watch"] = { { "drawn", drawn } };
        }
        else if (hit) {
            picture["watch"] = { { "addr", s_mcp_watch->addr }, { "value", value }, { "was", s_mcp_watch->value } };
        }
    }

    if (!hit)
    {
        return;
    }

    s_mcp_picture = picture;
    s_mcp_target.reset();
    mcp_clear_watch();
    s_mcp_held = true;
    s_mcp_release = false;
    s_mcp_hold_gen++;
    g.unlock();

    if (mcp_log()) fprintf(stderr, "[mcp] held: %s\n", s_mcp_picture.dump().c_str());

    hold_until([]() {
        std::lock_guard<std::mutex> lk(s_mcp_lock);

        return s_mcp_release || (!rs64_mcp_connected() && !s_key_hold);
    }, std::chrono::steady_clock::time_point::max());

    g.lock();

    const bool dropped = !rs64_mcp_connected() && !s_key_hold;

    s_mcp_held = false;
    g.unlock();

    if (dropped) {
        mcp_unpause_rt64();
    }
}

// The client went away: drop its target, release a hold and turn RT64's pause and debug views off.
extern "C" void rs64_mcp_on_disconnect()
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    s_mcp_target.reset();
    mcp_clear_watch();
    s_mcp_input.reset();
    s_mcp_release = true;
    s_mcp_epoch++;
    RT64::rs64mcp::requestPause(false);
    RT64::rs64mcp::requestReset();
}

static nlohmann::json mcp_frame_info()
{

    std::lock_guard<std::mutex> g(s_mcp_lock);
    nlohmann::json clocks = s_mcp_clocks;

    clocks["dl"] = s_mcp_dl_seq;

    const nlohmann::json input = mcp_input_live() ? nlohmann::json{ { "buttons", s_mcp_input->names }, { "stick", { s_mcp_input->x, s_mcp_input->y } }, { "until_dl", s_mcp_input->until_dl } } : nlohmann::json();
    const std::string state = rs64_state_current_id();
    const RsMenuView view = rs64_nav_menu_view();

    // A front-end page: its title, entries, cursor row and the pages that led to it (depth = path length).
    const nlohmann::json menu = (state.rfind("menu", 0) == 0 && !view.title.empty())
        ? nlohmann::json{ { "title", view.title }, { "entries", view.entries }, { "cursor", view.cursor }, { "path", view.path }, { "depth", view.path.size() } }
        : nlohmann::json();

    return { { "state", state }, { "clocks", clocks }, { "restarts", s_mcp_restarts }, { "held", s_mcp_held }, { "rt64_paused", RT64::rs64mcp::paused() }, { "picture", s_mcp_held ? s_mcp_picture : nlohmann::json() }, { "input", input }, { "nav", rs64_nav_active() }, { "menu", menu } };
}

struct McpWait { uint64_t gen; uint64_t epoch; };

// Sets (or clears) the MCP target and, when releasing, lets the held game thread go; returns the hold generation to wait past and the client epoch.
// next: hold only after the target's clock has started over (the next cutscene, the next chained mission); after: only once it has started over more than that many times.
static McpWait mcp_set_target(std::optional<PauseTarget> target, bool release = false, bool after_restart = false, std::optional<uint64_t> after = std::nullopt)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    if (!target) {
        mcp_clear_watch();
    }

    s_mcp_target_after = after;

    // A run that started before the request but is still short of the frame counts: the caller is often slower than the restart.
    const auto now = target ? s_mcp_clocks.find(target->clock) : s_mcp_clocks.end();

    if (target && after_restart && !after && now != s_mcp_clocks.end() && now->second >= target->frame) {
        s_mcp_target_after = s_mcp_restarts[target->clock];
    }

    s_mcp_target = std::move(target);
    s_mcp_release = s_mcp_release || release;

    return { s_mcp_hold_gen, s_mcp_epoch };
}

static void mcp_set_watch(const McpWatch& w)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    s_mcp_watch = w;
}

// The frozen picture's clock plus `frames`, or an error when nothing is held.
static PauseTarget mcp_step_target(const std::string& clock, uint32_t frames)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    if (!s_mcp_held)
    {
        throw std::runtime_error("not paused; use pause_at");
    }

    const auto& clocks = s_mcp_picture["clocks"];

    if (clock == "dl")
    {
        return { clock, (uint32_t)s_mcp_picture["dl_seq"].get<uint64_t>() + frames };
    }

    // A parent clock (mission) reads the child state the picture is in (mission.atst).
    const std::string picture_clock = s_mcp_picture["clock"].get<std::string>();
    const std::string key = (!clocks.contains(clock) && pause_clock_matches(clock, picture_clock)) ? picture_clock : clock;

    if (!clocks.contains(key))
    {
        throw std::runtime_error("clock " + clock + " is not running; frozen clocks: " + clocks.dump());
    }

    return { clock, clocks[key].get<uint32_t>() + frames };
}

// Pauses RT64 unless the client that asked has gone; under the lock so a disconnect's unpause always lands after it.
static bool mcp_request_rt64_pause(uint64_t epoch)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    if (s_mcp_epoch != epoch || !s_mcp_held)
    {
        return false;
    }

    RT64::rs64mcp::requestPause(true);

    return true;
}

// Waits for the game thread to hold on a new target, then pauses RT64 and waits until the frozen frame has been redrawn.
static nlohmann::json mcp_wait_frozen(McpWait w, double timeout_s)
{

    const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds((long long)(timeout_s * 1000.0));

    const bool held = hold_until([w]() {
        std::lock_guard<std::mutex> g(s_mcp_lock);

        return (s_mcp_hold_gen > w.gen && s_mcp_held) || s_mcp_epoch != w.epoch;
    }, until);

    if (!held)
    {
        mcp_set_target(std::nullopt);

        throw std::runtime_error("timeout; game still running: " + mcp_frame_info().dump());
    }

    const uint64_t d0 = RT64::rs64mcp::drainCount();

    if (!mcp_request_rt64_pause(w.epoch))
    {
        throw std::runtime_error("client disconnected");
    }

    if (!hold_until([d0]() { return RT64::rs64mcp::drainCount() >= d0 + 2 && RT64::rs64mcp::paused(); }, std::chrono::steady_clock::now() + std::chrono::seconds(5)))
    {
        throw std::runtime_error("RT64 did not pause");
    }

    std::lock_guard<std::mutex> g(s_mcp_lock);

    return { { "picture", s_mcp_picture } };
}

static nlohmann::json mcp_pause_at(const nlohmann::json& p)
{

    if (!p.contains("clock") || !p["clock"].is_string() || !p.contains("frame") || !p["frame"].is_number_unsigned())
    {
        throw std::runtime_error("pause_at needs clock (string) and frame (unsigned)");
    }

    if (mcp_frame_info()["held"].get<bool>())
    {
        throw std::runtime_error("already paused; use step or resume");
    }

    std::optional<uint64_t> after;

    if (p.contains("after")) after = p["after"].get<uint64_t>();

    const McpWait w = mcp_set_target(PauseTarget{ p["clock"].get<std::string>(), p["frame"].get<uint32_t>() }, false, p.value("next", false), after);

    // speed: run the game clock that fast while waiting, back to the old speed once held (or on failure).
    if (!p.contains("speed"))
    {
        return mcp_wait_frozen(w, p.value("timeout_s", 120.0));
    }

    const double was = ultramodern::get_speed();

    ultramodern::set_speed(p["speed"].get<double>());

    try {
        nlohmann::json out = mcp_wait_frozen(w, p.value("timeout_s", 120.0));

        ultramodern::set_speed(was);

        return out;
    }
    catch (...) {
        ultramodern::set_speed(was);
        throw;
    }
}

// {x}: set the game clock speed (1/16..16, 1 = real time); {} reports it.
static nlohmann::json mcp_speed(const nlohmann::json& p)
{

    if (p.contains("x"))
    {
        if (!p["x"].is_number()) throw std::runtime_error("x must be a number (1/16..16)");

        ultramodern::set_speed(p["x"].get<double>());
    }

    return { { "speed", ultramodern::get_speed() } };
}

// Pause once an RDRAM value meets a condition, checked every frame (a game state change is pause_at with the state's clock at frame 0).
static nlohmann::json mcp_pause_when(const nlohmann::json& p)
{

    static const char* const kOps[] = { "changes", "eq", "ne", "gt", "lt" };
    McpWatch w{ 0, p.value("size", 4u), p.value("op", std::string("changes")), 0 };

    if (!p.contains("addr") || !p["addr"].is_number_unsigned())
    {
        throw std::runtime_error("addr (unsigned) required");
    }

    w.addr = p["addr"].get<uint32_t>();

    if (w.size != 1 && w.size != 2 && w.size != 4)
    {
        throw std::runtime_error("size must be 1, 2 or 4");
    }

    if (std::find(std::begin(kOps), std::end(kOps), w.op) == std::end(kOps))
    {
        throw std::runtime_error("op must be changes, eq, ne, gt or lt");
    }

    if (w.op != "changes" && !p.contains("value"))
    {
        throw std::runtime_error("value required for op " + w.op);
    }

    if (!mcp_read(w.addr, w.size, w.value))
    {
        throw std::runtime_error("address outside valid RAM");
    }

    if (w.op != "changes") {
        w.value = p["value"].get<uint64_t>();
    }

    if (mcp_frame_info()["held"].get<bool>())
    {
        throw std::runtime_error("already paused; resume first");
    }

    const McpWait wait = mcp_set_target(std::nullopt);

    mcp_set_watch(w);

    return mcp_wait_frozen(wait, p.value("timeout_s", 120.0));
}

// Freeze once a model part or sprite whose key starts with one of `key`'s '|'-separated prefixes is drawn on screen.
static nlohmann::json mcp_pause_when_drawn(const nlohmann::json& p)
{

    if (!p.contains("key") || !p["key"].is_string() || p["key"].get<std::string>().empty())
    {
        throw std::runtime_error("key (mesh or sprite key prefix) required");
    }

    if (mcp_frame_info()["held"].get<bool>())
    {
        throw std::runtime_error("already paused; resume first");
    }

    const McpWait wait = mcp_set_target(std::nullopt);

    RT64::rs64mcp::armDrawWatch(p["key"].get<std::string>());
    mcp_set_watch({ 0, 0, "drawn", 0, p["key"].get<std::string>() });

    return mcp_wait_frozen(wait, p.value("timeout_s", 120.0));
}

static nlohmann::json mcp_step(const nlohmann::json& p)
{

    const PauseTarget target = mcp_step_target(p.value("clock", std::string("dl")), p.value("frames", 1u));

    mcp_unpause_rt64();

    const McpWait w = mcp_set_target(target, true);

    return mcp_wait_frozen(w, p.value("timeout_s", 30.0));
}

static nlohmann::json mcp_resume(const nlohmann::json&)
{

    RT64::rs64mcp::requestReset();
    mcp_unpause_rt64();
    mcp_set_target(std::nullopt, true);

    // The held game thread notices the release on its next poll; wait so an immediate pause_at doesn't see it still held.
    hold_until([]() {
        std::lock_guard<std::mutex> g(s_mcp_lock);

        return !s_mcp_held;
    }, std::chrono::steady_clock::now() + std::chrono::seconds(2));

    return { { "resumed", true } };
}

// Holds buttons (and/or the stick) on controller 1 for `frames` display lists, or until release; combine with step to play exact frames.
static nlohmann::json mcp_press(const nlohmann::json& p)
{

    McpInput in{ 0, 0.0f, 0.0f, 0, nlohmann::json::array() };

    for (const auto& b : p.value("buttons", nlohmann::json::array()))
    {
        const std::string name = b.is_string() ? b.get<std::string>() : std::string();

        if (!rs64_input_name(name.c_str(), &in.mask, &in.x, &in.y))
        {
            throw std::runtime_error("unknown button: " + name + " (start a b z l r dup ddown dleft dright cup cdown cleft cright, or up down left right for the stick)");
        }

        in.names.push_back(name);
    }

    if (p.contains("stick"))
    {
        const auto& st = p["stick"];

        if (!st.is_array() || st.size() != 2 || !st[0].is_number() || !st[1].is_number())
        {
            throw std::runtime_error("stick must be [x, y] in -1..1");
        }

        in.x = std::clamp(st[0].get<float>(), -1.0f, 1.0f);
        in.y = std::clamp(st[1].get<float>(), -1.0f, 1.0f);
    }

    if (p.contains("head"))
    {
        const auto& hd = p["head"];

        if (!hd.is_array() || hd.size() != 2 || !hd[0].is_number() || !hd[1].is_number())
        {
            throw std::runtime_error("head must be [x, y] in -1..1 (x right, y up)");
        }

        // The mouse's head y (rs64_atst_head) is positive down; the tool takes y up.
        in.head = true;
        in.head_x = std::clamp(hd[0].get<float>(), -1.0f, 1.0f);
        in.head_y = -std::clamp(hd[1].get<float>(), -1.0f, 1.0f);
    }

    const uint32_t frames = p.value("frames", 0u);
    std::lock_guard<std::mutex> g(s_mcp_lock);

    in.until_dl = (frames > 0) ? s_mcp_dl_seq + frames : 0;
    s_mcp_input = in;

    nlohmann::json out = { { "buttons", in.names }, { "stick", { in.x, in.y } }, { "until_dl", in.until_dl } };

    if (in.head) out["head"] = { in.head_x, -in.head_y };

    return out;
}

static nlohmann::json mcp_release(const nlohmann::json&)
{

    std::lock_guard<std::mutex> g(s_mcp_lock);

    s_mcp_input.reset();

    return { { "released", true } };
}

// {next_level}: with ROGUESQ_NAV_CHAIN=1, abort the held mission and start that level; {menu}: back out to the main menu and select that path.
static nlohmann::json mcp_nav(const nlohmann::json& p)
{

    if (p.contains("next_level")) {
        rs64_nav_chain_next(p["next_level"].get<int>(), p.value("craft", -1), false);

        return { { "next_level", p["next_level"] } };
    }

    if (p.contains("menu")) {
        rs64_nav_menu_next(p["menu"].get<std::string>().c_str());

        return { { "menu", p["menu"] } };
    }

    throw std::runtime_error("pass next_level or menu");
}

// The in-mission pause menu: {} reports its page (0 root, 1 GAME SETTINGS, 2 SOUND SETTINGS, 3 abort confirm, 4+ mod pages; -1 closed), cursor and rows;
// {page: n or a mod page name} moves the open page's cursor onto the entry that opens it, {entry: k} onto row k. Called on a held frame, the press and step after it land on the same frame every run.
static nlohmann::json mcp_pause_menu(const nlohmann::json& p)
{

    uint8_t* rdram = (uint8_t*)g_recomp_rdram_for_wp_raw;

    if (!rdram)
    {
        throw std::runtime_error("no rdram");
    }

    if (p.contains("page"))
    {
        const auto& page = p["page"];
        const int want = page.is_string() ? rs64::menucfg::pause_page_id(page.get<std::string>()) : page.get<int>();
        const int open = rs64::touch::read_paused(rdram) ? rs64::touch::pause_submenu(rdram) : -1;
        const int k = open < 0 || want == 0xFF ? -1 : rs64::touch::pause_find_entry(rdram, open, (uint16_t)want);

        if (k < 0 || !rs64::touch::pause_set_entry(rdram, k)) throw std::runtime_error("no entry on the open pause page opens that page");
    }

    if (p.contains("entry") && !rs64::touch::pause_set_entry(rdram, p["entry"].get<int>())) throw std::runtime_error("the pause menu is not open");

    // Each selectable row: what it opens or marks (a page id, or 0xF010 + button index for a mod row, whose setting key is given).
    const int open = rs64::touch::read_paused(rdram) ? rs64::touch::pause_submenu(rdram) : -1;
    const auto& buttons = rs64::menucfg::config().buttons;
    nlohmann::json rows = nlohmann::json::array();

    for (int k = 0; open >= 0 && k < 64; ++k)
    {
        const int next = rs64::touch::pause_entry_next(rdram, open, k);

        if (next < 0) break;

        const size_t button = (size_t)(next - 0xF010);
        const bool mod_row = next >= 0xF010 && button < buttons.size();

        rows.push_back({ { "next", next }, { "key", mod_row ? buttons[button].behavior : std::string{} } });
    }

    return { { "page", open }, { "entry", rs64::touch::pause_entry(rdram) }, { "rows", rows } };
}

// The pause hotkey (F10) pauses on the next frame or resumes, the step hotkey (F11) steps one frame while paused; both work with or without an MCP client.
static std::atomic<bool> s_key_busy{false};

static void mcp_key_run(bool step)
{

    if (s_key_busy.exchange(true))
    {
        return;
    }

    std::thread([step] {

        using rs64::input::Hotkey;

        const bool held = mcp_frame_info()["held"].get<bool>();
        const std::string keys = " (" + rs64::app::hotkey_key(Hotkey::Step) + " step, " + rs64::app::hotkey_key(Hotkey::Pause) + " resume)";
        const auto set_key_hold = [](bool on) {

            std::lock_guard<std::mutex> g(s_mcp_lock);

            s_key_hold = on;
        };

        try {
            if (step && held) {
                mcp_step({ { "frames", 1u } });
                rs64::app::notify("keypause", "Paused at display list " + std::to_string(mcp_frame_info()["clocks"]["dl"].get<uint64_t>()) + keys, 3600.0f);
            }
            else if (!step && held) {
                set_key_hold(false);
                mcp_resume({});
                rs64::app::notify("keypause", "Resumed (" + rs64::app::hotkey_key(Hotkey::Pause) + " pause)", 2.0f);
            }
            else if (!step) {
                set_key_hold(true);

                const McpWait w = mcp_set_target(PauseTarget{ "dl", (uint32_t)mcp_frame_info()["clocks"]["dl"].get<uint64_t>() + 1 });

                mcp_wait_frozen(w, 5.0);
                rs64::app::notify("keypause", "Paused" + keys, 3600.0f);
            }
        }
        catch (const std::exception& e) {
            fprintf(stderr, "[keypause] %s\n", e.what());
        }

        s_key_busy.store(false);
    }).detach();
}

// The focus camera: the mission camera orbits a live object (ctx, whose +8 points at its position) or a fixed point. Degrees, world units, world Y down.
struct McpFocus { uint32_t ctx = 0; uint32_t handler = 0; float at[3] = {}; float yaw = 0.0f; float pitch = 20.0f; float dist = 1.5f; float pan[3] = {}; };
static std::mutex s_focus_lock;
static std::optional<McpFocus> s_focus;

// The fake VR head's pose (yaw, pitch, x, y, z) as last drawn, and one the MCP set for the next draw.
static std::array<float, 5> s_head_now{};
static std::optional<std::array<float, 5>> s_head_set;

static bool kseg0(uint32_t a)
{
    return (a & 0xFF000000u) == 0x80000000u;
}

static nlohmann::json focus_json(const McpFocus& f)
{

    char ctx[16];

    snprintf(ctx, sizeof(ctx), "0x%08X", f.ctx);

    return { { "on", true }, { "ctx", f.ctx ? ctx : "" }, { "at", { f.at[0], f.at[1], f.at[2] } }, { "yaw", f.yaw }, { "pitch", f.pitch }, { "dist", f.dist }, { "pan", { f.pan[0], f.pan[1], f.pan[2] } } };
}

// {off} ends it; {ctx} or {at} picks what to orbit; yaw/pitch/dist/pan set the view, dyaw/dpitch/ddist/dpan change it. Applies from the next game frame.
static nlohmann::json mcp_focus(const nlohmann::json& p)
{

    using namespace rs64::mips;

    uint8_t* rdram = (uint8_t*)g_recomp_rdram_for_wp_raw;
    std::lock_guard<std::mutex> g(s_focus_lock);

    if (p.value("off", false))
    {
        s_focus.reset();
        return { { "on", false } };
    }

    if (!rdram)
    {
        throw std::runtime_error("no rdram");
    }

    const bool fresh = !s_focus;
    McpFocus f = s_focus.value_or(McpFocus{});

    if (p.contains("ctx")) {
        f.ctx = p["ctx"].get<uint32_t>();

        if (!kseg0(f.ctx) || !kseg0(rw(rdram, f.ctx + 8))) throw std::runtime_error("ctx is not a live object");

        f.handler = rw(rdram, f.ctx);

        for (int k = 0; k < 3; ++k) f.at[k] = rf(rdram, rw(rdram, f.ctx + 8) + k * 4);
    } else if (p.contains("at")) {
        f.ctx = 0;

        for (int k = 0; k < 3; ++k) f.at[k] = p["at"][k].get<float>();
    } else if (fresh) {
        throw std::runtime_error("pass ctx or at");
    }

    const uint32_t node = rw(rdram, 0x80138D1Cu);

    // A new focus starts behind the object, facing the way the camera already looks.
    if (fresh && kseg0(node) && !p.contains("yaw")) {
        f.yaw = std::atan2(rf(rdram, node + 0x30), rf(rdram, node + 0x48)) * 180.0f / 3.14159265f;
    }

    f.yaw = p.value("yaw", f.yaw) + p.value("dyaw", 0.0f);
    f.pitch = std::clamp(p.value("pitch", f.pitch) + p.value("dpitch", 0.0f), -89.0f, 89.0f);
    f.dist = std::max(0.01f, p.value("dist", f.dist) + p.value("ddist", 0.0f));

    for (int k = 0; k < 3; ++k)
    {
        if (p.contains("pan")) f.pan[k] = p["pan"][k].get<float>();

        if (p.contains("dpan")) f.pan[k] += p["dpan"][k].get<float>();
    }

    s_focus = f;

    return focus_json(f);
}

extern "C" void rs64_mcp_focus_camera(uint8_t* rdram)
{

    using namespace rs64::mips;

    std::lock_guard<std::mutex> g(s_focus_lock);
    const uint32_t node = rw(rdram, 0x80138D1Cu);

    if (!s_focus || !kseg0(node))
    {
        return;
    }

    McpFocus& f = *s_focus;

    // Follows the object while its context runs the same handler, then stays where it was last seen.
    if (f.ctx && rw(rdram, f.ctx) == f.handler && kseg0(rw(rdram, f.ctx + 8))) {
        for (int k = 0; k < 3; ++k) f.at[k] = rf(rdram, rw(rdram, f.ctx + 8) + k * 4);
    } else {
        f.ctx = 0;
    }

    const float yaw = f.yaw * 3.14159265f / 180.0f;
    const float pitch = f.pitch * 3.14159265f / 180.0f;
    const float fwd[3] = { std::cos(pitch) * std::sin(yaw), std::sin(pitch), std::cos(pitch) * std::cos(yaw) };
    float down[3] = { -fwd[0] * fwd[1], 1.0f - fwd[1] * fwd[1], -fwd[2] * fwd[1] };
    const float dlen = std::max(std::sqrt(down[0] * down[0] + down[1] * down[1] + down[2] * down[2]), 1e-6f);

    for (float& v : down) v /= dlen;

    const float right[3] = { down[1] * fwd[2] - down[2] * fwd[1], down[2] * fwd[0] - down[0] * fwd[2], down[0] * fwd[1] - down[1] * fwd[0] };
    const float* rows[3] = { right, down, fwd };
    float eye[3];

    for (int k = 0; k < 3; ++k) eye[k] = f.at[k] + f.pan[k] - fwd[k] * f.dist;

    // The drawn view (view 0 + 0x34, which setupCameraMatrices reads): rows right, down, forward, then -rows * eye.
    const uint32_t view = 0x80138D4Cu;

    for (int r = 0; r < 3; ++r)
    {
        for (int k = 0; k < 3; ++k) wf(rdram, view + (r * 3 + k) * 4, rows[r][k]);

        wf(rdram, view + 0x24u + r * 4, -(rows[r][0] * eye[0] + rows[r][1] * eye[1] + rows[r][2] * eye[2]));
    }
}

// {yaw, pitch, pos} set the fake VR head (degrees; meters, y up, z back from the start), dyaw/dpitch/dpos change it. Needs ROGUESQ_VR_FAKE_YAW at launch.
static nlohmann::json mcp_vr_head(const nlohmann::json& p)
{

    if (!recomp::dbg::env_str("ROGUESQ_VR_FAKE_YAW"))
    {
        throw std::runtime_error("launch with ROGUESQ_VR_FAKE_YAW=0 for a fake VR head");
    }

    std::lock_guard<std::mutex> g(s_focus_lock);
    std::array<float, 5> h = s_head_set.value_or(s_head_now);

    h[0] = p.value("yaw", h[0]) + p.value("dyaw", 0.0f);
    h[1] = std::clamp(p.value("pitch", h[1]) + p.value("dpitch", 0.0f), -89.0f, 89.0f);

    for (int k = 0; k < 3; ++k)
    {
        if (p.contains("pos")) h[2 + k] = p["pos"][k].get<float>();

        if (p.contains("dpos")) h[2 + k] += p["dpos"][k].get<float>();
    }

    if (p.contains("yaw") || p.contains("dyaw") || p.contains("pitch") || p.contains("dpitch") || p.contains("pos") || p.contains("dpos")) {
        s_head_set = h;
    }

    return { { "yaw", h[0] }, { "pitch", h[1] }, { "pos", { h[2], h[3], h[4] } }, { "pending", s_head_set.has_value() } };
}

// Called by the fake head on RT64's workload thread each draw: hands over a pose the MCP set and records the one drawn.
extern "C" void rs64_mcp_vr_head(float* yaw, float* pitch, float* pos)
{

    std::lock_guard<std::mutex> g(s_focus_lock);

    if (s_head_set) {
        *yaw = (*s_head_set)[0];
        *pitch = (*s_head_set)[1];

        for (int k = 0; k < 3; ++k) pos[k] = (*s_head_set)[2 + k];

        s_head_set.reset();
    }

    s_head_now = { *yaw, *pitch, pos[0], pos[1], pos[2] };
}

std::string rs64_mod_levels_medals(std::vector<uint8_t>* records);

std::string rs64_ach_reason_now();

// RetroAchievements state from the retroachievements mod: counts and why a mission would not count, plus the achievements that match state (unlocked, locked, all) and query (title or description text).
static nlohmann::json mcp_achievements(const nlohmann::json& p)
{

    const char* src = rs64::host::text_source("ra_mcp");

    if (!src || !*src) return { { "error", "the retroachievements mod is not enabled" } };

    nlohmann::json ra = nlohmann::json::parse(src, nullptr, false);

    if (ra.is_discarded()) return { { "error", "the mod sent unreadable data" } };

    const std::string state = p.value("state", "unlocked");
    std::string query = p.value("query", "");
    const bool detail = p.value("detail", false);
    const char* published = rs64::host::text_source("achievements_block_reason");
    const std::string reason = published && *published ? std::string(published) : rs64_ach_reason_now();
    int unlocked = 0;
    int points = 0;
    int total_points = 0;

    const auto lower = [](std::string s) {

        std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return (char)std::tolower(c); });

        return s;
    };

    query = lower(query);

    nlohmann::json list = nlohmann::json::array();

    for (const auto& a : ra["achievements"])
    {
        const bool on = a["unlocked"].get<bool>();
        const int pts = a["points"].get<int>();

        total_points += pts;

        if (on) {
            ++unlocked;
            points += pts;
        }

        if ((state == "unlocked" && !on) || (state == "locked" && on)) continue;
        if (!query.empty() && lower(a["title"].get<std::string>() + " " + a["description"].get<std::string>()).find(query) == std::string::npos) continue;

        nlohmann::json row = { { "id", a["id"] }, { "title", a["title"] }, { "points", pts }, { "unlocked", on } };

        if (detail) row["description"] = a["description"];

        list.push_back(row);
    }

    return { { "user", ra["user"] }, { "loaded", ra["loaded"] }, { "counting", !ra["spectating"].get<bool>() }, { "blocked_by", reason },
             { "unlocked", unlocked }, { "total", ra["achievements"].size() }, { "points", points }, { "total_points", total_points }, { "achievements", list } };
}

// Every installed mod and its state. set {"<id>": true/false} switches mods as the MODS page does, saved to mods.json.
static nlohmann::json mcp_mods(const nlohmann::json& p)
{

    nlohmann::json changed = nlohmann::json::object();

    if (p.contains("set"))
    {
        for (const auto& [id, on] : p["set"].items())
        {
            recomp::mods::enable_mod(id, on.get<bool>());
            changed[id] = recomp::mods::is_mod_enabled(id);

            fprintf(stderr, "[mods] %s %s (mcp)\n", id.c_str(), on.get<bool>() ? "on" : "off");
        }
    }

    nlohmann::json list = nlohmann::json::array();

    for (const auto& d : recomp::mods::get_all_mod_details("rs64"))
    {
        list.push_back({ { "id", d.mod_id }, { "name", d.display_name }, { "enabled", recomp::mods::is_mod_enabled(d.mod_id) },
                         { "runtime_toggleable", d.runtime_toggleable }, { "achievements_ok", rs64::ach::mod_counts(d.mod_id, recomp::mods::get_mod_filename(d.mod_id)) } });
    }

    nlohmann::json failed = nlohmann::json::array();

    for (const auto& e : recomp::mods::get_mod_open_errors())
    {
        failed.push_back({ { "file", e.mod_path.filename().string() }, { "why", recomp::mods::error_to_string(e.error) + (e.error_param.empty() ? "" : ": " + e.error_param) } });
    }

    return { { "mods", list }, { "failed", failed }, { "changed", changed } };
}

// {"path": "<file>"}: drops the file on the window, as the desktop does.
static nlohmann::json mcp_drop_file(const nlohmann::json& p)
{

    SDL_Event ev{};

    ev.type = SDL_DROPFILE;
    ev.drop.file = SDL_strdup(p.value("path", "").c_str());

    return { { "pushed", SDL_PushEvent(&ev) == 1 } };
}

// The level's medal thresholds (medal_info: per level bronze, silver, gold records of f32 minutes, then u16 kills, accuracy, friendlies, bonus) and the
// mission's stats against them as compareStatstoMedalInfo judges them (missionStats 0x80130B78: +0 seconds, +4 shots, +8 hits, +0xC u16 kills, +0xE friendlies, +0xF bonus).
static nlohmann::json mcp_medals(const nlohmann::json&)
{

    using namespace rs64::mips;

    constexpr float kSecondsPerMinute = 60.0f;
    static const char* kTiers[3] = { "bronze", "silver", "gold" };
    const uint8_t* rdram = (const uint8_t*)g_recomp_rdram_for_wp_raw;

    if (!rdram)
    {
        throw std::runtime_error("no rdram");
    }

    const uint32_t level = rw(rdram, 0x80130B70u);
    const std::vector<uint8_t> table = rs64::assets::rom_asset("medal_info");
    std::vector<uint8_t> mod;
    const std::string mod_level = rs64_mod_levels_medals(&mod);
    const bool stock = (level + 1) * 0x24u <= table.size();

    if (!stock && mod.empty())
    {
        throw std::runtime_error("level " + std::to_string(level) + " has no medals");
    }

    // +0 is only set at mission end (endMissionCleanup), from the seconds the mission keeps running at +0x2C.
    const float seconds = rf(rdram, 0x80130BA4u);
    const uint32_t shots = rw(rdram, 0x80130B7Cu), hits = rw(rdram, 0x80130B80u);
    const uint32_t accuracy = shots ? std::min(hits * 100u / shots, 100u) : 0u;
    const uint32_t kills = rh(rdram, 0x80130B84u), friendlies = rb(rdram, 0x80130B86u), bonus = rb(rdram, 0x80130B87u);
    nlohmann::json tiers = nlohmann::json::object();
    int medal = 0;

    for (int t = 0; t < 3; ++t)
    {
        // A mod level's own records keep the template's bonus (its secret pickups).
        const uint8_t* r = mod.empty() ? &table[level * 0x24u + t * 0xCu] : &mod[t * 0xCu];
        const uint8_t* b = stock ? &table[level * 0x24u + t * 0xCu] : r;
        const uint32_t bits = (uint32_t)r[0] << 24 | (uint32_t)r[1] << 16 | (uint32_t)r[2] << 8 | r[3];
        float minutes = 0.0f;

        memcpy(&minutes, &bits, 4);

        const uint32_t need_kills = (uint32_t)(r[4] << 8 | r[5]), need_acc = r[7], need_friendlies = r[9], need_bonus = b[0xB];
        nlohmann::json missing = nlohmann::json::array();

        if ((uint32_t)seconds > (uint32_t)(minutes * kSecondsPerMinute)) missing.push_back("time");

        if (kills < need_kills) missing.push_back("kills");

        if (accuracy < need_acc) missing.push_back("accuracy");

        if (friendlies < need_friendlies) missing.push_back("friendlies");

        if (bonus < need_bonus) missing.push_back("bonus");

        if (missing.empty()) medal = t + 1;

        tiers[kTiers[t]] = { { "minutes", minutes }, { "kills", need_kills }, { "accuracy", need_acc }, { "friendlies", need_friendlies }, { "bonus", need_bonus }, { "missing", missing } };
    }

    nlohmann::json out = {
        { "level", level },
        { "mod_level", mod_level },
        { "stats", { { "minutes", seconds / kSecondsPerMinute }, { "kills", kills }, { "accuracy", accuracy }, { "shots", shots }, { "hits", hits }, { "friendlies", friendlies }, { "bonus", bonus } } },
        { "medals", tiers },
        { "medal_if_ended_now", medal ? kTiers[medal - 1] : "none" },
    };

    // getMissionMedal gives this level the byte its mission script keeps at +0xE instead.
    if (level == 0x10)
    {
        out["medal_if_ended_now"] = friendlies ? kTiers[std::min(friendlies, 3u) - 1] : "none";
    }

    return out;
}

extern "C" void rs64_mcp_register_pause_methods()
{

    // An event watch, not poll_input: poll_input runs on the game thread, which a pause holds.
    SDL_AddEventWatch([](void*, SDL_Event* ev) -> int {

        const rs64::input::Hotkey h = (ev->type == SDL_KEYDOWN && ev->key.repeat == 0) ? rs64::app::hotkey_at(ev->key.keysym.scancode) : rs64::input::Hotkey::Count;

        if (h == rs64::input::Hotkey::Pause || h == rs64::input::Hotkey::Step) {
            mcp_key_run(h == rs64::input::Hotkey::Step);
        }

        return 0;
    }, nullptr);

    rs64_mcp_register("pause_when", mcp_pause_when);
    rs64_mcp_register("pause_when_drawn", mcp_pause_when_drawn);
    rs64_mcp_register("press", mcp_press);
    rs64_mcp_register("release", mcp_release);

    rs64_mcp_register("pause_at", mcp_pause_at);
    rs64_mcp_register("step", mcp_step);
    rs64_mcp_register("resume", mcp_resume);
    rs64_mcp_register("speed", mcp_speed);
    rs64_mcp_register("frame_info", [](const nlohmann::json&) { return mcp_frame_info(); });
    rs64_mcp_register("setting", rs64::menucfg::setting_rpc);
    rs64_mcp_register("nav", mcp_nav);
    rs64_mcp_register("pause_menu", mcp_pause_menu);
    rs64_mcp_register("focus", mcp_focus);
    rs64_mcp_register("vr_head", mcp_vr_head);
    rs64_mcp_register("medals", mcp_medals);
    rs64_mcp_register("mods", mcp_mods);
    rs64_mcp_register("drop_file", mcp_drop_file);
    rs64_mcp_register("achievements", mcp_achievements);

    rs64_mcp_register("quit", [](const nlohmann::json&) {
        rs64_menu_request_quit();

        return nlohmann::json{ { "quitting", true } };
    });
}
