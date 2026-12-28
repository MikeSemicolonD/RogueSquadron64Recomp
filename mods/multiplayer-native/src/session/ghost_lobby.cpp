// Ghost co-op front-end lobby: host/join, LAN discovery, address editing, and the mission/craft select hooks.
#include "session/ghost_internal.h"
#include "util/debug_logs.h"
#include "mp_host.h"
#include "net/relay_client.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace rs64::ghost;
using namespace rs64::ls;
using rs64::mips::rw;
using rs64::mips::ww;

// The menus connected two players: ghost mode is on (rs64_ghost_mode) without ROGUESQ_MP.
extern "C" uint32_t rs64_lobby_menu_session(void) {
    return g().from_menu ? 1u : 0u;
}

// Base code reads the co-op modes as flags: the env switches, or a session the menus started.
static void publish_modes() {

    rs64::mp::set_flag("ghost_mode", rs64_ghost_mode() ? 1 : 0);
    rs64::mp::set_flag("coop_imposter", rs64_coop_imposter() ? 1 : 0);
}

static void set_from_menu(bool on) {

    g().from_menu = on;
    publish_modes();
}

namespace rs64::ghost {

const rs64_mp_transport* relay() {

    static const rs64_mp_transport* s_relay = [] {
        const char* force = recomp::dbg::env_str("ROGUESQ_MP_TRANSPORT");

        if (force && strcmp(force, "enet") == 0)
        {
            return (const rs64_mp_transport*)nullptr;
        }

        const auto* t = (const rs64_mp_transport*)rs64::mp::service(RS64_MP_TRANSPORT_SERVICE);

        if (t && (t->version < 1 || t->size < RS64_MP_TRANSPORT_V1_SIZE))
        {
            fprintf(stderr, "[lobby] ignoring the %s transport: built for another interface version\n", t->name ? t->name : "?");
            t = nullptr;
        }

        if (t) {
            fprintf(stderr, "[lobby] %s transport present\n", t->name);
        }

        return t;
    }();
    return s_relay;
}

const rs64_mp_transport* server_relay()
{

    static rs64::net::RelayClient s_client;
    static const char* force = recomp::dbg::env_str("ROGUESQ_MP_TRANSPORT");

    if (force && strcmp(force, "enet") == 0)
    {
        return nullptr;
    }

    load_net_config();

    // ROGUESQ_MP_RELAY: the server for scripted runs (never saved). The saved server counts only while the address row holds it or a session runs on it.
    const char* env = recomp::dbg::env_str("ROGUESQ_MP_RELAY");
    const Ghost& s = g();
    const std::string row = s.row_hosting ? s.join_entry : s.editor.entry();
    const bool in_use = s.relay_session && s.relay_t == s_client.table();
    const std::string saved = in_use || row == rs64::net::relay_address(s.relay_server) ? s.relay_server : std::string{};

    s_client.set_server(env ? env : saved);
    return s_client.configured() ? s_client.table() : nullptr;
}

const rs64_mp_transport* relay_ready() {

    for (const rs64_mp_transport* t : {relay(), server_relay()}) {
        if (t && t->available(t->user))
        {
            return t;
        }
    }

    return nullptr;
}

void relay_shutdown() {

    for (const rs64_mp_transport* t : {relay(), server_relay()}) {
        if (t) {
            t->shutdown(t->user);
        }
    }

    g().relay_session = false;
    g().relay_t = nullptr;
}
}

// The chosen pilot's name (gGameSettings+7, 3 letters).
static std::string pilot_name() {

    std::string n;

    for (int i = 0; g().rdram && i < 3; ++i) {
        n += (char)rb(g().rdram, 0x80130B47u + (uint32_t)i);
    }

    return n;
}

// What a listed game is called: HOST SETTINGS' name, else the pilot's.
static std::string host_name()
{
    return g().host_name.name.empty() ? pilot_name() : g().host_name.name;
}

// Host or join over the relay transport: no LAN discovery, no router mapping, the code row instead of the address.
static void relay_start(const rs64_mp_transport* t, rs64::net::Role role, const std::string& peer)
{

    Ghost& s = g();

    // A listed host shows under its HOST SETTINGS name (else its pilot's), locked when it has a password.
    if (role == rs64::net::Role::Host && RS64_MP_TRANSPORT_HAS_LIST(t)) {
        t->set_info(t->user, host_name().c_str(), s.host_pin_set ? 1 : 0);
    }

    rs64::net::LinkConfig cfg = link_config();
    cfg.role = role;
    cfg.external = t;
    cfg.peer = peer;
    cfg.build = s.lobby.local_build();
    s.code.cancel_typing();
    s.join_pin.cancel_typing();
    s.pin_mode = false;
    s.relay_session = true;
    s.relay_t = t;
    set_from_menu(true);
    lobby_start(cfg);

    fprintf(stderr, "[lobby] %s over %s%s%s%s\n", role == rs64::net::Role::Host ? "hosting" : "joining", t->name, peer.empty() ? "" : " ", peer.c_str(), s.started ? "" : " (start failed)");
}

// HOST GAME on the address row: one of this machine's addresses there is the only one listened on (a typed port too); else last_host if it is still local, else every address with the auto pick shown in the row. 0.0.0.0 asks for every address and keeps its port.
static void host_on_row(rs64::net::LinkConfig* cfg)
{

    Ghost& s = g();

    if (s.editor.typing) {
        s.editor.end_typing();
    }

    s.editor.editing = false;

    if (!s.row_hosting) {
        s.join_entry = s.editor.entry();
    }

    s.row_hosting = true;
    const std::vector<uint32_t> local = rs64::net::local_ipv4s();
    const std::optional<uint32_t> fallback = rs64::net::lan_ipv4();
    const std::optional<uint32_t> row = s.editor.ipv4();
    rs64::net::HostAddress h = rs64::net::choose_host_address(row, local, fallback);
    uint16_t port = (h.bind || row == 0u) ? s.editor.port : 0;

    if (!h.bind && row != 0u)
    {
        rs64::net::AddressEditor last;
        last.load(s.last_host);
        const rs64::net::HostAddress again = rs64::net::choose_host_address(last.ipv4(), local, fallback);

        if (again.bind) {
            h = again;
            port = last.port;
            s.editor.load(s.last_host);
        } else if (h.shown) {
            s.editor.load(rs64::net::ipv4_text(h.shown));
        }
    }

    cfg->bind_v4 = h.bind;

    if (port) {
        cfg->port = port;
    }

    if (h.bind)
    {
        s.last_host = rs64::net::ipv4_text(h.bind) + (port ? ":" + std::to_string(port) : "");
    }

    s.lan_address = h.shown ? rs64::net::ipv4_text(h.shown) : "";
    s.host_port = cfg->port != 27064 ? cfg->port : 0;
    save_net_config();

    fprintf(stderr, "[lobby] host address %s port %u (row %s)\n", h.bind ? rs64::net::ipv4_text(h.bind).c_str() : "every address", (unsigned)cfg->port, s.editor.entry().c_str());
}

// The row goes back to the join address once this side stops hosting.
static void restore_join_row() {

    Ghost& s = g();

    if (!s.row_hosting)
    {
        return;
    }

    s.row_hosting = false;
    s.editor.load(s.join_entry);
}

extern "C" void rs64_lobby_host(void)
{

    Ghost& s = g();
    s.pin_mode = false;
    s.join_pin.cancel_typing();
    load_net_config();

    // The address row picks the server, so a half-typed address has to land first.
    if (s.editor.typing) {
        s.editor.end_typing();
    }

    if (const rs64_mp_transport* t = relay_ready()) {
        relay_start(t, rs64::net::Role::Host, "");
        return;
    }

    rs64::net::LinkConfig cfg = link_config();
    cfg.role = rs64::net::Role::Host;
    set_from_menu(true);
    host_on_row(&cfg);
    lobby_start(cfg);
    rs64::net::DiscoveryReply info;

    if (s.rdram) {
        for (int i = 0; i < 3; ++i) {
            info.name[i] = (char)rb(s.rdram, 0x80130B47u + (uint32_t)i);
        }
    }

    info.build = s.lobby.local_build();
    const bool answering = s.started && s.responder.start(cfg.port, info, cfg.bind_v4);

    fprintf(stderr, "[lobby] LAN discovery %s on port %u\n", answering ? "answering" : "unavailable", (unsigned)(cfg.port + rs64::net::kDiscoveryPortOffset));

    // ROGUESQ_MP_UPNP=0 leaves the router alone (test runs).
    static const bool s_upnp = recomp::dbg::env_int("ROGUESQ_MP_UPNP", 1) != 0;

    if (s.started && s_upnp && (cfg.bind_v4 >> 24) != 127u)
    {
        s.mapper.start(cfg.port, cfg.bind_v4 ? rs64::net::ipv4_text(cfg.bind_v4) : "");
    }
}

constexpr uint32_t kSearchMs = 2000;
constexpr uint32_t kWifiDirectMs = 30000;

// A password row once it closes: six digits set the password (true), an emptied field means none, anything else keeps what was set. Call every frame the row is up.
struct PinWatch {
    bool open = false;
    std::string typed;
};

static bool pin_watch(const rs64::net::CodeEditor& e, PinWatch& w, bool* set)
{

    if (e.editing || e.typing)
    {
        w.open = true;
        w.typed = e.typed;
        return false;
    }

    if (!w.open)
    {
        return false;
    }

    w.open = false;

    if (rs64::net::CodeEditor::valid(w.typed) && e.code() == w.typed) {
        *set = true;
        return true;
    }

    if (w.typed.empty()) {
        *set = false;
    }

    return false;
}

static PinWatch s_join_pin_watch;
constexpr uint32_t kQueryEveryMs = 250;

// Leaving the lobby (cancel, or the page without a ready session): LAN discovery stops and the router mapping goes.
static void stop_discovery() {

    Ghost& s = g();
    s.responder.stop();
    s.finder.stop();
    s.searching = false;
    s.mapper.stop();
}

// JOIN with nothing found on the LAN (or a typed address in ROGUESQ_MP_ADDR): connect to the address the editor holds.
static void join_typed(rs64::net::LinkConfig cfg)
{

    Ghost& s = g();

    // ROGUESQ_MP_ADDR (a hostname or IPv6 the octets cannot show) wins until the player edits the address.
    if (!(s.editor.saved.empty() && !s.editor.touched && recomp::dbg::env_str("ROGUESQ_MP_ADDR")))
    {
        cfg.addr = s.editor.target();
    }

    lobby_start(cfg);
}

