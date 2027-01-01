// Shared state and helpers of the ghost co-op session, split across ghost.cpp (session), ghost_lobby.cpp (front-end lobby) and ghost_hud.cpp (HUD and radar).
#pragma once
#include "core/mp_core.h"
#include "net/net_core.h"
#include "net/net_link.h"
#include "util/rdram_words.h"
#include "mp_host.h"
#include "rs64/recorder.h"
#include "rs64/ships.h"
#include <cstdint>
#include <cstdio>
#include <map>
#include <string>
#include <utility>
#include <vector>

extern "C" {
uint32_t rs64_coop_imposter(void);
void rs64_imposter_reset(uint8_t* rdram);
uint32_t rs64_ghost_mode(void);
uint32_t rs64_ghost_active(void);
void rs64_ghost_quit(void);
uint32_t rs64_ghost_fixed_dt(void);
void rs64_ghost_step_clock(void);
bool rs64_ghost_tick(void);
uint32_t rs64_ghost_is_client(void);

// Registers the multiplayer text sources, actions, the key handler and the cutscene-skip input filter with the host registry.
void rs64_ghost_register_host(void);
const struct rs64_mp_channel* rs64_ghost_channel(void);
uint32_t rs64_lobby_menu_session(void);
void rs64_lobby_host(void);
void rs64_lobby_join(void);
void rs64_lobby_leave(void);
void rs64_lobby_cancel(void);
void rs64_lobby_tick(void);
const char* rs64_lobby_status(void);
const char* rs64_lobby_host_address(void);

// The host page ONLINE row: the router mapping state or the internet address to give a remote player.
const char* rs64_lobby_address_label(void);

// Lobby address keyboard entry, driven from the SDL event loop.
int rs64_lobby_typing(void);
void rs64_lobby_type_text(const char* utf8);
void rs64_lobby_type_key(int key);
int rs64_lobby_state(void);
uint32_t rs64_lobby_hosting(void);
void rs64_lobby_edit_toggle(void);
void rs64_lobby_edit_off(void);
int rs64_ghost_puppet_model(void);
const char* rs64_ghost_puppet_ship(void);
const rs64_ships* rs64_ghost_ships(void);
const rs64_ships* rs64_ghost_ships_v3(void);
int rs64_ghost_remote_foil(void);
void rs64_ghost_remote_walker(float head[2], uint8_t shots[2], float* walk);
void rs64_ghost_atst_fire(uint8_t*, recomp_context*);
uint32_t rs64_lobby_ready(void);
void rs64_lobby_input(uint8_t* rdram);
int rs64_ghost_puppet(const float seed[9], float dt, float out[12]);
void rs64_ghost_mission_end(uint8_t* rdram);
uint32_t rs64_ghost_block_result(void);
void rs64_ghost_speech_clip(uint8_t*, recomp_context*);
uint32_t rs64_ghost_take_start_offset(void);
uint32_t rs64_ghost_want_puppet(float out_pos[3]);
void rs64_ghost_puppet_spawned(void);
void rs64_imposter_despawn(uint8_t* rdram, recomp_context* ctx);
bool rs64_imposter_kill(uint8_t* rdram, recomp_context* ctx);
uint32_t rs64_imposter_npc(void);
uint32_t rs64_imposter_slot(void);
void rs64_ghost_tow_draw(uint8_t* rdram, recomp_context* ctx);
void rs64_ghost_tow_load(uint8_t* rdram, recomp_context* ctx);
void rs64_ghost_tow_release(uint8_t* rdram, recomp_context* ctx);
void rs64_ghost_mission_init(uint8_t*, recomp_context*);
void rs64_ghost_frame(uint8_t*, recomp_context*);
void rs64_ghost_spectate_camera(uint8_t*, recomp_context*);
void rs64_ghost_solo_frame(uint8_t*, recomp_context*);
void rs64_ghost_npc_hit(uint8_t*, recomp_context*);
void rs64_ghost_powerup_touch(uint8_t*, recomp_context*);
void rs64_ghost_powerup_collect(uint8_t*, recomp_context*);
uint32_t rs64_ghost_gate_response(uint32_t, uint32_t);
void rs64_imposter_frame(uint8_t*, recomp_context*);
void rs64_imposter_release(uint8_t*, recomp_context*);
uint32_t rs64_ghost_block_transition(uint8_t*, uint32_t);
uint32_t rs64_ghost_unfreeze(uint8_t*);
uint32_t rs64_ghost_objective_event(uint8_t*, recomp_context*);
uint32_t rs64_ghost_trigger_effect(uint8_t*, recomp_context*);
void rs64_ghost_walker_tripped(uint8_t*, recomp_context*);
void rs64_imposter_tick(uint8_t*, recomp_context*);
bool rs64_imposter_atst_tick(uint8_t*, recomp_context*);
void rs64_imposter_activation(uint8_t*, recomp_context*, uint32_t);
void rs64_imposter_stream(uint8_t*, recomp_context*);
void rs64_lobby_mission_select_init(uint8_t*, recomp_context*);
void rs64_lobby_mission_confirmed(uint8_t*, recomp_context*);
void rs64_lobby_mission_select_fonts(recomp_context*);
void rs64_lobby_mission_select_tick(uint8_t*, recomp_context*);
void rs64_lobby_craft_select_init(recomp_context*);
void rs64_lobby_craft_select_tick(uint8_t*, recomp_context*);
void rs64_lobby_return_progress(uint8_t*);
void rs64_ghost_return_upgrades(uint8_t*);
void rs64_lobby_debrief_pad(uint8_t*, recomp_context*);
void rs64_lobby_front_end(uint8_t*, recomp_context*);
void rs64_ghost_craft_assets(uint8_t*, recomp_context*);
void rs64_ghost_hud_draw(uint8_t*, recomp_context*);
void rs64_ghost_release_clock(void);
void rs64_ghost_hud_reset();
void rs64_ghost_radar(uint8_t*, recomp_context*);
}

