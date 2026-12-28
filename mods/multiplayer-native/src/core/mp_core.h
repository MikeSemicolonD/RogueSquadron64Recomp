#pragma once
// Multiplayer-only logic (local and online co-op): the imposter craft and its flight model, the ghost puppet, and the lobby, HUD, lives, skip and trigger rules. Built into the multiplayer code only; base code uses lockstep_core.h.
#include "lockstep/lockstep_core.h"

namespace rs64::ls {

// Port 1's pad record from a recorded port-0 frame: START masked (player 2 cannot pause), connected byte set; nullptr = idle pad.
void pad2_bytes(const FrameInput* f, uint8_t out[6]);

// Co-op imposter (player 2 as an allied NPC craft), flown by a port of the player X-wing's handling
// (updatePlayerCraftPhysics 0x800B1BE8 / updateXwingFlightControls 0x800B4588). World Y points down.
struct Vec3 { float x = 0, y = 0, z = 0; };

// fwd and down are the craft's body forward/down axes (the wingman block's +0x0C/+0x18); right = down x fwd.
struct ImposterCraft {
    Vec3 pos, fwd, down;
    float speed = 2.625f;
    float target = 2.625f;
    float boost_hold = 0.0f;
    bool level_latch = false;

    // S-foils: position 0 (open) .. 1 (closed, attack position) and the closed flag; closed = 1.5x speed, stiffer turns.
    float foil_t = 0.0f;
    bool foil_closed = false;
};

// Raw port-1 stick plus the control-map buttons: fire (B), boost (A), brake (Z), freeze rotation (C-up), S-foil toggle (C-right).
struct ImposterPad { int8_t stick_x = 0; int8_t stick_y = 0; bool fire = false; bool boost = false; bool brake = false; bool freeze = false; bool foil = false; };

// settings = the flags word (bit0 auto-level, bit1 auto-roll, bit2 invert pitch, bit6 linear stick); ground/ceiling in world Y.
struct ImposterWorld { uint32_t settings = 0x3; uint32_t level = 0; float ground_y = 1e9f; float ceiling_y = -1e9f; };
constexpr uint32_t kImposterRec = 0x80B40000u;

// The per-player neighbour data instruction_patches.json moves to host RAM so index 1 fits; original addresses, end-exclusive. R4 (0x80138930, a per-view 4 x 0xF8 block) has its own delta so its index-1 entry clears camera node[1]. tools/gen_relocation.py repeats these as MOVED.
constexpr MovedRange kMovedRanges[] = {{0x80138058u, 0x80138268u, 0x00A00000u}, {0x80138268u, 0x80138838u, 0x00A00000u}, {0x80138930u, 0x80138D10u, 0x00A20000u}, {0x80138E5Cu, 0x80139020u, 0x00A00000u}};

// Polynomial sin/cos (identical on every platform); accurate for the small per-frame angles the flight model uses.
float poly_sin(float x);
float poly_cos(float x);

// The game's asin polynomial (0x8001C400).
float asin_a(float x);
void imposter_fly(ImposterCraft& c, const ImposterPad& in, const ImposterWorld& w, float dt);
// tick: a 30 Hz step starts this frame (TickClock), which the cooldown counts.
bool imposter_fire(bool fire, bool tick, uint16_t* cooldown);

// The fake subtype-0x27 DAT record the imposter wingman spawns from, at kImposterRec.
void build_imposter_record(uint8_t* rdram, const Vec3& pos);
void clear_imposter_record(uint8_t* rdram);

// On the AT-ST level (0x80130B40 = 0x14) players walk, so the imposter is an NPC AT-ST (type 0x1F, npcAtStUpdate 0x800CFE7C) built from the stock ones' values, with no path.
constexpr uint8_t kAtStLevel = 0x14;
constexpr uint32_t kNpcAtStUpdate = 0x800CFE7Cu;

// The record scale that draws the NPC's atst model the size of the player's (atst_hi at 0.2, playerAtStUpdate); the stock NPC AT-STs use 0.05.
constexpr float kAtStPuppetScale = 0.02f;
constexpr float kAtStBodyRadius = 0.3f;

// More of the other walker's shots than this behind (a late join, a lost stretch of STATE) are skipped, not fired in a burst.
constexpr uint8_t kAtStShotsBehindMax = 8;

// Height of the player-sized walker's head above its feet (world units): the other player's name label goes there.
constexpr float kAtStLabelHeight = 0.5f;
void build_imposter_atst_record(uint8_t* rdram, const Vec3& pos);

// The walk cycle's phase (0..1) after moving dist, at stride units per cycle.
float atst_walk_phase(float phase, float dist, float stride);

// 1.5 units along player 1's right axis, at player 1's height.
Vec3 imposter_spawn_pos(const Vec3& p1, const Vec3& right);

// The NPC slot table (0x80130BB0) has kNpcSlots 8-byte entries (fake_func_8003E55C allocates 0x4000 bytes); allocateNpcSlot returns 0xFFFF when none is free.
constexpr uint32_t kNpcSlots = 0x800;

// Room for one more NPC: a free context (stack top s32 0x80130BC8 >= 0) and a free slot (free-list head u16 0x80130BB4 != 0xFFFF).
bool npc_pool_room(const uint8_t* rdram);

// spawnNpcOfType can fail (no free slot), and a level without the wingman model leaves the mesh instance NULL.
bool imposter_spawn_ok(uint32_t slot, uint32_t npc, uint32_t blk, uint32_t mesh);

// Whether the level loaded a mesh by name: walkMeshdef0List's lookup (name byte sum % 25 bucket at 0x801394B0, 12-byte chain entries at 0x80139020) without its instance allocation.
bool mesh_loaded(const uint8_t* rdram, const char* name);

// First wingman model the level loaded, as npcWingmanUpdate's record +0x8C index (0 wmxwng .. 7 t16), or -1.
int wingman_model(const uint8_t* rdram);

// The mesh name of a wingman model index (0 wmxwng .. 7 t16), or nullptr.
const char* wingman_model_name(int model);

// Ghost co-op: the remote player's craft, dead-reckoned from the last received state; corrections blend in over kPuppetBlendS, jumps past kPuppetSnap snap.
struct PuppetState { Vec3 pos, fwd, down, vel; };
constexpr double kPuppetCoastS = 0.5;
constexpr double kPuppetBlendS = 0.1;
constexpr float kPuppetSnap = 20.0f;

// With set_interp(delay) > 0 the puppet is shown `delay` seconds in the past on the sender's timeline (entity interpolation): states carry their send time, the clock offset is the smallest (arrival - send) of the last few seconds,
// and the pose is interpolated between buffered samples around now - offset - delay, extrapolated from the newest (capped at kPuppetCoastS) when the buffer runs dry.
class Puppet {
public:
    void reset(const PuppetState& at);
    void set_interp(double delay_s) { interp_s_ = delay_s; }
    void on_state(const PuppetState& s, double now_s, double sent_s = -1.0);
    bool has_target() const { return has_target_; }
    PuppetState step(double now_s, float dt);