// Joins the address row's host directly (after a LAN search); JOIN GAME calls it once the address did not answer as a relay server (join_probe_update).
extern "C" void rs64_lobby_join(void)
{

    Ghost& s = g();

    // A password typed into the row is kept for this join; the row goes back to the address or code.
    if (s.join_pin.typing) {
        s.join_pin.end_typing();
    }

    s.join_pin.editing = false;
    pin_watch(s.join_pin, s_join_pin_watch, &s.join_pin_set);
    s.pin_mode = false;
    load_net_config();
    save_net_config();
    s.lobby.set_join_timeout(rs64::net::Lobby::kJoinTimeoutMs);

    rs64::net::LinkConfig cfg = link_config();
    cfg.role = rs64::net::Role::Client;

    // JOIN tapped mid-typing joins the typed address.
    if (s.editor.typing) {
        s.editor.end_typing();
    }

    s.editor.editing = false;

    if (s.editor.port) {
        cfg.port = s.editor.port;
    }

    set_from_menu(true);

    // A scripted address skips the search (the pair runner shares one machine and port), and so does one the player set: a stranger on the LAN must not be able to answer in the host's place.
    if (recomp::dbg::env_str("ROGUESQ_MP_ADDR") || s.editor.entry() != rs64::net::AddressEditor{}.entry() || !s.finder.start(cfg.port))
    {
        join_typed(cfg);
        return;
    }

    s.lobby.join();
    s.searching = true;
    s.search_cfg = cfg;
    s.search_until_ms = now_ms32() + kSearchMs;
    s.next_query_ms = 0;

    fprintf(stderr, "[lobby] searching the LAN\n");
}

// One front-end frame of discovery: the host answers; a search connects to the first host that answers, or to the typed address when time runs out.
static void discovery_tick() {

    Ghost& s = g();
    s.responder.poll();

    if (s.lobby.ready()) {
        s.responder.stop();
    }

    if (!s.searching)
    {
        return;
    }

    const uint32_t now = now_ms32();
    static int s_last_link = 0;
    const int link = rs64::mp::flag("wifi_direct_link");

    // Android puts a socket on the network it was made on, so the search reopens once a Wi-Fi Direct link comes up, with a fresh kSearchMs for the host to answer on it.
    if (link == 2 && s_last_link != 2) {
        s.finder.start(s.search_cfg.port);
        s.search_until_ms = now + kSearchMs;
        s.next_query_ms = 0;
    }

    s_last_link = link;

    if ((int32_t)(now - s.next_query_ms) >= 0) {
        s.finder.query();
        s.next_query_ms = now + kQueryEveryMs;
    }

    const std::vector<rs64::net::FoundHost> found = s.finder.poll();
    const auto host = std::find_if(found.begin(), found.end(), [&s](const rs64::net::FoundHost& f) { return f.info.build == s.lobby.local_build(); });
    rs64::net::LinkConfig cfg = s.search_cfg;

    // Test only: a joiner still on the host's Wi-Fi network waits for its Wi-Fi Direct link instead of taking the host it found over that network.
    static const bool s_wifi_direct_test = recomp::dbg::env_on("ROGUESQ_MP_WIFI_DIRECT_TEST");
    const bool wait_for_link = s_wifi_direct_test && link != 2;

    if (host != found.end() && !wait_for_link)
    {
        cfg.addr = host->addr;
        cfg.port = host->info.port;

        fprintf(stderr, "[lobby] found %.3s at %s:%u\n", host->info.name, cfg.addr.c_str(), cfg.port);
        stop_discovery();
        lobby_start(cfg);
        return;
    }

    // A Wi-Fi Direct link still forming (wifi_direct_link 1) holds the search open up to kWifiDirectMs.
    const bool linking = link == 1 && (int32_t)(now - (s.search_until_ms - kSearchMs + kWifiDirectMs)) < 0;

    if ((int32_t)(now - s.search_until_ms) >= 0 && !linking)
    {
        fprintf(stderr, "[lobby] no host answered on the LAN; trying the typed address\n");
        stop_discovery();
        join_typed(cfg);
    }
}

// The hangar's state byte (hangar_took), 0 at each craft select's start.
constexpr uint32_t kHangarState = 0x800CC3E4u;

// How craft select ended: 0xFFFFFE backed out, else the craft once the mission loads.
constexpr uint32_t kHangarResult = 0x800CD6D4u;

static void skip_filter(uint16_t* buttons)
{

    constexpr uint16_t kStart = 0x1000;
    Ghost& s = g();
    const uint32_t skips = rs64::mp::cutscene_skips();
    const bool skipped = skips != s.skips_seen;
    s.skips_seen = skips;

    // A crawl the game itself ended on A/START (a press it ignored does not end it).
    const int crawl_skips = rs64::mp::flag("crawl_skips");
    const bool crawl_took = crawl_skips != s.crawl_skips_seen;

    s.crawl_skips_seen = crawl_skips;

    // The client skips only on the host's skips, so it takes them for scenes its own pilot has not seen.
    rs64::mp::set_flag("skip_any_cutscene", s.started && s.lobby.ready() && s.player != 0 ? 1 : 0);

    if (!s.started || !s.lobby.ready()) {
        rs64::mp::set_flag("hangar_launch", 0);
        return;
    }

    // Skippable scenes: a cutscene timeline (in-mission cutscenes), the opening crawl (base flag "crawl", until mission start; A or START ends it, 0x800CA4D4) or the hangar launch after both picked (START skips it).
    const bool timeline = rs64::mp::in_cutscene() != 0;

    // The base flag stays set until mission start: once the intro timeline played, the crawl is over for this phase.
    if (timeline) {
        s.crawl_over = true;
    }

    const bool crawl = !timeline && !s.crawl_over && rs64::mp::flag("crawl") != 0;

    // Test: ROGUESQ_MP_TEST_SKIP_CRAWL=1 presses START 60 polls into the crawl, as the player would (only the host's counts).
    static const bool s_test_crawl = recomp::dbg::env_on("ROGUESQ_MP_TEST_SKIP_CRAWL");
    static int s_crawl_polls = 0;

    s_crawl_polls = crawl ? s_crawl_polls + 1 : 0;

    // Held for a few polls as a player's press is: the crawl reads input once per frame and misses a one-poll press.
    if (s_test_crawl && s_crawl_polls >= 60 && s_crawl_polls < 66) {
        *buttons |= kStart;
    }

    // A crawl or timeline after craft select is the mission's: the hangar is over, so its launch cannot start again once they end.
    if (timeline || crawl) {
        s.in_hangar = false;
    }

    // The launch starts once the hangar took the pick (its state byte; the hangar result 0x800CD6D4 only gets the craft once the mission loads); the A that confirms is not a skip.
    const bool took = s.rdram && rs64::ls::hangar_took(rb(s.rdram, kHangarState));
    const bool launching = !timeline && !crawl && s.in_hangar && s.craft.released() && took;
    rs64::mp::set_flag("hangar_launch", launching ? 1 : 0);

    // A mission camera sequence (base flag "mission_camera"), skipped on A or START after its first second.
    // Only in the mission: the flag stays set when a mission ends during one, and would hold the client's buttons in the debrief and menus.
    const bool camera = !timeline && s.in_session && rs64::mp::flag("mission_camera") != 0;
    const int scene = timeline ? 2 : crawl ? 3 : camera ? 4 : launching ? 1 : 0;

    // A skip seen this poll ended the scene of the last poll (a skipped launch can give way to the crawl at once).
    const uint16_t prev_tag = s.skip_tag;

    if (scene != s.skip_scene) {
        if (scene != 0)
        {
            s.skip_tag = (uint16_t)((s.skip_tag & 0xFF00u) | ((s.skip_tag + 1u) & 0xFFu));
        }

        static const char* const kSceneNames[] = {"none", "launch", "cutscene", "crawl", "camera"};

        fprintf(stderr, "[ghost] scene %04X %s at %.2f s\n", s.skip_tag, kSceneNames[scene], now_s());
        s.skip_scene = scene;
    }

    const bool cine = scene != 0;

    // Mission hooks do not run during cutscenes, so the link is drained here (they do in a camera sequence).
    if (cine && scene != 4) {
        drain();
    }

    // The host dictates skips: its skip of a scene goes to the client, which skips that scene when it gets there.
    if (s.player == 0)
    {
        const bool launch_skipped = launching && (*buttons & 0x9000u & ~s.skip_prev_buttons) != 0;

        s.skip_prev_buttons = *buttons;

        // The crawl's flag stays on through the loading after it, so its skip is this poll's scene; a timeline's skip ended the last poll's.
        const uint16_t tag = (crawl_took && scene == 3) || launch_skipped ? s.skip_tag : prev_tag;

        if (skipped || crawl_took || launch_skipped)
        {
            s.link.send(rs64::net::encode_skip(tag), true);

            fprintf(stderr, "[ghost] cutscene %04X skipped here at %.2f s; telling the other player\n", tag, now_s());
        }

        return;
    }

    // The client's own A/B/START cannot skip a scene; its START comes only from the host's skip.
    if (cine) {
        *buttons &= (uint16_t)~0xD000u;
    }

    // The skip took once the game counted it (a timeline or the crawl; until then START keeps pulsing, since a press early in the crawl is ignored), or after one pulse for the launch, which counts nothing.
    if (skipped || crawl_took || (scene == 1 && s.skip.pulsed(now_s()))) {
        s.skip.landed();
    }

    if (skipped || crawl_took) {
        fprintf(stderr, "[ghost] cutscene skipped by the host's skip at %.2f s\n", now_s());
    }

    // Test: ROGUESQ_MP_TEST_NO_SKIP_SHARE=1 ignores the host's skips (a late joiner).
    static const bool s_no_share = recomp::dbg::env_on("ROGUESQ_MP_TEST_NO_SKIP_SHARE");

    if (s.skip.press(now_s(), cine, s.skip_tag) && !s_no_share) {
        *buttons |= kStart;
    }
}

// Every text row the lobby edits: the address, a relay's join code, HOST SETTINGS' name and password, and the password sent when joining. f(editor) on each until it returns true.
template <class F>
static bool each_editor(F f)
{

    Ghost& s = g();
    return f(s.code) || f(s.join_pin) || f(s.host_pin) || f(s.host_name) || f(s.editor);
}