namespace rs64::ghost {

using namespace rs64::ls;

// gGameSettings+0xC: the pilot's upgrades and ship unlocks, saved to it when a mission is won.
constexpr uint32_t kSettingsWord = 0x80130B4Cu;

struct Ghost {
    rs64::net::Link link;

    // The front-end lobby (or ROGUESQ_MP at the first mission) owns the link; a session runs only once both sides said a matching HELLO.
    rs64::net::Lobby lobby;
    bool was_connected = false;
    uint32_t seen_connects = 0;
    bool was_ready = false;

    // A failed lobby stops its link at this time (ms, -1 none).
    int64_t stop_at_ms = -1;

    // The other player's craft (LAUNCH on the client, READY from craft select on both), -1 unknown.
    int remote_craft = -1;

    // The new hangar ship that craft is (SHIP after READY), "" for the stock craft.
    std::string remote_ship;

    // Client: the host's latest mission pick not yet followed (-1 none). follow_cool spaces the injected presses; status_buf is the RDRAM string for the mission-select status line.
    int host_pick = -1;

    // Client: the host's mission-select cursor and screen state (BROWSE), -1 before the first. Host: what it last sent.
    int host_cursor = -1;
    int host_state = 0;

    // The mission round (CraftBarrier): the host's picks so far, or the last one a client followed. host_round is the one host_pick and host_cursor belong to.
    uint8_t round = 0;
    uint8_t host_round = 0;

    // Client: the host's progress (PROGRESS), and what of it is in this pilot's settings while the hangar loads (lend_progress): the ship bits added, and the highest mission to put back (-1 none).
    uint8_t host_highest = 0;
    uint8_t host_ships = 0;
    uint32_t host_upgrades = 0;
    rs64::ls::LentUpgrades upgrades_lent;
    uint32_t lent_ships = 0;
    int own_highest = -1;

    // This side's first mod level entry on SELECT LEVEL; host_pick and host_cursor hold the host's link values (entry_to_wire).
    int mod_base = 0xFF;
    int sent_browse = -1;

    // Craft select: nobody leaves until both picked. release_cool spaces the injected confirm until the hangar takes it.
    rs64::ls::CraftBarrier craft;
    int release_cool = 0;