    // The interpolated pose at now_s, before any smoothing (interpolation mode).
    PuppetState sample(double now_s) const;

    // Show the latest target at once (a respawned puppet appears where the player is, not sweeping from its old spot).
    void snap() { shown_ = interp_s_ > 0.0 && !buf_.empty() ? buf_.back().s : target_; }
private:
    struct Sample { double sent; PuppetState s; };
    PuppetState shown_{}, target_{};
    double received_s_ = 0.0;
    bool has_target_ = false;
    double interp_s_ = 0.0;
    std::deque<Sample> buf_;

    // (arrival time, arrival - send) of recent states, for the clock offset.
    std::deque<std::pair<double, double>> offsets_;
    double offset_ = 0.0;
};

// A mission's 30 Hz steps at any frame rate: true on a frame that starts one. Countdowns, resends, sends and scripted steps count these.
class TickClock {
public:
    bool advance(float dt_s);

    // Full, so the mission's first frame is a step.
    void reset() { acc_ = 1.0f; first_ = true; }
private:
    float acc_ = 1.0f;
    bool first_ = true;
};

// A per-step blend k (at 30 steps a second) as the blend for a frame of dt_s seconds.
float step_blend(float k, float dt_s);

// The time the streamed pose is sampled at: one game step per frame, eased toward wall time, so uneven frame pacing does not show as judder; a gap over kSnapS (the first frame, a pause, a hitch) jumps to wall time.
class PlayClock {
public:
    // Per 30 Hz step, so the pull toward wall time is the same at any frame rate.
    static constexpr double kEase = 0.1;
    static constexpr double kSnapS = 0.25;
    double advance(double now_s, double dt_s);
    void reset() { t_ = -1.0; }
private:
    double t_ = -1.0;
};

// Ghost co-op shared lives: a death spends one while two or more are left, the last one puts that player out (spectating), and a death with none left (someone is already out) ends the mission. An out player's death costs nothing.
enum class LifeOutcome { Spend, Out, GameOver, Ignore };
LifeOutcome shared_life(uint8_t pool, bool player_out);

// An out player's pad: its own START (byte 0 bit 0x10) and the connected byte stay, plus the survivor's held fire buttons, so the craft fires with them but never steers.
void spectate_pad(uint8_t pad[6], uint16_t survivor_held, uint16_t fire_mask);

// A glider's angles in degrees for an orientation (player state 0x80137DBC +0xCC heading, +0xD0 pitch, +0xD4 roll): gliders rebuild their matrix from these every frame (updatePlayerCraftPhysics 0x800B34D4).
// buildTransformMatrixFromEulerAngles (0x800AA570) gives forward (-sin h cos p, sin p, cos h cos p), and the roll turns down toward right (cos h, 0, sin h).
struct GliderAngles { float heading = 0, pitch = 0, roll = 0; };
GliderAngles glider_angles(const Vec3& fwd, const Vec3& down);

// A point relative to a craft in its own axes (x forward, y down, z right = down x forward), and back to world space.
Vec3 to_craft_frame(const Vec3& point, const Vec3& pos, const Vec3& fwd, const Vec3& down);
Vec3 from_craft_frame(const Vec3& local, const Vec3& pos, const Vec3& fwd, const Vec3& down);

// The mission-select state the host reports: state 4 with the result 0xFFFFFE is a back-out (B), reported as browsing (2) so the client never confirms on it.
int browse_report(int state, uint32_t result);

// The in-mission co-op message line: SPECTATING while this player is out, then WINGMATE LEFT, WINGMATE OUT (down with no lives left) or WINGMATE DOWN (respawning); "" for none.
const char* hud_message(bool out, bool peer_left, bool peer_down, int lives);

// The host's cutscene skips, on the client: each pulses START once the client plays that scene (it may be behind, still loading).
// A scene is phase << 8 | skippable scenes entered in that phase; both sides start a phase at the same points (craft select, mission init), so a skip lands on the scene it was made in.
class SkipShare {
public:
    static constexpr double kPulseS = 0.1;
    void on_remote(uint16_t scene);