static void cancel_editors() {

    each_editor([](auto& e) {
        e.cancel_typing();
        return false;
    });
}

// A row's A: open its editor (keyboard first; the pad can still finish it) or close it.
template <class Editor>
static void toggle_edit(Editor& e) {

    e.editing = !e.editing;

    if (e.editing) {
        e.begin_typing();
    } else if (e.typing) {
        e.end_typing();
    }
}

// A password row: its digits once one is set or while editing, else the prefix and none_text.
static std::string pin_label(const rs64::net::CodeEditor& e, bool set, const char* none_text)
{
    return (set || e.editing || e.typing) ? e.label() : std::string(e.prefix) + none_text;
}

extern "C" uint32_t rs64_lobby_ready(void) {
    return g().lobby.ready() ? 1u : 0u;
}

// Leaving a lobby page: drop the connection unless it is ready for a mission.
extern "C" void rs64_lobby_leave(void) {

    Ghost& s = g();
    cancel_editors();
    s.pin_mode = false;

    if (s.lobby.ready())
    {
        return;
    }

    stop_discovery();
    s.link.stop();
    relay_shutdown();
    restore_join_row();
    s.started = false;
    s.stop_at_ms = -1;
    s.lobby.cancel();
    s.lobby_session = false;
    set_from_menu(false);
    rs64::mp::set_flag("mp_lobby_state", (int)s.lobby.state());

    fprintf(stderr, "[lobby] cancelled\n");
}

// release_relay: also shut the relay down (the session ends); STOP HOSTING / CANCEL JOIN on the page keep it up for the next try.
static void lobby_stop(bool release_relay) {

    Ghost& s = g();
    stop_discovery();
    s.link.stop();

    if (release_relay) {
        relay_shutdown();
    }

    s.relay_session = false;
    s.started = false;
    s.stop_at_ms = -1;
    s.lobby.cancel();
    rs64::mp::set_flag("mp_lobby_state", (int)s.lobby.state());
    s.lobby_session = false;
    set_from_menu(false);
    cancel_editors();
    restore_join_row();

    fprintf(stderr, "[lobby] stopped\n");
}

extern "C" void rs64_lobby_cancel(void) {
    lobby_stop(true);
}

// JOIN GAME's list: the relays' game lists, kListRows rows a page, a snapshot of the last finished search (s_listed) searched again every kListRefreshMs while up (which also checks the relay server); rows never blank or shift mid-search.
// s_list_joined: the last join came from this page (its failure shows here). A locked pick turns its row into the password prompt (s_pin_row); finishing it joins the game it was opened for (s_pin_peer).
constexpr uint32_t kListRefreshMs = 5000;
static int s_list_page = 0;
static bool s_list_joined = false;
static int s_pin_row = -1;
static std::string s_pin_peer;

struct Listed {
    const rs64_mp_transport* t;
    std::string label;
    std::string peer;
    bool locked;
};

static std::vector<Listed> s_listed;
static bool s_have_list = false;
static bool s_list_pending = false;
static uint32_t s_list_at_ms = 0;

// The relays with a game list that can work now, Steam's first.
static std::vector<const rs64_mp_transport*> list_relays() {

    std::vector<const rs64_mp_transport*> out;

    for (const rs64_mp_transport* t : {relay(), server_relay()}) {
        if (t && RS64_MP_TRANSPORT_HAS_LIST(t) && t->available(t->user)) {
            out.push_back(t);
        }
    }

    return out;
}

// The games on the page: -1 until the first search finishes.
static int list_count() {
    return s_have_list ? (int)s_listed.size() : -1;
}

static void list_search() {

    for (const rs64_mp_transport* t : list_relays()) {
        t->refresh(t->user, g().lobby.local_build());
    }

    s_list_pending = true;
    s_list_at_ms = now_ms32();
}

// Each game list frame: a finished search becomes the snapshot (every list's games, Steam's first), and the next search starts kListRefreshMs after the last.
static void list_update()
{

    const std::vector<const rs64_mp_transport*> relays = list_relays();
    const bool done = std::all_of(relays.begin(), relays.end(), [](const rs64_mp_transport* t) { return t->game_count(t->user) >= 0; });

    if (s_list_pending && done)
    {
        s_listed.clear();

        for (const rs64_mp_transport* t : relays) {
            for (int i = 0; i < t->game_count(t->user); ++i)
            {
                s_listed.push_back(Listed{t, t->game_label(t->user, i), t->game_peer(t->user, i), t->game_locked(t->user, i) != 0});
            }
        }

        s_have_list = true;
        s_list_pending = false;
        s_list_page = std::min(s_list_page, rs64::net::list_pages(list_count()) - 1);
    }

    if (!s_list_pending && now_ms32() - s_list_at_ms >= kListRefreshMs) {
        list_search();
    }
}

// Opening the page: a fresh list from its first page (SEARCHING until it arrives).
static void list_open() {

    s_list_page = 0;
    s_list_joined = false;
    s_pin_row = -1;
    s_listed.clear();
    s_have_list = false;
    list_search();
}

// The address row is checked as a relay server whenever it changes (typing ends) and on JOIN GAME: a game list back within kProbeMs makes it the saved server, so HOST GAME hosts there and JOIN GAME lists its games.
// With no answer, a JOIN GAME that asked (s_probe_join) joins the row as a host (rs64_lobby_join).
constexpr uint32_t kProbeMs = 2500;

// A direct join from this page (the address row, not a listed game) that fails shows why for kFailBackMs, then goes back to MULTIPLAYER, whose address row takes a password after a refusal.
constexpr uint32_t kFailBackMs = 2000;
static bool s_on_games = false;
static bool s_direct_join = false;
static bool s_back_armed = false;
static uint32_t s_back_at_ms = 0;
static rs64::net::RelayClient s_probe;
static std::string s_probe_addr;
static std::string s_checked_addr;
static bool s_probing = false;
static bool s_probe_join = false;
// A browser was given an address without a relay's join link (web only).
static bool s_needs_link = false;
static uint32_t s_probe_until_ms = 0;

// The relay server in use: ROGUESQ_MP_RELAY for scripted runs, else roguesq_net.json's relay_server.
static std::string saved_server() {

    const char* env = recomp::dbg::env_str("ROGUESQ_MP_RELAY");

    return env ? env : g().relay_server;
}

static void join_probe_stop() {

    s_probing = false;
    s_probe_join = false;
    s_probe.set_server("");
}

static void join_probe_start(const std::string& addr) {

    s_probe.set_server(addr);
    s_probe.refresh(g().lobby.local_build());
    s_probe_addr = addr;
    s_checked_addr = addr;
    s_probing = true;
    s_probe_until_ms = now_ms32() + kProbeMs;

    fprintf(stderr, "[lobby] checking %s for a relay server\n", addr.c_str());
}

// JOIN GAME: the list page opens, and an address other than the saved server is checked, then joined if it is not a relay server (a host never joins, a connected player keeps its game).
static void join_open()
{

    Ghost& s = g();

    list_open();
    s_on_games = true;
    s_direct_join = false;
    s_needs_link = false;
    s_back_armed = false;

    if (s.editor.typing) {
        s.editor.end_typing();
    }

    s.editor.editing = false;

    const std::string addr = s.editor.entry();

    if (rs64_lobby_hosting() || s.lobby.ready() || addr == rs64::net::relay_address(saved_server()))
    {
        return;
    }

    if (!s_probing || s_probe_addr != addr) {
        join_probe_start(addr);
    }

    s_probe_join = true;
}

// Each front-end frame: a changed address row is checked once editing ends, and a check in progress finishes.
static void join_probe_update()
{

    const Ghost& s = g();
    static bool s_primed = false;

    // The address loaded at start is the baseline: only a change is checked.
    if (!s_primed) {
        s_primed = true;
        s_checked_addr = s.editor.entry();
    }

    if (!s_probing && !s.editor.editing && !s.editor.typing && s.editor.entry() != s_checked_addr) {
        s_checked_addr = s.editor.entry();

        if (s_checked_addr != rs64::net::relay_address(saved_server()) && !s.started) {
            join_probe_start(s_checked_addr);
        }
    }

    if (!s_probing)
    {
        return;
    }

    const bool replied = s_probe.game_count() >= 0;
    const bool answered = replied && s_probe.available();

    if (!replied && (int32_t)(now_ms32() - s_probe_until_ms) < 0)
    {
        return;
    }

    const bool join = s_probe_join;

    join_probe_stop();

    if (answered) {
        g().relay_server = s_probe_addr;
        save_net_config();
        list_search();

        fprintf(stderr, "[lobby] %s is a relay server; saved as the server\n", s_probe_addr.c_str());
        return;
    }

    if (!join)
    {
        return;
    }

#ifdef __EMSCRIPTEN__

    // A browser can't reach a host directly, nor a relay without the certificate hash its join link carries.
    s_needs_link = true;

    fprintf(stderr, "[lobby] %s: a browser joins through a relay server's browser link\n", s_probe_addr.c_str());
    return;

#endif

    fprintf(stderr, "[lobby] %s is not a relay server; joining it as a host\n", s_probe_addr.c_str());
    s_direct_join = true;
    rs64_lobby_join();
}

// Leaving the JOIN GAME page: a check or join still in progress stops (a connected player has left for mission select).
static void join_leave() {

    join_probe_stop();
    s_on_games = false;
    s_direct_join = false;
    s_needs_link = false;
    s_back_armed = false;

    if (g().started && !g().lobby.ready() && !rs64_lobby_hosting()) {
        lobby_stop(false);
    }
}

// The pager line (mp_list_more): A searches again, left / right (mp_list_prev / mp_list_next) turn the page, wrapping; none while the password prompt is open. The rows keep the current list until a new one arrives.
static void list_turn(int step) {

    const int pages = rs64::net::list_pages(list_count());

    if (s_pin_row < 0) {
        s_list_page = (s_list_page + step + pages) % pages;
    }
}

static void list_more() {

    if (s_pin_row < 0) {
        list_search();
    }
}