    // Debrief: nobody continues (restart, next screen) until both pressed continue (CONTINUE); reset at mission init.
    rs64::ls::CraftBarrier debrief;

    // In craft select this round; this side left it (told the peer); the peer left, so this side follows them out.
    bool in_hangar = false;
    bool left_sent = false;
    bool follow_out = false;

    // The lives byte last frame (-1 at mission start), to show the counter when the other player's death takes one.
    int lives_seen = -1;

    // Upgrades: the word's upgrade bits on the mission's first frame (-1 before it), bits already shared either way, and received bits waiting for that baseline.
    int64_t upgrades_base = -1;
    uint32_t upgrades_shared = 0;
    uint32_t upgrades_in = 0;

    // Power-ups: DAT records the other player collected (collected here on their next tick), and the DAT indices collected here (sent again to a peer entering late).
    std::vector<uint32_t> pickups_forced;
    std::vector<uint16_t> pickups_mine;
    bool test_pickup_done = false;
    bool test_drop_done = false;

    // The other player's pilot name from their HELLO (label over their ship).
    std::string remote_name;

    // The other player's S-foils from their STATE, 0 closed .. 250 open.
    int remote_foil = 250;

    // Walkers: the other player's head turn and pitch, per-gun shot counts and walk cycle position from their STATE, and this player's own shot counts.
    float remote_head[2] = {};
    uint8_t remote_shots[2] = {};
    float remote_walk = 0.0f;
    uint8_t shots[2] = {};
    int follow_cool = 0;

    // Client: B pressed on mission select, so it stops following the host and its own B takes it out to the main menu.
    bool leaving = false;
    uint32_t status_buf = 0;

    // A handshake completed (menus or ROGUESQ_MP): ghost mode stays on for later missions. from_menu: the menus started it, so ghost mode is on without ROGUESQ_MP.
    bool lobby_session = false;
    bool from_menu = false;
    std::string status_text;
    std::string host_address;
    std::string lan_address;
    std::string address_text;
    rs64::net::AddressEditor editor;

    // While hosting the row holds the host address; join_entry is the join address it replaced (restored on stop). last_host: roguesq_net.json's.
    bool row_hosting = false;
    std::string join_entry;
    std::string last_host;
    uint16_t host_port = 0;

    // With a relay transport (mp.transport service) the address row holds a join code instead; relay_session: this lobby runs over it.
    rs64::net::CodeEditor code;
    bool relay_session = false;

    // The relay this session runs over (Steam's service or the relay server); relay_server: roguesq_net.json's "host[:port]" of an rs64_relay, used while the address row holds it (ROGUESQ_MP_RELAY overrides).
    const rs64_mp_transport* relay_t = nullptr;
    std::string relay_server;

    // HOST SETTINGS (roguesq_net.json host_name / host_password): the advertised name (empty: the pilot's) and the password a joiner must send (host_pin_set false: none).
    rs64::net::NameEditor host_name;
    rs64::net::CodeEditor host_pin;
    bool host_pin_set = false;

    // HOST SETTINGS' friendly fire (roguesq_net.json friendly_fire); session_ff: the rule this session plays by (a client's comes from the host's RULES); ff_damage: the other player's hits not applied yet.
    bool friendly_fire = false;
    bool session_ff = false;
    uint32_t ff_damage = 0;

    // The password this player sends when joining (join_pin_set false: none); pin_mode: a host refused it, so the MULTIPLAYER page's address row edits it until the next JOIN.
    rs64::net::CodeEditor join_pin;
    bool join_pin_set = false;
    bool pin_mode = false;

    // SDL text input is on (the address is being typed); the phone keyboard was seen up; frames left to drop the A/START presses after typing ends.
    bool text_on = false;
    bool kb_shown = false;
    int swallow_frames = 0;
    rs64::ls::SkipShare skip;

    // Host: when the client asked to end the briefing (ms, -1 none). Client: asked during this briefing.
    int64_t brief_done_ms = -1;
    bool brief_sent = false;
    uint32_t skips_seen = 0;
    uint16_t skip_prev_buttons = 0;
    int crawl_skips_seen = 0;

    // 0 none, 1 hangar launch, 2 cutscene timeline, 3 opening crawl.
    int skip_scene = 0;