    // Whether this poll should hold START; scene = this side's current one, cinematic = it is playing. A skip for a later scene waits, one for an earlier scene is dropped.
    bool press(double now_s, bool cinematic, uint16_t scene);

    // One full pulse went in.
    bool pulsed(double now_s) const { return pressing_since_s_ >= 0.0 && now_s - pressing_since_s_ >= kPulseS; }

    // The skip took: stop pressing.
    void landed() {

        have_ = false;
        pressing_since_s_ = -1.0;
    }
private:
    bool have_ = false;
    uint16_t scene_ = 0;
    double pressing_since_s_ = -1.0;
};

// Whether mission round a comes after b (each mission the host picks is a round; the byte wraps).
inline bool round_newer(uint8_t a, uint8_t b) { return (int8_t)(uint8_t)(a - b) > 0; }

// Craft select barrier: nobody leaves until both players picked in the same round; a player backing out (-1) re-arms it.
struct CraftBarrier {
    int local = -1;
    int remote = -1;
    uint8_t round = 0;
    uint8_t remote_round = 0;
    bool remote_left = false;

    // This side enters a round's craft select. The other player may already be in it: their pick or back-out of this round is kept.
    void begin(uint8_t r);
    void pick(int craft) { local = craft; }
    void back() { local = -1; }