// Joins a listed game: a join in progress gives way. The password sent is join_pin when set (a locked game's prompt sets it).
static void list_join(const Listed& game)
{

    join_probe_stop();
    s_list_joined = true;
    s_direct_join = false;
    s_needs_link = false;

    if (g().started) {
        lobby_stop(false);
    }

    g().lobby.set_join_timeout(rs64::net::Lobby::kJoinTimeoutMs);

    fprintf(stderr, "[lobby] joining listed game %s over %s\n", game.label.c_str(), game.t->name);
    relay_start(game.t, rs64::net::Role::Client, game.peer);
}

// A row's A: an open game joins at once; a locked one turns the row into the password prompt (the last password typed, to change or keep). A host does nothing.
static void list_pick(int row)
{

    Ghost& s = g();
    const int i = s_list_page * rs64::net::kListRows + row;

    if (i >= list_count() || rs64_lobby_hosting() || s_pin_row >= 0)
    {
        return;
    }

    static const char* test_pin = recomp::dbg::env_str("ROGUESQ_MP_TEST_JOIN_PIN");

    if (!s_listed[i].locked || (test_pin && rs64::net::CodeEditor::valid(test_pin))) {
        s.join_pin_set = s_listed[i].locked;
        list_join(s_listed[i]);
        return;
    }

    // The prompt starts empty: each game has its own password.
    cancel_editors();
    s.join_pin_set = true;
    toggle_edit(s.join_pin);
    s.join_pin.typed.clear();
    s_pin_row = row;
    s_pin_peer = s_listed[i].peer;
}

// The prompt closed (A or B on the pad, Enter on the keyboard): with all six digits typed, join its game if the list still has it; otherwise just close.
static void list_pin_update()
{

    const rs64::net::CodeEditor& pin = g().join_pin;
    static std::string s_typed;

    if (s_pin_row < 0)
    {
        return;
    }

    if (pin.editing || pin.typing) {
        s_typed = pin.typed;
        return;
    }

    s_pin_row = -1;

    if (!rs64::net::CodeEditor::valid(s_typed))
    {
        return;
    }

    for (const Listed& game : s_listed) {
        if (game.peer == s_pin_peer) {
            list_join(game);
            return;
        }
    }
}

static std::string list_row(int row) {

    const int i = s_list_page * rs64::net::kListRows + row;

    if (row == s_pin_row)
    {
        return g().join_pin.label();
    }

    if (i >= list_count())
    {
        return " ";
    }

    // '$' is the menu font's padlock (ensure_menu_period); names are A-Z, 0-9 and spaces, so it never comes from a host.
    return s_listed[i].label + (s_listed[i].locked ? " $" : "");
}

// The page's status line; read every frame while the list is up, so it also runs the refresh.
static std::string list_status_line()
{

    list_update();
    list_pin_update();

    if (s_pin_row >= 0)
    {
        return "ENTER THE PASSWORD";
    }

    if (s_probing && s_probe_join)
    {
        return rs64::net::status_dots("CONNECTING", now_ms32());
    }

    if (s_needs_link)
    {
        return "NEEDS A RELAY SERVER LINK";
    }

    if (g().started || g().searching || ((s_list_joined || s_direct_join) && g().lobby.state() == rs64::net::LobbyState::Failed))
    {
        return rs64_lobby_status();
    }

    // A configured relay server that does not answer is said once its search is over (Steam's games still list).
    const rs64_mp_transport* server = server_relay();

    if (server && !server->available(server->user) && list_count() >= 0)
    {
        return "COULD NOT CONNECT TO SERVER";
    }

    // No list can work (Steam closed, no relay server): say why Steam is not in use.
    if (list_relays().empty()) {
        const rs64_mp_transport* t = relay();
        const char* st = t ? t->status(t->user) : nullptr;
        return st && *st ? st : " ";
    }

    const std::string s = rs64::net::list_status(list_count(), s_list_page);
    return rs64::net::waiting_status(s) ? rs64::net::status_dots(s, now_ms32()) : s;
}

// HOST SETTINGS changes: saved to roguesq_net.json, and while hosting applied at once (the password to the lobby, the name and lock to a listing relay).
static void sync_host_settings()
{

    Ghost& s = g();

    // Read before the first compare, so the file is never rewritten from defaults.
    load_net_config();

    static PinWatch s_host_pin_watch;

    pin_watch(s.host_pin, s_host_pin_watch, &s.host_pin_set);

    const std::string pin = s.host_pin_set ? s.host_pin.code() : std::string{};
    const std::string saved = s.host_name.name + "|" + pin;
    static std::string s_saved;
    static std::string s_sent;

    // The editors are open: apply what they hold once they close.
    if (s.host_name.editing || s.host_pin.editing)
    {
        return;
    }

    if (s_saved.empty()) {
        s_saved = saved;
    } else if (saved != s_saved) {
        s_saved = saved;
        save_net_config();
    }

    if (!rs64_lobby_hosting()) {
        s_sent.clear();
        return;
    }

    s.lobby.set_password(pin);

    const rs64_mp_transport* t = s.relay_t;
    const std::string info = host_name() + "|" + (pin.empty() ? "0" : "1");

    if (s.relay_session && t && RS64_MP_TRANSPORT_HAS_LIST(t) && info != s_sent)
    {
        s_sent = info;
        t->set_info(t->user, host_name().c_str(), pin.empty() ? 0 : 1);
    }
}

// Each front-end frame: link events and messages in (the receive queue never piles up in the menus).
extern "C" void rs64_lobby_tick(void)
{

    Ghost& s = g();
    rs64_lobby_status();
    sync_host_settings();
    join_probe_update();

    // HOST GAME over a relay server that stopped answering before anyone joined: stop hosting and say so (its game is off the list; a direct host could only be reached by address).
    if (rs64_lobby_hosting() && s.relay_session && s.relay_t && !s.lobby.ready() && s.relay_t->lost(s.relay_t->user) && !s.relay_t->available(s.relay_t->user))
    {
        fprintf(stderr, "[lobby] the %s relay does not answer; stopped hosting\n", s.relay_t->name);
        lobby_stop(false);
        s.lobby.fail("COULD NOT CONNECT TO SERVER");
    }

    // A Steam friends-list join (or accepted invite) while no lobby runs here joins that game.
    if (const rs64_mp_transport* t = relay(); t && !g().started) {
        if (const char* peer = t->pending_join(t->user)) {
            relay_start(t, rs64::net::Role::Client, peer);
        }
    }

    // Wi-Fi Direct pairing while this lobby hosts or joins without a relay (1 host, 2 join, 3 joined); Android's host side or the mod's Windows worker reports the link as wifi_direct_link.
    int wifi_direct = 0;

    if (!s.relay_session && rs64_lobby_hosting()) {
        wifi_direct = 1;
    } else if (!s.relay_session && s.lobby.ready()) {
        wifi_direct = 3;
    } else if (!s.relay_session && (s_on_games || s.started)) {
        wifi_direct = 2;
    }

    rs64::mp::set_flag("wifi_direct", wifi_direct);

#if RS64_WIFI_DIRECT
    rs64::mp::set_flag("wifi_direct_link", rs64::net::wifi_direct_tick(wifi_direct, s.searching));
#endif

    discovery_tick();

    if (g().started) {
        drain();
    }
}

extern "C" const char* rs64_lobby_status(void) {

    Ghost& s = g();
    rs64::mp::set_flag("mp_lobby_state", (int)s.lobby.state());
    // Past the plain LAN search, a search still open is waiting on a Wi-Fi Direct link (scan, connect, address).
    const bool wifi_wait = s.searching && rs64::mp::flag("wifi_direct_link") == 1 && (int32_t)(now_ms32() - s.search_until_ms) >= 0;

    s.status_text = wifi_wait ? "JOINING NEARBY GAME" : (s.searching ? "SEARCHING" : s.lobby.status());

    if (rs64::net::waiting_status(s.status_text)) {
        s.status_text = rs64::net::status_dots(s.status_text, now_ms32());
    }

    return s.status_text.c_str();
}

extern "C" const char* rs64_lobby_host_address(void)
{

    Ghost& s = g();

    if (s.lan_address.empty()) {
        s.lan_address = rs64::net::lan_address_text();
    }

    s.host_address = rs64::net::host_address_label(s.mapper.state(), s.lan_address, s.mapper.external(), s.host_port);
    return s.host_address.c_str();
}

// LobbyState as an int: 0 idle, 1 hosting, 2 joining, 3 connected, 4 failed.
extern "C" int rs64_lobby_state(void) {
    return (int)g().lobby.state();
}

extern "C" uint32_t rs64_lobby_hosting(void) {

    const Ghost& s = g();
    return (s.started && s.lobby.hosting()) ? 1u : 0u;
}

// Off the page the editor is closed, typing included: rs64_lobby_input then hides the keyboard (which also ends the Android picture shift).
extern "C" void rs64_lobby_edit_off(void) {
    cancel_editors();
}

// Keyboard entry from the SDL event loop (same game thread as rs64_lobby_input).
extern "C" int rs64_lobby_typing(void) {
    return each_editor([](auto& e) { return e.typing; }) ? 1 : 0;
}

extern "C" void rs64_lobby_type_text(const char* utf8) {

    each_editor([&](auto& e) {
        if (e.typing) {
            e.type_text(utf8);
        }

        return e.typing;
    });
}

// Ctrl+C while a field is typed: its text goes to the clipboard.
static void copy_typed() {

    each_editor([](auto& e) {
        if (e.typing) {
            rs64::mp::set_clipboard(e.typed.c_str());
        }

        return e.typing;
    });
}

// key: '\b' deletes the last character, '\r' finishes (applies valid text and hides the keyboard, never confirms).
extern "C" void rs64_lobby_type_key(int key) {

    each_editor([&](auto& e) {
        if (!e.typing)
        {
            return false;
        }

        if (key == '\b')
        {
            e.type_backspace();
        } else if (key == '\r') {
            const bool ok = e.end_typing();

            fprintf(stderr, "[lobby] typed: %s%s\n", e.label().c_str(), ok ? "" : " (kept; the typed text was not valid)");
        }

        return true;
    });
}

extern "C" void rs64_lobby_edit_toggle(void)
{

    Ghost& s = g();

    // A host asked for a password: the row is the password until the next JOIN. It opens empty; closing it decides (pin_watch).
    if (s.pin_mode) {
        toggle_edit(s.join_pin);

        if (s.join_pin.typing) {
            s.join_pin.typed.clear();
        }

        return;
    }

    // The row is the address being hosted on: STOP HOSTING first.
    if (rs64_lobby_hosting())
    {
        return;
    }

    s.editor.editing = !s.editor.editing;
    s.editor.held_frames = 0;

    // Editing starts in keyboard mode; the pad can still finish it (A or B).
    if (s.editor.editing) {
        s.editor.begin_typing();
    } else if (s.editor.typing) {
        s.editor.end_typing();
    }

    fprintf(stderr, "[lobby] address edit %s: %s\n", s.editor.editing ? "on" : "off", s.editor.text().c_str());
}