    // The current skippable scene as SkipShare counts it (phase << 8 | scenes entered); craft select init and mission init start a phase.
    uint16_t skip_tag = 0;

    // A timeline played since the phase began: the crawl flag still set after it is stale.
    bool crawl_over = false;

    // LAN discovery: the host answers searches while it waits; JOIN searches for kSearchMs before falling back to the typed address.
    rs64::net::DiscoveryResponder responder;

    // Internet hosting: the router's UPnP mapping of the game port while this side hosts.
    rs64::net::PortMapper mapper;
    rs64::net::DiscoveryFinder finder;
    bool searching = false;
    uint32_t search_until_ms = 0;
    uint32_t next_query_ms = 0;
    rs64::net::LinkConfig search_cfg;
    bool started = false;
    bool in_session = false;
    bool peer_left = false;
    uint8_t player = 0;
    uint8_t epoch = 0;
    uint32_t seq = 0;
    int remote_epoch = -1;
    uint32_t last_seq = 0;
    bool remote_in = true;
    bool remote_down = false;

    // The spectated pose this frame wrote, applied again to the craft's scene node once the simulation has run.
    bool spectate_posed = false;
    PuppetState spectate_pose{};

    Vec3 remote_pos{};
    bool start_offset_done = false;
    bool puppet_seen = false;
    bool have_remote = false;
    double remote_rx_s = 0.0;
    uint8_t remote_pad[6] = {0, 0, 0, 0, 1, 0};
    bool have_prev = false;
    Vec3 prev_pos{};
    std::string launch;
    Puppet puppet;

    // When the puppet (or, spectating, this side's craft) samples the other player's stream; only one of them steps it each frame (out_no_respawn keeps the puppet, and spectating reads its pose).
    rs64::ls::PlayClock play_clock;
    bool puppet_shown = false;
    bool despawned = false;
    PuppetState puppet_pose{};
    Vec3 puppet_pos{};
    Vec3 puppet_up{0.0f, 1.0f, 0.0f};
    int pending_result = -1;
    int host_result = -1;

    // Host: how the mission it just left ended, for a client that only arrives in it now (-1 from the next mission's start).
    int ended_result = -1;
    int allow_transition = -1;

    // End-of-mission voice lines: the host forwards the clips it starts from its end request until its result lands; the client plays them once the host's result applied, skipping any it just played itself.
    bool end_clips_open = false;
    int end_clips_sent = 0;
    std::vector<rs64::net::EndClip> end_clips;
    std::vector<std::pair<uint32_t, uint32_t>> own_clips;
    std::vector<FrameInput> frames;

    // Counts 30 Hz steps, not frames; tick is true on a frame that starts one.
    uint32_t frame = 0;
    rs64::ls::TickClock tick_clock;
    bool tick = true;

    // Game time since prev_pos was taken, for the sent velocity.
    float prev_pos_s = 0.0f;
    int missions = 0;

    // The level of the last mission played in session (-1: the last one was played alone).
    int session_level = -1;
    FILE* trace = nullptr;
    uint8_t* rdram = nullptr;
    bool result_sent = false;

    // The host's id for the current mission attempt (host: its epoch; client: from the host's MISSION before LAUNCH). DAMAGE, OBJ and LIFE carry it.
    uint8_t mission_id = 0;
    int latest_mission = -1;

    // The peer entered the mission: send our DAT health once in full.
    bool resync = false;

    // Host: the client's PRESENCE for this mission arrived (cleared just before LAUNCH goes out).
    bool peer_arrived = false;

    // The other player went down: frames left before their shot-down puppet is removed (-1 none). Spectating: this side's craft already took their death.
    int puppet_dying = -1;
    bool spectate_hit = false;

    // Tow cables. Sent: the local cable's phase and head index last sent (-1 none). Received: the other player's cable state and the mirror segment pool the game's tow-cable code draws (0 = not loaded).
    uint8_t tow_sent_phase = 0;
    int tow_sent_head = -1;
    uint32_t tow_pool = 0;
    rs64::net::TowSeg tow_remote;