    // False for a message from a round this side is past.
    bool on_remote(int craft, uint8_t r = 0);
    bool released() const { return local >= 0 && remote >= 0 && remote_round == round; }

    // The other player is out of this round's craft select, so this side follows them.
    bool left() const { return round_newer(remote_round, round) || (remote_round == round && remote_left); }
};

// The host's upgrades on loan to the client for one mission, in the settings word the game saves to the pilot when the mission is won. One the client picks up while it is on loan becomes its own.
struct LentUpgrades {
    uint32_t lent = 0;
    bool collecting = false;

    // Each takes the word and returns it changed. lend: mission start.
    uint32_t lend(uint32_t word, uint32_t host);

    // A pickup is about to set its bit: the loan steps aside so the bit shows, and settle (the next frame) puts the rest back.
    uint32_t collect(uint32_t word);
    uint32_t settle(uint32_t word);

    // Mission end, before anything is saved.
    uint32_t give_back(uint32_t word);
};

// The hangar's state byte (hangarCameraState): 1 pan in, 2 turning to another bay, 3 at rest, 4 the lower bay, 5 and up once it took the pick (6-7 fly out, 8 over).
constexpr int kHangarTurning = 2;
constexpr int kHangarAtRest = 3;
inline bool hangar_took(int state) { return state >= 5; }

// Shared player trigger volumes: both players count as one team, so an effect runs on the first enter and on the last exit; repeats and exits without an enter run nothing. Player 0 = this machine's craft, 1 = the other player.
class TeamTriggers {
public:
    bool on_edge(int player, uint16_t event, bool enter);

    // That player left: its insides are dropped without running any exit.
    void forget(int player);
    void reset() { inside_.clear(); }
private:
    std::map<uint16_t, uint8_t> inside_;
};

// A client's objective writes in session (datItemSetObjectiveBooleanCount, dropped while the host owns the objectives), held until a host snapshot shows them; what is still owed when the host leaves is applied, so a kill just before a dropout still counts.
// Only a snapshot expires entries (older than kWindowS before it): with the host silent nothing expires, however long the link takes to time out.
class ObjectiveLedger {
public:
    static constexpr double kWindowS = 3.0;
    static constexpr int kSlots = 128;

    struct Owed {
        std::map<int, int32_t> counts;
        std::map<int, uint8_t> bools;
    };

    // index is the slot (0-based); only positive count adds are kept.
    void dropped_count(int index, int32_t add, double now);
    void dropped_bool(int index, uint8_t value, double now);

    // A host snapshot applied: its rises against the previous snapshot pay off owed adds, and matching booleans clear owed ones.
    void snapshot(const int32_t* counts, const uint8_t* bools, double now);
    Owed settle();
    void reset();
private:
    struct Entry { double t; int32_t amount; };
    void match(int index);

    std::map<int, std::deque<Entry>> owed_, credit_;
    std::map<int, std::pair<uint8_t, double>> bools_;
    std::vector<int32_t> last_;
};

// The wingman model (record +0x8C) showing a remote player's craft: its own model for crafts 0-5 and 7, else -1 (TIE interceptor and Naboo have none).
int puppet_model(int craft);

// SELECT LEVEL entries on the link: mod levels follow each side's own highest stock entry, so a mod entry goes as 0x80 | its index past mod_base (this side's first mod entry).
uint8_t entry_to_wire(int entry, int mod_base);
int entry_from_wire(int wire, int mod_base);

// The "imposter" frame-hash part (the record at kImposterRec plus its wingman block), registered with add_hash_part while coop_imposter is set.
uint64_t hash_imposter(const uint8_t* rdram);
}