namespace rs64::ghost {

// A menu lobby session is on: the mission and craft screens follow the lobby rules.
bool mp_menus() {

    const Ghost& s = g();
    return s.from_menu && s.lobby.ready();
}

// What each screen's status slot shows (cleared when the screen re-creates its fonts).
static std::string s_ms_shown, s_cs_shown;

// Whether the screen on show was built with its status slot: only a screen built in a session has one.
static bool s_ms_slot = false, s_cs_slot = false;

// A status line on a screen font's extra slot (the screen's fontAlloc hook adds it in a session): setFontTextSlot(font, str, slot, x = -0x100 centred, y), alpha 0x80061C74. Callers use y = -0x7C on mission select (just under the title, above the hologram) and -0x70 on craft select (under its hint line).
void show_status(uint8_t* rdram, recomp_context* ctx, uint32_t font, uint32_t slot, int y, const std::string& text, std::string* shown)
{

    Ghost& s = g();

    if (*shown == text)
    {
        return;
    }

    if (!s.status_buf) {
        const uint32_t a = rs64::mp::alloc(rdram, 40);

        if (!a)
        {
            return;
        }

        s.status_buf = a;
    }

    const size_t n = std::min<size_t>(text.size(), 39);

    for (size_t i = 0; i < n; ++i)
    {
        rdram[((s.status_buf - 0x80000000u) + (uint32_t)i) ^ 3] = (uint8_t)text[i];
    }

    rdram[((s.status_buf - 0x80000000u) + (uint32_t)n) ^ 3] = 0;
    rs64::mp::call(rdram, ctx, 0x80063CFCu, {font, s.status_buf, slot, (uint32_t)-0x100}, {(uint32_t)y});
    rs64::mp::call(rdram, ctx, 0x80061C74u, {font, slot, text.empty() ? 0u : 0xFFu});
    *shown = text;
}
}

// What getAvailablePlayerCraftFlagsConsiderUnlocks (0x800C6234) decides a level's ships from: the highest mission reached, and the unlock bits for all ships, the Falcon and the TIE (the last two also as passcodes).
constexpr uint32_t kHighestMission = 0x80130B2Fu;
constexpr uint32_t kUnlocks = kSettingsWord;
constexpr uint32_t kPasscodes = 0x80130B58u;
constexpr uint32_t kUnlockAllShips = 0x80000u;
constexpr uint32_t kUnlockFalcon = 0x20000u;
constexpr uint32_t kUnlockTie = 0x40000u;

static uint8_t own_ships(const uint8_t* rdram)
{

    const uint32_t unlocks = rw(rdram, kUnlocks);
    const uint32_t codes = rw(rdram, kPasscodes);
    uint8_t ships = 0;

    if (unlocks & kUnlockAllShips) ships |= rs64::net::kShipAll;
    if ((unlocks & kUnlockFalcon) || (codes & 4u)) ships |= rs64::net::kShipFalcon;
    if ((unlocks & kUnlockTie) || (codes & 8u)) ships |= rs64::net::kShipTie;

    return ships;
}

// The host's progress in the client's settings, only while the hangar works out its ships: these words are saved to the pilot, so rs64_lobby_return_progress takes it out again before anything saves.
static void lend_progress(uint8_t* rdram)
{

    Ghost& s = g();

    rs64_lobby_return_progress(rdram);

    uint32_t bits = 0;

    if (s.host_ships & rs64::net::kShipAll) bits |= kUnlockAllShips;
    if (s.host_ships & rs64::net::kShipFalcon) bits |= kUnlockFalcon;
    if (s.host_ships & rs64::net::kShipTie) bits |= kUnlockTie;

    const uint32_t own = rw(rdram, kUnlocks);

    s.lent_ships = bits & ~own;
    ww(rdram, kUnlocks, own | bits);

    if (s.host_highest > rb(rdram, kHighestMission)) {
        s.own_highest = rb(rdram, kHighestMission);
        wb(rdram, kHighestMission, s.host_highest);
    }

    fprintf(stderr, "[lobby] the host's progress for this hangar: ships +%05X, highest mission %d (own %d)\n", s.lent_ships, s.host_highest, s.own_highest);
}

extern "C" void rs64_lobby_return_progress(uint8_t* rdram)
{

    Ghost& s = g();

    if (s.lent_ships) {
        ww(rdram, kUnlocks, rw(rdram, kUnlocks) & ~s.lent_ships);
        s.lent_ships = 0;
    }

    if (s.own_highest >= 0) {
        wb(rdram, kHighestMission, (uint8_t)s.own_highest);
        s.own_highest = -1;
    }
}

// Mission select (menu overlay, 0x800C5D9C) before its init call (0x800C5E84: a2 = highest level shown, a3 = start level): a client that already has the host's pick starts on it.
extern "C" void rs64_lobby_mission_select_init(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();
    rs64_lobby_return_progress(rdram);
    static const long test_unlock = recomp::dbg::env_int("ROGUESQ_MP_TEST_UNLOCK", -1);

    if (!mp_menus())
    {
        return;
    }

    // ROGUESQ_MP_TEST_ALLCRAFT=1: the all-crafts unlock (gGameSettings+0xC bit 0x80000), so a test pair can fly different crafts.
    static const bool test_allcraft = recomp::dbg::env_on("ROGUESQ_MP_TEST_ALLCRAFT");

    if (test_allcraft) {
        ww(rdram, 0x80130B4Cu, rw(rdram, 0x80130B4Cu) | 0x80000u);
    }

    s.in_hangar = false;
    s.follow_out = false;
    s.leaving = false;

    if (s.player == 0) {
        s.sent_browse = -1;

        // A new round: the client's craft comes with its next READY.
        s.remote_craft = -1;
        s.remote_ship.clear();

        if (test_unlock > (long)(uint32_t)ctx->r6) {
            ctx->r6 = (gpr)test_unlock;
        }
    }

    const int start = s.host_pick >= 0 ? s.host_pick : s.host_cursor;

    // A client only mirrors the host, so it always lists every stock level: mod levels follow the last one listed (a2), and with fewer unlocked than the host one would sit on a stock level the host can pick.
    constexpr uint32_t kLastStockLevel = 0x12;

    if (s.player == 1 && (uint32_t)ctx->r6 < kLastStockLevel) {
        ctx->r6 = (gpr)kLastStockLevel;
    }

    s.mod_base = (int)(uint32_t)ctx->r6 + 1;

    if (s.player == 1 && start >= 0) {
        ctx->r7 = (gpr)rs64::ls::entry_from_wire(start, s.mod_base);
    }
}

// The partner left while both were on mission or craft select: the screen's status line says so for kLeftNoticeMs, then B every half second backs out to the main menu
// (mission select's B ends there, the hangar's goes back to mission select first). It stops kLeftExitMs after the partner left.
constexpr int64_t kLeftNoticeMs = 1500;
constexpr int64_t kLeftExitMs = 8000;

static bool partner_left_exit(uint8_t* rdram, recomp_context* ctx, uint32_t pressed, bool has_slot, uint32_t font, uint32_t slot, int y, std::string* shown)
{

    Ghost& s = g();

    if (s.partner_left_ms < 0)
    {
        return false;
    }

    const int64_t age = (int64_t)now_ms32() - s.partner_left_ms;

    if (age > kLeftExitMs) {
        s.partner_left_ms = -1;
        return false;
    }

    // A partner who left while the screen was loading leaves no slot to write the notice into; writing there crashes. The screen still backs out.
    if (has_slot) {
        show_status(rdram, ctx, font, slot, y, s.partner_left_text, shown);
    }

    uint32_t p = 0;

    if (age > kLeftNoticeMs && --s.release_cool <= 0) {
        p = 0x4000u;
        s.release_cool = 15;
    }

    ww(rdram, pressed, p);
    return true;
}

// The level select's font 2 gets a third slot for the status line (fontAlloc at 0x800AF0D0, a2 = slot count).
extern "C" void rs64_lobby_mission_select_fonts(recomp_context* ctx) {

    // ROGUESQ_MP_TEST_LEAVE_WAIT=1: the first time here, the client holds until the host's leave arrives (up to 5 s), so it lands while the screen loads.
    static const bool test_leave_wait = recomp::dbg::env_on("ROGUESQ_MP_TEST_LEAVE_WAIT");
    static bool s_leave_waited = false;

    if (test_leave_wait && !s_leave_waited && g().player == 1) {
        s_leave_waited = true;
        const uint32_t t0 = now_ms32();

        fprintf(stderr, "[lobby] test: waiting for the host to leave\n");

        while (mp_menus() && now_ms32() - t0 < 5000u)
        {
            drain();
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }

        fprintf(stderr, "[lobby] test: leave wait over, %s\n", mp_menus() ? "host still here" : "host left");
    }

    s_ms_slot = mp_menus();

    if (s_ms_slot)
    {
        ctx->r6 = 3;

        // The new slot starts empty: whatever was shown last time must be written again.
        s_ms_shown.clear();
    }
}