    // A local death was accepted (requestMissionTransitionMode(1)); next frame, a lower lives byte means a life was actually spent.
    bool life_check = false;
    uint8_t lives_before = 0;

    // Client: its last death spent no life (a level without lives, such as Beggar's Canyon, fails the mission instead).
    bool died_free = false;

    // Out without a respawn: the crash leaves the camera on the game's death view and no craft to ride the pose, so view 0 gets back its target and craft object from while it was alive (the game keeps the death view while the object is unset) and the puppet stays.
    bool out_no_respawn = false;
    uint32_t chase_node = 0;
    uint32_t chase_object = 0;

    // View 0's node is the camera itself: where it sat from the craft while alive, in the craft's forward, down and right axes (smoothed over turns).
    Vec3 cam_offset{};
    bool has_cam_offset = false;

    // This player lost the last shared life and spectates: its craft rides on the survivor's pose, cannot steer, fire or die. remote_out: the host's record of the client being out.
    bool out = false;
    bool remote_out = false;

    // Written over the lives byte next frame (-1 none): the game decrements it when accepting a death, so a death that must not spend a life is bumped first and put back after.
    int restore_lives = -1;

    // Host: the objective snapshot last sent. Client: the newest snapshot received but not yet written.
    rs64::net::ObjSnapshot obj_last_sent;
    bool obj_sent_any = false;
    int obj_resend = 0;
    uint32_t obj_seq = 0;
    rs64::net::ObjSnapshot obj_pending;
    bool obj_have = false;
    uint32_t obj_last_seq = 0;
    uint32_t obj_applied = 0;

    // The partner left while both were in the menus (ms, -1 none): mission and craft select show partner_left_text, then back out to the main menu.
    int64_t partner_left_ms = -1;
    std::string partner_left_text;

    // Client: its dropped objective writes until a host snapshot shows them, applied once the host is gone (obj_settled).
    rs64::ls::ObjectiveLedger obj_ledger;
    bool obj_settled = false;

    // Shared deaths: last health reported (or applied) per DAT item, and the peer's drops waiting to be applied at frame start.
    std::vector<int32_t> dat_last;
    bool dat_baseline = false;

    // Each item's health as last written to a recording.
    std::vector<int32_t> dat_seen;
    std::vector<std::pair<uint16_t, int32_t>> dat_apply;
    std::map<uint16_t, int> dat_retry_frames;
    uint32_t dat_sent = 0;
    uint32_t dat_applied = 0;

    // Player trigger volumes: one effect per team (host), the client's edges waiting for this frame (host), and a remote edge being applied (its effect must pass the hook).
    rs64::ls::TeamTriggers team_triggers;
    std::vector<std::pair<uint16_t, bool>> trigger_in;
    bool trigger_applying = false;

    // Tow-cable trips: walkers this side tripped (DAT indices, sent again to a peer entering late), the other player's waiting to be tripped here, and a trip being injected (its hook must not send it back).
    std::vector<uint16_t> tows_mine;
    std::vector<uint16_t> tow_in;
    std::map<uint16_t, int> tow_retry;
    bool tow_injecting = false;

    // Where each walker was when it was tripped (DAT index to map position), for both lists above.
    std::map<uint16_t, Vec3> tow_pos;

    // Extra hits sent to a downed walker to bring it to the other player's health (kTowHitFrames).
    std::map<uint16_t, int> tow_kill_wait;