// Mission select tick, after its pad poll (0x800AF3EC): the client waits for the host's pick (its A/Start taken), then walks the cursor there and confirms with injected presses (pressed word 0x8013A960 + 4 * port; state: cursor 0x800CDAC1, screen state 0x800CDAC4, unlocked mask 0x800CDAD0).
extern "C" void rs64_lobby_mission_select_tick(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();
    std::string& shown = s_ms_shown;

    // The menu tree's tick does not run on this screen: drain the link here so the host's pick arrives.
    if (s.started) {
        drain();
    }

    if (partner_left_exit(rdram, ctx, 0x8013A960u + 4u * rb(rdram, 0x800CDAC8u), s_ms_slot, 2, 2, -0x7C, &shown))
    {
        return;
    }

    if (!mp_menus()) {
        shown.clear();
        return;
    }

    const int cursor = rb(rdram, 0x800CDAC1u);
    const int state = rb(rdram, 0x800CDAC4u);
    const uint32_t pressed = 0x8013A960u + 4u * rb(rdram, 0x800CDAC8u);
    const uint32_t own = rw(rdram, pressed);

    // Host: its cursor and screen state go out on change, so the client's screen moves with it (a B back-out also sets state 4: reported as browsing, result 0x800CDACC).
    if (s.player == 0)
    {
        // The client ended the briefing (state 3): A here confirms it for both (the client follows this screen out).
        if (s.brief_done_ms >= 0) {
            if (state == 3) {
                ww(rdram, pressed, own | 0x8000u);

                fprintf(stderr, "[lobby] the other player ended the briefing\n");
                s.brief_done_ms = -1;
            } else if (now_ms32() - (uint32_t)s.brief_done_ms > 2000u) {
                s.brief_done_ms = -1;
            }
        }

        // The screen's first frame, ahead of its first BROWSE: its init has filled in the pilot's highest mission by now.
        if (s.sent_browse < 0) {
            const uint8_t highest = rb(rdram, kHighestMission);
            const uint8_t ships = own_ships(rdram);

            const uint32_t upgrades = rw(rdram, kUnlocks) & rs64::net::kUpgradeMask;

            s.link.send(rs64::net::encode_progress(highest, ships, upgrades), true);

            fprintf(stderr, "[lobby] progress sent: highest mission %u, ships %u, upgrades %05X\n", highest, ships, upgrades);
        }

        const int reported = rs64::ls::browse_report(state, rw(rdram, 0x800CDACCu));
        const int now = (cursor << 8) | reported;

        if (now != s.sent_browse)
        {
            s.sent_browse = now;
            s.link.send(rs64::net::encode_browse((uint8_t)(s.round + 1), rs64::ls::entry_to_wire(cursor, s.mod_base), (uint8_t)reported), true);
        }

        return;
    }

    // Client: A or START during the briefing asks the host to end it (once per briefing).
    if (state != 3) {
        s.brief_sent = false;
    } else if (!s.brief_sent && (own & 0x9000u)) {
        s.brief_sent = true;
        s.link.send(rs64::net::encode_briefing_done(), true);

        fprintf(stderr, "[lobby] briefing ended here; telling the host\n");
    }

    // The client's B always leaves (back to the main menu, which ends the session), so a host that stopped answering cannot hold it here.
    if (own & 0x4000u) {
        s.leaving = true;
    }

    if (s.leaving)
    {
        ww(rdram, pressed, own & 0x4000u);
        return;
    }

    if (s.host_pick < 0 && s.host_cursor < 0) {
        ww(rdram, pressed, own & ~0x9000u);
        show_status(rdram, ctx, 2, 2, -0x7C, "WAITING FOR HOST", &shown);
        return;
    }

    show_status(rdram, ctx, 2, 2, -0x7C, "HOST IS CHOOSING", &shown);

    // Mirror the host: its cursor and briefing while it browses, its pick once made. The client's own presses are replaced.
    // The host confirmed when its screen starts exiting (BROWSE state 4); its PICK only follows after its exit fade.
    const bool picked = s.host_pick >= 0 || s.host_state == 4;
    const int target = rs64::ls::entry_from_wire(s.host_pick >= 0 ? s.host_pick : s.host_cursor, s.mod_base);
    ww(rdram, 0x800CDAD0u, rw(rdram, 0x800CDAD0u) | ((1u << (target + 1)) - 1u));
    uint32_t edge = 0;

    if (--s.follow_cool <= 0)
    {
        const int step = rs64::ls::follow_step(cursor, state, target, s.host_state, picked);
        edge = step == rs64::ls::kFollowLeft ? 0x0200u : step == rs64::ls::kFollowRight ? 0x0100u : step == rs64::ls::kFollowConfirm ? 0x8000u : step == rs64::ls::kFollowBack ? 0x4000u : 0u;

        if (edge) {
            s.follow_cool = 8;
        }
    }

    ww(rdram, pressed, edge);
}

// initMission right after choosePlayerCraftAssets (0x800FA5BC, still the load phase): the other player's craft as the puppet. Its wingman mesh is loaded the way the level's
// wingman loader does it (isHobObjectLoaded 0x80056DA4; else sprintf "pl_crafts/%s" @0x8003BB5C, load_hmt_and_hob 0x8005645C(path, 0, 1, 0), loadCraftShadowTextures 0x8006B710).
static int s_puppet_model = -1;
static std::string s_puppet_ship;

// Loads the model name from path (the asset name; pl_crafts/<name> when path is null) unless the level has it. False: already loaded, or no room for the strings.
static bool load_model(uint8_t* rdram, recomp_context* ctx, const char* name, const char* path)
{

    static uint32_t buf = 0;

    if (!buf) {
        buf = rs64::mp::alloc(rdram, 64);
    }

    if (!buf)
    {
        return false;
    }

    auto put = [rdram](uint32_t a, const char* str) {
        for (size_t i = 0; i <= strlen(str); ++i) {
            rdram[((a - 0x80000000u) + (uint32_t)i) ^ 3] = (uint8_t)str[i];
        }
    };

    put(buf, name);

    if (rs64::mp::call(rdram, ctx, 0x80056DA4u, {buf}).v0 != 0)
    {
        return false;
    }

    if (path) {
        put(buf + 16u, path);
    } else {
        rs64::mp::call(rdram, ctx, 0x80033CC4u, {buf + 16u, 0x8003BB5Cu, buf});
    }

    rs64::mp::call(rdram, ctx, 0x8005645Cu, {buf + 16u, 0u, 1u, 0u});
    return true;
}

extern "C" void rs64_ghost_craft_assets(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();
    s_puppet_model = -1;

    // The AT-ST level: the other player is an NPC AT-ST (coop_imposter.cpp); its model, in case a walker level's package lacks it.
    if (rs64_coop_imposter() && rb(rdram, 0x80130B40u) == rs64::ls::kAtStLevel)
    {
        if (load_model(rdram, ctx, "atst", "imp_stuff/atst"))
        {
            fprintf(stderr, "[coop] loaded atst for the other player's walker\n");
        }

        return;
    }

    if (!s.in_session)
    {
        return;
    }

    rs64_ghost_tow_load(rdram, ctx);
    const int m = rs64::ls::puppet_model(s.remote_craft);

    if (m < 0)
    {
        fprintf(stderr, "[coop] other player's craft %d has no wingman model; puppet uses the level's\n", s.remote_craft);
    }
    else if (load_model(rdram, ctx, rs64::ls::wingman_model_name(m), nullptr))
    {
        static const uint32_t kShadow[8] = {2, 3, 0, 1, 4, 5, 7, 6};
        rs64::mp::call(rdram, ctx, 0x8006B710u, {kShadow[m]});

        fprintf(stderr, "[coop] loaded %s for the other player's craft %d\n", rs64::ls::wingman_model_name(m), s.remote_craft);
    }

    s_puppet_model = m;
    s_puppet_ship.clear();

    // Their new hangar ship, when a mod here installs it too; else the puppet is its craft's wingman.
    if (!s.remote_ship.empty() && rs64_ghost_ships() && rs64_ghost_ships()->has(s.remote_ship.c_str()))
    {
        const std::string path = "pl_crafts/" + s.remote_ship;

        load_model(rdram, ctx, s.remote_ship.c_str(), path.c_str());
        s_puppet_ship = s.remote_ship;

        fprintf(stderr, "[coop] loaded %s for the other player's ship\n", path.c_str());
    }
}

// The other player's ship id the puppet draws, "" for its wingman model.
extern "C" const char* rs64_ghost_puppet_ship(void) {
    return s_puppet_ship.c_str();
}

// The base's ships service (include/rs64/ships.h), null on an older host.
extern "C" const rs64_ships* rs64_ghost_ships(void)
{

    static const auto* svc = (const rs64_ships*)rs64::mp::service(RS64_SHIPS_SERVICE);

    return svc;
}

// The ships service when it has the special position and puppet posing (version 3), else null.
extern "C" const rs64_ships* rs64_ghost_ships_v3(void)
{

    const rs64_ships* svc = rs64_ghost_ships();

    return svc && svc->version >= 3 && svc->size >= offsetof(rs64_ships, pose_puppet) + sizeof(svc->pose_puppet) ? svc : nullptr;
}

// The puppet's wingman model for this mission (-1: use the level's).
extern "C" int rs64_ghost_puppet_model(void) {
    return g().in_session ? s_puppet_model : -1;
}

// Craft select init: font 2 gets a fourth slot for the status line (fontAlloc at 0x800AAC44, a2 = slot count), and this player has not picked yet.
extern "C" void rs64_lobby_craft_select_init(recomp_context* ctx) {

    s_cs_slot = false;

    Ghost& s = g();

    if (s.rdram) {
        rs64_lobby_return_progress(s.rdram);
    }

    if (!mp_menus())
    {
        return;
    }

    ctx->r6 = 4;
    s_cs_slot = true;

    // The skip phase restarts from the round, so sides that entered craft select a different number of times agree again (4 phases a round).
    s.skip_tag = (uint16_t)(s.round << 10);
    s.crawl_over = false;
    s.craft.begin(s.round);
    s.release_cool = 0;
    s.in_hangar = true;
    s.left_sent = false;
    s.follow_out = false;
    s_cs_shown.clear();

    // The game never clears a back-out from the last visit, which would tell the partner this side left again.
    if (s.rdram) {
        ww(s.rdram, kHangarResult, 0);
    }
}