    // Walkers tripped for the other player still being moved to where theirs fell (frames left, kTowMoveFrames).
    std::map<uint16_t, int> tow_move;
};

Ghost& g();
uint32_t now_ms32();
double now_s();
void drain();
// The game's recorder while this side's co-op mission records, else null.
const rs64_recorder* recorder();
void lobby_start(const rs64::net::LinkConfig& cfg);
rs64::net::LinkConfig link_config();

// The mp.transport a mod published (mods/steam-relay), unless ROGUESQ_MP_TRANSPORT=enet; looked up on first use, which must be after the registry sealed. Does not initialize it.
const rs64_mp_transport* relay();

// The relay server's transport when one is configured, else null (its available() is false while the server does not answer).
const rs64_mp_transport* server_relay();

// The relay HOST GAME and a join code use now: Steam when available, else the relay server (available() may initialize it: call only while the MULTIPLAYER page is up or a session runs).
const rs64_mp_transport* relay_ready();

// Releases the relay (Steam shuts down) when the lobby or session ends.
void relay_shutdown();
void load_net_config();
void save_net_config();
bool mp_menus();

// The tag on per-mission messages (DAMAGE, OBJ, PICKUP, TOW_TRIP, TOW_SEG): the host's mission id.
uint8_t mission_tag();

// Frames into a mission before the other player's damage, triggers and trips are applied.
constexpr uint32_t kDamageSettleFrames = 30;

// Frames a downed walker is hit again while its health is still above the other player's copy.
constexpr int kTowHitFrames = 60;

// Frames a walker tripped for the other player is moved to where theirs fell, while it settles into its downed pose.
constexpr int kTowMoveFrames = 30;

// world_sync.cpp: the host's objective state, the level's DAT items (health, mirrored damage), shared power-ups, the client's trigger volumes.
void read_objectives(const uint8_t* rdram, rs64::net::ObjSnapshot* s);
void write_objectives(uint8_t* rdram, const rs64::net::ObjSnapshot& s);
uint32_t dat_count(const uint8_t* rdram);
uint32_t dat_item(const uint8_t* rdram, uint32_t i);
bool dat_tracked(const uint8_t* rdram, uint32_t item);
bool dat_damage_safe(const uint8_t* rdram, uint32_t item);
int32_t dat_health(const uint8_t* rdram, uint32_t item);
void sync_dat(uint8_t* rdram, recomp_context* ctx);
void sync_upgrades(uint8_t* rdram);
void apply_remote_triggers(uint8_t* rdram, recomp_context* ctx);

// tow_cable.cpp: the other player's AT-AT trips and their cable (sent each frame, drawn on a mirror pool).
void apply_remote_tows(uint8_t* rdram, recomp_context* ctx);
void sync_tow_cable(uint8_t* rdram);
void apply_tow_seg(uint8_t* rdram, const rs64::net::TowSeg& t);

// Player 1's craft handler extension (slot table 0x80130BB0 [player slot 0x80137DBA] -> ctx +4; a walker's own block), 0 while there is none.
uint32_t player_ext(const uint8_t* rdram);

// The HIT dealDamagetoDatItem sends (slotDispatcherIter(slot, 5, msg), weapon 7, damage capped at 0xFFFF), without its follow-up lookup, which reads a freed slot after a lethal hit.
void send_hit(uint8_t* rdram, recomp_context* ctx, uint32_t slot, uint32_t damage);
void show_status(uint8_t* rdram, recomp_context* ctx, uint32_t font, uint32_t slot, int y, const std::string& text, std::string* shown);

// The lives pool: numLives, gMissionState+0 (u8). Host-owned and streamed with the objectives.
constexpr uint32_t kLives = 0x80130B10u;
// Player 1's craft health (player record 0x80137DBC + 0xC0, f32; max at +4).
constexpr uint32_t kPlayerHealth = 0x80137E7Cu;
// Shoots player 1's craft down through the game's own damage path (applyPlayerCraftDamage 0x800B13E0, which runs the death at 0 health), after clearing its spawn shield (+0xC8, 1.0 after a spawn: no damage).
void kill_player(uint8_t* rdram, recomp_context* ctx);
// The other player's friendly-fire hits (ff_damage) onto player 1's craft through applyPlayerCraftDamage.
void apply_friendly_fire(uint8_t* rdram, recomp_context* ctx);

// ROGUESQ_MP_TEST=<op>@<frame>[:<arg>],...: scripted test steps on mission frames, e.g. die@150,quit@900:1 (run-mp.ps1 builds each instance's list).
struct TestStep {
    std::string op;
    long frame = -1;
    long arg = 0;
};

// The step `op` on mission frame `frame` (-1: on any frame), or null.
const TestStep* test_step(const char* op, long frame);

uint8_t rb(const uint8_t* rdram, uint32_t a);
void wb(uint8_t* rdram, uint32_t a, uint8_t v);
void wf(uint8_t* rdram, uint32_t a, float v);
}