// Craft select frame, after its pad poll (0x800AADD8): A/Start records the craft (bay 0x800CD6E4 -> table 0x800CC3F8) and sends READY instead of confirming; while waiting only B passes. Leaving (hangar result 0x800CD6D4 = 0xFFFFFE) sends READY 0xFF and the other player follows back.
// Once both picked in this round, one A is injected (every half second until the hangar takes it); the hangar idle timer (0x800CD714, confirms on its own) is held at 0 until then.
extern "C" void rs64_lobby_craft_select_tick(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();
    std::string& shown = s_cs_shown;

    if (s.started) {
        drain();
    }

    if (partner_left_exit(rdram, ctx, 0x8013A960u + 4u * rb(rdram, 0x800CD6D0u), s_cs_slot, 2, 3, -0x70, &shown))
    {
        return;
    }

    if (!mp_menus()) {
        shown.clear();
        return;
    }

    const uint32_t pressed = 0x8013A960u + 4u * rb(rdram, 0x800CD6D0u);
    uint32_t p = rw(rdram, pressed);

    // Test: ROGUESQ_MP_TEST_BACK_OUT=1 backs out of the first craft select once the partner picked, so their pick is stale in the next one.
    static const bool s_test_back = recomp::dbg::env_on("ROGUESQ_MP_TEST_BACK_OUT");
    static bool s_backed_out = false;

    if (s_test_back && !s_backed_out) {
        p = s.craft.remote >= 0 && rb(rdram, kHangarState) == rs64::ls::kHangarAtRest ? 0x4000u : 0u;
        s_backed_out = p != 0;
    }

    if (!s.left_sent && rw(rdram, kHangarResult) == 0xFFFFFEu) {
        s.left_sent = true;
        s.craft.back();

        if (!s.follow_out) {
            s.link.send(rs64::net::encode_ready(s.round, 0xFF), true);

            fprintf(stderr, "[lobby] left craft select\n");
        }
    }

    // On the way out a confirm is no pick.
    if (s.left_sent)
    {
        ww(rdram, pressed, p & ~0x9000u);
        return;
    }

    const int hangar = rb(rdram, kHangarState);

    // The partner went back to mission select, or is past this round's mission: follow them there. Read here, not on arrival, since it can arrive while this side still loads.
    if (!s.follow_out && !rs64::ls::hangar_took(hangar) && (s.craft.left() || (s.player == 1 && rs64::ls::round_newer(s.host_round, s.round))))
    {
        s.follow_out = true;
        s.release_cool = 0;

        fprintf(stderr, "[lobby] following the partner out of craft select\n");
    }

    if (s.follow_out) {
        p = 0;

        if (--s.release_cool <= 0) {
            p = 0x4000u;
            s.release_cool = 30;
        }

        show_status(rdram, ctx, 2, 3, -0x70, "", &shown);
        ww(rdram, pressed, p);
        return;
    }

    if (!s.craft.released()) {
        ww(rdram, 0x800CD714u, 0);
    }

    // updateHangarBayScene takes A/Start only with the bay at rest (0x800CD6CC) and the craft's bit in the allowed mask (0x800CD6D8, or the ships service's take_off_mask, where a ship's template counts as unlocked); the craft is read by bay (0x800CD6E4), through the ships service where it offers bay_craft (its table moves to host RAM with the new hangar ships), else from 0x800CC3F8. A denied press passes through to its deny sound.
    const rs64_ships* ships = rs64_ghost_ships();
    const uint32_t bay = rb(rdram, 0x800CD6E4u);
    const int here = ships && ships->version >= 2 && ships->size >= offsetof(rs64_ships, bay_craft) + sizeof(ships->bay_craft) ? ships->bay_craft((int)bay) : (int)rb(rdram, 0x800CC3F8u + bay);
    const bool has_mask = ships && ships->version >= 4 && ships->size >= offsetof(rs64_ships, take_off_mask) + sizeof(ships->take_off_mask);
    const uint32_t allowed = has_mask ? ships->take_off_mask((int)bay) : rw(rdram, 0x800CD6D8u);
    const bool pickable = hangar != rs64::ls::kHangarTurning && rb(rdram, 0x800CD6CCu) == 0 && here >= 0 && ((allowed >> ((uint32_t)here & 31u)) & 1u) != 0;

    if (s.craft.local < 0 && (p & 0x9000u) && pickable) {
        const int c = here;
        s.craft.pick(c);
        s.link.send(rs64::net::encode_ready(s.round, (uint8_t)c), true);
        s.link.send(rs64::net::encode_ship(rs64_ghost_ships() ? rs64_ghost_ships()->shown() : ""), true);

        fprintf(stderr, "[lobby] picked craft %d, waiting for partner\n", c);
        p &= ~0x9000u;
    } else if (s.craft.local < 0 && !pickable && hangar != rs64::ls::kHangarAtRest) {
        // The hangar queues a confirm made while it turns, which would launch without the partner.
        p &= ~0x9000u;
    } else if (s.craft.local >= 0 && !s.craft.released()) {
        p &= 0x4000u;
    }

    // Released: the player's own presses pass (A or START skips the launch that follows); the A pulse confirms the pick the barrier held back, and stops once the hangar took it, or it would skip the launch too.
    if (s.craft.released()) {
        if (!rs64::ls::hangar_took(hangar) && --s.release_cool <= 0) {
            p |= 0x8000u;
            s.release_cool = 30;
        }

        show_status(rdram, ctx, 2, 3, -0x70, "", &shown);
    } else if (s.craft.local >= 0) {
        p &= ~0x9000u;
        show_status(rdram, ctx, 2, 3, -0x70, "WAITING ON PARTNER", &shown);
    } else if (s.craft.remote >= 0) {
        show_status(rdram, ctx, 2, 3, -0x70, "PARTNER IS READY", &shown);
    } else {
        show_status(rdram, ctx, 2, 3, -0x70, "", &shown);
    }

    ww(rdram, pressed, p);
    rs64::mp::set_flag("craft_picked", s.craft.local >= 0 ? 1 : 0);
}

// The debrief's continue check (v0 = pressed): A/START records this player's continue and is held back until the partner's CONTINUE arrives, then goes through on both sides, so the restart or next screen starts together.
extern "C" void rs64_lobby_debrief_pad(uint8_t* rdram, recomp_context* ctx)
{

    (void)rdram;
    Ghost& s = g();

    if (!s.started || !s.lobby.ready() || s.peer_left || s.missions == 0)
    {
        return;
    }

    drain();

    // Nobody to wait for: the client never reached this mission, or the host is already back on mission select.
    if (s.player == 0 ? !s.peer_arrived : rs64::ls::round_newer(s.host_round, s.round))
    {
        return;
    }

    uint32_t p = (uint32_t)ctx->r2;

    // Test: ROGUESQ_MP_TEST_CONTINUE=<polls> presses continue that many polls into each debrief.
    static const long s_test_continue = recomp::dbg::env_int("ROGUESQ_MP_TEST_CONTINUE", -1);
    static int s_polls = 0;
    static int s_polls_mission = -1;

    if (s_polls_mission != s.missions) {
        s_polls_mission = s.missions;
        s_polls = 0;
    }

    if (s_test_continue >= 0 && ++s_polls == s_test_continue) {
        p |= 0x8000u;
    }

    if (s.debrief.local < 0 && (p & 0x9000u)) {
        s.debrief.pick(0);
        s.link.send(rs64::net::encode_continue(), true);

        fprintf(stderr, "[lobby] pressed continue, waiting for partner\n");
    }

    ctx->r2 = (gpr)(s.debrief.released() ? (p | 0x8000u) : (p & ~0x9000u));
}

// mainGameLoop starting the front end (a1 = overlay state, a2 = the menu it opens): after a game over (result 0x80130B14 = 3) it opens the main menu and ELITE ROGUES, and after
// the AT-ST level (0x14, no debrief) SELECT GAME; both would end the session, so it goes back to mission select instead.
extern "C" void rs64_lobby_front_end(uint8_t* rdram, recomp_context* ctx)
{

    const Ghost& s = g();
    const bool walker = s.session_level == 0x14;

    if (!s.started || !s.lobby.ready() || s.peer_left || s.missions == 0 || (rb(rdram, 0x80130B14u) != 3 && !walker))
    {
        return;
    }

    fprintf(stderr, "[lobby] %s: back to mission select (was state %u menu %u)\n", walker ? "walker level over" : "game over", (uint32_t)ctx->r5, (uint32_t)ctx->r6);

    ctx->r5 = 1;
    ctx->r6 = 0;
}

// Mission select's level write (0x800C5ED8, s0 = the confirmed level): the host announces it, the client takes the host's.
extern "C" void rs64_lobby_mission_confirmed(uint8_t* rdram, recomp_context* ctx)
{

    Ghost& s = g();

    if (!mp_menus())
    {
        return;
    }

    const uint32_t level = (uint32_t)ctx->r16 & 0xFFu;

    if (s.player == 0)
    {
        ++s.round;
        s.link.send(rs64::net::encode_pick(s.round, rs64::ls::entry_to_wire((int)level, s.mod_base)), true);

        fprintf(stderr, "[lobby] host picked level %u (sent)\n", level);

        // Level 0x10 forces the T-16 and skips craft select, so no READY comes.
        if (level == 0x10 && (int)level < s.mod_base) {
            s.remote_craft = 7;
        }

        return;
    }

    const int level_here = rs64::ls::entry_from_wire(s.host_pick >= 0 ? s.host_pick : (s.host_state == 4 ? s.host_cursor : -1), s.mod_base);

    if (level_here >= 0)
    {
        fprintf(stderr, "[lobby] following the host to level %d\n", level_here);
        ctx->r16 = (gpr)level_here;
        s.round = s.host_round;
        lend_progress(rdram);
        s.host_pick = -1;
        s.host_cursor = -1;
        s.host_state = 0;
    }
}

// Front-end loop, after the pad poll: while the address is being edited it takes the pad (pressed word 0x8013A960; held from the raw pad 0x80130B88: u16 buttons, s8 stick x, s8 stick y) and clears the pressed word so the menu does not move or confirm.
template <class Editor>
static void edit_input(uint8_t* rdram, Editor& editor);

extern "C" void rs64_lobby_input(uint8_t* rdram)
{

    g().rdram = rdram;

    // A failed direct join backs out of JOIN GAME with a B press once its reason has been up for kFailBackMs.
    if (s_on_games && s_direct_join && g().lobby.state() == rs64::net::LobbyState::Failed)
    {
        const uint32_t now = now_ms32();

        if (!s_back_armed)
        {
            s_back_armed = true;
            s_back_at_ms = now + kFailBackMs;
        } else if ((int32_t)(now - s_back_at_ms) >= 0) {
            s_direct_join = false;
            s_back_armed = false;
            ww(rdram, 0x8013A960u, rw(rdram, 0x8013A960u) | 0x4000u);

            fprintf(stderr, "[lobby] join failed: back to MULTIPLAYER\n");
        }
    }

    // The row being edited takes the pad; with none, the address editor's frame still runs (it turns the keyboard off).
    const bool any = each_editor([&](auto& e) {
        if (e.editing || e.typing) {
            edit_input(rdram, e);
            return true;
        }

        return false;
    });

    if (!any) {
        edit_input(rdram, g().editor);
    }
}

// One front-end frame for whichever row is being edited (the address, or a relay's join code).
template <class Editor>
static void edit_input(uint8_t* rdram, Editor& editor)
{

    Ghost& s = g();

    // The keyboard (on-screen on a phone) is up exactly while the address is being typed.
    if (editor.typing && !s.text_on)
    {
        rs64::mp::text_input(true);
        s.text_on = true;
        s.kb_shown = false;
    } else if (!editor.typing && s.text_on) {
        rs64::mp::text_input(false);
        s.text_on = false;

        // Return is also bound to A: its press must not reach the menu (it would reopen the editor).
        s.swallow_frames = 15;
    }

    if (s.swallow_frames > 0) {
        --s.swallow_frames;
        ww(rdram, 0x8013A960u, rw(rdram, 0x8013A960u) & ~0x9000u);
    }

    // A phone keyboard hidden by the system (back, its own hide key) ends typing.
    if (editor.typing) {
        const int kb = rs64::mp::screen_keyboard_shown();

        if (kb == 1)
        {
            s.kb_shown = true;
        } else if (kb == 0 && s.kb_shown) {
            editor.end_typing();

            fprintf(stderr, "[lobby] keyboard hidden: %s\n", editor.label().c_str());
        }
    }

    if (!editor.editing)
    {
        return;
    }

    // While typing, presses that come from held keyboard keys (Backspace and Space are bound to B) are the typing, not the pad.
    if (editor.typing && rs64::mp::any_key_held()) {
        ww(rdram, 0x8013A960u, 0);
        return;
    }

    const uint32_t p = rw(rdram, 0x8013A960u);
    const uint16_t btn = rs64::mips::rh(rdram, 0x80130B88u);
    const int8_t sy = (int8_t)rb(rdram, 0x80130B8Bu);
    uint32_t pressed = 0;
    pressed |= (p & 0x00200800u) ? rs64::net::kPadUp : 0u;
    pressed |= (p & 0x00100400u) ? rs64::net::kPadDown : 0u;
    pressed |= (p & 0x00800200u) ? rs64::net::kPadLeft : 0u;
    pressed |= (p & 0x00400100u) ? rs64::net::kPadRight : 0u;
    pressed |= (p & 0x8000u) ? rs64::net::kPadA : 0u;
    pressed |= (p & 0x4000u) ? rs64::net::kPadB : 0u;
    uint32_t held = 0;
    held |= ((btn & 0x0800u) || sy > 40) ? rs64::net::kPadUp : 0u;
    held |= ((btn & 0x0400u) || sy < -40) ? rs64::net::kPadDown : 0u;

    if (editor.input(pressed, held)) {
        ww(rdram, 0x8013A960u, 0);
    }

    if (!editor.editing)
    {
        fprintf(stderr, "[lobby] address edit off: %s\n", editor.label().c_str());
    }
}

extern "C" const char* rs64_lobby_address_label(void) {

    Ghost& s = g();
    load_net_config();
    s.address_text = s.editor.label();
    return s.address_text.c_str();
}

// Each source keeps its own buffer: the returned pointer stays valid until that source is read again.
static const char* mp_text(std::string& buf, const std::string& v) {

    buf = v;
    return buf.c_str();
}

extern "C" void rs64_ghost_register_host(void)
{

    using rs64::mp::add_text_source;
    add_text_source("mp_host_label", [](void*) -> const char* {
        static std::string b;
        return mp_text(b, rs64_lobby_hosting() ? "STOP HOSTING" : "HOST GAME");
    }, nullptr);

    // Polling this row is what initializes the relay transport: it is read only while the MULTIPLAYER page is up.
    add_text_source("mp_address", [](void*) -> const char* {
        static std::string b;
        Ghost& s = g();

        // Keeps the transports checked while the page is up (relay_ready starts a relay server's background check).
        relay_ready();

        // A host asked for a password mid-edit: close the address editor, so input never goes to a hidden one.
        if (s.pin_mode && (s.editor.editing || s.editor.typing)) {
            s.editor.cancel_typing();
        }

        // A host asked for a password: entering six digits joins it again from this page.
        if (s.pin_mode && pin_watch(s.join_pin, s_join_pin_watch, &s.join_pin_set) && !rs64_lobby_hosting())
        {
            rs64_lobby_join();
        }

        if (s.pin_mode)
        {
            return mp_text(b, pin_label(s.join_pin, s.join_pin_set, "NONE"));
        }

        return mp_text(b, std::string(rs64_lobby_address_label()));
    }, nullptr);
    add_text_source("mp_status", [](void*) -> const char* {
        static std::string b;
        return mp_text(b, rs64_lobby_status());
    }, nullptr);

    // The line under the status: while hosting directly this PC's address (over a relay the join code is on the address row); otherwise the relay's status, idle too (STEAM API DLL MISSING). A space keeps it blank (an empty source falls back to the JSON label).
    add_text_source("mp_online", [](void*) -> const char* {
        static std::string b;

        // The session's relay; idle, the one HOST would use, else Steam (its status says why it is not in use).
        const rs64_mp_transport* r = g().relay_session ? g().relay_t : relay_ready();

        if (!r && !g().started) {
            r = relay();
        }

        std::string t;

        if (rs64_lobby_hosting() && !g().relay_session) {
            t = rs64_lobby_host_address();
        }

        if (t.empty() && r && (g().relay_session || !g().started)) {
            const char* st = r->status(r->user);
            t = st ? st : "";
        }

        return mp_text(b, t.empty() ? std::string(" ") : t);
    }, nullptr);

    // HOST SETTINGS page: the advertised name and the password a joiner must send (A on each to edit; an emptied password is none, sync_host_settings).
    g().host_pin.prefix = "PASSWORD ";
    g().join_pin.prefix = "PASSWORD ";
    add_text_source("mp_name_label", [](void*) -> const char* {
        static std::string b;
        return mp_text(b, g().host_name.label(pilot_name()));
    }, nullptr);
    add_text_source("mp_pin_label", [](void*) -> const char* {
        static std::string b;
        return mp_text(b, pin_label(g().host_pin, g().host_pin_set, "NONE"));
    }, nullptr);
    add_text_source("mp_ff_label", [](void*) -> const char* {
        return g().friendly_fire ? "FRIENDLY FIRE ON" : "FRIENDLY FIRE OFF";
    }, nullptr);

    // A change while a player is connected reaches them at once.
    rs64::mp::add_action("mp_ff_toggle", [](void*) {

        Ghost& s = g();

        s.friendly_fire = !s.friendly_fire;
        save_net_config();

        if (s.player == 0 && s.lobby.ready()) {
            s.session_ff = s.friendly_fire;
            s.link.send(rs64::net::encode_rules(s.friendly_fire), true);
        }
    });
    rs64::mp::add_action("mp_name_edit", [](void*) {
        toggle_edit(g().host_name);
    });
    rs64::mp::add_action("mp_pin_edit", [](void*) {
        toggle_edit(g().host_pin);

        // With no password the field starts empty; a set one starts as it is.
        if (!g().host_pin_set) {
            g().host_pin.typed.clear();
        }
    });

    // Game list page: a status line, kListRows game rows (mp_game_0..), the pager line (REFRESH, < REFRESH > with more pages); JOIN GAME opens it while a transport has a list (mp_list).
    add_text_source("mp_list_status", [](void*) -> const char* {
        static std::string b;
        return mp_text(b, list_status_line());
    }, nullptr);
    static const char* const kRowSources[rs64::net::kListRows] = {"mp_game_0", "mp_game_1", "mp_game_2", "mp_game_3", "mp_game_4", "mp_game_5"};
    static const char* const kRowActions[rs64::net::kListRows] = {"mp_pick_0", "mp_pick_1", "mp_pick_2", "mp_pick_3", "mp_pick_4", "mp_pick_5"};
    static std::string s_rows[rs64::net::kListRows];

    for (int i = 0; i < rs64::net::kListRows; ++i)
    {
        add_text_source(kRowSources[i], [](void* u) -> const char* {
            const int row = (int)(intptr_t)u;
            return mp_text(s_rows[row], list_row(row));
        }, (void*)(intptr_t)i);
        rs64::mp::add_action(kRowActions[i], [](void* u) { list_pick((int)(intptr_t)u); }, (void*)(intptr_t)i);
    }

    add_text_source("mp_list_more", [](void*) -> const char* {
        static std::string b;
        // Blank while the password prompt is open: a refresh or page turn would move the game it is for.
        if (s_pin_row >= 0)
        {
            return mp_text(b, " ");
        }

        return mp_text(b, rs64::net::list_pages(list_count()) > 1 ? "< REFRESH >" : "REFRESH");
    }, nullptr);
    rs64::mp::add_action("mp_join_open", [](void*) { join_open(); });
    rs64::mp::add_action("mp_join_leave", [](void*) { join_leave(); });
    rs64::mp::add_action("mp_list_more", [](void*) { list_more(); });
    rs64::mp::add_action("mp_list_prev", [](void*) { list_turn(-1); });
    rs64::mp::add_action("mp_list_next", [](void*) { list_turn(1); });
    rs64::mp::add_input_filter([](int port, uint16_t* buttons, float*, float*, void*) {
        if (port == 0) skip_filter(buttons);
    }, nullptr);

    // MULTIPLAYER page: HOST GAME starts or stops hosting, JOIN GAME opens the JOIN GAME page (mp_join_open), the address row toggles its editor; mp_ready ends the pilot-first page.
    rs64::mp::add_action("mp_host", [](void*) {
        if (rs64_lobby_hosting()) {
            lobby_stop(false);
        } else {
            rs64_lobby_host();
        }
    });
    rs64::mp::add_action("mp_edit", [](void*) { rs64_lobby_edit_toggle(); });
    rs64::mp::add_action("mp_leave", [](void*) { rs64_lobby_leave(); });
    rs64::mp::add_condition("mp_ready", [](void*) -> int { return rs64_lobby_ready() != 0; });

    // While the address is typed, typed text and Backspace/Enter go to its editor, not the game.
    rs64::mp::add_key_handler([](const char* utf8, int key, void*) -> int {
        if (!rs64_lobby_typing())
        {
            return 0;
        }

        if (utf8) {
            rs64_lobby_type_text(utf8);
        } else if (key == 3) {
            copy_typed();
        } else {
            rs64_lobby_type_key(key);
        }

        return 1;
    });
    publish_modes();
}
